// 0.3.13 客户端：设置页「自动生成提纲与汇总」开关，以及摘要页汇总表的自动/手动来源标记。
// React stub 渲染 PanelApp，不跑 effects、不连宿主。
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
    uiWorkspace: { openSession: () => {} },
    get: () => undefined,
  }
  const plugin = mod.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require: ' + name) })
  plugin.apply(ctx)
  const internals = globalThis.__stewardInternals
  const render = () => { index = 0; return internals.PanelApp() }
  return { render, set: (at, value) => setters[at](value), internals, store: () => store }
}

function panel(tree, id) {
  return byClass(tree, (c) => c.includes('stw-tabpanel')).find((node) => node.props['data-tab'] === id)
}

function snapshotOf(settings = {}) {
  return {
    rows: [
      { sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true, outlineFirstLine: '压测完成' },
      { sessionId: CHILD, display: '小Y', status: 'needs-you' },
    ],
    stewardId: STEWARD,
    settings: { stewardAvatar: '', ...settings },
    stewardOutline: '目标：x\n已完成：无\n正在做：无\n阻碍：无',
    suggestions: [],
    suggestPool: [],
    shares: [],
    sharesError: null,
    shareCapability: { available: true },
    cursor: 'c-1',
  }
}

function openSettings(app, snapshot) {
  app.render()
  app.set(0, snapshot)
  app.set(5, STEWARD)
  app.set(34, 'settings')
  return panel(app.render(), 'settings')
}

test('0.3.13 客户端：设置页有「自动生成提纲与汇总」开关，默认显示已开启', () => {
  const app = loadClient()
  const settings = openSettings(app, snapshotOf())
  const all = texts(settings)
  assert.ok(all.includes('自动生成提纲与汇总'), '设置页应有自动生成区块')
  assert.ok(all.some((line) => line.includes('已开启')), '默认应显示已开启')
  assert.ok(all.includes('关闭自动生成'), '开启时按钮是「关闭自动生成」')
  assert.ok(all.some((line) => line.includes('关闭后回退为手动点按钮生成')), '提示里说明关闭后回退手动')
})

test('0.3.13 客户端：autoDigest.enabled=false 时设置页显示已关闭并提示手动', () => {
  const app = loadClient()
  const settings = openSettings(app, snapshotOf({ autoDigest: { enabled: false } }))
  const all = texts(settings)
  assert.ok(all.some((line) => line.includes('已关闭')), '关闭后显示已关闭')
  assert.ok(all.includes('开启自动生成'), '关闭时按钮是「开启自动生成」')
})

test('0.3.13 客户端：摘要页汇总表显示自动/手动来源与最新结果，默认提示自动重新生成', () => {
  const app = loadClient()
  app.render()
  const snapshot = snapshotOf()
  snapshot.summary = {
    rows: [{ sessionId: STEWARD, display: '管家总仓', status: 'working', updatedAt: 1730000100000, situation: '已存汇总', decisions: '无', acceptance: '无' }],
    generatedAt: '2026-12-17T10:00:00.000Z',
    generatedBy: 'auto',
  }
  app.set(0, snapshot)
  app.set(34, 'summary')
  const summaryPanel = panel(app.render(), 'summary')
  const all = texts(summaryPanel)
  assert.ok(all.some((line) => line.includes('自动生成')), '来源标为自动生成')
  assert.ok(all.some((line) => line.includes('已存汇总')), '快照里落库的汇总会直接显示（刷新/重连后仍在）')
  assert.ok(all.some((line) => line.includes('默认每次子会话完成会自动重新生成')), '默认提示会自动重新生成')
  // 关闭自动生成后提示回到手动说明
  app.set(0, snapshotOf({ autoDigest: { enabled: false } }))
  app.set(34, 'summary')
  const manual = texts(panel(app.render(), 'summary'))
  assert.ok(manual.some((line) => line.includes('点「生成汇总」')), '关闭后提示手动生成')
  // 手动按钮仍在
  assert.ok(byType(panel(app.render(), 'summary'), 'button').some((node) => texts(node).some((line) => line.includes('生成汇总') || line.includes('重新生成'))), '手动按钮保留')
})

test('设置页列出四个独立模型选择器，任务完成总结沿用通知开关，保留目录中缺失的已选模型', () => {
  const app=loadClient()
  openSettings(app,snapshotOf({generation:{
    timeline:{auto:false,selection:{provider:'p',model:'fast'}},
    summary:{selection:{provider:'p',model:'lost'}},
  }}))
  app.set(19,{groups:[{id:'p',models:[{id:'fast'}]}]})
  const settings=panel(app.render(),'settings')
  const rows=byClass(settings,c=>c.split(' ').includes('stw-generation-row'))
  assert.equal(rows.length,4)
  assert.equal(byClass(settings,c=>c.split(' ').includes('stw-cruise-completion')).length,1)
  const selects=rows.map(row=>byType(row,'select')[0])
  assert.deepEqual(selects.map(s=>s.props['aria-label']),['时间线生成模型','提纲生成模型','汇总生成模型','任务完成总结生成模型'])
  assert.deepEqual(selects.map(s=>s.props.value),['p\u0000fast','','missing',''])
  assert.deepEqual(rows.map(row=>byType(row,'input')[0]?.props.checked),[false,true,true,undefined])
})
