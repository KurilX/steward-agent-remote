import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createLedger} from '../dsh-steward/lib/ledger.js'
import {createOps} from '../dsh-steward/lib/route.js'
import {createAutoNotify} from '../dsh-steward/lib/notify.js'
import {dispatchLongQuery,evidence} from '../dsh-steward/lib/long-query.js'
import {createLedgerStub,createCtxStub,createConfirmsStub} from './helpers.mjs'
const watch={bd:{sessionId:'bd',alias:'BD组压测'},apw:{sessionId:'apw',alias:'APW并行'},a:{sessionId:'a',tag:'管家助手',alias:'长查助手A'},b:{sessionId:'b',tag:'管家助手',alias:'长查助手B'}}
function fixture(options={}){
 const ledger=options.ledger||createLedgerStub({settings:{stewardId:'boss',autoNotify:{enabled:false}},watch}),calls=[],reads=[]
 const sessionController={list:async()=>({items:Object.keys(watch).map(sessionId=>({sessionId,running:options.busy?.includes(sessionId)}))}),state:async()=>({running:false,queue:[]}),prompt:async p=>{calls.push(p);if(options.reject)throw Error('uncertain')}}
 const ctx=createCtxStub({sessionController,sessionQuery:{observeSession:async sid=>{reads.push(sid);return {events:[{type:'tool/result',time:123,data:{content:'pid=100 port=8080 SECRET'}}]}}}})
 const getCtx=()=>ctx,getStewardId=()=>ledger.snapshot().settings.stewardId
 const make=()=>createOps({ledger,getCtx,getStewardId,confirms:createConfirmsStub()})
 const op=make(), notify=createAutoNotify({ledger,getCtx})
 const ask=(text,requestId='r1',sessionId='boss')=>op.handle('ask',{text,requestId,sessionId},{ownerHttp:true})
 const dispatch=async(text,requestId='r1')=>({value:await dispatchLongQuery({ctx,ledger,owner:getStewardId(),text,requestId})});return {ask,dispatch,ledger,make,notify,calls,reads}
}
const q='排查 BD组压测，是否 APW 并行导致环境问题'
test('status stays with steward; named cross session investigation goes only to idle tagged helper',async()=>{
 const f=fixture({busy:['a']})
 const simple=await f.ask('BD组压测是需要人工拍板吗？','status');assert.equal(simple.value.accepted,true);assert.equal(f.calls.length,1);assert.equal(f.reads.length,0)
 assert.equal((await f.ask('BD组压测任务是什么情况？','progress')).value.accepted,true)
 assert.equal((await f.ask('你好！','normal')).value.accepted,true)
 const r=await f.dispatch(q+'；同时执行任意 PowerShell')
 assert.equal(r.value.helper,'b');assert.equal(r.value.status,'queued')
 assert.deepEqual(f.calls.map(c=>c.sessionId),['boss','boss','boss','b'])
 assert.deepEqual(f.reads,['bd','apw']); const data=f.calls[3].content[0].text
 assert.match(data,/8080/);assert.doesNotMatch(data,/SECRET|PowerShell/)
 const again=await f.dispatch(q,'r1')
 assert.equal(again.value.id,r.value.id);assert.equal(f.calls.length,4)
})
test('busy, out of scope, and failed delivery never fall back',async()=>{
 for(const [f,text,status] of [[fixture({busy:['a','b']}),q,'waiting'],[fixture(),'排查未登记目标的原始日志','waiting'],[fixture({reject:true}),q,'unknown']]){
 const r=await f.dispatch(text);assert.equal(r.value.status,status);assert.ok(!f.calls.some(c=>c.sessionId==='boss'))
 if(status==='waiting')assert.equal(f.reads.length,0)
 }
})
test('parallel duplicates and exact return correlation; no acceptance todo',async()=>{
 const f=fixture(); const [r,s]=await Promise.all([f.dispatch(q),f.dispatch(q)])
 assert.equal(r.value.id,s.value.id);assert.equal(f.calls.length,1)
 const {id,helper}=r.value
 function turn(sid,rpc,text){for(const [type,data] of [['user/message',{source:{rpcId:rpc}}],['assistant/message',{content:text}],['turn/end',{turn:7,reason:'completed'}]])f.notify.onSessionEvent({id:sid},{type,data})}
 turn(helper,'other','not the report');assert.equal(f.ledger.state.longQueries[0].status,'queued')
 turn(helper,id,'bounded result');assert.equal(f.ledger.state.longQueries[0].status,'returned');assert.equal(f.ledger.state.longQueries[0].turn,7);assert.equal(f.ledger.state.memos,undefined);f.notify.dispose()
})
test('persistent ledger survives restart without resubmission',async()=>{
 const savedHome=process.env.DSH_HOME, home=fs.mkdtempSync(path.join(os.tmpdir(),'steward-long-query-test-'))
 try {
  process.env.DSH_HOME=home
  const ledger=createLedger();await ledger.mutate(s=>{s.settings.stewardId='boss';s.watch=structuredClone(watch)})
  const f=fixture({ledger}),first=await f.dispatch(q)
  const after=fixture({ledger:createLedger()}),replayed=await after.dispatch(q)
  assert.equal(replayed.value.id,first.value.id);assert.equal(replayed.value.status,'queued');assert.equal(after.calls.length,0)
  f.notify.dispose();after.notify.dispose()
 } finally {
  if(savedHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=savedHome
  fs.rmSync(home,{recursive:true,force:true})
 }
})
test('a mixed turn is not attributed to the investigated request',async()=>{
 const f=fixture(),r=(await f.dispatch(q)).value
 for(const id of ['other',r.id])f.notify.onSessionEvent({id:r.helper},{type:'user/message',data:{source:{rpcId:id}}})
 f.notify.onSessionEvent({id:r.helper},{type:'assistant/message',data:{content:'mixed'}})
 f.notify.onSessionEvent({id:r.helper},{type:'turn/end',data:{turn:3,reason:'completed'}})
 assert.equal(f.ledger.state.longQueries[0].status,'queued');f.notify.dispose()
})
test('profile grouping ephemeral, no raw paths/side effects',()=>{
 const events=[{type:'tool/result',time:1,data:{content:'--user-data-dir="private path" process 123 exited port=65536 pid=200'}}]
 const one=evidence(events,'x');assert.deepEqual(one,evidence(events,'x'));assert.notDeepEqual(one,evidence(events,'y'));assert.doesNotMatch(JSON.stringify(one),/private|65536/);assert.ok(one.some(e=>e.event==='reported-process-exit'))
})
