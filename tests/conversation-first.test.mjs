import test from 'node:test'
import assert from 'node:assert/strict'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {createLedgerStub,createCtxStub,createConfirmsStub} from './helpers.mjs'
import {createOrchestration,targetOf} from '../dsh-steward/lib/orchestration.js'
import {createOps} from '../dsh-steward/lib/route.js'
const source={openId:'o',chatId:'p',appId:'app',boundAt:7}
test('W09 enabled guarded dispatch remains separate from weekly-work commands (real modules, fake host)',async t=>{
  const fs=await import('node:fs/promises'),path=await import('node:path')
  const {createWorklog}=await import('../dsh-steward/lib/worklog.js')
  const dir=await fs.mkdtemp(path.join(tmpdir(),'steward-worklog-dispatch-'))
  let models=0
  const x=f({tempDir:dir,worklogFactory:deps=>createWorklog({...deps,model:async()=>{
    models++;return {changes:[{kind:'add',section:'progress',text:'WEEKLY-QA 合成差异'}]}
  }})})
  t.after(async()=>{x.stop();x.worklog.dispose();await fs.rm(dir,{recursive:true,force:true})})
  await x.o.configure(true)
  const call=(op,body,scope=x.auth)=>x.ops.handle(op,body,scope)
  const chat=(text,id)=>call('owner.ask',{sessionId:'root',text,requestId:id})
  const ordinary='请调研助手A核对隔离目录中的合成文档'
  assert.ok((await chat(ordinary,'qa-weekly-chat-1')).ok)
  await x.begin('qa-weekly-chat-1')
  await x.o.propose({action:'delegate',goal:'核对隔离目录中的合成文档',helper:'a'})
  await x.o.tick()
  assert.deepEqual(x.calls.map(req=>req.sessionId),['root','a'])
  assert.equal(x.o.view().jobs[0].status,'accepted')
  await x.ev('root','turn/end')
  const r=await chat('本周记录 2030-01-07：帮我记一条完成一轮回归','qa-weekly-log-1')
  assert.ok(r.ok,JSON.stringify(r));assert.equal(r.value.worklog,true)
  const w=await call('worklog.get',{key:'2030-01-07'})
  await x.worklog.settled(w.value.proposal)
  assert.equal((await call('worklog.get',{key:'2030-01-07'})).value.revision,0)
  assert.equal(models,1)
  assert.deepEqual(x.calls.map(req=>req.sessionId),['root','a'])
  assert.equal(x.o.view().jobs.length,1)
  assert.equal((await call('worklog.apply',{id:w.value.proposal},{})).ok,false)
  assert.equal((await call('worklog.apply',{id:w.value.proposal})).value.state,'applied')
  assert.equal((await call('worklog.get',{key:'2030-01-07'})).value.revision,1)
})
function f({workers=true,ack={accepted:true},supported=true,busy=false,tempDir,worklogFactory,noticeState}={}){
 let guard,clock=Date.now(),stop,del=0,notifications=[]
 const ledger=createLedgerStub({settings:{stewardId:'root',feishu:{enabled:true,boundOpenId:'o',boundChatId:'p',appId:'app',boundAt:7}},watch:workers?{a:{sessionId:'a',tag:'管家助手',alias:'调研助手A'},b:{sessionId:'b',tag:'管家助手',alias:'执行助手B'}}:{}})
 if(tempDir)ledger.dir=tempDir
 const calls=[],controller={list:async()=>({items:['a','b','root'].map(sessionId=>({sessionId,cwd:tmpdir()}))}),state:async()=>({active:true,running:busy,queue:[],pendingInput:[]}),prompt:async req=>{calls.push(req);return req.sessionId==='root'?{accepted:true}:ack}}
 const ctx=createCtxStub({sessionController:controller,agents:{get:id=>({id})}})
 ctx.tools=supported?{guard:g=>{guard=g;return ()=>{guard=null}},checkGuards:e=>{const reason=guard?.(e);return reason?{reason}:undefined}}:{}
 const o=createOrchestration({ledger,getCtx:()=>ctx,reports:{},send:async(text,to,receipt)=>{notifications.push({text,to,receipt});return noticeState?{state:noticeState}:undefined},now:()=>clock})
 stop=o.start()
 const deps={ledger,getCtx:()=>ctx,confirms:createConfirmsStub(),getStewardId:()=>ledger.state.settings.stewardId,requests:new Map(),orchestration:o}
 const worklog=worklogFactory?.(deps),ops=createOps({...deps,worklog})
 const auth={ownerHttp:true}
 const owner=(text,id='p1',auth0=auth)=>ops.handle('ask',{sessionId:'root',text,requestId:id},auth0)
 const ev=(sessionId,type,data={})=>o.event({id:sessionId},{type,data})
 const begin=(rpc,kind='user')=>ev('root','user/message',{source:{kind,rpcId:rpc}})
 const make=async(text='请核对代码',id='p1',auth0=auth)=>{await owner(text,id,auth0);begin(id);return o.propose({action:'delegate',goal:text})}
 return {ledger,calls,ctx,o,ops,auth,owner,ev,begin,make,stop,worklog,notifications,clock:n=>clock+=n,worker:()=>{ledger.state.watch.a={sessionId:'a',tag:'管家助手',alias:'调研助手A'}}}
}
test('disabled default, normal chat admission before discovery; only local owner toggles; missing guard cannot enable',async()=>{const x=f();try{
 assert.equal(x.o.view().enabled,false);assert.equal((await x.ops.handle('supervisor.orchestration',{action:'configure',enabled:true})).ok,false)
 assert.equal((await x.ops.handle('supervisor.orchestration',{action:'configure',enabled:true},{privateOwner:source})).ok,false)
 assert.equal((await x.ops.handle('supervisor.orchestration',{action:'configure',enabled:true},x.auth)).value.enabled,true)
 for(const [i,text] of ['跨会话调查原始日志','目前是什么情况？','交给 调研助手A 处理'].entries())assert.equal((await x.owner(text,'p'+i)).ok,true)
 assert.deepEqual(x.calls.map(v=>v.sessionId),['root','root','root']);assert.equal(x.o.view().jobs.length,0)
 }finally{x.stop()}const y=f({supported:false});try{await assert.rejects(()=>y.o.configure(true));assert.equal(y.o.view().enabled,false)}finally{y.stop()}})
