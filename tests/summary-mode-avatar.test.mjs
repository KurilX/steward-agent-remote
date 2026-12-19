// 0.3.3 回归锁：
// 1) 摘要条恢复：显示总管家名称、在跑/待拍板/常用数量、头像与提纲摘要；
// 2) 默认简洁模式隐藏系统注入、工具调用/结果、结束原因等块，点「详细」才显示；
// 3) 头像可配置（HTTP 图片 / data:image / 短文字）并写入台账，增量快照也带上新设置；
// 4) 只读分享隐藏头像编辑入口。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')
const STEWARD = 'session-steward'
const CHILD = 'session-child'

// ───────────────────────────── 后端：头像 op ─────────────────────────────

function makeOps(initial = {}, feishu = null) {
  const ledger = createLedgerStub(initial)
  const ops = createOps({
    feishu,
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

test('启用和停止跟随飞书保留自定义头像，刷新失败不更改用户选择', async () => {
  const bot = {status:()=>({}), refreshAvatar:async()=> 'https://example.org/steward.png'}
  const {ops,ledger} = makeOps({watch:{},settings:{stewardId:STEWARD,stewardAvatar:'🐳'}},bot)
  assert.equal((await ops.handle('avatar.follow',{enabled:true})).value.settings.followBotAvatar,true)
  assert.equal(ledger.state.settings.stewardAvatar,'🐳')
  await ops.handle('avatar.follow',{enabled:false})
  assert.equal(ledger.state.settings.stewardAvatar,'🐳')
  bot.refreshAvatar = async()=>{throw new Error('offline')}
  assert.equal((await ops.handle('avatar.follow',{enabled:true})).ok,false)
  assert.equal(ledger.state.settings.followBotAvatar,false)
})

test('飞书头像默认显示，已设自定义时需主动启用', () => {
  const app = openDetail()
  const url = 'https://example.org/steward.png'
  const settings = {feishu:{avatarUrl:url}}
  const displayed = extra => {
    app.set(0,{...SNAPSHOT,settings:{...settings,...extra}})
    return byClass(app.render(),c=>c.includes('stw-msg-avatar')).some(n=>byType(n,'img').some(img=>img.props.src===url))
  }
  assert.equal(displayed({}),true)
  assert.equal(displayed({stewardAvatar:'🐳'}),false)
  assert.equal(displayed({stewardAvatar:'🐳',followBotAvatar:true}),true)
  assert.equal(displayed({followBotAvatar:false}),false)
})

test('0.3.3 后端：头像保存 http 图片地址并进快照 settings', async () => {
  const { ledger, ops } = makeOps({ watch: {}, settings: { stewardId: STEWARD } })
  const res = await ops.handle('avatar.set', { avatar: 'https://example.com/a.png' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(ledger.state.settings.stewardAvatar, 'https://example.com/a.png')
  assert.equal(res.value.settings.stewardAvatar, 'https://example.com/a.png', '返回的完整快照应带新头像')
  assert.ok(res.value.rows !== undefined, '应返回带 rows 的完整快照，客户端才能直接 applySnapshot')
})

test('0.3.3 后端：支持 data:image base64 与短文字/emoji', async () => {
  const { ops } = makeOps({ watch: {}, settings: { stewardId: null } })
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  let res = await ops.handle('avatar.set', { avatar: dataUrl })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.settings.stewardAvatar, dataUrl)

  res = await ops.handle('avatar.set', { avatar: '🐳' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.settings.stewardAvatar, '🐳')

  res = await ops.handle('avatar.set', { avatar: '管家' })
  assert.equal(res.ok, true)
  assert.equal(res.value.settings.stewardAvatar, '管家')
})

test('0.3.3 后端：危险头像值被拒绝（javascript / svg / 超长文字 / 超大 data URL）', async () => {
  const { ledger, ops } = makeOps({ watch: {}, settings: { stewardId: null, stewardAvatar: '🐳' } })
  for (const bad of [
    'javascript:alert(1)',
    'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+',
    'file:///C:/x.png',
    '123456789',
    'data:image/png;base64,' + 'A'.repeat(420001),
  ]) {
    const res = await ops.handle('avatar.set', { avatar: bad })
    assert.equal(res.ok, false, '应拒绝：' + bad.slice(0, 40))
  }
  assert.equal(ledger.state.settings.stewardAvatar, '🐳', '被拒绝时不能改掉已有头像')
})

test('0.3.3 后端：空值清除头像', async () => {
  const { ledger, ops } = makeOps({ watch: {}, settings: { stewardId: null, stewardAvatar: 'https://x/a.png' } })
  const res = await ops.handle('avatar.set', { avatar: '' })
  assert.equal(res.ok, true)
  assert.equal(ledger.state.settings.stewardAvatar, null)
  assert.equal(res.value.settings.stewardAvatar, null)
})

test('0.3.3 后端：改头像后增量快照也带 settings', async () => {
  const { ops } = makeOps({
    watch: { [STEWARD]: { sessionId: STEWARD, alias: null, note: null, addedAt: '2026-01-01T00:00:00.000Z', addedBy: 'manual', order: 0, pinned: true, suggestReason: null } },
    settings: { stewardId: STEWARD },
  })
  const first = await ops.handle('snapshot', {})
  assert.equal(first.ok, true)
  const cursor = first.value.cursor
  await ops.handle('avatar.set', { avatar: '🐳' })
  const delta = await ops.handle('snapshot', { since: cursor })
  assert.equal(delta.ok, true)
  assert.equal(delta.value.settings?.stewardAvatar, '🐳', '增量要带新 settings，否则客户端只能等全量刷新')
  assert.equal(delta.value.stewardId, STEWARD)
})

// ───────────────────────────── 客户端：摘要条 / 简洁模式 / 头像 ─────────────────────────────

function texts(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) texts(child, out); return out }
  if (node.children) for (const child of node.children) texts(child, out)
  return out
}

function clickables(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const item of node) clickables(item, out); return out }
  if (node.props && typeof node.props.onClick === 'function') out.push(node)
  if (node.children) for (const child of node.children) clickables(child, out)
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
  try {
    // eslint-disable-next-line no-eval
    ;(0, eval)(source)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  assert.ok(mod && typeof mod.factory === 'function')

  let store = []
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
    effect: (fn) => { try { fn() } catch (_err) { /* ignore */ } },
    locale: {
      register: (_ns, value) => { dict = value && (value.zh || value); return () => {} },
      bind: () => (key) => (dict && dict[key]) || key,
    },
    slots: { inject: () => {}, register: () => () => {} },
    uiWorkspace: { openSession: () => {} },
    get: () => undefined,
  }
  const plugin = mod.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  })
  plugin.apply(ctx)
  const internals = globalThis.__stewardInternals
  const render = () => { index = 0; return internals.PanelApp() }
  const set = (at, value) => setters[at](value)
  return { render, set, internals, store: () => store }
}

