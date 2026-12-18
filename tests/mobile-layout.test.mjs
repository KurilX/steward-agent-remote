// 0.4.1：面板手机分辨率适配（CSS 断点与汇总表卡片化）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')
const STEWARD = 'session-steward'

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

function byClass(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const item of node) byClass(item, predicate, out); return out }
  if (node.props && predicate(String((node.props && node.props.className) || ''))) out.push(node)
  if (node.children) for (const child of node.children) byClass(child, predicate, out)
  return out
}

test('0.4.1 手机适配：有 <=600 与 <=420 断点，标签栏横向滚动、表格转卡片、弹层用 dvh', () => {
  const css = String(loadClient().internals.CSS)
  assert.ok(css.includes('@media (max-width:600px){'), '应有 <=600 断点')
  assert.ok(css.includes('@media (max-width:420px){'), '应有 <=420 断点')
  const small = css.slice(css.indexOf('@media (max-width:600px){'), css.indexOf('@media (max-width:420px){'))
  // 标签栏横向滚动
  assert.match(small, /\.stw-tabs\{[^}]*flex-wrap:nowrap/)
  assert.match(small, /\.stw-tabs\{[^}]*overflow-x:auto/)
  assert.match(small, /\.stw-tab\{[^}]*white-space:nowrap/)
  // 汇总表转卡片
  assert.match(small, /\.stw-summary-table\{[^}]*min-width:0/)
  assert.match(small, /\.stw-summary-table thead\{display:none\}/)
  assert.match(small, /\.stw-summary-table td\{[^}]*display:block/)
  assert.match(small, /\.stw-td::before\{content:attr\(data-label\)/)
  // 弹层与输入框
  assert.match(css, /\.stw-dialog\{[^}]*max-height:calc\(100dvh - 20px\)/)
  assert.match(small, /\.stw-input,\.stw-select,\.stw-textarea,\.stw-composer-input\{font-size:16px\}/)
  // 既有宽屏样式不被破坏
  assert.match(css, /\.stw-summary-table\{[^}]*min-width:560px/)
  assert.match(css, /\.stw-table-wrap\{[^}]*max-width:100%[^}]*overflow-x:auto/)
  // 窄屏下侧栏折到顶部、高度受限
  assert.match(small, /\.stw-side\{max-height:30vh\}/)
})

test('0.4.1 手机适配：汇总表每个单元格带 data-label（窄屏卡片显示列名）', () => {
  const app = loadClient()
  const snapshot = {
    rows: [
      { sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true },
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
    summary: {
      generatedAt: '2026-12-17T13:16:43.244Z',
      generatedBy: 'manual',
      rows: [
        { sessionId: STEWARD, display: '管家总仓', status: 'working', updatedAt: 1730000000000, situation: '在整理提纲', decisions: '无', acceptance: '无' },
      ],
    },
  }
  app.render()
  app.set(0, snapshot)
  app.set(34, 'summary')
  const tree = app.render()
  const cells = byClass(tree, (c) => c.split(/\s+/).includes('stw-td'))
  assert.ok(cells.length >= 6, '汇总表应有 6 个单元格')
  const labels = cells.map((node) => String(node.props['data-label'] || ''))
  assert.ok(labels.includes('会话'), '应有会话列名')
  assert.ok(labels.includes('大致情况'), '应有大致情况列名')
  assert.ok(labels.includes('待验收'), '应有待验收列名')
})
