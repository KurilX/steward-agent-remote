// 0.3.11 提纲四节：
// 1) 面板「总管家提纲」按「目标 / 已完成 / 正在做 / 阻碍」四节渲染，开头是不同颜色的标签，字号与间距加大；
// 2) 旧提纲（无节标题）原样显示，不丢内容；
// 3) 总览 HTML 的提纲同样按四节带彩色标签；
// 4) 后端提纲提示词统一为四节标签。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { generateOutline } from '../dsh-steward/lib/outline.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')
const STEWARD = 'session-steward'

const SAMPLE_OUTLINE = [
  '目标：用户在 smallY 下传话并派活，同时要求汇总常用会话的状态与进展。',
  '已完成：后端 README 已更新（退款拦截说明、目录结构修正）；Sunshine 转发瓶颈诊断脚本已写好并验证；智慧树脚本的多选卡住原因已定位并修复。',
  '正在做：智慧树脚本修改后尚未重新运行验证；正在整理 ori 启用的动作关键帧，仍在进行中。',
  '阻碍：后端 README 改动尚未提交，是否一并提交推送仍待用户确认；会话汇总工具报错（缺少 “llm” 注入），已改为直接查看各会话最新记录。',
].join('\n')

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
  return { render, set: (at, value) => setters[at](value), internals }
}

function snapshotWithOutline(outline) {
  return {
    rows: [{ sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true }],
    stewardId: STEWARD,
    settings: { stewardAvatar: '' },
    stewardOutline: outline,
    suggestions: [],
    suggestPool: [],
    shares: [],
    sharesError: null,
    shareCapability: { available: true },
    cursor: 'c-1',
  }
}

function summaryOf(app, outline) {
  app.render()
  app.set(0, snapshotWithOutline(outline))
  app.set(34, 'summary')
  const tree = app.render()
  return byClass(tree, (c) => c.includes('stw-tabpanel')).find((node) => node.props['data-tab'] === 'summary')
}

test('0.3.11 客户端：parseOutlineSections 解析四节与常见别名、多行正文', () => {
  const { parseOutlineSections } = loadClient().internals
  const parsed = parseOutlineSections(SAMPLE_OUTLINE)
  assert.deepEqual(parsed.sections.map((s) => s.key), ['goal', 'done', 'doing', 'blocked'])
  assert.ok(parsed.sections[0].text.includes('smallY'))
  assert.ok(parsed.sections[3].text.includes('尚未提交'))
  // 别名：已做 / 在做 / 卡点；Markdown 列表与加粗前缀；多行续写
  const alt = parseOutlineSections('- **目标**：改完登录页\n- 已做：单测通过\n  还在补文档\n- 在做：等发布\n- 卡点：缺模型')
  assert.deepEqual(alt.sections.map((s) => s.key), ['goal', 'done', 'doing', 'blocked'])
  assert.equal(alt.sections[1].text, '单测通过\n还在补文档')
  // 没有节标题 → sections 为空（调用方按纯文本兜底）
  const plain = parseOutlineSections('压测完成，等待发布\n下一步看日志')
  assert.equal(plain.sections.length, 0)
  assert.deepEqual(plain.rest, ['压测完成，等待发布', '下一步看日志'])
  assert.equal(parseOutlineSections('').sections.length, 0)
})

test('0.3.11 客户端：提纲四节各带不同颜色标签，字号与间距加大', () => {
  const app = loadClient()
  const summary = summaryOf(app, SAMPLE_OUTLINE)
  const outline = byClass(summary, (c) => c === 'stw-outline')[0]
  assert.ok(outline, '应渲染四节容器')
  const keys = ['goal', 'done', 'doing', 'blocked']
  const labels = ['目标', '已完成', '正在做', '阻碍']
  keys.forEach((key, i) => {
    const block = byClass(outline, (c) => c.split(/\s+/).includes('stw-outline-section-' + key))[0]
    assert.ok(block, '应有 ' + key + ' 节')
    const tag = byClass(block, (c) => c.split(/\s+/).includes('stw-outline-tag-' + key))[0]
    assert.ok(tag, '应有 ' + key + ' 色标签')
    assert.equal(texts(tag).join(''), labels[i], '标签文字应为 ' + labels[i])
    assert.equal(tag.type, 'span')
  })
  // 四节标签颜色各不相同（CSS 用不同 token 着色）
  const css = String(app.internals.CSS)
  for (const key of keys) {
    assert.match(css, new RegExp('\\.stw-outline-tag-' + key + '\\{[^}]*color:var\\(--dsw-alias-'))
  }
  assert.ok(texts(outline).join('\n').includes('smallY'), '正文内容要显示')
  // 字号与间距比旧版更大
  assert.match(css, /\.stw-outline-body\{[^}]*font-size:16px/)
  assert.match(css, /\.stw-outline-body\{[^}]*line-height:1\.9/)
  assert.match(css, /\.stw-outline\{[^}]*gap:12px/)
  assert.match(css, /\.stw-outline-section\{[^}]*padding:12px 14px/)
  // 旧纯文本容器不再用于有节标题的提纲
  assert.equal(byClass(summary, (c) => c === 'stw-summary-outline-text').length, 0)
})

