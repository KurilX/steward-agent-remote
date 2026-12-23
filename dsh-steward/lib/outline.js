// dsh-steward / lib/outline.js
// 提纲（0.3.5）：面板点「生成提纲」时直接调模型总结当前会话，把结果返回给用户改，
// 用户确认后再 save 落库。工具 steward_outline 的 generate 也走同一条真实模型调用。
// 调用链：ctx.llm.stream({ provider, model, messages, system, maxTokens })，逐块收 text-delta。

import { generationConfig } from './generation.js'
import { meteredStream } from './usage.js'
import { liveRows } from './activity.js'
import { buildRows, buildDetail, detectAttention, readTitle, clip, readModelCatalog, NO_ABORT_SIGNAL } from './observe.js'

const OUTLINE_TIMEOUT_MS = 60_000
const OUTLINE_SYSTEM_PROMPT = [
  '你是会话总结助手。根据给出的会话原文与待处理迹象，写一份可以交接的进度提纲。目标写交付物和验收条件。已完成写变更位置、产物和实际验证结果，区分已验证和待验证。正在做写当前步骤及下一步。阻碍写具体依赖、影响和需要谁做何种决定。只写有依据的信息，后续更正优先。',
  '固定按四节输出，每节单独一行开头，标签必须原样写成「目标：」「已完成：」「正在做：」「阻碍：」，顺序不变；',
  '每节下面按实际项目分点：每个项目单独一行，以「- 【项目名】」开头，一行只写一个项目；没有内容的一节写「无」。',
  '不同项目绝对不能合并到同一行或同一句里（哪怕都完成了、都在等确认）；只有确属同一个项目下的子任务、或同一件事的子集，才可以合并成一条。',
  '项目名优先用会话里出现的项目名、仓库名或任务名；判断不出时用会话名或任务名代替。项目之间不要共用一句话，宁可多分几行，不要混写。',
  '每节 1–5 行要点，同一项目在一节里只占一条。不要改变这四个标签的叫法。',
  '不要复述原文，不要编造没有出现的内容，不要超过 600 字，不要输出 Markdown 标题或代码块围栏。',
].join('\n')

/**
 * 把 buildDetail 的结果整理成「提纲素材」。
 * @param {{ sessionId: string, text: string, turns: number[], totalTurns: number }} detail
 * @param {object[]} attention
 */
export function buildOutlineMaterial(detail, attention = []) {
  const lines = []
  lines.push('【素材】以下是这个会话最近几轮的原文摘录，请据此写提纲。')
  lines.push(detail.text === '' ? '（最近几轮没有可读的对话内容）' : detail.text.slice(-6000))
  if (attention.length > 0) {
    lines.push('\n【待处理迹象】')
    for (const hit of attention.slice(0, 4)) {
      lines.push(`- ${hit.kind}: ${clip(hit.text, 160)}`)
    }
  }
  lines.push('\n【要求】固定四节：「目标：」「已完成：」「正在做：」「阻碍：」，每节以标签开头，可续多行，没有内容写「无」。每节按项目分点：每个项目单独一行、以「- 【项目名】」开头，不同项目不要合并到同一行/同一句，只有同一项目的子任务或同一件事的子集才能合并。不要复述原文，不要超过 600 字。')
  return lines.join('\n')
}

/** 骨架版提纲：离线兜底/单测用，不再作为「生成提纲」按钮的返回。 */
export function draftOutline(detail, attention = []) {
  const lines = []
  lines.push(`覆盖轮次：第 ${detail.turns[0] ?? '?'}–${detail.turns[detail.turns.length - 1] ?? '?'} 轮（共 ${detail.totalTurns} 轮）`)
  if (attention.length > 0) {
    lines.push(`待处理：${attention.map((hit) => hit.kind).join('、')}`)
  }
  // 0.3.6 起文本用「用户：/助手：」；旧日志里的 👤/🐳 前缀仍兼容。
  const lastUser = [...detail.text.matchAll(/^(?:用户：|👤) ?(.+)$/gm)].pop()
  if (lastUser) lines.push(`最近一次交代：${clip(lastUser[1], 120)}`)
  const lastAssistant = [...detail.text.matchAll(/^(?:助手：|🐳) ?(.+)$/gm)].pop()
  if (lastAssistant) lines.push(`最近一次回应：${clip(lastAssistant[1], 120)}`)
  return lines.join('\n')
}

/** 生成记录的唯一键：会话 + 版本 */
export function outlineKey(sessionId, revision) {
  return `${sessionId}#${revision ?? 0}`
}

