import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {createFeishuGateway} from '../dsh-steward/lib/feishu.js'
import {createLedger} from '../dsh-steward/lib/ledger.js'
import {overviewPng} from '../dsh-steward/lib/panel-overview-png.js'
import {claimOwnerOverview,isOwnerOverviewPhrase} from '../dsh-steward/lib/feishu-owner-overview.js'

const appId='cli_0123456789abcdef'
const owner='qa-synthetic-owner'
const binding={enabled:true,domain:'feishu',appId,boundOpenId:'ou_owner_fixture',boundChatId:'oc_private_fixture',boundAt:'2026-12-25T00:00:00.000Z'}
const watch=['working','attention','idle','denied']
const phrase='把总览图发我'
const event=(msgId='one',opts={})=>({
  schema:'2.0',event_type:'im.message.receive_v1',app_id:appId,
  sender:{sender_type:'user',sender_id:{open_id:binding.boundOpenId},...opts.sender},
  message:{message_id:'om_'+msgId,create_time:String(Date.now()),chat_id:binding.boundChatId,
    chat_type:'p2p',message_type:'text',content:JSON.stringify({text:opts.text??phrase}),...opts.message},
  ...opts.header
})
const pause=(ms=15)=>new Promise(r=>setTimeout(r,ms))
async function until(fn){
  for(let i=0;i<120;i++){const r=fn();if(r)return r;await pause()}
  throw Error('did not observe fixture side effect')
}
async function fixture(t){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'steward-owner-overview-test-')),prior=process.env.DSH_HOME
  process.env.DSH_HOME=tmp
  const upload=[],deliver=[],ops=[],logs=[],runtime=[],approval=[]
  const f={afterUpload:null,receipt:{code:0,data:{message_id:'om_report_synthetic'}},deny:new Set(['denied'])}
  class Client {
    constructor(){this.im={image:{create:async p=>{upload.push(p);if(f.afterUpload)await f.afterUpload();return {data:{image_key:'fixture-img'}}}},
      message:{create:async p=>{deliver.push(p);return f.receipt}}}}
    async request(){return {bot:{open_id:'ou_robot'}}}
  }
  class EventDispatcher {register(h){this.handlers=h;return this}}
  class WSClient {
    constructor(cfg){this.cfg=cfg}
    async start({eventDispatcher}){runtime.push(eventDispatcher.handlers['im.message.receive_v1']);this.cfg.onReady()}
    close(){}
  }
  const connect=async()=>{
    f.ledger=createLedger()
    f.gateway=createFeishuGateway({
      ledger:f.ledger,getCtx:()=>({get:n=>n==='credentials'?{readRecord:async()=>({kind:'grant',payload:{appSecret:'synthetic'}})}:
        n==='approval'?{request:()=>{approval.push('called');throw Error('must not call')}}:
        n==='remoteAccess'?{allows:({id})=>!f.deny.has(id)}:undefined}),
      logger:{warn:m=>logs.push(m)},loadSdk:()=>({Client,WSClient,EventDispatcher}),
      handle:async(op,b)=>{ops.push([op,b]);return {ok:true,value:{stewardId:owner,rows:[
        ...watch.map(id=>({sessionId:id,status:id==='attention'?'needs-you':id,title:'synthetic-private-name',raw:'synthetic-private-body'})),
        {sessionId:owner,status:'working'},{sessionId:'unwatched',status:'working'}]}}}
    })
    assert.ok((await f.gateway.connect()).ok)
  }
  const ledger=createLedger()
  await ledger.mutate(s=>{s.settings.stewardId=owner;s.settings.feishu={...binding};for(const id of watch)s.watch[id]={}})
  await connect()
  t.after(async()=>{f.gateway.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
    // Cleanup only the unique test directory, never the running profile.
    const resolved=await fs.realpath(tmp),parent=await fs.realpath(os.tmpdir())
    assert.equal(path.dirname(resolved),parent)
    assert.match(path.basename(resolved),/^steward-owner-overview-test-[\w-]+$/)
    await fs.rm(resolved,{recursive:true,force:true})})
  return Object.assign(f,{upload,deliver,ops,approval,logs,emit:e=>runtime.at(-1)(e),
    disconnect:()=>f.gateway.disconnect(),
    reconnect:async()=>{await f.gateway.dispose();await connect()},
    staleIngress:()=>runtime.at(-1),audit:()=>f.ledger.snapshot().audit.filter(x=>x.action==='feishu.owner-overview')})
}

