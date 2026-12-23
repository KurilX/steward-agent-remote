// 0.3.4 回归锁（React stub，不跑 effects、不连宿主）：
// 1) 面板改成三个并行标签页（摘要 / 列表 / 对话），不再有布局下拉；
// 2) 对话按聊天软件样式：用户消息在右、管家消息在左并带头像、双方不显示昵称；
// 3) 管家消息做 Markdown 安全渲染，原始 HTML 只当文本；
// 4) 输入框 Enter 发送、Shift+Enter 换行、输入法 composing 不发送；
// 5) 不显示「第 N 轮」，侧边轮次小方块可点击跳转，用户轮次标红；
// 6) 子会话往来只在最新一轮触发时显示。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { collectInteractions } from '../dsh-steward/lib/observe.js'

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

function findByText(nodes, text) {
  return nodes.find((node) => texts(node).includes(text))
}

function loadClient() {
  const source = fs.readFileSync(CLIENT, 'utf8')
  let mod = null
  const previousWindow = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(m) { mod = m } } }
  try {
    // eslint-disable-next-line no-eval
    ;(0, eval)(source)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  assert.ok(mod && typeof mod.factory === 'function', 'client.js 应通过 __ModuleLoader__.load 注册工厂')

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
    locale: {
      register: (_ns, value) => { dict = value && (value.zh || value); return () => {} },
      bind: () => (key) => (dict && dict[key]) || key,
    },
    slots: { inject: () => {}, register: () => () => {} },
    uiWorkspace: { openSession: () => {} },
    get: () => undefined,
  }
  const plugin = mod.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  })
  plugin.apply(ctx)
  const internals = globalThis.__stewardInternals
  const render = () => { index = 0; return internals.PanelApp() }
  const set = (at, value) => setters[at](value)
  return { render, set, setters, internals, store: () => store, ctx }
}

const SNAPSHOT = {
  rows: [
    { sessionId: STEWARD, display: '管家总仓', status: 'working', pinned: true },
    { sessionId: CHILD, display: '小Y 下的常用会话', status: 'needs-you', pendingQuestions: 1 },
  ],
  stewardId: STEWARD,
  settings: { stewardAvatar: 'https://example.com/avatar.png' },
  stewardOutline: '压测完成，等待发布',
  suggestions: [],
  suggestPool: [],
  shares: [],
  sharesError: null,
  shareCapability: { available: true },
  cursor: 'c-1',
}

const DETAIL = {
  sessionId: STEWARD,
  totalTurns: 3,
  turns: [1, 2, 3],
  includeTools: false,
  truncated: false,
  text: '',
  transcript: [
    { turn: 1, blocks: [{ kind: 'user', text: '帮我看看进度' }, { kind: 'assistant', text: '**已完成** 80%，看 `outline.md`\n- 第一步\n- 第二步\n[看这里](https://example.com/doc) 以及 [坏链接](javascript:alert(1))\n<script>alert(1)</script>' }] },
    { turn: 2, blocks: [{ kind: 'user', text: '好的' }, { kind: 'assistant', text: '收到。' }] },
    { turn: 3, blocks: [{ kind: 'assistant', text: '只有管家发言的一轮' }] },
  ],
  attention: [],
  outline: null,
  interactions: [],
}

test('日程可切换排班、时间线并从历史派单', () => {
  const app = loadClient()
  app.render()
  app.set(0, {...SNAPSHOT, jobs:[
    {id:'1', at:Date.now(), text:'待检查', status:'planned', label:'待执行'},
    {id:'2', at:Date.now(), text:'前次任务', status:'done', label:'已结束',note:'已生成报告'},
  ]})
  findByText(byType(app.render(),'button'),'日程').props.onClick()
  const jobs=byType(app.render(),'button')
  assert.ok(findByText(jobs,'取消排班'))
  findByText(jobs,'时间线 · 1').props.onClick()
  assert.ok(texts(app.render()).includes('已生成报告'))
  findByText(byType(app.render(),'button'),'基于此任务派单').props.onClick()
  assert.ok(byType(app.render(),'textarea').some(n=>n.props.value==='前次任务'))
})

