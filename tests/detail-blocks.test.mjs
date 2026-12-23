// 红灯基准：详情结构化与系统注入（PRD US-002 / FR-4 / FR-5）。
// 现状：buildDetail 只返回 text 字符串；<system-reminder> 与用户正文无区分，无折叠。
// 运行：node --test tests/

import test from 'node:test'
import assert from 'node:assert/strict'

import { buildDetail } from '../dsh-steward/lib/observe.js'
import { createCtxStub } from './helpers.mjs'

function ctxWithEvents(events) {
  return createCtxStub({
    sessionQuery: {
      observeSession: async () => ({ events, dispose: () => {} }),
    },
    sessionController: {
      state: async () => null,
      projections: async () => ({ values: {} }),
    },
  })
}

const REMINDER = '<system-reminder>你是总管家，请先读台账</system-reminder>'

test('US-002/FR-4 buildDetail 返回 transcript 结构化块', async () => {
  const events = [
    { type: 'user/message', data: { turn: 1, content: [{ type: 'text', text: '帮我看看这个报错' }] } },
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '好的，沃先看。' }] } } },
  ]
  const detail = await buildDetail(ctxWithEvents(events), 'sess-1', { turns: 6 })
  assert.ok(Array.isArray(detail.transcript), 'detail.transcript 应是数组')
  assert.equal(detail.transcript.length, 1)
  const blocks = detail.transcript[0].blocks
  assert.ok(Array.isArray(blocks))
  assert.equal(blocks[0].kind, 'user')
  assert.equal(blocks[0].text, '帮我看看这个报错')
  assert.equal(blocks[1].kind, 'assistant')
})

test('US-002/FR-4 系统注入块独立归类，不混入 user 正文', async () => {
  const events = [
    {
      type: 'user/message',
      data: {
        turn: 1,
        content: [
          { type: 'text', text: REMINDER },
          { type: 'text', text: '这是我真正说的话' },
        ],
      },
    },
  ]
  const detail = await buildDetail(ctxWithEvents(events), 'sess-1', { turns: 6 })
  const blocks = detail.transcript[0].blocks
  const injected = blocks.filter((b) => b.kind === 'system-injection')
  const user = blocks.filter((b) => b.kind === 'user')
  assert.equal(injected.length, 1, '系统注入应单独成块')
  assert.match(injected[0].text, /system-reminder/)
  assert.equal(injected[0].collapsed, true, '系统注入默认折叠')
  assert.equal(user.length, 1)
  assert.equal(user[0].text, '这是我真正说的话')
  assert.doesNotMatch(user[0].text, /system-reminder/)
})

test('US-002/FR-4 兼容字段：text 与 turns（数字数组）保持原形', async () => {
  const events = [
    { type: 'user/message', data: { turn: 1, content: [{ type: 'text', text: '问题' }] } },
    { type: 'user/message', data: { turn: 2, content: [{ type: 'text', text: '追问' }] } },
  ]
  const detail = await buildDetail(ctxWithEvents(events), 'sess-1', { turns: 6 })
  assert.equal(typeof detail.text, 'string')
  assert.deepEqual(detail.turns, [1, 2])
  assert.equal(detail.totalTurns, 2)
})

test('US-002/FR-5 长消息默认折叠并保留全文', async () => {
  const long = '字'.repeat(1200)
  const events = [{ type: 'user/message', data: { turn: 1, content: [{ type: 'text', text: long }] } }]
  const detail = await buildDetail(ctxWithEvents(events), 'sess-1', { turns: 6 })
  const block = detail.transcript[0].blocks.find((b) => b.kind === 'user')
  assert.ok(block, '应能找到 user 块')
  assert.equal(block.collapsed, true, '长消息默认折叠')
  assert.equal(block.text.length, 1200, '展开后要能拿到全文（折叠不丢字）')
  assert.ok(block.lineCount >= 1)
})

test('US-002/FR-4 旧文本视图里系统注入也不冒充用户', async () => {
  const events = [
    {
      type: 'user/message',
      data: {
        turn: 1,
        content: [
          { type: 'text', text: REMINDER },
          { type: 'text', text: '真正的话' },
        ],
      },
    },
  ]
  const detail = await buildDetail(ctxWithEvents(events), 'sess-1', { turns: 6 })
  assert.match(detail.text, /真正的话/)
  assert.doesNotMatch(detail.text, /system-reminder/, '兼容文本里不应把系统注入当用户正文')
})

test('图片消息在对话中有标记，共享详情不含图片字节、索引或私有文件名',async()=>{
 const content=[{type:'image',attachment:{attachmentId:'private-index',name:'private-file',mediaType:'image/png'}},{type:'text',text:'配文'}]
 const d=await buildDetail(ctxWithEvents([{type:'user/message',data:{turn:1,content}}]),'sess-1')
 assert.equal(d.transcript[0].blocks.map(b=>b.text).join('\n'),'[图片附件]\n配文');assert.doesNotMatch(JSON.stringify(d),/private-index|private-file/)
})
