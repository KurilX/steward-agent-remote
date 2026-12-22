import test from 'node:test'
import assert from 'node:assert/strict'
import { summarySignals } from '../dsh-steward/lib/summary-signals.js'
import { captureReviews } from '../dsh-steward/lib/memo.js'

const item={sessionId:'mixed',materialText:'已交付 preview.html v1。请在窄屏点击保存。'}
const delivery={status:'delivered',requiresHuman:true,artifact:'preview.html',version:'v1',check:'请在窄屏点击保存',evidence:'已交付 preview.html v1'}
test('交付记录必须有可定位产物、已交付证据和实际人工操作，全部可溯源',()=>{
  assert.deepEqual(summarySignals({delivery},item).delivery,delivery)
  for(const patch of [{requiresHuman:false},{status:'building'},{check:'请在服务器验收'},{artifact:'other.html'},{version:'latest'},{evidence:'已构建 zip'}])
    assert.equal(summarySignals({delivery:{...delivery,...patch}},item).delivery,null)
  assert.equal(summarySignals({acceptance:'每小时检查健康报告'},item).acceptance,'无')
})

test('实际日志场景：同一会话 17–21 点正常、22 点发现登录异常，不生成六条验收；该会话随后仍可交付',()=>{
  const state={settings:{stewardId:'owner'},watch:{mixed:{}},digest:{},memos:[]}
  const update=row=>{state.digest.summary={rows:[{sessionId:'mixed',...row}]};captureReviews(state)}
  for(let hour=17;hour<=22;hour++){
    const evidence=hour===22?'登录探测异常':'健康检查通过'
    const signal={status:hour===22?'anomaly':'healthy',issueKey:'login-probe',severity:'warning',evidence}
    const row=summarySignals({patrol:signal,acceptance:hour+'点报告请验收'},{materialText:hour+'点 '+evidence})
    assert.equal(row.patrol.status,signal.status)
    update(row)
  }
  assert.equal(state.memos.length,0)
  update(summarySignals({delivery},item))
  assert.equal(state.memos.length,1)
  state.memos[0].doneAt=42
  update({delivery:{...delivery,check:'请在窄屏点击保存并刷新'}})
  assert.equal(state.memos.length,1)
  assert.equal(state.memos[0].doneAt,42)
  update({delivery:{...delivery,version:'v2'}})
  assert.equal(state.memos.length,2)
})

test('没有证据或待处理信号时不得静默为健康；普通会话不是巡查',()=>{
  const patrol={status:'healthy',evidence:'全部健康'}
  assert.equal(summarySignals({patrol},{materialText:'尚无反馈'}).patrol.status,'unknown')
  assert.equal(summarySignals({patrol},{materialText:'全部健康',pendingQuestions:1}).patrol.status,'unknown')
  assert.equal(summarySignals({},item).patrol,null)
})
