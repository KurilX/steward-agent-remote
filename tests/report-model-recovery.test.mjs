import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import {createLedgerStub,createConfirmsStub} from './helpers.mjs'
import {createReports,parseReport} from '../dsh-steward/lib/report-delivery.js'
import {createSupervisorModels} from '../dsh-steward/lib/supervisor-models.js'
import {createOps,createRoute} from '../dsh-steward/lib/route.js'

function fixture(root){
  let selected={provider:'p',model:'a'}, cwd=root, state={running:false,queue:[],pendingInput:[]}, http, readCatalog=true
  const ledger=createLedgerStub({settings:{stewardId:'super',feishu:{enabled:true,appId:'app',boundOpenId:'person',boundChatId:'private',boundAt:'one'}},watch:{helper:{sessionId:'helper',tag:'管家助手'}}})
  const prompts=[],notifications=[],sent=[],agents=new Map()
  for(const id of ['super','helper'])agents.set(id,{id,session:{id,header:{cwd}},model:{select:v=>{selected=v}}})
  const services={
    agents:{get:id=>agents.get(id)},workingDirectory:{get:()=>cwd,host:()=>undefined},
    llm:{isModelInCatalog:async(p,m)=>p==='p'&&['a','b'].includes(m),resolveCallConfig:async()=>({})},
    modelController:{catalog:async()=>({groups:readCatalog?[{id:'p',models:[{id:'a'},{id:'b'}]}]:[]})},
    sessionController:{list:async()=>({items:[{sessionId:'super',projections:{values:{modelSelection:{next:selected}}}},{sessionId:'helper'}]}),state:async()=>state,prompt:async req=>{prompts.push(req);return {accepted:true}},selectModel(){throw Error('must not change global model')}},
    connection:{fetch:{register(def){http=def.fetch}}}
  }
  const getCtx=()=>({get:key=>services[key]})
  const deps={getCtx,ledger,confirms:createConfirmsStub(),getStewardId:()=>ledger.state.settings.stewardId}
  const reports=createReports({...deps,sendFile:async(to,name,bytes,valid)=>{assert.ok(valid());sent.push({to,name,bytes});return 'report-fixture-'+sent.length}})
  const models=createSupervisorModels({...deps,notify:(...args)=>notifications.push(args)})
  createRoute({...deps,reports,models})()
  async function call(op,body){return (await http(new Request('https://test.invalid/api/steward',{method:'POST',body:JSON.stringify({op,body})}))).json()}
  const emit=(svc,id,type,data)=>svc.event(agents.get(id).session,{type,data})
  return {remote:createOps({...deps,reports,models}),reports,models,ledger,prompts,sent,services,call,emit,notifications,get:selected=>agents.get(selected),selection:()=>selected,setState:v=>state=v,setCwd:v=>cwd=v,setCatalog:v=>readCatalog=v}
}
const from={chatId:'private',openId:'person',appId:'app',boundAt:'one'}
function enter(f,id,requestId){f.emit(f.reports,id,'turn/start',{turn:2});f.emit(f.reports,id,'user/message',{source:{kind:'user',rpcId:requestId}})}
const present=(f,file)=>f.emit(f.reports,'helper','deliverables/presented',{turn:2,callId:'call',files:[{path:file}]})
const finish=f=>f.emit(f.reports,'helper','turn/end',{turn:2,reason:{kind:'completed'}})
test('owner HTTP prompt → delegated helper → host present → owner chat download; no report bytes in generic RPC',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-reports-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
  await fs.writeFile(path.join(root,'report.html'),'<main>Example</main>')
  const f=fixture(root)
  assert.equal((await f.call('owner.ask',{sessionId:'super',text:'/report report.html | 排查原始日志并汇报'})).ok,true)
  const request=f.prompts[0];assert.match(request.content[0].text,/present/);assert.equal(request.sessionId,'super');enter(f,'super',request.requestId)
  const delegated=f.reports.delegate('super','helper');assert.ok(delegated);enter(f,'helper',delegated)
  present(f,path.join(root,'report.html'));await finish(f);await finish(f)
  const out=await f.call('supervisor.reports',{action:'list'});assert.equal(out.value.length,1);assert.equal(out.value[0].status,'ready')
  for(const op of ['supervisor.reports','supervisor.models','supervisor.fallback','owner.ask'])assert.equal((await f.remote.handle(op,{action:'download',id:out.value[0].id,ownerHttp:true})).error.code,'steward/owner-only')
  const file=await f.call('supervisor.reports',{action:'download',id:out.value[0].id})
  assert.equal(Buffer.from(file.value.data,'base64').toString(),'<main>Example</main>');assert.equal(f.sent.length,0)
})
test('bound direct origin; undeclared text ignored; unexpected presented file waits for approval, only once',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-reports-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const file=path.join(root,'summary.md');await fs.writeFile(file,'# ready')
  const f=fixture(root);enter(f,'helper',f.reports.issue('helper',{to:from}))
  f.emit(f.reports,'helper','assistant/message',{content:'send '+file});present(f,file);present(f,file);await finish(f)
  const [r]=await f.reports.panel('list');assert.equal(r.status,'pending');assert.deepEqual(f.sent,[])
  await Promise.all([f.reports.panel('approve',r.id),f.reports.panel('approve',r.id)]);assert.equal(f.sent.length,1);assert.deepEqual(f.sent[0].to,from)
})
test('changed root, changed binding, mixed input, unknown request, untrusted text, secrets never sent',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-reports-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const file=path.join(root,'r.md');await fs.writeFile(file,'token=example')
  for(const reason of ['root','binding','mixed','unknown','outside','text','sensitive','move']){
    const f=fixture(root), key=f.reports.issue('helper',{to:from,expected:'r.md'});enter(f,'helper',reason==='unknown'?'unrelated':key)
    if(reason==='root')f.emit(f.reports,'helper','workspace-root/change',{cwd:root})
    if(reason==='move')f.setCwd(path.join(root,'new'))
    if(reason==='binding')f.ledger.state.settings.feishu.boundAt='rebound'
    if(reason==='mixed')f.emit(f.reports,'helper','user/message',{source:{kind:'user',rpcId:'another'}})
    if(reason==='text')f.emit(f.reports,'helper','assistant/message',{content:file});else present(f,reason==='outside'?path.resolve(root,'../r.md'):file)
    await finish(f);assert.equal(f.sent.length,0,reason);const items=await f.reports.panel('list')
    assert.equal(items.length,reason==='sensitive'?1:0,reason);if(items.length)assert.equal(items[0].status,'blocked')
  }
  const mixed=fixture(root);enter(mixed,'super',mixed.reports.issue('super',{expected:'r.md',to:from}));const child=mixed.reports.delegate('super','helper');enter(mixed,'helper',child);mixed.emit(mixed.reports,'super','user/message',{source:{kind:'user',rpcId:'different'}});present(mixed,file);await finish(mixed);assert.equal((await mixed.reports.panel('list')).length,0)
  for(const input of ['../r.md','C:/x.md','a.docx','.env.md','CON.md','abc.md:stream'])assert.throws(()=>parseReport('/report '+input+' | do it'))
})
test('fresh native subagent is bound through its real tool invocation and first parent message only',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-native-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const file=path.join(root,'r.md');await fs.writeFile(file,'ready')
  for(const trusted of [true,false]){
    const f=fixture(root);enter(f,'super',f.reports.issue('super',{expected:'r.md',to:from}));const s={id:'child',header:{origin:'subagent',parentSession:'super'}}
    const emit=(type,data)=>f.reports.event(s,{type,data})
    await f.reports.aroundTool({name:trusted?'subagent':'other',toolStep:{},agent:f.get('super')},async()=>{emit('subagent/descriptor',{version:3});f.reports.nativeStart({id:'child',runId:'run',local:true,parentSessionId:'super'})})
    emit('turn/start',{turn:1});emit('user/message',{source:{kind:'agent-message',senderSessionId:'super'}});emit('deliverables/presented',{turn:1,callId:'call',files:[{path:file}]});await emit('turn/end',{turn:1,reason:{kind:'completed'}});assert.equal(f.sent.length,trusted?1:0)
  }
})

