import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as settle} from 'node:timers/promises'
import {createLedgerStub,createConfirmsStub,createCtxStub} from './helpers.mjs'
import {createOps} from '../dsh-steward/lib/route.js'
import {createInbox} from '../dsh-steward/lib/inbox.js'
import {createSwitches} from '../dsh-steward/lib/switches.js'
import {suggestGroups,changeGroups,diagnostics} from '../dsh-steward/lib/groups.js'
import {liveExcerpt} from '../dsh-steward/lib/summary.js'
import {outlineInput} from '../dsh-steward/lib/outline.js'
import {buildDetail} from '../dsh-steward/lib/observe.js'
import {editMemo} from '../dsh-steward/lib/memo.js'

const question={id:'q',question:'选择布局',options:[{label:'紧凑'},{label:'宽松'}]}
function fixture(checkpoint=async()=>({repository:'fixture',commit:'a'.repeat(40),kind:'clean-git-head',capturedAt:1})){
  let clock=10000
  const pushed=[],answered=[],models=[],switched=[],pending=new Map()
  const services={
    sessionQuery:{observeSession:async id=>({events:[
      {time:1,type:'user/message',data:{content:'<system-reminder>秘密</system-reminder>背景'+id}},
      {time:2,type:'assistant/message',data:{message:{content:'回复'}}},
      {time:3,type:'tool/call',data:{callId:'c',name:'test'}},
    ]})},
    sessionController:{
      projections:async({sessionId})=>({values:{userQuestions:{active:pending.get(sessionId)||[]},
        modelSelection:{next:{provider:'p',model:'m'}}}}),
      resolveAgent:async id=>({id}),
      list:async()=>({items:[]}),
      state:async()=>({running:false}),
      selectModel:async req=>switched.push(req),
      cancel:async req=>switched.push(['cancel',req.sessionId]),
    },
    userQuestions:{answer:async(agent,id,answer)=>{answered.push({agent,id,answer});return true}},
    subagents:{
      listDescendants:async id=>id==='a'?[{kind:'child',id:'child',parentId:id,name:'小助手'}]:[],
      prompt:async req=>answered.push(req),
    },
    llm:{async *stream(opts){
      models.push(opts)
      yield {type:'text-delta',text:opts.system.includes('分组')?
        '[{"index":0,"tag":"研发","reason":"开发"},{"index":1,"tag":"测试","reason":"验收"}]':
        '{"answers":[{"id":"q","selected":["紧凑"]}],"reason":"符合偏好"}'}
    }},
  }
  const ledger=createLedgerStub({settings:{stewardId:'chief',feishu:{enabled:true,boundOpenId:'o'},decisionPreferences:'紧凑优先'},
    watch:{a:{sessionId:'a'},b:{sessionId:'b'}}})
  const getCtx=()=>createCtxStub(services)
  const deps={ledger,getCtx,checkpoint,feishu:{pushQuestion:async q=>pushed.push(q),status:()=>({})},now:()=>clock,
    getStewardId:()=> 'chief',confirms:createConfirmsStub(),revisions:new Map()}
  const inbox=createInbox(deps)
  const ops=createOps({...deps,inbox})
  return {services,pushed,answered,models,switched,pending,ledger,getCtx,inbox,ops,deps,advance:ms=>clock+=ms}
}

test('跨会话同一 callId 依次送达，开放期暂存自定义答案，原始 Agent 可作答',async()=>{
  const {inbox,pending,answered,pushed,ops}=fixture()
  const item={callId:'same',state:'open',questions:[question]}
  pending.set('a',[item])
  await inbox.scan()
  pending.set('child',[{...item,state:'continued'}])
  await inbox.scan()
  assert.equal(pushed.length,1)
  assert.match(pushed[0].context,/背景a/)
  const result=await ops.handle('answer',{sessionId:'a',callId:'same',answers:[{id:'q',custom:'折中'}]})
  assert.equal(result.value.status,'pending')
  item.state='continued'
  await inbox.scan()
  await settle()
  assert.equal(answered[0].answer.answers[0].custom,'折中')
  assert.equal(pushed[1].sessionId,'child')
  assert.equal(inbox.current().length,1)
})

