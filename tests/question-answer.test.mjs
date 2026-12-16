// 红灯基准：提问卡片与代答契约（PRD US-011 / US-012 / FR-21..FR-24 / FR-27）。
// 现状（2026-12-16 提交前）：
//   - observe.js readDecisionProjections 不返回 state（open / continued 无法区分）→ 红
//   - route.js answer 不检查投影状态，open 也会打到宿主 answer → 红
//   - act.js 把 DELEGATED_CALLER / CALLER_NOT_LIVE 落进泛 failed → 红
//   - {answers} 提交体、true→answered、false→stale、REPLY_QUEUED→queued、BAD_ANSWER→bad-answer 已存在 → 绿（回归锁）
// 运行：node --test "tests/*.test.mjs"

import test from 'node:test'
import assert from 'node:assert/strict'

import { answerQuestion } from '../dsh-steward/lib/act.js'
import { readDecisionProjections } from '../dsh-steward/lib/observe.js'
import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

const QUESTIONS = [
  { id: 'q-open', header: '还在挂起', question: '模型还在跑，要不要等？', options: [{ label: '等' }] },
  { id: 'q-cont', header: '要不要重启', question: '选哪个？', multiSelect: false, options: [{ label: '允许' }, { label: '暂不允许' }] },
]

function makeOps({ active, answerImpl, origin = 'session' } = {}) {
  const ledger = createLedgerStub({ watch: {}, settings: { stewardId: null } })
  const calls = []
  const userQuestions = {
    answer: async (...args) => {
      calls.push(args)
      if (answerImpl) return answerImpl(args)
      return true
    },
  }
  const controller = {
    list: async () => ({ items: [] }),
    state: async () => null,
    projections: async () => ({ values: { userQuestions: { active: active ?? [], settled: [] } } }),
    resolveAgent: async () => ({ agent: { id: 'agent-1', session: { header: { origin } } } }),
  }
  const ops = createOps({
    getCtx: () => createCtxStub({ sessionController: controller, userQuestions }),
    ledger,
    confirms: createConfirmsStub(),
    getStewardId: () => null,
  })
  return { ledger, ops, calls }
}

function errorWith(code, message) {
  const err = new Error(message ?? code)
  err.code = code
  return err
}

// ── 1. 投影带 state ──────────────────────────────────────────────

test('US-011/FR-21 投影的提问带 state：open 与 continued 都能分辨', async () => {
  const ctx = createCtxStub({
    sessionController: {
      projections: async () => ({
        values: {
          userQuestions: {
            active: [
              { callId: 'c-open', state: 'open', questions: [QUESTIONS[0]] },
              { callId: 'c-cont', state: 'continued', questions: [QUESTIONS[1]] },
            ],
          },
        },
      }),
    },
  })
  const result = await readDecisionProjections(ctx, 'sess-1')
  assert.equal(result.questions.length, 2, '两条 active 提问都应被读出')
  const open = result.questions.find((q) => q.callId === 'c-open')
  const cont = result.questions.find((q) => q.callId === 'c-cont')
  assert.ok(open && cont)
  assert.equal(open.state, 'open', 'open 的提问必须带 state: "open"')
  assert.equal(cont.state, 'continued', 'continued 的提问必须带 state: "continued"')
  assert.equal(cont.questions[0].id, 'q-cont', '原有 questions 字段形状保持不变')
  assert.equal(cont.questions[0].multiSelect, false)
  assert.deepEqual(cont.questions[0].options.map((o) => o.label), ['允许', '暂不允许'])
})

// ── 2. 路由：open 不得提交 ───────────────────────────────────────

test('US-011/FR-21 open 状态的提问：answer op 返回 not-ready、不调用宿主 answer，仍写审计', async () => {
  const { ledger, ops, calls } = makeOps({
    active: [{ callId: 'c-open', state: 'open', questions: [QUESTIONS[0]] }],
  })
  const res = await ops.handle('answer', {
    sessionId: 'sess-1',
    callId: 'c-open',
    answers: [{ id: 'q-open', selected: ['等'] }],
  })
  assert.equal(res.ok, true, 'op 本身成功返回结构化结果')
  assert.equal(res.value?.status, 'not-ready', 'open 不可答应返回 status: not-ready')
  assert.equal(calls.length, 0, 'open 不能调用宿主 userQuestions.answer')
  const entry = ledger.state.audit.find((e) => e.action === 'answer')
  assert.ok(entry, '被拒绝的提交也要写 audit')
  assert.equal(entry.target, 'sess-1')
  assert.equal(entry.after?.callId, 'c-open')
  assert.equal(entry.after?.status, 'not-ready')
})

// ── 3. 提交体形状与成功态（回归锁） ─────────────────────────────

