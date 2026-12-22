// 0.4.0 飞书：面板 op 接入（route.js）+ 客户端界面（client.js）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub } from './helpers.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')

// ───────────── 后端 op ─────────────

function makeFeishuStub(overrides = {}) {
  const calls = []
  const state = {
    state: 'unconfigured',
    appId: '',
    domain: 'feishu',
    enabled: false,
    sdkAvailable: true,
    hasSecret: false,
    bot: null,
    bound: null,
    bindCode: null,
    lastError: null,
    connectedAt: null,
  }
  const stub = {
    calls,
    state,
    status: () => state,
    configure: async (input) => {
      calls.push({ op: 'configure', input })
      return { ok: true, status: state, restarted: true }
    },
    connect: async () => ({ ok: true, status: state }),
    disconnect: async () => ({ ok: true, status: state }),
    issueBindCode: async () => ({ ok: true, code: 'ABC12345', expiresAt: new Date(Date.now() + 600000).toISOString() }),
    unbind: async () => ({ ok: true, status: state }),
    reset: async () => ({ ok: true, status: state }),
    push: async (input) => {
      calls.push({ op: 'push', input })
      return { ok: true, sent: 2, fallback: false, to: 'oc_chat_1', cards: 2 }
    },
    ...overrides,
  }
  return stub
}

function makeOps(feishu) {
  const ledger = createLedgerStub({ settings: { stewardId: 's-1' } })
  const ctx = {
    get(name) {
      if (name === 'sessionController') return { list: async () => ({ items: [] }), projections: async () => ({ values: {} }) }
      if (name === 'subagents') return { listDescendants: async () => [] }
      return undefined
    },
  }
  const ops = createOps({
    getCtx: () => ctx,
    ledger,
    confirms: { issue: () => 't', consume: () => ({ ok: true }), size: () => 0 },
    getStewardId: () => ledger.snapshot().settings.stewardId,
    feishu,
  })
  return { ops, ledger }
}

test('0.4.0 后端：snapshot 带出 feishu 状态（只读状态，不含 Secret）', async () => {
  const feishu = makeFeishuStub()
  feishu.state.appId = 'cli_0123456789abcdef'
  feishu.state.bound = { openId: 'ou_owner', chatId: 'oc_chat_1', name: '主人' }
  const { ops } = makeOps(feishu)
  const { value } = await ops.handle('snapshot', {})
  assert.ok(value.feishu && typeof value.feishu === 'object')
  assert.equal(value.feishu.appId, 'cli_0123456789abcdef')
  assert.equal(value.feishu.bound.openId, 'ou_owner')
  assert.ok(!JSON.stringify(value.feishu).includes('secret'))
  // 增量快照里 feishu 变化也要带出去
  const first = await ops.handle('snapshot', {})
  feishu.state.state = 'connected'
  const second = await ops.handle('snapshot', { since: first.value.cursor })
  assert.ok(second.value.feishu !== undefined, 'feishu 变化应出现在增量里')
  assert.equal(second.value.feishu.state, 'connected')
})

test('0.4.0 后端：feishu.* op 转发到网关并记审计', async () => {
  const feishu = makeFeishuStub()
  const { ops, ledger } = makeOps(feishu)
  const configured = await ops.handle('feishu.configure', { appId: 'cli_0123456789abcdef', appSecret: 'sec', domain: 'feishu' })
  assert.equal(configured.ok, true)
  assert.equal(feishu.calls[0].op, 'configure')
  assert.equal(feishu.calls[0].input.appId, 'cli_0123456789abcdef')
  assert.equal(configured.value.snapshot.feishu.state, 'unconfigured')
  const auditText = JSON.stringify(ledger.snapshot().audit)
  assert.ok(auditText.includes('feishu-configure'))
  assert.ok(!auditText.includes('"sec"'), '审计里不能有 Secret 原文')
  // 其他 op
  const pushed = await ops.handle('feishu.push', { sessionId: 's-1' })
  assert.equal(pushed.ok, true)
  assert.equal(feishu.calls.find((c) => c.op === 'push').input.sessionId, 's-1')
  assert.equal((await ops.handle('feishu.status', {})).value.state, 'unconfigured')
  assert.equal((await ops.handle('feishu.bindCode', {})).value.code, 'ABC12345')
  assert.equal((await ops.handle('feishu.connect', {})).ok, true)
  assert.equal((await ops.handle('feishu.disconnect', {})).ok, true)
  assert.equal((await ops.handle('feishu.unbind', {})).ok, true)
  assert.equal((await ops.handle('feishu.reset', {})).ok, true)
})

