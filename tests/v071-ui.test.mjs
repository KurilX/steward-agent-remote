// 0.7.1 回归锁：置顶/总管家优先排序、总管家及助手固定分组、
// 条目操作子面板、无助手拒接长任务的提示词、飞书长选项按钮与提问卡展开。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { activityOrder, liveRows } from '../dsh-steward/lib/activity.js'
import { buildQuestionCards, buildQuestionButtons, buildDetailButtons, compactCard, clipButtonText } from '../dsh-steward/lib/feishu.js'
import { stewardPromptFor } from '../dsh-steward/index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')
const STEWARD = 'session-steward'
const HELPER = 'session-helper'
const OTHER = 'session-other'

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

function findByText(nodes, text) {
  return nodes.find((node) => texts(node).includes(text))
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
    { sessionId: OTHER, display: '忙会话', status: 'working', updatedAt: 1730000300000 },
    { sessionId: STEWARD, display: '总管家', status: 'idle', updatedAt: 1730000000000 },
    { sessionId: HELPER, display: '助手', status: 'idle', pinned: true, tag: '管家助手', updatedAt: 1730000100000 },
  ],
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

function openPanel() {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  return app
}

test('0.7.1 排序：置顶压过活跃状态，总管家永远在顶层第一行', () => {
  const rows = [
    { sessionId: 'busy', status: 'working', updatedAt: 100 },
    { sessionId: 'pinned', status: 'idle', pinned: true, updatedAt: 10 },
    { sessionId: 'idle', status: 'idle', updatedAt: 50 },
  ]
  const order = rows.slice().sort(activityOrder).map((r) => r.sessionId)
  assert.deepEqual(order, ['pinned', 'busy', 'idle'])

  const live = liveRows(rows.map((r) => ({ ...r })), { settings: { stewardId: 'pinned' } })
  assert.equal(live[0].sessionId, 'pinned', '总管家行永远在最前')

  const unsorted = [
    { sessionId: 'busy', status: 'working', updatedAt: 100 },
    { sessionId: 'steward', status: 'idle', updatedAt: 1 },
  ]
  assert.equal(liveRows(unsorted.map((r) => ({ ...r })), { settings: { stewardId: 'steward' } })[0].sessionId, 'steward')
})

test('0.7.1 客户端 mergeSnapshot 同步排序：总管家 > 置顶 > 活跃状态', () => {
  const { internals } = loadClient()
  const merged = internals.mergeSnapshot(
    { stewardId: STEWARD, rows: [] },
    {
      cursor: 'c-2',
      items: [
        { sessionId: OTHER, status: 'working', updatedAt: 900 },
        { sessionId: HELPER, status: 'idle', pinned: true, updatedAt: 100 },
        { sessionId: STEWARD, status: 'idle', updatedAt: 1 },
      ],
    },
  )
  assert.deepEqual(merged.rows.map((r) => r.sessionId), [STEWARD, HELPER, OTHER])

  const full = internals.mergeSnapshot(null, {
    stewardId: STEWARD,
    rows: [
      { sessionId: OTHER, status: 'working', updatedAt: 900 },
      { sessionId: STEWARD, status: 'idle', updatedAt: 1 },
    ],
  })
  assert.equal(full.rows[0].sessionId, STEWARD, '全量快照也要保证总管家在最前')
})

test('0.7.1 分组：总管家及助手固定在最顶，总管家不再落进未分组', () => {
  const app = openPanel()
  const tree = app.render()
  const sections = byClass(tree, (c) => c.split(/\s+/).includes('stw-tag-section'))
  const firstSummary = byType(sections[0], 'summary')[0]
  assert.ok(texts(firstSummary).join('').includes('总管家及助手'), '第一个分组应是总管家及助手')
  assert.ok(texts(sections[0]).includes('总管家'))
  assert.ok(texts(sections[0]).includes('助手'))
  const ungrouped = sections.find((node) => byType(node, 'summary').some((s) => texts(s).join('').startsWith('未分组')))
  if (ungrouped) {
    assert.equal(texts(ungrouped).includes('总管家'), false, '总管家不应出现在未分组')
    assert.equal(texts(ungrouped).includes('助手'), false, '管家助手不应出现在未分组')
  }
  const pinnedSection = sections.find((node) => byType(node, 'summary').some((s) => texts(s).join('').startsWith('置顶')))
  assert.equal(pinnedSection, undefined, '已归入总管家及助手的置顶助手不再单列一份')
  // 侧栏顺序同样把总管家和置顶助手放在忙会话之前
  const items = byClass(tree, (c) => c.split(/\s+/).includes('stw-side-item'))
  assert.ok(texts(items[0]).join(' ').includes('总管家'))
  assert.ok(texts(items[1]).join(' ').includes('助手'))
  assert.ok(texts(items[2]).join(' ').includes('忙会话'))
})