test('owner chat displays the /models interface receipt without an optimistic LLM dispatch',async()=>{
  const app=loadClient(),calls=[],old=globalThis.fetch
  globalThis.fetch=async(_url,options)=>{const req=JSON.parse(options.body);calls.push(req);return {ok:true,json:async()=>({ok:true,value:req.op==='supervisor.models'?{message:'当前模型 · stub/test'}:null})}}
  try{app.render();app.set(0,SNAPSHOT);let tree=app.render();byClass(tree,c=>c.includes('stw-card-main')).find(n=>n.props['data-cruise-session']===STEWARD).props.onClick();await new Promise(r=>setTimeout(r,5));app.set(6,DETAIL);app.set(15,'/models');tree=app.render();
    const ta=byType(tree,'textarea').find(n=>String(n.props.className).includes('stw-textarea')||typeof n.props.onKeyDown==='function'&&n.props.value==='/models');ta.props.onKeyDown({key:'Enter',preventDefault(){}});await new Promise(r=>setTimeout(r,5));
    assert.ok(calls.some(x=>x.op==='supervisor.models'));assert.ok(!calls.some(x=>['ask','owner.ask'].includes(x.op)));assert.ok(texts(app.render()).includes('当前模型 · stub/test'))
  }finally{globalThis.fetch=old}
})

function openStewardDetail() {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.render()
  app.set(5, STEWARD)
  app.set(6, DETAIL)
  return app
}

test('0.3.5 客户端：六个并行标签页（摘要/列表/对话/日程 | 更多/设置），不再有布局下拉', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  const tree = app.render()

  const tabs = byClass(tree, (c) => c.includes('stw-tab') && !c.includes('stw-tabpanel') && !c.includes('stw-tab-count') && !c.includes('stw-tab-empty'))
  const tabButtons = tabs.filter((node) => node.props && node.props.role === 'tab')
  assert.equal(tabButtons.length, 6, '日程是独立标签')
  assert.deepEqual(tabButtons.map((node) => texts(node).join('')), ['摘要', '列表2', '对话', '日程', '更多', '设置'], '六个标签文案')
  assert.equal(tabButtons[2].props['aria-selected'], 'true', '0.3.10：默认激活对话标签')
  assert.equal(tabButtons[0].props['aria-selected'], 'false')
  assert.equal(tabButtons[1].props['aria-selected'], 'false')
  // 更多 / 设置 放在标签栏右侧的组里
  assert.equal(byClass(tree, (c) => c.includes('stw-tabs-left')).length, 1)
  const right = byClass(tree, (c) => c.includes('stw-tabs-right'))[0]
  assert.ok(right, '右侧应有 更多 / 设置 组')
  const rightLabels = byClass(right, (c) => c === 'stw-tab').map((node) => texts(node).join(''))
  assert.deepEqual(rightLabels, ['更多', '设置'], '右侧固定是 更多 / 设置')

  const select = byType(tree, 'select').find((node) => node.props && node.props['aria-label'] === '布局')
  assert.equal(select, undefined, '不应再有布局下拉')

  const panels = byClass(tree, (c) => c.includes('stw-tabpanel'))
  assert.equal(panels.length, 6, '六个面板都渲染进树，由 hidden 控制显示')
  const panelOf = (id) => panels.find((node) => node.props['data-tab'] === id)
  assert.equal(panelOf('summary').props.hidden, true, '0.3.10：摘要面板默认隐藏')
  assert.equal(panelOf('list').props.hidden, true, '列表面板默认隐藏')
  assert.ok(panelOf('chat') && panelOf('chat').props.hidden === undefined, '0.3.10：对话面板默认可见')
  assert.equal(panelOf('more').props.hidden, true, '更多面板默认隐藏')
  assert.equal(panelOf('settings').props.hidden, true, '设置面板默认隐藏')

  // 摘要页保留 名称 / 在跑 / 待拍板 / 常用 / 提纲
  const summaryText = texts(panelOf('summary'))
  assert.ok(summaryText.some((line) => line.includes('管家总仓')))
  assert.ok(summaryText.includes('在跑 1'))
  assert.ok(summaryText.includes('待拍板 1'))
  assert.ok(summaryText.includes('常用 2'))
  assert.ok(summaryText.some((line) => line.includes('压测完成，等待发布')))
})