test('0.4.0 后端：feishu.configure / push 失败时返回错误码与可读消息', async () => {
  const feishu = makeFeishuStub({
    configure: async () => ({ ok: false, code: 'steward/feishu-bad-app-id', message: 'App ID 格式不对' }),
    push: async () => ({ ok: false, code: 'steward/feishu-unbound', message: '还没有绑定飞书用户' }),
  })
  const { ops } = makeOps(feishu)
  const failed = await ops.handle('feishu.configure', { appId: 'bad' })
  assert.equal(failed.ok, false)
  assert.equal(failed.error.code, 'steward/feishu-bad-app-id')
  assert.equal(failed.error.message, 'App ID 格式不对')
  const pushFailed = await ops.handle('feishu.push', {})
  assert.equal(pushFailed.ok, false)
  assert.equal(pushFailed.error.code, 'steward/feishu-unbound')
})

test('0.4.0 后端：没有 feishu 网关时 feishu.* 返回 unavailable，不影响其他 op', async () => {
  const { ops } = makeOps(null)
  const res = await ops.handle('feishu.status', {})
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'steward/feishu-unavailable')
  const snap = await ops.handle('snapshot', {})
  assert.equal(snap.ok, true)
  assert.deepEqual(snap.value.feishu, { state: 'unavailable' })
})

// ───────────── 客户端界面 ─────────────

function texts(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) texts(child, out); return out }
  if (node.children) for (const child of node.children) texts(child, out)
  return out
}

function byClass(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const item of node) byClass(item, predicate, out); return out }
  if (node.props && predicate(String((node.props && node.props.className) || ''))) out.push(node)
  if (node.children) for (const child of node.children) byClass(child, predicate, out)
  return out
}

function byType(node, type, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const item of node) byType(item, type, out); return out }
  if (node.type === type) out.push(node)
  if (node.children) for (const child of node.children) byType(child, type, out)
  return out
}

function loadClient() {
  const source = fs.readFileSync(CLIENT, 'utf8')
  let mod = null
  const previousWindow = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(m) { mod = m } } }
  try { (0, eval)(source) } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  const store = []
  let index = 0
  const setters = {}
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (initial) => {
      const at = index++
      if (!(at in store)) store[at] = typeof initial === 'function' ? initial() : initial
      const set = (next) => { store[at] = typeof next === 'function' ? next(store[at]) : next }
      setters[at] = set
      return [store[at], set]
    },
    useRef: (initial) => {
      const at = index++
      if (!(at in store)) store[at] = { current: initial }
      return store[at]
    },
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
  let dict = {}
  const ctx = {
    effect: (fn) => { try { fn() } catch { /* ignore */ } },
    locale: { register: (_ns, value) => { dict = value && (value.zh || value); return () => {} }, bind: () => (key) => (dict && dict[key]) || key },
    slots: { inject: () => {}, register: () => () => {} },
    uiWorkspace: { openSession: () => {} },
    get: () => undefined,
  }
  const plugin = mod.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require: ' + name) })
  plugin.apply(ctx)
  const internals = globalThis.__stewardInternals
  return {
    render: () => { index = 0; return internals.PanelApp() },
    set: (at, value) => setters[at](value),
    internals,
    store,
  }
}

const SNAPSHOT = {
  rows: [
    { sessionId: 'session-steward', display: '总管家', status: 'working', pinned: true },
    { sessionId: 'session-child', display: '小程序', status: 'needs-you' },
  ],
  stewardId: 'session-steward',
  settings: { stewardAvatar: '' },
  stewardOutline: '目标：上线',
  suggestions: [],
  suggestPool: [],
  shares: [],
  sharesError: null,
  shareCapability: { available: true },
  cursor: 'c-1',
  feishu: {
    state: 'unconfigured', appId: '', domain: 'feishu', enabled: false, sdkAvailable: true,
    hasSecret: false, bot: null, bound: null, bindCode: null, lastError: null,
  },
}

function openTab(app, snapshot, tab) {
  app.render()
  app.set(0, snapshot)
  app.set(5, 'session-steward')
  app.set(34, tab)
  return app.render()
}

test('0.4.0 客户端：更多页显示飞书区块（状态、App ID/Secret 输入、绑定与推送按钮）', () => {
  const app = loadClient()
  const tree = openTab(app, SNAPSHOT, 'more')
  const all = texts(tree)
  assert.ok(all.includes('飞书机器人'), '更多页应有飞书机器人标题')
  assert.ok(all.includes('App ID'), '应有 App ID 输入')
  assert.ok(all.includes('App Secret'), '应有 App Secret 输入')
  assert.ok(all.some((line) => line.includes('未配置')), '未配置状态')
  assert.ok(all.some((line) => line.includes('还没有绑定飞书用户')), '未绑定状态')
  assert.ok(all.includes('保存并连接'), '应有保存并连接按钮')
  assert.ok(all.includes('生成绑定码'), '应有生成绑定码按钮')
  assert.ok(all.includes('推送当前面板到飞书'), '应有推送当前面板按钮')
  // Secret 输入必须是 password 且不回显
  const inputs = byType(tree, 'input')
  const secret = inputs.find((node) => node.props && node.props['aria-label'] === 'App Secret')
  assert.ok(secret)
  assert.equal(secret.props.type, 'password')
  assert.equal(secret.props.value, '', 'Secret 输入框必须为空，不回显')
  assert.equal(secret.props.autoComplete, 'off')
  // 未连接/未绑定时推送按钮禁用
  const pushBtn = byType(tree, 'button').find((node) => texts(node).join('') === '推送当前面板到飞书')
  assert.ok(pushBtn)
  assert.equal(pushBtn.props.disabled, true)
})

