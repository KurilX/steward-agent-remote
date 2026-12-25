// 0.4.0 飞书分享 / 绑定操控：纯函数 + 网关（注入假 SDK，不联网）。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildCards,
  cardsPlainText,
  clipText,
  extractMessageText,
  parseCommand,
  resolveSessionArg,
  buildAnswersFromText,
  renderDetailParts,
  buildDetailButtons,
  buildPanelButtons,
  createFeishuGateway,
  DEFAULT_FEISHU_SETTINGS,
  convertMarkdownTables,
  sanitizeLocalLinks,
  formatReplyText,
  looksLikeMarkdown,
} from '../dsh-steward/lib/feishu.js'
import { createLedgerStub } from './helpers.mjs'


// Worklog real gateway + production ops + isolated filesystem, simulated Feishu SDK (no network).
async function weeklyFixture(t,{rejectCards=false,missingReceipt=false,model}={}){
  const {createWorklog}=await import('../dsh-steward/lib/worklog.js')
  const {createOps}=await import('../dsh-steward/lib/route.js')
  const {createConfirmsStub}=await import('./helpers.mjs')
  const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path')
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'steward-weekly-feishu-'))
  const ledger=createLedgerStub({settings:{stewardId:'weekly-test-steward'}});ledger.dir=dir
  const credentials=makeCredentialService()
  const ctx={get:n=>n==='credentials'?credentials:undefined}
  const fake=makeFakeSdk({rejectCards,missingReceipt})
  const calls=[],modelCalls=[]
  const deps={ledger,getCtx:()=>ctx,getStewardId:()=>ledger.state.settings.stewardId,confirms:createConfirmsStub()}
  const worklog=createWorklog({...deps,model:async args=>{
    modelCalls.push(args.instruction)
    if(model)return model(args)
    return {changes:[{kind:'add',section:'progress',text:'飞书 WEEKLY-QA\n<head>**文字无自动格式**</head>'}]}
  }})
  const ops=createOps({...deps,worklog})
  const gateway=createFeishuGateway({...deps,logger:{warn:msg=>calls.push(msg)},worklog,loadSdk:()=>fake.sdk,
    handle:(op,body,scope)=>ops.handle(op,body,scope)})
  t.after(async()=>{gateway.dispose();worklog.dispose();await fs.rm(dir,{recursive:true,force:true})})
  await gateway.configure({appId:CRED,appSecret:'synthetic-only'})
  await seedBinding(gateway,ledger)
  const incoming=(text,id,{openId='ou_owner',chat='oc_chat_1',kind='p2p',type='text',rich=null}={})=>gateway._internal.handleInbound({
    sender:{sender_id:{open_id:openId},sender_type:'user'},message:{
      message_id:id,chat_id:chat,chat_type:kind,message_type:type,content:JSON.stringify(rich??{text}),mentions:[{id:{open_id:'ou_bot'}}]}})
  const click=(value,{openId='ou_owner',chat='oc_chat_1'}={})=>gateway._internal.handleCardAction({
    operator:{open_id:openId},context:chat?{open_chat_id:chat}:{},action:{value}})
  const sent=fake.created.sent
  const until=async predicate=>{
    for(let i=0;i<120;i++){const found=sent.find(predicate);if(found)return found;await wait(8)}
    throw Error('did not receive fixture reply: '+JSON.stringify(sent.map(p=>[p.msg_type,JSON.parse(p.content).header?.title?.content??JSON.parse(p.content).text])))
  }
  const status=(key='2030-01-07')=>ops.handle('worklog.get',{key},{ownerHttp:true}).then(r=>r.value)
  return {gateway,ledger,ops,incoming,click,sent,status,until,modelCalls,calls}
}
const weeklyKey='2030-01-07'
const cardTitle=msg=>msg.msg_type==='interactive'?JSON.parse(msg.content).header?.title?.content:null
const actionButtons=card=>JSON.parse(card.content).elements.filter(e=>e.tag==='action').flatMap(row=>row.actions)

test('W04/M3 Feishu fake SDK: exact bound DM only, plaintext long diff, copied card and replay cannot write twice',async t=>{
  const f=await weeklyFixture(t)
  const text='本周记录 '+weeklyKey+'：帮我加一条合成内容'
  await f.incoming(text,'wrong-chat',{chat:'oc_forwarded'})
  await f.incoming(text,'wrong-id',{openId:'ou_other'})
  await f.incoming(text,'worklog-group',{kind:'group',chat:'oc_group'})
  assert.equal(f.modelCalls.length,0);assert.equal(f.ledger.state.settings.feishu.boundChatId,'oc_chat_1')
  await f.incoming(text,'weekly-owner-text')
  await f.incoming(text,'weekly-owner-text')
  const proposal=await f.until(m=>cardTitle(m)==='本周工作 · 待确认')
  assert.equal(proposal.receive_id,'oc_chat_1');assert.equal(f.modelCalls.length,1)
  const body=JSON.parse(proposal.content)
  assert.equal(body.config.enable_forward,false)
  assert.ok(body.elements.every(e=>e.tag==='action'||e.text.tag==='plain_text'))
  assert.ok(body.elements.some(x=>x.text?.content.includes('<head>**文字无自动格式**</head>')))
  assert.equal((await f.status()).revision,0)
  const buttons=actionButtons(proposal)
  assert.deepEqual(buttons.map(x=>x.text.content),['确认写入','放弃提案'])
  assert.ok(buttons.every(b=>Object.keys(b.value).sort().join()===['a','apply','id'].join()))
  await f.click(buttons[0].value,{chat:'oc_forwarded'})
  await f.click(buttons[0].value,{openId:'ou_other'})
  await f.click(buttons[0].value,{chat:null})
  await wait(35);assert.equal((await f.status()).revision,0)
  await f.click(buttons[0].value);await f.click(buttons[0].value)
  const receipt=await f.until(m=>m.msg_type==='text'&&JSON.parse(m.content).text==='已写入本周工作记录。')
  assert.equal(receipt.receive_id,'oc_chat_1')
  await f.until(m=>m.msg_type==='text'&&JSON.parse(m.content).text.includes('没有重复操作'))
  const week=await f.status();assert.equal(week.revision,1);assert.equal(week.history[0].channel,'dm')
  assert.equal(week.entries[0].text,'飞书 WEEKLY-QA\n<head>**文字无自动格式**</head>')
  await f.incoming('本周记录 '+weeklyKey+'：查看','weekly-look')
  const view=await f.until(m=>cardTitle(m)==='本周工作 · 记录')
  assert.ok(view.content.includes('WEEKLY-QA'))
})

test('W10 Feishu SDK event: literal replacement preserves five labeled lines and formatting inside one plain block',async t=>{
  const f=await weeklyFixture(t)
  const old=await f.ops.handle('worklog.edit',{key:weeklyKey,baseRev:0,operationId:'literal-fs-seed-id',
    change:{kind:'add',section:'blocked',text:'WEEKLY-QA-1445 原文'}},{ownerHttp:true})
  assert.ok(old.ok)
  const lines=[
    '  第一行：WEEKLY-QA-1445 合成修改样本，无生产数据。',
    '第二行：连续中文、0123456789 与 ASCII 标签 <QA-ONLY>。',
    '第三行：请保留左右括号（测试）、引号「示例」、|、字面 **不加粗** 与单星号 *。  ',
    '第四行：检查下面一行的独立尾标和按钮。字面 @_user_665 与\u00a0不换行空格。',
    '第五行：WEEKLY-QA-LONG-END-1445  '
  ]
  const body=lines.join('\n')+'\n'
  const header='本周记录 '+weeklyKey+'：把「WEEKLY-QA-1445」改成下列五行，分类不变，逐字保留换行与末尾标记：'
  await f.incoming(header+'\n'+body,'fs-verbatim-edit')
  const card=await f.until(m=>cardTitle(m)==='本周工作 · 待确认')
  const content=JSON.parse(card.content)
  const rendered=content.elements.find(e=>e.text?.content===body)
  assert.ok(rendered,JSON.stringify(content));assert.equal(rendered.text.tag,'plain_text')
  assert.ok(content.elements.some(e=>e.text?.content==='WEEKLY-QA-1445 原文'))
  assert.equal(f.modelCalls.length,0)
  let week=await f.status();assert.equal(week.revision,1)
  await f.click(actionButtons(card)[0].value)
  await f.until(m=>m.msg_type==='text'&&JSON.parse(m.content).text==='已写入本周工作记录。')
  week=await f.status();assert.equal(week.revision,2);assert.equal(week.entries[0].section,'blocked');assert.equal(week.entries[0].text,body)
  await f.incoming('本周记录 '+weeklyKey+'：查看','fs-verbatim-preview-after')
  const actual=await f.until(m=>cardTitle(m)==='本周工作 · 记录')
  assert.ok(JSON.parse(actual.content).elements.some(n=>n.text?.content===body))
})
test('W10 Feishu text-only post retains blank and styled post fails closed instead of modifying text',async t=>{
  const f=await weeklyFixture(t)
  const formatted={zh_cn:{title:'本周记录 '+weeklyKey+'：帮我加一条',content:[
    [{tag:'text',text:'正文逐字记录：'}],[{tag:'text',text:'这一段还有样式信息。',style:['bold']}]
  ]}}
  await f.incoming('','fs-formatted-post',{type:'post',rich:formatted})
  await f.until(m=>m.msg_type==='text'&&JSON.parse(m.content).text.includes('请用纯文本重发'))
  assert.equal(f.modelCalls.length,0)
  assert.equal((await f.status()).revision,0)
  const raw={zh_cn:{title:'本周记录 '+weeklyKey+'：帮我加一条',content:[
    [{tag:'text',text:'正文逐字记录：'}],[{tag:'text',text:'  一'},{tag:'text',text:' 与二  '}],[],[{tag:'text',text:'三：**字面**'}]
  ]}}
  await f.incoming('','fs-text-post',{type:'post',rich:raw})
  const card=await f.until(m=>cardTitle(m)==='本周工作 · 待确认')
  assert.ok(JSON.parse(card.content).elements.some(x=>x.text?.content==='  一 与二  \n\n三：**字面**'))
  assert.equal(f.modelCalls.length,0);assert.equal((await f.status()).revision,0)
})

test('W04/M3 private cards use an isolated week, binding change and forwarded contexts reject old approvals',async t=>{
  const f=await weeklyFixture(t)
  const edit='本周记录 '+weeklyKey+'：帮我加一条合成内容'
  await f.incoming(edit,'qa-rebind-first')
  const old=await f.until(m=>cardTitle(m)==='本周工作 · 待确认')
  await f.ledger.mutate(x=>{x.settings.feishu.boundAt='2030-02-01T00:00:00Z'})
  await f.click(actionButtons(old)[0].value)
  await f.until(m=>m.msg_type==='text'&&JSON.parse(m.content).text.includes('提案已过期'))
  assert.equal((await f.status()).revision,0)
  assert.equal((await f.status('2030-01-14')).revision,0)
  await f.incoming(edit,'qa-rebind-second')
  const fresh=await f.until(m=>cardTitle(m)==='本周工作 · 待确认'&&m!==old)
  await f.click(actionButtons(fresh)[1].value)
  await f.until(m=>m.msg_type==='text'&&JSON.parse(m.content).text.includes('已放弃'))
  assert.equal((await f.status()).revision,0)
})

test('W07/M3 unsupported card explicitly refuses to offer alternate confirmation; opaque transport result is not resent',async t=>{
  const long='🧵段'.repeat(968)+'\n结束原文'
  const f=await weeklyFixture(t,{rejectCards:true,model:async()=>({changes:[{kind:'add',section:'next',text:long}]})})
  await f.incoming('本周记录 '+weeklyKey+'：帮我加一条长文本','qa-rejected-card')
  const rejected=await f.until(m=>m.msg_type==='text'&&JSON.parse(m.content).text.includes('这次不提供确认入口'))
  assert.ok(!rejected.content.includes('段'))
  const attempt=f.sent.find(m=>cardTitle(m)==='本周工作 · 待确认')
  assert.ok(attempt.content.includes('结束原文'));assert.ok(Buffer.byteLength(attempt.content)<24000)
  const elements=JSON.parse(attempt.content).elements
  const parts=elements.slice(elements.findIndex(x=>x.text?.content==='下一步')+1,-1).map(x=>x.text.content)
  assert.equal(parts.join(''),long)
  assert.equal((await f.status()).revision,0)
  const g=await weeklyFixture(t,{missingReceipt:true})
  await g.incoming('本周记录 '+weeklyKey+'：帮我加一条回归','qa-unknown-receipt')
  await g.until(m=>cardTitle(m)==='本周工作 · 待确认')
  await wait(40)
  assert.equal(g.sent.filter(m=>cardTitle(m)==='本周工作 · 待确认').length,1)
  assert.ok(!g.sent.some(m=>m.content.includes('已写入')))
  assert.equal((await g.status()).revision,0)
})


// ───────────── 纯函数 ─────────────

