import test from 'node:test'
import assert from 'node:assert/strict'
import {createFeishuGateway} from '../dsh-steward/lib/feishu.js'
import {buildFeishuSummaryReport,feishuSummaryCard,feishuSummaryPlain} from '../dsh-steward/lib/feishu-summary.js'
import {createOps} from '../dsh-steward/lib/route.js'
import {summarySettled,summaryState} from '../dsh-steward/lib/summary-work.js'
import {createConfirmsStub,createCtxStub,createLedgerStub} from './helpers.mjs'

const appId='cli_acbd1234abcd1234', openId='ou_case_owner', chatId='oc_rich_card'
const owner='s-root', watchId='s-one', job='S-12345678-abcd'
const binding={appId,openId,chatId,boundAt:12}
const rows=(n=8)=>Array.from({length:n},(_,i)=>({sessionId:i===0?watchId:'test-'+i,display:'项目'+(i+1),
  status:i%2?'idle':'working',updatedAt:Date.parse('2026-12-19T03:00:00Z'),situation:'进展-'+(i+1),
  decisions:i%2?'无':'选择方案A'+(i+1),acceptance:i===2?'验收版本三':'无'}))
const modelResult=()=>({rows:rows(),generatedAt:'2026-12-19T03:00:00Z',generatedBy:'manual'})
const cardContent=card=>card.elements.flatMap(el=>el.tag==='div'?[el.text.content]:[]).join('\n')
const navActions=card=>card.elements.flatMap(el=>el.tag==='action'?el.actions:[]).filter(a=>a.value.a==='summaryPage')
const waitFor=async predicate=>{for(let i=0;i<100;i++){if(predicate())return;await new Promise(r=>setTimeout(r,5))}assert.ok(predicate(),'callback result not received')}
async function fixture({im,model,source}={}){
 const output=[],prompts=[],observed=[],calls=[]
 let handlers={},ops,gateway
 class Client{
  constructor(){this.im={message:{create:async payload=>{
   const data={...payload.data,receiveType:payload.params.receive_id_type}
   output.push(data)
   if(im)return im(data,ledger)
   return {code:0,data:{message_id:'message-'+output.length}}
  }}}}
  async request(){return {bot:{open_id:'ou_bot',app_name:'isolated'}}}
 }
 class WSClient{
  constructor(params){this.params=params;this.state='idle'}
  async start(){this.state='connected';this.params.onReady?.()}
  getConnectionStatus(){return this.state}
  close(){this.state='closed'}
 }
 class EventDispatcher{register(x){handlers={...handlers,...x};return this}}
 const ledger=createLedgerStub({settings:{stewardId:owner,feishu:{appId,enabled:true,boundOpenId:openId,boundChatId:chatId,boundAt:12},
  generation:{summary:{selection:{provider:'mock',model:'fake'}}}},watch:Object.fromEntries(rows().map(r=>[r.sessionId,{sessionId:r.sessionId,alias:r.display}]))})
 const ctx=createCtxStub({
   credentials:{readRecord:async()=>({kind:'grant',payload:{appSecret:'fixture-no-real-secret'}})},
   sessionController:{list:async()=>({items:[]}),state:async()=>null,projections:async()=>({values:{}}),
    prompt:async req=>{prompts.push(req);return {accepted:true}}},
   sessionQuery:{observeSession:async id=>{observed.push(id);return {events:[],dispose(){}}}},
   llm:{stream:model||(()=>{throw Error('unexpected provider call')})}
 })
 if(source)ledger.state.digest.summary=source
 gateway=createFeishuGateway({getCtx:()=>ctx,ledger,getStewardId:()=>owner,loadSdk:()=>({Client,WSClient,EventDispatcher}),
  handle:async(op,body,trusted)=>{calls.push({op,body,trusted});return ops.handle(op,body,trusted)}})
 ops=createOps({getCtx:()=>ctx,ledger,confirms:createConfirmsStub(),getStewardId:()=>owner,feishu:gateway})
 await gateway.connect()
 let serial=0
 const inbound=async(text,{user=openId,chat=chatId,type='p2p'}={})=>handlers['im.message.receive_v1']({
  sender:{sender_type:'user',sender_id:{open_id:user}},message:{message_id:'m'+(++serial),chat_id:chat,chat_type:type,
   message_type:'text',content:JSON.stringify({text}),mentions:[{id:{open_id:'ou_bot'}}]}})
 const click=async(value,{user=openId,chat=chatId}={})=>handlers['card.action.trigger']({
  operator:{open_id:user},action:{value},context:{open_chat_id:chat}})
 return {gateway,ledger,output,prompts,observed,ops,calls,inbound,click,dispose:()=>gateway.dispose()}
}
test('single-column summary has scan counts, per-row fields, strict text nodes and no native table',()=>{
 const result=modelResult()
 result.rows[0].situation='**不能改变布局** <at id=all></at> [链接](https://example.org) token=ignore-me 中文'
 result.rows.push({sessionId:owner,display:'管家内容',situation:'不应出现的总管家内容'})
 const report=buildFeishuSummaryReport(result,{id:job,owner})
 const card=feishuSummaryCard(report,0,'ab1234567890abcd'), text=cardContent(card)
 assert.equal(card.header.title.content,'后台汇总已完成 · 1/3')
 assert.equal(card.header.template,'green')
 assert.match(text,/8 个会话 · 待拍板 4 · 待验收 1/)
 assert.match(text,/手动汇总.*S-12345678-abcd/)
 for(const component of card.elements) {
  assert.ok(['div','hr','action'].includes(component.tag))
  if(component.tag==='div')assert.equal(component.text.tag,'plain_text')
 }
 assert.match(text,/项目1/)
 assert.match(text,/进展：/)
 assert.match(text,/待拍板：选择方案A1/)
 assert.match(text,/待验收：验收版本三/)
 assert.equal(JSON.stringify(card).includes('url":'),false)
 assert.doesNotMatch(JSON.stringify(card),/https:\/\/example.org|ignore-me|不应出现的总管家内容|<at/)
 assert.equal(navActions(card)[0].text.content,'下一页')
 })
