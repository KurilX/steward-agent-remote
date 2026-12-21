import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { createAutoDigest } from '../dsh-steward/lib/autodigest.js'
import { createOps } from '../dsh-steward/lib/route.js'
import { createPlanner } from '../dsh-steward/lib/planner.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

function fixture() {
  const ledger = createLedgerStub({
    settings: { stewardId:'chief', autoDigest:{enabled:false} },
    watch: { project:{sessionId:'project'} },
  })
  const calls = []
  const ctx = createCtxStub({
    modelController: {catalog:async()=>({groups:[{id:'provider',models:['fast','medium','large'].map(id=>({id}))}]})},
    sessionController: {
      list:async()=>({items:[]}),
      projections:async()=>({values:{modelSelection:{next:{provider:'session',model:'default'}}}}),
    },
    sessionQuery: {observeSession:async()=>({events:[{type:'user/message',data:{content:'检查项目'}}]})},
    llm: {async *stream({provider,model,system}) {
      calls.push(provider+'/'+model)
      yield {type:'usage',usage:{inputTokens:10,outputTokens:5}}
      yield {type:'text-delta',text:system.includes('JSON') ?
        JSON.stringify({rows:[{sessionId:'project',situation:model}]}) : '目标：'+model}
    }},
  })
  const deps = {ledger,getCtx:()=>ctx,getStewardId:()=> 'chief',confirms:createConfirmsStub()}
  const { handle } = createOps(deps)
  const save = (kind,patch)=>handle('settings.generation',{kind,...patch})
  const choose = (kind,model)=>save(kind,{selection:model ? {provider:'provider',model} : null})
  return {ledger,handle,save,choose,calls,deps}
}

test('三种生成模型独立保存，手动生成遵循选择，时间线关闭后只保留摘录，按实际调用计量', async () => {
  const {ledger,handle,choose,save,calls,deps} = fixture()
  const first = await handle('snapshot',{})
  for (const [kind,model] of [['timeline','fast'],['outline','medium'],['summary','large']]) {
    assert.equal((await choose(kind,model)).ok,true)
  }
  const delta = await handle('snapshot',{since:first.value.cursor})
  assert.equal(delta.value.settings.generation.summary.selection.model,'large')
  assert.equal((await handle('outline.draft',{sessionId:'project'})).value.model,'medium')
  assert.equal((await handle('summary',{})).value.model,'large')
  const planner = createPlanner(deps)
  const run = async () => {
    for (const [type,content] of [['user/message','检查'],['assistant/message','完成'],['turn/end','']]) {
      planner.onEvent({id:'chief'},{type,data:{content}})
    }
    await settle()
  }
  await run()
  await save('timeline',{auto:false})
  await run()
  assert.equal(ledger.state.jobs.at(-1).note,'完成')
  assert.deepEqual(calls,['provider/medium','provider/large','provider/fast'])
  const usage = (await handle('detail',{sessionId:'chief'})).value.usage
  assert.deepEqual(usage.map(r=>[r.source,r.model,r.calls]),[['汇总','provider/large',1],['时间线','provider/fast',1]])
  assert.equal((await choose('outline','missing')).ok,false)
  assert.equal((await save('__proto__',{auto:true})).ok,false)
  assert.equal(ledger.state.settings.generation.outline.selection.model,'medium')
  await choose('outline',null)
  assert.equal((await handle('outline.draft',{sessionId:'project'})).value.model,'default')
})

test('旧联动开关关闭后可单独开启提纲或汇总，换模型时不复用旧汇总', async t => {
  const {handle,choose,save,calls,deps,ledger} = fixture()
  const digest = createAutoDigest(deps)
  t.after(()=>digest.dispose())
  const complete = async () => {
    digest.onSessionEvent({id:'project'},{type:'turn/end',data:{}})
    await settle()
    await digest.flush()
  }
  await choose('outline','fast')
  await choose('summary','large')
  assert.equal(digest.enabled(),false)
  await save('summary',{auto:true})
  await complete()
  await complete()
  assert.deepEqual(calls,['provider/large'])
  await choose('summary','medium')
  await complete()
  assert.equal(ledger.state.digest.summary.rows[0].situation,'medium')
  await save('summary',{auto:false})
  await save('outline',{auto:true})
  await complete()
  assert.deepEqual(calls,['provider/large','provider/medium','provider/fast'])
  await handle('settings.autoDigest',{enabled:false})
  assert.equal(digest.enabled(),false)
  assert.equal(ledger.state.settings.generation.outline.selection.model,'fast')
})
