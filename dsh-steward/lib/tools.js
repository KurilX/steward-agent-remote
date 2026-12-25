import {indexDraft,indexRows} from './panel-index.js'
import {createPanelSessionActions} from './panel-session-actions.js'
import {createPanelAppearanceActions} from './panel-appearance-actions.js'
import {createPanelPlanning} from './panel-planning-actions.js'
import {createPanelFeishuActions} from './panel-feishu-actions.js'
import {createPanelReadReveal} from './panel-read-reveal.js'
import {makeScopedPanelSource} from './panel-tool-source.js'
import {queueSummary} from './summary-work.js'
// dsh-steward / lib/tools.js
// 模型面的 12 个工具。全部注册在 ctx.tools 上，用 when 限定「只有总管家会话可见」。
//
// 约定：
// - 读工具直接执行；写工具里 ask/answer/decide 属于「一次执行类」直接执行；
//   model/share/adopt 属于「二次确认类」，不带 confirmToken 时只回计划 + 口令。

import { randomUUID } from 'node:crypto'
import {dispatchLongQuery,investigation} from './long-query.js'
import {proposeHelper} from './dispatch-control.js'
import { liveRows } from './activity.js'
import { tagged } from './groups.js'
import {runLabelTool} from './session-label.js'
import { editMemo } from './memo.js'
import { collectBoard } from './board.js'
import { attachDescendants, clip, buildRows, buildDetail, detectAttention, readModelCatalog, setSessionModel, NO_ABORT_SIGNAL } from './observe.js'
import { buildOutlineMaterial, draftOutline, outlineKey, generateOutline, outlineInput } from './outline.js'
import { generateSessionSummaries } from './summary.js'
import { answerQuestion, decideCard } from './act.js'
import { createStewardShare, errorText, probeLiveshare } from './share.js'

const READ_TIMEOUT = 30_000
const RENDER_TIMEOUT = 60_000

function textBlocks(text) {
  return [{ type: 'text', text }]
}

/**
 * 把「能读」的写法（字段上标 required: true）翻成宿主认的 JSON Schema
 * （`required` 必须是父节点上的字符串数组）。宿主会拿 output.schema 当模型
 * 可见的 JSON Schema 用，布尔写法的 required 会直接被 JsonSchemaError 打回。
 */
