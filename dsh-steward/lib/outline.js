// dsh-steward / lib/outline.js
// 提纲：第一版「按需算」。
// 流程是：generate 只把材料整理成骨架交回给总管家自己的模型，由模型写最终提纲，
// 再用 save 落库。这样第一版不需要额外接 LLM，而 outlineAuto 的接口位已经留好。

import { clip } from './observe.js'

/**
 * 把 buildDetail 的结果整理成「提纲素材」。
 * @param {{ sessionId: string, text: string, turns: number[], totalTurns: number }} detail
 * @param {object[]} attention
 */
export function buildOutlineMaterial(detail, attention = []) {
  const lines = []
  lines.push('【素材】以下是这个会话最近几轮的原文摘录，请据此写提纲。')
  lines.push(detail.text === '' ? '（最近几轮没有可读的对话内容）' : detail.text)
  if (attention.length > 0) {
    lines.push('\n【待处理迹象】')
    for (const hit of attention) {
      lines.push(`- ${hit.kind}: ${clip(hit.text, 160)}`)
    }
  }
  lines.push('\n【要求】输出 3–6 行，每行一个要点，依次覆盖：目标 / 已做 / 在做 / 卡点。不要复述原文，不要超过 400 字。')
  return lines.join('\n')
}

/** 骨架版提纲：模型没接上时的兜底，也是「素材」的压缩版 */
export function draftOutline(detail, attention = []) {
  const lines = []
  lines.push(`覆盖轮次：第 ${detail.turns[0] ?? '?'}–${detail.turns[detail.turns.length - 1] ?? '?'} 轮（共 ${detail.totalTurns} 轮）`)
  if (attention.length > 0) {
    lines.push(`待处理：${attention.map((hit) => hit.kind).join('、')}`)
  }
  const lastUser = [...detail.text.matchAll(/^👤 (.+)$/gm)].pop()
  if (lastUser) lines.push(`最近一次交代：${clip(lastUser[1], 120)}`)
  const lastAssistant = [...detail.text.matchAll(/^🐳 (.+)$/gm)].pop()
  if (lastAssistant) lines.push(`最近一次回应：${clip(lastAssistant[1], 120)}`)
  return lines.join('\n')
}

/** 生成记录的唯一键：会话 + 版本 */
export function outlineKey(sessionId, revision) {
  return `${sessionId}#${revision ?? 0}`
}