test('独立超时并发代答，不重复提交，关闭时不调用模型',async()=>{
  const {inbox,pending,advance,ledger,models,answered}=fixture()
  for(const sid of ['a','b']) pending.set(sid,[{callId:'1',state:'continued',questions:[question]}])
  await inbox.scan()
  advance(3599999)
  await inbox.scan()
  assert.equal(models.length,0)
  advance(1)
  await inbox.scan()
  assert.equal(models.length,0)
  ledger.state.settings.autoDecision=true
  await inbox.scan()
  await settle()
  await inbox.scan()
  assert.equal(models.length,2)
  assert.equal(answered.length,2)
  assert.match(JSON.stringify(models[0]),/紧凑优先/)
  assert.equal(ledger.state.decisions.length,2)
  assert.ok(ledger.state.decisions.every(d=>d.source==='管家'&&d.reason==='符合偏好'&&d.autoAttempt.rollback.commit==='a'.repeat(40)))
})

test('受托子代理无法原生提问时通过独立消息路由回答',async()=>{
  const {inbox,answered}=fixture()
  inbox.event({id:'child'},{type:'tool/call',data:{callId:'d',name:'ask_user_question',arguments:{questions:[question]}}})
  inbox.event({id:'child'},{type:'tool/result',data:{callId:'d',error:{code:'DELEGATED_CALLER'}}})
  await inbox.scan()
  await inbox.submit(inbox.current()[0],[{id:'q',selected:['紧凑']}])
  assert.equal(answered[0].childSessionId,'child')
  assert.match(answered[0].content[0].text,/紧凑/)
})

test('AI 分组只建议，选择性应用后传递给子会话、提纲与事项',async()=>{
  const {ledger,getCtx,ops}=fixture()
  const suggestions=await suggestGroups(getCtx(),ledger)
  assert.equal(ledger.state.watch.a.tag,undefined)
  await changeGroups(ledger,{action:'assign',changes:[suggestions[0]]})
  await editMemo(ledger,{action:'add',kind:'todo',sessionId:'a',text:'测试'})
  await editMemo(ledger,{action:'add',kind:'review',tag:'研发',text:'验收'})
  const snap=await ops.snapshot()
  assert.equal(snap.rows.find(r=>r.sessionId==='a').children[0].tag,'研发')
  assert.equal(ledger.state.watch.b.tag,undefined)
  assert.ok(snap.memos.every(m=>m.tag==='研发'))
  assert.match((await outlineInput(getCtx(),'chief',ledger.state)).detail.text,/研发/)
  await changeGroups(ledger,{action:'delete',name:'研发'})
  assert.equal(ledger.state.watch.a.tag,'')
  assert.equal((await ops.snapshot()).memos[0].tag,'')
})

test('模型等待回合结束，强制模式先取消，子代理通过独立接口切换',async()=>{
  const {deps,getCtx,switched,services}=fixture()
  const api=createSwitches(deps)
  for(const id of ['a','child']){
    if(id==='child'){
      services.agents={get:()=>({session:{header:{origin:'subagent'}}})}
      services.subagents.interrupt=(id)=>switched.push(['interrupt',id])
      services.subagents.selectModel=(id,selection)=>switched.push({id,...selection})
    }
    api.event({id},{type:'turn/start'})
    const result=await api.request(getCtx(),id,{provider:'p',model:'next'},id==='child')
    assert.equal(result.queued,true)
    assert.equal(switched.some(x=>x.id===id||x.sessionId===id),false)
    api.event({id},{type:'turn/end'})
    await settle()
  }
  assert.equal(switched[0].sessionId,'a')
  assert.deepEqual(switched[1],['interrupt','child'])
  assert.equal(switched[2].model,'next')
})

test('快照共享目录、每会话只读一次投影；未变详情不重复回放，导出过滤注入',async()=>{
  const {services,ops,ledger,getCtx}=fixture()
  let lists=0,reads=0
  services.sessionController.list=async()=>{lists++;return {items:[]}}
  services.sessionController.projections=async()=>{reads++;return {values:{}}}
  await ops.snapshot()
  assert.deepEqual([lists,reads],[1,3])
  const detail=await ops.handle('detail',{sessionId:'a',turns:30})
  const repeat=await ops.handle('detail',{sessionId:'a',turns:30,revision:detail.value.revision})
  assert.equal(repeat.value.unchanged,true)
  const exported=await diagnostics(getCtx(),ledger)
  assert.doesNotMatch(JSON.stringify(exported),/秘密|boundOpenId/)
  assert.equal(exported.sessions[0].interactions[0].name,'test')
  const turns=await buildDetail(getCtx(),'a')
  assert.deepEqual(turns.transcript[0].blocks.map(b=>b.at),[1,1,2])
})