test('natural lookup sends complete eligible metadata to the model and still blocks unsafe manifests',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-scope-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const dir=path.join(root,'reports');await fs.mkdir(dir)
 const a=path.join(dir,'验收绿舟.md'),b=path.join(dir,'验收蓝舟.md'),other=path.join(root,'private-notes.md')
 await fs.writeFile(a,'initial');await fs.writeFile(b,'second');await fs.writeFile(other,'other')
 await fs.link(a,path.join(dir,'copied.md'))
 assert.throws(()=>parseReport('/reports'),/示例/)
 const f=fixture(root)
 const unlinked=await f.reports.prepare('helper','/report 找绿舟验收报告');assert.match(unlinked.text,/验收蓝舟\.md/);assert.doesNotMatch(unlinked.text,/验收绿舟\.md|copied\.md/,'hard-linked source excluded');assert.equal(f.sent.length,0)
 await fs.unlink(path.join(dir,'copied.md'))
 const ambiguous=await f.reports.prepare('helper','/reports 把验收报告给我');assert.match(ambiguous.text,/验收蓝舟\.md/);assert.match(ambiguous.text,/验收绿舟\.md/);assert.match(ambiguous.text,/含糊：不调用 present/);enter(f,'helper',ambiguous.requestId);await finish(f);assert.equal(f.sent.length,0)
 for(const [i,reason] of ['substitution','secret','outside','multi','binding','text','mixed','failed'].entries()){
   await fs.writeFile(a,reason==='secret'?'token=only-a-synthetic-marker':'initial');const env=fixture(root)
   const q=await env.reports.prepare('helper','/reports 请把绿舟验收报告发给我',from,'msg-'+i)
   enter(env,'helper',q.requestId)
   if(reason==='substitution')await fs.writeFile(a,'changed bytes after authorization')
   if(reason==='binding')env.ledger.state.settings.feishu.boundAt='other'
   if(reason==='mixed')env.emit(env.reports,'helper','user/message',{source:{kind:'user',rpcId:'different'}})
   if(reason==='text')env.emit(env.reports,'helper','assistant/message',{content:a})
   else if(reason==='multi')env.emit(env.reports,'helper','deliverables/presented',{turn:2,callId:'call',files:[{path:a},{path:b}]})
   else present(env,reason==='outside'?other:a)
   if(reason==='failed')await env.emit(env.reports,'helper','turn/end',{turn:2,reason:{kind:'error'}});else await finish(env)
   assert.equal(env.sent.length,0,reason)
   if(reason==='secret'||reason==='substitution')assert.equal((await env.reports.panel('list'))[0].status,'blocked',reason)
 }
})
test('natural report owner-panel lookup stays local; same-root delegation shares one allowance and known formal outputs survive within TTL',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-nl-known-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const f=fixture(root),name='alpha验收.md',file=path.join(root,name);await fs.writeFile(file,'alpha')
 enter(f,'helper',f.reports.issue('helper',{expected:name,to:from}));present(f,file);await finish(f)
 const q=await f.reports.prepare('super','/reports 把alpha验收报告发给我',from,'again');enter(f,'super',q.requestId)
 const child=f.reports.delegate('super','helper');enter(f,'helper',child);present(f,file);await finish(f)
 await f.emit(f.reports,'super','deliverables/presented',{turn:2,callId:'dup',files:[{path:file}]})
 await f.emit(f.reports,'super','turn/end',{turn:2,reason:{kind:'completed'}});assert.equal(f.sent.length,2)
 // A local request cannot inherit any previous Feishu destination.
 await fs.mkdir(path.join(root,'reports'));await fs.copyFile(file,path.join(root,'reports',name))
 const r=await f.call('owner.ask',{sessionId:'helper',text:'/reports 把最近完成的验收报告发给我'});assert.equal(r.ok,true)
 enter(f,'helper',f.prompts.at(-1).requestId);present(f,path.join(root,'reports',name));await finish(f)
 assert.equal((await f.reports.panel('list')).at(-1).status,'ready');assert.equal(f.sent.length,2)
})

