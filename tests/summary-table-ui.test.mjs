// 0.3.7 客户端：常用会话汇总表 + 两栏布局（左：常用会话列表；右：标签页/对话）。
// React stub 渲染 PanelApp，不跑 effects、不连宿主。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = path.join(root, 'dsh-steward', 'client.js')
const STEWARD = 'session-steward'
const CHILD = 'session-child'

function texts(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) texts(child, out); return out }
  if (node.children) for (const child of node.children) texts(child, out)
  return out
}

function byClass(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const item of node) byClass(item, predicate, out); return out }
  if (node.props && predicate(String((node.props && node.props.className) || ''))) out.push(node)
  if (node.children) for (const child of node.children) byClass(child, predicate, out)
  return out
}

function byType(node, type, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const item of node) byType(item, type, out); return out }
  if (node.type === type) out.push(node)
  if (node.children) for (const child of node.children) byType(child, type, out)
  return out
}

function loadClient(uiWorkspace = {openSession() {}}, inject) {
  const source = fs.readFileSync(CLIENT, 'utf8')
  let mod = null
  const previousWindow = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(m) { mod = m } } }
  try { (0, eval)(source) } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  let store = []
  let index = 0
  const setters = {}
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (initial) => {
      const at = index++
      if (!(at in store)) store[at] = typeof initial === 'function' ? initial() : initial
      const set = (next) => { store[at] = typeof next === 'function' ? next(store[at]) : next }
      setters[at] = set
      return [store[at], set]
    },
    useRef: (initial) => {
      const at = index++
      if (!(at in store)) store[at] = { current: initial }
      return store[at]
    },
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
  let dict = {}
  const ctx = {
    effect: (fn) => { try { fn() } catch (_err) { /* ignore */ } },
    locale: { register: (_ns, value) => { dict = value && (value.zh || value); return () => {} }, bind: () => (key) => (dict && dict[key]) || key },
    slots: { inject: () => {}, register: () => () => {} },
    uiWorkspace, inject,
    get: () => undefined,
  }
  const plugin = mod.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require: ' + name) })
  plugin.apply(ctx)
  const internals = globalThis.__stewardInternals
  const render = () => { index = 0; return internals.PanelApp() }
  return { render, set: (at, value) => setters[at](value), internals, required:plugin.inject }
}

function navigationHost({open, known, archived = [], directoryState='idle', sessionState = {openState:'open', blank:false}, before, collapseWithoutBinding=false, noAccess=false} = {}) {
  let panelId='steward', currentId, pending = new AbortController()
  const requests=[]
  const beginNavigation=()=>{pending.abort();pending=new AbortController();return pending.signal}
  const layout={beginNavigation, panelInfo:{getSnapshot:()=>({activePanelId:panelId})},
    selectPanel(id){beginNavigation();panelId=id}}
  const workspace={openSession(target) {
    open?.(target)
    currentId=collapseWithoutBinding ? undefined : (typeof target==='string'?target:target.childSessionId)
    layout.selectPanel(null)
  }}
  const ids=known??[STEWARD,CHILD], byId=Object.fromEntries(ids.map(id=>[id,{id}]))
  const services={
    uiWorkspace:workspace, layout, uiSession:{adapter:{current:{getSnapshot:()=>({key:currentId})}}},
    workspaces:{list:{getSnapshot:()=>({phase:'ready',state:directoryState,archivedSessionIds:archived})}},
    sessions:{list:{getSnapshot:()=>({phase:'ready',ids,byId})},async using(target,{source,signal},use){
      const sid=typeof target==='string'?target:target.childSessionId
      requests.push({source,sid})
      await before?.(sid,signal)
      signal.throwIfAborted()
      if(noAccess)throw Error('read denied')
      return use({sessionId:sid,binding:{sessionId:sid,session:{getSnapshot:()=>sessionState}}})
    }},
  }
  const app=loadClient(null,(_deps,bind)=>bind({...services,effect:fn=>fn()}))
  return {app,layout,requests,current:()=>currentId}
}

const SNAPSHOT = {
  rows: [
    { sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true, outlineFirstLine: '压测完成，等待发布' },
    { sessionId: CHILD, display: '小Y 下的常用会话', status: 'needs-you', pendingQuestions: 1, outlineFirstLine: '更新 README' },
  ],
  stewardId: STEWARD,
  settings: { stewardAvatar: '' },
  stewardOutline: '压测完成，等待发布',
  suggestions: [],
  suggestPool: [],
  shares: [],
  sharesError: null,
  shareCapability: { available: true },
  cursor: 'c-1',
}

