import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { createPlanner, agenda } from '../dsh-steward/lib/planner.js'

import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

test('日程变化进入增量快照，私发仅使用宿主有效链接', async () => {
  const ledger = createLedgerStub({settings:{stewardId:'chief'}})
  const getCtx = () => createCtxStub({
    sessionController: { list:async()=>({items:[]}), state:async()=>null, projections:async()=>({values:{}}) },
    liveshareShares:{list:async()=>({shares:[{shareId:'valid',sessionId:'chief',sessionMode:'view',link:'https://example.org/real'}]})},
  })
  const planner = createPlanner({ledger, getCtx})
  const sent = []
  const ops = createOps({ledger,getCtx,planner,confirms:createConfirmsStub(),getStewardId:()=> 'chief',
    feishu:{status:()=>({}),pushLink:async(...args)=>sent.push(args)}})
  const first = await ops.handle('snapshot',{})
  assert.ok(first.ok)
  const result = await ops.handle('plan',{action:'add',text:'跟进',at:Date.now()+60000},{ownerHttp:true})
  assert.ok(result.ok)
  const next = await ops.handle('snapshot',{since:first.value.cursor})
  assert.equal(next.value.jobs[0].text,'跟进')
  assert.equal(next.value.rows,undefined)
  assert.equal((await ops.handle('feishu.link',{shareId:'missing'})).ok,false)
  assert.equal((await ops.handle('feishu.link',{shareId:'valid',link:'https://example.org/other'})).ok,true)
  assert.deepEqual(sent,[['https://example.org/real','view']])
})

function fixture() {
  const data = { settings: { stewardId: 'chief' }, jobs: [] }
  const calls = []
  const models = []
  const services = {
    sessionController: { projections: async () => ({ values: { modelSelection: { provider: 'p', model: 'm' } } }) },
    llm: { async *stream(options) { models.push(options); yield { type: 'text-delta', text: '整理 → 生成报告' } } },
  }
  const planner = createPlanner({
    ledger: { snapshot: () => data, mutate: async fn => fn(data) },
    getCtx: () => ({ get: key => services[key] }),
    submit: async (job,authorized) => { assert.ok(authorized());calls.push({body:{requestId:job.id,text:job.text}});return { ok: true } },
  })
  const emit = (type, data) => planner.onEvent({id:'chief'}, {type, data})
  return { data, calls, models, services, planner, emit }
}

test('定时派发只提交一次，按 rpcId 关联事件，复用管家模型生成时间线', async () => {
  const { planner, data, calls, models, emit } = fixture()
  const { id } = await planner.command({ action:'add', text:'整理报告', at:Date.now()+50000 })
  planner.tick()
  assert.equal(calls.length,0)
  data.jobs[0].at = Date.now()-1
  planner.tick()
  planner.tick()
  await settle()
  assert.equal(calls.length,1)
  assert.equal(calls[0].body.requestId,id)
  emit('user/message',{source:{rpcId:id}})
  emit('tool/call',{name:'write'})
  emit('assistant/message',{message:{content:[{type:'text',text:'报告已生成'}]}})
  emit('turn/end',{reason:{kind:'completed'}})
  await settle()
  assert.equal(models[0].model,'m')
  assert.match(models[0].messages[0].content[0].text,/报告已生成/)
  assert.equal(agenda(data)[0].note,'整理 → 生成报告')
  assert.equal(data.jobs.length,1)
})

test('过期、取消、切换管家都不能误派单', async () => {
  const { planner, data, calls } = fixture()
  await assert.rejects(planner.command({action:'add',text:'x',at:1}))
  const {id} = await planner.command({action:'add',text:'x',at:Date.now()+50000})
  data.settings.stewardId='other'
  assert.deepEqual(agenda(data),[])
  await assert.rejects(planner.command({action:'run',id}))
  data.settings.stewardId='chief'
  await planner.command({action:'cancel',id})
  await assert.rejects(planner.command({action:'run',id}))
  assert.equal(calls.length,0)
})

test('普通对话也记录，模型不可用时保留回复，重启不重复发送已提交项', async () => {
  const { planner, data, calls, emit, services } = fixture()
  services.llm=null
  emit('user/message',{content:'写报告'})
  emit('assistant/message',{content:'报告草稿'})
  emit('turn/end',{})
  await settle()
  assert.match(data.jobs[0].note,/报告草稿/)
  await planner.command({action:'add',text:'新任务'})
  const stop=planner.start()
  planner.tick()
  stop()
  assert.equal(data.jobs[1].status,'unknown')
  assert.equal(calls.length,1)
})

test('注入与子任务返回不建时间线，保留混合消息正文，过滤旧截断记录', async () => {
  const {data, emit, models} = fixture()
  const injection = '<system-reminder>私有上下文</system-reminder>'
  emit('user/message', {content:injection})
  emit('turn/end', {})
  assert.equal(data.jobs.length,0)
  emit('user/message', {content:injection+'用户任务'})
  emit('user/message', {content:injection})
  emit('assistant/message', {content:injection+'已处理'})
  emit('turn/end', {})
  await settle()
  assert.equal(models.length,1)
  assert.doesNotMatch(JSON.stringify(models),/私有上下文/)
  data.jobs.push({sessionId:'chief', text:'<system-reminder>私有上下文'})
  assert.deepEqual(agenda(data).map(j=>j.text),['用户任务'])
})
