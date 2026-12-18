// 0.3.6：自动通知折叠提示条 + 跨轮往来不消失。
// 后端：buildDetail 把插件发出的 [自动通知] 归成 auto-notify 块（默认折叠、不是 user）；
//        collectInteractions 返回窗口内每一轮的触发（按 turn 归组），不再只取最新一轮。
// 客户端：auto-notify 渲染成居中的折叠提示条，简洁模式也可见；旧轮往来卡片在新增轮次后仍挂在原轮。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildDetail } from '../dsh-steward/lib/observe.js'
import { createCtxStub } from './helpers.mjs'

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
    uiWorkspace: { openSession: () => {} },
    get: () => undefined,
  }
  const plugin = mod.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require: ' + name) })
  plugin.apply(ctx)
  const internals = globalThis.__stewardInternals
  const render = () => { index = 0; return internals.PanelApp() }
  return { render, set: (at, value) => setters[at](value), internals, store: () => store }
}

const NOTICE = [
  '[自动通知] 1 个子会话刚刚完成了一轮，请查看并总结进展。',
  '需要细节时用 steward_detail 读会话内容；已经总结过就不必重复打扰用户。',
  `- 小Y（${CHILD}）`,
  '  最后回复：已更新 README。',
].join('\n')

function ctxWithEvents(events) {
  return createCtxStub({
    sessionQuery: { observeSession: async () => ({ events, dispose: () => {} }) },
    sessionController: { state: async () => null, projections: async () => ({ values: {} }) },
  })
}

test('0.3.6 后端：插件发出的 [自动通知] 单独归类为 auto-notify，默认折叠，不当用户消息', async () => {
  const events = [
    { type: 'turn/start', data: { turn: 1 }, time: 100 },
    { type: 'user/message', data: { source: { kind: 'user', rpcId: 'steward-auto-abc' }, content: [{ type: 'text', text: NOTICE }] }, time: 101 },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '收到，我去看看。' }] } }, time: 102 },
    { type: 'turn/end', data: { turn: 1 }, time: 103 },
  ]
  const detail = await buildDetail(ctxWithEvents(events), 'sess-1', { turns: 6 })
  const blocks = detail.transcript[0].blocks
  const notify = blocks.find((block) => block.kind === 'auto-notify')
  assert.ok(notify, '应识别出 auto-notify 块')
  assert.equal(notify.collapsed, true, '自动通知默认折叠')
  assert.equal(notify.text, NOTICE, '折叠不丢原文')
  assert.equal(blocks.some((block) => block.kind === 'user'), false, '不应再当成用户消息')
  assert.equal(detail.text.includes('👤'), false, '兼容文本里不把自动通知标成用户发言')
})

test('0.3.6 后端：没有 source 标记但以 [自动通知] 开头的老数据也能识别', async () => {
  const events = [
    { type: 'user/message', data: { content: [{ type: 'text', text: NOTICE }] }, time: 101 },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好的。' }] } }, time: 102 },
  ]
  const detail = await buildDetail(ctxWithEvents(events), 'sess-1', { turns: 6 })
  const blocks = detail.transcript[0].blocks
  assert.ok(blocks.some((block) => block.kind === 'auto-notify'))
  assert.equal(blocks.some((block) => block.kind === 'user'), false)
})

const SNAPSHOT = {
  rows: [
    { sessionId: STEWARD, display: '总管家', status: 'working', pinned: true },
    { sessionId: CHILD, display: '小Y 下的常用会话', status: 'idle' },
  ],
  stewardId: STEWARD,
  settings: {},
  suggestions: [],
  suggestPool: [],
  shares: [],
  sharesError: null,
  shareCapability: { available: true },
  cursor: 'c-1',
}

function detailWith(interactions, extraTurns) {
  return {
    sessionId: STEWARD,
    totalTurns: 3,
    turns: [1, 2, 3],
    includeTools: false,
    truncated: false,
    text: '',
    transcript: [
      { turn: 1, blocks: [{ kind: 'user', text: '帮我问一下' }, { kind: 'assistant', text: '已经问了。' }] },
      { turn: 2, blocks: [{ kind: 'assistant', text: '收到通知。' }] },
      ...(extraTurns || []),
    ],
    attention: [],
    outline: null,
    interactions,
  }
}

function openDetail(detail) {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.render()
  app.set(5, STEWARD)
  app.set(6, detail)
  return app
}

function panel(tree, id) {
  return byClass(tree, (c) => c.includes('stw-tabpanel')).find((node) => node.props['data-tab'] === id)
}

