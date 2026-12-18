// 0.4.1：提纲按实际项目分点——四节保留，每节按项目分点，跨项目不得合并，只有同一项目的子集才可合并。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildOutlineMaterial, summarizeOutlineWithModel } from '../dsh-steward/lib/outline.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')
const STEWARD = 'session-steward'

function makeCtx() {
  const calls = []
  return {
    calls,
    get(name) {
      if (name === 'llm') return undefined
      if (name === 'sessionController') {
        return { projections: async () => ({ values: { modelSelection: { next: { provider: 'deepseek', model: 'chat-model' } } } }) }
      }
      return undefined
    },
    llm: {
      stream: async function* (options) {
        calls.push(options)
        yield { type: 'text-delta', index: 0, text: '目标：x\n已完成：y\n正在做：z\n阻碍：无' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
}

function texts(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) texts(child, out); return out }
  if (node.children) for (const child of node.children) texts(child, out)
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

test('0.4.1 提纲：系统提示要求四节保留、每节按项目分点、跨项目不合并', async () => {
  const ctx = makeCtx()
  await summarizeOutlineWithModel(ctx, STEWARD, {
    detail: { text: '用户：做 A 和 B\n助手：A 已完成，B 正在做', turns: [1], totalTurns: 1 },
    attention: [],
  })
  const system = ctx.calls[0].system
  for (const label of ['目标：', '已完成：', '正在做：', '阻碍：']) {
    assert.ok(system.includes(label), '仍要固定四节标签：' + label)
  }
  assert.ok(system.includes('按实际项目分点'), '要求按项目分点')
  assert.ok(system.includes('一行只写一个项目'), '每行一个项目')
  assert.ok(system.includes('不同项目绝对不能合并'), '不同项目不得合并')
  assert.ok(system.includes('子任务') && system.includes('子集'), '只有同一项目的子集才能合并')
  assert.ok(system.includes('【项目名】'), '给出项目分点格式')
})

test('0.4.1 提纲：素材要求同样写清按项目分点与合并规则', () => {
  const material = buildOutlineMaterial({ text: '用户：x', turns: [1], totalTurns: 1 }, [])
  assert.ok(material.includes('固定四节'))
  assert.ok(material.includes('按项目分点'))
  assert.ok(material.includes('不同项目不要合并'))
  assert.ok(material.includes('【项目名】'))
})

test('0.4.1 提纲：项目分点的提纲仍按四节解析，项目行归入对应节而不是被当节标题', () => {
  const app = loadClient()
  const parsed = app.internals.parseOutlineSections([
    '目标：x',
    '已完成：',
    '- 【项目A】A 已改完',
    '- 【项目B】B 已改完',
    '正在做：',
    '- 【项目C】C 进行中',
    '阻碍：无',
  ].join('\n'))
  assert.deepEqual(parsed.sections.map((s) => s.key), ['goal', 'done', 'doing', 'blocked'])
  assert.ok(parsed.sections[1].text.includes('【项目A】A 已改完'))
  assert.ok(parsed.sections[1].text.includes('【项目B】B 已改完'))
  assert.ok(parsed.sections[2].text.includes('【项目C】C 进行中'))
  assert.equal(parsed.sections.filter((s) => s.key === 'done').length, 1, '项目行不应被误认成节标题')
})

test('0.4.1 提纲：项目分点在面板里正常渲染', () => {
  const app = loadClient()
  const snapshot = {
    rows: [{ sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true }],
    stewardId: STEWARD,
    settings: { stewardAvatar: '' },
    stewardOutline: '目标：\n- 【项目A】做 A\n已完成：\n- 【项目A】A 完成\n- 【项目B】B 完成\n正在做：\n- 【项目C】C 在做\n阻碍：无',
    suggestions: [],
    suggestPool: [],
    shares: [],
    sharesError: null,
    shareCapability: { available: true },
    cursor: 'c-1',
  }
  app.render()
  app.set(0, snapshot)
  app.set(34, 'summary')
  const tree = app.render()
  const text = texts(tree).join('\n')
  assert.ok(text.includes('【项目A】做 A'))
  assert.ok(text.includes('【项目B】B 完成'))
  assert.ok(text.includes('【项目C】C 在做'))
})