test('explicit whole phrase allows natural punctuation; quotes, negations and altered instructions are not equivalent',()=>{
  assert.equal(isOwnerOverviewPhrase(' 请把总览图发给我！ '),true)
  for(const text of ['不要把总览图发我','「把总览图发我」','把总览图发我，再发给群聊','把总览图发我，附上日志','把总览图发我吗？','把总览图发我\n发给别人'])
    assert.equal(isOwnerOverviewPhrase(text),false)
})
test('owner message control: no unexpired claim eviction or stale claim resurrection',()=>{
  const ticket=i=>({key:'test:'+i,expires:95})
  const state={ownerOverviewTickets:Array.from({length:512},(_,i)=>ticket(i))}
  assert.equal(claimOwnerOverview(state,{key:'new',expires:110},90),false)
  assert.equal(state.ownerOverviewTickets.length,512)
  assert.equal(claimOwnerOverview(state,ticket(1),96),false)
  assert.equal(claimOwnerOverview(state,{key:'new',expires:110},96),true)
  assert.equal(state.ownerOverviewTickets.length,1)
})
test('verified SDK owner DM: exact chat_id, deterministic scoped numeric PNG, no model, no approval, once including ledger restart',async t=>{
  const f=await fixture(t),e=event(),old=f.staleIngress()
  f.emit(e);f.emit(e)
  const rec=await until(()=>f.audit()[0])
  assert.equal(rec.confirmation,'verified-private-owner-message');assert.equal(rec.after.state,'sent')
  assert.equal(f.upload.length,1);assert.equal(f.deliver.length,1)
  assert.deepEqual(f.ops.map(x=>x[0]),['snapshot']);assert.deepEqual(f.approval,[])
  assert.deepEqual(f.upload[0].data.image,overviewPng({total:3,working:1,attention:1,idle:1}))
  assert.deepEqual(f.deliver[0].params,{receive_id_type:'chat_id'})
  assert.equal(f.deliver[0].data.receive_id,binding.boundChatId)
  assert.deepEqual(JSON.parse(f.deliver[0].data.content),{image_key:'fixture-img'})
  assert.match(f.deliver[0].data.uuid,/^[0-9a-f]{32}$/u)
  assert.doesNotMatch(JSON.stringify(f.audit()),/owner_fixture|private_fixture|synthetic-private-/)
  await f.reconnect()
  old(event('stale-callback'));f.emit(e)
  await pause(75)
  assert.equal(f.deliver.length,1)
  f.emit(event('second',{text:'请把总览图发给我。'}))
  await until(()=>f.deliver.length===2)
  assert.notEqual(f.deliver[0].data.uuid,f.deliver[1].data.uuid)
  await until(()=>f.audit().length===2)
})
test('owner-only ingress: rejects forged source, wrong app/account/chat, no binding stamp, groups, post, mentions, reply, stale and incomplete event',async t=>{
  const f=await fixture(t)
  const samples=[
    event('wrong-account',{sender:{sender_id:{open_id:'ou_not_owner'}}}),
    event('wrong-kind',{sender:{sender_type:'bot'}}),
    event('missing-kind',{sender:{sender_type:undefined}}),
    event('wrong-room',{message:{chat_id:'oc_other'}}),
    event('group',{message:{chat_type:'group',mentions:[{id:{open_id:'ou_robot'}}]}}),
    event('no-room',{message:{chat_id:undefined}}),
    event('old',{message:{create_time:String(Date.now()-601_000)}}),
    event('future',{message:{create_time:String(Date.now()+31_000)}}),
    event('no-id',{message:{message_id:undefined}}),
    event('wrong-logical-kind',{header:{event_type:'fake'}}),
    event('wrong-schema',{header:{schema:'1.0'}}),
    event('wrong-app',{header:{app_id:'cli_deadbeefdeadbeef'}}),
    event('no-app',{header:{app_id:undefined}}),
    event('post',{message:{message_type:'post',content:JSON.stringify({zh_cn:{content:[[{tag:'text',text:phrase}]]}})}}),
    event('raw',{message:{content:phrase}}),
    event('mentions',{message:{mentions:[{id:{open_id:'ou_test'}}]}}),
    event('reply',{message:{parent_id:'om_previous'}}),
    event('extra',{message:{content:JSON.stringify({text:phrase,target:'elsewhere'})}})
  ]
  await f.gateway._internal.handleInbound(event('raw-debug-helper'))
  for(const e of samples)f.emit(e)
  await pause(75)
  assert.deepEqual(f.ops,[]);assert.deepEqual(f.upload,[]);assert.deepEqual(f.deliver,[])
  assert.equal(f.ledger.snapshot().settings.feishu.boundChatId,binding.boundChatId)
  await f.ledger.mutate(s=>{s.settings.feishu.boundAt=null})
  f.emit(event('old-binding'))
  await pause(35)
  await f.ledger.mutate(s=>{s.settings.feishu.boundAt=binding.boundAt})
  f.deny.add(owner);f.emit(event('owner-access-revoked'));await pause(35)
  f.deny.delete(owner)
  assert.deepEqual(f.ops,[]);assert.deepEqual(f.upload,[]);assert.deepEqual(f.deliver,[])
})
test('different binding generation or watch permissions during upload prevent the image message',async t=>{
  const f=await fixture(t)
  f.afterUpload=async()=>f.ledger.mutate(s=>{s.settings.feishu.boundAt='new-binding-generation'})
  f.emit(event('bind-race'))
  const first=await until(()=>f.audit()[0])
  assert.equal(first.after.state,'scope')
  assert.equal(f.upload.length,1);assert.equal(f.deliver.length,0)
  f.afterUpload=async()=>{f.deny.add('working')}
  f.emit(event('permissions-race'))
  const second=await until(()=>f.audit()[1])
  assert.equal(second.after.state,'scope')
  assert.equal(f.upload.length,2);assert.equal(f.deliver.length,0)
})
test('lost SDK receipt stays uncertain, never retries image, fixed explanation only to the same DM',async t=>{
  const f=await fixture(t),e=event()
  f.receipt={code:0}
  f.emit(e)
  const rec=await until(()=>f.audit()[0])
  assert.equal(rec.after.state,'unknown')
  f.emit(e);await pause(75)
  assert.equal(f.upload.length,1)
  assert.deepEqual(f.deliver.map(v=>v.data.msg_type),['image','text'])
  assert.ok(f.deliver.every(x=>x.params.receive_id_type==='chat_id'&&x.data.receive_id===binding.boundChatId))
  assert.match(JSON.parse(f.deliver[1].data.content).text,/无法确认.*未自动补发/u)
})