test('0.3.4 客户端：切换标签页显示对应页面', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  app.set(5, STEWARD)
  app.set(6, DETAIL)
  let tree = app.render()
  const tabs = byClass(tree, (c) => c.includes('stw-tab')).filter((node) => node.props && node.props.role === 'tab')
  tabs[1].props.onClick()
  tree = app.render()
  let panels = byClass(tree, (c) => c.includes('stw-tabpanel'))
  assert.equal(panels.find((node) => node.props['data-tab'] === 'list').props.hidden, undefined, '点列表后列表可见')
  assert.equal(panels.find((node) => node.props['data-tab'] === 'summary').props.hidden, true, '摘要隐藏')
  assert.equal(panels.find((node) => node.props['data-tab'] === 'chat').props.hidden, true, '对话仍隐藏')

  const tabs2 = byClass(tree, (c) => c.includes('stw-tab')).filter((node) => node.props && node.props.role === 'tab')
  tabs2[2].props.onClick()
  tree = app.render()
  panels = byClass(tree, (c) => c.includes('stw-tabpanel'))
  assert.equal(panels.find((node) => node.props['data-tab'] === 'chat').props.hidden, undefined, '点对话后对话可见')
  assert.equal(panels.find((node) => node.props['data-tab'] === 'list').props.hidden, true, '列表隐藏')
})

test('0.3.4 客户端：在列表里点会话卡片会切到对话标签页', () => {
  const app = loadClient()
  app.render()
  app.set(0, SNAPSHOT)
  let tree = app.render()
  const cards = byClass(tree, (c) => c.includes('stw-card-main'))
  assert.ok(cards.length >= 2)
  cards.find(n=>n.props['data-cruise-session']===CHILD).props.onClick()
  tree = app.render()
  const panels = byClass(tree, (c) => c.includes('stw-tabpanel'))
  assert.equal(panels.find((node) => node.props['data-tab'] === 'chat').props.hidden, undefined, '选中会话后应切到对话页')
  assert.equal(app.store()[5], CHILD)
})

test('0.3.4 客户端：聊天式气泡——用户靠右、管家靠左带头像、无昵称', () => {
  const app = openStewardDetail()
  const tree = app.render()
  const userRows = byClass(tree, (c) => c.includes('stw-msg-row-user'))
  const assistantRows = byClass(tree, (c) => c.includes('stw-msg-row-assistant'))
  assert.equal(userRows.length, 2)
  assert.equal(assistantRows.length, 3)
  assert.equal(byClass(tree, (c) => c.includes('stw-msg-who')).length, 0, '不应再显示「用户 / 助手」昵称行')
  assert.equal(texts([...userRows,...assistantRows]).some((line) => line.includes('👤') || line.includes('助手 ·')), false, '聊天区不显示昵称')
  // 管家消息旁有头像（本测试头像是图片地址）
  const avatarImgs = byClass(tree, (c) => c.includes('stw-msg-avatar')).map((node) => byType(node, 'img')[0]).filter(Boolean)
  assert.equal(avatarImgs.length, 3, '三条管家消息都应带头像')
  assert.equal(avatarImgs.every((img) => img.props.src === 'https://example.com/avatar.png'), true)
  // 用户消息旁不挂管家头像
  for (const row of userRows) {
    assert.equal(byType(row, 'img').length, 0, '用户消息不应带总管家头像')
  }
  // 三个标签页里，只有摘要页带大头像？不影响；确认气泡侧别由 class 决定
  assert.ok(byClass(tree, (c) => c.includes('stw-msg-user')).length === 2)
  assert.ok(byClass(tree, (c) => c.includes('stw-msg-assistant')).length === 3)
})

