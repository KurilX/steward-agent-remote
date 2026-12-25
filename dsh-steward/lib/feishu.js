import { panelFeishuApprovalNotice } from './panel-feishu-actions.js'
import {overviewPng} from './panel-overview-png.js'
import {activeOverviewTickets,claimOwnerOverview,isOwnerOverviewPhrase,ownerOverviewTicket,textRequestsOwnerOverview} from './feishu-owner-overview.js'
import {privateImageHandler,sendPrivateImage} from './feishu-images.js'
import {imageBinding} from './image-relay.js'
import {isWorklogView,requestsVerbatim,worklogArguments,WORKLOG_HELP} from './worklog.js'
import {worklogProposalCard,worklogWeekCard} from './feishu-worklog.js'
import {buildFeishuSummaryReport,feishuSummaryCard,feishuSummaryPlain,feishuCardRejected,feishuSummaryGlance} from './feishu-summary.js'
// dsh-steward / lib/feishu.js
// 飞书分享通道：把总管家面板渲染成飞书互动卡片，推送给绑定的飞书用户；
// 反过来通过飞书长连接（WSClient）接收消息和卡片按钮回调，用同一套面板 op 执行操控。
//
// 权限边界（一等需求）：只有绑定过的飞书用户（open_id 白名单）可以读取面板内容或触发操作；
// 消息事件与卡片回调两条入口都要校验。绑定流程是：面板生成一次性绑定码 → 用户在飞书私聊里
// 发送「绑定 <码>」→ 记为绑定用户。
//
// 依赖策略与 qr.js 一致：@larksuiteoapi/node-sdk 不是本插件的 package 依赖，
// 运行时用 createRequire 从 DSH profile 根目录解析；找不到就给出可诊断的状态，不崩插件。
// App Secret 只进宿主的 credentials 记录（scope=steward，id=feishu）；credentials 不可用时
// 才降级到 0600 权限的本地文件。任何状态 / 快照 / 卡片 / 日志都不会带出 Secret。

import { activityOrder } from './activity.js'
import { tagged, byTag } from './groups.js'
import { cleanVisibleText } from './observe.js'
import {randomUUID} from 'node:crypto'
import {createReadLanes} from './perf-read.js'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {validReceiptId} from './report-local-safety.js'
import {reportPlatformStep} from './report-platform-receipt.js'
import {targetsOf,resolveView,ordinalOf} from './feishu-view.js'
import { parseReport } from './report-delivery.js'
import { randomBytes } from 'node:crypto'
import { stateDir } from './ledger.js'
import { qrSvg } from './qr.js'

function botAvatar(info) {
  const value = String(info?.bot?.avatar_url ?? '').trim()
  if (!value || value.length > 2048) return ''
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

export const DEFAULT_FEISHU_SETTINGS = {
  avatarUrl: '',
  appId: '',
  // 'feishu' = 中国版飞书（open.feishu.cn）；'lark' = 国际版 Lark（open.larksuite.com）
  domain: 'feishu',
  // 保存配置后是否在插件加载时自动连上长连接
  enabled: false,
  boundOpenId: null,
  boundChatId: null,
  boundName: null,
  boundAt: null,
}

const CREDENTIAL_KEY = 'steward/feishu'
const BIND_CODE_TTL_MS = 10 * 60 * 1000
const APP_ID_RE = /^cli_[0-9a-fA-F]{16}$/
const MAX_CARD_BYTES = 24000
const MAX_CARD_CHARS = 1600
const MAX_CARDS = Infinity
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const SDK_PACKAGE = '@larksuiteoapi/node-sdk'
const QUESTION_PUSH_TTL_MS = 30 * 60 * 1000
const PENDING_ANSWER_TTL_MS = 30 * 60 * 1000
const QUESTION_CHECK_DELAY_MS = 100
const NO_ABORT_SIGNAL = new AbortController().signal

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (fromEnv && fromEnv.trim() !== '') return fromEnv
  return path.join(os.homedir(), '.dsh')
}

let sdkCache = null
let sdkTried = false

/** 从 DSH profile 根目录解析 Lark SDK；解析不到返回 null。 */
export function loadLarkSdk(logger) {
  if (sdkTried) return sdkCache
  sdkTried = true
  const anchors = [
    path.join(dshHome(), 'profiles', 'desktop', 'package.json'),
    path.join(dshHome(), 'package.json'),
    process.env.DSH_FEISHU_SDK_ANCHOR || '',
    path.join(process.cwd(), 'package.json'),
  ]
  for (const anchor of anchors) {
    if (!anchor) continue
    try {
      sdkCache = createRequire(anchor)(SDK_PACKAGE)
      return sdkCache
    } catch {
      /* 换下一个锚点 */
    }
  }
  try {
    sdkCache = createRequire(import.meta.url)(SDK_PACKAGE)
    return sdkCache
  } catch {
    logger?.warn?.(`[dsh-steward] 找不到 ${SDK_PACKAGE}，飞书分享不可用（请在 profile 里安装它，或改用手机网页分享）`)
    sdkCache = null
    return null
  }
}

export function resetSdkCacheForTests() {
  sdkCache = null
  sdkTried = false
}

/** 不转发任何可能含敏感信息的 SDK 日志，只留一条脱敏后的摘要。 */
function createQuietLogger(sink) {
  const emit = (level) => (args) => {
    try {
      const text = (Array.isArray(args) ? args : [args]).map((item) => String(item)).join(' ')
      const clean = text.replace(/app_secret["':=\s]+[A-Za-z0-9_-]+/gi, 'app_secret=***').slice(0, 300)
      if (clean.trim() === '') return
      sink?.(level, clean)
    } catch {
      /* 日志失败不影响主流程 */
    }
  }
  return { error: emit('error'), warn: emit('warn'), info: emit('info'), debug: emit('debug') }
}

// ───────────── 凭据存储（Secret 不落台账、不出状态） ─────────────

function secretFilePath() {
  return path.join(stateDir(), 'feishu-secret.json')
}

function createSecretStore(getCtx, logger) {
  function service() {
    try {
      return getCtx()?.get?.('credentials') ?? null
    } catch {
      return null
    }
  }
  function readFileSecret() {
    try {
      const parsed = JSON.parse(fs.readFileSync(secretFilePath(), 'utf8'))
      return typeof parsed?.appSecret === 'string' && parsed.appSecret !== '' ? parsed.appSecret : ''
    } catch {
      return ''
    }
  }
  return {
    async load() {
      const svc = service()
      if (svc && typeof svc.readRecord === 'function') {
        try {
          const record = await svc.readRecord(CREDENTIAL_KEY)
          if (record && record.kind === 'grant' && record.payload && typeof record.payload.appSecret === 'string' && record.payload.appSecret !== '') {
            return record.payload.appSecret
          }
          return ''
        } catch (err) {
          logger?.warn?.(`[dsh-steward] 读取飞书凭据记录失败，改用本地凭据文件：${cleanError(err)}`)
        }
      }
      return readFileSecret()
    },
    async save(appSecret) {
      const svc = service()
      if (svc && typeof svc.modifyRecord === 'function') {
        try {
          await svc.modifyRecord(CREDENTIAL_KEY, async () => ({ kind: 'grant', payload: { appSecret } }))
          return { via: 'credentials' }
        } catch (err) {
          logger?.warn?.(`[dsh-steward] 写入飞书凭据记录失败，改用本地凭据文件：${cleanError(err)}`)
        }
      }
      try {
        fs.mkdirSync(stateDir(), { recursive: true })
        fs.writeFileSync(secretFilePath(), JSON.stringify({ appSecret }), { encoding: 'utf8', mode: 0o600 })
        try { fs.chmodSync(secretFilePath(), 0o600) } catch { /* Windows 上 chmod 可能无效 */ }
      } catch (err) {
        throw new Error(`保存飞书凭据失败：${cleanError(err)}`)
      }
      return { via: 'file' }
    },
    async clear() {
      const svc = service()
      if (svc && typeof svc.deleteRecord === 'function') {
        try { await svc.deleteRecord(CREDENTIAL_KEY) } catch { /* 删除失败不阻塞解绑 */ }
      }
      try { fs.rmSync(secretFilePath(), { force: true }) } catch { /* 忽略 */ }
    },
  }
}

// ───────────── 卡片构建（纯函数，可测试） ─────────────

/** 把文本压到上限内，并标记截断。 */
export function clipText(text, maxChars = MAX_CARD_CHARS) {
  const value = String(text ?? '')
  if (value.length <= maxChars) return { text: value, truncated: false }
  return { text: value.slice(0, Math.max(0, maxChars - 1)) + '…', truncated: true }
}

/** 0.7.1：按钮文案超长时保留完整文字（最多 30 字）并补省略号，避免静默截断成半个路径。 */
export function clipButtonText(label, maxChars = 30) {
  const raw = String(label ?? '').trim()
  if (raw.length <= maxChars) return raw
  // 尽量在空格/分隔符处收尾，路径太长时仍保留明确省略号。
  const cut = raw.slice(0, maxChars - 1)
  const at = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('：'), cut.lastIndexOf('/'), cut.lastIndexOf('\\'))
  return (at >= Math.floor(cut.length / 3) ? cut.slice(0, at) : cut) + '…'
}

/**
 * 把若干 markdown 段落 + 按钮组拼成一张或多张飞书互动卡片（schema 1.0）。
 * 飞书对卡片 JSON 有体量限制（实测约 30KB 会被拒），这里按 24KB 预算分卡；
 * 长段分块，发送时保留所有页，按需翻页。
 */
export function buildCards({ title, subtitle, template, parts, buttons, maxBytes = MAX_CARD_BYTES, maxChars = MAX_CARD_CHARS, maxCards = MAX_CARDS } = {}) {
  const normalized = []
  for (const raw of Array.isArray(parts) ? parts : []) {
    const value = String(raw ?? '').trim()
    if (value === '') continue
    // 先按段落内换行切块，保证任何单块都不会超过 maxChars
    const lines = value.split('\n')
    let buffer = ''
    const flush = () => {
      if (buffer.trim() !== '') normalized.push(buffer)
      buffer = ''
    }
    for (const line of lines) {
      if (line.length > maxChars) {
        flush()
        for (let i = 0; i < line.length;) {
          let end=Math.min(line.length,i+maxChars)
          if(end<line.length && /[\uD800-\uDBFF]/.test(line[end-1])) end += maxChars===1 ? 1 : -1
          normalized.push(line.slice(i,end))
          i=end
        }
        continue
      }
      if (buffer !== '' && buffer.length + 1 + line.length > maxChars) flush()
      buffer = buffer === '' ? line : `${buffer}\n${line}`
    }
    flush()
  }
  const buttonList = (Array.isArray(buttons) ? buttons : []).filter((b) => b && typeof b.label === 'string' && b.label.trim() !== '')

  const makeActionRows = (list) => {
    const rows = []
    for (let i = 0; i < list.length; i += 2) {
      const chunk = list.slice(i, i + 2)
      rows.push({
        tag: 'action',
        actions: chunk.map((button) => ({
          tag: 'button',
          // 0.7.1：不静默截断按钮文案；超长时加省略号，具体编号/选项见卡片正文。
          text: { tag: 'plain_text', content: clipButtonText(button.label, 30) },
          type: button.style === 'primary' ? 'primary' : (button.style === 'danger' ? 'danger' : 'default'),
          value: button.value && typeof button.value === 'object' ? button.value : {},
        })),
      })
    }
    return rows
  }

  const cards = []
  let current = []
  const bytesOf = (elements, header) => Buffer.byteLength(JSON.stringify({
    config: { wide_screen_mode: true },
    ...(header ? { header } : {}),
    elements,
  }), 'utf8')

  const headerOf = (index, total) => ({
    title: { tag: 'plain_text', content: `${title || '总管家面板'}${total > 1 ? `（${index + 1}/${total}）` : ''}`.slice(0, 80) },
    template: template || 'blue',
  })

  const flush = () => {
    if (current.length === 0) return
    cards.push(current)
    current = []
  }

  // 第一遍：按预算打包段落（先按单卡估算，标题多卡编号的额外字节忽略不计）
  for (const part of normalized) {
    const element = { tag: 'markdown', content: part }
    const candidate = [...current, element]
    if (current.length > 0 && (current.length>=10 || bytesOf(candidate, headerOf(0, 1)) > Math.min(12000,maxBytes))) {
      flush()
      current.push(element)
    } else {
      current.push(element)
    }
  }
  flush()

  if (cards.length === 0) cards.push([])
  // 超过上限：砍掉后续段落，在最后一张卡片上注明
  let truncated = false
  if (cards.length > maxCards) {
    truncated = true
    cards.length = maxCards
    cards[maxCards - 1] = [...cards[maxCards - 1], { tag: 'markdown', content: '…（内容过长，后续部分已省略）' }]
  }
  // 插入副标题
  if (subtitle && cards.length > 0) {
    cards[0] = [{ tag: 'markdown', content: String(subtitle).slice(0, 400) }, ...cards[0]]
  }
  // Choice pages carry their own rows (and only those rows); never replicate the
  // last page's answers or silently keep just the first four when the budget is full.
  if (buttonList.some(needsOptionRow)) {
    const rows = buttonList.filter(b => b.value?.a === 'ans').map(optionRow)
    const controls = makeActionRows(buttonList.filter(b => b.value?.a !== 'ans'))
    for (const row of rows) {
      const page = cards.at(-1)
      if (page.length && (page.length >= 12 || bytesOf([...page, row, ...controls], headerOf(0, 1)) > Math.min(10500, maxBytes / 2))) cards.push([row])
      else page.push(row)
    }
    return cards.map((elements, index) => ({
      config: { wide_screen_mode: true }, header: headerOf(index, cards.length),
      elements: [...elements, ...controls], _kind: 'question', _optionRows: true,
    }))
  }
  // 按钮只挂在最后一张卡片；按钮组也做体量检查，放不下就不挂按钮（正文优先）
  const last = cards[cards.length - 1]
  const withButtons = buttonList.length > 0 ? [...last, ...makeActionRows(buttonList)] : last
  if (buttonList.length > 0 && bytesOf(withButtons, headerOf(cards.length - 1, cards.length)) <= maxBytes) {
    cards[cards.length - 1] = withButtons
  } else if (buttonList.length > 0) {
    const half = buttonList.slice(0, Math.min(4, buttonList.length))
    const rows = makeActionRows(half)
    if (bytesOf([...last, ...rows], headerOf(cards.length - 1, cards.length)) <= maxBytes) {
      cards[cards.length - 1] = [...last, ...rows]
    }
  }

  const total = cards.length
  return cards.map((elements, index) => ({
    config: { wide_screen_mode: true },
    header: headerOf(index, total),
    elements,
    ...(index === total - 1 && truncated ? { _truncated: true } : {}),
  }))
}

// 保留首屏摘要和主要操作。长正文及次要操作在手机上按需展开。
export function compactCard(card) {
  const elements = []
  const panel = (content, children) => ({
    tag: 'collapsible_panel', expanded: false,
    header: { title: { tag: 'plain_text', content } }, elements: children,
  })
  // 0.7.1：提问卡片首屏必须能看到完整选项，不折叠正文。
  const keepOpen = card?._kind === 'question' || card?._kind === 'completion-report'
  const isPanel = card?._kind === 'panel'
  const visibleRows = isPanel ? 3 : 2
  const actions = card.elements.filter(e => e.tag === 'action')
  let sections = 0
  for (const el of card.elements) {
    if (el.tag === 'action') continue
    if (el.tag !== 'markdown') { elements.push(el); continue }
    const content = el.content
    if (sections++) elements.push({ tag: 'hr' })
    if (!keepOpen && (content.length > 360 || sections > 3 || el.fold)) {
      const heading = content.split('\n')[0].replace(/[*#]/g, '').trim().slice(0, 42)
      elements.push(panel(heading || '查看详情', [{ tag: 'markdown', content }]))
    } else elements.push(el)
  }
  // 面板的高频入口放在状态摘要之后，避免被长正文和折叠内容淹没。
  if (isPanel) elements.splice(Math.min(1, elements.length), 0, ...actions.slice(0, visibleRows))
  else elements.push(...actions.slice(0, visibleRows))
  // 提问卡片的选项按钮超过两行时也保持展开，避免长选项按钮藏进折叠面板。
  if (actions.length > visibleRows) {
    if (keepOpen) elements.push(...actions.slice(visibleRows))
    else {
      // Feishu 1.0 requires the legacy action wrapper at the root only. A nested
      // action renders its buttons but does not register their callbacks.
      // https://open.feishu.cn/document/feishu-cards/card-components/interactive-components/button.md
      const nested = actions.slice(visibleRows).map(({ actions: buttons }) => ({
        tag: 'column_set', flex_mode: 'flow',
        columns: buttons.map(({ value, ...button }) => ({
          tag: 'column', width: 'weighted', weight: 1,
          elements: [{ ...button, width: 'fill',
            ...(value ? { behaviors: [{ type: 'callback', value }] } : {}) }],
        })),
      }))
      elements.push(panel('更多操作与会话', nested))
    }
  }
  const out = { ...card, elements }
  delete out._optionRows
  delete out._kind
  return out
}

/** 从卡片里抽出纯文本（卡片被拒时的纯文本回退用）。 */
export function cardsPlainText(cards) {
  const lines = []
  for (const card of Array.isArray(cards) ? cards : []) {
    const title = card?.header?.title?.content
    if (title) lines.push(`【${title}】`)
    for (const element of Array.isArray(card?.elements) ? card.elements : []) {
      if (element?.tag === 'markdown' && typeof element.content === 'string') lines.push(element.content)
      if (element?.tag === 'div' && element.text?.tag==='plain_text' && typeof element.text.content==='string')lines.push(element.text.content)
      if (element?.tag === 'interactive_container') {
        const b=element.behaviors?.[0]?.value, label=b?.v?.[0], displayed=element.elements?.[0]?.text?.content
        if(typeof label==='string' && typeof displayed==='string')lines.push(displayed.replaceAll('\u200b',''))
      }
    }
  }
  return lines.join('\n\n')
}

// ───────────── 网关 ─────────────

function cleanError(err) {
  const code = err?.code ? `${err.code} ` : ''
  const message = err?.message ?? String(err ?? '')
  return `${code}${message}`.replace(/app_secret["':=\s]+[A-Za-z0-9_-]+/gi, 'app_secret=***').slice(0, 300)
}

function randomBindCode() {
  return randomBytes(4).toString('hex').toUpperCase()
}

// ───────────── 扫码创建机器人（飞书设备注册，参考 @michengai/dsh-im-connect） ─────────────

const QR_ACCOUNTS_FEISHU = 'https://accounts.feishu.cn'
const QR_ACCOUNTS_LARK = 'https://accounts.larksuite.com'

export function accountsBase(domain) {
  return domain === 'lark' ? QR_ACCOUNTS_LARK : QR_ACCOUNTS_FEISHU
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function cleanString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/** 解析设备注册 begin 响应；缺字段或带 error 时抛错。 */
export function parseFeishuQrBegin(body, now = Date.now()) {
  const record = asRecord(body)
  const err = cleanString(record.error)
  if (err) throw new Error(`飞书扫码服务返回错误：${err}`)
  const deviceCode = cleanString(record.device_code)
  const qrUrl = cleanString(record.verification_uri_complete)
  if (!deviceCode || !qrUrl) throw new Error('飞书扫码服务没有返回完整的二维码')
  const expiresIn = Number(record.expire_in ?? record.expires_in)
  const interval = Number(record.interval)
  return {
    deviceCode,
    qrUrl,
    expiresAt: now + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 300) * 1000,
    pollIntervalMs: (Number.isFinite(interval) && interval > 0 ? interval : 5) * 1000,
  }
}

/** 解析 poll 响应：waiting / success / expired / failed，带凭据与可选平台切换。 */
export function parseFeishuQrPoll(body, currentBase = QR_ACCOUNTS_FEISHU) {
  const record = asRecord(body)
  const userInfo = asRecord(record.user_info)
  const brand = cleanString(userInfo.tenant_brand)
  let baseUrl = currentBase
  if (brand && brand.toLowerCase() === 'lark' && currentBase !== QR_ACCOUNTS_LARK) baseUrl = QR_ACCOUNTS_LARK
  const appId = cleanString(record.client_id)
  const appSecret = cleanString(record.client_secret)
  if (appId && appSecret) {
    const ownerOpenId = cleanString(userInfo.open_id) || ''
    return { status: 'success', credentials: { appId, appSecret, ownerOpenId }, baseUrl }
  }
  const err = cleanString(record.error)
  if (err === 'authorization_pending') return { status: 'waiting', baseUrl }
  if (err === 'slow_down') return { status: 'waiting', baseUrl, pollIntervalMs: 10_000 }
  if (err === 'access_denied') return { status: 'failed', error: '扫码者拒绝了授权', baseUrl }
  if (err === 'expired_token') return { status: 'expired', error: '二维码已过期，请重新生成', baseUrl }
  if (err) return { status: 'failed', error: `飞书扫码服务返回错误：${err}`, baseUrl }
  return { status: 'waiting', baseUrl }
}

function normalizeText(text) {
  return String(text ?? '')
    .replace(/@_user_\d+/g, ' ')
    .replace(/@_all/g, ' ')
    .replace(/\u00a0/g, ' ')
    .trim()
}

/** 从飞书消息事件里取出文本（只支持 text / post；其它类型返回空串）。 */
export function extractMessageText(message) {
  if (!message || typeof message !== 'object') return ''
  const type = String(message.message_type ?? '')
  let parsed = message.content
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) } catch { parsed = null }
  }
  if (type === 'text') {
    if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string') return normalizeText(parsed.text)
    return typeof message.content === 'string' ? normalizeText(message.content) : ''
  }
  if (type === 'post' && parsed && typeof parsed === 'object') {
    const blocks = parsed.content ? parsed : (parsed.zh_cn ?? parsed.en_us ?? Object.values(parsed)[0])
    if (!blocks || typeof blocks !== 'object') return ''
    const out = []
    if (typeof blocks.title === 'string' && blocks.title.trim() !== '') out.push(blocks.title.trim())
    for (const row of Array.isArray(blocks.content) ? blocks.content : []) {
      const parts = []
      for (const item of Array.isArray(row) ? row : []) {
        if (item?.tag === 'at') continue
        if (typeof item?.text === 'string') parts.push(item.text)
      }
      if (parts.length > 0) out.push(parts.join('').trim())
    }
    return normalizeText(out.join('\n'))
  }
  return ''
}

// Feishu's ordinary chat cleanup rewrites mention placeholders, NBSP and
// whitespace. For an explicit owner worklog command use the message's own
// character stream instead, never an interpreted/trimmed chat excerpt.
function extractWorklogMessage(message){
  const type=message?.message_type
  if(type!=='text'&&type!=='post')return null
  let content=message.content
  if(typeof content==='string'){try{content=JSON.parse(content)}catch{return null}}
  if(!content||typeof content!=='object')return null
  const prefix=s=>s.replace(/^(?:[ \t]*@_user_\d+[ \t]+)+/u,'')
  if(type==='text'){
    const text=typeof content.text==='string'?prefix(content.text):''
    return worklogArguments(text)?{text,verbatimSafe:true}:null
  }
  const block=content.content?content:(content.zh_cn??content.en_us??Object.values(content)[0])
  if(!Array.isArray(block?.content))return null
  const rows=[]
  let plain=true
  for(const line of block.content){
    if(!Array.isArray(line)){plain=false;continue}
    let text=''
    for(const item of line){
      if(item?.tag!=='text'||typeof item.text!=='string'||Array.isArray(item.style)&&item.style.length||
        item.style&&!Array.isArray(item.style)||item.href||item.url)plain=false
      if(typeof item?.text==='string')text+=item.text
    }
    rows.push(text)
  }
  const title=typeof block.title==='string'&&block.title!==''?[block.title]:[]
  const text=prefix([...title,...rows].join('\n'))
  return worklogArguments(text)?{text,verbatimSafe:plain}:null
}

const STATUS_LABEL = {
  working: '在跑',
  'needs-you': '等你拍板',
  queued: '排队中',
  idle: '空闲',
  cold: '已休眠',
  unknown: '待核实',
}

const FEISHU_HELP = [
  '本周记录：查看 / 本周记录：帮我加一条… · 只在本人私聊，确认差异后才写入。',
  '待办 / 待验收 · 查看清单；待办 内容 / 待验收 内容 · 新增',
  '排班 · 时间线 · 排班 YYYY-MM-DD HH:mm 指令（宿主当地时间）',
  '可用指令（只响应绑定的飞书用户）：',
  '· 私聊直接发消息：进入总管家原会话；正忙则排队。/tasks 查看派发记录。',
  '· /helper <工作区绝对路径> — 申请新建管家助手；确认后才创建。插队 <内容> — 发送给总管家当前回合。',
  '· 面板 / 刷新 — 推送完整面板（提纲、汇总、常用会话、待你拍板）',
  '· 列表 — 常用会话清单；/tag 会话ID或唯一完整别名 | 标签名 — 设置普通标签，保留助手身份。',
  '· 看 <序号、名称、完整 ID、关键词或描述> — 查看最近五条 AI 正文；多条匹配时可点选，不自动打开。',
  '· 汇总 — 最近一次汇总；「生成汇总」重新生成；「强制汇总」检查实时进度和卡点',
  '· 提纲 — 总管家提纲',
  '· 把总览图发我 — 只发四项会话数字的统计图给当前已绑定私聊；不包含会话名或正文。',
  '· 总览图 — 原有面板总览图命令',
  '· 问 <会话> <内容> — 给该会话发消息',
  '· 待答 — 查看队列中的提问，可填写自定义回答；自检提问 — 测试回路',
  '· 答 <会话> <callId> <答案> — 回答问题（多个问题用 | 分隔）',
  '· 按 <会话> <callId> [动作名] — 执行行动卡（动作名省略时用卡片自带动作）',
  '· /models 查看总管家模型；/models provider/model 切换；/models ping 独立探活（仅绑定私聊）。',
  '· /report 把最近完成的验收报告发给我：由模型理解描述并选择文件，不用写路径；/reports 同样可用。',
  '· /report reports/result.md | 任务：预授权此任务返回该报告。其他正式交付物可在本机面板确认。',
  '· 模型 <会话> <关键词> 搜索模型，选择等待或打断。也可发送 模型 <会话> [打断] provider/model',
  '· 添加 <sessionId> / 移除 <会话> — 加入或移出常用名单',
  '',
  '<会话> 可以写列表里的序号、名称或会话 id。',
].join('\n')

/** 解析文本指令（纯函数）。 */
export function parseCommand(rawText) {
  const worklog=worklogArguments(rawText)
  if(worklog)return {cmd:'worklog',args:[worklog]}
  const text = normalizeText(rawText)
  if (text === '') return { cmd: 'none', args: [] }
  const firstMatch = text.match(/^(\S+)(?:\s+([\s\S]*))?$/)
  const head = firstMatch ? firstMatch[1] : text
  const restText = firstMatch && firstMatch[2] ? firstMatch[2].trim() : ''
  if (['待办','待验收','备忘录'].includes(head)) return {cmd:'memo',args:[head==='待验收'?'review':'todo',restText]}
  if (head === '思维导图' || head === '总揽图') return {cmd:'overview',args:[]}
  if (head === '排班' || head === '时间线') return { cmd: 'agenda', args: [restText, head] }
  const splitRest = (count) => {
    const tokens = restText.split(/\s+/).filter((item) => item !== '')
    if (count === Infinity) return tokens
    const headTokens = tokens.slice(0, count)
    const tail = tokens.length > count ? tokens.slice(count).join(' ') : ''
    return [...headTokens, ...(tail === '' ? [] : [tail])]
  }
  const lower = head.toLowerCase()
  if(lower==='/models')return {cmd:'supervisor.models',args:[restText]}
  if (['帮助', 'help', '?', '？', '菜单'].includes(lower)) return { cmd: 'help', args: [] }
  if (['面板', '刷新', 'panel', 'refresh'].includes(lower)) return { cmd: 'panel', args: [] }
  if (['列表', 'list'].includes(lower)) return { cmd: 'list', args: [] }
  if (['汇总', 'summary'].includes(lower)) return { cmd: 'summary', args: [] }
  if (head==='自检提问') return {cmd:'testQuestion',args:[]}
  if (head==='待答') return {cmd:'inbox',args:[]}
  if (head==='强制汇总') return {cmd:'summary.generate',args:[],force:true}
  if (['生成汇总', '重新汇总', 'summary.generate'].includes(lower)) return { cmd: 'summary.generate', args: [] }
  if (['提纲', 'outline'].includes(lower)) return { cmd: 'outline', args: [] }
  if (['总览图', 'overview'].includes(lower)) return { cmd: 'overview', args: [] }
  if (['看', '查看', 'view'].includes(lower)) {
    const full = /\s+(详细|full|详细模式)$/i.test(restText)
    return {cmd:'view',args:[restText.replace(/\s+(详细|full|详细模式)$/i,'')],full}
  }
  if (['详细', 'full'].includes(lower)) return { cmd: 'view', args: [restText], full: true }
  if (['问', 'ask'].includes(lower)) return { cmd: 'ask', args: splitRest(1) }
  if (['插队', 'steer'].includes(lower)) return { cmd: 'steer', args: [restText] }
  if (['答', 'answer'].includes(lower)) {
    const args = splitRest(2)
    return { cmd: 'answer', args }
  }
  if (['按', 'decide'].includes(lower)) return { cmd: 'decide', args: splitRest(2) }
  if (['模型', 'model'].includes(lower)) return { cmd: 'model', args: splitRest(2) }
  if (['添加', 'add'].includes(lower)) return { cmd: 'watch.add', args: splitRest(1) }
  if (['移除', 'remove', '删除', 'unwatch'].includes(lower)) return { cmd: 'watch.remove', args: splitRest(1) }
  if (['绑定', 'bind'].includes(lower)) return { cmd: 'bind', args: splitRest(1) }
  // 不是指令词开头的内容按自然语言处理：由总管家对话接手，不再回「不认识的指令」。
  return { cmd: 'chat', args: [text] }
}

/** 用序号 / 会话 id / 名称解析常用会话。 */
export function resolveSessionArg(rows, arg) {
  const top = Array.isArray(rows) ? rows.filter((row) => row && typeof row.sessionId === 'string') : []
  // 序号只对顶层常用会话（与列表卡片/面板序号一致）；子会话按 id / 名称查找
  const list = top
  const raw = String(arg ?? '').trim()
  if (raw === '') return null
  if (/^\d+$/.test(raw)) {
    const index = Number(raw) - 1
    return index >= 0 && index < list.length ? list[index] : null
  }
  const lower = raw.toLowerCase()
  const exact = list.find((row) => row.sessionId.toLowerCase() === lower)
  if (exact) return exact
  const byName = list.find((row) => [row.display, row.alias, row.title].some((name) => typeof name === 'string' && name.trim().toLowerCase() === lower))
  if (byName) return byName
  const partial = list.filter((row) => [row.display, row.alias, row.title, row.sessionId].some((name) => typeof name === 'string' && name.toLowerCase().includes(lower)))
  // 子会话兜底：按 id / 名称精确或唯一包含
  const children = []
  for (const row of top) for (const child of Array.isArray(row.children) ? row.children : []) if (child?.sessionId) children.push({ ...child, display: child.display || child.label || child.sessionId })
  const childExact = children.find((child) => child.sessionId.toLowerCase() === lower
    || [child.display, child.label, child.title].some((name) => typeof name === 'string' && name.trim().toLowerCase() === lower))
  if (childExact) return childExact
  if (partial.length === 1) return partial[0]
  if (partial.length > 1) return partial[0]
  const childPartial = children.filter((child) => [child.display, child.label, child.title, child.sessionId].some((name) => typeof name === 'string' && name.toLowerCase().includes(lower)))
  if (childPartial.length === 1) return childPartial[0]
  return null
}

/** 把（带子会话的）常用会话行展开成一维列表，便于在飞书里直接看/问子会话。 */
export function flattenRows(rows) {
  const out = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || typeof row.sessionId !== 'string') continue
    out.push(row)
    for (const child of Array.isArray(row.children) ? row.children : []) {
      if (child && typeof child === 'object' && typeof child.sessionId === 'string') out.push({ ...child, display: child.display || child.label || child.sessionId })
    }
  }
  return out
}