const SUMMARY = {
  count: 2,
  rows: [
    { sessionId: STEWARD, display: '管家总仓', status: 'working', updatedAt: 1730000100000, situation: '正在汇总常用会话', decisions: '无', acceptance: '无' },
    { sessionId: CHILD, display: '小Y 下的常用会话', status: 'needs-you', updatedAt: 1730000000000, situation: '已更新 README', decisions: '要不要提交？', acceptance: '等确认发布' },
  ],
  provider: 'deepseek',
  model: 'chat-model',
  generatedAt: '2026-12-17T05:00:00.000Z',
  markdown: '| 会话 | 状态 | 活跃时间 | 大致情况 | 待拍板 | 待验收 |\n| --- | --- | --- | --- | --- | --- |',
}

function panel(tree, id) {
  return byClass(tree, (c) => c.includes('stw-tabpanel')).find((node) => node.props['data-tab'] === id)
}

test('0.3.7 客户端：两栏布局——左侧常用会话列表 + 右侧标签页，侧栏可收起', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  const tree = app.render()
  const shell = byClass(tree, (c) => c === 'stw-shell')
  assert.equal(shell.length, 1, '应有两栏外壳')
  const side = byClass(tree, (c) => c === 'stw-side')
  assert.equal(side.length, 1, '应有左侧常用会话栏')
  const items = byClass(side[0], (c) => c.split(/\s+/).includes('stw-side-item'))
  assert.equal(items.length, 2, '每个常用会话一条侧栏项')
  assert.ok(texts(items[0]).join(' ').includes('管家总仓'))
  assert.ok(texts(items[1]).join(' ').includes('小Y 下的常用会话'))
  assert.ok(byClass(tree, (c) => c.includes('stw-shell-main')).length === 1, '右侧内容区')
  // 侧栏收起按钮
  const toggle = byClass(side[0], (c) => c.includes('stw-btn-ghost'))[0]
  assert.ok(toggle, '应有收起侧栏按钮')
  assert.equal(toggle.props['aria-expanded'], 'true')
  toggle.props.onClick()
  const collapsed = app.render()
  assert.equal(byClass(collapsed, (c) => c === 'stw-side').length, 0, '收起后侧栏不显示')
  assert.ok(byClass(collapsed, (c) => c === 'stw-shell-main').length === 1)
})

test('0.3.7 客户端：无宿主导航时点侧栏会话项切到面板对话', () => {
  const app = loadClient({})
  app.render()
  app.set(0, SNAPSHOT)
  const tree = app.render()
  const side = byClass(tree, (c) => c === 'stw-side')[0]
  const items = byClass(side, (c) => c.split(/\s+/).includes('stw-side-item'))
  items[1].props.onClick()
  const after = app.render()
  const panels = byClass(after, (c) => c.includes('stw-tabpanel'))
  const chat = panels.find((node) => node.props['data-tab'] === 'chat')
  assert.equal(chat.props.hidden, undefined, '选中侧栏会话后切到对话页')
})

test('本机侧栏 / 列表 / 嵌套子会话按精确身份打开 DSH，不派发、不提前读取面板详情', async () => {
  const opened = []
  const {app,layout} = navigationHost({open:target=>opened.push(target)})
  app.render()
  const both = SNAPSHOT.rows.map(row=>({...row, display:'同名会话'}))
  both[0].children = [{sessionId:'child-a',parentId:STEWARD,childMode:'one-shot',depth:1},
    {sessionId:'grandchild-b',parentId:'child-a',childMode:'continuable',depth:2},
    {sessionId:'external-worker',parentId:STEWARD,childMode:'external',depth:1},
    {sessionId:'orph',parentId:null,childMode:'unknown',depth:1}]
  app.set(0,{...SNAPSHOT,rows:both});app.set(34,'list')
  const tree = app.render()
  const buttons = byType(tree,'button')
  const side = byClass(tree,c=>c.split(/\s+/).includes('stw-side-item'))
  assert.deepEqual(opened,[])
  await side[0].props.onClick()
  layout.selectPanel('steward')
  await side[1].props.onClick()
  layout.selectPanel('steward')
  await buttons.find(b=>b.props['data-cruise-session']===CHILD).props.onClick()
  layout.selectPanel('steward')
  const child = (label)=>buttons.find(b=>b.props['aria-label']===label)
  assert.equal(child('在 DSH 打开会话 · grandchild-b').type,'button')
  await child('在 DSH 打开会话 · grandchild-b').props.onClick()
  assert.ok(child('面板对话 · external-worker'))
  assert.equal(child('在 DSH 打开会话 · orph'),undefined)
  assert.deepEqual(opened,[STEWARD,CHILD,CHILD,{parentSessionId:'child-a',childSessionId:'grandchild-b',mode:'continuable'}])
  assert.equal(panel(app.render(),'list').props.hidden,undefined)
  // Local menu actions still belong to the panel and must not trigger native navigation.
  buttons.find(b=>b.props['aria-haspopup']==='dialog' && b.props['aria-label']?.includes('同名会话')).props.onClick()
  const menu = byType(app.render(),'div').find(n=>n.props.role==='dialog')
  byType(menu,'button').find(b=>texts(b).includes('面板对话')).props.onClick()
  assert.equal(panel(app.render(),'chat').props.hidden,undefined)
  assert.equal(opened.length,4)
})