test('0.3.4 客户端：管家消息 Markdown 渲染（粗体/行内代码/列表/链接/脚本转义）', () => {
  const app = openStewardDetail()
  const tree = app.render()
  const assistantBody = byClass(tree, (c) => c.includes('stw-msg-body') && c.includes('stw-md'))[0]
  assert.ok(assistantBody, '管家消息 body 应带 stw-md')
  assert.ok(byType(assistantBody, 'strong').some((node) => texts(node).includes('已完成')), '应渲染粗体')
  assert.ok(byType(assistantBody, 'code').some((node) => texts(node).includes('outline.md')), '应渲染行内代码')
  const list = byType(assistantBody, 'ul')[0]
  assert.ok(list, '应渲染无序列表')
  assert.deepEqual(byType(list, 'li').map((node) => texts(node).join('')), ['第一步', '第二步'])
  const links = byType(assistantBody, 'a')
  assert.equal(links.length, 1, '只放行一个 http(s) 链接')
  assert.equal(links[0].props.href, 'https://example.com/doc')
  assert.equal(links[0].props.target, '_blank')
  assert.equal(links[0].props.rel, 'noreferrer noopener')
  const allLinks = byType(tree, 'a')
  assert.equal(allLinks.some((node) => /^javascript:/i.test(String(node.props.href || ''))), false, 'javascript: 链接绝不能成为 href')
  const all = texts(tree).join('\n')
  assert.ok(all.includes('<script>alert(1)</script>'), '原始 HTML 只作为文本显示')
  assert.equal(byType(tree, 'script').length, 0, '不能真的创建 script 节点')
  assert.equal(byType(tree, 'script').some((node) => node.props.dangerouslySetInnerHTML), false)
  // 纯函数：反斜杠/星号不会吞内容；代码块与引用可渲染
  const code = app.internals.markdownBlocks('```js\nconst a = 1\n```\n> 引用').map((b) => b.type)
  assert.deepEqual(code, ['code', 'quote'])
  const md = app.internals.renderMarkdown('**x**', 'k')
  assert.ok(byType(md, 'strong').length === 1)
  assert.equal(app.internals.safeMarkdownHref('javascript:alert(1)'), '')
  assert.equal(app.internals.safeMarkdownHref('https://ok.example/x'), 'https://ok.example/x')
})

test('0.3.4 客户端：不显示「第 N 轮」，编号集中显示，用户轮次有标记并可点击', () => {
  const app = openStewardDetail()
  let tree = app.render()
  const all = texts(tree)
  assert.equal(all.some((line) => /^第\s*\d+\s*轮$/.test(line) || line.includes('第 1 轮') || line.includes('第 2 轮')), false, '文本里不应出现「第 N 轮」')
  assert.equal(byClass(tree, (c) => c.includes('stw-turn-head')).length, 0, '不应再渲染轮次标题')

  const rail = byClass(tree, (c) => c.includes('stw-turn-rail'))[0]
  assert.ok(rail, '应渲染轮次小方块栏')
  const dots = byClass(rail, (c) => c.includes('stw-turn-dot') && !c.includes('stw-turn-dot-inner'))
  assert.equal(dots.length, 3, '三可见轮对应三个编号')
  const turns = byClass(tree,c=>c==='stw-turn')
  assert.equal(dots.length,turns.length)
  assert.deepEqual(dots.map(d=>texts(d).join('')),['1','2','3'])
  assert.equal(byClass(rail,c=>c==='stw-turn').length,0)
  const redDots = dots.filter((node) => String(node.props.className).includes('stw-turn-dot-user'))
  assert.equal(redDots.length, 2, '仅用户发言的轮次带标记')
  assert.equal(byClass(rail, (c) => c.includes('stw-turn-dot-inner')).length, 3)

  // 点击第三个方块 → 高亮，并且不触发任何发送/网络
  const third = dots[2]
  third.props.onClick()
  tree = app.render()
  const dotsAfter = byClass(byClass(tree, (c) => c.includes('stw-turn-rail'))[0], (c) => c.includes('stw-turn-dot') && !c.includes('stw-turn-dot-inner'))
  assert.equal(String(dotsAfter[2].props.className).includes('stw-turn-dot-active'), true, '点击后该轮次高亮')
  assert.equal(String(dotsAfter[0].props.className).includes('stw-turn-dot-active'), false)
})

