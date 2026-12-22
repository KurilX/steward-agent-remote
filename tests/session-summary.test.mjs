// 0.3.7：常用会话汇总（大致情况 / 待拍板 / 待验收）由模型生成，不用脚本模板拼。
// 覆盖：把素材给模型、解析结构化 JSON、表格排版与转义、模型失败时报错、route summary op。

import test from 'node:test'
import assert from 'node:assert/strict'

import { buildSummaryMaterial, summarizeSessionsWithModel, summaryTableMarkdown, generateSessionSummaries } from '../dsh-steward/lib/summary.js'
import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub } from './helpers.mjs'

const STEWARD = 'session-steward'
const CHILD = 'session-child'
const OTHER = 'session-other'

function makeCtx({ chunks, selection, events = {} } = {}) {
  const calls = []
  const base = {
    calls,
    get(name) {
      if (name === 'llm') {
        return {
          stream: (options) => {
            calls.push(options)
            return (async function* gen() {
              for (const chunk of chunks || []) yield chunk
            })()
          },
        }
      }
      if (name === 'sessionController') {
        return {
          projections: async () => ({ values: { modelSelection: { next: selection ?? { provider: 'deepseek', model: 'chat-model' } } } }),
          state: async () => null,
          list: async () => ({ items: [] }),
        }
      }
      if (name === 'sessionQuery') {
        return {
          observeSession: async (id) => ({ events: (events[id] ?? []).slice(), dispose() {} }),
          readTitleSnapshot: async (id) => ({ title: { title: id === STEWARD ? '管家总仓' : id } }),
        }
      }
      if (name === 'modelController') return { catalog: async () => ({ default: null, groups: [] }) }
      return undefined
    },
  }
  return base
}

const ITEMS = [
  { sessionId: STEWARD, display: '管家总仓', status: 'working', modelLabel: 'deepseek/chat', pendingQuestions: 0, pendingCards: 0, queueCount: 0, materialText: '用户：帮我汇总\n助手：好的', attention: [] },
  { sessionId: CHILD, display: '小Y', status: 'needs-you', modelLabel: 'deepseek/chat', pendingQuestions: 1, pendingCards: 0, queueCount: 1, materialText: '用户：更新 README\n助手：已更新，等确认', attention: [{ kind: 'question', text: '要不要提交？' }] },
]

const GOOD_JSON = JSON.stringify({
  rows: [
    { sessionId: STEWARD, situation: '正在汇总常用会话', decisions: '无', acceptance: '无' },
    { sessionId: CHILD, situation: '已更新 README', decisions: '要不要提交？', acceptance: '等确认发布' },
  ],
})

test('0.3.7 汇总：buildSummaryMaterial 带上会话 id、最近对话与待处理迹象', () => {
  const material = buildSummaryMaterial(ITEMS)
  assert.ok(material.includes(STEWARD) && material.includes(CHILD), '每个会话的 id 都要给模型')
  assert.ok(material.includes('名称: 小Y'), '应带会话名')
  assert.ok(material.includes('帮我汇总'), '应带最近对话摘录')
  assert.ok(material.includes('要不要提交？'), '应带待处理迹象')
  assert.ok(material.includes('只输出 JSON') || material.includes('JSON'), '要求模型输出 JSON')
})

test('0.3.7 汇总：真实模型调用—把素材发给模型并解析成结构化行', async () => {
  const ctx = makeCtx({ chunks: [{ type: 'text-delta', text: GOOD_JSON }, { type: 'finish', reason: { kind: 'stop' } }] })
  const result = await summarizeSessionsWithModel(ctx, STEWARD, ITEMS)
  assert.equal(ctx.calls.length, 1, '应调用一次 ctx.llm.stream')
  const options = ctx.calls[0]
  assert.equal(options.provider, 'deepseek')
  assert.equal(options.model, 'chat-model')
  assert.ok(options.system.includes('大致情况') && options.system.includes('待拍板') && options.system.includes('待验收'))
  const material = options.messages[0].content[0].text
  assert.ok(material.includes('帮我汇总') && material.includes('帮我汇总') === true)
  assert.equal(result.provider, 'deepseek')
  assert.equal(result.model, 'chat-model')
  assert.equal(result.rows.length, 2)
  assert.deepEqual(result.rows.map((row) => row.sessionId), [STEWARD, CHILD], '行顺序与常用名单一致')
  assert.equal(result.rows[1].situation, '已更新 README')
  assert.equal(result.rows[1].decisions, '要不要提交？')
  assert.equal(result.rows[1].acceptance, '无', '自由文本不是交付验收')
  assert.ok(result.markdown.includes('| 会话 | 状态 | 活跃时间 | 大致情况 | 待拍板 | 待验收 |'), '应生成带状态与活跃时间的 Markdown 表格')
  assert.ok(result.markdown.includes('| 小Y | 等你拍板 | — | 已更新 README | 要不要提交？ | 无 |'))
})

