import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {createWorklog,worklogArguments} from '../dsh-steward/lib/worklog.js'
import {createWorklogStore,mondayAt,weekKey} from '../dsh-steward/lib/worklog-store.js'
import {createOps,createRoute} from '../dsh-steward/lib/route.js'
import {createLedgerStub,createConfirmsStub} from './helpers.mjs'

const K='2030-01-07', secret='WEEK_PRIVATE_SYNTHETIC_CANARY_3368A'
const OWNER={ownerHttp:true}, actor={by:'owner',channel:'panel'}
const dm={appId:'cli_worklog_fixture',openId:'ou_fixture',chatId:'oc_fixture',boundAt:'2030-01-01T00:02:00Z',domain:'feishu'}
const dmCtx={privateOwner:dm,worklogDm:true,routingId:'test-dm-unique-1'}
const weak={appId:dm.appId,domain:dm.domain,boundOpenId:dm.openId,boundChatId:dm.chatId,boundAt:dm.boundAt,enabled:true}
const add=(text,section='progress')=>({kind:'add',text,section})
const code=name=>({code:'steward/worklog-'+name})
async function fixture(t,extra={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'steward-worklog-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const now=()=>new Date('2030-01-10T02:00:00Z').valueOf()
  const ledger=createLedgerStub({settings:{stewardId:'root',feishu:{...weak}}});ledger.dir=dir
  const services={sessionQuery:{observeSession:async()=>({events:[],dispose(){}})},sessionController:{list:async()=>({items:[]}),prompt:async()=>({accepted:true})},
    agentDefaultModel:{currentSelection:()=>({provider:'fixture',model:'fake'})},...extra.services}
  const getCtx=()=>({get:n=>services[n]})
  const args={ledger,getCtx,getStewardId:()=>ledger.state.settings.stewardId,now,...extra.config}
  const worklog=createWorklog(args)
  t.after(()=>worklog.dispose())
  const deps={...args,confirms:createConfirmsStub(),logger:{records:[{message:'unrelated synthetic line'}]},worklog}
  const ops=createOps(deps)
  let fetchHandler
  services.connection={fetch:{register:r=>{fetchHandler=r.fetch}}}
  createRoute({...deps,ops})()
  const http=(op,body)=>fetchHandler(new Request('http://localhost/api/steward',{method:'POST',
    body:JSON.stringify({op,body})})).then(r=>r.json())
  const get=async(key=K)=>(await http('worklog.get',{key})).value
  const edit=(change,baseRev=0,operationId='manual-fixture-'+baseRev)=>http('worklog.edit',{key:K,change,baseRev,operationId})
  const propose=async(instruction,id='proposal-fixture-1',key=K)=>{
    const ret=await http('worklog.propose',{key,instruction,requestId:id})
    if(!ret.ok)return ret
    await worklog.settled(ret.value.id)
    return http('worklog.inspect',{id:ret.value.id})
  }
  return {dir,ledger,ops,worklog,get,edit,propose,http,args,services,now,fetchHandler}
}

test('W01/M1 owner route: empty read without files, add/edit/delete/archive by week, undo latest in order, restart',async t=>{
  const f=await fixture(t)
  assert.equal((await f.get()).revision,0);assert.deepEqual(await fs.readdir(f.dir),[])
  const first=await f.edit(add('首轮回归。\n换行保留'));assert.equal(first.ok,true,JSON.stringify(first))
  const id=first.value.entryId
  assert.equal((await f.edit({kind:'edit',id,section:'blocked',text:'待复测'},1)).ok,true)
  assert.equal((await f.edit({kind:'delete',id},2)).ok,true)
  assert.deepEqual((await f.get()).entries,[])
  const undo=async ()=>{const w=await f.get(); return f.http('worklog.undo',{key:K,baseRev:w.revision,operationId:'undo-test-'+w.revision,changeId:w.undoId})}
  assert.equal((await undo()).ok,true)
  assert.deepEqual((await f.get()).entries.map(x=>[x.id,x.section,x.text]),[[id,'blocked','待复测']])
  assert.equal((await undo()).ok,true)
  assert.equal((await f.get()).entries[0].text,'首轮回归。\n换行保留')
  const reloaded=createWorklog(f.args)
  try{
    const result=await reloaded.handle('worklog.get',{key:K},{channel:'panel'})
    assert.equal(result.revision,5);assert.equal(result.entries[0].id,id);assert.equal(result.history[0].kind,'undo')
    assert.deepEqual((await reloaded.handle('worklog.get',{key:'2030-01-14'},{channel:'panel'})).entries,[])
    assert.deepEqual((await reloaded.handle('worklog.get',{key:'2029-12-31'},{channel:'panel'})).entries,[])
  }finally{reloaded.dispose()}
})

test('W02/M1 date owner IANA zone, ISO boundary and DST, historical keys do not move',async t=>{
  assert.equal(mondayAt(new Date('2030-01-07T02:00Z'),'Asia/Shanghai'),'2030-01-07')
  assert.equal(mondayAt(new Date('2030-01-07T02:00Z'),'America/New_York'),'2029-12-31')
  assert.equal(mondayAt(new Date('2026-03-09T03:59Z'),'America/New_York'),'2026-03-02')
  assert.equal(mondayAt(new Date('2026-03-09T04:00Z'),'America/New_York'),'2026-03-09')
  assert.throws(()=>weekKey('../ledger'),code('week'))
  assert.throws(()=>weekKey('2030-02-30'),code('week'))
  const f=await fixture(t,{config:{now:()=>Date.parse('2030-01-07T02:00Z')}})
  assert.equal((await f.http('worklog.zone',{zone:'Asia/Shanghai'})).ok,true)
  assert.equal((await f.edit(add('时区变更不搬动'))).ok,true)
  assert.equal((await f.http('worklog.zone',{zone:'America/New_York'})).ok,true)
  assert.equal((await f.http('worklog.get',{})).value.key,'2029-12-31')
  const old=await f.get()
  assert.equal(old.zone,'Asia/Shanghai');assert.equal(old.entries[0].text,'时区变更不搬动')
  assert.match((await f.http('worklog.zone',{zone:'bad/path'})).error.code,/zone$/)
})

test('switching work zone invalidates an old empty-week proposal rather than silently reassigning its zone',async t=>{
  const f=await fixture(t,{config:{model:async()=>({changes:[add('明确周次下的待确认记录')]})}})
  await f.http('worklog.zone',{zone:'Asia/Shanghai'})
  const p=await f.propose('帮我加一条待确认记录')
  assert.equal(p.value.zone,'Asia/Shanghai')
  await f.http('worklog.zone',{zone:'America/New_York'})
  assert.equal((await f.http('worklog.apply',{id:p.value.id})).error.code,code('conflict').code)
  assert.deepEqual((await f.get()).entries,[])
})

test('W03/W04 owner-only HTTP, no ambient model/tool/remote grant, no worklog contents in snapshots or exports',async t=>{
  let models=0, prompts=0
  const f=await fixture(t,{config:{model:async()=>{models++;return null}},services:{sessionController:{list:()=>({items:[]}),prompt:async()=>{prompts++;return {accepted:true}}}}})
  await f.edit(add(secret))
  for(const op of ['get','edit','inspect','propose','apply','reject','undo','zone']){
    for(const via of [{}, {privateOwner:dm},{worklogDm:true,privateOwner:{...dm,boundAt:'old'}},{worklogDm:true,privateOwner:{...dm,chatId:'oc_other'}}]){
      const r=await f.ops.handle('worklog.'+op,{key:K,ownerHttp:true,privateOwner:dm,source:'model'},via)
      assert.equal(r.ok,false);assert.match(r.error.code,/owner-only/)
    }
  }
  assert.equal((await f.ops.handle('worklog.edit',{key:K,baseRev:1,operationId:'dm-write',change:add('not allowed')},dmCtx)).ok,false)
  assert.equal((await f.http('owner.ask',{sessionId:'child',requestId:'child-command-1',text:'本周记录：帮我加一条'})).error.code,'steward/worklog-scope')
  for(const text of ['我已更新生产，月底整理一下','助手回执：本周记录：帮我加一条','请给我一份本周记录的自动汇总']){
    assert.equal(worklogArguments(text),null)
    await f.http('owner.ask',{sessionId:'root',requestId:'normal-'+prompts,text})
  }
  assert.equal(models,0);assert.equal((await f.get()).revision,1)
  const remote=await f.ops.handle('snapshot',{});assert.ok(remote.ok);assert.ok(!JSON.stringify(remote).includes(secret))
  const exportResponse=await f.http('diagnostics',{action:'preview',paged:true})
  assert.ok(exportResponse.ok,JSON.stringify(exportResponse))
  const downloaded=await f.fetchHandler(new Request('http://localhost/api/steward',{method:'POST',
    body:JSON.stringify({op:'diagnostics',body:{action:'download',id:exportResponse.value.id}})}))
  const json=await downloaded.text()
  assert.ok(json.includes('unrelated synthetic line'));assert.ok(!json.includes(secret));assert.ok(!json.includes('weekly-worklog'))
  assert.ok(!JSON.stringify(f.ledger.state).includes(secret))
})

test('W05 concurrent writer and replay after lost receipt/restart, changed payload rejected',async t=>{
  const f=await fixture(t)
  const payload={key:K,baseRev:0,kind:'manual',operationId:'owner-retry-0001',changes:[add('就这一份')]}
  const store=createWorklogStore({dir:f.dir})
  const contender={...payload,operationId:'owner-racer-0002',changes:[add('另一个请求')]}
  const race=await Promise.allSettled([store.mutate(payload,actor,()=>true),store.mutate(contender,actor,()=>true)])
  assert.equal(race[0].status,'fulfilled');assert.equal(race[1].reason.code,code('conflict').code)
  const reopened=createWorklogStore({dir:f.dir})
  const result=await reopened.mutate(payload,actor,()=>true)
  assert.equal(result.replayed,true);assert.equal(result.revision,1);assert.equal(result.entryId,race[0].value.entryId)
  assert.deepEqual((await f.get()).entries.map(x=>x.text),['就这一份'])
  await assert.rejects(reopened.mutate({...payload,changes:[add('偷换内容')]},actor,()=>true),code('replay'))
})

test('W06/M2 scope and approved apply with replay; stale diff does not overwrite manual work',async t=>{
  let calls=0
  const f=await fixture(t,{config:{model:async({kind,entries,instruction})=>{
    calls++;assert.equal(kind,'edit');assert.equal(entries.length,1);assert.ok(!JSON.stringify(entries).includes(secret))
    return {changes:[{kind,id:entries[0].id,section:'next',text:instruction.includes('第二')?'第二轮':'第一轮'}]}
  }}})
  await f.edit(add('待复测安卓'),0)
  await f.edit(add(secret),1)
  const p=await f.propose('把「待复测安卓」改成已复测')
  assert.equal(p.value.state,'pending');assert.equal(p.value.diff[0].before.text,'待复测安卓')
  assert.equal((await f.get()).revision,2)
  assert.equal((await f.ops.handle('worklog.apply',{id:p.value.id},dmCtx)).error.code,code('expired').code)
  const edit=await f.edit(add('同时手记'),2);assert.ok(edit.ok)
  const stale=await f.http('worklog.apply',{id:p.value.id})
  assert.equal(stale.error.code,code('conflict').code)
  assert.equal((await f.get()).revision,3)
  const fresh=await f.propose('把「待复测安卓」改成第二轮','proposal-fixture-2')
  const [ok,replay]=await Promise.all([f.http('worklog.apply',{id:fresh.value.id}),f.http('worklog.apply',{id:fresh.value.id})])
  assert.ok(ok.ok&&replay.ok);assert.equal(replay.value.replayed,true)
  const weekly=await f.get()
  assert.equal(weekly.revision,4);assert.equal(weekly.entries.find(e=>e.section==='next').text,'第二轮');assert.equal(weekly.history[0].channel,'panel')
  assert.equal(calls,2)
})

test('W10 verbatim additions and explicit multiline replacements preserve data, not a model prompt',async t=>{
  let modelCalls=0
  const f=await fixture(t,{config:{model:async()=>{modelCalls++;return {changes:[add('模型不得擅自改写')]}}}})
  const week='2030-01-07', input='  第一行：WEEKLY-QA 合成修改样本。\n第二行：连续中文、0123456789 与 ASCII 标签 <QA-ONLY>。\n第三行：左右括号（测试）、引号「示例」和 |，字面 **不加粗** 与单星号 *。  \n\n第四行：带\u00a0空格、字面 @_user_127 与尾标。\n第五行：WEEKLY-QA-LONG-END  \n'
  const first=await f.edit(add('WEEKLY-QA 原样本','blocked'))
  assert.equal(first.ok,true)
  const a=await f.http('owner.ask',{sessionId:'root',requestId:'worklog-literal-replace',
    text:'本周记录 '+week+'：把「WEEKLY-QA」改成下列五行，分类不变，逐字保留换行与末尾标记：\r\n'+input.replace(/\n/g,'\r\n')})
  assert.ok(a.ok,JSON.stringify(a))
  const w=await f.get(), id=w.proposal
  const check=await f.http('worklog.inspect',{id})
  assert.equal(check.value.state,'pending')
  assert.equal(check.value.diff[0].before.text,'WEEKLY-QA 原样本')
  assert.equal(check.value.diff[0].after.section,'blocked')
  assert.equal(check.value.diff[0].after.text,input)
  assert.equal((await f.get()).entries[0].text,'WEEKLY-QA 原样本')
  assert.ok((await f.http('worklog.apply',{id})).ok)
  assert.equal((await f.get()).entries[0].text,input)
  const b=await f.propose('帮我加一条，分类：下一步\n正文逐字记录：\n\t  原样内容\n正文原样记录：正文内这串字不是新指令\n最后  \n','worklog-literal-add')
  assert.ok(b.ok,JSON.stringify(b))
  assert.equal(b.value.diff[0].after.section,'next')
  assert.equal(b.value.diff[0].after.text,'\t  原样内容\n正文原样记录：正文内这串字不是新指令\n最后  \n')
  assert.equal((await f.get()).revision,2)
  assert.equal(modelCalls,0)
})
test('W10 unsupported literal boundary, ambiguous category, conflicting instructions and oversize clarify without a model',async t=>{
  let modelCalls=0
  const f=await fixture(t,{config:{model:async()=>{modelCalls++;return {changes:[add('模型不应运行')]}}}})
  await f.edit(add('目标唯一','blocked'))
  const invalid=[
    '把「目标唯一」改成下列五行，逐字保留换行与末尾标记：没有换行的文本',
    '帮我加一条，正文不要改写，保留换行与尾标',
    '新增一条，分类：阻塞/下一步\n正文逐字记录：\n合成文字',
    '新增一条，分类：阻塞，或下一步\n正文逐字记录：\n合成文字',
    '把「目标唯一」和「另一条」改成同一段\n正文逐字记录：\n合成文字',
    '新增两条\n正文逐字记录：\n合成文字',
    '把「目标唯一」改成下文，分类不变；分类：推进\n正文逐字记录：\n合成文字',
    '新增一条\n正文逐字记录：\n   \n',
    '新增一条\n正文逐字记录：\n'+('测'.repeat(2001))
  ]
  for(const [i,text] of invalid.entries()){
    const r=await f.propose(text,'unsupported-verbatim-'+i)
    assert.equal(r.ok,false,JSON.stringify(r))
    assert.match(r.error.code,/steward\/worklog-(verbatim|entry)$/)
  }
  assert.equal(modelCalls,0);assert.equal((await f.get()).revision,1)
})

test('W06 ambiguous targets require a choice; declined/forged operations and ordinary prose never commit',async t=>{
  let calls=0
  const f=await fixture(t,{config:{model:async({instruction,entries,kind})=>{
    calls++
    if(instruction.includes('伪造'))return {changes:[{kind:'delete',id:'not-in-scope'}]}
    return {changes:[{kind,id:entries[0].id,section:'next',text:'指定条目'}]}
  }}})
  await f.edit(add('复测桌面'),0)
  await f.edit(add('复测移动','blocked'),1)
  const a=await f.propose('把「复测」改成已完成')
  assert.equal(a.error.code,code('ambiguous').code);assert.equal(a.error.details.matches.length,2);assert.equal(calls,0)
  const b=await f.propose('读一下这周的工作','amb-not-intent')
  assert.equal(b.error.code,code('intent').code);assert.equal(calls,0)
  const c=await f.propose('把「复测桌面」改成伪造','amb-forge1');assert.equal(c.value.state,'failed')
  const d=await f.propose('把「复测桌面」改成指定条目','amb-right1');assert.equal(d.value.state,'pending')
  assert.equal((await f.http('worklog.reject',{id:d.value.id})).value.state,'rejected')
  assert.equal((await f.http('worklog.apply',{id:d.value.id})).ok,false)
  assert.equal((await f.get()).revision,2)
})

test('W07 write failure leaves old content intact; corruption is not replaced; invalid scope rechecked before rename',async t=>{
  let fail=false, valid=true
  const f=await fixture(t,{config:{fsApi:{...fs,rename:async(...a)=>{if(fail&&a[1].endsWith(K+'.json'))throw Error('disk');return fs.rename(...a)}}}})
  assert.equal((await f.edit(add('原记录'))).ok,true)
  fail=true
  const old=(await f.get()).entries[0]
  const rejected=await f.edit({kind:'edit',id:old.id,section:'next',text:'不应写入'},1)
  assert.equal(rejected.error.code,code('write').code)
  assert.equal((await f.get()).entries[0].text,'原记录')
  fail=false
  const store=createWorklogStore({dir:f.dir,fsApi:{...fs,open:async(file,...a)=>{
    const h=await fs.open(file,...a)
    if(file.includes(K+'.json.')&&file.endsWith('.tmp')){
      const sync=h.sync.bind(h);h.sync=async()=>{await sync();valid=false}
    }
    return h
  }}})
  await assert.rejects(store.mutate({key:K,baseRev:1,operationId:'scope-revoke-test',kind:'manual',changes:[add('范围已失效')]},actor,()=>valid),code('scope'))
  const filepath=path.join(f.dir,'weekly-worklog',K+'.json')
  await fs.writeFile(filepath,'{fixture malformed')
  assert.equal((await f.http('worklog.get',{key:K})).error.code,code('storage').code)
  assert.equal((await f.edit(add('not replacing'),1)).error.code,code('storage').code)
  assert.equal(await fs.readFile(filepath,'utf8'),'{fixture malformed')
})

test('owner ask command returns ticket before LLM, even if model times out or errors; no automatic write',async t=>{
  let done, count=0
  const f=await fixture(t,{config:{modelTimeoutMs:30,model:async()=>{count++;return new Promise(r=>done=r)}}})
  const result=await f.http('owner.ask',{sessionId:'root',requestId:'async-model-1',text:'本周记录 '+K+'：帮我加一条回归'})
  assert.equal(result.value.worklog,true);assert.equal(result.value.worklogKey,K)
  const id=(await f.get()).proposal
  assert.equal((await f.http('worklog.inspect',{id})).value.state,'drafting')
  await f.worklog.settled(id)
  assert.equal((await f.http('worklog.inspect',{id})).value.state,'failed')
  done({changes:[add('超时后的数据')]})
  assert.equal((await f.get()).revision,0);assert.equal(count,1)
})

test('M2 real model adapter contract with fake stream: target only, finish required, no model tools',async t=>{
  let selection=null,rawFinish='stop'
  const f=await fixture(t,{services:{llm:{async *stream(opts){
    selection=opts
    yield {type:'text-delta',text:JSON.stringify({changes:[add('合成结果')]})}
    yield {type:'finish',reason:{kind:rawFinish}}
  }}}})
  const p=await f.propose('帮我加一条合成结果')
  assert.equal(p.value.state,'pending');assert.equal(selection.provider,'fixture');assert.equal(selection.tools,undefined)
  const material=JSON.parse(selection.messages[0].content[0].text)
  assert.deepEqual(material,{ownerInstruction:'帮我加一条合成结果',selectedEntries:[],week:K})
  rawFinish='max-tokens'
  assert.equal((await f.propose('帮我加一条被截断','truncation-test-2')).value.state,'failed')
  assert.equal((await f.get()).revision,0)
});

test('strict token expiry and binding generation change invalidate pending approvals',async t=>{
  let now=Date.parse('2030-01-10T00:00:00Z')
  const f=await fixture(t,{config:{now:()=>now,model:async()=>({changes:[add('绑定专用记录')]})}})
  const start=await f.ops.handle('worklog.propose',{key:K,instruction:'帮我加一条绑定专用记录'},dmCtx)
  await f.worklog.settled(start.value.id)
  await f.ledger.mutate(s=>{s.settings.feishu.boundAt='2030-01-10T00:00:30Z'})
  assert.equal((await f.ops.handle('worklog.apply',{id:start.value.id},dmCtx)).ok,false)
  const rebound={...dmCtx,privateOwner:{...dm,boundAt:f.ledger.state.settings.feishu.boundAt}}
  assert.equal((await f.ops.handle('worklog.apply',{id:start.value.id},rebound)).error.code,code('expired').code)
  const second=await f.ops.handle('worklog.propose',{key:K,instruction:'帮我加一条绑定专用记录'},rebound)
  await f.worklog.settled(second.value.id);now+=16*60000
  assert.equal((await f.ops.handle('worklog.apply',{id:second.value.id},rebound)).error.code,code('expired').code)
  assert.equal((await f.get()).revision,0)
})