test('0.3.4 客户端：Enter 发送、Shift+Enter 换行、输入法 composing 不发送', async () => {
  const app = loadClient()
  const calls = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(String(options && options.body))
    calls.push(payload)
    return { ok: true, json: async () => ({ ok: true, value: payload.op === 'ask' ? null : null }) }
  }
  try {
    app.render()
    app.set(0, SNAPSHOT)
    let tree = app.render()
    // 通过点会话卡片进入选中态（selectedRef 由 selectSession 设置，直接注入槽位 5 不会设 ref）
    byClass(tree, (c) => c.includes('stw-card-main')).find(n=>n.props['data-cruise-session']===STEWARD).props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 10))
    app.set(6, DETAIL)
    app.set(15, '需要发出去的话')
    tree = app.render()
    const textarea = byType(tree, 'textarea').find((node) => node.props && node.props.className && String(node.props.className).includes('stw-composer-input'))
    assert.ok(textarea, '应有输入框')
    assert.equal(texts(tree).some((line) => line.includes('Enter 发送')), true, '应有 Enter 发送提示')

    // Shift+Enter：不发送、不拦截（由浏览器换行）
    const shift = { key: 'Enter', shiftKey: true, preventDefault() { this.prevented = true } }
    textarea.props.onKeyDown(shift)
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(shift.prevented, undefined, 'Shift+Enter 不拦默认换行')
    assert.equal(calls.some((item) => item.op === 'owner.ask'), false, 'Shift+Enter 不发送')

    // 输入法选词中 Enter：不发送
    const composing = { key: 'Enter', shiftKey: false, isComposing: true, preventDefault() { this.prevented = true } }
    textarea.props.onKeyDown(composing)
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(calls.some((item) => item.op === 'owner.ask'), false, '输入法 composing 时不发送')

    // Enter：拦截并发送
    const plain = { key: 'Enter', shiftKey: false, isComposing: false, preventDefault() { this.prevented = true } }
    textarea.props.onKeyDown(plain)
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(plain.prevented, true, 'Enter 要 preventDefault（避免换行）')
    const ask = calls.find((item) => item.op === 'owner.ask')
    assert.ok(ask, 'Enter 应触发 ask 请求')
    assert.equal(ask.body.sessionId, STEWARD)
    assert.equal(ask.body.text, '需要发出去的话')
    assert.equal(ask.body.mode, 'queue')

    // 非 Enter 键不发送
    const other = { key: 'a', preventDefault() {} }
    textarea.props.onKeyDown(other)
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(calls.filter((item) => item.op === 'owner.ask').length, 1, '其他按键不应发送')
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = previousFetch
  }
})

test('0.3.4 客户端：只有最新一轮触发子会话往来时才显示卡片', () => {
  const app = openStewardDetail()
  let tree = app.render()
  assert.equal(texts(tree).includes('子会话往来'), false, '无触发时不应出现往来区块')

  app.set(6, {
    ...DETAIL,
    interactions: [{
      sessionId: CHILD,
      display: '小Y 下的常用会话',
      sent: [{ action: 'ask', text: 'nihao', mode: 'queue', at: 1, seq: 1, failed: false }],
      reply: { text: '子会话回话了', at: 2, seq: 2, turn: 1 },
    }],
  })
  tree = app.render()
  assert.ok(texts(tree).includes('子会话往来'), '有触发时显示往来区块')
  assert.ok(byClass(tree, (c) => c.includes('stw-interaction-head')).length === 1)
})

