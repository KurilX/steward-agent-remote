// 红灯基准：分享失败必须可诊断（PRD US-001 / FR-1 / FR-2 / FR-3 / FR-19）。
// 现状：createStewardShare 只返回 steward/no-liveshare 且无 details.stage；
// route.js 把一切折叠成 steward/failed；snapshot 静默把 shares 吞成 []。
// 运行：node --test tests/

import test from 'node:test'
import assert from 'node:assert/strict'

import { createStewardShare } from '../dsh-steward/lib/share.js'
import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

test('US-001/FR-1 服务不存在时：错误可诊断（code + details.stage=no-service），不再只说「没装」', async () => {
  const ledger = createLedgerStub()
  const result = await createStewardShare({ service: undefined, ledger, stewardId: 'sess-1', mode: 'view', ttlMinutes: 60 })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'steward/liveshare-unavailable')
  assert.equal(result.error.details?.stage, 'no-service')
  assert.match(result.error.message, /未安装|未启用/, '文案应同时提示未安装或未启用，而不是断言没装')
})

test('US-001/FR-1 服务抛错时：错误码 liveshare-failed，保留底层文本与阶段', async () => {
  const ledger = createLedgerStub()
  const service = {
    testRelay: async () => ({ ok: true }),
    create: async () => {
      throw new Error('boom-from-liveshare')
    },
  }
  const result = await createStewardShare({ service, ledger, stewardId: 'sess-1', mode: 'view', ttlMinutes: 60 })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'steward/liveshare-failed')
  assert.equal(result.error.details?.stage, 'create')
  assert.match(result.error.message, /boom-from-liveshare/)
})

test('US-001/FR-1 relay 不通时：保留 relay-down 码并带阶段 test-relay', async () => {
  const ledger = createLedgerStub()
  const service = {
    testRelay: async () => ({ ok: false, error: 'dns-fail' }),
  }
  const result = await createStewardShare({ service, ledger, stewardId: 'sess-1', mode: 'view', ttlMinutes: 60 })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'steward/relay-down')
  assert.equal(result.error.details?.stage, 'test-relay')
  assert.match(result.error.message, /dns-fail/)
})

test('US-001/FR-1 share.create op 无服务时：返回 liveshare-unavailable + stage，而不是 steward/failed', async () => {
  const ledger = createLedgerStub()
  const ops = createOps({
    getCtx: () => createCtxStub({}),
    ledger,
    confirms: createConfirmsStub(),
    getStewardId: () => 'sess-1',
  })
  const res = await ops.handle('share.create', { sessionMode: 'view', ttlMinutes: 60 })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'steward/liveshare-unavailable')
  assert.equal(res.error.details?.stage, 'no-service')
  assert.ok(
    ledger.state.audit.some((entry) => entry.action === 'share'),
    '失败路径也要留审计记录',
  )
})

test('US-001/FR-3 snapshot：分享列表读取失败要暴露 sharesError，不静默为空数组', async () => {
  const ledger = createLedgerStub()
  const service = {
    list: async () => {
      throw new Error('list-boom')
    },
  }
  const ops = createOps({
    getCtx: () => createCtxStub({ liveshareShares: service, sessionController: { list: async () => ({ items: [] }) } }),
    ledger,
    confirms: createConfirmsStub(),
    getStewardId: () => null,
  })
  const res = await ops.handle('snapshot', {})
  assert.equal(res.ok, true)
  assert.deepEqual(res.value.shares, [])
  assert.ok(res.value.sharesError, '读取失败时 sharesError 必须非空')
  assert.match(String(res.value.sharesError), /list-boom|失败|不可用/)
})
