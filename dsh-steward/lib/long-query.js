// Owner work and scoped investigations share one lease per registered helper.
import path from 'node:path'
import {restoreLane} from './helper-restore.js'
import {createHelp} from './dispatch-control.js'
import { createHash, randomUUID } from 'node:crypto'
import {createReadLanes} from "./perf-read.js"
import { readEvents, readState, readDecisionProjections, NO_ABORT_SIGNAL, mapLimited } from './observe.js'

const digest = x => createHash('sha256').update(x).digest('hex').slice(0,32)
const active = j => ['reserved','queued','unknown'].includes(j.status)
const records = s => s.longQueries || []
export function investigation(text) {
  if (/(?:原始日志|跨会话|底层日志|进程冲突|端口冲突|并行.{0,24}(?:导致|冲突|影响|环境)|(?:排查|翻查|对照|对比|核对|核查|调查|分析|查一下|查看|翻看).{0,32}(?:日志|进程|端口|PID|用户数据目录)|(?:日志|进程|端口).{0,12}(?:排查|对照|是否冲突)|raw logs?|cross.session investigation)/i.test(text)) return 'environment'
  return null
}
function norm(s) { return String(s||'').normalize('NFKC').toLowerCase() }
function matches(question,value) {
  const q=norm(question), v=norm(value).trim()
  if(v.length>=2 && q.includes(v)) return true
  const tokens=v.match(/[a-z][a-z0-9_-]+/g)||[]
  return tokens.some(t=>!['session','group','task','agent','test','project'].includes(t) && (q.match(/[a-z][a-z0-9_-]+/g)||[]).includes(t))
}
// Only stable numeric observations from host tool results, not arbitrary text,
// commands, paths or assistant claims. Event times are correlation, not proof.
export function evidence(events, salt=randomUUID()) {
  const out=[]
  for(const e of events.slice(-160)) {
    if(!['tool/result','tool/result-message','turn/end'].includes(e?.type)) continue
    const t=typeof e.time==='number'&&Number.isFinite(e.time)?e.time:null
    if(e.type==='turn/end') { out.push({event:'turn-end',time:t});continue }
    const raw=e.data?.message?.content??e.data?.content??e.data?.result
    const text=(typeof raw==='string'?raw:Array.isArray(raw)?raw.filter(b=>b?.type==='text').slice(0,4).map(b=>String(b.text||'').slice(0,2048)).join(' '):'').slice(0,8192)
    if(e.data?.message?.isError)continue
    for(const m of text.matchAll(/--user-data-dir(?:=|\s+)(?:"([^"\r\n]{1,512})"|'([^'\r\n]{1,512})'|([^\s"'<>]{1,512}))/ig)) {
      const dir=(m[1]||m[2]||m[3]).replaceAll('\\','/').replace(/\/$/,'')
      out.push({event:'profile-comparison',value:digest(salt+'\0'+dir).slice(0,12),time:t})
    }
    for(const m of text.matchAll(/\bprocess\s+(\d{1,9})\s+(exited|terminated)\b/ig))out.push({event:'reported-process-exit',value:Number(m[1]),time:t})
    for(const m of text.matchAll(/\b(pid|port)\s*[:=]\s*(\d{1,9})\b/ig)) {
      const k=m[1].toLowerCase(), n=Number(m[2]);if(n>0 && (k!=='port'||n<65536))out.push({event:k,value:n,time:t})
    }
  }
  return out.slice(-24)
}
// Never wait on a worker turn to finish; bound host discovery and handoff separately.
export function bounded(p,ms,fallback) {
  let timer
  return Promise.race([Promise.resolve(p),new Promise(r=>{timer=setTimeout(()=>r(fallback),ms)})]).finally(()=>clearTimeout(timer))
}
function statusMessage(j) {
  return ({waiting:'未派发：'+j.reason+'。'+(j.needsHelper?createHelp:'请核对目标后重新发起。'),reserved:'已登记，等待宿主接单；不会重复派发。',unknown:'宿主未确认接单；请检查助手会话，不会自动重试。',queued:'宿主已接受，等待助手回传。',returned:'助手已回传，可在助手会话查看本轮结果。',ended:'助手已结束但没有可核实的正常回传，请查看助手会话。'})[j.status]
}
function receipt(j) {
  const msg=statusMessage(j)
  return {delegation:true,accepted:['queued','returned'].includes(j.status),status:j.status,id:j.id,helper:j.helper||null,needsHelper:!!j.needsHelper,reasonCode:j.reasonCode||null,message:(j.generic?'任务 ':'只读调查 ')+j.id.slice(-8)+(j.label?' · '+j.label:'')+'：'+msg+(j.targetNames?.length?' 目标：'+j.targetNames.map((n,i)=>(i+1)+'. '+n).join('、'):'')}
}
const assistant=e=>e?.tag==='管家助手' || /^长查助手[ABＡＢ](?:$|[ ·（(])/i.test(String(e?.alias||''))
// A narrowly recognized, named status question must not become an exploratory shell turn.
export async function statusReply({ctx,ledger,owner,text}) {
  if(investigation(text)||text.length>180||/(?:然后|顺便|并且|修复|重写|生成|运行|执行|修改|提交|部署|翻译|起草|发给|写一|帮我改|[；;\n])/.test(text))return null
  const decision=/(?:是否|是不是|是|还|有|要|需).{0,8}(?:需要|要|需)?(?:我|用户|人|人工).{0,6}(?:确认|拍板|审批|介入)|(?:待审批|待拍板|待确认)(?:的|吗|么|有哪些|有几个|？|\?)/.test(text)
  const progress=/(?:现在|目前|当前|任务)(?:是|的)?(?:什么情况|怎么样|状态如何|进展如何)(?:了|呢|吗)?[？?。！!\s]*$/.test(text)
  if(!decision&&!progress)return null
  const directory=await Promise.resolve().then(()=>ctx.get('sessionController').list({},NO_ABORT_SIGNAL)).catch(()=>null)
  const titles=new Map((directory?.items||[]).map(x=>[x.sessionId,x.projections?.values?.title]))
  const entries=Object.values(ledger.snapshot().watch||{}).filter(e=>e.sessionId!==owner && [e.sessionId,e.alias,titles.get(e.sessionId)].some(v=>matches(text,v)))
  if(!entries.length||entries.length>4)return null
  const lines=[]
  for(const e of entries) {
    const [s,p]=await Promise.all([readState(ctx,e.sessionId),readDecisionProjections(ctx,e.sessionId)])
    const n=p.questions.length+p.cards.length
    const status=n?'有 '+p.questions.length+' 个待答问题、'+p.cards.length+' 张待处理行动卡。':s?.needsYou?'宿主显示有待输入事项，请在会话详情核对。':p.available?'目前没有看到待答问题或待处理行动卡。':'宿主未返回完整待办投影，不能确认是否需要拍板。'
    const activity=progress?(s?(s.running?'正在运行；':s.queueCount?'有排队消息；':'当前未运行；'):'运行态未知；'):''
    lines.push(String(e.alias||titles.get(e.sessionId)||e.sessionId)+'：'+activity+status)
  }
  return {statusReply:true,accepted:true,message:lines.join('\n')+'\n仅查询当前状态，未批准任何操作。'}
}
const historyRows=(ledger,owner)=>records(ledger.snapshot()).filter(j=>j.owner===owner&&!j.strictReceipt).slice(-12).reverse()
export function dispatchHistoryItems(ledger,owner){
  return historyRows(ledger,owner).map(j=>({id:j.id.slice(-8),goal:j.generic?'任务':'只读调查',label:j.label,
    statusText:({waiting:'未派发',reserved:'待接单',unknown:'接单结果未确认',queued:'宿主已接受',returned:'助手已回传',ended:'助手已结束'})[j.status]||'状态待核实',
    reason:statusMessage(j)+(j.targetNames?.length?' 目标：'+j.targetNames.join('、'):'')}))
}
export function dispatchHistory(ledger,owner){
  return historyRows(ledger,owner).map(j=>receipt(j).message).join('\n')||'暂无派发记录。'
}
// Per known host controller, only share concurrent read work; never use an
// earlier snapshot or stored title as evidence that a helper can accept work.
const hostReads=new WeakMap()
function readHost(controller){
  if(!controller||typeof controller!=='object')return async()=>({state:'error'})
  if(!hostReads.has(controller))hostReads.set(controller,createReadLanes({limit:48,retryMs:120}))
  return hostReads.get(controller)
}
const reasons={
  none:'没有登记符合这种任务的管家助手',
  workspace:'已登记的助手不在这项任务的本地工作区（或运行在另一台执行主机）',
  busy:'匹配的助手正忙、已有排队消息或正在等你处理',
  lease:'可用助手有未结的派发记录，请先核对接单和回传',
  timeout:'等待宿主确认助手或工作区超时，当前无法确认空闲',
  host:'宿主会话读取失败，当前无法确认空闲',
  cold:'已登记助手尚未能安全恢复；请在 DSH 打开该助手并核对工作区',
  unknown:'宿主没有提供足够的当前状态来确认助手与工作区',
  scope:'助手不再在允许派发的范围内',
  target:'没有明确匹配的常用目标',
  broad:'匹配目标过多，请缩小范围',
  denied:'当前没有授权派发',
  refused:'宿主明确拒绝本次接单，未重发',
}
const same=(a,b)=>Boolean(a&&b&&path.relative(a,b)==='')
const inside=(p,base)=>{
  if(!base)return false
  const rel=path.relative(base,p)
  return rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)
}
const absolute=p=>typeof p==='string'&&path.isAbsolute(p)&&!p.startsWith('//')&&!p.startsWith('\\')?path.normalize(p):null
function resourceAllowed(ctx,id) {
  try{const access=ctx.get('remoteAccess');return !access?.allows||access.allows({kind:'session',id})===true}
  catch{return false}
}
function liveLocal(ctx,id){
  try{
    const agent=ctx.get('agents')?.get?.(id), session=agent?.session
    const wd=ctx.get('workingDirectory'), sessions=ctx.get('sessions')
    // An attached session + resolved local execution host, not a loose tag or
    // a persisted cwd. Never use WD's deployment default for an unscoped agent.
    if(!session||session.id!==id||sessions?.get&&sessions.get(id)!==session||!wd?.host||!wd.get)return null
    if(wd.host(session)!==undefined)return {state:'workspace'}
    const root=absolute(session.header?.cwd),current=absolute(wd.get(session))
    if(!root||!current)return null
    if(!inside(current,root))return {state:'workspace'}
    return {state:'local',workspace:current}
  }catch{return null}
}
// Only an orchestration retry of a provably pre-delivery wait can reopen an ID.
export const retryableWait=j=>j?.status==='waiting'&&['none','busy','lease','workspace','host','unknown','timeout','cold'].includes(j.reasonCode)
export async function dispatchLongQuery({ctx,ledger,owner,text,requestId,generic=false,transfer,onlyHelper=null,canDispatch=()=>true,perfStats,strictReceipt=false,retryWaiting=false,scopeText=text}) {
  if(!generic && !investigation(text)) return null
  const id=(generic?'steward-work-':'long-query-')+digest(owner+'\0'+(requestId||randomUUID()))
  const old=records(ledger.snapshot()).find(j=>j.id===id && j.owner===owner)
  const reopen=old&&retryWaiting&&strictReceipt&&old.strictReceipt&&retryableWait(old)
  if(old&&!reopen)return receipt(old)
  const controller=ctx.get('sessionController'), read=readHost(controller)
  const steward=ledger.snapshot(), entries=Object.values(steward.watch||{})
  const allowedHelper=e=>generic?e?.tag==='管家助手':assistant(e)
  const candidates=entries.filter(e=>e.sessionId!==owner && allowedHelper(e) && (!onlyHelper||onlyHelper===e.sessionId))
  const canRead=id=>canDispatch()&&resourceAllowed(ctx,id)
  const needList=candidates.length>0 || !generic
  const readBudget=AbortSignal.timeout(1350)
  const probe=async(key,fn,ms,signal)=>{
    const start=performance.now(),r=await read(key,fn,ms,signal)
    perfStats?.note(key==='directory'?'dispatchDirectory':'dispatchState',performance.now()-start,r.state!=='ready')
    return r
  }
  const catalog=needList&&canRead(owner)?await probe('directory',s=>controller.list({},s),550,readBudget):{state:'skipped'}
  const listed=new Map((Array.isArray(catalog.value?.items)?catalog.value.items:[]).filter(x=>canRead(x.sessionId)).map(x=>[x.sessionId,x]))
  const targets=generic?[]:entries.filter(e=>e.sessionId!==owner && !assistant(e) && canRead(e.sessionId) && [e.alias,e.sessionId,listed.get(e.sessionId)?.projections?.values?.title].some(v=>matches(text,v))).map(e=>e.sessionId)
  // An explicit absolute path selects only a registered local workspace. No
  // target path (or workspace metadata) goes into the ledger or diagnostics.
  const paths=generic?[...scopeText.matchAll(/(?:^|[\s"'（(，：:])((?:[A-Za-z]:[\\/]|\/(?!\/))[^\s"'|，。；！？：：）)]+)/g)].map(m=>path.normalize(m[1])):[]
  const currentProject=id=>{
    const item=listed.get(id)
    if(item?.host||item?.remote===true)return {state:'workspace'}
    const live=liveLocal(ctx,id)
    if(live)return live
    const dir=absolute(item?.cwd)
    return dir?{state:'listed',workspace:dir}:null
  }
  const localMatches=(project,root)=>Boolean(project?.workspace&&(paths.length?paths.every(p=>inside(p,project.workspace)):same(project.workspace,root?.workspace)))
  const restoredSession=new Map()
  const coldIds=new Set([...listed.values()].filter(i=>i.agentAvailable===false).map(i=>i.sessionId))
  const policy=helper=>{
    if(!canRead(helper))return 'scope'
    const item=listed.get(helper)
    const local=liveLocal(ctx,helper)
    if(item?.remote===true||item?.host||local?.state==='workspace')return 'workspace'
    if(!item && local?.state!=='local')return catalog.state==='timeout'?'timeout':catalog.state==='error'?'host':'unknown'
    if(coldIds.has(helper)){
      const ownerLocal=liveLocal(ctx,owner), listedRoot=absolute(item.cwd)
      if(item.origin==='subagent'||(item.formatStatus&&item.formatStatus!=='current'))return 'scope'
      if(!listedRoot||same(listedRoot,path.parse(listedRoot).root)||ownerLocal?.state!=='local')return 'unknown'
      if(!localMatches({workspace:listedRoot},ownerLocal))return 'workspace'
      if(local?.state!=='local')return 'cold'
      if(!localMatches(local,ownerLocal))return 'workspace'
      if(restoredSession.has(helper)&&ctx.get('agents')?.get?.(helper)?.session!==restoredSession.get(helper))return 'unknown'
    }
    if(generic){
      const project=currentProject(helper), root=paths.length?null:currentProject(owner)
      if(root?.state==='workspace')return 'workspace'
      if(!project?.workspace||(!paths.length&&!root?.workspace))return catalog.state==='timeout'?'timeout':catalog.state==='error'?'host':'unknown'
      if(!(paths.length?paths.every(p=>inside(p,project.workspace)):same(project.workspace,root.workspace)))return 'workspace'
    }
    return null
  }
  const idle=async(helper,signal,ms)=>{
    const denied=policy(helper)
    if(denied)return denied
    const r=await probe('state:'+helper,s=>controller.state({sessionId:helper},s),ms,signal)
    if(r.state!=='ready')return r.state==='error'?'host':'timeout'
    const v=r.value
    if(v?.running===true || Array.isArray(v?.queue)&&v.queue.length || Array.isArray(v?.pendingInput)&&v.pendingInput.length)return 'busy'
    if(v?.running!==false||!Array.isArray(v.queue)||(v.pendingInput!=null&&!Array.isArray(v.pendingInput)))return 'unknown'
    if((!listed.has(helper)||coldIds.has(helper)) && (v.active!==true||!Array.isArray(v.pendingInput)||liveLocal(ctx,helper)?.state!=='local'))return 'unknown'
    if(v.active===false)return 'unknown'
    return null
  }
  const leased=(s,helper)=>records(s).some(j=>j.helper===helper&&active(j)&&(j.strictReceipt||Date.now()-j.at<=86400000))
  const assess=async key=>{
    // Report a known mismatch even when a pinned helper has an active lease.
    if(strictReceipt&&onlyHelper&&policy(key)==='workspace')return 'workspace'
    if(leased(ledger.snapshot(),key))return 'lease'
    if(listed.get(key)?.running===true&&liveLocal(ctx,key)?.state!=='local')return 'busy'
    const first=await idle(key,readBudget,315)
    if(!['timeout','host','unknown'].includes(first)||policy(key)||readBudget.aborted)return first
    await new Promise(r=>setTimeout(r,135))
    if(readBudget.aborted||leased(ledger.snapshot(),key))return leased(ledger.snapshot(),key)?'lease':first
    return await idle(key,readBudget,315)
  }
  const assessments=(!generic&&(!targets.length||targets.length>4))?[]:await mapLimited(candidates,async e=>{
    const key=e.sessionId
    const code=await assess(key)
    return {e,code}
  },6)
  // Prefer an already-warm idle helper. Only if none qualifies, activate at
  // most ONE positively identified cold local candidate, never the whole list.
  // Persisted cwd is a prefilter, not authorization to send the task.
  if(!assessments.some(a=>!a.code) && typeof controller?.resolveAgent==='function'){
    const lane=restoreLane(controller)
    const canWake=id=>{
      const s=ledger.snapshot(), item=listed.get(id), project=absolute(item?.cwd), root=liveLocal(ctx,owner)
      if(!canRead(owner)||s.settings.stewardId!==owner||!canRead(id)||s.watch?.[id]?.tag!=='管家助手'||leased(s,id))return false
      if(!coldIds.has(id)||item?.running!==false||item.remote===true||item.host||item.origin==='subagent'||(item.formatStatus&&item.formatStatus!=='current'))return false
      if(!root||root.state!=='local'||!project||same(project,path.parse(project).root)||!localMatches({workspace:project},root))return false
      try{return !ctx.get('agents')?.get?.(id)&&typeof ctx.get('sessions')?.get==='function'}catch{return false}
    }
    const selected=assessments.find(a=>a.code==='cold'&&canWake(a.e.sessionId)&&lane.available(a.e.sessionId))
    if(selected){
      const key=selected.e.sessionId
      const passive=await probe('passive:'+key,s=>controller.state({sessionId:key},s),250,AbortSignal.timeout(280))
      const pv=passive.value
      const busy=pv?.running===true||pv?.queue?.length>0||pv?.pendingInput?.length>0
      const resolved=busy?null:await lane.resolve(key,()=>canWake(key))
      const session=resolved?.agent?.session
      const attached=()=>{try{return ctx.get('agents')?.get?.(key)?.session}catch{return null}}
      // Activation does not constitute acceptance. Verify the published session
      // object, active state, pending input and live execution host/cwd anew.
      if(!resolved?.error&&session?.id===key&&session===attached()){
        restoredSession.set(key,session)
        selected.code=await idle(key,AbortSignal.timeout(500),460)
      }else selected.code=busy?'busy':'cold'
    }
  }
  const saved=await ledger.mutate(s=>{
    s.longQueries||=[]
    const index=s.longQueries.findIndex(j=>j.id===id)
    if(index>=0&&(!reopen||s.longQueries[index]!==old||!retryableWait(old)))return null
    if(s.settings.stewardId!==owner)throw Error('总管家已变更')
    // Retain the old request ID: even when the lease expires it is never replayed.
    for(const j of s.longQueries)if(!j.strictReceipt&&active(j)&&Date.now()-j.at>86400000){j.status='ended';j.reason='回传超时，请人工核对'}
    const helper=assessments.find(({e,code})=>!code&&canRead(e.sessionId)&&allowedHelper(s.watch?.[e.sessionId])&&!leased(s,e.sessionId))?.e
    const counts=new Set(assessments.map(({e,code})=>!canRead(e.sessionId)||!allowedHelper(s.watch?.[e.sessionId])?'scope':strictReceipt&&onlyHelper&&code==='workspace'?'workspace':leased(s,e.sessionId)?'lease':code||'unknown'))
    const code=!canRead(owner)?'denied':!generic&&!targets.length?
      (catalog.state==='timeout'?'timeout':catalog.state==='error'?'host':'target'):
      targets.length>4?'broad':helper?null:!candidates.length?'none':
      ['cold','timeout','host','unknown','lease','busy','workspace','scope'].find(r=>counts.has(r))||'unknown'
    const j={id,owner,generic,...(strictReceipt?{strictReceipt:true}:{}),needsHelper:code==='none',goal:generic?'用户委托':'只读对照会话事件与环境证据',targets,targetNames:targets.slice(0,4).map(t=>String(s.watch[t]?.alias||listed.get(t)?.projections?.values?.title||t).slice(0,50)),
      at:Date.now(),status:code?'waiting':'reserved',reason:code?reasons[code]:null,reasonCode:code,helper:code?null:helper.sessionId,label:code?'':String(helper.alias||'管家助手').slice(0,60)}
    if(index>=0){s.longQueries[index]=j;return j}
    if(s.longQueries.length>=500){const i=s.longQueries.findIndex(x=>!active(x));if(i<0)throw Error('调查记录已满，请人工核对未结调查');s.longQueries.splice(i,1)}
    s.longQueries.push(j);return j
  })
  const job=records(ledger.snapshot()).find(j=>j.id===id)
  if(!job)throw Error('无法登记派发记录')
  if(!saved || job.status!=='reserved')return receipt(job)
  let sent=false
  const submit=async()=>{try {
    const samples=[],salt=randomUUID()
    for(const [i,target] of targets.entries()){
      if(!ledger.snapshot().watch?.[target]||!canRead(target))throw Error('scope changed')
      samples.push({target:i+1,evidence:evidence(await bounded(readEvents(ctx,target),750,[]),salt)})
    }
    // Recheck host state and permission after the durable reservation; never
    // send a prompt against a stale read or auto-replay a timed-out delivery.
    const code=await idle(job.helper,AbortSignal.timeout(500),460)
    if(code){
      await ledger.mutate(()=>{if(job.status==='reserved'){job.status='waiting';job.needsHelper=false;job.reasonCode=code;job.reason=reasons[code]}})
      return
    }
    const s=ledger.snapshot()
    if(!canRead(owner)||s.settings.stewardId!==owner||!canRead(job.helper)||!allowedHelper(s.watch?.[job.helper])||targets.some(t=>!s.watch?.[t]||!canRead(t)))throw Error('scope changed')
    // Scoped investigations use numeric evidence only. For orchestration, scopeText remains internal to routing, while text is the execution brief.
    const msg=generic?'来自所有者的单项委托（只在本助手的工作区和既有权限内处理，不扩大权限，不自行派生或转派；需要批准的操作仍须向用户确认）。仅执行下面的任务，不调用总管家派单工具。按任务指定的格式返回结果；未指定时，再汇报结果、验证与未完成项。\n任务正文：\n'+text:'只读调查：仅分析下列结构化会话证据。不使用工具或执行命令，不接管决策。按目标编号对照端口、进程和时间，指出可证实的事实及未确认项。回合结束不是进程关停；缺少数据请直说，不推断因果。\n'+JSON.stringify(samples)
    if(policy(job.helper))throw Error('scope changed')
    if(generic && transfer)transfer(job.helper,id)
    sent=true
    const response=await bounded(controller.prompt({sessionId:job.helper,requestId:id,mode:'queue',content:[{type:'text',text:msg}]},NO_ABORT_SIGNAL),5000,{timeout:true})
    if(response?.timeout)throw Error('unknown')
    if(response?.accepted===false || response?.ok===false) {sent=false;throw Error('refused')}
    if(strictReceipt&&response?.accepted!==true)throw Error('unknown')
    await ledger.mutate(()=>{if(job.status==='reserved')job.status='queued'})
  } catch(e) {
    await ledger.mutate(()=>{if(job.status==='reserved'){job.status=sent?'unknown':'waiting';job.reasonCode=sent?'ack-unknown':e?.message==='refused'?'refused':'scope';job.reason=sent?'接收状态未知':reasons[job.reasonCode]}})
  }}
  await bounded(submit(),180,null)
  return receipt(job)
}
export async function finishLongQuery(ledger,sessionId,rpcId,turn,reason,hasReply) {
  if(typeof rpcId!=='string'||!/^(?:long-query-|steward-work-)/.test(rpcId))return
  const job=records(ledger.snapshot()).find(j=>j.id===rpcId&&j.helper===sessionId&&active(j))
  if(job)await ledger.mutate(()=>{job.status=hasReply && ['completed','success','stop'].includes(reason)?'returned':'ended';job.turn=turn;job.end=Date.now()})
}
