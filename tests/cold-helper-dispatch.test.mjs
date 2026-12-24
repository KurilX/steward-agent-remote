import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import {dispatchLongQuery} from '../dsh-steward/lib/long-query.js'
import {createTools} from '../dsh-steward/lib/tools.js'
import {createLedgerStub,createCtxStub} from './helpers.mjs'
const root=path.join(os.tmpdir(),'steward-cold-helper-test')
const idle={active:true,running:false,queue:[],pendingInput:[]}
function fixture({items={},allow=()=>true,state=()=>idle,resume,extra=[]}={}){
  const ledger=createLedgerStub({settings:{stewardId:'owner'},watch:Object.fromEntries(['a',...extra].map(sessionId=>[sessionId,{sessionId,tag:'管家助手',alias:'助手'+sessionId}]))})
  const agents=new Map(),calls=[],restored=[],reads=[],tools=new Map()
  const attach=(id,cwd=root,host=undefined)=>{const session={id,header:{cwd},host},agent={session,id};agents.set(id,agent);return agent}
  attach('owner')
  const controller={
    list:async()=>({items:['owner','a',...extra].map(sessionId=>({sessionId,cwd:root,agentAvailable:agents.has(sessionId),running:false,...items[sessionId]}))}),
    resolveAgent:async id=>{restored.push(id);return resume?resume({id,attach,ledger,agents}):{agent:attach(id)}},
    state:async ({sessionId})=>{reads.push(sessionId);return state(sessionId,reads.length)},
    prompt:async p=>{calls.push(p);return {accepted:true}}
  }
  const ctx=createCtxStub({sessionController:controller,agents:{get:id=>agents.get(id)},sessions:{get:id=>agents.get(id)?.session},
    workingDirectory:{get:s=>s.header.cwd,host:s=>s.host},remoteAccess:{allows:({id})=>allow(id)}})
  ctx.tools={register:d=>{tools.set(d.name,d);return ()=>{}}}
  createTools({getCtx:()=>ctx,ledger,getStewardId:()=>ledger.state.settings.stewardId})
  const dispatch=(key='request',onlyHelper=null)=>dispatchLongQuery({ctx,ledger,owner:'owner',text:'核对普通任务',generic:true,strictReceipt:true,requestId:key,onlyHelper})
  return {attach,ctx,ledger,controller,calls,restored,reads,dispatch,ask:()=>tools.get('steward_ask').execute({session:'a',text:'核对普通任务'})}
}
test('owner steward_ask queue recovers the exact registered cold helper; reads idle again after reservation',async()=>{
  const f=fixture(),r=await f.ask()
  assert.equal(r.status,'queued');assert.deepEqual(f.restored,['a']);assert.deepEqual(f.reads,['a','a','a'])
  assert.deepEqual(f.calls.map(p=>p.sessionId),['a']);assert.equal(f.calls[0].mode,'queue')
})
test('prefer warm idle and never activate a cold cohort',async()=>{
  const f=fixture({extra:['b','c']});f.attach('b')
  assert.equal((await f.dispatch()).helper,'b');assert.equal(f.restored.length,0)
  const g=fixture({extra:['b','c']});assert.equal((await g.dispatch()).helper,'a');assert.deepEqual(g.restored,['a'])
})
test('cold prefilter denies foreign workspace, remote, busy, owned native subagent, incompatible and denied candidates',async()=>{
  for(const a of [{cwd:root+'-other'},{cwd:''},{host:'remote'},{remote:true},{running:true},{origin:'subagent'},{formatStatus:'incompatible'}]){
    const f=fixture({items:{a}});assert.equal((await f.dispatch()).accepted,false);assert.equal(f.restored.length,0);assert.equal(f.calls.length,0)
  }
  const f=fixture({allow:id=>id!=='a'});await f.dispatch();assert.equal(f.restored.length,0)
})
test('wake result alone never establishes authority, ownership, worktree or idle; queue and pending input block send',async()=>{
  for(const options of [
    {resume:({attach})=>({agent:attach('wrong')})},
    {resume:({attach})=>({agent:attach('a',root+'-moved')})},
    {resume:({attach})=>({agent:attach('a',root,'remote')})},
    {resume:({attach,ledger})=>{delete ledger.state.watch.a;return {agent:attach('a')}}},
    {state:()=>({...idle,running:true})},{state:()=>({...idle,pendingInput:['confirm']})},
    {state:()=>({...idle,queue:['q']})},{state:()=>({running:false,queue:[]})},
    {state:(_id,n)=>n<=2?idle:{...idle,running:true}}
  ]){const f=fixture(options);const r=await f.dispatch();assert.equal(r.accepted,false);assert.equal(f.calls.length,0)}
})
test('concurrent requests share one activation and one durable helper lease; replay never sends twice',async()=>{
  let publish;const f=fixture({resume:({attach})=>new Promise(r=>{publish=()=>r({agent:attach('a')})})})
  const all=Promise.all([f.dispatch('x'),f.dispatch('x'),f.dispatch('y')])
  while(!publish)await new Promise(r=>setTimeout(r,2));publish();const [first,dup]=await all
  assert.equal(first.id,dup.id);assert.equal(f.calls.length,1);assert.equal(f.restored.length,1)
  await f.dispatch('x');await f.dispatch('y');assert.equal(f.calls.length,1)
})
test('stalled restore is bounded, stays single-flight across later checks, and a late result never sends on its own',async()=>{
  let release;const f=fixture({resume:({attach})=>new Promise(r=>{release=()=>r({agent:attach('a')})})})
  let r=await f.dispatch('one');assert.equal(r.reasonCode,'cold')
  r=await f.dispatch('two');assert.equal(r.accepted,false);assert.deepEqual(f.restored,['a']);release()
  await new Promise(r=>setTimeout(r,15));assert.equal(f.calls.length,0);assert.equal((await f.dispatch('three')).status,'queued')
})
test('positive passive busy blocks activation; a hung first candidate cannot starve another candidate indefinitely',async()=>{
  const busy=fixture({state:()=>({...idle,active:false,pendingInput:['choice']})});assert.equal((await busy.dispatch()).reasonCode,'busy');assert.equal(busy.restored.length,0)
  const f=fixture({extra:['b'],resume:({id,attach})=>id==='a'?new Promise(()=>{}):{agent:attach(id)}})
  assert.equal((await f.dispatch('one')).reasonCode,'cold');assert.equal((await f.dispatch('two')).helper,'b')
  assert.deepEqual(f.restored,['a','b']);assert.equal(f.calls.length,1)
})
test('rejected resolver is cooled down; wake a different eligible helper on next attempt',async()=>{
  const f=fixture({extra:['b'],resume:({id,attach})=>id==='a'?{error:{code:'session/agent-busy'}}:{agent:attach(id)}})
  assert.equal((await f.dispatch('one')).accepted,false);assert.equal((await f.dispatch('two')).helper,'b')
  assert.deepEqual(f.restored,['a','b'])
})
