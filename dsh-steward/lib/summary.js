// dsh-steward / lib/summary.js
// 0.3.7：常用会话汇总。默认走真实模型（ctx.llm.stream）生成每个会话的
// 「大致情况 / 待拍板 / 待验收」三列内容，不用脚本模板拼文字。
// 只有表格排版（把结构化行拼成 Markdown 表格）是确定性的。

import { summarySignals } from './summary-signals.js'
import { meteredStream } from './usage.js'
import {activityOrder} from './activity.js'
import { tagged } from './groups.js'
import { createHash } from 'node:crypto'
import { buildDetail, detectAttention, readEvents, cleanVisibleText, attachDescendants, mapLimited } from './observe.js'
import { resolveOutlineModel, resolveLlmService } from './outline.js'

export const SUMMARY_TIMEOUT_MS = 90_000
export const SUMMARY_BATCH_SIZE = 6
export class SummaryFailure extends Error {
  constructor(code,message,options){super(message,options);this.code=code}
}
const SUMMARY_DETAIL_TURNS = 6
const MATERIAL_PER_SESSION = 1600

export const SUMMARY_COLUMNS = ['会话', '状态', '活跃时间', '大致情况', '待拍板', '待验收']

const STATUS_LABELS = {
  working: '进行中',
  'needs-you': '等你拍板',
  queued: '排队中',
  idle: '空闲',
  cold: '已休眠',
}

/** 状态键转中文标签（汇总表是中文表头；面板里另有本地化徽标）。 */
export function summaryStatusLabel(status) {
  return STATUS_LABELS[status] || (status ? String(status) : '—')
}

/** 最近活跃时间：以本地时间 YYYY-MM-DD HH:mm 展示；读不到给「—」。 */
export function formatActiveAt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const SUMMARY_SYSTEM_PROMPT = [
  '你是总管家助手，负责根据给出的常用会话最近几轮对话与待处理迹象，为每个会话写三列结构化进展。',
  '状态与最近活跃时间由程序按事实填写，请依下列结构给出大致情况、待拍板问题及支撑待验收与巡查状态的证据。',
  '只输出一个 JSON 对象，不要输出任何解释、Markdown 围栏或其它文字：',
  '{"rows":[{"sessionId":"会话 id","situation":"大致情况","decisions":"待拍板","delivery":null,"patrol":null}]}',
  '要求：',
  '- 每个输入会话恰好一行，sessionId 必须原样照抄；不要增加、合并或遗漏会话。',
  '- situation（大致情况）：先点明项目和交付目标，再写实际进展、验证证据及下一步。标明卡点，避免只说正在处理，140 字以内。',
  '- decisions（待拍板）：只写尚未解决的具体问题、可选项和影响，已回答的不再列出；没有就写「无」。巡查若真需用户选择，另填 decisionEvidence 逐字引用本轮向用户提问的原话；普通异常绝不是决策。',
  '- 待验收：另输出 delivery 和 patrol 两个独立字段。不输出自由文本 acceptance。只有已交付且明确要求人工具体检查的产物才填 delivery，否则 null；例行巡查报告、运行中、待构建或测试计划不是交付物。同一会话也可以有真正交付。格式 {status:"delivered",requiresHuman:true,artifact:"原文稳定路径或标识",version:"原文版本或提交（无则空串）",check:"逐字引用具体人工检查步骤",evidence:"逐字引用原文交付事实"}。不能编造。',
  '- patrol 仅针对最新一次定时巡查或监控实况，不因会话名称推定，非巡查为 null；格式 {status:"healthy|anomaly|recovered|unknown",issueKey:"稳定问题键（对象/指标，不含时间或次数）",severity:"info|warning|critical",detail:"说明",evidence:"逐字引用本次观测"}。明确恢复才 recovered，结果不明不能判健康。单纯异常、例行运行或已回答问题不写入待拍板。',
  '- 只能依据给出的素材，不要编造素材里没有的进展、数字或链接。',
  '- 文本值使用单行纯文本，不要用 Markdown 表格语法。',
].join('\n')

