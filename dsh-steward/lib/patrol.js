import { createHash } from 'node:crypto'
import { readDecisionProjections, readState } from './observe.js'
import { summarizeSessionsWithModel } from './summary.js'

export const patrolMode = settings => settings?.patrolNotify !== 'all'
const plain = value => typeof value === 'string' ? value.trim().slice(0,600) : ''
const severityRank = {info:0, warning:1, critical:2}
const success = reason => ['completed','success','stop'].includes(reason)
export function scheduledSource(data) {
  if (data?.source?.kind !== 'schedule') return null
  const id = data.source.taskId ?? data.source.scheduleId ?? data.source.jobId
  return typeof id === 'string' && id ? id.slice(0,200) : 'schedule'
}
export async function classifyPatrol(ctx, ledger, item) {
  if (!success(item.reason)) return {status:'anomaly', issueKey:'execution-failed',severity:'critical',detail:'定时任务未正常结束：'+item.reason}
  if (!item.reply?.trim()) return {status:'unknown', issueKey:'unverified',severity:'warning',detail:'本轮无可读的检查结果，请核对。'}
  try {
    const [pending,sessionState]=await Promise.all([readDecisionProjections(ctx,item.sessionId),readState(ctx,item.sessionId)])
    const queuedQuestion=(ledger.snapshot().questions||[]).some(q=>q.owner===ledger.snapshot().settings.stewardId && (q.sessionId===item.sessionId||q.root===item.sessionId))
    const hasDecision=queuedQuestion||pending.questions.length>0||pending.cards.length>0||sessionState?.pendingInput?.length>0
    const previous=(ledger.snapshot().patrolIncidents||[]).filter(i=>i.owner===ledger.snapshot().settings.stewardId&&i.sessionId===item.sessionId&&i.schedule===item.schedule&&i.status!=='recovered').slice(-10).map(i=>({issueKey:i.issueKey,status:i.status,detail:i.detail}))
    const result = await summarizeSessionsWithModel(ctx, ledger.snapshot().settings.stewardId,
      [{sessionId:item.sessionId, display:item.title, materialText:'【宿主确认本轮来源为定时任务】\n本轮指令：'+(item.instruction||'').slice(-400)+'\n本轮最终回复：'+item.reply.slice(-8000), status:'idle', patrolTurn:true, patrolOpen:previous,patrolObservation:item.reply.slice(-8000),pendingQuestions:pending.questions.length+(queuedQuestion?1:0),pendingCards:pending.cards.length}], ledger)
    const row = result.rows[0]
    // 定时任务也可能实际交付产物；不能静默掉真正的交付和提问。
    if (!row?.patrol) return null
    const notifyNormal=Boolean(hasDecision||row.delivery||(row.decisions && !['无','—'].includes(row.decisions)))
    if (item.reply.length>8000 && ['healthy','recovered'].includes(row.patrol.status)) return {status:'unknown',issueKey:'unverified',severity:'warning',detail:'本轮回复超出完整检查预算，不能确认正常或恢复。',notifyNormal}
    return {...row.patrol,notifyNormal}
  } catch {
    return {status:'unknown',issueKey:'unverified',severity:'warning',detail:'无法提取本轮定时检查的可信结论，请核对。'}
  }
}

// 只依赖结构化状态和稳定问题标识，不用自由文本匹配去判断恢复。
// 同一问题更新原记录；恢复必须是同一个 issueKey 的显式恢复。
export function recordPatrol(state, item, signal, at=Date.now()) {
  const owner=state.settings.stewardId
  if (!owner || !Object.hasOwn(state.watch || {}, item.sessionId) || !signal) return null
  if (signal.status==='healthy') return {healthy:true}
  const key=plain(signal.issueKey).normalize('NFKC').toLowerCase()
  if (!key && signal.status==='recovered') return null
  const id = 'patrol-'+createHash('sha256').update(JSON.stringify([owner,item.sessionId,item.schedule,key||'unverified'])).digest('hex').slice(0,32)
  state.patrolIncidents ||= []
  let incident=state.patrolIncidents.find(i=>i.id===id)
  const status=signal.status==='recovered'?'recovered':signal.status==='anomaly'?'anomaly':'unknown'
  if (status==='recovered' && !incident) return null
  const severity=Object.hasOwn(severityRank,signal.severity)?signal.severity:'warning'
  const previous=incident?.status
  const escalated=incident && severityRank[severity]>severityRank[incident.peakSeverity||incident.severity]
  if (!incident) {
    incident={id,owner,sessionId:item.sessionId,schedule:item.schedule,issueKey:key||'unverified',openedAt:at,count:0}
    state.patrolIncidents.push(incident)
  }
  const transition=!previous || previous!==status || escalated
  const detail=plain(signal.detail)||'结果未确认'
  // 一轮重放不会增加计数，也不会重新打开已恢复问题。
  if (item.runId && (incident.runId===item.runId || incident.runs?.includes(item.runId))) return {incident,transition:false,replayed:true}
  Object.assign(incident,{status,severity,peakSeverity:previous==='recovered'||!previous||escalated?severity:incident.peakSeverity||incident.severity||severity,
    detail,title:item.title,updatedAt:at,count:incident.count+1,runId:item.runId||null,
    recoveredAt:status==='recovered'?at:null})
  if (item.runId) incident.runs=[...(incident.runs||[]),item.runId].slice(-40)
  if (transition) incident.transitionAt=at
  return {incident,transition}
}

export function patrolAgenda(state) {
  const owner=state.settings.stewardId
  return (state.patrolIncidents||[]).filter(i=>owner&&i.owner===owner&&Object.hasOwn(state.watch||{},i.sessionId)).map(i=>({
    id:i.id,sessionId:owner,targets:[i.sessionId],at:i.openedAt,end:i.updatedAt,
    text:'定时巡查 · '+(i.title||i.sessionId)+' · '+(i.status==='recovered'?'已恢复':i.status==='anomaly'?'异常':'结论未知'),
    note:i.detail+'（'+i.count+' 次观察）',patrolStatus:i.status,status:i.status==='recovered'?'done':i.status==='anomaly'?'failed':'unknown',
  }))
}
