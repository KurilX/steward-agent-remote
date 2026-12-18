// 0.4.2 飞书扫码创建机器人：设备注册解析（begin / poll）、网关扫码流程、凭据不外泄、路由 op 与审计。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  accountsBase,
  parseFeishuQrBegin,
  parseFeishuQrPoll,
  createFeishuGateway,
  resetSdkCacheForTests,
} from '../dsh-steward/lib/feishu.js'
import { createLedgerStub } from './helpers.mjs'
import { createOps } from '../dsh-steward/lib/route.js'

const CRED = 'cli_0123456789abcdef'

// ───────────── 纯函数解析 ─────────────

test('0.4.2 扫码：parseFeishuQrBegin 解析 device_code 与 verification_uri_complete', () => {
  const begun = parseFeishuQrBegin({
    device_code: 'dev-1',
    verification_uri_complete: 'https://open.feishu.cn/page/launcher?user_code=ABCD',
    expire_in: 300,
    interval: 5,
  }, 1_000)
  assert.equal(begun.deviceCode, 'dev-1')
  assert.equal(begun.qrUrl, 'https://open.feishu.cn/page/launcher?user_code=ABCD')
  assert.equal(begun.expiresAt, 301_000)
  assert.equal(begun.pollIntervalMs, 5_000)
  // expires_in 也接受；缺省回退 300s / 5s
  assert.equal(parseFeishuQrBegin({ device_code: 'd', verification_uri_complete: 'u', expires_in: 120 }, 0).expiresAt, 120_000)
  assert.equal(parseFeishuQrBegin({ device_code: 'd', verification_uri_complete: 'u' }, 0).pollIntervalMs, 5_000)
  assert.throws(() => parseFeishuQrBegin({ error: 'invalid_request' }), /invalid_request/)
  assert.throws(() => parseFeishuQrBegin({ device_code: 'd' }), /二维码/)
})

test('0.4.2 扫码：parseFeishuQrPoll 区分等待 / 成功 / 拒绝 / 过期，且识别 Lark 品牌', () => {
  assert.deepEqual(parseFeishuQrPoll({ error: 'authorization_pending' }).status, 'waiting')
  const slow = parseFeishuQrPoll({ error: 'slow_down' })
  assert.equal(slow.status, 'waiting')
  assert.equal(slow.pollIntervalMs, 10_000)
  const denied = parseFeishuQrPoll({ error: 'access_denied' })
  assert.equal(denied.status, 'failed')
  assert.ok(denied.error.includes('拒绝'))
  const expired = parseFeishuQrPoll({ error: 'expired_token' })
  assert.equal(expired.status, 'expired')
  assert.ok(expired.error.includes('过期'))
  const success = parseFeishuQrPoll({
    client_id: CRED, client_secret: 'sec-1',
    user_info: { open_id: 'ou_owner', tenant_brand: 'lark' },
  })
  assert.equal(success.status, 'success')
  assert.equal(success.credentials.appId, CRED)
  assert.equal(success.credentials.ownerOpenId, 'ou_owner')
  // tenant_brand=lark 时把 base 从飞书切到 Lark
  assert.equal(success.baseUrl, accountsBase('lark'))
  assert.equal(accountsBase('feishu'), 'https://accounts.feishu.cn')
})

// ───────────── 网关流程（注入假 fetch 与假 SDK）─────────────

function makeFakeSdk() {
  const created = { sent: [], ws: [] }
  class Client {
    constructor(params) { this.params = params; this.im = { message: { create: async (payload) => { created.sent.push(payload); return { code: 0, data: { message_id: 'm-1', chat_id: 'oc_chat_new' } } } } } }
    async request() { return { bot: { open_id: 'ou_bot', app_name: '总管家机器人' } } }
  }
  class EventDispatcher { constructor() { this.handlers = {} } register(handlers) { this.handlers = { ...this.handlers, ...handlers }; return this } }
  class WSClient {
    constructor(params) { this.params = params; created.ws.push(this); this.state = 'idle' }
    async start() { this.state = 'connected' }
    close() { this.state = 'closed' }
    getConnectionStatus() { return { state: this.state } }
  }
  return { sdk: { Client, WSClient, EventDispatcher, LoggerLevel: { error: 1 } }, created }
}

