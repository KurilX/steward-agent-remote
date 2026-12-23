import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import {createOps} from '../dsh-steward/lib/route.js'
import {dispatchLongQuery} from '../dsh-steward/lib/long-query.js'
import {createReadLanes} from '../dsh-steward/lib/perf-read.js'
import {createLedgerStub,createConfirmsStub,createCtxStub} from './helpers.mjs'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const stuck=new Promise(()=>{})
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
const workspace=path.join(os.tmpdir(),'steward-synthetic-work'), foreign=workspace+'-other'
const entry=(id,tag)=>({sessionId:id,alias:id.toUpperCase(),tag})
function setup({services={},local=true,hit=()=>true,listed=()=>stuck,state=()=>({active:true,running:false,queue:[],pendingInput:[]}),...opDeps}={}){
  const ledger=createLedgerStub({settings:{stewardId:'steward'},watch:{
    steward:entry('steward'),a:entry('a','管家助手'),b:entry('b','管家助手'),
  }})
  const attached=new Map(['steward','a','b','external'].map(id=>[id,{id,header:{cwd:workspace}}]))
  const prompts=[],reads=[]
  const worlds=new Map(), remote=new Set()
  const controller={list(signal,s){return listed(s)},state({sessionId},s){reads.push(sessionId);return state(sessionId,s)},
    prompt:r=>{prompts.push(r);return {accepted:true}}}
  const ctx=createCtxStub({sessionController:controller,remoteAccess:{allows:({id})=>hit(id)},...services,
    ...(local?{agents:{get:id=>attached.has(id)?{id,session:attached.get(id)}:undefined},
      sessions:{get:id=>attached.get(id)},workingDirectory:{
        host:s=>remote.has(s.id)?{selector:'test remote'}:undefined,get:s=>worlds.get(s.id)||workspace}}:{})})
  const ops=createOps({ledger,getCtx:()=>ctx,getStewardId:()=>ledger.state.settings.stewardId,confirms:createConfirmsStub(),...opDeps})
  return {ops,ledger,controller,prompts,reads,attached,worlds,remote,ask:(requestId,text='Make a synthetic report')=>dispatchLongQuery({ctx,ledger,owner:'steward',text,requestId,generic:true}).then(value=>({value}))}
}
test('timed-out read adapter remains bounded and its late result cannot overwrite the successful retry',async()=>{
 const old=defer(),read=createReadLanes({limit:3,retryMs:15})
 let calls=0;const launch=()=>read('dir',()=>++calls===1?old.promise:'latest',20)
 assert.equal((await launch()).state,'timeout')
 assert.equal((await launch()).state,'timeout');assert.equal(calls,1)
 await pause(30)
 assert.deepEqual(await launch(),{state:'ready',value:'latest'})
 old.resolve('outdated');await pause(2)
 assert.deepEqual(await launch(),{state:'ready',value:'latest'});assert.equal(calls,3)
})
test('cold panel works with hung schedule, titles, subtree and state, and does not disclose unapproved rows',async()=>{
 let observedAbort=0, scheduleReads=0
 const f=setup({local:false,hit:id=>id!=='b'&&id!=='unregistered',
  listed:()=>({items:[{sessionId:'unregistered',projections:{values:{title:'UNAUTHORIZED'}}}]}),
  state:()=>stuck,snapshotStageMs:35,snapshotBudgetMs:120,
  services:{schedule:{catalog:()=>{scheduleReads++;return stuck}},subagents:{listDescendants:()=>stuck},
    sessionQuery:{readTitleSnapshot:(_id,signal)=>{assert.ok(signal);signal.addEventListener('abort',()=>{observedAbort++},{once:true});return stuck}}}})
 const first=await f.ops.handle('snapshot',{})
 assert.ok(first.ok);assert.deepEqual(first.value.rows.map(x=>x.sessionId),['steward','a'])
 assert.ok(first.value.rows.every(r=>r.status==='unknown'&&r.childrenPending&&r.statePending))
 assert.deepEqual(first.value.snapshotHealth.sort(),['snapshotChildren','snapshotSchedule','snapshotState','snapshotTitle'])
 assert.equal(observedAbort,2);assert.doesNotMatch(JSON.stringify(first),/UNAUTHORIZED/)
 const later=await f.ops.handle('snapshot',{since:first.value.cursor})
 assert.deepEqual(later.value.removed,[]);assert.equal(scheduleReads,1)
})
test('two idle attached helpers are usable without the directory, including concurrent duplicate receipt and real lease exclusion',async()=>{
 const directory=defer(),f=setup({listed:()=>directory.promise})
 const [one,duplicate]=await Promise.all([f.ask('one'),f.ask('one')])
 assert.equal(one.value.id,duplicate.value.id);assert.equal(one.value.helper,'a')
 assert.equal(f.prompts.length,1);assert.equal(f.prompts[0].sessionId,'a');assert.equal(one.value.needsHelper,false)
 const second=await f.ask('two')
 assert.equal(second.value.helper,'b');assert.equal(f.prompts.length,2)
 const leased=await f.ask('three')
 assert.equal(leased.value.reasonCode,'lease');assert.equal(f.prompts.length,2)
 assert.equal(leased.value.needsHelper,false)
 directory.resolve({items:[]})
})
test('no directory fallback across host/scope/workspace, no helper creation if state is unknown',async()=>{
 const dir=defer(), f=setup({listed:()=>dir.promise,hit:id=>id!=='b'})
 f.worlds.set('a',foreign)
 let r=(await f.ask('mismatch')).value;assert.equal(r.reasonCode,'workspace');assert.equal(r.needsHelper,false)
 f.worlds.set('a',workspace);f.remote.add('a')
 r=(await f.ask('remote')).value;assert.equal(r.reasonCode,'workspace');assert.equal(f.prompts.length,0)
 f.remote.delete('a');f.attached.delete('a')
 r=(await f.ask('unattached')).value;assert.equal(r.reasonCode,'timeout');assert.equal(r.needsHelper,false)
 assert.equal(f.prompts.length,0);assert.deepEqual(f.reads,[])
 dir.resolve({items:[]})
})
test('an idle-looking response without active session/pending-input proof is not routed',async()=>{
 for(const state of [()=>({running:false,queue:[]}),()=>({active:true,running:false,queue:[]}),()=>({active:false,running:false,queue:[],pendingInput:[]})]){
   const f=setup({state}),r=(await f.ask('one')).value
   assert.equal(r.reasonCode,'unknown');assert.equal(r.needsHelper,false);assert.equal(f.prompts.length,0)
 }
})
test('one bounded direct recheck can confirm a recovered helper; pending input and unresponsive adapters stay separate',async()=>{
 let reads=0
 const hasDirectory=()=>({items:['steward','a','b'].map(sessionId=>({sessionId,cwd:workspace,agentAvailable:true}))})
 const f=setup({hit:id=>id!=='b',listed:hasDirectory,state:()=>++reads===1?stuck:{active:true,running:false,queue:[],pendingInput:[]}})
 assert.equal((await f.ask('recover')).value.helper,'a');assert.equal(f.prompts.length,1);assert.equal(reads,3)
 const error=setup({local:false,listed:()=>{throw Error('private transient host error')}})
 const r=(await error.ask('host-error')).value;assert.equal(r.reasonCode,'host');assert.doesNotMatch(JSON.stringify(r),/private transient/);assert.equal(error.prompts.length,0)
 const checks=setup({listed:hasDirectory,state:id=>id==='a'?stuck:{active:true,running:false,queue:[],pendingInput:['approval']}})
 const stalled=(await checks.ask('stalled')).value;assert.equal(stalled.reasonCode,'timeout');assert.equal(stalled.needsHelper,false);assert.equal(checks.prompts.length,0)
})