test('a past presentation outside reports/ is not a permanent grant for a replaced same-name file',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-past-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const f=fixture(root),name='old-acceptance.md',file=path.join(root,name);await fs.writeFile(file,'old')
 enter(f,'helper',f.reports.issue('helper',{expected:name,to:from}));present(f,file);await finish(f)
 assert.ok((await f.reports.prepare('helper','/reports 把最近的验收报告发给我',from,'before')).requestId)
 await fs.rename(file,path.join(root,'original.md'));await fs.writeFile(file,'a different artifact')
 await assert.rejects(()=>f.reports.prepare('helper','/reports 把最近的验收报告发给我',from,'after'),/没有可供模型选择/)
 assert.equal(f.sent.length,1)
})


test('cold report access requires the official host to restore each exact registered local agent',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-report-cold-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const dir=path.join(root,'reports');await fs.mkdir(dir)
 const file=path.join(dir,'验收绿舟.md');await fs.writeFile(file,'Fixture')
 for(const [target,scenario] of [['super','allowed'],['helper','allowed'],['helper','root-fallback'],['helper','wrong-id'],['helper','remote'],['helper','revoked'],['helper','rebound'],['helper','host-error'],['outsider','outside-scope']]){
   const env=fixture(root),get=env.services.agents.get.bind(env.services.agents)
   let warm=false,calls=0
   env.services.agents.get=id=>warm?get(id):undefined
   env.services.sessionController.resolveAgent=async id=>{
     calls++;assert.equal(id,target);assert.equal(env.services.agents.get(id),undefined)
     warm=true
     const agent=env.services.agents.get(id)
     if(scenario==='root-fallback')agent.session.header.cwd=undefined
     if(scenario==='wrong-id')agent.session.id='unrelated'
     if(scenario==='remote')env.services.workingDirectory.host=()=>({id:'other-host'})
     if(scenario==='revoked')delete env.ledger.state.watch.helper
     if(scenario==='rebound')env.ledger.state.settings.feishu.boundAt='new'
     if(scenario==='host-error')return {error:{code:'host-stub-refused'}}
     return {agent}
   }
   const prepare=()=>env.reports.prepare(target,'/reports 把最近的验收报告发给我',from,'cold-'+scenario+target)
   if(scenario==='allowed'){
     const q=await prepare(),reply=await env.remote.handle('ask',{sessionId:target,text:q.text,requestId:q.requestId},{privateOwner:from})
     assert.equal(reply.ok,true);assert.equal(env.prompts[0].sessionId,target)
     enter(env,target,q.requestId)
     env.emit(env.reports,target,'deliverables/presented',{turn:2,callId:'native-fixture',files:[{path:file}]})
     await env.emit(env.reports,target,'turn/end',{turn:2,reason:{kind:'completed'}})
     assert.equal(env.sent.length,1)
   }else{
     await assert.rejects(prepare,/无法确认当前会话的本机工作区/)
     assert.equal(env.sent.length,0)
   }
   assert.equal(calls,scenario==='outside-scope'?0:1)
 }
})

