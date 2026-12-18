// 0.3.9 客户端：
// 1) 汇总表状态 / 活跃时间两列与突出样式（needs-you / working 整行、活跃度分档）。
// 2) 「更多」页总览图位置 + 一键打开 / 打开所在文件夹按钮，调 overview.open。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')
const STEWARD = 'session-steward'
const CHILD = 'session-child'
const OVERVIEW_PATH = 'C:\\Users\\30508\\.dsh\\state\\dsh-steward\\overview\\overview-2026-12-17T07-04-33.png'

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
    uiWorkspace: { openSession: () => {} },
    get: () => undefined,
  }
  const plugin = mod.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require: ' + name) })
  plugin.apply(ctx)
  const internals = globalThis.__stewardInternals
  const render = () => { index = 0; return internals.PanelApp() }
  return { render, set: (at, value) => setters[at](value), internals }
}

const RECENT = Date.now() - 60 * 1000
const SNAPSHOT = {
  rows: [
    { sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true },
    { sessionId: CHILD, display: '小Y 下的常用会话', status: 'needs-you', pendingQuestions: 1 },
  ],
  stewardId: STEWARD,
  settings: {
    stewardAvatar: '',
    lastOverview: { path: OVERVIEW_PATH, format: 'png', at: '2026-12-17T07:04:33.000Z' },
  },
  stewardOutline: '',
  suggestions: [],
  suggestPool: [],
  shares: [],
  sharesError: null,
  shareCapability: { available: true },
  cursor: 'c-1',
}

const SUMMARY = {
  count: 2,
  rows: [
    { sessionId: STEWARD, display: '管家总仓', status: 'working', updatedAt: RECENT, situation: '正在汇总', decisions: '无', acceptance: '无' },
    { sessionId: CHILD, display: '小Y 下的常用会话', status: 'needs-you', updatedAt: RECENT - 3 * 3600 * 1000, situation: '已更新 README', decisions: '要不要提交？', acceptance: '等确认发布' },
  ],
  generatedAt: '2026-12-17T07:00:00.000Z',
}

function panel(tree, id) {
  return byClass(tree, (c) => c.includes('stw-tabpanel')).find((node) => node.props['data-tab'] === id)
}

test('0.3.9 客户端：汇总表新增状态与活跃时间列，按状态突出整行', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.set(50, SUMMARY)
  const tree = app.render()
  const summary = panel(tree, 'summary')
  const heads = byType(summary, 'th').map((node) => texts(node).join(''))
  assert.deepEqual(heads, ['会话', '状态', '活跃时间', '大致情况', '待拍板', '待验收'])
  const rows = byClass(summary, (c) => c.split(/\s+/).includes('stw-tr'))
  assert.equal(rows.length, 2)
  // 状态徽标在状态列（中文文案）
  assert.ok(texts(summary).includes('进行中'))
  assert.ok(texts(summary).includes('等你拍板'))
  // 活跃时间：最近的在 10 分钟内 → 绿点 hot；3 小时前 → cool
  assert.equal(byClass(rows[0], (c) => c.split(/\s+/).includes('stw-act-hot')).length, 1, '最近活跃高亮 hot')
  assert.equal(byClass(rows[1], (c) => c.split(/\s+/).includes('stw-act-cool')).length, 1, '3 小时前是 cool')
  // 整行按状态突出：working 黄、needs-you 红
  assert.ok(rows[0].props.className.includes('stw-tr-working'))
  assert.ok(rows[1].props.className.includes('stw-tr-needs'))
  // 行内活跃时间有 title 里的完整时间
  const act = byClass(rows[0], (c) => c.split(/\s+/).includes('stw-activity'))[0]
  assert.ok(act && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(act.props.title || ''), 'title 带完整本地时间')
  // 行上不再重复状态徽标（只在状态列）
  assert.equal(byClass(rows[1], (c) => c.split(/\s+/).includes('stw-badge')).length, 1)
})

