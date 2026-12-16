// dsh-steward / lib/tools.js
// 模型面的 11 个工具。全部注册在 ctx.tools 上，用 when 限定「只有总管家会话可见」。
//
// 约定：
// - 读工具直接执行；写工具里 ask/answer/decide 属于「一次执行类」直接执行；
//   model/share/adopt 属于「二次确认类」，不带 confirmToken 时只回计划 + 口令。

import { clip, buildRows, buildDetail, detectAttention } from './observe.js'
import { buildOutlineMaterial, draftOutline, outlineKey } from './outline.js'
import { answerQuestion, decideCard } from './act.js'
import { createStewardShare, errorText } from './share.js'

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
  const { getCtx, ledger, confirms, getStewardId, setStewardId, renderOverview, share, logger } = deps

  const disposers = []

  function register(definition) {
    const dispose = getCtx().tools.register(definition, {
      when: (context) => {
        const stewardId = getStewardId()
        // 还没设总管家时放开，否则新装的插件永远没法被指定
        if (!stewardId) return true
        return context?.agent?.id === stewardId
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
    const rows = await buildRows(getCtx(), entries)
    if (only === 'attention') {
      return rows.filter((row) => row.status === 'needs-you' || row.pendingInput.length > 0)
    }
    return rows
  }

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
              : '常用名单还是空的。用 steward_watch 的 add 动作把要盯的会话加进来。',
        }
      }
      const lines = rows.map((row, index) => {
        const bits = [`${index + 1}. ${row.display}`, row.status]
        if (row.model) bits.push(row.model.label)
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

  // ─────────────────────────── steward_watch ───────────────────────────
  register({
    name: 'steward_watch',
    description:
      '维护「常用会话名单」：add 加入、remove 移出、list 列出、rename 改别名、suggest 记一条建议（不会自动加入，等用户决定）。名单是总管家的唯一数据来源。',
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
        await ledger.mutate((state) => {
          delete state.watch[sessionId]
        })
        await ledger.audit({ action: 'unwatch', target: sessionId, confirmation: 'n/a' })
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
      await ledger.mutate((s) => {
        const existing = s.watch[sessionId]
        s.watch[sessionId] = {
          sessionId,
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
        confirmation: 'n/a',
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
      turns: { type: 'integer', description: '看最近几轮，默认 6，最多 20。' },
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
      '提纲。get 读已经存下的提纲；generate 先返回「提纲素材」（最近几轮原文 + 待处理迹象），你把提纲写好后再用 save 存回去。第一版按需生成，不做后台自动算。',
    parameters: {
      session: { type: 'string', required: true, description: '会话 id。' },
      action: {
        type: 'string',
        enum: ['get', 'generate', 'save'],
        description: 'get 读、generate 取素材、save 存。默认 get。',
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

      // generate
      const detail = await buildDetail(getCtx(), sessionId, { turns: 8, includeTools: false })
      const attention = await detectAttention(getCtx(), sessionId)
      const material = buildOutlineMaterial(detail, attention)
      const draft = draftOutline(detail, attention)
      return {
        action,
        outline: draft,
        material,
        stale: false,
        message: [
          '下面是素材，请据此写 3–6 行提纲（目标/已做/在做/卡点），然后用 steward_outline({action:"save", outline:"…"}) 存回去。',
          '',
          material,
        ].join('\n'),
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
      const text = String(args.text ?? '')
      const mode = args.mode === 'steer' ? 'steer' : 'queue'
      if (text.trim() === '') throw new Error('steward_ask 需要非空的 text')
      const controller = getCtx().get('sessionController')
      const requestId = `steward-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      try {
        await controller.prompt({
          requestId,
          sessionId,
          mode,
          content: [{ type: 'text', text }],
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        })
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
      const callId = String(args.callId ?? '').trim()
      const verb = String(args.verb ?? '').trim()
      const payload = args.payload && typeof args.payload === 'object' ? args.payload : undefined
      const controller = getCtx().get('sessionController')
      const resolved = await controller.resolveAgent(sessionId)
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
      const callId = String(args.callId ?? '').trim()
      if (callId === '') throw new Error('steward_answer 需要 callId')
      const raw = Array.isArray(args.answers) ? args.answers : []
      const answers = raw.map((item) => ({
        id: String(item?.id ?? ''),
        selected: Array.isArray(item?.selected) ? item.selected.map(String) : [],
        ...(typeof item?.custom === 'string' && item.custom !== '' ? { custom: item.custom } : {}),
      }))
      const controller = getCtx().get('sessionController')
      const resolved = await controller.resolveAgent(sessionId)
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
      '查看可切换的模型目录（list）、看某会话当前模型（get）、给某会话切模型（set，二次确认）。注意：宿主切会话模型时会顺手把全局默认也存一次，所以 set 之后要跟用户说明这一点。',
    parameters: {
      action: { type: 'string', enum: ['list', 'get', 'set'], required: true, description: '要做的动作。' },
      session: { type: 'string', description: 'get/set 时的会话 id。' },
      provider: { type: 'string', description: 'set 时的 provider。' },
      model: { type: 'string', description: 'set 时的模型 id。' },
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
        const catalog = await controller.modelCatalog()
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

      if (action === 'get') {
        const value = await controller.list({})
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
        const token = confirms.issue('model', { sessionId, provider, model })
        return {
          action,
          done: false,
          message: [
            `要执行：${plan}`,
            '影响：只改这一个会话的模型选择；但宿主同时会把全局默认模型也存一次，新会话会跟着变。',
            `请向用户确认。同意后带 confirmToken:"${token}" 重新调用。`,
          ].join('\n'),
          catalog: {},
        }
      }
      try {
        const result = await controller.selectModel({
          sessionId,
          provider,
          model,
          ...(typeof args.reasoningEffort === 'string' && args.reasoningEffort !== ''
            ? { reasoningEffort: args.reasoningEffort }
            : {}),
        })
        await ledger.audit({
          action: 'model',
          target: sessionId,
          before: check.payload,
          after: { provider, model, selected: result?.selected },
          confirmation: 'twice',
        })
        return {
          action,
          done: true,
          message: `已执行：${plan}。注意全局默认也已被顺带更新。`,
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
      if (!shares) return { done: false, message: '这个 profile 没装 liveshare 能力，手机入口不可用。', link: '' }

      if (action === 'list') {
        try {
          const value = await shares.list()
          const items = value?.shares ?? []
          if (items.length === 0) return { done: true, message: '当前没有活着的分享链接。', link: '' }
          const lines = items.map((share) => `- ${share.shareId} · ${share.link ?? '(无链接)'} · 会话 ${share.sessionId ?? '?'}`)
          return { done: true, message: ['现有分享：', ...lines].join('\n'), link: '' }
        } catch (err) {
          return { done: false, message: `读分享列表失败：${err?.message ?? String(err)}`, link: '' }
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
          return { done: false, message: `停止失败：${err?.message ?? String(err)}`, link: '' }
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
          return { done: false, message: `relay 自检失败：${err?.message ?? String(err)}`, link: '' }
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
        if (!result.ok) return { done: false, message: result.error.message, link: '' }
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
          lines.push('', '⚠ 这次分享没有完全就绪：', ...warnings.map((item) => `- ${item}`))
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
        return { done: false, message: `创建失败：${errorText(err)}`, link: '' }
      }
    },
    presentCall: (args) => ({ card: 'generic', title: `手机分享：${args.action ?? 'create'}`, kind: 'other' }),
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
      return renderOverview(rows, { format: args.format === 'html' ? 'html' : 'png' })
    },
    presentCall: () => ({ card: 'generic', title: '生成总览图', kind: 'other' }),
  })

  return {
    dispose() {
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
