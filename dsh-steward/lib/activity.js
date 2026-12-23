// 置顶优先：置顶会话不参与活跃度排序，始终排在非置顶会话之前；
// 同一置顶层级内再按状态、最近活动降序，完全相同则保持原顺序。
export function activityOrder(a,b) {
  const pin=(a?.pinned===true?0:1)-(b?.pinned===true?0:1)
  if(pin) return pin
  const rank=row=>row.status==='working'?0:row.status==='needs-you'?1:row.status==='queued'?2:3
  return rank(a)-rank(b) || (b.updatedAt||0)-(a.updatedAt||0)
}

export async function scheduleTargets(ctx,{signal,strict=false}={}) {
  const ids=new Set()
  try {
    signal?.throwIfAborted()
    const tasks=await ctx.get('schedule')?.catalog?.()
    signal?.throwIfAborted()
    for(const job of tasks||[]) {
      const target=job.target?.sessionId
      if(target && (job.executionActive || (job.status==='active' && (['every','daily','weekly','cron','rrule','recurring'].includes(job.kind))))) ids.add(target)
    }
  } catch(e) { if(strict)throw e }
  return ids
}

export async function backgroundReason(ctx,id,scheduled,{signal,strict=false}={}) {
  try {
    signal?.throwIfAborted()
    const jobs=await ctx.get('jobs')?.list?.(id)
    signal?.throwIfAborted()
    if(jobs?.some(job=>job.owner===id && ['running','stopping'].includes(job.status))) return '后台进程'
  } catch(e) { if(strict)throw e }
  if(scheduled.has(id)) return '定时监控'
  try {
    const terminals=ctx.get('terminalController')
    const list=await terminals?.list?.(id)
    signal?.throwIfAborted()
    for(const t of list||[]) {
      signal?.throwIfAborted()
      if(t.state!=='running') continue
      const agent=ctx.get('agents')?.get?.(id)
      const activity=agent && terminals.inspectActivity ? await terminals.inspectActivity(agent,t.id) : 'unknown'
      if(activity==='busy' || (activity==='unknown' && t.origin==='agent' && !t.agentReleased)) return '后台终端'
    }
  } catch(e) { if(strict)throw e }
  return ''
}

export function liveRows(rows,state) {
  const waiting=(state.questions||[]).filter(q=>q.owner===state.settings.stewardId)
  const decided=new Set((state.decisions||[]).filter(d=>d.status==='answered').map(d=>JSON.stringify([d.sessionId,d.callId])))
  for(const row of rows) {
    const tree=[row,...(row.children||[])]
    for(const r of tree) {
      r.pendingItems=(r.pendingItems||[]).filter(p=>!decided.has(JSON.stringify([r.sessionId,p.callId])))
      for(const q of waiting.filter(q=>q.sessionId===r.sessionId || (q.root===r.sessionId && !tree.some(c=>c.sessionId===q.sessionId)))) {
        if(!r.pendingItems.some(p=>p.callId===q.callId && (p.sessionId||r.sessionId)===q.sessionId)) {
          r.pendingItems.push({kind:'question',sessionId:q.sessionId,callId:q.callId,text:q.text,state:q.state})
        }
      }
      r.pendingQuestions=r.pendingItems.filter(p=>p.kind==='question').length
      r.pendingSummary=r.pendingItems.map(p=>p.text||p.title).filter(Boolean)
      if(r.pendingItems.length || r.pendingInput?.length) r.status='needs-you'
      else if(r.status==='needs-you') r.status=r.running?'working':r.statePending?'unknown':'idle'
    }
    const children=row.children||[]
    children.sort(activityOrder)
    if(children.some(c=>c.status==='needs-you')) {
      row.status='needs-you'
      row.pendingSummary.push(...children.flatMap(c=>c.pendingSummary))
    } else if(row.status!=='needs-you' && children.some(c=>c.status==='working')) row.status='working'
    for(const c of children) if(c.updatedAt>row.updatedAt) row.updatedAt=c.updatedAt
  }
  // 0.7.1：总管家永远在顶层第一行，其余按置顶与活跃度排序。
  const stewardId=state?.settings?.stewardId
  const isSteward=row=>stewardId && row?.sessionId===stewardId ? 0 : 1
  return rows.sort((a,b)=>{
    return isSteward(a)-isSteward(b) || activityOrder(a,b)
  })
}

export function decisionTodos(rows) {
  const items=new Map()
  for(const root of rows) for(const row of [root,...(root.children||[])]) {
    const pending=row.pendingItems?.length?row.pendingItems:row.pendingInput?.length?[{text:'有待处理的输入',callId:'input'}]:[]
    for(const hit of pending) {
      const sessionId=hit.sessionId||row.sessionId
      const id='pending:'+JSON.stringify([sessionId,hit.callId])
      items.set(id,{id,kind:'todo',source:'待拍板',dynamic:true,callId:hit.callId,sessionId,
        project:row.display,tag:row.tag||root.tag||'',text:hit.text||hit.title||'待回答',doneAt:null})
    }
  }
  return [...items.values()]
}

export function liveSummary(summary,rows,state) {
  const byId=new Map((summary?.rows||[]).map(item=>[item.sessionId,item]))
  const result=[]
  for(const row of rows) {
    if(row.sessionId===state.settings.stewardId) continue
    const saved=byId.get(row.sessionId)
    if(!saved && !row.pendingSummary?.length) continue
    result.push({...saved,sessionId:row.sessionId,display:row.display,tag:row.tag,status:row.status,
      updatedAt:row.updatedAt,decisions:row.pendingSummary?.join(' / ') || (row.statePending||row.childrenPending?'待核实':'无'),
      situation:saved?.situation||'等待回答',acceptance:saved?.acceptance||'无'})
    byId.delete(row.sessionId)
  }
  if(!rows.length) for(const r of byId.values()) if(r.sessionId!==state.settings.stewardId) result.push(r)
  return result.length?{...summary,rows:result,count:result.length}:null
}

export function pendingOutline(outline,rows) {
  const lines=rows.filter(r=>r.pendingSummary?.length).map(r=>'- 【'+(r.tag?r.tag+' / ':'')+r.display+'】'+r.pendingSummary.join(' / '))
  return lines.length?(outline?outline+'\n':'')+'待回答：\n'+lines.join('\n'):outline
}
