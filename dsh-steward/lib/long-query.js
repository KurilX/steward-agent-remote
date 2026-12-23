// Owner work and scoped investigations share one lease per registered helper.
import path from 'node:path'
import {createHelp} from './dispatch-control.js'
import { createHash, randomUUID } from 'node:crypto'
import { readEvents, readState, readDecisionProjections, NO_ABORT_SIGNAL } from './observe.js'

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
function receipt(j) {
  const msg=({waiting:'未派发：'+j.reason+'。'+(j.needsHelper?createHelp:'请核对目标后重新发起。'),reserved:'已登记，等待宿主接单；不会重复派发。',unknown:'宿主未确认接单；请检查助手会话，不会自动重试。',queued:'宿主已接受，等待助手回传。',returned:'助手已回传，可在助手会话查看本轮结果。',ended:'助手已结束但没有可核实的正常回传，请查看助手会话。'})[j.status]
  return {delegation:true,accepted:['queued','returned'].includes(j.status),status:j.status,id:j.id,helper:j.helper||null,needsHelper:!!j.needsHelper,message:(j.generic?'任务 ':'只读调查 ')+j.id.slice(-8)+(j.label?' · '+j.label:'')+'：'+msg+(j.targetNames?.length?' 目标：'+j.targetNames.map((n,i)=>(i+1)+'. '+n).join('、'):'')}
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
export function dispatchHistory(ledger,owner){
  return (records(ledger.snapshot()).filter(j=>j.owner===owner).slice(-12).reverse().map(j=>receipt(j).message).join('\n')||'暂无派发记录。')
}
export async function dispatchLongQuery({ctx,ledger,owner,text,requestId,generic=false,transfer,onlyHelper=null,canDispatch=()=>true}) {
  if(!generic && !investigation(text)) return null
  const id=(generic?'steward-work-':'long-query-')+digest(owner+'\0'+(requestId||randomUUID()))
  const old=records(ledger.snapshot()).find(j=>j.id===id)
  if(old)return receipt(old)
  const controller=ctx.get('sessionController'), list=await bounded(Promise.resolve().then(()=>controller.list({},NO_ABORT_SIGNAL)).catch(()=>null),750,null)
  const listed=new Map((list?.items||[]).map(x=>[x.sessionId,x]))
  const steward=ledger.snapshot(), entries=Object.values(steward.watch||{})
  const targets=generic?[]:entries.filter(e=>e.sessionId!==owner && !assistant(e) && [e.alias,e.sessionId,listed.get(e.sessionId)?.projections?.values?.title].some(v=>matches(text,v))).map(e=>e.sessionId)
  const allowedHelper=e=>generic?e?.tag==='管家助手':assistant(e)
  const candidates=entries.filter(e=>e.sessionId!==owner && allowedHelper(e) && (!onlyHelper||onlyHelper===e.sessionId))
  const project=id=>{
    if(listed.get(id)?.host || listed.get(id)?.remote===true)return null
    const fromList=listed.get(id)?.cwd
    if(typeof fromList==='string' && path.isAbsolute(fromList))return path.normalize(fromList)
    try{const sess=ctx.get('agents')?.get(id)?.session,wd=ctx.get('workingDirectory')
      if(sess && wd?.host?.(sess)===undefined){const p=wd?.get?.(sess);return typeof p==='string'&&path.isAbsolute(p)?path.normalize(p):null}
    }catch{}
    return null
  }
  const same=(a,b)=>Boolean(a&&b&&path.relative(a,b)==='')
  // For arbitrary work never expose a task to a helper in another/unknown project.
  // An explicit absolute directory can select a registered workspace; otherwise use the steward's.
  const paths=generic?[...text.matchAll(/(?:^|[\s"'（(，：:])((?:[A-Za-z]:[\\/]|\/(?!\/))[^\s"'|，。；！？：：）)]+)/g)].map(m=>path.normalize(m[1])):[]
  const root=project(owner)
  const eligible=e=>!generic || (paths.length?paths.every(p=>{const base=project(e.sessionId);if(!base)return false;const rel=path.relative(base,p);return !rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)}):same(project(e.sessionId),root))
  const confirmedIdle=async sessionId=>{
    const raw=await bounded(Promise.resolve().then(()=>controller.state({sessionId},NO_ABORT_SIGNAL)).catch(()=>null),750,null)
    return raw?.running===false && Array.isArray(raw.queue) && raw.queue.length===0 && (!raw.pendingInput||Array.isArray(raw.pendingInput)&&!raw.pendingInput.length)
  }
  const ready=(await Promise.all(candidates.map(async e=>{
    const item=listed.get(e.sessionId)
    if(!item||item.running===true||item.agentAvailable===false||!eligible(e))return null
    return await confirmedIdle(e.sessionId)?e:null
  }))).filter(Boolean)
  const saved=await ledger.mutate(s=>{
    s.longQueries||=[]
    if(s.longQueries.some(j=>j.id===id))return null
    if(s.settings.stewardId!==owner)throw Error('总管家已变更')
    // Retain the old request ID: even when the lease expires it is never replayed.
    for(const j of s.longQueries)if(active(j)&&Date.now()-j.at>86400000){j.status='ended';j.reason='回传超时，请人工核对'}
    const helper=ready.find(e=>allowedHelper(s.watch?.[e.sessionId])&&!s.longQueries.some(j=>j.helper===e.sessionId && active(j)))
    const reason=!generic&&!targets.length?'没有明确匹配的常用目标':targets.length>4?'匹配目标过多，请缩小范围':!helper?'没有能确认空闲且工作区匹配的已登记助手':null
    const j={id,owner,generic,needsHelper:!!reason && (generic||targets.length>0&&targets.length<=4),goal:generic?'用户委托':'只读对照会话事件与环境证据',targets,targetNames:targets.slice(0,4).map(t=>String(s.watch[t]?.alias||listed.get(t)?.projections?.values?.title||t).slice(0,50)),at:Date.now(),status:reason?'waiting':'reserved',reason,helper:reason?null:helper.sessionId,label:reason?'':String(helper.alias||'管家助手').slice(0,60)}
    if(s.longQueries.length>=500){const i=s.longQueries.findIndex(x=>!active(x));if(i<0)throw Error('调查记录已满，请人工核对未结调查');s.longQueries.splice(i,1)}
    s.longQueries.push(j);return j
  })
  const job=records(ledger.snapshot()).find(j=>j.id===id)
  if(!saved || job.status!=='reserved')return receipt(job)
  let sent=false
  const submit=async()=>{try {
    const samples=[],salt=randomUUID()
    for(const [i,target] of targets.entries()){
      if(!ledger.snapshot().watch?.[target])throw Error('scope changed')
      samples.push({target:i+1,evidence:evidence(await bounded(readEvents(ctx,target),750,[]),salt)})
    }
    // External sessions can start while the durable lease is being flushed.
    if(!await confirmedIdle(job.helper)){
      await ledger.mutate(()=>{if(job.status==='reserved'){job.status='waiting';job.needsHelper=true;job.reason='助手状态已变化，未发送'}})
      return
    }
    const s=ledger.snapshot()
    if(!canDispatch()||s.settings.stewardId!==owner||!allowedHelper(s.watch?.[job.helper])||targets.some(t=>!s.watch?.[t]))throw Error('scope changed')
    // Scoped investigations contain numeric evidence only; general work uses the exact owner's request.
    const msg=generic?'来自所有者的单项委托（只在本助手的工作区和既有权限内处理，不扩大权限，不自行派生或转派；需要批准的操作仍须向用户确认）。仅以当前任务为范围，不夹带其他会话记录。完成后汇报结果、验证与未完成项。\n'+text:'只读调查：仅分析下列结构化会话证据。不使用工具或执行命令，不接管决策。按目标编号对照端口、进程和时间，指出可证实的事实及未确认项。回合结束不是进程关停；缺少数据请直说，不推断因果。\n'+JSON.stringify(samples)
    if(generic && !eligible({sessionId:job.helper}))throw Error('scope changed')
    if(generic && transfer)transfer(job.helper,id)
    sent=true
    const response=await bounded(controller.prompt({sessionId:job.helper,requestId:id,mode:'queue',content:[{type:'text',text:msg}]},NO_ABORT_SIGNAL),5000,{timeout:true})
    if(response?.timeout)throw Error('unknown')
    if(response?.accepted===false || response?.ok===false) {sent=false;throw Error('refused')}
    await ledger.mutate(()=>{if(job.status==='reserved')job.status='queued'})
  } catch {
    await ledger.mutate(()=>{if(job.status==='reserved'){job.status=sent?'unknown':'waiting';job.reason=sent?'接收状态未知':'范围已变更或宿主拒绝接收'}})
  }}
  await bounded(submit(),180,null)
  return receipt(job)
}
export async function finishLongQuery(ledger,sessionId,rpcId,turn,reason,hasReply) {
  if(typeof rpcId!=='string'||!/^(?:long-query-|steward-work-)/.test(rpcId))return
  const job=records(ledger.snapshot()).find(j=>j.id===rpcId&&j.helper===sessionId&&active(j))
  if(job)await ledger.mutate(()=>{job.status=hasReply && ['completed','success','stop'].includes(reason)?'returned':'ended';job.turn=turn;job.end=Date.now()})
}
