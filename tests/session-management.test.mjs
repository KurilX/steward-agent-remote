import test from 'node:test'
import assert from 'node:assert/strict'
import {createOps} from '../dsh-steward/lib/route.js'
import {editMemo} from '../dsh-steward/lib/memo.js'
import {createLedgerStub, createConfirmsStub, createCtxStub} from './helpers.mjs'

test('DSH 原生改名覆盖本地别名，支持子会话并拒绝范围外目标', async () => {
  const ledger = createLedgerStub({watch:{root:{sessionId:'root',alias:'旧名'}}})
  const names = new Map()
  const services = {
    sessionController:{rename:async ({sessionId,title})=>names.set(sessionId,title)},
    sessionQuery:{readTitleSnapshot:async id=>({title:{title:names.get(id)}})},
    subagents:{listDescendants:async()=>[{id:'kid',kind:'child',name:'子代理'}]},
  }
  const ops = createOps({ledger,getCtx:()=>createCtxStub(services),confirms:createConfirmsStub()})
  const rename = sessionId=>ops.handle('session.rename',{sessionId,title:'  新标题  '})
  assert.equal((await rename('other')).ok,false)
  assert.equal((await rename('root')).value.rows[0].display,'新标题')
  assert.equal((await rename('kid')).value.rows[0].children[0].display,'新标题')
  assert.deepEqual([...names.keys()],['root','kid'])
})

test('不同会话可以使用同名待办和验收项，未分配事项独立', async () => {
  const ledger = createLedgerStub({settings:{stewardId:'chief'},watch:{a:{sessionId:'a'},b:{sessionId:'b'}}})
  for (const kind of ['todo','review']) {
    for (const sessionId of ['a','b',null,'a']) await editMemo(ledger,{action:'add',kind,sessionId,text:'核对'})
  }
  assert.equal(new Set(ledger.state.memos.map(m=>m.id)).size,6)
  await assert.rejects(editMemo(ledger,{action:'add',kind:'todo',sessionId:'unknown',text:'X'}))
})
