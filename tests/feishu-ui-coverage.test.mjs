// Cross-surface contract coverage for native Feishu payloads. The SDK and steward host
// operations are fixture-only: do not load credentials, make calls, or alter a real chat.
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createReports} from '../dsh-steward/lib/report-delivery.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {createFeishuGateway} from '../dsh-steward/lib/feishu.js'
import {createLedgerStub} from './helpers.mjs'

const OWNER='ou_qa_owner', DIRECT='oc_qa_dm', FOREIGN='oc_qa_group', BOT='ou_qa_bot', APP='cli_0123456789abcdef'
const task='qa-task-01', ROOT='qa-steward', FOCUS='qa-other-1', phrase='Synthetic fixture work'
const longOption='A option '+ '无障碍测试'.repeat(20)+' 🔖'
const now=Date.parse('2026-12-23T10:00:00Z')
const turn=(i,kind,text)=>({kind,text,at:now+i})
function data(){
  const questions=[{id:'q-first',question:'选择方法',multiSelect:false,options:[{label:longOption},{label:'B route'}]}]
  const attention=[{kind:'question',callId:'qa-q',text:'选择方法',questions,token:'qa-token'},
    {kind:'action-card',callId:'qa-act',text:'仅模拟审核',title:'审批记录',action:'approve'}]
  const rows=[{sessionId:ROOT,display:'总管家',alias:'总管家',status:'working',pendingItems:[]},
    ...Array.from({length:14},(_,i)=>({sessionId:'qa-other-'+(i+1),display:'会话样稿 '+(i+1),
      alias:i===0?'样稿A':undefined,status:i===0?'needs-you':'idle',pendingItems:i===0?attention:[],
      children:i===0?[{sessionId:'qa-child',display:'样稿内子会话'}]:[]}))]
  const summary={generatedAt:new Date(now).toISOString(),generatedBy:'manual',
    rows:rows.slice(1).map((r,i)=>({sessionId:r.sessionId,display:r.display,situation:'进度 '+(i+1),decisions:'无',acceptance:'无'}))}
  const jobs=[...Array.from({length:6},(_,i)=>({id:'p-'+i,label:'预约 '+(i+1),text:'第 '+(i+1)+' 个排班',status:'planned',at:now+i})),
    ...Array.from({length:5},(_,i)=>({id:'h-'+i,label:'完成 '+(i+1),text:'活动 '+(i+1),status:'returned',at:now+i}))]
  const memos=[...Array.from({length:7},(_,i)=>({id:'todo-'+i,kind:'todo',text:'待办事项 '+(i+1),createdAt:now+i})),
    {id:'qa-dynamic',kind:'todo',source:'待拍板',dynamic:true,sessionId:FOCUS,callId:'qa-q',text:'动态待答',createdAt:now},
    {id:'qa-dynamic-approval',kind:'review',source:'待验收',dynamic:true,sessionId:FOCUS,callId:'qa-act',text:'动态审批',createdAt:now},
    {id:'review-0',kind:'review',text:'需要验收',createdAt:now},{id:'review-done',kind:'review',text:'已归档样稿',createdAt:now,doneAt:now+5}]
  const inbox=[{...attention[0],sessionId:FOCUS,name:'样稿A',at:now}]
  const snapshot={stewardId:ROOT,rows,summary,jobs,memos,inbox,stewardOutline:'目标：Synthetic 目标\n已完成：详情',settings:{},shares:[]}
  const detail={sessionId:FOCUS,attention,transcript:Array.from({length:7},(_,i)=>({turn:i+1,blocks:[
    turn(i,'user','人类提问 '+(i+1)),turn(i,'tool','工具细节不进飞书正文'),turn(i,'assistant','助手结论 '+(i+1)+'：'+phrase)]}))}
  const models={groups:[{id:'offline-models',name:'模拟模型',models:Array.from({length:9},(_,i)=>({id:'m'+(i+1),name:'QA model '+(i+1)}))}]}
  return {snapshot,detail,models}
}
const ok=value=>({ok:true,value})
const fail=message=>({ok:false,error:{code:'fixture/error',message}})
const templateOK=new Set(['blue','wathet','turquoise','green','yellow','orange','red','carmine','violet','purple','indigo','grey','default'])
const plain=p=>p.tag==='text'?p.json.text:JSON.stringify(p.json)
function actions(content){
  const out=[]
  function walk(n){if(Array.isArray(n)){n.forEach(walk);return}if(!n||typeof n!=='object')return
    if(n.tag==='interactive_container')out.push({label:n.elements[0].text.content,value:n.behaviors[0].value,style:'full-row'})
    if(n.tag==='button')out.push({label:n.text?.content,value:n.value??n.behaviors?.find(b=>b.type==='callback')?.value,style:n.type})
    for(const v of Object.values(n))if(Array.isArray(v)||v&&typeof v==='object') walk(v)
  }
  walk(content);return out
}
function validate(p) {
  if(p.tag!=='interactive')return
  assert.ok(Buffer.byteLength(JSON.stringify(p.wire))<=24000,'legacy card stays within the transport cap')
  assert.ok(p.json.schema==='2.0'?Array.isArray(p.json.body?.elements):Array.isArray(p.json.elements),'has a real Feishu schema')
  if(p.json.header?.template)assert.ok(templateOK.has(p.json.header.template),'known header template')
  for(const button of actions(p.json)) {assert.equal(typeof button.label,'string');assert.ok(button.label.trim());if(button.value)assert.equal(typeof button.value.a,'string')}
  assert.equal(JSON.stringify(p.json).includes('qa-fixture-secret'),false,'never echo credential')
  const text=JSON.stringify(p.json)
  assert.doesNotMatch(text,/\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f][0-9a-f]{2})/i,'never output a split Unicode surrogate')
}
async function make(t,opts={}){
  const sent=[],patches=[],calls=[],downloads=[],uploads=[],logs=[],dispatchers=[]
  const records=new Map(),ledger=createLedgerStub({settings:{stewardId:ROOT}})
  const credentials={readRecord:async k=>records.get(k),modifyRecord:async(k,fn)=>{const v=await fn(records.get(k));records.set(k,v);return v},deleteRecord:async k=>records.delete(k)}
  const d=data()
  await ledger.mutate(s=>{s.watch=Object.fromEntries(d.snapshot.rows.map(row=>[row.sessionId,{sessionId:row.sessionId}]))})
  class Client {
    async request(){return {bot:{open_id:BOT,app_name:'Synthetic bot'}}}
    im={
      message:{create:async p=>{const wire=p.data,tag=wire.msg_type,row={wire,type:p.params.receive_id_type,to:wire.receive_id,tag,json:JSON.parse(wire.content)}
        sent.push(row);if(opts.onMessage){const v=await opts.onMessage(row,ledger);if(v!==undefined)return v}
        if(opts.rejectCard===true&&tag==='interactive')return {code:230099,msg:'card rejected'}
        if(opts.rejectCode&&tag==='interactive')return {code:opts.rejectCode,msg:'synthetic rejected'}
        if(opts.noReceipt===tag)return {code:0}
        return {code:0,data:{message_id:'qa-out-'+sent.length}}},
        patch:async p=>{patches.push(p);return {code:0}}},
      messageResource:{get:async p=>{downloads.push(p);return {getReadableStream:()=> (async function*(){yield Buffer.from('synthetic image')})()}}},
      image:{create:async p=>{uploads.push(p);return {code:0,data:{image_key:'img-qa'}}}},
      file:{create:async p=>{uploads.push(p);if(opts.onUpload){const v=await opts.onUpload(p,ledger);if(v!==undefined)return v}return {code:0,data:{file_key:'doc-qa'}}}}
    }
  }
  class EventDispatcher{register(h){dispatchers.push(h);return this}}
  class WSClient{constructor(p){this.p=p}async start(){this.p.onReady?.()}close(){}getConnectionStatus(){return {state:'connected'}}}
  const switchModels=[]
  const deps={getCtx:()=>({get:k=>k==='credentials'?credentials:undefined}),ledger,logger:{warn:m=>logs.push(String(m))},
    managedQuestions:true,getStewardId:()=>ROOT,loadSdk:()=>({Client,WSClient,EventDispatcher,LoggerLevel:{error:1}}),
    handle:async(op,body,trusted)=>{
      calls.push({op,body,trusted})
      if(opts.intercept){const value=await opts.intercept(op,body,trusted);if(value)return value}
      if(op==='snapshot')return ok(d.snapshot)
      if(op==='detail')return ok({...d.detail,sessionId:body.sessionId})
      if(op==='model.catalog')return ok(d.models)
      if(op==='model.set')return ok({queued:!body.interrupt})
      if(op==='summary.enqueue')return ok({message:'已加入汇总队列 '+task})
      if(op==='ask')return ok({accepted:true})
      if(op==='answer')return ok({status:'answered',message:'已提交答案'})
      if(op==='decide')return ok({status:'accepted'})
      if(op==='session.confirm')return ok({message:body.accept?'已创建合成助手':'已取消创建'})
      if(op==='image.render')return ok({format:'html',path:''})
      if(['memo','plan','question.test','watch.add','watch.remove'].includes(op))return ok({})
      return fail('未知模拟操作 '+op)
    },models:{command:async(key,to)=>{switchModels.push({key,to});return {message:'独立模型接口回执'}}},...opts.gateway}
  const gateway=createFeishuGateway(deps)
  t.after(()=>gateway.dispose())
  const conf=await gateway.configure({appId:APP,appSecret:'qa-fixture-secret'});assert.equal(conf.ok,true)
  await ledger.mutate(s=>Object.assign(s.settings.feishu,{boundOpenId:OWNER,boundChatId:DIRECT,boundAt:new Date(now).toISOString()}))
  const originalBinding=()=>({openId:OWNER,chatId:DIRECT,appId:APP,boundAt:ledger.snapshot().settings.feishu.boundAt})
  const sdk=dispatchers.at(-1)
  assert.deepEqual(Object.keys(sdk).sort(),['application.bot.menu_v6','card.action.trigger','im.message.receive_v1'])
  let serial=0
  const event=(text,o={})=>({sender:{sender_type:'user',sender_id:{open_id:o.who||OWNER}},message:{message_id:o.id||('qa-in-'+(++serial)),
    chat_id:o.chat||DIRECT,chat_type:o.group?'group':'p2p',message_type:o.kind||'text',content:JSON.stringify(o.content||{text}),mentions:o.mention?[{id:{open_id:BOT}}]:[]}})
  const after=async(action,expected=(r=>r.length>0))=>{
    const start=sent.length
    action()
    for(let i=0;i<120;i++){const result=sent.slice(start);if(expected(result)){result.forEach(validate);return result}await delay(5)}
    throw Error('Missing Feishu output; '+JSON.stringify({calls:calls.slice(-5),sent:sent.slice(start),logs}))
  }
  const msg=(text,opt,expect)=>after(()=>sdk['im.message.receive_v1'](event(text,opt||{})),expect)
  const menu=(event_key,expect)=>after(()=>sdk['application.bot.menu_v6']({operator:{operator_id:{open_id:OWNER}},event_key}),expect)
  const cb=(value,info={})=>sdk['card.action.trigger']({operator:{open_id:info?.who||OWNER},context:{open_chat_id:info?.chat||DIRECT},
    action:{value,form_value:info?.form_value}})
  const click=(value,info,expect)=>after(()=>cb(value,info),expect)
  return {gateway,ledger,d,sdk,event,msg,menu,cb,click,after,sent,calls,uploads,downloads,patches,switchModels,originalBinding}
}

