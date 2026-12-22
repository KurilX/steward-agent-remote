import { createHash, randomUUID } from 'node:crypto'

const clean = text => String(text ?? '').trim().replace(/\s+/g, ' ')
const key = text => clean(text).replace(/[。.!！\s]+$/g, '')

export function memos(state) {
  const owner = state.settings.stewardId
  return (state.memos || []).filter(m => owner && m.owner === owner &&
    (!m.sessionId || (m.sessionId !== owner && Object.hasOwn(state.watch || {}, m.sessionId))))
}

function insert(state, kind, text, source, row, tag='') {
  const owner = state.settings.stewardId
  const title = clean(text)
  if (!owner) throw new Error('请先指定总管家')
  if (!title || title.length > 1600) throw new Error('事项须为 1–1600 字')
  if (!['todo','review'].includes(kind)) throw new Error('请选择待办或待验收')
  state.memos ||= []
  const hit = state.memos.find(m => m.owner === owner && m.kind === kind &&
    (source==='汇总' || (m.tag||'')===tag) && key(m.text) === key(title) && ((m.sessionId || null) === (row?.sessionId || null) && (source === '汇总' || !m.doneAt)))
  if (hit) return hit
  const id = source === '汇总' ? createHash('sha256').update(JSON.stringify([owner,row.sessionId,kind,key(title)])).digest('hex').slice(0,32) : randomUUID()
  const item = { id, owner, kind, tag, text:title, source, createdAt:Date.now(), doneAt:null,
    sessionId:row?.sessionId || null, project:row?.display || '' }
  state.memos.unshift(item)
  return item
}

// 保留汇总原文。已勾选的同一条验收项不因刷新汇总而重新打开。
export function captureReviews(state) {
  if (!state.settings.stewardId) return
  for (const row of state.digest?.summary?.rows || []) {
    if (!row?.sessionId || row.sessionId === state.settings.stewardId || !Object.hasOwn(state.watch || {},row.sessionId)) continue
    const text = clean(row.acceptance)
    if (!text || /^(无|暂无|无待验收事项|暂无待验收事项|无需验收|无待验收|无须验收|[-—]+|n\/a)[。.!！]?$/i.test(text)) continue
    insert(state,'review',text.slice(0,1600),'汇总',row)
  }
}

export async function editMemo(ledger, input, source = '面板') {
  const { action, kind, text, id, done } = input
  if (action === 'list') return memos(ledger.snapshot())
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