test('0.3.9 客户端：活跃度分档与缺失值纯函数', () => {
  const { activeHeat } = loadClient().internals
  const now = 1_700_000_000_000
  assert.equal(activeHeat(now - 5 * 60 * 1000, now), 'hot')
  assert.equal(activeHeat(now - 10 * 60 * 1000, now), 'warm')
  assert.equal(activeHeat(now - 59 * 60 * 1000, now), 'warm')
  assert.equal(activeHeat(now - 60 * 60 * 1000, now), 'cool')
  assert.equal(activeHeat(null, now), 'none')
  assert.equal(activeHeat(0, now), 'none')
  // 缺活跃时间的行显示「—」且不带 hot/warm 圆点
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.set(50, { ...SUMMARY, rows: [{ ...SUMMARY.rows[0], updatedAt: null }] })
  const tree = app.render()
  const row = byClass(panel(tree, 'summary'), (c) => c.split(/\s+/).includes('stw-tr'))[0]
  assert.equal(byClass(row, (c) => c.split(/\s+/).includes('stw-act-none')).length, 1, '缺时间用 none 档')
  assert.ok(texts(row).includes('—'), '缺时间显示「—」')
})

test('0.3.9 客户端：更多页显示最近总览图路径，提供一键打开与打开所在文件夹', async () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.set(34, 'more')
  let tree = app.render()
  const more = panel(tree, 'more')
  assert.ok(texts(more).some((line) => line.includes(OVERVIEW_PATH)), '显示最近总览图路径')
  const buttons = byType(more, 'button')
  const openBtn = buttons.find((node) => texts(node).join('') === '打开总览图')
  const folderBtn = buttons.find((node) => texts(node).join('') === '打开所在文件夹')
  assert.ok(openBtn, '有一键打开总览图按钮')
  assert.ok(folderBtn, '有打开所在文件夹按钮')

  const calls = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (_url, options) => {
    const payload = JSON.parse(options.body)
    calls.push(payload)
    return { ok: true, json: async () => ({ ok: true, value: { opened: true, path: OVERVIEW_PATH, action: payload.body.action } }) }
  }
  try {
    openBtn.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 10))
    folderBtn.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 10))
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = previousFetch
  }
  const opens = calls.filter((item) => item.op === 'overview.open')
  assert.equal(opens.length, 2, '两次点击各调一次 overview.open')
  assert.equal(opens[0].body.action, 'open')
  assert.equal(opens[0].body.path, OVERVIEW_PATH, '带上最近总览图路径')
  assert.equal(opens[1].body.action, 'reveal')
  tree = app.render()
  assert.ok(texts(tree).some((line) => line.includes('已打开')), '成功后给出提示')
})

test('0.3.9 客户端：没生成过总览图时提示，不显示打开按钮', () => {
  const app = loadClient()
  app.render()
  app.set(0, { ...SNAPSHOT, settings: { stewardAvatar: '' } })
  app.set(34, 'more')
  const tree = app.render()
  const more = panel(tree, 'more')
  assert.ok(texts(more).some((line) => line.includes('还没有生成过总览图')))
  assert.equal(byType(more, 'button').some((node) => texts(node).join('') === '打开总览图'), false, '没有文件时不显示打开按钮')
})

test('0.3.9 客户端：overview.open 失败时显示可读错误', async () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.set(34, 'more')
  let tree = app.render()
  const openBtn = byType(panel(tree, 'more'), 'button').find((node) => texts(node).join('') === '打开总览图')
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: false, error: { code: 'steward/overview-missing', message: '总览文件不存在：x' } }) })
  try {
    openBtn.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 10))
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = previousFetch
  }
  tree = app.render()
  const all = texts(tree)
  assert.ok(all.some((line) => line.includes('打开总览图失败') && line.includes('总览文件不存在')), '给出可读失败原因')
})