test('host guard blocks arbitrary tools, relay/parallel/native creation and is scoped to owner; creation requires matching actual instruction',async()=>{const x=f();try{await x.o.configure(true)
 for(const name of ['bash','write','read','subagent','parallel','legacy_tool','steward_ask','steward_answer','steward_create_session','steward_model']) assert.ok(x.ctx.tools.checkGuards({agent:{id:'root'},name}))
 assert.equal(x.ctx.tools.checkGuards({agent:{id:'a'},name:'write'}),undefined)
 await x.owner('请在 /work/demo 创建管家助手','create');x.begin('create');for(const kind of ['runtime-context','skill-catalog','time-context'])await x.ev('root','user/message',{source:{kind}})
 const definition={name:'steward_create_session'};x.o.registerDefinition(definition);assert.equal(x.ctx.tools.checkGuards({agent:{id:'root'},definition,name:'steward_create_session',arguments:{cwd:'/work/demo',assistant:true}}),undefined);assert.ok(x.ctx.tools.checkGuards({agent:{id:'root'},definition:{name:'steward_create_session'},name:'steward_create_session',arguments:{cwd:'/work/demo',assistant:true}}))
 assert.ok(x.ctx.tools.checkGuards({agent:{id:'root'},definition,name:'steward_create_session',arguments:{cwd:'/other',assistant:true}}));assert.ok(x.ctx.tools.checkGuards({agent:{id:'root'},definition,name:'steward_create_session',arguments:{cwd:'/work',assistant:true}}))
 }finally{x.stop()}})
test('structured proposal queues first; a real accept/child result feeds original conversation; another session cannot see it',async()=>{const x=f();try{
 await x.o.configure(true);const r=await x.make('交给 调研助手A 核对代码','feishusid',{privateOwner:source,routingId:'fs-m'});assert.match(r.message,/已入队/);assert.equal(x.calls.length,1)
 const duplicate=await x.o.propose({action:'delegate',goal:'核对代码'});assert.equal(duplicate.message,r.message)
 await x.o.tick();assert.equal(x.o.view().jobs[0].status,'accepted');const worker=x.calls.find(r=>r.sessionId==='a');assert.ok(worker)
 await x.ev('a','user/message',{source:{kind:'user',rpcId:worker.requestId}})
 for(const kind of ['runtime-context','skill-catalog','time-context'])await x.ev('a','user/message',{source:{kind}})
 await x.ev('a','assistant/message',{message:{content:[{type:'text',text:'检查已完成，无缺失。'}]}})
 await x.ev('a','turn/end',{reason:{kind:'completed'},turn:1})
 await x.ev('root','turn/end',{});assert.match(x.o.footer('feishusid'),/助手已回传/);assert.match(x.o.context('root'),/检查已完成/);assert.equal(x.o.context('a'),'')
 assert.ok(x.notifications.every(n=>n.to.chatId==='p'));assert.ok(x.notifications.some(n=>n.text.includes('助手已回传')))
 }finally{x.stop()}})