/** 按指令构建回答；找不到提问时返回 null（由调用方报错）。 */
export function buildAnswersFromText(attention, callId, answerText) {
  const list = Array.isArray(attention) ? attention : []
  const hit = list.find((item) => item && item.kind === 'question' && item.callId === callId)
  if (!hit) return null
  const questions = Array.isArray(hit.questions) ? hit.questions.filter((q) => q && typeof q.id === 'string') : []
  if (questions.length === 0) return null
  const raw = String(answerText ?? '').trim()
  if (raw === '') return null
  const pieces = questions.length > 1 ? raw.split('|').map((item) => item.trim()) : [raw]
  const answers = questions.map((question, index) => {
    const pieceRaw = pieces.length === questions.length ? pieces[index] : (questions.length === 1 ? raw : (pieces[index] ?? ''))
    const piece = String(pieceRaw ?? '').trim()
    const options = Array.isArray(question.options) ? question.options.map((o) => String(o?.label ?? '')) : []
    if (piece === '') return { id: question.id, selected: [], custom: '' }
    // 纯数字：按选项序号选
    if (/^\d+(?:,\d+)*$/.test(piece) && options.length > 0) {
      const picked = piece.split(',').map((part) => Number(part) - 1).filter((n) => n >= 0 && n < options.length)
      if (picked.length > 0 && !question.multiSelect && picked.length === 1) {
        return { id: question.id, selected: [options[picked[0]]] }
      }
      if (picked.length > 0) return { id: question.id, selected: picked.map((n) => options[n]) }
    }
    // 精确命中选项标签：算作选中
    if (options.includes(piece)) return { id: question.id, selected: [piece] }
    return { id: question.id, selected: [], custom: piece }
  })
  return answers
}

function formatTime(value) {
  if (!value) return ''
  const date = typeof value === 'number' ? new Date(value) : new Date(String(value))
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// ───────────── 0.4.5 回复排版：GFM 表格转可读分条、本地文件链接转普通文本 ─────────────

function splitTableRow(line) {
  const raw = String(line ?? '').trim()
  if (!raw.includes('|')) return null
  let value = raw
  if (value.startsWith('|')) value = value.slice(1)
  if (value.endsWith('|') && !value.endsWith('\\|')) value = value.slice(0, -1)
  const cells = []
  let current = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\' && value[i + 1] === '|') {
      current += '|'
      i++
      continue
    }
    if (ch === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells
}

function isTableDelimiterRow(cells) {
  if (!Array.isArray(cells) || cells.length === 0) return false
  return cells.every((cell) => /^:?-{1,}:?$/.test(String(cell).trim()))
}

function renderTableBlock(headers, rows) {
  if (rows.length === 0) return headers.filter((cell) => cell !== '').join(' / ')
  if (headers.length <= 1) {
    return rows
      .map((cells, index) => `· ${String(cells[0] ?? '').trim() || `第 ${index + 1} 项`}`)
      .join('\n')
  }
  const blocks = []
  rows.forEach((cells, index) => {
    const at = (col) => String(cells[col] ?? '').trim()
    const first = at(0)
    const title = first !== '' ? first : `${headers[0] || '项目'} ${index + 1}`
    const lines = ['**' + title + '**']
    const width = Math.max(headers.length, cells.length)
    for (let col = 1; col < width; col++) {
      const label = String(headers[col] ?? '').trim()
      const value = at(col)
      if (value === '') continue
      lines.push(label !== '' ? `· ${label}：${value}` : `· ${value}`)
    }
    blocks.push(lines.join('\n'))
  })
  return blocks.join('\n\n')
}

/** 把回复里的 GFM 管道表格改成按行分条的文本（飞书卡片/纯文本都不渲染管道表格）。 */
export function convertMarkdownTables(input) {
  const lines = String(input ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    const head = splitTableRow(lines[i])
    const delim = i + 1 < lines.length ? splitTableRow(lines[i + 1]) : null
    if (head && delim && isTableDelimiterRow(delim) && head.length === delim.length) {
      const rows = []
      let j = i + 2
      while (j < lines.length) {
        const rawLine = lines[j]
        if (String(rawLine).trim() === '') break
        const cells = splitTableRow(rawLine)
        if (!cells) break
        // 行内列数与表头不一致时也接收：后续按表头补空，避免整个表被当成正文
        rows.push(cells)
        j++
      }
      out.push(renderTableBlock(head, rows))
      i = j
      // 吃掉紧跟表后的一个空行，避免多出空白
      if (i < lines.length && String(lines[i]).trim() === '') i++
      continue
    }
    out.push(lines[i])
    i++
  }
  return out.join('\n')
}

/** 把指向本机文件（D:\... / file://...）的 Markdown 链接改成「文字（路径）」，其余链接保持不变。 */
export function sanitizeLocalLinks(input) {
  return String(input ?? '').replace(/\[([^\]\n]+)\]\(\s*<?([^)\n]+?)>?\s*\)/g, (whole, label, target) => {
    const raw = String(target ?? '').trim()
    if (raw === '' || raw.startsWith('#')) return whole
    const isFileUrl = /^file:\/\//i.test(raw)
    const isWindowsPath = /^[A-Za-z]:[\\/]/.test(raw)
    const isUncPath = raw.startsWith('\\\\')
    if (!isFileUrl && !isWindowsPath && !isUncPath) return whole
    const pathText = isFileUrl ? raw.replace(/^file:\/\/\/?/i, '') : raw
    const shown = decodeURIComponent(pathText)
    const text = String(label).trim()
    if (text === '' || text === shown) return shown
    return `${text}（${shown}）`
  })
}

/** 自然语言回复回传飞书前的排版：本地链接可读化 + 管道表格分条化。 */
export function formatReplyText(input) {
  const normalized = String(input ?? '').replace(/\r\n?/g, '\n')
  return convertMarkdownTables(sanitizeLocalLinks(normalized)).trim()
}

