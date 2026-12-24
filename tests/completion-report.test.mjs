import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import {dispatchLongQuery} from '../dsh-steward/lib/long-query.js'
import { createLedger } from '../dsh-steward/lib/ledger.js'
import {createOps} from '../dsh-steward/lib/route.js'
import {createAutoNotify} from '../dsh-steward/lib/notify.js'
import {agenda} from '../dsh-steward/lib/planner.js'
import {createLedgerStub,createCtxStub,createConfirmsStub} from './helpers.mjs'
const selected={provider:'provider/x',model:'model/a'}
const chief='super'
const fm={enabled:true,boundOpenId:'sample-owner',appId:'test-app',boundChatId:'sample-dm',boundAt:1}
function fixture(extra={}) {
  const ledger=extra.ledger||createLedgerStub({settings:{stewardId:chief,feishu:{...fm}},watch:{a:{sessionId:'a',alias:'A'},b:{sessionId:'b',alias:'B'}}})
  const prompts=[],reports=[],raw=[],calls=[],errors=[]
  const switches=()=>{throw Error('must not change any session model')}
  const services={modelController:{catalog:async()=>({groups:[{id:selected.provider,models:[{id:selected.model}]}]})},
    sessionController:{list:async()=>({items:[]}),prompt:async x=>{prompts.push(x);return {accepted:true}},selectModel:switches},
    llm:{async *stream(x){calls.push(x);if(extra.gate)await extra.gate
      if(extra.chunks){yield* extra.chunks(x);return}
      yield {type:'text-delta',text:'汇总：已执行大小检查。'}
      yield {type:'finish',reason:extra.failure?'error':'stop'}}},agents:{get:()=>({model:{select:switches}})}}
  const ctx=createCtxStub(services), opts={getCtx:()=>ctx,ledger,logger:{warn:x=>errors.push(x)},
    pushCompletions:async x=>raw.push(x),pushReport:async(...x)=>reports.push(x)}
  const {handle}=createOps({...opts,getStewardId:()=>chief,confirms:createConfirmsStub()})
  const save=(selection,ownerHttp=true,patch={})=>handle('settings.generation',{kind:'completion',selection,...patch},{ownerHttp})
  const make=()=>createAutoNotify(opts); const notify=make()
  const event=(n=notify,id='a',turn=1,text='ok')=>{n.onSessionEvent({id},{type:'user/message',data:{source:{kind:'user',rpcId:id+'-'+turn},content:'test'}})
    n.onSessionEvent({id},{type:'assistant/message',data:{content:text}})
    n.onSessionEvent({id},{type:'turn/end',data:{turn,reason:'completed'}})}
  return {ledger,services,make,notify,save,event,prompts,reports,raw,calls,errors}
}
test('local owner persists selection, catalogue validation and clear; hostile remote cannot change provider',async t=>{
 const previous=process.env.DSH_HOME,dir=await fs.mkdtemp(path.join(os.tmpdir(),'steward-completion-model-'))
 process.env.DSH_HOME=dir
 t.after(async()=>{if(previous===undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME=previous;await fs.rm(dir,{recursive:true,force:true})})
 const ledger=createLedger(),f=fixture({ledger});t.after(()=>f.notify.dispose())
 assert.equal((await f.save(selected,false)).error.code,'steward/owner-only')
 assert.equal((await f.save(selected)).ok,true)
 assert.deepEqual(createLedger().snapshot().settings.generation.completion,{selection:selected})
 assert.equal((await f.save({...selected,model:'no'})).ok,false)
 assert.equal((await f.save(selected,true,{auto:false})).ok,false)
 assert.deepEqual(ledger.snapshot().settings.generation,{completion:{selection:selected}})
 assert.equal((await f.save(null)).ok,true)
 assert.equal(createLedger().snapshot().settings.generation.completion.selection,null)
})
test('watched turn → dedicated call only; checked model pair, bounded input, one timeline/DM and replay-safe batch',async t=>{
 const f=fixture();t.after(()=>f.notify.dispose());await f.save(selected)
 f.event(f.notify,'a',1,'done account=tester abc@local.dev');f.event(f.notify,'b',4,'completed tests');f.event(f.notify,'outside',1,'private-outside')
 await f.notify.flush();await f.notify.settleReports()
 assert.equal(f.prompts.length,0);assert.equal(f.raw.length,0);assert.equal(f.calls.length,1);assert.equal(f.reports.length,1)
 const request=f.calls[0],data=JSON.stringify(request.messages)
 assert.equal(request.provider,selected.provider);assert.equal(request.model,selected.model);assert.equal(request.tools,undefined)
 assert.match(data,/completed tests/);assert.doesNotMatch(data,/private-outside|abc@local.dev|account=tester/)
 const records=agenda(f.ledger.snapshot());assert.equal(records.length,1);assert.deepEqual(records[0].targets,['a','b']);assert.match(records[0].note,/已执行/)
 assert.equal(f.ledger.snapshot().digest.usage['session:super'][0].source,'任务完成总结')
 const again=f.make();t.after(()=>again.dispose());f.event(again,'a',1);f.event(again,'b',4);await again.flush();await again.settleReports()
 assert.equal(f.calls.length,1);assert.equal(f.reports.length,1);assert.equal(f.raw.length,0)
})
test('real registered-assistant dispatch path reports its return without a second steward turn',async t=>{
 const f=fixture();t.after(()=>f.notify.dispose());await f.save(selected)
 const cwd=path.dirname(process.execPath)
 const assistant=f.ledger.state.watch.a
 assistant.tag='管家助手'
 f.services.sessionController.list=async()=>({items:[{sessionId:chief,cwd},{sessionId:'a',cwd}]})
 f.services.sessionController.state=async()=>({running:false,queue:[],pendingInput:[]})
 const receipt=await dispatchLongQuery({ctx:createCtxStub(f.services),ledger:f.ledger,owner:chief,text:'检查示例',requestId:'from-owner',generic:true})
 assert.match(receipt.id,/^steward-work-/)
 assert.equal(f.prompts.length,1)
 const original=f.prompts[0]
 assert.equal(original.sessionId,'a');assert.equal(original.requestId,receipt.id)
 const session={id:'a'}
 f.notify.onSessionEvent(session,{type:'user/message',data:{source:{rpcId:original.requestId,kind:'user'},content:original.content}})
 f.notify.onSessionEvent(session,{type:'assistant/message',data:{content:'已检查示例'}})
 f.notify.onSessionEvent(session,{type:'turn/end',data:{turn:45,reason:'completed'}})
 await f.notify.flush();await f.notify.settleReports()
 assert.equal(f.ledger.state.longQueries[0].status,'returned')
 assert.equal(f.ledger.state.longQueries[0].turn,45)
 assert.equal(f.prompts.length,1,'no second request to the steward')
 assert.equal(f.raw.length,0,'dedicated report replaces that completion notice')
 assert.equal(f.calls.length,1);assert.equal(f.reports.length,1)
 assert.match(agenda(f.ledger.snapshot())[0].note,/已执行/)
})
test('unset runs isolated fallback; phone-only/direct children and scheduled notices never use this model',async t=>{
 const f=fixture();t.after(()=>f.notify.dispose());f.event();await f.notify.flush();await f.notify.settleReports();assert.equal(f.prompts.length,0);assert.equal(f.calls.length,0);assert.equal(f.raw.length,0);assert.equal(f.reports.length,1)
 await f.save(selected)
 f.notify.onSubagentEnd({id:'direct',parentSessionId:chief,stopReason:'completed',lastAssistantMessage:'direct completion'});await f.notify.flush()
 // Failing scheduled patrol has a known exception and needs no classifier model.
 f.notify.onSessionEvent({id:'b'},{type:'user/message',data:{source:{kind:'schedule',taskId:'schedule1'},content:'巡查'}})
 f.notify.onSessionEvent({id:'b'},{type:'turn/end',time:2,data:{turn:3,reason:'error'}})
 await f.notify.flush();await f.notify.settleReports();assert.equal(f.calls.length,0);assert.equal(f.reports.length,1)
 assert.ok(f.raw.flat().some(i=>i.sessionId==='direct'));assert.equal(f.prompts.length,0)
})
test('catalog outage, partial stream failure, and absent evidence keep marked snippets, no hidden fallback/replay',async t=>{
 for(const mode of ['catalog','finish','empty']){
 const f=fixture({failure:mode==='finish'});t.after(()=>f.notify.dispose());await f.save(selected)
 if(mode==='catalog')f.services.modelController.catalog=async()=>({groups:[]})
 f.event(f.notify,'a',12,mode==='empty'?'':'真实摘录');await f.notify.flush();await f.notify.settleReports()
 const row=agenda(f.ledger.snapshot())[0];assert.equal(row.generated,false);assert.equal(row.status,'summary_failed');assert.match(row.note,/未生成/);assert.doesNotMatch(row.note,/已执行大小检查/)
 assert.equal(f.calls.length,mode==='finish'?1:0);assert.equal(f.reports.length,1);assert.equal(f.prompts.length,0)
 }
})
test('slow report leaves ordinary queue free; reset or rebind cannot deliver stale results',async t=>{
 for(const change of ['binding','selection','owner','dispose']){
 let release;const f=fixture({gate:new Promise(r=>release=r)});t.after(()=>f.notify.dispose());await f.save(selected);f.event();await f.notify.flush()
 for(let i=0;i<30 && !f.calls.length;i++)await new Promise(r=>setImmediate(r))
 assert.equal(f.calls.length,1)
 if(change==='binding') f.ledger.state.settings.feishu.boundOpenId='different'
 if(change==='selection'){await f.save(null);f.event(f.notify,'b',2);await f.notify.flush();assert.equal(f.prompts.length,0)}
 if(change==='owner')f.ledger.state.settings.stewardId='different'
 if(change==='dispose')f.notify.dispose()
 release();await f.notify.settleReports();assert.equal(f.reports.length,change==="selection"?1:0);assert.equal(f.calls.length,1)
 }
})

const out=(text)=>({type:'text-delta',text})
const stop={type:'finish',reason:{kind:'stop'}}
const usage=outputTokens=>({type:'usage',usage:{inputTokens:123,outputTokens}})
test('reasoning budget exceeds 850; explicit stop is valid with or without usage',async t=>{
 for(const hasUsage of [true,false]){
  const f=fixture({chunks:x=>[
    {type:'reasoning-delta',text:'private reasoning, do not send'},
    out('**完成**：检查通过。'),stop,...(hasUsage?[usage(1700)]:[])
  ]})
  t.after(()=>f.notify.dispose());await f.save(selected);f.event();await f.notify.flush();await f.notify.settleReports()
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].maxTokens,4096)
  const row=agenda(f.ledger.snapshot())[0]
  assert.equal(row.status,'done');assert.equal(row.generated,true);assert.equal(row.summaryFailure,undefined)
  assert.equal(f.reports.length,1);assert.match(f.reports[0][0],/\*\*完成\*\*/)
  assert.doesNotMatch(f.reports[0][0],/private reasoning/)
  const metered=f.ledger.snapshot().digest.usage['session:super'][0]
  assert.equal(metered.output,hasUsage?1700:0);assert.equal(metered.missing,hasUsage?0:1)
 }
})
test('truncation, broken stream, upstream rejection and empty body retain distinct causes',async t=>{
 for(const [name,chunks,code,msg,output,providerCode] of [
  ['limit',x=>[out('不要展示这段半成品'),{type:'finish',reason:{kind:'max-tokens'}},usage(x.maxTokens)],'token_limit',/token 上限.*4096/,4096],
  ['silent disconnect',()=>[out('不要展示这段半成品')],'stream_interrupted',/未收到正常结束信号/,0],
  ['aborted frame',()=>[out('不要展示这段半成品'),{type:'finish',reason:'aborted'}],'stream_interrupted',/未收到正常结束信号/,0],
  ['empty',()=>[{type:'reasoning-delta',text:'不要展示这段半成品'},stop],'empty_output',/没有可显示的正文/,0],
  ['provider rejection',()=>[out('不要展示这段半成品'),{type:'error',error:{message:'PRIVATE-CREDENTIAL',status:429,code:11133}},{type:'finish',reason:{kind:'error'}},usage(233)],'provider_error',/HTTP 429.*11133/,233,'11133'],
  ['socket reset',()=>{throw Object.assign(Error('PRIVATE-CREDENTIAL'),{code:'ECONNRESET'})},'stream_interrupted',/输出流中断/,0],
  ['transport timeout',()=>{throw Object.assign(Error('PRIVATE-CREDENTIAL'),{code:'ETIMEDOUT'})},'timeout',/请求超时/,0],
  ['too long',()=>[out('长'.repeat(3001)),stop],'output_too_long',/超出安全长度/,0],
 ]){
  const f=fixture({chunks});t.after(()=>f.notify.dispose());await f.save(selected)
  f.event(f.notify,'a',13,'子会话原始摘录');await f.notify.flush();await f.notify.settleReports()
  const row=agenda(f.ledger.snapshot())[0]
  assert.equal(row.status,'summary_failed',name);assert.equal(row.generated,false,name)
  assert.equal(row.summaryFailure.code,code,name);assert.equal(row.summaryFailure.providerCode,providerCode,name)
  assert.match(row.note,msg,name);assert.match(row.note,/子会话原始摘录/)
  assert.match(f.reports[0][0],msg);assert.match(f.errors[0],new RegExp(code))
  assert.doesNotMatch(JSON.stringify([row.note,f.reports,f.errors]),/PRIVATE-CREDENTIAL|不要展示这段半成品/)
  assert.equal(f.ledger.snapshot().digest.usage['session:super'][0].output,output)
  assert.equal(f.ledger.snapshot().digest.usage['session:super'][0].missing,output===0?1:0)
  const again=f.make();t.after(()=>again.dispose());f.event(again,'a',13);await again.flush();await again.settleReports()
  assert.equal(f.calls.length,1,name);assert.equal(f.reports.length,1,name)
 }
})
test('background hard deadline cancels the stream and records timeout without a second request',async t=>{
 const f=fixture();t.after(()=>f.notify.dispose());await f.save(selected)
 let cancelled=false
 f.services.llm.stream=async function*(x){
  f.calls.push(x);yield out('不要展示这段半成品')
  await new Promise(resolve=>x.signal.addEventListener('abort',()=>{cancelled=true;resolve()},{once:true}))
 }
 const {runCompletionReport,captureSummaryRecipient}=await import('../dsh-steward/lib/completion-report.js')
 const recipient=captureSummaryRecipient(f.ledger.snapshot().settings.feishu)
 await runCompletionReport({ctx:createCtxStub(f.services),ledger:f.ledger,stewardId:chief,selection:selected,recipient,
  current:()=>true,pushReport:async(...x)=>f.reports.push(x),timeoutMs:30,
  items:[{sessionId:'a',target:'a',turn:40,title:'A',reply:'子会话原始摘录',reason:'completed'}]})
 assert.equal(cancelled,true);assert.equal(f.calls.length,1);assert.equal(f.reports.length,1)
 const row=agenda(f.ledger.snapshot())[0]
 assert.equal(row.summaryFailure.code,'timeout');assert.equal(row.status,'summary_failed')
 assert.doesNotMatch(row.note,/不要展示这段半成品/)
})
