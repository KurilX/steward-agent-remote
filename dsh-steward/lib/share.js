// dsh-steward / lib/share.js
// 手机分享的唯一创建路径：relay 自检 → 建分享 → 挂常用会话 → 给 viewer 授予 steward Remote。
// 工具面 (lib/tools.js) 和面板 (lib/route.js) 都走这里，避免两套行为分叉。
//
// 已核对的 Liveshare 契约（desktop profile 0.2.2 实装）：
//   create({sessionId,accessMode,ttlMinutes,sessionMode}) → {shareId,link,sessionId,sessionIds,sessionMode,access}
//   addSessions({shareId,sessionIds}) → {shareId,sessionIds}；跨 workspace 会抛错
//   setCapabilities({shareId,viewerPluginAccess:'custom',viewerPlugins:[{plugin,mode:'all'}]})
//     → stored record；plugin 名来自实时 capabilities() 目录（metadata.bundle ?? namespace），不是猜的
//
// 0.3：每条失败都带 code + details.stage + 底层 message（≤200 字），不再把「未安装 / 未启用 /
// 加载失败 / 服务不可见」折叠成一句「没装 liveshare 能力」（PRD US-001 / FR-1 / FR-2）。

export function errorText(err) {
  if (!err) return '未知错误'
  const code = err && err.code ? String(err.code) : ''
  const message = err && err.message ? String(err.message) : String(err)
  return code && !message.includes(code) ? `${code} ${message}` : message
}

function clipDiag(text, max = 200) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  return s.length <= max ? s : `${s.slice(0, max)}…`
}

/** 统一的可诊断错误结果：code + details.stage + 底层 message（截断 ≤200 字）。 */
export function shareFailure(code, message, stage, extraDetails = {}) {
  return {
    ok: false,
    error: {
      code,
      message: clipDiag(message),
      details: { stage, ...extraDetails },
    },
  }
}

/**
 * 分享能力探测（PRD FR-2）：区分 no-service（未安装或未启用）与 service-error（服务在但调用抛错）。
 * @returns {Promise<{ available: boolean, stage: 'ready'|'no-service'|'service-error', message: string }>}
 */
export async function probeLiveshare(service) {
  if (!service) {
    return {
      available: false,
      stage: 'no-service',
      message: 'liveshare 能力未安装或未启用（服务当前不可见）；请到插件页确认 liveshare 已安装并启用。',
    }
  }
  if (typeof service.list === 'function') {
    try {
      await service.list()
    } catch (err) {
      return {
        available: false,
        stage: 'service-error',
        message: `liveshare 服务在，但读取分享列表失败：${clipDiag(errorText(err))}`,
      }
    }
  }
  return { available: true, stage: 'ready', message: 'liveshare 服务可用。' }
}

/** 从实时目录里找 steward/call 所在分组；目录不可用才退回 namespace。 */
export function pickCapabilityPlugin(groups) {
  const list = Array.isArray(groups) ? groups : []
  const group = list.find((item) => Array.isArray(item && item.endpoints) && item.endpoints.includes('steward/call'))
    || list.find((item) => Array.isArray(item && item.endpoints) && item.endpoints.some((endpoint) => typeof endpoint === 'string' && endpoint.startsWith('steward/')))
    || list.find((item) => item && item.package === '@local/dsh-steward')
  return group && typeof group.plugin === 'string' && group.plugin !== '' ? group.plugin : 'steward'
}

/** 与面板的输入框同一口径：1–10080 分钟的整数。工具面和面板都经过这里，不靠调用方自觉。 */
export const MAX_TTL_MINUTES = 10080

/**
 * 创建带面板授权的分享。不吞掉任何部分失败：返回 warnings；capabilities.error 也保留。
 * relay 不通、create 自身异常等都以可诊断结果返回，不向上抛。
 */
export async function createStewardShare({ service, ledger, stewardId, mode = 'view', ttlMinutes = 720, logger }) {
  if (!service) {
    return shareFailure(
      'steward/liveshare-unavailable',
      'liveshare 能力未安装或未启用（liveshareShares 服务当前不可见）；请到插件页确认 liveshare 已安装并启用。',
      'no-service',
    )
  }
  if (!stewardId) {
    return shareFailure('steward/no-steward', '还没设总管家（阶段 steward）；先选一个会话做总管家。', 'steward')
  }
  if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > MAX_TTL_MINUTES) {
    return shareFailure(
      'steward/bad-ttl',
      `有效期要填 1 到 ${MAX_TTL_MINUTES} 之间的整数分钟，这次是 ${String(ttlMinutes)}（阶段 validate）。`,
      'validate',
    )
  }
  mode = mode === 'write' ? 'write' : 'view'

  const warnings = []
  try {
    const relay = await service.testRelay()
    if (relay && relay.ok === false) {
      return shareFailure(
        'steward/relay-down',
        `relay 不通，没有生成链接（阶段 test-relay）：${relay.error ?? relay.blocking ?? '原因未知'}`,
        'test-relay',
      )
    }
  } catch (err) {
    // 自检自身坏掉不阻断 create；记下来，create 会给出真实结果或真实错误。
    const message = `relay 自检异常（阶段 test-relay，已继续尝试创建）：${errorText(err)}`
    warnings.push(message)
    logger?.warn?.('[dsh-steward] ' + message)
  }

  let created
  try {
    created = await service.create({
      sessionId: stewardId,
      accessMode: 'open',
      ttlMinutes,
      sessionMode: mode,
    })
  } catch (err) {
    return shareFailure('steward/liveshare-failed', `创建分享失败（阶段 create）：${errorText(err)}`, 'create')
  }
  if (!created || !created.shareId) {
    return shareFailure(
      'steward/liveshare-failed',
      '分享服务没有返回 shareId（阶段 create）；请在分享列表里核对后重试',
      'create',
    )
  }

  const others = Object.keys(ledger.snapshot().watch).filter((id) => id !== stewardId)
  if (others.length > 0) {
    try {
      await service.addSessions({ shareId: created.shareId, sessionIds: others })
    } catch (err) {
      const message = `有些常用会话没能挂进分享（阶段 add-sessions）：${errorText(err)}`
      warnings.push(message)
      logger?.warn?.('[dsh-steward] ' + message)
    }
  }

  let plugin = 'steward'
  try {
    const catalog = await service.capabilities()
    plugin = pickCapabilityPlugin(catalog && catalog.capabilities)
  } catch (err) {
    const message = `读 capabilities 目录失败（阶段 capabilities），按默认分组 steward 尝试：${errorText(err)}`
    warnings.push(message)
    logger?.warn?.('[dsh-steward] ' + message)
  }

  let capabilities
  try {
    const result = await service.setCapabilities({
      shareId: created.shareId,
      viewerPluginAccess: 'custom',
      viewerPlugins: [{ plugin, mode: 'all' }],
    })
    capabilities = {
      ok: true,
      plugin,
      viewerPluginAccess: result && result.viewerPluginAccess ? result.viewerPluginAccess : 'custom',
      viewerPlugins: result && Array.isArray(result.viewerPlugins) ? result.viewerPlugins : [{ plugin, mode: 'all' }],
    }
  } catch (err) {
    const message = `手机面板权限没有授权成功（阶段 capabilities）：${errorText(err)}`
    capabilities = { ok: false, plugin, error: errorText(err), stage: 'capabilities' }
    warnings.push(message)
    logger?.warn?.('[dsh-steward] ' + message)
  }

  return { ok: true, created, capabilities, warnings, others }
}
