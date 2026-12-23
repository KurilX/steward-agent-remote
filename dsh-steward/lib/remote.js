// dsh-steward / lib/remote.js
// 把面板的 op 面暴露成 Typert Remote（namespace: steward）。
//
// 为什么需要：桌面端和手机端用的是同一套 client.js，但手机（Liveshare viewer）
// 拿不到 owner-only 的 HTTP 路由（/api/steward 会 403 owner-route-not-shared）。
// 只有 Typert Remote 能在 viewer 上调用，前提是它在 shareable catalog 里
// （shareableViewerCatalog 读 ctx.get('typert').local.list()）。
//
// 所以这里做：
//   1. ctx.provide('steward', svc) + svc.typertRemote 绑定 + 原型上的 remote-methods 标记
//   2. ctx.get('typert').register(严格 descriptor) —— 让 local.list() 看到 steward/call 与 steward/follow
//   3. follow 是流式入口（PRD FR-7 / OQ-2 首选）：按短间隔对比 snapshot 指纹，有变化时推送增量帧；
//      客户端订阅失败时退回增量轮询（same cursor/items/removed 契约）。
// 这样 share.setCapabilities({ viewerPluginAccess:'custom', viewerPlugins:[{plugin:'steward'}] })
// 就能把 steward 的方法暴露给手机上的 viewer。

import { createOps } from './route.js'
import fs from 'node:fs'
import path from 'node:path'

const PACKAGE = '@local/dsh-steward'
const SERVICE = 'steward'
const NAMESPACE = 'steward'
const REMOTE_METHODS = '@deepseek-ai/dsh-typert-protocol/remote-methods'
const FOLLOW_INTERVAL_MS = 1500

/** 结构上可被 gateway 识别的失败（remoteErrorOf 只看 isDSHRemoteError + code）。 */
class StewardError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'StewardError'
    this.code = code
    this.isDSHRemoteError = true
    this.details = details && typeof details === 'object' ? details : {}
  }
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

/**
 * 建出 steward 服务对象：call(request) 单次分发，follow(request, signal) 流式订阅。
 * 用 class 是为了让 remote-methods 标记落在原型上（remoteMethods() 只读原型）。
 */
function createService(deps, ops) {
  class StewardService {
    constructor() {
      /** Typert gateway binding: 必须 service === 原对象、serviceKey/namespace 匹配。 */
      this.typertRemote = Object.freeze({ service: this, serviceKey: SERVICE, namespace: NAMESPACE })
    }

    async call(request) {
      const op = typeof request?.op === 'string' ? request.op : ''
      if (op === '') throw new StewardError('steward/bad-request', '缺少 op')
      const body = request && typeof request.body === 'object' && request.body !== null ? request.body : {}
      let result
      try {
        result = await ops.handle(op, body)
      } catch (err) {
        throw new StewardError('steward/internal', `请求处理失败：${err?.message ?? String(err)}`)
      }
      if (result && result.ok === true) return result.value === undefined ? null : result.value
      const error = result?.error ?? {}
      throw new StewardError(error.code ?? 'steward/failed', error.message ?? 'unknown error', error.details)
    }

    /**
     * 流式订阅（@Remote mode:'stream'）：每次状态变化推送一帧。
     * 帧形状：{ type: 'snapshot', value: {...} }（首个完整帧）或 { type: 'delta', value: {cursor, items, removed, ...} }。
     * 客户端断线重连时把已有 cursor 放回 request.body.since，只收增量。
     */
    async *follow(request, signal) {
      const body = request && typeof request.body === 'object' && request.body !== null ? request.body : {}
      let since = typeof body.since === 'string' ? body.since : ''
      let first = true
      while (!signal?.aborted) {
        let frame
        try {
          const delta = await ops.handle('snapshot', since ? { since } : {})
          if (!delta?.ok) {
            yield { type: 'error', error: delta?.error ?? { code: 'steward/failed', message: 'snapshot 失败' } }
            return
          }
          const value = delta.value ?? {}
          if(value.superseded){await sleep(FOLLOW_INTERVAL_MS,signal);continue}
          const cursor = typeof value.cursor === 'string' ? value.cursor : since
          const full = Array.isArray(value.rows)
          const changed = full
            || (Array.isArray(value.items) && value.items.length > 0)
            || (Array.isArray(value.removed) && value.removed.length > 0)
            || value.suggestions !== undefined
            || value.shares !== undefined
            || value.suggestPool !== undefined
            || cursor !== since
          if (changed || first) {
            frame = { type: full ? 'snapshot' : 'delta', value }
            since = cursor
            first = false
          } else {
            since = cursor
            await sleep(FOLLOW_INTERVAL_MS, signal)
            continue
          }
        } catch (err) {
          yield { type: 'error', error: { code: err?.code ?? 'steward/failed', message: err?.message ?? String(err) } }
          return
        }
        yield frame
        await sleep(FOLLOW_INTERVAL_MS, signal)
      }
    }

    async *subscribe(request, signal) {
      yield* this.follow(request, signal)
    }
  }

  // 方法标记（SRC fallback 用；我们同时注册了严格 descriptor，这里留着更稳）
  Object.defineProperty(StewardService.prototype, REMOTE_METHODS, {
    value: Object.freeze({
      version: 1,
      methods: [
        { method: 'call', invocation: { kind: 'direct' } },
        { method: 'follow', mode: 'stream', invocation: { kind: 'direct' } },
      ],
    }),
  })
  return new StewardService()
}

