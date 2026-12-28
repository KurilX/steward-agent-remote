// 0.3.10 客户端 / 后端：
// 1) 宿主左侧插件栏红点改用官方 sidebar.panellist.trailing 槽位，未读轮询模块级、不依赖面板挂载；
// 2) 打开面板默认是总管家对话页，snapshot 后自动选中总管家；
// 3) 默认显示最近 30 轮，顶部可加载更早上下文，不再有 20 轮硬上限；
// 4) 轮次定位索引随滚动更新高亮。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildDetail } from '../dsh-steward/lib/observe.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')
const STEWARD = 'session-steward'
const CHILD = 'session-child'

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
  let store = []
  let index = 0
  const setters = {}
  // 记录 slots.register 的注册项，供断言槽位名与 id
  const registrations = []
  const injected = []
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
    locale: { register: (_ns, value) => { dict = value && (value.zh || value); return () => {} }, bind: () => (key) => (dict && dict[key]) || key },
    slots: {
      inject: (name, fn) => { injected.push(name); if (typeof fn === 'function') fn() },
      register: (meta, component) => { registrations.push({ meta, component }); return () => {} },
    },
    uiWorkspace: {}, // Exercise embedded panel chat on a host without workspace navigation.
    get: () => undefined,
  }
  const plugin = mod.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require: ' + name) })
  plugin.apply(ctx)
  const internals = globalThis.__stewardInternals
  const render = () => { index = 0; return internals.PanelApp() }
  return {
    render,
    set: (at, value) => setters[at](value),
    internals,
    store: () => store,
    registrations,
    injected,
    refs: {
      chatBody: () => store[70],
      chatStick: () => store[71],
      chatForce: () => store[72],
      tab: () => store[74],
      activeTurn: () => store[50],
    },
    // 直接渲染某个独立组件（如 SidebarTrailing），重置槽位顺序
    renderComponent: (component, props) => { store = []; index = 0; return component(props || {}) },
  }
}

const SNAPSHOT = {
  rows: [
    { sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true, updatedAt: 1730000100000 },
    { sessionId: CHILD, display: '小Y 下的常用会话', status: 'needs-you', pendingQuestions: 1, updatedAt: 1730000000000 },
  ],
  stewardId: STEWARD,
  settings: { stewardAvatar: '' },
  stewardOutline: '压测完成，等待发布',
  suggestions: [],
  suggestPool: [],
  shares: [],
  sharesError: null,
  shareCapability: { available: true },
  cursor: 'c-1',
}

function detailOf(count, total) {
  const transcript = []
  for (let i = 1; i <= count; i++) {
    transcript.push({
      turn: i,
      blocks: [
        { kind: 'user', text: '问 ' + i },
        { kind: 'assistant', text: '答 ' + i },
      ],
    })
  }
  return {
    sessionId: STEWARD,
    totalTurns: total !== undefined ? total : count,
    turns: Array.from({ length: count }, (_, i) => i + 1),
    includeTools: false,
    truncated: false,
    text: '',
    transcript,
    attention: [],
    outline: null,
    interactions: [],
  }
}

// ───────────────────────── 1. 宿主侧栏红点 ─────────────────────────

test('0.3.10 客户端：注册官方 sidebar.panellist.trailing 槽位（id=steward）', () => {
  const app = loadClient()
  assert.ok(app.injected.includes('sidebar.panellist.trailing'), '应注入 sidebar.panellist.trailing')
  const trailing = app.registrations.find((item) => item.meta && item.meta.name === 'sidebar.panellist.trailing')
  assert.ok(trailing, '应注册 sidebar.panellist.trailing')
  assert.equal(trailing.meta.id, 'steward', '槽位 id 必须与侧栏面板 id 一致才能对上')
  assert.equal(typeof trailing.component, 'function')
  // 老的 sidebar.panellist 图标注册仍在
  assert.ok(app.registrations.some((item) => item.meta && item.meta.name === 'sidebar.panellist' && item.meta.id === 'steward'))
})

