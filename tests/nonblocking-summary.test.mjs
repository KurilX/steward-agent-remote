import test from 'node:test'
import assert from 'node:assert/strict'
import {createOps} from '../dsh-steward/lib/route.js'
import {createAutoNotify} from '../dsh-steward/lib/notify.js'
import {queueSummary,summarySettled,completionContext,summaryState,startSummaryWork} from '../dsh-steward/lib/summary-work.js'
import {createCtxStub,createLedgerStub,createConfirmsStub} from './helpers.mjs'
function fixture(){
 const f={enabled:true,appId:'app',boundOpenId:'u',boundChatId:'dm',boundAt:1}
 const to={appId:'app',openId:'u',chatId:'dm',boundAt:1}
 const ledger=createLedgerStub({settings:{stewardId:'owner',feishu:f},watch:{c:{sessionId:'c',alias:'C'}}})
 let release,start;const blocked=new Promise(r=>release=r),started=new Promise(r=>start=r),sent=[],prompts=[]
 const llm={async *stream(){start();await blocked;yield {type:'text-delta',text:JSON.stringify({rows:[{sessionId:'c',situation:'sample result'}]})};yield {type:'finish',reason:'stop'}}}
 const ctrl={list:async()=>({items:[]}),projections:async()=>({values:{modelSelection:{next:{provider:'p',model:'m'}}}}),state:async()=>null,prompt:async v=>{prompts.push(v);return {accepted:true}}}
 const ctx=createCtxStub({llm,sessionController:ctrl,sessionQuery:{observeSession:async()=>({events:[],dispose(){}})}})
 const deps={getCtx:()=>ctx,ledger,confirms:createConfirmsStub(),getStewardId:()=> 'owner',feishu:{notifyModel:async(t,to)=>sent.push([t,to])}}
 return {ctx,ledger,to,release,started,sent,prompts,deps,ops:createOps(deps)}
}
const later=async(p,ms=800)=>{let timer;try{return await Promise.race([p,new Promise((_,rej)=>timer=setTimeout(()=>rej(Error('blocked')),ms))])}finally{clearTimeout(timer)}}
test('hanging summary → owner HTTP + bound Feishu chat still reach same owner, duplicate joins and binding checked before output',async()=>{
 const x=fixture()
 try{const first=await later(x.ops.handle('summary.enqueue',{}, {privateOwner:x.to}))
 assert.equal(first.value.queued,true);await later(x.started)
 const duplicate=await x.ops.handle('summary.enqueue',{}, {privateOwner:x.to});assert.equal(duplicate.value.joined,true)
 assert.equal(duplicate.value.id,first.value.id)
 assert.equal((await later(x.ops.handle('owner.ask',{sessionId:'owner',text:'panel continues',requestId:'p'},{ownerHttp:true}))).ok,true)
 assert.equal((await later(x.ops.handle('ask',{sessionId:'owner',text:'Feishu continues',requestId:'f'},{privateOwner:x.to}))).ok,true)
 assert.deepEqual(x.prompts.map(p=>[p.sessionId,p.content[0].text]),[['owner','panel continues'],['owner','Feishu continues']])
 assert.equal(x.ledger.state.digest.summary,undefined);x.ledger.state.settings.feishu.boundAt=2;assert.equal((await x.ops.handle('summary.enqueue',{}, {privateOwner:{...x.to,boundAt:2}})).ok,false)
 }finally{x.release();await summarySettled(x.ledger)}
 assert.equal(x.sent.length,0);assert.equal(x.ledger.state.digest.summary.rows.length,1);assert.equal(x.ledger.state.digest.manualSummaryJob.status,'done')
 assert.equal((await x.ops.handle('summary.enqueue',{})).ok,false)
 x.ledger.state.digest.manualSummaryJob.status='queued';assert.equal(summaryState(x.ledger,'owner').status,'unknown')
})
test('provider ignores abort: timed out job is not replayed, late result cannot replace old table',async()=>{
 const x=fixture();x.ledger.state.digest.summary={generatedAt:'old'}
 try{await queueSummary({ctx:x.ctx,ledger:x.ledger,to:x.to,send:x.deps.feishu.notifyModel,timeoutMs:25});await later(x.started);await later(summarySettled(x.ledger))
 assert.equal(x.ledger.state.digest.manualSummaryJob.status,'failed');assert.equal(x.ledger.state.digest.summary.generatedAt,'old')
 await assert.rejects(queueSummary({ctx:x.ctx,ledger:x.ledger}),/尚未退出/)
 assert.match(x.sent[0][0],/未完成/);assert.equal(x.prompts.length,0)
 }finally{x.release()}
 await new Promise(r=>setImmediate(r));assert.equal(x.ledger.state.digest.summary.generatedAt,'old')
})
test('without custom completion model: delayed provider never occupies original session; read-only facts on next turn',async()=>{
 const x=fixture(),n=createAutoNotify({...x.deps,pushReport:async(t)=>x.sent.push(t)})
 try{n.onSessionEvent({id:'c'},{type:'user/message',data:{source:{kind:'user',rpcId:'c-1'},content:'do thing'}})
 n.onSessionEvent({id:'c'},{type:'assistant/message',data:{content:'completed X'}})
 n.onSessionEvent({id:'c'},{type:'turn/end',data:{turn:5,reason:'completed'}})
 await later(n.flush());await later(x.started)
 const next=await later(x.ops.handle('owner.ask',{sessionId:'owner',text:'can we talk?',requestId:'q'},{ownerHttp:true}))
 assert.equal(next.ok,true);assert.equal(x.prompts.length,1);assert.equal(x.prompts[0].content[0].text,'can we talk?')
 }finally{x.release();await n.settleReports();n.dispose()}
 assert.match(completionContext(x.ledger,'owner'),/sample result/);assert.equal(completionContext(x.ledger,'c'),'')
 delete x.ledger.state.watch.c;assert.doesNotMatch(completionContext(x.ledger,'owner'),/sample result/)
})