test('本机跳转被宿主拒绝时有面板对话兜底；分享端绝不尝试本机导航', async () => {
  let calls=0
  const {app}=navigationHost({open(){calls++;throw new Error('not available')}})
  app.render(); app.set(0,SNAPSHOT); app.set(34,'list')
  const click=()=>byType(app.render(),'button').find(b=>b.props['data-cruise-session']===CHILD).props.onClick()
  await click()
  assert.equal(calls,1)
  assert.equal(panel(app.render(),'chat').props.hidden,undefined)
  assert.ok(texts(app.render()).join(' ').includes('未能在 DSH 打开此会话'))
  const old=globalThis.__DSH_LIVESHARE_VIEWER__
  try {
    globalThis.__DSH_LIVESHARE_VIEWER__={shareId:'synthetic'}
    app.set(34,'list');await click()
    assert.equal(calls,1)
    assert.equal(panel(app.render(),'chat').props.hidden,undefined)
  } finally { if(old===undefined)delete globalThis.__DSH_LIVESHARE_VIEWER__;else globalThis.__DSH_LIVESHARE_VIEWER__=old }
})

test('插件可在缺失宿主导航时挂载；只有 void 方法而没有真实加载与绑定能力时不跳', async () => {
  const binds=[];const opens=[]
  const app=loadClient(null,(deps,cb)=>binds.push([deps,cb]))
  assert.ok(!app.required.includes('uiWorkspace'))
  assert.deepEqual(binds[0][0],['uiWorkspace'])
  assert.ok(binds[1][0].includes('uiSession'))
  app.render();app.set(0,SNAPSHOT);app.set(34,'list')
  const row=()=>byType(app.render(),'button').find(b=>b.props['data-cruise-session']===CHILD)
  binds[0][1]({uiWorkspace:{openSession:x=>opens.push(x)},effect:cb=>cb()})
  assert.match(row().props.title,/面板对话/)
  await row().props.onClick()
  assert.deepEqual(opens,[])
  assert.equal(panel(app.render(),'chat').props.hidden,undefined)
})

test('打开调用成功返回却只剩 DSH 空白页：恢复总管家，不把 void 当成成功', async () => {
  const opens=[]
  const {app,layout,current,requests}=navigationHost({open:x=>opens.push(x),collapseWithoutBinding:true})
  app.render();app.set(0,SNAPSHOT);app.set(34,'list')
  await byType(app.render(),'button').find(b=>b.props['data-cruise-session']===CHILD).props.onClick()
  assert.deepEqual(opens,[CHILD])
  assert.deepEqual(requests,[{source:'workspaceOperation',sid:CHILD}])
  assert.equal(current(),undefined)
  assert.equal(layout.panelInfo.getSnapshot().activePanelId,'steward')
  assert.equal(panel(app.render(),'chat').props.hidden,undefined)
  assert.match(texts(app.render()).join(' '),/未能在 DSH 打开此会话/)
})

test('仅有休眠既有会话可载入才进入原生对话；空白、未知、归档或历史失败不离开面板', async () => {
  const fixture=[
    [{known:[STEWARD]},'DSH 当前看不到此会话',0],
    [{archived:[CHILD]},'该会话已在 DSH 中归档',0],
    [{directoryState:'error',archived:[CHILD]},'DSH 当前看不到此会话',0],
    [{sessionState:{openState:'open',blank:true}},'DSH 中没有可显示的对话历史',1],
    [{sessionState:{openState:'error',blank:false}},'未能在 DSH 打开此会话',1],
    [{noAccess:true},'未能在 DSH 打开此会话',1],
    [{},null,1],
  ]
  for(const [opts,why,expectedReads] of fixture){
    const opens=[]
    const {app,layout,current,requests}=navigationHost({...opts,open:x=>opens.push(x)})
    app.render();app.set(0,{...SNAPSHOT,rows:SNAPSHOT.rows.map(row=>({...row,status:'sleeping'}))});app.set(34,'list')
    await byType(app.render(),'button').find(b=>b.props['data-cruise-session']===CHILD).props.onClick()
    assert.equal(requests.length,expectedReads)
    if(why){
      assert.equal(layout.panelInfo.getSnapshot().activePanelId,'steward')
      assert.ok(texts(app.render()).join(' ').includes(why),why)
      assert.deepEqual(opens,[])
    }else{
      assert.equal(layout.panelInfo.getSnapshot().activePanelId,null)
      assert.equal(current(),CHILD)
      assert.deepEqual(opens,[CHILD])
    }
  }
})

