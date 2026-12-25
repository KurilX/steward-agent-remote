// dsh-steward / lib/ledger.js
// 台账：只用 node:fs 落 JSON，路径在 $DSH_HOME/state/dsh-steward/。
// 设置、会话、排班、备忘、汇总、提纲与审计共享同一条持久化队列。

import { captureReviews } from './memo.js'
import { DEFAULT_DECISION_WAIT_MINUTES, decisionWaitMinutes } from './decision.js'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const STATE_VERSION = 1

export const DEFAULT_SETTINGS = {
  stewardId: null,
  confirmPolicy: {
    ask: 'once',
    answer: 'once',
    decide: 'once',
    model: 'twice',
    share: 'twice',
    adopt: 'twice',
    watch: 'twice',
  },
  imageBackend: 'auto',
  maxWatch: 40,
  // 0.3.3：总管家头像（data:image base64 / http(s) 图片地址 / 不超过 8 个字符的文字或 emoji）
  stewardAvatar: null,
  // 0.3.13：子会话完成后默认自动重生成总管家提纲与常用会话汇总；可在设置里关闭回退手动。
  autoDigest: { enabled: true },
  generation: {},
  patrolNotify: 'exceptions',
  autoDecision: false,
  decisionWaitMinutes: DEFAULT_DECISION_WAIT_MINUTES,
  // 兼容旧台账里的预留字段；新逻辑只读 autoDigest。
  outlineAuto: { enabled: false },
  // 0.4.0：飞书分享 / 绑定（App Secret 不进台账，只在 credentials 记录或本地凭据文件里）。
  feishu: {
    appId: '',
    domain: 'feishu',
    enabled: false,
    boundOpenId: null,
    boundChatId: null,
    boundName: null,
    boundAt: null,
  },
}

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (fromEnv && fromEnv.trim() !== '') return fromEnv
  return path.join(os.homedir(), '.dsh')
}

export function stateDir() {
  return path.join(dshHome(), 'state', 'dsh-steward')
}



function emptyState() {
  return {
    version: STATE_VERSION,
    settings: structuredClone(DEFAULT_SETTINGS),
    watch: {},
    suggest: {},
    memos: [],
    patrolIncidents: [],
    jobs: [],
    switches: [], questions: [], decisions: [],
    digest: {},
    outline: {},
    audit: [],
  }
}

function normalize(raw) {
  const base = emptyState()
  if (!raw || typeof raw !== 'object') return base
  return {
    version: STATE_VERSION,
    settings: {
      ...base.settings,
      ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}),
      decisionWaitMinutes: decisionWaitMinutes(raw.settings),
      confirmPolicy: {
        ...base.settings.confirmPolicy,
        ...(raw.settings && raw.settings.confirmPolicy && typeof raw.settings.confirmPolicy === 'object'
          ? raw.settings.confirmPolicy
          : {}),
      },
      autoDigest: {
        ...base.settings.autoDigest,
        ...(raw.settings && raw.settings.autoDigest && typeof raw.settings.autoDigest === 'object'
          ? raw.settings.autoDigest
          : {}),
      },
      outlineAuto: {
        ...base.settings.outlineAuto,
        ...(raw.settings && raw.settings.outlineAuto && typeof raw.settings.outlineAuto === 'object'
          ? raw.settings.outlineAuto
          : {}),
      },
      feishu: {
        ...base.settings.feishu,
        ...(raw.settings && raw.settings.feishu && typeof raw.settings.feishu === 'object'
          ? raw.settings.feishu
          : {}),
      },
    },
    ownerOverviewTickets: Array.isArray(raw.ownerOverviewTickets) ? raw.ownerOverviewTickets.slice(-512) : [],
    panelFeishuActions: Array.isArray(raw.panelFeishuActions) ? raw.panelFeishuActions.slice(-1024) : [],
    orchestrationRetired: Array.isArray(raw.orchestrationRetired)?raw.orchestrationRetired.slice(-10000):[],
    orchestrationJobs: Array.isArray(raw.orchestrationJobs)?raw.orchestrationJobs.slice(-250):[],
    orchestrationReceipts: raw.orchestrationReceipts&&typeof raw.orchestrationReceipts==="object"?raw.orchestrationReceipts:{},
    reportLookups: Array.isArray(raw.reportLookups)?raw.reportLookups.slice(-1024):[],
    modelFailovers: Array.isArray(raw.modelFailovers)?raw.modelFailovers.slice(-200):[],
    longQueries: Array.isArray(raw.longQueries) ? raw.longQueries : [],
    helperRequests: Array.isArray(raw.helperRequests) ? raw.helperRequests.slice(-500) : [],
    watch: raw.watch && typeof raw.watch === 'object' ? raw.watch : {},
    suggest: raw.suggest && typeof raw.suggest === 'object' ? raw.suggest : {},
    memos: Array.isArray(raw.memos) ? raw.memos : [],
    patrolIncidents: Array.isArray(raw.patrolIncidents) ? raw.patrolIncidents : [],
    completions: Array.isArray(raw.completions) ? raw.completions : [],
    switches: Array.isArray(raw.switches) ? raw.switches : [],
    questions: Array.isArray(raw.questions) ? raw.questions : [],
    decisions: Array.isArray(raw.decisions) ? raw.decisions : [],
    jobs: Array.isArray(raw.jobs) ? raw.jobs : [],
    digest: raw.digest && typeof raw.digest === 'object' ? raw.digest : {},
    outline: raw.outline && typeof raw.outline === 'object' ? raw.outline : {},
    audit: Array.isArray(raw.audit) ? raw.audit : [],
  }
}

export function createLedger(logger) {
  const dir = stateDir()
  const file = path.join(dir, 'ledger.json')
  const tmp = path.join(dir, 'ledger.json.tmp')

  let cache = null
  let writeChain = Promise.resolve()

  function load() {
    if (cache) return cache
    try {
      const text = fs.readFileSync(file, 'utf8')
      cache = normalize(JSON.parse(text))
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        logger?.warn?.(`[dsh-steward] 台账读取失败，按空台账继续：${err.message}`)
      }
      cache = emptyState()
    }
    captureReviews(cache)
    return cache
  }

  function flush() {
    const snapshot = JSON.stringify(load(), null, 2)
    writeChain = writeChain.catch(() => {}).then(
      async () => {
        try {
          fs.mkdirSync(dir, { recursive: true })
          fs.writeFileSync(tmp, snapshot, 'utf8')
          fs.renameSync(tmp, file)
        } catch (err) {
          logger?.error?.(`[dsh-steward] 台账写入失败：${err.message}`)
          throw err
        }
      },
    )
    return writeChain
  }

  /** 同步读一个快照（调用方别改它） */
  function snapshot() {
    return load()
  }

  /** 改一次并落盘 */
  async function mutate(fn) {
    const state = load()
    const previousSummary = state.digest?.summary
    const result = await fn(state)
    if (previousSummary !== state.digest?.summary) captureReviews(state)
    await flush()
    return result
  }

  async function audit(entry) {
    const record = {
      at: new Date().toISOString(),
      stewardId: load().settings.stewardId ?? null,
      ...entry,
    }
    await mutate((state) => {
      state.audit.push(record)
      if (state.audit.length > 500) state.audit.splice(0, state.audit.length - 500)
    })
    return record
  }

  return { dir, file, snapshot, mutate, audit, flush }
}