test('unload while manual model runs: no stale write and no Feishu delivery',async()=>{
 const x=fixture(),stop=startSummaryWork(x.ledger)
 await queueSummary({ctx:x.ctx,ledger:x.ledger,to:x.to,send:x.deps.feishu.notifyModel});await later(x.started);stop();x.release();await summarySettled(x.ledger)
 assert.equal(x.sent.length,0);assert.equal(x.ledger.state.digest.summary,undefined);assert.equal(summaryState(x.ledger,'owner').status,'unknown')
})

test('slow model exceeds the old shared window but completes inside its own stage budget',async()=>{
 const x=fixture()
 const sent=async(t,to)=>{x.sent.push([t,to]);return {state:'sent'}}
 const prev=Date.now()
 await queueSummary({ctx:x.ctx,ledger:x.ledger,to:x.to,send:sent,readTimeoutMs:65,modelTimeoutMs:200})
 await later(x.started)
 assert.equal(summaryState(x.ledger,'owner').stage,'model')
 await new Promise(r=>setTimeout(r,85))
 assert.equal(summaryState(x.ledger,'owner').status,'queued')
 assert.equal((await x.ops.handle('owner.ask',{sessionId:'owner',text:'not blocked',requestId:'independent'},{ownerHttp:true})).ok,true)
 x.release();await later(summarySettled(x.ledger))
 assert.equal(summaryState(x.ledger,'owner').status,'done')
 assert.equal(summaryState(x.ledger,'owner').delivery,'sent')
 assert.ok(Date.now()-prev>=85)
 assert.match(x.sent[0][0],/sample result/)
})

test('unresponsive host transcript reader is isolated from chat and no empty report replaces prior result',async()=>{
 const x=fixture(),query=x.ctx.get('sessionQuery')
 let calls=0
 query.observeSession=()=>{calls++;return new Promise(()=>{})}
 x.ledger.state.digest.summary={generatedAt:'old'}
 await queueSummary({ctx:x.ctx,ledger:x.ledger,to:x.to,send:x.deps.feishu.notifyModel,hostReadMs:25,readTimeoutMs:250})
 await later(summarySettled(x.ledger))
 assert.equal(calls,1)
 assert.equal(summaryState(x.ledger,'owner').code,'history-unavailable')
 assert.ok(summaryState(x.ledger,'owner').message.includes('0/1'))
 assert.match(x.sent[0][0],/会话历史未读到/)
 assert.equal(x.ledger.state.digest.summary.generatedAt,'old')
 assert.equal((await x.ops.handle('ask',{sessionId:'owner',text:'still works',requestId:'works'},{privateOwner:x.to})).ok,true)
})

test('model failure and delivery failure stay separate; no remote/provider details cross recipients',async()=>{
 const x=fixture(),llm=x.ctx.get('llm')
 const secret='do-not-expose-provider-diagnostic'
 llm.stream=async function*(){throw Error(secret)}
 await queueSummary({ctx:x.ctx,ledger:x.ledger,to:x.to,send:async(text,to)=>{x.sent.push([text,to]);return {state:'unknown'}}})
 await later(summarySettled(x.ledger))
 const state=summaryState(x.ledger,'owner')
 assert.equal(state.code,'model-failed')
 assert.equal(state.delivery,'unknown')
 assert.ok(!JSON.stringify(x.ledger.state).includes(secret))
 assert.ok(!x.sent[0][0].includes(secret))
 assert.equal(x.ledger.state.digest.summary,undefined)
})
