// dsh-steward / lib/confirm.js
// 二次确认令牌：内存里存，5 分钟过期，一次性使用。
// 目的是防止「模型自己一拍脑袋就切模型/开分享/换总管家」。

import { randomBytes } from 'node:crypto'

const TTL_MS = 5 * 60 * 1000

export function createConfirmStore() {
  const map = new Map()

  function sweep() {
    const now = Date.now()
    for (const [token, item] of map) {
      if (item.expiresAt <= now) map.delete(token)
    }
  }

  /** 发一张令牌，绑定动作签名 */
  function issue(action, payload) {
    sweep()
    const token = randomBytes(4).toString('hex')
    map.set(token, { action, payload, expiresAt: Date.now() + TTL_MS })
    return token
  }

  /** 校验并消费；返回 true 表示放行 */
  function consume(token, action) {
    if (typeof token !== 'string' || token === '') return { ok: false, reason: '没有带确认口令' }
    sweep()
    const item = map.get(token)
    if (!item) return { ok: false, reason: '确认口令无效或已过期（5 分钟）' }
    if (item.action !== action) return { ok: false, reason: `确认口令是给 ${item.action} 的，不能用于 ${action}` }
    map.delete(token)
    return { ok: true, payload: item.payload }
  }

  return { issue, consume, size: () => map.size }
}