test('owner model entry point is API only; catalogue validation, session-only selection, independent probe, never replay',async()=>{
  const f=fixture('unused'),command=text=>f.call('owner.ask',{sessionId:'super',text})
  assert.match((await command('/models')).value.message,/p\/a/);assert.equal(f.prompts.length,0)
  assert.equal((await command('/models p/missing')).ok,false);assert.equal(f.prompts.length,0)
  assert.match((await command('/models p/b')).value.message,/已选择/);assert.equal(f.selection().model,'b');assert.equal(f.prompts.length,1)
  assert.match(f.prompts[0].content[0].text,/探活/);f.setState({running:false,queue:['prior'],pendingInput:[]})
  assert.match((await command('/models ping')).value.message,/未发送/);assert.equal(f.prompts.length,1)
  f.services.sessionController.state=()=>{throw Error('unavailable')};assert.match((await command('/models p/a')).value.message,/已选择.*探活未确认/)
})
test('zero-budget recovery and bound Feishu health receipts use structured host signals',async()=>{
  const f=fixture('unused');await f.models.command('ping',from);const request=f.prompts[0]
  const event=(t,d)=>f.emit(f.models,'super',t,d)
  event('turn/start',{turn:1});event('user/message',{source:{kind:'user',rpcId:request.requestId}});event('assistant/message',{turn:1,message:{content:[{type:'text',text:'private content'}]}});await event('turn/end',{turn:1,reason:{kind:'completed'}})
  assert.equal(f.notifications.length,1);assert.doesNotMatch(f.notifications[0][0],/private content/)
  await f.models.configure('p/b');event('turn/start',{turn:2});event('step/start',{turn:2,step:1});f.models.requestError({agent:f.get('super'),turn:2,step:1,provider:'p',failure:{code:'UNKNOWN_MODEL'},retryPolicy:{mode:'normal',maxRetries:0}})
  await event('turn/end',{turn:2,reason:{kind:'error',error:{code:'UNKNOWN_MODEL'}}});assert.equal(f.selection().model,'b');assert.equal(f.notifications.length,2)
})
async function retry(f,{code='RATE_LIMIT',count=2,turn=3,step=1,started=true,reason='error',mode='normal'}={}){
  const event=(type,data)=>f.emit(f.models,'super',type,data)
  event('turn/start',{turn});event('step/start',{turn,step})
  event('llm/retry',{turn,step,mode,maxRetries:2,retry:count,provider:'p',failure:{code},retryId:'series'})
  if(started)event('llm/retry-started',{turn,step,retry:count,retryId:'series'})
  await event('turn/end',{turn,reason:{kind:reason,error:{code}}})
}
test('real retry + started + terminal failure → one fallback, one notification, no replay; state survives duplicate event',async()=>{
  const f=fixture('unused');await f.call('supervisor.fallback',{key:'p/b'})
  for(const options of [{count:1},{started:false},{mode:'always'},{reason:'aborted'},{code:'AUTH'},{code:'ACCOUNT_QUOTA'},{code:'QUOTA'},{code:'CONTENT_REFUSED'}])await retry(f,options)
  assert.equal(f.selection().model,'a');await retry(f);await retry(f);assert.equal(f.selection().model,'b')
  assert.equal(f.notifications.length,1);assert.equal(f.prompts.length,0);assert.deepEqual(f.notifications[0][1],from)
  assert.equal(f.ledger.state.modelFailovers.length,1);await f.call('supervisor.fallback',{key:''});assert.equal(f.ledger.state.settings.supervisorFallback,null)
})