function commonParameters() {
  return [{ name: 'request', wire: 'request', source: 'json', codec: { mode: 'src-json' } }]
}

/** typert 严格 descriptor：call（direct）与 follow（stream）。 */
function descriptors() {
  return [
    {
      id: `${PACKAGE}#${NAMESPACE}/call`,
      service: SERVICE,
      namespace: NAMESPACE,
      method: 'call',
      description: '总管家面板 op 分发（snapshot / detail / ask / answer / decide / overview / model / share …）',
      invocation: { kind: 'direct' },
      parameters: commonParameters(),
      result: { mode: 'src-json' },
    },
    {
      id: `${PACKAGE}#${NAMESPACE}/follow`,
      service: SERVICE,
      namespace: NAMESPACE,
      method: 'follow',
      description: '总管家面板实时流式订阅（按 snapshot 增量推送；不可用时客户端降级为增量轮询）',
      mode: 'stream',
      invocation: { kind: 'direct' },
      parameters: commonParameters(),
      cancellation: { parameter: 'signal' },
      result: { mode: 'src-json' },
    },
    {
      id: `${PACKAGE}#${NAMESPACE}/subscribe`,
      service: SERVICE,
      namespace: NAMESPACE,
      method: 'subscribe',
      description: '总管家面板实时订阅别名（与 follow 同义）',
      mode: 'stream',
      invocation: { kind: 'direct' },
      parameters: commonParameters(),
      cancellation: { parameter: 'signal' },
      result: { mode: 'src-json' },
    },
  ]
}

/**
 * 向宿主注册 steward Remote。
 * @returns 清理函数（卸载时撤销 provide / typert.register）
 */
export function createRemote(deps) {
  const ops = deps.ops ?? createOps(deps)
  const svc = createService(deps, ops)
  const status = { at: null, provide: null, register: null, visible: null, catalog: null }

  /** 写一份注册诊断到台账目录（不抛错；手机 Remote 是硬需求，出问题时要有据可查）。 */
  function report(patch) {
    Object.assign(status, patch, { at: new Date().toISOString() })
    try {
      fs.mkdirSync(deps.ledger.dir, { recursive: true })
      fs.writeFileSync(path.join(deps.ledger.dir, 'remote-status.json'), JSON.stringify(status, null, 2), 'utf8')
    } catch {
      /* 诊断写不下去不影响主流程 */
    }
  }

  return function register() {
    const ctx = deps.getCtx()
    const disposers = []

    try {
      const disposeProvide = ctx.provide(SERVICE, svc)
      if (typeof disposeProvide === 'function') disposers.push(disposeProvide)
      report({ provide: { ok: true, visible: ctx.get(SERVICE) === svc } })
    } catch (err) {
      report({ provide: { ok: false, error: String(err?.stack ?? err?.message ?? err) } })
      deps.logger?.warn?.('[steward] provide 失败：' + (err?.message ?? String(err)))
    }

    try {
      const typert = ctx.get('typert')
      if (typert && typeof typert.register === 'function') {
        const disposeRegister = typert.register({
          package: PACKAGE,
          face: 'host',
          schemas: [],
          model: { services: [], events: [], objects: [] },
          invocations: descriptors(),
        })
        if (typeof disposeRegister === 'function') disposers.push(disposeRegister)
        let catalog = null
        try {
          const all = typert.local?.list?.() ?? []
          catalog = all.filter((item) => item.namespace === NAMESPACE).map((item) => item.id)
        } catch (err) {
          catalog = 'list failed: ' + String(err?.message ?? err)
        }
        report({
          register: { ok: true },
          visible: ctx.get(SERVICE) === svc,
          catalog,
        })
      } else {
        report({ register: { ok: false, error: 'typert service missing' } })
        deps.logger?.warn?.('[steward] 没有 typert 服务：手机 viewer 将看不到总管家面板')
      }
    } catch (err) {
      report({ register: { ok: false, error: String(err?.stack ?? err?.message ?? err) } })
      deps.logger?.warn?.('[steward] typert.register 失败：' + (err?.message ?? String(err)))
    }

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          const result = dispose?.()
          if (result && typeof result.then === 'function') void result.catch(() => {})
        } catch {
          /* 卸载时忽略 */
        }
      }
    }
  }
}

export { StewardError }
