import test from 'node:test'
import assert from 'node:assert/strict'
import { createAutoNotify } from '../dsh-steward/lib/notify.js'
import { recordPatrol, patrolAgenda, scheduledSource } from '../dsh-steward/lib/patrol.js'
import { createLedgerStub } from './helpers.mjs'

const owner='owner', sessionId='watched'
const base=()=>createLedgerStub({settings:{stewardId:owner,
  generation:{summary:{selection:{provider:'mock',model:'mock'}}}},watch:{[sessionId]:{sessionId,alias:'巡查会话'}}})
const healthy={status:'healthy',issueKey:'',severity:'info',detail:'正常',evidence:'登录探测通过'}
const anomaly={status:'anomaly',issueKey:'login-probe',severity:'warning',detail:'登录探测失败',evidence:'登录探测失败'}
const recovered={...anomaly,status:'recovered',severity:'info',detail:'登录探测恢复',evidence:'登录探测恢复'}

test('巡查异常只更新稳定问题，恶化与恢复有状态，重放不复活',()=>{
  const s=base().state
  const item={sessionId,schedule:'hourly',title:'测试'}
  const run=(id,signal,at)=>recordPatrol(s,{...item,runId:id},signal,at)
  assert.equal(run('0',healthy,1).healthy,true)
  assert.equal(s.patrolIncidents,undefined)
  assert.equal(run('1',anomaly,2).transition,true)
  assert.equal(run('2',anomaly,3).transition,false)
  assert.equal(s.patrolIncidents.length,1)
  assert.equal(s.patrolIncidents[0].count,2)
  assert.equal(run('3',{...anomaly,severity:'critical'},4).transition,true)
  assert.equal(run('4',healthy,5).healthy,true)
  assert.equal(s.patrolIncidents[0].status,'anomaly','没有明确恢复不能关闭异常')
  assert.equal(run('5',recovered,6).transition,true)
  assert.equal(run('2',anomaly,7).replayed,true)
  assert.equal(patrolAgenda(s)[0].patrolStatus,'recovered')
  assert.equal(run('6',anomaly,8).transition,true)
  assert.equal(s.patrolIncidents.length,1)
  assert.equal(run('7',{...anomaly,issueKey:'other'},9).transition,true)
  assert.equal(s.patrolIncidents.length,2)
  s.settings.stewardId='other-owner'
  assert.deepEqual(patrolAgenda(s),[])
})

test('真实定时回合：正常静默、异常去重、恢复、人工回合照常通知、配置每轮推送',async()=>{
  const ledger=base()
  let row={patrol:healthy,delivery:null,decisions:'无'}
  let modelFailure=false
  const model={stream:async function* () {
    if(modelFailure) throw Error('mock model unavailable')
    yield {type:'text-delta',text:JSON.stringify({rows:[{sessionId,situation:'巡查',...row}]})}
    yield {type:'finish',reason:'stop'}
  }}
  const pushes=[], changes=[]
  const ctx={get:k=>k==='llm'?model:k==='sessionController'?{state:async()=>({}),projections:async()=>({values:{}})}:null}
  const notify=createAutoNotify({getCtx:()=>ctx,ledger,pushCompletions:async items=>pushes.push(items),pushPatrol:async r=>changes.push({transition:r.transition,status:r.incident.status,count:r.incident.count})})
  const run=async (n,reply,kind='schedule',mixed=false)=>{
    if (mixed) notify.onSessionEvent({id:sessionId},{type:'user/message',data:{source:{kind:'user'},content:'人工指令'}})
    notify.onSessionEvent({id:sessionId},{type:'user/message',data:{source:{kind,taskId:'hourly',rpcId:'run-'+n},content:'定时检查登录'},time:n*100})
    notify.onSessionEvent({id:sessionId},{type:'assistant/message',data:{content:reply}})
    notify.onSessionEvent({id:sessionId},{type:'turn/end',data:{turn:n,reason:'completed'},time:n*100+2})
    await notify.flush()
  }
  try {
    await run(1,healthy.evidence)
    assert.equal(pushes.length,0)
    assert.equal(changes.length,0)
    assert.equal(ledger.state.completions.length,1)
    row={...row,patrol:anomaly}
    await run(2,anomaly.evidence)
    await run(3,anomaly.evidence)
    assert.deepEqual(changes,[{transition:true,status:'anomaly',count:1},{transition:false,status:'anomaly',count:2}])
    assert.equal(pushes.length,0)
    row={...row,patrol:recovered}
    await run(4,recovered.evidence)
    assert.equal(changes.at(-1).status,'recovered')
    await run(5,'人工发的，不是巡查','user')
    assert.equal(pushes.length,1)
    row={...row,patrol:healthy}
    ledger.state.settings.patrolNotify='all'
    await run(6,healthy.evidence)
    assert.equal(pushes.length,2)
    ledger.state.settings.patrolNotify='exceptions'
    await run(7,'异常证据在被截断的开头'+ '甲'.repeat(8100)+healthy.evidence)
    assert.equal(changes.at(-1).status,'unknown','截断报告不能按正常静默')
    modelFailure=true
    await run(8,'没有可可信的分类')
    assert.equal(changes.at(-1).status,'unknown')
    assert.equal(patrolAgenda(ledger.state).some(j=>j.patrolStatus==='unknown'),true)
    modelFailure=false
    await run(9,healthy.evidence,'schedule',true)
    assert.equal(pushes.length,3,'混合人工/定时回合不能静默')
  } finally { notify.dispose() }
})
test('只能由实际来源识别定时回合，普通会话文字不可伪造来源',()=>{
  assert.equal(scheduledSource({source:{kind:'user',taskId:'x'},content:'定时任务'}),null)
  assert.equal(scheduledSource({source:{kind:'schedule',taskId:'x'}}),'x')
})
