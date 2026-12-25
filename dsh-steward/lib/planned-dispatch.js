import { NO_ABORT_SIGNAL } from './observe.js'

// Private scheduler port, never routed through HTTP/Feishu or command parsing.
export function createPlannedDispatch({getCtx,ledger,getStewardId,orchestration}){
  const submitted=new WeakSet()
  return async (job,stillAuthorized)=>{
    const {id:requestId,sessionId,text}=job??{}
    if(typeof requestId!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(requestId)||
      typeof text!=='string'||!text.trim()||text.length>2000||typeof sessionId!=='string'||!sessionId||
      typeof stillAuthorized!=='function'||submitted.has(job))
      throw Error('排班身份无法验证')
    const ctx=getCtx()
    const authorized=()=>{
      try{
        const s=ledger.snapshot(),access=ctx.get('remoteAccess')
        return stillAuthorized()===true&&s.settings.stewardId===sessionId&&getStewardId()===sessionId&&
          s.jobs?.find(j=>j.id===requestId&&j.sessionId===sessionId)===job&&
          job.status==='queued'&&job.text===text&&(!access?.allows||access.allows({kind:'session',id:sessionId})===true)
      }catch{return false}
    }
    const controller=ctx.get('sessionController')
    if(!authorized()||typeof controller?.prompt!=='function')throw Error('排班未能确认原所有者或会话')
    submitted.add(job)
    let revoke
    try{
      if(orchestration?.on?.()===true){
        revoke=await orchestration.prepareIngress(sessionId,requestId,{text,sourceId:'schedule:'+requestId,authorized})
        if(typeof revoke!=='function')throw Error('统筹回合未能获得排班授权')
      }
      if(!authorized())throw Error('排班所有者、指令或会话已改变')
      const result=await controller.prompt({requestId,sessionId,mode:'queue',
        content:[{type:'text',text}],clientTimeZone:Intl.DateTimeFormat().resolvedOptions().timeZone},NO_ABORT_SIGNAL)
      if(result?.accepted===false||result?.ok===false)throw Error('宿主拒绝排班消息')
      return {ok:true}
    }catch(e){
      revoke?.()
      throw e
    }
  }
}

