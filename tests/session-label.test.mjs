import assert from 'node:assert/strict'
import {test} from 'node:test'
import {labelPlan,parseLabelCommand,runLabelTool,persistLabel} from '../dsh-steward/lib/session-label.js'
import {createOps} from '../dsh-steward/lib/route.js'
import {changeGroups} from '../dsh-steward/lib/groups.js'
function rig() {
  const agent={id:'boss'},binding={appId:'app',openId:'person',chatId:'dm',boundAt:10}
  const state={watch:{boss:{sessionId:'boss'},a:{sessionId:'a',alias:'苹果',tag:''},h:{sessionId:'h',alias:'助手',tag:'管家助手'},x:{sessionId:'x',alias:'隔离',tag:'不得更改'}},audit:[],settings:{stewardId:'boss',tags:['未动'],feishu:{enabled:true,appId:'app',boundOpenId:'person',boundChatId:'dm',boundAt:10}}}
  const deny=new Set(['x']);const reads=[],calls=[]
  const ledger={snapshot:()=>state,mutate:async fn=>fn(state),audit:async r=>state.audit.push(r)}
  const svc={agents:{get:id=>id==='boss'?agent:null},remoteAccess:{allows:r=>!deny.has(r.id)},approval:{request:async r=>{calls.push(r);return 'allowed-once'}}}
  const ctx={get:k=>(reads.push(k),svc[k])},d={ctx,ledger,getStewardId:()=>state.settings.stewardId}
  const run=(session,label,exec={agent})=>runLabelTool(d,{session,label},exec)
  const ops=createOps({...d,getCtx:()=>ctx})
  const op=(text,auth)=>ops.handle('ask',{sessionId:'boss',text},auth)
  return {agent,binding,state,ledger,deny,calls,svc,ctx,d,run,op}
}
test('authenticated tool binds exact ID/unique alias and records a single audited write; duplicate is a no-op',async()=>{
  const r=rig(),v=await r.run('苹果','自进化')
  assert.deepEqual([v.done,v.changed,v.sessionId,v.tag],[true,true,'a','自进化'])
  assert.match(r.calls[0].reason,/苹果（a）.+自进化/)
  assert.equal((await r.run('a','自进化')).changed,false)
  assert.equal(r.state.audit.length,1);assert.equal(r.calls.length,1)
  assert.equal(r.state.watch.x.tag,'不得更改');assert.ok(r.state.settings.tags.includes('未动'))
})
test('helper label cannot grant/revoke dispatch role; panel deletion clears its annotation',async()=>{
  const r=rig();assert.equal((await r.run('h','自进化')).done,true)
  assert.equal(r.state.watch.h.tag,'管家助手');assert.equal(r.state.watch.h.customLabel,'自进化')
  assert.equal((await r.run('a','管家助手')).done,false)
  await changeGroups(r.ledger,{action:'delete',name:'自进化'})
  assert.equal(r.state.watch.h.customLabel,undefined);assert.equal(r.state.watch.h.tag,'管家助手')
})
test('unbound caller, impostor, nested tool, unknown/prototype/hidden/self, ambiguous and partial matching all fail closed',async()=>{
  const r=rig();r.state.watch.h.alias='苹果'
  for(const name of ['苹果','苹','boss','x','zzz','__proto__'])assert.equal((await r.run(name,'自进化')).done,false)
  for(const exec of [{agent:{id:'boss'}},{agent:{id:'h'}},{agent:r.agent,parent:{}},{}])assert.equal((await r.run('a','自进化',exec)).done,false)
  for(const label of ['', 'xx\ny','名\u202E称','x'.repeat(33)])assert.equal((await r.run('a',label)).done,false)
  assert.equal(r.state.audit.length,0);assert.equal(r.calls.length,0)
})
test('real host confirmation is mandatory; never accept a model-supplied flag, stale ACL, label, caller or role',async()=>{
  for(const change of ['decline','acl','role','concurrent','owner','missing']){
    const r=rig()
    if(change==='missing')delete r.svc.approval
    else r.svc.approval.request=async()=>{if(change==='acl')r.deny.add('a');if(change==='role')r.state.watch.a.tag='管家助手';if(change==='concurrent')r.state.watch.a.tag='并发修改';if(change==='owner')r.state.settings.stewardId='other';return change==='decline'?'rejected':'allowed-once'}
    const res=await runLabelTool(r.d,{session:'a',label:'期间变化',confirmed:true},{agent:r.agent})
    assert.equal(res.done,false,change);assert.equal(r.state.audit.length,0)
  }
})
test('private owner command is authenticated by server envelope, not body; preserves helper and works without orchestration/model',async()=>{
  const r=rig(),t='/tag 助手 | 自进化'
  for(const auth of [{},{privateOwner:{...r.binding,chatId:'other'}}])assert.equal((await r.op(t,auth)).ok,false)
  assert.equal((await r.op(t,{privateOwner:r.binding})).value.statusReply,true);assert.equal(r.state.watch.h.customLabel,'自进化')
  assert.equal((await r.op('/tag a | 资料',{ownerHttp:true})).value.statusReply,true)
  assert.equal(r.state.watch.a.tag,'资料');assert.equal(r.calls.length,0)
  assert.ok(parseLabelCommand('/tag missing').error);assert.equal(parseLabelCommand('/tags a | test'),null)
})