test('0.3.6 后端：collectInteractions 保留窗口内各轮往来的历史（通知新轮不再顶掉旧卡片）', async () => {
  const events = [
    { type: 'turn/start', data: { turn: 1 }, time: 100, seq: 1 },
    { type: 'user/message', data: { content: [{ type: 'text', text: '给子会话发个 nihao' }] }, time: 101, seq: 2 },
    {
      type: 'tool/call',
      data: { callId: 'old', name: 'steward_ask', arguments: JSON.stringify({ session: CHILD, text: 'nihao', mode: 'queue' }) },
      time: 102, seq: 3,
    },
    { type: 'tool/result', data: { message: { toolCallId: 'old', isError: false, content: [{ type: 'text', text: '已排队' }] } }, time: 103, seq: 4 },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '发过去了。' }] } }, time: 104, seq: 5 },
    { type: 'turn/end', data: { turn: 1 }, time: 105, seq: 6 },
    // 最新一轮：普通聊天，没有触发任何子会话
    { type: 'turn/start', data: { turn: 2 }, time: 200, seq: 7 },
    { type: 'user/message', data: { content: [{ type: 'text', text: '现在几点了？' }] }, time: 201, seq: 8 },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '下午三点。' }] } }, time: 202, seq: 9 },
    { type: 'turn/end', data: { turn: 2 }, time: 203, seq: 10 },
  ]
  const ctx = {
    get(name) {
      if (name === 'sessionQuery') {
        return {
          observeSession: async (id) => ({ events: (id === CHILD ? [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '早先的回复' }] } }, time: 50 }] : []), dispose() {} }),
        }
      }
      return undefined
    },
  }
  const kept = await collectInteractions(ctx, events, { resolveName: async () => '小Y', turns: [1, 2] })
  assert.equal(kept.length, 1, '最新一轮没有触发，也不应丢掉旧轮的子会话往来')
  assert.equal(kept[0].turn, 1, '卡片要标明它属于第 1 轮')
  assert.deepEqual(kept[0].sent.map((item) => item.text), ['nihao'])

  const latestOnly = await collectInteractions(ctx, events, { resolveName: async () => '小Y', latestOnly: true })
  assert.equal(latestOnly.length, 0, '显式 latestOnly 时仍只看最新一轮')

  // 最新一轮确实触发了 → 只取这一轮的发送
  const withNewTrigger = events.concat([
    { type: 'turn/start', data: { turn: 3 }, time: 300, seq: 11 },
    { type: 'user/message', data: { content: [{ type: 'text', text: '再发一次' }] }, time: 301, seq: 12 },
    {
      type: 'tool/call',
      data: { callId: 'new', name: 'steward_ask', arguments: JSON.stringify({ session: CHILD, text: '再发一次', mode: 'steer' }) },
      time: 302, seq: 13,
    },
    { type: 'tool/result', data: { message: { toolCallId: 'new', isError: false, content: [{ type: 'text', text: '已插话' }] } }, time: 303, seq: 14 },
    { type: 'turn/end', data: { turn: 3 }, time: 304, seq: 15 },
  ])
  const fresh = await collectInteractions(ctx, withNewTrigger, { resolveName: async () => '小Y', turns: [1, 2, 3] })
  assert.equal(fresh.length, 2, '第 1 轮与第 3 轮的触发各自成卡')
  const turn1 = fresh.find((item) => item.turn === 1)
  const turn3 = fresh.find((item) => item.turn === 3)
  assert.deepEqual(turn1.sent.map((item) => item.text), ['nihao'])
  assert.deepEqual(turn3.sent.map((item) => item.text), ['再发一次'])
  assert.equal(turn3.sent[0].mode, 'steer')

  // 无 turn/start、事件自带 data.turn 的旧数据仍按轮过滤
  const oldShape = [
    { type: 'tool/call', data: { turn: 1, callId: 'a', name: 'steward_ask', arguments: JSON.stringify({ session: CHILD, text: '旧' }) }, time: 10, seq: 1 },
    { type: 'tool/call', data: { turn: 2, callId: 'b', name: 'steward_ask', arguments: JSON.stringify({ session: CHILD, text: '新' }) }, time: 20, seq: 2 },
  ]
  const onlyTurn2 = await collectInteractions({ get: () => undefined }, oldShape, { resolveName: async () => '小Y', turns: [2] })
  assert.equal(onlyTurn2.length, 1)
  assert.deepEqual(onlyTurn2[0].sent.map((item) => item.text), ['新'])
})

test('侧栏独立重命名，按会话折叠事项，按用量和费率估算费用', () => {
  const app = openStewardDetail()
  app.set(0,{...SNAPSHOT,memos:['todo','review'].map(kind=>({id:kind,kind,sessionId:CHILD,text:'核对'}))})
  app.set(6,{...DETAIL,usage:[{model:'p/a',source:'对话',input:1000000,output:0,cache:0,calls:1,missing:0}]})
  const tree = app.render()
  assert.ok(texts(tree).some(s=>s.includes('约 ¥2.0000')))
  const groups=byClass(tree,c=>c==='stw-memo-group')
  assert.ok(groups.length>=2 && groups.every(g=>texts(g).includes('小Y 下的常用会话 · 1')))
  // 0.7.1：铅笔先打开操作子面板（重命名 / 移出常用），再点「重命名」进入重命名弹层。
  byClass(tree,c=>c==='stw-edit-title')[1].props.onClick()
  let menu=byClass(app.render(),c=>c==='stw-dialog')[0]
  assert.ok(findByText(byType(menu,'button'),'重命名'), '子面板应有重命名入口')
  assert.ok(findByText(byType(menu,'button'),'移出常用'), '子面板应有移出常用入口')
  findByText(byType(menu,'button'),'重命名').props.onClick()
  const dialog=byClass(app.render(),c=>c==='stw-dialog')[0]
  assert.equal(byType(dialog,'input')[0].props.value,'小Y 下的常用会话')
})