test('0.4.0 飞书：parseCommand 识别面板类指令与参数', () => {
  assert.deepEqual(parseCommand('本周记录 2030-01-07：查看'), { cmd: 'worklog', args: [{key:'2030-01-07',instruction:'查看'}] })
  assert.deepEqual(parseCommand('面板'), { cmd: 'panel', args: [] })
  assert.deepEqual(parseCommand('刷新'), { cmd: 'panel', args: [] })
  assert.deepEqual(parseCommand('列表'), { cmd: 'list', args: [] })
  assert.deepEqual(parseCommand('汇总'), { cmd: 'summary', args: [] })
  assert.deepEqual(parseCommand('生成汇总'), { cmd: 'summary.generate', args: [] })
  assert.deepEqual(parseCommand('看 2'), { cmd: 'view', args: ['2'], full: false })
  assert.deepEqual(parseCommand('看 总管家 详细'), { cmd: 'view', args: ['总管家'], full: true })
  assert.deepEqual(parseCommand('问 1 帮我看看日志'), { cmd: 'ask', args: ['1', '帮我看看日志'] })
  assert.deepEqual(parseCommand('答 1 call-1 A|B'), { cmd: 'answer', args: ['1', 'call-1', 'A|B'] })
  assert.deepEqual(parseCommand('按 1 call-2'), { cmd: 'decide', args: ['1', 'call-2'] })
  assert.deepEqual(parseCommand('模型 1 workbuddy/deepseek'), { cmd: 'model', args: ['1', 'workbuddy/deepseek'] })
  assert.deepEqual(parseCommand('模型 1 workbuddy deepseek v4'), { cmd: 'model', args: ['1', 'workbuddy', 'deepseek v4'] })
  assert.deepEqual(parseCommand('添加 session-x'), { cmd: 'watch.add', args: ['session-x'] })
  assert.deepEqual(parseCommand('移除 2'), { cmd: 'watch.remove', args: ['2'] })
  assert.deepEqual(parseCommand('绑定 ABC12345'), { cmd: 'bind', args: ['ABC12345'] })
  assert.deepEqual(parseCommand('帮助'), { cmd: 'help', args: [] })
  assert.deepEqual(parseCommand('随便说点啥'), { cmd: 'chat', args: ['随便说点啥'] })
  // 只有开头第一个词正好是指令词才走指令；指令词开头的自然语言（带后缀）不算指令
  assert.deepEqual(parseCommand('帮我看下哪些会话卡住了'), { cmd: 'chat', args: ['帮我看下哪些会话卡住了'] })
  assert.deepEqual(parseCommand('面板里帮我看看'), { cmd: 'chat', args: ['面板里帮我看看'] })
  assert.deepEqual(parseCommand('问一下今天的进展'), { cmd: 'chat', args: ['问一下今天的进展'] })
  assert.deepEqual(parseCommand('看1号会话'), { cmd: 'chat', args: ['看1号会话'] })
})

test('0.4.0 飞书：extractMessageText 支持 text 与 post，并去掉 @ 占位', () => {
  assert.equal(extractMessageText({ message_type: 'text', content: JSON.stringify({ text: '@_user_1 面板' }) }), '面板')
  const post = {
    zh_cn: {
      title: '看 2',
      content: [[{ tag: 'text', text: '看 2' }], [{ tag: 'at', user_id: 'ou_x' }, { tag: 'text', text: ' 你好' }]],
    },
  }
  assert.equal(extractMessageText({ message_type: 'post', content: JSON.stringify(post) }), '看 2\n看 2\n你好')
  assert.equal(extractMessageText({ message_type: 'image', content: '{}' }), '')
  assert.equal(extractMessageText(null), '')
})

test('0.4.0 飞书：resolveSessionArg 支持序号 / 会话 id / 名称', () => {
  const rows = [
    { sessionId: 's-1', display: '总管家', title: '管家', alias: null },
    { sessionId: 's-2', display: '小程序', title: '小程序重构', alias: '小程序' },
  ]
  assert.equal(resolveSessionArg(rows, '1').sessionId, 's-1')
  assert.equal(resolveSessionArg(rows, '2').sessionId, 's-2')
  assert.equal(resolveSessionArg(rows, 's-2').sessionId, 's-2')
  assert.equal(resolveSessionArg(rows, '小程序重构').sessionId, 's-2')
  assert.equal(resolveSessionArg(rows, '没这个'), null)
  assert.equal(resolveSessionArg(rows, ''), null)
})

test('0.4.0 飞书：buildAnswersFromText 把序号/标签/自由文本映射成 Host 答案', () => {
  const attention = [
    {
      kind: 'question',
      callId: 'call-1',
      questions: [
        { id: 'q1', question: '选一个', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] },
        { id: 'q2', question: '补充', multiSelect: false, options: [] },
      ],
    },
  ]
  const byIndex = buildAnswersFromText(attention, 'call-1', '2|可以')
  assert.deepEqual(byIndex, [
    { id: 'q1', selected: ['B'] },
    { id: 'q2', selected: [], custom: '可以' },
  ])
  const byLabel = buildAnswersFromText(attention, 'call-1', 'A|')
  assert.deepEqual(byLabel, [
    { id: 'q1', selected: ['A'] },
    { id: 'q2', selected: [], custom: '' },
  ])
  // 单个问题：直接自由文本
  const single = buildAnswersFromText([
    { kind: 'question', callId: 'c2', questions: [{ id: 'q', multiSelect: false, options: [{ label: '是' }] }] },
  ], 'c2', '是')
  assert.deepEqual(single, [{ id: 'q', selected: ['是'] }])
  // 找不到提问 / 空回答 → null
  assert.equal(buildAnswersFromText(attention, 'call-missing', '1'), null)
  assert.equal(buildAnswersFromText(attention, 'call-1', ''), null)
})

