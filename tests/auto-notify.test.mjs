// 0.3.5 自动通知：子会话完成后通知总管家（lib/notify.js 单测，不连宿主）。
// 覆盖：只通知常用范围内的会话；总管家自己 / 总管家派出的子代理不通知（防循环）；
// 冷却窗口内同一会话重复 turn/end 只通知一次；多个会话同时完成合并成一条；
// 通知走 sessionController.prompt（queue）；没有总管家 / 已关闭自动通知时不发。

import test from 'node:test'
import assert from 'node:assert/strict'

import { createAutoNotify, formatCompletionNotice, NOTIFY_BATCH_MS } from '../dsh-steward/lib/notify.js'
import { createLedgerStub } from './helpers.mjs'

const STEWARD = 'sess-steward'
const CHILD = 'sess-child'
const OTHER = 'sess-other'

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeHarness({ settings } = {}) {
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD, ...(settings ?? {}) },
    watch: { [CHILD]: { sessionId: CHILD, alias: '小Y' } },
  })
  const prompts = []
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          prompt: async (request, signal) => {
            prompts.push({ request, hasSignal: Boolean(signal) })
            return { accepted: true }
          },
        }
      }
      if (name === 'sessionQuery') {
        return {
          readTitleSnapshot: async () => ({ title: { title: '子会话标题' } }),
          observeSession: async (id) => ({ events: [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: `来自 ${id} 的回复` }] } }, time: 1 }], dispose() {} }),
        }
      }
      return undefined
    },
  }
  const notify = createAutoNotify({ getCtx: () => ctx, ledger, logger: { warn() {} } })
  return { notify, ledger, prompts, ctx }
}

test('0.3.6 自动通知：常用会话完成一轮 → 以 queue 通知总管家，只给会话和原因，不带回复全文', async () => {
  const { notify, prompts } = makeHarness()
  notify.onSessionEvent({ id: CHILD }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '查完了，结果是 42' }] } } })
  notify.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await wait(NOTIFY_BATCH_MS + 120)
  assert.equal(prompts.length, 1, '应发出 1 条通知')
  const { request, hasSignal } = prompts[0]
  assert.equal(request.sessionId, STEWARD, '通知发给总管家')
  assert.equal(request.mode, 'queue', '排队，不打断总管家当前回合')
  assert.equal(hasSignal, true, '必须传 AbortSignal')
  const text = request.content[0].text
  assert.ok(text.includes('[自动通知]'), '带自动通知标记，便于总管家识别')
  assert.ok(text.includes('小Y'), '用别名显示子会话')
  assert.equal(text.includes('查完了，结果是 42'), false, '通知本身不塞子会话最后回复全文（长文本不进会话）')
  assert.equal(text.includes('最后回复'), false, '不再输出「最后回复」段落')
  assert.ok(text.includes('steward_detail'), '提示总管家先看事实再总结')
  notify.dispose()
})

test('0.3.5 自动通知：不在常用名单里的会话、总管家自己的回合都不通知', async () => {
  const { notify, prompts } = makeHarness()
  notify.onSessionEvent({ id: OTHER }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  notify.onSessionEvent({ id: STEWARD }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await wait(NOTIFY_BATCH_MS + 120)
  assert.equal(prompts.length, 0, '不该通知陌生会话，也不能自激通知总管家自己')
  notify.dispose()
})

test('0.3.5 自动通知：总管家派出的子代理结束时不回头通知（防循环）', async () => {
  const { notify, prompts } = makeHarness()
  notify.onSubagentEnd({ id: 'sub-1', parentSessionId: STEWARD, stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: '子代理结果' }] })
  await wait(NOTIFY_BATCH_MS + 120)
  assert.equal(prompts.length, 0, '总管家自己派出的子代理结果已经回到总管家，不再通知')
  notify.dispose()
})

test('0.3.5 自动通知：常用会话下面的子代理结束 → 通知总管家', async () => {
  const { notify, prompts } = makeHarness()
  notify.onSubagentEnd({ id: 'sub-child', parentSessionId: CHILD, stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: '子代理把测试跑完了' }] })
  await wait(NOTIFY_BATCH_MS + 120)
  assert.equal(prompts.length, 1)
  const text = prompts[0].request.content[0].text
  assert.equal(text.includes('子代理把测试跑完了'), false, '通知不带子代理的最后回复全文')
  assert.ok(text.includes('sub-child'))
  notify.dispose()
})

