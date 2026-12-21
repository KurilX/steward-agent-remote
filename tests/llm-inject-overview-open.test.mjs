// 0.3.9：
// 1) 宿主 Cordis ctx 未 inject llm 时直接读 ctx.llm 会抛「cannot get property "llm" without inject」，
//    提纲 / 汇总必须走 ctx.get('llm')；这里用「读 ctx.llm 就抛错」的代理模拟真实宿主。
// 2) 汇总结果补「状态 / 活跃时间」两列（程序按事实填，不交给模型），Markdown 表头六列。
// 3) 总览图：image.render 记住最近文件，overview.open 一键打开 / 打开所在文件夹。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-overview-open-test-'))
process.env.DSH_HOME = tmpHome

const { summarizeOutlineWithModel, resolveLlmService } = await import('../dsh-steward/lib/outline.js')
const { summarizeSessionsWithModel, buildSummaryMaterial, formatActiveAt, summaryStatusLabel, SUMMARY_COLUMNS } = await import('../dsh-steward/lib/summary.js')
const { createOps } = await import('../dsh-steward/lib/route.js')
const { createLedgerStub, createConfirmsStub } = await import('./helpers.mjs')

const STEWARD = 'session-steward'
const CHILD = 'session-child'

const GOOD_JSON = JSON.stringify({
  rows: [
    { sessionId: STEWARD, situation: '整理汇总', decisions: '无', acceptance: '无' },
    { sessionId: CHILD, situation: '更新文档', decisions: '要不要提交？', acceptance: '等确认' },
  ],
})

/** 模拟真实 Cordis 宿主 ctx：get('llm') 可用，直接读 .llm 抛 without inject。 */
function makeHostCtx({ chunks, llmResult, calls = [] } = {}) {
  const services = {
    llm: {
      stream: async function* (options) {
        calls.push(options)
        if (llmResult) {
          for (const chunk of llmResult) yield chunk
          return
        }
        for (const chunk of chunks ?? [{ type: 'text-delta', text: GOOD_JSON }, { type: 'finish', reason: { kind: 'stop' } }]) yield chunk
      },
    },
    sessionController: {
      projections: async () => ({ values: { modelSelection: { next: { provider: 'deepseek', model: 'chat-model' } } } }),
      state: async () => null,
      list: async () => ({ items: [] }),
    },
    sessionQuery: {
      observeSession: async () => ({ events: [], dispose() {} }),
      readTitleSnapshot: async () => null,
    },
    modelController: { catalog: async () => ({ default: null, groups: [] }) },
  }
  const base = {
    calls,
    get(name) {
      return services[name]
    },
  }
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver)
      throw new Error(`cannot get property "${String(prop)}" without inject`)
    },
  })
}

test('0.3.9 模型服务：未 inject 时走 ctx.get("llm")，不因读 ctx.llm 抛 without inject', () => {
  const ctx = makeHostCtx()
  const llm = resolveLlmService(ctx)
  assert.ok(llm && typeof llm.stream === 'function', '应取到模型服务')
  // 直接读 ctx.llm 应抛（与宿主一致），证明不是靠直接属性兜底
  assert.throws(() => ctx.llm, /without inject/)
})

