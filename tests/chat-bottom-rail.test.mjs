// 0.7.1 客户端：对话页「回到底部」圆按钮 + 参照 DSH TurnNavigator 的轮次刻度轨道。
// React stub 渲染 PanelApp，不跑 effects、不连宿主；滚动定位纯函数单独断言。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')
const STEWARD = 'session-steward'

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
    slots: { inject: () => {}, register: () => () => {} },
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
    refs: {
      chatBody: () => store[70],
      chatStick: () => store[71],
      chatForce: () => store[72],
      activeTurn: () => store[49],
    },
  }
}

const SNAPSHOT = {
  rows: [{ sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true }],
  stewardId: STEWARD,
  settings: { stewardAvatar: '' },
  stewardOutline: '',
  suggestions: [],
  suggestPool: [],
  shares: [],
  sharesError: null,
  shareCapability: { available: true },
  cursor: 'c-1',
}

function detailOf(count) {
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
    totalTurns: count,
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

function openSteward(count = 3) {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.render()
  const side = byClass(app.render(), (c) => c === 'stw-side')[0]
  byClass(side, (c) => c.split(/\s+/).includes('stw-side-item'))[0].props.onClick()
  app.set(6, detailOf(count))
  return app
}

function makeScrollable(scrollTop, scrollHeight = 2000, clientHeight = 500, nodes = []) {
  const el = {
    scrollHeight,
    scrollTop,
    clientHeight,
    querySelectorAll: () => nodes,
    getBoundingClientRect: () => ({ top: 100 }),
  }
  return el
}

const makeNode = (key, top) => ({
  getAttribute: (name) => (name === 'data-turn-key' ? key : null),
  getBoundingClientRect: () => ({ top }),
})

test('0.7.1 客户端：离开底部且内容溢出时出现圆形「回到底部」按钮，贴底/无溢出时隐藏', () => {
  const app = openSteward(3)
  let tree = app.render()
  const body = byClass(tree, (c) => c === 'stw-detail-body')[0]
  const findButton = (node) => byType(node, 'button').find((b) => String((b.props && b.props.className) || '').includes('stw-to-bottom'))

  // 初始不显示
  assert.equal(findButton(tree), undefined, '未滚动前不显示回到底部按钮')

  // 内容不足一屏：不显示
  const shortEl = makeScrollable(0, 300, 500)
  app.refs.chatBody().current = shortEl
  body.props.onScroll({ currentTarget: shortEl })
  assert.equal(findButton(app.render()), undefined, '不溢出时即使 scrollTop 变化也不显示')

  // 离开底部：显示
  const el = makeScrollable(200)
  app.refs.chatBody().current = el
  body.props.onScroll({ currentTarget: el })
  tree = app.render()
  const btn = findButton(tree)
  assert.ok(btn, '离开底部且可滚动时应显示回到底部按钮')
  assert.equal(btn.props['aria-label'], '回到底部')
  assert.equal(btn.props.title, '回到底部')
  const slot = byClass(tree, (c) => c.includes('stw-to-bottom-slot'))[0]
  assert.ok(slot, '按钮应位于滚动区外的悬浮槽位')
  assert.equal(byClass(byClass(tree, (c) => c === 'stw-detail-body')[0], (c) => c.includes('stw-to-bottom')).length, 0, '按钮不能在滚动容器内部随内容滚动')

  // 距底不足阈值 48：隐藏
  el.scrollTop = 2000 - 500 - 48
  body.props.onScroll({ currentTarget: el })
  assert.equal(findButton(app.render()), undefined, '距底 48 内视为到底，隐藏按钮')

  // 再次离开底部后点击，直接置底、恢复跟尾、清掉按钮
  el.scrollTop = 200
  body.props.onScroll({ currentTarget: el })
  assert.ok(findButton(app.render()), '重新离开底部后再次显示')
  findButton(app.render()).props.onClick()
  tree = app.render()
  assert.equal(el.scrollTop, el.scrollHeight, '点击后滚动容器直接置底')
  assert.equal(app.refs.chatStick().current, true, '点击后恢复跟随')
  assert.equal(app.refs.chatForce().current, false, '点击后清掉强制标记')
  assert.equal(findButton(tree), undefined, '置底后按钮消失')
})

test('0.7.1 客户端：滚回底部或滚到中途时按钮显隐同步', () => {
  const app = openSteward(3)
  let tree = app.render()
  const body = byClass(tree, (c) => c === 'stw-detail-body')[0]
  const findButton = (node) => byType(node, 'button').find((b) => String((b.props && b.props.className) || '').includes('stw-to-bottom'))
  const el = makeScrollable(200)
  app.refs.chatBody().current = el
  body.props.onScroll({ currentTarget: el })
  assert.ok(findButton(app.render()), '中途显示')
  el.scrollTop = 1500
  body.props.onScroll({ currentTarget: el })
  assert.equal(findButton(app.render()), undefined, '手动滚回底部隐藏')
  el.scrollTop = 100
  body.props.onScroll({ currentTarget: el })
  assert.ok(findButton(app.render()), '继续上滚再次显示')
})

test('0.7.1 客户端：回到底部后高亮最新一轮；贴底滚动也高亮最新一轮', () => {
  const app = openSteward(3)
  let tree = app.render()
  const body = byClass(tree, (c) => c === 'stw-detail-body')[0]
  const nodes = [makeNode('t1', -800), makeNode('t2', -400), makeNode('t3', 20)]
  const el = makeScrollable(200, 2000, 500, nodes)
  // 让 querySelectorAll 始终返回节点
  el.querySelectorAll = () => nodes
  app.refs.chatBody().current = el
  body.props.onScroll({ currentTarget: el })
  assert.equal(app.store()[49], 't3', '在底部时高亮最新一轮')
  const btn = byType(app.render(), 'button').find((b) => String((b.props && b.props.className) || '').includes('stw-to-bottom'))
  assert.ok(btn, '离开底部显示按钮')
  btn.props.onClick()
  assert.equal(app.store()[49], 't3', '点击回到底部后仍是最新一轮')
})

test('0.7.1 客户端：点击轮次刻度只滚动当前对话容器，不触碰全局 document 与 scrollIntoView', () => {
  const app = openSteward(3)
  let tree = app.render()
  const rail = byClass(tree, (c) => c.includes('stw-turn-rail'))[0]
  const dots = byClass(rail, (c) => c.includes('stw-turn-dot') && !c.includes('stw-turn-dot-inner'))
  assert.equal(dots.length, 3)

  // 当前容器里的目标节点：相对容器 24px 对齐
  const el = makeScrollable(100, 2000, 500)
  // 节点屏幕位置随滚动变化：t2 在内容 300px 处，滚动到 100 时位于容器顶下方 200px
  const nodeAt = (key, offset) => ({
    getAttribute: (name) => (name === 'data-turn-key' ? key : null),
    getBoundingClientRect: () => ({ top: 100 + offset - el.scrollTop }),
  })
  const nodes = [nodeAt('t1', 0), nodeAt('t2', 300), nodeAt('t3', 1400)]
  el.querySelectorAll = () => nodes
  app.refs.chatBody().current = el
  // 故意让全局 document 被调用就报错：跳转不能再用全局查询 / scrollIntoView
  const previousDocument = globalThis.document
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { querySelectorAll() { throw new Error('不应再使用全局 document 查询轮次节点') } },
  })
  try {
    dots[1].props.onClick()
    assert.equal(el.scrollTop, 100 + (300 - 100) - 24, '按容器相对坐标对齐到目标轮')
  } finally {
    if (previousDocument === undefined) delete globalThis.document
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument })
  }
  assert.equal(app.store()[49], 't2', '跳转后高亮目标轮')
  assert.equal(app.refs.chatStick().current, false, '跳到中间轮后不再跟尾（仍在阅读中）')
})