test('long CJK/emoji and multi-line model fields remain available on all pages, sized for Feishu',()=>{
 const result=modelResult()
 let unique=''
 for(let i=0;i<27;i++)unique+='段'+i+'🙂全宽内容'.repeat(43)+'尾'+i+'。'
 result.rows[0].situation=unique
 const report=buildFeishuSummaryReport(result,{id:job,owner})
 const cards=report.pages.map((_,i)=>feishuSummaryCard(report,i,'ab1234567890abcd'))
 assert.ok(cards.length>3)
 for(const card of cards)assert.ok(Buffer.byteLength(JSON.stringify({receive_id:openId,msg_type:'interactive',content:JSON.stringify(card)}))<24000)
 const recovered=report.pages.flat().flatMap(e=>e.lines).filter(l=>/^进展(?:（续）)?：/.test(l)).slice(0,-7)
  .map(l=>l.replace(/^进展(?:（续）)?：/,'')).join('')
 assert.equal(recovered,unique)
 assert.doesNotMatch(JSON.stringify(cards),/\\ud[89ab][\da-f]{2}(?!\\ud[c-f][\da-f]{2})/i)
 for(let i=1;i<=8;i++)assert.ok(cards.some(card=>cardContent(card).includes('项目'+i)))
 assert.match(feishuSummaryPlain(report,0,'ab1234567890abcd'),/续读 ab1234567890abcd 2/)
 })
test('real gateway routes queued DM request and next dialogue independently, then publishes structured result',async()=>{
 let release,arrived
 const hold=new Promise(r=>release=r),started=new Promise(r=>arrived=r)
 let generated=0
 const f=await fixture({model:async function* (opts){
  generated++;arrived();await hold
  const want=opts.messages[0].content[0].text.split('\n').filter(x=>x.startsWith('sessionId: ')).map(x=>x.slice(11))
  yield {type:'text-delta',text:JSON.stringify({rows:want.map(id=>({sessionId:id,situation:'核验进展',decisions:'无'}))})}
  yield {type:'finish',reason:'stop'}
 }})
 try{
  await f.inbound('生成汇总');await started
  assert.match(JSON.parse(f.output[0].content).text,/已登记.*可以继续对话/)
  assert.equal(f.output.some(m=>m.msg_type==='interactive'),false)
  await f.inbound('汇总还没出来，可以继续说吗？')
  assert.equal(f.prompts.length,1)
  assert.equal(f.prompts[0].sessionId,owner)
  release()
  await summarySettled(f.ledger)
  const first=f.output.find(m=>m.msg_type==='interactive')
  assert.ok(first)
  assert.equal(first.receiveType,'open_id')
  assert.equal(first.receive_id,openId)
  assert.match(first.uuid,/^[a-f0-9-]{36}$/)
  assert.match(cardContent(JSON.parse(first.content)),/核验进展/)
  assert.equal(generated,2,'eight sessions require two sequential batches')
  assert.ok(f.observed.includes(watchId))
  assert.equal(summaryState(f.ledger,owner).delivery,'sent')
 }finally{release();f.dispose()}
 })
