// Free-form summary text is never a command to add a user task.
const field = (s,max=360) => typeof s === 'string' && s.trim().length <= max ? s.trim().replace(/\s+/g,' ') : ''
const concrete = s => !!s && !/^(?:无|暂无|待定|未知|不详|最新版?|本次|当前|unknown|latest|none|n\/a|[-—]+)$/i.test(s)

export function deliveryRecord(raw) {
  if (raw?.status !== 'delivered' || raw.requiresHuman !== true) return null
  const artifact=field(raw.artifact,300), version=field(raw.version,160)
  const check=field(raw.check), evidence=field(raw.evidence,480)
  if (![artifact,check,evidence].every(concrete) || check.length<4 || evidence.length<4 || (raw.version && !concrete(version))) return null
  return {status:'delivered',requiresHuman:true,artifact,version,check,evidence}
}

export function summarySignals(hit,item) {
  const material=String(item.patrolObservation ?? item.materialText ?? '').slice(item.patrolTurn ? -8000 : -1600).replace(/\s+/g,' ')
  const dr=deliveryRecord(hit.delivery)
  const delivery=dr && [dr.artifact,dr.version,dr.evidence,dr.check].every(x=>!x || material.includes(x)) ? dr : null
  const p=hit.patrol
  let patrol=null
  if (p && typeof p==='object' && !Array.isArray(p)) {
    const evidence=field(p.evidence,480),issueKey=field(p.issueKey,160)
    let status=['healthy','anomaly','recovered'].includes(p.status) ? p.status : 'unknown'
    if (!concrete(evidence) || !material.includes(evidence)) status='unknown'
    if (['anomaly','recovered'].includes(status) && !concrete(issueKey)) status='unknown'
    const pending=item.pendingQuestions>0 || item.pendingCards>0 || item.pendingSummary?.length || item.attention?.length
    if (pending && ['healthy','recovered'].includes(status)) status='unknown'
    patrol={status,issueKey,severity:['warning','critical'].includes(p.severity)?p.severity:'info',detail:field(p.detail)||evidence,evidence}
  }
  return {delivery,patrol,acceptance:delivery ? [delivery.artifact,delivery.version,delivery.check].filter(Boolean).join(' · ') : '无'}
}
