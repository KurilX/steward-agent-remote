// dsh-steward / lib/observe.js
// 只读观察层：把宿主的一堆服务拼成「一行会话摘要」和「一段会话细节」。
// 全部走只读 API（sessionQuery / sessionController 的读方法），绝不唤醒冷会话。

const MAX_TEXT = 300
const DEFAULT_DETAIL_BUDGET = 12000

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

/** 读一份事件的扁平数组，失败返回 [] */
export async function readEvents(ctx, sessionId) {
  const query = getService(ctx, 'sessionQuery')
  if (!query) return []
  try {
    const obs = await query.observeSession(sessionId, { projectionMode: 'none' })
    const events = Array.isArray(obs?.events) ? obs.events.slice() : []
    disposeObservation(obs)
    return events
  } catch {
    /* 落到 readSession */
  }
  try {
    const snap = await query.readSession(sessionId)
    const events = snap?.events ?? snap?.session?.events ?? []
    return Array.isArray(events) ? events.slice() : []
  } catch {
    return []
  }
}

/** 标题：readTitleSnapshot 拿不到就退回 undefined */
export async function readTitle(ctx, sessionId, fallback) {
  const query = getService(ctx, 'sessionQuery')
  if (query) {
    try {
      const snap = await query.readTitleSnapshot(sessionId)
      const title = snap?.title?.title
      if (typeof title === 'string' && title.trim() !== '') return title.trim()
    } catch {
      /* 忽略 */
    }
  }
  return fallback
}

/** 运行态：只对 live 会话可信，读不到就当未知 */
export async function readState(ctx, sessionId) {
  const controller = getService(ctx, 'sessionController')
  if (!controller) return null
  try {
    const state = await controller.state({ sessionId })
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
  } catch {
    return null
  }
}

/**
 * 投影里的「需要人拍板」两件事：
 *   userQuestions —— 挂起中的 ask_user_question（宿主会带 callId + 问题全文 + 选项）
 *   actionCards   —— 挂起中的「行动卡」（propose_action），带 verb 和 details
 * 读投影不会唤醒冷会话（宿主走 usingObservation({projection:true})），所以冷会话也能看到。
 */