test('0.7.1 客户端：轮次轨道参照 DSH——固定 10px 节距的短横刻度，不靠彩色编号方块', () => {
  const css = String(loadClient().internals.CSS)
  const rail = /\.stw-turn-rail\{([^}]*)\}/.exec(css)
  assert.ok(rail, '应有 .stw-turn-rail 样式')
  assert.match(rail[1], /position:sticky/)
  assert.match(rail[1], /overflow-y:auto/)
  assert.match(rail[1], /scrollbar-width:none/)
  assert.match(css, /\.stw-turn-dot\{[^}]*height:10px/)
  assert.match(css, /\.stw-turn-dot::before\{[^}]*width:20px[^}]*height:2px/)
  assert.match(css, /\.stw-turn-dot-active::before\{[^}]*scaleX\(1\)/)
  // 旧样式的彩色编号方块应已移除
  assert.equal(/\.stw-turn-dot\{[^}]*min-width:24px/.test(css), false, '不再是 24px 编号方块')
  // 回到底部是 34px 圆形悬浮按钮
  assert.match(css, /\.stw-to-bottom\{[^}]*width:34px[^}]*height:34px[^}]*border-radius:50%/)
  assert.match(css, /\.stw-to-bottom-slot\{[^}]*position:absolute/)
  assert.match(css, /\.stw-to-bottom-slot\{[^}]*pointer-events:none/)
  assert.match(css, /\.stw-to-bottom\{[^}]*pointer-events:auto/)
  // 滚动容器 .stw-detail-body 本身仍不是 sticky/fixed
  const body = /\.stw-detail-body\{([^}]*)\}/.exec(css)
  assert.equal(/position\s*:\s*(sticky|fixed)/.test(body ? body[1] : ''), false)
})

