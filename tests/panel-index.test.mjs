import assert from 'node:assert/strict'
import {test} from 'node:test'
import fs from 'node:fs'
import {createTools} from '../dsh-steward/lib/tools.js'
import {makeScopedPanelSource} from '../dsh-steward/lib/panel-tool-source.js'
import {createOrchestration} from '../dsh-steward/lib/orchestration.js'
import {indexGroups,indexRows} from '../dsh-steward/lib/panel-index.js'
import {createLedgerStub} from './helpers.mjs'

function fixture(){
  const ledger=createLedgerStub({settings:{stewardId:'owner'}}),registry=new Map(),visibility=new Map()
  const deps={ledger,getStewardId:()=>ledger.state.settings.stewardId,getCtx:()=>({get:()=>undefined,tools:{register:(d,o)=>{
    registry.set(d.name,d);visibility.set(d.name,o.when);return ()=>registry.delete(d.name)
  }}})}
  const orchestration=createOrchestration({...deps,reports:{}})
  const {dispose}=createTools({...deps,orchestration})
  const who={agent:{id:'owner'}}, index=registry.get('steward_panel_index')
  const run=async(args={},context=who)=>JSON.parse((await index.execute(args,context)).message)
  const names=()=>[...registry.keys()].filter(n=>visibility.get(n)(who))
  const enable=value=>{ledger.state.settings.orchestration={owner:'owner',enabled:value}}
  return {ledger,registry,visibility,orchestration,dispose,who,index,run,names,enable}
}
const panel=fs.readFileSync(new URL('../dsh-steward/client.js',import.meta.url),'utf8')
function reaches(){
  const ids=new Set([...panel.matchAll(/(?<![\w.])(?:call|timedRead)\(\s*['"]([\w.]+)['"]/g)].map(m=>m[1]))
  for(const m of panel.matchAll(/(?<![\w.])(?:call|timedRead)\([^,\n]+?\?\s*'([\w.]+)'\s*:\s*'([\w.]+)'\s*,/g)){ids.add(m[1]);ids.add(m[2])}
  assert.match(panel,/op:\s*'follow'/);ids.add('follow')
  return ids
}
test('coverage inventory includes projected UI operations, both dispatch branches and the follow subscription',()=>{
  const ids=reaches(),rows=indexRows()
  assert.equal(ids.size,61)
  assert.deepEqual([...ids].filter(id=>!rows.some(r=>r.id===id)),[])
  assert.deepEqual(new Set(rows.map(r=>r.id)).size,rows.length)
  const counts={}
  for(const {id,coverage} of rows)if(ids.has(id))counts[coverage]=(counts[coverage]??0)+1
  assert.deepEqual(counts,{partial:10,native:28,reserved:23})
  assert.match(panel,/const TAB_IDS = \['summary', 'list', 'chat', 'plan', 'more', 'settings'\]/)
})
test('actual registered entry point progressively discloses static metadata, never calls a handler',async()=>{
  const x=fixture(), before=JSON.stringify(x.ledger.snapshot()), home=await x.run()
  assert.deepEqual(home,{groups:indexGroups()});assert.equal(home.groups.length,7)
  for(const g of home.groups){
    assert.deepEqual(Object.keys(g),['name','summary'])
    const result=await x.run({group:g.name})
    assert.deepEqual(Object.keys(result),['group','operations'])
    for(const e of result.operations){
      assert.deepEqual(Object.keys(e),['name','summary'])
      const d=await x.run({group:g.name,operation:e.name})
      if(d.callable){const src=x.registry.get(d.tool);assert.deepEqual(d.parameters,src.parameters);assert.equal(typeof src.execute,'function');if(d.actions&&src.parameters.properties.action?.enum)assert.ok(d.actions.every(a=>src.parameters.properties.action.enum.includes(a)))}
      if(d.coverage==='保留所有者 / 专用渠道'){assert.equal(d.callable,false);assert.ok(!d.tool&&!d.parameters)}
    }
  }
  assert.equal(JSON.stringify(x.ledger.snapshot()),before);x.dispose();assert.equal(x.registry.size,0)
})
test('discovery cannot execute a write, promote an owner, open private material or invent routes',async()=>{
  const x=fixture(), before=JSON.stringify(x.ledger.snapshot())
  for(const args of [{operation:'worklog.apply'},{group:'__proto__'},{group:'sessions',operation:'constructor'},{group:'sessions',operation:'tags',execute:true},{group:'sessions',payload:{ownerHttp:true}},{group:'planning',operation:'../worklog.get'},{group:'planning',operation:'worklog.edit',args:{}}]){
    assert.ok((await x.run(args)).error)
  }
  for(const [group,operation] of [['planning','worklog.apply'],['artifacts','diagnostics'],['coordination','session.confirm'],['sharing','feishu.configure']]){
    const d=await x.run({group,operation});assert.equal(d.callable,false);assert.ok(!('parameters' in d));assert.ok(!('tool' in d))
  }
  for(const id of ['foreign',undefined]){assert.equal(x.visibility.get(x.index.name)({agent:{id}}),false);assert.match((await x.index.execute({},{agent:{id}})).message,/仅当前/)}
  assert.equal(JSON.stringify(x.ledger.snapshot()),before)
  x.ledger.state.settings.stewardId=null;assert.equal(x.visibility.get(x.index.name)(x.who),false);assert.match((await x.index.execute({},x.who)).message,/仅当前/);x.dispose()
})
test('discovery tracks real orchestration execution guard by definition and mode without widening approvals',async()=>{
  const x=fixture(), off=x.names()
  assert.equal((await x.run({group:'coordination',operation:'orchestration.task'})).callable,false,'registered but orchestration disabled');x.enable(true);const on=x.names()
  assert.deepEqual(on.slice().sort(),['steward_panel_index','steward_create_session','steward_detail','steward_orchestrate','steward_overview','steward_summary','steward_session_tag','steward_follow_read','steward_share_qr_reveal','steward_summary_status','steward_plan_list'].sort())
  assert.equal(x.orchestration.check({...x.who,name:x.index.name,definition:x.index}),undefined)
  assert.ok(x.orchestration.check({...x.who,name:x.index.name,definition:{...x.index}}))
  for(const name of off.filter(n=>!on.includes(n)))assert.ok(x.orchestration.check({...x.who,name,definition:x.registry.get(name)}),name)
  assert.ok(x.orchestration.check({...x.who,name:'steward_summary',definition:x.registry.get('steward_summary')}),'summary still needs trusted owner')
  assert.ok(x.orchestration.check({...x.who,name:'steward_create_session',definition:x.registry.get('steward_create_session')}),'creation still needs an explicit trusted request')
  const hidden=await x.run({group:'sessions',operation:'watch.add'});assert.equal(hidden.callable,false);assert.ok(!hidden.tool&&!hidden.parameters)
  x.enable(false);assert.deepEqual(x.names(),off);const visible=await x.run({group:'sessions',operation:'watch.add'})
  assert.equal(visible.tool,'steward_watch');assert.ok(visible.parameters.properties.confirmToken)
  assert.equal(x.orchestration.check({...x.who,name:'steward_watch',definition:x.registry.get('steward_watch')}),undefined)
  // Requests visible on both sides still go through native per-tool authorization.
  assert.equal(await x.registry.get('steward_adopt').isConcurrencySafe(),false);x.dispose()
})
test('record compatibility-adapter bytes separately from actual DSH include (see official-panel-index)',async t=>{
  const x=fixture(),bytes=names=>Buffer.byteLength(JSON.stringify(names.map(name=>{const {description,parameters}=x.registry.get(name);return {type:'function',function:{name,description,parameters}}})))
  const all=x.names(), baseline=all.filter(n=>n!==x.index.name);x.enable(true);const on=x.names()
  const metrics={oldCount:baseline.length,oldBytes:bytes(baseline),offCount:all.length,offBytes:bytes(all),onCount:on.length,onBytes:bytes(on),firstIndexBytes:Buffer.byteLength(JSON.stringify(await x.run()))}
  t.diagnostic(JSON.stringify(metrics));assert.ok(metrics.onBytes<metrics.oldBytes);x.dispose()
})

test('scoped native catalogue is bounded to a real Agent, one selected entry, two minutes and one mode epoch',()=>{
  const ownerAgent={id:'o'},foreign={id:'x'},sameIdOtherObject={id:'o'};let sid='o',clock=10,epoch=0,configured=false
  const known=['steward_panel_index','steward_ask','steward_memo','steward_adopt','steward_new_plugin_entry']
  const defs=new Map(known.map(name=>[name,{name}]))
  const {source,select}=makeScopedPanelSource({definitions:defs,owner:()=>sid,configured:()=>configured,epoch:()=>epoch,
    eligible:n=>!configured||n==='steward_panel_index',indexed:new Set(['steward_ask','steward_memo','steward_adopt']),now:()=>clock})
  const names=a=>source.getAll(a).map(d=>d.name)
  assert.deepEqual(names(),[]);assert.deepEqual(names(foreign),[])
  assert.deepEqual(names(ownerAgent),['steward_panel_index','steward_new_plugin_entry'])
  select('steward_ask',ownerAgent);assert.equal(source.get('steward_ask',ownerAgent),defs.get('steward_ask'))
  assert.equal(source.get('steward_ask',sameIdOtherObject),undefined);assert.equal(source.get('steward_ask',foreign),undefined)
  select('steward_memo',ownerAgent);assert.equal(source.get('steward_ask',ownerAgent),undefined)
  clock+=120001;assert.equal(source.get('steward_memo',ownerAgent),undefined)
  select('steward_memo',ownerAgent);configured=true;epoch++;assert.deepEqual(names(ownerAgent),['steward_panel_index'])
  configured=false;epoch++;assert.equal(source.get('steward_memo',ownerAgent),undefined)
  sid=null;assert.deepEqual(names(ownerAgent),['steward_adopt']);assert.deepEqual(names(),[])
})
