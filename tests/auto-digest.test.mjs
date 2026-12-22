// 0.3.13：子会话完成后默认自动重生成提纲与汇总（lib/autodigest.js + route settings op）。
// 覆盖：默认开启时完成一轮 → 提纲与汇总都重新生成并落库；生成期间多次完成 → 丢弃旧待办，
// 只按最新一次完成再跑一轮（不积压）；关闭开关 → 不生成；总管家自己的回合 / 总管家直接派出的
// 子代理不触发（防循环）；设置开关 op 与快照里的 summary 字段。

import test from 'node:test'
import assert from 'node:assert/strict'

import { createAutoDigest, AUTO_DIGEST_DEBOUNCE_MS } from '../dsh-steward/lib/autodigest.js'
import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub } from './helpers.mjs'

const STEWARD = 'session-steward'
const CHILD = 'session-child'
const OTHER = 'session-other'

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeCtx({ events = {}, onOutline = null, onSummary = null } = {}) {
  const calls = { outline: 0, summary: 0 }
  const ctx = {
    calls,
    get(name) {
      if (name === 'llm') {
        return {
          stream: (options) => {
            const system = String(options.system ?? '')
            const isSummary = system.includes('JSON') && system.includes('大致情况')
            if (isSummary) {
              calls.summary += 1
              const rows = [{ sessionId: STEWARD, situation: '汇总-在跑', decisions: '无', acceptance: '无' }, { sessionId: CHILD, situation: '汇总-子会话', decisions: '无', acceptance: '无' }]
              return (async function* gen() {
                if (onSummary) await onSummary(calls.summary)
                yield { type: 'text-delta', text: JSON.stringify({ rows }) }
                yield { type: 'finish', reason: { kind: 'stop' } }
              })()
            }
            calls.outline += 1
            return (async function* gen() {
              if (onOutline) await onOutline(calls.outline)
              yield { type: 'text-delta', text: `目标：自动提纲第 ${calls.outline} 版\n已完成：无\n正在做：无\n阻碍：无` }
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      }
      if (name === 'sessionController') {
        return {
          projections: async () => ({ values: { modelSelection: { next: { provider: 'deepseek', model: 'chat-model' } } } }),
          state: async () => null,
          list: async () => ({ items: [] }),
        }
      }
      if (name === 'sessionQuery') {
        return {
          observeSession: async (id) => ({ events: (events[id] ?? []).slice(), dispose() {} }),
          readTitleSnapshot: async (id) => ({ title: { title: id === STEWARD ? '管家总仓' : id } }),
        }
      }
      if (name === 'modelController') return { catalog: async () => ({ default: null, groups: [] }) }
      return undefined
    },
  }
  return ctx
}

function makeHarness(options = {}) {
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD, ...(options.settings ?? {}) },
    watch: {
      [STEWARD]: { sessionId: STEWARD, alias: null, order: 0, pinned: true },
      [CHILD]: { sessionId: CHILD, alias: '小Y', order: 1, pinned: false },
      'session-a': { sessionId: 'session-a', alias: '甲', order: 2, pinned: false },
      'session-b': { sessionId: 'session-b', alias: '乙', order: 3, pinned: false },
    },
  })
  const ctx = makeCtx(options)
  const digest = createAutoDigest({ getCtx: () => ctx, ledger, logger: { warn() {} }, debounceMs: options.debounceMs ?? 5 })
  return { digest, ledger, ctx }
}

test('0.3.13 自动生成：默认开启，子会话完成一轮 → 提纲与汇总都重新生成并落库', async () => {
  const { digest, ledger, ctx } = makeHarness()
  assert.equal(digest.enabled(), true, '默认开启')
  digest.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await wait(AUTO_DIGEST_DEBOUNCE_MS)
  await digest.flush()
  assert.equal(ctx.calls.outline, 1, '提纲应重新生成一次')
  assert.equal(ctx.calls.summary, 1, '汇总应重新生成一次')
  const state = ledger.snapshot()
  assert.equal(state.outline[STEWARD].generatedBy, 'auto')
  assert.ok(state.outline[STEWARD].outline.includes('自动提纲第 1 版'))
  assert.equal(state.digest.summary.generatedBy, 'auto')
  assert.equal(state.digest.summary.rows.length, Object.keys(state.watch).length - 1, '汇总排除总管家')
  assert.equal(state.audit.some((entry) => entry.action === 'auto-digest'), true, '写审计')
  digest.dispose()
})

test('0.3.13 自动生成：生成期间多个子任务完成 → 丢弃旧待办，只按最新一次再跑一轮（不积压）', async () => {
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  let outlineCalls = 0
  const { digest, ctx, ledger } = makeHarness({
    events: {},
    onOutline: async (n) => {
      outlineCalls = n
      if (n === 1) await gate
    },
  })
  digest.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await wait(AUTO_DIGEST_DEBOUNCE_MS + 10)
  assert.equal(digest.running, true, '第一轮正在跑')
  // 第一轮还在跑的时候，连续三个会话完成
  digest.onSessionEvent({ id: 'session-a' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  digest.onSessionEvent({ id: 'session-b' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  digest.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await wait(20)
  assert.equal(digest.running, true, '仍只跑第一轮')
  assert.equal(digest.pending && digest.pending.sessionId, CHILD, '待办只保留最新一条（丢弃前面的）')
  assert.equal(digest.stats.coalesced, 2, '中间两条被合并丢弃')
  release()
  await wait(60)
  await digest.flush()
  assert.equal(ctx.calls.outline, 2, '总共只跑两轮（第一轮 + 最新一条的补跑），不积压成 4 轮')
  assert.equal(ctx.calls.summary, 2)
  assert.equal(digest.stats.runs, 2)
  const audit = ledger.snapshot().audit.filter((entry) => entry.action === 'auto-digest')
  assert.equal(audit.length, 2)
  assert.equal(audit[1].after.sessionId, CHILD, '补跑记录的是最新那条完成')
  digest.dispose()
})

test('0.3.13 自动生成：开关关闭后不自动生成（回退手动）', async () => {
  const { digest, ctx } = makeHarness({ settings: { autoDigest: { enabled: false } } })
  assert.equal(digest.enabled(), false)
  digest.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await wait(AUTO_DIGEST_DEBOUNCE_MS + 20)
  await digest.flush()
  assert.equal(ctx.calls.outline, 0, '关闭后不生成提纲')
  assert.equal(ctx.calls.summary, 0, '关闭后不生成汇总')
  digest.dispose()
})

test('0.3.13 自动生成：总管家自己的回合、总管家直接派出的子代理、不在常用范围内的会话都不触发', async () => {
  const { digest, ctx } = makeHarness()
  digest.onSessionEvent({ id: STEWARD }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  digest.onSubagentEnd({ id: 'sub-direct', parentSessionId: STEWARD, stopReason: 'completed' })
  digest.onSessionEvent({ id: OTHER }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await wait(AUTO_DIGEST_DEBOUNCE_MS + 20)
  await digest.flush()
  assert.equal(ctx.calls.outline, 0, '不能自激：总管家自己的回合与直派子代理不触发')
  assert.equal(ctx.calls.summary, 0)
  digest.dispose()
})

test('0.3.13 自动生成：常用会话下的子代理结束也算完成 → 触发重生成', async () => {
  const { digest, ctx } = makeHarness()
  digest.onSubagentEnd({ id: 'sub-child', parentSessionId: CHILD, stopReason: 'completed' })
  await wait(AUTO_DIGEST_DEBOUNCE_MS + 20)
  await digest.flush()
  assert.equal(ctx.calls.outline, 1)
  assert.equal(ctx.calls.summary, 1)
  digest.dispose()
})

test('0.3.13 自动生成：生成期间用户手动保存了提纲 → 不覆盖用户版本，汇总照常继续', async () => {
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: {
      [STEWARD]: { sessionId: STEWARD, alias: null, order: 0, pinned: true },
      [CHILD]: { sessionId: CHILD, alias: '小Y', order: 1, pinned: false },
    },
    outline: { [STEWARD]: { revision: 1, outline: '用户手改版', generatedAt: '2026-12-17T09:00:00.000Z', generatedBy: 'manual', turnsCovered: 1 } },
  })
  let touched = false
  const digest = createAutoDigest({
    getCtx: () => makeCtx({
      onOutline: async () => {
        if (touched) return
        touched = true
        // 模型还在跑的时候，用户把提纲改了一版并保存
        await ledger.mutate((s) => {
          s.outline[STEWARD] = { revision: 2, outline: '用户手改版 v2', generatedAt: '2026-12-17T09:05:00.000Z', generatedBy: 'manual', turnsCovered: 1 }
        })
      },
    }),
    ledger,
    logger: { warn() {} },
    debounceMs: 5,
  })
  digest.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await wait(AUTO_DIGEST_DEBOUNCE_MS + 20)
  await digest.flush()
  const state = ledger.snapshot()
  assert.equal(state.outline[STEWARD].revision, 2, '不覆盖用户保存的提纲')
  assert.equal(state.outline[STEWARD].outline, '用户手改版 v2')
  assert.equal(state.outline[STEWARD].generatedBy, 'manual')
  assert.equal(state.digest.summary.generatedBy, 'auto', '汇总不受提纲冲突影响，照常生成')
  digest.dispose()
})

test('0.3.13 自动生成：生成期间开关被关闭 → 在途结果不落库', async () => {
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: { [STEWARD]: { sessionId: STEWARD, alias: null, order: 0, pinned: true }, [CHILD]: { sessionId: CHILD, alias: '小Y', order: 1, pinned: false } },
  })
  let touched = false
  const digest = createAutoDigest({
    getCtx: () => makeCtx({
      onOutline: async () => {
        if (touched) return
        touched = true
        ledger.state.settings.autoDigest.enabled = false
      },
    }),
    ledger,
    logger: { warn() {} },
    debounceMs: 5,
  })
  digest.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await wait(AUTO_DIGEST_DEBOUNCE_MS + 20)
  await digest.flush()
  const state = ledger.snapshot()
  assert.equal(state.outline[STEWARD], undefined, '关闭开关后在途提纲结果不写入')
  assert.equal(state.digest.summary, undefined, '关闭开关后在途汇总结果不写入')
  assert.equal(state.digest.summary && state.digest.summary.generatedBy, undefined)
  digest.dispose()
})

test('0.3.13 自动生成：生成期间插件被卸载 → 在途结果不落库、不再补跑', async () => {
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: { [STEWARD]: { sessionId: STEWARD, alias: null, order: 0, pinned: true }, [CHILD]: { sessionId: CHILD, alias: '小Y', order: 1, pinned: false } },
  })
  let digest = null
  const ctx = makeCtx({
    onOutline: async () => {
      // 模拟插件卸载（dispose 在模型调用期间发生）
      digest.dispose()
    },
  })
  digest = createAutoDigest({ getCtx: () => ctx, ledger, logger: { warn() {} }, debounceMs: 5 })
  digest.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await wait(AUTO_DIGEST_DEBOUNCE_MS + 20)
  const state = ledger.snapshot()
  assert.equal(state.outline[STEWARD], undefined, '卸载后在途提纲结果不写入')
  assert.equal(state.digest.summary, undefined, '卸载后在途汇总结果不写入')
  assert.equal(digest.running, false, '卸载后不再有在跑任务')
})

test('0.3.13 自动生成：生成期间用户手动生成了汇总 → 不覆盖手动结果', async () => {
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: { [STEWARD]: { sessionId: STEWARD, alias: null, order: 0, pinned: true }, [CHILD]: { sessionId: CHILD, alias: '小Y', order: 1, pinned: false } },
  })
  let touched = false
  const digest = createAutoDigest({
    getCtx: () => makeCtx({
      onSummary: async () => {
        if (touched) return
        touched = true
        await ledger.mutate((s) => {
          s.digest = { summary: { rows: [{ sessionId: STEWARD, situation: '手动汇总' }], generatedAt: '2026-12-17T09:30:00.000Z', generatedBy: 'manual' } }
        })
      },
    }),
    ledger,
    logger: { warn() {} },
    debounceMs: 5,
  })
  digest.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await wait(AUTO_DIGEST_DEBOUNCE_MS + 20)
  await digest.flush()
  const state = ledger.snapshot()
  assert.equal(state.digest.summary.generatedBy, 'manual', '不覆盖用户手动生成的汇总')
  assert.equal(state.digest.summary.rows[0].situation, '手动汇总')
  digest.dispose()
})