test('saturated optional probes leave the directory and fresh watch additions usable',async()=>{
  let calls=0;const hung=defer()
  const f=setup({local:false,snapshotStageMs:30,snapshotBudgetMs:240,
    listed:()=>{calls++;return {items:[{sessionId:'late',projections:{values:{title:'DIRECTORY READY'}}}]}},
    services:{subagents:{listDescendants:()=>stuck},sessionQuery:{readTitleSnapshot:()=>stuck},
      jobs:{list:()=>stuck},schedule:{catalog:()=>[]}},
    state:()=>hung.promise})
  for(let i=0;i<30;i++)f.ledger.state.watch['queue-'+i]=entry('queue-'+i)
  const before=f.ops.handle('snapshot',{})
  await pause(5)
  f.ledger.state.watch.late=entry('late')
  const first=await before, second=await f.ops.handle('snapshot',{})
  assert.ok(first.value.rows.some(r=>r.sessionId==='late'));assert.ok(second.value.rows.some(r=>r.title==='DIRECTORY READY'))
  assert.ok(second.value.snapshotHealth.includes('snapshotState'));assert.ok(!second.value.snapshotHealth.includes('snapshotDirectory'))
  assert.equal(calls,2);hung.resolve({active:true,running:false,queue:[],pendingInput:[]})
})
