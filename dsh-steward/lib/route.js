import {queueSummary,summaryState} from './summary-work.js'
import {setMaxListeners} from 'node:events'
import { parseReport } from './report-delivery.js'
import {isWorklogView, worklogArguments} from './worklog.js'
import {WorklogError} from './worklog-store.js'
import { singleRead, deadline, createReadLanes } from './perf-read.js'
import { createExportReview } from './export-review.js'
// dsh-steward / lib/route.js
// 面板用的 HTTP 端点：POST /api/steward/<op>
// 走 ctx.connection.fetch.register —— 信任与鉴权由宿主 Connection 统一处理，
// 所以面板拿到的请求已经是「已认证的 owner」请求。

import { recentChat, buildRows, buildDetail, detectAttention, attachDescendants, readEvents, readTitle, collectInteractions, readQuestionState, readModelCatalog, setSessionModel, NO_ABORT_SIGNAL } from './observe.js'
import { editMemo, memos } from './memo.js'
import { dispatchHistory,dispatchHistoryItems } from './long-query.js'
import {control,createHelp,proposeHelper} from './dispatch-control.js'
import { decisionWaitMinutes, validDecisionWait } from './decision.js'
import { collectBoard } from './board.js'
import { agenda } from './planner.js'
import { generateOutline } from './outline.js'
import { liveRows,liveSummary,decisionTodos,pendingOutline,scheduleTargets } from './activity.js'
import {labelPlan,persistLabel,parseLabelCommand} from './session-label.js'
import { changeGroups, suggestGroups, diagnostics } from './groups.js'
import { saveGeneration } from './generation.js'
import { sessionUsage } from './usage.js'
import { generateSessionSummaries, summaryTableMarkdown } from './summary.js'
import { answerQuestion, decideCard } from './act.js'
import { qrSvg } from './qr.js'
import { createStewardShare, errorText, shareFailure, probeLiveshare } from './share.js'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { buildOverviewHtml, overviewOutputDir, renderOverview as defaultRenderOverview } from './overview.js'

const PREFIX = '/api/steward'

/**
 * 一键打开总览图 / 打开所在文件夹（0.3.9）：
 * 优先走宿主 desktopFiles 服务（桌面端用它自己的打开逻辑）；不可用或拒绝时
 * 退回本机 OS 命令。只接受总览输出目录里的文件，不接受任意路径。
 */
async function openHostTarget(ctx, targetPath, action) {
  const desktopFiles = ctx && typeof ctx.get === 'function' ? ctx.get('desktopFiles') : null
  if (desktopFiles && typeof desktopFiles.open === 'function') {
    let canOpen = true
    try {
      if (typeof desktopFiles.canOpen === 'function') canOpen = desktopFiles.canOpen() !== false
    } catch {
      canOpen = false
    }
    if (canOpen) {
      try {
        await desktopFiles.open(action === 'reveal' ? { path: targetPath, action: 'reveal' } : { path: targetPath }, NO_ABORT_SIGNAL)
        return { via: 'desktopFiles' }
      } catch (err) {
        // desktopFiles 只接受它自己映射过的路径；宿主账号目录下的总览文件可能被拒，退回 OS 命令
      }
    }
  }
  const platform = process.platform
  let command
  let args
  if (platform === 'win32') {
    if (action === 'reveal') {
      command = 'explorer.exe'
      args = [`/select,"${targetPath}"`]
    } else {
      command = 'cmd.exe'
      // 路径可能带空格：给 start 的标题位留空，路径自己加引号
      args = ['/d', '/c', 'start', '', `"${targetPath}"`]
    }
  } else if (platform === 'darwin') {
    command = 'open'
    args = action === 'reveal' ? ['-R', targetPath] : [targetPath]
  } else {
    command = 'xdg-open'
    args = action === 'reveal' ? [path.dirname(targetPath)] : [targetPath]
  }
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.unref()
  return { via: 'os' }
}

function rememberOverview(ledger, result) {
  if (!result || result.ok !== true || typeof result.path !== 'string' || result.path === '') return
  const record = {
    path: result.path,
    format: typeof result.format === 'string' ? result.format : '',
    at: new Date().toISOString(),
  }
  try {
    return ledger.mutate((state) => {
      if (!state.settings || typeof state.settings !== 'object') state.settings = {}
      state.settings.lastOverview = record
    })
  } catch {
    return undefined
  }
}

/** 没记录过 lastOverview 时，在总览目录里找最近生成的一份（兼容升级前已生成的文件）。 */
function latestOverviewPath(dir) {
  try {
    const names = fs.readdirSync(dir).filter((name) => /^overview-.*\.(png|html)$/i.test(name))
    if (names.length === 0) return ''
    const files = names.map((name) => {
      const full = path.join(dir, name)
      let mtime = 0
      try { mtime = fs.statSync(full).mtimeMs } catch { mtime = 0 }
      return { full, mtime, png: /\.png$/i.test(name) }
    })
    files.sort((a, b) => (b.mtime - a.mtime) || (Number(b.png) - Number(a.png)))
    return files[0].full
  } catch {
    return ''
  }
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** 纯数据结果：HTTP 路由把它包成 Response，Typert Remote 直接返回它。 */
function fail(message, code = 'steward/failed', details) {
  return { ok: false, error: details === undefined ? { code, message } : { code, message, details } }
}

function pass(value) {
  return { ok: true, value }
}

function fingerprint(value) {
  try {
    return createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 16)
  } catch {
    return String(Date.now())
  }
}

/** 把主会话行补上它的 agent 子会话（带完整状态），形成「主会话 → 子会话」两层。 */
async function withChildren(ctx, rows, directory, signal, read, canSee) {
  await attachDescendants(ctx, rows, signal,read,canSee)
  const childEntries = []
  for (const row of rows) {
    for (const child of row.children || []) {
      childEntries.push({ sessionId: child.sessionId, alias: null, tag:row.tag, order: child.depth })
    }
  }
  if (childEntries.length === 0) return rows
  const childRows = await buildRows(ctx, [...new Map(childEntries.map(e=>[e.sessionId,e])).values()], directory, signal, read)
  const byId = new Map(childRows.map((item) => [item.sessionId, item]))
  for (const row of rows) {
    row.children = (row.children || []).map((child) => ({
      ...(byId.get(child.sessionId) || {}),
      display: byId.get(child.sessionId)?.title || child.label || child.sessionId,
      tag:row.tag,
      parentId: child.parentId,
      childMode: child.childMode,
      depth: child.depth,
      activity: child.activity,
      label: child.label,
      hasChildren: child.hasChildren,
      sessionId: child.sessionId,
    }))
  }
  return rows
}

