import test from 'node:test'
import assert from 'node:assert/strict'
import { createLedgerStub } from './helpers.mjs'
import { sessionUsage, meteredStream } from '../dsh-steward/lib/usage.js'
import { createAutoNotify } from '../dsh-steward/lib/notify.js'
import { outlineInput } from '../dsh-steward/lib/outline.js'

test('每个模型按最终用量计数，单列插件调用和缺失记录', async () => {
  const ledger = createLedgerStub()
  const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 80 }
  const route = { provider:'p', model:'a' }
  const llm = { async *stream() { yield {type:'usage',usage}; yield {type:'finish'} } }
  for await (const chunk of meteredStream(llm,route,ledger,'s','提纲')) assert.ok(chunk)
  const event = {type:'assistant/message',data:{usage,message:{source:route}}}
  const stream = [{type:'chunk',chunk:{type:'usage',usage:{...usage,totalTokens:240}}}]
  assert.equal(sessionUsage([{type:'assistant/message',data:{stream}}])[0].input,220)
  const rows = sessionUsage([event,event,{type:'assistant/message',data:{message:{source:{model:'b'}}}}],ledger.state.digest.usage['session:s'])
  assert.deepEqual(rows.map(r=>[r.source,r.model,r.input,r.output,r.cache,r.missing]),[
    ['对话','p/a',360,40,160,0],['对话','b',0,0,0,1],['提纲','p/a',180,20,80,0],
  ])
})

test('管家提纲只读取常用会话，分配总字符预算', async () => {
  const reads = []
  const ctx = {get:()=>({observeSession:async id=>{
    reads.push(id)
    return {events:[{type:'user/message',data:{content:'任务'.repeat(5000)}}]}
  }})}
  const ids = ['owner',...Array.from({length:40},(_,i)=>'项目'+i)]
  const state = {settings:{stewardId:'owner'},watch:Object.fromEntries(ids.map(sessionId=>[sessionId,{sessionId,alias:sessionId}]))}
  const {detail} = await outlineInput(ctx,'owner',state)
  assert.deepEqual(reads,ids.slice(1))
  assert.ok(detail.text.length <= 6000 && detail.text.includes('项目39'))
})

test('常用与子会话通知独立于管家 prompt，重复和范围外事件不会推送', async () => {
  const ledger = createLedgerStub({settings:{stewardId:'chief'},watch:{a:{sessionId:'a'}}})
  const batches = []
  const notify = createAutoNotify({ledger,getCtx:()=>null,pushCompletions:async items=>batches.push(items)})
  for (const id of ['a','a','chief','other']) notify.onSessionEvent({id},{type:'turn/end',data:{turn:2}})
  notify.onSubagentEnd({id:'child',parentSessionId:'a'})
  notify.onSubagentEnd({id:'direct',parentSessionId:'chief'})
  await notify.flush()
  assert.deepEqual(batches[0].map(i=>i.sessionId),['a','child','direct'])
  notify.dispose()
})
