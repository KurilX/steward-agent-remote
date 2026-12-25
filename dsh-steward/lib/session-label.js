// User-visible grouping only. Never let classification grant/revoke the assistant role.
const ROLE = '管家助手'

function clean(s, max, what) {
  if (typeof s !== 'string' || !s.trim() || s.trim().length > max ||
      /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(s))
    throw Error(what+'无效')
  return s.trim()
}
function visible(ctx,id) {
  try { const access=ctx.get('remoteAccess');return !access || access.allows({kind:'session',id})===true }
  catch {return false}
}
export function labelPlan({ctx,state,owner,session,label}) {
  if (!owner || owner!==state.settings.stewardId || !visible(ctx,owner)) throw Error('总管家未绑定或不可访问。')
  const selector=clean(session,200,'目标会话'), next=clean(label,32,'标签（1–32 字符）')
  if(next.normalize('NFKC')===ROLE)throw Error('“管家助手”是身份，不能用普通标签授予权限。')
  const entries=Object.entries(state.watch).filter(([id,r])=>id===r.sessionId&&id!==owner&&visible(ctx,id))
  const exact=entries.filter(([id])=>id===selector)
  const hits=exact.length?exact:entries.filter(([,r])=>r.alias===selector)
  if(hits.length!==1)throw Error(hits.length?'别名有重名，请给出准确的会话 ID，未改动。':'未找到可访问的常用会话。请提供准确 ID 或唯一完整别名。')
  const [id,row]=hits[0],helper=row.tag===ROLE
  return {id,owner,selector,next,helper,before:(helper?row.customLabel:row.tag)||'',alias:row.alias||id}
}
export function labelResult(p,changed) {
  return {done:true,changed,sessionId:p.id,tag:p.next,message:(changed?'已设置':'已是')+'：'+p.alias+' →「'+p.next+'」'+(p.helper?'（保留管家助手身份）':'')+'。'}
}
export async function persistLabel({ctx,ledger,plan,authorized,channel}) {
  return ledger.mutate(s=>{
    if(!authorized())throw Error('本次所有者授权已改变，未写入。')
    const p=labelPlan({ctx,state:s,owner:plan.owner,session:plan.selector,label:plan.next})
    if(p.id!==plan.id||p.helper!==plan.helper)throw Error('目标会话或其身份已变化，请重试。')
    if(p.before===p.next)return labelResult(p,false)
    if(p.before!==plan.before)throw Error('标签已被其他操作修改，请重新确认。')
    const row=s.watch[p.id]
    if(p.helper)row.customLabel=p.next
    else row.tag=p.next
    s.settings.tags=[...new Set([ROLE,...s.settings.tags||[],p.next])]
    s.audit.push({at:new Date().toISOString(),stewardId:p.owner,action:'session.label',target:p.id,
      before:{tag:p.before},after:{tag:p.next},confirmation:channel})
    if(s.audit.length>500)s.audit.splice(0,s.audit.length-500)
    return labelResult(p,true)
  })
}
export const labelCommandHelp='用法：/tag 会话ID或唯一完整别名 | 自进化'
export function parseLabelCommand(text){
  if(!/^\/tag(?:\s|$)/i.test(text.trim()))return null
  const parts=text.trim().slice(4).split('|').map(s=>s.trim())
  return parts.length===2&&parts.every(Boolean)?{session:parts[0],label:parts[1]}:{error:labelCommandHelp}
}
export async function runLabelTool({ctx,ledger,getStewardId},args,exec){
  const owner=getStewardId()
  const allowed=()=>{try{return !!owner&&exec?.agent?.id===owner&&!exec.parent&&!exec.signal?.aborted&&
    getStewardId()===owner&&ctx.get('agents')?.get(owner)===exec.agent}catch{return false}}
  try{
    if(!allowed())throw Error('仅绑定的总管家可在自身会话调用。')
    const p=labelPlan({ctx,state:ledger.snapshot(),owner,...{session:args.session,label:args.label}})
    if(p.before===p.next)return labelResult(p,false)
    const approval=ctx.get('approval')
    if(!approval?.request)throw Error('宿主未提供所有者确认；也可在所有者面板或绑定飞书私聊发送 '+labelCommandHelp)
    const reason='将 '+p.alias+'（'+p.id+'）的普通标签从「'+(p.before||'未设置')+'」改为「'+p.next+'」'+(p.helper?'，保留管家助手身份':'')+'。'
    const outcome=await approval.request({agent:exec.agent,toolName:'steward_session_tag',callId:exec.callId,reason,signal:exec.signal})
    if(outcome!=='allowed-once')throw Error('未获得本次所有者确认，未写入。可在绑定飞书私聊或所有者面板直接发送 /tag '+p.id+' | '+p.next)
    return await persistLabel({ctx,ledger,plan:p,authorized:allowed,channel:'host-allowed-once'})
  }catch(e){return {done:false,changed:false,message:e.message}}
}
