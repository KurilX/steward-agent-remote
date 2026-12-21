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
function fixture(){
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
  const deps={ledger,getCtx,feishu:{pushQuestion:async q=>pushed.push(q),status:()=>({})},now:()=>clock,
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
  assert.ok(ledger.state.decisions.every(d=>d.source==='管家'&&d.reason==='符合偏好'))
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
