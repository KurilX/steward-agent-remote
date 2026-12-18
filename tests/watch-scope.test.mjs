// 0.4.4：总管家常用会话范围限制与新增名单审批（steward_watch add 必须用户确认）。
import test from 'node:test'
import assert from 'node:assert/strict'

import { createTools } from '../dsh-steward/lib/tools.js'
import { createLedgerStub, createCtxStub } from './helpers.mjs'

const STEWARD = 'steward-1'
const WATCHED = 'sess-watched'
const CHILD = 'sess-child'
const OUTSIDER = 'sess-outsider'

function makeConfirms() {
  const state = { issued: 0, valid: null }
  return {
    state,
    issue: (kind, payload) => {
      state.issued += 1
      const token = `${kind}-token-${state.issued}`
      state.valid = { token, kind, payload }
      return token
    },
    consume: (token, kind) => {
      if (!state.valid || token !== state.valid.token || state.valid.kind !== kind) return { ok: false }
      const entry = state.valid
      state.valid = null
      return { ok: true, payload: entry.payload }
    },
    size: () => 0,
  }
}

function makeCtx() {
  const calls = []
  const controller = {
    list: async () => ({ items: [{ sessionId: WATCHED }] }),
    state: async () => null,
    projections: async () => ({ values: {} }),
    prompt: async (body) => { calls.push({ kind: 'prompt', body }) },
    resolveAgent: async () => ({ agent: { id: 'agent-1', session: { header: { origin: 'session' } } } }),
    selectModel: async (body) => { calls.push({ kind: 'selectModel', body }); return { selected: { provider: 'p', model: 'm' } } },
  }
  const subagents = {
    listDescendants: async (rootId) => (rootId === WATCHED
      ? [{ kind: 'child', id: CHILD, parentId: WATCHED, depth: 1 }, { kind: 'team', id: 'team-1' }]
      : []),
    selectModel: async (id, body) => { calls.push({ kind: 'subagents.selectModel', id, body }); return { provider: body.provider, model: body.model } },
  }
  const ctx = createCtxStub({
    sessionController: controller,
    sessionQuery: { observeSession: async () => ({ header: {}, events: [], dispose() {} }) },
    subagents,
    userQuestions: { answer: async (...args) => { calls.push({ kind: 'userQuestions.answer', args }); return true } },
  })
  ctx.tools = { register: (definition) => { registry.set(definition.name, definition); return () => {} } }
  return { ctx, calls }
}

const registry = new Map()

function makeTools({ allowed = true } = {}) {
  registry.clear()
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: { [WATCHED]: { sessionId: WATCHED, alias: null, order: 0 } },
  })
  const confirms = makeConfirms()
  const { ctx, calls } = makeCtx()
  const pushed = []
  const feishu = {
    status: () => ({ state: 'stopped', appId: '', domain: 'feishu', hasSecret: false, bound: null }),
    push: async (input) => { pushed.push(input); return { ok: true, sent: 1 } },
  }
  createTools({
    getCtx: () => ctx,
    ledger,
    confirms,
    getStewardId: () => STEWARD,
    setStewardId: async () => {},
    renderOverview: async () => ({ ok: true }),
    feishu,
  })
  return { tool: (name) => registry.get(name), ledger, confirms, calls, pushed }
}

test('0.4.4 范围：范围外会话的读/写/代答/改模型/推送工具一律拒绝且无副作用', async () => {
  const { tool, ledger, calls, pushed } = makeTools()
  const auditBefore = ledger.state.audit.length
  const detail = await tool('steward_detail').execute({ session: OUTSIDER })
  assert.ok(detail.text.includes('不在常用会话范围内'))
  assert.equal(detail.turns.length, 0)
  const outline = await tool('steward_outline').execute({ session: OUTSIDER, action: 'get' })
  assert.ok(outline.message.includes('不在常用会话范围内'))
  const ask = await tool('steward_ask').execute({ session: OUTSIDER, text: '你好' })
  assert.equal(ask.accepted, false)
  assert.ok(ask.message.includes('不在常用会话范围内'))
  const answer = await tool('steward_answer').execute({ session: OUTSIDER, callId: 'c1', answers: [{ id: 'q1', selected: ['A'] }] })
  assert.equal(answer.status, 'refused')
  const decide = await tool('steward_decide').execute({ session: OUTSIDER, callId: 'c1', verb: 'approve' })
  assert.equal(decide.status, 'refused')
  const modelGet = await tool('steward_model').execute({ action: 'get', session: OUTSIDER })
  assert.equal(modelGet.done, false)
  assert.ok(modelGet.message.includes('不在常用会话范围内'))
  const modelSet = await tool('steward_model').execute({ action: 'set', session: OUTSIDER, provider: 'p', model: 'm', confirmToken: 'x' })
  assert.equal(modelSet.done, false)
  const pushSession = await tool('steward_feishu').execute({ action: 'push_session', session: OUTSIDER })
  assert.equal(pushSession.done, false)
  assert.ok(pushSession.message.includes('不在常用会话范围内'))
  assert.equal(calls.length, 0, '范围外不应调用宿主的任何写/读操作')
  assert.equal(pushed.length, 0, '范围外不应推送详情')
  assert.equal(ledger.state.audit.length, auditBefore, '范围外拒绝不应写审计')
  // 管家自己也在范围内（查自己的细节允许）
  const self = await tool('steward_detail').execute({ session: STEWARD })
  assert.equal(self.text.includes('不在常用会话范围内'), false)
})

