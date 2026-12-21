import { readSessionOrigin, readState, setSessionModel, NO_ABORT_SIGNAL } from './observe.js'

// 一次会话只保留最后一个待执行选择。turn/end 与定时复查共用同一把锁。
export function createSwitches({ledger,getCtx,logger}) {
  const busy=new Set()
  const running=new Set()
  const pending=id=>ledger.snapshot().switches?.find(p=>p.sessionId===id)
  async function active(id) {
    const ctx=getCtx()
    const state=await readState(ctx,id)
    if (running.has(id) || state?.running) return true
    try { if (ctx.get('agents')?.get?.(id)?.running===true) return true } catch {}
    if (state) return false
    const directory=await ctx.get('sessionController')?.list?.({},NO_ABORT_SIGNAL)
    return directory?.items?.some(s=>s.sessionId===id && s.running)===true
  }
  async function store(id,item) {
    await ledger.mutate(s=>{
      s.switches=(s.switches||[]).filter(p=>p.sessionId!==id)
      if(item) s.switches.push(item)
    })
  }
  async function apply(id,item) {
    const result=await setSessionModel(getCtx(),id,item.selection)
    if(!result.ok) throw Error(result.message)
    if(pending(id)) await store(id,null)
    await ledger.audit({action:'model-applied',target:id,after:item.selection})
    return result
  }
  async function request(ctx,id,selection,interrupt=false) {
    if(busy.has(id)) throw Error('正在切换，请稍后重试')
    busy.add(id)
    try {
      const item={sessionId:id,selection,at:Date.now()}
      if(!await active(id)) return await apply(id,item)
      if(interrupt) {
        const catalog=await ctx.get('modelController')?.catalog?.()
        if(catalog && !catalog.groups?.some(g=>g.id===selection.provider && g.models?.some(m=>m.id===selection.model))) throw Error('目标模型不可用，未打断当前回复')
        const origin=await readSessionOrigin(ctx,id)
        if(origin==='subagent') await ctx.get('subagents').interrupt(id,{kind:'user'})
        else await ctx.get('sessionController').cancel({sessionId:id},NO_ABORT_SIGNAL)
      }
      await store(id,item)
      if(!running.has(id) && !await active(id)) return await apply(id,item)
      return {ok:true,queued:true,kind:'pending',note:interrupt?'已请求打断，停止后切换模型。':'已排队，本轮结束后切换模型。'}
    } finally {busy.delete(id)}
  }
  async function drain(id,ended=false) {
    const item=pending(id)
    if(!item || busy.has(id)) return
    busy.add(id)
    try {
      if(running.has(id) || (!ended && await active(id))) return
      await apply(id,item)
    } catch(err) {
      logger?.warn?.('切换模型失败 '+err.message)
      await ledger.audit({action:'model-failed',target:id,after:{error:err.message}})
      await store(id,null)
    } finally {busy.delete(id)}
  }
  function event(session,e) {
    const id=session?.id
    if(e?.type==='turn/start') running.add(id)
    if(e?.type==='turn/end') {
      running.delete(id)
      if(pending(id)) void drain(id,true).catch(err=>logger?.warn?.(err.message))
    }
  }
  function start() {
    const timer=setInterval(()=>{for(const p of ledger.snapshot().switches||[]) void drain(p.sessionId).catch(err=>logger?.warn?.(err.message))},5000)
    timer.unref?.()
    return ()=>clearInterval(timer)
  }
  return {start,event,request,drain}
}
