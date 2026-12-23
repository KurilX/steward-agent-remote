import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import {createOps,createRoute} from '../dsh-steward/lib/route.js'
import {dispatchLongQuery,finishLongQuery} from '../dsh-steward/lib/long-query.js'
import {createLedgerStub,createCtxStub,createConfirmsStub} from './helpers.mjs'
const dir=os.tmpdir(), other=path.join(dir,'another-project'), p={openId:'user',chatId:'dm',appId:'app',boundAt:'bound'}
function fixture({worker=true,dir2=dir,state=()=>({running:false,queue:[]}),prompt=()=>({accepted:true})}={}){
 const ledger=createLedgerStub({settings:{stewardId:'root',feishu:{boundOpenId:p.openId,boundChatId:p.chatId,appId:p.appId,boundAt:p.boundAt}},watch:{root:{sessionId:'root',tag:'管家助手'},unrelated:{sessionId:'unrelated',note:'PRIVATE-NOTE'},...(worker?{worker:{sessionId:'worker',tag:'管家助手'}}:{})}})
 const calls=[],created=[],requests=new Map()
 const sessionController={list:async()=>({items:[{sessionId:'root',cwd:dir},{sessionId:'worker',cwd:dir2},{sessionId:'unrelated',cwd:dir}]}),state:async({sessionId})=>state(sessionId),prompt:async r=>{calls.push(r);return prompt(r)},create:async r=>{created.push(r);return {sessionId:'new'}},rename:async()=>{}}
 let fetchRoute
 const ctx=createCtxStub({sessionController,connection:{fetch:{register:def=>{fetchRoute=def.fetch}}}}),getStewardId=()=>ledger.state.settings.stewardId
 const deps={getStewardId,getCtx:()=>ctx,ledger,requests,confirms:createConfirmsStub()}
 const ops=createOps(deps);createRoute(deps)()
 const panel=async(text,requestId='original')=>(await fetchRoute(new Request('https://example.invalid/api/steward',{method:'POST',body:JSON.stringify({op:'owner.ask',body:{sessionId:'root',text,requestId}})}))).json()
 const dispatch=(text,requestId='one')=>dispatchLongQuery({ctx,ledger,owner:'root',text,requestId,generic:true}).then(value=>({value}))
 const ask=(text,requestId='one',trusted={ownerHttp:true})=>ops.handle('ask',{sessionId:'root',text,requestId},trusted)
 return {ops,ask,panel,dispatch,ledger,requests,calls,created}
}
test('owner panel sends ordinary work, followups, and quiet greetings to original steward turn, independent of helper state',async()=>{
 const texts=['可以帮我修改 README 吗？','  接着上一步。  ','在吗？','帮我创建一个管家助手']
 for(const opt of [{},{worker:false},{dir2:other},{state:()=>new Promise(()=>{})}]){
   const f=fixture(opt)
   for (const [i,text] of texts.entries())assert.deepEqual((await f.panel(text,'same-panel-'+i)).value,{accepted:true})
   assert.deepEqual(f.calls.map(r=>[r.sessionId,r.mode,r.content[0].text]),texts.map(t=>['root','queue',t]))
   assert.equal(f.requests.size,0);assert.equal(f.ledger.state.longQueries?.length??0,0)
 }
})
test('explicit helper handoff still queues within scope and excludes an existing lease',async()=>{
 const f=fixture()
 const [a,b]=await Promise.all([f.dispatch('可以帮我修改 README 吗？'),f.dispatch('可以帮我修改 README 吗？')]);assert.equal(a.value.id,b.value.id)
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].sessionId,'worker');assert.equal(f.calls[0].mode,'queue')
 assert.match(f.calls[0].content[0].text,/修改 README/);assert.doesNotMatch(f.calls[0].content[0].text,/PRIVATE-NOTE/)
 assert.equal((await f.dispatch('another job','two')).value.status,'waiting')
 assert.match((await f.ask('/tasks')).value.message,/宿主已接受/)
 await finishLongQuery(f.ledger,'unrelated',a.value.id,2,'completed',true);assert.equal(f.ledger.state.longQueries[0].status,'queued')
 await finishLongQuery(f.ledger,'worker',a.value.id,2,'completed',true);assert.equal((await f.dispatch('third job','three')).value.status,'queued')
 assert.doesNotMatch(JSON.stringify(f.ledger.state.longQueries),/README/)
})
test('missing, occupied, queued, waiting for user, unconfirmed state or mismatched workspace never becomes a root task',async()=>{
 for(const [opt,reason] of [[{worker:false},'none'],[{dir2:other},'workspace'],
   [{state:()=>({running:true,queue:[]})},'busy'],[{state:()=>({running:false,queue:['busy']})},'busy'],
   [{state:()=>({running:false,queue:[],pendingInput:['approval']})},'busy'],[{state:()=>({})},'unknown']]){
  const f=fixture(opt),r=await f.dispatch('做一份报告');assert.equal(r.value.status,'waiting');assert.equal(r.value.needsHelper,reason==='none')
  assert.equal(r.value.reasonCode,reason);assert.equal(/\/helper/.test(r.value.message),reason==='none');assert.equal(f.calls.length,0)
 }
})
test('worker that becomes busy between discovery and handoff is not queued or interrupted',async()=>{
 let reads=0;const f=fixture({state:()=>({running:++reads>1,queue:[]})})
 const r=await f.dispatch('草拟报告');assert.equal(r.value.status,'waiting');assert.equal(r.value.needsHelper,false);assert.equal(r.value.reasonCode,'busy');assert.equal(f.calls.length,0)
})
test('a legacy long-query alias alone never opts a worker into arbitrary tasks',async()=>{
 const f=fixture();Object.assign(f.ledger.state.watch.worker,{tag:'',alias:'长查助手A'})
 const r=await f.dispatch('修改文件');assert.equal(r.value.status,'waiting');assert.equal(f.calls.length,0)
})
test('hung prompt cannot block the steward; reserved, not a fake acceptance; duplicate reuses exact receipt',async()=>{
 let settle;const f=fixture({prompt:()=>new Promise(r=>{settle=r})})
 const start=Date.now(),r=await f.dispatch('请实现新功能');assert.ok(Date.now()-start<1500);assert.equal(r.value.status,'reserved');assert.equal(r.value.accepted,false)
 assert.equal((await f.ask('/tasks','hist')).value.statusReply,true);assert.equal((await f.dispatch('请实现新功能')).value.status,'reserved')
 assert.equal(f.calls.length,1);settle({accepted:true});await new Promise(r=>setImmediate(r));assert.equal((await f.dispatch('请实现新功能')).value.status,'queued')
})
test('timeout/error/host refusal do not replay on root or auto-create helpers',async()=>{
 for(const [prompt,status] of [[()=>{throw Error('lost ack')},'unknown'],[()=>({accepted:false}),'waiting']]){
  const f=fixture({prompt});assert.equal((await f.dispatch('写个测试')).value.status,status);assert.equal((await f.dispatch('写个测试')).value.status,status);assert.equal(f.calls.length,1);assert.equal(f.created.length,0)
 }
})
test('explicit helper creation is control-plane only, needs owner confirmation, duplicate confirmation does not create twice',async()=>{
 const f=fixture({worker:false})
 assert.match((await f.ask('/helper')).value.message,/绝对路径/)
 const q='/helper '+dir;await f.ask(q,'c');await f.ask(q,'c');assert.equal(f.requests.size,1);assert.equal(f.created.length,0);assert.equal(f.calls.length,0)
 const id=[...f.requests.keys()][0]
 assert.equal((await f.ops.handle('session.confirm',{id,accept:true,ownerHttp:true})).ok,false)
 assert.equal((await f.ops.handle('session.confirm',{id,accept:true},{privateOwner:p})).ok,true)
 assert.equal((await f.ops.handle('session.confirm',{id,accept:true},{ownerHttp:true})).ok,false)
 assert.match((await f.ask(q,'c')).value.message,/已.*处理/);assert.equal(f.requests.size,0)
 assert.deepEqual(f.created,[{cwd:dir}]);assert.equal(f.ledger.state.watch.new.tag,'管家助手');assert.equal(f.calls.length,0)
})
test('legacy queued work remains visible and accepts its exact delayed receipt; new text does not replay it',async()=>{
 const f=fixture()
 f.ledger.state.longQueries=[{id:'steward-work-legacy',owner:'root',helper:'worker',generic:true,status:'queued',at:Date.now(),label:'助手'}]
 await f.panel('接着刚才说的');assert.equal(f.calls[0].sessionId,'root')
 assert.match((await f.ask('/tasks')).value.message,/宿主已接受/)
 await finishLongQuery(f.ledger,'worker','steward-work-legacy',3,'completed',true)
 assert.match((await f.ask('/tasks')).value.message,/助手已回传/)
 assert.equal(f.calls.length,1)
})
test('only authenticated owner panel or bound private recipient sends to steward; body flags/other chats cannot deputize',async()=>{
 const f=fixture()
 for(const trusted of [{},{privateOwner:{...p,chatId:'group'}},{privateOwner:{...p,boundAt:'old'}}]){
  const r=await f.ops.handle('ask',{sessionId:'root',text:'写报告',ownerHttp:true,privateOwner:p},trusted);assert.equal(r.error.code,'steward/owner-only')
 }
 assert.equal(f.calls.length,0);assert.equal((await f.ask('写报告','fs1',{privateOwner:p})).value.accepted,true);assert.deepEqual(f.calls.map(r=>r.sessionId),['root'])
})
