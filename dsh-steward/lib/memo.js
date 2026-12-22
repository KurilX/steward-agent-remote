import { deliveryRecord } from './summary-signals.js'
import { createHash, randomUUID } from 'node:crypto'

const clean = text => String(text ?? '').trim().replace(/\s+/g, ' ')
const key = text => clean(text).replace(/[。.!！\s]+$/g, '')

function scopedMemos(state) {
  const owner = state.settings.stewardId
  return (state.memos || []).filter(m => owner && m.owner === owner &&
    (!m.sessionId || (m.sessionId !== owner && Object.hasOwn(state.watch || {}, m.sessionId))))
}

export function memos(state) {
  return scopedMemos(state).filter(m => !m.archivedAt)
}

// 旧版汇总没有结构化验收标识，无法可靠判断是巡查还是真交付。
// 仅列出可能需要清理的旧记录，绝不自动判断、归档或预选。
function legacyReview(item) {
  return item.kind === 'review' && item.source === '汇总' && !item.reviewKey && !item.doneAt
}

function archivePreview(state) {
  const items = scopedMemos(state).filter(legacyReview)
  return { owner: state.settings.stewardId, candidates: items.filter(m=>!m.archivedAt), archived: items.filter(m=>m.archivedAt) }
}

function archiveChange(state, input, source) {
  const owner = state.settings.stewardId
  if (source !== '面板' || !owner || input.owner !== owner) throw Error('请由当前总管家面板的用户操作归档')
  const restore = input.action === 'archive.restore'
  if (!Array.isArray(input.ids) || !input.ids.length || input.ids.length > 500 || input.ids.some(id=>typeof id !== 'string' || !id)) throw Error('请明确选择 1–500 条记录')
  const ids = [...new Set(input.ids)]
  const candidates = new Map(scopedMemos(state).filter(m=>legacyReview(m) && Boolean(m.archivedAt)===restore).map(m=>[m.id,m]))
  const selected = ids.map(id=>candidates.get(id))
  // 任一记录已失效时拒绝整个批次（避免误改手工、已验收、跨主人或已变化的记录）。
  if (selected.some(m=>!m)) throw Error('含不适用或已变化的记录，请刷新预览后重新选择')
  const at = Date.now()
  for (const item of selected) {
    if (restore) {
      item.archivedAt = null
      item.restoredAt = at
    } else {
      item.archivedAt = at
      item.archiveReason = 'user-selected-legacy-review'
    }
  }
  state.audit ||= []
  state.audit.push({at:new Date(at).toISOString(), stewardId:owner, action:restore?'memo.archive.restore':'memo.archive',
    actor:source, target:owner, after:{ids}})
  if (state.audit.length>500) state.audit.splice(0,state.audit.length-500)
  return archivePreview(state)
}

function insert(state, kind, text, source, row, tag='') {
  const owner = state.settings.stewardId
  const title = clean(text)
  if (!owner) throw new Error('请先指定总管家')
  if (!title || title.length > 1600) throw new Error('事项须为 1–1600 字')
  if (!['todo','review'].includes(kind)) throw new Error('请选择待办或待验收')
  state.memos ||= []
  const hit = state.memos.find(m => m.owner === owner && m.kind === kind && !m.archivedAt &&
    (source==='汇总' || (m.tag||'')===tag) && key(m.text) === key(title) && ((m.sessionId || null) === (row?.sessionId || null) && (source === '汇总' || !m.doneAt)))
  if (hit) return hit
  const id = source === '汇总' ? createHash('sha256').update(JSON.stringify([owner,row.sessionId,kind,key(title)])).digest('hex').slice(0,32) : randomUUID()
  const item = { id, owner, kind, tag, text:title, source, createdAt:Date.now(), doneAt:null,
    sessionId:row?.sessionId || null, project:row?.display || '' }
  state.memos.unshift(item)
  return item
}

// Only an evidenced delivery becomes a review. Rephrased checks do not reopen a version.
export function captureReviews(state) {
  if (!state.settings.stewardId) return
  for (const row of state.digest?.summary?.rows || []) {
    if (!row?.sessionId || row.sessionId === state.settings.stewardId || !Object.hasOwn(state.watch || {},row.sessionId)) continue
    const d=deliveryRecord(row.delivery)
    if (!d) continue
    const reviewKey=createHash('sha256').update(JSON.stringify([state.settings.stewardId,row.sessionId,d.artifact,d.version])).digest('hex')
    state.memos ||= []
    const existing=state.memos.find(m=>m.reviewKey===reviewKey)
    const text=[d.artifact,d.version,d.check].filter(Boolean).join(' · ')
    if (existing) {
      if (!existing.doneAt && !existing.archivedAt) existing.text=text
      continue
    }
    state.memos.unshift({id:reviewKey.slice(0,32),owner:state.settings.stewardId,kind:'review',tag:'',text,source:'汇总',
      reviewKey,artifact:d.artifact,version:d.version,createdAt:Date.now(),doneAt:null,sessionId:row.sessionId,project:row.display || ''})
  }
}

export async function editMemo(ledger, input, source = '面板') {
  const { action, kind, text, id, done } = input
  if (action === 'list') return memos(ledger.snapshot())
  if (action === 'archive.preview') {
    if (source !== '面板') throw Error('请由用户预览归档')
    return archivePreview(ledger.snapshot())
  }
  if (action === 'archive' || action === 'archive.restore') return ledger.mutate(s=>archiveChange(s,input,source))
  let result
  await ledger.mutate(s => {
    const tag=input.tag||''
    if(tag && tag!=='管家助手' && !s.settings.tags?.includes(tag)) throw Error('标签无效')
    if(action==='tag' && source==='面板') {
      const item=memos(s).find(m=>m.id===id)
      if(!item) throw Error('事项已失效')
      item.tag=tag
      result=item
      return
    }
    if (action === 'add') {
      const id = input.sessionId
      if (id && (id === s.settings.stewardId || !Object.hasOwn(s.watch, id))) throw new Error('请选择常用会话')
      const row = id ? { sessionId:id, display:s.watch[id].alias || input.project || '' } : null
      result = insert(s,kind,text,source,row,tag)
      return
    }
    if (source === '管家' || action !== 'check' || typeof done !== 'boolean') throw new Error('请由用户勾选事项')
    const item = memos(s).find(m => m.id === id)
    if (!item) throw new Error('事项已失效，请刷新')
    if (done !== Boolean(item.doneAt)) item.doneAt = done ? Date.now() : null
    result = item
  })
  return result
}
