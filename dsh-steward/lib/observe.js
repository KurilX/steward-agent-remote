// dsh-steward / lib/observe.js
// 只读观察层：把宿主的一堆服务拼成「一行会话摘要」和「一段会话细节」。
// 全部走只读 API（sessionQuery / sessionController 的读方法），绝不唤醒冷会话。

import {activityOrder,backgroundReason,scheduleTargets} from './activity.js'

const MAX_TEXT = 300
const DEFAULT_DETAIL_BUDGET = 12000

// 0.3：详情结构化默认阈值（PRD FR-5）。长消息默认折叠，但块内保留全文。
const COLLAPSE_CHARS = 600
const COLLAPSE_LINES = 8
const INJECTION_TAGS = 'system-reminder|available_skills|system|environment_context|user_instructions|skill_content|skills_system_reminder'
const INJECTION_RE = new RegExp(`<(${INJECTION_TAGS})[^>]*>[\\s\\S]*?<\\/\\1>`, 'g')

// 旧时间线中可能只保存了注入的前半截，缺失闭标签时丢弃余下部分。
export function cleanVisibleText(text) {
  return String(text ?? '').replace(INJECTION_RE, '')
    .replace(/(?:^|\n)\s*(?:reminders_json|system_reminders_json)\s*[:：]\s*[\[{][^]*/i,'')
    .replace(/<(think|thinking|reasoning)\b[^>]*>[^]*?(?:<\/\1>|$)/gi,'')
    .replace(/<system-reminder\b[^]*$/i, '').trim()
}

function textOf(content) {
  if (!content) return ''
  if (typeof content === 'string') return content
  const blocks = Array.isArray(content) ? content : Array.isArray(content.content) ? content.content : []
  const parts = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

export function clip(text, max = MAX_TEXT) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (s.length <= max) return s
  return `${s.slice(0, max)}…`
}

/** 工具参数只留文件名/短片段，别把整段脚本塞进总览 */
export function clipArgs(raw) {
  if (typeof raw !== 'string' || raw === '') return ''
  let parsed = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    return clip(raw, 80)
  }
  if (!parsed || typeof parsed !== 'object') return clip(String(parsed), 80)
  for (const key of ['path', 'file_path', 'filePath', 'target', 'command', 'query', 'pattern', 'url', 'name']) {
    const value = parsed[key]
    if (typeof value === 'string' && value !== '') return clip(value, 80)
  }
  const first = Object.keys(parsed)[0]
  if (first === undefined) return ''
  return clip(`${first}=${JSON.stringify(parsed[first])}`, 80)
}

function disposeObservation(obs) {
  try {
    if (typeof obs?.dispose === 'function') obs.dispose()
    else if (typeof obs?.[Symbol.dispose] === 'function') obs[Symbol.dispose]()
  } catch {
    /* 清理失败不影响读结果 */
  }
}

function getService(ctx, name) {
  try {
    return ctx.get(name) ?? null
  } catch {
    return null
  }
}

/**
 * 宿主契约（DSH 0.3.0-rc.2）：sessionController 的 state / projections / list / prompt
 * 都把 AbortSignal 当必填参数（正文第一行就是 signal.throwIfAborted()），
 * 不传就是「Cannot read properties of undefined (reading 'throwIfAborted')」。
 * 插件这边调用是短读、没有可取消的来源，统一给一个永不过期的 signal。
 * 注意不用 AbortSignal.timeout()：那会在超时后让后续读全部失败。
 */
export const NO_ABORT_SIGNAL = new AbortController().signal

/**
 * 读模型目录（0.3.1 修）：宿主没有 sessionController.modelCatalog()，
 * 真正的入口是 modelController.catalog()（@deepseek-ai/dsh-api-settings-controller，
 * Remote 名 models/catalog），返回 { default, routableProviders, groups, failures }。
 * 这里保留旧形状（groups 里的 provider/model 列表），读不到时抛出可读原因。
 */
export async function readModelCatalog(ctx) {
  const controller = getService(ctx, 'modelController')
  if (!controller?.catalog) throw new Error('宿主没提供 modelController.catalog（读不到模型目录）')
  return await controller.catalog()
}

/**
 * 读一个会话的 origin（0.3.14）：'subagent' 表示子代理会话。
 * 宿主 sessionController.selectModel 对 origin=subagent 的会话会拒绝
 * （resolveAgent 抛 session/agent-busy，ownership 归 subagent 路由），
 * 子代理必须走 subagents.selectModel。这里先看活会话头，再看会话列表，最后读观察快照。
 */
export async function readSessionOrigin(ctx, sessionId) {
  const live = getService(ctx, 'agents')?.get?.(sessionId)
  if (live?.session?.header && typeof live.session.header.origin === 'string') return live.session.header.origin
  const query = getService(ctx, 'sessionQuery')
  if (query?.observeSession) {
    try {
      const obs = await query.observeSession(sessionId)
      const origin = obs?.header?.origin
      const found = typeof origin === 'string' ? origin : null
      disposeObservation(obs)
      return found
    } catch {
      /* 落到 list */
    }
  }
  const controller = getService(ctx, 'sessionController')
  if (controller?.list) {
    try {
      const value = await controller.list({}, NO_ABORT_SIGNAL)
      const row = (value?.items ?? []).find((item) => item?.sessionId === sessionId)
      if (row && typeof row.origin === 'string') return row.origin
    } catch {
      /* 读不到就当未知 */
    }
  }
  return null
}

/**
 * 给一个会话切模型（0.3.14）：
 * - 普通会话：sessionController.selectModel（宿主会顺带保存全局默认，原行为不变）。
 * - origin=subagent 的子代理会话：subagents.selectModel(childId, selection, {kind:'user'}, signal)，
 *   只改这一个子代理，不动全局默认，成功即已落盘（宿主返回持久化屏障后的选择）。
 * 调用方负责二次确认（口令/弹窗）；这里只执行。
 */
export async function setSessionModel(ctx, sessionId, selection) {
  const origin = await readSessionOrigin(ctx, sessionId)
  const body = {
    provider: selection.provider,
    model: selection.model,
    ...(typeof selection.reasoningEffort === 'string' && selection.reasoningEffort !== ''
      ? { reasoningEffort: selection.reasoningEffort }
      : {}),
  }
  if (origin === 'subagent') {
    const subagents = getService(ctx, 'subagents')
    if (!subagents?.selectModel) {
      return { ok: false, code: 'steward/subagent-unavailable', message: '这个会话是子代理会话，但宿主没有提供 subagents.selectModel，改不了它的模型。' }
    }
    const selected = await subagents.selectModel(sessionId, body, { kind: 'user' }, NO_ABORT_SIGNAL)
    return { ok: true, kind: 'subagent', selected: selected ?? body, note: '子代理会话只改它自己，不改全局默认模型。' }
  }
  const controller = getService(ctx, 'sessionController')
  if (!controller?.selectModel) {
    return { ok: false, code: 'steward/session-unavailable', message: '宿主没有提供 sessionController.selectModel。' }
  }
  const result = await controller.selectModel({ sessionId, ...body })
  return { ok: true, kind: 'session', selected: result?.selected ?? body, note: '宿主同时更新了全局默认模型。' }
}

// 从末尾读到第五条可见 AI 气泡及其上文即可，不为手机回看构造整份工具历史。
export function recentChat(events) {
  const blocks=[]
  let count=0
  for(let i=events.length-1;i>=0;i--){
    const {type,data,time}=events[i]||{}
    if(type!=='assistant/message' && type!=='user/message') continue
    const text=cleanVisibleText(textOf(data?.message?.content ?? data?.content ?? data))
    if(!text || /^(?:<<<)?NO_REPLY(?:>>>)?$/.test(text)) continue
    if(type==='assistant/message') {
      if(count===5) break
      count++
      blocks.unshift({kind:'assistant',text,at:time})
    } else if(count && !data?.source?.rpcId?.startsWith?.('steward-auto-') && !text.startsWith('[自动通知]') &&
      !['system','schedule','reminder','delegation'].includes(data?.source?.kind)) blocks.unshift({kind:'user',text,at:time})
  }
  return [{blocks}]
}

/** 读一份事件的扁平数组，失败返回 [] */
export async function readEvents(ctx, sessionId, {strict=false,signal}={}) {
  const query = getService(ctx, 'sessionQuery')
  if (query) {
    let obs
    try {
      signal?.throwIfAborted()
      obs = await query.observeSession(sessionId, {projectionMode:'none',...(signal?{signal}:{})})
      signal?.throwIfAborted()
      const source=obs?.events
      if(Array.isArray(source))return source.slice()
    } catch { /* fall back to persisted data */ }
    finally { disposeObservation(obs) }
    signal?.throwIfAborted()
    try {
      const snap=await query.readSession(sessionId)
      signal?.throwIfAborted()
      const events=snap?.events ?? snap?.session?.events
      if(Array.isArray(events))return events.slice()
    } catch { /* report unavailable for export; keep legacy UI fallback */ }
  }
  if(strict)throw Error('未能完整读取会话，未生成导出；可重试或选择单个会话')
  return []
}

/** 标题：readTitleSnapshot 拿不到就退回 undefined */
export async function readTitle(ctx, sessionId, fallback, signal, strict=false) {
  const query = getService(ctx, 'sessionQuery')
  if (query) {
    try {
      const snap = await query.readTitleSnapshot(sessionId, signal)
      const title = snap?.title?.title
      if (typeof title === 'string' && title.trim() !== '') return title.trim()
    } catch (err) {
      if(strict)throw err
    }
  }
  return fallback
}

/** 运行态：只对 live 会话可信，读不到就当未知 */
export async function readState(ctx, sessionId, signal = NO_ABORT_SIGNAL, strict=false) {
  const controller = getService(ctx, 'sessionController')
  if (!controller) return null
  try {
    const state = await controller.state({ sessionId }, signal)
    if (!state) return null
    const pending = Array.isArray(state.pendingInput) ? state.pendingInput : []
    const queue = Array.isArray(state.queue) ? state.queue : []
    return {
      known: true,
      active: state.active === true,
      running: state.running === true,
      pendingInput: pending,
      queueCount: queue.length,
      needsYou: pending.length > 0,
    }
  } catch (err) {
    if(strict)throw err
    return null
  }
}

/**
 * 投影里的「需要人拍板」两件事：
 *   userQuestions —— 挂起中的 ask_user_question（宿主会带 callId + 问题全文 + 选项）
 *   actionCards   —— 挂起中的「行动卡」（propose_action），带 verb 和 details
 * 读投影不会唤醒冷会话（宿主走 usingObservation({projection:true})），所以冷会话也能看到。
 */
export async function readDecisionProjections(ctx, sessionId, signal = NO_ABORT_SIGNAL, strict=false) {
  const controller = getService(ctx, 'sessionController')
  if (!controller?.projections) return { questions: [], cards: [], settled: [] }
  let values = null
  try {
    const value = await controller.projections({ sessionId }, signal)
    values = value?.values ?? value?.projections?.values ?? null
  } catch (err) {
    if(strict)throw err
    return { questions: [], cards: [], settled: [] }
  }
  if (!values) return { questions: [], cards: [], settled: [] }

  const questions = []
  const uq = values.userQuestions
  if (uq && Array.isArray(uq.active)) {
    for (const pending of uq.active) {
      const callId = typeof pending?.callId === 'string' ? pending.callId : ''
      if (callId === '') continue
      const list = Array.isArray(pending.questions) ? pending.questions : []
      // open = 模型仍在跑（尚未挂起）；continued = 已挂起，可作答（宿主 answer() 只接受 continued）。
      const state = pending?.state === 'continued' ? 'continued' : 'open'
      questions.push({
        kind: 'question',
        callId,
        state,
        sessionId,
        at: null,
        header: list[0]?.header ?? null,
        text: list.map((q) => q?.question ?? '').filter((s) => s !== '').join(' / ').slice(0, 300),
        questions: list.map((q) => ({
          id: q?.id ?? '',
          question: q?.question ?? '',
          header: q?.header ?? null,
          detail: q?.detail ?? null,
          intent:q?.intent,
          multiSelect: q?.multiSelect === true,
          options: Array.isArray(q?.options)
            ? q.options.map((o) => ({ label: o?.label ?? '', description: o?.description ?? null }))
            : [],
        })),
      })
    }
  }

  const cards = []
  const ac = values.actionCards
  if (ac && ac.proposals && typeof ac.proposals === 'object') {
    const decided = ac.decisions && typeof ac.decisions === 'object' ? ac.decisions : {}
    for (const [callId, proposal] of Object.entries(ac.proposals)) {
      if (decided[callId]) continue
      cards.push({
        kind: 'action-card',
        callId,
        at: null,
        action: proposal?.action ?? '',
        text: clip(`${proposal?.title ?? ''} — ${proposal?.brief ?? ''}`, 300),
        title: proposal?.title ?? '',
        brief: proposal?.brief ?? '',
        details: proposal?.details ?? {},
      })
    }
  }

  const p = values.contextPressure
  const pressure = p ? {pressureTokens:p.pressureTokens ?? null, contextWindow:p.contextWindow ?? null} : null
  return { questions, cards, pressure, available:Boolean(uq), settled: Array.isArray(uq?.settled) ? uq.settled.map((item) => item?.callId).filter((id) => typeof id === 'string') : [] }
}

/**
 * 查一个提问在某会话投影里的当前状态（FR-21 提交前校验）：
 *   'open' | 'continued' | 'settled' | 'missing'（投影读不到时返回 'unknown'，由宿主 answer 兜底）
 */
export async function readQuestionState(ctx, sessionId, callId) {
  const controller = getService(ctx, 'sessionController')
  if (!controller?.projections) return 'unknown'
  let values = null
  try {
    const value = await controller.projections({ sessionId }, NO_ABORT_SIGNAL)
    values = value?.values ?? value?.projections?.values ?? null
  } catch {
    return 'unknown'
  }
  if (!values) return 'unknown'
  const uq = values.userQuestions
  if (!uq || typeof uq !== 'object') return 'unknown'
  const active = Array.isArray(uq.active) ? uq.active : []
  const hit = active.find((item) => item && item.callId === callId)
  if (hit) return hit.state === 'continued' ? 'continued' : 'open'
  const settled = Array.isArray(uq.settled) ? uq.settled : []
  if (settled.some((item) => item && item.callId === callId)) return 'settled'
  return 'missing'
}

/** 上下文压力 */
export async function readPressure(ctx, sessionId) {
  const controller = getService(ctx, 'sessionController')
  if (!controller?.projections) return null
  try {
    const value = await controller.projections({ sessionId }, NO_ABORT_SIGNAL)
    const pressure = value?.values?.contextPressure ?? value?.projections?.values?.contextPressure
    if (!pressure) return null
    return {
      pressureTokens: typeof pressure.pressureTokens === 'number' ? pressure.pressureTokens : null,
      contextWindow: typeof pressure.contextWindow === 'number' ? pressure.contextWindow : null,
    }
  } catch {
    return null
  }
}

/** 模型名 */
export function modelOf(summary) {
  const values = summary?.projections?.values
  const sel = values?.modelSelection
  if (!sel) return null
  const pick = sel.next ?? sel.lastUsed
  if (!pick) return null
  return { provider: pick.provider, model: pick.model, label: `${pick.provider}/${pick.model}` }
}

export function statusOf(summary, state) {
  if (summary?.agentAvailable === false) return 'cold'
  if (state?.needsYou) return 'needs-you'
  if (state?.running || summary?.running) return 'working'
  if (state && state.queueCount > 0) return 'queued'
  return 'idle'
}

/**
 * 总览行。sources = [{ sessionId, alias, addedBy, order, pinned, suggestReason }]
 */
export async function mapLimited(list, fn, limit = 6) {
  const result = []
  let next = 0
  await Promise.all(Array.from({length:Math.min(limit,list.length)},async()=>{
    while (next < list.length) {
      const index = next++
      result[index] = await fn(list[index])
    }
  }))
  return result
}

export async function buildRows(ctx, entries, directory = new Map(), signal, read) {
  const controller = getService(ctx, 'sessionController')
  if (!directory.has('items') && controller) {
    try {
      const value = await controller.list({}, signal ?? NO_ABORT_SIGNAL)
      const items = Array.isArray(value?.items) ? value.items : []
      directory.set('items', items)
    } catch {
      /* 列表读不到就退化成只有台账信息 */
    }
  }

  if(!directory.has('scheduled')) directory.set('scheduled',await scheduleTargets(ctx))
  const byId = new Map((directory.get('items') || []).map(item=>[item.sessionId,item]))
  const rows = await mapLimited(entries, async entry => {
    if(!read)signal?.throwIfAborted()
    const id=entry.sessionId, summary = byId.get(id) ?? null
    const hint=typeof summary?.projections?.values?.title==='string' && summary.projections.values.title.trim()
    const scheduled=directory.get('scheduled')
    const emptyDecisions={questions:[],cards:[]}
    const getParts=async()=>{
      if(!read)return [await Promise.all([
        readState(ctx,id,signal), hint||readTitle(ctx,id), readDecisionProjections(ctx,id,signal), backgroundReason(ctx,id,scheduled),
      ]),false,false]
      const [state,title,pending,background]=await Promise.all([
        read('snapshotState',id,s=>readState(ctx,id,s,true)),
        hint?{state:'ready',value:hint}:read('snapshotTitle',id,s=>readTitle(ctx,id,undefined,s,true)),
        read('snapshotDecisions',id,s=>readDecisionProjections(ctx,id,s,true)),
        read('snapshotBackground',id,s=>backgroundReason(ctx,id,scheduled,{signal:s,strict:true})),
      ])
      const pendingStatus=directory.get('schedulePending')||[state,pending,background].some(x=>x.state!=='ready')||(!state.value&&summary?.agentAvailable!==false)
      return [[state.value,title.value,pending.value||emptyDecisions,background.value],pendingStatus,title.state!=='ready']
    }
    const [[state,title,decisions,background],pendingStatus,titlePending] = await getParts()
    const pressure = decisions.pressure ?? null
    const pendingQuestions = decisions.questions.length
    const pendingCards = decisions.cards.length
    let status = background?'working':statusOf(summary, state)
    if (pendingQuestions > 0 || pendingCards > 0) status = 'needs-you'
    else if(pendingStatus && !['working','queued','needs-you'].includes(status))status='unknown'
    return {
      sessionId: entry.sessionId,
      tag: entry.tag || '',
      customLabel: entry.tag === '管家助手' ? entry.customLabel || '' : '',
      alias: entry.alias ?? null,
      title: title ?? null,
      display: entry.alias ?? title ?? entry.sessionId,
      status,
      ...(pendingStatus?{statePending:true}:{}),...(titlePending?{titlePending:true}:{}),
      pendingQuestions,
      pendingCards,
      pendingSummary: [...decisions.questions.map((q) => q.text), ...decisions.cards.map((c) => c.title)]
        .filter((s) => typeof s === 'string' && s !== '')
        .slice(0, 2),
      pendingItems: [
        ...decisions.questions.map((q) => ({
          kind: 'question',
          callId: q.callId,
          state: q.state,
          header: q.header ?? null,
          text: q.text,
        })),
        ...decisions.cards.map((c) => ({
          kind: 'action-card',
          callId: c.callId,
          title: c.title ?? '',
          text: c.text,
        })),
      ],
      background,
      running: Boolean(background) || summary?.running === true || state?.running === true,
      blank: summary?.blank === true,
      // 0.3.14：子代理会话（origin === 'subagent'）改模型走 subagents.selectModel，面板据此提示
      origin: typeof summary?.origin === 'string' ? summary.origin : null,
      agentAvailable: summary?.agentAvailable !== false,
      cwd: summary?.cwd ?? null,
      updatedAt: typeof summary?.updatedAt === 'number' ? summary.updatedAt : null,
      pendingInput: state?.pendingInput ?? [],
      queueCount: state?.queueCount ?? 0,
      model: modelOf(summary),
      pressure,
      addedBy: entry.addedBy ?? 'manual',
      pinned: entry.pinned === true,
      order: typeof entry.order === 'number' ? entry.order : 0,
      suggestReason: entry.suggestReason ?? null,
    }
  })

  rows.sort((a, b) => {
    const ranked=activityOrder(a,b)
    if(ranked) return ranked
    if (a.order !== b.order) return a.order - b.order
    return (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
  })
  return rows
}

/**
 * 给每个常用会话挂上它的 agent 子会话（主会话 → 子会话）。
 * 用 subagents.listDescendants —— 只读目录，不唤醒任何 Agent。
 * 子会话的行跟主会话行同一形状，外加 depth / parentId / activity。
 */
export async function attachDescendants(ctx, rows, signal, read, canSee=()=>true) {
  const subagents = getService(ctx, 'subagents')
  await mapLimited(rows, async row => {
    if(!read)signal?.throwIfAborted()
    row.children = []
    if (!subagents?.listDescendants) return
    let entries
    if(read){
      const result=await read('snapshotChildren',row.sessionId,s=>subagents.listDescendants(row.sessionId,s))
      if(result.state!=='ready'||!Array.isArray(result.value)){row.childrenPending=true;return}
      entries=result.value
    }else{
      try{entries=await subagents.listDescendants(row.sessionId,signal??NO_ABORT_SIGNAL)}
      catch{entries=[]}
    }
    if(read&&entries.some(e=>e?.kind==='diagnostic'))row.childrenPending=true
    const kids = (Array.isArray(entries) ? entries : []).filter((entry) => entry?.kind === 'child' && canSee(entry.id))
    for (const entry of kids) {
      row.children.push({
        sessionId: entry.id,
        // DSH navigation requires the immediate parent (never the watched root as a guess).
        parentId: entry.parentId ?? null,
        childMode: ['one-shot', 'continuable', 'external'].includes(entry.mode) ? entry.mode : 'unknown',
        depth: typeof entry.depth === 'number' ? entry.depth : 1,
        activity: entry.activity ?? 'inactive',
        label: entry.name ?? entry.label ?? null,
        hasChildren: entry.hasChildren === true,
      })
    }
  })
  return rows
}

/** 把事件流压成「人类能扫的细节」 */
export async function buildDetail(ctx, sessionId, { turns = 6, includeTools = false, events: preloaded, signal } = {}) {
  const events = Array.isArray(preloaded) ? preloaded : await readEvents(ctx, sessionId)
  // 0.3.10：面板默认读最近 20 轮、可继续加载更早上下文，这里不再把上限锁死在 20；
  // 仍留一个保护上限，避免一次把超长会话整个读出来。
  const wanted = Math.floor(Number(turns))
  const limit = Number.isFinite(wanted) && wanted > 0 ? Math.min(500, wanted) : 6

  // 按 turn 聚合：真实 DSH 的 user/message 事件本身没有 data.turn，
  // 要看它落在哪一轮，只能跟着事件流里的 turn/start 走（见 0.3.2 修复）。
  // 兼容旧数据：事件自带 data.turn 时仍以它为准；没有任何 turn/start 时归到第 0 轮。
  const byTurn = new Map()
  let scanned=0
  const yieldIO=()=>new Promise(resolve=>setImmediate(resolve))
  const explicitTurns = new Set()
  let currentTurn = 0
  for (const event of events) {
    if((++scanned & 2047)===0){await yieldIO();signal?.throwIfAborted()}
    const type = event?.type
    if (type === 'turn/start' || type === 'turn/end') {
      explicitTurns.add(typeof event?.data?.turn === 'number' ? event.data.turn : currentTurn)
    }
    if (type === 'turn/start') {
      currentTurn = typeof event?.data?.turn === 'number' ? event.data.turn : currentTurn + 1
    }
    let turn
    if (type === 'turn/end') {
      turn = typeof event?.data?.turn === 'number' ? event.data.turn : currentTurn
    } else if (typeof event?.data?.turn === 'number') {
      turn = event.data.turn
      explicitTurns.add(turn)
    } else {
      turn = currentTurn
    }
    if (type === 'assistant/chunk' || (!includeTools && (type === 'tool/call' || type === 'tool/result'))) continue
    if (!byTurn.has(turn)) byTurn.set(turn, [])
    byTurn.get(turn).push(event)
  }
  // 真实日志的 turn/start 之前还有表头、权限、命令这类事件；它们会落进「第 0 轮」但没有任何可读块。
  // 只保留「真正有内容」或「显式出现过 turn/start、turn/end、data.turn」的轮，别在详情里冒出一个空的第 0 轮。
  const meaningful = (turn) => explicitTurns.has(turn)
    || (byTurn.get(turn) || []).some((event) => event?.type === 'user/message' || event?.type === 'assistant/message')
  const turnKeys = [...byTurn.keys()].sort((a, b) => a - b).filter(meaningful)
  const keep = turnKeys.slice(-limit)

  const lineCountOf = (text) => Math.max(1, String(text ?? '').split('\n').length)
  const shouldCollapse = (text) => text.length > COLLAPSE_CHARS || lineCountOf(text) > COLLAPSE_LINES
  let eventTime
  const block = (kind, text) => {
    const value = String(text ?? '')
    const lines = lineCountOf(value)
    const item = { kind, text: value, lineCount: lines, ...(eventTime ? { at:eventTime } : {}) }
    if (kind === 'system-injection' || kind === 'auto-notify') item.collapsed = true
    else if ((kind === 'user' || kind === 'assistant') && shouldCollapse(value)) item.collapsed = true
    return item
  }
  /** 把一段文本里的系统注入拆出来；剩余正文返回给调用方。 */
  const splitInjection = (text) => {
    const source = String(text ?? '')
    const out = []
    let last = 0
    let match
    INJECTION_RE.lastIndex = 0
    while ((match = INJECTION_RE.exec(source)) !== null) {
      const before = source.slice(last, match.index)
      if (before.trim() !== '') out.push({ kind: 'injection', text: before })
      out.push({ kind: 'injection-full', text: match[0] })
      last = match.index + match[0].length
    }
    const rest = source.slice(last).replace(/<system-reminder\b[^]*$/i, '')
    if (rest.trim() !== '') out.push({ kind: 'injection', text: rest })
    return out
  }
  /** 文本逐块拆注入；已入库的图片只显示标记，不把附件索引、字节或路径暴露给共享详情。 */
  const userContentParts = (content) => {
    let blocks = []
    if (typeof content === 'string') blocks = [{ type: 'text', text: content }]
    else if (Array.isArray(content)) blocks = content
    else if (content && Array.isArray(content.content)) blocks = content.content
    const out = []
    for (const part of blocks) {
      if(part?.type==='image' && typeof part.attachment?.attachmentId==='string'){out.push(block('user','[图片附件]'));continue}
      if (!part || typeof part !== 'object' || part.type !== 'text' || typeof part.text !== 'string') continue
      for (const piece of splitInjection(part.text)) {
        if (piece.kind === 'injection-full') out.push(block('system-injection', piece.text))
        else out.push(block('user', piece.text))
      }
    }
    return out
  }

  const transcript = []
  const lines = []
  let budget = DEFAULT_DETAIL_BUDGET
  const push = (line) => {
    if (budget <= 0) return
    const text = line.length > budget ? `${line.slice(0, budget)}…` : line
    lines.push(text)
    budget -= text.length
  }

  for (const turn of keep) {
    if((++scanned & 15)===0){await yieldIO();signal?.throwIfAborted()}
    const turnBlocks = []
    const legacy = []
    push(`\n— 第 ${turn} 轮 —`)
    for (const event of byTurn.get(turn)) {
      if((++scanned & 255)===0){await yieldIO();signal?.throwIfAborted()}
      eventTime = event?.time
      const type = event?.type
      if (type === 'user/message') {
        // 兼容旧客户端：user/message 里若还有未识别到的注入片段，仍在这里拆开；注入不进 text。
        const parts = userContentParts(event.data?.message?.content ?? event.data?.content ?? event.data)
        // 0.3.6：自动通知是插件自己用 sessionController.prompt 发给总管家的消息，
        // 不是用户说的话。识别出来后单独成块，客户端渲染成居中的折叠提示条，不当成用户气泡。
        const sourceRpcId = typeof event.data?.source?.rpcId === 'string' ? event.data.source.rpcId : ''
        const autoNotifySource = sourceRpcId.startsWith('steward-auto-')
        // 本次用户事件内的正文合并成一个块（与原 textOf 语义一致）；注入块按出现位置独立成块。
        let userText = ''
        const flushUser = () => {
          if (/reminders_json\s*[:：]/i.test(userText)) userText=cleanVisibleText(userText)
          if (userText.trim() === '') { userText = ''; return }
          const isAutoNotify = autoNotifySource || userText.trimStart().startsWith('[自动通知]')
          turnBlocks.push(block(isAutoNotify ? 'auto-notify' : 'user', userText))
          userText = ''
        }
        for (const item of parts) {
          if (item.kind === 'system-injection') {
            flushUser()
            turnBlocks.push(item)
          } else {
            userText = userText === '' ? item.text : `${userText}\n${item.text}`
          }
        }
        flushUser()
      } else if (type === 'assistant/message') {
        const message = event.data?.message
        const raw = cleanVisibleText(textOf(message?.content))
        if (raw.trim() !== '') turnBlocks.push(block('assistant', raw))
        if (event.data?.interrupted) turnBlocks.push(block('note', '（这一轮被打断了）'))
      } else if (type === 'tool/call' && includeTools) {
        turnBlocks.push(block('tool', `${event.data?.name}(${clipArgs(event.data?.arguments)})`))
      } else if (type === 'tool/result' && includeTools) {
        const err = event.data?.error
        const message = event.data?.message
        const body = textOf(message?.content)
        if (err) turnBlocks.push(block('result', `✗ ${err.name}: ${clip(err.reason ?? '', 160)}`))
        else if (message?.isError === true) turnBlocks.push(block('result', body.trim() === '' ? '✗ 失败' : `✗ ${clip(body, 240)}`))
        else turnBlocks.push(block('result', '✓ 完成'))
      } else if (type === 'turn/end') {
        const reason = event.data?.reason
        // reason 可能是字符串，也可能是 { kind: 'completed' } 这样的对象（真实宿主）；
        // 正常结束不显示，其余只显示可读的 kind / message，绝不把对象直接拼成 [object Object]。
        const kind = typeof reason === 'string'
          ? reason
          : reason && typeof reason === 'object'
            ? (typeof reason.kind === 'string' ? reason.kind : (typeof reason.message === 'string' ? reason.message : ''))
            : ''
        if (kind !== '' && kind !== 'completed') turnBlocks.push(block('note', `（结束原因：${clip(kind, 160)}）`))
      }
    }
    transcript.push({ turn, blocks: turnBlocks })
    // 兼容旧客户端：text 不包含系统注入块
    for (const item of turnBlocks) {
      if (item.kind === 'system-injection') continue
      if (item.kind === 'user') push(`用户：${clip(item.text, 400)}`)
      else if (item.kind === 'assistant') push(`助手：${clip(item.text, 400)}`)
      else if (item.kind === 'auto-notify') push(`   [自动通知] ${clip(item.text, 400)}`)
      else if (item.kind === 'tool') push(`   工具：${clip(item.text, 400)}`)
      else if (item.kind === 'result') push(`   ${clip(item.text, 400)}`)
      else if (item.kind === 'note') push(`   ${item.text}`)
    }
  }

  return {
    sessionId,
    turns: keep,
    totalTurns: turnKeys.length,
    includeTools,
    transcript,
    text: lines.join('\n').trim(),
    truncated: budget <= 0,
  }
}

const INTERACTION_TOOLS = new Set(['steward_ask', 'steward_answer', 'steward_decide'])
// 目标会话回复的缓存有效期：发送时间没变时复用，避免每 2 秒重读整份大日志；
// 过期后再读一次，保证「子会话后来又回了新内容」不会被永久缓存挡住。
const INTERACTION_REPLY_TTL_MS = 20000

function parseToolArguments(raw) {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string' || raw === '') return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/** 把一次子会话操作的参数压成「发过去的内容」文本 */
function interactionTextOf(name, args) {
  if (name === 'steward_ask') return String(args?.text ?? '')
  if (name === 'steward_answer') {
    const list = Array.isArray(args?.answers) ? args.answers : []
    if (list.length === 0) return ''
    return list.map((item) => {
      const picked = Array.isArray(item?.selected) ? item.selected.map(String) : []
      const custom = typeof item?.custom === 'string' && item.custom !== '' ? [item.custom] : []
      const parts = [...picked, ...custom]
      return `${String(item?.id ?? '?')} → ${parts.length > 0 ? parts.join(' / ') : '（空）'}`
    }).join('\n')
  }
  if (name === 'steward_decide') {
    const verb = String(args?.verb ?? '').trim()
    const payload = args?.payload && typeof args.payload === 'object' && Object.keys(args.payload).length > 0
      ? ` ${JSON.stringify(args.payload)}`
      : ''
    return verb === '' ? '' : `${verb}${payload}`
  }
  return ''
}

/**
 * 0.3.2：从总管家的事件流里提取「它对这些子会话做了什么」：
 * 扫 tool/call 里的 steward_ask / steward_answer / steward_decide，拿到目标会话与发出内容；
 * 再去目标会话读最近一条「发送时间之后」的助手文本作为子会话返回。
 * 结果按目标会话分组（一次操作可能发给很多个会话 → 一组一张卡片），最近有往来的排前面。
 */
export async function collectInteractions(ctx, events, { resolveName, maxTargets = 24, cache, turns, latestOnly = false } = {}) {
  const list = Array.isArray(events) ? events.filter(e=>e?.type !== 'assistant/chunk') : []
  if (!list.some(e=>e?.type === 'tool/call' && INTERACTION_TOOLS.has(e.data?.name))) return []
  const turnFilter = Array.isArray(turns) ? new Set(turns) : null
  // 0.3.4：真实 DSH 的 tool/call 往往不带 data.turn，必须跟 turn/start 走才能知道它属于哪一轮。
  // 0.3.6：往来是「历史记录」，不是「当前状态」。默认返回查看窗口内所有轮次的触发，
  // 并按（目标会话 + 触发轮次）分组，由客户端挂回各自轮次的管家气泡；
  // 否则新来一轮普通聊天（尤其是自动通知触发的新回合）会把之前所有子会话卡片顶掉。
  // latestOnly 仍保留显式语义：调用方明确要「只看最新一轮」时才用。
  const turnOf = new Map()
  const explicitTurns = new Set()
  let currentTurn = 0
  for (const event of list) {
    const type = event?.type
    if (type === 'turn/start' || type === 'turn/end') {
      explicitTurns.add(typeof event?.data?.turn === 'number' ? event.data.turn : currentTurn)
    }
    if (type === 'turn/start') {
      currentTurn = typeof event?.data?.turn === 'number' ? event.data.turn : currentTurn + 1
    }
    let turn
    if (type === 'turn/end') turn = typeof event?.data?.turn === 'number' ? event.data.turn : currentTurn
    else if (typeof event?.data?.turn === 'number') {
      turn = event.data.turn
      explicitTurns.add(turn)
    } else turn = currentTurn
    turnOf.set(event, turn)
  }
  let latestTurn=null
  if(latestOnly)for(const event of list){
    const turn=turnOf.get(event)
    if(explicitTurns.has(turn)||event?.type==='user/message'||event?.type==='assistant/message'){
      if(latestTurn===null || turn>latestTurn)latestTurn=turn
    }
  }
  const scopeToLatest = latestOnly && latestTurn!==null
  const results = new Map()
  for (const event of list) {
    if (event?.type !== 'tool/result') continue
    const message = event.data?.message
    const callId = message?.toolCallId ?? message?.source?.callId ?? event.data?.callId
    if (typeof callId === 'string' && callId !== '') results.set(callId, event)
  }

  // 同一次发送：按「目标会话 + 触发轮次」分组，每个轮次各自一张卡片。
  const groups = new Map()
  for (const event of list) {
    if (event?.type !== 'tool/call') continue
    const name = event.data?.name
    if (!INTERACTION_TOOLS.has(name)) continue
    const eventTurn = turnOf.get(event)
    if (turnFilter && !turnFilter.has(eventTurn)) continue
    if (scopeToLatest && eventTurn !== latestTurn) continue
    const args = parseToolArguments(event.data?.arguments)
    if (!args) continue
    const target = String(args.session ?? args.sessionId ?? '').trim()
    if (target === '') continue
    const callId = typeof event.data?.callId === 'string' ? event.data.callId : ''
    const result = callId !== '' ? results.get(callId) : null
    const resultText = textOf(result?.data?.message?.content)
    const failed = Boolean(result?.data?.message?.isError) || /^发送失败/.test(resultText) || /^✗/.test(resultText)
    const at = typeof event.time === 'number' ? event.time : null
    const item = {
      action: name.slice('steward_'.length),
      text: interactionTextOf(name, args),
      mode: name === 'steward_ask' ? (args.mode === 'steer' ? 'steer' : 'queue') : null,
      at,
      seq: typeof event.seq === 'number' ? event.seq : null,
      // 0.3.5：往来挂在触发的这一轮管家气泡上，前端按 turn 归属
      turn: eventTurn,
      failed,
      ...(resultText !== '' && failed ? { error: clip(resultText, 200) } : {}),
    }
    const groupKey = `${target}\u0000${eventTurn}`
    if (!groups.has(groupKey)) groups.set(groupKey, { sessionId: target, turn: eventTurn, sent: [] })
    groups.get(groupKey).sent.push(item)
  }

  const ranked = [...groups.values()]
    .map((group) => ({
      ...group,
      sent: group.sent.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || (a.seq ?? 0) - (b.seq ?? 0)),
    }))
    .sort((a, b) => {
      const last = (group) => Math.max(...group.sent.map((item) => item.at ?? 0), 0)
      return last(b) - last(a)
    })
    // maxTargets 现在限制的是「卡片数」（一条发送触发一张卡），同一会话可以跨轮出现多张。
    .slice(0, Math.max(1, maxTargets))

  const out = []
  // 同一目标的多个轮次卡片共用一次事件流读取；回复按 [since, 下一次发送) 区间截取，
  // 避免旧轮卡片把后来那一轮的回复也显示成自己的返回。
  const bySession = new Map()
  for (const group of ranked) {
    if (!bySession.has(group.sessionId)) bySession.set(group.sessionId, [])
    bySession.get(group.sessionId).push(group)
  }
  await mapLimited([...bySession], async ([sessionId, sessionGroups]) => {
    const allSendsAt = []
    for (const group of sessionGroups) {
      for (const item of group.sent) if (typeof item.at === 'number') allSendsAt.push(item.at)
    }
    allSendsAt.sort((a, b) => a - b)
    const sinceList = sessionGroups.map((group) => {
      const sendsWithAt = group.sent.filter((item) => typeof item.at === 'number')
      return sendsWithAt.length > 0 ? Math.max(...sendsWithAt.map((item) => item.at)) : null
    })
    const needsRead = sessionGroups.some((group, index) => {
      const key = `${sessionId}\u0000${group.turn}\u0000${sinceList[index] ?? ''}`
      const cached = cache && typeof cache.get === 'function' ? cache.get(key) : null
      return !(cached && cached.since === sinceList[index] && cached.reply !== null
        && (typeof cached.at !== 'number' || Date.now() - cached.at < INTERACTION_REPLY_TTL_MS))
    })
    let targetEvents = null
    if (needsRead) {
      try {
        targetEvents = await readEvents(ctx, sessionId)
      } catch {
        targetEvents = null
      }
    }
    let display = sessionId
    const nameKey = `${sessionId}\u0000name`
    const cachedName = cache && typeof cache.get === 'function' ? cache.get(nameKey) : null
    if (cachedName && typeof cachedName === 'string' && cachedName !== '') {
      display = cachedName
    } else if (typeof resolveName === 'function') {
      try {
        const resolved = await resolveName(sessionId)
        if (typeof resolved === 'string' && resolved.trim() !== '') display = resolved.trim()
      } catch {
        /* 名字读不到就用 sessionId，不影响卡片本身 */
      }
      if (cache && typeof cache.set === 'function') cache.set(nameKey, display)
    }
    for (let index = 0; index < sessionGroups.length; index++) {
      const group = sessionGroups[index]
      const since = sinceList[index]
      const sent = group.sent.length > 30 ? group.sent.slice(-30) : group.sent
      const cacheKey = `${sessionId}\u0000${group.turn}\u0000${since ?? ''}`
      const cached = cache && typeof cache.get === 'function' ? cache.get(cacheKey) : null
      const cachedFresh = Boolean(cached && cached.since === since && cached.reply !== null
        && (typeof cached.at !== 'number' || Date.now() - cached.at < INTERACTION_REPLY_TTL_MS))
      let reply = cachedFresh ? cached.reply : null
      if (!cachedFresh) {
        // 本次发送之后的回复，最多取到「同一会话下一次发送」之前。
        const nextAt = since === null ? null : (allSendsAt.find((at) => at > since) ?? null)
        reply = null
        if (targetEvents !== null) {
          for (const event of targetEvents) {
            if (event?.type !== 'assistant/message') continue
            const text = textOf(event.data?.message?.content)
            if (text.trim() === '') continue
            const at = typeof event.time === 'number' ? event.time : null
            if (since !== null && at !== null && at < since) continue
            if (nextAt !== null && at !== null && at >= nextAt) continue
            reply = {
              text,
              ...(at !== null ? { at } : {}),
              ...(typeof event.seq === 'number' ? { seq: event.seq } : {}),
              ...(typeof event.data?.turn === 'number' ? { turn: event.data.turn } : {}),
            }
          }
        }
        if (cache && typeof cache.set === 'function' && targetEvents !== null) {
          cache.set(cacheKey, { display, since, reply, at: Date.now() })
        }
      }
      out.push({
        sessionId,
        display,
        turn: group.turn,
        sent,
        reply,
      })
    }
  })
  out.sort((a, b) => {
    const last = (item) => Math.max(
      typeof item.reply?.at === 'number' ? item.reply.at : 0,
      ...item.sent.map((m) => m.at ?? 0),
      0,
    )
    return last(b) - last(a)
  })
  return out
}

/** 从事件里捞「要人拍板」的迹象：提问、失败、子代理 blocked */
export async function detectAttention(ctx, sessionId, preloaded, {signal,skipDecisions=false}={}) {
  const decisions = skipDecisions?{questions:[],cards:[]}:await readDecisionProjections(ctx, sessionId,signal)
  signal?.throwIfAborted()
  const events = preloaded ?? await readEvents(ctx, sessionId,{signal})
  const hits = []
  for (let i=events.length-1; i>=0 && hits.length<8; i--) {
    const event = events[i]
    const type = event?.type
    if (type === 'tool/result' && event.data?.error) {
      hits.push({
        kind: 'tool-error',
        at: event.time ?? null,
        text: clip(`${event.data.error.name}: ${event.data.error.reason ?? ''}`, 200),
      })
    }
    if (type === 'assistant/message') {
      const body = cleanVisibleText(textOf(event.data?.message?.content))
      if (body.includes('task_report') && /blocked|needs_auth/.test(body)) {
        hits.push({ kind: 'subagent-blocked', at: event.time ?? null, text: clip(body, 200) })
      }
    }
  }
  // 挂起的问题和行动卡排在前面：它们才是「现在真的等你」的东西，而且能直接点。
  return [...decisions.questions, ...decisions.cards, ...hits.reverse()]
}