test('confirmed API invalid-card rejection only: intact plain page plus private manual continuation',async()=>{
 const f=await fixture({im:async m=>m.msg_type==='interactive'?{code:230099,msg:'invalid-card'}:{code:0,data:{message_id:'text'}}})
 try{
  const result=await f.gateway.notifySummary({id:job,report:modelResult(),owner,to:binding})
  assert.deepEqual(result,{state:'sent',fallback:true})
  assert.deepEqual(f.output.map(m=>m.msg_type),['interactive','text'])
  const t=JSON.parse(f.output[1].content).text
  assert.match(t,/进展：进展-1/)
  assert.doesNotMatch(t,/\|/)
  const next=t.match(/续读 [0-9a-f]{16} 2/)[0]
  await f.inbound(next)
  await waitFor(()=>f.output.length>=4)
  assert.deepEqual(f.output.map(m=>m.msg_type),['interactive','text','interactive','text'])
  assert.match(JSON.parse(f.output.at(-1).content).text,/进展：进展-4/)
  assert.notEqual(f.output[0].uuid,f.output[1].uuid)
 }finally{f.dispose()}
 })
test('uncertain send, rejected permissions/DLP, and missing receipt never trigger second payload',async()=>{
 for(const mode of ['timeout','missing','dlp','no-access']){
  const f=await fixture({im:async()=>{if(mode==='timeout')throw Error('network timeout');return mode==='missing'?{code:0}:mode==='dlp'?{code:230028}:{code:230027}}})
  try{
   const result=await f.gateway.notifySummary({id:job,report:modelResult(),owner,to:binding})
   assert.equal(result.state,'unknown',mode)
   assert.equal(f.output.length,1,mode)
  }finally{f.dispose()}
 }
 })
test('recipient changes after definite format rejection stop fallback',async()=>{
 const f=await fixture({im:async(m,ledger)=>{ledger.state.settings.feishu.boundAt=13;return {code:230099}}})
 try{
  assert.deepEqual(await f.gateway.notifySummary({id:job,report:modelResult(),owner,to:binding}),{state:'scope'})
  assert.equal(f.output.length,1)
 }finally{f.dispose()}
 })
test('interactive continuation withheld from strangers and groups and cannot retrieve after same owner rebind or watch removal',async()=>{
 const f=await fixture()
 try{
  await f.gateway.notifySummary({id:job,report:modelResult(),owner,to:binding})
  const next=navActions(JSON.parse(f.output[0].content))[0].value
  for(const context of [{user:'ou_stranger'},{chat:'oc_group'}])await f.click(next,context)
  await new Promise(r=>setTimeout(r,30))
  assert.equal(f.output.length,1)
  await f.click(next);await waitFor(()=>f.output.length===2)
  assert.match(cardContent(JSON.parse(f.output[1].content)),/进展-4/)
  delete f.ledger.state.watch[watchId]
  await f.click(next);await waitFor(()=>f.output.length===3)
  assert.equal(f.output[2].msg_type,'text')
  assert.match(JSON.parse(f.output[2].content).text,/范围变化/)
  f.ledger.state.settings.feishu.boundAt=13
  await f.click(next);await waitFor(()=>f.output.length===4)
  assert.equal(f.output[3].msg_type,'text')
  assert.match(JSON.parse(f.output[3].content).text,/已过期/)
  assert.equal(f.output.filter(m=>m.msg_type==='interactive').length,2)
 }finally{f.dispose()}
 })
test('stored summary opens same private mobile renderer; group sees no old report details',async()=>{
 const f=await fixture({source:modelResult()})
 try{
  await f.inbound('汇总',{type:'group',chat:'oc_group'})
  await waitFor(()=>f.output.length>=1)
  assert.match(JSON.parse(f.output[0].content).text,/私聊/)
  assert.equal(f.calls.length,0)
  await f.inbound('汇总')
  await waitFor(()=>f.output.length>=2)
  const message=f.output[1],card=JSON.parse(message.content)
  assert.equal(message.receiveType,'open_id')
  assert.match(card.header.title.content,/常用会话汇总/)
  assert.match(cardContent(card),/进展-1/)
 }finally{f.dispose()}
 })

