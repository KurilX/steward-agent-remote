// 预览页结构校验（不启动浏览器）：
//   1) 每个页面能读到、有 doctype
//   2) 内联 <script> 能通过语法检查
//   3) 本地 href/src 引用都存在
//   4) 不引用外部 http(s) 资源
//   5) var(--x) 引用的变量都在 preview.css 或页面内定义过
// 运行：node tests/validate-preview.mjs

import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'design')
const pages = ['index.html', 'prototype.html', 'desktop.html', 'mobile.html', 'pc-viewer.html', 'overview.html']
let failures = 0
const fail = (msg) => { failures++; console.log('FAIL ' + msg) }
const ok = (msg) => console.log('ok   ' + msg)

const css = fs.readFileSync(path.join(root, 'preview.css'), 'utf8')
const defined = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]))

for (const page of pages) {
  const file = path.join(root, page)
  if (!fs.existsSync(file)) { fail(page + ' 不存在'); continue }
  const html = fs.readFileSync(file, 'utf8')
  ok(page + ' 可读（' + html.length + ' 字符）')

  if (!/^\s*<!doctype html>/i.test(html)) fail(page + ' 缺少 doctype')

  // 内联脚本语法
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1])
  for (let i = 0; i < scripts.length; i++) {
    try { new vm.Script(scripts[i], { filename: page + '#script' + i }); ok(page + ' script#' + i + ' 语法通过') }
    catch (err) { fail(page + ' script#' + i + ' 语法错误：' + err.message) }
  }

  // 本地引用
  const refs = [...html.matchAll(/(?:href|src)\s*=\s*"([^"]+)"/gi)].map((m) => m[1])
  for (const ref of refs) {
    if (/^(https?:)?\/\//i.test(ref) || ref.startsWith('data:')) { fail(page + ' 引用了外部资源：' + ref); continue }
    if (ref.startsWith('#')) continue
    const target = path.join(root, ref.split('#')[0].split('?')[0])
    if (!fs.existsSync(target)) fail(page + ' 引用的本地文件不存在：' + ref)
  }

  // 页面内定义的 CSS 变量（inline style 块）
  const inlineCss = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n')
  const localDefined = new Set([...inlineCss.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]))
  const used = new Set([...(inlineCss + '\n' + html).matchAll(/var\((--[a-z0-9-]+)/gi)].map((m) => m[1]).filter((v) => !v.startsWith('--stw-')))
  const missing = [...used].filter((v) => !defined.has(v) && !localDefined.has(v))
  if (missing.length > 0) fail(page + ' 使用了未定义的 token：' + missing.join(', '))
  else ok(page + ' var() 引用全部有定义')
}

// 旧实现里不存在于 live 目录的 token，不应在本轮预览里作为主样式出现（fallback 定义除外）
const forbidden = ['--dsw-alias-bg-elevated', '--dsw-alias-border-l3']
for (const page of pages) {
  const html = fs.readFileSync(path.join(root, page), 'utf8')
  for (const token of forbidden) {
    const uses = [...html.matchAll(new RegExp('var\\(\\s*' + token + '\\b', 'g'))]
    if (uses.length > 0) fail(page + ' 仍在用不存在的 token：' + token + '（' + uses.length + ' 处）')
  }
}
const cssBad = forbidden.filter((token) => new RegExp('var\\(\\s*' + token + '\\b').test(css))
if (cssBad.length > 0) fail('preview.css 仍在用不存在的 token：' + cssBad.join(', '))
else ok('preview.css 未引用已确认不存在的 live token')

console.log('\n' + (failures === 0 ? 'ALL OK' : failures + ' FAILURES'))
process.exit(failures === 0 ? 0 : 1)
