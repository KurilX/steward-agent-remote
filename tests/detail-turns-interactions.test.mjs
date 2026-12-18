// 回归锁（0.3.2）：
// 1) 真实 DSH 的 user/message 没有 data.turn，必须跟着 turn/start 归轮，否则所有用户消息都挤到第 0 轮；
// 2) turn/end 的 reason 是对象 { kind: 'completed' }，正常结束不显示、其他原因要可读，绝不出现 [object Object]；
// 3) 详情返回 interactions：按子会话分组，带「发过去的内容」与「子会话在发送之后的返回」。

import test from 'node:test'
import assert from 'node:assert/strict'

import { buildDetail, collectInteractions } from '../dsh-steward/lib/observe.js'
import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub } from './helpers.mjs'

const STEWARD = 'sess-steward'
const CHILD = 'sess-child'

function realStewardEvents() {
  return [
    { type: 'turn/start', data: { turn: 1 }, time: 1000, seq: 1 },
    { type: 'user/message', data: { content: [{ type: 'text', text: 'nihao' }] }, time: 1001, seq: 2 },
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '你好！有什么需要我帮忙的吗？' }] } }, time: 1002, seq: 3 },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, time: 1003, seq: 4 },
    { type: 'turn/start', data: { turn: 2 }, time: 2000, seq: 5 },
    { type: 'user/message', data: { content: [{ type: 'text', text: '帮我给它发个 nihao' }] }, time: 2001, seq: 6 },
    {
      type: 'tool/call', data: { turn: 2, callId: 'call-a', name: 'steward_ask', arguments: JSON.stringify({ session: CHILD, text: 'nihao', mode: 'queue' }) },
      time: 2002, seq: 7,
    },
    {
      type: 'tool/result',
      data: { turn: 2, message: { toolCallId: 'call-a', isError: false, content: [{ type: 'text', text: '已排队发给 sess-child：nihao' }] } },
      time: 2003, seq: 8,
    },
    { type: 'assistant/message', data: { turn: 2, message: { content: [{ type: 'text', text: '已把 nihao 发过去了。' }] } }, time: 2004, seq: 9 },
    { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } }, time: 2005, seq: 10 },
  ]
}

function ctxWith(eventMap) {
  return {
    get(name) {
      if (name === 'sessionQuery') {
        return {
          observeSession: async (id) => ({ events: (eventMap[id] || []).slice(), dispose() {} }),
          readTitleSnapshot: async (id) => ({ title: { title: id === CHILD ? '子会话标题' : '总管家' } }),
        }
      }
      if (name === 'sessionController') {
        return {
          state: async () => null,
          projections: async () => ({ values: {} }),
          list: async () => ({ items: [] }),
        }
      }
      return undefined
    },
  }
}

test('0.3.2 真实事件形状：user/message 跟着 turn/start 归到正确的轮', async () => {
  const detail = await buildDetail(ctxWith({ [STEWARD]: realStewardEvents() }), STEWARD, { turns: 6 })
  assert.deepEqual(detail.turns, [1, 2])
  assert.equal(detail.transcript.length, 2)
  const t1 = detail.transcript[0].blocks.filter((b) => b.kind === 'user').map((b) => b.text)
  const t2 = detail.transcript[1].blocks.filter((b) => b.kind === 'user').map((b) => b.text)
  assert.deepEqual(t1, ['nihao'], '第 1 轮的用户消息不应被后面的消息污染')
  assert.deepEqual(t2, ['帮我给它发个 nihao'], '第 2 轮的用户消息要归到第 2 轮，而不是全落到第 0 轮')
  assert.ok(detail.transcript[0].blocks.some((b) => b.kind === 'assistant' && b.text === '你好！有什么需要我帮忙的吗？'))
  assert.ok(detail.transcript[1].blocks.some((b) => b.kind === 'assistant' && b.text === '已把 nihao 发过去了。'))
})

test('0.3.2 turn/end 的对象原因：completed 不提示，非正常原因可读，不出现 [object Object]', async () => {
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '正常结束的一轮' }] } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'assistant/message', data: { turn: 2, message: { content: [{ type: 'text', text: '被打断的一轮' }] } } },
    { type: 'turn/end', data: { turn: 2, reason: { kind: 'cancelled' } } },
    { type: 'turn/start', data: { turn: 3 } },
    { type: 'turn/end', data: { turn: 3, reason: 'error' } },
  ]
  const detail = await buildDetail(ctxWith({ [STEWARD]: events }), STEWARD, { turns: 6 })
  const notes = detail.transcript.flatMap((turn) => turn.blocks.filter((b) => b.kind === 'note').map((b) => b.text))
  assert.equal(notes.some((text) => text.includes('completed')), false, 'completed 不该生成提示')
  assert.equal(notes.some((text) => text.includes('[object Object]')), false, '绝不能出现 [object Object]')
  assert.ok(notes.some((text) => text.includes('（结束原因：cancelled）')))
  assert.ok(notes.some((text) => text.includes('（结束原因：error）')))
  assert.equal(detail.text.includes('[object Object]'), false)
})

test('0.3.2 兼容旧数据：事件自带 data.turn 且没有 turn/start 时照旧归轮', async () => {
  const events = [
    { type: 'user/message', data: { turn: 1, content: [{ type: 'text', text: '问题' }] } },
    { type: 'user/message', data: { turn: 2, content: [{ type: 'text', text: '追问' }] } },
  ]
  const detail = await buildDetail(ctxWith({ [STEWARD]: events }), STEWARD, { turns: 6 })
  assert.deepEqual(detail.turns, [1, 2])
})