// Simulated host and SDK, real Feishu command parser, authority checks, attachment encoder, and owner panel.
test('natural reports: direct private input and addressed helper → model instruction → actual present event → SDK file + panel',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-report-dm-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
  await fs.mkdir(path.join(root,'reports'))
  const name='绿舟验收报告.md',file=path.join(root,'reports',name),payload=Buffer.from('# 绿舟验收\n仅为专项合成样本')
  await fs.writeFile(file,payload)
  await fs.writeFile(path.join(root,'reports','熔炉部署报告.md'),'部署成功')
  let svc
  const h=await make(t,{gateway:{reports:{prepare:(...args)=>svc.prepare(...args)}}})
  const sessions=new Map([ROOT,FOCUS].map(id=>[id,{id,header:{cwd:root}}]))
  svc=createReports({ledger:h.ledger,getCtx:()=>({get:k=>k==='agents'?{get:id=>({session:sessions.get(id)})}:{host:()=>undefined,get:()=>root}}),
    sendFile:(...args)=>h.gateway.sendReportFile(...args),notify:(...args)=>h.gateway.notifyOrchestration(...args)})
  for(const [who,msg,id] of [[ROOT,'/report 给我最近那次上线前签字用的材料','nl1'],[FOCUS,'问 样稿A /reports+把绿舟验收报告发给我','nl2']]){
    await h.msg(msg,{id});const {body}=h.calls.filter(c=>c.op==='ask').at(-1)
    assert.equal(body.sessionId,who);assert.match(body.text,/present/);assert.match(body.text,/绿舟验收报告\.md/);assert.match(body.text,/熔炉部署报告/);assert.match(body.text,/不要求文件名或标题和用户用词相同/)
    const event=(type,data)=>svc.event(sessions.get(who),{type,data})
    await event('turn/start',{turn:4});await event('user/message',{source:{kind:'user',rpcId:body.requestId}})
    await event('deliverables/presented',{turn:4,callId:'qa-present',files:[{path:file}]})
    await event('turn/end',{turn:4,reason:{kind:'completed'}});await event('turn/end',{turn:4,reason:{kind:'completed'}})
    const answer=(await svc.panel('list')).at(-1);assert.equal(answer.status,'sent')
    assert.deepEqual(Buffer.from((await svc.panel('download',answer.id)).data,'base64'),payload)
  }
  assert.equal(h.uploads.length,2);assert.deepEqual(h.uploads[0].data.file,payload)
  for(const row of h.sent.filter(v=>v.tag==='file')){assert.equal(row.type,'open_id');assert.equal(row.to,OWNER);assert.deepEqual(row.json,{file_key:'doc-qa'})}
  await h.msg('/report 发给我黑鸦验收报告');const noMatch=h.calls.filter(c=>c.op==='ask').at(-1).body;assert.match(noMatch.text,/黑鸦/);assert.match(noMatch.text,/无匹配：说明未找到，不调用 present/);
  for(const [type,data] of [['turn/start',{turn:5}],['user/message',{source:{kind:'user',rpcId:noMatch.requestId}}],['turn/end',{turn:5,reason:{kind:'completed'}}]])await svc.event(sessions.get(ROOT),{type,data});assert.equal(h.uploads.length,2)
  const askCount=h.calls.filter(v=>v.op==='ask').length
  await h.msg('/reports 把验收报告发给我',{group:true,chat:FOREIGN,mention:true},contains('私聊'))
  await h.sdk['im.message.receive_v1'](h.event('/reports 把验收报告发给我',{who:'ou_other'}))
  await h.sdk['im.message.receive_v1'](h.event('/reports 把验收报告发给我',{id:'nl1'}))
  await delay(12);assert.equal(h.calls.filter(v=>v.op==='ask').length,askCount)
  // Also reject transport replay after a gateway/plugin restart (persisted envelope ID, no file bytes in ledger).
  await assert.rejects(()=>svc.prepare(ROOT,'/reports 把验收报告发给我',h.originalBinding(),'nl1'),/已处理过/)
})
test('natural reports: no SDK message receipt → status unknown + honest DM, never auto-resend',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-report-receipt-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
  await fs.mkdir(path.join(root,'reports'));const fp=path.join(root,'reports','acceptance.md');await fs.writeFile(fp,'Synthetic only')
  let svc
  const h=await make(t,{noReceipt:'file',gateway:{reports:{prepare:(...a)=>svc.prepare(...a)}}})
  const session={id:ROOT,header:{cwd:root}}
  svc=createReports({ledger:h.ledger,getCtx:()=>({get:k=>k==='agents'?{get:()=>({session})}:{host:()=>undefined,get:()=>root}}),
    sendFile:(...a)=>h.gateway.sendReportFile(...a),notify:(...a)=>h.gateway.notifyOrchestration(...a)})
  await h.msg('/reports 把最近完成的验收报告发给我');const req=h.calls.find(c=>c.op==='ask').body.requestId
  const e=(type,data)=>svc.event(session,{type,data})
  await e('turn/start',{turn:1});await e('user/message',{source:{kind:'user',rpcId:req}})
  await e('deliverables/presented',{turn:1,callId:'p',files:[{path:fp}]});await e('turn/end',{turn:1,reason:{kind:'completed'}})
  const [r]=await svc.panel('list');assert.equal(r.status,'delivery-unknown');assert.match(content(h.sent),/投递状态未知/)
  await svc.panel('approve',r.id);assert.equal(h.uploads.length,1)
})