function makeCredentials() {
  const records = new Map()
  return {
    records,
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, mutate) { const next = await mutate(records.get(key)); if (next !== undefined) records.set(key, next); return records.get(key) },
    async deleteRecord(key) { records.delete(key) },
  }
}

function makeRegistrationFetch(pollResponses) {
  const calls = []
  let index = 0
  const fetchFn = async (url, options) => {
    const form = new URLSearchParams(String(options?.body || ''))
    const action = form.get('action')
    calls.push({ url: String(url), action, deviceCode: form.get('device_code'), authMethod: form.get('auth_method') })
    if (action === 'init') return { ok: true, json: async () => ({ nonce: 'n', supported_auth_methods: ['client_secret'] }) }
    if (action === 'begin') {
      return {
        ok: true,
        json: async () => ({
          device_code: 'dev-1',
          verification_uri_complete: 'https://open.feishu.cn/page/launcher?user_code=TEST',
          expire_in: 300,
          interval: 5,
        }),
      }
    }
    if (action === 'poll') {
      const body = pollResponses[Math.min(index, pollResponses.length - 1)]
      index += 1
      return { ok: true, json: async () => body }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  return { fetchFn, calls }
}

function makeGateway(pollResponses = []) {
  resetSdkCacheForTests()
  const ledger = createLedgerStub()
  const credentials = makeCredentials()
  const fake = makeFakeSdk()
  const { fetchFn, calls } = makeRegistrationFetch(pollResponses)
  const gateway = createFeishuGateway({
    getCtx: () => ({ get: (name) => (name === 'credentials' ? credentials : undefined) }),
    ledger,
    logger: { warn: () => {} },
    handle: async () => ({ ok: true, value: {} }),
    loadSdk: () => fake.sdk,
    fetch: fetchFn,
    qrAutoPoll: false,
  })
  return { gateway, ledger, credentials, fake, calls }
}

test('0.4.2 扫码：开始扫码返回二维码与等待状态，成功后保存凭据、连接并绑定扫码者', async () => {
  const { gateway, ledger, credentials, fake, calls } = makeGateway([
    { error: 'authorization_pending' },
    { client_id: CRED, client_secret: 'sec-qr-1', user_info: { open_id: 'ou_owner' } },
  ])
  const started = await gateway.startQr({ domain: 'feishu' })
  assert.equal(started.ok, true)
  assert.equal(started.qr.status, 'waiting')
  assert.equal(started.qr.qrUrl, 'https://open.feishu.cn/page/launcher?user_code=TEST')
  assert.ok(typeof started.qr.svg === 'string' && started.qr.svg.includes('<svg'), '应本地渲染 SVG 二维码')
  // init → begin 两次调用，带 client_secret 与 open_id
  assert.deepEqual(calls.map((c) => c.action).slice(0, 2), ['init', 'begin'])
  assert.equal(calls[0].url, 'https://accounts.feishu.cn/oauth/v1/app/registration')
  assert.equal(calls[1].authMethod, 'client_secret')
  // 第一次 poll：等待
  await gateway._internal.pollQrOnce()
  assert.equal(gateway.status().qr.status, 'waiting')
  assert.equal(ledger.snapshot().settings.feishu?.appId ?? '', '', '等待期间不保存配置')
  // 第二次 poll：成功
  await gateway._internal.pollQrOnce()
  const st = gateway.status()
  assert.equal(st.state, 'connected')
  assert.equal(st.qr.status, 'success')
  assert.equal(st.appId, CRED)
  assert.equal(st.bound.openId, 'ou_owner')
  assert.equal(st.bound.chatId, 'oc_chat_new', '欢迎消息回填私聊 chat_id')
  assert.equal(fake.created.ws.length, 1)
  // 凭据进了 credentials，不进台账 / 状态 / 扫码状态
  assert.equal((await credentials.readRecord('steward/feishu')).payload.appSecret, 'sec-qr-1')
  assert.ok(!JSON.stringify(ledger.snapshot()).includes('sec-qr-1'), '台账里不能出现 Secret')
  assert.ok(!JSON.stringify(st).includes('sec-qr-1'), '状态里不能出现 Secret')
  assert.ok(!JSON.stringify(st.qr).includes('dev-1'), '状态里不能出现 device_code')
  // 扫码创建写审计
  assert.ok(ledger.snapshot().audit.some((item) => item.action === 'feishu-qr-create'))
})

test('0.4.2 扫码：同一时间只保留一个会话，取消后旧轮询失效', async () => {
  const { gateway, calls } = makeGateway([{ error: 'authorization_pending' }])
  await gateway.startQr({})
  const first = gateway.status().qr
  assert.equal(first.status, 'waiting')
  // 再次开始会顶掉旧会话
  const second = await gateway.startQr({})
  assert.equal(second.ok, true)
  const starts = calls.filter((c) => c.action === 'begin')
  assert.equal(starts.length, 2)
  // 取消
  const cancelled = gateway.cancelQr()
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.qr.status, 'cancelled')
  assert.equal(cancelled.qr.svg, '')
  assert.equal(cancelled.qr.qrUrl, '')
  // 取消后轮询不做事
  const after = await gateway._internal.pollQrOnce()
  assert.equal(after.status, 'cancelled')
  const polls = calls.filter((c) => c.action === 'poll')
  assert.equal(polls.length, 0, '取消后不应再轮询')
})

test('0.4.2 扫码：用户拒绝 / 二维码过期给出可读错误，过期后不保存任何配置', async () => {
  const denied = makeGateway([{ error: 'access_denied' }])
  const begun = await denied.gateway.startQr({})
  assert.equal(begun.ok, true)
  await denied.gateway._internal.pollQrOnce()
  assert.equal(denied.gateway.status().qr.status, 'failed')
  assert.ok(denied.gateway.status().qr.error.includes('拒绝'))
  assert.equal(denied.ledger.snapshot().settings.feishu?.appId ?? '', '')
  assert.equal(denied.fake.created.ws.length, 0)

  const expired = makeGateway([{ error: 'expired_token' }])
  await expired.gateway.startQr({})
  await expired.gateway._internal.pollQrOnce()
  assert.equal(expired.gateway.status().qr.status, 'expired')
  assert.ok(expired.gateway.status().qr.error.includes('过期'))
  assert.equal(expired.gateway.status().qr.svg, '', '过期后不再展示二维码')
})

test('0.4.2 扫码：开始阶段网络失败给出可读错误，不崩插件', async () => {
  resetSdkCacheForTests()
  const ledger = createLedgerStub()
  const gateway = createFeishuGateway({
    getCtx: () => ({ get: () => undefined }),
    ledger,
    logger: { warn: () => {} },
    handle: async () => ({ ok: true, value: {} }),
    loadSdk: () => makeFakeSdk().sdk,
    fetch: async () => { throw new Error('network down') },
    qrAutoPoll: false,
  })
  const res = await gateway.startQr({})
  assert.equal(res.ok, false)
  assert.equal(res.code, 'steward/feishu-qr-failed')
  assert.equal(gateway.status().qr.status, 'failed')
  assert.ok(gateway.status().qr.error.includes('network down'))
  assert.equal(gateway.status().state, 'unconfigured')
})

test('0.4.2 扫码：同一应用已绑定别的用户时不覆盖；换应用（新 App ID）时改绑扫码者', async () => {
  const { gateway, ledger, credentials } = makeGateway([
    { client_id: CRED, client_secret: 'sec-2', user_info: { open_id: 'ou_new' } },
  ])
  await ledger.mutate((state) => {
    state.settings.feishu = { ...(state.settings.feishu || {}) }
    state.settings.feishu.appId = CRED
    state.settings.feishu.boundOpenId = 'ou_other'
    state.settings.feishu.boundChatId = 'oc_old'
  })
  await credentials.modifyRecord('steward/feishu', async () => ({ kind: 'grant', payload: { appSecret: 'old' } }))
  await gateway.startQr({})
  const result = await gateway._internal.pollQrOnce()
  assert.equal(result.status, 'success')
  assert.equal(result.bound, false, '同一应用已绑定他人时不应改绑')
  const cfg = ledger.snapshot().settings.feishu
  assert.equal(cfg.boundOpenId, 'ou_other')
  assert.equal(cfg.boundChatId, 'oc_old')
  // 换一个 App ID 扫码 → 扫码者成为新主人，旧 chat 清空（属于旧应用）
  const next = makeGateway([{ client_id: 'cli_aaaaaaaaaaaaaaaa', client_secret: 'sec-3', user_info: { open_id: 'ou_new' } }])
  await next.ledger.mutate((state) => {
    state.settings.feishu = { ...(state.settings.feishu || {}) }
    state.settings.feishu.appId = CRED
    state.settings.feishu.boundOpenId = 'ou_other'
    state.settings.feishu.boundChatId = 'oc_old'
  })
  await next.gateway.startQr({})
  const switched = await next.gateway._internal.pollQrOnce()
  assert.equal(switched.bound, true)
  assert.equal(next.ledger.snapshot().settings.feishu.boundOpenId, 'ou_new')
  assert.equal(next.ledger.snapshot().settings.feishu.appId, 'cli_aaaaaaaaaaaaaaaa')
  // 欢迎消息按 open_id 发送
  assert.ok(next.fake.created.sent.some((item) => item.params.receive_id_type === 'open_id'))
})

// ───────────── 路由 op ─────────────

test('0.4.2 扫码：route 的 feishu.qr.start / cancel 转发到网关并写审计，快照带 qr 状态', async () => {
  const calls = []
  const state = {
    state: 'unconfigured', appId: '', domain: 'feishu', enabled: false, sdkAvailable: true,
    hasSecret: false, bot: null, bound: null, bindCode: null, lastError: null,
    qr: { status: 'waiting', domain: 'feishu', qrUrl: 'https://open.feishu.cn/page/launcher?user_code=X', svg: '<svg></svg>', expiresAt: null, error: null, startedAt: null },
  }
  const feishuStub = {
    status: () => state,
    startQr: async (input) => { calls.push({ op: 'startQr', input }); return { ok: true, qr: state.qr } },
    cancelQr: () => { calls.push({ op: 'cancelQr' }); state.qr = { ...state.qr, status: 'cancelled' }; return { ok: true, qr: state.qr } },
  }
  const ledger = createLedgerStub({ settings: { stewardId: 's-1' } })
  const ops = createOps({
    getCtx: () => ({ get: () => undefined }),
    ledger,
    confirms: { issue: () => 't', consume: () => ({ ok: true }), size: () => 0 },
    getStewardId: () => 's-1',
    feishu: feishuStub,
  })
  const started = await ops.handle('feishu.qr.start', { domain: 'lark' })
  assert.equal(started.ok, true)
  assert.equal(calls[0].input.domain, 'lark')
  assert.equal(started.value.snapshot.feishu.qr.status, 'waiting')
  const audit = JSON.stringify(ledger.snapshot().audit)
  assert.ok(audit.includes('feishu-qr-start'))
  const cancelled = await ops.handle('feishu.qr.cancel', {})
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.value.snapshot.feishu.qr.status, 'cancelled')
  assert.ok(JSON.stringify(ledger.snapshot().audit).includes('feishu-qr-cancel'))
  // 失败时返回错误码
  const bad = createOps({
    getCtx: () => ({ get: () => undefined }),
    ledger,
    confirms: { issue: () => 't', consume: () => ({ ok: true }), size: () => 0 },
    getStewardId: () => 's-1',
    feishu: { status: () => state, startQr: async () => ({ ok: false, code: 'steward/feishu-qr-failed', message: '无法开始飞书扫码：x' }) },
  })
  const failed = await bad.handle('feishu.qr.start', {})
  assert.equal(failed.ok, false)
  assert.equal(failed.error.code, 'steward/feishu-qr-failed')
  // 网关不支持扫码时给出明确错误
  const unsupported = createOps({
    getCtx: () => ({ get: () => undefined }),
    ledger,
    confirms: { issue: () => 't', consume: () => ({ ok: true }), size: () => 0 },
    getStewardId: () => 's-1',
    feishu: { status: () => state },
  })
  const res = await unsupported.handle('feishu.qr.start', {})
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'steward/feishu-qr-unavailable')
})
