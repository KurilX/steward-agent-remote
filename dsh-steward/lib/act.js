// dsh-steward / lib/act.js
// 两个「一次执行」动作：回答问题、替用户按行动卡。
// 工具面和面板面共用，只写这一份。

/**
 * 替用户回答一个挂起的 ask_user_question。
 * 宿主契约（asar 2012264）：
 *   userQuestions.answer(agent, callId, { id, selected, custom })  —— 单条
 *   条数与 id 必须和挂起的问题对得上，否则抛 BAD_ANSWER；已排队抛 REPLY_QUEUED。
 *
 * @param ctx      插件 ctx
 * @param resolved controller.resolveAgent(sessionId) 的结果（{agent} 或 {error}）
 * @param callId   挂起提问的 callId
 * @param answers  [{ id, selected: string[], custom?: string }]
 */
export async function answerQuestion(ctx, resolved, callId, answers) {
  if (!resolved?.agent) {
    return { status: 'refused', message: `拿不到这个会话的活实例：${resolved?.error?.code ?? '未知'}` }
  }
  const service = ctx.get('userQuestions')
  if (!service?.answer) return { status: 'refused', message: '宿主没提供 userQuestions 服务，没法代答。' }

  const list = Array.isArray(answers) ? answers : []
  if (list.length === 0) return { status: 'refused', message: '没有给出任何答案。' }

  try {
    const ok = await service.answer(resolved.agent, callId, { answers: list })
    if (ok === false) {
      return { status: 'stale', message: '这个提问已经不在了（可能已经被回答或这一轮结束了）。' }
    }
    return { status: 'answered', message: '已提交答案。' }
  } catch (err) {
    const code = err?.code ?? ''
    if (code === 'REPLY_QUEUED') return { status: 'queued', message: '这条提问在排队中，等它真正挂起后再答。' }
    if (code === 'BAD_ANSWER') return { status: 'bad-answer', message: `答案和问题对不上：${err?.message ?? ''}` }
    return { status: 'failed', message: `提交失败：${code} ${err?.message ?? String(err)}` }
  }
}

/**
 * 替用户按行动卡。
 * 宿主契约：actionCards.act(agent, callId, verb, payload?)
 */
export async function decideCard(ctx, resolved, callId, verb, payload) {
  if (!resolved?.agent) {
    return { status: 'refused', message: `拿不到这个会话的活实例：${resolved?.error?.code ?? '未知'}` }
  }
  const cards = ctx.get('actionCards')
  if (!cards?.act) return { status: 'refused', message: '宿主没提供 actionCards 服务。' }
  try {
    const result = await cards.act(resolved.agent, callId, verb, payload)
    const status = result?.status ?? 'unknown'
    return {
      status,
      message:
        status === 'accepted' || status === 'settled'
          ? `已执行 ${verb}（${status}）。`
          : `没有执行：${result?.reason ?? status}`,
    }
  } catch (err) {
    return { status: 'failed', message: `执行失败：${err?.message ?? String(err)}` }
  }
}
