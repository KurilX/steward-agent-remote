import test from 'node:test'
import assert from 'node:assert/strict'
import {createPlannedDispatch} from '../dsh-steward/lib/planned-dispatch.js'
import {createPlanner} from '../dsh-steward/lib/planner.js'
import {createOps} from '../dsh-steward/lib/route.js'
import {createLedgerStub,createConfirmsStub,createCtxStub} from './helpers.mjs'

const bound={openId:'user',chatId:'dm',appId:'app',boundAt:12}
function fixture(){
 const ledger=createLedgerStub({settings:{stewardId:'owner',feishu:{boundOpenId:bound.openId,boundChatId:bound.chatId,appId:bound.appId,boundAt:12,enabled:true}}})
 let visible=true,result={accepted:true},orch=false,grant=()=>()=>{revoked++},revoked=0
 const calls=[],tickets=[],services={sessionController:{async prompt(message){calls.push(message);return result}},remoteAccess:{allows:({id})=>visible&&id==='owner'}}
 const getCtx=()=>createCtxStub(services),getStewardId=()=>ledger.state.settings.stewardId
 const orchestration={on:()=>orch,async prepareIngress(session,id,proof){tickets.push({session,id,proof});return grant(proof)}}
 const submit=createPlannedDispatch({ledger,getCtx,getStewardId,orchestration})
 const planner=createPlanner({ledger,getCtx,submit})
 const {handle}=createOps({ledger,getCtx,getStewardId,planner,orchestration,confirms:createConfirmsStub()})
 async function planned(text='仅用于合成测试'){
  const {id}=await planner.command({action:'add',text,at:Date.now()+60000})
  return ledger.state.jobs.find(j=>j.id===id)
 }
 return {ledger,planner,submit,handle,planned,calls,tickets,enable:()=>orch=true,visible:x=>visible=x,setResult:x=>result=x,setGrant:x=>grant=x,revoked:()=>revoked}
}

test('durably scheduled text uses plain owner conversation and never enters slash command routes or auto-replays',async()=>{
 const f=fixture(), job=await f.planned('/tag 非生产 | 不是命令')
 await f.planner.command({action:'run',id:job.id})
 assert.deepEqual(f.calls.map(x=>[x.sessionId,x.requestId,x.mode,x.content]),[['owner',job.id,'queue',[{type:'text',text:'/tag 非生产 | 不是命令'}]]])
 assert.equal(job.status,'queued')
 await assert.rejects(f.submit(job,()=>true))
 await assert.rejects(f.planner.command({action:'run',id:job.id}))
 assert.equal(f.calls.length,1);assert.equal(f.tickets.length,0)
})

test('orchestration receives an exact scoped ingress from a reserved job only, no Feishu recipient',async()=>{
 const f=fixture();f.enable()
 const j=await f.planned('/reports 仅原样排班')
 await assert.rejects(f.submit({...j,status:'queued'},()=>true))
 await f.planner.command({action:'run',id:j.id})
 const [{session,id,proof}]=f.tickets
 assert.equal(session,'owner');assert.equal(id,j.id);assert.equal(proof.sourceId,'schedule:'+j.id);assert.equal(proof.to,undefined)
 assert.equal(proof.authorized(),true);assert.equal(f.calls[0].content[0].text,'/reports 仅原样排班')
 j.status='done';assert.equal(proof.authorized(),false)
})

test('ownership/authority changes after preparing the turn revoke the ticket and fail closed without sending',async()=>{
 for(const change of ['owner','visible','text','auth','no-ticket','refused']){
   const f=fixture();f.enable();const j=await f.planned();let approved=true;let revokes=0
   f.setGrant(()=>{
     if(change==='owner')f.ledger.state.settings.stewardId='foreign'
     if(change==='visible')f.visible(false)
     if(change==='text')j.text='排班变了'
     if(change==='auth')approved=false
     if(change==='no-ticket')return null
     if(change==='refused')f.setResult({accepted:false})
     return ()=>{revokes++}
   })
   await assert.rejects(f.planner.command({action:'run',id:j.id},{authorized:()=>approved}))
   assert.equal(f.calls.length,change==='refused'?1:0,change)
   assert.equal(j.status,'unknown',change)
   assert.equal(revokes,change==='no-ticket'?0:1,change)
 }
})

test('panel/Feishu plan writes accept authenticated owner provenance only, never request body claims',async()=>{
 const f=fixture(),input={action:'add',text:'安全测试',at:Date.now()+60000,ownerHttp:true}
 for(const scope of [undefined,{privateOwner:{...bound,openId:'other'}},{privateOwner:{...bound,chatId:'group'}},{privateOwner:{...bound,boundAt:13}}])
   assert.equal((await f.handle('plan',input,scope)).error.code,'steward/owner-only')
 assert.equal(f.ledger.state.jobs?.length??0,0)
 assert.equal((await f.handle('plan',input,{privateOwner:bound})).ok,true)
 assert.equal((await f.handle('plan',{action:'run',id:f.ledger.state.jobs[0].id},{ownerHttp:true})).ok,true)
 assert.equal(f.calls[0].content[0].text,'安全测试')
 assert.equal((await f.handle('planned.dispatch',{}, {ownerHttp:true})).error.code,'steward/unknown-op')
})


