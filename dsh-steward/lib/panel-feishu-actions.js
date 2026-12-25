import {createHash} from 'node:crypto'
import {overviewPng} from './panel-overview-png.js'

const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const allowedDomain=d=>['feishu','lark'].includes(d)
const connStates=['connected','connecting','stopped','error','unconfigured']
const approvalAdvice={
 'approval-blocked':'当前 DSH 会话的审批模式为「从不询问」，宿主不会弹出一次性确认。请在本机打开该总管家的会话，点输入框底部「访问模式」，由你选「工作区内修改」；然后按需再次请求并亲自点「仅此一次」。不用修改全局权限，也不用解绑飞书。',
 'approval-denied':'未获得本次所有者确认，没有执行。不会自动重复申请。',
 'approval-cancelled':'本次 DSH 所有者审批已取消或超时。没有执行，不会自动重复申请。',
 'approval-unavailable':'当前没有可用的 DSH 人工审批入口。请打开本机的总管家会话，确认能看到原生审批卡后再决定是否重试。'
}
// The Feishu relay only reads these fixed statuses, never a model-supplied body.
export function panelFeishuApprovalNotice(action,state){
 const message=Object.hasOwn(approvalAdvice,state)?approvalAdvice[state]:null
 if(!message||!['overview','connect'].includes(action))return ''
 if(action==='overview'&&state==='approval-blocked')return '未上传或发送飞书统计图。当前模型会话的审批为「从不询问」。若要固定统计图，请在已绑定的飞书私聊直接发送「把总览图发我」，不用更改 DSH；从这里发仍需原生审批。'
 return (action==='overview'?'未上传或发送飞书统计图。':'未发起飞书连接或重绑。')+' '+message
}
// Official DSH: current Session override, then configured default. If not introspectable,
// rely on approval.request itself; missing information is never treated as a grant.
function effectiveApprovalPolicy(approval,agent){
 try{
   const override=agent?.session?approval?.overrideOf?.(agent.session):undefined
   if(override==='ask'||override==='never')return override
   const configured=approval?.config?.policy
   return configured==='ask'||configured==='never'?configured:null
 }catch{return null}
}
const results={
 sent:'飞书已返回统计总览图的消息回执。',unknown:'无法确认飞书是否已收到，未自动补发。请先查看已绑定的私聊。',
 connected:'已核实长连接在线。',connecting:'握手已发起，尚未确认在线。',unchanged:'已在线或正在连接，没有重复启动。',
 rejected:'飞书拒绝了操作，没有自动重试。',scope:'所有者、绑定、工作区范围或配置已改变，请重新预览。',
 unavailable:'未就绪，未发送。请在本机检查已配置并绑定的机器人。'}