function clipText(text, max) {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/** 把每个会话的元信息、最近对话与待处理迹象拼成一份给模型的素材。 */
export function buildSummaryMaterial(items) {
  const list = Array.isArray(items) ? items : []
  const lines = ['【常用会话素材】']
  list.forEach((item, index) => {
    lines.push('')
    lines.push(`## 会话 ${index + 1}`)
    lines.push(`sessionId: ${item.sessionId}`)
    lines.push(`名称: ${tagged(item.tag,item.display || item.sessionId).slice(0, 100)}`)
    if (item.patrolTurn) lines.push('来源：宿主确认本轮为定时任务。照实区分巡查和真正交付，不要推断结果。')
    if (Array.isArray(item.patrolOpen) && item.patrolOpen.length) lines.push('本会话已有异常的标识（仅供复用键，不是本轮观测证据）：'+item.patrolOpen.map(x=>String(x?.issueKey ?? x).slice(0,160)).slice(0,12).join('、'))
    if (item.unreadable) lines.push('会话历史不可用，只可陈述宿主确认的状态与待处理事项；不要猜测进展。')
    if (item.status) lines.push(`状态: ${item.status}`)
    if (item.updatedAt !== undefined && item.updatedAt !== null) lines.push(`最近活跃: ${formatActiveAt(item.updatedAt)}`)
    if (item.modelLabel) lines.push(`模型: ${item.modelLabel.slice(0, 100)}`)
    if(item.pendingSummary?.length) lines.push('待拍板：'+item.pendingSummary.join(' / ').slice(0,600))
    if (Number(item.pendingQuestions) > 0) lines.push(`待答提问数: ${item.pendingQuestions}`)
    if (Number(item.pendingCards) > 0) lines.push(`待处理行动卡数: ${item.pendingCards}`)
    if (Number(item.queueCount) > 0) lines.push(`排队消息数: ${item.queueCount}`)
    lines.push('【最近对话摘录】')
    const text = String(item.materialText ?? '').trim()
    lines.push(text === '' ? '（最近几轮没有可读的对话内容）' : text.slice(item.patrolTurn ? -8800 : -MATERIAL_PER_SESSION))
    const attention = Array.isArray(item.attention) ? item.attention : []
    if (attention.length > 0) {
      lines.push('【待处理迹象】')
      for (const hit of attention.slice(0, 3)) {
        lines.push(`- ${hit.kind}: ${clipText(hit.text, 160)}`)
      }
    }
  })
  lines.push('')
  lines.push('【要求】按系统要求只输出 JSON，rows 的条数与顺序与上面的会话一一对应。')
  return lines.join('\n')
}

function cleanModelText(raw) {
  let text = String(raw ?? '').replace(/\r\n?/g, '\n').trim()
  const fenced = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/.exec(text)
  if (fenced) text = fenced[1].trim()
  return text
}

/** 从模型输出里提取 JSON 对象：容错前后多余文字。 */
function parseSummaryJson(raw) {
  const text = cleanModelText(raw)
  if (text === '') throw new Error('模型没有返回可用的汇总内容')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  const candidate = start !== -1 && end > start ? text.slice(start, end + 1) : text
  let data
  try {
    data = JSON.parse(candidate)
  } catch {
    throw new Error('模型返回的汇总不是有效 JSON，无法解析')
  }
  const rows = Array.isArray(data?.rows) ? data.rows : (Array.isArray(data) ? data : null)
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('模型返回的汇总里没有 rows')
  return rows
}

function cellText(value) {
  const text = String(value ?? '').replace(/\r?\n/g, ' ').trim()
  return text === '' ? '无' : text
}

/** 把结构化汇总行拼成 Markdown 表格（只做排版与转义，不生成内容）。 */
export function summaryTableMarkdown(rows) {
  const list = Array.isArray(rows) ? rows : []
  const esc = (value) => cellText(value).replace(/\|/g, '\\|')
  const lines = [
    `| ${SUMMARY_COLUMNS.join(' | ')} |`,
    '| --- | --- | --- | --- | --- | --- |',
  ]
  for (const row of list) {
    lines.push(`| ${esc(tagged(row.tag,row.display || row.sessionId))} | ${esc(summaryStatusLabel(row.status))} | ${esc(formatActiveAt(row.updatedAt))} | ${esc(row.situation)} | ${esc(row.decisions)} | ${esc(row.acceptance)} |`)
  }
  return lines.join('\n')
}

/**
 * 真实模型调用：让模型为每个会话写三列结构化汇总。
 * 失败时抛出可读错误——不退回脚本模板（需求：默认都走 LLM 生成）。
 * @param {object} ctx 宿主 context（通过 ctx.get('llm') 取模型服务）
 * @param {string} anchorSessionId 用来解析模型的会话 id（通常是总管家）
 * @param {object[]} items [{ sessionId, display, status, modelLabel, pendingQuestions, pendingCards, queueCount, materialText, attention }]
 */
export async function summarizeSessionsWithModel(ctx, anchorSessionId, items, ledger, selection, outerSignal, timeoutMs=SUMMARY_TIMEOUT_MS) {
  const list = Array.isArray(items) ? items.filter((item) => item && typeof item.sessionId === 'string' && item.sessionId !== '') : []
  if (list.length === 0) throw new Error('没有可汇总的常用会话')
  const llm = resolveLlmService(ctx)
  if (!llm || typeof llm.stream !== 'function') {
    throw new SummaryFailure('model-unavailable','宿主没有提供模型服务（ctx.get("llm")），无法生成汇总')
  }
  const { provider, model } = selection ?? await resolveOutlineModel(ctx, anchorSessionId || list[0].sessionId, ledger, 'summary')
  const material = buildSummaryMaterial(list)
  const controller = new AbortController()
  const timer = setTimeout(() => {
    try { controller.abort() } catch { /* ignore */ }
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()
  const parts = []
  let finish = null
  try {
    const options = {
      provider,
      model,
      system: SUMMARY_SYSTEM_PROMPT + (list.some(item=>item.materialText?.includes('【强制汇总】')) ? '\n当前为强制汇总。优先说明实时进度、最后活动、正在等待的操作、可能卡点和下一步，不把未结束的任务视为完成。' : ''),
      messages: [{ role: 'user', content: [{ type: 'text', text: material }] }],
      maxTokens: Math.min(8000, 400 + list.length * 850),
      signal: outerSignal ? AbortSignal.any([outerSignal,controller.signal]) : controller.signal,
    }
    for await (const chunk of meteredStream(llm, options, ledger, anchorSessionId, '汇总')) {
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') parts.push(chunk.text)
      else if (chunk.type === 'finish') finish = chunk.reason ?? null
    }
  } catch (err) {
    const message = err && err.message ? String(err.message) : String(err)
    if(controller.signal.aborted||outerSignal?.aborted)throw new SummaryFailure('model-timeout','等待汇总模型超时')
    throw new SummaryFailure('model-failed',`模型调用失败：${message}`)
  } finally {
    clearTimeout(timer)
  }
  if(controller.signal.aborted||outerSignal?.aborted)throw new SummaryFailure('model-timeout','等待汇总模型超时')
  const kind = finish && typeof finish === 'object' && typeof finish.kind === 'string' ? finish.kind : (typeof finish === 'string' ? finish : '')
  if (kind === 'error' || kind === 'aborted') {
    const failure = finish && typeof finish === 'object' && finish.failure ? finish.failure : null
    const reason = failure && (failure.message || failure.code) ? String(failure.message || failure.code) : (controller.signal.aborted ? '超时或已取消' : kind)
    throw new SummaryFailure('model-failed',`模型调用失败：${reason}`)
  }
  if (kind === 'max-tokens') throw new SummaryFailure('model-output','模型输出被截断（max-tokens），请减少常用会话数或稍后重试')
  let parsed
  try{parsed=parseSummaryJson(parts.join(''))}catch(err){throw new SummaryFailure('model-output',err.message)}
  if(outerSignal&&(!list.every(item=>parsed.some(row=>row?.sessionId===item.sessionId))||parsed.length!==list.length))throw new SummaryFailure('model-output','模型漏写或增加了会话')
  const byId = new Map(parsed.map((row) => [String(row?.sessionId ?? ''), row]))
  const rows = list.map((item) => {
    const hit = byId.get(item.sessionId) ?? {}
    const signals = summarySignals(hit,item)
    const decisionText = cellText(hit.decisions ?? hit['待拍板'] ?? '')
    const decisionEvidence = typeof hit.decisionEvidence === 'string' ? hit.decisionEvidence.trim() : ''
    const supportedDecision = !signals.patrol || item.pendingQuestions > 0 || item.pendingCards > 0 ||
      (decisionEvidence.length >= 4 && String(item.patrolObservation ?? item.materialText ?? '').slice(item.patrolTurn ? -8000 : -MATERIAL_PER_SESSION).includes(decisionEvidence))
    return {
      sessionId: item.sessionId,
      tag: item.tag || '',
      display: item.display || item.sessionId,
      status: item.status || '',
      updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : null,
      situation: cellText(hit.situation ?? hit['大致情况'] ?? ''),
      decisions: item.pendingSummary?.join(' / ') || (supportedDecision ? decisionText : '无'),
      ...signals,
    }
  })
  return { rows, provider, model, markdown: summaryTableMarkdown(rows) }
}

/**
 * 读取每个常用会话的最近对话与待处理迹象，再交给模型汇总。
 * @param {object[]} targets [{ sessionId, display, status, modelLabel, pendingQuestions, pendingCards, queueCount }]
 */
export function liveExcerpt(events, streaming) {
  const lines=[]
  let partial=''
  for(const e of events) {
    const d=e?.data || {}
    if(e.type==='turn/start') { lines.length=0; partial='' }
    if(e.type==='assistant/chunk' && d.chunk?.type==='text-delta') partial=(partial+d.chunk.text).slice(-500)
    if(e.type==='assistant/message') partial=''
    if(e.type==='tool/call') lines.push('调用 '+String(d.name).slice(0,80))
    if(e.type==='tool/result') lines.push(d.error || d.message?.isError ? '工具失败 '+String(d.error?.reason||'').slice(0,90) : '工具返回')
    if(e.type==='turn/end') lines.push('本轮已结束')
    if(lines.length>6) lines.shift()
  }
  const at=events.at(-1)?.time
  return '【强制汇总】标清当前步骤、最后活动、疑似阻塞和下一步，未完成不可称已完成。'+
    (Number.isFinite(at)?new Date(at).toISOString():'')+' '+lines.join(' → ')+' '+cleanVisibleText(streaming || partial)
}

export async function generateSessionSummaries(ctx, targets, options = {}) {
  const list = Array.isArray(targets) ? targets.filter((item) => item && typeof item.sessionId === 'string' && item.sessionId !== '') : []
  if (list.length === 0) throw new Error('常用名单还是空的，没有可汇总的会话')
  // 同一份汇总的所有批次使用同一个模型。切换模型后旧行不可复用。
  const anchorSessionId = options.anchorSessionId || list[0].sessionId
  const selection = options.selection ?? await resolveOutlineModel(ctx, anchorSessionId, options.ledger, 'summary')
  const cachedSummary = options.previous
  const sameModel = cachedSummary?.provider === selection.provider && cachedSummary?.model === selection.model
  const previous = new Map((!options.force && sameModel ? cachedSummary.rows || [] : []).map(row => [row.sessionId, row]))
  const completed = new Map()
  const keys = new Map()
  const materialItems = []
  const sources=list.map(row=>({...row}))
  if(options.force) await attachDescendants(ctx,sources,options.signal,options.read,options.canSee)
  options.signal?.throwIfAborted()
  const materials=await mapLimited(sources,async target=>{
    const readHistory=async id=>options.read?options.read('summaryHistory',id,s=>readEvents(ctx,id,{strict:true,signal:s})):{state:'ready',value:await readEvents(ctx,id,{signal:options.signal})}
    const history=await readHistory(target.sessionId)
    const events=history.value??[]
    options.signal?.throwIfAborted()
    let detail = null
    let attention = []
    try {
      detail = await buildDetail(ctx, target.sessionId, { turns: SUMMARY_DETAIL_TURNS, includeTools: false, events, signal:options.signal })
    } catch {
      detail = null
    }
    try {
      attention = await detectAttention(ctx, target.sessionId, options.read?events.slice(-2000):events,{signal:options.signal,skipDecisions:!!options.read})
    } catch {
      attention = []
    }
    const item = {
      ...target,
      tag:options.ledger?.snapshot().watch?.[target.sessionId]?.tag || target.tag || '',
      materialText: detail && typeof detail.text === 'string' ? detail.text : '',
      attention: Array.isArray(attention) ? attention : [],
      ...(history.state!=='ready'?{unreadable:true}:{})
    }
    if (options.force) {
      const children=target.children.filter(c=>options.liveText?.has(c.sessionId) || !['inactive','idle','ended'].includes(c.activity))
      const current=await mapLimited(children.slice(-4),async c=>{
        const child=await readHistory(c.sessionId)
        return (c.label||c.sessionId)+' '+liveExcerpt((child.value??[]).slice(-2000),options.canSee&&!options.canSee(c.sessionId)?null:options.liveText?.get(c.sessionId)).slice(-140)
      })
      item.materialText += '\n'+liveExcerpt(options.read?events.slice(-2000):events,options.liveText?.get(target.sessionId))+'\n'+current.join('\n')
    }
    return item
  },4)
  options.signal?.throwIfAborted()
  const missed=materials.filter(item=>item.unreadable).length
  if(missed)throw new SummaryFailure('history-unavailable','部分常用会话历史未读到',{cause:{available:materials.length-missed,total:materials.length}})
  for(const item of materials) {
    // 自动更新只重算素材发生变化的行，手动生成总是重新调用模型。
    const key = createHash('sha256').update('summary-signals-v1\0').update(buildSummaryMaterial([item])).digest('hex')
    const cached = previous.get(item.sessionId)
    if (item.materialText && cached?.materialKey === key) completed.set(item.sessionId, cached)
    else materialItems.push(item)
    keys.set(item.sessionId, key)
  }
  // 分批限制输入，任何一批失败都不覆盖上一次完整结果。
  const result = { ...selection }
  for (let i = 0; i < materialItems.length; i += SUMMARY_BATCH_SIZE) {
    options.signal?.throwIfAborted()
    const run=signal=>summarizeSessionsWithModel(ctx, anchorSessionId, materialItems.slice(i,i+SUMMARY_BATCH_SIZE), options.ledger, selection, signal, options.modelTimeoutMs)
    const batch=await (options.runModel?options.runModel(run):run(options.signal))
    for (const row of batch.rows) completed.set(row.sessionId, { ...row, materialKey: keys.get(row.sessionId) })
  }
  result.rows = list.map(item => completed.get(item.sessionId)).sort(activityOrder)
  if (options.force) result.forced = true
  result.markdown = summaryTableMarkdown(result.rows)
  return {
    ...result,
    generatedAt: new Date().toISOString(),
    count: result.rows.length,
  }
}