test('0.4.0 客户端：已连接且已绑定显示绑定用户、绑定码与可用推送按钮', () => {
  const app = loadClient()
  const snapshot = {
    ...SNAPSHOT,
    feishu: {
      state: 'connected', appId: 'cli_0123456789abcdef', domain: 'feishu', enabled: true, sdkAvailable: true,
      hasSecret: true, bot: { openId: 'ou_bot', name: '总管家机器人' },
      bound: { openId: 'ou_owner', chatId: 'oc_chat_1', name: '', at: '2026-12-17T00:00:00.000Z' },
      bindCode: { code: 'ABC12345', expiresAt: '2026-12-17T00:10:00.000Z' },
      lastError: null,
    },
  }
  const tree = openTab(app, snapshot, 'more')
  const all = texts(tree)
  assert.ok(all.some((line) => line.includes('已连接')))
  assert.ok(all.some((line) => line.includes('已绑定飞书用户')))
  assert.ok(all.includes('ou_owner'))
  assert.ok(all.includes('ABC12345'), '应显示当前绑定码')
  assert.ok(all.some((line) => line.includes('绑定 ABC12345')), '应提示在飞书里发「绑定 <码>」')
  const pushBtn = byType(tree, 'button').find((node) => texts(node).join('') === '推送当前面板到飞书')
  assert.ok(pushBtn)
  assert.equal(pushBtn.props.disabled, false, '已连接已绑定时推送按钮可用')
  // 未回显 Secret
  const secret = byType(tree, 'input').find((node) => node.props && node.props['aria-label'] === 'App Secret')
  assert.equal(secret.props.value, '')
})

test('0.4.0 客户端：分享弹层新增「分享方式」——手机链接 / 飞书机器人，飞书未就绪时仍可进入', () => {
  const app = loadClient()
  const tree = openTab(app, SNAPSHOT, 'summary')
  // 打开分享弹层：摘要页的「生成手机分享链接」按钮
  const openBtn = byType(tree, 'button').find((node) => texts(node).join('') === '生成分享链接')
  assert.ok(openBtn, '摘要页应有分享按钮')
  openBtn.props.onClick()
  const dialog = app.render()
  const all = texts(dialog)
  assert.ok(all.includes('分享方式'), '弹层应有分享方式')
  assert.ok(all.includes('生成手机分享链接（Liveshare）'))
  assert.ok(all.includes('推送到飞书机器人'))
  // 切到飞书通道：默认未配置 → 提示先去更多页
  const feishuRadio = byType(dialog, 'input').find((node) => node.props && node.props.name === 'stw-share-channel' && node.props.checked === false)
  // 第二次点击是飞书 radio
  const radios = byType(dialog, 'input').filter((node) => node.props && node.props.name === 'stw-share-channel')
  assert.equal(radios.length, 2)
  radios[1].props.onChange()
  const feishuTree = app.render()
  const feishuTexts = texts(feishuTree)
  assert.ok(feishuTexts.some((line) => line.includes('先在「更多」页')), '飞书未就绪时提示去更多页配置')
  const pushBtn = byType(feishuTree, 'button').find((node) => texts(node).join('') === '推送当前面板到飞书')
  assert.ok(pushBtn && pushBtn.props.disabled === true, '未就绪时推送按钮禁用')
  // 点「更多」跳转
  const moreBtn = byType(feishuTree, 'button').find((node) => texts(node).join('') === '更多')
  assert.ok(moreBtn)
  moreBtn.props.onClick()
  assert.equal(app.store[34], 'more', '点「更多」应切到更多标签页')
})

