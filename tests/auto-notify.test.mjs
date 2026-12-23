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

test('完成时不占主管家对话，摘录在时间线可查',async()=>{
 const {notify,prompts,ledger}=makeHarness()
 notify.onSessionEvent({id:CHILD},{type:'assistant/message',data:{content:'已核对 42 项'}})
 notify.onSessionEvent({id:CHILD},{type:'turn/end',data:{turn:3,reason:'completed'}})
 await notify.flush();await notify.settleReports()
 assert.equal(prompts.length,0);assert.equal(ledger.state.completions.length,1)
 assert.match(ledger.state.completions[0].note,/已核对 42 项/);notify.dispose()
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

test('常用会话下的子代理不唤醒主管家；同轮重放不重复购买总结',async()=>{
 const {notify,ledger,prompts}=makeHarness()
 const e={type:'turn/end',data:{turn:5,reason:'completed'}}
 notify.onSessionEvent({id:CHILD},e);notify.onSessionEvent({id:CHILD},e);await notify.flush();await notify.settleReports()
 notify.onSessionEvent({id:CHILD},e);await notify.flush();await notify.settleReports()
 assert.equal(ledger.state.completions.length,1);assert.equal(prompts.length,0)
 notify.onSubagentEnd({id:'sub-child',parentSessionId:CHILD,stopReason:'completed',lastAssistantMessage:'done'})
 await notify.flush();await notify.settleReports()
 assert.equal(prompts.length,0);assert.equal(ledger.state.completions.length,2);notify.dispose()
})
test('多会话同时结束合并成一次后台完成报告',async()=>{
 const {notify,ledger,prompts}=makeHarness()
 ledger.state.watch.b={sessionId:'b',alias:'B'}
 for(const id of [CHILD,'b'])notify.onSessionEvent({id},{type:'turn/end',data:{turn:1,reason:'completed'}})
 await notify.flush();await notify.settleReports()
 assert.equal(prompts.length,0);assert.equal(ledger.state.completions.length,1);assert.equal(ledger.state.completions[0].targets.length,2);notify.dispose()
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

test('0.3.5 自动通知：formatCompletionNotice 是纯函数，空列表返回空串', () => {
  assert.equal(formatCompletionNotice([]), '')
  assert.equal(formatCompletionNotice(null), '')
  const text = formatCompletionNotice([{ sessionId: 'a', label: '会话 A', reason: 'completed', reply: '好了' }])
  assert.ok(text.includes('会话 A（a）'))
  assert.equal(text.includes('好了'), false, '即使传入了 reply 也不写进通知正文')
  assert.equal(text.includes('结束原因'), false, '正常结束不写原因')
})