test('0.7.1 操作子面板：重命名与移出常用在同一面板，移出为危险红色按钮', () => {
  const app = openPanel()
  const tree = app.render()
  const pencil = byClass(tree, (c) => c === 'stw-edit-title')[0]
  assert.ok(pencil, '侧栏应保留条目操作按钮')
  pencil.props.onClick()
  let dialog = byClass(app.render(), (c) => c === 'stw-dialog')[0]
  assert.ok(dialog, '应打开操作子面板')
  const rename = findByText(byType(dialog, 'button'), '重命名')
  const unwatch = findByText(byType(dialog, 'button'), '移出常用')
  assert.ok(rename, '应有重命名入口')
  assert.ok(unwatch, '应有移出常用入口')
  assert.ok(String(unwatch.props.className).includes('stw-btn-danger'), '移出常用应为危险红色按钮')
  rename.props.onClick()
  dialog = byClass(app.render(), (c) => c === 'stw-dialog')[0]
  assert.ok(byType(dialog, 'input').length >= 1, '点重命名进入重命名弹层')

  // 侧栏再开一次并点移出常用 → 应进入二次确认层，而不是直接移除
  const app2 = openPanel()
  const before = app2.render()
  byClass(before, (c) => c === 'stw-edit-title')[0].props.onClick()
  const menu = byClass(app2.render(), (c) => c === 'stw-dialog')[0]
  findByText(byType(menu, 'button'), '移出常用').props.onClick()
  const confirm = byClass(app2.render(), (c) => c === 'stw-dialog')[0]
  assert.ok(texts(confirm).join('').includes('常用名单'), '移出常用应先二次确认')
})

test('0.7.1 总管家提示词：无可用助手时拒接长任务并引导新建助理', () => {
  const prompt = stewardPromptFor({ stewardId: 's1', agentId: 's1' })
  assert.match(prompt, /不得自己亲历亲为/)
  assert.match(prompt, /没有空闲或工作区匹配的【管家助手】/)
  assert.match(prompt, /拒绝直接执行/)
  assert.match(prompt, /新建一个助理助手/)
  assert.match(prompt, /steward_create_session/)
  assert.match(prompt, /用户在面板或飞书确认/)
  assert.equal(stewardPromptFor({ stewardId: 's1', agentId: 'other' }), '', '非总管家会话不注入')
  assert.match(stewardPromptFor({ stewardId: null }), /总管家/)
})

test('0.7.1 飞书：长选项按钮改序号且回传完整标签，提问卡正文不折叠', () => {
  const longA = 'D:\\Program Files\\Projects\\work'
  const longB = 'E:\\Very Long Path\\Another Workspace Directory'
  const hit = {
    kind: 'question',
    callId: 'call-long',
    state: 'continued',
    text: '选一个目录',
    questions: [{ id: 'cwd', question: '用哪个工作区？', multiSelect: false, options: [{ label: longA }, { label: longB }] }],
  }
  const buttons = buildQuestionButtons('s-1', hit)
  const ans = buttons.filter((b) => b.value.a === 'ans')
  assert.equal(ans.length, 2)
  assert.equal(ans[0].label, '答 1', '超长路径用序号按钮')
  assert.equal(ans[1].label, '答 2')
  assert.deepEqual(ans[0].value.v, [longA], '按钮值仍回传完整标签')
  assert.deepEqual(ans[1].value.v, [longB])

  const cards = buildQuestionCards({ sessionId: 's-1', sessionName: '总管家', hit })
  const body = cards[0].elements.find((e) => e.tag === 'markdown').content
  assert.ok(body.includes(longA), '正文应完整列出第一个路径')
  assert.ok(body.includes(longB), '正文应完整列出第二个路径')
  assert.ok(body.includes('1. ') && body.includes('2. '), '正文选项带序号')

  const compact = compactCard(cards[0])
  assert.equal(compact._kind, undefined, '内部标记不进入卡片 JSON')
  assert.equal(compact.elements.some((e) => e.tag === 'collapsible_panel'), false, '提问卡不折叠选项')
  assert.ok(compact.elements.some((e) => e.tag === 'markdown' && e.content.includes(longA)))
  const actionTexts = compact.elements.filter((e) => e.tag === 'action').flatMap((e) => e.actions).map((b) => b.text.content)
  assert.ok(actionTexts.includes('答 1'))
  assert.ok(actionTexts.includes('答 2'))

  // 详情卡片的选项按钮也用同一规则，且不会超过按钮上限
  const detailButtons = buildDetailButtons({ sessionId: 's-1', attention: [hit] })
  assert.ok(detailButtons.some((b) => b.label === '答 1' && b.value.a === 'ans'))
})

test('0.7.1 飞书：按钮超长文案带省略号而不是静默截半', () => {
  const text = clipButtonText('答 D:\\Program Files\\Projects\\work\\very\\long\\path', 30)
  assert.ok(text.endsWith('…'), '截断应有省略号')
  assert.ok(text.length <= 30)
  assert.equal(clipButtonText('刷新', 30), '刷新')
})