function normalizeSchema(node) {
  if (node === null || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(normalizeSchema)

  const out = {}
  const required = []
  for (const [key, value] of Object.entries(node)) {
    if (key === 'required') continue
    if (key === 'properties' && value !== null && typeof value === 'object') {
      const properties = {}
      for (const [propKey, propNode] of Object.entries(value)) {
        if (propNode !== null && typeof propNode === 'object' && propNode.required === true) required.push(propKey)
        properties[propKey] = normalizeSchema(propNode)
      }
      out.properties = properties
      continue
    }
    out[key] = normalizeSchema(value)
  }
  if (required.length > 0) out.required = required
  return out
}

function ok(schemaProps, extra = {}) {
  return {
    schema: normalizeSchema({ type: 'object', additionalProperties: true, properties: schemaProps, ...extra }),
  }
}

export function createTools(deps) {
  const { getCtx, ledger, confirms, getStewardId, setStewardId, renderOverview, share, feishu, logger } = deps

  const disposers = []
  const definitions = new Map()
  const shown = name => deps.orchestration?.catalogAllows?.(name) !== false
  const host = getCtx().tools
  const scoped = typeof host.include === 'function' ? makeScopedPanelSource({definitions,owner:getStewardId,
    configured:()=>deps.orchestration?.catalogActive?.()===true,epoch:()=>deps.orchestration?.catalogEpoch?.()??0,eligible:shown,indexed:new Set(indexRows().map(r=>r.tool).filter(Boolean)),
    eager:new Set(['steward_create_session','steward_detail','steward_orchestrate','steward_overview','steward_summary','steward_session_tag'])}) : null

  function register(draft) {
    // Raw ctx.tools.register expects JSON Schema, unlike the host's defineTool authoring DSL.
    const definition = {
      ...draft,
      parameters: normalizeSchema({ type: 'object', properties: draft.parameters }),
    }
    definitions.set(definition.name, definition)
    deps.orchestration?.registerDefinition?.(definition)
    if (scoped) return // include once after all definitions are complete; never install global duplicates.
    const dispose = host.register(definition, {
      when: (context) => {
        const stewardId = getStewardId()
        // 还没设总管家时放开，否则新装的插件永远没法被指定
        if (!stewardId) return definition.name === 'steward_adopt' && !!context?.agent?.id
        return context?.agent?.id === stewardId && shown(definition.name)
      },
    })
    disposers.push(dispose)
  }

  async function watchedEntries() {
    const state = ledger.snapshot()
    return Object.values(state.watch)
  }

  async function rowsFor(only) {
    const entries = await watchedEntries()
    const rows = await buildRows(getCtx(), entries.filter(e => e.sessionId !== getStewardId()))
    liveRows(rows,ledger.snapshot())
    if (only === 'attention') {
      return rows.filter((row) => row.status === 'needs-you' || row.pendingInput.length > 0)
    }
    return rows
  }

  // ─────────────────────────── 0.4.4 常用会话范围 ───────────────────────────
  // 总管家只能查看 / 操作常用名单里的会话及其子会话；范围外一律拒绝，不读不写不审计。
  // 总管家自己的会话也算在范围内（否则没法看自己的待答提问）。
  async function allowedSessionIds() {
    const ids = new Set()
    const stewardId = getStewardId()
    if (typeof stewardId === 'string' && stewardId !== '') ids.add(stewardId)
    const state = ledger.snapshot()
    const subagents = getCtx().get?.('subagents')
    for (const entry of Object.values(state.watch ?? {})) {
      const rootId = typeof entry?.sessionId === 'string' ? entry.sessionId : ''
      if (rootId === '') continue
      ids.add(rootId)
      if (!subagents?.listDescendants) continue
      try {
        const list = await subagents.listDescendants(rootId, NO_ABORT_SIGNAL)
        for (const desc of Array.isArray(list) ? list : []) {
          if (desc?.kind === 'child' && typeof desc.id === 'string' && desc.id !== '') ids.add(desc.id)
        }
      } catch { /* 目录读不到时只放宽到顶层 */ }
    }
    return ids
  }

  function outOfScopeMessage(toolName, sessionId, ids) {
    if (typeof sessionId !== 'string' || sessionId === '' || ids.has(sessionId)) return ''
    return `${toolName}：会话 ${sessionId} 不在常用会话范围内（总管家只能查看/操作常用名单及其子会话）。如认为值得盯，先用 steward_watch 的 suggest 动作记一条建议，等用户在面板批准。`
  }

  register({
    name:'steward_session_tag',
    description:'用户明确要求给常用会话设置普通标签（如自进化）时使用。填写会话 ID 或唯一完整别名。需宿主所有者确认；不授予助手权限，不移动其他会话。宿主无法确认时提供 /tag 所有者指令。',
    parameters:{session:{type:'string',required:true,description:'常用会话 ID 或唯一完整别名'},label:{type:'string',required:true,description:'1–32 字符的普通标签'}},
    output:{...ok({done:{type:'boolean',required:true},changed:{type:'boolean',required:true},message:{type:'string',required:true}}),render:(_args,v)=>textBlocks(v.message)},
    timeoutMs:180_000,isConcurrencySafe:()=>false,
    execute:(args,exec)=>runLabelTool({ctx:getCtx(),ledger,getStewardId},args,exec),
  })

  if(deps.orchestration)register({
    name:'steward_orchestrate',
    description:'在总管家原会话内统筹任务：status 查系统事实；delegate 将明确执行要求持久入队，可指定登记助手 ID；revise/cancel 调整尚未投递的任务。不负责直接执行。',
    parameters:{action:{type:'string',required:true},goal:{type:'string',description:'给执行助手的独立任务正文。保留所有者的实质目标、限制和交付格式；不要把派给谁、调用何种派单工具、回执要求等统筹指令放进正文。'},helper:{type:'string',description:'可选。所有者已唯一指定助手时省略；否则可用已登记的会话 ID。'},task:{type:'string'}},
    output:{...ok({message:{type:'string',required:true}}),render:(_args,v)=>textBlocks(v.message)},
    timeoutMs:READ_TIMEOUT,isConcurrencySafe:()=>false,
    async execute(args,exec){if(!exec?.agent||exec.agent.id!==getStewardId())return {message:'未创建任务：工具不属于当前总管家。'};return deps.orchestration.on()?deps.orchestration.propose(args):{message:'未创建任务：统筹模式未开启。'}}
  })

  register({
    name:'steward_create_session',
    description:'仅当用户明确要求在指定工作区创建会话时提交创建申请。长任务派发没有可用【管家助手】时，先拒绝自己承接并引导用户新建助理助手（assistant=true，需指定工作区目录），不要擅自创建。等待用户在管家决策或飞书确认，不可自行批准。',
    parameters:{
      cwd:{type:'string',required:true,description:'用户指定的绝对工作目录'},
      title:{type:'string',required:true,description:'会话标题'},
      assistant:{type:'boolean',description:'用户指定为管家助手时为 true'},
    },
    output:{...ok({message:{type:'string',required:true}}),render:(_args,value)=>textBlocks(value.message)},
    timeoutMs:READ_TIMEOUT,isConcurrencySafe:()=>false,
    async execute(args) {
      const owner=getStewardId()
      const cwd=String(args.cwd||'').trim(),title=String(args.title||'').trim()
      const {request,message}=proposeHelper({ledger,requests:deps.requests,owner,cwd,title,assistant:args.assistant===true})
      if(request)void Promise.resolve().then(()=>feishu?.pushCreation?.(request)).catch(err=>logger?.warn?.(err.message))
      return {message}
    },
  })

  register({
    name: 'steward_memo',
    description: '列出备忘或添加待办、待验收。完成与验收由用户亲自勾选。每条记录一个具体事项。',
    parameters: {
      action: { type:'string', enum:['list','add'], required:true },
      kind: { type:'string', enum:['todo','review'], description:'todo 待办，review 待验收' },
      sessionId: { type:'string', description:'事项所属常用会话的 id，有明确归属时填写' },
      text: { type:'string', description:'项目、工作内容或交付物与验收方式' },
    },
    output: { ...ok({message:{type:'string',required:true}}), render:(_args,value)=>textBlocks(value.message) },
    timeoutMs: READ_TIMEOUT, isConcurrencySafe:()=>false,
    async execute(args) {
      if (!getStewardId()) return {message:'请先指定总管家'}
      if (!['list','add'].includes(args.action)) return {message:'仅允许列出或添加事项'}
      const result = await editMemo(ledger,args,'管家')
      return {message:JSON.stringify(result)}
    },
    presentCall:()=>({card:'generic',title:'管家备忘录'}),
  })

  // ─────────────────────────── steward_overview ───────────────────────────
  register({
    name: 'steward_overview',
    description:
      '列出总管家名下的常用会话总览：每个会话的状态（working / needs-you / queued / idle / cold）、模型、上下文压力、待你拍板的迹象。先调它，再决定要深入看哪一条。',
    parameters: {
      only: {
        type: 'string',
        enum: ['all', 'attention'],
        description: 'all = 全部常用会话；attention = 只看需要人介入的。默认 all。',
      },
    },
    output: {
      ...ok({
        count: { type: 'integer', required: true },
        rows: { type: 'array', required: true, items: { type: 'object', additionalProperties: true, properties: {} } },
        summary: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.summary),
    },
    timeoutMs: READ_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const only = args.only === 'attention' ? 'attention' : 'all'
      const rows = await rowsFor(only)
      if (rows.length === 0) {
        return {
          count: 0,
          rows: [],
          summary:
            only === 'attention'
              ? '目前没有需要你介入的会话。'
              : '常用名单还是空的。用 steward_watch 的 suggest 动作记下想盯的会话，等用户在面板上批准后再加入。',
        }
      }
      const lines = rows.map((row, index) => {
        const bits = [`${index + 1}. ${tagged(row.tag,row.display)}`, row.status]
        if (row.model) bits.push(row.model.label)
        if (row.cwd) bits.push('工作区 '+row.cwd)
        if (row.background) bits.push(row.background)
        if (row.pendingInput.length > 0) bits.push(`待处理:${row.pendingInput.join('/')}`)
        if (row.queueCount > 0) bits.push(`排队:${row.queueCount}`)
        if (row.pressure?.pressureTokens) bits.push(`压力:${row.pressure.pressureTokens}`)
        bits.push(`id=${row.sessionId}`)
        return bits.join(' · ')
      })
      return { count: rows.length, rows, summary: lines.join('\n') }
    },
    presentCall: () => ({ card: 'generic', title: '查看会话总览', kind: 'read' }),
  })

  // ─────────────────────────── steward_summary ───────────────────────────
  // 0.3.7：用户问「常用会话都在干啥 / 什么情况 / 要汇总」时，总管家用它生成一张
  // 每个常用会话一行的表格：大致情况 / 待拍板 / 待验收。内容全部由模型（LLM）生成。
  register({
    name: 'steward_summary',
    description:
      '汇总常用会话的执行情况：让模型逐个读常用会话最近几轮对话，输出一张 Markdown 表格，每个常用会话一行，列为「大致情况 / 待拍板 / 待验收」。用户问各会话在干啥、什么情况、要汇总时用这个工具，立即转告后台任务回执，不等待生成，不把排队当成已完成。结果会自动保存到台账，面板摘要页刷新后仍能看到同一份汇总。',
    parameters: {
      force: {type:'boolean',description:'强制汇总进行中的最新输出及工具状态，用户询问卡点或实时进度时使用'},
      session: { type: 'string', description: '可选：用哪个会话的模型来生成（默认用总管家或第一个常用会话的模型）。' },
    },
    output: {
      ...ok({
        count: { type: 'integer', required: true },
        markdown: { type: 'string', required: true },
        rows: { type: 'array', required: true, items: { type: 'object', additionalProperties: true, properties: {} } },
        provider: { type: 'string', required: true },
        model: { type: 'string', required: true },
        generatedAt: { type: 'string', required: true },
        generatedBy: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.markdown),
    },
    timeoutMs: RENDER_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args,exec) {
      const anchor=typeof args.session==='string'?args.session.trim():''
      const owner=getStewardId()
      const empty={count:0,rows:[],provider:'',model:'',generatedAt:'',generatedBy:''}
      if(deps.orchestration?.on()&&(!owner||exec?.agent?.id!==owner))return {...empty,markdown:'不是当前总管家，未启动汇总。'}
      if(anchor&&anchor!==owner&&!Object.hasOwn(ledger.snapshot().watch||{},anchor))return {...empty,markdown:'steward_summary：会话 '+anchor+' 不在常用会话范围内。'}
      const receipt=await queueSummary({ctx:getCtx(),ledger,liveText:deps.liveText,force:args.force===true,anchor,via:'tool',
        to:deps.orchestration?.summaryRecipient?.(),send:feishu?.notifyModel,sendSummary:feishu?.notifySummary})
      return {...empty,...receipt,markdown:receipt.message}
    },
    presentCall: () => ({ card: 'generic', title: '汇总常用会话', kind: 'read' }),
  })

  // ─────────────────────────── steward_watch ───────────────────────────
  register({
    name: 'steward_watch',
    description:
      '维护「常用会话名单」：add 加入（必须用户批准，带确认口令才写入）、remove 移出、list 列出、rename 改别名、suggest 记一条建议（不会自动加入，等用户决定）。名单是总管家的唯一数据来源；范围外的会话只能用 suggest 提建议，不能直接 add。',
    parameters: {
      action: {
        type: 'string',
        enum: ['add', 'remove', 'list', 'rename', 'suggest'],
        required: true,
        description: '要做的动作。',
      },
      session: { type: 'string', description: '会话 id。add/remove/rename/suggest 必填。' },
      alias: { type: 'string', description: '给会话起的短名，或 suggest 时的建议理由说明。' },
      reason: { type: 'string', description: 'suggest 时为什么建议加它。' },
      pinned: { type: 'boolean', description: 'add 时是否置顶。' },
      confirmToken: { type: 'string', description: 'add 的二次确认口令；不带就先返回计划 + 口令，不写名单。' },
    },
    output: {
      ...ok({
        done: { type: 'boolean', required: true },
        message: { type: 'string', required: true },
        items: { type: 'array', required: true, items: { type: 'object', additionalProperties: true, properties: {} } },
      }),
      render: (_args, value) => textBlocks(value.message),
    },
    timeoutMs: READ_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const action = args.action
      const sessionId = typeof args.session === 'string' ? args.session.trim() : ''

      if (action === 'list') {
        const rows = await rowsFor('all')
        const suggestions = Object.values(ledger.snapshot().suggest ?? {})
        const lines = rows.map((row) => `- ${row.display} (${row.status}) id=${row.sessionId}`)
        const message =
          rows.length === 0
            ? '常用名单为空。'
            : [`常用会话 ${rows.length} 个：`, ...lines].join('\n') +
              (suggestions.length > 0 ? `\n\n另有 ${suggestions.length} 条建议待你决定。` : '')
        return { done: true, message, items: rows }
      }

      if (sessionId === '') {
        return { done: false, message: '这个动作需要带 session（会话 id）。', items: [] }
      }

      if (action === 'remove') {
        const existed = Boolean(ledger.snapshot().watch[sessionId])
        if (existed) {
          await ledger.mutate((state) => {
            delete state.watch[sessionId]
          })
          await ledger.audit({ action: 'unwatch', target: sessionId, confirmation: 'n/a' })
        }
        return {
          done: existed,
          message: existed ? `已把 ${sessionId} 移出常用名单。` : `${sessionId} 本来就不在名单里。`,
          items: [],
        }
      }

      if (action === 'rename') {
        const alias = typeof args.alias === 'string' ? args.alias.trim() : ''
        if (!ledger.snapshot().watch[sessionId]) {
          return { done: false, message: `${sessionId} 不在常用名单里，先 add。`, items: [] }
        }
        await ledger.mutate((state) => {
          state.watch[sessionId].alias = alias === '' ? null : alias
        })
        await ledger.audit({ action: 'watch', target: sessionId, after: { alias }, confirmation: 'n/a' })
        return { done: true, message: `已把 ${sessionId} 的名字改成「${alias}」。`, items: [] }
      }

      const isSuggest = action === 'suggest'
      const alias = typeof args.alias === 'string' ? args.alias.trim() : ''
      const reason = typeof args.reason === 'string' ? args.reason.trim() : ''
      const state = ledger.snapshot()

      // suggest 只落「建议池」，不碰常用名单：名单是用户拍板的东西，
      // 助手觉得该盯只能提建议，等用户在面板上点「加入」。
      if (isSuggest) {
        const suggestion = {
          sessionId,
          reason: reason === '' ? (alias === '' ? '看起来值得盯' : alias) : reason,
          suggestedAt: new Date().toISOString(),
        }
        await ledger.mutate((s) => {
          s.suggest = s.suggest ?? {}
          s.suggest[sessionId] = suggestion
        })
        await ledger.audit({ action: 'suggest', target: sessionId, after: { reason: suggestion.reason }, confirmation: 'n/a' })
        return {
          done: true,
          message: `已记下一条建议：${sessionId}（${suggestion.reason}）。用户确认后才会真正加入名单。`,
          items: [],
        }
      }

      if (Object.keys(state.watch).length >= state.settings.maxWatch && !state.watch[sessionId]) {
        return {
          done: false,
          message: `常用名单已经到上限 ${state.settings.maxWatch} 个了，先 remove 几个再加。`,
          items: [],
        }
      }
      if (state.watch[sessionId]) {
        return { done: true, message: `${sessionId} 已经在常用名单里了。`, items: [] }
      }
      // 0.4.4：新增常用会话必须用户批准：先返回计划 + 口令，带有效口令才写名单。
      const check = confirms.consume(args.confirmToken, 'watch')
      if (!check.ok || (check.payload && check.payload.sessionId !== sessionId)) {
        const token = confirms.issue('watch', { sessionId, alias: alias || null, pinned: args.pinned === true })
        return {
          done: false,
          message: [
            `要执行：把会话 ${sessionId} 加入常用名单${alias ? `，名字「${alias}」` : ''}。`,
            '影响：加入后总管家就可以查看并操作这个会话（以及它的子会话）；名单是总管家唯一的数据来源。',
            `请先向用户说明并征得同意。同意后带 confirmToken:"${token}" 重新调用。`,
          ].join('\n'),
          items: [],
        }
      }
      await ledger.mutate((s) => {
        const existing = s.watch[sessionId]
        s.watch[sessionId] = {
          sessionId,
          tag:existing?.tag || '',
          alias: alias === '' ? (existing?.alias ?? null) : alias,
          note: existing?.note ?? null,
          addedAt: existing?.addedAt ?? new Date().toISOString(),
          addedBy: 'manual',
          order: existing?.order ?? Object.keys(s.watch).length,
          pinned: args.pinned === true ? true : (existing?.pinned ?? false),
          suggestReason: null,
        }
        if (s.suggest?.[sessionId]) delete s.suggest[sessionId]
      })
      await ledger.audit({
        action: 'watch',
        target: sessionId,
        after: { addedBy: 'manual', alias: alias || null },
        confirmation: 'twice',
      })
      return {
        done: true,
        message: `已把 ${sessionId} 加入常用名单${alias ? `，名字「${alias}」` : ''}。`,
        items: [],
      }
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `维护常用名单：${args.action}`,
      kind: args.action === 'list' ? 'read' : 'edit',
    }),
  })

  // ─────────────────────────── steward_detail ───────────────────────────
  register({
    name: 'steward_detail',
    description:
      '看某个会话最近几轮到底说了什么、做了什么工具、哪里失败了。用来回答「它现在在忙什么」「为什么卡住了」。',
    parameters: {
      session: { type: 'string', required: true, description: '会话 id。' },
      turns: { type: 'integer', description: '看最近几轮，默认 6，最多 500。' },
      includeTools: { type: 'boolean', description: '是否展开工具调用与结果，默认 false。' },
    },
    output: {
      ...ok({
        sessionId: { type: 'string', required: true },
        totalTurns: { type: 'integer', required: true },
        turns: { type: 'array', required: true, items: { type: 'integer' } },
        truncated: { type: 'boolean', required: true },
        text: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.text === '' ? '这个会话最近没有可读的对话内容。' : value.text),
    },
    timeoutMs: READ_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const sessionId = String(args.session ?? '').trim()
      const denied = outOfScopeMessage('steward_detail', sessionId, await allowedSessionIds())
      if (denied !== '') {
        return { sessionId, turns: [], totalTurns: 0, includeTools: false, transcript: [], text: denied, truncated: false }
      }
      const detail = await buildDetail(getCtx(), sessionId, {
        turns: typeof args.turns === 'number' ? args.turns : 6,
        includeTools: args.includeTools === true,
      })
      return detail
    },
    presentCall: (args) => ({
      card: 'generic',
      title: '查看会话细节',
      kind: 'read',
      rawInput: { session: args.session },
    }),
  })

  // ─────────────────────────── steward_outline ───────────────────────────
  register({
    name: 'steward_outline',
    description:
      '提纲。get 读已经存下的提纲；generate 直接用模型总结会话最近几轮，返回提纲文本（模型不可用时回退为素材 + 骨架）；可以改完再用 save 存回去。',
    parameters: {
      session: { type: 'string', required: true, description: '会话 id。' },
      action: {
        type: 'string',
        enum: ['get', 'generate', 'save'],
        description: 'get 读、generate 让模型总结、save 存。默认 get。',
      },
      outline: { type: 'string', description: 'save 时的提纲正文。' },
      turnsCovered: { type: 'integer', description: 'save 时这份提纲覆盖到第几轮。' },
    },
    output: {
      ...ok({
        action: { type: 'string', required: true },
        outline: { type: 'string', required: true },
        material: { type: 'string', required: true },
        stale: { type: 'boolean', required: true },
        message: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.message),
    },
    timeoutMs: READ_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const sessionId = String(args.session ?? '').trim()
      const action = args.action === 'generate' || args.action === 'save' ? args.action : 'get'
      const denied = outOfScopeMessage('steward_outline', sessionId, await allowedSessionIds())
      if (denied !== '') return { action, outline: '', material: '', stale: false, message: denied }
      const state = ledger.snapshot()
      const stored = state.outline[sessionId]

      if (action === 'get') {
        if (!stored) {
          return {
            action,
            outline: '',
            material: '',
            stale: false,
            message: `这个会话还没有提纲。要生成的话调 steward_outline({session:"${sessionId}", action:"generate"})。`,
          }
        }
        return {
          action,
          outline: stored.outline,
          material: '',
          stale: false,
          message: `提纲（${stored.generatedAt}，覆盖第 ${stored.turnsCovered ?? '?'} 轮，来源 ${stored.generatedBy}）：\n\n${stored.outline}`,
        }
      }

      if (action === 'save') {
        const outline = typeof args.outline === 'string' ? args.outline.trim() : ''
        if (outline === '') {
          return { action, outline: '', material: '', stale: false, message: 'save 需要带 outline 正文。' }
        }
        const turnsCovered = typeof args.turnsCovered === 'number' ? args.turnsCovered : (stored?.turnsCovered ?? 0)
        await ledger.mutate((s) => {
          s.outline[sessionId] = {
            revision: (s.outline[sessionId]?.revision ?? 0) + 1,
            outline,
            generatedAt: new Date().toISOString(),
            generatedBy: 'steward-model',
            turnsCovered,
          }
        })
        await ledger.audit({ action: 'outline', target: sessionId, after: { turnsCovered }, confirmation: 'n/a' })
        return { action, outline, material: '', stale: false, message: `提纲已存下（覆盖第 ${turnsCovered} 轮）。` }
      }

      // generate（0.3.5：直接走真实模型总结；模型不可用时回退为素材 + 骨架，让总管家自己写）
      const { detail, attention } = await outlineInput(getCtx(), sessionId, state)
      let material = buildOutlineMaterial(detail, attention)
      let outline = ''
      let modelNote = ''
      try {
        const result = await generateOutline(getCtx(), sessionId, { detail, attention, ledger })
        outline = result.outline
        material = ''
        modelNote = `已由模型 ${result.provider}/${result.model} 生成提纲：\n\n${outline}\n\n可以再用 steward_outline({action:"save", outline:"…"}) 修订后存回去。`
      } catch (err) {
        outline = draftOutline(detail, attention)
        modelNote = `模型生成提纲失败（${err?.message ?? String(err)}），下面是骨架，请据此整理成「目标 / 已完成 / 正在做 / 阻碍」四节提纲（每节以对应标签开头；每节内按项目分点，每个项目单独一行、以「- 【项目名】」开头，不同项目不要合并），然后用 steward_outline({action:"save", outline:"…"}) 存回去。`
      }
      return {
        action,
        outline,
        material,
        stale: false,
        message: modelNote,
      }
    },
    presentCall: (args) => ({ card: 'generic', title: `提纲：${args.action ?? 'get'}`, kind: 'read' }),
  })

  // ─────────────────────────── steward_ask ───────────────────────────
  register({
    name: 'steward_ask',
    description:
      '给某个会话发一条消息（一次执行，不需要二次确认）。默认排队 mode=queue；要打断当前回合改用 steer。发给冷会话时宿主会自动把它恢复起来。',
    parameters: {
      session: { type: 'string', required: true, description: '会话 id。' },
      text: { type: 'string', required: true, description: '要发的内容。' },
      mode: { type: 'string', enum: ['queue', 'steer'], description: 'queue 排队（默认）；steer 插队打断当前回合。' },
    },
    output: {
      ...ok({
        accepted: { type: 'boolean', required: true },
        sessionId: { type: 'string', required: true },
        message: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.message),
    },
    timeoutMs: READ_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const sessionId = String(args.session ?? '').trim()
      const denied = outOfScopeMessage('steward_ask', sessionId, await allowedSessionIds())
      if (denied !== '') return { accepted: false, sessionId, message: denied }
      const text = String(args.text ?? '')
      const mode = args.mode === 'steer' ? 'steer' : 'queue'
      if (text.trim() === '') throw new Error('steward_ask 需要非空的 text')
      const controller = getCtx().get('sessionController')
      const helper=ledger.snapshot().watch?.[sessionId]
      // The native owner-only steward tool uses the same lease, rather than
      // queueing a second job behind a busy worker. Explicit steer stays explicit.
      if(mode==='queue' && helper?.tag==='管家助手' && sessionId!==getStewardId()){
        const result=await dispatchLongQuery({ctx:getCtx(),ledger,owner:getStewardId(),text,onlyHelper:sessionId,generic:!investigation(text),
          transfer:(target,id)=>deps.reports?.delegate(getStewardId(),target,id)})
        return {...result,sessionId}
      }
      const requestId = deps.reports?.delegate(getStewardId(),sessionId) || `steward-${randomUUID()}`
      try {
        // signal 是宿主的必填参数（正文第一行 signal.throwIfAborted()）
        await controller.prompt(
          {
            requestId,
            sessionId,
            mode,
            content: [{ type: 'text', text: requestId.startsWith('steward-report-')?text+'\n如有报告文件，请用宿主 present 正式交付。':text }],
            clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
          NO_ABORT_SIGNAL,
        )
      } catch (err) {
        return { accepted: false, sessionId, message: `发送失败：${err?.code ?? ''} ${err?.message ?? String(err)}` }
      }
      await ledger.audit({
        action: 'ask',
        target: sessionId,
        after: { mode, text: clip(text, 120) },
        confirmation: 'once',
      })
      return {
        accepted: true,
        sessionId,
        message: `已${mode === 'steer' ? '插队' : '排队'}发给 ${sessionId}：${clip(text, 120)}`,
      }
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `给会话发消息（${args.mode ?? 'queue'}）`,
      kind: 'execute',
      rawInput: { session: args.session },
    }),
  })

  // ─────────────────────────── steward_decide（行动卡） ───────────────────────────
  register({
    name: 'steward_decide',
    description:
      '代表用户对某个会话里挂着的「行动卡」做一次选择（一次执行）。verb 用行动卡自己的动词名，payload 按该行动卡的 details 结构给。只在行动卡已经存在时才有意义。',
    parameters: {
      session: { type: 'string', required: true, description: '会话 id。' },
      callId: { type: 'string', required: true, description: '行动卡对应的工具调用 id。' },
      verb: { type: 'string', required: true, description: '要执行的动作名。' },
      payload: { type: 'object', description: '动作参数，可空。' },
    },
    output: {
      ...ok({
        status: { type: 'string', required: true },
        message: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.message),
    },
    timeoutMs: READ_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const sessionId = String(args.session ?? '').trim()
      const denied = outOfScopeMessage('steward_decide', sessionId, await allowedSessionIds())
      if (denied !== '') return { status: 'refused', message: denied }
      const callId = String(args.callId ?? '').trim()
      const verb = String(args.verb ?? '').trim()
      const payload = args.payload && typeof args.payload === 'object' ? args.payload : undefined
      const controller = getCtx().get('sessionController')
      const target = await controller.resolveAgent(sessionId)
      const resolved = target?.agent || target?.error ? target : {agent:target}
      if (!resolved?.agent) {
        return { status: 'refused', message: `拿不到 ${sessionId} 的活会话：${resolved?.error?.code ?? '未知'}` }
      }
      const result = await decideCard(getCtx(), resolved, callId, verb, payload)
      await ledger.audit({ action: 'decide', target: sessionId, after: { callId, verb, status: result.status }, confirmation: 'once' })
      return { status: result.status, message: result.message }
    },
    presentCall: (args) => ({ card: 'generic', title: `行动卡：${args.verb}`, kind: 'execute' }),
  })

  // ─────────────────────────── steward_answer（代答提问） ───────────────────────────
  register({
    name: 'steward_answer',
    description:
      '替用户回答某个会话里挂起的「提问」（ask_user_question，一次执行）。答案条数必须与提问条数一致、id 要对应。先用 steward_detail 看 questions 里的 id 和选项。',
    parameters: {
      session: { type: 'string', required: true, description: '会话 id。' },
      callId: { type: 'string', required: true, description: '挂起提问对应的工具调用 id。' },
      answers: {
        type: 'array',
        required: true,
        description: '答案数组，每个问题一项。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true, description: '问题 id（与提问里的 id 一致）。' },
            selected: { type: 'array', items: { type: 'string' }, description: '选中的选项 label。' },
            custom: { type: 'string', description: '自由输入，选填。' },
          },
        },
      },
    },
    output: {
      ...ok({
        status: { type: 'string', required: true },
        message: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.message),
    },
    timeoutMs: READ_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const sessionId = String(args.session ?? '').trim()
      const denied = outOfScopeMessage('steward_answer', sessionId, await allowedSessionIds())
      if (denied !== '') return { status: 'refused', message: denied }
      const callId = String(args.callId ?? '').trim()
      if (callId === '') throw new Error('steward_answer 需要 callId')
      const raw = Array.isArray(args.answers) ? args.answers : []
      const answers = raw.map((item) => ({
        id: String(item?.id ?? ''),
        selected: Array.isArray(item?.selected) ? item.selected.map(String) : [],
        ...(typeof item?.custom === 'string' && item.custom !== '' ? { custom: item.custom } : {}),
      }))
      const queued=deps.inbox?.find(sessionId,callId)
      if(queued) return deps.inbox.submit(queued,answers)
      const controller = getCtx().get('sessionController')
      const target = await controller.resolveAgent(sessionId)
      const resolved = target?.agent || target?.error ? target : {agent:target}
      const result = await answerQuestion(getCtx(), resolved, callId, answers)
      await ledger.audit({
        action: 'answer',
        target: sessionId,
        after: { callId, status: result.status, count: answers.length },
        confirmation: 'once',
      })
      return { status: result.status, message: result.message }
    },
    presentCall: (args) => ({ card: 'generic', title: '代答提问', kind: 'execute', rawInput: { session: args.session } }),
  })

  // ─────────────────────────── steward_model ───────────────────────────
  register({
    name: 'steward_model',
    description:
      '查看可切换的模型目录（list）、看某会话当前模型（get）、给某会话切模型（set，二次确认）。常用会话和它的子代理会话都能切：普通会话走宿主 sessionController.selectModel（会顺手把全局默认也存一次，set 之后要跟用户说明这一点）；子代理会话走 subagents.selectModel（只改这一个子代理，不动全局默认）。只在用户明确要求切换某个会话/子代理的模型时才调 set，不要自己主动改。',
    parameters: {
      action: { type: 'string', enum: ['list', 'get', 'set'], required: true, description: '要做的动作。' },
      session: { type: 'string', description: 'get/set 时的会话 id。' },
      provider: { type: 'string', description: 'set 时的 provider。' },
      model: { type: 'string', description: 'set 时的模型 id。' },
      interrupt: {type:'boolean',description:'默认等本轮结束再切换，用户明确要求打断时才为 true'},
      reasoningEffort: { type: 'string', description: '可选，推理强度。' },
      confirmToken: { type: 'string', description: '二次确认口令；不带就先返回计划。' },
    },
    output: {
      ...ok({
        action: { type: 'string', required: true },
        done: { type: 'boolean', required: true },
        message: { type: 'string', required: true },
        catalog: { type: 'object', additionalProperties: true, properties: {} },
      }),
      render: (_args, value) => textBlocks(value.message),
    },
    timeoutMs: READ_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const action = args.action
      const controller = getCtx().get('sessionController')

      if (action === 'list') {
        // 宿主真实入口是 modelController.catalog()（0.3.1 修）
        const catalog = await readModelCatalog(getCtx())
        const lines = []
        lines.push(`全局默认：${catalog.default?.provider ?? '?'} / ${catalog.default?.model ?? '?'}`)
        for (const group of catalog.groups ?? []) {
          lines.push(`\n[${group.name ?? group.id}]`)
          for (const model of group.models ?? []) {
            lines.push(`- ${model.id}${model.name && model.name !== model.id ? `（${model.name}）` : ''}`)
          }
        }
        if (Array.isArray(catalog.failures) && catalog.failures.length > 0) {
          lines.push(`\n有 ${catalog.failures.length} 个 provider 目录没读出来。`)
        }
        return { action, done: true, message: lines.join('\n'), catalog }
      }

      const sessionId = String(args.session ?? '').trim()
      if (sessionId === '') return { action, done: false, message: 'get/set 需要带 session。', catalog: {} }
      const denied = outOfScopeMessage('steward_model', sessionId, await allowedSessionIds())
      if (denied !== '') return { action, done: false, message: denied, catalog: {} }

      if (action === 'get') {
        const value = await controller.list({}, NO_ABORT_SIGNAL)
        const row = (value.items ?? []).find((item) => item.sessionId === sessionId)
        if (!row) return { action, done: false, message: `找不到会话 ${sessionId}。`, catalog: {} }
        const sel = row.projections?.values?.modelSelection
        const pick = sel?.next ?? sel?.lastUsed
        return {
          action,
          done: true,
          message: pick
            ? `${sessionId} 当前模型：${pick.provider} / ${pick.model}${pick.reasoningEffort ? `（effort=${pick.reasoningEffort}）` : ''}`
            : `${sessionId} 还没记录过模型选择。`,
          catalog: {},
        }
      }

      // set
      const provider = String(args.provider ?? '').trim()
      const model = String(args.model ?? '').trim()
      if (provider === '' || model === '') {
        return { action, done: false, message: 'set 需要 provider 和 model（先 list 看有什么）。', catalog: {} }
      }
      const plan = `${sessionId} 的模型切换到 ${provider} / ${model}${args.reasoningEffort ? `（effort=${args.reasoningEffort}）` : ''}`
      const check = confirms.consume(args.confirmToken, 'model')
      if (!check.ok) {
        const token = confirms.issue('model', { sessionId, provider, model, interrupt:args.interrupt===true })
        return {
          action,
          done: false,
          message: [
            `要执行：${plan}，${args.interrupt?'打断后切换':'等待本轮结束'}`,
            '影响：只改这一个会话的模型选择；但宿主同时会把全局默认模型也存一次，新会话会跟着变。',
            `请向用户确认。同意后带 confirmToken:"${token}" 重新调用。`,
          ].join('\n'),
          catalog: {},
        }
      }
      try {
        if (check.payload?.sessionId && (check.payload.sessionId!==sessionId || check.payload.provider!==provider || check.payload.model!==model || Boolean(check.payload.interrupt)!==(args.interrupt===true))) {
          return {action,done:false,message:'确认内容已变化，请重新确认。',catalog:{}}
        }
        const result = await (deps.switches?.request ?? setSessionModel)(getCtx(), sessionId, {
          provider,
          model,
          ...(typeof args.reasoningEffort === 'string' && args.reasoningEffort !== ''
            ? { reasoningEffort: args.reasoningEffort }
            : {}),
        }, args.interrupt===true)
        if (!result.ok) {
          return { action, done: false, message: `${result.message}（${result.code}）`, catalog: {} }
        }
        await ledger.audit({
          action: 'model',
          target: sessionId,
          before: check.payload,
          after: { provider, model, selected: result.selected, kind: result.kind },
          confirmation: 'twice',
        })
        return {
          action,
          done: true,
          message: `${result.queued?'已排队':'已执行'}：${plan}。${result.note}`,
          catalog: {},
        }
      } catch (err) {
        return { action, done: false, message: `切换失败：${err?.code ?? ''} ${err?.message ?? String(err)}`, catalog: {} }
      }
    },
    presentCall: (args) => ({ card: 'generic', title: `模型：${args.action}`, kind: 'edit' }),
  })

  // ─────────────────────────── steward_share ───────────────────────────
  register({
    name: 'steward_share',
    description:
      '把总管家 + 常用会话打包成一个 Liveshare 链接（手机入口，二次确认）。默认只读 view；要 write（手机上能发消息）必须显式选。会先跑 relay 自检，relay 不通就不生成坏链接。',
    parameters: {
      action: { type: 'string', enum: ['create', 'list', 'stop', 'test'], description: '默认 create。' },
      ttlMinutes: { type: 'integer', description: '链接有效期，1–10080 分钟，默认 720（12 小时）。' },
      mode: { type: 'string', enum: ['view', 'write'], description: '默认 view（只读）。' },
      shareId: { type: 'string', description: 'stop 时的分享 id。' },
      confirmToken: { type: 'string', description: '二次确认口令。' },
    },
    output: {
      ...ok({
        done: { type: 'boolean', required: true },
        message: { type: 'string', required: true },
        link: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.message),
    },
    timeoutMs: READ_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const action = ['list', 'stop', 'test'].includes(args.action) ? args.action : 'create'
      const shares = getCtx().get('liveshareShares')
      if (!shares) {
        // 0.3（US-001）：探测结果带阶段，明确指出是没装/没启用还是服务出错，不笼统说「不可用」。
        const probe = await probeLiveshare(shares)
        return { done: false, message: `${probe.message}（阶段 ${probe.stage}）`, link: '' }
      }

      if (action === 'list') {
        try {
          const value = await shares.list()
          const owner=getStewardId()
          const items = owner && Array.isArray(value?.shares) ? value.shares.filter(s=>s.sessionId===owner) : []
          if (items.length === 0) return { done: true, message: '当前主管家没有可见分享。', link: '' }
          const writable=items.filter(item=>item.sessionMode==='write').length
          return {done:true,message:'当前主管家现有 '+items.length+' 个分享（可写 '+writable+' 个）。请在本机所有者面板的分享区查看链接或二维码。', link:''}
        } catch {
          return {done:false,message:'读取分享状态失败，请在本机所有者面板检查。',link:''}
        }
      }

      if (action === 'stop') {
        const shareId = String(args.shareId ?? '').trim()
        if (shareId === '') return { done: false, message: 'stop 需要 shareId。', link: '' }
        try {
          await shares.stop({ shareId })
          await ledger.audit({ action: 'share', target: shareId, after: { stopped: true }, confirmation: 'n/a' })
          return { done: true, message: `已停止分享 ${shareId}，原链接立即失效。`, link: '' }
        } catch (err) {
          return { done: false, message: `停止失败（阶段 stop）：${errorText(err)}`, link: '' }
        }
      }

      if (action === 'test') {
        try {
          const relay = await shares.testRelay()
          return {
            done: relay?.ok === true,
            message: relay?.ok === true ? 'relay 通，可以生成链接。' : `relay 不通：${relay?.error ?? relay?.blocking ?? '原因未知'}`,
            link: '',
          }
        } catch (err) {
          return { done: false, message: `relay 自检失败（阶段 test-relay）：${errorText(err)}`, link: '' }
        }
      }

      // create
      const stewardId = getStewardId()
      if (!stewardId) return { done: false, message: '还没设总管家，先 steward_adopt。', link: '' }
      const mode = args.mode === 'write' ? 'write' : 'view'
      const ttlMinutes = typeof args.ttlMinutes === 'number' ? args.ttlMinutes : 720
      if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > 10080) {
        return { done: false, message: `有效期要填 1 到 10080 之间的整数分钟，这次是 ${String(ttlMinutes)}。`, link: '' }
      }
      const check = confirms.consume(args.confirmToken, 'share')
      if (!check.ok) {
        const token = confirms.issue('share', { mode, ttlMinutes })
        return {
          done: false,
          message: [
            `要执行：以总管家会话为入口创建一个 ${mode === 'write' ? '可写' : '只读'}分享，有效期 ${ttlMinutes} 分钟，并把常用名单里的会话都挂进去。`,
            mode === 'write'
              ? '影响：拿到链接的人可以在手机上向这些会话发消息。'
              : '影响：拿到链接的人只能看，不能发消息。',
            `请向用户确认。同意后带 confirmToken:"${token}" 重新调用。`,
          ].join('\n'),
          link: '',
        }
      }
      try {
        const result = await createStewardShare({ service: shares, ledger, stewardId, mode, ttlMinutes, logger })
        if (!result.ok) {
          // 阶段 + 错误码都写出来，和面板的诊断口径一致（US-001）。
          return {
            done: false,
            message: `${result.error.message}（阶段 ${result.error.details?.stage ?? 'unknown'}，${result.error.code}）`,
            link: '',
          }
        }
        const { created, capabilities, warnings, others } = result
        await ledger.audit({
          action: 'share',
          target: created?.shareId ?? 'unknown',
          after: { mode, ttlMinutes, sessions: others.length, capabilities, warnings },
          confirmation: 'twice',
        })
        const lines = [
          `已生成链接（${mode === 'write' ? '可写' : '只读'}，${ttlMinutes} 分钟后失效）：`,
          created?.link ?? '(没有返回链接)',
        ]
        if (warnings.length > 0) {
          lines.push('', '注意：这次分享没有完全就绪：', ...warnings.map((item) => `- ${item}`))
          lines.push('链接本身已创建；可先打开链接试试，或停止该分享后重试。')
        } else {
          lines.push('', '已授权手机 viewer 的面板 Remote（steward/call）。扫码或打开链接进入总管家面板。')
        }
        return {
          done: true,
          message: lines.join('\n'),
          link: created?.link ?? '',
        }
      } catch (err) {
        return { done: false, message: `创建失败（阶段 create）：${errorText(err)}`, link: '' }
      }
    },
    presentCall: (args) => ({ card: 'generic', title: `手机分享：${args.action ?? 'create'}`, kind: 'other' }),
  })

  // ─────────────────────────── steward_feishu（0.4.0）───────────────────────────
  register({
    name: 'steward_feishu',
    description:
      '把总管家面板推到飞书机器人，并在飞书里操控。只有绑定的飞书用户能看和操作。' +
      'action=status 查看状态；push 把完整面板（提纲、汇总、常用列表、待你拍板）推到绑定聊天；' +
      'bind 生成一次性绑定码（用户在飞书私聊机器人发「绑定 <码>」完成绑定）；push_session 推某个会话详情；' +
      'unbind 解绑；disconnect 断开长连接。',
    parameters: {
      action: { type: 'string', enum: ['status', 'push', 'push_session', 'bind', 'unbind', 'disconnect'], description: '默认 status。' },
      session: { type: 'string', description: 'push_session 时的会话 id。' },
    },
    output: {
      ...ok({
        done: { type: 'boolean', required: true },
        message: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.message),
    },
    timeoutMs: RENDER_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      if (!feishu) return { done: false, message: '飞书通道未初始化。' }
      const action = ['push', 'push_session', 'bind', 'unbind', 'disconnect'].includes(args.action) ? args.action : 'status'
      if (action === 'status') {
        const s = feishu.status()
        const stateLabel = { connected: '已连接', connecting: '连接中', stopped: '已停止', error: '出错', unconfigured: '未配置' }[s.state] || s.state
        const lines = [
          `飞书状态：${stateLabel}`,
          `App ID：${s.appId || '（未配置）'}`,
          `平台：${s.domain === 'lark' ? 'Lark 国际版' : '飞书中国版'}`,
          `凭据：${s.hasSecret ? '已保存（不回显）' : '未保存'}`,
          s.bot ? `机器人：${s.bot.name || ''}（${s.bot.openId}）` : '',
          s.bound ? `绑定用户：${s.bound.openId}` : '绑定用户：未绑定',
          s.sdkAvailable === false ? 'SDK：这台机器上没有 @larksuiteoapi/node-sdk' : '',
          s.lastError ? `最近错误：${s.lastError}` : '',
          s.bindCode ? `当前绑定码：${s.bindCode.code}（10 分钟内有效，给用户在飞书里发「绑定 ${s.bindCode.code}」）` : '',
        ].filter(Boolean)
        return { done: true, message: lines.join('\n') }
      }
      if (action === 'bind') {
        if (!getStewardId()) return { done: false, message: '还没设总管家。' }
        const result = await feishu.issueBindCode()
        await ledger.audit({ action: 'feishu-bind-code', target: 'feishu', after: { expiresAt: result.expiresAt }, confirmation: 'n/a' })
        return {
          done: true,
          message: `绑定码：${result.code}（10 分钟内有效）。请在飞书里私聊机器人，发送：绑定 ${result.code}。绑定后只有这个人能看面板和操作。`,
        }
      }
      if (action === 'push') {
        const result = await feishu.push({})
        await ledger.audit({ action: 'feishu-push', target: 'panel', after: { ok: result.ok === true, sent: result.sent ?? 0 }, confirmation: 'n/a' })
        return { done: result.ok === true, message: result.ok ? `已推送 ${result.sent} 张卡片${result.fallback ? '（纯文本回退）' : ''}到绑定聊天。` : result.message || '推送失败' }
      }
      if (action === 'push_session') {
        const sessionId = String(args.session ?? '').trim()
        if (sessionId === '') return { done: false, message: 'push_session 需要 session。' }
        const denied = outOfScopeMessage('steward_feishu', sessionId, await allowedSessionIds())
        if (denied !== '') return { done: false, message: denied }
        const result = await feishu.push({ sessionId })
        await ledger.audit({ action: 'feishu-push', target: sessionId, after: { ok: result.ok === true, sent: result.sent ?? 0 }, confirmation: 'n/a' })
        return { done: result.ok === true, message: result.ok ? `已推送会话 ${sessionId} 的详情（${result.sent} 张卡片）到绑定聊天。` : result.message || '推送失败' }
      }
      if (action === 'unbind') {
        const result = await feishu.unbind()
        await ledger.audit({ action: 'feishu-unbind', target: 'feishu', confirmation: 'n/a' })
        return { done: result.ok === true, message: '已解除飞书绑定；在那个用户重新绑定前，飞书端不会再响应任何指令。' }
      }
      // disconnect
      const result = await feishu.disconnect()
      return { done: result.ok === true, message: result.ok ? '已断开飞书长连接。' : result.message || '断开失败' }
    },
    presentCall: (args) => ({ card: 'generic', title: `飞书分享：${args.action ?? 'status'}`, kind: 'other' }),
  })

  // ─────────────────────────── steward_adopt ───────────────────────────
  register({
    name: 'steward_adopt',
    description:
      '把某个会话设成总管家（整个系统只有一个，设新的旧的自动失效；二次确认）。设好之后，只有那个会话能看到并使用这些工具。',
    parameters: {
      session: { type: 'string', description: '要设为总管家的会话 id；不带就返回当前是谁。' },
      clear: { type: 'boolean', description: '设为 true 表示取消总管家。' },
      confirmToken: { type: 'string', description: '二次确认口令。' },
    },
    output: {
      ...ok({
        done: { type: 'boolean', required: true },
        stewardId: { type: 'string', required: true },
        message: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.message),
    },
    timeoutMs: READ_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const current = getStewardId()
      const target = String(args.session ?? '').trim()
      const clear = args.clear === true

      if (target === '' && !clear) {
        return {
          done: true,
          stewardId: current ?? '',
          message: current
            ? `当前总管家是 ${current}。`
            : '还没设总管家。用 steward_adopt({session:"<会话id>"}) 指定一个。',
        }
      }
      if (!clear && target === current) {
        return { done: true, stewardId: current ?? '', message: `${target} 已经是总管家了。` }
      }

      const check = confirms.consume(args.confirmToken, 'adopt')
      if (!check.ok) {
        const token = confirms.issue('adopt', { target, clear })
        return {
          done: false,
          stewardId: current ?? '',
          message: [
            clear
              ? `要执行：取消总管家（当前 ${current ?? '无'}）。`
              : `要执行：把 ${target} 设成总管家${current ? `，当前 ${current} 同时失效` : ''}。`,
            '影响：只有总管家会话能看到 steward_* 工具；已在跑的会话不受影响。',
            `请向用户确认。同意后带 confirmToken:"${token}" 重新调用。`,
          ].join('\n'),
        }
      }

      await ledger.mutate((state) => {
        state.settings.stewardId = clear ? null : target
      })
      await ledger.audit({
        action: 'adopt',
        target: clear ? (current ?? '') : target,
        before: { stewardId: current },
        after: { stewardId: clear ? null : target },
        confirmation: 'twice',
      })
      const next = clear ? null : target
      return {
        done: true,
        stewardId: next ?? '',
        message: clear ? `已取消总管家（原来是 ${current ?? '无'}）。` : `已把 ${target} 设为总管家${current ? `，${current} 已失效` : ''}。`,
      }
    },
    presentCall: (args) => ({ card: 'generic', title: '设置总管家', kind: 'edit' }),
  })

  // ─────────────────────────── steward_image ───────────────────────────
  register({
    name: 'steward_image',
    description:
      '把当前总览画成一张图（PNG 或降级成 HTML），适合发给 IM / 手机看。渲染失败会自动降级并说明原因。',
    parameters: {
      format: { type: 'string', enum: ['png', 'html'], description: '默认 png，失败自动降级 html。' },
      only: { type: 'string', enum: ['all', 'attention'], description: '默认 all。' },
    },
    output: {
      ...ok({
        ok: { type: 'boolean', required: true },
        path: { type: 'string', required: true },
        format: { type: 'string', required: true },
        message: { type: 'string', required: true },
      }),
      render: (_args, value) => textBlocks(value.message),
    },
    timeoutMs: RENDER_TIMEOUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const rows = await rowsFor(args.only === 'attention' ? 'attention' : 'all')
      await attachDescendants(getCtx(),rows)
      const board = await collectBoard(getCtx(),ledger.snapshot(),rows)
      return renderOverview(rows, { ...board, format: args.format === 'html' ? 'html' : 'png' })
    },
    presentCall: () => ({ card: 'generic', title: '生成总览图', kind: 'other' }),
  })

  for(const factory of [createPanelReadReveal,createPanelSessionActions,createPanelAppearanceActions,createPanelPlanning,createPanelFeishuActions])
    for(const draft of factory(deps))register(draft)

  register(indexDraft({owner:getStewardId,definitionFor:name=>definitions.get(name),shown,orchestrationReady:()=>deps.orchestration?.on?.()===true,select:scoped?.select}))
  if (scoped) disposers.push(host.include(scoped.source))

  return {
    dispose() {
      definitions.clear()
      for (const dispose of disposers.splice(0)) {
        try {
          dispose?.()
        } catch {
          /* 逐个清理，别互相带崩 */
        }
      }
    },
  }
}
