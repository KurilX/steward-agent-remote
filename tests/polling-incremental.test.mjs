// 红灯基准：增量轮询契约（PRD US-003 / US-009 / FR-7，OQ-2 拍板）。
// 拍板：实时首选 steward Remote stream；不可用时轮询兜底但必须增量——快照带 cursor，
// 带 since 调用返回 items（新增/变更）+ removed（显式移除）+ 新 cursor；未出现在 items 的旧条目必须保留。
// 现状：snapshot 每次整表返回 rows，无 cursor / since / items / removed → 红。
// 运行：node --test "tests/*.test.mjs"

import test from 'node:test'
import assert from 'node:assert/strict'

import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

function entry(id, order) {
  return { sessionId: id, alias: null, note: null, addedAt: '2026-01-01T00:00:00.000Z', addedBy: 'manual', order, pinned: false, suggestReason: null }
}

function makeOps(initial = {}) {
  const ledger = createLedgerStub({
    watch: { 'sess-old': entry('sess-old', 0) },
    settings: { stewardId: null },
    ...initial,
  })
  const ops = createOps({
    getCtx: () => createCtxStub({
      sessionController: {
        list: async () => ({ items: [] }),
        state: async () => null,
        projections: async () => ({ values: {} }),
      },
      sessionQuery: {
        observeSession: async () => ({ events: [], dispose: () => {} }),
        readTitleSnapshot: async () => null,
      },
    }),
    ledger,
    confirms: createConfirmsStub(),
    getStewardId: () => null,
  })
  return { ledger, ops }
}

test('US-003/FR-7 全量 snapshot 带 cursor（单调游标）', async () => {
  const { ops } = makeOps()
  const res = await ops.handle('snapshot', {})
  assert.equal(res.ok, true)
  assert.ok(res.value.cursor !== undefined && res.value.cursor !== null && res.value.cursor !== '', 'snapshot 必须带 cursor')
  assert.ok(Array.isArray(res.value.rows), '全量 snapshot 仍返回 rows')
})

test('US-003/FR-7 带 since 的 snapshot 是增量：只返回新增/变更 items，不重复未变的旧条目', async () => {
  const { ops } = makeOps()
  const first = await ops.handle('snapshot', {})
  const cursor = first.value.cursor
  await ops.handle('watch.add', { sessionId: 'sess-new', alias: null })
  const delta = await ops.handle('snapshot', { since: cursor })
  assert.equal(delta.ok, true)
  assert.ok(Array.isArray(delta.value.items), '增量响应必须有 items 数组')
  assert.ok(Array.isArray(delta.value.removed), '增量响应必须有 removed 数组')
  assert.ok(delta.value.items.some((row) => row.sessionId === 'sess-new'), '新增会话应在 items 中')
  assert.ok(!delta.value.items.some((row) => row.sessionId === 'sess-old'), '未变化的旧条目不重复下发')
  assert.equal(delta.value.removed.length, 0)
  assert.ok(delta.value.cursor !== undefined && delta.value.cursor !== cursor, '游标应前进（或至少可继续使用）')
})

test('US-003/FR-7 带 since 的 snapshot 只通过 removed 显式表达删除，客户端不会因旧条目缺席而丢它', async () => {
  const { ops } = makeOps({
    watch: {
      'sess-old': entry('sess-old', 0),
      'sess-keep': entry('sess-keep', 1),
    },
  })
  const first = await ops.handle('snapshot', {})
  await ops.handle('watch.remove', { sessionId: 'sess-old' })
  const delta = await ops.handle('snapshot', { since: first.value.cursor })
  assert.equal(delta.ok, true)
  assert.deepEqual(delta.value.removed, ['sess-old'], '被移除的会话必须出现在 removed')
  assert.ok(!delta.value.items.some((row) => row.sessionId === 'sess-old'))
  assert.ok(!delta.value.items.some((row) => row.sessionId === 'sess-keep'), '未变化的旧条目不重复下发')
})

test('US-003/FR-7 增量契约自洽：状态没变时 cursor 保持不变、变化后前进', async () => {
  const { ops } = makeOps()
  const first = await ops.handle('snapshot', {})
  const cursor1 = first.value.cursor
  const second = await ops.handle('snapshot', {})
  const cursor2 = second.value.cursor
  assert.notEqual(cursor2, cursor1, '快照内容/版本变化后游标应前进')
  const again = await ops.handle('snapshot', {})
  assert.equal(again.value.cursor, cursor2, '没有新变化时游标保持不变（幂等）')
})