test('file delivery distinguishes definite Feishu refusal from uncertain submissions without retry or raw error disclosure',async t=>{
  const cases=[
    ['upload content','upload',()=>({code:230022,msg:'raw-platform-detail',data:{file_key:'misleading-id'}}),'delivery-rejected','内容策略'],
    ['message permission','message',()=>{throw Object.assign(Error('raw-platform-detail'),{response:{status:403,data:{code:99991663}}})},'delivery-rejected','访问权限'],
    ['redacted message refused','derivative',()=>({code:'230028',msg:'raw-platform-detail',data:{message_id:'contradictory-id'}}),'delivery-rejected','内容策略'],
    ['server failure','message',()=>{throw Object.assign(Error('raw-platform-detail'),{response:{status:503,data:{code:230028}}})},'delivery-unknown','状态未知'],
    ['network timeout','upload',()=>{throw Object.assign(Error('raw-platform-detail'),{code:'ETIMEDOUT'})},'delivery-unknown','状态未知'],
    ['unclassified code','message',()=>({code:888888,msg:'raw-platform-detail'}),'delivery-unknown','状态未知'],
    ['absent message id','message',()=>({code:0,data:{}}),'delivery-unknown','状态未知']
  ]
  for(const [label,stage,result,expected,reason] of cases)await t.test(label,async st=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-file-outcome-'));st.after(()=>fs.rm(root,{recursive:true,force:true}))
    await fs.mkdir(path.join(root,'reports'));const fp=path.join(root,'reports','qa.md')
    await fs.writeFile(fp,stage==='derivative'?'QA contact qa-file@example.org':'QA example')
    let svc
    const h=await make(st,{gateway:{reports:{prepare:(...a)=>svc.prepare(...a)}},
      onUpload:()=>stage==='upload'?result():undefined,onMessage:row=>row.tag==='file'&&stage!=='upload'?result():undefined})
    const session={id:ROOT,header:{cwd:root}},e=(type,data)=>svc.event(session,{type,data})
    svc=createReports({ledger:h.ledger,getCtx:()=>({get:k=>k==='agents'?{get:()=>({session})}:{host:()=>undefined,get:()=>root}}),
      sendFile:(...a)=>h.gateway.sendReportFile(...a),notify:(...a)=>h.gateway.notifyReportSafety(...a)})
    await h.msg('/reports 给我刚刚完成的报告')
    const {requestId}=h.calls.find(c=>c.op==='ask').body
    await e('turn/start',{turn:1});await e('user/message',{source:{kind:'user',rpcId:requestId}})
    await e('deliverables/presented',{turn:1,callId:'p',files:[{path:fp}]})
    await e('turn/end',{turn:1,reason:{kind:'completed'}})
    const [r]=await svc.panel('list');assert.equal(r.status,expected);assert.equal(r.terminalNotice,'platform-accepted')
    await svc.panel('approve',r.id);await e('turn/end',{turn:1,reason:{kind:'completed'}})
    assert.equal(h.uploads.length,1);assert.equal(h.sent.filter(v=>v.tag==='file').length,stage==='upload'?0:1)
    const notices=h.sent.filter(v=>v.tag==='text'&&v.json.text.includes(reason))
    assert.equal(notices.length,1);assert.equal(notices[0].to,OWNER)
    assert.doesNotMatch(content(h.sent),/raw-platform-detail|qa-file@example|contradictory-id|misleading-id/)
    if(stage==='derivative'){
      assert.equal(r.localGate,'derivative-only');assert.equal(r.notice,'platform-accepted')
      assert.equal(h.uploads[0].data.file.toString(),'QA contact [REDACTED]')
    }
  })
})
test('internal report gate confirms notice, then sends only a separately rescanned textual derivative',async t=>{
  for(const [mode,command] of [['legacy','/report reports/验收.md | 交付这份报告'],['natural','/reports 把最近完成的验收报告发给我']]){
    await t.test(mode,async st=>{
      const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-local-redact-'));st.after(()=>fs.rm(root,{recursive:true,force:true}))
      const dir=path.join(root,'reports');await fs.mkdir(dir);const file=path.join(dir,'验收.md')
      const original='# 合成验收\r\n- 联络 qa-artifact@example.org\r\n- 测试网段 10.2.3.4\r\n'
      await fs.writeFile(file,original)
      let svc, notices=0, uploads=0
      const h=await make(st,{gateway:{reports:{issue:(...a)=>svc.issue(...a),prepare:(...a)=>svc.prepare(...a)}},
        onMessage:r=>{if(r.tag==='text'&&r.json.text.includes('本机敏感检查已拦截原报告'))notices++},
        onUpload:p=>{uploads++;assert.equal(notices,1,'do not upload before the failure notice has a receipt');assert.equal(p.data.file_name,'报告-已脱敏.md')}
      })
      const session={id:ROOT,header:{cwd:root}}
      svc=createReports({ledger:h.ledger,getCtx:()=>({get:k=>k==='agents'?{get:()=>({session})}:{host:()=>undefined,get:()=>root}}),
        sendFile:(...a)=>h.gateway.sendReportFile(...a),notify:(...a)=>h.gateway.notifyReportSafety(...a)})
      await h.msg(command)
      const req=h.calls.find(c=>c.op==='ask').body.requestId
      const e=(type,data)=>svc.event(session,{type,data})
      await e('turn/start',{turn:7});await e('user/message',{source:{kind:'user',rpcId:req}})
      await e('deliverables/presented',{turn:7,callId:'p',files:[{path:file}]});await e('turn/end',{turn:7,reason:{kind:'completed'}})
      const [after]=await svc.panel('list')
      assert.equal(after.status,'redacted-submitted');assert.equal(after.notice,'platform-accepted')
      assert.equal(after.localGate,'derivative-only');assert.equal(after.name,'报告-已脱敏.md')
      assert.equal(notices,1);assert.equal(uploads,1)
      const redacted='# 合成验收\r\n- 联络 [REDACTED]\r\n- 测试网段 [REDACTED]\r\n'
      assert.equal(h.uploads[0].data.file.toString(),redacted)
      assert.equal(Buffer.from((await svc.panel('download',after.id)).data,'base64').toString(),redacted)
      assert.deepEqual(await fs.readdir(dir),['验收.md']);assert.equal(await fs.readFile(file,'utf8'),original)
      assert.doesNotMatch(content(h.sent),/qa-artifact@example|10\.2\.3\.4|验收\.md/)
      assert.equal(h.sent.find(r=>r.tag==='file').to,OWNER)
      await svc.panel('approve',after.id);await e('turn/end',{turn:7,reason:{kind:'completed'}})
      assert.equal(h.uploads.length,1);assert.equal(h.sent.filter(r=>r.tag==='file').length,1)
    })
  }
})
test('internal report gate stops on absent/contradictory notice, file substitution, rebinding, or unsupported/secret content',async t=>{
 for(const mode of ['noNoticeReceipt','badNoticeCode','sourceChanged','bindingChanged','secret','html','complexMarkdown','unsafeName','manual','fileUnknown']){
  await t.test(mode,async st=>{
   const root=await fs.mkdtemp(path.join(os.tmpdir(),'steward-local-dlp-stop-'));st.after(()=>fs.rm(root,{recursive:true,force:true}))
   const name=mode==='html'?'check.html':mode==='unsafeName'?'qa-artifact@example.org.md':'check.md',file=path.join(root,name)
   const sample='QA report contact qa-artifact@example.org'
   const original=mode==='html'?'<a href="mailto:qa-artifact@example.org">QA report</a>':
     mode==='secret'?sample+'\napi_key=never-share-synthetic':mode==='complexMarkdown'?sample+'\n[open](mailto:qa-artifact@example.org)':sample
   await fs.writeFile(file,original)
   let svc
   const h=await make(st,{gateway:{reports:{issue:(...a)=>svc.issue(...a),prepare:(...a)=>svc.prepare(...a)}},noReceipt:mode==='fileUnknown'?'file':undefined,
     onMessage:async(row,ledger)=>{
       if(row.tag!=='text'||!row.json.text.includes('本机敏感检查已拦截原报告'))return
       if(mode==='noNoticeReceipt')return {code:0}
       if(mode==='badNoticeCode')return {code:230028,data:{message_id:'misleading-marker'}}
       if(mode==='sourceChanged')await fs.writeFile(file,'this replacement was not authorized')
       if(mode==='bindingChanged')ledger.state.settings.feishu.boundAt='changed'
     }})
   const session={id:ROOT,header:{cwd:root}}
   svc=createReports({ledger:h.ledger,getCtx:()=>({get:k=>k==='agents'?{get:()=>({session})}:{host:()=>undefined,get:()=>root}}),
     sendFile:(...a)=>h.gateway.sendReportFile(...a),notify:(...a)=>h.gateway.notifyReportSafety(...a)})
   await h.msg(mode==='manual'?'看看本机报告':'/report '+name+' | 交付')
   const req=h.calls.find(c=>c.op==='ask').body.requestId,e=(type,data)=>svc.event(session,{type,data})
   await e('turn/start',{turn:1});await e('user/message',{source:{kind:'user',rpcId:req}})
   await e('deliverables/presented',{turn:1,callId:'p',files:[{path:file}]});await e('turn/end',{turn:1,reason:{kind:'completed'}})
   const [record]=await svc.panel('list')
   if(mode==='manual'){
     assert.equal(record.status,'pending')
     await svc.panel('approve',record.id)
   }
   if(mode==='bindingChanged')assert.equal(record,undefined)
   else {
     const [after]=await svc.panel('list')
     assert.equal(after.status,mode==='fileUnknown'?'delivery-unknown':'blocked')
     if(mode==='fileUnknown'){
       await svc.panel('approve',after.id)
       assert.match(content(h.sent),/未获得飞书文件消息回执/)
     }else await assert.rejects(()=>svc.panel('download',after.id),/不可下载/)
   }
   if(mode==='sourceChanged')assert.match(content(h.sent),/复查未通过/)
   assert.equal(h.uploads.length,mode==='fileUnknown'?1:0);assert.doesNotMatch(content(h.sent),/qa-artifact@example|never-share-synthetic/)
  })
 }
})