function getService(ctx, name) {
  try {
    return ctx && typeof ctx.get === 'function' ? ctx.get(name) ?? null : null
  } catch {
    return null
  }
}

/**
 * 取模型服务（0.3.9 修）：宿主 Cordis 的 ctx 只允许访问声明在 inject 里的服务，
 * 本插件 inject 只有 tools / connection；直接读 ctx.llm 会被代理抛
 * 「cannot get property "llm" without inject」。必须走 ctx.get('llm')（不需要 inject）。
 * 读取直接属性时包一层 try/catch，是为了兼容把 llm 挂在 ctx 上的普通单测桩；
 * 真正的宿主 ctx 抛错时静默回退，不会把内部错误抛给用户。
 */
export function resolveLlmService(ctx) {
  const fromGet = getService(ctx, 'llm')
  if (fromGet && typeof fromGet.stream === 'function') return fromGet
  try {
    const direct = ctx && ctx.llm
    if (direct && typeof direct.stream === 'function') return direct
  } catch {
    /* 未 inject 的宿主 ctx 会抛 cannot get property "llm" without inject */
  }
  return null
}

/**
 * 生成任务优先使用指定模型，未指定时读取会话当前模型（投影 modelSelection），
 * 然后宿主默认模型（agentDefaultModel），最后模型目录里的 default。
 * 都没有时抛出可读原因。
 */
export async function resolveOutlineModel(ctx, sessionId, ledger, kind = 'outline', signal = NO_ABORT_SIGNAL) {
  const selected = generationConfig(ledger?.snapshot().settings, kind).selection
  if (selected) return { provider: selected.provider, model: selected.model }
  const controller = getService(ctx, 'sessionController')
  if (controller?.projections) {
    try {
      const value = await controller.projections({ sessionId }, signal)
      const values = value?.values ?? value?.projections?.values ?? null
      const selection = values?.modelSelection ?? null
      const pick = selection?.next ?? selection?.lastUsed ?? (selection && selection.provider ? selection : null)
      if (pick && typeof pick.provider === 'string' && pick.provider !== '' && typeof pick.model === 'string' && pick.model !== '') {
        return { provider: pick.provider, model: pick.model }
      }
    } catch {
      /* 投影读不到就用默认模型 */
    }
  }
  signal.throwIfAborted()
  const defaults = getService(ctx, 'agentDefaultModel')
  try {
    const pick = typeof defaults?.currentSelection === 'function' ? defaults.currentSelection() : null
    if (pick && typeof pick.provider === 'string' && pick.provider !== '' && typeof pick.model === 'string' && pick.model !== '') {
      return { provider: pick.provider, model: pick.model }
    }
  } catch {
    /* 默认模型服务不可用 */
  }
  let catalogError = null
  try {
    const catalog = await readModelCatalog(ctx)
    const pick = catalog?.default
    if (pick && typeof pick.provider === 'string' && pick.provider !== '' && typeof pick.model === 'string' && pick.model !== '') {
      return { provider: pick.provider, model: pick.model }
    }
  } catch (err) {
    catalogError = err
  }
  throw new Error(
    catalogError
      ? `没有可用的模型：${catalogError?.message ?? String(catalogError)}`
      : '没有可用的模型：先在设置里选一个默认模型，或给这个会话选模型',
  )
}

function cleanOutlineText(raw) {
  let text = String(raw ?? '').replace(/\r\n?/g, '\n').trim()
  // 模型偶尔会套一层 ``` 围栏，剥掉；不破坏正文里的行内代码
  const fenced = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/.exec(text)
  if (fenced) text = fenced[1].trim()
  if (text.length > 2000) text = `${text.slice(0, 2000)}…`
  return text
}

/**
 * 真实模型调用：读取会话最近几轮原文，让模型总结成提纲文本。
 * 失败时抛出可读错误（没有模型、模型报错、超时、返回空）。
 * @param {object} ctx 宿主 context（通过 ctx.get('llm') 取模型服务）
 * @param {string} sessionId
 * @param {{ detail: object, attention: object[], signal?: AbortSignal }} input
 */
