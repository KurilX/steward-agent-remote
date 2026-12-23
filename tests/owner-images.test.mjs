import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {createImageRelay,imageBinding,IMAGE_LIMIT} from '../dsh-steward/lib/image-relay.js'
import {privateImageHandler,sendPrivateImage,resource} from '../dsh-steward/lib/feishu-images.js'
import {createOps,createRoute} from '../dsh-steward/lib/route.js'
import {createReports} from '../dsh-steward/lib/report-delivery.js'
import {createLedgerStub,createConfirmsStub} from './helpers.mjs'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZioAAAAASUVORK5CYII=','base64')
function fixture(){
  const ledger=createLedgerStub({settings:{stewardId:'boss',feishu:{enabled:true,boundOpenId:'owner',boundChatId:'dm',appId:'app',boundAt:'one'}},watch:{helper:{sessionId:'helper'}}})
  const prompts=[],sent=[],resources=[],validated=[],replies=[],requests=[]
  let http,now=0
  const services={attachments:{validateImage:async p=>{validated.push(p);assert.deepEqual(p.data,png)}},
    agents:{get:id=>id==='native'?{session:{header:{origin:'subagent',parentSession:'boss'}}}:null},
    sessionController:{prompt:async(p,s)=>{assert.ok(s instanceof AbortSignal);prompts.push(p);return {accepted:true}}},
    connection:{fetch:{register:r=>{http=r.fetch}}}}
  const sdk={im:{messageResource:{get:async p=>{resources.push(p);return {getReadableStream:()=>Readable.from([png])}}},image:{create:async p=>{assert.deepEqual(p.data.image,png);return {data:{image_key:'ik'}}}},message:{create:async p=>{sent.push(p);return {code:0,data:{message_id:'receipt'}}}}}}
  const deps={ledger,getCtx:()=>({get:k=>services[k]}),getStewardId:()=>ledger.state.settings.stewardId,confirms:createConfirmsStub()}
  const to=()=>imageBinding(ledger.state.settings)
  const images=createImageRelay({...deps,now:()=>now,sendImage:(dest,data,valid,uuid)=>sendPrivateImage({client:sdk,to:dest,data,valid,uuid,current:to})})
  createRoute({...deps,images})()
  const route=async(body)=>{const v=await http(new Request('http://test.invalid/api/steward',{method:'POST',body:JSON.stringify({op:'supervisor.images',body})}));return v.json()}
  const handle=privateImageHandler({images,settings:()=>ledger.state.settings,client:async()=>sdk,snapshot:async()=>({stewardId:'boss',rows:[{sessionId:'helper',display:'小助手'}]}),watchRequest:(...p)=>requests.push(p),live:()=>true,reply:async(...a)=>replies.push(a)})
  const msg=(kind,id,content,override={},who='owner')=>({sender:{sender_type:'user',sender_id:{open_id:who}},message:{chat_id:'dm',chat_type:'p2p',message_type:kind,message_id:id,content:JSON.stringify(content),...override}})
  const upload=()=>route({action:'upload',mediaType:'image/png',data:png.toString('base64')})
  return {deps,sdk,services,ledger,images,prompts,sent,resources,validated,replies,requests,route,handle,msg,upload,to,tick:()=>{now+=1800001}}
}
test('owner HTTP upload → real preview → selected child receives image content block; viewer cannot list or upload',async()=>{
 const f=fixture();const res=await f.upload();assert.ok(res.ok);const id=res.value.id
 assert.equal((await f.route({action:'preview',id})).value.data,png.toString('base64'))
 assert.equal((await f.route({action:'send',id,target:'other'})).ok,false)
 const req={action:'send',id,target:'helper',caption:'识别此图'}
 const a=await Promise.all([f.route(req),f.route(req)]);assert.ok(a.every(x=>x.ok));assert.equal(f.prompts.length,1)
 assert.deepEqual(f.prompts[0].content,[{type:'text',text:'识别此图'},{type:'image',data:png.toString('base64'),mediaType:'image/png'}])
 assert.equal(f.prompts[0].mode,'queue');assert.equal(f.prompts[0].sessionId,'helper')
 assert.equal((await f.route({action:'send',id,target:'native'})).ok,true)
 assert.equal((await f.route({action:'send',id,target:'@feishu'})).value.state,'sent')
 assert.equal(f.sent[0].params.receive_id_type,'open_id');assert.equal(f.sent[0].data.receive_id,'owner');assert.equal(f.sent[0].data.msg_type,'image')
 const remote=createOps({...f.deps,images:f.images});for(const action of ['upload','list','preview','send','remove'])assert.equal((await remote.handle('supervisor.images',{action,id})).ok,false)
 assert.ok((await f.route({action:'remove',id})).ok);assert.equal((await f.route({action:'preview',id})).ok,false)
})
test('bound private Feishu receive → supervisor → explicit selected child; duplicate events do not send a second image',async()=>{
 const f=fixture(),msg=f.msg('image','img-msg',{image_key:'img_key'})
 await f.handle(msg,1,'');await f.handle(msg,1,'')
 assert.equal(f.resources.length,1);assert.deepEqual(f.resources[0],{path:{message_id:'img-msg',file_key:'img_key'},params:{type:'image'}})
 assert.equal(f.prompts[0].sessionId,'boss');assert.equal(f.prompts[0].content[0].type,'image');assert.equal(f.requests.length,1)
 const id=(await f.route({action:'list'})).value[0].id, key=f.replies[0][1].match(/([0-9a-f]{10})  小助手/)[1]
 const text='转图 '+id+' '+key+' | 看一眼';const cmd=f.msg('text','cmd1',{text})
 await f.handle(cmd,1,text);await f.handle(f.msg('text','cmd2',{text}),1,text)
 assert.equal(f.prompts.length,2);assert.equal(f.prompts[1].sessionId,'helper');assert.equal(f.prompts[1].content[0].text,'看一眼')
 assert.ok(f.replies.every(r=>r[0]==='owner'));assert.equal((await f.route({action:'preview',id})).value.mediaType,'image/png')
})