const card=(arr)=>arr.findLast(r=>r.tag==='interactive')?.json
const title=arr=>card(arr)?.header?.title?.content
const content=arr=>arr.map(plain).join('\n')
const action=(arr,verb,pred=()=>true)=>{
  const a=actions(card(arr)).find(b=>b.value?.a===verb&&pred(b.value))
  assert.ok(a,'missing real callback '+verb+' '+title(arr));return a.value
}
const awaitCard=arr=>arr.some(r=>r.tag==='interactive')
const contains=word=>arr=>content(arr).includes(word)


test('看 identifies the displayed global ordinal across list pages even if activity order changes',async t=>{
  const h=await make(t)
  const pg1=await h.msg('列表',{},awaitCard)
  const next=action(pg1,'list',v=>v.offset===6)
  // Move an item to the front after page 1 but before page 2; the same list must not renumber.
  h.d.snapshot.rows[12].pinned=true
  const pg2=await h.click(next,{},awaitCard)
  assert.match(content(pg2),/7\. \*\*会话样稿 7\*\*/)
  await h.msg('看 第7个',{},awaitCard)
  assert.deepEqual(h.calls.filter(v=>v.op==='detail').at(-1)?.body,{sessionId:'qa-other-7',recentChat:true,includeTools:false})
  await h.msg('看 ７',{},awaitCard)
  assert.equal(h.calls.filter(v=>v.op==='detail').at(-1)?.body.sessionId,'qa-other-7')
  h.d.snapshot.rows=h.d.snapshot.rows.filter(v=>v.sessionId!=='qa-other-7')
  const before=h.calls.filter(v=>v.op==='detail').length
  await h.msg('看 7',{},contains('不在当前常用列表'))
  assert.equal(h.calls.filter(v=>v.op==='detail').length,before)
})
test('看 uses alias, title, full root/native-child ID, unique partial, grounded natural description; no model or write',async t=>{
  const h=await make(t)
  const row=h.d.snapshot.rows[1]
  row.alias='管家助手 · steward-layout-qa-20261223-205512'
  row.title='屏幕视觉校验';row.tag='管家助手';row.children[0].parentId=FOCUS
  const detailCalls=()=>h.calls.filter(v=>v.op==='detail')
  for(const [q,target] of [
    ['看 管家助手 · steward-layout-qa-20261223-205512',FOCUS],
    ['查看 屏幕视觉校验',FOCUS],
    ['看 '+ROOT,ROOT],
    ['看 qa-child','qa-child'],
    ['看 排版验收助手',FOCUS],
    ['看 负责排版验收的测试助手',FOCUS],
    ['看 layout-qa',FOCUS],
    ['看 帮我查看那个负责样式回归的助手',FOCUS]
  ]){
    const result=await h.msg(q)
    assert.ok(card(result),q+': '+content(result).slice(0,280))
    assert.deepEqual(detailCalls().at(-1)?.body,{sessionId:target,recentChat:true,includeTools:false},q)
  }
  const total=detailCalls().length
  await h.msg('看 负责宇宙装甲验收的测试助手',{},contains('找不到'))
  await h.msg('看 session-hidden-guess',{},contains('找不到'))
  assert.equal(detailCalls().length,total)
  assert.ok(h.calls.every(c=>['snapshot','detail'].includes(c.op)),h.calls.map(c=>c.op).join(','))
})
test('看 does not open first match: plain scoped clarification, read-only host call only on choice; expired binding and copied cards denied',async t=>{
  const h=await make(t)
  for(const [i,kind] of [[1,'amber'],[2,'jade']]){
    h.d.snapshot.rows[i].alias='重复验收助手'
    h.d.snapshot.rows[i].title='steward-panel-qa-filter-'+kind
    h.d.snapshot.rows[i].tag='管家助手'
  }
  const detailCalls=()=>h.calls.filter(v=>v.op==='detail')
  const exact=await h.msg('看 重复验收助手',{},awaitCard)
  assert.match(title(exact),/想看哪一个/)
  assert.equal(detailCalls().length,0)
  const partial=await h.msg('看 steward-panel-qa-filter',{},awaitCard)
  assert.match(title(partial),/想看哪一个/)
  const natural=await h.msg('看 负责验收的助手',{},awaitCard)
  assert.match(title(natural),/想看哪一个/)
  const v=action(partial,'viewPick',c=>c.n===2)
  assert.equal(detailCalls().length,0)
  await h.cb(v,{chat:FOREIGN})
  await h.cb(v,{who:'ou_other'})
  await delay(12)
  assert.equal(detailCalls().length,0)
  await h.click(v,{},awaitCard)
  assert.equal(detailCalls().at(-1).body.sessionId,'qa-other-2')
  const plain=content(natural).match(/看 选择 ([a-f0-9]{12}) 1/)
  assert.ok(plain)
  await h.msg('看 选择 '+plain[1]+' 1',{},awaitCard)
  assert.equal(detailCalls().at(-1).body.sessionId,FOCUS)
  await h.msg('看 steward-panel-qa-filter',{group:true,chat:FOREIGN,mention:true},contains('私聊'))
  assert.equal(detailCalls().length,2)
  h.ledger.state.settings.feishu.boundAt='rebinding'
  await h.click(v,{},contains('已过期'))
  assert.equal(detailCalls().length,2)
  await h.msg('看 steward-panel-qa-filter',{},awaitCard)
  h.d.snapshot.rows=h.d.snapshot.rows.filter(v=>v.sessionId!=='qa-other-2')
  await h.click(h.sent.map(x=>x).filter(x=>x.tag==='interactive').map(x=>actions(x.json)).flat().findLast(x=>x.value?.a==='viewPick'&&x.value.n===2).value,{},contains('已不在可查看范围'))
  assert.equal(detailCalls().length,2)
})

