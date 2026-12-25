import test from 'node:test'
import assert from 'node:assert/strict'
import {inflateSync} from 'node:zlib'
import {createPanelFeishuActions} from '../dsh-steward/lib/panel-feishu-actions.js'
import {overviewPng} from '../dsh-steward/lib/panel-overview-png.js'
import {createFeishuGateway} from '../dsh-steward/lib/feishu.js'
import {createLedgerStub} from './helpers.mjs'

// Entirely synthetic SDK: no fetch, no real App Secret or recipients.
async function setup(t,opts={}){
 const agent={id:'qa',session:{id:'qa'}}, act=[],imgs=[],sent=[],ws=[],records=new Map(),log=[],ledger=createLedgerStub({settings:{stewardId:'qa'},watch:{child:{sessionId:'child'}}})
 const creds={readRecord:async k=>records.get(k),modifyRecord:async(k,f)=>{records.set(k,await f(records.get(k)));return records.get(k)},deleteRecord:async k=>records.delete(k)}
 let initialized=false
 const ctx={get:n=>n==='agents'?{get:id=>id==='qa'?agent:null}:n==='credentials'?creds:n==='approval'&&!opts.noApproval?{config:{policy:opts.defaultPolicy},overrideOf:session=>{assert.equal(session,agent.session);return opts.override},request:async req=>{act.push(req.reason);return opts.onApproval?opts.onApproval(ledger):'allowed-once'}}:undefined}
 const makeState=()=>ledger.state.settings.feishu
 class Client {constructor(){this.im={image:{create:async p=>{imgs.push(p);if(opts.onImage)await opts.onImage(ledger);return {code:0,data:{image_key:'img_qa'}}}},message:{create:async p=>{sent.push(p);return opts.receipt?opts.receipt():{code:0,data:{message_id:'om_qa'}}}}}}async request(){if(initialized&&opts.onBotInfo)await opts.onBotInfo(ledger);return {bot:{open_id:'ou_bot',app_name:'QA'}}}}
 class WS {constructor(p){this.p=p}async start(){ws.push(1);if(!opts.connecting)this.p.onReady()}close(){}}
 class E {register(){return this}}
 const gateway=createFeishuGateway({getCtx:()=>ctx,ledger,loadSdk:()=>({Client,WSClient:WS,EventDispatcher:E}),handle:async op=>{
   log.push(op);if(op!=='snapshot')throw Error('unexpected op')
   return {ok:true,value:{stewardId:'qa',rows:[{sessionId:'child',title:'PRIVATE-MARKER',status:'working'},{sessionId:'foreign',title:'PRIVATE',status:'idle'},{sessionId:'qa',status:'idle'}]}}
 }})
 t.after(()=>gateway.dispose())
 await gateway.configure({appId:'cli_0123456789abcdef',appSecret:'synthetic'});await gateway.disconnect();ws.length=0;initialized=true
 Object.assign(makeState(),{enabled:!opts.stopped,boundOpenId:'ou_test',boundChatId:'oc_test',boundAt:'2020-06-21',domain:'feishu'})
 const deps={getStewardId:()=>ledger.state.settings.stewardId,getCtx:()=>ctx,feishu:gateway,ledger}
 let defs=createPanelFeishuActions(deps)
 const call=(n,args={},callId='local',who={agent})=>defs.find(s=>s.name==='steward_feishu_'+n).execute(args,{...who,callId})
 const restart=()=>{defs=createPanelFeishuActions(deps)}
 return {deps,ledger,act,imgs,sent,ws,log,call,agent,gateway,restart}
}