/** 判断一段文本是否含飞书卡片 markdown 能渲染的富文本（用于决定回复走卡片还是纯文本）。 */
export function looksLikeMarkdown(input) {
  const text = String(input ?? '')
  if (text === '') return false
  if (
    /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s)/.test(text) ||
    /\*\*[^*\n]+\*\*/.test(text) ||
    /`[^`\n]+`/.test(text) ||
    /\[[^\]\n]+\]\(https?:\/\//.test(text)
  ) return true
  // 管道表格也算富文本（转换后会变成分条结构，用卡片排版更整齐）
  const lines = text.split('\n')
  for (let i = 0; i + 1 < lines.length; i++) {
    const head = splitTableRow(lines[i])
    const delim = splitTableRow(lines[i + 1])
    if (head && delim && isTableDelimiterRow(delim) && head.length === delim.length) return true
  }
  return false
}

// Task metadata is trusted, assistant text is not. Keep it in native plain_text
// nodes: structured sections rather than a single Markdown string that could
// reinterpret a mention, link or card component in a helper's report.
const receiptLiteral=s=>convertMarkdownTables(cleanVisibleText(s)).replace(/\r\n?/g,'\n')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm,'').replace(/^\x60{3,}[^\n]*$/gm,'')
    .replace(/\*\*([^*\n]+)\*\*/g,'$1').replace(/\x60([^\x60\n]+)\x60/g,'$1').trim()
function taskHistoryCards(items){
  const trim=(v,limit)=>{const chars=Array.from(receiptLiteral(String(v||'')));return chars.length>limit?chars.slice(0,limit-1).join('')+'…':chars.join('')}
  const div=content=>({tag:'div',text:{tag:'plain_text',content}})
  const pages=[],count=items.length
  for(let start=0;start<Math.max(count,1);start+=3){
    const elements=[]
    for(const [i,row] of items.slice(start,start+3).entries()){
      if(i)elements.push({tag:'hr'})
      elements.push(div((start+i+1)+'. '+trim(row.goal||'任务',70)+'\n状态：'+trim(row.statusText,55)+' · '+trim(row.id,40)+(row.label?'\n助手：'+trim(row.label,55):'')))
      if(row.reason)elements.push(div('说明：'+trim(row.reason,140)))
      if(row.result)elements.push(div('助手回报：\n'+trim(row.result,180)))
      if(row.notice)elements.push(div('通知：'+trim(row.notice,65)))
    }
    if(!elements.length)elements.push(div('暂无派发记录。'))
    pages.push({config:{wide_screen_mode:true},header:{template:'blue',title:{tag:'plain_text',content:'派发记录 · '+(count?'第 '+(start+1)+'–'+Math.min(count,start+3)+' 项／共 '+count+' 项':'暂无记录')}},elements})
  }
  return pages
}
function taskReceiptPayload(receipt) {
  const title='系统任务回执 · '+receipt.statusText
  const meta=(receipt.goal?receiptLiteral(receipt.goal)+'\n':'')+'任务：'+receipt.id+(receipt.label?'\n助手：'+receipt.label:'')
  const sections=[meta,...(receipt.reason?['说明：'+receipt.reason]:[]),...(receipt.result?['助手回报：\n'+receiptLiteral(receipt.result)]:[])]
  const plain=content=>({tag:'plain_text',content})
  return {card:{config:{wide_screen_mode:true},header:{title:plain(title),template:receipt.status==='returned'?'green':'blue'},
    elements:sections.flatMap((s,i)=>[...(i?[{tag:'hr'}]:[]),{tag:'div',text:plain(s)}])},
    fallback:[title,...sections].join('\n\n')}
}

function pendingText(row) {
  const parts = []
  const q = typeof row?.pendingQuestions === 'number' ? row.pendingQuestions : 0
  const c = typeof row?.pendingCards === 'number' ? row.pendingCards : 0
  const queue = typeof row?.queueCount === 'number' ? row.queueCount : 0
  if (q > 0) parts.push(`提问 ${q}`)
  if (c > 0) parts.push(`行动卡 ${c}`)
  if (queue > 0) parts.push(`队列 ${queue}`)
  return parts.join(' · ')
}

function modelLabelOf(row) {
  if (!row || !row.model) return ''
  if (row.model.label) return String(row.model.label)
  return [row.model.provider, row.model.model].filter(Boolean).join('/')
}

function workRows(snap) {
  return (snap.rows || []).filter(row => row.sessionId !== snap.stewardId).sort(activityOrder)
}

function rowLine(row, index) {
  const name = row.alias || row.title || (row.display !== row.sessionId && row.display) || ('会话 ' + index)
  const status = STATUS_LABEL[row.status] ?? row.status ?? ''
  const extras = []
  if(row.background) extras.push(row.background)
  if(row.updatedAt) extras.push(formatTime(row.updatedAt))
  const model = modelLabelOf(row)
  if (model) extras.push(`模型 ${model}`)
  const pend = pendingText(row)
  if (pend) extras.push(pend)

  const lines = [`${index}. **${tagged(row.tag,name)}**${status ? ` · ${status}` : ''}${extras.length > 0 ? ` · ${extras.join(' · ')}` : ''}`]
  for (const child of Array.isArray(row.children) ? row.children : []) {
    const childName = child.display || child.label || child.sessionId
    const childParts = []
    childParts.push(STATUS_LABEL[child.status] ?? child.status ?? '')
    const childModel = modelLabelOf(child)
    if (childModel) childParts.push(childModel)
    const childPend = pendingText(child)
    if (childPend) childParts.push(childPend)
    lines.push(`   - 子会话：${childName}${childParts.filter(Boolean).length > 0 ? ` · ${childParts.filter(Boolean).join(' · ')}` : ''}`)
  }
  return lines.join('\n')
}

function outlineBlock(outline) {
  const text = String(outline ?? '').trim()
  if (text === '') return ''
  return `**项目提纲**\n${text}`
}

function questionBodyLines(hit, showOptions = true) {
  const lines = []
  if (hit?.text) lines.push(String(hit.text))
  for (const q of Array.isArray(hit?.questions) ? hit.questions : []) {
    const opts = Array.isArray(q.options) ? q.options.map((o, i) => `${i + 1}. ${o.label}${o.description ? `（${o.description}）` : ''}`) : []
    lines.push(`· ${q.question}`)
    if (showOptions && opts.length > 0) lines.push(opts.join('\n'))
    if (q.multiSelect) lines.push('（可多选：序号用逗号分隔，或直接回复文字）')
  }
  return lines
}

/** 待答提问段落（详情卡片与主动推送共用）。 */
export function renderQuestionParts({ hit, sessionId, sessionName, showOptions = true } = {}) {
  if (!hit || hit.kind !== 'question') return []
  const lines = [`**待你回答** · ${hit.callId}`]
  if (sessionId) {
    const label = sessionName && sessionName !== sessionId ? `${sessionName}（${sessionId}）` : String(sessionId)
    lines.push(`会话：${label}`)
  }
  if(hit.context) lines.push('**背景**\n'+hit.context)
  lines.push(...questionBodyLines(hit, showOptions))
  if (hit.state === 'open') lines.push('模型还在跑、提问尚未挂起：现在点选/回复会先记下，等挂起后自动提交。')
  lines.push(`回复：答 ${sessionId || '<会话>'} ${hit.callId} <答案>（多题用 | 分隔）`)
  return lines
}

// A native Feishu button is single-line. Use an entire bordered, clickable plain-text
// row for long choices; the documented v1 interactive_container works from client 7.4.
// https://open.feishu.cn/document/feishu-cards/card-components/containers/interactive-container.md
function needsOptionRow(b) {
  if (b?.value?.a !== 'ans') return false
  const s = String(b.value.v?.[0] ?? '')
  // Reserve room for the prefix, padding and two columns on a narrow screen.
  return /[\r\n]/.test(s) || Array.from(s).reduce((w, ch) => w + (ch.codePointAt(0) > 255 ? 2 : 1), 0) > 12
}

function optionRow(button) {
  const label = button.value.v[0]
  // Some clients do not break a long ASCII word/URL. Insert soft break opportunities
  // for presentation only; the opaque callback carries the original string verbatim.
  const wrap = text => text.replace(/[!-~]{25,}/g, token => token.match(/.{1,12}/g).join('\u200b'))
  const text = button.optionNumber + '. ' + wrap(label) + (button.optionDescription ? '\n' + wrap(button.optionDescription) : '')
  return { tag: 'interactive_container', width: 'fill', height: 'auto', has_border: true, border_color: 'grey',
    corner_radius: '6px', padding: '8px 12px 8px 12px', behaviors: [{ type: 'callback', value: button.value }],
    elements: [{ tag: 'div', text: { tag: 'plain_text', content: text } }] }
}

function answerChoice(sessionId, hit, q, option, index) {
  const label = String(option.label)
  return { label: '答 ' + label, style: 'primary', optionNumber: index, optionDescription: String(option.description || ''),
    value: { a: 'ans', s: sessionId, c: hit.callId, q: q.id, v: [label] } }
}

/** 主动推送提问时的按钮：只要该提问的选项按钮；没有选项时只留查看/刷新。 */
export function buildQuestionButtons(sessionId, hit) {
  const buttons = []
  if(hit?.questions?.length!==1 || hit.questions[0]?.multiSelect) return [{label:'填写回答',style:'primary',value:{a:'custom',s:sessionId,c:hit.callId}}]
  for (const q of Array.isArray(hit?.questions) ? hit.questions : []) {
    const options = Array.isArray(q.options) ? q.options : []
    const hasLong = options.some(o => needsOptionRow({value:{a:"ans",v:[o?.label]}}))
    for (let oi = 0; oi < options.length; oi++) {
      const option = options[oi]
      const label = String(option?.label ?? '')
      if (label.trim() === '') continue
      if (!hasLong && buttons.length >= 16) break
      buttons.push(answerChoice(sessionId, hit, q, option, oi + 1))
    }
    if (buttons.length >= 16) break
  }
  buttons.push({label:'自定义回答',value:{a:'custom',s:sessionId,c:hit.callId}})
  buttons.push({ label: '看本会话', value: { a: 'view', s: sessionId } })
  buttons.push({ label: '刷新面板', value: { a: 'panel' } })
  return buttons
}

/** 待答提问主动推送卡片。 */
export function buildQuestionCards({ sessionId, sessionName, hit }) {
  const buttons = buildQuestionButtons(sessionId, hit)
  const parts = [renderQuestionParts({ hit, sessionId, sessionName, showOptions: !buttons.some(needsOptionRow) }).join('\n')]
  return buildCards({
    title: `提问：${sessionName || sessionId}`.slice(0, 60),
    template: 'orange',
    parts,
    buttons,
  }).map(card => ({ ...card, _kind: 'question' }))
}

/** 会话详情卡片：渲染成 markdown 段落 + 按钮。 */
export function renderDetailParts(detail, {name}={}) {
  const replies=[]
  let prompts=[]
  for(const turn of detail?.transcript || []) {
    for(const block of turn.blocks||[]) {
      if(!['user','assistant'].includes(block.kind)) continue
      const text=cleanVisibleText(block.text)
      if(!text || /^(?:\[自动通知\]|(?:<<<)?NO_REPLY(?:>>>|$))/.test(text)) continue
      if(block.kind==='user') {prompts.push(text);continue}
      replies.push({user:prompts.join('\n'),text,at:block.at})
      prompts=[]
    }
  }
  const recent=replies.slice(-5)
  const parts=['**'+(name||'会话')+'** · 最近 '+recent.length+' 条回复']
  recent.reverse().forEach((r,i)=>{
    const label=i===0?'最新回复':'回复 '+(recent.length-i)
    parts.push('**'+label+'** '+(r.at?formatTime(r.at):'')+'\n'+
      (r.user?'用户：'+formatReplyText(r.user)+'\n\n':'')+'助手：'+formatReplyText(r.text))
  })
  return parts
}

/** 详情卡片按钮：待答选项 + 行动卡执行 + 刷新/看分组。 */
export function buildDetailButtons({ sessionId, attention }) {
  const buttons = []
  const answer = [
    { label: '看列表', value: { a: 'list' } },
    { label: '刷新面板', value: { a: 'panel' } },
    { label: '刷新本会话', value: { a: 'view', s: sessionId } },
  ]
  for (const hit of Array.isArray(attention) ? attention : []) {
    if (hit?.kind === 'question' && buttons.length < 18) {
      if(hit.token) {buttons.push(...buildQuestionButtons(sessionId,hit).filter(b=>['custom','ans'].includes(b.value.a)));continue}
      for (const q of Array.isArray(hit.questions) ? hit.questions : []) {
        const options = Array.isArray(q.options) ? q.options : []
        for (let oi = 0; oi < options.length; oi++) {
          const option = options[oi]
          const label = String(option?.label ?? '')
          if (label.trim() === '') continue
          buttons.push(answerChoice(sessionId, hit, q, option, oi + 1))
          if (buttons.length >= 18) break
        }
        if (buttons.length >= 18) break
      }
    } else if (hit?.kind === 'action-card' && buttons.length < 18) {
      buttons.push({
        label: `按 ${hit.action || '执行'}`,
        style: 'danger',
        value: { a: 'decide', s: sessionId, c: hit.callId, v: String(hit.action || '') },
      })
    }
  }
  return [...buttons.slice(0, 18), ...answer]
}

/** 面板卡片按钮 */
export function buildPanelButtons(sessionIds, stewardId, pendingCount = 0) {
  // 高优先级：待答、直接看总管家、看常用会话和报告。派单可直接发自然语言，保留在更多操作。
  const buttons = [
    { label: pendingCount ? '回答提问 · ' + pendingCount : '待答', style: pendingCount ? 'primary' : 'default', value: { a: 'inbox' } },
    { label: '刷新', value: { a: 'panel' } },
    { label: '常用列表', style: 'primary', value: { a: 'list' } },
    { label: '汇总', value: { a: 'summary' } },
    { label: '强制汇总', value: { a: 'force' } },
    { label: '总览图', value: { a: 'overview' } },
    { label: '待办', value: { a: 'memo', kind: 'todo' } },
    { label: '待验收', value: { a: 'memo', kind: 'review' } },
    { label: '排班表', value: { a: 'agenda' } },
    { label: '时间线', value: { a: 'history' } },
    { label: '提纲', value: { a: 'outline' } },
    { label: '派单', value: { a: 'compose', kind: 'chat' } },
  ]
  if (stewardId) buttons.splice(2, 0, { label: '看总管家', style: 'primary', value: { a: 'view', s: stewardId } })
  for (const row of (Array.isArray(sessionIds) ? sessionIds : []).slice(0, 6)) {
    const id = row.sessionId || row
    if (id === stewardId) continue
    const name = [row.alias, row.title, row.display].find(v => v && v !== id) || '会话 ' + (sessionIds.indexOf(row) + 1)
    buttons.push({ label: '看 ' + name, value: { a: 'view', s: String(id) } })
  }
  return buttons.map(button => ({ ...button, value: { ...button.value, ui: 'panel' } }))
}

// 仅记录操作类别，不记录会话ID、消息、表单、用户身份等内容。
function panelActionCategory(value) {
  if (value?.ui !== 'panel') return null
  if (value.a === 'memo') return ['todo', 'review'].includes(value.kind) ? 'memo-' + value.kind : null
  if (value.a === 'compose') return value.kind === 'chat' ? 'dispatch' : null
  return ['inbox', 'view', 'list', 'summary', 'force', 'panel', 'overview', 'agenda', 'history', 'outline'].includes(value.a) ? value.a : null
}

export function createFeishuGateway(deps) {
  if (typeof deps?.ledger?.snapshot !== 'function') throw new Error('createFeishuGateway: 需要 ledger')
  const { getCtx, ledger, logger } = deps
  const readReplyState=createReadLanes({limit:2,retryMs:500})
  const handleOp = typeof deps.handle === 'function' ? deps.handle : null
  const secrets = createSecretStore(getCtx, logger)
  const loadSdk = typeof deps.loadSdk === 'function' ? deps.loadSdk : () => loadLarkSdk(logger)
  // 扫码注册走 HTTP 表单（不走 SDK），测试可注入假 fetch 与关闭自动轮询
  const fetchImpl = typeof deps.fetch === 'function' ? deps.fetch : (...args) => fetch(...args)
  const qrAutoPoll = deps.qrAutoPoll !== false
  // 自动重连退避：启动阶段 credentials 服务 / 网络可能晚于插件就绪，失败后按指数退避重试。
  const retryBaseMs = Number.isFinite(deps.autoRetryBaseMs) && deps.autoRetryBaseMs > 0 ? deps.autoRetryBaseMs : 2000
  const retryMaxMs = Number.isFinite(deps.autoRetryMaxMs) && deps.autoRetryMaxMs >= retryBaseMs ? deps.autoRetryMaxMs : 60 * 1000
  const maxRetryAttempts = Number.isFinite(deps.autoRetryMaxAttempts) && deps.autoRetryMaxAttempts > 0 ? deps.autoRetryMaxAttempts : 20
  const handshakeTimeoutMs = Number.isFinite(deps.handshakeTimeoutMs) && deps.handshakeTimeoutMs > 0 ? deps.handshakeTimeoutMs : 30 * 1000

  let runtime = null // { ws, client, bot, generation, appId, ready, connecting }
  let generation = 0
  let bindCode = null
  let lastError = null
  let hasSecret = false
  let retryTimer = null
  let retryAttempts = 0
  let disposed = false
  let serial = Promise.resolve()
  let qr = null // 设备注册扫码会话（同时只保留一个）
  let qrTimer = null
  let qrGeneration = 0
  // 飞书自然语言转给总管家后，按 requestId 认领对应轮的助手回复，再发回飞书聊天
  const reportIds = new Set()
  let report = null
  async function sendReport(entry) {
    const cfg = settingsOf()
    if (!cfg.enabled || !entry.owner || entry.owner !== cfg.boundOpenId || disposed) return
    const text = formatReplyText(cleanVisibleText(entry.text))
    if (!text) return
    const client = await withClient()
    if (!client || disposed || settingsOf().boundOpenId !== entry.owner) return
    const assistant=entry.subject.includes('管家助手')
    const cards = buildCards({ title:assistant?'管家助手 · 核验总结':'总管家 · 完成总结', template:assistant?'purple':'green',
      parts:[entry.subject, ...text.split(/\n\n+/)] })
    await sendCards(client, entry.owner, cards, {receiveIdType:'open_id'})
    await ledger.audit({action:'feishu-report',target:entry.sessionId,after:{requestId:entry.id}})
  }

  const ingressAcks = new Map() // only textual queue acknowledgements already in flight
  const replyRelays = new Map() // requestId -> { chatId, at, active, assistant }
  let relayStewardId = null // 最近一次转发时快照里的总管家会话 id
  const RELAY_TTL_MS = 10 * 60 * 1000
  // 0.4.4：挂起提问主动推送与「先记下、挂起后自动提交」的暂存答案。
  const pushedQuestions = new Map() // `${sessionId}:${callId}` -> 推送时间
  const pendingAnswers = new Map() // `${sessionId}:${callId}` -> { sessionId, callId, answers, chatId, at }
  const questionCalls = new Map() // `${sessionId}:${callId}` -> 发现时间（ask_user_question 的 tool/call）
  const questionTimers = new Map() // sessionId -> timer
  let questionSyncing = null
  let questionResync = false

  const enqueue = (fn) => {
    const run = serial.then(fn, fn)
    serial = run.then(() => {}, () => {})
    return run
  }

  // 只有临时性故障值得自动重试：凭据暂时读不到、机器人信息接口网络失败、长连接启动失败。
  // 配置缺失/格式错误、SDK 缺失、被新连接覆盖等确定性失败不重试，避免无意义循环。
  const RETRYABLE_CODES = new Set([
    'steward/feishu-auto-failed',
    'steward/feishu-no-secret',
    'steward/feishu-bot-info-failed',
    'steward/feishu-ws-failed',
  ])

  function clearRetryTimer() {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  function clearHandshakeTimer(rt) {
    if (rt?.handshakeTimer) {
      clearTimeout(rt.handshakeTimer)
      rt.handshakeTimer = null
    }
  }

  /**
   * 自动连接失败后的退避重试。只在 appId 已配置且上次处于启用状态时重试，
   * 避免用户主动断开（enabled=false）或清空配置后又被自动拉起来。
   */
  function scheduleRetry() {
    if (disposed) return
    if (retryTimer) return
    const cfg = settingsOf()
    if (cfg.appId === '' || cfg.enabled !== true) return
    clearRetryTimer()
    if (retryAttempts >= maxRetryAttempts) {
      lastError = `${lastError ? lastError + '；' : ''}自动重连已连续失败 ${retryAttempts} 次，已停止自动重试，请在飞书设置里点「重新连接」`
      return
    }
    retryAttempts += 1
    const delay = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(retryAttempts - 1, 10))
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (disposed) return
      void enqueue(() => autoConnectAttempt()).catch(() => {})
    }, delay)
    retryTimer.unref?.()
  }

  async function autoConnectAttempt() {
    if (disposed) return
    const cfg = settingsOf()
    if (cfg.appId === '' || cfg.enabled !== true) {
      try { hasSecret = (await secrets.load()) !== '' } catch { hasSecret = false }
      return
    }
    let secret = ''
    try { secret = await secrets.load() } catch { secret = '' }
    hasSecret = secret !== ''
    if (!hasSecret) {
      lastError = '自动连接失败：暂时读不到飞书凭据（可能尚未就绪），稍后自动重试'
      scheduleRetry()
      return
    }
    let result
    try {
      result = await connectInternal({ autoStart: true })
    } catch (err) {
      result = { ok: false, code: 'steward/feishu-auto-failed', message: `自动连接失败：${cleanError(err)}` }
    }
    if (result?.ok === true) return
    if (result?.message) lastError = result.message
    else if (!lastError) lastError = '自动连接失败，稍后自动重试'
    if (RETRYABLE_CODES.has(result?.code)) scheduleRetry()
  }

  function settingsOf() {
    const state = ledger.snapshot()
    const raw = state?.settings?.feishu && typeof state.settings.feishu === 'object' ? state.settings.feishu : {}
    return { ...DEFAULT_FEISHU_SETTINGS, ...raw }
  }

  async function writeSettings(patch) {
    await ledger.mutate((state) => {
      if (!state.settings || typeof state.settings !== 'object') state.settings = {}
      state.settings.feishu = { ...DEFAULT_FEISHU_SETTINGS, ...(state.settings.feishu && typeof state.settings.feishu === 'object' ? state.settings.feishu : {}), ...patch }
    })
  }

  function activeBindCode() {
    if (!bindCode) return null
    if (bindCode.expiresAt <= Date.now()) {
      bindCode = null
      return null
    }
    return { code: bindCode.code, expiresAt: new Date(bindCode.expiresAt).toISOString() }
  }

  function clearQrTimer() {
    if (qrTimer) {
      clearTimeout(qrTimer)
      qrTimer = null
    }
  }

  function expireQrIfDue() {
    if (qr && qr.status === 'waiting' && qr.expiresAt && Date.now() >= qr.expiresAt) {
      qr = { ...qr, status: 'expired', error: '二维码已过期，请重新生成', deviceCode: undefined, qrUrl: '', svg: '' }
      return true
    }
    return false
  }

  /** 对外可见的扫码会话状态（不含 device_code / client_secret）。 */
  function qrStatus() {
    if (!qr) return null
    expireQrIfDue()
    return {
      status: qr.status,
      domain: qr.domain,
      qrUrl: qr.qrUrl || '',
      svg: qr.svg || '',
      expiresAt: qr.expiresAt ? new Date(qr.expiresAt).toISOString() : null,
      error: qr.error || null,
      startedAt: qr.startedAt ? new Date(qr.startedAt).toISOString() : null,
    }
  }

  async function registrationCall(baseUrl, action, params = {}, signal) {
    const form = new URLSearchParams({ action, ...params })
    const response = await fetchImpl(`${baseUrl}/oauth/v1/app/registration`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(15_000),
    })
    if (!response || !response.ok) throw new Error(`飞书扫码服务 HTTP ${response ? response.status : '?'}`)
    let body
    try {
      body = await response.json()
    } catch {
      throw new Error('飞书扫码服务返回了非 JSON')
    }
    return asRecord(body)
  }

  function scheduleQrPoll(gen, delayMs) {
    if (!qrAutoPoll) return
    clearQrTimer()
    const delay = typeof delayMs === 'number' && delayMs > 0 ? delayMs : (qr?.pollIntervalMs ?? 5000)
    qrTimer = setTimeout(() => {
      qrTimer = null
      if (gen !== qrGeneration) return
      void pollQrOnce(gen).catch(() => {}).then(() => {
        if (gen !== qrGeneration) return
        if (qr && qr.status === 'waiting') scheduleQrPoll(gen, qr.pollIntervalMs)
      })
    }, Math.max(10, delay))
    if (typeof qrTimer?.unref === 'function') qrTimer.unref()
  }

  /** 开始扫码创建设备注册：init → begin → 本地渲染二维码；同一时间只保留一个会话。 */
  async function startQr(input = {}) {
    if (disposed) return { ok: false, code: 'steward/feishu-disposed', message: '插件已卸载' }
    cancelQrInternal()
    qrGeneration += 1
    const gen = qrGeneration
    const cfg = settingsOf()
    const domainRaw = input.domain === undefined ? cfg.domain : input.domain
    const domain = String(domainRaw || '').toLowerCase() === 'lark' ? 'lark' : 'feishu'
    const baseUrl = accountsBase(domain)
    qr = { status: 'starting', domain, baseUrl, deviceCode: null, qrUrl: '', svg: '', expiresAt: null, pollIntervalMs: 5000, error: null, startedAt: Date.now() }
    try {
      await registrationCall(baseUrl, 'init')
      const body = await registrationCall(baseUrl, 'begin', {
        archetype: 'PersonalAgent',
        auth_method: 'client_secret',
        request_user_info: 'open_id',
      })
      if (gen !== qrGeneration || disposed) return { ok: false, code: 'steward/feishu-qr-cancelled', message: '扫码已取消' }
      const begun = parseFeishuQrBegin(body)
      let svg = ''
      try { svg = (await qrSvg(begun.qrUrl, { width: 220, margin: 1 }, logger)) || '' } catch { svg = '' }
      if (gen !== qrGeneration || disposed) return { ok: false, code: 'steward/feishu-qr-cancelled', message: '扫码已取消' }
      qr = {
        status: 'waiting',
        domain,
        baseUrl,
        deviceCode: begun.deviceCode,
        qrUrl: begun.qrUrl,
        svg,
        expiresAt: begun.expiresAt,
        pollIntervalMs: begun.pollIntervalMs,
        error: null,
        startedAt: Date.now(),
      }
      scheduleQrPoll(gen, begun.pollIntervalMs)
      return { ok: true, qr: qrStatus() }
    } catch (err) {
      if (gen === qrGeneration) {
        qr = { status: 'failed', domain, baseUrl, deviceCode: null, qrUrl: '', svg: '', expiresAt: null, pollIntervalMs: 5000, error: cleanError(err), startedAt: Date.now() }
      }
      return { ok: false, code: 'steward/feishu-qr-failed', message: `无法开始飞书扫码：${cleanError(err)}` }
    }
  }

  function cancelQrInternal() {
    qrGeneration += 1
    clearQrTimer()
    if (qr && (qr.status === 'waiting' || qr.status === 'starting')) {
      qr = { ...qr, status: 'cancelled', deviceCode: undefined, qrUrl: '', svg: '', error: null }
    }
  }

  function cancelQr() {
    cancelQrInternal()
    return { ok: true, qr: qrStatus() }
  }

  /** 轮询一次设备注册状态（自动轮询与测试共用）。 */
  async function pollQrOnce(expectedGen) {
    if (!qr || qr.status !== 'waiting') return { status: qr?.status ?? 'idle', qr: qrStatus() }
    if (expectedGen !== undefined && expectedGen !== qrGeneration) return { status: 'stale', qr: qrStatus() }
    if (expireQrIfDue()) return { status: 'expired', qr: qrStatus() }
    const gen = qrGeneration
    const current = qr
    let body
    try {
      body = await registrationCall(current.baseUrl, 'poll', { device_code: current.deviceCode })
    } catch (err) {
      if (gen === qrGeneration && qr) qr = { ...qr, error: cleanError(err) }
      return { status: 'waiting', qr: qrStatus() }
    }
    if (gen !== qrGeneration || qr !== current) return { status: 'stale', qr: qrStatus() }
    const polled = parseFeishuQrPoll(body, current.baseUrl)
    if (polled.status === 'waiting') {
      qr = { ...qr, baseUrl: polled.baseUrl, pollIntervalMs: polled.pollIntervalMs || qr.pollIntervalMs, error: null }
      return { status: 'waiting', qr: qrStatus() }
    }
    if (polled.status !== 'success') {
      qr = { ...qr, status: polled.status === 'expired' ? 'expired' : 'failed', baseUrl: polled.baseUrl, error: polled.error || '扫码失败', deviceCode: undefined, qrUrl: '', svg: '' }
      return { status: qr.status, qr: qrStatus() }
    }
    // 成功：立即进入保存/连接，凭据不经过面板
    qr = { ...qr, status: 'saving', saving: true, baseUrl: polled.baseUrl }
    const credentials = polled.credentials || {}
    const domain = polled.baseUrl === QR_ACCOUNTS_LARK ? 'lark' : 'feishu'
    const ownerOpenId = String(credentials.ownerOpenId || '')
    const previousAppId = settingsOf().appId
    const result = await configure({ appId: credentials.appId, appSecret: credentials.appSecret, domain })
    if (!result.ok) {
      qr = { status: 'failed', domain, baseUrl: polled.baseUrl, deviceCode: null, qrUrl: '', svg: '', expiresAt: null, pollIntervalMs: 5000, error: result.message || '保存飞书凭据失败', startedAt: Date.now() }
      return { status: 'failed', qr: qrStatus() }
    }
    // 绑定扫码者：应用换了（App ID 变化）或还没绑定时，扫码者就是新主人；同一应用已绑定他人则不覆盖
    const before = settingsOf()
    let bound = false
    const alreadySame = before.boundOpenId === ownerOpenId
    if (ownerOpenId) {
      const appChanged = previousAppId !== credentials.appId
      if (!before.boundOpenId || appChanged) {
        await writeSettings({
          boundOpenId: ownerOpenId,
          // 应用换了就重新记录私聊（旧 chat 属于旧应用）；同一个扫码者则保留
          boundChatId: alreadySame && !appChanged ? before.boundChatId : null,
          boundName: null,
          boundAt: new Date().toISOString(),
        })
        bindCode = null
        bound = true
      } else if (alreadySame) {
        bound = true
      }
    }
    const connected = result.restarted === true
    qr = { status: 'success', domain, baseUrl: polled.baseUrl, deviceCode: null, qrUrl: '', svg: '', expiresAt: null, pollIntervalMs: 5000, error: null, startedAt: qr?.startedAt ?? Date.now(), bound }
    if (ownerOpenId && connected) {
      // 主动给扫码者发一条私聊消息：不用等用户先开口，并顺手记下私聊 chat_id
      const client = await withClient()
      if (client) {
        const text = bound
          ? '总管家机器人已创建并连接成功，你已被绑定为唯一可操作的用户。回复「面板」即可开始。'
          : '总管家机器人已连接。这个机器人已经绑定了别的飞书用户，如需更换请先在面板解绑。'
        try {
          const res = await client.im.message.create({
            params: { receive_id_type: 'open_id' },
            data: { receive_id: ownerOpenId, msg_type: 'text', content: JSON.stringify({ text }) },
          })
          const chatId = typeof res?.data?.chat_id === 'string' ? res.data.chat_id : ''
          if (bound && chatId) {
            try { await writeSettings({ boundChatId: chatId }) } catch { /* 忽略 */ }
          }
        } catch { /* 发欢迎消息失败不影响已完成的绑定与连接 */ }
      }
    }
    await ledger.audit({ action: 'feishu-qr-create', target: 'feishu', after: { appId: credentials.appId, domain, bound, connected }, confirmation: 'once' })
    return { status: 'success', qr: qrStatus(), bound }
  }

  function liveConnection() {
    if (!runtime) return null
    let wsState = ''
    try { wsState = String(runtime.ws?.getConnectionStatus?.()?.state ?? '') } catch { wsState = '' }
    if (wsState === 'connected') return 'connected'
    if (wsState === 'connecting' || wsState === 'reconnecting') return 'connecting'
    if (wsState === 'failed') return 'error'
    if (wsState === 'idle') return runtime.connecting ? 'connecting' : 'stopped'
    // SDK 不提供连接状态（旧版或测试替身）时才用 runtime.ready 兜底。
    if (runtime.ready) return 'connected'
    if (runtime.connecting) return 'connecting'
    return 'stopped'
  }

  function status() {
    const cfg = settingsOf()
    let sdkAvailable = true
    try { sdkAvailable = Boolean(loadSdk()) } catch { sdkAvailable = false }
    const live = liveConnection()
    let state = 'unconfigured'
    if (cfg.appId !== '') {
      if (live) state = live
      else if (lastError) state = 'error'
      else state = 'stopped'
    }
    return {
      state,
      appId: cfg.appId,
      domain: cfg.domain,
      enabled: cfg.enabled === true,
      sdkAvailable,
      hasSecret: hasSecret === true,
      bot: runtime?.bot ? { openId: runtime.bot.openId, name: runtime.bot.name || '', avatarUrl: cfg.avatarUrl || '' } : null,
      bound: cfg.boundOpenId
        ? { openId: cfg.boundOpenId, chatId: cfg.boundChatId ?? '', name: cfg.boundName ?? '', at: cfg.boundAt ?? null }
        : null,
      bindCode: activeBindCode(),
      // 扫码创建机器人的会话状态（无凭据 / 无 device_code）
      qr: qrStatus(),
      lastError: lastError || null,
      // 连接状态只给可读时间，不暴露任何凭据
      connectedAt: runtime?.ready ? new Date(runtime.readyAt ?? runtime.startedAt ?? Date.now()).toISOString() : null,
    }
  }

  async function refreshAvatar() {
    const rt = runtime
    if (!rt || disposed) throw new Error('请先连接飞书机器人')
    const info = await rt.client.request({ url: '/open-apis/bot/v3/info', method: 'GET' })
    const url = botAvatar(info)
    if (rt !== runtime || disposed || rt.appId !== settingsOf().appId || info?.bot?.open_id !== rt.bot.openId) {
      throw new Error('机器人连接已变化，请重试')
    }
    if (!url) throw new Error('飞书未返回可用头像，请检查应用头像是否已发布')
    if (settingsOf().avatarUrl !== url) await writeSettings({ avatarUrl: url })
    return url
  }

  async function stopInternal() {
    generation += 1
    clearRetryTimer()
    const rt = runtime
    runtime = null
    if (rt) {
      clearHandshakeTimer(rt)
      clearInterval(rt.avatarTimer)
      try { rt.ws?.close?.({ force: true }) } catch { /* 关闭失败忽略 */ }
    }
  }

  async function connectInternal({ autoStart = false, stillValid = () => true } = {}) {
    const stale=()=>({ok:false,code:"steward/scope"})
    if(!stillValid())return stale()
    if (disposed) return { ok: false, code: 'steward/feishu-disposed', message: '插件已卸载' }
    await stopInternal()
    if(!stillValid())return stale()
    const cfg = settingsOf()
    if (cfg.appId === '') return { ok: false, code: 'steward/feishu-not-configured', message: '还没保存飞书应用的 App ID' }
    if (!APP_ID_RE.test(cfg.appId)) {
      return { ok: false, code: 'steward/feishu-bad-app-id', message: 'App ID 格式看起来不对：飞书应用的 App ID 形如 cli_ 加 16 位十六进制字符（可在开发者后台「凭证与基础信息」里复制）' }
    }
    const appSecret = await secrets.load()
    if(!stillValid())return stale()
    hasSecret = appSecret !== ''
    if (!hasSecret) return { ok: false, code: 'steward/feishu-no-secret', message: '还没有填写 App Secret' }
    let sdk = null
    try { sdk = loadSdk() } catch { sdk = null }
    if (!sdk || !sdk.Client || !sdk.WSClient || !sdk.EventDispatcher) {
      sdkCache = null
      sdkTried = false
      return { ok: false, code: 'steward/feishu-no-sdk', message: '这台机器上找不到 @larksuiteoapi/node-sdk（飞书官方 SDK），无法建立长连接；请先安装依赖，或改用手机网页分享' }
    }
    const gen = generation + 1
    generation = gen
    lastError = null
    const quiet = createQuietLogger((level, text) => {
      if (level === 'error') logger?.warn?.(`[dsh-steward] 飞书 SDK：${text}`)
      else if (level === 'warn') logger?.warn?.(`[dsh-steward] 飞书 SDK：${text}`)
    })
    const base = { appId: cfg.appId, appSecret, logger: quiet, loggerLevel: sdk.LoggerLevel?.error ?? 1 }
    if (cfg.domain === 'lark' && sdk.Domain?.Lark) base.domain = sdk.Domain.Lark

    let client
    try {
      client = new sdk.Client(base)
    } catch (err) {
      lastError = `初始化飞书客户端失败：${cleanError(err)}`
      return { ok: false, code: 'steward/feishu-client-failed', message: lastError }
    }
    let bot = null
    try {
      const info = await client.request({ url: '/open-apis/bot/v3/info', method: 'GET' })
      const botOpenId = String(info?.bot?.open_id ?? '').trim()
      if (botOpenId === '') throw new Error('拿不到机器人 open_id（请确认应用已启用「机器人」能力）')
      bot = { openId: botOpenId, avatarUrl: botAvatar(info), name: String(info?.bot?.app_name ?? '').trim() }
    } catch (err) {
      const message = `连接飞书失败：${cleanError(err)}`
      lastError = message
      return { ok: false, code: 'steward/feishu-bot-info-failed', message }
    }
    // 用户手动发起连接后即视为「希望保持连接」：之后启动失败/掉线由自动重试接管；
    // 只有 disconnect / reset 或清空 App ID 才会把 enabled 置回 false。
    if(!stillValid())return stale()
    if (!autoStart && settingsOf().enabled !== true) {
      try { await writeSettings({ enabled: true }) } catch { /* 状态落库失败不阻断本次连接 */ }
    }

    if(!stillValid())return stale()
    let ws
    let dispatcher
    try {
      dispatcher = new sdk.EventDispatcher({}).register({
        'im.message.receive_v1': (data) => {
          void handleInbound(data, gen, wsIngress).catch((err) => {
            logger?.warn?.(`[dsh-steward] 处理飞书消息失败：${cleanError(err)}`)
          })
          return undefined
        },
        'application.bot.menu_v6': data => {
          void handleMenu(data,gen).catch(err=>logger?.warn?.('飞书菜单操作失败 '+cleanError(err)))
        },
        'card.action.trigger': (data) => {
          void handleCardAction(data, gen).catch((err) => {
            logger?.warn?.(`[dsh-steward] 处理飞书卡片操作失败：${cleanError(err)}`)
          })
          return {}
        },
      })
      ws = new sdk.WSClient({
        ...base,
        onReady: () => {
          if (!runtime || runtime.generation !== gen) return
          clearHandshakeTimer(runtime)
          runtime.ready = true
          runtime.connecting = false
          runtime.readyAt = Date.now()
          retryAttempts = 0
          lastError = null
        },
        onError: (err) => {
          if (!runtime || runtime.generation !== gen) return
          lastError = `长连接错误：${cleanError(err)}`
          runtime.ready = false
          runtime.connecting = false
          clearHandshakeTimer(runtime)
          try { runtime.ws?.close?.({ force: true }) } catch { /* 忽略 */ }
          runtime = null
          scheduleRetry()
        },
      })
    } catch (err) {
      const message = `初始化飞书长连接失败：${cleanError(err)}`
      lastError = message
      return { ok: false, code: 'steward/feishu-ws-failed', message }
    }

    const rt = { ws, client, bot, generation: gen, ready: false, connecting: true, startedAt: Date.now(), readyAt: null, appId: cfg.appId, domain:cfg.domain, handshakeTimer: null }
    runtime = rt
    try {
      await ws.start({ eventDispatcher: dispatcher })
    } catch (err) {
      if (runtime === rt) runtime = null
      lastError = `启动飞书长连接失败：${cleanError(err)}`
      return { ok: false, code: 'steward/feishu-ws-failed', message: lastError }
    }
    if(!stillValid()){if(runtime===rt) await stopInternal();return stale()}
    // 连接发起后若 SDK 已经报出终止性错误（onError 会清空 runtime），这里按失败返回，
    // 由调用方决定是否重试；不要在这之前把 enabled 记成 true。
    if (runtime !== rt) {
      if (!lastError) lastError = '启动飞书长连接失败'
      if (gen === generation) scheduleRetry()
      return { ok: false, code: 'steward/feishu-ws-failed', message: lastError }
    }
    if (runtime?.generation === gen && !disposed) {
      // start() 已返回但 SDK 握手可能还没完成：给一次明确的握手超时，超时记为错误并交给自动重试。
      if (!rt.ready) {
        rt.handshakeTimer = setTimeout(() => {
          rt.handshakeTimer = null
          if (disposed || runtime !== rt) return
          if (liveConnection() === 'connected') {
            rt.ready = true
            rt.connecting = false
            rt.readyAt = Date.now()
            return
          }
          lastError = '启动飞书长连接超时：等待长连接握手完成超时'
          try { rt.ws?.close?.({ force: true }) } catch { /* 忽略 */ }
          if (runtime === rt) runtime = null
          scheduleRetry()
        }, handshakeTimeoutMs)
        rt.handshakeTimer.unref?.()
      }
      runtime.avatarTimer = setInterval(() => {
        if (runtime?.generation === gen) void refreshAvatar().catch(() => {})
      }, 30 * 60 * 1000)
      runtime.avatarTimer.unref?.()
      if (bot.avatarUrl && cfg.avatarUrl !== bot.avatarUrl && settingsOf().appId === cfg.appId) {
        try { await writeSettings({ avatarUrl: bot.avatarUrl }) } catch { /* 头像失败不阻断长连接 */ }
      }
    }
    if (gen !== generation) {
      // 启动过程中被 stop() 顶掉了
      try { ws.close?.({ force: true }) } catch { /* 忽略 */ }
      return { ok: false, code: 'steward/feishu-superseded', message: '连接被新的配置覆盖' }
    }
    return { ok: true, status: status() }
  }

  function connect() {
    if (disposed) return Promise.resolve({ ok: false, code: 'steward/feishu-disposed', message: '插件已卸载' })
    return enqueue(async () => {
      const result = await connectInternal()
      if (!result.ok && RETRYABLE_CODES.has(result.code)) scheduleRetry()
      return result
    })
  }

  function disconnect() {
    return enqueue(async () => {
      await stopInternal()
      retryAttempts = 0
      lastError = null
      try { await writeSettings({ enabled: false }) } catch { /* 忽略 */ }
      return { ok: true, status: status() }
    })
  }

  async function configure(input = {}) {
    // 手动保存配置时，放弃还在等待的扫码会话，避免它稍后覆盖手动填的凭据
    if (qr && qr.saving !== true) {
      const pending = qr.status === 'starting' || qr.status === 'waiting'
      if (pending) cancelQrInternal()
    }
    const appIdRaw = Object.prototype.hasOwnProperty.call(input, 'appId') ? input.appId : undefined
    const domainRaw = input.domain
    const secretRaw = input.appSecret
    const cfg = settingsOf()
    const nextAppId = appIdRaw === undefined ? cfg.appId : String(appIdRaw ?? '').trim()
    const nextDomain = domainRaw === undefined ? cfg.domain : (String(domainRaw).toLowerCase() === 'lark' ? 'lark' : 'feishu')
    if (nextAppId !== '' && !APP_ID_RE.test(nextAppId)) {
      return { ok: false, code: 'steward/feishu-bad-app-id', message: 'App ID 格式看起来不对：形如 cli_ 加 16 位十六进制字符' }
    }
    if (typeof secretRaw === 'string' && secretRaw.trim() !== '') {
      try {
        await secrets.save(secretRaw.trim())
        hasSecret = true
      } catch (err) {
        return { ok: false, code: 'steward/feishu-secret-failed', message: cleanError(err) }
      }
    } else if (nextAppId === '' && cfg.appId !== '') {
      // 清空 App ID 时连凭据一起清掉，避免留下孤儿 Secret
      await secrets.clear()
      hasSecret = false
    }
    try {
      await writeSettings({ appId: nextAppId, domain: nextDomain,
        ...(nextAppId !== cfg.appId || nextDomain !== cfg.domain ? { avatarUrl: '' } : {}),
      })
    } catch (err) {
      return { ok: false, code: 'steward/feishu-save-failed', message: `保存配置失败：${cleanError(err)}` }
    }
    if (nextAppId === '') {
      await enqueue(() => stopInternal())
      retryAttempts = 0
      lastError = null
      return { ok: true, status: status(), restarted: false }
    }
    const started = await connect()
    if (!started.ok) return { ok: true, status: status(), restarted: false, connectError: started }
    retryAttempts = 0
    return { ok: true, status: status(), restarted: true }
  }

  async function bindOwner({ openId, chatId }) {
    const current = settingsOf()
    if (current.boundOpenId && current.boundOpenId !== openId) {
      return { ok: false, code: 'steward/feishu-already-bound', message: '已经绑定了另一个飞书用户，先在面板里解绑再重新绑定' }
    }
    await writeSettings({
      boundOpenId: openId,
      boundChatId: chatId || current.boundChatId || null,
      boundName: current.boundOpenId === openId ? current.boundName : null,
      boundAt: new Date().toISOString(),
    })
    return { ok: true }
  }

  async function issueBindCode() {
    const code = randomBindCode()
    bindCode = { code, expiresAt: Date.now() + BIND_CODE_TTL_MS }
    return { ok: true, ...activeBindCode() }
  }

  async function unbind() {
    bindCode = null
    await writeSettings({ boundOpenId: null, boundChatId: null, boundName: null, boundAt: null })
    return { ok: true, status: status() }
  }

  async function reset() {
    await enqueue(async () => {
      cancelQrInternal()
      qr = null
      await stopInternal()
      retryAttempts = 0
      lastError = null
      bindCode = null
      await secrets.clear()
      hasSecret = false
      await writeSettings({ ...DEFAULT_FEISHU_SETTINGS })
    })
    return { ok: true, status: status() }
  }

  /** 插件加载时：有配置且 enabled 就尝试重连（失败只记状态，不影响宿主）。 */
  async function autoConnect() {
    if (disposed) return
    try {
      await enqueue(() => autoConnectAttempt())
    } catch (err) {
      lastError = `自动连接失败：${cleanError(err)}`
    }
  }

  function dispose() {
    disposed = true
    clearRetryTimer()
    bindCode = null
    cancelQrInternal()
    qr = null
    replyRelays.clear()
    pages.clear()
    pushedQuestions.clear()
    pendingAnswers.clear()
    questionCalls.clear()
    for (const timer of questionTimers.values()) clearTimeout(timer)
    questionTimers.clear()
    void enqueue(() => stopInternal()).catch(() => {})
  }

  // ── 自然语言转给总管家：转发与回复回传 ──

  function pruneRelays(now) {
    for (const [key, value] of replyRelays) {
      if (!value || now - value.at > RELAY_TTL_MS) replyRelays.delete(key)
    }
  }

  function messageTextOf(content) {
    if (!content) return ''
    if (typeof content === 'string') return content
    const blocks = Array.isArray(content) ? content : Array.isArray(content.content) ? content.content : []
    return blocks
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
  }

  function pruneQuestionState(now) {
    for (const [key, at] of pushedQuestions) {
      if (now - at > QUESTION_PUSH_TTL_MS) pushedQuestions.delete(key)
    }
    for (const [key, entry] of pendingAnswers) {
      if (!entry || now - entry.at > PENDING_ANSWER_TTL_MS) pendingAnswers.delete(key)
    }
    for (const [key, at] of questionCalls) {
      if (now - at > QUESTION_PUSH_TTL_MS) questionCalls.delete(key)
    }
  }

  /** 需要推送提问的会话范围：总管家 + 常用名单（含子会话）。 */
  function questionScopeFromSnapshot(snap) {
    const ids = new Set()
    const names = new Map()
    const stewardId = typeof snap?.stewardId === 'string' && snap.stewardId.trim() !== '' ? snap.stewardId.trim() : ''
    if (stewardId !== '') ids.add(stewardId)
    for (const row of Array.isArray(snap?.rows) ? snap.rows : []) {
      if (!row || typeof row.sessionId !== 'string' || row.sessionId === '') continue
      ids.add(row.sessionId)
      names.set(row.sessionId, row.display || row.alias || row.title || row.sessionId)
      for (const child of Array.isArray(row.children) ? row.children : []) {
        if (!child || typeof child.sessionId !== 'string' || child.sessionId === '') continue
        ids.add(child.sessionId)
        names.set(child.sessionId, child.display || child.label || child.title || child.sessionId)
      }
    }
    return { ids, names, stewardId }
  }

  async function submitAnswer({ sessionId, callId, answers, chatId }) {
    let result
    try {
      result = await callOp('answer', { sessionId, callId, answers })
    } catch (err) {
      await sendText(chatId, `回答失败：${cleanError(err)}`).catch(() => {})
      return { status: 'failed' }
    }
    const status = result?.status ?? 'unknown'
    const key = `${sessionId}:${callId}`
    if (status === 'not-ready') {
      pendingAnswers.set(key, { sessionId, callId, answers, chatId, at: Date.now() })
      await sendText(chatId, '这个提问还处于 open（模型仍在跑、尚未挂起），答案已先记下，挂起后会自动提交。').catch(() => {})
      return result
    }
    pendingAnswers.delete(key)
    await sendText(chatId, `回答结果：${status}${result?.message ? `（${result.message}）` : ''}`).catch(() => {})
    return result
  }

  /**
   * 检查范围内会话的挂起提问：没推过的推到绑定飞书聊天；暂存的答案在挂起后自动提交。
   * 由会话事件驱动（tool/call、tool/result、turn/end）；测试可直接调用。
   */
  async function syncQuestions(onlySessionId) {
    if (disposed) return
    if (questionSyncing) { questionResync = true; return questionSyncing }
    questionSyncing = (async () => {
      const now = Date.now()
      pruneQuestionState(now)
      const cfg = settingsOf()
      const chatId = typeof cfg.boundChatId === 'string' ? cfg.boundChatId.trim() : ''
      if (chatId === '') return
      let snap
      try {
        snap = await callOp('snapshot', {})
      } catch {
        return
      }
      const scope = questionScopeFromSnapshot(snap)
      const targets = [...scope.ids].filter((id) => !onlySessionId || id === onlySessionId)
      for (const sessionId of targets) {
        let detail
        try {
          detail = await callOp('detail', { sessionId, turns: 1, includeTools: false })
        } catch {
          continue
        }
        const name = scope.names.get(sessionId) || sessionId
        const questions = (Array.isArray(detail?.attention) ? detail.attention : [])
          .filter((hit) => hit && hit.kind === 'question' && typeof hit.callId === 'string' && hit.callId !== '')
        for (const hit of questions) {
          const key = `${sessionId}:${hit.callId}`
          if (pushedQuestions.has(key)) continue
          try {
            await deliverCards(chatId, buildQuestionCards({ sessionId, sessionName: name, hit }))
            pushedQuestions.set(key, Date.now())
          } catch (err) {
            logger?.warn?.(`[dsh-steward] 飞书推送提问失败：${cleanError(err)}`)
          }
        }
        // 暂存的答案：提问挂起（continued）后自动提交；提问已经不在了就丢弃
        for (const [key, entry] of [...pendingAnswers.entries()]) {
          if (entry.sessionId !== sessionId) continue
          const result = await submitAnswer({
            sessionId,
            callId: entry.callId,
            answers: entry.answers,
            chatId: entry.chatId || chatId,
          })
          if (result?.status === 'not-ready') continue
          pendingAnswers.delete(key)
        }
      }
    })().catch((err) => {
      logger?.warn?.(`[dsh-steward] 飞书提问同步失败：${cleanError(err)}`)
    }).finally(() => {
      questionSyncing = null
      if (questionResync && !disposed) {
        questionResync = false
        void syncQuestions()
      }
    })
    return questionSyncing
  }

  function scheduleQuestionSync(sessionId) {
    if (deps.managedQuestions) return
    if (disposed) return
    const key = typeof sessionId === 'string' ? sessionId : ''
    if (key !== '' && questionTimers.has(key)) return
    const timer = setTimeout(() => {
      if (key !== '') questionTimers.delete(key)
      void syncQuestions(key === '' ? undefined : key)
    }, QUESTION_CHECK_DELAY_MS)
    if (typeof timer?.unref === 'function') timer.unref()
    if (key !== '') questionTimers.set(key, timer)
  }

  /**
   * 宿主 session/event：总管家会话的事件里，认领由飞书转进去的那条消息，
   * 把对应这一轮最后一段助手文字发回原来的飞书聊天。
   */
  function notePanelApprovalStatus(sessionId,callId,action,state) {
    const notice=panelFeishuApprovalNotice(action,state)
    if(!notice||sessionId!==ledger.snapshot().settings?.stewardId||typeof callId!=='string'||callId==='')return
    const entry=[...replyRelays.values()].find(v=>v.active===true)
    if(!entry?.ownerBinding||!samePrivateBinding(entry.ownerBinding)||entry.panelCalls?.get(callId)!==action)return
    // Host-only metadata, tied to one existing authorized reply. No additional message or retry.
    ;(entry.panelApprovalFailures??=new Map()).set(action,notice)
  }

  function onSessionEvent(session, event) {
    if (disposed || !event || typeof event !== 'object') return
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || sessionId === '') return
    // 0.4.4：总管家或常用会话里出现 ask_user_question 时，主动把问题推到飞书。
    if (!deps.managedQuestions && event.type === 'tool/call' && event.data?.name === 'ask_user_question') {
      const callId = typeof event.data?.callId === 'string' ? event.data.callId : ''
      if (callId !== '') questionCalls.set(`${sessionId}:${callId}`, Date.now())
      scheduleQuestionSync(sessionId)
      return
    }
    if (event.type === 'tool/result') {
      const callId = typeof event.data?.message?.toolCallId === 'string'
        ? event.data.message.toolCallId
        : (typeof event.data?.callId === 'string' ? event.data.callId : '')
      if (callId !== '' && questionCalls.has(`${sessionId}:${callId}`)) scheduleQuestionSync(sessionId)
    }
    if (event.type === 'turn/end' && [...pendingAnswers.values()].some((entry) => entry.sessionId === sessionId)) {
      scheduleQuestionSync(sessionId)
    }
    const stewardId = (ledger.snapshot().settings?.stewardId ?? null) || relayStewardId
    if (!stewardId || sessionId !== stewardId) return
    // 自动通知也有独立的 RPC 请求，不能依赖飞书入站聊天的 replyRelays。
    if (event.type === 'user/message') {
      const body = cleanVisibleText(messageTextOf(event.data?.message?.content ?? event.data?.content))
      const id = event.data?.source?.rpcId || (body.startsWith('[自动通知]') ? 'steward-auto-' + (event.seq ?? event.time ?? body) : '')
      if (typeof id === 'string' && id.startsWith('steward-auto-')) {
        if (!reportIds.has(id)) {
          reportIds.add(id)
          if (reportIds.size > 500) reportIds.delete(reportIds.values().next().value)
          const subject = body.split('\n').filter(s=>s.startsWith('- ')).map(s=>s.slice(2).split('（')[0]).join(' · ').slice(0,150)
          report = { id, subject, sessionId, owner:settingsOf().boundOpenId, text:'' }
        }
        return
      }
      if (body || (id && replyRelays.has(id))) report = null
    }
    if (report?.sessionId === sessionId) {
      if (event.type === 'assistant/message') {
        const text = messageTextOf(event.data?.message?.content ?? event.data?.content)
        if (text.trim() && text!==report.last) { report.last=text; report.text += (report.text?'\n\n':'')+text }
      }
      if (event.type === 'turn/end') {
        const done = report
        report = null
        void sendReport(done).catch(err=>logger?.warn?.('飞书完成总结推送失败：' + cleanError(err)))
      }
      return
    }
    if (replyRelays.size === 0) return
    const now = Date.now()
    pruneRelays(now)
    if (event.type === 'user/message') {
      const rpcId = typeof event.data?.source?.rpcId === 'string' ? event.data.source.rpcId : ''
      const entry = rpcId !== '' ? replyRelays.get(rpcId) : null
      if(!entry)for(const [key,v] of replyRelays)if(v.active&&v.privateImageTo)replyRelays.delete(key)
      if (entry) {
        for (const value of replyRelays.values()) value.active = false
        entry.active = true
      }
      return
    }
    const active = [...replyRelays.entries()].find(([, value]) => value.active === true)
    if (!active) return
    const [requestId, entry] = active
    if(event.type==='tool/call'&&entry.ownerBinding&&samePrivateBinding(entry.ownerBinding)){
      const {name,callId}=event.data??{}
      if((name==='steward_feishu_overview'||name==='steward_feishu_connect')&&typeof callId==='string'&&callId&&callId.length<=256){
        const calls=entry.panelCalls??=new Map()
        if(calls.size<16)calls.set(callId,name==='steward_feishu_overview'?'overview':'connect')
      }
    }
    if (event.type === 'assistant/message') {
      const text = messageTextOf(event.data?.message?.content ?? event.data?.content)
      if (text.trim() !== '') entry.assistant = text
      return
    }
    if (event.type !== 'turn/end') return
    replyRelays.delete(requestId)
    const text = String(entry.assistant ?? '').trim()
    const reason = typeof event.data?.reason === 'string'
      ? event.data.reason
      : (typeof event.data?.reason?.kind === 'string' ? event.data.reason.kind : '')
    const prose = text !== '' ? text : (reason !== '' && reason !== 'completed' ? `（总管家这一轮结束了，原因：${reason}）` : '')
    // A linked dispatch turn is a status reply, not an independent free-text
    // announcement. Bind to its authoritative task and share the notice lane.
    const linked=deps.orchestration?.deliverTaskReply?.(requestId,async(line,current,supplemental)=>{
      const to=entry.ownerBinding||entry.privateImageTo
      const valid=()=>!!(to&&samePrivateBinding(to)&&current())
      if(!valid())return
      if(ingressAcks.has(requestId))await ingressAcks.get(requestId).catch(()=>{})
      if(supplemental)return sendReply(to.openId,line,{receiveIdType:'open_id',guard:valid})
      const client=await withClient();if(!client||!valid())return
      await sendRaw(client,to.openId,'text',JSON.stringify({text:line}),{receiveIdType:'open_id'})
    },text)
    if(linked){void linked.catch(err=>logger?.warn?.('飞书任务状态回传失败：'+cleanError(err)));return}
    const footer=deps.orchestration?.footer?.(requestId)||''
    // The tool can report an authentic pre-send denial even when the LLM
    // mistakenly says "sent". Only a matching host call on this bound DM can override it.
    const failure=entry.panelApprovalFailures?.size&&samePrivateBinding(entry.ownerBinding)
      ?[...entry.panelApprovalFailures.values()].join('\n\n'):''
    const body=[failure||prose,footer].filter(Boolean).join('\n\n')
    if(!body&&deps.orchestration?.alreadyNotified?.(requestId))return
    if(entry.ownerBinding){const to=entry.ownerBinding,c=settingsOf();if(!c.enabled||to.appId!==c.appId||to.openId!==c.boundOpenId||to.chatId!==c.boundChatId||to.boundAt!==c.boundAt)return}
    if(entry.privateImageTo){
      const to=entry.privateImageTo, valid=()=>{const b=imageBinding(ledger.snapshot().settings);return b&&b.appId===to.appId&&b.openId===to.openId&&b.chatId===to.chatId&&b.boundAt===to.boundAt}
      if(valid())void withClient().then(c=>valid()&&c?sendRaw(c,to.openId,'text',JSON.stringify({text:(body||'本轮未返回文字，请查看会话详情。').slice(0,3000)}),{receiveIdType:'open_id'}):null).catch(()=>{})
      return
    }
    void sendReply(entry.chatId, body || '本轮已结束，管家没有返回文字，请查看会话详情。').catch((err) => {
      logger?.warn?.(`[dsh-steward] 飞书回传总管家回复失败：${cleanError(err)}`)
    })
  }

  // ── 对外发送 ──

  function currentClient() {
    if (!runtime?.client) return null
    if (liveConnection() === null) return null
    return runtime.client
  }

  async function withClient() {
    const client = currentClient()
    if (client) return client
    // 未连上 WS 时，只要有配置与凭据也能用 HTTP 发消息：按需建一个客户端（不启动长连接）
    const cfg = settingsOf()
    if (cfg.appId === '' || !APP_ID_RE.test(cfg.appId)) return null
    const appSecret = await secrets.load()
    if (appSecret === '') return null
    let sdk = null
    try { sdk = loadSdk() } catch { sdk = null }
    if (!sdk?.Client) return null
    const base = { appId: cfg.appId, appSecret, logger: createQuietLogger(() => {}), loggerLevel: sdk.LoggerLevel?.error ?? 1 }
    if (cfg.domain === 'lark' && sdk.Domain?.Lark) base.domain = sdk.Domain.Lark
    return new sdk.Client(base)
  }

  async function sendRaw(client, chatId, msgType, content, { receiveIdType = 'chat_id', uuid } = {}) {
    const res = await client.im.message.create({
      params: { receive_id_type: receiveIdType },
      data: { receive_id: chatId, msg_type: msgType, content, ...(uuid?{uuid}:{}) },
    })
    const code = res && typeof res === 'object' ? res.code : undefined
    if (typeof code === 'number' && code !== 0) {
      const error = new Error(`飞书拒绝了消息（code=${code}${res.msg ? `：${res.msg}` : ''}）`)
      error.code = code
      throw error
    }
    return res?.data?.message_id ?? ''
  }

  async function sendText(chatId, text) {
    const client = await withClient()
    if (!client) throw new Error('飞书未连接，无法发送消息')
    const value = String(text ?? '')
    return sendPlainPage(client,chatId,value,undefined,0)
  }

  /**
   * 0.4.5：回传总管家自然语言回复。先把 GFM 管道表格改成按行分条、本地文件链接改成
   * 可读文本，再按内容决定走互动卡片（有标题/列表/粗体等富文本）还是纯文本。
   * 卡片被拒时 sendCards 自带纯文本回退；长回复折叠展示。
   */
  async function sendReply(chatId, rawText, options) {
    const raw = cleanVisibleText(rawText)
    const rich = looksLikeMarkdown(raw) || /\n\s*\n/.test(raw)
    const body = formatReplyText(raw)
    if (body === '') return
    const client = await withClient()
    if (!client) throw new Error('飞书未连接，无法发送消息')
    if(options?.guard&&!options.guard())return
    if (!rich && body.length <= 450) {
      await sendPlainPage(client,chatId,body,options,0)
      return
    }
    const cards = buildCards({ title: '总管家回复', template: 'blue', parts: body.split(/\n(?:[ \t]*\n|(?=\*\*[^\n]+\*\*|#{1,4} |【[^】]+】))/) })
    await sendCards(client, chatId, cards,options)
  }

  // 不连续刷屏。页码绑定当前用户，正文留在进程内，回调只携带随机句柄。
  const pages = new Map()
  const creationCards=new Map() // private per-DM capability; never returned in shared snapshots
  function remember(value) {
    for (const [id,item] of pages) if (item.expires<Date.now()) pages.delete(id)
    while (pages.size>=40) pages.delete(pages.keys().next().value)
    const id=randomBytes(8).toString('hex')
    pages.set(id,{...value,scope:currentPrivateBinding(),expires:Date.now()+3600000})
    return id
  }

  function currentPrivateBinding(){
    const c=settingsOf()
    return {appId:c.appId,openId:c.boundOpenId,chatId:c.boundChatId,boundAt:c.boundAt,domain:c.domain}
  }
  function samePrivateBinding(to) {
    const c=settingsOf()
    return !!to&&!disposed&&c.enabled&&!!c.boundOpenId&&!!c.boundChatId&&c.appId===to.appId&&
      c.boundOpenId===to.openId&&c.boundChatId===to.chatId&&c.boundAt===to.boundAt&&
      (to.domain===undefined||c.domain===to.domain)
  }
  function hasReportScope({owner,watch,scope}){
    const s=ledger.snapshot()
    if(owner&&owner!==s.settings.stewardId)return false
    if(!watch.every(id=>Object.hasOwn(s.watch||{},id)))return false
    try{const access=getCtx()?.get?.('remoteAccess');return !access?.allows||scope.every(id=>access.allows({kind:'session',id})===true)}catch{return false}
  }
  async function sendSummaryPage(report,index,to,owner,watch,key=null,stillValid=()=>true){
    const valid=()=>samePrivateBinding(to)&&stillValid()&&hasReportScope({owner,watch,scope:report.scope})
    if(!valid())return {state:'scope'}
    const client=await withClient()
    if(!valid())return {state:'scope'}
    if(!client)return {state:'not-sent'}
    if(!key&&report.pages.length>1)key=remember({summaryReport:report,summaryOwner:owner,summaryWatch:watch})
    const options={receiveIdType:'open_id',uuid:randomUUID()}
    const content=JSON.stringify(feishuSummaryCard(report,index,key))
    const resolveState=(id,fallback=false)=>({state:id?'sent':'unknown',fallback})
    if(Buffer.byteLength(JSON.stringify({receive_id:to.openId,msg_type:'interactive',content,uuid:options.uuid}))<=MAX_CARD_BYTES){
      try {return resolveState(await sendRaw(client,to.openId,'interactive',content,options))}
      catch(err){if(!feishuCardRejected(err))return {state:'unknown'}}
    }
    // Only after a definite rejection (or local size check, before submission).
    if(!valid())return {state:'scope'}
    try{return resolveState(await sendRaw(client,to.openId,'text',JSON.stringify({text:feishuSummaryPlain(report,index,key)}),{...options,uuid:randomUUID()}),true)}
    catch{return {state:'unknown',fallback:true}}
  }
  async function viewSummaryPage(key,index,to) {
    const saved=typeof key==='string'?pages.get(key):null
    if(!samePrivateBinding(to))return
    const ok=saved&&saved.summaryReport&&samePrivateBinding(saved.scope)&&saved.expires>Date.now()&&
       Number.isSafeInteger(index)&&!!saved.summaryReport.pages[index]
    if(ok) {
      const result=await sendSummaryPage(saved.summaryReport,index,saved.scope,saved.summaryOwner,saved.summaryWatch,key)
      if(result.state!=='scope')return result
    }
    if(samePrivateBinding(to))await sendText(to.chatId,'汇总页已过期或范围变化，请在私聊发送「汇总」重新查看。')
  }
  async function sendSavedSummary(to){
    if(!samePrivateBinding(to))return
    const snap=await callOp('snapshot',{})
    if(!samePrivateBinding(to))return
    const current=new Set(flattenRows(snap.rows||[]).map(row=>row.sessionId))
    const report=buildFeishuSummaryReport({...snap.summary,rows:(snap.summary?.rows||[]).filter(row=>current.has(row.sessionId))},{owner:snap.stewardId})
    const watch=report.scope.filter(id=>Object.hasOwn(ledger.snapshot().watch||{},id))
    return sendSummaryPage(report,0,to,ledger.snapshot().settings.stewardId,watch)
  }

  async function sendPage(client,chatId,cards,options,id,index) {
    const card=cards[index]
    if(options?.guard&&!options.guard())return {count:0,scope:true}
    const actions=(card._optionRows?card:cards.at(-1)).elements.filter(e=>e.tag==='action')
    const payload=compactCard({...card,elements:[...card.elements.filter(e=>e.tag!=='action'),...actions]})
    delete payload._truncated
    if(cards.length>1) {
      const buttons=[]
      for(const step of [-1,1]) {
        const page=index+step
        if(!cards[page]) continue
        buttons.push({tag:'button',type:'primary',text:{tag:'plain_text',content:step<0?'上一页正文':'下一页正文'},
          value:{a:'page',id,page}})
      }
      payload.elements.push({tag:'action',actions:buttons})
    }
    const content=JSON.stringify(payload)
    // 飞书 30 KB 限制计算整个请求体，包含 JSON 二次转义、标题与按钮。
    const bytes=Buffer.byteLength(JSON.stringify({receive_id:chatId,msg_type:'interactive',content}))
    let cause='卡片超过安全字节预算，改用续读'
    if(bytes<=MAX_CARD_BYTES){
      try{
        const id=await sendRaw(client,chatId,'interactive',content,options)
        if(!id)throw Error('飞书未确认卡片是否发送；未重复发送')
        return {count:1,fallback:false}
      }catch(err){if(!feishuCardRejected(err))throw err;cause='飞书明确拒绝卡片格式'}
    }
    if(options?.guard&&!options.guard())return {count:0,scope:true}
    const fallback=cardsPlainText(cards.slice(index))
    const text=card._kind==='completion-report'
      ? fallback.replace(/^\s{0,3}#{1,6}\s+/gm,'').replace(/\*\*([^*\n]+)\*\*/g,'$1').replace(/`([^`\n]+)`/g,'$1')
      : (card._optionRows?'无法显示完整的可点选项，以下改用文字回答。\n':'')+fallback
    const receipt=await sendPlainPage(client,chatId,text,options,0)
    if(!receipt)throw Error('飞书未确认文字是否发送；未重复发送')
    return {count:1,fallback:true,error:cause}
  }

  async function sendPlainPage(client,chatId,text,options,start) {
    let end=start+1100
    if(/[\uD800-\uDBFF]/.test(text[end-1]||'')) end--
    const suffix=text.length>end?'\n回复「续读 '+remember({text,start:end,...(options?.guard?{guard:options.guard}:{})})+'」查看下一段':''
    return sendRaw(client,chatId,'text',JSON.stringify({text:text.slice(start,end)+suffix}),options)
  }

  async function sendCards(client,chatId,cards,options) {
    return sendPage(client,chatId,cards,options,cards.length>1?remember({cards,...(options?.guard?{guard:options.guard}:{})}):null,0)
  }

  // ── 渲染（调用面板 op）──

  async function callOp(op, body, trusted) {
    if (!handleOp) throw new Error('飞书面板未接入面板 op')
    const res = await handleOp(op, body ?? {},trusted)
    if (!res || res.ok !== true) {
      const err = res?.error ?? {}
      const error = new Error(err.message || '操作失败')
      error.code = err.code
      error.details = err.details
      throw error
    }
    return res.value
  }

  async function agendaCards(history, offset = 0) {
    const { jobs = [] } = await callOp('snapshot', {})
    const list = jobs.filter(j => (j.status !== 'planned') === history)
    if (history) list.sort((a,b) => byTag(a,b) || (b.end || b.sent || b.at) - (a.end || a.sent || a.at))
    const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
    const page = list.slice(start, start + 4)
    const parts = ['宿主时区 · ' + Intl.DateTimeFormat().resolvedOptions().timeZone]
    const buttons = []
    page.forEach((j, i) => {
      parts.push('**' + (i+1) + ' · ' + formatTime(j.start || j.at) + '  ' + j.label + '**\n' +
        tagged(j.tag,formatReplyText(j.text)) + (j.note ? '\n' + formatReplyText(j.note) : ''))
      if (!history) {
        buttons.push({ label: '执行 ' + (i+1), value: { a: 'run', id: j.id } },
          { label: '取消 ' + (i+1), value: { a: 'cancel', id: j.id } })
      }
    })
    if (!page.length) parts.push('暂无记录')
    parts.push('发「排班 YYYY-MM-DD HH:mm 指令」预约，或直接发消息给总管家。')
    const a = history ? 'history' : 'agenda'
    if (start) buttons.push({ label: '上一页', value: { a, offset: start-4 } })
    if (start+4 < list.length) buttons.push({ label: '下一页', value: { a, offset: start+4 } })
    buttons.push({ label: '刷新', value: { a } }, { label: '返回面板', value: { a: 'panel' } })
    return buildCards({ title: history ? '工作时间线' : '排班表', parts, buttons, template: 'blue' })
  }

  async function memoCards(kind, offset = 0, closed = false) {
    const review = kind === 'review'
    const title = review ? (closed?'已验收':'待验收') : (closed?'已完成':'待办')
    const snap = await callOp('snapshot',{})
    const items = (snap.memos || []).filter(m=>m.kind===kind && Boolean(m.doneAt)===closed)
      .sort((a,b)=>byTag(a,b)||String(a.sessionId || '').localeCompare(String(b.sessionId || '')))
    const start = Number.isSafeInteger(offset) && offset>0 && offset<items.length ? offset : 0
    const parts = []
    const buttons = []
    const groups = new Map()
    items.slice(start,start+5).forEach((m,i)=>{
      const number = start+i+1
      const id = JSON.stringify([m.tag,m.sessionId])
      if (!groups.has(id)) groups.set(id, ['**' + tagged(m.tag,m.project || '未分配会话') + '**'])
      groups.get(id).push(number + '. ' + formatReplyText(m.text) + ' · ' + formatTime(m.doneAt || m.createdAt))
      if(m.dynamic) {
        buttons.push({label:'处理 '+number,value:m.source==='待拍板'&&snap.inbox?.some(q=>q.sessionId===m.sessionId && q.callId===m.callId)?
          {a:'question',s:m.sessionId,c:m.callId}:{a:'pendingDetail',s:m.sessionId}})
        return
      }
      buttons.push({label:(closed?'恢复':review?'✓ 验收':'✓ 完成')+' '+number,value:{a:'check',kind,id:m.id,done:!closed}})
    })
    for (const group of groups.values()) parts.push(group.join('\n'))
    if (!parts.length) parts.push('暂无记录')
    parts.push('发送「'+(review?'待验收':'待办')+' 内容」添加事项。')
    if (review) parts.push('旧汇总记录可在总管家面板的「清理旧汇总待验收」中预览、选择归档或恢复；归档记录不算已验收。')
    if (start) buttons.push({label:'上一页',value:{a:'memo',kind,offset:start-5,closed}})
    if (start+5<items.length) buttons.push({label:'下一页',value:{a:'memo',kind,offset:start+5,closed}})
    buttons.push({label:closed?'回到清单':review?'已验收':'已完成',value:{a:'memo',kind,closed:!closed}},
      {label:'添加事项',value:{a:'compose',kind}},{label:'返回面板',value:{a:'panel'}})
    const cards = buildCards({title:title+' · '+items.length,template:review?'orange':'green',parts,buttons})
    for (const element of cards[0].elements.slice(0,groups.size)) element.fold = true
    return cards
  }

  async function compose(chatId,kind) {
    const label = kind==='review'?'待验收':kind==='todo'?'待办':'管家指令'
    const tip = kind==='chat'?'填写指令，或输入「排班 YYYY-MM-DD HH:mm 指令」预约。':'每次填写一个事项。'
    const button = { tag:'button',name:'submit',type:'primary',form_action_type:'submit',
      text:{tag:'plain_text',content:kind==='chat'?'交给管家':'添加'+label},
      behaviors:[{type:'callback',value:{a:'submit',kind,nonce:randomBytes(12).toString('hex')}}] }
    const card = {schema:'2.0',header:{title:{tag:'plain_text',content:label},template:'blue'},
      body:{elements:[{tag:'markdown',content:tip},{tag:'form',name:'steward',elements:[
        {tag:'input',name:'instruction',required:true,placeholder:{tag:'plain_text',content:'填写'+label}},button,
      ]}]}}
    try { await sendRaw(await withClient(),chatId,'interactive',JSON.stringify(card)) }
    catch { await sendText(chatId,kind==='chat'?'请直接发消息给管家，或发送「排班 YYYY-MM-DD HH:mm 指令」。':'请发送「'+label+' 内容」添加事项。') }
  }

  async function handleMenu(data,gen) {
    const cfg = settingsOf()
    if (!isCurrent(gen) || !cfg.boundOpenId || data?.operator?.operator_id?.open_id !== cfg.boundOpenId || !cfg.boundChatId) return
    const menus = new Map([
      ['steward_panel',{a:'panel'}],['steward_todo',{a:'memo',kind:'todo'}],
      ['steward_review',{a:'memo',kind:'review'}],['steward_overview',{a:'overview'}],
      ['steward_timeline',{a:'history'}],['steward_agenda',{a:'agenda'}],
    ])
    const value = menus.get(data.event_key)
    if (value) await processAction(value,{chatId:cfg.boundChatId,openId:cfg.boundOpenId})
  }

  async function pushOverview() {
    const cfg = settingsOf()
    if (!cfg.boundOpenId || !cfg.boundChatId) throw new Error('请先与飞书机器人私聊并绑定')
    return sendOverview(cfg.boundChatId)
  }

  async function renderPanelCards() {
    const snap = await callOp('snapshot', {})
    const rows = workRows(snap)
    const working = rows.filter(row => row.status === 'working').length
    const needsYou = rows.filter(row => row.status === 'needs-you').length
    const parts = ['**在跑 ' + working + '　待拍板 ' + needsYou + '　常用 ' + rows.length + '**\n直接发消息即可与总管家对话。']
    for (const kind of ['todo','review']) {
      const open = (snap.memos || []).filter(m=>m.kind===kind && !m.doneAt).sort(byTag)
      parts.push('**'+(kind==='todo'?'待办':'待验收')+' · '+open.length+'**\n'+
        (open.map(m=>'□ '+tagged(m.tag,formatReplyText(m.text))).join('\n') || '暂无'))
    }
    const incidents=(snap.jobs||[]).filter(j=>j.patrolStatus && j.patrolStatus!=='recovered')
    if (incidents.length) parts.push('**巡查待处理 · '+incidents.length+'**\n'+incidents.map(j=>'· '+formatReplyText(j.text)+'：'+formatReplyText(j.note)).join('\n'))
    const next = snap.jobs?.find(j => j.status === 'planned')
    if (next) parts.push('**下一项 · ' + formatTime(next.at) + '**\n' + formatReplyText(next.text))
    const outline = outlineBlock(snap.stewardOutline)
    if (outline) parts.push(outline)
    const summaryGlance=feishuSummaryGlance(snap.summary,snap.stewardId)
    if(summaryGlance)parts.push('**常用会话汇总**\n'+summaryGlance+'\n点「汇总」查看完整会话进展。')
    const listLines = ['**常用会话**']
    rows.forEach((row, index) => listLines.push(rowLine(row, index + 1)))
    parts.push(listLines.join('\n'))
    // 待你拍板明细（来自快照行 pendingItems）
    const pending = []
    for (const row of flattenRows(rows)) {
      for (const item of Array.isArray(row.pendingItems) ? row.pendingItems : []) {
        if (!item || typeof item !== 'object') continue
        const name = tagged(row.tag,row.display || row.alias || row.title || row.sessionId)
        if (item.kind === 'question') pending.push(`· ${name}：提问 ${item.text || item.header || ''}（callId ${item.callId}）`)
        else if (item.kind === 'action-card') pending.push(`· ${name}：行动卡 ${item.title || item.text || ''}（callId ${item.callId}）`)
      }
    }
    parts.splice(1, 0, pending.length > 0 ? `**待你拍板**\n${pending.join('\n')}` : '**待你拍板**\n暂无')
    parts.push('发送「帮助」查看全部指令。')
    const buttons = buildPanelButtons(rows, snap.stewardId, (snap.inbox || []).filter(q => !q.pending).length)
    const cards = buildCards({ title: '总管家面板', subtitle: null, template: 'blue', parts, buttons })
    const last = cards.at(-1)
    const actions = last.elements.filter(e=>e.tag==='action').flatMap(e=>e.actions)
    if (actions.length < buttons.length) {
      last.elements = last.elements.filter(e=>e.tag!=='action')
      cards.push(...buildCards({title:'管家操作',parts:['选择下方操作'],buttons}))
    }
    return cards.map(card => ({ ...card, _kind: 'panel' }))
  }

  function pageOf(rows, offset, a) {
    const start = Number.isSafeInteger(offset) && offset > 0 && offset < rows.length ? offset : 0
    const buttons = []
    if (start) buttons.push({ label:'上一页', value:{ a, offset:Math.max(0,start-6) } })
    if (start+6 < rows.length) buttons.push({ label:'下一页', value:{ a, offset:start+6 } })
    return { start, page: rows.slice(start,start+6), buttons }
  }

  const listScopes=new Map(), viewChoices=new Map()
  let latestList=null
  const scopeTtl=10*60*1000
  const privateView=ctx=>{
    const to=currentPrivateBinding()
    if(!samePrivateBinding(to)||!ctx||ctx.openId!==to.openId||ctx.chatId!==to.chatId)return null
    return to
  }
  const matchesScope=(entry,to,snap)=>entry&&samePrivateBinding(entry.to)&&entry.to.chatId===to.chatId&&entry.to.openId===to.openId&&entry.owner===snap.stewardId
  const scopeLive=(entry,to,snap)=>matchesScope(entry,to,snap)&&entry.until>Date.now()
  function rememberScope(map,entry){
    const now=Date.now()
    for(const [key,v] of map)if(v.until<=now)map.delete(key)
    while(map.size>=12)map.delete(map.keys().next().value)
    const key=randomBytes(6).toString('hex')
    const saved={...entry,until:now+scopeTtl,key}
    map.set(key,saved);return saved
  }
  async function sendViewCards(to,cards){
    if(!cards.length||!samePrivateBinding(to))return
    const client=await withClient()
    if(client&&samePrivateBinding(to))return sendCards(client,to.chatId,cards)
  }
  async function deliverView(to,id,full,snap){
    if(!samePrivateBinding(to))return
    snap=snap||await callOp('snapshot',{})
    if(!samePrivateBinding(to))return
    if(!targetsOf(snap.rows,snap.stewardId).some(e=>e.row.sessionId===id))
      return sendText(to.chatId,'该会话已不在可查看范围。发送「列表」查看当前常用会话。')
    const cards=await renderDetailCards(id,{snapshot:snap,full:full===true})
    return sendViewCards(to,cards)
  }
  const shortLabel=(s,n=82)=>Array.from(String(s||'').replace(/[\r\n\t]/g,' ').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'')).slice(0,n).join('')
  const choiceName=e=>shortLabel(e.row.alias||e.row.title||e.row.display||e.row.label||'未命名会话')
  const choiceHint=e=>shortLabel(e.parent?'子会话 · '+(e.parent.display||e.parent.alias||e.parent.title||'上级会话'):e.row.tag||'常用会话',36)
  async function askWhichView(to,snap,entries,full){
    // Limit candidates and give distinct fingerprints when visible labels are identical.
    if(entries.length>18)return sendText(to.chatId,'有 '+entries.length+' 个匹配。没有打开任何会话，请补充名称关键词、标签或完整会话 ID。')
    const saved=rememberScope(viewChoices,{to,owner:snap.stewardId,ids:entries.map(e=>e.row.sessionId),names:entries.map(choiceName),hints:entries.map(choiceHint),full})
    return showViewChoices(to,saved,0)
  }
  async function showViewChoices(to,saved,offset){
    if(!samePrivateBinding(to))return
    const start=Number.isSafeInteger(offset)&&offset>=0&&offset%4===0&&offset<saved.ids.length?offset:0
    const subset=saved.ids.slice(start,start+4)
    const lines=subset.map((id,i)=>{
      const n=start+i
      return (n+1)+'. '+saved.names[n]+' · '+saved.hints[n]+' · '+shortLabel(id.slice(-8),10)
    })
    const buttons=subset.map((_,i)=>({label:'查看 '+(start+i+1),value:{a:'viewPick',key:saved.key,n:start+i+1}}))
    if(start)buttons.push({label:'上页候选',value:{a:'viewChoices',key:saved.key,offset:start-4}})
    if(start+4<saved.ids.length)buttons.push({label:'下页候选',value:{a:'viewChoices',key:saved.key,offset:start+4}})
    const cards=buildCards({title:'匹配到多个会话，你想看哪一个？',template:'blue',
      parts:[lines.join('\n'),'点数字，或发送「看 选择 '+saved.key+' '+(start+1)+'」。选择 10 分钟有效。'],buttons})
    // Candidate labels are not markup.
    for(const card of cards)for(let i=0;i<card.elements.length;i++)if(card.elements[i].tag==='markdown'){
      card.elements[i]={tag:'div',text:{tag:'plain_text',content:card.elements[i].content}}
    }
    return sendViewCards(to,cards)
  }
  async function selectView(ctx,key,index,offset){
    const to=privateView(ctx);if(!to)return
    const saved=viewChoices.get(key),snap=await callOp('snapshot',{})
    if(!samePrivateBinding(to))return
    if(!scopeLive(saved,to,snap))return sendText(to.chatId,'会话选项已过期。请重新发送「看 <关键词>」。')
    if(offset!==undefined){
      const current=new Set(targetsOf(snap.rows,snap.stewardId).map(e=>e.row.sessionId))
      if(saved.ids.some(id=>!current.has(id)))return sendText(to.chatId,'会话范围已变化。请重新发送「看 <关键词>」。')
      return showViewChoices(to,saved,offset)
    }
    const id=Number.isSafeInteger(index)&&index>0?saved.ids[index-1]:null
    if(!id)return sendText(to.chatId,'这个选项编号不存在。')
    return deliverView(to,id,saved.full,snap)
  }

  async function renderListCards(offset,to,key) {
    const snap = await callOp('snapshot', {})
    if(!samePrivateBinding(to))return []
    const rows = workRows(snap), byId=new Map(rows.map(row=>[row.sessionId,row]))
    const old=listScopes.get(key)
    if(key&&!scopeLive(old,to,snap))return buildCards({title:'列表已过期',parts:['发送「列表」刷新会话和序号。']})
    const saved=old||rememberScope(listScopes,{to,owner:snap.stewardId,ids:rows.map(r=>r.sessionId)})
    const { start, page, buttons } = pageOf(saved.ids, offset, 'list')
    latestList=saved
    for(const b of buttons)b.value.key=saved.key
    const lines = ['**常用会话 · ' + saved.ids.length + '**']
    page.forEach((id, index) => {const n=start+index+1,row=byId.get(id);lines.push(row?rowLine(row,n):n+'. 已不在当前常用范围')})
    if (saved.ids.length === 0) lines.push('常用名单还是空的。')
    lines.push('发送「看 <序号、名称或描述>」查看详情。序号沿用这份列表，10 分钟有效。')
    return buildCards({ title: '常用会话', template: 'blue', parts: lines, buttons: [...buttons, { label: '刷新面板', style: 'primary', value: { a: 'panel' } }, { label: '汇总', value: { a: 'summary' } }] })
  }

  async function renderOutlineCards() {
    const snap = await callOp('snapshot', {})
    const outline = outlineBlock(snap.stewardOutline)
    return buildCards({ title: '项目提纲', template: 'blue', parts: [outline !== '' ? outline : '还没有生成项目提纲。'], buttons: [{ label: '刷新面板', value: { a: 'panel' } }] })
  }

  async function renderDetailCards(sessionId, { snapshot, full=false } = {}) {
    const snap = snapshot || await callOp('snapshot', {})
    const rows = Array.isArray(snap.rows) ? snap.rows : []
    const row = targetsOf(rows,snap.stewardId).find(e=>e.row.sessionId===sessionId)?.row
    const detail = await callOp('detail', {sessionId,recentChat:true,includeTools:false})
    const name = [row?.alias,row?.title,row?.display,row?.label].find(v=>v && v!==sessionId) || '未命名会话'
    const parts = renderDetailParts(detail, { name:tagged(row?.tag,name), outline: detail.outline })
    if(full)parts.unshift('飞书只展示最近 5 条助手回复及对应上文，工具细节请打开总管家完整面板。')
    const buttons = buildDetailButtons({ sessionId, attention: [] })
    if(snap.inbox?.length) buttons.unshift({label:'查看待答',value:{a:'inbox'}})
    return buildCards({ title: `会话：${name}`.slice(0, 60), template: 'blue', parts, buttons })
  }

  // ── 入站处理 ──

  function isCurrent(gen) {
    return !disposed && runtime !== null && runtime.generation === gen
  }

  async function deliverCards(chatId, cards) {
    const client = await withClient()
    if (!client) throw new Error('飞书未连接，无法发送消息')
    return sendCards(client, chatId, cards)
  }

  const imageInbound=privateImageHandler({
    images:deps.images,settings:()=>ledger.snapshot().settings,client:withClient,live:isCurrent,
    snapshot:()=>callOp('snapshot',{}),
    reply:async (to,text,valid)=>{const c=await withClient();if(c&&valid())await sendRaw(c,to,'text',JSON.stringify({text}),{receiveIdType:'open_id'})},
    watchRequest:(sid,id,to,caption,source)=>{if(caption)deps.orchestration?.remember(id,{text:caption,sourceId:'feishu-image:'+source,to});relayStewardId=sid;pruneRelays(Date.now());replyRelays.set(id,{chatId:to.chatId,privateImageTo:to,at:Date.now(),active:false,assistant:''})}
  })
  const received = new Map()
  function seenMessage(id){
    if(!id)return false
    const now=Date.now()
    for(const [key,expiry] of received)if(expiry<now)received.delete(key)
    if(received.has(id))return true
    while(received.size>=4096)received.delete(received.keys().next().value)
    received.set(id,now+600000)
    return false
  }
  const wsIngress=Symbol('Feishu SDK long-connection ingress')
  async function panelOverviewCounts(allowedIds){
      const allowed=new Set(allowedIds), snap=await callOp('snapshot',{})
      const rows=workRows(snap).filter(r=>allowed.has(r.sessionId))
      return {total:rows.length,working:rows.filter(r=>r.status==='working').length,
        attention:rows.filter(r=>r.status==='needs-you'||r.pendingInput?.length>0).length,idle:rows.filter(r=>r.status==='idle').length}
  }
  async function sendPanelOverview(to,png,check,uuid,delivery){
      const valid=()=>samePrivateBinding(to)&&check()
      if(!valid())return 'scope'
      if(!Buffer.isBuffer(png)||png.length>MAX_IMAGE_BYTES||png.length<24||png.readUInt32BE(0)!==0x89504e47)return 'rejected'
      const client=delivery?.client??await withClient();if(!valid())return 'scope';if(!client)return 'unavailable'
      let upload
      try{upload=await client.im.image.create({data:{image_type:'message',image:png}})}catch{return 'unavailable'}
      const key=upload?.image_key??upload?.data?.image_key
      if(upload?.code!==undefined&&upload.code!==0||typeof key!=='string'||!key||key.length>256)return 'rejected'
      if(!valid())return 'scope'
      try{
        const res=await client.im.message.create({params:{receive_id_type:delivery?.receiveIdType??'open_id'},data:{receive_id:delivery?.receiveIdType==='chat_id'?to.chatId:to.openId,msg_type:'image',content:JSON.stringify({image_key:key}),uuid}})
        return res?.code===0&&validReceiptId(res.data?.message_id)?'sent':typeof res?.code==='number'&&res.code!==0?'rejected':'unknown'
      }catch{return 'unknown'} // Indeterminate on the wire; no card or text fallback.
  }

  // A real long-connection owner's fresh one-to-one request is the authorization here.
  // This function is intentionally not an RPC, card action, model tool or exported gateway method.
  async function sendRequestedOwnerOverview(data,gen,source){
    const message=data.message
    if(source!==wsIngress||!isCurrent(gen)||liveConnection()!=='connected'||
       data.schema!=='2.0'||data.event_type!=='im.message.receive_v1'||data.app_id!==runtime.appId||
       data.sender?.sender_type!=='user'||message.chat_type!=='p2p'||!textRequestsOwnerOverview(message))return
    const to=currentPrivateBinding(),rt=runtime,owner=ledger.snapshot().settings.stewardId
    if(!owner||!to.boundAt||!['feishu','lark'].includes(to.domain)||to.appId!==rt.appId||to.domain!==rt.domain||
       to.openId!==data.sender.sender_id?.open_id||to.chatId!==message.chat_id)return
    const ticket=ownerOverviewTicket(message,to.appId,to.domain)
    if(!ticket)return
    const isBound=()=>isCurrent(gen)&&runtime===rt&&liveConnection()==='connected'&&samePrivateBinding(to)&&
      Date.now()<ticket.expires&&ledger.snapshot().settings.stewardId===owner
    const allowedScope=()=>{
      try{
        const ctx=getCtx()
        if(!ctx||!isBound())return null
        const canRead=ctx.get?.('remoteAccess')
        if(canRead&&canRead.allows({kind:'session',id:owner})!==true)return null
        return Object.keys(ledger.snapshot().watch||{}).filter(id=>!canRead||canRead.allows({kind:'session',id})===true).sort()
      }catch{return null}
    }
    const ids=allowedScope()
    if(!ids)return
    const scope=JSON.stringify(ids),stillValid=()=>{
      const current=allowedScope()
      return current!==null&&scope===JSON.stringify(current)
    }
    if(activeOverviewTickets(ledger.snapshot().ownerOverviewTickets).some(r=>r.key===ticket.key))return
    // Claim durably before any outbound work, including status notifications. Never evict a fresh claim.
    try{if(!await ledger.mutate(s=>stillValid()&&claimOwnerOverview(s,ticket)))return}catch{return}
    let outcome='scope'
    if(stillValid()){
      try{
        const counts=await panelOverviewCounts(ids)
        if(stillValid())outcome=await sendPanelOverview(to,overviewPng(counts),stillValid,ticket.key.slice(0,32),
          {client:rt.client,receiveIdType:'chat_id'})
      }catch{outcome='unavailable'}
    }
    // Fixed non-sensitive failure copy; never an alternative report, image, target or automatic retry.
    const notice=outcome==='unknown'?'无法确认总览图是否已送达。未自动补发，请先查看当前私聊。':
      outcome==='rejected'?'飞书未接受统计总览图，没有补发。':
      outcome==='unavailable'?'没能生成或上传统计总览图，没有发送图片。':''
    if(notice&&stillValid()){
      try{await sendRaw(rt.client,to.chatId,'text',JSON.stringify({text:notice}),{uuid:ticket.key.slice(32)})}catch{ /* no retry */ }
    }
    try{await ledger.audit({action:'feishu.owner-overview',target:'已绑定的飞书私聊',after:{state:outcome},confirmation:'verified-private-owner-message'})}catch{ /* delivery is not retried */ }
  }

  async function handleInbound(data, gen, source) {
    if (!isCurrent(gen)) return
    const openId = String(data?.sender?.sender_id?.open_id ?? '').trim()
    const message = data?.message
    if (openId === '' || !message) return
    if (String(data?.sender?.sender_type ?? '').toLowerCase() === 'app') return
    // A match, even from an untrusted event shape or wrong chat, must not fall
    // through to legacy DM migration, report handlers or the model.
    if(isOwnerOverviewPhrase(extractMessageText(message)))return sendRequestedOwnerOverview(data,gen,source)
    const chatId = String(message.chat_id ?? '').trim()
    const chatType = String(message.chat_type ?? '').trim()
    const botOpenId = runtime?.bot?.openId ?? ''
    if (chatType === 'group') {
      const mentions = Array.isArray(message.mentions) ? message.mentions : []
      const addressed = mentions.some((item) => String(item?.id?.open_id ?? item?.id?.openId ?? '') === botOpenId)
      if (!addressed) return
    }
    const worklogMessage=extractWorklogMessage(message)
    const text = worklogMessage?.text??extractMessageText(message)
    if(await imageInbound(data,gen,text))return
    if (text === '') return
    const cfg = settingsOf()
    const parsed = parseCommand(text)

    // 绑定飞书是私有控制面。已绑定用户在群里 @ 也不读资料、不执行动作、
    // 不把普通对话传给总管家。群里最多给不含任何私有资料的提示。
    if(chatType!=='p2p'){
      if(chatType!=='group'||!chatId||parsed.cmd==='supervisor.models')return
      if((cfg.boundOpenId&&openId===cfg.boundOpenId)||(!cfg.boundOpenId&&['bind','help'].includes(parsed.cmd))){
        if(message.message_id&&seenMessage('group:'+message.message_id))return
        await sendText(chatId,'请在飞书私聊机器人查看或操作总管家。').catch(()=>{})
      }
      return
    }
    if(!chatId)return

    // 未绑定：只接受绑定码
    if (!cfg.boundOpenId) {
      if (parsed.cmd === 'bind') {
        const active = activeBindCode()
        const code = String(parsed.args[0] ?? '').toUpperCase()
        if (active && code === active.code) {
          const bound = await bindOwner({ openId, chatId })
          if (!bound.ok) {
            await sendText(chatId, bound.message).catch(() => {})
            return
          }
          bindCode = null
          await writeSettings({ boundChatId: chatId })
          await ledger.audit({ action: 'feishu-bind', target: openId, after: { chatId }, confirmation: 'once' })
          await sendText(chatId, '绑定成功。以后只有你可以通过飞书操作这个面板。发送「面板」或「帮助」开始。').catch(() => {})
          return
        }
        await sendText(chatId, '绑定码无效或已过期，请回到面板重新生成。').catch(() => {})
        return
      }
      await sendText(chatId, '这个机器人还没有绑定。请在总管家面板的「分享 → 飞书机器人」里生成绑定码，然后在飞书里发送：绑定 <绑定码>').catch(() => {})
      return
    }
    // 已绑定：只认绑定的 open_id
    if (openId !== cfg.boundOpenId) return
    if(message.message_id&&seenMessage('dm:'+message.message_id))return
    // Weekly work never establishes or repairs a binding: require the current explicit private chat.
    if(parsed.cmd==='worklog'&&(chatId!==cfg.boundChatId||!cfg.boundAt))return
    // 只允许真实私聊同步 chatId。续读仍要求创建时的原 app / 会话 / 绑定代次。
    if (chatId !== cfg.boundChatId) {
      try { await writeSettings({ boundChatId: chatId }) } catch { return }
    }
    if (text.startsWith('续读 ')) {
      const [id,num,...tail]=text.slice(3).trim().split(/\s+/)
      if(tail.length)return
      const item=pages.get(id),to=currentPrivateBinding()
      if(!samePrivateBinding(to)||to.chatId!==chatId||to.openId!==openId)return
      if(item?.summaryReport||num!==undefined){
        return viewSummaryPage(id,num===undefined?0:/^[1-9]\d{0,4}$/.test(num)?Number(num)-1:-1,to)
      }
      if(!item?.text||(item.guard&&!item.guard())||!samePrivateBinding(item.scope)||item.expires<Date.now())return sendText(chatId,'续读已过期，请重新请求。')
      const client=await withClient()
      const guard=()=>samePrivateBinding(item.scope)&&(!item.guard||item.guard())
      if(client&&guard())return sendPlainPage(client,openId,item.text,{receiveIdType:'open_id',guard},item.start)
      return
    }
    const started=performance.now(), created=Number(message.create_time), lag=Date.now()-created
    if(created>0 && lag>=0 && lag<86400000)deps.perfStats?.note('feishuArrivalLag',lag)
    try{await runCommand(parsed, { openId, chatId, chatType, messageId: message.message_id, worklogVerbatimSafe:worklogMessage?.verbatimSafe===true })}
    finally{deps.perfStats?.note('feishuHandler',performance.now()-started)}
  }

  const callWorklog=(op,body,to,id)=>callOp('worklog.'+op,body,{privateOwner:to,worklogDm:true,routingId:id})
  async function sendWorklog(to,card,text){
    if(!samePrivateBinding(to))return
    const client=await withClient().catch(()=>null)
    if(!client||!samePrivateBinding(to))return
    if(card){
      const content=JSON.stringify(card)
      if(Buffer.byteLength(JSON.stringify({receive_id:to.chatId,msg_type:'interactive',content}))<=MAX_CARD_BYTES){
        try{
          const id=await sendRaw(client,to.chatId,'interactive',content)
          if(!id)logger?.warn?.('steward: worklog card receipt unknown; not resent')
          return
        }catch(err){
          if(!feishuCardRejected(err)){logger?.warn?.('steward: worklog card receipt unknown; not resent');return}
        }
      }
      // No truncation or text confirmation fallback when the owner could not see the full diff.
      text='飞书未能显示完整工作记录卡片。这次不提供确认入口。请在本机日程 → 本周工作查看或操作。'
    }
    if(samePrivateBinding(to)){
      try{await sendRaw(client,to.chatId,'text',JSON.stringify({text}))}
      catch{logger?.warn?.('steward: worklog text receipt unknown; not resent')}
    }
  }
  async function getWorklogPage(to,key,page=0,id,revision){
    const value=await callWorklog('get',{key,page},to)
    if(!samePrivateBinding(to))return
    if(id&&value.revision!==revision)return sendWorklog(to,null,'这周已有更新，请发送「本周记录：查看」重新打开。')
    const pageId=id??(value.pages>1?remember({worklogWeek:value.key,worklogRevision:value.revision}):undefined)
    return sendWorklog(to,worklogWeekCard(value,pageId))
  }
  async function worklogAction(value,ctx){
    if(!ctx.privateContext||!deps.worklog)return
    const to=currentPrivateBinding()
    if(to.openId!==ctx.openId||to.chatId!==ctx.chatId||!samePrivateBinding(to))return
    try{
      if(value.a==='worklogPage'){
        const p=typeof value.id==='string'?pages.get(value.id):null
        if(!p?.worklogWeek||!samePrivateBinding(p.scope)||p.expires<Date.now())return sendWorklog(to,null,'工作记录页已过期，请重新查看。')
        await getWorklogPage(to,p.worklogWeek,value.page,value.id,p.worklogRevision)
      }else if(typeof value.apply==='boolean'){
        const result=await callWorklog(value.apply?'apply':'reject',{id:value.id},to)
        await sendWorklog(to,null,result.replayed?'这份提案已处理过，没有重复操作。':result.message)
      }
    }catch(err){await sendWorklog(to,null,err?.message||'没有处理此提案，请在本机检查。')}
  }

  async function runCommand(parsed, ctx) {
    const { chatId } = ctx
    const reply = async (text) => {
      try { await sendText(chatId, text) } catch (err) {
        logger?.warn?.(`[dsh-steward] 飞书回复发送失败：${cleanError(err)}`)
      }
    }
    const privateRecipient=()=>{const c=settingsOf();return ctx.chatType==='p2p'&&ctx.openId===c.boundOpenId&&chatId===c.boundChatId?{openId:c.boundOpenId,chatId,appId:c.appId,boundAt:c.boundAt}:null}
    const reportRequest=(s,text)=>{
      const to=privateRecipient(), q=parseReport(text)
      if(q.query){
        if(!to||!deps.reports?.prepare)throw Error('请在已绑定的飞书私聊使用报告检索')
        return deps.reports.prepare(s,text,to,ctx.messageId)
      }
      if(!to||!deps.reports)return {text}
      const requestId=deps.reports.issue(s,{to,expected:q.expected})
      if(!requestId&&q.expected)throw Error('不能授权此会话交付报告')
      return {...q,requestId}
    }
    const forwardToSteward = async (text, { mode = 'queue' } = {}) => {
      const value = String(text ?? '').trim()
      if (value === '') return
      const snap = deps.getStewardId?{stewardId:deps.getStewardId()}:await callOp('snapshot', {})
      const stewardId = typeof snap?.stewardId === 'string' && snap.stewardId.trim() !== '' ? snap.stewardId.trim() : ''
      if (stewardId === '') {
        await reply('还没有指定总管家，无法转交消息。请先在面板里指定一个会话做总管家。')
        return
      }
      const stewardRow = (Array.isArray(snap?.rows) ? snap.rows : []).find((row) => row.sessionId === stewardId) || null
      // Inspect only the steward, never wait for a full panel snapshot to acknowledge text.
      const currentOwner=privateRecipient()
      const controller=deps.getStewardId&&currentOwner&&mode==='queue'?getCtx()?.get?.('sessionController'):null
      const busyState=controller?.state?readReplyState('feishuBusy:'+stewardId,s=>controller.state({sessionId:stewardId},s),180)
        :Promise.resolve({value:{running:stewardRow?.running===true||stewardRow?.status==='working'}})
      relayStewardId = stewardId
      const request=reportRequest(stewardId,value),delivery=request?.then?await request:request
      const requestId = delivery.requestId || (ctx.messageId ? 'steward-feishu-'+ctx.messageId : `steward-feishu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
      pruneRelays(Date.now())
      const relayEntry={chatId,ownerBinding:currentOwner,at:Date.now(),active:false,assistant:''}
      replyRelays.set(requestId,relayEntry)
      try {
        const result=await callOp('ask', { sessionId: stewardId, text: delivery.text, mode, requestId },{privateOwner:currentOwner,routingId:ctx.messageId?'feishu:'+ctx.messageId:requestId,explicitReport:!!(delivery.expected||delivery.query)})
        if(result?.delegation||result?.statusReply){
          if(result.status!=='reserved')deps.reports?.drop?.(delivery.requestId)
          replyRelays.delete(requestId)
          if(Array.isArray(result.taskHistory)){
            const guard=()=>samePrivateBinding(currentOwner)&&(!deps.getStewardId||deps.getStewardId()===stewardId)
            if(!guard())return
            const client=await withClient()
            if(client&&guard())await sendCards(client,chatId,taskHistoryCards(result.taskHistory),{guard})
            return
          }
          await reply(result.message);return
        }
      } catch (err) {
        replyRelays.delete(requestId)
        await reply(`发送失败：${cleanError(err)}`)
        return
      }
      const busy=(await busyState).value?.running===true
      // 仅在宿主接受后回应，旧 SDK 或未授权时回退到文字。
      let reacted = false
      try {
        const api = currentClient()?.im?.messageReaction
        if (api?.create && ctx.messageId) {
          const result = await api.create({
            path: { message_id: ctx.messageId },
            data: { reaction_type: { emoji_type: 'OK' } },
          })
          reacted = result?.code === 0 || Boolean(result?.data?.reaction_id)
        }
      } catch { /* 文字兜底 */ }
      // A slow busy probe or reaction acknowledgement can outlive this turn.
      // Never publish a queued/processing claim once the RPC is active or settled.
      const queued=()=>replyRelays.get(requestId)===relayEntry&&!relayEntry.active&&(!currentOwner||samePrivateBinding(currentOwner))
      const ack=mode==='queue'&&busy?'总管家正在忙，消息已排队；要插队请发送：插队 <内容>':!reacted?'👌 总管家已接收，正在处理。':''
      if(ack&&queued()){
        const flight=(async()=>{const client=await withClient();if(client&&queued())await sendPlainPage(client,chatId,ack,undefined,0)})()
        ingressAcks.set(requestId,flight)
        try{await flight}catch(err){logger?.warn?.('飞书入站确认失败：'+cleanError(err))}
        finally{if(ingressAcks.get(requestId)===flight)ingressAcks.delete(requestId)}
      }
    }
    try {
      switch (parsed.cmd) {
        case 'worklog': {
          const recipient=privateRecipient(),to=recipient&&{...recipient,domain:settingsOf().domain}
          if(!to||!samePrivateBinding(to))return
          const arg=parsed.args[0]
          if(!deps.worklog)return sendWorklog(to,null,'本周工作暂不可用。')
          if(!arg.instruction&&!arg.key)return sendWorklog(to,null,WORKLOG_HELP)
          if(requestsVerbatim(arg.instruction)&&!ctx.worklogVerbatimSafe)
            return sendWorklog(to,null,'这条飞书消息包含富文本或无法确认原始字符。请用纯文本重发逐字正文；没有改写或保存。')
          try{
            if(!arg.instruction||isWorklogView(arg.instruction))return await getWorklogPage(to,arg.key)
            if(typeof ctx.messageId!=='string'||ctx.messageId.length===0)return sendWorklog(to,null,'未收到有效消息编号。请重新发送；没有修改记录。')
            const ticket=await callWorklog('propose',arg,to,'feishu-worklog:'+ctx.messageId)
            if(ticket.replayed)return
            const ack=sendWorklog(to,null,ticket.message)
            void deps.worklog.settled(ticket.id).then(async()=>{
              await ack
              if(!samePrivateBinding(to))return
              const result=await callWorklog('inspect',{id:ticket.id},to)
              if(result.state==='pending')await sendWorklog(to,worklogProposalCard(result))
              else if(result.message)await sendWorklog(to,null,result.message)
            }).catch(()=>{}) // Stale binding, restart or expired request: don't send private content.
          }catch(e){
            const labels={progress:'推进',blocked:'阻塞',next:'下一步'}
            const choices=e?.details?.matches?.map((r,i)=>(i+1)+'. '+labels[r.section]+'：'+r.excerpt).join('\n')
            await sendWorklog(to,null,e.message+(choices?'\n'+choices:'')+(e?.details?.more?'\n还有更多，请缩小范围。':''))
          }
          return
        }
        case 'supervisor.models': {
          if(!privateRecipient()||!deps.models)return
          const result=await deps.models.command(parsed.args[0],privateRecipient());await reply(result.message);return
        }
        case 'chat':
          await forwardToSteward(parsed.args[0] ?? '')
          return
        case 'steer': {
          const value = String(parsed.args[0] ?? '').trim()
          if (value === '') { await reply('格式：插队 <内容>'); return }
          await forwardToSteward(value, { mode: 'steer' })
          return
        }
        case 'memo': {
          const [kind,text] = parsed.args
          if (text) await callOp('memo',{action:'add',kind,text})
          await deliverCards(chatId,await memoCards(kind))
          return
        }
        case 'agenda': {
          const [arg, head] = parsed.args
          if (arg) {
            const m = arg.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d)\s+([\s\S]+)$/)
            const at = m && new Date(m[1] + 'T' + m[2])
            if (head !== '排班' || !m || !Number.isFinite(+at) || formatTime(+at) !== (Number(m[1].slice(5,7)) + '-' + m[1].slice(-2) + ' ' + m[2])) {
              await reply('格式：排班 YYYY-MM-DD HH:mm 指令（宿主当地时间）')
              return
            }
            const to=privateRecipient()
            if(!to||!samePrivateBinding(to)){await reply('请在已绑定的飞书私聊管理排班。');return}
            await callOp('plan', { action: 'add', text: m[3], at: +at }, {privateOwner:to})
            await reply('已排班 · ' + formatTime(+at))
          }
          await deliverCards(chatId, await agendaCards(head === '时间线'))
          return
        }
        case 'testQuestion':
          await callOp('question.test',{})
          return
        case 'inbox':
          await processAction({a:'inbox'},ctx)
          return
        case 'help':
          await reply(FEISHU_HELP)
          return
        case 'panel':
          await deliverCards(chatId, await renderPanelCards())
          return
        case 'list':
          {const to=privateView(ctx);if(to)await sendViewCards(to,await renderListCards(0,to))}
          return
        case 'summary':
          await sendSavedSummary(privateRecipient())
          return
        case 'summary.generate': {
          const to=privateRecipient();if(!to){await reply('请在已绑定的飞书私聊生成汇总。');return}
          const ticket=await callOp('summary.enqueue',{force:parsed.force===true},{privateOwner:to})
          await reply(ticket.message)
          return
        }
        case 'outline':
          await deliverCards(chatId, await renderOutlineCards())
          return
        case 'overview':
          await sendOverview(chatId)
          return
        case 'view': {
          const to=privateView(ctx);if(!to)return
          const arg=String(parsed.args[0]||'').trim(),pick=/^选择\s+([a-f0-9]{12})\s+([1-9]\d?)$/.exec(arg)
          if(pick)return selectView(ctx,pick[1],Number(pick[2]))
          if(!arg)return reply('发「看 <列表序号、名称、完整 ID 或描述>」，例如「看 7」或「看负责排版验收的助手」。')
          const snap=await callOp('snapshot',{})
          if(!samePrivateBinding(to))return
          if(ordinalOf(arg)!==null&&latestList&&samePrivateBinding(latestList.to)&&!scopeLive(latestList,to,snap))
            return reply('上次列表的序号已过期。请先发送「列表」刷新。')
          const numbers=scopeLive(latestList,to,snap)?latestList.ids:workRows(snap).map(r=>r.sessionId)
          const result=resolveView(targetsOf(snap.rows,snap.stewardId),arg,{numbers,receipts:deps.images?.recentAccepted?.(to)})
          if(result.mode==='one')return deliverView(to,result.entry.row.sessionId,parsed.full,snap)
          if(result.mode==='many')return askWhichView(to,snap,result.entries,parsed.full===true)
          if(result.reason==='images')return reply('没有找到符合描述且有近期接收图片回执的会话。可以换个描述，或直接发会话名称。')
          return reply(result.reason==='ordinal'?'这个序号不在当前常用列表。发送「列表」刷新。':'找不到可查看且匹配的会话。可换个关键词、完整名称，或发送「列表」查看范围。')
        }
        case 'ask': {
          const [sessionArg, message] = parsed.args
          const snap = await callOp('snapshot', {})
          const row = resolveSessionArg(workRows(snap), sessionArg)
          if (!row) { await reply('找不到这个会话。格式：问 <会话> <内容>'); return }
          if (!message || message.trim() === '') { await reply('格式：问 <会话> <内容>'); return }
          const request=reportRequest(row.sessionId,message),delivery=request?.then?await request:request
          const result=await callOp('ask', { sessionId: row.sessionId, text: delivery.text, mode: 'queue', ...(delivery.requestId?{requestId:delivery.requestId}:{}) },{privateOwner:privateRecipient(),routingId:ctx.messageId?'feishu:'+ctx.messageId:''})
          if(result?.delegation||result?.statusReply){await reply(result.message);return}
          await reply(`已发送给 ${row.display || row.sessionId}。`)
          return
        }
        case 'answer': {
          const [sessionArg, callId, answerText] = parsed.args
          const snap = await callOp('snapshot', {})
          const row = snap.inbox?.find(q=>q.sessionId===sessionArg && q.callId===callId) || resolveSessionArg(workRows(snap), sessionArg)
          if (!row) { await reply('找不到这个会话。格式：答 <会话> <callId> <答案>'); return }
          if (!callId || !answerText) { await reply('格式：答 <会话> <callId> <答案>'); return }
          const detail = row.questions ? {attention:[row]} : await callOp('detail', { sessionId: row.sessionId, turns: 1, includeTools: false })
          const answers = buildAnswersFromText(detail.attention, callId, answerText)
          if (!answers) { await reply('找不到这个提问，或这个提问已经不在挂起状态。'); return }
          await submitAnswer({ sessionId: row.sessionId, callId, answers, chatId })
          if(!deps.managedQuestions) await deliverCards(chatId, await renderDetailCards(row.sessionId, { turns: 5 }))
          return
        }
        case 'decide': {
          const [sessionArg, callId, verbArg] = parsed.args
          const snap = await callOp('snapshot', {})
          const row = resolveSessionArg(workRows(snap), sessionArg)
          if (!row) { await reply('找不到这个会话。格式：按 <会话> <callId> [动作名]'); return }
          if (!callId) { await reply('格式：按 <会话> <callId> [动作名]'); return }
          let verb = String(verbArg ?? '').trim()
          if (verb === '') {
            const detail = await callOp('detail', { sessionId: row.sessionId, turns: 1, includeTools: false })
            const hit = (Array.isArray(detail.attention) ? detail.attention : []).find((item) => item?.kind === 'action-card' && item.callId === callId)
            verb = String(hit?.action ?? '').trim()
          }
          if (verb === '') { await reply('这张行动卡没有动作名，请写明：按 <会话> <callId> <动作名>'); return }
          const result = await callOp('decide', { sessionId: row.sessionId, callId, verb })
          await reply(`行动卡结果：${result?.status ?? 'unknown'}${result?.message ? `（${result.message}）` : ''}`)
          return
        }
        case 'model': {
          const snap = await callOp('snapshot', {})
          const candidates=workRows(snap)
          const joined=parsed.args.join(' ')
          const args=joined.split(/\s+/)
          const match=flattenRows(candidates).flatMap(r=>[r.display,r.title,r.alias]).filter(n=>n && (joined===n||joined.startsWith(n+' '))).sort((a,b)=>b.length-a.length)[0]
          const sessionArg=match||args[0]
          const restArgs=args.slice(match?match.split(/\s+/).length:1)
          const targetList=flattenRows(candidates)
          const exact=targetList.filter(r=>[r.sessionId,r.display,r.alias,r.title].includes(sessionArg))
          const row=exact.length===1 ? exact[0] : /^\d+$/.test(sessionArg) ? resolveSessionArg(candidates,sessionArg) : null
          if (!row) { await reply('找不到这个会话。格式：模型 <会话> [provider/model]'); return }
          if (restArgs.length === 0) {
            const label = modelLabelOf(row)
            await reply(`${row.display || row.sessionId} 当前模型：${label || '（未知）'}\n切换：模型 <会话> <provider/model> 或 模型 <会话> <provider> <model>`)
            return
          }
          const interrupt = restArgs[0]==='打断'
          if(interrupt) restArgs.shift()
          if(restArgs.length===1 && !restArgs[0].includes('/')) {
            await modelSearch(chatId,row,restArgs[0],0)
            return
          }
          if(!restArgs.length) {await reply('请提供模型名');return}
          let provider = ''
          let model = ''
          if (restArgs.length >= 2) {
            provider = restArgs[0]
            model = restArgs.slice(1).join(' ')
          } else {
            const raw = restArgs[0]
            const cut = raw.indexOf('/')
            if (cut <= 0 || cut === raw.length - 1) { await reply('格式：模型 <会话> <provider>/<model> 或 模型 <会话> <provider> <model>'); return }
            provider = raw.slice(0, cut)
            model = raw.slice(cut + 1)
          }
          await reply(`正在切换 ${row.display || row.sessionId} 的模型为 ${provider}/${model}…`)
          const result = await callOp('model.set', { sessionId: row.sessionId, provider, model,...(interrupt?{interrupt:true}:{}) })
          if(result.queued) {await reply(result.note);return}
          await reply(`已切换为 ${result?.selected?.label || `${provider}/${model}`}${result?.note ? `（${result.note}）` : ''}`)
          return
        }
        case 'watch.add': {
          const [sessionArg] = parsed.args
          const sessionId = String(sessionArg ?? '').trim()
          if (sessionId === '') { await reply('格式：添加 <sessionId>'); return }
          await callOp('watch.add', { sessionId })
          await reply(`已加入常用名单：${sessionId}`)
          return
        }
        case 'watch.remove': {
          const snap = await callOp('snapshot', {})
          const row = resolveSessionArg(workRows(snap), parsed.args[0])
          if (!row) { await reply('找不到这个会话。格式：移除 <会话>'); return }
          await callOp('watch.remove', { sessionId: row.sessionId })
          await reply(`已移出常用名单：${row.display || row.sessionId}`)
          return
        }
        case 'bind':
          await reply('已经绑定过了。要换绑请先在面板里解绑。')
          return
        default:
          await reply(`不认识的指令。\n${FEISHU_HELP}`)
      }
    } catch (err) {
      await reply(`操作失败：${cleanError(err)}`)
    }
  }

  async function sendOverview(chatId) {
    const client = await withClient()
    if (!client) throw new Error('飞书未连接，无法发送总览图')
    await sendText(chatId, '正在生成总览图…')
    const result = await callOp('image.render', { format: 'png' }).catch(()=>null)
    if (result?.format === 'png' && typeof result.path === 'string' && fs.existsSync(result.path)) {
      try {
        if (fs.statSync(result.path).size > MAX_IMAGE_BYTES) throw new Error('图片过大')
      const uploaded = await client.im.image.create({ data: { image_type: 'message', image: fs.readFileSync(result.path) } })
      const imageKey = uploaded?.image_key ?? uploaded?.data?.image_key
      if (!imageKey) throw new Error('总览图上传失败（没有拿到 image_key）')
      await sendRaw(client, chatId, 'image', JSON.stringify({ image_key: imageKey }))
      return {format:'png'}
      } catch { /* 飞书未授权图片上传时退回原生卡片 */ }
    }
    await sendText(chatId,'图片暂不可用，已改用互动面板。')
    await deliverCards(chatId,await renderPanelCards())
    return {format:'card'}
  }

  async function handleCardAction(data, gen) {
    if (!isCurrent(gen)) return {}
    const openId = String(data?.operator?.open_id ?? data?.operator?.openId ?? '').trim()
    const cfg = settingsOf()
    if (openId === '' || openId !== cfg.boundOpenId) return {}
    let value = data?.action?.value ?? data?.value
    if (typeof value === 'string') {
      try { value = JSON.parse(value) } catch { value = null }
    }
    if (!value || typeof value !== 'object') return {}
    const chatId = String(data?.context?.open_chat_id ?? data?.context?.openChatId ?? cfg.boundChatId ?? '').trim()
    // A forwarded answer card is not an authorization to answer from another chat.
    if (value.a==='ans' && cfg.boundChatId && chatId!==cfg.boundChatId) return {}
    if(['worklogDecision','worklogPage'].includes(value.a)){
      if(!(data?.context?.open_chat_id||data?.context?.openChatId)||chatId!==cfg.boundChatId)return {}
      void worklogAction(value,{chatId,openId,privateContext:true}).catch(()=>{})
      return {}
    }
    const ctxName = String(data?.operator?.name ?? '').trim()
    if (value.a === 'submit' || value.a==='customSubmit') {
      const text = String(data?.action?.form_value?.instruction || '').trim()
      if (!text || !value.nonce) return {}
      const key = 'submit:'+value.nonce
      if (received.get(key)>Date.now()) return {}
      received.set(key,Date.now()+600000)
      value = {...value,text}
    }
    const category = panelActionCategory(value)
    // 只统计通过绑定校验的主面板点击；统计失败不影响操作。
    if (category) void ledger.audit({ action: 'feishu-panel-click', target: category }).catch(() => {})
    void processAction(value, { chatId, openId, ctxName, privateContext:!!(data?.context?.open_chat_id||data?.context?.openChatId)&&chatId===cfg.boundChatId }).catch((err) => {
      logger?.warn?.(`[dsh-steward] 飞书按钮操作失败：${cleanError(err)}`)
    })
    return {}
  }

  async function modelSearch(chatId,row,keyword,offset) {
    const catalog=await callOp('model.catalog',{})
    const models=catalog.groups.flatMap(g=>g.models.map(m=>({provider:g.id,model:m.id,name:m.name||m.id})))
      .filter(m=>[m.provider,m.model,m.name].join(' ').toLowerCase().includes(keyword.toLowerCase()))
    const buttons=[],parts=[]
    models.slice(offset,offset+4).forEach(({provider,model,name},i)=>{
      parts.push('**'+(i+1)+' · '+name+'**\n'+provider+'/'+model)
      for(const interrupt of [false,true]) buttons.push({label:(i+1)+(interrupt?' 打断后切换':' 本轮后切换'),style:interrupt?'danger':'default',
        value:{a:'switch',s:row.sessionId,provider,model,interrupt}})
    })
    if(offset+4<models.length) buttons.push({label:'更多匹配',value:{a:'search',s:row.sessionId,keyword,offset:offset+4}})
    if(!parts.length) parts.push('没有匹配的模型')
    parts.push('普通会话切换也会修改宿主默认模型。子代理只影响自身。')
    await deliverCards(chatId,buildCards({title:'切换模型 · '+row.display,parts,buttons}))
  }

  async function processAction(value, ctx) {
    // 回执和后续卡片优先发回绑定的聊天，避免绑定用户在别的群点了卡片后把面板内容发到群里
    const chatId = settingsOf().boundChatId || ctx.chatId || ''
    if (chatId === '') return
    try {
      switch (value.a) {
        case 'overview':
          await sendOverview(chatId)
          return
        case 'pendingDetail': {
          const detail=await callOp('detail',{sessionId:value.s,turns:1})
          const parts=detail.attention.map(h=>h?.kind==='question' ? questionBodyLines(h).join('\n') : (h?.text||h?.title))
          await deliverCards(chatId,buildCards({title:'待拍板',parts,buttons:buildDetailButtons({sessionId:value.s,attention:detail.attention})}))
          return
        }
        case 'question': {
          const q=(await callOp('snapshot',{})).inbox?.find(q=>q.sessionId===value.s && q.callId===value.c)
          if(q) await pushQuestion(q)
          else await sendText(chatId,'该问题已关闭')
          return
        }
        case 'inbox': {
          const q=(await callOp('snapshot',{})).inbox?.find(item=>!item.pending)
          if(q) await pushQuestion(q)
          else await sendText(chatId,'暂无待答提问')
          return
        }
        case 'force':
          if(!ctx.privateContext||ctx.chatId!==chatId)return
          await runCommand({cmd:'summary.generate',force:true,args:[]},{...ctx,chatId,chatType:'p2p'})
          return
        case 'summaryPage': {
          if(!ctx.privateContext||ctx.chatId!==chatId)return
          const to=currentPrivateBinding()
          if(to.openId===ctx.openId)await viewSummaryPage(value.key,value.index,to)
          return
        }
        case 'createSession': {
          const bound=settingsOf()
          const card=creationCards.get(value.nonce)
          if(!card||card.id!==value.id||card.expires<Date.now()||card.boundAt!==bound.boundAt||!ctx.privateContext||ctx.chatId!==bound.boundChatId||ctx.openId!==bound.boundOpenId)return
          creationCards.delete(value.nonce)
          const result=await callOp('session.confirm',{id:value.id,accept:value.accept===true},{privateOwner:{chatId:ctx.chatId,openId:ctx.openId,appId:bound.appId,boundAt:bound.boundAt}})
          await sendText(chatId,result.message)
          return
        }
        case 'switch':
        case 'search': {
          const row=flattenRows(workRows(await callOp('snapshot',{}))).find(r=>r.sessionId===value.s)
          if(!row) throw Error('目标不在常用范围内')
          if(value.a==='search') return await modelSearch(chatId,row,value.keyword,value.offset)
          const result=await callOp('model.set',{sessionId:value.s,provider:value.provider,model:value.model,interrupt:value.interrupt===true})
          await sendText(chatId,(result.queued?'已排队':'已切换')+' · '+row.display+' · '+value.model+' '+(result.note||''))
          return
        }
        case 'page': {
          const item=pages.get(value.id)
          if(!item?.cards || (item.guard&&!item.guard()) || !ctx.privateContext || !samePrivateBinding(item.scope) || item.scope.openId!==ctx.openId || item.expires<Date.now() || !Number.isSafeInteger(value.page) || !item.cards[value.page]) {
            await sendText(chatId,'页面已过期，请重新打开。')
            return
          }
          const client=await withClient()
          const guard=()=>samePrivateBinding(item.scope)&&(!item.guard||item.guard())
          if(client&&guard())await sendPage(client,ctx.openId,item.cards,{receiveIdType:'open_id',guard},value.id,value.page)
          return
        }
        case 'custom': {
          const card={schema:'2.0',body:{elements:[{tag:'form',name:'answer',elements:[
            {tag:'input',name:'instruction',required:true,placeholder:{tag:'plain_text',content:'输入答案，多题用 | 分隔，多选用英文逗号分隔序号'}},
            {tag:'button',name:'submit',text:{tag:'plain_text',content:'提交回答'},type:'primary',form_action_type:'submit',
              behaviors:[{type:'callback',value:{a:'customSubmit',s:value.s,c:value.c,nonce:randomBytes(12).toString('hex')}}]}
          ]}]}}
          await sendRaw(await withClient(),chatId,'interactive',JSON.stringify(card))
          return
        }
        case 'customSubmit': {
          const snap=await callOp('snapshot',{})
          const hit=snap.inbox?.find(q=>q.sessionId===value.s && q.callId===value.c)
          if(!hit) { await sendText(chatId,'该提问已关闭'); return }
          const answers=buildAnswersFromText([hit],value.c,value.text)
          if(answers) await submitAnswer({sessionId:value.s,callId:value.c,answers,chatId})
          return
        }
        case 'compose':
          await compose(chatId,value.kind)
          return
        case 'submit':
          if (value.kind === 'chat') {
            const parsed = parseCommand(value.text)
            await runCommand(parsed.cmd==='agenda'?parsed:{cmd:'chat',args:[value.text]},{...ctx,chatId:ctx.chatId,chatType:ctx.privateContext?'p2p':'other',messageId:'card:'+value.nonce})
          } else {
            await callOp('memo',{action:'add',kind:value.kind,text:value.text})
            await deliverCards(chatId,await memoCards(value.kind))
          }
          return
        case 'memo':
          await deliverCards(chatId,await memoCards(value.kind,value.offset,value.closed))
          return
        case 'check':
          await callOp('memo',{action:'check',id:value.id,done:value.done})
          await sendText(chatId,!value.done?'已恢复':value.kind==='review'?'✓ 已验收':'✓ 已完成')
          await deliverCards(chatId,await memoCards(value.kind))
          return
        case 'outline':
          await deliverCards(chatId, await renderOutlineCards())
          return
        case 'run':
        case 'cancel': {
          const to=ctx.privateContext&&privateView(ctx)
          if(!to)return
          await callOp('plan', { action: value.a, id: value.id }, {privateOwner:to})
          if(!samePrivateBinding(to))return
          await sendText(to.chatId, value.a === 'run' ? '👌 已提交给总管家' : '已取消排班')
          await deliverCards(to.chatId, await agendaCards(false))
          return
        }
        case 'agenda':
        case 'history':
          await deliverCards(chatId, await agendaCards(value.a === 'history', value.offset))
          return
        case 'panel':
          await deliverCards(chatId, await renderPanelCards())
          return
        case 'list':
          {const to=ctx.privateContext&&privateView(ctx);if(to)await sendViewCards(to,await renderListCards(value.offset,to,value.key))}
          return
        case 'summary':
          if(ctx.privateContext&&ctx.chatId===chatId&&ctx.openId===settingsOf().boundOpenId)await sendSavedSummary(currentPrivateBinding())
          return
        case 'viewPick':
          if(ctx.privateContext)return selectView(ctx,value.key,value.n)
          return
        case 'viewChoices':
          if(ctx.privateContext)return selectView(ctx,value.key,null,value.offset)
          return
        case 'view': {
          const to=ctx.privateContext&&privateView(ctx)
          if(to&&typeof value.s==='string'&&value.s)return deliverView(to,value.s,value.full)
          return
        }
        case 'ans': {
          if (typeof value.s !== 'string' || typeof value.c !== 'string') return
          const answers = [{ id: String(value.q ?? ''), selected: (Array.isArray(value.v) ? value.v : [String(value.v ?? '')]).map(String) }]
          await submitAnswer({ sessionId: value.s, callId: value.c, answers, chatId })
          if(!deps.managedQuestions) await deliverCards(chatId, await renderDetailCards(value.s, { turns: 5 }))
          return
        }
        case 'decide': {
          if (typeof value.s !== 'string' || typeof value.c !== 'string') return
          const result = await callOp('decide', { sessionId: value.s, callId: value.c, verb: String(value.v ?? '') })
          await sendText(chatId, `行动卡结果：${result?.status ?? 'unknown'}${result?.message ? `（${result.message}）` : ''}`)
          if(!deps.managedQuestions) await deliverCards(chatId, await renderDetailCards(value.s, { turns: 5 }))
          return
        }
        default:
          return
      }
    } catch (err) {
      try { await sendText(chatId, `操作失败：${cleanError(err)}`) } catch { /* 忽略 */ }
    }
  }

  /** 只转发用户选定的有效分享。 */
  async function pushLink(link, mode) {
    // 分享链接可能有写权限，始终按绑定的 open_id 私发，不用群聊 chat_id。
    const owner = settingsOf().boundOpenId
    if (!owner) throw new Error('请先绑定飞书用户')
    const client = await withClient()
    if (!client || owner !== settingsOf().boundOpenId) throw new Error('连接或绑定已变化，请重试')
    const label = mode === 'write' ? '可操作' : '只读'
    const card = {
      header: { template: 'blue', title: { tag: 'plain_text', content: '总管家 · ' + label } },
      elements: [
        { tag: 'markdown', content: '此链接沿用原分享有效期。请勿转发。' },
        { tag: 'action', actions: [{ tag: 'button', type: 'primary', url: link,
          text: { tag: 'plain_text', content: '打开完整面板' } }] },
      ],
    }
    await sendRaw(client, owner, 'interactive', JSON.stringify(card), { receiveIdType: 'open_id' })
    return { sent: 1 }
  }

  async function pushCreation(req) {
    const cfg=settingsOf()
    if(!cfg.enabled || !cfg.boundOpenId) return
    const client=await withClient()
    if(!client || cfg.boundOpenId!==settingsOf().boundOpenId) return
    for(const [k,v] of creationCards)if(v.expires<Date.now())creationCards.delete(k)
    const nonce=randomUUID();creationCards.set(nonce,{id:req.id,boundAt:cfg.boundAt,expires:req.expires})
    await sendCards(client,cfg.boundOpenId,buildCards({title:'确认新建会话',parts:[req.title,req.cwd,req.assistant?'加入管家助手':'加入常用会话'],
      buttons:[true,false].map(accept=>({label:accept?'确认创建':'取消',value:{a:'createSession',id:req.id,nonce,accept}}))}),{receiveIdType:'open_id'})
  }

  async function pushQuestion(hit) {
    const owner=settingsOf().boundOpenId
    const client=await withClient()
    if(!client || !owner || owner!==settingsOf().boundOpenId) throw Error('无法私发提问')
    await sendCards(client,owner,buildQuestionCards({sessionId:hit.sessionId,sessionName:hit.name,hit}),{receiveIdType:'open_id'})
  }

  async function pushPatrol({incident,transition}) {
    const cfg=settingsOf()
    if (disposed || !cfg.enabled || !cfg.boundOpenId || ledger.snapshot().settings.stewardId!==incident.owner) return
    const client=await withClient()
    if (!client || disposed || cfg.boundOpenId!==settingsOf().boundOpenId || ledger.snapshot().settings.stewardId!==incident.owner) return
    const status=incident.status==='recovered'?'已恢复':incident.status==='anomaly'?'异常':'结论未知'
    const card=compactCard(buildCards({title:'定时巡查 · '+status,
      template:incident.status==='recovered'?'green':incident.severity==='critical'?'red':'orange',
      parts:[incident.title||incident.sessionId,incident.detail,'观察次数 '+incident.count+' · '+formatTime(incident.updatedAt)],
      buttons:[{label:'查看会话',value:{a:'view',s:incident.sessionId}}]}).at(0))
    delete card._truncated
    const content=JSON.stringify(card)
    const receipt=incident.feishuReceipt?.openId===cfg.boundOpenId?incident.feishuReceipt:null
    let messageId=receipt?.messageId||''
    let transitionAt=receipt?.transitionAt||0
    if (!receipt) {
      messageId=await sendRaw(client,cfg.boundOpenId,'interactive',content,{receiveIdType:'open_id'})
      transitionAt=incident.transitionAt
    } else {
      // 重复异常只更新原卡片，不发新的通知；恶化/恢复另外提示一次。
      if (messageId && client.im.message.patch) {
        try {
          const res=await client.im.message.patch({path:{message_id:messageId},data:{content}})
          if (res?.code) throw Error('飞书卡片更新失败：'+res.code)
        } catch (err) { logger?.warn?.(err.message) }
      }
      if (incident.transitionAt>transitionAt) {
        await sendRaw(client,cfg.boundOpenId,'text',JSON.stringify({text:'定时巡查 · '+status+'\n'+incident.title+'：'+incident.detail}),{receiveIdType:'open_id'})
        transitionAt=incident.transitionAt
      }
    }
    await ledger.mutate(s=>{
      const stored=(s.patrolIncidents||[]).find(i=>i.id===incident.id&&i.owner===incident.owner)
      if (stored) stored.feishuReceipt={openId:cfg.boundOpenId,messageId,transitionAt}
    })
  }

  async function pushCompletions(items,recipient=undefined) {
    const bound=()=>{const c=settingsOf();return recipient===undefined || (!!recipient && c.enabled && c.boundOpenId===recipient.openId && c.boundChatId===recipient.chatId && c.appId===recipient.appId && c.boundAt===recipient.boundAt)}
    if(!bound())return
    const assistants=items.filter(i=>i.tag==='管家助手')
    if(assistants.length && assistants.length!==items.length) {
      await Promise.all([pushCompletions(assistants,recipient),pushCompletions(items.filter(i=>i.tag!=='管家助手'),recipient)])
      return
    }
    const cfg = settingsOf()
    if (disposed || !cfg.enabled || !cfg.boundOpenId || !items.length) return
    const client = await withClient()
    if (!client || disposed || !bound() || settingsOf().boundOpenId !== cfg.boundOpenId) return
    const buttons = []
    const parts = [...items].sort(byTag).map(({ sessionId, label, reply, reason, investigation }, i) => {
      const name = label && label !== sessionId ? label : '子会话 ' + (i + 1)
      if (i < 4) buttons.push({ label: '看 ' + name, value: { a: 'view', s: sessionId } })
      const status = ['completed', 'success', 'stop'].includes(reason) ? '已完成' : '结束 · ' + reason
      return '**' + name + '** · ' + status + (investigation?' · 调查 '+investigation.slice(-8):'') + '\n' + formatReplyText(cleanVisibleText(reply))
    })
    // 扫码完成但未主动私聊时也可以通过 open_id 直接通知本人。
    await sendCards(client, cfg.boundOpenId, buildCards({
      title: assistants.length?'管家助手 · 任务交回':items.length + ' 个会话结束本轮', template: assistants.length?'purple':'green', parts, buttons,
    }), { receiveIdType: 'open_id' })
  }

  async function push(input = {}) {
    const cfg = settingsOf()
    if (cfg.boundOpenId === null) return { ok: false, code: 'steward/feishu-unbound', message: '还没有绑定飞书用户：先生成绑定码并在飞书里发送「绑定 <绑定码>」' }
    if (cfg.boundChatId === null || cfg.boundChatId === '') return { ok: false, code: 'steward/feishu-no-chat', message: '还没有和机器人私聊过：先在飞书里给机器人发一条消息完成绑定' }
    const client = await withClient()
    if (!client) return { ok: false, code: 'steward/feishu-not-connected', message: '飞书未连接：先保存 App ID / App Secret 并连上长连接' }
    const sessionId = typeof input.sessionId === 'string' && input.sessionId.trim() !== '' ? input.sessionId.trim() : ''
    const cards = sessionId !== '' ? await renderDetailCards(sessionId) : await renderPanelCards()
    try {
      const result = await sendCards(client, cfg.boundChatId, cards)
      return { ok: true, sent: result.count, fallback: result.fallback === true, to: cfg.boundChatId, cards: result.count }
    } catch (err) {
      return { ok: false, code: 'steward/feishu-send-failed', message: `推送失败：${cleanError(err)}` }
    }
  }

  return {
    status,
    configure,
    connect,
    disconnect,
    push,
    async sendOwnerImage(to,data,valid,uuid){return sendPrivateImage({client:await withClient(),to,data,valid,uuid,current:()=>imageBinding(ledger.snapshot().settings)})},
    async sendReportFile(to,name,data,valid){
      const binding={...to,boundAt:to.boundAt??settingsOf().boundAt}
      const same=()=>valid()&&samePrivateBinding(binding)
      if(!same())throw Error('绑定已变更')
      const client=await withClient();if(!same()||!client?.im?.file?.create)throw Error('飞书文件接口不可用')
      const res=await reportPlatformStep(()=>client.im.file.create({data:{file_type:'stream',file_name:name,file:data}}))
      const key=res?.data?.file_key??res?.file_key
      if((res?.code!==undefined&&res.code!==0)||!validReceiptId(key)||!same())throw Error('文件上传未确认')
      // For report attachments, require the SDK's success code and an opaque message ID.
      const sent=await reportPlatformStep(()=>client.im.message.create({params:{receive_id_type:'open_id'},data:{receive_id:to.openId,msg_type:'file',content:JSON.stringify({file_key:key})}}))
      const id=sent?.data?.message_id
      if(sent?.code!==0||!validReceiptId(id))throw Error('附件未获得有效的飞书文件消息回执')
      return id
    },
    async notifyReportSafety(text,to,stillValid=()=>true){
      const valid=()=>samePrivateBinding(to)&&stillValid()
      if(!valid())return {state:'scope'}
      const client=await withClient();if(!client||!valid())return {state:valid()?'not-sent':'scope'}
      try{
        const v=await client.im.message.create({params:{receive_id_type:'open_id'},data:{receive_id:to.openId,msg_type:'text',content:JSON.stringify({text})}})
        return {state:v?.code===0&&validReceiptId(v.data?.message_id)?'sent':'unknown'}
      }catch{return {state:'unknown'}}
    },
    async notifyOrchestration(text,to,receipt,stillCurrent=()=>true,originRpc){
      // An initial queue acknowledgement may already be on the wire before
      // the model creates a task. Do not overtake that request with its final card.
      if(ingressAcks.has(originRpc))await ingressAcks.get(originRpc).catch(()=>{})
      const valid=()=>samePrivateBinding(to)&&stillCurrent()
      if(!valid())return {state:'scope'}
      const client=await withClient();if(!client||!valid())return {state:valid()?'not-sent':'scope'}
      if(receipt){
        const {card,fallback}=taskReceiptPayload(receipt)
        try{
          const id=await sendRaw(client,to.openId,'interactive',JSON.stringify(card),{receiveIdType:'open_id',uuid:randomUUID()})
          return {state:validReceiptId(id)?'sent':'unknown'}
        }catch(err){if(!feishuCardRejected(err))return {state:'unknown'}}
        if(!valid())return {state:'scope'}
        text=fallback
      }
      try{const id=await sendRaw(client,to.openId,'text',JSON.stringify({text}),{receiveIdType:'open_id',uuid:randomUUID()});return {state:validReceiptId(id)?'sent':'unknown'}}catch{return {state:'unknown'}}
    },
    async notifySummary({id,report,owner,to,stillValid}){
      if(!samePrivateBinding(to))return {state:'scope'}
      const view=buildFeishuSummaryReport(report,{id,owner})
      return sendSummaryPage(view,0,to,owner,view.scope,null,stillValid)
    },
    async notifyCompletionReport(text,to){
      const guard=()=>samePrivateBinding(to)
      if(!guard())return {state:'scope'}
      const client=await withClient()
      if(!guard())return {state:'scope'}
      if(!client)return {state:'not-sent'}
      // Completion-report writes a title and model line before the generated body.
      // Keep them outside the rich Markdown, and preserve the body's list/bold boundaries.
      const [title,model,...lines]=cleanVisibleText(text).replace(/\r\n?/g,'\n').trim().split('\n')
      const body=formatReplyText(lines.join('\n'))
        .replace(/^ {0,3}#{1,6}[ \t]+([^\n]+)$/gm, (_, heading) =>
          '**'+heading.replace(/[ \t]+#+[ \t]*$/,'').replace(/\*\*/g,'').trim()+'**')
        .replace(/^`{3,}[^\n]*$/gm,'')
        .replace(/`{1,2}([^`\n]+)`{1,2}/g, (_, code) => '「'+code.replace(/\*/g,'＊')+'」')
      if(!body)return {state:'not-sent'}
      const cards=buildCards({title,template:'green',maxChars:3500,parts:[model,body]}).map(c=>({...c,_kind:'completion-report'}))
      try {
        const result=await sendCards(client,to.openId,cards,{receiveIdType:'open_id',guard})
        return result.scope?{state:'scope'}:{state:'sent',fallback:result.fallback}
      }catch{return {state:'unknown'}}
    },
    async notifyModel(text,to){
      const valid=()=>{const c=settingsOf();return !!(to&&c.enabled&&to.openId===c.boundOpenId&&to.chatId===c.boundChatId&&to.appId===c.appId&&to.boundAt===c.boundAt)}
      if(!valid())return {state:'scope'}
      const client=await withClient();if(!client||!valid())return {state:valid()?'not-sent':'scope'}
      const id=await sendRaw(client,to.openId,'text',JSON.stringify({text}),{receiveIdType:'open_id'})
      return {state:id?'sent':'unknown'}
    },
    async pushTestReceipt(answer) {
      const owner=settingsOf().boundOpenId
      if (owner) await sendRaw(await withClient(),owner,'text',JSON.stringify({text:'自检通过 · 收到回答「'+answer+'」'}),{receiveIdType:'open_id'})
    },
    pushCreation,
    pushQuestion,
    pushCompletions,
    pushPatrol,
    pushOverview,
    notePanelApprovalStatus,
    panelOverviewCounts,
    // Keep the model tool's original confirmation and recipient contract unchanged.
    sendApprovedPanelOverview:(to,png,check,uuid)=>sendPanelOverview(to,png,check,uuid),
    async connectApprovedBound(to,check){
      const valid=()=>{const c=currentPrivateBinding();return !disposed&&check()&&!!to&&!!c.openId&&!!c.chatId&&!!c.boundAt&&
        c.appId===to.appId&&c.openId===to.openId&&c.chatId===to.chatId&&c.boundAt===to.boundAt&&c.domain===to.domain}
      return enqueue(async()=>{
        if(!valid())return 'scope'
        if(['connected','connecting'].includes(liveConnection()))return 'unchanged'
        const r=await connectInternal({stillValid:valid})
        if(!valid()||r.code==='steward/scope')return 'scope'
        if(!r.ok)return 'rejected'
        const live=liveConnection()
        return live==='connected'?'connected':live==='connecting'?'connecting':'unknown'
      })
    },
    pushLink,
    refreshAvatar,
    issueBindCode,
    unbind,
    reset,
    autoConnect,
    dispose,
    startQr,
    cancelQr,
    onSessionEvent,
    // 测试/诊断用
    _internal: {
      parseCommand,
      handleInbound: (data) => handleInbound(data, runtime?.generation ?? generation),
      handleCardAction: (data) => handleCardAction(data, runtime?.generation ?? generation),
      processAction,
      settingsOf,
      status,
      liveConnection,
      pollQrOnce,
      startQr,
      cancelQr,
      onSessionEvent,
      replyRelays,
      syncQuestions,
      pushedQuestions,
      pendingAnswers,
      questionCalls,
    },
  }
}