test('0.3.2 collectInteractions：按子会话分组，带发送内容与发送之后的返回', async () => {
  const events = realStewardEvents()
  const ctx = ctxWith({
    [CHILD]: [
      { type: 'assistant/message', data: { turn: 7, message: { content: [{ type: 'text', text: '这是发送之前的旧回复' }] } }, time: 100, seq: 1 },
      { type: 'assistant/message', data: { turn: 8, message: { content: [{ type: 'reasoning', text: ' ' }, { type: 'text', text: '你好！有什么需要我帮忙的？' }] } }, time: 2100, seq: 2 },
    ],
  })
  const interactions = await collectInteractions(ctx, events, { resolveName: async () => '子会话标题' })
  assert.equal(interactions.length, 1)
  const first = interactions[0]
  assert.equal(first.sessionId, CHILD)
  assert.equal(first.display, '子会话标题')
  assert.equal(first.sent.length, 1)
  assert.equal(first.sent[0].action, 'ask')
  assert.equal(first.sent[0].text, 'nihao')
  assert.equal(first.sent[0].mode, 'queue')
  assert.equal(first.sent[0].at, 2002)
  assert.ok(first.reply, '应拿到子会话回复')
  assert.equal(first.reply.text, '你好！有什么需要我帮忙的？')
  assert.equal(first.reply.at, 2100)
  assert.notEqual(first.reply.text, '这是发送之前的旧回复', '发送之前的旧回复不算这次操作的返回')
})

test('0.3.2 collectInteractions：一次发给多个子会话 → 每个一张卡片；发送失败的带上错误', async () => {
  const events = [
    { type: 'tool/call', data: { callId: 'c1', name: 'steward_ask', arguments: JSON.stringify({ session: 'a', text: '第一句', mode: 'queue' }) }, time: 500, seq: 1 },
    { type: 'tool/result', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '已排队发给 a' }] } }, time: 501, seq: 2 },
    { type: 'tool/call', data: { callId: 'c2', name: 'steward_ask', arguments: JSON.stringify({ session: 'b', text: '第二句', mode: 'steer' }) }, time: 600, seq: 3 },
    { type: 'tool/result', data: { message: { toolCallId: 'c2', isError: true, content: [{ type: 'text', text: '发送失败：cold' }] } }, time: 601, seq: 4 },
    { type: 'tool/call', data: { callId: 'c3', name: 'steward_ask', arguments: JSON.stringify({ session: 'a', text: '再补一句', mode: 'queue' }) }, time: 700, seq: 5 },
    { type: 'tool/result', data: { message: { toolCallId: 'c3', isError: false, content: [{ type: 'text', text: '已排队发给 a' }] } }, time: 701, seq: 6 },
  ]
  const ctx = ctxWith({
    a: [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好' }] } }, time: 800, seq: 1 }],
    b: [],
  })
  const interactions = await collectInteractions(ctx, events, { resolveName: async (id) => (id === 'a' ? '会话 A' : '会话 B') })
  assert.equal(interactions.length, 2)
  const groupA = interactions.find((item) => item.sessionId === 'a')
  const groupB = interactions.find((item) => item.sessionId === 'b')
  assert.equal(groupA.sent.length, 2, '同一个子会话的两次发送合并到一张卡片里')
  assert.deepEqual(groupA.sent.map((item) => item.text), ['第一句', '再补一句'])
  assert.equal(groupA.reply.text, '好')
  assert.equal(groupB.sent.length, 1)
  assert.equal(groupB.sent[0].mode, 'steer')
  assert.equal(groupB.sent[0].failed, true)
  assert.match(groupB.sent[0].error, /发送失败/)
  assert.equal(groupB.reply, null)
})

test('0.3.2 detail op 返回总管家自己的对话 + interactions，不再把子会话回复混进总管家文本', async () => {
  const ledger = createLedgerStub({
    watch: {
      [STEWARD]: { sessionId: STEWARD, alias: null, note: null, addedAt: '2026-01-01T00:00:00.000Z', addedBy: 'manual', order: 0, pinned: true, suggestReason: null },
      [CHILD]: { sessionId: CHILD, alias: '小Y', note: null, addedAt: '2026-01-01T00:00:00.000Z', addedBy: 'manual', order: 1, pinned: false, suggestReason: null },
    },
    settings: { stewardId: STEWARD },
  })
  const ctx = ctxWith({
    [STEWARD]: realStewardEvents(),
    [CHILD]: [{ type: 'assistant/message', data: { turn: 8, message: { content: [{ type: 'text', text: '你好！有什么需要我帮忙的？' }] } }, time: 2100, seq: 1 }],
  })
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(), getStewardId: () => STEWARD })
  const res = await ops.handle('detail', { sessionId: STEWARD, turns: 6, includeTools: true })
  assert.equal(res.ok, true, JSON.stringify(res))
  const value = res.value
  assert.equal(value.sessionId, STEWARD)
  assert.equal(value.interactions.length, 1)
  assert.equal(value.interactions[0].sessionId, CHILD)
  assert.equal(value.interactions[0].display, '小Y', '台账里有别名就用别名')
  assert.equal(value.interactions[0].sent[0].text, 'nihao')
  assert.equal(value.interactions[0].reply.text, '你好！有什么需要我帮忙的？')
  // 总管家自己的文本里只应有用户与总管家的话，不应混进子会话内容
  const stewardText = value.transcript.flatMap((turn) => turn.blocks.map((b) => b.text)).join('\n')
  assert.ok(stewardText.includes('帮我给它发个 nihao'))
  assert.ok(stewardText.includes('已把 nihao 发过去了。'))
  assert.equal(stewardText.includes('你好！有什么需要我帮忙的？'), false, '子会话回复只在卡片里，不混进总管家对话')
  assert.equal(value.text.includes('[object Object]'), false)
})
