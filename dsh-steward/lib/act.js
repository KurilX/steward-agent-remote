// dsh-steward / lib/act.js
// 两个「一次执行」动作：回答问题、替用户按行动卡。
// 工具面和面板面共用，只写这一份。

/**
 * 替用户回答一个挂起的 ask_user_question。
 * 宿主契约（DSH 0.3.0-rc.2）：
 *   userQuestions.answer(agent, callId, { answers: [{ id, selected: string[], custom?: string }] })
 *   条数与 id 必须和挂起的问题对得上，否则抛 BAD_ANSWER；已排队抛 REPLY_QUEUED。
 *   只对投影里 state === 'continued' 的提问生效；该会话没有这条提问 → false（陈旧）。
 *   错误映射（PRD FR-27）：DELEGATED_CALLER → delegated、CALLER_NOT_LIVE → caller-not-live、
 *   REPLY_QUEUED → queued、BAD_ANSWER → bad-answer；结果保留宿主原始 code 与可读中文。
 *
 * @param ctx      插件 ctx
 * @param resolved controller.resolveAgent(sessionId) 的结果（{agent} 或 {error}）
 * @param callId   挂起提问的 callId
 * @param answers  [{ id, selected: string[], custom?: string }]
 */
export async function answerQuestion(ctx, resolved, callId, answers) {
  if (!resolved?.agent) {
    const code = resolved?.error?.code
    return {
      status: 'refused',
      message: `拿不到这个会话的活实例：${code ?? '未知'}`,
      ...(code ? { code } : {}),
    }
  }
  const service = ctx.get('userQuestions')
  if (!service?.answer) {
    return { status: 'refused', message: '宿主没提供 userQuestions 服务，没法代答。', code: 'NO_PROVIDER' }
  }

  const list = Array.isArray(answers) ? answers : []
  if (list.length === 0) return { status: 'refused', message: '没有给出任何答案。', code: 'EMPTY_ANSWER' }

  try {
    const ok = await service.answer(resolved.agent, callId, { answers: list })
    if (ok === false) {
      return { status: 'stale', message: '这个提问已经不在了（可能已经在原生界面被回答，或这一轮结束了）。' }
    }
    return { status: 'answered', message: '已提交答案。' }
  } catch (err) {
    const code = err?.code ?? ''
    const detail = err?.message ?? String(err)
    if (code === 'REPLY_QUEUED') {
      return { status: 'queued', code, message: '回复已排队（REPLY_QUEUED）：这条提问正在被处理，等它真正挂起后再答。' }
    }
    if (code === 'BAD_ANSWER') {
      return { status: 'bad-answer', code, message: `答案和问题对不上（BAD_ANSWER）：${detail}` }
    }
    if (code === 'DELEGATED_CALLER') {
      return {
        status: 'delegated',
        code,
        message:
          '这个子对话由另一个活代理（子代理）托管，人不能直接代答（DELEGATED_CALLER）。' +
          '替代路径：把问题写进子代理的最终结果，或由托管它的父会话来回答。',
      }
    }
    if (code === 'CALLER_NOT_LIVE') {
      return { status: 'caller-not-live', code, message: `这个会话当前没有活实例，暂时不能代答（CALLER_NOT_LIVE）：${detail}` }
    }
    if (code === 'ASK_TIMED_OUT') {
      return { status: 'stale', code, message: `这个提问已经超时（ASK_TIMED_OUT）：${detail}` }
    }
    return { status: 'failed', code: code || undefined, message: `提交失败：${code} ${detail}`.trim() }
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
