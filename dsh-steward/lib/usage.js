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
  // DSH 将普通输入、缓存读取与写入分开统计。若提供总量，优先使用总量。
  const read = Math.max(0, Number.isSafeInteger(usage.cacheReadTokens) ? usage.cacheReadTokens : 0)
  const write = Math.max(0, Number.isSafeInteger(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0)
  const prompt = Number.isSafeInteger(usage.totalTokens) && usage.totalTokens >= usage.inputTokens + usage.outputTokens
    ? usage.totalTokens - usage.outputTokens : usage.inputTokens + read + write
  row.input += prompt
  row.output += usage.outputTokens
  row.cache += Math.min(read, prompt)
}

export function sessionUsage(events, stored = []) {
  const rows = []
  for (const event of events) {
    if (event?.type !== 'assistant/message') continue
    const { message, usage, stream } = event.data || {}
    let sample = usage ?? message?.usage
    if (!sample && Array.isArray(stream)) {
      const record = stream.findLast(c => (c?.chunk ?? c)?.type === 'usage')
      sample = (record?.chunk ?? record)?.usage
    }
    add(rows, '对话', message?.source || message, sample)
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
