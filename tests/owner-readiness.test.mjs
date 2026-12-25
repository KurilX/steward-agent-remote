import test from 'node:test'
import assert from 'node:assert/strict'
import {createCtxStub,createLedgerStub} from './helpers.mjs'
import {createOrchestration} from '../dsh-steward/lib/orchestration.js'
import {createOps} from '../dsh-steward/lib/route.js'

function fixture(t,options={}){
 const state={live:null,session:null,loads:[],prompts:0,notices:0,allow:true,guardWorks:true}
 const agent={id:'bound',session:{id:'bound'}}
 const publish=()=>{state.live=agent;state.session=agent.session;return {agent}}
 const ledger=createLedgerStub({settings:{stewardId:'bound'}})
 const controller={list:async()=>({items:[]}),state:async()=>({}),
   prompt:async()=>{state.prompts++},
   resolveAgent:async id=>{state.loads.push(id);return options.resolve?options.resolve({state,agent,publish}):publish()}}
 const services={sessionController:controller,agents:{get:id=>state.live?.id===id?state.live:null},
   sessions:{get:id=>state.session?.id===id?state.session:null},
   remoteAccess:{allows:({kind,id})=>state.allow&&kind==='session'&&id==='bound'}}
 if(options.noResolver)delete controller.resolveAgent
 if(options.noRegistry)delete services.sessions
 const ctx=createCtxStub(services)
 let guard
 ctx.tools={guard:f=>{guard=f;return ()=>{guard=null}},checkGuards:exec=>state.guardWorks?{reason:guard?.(exec)}:undefined}
 const o=createOrchestration({getCtx:()=>ctx,ledger,send:async()=>{state.notices++},ownerRestoreMs:options.ms??1500})
 t.after(o.start())
 const ops=createOps({getCtx:()=>ctx,ledger,getStewardId:()=>ledger.state.settings.stewardId,orchestration:o,requests:new Map()})
 return {state,o,ledger,controller,call:(action,scope={ownerHttp:true},extra={})=>ops.handle('supervisor.orchestration',{action,...extra},scope)}
}
test('cold readiness: passive poll and off-state ingress do not load; only local explicit refresh may load the bound owner',async t=>{
 const f=fixture(t)
 assert.equal((await f.call('get')).value.reasonCode,'owner-cold')
 assert.equal((await f.call('refresh',{})).ok,false)
 assert.equal((await f.call('refresh',{privateOwner:{openId:'private'}})).ok,false)
 assert.equal(await f.o.prepareIngress('bound','x',{text:'test',authorized:()=>true}),null)
 await f.o.tick()
 assert.deepEqual(f.state.loads,[])
 const [a,b]=await Promise.all([f.call('refresh',undefined,{sessionId:'other'}),f.call('refresh')])
 for(const r of [a,b]){assert.equal(r.value.reasonCode,'ready');assert.equal(r.value.supported,true);assert.equal(r.value.enabled,false);assert.deepEqual(r.value.jobs,[])}
 assert.deepEqual(f.state.loads,['bound'])
 assert.equal((await f.call('get')).value.reasonCode,'ready')
 assert.equal(f.state.prompts+f.state.notices,0)
 assert.equal((await f.call('configure',undefined,{enabled:true})).value.enabled,true)
 assert.equal(f.o.summaryRecipient(),null)
 assert.match((await f.o.propose({action:'delegate',goal:'no turn'})).message,/未创建任务/)
 assert.equal(f.o.view().jobs.length,0)
})
test('cold readiness: missing host features or denied access never invoke the resolver',async t=>{
 for(const options of [{noResolver:true},{noRegistry:true}]){
   const f=fixture(t,options);assert.equal((await f.call('refresh')).value.reasonCode,'owner-manual');assert.deepEqual(f.state.loads,[])
 }
 const f=fixture(t);f.state.allow=false
 assert.equal((await f.call('refresh')).value.reasonCode,'owner-forbidden');assert.deepEqual(f.state.loads,[])
})
test('cold readiness: concurrent rebinding or grant revocation prevents a successful refresh',async t=>{
 for(const mode of ['rebound','revoked']){
   let enter,release
   const started=new Promise(r=>enter=r),gate=new Promise(r=>release=r)
   const f=fixture(t,{resolve:async({publish})=>{enter();await gate;return publish()}})
   const pending=f.call('refresh');await started
   if(mode==='rebound')f.ledger.state.settings.stewardId='another';else f.state.allow=false
   release()
   const r=(await pending).value;assert.equal(r.supported,false);assert.equal(r.enabled,false);assert.deepEqual(f.state.loads,['bound']);assert.equal(f.state.prompts,0)
 }
})
test('cold readiness: published agent, exact host session record, and actual guard must be verified',async t=>{
 for(const kind of ['wrong-agent','different-record','broken-guard','refused']){
   const f=fixture(t,{resolve:({state,agent,publish})=>{
     if(kind==='refused')return {error:'refused'}
     const result=publish()
     if(kind==='wrong-agent')return {agent:{...agent}}
     if(kind==='different-record')state.session={...agent.session}
     if(kind==='broken-guard')state.guardWorks=false
     return result
   }})
   const r=(await f.call('refresh')).value;assert.equal(r.supported,false,kind);assert.equal(r.enabled,false);assert.ok(!r.jobs.length)
   if(kind==='different-record'||kind==='broken-guard')assert.equal((await f.call('configure',undefined,{enabled:true})).ok,false)
 }
})
test('cold readiness: timed out refresh never enables dispatch or starts a second host activation',async t=>{
 let resume
 const f=fixture(t,{ms:8,resolve:async({publish})=>{await new Promise(r=>resume=r);return publish()}})
 assert.equal((await f.call('refresh')).value.supported,false)
 assert.equal((await f.call('refresh')).value.supported,false)
 assert.deepEqual(f.state.loads,['bound'])
 resume();await new Promise(r=>setImmediate(r));assert.equal(f.o.view().enabled,false);assert.equal(f.state.prompts+f.state.notices,0)
})