function bound(c){
 const domain=c?.domain??'feishu'
 if(!allowedDomain(domain)||!c?.appId||!c?.boundOpenId||!c?.boundChatId||!c?.boundAt)return null
 return {appId:c.appId,openId:c.boundOpenId,chatId:c.boundChatId,boundAt:c.boundAt,domain}
}
const same=(a,b)=>!!a&&!!b&&a.appId===b.appId&&a.openId===b.openId&&a.chatId===b.chatId&&a.boundAt===b.boundAt&&a.domain===b.domain
function delivered(state){return ['sent','connected','unchanged'].includes(state)}
function response(state,message){return {done:delivered(state),state,message:message??results[state]??'操作未完成。'}}
function trimAudit(s,owner,action,state){
 s.audit.push({at:new Date().toISOString(),stewardId:owner,action:'panel.feishu.'+action,target:'已绑定的飞书私聊',after:{state},confirmation:'host-allowed-once'})
 if(s.audit.length>500)s.audit.splice(0,s.audit.length-500)
}
function keySet(s,ctx){
 const perms=ctx.get('remoteAccess')
 return Object.keys(s.watch||{}).filter(id=>!perms||perms.allows({kind:'session',id})===true).sort()
}
export function createPanelFeishuActions(deps){
 const active=new Set()
 return ['overview','connect'].map(action=>{
  const name='steward_feishu_'+action, isImage=action==='overview'
  return {name,description:isImage?'预览并在所有者单次确认后发送纯计数 PNG 到已绑定的飞书私聊。不含标题、正文或文件。':'预览或申请连接既有、已绑定的飞书机器人；不会创建、更换绑定或录入密钥。',
   parameters:{preview:{type:'boolean',description:'true 只预览；默认需要宿主的本次人工确认。'}},
   output:{schema:{type:'object',properties:{done:{type:'boolean'},state:{type:'string'},message:{type:'string'}},required:['done','state','message']},render:(_,v)=>[{type:'text',text:v.message}]},
   timeoutMs:180000,isConcurrencySafe:()=>false,presentCall:()=>({card:'generic',title:isImage?'飞书 · 发送会话统计总览图':'飞书 · 连接已绑定机器人',kind:'other'}),
   async execute(args={},exec){
    let busy=null,invokedGateway=false
    try{
     if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>k!=='preview')||('preview' in args&&typeof args.preview!=='boolean'))
       return response('invalid','只接收可选 preview；不接受目标、凭据、路径或自定义内容。')
     const ctx=deps.getCtx(),ledger=deps.ledger,owner=deps.getStewardId()
     const authorized=()=>!!owner&&!!exec?.agent&&exec.agent.id===owner&&ctx.get('agents')?.get(owner)===exec.agent&&deps.getStewardId()===owner&&!exec.parent&&!exec.signal?.aborted
     if(!authorized())return response('denied','仅当前已绑定的主管家本人会话可以申请。')
     const first=ledger.snapshot(),to=bound(first.settings.feishu)
     const canReadOwner=()=>{const access=ctx.get('remoteAccess');return !access||access.allows({kind:'session',id:owner})===true}
     if(!to||!deps.feishu||!canReadOwner())return response('unavailable')
     const ids=keySet(first,ctx), scope=digest(ids)
     const guard=()=>{try{const st=ledger.snapshot();return authorized()&&same(to,bound(st.settings.feishu))&&canReadOwner()&&(!isImage||(st.settings.feishu?.enabled===true&&digest(keySet(st,ctx))===scope))}catch{return false}}
     if(!guard())return response('scope')
     if((typeof exec.callId!=='string'||!exec.callId||exec.callId.length>256)&&!args.preview)return response('denied','缺少宿主调用编号。')
     const key=digest([owner,to,action,exec.callId])
     const prior=()=>ledger.snapshot().panelFeishuActions?.find(r=>r.key===key)
     const known=prior();if(!args.preview&&known)return response(known.state==='sending'?'unknown':known.state)
     const gateway=deps.feishu
     const status=gateway.status();if(!status.hasSecret||!status.sdkAvailable)return response('unavailable')
     const state=connStates.includes(status.state)?status.state:'unconfigured'
     if(!args.preview&&!isImage&&['connected','connecting'].includes(state))return response('unchanged')
     const denied=reason=>{
       try{gateway.notePanelApprovalStatus?.(owner,exec.callId,action,reason)}catch{ /* native result remains authoritative */ }
       return response(reason,panelFeishuApprovalNotice(action,reason))
     }
     const approval=args.preview?null:ctx.get('approval')
     if(!args.preview&&effectiveApprovalPolicy(approval,exec.agent)==='never')return denied('approval-blocked')
     if(!args.preview&&typeof approval?.request!=='function')return denied('approval-unavailable')
     const counts=isImage?await gateway.panelOverviewCounts(ids):null
     if(!guard())return response('scope')
     const png=isImage?overviewPng(counts):null
     const preview=isImage?'将向当前已绑定的所有者飞书私聊发送一张统计图。常用 '+counts.total+'、工作中 '+counts.working+'、待处理 '+counts.attention+'、空闲 '+counts.idle+'。不附带会话名称、对话或业务文件。':'将使用已有配置连接已绑定的机器人。成功发起后将沿用宿主的保持连接和开机重连设置；不改变接收者、应用或凭据。当前状态：'+({connected:'在线',connecting:'连接中',stopped:'已停止',error:'异常',unconfigured:'未配置'}[state])+'。'
     if(args.preview)return response('preview',preview+'（仅预览，尚未执行）')
     const lock=digest([owner,to,action]);if(active.has(lock))return response('pending','同一操作正在确认或执行，请勿重复提交。')
     busy=lock;active.add(lock)
     // The native approval service is the only source of a grant.
     if(effectiveApprovalPolicy(approval,exec.agent)==='never')return denied('approval-blocked')
     let outcome
     try{outcome=await approval.request({agent:exec.agent,toolName:name,callId:exec.callId,reason:preview,signal:exec.signal})}
     catch{return denied('approval-unavailable')}
     if(outcome!=='allowed-once')return denied(outcome==='rejected'?(effectiveApprovalPolicy(approval,exec.agent)==='never'?'approval-blocked':'approval-denied'):outcome==='cancelled'?'approval-cancelled':'approval-unavailable')
     if(!guard())return response('scope')
     const acquired=await ledger.mutate(s=>{
       if(!guard())return false
       const rows=s.panelFeishuActions??=[]
       if(rows.some(r=>r.key===key))return false
       // Keep crash-uncertain sends; never replay the same host call across restart.
       if(rows.length>=1024){const i=rows.findIndex(r=>r.state!=='sending'&&r.state!=='unknown');if(i<0)return false;rows.splice(i,1)}
       rows.push({key,state:'sending'});trimAudit(s,owner,action,'authorized');return true
     })
     if(!acquired)return response('unknown','已有操作或授权发生变化；没有再次提交。')
     let final='unknown'
     try{
       if(!guard())final='scope'
       else{
         invokedGateway=true
         final=isImage?await gateway.sendApprovedPanelOverview(to,png,guard,key.slice(0,32)):await gateway.connectApprovedBound(to,guard)
       }
       if(!Object.hasOwn(results,final))final='unknown'
     }catch{final='unknown'}
     await ledger.mutate(s=>{const row=s.panelFeishuActions?.find(r=>r.key===key);if(row)row.state=final;trimAudit(s,owner,action,final)})
     return response(final)
    }catch{return invokedGateway?response('unknown','无法确认执行结果。不会自动重试，请先核对本机或绑定飞书的状态。'):response('unavailable',isImage?'发出前遇到错误，没有上传或发送统计图。':'开始前遇到错误，没有发起飞书连接。')}
    finally{if(busy)active.delete(busy)}
   }}
 })
}