test('0.3.13 设置 op：settings.autoDigest 切换开关并写审计，快照返回已落库的 summary', async () => {
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: { [STEWARD]: { sessionId: STEWARD, order: 0, pinned: true },[CHILD]:{sessionId:CHILD} },
    digest: { summary: { rows: [{ sessionId: STEWARD, situation: '管家内容' }, { sessionId: CHILD, situation: '已存汇总' }], generatedAt: '2026-12-17T10:00:00.000Z', generatedBy: 'auto' } },
  })
  const ops = createOps({
    getCtx: () => makeCtx(),
    ledger,
    confirms: createConfirmsStub(),
    getStewardId: () => STEWARD,
  })
  const before = await ops.handle('snapshot', {})
  assert.equal(before.ok, true)
  assert.equal(before.value.settings.autoDigest.enabled, true, '默认开启')
  assert.equal(before.value.summary.rows[0].situation, '已存汇总', '快照带已落库汇总')

  const off = await ops.handle('settings.autoDigest', { enabled: false })
  assert.equal(off.ok, true)
  assert.equal(off.value.settings.autoDigest.enabled, false, '关闭后快照立即反映')
  assert.equal(ledger.snapshot().audit.some((entry) => entry.action === 'auto-digest' && entry.after.enabled === false), true)

  const on = await ops.handle('settings.autoDigest', { enabled: true })
  assert.equal(on.ok, true)
  assert.equal(on.value.settings.autoDigest.enabled, true, '可再次开启')
})
