import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {captureDecisionCheckpoint, locallyReversible, decisionWaitMinutes, validDecisionWait} from '../dsh-steward/lib/decision.js'

test('clean real Git commit is captured without creating commits or touching dirty work',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'steward-decision-test-'))
  t.after(async()=>{assert.equal(path.dirname(dir),os.tmpdir());await fs.rm(dir,{recursive:true,force:true})})
  const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8',windowsHide:true}).trim()
  git('init','-q');await fs.writeFile(path.join(dir,'layout.txt'),'before');git('add','layout.txt')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','baseline')
  const ctx={get:()=>({list:async()=>({items:[{sessionId:'one',cwd:dir}]})})}
  const item={sessionId:'one'}
  const rollback=await captureDecisionCheckpoint(ctx,item)
  assert.equal(rollback.commit,git('rev-parse','HEAD'))
  assert.equal(git('show',rollback.commit+':layout.txt'),'before')
  await fs.writeFile(path.join(dir,'layout.txt'),'user edit')
  await assert.rejects(captureDecisionCheckpoint(ctx,item),/未提交修改/)
  assert.equal(await fs.readFile(path.join(dir,'layout.txt'),'utf8'),'user edit')
  assert.equal(git('rev-parse','HEAD'),rollback.commit)
})

test('safe options do not authorize unrelated actions',()=>{
  const item={kind:'question',context:'修改界面布局',questions:[{question:'选择布局',options:[{label:'紧凑'},{label:'宽松'}]}]}
  assert.equal(locallyReversible(item),true)
  assert.equal(locallyReversible({...item,context:'部署生产环境'}),false)
  assert.equal(locallyReversible({...item,delegated:true}),false)
  assert.equal(locallyReversible({...item,questions:[{...item.questions[0],intent:{kind:'approval'}}]}),false)
  assert.equal(locallyReversible({...item,questions:[{...item.questions[0],options:[{label:'紧凑'},{label:'发送'}]}]}),false)
  assert.equal(decisionWaitMinutes({}),60)
  for(const invalid of [0,1.5,10081,'10',null])assert.equal(validDecisionWait(invalid),false)
})