test('PNG consists solely of fixed graphics and counts; 640×320 RGB, no auxiliary metadata',()=>{
 const p=overviewPng({total:7,working:4,attention:1,idle:2}),chunks=[];let pos=8;let raw
 assert.equal(p.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
 while(pos<p.length){const n=p.readUInt32BE(pos),name=p.toString('ascii',pos+4,pos+8);chunks.push(name);if(name==='IDAT')raw=inflateSync(p.subarray(pos+8,pos+8+n));pos+=12+n}
 assert.deepEqual(chunks,['IHDR','IDAT','IEND']);assert.deepEqual([p.readUInt32BE(16),p.readUInt32BE(20),raw.length],[640,320,320*(640*3+1)])
 assert.throws(()=>overviewPng({total:'http://example.test',working:0,attention:0,idle:0}))
})
test('preview and owner dismissal never upload/send/connect; foreign, nested or model-defined destination denied',async t=>{
 const f=await setup(t,{onApproval:()=> 'rejected'})
 for(const kind of ['overview','connect']){
 assert.equal((await f.call(kind,{preview:true})).state,'preview')
 assert.equal((await f.call(kind,{recipient:'ou_other'})).state,'invalid')
 assert.equal((await f.call(kind,{},'forged',{agent:{id:'qa'}})).state,'denied')
 assert.equal((await f.call(kind,{},'nested',{agent:f.agent,parent:{id:'child'}})).state,'denied')
 assert.equal((await f.call(kind)).state,'approval-denied')}
 assert.equal(f.act.length,2);assert.deepEqual([f.imgs.length,f.sent.length,f.ws.length],[0,0,0])
})
test('owner approval sends one memory-only PNG only to prebound owner; sender IDs, titles and paths are not echoed',async t=>{
 const f=await setup(t);assert.equal((await f.call('overview')).state,'sent')
 assert.equal((await f.call('overview')).state,'sent');f.restart();assert.equal((await f.call('overview')).state,'sent')
 assert.deepEqual([f.imgs.length,f.sent.length,f.act.length],[1,1,1])
 assert.equal(f.sent[0].params.receive_id_type,'open_id');assert.equal(f.sent[0].data.receive_id,'ou_test');assert.equal(f.sent[0].data.msg_type,'image')
 assert.deepEqual(JSON.parse(f.sent[0].data.content),{image_key:'img_qa'})
 assert.deepEqual(f.imgs[0].data.image,overviewPng({total:1,working:1,idle:0,attention:0}))
 assert.doesNotMatch(JSON.stringify([f.act,f.ledger.state.audit]),/PRIVATE|ou_test|oc_test|cli_0123|synthetic/)
 assert.deepEqual(f.ledger.state.audit.map(x=>x.after.state),['authorized','sent'])
})
test('connection target and snapshot scope cannot change during owner approval',async t=>{
 for(const [kind,mutation] of [['overview',s=>s.watch.new={sessionId:'new'}],['overview',s=>s.settings.feishu.boundOpenId='ou_foreign'],['connect',s=>s.settings.feishu.boundChatId='oc_new'],['connect',s=>s.settings.feishu.domain='lark']]){
  const f=await setup(t,{stopped:kind==='connect',onApproval:l=>{mutation(l.state);return 'allowed-once'}})
  assert.equal((await f.call(kind)).state,'scope');assert.deepEqual([f.imgs.length,f.sent.length,f.ws.length],[0,0,0])}
})
test('binding changes during image upload stop message dispatch; missing receipt/throw never sends fallback or replays after restart',async t=>{
 const q=await setup(t,{onImage:l=>l.state.settings.feishu.boundAt='changed'});assert.equal((await q.call('overview')).state,'scope');assert.equal(q.sent.length,0)
 for(const receipt of [()=>({code:0,data:{}}),()=>{throw Error('timeout')},()=>({code:230028})]){
  const f=await setup(t,{receipt});const r=await f.call('overview');assert.ok(['unknown','rejected'].includes(r.state));f.restart()
  assert.equal((await f.call('overview')).state,r.state);assert.equal(f.sent.length,1);assert.equal(f.imgs.length,1)
 }
})
test('persistent connection explicitly approved once, distinguishes pending handshake from online, rechecks scope at bot-info boundary',async t=>{
 const f=await setup(t,{stopped:true});assert.equal((await f.call('connect')).state,'connected')
 assert.equal(f.ledger.state.settings.feishu.enabled,true);assert.equal((await f.call('connect',{},'fresh')).state,'unchanged');assert.equal(f.act.length,1);assert.equal(f.ws.length,1)
 const g=await setup(t,{stopped:true,connecting:true});assert.equal((await g.call('connect')).state,'connecting');assert.equal(g.ws.length,1)
 const changed=await setup(t,{stopped:true,onBotInfo:l=>{l.state.settings.feishu.boundAt='2022-01-01'}})
 assert.equal((await changed.call('connect')).state,'scope');assert.equal(changed.ws.length,0);assert.equal(changed.ledger.state.settings.feishu.enabled,false)
})

test('native never blocks before overview inspection or work; read-only preview and existing connect health remain available',async t=>{
 const f=await setup(t,{defaultPolicy:'ask',override:'never'})
 const before=f.log.length
 const blocked=await f.call('overview')
 assert.equal(blocked.state,'approval-blocked');assert.equal(blocked.done,false)
 assert.match(blocked.message,/从不询问.*把总览图发我.*不用更改 DSH/)
 assert.equal(f.log.length,before,'do not read the overview before showing the hard denial')
 assert.deepEqual([f.act.length,f.imgs.length,f.sent.length,f.ws.length,f.ledger.state.audit.length],[0,0,0,0,0])
 assert.equal((await f.call('overview',{preview:true})).state,'preview')
 const connection=await f.call('connect')
 assert.equal(connection.state,'approval-blocked');assert.match(connection.message,/从不询问.*工作区内修改.*仅此一次/)
 assert.equal((await f.call('overview',{verifiedOwnerMessage:true})).state,'invalid')
 assert.equal((await f.call('overview',{},'assumed-authority',{agent:f.agent,verifiedOwnerMessage:true,chatId:'oc_test'})).state,'approval-blocked')
 await f.gateway.connect()
 assert.equal((await f.call('connect',{},'zero')).state,'unchanged','online is not a new connection')
 assert.equal(f.act.length,0);assert.equal(f.ws.length,1)
})
test('native ask overrides a never default and still requires only the actual one-time grant',async t=>{
 const f=await setup(t,{defaultPolicy:'never',override:'ask'})
 assert.equal((await f.call('overview')).state,'sent');assert.deepEqual([f.act.length,f.imgs.length,f.sent.length],[1,1,1])
 const g=await setup(t,{defaultPolicy:'never'})
 assert.equal((await g.call('overview')).state,'approval-blocked');assert.equal(g.act.length,0);assert.equal(g.imgs.length,0)
})
test('cancelled or missing/throwing native approval is not a network delivery attempt or an uncertain receipt',async t=>{
 for(const [opts,state] of [
   [{onApproval:()=> 'cancelled'},'approval-cancelled'],
   [{onApproval:()=> 'unavailable'},'approval-unavailable'],
   [{onApproval:()=>{throw Error('fixture approval boundary')}},'approval-unavailable'],
   [{noApproval:true},'approval-unavailable'],
 ]){
   const f=await setup(t,opts), result=await f.call('overview')
   assert.equal(result.state,state);assert.match(result.message,/未上传或发送/)
   assert.deepEqual([f.imgs.length,f.sent.length,f.ledger.state.audit.length],[0,0,0])
 }
})