test('wrong target, malformed twice, mixed source and revoked binding do not send',async()=>{const x=f();try{await x.o.configure(true)
 await x.owner('交给 调研助手A 核对代码');x.begin('p1');assert.match((await x.o.propose({action:'delegate',goal:'核对代码',helper:'b'})).message,/修正一次/)
 assert.match((await x.o.propose({action:'bad'})).message,/未创建任务/);assert.match((await x.o.propose({action:'delegate',goal:'核对代码'})).message,/次数已用尽/);await x.ev('root','turn/end');assert.match(x.o.footer('p1'),/未创建新任务/)
 await x.owner('核对代码','p2',{privateOwner:source});x.begin('p2');x.ledger.state.settings.feishu.boundAt++;assert.match((await x.o.propose({action:'delegate',goal:'核对代码'})).message,/无法核实/)
 x.begin('foreign');assert.match((await x.o.propose({action:'delegate',goal:'核对代码'})).message,/未创建任务/);assert.equal(x.o.view().jobs.length,0)
 }finally{x.stop()}})
test('waiting survives no worker and resumes original task after creation; pending cancellation suppresses dispatch',async()=>{const x=f({workers:false});try{await x.o.configure(true);await x.make();await x.o.tick();const j=x.o.view().jobs[0];assert.equal(j.status,'waiting')
 await x.ev('root','turn/end');await x.owner('把原任务只改成读文档','x2');x.begin('x2');await x.o.propose({action:'revise',task:j.id,goal:'仅读文档'});assert.equal(x.o.view().jobs[0].version,2)
 x.worker();x.clock(300000);await x.o.tick();assert.equal(x.o.view().jobs[0].id,j.id);assert.equal(x.o.view().jobs[0].status,'accepted')
 }finally{x.stop()}const y=f();try{await y.o.configure(true);await y.make();let j=y.o.view().jobs[0];await y.o.propose({action:'cancel',task:j.id});await y.o.tick();assert.equal(y.calls.length,1);assert.equal(y.o.view().jobs[0].status,'cancelled')}finally{y.stop()}})
test('ambiguous receipt is not acceptance and cannot be reassigned after polling, disable or restart',async()=>{const x=f({ack:{}});try{await x.o.configure(true);await x.make();await x.o.tick();assert.equal(x.o.view().jobs[0].status,'unknown')
 x.clock(172800000);await x.o.tick();await x.o.configure(false);await x.o.tick();await x.o.configure(true);await x.o.tick();assert.equal(x.calls.filter(c=>c.sessionId!=='root').length,1)
 assert.equal(x.ledger.state.longQueries[0].strictReceipt,true)
 }finally{x.stop()}})
test('failed or incomplete initial persistence never dispatches and never promises queued to a duplicate',async()=>{const x=f();try{
 await x.o.configure(true);await x.owner('检查文档','disk');x.begin('disk')
 let rejectWrite;const old=x.ledger.mutate;x.ledger.mutate=async fn=>{const val=fn(x.ledger.state);if(x.ledger.state.orchestrationJobs?.length&&rejectWrite===undefined)return new Promise((_,r)=>{rejectWrite=r});return val}
 const pending=x.o.propose({action:'delegate',goal:'检查文档'});await Promise.resolve();await x.o.tick();assert.equal(x.calls.filter(c=>c.sessionId!=='root').length,0)
 assert.match((await x.o.propose({action:'delegate',goal:'检查文档'})).message,/尚未确认/)
 rejectWrite(Error('disk full'));await assert.rejects(pending,/disk full/);x.ledger.mutate=old;await x.o.tick();assert.equal(x.o.view().jobs.length,0);assert.equal(x.calls.length,1)
 }finally{x.stop()}})
test('no queue resurrection after restart without a known pre-send outcome; old dispatches never imported',async()=>{const x=f();try{
 await x.o.configure(true);await x.make();const j=x.ledger.state.orchestrationJobs[0];j.status='sending';j.rpc='steward-work-lost';x.ledger.state.longQueries=[{id:'old-3',status:'unknown',owner:'root',helper:'a'}];await x.o.tick();assert.equal(j.status,'unknown');assert.equal(x.o.view().jobs.length,1);assert.equal(x.calls.length,1)
 }finally{x.stop()}})
