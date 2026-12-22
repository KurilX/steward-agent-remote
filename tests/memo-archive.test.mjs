import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createLedger } from '../dsh-steward/lib/ledger.js'
import { editMemo, memos } from '../dsh-steward/lib/memo.js'

test('legacy generated reviews require explicit scoped selection; archives persist and can be restored', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'steward-review-archive-'))
  const old=process.env.DSH_HOME
  process.env.DSH_HOME=root
  t.after(()=>{
    if(old===undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME=old
    fs.rmSync(root,{force:true,recursive:true})
  })
  let ledger=createLedger()
  const oldReview=(id,overrides={})=>({id, owner:'owner', kind:'review', text:id, source:'汇总',
    sessionId:'s', project:'巡查项目', doneAt:null, createdAt:123, ...overrides})
  await ledger.mutate(s=>{
    s.settings.stewardId='owner'
    s.watch.s={sessionId:'s'}
    s.memos=[oldReview('hour'),oldReview('possible-delivery'),oldReview('done',{doneAt:123}),
      oldReview('other',{owner:'other'}),oldReview('unwatched',{sessionId:'lost'}),
      oldReview('manual',{source:'面板'}),oldReview('agent-manual',{source:'管家'}),
      oldReview('structured',{reviewKey:'artifact@v1'})]
  })
  const before=JSON.stringify(ledger.snapshot())
  const preview=await editMemo(ledger,{action:'archive.preview'})
  assert.deepEqual(preview.candidates.map(m=>m.id),['hour','possible-delivery'])
  assert.deepEqual(preview.archived,[])
  assert.equal(JSON.stringify(ledger.snapshot()),before)
  const archive=(ids, owner='owner', source)=>editMemo(ledger,{action:'archive',ids,owner},source)
  await assert.rejects(archive([]))
  await assert.rejects(archive(['hour','manual']))
  await assert.rejects(archive(['other']))
  await assert.rejects(archive(['structured']))
  await assert.rejects(archive(['done']))
  await assert.rejects(archive(['unwatched']))
  await assert.rejects(archive(['hour'],'other'))
  await assert.rejects(archive(['hour'],'owner','管家'))
  assert.equal(JSON.stringify(ledger.snapshot()),before)
  const changed=await archive(['hour'])
  assert.deepEqual(changed.candidates.map(m=>m.id),['possible-delivery'])
  assert.deepEqual(changed.archived.map(m=>m.id),['hour'])
  assert.equal(changed.archived[0].doneAt,null)
  assert.equal(memos(ledger.snapshot()).find(m=>m.id==='hour'),undefined)
  assert.ok(memos(ledger.snapshot()).find(m=>m.id==='manual'))
  await assert.rejects(editMemo(ledger,{action:'check',id:'hour',done:true}))
  const newManual=await editMemo(ledger,{action:'add',kind:'review',sessionId:'s',text:'hour'})
  assert.notEqual(newManual.id,'hour')
  assert.equal(newManual.source,'面板')
  await ledger.mutate(s=>{s.digest.summary={rows:[{sessionId:'s',acceptance:'hour'}]}})
  ledger=createLedger()
  assert.equal(memos(ledger.snapshot()).find(m=>m.id==='hour'),undefined)
  assert.equal(ledger.snapshot().memos.filter(m=>m.text==='hour'&&m.source==='汇总').length,1)
  assert.equal((await editMemo(ledger,{action:'archive.preview'})).archived.length,1)
  await assert.rejects(editMemo(ledger,{action:'archive.restore',ids:['hour'],owner:'owner'},'管家'))
  await editMemo(ledger,{action:'archive.restore',ids:['hour'],owner:'owner'})
  assert.equal(memos(ledger.snapshot()).find(m=>m.id==='hour').doneAt,null)
  assert.equal(ledger.snapshot().audit.filter(r=>r.action.startsWith('memo.archive')).length,2)
  assert.equal((await editMemo(ledger,{action:'archive.preview'})).archived.length,0)
  await ledger.mutate(s=>{s.settings.stewardId='other'})
  await assert.rejects(editMemo(ledger,{action:'archive',ids:['hour'],owner:'owner'}))
})