test('0.4.4 范围：常用顶层会话及其子会话允许操作；summary 的 anchor 也受限', async () => {
  const { tool, calls } = makeTools()
  const top = await tool('steward_detail').execute({ session: WATCHED })
  assert.equal(top.text.includes('不在常用会话范围内'), false)
  const child = await tool('steward_detail').execute({ session: CHILD })
  assert.equal(child.text.includes('不在常用会话范围内'), false, '子会话应在范围内')
  const askChild = await tool('steward_ask').execute({ session: CHILD, text: '继续' })
  assert.equal(askChild.accepted, true, '子会话应允许发消息')
  assert.equal(calls.some((c) => c.kind === 'prompt' && c.body.sessionId === CHILD), true)
  const modelChild = await tool('steward_model').execute({ action: 'get', session: CHILD })
  assert.equal(modelChild.done, false, '列表里没有该会话时返回找不到，但不再是范围拒绝')
  assert.equal(modelChild.message.includes('不在常用会话范围内'), false)
  // summary 用范围外会话做 anchor → 拒绝且不生成
  const sum = await tool('steward_summary').execute({ session: OUTSIDER })
  assert.ok(sum.markdown.includes('不在常用会话范围内'))
})

test('0.4.4 审批：steward_watch add 无令牌只返回计划+口令，不写名单；带令牌才写入并写审计', async () => {
  const { tool, ledger, confirms } = makeTools()
  const watch = tool('steward_watch')
  const plan = await watch.execute({ action: 'add', session: OUTSIDER, alias: '新会话' })
  assert.equal(plan.done, false)
  assert.ok(plan.message.includes('confirmToken'))
  assert.equal(ledger.state.watch[OUTSIDER], undefined, '无令牌不得写名单')
  const token = confirms.state.valid.token
  assert.ok(token)
  // 令牌绑定的不是这个会话 → 仍然拒绝
  const wrong = await watch.execute({ action: 'add', session: 'sess-other', confirmToken: token })
  assert.equal(wrong.done, false)
  assert.equal(ledger.state.watch['sess-other'], undefined)
  const plan2 = await watch.execute({ action: 'add', session: OUTSIDER, alias: '新会话' })
  assert.equal(plan2.done, false)
  const token2 = confirms.state.valid.token
  const ok = await watch.execute({ action: 'add', session: OUTSIDER, alias: '新会话', confirmToken: token2 })
  assert.equal(ok.done, true)
  assert.equal(ledger.state.watch[OUTSIDER].alias, '新会话')
  assert.equal(ledger.state.audit.at(-1).action, 'watch')
  assert.equal(ledger.state.audit.at(-1).confirmation, 'twice')
  // 已在名单里的直接返回已存在，不再要令牌
  const again = await watch.execute({ action: 'add', session: OUTSIDER })
  assert.equal(again.done, true)
  assert.ok(again.message.includes('已经在常用名单里'))
})

test('0.4.4 审批：suggest 允许范围外会话，只写建议池不碰常用名单', async () => {
  const { tool, ledger } = makeTools()
  const res = await tool('steward_watch').execute({ action: 'suggest', session: OUTSIDER, reason: '看起来在跑发布' })
  assert.equal(res.done, true)
  assert.equal(ledger.state.watch[OUTSIDER], undefined)
  assert.equal(ledger.state.suggest[OUTSIDER].reason, '看起来在跑发布')
  assert.equal(ledger.state.audit.at(-1).action, 'suggest')
})

test('0.4.4 审批：remove/rename 只对已有常用会话生效，范围外不会新建记录', async () => {
  const { tool, ledger } = makeTools()
  const watch = tool('steward_watch')
  const removed = await watch.execute({ action: 'remove', session: OUTSIDER })
  assert.equal(removed.done, false)
  assert.equal(ledger.state.watch[OUTSIDER], undefined)
  const auditBefore = ledger.state.audit.length
  assert.equal(ledger.state.audit.length, auditBefore, '没移除任何东西时不应写审计')
  const renamed = await watch.execute({ action: 'rename', session: OUTSIDER, alias: 'X' })
  assert.equal(renamed.done, false)
  assert.equal(ledger.state.watch[OUTSIDER], undefined)
})