test('untrusted child or native user turn without ingress ticket cannot create; source-only results do not leak after recipient changes',async()=>{const x=f();try{
 await x.o.configure(true);x.begin('native');assert.match((await x.o.propose({action:'delegate',goal:'后台读文档'})).message,/未创建任务/);await x.ev('root','turn/end')
 await x.make('调查源码','f1',{privateOwner:source});await x.o.tick();const job=x.calls.at(-1);await x.ev('a','user/message',{source:{kind:'user',rpcId:job.requestId}})
 x.ledger.state.settings.feishu.boundAt=9;const count=x.notifications.length;await x.ev('a','assistant/message',{message:{content:'private'}});await x.ev('a','turn/end',{reason:'completed',turn:4})
 assert.equal(x.notifications.length,count);assert.doesNotMatch(x.o.context('root'),/private/);await x.ev('root','turn/end');await x.owner('面板查询','local');x.begin('local');assert.match(x.o.context('root'),/private/)
 }finally{x.stop()}})

test('rechecks reuse one pre-send RPC and preserve the visible wait timestamp with one outbound waiting notice',async()=>{const x=f({busy:true});try{
 await x.o.configure(true);await x.make('请交给 调研助手A 核对文档','fs-repeat',{privateOwner:source})
 await x.o.tick();const j=x.ledger.state.orchestrationJobs[0],before=x.o.view().jobs[0],rpc=j.rpc
 for(let i=0;i<4;i++){x.clock(100001);await x.o.tick();assert.equal(x.o.view().jobs[0].updatedAt,before.updatedAt)}
 assert.equal(x.ledger.state.longQueries.length,1);assert.equal(j.rpc,rpc);assert.equal(j.attempt,5)
 assert.equal(x.notifications.filter(n=>n.text.includes('等待可用助手')).length,1)
 assert.equal(x.calls.filter(p=>p.sessionId==='a').length,0)
 x.ctx.get('sessionController').state=async()=>({active:true,running:false,queue:[],pendingInput:[]})
 x.clock(100001);await x.o.tick()
 assert.equal(j.status,'accepted');assert.equal(x.calls.filter(p=>p.sessionId==='a').length,1);assert.equal(x.ledger.state.longQueries.length,1)
 assert.equal(x.notifications.filter(n=>n.text.includes('宿主已接受')).length,1)
}finally{x.stop()}})
test('ordinary chat and pure status do not append no-task footers; an unverified dispatch claim still gets corrected',async()=>{const x=f();try{
 await x.o.configure(true)
 for(const [id,text] of [['chat','你好'],['query','查进度'],['claim','做完了吗']]){
  await x.owner(text,id);x.begin(id);if(id==='query')await x.o.propose({action:'status'})
  await x.ev('root','assistant/message',{content:id==='claim'?'已派发给助手。':'你好。'});await x.ev('root','turn/end')
  if(id==='claim')assert.match(x.o.footer(id),/本轮未创建新任务/);else assert.equal(x.o.footer(id),'')
 }
}finally{x.stop()}})

test('same status family does not re-notify on fluctuating host details; an ambiguous handoff never becomes a retry',async()=>{const x=f({busy:true});try{
 await x.o.configure(true);const c=x.ctx.get('sessionController')
 const states=[()=>({running:false}),()=>{throw Error('synthetic host error')},()=>({active:false,running:false,queue:[],pendingInput:[]})]
 c.state=states[0];await x.make('交给 调研助手A 核对示例','oscillate',{privateOwner:source});await x.o.tick()
 for(const fn of states.slice(1)){c.state=fn;x.clock(100001);await x.o.tick()}
 assert.equal(x.notifications.filter(n=>n.text.includes('等待可用助手')).length,1)
 assert.equal(x.ledger.state.longQueries.length,1);assert.equal(x.calls.filter(p=>p.sessionId==='a').length,0)
 c.state=()=>({active:true,running:false,queue:[],pendingInput:[]})
 const send=c.prompt;c.prompt=async body=>{await send(body);return {}}
 x.clock(100001);await x.o.tick();assert.equal(x.o.view().jobs[0].status,'unknown')
 x.clock(999999);await x.o.tick();assert.equal(x.calls.filter(p=>p.sessionId==='a').length,1)
}finally{x.stop()}})
test('task promise without any official tool keeps the no-task warning even when phrased indirectly',async()=>{const x=f();try{
 await x.o.configure(true);await x.owner('帮我核对代码','no-tool');x.begin('no-tool')
 await x.ev('root','assistant/message',{content:'这就去办。'});await x.ev('root','turn/end')
 assert.match(x.o.footer('no-tool'),/本轮未创建新任务/)
}finally{x.stop()}})