test('0.4.0 飞书：buildCards 生成 schema 1.0 卡片，超长会分卡/截断并保留按钮', () => {
  const cards = buildCards({
    title: '总管家面板',
    template: 'blue',
    parts: ['**状态**：在跑 1', '**常用会话**\n1. 总管家'],
    buttons: [{ label: '刷新', style: 'primary', value: { a: 'panel' } }],
  })
  assert.equal(cards.length, 1)
  assert.equal(cards[0].header.title.content, '总管家面板')
  assert.equal(cards[0].elements[0].tag, 'markdown')
  const action = cards[0].elements[cards[0].elements.length - 1]
  assert.equal(action.tag, 'action')
  assert.equal(action.actions[0].value.a, 'panel')
  assert.equal(action.actions[0].text.content, '刷新')

  // 大量段落：按 24KB 预算分卡，每张卡片都在预算内，按钮只挂最后一张
  const many = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 段\n` + 'x'.repeat(600))
  const big = buildCards({ title: '大面板', parts: many, buttons: [{ label: '刷新', value: { a: 'panel' } }] })
  assert.ok(big.length > 1, '应分成多张卡片')
  for (const card of big) {
    assert.ok(Buffer.byteLength(JSON.stringify(card)) <= 24000 + 200, '单卡应在体量预算内')
  }
  const last = big[big.length - 1]
  assert.equal(last.elements[last.elements.length - 1].tag, 'action')
  assert.ok(big[0].header.title.content.includes('/'))

  // 超过 maxCards：截断并注明
  const capped = buildCards({ title: '很长', parts: many, maxCards: 1 })
  assert.equal(capped.length, 1)
  assert.ok(capped[0]._truncated === true)
  assert.ok(capped[0].elements.some((el) => el.tag === 'markdown' && el.content.includes('已省略')))

  // 单行超长：先截断
  const clipped = buildCards({ title: '长行', parts: ['y'.repeat(20000)], maxChars: 1000 })
  assert.ok(clipped.length >= 1)
  assert.ok(clipText('abc', 2).truncated === true)
})

test('0.4.0 飞书：cardsPlainText 提取卡片正文用于纯文本回退', () => {
  const cards = buildCards({ title: '总管家面板', parts: ['正文一', '正文二'] })
  const plain = cardsPlainText(cards)
  assert.ok(plain.includes('【总管家面板】'))
  assert.ok(plain.includes('正文一'))
  assert.ok(plain.includes('正文二'))
})

test('0.4.0 飞书：renderDetailParts 仅展示用户和 AI 正文', () => {
  const parts = renderDetailParts({
    sessionId: 's-1',
    totalTurns: 5,
    transcript: [
      { turn: 4, blocks: [{ kind: 'user', text: '问题' }, { kind: 'assistant', text: '回答' }] },
      { turn: 5, blocks: [{ kind: 'system-injection', text: '系统注入' }] },
    ],
    attention: [
      {
        kind: 'question',
        callId: 'call-1',
        text: '要选哪个？',
        questions: [{ id: 'q1', question: '选一个', multiSelect: false, options: [{ label: 'A', description: '甲' }, { label: 'B' }] }],
      },
      { kind: 'action-card', callId: 'call-2', text: '发布说明', action: 'approve' },
    ],
  }, { name: '总管家', outline: { outline: '目标：完成' } })
  const all = parts.join('\n')
  assert.ok(all.includes('总管家'))
  assert.ok(all.includes('最近 1 条回复'))
  assert.ok(all.includes('用户：问题'))
  assert.ok(all.includes('助手：回答'))
  assert.ok(!all.includes('系统注入'))
  assert.doesNotMatch(all,/待你回答|行动卡|approve|提纲|call-1/)
  assert.ok(!all.includes('目标：完成'))
})

test('0.4.0 飞书：按钮构建包含待答选项与行动卡，且有上限', () => {
  const buttons = buildDetailButtons({
    sessionId: 's-1',
    attention: [
      {
        kind: 'question',
        callId: 'call-1',
        questions: [{ id: 'q1', options: [{ label: 'A' }, { label: 'B' }] }],
      },
      { kind: 'action-card', callId: 'call-2', action: 'approve' },
    ],
  })
  assert.ok(buttons.some((b) => b.label === '答 A' && b.value.a === 'ans' && b.value.c === 'call-1' && b.value.q === 'q1'))
  assert.ok(buttons.some((b) => b.label === '按 approve' && b.value.a === 'decide' && b.value.c === 'call-2'))
  assert.ok(buttons.some((b) => b.value.a === 'panel'))
  assert.ok(buttons.length <= 21)
  const panelButtons = buildPanelButtons(['s-1', 's-2'], 's-1')
  assert.ok(panelButtons.some((b) => b.label === '看总管家' && b.value.a === 'view' && b.value.s === 's-1'))
  assert.ok(panelButtons.some((b) => b.label === '刷新'))
})

// ───────────── 网关（假 SDK） ─────────────

function makeFakeSdk(options = {}) {
  const created = { clients: [], ws: [], dispatchers: [], sent: [] }
  class Client {
    constructor(params) { this.params = params; created.clients.push(this); this.im = fakeIm(this) }
    async request(req) {
      if (options.botInfoError) throw new Error('network down')
      return { bot: { open_id: 'ou_bot', app_name: '总管家机器人', avatar_url: options.avatarUrl } }
    }
  }
  function fakeIm(client) {
    return {
      message: {
        create: async (payload) => {
          const { receive_id, msg_type, content } = payload.data
          created.sent.push({ client, receive_id, msg_type, content, at: Date.now() })
          if(options.intercept){const override=await options.intercept(payload);if(override)return override}
          if (options.rejectCards && msg_type === 'interactive') return { code: 230099, msg: 'card rejected' }
          return options.missingReceipt?{code:0}:{ code: 0, data: { message_id: 'm-' + created.sent.length } }
        },
        patch: async () => ({ code: 0 }),
      },
      file:{create:async payload=>options.uploadFile?options.uploadFile(payload):{data:{file_key:'file-1'}}},
      image: { create: async () => ({ image_key: 'img-1' }) },
    }
  }
  class EventDispatcher {
    constructor() { created.dispatchers.push(this); this.handlers = {} }
    register(handlers) { this.handlers = { ...this.handlers, ...handlers }; return this }
  }
  class WSClient {
    constructor(params) {
      this.params = params; created.ws.push(this); this.state = 'idle'
      this.ready = () => { this.state = 'connected'; if (params.onReady) params.onReady() }
      this.start = async ({ eventDispatcher }) => {
        this.dispatcher = eventDispatcher
        if (typeof options.wsStart === 'function') return options.wsStart(this, params)
        if (options.deferReady) { this.state = 'connecting'; return }
        this.ready()
      }
      this.close = () => { this.state = 'closed'; closed.push(this) }
      this.getConnectionStatus = () => ({ state: this.state })
    }
  }
  const closed = []
  return {
    sdk: {
      Client, WSClient, EventDispatcher,
      LoggerLevel: { error: 1 },
      Domain: { Lark: 'https://open.larksuite.com' },
    },
    created,
    closed,
  }
}

function makeCredentialService() {
  const records = new Map()
  return {
    records,
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next !== undefined) records.set(key, next)
      return records.get(key)
    },
    async deleteRecord(key) { records.delete(key) },
  }
}

function makeGateway(options = {}) {
  const ledger = createLedgerStub()
  const credentials = options.credentials === undefined ? makeCredentialService() : options.credentials
  const ctx = { get: (name) => (name === 'credentials' ? credentials : undefined), logger: { warn: () => {} } }
  const fake = makeFakeSdk(options)
  const ops = []
  const handle = options.handle || (async (op, body) => {
    ops.push({ op, body })
    if (op === 'snapshot') return { ok: true, value: options.snapshot || SNAP }
    if (op === 'detail') return { ok: true, value: options.detail || DETAIL }
    if (op === 'answer') return { ok: true, value: { status: 'answered', message: '已提交答案。' } }
    if (op === 'decide') return { ok: true, value: { status: 'accepted', message: '已执行 approve（accepted）。' } }
    if (op === 'ask') return { ok: true, value: { accepted: true } }
    if (op === 'memo' || op === 'plan' || op === 'watch.add' || op === 'watch.remove') return { ok: true, value: {} }
    if (op === 'summary') return { ok: true, value: { rows: [] } }
    if (op === 'model.set') return { ok: true, value: { selected: { label: 'workbuddy/deepseek' }, note: '' } }
    if (op === 'image.render') return { ok: true, value: { path: '', format: 'html' } }
    return { ok: false, error: { code: 'steward/unknown-op', message: 'unknown op ' + op } }
  })
  const gateway = createFeishuGateway({
    getCtx: () => ctx,
    ledger,
    logger: { warn: () => {} },
    handle,
    loadSdk: () => fake.sdk,
    ...(options.gateway || {}),
  })
  return { gateway, ledger, credentials, fake, ops, handle }
}

const SNAP = {
  stewardId: 's-1',
  rows: [
    {
      sessionId: 's-1', display: '总管家', status: 'working', outlineFirstLine: '目标：A',
      pendingItems: [],
    },
    {
      sessionId: 's-2', display: '小程序', status: 'needs-you',
      pendingQuestions: 1, pendingCards: 1,
      pendingItems: [
        { kind: 'question', callId: 'call-1', text: '要选哪个？' },
        { kind: 'action-card', callId: 'call-2', title: '发布' },
      ],
    },
  ],
  stewardOutline: '目标：A\n已完成：B',
  summary: {
    generatedAt: '2026-12-17T10:00:00.000Z', generatedBy: 'manual',
    rows: [{ sessionId: 's-2', display: '小程序', situation: '在跑', decisions: '无', acceptance: '无' }],
  },
  settings: { stewardAvatar: '' },
  shares: [],
  feishu: undefined,
}

const DETAIL = {
  sessionId: 's-1',
  totalTurns: 3,
  transcript: [{ turn: 1, blocks: [{ kind: 'user', text: '问题' }, { kind: 'assistant', text: '回答' }] }],
  attention: [
    { kind: 'question', callId: 'call-1', text: '要选哪个？', questions: [{ id: 'q1', question: '选一个', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }] },
    { kind: 'action-card', callId: 'call-2', text: '发布说明', action: 'approve' },
  ],
  outline: { outline: '目标：A' },
}

test('完成通知只发给已绑定的私聊，长回复折叠，按钮保留真实目标', async () => {
  const { gateway, ledger, fake } = makeGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  const items = [{ sessionId:'s-2', label:'小程序', reason:'completed', reply:'结果'.repeat(500) }]
  await gateway.pushCompletions(items)
  assert.equal(fake.created.sent.length, 0)
  await seedBinding(gateway, ledger)
  ledger.state.settings.feishu.boundChatId = null
  await gateway.pushCompletions(items)
  const message = fake.created.sent.at(-1)
  assert.equal(message.receive_id, 'ou_owner')
  assert.match(message.content, /看 小程序/)
  assert.doesNotMatch(message.content, /看 s-2|object Object/)
  assert.match(message.content, /结果/)
  gateway.dispose()
})

const CRED = 'cli_0123456789abcdef'

test('supervisor /models is direct and only accepted from the bound private user',async()=>{
  const used=[];const {gateway,ledger,fake,ops}=makeGateway({gateway:{models:{command:async key=>{used.push(key);return {message:'model interface ready'}}}}})
  await gateway.configure({appId:CRED,appSecret:'secret'});await seedBinding(gateway,ledger)
  await run(fake,gateway,'/models');await run(fake,gateway,'/models test/b')
  for(const [chat_type,open_id] of [['group','ou_owner'],['p2p','stranger']])await gateway._internal.handleInbound({sender:{sender_id:{open_id},sender_type:'user'},message:{chat_id:'elsewhere',chat_type,message_type:'text',mentions:[{id:{open_id:'ou_bot'}}],content:JSON.stringify({text:'/models x/y'})}})
  assert.deepEqual(used,['','test/b']);assert.equal(ops.some(x=>x.op==='ask'),false);gateway.dispose()
})
test('file delivery validates recipient after upload and needs actual message receipt',async()=>{
  for(const change of ['none','binding','before','missing']){
    let uploaded=0;const {gateway,ledger,fake}=makeGateway({missingReceipt:change==='missing',uploadFile:async({data})=>{uploaded++;assert.deepEqual(data,{file_type:'stream',file_name:'r.md',file:Buffer.from('# report')});if(change==='binding')ledger.state.settings.feishu.boundChatId='other';return {data:{file_key:'fk'}}}})
    await gateway.configure({appId:CRED,appSecret:'secret'});await seedBinding(gateway,ledger);ledger.state.settings.feishu.enabled=true
    const send=()=>gateway.sendReportFile({openId:'ou_owner',chatId:'oc_chat_1',appId:CRED},'r.md',Buffer.from('# report'),()=>change!=='before')
    if(change==='none')await send();else await assert.rejects(send)
    assert.equal(uploaded,change==='before'?0:1);const messages=fake.created.sent.filter(x=>x.msg_type==='file')
    assert.equal(messages.length,['none','missing'].includes(change)?1:0);if(messages.length){assert.equal(messages[0].receive_id,'ou_owner');assert.deepEqual(JSON.parse(messages[0].content),{file_key:'fk'})}gateway.dispose()
  }
})

test('0.4.0 飞书：未配置时状态为 unconfigured，push 返回未绑定', async () => {
  const { gateway } = makeGateway()
  const status = gateway.status()
  assert.equal(status.state, 'unconfigured')
  assert.equal(status.hasSecret, false)
  assert.equal(status.sdkAvailable, true)
  assert.equal(status.bound, null)
  const res = await gateway.push()
  assert.equal(res.ok, false)
  assert.equal(res.code, 'steward/feishu-unbound')
})

test('0.4.0 飞书：configure 保存 App ID/Secret 到 credentials 记录并连上长连接，状态里不出现 Secret', async () => {
  const { gateway, ledger, credentials, fake } = makeGateway()
  const res = await gateway.configure({ appId: CRED, appSecret: 'super-secret-value', domain: 'feishu' })
  assert.equal(res.ok, true)
  assert.equal(res.restarted, true)
  assert.equal(gateway.status().state, 'connected')
  assert.equal(gateway.status().hasSecret, true)
  assert.equal(gateway.status().bot.openId, 'ou_bot')
  assert.equal(gateway.status().bot.name, '总管家机器人')
  // Secret 进了 credentials 记录，没进台账
  const record = await credentials.readRecord('steward/feishu')
  assert.equal(record.kind, 'grant')
  assert.equal(record.payload.appSecret, 'super-secret-value')
  const ledgerText = JSON.stringify(ledger.snapshot())
  assert.ok(!ledgerText.includes('super-secret-value'), '台账里不能出现 App Secret')
  const statusText = JSON.stringify(gateway.status())
  assert.ok(!statusText.includes('super-secret-value'), '状态里不能出现 App Secret')
  // 长连接已启动，事件分发器注册了两个入口
  assert.equal(fake.created.ws.length, 1)
  const handlers = fake.created.dispatchers[0].handlers
  assert.equal(typeof handlers['im.message.receive_v1'], 'function')
  assert.equal(typeof handlers['card.action.trigger'], 'function')
  assert.equal(ledger.snapshot().settings.feishu.enabled, true)
})

test('0.4.0 飞书：App ID 格式不对会拒绝，无效 Secret 不会发出连接', async () => {
  const { gateway, fake } = makeGateway()
  const bad = await gateway.configure({ appId: 'not-an-app-id', appSecret: 'x' })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'steward/feishu-bad-app-id')
  assert.equal(fake.created.ws.length, 0)
  // credentials 读写都失败 → 降级到本地文件也应可用；这里只验证缺 Secret 时给出可诊断错误
  const noSecret = await gateway.configure({ appId: CRED })
  assert.equal(noSecret.ok, true)
  assert.equal(noSecret.connectError.code, 'steward/feishu-no-secret')
})

test('0.4.0 飞书：机器人信息拿不到时状态是 error 且带可读原因', async () => {
  const { gateway } = makeGateway({ botInfoError: true })
  const res = await gateway.configure({ appId: CRED, appSecret: 'x' })
  assert.equal(res.ok, true)
  assert.equal(res.restarted, false)
  assert.equal(gateway.status().state, 'error')
  assert.ok(gateway.status().lastError.includes('连接飞书失败'))
  assert.equal(gateway.status().lastError.includes('x'.repeat(2)), false)
})

test('0.4.0 飞书：绑定码流程只接受绑定码，绑定后记录 open_id/chat_id；换人绑定被拒', async () => {
  const { gateway, ledger, fake } = makeGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  const handler = fake.created.dispatchers[0].handlers['im.message.receive_v1']
  const msg = (openId, text, chatId = 'oc_chat_1') => ({
    sender: { sender_id: { open_id: openId }, sender_type: 'user' },
    message: { chat_id: chatId, chat_type: 'p2p', message_type: 'text', content: JSON.stringify({ text }), message_id: 'm1' },
  })
  // 未绑定时：普通指令不回内容、不发卡片，只提示未绑定
  const before = fake.created.sent.length
  await gateway._internal.handleInbound(msg('ou_stranger', '面板'))
  assert.equal(fake.created.sent.length, before + 1)
  assert.equal(fake.created.sent[before].msg_type, 'text')
  assert.ok(fake.created.sent[before].content.includes('还没有绑定'))

  // 生成绑定码
  const issued = await gateway.issueBindCode()
  assert.ok(issued.code && issued.code.length === 8)
  // 错误的绑定码
  await gateway._internal.handleInbound(msg('ou_owner', '绑定 WRONGCODE'))
  assert.ok(JSON.stringify(fake.created.sent).includes('绑定码无效'))
  assert.equal(ledger.snapshot().settings.feishu.boundOpenId, null)
  // 正确的绑定码
  await gateway._internal.handleInbound(msg('ou_owner', '绑定 ' + issued.code, 'oc_chat_2'))
  const cfg = ledger.snapshot().settings.feishu
  assert.equal(cfg.boundOpenId, 'ou_owner')
  assert.equal(cfg.boundChatId, 'oc_chat_2')
  assert.ok(JSON.stringify(fake.created.sent).includes('绑定成功'))
  assert.ok(ledger.snapshot().audit.some((entry) => entry.action === 'feishu-bind' && entry.target === 'ou_owner'))

  // 生成绑定码后又被别人错误绑定：已绑定后不受理换人
  await gateway.issueBindCode()
  const issued2 = gateway.status().bindCode.code
  const second = await gateway.configure ? null : null
  // 用内部路径模拟「已绑定用户 A，B 发绑定码」
  const before2 = fake.created.sent.length
  await gateway._internal.handleInbound(msg('ou_other', '绑定 ' + issued2))
  assert.equal(fake.created.sent.length, before2, '已绑定时陌生人消息应被完全忽略')
  assert.equal(ledger.snapshot().settings.feishu.boundOpenId, 'ou_owner')
})

test('0.4.0 飞书：绑定用户的「面板」指令把完整面板推成卡片（提纲/汇总/列表/待拍板/按钮）', async () => {
  const { gateway, ledger, fake, ops } = makeGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  const before = fake.created.sent.length
  await gateway._internal.handleInbound({
    sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
    message: { chat_id: 'oc_chat_1', chat_type: 'p2p', message_type: 'text', content: JSON.stringify({ text: '面板' }), message_id: 'm2' },
  })
  const sent = fake.created.sent.slice(before).filter((item) => item.msg_type === 'interactive')
  assert.ok(sent.length >= 1, '应发送互动卡片')
  assert.equal(sent[0].receive_id, 'oc_chat_1')
  const card = JSON.parse(sent[0].content)
  assert.equal(card.config.wide_screen_mode, true)
  assert.ok(card.header.title.content.includes('总管家面板'))
  const bodyText = JSON.stringify(card)
  assert.ok(bodyText.includes('总管家'))
  assert.ok(bodyText.includes('小程序'))
  assert.ok(bodyText.includes('目标：A'))
  assert.ok(bodyText.includes('常用会话汇总'))
  assert.ok(bodyText.includes('待你拍板'))
  assert.ok(bodyText.includes('要选哪个？'))
  assert.ok(bodyText.includes('call-1'))
  assert.ok(ops.some((item) => item.op === 'snapshot'))
  const action = card.elements.find((el) => el.tag === 'action')
  assert.ok(action, '面板卡片应带操作按钮')
  assert.ok(action.actions.some((btn) => btn.value.a === 'panel'))
  assert.match(bodyText, /collapsible_panel/)
  assert.match(bodyText, /看 小程序/)
  assert.match(bodyText, /看总管家/)
  assert.doesNotMatch(bodyText, /看 s-2/)
})

test('0.4.0 飞书：未绑定用户的卡片按钮回调被忽略；绑定用户的按钮可答题与按行动卡', async () => {
  const { gateway, ledger, fake, ops } = makeGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  const handler = fake.created.dispatchers[0].handlers['card.action.trigger']
  // 陌生人点按钮：不应触发任何 op
  const beforeOps = ops.length
  await handler({ operator: { open_id: 'ou_stranger' }, action: { value: { a: 'panel' } }, context: { open_chat_id: 'oc_chat_1' } })
  await wait(30)
  assert.equal(ops.length, beforeOps, '陌生人按钮不应触发面板 op')
  // 绑定用户点「答 A」
  const before = fake.created.sent.length
  await handler({
    operator: { open_id: 'ou_owner', name: '主人' },
    action: { value: { a: 'ans', s: 's-1', c: 'call-1', q: 'q1', v: ['A'] } },
    context: { open_chat_id: 'oc_chat_1' },
  })
  await wait(60)
  const answerOp = ops.find((item) => item.op === 'answer')
  assert.ok(answerOp, '按钮应调用 answer op')
  assert.deepEqual(answerOp.body, { sessionId: 's-1', callId: 'call-1', answers: [{ id: 'q1', selected: ['A'] }] })
  const texts = fake.created.sent.slice(before).map((item) => item.content).join('\n')
  assert.ok(texts.includes('回答结果：answered'))
  // 绑定用户点行动卡按钮
  await handler({
    operator: { open_id: 'ou_owner' },
    action: { value: { a: 'decide', s: 's-2', c: 'call-2', v: 'approve' } },
    context: { open_chat_id: 'oc_chat_1' },
  })
  await wait(60)
  const decideOp = ops.find((item) => item.op === 'decide')
  assert.ok(decideOp, '按钮应调用 decide op')
  assert.equal(decideOp.body.verb, 'approve')
})

test('0.4.0 飞书：文本指令「看」「问」「答」「按」「模型」「添加」「移除」都走同一套面板 op', async () => {
  const { gateway, ledger, fake, ops } = makeGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  await run(fake, gateway, '看 1')
  assert.ok(ops.find((item) => item.op === 'detail' && item.body.sessionId === 's-2'))
  await run(fake, gateway, '看 s-2 详细')
  const detailOp = ops.findLast((item) => item.op === 'detail' && item.body.sessionId === 's-2')
  assert.ok(detailOp && detailOp.body.includeTools === false && detailOp.body.recentChat)
  await run(fake, gateway, '问 1 帮我检查一下')
  const askOp = ops.find((item) => item.op === 'ask')
  assert.deepEqual(askOp.body, { sessionId: 's-2', text: '帮我检查一下', mode: 'queue' })
  await run(fake, gateway, '答 1 call-1 2')
  const answerOp = ops.find((item) => item.op === 'answer')
  assert.deepEqual(answerOp.body, { sessionId: 's-2', callId: 'call-1', answers: [{ id: 'q1', selected: ['B'] }] })
  await run(fake, gateway, '按 1 call-2')
  const decideOp = ops.find((item) => item.op === 'decide')
  assert.deepEqual(decideOp.body, { sessionId: 's-2', callId: 'call-2', verb: 'approve' })
  await run(fake, gateway, '模型 1')
  await run(fake, gateway, '模型 1 workbuddy/deepseek')
  const modelOp = ops.find((item) => item.op === 'model.set')
  assert.deepEqual(modelOp.body, { sessionId: 's-2', provider: 'workbuddy', model: 'deepseek' })
  await run(fake, gateway, '添加 session-new')
  assert.deepEqual(ops.find((item) => item.op === 'watch.add').body, { sessionId: 'session-new' })
  await run(fake, gateway, '移除 1')
  assert.deepEqual(ops.find((item) => item.op === 'watch.remove').body, { sessionId: 's-2' })
})

test('bound Feishu DM → one original steward turn while busy; separate explicit helper request',async()=>{
 const {createOps}=await import('../dsh-steward/lib/route.js'),{tmpdir}=await import('node:os')
 let op;const {gateway,ledger,fake}=makeGateway({gateway:{getStewardId:()=>SNAP.stewardId,getCtx:()=>({get})},handle:(name,body,trust)=>{assert.notEqual(name,'snapshot','ordinary DM should not need a snapshot');return op.handle(name,body,trust)}})
 const requests=new Map(),calls=[],created=[];ledger.state.settings.stewardId=SNAP.stewardId
 const srv={list:async()=>{assert.fail('ordinary DM must not inspect helpers')},state:async({sessionId})=>{assert.equal(sessionId,SNAP.stewardId);return {running:true}},prompt:async r=>{calls.push(r);return {accepted:true}},create:async r=>{created.push(r);return {sessionId:'new'}},rename:async()=>{}}
 // Keep existing credential service for this fake gateway; supply the session controller only for busy status.
 const secrets=makeCredentialService();const get=key=>key==='credentials'?secrets:key==='sessionController'?srv:null
 op=createOps({ledger,requests,feishu:gateway,getCtx:()=>({get:k=>k==='sessionController'?srv:null}),getStewardId:()=>SNAP.stewardId})
 await gateway.configure({appId:CRED,appSecret:'secret'});await seedBinding(gateway,ledger)
 try{
   await run(fake,gateway,'可以写个报告吗？');await run(fake,gateway,'/helper '+tmpdir());await run(fake,gateway,'/tasks')
   const said=fake.created.sent.map(x=>x.content).join(' ')
   assert.match(said,/总管家正在忙，消息已排队/);assert.match(said,/待用户/);assert.equal(requests.size,1);assert.equal(calls.length,1)
   const [r]=calls;assert.equal(r.sessionId,SNAP.stewardId);assert.equal(r.mode,'queue');assert.equal(r.content[0].text,'可以写个报告吗？')
   assert.equal(ledger.state.longQueries?.length??0,0)
   gateway.onSessionEvent({id:r.sessionId},{type:'user/message',data:{source:{kind:'user',rpcId:r.requestId},content:r.content}})
   gateway.onSessionEvent({id:r.sessionId},{type:'assistant/message',data:{content:'已接上原会话'}})
   gateway.onSessionEvent({id:r.sessionId},{type:'turn/end',data:{reason:'completed'}})
   await wait(50);assert.match(fake.created.sent.map(x=>x.content).join(' '),/已接上原会话/)
   const cards=fake.created.sent.filter(x=>x.msg_type==='interactive').map(x=>JSON.parse(x.content));const btn=cards.flatMap(c=>c.elements).flatMap(e=>e.actions||[]).find(b=>b.value?.a==='createSession'&&b.value.accept)
   assert.ok(btn?.value?.nonce);const click=async (chat,value)=>{await gateway._internal.handleCardAction({operator:{open_id:'ou_owner'},context:{open_chat_id:chat},action:{value}});await wait(40)}
   await click('other-chat',btn.value);await click('oc_chat_1',{...btn.value,nonce:'fake'});assert.equal(created.length,0);await click('oc_chat_1',btn.value);assert.equal(created.length,1);await click('oc_chat_1',btn.value);assert.equal(created.length,1)
 }finally{gateway.dispose()}
})

test('飞书自然语言直接显示调查收据，不声称总管家正在排队',async()=>{
 const {gateway,ledger,fake}=makeGateway({handle:async(op)=>({ok:true,value:op==='snapshot'?SNAP:{delegation:true,accepted:false,message:'没有空闲助手；请人工选择。'}})})
 await gateway.configure({appId:CRED,appSecret:'secret'});await seedBinding(gateway,ledger)
 await run(fake,gateway,'排查 BD 和 APW 的原始日志')
 const replies=fake.created.sent.map(x=>x.content).join('')
 assert.match(replies,/没有空闲助手/);assert.doesNotMatch(replies,/总管家正在忙/)
 gateway.dispose()
})

test('0.4.2 飞书：自然语言不拦截，自动转给总管家对话（queue），仅指令词开头才执行指令', async () => {
  const { gateway, ledger, fake, ops } = makeGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  // 正常说一句话：不报「不认识的指令」，转成发给总管家（SNAP.stewardId = s-1）的 ask op
  await run(fake, gateway, '帮我看下哪些会话卡住了，谢谢')
  const askOp = ops.find((item) => item.op === 'ask')
  assert.ok(askOp, '自然语言应转给总管家（ask op）')
  assert.equal(askOp.body.sessionId, 's-1')
  assert.equal(askOp.body.text, '帮我看下哪些会话卡住了，谢谢')
  assert.equal(askOp.body.mode, 'queue')
  assert.ok(String(askOp.body.requestId).startsWith('steward-feishu-'), '带上本次转发的 requestId，便于认领回复')
  const said = fake.created.sent.map((item) => item.content).join('\n')
  assert.equal(said.includes('已转给总管家'), false, '0.4.4：转发成功不再发默认回执')
  assert.ok(said.includes('总管家正在忙') && said.includes('插队'), '总管家在跑时应提示已排队并告知可插队')
  assert.equal(said.includes('不认识的指令'), false, '自然语言不应被当成指令拒绝')
  // 总管家这一轮跑完后，回复自动发回原飞书聊天
  const sentBefore = fake.created.sent.length
  const relay = gateway._internal
  relay.onSessionEvent({ id: 's-1' }, { type: 'user/message', data: { source: { kind: 'user', rpcId: askOp.body.requestId }, content: [{ type: 'text', text: '帮我看下哪些会话卡住了，谢谢' }] } })
  relay.onSessionEvent({ id: 's-1' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '有两个会话卡在拍板，已经列在面板里。' }] } } })
  relay.onSessionEvent({ id: 's-1' }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await wait(40)
  const back = fake.created.sent.slice(sentBefore).map((item) => item.content).join('\n')
  assert.ok(back.includes('有两个会话卡在拍板'), '回复应回传到原飞书聊天')
  assert.equal(fake.created.sent[fake.created.sent.length - 1].receive_id, 'oc_chat_1')
  // 文本以指令词开头时才按指令执行（「看」走 detail，不走 ask）
  const beforeOps = ops.length
  await run(fake, gateway, '看 1')
  assert.ok(ops.slice(beforeOps).some((item) => item.op === 'detail' && item.body.sessionId === 's-2'))
  assert.equal(ops.slice(beforeOps).some((item) => item.op === 'ask'), false, '指令词开头的不发 ask')
  // 没有指定总管家时给出可读提示，不乱发 ask
  const noSteward = makeGateway({ snapshot: { ...SNAP, stewardId: null } })
  await noSteward.gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(noSteward.gateway, noSteward.ledger)
  await run(noSteward.fake, noSteward.gateway, '今天有哪些要拍板的？')
  const noSaid = noSteward.fake.created.sent.map((item) => item.content).join('\n')
  assert.ok(noSaid.includes('还没有指定总管家'))
  assert.equal(noSteward.ops.some((item) => item.op === 'ask'), false)
})

test('0.4.4 飞书：总管家空闲时转发提供回执；「插队 <内容>」传 mode=steer 且不提示排队', async () => {
  const idleSnap = {
    ...SNAP,
    rows: SNAP.rows.map((row) => (row.sessionId === 's-1' ? { ...row, status: 'idle', running: false } : row)),
  }
  const { gateway, ledger, fake, ops } = makeGateway({ snapshot: idleSnap })
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  const before = fake.created.sent.length
  await run(fake, gateway, '帮我看下哪些会话卡住了')
  const askOp = ops.find((item) => item.op === 'ask')
  assert.ok(askOp)
  assert.equal(askOp.body.mode, 'queue')
  assert.ok(fake.created.sent.slice(before).some(item => item.content.includes('已接收')))
  // 插队
  fake.created.sent.length = 0
  await run(fake, gateway, '插队 马上停下手上的事')
  const steerOp = ops.filter((item) => item.op === 'ask').pop()
  assert.ok(steerOp)
  assert.equal(steerOp.body.mode, 'steer')
  assert.equal(steerOp.body.text, '马上停下手上的事')
  assert.equal(steerOp.body.sessionId, 's-1')
  assert.ok(fake.created.sent.some(item => item.content.includes('已接收') && !item.content.includes('排队')))
  // 空内容给格式提示
  await run(fake, gateway, '插队')
  assert.ok(fake.created.sent.some((item) => item.content.includes('格式：插队 <内容>')))
})

test('0.4.0 飞书：群聊仅向 @机器人的绑定者返回私聊提示，不读取或发表私有面板', async () => {
  const { gateway, ledger, fake, ops } = makeGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  const group = (openId, text, mentions) => ({
    sender: { sender_id: { open_id: openId }, sender_type: 'user' },
    message: {
      chat_id: 'oc_group', chat_type: 'group', message_type: 'text',
      content: JSON.stringify({ text }), message_id: 'm-g',
      mentions: mentions.map((id) => ({ id: { open_id: id } })),
    },
  })
  const beforeOps = ops.length
  await gateway._internal.handleInbound(group('ou_owner', '面板', []))
  await wait(50)
  assert.equal(ops.length, beforeOps, '群里没 @机器人 不响应')
  await gateway._internal.handleInbound(group('ou_owner', '面板', ['ou_bot']))
  await wait(50)
  assert.equal(ops.length,beforeOps,'群中不能读私有快照')
  assert.equal(fake.created.sent.at(-1).receive_id,'oc_group')
  assert.equal(fake.created.sent.at(-1).msg_type,'text')
  assert.match(JSON.parse(fake.created.sent.at(-1).content).text,/私聊/)
  const afterOps = ops.length
  await gateway._internal.handleInbound(group('ou_stranger', '面板', ['ou_bot']))
  await wait(30)
  assert.equal(ops.length, afterOps, '群里陌生人 @机器人 也不响应')
})

test('0.4.0 飞书：卡片被拒时自动回退纯文本，不丢内容', async () => {
  const { gateway, ledger, fake } = makeGateway({ rejectCards: true })
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  const before = fake.created.sent.length
  const res = await gateway.push()
  assert.equal(res.ok, true)
  assert.equal(res.fallback, true)
  const sent = fake.created.sent.slice(before)
  assert.ok(sent.some((item) => item.msg_type === 'text'), '应回退为纯文本消息')
  assert.ok(sent.filter((item) => item.msg_type === 'text').map((item) => JSON.parse(item.content).text).join('\n').includes('常用会话'))
})

test('0.4.0 飞书：push 支持推送当前会话详情；没有绑定聊天时返回 no-chat', async () => {
  const { gateway, ledger, fake } = makeGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  // 只绑定 openId 没有 chatId（手工造状态）
  await ledger.mutate((state) => {
    state.settings.feishu.boundOpenId = 'ou_owner'
    state.settings.feishu.boundChatId = ''
  })
  const noChat = await gateway.push()
  assert.equal(noChat.ok, false)
  assert.equal(noChat.code, 'steward/feishu-no-chat')
  // 补上 chatId 再推详情
  await ledger.mutate((state) => { state.settings.feishu.boundChatId = 'oc_chat_1' })
  const before = fake.created.sent.length
  const res = await gateway.push({ sessionId: 's-1' })
  assert.equal(res.ok, true)
  const cards = fake.created.sent.slice(before).filter((item) => item.msg_type === 'interactive')
  assert.ok(cards.length >= 1)
  const body = cards.map((item) => item.content).join('\n')
  assert.ok(body.includes('会话：总管家'))
  assert.ok(body.includes('用户：问题'))
  assert.doesNotMatch(body,/待你回答|答 A/)
  assert.match(body,/助手：回答/)
})

test('0.4.0 飞书：disconnect / reset / unbind 清掉对应状态与凭据', async () => {
  const { gateway, ledger, credentials } = makeGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  await gateway.disconnect()
  assert.equal(gateway.status().state, 'stopped')
  assert.equal(ledger.snapshot().settings.feishu.enabled, false)
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  assert.equal(gateway.status().state, 'connected')
  await gateway.unbind()
  assert.equal(gateway.status().bound, null)
  assert.equal(ledger.snapshot().settings.feishu.boundOpenId, null)
  await gateway.reset()
  assert.equal(gateway.status().state, 'unconfigured')
  assert.equal(gateway.status().hasSecret, false)
  assert.equal(ledger.snapshot().settings.feishu.appId, '')
  assert.equal(await credentials.readRecord('steward/feishu'), undefined)
})

test('0.4.0 飞书：autoConnect 在 enabled 且有配置/凭据时自动重连，否则保持停止', async () => {
  const first = makeGateway()
  await first.gateway.configure({ appId: CRED, appSecret: 'secret' })
  first.gateway.dispose()
  const ledgerState = first.ledger
  // 复用一个带状态的台账与凭据
  const credentials = makeCredentialService()
  await credentials.modifyRecord('steward/feishu', async () => ({ kind: 'grant', payload: { appSecret: 'secret' } }))
  const ledger = createLedgerStub({ settings: { ...ledgerState.snapshot().settings } })
  const fake = makeFakeSdk()
  const gateway = createFeishuGateway({
    getCtx: () => ({ get: (name) => (name === 'credentials' ? credentials : undefined) }),
    ledger,
    logger: { warn: () => {} },
    handle: async () => ({ ok: true, value: {} }),
    loadSdk: () => fake.sdk,
  })
  await gateway.autoConnect()
  assert.equal(gateway.status().state, 'connected')
  assert.equal(fake.created.ws.length, 1)
  // enabled=false 时不自动连接
  await ledger.mutate((state) => { state.settings.feishu.enabled = false })
  const credentials2 = makeCredentialService()
  const fake2 = makeFakeSdk()
  const gateway2 = createFeishuGateway({
    getCtx: () => ({ get: (name) => (name === 'credentials' ? credentials2 : undefined) }),
    ledger,
    logger: { warn: () => {} },
    handle: async () => ({ ok: true, value: {} }),
    loadSdk: () => fake2.sdk,
  })
  await gateway2.autoConnect()
  assert.equal(fake2.created.ws.length, 0)
  assert.equal(gateway2.status().state, 'stopped')
})

test('飞书自动重连：启动时凭据服务晚就绪，autoConnect 退避重试后连上长连接', async () => {
  const records = new Map()
  let ready = false
  let reads = 0
  const credentials = {
    async readRecord(key) {
      reads += 1
      if (!ready) throw new Error('credentials service not ready')
      return records.get(key)
    },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next !== undefined) records.set(key, next)
      return records.get(key)
    },
    async deleteRecord(key) { records.delete(key) },
  }
  records.set('steward/feishu', { kind: 'grant', payload: { appSecret: 'secret' } })
  const ledger = createLedgerStub({
    settings: { feishu: { ...DEFAULT_FEISHU_SETTINGS, appId: CRED, enabled: true } },
  })
  const fake = makeFakeSdk()
  const gateway = createFeishuGateway({
    getCtx: () => ({ get: (name) => (name === 'credentials' ? credentials : undefined) }),
    ledger,
    logger: { warn: () => {} },
    handle: async () => ({ ok: true, value: {} }),
    loadSdk: () => fake.sdk,
    autoRetryBaseMs: 5,
    autoRetryMaxMs: 20,
  })
  try {
    await gateway.autoConnect()
    assert.equal(fake.created.ws.length, 0, '凭据未就绪时不应建立长连接')
    assert.equal(gateway.status().state, 'error')
    assert.ok(gateway.status().lastError.includes('凭据'), '应留下可读的失败原因')
    ready = true
    await wait(120)
    assert.equal(fake.created.ws.length, 1, '凭据就绪后应自动重试并建立长连接')
    assert.equal(gateway.status().state, 'connected')
    assert.equal(gateway.status().lastError, null)
    assert.ok(reads >= 2, '应重新读取凭据')
  } finally {
    gateway.dispose()
  }
})

test('飞书自动重连：机器人信息接口临时失败后自动重试连上长连接', async () => {
  const credentials = makeCredentialService()
  await credentials.modifyRecord('steward/feishu', async () => ({ kind: 'grant', payload: { appSecret: 'secret' } }))
  const ledger = createLedgerStub({
    settings: { feishu: { ...DEFAULT_FEISHU_SETTINGS, appId: CRED, enabled: true } },
  })
  const options = { botInfoError: true }
  const fake = makeFakeSdk(options)
  const gateway = createFeishuGateway({
    getCtx: () => ({ get: (name) => (name === 'credentials' ? credentials : undefined) }),
    ledger,
    logger: { warn: () => {} },
    handle: async () => ({ ok: true, value: {} }),
    loadSdk: () => fake.sdk,
    autoRetryBaseMs: 5,
    autoRetryMaxMs: 20,
  })
  try {
    await gateway.autoConnect()
    assert.equal(fake.created.ws.length, 0)
    assert.equal(gateway.status().state, 'error')
    assert.ok(gateway.status().lastError.includes('连接飞书失败'))
    options.botInfoError = false
    await wait(120)
    assert.equal(fake.created.ws.length, 1)
    assert.equal(gateway.status().state, 'connected')
  } finally {
    gateway.dispose()
  }
})

test('飞书连接状态：SDK start() 返回但握手未完成时是连接中，onReady 后才是已连接', async () => {
  const { gateway, fake } = makeGateway({ deferReady: true })
  try {
    await gateway.configure({ appId: CRED, appSecret: 'secret' })
    assert.equal(gateway.status().state, 'connecting')
    assert.notEqual(gateway.status().connectedAt === null, false)
    const ws = fake.created.ws[0]
    ws.ready()
    assert.equal(gateway.status().state, 'connected')
    assert.ok(gateway.status().connectedAt, '握手完成后应记录连接时间')
  } finally {
    gateway.dispose()
  }
})

test('飞书连接状态：长连接启动失败后写入 lastError 并自动重试', async () => {
  let fail = true
  const credentials = makeCredentialService()
  await credentials.modifyRecord('steward/feishu', async () => ({ kind: 'grant', payload: { appSecret: 'secret' } }))
  const ledger = createLedgerStub({
    settings: { feishu: { ...DEFAULT_FEISHU_SETTINGS, appId: CRED, enabled: true } },
  })
  const fake = makeFakeSdk({
    wsStart: (ws) => { if (fail) throw new Error('ws handshake refused'); ws.ready() },
  })
  const gateway = createFeishuGateway({
    getCtx: () => ({ get: (name) => (name === 'credentials' ? credentials : undefined) }),
    ledger,
    logger: { warn: () => {} },
    handle: async () => ({ ok: true, value: {} }),
    loadSdk: () => fake.sdk,
    autoRetryBaseMs: 5,
    autoRetryMaxMs: 20,
  })
  try {
    await gateway.autoConnect()
    assert.equal(gateway.status().state, 'error')
    assert.ok(gateway.status().lastError.includes('启动飞书长连接失败'))
    fail = false
    await wait(120)
    assert.equal(gateway.status().state, 'connected')
    assert.ok(fake.created.ws.length >= 2, '应重新创建 WSClient 并连上')
  } finally {
    gateway.dispose()
  }
})

test('飞书连接状态：握手超时记为错误并自动重试', async () => {
  const credentials = makeCredentialService()
  await credentials.modifyRecord('steward/feishu', async () => ({ kind: 'grant', payload: { appSecret: 'secret' } }))
  const ledger = createLedgerStub({
    settings: { feishu: { ...DEFAULT_FEISHU_SETTINGS, appId: CRED, enabled: true } },
  })
  const fake = makeFakeSdk({ deferReady: true })
  const gateway = createFeishuGateway({
    getCtx: () => ({ get: (name) => (name === 'credentials' ? credentials : undefined) }),
    ledger,
    logger: { warn: () => {} },
    handle: async () => ({ ok: true, value: {} }),
    loadSdk: () => fake.sdk,
    handshakeTimeoutMs: 10,
    autoRetryBaseMs: 200,
    autoRetryMaxMs: 20,
  })
  try {
    await gateway.autoConnect()
    assert.equal(gateway.status().state, 'connecting')
    await wait(30)
    assert.equal(gateway.status().state, 'error')
    assert.ok(gateway.status().lastError.includes('握手'))
    await wait(260)
    assert.ok(fake.created.ws.length >= 2, '握手超时后应自动重试')
  } finally {
    gateway.dispose()
  }
})

test('飞书连接状态：用户主动断开后自动重试不会重新连接', async () => {
  const credentials = makeCredentialService()
  await credentials.modifyRecord('steward/feishu', async () => ({ kind: 'grant', payload: { appSecret: 'secret' } }))
  const ledger = createLedgerStub({
    settings: { feishu: { ...DEFAULT_FEISHU_SETTINGS, appId: CRED, enabled: true } },
  })
  const fake = makeFakeSdk({ deferReady: true })
  const gateway = createFeishuGateway({
    getCtx: () => ({ get: (name) => (name === 'credentials' ? credentials : undefined) }),
    ledger,
    logger: { warn: () => {} },
    handle: async () => ({ ok: true, value: {} }),
    loadSdk: () => fake.sdk,
    handshakeTimeoutMs: 10,
    autoRetryBaseMs: 5,
    autoRetryMaxMs: 20,
  })
  try {
    await gateway.autoConnect()
    await gateway.disconnect()
    await wait(80)
    assert.equal(fake.created.ws.length, 1)
    assert.equal(gateway.status().state, 'stopped')
    assert.equal(ledger.snapshot().settings.feishu.enabled, false)
  } finally {
    gateway.dispose()
  }
})

// ───────────── 0.4.4 提问主动推送与作答 ─────────────

function makeAnswerGateway(answerResults = ['answered', 'answered']) {
  const queue = [...answerResults]
  const ops = []
  const handle = async (op, body) => {
    ops.push({ op, body })
    if (op === 'snapshot') return { ok: true, value: SNAP }
    if (op === 'detail') return { ok: true, value: DETAIL }
    if (op === 'answer') {
      const status = queue.length > 0 ? queue.shift() : 'answered'
      if (status === 'answered') return { ok: true, value: { status: 'answered', message: '已提交答案。' } }
      return { ok: true, value: { status, message: '这个提问还处于 open（模型仍在跑、尚未挂起），不能提交；等它变成 continued 再答。' } }
    }
    if (op === 'ask') return { ok: true, value: { accepted: true } }
    if (op === 'watch.add' || op === 'watch.remove') return { ok: true, value: {} }
    return { ok: false, error: { code: 'steward/unknown-op', message: 'unknown op ' + op } }
  }
  const base = makeGateway({ handle })
  return { ...base, ops }
}

test('0.4.4 飞书：范围内会话出现提问时主动推送到绑定聊天（含选项按钮），不重复推送', async () => {
  const { gateway, ledger, fake, ops } = makeAnswerGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  const before = fake.created.sent.length
  gateway._internal.syncQuestions('s-1')
  await wait(60)
  const pushed = fake.created.sent.slice(before).filter((item) => item.msg_type === 'interactive')
  assert.ok(pushed.length >= 1, '应把提问推成互动卡片')
  assert.equal(pushed[0].receive_id, 'oc_chat_1')
  const text = pushed.map((item) => item.content).join('\n')
  assert.ok(text.includes('待你回答'))
  assert.ok(text.includes('选一个'))
  assert.ok(text.includes('答 A'))
  assert.ok(text.includes('答 B'))
  assert.ok(text.includes('答 s-1 call-1'))
  assert.equal(text.includes('最近 0'), false)
  // 按钮带 ans 值
  const card = JSON.parse(pushed[0].content)
  const action = card.elements.find((el) => el.tag === 'action')
  assert.ok(action.actions.some((btn) => btn.value.a === 'ans' && btn.value.s === 's-1' && btn.value.c === 'call-1' && btn.value.q === 'q1'))
  // 同一次同步或再次同步不会重复推同一提问
  const countBefore = fake.created.sent.length
  await gateway._internal.syncQuestions('s-1')
  await wait(30)
  assert.equal(fake.created.sent.length, countBefore, '同一提问不应重复推送')
  // 范围外会话不推
  const opsBefore = ops.length
  await gateway._internal.syncQuestions('x-9')
  await wait(30)
  assert.equal(ops.slice(opsBefore).some((item) => item.op === 'detail' && item.body.sessionId === 'x-9'), false, '范围外会话不应读取详情')
})

test('0.4.4 飞书：未绑定聊天时提问不推送也不读详情', async () => {
  const { gateway, fake, ops } = makeAnswerGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  const opsBefore = ops.length
  await gateway._internal.syncQuestions('s-1')
  await wait(30)
  assert.equal(ops.slice(opsBefore).length, 0, '未绑定聊天时不做任何 op')
  assert.equal(fake.created.sent.filter((item) => item.msg_type === 'interactive').length, 0)
})

test('0.4.4 飞书：tool/call 事件驱动提问推送；无范围限制的会话事件直接忽略', async () => {
  const { gateway, ledger, fake } = makeAnswerGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  const before = fake.created.sent.length
  gateway.onSessionEvent({ id: 'x-9' }, { type: 'tool/call', data: { callId: 'call-x', name: 'ask_user_question', arguments: {} } })
  await wait(180)
  assert.equal(fake.created.sent.length, before, '范围外会话的提问事件不应推送')
  gateway.onSessionEvent({ id: 's-1' }, { type: 'tool/call', data: { callId: 'call-1', name: 'ask_user_question', arguments: {} } })
  await wait(200)
  const pushed = fake.created.sent.slice(before).filter((item) => item.msg_type === 'interactive')
  assert.ok(pushed.length >= 1, 'tool/call 应触发一次异步推送')
})

test('0.4.4 飞书：提问 open 时答案先暂存，后续同步发现可答后自动提交并回执', async () => {
  const { gateway, ledger, fake, ops } = makeAnswerGateway(['not-ready', 'answered'])
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  const handler = fake.created.dispatchers[0].handlers['card.action.trigger']
  const before = fake.created.sent.length
  await handler({
    operator: { open_id: 'ou_owner' },
    action: { value: { a: 'ans', s: 's-1', c: 'call-1', q: 'q1', v: ['A'] } },
    context: { open_chat_id: 'oc_chat_1' },
  })
  await wait(60)
  const firstText = fake.created.sent.slice(before).map((item) => item.content).join('\n')
  assert.ok(firstText.includes('答案已先记下'), 'not-ready 时应告知答案已暂存')
  assert.equal(gateway._internal.pendingAnswers.size, 1)
  // 提问挂起后（tool/call 被跟踪、随后 tool/result）自动重提交
  const answersBefore = ops.filter((item) => item.op === 'answer').length
  gateway.onSessionEvent({ id: 's-1' }, { type: 'tool/call', data: { callId: 'call-1', name: 'ask_user_question', arguments: {} } })
  gateway.onSessionEvent({ id: 's-1' }, { type: 'tool/result', data: { message: { toolCallId: 'call-1', content: [] } } })
  await wait(250)
  assert.equal(ops.filter((item) => item.op === 'answer').length, answersBefore + 1, 'tool/result 后应重试提交')
  assert.equal(gateway._internal.pendingAnswers.size, 0, '提交成功后清掉暂存')
  assert.ok(fake.created.sent.map((item) => item.content).join('\n').includes('回答结果：answered'))
})

test('0.4.4 飞书：暂存答案在后续同步里自动提交并回执；stale 后清理不再重试', async () => {
  const { gateway, ledger, fake, ops } = makeAnswerGateway(['not-ready', 'answered', 'stale'])
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  const handler = fake.created.dispatchers[0].handlers['card.action.trigger']
  const before = fake.created.sent.length
  await handler({
    operator: { open_id: 'ou_owner' },
    action: { value: { a: 'ans', s: 's-1', c: 'call-1', q: 'q1', v: ['A'] } },
    context: { open_chat_id: 'oc_chat_1' },
  })
  await wait(60)
  assert.ok(fake.created.sent.slice(before).map((item) => item.content).join('\n').includes('答案已先记下'))
  assert.equal(gateway._internal.pendingAnswers.size, 1)
  const answersBefore = ops.filter((item) => item.op === 'answer').length
  await gateway._internal.syncQuestions('s-1')
  await wait(30)
  assert.equal(ops.filter((item) => item.op === 'answer').length, answersBefore + 1, '暂存答案应自动重提交一次')
  assert.equal(gateway._internal.pendingAnswers.size, 0, '提交成功后清掉暂存')
  const afterText = fake.created.sent.slice(before).map((item) => item.content).join('\n')
  assert.ok(afterText.includes('回答结果：answered'))
})

test('0.4.4 飞书：文本「答 <会话> <callId> <答案>」走暂存路径，open 时先记下', async () => {
  const { gateway, ledger, fake } = makeAnswerGateway(['not-ready'])
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  const before = fake.created.sent.length
  await run(fake, gateway, '答 1 call-1 A')
  const text = fake.created.sent.slice(before).map((item) => item.content).join('\n')
  assert.ok(text.includes('答案已先记下'))
  assert.equal(gateway._internal.pendingAnswers.size, 1)
})

// ───────────── 0.4.5 回复排版：管道表格与本地链接 ─────────────

test('0.4.5 飞书：convertMarkdownTables 把 GFM 管道表格改成按行分条，不再残留管道与分隔行', () => {
  const md = [
    '目前没有会话挂着提问或行动卡需要你立即拍板。',
    '',
    '| 会话 | 待处理事项 |',
    '|---|---|',
    '| 前后端拉取更新并检查一致性（smallY） | 后端 [README.md](<D:\\Develop\\Projects\\work\\smallY\\tour\\README.md>) 的更新还没提交；需要提交推送的话告诉我。 |',
    '| 整理 ori 启用的动作关键帧 | 300×300 的帧和重新录制的实机 GIF 已更新到 ori-actions.html，等你打开验收。 |',
    '| 智慧树课程章节自动化脚本 | 弹题自动作答的修复已通过本地夹具测试，还没在真实课程里验证。 |',
    '',
    '之后还有别的。',
  ].join('\n')
  const converted = convertMarkdownTables(md)
  assert.equal(converted.includes('|'), false, '不应残留管道符号')
  assert.equal(converted.includes('---'), false, '不应残留分隔行')
  assert.ok(converted.includes('前后端拉取更新并检查一致性（smallY）'))
  assert.ok(converted.includes('· 待处理事项：'))
  assert.ok(converted.includes('整理 ori 启用的动作关键帧'))
  assert.ok(converted.includes('之后还有别的。'))
  // 普通文本里的竖线不受影响，非表格内容原样保留
  const plain = 'a | b 不是表格\n第二行'
  assert.equal(convertMarkdownTables(plain), plain)
  // 只有表头+分隔符没有数据行也不崩
  assert.ok(convertMarkdownTables('| A | B |\n|---|---|').includes('A / B'))
  // 转义竖线算单元格内的字符
  const escaped = '| 列 | 值 |\n|---|---|\n| x | a \\| b |'
  const out = convertMarkdownTables(escaped)
  assert.ok(out.includes('a | b'))
})

test('0.4.5 飞书：sanitizeLocalLinks 把本机文件链接改成「文字（路径）」，保留外链', () => {
  const input = '看 [README.md](<D:\\Develop\\Projects\\work\\smallY\\README.md>) 和 [官网](https://example.com)'
  const out = sanitizeLocalLinks(input)
  assert.ok(out.includes('README.md（D:\\Develop\\Projects\\work\\smallY\\README.md）'))
  assert.equal(out.includes('<D:'), false, '不应残留尖括号包裹的本地路径')
  assert.ok(out.includes('[官网](https://example.com)'), '外部链接保持不变')
  const fileLink = sanitizeLocalLinks('[x](file:///D:/a/b.txt)')
  assert.ok(fileLink.includes('D:/a/b.txt'), 'file:// 链接也应转为可读路径')
  assert.equal(fileLink.includes('](file://'), false)
})

test('0.4.5 飞书：formatReplyText 同时处理表格与本地链接；looksLikeMarkdown 判断富文本', () => {
  const md = '| 会话 | 事项 |\n|---|---|\n| A | [说明](<D:\\x\\y.md>) |'
  const out = formatReplyText(md)
  assert.equal(out.includes('|'), false)
  assert.ok(out.includes('说明（D:\\x\\y.md）'))
  assert.equal(looksLikeMarkdown('普通一句话'), false)
  assert.equal(looksLikeMarkdown('**加粗**'), true)
  assert.equal(looksLikeMarkdown('1. 第一项\n2. 第二项'), true)
})

test('0.4.5 飞书：回传的表格回复走互动卡片，卡片被拒时回退纯文本且不再有管道表格', async () => {
  const { gateway, ledger, fake, ops } = makeGateway()
  await gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(gateway, ledger)
  await run(fake, gateway, '现在有什么要处理的吗')
  const askOp = ops.find((item) => item.op === 'ask')
  const relay = gateway._internal
  relay.onSessionEvent({ id: 's-1' }, { type: 'user/message', data: { source: { kind: 'user', rpcId: askOp.body.requestId }, content: [{ type: 'text', text: '现在有什么要处理的吗' }] } })
  relay.onSessionEvent({ id: 's-1' }, {
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text: '有几件收尾事项：\n\n| 会话 | 待处理事项 |\n|---|---|\n| A | 还没提交 |\n| B | 等你验收 |' }] } },
  })
  const before = fake.created.sent.length
  relay.onSessionEvent({ id: 's-1' }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await wait(60)
  const sent = fake.created.sent.slice(before)
  assert.ok(sent.some((item) => item.msg_type === 'interactive'), '含表格的回复应走互动卡片')
  const cardText = sent.filter((item) => item.msg_type === 'interactive').map((item) => item.content).join('\n')
  assert.equal(cardText.includes('|'), false)
  assert.ok(cardText.includes('待处理事项'))
  assert.ok(cardText.includes('A') && cardText.includes('还没提交'))
  // 卡片被拒：回退纯文本，同样没有管道表格
  const rejected = makeGateway({ rejectCards: true })
  await rejected.gateway.configure({ appId: CRED, appSecret: 'secret' })
  await seedBinding(rejected.gateway, rejected.ledger)
  await run(rejected.fake, rejected.gateway, '现在有什么要处理的吗')
  const rejectedAsk = rejected.ops.find((item) => item.op === 'ask')
  const r2 = rejected.gateway._internal
  r2.onSessionEvent({ id: 's-1' }, { type: 'user/message', data: { source: { kind: 'user', rpcId: rejectedAsk.body.requestId }, content: [] } })
  r2.onSessionEvent({ id: 's-1' }, {
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text: '**汇总**\n\n| 会话 | 事项 |\n|---|---|\n| A | 待验收 |' }] } },
  })
  const rejectedBefore = rejected.fake.created.sent.length
  r2.onSessionEvent({ id: 's-1' }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await wait(60)
  const rejectedSent = rejected.fake.created.sent.slice(rejectedBefore)
  const fallback = rejectedSent.filter((item) => item.msg_type === 'text').map((item) => JSON.parse(item.content).text).join('\n')
  assert.ok(fallback.includes('事项'))
  assert.ok(fallback.includes('待验收'))
  assert.equal(fallback.includes('|'), false, '纯文本回退也不应有管道表格')
})

test('飞书原消息回表情，权限不足时回退文字，排班指令调用共享调度', async () => {
  const { gateway, ledger, fake, ops } = makeGateway()
  await gateway.configure({ appId:CRED, appSecret:'secret' })
  await seedBinding(gateway, ledger)
  await gateway.connect()
  const reactions = []
  const im = fake.created.clients.at(-1).im
  im.messageReaction = { create: async payload => { reactions.push(payload); return { code:0 } } }
  await run(fake,gateway,'插队 请检查')
  assert.match(reactions[0].path.message_id,/^m/)
  assert.equal(reactions[0].data.reaction_type.emoji_type,'OK')
  assert.ok(!fake.created.sent.some(item => item.content.includes('已接收')))
  im.messageReaction.create = async () => ({ code:999 })
  await run(fake,gateway,'插队 再检查')
  assert.ok(fake.created.sent.some(item => item.content.includes('已接收')))
  await run(fake,gateway,'排班 2099-01-02 09:30 检查报告')
  assert.deepEqual(ops.find(x=>x.op==='plan').body,{action:'add',text:'检查报告',at:+new Date('2099-01-02T09:30')})
  gateway.dispose()
})

test('完整网页面板始终按 open_id 私发，群聊不能收到分享链接', async () => {
  const { gateway, ledger, fake } = makeGateway()
  await gateway.configure({ appId:CRED, appSecret:'secret' })
  await seedBinding(gateway,ledger)
  await gateway.pushLink('https://example.org/viewer','write')
  const sent = fake.created.sent.at(-1)
  assert.equal(sent.receive_id,'ou_owner')
  assert.equal(JSON.parse(sent.content).elements[1].actions[0].url,'https://example.org/viewer')
  await gateway.unbind()
  await assert.rejects(gateway.pushLink('https://example.org/viewer','view'))
  gateway.dispose()
})

test('飞书连接获取头像、手动刷新与异常保留，切换应用清除旧头像', async () => {
  const options = { avatarUrl: 'https://example.org/bot.png' }
  const {gateway,ledger} = makeGateway(options)
  try {
    await gateway.configure({appId:CRED,appSecret:'secret'})
    assert.equal(gateway.status().bot.avatarUrl,options.avatarUrl)
    options.avatarUrl = 'https://example.org/new.png'
    await gateway.refreshAvatar()
    assert.equal(ledger.snapshot().settings.feishu.avatarUrl,options.avatarUrl)
    options.avatarUrl = 'file:///test'
    await assert.rejects(gateway.refreshAvatar())
    assert.equal(gateway.status().bot.avatarUrl,'https://example.org/new.png')
    await gateway.configure({appId:'cli_0123456789abcdef',domain:'lark',appSecret:'second'})
    assert.equal(ledger.snapshot().settings.feishu.avatarUrl,'')
    await gateway.disconnect()
    await assert.rejects(gateway.refreshAvatar())
  } finally { gateway.dispose() }
})

test('原生面板支持菜单、备忘、验收与派单，无需网页分享',async()=>{
  const {gateway,ledger,fake,ops}=makeGateway({snapshot:{...SNAP,memos:[{id:'r',kind:'review',text:'检查报表',source:'管家'}]}})
  await gateway.configure({appId:CRED,appSecret:'secret'})
  await seedBinding(gateway,ledger)
  const menu=fake.created.dispatchers.at(-1).handlers['application.bot.menu_v6']
  const open = open_id=>menu({operator:{operator_id:{open_id}},event_key:'steward_panel'})
  open('other')
  await wait(20)
  assert.equal(fake.created.sent.length,0)
  open('ou_owner')
  await wait(20)
  const content = fake.created.sent.at(-1).content
  for(const label of ['总览图','待办','待验收','派单','检查报表']) assert.ok(content.includes(label),label)
  const main = JSON.parse(content)
  const visible = main.elements.filter(e => e.tag === 'action').flatMap(e => e.actions).map(b => b.text.content)
  assert.deepEqual(visible, ['待答', '刷新', '看总管家', '常用列表', '汇总', '强制汇总'])
  assert.equal(main.elements[1].tag, 'action', '高频操作紧跟状态摘要')
  const more = main.elements.find(e => e.tag === 'collapsible_panel' && e.header.title.content === '更多操作与会话')
  assert.ok(more && more.expanded===false)
  assert.ok(more.elements.every(row=>row.tag==='column_set'&&row.flex_mode==='flow'),'不能在折叠容器里嵌根级 action')
  const secondary = more.elements.flatMap(row=>row.columns.flatMap(column=>{
    assert.equal(column.tag,'column')
    assert.equal(column.elements.length,1)
    const b=column.elements[0]
    assert.equal(b.tag,'button');assert.equal(b.width,'fill')
    assert.equal(b.value,undefined);assert.equal(b.behaviors.length,1)
    assert.equal(b.behaviors[0].type,'callback')
    return column.elements
  }))
  assert.deepEqual(secondary.slice(0,7).map(b=>[b.text.content,b.behaviors[0].value.a,b.behaviors[0].value.kind]),
    [['总览图','overview',undefined],['待办','memo','todo'],['待验收','memo','review'],['排班表','agenda',undefined],
      ['时间线','history',undefined],['提纲','outline',undefined],['派单','compose','chat']])
  const dispatch=secondary.find(b=>b.text.content==='派单')
  const dispatchValue=dispatch.behaviors[0].value
  assert.notEqual(dispatch.type,'primary')
  assert.equal(dispatchValue.ui,'panel')
  await gateway._internal.handleCardAction({operator:{open_id:'other'},action:{value:dispatchValue}})
  assert.ok(!ledger.snapshot().audit.some(x => x.action === 'feishu-panel-click'))
  await run(fake,gateway,'待办 整理图表')
  assert.ok(ops.some(x=>x.op==='memo' && x.body.text==='整理图表'))
  const click=async(value,form_value)=>{
    await gateway._internal.handleCardAction({operator:{open_id:'ou_owner'},action:{value,form_value}})
    await wait(20)
  }
  await click({a:'memo',kind:'review'})
  const check=JSON.parse(fake.created.sent.at(-1).content).elements.find(e=>e.tag==='action').actions[0].value
  await click(check)
  assert.ok(ops.some(x=>x.op==='memo' && x.body.id==='r' && x.body.done===true))
  await click(dispatchValue)
  const clicks = ledger.snapshot().audit.filter(x => x.action === 'feishu-panel-click')
  assert.equal(clicks.length, 1)
  assert.equal(clicks[0].target, 'dispatch')
  assert.equal(clicks[0].after, undefined)
  const value=JSON.parse(fake.created.sent.at(-1).content).body.elements[1].elements[1].behaviors[0].value
  await click(value,{instruction:'请整理进度'})
  await click(value,{instruction:'请整理进度'})
  assert.equal(ops.filter(x=>x.op==='ask' && x.body.text==='请整理进度').length,1)
  assert.ok(!ops.some(x=>x.op.startsWith('share')))
  await click({a:'overview'})
  assert.ok(fake.created.sent.at(-1).content.includes('总管家面板'))
  gateway.dispose()
})

async function seedBinding(gateway, ledger) {
  await ledger.mutate((state) => {
    state.settings.feishu.boundOpenId = 'ou_owner'
    state.settings.feishu.boundChatId = 'oc_chat_1'
    state.settings.feishu.boundAt = new Date().toISOString()
  })
  return ledger.snapshot().settings.feishu
}

function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)) }

async function run(fake, gateway, text) {
  await gateway._internal.handleInbound({
    sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
    message: { chat_id: 'oc_chat_1', chat_type: 'p2p', message_type: 'text', content: JSON.stringify({ text }), message_id: 'm' + Math.random() },
  })
  await wait(40)
}

test('长回复只投递一张折叠卡片，拒卡时只退回一条短文本',async()=>{
  for (const rejectCards of [false,true]) {
    const {gateway,ledger,fake,ops}=makeGateway({rejectCards})
    await gateway.configure({appId:CRED,appSecret:'secret'})
    await seedBinding(gateway,ledger)
    await run(fake,gateway,'请检查进度')
    const rpcId=ops.find(x=>x.op==='ask').body.requestId
    const emit=(type,data)=>gateway.onSessionEvent({id:'s-1'},{type,data})
    emit('user/message',{source:{rpcId}})
    emit('assistant/message',{content:'**发布**\n准备中\n\n**测试**\n'+'内容'.repeat(15000)})
    const before=fake.created.sent.length
    emit('turn/end',{})
    await wait(50)
    const sent=fake.created.sent.slice(before).filter(m=>m.msg_type===(rejectCards?'text':'interactive'))
    assert.equal(sent.length,1)
    if (rejectCards) assert.ok(JSON.parse(sent[0].content).text.length<=1200)
    else {
      assert.match(sent[0].content,/collapsible_panel/)
      assert.match(sent[0].content,/"tag":"hr"/)
      assert.ok(Buffer.byteLength(sent[0].content)<=24000)
    }
    gateway.dispose()
  }
})

test('自动通知触发的管家总结在回合结束主动私发，长卡片逐页可读到末尾',async t=>{
  const {gateway,ledger,fake}=makeGateway()
  t.after(()=>gateway.dispose())
  await gateway.configure({appId:CRED,appSecret:'secret'})
  await seedBinding(gateway,ledger)
  ledger.state.settings.stewardId='chief'
  const emit=(type,data)=>gateway.onSessionEvent({id:'chief'},{type,data})
  emit('user/message',{source:{rpcId:'ordinary'}})
  emit('assistant/message',{content:'不应推送的私聊'})
  emit('turn/end',{})
  assert.equal(fake.created.sent.length,0)
  emit('user/message',{source:{rpcId:'steward-auto-123'},content:'[自动通知]\n- 【研发】小程序（s-2）'})
  emit('assistant/message',{message:{content:'管家总结开头'+'中文'.repeat(8000)+'最后验证完成'}})
  emit('turn/end',{})
  emit('turn/end',{})
  await wait(30)
  assert.equal(fake.created.sent.length,1)
  let message=fake.created.sent.at(-1)
  assert.equal(message.receive_id,'ou_owner')
  assert.match(message.content,/管家总结开头/)
  assert.doesNotMatch(message.content,/私聊|省略|其余内容/)
  for(let i=0;i<10;i++){
    const payload=JSON.parse(message.content)
    const next=payload.elements.flatMap(e=>e.actions||[]).find(a=>a.text.content==='下一页正文')
    if(!next) break
    await gateway._internal.processAction(next.value,{openId:'ou_owner',chatId:'oc_chat_1',privateContext:true})
    message=fake.created.sent.at(-1)
    assert.ok(Buffer.byteLength(message.content)<24000)
  }
  assert.match(message.content,/最后验证完成/)
})

test('按关键词搜索模型，按钮保留会话和切换时机',async t=>{
  const calls=[]
  const {gateway,ledger,fake}=makeGateway({handle:async(op,body)=>{
    calls.push({op,body})
    const value=op==='snapshot'?SNAP:op==='model.catalog'?{groups:[{id:'p',models:[{id:'flash'},{id:'other'}]}]}:{queued:true,note:'等待'}
    return {ok:true,value}
  }})
  t.after(()=>gateway.dispose())
  await gateway.configure({appId:CRED,appSecret:'secret'})
  await seedBinding(gateway,ledger)
  await run(fake,gateway,'模型 小程序 fla')
  const card=JSON.parse(fake.created.sent.at(-1).content)
  const buttons=card.elements.flatMap(e=>e.actions||[])
  assert.deepEqual(buttons.map(b=>b.value.interrupt),[false,true])
  await gateway._internal.processAction(buttons[1].value,{openId:'ou_owner'})
  assert.deepEqual(calls.at(-1).body,{sessionId:'s-2',provider:'p',model:'flash',interrupt:true})
})

test('巡查告警初次私发，重复异常只更新原卡，恢复提示一次',async()=>{
  const {gateway,ledger,fake}=makeGateway()
  try {
    await gateway.configure({appId:CRED,appSecret:'secret'})
    await seedBinding(gateway,ledger)
    ledger.state.settings.stewardId='s-1'
    const incident={id:'incident-test',owner:'s-1',sessionId:'s-2',title:'登录巡查',issueKey:'login',
      status:'anomaly',severity:'warning',detail:'登录失败',count:1,updatedAt:2000,transitionAt:2000}
    ledger.state.patrolIncidents=[incident]
    const before=fake.created.sent.length
    await gateway.pushPatrol({incident,transition:true})
    assert.equal(fake.created.sent.length,before+1)
    assert.equal(fake.created.sent.at(-1).receive_id,'ou_owner')
    assert.match(fake.created.sent.at(-1).content,/定时巡查/)
    assert.ok(incident.feishuReceipt?.messageId)
    const patchCalls=[]
    const client=fake.created.clients.at(-1)
    client.im.message.patch=async req=>{patchCalls.push(req);return {code:0}}
    Object.assign(incident,{count:2,updatedAt:3000,detail:'仍然登录失败'})
    await gateway.pushPatrol({incident,transition:false})
    assert.equal(fake.created.sent.length,before+1)
    assert.equal(patchCalls.length,1)
    assert.equal(patchCalls[0].path.message_id,incident.feishuReceipt.messageId)
    assert.match(patchCalls[0].data.content,/仍然登录失败/)
    Object.assign(incident,{status:'recovered',detail:'登录恢复',transitionAt:4000,updatedAt:4000})
    await gateway.pushPatrol({incident,transition:true})
    assert.equal(fake.created.sent.length,before+2)
    assert.match(fake.created.sent.at(-1).content,/已恢复/)
    await gateway.pushPatrol({incident,transition:false})
    assert.equal(fake.created.sent.length,before+2)
  } finally {gateway.dispose()}
})

test('registered Feishu inbound path recognizes standalone and captioned user images, refuses multi-image posts',async()=>{
  const staged=[],delivered=[];const img={allowed:id=>id==='s-1'||id==='s-2',stage:async args=>{staged.push(await args.read());return {id:'a'.repeat(24)}},deliver:async req=>{delivered.push(req);return {state:'accepted'}}}
  const {gateway,ledger,fake}=makeGateway({gateway:{images:img}});try{
    await gateway.configure({appId:CRED,appSecret:'secret'});await seedBinding(gateway,ledger);await ledger.mutate(s=>{s.settings.stewardId='s-1'})
    const client=fake.created.clients.at(-1);client.im.messageResource={get:async()=>({getReadableStream:()=> (async function*(){yield Buffer.from('fixture')})()})}
    const event=(id,type,content)=>({sender:{sender_type:'user',sender_id:{open_id:'ou_owner'}},message:{message_id:id,chat_id:'oc_chat_1',chat_type:'p2p',message_type:type,content:JSON.stringify(content)}})
    const msg=event('single','image',{image_key:'key'})
    await gateway._internal.handleInbound(msg);await gateway._internal.handleInbound(msg)
    const post=(id,parts)=>event(id,'post',{zh_cn:{content:[parts]}})
    await gateway._internal.handleInbound(post('caption',[{tag:'text',text:'看一下'},{tag:'img',image_key:'key2'}]))
    await gateway._internal.handleInbound(post('many',[{tag:'img',image_key:'key'},{tag:'img',image_key:'key2'}]))
    assert.equal(staged.length,2);assert.deepEqual(delivered.map(x=>[x.target,x.caption]),[['s-1',''],['s-1','看一下']])
    assert.ok(fake.created.sent.some(p=>p.content.includes('多图未投递')))
  }finally{gateway.dispose()}
})

test('mock SDK receives owner text while a panel share lookup and an owner export are in flight',async()=>{
  const {createOps}=await import('../dsh-steward/lib/route.js')
  const {createConfirmsStub}=await import('./helpers.mjs')
  let release,entered,accepted;const pending=new Promise(r=>release=r),seen=new Promise(r=>entered=r),ticket=new Promise(r=>accepted=r)
  const deps={getCtx:()=>({get:k=>k==='liveshareShares'?{list:()=>{entered();return pending}}:null}),
    ledger:createLedgerStub(),confirms:createConfirmsStub(),getStewardId:()=>null,
    logger:{records:Array.from({length:1200},(_,i)=>({message:('synthetic note '+i+' ').repeat(40)}))}}
  const panel=createOps(deps),snap=panel.handle('snapshot',{});await seen
  const {gateway,ledger,fake}=makeGateway({gateway:{getStewardId:()=>'s-1'},handle:async(op)=>{
    assert.equal(op,'ask');accepted();return {ok:true,value:{accepted:true}}}})
  try{
    await gateway.configure({appId:CRED,appSecret:'secret'});await seedBinding(gateway,ledger)
    const exporting=panel.handle('diagnostics',{action:'preview',token:'test',paged:true},{ownerHttp:true})
    const deliver=fake.created.dispatchers.at(-1).handlers['im.message.receive_v1']
    const ack=deliver({sender:{sender_id:{open_id:'ou_owner'},sender_type:'user'},message:{
      message_id:'synthetic-check',chat_id:'oc_chat_1',chat_type:'p2p',message_type:'text',content:JSON.stringify({text:'请检查进度'})}})
    assert.equal(ack,undefined)
    await ticket
    assert.notEqual((await panel.handle('diagnostics',{action:'status',token:'test'},{ownerHttp:true})).value.stage,'idle')
    release({shares:[]});assert.ok((await snap).ok);assert.ok((await exporting).ok)
  }finally{release({shares:[]});gateway.dispose()}
})

test('guarded Feishu reply carries exact-turn system receipt, never reuses it for another binding',async()=>{
 const seen=[]
 const {gateway,ledger,fake,ops}=makeGateway({gateway:{orchestration:{footer:rpc=>{seen.push(rpc);return '【系统任务回执】本轮未创建新任务。'}}}})
 try{
  await gateway.configure({appId:CRED,appSecret:'secret'});await seedBinding(gateway,ledger)
  async function deliver(text,change=false){
   await run(fake,gateway,text);const rpc=ops.filter(x=>x.op==='ask').at(-1).body.requestId
   const n=fake.created.sent.length,evt=(type,data)=>gateway.onSessionEvent({id:'s-1'},{type,data})
   evt('user/message',{source:{kind:'user',rpcId:rpc},content:[{type:'text',text}]})
   evt('assistant/message',{content:'模型文字不代表实际接单。'})
   if(change)ledger.state.settings.feishu.boundAt=Date.now()+10000
   evt('turn/end',{turn:1,reason:{kind:'completed'}});await wait(45)
   return {rpc,text:fake.created.sent.slice(n).map(x=>x.content).join(' ')}
  }
  const a=await deliver('帮我看看最近情况');assert.match(a.text,/系统任务回执/);assert.match(a.text,/模型文字/);assert.ok(seen.includes(a.rpc))
  const b=await deliver('然后呢',true);assert.equal(b.text,'')
 }finally{gateway.dispose()}
})

test('bound Feishu summary command releases inbound handler; next real chat reply arrives while report is pending',async t=>{
 const operations=[];let pending=true
 const {gateway,ledger,fake}=makeGateway({handle:async(op,body,auth)=>{operations.push({op,body,auth});if(op==='snapshot')return {ok:true,value:SNAP};if(op==='summary.enqueue'){assert.equal(auth.privateOwner.openId,'ou_owner');return {ok:true,value:{queued:true,message:'后台汇总 S-demo 已登记。'}}}return {ok:true,value:{accepted:true}}}})
 t.after(()=>gateway.dispose());await gateway.configure({appId:CRED,appSecret:'secret'});await seedBinding(gateway,ledger)
 await run(fake,gateway,'强制汇总');assert.ok(fake.created.sent.some(m=>m.content.includes('S-demo')));assert.equal(operations.find(o=>o.op==='summary.enqueue').body.force,true)
 await run(fake,gateway,'按原方案继续聊');const ask=operations.find(o=>o.op==='ask');assert.equal(ask.body.sessionId,'s-1')
 const emit=(type,data)=>gateway.onSessionEvent({id:'s-1'},{type,data})
 emit('user/message',{source:{kind:'user',rpcId:ask.body.requestId},content:'按原方案继续聊'});emit('assistant/message',{content:'收到你的新问题'});emit('turn/end',{reason:'completed'})
 await wait(65);assert.ok(fake.created.sent.some(m=>m.content.includes('收到你的新问题')))
})

// Production ingress -> route -> scheduler -> owner/helper events -> Feishu transport.
// Only the host and Feishu SDK are fakes. Barriers control ordering, never sleep for a race.
const deferredNotice=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
async function receiptOrderFixture(t,{intercept,refuse=false}={}){
  const {createOps}=await import('../dsh-steward/lib/route.js')
  const {createOrchestration}=await import('../dsh-steward/lib/orchestration.js')
  const {tmpdir}=await import('node:os')
  const {createConfirmsStub}=await import('./helpers.mjs')
  const ledger=createLedgerStub({settings:{stewardId:'root'},watch:{a:{sessionId:'a',tag:'管家助手',alias:'助手A'},b:{sessionId:'b',tag:'管家助手',alias:'助手B'}}})
  const calls=[],credentials=makeCredentialService(),fake=makeFakeSdk({intercept})
  const ctl={list:async()=>({items:['a','b','root'].map(sessionId=>({sessionId,cwd:tmpdir()}))}),state:async()=>({active:true,running:false,queue:[],pendingInput:[]}),prompt:async r=>{calls.push(r);return {accepted:!(refuse&&r.sessionId==='a')}}}
  let guard,gateway
  const services={agents:{get:id=>({id})},credentials,sessionController:ctl}
  const ctx={get:k=>services[k],tools:{guard:g=>{guard=g;return()=>{guard=null}},checkGuards:arg=>{const reason=guard?.(arg);return reason?{reason}:null}}}
  const o=createOrchestration({getCtx:()=>ctx,ledger,send:(...a)=>gateway.notifyOrchestration(...a)})
  const ops=createOps({ledger,requests:new Map(),getCtx:()=>ctx,getStewardId:()=>'root',orchestration:o,confirms:createConfirmsStub()})
  gateway=createFeishuGateway({ledger,getCtx:()=>ctx,getStewardId:()=>'root',orchestration:o,loadSdk:()=>fake.sdk,
    handle:(...args)=>ops.handle(...args)})
  const stop=o.start();t.after(()=>{stop();gateway.dispose()})
  await gateway.configure({appId:CRED,appSecret:'synthetic'});await seedBinding(gateway,ledger);await o.configure(true)
  const ev=(id,type,data={})=>{const e={type,data};const p=o.event({id},e);gateway.onSessionEvent({id},e);return p}
  const enter=(id,rpc)=>ev(id,'user/message',{source:{kind:'user',rpcId:rpc},content:'收到消息'})
  const begin=async(key='dispatch',autoTick=true)=>{
    await run(fake,gateway,'交给 助手A 核对代码')
    const req=calls.filter(r=>r.sessionId==='root').at(-1);assert.ok(req);await enter('root',req.requestId)
    const result=await o.propose({action:'delegate',goal:'核对代码'});assert.match(result.message,/已入队/)
    if(autoTick)await o.tick()
    const work=calls.filter(r=>r.sessionId==='a').at(-1)
    return {owner:req.requestId,helper:work?.requestId,job:o.view().jobs[0].id}
  }
  const finishOwner=()=>{ev('root','assistant/message',{content:'LATE-STALE-PROSE：助手刚开始执行'});return ev('root','turn/end',{reason:'completed'})}
  const finishHelper=(reason='completed')=>{ev('a','assistant/message',{content:'FINAL-RESULT-QA'});return ev('a','turn/end',{reason,turn:2})}
  // Enqueue a fresh read-only barrier for that same RPC, after previously queued sends.
  const drain=rpc=>o.deliverTaskReply(rpc,()=>{})
  return {o,begin,enter,finishOwner,finishHelper,ev,drain,ledger,gateway,fake,sent:fake.created.sent,calls}
}
test('FS-ORDER owner prose is never delivered after returned/ended/refused/cancelled; ordinary chat is not muted',async t=>{
 for(const end of ['returned','ended','refused','cancelled']){
  await t.test(end,async t=>{
   const f=await receiptOrderFixture(t,{refuse:end==='refused'}),r=await f.begin('x',end!=='cancelled')
   if(end==='cancelled'){await f.o.propose({action:'cancel',task:r.job})}
   if(['returned','ended'].includes(end)){await f.enter('a',r.helper);await f.finishHelper(end==='returned'?'completed':'failed')}
   assert.equal(f.o.view().jobs[0].status,end)
   const before=f.sent.length
   await f.finishOwner();await f.drain(r.owner)
   assert.ok(!f.sent.some(x=>x.content.includes('LATE-STALE-PROSE')))
   assert.equal(f.sent.length-before,end==='cancelled'?1:0,'only a missing canonical cancellation reply is sent')
   if(end==='cancelled')assert.match(f.sent.at(-1).content,/已取消/)
   await run(f.fake,f.gateway,'你好')
   const rpc=f.calls.filter(c=>c.sessionId==='root').at(-1).requestId;await f.enter('root',rpc)
   await f.ev('root','assistant/message',{content:'普通对话仍可用'});await f.ev('root','turn/end',{reason:'completed'})
   await wait(5);assert.ok(f.sent.some(m=>m.content.includes('普通对话仍可用')))
  })
 }
})
test('FS-ORDER in-flight progress finishes first; final card is not submitted until the per-task lane is free',async t=>{
 const started=deferredNotice(),release=deferredNotice(),order=[]
 const f=await receiptOrderFixture(t,{intercept:async p=>{
   if(p.data.msg_type==='text'&&p.data.content.includes('助手已开始')){started.resolve();await release.promise;order.push('running')}
   if(p.data.msg_type==='interactive'&&p.data.content.includes('系统任务回执 · 助手已回传'))order.push('returned')
 }})
 const r=await f.begin();await f.enter('a',r.helper);await f.finishOwner()
 await started.promise
 const end=f.finishHelper();assert.equal(f.o.view().jobs[0].status,'returned','state advances during send')
 await Promise.resolve();assert.deepEqual(order,[])
 release.resolve();await end;await f.drain(r.owner)
 assert.deepEqual(order,['running','returned']);assert.ok(!f.sent.some(m=>m.content.includes('LATE-STALE-PROSE')))
})
test('FS-ORDER owner finishes during terminal I/O; confirmed card suppresses reply, unknown keeps one status fallback',async t=>{
 for(const state of ['sent','unknown','rebound']){
  await t.test(state,async t=>{
   const entered=deferredNotice(),release=deferredNotice()
   const f=await receiptOrderFixture(t,{intercept:async p=>{
    if(p.data.msg_type==='interactive'&&p.data.content.includes('系统任务回执 · 助手已回传')){
      entered.resolve();await release.promise;if(state!=='sent')return {code:0}
    }
   }})
   const r=await f.begin();await f.enter('a',r.helper)
   const done=f.finishHelper();await entered.promise
   await f.finishOwner();const before=f.sent.length
   if(state==='rebound')f.ledger.state.settings.feishu.boundAt='rebound'
   release.resolve();await done;await f.drain(r.owner)
   const late=f.sent.slice(before)
   assert.deepEqual(late.map(m=>m.msg_type),state==='unknown'?['text']:[])
   if(late.length){assert.match(late[0].content,/助手已回传/);assert.doesNotMatch(late[0].content,/FINAL-RESULT-QA|LATE-STALE-PROSE/)}
   assert.equal(f.sent.filter(m=>m.content.includes('FINAL-RESULT-QA')).length,1)
  })
 }
})

test('FS-ORDER terminal card cannot overtake initial queue text already on the wire before task creation',async t=>{
 const inFlight=deferredNotice(),release=deferredNotice(),order=[]
 const f=await receiptOrderFixture(t,{intercept:async p=>{
   if(p.data.msg_type==='text'&&p.data.content.includes('总管家已接收')){inFlight.resolve();await release.promise;order.push('ingress')}
   if(p.data.msg_type==='interactive'&&p.data.content.includes('系统任务回执 · 助手已回传'))order.push('terminal')
 }})
 const incoming=run(f.fake,f.gateway,'交给 助手A 核对代码')
 await inFlight.promise
 const rpc=f.calls[0].requestId;await f.enter('root',rpc)
 await f.o.propose({action:'delegate',goal:'核对代码'})
 const attempt=f.o.tick()
 let helper
 for(let n=0;n<100&&!helper;n++){helper=f.calls.find(x=>x.sessionId==='a');if(!helper)await wait(1)}
 assert.ok(helper);await f.enter('a',helper.requestId)
 const done=f.finishHelper();await f.finishOwner()
 assert.equal(f.o.view().jobs[0].status,'returned')
 await wait(6);assert.deepEqual(order,[]);assert.ok(!f.sent.some(m=>m.content.includes('系统任务回执 · 助手已回传')))
 release.resolve();await Promise.all([incoming,attempt,done,f.drain(rpc)])
 assert.deepEqual(order,['ingress','terminal'])
})

test('FS-ORDER a mixed dispatch turn keeps useful facts/clarifications without stale model progress or copied result',async t=>{
 const f=await receiptOrderFixture(t),r=await f.begin()
 await f.enter('a',r.helper);await f.finishHelper()
 await f.ev('root','assistant/message',{content:'助手刚开始执行。入口在设置页。需要保留导出按钮吗？\nFINAL-RESULT-QA'})
 await f.ev('root','turn/end',{reason:'completed'});await f.drain(r.owner)
 const tail=f.sent.filter(m=>m.content.includes('入口在设置页'))
 assert.equal(tail.length,1);assert.match(tail[0].content,/需要保留导出按钮吗/)
 assert.doesNotMatch(tail[0].content,/助手刚开始执行|FINAL-RESULT-QA/)
 assert.equal(f.sent.filter(m=>m.content.includes('FINAL-RESULT-QA')).length,1)
})
test('FS-ORDER one task stuck at Feishu does not block scheduling an unrelated helper', {timeout:2500},async t=>{
 const entered=deferredNotice(),release=deferredNotice()
 const f=await receiptOrderFixture(t,{intercept:async p=>{
   if(p.data.msg_type==='interactive'&&p.data.content.includes('系统任务回执 · 宿主已接受')&&p.data.content.includes('助手A')){
     entered.resolve();await release.promise
   }
 }})
 try{
  const r1=await f.begin();await entered.promise
  await f.finishOwner()
  await run(f.fake,f.gateway,'交给 助手B 核对另一项工作')
  const rpc=f.calls.filter(c=>c.sessionId==='root').at(-1).requestId
  await f.enter('root',rpc);await f.o.propose({action:'delegate',goal:'独立的验证任务',helper:'b'});await f.o.tick()
  assert.ok(f.calls.some(c=>c.sessionId==='b'),'another job reached the host while first Feishu send is unresolved')
  await f.finishOwner()
  release.resolve();await Promise.all([f.drain(r1.owner),f.drain(rpc)])
 }finally{release.resolve()}
})

test('normal Feishu owner relay reports the matching native approval outcome instead of false image success',async()=>{
 const {gateway,ledger,fake,ops}=makeGateway()
 await gateway.configure({appId:CRED,appSecret:'secret'});await seedBinding(gateway,ledger)
 ledger.state.settings.stewardId='s-1'
 const ev=(type,data)=>gateway.onSessionEvent({id:'s-1'},{type,data})
 try {
   await run(fake,gateway,'请发这次统计图给我')
   const id=ops.filter(r=>r.op==='ask').at(-1).body.requestId,before=fake.created.sent.length
   ev('user/message',{source:{kind:'user',rpcId:id},content:'请发这次统计图给我'})
   // The current Feishu reply is not linked to this unsolicited or mismatched tool call.
   gateway.notePanelApprovalStatus('s-1','fake','connect','approval-blocked')
   ev('tool/call',{name:'steward_feishu_overview',callId:'host-tool'})
   gateway.notePanelApprovalStatus('s-2','host-tool','overview','approval-blocked')
   gateway.notePanelApprovalStatus('s-1','host-tool','connect','approval-blocked')
   gateway.notePanelApprovalStatus('s-1','host-tool','overview','approval-blocked')
   ev('assistant/message',{content:'幻觉：图片已发送且重连'})
   ev('turn/end',{reason:'completed'})
   await wait(50)
   const result=fake.created.sent.slice(before)
   assert.equal(result.length,1);assert.equal(result[0].receive_id,'oc_chat_1')
   assert.match(result[0].content,/未上传或发送飞书统计图.*从不询问/)
   assert.doesNotMatch(result[0].content,/幻觉|未发起飞书连接/)
   await run(fake,gateway,'查看一个无关的状态')
   const latest=ops.filter(r=>r.op==='ask').at(-1).body.requestId,newBefore=fake.created.sent.length
   ev('user/message',{source:{kind:'user',rpcId:latest},content:'查看一个无关的状态'})
   gateway.notePanelApprovalStatus('s-1','host-tool','overview','approval-blocked')
   ev('assistant/message',{content:'普通回复不受影响'})
   ev('turn/end',{reason:'completed'});await wait(50)
   assert.match(fake.created.sent.slice(newBefore).map(x=>x.content).join(''),/普通回复不受影响/)
 } finally{gateway.dispose()}
})
