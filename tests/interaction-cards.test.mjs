// 0.3.2 客户端渲染回归锁（React stub，不跑 effects、不连宿主）：
// 1) 总管家自己的对话正文要在详情里正常显示，不再被子会话的内容顶掉；
// 2) 子会话往来在总管家回复下面列成可展开卡片：默认收起，点开后才显示「发过去」和「子会话返回」；
// 3) 工具调用默认收起来（不再一轮十几次 steward_* 把总管家的答复挤到屏幕外）；
// 4) 卡片里的「打开会话」按钮点下去要打开对应子会话。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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
  assert.ok(mod && typeof mod.factory === 'function', 'client.js 应通过 __ModuleLoader__.load 注册工厂')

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
  const opened = []
  let dict = {}
  const ctx = {
    effect: (fn) => { try { fn() } catch (_err) { /* slot 注册不是本测试重点 */ } },
    locale: {
      register: (_ns, value) => { dict = value && (value.zh || value); return () => {} },
      bind: () => (key) => (dict && dict[key]) || key,
    },
    slots: { inject: () => {}, register: () => () => {} },
    uiWorkspace: { openSession: (id) => { opened.push(id) } },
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
  return { render, set, setters, opened, internals, store: () => store }
}

// 状态槽位（与 PanelApp 的 hook 顺序一致）：0 snapshot / 5 selected / 6 detail
const SNAPSHOT = {
  rows: [
    { sessionId: STEWARD, display: '你好问候', status: 'idle', pinned: true },
    { sessionId: CHILD, display: '小Y 下的常用会话', status: 'idle' },
  ],
  stewardId: STEWARD,
  suggestions: [],
  suggestPool: [],
  shares: [],
  sharesError: null,
  shareCapability: { available: true, stage: 'ready' },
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
    { turn: 1, blocks: [{ kind: 'user', text: 'nihao' }, { kind: 'assistant', text: '你好！有什么需要我帮忙的吗？' }] },
    { turn: 2, blocks: [{ kind: 'user', text: '帮我给 smallY 下的那个常用会话发个 nihao' }, { kind: 'assistant', text: '我已把 nihao 发过去了。' }] },
  ],
  attention: [],
  outline: null,
  interactions: [{
    sessionId: CHILD,
    display: '小Y 下的常用会话',
    sent: [{ action: 'ask', text: 'nihao', mode: 'queue', at: Date.now() - 5000, seq: 72, failed: false }],
    reply: { text: '你好！有什么需要我帮忙的？', at: Date.now() - 1000, seq: 1139, turn: 8 },
  }],
}

function openStewardDetail() {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.render()
  app.set(5, STEWARD)
  app.set(6, DETAIL)
  return app
}

test('0.3.2 客户端：总管家自己的回复要显示，子会话往来列成卡片挂在它下面', () => {
  const app = openStewardDetail()
  const tree = app.render()
  const all = texts(tree)
  assert.ok(all.includes('你好！有什么需要我帮忙的吗？'), '总管家第 1 轮的回复不能丢')
  assert.ok(all.includes('我已把 nihao 发过去了。'), '总管家第 2 轮的回复不能丢')
  assert.ok(all.includes('子会话往来'), '应有子会话往来区块')
  assert.ok(all.some((line) => line.includes('小Y 下的常用会话')), '卡片要显示子会话名')
  assert.equal(all.some((line) => line.includes('你好！有什么需要我帮忙的？')), false, '卡片默认收起，子会话回复不应直接展开在总管家正文里')
  assert.equal(all.some((line) => line.includes('steward_ask(')), false, '工具调用默认不显示，不挤占正文')
  assert.equal(texts(tree).join('\n').includes('[object Object]'), false)
})

test('0.3.2 客户端：点开子会话卡片才看到发送内容与子会话返回，卡片里能打开对应会话', () => {
  const app = openStewardDetail()
  let tree = app.render()
  const heads = byClass(tree, (c) => c.includes('stw-interaction-head'))
  assert.equal(heads.length, 1, '一个子会话一张卡片')
  heads[0].props.onClick()
  tree = app.render()
  const all = texts(tree)
  assert.ok(all.includes('nihao'), '展开后应显示发给子会话的内容')
  assert.ok(all.some((line) => line.includes('你好！有什么需要我帮忙的？')), '展开后应显示子会话返回的内容')
  assert.ok(all.some((line) => line.includes('发过去')), '应有「发过去」标签')
  assert.ok(all.some((line) => line.includes('子会话返回')), '应有「子会话返回」标签')
  const openBtns = clickables(tree).filter((node) => texts(node).some((line) => line.includes('打开会话')))
  assert.equal(openBtns.length, 1, '卡片里应有打开会话按钮')
  openBtns[0].props.onClick()
  assert.deepEqual(app.opened, [CHILD], '打开会话按钮应指向子会话')
})

test('0.3.2 客户端：多个子会话时一张卡片一个，顺序与数据一致', () => {
  const app = openStewardDetail()
  app.set(6, {
    ...DETAIL,
    interactions: [
      { ...DETAIL.interactions[0], sessionId: 'child-a', display: '子会话 A' },
      { ...DETAIL.interactions[0], sessionId: 'child-b', display: '子会话 B', reply: null, sent: [{ action: 'ask', text: '第二条', mode: 'steer', at: null, seq: 1, failed: false }] },
    ],
  })
  const tree = app.render()
  const heads = byClass(tree, (c) => c.includes('stw-interaction-head'))
  assert.equal(heads.length, 2)
  assert.equal(texts(heads[0]).some((line) => line.includes('子会话 A')), true)
  assert.equal(texts(heads[1]).some((line) => line.includes('子会话 B')), true)
  const all = texts(tree)
  assert.ok(all.includes('暂无返回'), '还没有回复的子会话要显示明确提示')
})

test('0.3.2 客户端：选中的不是详情对应会话时，不渲染上一份详情的卡片', () => {
  const app = openStewardDetail()
  app.render()
  app.set(6, { ...DETAIL, sessionId: CHILD, interactions: DETAIL.interactions })
  const tree = app.render()
  const all = texts(tree)
  assert.equal(all.includes('子会话往来'), false, '详情与当前选中不匹配时，不能把别的会话卡片画出来')
  assert.equal(all.includes('我已把 nihao 发过去了。'), false, '详情与当前选中不匹配时，不能把别的会话原文当成本会话正文')
  assert.equal(all.includes('你好！有什么需要我帮忙的吗？'), false)
})