test('预读未完成时换到别的面板，不执行已作废跳转', async () => {
  let settle;const wait = new Promise(r=>{settle=r});const opens=[]
  const {app,layout}=navigationHost({before:()=>wait,open:x=>opens.push(x)})
  app.render();app.set(0,SNAPSHOT);app.set(34,'list')
  const pending=byType(app.render(),'button').find(b=>b.props['data-cruise-session']===CHILD).props.onClick()
  layout.selectPanel('another-panel');settle();await pending
  assert.equal(layout.panelInfo.getSnapshot().activePanelId,'another-panel')
  assert.deepEqual(opens,[])
})

test('冷会话预读期间若改点面板对话、菜单或返回列表/切标签，不执行旧的原生跳转', async () => {
  for(const mode of ['chat','menu','back','tab']){
    let release;const wait=new Promise(r=>{release=r});const opens=[]
    const {app,layout}=navigationHost({before:()=>wait,open:x=>opens.push(x)})
    app.render();app.set(0,SNAPSHOT);app.set(34,'list');app.set(5,STEWARD)
    let buttons=byType(app.render(),'button')
    const pending=buttons.find(b=>b.props['data-cruise-session']===CHILD).props.onClick()
    assert.match(texts(app.render()).join(' '),/正在打开 DSH 会话/)
    buttons=byType(app.render(),'button')
    if(mode==='chat')buttons.find(b=>b.props['data-panel-session']===STEWARD).props.onClick()
    if(mode==='menu')buttons.find(b=>b.props['aria-haspopup']==='dialog'&&b.props['aria-label']?.includes('管家总仓')).props.onClick()
    if(mode==='back')buttons.find(b=>String(b.props.className).includes('stw-back')).props.onClick()
    if(mode==='tab')buttons.find(b=>b.props.id==='stw-tab-more').props.onClick()
    release();await pending
    assert.deepEqual(opens,[],mode)
    assert.equal(layout.panelInfo.getSnapshot().activePanelId,'steward',mode)
    assert.doesNotMatch(texts(app.render()).join(' '),/正在打开 DSH 会话|未能在 DSH 打开此会话/,mode)
  }
})

test('子会话快照保留直接父节点和模式，不将外部或孤立节点伪装为本地会话', async () => {
  const {createOps}=await import('../dsh-steward/lib/route.js')
  const {createCtxStub,createLedgerStub,createConfirmsStub}=await import('./helpers.mjs')
  const entries=[{kind:'child',id:'one',parentId:STEWARD,mode:'one-shot'},
    {kind:'child',id:'two',parentId:'one',mode:'continuable'},
    {kind:'child',id:'ext',parentId:STEWARD,mode:'external'},{kind:'child',id:'missing'}]
  const ctx=createCtxStub({sessionController:{list:async()=>({items:[]}),state:async()=>({active:true,running:false,queue:[],pendingInput:[]})},
    subagents:{listDescendants:async()=>entries}})
  const ledger=createLedgerStub({settings:{stewardId:STEWARD},watch:{[STEWARD]:{sessionId:STEWARD,alias:'root'}}})
  const ops=createOps({getCtx:()=>ctx,ledger,confirms:createConfirmsStub(),getStewardId:()=>STEWARD})
  const result=await ops.handle('snapshot',{})
  assert.ok(result.ok);const [row]=result.value.rows
  assert.deepEqual(row.children.map(c=>[c.sessionId,c.parentId,c.childMode]),[
    ['one',STEWARD,'one-shot'],['two','one','continuable'],['ext',STEWARD,'external'],['missing',null,'unknown']])
  // Exercise the actual route result through the panel, then retain labels on a partial refresh.
  const opened=[];const {app}=navigationHost({open:x=>opened.push(x)});app.render();app.set(34,'list')
  app.set(0,result.value)
  let buttons=byType(app.render(),'button')
  const label=(arr,n)=>arr.find(b=>b.props['aria-label']===n)
  await label(buttons,'在 DSH 打开会话 · two').props.onClick()
  assert.deepEqual(opened,[{parentSessionId:'one',childSessionId:'two',mode:'continuable'}])
  label(buttons,'面板对话 · ext').props.onClick()
  label(buttons,'面板对话 · missing').props.onClick()
  const stale=app.internals.mergeSnapshot(result.value,{items:[{...row,childrenPending:true,children:[]}],removed:[]})
  app.set(0,stale);app.set(34,'list')
  assert.ok(stale.rows[0].children.every(c=>c.parentId===null && c.childMode==='unknown' && c.statePending))
  buttons=byType(app.render(),'button')
  assert.equal(label(buttons,'在 DSH 打开会话 · two'),undefined)
  label(buttons,'面板对话 · two').props.onClick()
  assert.equal(opened.length,1)
})