/** 面板 op 的核心实现。HTTP 路由与 Typert Remote 共用。 */
export function createOps(deps) {
  const { getCtx, ledger, confirms, getStewardId } = deps
  // 0.4.0：飞书通道实例由 index.js 创建（全局单例），通过 deps.feishu 传进来；
  // 同一个实例也负责把面板 op 的 handle 挂进 index.js 的桥，供卡片按钮/指令调用。
  const exportReview = createExportReview(deps.exportLimits)
  let exportTask=null
  // A host without cancellation may settle late. Do not enqueue another read of
  // that session behind it; clean up the observation as soon as it returns.
  const pendingSources=new Map(), pendingTitles=new Map()
  function source(ctx,id,signal){
    let read=pendingSources.get(id)
    if(!read){
      if(pendingSources.size>=64)throw Error('宿主正在处理历史读取，请稍后重试')
      read=readEvents(ctx,id,{strict:true,signal});pendingSources.set(id,read)
      const clear=()=>{if(pendingSources.get(id)===read)pendingSources.delete(id)}
      read.then(clear,clear)
    }
    return read
  }
  function exportTitle(ctx,id){
    let pending=pendingTitles.get(id)
    if(!pending){
      if(pendingTitles.size>=64)return id
      const raw=readTitle(ctx,id,id)
      pending=deadline(raw,300,'optional title').catch(()=>id)
      pendingTitles.set(id,pending)
      const clear=()=>{if(pendingTitles.get(id)===pending)pendingTitles.delete(id)}
      raw.then(clear,clear)
    }
    return pending
  }
  const feishu = deps.feishu ?? null

  // 增量轮询状态（PRD FR-7 / T9）：cursor 只在内容变化时前进；
  // fingerprints 记录「上一次被任何 snapshot 调用看到的内容」的键 → 串，用于计算 items / removed。
  const delta = {
    seq: 0,
    cursor: null,
    fingerprints: null,
    primed: false,
    history: new Map(),
    suggestions: [],
    shares: [],
    suggestPool: [],
  }
  const HISTORY_LIMIT = 8
  // 0.3.2：子会话往来卡片读取目标会话回复的缓存（避免 2s 刷新重复读整份大日志）
  const interactionCache = new Map()
  const detailTargets = new Map()

  async function entries() {
    return Object.values(ledger.snapshot().watch)
  }

  let shareGeneration=0, shareResult=null
  let requestedSnapshot=0, emittedSnapshot=0
  const readShares = singleRead(deps.shareBudgetMs ?? 250, '分享列表响应慢，本次未更新；不影响会话状态')
  const limits={snapshotDirectory:2,snapshotSchedule:2,snapshotState:24,snapshotTitle:18,snapshotDecisions:24,snapshotBackground:16,snapshotChildren:14}
  const snapshotReads=Object.fromEntries(Object.entries(limits).map(([name,limit])=>[name,createReadLanes({limit,retryMs:deps.snapshotRetryMs??1200})]))
  const stageMs={snapshotDirectory:325,snapshotSchedule:180,snapshotState:225,snapshotTitle:200,snapshotDecisions:225,snapshotBackground:150,snapshotChildren:375}
  async function measure(name,fn){
    const start=performance.now()
    try{const value=await fn();deps.perfStats?.note(name,performance.now()-start);return value}
    catch(e){deps.perfStats?.note(name,performance.now()-start,true);throw e}
  }
  async function snapshot() {
    const signal=AbortSignal.timeout(deps.snapshotBudgetMs??1600)
    setMaxListeners(0,signal)
    const start=performance.now()
    const value=await buildSnapshot(signal)
    deps.perfStats?.note('snapshot',performance.now()-start,!!value.snapshotHealth?.length)
    return value
  }
  function canSeeSession(ctx,id){
    try{const access=ctx.get('remoteAccess');return typeof id==='string'&&(!access?.allows||access.allows({kind:'session',id})===true)}catch{return false}
  }
  async function buildSnapshot(signal) {
    const ctx=getCtx(), health=new Set()
    const canSee=id=>canSeeSession(ctx,id)
    const read=async(name,id,fn)=>{
      const start=performance.now()
      // Recheck host access each time a shared result is consumed; a successful
      // owner's lookup is never by itself proof that a viewer may read it.
      const v=id&&!canSee(id)?{state:'denied'}:await snapshotReads[name](id,fn,deps.snapshotStageMs??stageMs[name],signal)
      if(v.state!=='ready')health.add(name)
      deps.perfStats?.note(name,performance.now()-start,v.state!=='ready')
      return id&&!canSee(id)?{state:'denied'}:v
    }
    const directory=new Map(), controller=ctx.get('sessionController')
    const [catalog,schedule]=await Promise.all([
      controller?.list?read('snapshotDirectory','',s=>controller.list({},s)):{state:'ready',value:{items:[]}},
      read('snapshotSchedule','',s=>scheduleTargets(ctx,{signal:s,strict:true})),
    ])
    directory.set('items',Array.isArray(catalog?.value?.items)?catalog.value.items.filter(i=>canSee(i.sessionId)):[])
    directory.set('scheduled',schedule.value||new Set())
    directory.set('schedulePending',schedule.state!=='ready')
    // The allow-list is current and does not depend on the host's optional
    // whole-library directory. A timeout is never a removal from this list.
    const startState=ledger.snapshot()
    const main=await buildRows(ctx,Object.values(startState.watch).filter(e=>canSee(e.sessionId)),directory,signal,read)
    const rows=await withChildren(ctx,main,directory,signal,read,canSee)
    // While read work was outstanding the owner could remove a watch entry.
    const state=ledger.snapshot()
    const present=new Set()
    for(let i=rows.length-1;i>=0;i--){
      const row=rows[i], entry=state.watch[row.sessionId]
      if(!entry||!canSee(row.sessionId))rows.splice(i,1)
      else{
        present.add(row.sessionId)
        row.tag=entry.tag||'';row.customLabel=entry.tag==='管家助手'?entry.customLabel||'':'';row.alias=entry.alias??null
        row.display=row.alias??row.title??row.sessionId
        row.pinned=entry.pinned===true
        row.children=(row.children||[]).filter(c=>canSee(c.sessionId))
      }
    }
    // A write can add a watch entry during a concurrently running poll. Retain
    // the newly authorized entry as a shell until the next live observation.
    for(const entry of Object.values(state.watch)){
      const {sessionId,alias,tag,pinned,order}=entry
      if(present.has(sessionId)||!canSee(sessionId))continue
      health.add('snapshotState')
      rows.push({sessionId,alias,display:alias??sessionId,tag:tag||'',customLabel:tag==='管家助手'?entry.customLabel||'':'',pinned:!!pinned,order,
        status:'unknown',statePending:true,childrenPending:true,children:[],agentAvailable:false})
    }

    liveRows(rows,state)
    // 提纲首行：总览表格里给它一列，但只读一行，别把整段提纲塞进快照
    for (const row of rows) {
      row.pendingModel = state.switches?.find(p=>p.sessionId===row.sessionId)?.selection
      for (const child of row.children || []) child.pendingModel=state.switches?.find(p=>p.sessionId===child.sessionId)?.selection
      const stored = state.outline[row.sessionId]
      const first = stored?.outline ? String(stored.outline).split('\n').find((line) => line.trim() !== '') : null
      row.outlineFirstLine = first ? first.trim().slice(0, 40) : null
    }

    let suggestions = []
    try {
      const items = directory.get('items') || []
      const watched = new Set(Object.keys(state.watch))
      suggestions = items
        .filter((item) => !watched.has(item.sessionId))
        .filter((item) => {
          const title = item.projections?.values?.title
          return typeof title === 'string' && title.trim() !== ''
        })
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .slice(0, 8)
        .map((item) => ({
          sessionId: item.sessionId,
          title: item.projections?.values?.title ?? null,
          updatedAt: item.updatedAt ?? null,
          running: item.running === true,
          reason: '最近有活动',
        }))
    } catch {
      suggestions = []
    }

    let shares = []
    let sharesError = null
    let shareCapability = null
    try {
      const service = ctx.get('liveshareShares')
      if (service) {
        const gen=shareGeneration
        const value = shareResult?.service===service && shareResult.until>Date.now()?shareResult.value:
          await measure('shareList',()=>readShares(async()=>{
            const fresh=await service.list()
            if(gen!==shareGeneration)throw Error('分享列表已改变，请刷新')
            shareResult={service,value:fresh,until:Date.now()+1800}
            return fresh
          }))
        if(gen!==shareGeneration)throw Error('分享列表已改变，请刷新')
        shares = (value?.shares ?? []).map((share) => ({
          shareId: share.shareId,
          link: share.link ?? '',
          sessionId: share.sessionId ?? null,
          sessionMode: share.sessionMode ?? null,
        }))
      } else {
        shareCapability = await probeLiveshare(service)
      }
    } catch (err) {
      shares = []
      sharesError = `读取分享列表失败（阶段 list）：${errorText(err)}`
      shareCapability = { available: false, stage: 'service-error', message: sharesError }
    }

    const savedSummary=state.digest?.summary
    const stewardId=state.settings.stewardId
    const stewardVisible=typeof stewardId!=='string'||canSee(stewardId)
    const inScope=id=>!id||canSee(id)
    const summary=liveSummary(savedSummary&&{...savedSummary,rows:(savedSummary.rows||[]).filter(r=>canSee(r.sessionId))},rows,state)
    if(summary) summary.markdown=summaryTableMarkdown(summary.rows)
    return {
      longQueries:stewardVisible?(state.longQueries||[]).filter(j=>!j.strictReceipt&&j.owner===stewardId&&inScope(j.helper)&&(j.targets||[]).every(canSee)).slice(-100):[],
      requests:stewardVisible?[...(deps.requests?.values()||[])].filter(r=>r.owner===stewardId&&r.expires>Date.now()):[],
      inbox:stewardVisible?(deps.inbox?.current()||[]).filter(q=>canSee(q.sessionId)):[],
      decisions:stewardVisible?(state.decisions||[]).filter(d=>d.owner===stewardId&&canSee(d.sessionId)).slice(0,100):[],
      stewardId:stewardVisible?stewardId:null,
      settings:stewardVisible?state.settings:{},
      // 0.3.3：摘要条直接显示总管家自己的提纲全文（其它行的提纲仍只给首行，别整表都塞长文本）
      stewardOutline: stewardVisible?pendingOutline(state.outline[stewardId]?.outline||null,rows):null,
      rows,
      snapshotHealth:[...health].sort(),
      suggestions,
      suggestPool: Object.values(state.suggest ?? {}).filter(i=>canSee(i.sessionId)),
      shares:shares.filter(share=>inScope(share.sessionId)),
      sharesError,
      shareCapability,
      // 0.3.13：常用会话汇总落库（自动生成与手动生成共用），刷新页面/重连后仍能看到最近一次结果。
      memos: decisionTodos(rows).concat(memos(state).filter(item=>inScope(item.sessionId)).map(item => ({
        ...item, ownTag:item.tag||'', tag:item.tag || state.watch[item.sessionId]?.tag || '', project: rows.find(row => row.sessionId === item.sessionId)?.display || item.project,
      }))),
      jobs: agenda(state).filter(item=>inScope(item.sessionId)),
      summary,
      outlineAuto: state.settings.outlineAuto,
      confirmStoreSize: confirms.size(),
      // 0.4.0：飞书分享通道状态（只含可读状态，不含 Secret）
      feishu: feishu ? feishu.status() : { state: 'unavailable' },
    }
  }

  function currentFingerprints(value) {
    const map = new Map()
    const add = (prefix, row) => {
      if (!row || typeof row !== 'object' || typeof row.sessionId !== 'string') return
      map.set(prefix + row.sessionId, JSON.stringify(row))
      for (const child of Array.isArray(row.children) ? row.children : []) {
        if (child && typeof child === 'object' && typeof child.sessionId === 'string') {
          map.set(prefix + row.sessionId + '#' + child.sessionId, JSON.stringify(child))
        }
      }
    }
    for (const row of value.rows) add('r:', row)
    for (const item of value.suggestions ?? []) map.set('sg:' + (item?.sessionId ?? ''), JSON.stringify(item))
    for (const share of value.shares ?? []) map.set('sh:' + (share?.shareId ?? ''), JSON.stringify(share))
    for (const item of value.suggestPool ?? []) map.set('sp:' + (item?.sessionId ?? ''), JSON.stringify(item))
    map.set('meta', JSON.stringify({
      stewardId: value.stewardId,
      settings: value.settings,
      outlineAuto: value.outlineAuto,
      sharesError: value.sharesError,
      shareCapability: value.shareCapability,
    }))
    map.set('snapshotHealth',JSON.stringify(value.snapshotHealth))
    map.set('longQueries',JSON.stringify(value.longQueries))
    map.set('questions',JSON.stringify([value.inbox,value.decisions,value.requests]))
    map.set('so', JSON.stringify(value.stewardOutline ?? null))
    map.set('memos', JSON.stringify(value.memos))
    map.set('jobs', JSON.stringify(value.jobs))
    map.set('sm', JSON.stringify(value.summary ?? null))
    map.set('fs', JSON.stringify(value.feishu ?? null))
    return map
  }

  function sameFingerprints(a, b) {
    if (a.size !== b.size) return false
    for (const [key, value] of a) {
      if (b.get(key) !== value) return false
    }
    return true
  }

  function makeCursor(seq) {
    return `c-${seq}`
  }

  function remember() {
    if (!delta.cursor || !delta.fingerprints) return
    delta.history.set(delta.cursor, {
      fingerprints: new Map(delta.fingerprints),
      suggestions: delta.suggestions,
      shares: delta.shares,
      suggestPool: delta.suggestPool,
    })
    while (delta.history.size > HISTORY_LIMIT) {
      const oldest = delta.history.keys().next().value
      delta.history.delete(oldest)
    }
  }

  /**
   * 全量快照 + 增量游标（PRD FR-7 / T9）：
   * - 不带 since：返回完整 rows + 当前 cursor。
   * - 带 since：返回 items（新增或变更的 rows）+ removed（被移除的 sessionId）+ 新 cursor；
   *   未变化的旧条目不出现在 items，由客户端保留。
   * - 状态无变化时 cursor 保持不变；有变化时前进；首次之后的再读也前进一次，建立稳定基线。
   */
  async function snapshotWithCursor(since) {
    const request=++requestedSnapshot
    const value=await snapshot()
    // An older renderer request may finish after a newer, healthier refresh.
    // Only a newer build advances the global cursor. No stale rows are sent.
    if(request<emittedSnapshot)return {superseded:true}
    emittedSnapshot=request
    const next=currentFingerprints(value)
    const prev = delta.fingerprints
    const sinceStr = typeof since === 'string' ? since : ''

    if (prev === null) {
      delta.seq = 1
      delta.fingerprints = next
      delta.cursor = makeCursor(delta.seq)
      delta.primed = false
      delta.suggestions = value.suggestions
      delta.shares = value.shares
      delta.suggestPool = value.suggestPool
      remember()
      return { ...value, cursor: delta.cursor }
    }

    const changed = !sameFingerprints(prev, next)
    if (changed || !delta.primed) {
      delta.seq += 1
      delta.fingerprints = next
      delta.cursor = makeCursor(delta.seq)
      delta.primed = true
    }

    delta.suggestions = value.suggestions
    delta.shares = value.shares
    delta.suggestPool = value.suggestPool

    // since 就是最新游标：内容没变 → 直接回空增量（不整表重发）
    if (sinceStr && sinceStr === delta.cursor) {
      remember()
      return { cursor: delta.cursor, items: [], removed: [], confirmStoreSize: value.confirmStoreSize }
    }
    const base = sinceStr ? delta.history.get(sinceStr) : null
    remember()

    if (!base) {
      // 首次加载 / 手动刷新 / 客户端游标已过期：回全量，让客户端重新对齐
      return { ...value, cursor: delta.cursor }
    }

    const items = []
    for (const row of value.rows) {
      const old = base.fingerprints.get('r:' + row.sessionId)
      if (old !== JSON.stringify(row)) {
        items.push(row)
        continue
      }
      const children = Array.isArray(row.children) ? row.children : []
      const childChanged = children.some((child) => {
        if (!child || typeof child !== 'object' || typeof child.sessionId !== 'string') return false
        return base.fingerprints.get('r:' + row.sessionId + '#' + child.sessionId) !== JSON.stringify(child)
      })
      if (childChanged) items.push(row)
    }
    const alive = new Set(value.rows.map((row) => row.sessionId))
    const removed = []
    for (const key of base.fingerprints.keys()) {
      if (!key.startsWith('r:') || key.includes('#')) continue
      const id = key.slice(2)
      if (!alive.has(id)) removed.push(id)
    }

    // 0.3.3：settings 变化（例如换总管家头像）时，增量里也要带上新 settings / stewardId，
    // 否则客户端靠增量刷新永远看不到头像更新，只能等一次全量。
    const suggestionsChanged = JSON.stringify(base.suggestions) !== JSON.stringify(value.suggestions)
    const sharesChanged = JSON.stringify(base.shares) !== JSON.stringify(value.shares)
    const suggestPoolChanged = JSON.stringify(base.suggestPool) !== JSON.stringify(value.suggestPool)
    const metaChanged = base.fingerprints.get('meta') !== next.get('meta')
    const outlineChanged = base.fingerprints.get('so') !== next.get('so')
    const summaryChanged = base.fingerprints.get('sm') !== next.get('sm')
    const feishuChanged = base.fingerprints.get('fs') !== next.get('fs')

    return {
      cursor: delta.cursor,
      items,
      removed,
      ...(metaChanged ? { stewardId: value.stewardId, settings: value.settings, outlineAuto: value.outlineAuto } : {}),
      ...(base.fingerprints.get('snapshotHealth')!==next.get('snapshotHealth')?{snapshotHealth:value.snapshotHealth}:{}),
      ...(base.fingerprints.get('longQueries')!==next.get('longQueries')?{longQueries:value.longQueries}:{}),
      ...(base.fingerprints.get('questions')!==next.get('questions')?{inbox:value.inbox,decisions:value.decisions,requests:value.requests}:{}),
      ...(outlineChanged ? { stewardOutline: value.stewardOutline } : {}),
      ...(base.fingerprints.get('memos') !== next.get('memos') ? { memos: value.memos } : {}),
      ...(base.fingerprints.get('jobs') !== next.get('jobs') ? { jobs: value.jobs } : {}),
      ...(summaryChanged ? { summary: value.summary } : {}),
      ...(feishuChanged ? { feishu: value.feishu } : {}),
      ...(suggestionsChanged ? { suggestions: value.suggestions } : {}),
      ...(sharesChanged || metaChanged ? { shares: value.shares, sharesError: value.sharesError, shareCapability: value.shareCapability } : {}),
      ...(suggestPoolChanged ? { suggestPool: value.suggestPool } : {}),
      confirmStoreSize: value.confirmStoreSize,
    }
  }

  async function handle(op, body, {ownerHttp=false,privateOwner=null,routingId='',explicitReport=false,worklogDm=false} = {}) {
    const ctx = getCtx()
    const input = body && typeof body === 'object' ? body : {}
    const isOwnerCall=()=>{
      const bound=ledger.snapshot().settings.feishu
      return ownerHttp || (!!privateOwner && bound?.enabled!==false && !!bound?.boundOpenId && !!bound.boundChatId && privateOwner.openId===bound.boundOpenId && privateOwner.chatId===bound.boundChatId && privateOwner.appId===bound.appId && privateOwner.boundAt===bound.boundAt)
    }
    const ownerCall=isOwnerCall()
    const worklogCall=async(action,args,scope,requestId)=>{
      if(!deps.worklog)return fail('本周工作暂不可用','steward/worklog-unavailable')
      try{return pass(await deps.worklog.handle(action,args,scope,requestId))}
      catch(err){return err instanceof WorklogError?fail(err.message,err.code,err.details):fail('本周工作操作失败，请稍后重试。','steward/worklog-internal')}
    }
    if(typeof op==='string'&&op.startsWith('worklog.')){
      if(ownerHttp)return worklogCall(op,input,{channel:'panel'},input.requestId)
      if(worklogDm&&ownerCall&&privateOwner)return worklogCall(op,input,{channel:'dm',binding:privateOwner},routingId)
      return fail('本周工作是私有记录，不通过共享或模型工具开放。','steward/owner-only')
    }

    switch (op) {
      case 'snapshot':
        if(input.sidebarOnly && deps.revisions) {
          const stewardId=getStewardId()
          return pass(canSeeSession(ctx,stewardId)?{stewardId,rows:[{sessionId:stewardId,updatedAt:deps.revisions.get(stewardId)||0}]}:{stewardId:null,rows:[]})
        }
        return pass(await snapshotWithCursor(input.since))

      case 'question.test': {
        const id=getStewardId()
        if(!id || !deps.inbox) return fail('请先指定总管家')
        if(deps.inbox.current().length) return fail('当前有真实提问等待回答，暂不插入自检')
        const signal=AbortSignal.timeout(180000)
        const req={agent:{id},signal,callId:'test-'+Date.now(),questions:[{
          id:'test',question:'请选择一种验收方式',detail:'管家自检，不涉及真实任务。可选择选项或输入任意文字。',options:[{label:'收到测试'}],
        }]}
        void deps.inbox.waterfall(req,()=>new Promise(()=>{})).then(result=>{
          const a=result.answers[0]
          return feishu?.pushTestReceipt?.(a.custom || a.selected.join('、'))
        }).catch(err=>deps.logger?.warn?.('提问自检结束 '+err.message))
        return pass({message:'请查看自检卡片，三分钟内有效。'})
      }
      case 'supervisor.orchestration':
        if(!ownerHttp||!deps.orchestration)return fail('仅本机所有者可以管理统筹','steward/owner-only')
        try{return pass(input.action==='configure'?await deps.orchestration.configure(input.enabled):input.action==='refresh'?await deps.orchestration.refresh():deps.orchestration.view())}catch(e){return fail(e.message,'steward/orchestration')}
      case 'supervisor.images':
        if(!ownerHttp)return fail('仅本机所有者可以操作','steward/owner-only')
        try{return pass(await deps.images.panel(input))}catch(e){return fail(e.message)}
      case 'supervisor.models':
      case 'supervisor.fallback':
      case 'supervisor.reports':
        if(!ownerHttp)return fail('仅本机所有者可以操作','steward/owner-only')
        try {
          if(op==='supervisor.reports')return pass(await deps.reports.panel(input.action,input.id))
          if(op==='supervisor.fallback')return pass(await deps.models.configure(String(input.key||'')))
          return pass(await deps.models.command(String(input.key||'')))
        }catch(err){return fail(err.message)}
      case 'owner.ask': {
        if(!ownerHttp)return fail('仅本机所有者可以操作','steward/owner-only')
        const weekRequest=worklogArguments(input.text)
        if(weekRequest){
          if(!getStewardId()||String(input.sessionId)!==getStewardId())return fail('请在总管家自己的对话或日程 → 本周工作操作，不会把这条指令转发给子会话。','steward/worklog-scope')
          if(!weekRequest.instruction||isWorklogView(weekRequest.instruction))
            return pass({worklog:true,worklogKey:weekRequest.key??null,message:'请在日程 → 本周工作查看。没有生成汇总。'})
          const res=await worklogCall('worklog.propose',weekRequest,{channel:'panel'},input.requestId)
          return res.ok?pass({worklog:true,worklogKey:res.value.key,message:res.value.message}):res
        }
        if(String(input.sessionId)===getStewardId() && /^\/models(?:\s|$)/i.test(String(input.text||'').trim()))return handle('supervisor.models',{key:String(input.text).trim().slice(7).trim()},{ownerHttp:true})
        try{
          const original=String(input.text??'')
          const q=deps.reports?.prepare?await deps.reports.prepare(input.sessionId,original.trim()):parseReport(original.trim())
          const requestId=deps.reports?.prepare?q.requestId:deps.reports?.issue(input.sessionId,{expected:q.expected})
          if((q.expected||q.query)&&!requestId)return fail('报告授权不可用，请检查总管家和常用会话设置')
          const out=await handle('ask',{...input,text:q.expected||q.query?q.text:original,requestId:requestId||input.requestId},{ownerHttp:true,routingId:input.requestId,explicitReport:!!(q.expected||q.query)})
          // Only discard unused tickets for operations that never enter the session.
          if(out.value?.statusReply||out.value?.delegation)deps.reports?.drop?.(requestId)
          return out
        }catch(err){return fail(err.message)}
      }
      case 'settings.patrol':
        if (!ownerHttp) return fail('仅本机总管家可修改巡查通知设置','steward/owner-only')
        if (!['all','exceptions'].includes(input.mode)) return fail('无效巡查通知模式')
        await ledger.mutate(s=>{s.settings.patrolNotify=input.mode})
        await ledger.audit({action:'settings.patrol',target:getStewardId(),after:{mode:input.mode}})
        return pass(await snapshot())
      case 'settings.decision':
        if(input.waitMinutes!==undefined && !validDecisionWait(input.waitMinutes)) return fail('等待时间须为 1 至 10080 的整数分钟')
        await ledger.mutate(s=>{
          s.settings.autoDecision=input.enabled===true
          s.settings.decisionWaitMinutes=input.waitMinutes??decisionWaitMinutes(s.settings)
          s.settings.decisionPreferences=String(input.preferences||'').trim().slice(0,2000)
        })
        await ledger.audit({action:'auto-decision',target:getStewardId(),after:{enabled:input.enabled===true,waitMinutes:decisionWaitMinutes(ledger.snapshot().settings)}})
        return pass(await snapshot())
      case 'tags':
        try {
          if (input.action==='suggest') return pass(await suggestGroups(ctx,ledger))
          await changeGroups(ledger,input)
          return pass(await snapshot())
        } catch (err) { return fail(err.message,'steward/tags') }
      case 'diagnostics':
        if (!ownerHttp) return fail('仅本机所有者可导出诊断','steward/owner-only')
        if(input.action==='status'){
          return pass(exportTask?.token && input.token===exportTask.token ? exportTask.progress : {stage:'idle'})
        }
        if(input.action==='page'){
          try{return pass(await exportReview.act(input))}catch{return fail('预览已失效或页码无效','steward/export')}
        }
        if(exportTask)return fail('已有导出或审查正在进行，无需重复提交','steward/export-busy')
        {
          const job={token:typeof input.token==='string'?input.token.slice(0,80):'',progress:{stage:'collect',done:0,total:0}}
          exportTask=job
          const abort=new AbortController()
          try{
            if(input.action && input.action!=='preview')return pass(await exportReview.act(input,ctx,ledger,getStewardId()))
            const raw=await measure('exportCollect',()=>deadline(diagnostics(ctx,ledger,input.sessionId,deps.logger,{
              signal:abort.signal,source:(id,sig)=>source(ctx,id,sig),title:id=>exportTitle(ctx,id),onProgress:p=>{job.progress=p}
            }),deps.exportReadMs??30000,'读取会话记录超时，未生成不完整的文件；请重试或选择单个会话',()=>abort.abort()))
            if(deps.perfStats)raw.performance=deps.perfStats.snapshot()
            job.progress={...job.progress,stage:'scrub'}
            return pass(await measure('exportScrub',()=>exportReview.prepare(raw,input.paged===true)))
          }catch(e){
            // Only allow controlled messages to leave this boundary (host errors can contain secrets).
            const safe=['读取会话记录超时','未能完整读取会话','本机脱敏','日志超过','预览已失效','请导出常用会话'].some(p=>String(e?.message).startsWith(p))
            return fail(safe?e.message:'无法安全完成导出，请重试；未生成未经脱敏的文件','steward/export')
          }finally{abort.abort();exportTask=null}
        }
      case 'memo':
        // Typert viewer 没有可信的逐请求写权限上下文；批量归档仅从宿主 owner-only HTTP 路由进入。
        // 飞书和所有 Remote caller 都不能通过伪造请求字段获得归档权限。
        if (['archive.preview','archive','archive.restore'].includes(input.action) && !ownerHttp) return fail('请在本机总管家面板操作旧记录归档','steward/owner-only')
        try { return pass(await editMemo(ledger,input)) }
        catch (err) { return fail(err.message,'steward/memo') }

      case 'plan': {
        const id=getStewardId(),authorized=()=>!!id&&getStewardId()===id&&isOwnerCall()&&canSeeSession(ctx,id)
        if(!ownerCall||!authorized())return fail('仅本机所有者或已绑定的飞书私聊可以管理排班','steward/owner-only')
        try{return pass(await deps.planner.command(input,{authorized,check(){if(!authorized())throw Error('排班所有者授权已改变')}}))}
        catch(err){return fail(err.message,'steward/plan')}
      }

      case 'watch.add': {
        const sessionId = String(body.sessionId ?? '').trim()
        if (sessionId === '') return fail('需要 sessionId')
        const state = ledger.snapshot()
        if (!state.watch[sessionId] && Object.keys(state.watch).length >= state.settings.maxWatch) {
          return fail(`常用名单已到上限 ${state.settings.maxWatch}，先移出几个`)
        }
        await ledger.mutate((s) => {
          const existing = s.watch[sessionId]
          s.watch[sessionId] = {
            sessionId,
            tag: existing?.tag || '',
            alias: existing?.alias ?? null,
            note: existing?.note ?? null,
            addedAt: existing?.addedAt ?? new Date().toISOString(),
            addedBy: 'manual',
            order: existing?.order ?? Object.keys(s.watch).length,
            pinned: existing?.pinned ?? false,
            suggestReason: null,
          }
          if (s.suggest?.[sessionId]) delete s.suggest[sessionId]
        })
        await ledger.audit({ action: 'watch', target: sessionId, confirmation: 'n/a' })
        return pass(await snapshot())
      }

      case 'watch.remove': {
        const sessionId = String(body.sessionId ?? '').trim()
        await ledger.mutate((s) => {
          delete s.watch[sessionId]
        })
        await ledger.audit({ action: 'unwatch', target: sessionId, confirmation: 'n/a' })
        return pass(await snapshot())
      }

      case 'suggest.dismiss': {
        const sessionId = String(body.sessionId ?? '').trim()
        await ledger.mutate((s) => {
          if (s.suggest) delete s.suggest[sessionId]
        })
        await ledger.audit({ action: 'suggest-dismiss', target: sessionId, confirmation: 'n/a' })
        return pass(await snapshot())
      }

      case 'session.confirm': {
        if(!ownerCall)return fail('仅本机所有者或已绑定飞书私聊可确认创建','steward/owner-only')
        const proposal=deps.requests?.get(input.id)
        if(!proposal || proposal.expires<Date.now() || proposal.owner!==getStewardId()) return fail('创建请求已失效')
        deps.requests.delete(input.id)
        if(proposal.token)await ledger.mutate(s=>{s.helperRequests=[...(s.helperRequests||[]),proposal.token].slice(-500)})
        if(input.accept!==true) return pass({message:'已取消创建'})
        const controller=ctx.get('sessionController')
        try {
          const {sessionId}=await controller.create({cwd:proposal.cwd})
          if(!sessionId) throw Error('宿主未返回会话编号')
          let alias=null
          try {await controller.rename({sessionId,title:proposal.title})} catch {alias=proposal.title}
          await ledger.mutate(s=>{
            s.watch[sessionId]={sessionId,alias,tag:proposal.assistant?'管家助手':'',order:Object.keys(s.watch).length,addedBy:'manual'}
          })
          await ledger.audit({action:'session.create',target:sessionId,confirmation:'twice'})
          return pass({sessionId,message:'已创建 '+proposal.title+(alias?'（原生改名失败，暂用别名）':'')})
        } catch(err){ return fail(err.message,'steward/create') }
      }
      case 'session.rename': {
        const sessionId = String(input.sessionId ?? '').trim()
        const title = String(input.title ?? '').trim()
        if (!sessionId || !title) return fail('请输入会话标题')
        const watch = await entries()
        if (!watch.some(e => e.sessionId === sessionId)) {
          const roots = await attachDescendants(ctx, watch.map(e => ({ sessionId: e.sessionId })))
          if (!roots.some(root => root.children.some(c => c.sessionId === sessionId))) return fail('会话不在常用范围内')
        }
        try {
          await ctx.get('sessionController').rename({ sessionId, title }, NO_ABORT_SIGNAL)
          await ledger.mutate(s => {
            if (s.watch[sessionId]) s.watch[sessionId].alias = null
            for (const memo of s.memos || []) if (memo.sessionId === sessionId) memo.project = title
          })
          return pass(await snapshot())
        } catch (err) {
          return fail('重命名失败：' + err.message, 'steward/rename')
        }
      }

      case 'watch.rename': {
        const sessionId = String(body.sessionId ?? '').trim()
        const alias = String(body.alias ?? '').trim()
        if (!ledger.snapshot().watch[sessionId]) return fail('这个会话不在常用名单里')
        await ledger.mutate((s) => {
          s.watch[sessionId].alias = alias === '' ? null : alias
        })
        return pass(await snapshot())
      }

      case 'watch.pin': {
        const sessionId = String(body.sessionId ?? '').trim()
        if (!ledger.snapshot().watch[sessionId]) return fail('这个会话不在常用名单里')
        await ledger.mutate((s) => {
          s.watch[sessionId].pinned = s.watch[sessionId].pinned !== true
        })
        return pass(await snapshot())
      }

      case 'adopt': {
        const sessionId = String(input.sessionId ?? '').trim()
        const clear = input.clear === true
        let token = typeof input.confirmToken === 'string' ? input.confirmToken : ''
        if (token === '') {
          // 面板里是用户自己点的，视为已经确认过；仍然发一张并立刻用掉，
          // 保证「执行」这个动作在台账里记成 twice。
          token = confirms.issue('adopt', { sessionId, clear })
        }
        const check = confirms.consume(token, 'adopt')
        if (!check.ok) return fail(check.reason, 'steward/confirm-required')
        await ledger.mutate((s) => {
          if (clear) {
            // OQ-4：取消总管家时保留在常用名单、取消置顶，不自动移出常用。
            const previous = s.settings.stewardId
            s.settings.stewardId = null
            const entry = s.watch[sessionId] ?? (previous ? s.watch[previous] : null)
            if (entry) entry.pinned = false
            return
          }
          s.settings.stewardId = sessionId
          const existing = s.watch[sessionId]
          if (existing) {
            // 已在 watch：置顶，保留别名/备注/顺序
            existing.pinned = true
          } else {
            // OQ-3：maxWatch 上限对 adopt 豁免——总管家必须可见，且不挤掉已有条目。
            s.watch[sessionId] = {
              sessionId,
              alias: null,
              note: null,
              addedAt: new Date().toISOString(),
              addedBy: 'adopt',
              order: Object.keys(s.watch).length,
              pinned: true,
              suggestReason: null,
            }
            if (s.suggest?.[sessionId]) delete s.suggest[sessionId]
          }
        })
        await ledger.audit({
          action: 'adopt',
          target: sessionId,
          after: { stewardId: clear ? null : sessionId },
          confirmation: 'twice',
        })
        return pass(await snapshot())
      }

      case 'detail': {
        const sessionId = String(body.sessionId ?? '').trim()
        const state=ledger.snapshot()
        const revision=deps.revisions && fingerprint([sessionId,body.turns,body.includeTools,deps.revisions.get(sessionId),
          (detailTargets.get(sessionId)||[]).map(id=>deps.revisions.get(id)||0),
          state.outline?.[sessionId]?.revision,state.digest?.usage?.['session:'+sessionId],state.questions?.length,
          Math.floor(Date.now()/10000)])
        if(revision && input.revision===revision) return pass({unchanged:true,revision})
        const events = await readEvents(ctx, sessionId)
        if (input.recentChat) return pass({sessionId,transcript:recentChat(events)})
        const detail = await buildDetail(ctx, sessionId, {
          turns: typeof body.turns === 'number' ? body.turns : 8,
          includeTools: body.includeTools === true,
          events,
        })
        if(input.sidebarOnly) return pass({sessionId,transcript:detail.transcript})
        const attention = await detectAttention(ctx, sessionId, events)
        for(const q of deps.inbox?.current() || []) {
          if(q.sessionId!==sessionId) continue
          const index=attention.findIndex(h=>h.callId===q.callId && h.kind==='question')
          if(index<0) attention.push(q)
          else attention[index]={...q,state:attention[index].state}
        }
        const stored = ledger.snapshot().outline[sessionId] ?? null
        // 0.3.2：总管家对子会话做过什么（发了什么、子会话回了什么）按目标会话分组返回，
        // 面板在总管家自己的回复下面列成可展开的卡片，不再混进总管家对话里。
        const watch = ledger.snapshot().watch
        const interactions = await collectInteractions(ctx, events, {
          cache: interactionCache,
          turns: detail.turns,
          resolveName: async (targetId) => {
            const alias = watch?.[targetId]?.alias
            if (typeof alias === 'string' && alias.trim() !== '') return alias.trim()
            const title = await readTitle(ctx, targetId, null)
            return typeof title === 'string' && title.trim() !== '' ? title.trim() : targetId
          },
        })
        if(deps.revisions){
          detailTargets.delete(sessionId);detailTargets.set(sessionId,[...new Set(interactions.map(x=>x.sessionId))])
          if(detailTargets.size>128)detailTargets.delete(detailTargets.keys().next().value)
        }
        const usage = sessionUsage(events, ledger.snapshot().digest?.usage?.['session:' + sessionId])
        return pass({ ...detail, attention, outline: stored, interactions, usage, revision })
      }

      case 'outline.save': {
        const sessionId = String(body.sessionId ?? '').trim()
        const outline = String(body.outline ?? '').trim()
        if (outline === '') return fail('提纲不能为空')
        const turnsCovered = typeof body.turnsCovered === 'number' ? body.turnsCovered : 0
        await ledger.mutate((s) => {
          s.outline[sessionId] = {
            revision: (s.outline[sessionId]?.revision ?? 0) + 1,
            outline,
            generatedAt: new Date().toISOString(),
            generatedBy: 'manual',
            turnsCovered,
          }
        })
        await ledger.audit({ action: 'outline', target: sessionId, confirmation: 'n/a' })
        return pass({ outline: ledger.snapshot().outline[sessionId] })
      }

      case 'outline.draft': {
        // 0.3.5：面板里的「生成提纲」按钮走真实模型总结（ctx.llm.stream），返回提纲文本给用户改后再保存。
        const sessionId = String(body.sessionId ?? '').trim()
        if (sessionId === '') return fail('需要 sessionId')
        try {
          const result = await generateOutline(ctx, sessionId, { ledger })
          return pass({
            outline: result.outline,
            turnsCovered: result.turnsCovered,
            provider: result.provider,
            model: result.model,
          })
        } catch (err) {
          return fail(`生成提纲失败：${err?.message ?? String(err)}`, 'steward/outline-failed')
        }
      }

      case 'summary.status': return ownerHttp?pass(summaryState(ledger,getStewardId())):fail('仅本机所有者可读','steward/owner-only')
      case 'summary.enqueue': {
        if(!ownerCall)return fail('仅绑定所有者可启动后台汇总','steward/owner-only')
        try{return pass(await queueSummary({ctx,ledger,liveText:deps.liveText,force:input.force===true,via:privateOwner?'feishu':'panel',to:privateOwner,send:feishu?.notifyModel,sendSummary:feishu?.notifySummary}))}
        catch(e){return fail(e.message,'steward/summary-queue')}
      }
      case 'summary': {
        // 0.3.7：按「大致情况 / 待拍板 / 待验收」三列汇总常用会话，内容由真实模型生成。
        const state = ledger.snapshot()
        const rows = await buildRows(ctx, (await entries()).filter(e => e.sessionId !== state.settings.stewardId))
        liveRows(rows,state)
        // 只汇总顶层常用会话（子会话属于父会话的树，不单独占一行）
        const targets = rows.map((row) => ({
          sessionId: row.sessionId,
          display: row.display || row.sessionId,
          status: row.status,
          modelLabel: row.model ? (row.model.label || [row.model.provider, row.model.model].filter(Boolean).join('/')) : '',
          pendingSummary:row.pendingSummary,
          pendingQuestions: row.pendingQuestions ?? 0,
          pendingCards: row.pendingCards ?? 0,
          queueCount: row.queueCount ?? 0,
          updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : null,
        }))
        if (targets.length === 0) return fail('常用名单还是空的，没有可汇总的会话', 'steward/summary-empty')
        try {
          const result = await generateSessionSummaries(ctx, targets, { ledger, liveText:deps.liveText, force:input.force===true, anchorSessionId: state.settings.stewardId || targets[0].sessionId })
          // 0.3.13：汇总结果落库，自动生成与手动生成写同一处；面板靠 snapshot 就能看到最新结果。
          await ledger.mutate((s) => {
            s.digest = s.digest && typeof s.digest === 'object' ? s.digest : {}
            s.digest.summary = { ...result, generatedBy: 'manual' }
          })
          await ledger.audit({
            action: 'summary',
            target: state.settings.stewardId || 'steward',
            after: { count: result.count, provider: result.provider, model: result.model, generatedAt: result.generatedAt },
            confirmation: 'n/a',
          })
          return pass(ledger.snapshot().digest.summary)
        } catch (err) {
          return fail(`汇总失败：${err?.message ?? String(err)}`, 'steward/summary-failed')
        }
      }

      case 'settings.generation': {
        if (input.kind === 'completion' && !ownerHttp) return fail('仅本机所有者可设置任务完成总结模型','steward/owner-only')
        try {
          await saveGeneration(ctx, ledger, input)
          return pass(await snapshot())
        } catch (err) {
          return fail(err.message, 'steward/generation')
        }
      }

      case 'settings.autoDigest': {
        // 0.3.13：设置里开关「自动生成提纲与汇总」；默认开启，关闭后回退手动按钮。
        const enabled = body.enabled !== false
        await ledger.mutate((s) => {
          for (const kind of ['outline','summary']) {
            if (s.settings.generation?.[kind]) delete s.settings.generation[kind].auto
          }
          s.settings.autoDigest = { ...(s.settings.autoDigest && typeof s.settings.autoDigest === 'object' ? s.settings.autoDigest : {}), enabled }
        })
        await ledger.audit({ action: 'auto-digest', target: 'steward', after: { enabled }, confirmation: 'n/a' })
        return pass(await snapshot())
      }

      case 'ask': {
        const sessionId = String(body.sessionId ?? '').trim()
        const text = String(body.text ?? '')
        const mode = body.mode === 'steer' ? 'steer' : 'queue'
        if (text.trim() === '') return fail('消息不能为空')
        // 可选自定义 requestId：飞书转进来的消息用它认领对应轮的回复（普通面板/工具不传，保持原样）
        const customRequestId = typeof body.requestId === 'string' ? body.requestId.trim().slice(0, 120) : ''
        if (sessionId && sessionId === getStewardId()) {
          if(!ownerCall)return fail('请在所有者面板或已绑定的飞书私聊向总管家发送消息。','steward/owner-only')
          if(!canSeeSession(ctx,sessionId))return fail('目标会话不在当前访问范围内','steward/out-of-scope')
          const command=control(text)
          const local=message=>pass({statusReply:true,accepted:true,message})
          if(command?.kind==='history'){
            const current=deps.orchestration?.history(privateOwner),legacy=dispatchHistoryItems(ledger,sessionId)
            return pass({statusReply:true,accepted:true,message:[current,legacy.length?dispatchHistory(ledger,sessionId):''].filter(Boolean).join('\n')||'暂无派发记录。',
              taskHistory:[...(deps.orchestration?.historyItems?.(privateOwner)||[]),...legacy]})
          }
          const tagCommand=parseLabelCommand(text)
          if(tagCommand){
            if(tagCommand.error)return local(tagCommand.error)
            try{
              const plan=labelPlan({ctx,state:ledger.snapshot(),owner:sessionId,...tagCommand})
              const changed=await persistLabel({ctx,ledger,plan,authorized:()=>isOwnerCall()&&getStewardId()===sessionId,channel:ownerHttp?'owner-panel-command':'bound-feishu-command'})
              return local(changed.message)
            }catch(e){return fail(e.message,'steward/session-label')}
          }
          if(command?.kind==='create'){
            if(!command.cwd)return local(createHelp)
            try{
              const {request,message}=proposeHelper({ledger,requests:deps.requests,owner:sessionId,cwd:command.cwd,title:'管家助手 · '+path.basename(command.cwd),requestId:routingId||customRequestId})
              if(request)void Promise.resolve().then(()=>feishu?.pushCreation?.(request)).catch(()=>{})
              return local(message)
            }catch(e){return fail(e.message)}
          }
          // All ordinary messages enter the original steward conversation, irrespective of rollout.
          if(!isOwnerCall())return fail('飞书所有者绑定已改变','steward/owner-only')
        }
        const controller = ctx.get('sessionController')
        let revokeIngress
        try {
          const requestId=customRequestId||`steward-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`
          if(ownerCall&&sessionId===getStewardId()){
            const authorized=()=>sessionId===getStewardId()&&isOwnerCall()&&canSeeSession(ctx,sessionId)
            if(deps.orchestration?.prepareIngress){
              revokeIngress=await deps.orchestration.prepareIngress(sessionId,requestId,{text,sourceId:routingId||requestId,to:privateOwner,authorized})
            }
            if(!authorized()){revokeIngress?.();return fail('总管家或飞书所有者授权已改变','steward/owner-only')}
          }
          const response=await controller.prompt(
            {requestId,
              sessionId,
              mode,
              content: [{ type: 'text', text }],
              clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
            NO_ABORT_SIGNAL,
          )
          if(response?.accepted===false||response?.ok===false){revokeIngress?.();return fail('宿主拒绝发送消息','steward/ask-refused')}
        } catch (err) {
          revokeIngress?.()
          return fail(`发送失败：${err?.code ?? ''} ${err?.message ?? String(err)}`)
        }
        await ledger.audit({ action: 'ask', target: sessionId, after: { mode, text: text.slice(0, 120) }, confirmation: 'once' })
        return pass({ accepted: true })
      }

      case 'answer': {
        const sessionId = String(input.sessionId ?? '').trim()
        const callId = String(input.callId ?? '').trim()
        if (callId === '') return fail('需要 callId')
        const raw = Array.isArray(input.answers) ? input.answers : []
        const answers = raw.map((item) => ({
          id: String(item?.id ?? ''),
          selected: Array.isArray(item?.selected) ? item.selected.map(String) : [],
          ...(typeof item?.custom === 'string' && item.custom !== '' ? { custom: item.custom } : {}),
        }))
        if (answers.length === 0) {
          const result = { status: 'refused', message: '没有给出任何答案。', code: 'EMPTY_ANSWER' }
          await ledger.audit({
            action: 'answer',
            target: sessionId,
            after: { callId, status: result.status, count: 0 },
            confirmation: 'once',
          })
          return pass(result)
        }
        const queued=deps.inbox?.find(sessionId,callId)
        if (queued) {
          try {return pass(await deps.inbox.submit(queued,answers))}
          catch(err){return fail(err.message,'steward/answer')}
        }
        // FR-21：提交前校验投影里该 callId 仍是 continued；open 直接 not-ready，不调用宿主 answer。
        const currentState = await readQuestionState(ctx, sessionId, callId)
        if (currentState === 'open') {
          const result = {
            status: 'not-ready',
            message: '这个提问还处于 open（模型仍在跑、尚未挂起），不能提交；等它变成 continued 再答。',
            code: 'NOT_READY',
          }
          await ledger.audit({
            action: 'answer',
            target: sessionId,
            after: { callId, status: result.status, count: answers.length },
            confirmation: 'once',
          })
          return pass(result)
        }
        if (currentState === 'missing' || currentState === 'settled') {
          const result = {
            status: 'stale',
            message: '这个提问已经不在了（可能已经在原生界面被回答，或这一轮结束了）。',
            code: 'STALE',
          }
          await ledger.audit({
            action: 'answer',
            target: sessionId,
            after: { callId, status: result.status, count: answers.length },
            confirmation: 'once',
          })
          return pass(result)
        }
        const controller = ctx.get('sessionController')
        let resolved
        try {
          resolved = await controller.resolveAgent(sessionId)
          if (resolved && !resolved.agent && !resolved.error) resolved = { agent:resolved }
        } catch (err) {
          resolved = { error: { code: err?.code ?? 'RESOLVE_FAILED', message: err?.message ?? String(err) } }
        }
        const result = await answerQuestion(ctx, resolved, callId, answers)
        await ledger.audit({
          action: 'answer',
          target: sessionId,
          after: { callId, status: result.status, count: answers.length },
          confirmation: 'once',
        })
        return pass(result)
      }

      case 'decide': {
        const sessionId = String(body.sessionId ?? '').trim()
        const callId = String(body.callId ?? '').trim()
        const verb = String(body.verb ?? '').trim()
        if (callId === '' || verb === '') return fail('需要 callId 和 verb')
        const payload = body.payload && typeof body.payload === 'object' ? body.payload : undefined
        const controller = ctx.get('sessionController')
        const resolved = await controller.resolveAgent(sessionId)
          if (resolved && !resolved.agent && !resolved.error) resolved = { agent:resolved }
        const result = await decideCard(ctx, resolved, callId, verb, payload)
        await ledger.audit({
          action: 'decide',
          target: sessionId,
          after: { callId, verb, status: result.status },
          confirmation: 'once',
        })
        return pass(result)
      }

      case 'avatar.follow': {
        if (typeof input.enabled !== 'boolean') return fail('请选择头像来源')
        if (input.enabled) {
          if (!feishu?.refreshAvatar) return fail('请先连接飞书机器人')
          try { await feishu.refreshAvatar() }
          catch { return fail('同步失败，请确认飞书机器人已连接并已发布头像。原头像已保留。') }
        }
        await ledger.mutate(s => { s.settings.followBotAvatar = input.enabled })
        return pass(await snapshot())
      }

      case 'avatar.set': {
        // 0.3.3：配置总管家头像。存成一行字符串：data:image base64 / http(s) 图片地址 / 短文字或 emoji。
        // 不接受 svg（防脚本）、file:// 或超长 data URL。
        const raw = Object.prototype.hasOwnProperty.call(input, 'avatar') ? input.avatar : ''
        const value = raw === null || raw === undefined ? '' : String(raw).trim()
        if (value === '') {
          await ledger.mutate((s) => {
            s.settings.followBotAvatar = false
            s.settings.stewardAvatar = null
          })
          await ledger.audit({ action: 'avatar', target: 'steward', after: { cleared: true }, confirmation: 'n/a' })
          return pass(await snapshot())
        }
        if (value.length > 420000) {
          return fail('头像太大了，请换一张小一点的图片（约 300KB 以内）')
        }
        const isDataImage = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(value)
        const isHttpUrl = /^https?:\/\/\S+$/i.test(value) && value.length <= 2048
        const isShortText = Array.from(value).length <= 8 && !/^[a-z][a-z0-9+.-]*:/i.test(value)
        if (!isDataImage && !isHttpUrl && !isShortText) {
      return fail('头像只支持 http(s) 图片地址、data:image base64，或不超过 8 个字符的文字')
        }
        await ledger.mutate((s) => {
          s.settings.followBotAvatar = false
          s.settings.stewardAvatar = value
        })
        await ledger.audit({ action: 'avatar', target: 'steward', after: { size: value.length }, confirmation: 'n/a' })
        return pass(await snapshot())
      }

      case 'model.set': {
        const sessionId = String(body.sessionId ?? '').trim()
        const provider = String(body.provider ?? '').trim()
        const model = String(body.model ?? '').trim()
        if (sessionId === '' || provider === '' || model === '') return fail('需要 sessionId / provider / model')
        let token = typeof body.confirmToken === 'string' ? body.confirmToken : ''
        if (token === '') {
          token = confirms.issue('model', { sessionId, provider, model })
        }
        const check = confirms.consume(token, 'model')
        if (!check.ok) return fail(check.reason, 'steward/confirm-required')
        try {
          const result = await (deps.switches?.request ?? setSessionModel)(ctx, sessionId, {
            provider,
            model,
            ...(typeof body.reasoningEffort === 'string' && body.reasoningEffort !== ''
              ? { reasoningEffort: body.reasoningEffort }
              : {}),
          }, input.interrupt===true)
          if (!result.ok) return fail(result.message, result.code)
          await ledger.audit({
            action: 'model',
            target: sessionId,
            after: { provider, model, selected: result.selected, kind: result.kind },
            confirmation: 'twice',
          })
          return pass({ queued: Boolean(result.queued), selected: result.selected ?? null, kind: result.kind, note: result.note })
        } catch (err) {
          return fail(`切换失败：${err?.code ?? ''} ${err?.message ?? String(err)}`)
        }
      }

      case 'model.catalog': {
        // 宿主没有 sessionController.modelCatalog；真实入口是 modelController.catalog()
        // （@deepseek-ai/dsh-api-settings-controller，Remote 名 models/catalog）。
        try {
          const catalog = await readModelCatalog(ctx)
          return pass({
            default: catalog?.default ?? null,
            groups: (catalog?.groups ?? []).map((group) => ({
              id: group.id,
              name: group.name,
              models: (group.models ?? []).map((model) => ({ id: model.id, name: model.name })),
            })),
            failures: catalog?.failures ?? [],
          })
        } catch (err) {
          return fail(`读模型目录失败：${err?.message ?? String(err)}`)
        }
      }

      case 'share.create': {
        const service = ctx.get('liveshareShares')
        if (!service) {
          const result = shareFailure(
            'steward/liveshare-unavailable',
            'liveshare 能力未安装或未启用（liveshareShares 服务当前不可见）；请到插件页确认 liveshare 已安装并启用。',
            'no-service',
          )
          await ledger.audit({
            action: 'share',
            target: 'none',
            after: { ok: false, stage: 'no-service', code: result.error.code },
            confirmation: 'n/a',
          })
          return result
        }
        const stewardId = getStewardId()
        if (!stewardId) {
          return shareFailure('steward/no-steward', '还没设总管家（阶段 steward）；先选一个会话做总管家。', 'steward')
        }
        const mode = input.sessionMode === 'write' ? 'write' : 'view'
        const ttlMinutes = typeof input.ttlMinutes === 'number' ? input.ttlMinutes : 720
        let token = typeof input.confirmToken === 'string' ? input.confirmToken : ''
        if (token === '') token = confirms.issue('share', { mode, ttlMinutes })
        const check = confirms.consume(token, 'share')
        if (!check.ok) return fail(check.reason, 'steward/confirm-required')
        try {
          const result = await createStewardShare({ service, ledger, stewardId, mode, ttlMinutes, logger: deps.logger })
          if (!result.ok) {
            await ledger.audit({
              action: 'share',
              target: 'none',
              after: { ok: false, stage: result.error.details?.stage ?? 'unknown', code: result.error.code },
              confirmation: 'twice',
            })
            return result
          }
          shareGeneration++;shareResult=null
          const { created, capabilities, warnings, others } = result
          await ledger.audit({
            action: 'share',
            target: created?.shareId ?? 'unknown',
            after: { ok: true, stage: 'done', mode, ttlMinutes, sessions: others.length, capabilities, warnings },
            confirmation: 'twice',
          })
          const link = created?.link ?? ''
          return pass({ link, shareId: created?.shareId ?? '', capabilities, warnings, snapshot: await snapshot() })
        } catch (err) {
          const failed = shareFailure('steward/liveshare-failed', `创建失败：${errorText(err)}`, 'create')
          await ledger.audit({
            action: 'share',
            target: 'none',
            after: { ok: false, stage: 'create', code: failed.error.code },
            confirmation: 'twice',
          })
          return failed
        }
      }

      case 'share.qr': {
        if (!ownerHttp) return fail('请在本机所有者面板手动显示分享二维码','steward/owner-only')
        const owner=getStewardId()
        if (!owner||!canSeeSession(ctx,owner))return fail('当前主管家未绑定或不可访问','steward/owner-only')
        if (input.action==='notice')return pass({pending:deps.qrReveal?.pending(owner)===true})
        const id=typeof input.shareId==='string' ? input.shareId.trim() : ''
        if (!id||id.length>160)return fail('请选择已有的有效分享')
        const service=ctx.get('liveshareShares')
        const lookup=async()=>{const current=await service?.list?.();return current?.shares?.find(item=>item.shareId===id&&item.sessionId===owner&&typeof item.link==='string'&&/^https:\/\//i.test(item.link)&&(!item.expiresAt||(typeof item.expiresAt==='number'?item.expiresAt:Date.parse(item.expiresAt))>Date.now()))}
        const share=await lookup()
        if (!share)return fail('未找到当前主管家的有效分享')
        const link=share.link,qr=await (deps.renderShareQr??qrSvg)(link, {}, deps.logger)
        const check=await lookup()
        if (owner!==getStewardId()||!canSeeSession(ctx,owner)||check?.link!==link)return fail('分享已变更或关闭，请刷新')
        if (qr === null) return fail('这台机器上没有可用的 qrcode 库，只能直接打开链接', 'steward/no-qrcode')
        deps.qrReveal?.clear(owner)
        return pass({ qr })
      }

      case 'share.stop': {
        const service = ctx.get('liveshareShares')
        if (!service) {
          const result = shareFailure(
            'steward/liveshare-unavailable',
            'liveshare 能力未安装或未启用（liveshareShares 服务当前不可见）；请到插件页确认 liveshare 已安装并启用。',
            'no-service',
          )
          await ledger.audit({
            action: 'share',
            target: String(input.shareId ?? ''),
            after: { ok: false, stopped: false, stage: 'no-service', code: result.error.code },
            confirmation: 'n/a',
          })
          return result
        }
        const shareId = String(input.shareId ?? '').trim()
        if (shareId === '') return fail('需要 shareId')
        try {
          await service.stop({ shareId })
          shareGeneration++;shareResult=null
          await ledger.audit({ action: 'share', target: shareId, after: { stopped: true, stage: 'stop' }, confirmation: 'n/a' })
          return pass(await snapshot())
        } catch (err) {
          const failed = shareFailure('steward/liveshare-failed', `停止失败（阶段 stop）：${err?.message ?? String(err)}`, 'stop')
          await ledger.audit({
            action: 'share',
            target: shareId,
            after: { ok: false, stopped: false, stage: 'stop', code: failed.error.code },
            confirmation: 'n/a',
          })
          return failed
        }
      }

      case 'share.probe': {
        const service = ctx.get('liveshareShares')
        return pass(await probeLiveshare(service))
      }

      // ── 0.4.0：飞书分享 / 绑定操控 ──

      case 'feishu.status':
        if (!feishu) return fail('飞书通道未初始化', 'steward/feishu-unavailable')
        return pass(feishu.status())

      case 'feishu.configure': {
        if (!feishu) return fail('飞书通道未初始化', 'steward/feishu-unavailable')
        const result = await feishu.configure({
          appId: input.appId,
          appSecret: input.appSecret,
          domain: input.domain,
        })
        await ledger.audit({
          action: 'feishu-configure',
          target: 'feishu',
          after: { appId: typeof input.appId === 'string' ? input.appId.slice(0, 40) : '(unchanged)', domain: input.domain ?? '(unchanged)', hasSecret: typeof input.appSecret === 'string' && input.appSecret !== '' },
          confirmation: 'once',
        })
        if (!result.ok) return fail(result.message, result.code)
        return pass({
          ...result,
          snapshot: await snapshot(),
        })
      }

      case 'feishu.connect': {
        if (!feishu) return fail('飞书通道未初始化', 'steward/feishu-unavailable')
        const result = await feishu.connect()
        if (!result.ok) return fail(result.message, result.code)
        return pass({ ...result, snapshot: await snapshot() })
      }

      case 'feishu.disconnect': {
        if (!feishu) return fail('飞书通道未初始化', 'steward/feishu-unavailable')
        const result = await feishu.disconnect()
        return pass({ ...result, snapshot: await snapshot() })
      }

      case 'feishu.bindCode': {
        if (!feishu) return fail('飞书通道未初始化', 'steward/feishu-unavailable')
        const result = await feishu.issueBindCode()
        await ledger.audit({ action: 'feishu-bind-code', target: 'feishu', after: { expiresAt: result.expiresAt }, confirmation: 'n/a' })
        return pass(result)
      }

      // 0.4.2：扫码创建机器人（设备注册）。Secret 只落在网关里，不经过面板与审计。
      case 'feishu.qr.start': {
        if (!feishu) return fail('飞书通道未初始化', 'steward/feishu-unavailable')
        if (typeof feishu.startQr !== 'function') return fail('飞书通道不支持扫码创建机器人', 'steward/feishu-qr-unavailable')
        const result = await feishu.startQr({ domain: input.domain })
        await ledger.audit({ action: 'feishu-qr-start', target: 'feishu', after: { ok: result.ok === true, domain: input.domain ?? '(current)' }, confirmation: 'once' })
        if (!result.ok) return fail(result.message, result.code)
        return pass({ ...result, snapshot: await snapshot() })
      }

      case 'feishu.qr.cancel': {
        if (!feishu) return fail('飞书通道未初始化', 'steward/feishu-unavailable')
        if (typeof feishu.cancelQr !== 'function') return fail('飞书通道不支持扫码创建机器人', 'steward/feishu-qr-unavailable')
        const result = feishu.cancelQr()
        await ledger.audit({ action: 'feishu-qr-cancel', target: 'feishu', confirmation: 'n/a' })
        return pass({ ...result, snapshot: await snapshot() })
      }

      case 'feishu.unbind': {
        if (!feishu) return fail('飞书通道未初始化', 'steward/feishu-unavailable')
        const result = await feishu.unbind()
        await ledger.audit({ action: 'feishu-unbind', target: 'feishu', confirmation: 'n/a' })
        return pass({ ...result, snapshot: await snapshot() })
      }

      case 'feishu.reset': {
        if (!feishu) return fail('飞书通道未初始化', 'steward/feishu-unavailable')
        const result = await feishu.reset()
        await ledger.audit({ action: 'feishu-reset', target: 'feishu', confirmation: 'once' })
        return pass({ ...result, snapshot: await snapshot() })
      }

      case 'feishu.overview':
        if (!feishu?.pushOverview) return fail('请先连接飞书机器人')
        try { return pass(await feishu.pushOverview()) }
        catch { return fail('发送失败，请检查绑定、连接和发送权限') }

      case 'feishu.link': {
        if (!feishu?.pushLink) return fail('飞书未连接')
        try {
          const id = String(input.shareId || '')
          const shares = await ctx.get('liveshareShares')?.list()
          const share = shares?.shares?.find(item => id && item.shareId === id && item.sessionId === getStewardId())
          if (!share || !/^https:\/\//i.test(share.link) || !['view','write'].includes(share.sessionMode)) {
            return fail('未找到当前管家的有效 HTTPS 分享，请重新创建分享')
          }
          const result = await feishu.pushLink(share.link, share.sessionMode)
          await ledger.audit({action:'feishu-link', target:id, after:{mode:share.sessionMode}, confirmation:'once'})
          return pass(result)
        } catch { return fail('发送失败，请检查分享是否有效、飞书连接和私聊权限') }
      }

      case 'feishu.push': {
        if (!feishu) return fail('飞书通道未初始化', 'steward/feishu-unavailable')
        const result = await feishu.push({ sessionId: input.sessionId })
        await ledger.audit({
          action: 'feishu-push',
          target: typeof input.sessionId === 'string' ? input.sessionId : 'panel',
          after: { ok: result.ok === true, sent: result.sent ?? 0 },
          confirmation: 'n/a',
        })
        if (!result.ok) return fail(result.message, result.code)
        return pass(result)
      }

      case 'overview': {
        const state = ledger.snapshot()
        const rows = await withChildren(ctx, await buildRows(ctx, (await entries()).filter(e => e.sessionId !== state.settings.stewardId)))
        for (const row of rows) {
          const stored = state.outline[row.sessionId]
          row.outline = stored?.outline ? String(stored.outline) : null
          row.outlineFirstLine = stored?.outline
            ? String(stored.outline).split('\n').find((line) => line.trim() !== '')?.trim().slice(0, 40) ?? null
            : null
        }
        const board = await collectBoard(ctx,state,rows)
        const html = buildOverviewHtml(rows, {
          ...board,
          title: '总管家总览',
          viewer: input.viewer === true,
          readOnly: input.readOnly === true,
          now: Date.now(),
        })
        return pass({ html, generatedAt: new Date().toISOString() })
      }

      case 'image.render': {
        const rows = await withChildren(ctx,await buildRows(ctx,(await entries()).filter(e => e.sessionId !== getStewardId())))
        const board = await collectBoard(ctx,ledger.snapshot(),rows)
        const render = typeof deps.renderOverview === 'function' ? deps.renderOverview : defaultRenderOverview
        const result = await render(rows, { ...board, format: input.format === 'html' ? 'html' : 'png', ctx })
        await rememberOverview(ledger, result)
        return pass(result)
      }

      case 'overview.open': {
        // 0.3.9：一键打开最近一次总览图（action=open）或打开所在文件夹（action=reveal）
        const action = input.action === 'reveal' ? 'reveal' : 'open'
        const state = ledger.snapshot()
        const last = state.settings && state.settings.lastOverview ? state.settings.lastOverview : null
        const rawPath = typeof input.path === 'string' && input.path.trim() !== '' ? input.path.trim() : (last && typeof last.path === 'string' ? last.path : '')
        // 只允许打开总览输出目录里的文件，不能变成任意路径打开器
        const dir = path.resolve(overviewOutputDir())
        const fallback = rawPath === '' ? latestOverviewPath(dir) : ''
        const resolved = rawPath !== '' ? path.resolve(rawPath) : (fallback !== '' ? path.resolve(fallback) : '')
        if (resolved === '') {
          return fail('还没有生成过总览图，先在「更多」页点「导出总览图」', 'steward/overview-missing')
        }
        if (resolved !== dir && !resolved.startsWith(dir + path.sep)) {
          return fail('只能打开总览目录里的文件', 'steward/overview-denied')
        }
        if (!fs.existsSync(resolved)) return fail(`总览文件不存在：${resolved}`, 'steward/overview-missing')
        try {
          const opened = await openHostTarget(ctx, resolved, action)
          return pass({ opened: true, path: resolved, action, via: opened.via })
        } catch (err) {
          return fail(`打开失败：${err?.message ?? String(err)}`, 'steward/overview-open-failed')
        }
      }

      default:
        return fail(`不认识的 op: ${op}`, 'steward/unknown-op')
    }
  }

  return { handle, snapshot, downloadPreview:id=>exportReview.download(id) }
}

export function createRoute(deps) {
  const { getCtx } = deps
  const { handle, downloadPreview } = deps.ops ?? createOps(deps)
  // 0.4.0：飞书通道通过 deps.opsRef 拿到面板 op 的 handle（与 HTTP 面板同一套逻辑）
  if (deps.opsRef && typeof deps.opsRef === 'object') deps.opsRef.handle = handle

  return function register() {
    const ctx = getCtx()
    const connection = ctx.get('connection')
    if (!connection?.fetch?.register) return () => {}

    const dispose = connection.fetch.register({
      path: PREFIX,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const payload = await request.json()
          const op = typeof payload?.op === 'string' ? payload.op : ''
          if (op === '') return json(200, fail('缺少 op'))
          const body = payload && typeof payload.body === 'object' && payload.body !== null ? payload.body : {}
          // Owner-only host HTTP; deliberately no Remote or shared download endpoint.
          if(op==='diagnostics' && body.action==='download'){
            try{
              const text=downloadPreview(body.id),encoder=new TextEncoder();let offset=0
              const bodyStream=new ReadableStream({pull(controller){
                if(offset>=text.length){controller.close();return}
                let end=Math.min(offset+65536,text.length)
                const cp=text.charCodeAt(end);if(cp>=0xdc00&&cp<=0xdfff)end--
                controller.enqueue(encoder.encode(text.slice(offset,end)));offset=end
              }})
              return new Response(bodyStream,{headers:{'content-type':'application/json; charset=utf-8','content-disposition':'attachment; filename="steward.json"','cache-control':'no-store'}})}
            catch{return json(409,fail('预览已过期或仍有遮盖建议，请重新预览','steward/export'))}
          }
          return json(200, await handle(op, body, {ownerHttp:true}))
        } catch (err) {
          return json(200, fail(`请求处理失败：${err?.message ?? String(err)}`, 'steward/internal'))
        }
      },
    })

    return () => {
      try {
        void dispose?.()
      } catch {
        /* 卸载时忽略 */
      }
    }
  }
}