test('面板标签、悬浮时间、恢复侧栏与提问队列',()=>{
  const app=openStewardDetail()
  const question={kind:'question',token:'a',key:'a',state:'continued',sessionId:CHILD,callId:'c',at:100,
    text:'如何验收',context:'刚完成手机布局',name:'移动端',questions:[{id:'q',question:'验收方法',options:[{label:'实机'}]}]}
  app.set(0,{...SNAPSHOT,settings:{tags:['研发']},rows:SNAPSHOT.rows.map(r=>r.sessionId===CHILD?{...r,tag:'研发'}:r),
    inbox:[question],memos:[{kind:'todo',tag:'研发',text:'确认手机'}]})
  const at=Date.now()
  app.set(6,{...DETAIL,transcript:[{turn:5,blocks:[{kind:'user',text:'测试',at},{kind:'assistant',text:'答复',at}]}]})
  let tree=app.render()
  assert.ok(texts(tree).includes('AI 建议分组'))
  assert.ok(texts(tree).includes('强制汇总'))
  assert.ok(texts(tree).includes('导出日志和交互记录'))
  findByText(byType(tree,'button'),'按标签').props.onClick()
  tree=app.render()
  assert.ok(byClass(tree,c=>c==='stw-tag-section').length>=3)
  assert.equal(byClass(tree,c=>c.includes('stw-msg-row-')).filter(x=>x.props.title===new Date(at).toLocaleString()).length,2)
  const collapse=byType(byClass(tree,c=>c==='stw-side-head')[0],'button')[0]
  collapse.props.onClick()
  tree=app.render()
  findByText(byType(tree,'button'),'展开会话栏').props.onClick()
  tree=app.render()
  assert.ok(byClass(tree,c=>c==='stw-side-list').length)
  findByText(byType(tree,'button'),'管家决策 · 1').props.onClick()
  tree=app.render()
  assert.ok(texts(tree).includes('刚完成手机布局'))
  assert.ok(texts(tree).includes('实机'))
  assert.ok(texts(tree).includes('决策记录'))
})

test('owner export button opens a reviewed snapshot before download; AI is opt-in, no RPC or raw fallback',async(t)=>{
  const app=openStewardDetail(), request=[], blob=[]
  const json='{"logs":["[REDACTED]"]}'
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{
    const {op,body}=JSON.parse(opts.body);request.push(body.action);assert.equal(op,'diagnostics')
    return {ok:true,json:async()=>({ok:true,value:body.action==='preview'?{id:'one',json,status:'local',suggest:[]}:{id:'one',status:'unavailable',suggest:[]}})}
  })
  app.ctx.get=k=>k==='connection'?{rpc:{call:()=>{throw Error('unexpected RPC')}}}:undefined
  t.mock.method(URL,'createObjectURL',b=>{blob.push(b);return 'blob:test'})
  const prev=globalThis.document;globalThis.document={createElement:()=>({click(){}})}
  try {
    const button=label=>findByText(byType(app.render(),'button'),label)
    assert.ok(!button('下载此预览 JSON'))
    await button('导出日志和交互记录').props.onClick();assert.deepEqual(request,['preview']);assert.equal(blob.length,0)
    assert.equal(byType(app.render(),'textarea').find(x=>x.props['aria-label']==='脱敏后的完整 JSON').props.value,json)
    await button('AI 审查预览').props.onClick();assert.deepEqual(request,['preview','review'])
    assert.ok(texts(app.render()).some(x=>x.includes('仅本机规则已生效')))
    t.mock.method(globalThis,'setTimeout',()=>({}))
    button('下载此预览 JSON').props.onClick();assert.equal(await blob[0].text(),json)
    button('取消导出').props.onClick();assert.ok(!button('下载此预览 JSON'))
  } finally {if(prev===undefined)delete globalThis.document;else globalThis.document=prev}
})