test('worker sees only execution brief, routing words stay in owner turn, exact result reaches original recipient',async()=>{
 const x=f();try{
  await x.o.configure(true)
  const brief='不要读写文件。最终只回复 QA-DISPATCH-BRIEF-OK'
  const input='派给 a 执行，不要自己做。请调用 steward_orchestrate，并查看派发记录。任务：'+brief
  await x.owner(input,'brief',{privateOwner:source,routingId:'brief-fs'});x.begin('brief')
  assert.match((await x.o.propose({action:'delegate',goal:brief,helper:' 调研助手A '})).message,/已入队/)
  await x.o.tick();const p=x.calls.at(-1);assert.equal(p.sessionId,'a')
  const wire=p.content[0].text
  assert.ok(wire.endsWith(brief));assert.ok(!wire.includes(input));assert.doesNotMatch(wire,/steward_orchestrate|查看派发记录|派给 a/)
  await x.ev('a','user/message',{source:{kind:'user',rpcId:p.requestId}})
  await x.ev('a','assistant/message',{message:{content:'QA-DISPATCH-BRIEF-OK'}})
  await x.ev('a','turn/end',{reason:{kind:'completed'},turn:9})
  assert.equal(x.ledger.state.orchestrationJobs[0].result,'QA-DISPATCH-BRIEF-OK')
  assert.ok(x.notifications.some(n=>n.to.chatId==='p'&&n.text.endsWith('助手回报：QA-DISPATCH-BRIEF-OK')))
 }finally{x.stop()}
})
test('unknown or ambiguous alias cannot route and exact IDs are not prefix matches; blank optional helper uses owner lock',async()=>{
 const x=f();try{
  await x.o.configure(true)
  x.ledger.state.watch.c={sessionId:'c',tag:'管家助手',alias:'同名助手'}
  x.ledger.state.watch.d={sessionId:'d',tag:'管家助手',alias:'同名助手'}
  await x.owner('派给 a 核对代码','choices');x.begin('choices')
  assert.match((await x.o.propose({action:'delegate',goal:'核对代码',helper:'同名助手'})).message,/不是唯一/)
  assert.match((await x.o.propose({action:'delegate',goal:'核对代码',helper:'  '})).message,/已入队/)
  assert.equal(x.ledger.state.orchestrationJobs[0].only,'a')
  assert.deepEqual(targetOf('派给 session-abcd-extra 核对代码',{a:{sessionId:'session-abcd',tag:'管家助手'}}),{explicit:true,only:null})
 }finally{x.stop()}
})
test('original owner worktree still constrains dispatch when missing from brief',async()=>{
 const x=f();try{
  await x.o.configure(true)
  await x.owner('派给 a 在 /different-qa-workspace 核对代码','scope');x.begin('scope')
  assert.match((await x.o.propose({action:'delegate',goal:'核对代码'})).message,/已入队/)
  await x.o.tick();assert.equal(x.calls.filter(call=>call.sessionId!=='root').length,0)
  assert.equal(x.o.view().jobs[0].status,'refused')
 }finally{x.stop()}
})

