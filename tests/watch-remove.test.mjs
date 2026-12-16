// 回归锁：移出常用的数据层不残留（PRD US-004 / FR-9）。
// 现状：watch.remove 已会 delete watch[id]，数据层预期直接绿；前端空洞需浏览器验收（T7）。
// 运行：node --test tests/

import test from 'node:test'
import assert from 'node:assert/strict'

import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

function makeOps(initial) {
  const ledger = createLedgerStub(initial)
  const ops = createOps({
    getCtx: () => createCtxStub({ sessionController: { list: async () => ({ items: [] }) } }),
    ledger,
    confirms: createConfirmsStub(),
    getStewardId: () => ledger.state.settings.stewardId,
  })
  return { ledger, ops }
}

const row = (id, order) => ({
  sessionId: id, alias: null, note: null, addedAt: '2026-01-01T00:00:00.000Z', addedBy: 'manual', order, pinned: false, suggestReason: null,
})

test('US-004/FR-9 watch.remove 后 snapshot.rows 不含被移除会话', async () => {
  const { ops } = makeOps({ watch: { 'sess-a': row('sess-a', 0), 'sess-b': row('sess-b', 1) }, settings: { stewardId: null } })
  const res = await ops.handle('watch.remove', { sessionId: 'sess-a' })
  assert.equal(res.ok, true)
  const ids = res.value.rows.map((r) => r.sessionId)
  assert.deepEqual(ids, ['sess-b'])
})

test('US-004/FR-9 移除不存在的会话是幂等的', async () => {
  const { ops } = makeOps({ watch: { 'sess-b': row('sess-b', 0) }, settings: { stewardId: null } })
  const res = await ops.handle('watch.remove', { sessionId: 'sess-not-there' })
  assert.equal(res.ok, true)
  assert.deepEqual(res.value.rows.map((r) => r.sessionId), ['sess-b'])
})

test('US-004/FR-9 移除后剩余行顺序稳定（不因空洞重排）', async () => {
  const { ops } = makeOps({
    watch: { 'sess-a': row('sess-a', 0), 'sess-b': row('sess-b', 1), 'sess-c': row('sess-c', 2) },
    settings: { stewardId: null },
  })
  const res = await ops.handle('watch.remove', { sessionId: 'sess-b' })
  assert.deepEqual(res.value.rows.map((r) => r.sessionId), ['sess-a', 'sess-c'])
})
