// dsh-steward / index.js —— 宿主半
// 只用 node 内置模块，没有第三方依赖（config 目前为空，见 loadSet）。

import { createLedger } from './lib/ledger.js'
import { createConfirmStore } from './lib/confirm.js'
import { createTools } from './lib/tools.js'
import { createRoute } from './lib/route.js'
import { createRemote } from './lib/remote.js'
import { renderOverview } from './lib/overview.js'

export const name = 'steward'
export const inject = ['tools', 'connection']

// 目前没有可配字段。Config 留空既省一个依赖，也不影响 loader 的 config 段。
export const Config = undefined

export function apply(ctx, config) {
  const logger = ctx.logger ?? console
  const ledger = createLedger(logger)
  const confirms = createConfirmStore()

  const getCtx = () => ctx
  const getStewardId = () => ledger.snapshot().settings.stewardId ?? null
  const setStewardId = async (id) => {
    await ledger.mutate((state) => {
      state.settings.stewardId = id
    })
  }

  // 台账首次落盘，顺便让目录先建出来
  void ledger.flush().catch(() => {})

  // ── 工具面 ──
  let tools = null
  ctx.effect(() => {
    tools = createTools({
      getCtx,
      ledger,
      confirms,
      getStewardId,
      setStewardId,
      logger,
      renderOverview: (rows, options) => renderOverview(rows, { ...options, ctx }),
    })
    return () => {
      tools?.dispose()
      tools = null
    }
  }, 'steward: tools')

  // ── 面板接口（桌面端 HTTP）──
  ctx.effect(() => {
    const register = createRoute({
      getCtx,
      ledger,
      confirms,
      getStewardId,
      logger,
      renderOverview: (rows, options) => renderOverview(rows, { ...options, ctx }),
    })
    return register()
  }, 'steward: panel route')

  // ── 面板接口（Typert Remote：手机 Liveshare viewer 用这一条；桌面端也能用）──
  ctx.effect(() => {
    const register = createRemote({
      getCtx,
      ledger,
      confirms,
      getStewardId,
      logger,
      renderOverview: (rows, options) => renderOverview(rows, { ...options, ctx }),
    })
    return register()
  }, 'steward: panel remote')

  // ── 总管家专属系统提示段 ──
  // 只在总管家会话里生效：其它会话拿到空字符串，等于没有这段。
  ctx.effect(() => {
    const systemPrompt = ctx.get('systemPrompt')
    if (!systemPrompt?.section) return () => {}
    const dispose = systemPrompt.section({
      name: 'steward',
      order: 60,
      text: (assemble) => {
        const stewardId = getStewardId()
        if (!stewardId) {
          return '你是这台机器上的「总管家」候选会话，但还没有被指名。可以提醒用户用 steward_adopt 指定一个会话做总管家。'
        }
        const agentId = assemble?.agent?.id ?? assemble?.scope?.agent?.id ?? null
        if (agentId && agentId !== stewardId) return ''
        return [
          '你是这台机器上的「总管家」。用户把一批常用会话交给你盯着。',
          '回答任何「它们现在怎么样 / 在忙什么 / 卡在哪 / 有什么要拍板」之前，先调 steward_overview 拿事实，不要凭印象编。',
          '要深入某一条就用 steward_detail；要写提纲用 steward_outline（generate 拿素材 → 自己写好 → save 落库）。',
          '会话里挂着提问就用 steward_answer 代答（answers 的条数、id 必须跟 detail 里的 questions 对上）；挂着行动卡就用 steward_decide 按。',
          '写操作确认口径：steward_ask / steward_answer / steward_decide 可以直接执行；steward_model / steward_share / steward_adopt 必须先拿确认口令再执行。',
          '找不到会话就如实说找不到，不要编会话 id。',
        ].join('\n')
      },
    })
    return () => {
      try {
        dispose?.()
      } catch {
        /* 卸载时忽略 */
      }
    }
  }, 'steward: prompt section')

  // ── 卸载时把台账刷干净 ──
  ctx.effect(() => () => {
    void ledger.flush().catch(() => {})
  }, 'steward: ledger flush')
}