function coldOwner({restore,denyGuard=false,budget=100,remote,withHelper=true}={}){
 const ledger=createLedgerStub({settings:{stewardId:'root',orchestration:{enabled:true,owner:'root'},feishu:{enabled:true,boundOpenId:'o',boundChatId:'p',appId:'app',boundAt:7}},
  watch:withHelper?{a:{sessionId:'a',tag:'管家助手',alias:'助手甲'}}:{}})
 const root={id:'root',header:{cwd:tmpdir()}},actor={id:'root',session:root},calls=[]
 let attached,guard,last,proposal,promptAck={accepted:true}
 const controller={list:async()=>({items:[]}),state:async()=>null,
  resolveAgent:async()=>{
   calls.push('restore')
   if(restore)return restore({ledger,actor,attach:()=>attached=actor})
   attached=actor;return {agent:actor}
  },
  prompt:async({sessionId,requestId,content})=>{
   assert.equal(sessionId,'root');calls.push('prompt');last={requestId,content}
   return promptAck
  }}
 const ctx=createCtxStub({sessionController:controller,agents:{get:id=>id==='root'?attached:null},sessions:{get:id=>id==='root'?attached?.session:null},remoteAccess:remote})
 ctx.tools={guard:g=>{guard=g;return ()=>{guard=null}},checkGuards:e=>{const reason=!denyGuard&&guard?.(e);return reason?{reason}:undefined}}
 const o=createOrchestration({getCtx:()=>ctx,ledger,ownerRestoreMs:budget}),stop=o.start()
 const ops=createOps({getCtx:()=>ctx,ledger,getStewardId:()=>ledger.state.settings.stewardId,requests:new Map(),orchestration:o})
 const ingress=(id,auth={privateOwner:source,routingId:'feishu:'+id})=>ops.handle('ask',{sessionId:'root',text:'交给 助手甲 验证首条',requestId:id},auth)
 const enter=(rpcId,def=root)=>o.event(def,{type:'user/message',data:{source:{kind:'user',rpcId}}})
 const delegate=()=>o.propose({action:'delegate',goal:'验证首条'})
 return {ledger,controller,ctx,o,stop,calls,root,actor,ingress,enter,delegate,prompt:()=>last,setAck:v=>promptAck=v}
}
test('first authenticated private ingress restores then reserves ticket before synchronous host user event',async()=>{
 const x=coldOwner();try{
  assert.equal(x.o.view().enabled,true);assert.equal(x.o.view().supported,false);await x.o.tick();assert.deepEqual(x.calls,[])
  const prompt=x.controller.prompt;x.controller.prompt=async p=>{await x.enter(p.requestId);return prompt(p)}
  assert.ok((await x.ingress('private-first')).ok);assert.deepEqual(x.calls,['restore','prompt'])
  assert.match((await x.delegate()).message,/已入队/);assert.equal(x.ledger.state.orchestrationJobs.length,1)
  assert.deepEqual(x.ledger.state.orchestrationJobs[0].to,source)
 }finally{x.stop()}
})
test('owner panel uses same cold admission without Feishu authority or hidden refresh',async()=>{
 const x=coldOwner();try{
  assert.ok((await x.ingress('local-first',{ownerHttp:true})).ok);assert.deepEqual(x.calls,['restore','prompt'])
  await x.enter(x.prompt().requestId);assert.match((await x.delegate()).message,/已入队/)
  assert.equal(x.ledger.state.orchestrationJobs[0].to,null)
 }finally{x.stop()}
})
test('wrong owner, disabled binding and revoked scope never restore or forward',async()=>{
 for(const option of ['wrong-owner','binding-disabled','scope']){
  const x=coldOwner({remote:option==='scope'?{allows:()=>false}:undefined});try{
   if(option==='binding-disabled')x.ledger.state.settings.feishu.enabled=false
   const r=await x.ingress('unauthorized',{privateOwner:option==='wrong-owner'?{...source,openId:'foreign'}:source})
   assert.equal(r.ok,false);assert.deepEqual(x.calls,[])
  }finally{x.stop()}
 }
})
test('rebinding during cold restore never prompts; bad guard, failed restore and timeout preserve chat without a ticket',async()=>{
 const rebound=coldOwner({restore:({ledger,actor,attach})=>{ledger.state.settings.feishu.boundAt++;attach();return {agent:actor}}})
 try{assert.equal((await rebound.ingress('rebound')).ok,false);assert.deepEqual(rebound.calls,['restore'])}finally{rebound.stop()}
 for(const option of ['bad-guard','rejected','timeout']){
  let settle, complete
  const x=coldOwner({budget:20,denyGuard:option==='bad-guard',restore:option==='timeout'?v=>new Promise(r=>{settle=r;complete=()=>{v.attach();settle({agent:v.actor})}}):option==='rejected'?()=>({error:{code:'session/not-found'}}):undefined})
  try{
   assert.ok((await x.ingress('fallback')).ok);assert.deepEqual(x.calls,['restore','prompt'])
   complete?.()
   await x.enter('fallback');assert.match((await x.delegate()).message,/无法核实/);assert.equal(x.ledger.state.orchestrationJobs,undefined)
  }finally{x.stop()}
 }
})
test('an explicit host refusal or a different published session identity revokes/invalidates the ingress ticket',async()=>{
 for(const refused of [true,false]){
  const x=coldOwner();try{
   if(refused)x.setAck({accepted:false})
   assert.equal((await x.ingress('attempt')).ok,!refused)
   await x.enter('attempt',refused?x.root:{id:'root',header:{cwd:tmpdir()}})
   assert.match((await x.delegate()).message,/无法核实/)
   assert.equal(x.ledger.state.orchestrationJobs,undefined)
  }finally{x.stop()}
 }
})

