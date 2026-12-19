import { agenda } from './planner.js'
import { memos } from './memo.js'

export async function collectBoard(ctx, state, rows) {
  const summary = state.digest?.summary
  const byId = new Map((summary?.rows || []).map(row => [row.sessionId,row]))
  for (const row of rows) {
    row.outline = state.outline?.[row.sessionId]?.outline || row.outline || ''
    row.brief = byId.get(row.sessionId)
    row.lastLine = row.brief?.situation || row.outline || row.model?.label || ''
  }
  return { jobs:agenda(state), memos:memos(state), summaryTime:summary?.generatedAt }
}

export function timeline(rows, jobs = []) {
  const events = jobs.filter(j=>j.status !== 'planned').map(j=>({
    at:j.end || j.start || j.sent || j.at, label:j.label, title:j.text, note:j.note,
  }))
  for (const row of rows) {
    if (Number.isFinite(row.updatedAt) && row.updatedAt>0) events.push({
      at:row.updatedAt, label:'最近活动', title:row.display || row.sessionId, note:row.brief?.situation || row.model?.label,
    })
  }
  return events.sort((a,b)=>b.at-a.at)
}
