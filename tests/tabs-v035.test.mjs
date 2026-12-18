// 0.3.5 客户端：五标签页 / 对话页只留对话 / 设置页收纳元信息 / 往来挂到管家气泡。
// 用 React stub 渲染 PanelApp，不跑 effects、不连宿主。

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
  try {
    ;(0, eval)(source)
  } finally {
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
    uiWorkspace: { openSession: () => {} },
    get: () => undefined,
  }
  const plugin = mod.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require: ' + name) })
  plugin.apply(ctx)
  const internals = globalThis.__stewardInternals
  const render = () => { index = 0; return internals.PanelApp() }
  const set = (at, value) => setters[at](value)
  return { render, set, internals, store: () => store }
}

const SNAPSHOT = {
  rows: [
    { sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true, cwd: 'D:\\proj', model: { provider: 'deepseek', model: 'chat' } },
    { sessionId: CHILD, display: '小Y 下的常用会话', status: 'needs-you', pendingQuestions: 1 },
  ],
  stewardId: STEWARD,
  settings: { stewardAvatar: 'https://example.com/avatar.png' },
  stewardOutline: '压测完成，等待发布',
  suggestions: [],
  suggestPool: [],
  shares: [{ shareId: 'sh-1', sessionMode: 'view', link: 'https://example.com/s/1' }],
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
    { turn: 1, blocks: [{ kind: 'user', text: '帮我发一条' }, { kind: 'assistant', text: '已经发过去了。' }] },
    { turn: 2, blocks: [{ kind: 'user', text: '谢谢' }, { kind: 'assistant', text: '不客气。' }] },
  ],
  attention: [],
  outline: { revision: 2, outline: '已发完，等结果', generatedAt: '2026-01-01T00:00:00.000Z', generatedBy: 'manual' },
  interactions: [{
    sessionId: CHILD,
    display: '小Y 下的常用会话',
    sent: [{ action: 'ask', text: 'nihao', mode: 'queue', at: 1, seq: 1, failed: false, turn: 1 }],
    reply: { text: '子会话回了', at: 2, seq: 2, turn: 1 },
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

function panel(tree, id) {
  return byClass(tree, (c) => c.includes('stw-tabpanel')).find((node) => node.props['data-tab'] === id)
}

test('0.3.5 客户端：对话页只保留聊天与发送框，元信息/提纲/头像/模型都不在对话页', () => {
  const app = openStewardDetail()
  const chat = panel(app.render(), 'chat')
  assert.ok(chat, '应有对话面板')
  const all = texts(chat)
  assert.ok(all.includes('帮我发一条') && all.includes('谢谢'), '对话内容应在对话页')
  assert.ok(byType(chat, 'textarea').some((node) => String(node.props.className).includes('stw-composer-input')), '发送框留在对话页')
  assert.equal(all.some((line) => line === '总管家提纲' || line.includes('保存提纲')), false, '提纲不在对话页')
  assert.equal(all.some((line) => line.includes('总管家头像')), false, '头像设置不在对话页')
  assert.equal(all.some((line) => line.includes('设为总管家') || line.includes('取消总管家')), false, '会话操作不在对话页')
  assert.equal(all.some((line) => line.includes('D:\\proj')), false, '元信息（cwd）不在对话页')
  // 对话页也不再常驻「暂无待处理」的空区块
  assert.equal(all.some((line) => line === '待你拍板' || line.includes('暂无待处理')), false, '没有待答时不占位')
})

test('0.3.5 客户端：设置页收纳会话操作、元信息、头像、提纲与模型', () => {
  const app = openStewardDetail()
  const settings = panel(app.render(), 'settings')
  assert.ok(settings, '应有设置面板')
  const all = texts(settings)
  assert.ok(all.some((line) => line.includes('会话设置')), '设置页标题')
  assert.ok(all.some((line) => line.includes('D:\\proj')), '元信息 cwd 在设置页')
  assert.ok(all.includes('总管家头像'), '头像设置')
  assert.ok(all.some((line) => line.startsWith('提纲（')), '提纲设置')
  assert.ok(all.some((line) => line.includes('v2')), '已保存的提纲版本信息应显示')
  assert.ok(all.some((line) => line.includes('设为总管家') || line.includes('取消总管家')), '会话操作在设置页')
  assert.ok(byType(settings, 'textarea').some((node) => String(node.props['aria-label']).startsWith('提纲（')), '提纲编辑框')
  assert.ok(byType(settings, 'button').some((node) => texts(node).includes('切换模型')), '模型切换入口在设置页')
})

test('0.3.5 客户端：更多页承载分享列表、建议与手动添加，不再顶掉页面', () => {
  const app = openStewardDetail()
  const more = panel(app.render(), 'more')
  assert.ok(more, '应有更多面板')
  const all = texts(more)
  assert.ok(all.includes('现有链接'), '分享列表在更多页')
  assert.ok(all.some((line) => line.includes('sh-1')), '分享条目')
  assert.ok(all.some((line) => line.includes('手动添加') || line.includes('添加会话')), '手动添加在更多页')
  assert.ok(all.some((line) => line.includes('导出总览图')), '导出在更多页')
})

test('0.3.5 客户端：往来卡片挂在触发它的那一轮管家气泡里', () => {
  const app = openStewardDetail()
  const chat = panel(app.render(), 'chat')
  const turns = byClass(chat, (c) => c === 'stw-turn')
  assert.equal(turns.length, 2)
  const t1 = turns.find((node) => node.props['data-turn-key'] === 't1')
  const t2 = turns.find((node) => node.props['data-turn-key'] === 't2')
  assert.ok(t1 && t2)
  assert.equal(byClass(t1, (c) => c.includes('stw-interaction-head')).length, 1, '第 1 轮有触发 → 挂一张卡片')
  assert.equal(byClass(t2, (c) => c.includes('stw-interaction-head')).length, 0, '第 2 轮没有触发 → 没有卡片')
  const assistantBubble = byClass(t1, (c) => c.includes('stw-msg-assistant'))[0]
  assert.ok(assistantBubble, '第 1 轮应有管家气泡')
  assert.ok(byClass(assistantBubble, (c) => c.includes('stw-interaction-head')).length === 1, '卡片要在管家气泡内部')
  assert.equal(byClass(chat, (c) => c.includes('stw-interactions') && c.includes('stw-block')).length, 0, '不应再单独成块')
  // 卡片默认收起，展开后能看到发送内容与返回
  const head = byClass(assistantBubble, (c) => c.includes('stw-interaction-head'))[0]
  assert.equal(texts(chat).includes('nihao'), false, '默认收起，不把往来内容直接铺开')
  head.props.onClick()
  const after = panel(app.render(), 'chat')
  const all = texts(after)
  assert.ok(all.includes('nihao'), '展开后显示发送内容')
  assert.ok(all.includes('子会话回了'), '展开后显示子会话返回')
})

test('0.3.5 客户端：旧数据没有 turn 时，往来挂到最新一轮管家气泡', () => {
  const app = openStewardDetail()
  app.set(6, {
    ...DETAIL,
    interactions: [{
      sessionId: CHILD,
      display: '小Y 下的常用会话',
      sent: [{ action: 'ask', text: '老数据', mode: 'queue', at: 1, seq: 1, failed: false }],
      reply: null,
    }],
  })
  const turns = byClass(panel(app.render(), 'chat'), (c) => c === 'stw-turn')
  assert.equal(byClass(turns[0], (c) => c.includes('stw-interaction-head')).length, 0, '旧数据不挂旧轮')
  assert.equal(byClass(turns[1], (c) => c.includes('stw-interaction-head')).length, 1, '旧数据挂最新可见轮')
})

test('0.3.5 客户端：空选中时 更多/设置 页给出空态与去列表的按钮', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  const tree = app.render()
  const settings = panel(tree, 'settings')
  const all = texts(settings)
  assert.ok(all.some((line) => line.includes('先在「列表」里点一张会话卡片')), '设置页空态提示')
  const more = texts(panel(tree, 'more'))
  assert.ok(more.includes('现有链接') || more.some((line) => line.includes('手动添加')), '更多页不依赖选中会话')
})

test('0.3.5 客户端：样式改为细下划线标签与无边框轻气泡', () => {
  const app = openStewardDetail()
  const { CSS } = app.internals
  assert.ok(String(CSS).includes('.stw-tab{') && /border-bottom:2px solid transparent/.test(String(CSS)), '标签用细下划线')
  assert.ok(/\.stw-tab-active\{[^}]*border-bottom-color:var\(--dsw-alias-brand-primary\)/.test(String(CSS)), '激活标签下划线用主题色')
  assert.ok(/\.stw-msg-assistant\{[^}]*background:transparent[^}]*border:0/.test(String(CSS)), '管家气泡透明无边框')
  assert.ok(/\.stw-msg-user\{[^}]*background:var\(--stw-active\)/.test(String(CSS)), '用户气泡浅色')
})