test('0.4.0 客户端：分享弹层的飞书通道就绪时可直接点推送', () => {
  const app = loadClient()
  const snapshot = {
    ...SNAPSHOT,
    feishu: {
      state: 'connected', appId: 'cli_0123456789abcdef', domain: 'feishu', enabled: true, sdkAvailable: true,
      hasSecret: true, bot: { openId: 'ou_bot', name: '总管家机器人' },
      bound: { openId: 'ou_owner', chatId: 'oc_chat_1' },
      bindCode: null, lastError: null,
    },
  }
  const tree = openTab(app, snapshot, 'summary')
  const openBtn = byType(tree, 'button').find((node) => texts(node).join('') === '生成分享链接')
  openBtn.props.onClick()
  let dialog = app.render()
  const radios = byType(dialog, 'input').filter((node) => node.props && node.props.name === 'stw-share-channel')
  radios[1].props.onChange()
  dialog = app.render()
  const pushBtn = byType(dialog, 'button').find((node) => texts(node).join('') === '推送当前面板到飞书')
  assert.ok(pushBtn)
  assert.equal(pushBtn.props.disabled, false, '已连接已绑定时可直接推送')
  const all = texts(dialog)
  assert.ok(all.some((line) => line.includes('完整推到飞书')))
})

test('0.4.0 客户端：清空飞书配置需二次确认', () => {
  const app = loadClient()
  const snapshot = {
    ...SNAPSHOT,
    feishu: {
      state: 'connected', appId: 'cli_0123456789abcdef', domain: 'feishu', enabled: true, sdkAvailable: true,
      hasSecret: true, bot: { openId: 'ou_bot', name: '总管家机器人' },
      bound: { openId: 'ou_owner', chatId: 'oc_chat_1' }, bindCode: null, lastError: null,
    },
  }
  const tree = openTab(app, snapshot, 'more')
  const resetBtn = byType(tree, 'button').find((node) => texts(node).join('') === '清空飞书配置')
  assert.ok(resetBtn)
  resetBtn.props.onClick()
  const dialog = app.render()
  assert.ok(texts(dialog).some((line) => line.includes('会断开连接并删除 App Secret 与绑定关系')))
  assert.ok(texts(dialog).includes('清空飞书配置'))
})

test('0.4.2 客户端：更多页扫码区块——等待时展示二维码与取消，成功后展示成功提示并可重扫', () => {
  const app = loadClient()
  const svg = '<svg viewBox="0 0 10 10"><rect width="10" height="10"></rect></svg>'
  const snapshot = {
    ...SNAPSHOT,
    feishu: {
      state: 'unconfigured', appId: '', domain: 'feishu', enabled: true, sdkAvailable: true,
      hasSecret: false, bot: null, bound: null, bindCode: null, lastError: null,
      qr: {
        status: 'waiting', domain: 'feishu',
        qrUrl: 'https://open.feishu.cn/page/launcher?user_code=TEST',
        svg, expiresAt: '2026-12-18T10:05:00.000Z', error: null, startedAt: '2026-12-18T10:00:00.000Z',
      },
    },
  }
  const tree = openTab(app, snapshot, 'more')
  const all = texts(tree)
  assert.ok(all.includes('用飞书扫码创建并绑定机器人'), '扫码区块标题')
  assert.ok(all.some((line) => line.includes('等待扫码')), '等待状态')
  assert.ok(all.some((line) => line.includes('在飞书里打开')), '提供验证链接')
  const qr = byClass(tree, (cls) => cls.includes('stw-qr'))
  assert.equal(qr.length, 1, '应渲染二维码容器')
  assert.equal(qr[0].props['aria-label'], '请使用飞书扫描二维码，将自动创建机器人', '扫码提示语')
  assert.ok(qr[0].props.dangerouslySetInnerHTML.__html.includes('<svg'), '二维码用服务端生成的 SVG')
  const cancel = byType(tree, 'button').find((node) => texts(node).join('') === '取消扫码')
  assert.ok(cancel, '等待时可取消')
  const start = byType(tree, 'button').find((node) => texts(node).join('') === '生成扫码二维码')
  assert.equal(start, undefined, '等待中不再显示「生成扫码二维码」')
  // 手动输入折叠在 details 里（降级入口保留）
  const details = byType(tree, 'details').filter(node=>texts(node).join('').includes('手动填写 App ID'))
  assert.equal(details.length, 1, '手动输入放在折叠块里')
  assert.ok(texts(details[0]).some((line) => line.includes('手动填写 App ID / App Secret')))
  // 过期状态：给出重新生成与链接不出现
  app.set(0, {
    ...snapshot,
    feishu: { ...snapshot.feishu, qr: { ...snapshot.feishu.qr, status: 'expired', error: '二维码已过期，请重新生成' } },
  })
  const expired = app.render()
  const expiredTexts = texts(expired)
  assert.ok(expiredTexts.some((line) => line.includes('二维码已过期')))
  assert.ok(byType(expired, 'button').some((node) => texts(node).join('') === '重新生成二维码'))
  // 失败状态：显示可读错误
  app.set(0, {
    ...snapshot,
    feishu: { ...snapshot.feishu, qr: { ...snapshot.feishu.qr, status: 'failed', error: '网络不可用', svg: '' } },
  })
  const failed = app.render()
  assert.ok(texts(failed).some((line) => line.includes('扫码创建失败：') && line.includes('网络不可用')))
})
