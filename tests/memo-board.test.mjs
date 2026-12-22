import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {createLedger} from '../dsh-steward/lib/ledger.js'
import {editMemo,memos} from '../dsh-steward/lib/memo.js'
import {buildOverviewHtml} from '../dsh-steward/lib/overview.js'
import {createTools} from '../dsh-steward/lib/tools.js'

test('汇总原样保留，验收去重并持久化，管家可添加不能勾选', async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'steward-memo-'))
  const old = process.env.DSH_HOME
  process.env.DSH_HOME=root
  t.after(()=>{
    if (old===undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME=old
    fs.rmSync(root,{force:true,recursive:true})
  })
  const ledger=createLedger()
  const summary={rows:[{sessionId:'s',display:'移动端',delivery:{status:'delivered',requiresHuman:true,artifact:'mobile.html',version:'v1',check:'检查 360px 布局。',evidence:'已交付 mobile.html'}},{sessionId:'owner',acceptance:'无'}]}
  await ledger.mutate(s=>{
    s.settings.stewardId='owner'
    s.watch.s={sessionId:'s'}
    s.digest.summary=structuredClone(summary)
  })
  assert.equal(memos(ledger.snapshot()).length,1)
  const item=memos(ledger.snapshot())[0]
  await assert.rejects(editMemo(ledger,{action:'check',id:item.id,done:true},'管家'))
  await editMemo(ledger,{action:'check',id:item.id,done:true})
  await ledger.mutate(s=>{s.digest.summary=structuredClone(summary)})
  const fresh=createLedger()
  assert.equal(memos(fresh.snapshot()).length,1)
  assert.ok(memos(fresh.snapshot())[0].doneAt)
  assert.deepEqual(fresh.snapshot().digest.summary,summary)
  await editMemo(fresh,{action:'check',id:item.id,done:false})
  assert.equal(memos(fresh.snapshot())[0].doneAt,null)
  const tools=[]
  createTools({ledger:fresh,getStewardId:()=> 'owner',getCtx:()=>({tools:{register:d=>tools.push(d)}})})
  const tool=tools.find(d=>d.name==='steward_memo')
  await tool.execute({action:'add',kind:'todo',text:'检查导出图'})
  await tool.execute({action:'add',kind:'todo',text:'检查导出图'})
  assert.equal(memos(fresh.snapshot()).length,2)
  await fresh.mutate(s=>{s.settings.stewardId='other'})
  assert.equal(memos(fresh.snapshot()).length,0)
  await assert.rejects(editMemo(fresh,{action:'check',id:item.id,done:true}))
})

test('总览与海报包含思维导图、两种清单、时间线和排班，转义用户文本',()=>{
  for (const poster of [true,false]) {
    const html=buildOverviewHtml([{display:'项目一',children:[{label:'子任务一'}],status:'working'}],{poster,
      memos:[{kind:'todo',text:'备忘事项'},{kind:'review',text:'验收项目'},{kind:'todo',text:'已勾选事项',doneAt:1}],
      jobs:[{status:'done',end:123,text:'任务<script>',note:'回归通过'},{status:'planned',at:200,text:'下次排班'}]})
    for (const s of ['项目思维导图','项目一','子任务一','备忘事项','验收项目','工作时间线','回归通过','下次排班','&lt;script&gt;']) assert.ok(html.includes(s),s)
    assert.doesNotMatch(html,/已勾选事项|<script>/)
  }
})
