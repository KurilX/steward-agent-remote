// 0.3.14：总管家能给「常用会话下的子代理会话」切模型。
// 宿主契约：sessionController.selectModel 对 origin=subagent 的会话会拒绝
// （resolveAgent 抛 session/agent-busy，ownership 归 subagent 路由），必须走
// subagents.selectModel(childId, selection, { kind: 'user' }, signal)；普通会话仍走 selectModel。

import test from 'node:test'
import assert from 'node:assert/strict'

import { createOps } from '../dsh-steward/lib/route.js'
import { setSessionModel, readSessionOrigin } from '../dsh-steward/lib/observe.js'
import { createLedgerStub, createConfirmsStub } from './helpers.mjs'

const STEWARD = 'session-steward'
const CHILD = 'session-child'
const OTHER = 'session-other'

function makeCtx({ origin = 'subagent', subagentSelect } = {}) {
  const calls = { controller: [], subagents: [] }
  const controller = {
    async list(_request, signal) {
      signal?.throwIfAborted?.()
      return { items: [{ sessionId: CHILD, origin, projections: { values: { modelSelection: { next: { provider: 'p1', model: 'm1' } } } } }] }
    },
    async selectModel(request) {
      calls.controller.push(request)
      return { selected: { provider: request.provider, model: request.model } }
    },
  }
  const subagents = {
    async selectModel(childId, selection, authority, signal) {
      calls.subagents.push({ childId, selection, authority, hasSignal: Boolean(signal && typeof signal.throwIfAborted === 'function') })
      if (typeof subagentSelect === 'function') return await subagentSelect(childId, selection, authority, signal)
      return { provider: selection.provider, model: selection.model, reasoningEffort: selection.reasoningEffort }
    },
  }
  const ctx = {
    get(name) {
      if (name === 'sessionController') return controller
      if (name === 'subagents') return subagents
      if (name === 'agents') return undefined
      if (name === 'sessionQuery') return undefined
      return undefined
    },
  }
  return { ctx, calls }
}

test('0.3.14 子代理会话切模型走 subagents.selectModel，带 user 授权与 AbortSignal，不动 sessionController', async () => {
  const { ctx, calls } = makeCtx({ origin: 'subagent' })
  const result = await setSessionModel(ctx, CHILD, { provider: 'p2', model: 'm2' })
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'subagent')
  assert.equal(calls.subagents.length, 1, '子代理走 subagents.selectModel')
  assert.equal(calls.controller.length, 0, '不走 sessionController.selectModel（会 agent-busy）')
  assert.deepEqual(calls.subagents[0].selection, { provider: 'p2', model: 'm2' })
  assert.deepEqual(calls.subagents[0].authority, { kind: 'user' })
  assert.equal(calls.subagents[0].hasSignal, true, '必须带可用的 AbortSignal')
  assert.match(result.note, /不改全局默认/)
})

test('0.3.14 普通会话切模型仍走 sessionController.selectModel，提示会改全局默认', async () => {
  const { ctx, calls } = makeCtx({ origin: 'user' })
  const result = await setSessionModel(ctx, CHILD, { provider: 'p2', model: 'm2', reasoningEffort: 'high' })
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'session')
  assert.equal(calls.controller.length, 1)
  assert.equal(calls.subagents.length, 0)
  assert.deepEqual(calls.controller[0], { sessionId: CHILD, provider: 'p2', model: 'm2', reasoningEffort: 'high' })
  assert.match(result.note, /全局默认/)
})

test('0.3.14 readSessionOrigin：活会话头优先，其次 observeSession，最后 list', async () => {
  const ctx = {
    get(name) {
      if (name === 'agents') return { get: () => ({ session: { header: { origin: 'subagent' } } }) }
      return undefined
    },
  }
  assert.equal(await readSessionOrigin(ctx, CHILD), 'subagent')

  const ctx2 = {
    get(name) {
      if (name === 'sessionQuery') return { observeSession: async () => ({ header: { origin: 'subagent' }, dispose() {} }) }
      return undefined
    },
  }
  assert.equal(await readSessionOrigin(ctx2, CHILD), 'subagent')
})

test('0.3.14 model.set op：子代理会话走 subagents，且必须带确认口令（二次确认）', async () => {
  const { ctx, calls } = makeCtx({ origin: 'subagent' })
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: { [CHILD]: { sessionId: CHILD, order: 1, pinned: false } },
  })
  // 口令校验：没有口令时 issue 再 consume；这里给一张总是拒绝的确认桩，模拟口令不通过
  const denied = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub([]), getStewardId: () => STEWARD })
  const refused = await denied.handle('model.set', { sessionId: CHILD, provider: 'p2', model: 'm2' })
  assert.equal(refused.ok, false)
  assert.equal(refused.error.code, 'steward/confirm-required', '没有确认口令不能执行')
  assert.equal(calls.subagents.length, 0, '没确认就不改模型')

  const allowed = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(['model']), getStewardId: () => STEWARD })
  const done = await allowed.handle('model.set', { sessionId: CHILD, provider: 'p2', model: 'm2' })
  assert.equal(done.ok, true, JSON.stringify(done))
  assert.equal(done.value.kind, 'subagent')
  assert.equal(done.value.selected.provider, 'p2')
  assert.equal(calls.subagents.length, 1)
  const audit = ledger.snapshot().audit.filter((entry) => entry.action === 'model')
  assert.equal(audit.length, 1, '写审计')
  assert.equal(audit[0].after.kind, 'subagent')
  assert.equal(audit[0].target, CHILD)
})

test('0.3.14 model.set op：子代理切模型失败给出可读错误，不写审计', async () => {
  const { ctx } = makeCtx({
    origin: 'subagent',
    subagentSelect: async () => {
      const err = new Error('provider "p2" does not list model "m2"')
      err.code = 'subagent/model-unavailable'
      throw err
    },
  })
  const ledger = createLedgerStub({ settings: { stewardId: STEWARD }, watch: { [CHILD]: { sessionId: CHILD, order: 0, pinned: false } } })
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(['model']), getStewardId: () => STEWARD })
  const res = await ops.handle('model.set', { sessionId: CHILD, provider: 'p2', model: 'm2' })
  assert.equal(res.ok, false)
  assert.match(res.error.message, /切换失败/)
  assert.match(res.error.message, /model-unavailable/)
  assert.equal(ledger.snapshot().audit.length, 0, '失败不写模型审计')
})

test('0.3.14 宿主没有 subagents.selectModel 时明确提示，不改模型', async () => {
  const ctx = {
    get(name) {
      if (name === 'sessionController') return { list: async () => ({ items: [{ sessionId: CHILD, origin: 'subagent' }] }) }
      if (name === 'subagents') return undefined
      return undefined
    },
  }
  const result = await setSessionModel(ctx, CHILD, { provider: 'p2', model: 'm2' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'steward/subagent-unavailable')
  assert.match(result.message, /子代理/)
})

test('0.3.14 面板把子代理行的 origin 带出来，供设置页显示不同的模型提示', async () => {
  const { ctx } = makeCtx({ origin: 'subagent' })
  const ledger = createLedgerStub({ settings: { stewardId: STEWARD }, watch: { [CHILD]: { sessionId: CHILD, order: 0, pinned: false } } })
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(['model']), getStewardId: () => STEWARD })
  const snap = await ops.handle('snapshot', {})
  assert.equal(snap.ok, true)
  assert.equal(snap.value.rows[0].origin, 'subagent')
  assert.equal(OTHER === CHILD, false)
})