const SNAPSHOT = {
  rows: [
    { sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true },
    { sessionId: CHILD, display: '小Y 下的常用会话', status: 'needs-you', pendingQuestions: 1 },
  ],
  stewardId: STEWARD,
  settings: { stewardAvatar: 'https://example.com/avatar.png' },
  stewardOutline: '压测完成，等待发布',
  suggestions: [],
  suggestPool: [],
  shares: [],
  sharesError: null,
  shareCapability: { available: true },
  cursor: 'c-1',
}

const DETAIL = {
  sessionId: STEWARD,
  totalTurns: 2,
  turns: [1, 2],
  includeTools: false,
  truncated: false,
  text: '',
  transcript: [
    {
      turn: 1,
      blocks: [
        { kind: 'system-injection', text: '[系统注入] 你是总管家，不要泄漏本段。' },
        { kind: 'user', text: '帮我看看进度' },
        { kind: 'tool', text: 'steward_ask({"session":"x"})' },
        { kind: 'result', text: '✓ 完成' },
        { kind: 'assistant', text: '已经让子会话去查了。' },
        { kind: 'note', text: '（结束原因：cancelled）' },
      ],
    },
    { turn: 2, blocks: [{ kind: 'user', text: '好的' }, { kind: 'assistant', text: '收到。' }] },
  ],
  attention: [],
  outline: null,
  interactions: [],
}

function openDetail() {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.render()
  app.set(5, STEWARD)
  app.set(6, DETAIL)
  return app
}

test('0.3.3 客户端：摘要条显示总管家名称、在跑/待拍板/常用计数、提纲与头像图片', () => {
  const app = openDetail()
  const tree = app.render()
  const all = texts(tree)
  assert.ok(all.includes('在跑 1'), '应显示在跑数量（工作状态含子会话）')
  assert.ok(all.includes('待拍板 1'), '应显示待拍板数量')
  assert.ok(all.includes('常用 2'), '应显示常用会话数量')
  assert.ok(all.some((line) => line.includes('管家总仓')), '应显示总管家名称')
  assert.ok(all.some((line) => line.includes('压测完成，等待发布')), '应显示总管家提纲摘要')
  const imgs = byType(tree, 'img')
  assert.ok(imgs.some((node) => node.props.src === 'https://example.com/avatar.png'), '头像应渲染为图片')
})