test('0.7.1 客户端：chatReadingThreshold / lastTurnFromScroll / turnScrollTarget 纯函数', () => {
  const { chatReadingThreshold, lastTurnFromScroll, turnScrollTarget } = loadClient().internals
  assert.equal(chatReadingThreshold({ clientHeight: 0 }), 24)
  assert.equal(chatReadingThreshold({ clientHeight: 200 }), 40, '短视口读 20%')
  assert.equal(chatReadingThreshold({ clientHeight: 500 }), 96, '高视口封顶 96')
  assert.equal(chatReadingThreshold(null), 24)

  const nodes = [makeNode('t1', 1), makeNode('t2', 2), makeNode('', 3)]
  assert.equal(lastTurnFromScroll({ querySelectorAll: () => nodes }), 't2')
  assert.equal(lastTurnFromScroll(null), null)
  assert.equal(lastTurnFromScroll({ querySelectorAll: () => [] }), null)

  const container = {
    scrollTop: 100, scrollHeight: 2000, clientHeight: 500,
    getBoundingClientRect: () => ({ top: 100 }),
  }
  assert.equal(turnScrollTarget(container, makeNode('t2', 300), 24), 276)
  assert.equal(turnScrollTarget(container, makeNode('t2', 5000), 24), 1500, '目标超过底部时夹到 max scroll')
  // 相对容器 top 以下 50px，当前 scrollTop=100：目标 100 + 50 - 24 = 126（保持在视口线下方 24px）
  // 相对容器 top 之上 50px：100 + (50 - 100) - 24 = 26
  assert.equal(turnScrollTarget(container, makeNode('t2', 50), 24), 26)
  assert.equal(turnScrollTarget(container, makeNode('t2', 10), 24), 0, '算出来为负时夹到 0')
  assert.equal(turnScrollTarget(null, makeNode('t2', 300), 24), null)
  assert.equal(turnScrollTarget(container, null, 24), null)
})

test('0.7.1 客户端：轮次 less than 2 不渲染轨道；aria-label 写明具体第几轮', () => {
  const app = openSteward(1)
  const tree = app.render()
  assert.equal(byClass(tree, (c) => c.includes('stw-turn-rail')).length, 0, '只有一轮时不显示轨道')

  const app2 = openSteward(3)
  const tree2 = app2.render()
  const rail = byClass(tree2, (c) => c.includes('stw-turn-rail'))[0]
  const dots = byClass(rail, (c) => c.includes('stw-turn-dot') && !c.includes('stw-turn-dot-inner'))
  assert.equal(dots[0].props['aria-label'], '跳到第 1 轮 · 用户发言的轮次')
  assert.equal(dots[2].props['aria-label'], '跳到第 3 轮 · 用户发言的轮次')
  assert.equal(dots[0].props['aria-current'], undefined, '默认高亮最新一轮，不是第一轮')
  assert.equal(dots[2].props['aria-current'], 'true')
  assert.equal(dots[2].props['aria-pressed'], 'true')
})
