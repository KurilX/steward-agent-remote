// dsh-steward / lib/share.js
// 手机分享的唯一创建路径：relay 自检 → 建分享 → 挂常用会话 → 给 viewer 授予 steward Remote。
// 工具面 (lib/tools.js) 和面板 (lib/route.js) 都走这里，避免两套行为分叉。
//
// 已核对的 Liveshare 契约（desktop profile 0.2.2 实装）：
//   create({sessionId,accessMode,ttlMinutes,sessionMode}) → {shareId,link,sessionId,sessionIds,sessionMode,access}
//   addSessions({shareId,sessionIds}) → {shareId,sessionIds}；跨 workspace 会抛错
//   setCapabilities({shareId,viewerPluginAccess:'custom',viewerPlugins:[{plugin,mode:'all'}]})
//     → stored record；plugin 名来自实时 capabilities() 目录（metadata.bundle ?? namespace），不是猜的

export function errorText(err) {
  if (!err) return '未知错误'
  const code = err && err.code ? String(err.code) : ''
  const message = err && err.message ? String(err.message) : String(err)
  return code && !message.includes(code) ? `${code} ${message}` : message
}

/** 从实时目录里找 steward/call 所在分组；目录不可用才退回 namespace。 */
export function pickCapabilityPlugin(groups) {
  const list = Array.isArray(groups) ? groups : []
  const group = list.find((item) => Array.isArray(item && item.endpoints) && item.endpoints.includes('steward/call'))
    || list.find((item) => item && item.package === '@local/dsh-steward')
  return group && typeof group.plugin === 'string' && group.plugin !== '' ? group.plugin : 'steward'
}

/**
 * 创建带面板授权的分享。不吞掉任何部分失败：返回 warnings；capabilities.error 也保留。
 * relay 不通以结果返回；create 自身异常向上抛给调用方统一报错。
 */
/** 与面板的输入框同一口径：1–10080 分钟的整数。工具面和面板都经过这里，不靠调用方自觉。 */
export const MAX_TTL_MINUTES = 10080

export async function createStewardShare({ service, ledger, stewardId, mode = 'view', ttlMinutes = 720, logger }) {
  if (!service) return { ok: false, error: { code: 'steward/no-liveshare', message: '这个 profile 没装 liveshare 能力' } }
  if (!stewardId) return { ok: false, error: { code: 'steward/no-steward', message: '还没设总管家' } }
  if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > MAX_TTL_MINUTES) {
    return {
      ok: false,
      error: { code: 'steward/bad-ttl', message: `有效期要填 1 到 ${MAX_TTL_MINUTES} 之间的整数分钟，这次是 ${String(ttlMinutes)}。` },
    }
  }
  mode = mode === 'write' ? 'write' : 'view'

  const warnings = []
  try {
    const relay = await service.testRelay()
    if (relay && relay.ok === false) {
      return {
        ok: false,
        error: {
          code: 'steward/relay-down',
          message: `relay 不通，没有生成链接：${relay.error ?? relay.blocking ?? '原因未知'}`,
        },
      }
    }
  } catch (err) {
    // 自检自身坏掉不阻断 create；记下来，create 会给出真实结果或真实错误。
    const message = `relay 自检异常（已继续尝试创建）：${errorText(err)}`
    warnings.push(message)
    logger?.warn?.('[dsh-steward] ' + message)
  }

  const created = await service.create({
    sessionId: stewardId,
    accessMode: 'open',
    ttlMinutes,
    sessionMode: mode,
  })
  if (!created || !created.shareId) {
    return {
      ok: false,
      error: { code: 'steward/share-incomplete', message: '分享服务没有返回 shareId；请在分享列表里核对后重试' },
    }
  }

  const others = Object.keys(ledger.snapshot().watch).filter((id) => id !== stewardId)
  if (others.length > 0) {
    try {
      await service.addSessions({ shareId: created.shareId, sessionIds: others })
    } catch (err) {
      const message = `有些常用会话没能挂进分享：${errorText(err)}`
      warnings.push(message)
      logger?.warn?.('[dsh-steward] ' + message)
    }
  }

  let plugin = 'steward'
  try {
    const catalog = await service.capabilities()
    plugin = pickCapabilityPlugin(catalog && catalog.capabilities)
  } catch (err) {
    logger?.warn?.('[dsh-steward] 读 capabilities 目录失败，按默认分组 steward 尝试：' + errorText(err))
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
    const message = `手机面板权限没有授权成功：${errorText(err)}`
    capabilities = { ok: false, plugin, error: errorText(err) }
    warnings.push(message)
    logger?.warn?.('[dsh-steward] ' + message)
  }

  return { ok: true, created, capabilities, warnings, others }
}