test('巡航分组不把状态未知当空闲；查询覆盖长会话名、标签、模型、子代',()=>{
  const {cruiseBuckets,cruiseMatches}=loadClient().internals
  assert.equal(cruiseBuckets({status:'working',pendingCards:1}),'action')
  assert.equal(cruiseBuckets({status:'needs-you'}),'action')
  assert.equal(cruiseBuckets({status:'queued'}),'working')
  assert.equal(cruiseBuckets({status:'cold',queueCount:1}),'working')
  assert.equal(cruiseBuckets({status:'cold'}),'quiet')
  assert.equal(cruiseBuckets({}),'unknown')
  const row={sessionId:'p-'+('session'.repeat(35)),tag:'美术',display:'窄屏测试',model:{provider:'NoOp',model:'Visual-Test'},children:[{alias:'模拟助理'}]}
  assert.equal(cruiseMatches(row,' 模拟助理  VISUAL-Test '),true)
  assert.equal(cruiseMatches(row,'p-session 美术'),true)
  assert.equal(cruiseMatches(row,'窄屏测试 other'),false)
  assert.equal(cruiseMatches(row,'  '),true)
})

test('巡航把诊断、共享、常用管理分组，按真实项目筛选并可回到标签视图',()=>{
  const app=openStewardDetail()
  app.set(0,{...SNAPSHOT,rows:SNAPSHOT.rows.map(r=>r.sessionId===CHILD?{...r,tag:'美术',title:'窄屏检查'}:r)})
  let tree=app.render()
  let btn=byType(tree,'button')
  const status=byType(tree,'section').filter(n=>n.props['data-stw-lane'])
  assert.ok(status.length)
  for(const id of ['maintenance','connections','watch','session','global'])assert.ok(byType(tree,'section').some(n=>n.props['data-stw-group']===id),id)
  byType(tree,'input').find(n=>n.props.type==='search'&&n.props['aria-label']==='搜索会话、编号、模型或标签').props.onChange({target:{value:'窄屏 美术'}})
  tree=app.render()
  assert.deepEqual(byClass(tree,c=>c==='stw-card-main').map(n=>n.props['data-cruise-session']),[CHILD])
  btn=byType(tree,'button')
  findByText(btn,'按标签').props.onClick()
  tree=app.render()
  assert.ok(byClass(tree,c=>c==='stw-cruise-tags').length)
  assert.ok(byType(tree,'select').some(n=>String(n.props['aria-label']).startsWith('分组 · ')))
})

test('定时巡查设置只走已有的 owner HTTP，不能误发可被 viewer 拒绝的 RPC',async t=>{
  const app=loadClient()
  app.ctx.get=k=>k==='connection'?{rpc:{call(){throw Error('settings.patrol must not use RPC')}}}:undefined
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'/api/steward')
    assert.deepEqual(JSON.parse(options.body),{op:'settings.patrol',body:{mode:'all'}})
    return {ok:true,json:async()=>({ok:true,value:{settings:{patrolNotify:'all'}}})}
  })
  assert.equal((await app.internals.call('settings.patrol',{mode:'all'})).settings.patrolNotify,'all')
})
test('巡航全覆盖：六个页面都不展示派发历史、创建助手或旧在线选型按钮',()=>{
  const app=openStewardDetail()
  const forbidden=['查看派发记录','新建管家助手','界面选型']
  for(const key of ['summary','list','chat','plan','more','settings']){
    let tree=app.render()
    const tab=byType(tree,'button').find(e=>e.props.id==='stw-tab-'+key)
    assert.ok(tab,key)
    tab.props.onClick()
    tree=app.render()
    assert.equal(texts(tree).some(s=>forbidden.some(f=>s.includes(f))),false,key)
  }
  app.set(37,{mode:'viewer',sessionMode:'view',readOnly:true})
  const tree=app.render()
  assert.equal(texts(tree).some(s=>forbidden.some(f=>s.includes(f))),false,'viewer')
})
