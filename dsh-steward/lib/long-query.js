// Read-only investigation dispatch. No free-form user instructions or raw logs in helper prompts.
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
function receipt(j) {
  const msg=({waiting:'未派发：'+j.reason+'。请指定常用会话，或选择空闲的管家助手后重新发起。',reserved:'已登记，等待宿主接单；不会重复派发。',unknown:'宿主未确认接单；请检查助手会话，不会自动重试。',queued:'宿主已接受，等待助手回传。',returned:'助手已回传，可在助手会话查看本轮结果。',ended:'助手已结束但没有可核实的正常回传，请查看助手会话。'})[j.status]
  return {delegation:true,accepted:['queued','returned'].includes(j.status),status:j.status,id:j.id,helper:j.helper||null,message:'只读调查 '+j.id.slice(-8)+(j.label?' · '+j.label:'')+'：'+msg+(j.targetNames?.length?' 目标：'+j.targetNames.map((n,i)=>(i+1)+'. '+n).join('、'):'')}
}
const assistant=e=>e?.tag==='管家助手' || /^长查助手[ABＡＢ](?:$|[ ·（(])/i.test(String(e?.alias||''))
// A narrowly recognized, named status question must not become an exploratory shell turn.
export async function statusReply({ctx,ledger,owner,text}) {
  if(investigation(text)||text.length>180||/(?:然后|顺便|并且|帮我(?:改|执行)|[；;\n])/.test(text))return null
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
export async function dispatchLongQuery({ctx,ledger,owner,text,requestId}) {
  if(!investigation(text)) return null
  const id='long-query-'+digest(owner+'\0'+(requestId||randomUUID()))
  const old=records(ledger.snapshot()).find(j=>j.id===id)
  if(old)return receipt(old)
  const controller=ctx.get('sessionController'), list=await Promise.resolve().then(()=>controller.list({},NO_ABORT_SIGNAL)).catch(()=>null)
  const listed=new Map((list?.items||[]).map(x=>[x.sessionId,x]))
  const steward=ledger.snapshot(), entries=Object.values(steward.watch||{})
  const targets=entries.filter(e=>e.sessionId!==owner && !assistant(e) && [e.alias,e.sessionId,listed.get(e.sessionId)?.projections?.values?.title].some(v=>matches(text,v))).map(e=>e.sessionId)
  const ready=[]
  for(const e of entries.filter(e=>e.sessionId!==owner && assistant(e))) {
    const item=listed.get(e.sessionId)
    if(!item||item.running===true||item.agentAvailable===false)continue
    const state=await readState(ctx,e.sessionId)
    if(state && !state.running&&!state.needsYou&&!state.queueCount)ready.push(e)
  }
  const saved=await ledger.mutate(s=>{
    s.longQueries||=[]
    if(s.longQueries.some(j=>j.id===id))return null
    if(s.settings.stewardId!==owner)throw Error('总管家已变更')
    // Retain the old request ID: even when the lease expires it is never replayed.
    for(const j of s.longQueries)if(active(j)&&Date.now()-j.at>86400000){j.status='ended';j.reason='回传超时，请人工核对'}
    const helper=ready.find(e=>assistant(s.watch?.[e.sessionId])&&!s.longQueries.some(j=>j.helper===e.sessionId && active(j)))
    const reason=!targets.length?'没有明确匹配的常用目标':targets.length>4?'匹配目标过多，请缩小范围':!helper?'没有可确认空闲的已登记助手':null
    const j={id,owner,goal:'只读对照会话事件与环境证据',targets,targetNames:targets.slice(0,4).map(t=>String(s.watch[t]?.alias||listed.get(t)?.projections?.values?.title||t).slice(0,50)),at:Date.now(),status:reason?'waiting':'reserved',reason,helper:reason?null:helper.sessionId,label:reason?'':String(helper.alias||'管家助手').slice(0,60)}
    if(s.longQueries.length>=500){const i=s.longQueries.findIndex(x=>!active(x));if(i<0)throw Error('调查记录已满，请人工核对未结调查');s.longQueries.splice(i,1)}
    s.longQueries.push(j);return j
  })
  const job=records(ledger.snapshot()).find(j=>j.id===id)
  if(!saved || job.status!=='reserved')return receipt(job)
  let sent=false
  try {
    const samples=[],salt=randomUUID()
    for(const [i,target] of targets.entries()){
      if(!ledger.snapshot().watch?.[target])throw Error('scope changed')
      samples.push({target:i+1,evidence:evidence(await readEvents(ctx,target),salt)})
    }
    const s=ledger.snapshot()
    if(s.settings.stewardId!==owner||!assistant(s.watch?.[job.helper])||targets.some(t=>!s.watch?.[t]))throw Error('scope changed')
    // No user text is executed, no answers/approvals, and no commands suggested.
    const msg='只读调查：仅分析下列结构化会话证据。不使用工具或执行命令，不接管决策。按目标编号对照端口、进程和时间，指出可证实的事实及未确认项。回合结束不是进程关停；缺少数据请直说，不推断因果。\n'+JSON.stringify(samples)
    sent=true
    const response=await controller.prompt({sessionId:job.helper,requestId:id,mode:'queue',content:[{type:'text',text:msg}]},NO_ABORT_SIGNAL)
    if(response?.accepted===false || response?.ok===false) {sent=false;throw Error('refused')}
    await ledger.mutate(()=>{if(job.status==='reserved')job.status='queued'})
  } catch {
    await ledger.mutate(()=>{if(job.status==='reserved'){job.status=sent?'unknown':'waiting';job.reason=sent?'接收状态未知':'范围已变更或宿主拒绝接收'}})
  }
  return receipt(job)
}
export async function finishLongQuery(ledger,sessionId,rpcId,turn,reason,hasReply) {
  if(typeof rpcId!=='string'||!rpcId.startsWith('long-query-'))return
  const job=records(ledger.snapshot()).find(j=>j.id===rpcId&&j.helper===sessionId&&active(j))
  if(job)await ledger.mutate(()=>{job.status=hasReply && ['completed','success','stop'].includes(reason)?'returned':'ended';job.turn=turn;job.end=Date.now()})
}
