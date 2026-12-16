// dsh-steward / lib/route.js
// 面板用的 HTTP 端点：POST /api/steward/<op>
// 走 ctx.connection.fetch.register —— 信任与鉴权由宿主 Connection 统一处理，
// 所以面板拿到的请求已经是「已认证的 owner」请求。

import { buildRows, buildDetail, detectAttention, attachDescendants } from './observe.js'
import { draftOutline } from './outline.js'
import { answerQuestion, decideCard } from './act.js'
import { qrSvg } from './qr.js'
import { createStewardShare, errorText } from './share.js'

const PREFIX = '/api/steward'

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** 纯数据结果：HTTP 路由把它包成 Response，Typert Remote 直接返回它。 */
function fail(message, code = 'steward/failed') {
  return { ok: false, error: { code, message } }
}

function pass(value) {
  return { ok: true, value }
}

/** 把主会话行补上它的 agent 子会话（带完整状态），形成「主会话 → 子会话」两层。 */
async function withChildren(ctx, rows) {
  await attachDescendants(ctx, rows)
  const childEntries = []
  for (const row of rows) {
    for (const child of row.children || []) {
      childEntries.push({ sessionId: child.sessionId, alias: child.label, order: child.depth })
    }
  }
  if (childEntries.length === 0) return rows
  const childRows = await buildRows(ctx, childEntries)
  const byId = new Map(childRows.map((item) => [item.sessionId, item]))
  for (const row of rows) {
    row.children = (row.children || []).map((child) => ({
      ...(byId.get(child.sessionId) || {}),
      parentId: child.parentId,
      depth: child.depth,
      activity: child.activity,
      label: child.label,
      hasChildren: child.hasChildren,
      sessionId: child.sessionId,
    }))
  }
  return rows
}