test('看 clarification survives explicit card rejection with usable scoped text prompt',async t=>{
  const h=await make(t,{rejectCard:true})
  h.d.snapshot.rows[1].alias='amber shared fixture'
  h.d.snapshot.rows[2].alias='jade shared fixture'
  const result=await h.msg('看 shared fixture',{},r=>r.some(x=>x.tag==='text'))
  assert.equal(h.calls.filter(v=>v.op==='detail').length,0)
  const plain=result.find(v=>v.tag==='text').json.text
  assert.match(plain,/amber shared fixture/);assert.match(plain,/jade shared fixture/)
  const key=plain.match(/看 选择 ([a-f0-9]{12}) 1/)[1]
  await h.msg('看 选择 '+key+' 2',{},r=>r.some(x=>x.tag==='text'))
  assert.equal(h.calls.filter(v=>v.op==='detail').at(-1).body.sessionId,'qa-other-2')
})

test('看 image description only uses explicit current-scope image receipts, clarifies ties',async t=>{
  const receipt=new Map()
  let key
  const h=await make(t,{gateway:{images:{recentAccepted:(to)=>{key=to;return receipt}}}})
  for(const [i,color] of [[1,'甲'],[2,'乙']]){h.d.snapshot.rows[i].alias='验收测试助手'+color;h.d.snapshot.rows[i].tag='管家助手'}
  const detailCalls=()=>h.calls.filter(v=>v.op==='detail')
  const q='看 最近接收图片的测试助手'
  await h.msg(q,{},contains('没有找到'))
  assert.deepEqual(key,{...h.originalBinding(),domain:'feishu'})
  assert.equal(detailCalls().length,0)
  receipt.set('unscoped-should-not-be-used',1000)
  receipt.set(FOCUS,100);receipt.set('qa-other-2',200)
  await h.msg(q,{},awaitCard)
  assert.equal(detailCalls().at(-1)?.body.sessionId,'qa-other-2')
  receipt.set(FOCUS,200)
  await h.msg(q,{},arr=>title(arr)?.includes('想看哪一个'))
  assert.equal(detailCalls().length,1)
})

test('registered bot menu and principal first-screen navigation cover every stock menu key',async t=>{
  const h=await make(t)
  const main=await h.msg('面板')
  assert.match(title(main),/总管家面板/)
  const high=card(main).elements.filter(e=>e.tag==='action').flatMap(e=>e.actions||[]).map(a=>a.value.a)
  assert.deepEqual(high,['inbox','panel','view','list','summary','force'])
  assert.match(content(main),/审批记录/)
  assert.match(content(main),/需要验收/)
  assert.equal(actions(card(main)).filter(a=>a.value?.a==='compose').length,1)
  for(const [key,expected] of [['steward_panel','总管家面板'],['steward_todo','待办'],['steward_review','待验收'],
    ['steward_overview','总管家面板'],['steward_timeline','工作时间线'],['steward_agenda','排班表']]){
    await t.test(key,async ()=>assert.ok(title(await h.menu(key,awaitCard)).includes(expected)))
  }
  assert.match(content(await h.msg('帮助')),/\/models/)
  assert.match(content(await h.msg('提纲')),/Synthetic 目标/)
  for(const [verb,regex] of [['panel',/总管家面板/],['outline',/项目提纲/],['memo',/待办/],['agenda',/排班表/],['history',/工作时间线/],['overview',/总管家面板/]])assert.match(title(await h.click(action(main,verb),null,awaitCard)),regex)
})

test('list, remembered summary, named detail and child detail navigate by emitted callback',async t=>{
  const h=await make(t)
  const codes=await h.msg('列表'), second=await h.click(action(codes,'list',v=>v.offset===6))
  assert.match(content(codes),/样稿A/)
  assert.match(content(second),/会话样稿 12/)
  assert.match(content(await h.click(action(second,'list',v=>v.offset===0))),/样稿A/)
  const old=await h.msg('汇总')
  assert.match(title(old),/常用会话汇总/)
  const output=[...old]
  for(let slot=0, page=old;slot<40;slot++){
    const nav=actions(card(page)).find(b=>b.value?.a==='summaryPage'&&b.label==='下一页') ||
      actions(card(page)).find(b=>b.value?.a==='summary'&&b.label==='下一页')
    if(!nav)break
    page=await h.click(nav.value,null,awaitCard);output.push(...page)
  }
  assert.match(content(output),/进度 14/)
  assert.ok(output.length>1)
  assert.equal(h.calls.filter(c=>c.op==='summary.enqueue').length,0)
  const short=await h.msg('看 样稿A')
  assert.match(title(short),/样稿A/);assert.match(content(short),/人类提问 7/);assert.match(content(short),/助手结论 3/)
  assert.doesNotMatch(content(short),/助手结论 2|工具细节不进/)
  assert.match(title(await h.click(action(short,'view'))),/样稿A/)
  assert.match(title(await h.msg('看 总管家')),/总管家/)
  const full=await h.msg('看 样稿A 详细',null,awaitCard)
  assert.match(content(full),/飞书.*(正文|工具)|不展示.*工具|不显示.*工具/);assert.doesNotMatch(content(full),/工具细节不进/)
  assert.match(title(await h.msg('看 qa-child')),/样稿内子会话/)
  assert.match(content(await h.msg('看 没有此会话')),/找不到/)
})

test('four primary navigation actions, creation confirmation, and model callbacks do not fabricate success',async t=>{
  const h=await make(t)
  assert.match(content(await h.msg('/models ping')),/独立模型接口/)
  assert.equal(h.switchModels.at(-1).key,'ping');assert.deepEqual(h.switchModels.at(-1).to,h.originalBinding())
  const models=await h.msg('模型 样稿A QA')
  assert.match(title(models),/切换模型/)
  const more=await h.click(action(models,'search',v=>v.offset===4))
  assert.match(content(more),/QA model 5/)
  assert.match(content(await h.click(action(more,'switch',v=>!v.interrupt))),/已排队/)
  assert.match(content(await h.click(action(more,'switch',v=>v.interrupt))),/已切换/)
  assert.equal(h.calls.filter(c=>c.op==='model.set').length,2)
  const create=await h.after(()=>void h.gateway.pushCreation({id:'qa-create',title:'Synthetic helper',cwd:'C:\\QA',assistant:true,expires:Date.now()+50000}),awaitCard)
  const yes=action(create,'createSession',v=>v.accept)
  h.cb(yes,{chat:FOREIGN});await delay(15)
  assert.equal(h.calls.filter(c=>c.op==='session.confirm').length,0)
  assert.match(content(await h.click(yes)),/已创建合成助手/)
  h.cb(yes); await delay(15)
  assert.equal(h.calls.filter(c=>c.op==='session.confirm').length,1)
  const stale=await h.after(()=>void h.gateway.pushCreation({id:'qa-stale-create',title:'过期',cwd:'C:\\QA',assistant:false,expires:Date.now()-1}),awaitCard)
  h.cb(action(stale,'createSession',v=>!v.accept));await delay(15)
  assert.equal(h.calls.filter(c=>c.op==='session.confirm').length,1)
})