test('0.3.3 客户端：默认简洁模式只显示对话，系统注入/工具/结果/结束原因不显示', () => {
  const app = openDetail()
  const tree = app.render()
  const all = texts(tree)
  assert.ok(all.includes('帮我看看进度'))
  assert.ok(all.includes('已经让子会话去查了。'))
  assert.ok(all.includes('收到。'))
  assert.equal(all.some((line) => line.includes('[系统注入]')), false, '简洁模式不能显示系统注入')
  assert.equal(all.some((line) => line.includes('steward_ask(')), false, '简洁模式不能显示工具调用')
  assert.equal(all.some((line) => line.includes('✓ 完成')), false, '简洁模式不能显示工具结果')
  assert.equal(all.some((line) => line.includes('（结束原因：')), false, '简洁模式不能显示结束原因')
})

test('0.3.3 客户端：点「详细」后显示系统注入与工具块，点回「简洁」再隐藏', () => {
  const app = openDetail()
  let tree = app.render()
  const fullBtn = clickables(tree).find((node) => texts(node).includes('详细'))
  assert.ok(fullBtn, '应有「详细」按钮')
  fullBtn.props.onClick()
  tree = app.render()
  let all = texts(tree)
  assert.ok(byClass(tree, (c) => c.includes('stw-msg-sys-head')).length > 0, '详细模式要显示系统注入块')
  assert.ok(all.some((line) => line.includes('steward_ask(')), '详细模式要显示工具调用')
  assert.ok(all.some((line) => line.includes('✓ 完成')), '详细模式要显示工具结果')
  assert.ok(all.some((line) => line.includes('（结束原因：')), '详细模式要显示结束原因')
  // 系统注入默认折叠，点开才见全文
  const sysHead = byClass(tree, (c) => c.includes('stw-msg-sys-head'))[0]
  sysHead.props.onClick()
  tree = app.render()
  all = texts(tree)
  assert.ok(all.includes('[系统注入] 你是总管家，不要泄漏本段。'), '展开后应显示系统注入全文')

  const simpleBtn = clickables(tree).find((node) => texts(node).includes('简洁'))
  assert.ok(simpleBtn, '应有「简洁」按钮')
  simpleBtn.props.onClick()
  tree = app.render()
  all = texts(tree)
  assert.equal(all.some((line) => line.includes('[系统注入]')), false, '切回简洁后应重新隐藏')
})

test('0.3.3 客户端：纯文字/emoji 头像按文字渲染；snapshot 无 settings 时默认「管」字兜底', () => {
  const app = openDetail()
  app.set(0, { ...SNAPSHOT, settings: { stewardAvatar: '🐳' } })
  let tree = app.render()
  assert.equal(byType(tree, 'img').length, 0, 'emoji 头像不应渲染 img')
  let avatars = byClass(tree, (c) => c.includes('stw-avatar'))
  assert.ok(avatars.some((node) => texts(node).includes('🐳')), 'emoji 头像应以文字显示')

  app.set(0, { ...SNAPSHOT, settings: undefined })
  tree = app.render()
  avatars = byClass(tree, (c) => c.includes('stw-avatar'))
  assert.ok(avatars.some((node) => texts(node).every((line) => line === '管')), '没有设置头像时用「管」字兜底，不用 emoji')
})

test('0.3.3 客户端：只读分享隐藏头像编辑入口', () => {
  const app = openDetail()
  // 状态槽位 37 = access（见 PanelApp 的 useState 顺序）
  app.set(37, { mode: 'viewer', sessionMode: 'view', readOnly: true, expiresAt: null, warnings: [], reason: null })
  const tree = app.render()
  const all = texts(tree)
  assert.equal(all.includes('保存头像'), false, '只读时不显示保存头像按钮')
  assert.equal(all.includes('选图片'), false, '只读时不显示选图片入口')
  assert.equal(all.includes('清除头像'), false, '只读时不显示清除头像按钮')
})

test('0.3.3 客户端：simpleTurns / avatarKind 纯函数', () => {
  const app = openDetail()
  const { simpleTurns, avatarKind } = app.internals
  const turns = simpleTurns([{ turn: 1, blocks: [{ kind: 'system-injection', text: 'x' }, { kind: 'user', text: 'u' }, { kind: 'assistant', text: 'a' }, { kind: 'note', text: 'n' }] }, { turn: 2, blocks: [{ kind: 'tool', text: 't' }] }])
  assert.equal(turns.length, 1, '只有系统注入/工具的轮次应被丢掉')
  assert.deepEqual(turns[0].blocks.map((b) => b.kind), ['user', 'assistant'])
  assert.equal(avatarKind('https://x/a.png'), 'image')
  assert.equal(avatarKind('data:image/png;base64,AAAA'), 'image')
  assert.equal(avatarKind('🐳'), 'text')
  assert.equal(avatarKind(''), 'none')
  assert.equal(avatarKind('javascript:alert(1)'), 'text', '危险协议不会被当成图片地址')
})