test('forwarded Receipt: preserve body structure once; unknown send retains truthful status, no duplicated report',async()=>{
 for(const state of ['sent','unknown','not-sent']){
  const x=f({noticeState:state});try{
    await x.o.configure(true)
    const who={privateOwner:source,routingId:'feishu:x'}
    await x.make('交给 调研助手A 核对代码','r',who);await x.o.tick()
    const req=x.calls.at(-1);assert.equal(req.sessionId,'a')
    await x.ev('a','user/message',{source:{kind:'user',rpcId:req.requestId}})
    const lines=['**测试结果**','第二段']
    await x.ev('a','assistant/message',{message:{content:lines.map(text=>({type:'text',text}))}})
    await x.ev('a','turn/end',{reason:{kind:'completed'},turn:1})
    await x.ev('root','turn/end',{reason:{kind:'completed'}})
    assert.equal(x.notifications.filter(n=>n.receipt?.status==='returned').length,1)
    assert.equal(x.notifications.at(-1).receipt.result,lines.join('\n'))
    assert.equal(x.o.alreadyNotified('r'),state==='sent')
    if(state==='sent')assert.equal(x.o.footer('r'),'')
    else {assert.match(x.o.footer('r'),/助手已回传/);assert.doesNotMatch(x.o.footer('r'),/第二段/)}
    const history=(await x.owner('/tasks','s',who)).value
    assert.equal(history.taskHistory.length,1);assert.equal(history.taskHistory[0].result,lines.join('\n'))
    assert.doesNotMatch(history.message,/暂无派发记录/);assert.match(x.ledger.state.orchestrationReceipts.root.text,/测试结果\*\*\n第二段/)
  }finally{x.stop()}
 }
})
test('history keeps mixed legacy and formal records distinct, excludes wrong owner, old binding and duplicate strict lease',async()=>{
 const x=f();try{
  await x.ledger.mutate(s=>{
    const j={id:'T-ok',owner:'root',status:'returned',goal:'现在的任务',result:'done',to:source}
    s.orchestrationJobs=[j,{...j,id:'T-old',to:{...source,boundAt:4}},{...j,id:'T-wrong',owner:'different'}]
    const l={id:'old-12345678',owner:'root',status:'queued',label:'旧助手'}
    s.longQueries=[l,{...l,id:'neverEcho',strictReceipt:true}]
  })
  const r=(await x.owner('查看派发记录','s',{privateOwner:source,routingId:'s'})).value
  assert.deepEqual(r.taskHistory.map(x=>x.id),['T-ok','12345678'])
  assert.equal(r.taskHistory[1].statusText,'宿主已接受');assert.doesNotMatch(JSON.stringify(r),/T-old|T-wrong|neverEcho/)
 }finally{x.stop()}
})

const receiptQaId='session-11111111-2222-4333-8444-555555555555'
const receiptQaTitle='管家助手 · Steward-Receipt-QA-20261224'
const receiptQaBase=path.resolve(path.parse(tmpdir()).root,'steward-isolated-fixtures')
const receiptQaFolder=path.join(receiptQaBase,'Steward-Receipt-QA-20261224')
const receiptQaLine='不要读取或修改文件，只原样回复 QA-RECEIPT-PROBE'
const receiptQaInput=[
 `请派给 ${receiptQaTitle}（工作区 ${receiptQaFolder}）：${receiptQaLine}`,
 `请交给 ${receiptQaId}（工作区 ${receiptQaFolder.replaceAll('\\','/')}）：${receiptQaLine}`,
 `${receiptQaId}（工作区 ${receiptQaFolder.replaceAll('\\','/')}）：${receiptQaLine}`,
 `${receiptQaId}：${receiptQaLine}`,
 `${receiptQaTitle}：${receiptQaLine}`
]
const receiptQaWatch=()=>({
 [receiptQaId]:{sessionId:receiptQaId,tag:'管家助手',alias:receiptQaTitle},
 b:{sessionId:'b',tag:'管家助手',alias:'备用助手'},
 a:{sessionId:'a',tag:'管家助手',alias:'管家助手'},
 ordinary:{sessionId:'ordinary',tag:'常用',alias:'非助手'}
})
test('real Feishu probe syntax: full generated helper name and full session id before workspace parentheses',async()=>{
 for(const [i,msg] of receiptQaInput.entries()){
  const x=f();try{
   await x.ledger.mutate(s=>s.watch=receiptQaWatch())
   const c=x.ctx.get('sessionController')
   c.list=async()=>({items:[{sessionId:'root',cwd:i<3?tmpdir():receiptQaFolder},{sessionId:receiptQaId,cwd:receiptQaFolder},{sessionId:'a',cwd:receiptQaFolder},{sessionId:'b',cwd:receiptQaFolder}]})
   await x.o.configure(true)
   const rpc='receipt-probe-'+i
   assert.ok((await x.owner(msg,rpc,{privateOwner:source,routingId:rpc})).ok);await x.begin(rpc)
   assert.match((await x.o.propose({action:'delegate',goal:receiptQaLine,helper:'b'})).message,/不能擅自换人/)
   assert.match((await x.o.propose({action:'delegate',goal:receiptQaLine,...(i%2?{helper:receiptQaId}:{})})).message,/已入队/)
   await x.o.tick()
   assert.deepEqual(x.calls.map(c=>c.sessionId),['root',receiptQaId])
   assert.equal(x.o.view().jobs[0].status,'accepted')
  }finally{x.stop()}
 }
})
test('selector rejects ambiguous and conflicting names and never falls back from a wrong explicit workspace',async()=>{
 const watch=receiptQaWatch(), no={explicit:true,only:null}
 assert.deepEqual(targetOf(`请委托给「${receiptQaTitle}」，不要再派给备用助手。`,watch),{explicit:true,only:receiptQaId})
 assert.deepEqual(targetOf('只是查看派发记录。',watch),{explicit:false})
 for(const msg of [
  `请派给 ${receiptQaTitle}，或交给备用助手。`,
  `请派给 ${receiptQaTitle} 或 备用助手。`,
  `请派给 ${receiptQaTitle}；不要派给 ${receiptQaTitle}。`,
  '派给 管家助手 · 不存在（在临时工作区）',
  '派给 ordinary（工作区）',
  `${receiptQaId}-other（工作区）：处理中`,
  '不要直接派给备用助手。'
 ])assert.deepEqual(targetOf(msg,watch),no,msg)
 const duplicate={...watch,another:{sessionId:'another',tag:'管家助手',alias:receiptQaTitle}}
 assert.deepEqual(targetOf(receiptQaInput[0],duplicate),no)
 const x=f();try{
  await x.ledger.mutate(s=>s.watch=watch)
  const c=x.ctx.get('sessionController')
  c.list=async()=>({items:[{sessionId:'root',cwd:tmpdir()},{sessionId:receiptQaId,cwd:receiptQaFolder},{sessionId:'b',cwd:path.join(receiptQaBase,'wrong-project')}]})
  await x.o.configure(true)
  const wrong=`派给 ${receiptQaId}（工作区 ${path.join(receiptQaBase,'wrong-project').replaceAll('\\','/')}）：${receiptQaLine}`
  assert.ok((await x.owner(wrong,'wrong-location',{privateOwner:source,routingId:'wrong-location'})).ok)
  await x.begin('wrong-location')
  assert.match((await x.o.propose({action:'delegate',goal:receiptQaLine})).message,/已入队/)
  await x.o.tick()
  assert.equal(x.o.view().jobs[0].status,'refused')
  assert.match(x.o.view().jobs[0].detail,/目标工作区的绝对路径/)
  assert.deepEqual(x.calls.map(c=>c.sessionId),['root'])
 }finally{x.stop()}
})

