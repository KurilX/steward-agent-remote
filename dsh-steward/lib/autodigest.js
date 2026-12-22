// dsh-steward / lib/autodigest.js
// 0.3.13：子会话完成一轮后，默认自动重生成总管家提纲与常用会话汇总。
//
// 队列语义（按用户要求）：
//   - 同一时间只跑一轮（提纲 + 汇总）；
//   - 正在跑的时候又有子任务完成：不排队积压，直接丢弃之前待跑的，只保留「最新一次完成」这一条；
//   - 当前这轮跑完后，如果期间有新的完成，就按最新数据再跑一轮（最多再跑一次，期间继续合并）；
//   - 短防抖（默认 600ms）把几乎同时完成的多个会话合成一轮，省 token。
// 默认开启；settings.autoDigest.enabled === false 时关闭（回退为面板上的手动按钮）。
// 失败只记 logger.warn，不影响宿主；每个会话的完成判定与自动通知一致：
// 常用名单及其 agent 子会话，总管家自己的回合与总管家直接派出的子代理不触发。

import { buildRows, NO_ABORT_SIGNAL } from './observe.js'
import { generationConfig } from './generation.js'
import { liveRows } from './activity.js'
import { generateOutline } from './outline.js'
import { generateSessionSummaries } from './summary.js'

// 防抖窗口：几乎同时完成的多个会话合并成一次生成
export const AUTO_DIGEST_DEBOUNCE_MS = 600

function getService(ctx, name) {
  try {
    return ctx && typeof ctx.get === 'function' ? ctx.get(name) ?? null : null
  } catch {
    return null
  }
}

function reasonKind(reason) {
  if (typeof reason === 'string') return reason
  if (reason && typeof reason === 'object') {
    if (typeof reason.kind === 'string') return reason.kind
    if (typeof reason.message === 'string') return reason.message
  }
  return 'completed'
}

