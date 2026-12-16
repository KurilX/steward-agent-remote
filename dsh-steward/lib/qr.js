// dsh-steward / lib/qr.js
// 把链接画成二维码（SVG 字符串），给手机扫码用。
//
// 依赖策略：qrcode 不是本插件的依赖（不想为一个二维码拖一个包进 package.json）。
// preference 顺序：
//   1. 宿主 profile 根目录下的 qrcode（实测存在，走 createRequire 解析）
//   2. 直接 require('qrcode')
// 都没有就返回 null，调用方降级成「直接显示链接」——不伪造、不报错。

import { createRequire } from 'node:module'
import path from 'node:path'
import os from 'node:os'

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (fromEnv && fromEnv.trim() !== '') return fromEnv
  return path.join(os.homedir(), '.dsh')
}

const candidates = () => [
  path.join(dshHome(), 'profiles', 'desktop', 'package.json'),
  path.join(dshHome(), 'package.json'),
]

let resolved = null
let tried = false

function loadQrcode(logger) {
  if (tried) return resolved
  tried = true
  for (const anchor of candidates()) {
    try {
      const req = createRequire(anchor)
      resolved = req('qrcode')
      return resolved
    } catch {
      /* 换下一个 */
    }
  }
  try {
    // 少数情况插件被装进 profile 的 node_modules，常规解析也能拿到
    const req = createRequire(import.meta.url)
    resolved = req('qrcode')
  } catch {
    logger?.warn?.('[dsh-steward] 找不到 qrcode，手机入口只能显示链接文字')
    resolved = null
  }
  return resolved
}

/**
 * @returns {Promise<string|null>} SVG 文本；拿不到 qrcode 时 null
 */
export async function qrSvg(text, { width = 240, margin = 1 } = {}, logger) {
  const qrcode = loadQrcode(logger)
  if (!qrcode?.toString) return null
  try {
    return await qrcode.toString(String(text), { type: 'svg', width, margin })
  } catch {
    return null
  }
}
