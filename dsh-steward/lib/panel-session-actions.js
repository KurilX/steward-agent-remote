// Narrow owner-approved mutations. No RPC operation or credential is supplied by the model.
import {createHash} from 'node:crypto'
const typeString={type:'string'}
const sessionParam={type:'string',required:true,description:'常用会话的真实 ID 或唯一完整别名；忽略建议必须提供建议记录的会话 ID。'}
const SPECS={
  pin:{name:'steward_set_pin',description:'设置已有常用会话的置顶状态，明确给出 true/false，保留其他属性；需所有者本次批准。',parameters:{session:sessionParam,pinned:{type:'boolean',required:true}}},
  rename:{name:'steward_rename_session',description:'改可访问常用会话的宿主真实标题（不是别名）。审批展示前后标题及别名影响，需所有者本次批准。',parameters:{session:sessionParam,title:{type:'string',required:true}}},
  dismiss:{name:'steward_dismiss_suggestion',description:'忽略指定会话的现有加入建议，不删除会话或移出常用。请提供建议 ID 对应的真实会话 ID。需所有者本次批准。',parameters:{session:sessionParam}}
}
const output={schema:{type:'object',properties:{done:{type:'boolean'},changed:{type:'boolean'},message:typeString},required:['done','changed','message']},render:(_args,r)=>[{type:'text',text:r.message}]}
class ActionError extends Error{}
function fail(s){throw new ActionError(s)}
function clean(x,max,what){if(typeof x!=='string'||!x.trim()||x.trim().length>max||/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(x))fail(what+'无效。');return x.trim()}
const safeText=(x,max=150)=>String(x??'').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu,' ').slice(0,max)
const fmt=x=>JSON.stringify(safeText(x))
function canSee(ctx,id){try{const a=ctx.get('remoteAccess');return !a||a.allows({kind:'session',id})===true}catch{return false}}
const success=(message,changed=false)=>({done:true,changed,message})
const idemDismiss=(state,id,owner)=>state.audit?.some(r=>r.target===id&&r.stewardId===owner&&r.action==='suggest.dismiss.tool'&&r.after?.pending===false)
const stamp=s=>createHash('sha256').update(JSON.stringify([s.sessionId,s.suggestedAt??null,s.reason??null])).digest('hex')
function findRow(state,selector,owner,ctx){
  const rows=Object.entries(state.watch||{}).filter(([id,r])=>r&&r.sessionId===id&&canSee(ctx,id)&&id!==owner)
  const byId=rows.filter(([id])=>id===selector), hits=byId.length?byId:rows.filter(([,r])=>r.alias===selector)
  if(hits.length!==1)fail(hits.length?'同名会话有多个，请用准确会话 ID。':'未找到可访问的常用会话；不会操作范围外会话。')
  return hits[0]
}
function record(state,owner,action,target,before,after){
  state.audit.push({at:new Date().toISOString(),stewardId:owner,action:action+'.tool',target,before,after,confirmation:'host-allowed-once'})
  if(state.audit.length>500)state.audit.splice(0,state.audit.length-500)
}
async function readTitle(ctx,id,signal){
  const q=ctx.get('sessionQuery');if(!q?.readTitleSnapshot)fail('宿主没有提供真实标题读取接口。')
  let v;try{v=await q.readTitleSnapshot(id,signal)}catch{fail('未能读取宿主真实标题。')}
  if(!v||!Object.hasOwn(v,'title')||v.title!==null&&typeof v.title?.title!=='string')fail('当前真实标题无法核实，请从面板查看。')
  return v.title?.title||''
}
function resultLabel(p){return fmt(p.alias||p.id)+'（'+fmt(p.id)+'）'}
export function createPanelSessionActions({getCtx,ledger,getStewardId}){
  // One in-flight host rename for a target; approvals never block reads or other target sessions.
  const activeRenames=new Set()
  const run=async (kind,args,exec)=>{
    let hostWriteStarted=false
    try{
      const ctx=getCtx(),owner=getStewardId(),name=SPECS[kind].name
      const authorized=()=>{try{return !!owner&&getStewardId()===owner&&ledger.snapshot().settings.stewardId===owner&&
        !!exec?.agent&&exec.agent.id===owner&&!exec.parent&&!exec.signal?.aborted&&ctx.get('agents')?.get(owner)===exec.agent&&canSee(ctx,owner)}catch{return false}}
      const assertOwner=()=>{if(!authorized())fail('仅当前绑定的总管家自身会话和有效的一次授权可操作。')}
      assertOwner()
      if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(SPECS[kind].parameters,k)))fail('不支持额外参数。')
      const selector=clean(args.session,220,'目标会话')
      if(kind==='pin'&&typeof args.pinned!=='boolean')fail('必须明确设置 pinned=true 或 false，不支持翻转。')
      const title=kind==='rename'?clean(args.title,120,'新标题（1–120 字符）'):''
      function plan(state){
        assertOwner()
        if(kind==='dismiss'){
          if(!canSee(ctx,selector)||selector===owner||Object.hasOwn(state.watch||{},selector))fail('只能忽略不在常用名单里的待处理建议。')
          if(!Object.hasOwn(state.suggest||{},selector)){
            if(idemDismiss(state,selector,owner))return {id:selector,noop:true}
            fail('没有找到这个 ID 对应的待处理建议。')
          }
          const suggestion=state.suggest[selector]
          if(!suggestion||suggestion.sessionId!==selector)fail('建议身份无法核实，未忽略。')
          return {id:selector,stamp:stamp(suggestion),noop:false}
        }
        const [id,row]=findRow(state,selector,owner,ctx)
        return {id,alias:row.alias||'',beforePin:row.pinned===true,noop:kind==='pin'&&(row.pinned===true)===args.pinned}
      }
      const original=plan(ledger.snapshot())
      const unchanged=()=>success(kind==='pin'?'已经是指定的置顶状态。':kind==='dismiss'?'这条建议已经被忽略。':'宿主标题已是指定值。')
      if(original.noop)return unchanged()
      const originalTitle=kind==='rename'?await readTitle(ctx,original.id,exec.signal):''
      if(kind==='rename'&&originalTitle===title)return unchanged()
      assertOwner()
      const why=kind==='pin'?'将 '+resultLabel(original)+(args.pinned?' 设为置顶。':' 取消置顶。'):
        kind==='dismiss'?'忽略加入常用的建议：'+fmt(original.id)+'。不删除会话、不更改常用名单。':
        '将 '+resultLabel(original)+' 的真实标题从 '+fmt(originalTitle)+' 改为 '+fmt(title)+'。'+(original.alias?'清除当前显示别名；':'')+'同步其关联备忘的项目名。'
      const approval=ctx.get('approval')
      if(typeof approval?.request!=='function'||typeof exec.callId!=='string'||!exec.callId)fail('缺少宿主本次所有者审批入口，未执行；请在所有者面板操作。')
      const verdict=await approval.request({agent:exec.agent,toolName:name,callId:exec.callId,signal:exec.signal,reason:why})
      if(verdict!=='allowed-once')fail('未获本次所有者批准，未写入。')
      const check=state=>{
        const next=plan(state)
        if(next.id!==original.id)fail('目标已改变，请重新选择会话并确认。')
        if(next.noop)return next
        if(kind==='dismiss'&&next.stamp!==original.stamp||kind!=='dismiss'&&next.alias!==original.alias)fail('建议或会话标识已变化，请重新确认。')
        return next
      }
      if(kind!=='rename')return await ledger.mutate(state=>{
        const next=check(state);if(next.noop)return unchanged()
        if(kind==='pin'){
          state.watch[next.id].pinned=args.pinned
          record(state,owner,'watch.pin',next.id,{pinned:next.beforePin},{pinned:state.watch[next.id].pinned})
          return success(args.pinned?'已置顶。':'已取消置顶。',true)
        }
        delete state.suggest[next.id]
        record(state,owner,'suggest.dismiss',next.id,{pending:true},{pending:Object.hasOwn(state.suggest,next.id)})
        return success('已忽略建议；会话和常用名单未变。',true)
      })
      check(ledger.snapshot())
      if(activeRenames.has(original.id))fail('该会话有重命名正在执行，请稍后查看结果。')
      activeRenames.add(original.id)
      try{
        const current=await readTitle(ctx,original.id,exec.signal)
        if(current===title)return unchanged()
        if(current!==originalTitle)fail('真实标题已被其他操作更改，请重新确认。')
        check(ledger.snapshot())
        const ctl=ctx.get('sessionController')
        if(!ctl?.rename)fail('宿主不支持重命名。')
        hostWriteStarted=true
        await ctl.rename({sessionId:original.id,title},exec.signal)
        const actual=await readTitle(ctx,original.id,exec.signal)
        if(actual!==title)fail('重命名已提交但未读回预期标题，不能确认成功；未改别名，请先刷新。')
        return await ledger.mutate(state=>{
          check(state);state.watch[original.id].alias=null
          for(const m of state.memos||[])if(m.sessionId===original.id)m.project=actual
          record(state,owner,'session.rename',original.id,{title:originalTitle,alias:original.alias},{title:actual,alias:null})
          return success('宿主已读回新标题：'+fmt(actual)+'。',true)
        })
      }finally{activeRenames.delete(original.id)}
    }catch(err){
      return {done:false,changed:false,message:hostWriteStarted?'宿主可能已改名，最终状态未确认。请先从面板刷新核对，不自动重试。':err instanceof ActionError?err.message:'操作未获确认，请从所有者面板核对。'}
    }
  }
  return Object.entries(SPECS).map(([kind,s])=>({...s,output,timeoutMs:180_000,isConcurrencySafe:()=>false,execute:(args,exec)=>run(kind,args,exec),
    presentCall:()=>({card:'generic',title:({pin:'设置常用会话置顶',rename:'修改宿主会话标题',dismiss:'忽略加入常用的建议'})[kind],kind:'edit'})}))
}