test('0.3.5 自动通知：同一轮 / 冷却时间内重复 turn/end 只通知一次', async () => {
  const { notify, prompts } = makeHarness()
  const event = { type: 'turn/end', data: { turn: 5, reason: { kind: 'completed' } } }
  notify.onSessionEvent({ id: CHILD }, event)
  notify.onSessionEvent({ id: CHILD }, event)
  await wait(NOTIFY_BATCH_MS + 120)
  assert.equal(prompts.length, 1, '同一轮只通知一次')
  // 同一轮号再来（例如重放）也不重复
  notify.onSessionEvent({ id: CHILD }, event)
  await wait(NOTIFY_BATCH_MS + 120)
  assert.equal(prompts.length, 1, '同一轮重放不重复通知')
  notify.dispose()
})

test('0.3.5 自动通知：多个会话同时完成合并成一条', async () => {
  const ledger = createLedgerStub({
    settings: { stewardId: STEWARD },
    watch: {
      [CHILD]: { sessionId: CHILD, alias: '小Y' },
      'sess-b': { sessionId: 'sess-b', alias: '小Z' },
    },
  })
  const prompts = []
  const ctx = {
    get(name) {
      if (name === 'sessionController') return { prompt: async (request) => { prompts.push(request); return { accepted: true } } }
      return undefined
    },
  }
  const notify = createAutoNotify({ getCtx: () => ctx, ledger, logger: { warn() {} } })
  notify.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  notify.onSessionEvent({ id: 'sess-b' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error' } } })
  await wait(NOTIFY_BATCH_MS + 120)
  assert.equal(prompts.length, 1, '同时完成的多个会话合成一条通知')
  const text = prompts[0].content[0].text
  assert.ok(text.includes('2 个子会话'))
  assert.ok(text.includes('小Y') && text.includes('小Z'))
  assert.ok(text.includes('结束原因 error'), '非正常结束要写明原因')
  notify.dispose()
})

test('0.3.5 自动通知：没有总管家 / 显式关闭自动通知时不发', async () => {
  const noSteward = makeHarness({ settings: { stewardId: null } })
  noSteward.notify.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await wait(NOTIFY_BATCH_MS + 120)
  assert.equal(noSteward.prompts.length, 0)
  noSteward.notify.dispose()

  const disabled = makeHarness({ settings: { autoNotify: { enabled: false } } })
  disabled.notify.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await wait(NOTIFY_BATCH_MS + 120)
  assert.equal(disabled.prompts.length, 0)
  disabled.notify.dispose()
})

test('0.3.5 自动通知：通知发送失败不影响宿主，不抛出', async () => {
  const ledger = createLedgerStub({ settings: { stewardId: STEWARD }, watch: { [CHILD]: { sessionId: CHILD } } })
  const warnings = []
  const ctx = { get: (name) => (name === 'sessionController' ? { prompt: async () => { throw new Error('boom') } } : undefined) }
  const notify = createAutoNotify({ getCtx: () => ctx, ledger, logger: { warn: (line) => warnings.push(line) } })
  notify.onSessionEvent({ id: CHILD }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await wait(NOTIFY_BATCH_MS + 120)
  assert.ok(warnings.some((line) => line.includes('auto-notify failed')), '失败只记警告')
  notify.dispose()
})

test('0.3.5 自动通知：formatCompletionNotice 是纯函数，空列表返回空串', () => {
  assert.equal(formatCompletionNotice([]), '')
  assert.equal(formatCompletionNotice(null), '')
  const text = formatCompletionNotice([{ sessionId: 'a', label: '会话 A', reason: 'completed', reply: '好了' }])
  assert.ok(text.includes('会话 A（a）'))
  assert.equal(text.includes('好了'), false, '即使传入了 reply 也不写进通知正文')
  assert.equal(text.includes('结束原因'), false, '正常结束不写原因')
})
