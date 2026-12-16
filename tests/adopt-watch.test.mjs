// 红灯基准：设为总管家自动加入常用并置顶（PRD US-005 / FR-10 / FR-11）。
// 现状：route.js adopt 只写 settings.stewardId，不写 watch。
// 运行：node --test tests/

import test from 'node:test'
import assert from 'node:assert/strict'

import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

function makeOps(initial = {}) {
  const ledger = createLedgerStub(initial)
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
    getStewardId: () => ledger.state.settings.stewardId,
  })
  return { ledger, ops }
}

test('US-005/FR-10 adopt 一个不在常用的会话：自动加入 watch 并置顶', async () => {
  const { ledger, ops } = makeOps({ watch: {}, settings: { stewardId: null } })
  const res = await ops.handle('adopt', { sessionId: 'sess-new' })
  assert.equal(res.ok, true)
  const entry = ledger.state.watch['sess-new']
  assert.ok(entry, 'adopt 后会话应在 watch 中')
  assert.equal(entry.pinned, true, 'adopt 后应置顶')
  assert.equal(entry.addedBy, 'adopt')
  assert.equal(ledger.state.settings.stewardId, 'sess-new')
})

test('US-005/FR-10 snapshot 第一行就是新总管家', async () => {
  const { ops } = makeOps({
    watch: {
      'sess-old': { sessionId: 'sess-old', alias: null, note: null, addedAt: '2026-01-01T00:00:00.000Z', addedBy: 'manual', order: 0, pinned: false, suggestReason: null },
    },
    settings: { stewardId: null },
  })
  await ops.handle('adopt', { sessionId: 'sess-new' })
  const snap = await ops.handle('snapshot', {})
  assert.equal(snap.ok, true)
  const first = snap.value.rows[0]
  assert.ok(first, 'snapshot 应有行')
  assert.equal(first.sessionId, 'sess-new', 'snapshot 第一行应是总管家')
  assert.equal(first.pinned, true)
})

test('US-005/FR-10 已在常用但未置顶：adopt 后置顶', async () => {
  const { ledger, ops } = makeOps({
    watch: {
      'sess-x': { sessionId: 'sess-x', alias: '小助手', note: null, addedAt: '2026-01-01T00:00:00.000Z', addedBy: 'manual', order: 3, pinned: false, suggestReason: null },
    },
    settings: { stewardId: null },
  })
  await ops.handle('adopt', { sessionId: 'sess-x' })
  assert.equal(ledger.state.watch['sess-x'].pinned, true)
  assert.equal(ledger.state.watch['sess-x'].alias, '小助手', '已有别名不被覆盖')
})

test('US-005/FR-10 常用名单已满：adopt 仍须成功（总管家必须可见）', async () => {
  const watch = {}
  for (let i = 0; i < 2; i++) {
    watch['sess-' + i] = { sessionId: 'sess-' + i, alias: null, note: null, addedAt: '2026-01-01T00:00:00.000Z', addedBy: 'manual', order: i, pinned: false, suggestReason: null }
  }
  const { ledger, ops } = makeOps({ watch, settings: { stewardId: null, maxWatch: 2 } })
  const res = await ops.handle('adopt', { sessionId: 'sess-new' })
  assert.equal(res.ok, true, 'maxWatch 上限不应阻止 adopt')
  assert.ok(ledger.state.watch['sess-new'], '总管家应在 watch 中')
  assert.equal(Object.keys(ledger.state.watch).length, 3, '不挤掉原有条目')
})
