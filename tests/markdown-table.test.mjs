// 0.3.7：Markdown 表格渲染修复。
// GFM 管道表格要渲染成真正的 <table>，不能把 | --- | 当普通段落文字。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')

function loadClient() {
  const source = fs.readFileSync(CLIENT, 'utf8')
  let mod = null
  const previousWindow = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(m) { mod = m } } }
  try { (0, eval)(source) } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }),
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
  return globalThis.__stewardInternals
}

function texts(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) texts(child, out); return out }
  if (node.children) for (const child of node.children) texts(child, out)
  return out
}

function byType(node, type, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const item of node) byType(item, type, out); return out }
  if (node.type === type) out.push(node)
  if (node.children) for (const child of node.children) byType(child, type, out)
  return out
}

const TABLE = [
  '| 会话 | 大致情况 | 待拍板 | 待验收 |',
  '| --- | --- | :---: | ---: |',
  '| 总管家 | 正在汇总三个会话 | 无 | 无 |',
  '| 小Y | 更新 README | 要不要提交？ | 等确认发布 |',
].join('\n')

test('0.3.7 markdown：GFM 管道表格解析成 table 块', () => {
  const { markdownBlocks } = loadClient()
  const blocks = markdownBlocks(TABLE)
  assert.equal(blocks.length, 1, '整张表应合成一个块')
  const table = blocks[0]
  assert.equal(table.type, 'table')
  assert.deepEqual(table.header, ['会话', '大致情况', '待拍板', '待验收'])
  assert.deepEqual(table.align, ['', '', 'center', 'right'])
  assert.equal(table.rows.length, 2)
  assert.deepEqual(table.rows[1], ['小Y', '更新 README', '要不要提交？', '等确认发布'])
})

test('0.3.7 markdown：renderMarkdown 输出真实 table，不再把分隔行当文字', () => {
  const { renderMarkdown } = loadClient()
  const nodes = renderMarkdown(TABLE, 't')
  const htmlTable = byType(nodes, 'table')
  assert.equal(htmlTable.length, 1, '应渲染出 table 元素')
  const all = texts(nodes)
  assert.ok(all.includes('大致情况'))
  assert.ok(all.includes('更新 README'))
  assert.equal(all.some((line) => line.includes('---')), false, '分隔行不应出现在文本里')
  const th = byType(nodes, 'th')
  assert.equal(th.length, 4, '表头 4 列')
  const td = byType(nodes, 'td')
  assert.equal(td.length, 8, '两行数据各 4 列')
  assert.equal(th[2].props.style && th[2].props.style.textAlign, 'center', '居中列对齐')
  assert.equal(th[3].props.style && th[3].props.style.textAlign, 'right', '右对齐列')
})

test('0.3.7 markdown：单元格内支持行内格式 / 链接 / 转义竖线 / 缺列补空', () => {
  const { renderMarkdown } = loadClient()
  const src = [
    '| 列 | 值 |',
    '| --- | --- |',
    '| **粗** | `a\\|b` |',
    '| [链接](https://example.com) | 只有两列 |',
    '| 只有一列 | |',
  ].join('\n')
  const nodes = renderMarkdown(src, 'x')
  const table = byType(nodes, 'table')[0]
  assert.ok(table, '应有表格')
  const rows = byType(table, 'tr')
  assert.equal(rows.length, 4, '表头 + 3 行')
  const strong = byType(nodes, 'strong')
  assert.ok(texts(strong).includes('粗'), '单元格内粗体应渲染')
  const links = byType(nodes, 'a')
  assert.equal(links.length, 1)
  assert.equal(links[0].props.href, 'https://example.com')
  const td = byType(nodes, 'td')
  assert.ok(texts(td).includes('a|b'), '转义竖线还原为 |')
  assert.equal(td.length, 6, '缺列补空单元格')
})

test('0.3.7 markdown：表格前面有段落、后面有段落也能正确拆块', () => {
  const { markdownBlocks } = loadClient()
  const src = ['先说一句：', '', '| A | B |', '| --- | --- |', '| 1 | 2 |', '', '后面再说一句。'].join('\n')
  const blocks = markdownBlocks(src)
  assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'table', 'paragraph'])
  const p = markdownBlocks(['说明：', '| A | B |', '| --- | --- |', '| 1 | 2 |'].join('\n'))
  assert.deepEqual(p.map((b) => b.type), ['paragraph', 'table'], '段落与表格之间没有空行也要断开')
})

test('0.3.7 markdown：单个破折号或普通含竖线文本不应误判成表格', () => {
  const { markdownBlocks } = loadClient()
  const blocks = markdownBlocks('这不是表格\n- 列表项 a | b')
  assert.equal(blocks.some((b) => b.type === 'table'), false)
  assert.equal(markdownBlocks('| 只是 | 一行 |')[0].type, 'paragraph', '没有分隔行不算表格')
})

test('0.3.7 markdown：表格样式存在（横向可滚，不撑爆气泡）', () => {
  const { CSS } = loadClient()
  assert.ok(String(CSS).includes('.stw-md-table{'), '有表格样式')
  assert.ok(/\.stw-md-table-wrap\{[^}]*overflow-x:auto/.test(String(CSS)), '表格容器横向可滚')
  assert.ok(/\.stw-md-td\{[^}]*border:1px solid var\(--stw-border\)/.test(String(CSS)), '单元格有边框')
})