test('0.3.7 汇总：模型返回缺字段 / 多字段时按常用名单补全，空值写「无」', async () => {
  const ctx = makeCtx({
    chunks: [{ type: 'text-delta', text: '```json\n{"rows":[{"sessionId":"' + CHILD + '","situation":"在做 A","decisions":"","acceptance":null},{"sessionId":"ghost","situation":"不该出现"}]}\n```' }, { type: 'finish', reason: { kind: 'stop' } }],
  })
  const result = await summarizeSessionsWithModel(ctx, STEWARD, ITEMS)
  assert.equal(result.rows.length, 2, '仍按输入会话输出两行，不因模型少给而少行')
  const stewardRow = result.rows.find((row) => row.sessionId === STEWARD)
  const childRow = result.rows.find((row) => row.sessionId === CHILD)
  assert.ok(stewardRow && childRow)
  assert.equal(stewardRow.situation, '无', '模型没给的字段写「无」')
  assert.equal(childRow.situation, '在做 A')
  assert.equal(childRow.decisions, '无')
  assert.equal(childRow.acceptance, '无')
  assert.equal(result.rows.some((row) => row.sessionId === 'ghost'), false, '模型编出来的会话不显示')
})

test('0.3.7 汇总：模型服务缺失 / 返回非 JSON / 报错 / 截断都给出可读错误，不回退脚本模板', async () => {
  const noLlm = { get: () => undefined }
  await assert.rejects(() => summarizeSessionsWithModel(noLlm, STEWARD, ITEMS), /没有提供模型服务/)

  const badJson = makeCtx({ chunks: [{ type: 'text-delta', text: '这不是 JSON' }, { type: 'finish', reason: { kind: 'stop' } }] })
  await assert.rejects(() => summarizeSessionsWithModel(badJson, STEWARD, ITEMS), /不是有效 JSON/)

  const failing = makeCtx({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { message: '上游 500' } } }] })
  await assert.rejects(() => summarizeSessionsWithModel(failing, STEWARD, ITEMS), /模型调用失败：上游 500/)

  const truncated = makeCtx({ chunks: [{ type: 'text-delta', text: '{"rows":[' }, { type: 'finish', reason: { kind: 'max-tokens' } }] })
  await assert.rejects(() => summarizeSessionsWithModel(truncated, STEWARD, ITEMS), /被截断/)

  const empty = makeCtx({ chunks: [{ type: 'finish', reason: { kind: 'stop' } }] })
  await assert.rejects(() => summarizeSessionsWithModel(empty, STEWARD, ITEMS), /没有返回可用的汇总内容/)
})

test('0.3.7 汇总：summaryTableMarkdown 转义竖线、换行压成一行', () => {
  const text = summaryTableMarkdown([
    { sessionId: 'a', display: '会话 a', situation: '第一行\n第二行', decisions: '要 | 不要', acceptance: '' },
  ])
  assert.ok(text.includes('| 会话 a | — | — | 第一行 第二行 | 要 \\| 不要 | 无 |'), text)
})

