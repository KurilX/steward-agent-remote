import {summarySettled} from '../dsh-steward/lib/summary-work.js'
// 0.4.1：汇总持久化——工具/route 生成都落库，快照（全量+增量）稳定下发，刷新/重开面板仍显示上次汇总。
import test from 'node:test'
import assert from 'node:assert/strict'

import { createOps } from '../dsh-steward/lib/route.js'
import { createTools } from '../dsh-steward/lib/tools.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

const STEWARD = 'session-steward'
const CHILD = 'session-child'
const GOOD_JSON = JSON.stringify({
  rows: [
    { sessionId: STEWARD, situation: '正在汇总常用会话', decisions: '无', acceptance: '无' },
    { sessionId: CHILD, situation: '已更新 README', decisions: '要不要提交？', acceptance: '等确认发布' },
  ],
})

function makeCtx() {
  const ctx = createCtxStub({
    llm: {
      stream: (options) => (async function* gen() {
        yield { type: 'text-delta', text: GOOD_JSON }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })(options),
    },
    sessionController: {
      projections: async () => ({ values: { modelSelection: { next: { provider: 'deepseek', model: 'chat-model' } } } }),
      state: async () => null,
      list: async () => ({ items: [] }),
    },
    sessionQuery: {
      observeSession: async () => ({ events: [], dispose() {} }),
      readTitleSnapshot: async () => null,
    },
    modelController: { catalog: async () => ({ default: null, groups: [] }) },
  })
  // createTools 直接读 ctx.tools.register（宿主 Cordis 的注入服务）
  ctx.tools = {
    register: (definition) => {
      registry.set(definition.name, definition)
      return () => {}
    },
  }
  return ctx
}

const registry = new Map()

function makeLedger() {
  return createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: {
      [STEWARD]: { sessionId: STEWARD, alias: '管家总仓', order: 0, pinned: true },
      [CHILD]: { sessionId: CHILD, alias: '小Y', order: 1, pinned: false },
    },
  })
}

function makeTools(ledger, ctx) {
  registry.clear()
  createTools({
    getCtx: () => ctx,
    ledger,
    confirms: createConfirmsStub(),
    getStewardId: () => STEWARD,
    setStewardId: async () => {},
    renderOverview: async () => ({ ok: true }),
  })
  const tool = registry.get('steward_summary')
  assert.ok(tool, '应注册 steward_summary 工具')
  return tool
}

test('0.4.1 汇总：steward_summary 工具生成后落库，刷新面板仍能从快照读到', async () => {
  const ledger = makeLedger()
  const ctx = makeCtx()
  const tool = makeTools(ledger, ctx)
  const result = await tool.execute({})
  assert.equal(result.queued,true);await summarySettled(ledger)
  const stored = ledger.state.digest.summary
  assert.ok(stored, '工具生成后应写入 digest.summary')
  assert.equal(stored.generatedBy, 'manual')
  assert.equal(stored.rows.length, 1)
  assert.ok(stored.generatedAt, '应带生成时间')
  assert.equal(ledger.state.audit.at(-1).action, 'summary', '应写一条 summary 审计')
  assert.equal(ledger.state.audit.at(-1).after.by, 'tool')

  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(), getStewardId: () => STEWARD })
  const full = await ops.handle('snapshot', {})
  assert.equal(full.ok, true)
  assert.equal(full.value.summary.generatedAt, stored.generatedAt, '全量快照应带上次汇总')
  assert.equal(full.value.summary.rows.length, 1)
})

test('0.4.1 汇总：route summary op 落库并写审计，增量快照带上 summary', async () => {
  const ledger = makeLedger()
  const ctx = makeCtx()
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(), getStewardId: () => STEWARD })
  const first = await ops.handle('snapshot', {})
  assert.equal(first.ok, true)
  assert.equal(first.value.summary, null, '首次没有汇总')
  const cursor0 = first.value.cursor

  const res = await ops.handle('summary', {})
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(ledger.state.digest.summary.generatedBy, 'manual')
  assert.equal(ledger.state.audit.at(-1).action, 'summary', '手动生成汇总也应写审计')

  const delta = await ops.handle('snapshot', { since: cursor0 })
  assert.equal(delta.ok, true)
  assert.ok(delta.value.summary, '增量快照应带新汇总')
  assert.equal(delta.value.summary.generatedAt, ledger.state.digest.summary.generatedAt)

  // 再读一次（新游标）且没有变化：空增量，但已加载的快照仍有 summary
  const stable = await ops.handle('snapshot', { since: delta.value.cursor })
  assert.equal(stable.ok, true)
  assert.equal(stable.value.summary, undefined, '无变化时不重复下发')
})

test('0.4.1 汇总：steward_summary 与面板手动 summary 写同一处，互相可见', async () => {
  const ledger = makeLedger()
  const ctx = makeCtx()
  const tool = makeTools(ledger, ctx)
  await tool.execute({});await summarySettled(ledger)
  const fromTool = ledger.state.digest.summary.generatedAt
  const toolAuditCount = ledger.state.audit.filter((item) => item.action === 'summary').length
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(), getStewardId: () => STEWARD })
  const snap1 = await ops.handle('snapshot', {})
  assert.equal(snap1.value.summary.generatedAt, fromTool)
  const res = await ops.handle('summary', {})
  assert.equal(res.ok, true)
  assert.ok(ledger.state.digest.summary.generatedAt >= fromTool, '手动生成覆盖为最新')
  assert.equal(ledger.state.audit.filter((item) => item.action === 'summary').length, toolAuditCount + 1, '手动生成再写一条审计')
  const snap2 = await ops.handle('snapshot', {})
  assert.equal(snap2.value.summary.generatedAt, ledger.state.digest.summary.generatedAt)
})
