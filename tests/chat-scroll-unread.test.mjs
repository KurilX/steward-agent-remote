// 0.3.8 客户端：对话气泡不折叠、滚动定位规则、侧栏小红点。
// React stub 渲染 PanelApp，不跑 effects、不连宿主；滚动与未读的纯函数逻辑单独断言。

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
    // ref 槽位：useState 共 55 个（0..54），其后依次是 refs；测试不依赖具体下标，按名字找
    refs: {
      chatBody: () => store[70],
      chatStick: () => store[71],
      chatForce: () => store[72],
      tab: () => store[74],
    },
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

const LONG_USER = '用户说的很长一段话：'.repeat(60)
const LONG_ASSISTANT = '管家回复很长一段。'.repeat(80)

const DETAIL = {
  sessionId: STEWARD,
  totalTurns: 3,
  turns: [1, 2, 3],
  includeTools: false,
  truncated: false,
  text: '',
  transcript: [
    { turn: 1, blocks: [{ kind: 'user', text: LONG_USER, collapsed: true }, { kind: 'assistant', text: LONG_ASSISTANT, collapsed: true }] },
    {
      turn: 2,
      blocks: [
        { kind: 'user', text: '短句' },
        { kind: 'assistant', text: '收到。' },
        { kind: 'system-injection', text: '<system-reminder>内部提示</system-reminder>', collapsed: true },
        { kind: 'auto-notify', text: '[自动通知] 2 个子会话完成了任务', collapsed: true },
      ],
    },
    { turn: 3, blocks: [{ kind: 'assistant', text: '最后一轮。' }] },
  ],
  attention: [],
  outline: null,
  interactions: [{
    sessionId: CHILD,
    display: '小Y 下的常用会话',
    sent: [{ action: 'ask', text: '发给子会话的话', mode: 'queue', at: 1, seq: 1, turn: 1, failed: false }],
    reply: { text: '子会话回的长回复。'.repeat(120), at: 2, seq: 2, turn: 1 },
  }],
}

function openStewardChat() {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.render()
  const tree = app.render()
  const side = byClass(tree, (c) => c === 'stw-side')[0]
  const items = byClass(side, (c) => c.split(/\s+/).includes('stw-side-item'))
  items[0].props.onClick()
  app.set(6, DETAIL)
  return app
}

test('0.3.8 客户端：长消息气泡不折叠，全文直接渲染', () => {
  const app = openStewardChat()
  const tree = app.render()
  const all = texts(tree)
  assert.ok(all.includes(LONG_USER), '用户长消息全文应直接出现')
  assert.ok(all.some((line) => line.includes('管家回复很长一段')), '管家长回复应出现')
  assert.equal(byClass(tree, (c) => c.includes('clamped')).length, 0, '不应再有 clamped 截断')
  assert.equal(byClass(tree, (c) => c.includes('stw-fold-btn')).length, 0, '不应再有展开全文按钮')
  assert.equal(all.includes('展开全文'), false, '不应出现「展开全文」')
  assert.equal(byClass(tree, (c) => c.includes('stw-msg-body')).length >= 2, true, '气泡体仍在')
  assert.ok(byClass(tree, (c) => c.includes('stw-msg-body') && c.includes('stw-md')).length >= 1, '管家气泡仍是 Markdown 渲染')
})

test('0.3.8 客户端：往来卡片里的子会话回复也不再折叠', () => {
  const app = openStewardChat()
  let tree = app.render()
  const head = byClass(tree, (c) => c.includes('stw-interaction-head'))[0]
  assert.ok(head, '应有往来卡片')
  head.props.onClick()
  tree = app.render()
  const longReply = '子会话回的长回复。'.repeat(120)
  assert.ok(texts(tree).includes(longReply), '子会话长回复全文应直接出现')
  assert.equal(byClass(tree, (c) => c.includes('clamped')).length, 0)
  assert.equal(byClass(tree, (c) => c.includes('stw-fold-btn')).length, 0)
})

