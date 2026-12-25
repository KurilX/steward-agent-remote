// A report is a host present() manifest for a positively correlated request, not a path in model text.
import path from 'node:path'
import fs from 'node:fs/promises'
import {constants} from 'node:fs'
import {randomUUID,createHash} from 'node:crypto'
import {AsyncLocalStorage} from 'node:async_hooks'
import {naturalQuery,candidates,modelRequest,sameVersion,presentedVersion,fileVersion} from './natural-reports.js'
import {scrub} from './export-review.js'
import {inspectLocalText,validReceiptId} from './report-local-safety.js'
import {ReportFileRejection} from './report-platform-receipt.js'
import {createReadLanes} from './perf-read.js'
import {IMAGE_LIMIT,rasterType} from './image-relay.js'
const imgMime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}
const imageOf=rel=>imgMime[path.extname(rel).toLowerCase()]
const LIMIT=512*1024, TTL=60*60*1000
const extensions=new Set(['.md','.html','.htm','.txt',...Object.keys(imgMime)])
const samePath=(a,b)=>path.relative(a,b)===''
function relativeName(s) {
  if(typeof s!=='string'||s.length>240||/[\x00-\x1f<>:"|?*]/.test(s)||path.isAbsolute(s)||s.includes('\\')||!extensions.has(path.extname(s).toLowerCase()))return null
  if(s.split('/').some(p=>!p||p==='.'||p==='..'||p.startsWith('.')||/[. ]$/.test(p)||/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p)))return null
  return s
}
export function parseReport(text){
  // The pipe form is a deliberate legacy pre-authorization, not natural report discovery.
  const m=text.match(/^\/report\s+([^|\r\n]+?)\s*\|\s*([\s\S]*)$/i)
  if(m){
    const file=relativeName(m[1].trim()),task=m[2].trim()
    if(!file||!task)throw Error('用法：/report reports/result.md | 任务。请指定工作区内的 md/html/txt 或 png/jpeg/webp 相对路径；取回旧报告可以直接用 /report 后写描述。')
    return {expected:file,text:task+'\n本次请将最终报告保存到 '+file+' 并用宿主 present 正式交付。只能说明已交给宿主；不得声称飞书已经送达，附件以飞书回执为准。'}
  }
  const query=naturalQuery(text)
  return query===null?{text}:{query,text}
}
// Check each component and the open file identity before reading; no scanning, glob, or following links.
async function bytes(root,rel,version,includeCopy=false) {
  if(!relativeName(rel)||!path.isAbsolute(root)||samePath(root,path.parse(root).root)||!samePath(await fs.realpath(root),root))throw Error('无效的本机项目目录')
  let p=root
  for(const seg of rel.split('/')){
    p=path.join(p,seg)
    const st=await fs.lstat(p)
    if(st.isSymbolicLink()||!samePath(await fs.realpath(p),p))throw Error('不接受链接或重解析路径')
  }
  const before=await fs.lstat(p,{bigint:true})
  if(!before.isFile()||before.nlink!==1n||before.ino===0n||before.size>BigInt(imageOf(rel)?IMAGE_LIMIT:LIMIT))throw Error('报告不可读、非独立普通文件或超过该类型上限')
  const fd=await fs.open(p,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0))
  try {
    const st=await fd.stat({bigint:true})
    if(!sameVersion(st,version)||st.dev!==before.dev||st.ino!==before.ino||st.nlink!==1n||st.size!==before.size||!samePath(await fs.realpath(p),p))throw Error('报告已变更')
    const contents=Buffer.alloc(Number(st.size));let offset=0
    while(offset<contents.length){const r=await fd.read(contents,offset,contents.length-offset,offset);if(!r.bytesRead)throw Error('报告已变更');offset+=r.bytesRead}
    const end=await fd.stat({bigint:true});if(!sameVersion(end,version)||end.size!==st.size||end.ctimeNs!==st.ctimeNs||end.nlink!==1n)throw Error('报告已变更')
    if(scrub(path.basename(rel))!==path.basename(rel))throw Error('报告文件名可能包含敏感数据')
    if(imageOf(rel)){if(rasterType(contents)!==imageOf(rel))throw Error('图片类型不符');return {data:contents,safety:{kind:'clear'},version:fileVersion(st)}}
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(contents)
    const safety=inspectLocalText(rel,text,includeCopy)
    return {data:safety.kind==='clear'?contents:null,safety,version:fileVersion(st)}
  }finally{await fd.close()}
}
export function createReports({getCtx,ledger,sendFile,notify,publishImage,deliverImage,now=Date.now}){
  const tickets=new Map(), turns=new Map(), records=new Map(), native=new Map(), spawn=new AsyncLocalStorage()
  const state=()=>ledger.snapshot(), owner=()=>state().settings.stewardId
  const allowed=s=>s===owner()||Object.hasOwn(state().watch||{},s)||(native.get(s)?.expires>now())
  const rootFor=id=>{try{const session=getCtx().get('agents')?.get?.(id)?.session||native.get(id)?.session;return session?rootOf(session):null}catch{return null}}
  const revision=new Map()
  const readCold=createReadLanes({limit:6})
  const localPath=value=>typeof value==='string'&&path.isAbsolute(value)&&!/^[\\/]{2}/.test(value)&&!samePath(value,path.parse(value).root)
  function attached(target){
    try{return getCtx().get('agents')?.get?.(target)||null}catch{return null}
  }
  function naturalRoot(target){
    if(!allowed(target))return null
    try{
      const access=getCtx().get('remoteAccess')
      if(access?.allows&&access.allows({kind:'session',id:target})!==true)return null
      const session=attached(target)?.session||native.get(target)?.session,root=rootFor(target)
      return session?.id===target&&localPath(session.header?.cwd)&&localPath(root)?root:null
    }catch{return null}
  }
  function bindingValid(to) {
    const f=state().settings.feishu
    return !to||(f?.enabled!==false&&f?.boundOpenId===to.openId&&f?.boundChatId===to.chatId&&f?.appId===to.appId&&f?.boundAt===to.boundAt)
  }
  async function ensureReportTarget(target,to){
    const originalOwner=owner(),rev=revision.get(target)||0
    function inScope(){
      if(!originalOwner||owner()!==originalOwner||!allowed(target)||!bindingValid(to)||(revision.get(target)||0)!==rev)return false
      try{const access=getCtx().get('remoteAccess');return !access?.allows||access.allows({kind:'session',id:target})===true}catch{return false}
    }
    const denied='无法确认当前会话的本机工作区，未发送。请确认会话仍在常用列表且工作区可用。'
    if(!inScope())throw Error(denied)
    if(naturalRoot(target))return
    if(attached(target))throw Error(denied) // Live but unsafe (not local or unavailable); never fall back to saved cwd.
    const ctx=getCtx(),controller=ctx.get('sessionController')
    if(typeof controller?.resolveAgent!=='function')throw Error(denied)
    // Official host resume only: a verified, registered session, never a guessed workspace or default directory.
    const state=await readCold(target,()=>controller.resolveAgent(target),5000)
    if(state.state==='timeout')throw Error('恢复会话以检查报告工作区超时，未发送；请稍后重试。')
    const agent=state.value?.error?null:state.value?.agent||state.value
    const session=agent?.session, next=attached(target)?.session
    if(!inScope()||session?.id!==target||session!==next||!naturalRoot(target))
      throw Error(denied)
  }
  const valid=t=>t && !t.revoked && (!t.parent || valid(t.parent)) && t.owner===owner() && t.expires>now() && allowed(t.target) && t.project===rootFor(t.target) && (revision.get(t.target)||0)===t.rev &&
    bindingValid(t.to) && (!t.lookup||t.project===naturalRoot(t.target))
  function prune(){for(const [id,c] of native)if(c.expires<=now())native.delete(id);for(const m of [records,tickets])for(const [k,v] of m)if(!valid(v))m.delete(k)}
  function issue(target,{expected=null,to=null,parent=null,requestId=null,lookup=null}={}){
    prune();if(!owner()||!allowed(target)||tickets.size>=250)return null
    if(expected&&!relativeName(expected))throw Error('无效报告路径')
    const project=rootFor(target);if(!project)return null
    const key=requestId||'steward-report-'+randomUUID();tickets.set(key,{owner:owner(),target,parent,project,rev:revision.get(target)||0,to,expected,lookup,expires:now()+TTL});return key
  }
  // An explicit report lookup authorizes a stable, bounded set of EXISTING versions, never model-selected arbitrary paths.
  async function prepare(target,text,to=null,sourceId=null){
    const q=parseReport(text)
    if(!q.query){
      const requestId=issue(target,{expected:q.expected,to})
      if(q.expected&&!requestId)throw Error('不能授权此会话交付报告')
      return {...q,requestId}
    }
    await ensureReportTarget(target,to)
    const requestId=issue(target,{to}),t=tickets.get(requestId)
    if(!valid(t))throw Error('报告授权不可用，请检查工作区及会话绑定。')
    try{
      if(to){
        if(typeof sourceId!=='string'||!sourceId||sourceId.length>256)throw Error('缺少私聊消息编号，未发送。请重新输入命令。')
        const key=createHash('sha256').update(JSON.stringify([to.appId,to.openId,to.chatId,to.boundAt,sourceId])).digest('hex')
        const reserved=await ledger.mutate(s=>{
          const entries=(s.reportLookups||[]).filter(v=>v.until>now())
          if(entries.some(v=>v.key===key))return false
          if(entries.length>=1024)throw Error('报告检索频率过高，请稍后重试。')
          s.reportLookups=[...entries,{key,until:now()+24*TTL}];return true
        })
        if(!reserved)throw Error('此消息已处理过；不会重复投递。请先查看原私聊。')
      }
      const prior=[...records.values()].filter(r=>valid(r)&&r.project===t.project&&r.owner===t.owner&&
        (!t.to?!r.to:r.to?.appId===t.to.appId&&r.to?.chatId===t.to.chatId&&r.to?.openId===t.to.openId&&r.to?.boundAt===t.to.boundAt)&&
        !['blocked','delivery-unknown','delivery-rejected'].includes(r.status)).reverse()
      const list=await candidates(t.project,prior,relativeName)
      if(!valid(t)||naturalRoot(target)!==t.project)throw Error('工作区或绑定已变化，未发送。')
      if(!list.length)throw Error('当前会话的工作区没有可供模型选择的已完成报告，未发送。可在生成报告的会话中重试，或先正式交付报告。')
      t.lookup={files:new Map(list.map(v=>[v.relative,v])),used:false,notice:false,delegated:false}
      return {...q,text:modelRequest(q.query,list),requestId}
    }catch(e){tickets.delete(requestId);throw e}
  }
  // No model round on the steward for an owner-routed job. Rebind only an existing,
  // still valid ticket; explicit-file authority never crosses project roots.
  function transfer(ownerId,key,target,id){
    const t=tickets.get(key)
    if(!t)return
    if(t.target!==ownerId||ownerId!==owner()||!valid(t)||((t.expected||t.lookup)&&rootFor(target)!==t.project))throw Error('报告授权范围已改变')
    if(!issue(target,{parent:t,to:t.to,expected:t.expected,lookup:t.lookup,requestId:id}))throw Error('助手无法接收报告授权')
    tickets.delete(key)
  }
  const taskTickets=new Map()
  function bindTask(rpc,job){const t=turns.get(owner());if(!t?.request||t.mixed||t.rpc!==rpc||!valid(t.request))return
    if(taskTickets.size>=250)taskTickets.delete(taskTickets.keys().next().value);taskTickets.set(job,t.request)}
  function handoffTask(job,target,id){const t=taskTickets.get(job);if(!t||!valid(t))return;taskTickets.delete(job)
    if((t.expected||t.lookup)&&rootFor(target)!==t.project)throw Error('报告工作区不匹配');if(t.lookup)t.lookup.delegated=true;issue(target,{parent:t,to:t.to,expected:t.expected,lookup:t.lookup,requestId:id})}
  function delegate(parent,target,requestId=null){
    const t=turns.get(parent);if(parent===owner()&&t?.request&&valid(t.request)&&!t.mixed&&allowed(target)&&target!==parent){
      if(t.request.lookup&&t.request.project!==rootFor(target))return null
      if(t.request.lookup)t.request.lookup.delegated=true
      return issue(target,{...t.request,parent:t.request,requestId,expected:t.request.project===rootFor(target)?t.request.expected:null})}
    return null
  }
  // A native child must be newly created *inside* this host's subagent tool invocation, not merely have the same parent.
  function aroundTool(exec,next){const p=turns.get(exec?.agent?.id)
    if(exec?.name!=='subagent'||!exec.toolStep||!p?.request||p.mixed||!valid(p.request))return next()
    return spawn.run({parent:exec.agent.id,request:p.request,created:new Map()},next)
  }
  function nativeStart(info){const link=spawn.getStore(), session=link?.created.get(info?.id)
    if(!session||info.local!==true||info.parentSessionId!==link.parent||!valid(link.request)||native.size>=128)return
    const root=rootOf(session);if(!root||(link.request.lookup&&root!==link.request.project))return
    if(link.request.lookup)link.request.lookup.delegated=true
    const q={...link.request,owner:owner(),target:info.id,parent:link.request,project:root,rev:revision.get(info.id)||0,expected:root===link.request.project?link.request.expected:null}
    native.set(info.id,{session,expires:q.expires,request:q,parent:link.parent})
  }
  function rootOf(session){
    const wd=getCtx().get('workingDirectory');if(typeof wd?.host!=='function'||wd.host(session)!==undefined||typeof wd.get!=='function')return null
    const root=wd.get(session);return typeof root==='string'&&path.isAbsolute(root)&&!root.startsWith('\\\\')?root:null
  }
  async function notice(r,text,key='notice'){
    if(!r.to||r[key]||!valid(r))return false
    r[key]='pending'
    try{
      const outcome=await notify?.(text,r.to,()=>valid(r))
      r[key]=outcome?.state==='sent'?'platform-accepted':'unknown'
    }catch{r[key]='unknown'}
    return r[key]==='platform-accepted'&&valid(r)
  }
  async function submitFile(r,derived=false){
    const label=derived?'脱敏副本':'附件'
    let why
    try{
      const receipt=await sendFile(r.to,r.name,r.bytes,()=>valid(r))
      r.status=validReceiptId(receipt)?(derived?'redacted-submitted':'sent'):'delivery-unknown'
    }catch(e){
      why=e instanceof ReportFileRejection?e.reason:null
      r.status=why?'delivery-rejected':'delivery-unknown'
    }
    if(r.status==='delivery-rejected'){
      const cause=why==='content'?'内容策略':'访问权限'
      await notice(r,label+'被飞书明确拒绝（'+cause+'），不会自动重发。请核对平台策略或权限。','terminalNotice')
    }else if(r.status==='delivery-unknown'){
      await notice(r,label+'未获得飞书文件消息回执，投递状态未知。请先查看原私聊；不会自动重发。','terminalNotice')
    }
  }
  async function localBlock(r){
    r.status='blocked';r.bytes=null
    if(r.notice==='platform-accepted'&&r.localGate==='blocked-original')
      await notice(r,'脱敏副本复查未通过，最终未发送任何附件。请在本机核对报告。','terminalNotice')
    else await notice(r,'附件未发出：总管家本机安全检查没有通过。请在本机核对文件或脱敏后重新交付；原件不会重发。')
  }
  async function release(r){
    if(!valid(r))throw Error('任务、私聊绑定或授权已失效')
    if(r.status!=='pending')return
    r.status='checking'
    try{
      const scanned=await bytes(r.root,r.relative,r.version)
      if(!valid(r)){r.status='blocked';return}
      if(scanned.safety.kind!=='clear'){
        // Only command-authorized, already presented reports may get the one derivative.
        // Approval of an unrelated attachment, a local panel request, or a model's text
        // cannot confer policy permission for this automatic path.
        if(scanned.safety.kind!=='derivable'||!r.to||!(r.lookup||r.expected===r.relative)){await localBlock(r);return}
        r.localGate='blocked-original'
        r.status='redaction-notifying'
        const ok=await notice(r,'总管家本机敏感检查已拦截原报告，原件未发出。只有脱敏副本复查通过后才会另发一份，不会重发原件。')
        if(!ok){r.status='blocked';return}
        // Reopen only the originally inspected version. Bind the derivative to that
        // artifact, not any same-name replacement created while waiting for Feishu.
        const reprobe=await bytes(r.root,r.relative,scanned.version,true)
        if(!valid(r)||reprobe.safety.kind!=='derivable'||reprobe.safety.proof!==scanned.safety.proof){
          await localBlock(r);return
        }
        const name='报告-已脱敏'+path.extname(r.relative)
        const sanitized=reprobe.safety.sanitized
        if(inspectLocalText(name,sanitized).kind!=='clear'){await localBlock(r);return}
        const derived=Buffer.from(sanitized,'utf8')
        if(derived.length>LIMIT||!valid(r)){await localBlock(r);return}
        r.name=name;r.bytes=derived;r.localGate='derivative-only'
        r.status='redaction-sending'
        await submitFile(r,true)
        return
      }
      const data=scanned.data
      if(imageOf(r.relative)){
        const v=await publishImage({source:'子会话交付：'+r.name,mediaType:imageOf(r.relative),read:()=>data,to:r.to,guard:()=>valid(r)})
        if(!valid(r))throw Error('授权已改变')
        r.imageId=v.id;r.status='ready'
        if(r.to){try{const receipt=await deliverImage(v.id);r.status=receipt.state==='sent'?'sent':'delivery-unknown'}catch{r.status='delivery-unknown'}}
        return
      }
      r.bytes=data;r.status='ready'
      if(r.to)await submitFile(r)
    }catch{await localBlock(r)}
  }
  async function event(session,e){
    const s=session?.id,d=e?.data||{};if(!s)return
    if(e?.type==='subagent/descriptor'){const link=spawn.getStore();if(link&&link.created.size<4&&session.header?.origin==='subagent'&&session.header.parentSession===link.parent)link.created.set(s,session);return}
    if(!allowed(s))return
    if(e.type==='workspace-root/change'){revision.set(s,(revision.get(s)||0)+1);turns.delete(s);return}
    if(e.type==='turn/start'){turns.delete(s);if(Number.isSafeInteger(d.turn))turns.set(s,{turn:d.turn,files:[],request:null,mixed:false});return}
    const t=turns.get(s);if(!t)return
    if(e.type==='user/message'){
      if(['runtime-context','tool-registry','working-directory','system-prompt','model-selection','skill-catalog','time-context','subagent-settled'].includes(d.source?.kind))return
      const child=native.get(s)
      const q=d.source?.kind==='user'?tickets.get(d.source.rpcId):(d.source?.kind==='agent-message'&&d.source.senderSessionId===child?.parent?child?.request:null)
      if(child)child.request=null
      if(q&&q.target===s&&valid(q)&&!t.request&&!t.mixed){t.request=q;t.rpc=d.source.rpcId;tickets.delete(d.source.rpcId)}
      else {if(t.request)t.request.revoked=true;t.mixed=true;t.files=[]}
      return
    }
    if(d.turn!==t.turn)return
    if(e.type==='deliverables/presented'&&valid(t.request)&&!t.mixed&&typeof d.callId==='string'&&d.callId&&Array.isArray(d.files)){
      const root=rootOf(session);if(!root||root!==t.request.project)return
      if(t.request.lookup&&d.files.length>4)t.invalidManifest=true
      for(const file of d.files.slice(0,8)){
        if(typeof file?.path!=='string'||!path.isAbsolute(file.path)){t.invalidManifest=true;continue}
        const rel=relativeName(path.relative(root,file.path).split(path.sep).join('/'))
        if(t.request.lookup&&(!rel||!t.request.lookup.files.has(rel)))t.invalidManifest=true
        if(rel&&t.files.length<4&&!t.files.some(f=>f.relative===rel))t.files.push({root,relative:rel,versionAtPresent:t.request.lookup?null:presentedVersion(root,rel)})
      }
    }
    if(e.type!=='turn/end')return
    turns.delete(s)
    if(t.mixed||!valid(t.request)||d.reason?.kind!=='completed')return
    prune()
    const lookup=t.request.lookup
    if(lookup){
      if(lookup.used)return
      const messages={empty:'这次没有可验证的报告交付，未发送附件。可补充报告主题或名称后再试。',
        many:'未发送附件：这次没有唯一匹配的报告。请补充主题、版本或时间。',
        blocked:'未发送附件：报告已更改、含敏感内容，或不能安全读取。请核对后重新交付。',
        unknown:'飞书未返回有效的文件消息回执，投递状态未知。请先查看原私聊；不会自动重发。'}
      const note=async(key)=>{
        if(lookup.notice||!t.request.to||!valid(t.request))return
        lookup.notice=true
        try{await notify?.(messages[key],t.request.to)}catch{/* never retry a status notice */}
      }
      if(!t.files.length&&!t.invalidManifest){if(!lookup.delegated||t.request.parent)await note('empty');return}
      // One shared allowance for the entire owner→helper graph. No fan-out, no retry after an uncertain send.
      lookup.used=true
      const f=t.files[0],match=f&&lookup.files.get(f.relative)
      if(t.invalidManifest||t.files.length!==1||!match){await note('many');return}
      if(records.size>=48){await note('blocked');return}
      const id=randomUUID(),r={...t.request,...f,id,name:path.basename(f.relative),status:'pending',version:match.version,presentedVersion:match.version,at:match.date}
      records.set(id,r);await release(r)
      if(r.status==='blocked'&&!r.notice)await note('blocked')
      if(r.status==='delivery-unknown'&&!r.terminalNotice)await note('unknown')
      return
    }
    const jobs=[]
    for(const f of t.files){if(records.size>=48)break
      const id=randomUUID(),r={...t.request,...f,id,name:path.basename(f.relative),status:'pending',at:now()}
      records.set(id,r)
      jobs.push((async()=>{r.presentedVersion=await f.versionAtPresent;if(r.expected===r.relative)await release(r)})())
    }
    return Promise.all(jobs)
  }
  async function panel(action,id){
    prune()
    if(action==='list')return Array.from(records.values(),r=>({id:r.id,name:r.name,relative:r.relative,status:r.status,localGate:r.localGate,notice:r.notice,terminalNotice:r.terminalNotice,toFeishu:!!r.to,sessionId:r.target,imageId:r.imageId}))
    const r=records.get(id);if(!valid(r))throw Error('报告不存在或已过期')
    if(action==='approve'){await release(r);return {status:r.status}}
    if(action==='download'&&r.bytes)return {name:r.name,data:r.bytes.toString('base64')}
    throw Error('此报告尚不可下载')
  }
  return {issue,prepare,delegate,bindTask,handoffTask,transfer,drop:key=>tickets.delete(key),event,panel,aroundTool,nativeStart}
}
