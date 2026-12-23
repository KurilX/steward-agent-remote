// A report is a host present() manifest for a positively correlated request, not a path in model text.
import path from 'node:path'
import fs from 'node:fs/promises'
import {constants} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {AsyncLocalStorage} from 'node:async_hooks'
import {scrub} from './export-review.js'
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
  if(!/^\/report(?:\s|$)/i.test(text))return {text}
  const m=text.match(/^\/report\s+([^|\r\n]+?)\s*\|\s*([\s\S]+)$/i), file=relativeName(m?.[1]?.trim())
  if(!file||!m[2].trim())throw Error('用法：/report reports/result.md | 任务。请指定工作区内的 md/html/txt 或 png/jpeg/webp 相对路径。')
  return {expected:file,text:m[2].trim()+'\n本次请将最终报告保存到 '+file+' 并用宿主 present 正式交付。'}
}
// Check each component and the open file identity before reading; no scanning, glob, or following links.
async function bytes(root,rel) {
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
    if(st.dev!==before.dev||st.ino!==before.ino||st.nlink!==1n||st.size!==before.size||!samePath(await fs.realpath(p),p))throw Error('报告已变更')
    const contents=Buffer.alloc(Number(st.size));let offset=0
    while(offset<contents.length){const r=await fd.read(contents,offset,contents.length-offset,offset);if(!r.bytesRead)throw Error('报告已变更');offset+=r.bytesRead}
    const end=await fd.stat({bigint:true});if(end.size!==st.size||end.ctimeNs!==st.ctimeNs||end.nlink!==1n)throw Error('报告已变更')
    if(imageOf(rel)){if(rasterType(contents)!==imageOf(rel))throw Error('图片类型不符');return contents}
    const text=new TextDecoder('utf-8',{fatal:true}).decode(contents)
    if(text.includes('\0')||scrub(text)!==text)throw Error('报告可能包含敏感数据，请先脱敏后重新交付')
    return contents
  }finally{await fd.close()}
}
export function createReports({getCtx,ledger,sendFile,publishImage,deliverImage,now=Date.now}){
  const tickets=new Map(), turns=new Map(), records=new Map(), native=new Map(), spawn=new AsyncLocalStorage()
  const state=()=>ledger.snapshot(), owner=()=>state().settings.stewardId
  const allowed=s=>s===owner()||Object.hasOwn(state().watch||{},s)||(native.get(s)?.expires>now())
  const rootFor=id=>{try{const session=getCtx().get('agents')?.get?.(id)?.session||native.get(id)?.session;return session?rootOf(session):null}catch{return null}}
  const revision=new Map()
  const valid=t=>t && !t.revoked && (!t.parent || valid(t.parent)) && t.owner===owner() && t.expires>now() && allowed(t.target) && t.project===rootFor(t.target) && (revision.get(t.target)||0)===t.rev &&
    (!t.to||(state().settings.feishu?.boundOpenId===t.to.openId && state().settings.feishu?.boundChatId===t.to.chatId && state().settings.feishu?.appId===t.to.appId && state().settings.feishu?.boundAt===t.to.boundAt))
  function prune(){for(const [id,c] of native)if(c.expires<=now())native.delete(id);for(const m of [records,tickets])for(const [k,v] of m)if(!valid(v))m.delete(k)}
  function issue(target,{expected=null,to=null,parent=null,requestId=null}={}){
    prune();if(!owner()||!allowed(target)||tickets.size>=250)return null
    if(expected&&!relativeName(expected))throw Error('无效报告路径')
    const project=rootFor(target);if(!project)return null
    const key=requestId||'steward-report-'+randomUUID();tickets.set(key,{owner:owner(),target,parent,project,rev:revision.get(target)||0,to,expected,expires:now()+TTL});return key
  }
  // No model round on the steward for an owner-routed job. Rebind only an existing,
  // still valid ticket; explicit-file authority never crosses project roots.
  function transfer(ownerId,key,target,id){
    const t=tickets.get(key)
    if(!t)return
    if(t.target!==ownerId||ownerId!==owner()||!valid(t)||(t.expected&&rootFor(target)!==t.project))throw Error('报告授权范围已改变')
    if(!issue(target,{parent:t,to:t.to,expected:t.expected,requestId:id}))throw Error('助手无法接收报告授权')
    tickets.delete(key)
  }
  const taskTickets=new Map()
  function bindTask(rpc,job){const t=turns.get(owner());if(!t?.request||t.mixed||t.rpc!==rpc||!valid(t.request))return
    if(taskTickets.size>=250)taskTickets.delete(taskTickets.keys().next().value);taskTickets.set(job,t.request)}
  function handoffTask(job,target,id){const t=taskTickets.get(job);if(!t||!valid(t))return;taskTickets.delete(job)
    if(t.expected&&rootFor(target)!==t.project)throw Error('报告工作区不匹配');issue(target,{parent:t,to:t.to,expected:t.expected,requestId:id})}
  function delegate(parent,target,requestId=null){
    const t=turns.get(parent);if(parent===owner()&&t?.request&&valid(t.request)&&!t.mixed&&allowed(target)&&target!==parent)
      return issue(target,{...t.request,parent:t.request,requestId,expected:t.request.project===rootFor(target)?t.request.expected:null})
    return null
  }
  // A native child must be newly created *inside* this host's subagent tool invocation, not merely have the same parent.
  function aroundTool(exec,next){const p=turns.get(exec?.agent?.id)
    if(exec?.name!=='subagent'||!exec.toolStep||!p?.request||p.mixed||!valid(p.request))return next()
    return spawn.run({parent:exec.agent.id,request:p.request,created:new Map()},next)
  }
  function nativeStart(info){const link=spawn.getStore(), session=link?.created.get(info?.id)
    if(!session||info.local!==true||info.parentSessionId!==link.parent||!valid(link.request)||native.size>=128)return
    const root=rootOf(session);if(!root)return
    const q={...link.request,owner:owner(),target:info.id,parent:link.request,project:root,rev:revision.get(info.id)||0,expected:root===link.request.project?link.request.expected:null}
    native.set(info.id,{session,expires:q.expires,request:q,parent:link.parent})
  }
  function rootOf(session){
    const wd=getCtx().get('workingDirectory');if(typeof wd?.host!=='function'||wd.host(session)!==undefined||typeof wd.get!=='function')return null
    const root=wd.get(session);return typeof root==='string'&&path.isAbsolute(root)&&!root.startsWith('\\\\')?root:null
  }
  async function release(r){
    if(!valid(r))throw Error('任务、私聊绑定或授权已失效')
    if(r.status!=='pending')return
    r.status='checking'
    try{
      const data=await bytes(r.root,r.relative)
      if(!valid(r))throw Error('任务或绑定已失效')
      if(imageOf(r.relative)){
        const v=await publishImage({source:'子会话交付：'+r.name,mediaType:imageOf(r.relative),read:()=>data,to:r.to,guard:()=>valid(r)})
        if(!valid(r))throw Error('授权已改变')
        r.imageId=v.id;r.status='ready'
        if(r.to){try{const receipt=await deliverImage(v.id);r.status=receipt.state==='sent'?'sent':'delivery-unknown'}catch{r.status='delivery-unknown'}}
        return
      }
      r.bytes=data;r.status='ready'
      if(r.to){try{await sendFile(r.to,r.name,data,()=>valid(r));r.status='sent'}catch{r.status='delivery-unknown'}}
    }catch{r.status='blocked';r.bytes=null}
  }
  function event(session,e){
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
      for(const file of d.files.slice(0,8)){
        if(typeof file?.path!=='string'||!path.isAbsolute(file.path))continue
        const rel=relativeName(path.relative(root,file.path).split(path.sep).join('/'))
        if(rel&&t.files.length<4&&!t.files.some(f=>f.relative===rel))t.files.push({root,relative:rel})
      }
    }
    if(e.type!=='turn/end')return
    turns.delete(s)
    if(t.mixed||!valid(t.request)||d.reason?.kind!=='completed')return
    prune()
    const jobs=[]
    for(const f of t.files){if(records.size>=48)break
      const id=randomUUID(),r={...t.request,...f,id,name:path.basename(f.relative),status:'pending'}
      records.set(id,r)
      if(r.expected===r.relative)jobs.push(release(r))
    }
    return Promise.all(jobs)
  }
  async function panel(action,id){
    prune()
    if(action==='list')return Array.from(records.values(),r=>({id:r.id,name:r.name,relative:r.relative,status:r.status,toFeishu:!!r.to,sessionId:r.target,imageId:r.imageId}))
    const r=records.get(id);if(!valid(r))throw Error('报告不存在或已过期')
    if(action==='approve'){await release(r);return {status:r.status}}
    if(action==='download'&&r.bytes)return {name:r.name,data:r.bytes.toString('base64')}
    throw Error('此报告尚不可下载')
  }
  return {issue,delegate,bindTask,handoffTask,transfer,drop:key=>tickets.delete(key),event,panel,aroundTool,nativeStart}
}