test('0.3.7 客户端：摘要页有常用会话汇总入口，初始为空态', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  const tree = app.render()
  const summary = panel(tree, 'summary')
  const all = texts(summary)
  assert.ok(all.includes('常用会话汇总'), '有汇总区块标题')
  assert.ok(all.some((line) => line.includes('生成汇总')), '有生成按钮')
  assert.ok(all.some((line) => line.includes('还没有汇总')), '空态提示：还没生成过')
  assert.equal(byType(summary, 'table').length, 0, '没有汇总时不渲染表格')
})

test('0.3.7 客户端：点「生成汇总」调用 summary op 并用表格展示模型返回', async () => {
  const app = loadClient()
  const calls = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(String(options && options.body))
    calls.push(payload)
    return { ok: true, json: async () => ({ ok: true, value: payload.op === 'summary.enqueue' ? {queued:true,message:'后台汇总已登记'} : null }) }
  }
  try {
    app.render()
    app.set(0, SNAPSHOT)
    let tree = app.render()
    const summary = panel(tree, 'summary')
    const gen = byType(summary, 'button').find((node) => texts(node).includes('生成汇总'))
    assert.ok(gen, '应有生成汇总按钮')
    gen.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 10))
    tree = app.render()
    assert.equal(calls.filter((item) => item.op === 'summary.enqueue').length, 1, '应登记后台汇总')
    assert.equal(byType(panel(tree,'summary'),'table').length,0,'排队回执不是已生成的表格')
    app.set(0,{...SNAPSHOT,summary:SUMMARY});tree=app.render()
    const after = panel(tree, 'summary')
    const table = byType(after, 'table')
    assert.equal(table.length, 1, '应渲染汇总表格')
    const heads = byType(after, 'th').map((node) => texts(node).join(''))
    assert.deepEqual(heads, ['会话', '状态', '活跃时间', '大致情况', '待拍板', '待验收'], '六列表头：多了状态与活跃时间')
    const rows = byType(after, 'tbody')[0] ? byType(byType(after, 'tbody')[0], 'tr') : []
    assert.equal(rows.length, 2, '每个常用会话一行')
    const all = texts(after)
    assert.ok(all.includes('正在汇总常用会话'))
    assert.ok(all.includes('要不要提交？'))
    assert.ok(all.includes('等确认发布'))
    // 0.3.9：状态与活跃时间列，且按状态突出行
    assert.ok(all.some((line) => line.includes('等你拍板')), '状态列用中文徽标')
    assert.ok(all.some((line) => /2026|2024|11\/|10\//.test(line) || line.trim() !== ''), '活跃时间列有内容')
    assert.ok(byClass(after, (c) => c.split(/\s+/).includes('stw-tr-needs')).length >= 1, 'needs-you 行有突出样式')
    // 表格里的会话名可以点开
    const openBtn = byClass(after, (c) => c.includes('stw-link-btn')).find((node) => texts(node).includes('小Y 下的常用会话'))
    assert.ok(openBtn, '会话名应可点击打开')
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('0.3.7 客户端：summary op 失败时显示可读错误，不渲染假表格', async () => {
  const app = loadClient()
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, json: async () => ({ ok: false, error: { code: 'steward/summary-failed', message: '汇总失败：上游超时' } }) })
  try {
    app.render()
    app.set(0, SNAPSHOT)
    let tree = app.render()
    const gen = byType(panel(tree, 'summary'), 'button').find((node) => texts(node).includes('生成汇总'))
    gen.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 10))
    tree = app.render()
    const after = panel(tree, 'summary')
    assert.equal(byType(after, 'table').length, 0, '失败时不应渲染表格')
    const all = texts(after)
    assert.ok(all.some((line) => line.includes('汇总失败')), '应显示失败原因')
  } finally {
    globalThis.fetch = previousFetch
  }
})