test('0.3.6 客户端：自动通知渲染为居中折叠提示条，不平铺、不靠左靠右，点开看原文', () => {
  const detail = detailWith([])
  detail.transcript.unshift({
    turn: 0,
    blocks: [
      { kind: 'auto-notify', text: NOTICE, collapsed: true },
      { kind: 'assistant', text: '收到。' },
    ],
  })
  const app = openDetail(detail)
  const chat = panel(app.render(), 'chat')
  const all = texts(chat)
  assert.ok(all.some((line) => line.includes('个子会话完成了任务')), '默认折叠只显示一行摘要')
  assert.ok(all.includes('收到。'), '摘要行不是通知原文')
  assert.equal(all.includes(NOTICE), false, '默认不铺开通知原文')
  assert.equal(byClass(chat, (c) => c === 'stw-notify').length, 1, '有通知折叠块')
  assert.equal(byClass(chat, (c) => c.includes('stw-msg-user') && texts(c).includes(NOTICE)).length, 0, '通知原文不放进用户气泡')
  const head = byClass(chat, (c) => c.includes('stw-notify-head'))[0]
  assert.equal(head.props['aria-expanded'], 'false')
  head.props.onClick()
  const after = texts(panel(app.render(), 'chat'))
  assert.ok(after.includes(NOTICE), '展开后显示通知原文')
})

test('0.3.6 客户端：简洁模式下通知折叠条仍然显示，工具块仍隐藏', () => {
  const detail = detailWith([])
  detail.transcript.unshift({
    turn: 0,
    blocks: [
      { kind: 'auto-notify', text: NOTICE, collapsed: true },
      { kind: 'tool', text: 'steward_detail(...)' },
      { kind: 'assistant', text: '收到。' },
    ],
  })
  const app = openDetail(detail)
  const chat = panel(app.render(), 'chat')
  const all = texts(chat)
  assert.ok(all.some((line) => line.includes('个子会话完成了任务')), '简洁模式也看到通知摘要')
  assert.equal(all.some((line) => line.includes('steward_detail(')), false, '简洁模式仍隐藏工具块')
  // 切到详细模式后工具块出现
  const fullBtn = byClass(chat, (c) => c.includes('stw-mode-btn')).find((node) => texts(node).includes('详细'))
  assert.ok(fullBtn, '应有「详细」切换按钮')
  fullBtn.props.onClick()
  const detailed = texts(panel(app.render(), 'chat'))
  assert.ok(detailed.some((line) => line.includes('steward_detail(')), '详细模式显示工具块')
})

test('0.3.6 客户端：每轮往来各挂各的管家气泡，新通知轮不会顶掉旧卡片', () => {
  const detail = detailWith([
    { sessionId: CHILD, display: '小Y 下的常用会话', turn: 1, sent: [{ action: 'ask', text: '旧问题', at: 1, seq: 1, failed: false, turn: 1 }], reply: { text: '旧回复', at: 2, seq: 2 } },
    { sessionId: CHILD, display: '小Y 下的常用会话', turn: 3, sent: [{ action: 'ask', text: '新问题', at: 3, seq: 3, failed: false, turn: 3 }], reply: null },
  ], [{ turn: 3, blocks: [{ kind: 'user', text: '再问一次' }, { kind: 'assistant', text: '又问了。' }] }])
  const app = openDetail(detail)
  const chat = panel(app.render(), 'chat')
  const turns = byClass(chat, (c) => c === 'stw-turn')
  const t1 = turns.find((node) => node.props['data-turn-key'] === 't1')
  const t2 = turns.find((node) => node.props['data-turn-key'] === 't2')
  const t3 = turns.find((node) => node.props['data-turn-key'] === 't3')
  assert.ok(t1 && t2 && t3)
  assert.equal(byClass(t1, (c) => c.includes('stw-interaction-head')).length, 1, '第 1 轮仍有往来卡片')
  assert.equal(byClass(t2, (c) => c.includes('stw-interaction-head')).length, 0, '普通通知轮没有卡片')
  assert.equal(byClass(t3, (c) => c.includes('stw-interaction-head')).length, 1, '第 3 轮有自己的卡片')
  // 旧卡片里的发送内容仍在
  const t1Head = byClass(t1, (c) => c.includes('stw-interaction-head'))[0]
  t1Head.props.onClick()
  const all = texts(panel(app.render(), 'chat'))
  assert.ok(all.includes('旧问题'), '旧轮卡片展开后仍能看到当年发的内容')
  assert.ok(all.includes('旧回复'))
})