/** 面板 op 的核心实现。HTTP 路由与 Typert Remote 共用。 */
export function createOps(deps) {
  const { getCtx, ledger, confirms, getStewardId } = deps

  async function entries() {
    return Object.values(ledger.snapshot().watch)
  }

  async function snapshot() {
    const ctx = getCtx()
    const state = ledger.snapshot()
    const rows = await withChildren(ctx, await buildRows(ctx, await entries()))

    // 提纲首行：总览表格里给它一列，但只读一行，别把整段提纲塞进快照
    for (const row of rows) {
      const stored = state.outline[row.sessionId]
      const first = stored?.outline ? String(stored.outline).split('\n').find((line) => line.trim() !== '') : null
      row.outlineFirstLine = first ? first.trim().slice(0, 40) : null
    }

    let suggestions = []
    try {
      const controller = ctx.get('sessionController')
      const value = await controller.list({})
      const items = Array.isArray(value?.items) ? value.items : []
      const watched = new Set(Object.keys(state.watch))
      suggestions = items
        .filter((item) => !watched.has(item.sessionId))
        .filter((item) => {
          const title = item.projections?.values?.title
          return typeof title === 'string' && title.trim() !== ''
        })
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .slice(0, 8)
        .map((item) => ({
          sessionId: item.sessionId,
          title: item.projections?.values?.title ?? null,
          updatedAt: item.updatedAt ?? null,
          running: item.running === true,
          reason: '最近有活动',
        }))
    } catch {
      suggestions = []
    }

    let shares = []
    try {
      const service = ctx.get('liveshareShares')
      if (service) {
        const value = await service.list()
        shares = (value?.shares ?? []).map((share) => ({
          shareId: share.shareId,
          link: share.link ?? '',
          sessionId: share.sessionId ?? null,
          sessionMode: share.sessionMode ?? null,
        }))
      }
    } catch {
      shares = []
    }

    return {
      stewardId: state.settings.stewardId,
      settings: state.settings,
      rows,
      suggestions,
      suggestPool: Object.values(state.suggest ?? {}),
      shares,
      outlineAuto: state.settings.outlineAuto,
      confirmStoreSize: confirms.size(),
    }
  }

  async function handle(op, body) {
    const ctx = getCtx()

    switch (op) {
      case 'snapshot':
        return pass(await snapshot())

      case 'watch.add': {
        const sessionId = String(body.sessionId ?? '').trim()
        if (sessionId === '') return fail('需要 sessionId')
        const state = ledger.snapshot()
        if (!state.watch[sessionId] && Object.keys(state.watch).length >= state.settings.maxWatch) {
          return fail(`常用名单已到上限 ${state.settings.maxWatch}，先移出几个`)
        }
        await ledger.mutate((s) => {
          const existing = s.watch[sessionId]
          s.watch[sessionId] = {
            sessionId,
            alias: existing?.alias ?? null,
            note: existing?.note ?? null,
            addedAt: existing?.addedAt ?? new Date().toISOString(),
            addedBy: 'manual',
            order: existing?.order ?? Object.keys(s.watch).length,
            pinned: existing?.pinned ?? false,
            suggestReason: null,
          }
          if (s.suggest?.[sessionId]) delete s.suggest[sessionId]
        })
        await ledger.audit({ action: 'watch', target: sessionId, confirmation: 'n/a' })
        return pass(await snapshot())
      }

      case 'watch.remove': {
        const sessionId = String(body.sessionId ?? '').trim()
        await ledger.mutate((s) => {
          delete s.watch[sessionId]
        })
        await ledger.audit({ action: 'unwatch', target: sessionId, confirmation: 'n/a' })
        return pass(await snapshot())
      }

      case 'suggest.dismiss': {
        const sessionId = String(body.sessionId ?? '').trim()
        await ledger.mutate((s) => {
          if (s.suggest) delete s.suggest[sessionId]
        })
        await ledger.audit({ action: 'suggest-dismiss', target: sessionId, confirmation: 'n/a' })
        return pass(await snapshot())
      }

      case 'watch.rename': {
        const sessionId = String(body.sessionId ?? '').trim()
        const alias = String(body.alias ?? '').trim()
        if (!ledger.snapshot().watch[sessionId]) return fail('这个会话不在常用名单里')
        await ledger.mutate((s) => {
          s.watch[sessionId].alias = alias === '' ? null : alias
        })
        return pass(await snapshot())
      }

      case 'watch.pin': {
        const sessionId = String(body.sessionId ?? '').trim()
        if (!ledger.snapshot().watch[sessionId]) return fail('这个会话不在常用名单里')
        await ledger.mutate((s) => {
          s.watch[sessionId].pinned = s.watch[sessionId].pinned !== true
        })
        return pass(await snapshot())
      }

      case 'adopt': {
        const sessionId = String(body.sessionId ?? '').trim()
        const clear = body.clear === true
        let token = typeof body.confirmToken === 'string' ? body.confirmToken : ''
        if (token === '') {
          // 面板里是用户自己点的，视为已经确认过；仍然发一张并立刻用掉，
          // 保证「执行」这个动作在台账里记成 twice。
          token = confirms.issue('adopt', { sessionId, clear })
        }
        const check = confirms.consume(token, 'adopt')
        if (!check.ok) return fail(check.reason, 'steward/confirm-required')
        await ledger.mutate((s) => {
          s.settings.stewardId = clear ? null : sessionId
        })
        await ledger.audit({
          action: 'adopt',
          target: sessionId,
          after: { stewardId: clear ? null : sessionId },
          confirmation: 'twice',
        })
        return pass(await snapshot())
      }

      case 'detail': {
        const sessionId = String(body.sessionId ?? '').trim()
        const detail = await buildDetail(ctx, sessionId, {
          turns: typeof body.turns === 'number' ? body.turns : 8,
          includeTools: body.includeTools === true,
        })
        const attention = await detectAttention(ctx, sessionId)
        const stored = ledger.snapshot().outline[sessionId] ?? null
        return pass({ ...detail, attention, outline: stored })
      }

      case 'outline.save': {
        const sessionId = String(body.sessionId ?? '').trim()
        const outline = String(body.outline ?? '').trim()
        if (outline === '') return fail('提纲不能为空')
        const turnsCovered = typeof body.turnsCovered === 'number' ? body.turnsCovered : 0
        await ledger.mutate((s) => {
          s.outline[sessionId] = {
            revision: (s.outline[sessionId]?.revision ?? 0) + 1,
            outline,
            generatedAt: new Date().toISOString(),
            generatedBy: 'manual',
            turnsCovered,
          }
        })
        await ledger.audit({ action: 'outline', target: sessionId, confirmation: 'n/a' })
        return pass({ outline: ledger.snapshot().outline[sessionId] })
      }

      case 'outline.draft': {
        // 面板里的「生成提纲」按钮：先给一版骨架，用户可改再存。
        const sessionId = String(body.sessionId ?? '').trim()
        const detail = await buildDetail(ctx, sessionId, { turns: 8, includeTools: false })
        const attention = await detectAttention(ctx, sessionId)
        return pass({ outline: draftOutline(detail, attention), turnsCovered: detail.turns[detail.turns.length - 1] ?? 0 })
      }

      case 'ask': {
        const sessionId = String(body.sessionId ?? '').trim()
        const text = String(body.text ?? '')
        const mode = body.mode === 'steer' ? 'steer' : 'queue'
        if (text.trim() === '') return fail('消息不能为空')
        const controller = ctx.get('sessionController')
        try {
          await controller.prompt({
            requestId: `steward-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
            sessionId,
            mode,
            content: [{ type: 'text', text }],
            clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          })
        } catch (err) {
          return fail(`发送失败：${err?.code ?? ''} ${err?.message ?? String(err)}`)
        }
        await ledger.audit({ action: 'ask', target: sessionId, after: { mode, text: text.slice(0, 120) }, confirmation: 'once' })
        return pass({ accepted: true })
      }

      case 'answer': {
        const sessionId = String(body.sessionId ?? '').trim()
        const callId = String(body.callId ?? '').trim()
        if (callId === '') return fail('需要 callId')
        const raw = Array.isArray(body.answers) ? body.answers : []
        const answers = raw.map((item) => ({
          id: String(item?.id ?? ''),
          selected: Array.isArray(item?.selected) ? item.selected.map(String) : [],
          ...(typeof item?.custom === 'string' && item.custom !== '' ? { custom: item.custom } : {}),
        }))
        if (answers.length === 0) return fail('没有给出任何答案')
        const controller = ctx.get('sessionController')
        const resolved = await controller.resolveAgent(sessionId)
        const result = await answerQuestion(ctx, resolved, callId, answers)
        await ledger.audit({
          action: 'answer',
          target: sessionId,
          after: { callId, status: result.status, count: answers.length },
          confirmation: 'once',
        })
        return pass(result)
      }

      case 'decide': {
        const sessionId = String(body.sessionId ?? '').trim()
        const callId = String(body.callId ?? '').trim()
        const verb = String(body.verb ?? '').trim()
        if (callId === '' || verb === '') return fail('需要 callId 和 verb')
        const payload = body.payload && typeof body.payload === 'object' ? body.payload : undefined
        const controller = ctx.get('sessionController')
        const resolved = await controller.resolveAgent(sessionId)
        const result = await decideCard(ctx, resolved, callId, verb, payload)
        await ledger.audit({
          action: 'decide',
          target: sessionId,
          after: { callId, verb, status: result.status },
          confirmation: 'once',
        })
        return pass(result)
      }

      case 'model.set': {
        const sessionId = String(body.sessionId ?? '').trim()
        const provider = String(body.provider ?? '').trim()
        const model = String(body.model ?? '').trim()
        if (sessionId === '' || provider === '' || model === '') return fail('需要 sessionId / provider / model')
        let token = typeof body.confirmToken === 'string' ? body.confirmToken : ''
        if (token === '') {
          token = confirms.issue('model', { sessionId, provider, model })
        }
        const check = confirms.consume(token, 'model')
        if (!check.ok) return fail(check.reason, 'steward/confirm-required')
        const controller = ctx.get('sessionController')
        try {
          const result = await controller.selectModel({
            sessionId,
            provider,
            model,
            ...(typeof body.reasoningEffort === 'string' && body.reasoningEffort !== ''
              ? { reasoningEffort: body.reasoningEffort }
              : {}),
          })
          await ledger.audit({
            action: 'model',
            target: sessionId,
            after: { provider, model, selected: result?.selected },
            confirmation: 'twice',
          })
          return pass({ selected: result?.selected ?? null, note: '宿主同时更新了全局默认模型' })
        } catch (err) {
          return fail(`切换失败：${err?.code ?? ''} ${err?.message ?? String(err)}`)
        }
      }

      case 'model.catalog': {
        const controller = ctx.get('sessionController')
        try {
          const catalog = await controller.modelCatalog()
          return pass({
            default: catalog?.default ?? null,
            groups: (catalog?.groups ?? []).map((group) => ({
              id: group.id,
              name: group.name,
              models: (group.models ?? []).map((model) => ({ id: model.id, name: model.name })),
            })),
            failures: catalog?.failures ?? [],
          })
        } catch (err) {
          return fail(`读模型目录失败：${err?.message ?? String(err)}`)
        }
      }

      case 'share.create': {
        const service = ctx.get('liveshareShares')
        if (!service) return fail('这个 profile 没装 liveshare 能力')
        const stewardId = getStewardId()
        if (!stewardId) return fail('还没设总管家')
        const mode = body.sessionMode === 'write' ? 'write' : 'view'
        const ttlMinutes = typeof body.ttlMinutes === 'number' ? body.ttlMinutes : 720
        let token = typeof body.confirmToken === 'string' ? body.confirmToken : ''
        if (token === '') token = confirms.issue('share', { mode, ttlMinutes })
        const check = confirms.consume(token, 'share')
        if (!check.ok) return fail(check.reason, 'steward/confirm-required')
        try {
          const result = await createStewardShare({ service, ledger, stewardId, mode, ttlMinutes, logger: deps.logger })
          if (!result.ok) return fail(result.error.message, result.error.code)
          const { created, capabilities, warnings, others } = result
          await ledger.audit({
            action: 'share',
            target: created?.shareId ?? 'unknown',
            after: { mode, ttlMinutes, sessions: others.length, capabilities, warnings },
            confirmation: 'twice',
          })
          const link = created?.link ?? ''
          const qr = link === '' ? null : await qrSvg(link, {}, deps.logger)
          return pass({ link, shareId: created?.shareId ?? '', qr, capabilities, warnings, snapshot: await snapshot() })
        } catch (err) {
          return fail(`创建失败：${errorText(err)}`)
        }
      }

      case 'share.qr': {
        const link = String(body.link ?? '').trim()
        if (link === '') return fail('需要 link')
        const qr = await qrSvg(link, {}, deps.logger)
        if (qr === null) return fail('这台机器上没有可用的 qrcode 库，只能直接打开链接', 'steward/no-qrcode')
        return pass({ link, qr })
      }

      case 'share.stop': {
        const service = ctx.get('liveshareShares')
        if (!service) return fail('这个 profile 没装 liveshare 能力')
        const shareId = String(body.shareId ?? '').trim()
        if (shareId === '') return fail('需要 shareId')
        try {
          await service.stop({ shareId })
          await ledger.audit({ action: 'share', target: shareId, after: { stopped: true }, confirmation: 'n/a' })
          return pass(await snapshot())
        } catch (err) {
          return fail(`停止失败：${err?.message ?? String(err)}`)
        }
      }

      case 'image.render': {
        const rows = await buildRows(ctx, await entries())
        const result = await deps.renderOverview(rows, { format: body.format === 'html' ? 'html' : 'png', ctx })
        return pass(result)
      }

      default:
        return fail(`不认识的 op: ${op}`, 'steward/unknown-op')
    }
  }

  return { handle, snapshot }
}

export function createRoute(deps) {
  const { getCtx } = deps
  const { handle } = createOps(deps)

  return function register() {
    const ctx = getCtx()
    const connection = ctx.get('connection')
    if (!connection?.fetch?.register) return () => {}

    const dispose = connection.fetch.register({
      path: PREFIX,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const payload = await request.json()
          const op = typeof payload?.op === 'string' ? payload.op : ''
          if (op === '') return json(200, fail('缺少 op'))
          const body = payload && typeof payload.body === 'object' && payload.body !== null ? payload.body : {}
          return json(200, await handle(op, body))
        } catch (err) {
          return json(200, fail(`请求处理失败：${err?.message ?? String(err)}`, 'steward/internal'))
        }
      },
    })

    return () => {
      try {
        void dispose?.()
      } catch {
        /* 卸载时忽略 */
      }
    }
  }
}
