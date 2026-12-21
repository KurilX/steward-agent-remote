import { byTag, tagged } from './groups.js'
import { agenda } from './planner.js'
import { memos } from './memo.js'

export async function collectBoard(ctx, state, rows) {
  rows.sort(byTag)
  const summary = state.digest?.summary
  const byId = new Map((summary?.rows || []).map(row => [row.sessionId,row]))
  for (const row of rows) {
    row.outline = state.outline?.[row.sessionId]?.outline || row.outline || ''
    row.brief = byId.get(row.sessionId)
    row.lastLine = row.brief?.situation || row.outline || row.model?.label || ''
  }
  return { jobs:agenda(state), memos:memos(state).map(m=>({...m,project:tagged(m.tag || state.watch[m.sessionId]?.tag,m.project||'')})).sort((a,b)=>a.project.localeCompare(b.project)), summaryTime:summary?.generatedAt }
}

export function timeline(rows, jobs = []) {
  const events = jobs.filter(j=>j.status !== 'planned').map(j=>({
    at:j.end || j.start || j.sent || j.at, label:j.label, title:tagged(j.tag,j.text), note:j.note,
  }))
  for (const row of rows) {
    if (Number.isFinite(row.updatedAt) && row.updatedAt>0) events.push({
      at:row.updatedAt, label:'最近活动', title:tagged(row.tag,row.display || row.sessionId), note:row.brief?.situation || row.model?.label,
    })
  }
  return events.sort((a,b)=>b.at-a.at)
}