test('both report aliases accept natural descriptions and the pipe form keeps explicit authority',()=>{
 for(const x of ['/report 给我上线门禁那份','/reports 把签字前复核的那份给我','/report＋把昨天讨论那个附件发来'])assert.ok(parseReport(x).query)
 assert.equal(parseReport('/report reports/check.md | 重新整理报告').expected,'reports/check.md')
 assert.throws(()=>parseReport('/report reports/check.md | '),/用法/)
 assert.throws(()=>parseReport('/report'),/示例/)
 assert.equal(parseReport('/reporting 其他聊天').query,undefined)
})

test('broad catalogs keep older semantic candidates and do not expose report bodies',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-semantic-catalog-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const dir=path.join(root,'reports');await fs.mkdir(dir)
 const old=path.join(dir,'shipping-check.md')
 await fs.writeFile(old,'# 发版前复核\nsynthetic-private-body-not-for-model')
 await fs.utimes(old,new Date(1),new Date(1))
 for(let i=0;i<39;i++)await fs.writeFile(path.join(dir,'report-'+i+'.md'),'synthetic')
 await fs.writeFile(path.join(dir,'dummy-password.md'),'Never candidate')
 const f=fixture(root)
 const req=await f.reports.prepare('super','/report 把上线前大家签字那份给我',from,'broad-semantic')
 assert.match(req.text,/shipping-check\.md/)
 assert.match(req.text,/report-38\.md/)
 assert.match(req.text,/发版前复核/)
 assert.doesNotMatch(req.text,/synthetic-private-body-not-for-model|dummy-password/)
 const manifestLine=req.text.split('\n').find(x=>x.startsWith('[{"index":'))
 assert.equal(JSON.parse(manifestLine).length,40)
 assert.equal(f.sent.length,0)
})

test('DSH 0.4 finish waterfall: use only unhandled structured errors for the active attempt', async t=>{
  for(const kind of ['eligible','aborted','success','signal','foreign','prior-turn','prior-step','later-step','changed-model','always','missing-policy','retry-after','unknown-code','downstream-retry','downstream-error']){
    await t.test(kind,async()=>{
      const f=fixture('unused'), ev=(type,data)=>f.emit(f.models,'super',type,data)
      await f.models.configure('p/b')
      ev('turn/start',{turn:2});ev('step/start',{turn:2,step:1})
      const ctl=new AbortController()
      const payload={agent:f.get(kind==='foreign'?'helper':'super'),turn:kind==='prior-turn'?1:2,step:kind==='prior-step'?0:1,
        config:{provider:'p'},reason:{kind:kind==='aborted'?'aborted':kind==='success'?'stop':'error',failure:{code:kind==='unknown-code'?'AUTH':'RATE_LIMIT',...(kind==='retry-after'?{providerRetryAfterMs:100}:{})}},
        retryPolicy:kind==='missing-policy'?undefined:{mode:kind==='always'?'always':'normal',maxRetries:0},signal:ctl.signal}
      let called=0
      const action={kind:'retry',beforeResend:()=>{throw Error('observer must not resend')}}
      const error=new Error('downstream rejection')
      const next=async()=>{called++; if(kind==='signal')ctl.abort();if(kind==='later-step')ev('step/start',{turn:2,step:2})
        if(kind==='changed-model')ev('model/selection',{})
        if(kind==='downstream-error')throw error
        return kind==='downstream-retry'?action:undefined}
      const work=f.models.requestFinish(payload,next)
      if(kind==='downstream-error')await assert.rejects(work,e=>e===error)
      else assert.equal(await work,kind==='downstream-retry'?action:undefined)
      assert.equal(called,1)
      await ev('turn/end',{turn:2,reason:{kind:'error',error:{code:'RATE_LIMIT'}}})
      assert.equal(f.selection().model,kind==='eligible'?'b':'a')
      assert.equal(f.prompts.length,0)
    })
  }
})