test('bounded local chooser metadata considers only positively accepted private image targets',async()=>{
 const f=fixture(),to=f.to()
 const local=(await f.upload()).value.id
 await f.images.deliver({id:local,target:'helper'})
 assert.deepEqual([...f.images.recentAccepted(to)],[])
 const dm=f.msg('image','verified-img',{image_key:'img_key'})
 await f.handle(dm,1,'')
 const picture=(await f.route({action:'list'})).value.find(im=>im.source==='飞书私聊').id
 assert.deepEqual([...f.images.recentAccepted(to)],[['boss',0]])
 await f.images.deliver({id:picture,target:'helper',to})
 assert.deepEqual([...f.images.recentAccepted(to)],[['boss',0],['helper',0]])
 f.ledger.state.settings.feishu.boundAt='later'
 assert.deepEqual([...f.images.recentAccepted(to)],[])
 assert.deepEqual([...f.images.recentAccepted(f.to())],[])
})

test('other users, rooms and group images never download; rebinding and expiration revoke staged images',async()=>{
 const f=fixture()
 for(const [who,over] of [['other',{}],['owner',{chat_id:'other'}],['owner',{chat_type:'group'}]])await f.handle(f.msg('image','no',{image_key:'img'},over,who),1,'')
 assert.equal(f.resources.length,0);assert.equal(f.replies.length,0)
 await f.handle(f.msg('image','yes',{image_key:'img'}),1,'');const id=(await f.route({action:'list'})).value[0].id
 f.ledger.state.settings.feishu.boundAt='new';assert.equal((await f.route({action:'preview',id})).ok,false)
 const local=(await f.upload()).value.id;f.tick();assert.equal((await f.route({action:'preview',id:local})).ok,false)
})
test('invalid/oversize/non-raster media or missing decoder never admitted',async()=>{
 const f=fixture()
 for(const [s,t] of [['https://example.invalid/a.png','image/png'],[Buffer.from('<svg/>').toString('base64'),'image/png'],[png.toString('base64'),'image/jpeg'],['A'.repeat(4*(IMAGE_LIMIT/3+1)),'image/png']])assert.equal((await f.route({action:'upload',data:s,mediaType:t})).ok,false)
 f.services.attachments.validateImage=async()=>{throw Error('bad')};assert.equal((await f.upload()).ok,false)
 delete f.services.attachments;assert.equal((await f.upload()).ok,false)
 assert.equal((await f.route({action:'list'})).value.length,0)
})
test('unknown delivery never resends; clear unsupported-image refusal recovers after model switch',async()=>{
 const f=fixture(),r=(await f.upload()).value
 f.services.sessionController.prompt=async()=>{throw Object.assign(Error('model'),{code:'session/attachment-invalid'})}
 const req={action:'send',id:r.id,target:'helper'};assert.match((await f.route(req)).error.message,/模型/)
 let calls=0;f.services.sessionController.prompt=async()=>{calls++;throw Error('lost receipt')}
 assert.equal((await f.route(req)).ok,false);assert.equal((await f.route(req)).value.state,'unknown');assert.equal(calls,1)
})
test('Feishu resource streaming has byte limit; revoked destination cannot receive even after successful upload',async()=>{
 const f=fixture();f.sdk.im.messageResource.get=async()=>({getReadableStream:()=>Readable.from([Buffer.alloc(IMAGE_LIMIT),Buffer.alloc(1)])})
 await assert.rejects(resource(f.sdk,'id','key'))
 let ok=true;f.sdk.im.image.create=async()=>{ok=false;return {image_key:'ik'}}
 await assert.rejects(sendPrivateImage({client:f.sdk,data:png,to:f.to(),valid:()=>ok,current:f.to}));assert.equal(f.sent.length,0)
})
test('only formally presented, correlated image returns via the report approval path',async(t)=>{
 const f=fixture(),root=await mkdtemp(path.join(tmpdir(),'steward-image-test-'));t.after(()=>rm(root,{recursive:true,force:true}))
 const s={id:'helper',header:{}};f.services.agents={get:()=>({session:s})};f.services.workingDirectory={host:()=>undefined,get:()=>root}
 const reports=createReports({...f.deps,publishImage:args=>f.images.stage(args),deliverImage:id=>f.images.deliver({id,target:'@feishu'})})
 const file=path.join(root,'proof.png');await writeFile(file,png)
 const turn=async q=>{await reports.event(s,{type:'turn/start',data:{turn:3}});await reports.event(s,{type:'user/message',data:{source:{kind:'user',rpcId:q}}});await reports.event(s,{type:'deliverables/presented',data:{turn:3,callId:'p',files:[{path:file}]}});await reports.event(s,{type:'turn/end',data:{turn:3,reason:{kind:'completed'}}})}
 await turn('not-ours');assert.equal((await reports.panel('list')).length,0)
 await turn(reports.issue('helper',{to:f.to()}));const [r]=await reports.panel('list');assert.equal(r.status,'pending');assert.equal(f.sent.length,0)
 await reports.panel('approve',r.id);assert.equal(f.sent.length,1)
 const out=(await f.route({action:'list'})).value[0];assert.match(out.source,/proof.png/);assert.deepEqual((await f.route({action:'preview',id:out.id})).value.data,png.toString('base64'))
})

test('reply to the original photo by exact child name, never guess last image',async()=>{
  const f=fixture();await f.handle(f.msg('image','photo_1',{image_key:'key'}),1,'');const txt='转图 小助手 | 引用原图'
  await f.handle(f.msg('text','c1',{text:txt},{parent_id:'unrelated'}),1,txt);assert.equal(f.prompts.length,1)
  await f.handle(f.msg('text','c2',{text:txt},{parent_id:'photo_1'}),1,txt);assert.equal(f.prompts.length,2)
  assert.equal(f.prompts[1].sessionId,'helper');assert.equal(f.prompts[1].content[0].text,'引用原图')
})
