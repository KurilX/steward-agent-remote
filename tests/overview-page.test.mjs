// 红灯基准：总览独立面板页契约（PRD US-006 / FR-12，小决定-2/3 拍板）。
// 拍板：总览主形态是「另一个面板页面」（可交互 HTML，非图片），分享连接者也能访问；
//       提纲全文进页面，过长给「展开 / 收起」；PNG 仅保留为可选导出。
// 假设（OQ-9 待拍板，若实施时选了别的路由形态，改本文件）：
//   页面数据走现有 steward op 面（HTTP 与 Typert Remote 共用），新增 op `overview`，
//   返回 { html }（完整 HTML 文档）。viewer 走同一条 Remote call，因此天然可达。
// 现状：handle('overview') 是未知 op（steward/unknown-op）→ 红；
//       renderOverview 的 HTML 只有单表，不含提纲全文与展开控件 → 红。
// 运行：node --test "tests/*.test.mjs"

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-overview-page-test-'))
process.env.DSH_HOME = tmp

const { renderOverview } = await import('../dsh-steward/lib/overview.js')

const LONG_OUTLINE = [
  '1. 核对变更清单',
  '2. 写 PRD',
  '3. 写 TDD',
  '4. 做预览',
  '5. 等鱼片确认是否重启',
  '6. 跑红灯基准',
  '7. 记录运行结果',
  '8. 最后一行唯一标记：OUTLINE-END-MARK-9f3a',
].join('\n')

function makeOps(initial = {}) {
  const ledger = createLedgerStub({
    watch: {
      'sess-a': { sessionId: 'sess-a', alias: '发版检查', note: null, addedAt: '2026-01-01T00:00:00.000Z', addedBy: 'manual', order: 0, pinned: false, suggestReason: null },
    },
    settings: { stewardId: null },
    outline: {
      'sess-a': { revision: 1, outline: LONG_OUTLINE, generatedAt: '2026-12-16T00:00:00.000Z', generatedBy: 'manual', turnsCovered: 2 },
    },
    ...initial,
  })
  const ops = createOps({
    getCtx: () => createCtxStub({
      sessionController: {
        list: async () => ({ items: [] }),
        state: async () => ({ running: true, queue: [1, 2], pendingInput: [] }),
        projections: async () => ({ values: { title: '发版检查' } }),
      },
      sessionQuery: {
        observeSession: async () => ({ events: [], dispose: () => {} }),
        readTitleSnapshot: async () => null,
      },
    }),
    ledger,
    confirms: createConfirmsStub(),
    getStewardId: () => null,
  })
  return { ledger, ops }
}

test('US-006/FR-12 总览是页面：op overview 返回完整 HTML 文档（含三区块），不是 PNG 主形态', async () => {
  const { ops } = makeOps()
  const res = await ops.handle('overview', {})
  assert.equal(res.ok, true, `overview op 应该存在（当前可能是 unknown-op）`)
  const html = res.value?.html
  assert.equal(typeof html, 'string', 'overview op 应返回 html 字段（完整页面）')
  assert.match(html, /^\s*<!doctype html>/i, '应是一份完整 HTML 文档')
  assert.match(html, /任务提纲/)
  assert.match(html, /执行进度/)
  assert.match(html, /待拍板/)
  assert.match(html, /发版检查/, '应包含会话名')
})

test('US-006/FR-12 提纲全文进总览页面，过长有「展开 / 收起」控件', async () => {
  const { ops } = makeOps()
  const res = await ops.handle('overview', {})
  assert.equal(res.ok, true)
  const html = res.value?.html ?? ''
  assert.match(html, /OUTLINE-END-MARK-9f3a/, '提纲最后一行必须在页面 HTML 里（不是只取首行）')
  assert.match(html, /<details|aria-expanded|展开|收起/, '过长提纲要有展开/收起控件')
})

test('US-006/FR-12 renderOverview 的 HTML 输出同样含提纲全文与展开控件', async () => {
  const res = await renderOverview([
    {
      sessionId: 'sess-a',
      display: '发版检查',
      status: 'working',
      running: true,
      queueCount: 2,
      pendingQuestions: 0,
      pendingCards: 0,
      pendingSummary: [],
      outline: LONG_OUTLINE,
    },
  ], { format: 'html' })
  assert.equal(res.ok, true)
  const html = fs.readFileSync(res.path, 'utf8')
  assert.match(html, /OUTLINE-END-MARK-9f3a/)
  assert.match(html, /<details|aria-expanded|展开|收起/)
  fs.unlinkSync(res.path)
})

test('US-006/FR-12 总览页面标明只读/连接者视角：viewer 可读，操作需 owner 或可写 share', async () => {
  const { ops } = makeOps()
  const res = await ops.handle('overview', {})
  assert.equal(res.ok, true)
  const html = res.value?.html ?? ''
  assert.match(html, /只读|owner|可写|连接者|viewer/i, '页面要说明权限边界')
  assert.match(html, /未写提纲|暂无/, '空态文案要在页面模板里（此数据有待拍板为空时显示暂无）')
})

test('US-006/FR-12 PNG 仍可选导出（image.render 保留，不影响主形态）', async () => {
  const { ops } = makeOps()
  const res = await ops.handle('image.render', { format: 'html' })
  assert.equal(res.ok, true, 'image.render 仍可用（可选导出）')
  assert.ok(res.value?.path, '仍返回产物路径')
  if (res.value.format === 'html') fs.unlinkSync(res.value.path)
})
