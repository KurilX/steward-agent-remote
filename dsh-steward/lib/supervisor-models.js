// Recovery is a control-plane operation. Never retry the prompt or guess eligibility from text.
import { randomUUID } from 'node:crypto'
import { readModelCatalog, modelOf, NO_ABORT_SIGNAL } from './observe.js'
const eligible=new Set(['RATE_LIMIT','SERVER','UNKNOWN_MODEL','MODEL_UNSUPPORTED'])
const same=(a,b)=>a && b && a.provider===b.provider && a.model===b.model
const label=x=>x ? x.provider+'/'+x.model : '未设置'
export function createSupervisorModels({getCtx,ledger,notify}) {
  const id=()=>ledger.snapshot().settings.stewardId
  let lease=false, epoch=0, attempt=null, position=null, activeStep=null, probe=null, userMessages=0
  const probes=new Map()
  const recipient=()=>{const c=ledger.snapshot().settings.feishu;return c?.boundOpenId?{openId:c.boundOpenId,appId:c.appId,chatId:c.boundChatId,boundAt:c.boundAt}:null}
  async function catalog(){return (await readModelCatalog(getCtx())).groups.flatMap(g=>(g.models||[]).map(m=>({provider:g.id,model:m.id})))}
  async function current(s){const rows=await getCtx().get('sessionController').list({},NO_ABORT_SIGNAL);return modelOf(rows.items?.find(r=>r.sessionId===s))}
  async function resolve(value){const found=(await catalog()).filter(m=>label(m)===value);if(found.length!==1)throw Error('模型不在宿主可用目录，未切换');return found[0]}
  async function control(fn){if(lease)throw Error('模型操作正在进行，请稍后重试');lease=true;try{return await fn()}finally{lease=false}}
  async function configure(key) {
    return control(async()=>{const s=id();if(!s)throw Error('未指定总管家')
      const model=key?await resolve(key):null
      if(id()!==s)throw Error('总管家已改变')
      await ledger.mutate(d=>{d.settings.supervisorFallback=model?{sessionId:s,...model}:null})
      await ledger.audit({action:'model-fallback-config',target:s,after:model})
      return {message:model?'已设置兜底：'+key:'已关闭模型兜底'}})
  }
  async function ping(s,to) {
    const controller=getCtx().get('sessionController')
    const state=await controller.state({sessionId:s},NO_ABORT_SIGNAL)
    if(id()!==s||state?.running!==false||!Array.isArray(state.queue)||state.queue.length||!Array.isArray(state.pendingInput)||state.pendingInput.length)
      return '未发送探活：队列、运行状态或待确认项不允许自动发送。不会重放原任务。'
    const requestId='steward-ready-'+randomUUID()
    for(const [k,v] of probes)if(v.expires<Date.now())probes.delete(k)
    if(to&&probes.size<16)probes.set(requestId,{to,s,expires:Date.now()+120000})
    let result
    try{result=await controller.prompt({sessionId:s,mode:'queue',requestId,content:[{type:'text',text:'连接探活。只回复「总管家已就绪」，不要调用工具、继续或重做旧任务。'}]},NO_ABORT_SIGNAL)}catch(err){probes.delete(requestId);throw err}
    if(result?.accepted===false)probes.delete(requestId)
    return result?.accepted===false?'宿主未接受探活。':'已提交独立探活消息，请以实际回复为准；未重发旧任务。'
  }
  // The public live AgentModel writes the session selection, unlike sessionController.selectModel which also saves the global default.
  async function selectLocal(s,m,allowed=()=>true){
    const ctx=getCtx(),agent=ctx.get('agents')?.get?.(s),llm=ctx.get('llm')
    if(!agent?.session?.header||!([undefined,'user','rewind'].includes(agent.session.header.origin))||typeof agent?.model?.select!=='function'||!llm?.isModelInCatalog||!llm?.resolveCallConfig)throw Error('宿主未提供此会话的独立切换能力；未修改全局默认')
    if(!await llm.isModelInCatalog(m.provider,m.model))throw Error('宿主未授权此模型')
    const selection={provider:m.provider,model:m.model};await llm.resolveCallConfig(selection)
    if(id()!==s||ctx.get('agents').get(s)!==agent||!allowed())throw Error('会话或设置已改变，未切换')
    agent.model.select(selection)
    return {note:'仅修改总管家会话。'}
  }
  async function command(arg='',to=null){
    const s=id();if(!s)throw Error('未指定总管家')
    if(!arg){const choices=await catalog();const c=await current(s)
      const fb=ledger.snapshot().settings.supervisorFallback
      return {choices,current:c,fallback:fb?.sessionId===s?fb:null,message:'当前：'+label(c)+'；兜底：'+label(fb?.sessionId===s?fb:null)+'\n'+choices.map(label).join('\n')+'\n/models provider/model 切换；/models ping 独立探活。不会修改宿主全局默认。'}}
    return control(async()=>{if(arg==='ping')return {message:await ping(s,to)}
      const m=await resolve(arg);if(id()!==s)throw Error('总管家已改变')
      epoch++;attempt=null
      const out=await selectLocal(s,m)
      await ledger.audit({action:'supervisor-model',target:s,after:m})
      let probe;try{probe=await ping(s,to)}catch{probe='探活未确认，可发送 /models ping 检查。'}
      return {message:'已选择：'+arg+'。'+out.note+' '+probe}})
  }
  async function fallback(ticket,s,turn){
    if(lease)return
    await control(async()=>{
      const snapshot=ledger.snapshot(), fb=snapshot.settings.supervisorFallback
      if(id()!==s||fb?.sessionId!==s||ticket.epoch!==epoch||snapshot.switches?.some(x=>x.sessionId===s))return
      const before=await current(s), original=await ticket.model
      if(!same(before,original)||before.provider!==ticket.provider||same(before,fb))return
      await resolve(label(fb))
      if(id()!==s||!same(ledger.snapshot().settings.supervisorFallback,fb)||position!==null||ticket.epoch!==epoch)return
      const key=JSON.stringify([s,turn])
      const claimed=await ledger.mutate(d=>{if(d.modelFailovers?.includes(key))return false;d.modelFailovers=[...(d.modelFailovers||[]).slice(-199),key];return true})
      if(!claimed||id()!==s||position!==null||ticket.epoch!==epoch)return
      try{await selectLocal(s,fb,()=>position===null && ticket.epoch===epoch && same(ledger.snapshot().settings.supervisorFallback,fb))}
      catch{await ledger.audit({action:'model-fallback-failed',target:s,after:{turn}});await notify('总管家兜底切换失败。请发送 /models 手动选择。',ticket.recipient);return}
      const message='已切换兜底'+'：'+label(before)+' → '+label(fb)+'。原轮次已结束，未重发任务。'
      await ledger.audit({action:'model-fallback',target:s,after:{turn,from:label(before),to:label(fb)}})
      await ledger.mutate(d=>{d.settings.lastSupervisorFailover={sessionId:s,turn,from:label(before),to:label(fb),at:Date.now()}})
      await notify(message,ticket.recipient)
    })
  }
  // Observe (never consume) the host recovery waterfall, including the explicit zero-retry policy.
  function requestError({agent,turn,step,provider,failure,retryPolicy:policy,signal}={}){
    if(!agent?.id||agent.id!==id()||turn!==position||step!==activeStep||activeStep===null||signal?.aborted||policy?.mode!=='normal'||!eligible.has(failure?.code)||failure.providerRetryAfterMs)return
    if(policy.maxRetries===0 || (['UNKNOWN_MODEL','MODEL_UNSUPPORTED'].includes(failure.code)&&Array.isArray(policy.retryableCodes)&&!policy.retryableCodes.includes(failure.code)))
      attempt={recipient:recipient(),turn,step,code:failure.code,provider,epoch,started:true,model:current(agent.id).catch(()=>null)}
  }
  // 0.4 reports every finished attempt (including successes and aborts). Let
  // the real recovery chain settle first: only an unhandled error can qualify.
  // Never replay the request or consume a retry action / downstream exception.
  async function requestFinish(payload,next){
    const before=epoch
    const action=await next()
    if(action===undefined && before===epoch && payload?.reason?.kind==='error'){
      requestError({agent:payload.agent,turn:payload.turn,step:payload.step,
        provider:payload.config?.provider,failure:payload.reason.failure,
        retryPolicy:payload.retryPolicy,signal:payload.signal})
    }
    return action
  }
  function event(session,e) {
    if(session?.id!==id())return
    const d=e?.data||{}
    if(e.type==='turn/start'){epoch++;position=d.turn;activeStep=null;attempt=null;probe=null;userMessages=0}
    if(e.type==='user/message'&&['user','retry'].includes(d.source?.kind)){
      userMessages++;const p=probes.get(d.source.rpcId);probes.delete(d.source.rpcId)
      probe=userMessages===1&&p?.s===session.id&&p.expires>Date.now()?p:null
    }
    if(e.type==='assistant/message'&&probe&&d.turn===position){const blocks=d.message?.content;if(Array.isArray(blocks)&&blocks.some(b=>b?.type==='text'&&b.text?.trim()))probe.answered=true}
    if(e.type==='turn/end'&&d.turn===position&&probe){const p=probe;probe=null
      if(p.expires>Date.now())void Promise.resolve(notify(p.answered&&d.reason?.kind==='completed'?'总管家已完成独立探活并返回文字。':'总管家探活结束，未确认有效回复。请发送 /models 检查。',p.to)).catch(()=>{})}
    if(e.type==='model/selection'){epoch++;attempt=null}
    if(e.type==='step/start'&&d.turn===position){activeStep=d.step;attempt=null}
    if(e.type==='llm/retry' && d.turn===position){attempt=null
      if(d.mode==='normal' && Number.isSafeInteger(d.retry)&&d.retry>0&&d.retry===d.maxRetries && eligible.has(d.failure?.code))
        attempt={recipient:recipient(),id:d.retryId,turn:d.turn,step:d.step,code:d.failure.code,provider:d.provider,epoch,model:current(session.id).catch(()=>null)}}
    if(e.type==='llm/retry-started'&&attempt&&d.retryId===attempt.id&&d.step===attempt.step&&d.turn===position)attempt.started=true
    if(e.type==='turn/end'&&d.turn===position){const t=attempt;attempt=null;position=null;activeStep=null
      if(t?.started&&d.reason?.kind==='error'&&d.reason.error?.code===t.code&&!d.reason.error?.providerRetryAfterMs)return fallback(t,session.id,d.turn)}
  }
  return {configure,command,event,requestError,requestFinish}
}