test('0.3.8 客户端：系统注入 / 自动通知 / 交互卡片仍可收起，简洁详细切换保留', () => {
  const app = openStewardChat()
  let tree = app.render()
  // 简洁模式：系统注入与自动通知不显示
  assert.equal(byClass(tree, (c) => c.includes('stw-msg-sys-head')).length, 0, '简洁模式不显示系统注入')
  // 自动通知在简洁模式也保留（一条折叠提示条），属于 0.3.6 的既定行为
  const notifyHeadSimple = byClass(tree, (c) => c.includes('stw-notify-head'))[0]
  assert.ok(notifyHeadSimple, '简洁模式保留自动通知折叠条')
  assert.equal(notifyHeadSimple.props['aria-expanded'], 'false', '自动通知默认收起')
  // 切到详细模式
  const fullBtn = byType(tree, 'button').find((node) => texts(node).join('') === '详细')
  assert.ok(fullBtn, '应有详细模式按钮')
  fullBtn.props.onClick()
  tree = app.render()
  const sysHead = byClass(tree, (c) => c.includes('stw-msg-sys-head'))[0]
  assert.ok(sysHead, '详细模式显示系统注入折叠头')
  assert.equal(sysHead.props['aria-expanded'], 'false')
  assert.equal(texts(tree).includes('<system-reminder>内部提示</system-reminder>'), false, '默认收起时不显示注入正文')
  sysHead.props.onClick()
  tree = app.render()
  assert.ok(texts(tree).includes('<system-reminder>内部提示</system-reminder>'), '点开后显示注入正文')
  const notifyHead = byClass(tree, (c) => c.includes('stw-notify-head'))[0]
  assert.ok(notifyHead, '详细模式显示自动通知折叠条')
  assert.equal(notifyHead.props['aria-expanded'], 'false', '自动通知默认收起')
})

test('0.3.8 客户端：滚动定位纯函数（距底阈值 48px）', () => {
  const { isChatAtBottom, chatDistanceToBottom, chatAutoScroll, CHAT_BOTTOM_THRESHOLD } = loadClient().internals
  assert.equal(CHAT_BOTTOM_THRESHOLD, 48)
  assert.equal(chatDistanceToBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 500 }), 0)
  assert.equal(isChatAtBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 500 }), true)
  assert.equal(isChatAtBottom({ scrollHeight: 1000, scrollTop: 100, clientHeight: 500 }), false)
  // 边界：距底正好 48 算在底部，49 不算
  assert.equal(isChatAtBottom({ scrollHeight: 1048, scrollTop: 500, clientHeight: 500 }), true)
  assert.equal(isChatAtBottom({ scrollHeight: 1049, scrollTop: 500, clientHeight: 500 }), false)
  // 内容不足一屏 / 空元素 → 视为在底部
  assert.equal(isChatAtBottom({ scrollHeight: 300, scrollTop: 0, clientHeight: 500 }), true)
  assert.equal(isChatAtBottom(null), true)
  // 滚动策略：强制或原本在底部才自动滚，中间阅读不打扰
  assert.equal(chatAutoScroll(true, false), true)
  assert.equal(chatAutoScroll(false, false), false)
  assert.equal(chatAutoScroll(false, true), true)
})

test('0.3.8 客户端：对话滚动容器挂 ref 与 onScroll，滚轮决定是否跟随', () => {
  const app = openStewardChat()
  const tree = app.render()
  const body = byClass(tree, (c) => c === 'stw-detail-body')[0]
  assert.ok(body, '应有对话滚动容器')
  assert.ok(body.props.ref, '滚动容器应挂 ref')
  assert.equal(typeof body.props.onScroll, 'function', '滚动容器应有 onScroll')
  // 模拟容器：滚到底部 → stick=true；滚到中间 → stick=false
  const el = { scrollHeight: 1200, scrollTop: 700, clientHeight: 500 }
  app.refs.chatBody().current = el
  body.props.onScroll({ currentTarget: el })
  assert.equal(app.refs.chatStick().current, true, '在底部时跟随')
  el.scrollTop = 200
  body.props.onScroll({ currentTarget: el })
  assert.equal(app.refs.chatStick().current, false, '滚到中间阅读时不跟随')
  el.scrollTop = 700
  body.props.onScroll({ currentTarget: el })
  assert.equal(app.refs.chatStick().current, true, '滚回底部恢复跟随')
})

test('0.3.8 客户端：用户发送消息时强制滚到底部（即使之前在中间阅读）', async () => {
  const app = openStewardChat()
  let tree = app.render()
  const body = byClass(tree, (c) => c === 'stw-detail-body')[0]
  const el = { scrollHeight: 1200, scrollTop: 100, clientHeight: 500 }
  app.refs.chatBody().current = el
  body.props.onScroll({ currentTarget: el })
  assert.equal(app.refs.chatStick().current, false, '先在中间阅读')
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, value: null }) })
  try {
    app.set(15, '发一句新话')
    tree = app.render()
    const send = byType(tree, 'button').find((node) => texts(node).join('') === '发送')
    assert.ok(send, '应有发送按钮')
    send.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(el.scrollTop, el.scrollHeight, '发送时滚动容器直接置底')
    assert.equal(app.refs.chatStick().current, true, '发送后恢复跟随')
    assert.equal(app.refs.chatForce().current, false, '到底后清掉强制标记')
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = previousFetch
  }
})