test('Feishu: pinned cross-workspace name fails once, never substitutes, and accepts a new owner-scoped request',async()=>{
 const x=f({noticeState:'sent'});try{
  await x.ledger.mutate(s=>{s.watch=receiptQaWatch();s.longQueries=[{id:'already-accepted',helper:receiptQaId,owner:'root',status:'queued',strictReceipt:true,at:Date.now()}]})
  const c=x.ctx.get('sessionController')
  c.list=async()=>({items:[{sessionId:'root',cwd:tmpdir()},{sessionId:receiptQaId,cwd:receiptQaFolder},{sessionId:'b',cwd:tmpdir()}]})
  await x.o.configure(true)
  const submit=async(text,id)=>{
   assert.ok((await x.owner(text,id,{privateOwner:source,routingId:id})).ok);await x.begin(id)
   assert.match((await x.o.propose({action:'delegate',goal:receiptQaLine})).message,/已入队/)
   await x.o.tick()
  }
  await submit(receiptQaInput[4],'only-name')
  assert.equal(x.o.view().jobs[0].status,'refused')
  assert.match(x.o.view().jobs[0].detail,/未投递.*绝对路径/)
  for(let i=0;i<3;i++){x.clock(100001);await x.o.tick()}
  assert.deepEqual(x.calls.map(c=>c.sessionId),['root'])
  assert.deepEqual(x.notifications.map(n=>n.receipt.status),['refused'])
  x.ledger.state.longQueries.find(j=>j.id==='already-accepted').status='returned'
  await x.ev('root','turn/end')
  await submit(receiptQaInput[0],'owner-gave-explicit-workspace')
  assert.deepEqual(x.calls.map(c=>c.sessionId),['root','root',receiptQaId])
  assert.equal(x.o.view().jobs[0].status,'accepted')
 }finally{x.stop()}
})

test('an exact helper selector does not bypass the existing personal-directory privacy guard',async()=>{
 const x=f();try{
   await x.ledger.mutate(s=>s.watch=receiptQaWatch())
   await x.o.configure(true)
   const text=`派给 ${receiptQaId}（工作区 C:/Users/synthetic-test-owner/receipt-fixture）：${receiptQaLine}`
   assert.equal(targetOf(text,receiptQaWatch()).only,receiptQaId)
   assert.ok((await x.owner(text,'sensitive-workspace')).ok);await x.begin('sensitive-workspace')
   assert.match((await x.o.propose({action:'delegate',goal:receiptQaLine})).message,/敏感数据/)
   assert.deepEqual(x.calls.map(c=>c.sessionId),['root'])
  }finally{x.stop()}
})
