// 回归锁（0.3.1）：宿主 sessionController 的 state / projections / list / prompt
// 都把 AbortSignal 当必填参数（方法体第一行是 signal.throwIfAborted()）。
// 插件调用时如果漏传，报错「Cannot read properties of undefined (reading 'throwIfAborted')」，
// 面板里表现为「发送失败：…（steward/failed）」。
// 另外：宿主没有 sessionController.modelCatalog()，模型目录的真实入口是 modelController.catalog()。
// 这个文件用「会检查 signal」的假宿主把这两个契约钉住。

import test from 'node:test'
import assert from 'node:assert/strict'

import { createOps } from '../dsh-steward/lib/route.js'
import { readModelCatalog, readState, readDecisionProjections, readQuestionState, readPressure, buildRows } from '../dsh-steward/lib/observe.js'
import { createLedgerStub, createConfirmsStub } from './helpers.mjs'

function assertSignal(signal) {
  assert.ok(signal && typeof signal.throwIfAborted === 'function', '宿主要求 AbortSignal 作为必填参数')
  signal.throwIfAborted()
}

function strictController() {
  const calls = []
  return {
    calls,
    async list(_request, signal) {
      calls.push('list')
      assertSignal(signal)
      return { items: [] }
    },
    async state(request, signal) {
      calls.push('state:' + request.sessionId)
      assertSignal(signal)
      return { active: true, running: false, queue: [], pendingInput: [] }
    },
    async projections(request, signal) {
      calls.push('projections:' + request.sessionId)
      assertSignal(signal)
      return { kind: 'sequenced', asOfSeq: 1, values: { userQuestions: { active: [{ callId: 'c1', state: 'continued', questions: [{ id: 'q1', question: '要发布吗？', options: [{ label: '好' }] }] }], settled: [] }, actionCards: { proposals: {} } } }
    },
    async prompt(request, signal) {
      calls.push('prompt:' + request.sessionId)
      assertSignal(signal)
      return { accepted: true }
    },
    modelCatalog() {
      // 宿主 sessionController 没有这个方法；留一个「会炸」的桩，证明插件不再调用它
      throw new Error('sessionController.modelCatalog is not a function')
    },
  }
}

function makeOps(controller) {
  const ledger = createLedgerStub({
    watch: { 'sess-1': { sessionId: 'sess-1', alias: null, note: null, addedAt: '2026-01-01T00:00:00.000Z', addedBy: 'manual', order: 0, pinned: false, suggestReason: null } },
    settings: { stewardId: null },
  })
  const ops = createOps({
    getCtx: () => ({
      get(name) {
        if (name === 'sessionController') return controller
        if (name === 'modelController') return { catalog: async () => ({ default: { provider: 'p', model: 'm' }, routableProviders: ['p'], groups: [{ id: 'p', name: 'P', models: [{ id: 'm', name: 'M' }] }], failures: [] }) }
        if (name === 'sessionQuery') return { observeSession: async () => ({ events: [], dispose() {} }), readTitleSnapshot: async () => null }
        return undefined
      },
    }),
    ledger,
    confirms: createConfirmsStub(),
    getStewardId: () => null,
  })
  return { ledger, ops }
}

test('0.3.1 宿主契约：state / projections / list 都带 AbortSignal（snapshot 不因 throwIfAborted 崩）', async () => {
  const controller = strictController()
  const { ops } = makeOps(controller)
  const res = await ops.handle('snapshot', {})
  assert.equal(res.ok, true, 'snapshot 应成功')
  assert.ok(res.value.rows.some((row) => row.sessionId === 'sess-1'))
  assert.ok(controller.calls.includes('list'))
  assert.ok(controller.calls.includes('state:sess-1'))
  assert.ok(controller.calls.includes('projections:sess-1'))
})

test('0.3.1 宿主契约：ask 给 prompt 传 AbortSignal，发送成功（不再报 throwIfAborted）', async () => {
  const controller = strictController()
  const { ops } = makeOps(controller)
  const res = await ops.handle('ask', { sessionId: 'sess-1', text: '在吗', mode: 'queue' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value, { accepted: true })
  assert.ok(controller.calls.includes('prompt:sess-1'))
})

test('0.3.1 宿主契约：readState / readDecisionProjections / readPressure / readQuestionState 传 AbortSignal 且读得出', async () => {
  const ctx = { get: (name) => (name === 'sessionController' ? strictController() : undefined) }
  const state = await readState(ctx, 'sess-1')
  assert.equal(state.running, false)
  const decisions = await readDecisionProjections(ctx, 'sess-1')
  assert.equal(decisions.questions.length, 1)
  assert.equal(decisions.questions[0].state, 'continued')
  assert.equal(await readQuestionState(ctx, 'sess-1', 'c1'), 'continued')
  const pressure = await readPressure(ctx, 'sess-1')
  // 假投影里没有 contextPressure → null（关键是不能因为 signal 崩）
  assert.equal(pressure, null)
})

test('0.3.1 宿主契约：model.catalog 走 modelController.catalog()，不调 sessionController.modelCatalog()', async () => {
  const controller = strictController()
  const { ops } = makeOps(controller)
  const res = await ops.handle('model.catalog', {})
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.groups.length, 1)
  assert.equal(res.value.groups[0].id, 'p')
  assert.equal(res.value.groups[0].models[0].id, 'm')
})

test('0.3.1 readModelCatalog 缺服务时给出可读错误', async () => {
  await assert.rejects(() => readModelCatalog({ get: () => undefined }), /modelController\.catalog/)
})

test('0.3.1 buildRows 在严格宿主下也能读标题与状态', async () => {
  const ctx = {
    get(name) {
      if (name === 'sessionController') return strictController()
      if (name === 'sessionQuery') return { observeSession: async () => ({ events: [], dispose() {} }), readTitleSnapshot: async () => ({ title: { title: '会话一' } }) }
      return undefined
    },
  }
  const rows = await buildRows(ctx, [{ sessionId: 'sess-1', alias: null, order: 0, pinned: false }])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].display, '会话一')
  assert.equal(rows[0].pendingQuestions, 1, '投影里的提问应计入待拍板')
  assert.equal(rows[0].status, 'needs-you')
})
