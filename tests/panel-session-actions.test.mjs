import test from 'node:test'
import assert from 'node:assert/strict'
import {createPanelSessionActions} from '../dsh-steward/lib/panel-session-actions.js'
import {createLedgerStub} from './helpers.mjs'
function setup(){
  const ledger=createLedgerStub({settings:{stewardId:'owner'},watch:{a:{sessionId:'a',alias:'甲',tag:'管家助手',customLabel:'自进化'},b:{sessionId:'b',alias:'乙'}},suggest:{c:{sessionId:'c',suggestedAt:'t1',reason:'sample'}}})
  ledger.state.memos=[{sessionId:'a',project:'old'},{sessionId:'b',project:'B'}]
  const agent={id:'owner'}, exec={agent,signal:new AbortController().signal,callId:'qa'},approvals=[],titles=new Map([['a','origin'],['b','B']]),calls=[],denied=new Set()
  const services={agents:{get:id=>id===agent.id?agent:null},remoteAccess:{allows:v=>!denied.has(v.id)},approval:{request:async p=>{approvals.push(p);return 'allowed-once'}},
    sessionQuery:{readTitleSnapshot:async id=>({title:titles.has(id)?{title:titles.get(id)}:null})},
    sessionController:{rename:async({sessionId,title})=>{calls.push({sessionId,title});titles.set(sessionId,title)}}}
  const defs=createPanelSessionActions({getCtx:()=>({get:k=>services[k]}),ledger,getStewardId:()=>ledger.state.settings.stewardId})
  const by=new Map(defs.map(d=>[d.name,d.execute]))
  const run=(name,args,ex=exec)=>by.get('steward_'+name)(args,ex)
  return {ledger,agent,exec,titles,calls,services,approvals,denied,run}
}
test('pin uses an explicit desired value, approved write/readback and idempotent retry, never toggles',async()=>{
 const t=setup()
 for(const v of [undefined,null,'true',0])assert.equal((await t.run('set_pin',{session:'a',pinned:v})).done,false)
 assert.equal((await t.run('set_pin',{session:'甲',pinned:true})).changed,true)
 assert.deepEqual(t.ledger.state.watch.a,{sessionId:'a',alias:'甲',tag:'管家助手',customLabel:'自进化',pinned:true})
 assert.match(t.approvals[0].reason,/甲.*a.*置顶/);assert.equal(t.ledger.state.audit[0].confirmation,'host-allowed-once')
 assert.equal((await t.run('set_pin',{session:'a',pinned:true})).changed,false)
 assert.equal(t.approvals.length,1);assert.equal((await t.run('set_pin',{session:'a',pinned:false})).changed,true)
 assert.equal(t.ledger.state.watch.a.pinned,false)
})
test('native rename confirms, reads title from host, not from alias, preserves other sessions and updates related memos',async()=>{
 const t=setup()
 const r=await t.run('rename_session',{session:'甲',title:'真标题'})
 assert.equal(r.changed,true);assert.match(t.approvals[0].reason,/origin.*真标题.*清除/);assert.equal(t.titles.get('a'),'真标题')
 assert.equal(t.ledger.state.watch.a.alias,null);assert.equal(t.ledger.state.watch.a.tag,'管家助手');assert.equal(t.ledger.state.watch.a.customLabel,'自进化')
 assert.deepEqual(t.ledger.state.memos.map(m=>m.project),['真标题','B']);assert.equal(t.ledger.state.audit[0].action,'session.rename.tool')
 assert.equal((await t.run('rename_session',{session:'a',title:'真标题'})).changed,false);assert.equal(t.calls.length,1);assert.equal(t.approvals.length,1)
})
test('dismiss exact known suggestion once; missing, watch and stale replacement do not mutate',async()=>{
 const t=setup()
 for(const id of ['never','a','__proto__','owner'])assert.equal((await t.run('dismiss_suggestion',{session:id})).done,false)
 assert.equal((await t.run('dismiss_suggestion',{session:'c'})).changed,true)
 assert.equal(Object.hasOwn(t.ledger.state.suggest,'c'),false);assert.equal((await t.run('dismiss_suggestion',{session:'c'})).changed,false);assert.equal(t.approvals.length,1)
 t.ledger.state.suggest.c={sessionId:'c',suggestedAt:'t2',reason:'new'}
 t.services.approval.request=async()=>{t.ledger.state.suggest.c={sessionId:'c',suggestedAt:'t3',reason:'newer'};return 'allowed-once'}
 assert.equal((await t.run('dismiss_suggestion',{session:'c'})).done,false)
 assert.equal(t.ledger.state.suggest.c.suggestedAt,'t3')
})
test('unknown caller, same-id forged Agent, nested tool, non-once approval and caller-supplied authority fail',async()=>{
 const t=setup()
 for(const ex of [{},{...t.exec,agent:{id:'owner'}},{...t.exec,agent:{id:'a'}},{...t.exec,parent:{}},{...t.exec,signal:AbortSignal.abort()}])
   assert.equal((await t.run('set_pin',{session:'a',pinned:true},ex)).done,false)
 for(const x of [{ownerHttp:true},{confirmed:true},{confirmToken:'no'}])assert.equal((await t.run('set_pin',{session:'a',pinned:true,...x})).done,false)
 for(const verdict of ['allowed-always','denied',true,undefined]){
   t.services.approval.request=async()=>verdict
   assert.equal((await t.run('rename_session',{session:'a',title:'X'})).done,false)
 }
 assert.equal(t.calls.length,0);assert.equal(t.ledger.state.audit.length,0)
})
test('reject ambiguous aliases, inaccessible targets, changed authorization or expected native title after prompt',async()=>{
 const t=setup();t.ledger.state.watch.b.alias='甲'
 assert.match((await t.run('set_pin',{session:'甲',pinned:true})).message,/同名/)
 t.denied.add('a');assert.equal((await t.run('set_pin',{session:'a',pinned:true})).done,false)
 t.denied.clear();t.services.approval.request=async()=>{t.titles.set('a','newer-title');return 'allowed-once'}
 assert.equal((await t.run('rename_session',{session:'a',title:'X'})).done,false)
 assert.equal(t.calls.length,0);t.services.approval.request=async()=>{t.denied.add('c');return 'allowed-once'}
 assert.equal((await t.run('dismiss_suggestion',{session:'c'})).done,false);assert.ok(t.ledger.state.suggest.c)
 t.services.approval.request=async()=>{t.ledger.state.settings.stewardId='other';return 'allowed-once'}
 assert.equal((await t.run('set_pin',{session:'a',pinned:true})).done,false);assert.equal(t.ledger.state.watch.a.pinned,undefined)
})
test('host error or unverifiable native title is never acknowledged as successful',async()=>{
 const t=setup();t.services.sessionController.rename=async()=>{}
 assert.match((await t.run('rename_session',{session:'a',title:'not-persisted'})).message,/最终状态未确认/)
 assert.equal(t.ledger.state.watch.a.alias,'甲');assert.equal(t.ledger.state.audit.length,0)
 t.services.sessionQuery.readTitleSnapshot=async()=>{throw Error('private backend error')}
 assert.equal((await t.run('rename_session',{session:'a',title:'new'})).done,false);assert.equal(t.approvals.length,1)
})