export function createAutoDigest({ getCtx, ledger, logger, debounceMs = AUTO_DIGEST_DEBOUNCE_MS }) {
  let timer = null
  let running = false
  let disposed = false
  // 待跑的最新一条完成事件；运行期间被覆盖（丢弃前面的，只保留最新）
  let pending = null
  // 供测试与诊断：跑了多少轮、合并丢弃了多少次
  const stats = { runs: 0, coalesced: 0 }

  const config = kind => generationConfig(ledger.snapshot().settings, kind)
  const enabled = () => config('outline').auto || config('summary').auto

  /** 会话是否在「常用名单或其 agent 子会话」范围内。 */
  async function inWatchedScope(ctx, sessionId, parentId) {
    const watch = ledger.snapshot().watch ?? {}
    if (watch[sessionId]) return true
    if (parentId && watch[parentId]) return true
    const subagents = getService(ctx, 'subagents')
    if (!subagents?.listDescendants) return false
    for (const id of Object.keys(watch)) {
      try {
        const entries = await subagents.listDescendants(id, NO_ABORT_SIGNAL)
        for (const entry of Array.isArray(entries) ? entries : []) {
          const childId = entry?.sessionId ?? entry?.id
          if (childId === sessionId) return true
        }
      } catch {
        /* 目录读不到就只按常用名单算 */
      }
    }
    return false
  }

  function schedule(sessionId, reason) {
    if (disposed || !enabled()) return
    if (pending !== null) stats.coalesced += 1
    // 直接覆盖：丢弃之前待跑的，只按最新一次完成时刻重新生成
    pending = { at: Date.now(), sessionId, reason }
    if (running) return
    // 重新计时：以最新一次完成的时刻为准做防抖，短时间连续完成只跑最后一次
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void run()
    }, debounceMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  async function runOnce() {
    const ctx = getCtx()
    const state = ledger.snapshot()
    const stewardId = state.settings.stewardId ?? null
    const outcome = { outline: false, summary: false, errors: [] }
    if (!enabled()) return outcome
    // 0.3.13：生成期间用户可能手改了提纲/手动生成了汇总，或关掉了开关/卸载了插件。
    // 记下开始时的版本，写回前再确认一次，避免用后台结果盖掉更新的手动结果。
    const outlineRevBefore = stewardId ? (state.outline?.[stewardId]?.revision ?? 0) : null
    const summaryAtBefore = state.digest?.summary?.generatedAt ?? null
    const stale = () => disposed || !enabled() || ledger.snapshot().settings.stewardId !== stewardId

    // 1) 总管家提纲：模型按常用会话摘录重新总结，直接落库（generatedBy: 'auto'）
    const outline = config('outline')
    if (stewardId && outline.auto) {
      try {
        const result = await generateOutline(ctx, stewardId, { ledger })
        if (stale()) {
          outcome.errors.push('提纲：生成期间自动生成已关闭或插件已卸载，结果未写入')
          logger?.warn?.('steward: auto-digest outline skipped (disabled or disposed)')
          return outcome
        }
        const current = ledger.snapshot()
        const currentRev = current.outline?.[stewardId]?.revision ?? 0
        if (JSON.stringify(config('outline')) !== JSON.stringify(outline)) {
          outcome.errors.push('提纲配置已变化，跳过写入')
        } else if (currentRev !== outlineRevBefore) {
          // 用户在这期间手改并保存了提纲：保留用户的最新版本，只跳过这一次提纲写入，汇总照常继续。
          outcome.errors.push('提纲：生成期间提纲已被手动保存，自动结果未覆盖')
          logger?.warn?.('steward: auto-digest outline skipped (saved manually meanwhile)')
        } else {
          await ledger.mutate((s) => {
            s.outline[stewardId] = {
              revision: (s.outline[stewardId]?.revision ?? 0) + 1,
              outline: result.outline,
              generatedAt: new Date().toISOString(),
              generatedBy: 'auto',
              turnsCovered: result.turnsCovered ?? 0,
            }
          })
          outcome.outline = true
        }
      } catch (err) {
        const message = err?.message ?? String(err)
        outcome.errors.push(`提纲：${message}`)
        logger?.warn?.(`steward: auto-digest outline failed: ${message}`)
      }
    }

    // 2) 常用会话汇总：与手动 summary op 同一条模型链，结果落库
    try {
      const summary = config('summary')
      if (stale() || !summary.auto) return outcome
      const entries = Object.values(ledger.snapshot().watch ?? {}).filter(e => e.sessionId !== stewardId)
      if (entries.length > 0) {
        const rows = await buildRows(ctx, entries)
        liveRows(rows,state)
        const targets = rows.map((row) => ({
          pendingSummary:row.pendingSummary,
          sessionId: row.sessionId,
          display: row.display || row.sessionId,
          status: row.status,
          modelLabel: row.model ? (row.model.label || [row.model.provider, row.model.model].filter(Boolean).join('/')) : '',
          pendingQuestions: row.pendingQuestions ?? 0,
          pendingCards: row.pendingCards ?? 0,
          queueCount: row.queueCount ?? 0,
          updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : null,
        }))
        const result = await generateSessionSummaries(ctx, targets, {
          ledger, previous: state.digest?.summary, anchorSessionId: stewardId || targets[0].sessionId,
        })
        if (stale() || JSON.stringify(config('summary')) !== JSON.stringify(summary)) {
          outcome.errors.push('汇总：生成期间自动生成已关闭或插件已卸载，结果未写入')
          logger?.warn?.('steward: auto-digest summary skipped (disabled or disposed)')
          return outcome
        }
        const current = ledger.snapshot()
        const currentAt = current.digest?.summary?.generatedAt ?? null
        if (currentAt !== summaryAtBefore) {
          outcome.errors.push('汇总：生成期间汇总已被手动生成，自动结果未覆盖')
          logger?.warn?.('steward: auto-digest summary skipped (generated manually meanwhile)')
        } else {
          await ledger.mutate((s) => {
            s.digest = s.digest && typeof s.digest === 'object' ? s.digest : {}
            s.digest.summary = { ...result, generatedBy: 'auto' }
          })
          outcome.summary = true
        }
      }
    } catch (err) {
      const message = err?.message ?? String(err)
      outcome.errors.push(`汇总：${message}`)
      logger?.warn?.(`steward: auto-digest summary failed: ${message}`)
    }
    return outcome
  }

  async function run() {
    if (disposed || running) return
    running = true
    try {
      while (!disposed && pending !== null) {
        const job = pending
        pending = null
        if (!enabled()) break
        const outcome = await runOnce()
        stats.runs += 1
        if (disposed) break
        try {
          await ledger.audit({
            action: 'auto-digest',
            target: (ledger.snapshot().settings.stewardId ?? '') || '',
            after: {
              sessionId: job.sessionId,
              reason: job.reason,
              outline: outcome.outline,
              summary: outcome.summary,
              errors: outcome.errors,
            },
            confirmation: 'n/a',
          })
        } catch {
          /* 审计失败不影响生成 */
        }
      }
    } catch (err) {
      logger?.warn?.(`steward: auto-digest failed: ${err?.message ?? String(err)}`)
    } finally {
      running = false
      // 极端情况下循环退出时又来了新完成事件：补一个防抖定时器
      if (!disposed && pending !== null && timer === null) {
        timer = setTimeout(() => {
          timer = null
          void run()
        }, debounceMs)
        if (typeof timer.unref === 'function') timer.unref()
      }
    }
  }

  async function noteCompletion(sessionId, parentId, reason) {
    if (disposed || !enabled()) return
    const stewardId = ledger.snapshot().settings.stewardId ?? null
    if (!stewardId || sessionId === stewardId) return
    // 总管家直接派出的子代理：结果本来就回到总管家，不再触发自动生成（与自动通知防循环一致）
    if (parentId && parentId === stewardId) return
    const ctx = getCtx()
    try {
      if (!(await inWatchedScope(ctx, sessionId, parentId))) return
    } catch {
      return
    }
    schedule(sessionId, reason)
  }

  /** 宿主 session/event：只关心 turn/end（总管家自己的回合不触发）。 */
  function onSessionEvent(session, event) {
    if (disposed || !event || typeof event !== 'object') return
    if (event.type !== 'turn/end') return
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || sessionId === '') return
    void noteCompletion(sessionId, null, reasonKind(event.data?.reason))
  }

  /** 宿主 subagent/end：常用会话下的子代理结束也算「子对话完成任务」。 */
  function onSubagentEnd(info) {
    if (disposed || !info || typeof info !== 'object') return
    const id = typeof info.id === 'string' ? info.id : ''
    const parent = typeof info.parentSessionId === 'string' ? info.parentSessionId : ''
    if (id === '' || parent === '') return
    void noteCompletion(id, parent, reasonKind(info.stopReason))
  }

  function dispose() {
    disposed = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pending = null
  }

  return {
    onSessionEvent,
    onSubagentEnd,
    dispose,
    enabled,
    stats,
    /** 测试用：直接等当前待跑队列跑完 */
    async flush() {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      await run()
    },
    get pending() {
      return pending
    },
    get running() {
      return running
    },
  }
}
