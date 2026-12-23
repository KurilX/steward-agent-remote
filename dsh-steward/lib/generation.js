import { readModelCatalog } from './observe.js'

export function generationConfig(settings, kind) {
  const saved = settings?.generation?.[kind]
  // 老版联动开关只影响提纲和汇总。
  const auto = saved?.auto ?? (kind === 'timeline' || settings?.autoDigest?.enabled !== false)
  return { auto, selection: saved?.selection ?? null }
}

export async function saveGeneration(ctx, ledger, input) {
  const { kind, auto, selection } = input
  if (!['timeline','outline','summary','completion'].includes(kind)) throw new Error('未知生成任务')
  if (kind === 'completion' && auto !== undefined) throw new Error('任务完成总结沿用完成通知开关')
  const patch = {}
  if (auto !== undefined) {
    if (typeof auto !== 'boolean') throw new Error('请指定是否自动生成')
    patch.auto = auto
  }
  if (selection === null) patch.selection = null
  else if (selection !== undefined) {
    const { provider, model } = selection
    if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()) {
      throw new Error('请指定模型服务商和模型')
    }
    const catalog = await readModelCatalog(ctx)
    if (!catalog?.groups?.some(group => group.id === provider && group.models?.some(item => item.id === model))) {
      throw new Error('模型已不在 DSH 目录中，请刷新后重新选择')
    }
    patch.selection = { provider, model }
  }
  if (!Object.keys(patch).length) throw new Error('没有可保存的设置')
  await ledger.mutate(state => {
    const settings = state.settings
    settings.generation ||= {}
    settings.generation[kind] = { ...settings.generation[kind], ...patch }
  })
  await ledger.audit({ action:'generation', target:kind, after:patch, confirmation:'n/a' })
}