test('0.3.11 客户端：没有节标题的旧提纲仍按纯文本显示，不丢内容', () => {
  const app = loadClient()
  const summary = summaryOf(app, '压测完成，等待发布\n下一步看日志')
  assert.equal(byClass(summary, (c) => c === 'stw-outline').length, 0, '无节标题不渲染四节容器')
  const plain = byClass(summary, (c) => c.includes('stw-summary-outline-text')[0])
  assert.ok(texts(summary).some((line) => line.includes('压测完成，等待发布')))
})

test('0.3.11 后端：提纲提示词要求固定四节标签', async () => {
  let system = ''
  let userText = ''
  const ctx = {
    get(name) {
      if (name === 'sessionController') return { projections: async () => ({ values: { modelSelection: { next: { provider: 'deepseek', model: 'chat-model' } } } }) }
      if (name === 'llm') return undefined
      return undefined
    },
    llm: {
      stream: async function* (options) {
        system = options.system
        userText = options.messages[0].content[0].text
        yield { type: 'text-delta', index: 0, text: '目标：x\n已完成：y\n正在做：z\n阻碍：无' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const result = await generateOutline(ctx, STEWARD, {
    detail: { text: '用户：做提纲\n助手：好', turns: [1], totalTurns: 1 },
    attention: [],
  })
  assert.equal(result.outline, '目标：x\n已完成：y\n正在做：z\n阻碍：无')
  assert.ok(system.includes('目标：') && system.includes('已完成：') && system.includes('正在做：') && system.includes('阻碍：'), '系统提示要给出四个固定标签')
  assert.ok(userText.includes('目标：') && userText.includes('阻碍：'), '素材要求也要写四节')
})

test('0.3.11 总览 HTML：提纲四节带彩色标签，无节标题仍原样显示', async () => {
  const { buildOverviewHtml } = await import('../dsh-steward/lib/overview.js')
  const html = buildOverviewHtml([
    { sessionId: 's1', display: '管家总仓', status: 'working', outline: SAMPLE_OUTLINE, pendingSummary: [], pendingInput: [] },
    { sessionId: 's2', display: '旧格式', status: 'idle', outline: '压测完成，等待发布', pendingSummary: [], pendingInput: [] },
  ], { title: '总览' })
  for (const key of ['goal', 'done', 'doing', 'blocked']) {
    assert.match(html, new RegExp('outline-sec-' + key), '应有 ' + key + ' 节')
    assert.match(html, new RegExp('outline-tag-' + key), '应有 ' + key + ' 色标签')
  }
  assert.match(html, /outline-tag-goal[^>]*>目标</)
  assert.match(html, /outline-tag-blocked[^>]*>阻碍</)
  assert.match(html, /压测完成，等待发布/, '无节标题的旧提纲仍原样显示')
  // 风格里四节颜色不同
  for (const color of ['#1B7F4B', '#2563EB', '#B26B00', '#B42318']) assert.ok(html.includes(color), '应包含颜色 ' + color)
})

test('0.3.12 客户端：摘要页子块不允许被压缩——提纲再长也不压到下方汇总表', () => {
  const app = loadClient()
  const css = String(app.internals.CSS)
  // 摘要页自身是可滚动的固定高度纵向 flex 容器
  assert.match(css, /\.stw-summary\{[^}]*display:flex[^}]*flex-direction:column[^}]*overflow-y:auto/)
  // 子块一律 flex-shrink:0（不允许被压扁）
  const child = /\.stw-summary>\*\{([^}]*)\}/.exec(css)
  assert.ok(child, '应有 .stw-summary>* 规则')
  assert.match(child[1], /flex:0 0 auto/, '摘要页子块必须 flex-shrink:0')
  const outlineBlock = /\.stw-summary-outline-block\{([^}]*)\}/.exec(css)
  assert.ok(outlineBlock, '应有 .stw-summary-outline-block 规则')
  assert.match(outlineBlock[1], /flex:0 0 auto/, '提纲块不能再用 flex:1 1 auto 被压扁')
  assert.equal(/(?:^|;)\s*min-height\s*:\s*0(?:\s*;|$)/.test(outlineBlock[1]), false, '提纲块不能再设 min-height:0')
  const summaryBlock = /\.stw-summary-block\{([^}]*)\}/.exec(css)
  assert.ok(summaryBlock, '应有 .stw-summary-block 规则')
  assert.match(summaryBlock[1], /flex:0 0 auto/, '汇总表块也不能被压缩')
  // 表格容器横向可滚，不撑破列宽
  assert.match(css, /\.stw-table-wrap\{[^}]*max-width:100%[^}]*overflow-x:auto/)
  // 渲染出的摘要页：提纲块（含四节）在汇总表之前，两者是并列的独立块
  const summary = summaryOf(app, SAMPLE_OUTLINE)
  const blocks = byClass(summary, (c) => c.split(/\s+/).includes('stw-summary-outline-block') || c.split(/\s+/).includes('stw-summary-block'))
  assert.equal(blocks.length, 2, '提纲块与汇总表块都在摘要页里')
  assert.ok(byClass(blocks[0], (c) => c.split(/\s+/).includes('stw-outline')).length === 1, '提纲块内是四节容器')
})