test('0.3.10 客户端：SidebarTrailing 在 iconUnread=true 时渲染不可交互的红点，false 时不渲染', () => {
  const app = loadClient()
  const { SidebarTrailing, iconUnread } = app.internals
  iconUnread.value = false
  assert.equal(app.renderComponent(SidebarTrailing, {}), null, '没有未读时不渲染任何节点')
  iconUnread.value = true
  const node = app.renderComponent(SidebarTrailing, {})
  assert.ok(node, '有未读时渲染红点')
  assert.equal(node.type, 'span')
  assert.equal(node.props['aria-hidden'], 'true', '装饰性内容应 aria-hidden，不污染按钮无障碍描述')
  assert.ok(String(node.props.className).includes('stw-sidebar-unread'))
  assert.equal(node.children.length, 0, '红点内不能有可交互元素')
  iconUnread.value = false
})

test('0.3.10 客户端：refreshSidebarUnread 不依赖面板挂载——首次只记基线，新回复才亮红点', async () => {
  const app = loadClient()
  const { refreshSidebarUnread, iconUnread, sidebarCheck } = app.internals
  const store = new Map()
  const previousStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, v) },
  }
  iconUnread.value = false
  let assistantText = '第一条回复'
  const ops = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (_url, options) => {
    const payload = JSON.parse(String(options && options.body))
    ops.push(payload.op)
    if (payload.op === 'snapshot') {
      return { ok: true, json: async () => ({ ok: true, value: SNAPSHOT }) }
    }
    if (payload.op === 'detail') {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          value: {
            sessionId: STEWARD,
            turns: [1],
            totalTurns: 1,
            transcript: [{ turn: 1, blocks: [{ kind: 'assistant', text: assistantText }] }],
            text: '',
            attention: [],
            interactions: [],
          },
        }),
      }
    }
    return { ok: true, json: async () => ({ ok: true, value: null }) }
  }
  try {
    await refreshSidebarUnread()
    assert.equal(iconUnread.value, false, '首次只记基线，不把历史回复当新消息')
    assert.ok(store.has('dsh-steward.seenReplies.v1'), '基线已写入 localStorage')
    assert.ok(ops.includes('snapshot') && ops.includes('detail'), '没有面板挂载也能完成快照+详情检查')
    // 回复变了 → 亮红点
    assistantText = '第二条回复'
    sidebarCheck.checked = false
    sidebarCheck.lastAt = 0
    await refreshSidebarUnread()
    assert.equal(iconUnread.value, true, '管家有新回复且没在看对话 → 红点亮起')
    // 面板正在看总管家对话时不亮（sidebarView.viewing）
    const { sidebarView } = app.internals
    sidebarView.sid = STEWARD
    sidebarView.viewing = true
    sidebarCheck.lastAt = 0
    await refreshSidebarUnread()
    assert.equal(iconUnread.value, false, '正在看管家对话时熄灯')
    sidebarView.viewing = false
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = previousFetch
    if (previousStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previousStorage
  }
})

// ───────────────────────── 2. 默认对话页 ─────────────────────────

test('0.3.10 客户端：默认标签为对话，初始加载最近 30 轮', () => {
  const app = loadClient()
  app.render()
  assert.equal(app.store()[34], 'chat', '默认 tab 应为 chat')
  assert.equal(app.store()[9], 30, 'detailTurns 初始应为 30')
  const tree = app.render()
  const panels = byClass(tree, (c) => c.includes('stw-tabpanel'))
  const panelOf = (id) => panels.find((node) => node.props['data-tab'] === id)
  assert.equal(panelOf('chat').props.hidden, undefined, '对话面板默认可见')
  assert.equal(panelOf('summary').props.hidden, true, '摘要面板默认隐藏')
})

test('0.3.10 客户端：autoStewardSelection 纯函数——只在首次、对话页、未选会话且快照有总管家时返回', () => {
  const { autoStewardSelection } = loadClient().internals
  assert.equal(autoStewardSelection(SNAPSHOT, null, 'chat', false), STEWARD)
  assert.equal(autoStewardSelection(SNAPSHOT, null, 'summary', false), '', '不在对话页不自动选中')
  assert.equal(autoStewardSelection(SNAPSHOT, CHILD, 'chat', false), '', '已选其他会话不拉回')
  assert.equal(autoStewardSelection(SNAPSHOT, null, 'chat', true), '', '自动选过就不再重复')
  assert.equal(autoStewardSelection({ rows: [], stewardId: null }, null, 'chat', false), '')
  assert.equal(autoStewardSelection({ rows: [], stewardId: 'x' }, null, 'chat', false), '', '总管家不在 rows 里不选')
})