test('question option and custom form are emitted, full option retained, stale custom and replay are safe',async t=>{
  const h=await make(t)
  const inbox=await h.msg('待答',null,awaitCard)
  assert.match(title(inbox),/提问/)
  let todo=await h.msg('待办');if(!actions(card(todo)).some(b=>b.value?.a==='question'))todo=await h.click(action(todo,'memo',v=>v.offset===5),null,awaitCard)
  const fromTodo=await h.click(action(todo,'question'),null,awaitCard)
  assert.match(title(fromTodo),/提问/)
  const choice=actions(card(inbox)).find(b=>b.value?.a==='ans'&&(Array.isArray(b.value.v)?b.value.v:[b.value.v]).includes(longOption))
  assert.ok(choice);assert.equal(choice.label,'1. '+longOption);assert.equal(choice.style,'full-row')
  const answer=await h.click(choice.value,null,contains('已提交'))
  assert.match(content(answer),/已提交/)
  const form=await h.click(action(inbox,'custom'),null,awaitCard);assert.equal(card(form).schema,'2.0')
  const submit=action(form,'customSubmit')
  await h.click(submit,{form_value:{instruction:'2'}},contains('已提交'))
  h.cb(submit,{form_value:{instruction:'2'}})
  await delay(15);assert.equal(h.calls.filter(c=>c.op==='answer').length,2)
  const second=await h.click(action(inbox,'custom'),null,awaitCard)
  h.d.snapshot.inbox=[]
  assert.match(content(await h.click(action(second,'customSubmit'),{form_value:{instruction:'2'}})),/已关闭/)
  assert.match(content(await h.msg('待答')),/暂无待答/)
  const approval=await h.click(action(await h.msg('待验收'),'pendingDetail'),null,awaitCard)
  const approve=actions(card(approval)).find(a=>a.value?.a==='decide');assert.equal(approve.style,'danger')
  assert.match(content(await h.click(approve.value)),/行动卡结果：accepted/)
})

test('checklists, agenda, timeline, forms and bare instructions follow registered SDK route',async t=>{
  const h=await make(t)
  const memo=await h.msg('待办');const next=await h.click(action(memo,'memo',v=>v.offset===5))
  assert.match(content(next),/待办事项 7/)
  const check=action(next,'check',v=>v.id==='todo-6');await h.click(check,null,contains('已完成'))
  const review=await h.msg('待验收');const closed=await h.click(action(review,'memo',v=>v.closed))
  assert.match(content(closed),/已归档样稿/)
  const form=await h.click(action(review,'compose'),null,awaitCard)
  assert.equal(card(form).schema,'2.0')
  const formValue=action(form,'submit')
  await h.click(formValue,{form_value:{instruction:'合成待验收文本'}},awaitCard)
  h.cb(formValue,{form_value:{instruction:'合成待验收文本'}});await delay(15)
  assert.equal(h.calls.filter(c=>c.op==='memo'&&c.body.action==='add').length,1)
  const agenda=await h.msg('排班'), another=await h.click(action(agenda,'agenda',v=>v.offset===4))
  assert.match(content(another),/第 6 个排班/)
  await h.click(action(agenda,'run'),null,contains('提交给总管家'))
  await h.click(action(agenda,'cancel'),null,contains('取消排班'))
  const history=await h.msg('时间线')
  assert.equal(actions(card(history)).some(x=>['run','cancel'].includes(x.value?.a)),false)
  assert.match(content(await h.msg('排班 不合法时间')),/格式：排班/)
  const dispatch=await h.click(action(await h.msg('面板'),'compose',v=>v.kind==='chat'))
  await h.click(action(dispatch,'submit'),{form_value:{instruction:'普通合成指令'}},contains('总管家已接收'))
  await h.msg('插队 合成短句')
  assert.ok(h.calls.some(c=>c.op==='ask'&&c.body.mode==='steer'&&c.body.text==='合成短句'))
})

test('latest summary vs normal/forced generation remain distinct, including queued backend error',async t=>{
  const h=await make(t,{intercept:(op,body)=>op==='summary.enqueue'&&body.force?fail('Synthetic queue unavailable'):undefined})
  const legacy=await h.msg('汇总');assert.match(title(legacy),/常用会话汇总/)
  assert.match(content(await h.msg('生成汇总')),/已加入汇总队列/)
  const reject=await h.click(action(await h.msg('面板'),'force'))
  assert.match(content(reject),/Synthetic queue unavailable/)
  assert.deepEqual(h.calls.filter(c=>c.op==='summary.enqueue').map(c=>c.body.force),[false,true])
  assert.ok(h.calls.filter(c=>c.op==='summary.enqueue').every(c=>c.trusted.privateOwner.openId===OWNER))
})

test('size/Unicode recovery uses interactive pagination and plain continuation without resending first page',async t=>{
  const h=await make(t)
  const big=Array.from({length:42},(_,i)=>('**标记 '+(i+1)+'**\n'+'英日中𠮷🔖abc '.repeat(125))).join('\n\n')
  const p=await h.after(()=>void h.gateway.pushCompletions([{sessionId:FOCUS,label:'大任务',reply:big,reason:'completed'}]),awaitCard)
  const next=action(p,'page',v=>v.page===1)
  const viewed=await h.click(next,null,awaitCard);assert.notEqual(title(p),title(viewed));assert.equal(viewed[0].to,OWNER)
  const bad=await h.click({...next,page:99999});assert.match(content(bad),/页面已过期/)
  const other=await make(t,{rejectCard:true})
  const fallback=await other.after(()=>void other.gateway.pushCompletions([{sessionId:FOCUS,label:'压缩任务',reply:big,reason:'completed'}]),a=>a.some(r=>r.tag==='text'))
  const ref=content(fallback.filter(r=>r.tag==='text')).match(/续读 ([a-f0-9]{16})/)
  assert.ok(ref)
  const follow=await other.msg('续读 '+ref[1])
  assert.equal(follow[0].type,'open_id');assert.equal(follow[0].to,OWNER)
  assert.notEqual(content(fallback.filter(r=>r.tag==='text')),content(follow))
})

test('image command fallback, image/file push and task notification respect recipient and missing receipt',async t=>{
  const h=await make(t,{noReceipt:'text'})
  const result=await h.msg('总览图',null,awaitCard)
  assert.match(content(result),/图片暂不可用/);assert.match(title(result),/总管家面板/)
  const to=h.originalBinding()
  await h.gateway.sendOwnerImage(to,Buffer.from('fixture image only'),()=>true,'qa-image-1')
  await h.gateway.sendReportFile(to,'fixture.md',Buffer.from('# Example'),()=>true)
  assert.deepEqual(h.sent.filter(o=>['image','file'].includes(o.tag)).map(o=>[o.type,o.to]),[['open_id',OWNER],['open_id',OWNER]])
  assert.equal((await h.gateway.notifyOrchestration('Fixture summary status',to)).state,'unknown')
  const before=h.sent.length
  await h.ledger.mutate(s=>{s.settings.feishu.boundAt='new-binding'})
  assert.equal((await h.gateway.notifyOrchestration('Not for new binding',to)).state,'scope')
  assert.equal(h.sent.length,before)
})

test('bound group read requests do not put private panel cards in the source group',async t=>{
  const h=await make(t)
  for(const cmd of ['面板','列表','汇总','提纲','看 样稿A']){
    const events=await h.msg(cmd,{group:true,mention:true,chat:FOREIGN})
    assert.equal(events.some(m=>m.to===FOREIGN&&(m.tag==='interactive'||/会话样稿|Synthetic 目标|人类提问/.test(plain(m)))),false,cmd)
  }
  for(const e of [h.event('面板',{group:true,chat:FOREIGN}),h.event('面板',{who:'ou_unbound',group:true,mention:true,chat:FOREIGN})]) {
    const before=h.sent.length;h.sdk['im.message.receive_v1'](e);await delay(20);assert.equal(h.sent.length,before)
  }
})