test('archive owner HTTP path only, snapshot delta hides archived and restores pending', async()=>{
  const {createOps,createRoute}=await import('../dsh-steward/lib/route.js')
  const {createLedgerStub,createCtxStub,createConfirmsStub}=await import('./helpers.mjs')
  const ledger=createLedgerStub({settings:{stewardId:'owner'},watch:{s:{sessionId:'s',alias:'巡查'}}})
  ledger.state.memos=[{id:'old',owner:'owner',kind:'review',source:'汇总',sessionId:'s',text:'旧巡查',doneAt:null}]
  let route=null
  const deps={ledger,confirms:createConfirmsStub(),getStewardId:()=>ledger.state.settings.stewardId,getCtx:()=>createCtxStub({
    connection:{fetch:{register(config){route=config;return ()=>{}}}},
    sessionController:{list:async()=>({items:[]}),state:async()=>null,projections:async()=>({values:{}})},
    sessionQuery:{observeSession:async()=>({events:[],dispose:()=>{}}),readTitleSnapshot:async()=>null},
  })}
  const ops=createOps(deps)
  const before=await ops.handle('snapshot',{})
  assert.ok(before.ok)
  assert.deepEqual(before.value.memos.map(m=>m.id),['old'])
  const body={action:'archive',ids:['old'],owner:'owner',ownerHttp:true}
  for(const action of ['archive.preview','archive','archive.restore']) {
    const denied=await ops.handle('memo',{...body,action})
    assert.equal(denied.ok,false)
    assert.equal(denied.error.code,'steward/owner-only')
  }
  assert.equal(ledger.state.memos[0].archivedAt,undefined)
  createRoute(deps)()
  assert.ok(route)
  async function http(body){
    const response=await route.fetch(new Request('http://localhost/api/steward',{method:'POST',body:JSON.stringify({op:'memo',body})}))
    return response.json()
  }
  assert.equal((await http({action:'archive.preview'})).value.candidates.length,1)
  assert.equal((await http(body)).ok,true)
  const after=await ops.handle('snapshot',{since:before.value.cursor})
  assert.ok(after.ok)
  assert.deepEqual(after.value.memos,[])
  assert.ok(after.value.cursor!==before.value.cursor)
  assert.equal((await http({...body,action:'archive.restore'})).ok,true)
  const restored=await ops.handle('snapshot',{since:after.value.cursor})
  assert.deepEqual(restored.value.memos.map(m=>m.id),['old'])
  assert.equal(restored.value.memos[0].doneAt,null)
})

test('owner panel explicitly previews and selects old reviews; shared viewers never expose archive controls',async t=>{
  const source=fs.readFileSync(new URL('../dsh-steward/client.js',import.meta.url),'utf8')
  let module
  const oldWindow=globalThis.window, oldFetch=globalThis.fetch
  t.after(()=>{globalThis.window=oldWindow;globalThis.fetch=oldFetch})
  globalThis.window={__ModuleLoader__:{load(value){module=value}}}
  ;(0,eval)(source)
  const store=[]
  let index=0
  const React={
    createElement:(type,props,...children)=>({type,props:props||{},children}),
    useState(initial){const at=index++;if(!(at in store))store[at]=typeof initial==='function'?initial():initial
      return [store[at],next=>{store[at]=typeof next==='function'?next(store[at]):next}]},
    useRef(initial){const at=index++;if(!(at in store))store[at]={current:initial};return store[at]},
    useEffect(){},useCallback:fn=>fn,useMemo:fn=>fn(),
  }
  module.factory(()=>React).apply({effect(){},locale:{register(){},bind:()=>key=>key},slots:{inject(){},register(){}},
    uiWorkspace:{openSession(){}},get(){}})
  const snapshot={rows:[{sessionId:'owner',display:'总管家'},{sessionId:'s',display:'巡查'}],stewardId:'owner',settings:{},suggestions:[],suggestPool:[],shares:[],shareCapability:{available:true}}
  const entry={id:'old',source:'汇总',project:'巡查',text:'17:00 定时巡查正常'}
  let preview={owner:'owner',candidates:[entry],archived:[]}
  const calls=[]
  globalThis.fetch=async (_url,options)=>{
    const request=JSON.parse(options.body)
    calls.push(request)
    if(request.op==='memo'&&request.body.action==='archive') preview={owner:'owner',candidates:[],archived:[entry]}
    return {ok:true,json:async()=>({ok:true,value:request.op==='memo'?preview:snapshot})}
  }
  const render=()=>{index=0;return globalThis.__stewardInternals.PanelApp()}
  const nodes=(tree,predicate,out=[])=>{
    if(Array.isArray(tree)) tree.forEach(child=>nodes(child,predicate,out))
    else if(tree&&typeof tree==='object'){if(predicate(tree))out.push(tree);nodes(tree.children,predicate,out)}
    return out
  }
  const button=(tree,label)=>nodes(tree,n=>n.type==='button'&&n.children.includes(label))[0]
  render()
  store[0]=snapshot
  store[34]='summary'
  let tree=render()
  assert.ok(button(tree,'预览待清理记录'))
  await button(tree,'预览待清理记录').props.onClick()
  tree=render()
  const selection=nodes(tree,n=>n.props?.['aria-label']==='选择归档 17:00 定时巡查正常')[0]
  assert.equal(selection.props.checked,false)
  assert.equal(button(tree,'归档所选 0 条').props.disabled,true)
  selection.props.onChange({target:{checked:true}})
  tree=render()
  await button(tree,'归档所选 1 条').props.onClick()
  assert.deepEqual(calls.find(c=>c.body.action==='archive').body,{action:'archive',ids:['old'],owner:'owner'})
  tree=render()
  assert.ok(button(tree,'恢复'))
  const accessSlot=store.findIndex(v=>v?.mode==='owner'&&v?.sessionMode==='owner')
  assert.ok(accessSlot>=0)
  store[accessSlot]={mode:'viewer',sessionMode:'view',readOnly:true}
  tree=render()
  assert.equal(button(tree,'刷新预览'),undefined)
  store[accessSlot]={mode:'viewer',sessionMode:'write',readOnly:false}
  tree=render()
  assert.equal(button(tree,'刷新预览'),undefined)
})