// ───────────────────────── 3. 最近 30 轮 + 顶部加载更早 ─────────────────────────

test('0.3.10 客户端：默认显示最近 30 轮，顶部有「加载更多之前的上下文」按钮，点击请求 60 轮', async () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  let tree = app.render()
  // 点侧栏管家条目让 selectedRef 指向总管家（直接注入槽位不会更新 ref）
  const side = byClass(tree, (c) => c === 'stw-side')[0]
  byClass(side, (c) => c.split(/\s+/).includes('stw-side-item'))[0].props.onClick()
  app.set(6, detailOf(30, 65))
  tree = app.render()
  const chat = byClass(tree, (c) => c.includes('stw-tabpanel')).find((node) => node.props['data-tab'] === 'chat')
  const older = byClass(chat, (c) => c.includes('stw-chat-older'))[0]
  assert.ok(older, '应渲染顶部加载更早区域')
  const btn = byType(older, 'button')[0]
  assert.ok(btn, '应有加载更多按钮')
  assert.equal(texts(btn).join(''), '加载更多之前的上下文')
  assert.ok(texts(older).some((line) => line.includes('30') && line.includes('65')), '应显示已显示/共多少轮')
  // 按钮必须位于对话列表之前（顶部），而不是底部
  const chatList = byClass(chat, (c) => c === 'stw-chat-list')[0]
  const order = []
  const visit = (node) => {
    if (!node || typeof node !== 'object') return
    order.push(node)
    if (node.children) for (const child of node.children) visit(child)
  }
  visit(chat)
  assert.ok(order.indexOf(older) < order.indexOf(chatList), '加载更早按钮应在对话内容顶部')
  // 断言不再有 20 轮上限提示
  assert.equal(texts(tree).some((line) => line.includes('一次最多显示 20 轮')), false)

  const calls = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (_url, options) => {
    const payload = JSON.parse(String(options && options.body))
    calls.push(payload)
    return { ok: true, json: async () => ({ ok: true, value: detailOf(60, 65) }) }
  }
  try {
    const el = { scrollHeight: 3000, scrollTop: 200, clientHeight: 500 }
    app.refs.chatBody().current = el
    btn.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 10))
    const detailCall = calls.find((item) => item.op === 'detail')
    assert.ok(detailCall, '点击应请求 detail')
    assert.equal(detailCall.body.turns, 60, '30 轮基础上再加 30 轮')
    assert.equal(app.store()[9], 60, 'detailTurns 应更新为 60')
    assert.equal(app.refs.chatStick().current, false, '加载更早时不要自动滚到底部')
    assert.equal(app.refs.chatForce().current, false)
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = previousFetch
  }
})

test('0.3.10 客户端：全部轮次都加载后不再显示加载更多，且没有 20 轮硬上限', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  let tree = app.render()
  const side = byClass(tree, (c) => c === 'stw-side')[0]
  byClass(side, (c) => c.split(/\s+/).includes('stw-side-item'))[0].props.onClick()
  app.set(6, detailOf(35, 35))
  tree = app.render()
  const chat = byClass(tree, (c) => c.includes('stw-tabpanel')).find((node) => node.props['data-tab'] === 'chat')
  assert.equal(byClass(chat, (c) => c.includes('stw-chat-older')).length, 0, '没有更早轮次时不显示加载按钮')
  assert.equal(app.store()[9], 30, 'detailTurns 仍是 30，但已全部返回')
})

test('0.3.10 后端：buildDetail 不再把 turns 锁死在 20，可返回 40 轮', async () => {
  const events = []
  for (let i = 1; i <= 40; i++) {
    events.push({ type: 'turn/start', data: { turn: i } })
    events.push({ type: 'user/message', data: { content: [{ type: 'text', text: '问' + i }] } })
    events.push({ type: 'assistant/message', data: { turn: i, message: { content: [{ type: 'text', text: '答' + i }] } } })
    events.push({ type: 'turn/end', data: { turn: i, reason: { kind: 'completed' } } })
  }
  const ctx = {
    get(name) {
      if (name === 'sessionQuery') {
        return {
          observeSession: async () => ({ events: events.slice(), dispose() {} }),
          readTitleSnapshot: async () => ({ title: { title: 't' } }),
        }
      }
      if (name === 'sessionController') {
        return { state: async () => null, projections: async () => ({ values: {} }), list: async () => ({ items: [] }) }
      }
      return undefined
    },
  }
  const detail = await buildDetail(ctx, 'sess-x', { turns: 40 })
  assert.equal(detail.turns.length, 40, '40 轮应全部返回')
  assert.equal(detail.totalTurns, 40)
  assert.equal(detail.turns[0], 1)
  assert.equal(detail.turns[39], 40)
  // 请求超过 500 才被保护上限截断
  const capped = await buildDetail(ctx, 'sess-x', { turns: 1000 })
  assert.equal(capped.turns.length, 40, '保护上限 500 不影响 40 轮会话')
})