test('commands for answer, decision, watch, probe, invalid options and ask run their matching host operations',async t=>{
  const h=await make(t)
  await h.msg('答 样稿A qa-q 2',null,contains('已提交'))
  assert.deepEqual(h.calls.find(c=>c.op==='answer').body.answers,[{id:'q-first',selected:['B route']}])
  assert.match(content(await h.msg('答 样稿A missing 1')),/找不到这个提问/)
  assert.match(content(await h.msg('按 样稿A qa-act')),/行动卡结果：accepted/)
  assert.match(content(await h.msg('按 样稿A missing')),/没有动作名/)
  assert.match(content(await h.msg('添加 qa-new')),/已加入常用/)
  assert.match(content(await h.msg('移除 样稿A')),/已移出常用/)
  assert.match(content(await h.msg('绑定 11111111')),/已经绑定/)
  h.sdk['im.message.receive_v1'](h.event('自检提问'))
  for(let i=0;i<60&&!h.calls.some(c=>c.op==='question.test');i++)await delay(5)
  assert.ok(h.calls.some(c=>c.op==='question.test'))
  const original=h.event('问 样稿A 测试专用文字',{id:'qa-stable-id'})
  await h.after(()=>h.sdk['im.message.receive_v1'](original),contains('已发送给'))
  h.sdk['im.message.receive_v1'](original);await delay(15)
  assert.equal(h.calls.filter(c=>c.op==='ask'&&c.body.text==='测试专用文字').length,1)
  assert.match(content(await h.msg('问 样稿A')),/格式：问/)
})

test('incoming image, caption, duplicate and multiple-image status parse through SDK events',async t=>{
  const staged=[],delivered=[]
  const h=await make(t,{gateway:{images:{allowed:()=>true,stage:async o=>{staged.push(await o.read());return {id:'a'.repeat(24)}},deliver:async o=>{delivered.push(o);return {state:'accepted'}}}}})
  const img=h.event('',{id:'qa-qaimg',kind:'image',content:{image_key:'fake_key'}})
  await h.after(()=>h.sdk['im.message.receive_v1'](img),contains('宿主已接收图片'))
  h.sdk['im.message.receive_v1'](img)
  await h.msg('',{kind:'post',content:{zh_cn:{content:[[{tag:'text',text:'检查合成图片'},{tag:'img',image_key:'test2'}]]}}},contains('宿主已接收图片'))
  await h.msg('',{kind:'post',content:{zh_cn:{content:[[{tag:'img',image_key:'test2'},{tag:'img',image_key:'test3'}]]}}},contains('多图未投递'))
  assert.equal(staged.length,2);assert.equal(delivered.length,2);assert.equal(h.downloads.length,2)
  assert.equal(delivered[0].target,ROOT);assert.equal(delivered[1].caption,'检查合成图片')
})

test('Feishu hover-free small-screen contract keeps declared actions and form controls readable',async t=>{
  const h=await make(t)
  const long='长标题'.repeat(44)+'🔖'
  h.d.snapshot.rows[1].alias=long
  h.d.snapshot.summary.rows[0].display=long
  h.d.snapshot.summary.rows[0].situation='第一段。'+('日语と中国語🧶   Markdown [示例] 不应成为按钮。'.repeat(180))+' 最后一段 QA TAIL'
  const frames=[await h.msg('面板',null,awaitCard),await h.msg('汇总',null,awaitCard)]
  frames.push(await h.click(action(frames[0],'compose',v=>v.kind==='chat'),null,awaitCard))
  for(const frame of frames)for(const msg of frame){
    if(msg.tag!=='interactive')continue
    const schema=msg.json
    assert.ok(schema.header?.title?.content?.length)
    assert.ok(schema.body?.elements||schema.elements)
    for(const a of actions(schema))assert.ok(Array.from(a.label).length<=60,'tap labels avoid unbounded wide titles')
  }
  // Component declaration checks, not a claim of Feishu mobile layout screenshots.
  const form=card(frames[2]);assert.equal(form.schema,'2.0')
  const fields=form.body.elements.find(n=>n.tag==='form').elements
  assert.equal(fields[0].tag,'input');assert.equal(fields[0].required,true)
  assert.equal(fields[1].form_action_type,'submit')
})