export async function summarizeOutlineWithModel(ctx, sessionId, input = {}) {
  const llm = resolveLlmService(ctx)
  if (!llm || typeof llm.stream !== 'function') {
    throw new Error('宿主没有提供模型服务（ctx.get("llm")），无法生成提纲')
  }
  const { provider, model } = await resolveOutlineModel(ctx, sessionId, input.ledger)
  const material = buildOutlineMaterial(input.detail ?? { text: '', turns: [], totalTurns: 0 }, Array.isArray(input.attention) ? input.attention : [])
  const controller = new AbortController()
  const timer = setTimeout(() => {
    try { controller.abort() } catch { /* ignore */ }
  }, OUTLINE_TIMEOUT_MS)
  if (typeof timer.unref === 'function') timer.unref()
  const abortFromCaller = () => {
    try { controller.abort() } catch { /* ignore */ }
  }
  if (input.signal && typeof input.signal.addEventListener === 'function') {
    if (input.signal.aborted) abortFromCaller()
    else input.signal.addEventListener('abort', abortFromCaller, { once: true })
  }
  const parts = []
  let finish = null
  try {
    const options = {
      provider,
      model,
      system: OUTLINE_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'text', text: material }] }],
      maxTokens: 1200,
      signal: controller.signal,
    }
    for await (const chunk of meteredStream(llm, options, input.ledger, sessionId, '提纲')) {
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') parts.push(chunk.text)
      else if (chunk.type === 'finish') finish = chunk.reason ?? null
    }
  } catch (err) {
    const message = err && err.message ? String(err.message) : String(err)
    throw new Error(`模型调用失败：${message}`)
  } finally {
    clearTimeout(timer)
    if (input.signal && typeof input.signal.removeEventListener === 'function') {
      input.signal.removeEventListener('abort', abortFromCaller)
    }
  }
  const kind = finish && typeof finish === 'object' && typeof finish.kind === 'string' ? finish.kind : (typeof finish === 'string' ? finish : '')
  if (kind === 'error' || kind === 'aborted') {
    const failure = finish && typeof finish === 'object' && finish.failure ? finish.failure : null
    const reason = failure && (failure.message || failure.code) ? String(failure.message || failure.code) : (controller.signal.aborted ? '超时或已取消' : kind)
    throw new Error(`模型调用失败：${reason}`)
  }
  if (kind === 'max-tokens') throw new Error('模型输出被截断（max-tokens），请重试或缩短会话窗口')
  const outline = cleanOutlineText(parts.join(''))
  if (outline === '') throw new Error('模型没有返回可用的提纲内容')
  return { outline, provider, model, material }
}

// 总管家只提供模型选择，按会话分配统一的项目摘录预算。
export async function outlineInput(ctx, sessionId, state) {
  if (sessionId !== state.settings.stewardId) {
    return { detail: await buildDetail(ctx, sessionId, { turns: 8 }), attention: await detectAttention(ctx, sessionId) }
  }
  const entries = Object.values(state.watch || {}).filter(e => e.sessionId !== sessionId).sort((a,b)=>(a.tag||'').localeCompare(b.tag||''))
  if (!entries.length) throw new Error('请先添加需要整理提纲的常用会话')
  const ordered=liveRows(await buildRows(ctx,entries),state)
  const budget = Math.floor(6000 / entries.length)
  const parts = []
  for (const entry of ordered) {
    const name=entry.display
    const detail = await buildDetail(ctx, entry.sessionId, { turns: 4 })
    const prefix = '【' + (entry.tag ? entry.tag+' / ' : '') + name.slice(0, Math.min(60, Math.floor(budget / 3))) + '】'
    const status=entry.status+' '+entry.pendingSummary.join(' / ').slice(0,Math.floor(budget/3))
    parts.push(prefix+status+detail.text.slice(-Math.max(1,budget-prefix.length-status.length-1)))
  }
  const hint = entries.some(e=>e.tag) ? '各节内按标签归类，保留【标签 / 项目名】并将同标签项目相邻排列。\n' : ''
  return { detail: { text: hint+parts.join('\n').slice(0,6000-hint.length), turns: [] }, attention: [] }
}

export async function generateOutline(ctx, sessionId, input = {}) {
  if (input.ledger && !input.detail) input = { ...input, ...await outlineInput(ctx, sessionId, input.ledger.snapshot()) }
  const detail = input.detail ?? await buildDetail(ctx, sessionId, { turns: 8, includeTools: false })
  const attention = input.attention ?? await detectAttention(ctx, sessionId)
  const result = await summarizeOutlineWithModel(ctx, sessionId, { detail, attention, signal: input.signal, ledger: input.ledger })
  const turns = Array.isArray(detail.turns) ? detail.turns : []
  return {
    outline: result.outline,
    provider: result.provider,
    model: result.model,
    turnsCovered: turns.length > 0 ? turns[turns.length - 1] : 0,
  }
}