// ───────────────────────── 4. 轮次索引随滚动 ─────────────────────────

test('0.3.10 客户端：activeTurnFromScroll 纯函数——取当前最上面可见的一轮', () => {
  const { activeTurnFromScroll } = loadClient().internals
  const make = (key, top) => ({ getAttribute: (name) => (name === 'data-turn-key' ? key : null), getBoundingClientRect: () => ({ top }) })
  const container = {
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () => [make('t1', -500), make('t2', 80), make('t3', 300)],
  }
  assert.equal(activeTurnFromScroll(container, 24), 't2', '容器 top=100 + 24 阈值，t2 是当前可见轮')
  const topOfList = {
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () => [make('t1', 120), make('t2', 400)],
  }
  assert.equal(activeTurnFromScroll(topOfList, 24), 't1', '都还没滚过第一轮时取第一轮')
  // 没有滚动容器信息 → null（调用方保留原高亮）
  assert.equal(activeTurnFromScroll(null, 24), null)
  assert.equal(activeTurnFromScroll({ scrollHeight: 100, scrollTop: 0, clientHeight: 100 }, 24), null)
})

test('0.3.10 客户端：滚动对话时轮次索引高亮随滚动更新，点击仍可定位', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.render()
  app.set(5, STEWARD)
  app.set(6, detailOf(3))
  app.set(34, 'chat')
  const tree = app.render()
  const body = byClass(tree, (c) => c === 'stw-detail-body')[0]
  const make = (key, top) => ({ getAttribute: (name) => (name === 'data-turn-key' ? key : null), getBoundingClientRect: () => ({ top }) })
  let rects = [[make('t1', -400), make('t2', 60), make('t3', 500)]]
  const el = {
    scrollHeight: 2000,
    scrollTop: 100,
    clientHeight: 500,
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () => rects[0],
  }
  app.refs.chatBody().current = el
  body.props.onScroll({ currentTarget: el })
  let tree2 = app.render()
  let dots = byClass(byClass(tree2, (c) => c.includes('stw-turn-rail'))[0], (c) => c.includes('stw-turn-dot') && !c.includes('stw-turn-dot-inner'))
  assert.equal(String(dots[1].props.className).includes('stw-turn-dot-active'), true, '当前可见轮 t2 高亮')
  assert.equal(String(dots[0].props.className).includes('stw-turn-dot-active'), false)
  // 再往下滚 → 高亮跟到 t3
  rects = [[make('t1', -900), make('t2', -500), make('t3', 120)]]
  body.props.onScroll({ currentTarget: el })
  tree2 = app.render()
  dots = byClass(byClass(tree2, (c) => c.includes('stw-turn-rail'))[0], (c) => c.includes('stw-turn-dot') && !c.includes('stw-turn-dot-inner'))
  assert.equal(String(dots[2].props.className).includes('stw-turn-dot-active'), true, '滚到 t3 后高亮 t3')
  assert.equal(String(dots[1].props.className).includes('stw-turn-dot-active'), false)
})

test('0.3.10 客户端：索引在对话容器中跟随滚动并有独立滚动区域', () => {
  const { CSS } = loadClient().internals
  const css = String(CSS)
  const rail = /\.stw-turn-rail\{([^}]*)\}/.exec(css)
  assert.ok(rail, '应有 .stw-turn-rail 样式')
  assert.match(rail[1], /position:sticky/)
  assert.match(rail[1], /overflow-y:auto/)
  assert.equal(/position\s*:\s*(sticky|fixed)/.test((/\.stw-detail-body\{([^}]*)\}/.exec(css) || ['', ''])[1]), false, '滚动容器也不能变成 sticky/fixed')
})