test('0.3.8 客户端：切换会话时强制定位到底部并重置跟随', () => {
  const app = openStewardChat()
  let tree = app.render()
  app.refs.chatStick().current = false
  const side = byClass(tree, (c) => c === 'stw-side')[0]
  const items = byClass(side, (c) => c.split(/\s+/).includes('stw-side-item'))
  items[1].props.onClick()
  assert.equal(app.refs.chatForce().current, true, '切会话后下一次渲染强制定位')
  assert.equal(app.refs.chatStick().current, true)
})

test('0.3.8 客户端：侧栏管家条目红点——有未读时亮起，点开后熄灭', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  let tree = app.render()
  assert.equal(byClass(tree, (c) => c === 'stw-side-unread').length, 0, '初始没有红点')
  // 模拟检测到管家有新回复
  app.set(54, true)
  tree = app.render()
  const red = byClass(tree, (c) => c === 'stw-side-unread')
  assert.equal(red.length, 1, '红点只出现在管家条目上')
  assert.equal(red[0].props.role, 'status')
  assert.equal(red[0].props.title, '有新消息')
  assert.equal(red[0].props['aria-label'], '有新消息')
  const side = byClass(tree, (c) => c === 'stw-side')[0]
  const items = byClass(side, (c) => c.split(/\s+/).includes('stw-side-item'))
  assert.equal(byClass(items[0], (c) => c === 'stw-side-unread').length, 1, '管家条目带红点')
  assert.equal(byClass(items[1], (c) => c === 'stw-side-unread').length, 0, '其它会话不带红点')
  // 点开管家条目 → 红点熄灭
  items[0].props.onClick()
  tree = app.render()
  assert.equal(app.store()[54], false, '看过后清除未读')
  assert.equal(byClass(tree, (c) => c === 'stw-side-unread').length, 0, '红点消失')
})

test('0.3.8 客户端：只看其它会话时不熄灭管家红点；切到对话页才熄灭', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.set(54, true)
  let tree = app.render()
  const side = byClass(tree, (c) => c === 'stw-side')[0]
  const items = byClass(side, (c) => c.split(/\s+/).includes('stw-side-item'))
  items[1].props.onClick()
  assert.equal(app.store()[54], true, '点其它会话不熄灭管家红点')
  // 选中管家后切到对话标签页
  app.set(5, STEWARD)
  app.set(34, 'chat')
  tree = app.render()
  const chatTab = byType(tree, 'button').find((node) => node.props && node.props.role === 'tab' && texts(node).join('') === '对话')
  assert.ok(chatTab, '应有对话标签')
  chatTab.props.onClick()
  assert.equal(app.store()[54], false, '切到对话页看管家后红点熄灭')
})

test('0.3.8 客户端：未读判定纯函数与回复签名', () => {
  const { lastAssistantSignature, stewardUnreadState } = loadClient().internals
  const d1 = { sessionId: STEWARD, transcript: [{ turn: 2, blocks: [{ kind: 'user', text: '问' }, { kind: 'assistant', text: '回话一' }] }] }
  const d2 = { sessionId: STEWARD, transcript: [{ turn: 3, blocks: [{ kind: 'assistant', text: '回话二' }] }] }
  const d3 = { sessionId: STEWARD, transcript: [{ turn: 2, blocks: [{ kind: 'user', text: '问' }] }] }
  const s1 = lastAssistantSignature(d1)
  const s2 = lastAssistantSignature(d2)
  assert.ok(s1 && s2 && s1 !== s2, '不同回复签名不同')
  assert.equal(lastAssistantSignature(d3), '', '没有管家回复时签名为空')
  assert.equal(lastAssistantSignature(null), '')
  // 同一回复稳定
  assert.equal(lastAssistantSignature(d1), s1)
  assert.equal(stewardUnreadState('', 'sig'), 'baseline', '首次只记基线')
  assert.equal(stewardUnreadState('sig', ''), 'none', '没有回复不亮')
  assert.equal(stewardUnreadState('sig', 'sig'), 'seen')
  assert.equal(stewardUnreadState('sig1', 'sig2'), 'unread')
})