test('US-011/FR-22 answerQuestion 以 {answers:[…]} 传给宿主，true → answered', async () => {
  const calls = []
  const ctx = createCtxStub({
    userQuestions: {
      answer: async (...args) => {
        calls.push(args)
        return true
      },
    },
  })
  const answers = [{ id: 'q-cont', selected: ['允许'] }]
  const result = await answerQuestion(ctx, { agent: { id: 'agent-1' } }, 'c-cont', answers)
  assert.equal(result.status, 'answered')
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0]?.id, 'agent-1', '第一参是活 agent')
  assert.equal(calls[0][1], 'c-cont', '第二参是 callId')
  assert.deepEqual(calls[0][2], { answers: [{ id: 'q-cont', selected: ['允许'] }] }, '第三参必须是 {answers:[…]}')
})

test('US-011/FR-23 后到者 false → stale（另一端先答上）', async () => {
  const ctx = createCtxStub({ userQuestions: { answer: async () => false } })
  const result = await answerQuestion(ctx, { agent: { id: 'agent-1' } }, 'c-cont', [{ id: 'q-cont', selected: ['允许'] }])
  assert.equal(result.status, 'stale')
})

test('US-011/FR-27 REPLY_QUEUED → queued', async () => {
  const ctx = createCtxStub({
    userQuestions: {
      answer: async () => {
        throw errorWith('REPLY_QUEUED', 'already queued')
      },
    },
  })
  const result = await answerQuestion(ctx, { agent: { id: 'agent-1' } }, 'c-cont', [{ id: 'q-cont', selected: ['允许'] }])
  assert.equal(result.status, 'queued')
})

test('US-011/FR-27 BAD_ANSWER → bad-answer 且保留宿主说明', async () => {
  const ctx = createCtxStub({
    userQuestions: {
      answer: async () => {
        throw errorWith('BAD_ANSWER', 'q-cont missing')
      },
    },
  })
  const result = await answerQuestion(ctx, { agent: { id: 'agent-1' } }, 'c-cont', [{ id: 'q-cont', selected: ['允许'] }])
  assert.equal(result.status, 'bad-answer')
  assert.match(result.message, /q-cont missing|对不上/)
})

// ── 4. 新映射：DELEGATED_CALLER / CALLER_NOT_LIVE ───────────────

test('US-012/FR-26 DELEGATED_CALLER → delegated，文案说明子代理托管、不折叠成 failed', async () => {
  const ctx = createCtxStub({
    userQuestions: {
      answer: async () => {
        throw errorWith('DELEGATED_CALLER', 'human interaction is unavailable while the calling agent is owned by another live agent')
      },
    },
  })
  const result = await answerQuestion(ctx, { agent: { id: 'agent-child' } }, 'c-child', [{ id: 'q-cont', selected: ['允许'] }])
  assert.notEqual(result.status, 'failed', 'DELEGATED_CALLER 不能落进泛 failed')
  assert.equal(result.status, 'delegated')
  assert.match(result.message, /子代理|托管|父会话/, '要给出人话解释与替代路径')
  assert.equal(result.code, 'DELEGATED_CALLER', '结果保留宿主原始 code')
})

test('US-011/FR-27 CALLER_NOT_LIVE → caller-not-live，保留原始 code', async () => {
  const ctx = createCtxStub({
    userQuestions: {
      answer: async () => {
        throw errorWith('CALLER_NOT_LIVE', 'session is not live')
      },
    },
  })
  const result = await answerQuestion(ctx, { agent: { id: 'agent-1' } }, 'c-cont', [{ id: 'q-cont', selected: ['允许'] }])
  assert.equal(result.status, 'caller-not-live')
  assert.equal(result.code, 'CALLER_NOT_LIVE')
})

// ── 5. 路由透出子会话拒绝 ────────────────────────────────────────

test('US-012/FR-26 子对话被宿主管控：answer op 把 delegated 状态与原因透出，并写审计', async () => {
  const { ledger, ops } = makeOps({
    active: [{ callId: 'c-child', state: 'continued', questions: [QUESTIONS[1]] }],
    origin: 'subagent',
    answerImpl: () => {
      throw errorWith('DELEGATED_CALLER', 'human interaction is unavailable')
    },
  })
  const res = await ops.handle('answer', {
    sessionId: 'sess-child',
    callId: 'c-child',
    answers: [{ id: 'q-cont', selected: ['允许'] }],
  })
  assert.equal(res.ok, true)
  assert.equal(res.value?.status, 'delegated')
  assert.match(res.value?.message ?? '', /子代理|托管|父会话/)
  const entry = ledger.state.audit.find((e) => e.action === 'answer')
  assert.ok(entry, '失败也要写 audit')
  assert.equal(entry.after?.status, 'delegated')
})
