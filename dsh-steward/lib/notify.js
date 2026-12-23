// dsh-steward / lib/notify.js
// 0.3.5：子会话完成后自动通知总管家。
//
// 监听宿主 session/event 里的 turn/end：
//   - 目标是总管家名下常用的会话，或它们的 agent 子会话（subagents.listDescendants）；
//   - 总管家自己的回合结束不触发（否则会自己通知自己，形成循环）；
//   - 同一会话在冷却时间内只通知一次；短时间多个会话完成时合并成一条通知；
//   - 通知通过 sessionController.prompt 以 queue 模式发给总管家会话，由总管家决定是否调工具去看、去总结。
// 默认开启；台账 settings.autoNotify.enabled === false 时关闭。

import { captureSummaryRecipient, runCompletionReport } from './completion-report.js'
import { finishLongQuery } from './long-query.js'
import { classifyPatrol, patrolMode, recordPatrol, scheduledSource } from './patrol.js'
import { cleanVisibleText, readTitle, readEvents, NO_ABORT_SIGNAL } from './observe.js'

// 合并窗口：等一小会儿把同时完成的会话合并成一条，减少对总管家的打扰
export const NOTIFY_BATCH_MS = 1200
// 同一会话的冷却时间：几秒内反复 turn/end 只通知一次
export const NOTIFY_COOLDOWN_MS = 8000
// 两次通知之间的最小间隔
export const NOTIFY_GAP_MS = 1500

function getService(ctx, name) {
  try {
    return ctx && typeof ctx.get === 'function' ? ctx.get(name) ?? null : null
  } catch {
    return null
  }
}

