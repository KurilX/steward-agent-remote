// 按宿主 assistant/message 计量，避免同时统计流式增量和最终消息。
function add(rows, source, route, usage) {
  const model = [route?.provider, route?.model].filter(Boolean).join('/') || '未知模型'
  let row = rows.find(item => item.source === source && item.model === model)
  if (!row) {
    row = { source, model, input: 0, output: 0, cache: 0, calls: 0, missing: 0 }
    rows.push(row)
  }
  row.calls++
  if (![usage?.inputTokens, usage?.outputTokens].every(n => Number.isSafeInteger(n) && n >= 0)) {
    row.missing++
    return
  }
  row.input += usage.inputTokens
  row.output += usage.outputTokens
  row.cache += Number.isSafeInteger(usage.cacheReadTokens) ? usage.cacheReadTokens : 0
}

export function sessionUsage(events, stored = []) {
  const rows = []
  for (const event of events) {
    if (event?.type !== 'assistant/message') continue
    const { message, usage, stream } = event.data || {}
    add(rows, '对话', message?.source || message, usage ?? message?.usage ??
      (Array.isArray(stream) ? stream.findLast(c => c.type === 'usage')?.usage : null))
  }
  return rows.concat(stored)
}

// 插件独立发起的请求不进入会话事件。仅保存计数，失败和截断也计入。
export async function* meteredStream(llm, options, ledger, sessionId, source) {
  let usage
  try {
    for await (const chunk of llm.stream(options)) {
      if (chunk?.usage) usage = chunk.usage
      yield chunk
    }
  } finally {
    if (ledger && sessionId) {
      await ledger.mutate(state => {
        state.digest ||= {}
        state.digest.usage ||= {}
        const key = 'session:' + sessionId
        add(state.digest.usage[key] ||= [], source, options, usage)
      }).catch(() => {})
    }
  }
}