test('强制汇总截取当前轮文字流和工具状态，忽略推理与旧轮',()=>{
  const value=liveExcerpt([{type:'tool/call',data:{name:'旧工具'}},{type:'turn/start'},
    {type:'tool/call',data:{name:'build'}},{type:'assistant/chunk',data:{chunk:{type:'reasoning-delta',text:'内部'}}},
    {type:'assistant/chunk',data:{chunk:{type:'text-delta',text:'x'.repeat(5000)+'卡点'}}}])
  assert.match(value,/build.*卡点/)
  assert.doesNotMatch(value,/旧工具|内部/)
  assert.ok(value.length<800)
})

test('强制汇总使用未落盘的主会话及子代理可见文字',async()=>{
  const {deps,services}=fixture()
  const calls=[]
  services.llm.stream=async function*(opts){
    calls.push(opts)
    yield {type:'text-delta',text:JSON.stringify({rows:[{sessionId:'a',situation:'进行中'}]})}
  }
  const ops=createOps({...deps,liveText:new Map([['a','主会话进行中'],['child','子代理构建中']])})
  const result=await ops.handle('summary',{force:true})
  assert.equal(result.value.forced,true)
  const material=calls[0].messages[0].content[0].text
  assert.match(material,/主会话进行中/)
  assert.match(material,/子代理构建中/)
})

import {recentChat} from '../dsh-steward/lib/observe.js'
import {renderDetailParts} from '../dsh-steward/lib/feishu.js'
import {createTools} from '../dsh-steward/lib/tools.js'

test('旧式 waterfall 和定时等待直接返回，原生端先回答也会清理队列和待办',async()=>{
  const {inbox,ops,answered}=fixture()
  const req={agent:{id:'a'},questions:[question],wait:{callId:'legacy'}}
  const waiting=inbox.waterfall(req,()=>new Promise(()=>{}))
  await settle()
  const snap=await ops.snapshot()
  assert.equal(snap.rows.find(r=>r.sessionId==='a').status,'needs-you')
  assert.equal(snap.memos.filter(m=>m.dynamic).length,1)
  assert.match(snap.stewardOutline,/选择布局/)
  assert.match(snap.summary.rows[0].decisions,/选择布局/)
  const answers=[{id:'q',selected:[],custom:'分栏'}]
  await ops.handle('answer',{sessionId:'a',callId:'legacy',answers})
  assert.deepEqual(await waiting,{answers})
  assert.equal(answered.length,0)
  assert.equal((await ops.snapshot()).memos.length,0)
  const native=await inbox.waterfall({...req,wait:{callId:'other',timed:true}},async()=>({answers}))
  assert.deepEqual(native,{answers})
  assert.equal(inbox.current().length,0)
  const outside=await inbox.waterfall({...req,agent:{id:'outside'}},async()=>42)
  assert.equal(outside,42)
})

test('活跃定时巡查与运行中后台进程按时间排序，不把无主进程算到当前会话',async()=>{
  const {services,ops}=fixture()
  services.sessionController.list=async()=>({items:[{sessionId:'a',updatedAt:200},{sessionId:'b',updatedAt:300}]})
  services.jobs={list:async()=>[{owner:'a',status:'running'},{status:'running'}]}
  services.schedule={catalog:async()=>[{status:'active',kind:'every',target:{sessionId:'b'}}]}
  const rows=(await ops.snapshot()).rows
  assert.deepEqual(rows.map(r=>[r.sessionId,r.status,r.background]),[['b','working','定时监控'],['a','working','后台进程']])
  services.schedule.catalog=async()=>[]
  assert.deepEqual((await ops.snapshot()).rows.map(r=>r.status),['working','idle'])
})

test('飞书回看只按最近五个 AI 气泡计数，排除定时提示、工具与推理',()=>{
  const events=[]
  for(let i=0;i<7;i++) {
    events.push({type:'user/message',data:{content:'用户任务'+i}},
      {type:'user/message',data:{content:'reminders_json: [{"reminder_prompt":"内部指令"}]'}},
      {type:'tool/result',data:{message:{content:'内部工具'}}},
      {type:'assistant/message',data:{message:{content:[{type:'thinking',text:'内部推理'},{type:'text',text:'正文'+i}]}}})
  }
  const parts=renderDetailParts({transcript:recentChat(events)})
  assert.equal(parts.length,6)
  assert.match(parts[1],/用户任务6.*\n.*\n.*正文6/)
  assert.doesNotMatch(parts.join(''),/内部|reminders_json|正文1|用户任务0/)
  assert.match(parts.at(-1),/用户任务2/)
})