function textOfContent(content) {
  if (!content) return ''
  if (typeof content === 'string') return content
  const blocks = Array.isArray(content) ? content : Array.isArray(content.content) ? content.content : []
  return blocks
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function reasonKind(reason) {
  if (typeof reason === 'string') return reason
  if (reason && typeof reason === 'object') {
    if (typeof reason.kind === 'string') return reason.kind
    if (typeof reason.message === 'string') return reason.message
  }
  return 'completed'
}

/** 把一批完成的会话排成一条可读通知。 */
export function formatCompletionNotice(items) {
  const list = Array.isArray(items) ? items.filter((item) => item && typeof item.sessionId === 'string' && item.sessionId !== '') : []
  if (list.length === 0) return ''
  const lines = [
    `[自动通知] ${list.length} 个子会话刚刚完成了一轮，请查看并总结进展。`,
    '需要细节时用 steward_detail 读会话内容；已经总结过就不必重复打扰用户。',
  ]
  for (const item of list) {
    const label = item.label && item.label !== item.sessionId ? `${item.label}（${item.sessionId}）` : item.sessionId
    const kind = item.reason && item.reason !== 'completed' ? `，结束原因 ${item.reason}` : ''
    lines.push(`- ${label}${kind}`)
    if(item.investigation)lines.push((item.investigation.startsWith('steward-work-')?'委托任务 ':'只读调查 ')+item.investigation.slice(-8)+' 已结束。核对该助手本轮答复即可；不创建待验收或审批。')
    else if(item.tag==='管家助手') lines.push('助手已交回任务，请立即核验并向用户总结交付结果和下一步。')
  }
  return lines.join('\n')
}

export function createAutoNotify({ getCtx, ledger, logger, pushCompletions, pushPatrol, pushReport }) {
  let timer = null
  let flushing = false
  let reports = Promise.resolve(), queuedReports = 0
  const stopReports = new AbortController()
  let lastPromptAt = 0
  const pending = new Map()
  const lastNotified = new Map()
  const lastAssistant = new Map()
  const lastTurn = new Map()
  const turnSource = new Map()
  let disposed = false

  const enabled = () => {
    const settings = ledger.snapshot().settings
    return !(settings && settings.autoNotify && settings.autoNotify.enabled === false)
  }

  /**
   * 宿主 subagent/end：子代理运行结束。只关心「常用会话（及其子会话）」下面的子代理；
   * 总管家自己直接派出的子代理不通知——它的结果本来就会回到总管家，再通知会形成自激循环。
   */
  function onSubagentEnd(info) {
    if (disposed || !info || typeof info !== 'object') return
    if (!enabled()) return
    const id = typeof info.id === 'string' ? info.id : ''
    const parent = typeof info.parentSessionId === 'string' ? info.parentSessionId : ''
    if (id === '' || parent === '') return
    const stewardId = ledger.snapshot().settings.stewardId ?? null
    if (id === stewardId) return
    // 防循环：总管家自己派的子代理完成后不再回头通知总管家
    if (parent === stewardId && !pushCompletions) return
    const reply = textOfContent(info.lastAssistantMessage) || pending.get(id)?.reply || ''
    pending.set(id, {
      ...pending.get(id),
      sessionId: id,
      turn: pending.get(id)?.turn ?? null,
      reason: reasonKind(info.stopReason),
      reply,
      parent,
      via: 'subagent',
    })
    if (timer === null) timer = setTimeout(() => { void flush() }, NOTIFY_BATCH_MS)
  }

  async function watchedTargets(ctx) {
    const ids = new Set(Object.keys(ledger.snapshot().watch ?? {}))
    const phoneOnly = new Set()
    const names = new Map()
    const roots = new Map()
    const subagents = getService(ctx, 'subagents')
    if (subagents?.listDescendants) {
      for (const id of [...ids]) {
        try {
          const entries = await subagents.listDescendants(id, NO_ABORT_SIGNAL)
          for (const entry of Array.isArray(entries) ? entries : []) {
            const childId = entry?.sessionId ?? entry?.id
            if (typeof childId !== 'string' || !childId) continue
            ids.add(childId)
            roots.set(childId,id)
            names.set(childId, entry.name || entry.label)
            if (entry.parentId === ledger.snapshot().settings.stewardId) phoneOnly.add(childId)
          }
        } catch {
          /* 目录读不到就只按常用名单算 */
        }
      }
    }
    return { ids, names, roots, phoneOnly }
  }

  function recordAssistant(sessionId, text) {
    if (typeof text === 'string' && text.trim() !== '') lastAssistant.set(sessionId, text)
  }

  async function flush() {
    timer = null
    if (disposed || flushing) return
    flushing = true
    try {
      const ctx = getCtx()
      const initial = ledger.snapshot().settings
      const stewardId = initial.stewardId ?? null
      const selection = initial.generation?.completion?.selection
      const recipient = captureSummaryRecipient(initial.feishu)

      if (!enabled()) {
        pending.clear()
        return
      }
      const controller = getService(ctx, 'sessionController')

      const { ids: allowed, names, roots, phoneOnly } = await watchedTargets(ctx)
      if (stewardId) allowed.add(stewardId)
      const now = Date.now()
      const items = []
      for (const [sessionId, info] of [...pending.entries()]) {
        pending.delete(sessionId)
        if (sessionId === stewardId) continue
        // subagent/end 到达时该子代理可能已经从目录里消失：父会话在常用范围内也算
        if (!allowed.has(sessionId) && !(info.parent && allowed.has(info.parent))) continue
        const previous = lastNotified.get(sessionId)
        if (previous && previous.turn === info.turn && now - previous.at < NOTIFY_COOLDOWN_MS) continue
        if (previous && (previous.turn === null || info.turn === null) && now - previous.at < NOTIFY_COOLDOWN_MS) continue
        // 通知正文不再塞「最后回复」全文（会很长、还带 Markdown 链接，灌进总管家会话里很吵）。
        // 这里不再为回复额外读一份事件流；总管家收到通知后自己用 steward_detail 看细节。
        // 插件启动或重连时可能错过 user/message。只从确切的同一 turn/end
        // 回溯来源；若无法对齐，保留普通完成通知，不拿旧巡查结果替代本轮。
        if (!info.schedule && !info.sourceKnown && info.turn!==null) {
          const events=await readEvents(ctx,sessionId)
          const end=events.findLastIndex(e=>e.type==='turn/end' && e.data?.turn===info.turn)
          if(end>=0) {
            const from=events.slice(0,end).findLastIndex(e=>e.type==='turn/end')
            const current=events.slice(from+1,end)
            const users=current.filter(e=>e.type==='user/message')
            const user=users.at(-1)
            const schedule=scheduledSource(user?.data)
            if(schedule && users.every(e=>scheduledSource(e.data)===schedule)) {
              info.schedule=schedule
              info.instruction=textOfContent(user.data?.message?.content??user.data?.content)
              info.runId=String(user.data?.source?.rpcId??'')+':'+String(events[end].time??info.turn)
              info.reply=current.filter(e=>e.type==='assistant/message').map(e=>textOfContent(e.data?.message?.content??e.data?.content)).join('\n').slice(-8001)
            }
          }
        }
        const reply = info.reply ?? ''
        const alias = ledger.snapshot().watch?.[sessionId]?.alias
        let label = typeof alias === 'string' && alias.trim() !== '' ? alias.trim() : null
        if (!label) {
          const title = await readTitle(ctx, sessionId, names.get(sessionId))
          label = typeof title === 'string' && title.trim() !== '' ? title.trim() : sessionId
        }
        const target=roots.get(sessionId) || info.parent || sessionId
        const tag = ledger.snapshot().watch?.[sessionId]?.tag || ledger.snapshot().watch?.[target]?.tag
        const title=label
        if (tag) label = '【' + tag + '】' + label
        lastNotified.set(sessionId, { turn: info.turn, at: now })
        items.push({ turn:info.turn, investigation:!info.mixedSource && (ledger.snapshot().longQueries||[]).find(j=>j.id===info.runId && j.helper===sessionId && j.owner===stewardId)?.id, sessionId, label, target, title, tag, reason: info.reason, reply, schedule:info.schedule, instruction:info.instruction, runId:info.runId, phoneOnly: phoneOnly.has(sessionId) || Boolean(stewardId && info.parent === stewardId) })
      }
      if (items.length === 0) return
      // 只根据当前回合真实定时来源识别，而不是给整个会话贴永久巡查标签。
      const notifyItems=[]
      const patrolItems=[]
      for (const item of items) {
        if (!item.schedule || !Object.hasOwn(ledger.snapshot().watch||{},item.sessionId)) {
          notifyItems.push(item); continue
        }
        const signal=await classifyPatrol(ctx,ledger,item)
        if (!signal) { notifyItems.push(item); continue }
        if (disposed || ledger.snapshot().settings.stewardId!==stewardId) return
        const result=await ledger.mutate(s=>recordPatrol(s,item,signal,now))
        if (!result) { notifyItems.push(item); continue }
        item.patrol=signal.status
        if (result.incident && !result.replayed) patrolItems.push(result)
        if (signal.notifyNormal || !patrolMode(ledger.snapshot().settings)) notifyItems.push(item)
      }
      // Replace only an ordinary task summary; scheduled and phone-only notices stay on their normal path.
      const dedicated = new Set(stewardId && selection
        ? notifyItems.filter(item => !item.schedule && !item.phoneOnly) : [])
      const original = notifyItems.filter(item => !dedicated.has(item))
      if (pushCompletions && !disposed && original.length) {
        Promise.resolve().then(() => pushCompletions(original)).catch(err =>
          logger?.warn?.('steward: 飞书完成通知失败 ' + err.message))
      }
      if (pushPatrol && !disposed && patrolMode(ledger.snapshot().settings)) {
        for(const result of patrolItems) await pushPatrol(result).catch(err=>logger?.warn?.('steward: 巡查通知失败 '+err.message))
      }
      if (stewardId) {
        await ledger.mutate(s=>{
          s.completions||=[]
          for(const item of items.filter(i=>!i.investigation && !dedicated.has(i))) s.completions.push({
            id:'completion-'+now+'-'+item.sessionId,sessionId:stewardId,targets:[item.target],at:now,end:now,
            text:item.title, note:cleanVisibleText(item.reply).slice(-600) || item.reason,
            status:item.patrol==='unknown'?'unknown':item.patrol==='anomaly'?'failed':['completed','success','stop'].includes(item.reason)?'done':'failed',
          })
          s.completions=s.completions.slice(-100)
        }).catch(err=>logger?.warn?.(err.message))
      }
      if (dedicated.size) {
        const job = {ctx,ledger,logger,stewardId,selection,recipient,items:[...dedicated],pushReport,signal:stopReports.signal,
          current:() => !disposed && enabled() && ledger.snapshot().settings.stewardId === stewardId}
        // Never hold flush or the ordinary steward queue behind a slow provider.
        if(queuedReports >= 8) {
          void runCompletionReport({...job,overloaded:true}).catch(()=>logger?.warn?.('steward: 完成总结记录写入失败'))
        } else {
          queuedReports++
          reports = reports.then(()=>runCompletionReport(job)).catch(()=>logger?.warn?.('steward: 完成总结记录写入失败')).finally(()=>{queuedReports--})
        }
      }
      if (disposed || !stewardId || !controller?.prompt || ledger.snapshot().settings.stewardId !== stewardId) return
      const text = formatCompletionNotice(original.filter(item => !item.phoneOnly).concat(patrolItems.filter(r=>r.transition && patrolMode(ledger.snapshot().settings)).map(r=>({sessionId:r.incident.sessionId,label:r.incident.title,reason:'定时巡查 '+r.incident.status+' · '+r.incident.detail}))))
      if (text === '') return
      // 两次通知之间留出间隔，避免连续轰炸总管家
      const wait = Math.max(0, lastPromptAt + NOTIFY_GAP_MS - Date.now())
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
      if (disposed) return
      lastPromptAt = Date.now()
      try {
        await controller.prompt(
          {
            requestId: `steward-auto-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
            sessionId: stewardId,
            mode: 'queue',
            content: [{ type: 'text', text }],
            clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
          NO_ABORT_SIGNAL,
        )
        try {
          await ledger.audit({ action: 'auto-notify', target: stewardId, after: { sessions: items.map((item) => item.sessionId) }, confirmation: 'n/a' })
        } catch {
          /* 审计失败不影响通知 */
        }
      } catch (err) {
        logger?.warn?.(`steward: auto-notify failed: ${err?.message ?? String(err)}`)
      }
    } catch (err) {
      logger?.warn?.(`steward: auto-notify flush failed: ${err?.message ?? String(err)}`)
    } finally {
      flushing = false
      if (!disposed && pending.size > 0 && timer === null) timer = setTimeout(() => { void flush() }, NOTIFY_BATCH_MS)
    }
  }

  function onSessionEvent(session, event) {
    if (disposed || !event || typeof event !== 'object') return
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || sessionId === '') return
    const stewardId = ledger.snapshot().settings.stewardId ?? null
    if (stewardId && sessionId === stewardId) return
    if (event.type === 'user/message') {
      const incoming=scheduledSource(event.data)
      const previous=turnSource.get(sessionId)
      const schedule=previous && previous.schedule!==incoming ? null : incoming
      const incomingRpc=event.data?.source?.rpcId || event.time || null
      const mixedSource=Boolean(previous && (previous.mixedSource || previous.runId!==incomingRpc))
      turnSource.set(sessionId,{schedule,mixedSource,sourceKnown:true,instruction:textOfContent(event.data?.message?.content ?? event.data?.content),runId:incomingRpc})
      lastAssistant.delete(sessionId)
      return
    }
    if (event.type === 'assistant/message') {
      const text = textOfContent(event.data?.message?.content ?? event.data?.content)
      if (text.trim() !== '') recordAssistant(sessionId, turnSource.get(sessionId)?.schedule ? ((lastAssistant.get(sessionId)||'')+'\n'+text).slice(-8001) : text)
      return
    }
    if (event.type !== 'turn/end') return
    const rpc=turnSource.get(sessionId)?.mixedSource ? null : turnSource.get(sessionId)?.runId
    void finishLongQuery(ledger,sessionId,rpc,event.data?.turn??null,reasonKind(event.data?.reason),Boolean(lastAssistant.get(sessionId))).catch(e=>logger?.warn?.(e.message))
    if (!enabled()) {turnSource.delete(sessionId);lastAssistant.delete(sessionId);return}
    const turn = typeof event.data?.turn === 'number' ? event.data.turn : null
    if (turn !== null && lastTurn.get(sessionId) === turn) return
    if (turn !== null) lastTurn.set(sessionId, turn)
    const reply = lastAssistant.get(sessionId) || (!turnSource.has(sessionId) ? pending.get(sessionId)?.reply : '') || ''
    lastAssistant.delete(sessionId)
    const source=turnSource.get(sessionId)
    turnSource.delete(sessionId)
    if (source?.schedule) source.runId=String(source.runId??'')+':'+String(event.time??turn??Date.now())
    pending.set(sessionId, {
      ...source,
      sessionId,
      parent: pending.get(sessionId)?.parent,
      turn,
      reason: reasonKind(event.data?.reason),
      reply,
    })
    if (timer === null) timer = setTimeout(() => { void flush() }, NOTIFY_BATCH_MS)
  }

  function dispose() {
    disposed = true
    stopReports.abort()
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pending.clear()
  }

  return { onSessionEvent, onSubagentEnd, flush, settleReports:()=>reports, dispose, enabled, pending }
}