test('0.3.9 提纲：真实宿主式 ctx（ctx.llm 抛错）下仍能生成提纲', async () => {
  const calls = []
  const ctx = makeHostCtx({
    calls,
    llmResult: [
      { type: 'text-delta', text: '目标：验证模型调用\n已完成：走 ctx.get("llm")' },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  })
  const result = await summarizeOutlineWithModel(ctx, STEWARD, {
    detail: { sessionId: STEWARD, text: '用户：看看进度\n助手：好的', turns: [1], totalTurns: 1 },
    attention: [],
  })
  assert.ok(result.outline.includes('走 ctx.get("llm")'))
  assert.equal(calls.length, 1, '应真的调了一次模型')
  assert.equal(calls[0].provider, 'deepseek')
})

test('0.3.9 汇总：真实宿主式 ctx（ctx.llm 抛错）下仍能汇总，不再报 without inject', async () => {
  const calls = []
  const ctx = makeHostCtx({ calls })
  const result = await summarizeSessionsWithModel(ctx, STEWARD, [
    { sessionId: STEWARD, display: '管家总仓', status: 'working', updatedAt: 1730000100000 },
    { sessionId: CHILD, display: '小Y', status: 'needs-you', updatedAt: 1730000000000 },
  ])
  assert.equal(calls.length, 1)
  assert.equal(result.rows.length, 2)
  assert.equal(result.rows[1].situation, '更新文档')
  assert.equal(result.rows[0].status, 'working', '状态由程序按事实填')
  assert.equal(result.rows[1].status, 'needs-you')
  assert.equal(result.rows[0].updatedAt, 1730000100000, '活跃时间来自会话行')
})

test('0.3.9 汇总：状态 / 活跃时间列——中文标签、本地时间、缺失给「—」', () => {
  assert.deepEqual(SUMMARY_COLUMNS, ['会话', '状态', '活跃时间', '大致情况', '待拍板', '待验收'])
  assert.equal(summaryStatusLabel('needs-you'), '等你拍板')
  assert.equal(summaryStatusLabel('working'), '进行中')
  assert.equal(summaryStatusLabel(''), '—')
  const formatted = formatActiveAt(1730000000000)
  assert.match(formatted, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, '本地时间 YYYY-MM-DD HH:mm')
  assert.equal(formatActiveAt(null), '—')
  assert.equal(formatActiveAt(0), '—')
  assert.equal(formatActiveAt('x'), '—')
  // 素材里带上状态与最近活跃，供模型参考
  const material = buildSummaryMaterial([
    { sessionId: STEWARD, display: '管家总仓', status: 'working', updatedAt: 1730000000000, materialText: '摘要' },
  ])
  assert.ok(material.includes('状态: working'))
  assert.ok(material.includes('最近活跃: ' + formatted))
})

test('0.3.9 汇总：Markdown 表头六列且按程序填状态 / 活跃时间', async () => {
  const ctx = makeHostCtx({})
  const result = await summarizeSessionsWithModel(ctx, STEWARD, [
    { sessionId: STEWARD, display: '管家总仓', status: 'working', updatedAt: 1730000100000 },
    { sessionId: CHILD, display: '小Y', status: 'needs-you', updatedAt: 1730000000000 },
  ])
  assert.ok(result.markdown.includes('| 会话 | 状态 | 活跃时间 | 大致情况 | 待拍板 | 待验收 |'), result.markdown)
  assert.ok(result.markdown.includes('| 小Y | 等你拍板 | ' + formatActiveAt(1730000000000) + ' | 更新文档 | 要不要提交？ | 等确认 |'), result.markdown)
})

test('0.3.9 汇总：route summary op 在宿主式 ctx 下成功，行带 status / updatedAt', async () => {
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: {
      [STEWARD]: { sessionId: STEWARD, alias: '管家总仓', order: 0, pinned: true },
      [CHILD]: { sessionId: CHILD, alias: '小Y', order: 1, pinned: false },
    },
  })
  const ctx = makeHostCtx({})
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(), getStewardId: () => STEWARD })
  const res = await ops.handle('summary', {})
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.rows.length, 1)
  assert.equal(typeof res.value.rows[0].status, 'string')
  assert.ok(Object.prototype.hasOwnProperty.call(res.value.rows[0], 'updatedAt'))
  const res2 = await ops.handle('summary', {})
  assert.equal(res2.ok, true)
})

test('0.3.9 总览图：image.render 记住最近文件，overview.open 一键打开 / 打开文件夹', async () => {
  const ledger = createLedgerStub({ settings: { stewardId: null }, watch: {} })
  const opened = []
  const services = {
    desktopFiles: {
      canOpen: () => true,
      open: async (request) => {
        opened.push(request)
        return { opened: true }
      },
    },
    sessionController: { list: async () => ({ items: [] }), state: async () => null, projections: async () => ({ values: {} }) },
    sessionQuery: { observeSession: async () => ({ events: [], dispose() {} }) },
  }
  const ctx = {
    get(name) { return services[name] },
  }
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(), getStewardId: () => null })

  // 还没生成过 → 明确报错
  const missing = await ops.handle('overview.open', { action: 'open' })
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'steward/overview-missing')

  // 走 html 导出，记住路径
  const rendered = await ops.handle('image.render', { format: 'html' })
  assert.equal(rendered.ok, true, JSON.stringify(rendered))
  assert.ok(fs.existsSync(rendered.value.path))
  assert.equal(ledger.state.settings.lastOverview.path, rendered.value.path, '台账记住最近总览文件')

  const openRes = await ops.handle('overview.open', { action: 'open' })
  assert.equal(openRes.ok, true, JSON.stringify(openRes))
  assert.equal(openRes.value.path, rendered.value.path)
  assert.equal(openRes.value.action, 'open')
  assert.equal(opened.length, 1)
  assert.equal(opened[0].path, rendered.value.path)
  assert.equal(opened[0].action, undefined, 'open 动作不传 reveal')

  const revealRes = await ops.handle('overview.open', { action: 'reveal' })
  assert.equal(revealRes.ok, true, JSON.stringify(revealRes))
  assert.equal(opened.length, 2)
  assert.equal(opened[1].action, 'reveal', '打开文件夹传 reveal')
  assert.equal(opened[1].path, rendered.value.path)

  // 拒绝总览目录外的任意路径
  const outside = await ops.handle('overview.open', { action: 'open', path: path.join(tmpHome, 'ledger.json') })
  assert.equal(outside.ok, false)
  assert.equal(outside.error.code, 'steward/overview-denied')

  // 指定已存在但不在目录内也不行；目录内不存在 → 提示缺失
  const gone = await ops.handle('overview.open', { action: 'open', path: path.join(tmpHome, 'state', 'dsh-steward', 'overview', 'overview-none.html') })
  assert.equal(gone.ok, false)
  assert.equal(gone.error.code, 'steward/overview-missing')
  fs.unlinkSync(rendered.value.path)
})

test('0.3.9 总览图：desktopFiles 不可用时退回 OS 命令（不抛错）', async () => {
  const ledger = createLedgerStub({ settings: { stewardId: null }, watch: {} })
  const ctx = { get: () => undefined }
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(), getStewardId: () => null })
  const rendered = await ops.handle('image.render', { format: 'html' })
  assert.equal(rendered.ok, true)
  const res = await ops.handle('overview.open', { action: 'reveal' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.via, 'os')
  fs.unlinkSync(rendered.value.path)
})