test('创建会话须明确给出工作目录并由用户确认，确认单不可复用',async()=>{
  const {deps,services,ledger}=fixture()
  const requests=new Map(),defs=[],created=[]
  const ctx=deps.getCtx()
  ctx.tools={register(def){defs.push(def);return ()=>{}}}
  services.sessionController.create=async request=>{created.push(request);return {sessionId:'new'}}
  createTools({...deps,getCtx:()=>ctx,requests})
  const create=defs.find(d=>d.name==='steward_create_session')
  await assert.rejects(create.execute({title:'无目录'}))
  await create.execute({cwd:process.cwd(),title:'助手',assistant:true})
  assert.equal(created.length,0)
  const ops=createOps({...deps,requests})
  const id=[...requests.keys()][0]
  assert.equal((await ops.handle('session.confirm',{id,accept:true})).ok,false,'untrusted callers cannot confirm')
  assert.equal((await ops.handle('session.confirm',{id,accept:true},{ownerHttp:true})).ok,true)
  assert.equal((await ops.handle('session.confirm',{id,accept:true})).ok,false)
  assert.equal(ledger.state.watch.new.tag,'管家助手')
  assert.equal(created.length,1)
})

test('配置等待时间生效，审批问题不被自动提交',async()=>{
  const {inbox,pending,advance,ledger,models,answered,ops}=fixture()
  assert.equal((await ops.handle('settings.decision',{enabled:true,waitMinutes:0})).ok,false)
  assert.equal((await ops.handle('settings.decision',{enabled:true,waitMinutes:2})).ok,true)
  assert.equal(ledger.state.settings.decisionWaitMinutes,2)
  pending.set('a',[{callId:'safe',state:'continued',questions:[question]},{callId:'approval',state:'continued',questions:[{...question,intent:{kind:'approval'}}]}])
  await inbox.scan();advance(119999);await inbox.scan();await settle();assert.equal(models.length,0)
  advance(1);await inbox.scan();await settle();assert.equal(models.length,1);assert.equal(answered.length,1)
  assert.equal(ledger.state.decisions.find(d=>d.callId==='approval').status,'deferred')
  assert.equal(ledger.state.decisions.find(d=>d.callId==='safe').autoAttempt.waitMinutes,2)
})
test('无法建立回滚点不自动回答',async()=>{
 const {inbox,pending,advance,ledger,answered}=fixture(async()=>{throw Error('dirty')})
 ledger.state.settings.autoDecision=true;ledger.state.settings.decisionWaitMinutes=1
 pending.set('a',[{callId:'safe',state:'continued',questions:[question]}])
 await inbox.scan();advance(60000);await inbox.scan();await settle();assert.equal(answered.length,0)
 assert.equal(ledger.state.decisions[0].status,'deferred');assert.match(ledger.state.decisions[0].reason,/dirty/)
})
test('建立回滚点期间人工答复优先，自动答案不重复投递',async()=>{
 let release;const gate=new Promise(r=>release=r)
 const {inbox,pending,advance,ledger,answered}=fixture(()=>gate)
 ledger.state.settings.autoDecision=true;ledger.state.settings.decisionWaitMinutes=1
 pending.set('a',[{callId:'race',state:'continued',questions:[question]}])
 await inbox.scan();advance(60000);await inbox.scan();await settle()
 await inbox.submit(inbox.current()[0],[{id:'q',selected:['宽松']}])
 release({repository:'fixture',commit:'a'.repeat(40)});await settle()
 assert.equal(answered.length,1);assert.equal(ledger.state.decisions[0].source,'用户')
})
test('重启前的不确定代答不会重新发送',async()=>{
 const {inbox,pending,advance,ledger,answered,models}=fixture()
 ledger.state.settings.autoDecision=true;ledger.state.settings.decisionWaitMinutes=1
 pending.set('a',[{callId:'previous',state:'continued',questions:[question]}])
 await inbox.scan();inbox.current()[0].autoAttempt={rollback:{commit:'a'.repeat(40)}}
 advance(60000);await inbox.scan();await settle()
 assert.equal(answered.length,0);assert.equal(models.length,0)
 assert.equal(ledger.state.decisions[0].status,'deferred')
})
