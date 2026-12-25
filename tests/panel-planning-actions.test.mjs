import test from 'node:test'
import assert from 'node:assert/strict'
import {createPlanner} from '../dsh-steward/lib/planner.js'
import {createPanelPlanning} from '../dsh-steward/lib/panel-planning-actions.js'
import {createLedgerStub} from './helpers.mjs'
const at=new Date(Date.now()+3600000).toISOString()
const add={action:'add',text:'复核合成测试计划',at}
function fixture(){
 const agent={id:'owner'},other={id:'other'},ledger=createLedgerStub({settings:{stewardId:agent.id}})
 let approve=async()=>'allowed-once', visible=true, send=async()=>({ok:true});const approvals=[],calls=[]
 const ctx={get(k){return {agents:{get:id=>id===agent.id?agent:other},remoteAccess:{allows:()=>visible},approval:{request:r=>{approvals.push(r);return approve(r)}}}[k]}}
 const deps={ledger,getCtx:()=>ctx,getStewardId:()=>ledger.state.settings.stewardId}
 deps.planner=createPlanner({...deps,handle:(...a)=>{calls.push(a);return send(...a)}})
 const drafts=new Map(createPanelPlanning(deps).map(d=>[d.name,d]))
 const call=(which,args={},id='case-1',extra={})=>drafts.get('steward_'+which).execute(args,{agent,callId:id,signal:new AbortController().signal,...extra})
 return {deps,ledger,agent,other,approvals,calls,call,approve:x=>approve=x,visibility:x=>visible=x,send:x=>send=x}
}
test('summary.status is read-only, bound to original host Agent and latest owned receipt, with allowlisted fields', async()=>{
 const f=fixture();f.ledger.state.digest={manualSummaryJob:{owner:'other',id:'S-one',status:'done'}}
 assert.equal((await f.call('summary_status')).done,false)
 Object.assign(f.ledger.state.digest.manualSummaryJob,{owner:'owner',status:'failed',stage:'save',code:'save-failed',delivery:'not-sent',note:'sensitive source',text:'private material',at:121})
 const saved=JSON.stringify(f.ledger.state);const out=await f.call('summary_status',{receiptId:'S-one'})
 assert.equal(out.status,'failed');assert.equal(out.delivery,'not-sent');assert.equal(out.code,'save-failed');assert.doesNotMatch(JSON.stringify(out),/private material|sensitive source/)
 assert.equal((await f.call('summary_status',{receiptId:'S-old'})).done,false)
 assert.equal((await f.call('summary_status',{session:'other'})).done,false)
 for(const extra of [{agent:f.other},{agent:{id:'owner'}},{parent:{}}])assert.equal((await f.call('summary_status',{},'read',extra)).done,false)
 assert.equal(JSON.stringify(f.ledger.state),saved);assert.equal(f.calls.length,0);assert.equal(f.approvals.length,0)
 f.ledger.state.digest.manualSummaryJob.status='queued';assert.equal((await f.call('summary_status')).status,'unknown')
})
test('plan list never mistakes previous chat turns or other owners for scheduled items; clips and redacts preview',async()=>{
 const f=fixture();f.ledger.state.jobs=[
 {id:'read2',at:5,sessionId:'owner',status:'planned',text:'核对 '+ 'a@example.com '+ 'a'.repeat(130)},
 {id:'read1',at:4,sessionId:'owner',status:'planned',text:'QA-A'},
 {id:'foreign',at:1,sessionId:'other',status:'planned',text:'private material'},
 {id:'old',at:1,sessionId:'owner',status:'running',text:'prior real chat text'}]
 let q=await f.call('plan_list',{limit:1});assert.equal(q.total,2);assert.deepEqual(q.rows.map(r=>r.id),['read1'])
 q=await f.call('plan_list');assert.equal(q.rows[1].preview.length,80);assert.doesNotMatch(JSON.stringify(q),/a@example.com|private material|prior real chat/)
 assert.equal((await f.call('plan_list',{limit:30})).done,false);assert.equal(f.approvals.length,0)
})
test('add, data-bound approval, durable replay with another native instance, changed arguments, duplicate specific time',async()=>{
 const f=fixture()
 const r=await f.call('plan_propose',add);assert.ok(r.done,r.message);assert.equal(r.status,'planned')
 assert.match(f.approvals[0].reason,/复核合成测试计划/);assert.match(f.approvals[0].reason,/UTC/);assert.equal(f.approvals[0].toolName,'steward_plan_propose')
 const [,,restoredTool]=createPanelPlanning(f.deps)
 const idem=await restoredTool.execute(add,{agent:f.agent,callId:'case-1',signal:new AbortController().signal});assert.equal(idem.id,r.id);assert.equal(idem.changed,false)
 assert.equal((await f.call('plan_propose',{...add,text:'另一个任务'})).done,false)
 const duplicate=await f.call('plan_propose',add,'new-call');assert.equal(duplicate.id,r.id);assert.equal(duplicate.changed,false)
 assert.equal(f.approvals.length,1);assert.equal(f.ledger.state.jobs.length,1);assert.equal(f.ledger.state.audit.length,1);assert.equal(f.ledger.state.audit[0].action,'panel.plan.add')
 assert.doesNotMatch(JSON.stringify(f.ledger.state.digest),/复核合成测试计划/);assert.equal(f.calls.length,0)
})
test('malformed schedule, ambiguous time, private text and synthetic confirmation never reach a write or approval',async()=>{
 const f=fixture()
 for(const req of [{...add,at:'2030-02-30T09:00Z'},{...add,at:'2030-01-01T10:00:00'},{...add,at:'2020-01-01T00:00Z'},{...add,at:12345},{...add,text:'a@example.com'},{...add,text:'x\u202eabc'},{...add,text:'<think>hidden</think> QA'},{...add,approved:true},{...add,confirmToken:'mine'},{action:'run',id:'foreign/../../x'},{action:'restart'}]){
   const r=await f.call('plan_propose',req);assert.equal(r.done,false,JSON.stringify(req))
 }
 assert.equal(f.approvals.length,0);assert.equal(f.ledger.state.audit.length,0)
 for(const mode of ['denied','allowed-always',true]){f.approve(async()=>mode);assert.equal((await f.call('plan_propose',add)).done,false)}
 assert.equal(f.ledger.state.audit.length,0);f.visibility(false);assert.equal((await f.call('plan_propose',add)).done,false)
})
test('cancel and run verify source, exact plan and status again at approval resolution',async()=>{
 const f=fixture();const a=await f.call('plan_propose',add)
 f.approve(async()=>{f.ledger.state.jobs[0].text='changed during approval';return 'allowed-once'})
 const stale=await f.call('plan_propose',{action:'cancel',id:a.id},'cancel-1');assert.equal(stale.done,false);assert.equal(f.ledger.state.jobs[0].status,'planned')
 f.approve(async()=>'allowed-once')
 const cancelled=await f.call('plan_propose',{action:'cancel',id:a.id},'cancel-2')
 assert.equal(cancelled.status,'cancelled');assert.equal((await f.call('plan_propose',{action:'cancel',id:a.id},'cancel-2')).changed,false)
 assert.equal((await f.call('plan_propose',{action:'run',id:a.id},'run-dead')).done,false)
 const b=await f.call('plan_propose',{...add,text:'第二条'},'add-2');const result=await f.call('plan_propose',{action:'run',id:b.id},'run-2')
 assert.equal(result.status,'queued');assert.match(result.message,/并非已完成/);assert.equal(f.calls.length,1)
 assert.equal((await f.call('plan_propose',{action:'run',id:b.id},'run-2')).changed,false);assert.equal(f.calls.length,1)
})
test('simultaneous approval/replaced binding/revoked access fail closed',async()=>{
 const f=fixture();let resolve;f.approve(()=>new Promise(r=>{resolve=r}))
 const waiting=f.call('plan_propose',add)
 const repeated=await f.call('plan_propose',add);assert.equal(repeated.done,false);assert.equal(f.approvals.length,1)
 f.ledger.state.settings.stewardId='other';resolve('allowed-once')
 assert.equal((await waiting).done,false);assert.equal(f.ledger.state.jobs?.length??0,0)
 f.ledger.state.settings.stewardId='owner';f.approve(async()=>{f.visibility(false);return 'allowed-once'})
 assert.equal((await f.call('plan_propose',add)).done,false);assert.equal(f.ledger.state.audit.length,0)
})
test('loss of execution receipt is not automatic replay',async()=>{
 const f=fixture();f.send(async()=>({ok:false,error:{message:'host offline'}}))
 const a=await f.call('plan_propose',add), req={action:'run',id:a.id}
 const r=await f.call('plan_propose',req,'run-lost');assert.equal(r.done,false);assert.equal(f.calls.length,1)
 const replay=await f.call('plan_propose',req,'run-lost');assert.equal(replay.status,'unknown');assert.equal(replay.changed,false);assert.equal(f.calls.length,1)
})
