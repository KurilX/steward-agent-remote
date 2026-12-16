// 红灯基准：总览三区块（PRD US-006 / FR-12）。
// 现状：buildHtml 只有单表（会话/状态/模型/最近动向），没有提纲、进度、待拍板区块。
// 运行：node --test tests/

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-overview-test-'))
process.env.DSH_HOME = tmp

const { renderOverview } = await import('../dsh-steward/lib/overview.js')

const rows = [
  {
    sessionId: 'sess-a',
    display: '总管家 · 面板重做',
    status: 'working',
    running: true,
    queueCount: 2,
    pendingQuestions: 0,
    pendingCards: 0,
    pendingSummary: [],
    pressure: { pressureTokens: 12000, contextWindow: 64000 },
    updatedAt: 1730000000000,
    model: { provider: 'deepseek', model: 'x', label: 'deepseek/x' },
    addedBy: 'manual',
    outline: '1. 写 PRD\n2. 写 TDD\n3. 做预览',
  },
  {
    sessionId: 'sess-b',
    display: '发版检查',
    status: 'needs-you',
    running: false,
    queueCount: 0,
    pendingQuestions: 1,
    pendingCards: 1,
    pendingSummary: ['是否允许重启客户端？'],
    updatedAt: 1730000100000,
    model: { provider: 'deepseek', model: 'y', label: 'deepseek/y' },
    addedBy: 'manual',
    outline: null,
  },
]

test('US-006/FR-12 总览 HTML 含「任务提纲」区块与提纲文本', async () => {
  const res = await renderOverview(rows, { format: 'html' })
  assert.equal(res.ok, true)
  const html = fs.readFileSync(res.path, 'utf8')
  assert.match(html, /任务提纲/)
  assert.match(html, /写 PRD/)
  assert.match(html, /写 TDD/)
  fs.unlinkSync(res.path)
})

test('US-006/FR-12 总览 HTML 含「执行进度」区块（运行/排队/压力）', async () => {
  const res = await renderOverview(rows, { format: 'html' })
  const html = fs.readFileSync(res.path, 'utf8')
  assert.match(html, /执行进度/)
  assert.match(html, /在跑|运行中|working/)
  assert.match(html, /2/, '应能看到排队数')
  fs.unlinkSync(res.path)
})

test('US-006/FR-12 总览 HTML 含「待拍板」区块与具体事项', async () => {
  const res = await renderOverview(rows, { format: 'html' })
  const html = fs.readFileSync(res.path, 'utf8')
  assert.match(html, /待拍板/)
  assert.match(html, /是否允许重启客户端/)
  fs.unlinkSync(res.path)
})

test('US-006/FR-12 没有提纲时明确显示「未写提纲」而不是空白', async () => {
  const res = await renderOverview([rows[1]], { format: 'html' })
  const html = fs.readFileSync(res.path, 'utf8')
  assert.match(html, /未写提纲/)
  fs.unlinkSync(res.path)
})