test('0.3.7 汇总：route summary op 汇总常用会话（走模型），失败返回可读错误', async () => {
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: {
      [STEWARD]: { sessionId: STEWARD, alias: '管家总仓', order: 0, pinned: true },
      [CHILD]: { sessionId: CHILD, alias: '小Y', order: 1, pinned: false },
    },
  })
  const ctx = makeCtx({
    chunks: [{ type: 'text-delta', text: GOOD_JSON }, { type: 'finish', reason: { kind: 'stop' } }],
    events: {
      [STEWARD]: [
        { type: 'turn/start', data: { turn: 1 }, time: 1, seq: 1 },
        { type: 'user/message', data: { content: [{ type: 'text', text: '帮我汇总' }] }, time: 2, seq: 2 },
        { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '好的' }] } }, time: 3, seq: 3 },
      ],
      [CHILD]: [
        { type: 'turn/start', data: { turn: 1 }, time: 1, seq: 1 },
        { type: 'user/message', data: { content: [{ type: 'text', text: '更新 README' }] }, time: 2, seq: 2 },
        { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '已更新 README' }] } }, time: 3, seq: 3 },
      ],
    },
  })
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(), getStewardId: () => STEWARD })
  const res = await ops.handle('summary', {})
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.count, 1)
  assert.doesNotMatch(ctx.calls[0].messages[0].content[0].text, /帮我汇总|管家总仓/)
  assert.equal(ctx.calls.length, 1, '应真的调了模型')
  assert.equal(res.value.rows.length, 1)
  assert.ok(res.value.markdown.includes('| 会话 | 状态 | 活跃时间 | 大致情况 | 待拍板 | 待验收 |'))
  assert.ok(ctx.calls[0].messages[0].content[0].text.includes('更新 README'), '素材来自每个常用会话的最近对话')

  const failingCtx = makeCtx({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { message: '上游超时' } } }] })
  const failingOps = createOps({ getCtx: () => failingCtx, ledger, confirms: createConfirmsStub(), getStewardId: () => STEWARD })
  const failed = await failingOps.handle('summary', {})
  assert.equal(failed.ok, false)
  assert.ok(failed.error.message.includes('汇总失败') && failed.error.message.includes('上游超时'), '错误要可读')
})

test('0.3.7 汇总：常用名单为空时 route summary 明确报错，不调模型', async () => {
  const ledger = createLedgerStub({ settings: { stewardId: STEWARD } })
  const ctx = makeCtx({ chunks: [] })
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(), getStewardId: () => STEWARD })
  const res = await ops.handle('summary', {})
  assert.equal(res.ok, false)
  assert.ok(res.error.message.includes('没有可汇总的会话'))
  assert.equal(ctx.calls.length, 0)
})

test('0.3.7 汇总：generateSessionSummaries 读取每个会话最近对话再交给模型', async () => {
  const ctx = makeCtx({
    chunks: [{ type: 'text-delta', text: GOOD_JSON }, { type: 'finish', reason: { kind: 'stop' } }],
    events: {
      [STEWARD]: [
        { type: 'user/message', data: { content: [{ type: 'text', text: '管家在汇总' }] }, time: 2, seq: 1 },
      ],
      [CHILD]: [
        { type: 'user/message', data: { content: [{ type: 'text', text: '小Y 更新 README' }] }, time: 2, seq: 1 },
      ],
    },
  })
  const result = await generateSessionSummaries(ctx, [
    { sessionId: STEWARD, display: '管家总仓', status: 'working' },
    { sessionId: CHILD, display: '小Y', status: 'needs-you' },
  ], { anchorSessionId: STEWARD })
  assert.equal(result.count, 2)
  assert.ok(result.generatedAt)
  const material = ctx.calls[0].messages[0].content[0].text
  assert.ok(material.includes('管家在汇总'))
  assert.ok(material.includes('小Y 更新 README'))
})

test('汇总按六个会话分批，自动更新复用未变素材，手动生成强制刷新',async()=>{
  const targets=Array.from({length:7},(_,i)=>({sessionId:'s'+i}))
  const events=Object.fromEntries(targets.map(t=>[t.sessionId,[{type:'user/message',data:{content:'第一轮'}}]]))
  const ctx=makeCtx({events,chunks:[{type:'text-delta',text:JSON.stringify({rows:targets.map(t=>({...t,situation:'进度'}))})}]})
  const previous=await generateSessionSummaries(ctx,targets)
  assert.equal(ctx.calls.length,2)
  events.s2.push({type:'assistant/message',data:{message:{content:'进度变化'}}})
  const next=await generateSessionSummaries(ctx,targets,{previous})
  assert.equal(ctx.calls.length,3)
  assert.match(ctx.calls[2].messages[0].content[0].text,/进度变化/)
  assert.doesNotMatch(ctx.calls[2].messages[0].content[0].text,/sessionId: s1/)
  assert.deepEqual(next.rows.map(r=>r.sessionId),targets.map(t=>t.sessionId))
  await generateSessionSummaries(ctx,targets)
  assert.equal(ctx.calls.length,5)
})