test('generated report is a single-column private summary card, with safe navigation, cancellation and explicit fallbacks',async t=>{
  const h=await make(t)
  const id='S-123ab4cd',definition={id,report:{...h.d.snapshot.summary,forced:true},owner:ROOT,to:h.originalBinding(),stillValid:()=>true}
  definition.report.rows[0]={...definition.report.rows[0],status:'needs-you',decisions:'选择流程',acceptance:'待核实',
    situation:'字面文本 [按钮字样] <尖括号> \u202E '+ '国际日本語🔖 𠮷'.repeat(120)+' 尾部标记'}
  assert.equal((await h.gateway.notifySummary(definition)).state,'sent')
  const first=h.sent.slice(-1);first.forEach(validate)
  assert.match(title(first),/后台汇总已完成/)
  assert.equal(card(first).header.template,'green')
  assert.equal(first[0].type,'open_id');assert.equal(first[0].to,OWNER)
  assert.equal(card(first).elements.some(n=>n.tag==='markdown'),false)
  assert.equal(actions(card(first)).some(b=>b.label.includes('按钮字样')),false)
  assert.match(content(first),/尖括号/);assert.doesNotMatch(content(first),/\u202E/)
  const one=action(first,'summaryPage',v=>v.index===1)
  const later=await h.click(one,null,awaitCard)
  assert.match(title(later),/2\//)
  assert.equal(await h.after(()=>h.sdk['im.message.receive_v1'](h.event('续读 '+one.key+' 2')),awaitCard).then(title),title(later))
  const before=h.sent.length
  h.cb(one,{who:'ou_other'});h.cb(one,{chat:FOREIGN});await delay(25)
  assert.equal(h.sent.length,before)
  await h.ledger.mutate(s=>{delete s.watch[FOCUS]})
  assert.match(content(await h.click(one)),/汇总页已过期或范围变化/)
  const reject=await make(t,{rejectCard:true})
  const rejectDef={...definition,to:reject.originalBinding()}
  assert.deepEqual(await reject.gateway.notifySummary(rejectDef),{state:'sent',fallback:true})
  assert.equal(reject.sent.length,2);assert.equal(reject.sent.at(-1).tag,'text');assert.match(content(reject.sent.slice(-1)),/续读 [a-f0-9]{16} 2/)
  const lost=await make(t,{noReceipt:'interactive'})
  assert.equal((await lost.gateway.notifySummary({...definition,to:lost.originalBinding()})).state,'unknown');assert.equal(lost.sent.length,1)
  const denied=await make(t,{rejectCode:230002})
  assert.equal((await denied.gateway.notifySummary({...definition,to:denied.originalBinding()})).state,'unknown');assert.equal(denied.sent.length,1)
  assert.equal((await denied.gateway.notifySummary({...definition,to:denied.originalBinding(),stillValid:()=>false})).state,'scope')
  assert.equal(denied.sent.length,1)
})

test('long answer rows: each full literal label and its distinctive tail live inside its own callback, exact second option reaches the child',async t=>{
  const h=await make(t)
  const common='一项需要在窄屏完整阅读、绝不能仅凭开头选择的测试方案。'.repeat(3)
  const labels=[common+'甲🌙',common+'乙🧭','https://example.invalid/'+'route'.repeat(15)+'?v=QA']
  h.d.snapshot.inbox[0].questions[0].options=labels.map((label,i)=>({label,description:'说明 '+i}))
  const packet=await h.msg('待答',null,awaitCard)
  const receiver=packet.find(p=>p.tag==='interactive')
  assert.equal(receiver.type,'open_id');assert.equal(receiver.to,OWNER)
  const rows=receiver.json.elements.filter(e=>e.tag==='interactive_container')
  assert.equal(rows.length,3)
  for(const [i,row] of rows.entries()){
    assert.equal(row.width,'fill');assert.equal(row.height,'auto');assert.equal(row.has_border,true)
    assert.equal(row.elements.length,1)
    const text=row.elements[0].text
    assert.equal(text.tag,'plain_text');assert.equal(text.lines,undefined)
    assert.equal(text.content.replaceAll('\u200b',''),(i+1)+'. '+labels[i]+'\n说明 '+i)
    const behavior=row.behaviors[0]
    assert.equal(behavior.type,'callback');assert.deepEqual(behavior.value,{a:'ans',s:FOCUS,c:'qa-q',q:'q-first',v:[labels[i]]})
  }
  const select=rows[1].behaviors[0].value
  h.cb(select,{who:'ou_unrelated'});h.cb(select,{chat:FOREIGN});await delay(15)
  assert.ok(!h.calls.some(call=>call.op==='answer'))
  await h.click(select,null,contains('已提交'))
  assert.deepEqual(h.calls.filter(c=>c.op==='answer').map(c=>c.body),[{sessionId:FOCUS,callId:'qa-q',answers:[{id:'q-first',selected:[labels[1]]}]}])
})

test('question choices fit per wire page without replaying other pages; short choices keep original native buttons',async t=>{
  const h=await make(t)
  const q=h.d.snapshot.inbox[0].questions[0]
  q.options=[{label:'甲'},{label:'乙'}]
  const short=card(await h.msg('待答',null,awaitCard))
  assert.equal(short.elements.some(e=>e.tag==='interactive_container'),false)
  assert.deepEqual(actions(short).filter(a=>a.value?.a==='ans').map(a=>a.label),['答 甲','答 乙'])
  q.options=Array.from({length:23},(_,i)=>({label:'跨页选项'+('雪'.repeat(100))+i}))
  let page=await h.msg('待答',null,awaitCard)
  const seen=[]
  for(let i=0;i<12;i++){
    const rows=card(page).elements.filter(e=>e.tag==='interactive_container')
    seen.push(...rows.map(r=>r.behaviors[0].value.v[0]))
    const next=actions(card(page)).find(a=>a.value?.a==='page'&&a.value.page===i+1)
    if(!next)break
    page=await h.click(next.value,null,awaitCard)
  }
  assert.deepEqual(seen,q.options.map(o=>o.label))
})
// Delivery is not visual acceptance. These assertions only cover the payload contract.
const qaCompletionCopy='任务完成总结 · 合成视觉回归\n模型：测试配置\n### 完成内容\n- 已写入 **验收重点**\n- 换行、列表和 `QA-STYLE`\n\n'+('长段落保持可见。'.repeat(75))
test('completion report sends an expanded interactive card; model status still sends text',async t=>{
  const h=await make(t)
  const result=await h.gateway.notifyCompletionReport(qaCompletionCopy,h.originalBinding())
  assert.deepEqual(result,{state:'sent',fallback:false})
  assert.equal(h.sent.length,1)
  const p=h.sent[0]
  assert.equal(p.tag,'interactive'); assert.equal(p.to,OWNER)
  assert.equal(p.json.header.title.content,'任务完成总结 · 合成视觉回归')
  const mk=p.json.elements.filter(e=>e.tag==='markdown')
  assert.ok(mk.some(e=>e.content.includes('模型：测试配置')))
  assert.ok(mk.some(e=>e.content.includes('- 已写入 **验收重点**')&&e.content.includes('- 换行、列表')))
  assert.ok(mk.some(e=>e.content.includes('**完成内容**')&&e.content.includes('「QA-STYLE」')))
  assert.doesNotMatch(mk.map(e=>e.content).join('\n'),/###|`QA-STYLE`/)
  assert.ok(!p.json.elements.some(e=>e.tag==='collapsible_panel'))
  await h.gateway.notifyModel('独立探活完成',h.originalBinding())
  assert.equal(h.sent.at(-1).tag,'text')
})
test('completion report only falls back on explicit card-format rejection; never on unknown',async t=>{
  const rejected=await make(t,{rejectCard:true})
  assert.deepEqual(await rejected.gateway.notifyCompletionReport(qaCompletionCopy,rejected.originalBinding()),{state:'sent',fallback:true})
  assert.deepEqual(rejected.sent.map(x=>x.tag),['interactive','text'])
  assert.match(rejected.sent.at(-1).json.text,/验收重点/)
  assert.doesNotMatch(rejected.sent.at(-1).json.text,/\*\*|###|`QA-STYLE`/)
  const unknown=await make(t,{noReceipt:'interactive'})
  assert.equal((await unknown.gateway.notifyCompletionReport(qaCompletionCopy,unknown.originalBinding())).state,'unknown')
  assert.deepEqual(unknown.sent.map(x=>x.tag),['interactive'])
  assert.equal((await unknown.gateway.notifyCompletionReport(qaCompletionCopy,{...unknown.originalBinding(),chatId:'other-dm'})).state,'scope')
  assert.equal(unknown.sent.length,1)
})

test('/tasks: native cards wrap per record; continuation stays bound; bold/table never leak as syntax',async t=>{
 const result='**检查完毕**\n| 项目 | 结果 |\n| --- | --- |\n| 合成检查 | 正常 |\n'+'字🙂'.repeat(200)
 const items=Array.from({length:5},(_,i)=>({id:'T-'+i,statusText:'助手已回传',goal:'合成 '+i,label:'A',result}))
 let steward=ROOT
 const opts={gateway:{getStewardId:()=>steward},intercept:op=>op==='ask'?ok({statusReply:true,taskHistory:items,message:'旧版合成正文'}):null}
 const h=await make(t,opts)
 const page=(await h.msg('/tasks'))[0];assert.equal(page.tag,'interactive');assert.match(page.json.header.title.content,/1–3 项／共 5 项/)
 const body=plain(page);assert.doesNotMatch(body,/\*\*|\| ---|旧版合成正文/);assert.match(body,/合成检查/);assert.match(body,/…/)
 assert.equal(page.json.elements.filter(e=>e.tag==='hr').length,2)
 const next=actions(page.json).find(a=>a.value?.page===1);assert.ok(next)
 const second=(await h.click(next.value))[0];assert.match(second.json.header.title.content,/4–5 项/)
 steward='other';assert.match(plain((await h.click(next.value))[0]),/已过期/)
})
test('/tasks and independent receipt: explicit card rejection permits clean fallback; ambiguous send never repeats content',async t=>{
 const receipt={id:'T-1',label:'A',status:'returned',statusText:'助手已回传',result:'**数据**\n第二行'}
 const h=await make(t,{rejectCard:true,intercept:op=>op==='ask'?ok({statusReply:true,taskHistory:[receipt]}):null})
 const rows=await h.msg('/tasks',{},r=>r.length===2)
 assert.equal(rows[0].tag,'interactive');assert.equal(rows[1].tag,'text');assert.match(rows[1].json.text,/数据\n第二行/);assert.doesNotMatch(rows[1].json.text,/\*\*/)
 assert.deepEqual(await h.gateway.notifyOrchestration('旧文本',h.originalBinding(),receipt),{state:'sent'})
 assert.deepEqual(h.sent.slice(-2).map(x=>x.tag),['interactive','text'])
 assert.doesNotMatch(h.sent.at(-1).json.text,/旧文本|\*\*/);assert.match(h.sent.at(-1).json.text,/系统任务回执 · 助手已回传/)
 const k=await make(t,{noReceipt:'interactive'});assert.deepEqual(await k.gateway.notifyOrchestration('旧文本',k.originalBinding(),receipt),{state:'unknown'})
 assert.equal(k.sent.length,1);assert.equal(k.sent[0].tag,'interactive')
 const b=k.originalBinding();b.boundAt='stale';assert.deepEqual(await k.gateway.notifyOrchestration('旧文本',b,receipt),{state:'scope'});assert.equal(k.sent.length,1)
})

test('long-row delivery downgrades only on explicit schema rejection; unknown outcome is never immediately sent twice',async t=>{
  for(const [name,mode,canFallback] of [
    ['card refused',{rejectCard:true},true],
    ['no delivery receipt',{noReceipt:'interactive'},false],
    ['permission denied',{rejectCode:99991672},false],
  ]) await t.test(name,async t=>{
    const h=await make(t,mode), start=h.sent.length
    const op=h.gateway.pushQuestion(h.d.snapshot.inbox[0])
    if(canFallback)await op
    else await assert.rejects(op)
    const actual=h.sent.slice(start)
    assert.deepEqual(actual.map(p=>[p.to,p.type,p.tag]),canFallback?
      [[OWNER,'open_id','interactive'],[OWNER,'open_id','text']]:[[OWNER,'open_id','interactive']])
    if(canFallback){
      assert.match(actual[1].json.text,/无法显示完整的可点选项/)
      assert.ok(actual[1].json.text.includes(longOption))
      assert.ok(actual[1].json.text.includes('答 '+FOCUS+' qa-q'))
    }
  })
})