export async function readDecisionProjections(ctx, sessionId) {
  const controller = getService(ctx, 'sessionController')
  if (!controller?.projections) return { questions: [], cards: [] }
  let values = null
  try {
    const value = await controller.projections({ sessionId })
    values = value?.values ?? value?.projections?.values ?? null
  } catch {
    return { questions: [], cards: [] }
  }
  if (!values) return { questions: [], cards: [] }

  const questions = []
  const uq = values.userQuestions
  if (uq && Array.isArray(uq.active)) {
    for (const pending of uq.active) {
      const callId = typeof pending?.callId === 'string' ? pending.callId : ''
      if (callId === '') continue
      const list = Array.isArray(pending.questions) ? pending.questions : []
      questions.push({
        kind: 'question',
        callId,
        at: null,
        header: list[0]?.header ?? null,
        text: list.map((q) => q?.question ?? '').filter((s) => s !== '').join(' / ').slice(0, 300),
        questions: list.map((q) => ({
          id: q?.id ?? '',
          question: q?.question ?? '',
          header: q?.header ?? null,
          detail: q?.detail ?? null,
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

  return { questions, cards }
}

/** 上下文压力 */
export async function readPressure(ctx, sessionId) {
  const controller = getService(ctx, 'sessionController')
  if (!controller?.projections) return null
  try {
    const value = await controller.projections({ sessionId })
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
export async function buildRows(ctx, entries) {
  const controller = getService(ctx, 'sessionController')
  let byId = new Map()
  if (controller) {
    try {
      const value = await controller.list({})
      const items = Array.isArray(value?.items) ? value.items : []
      byId = new Map(items.map((item) => [item.sessionId, item]))
    } catch {
      /* 列表读不到就退化成只有台账信息 */
    }
  }

  const rows = []
  for (const entry of entries) {
    const summary = byId.get(entry.sessionId) ?? null
    const state = await readState(ctx, entry.sessionId)
    const title = await readTitle(ctx, entry.sessionId, summary?.projections?.values?.title)
    const pressure = await readPressure(ctx, entry.sessionId)
    const decisions = await readDecisionProjections(ctx, entry.sessionId)
    const pendingQuestions = decisions.questions.length
    const pendingCards = decisions.cards.length
    let status = statusOf(summary, state)
    if (pendingQuestions > 0 || pendingCards > 0) status = 'needs-you'
    rows.push({
      sessionId: entry.sessionId,
      alias: entry.alias ?? null,
      title: title ?? null,
      display: entry.alias ?? title ?? entry.sessionId,
      status,
      pendingQuestions,
      pendingCards,
      pendingSummary: [...decisions.questions.map((q) => q.text), ...decisions.cards.map((c) => c.title)]
        .filter((s) => typeof s === 'string' && s !== '')
        .slice(0, 2),
      running: summary?.running === true || state?.running === true,
      blank: summary?.blank === true,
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
    })
  }

  rows.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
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
export async function attachDescendants(ctx, rows) {
  const subagents = getService(ctx, 'subagents')
  for (const row of rows) {
    row.children = []
    if (!subagents?.listDescendants) continue
    let entries = []
    try {
      entries = await subagents.listDescendants(row.sessionId)
    } catch {
      entries = []
    }
    const kids = (Array.isArray(entries) ? entries : []).filter((entry) => entry?.kind === 'child')
    for (const entry of kids) {
      row.children.push({
        sessionId: entry.id,
        parentId: entry.parentId ?? row.sessionId,
        depth: typeof entry.depth === 'number' ? entry.depth : 1,
        activity: entry.activity ?? 'inactive',
        label: entry.name ?? entry.label ?? null,
        hasChildren: entry.hasChildren === true,
      })
    }
  }
  return rows
}

/** 把事件流压成「人类能扫的细节」 */
export async function buildDetail(ctx, sessionId, { turns = 6, includeTools = false } = {}) {
  const events = await readEvents(ctx, sessionId)
  const limit = Math.max(1, Math.min(20, turns))

  // 按 turn 聚合
  const byTurn = new Map()
  for (const event of events) {
    const turn = typeof event?.data?.turn === 'number' ? event.data.turn : 0
    if (!byTurn.has(turn)) byTurn.set(turn, [])
    byTurn.get(turn).push(event)
  }
  const turnKeys = [...byTurn.keys()].sort((a, b) => a - b)
  const keep = turnKeys.slice(-limit)

  const lines = []
  let budget = DEFAULT_DETAIL_BUDGET
  const push = (line) => {
    if (budget <= 0) return
    const text = line.length > budget ? `${line.slice(0, budget)}…` : line
    lines.push(text)
    budget -= text.length
  }

  for (const turn of keep) {
    push(`\n— 第 ${turn} 轮 —`)
    for (const event of byTurn.get(turn)) {
      const type = event?.type
      if (type === 'user/message') {
        push(`👤 ${clip(textOf(event.data), 400)}`)
      } else if (type === 'assistant/message') {
        const message = event.data?.message
        const body = clip(textOf(message?.content), 400)
        if (body !== '') push(`🐳 ${body}`)
        if (event.data?.interrupted) push('   （这一轮被打断了）')
      } else if (type === 'tool/call' && includeTools) {
        push(`   🔧 ${event.data?.name}(${clipArgs(event.data?.arguments)})`)
      } else if (type === 'tool/result' && includeTools) {
        const err = event.data?.error
        push(err ? `   ✗ ${err.name}: ${clip(err.reason ?? '', 160)}` : '   ✓ 完成')
      } else if (type === 'turn/end') {
        const reason = event.data?.reason
        if (reason && reason !== 'completed') push(`   （结束原因：${reason}）`)
      }
    }
  }

  return {
    sessionId,
    turns: keep,
    totalTurns: turnKeys.length,
    includeTools,
    text: lines.join('\n').trim(),
    truncated: budget <= 0,
  }
}

/** 从事件里捞「要人拍板」的迹象：提问、失败、子代理 blocked */
export async function detectAttention(ctx, sessionId) {
  const decisions = await readDecisionProjections(ctx, sessionId)
  const events = await readEvents(ctx, sessionId)
  const hits = []
  for (const event of events) {
    const type = event?.type
    if (type === 'tool/result' && event.data?.error) {
      hits.push({
        kind: 'tool-error',
        at: event.time ?? null,
        text: clip(`${event.data.error.name}: ${event.data.error.reason ?? ''}`, 200),
      })
    }
    if (type === 'assistant/message') {
      const body = textOf(event.data?.message?.content)
      if (body.includes('task_report') && /blocked|needs_auth/.test(body)) {
        hits.push({ kind: 'subagent-blocked', at: event.time ?? null, text: clip(body, 200) })
      }
    }
  }
  // 挂起的问题和行动卡排在前面：它们才是「现在真的等你」的东西，而且能直接点。
  return [...decisions.questions, ...decisions.cards, ...hits.slice(-8)]
}
