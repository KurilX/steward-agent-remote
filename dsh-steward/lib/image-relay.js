// Intentionally separate from text asks, remote share RPCs and filesystem paths.
import {createHash,randomUUID} from 'node:crypto'
export const IMAGE_LIMIT=3*1024*1024
const TTL=30*60*1000, MAX_BYTES=24*1024*1024
const digest=s=>createHash('sha256').update(s).digest('hex')
const err=s=>{throw Error(s)}
export function rasterType(b){
  if(!Buffer.isBuffer(b)||!b.length||b.length>IMAGE_LIMIT)err('图片为空或超过 3 MiB')
  if(b.length>=33 && b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) && b.toString('ascii',12,16)==='IHDR')return 'image/png'
  if(b.length>8 && b[0]===255 && b[1]===216 && b[2]===255)return 'image/jpeg'
  if(b.length>=20 && b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'image/webp'
  err('仅接受真正的 PNG、JPEG 或 WebP 图片')
}
export function decoded(data){
  if(typeof data!=='string'||!data.length||data.length>4*Math.ceil(IMAGE_LIMIT/3)||data.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))err('图片数据格式或大小无效')
  const b=Buffer.from(data,'base64');if(b.toString('base64')!==data)err('图片编码无效');return b
}
export function imageBinding(settings){
  const c=settings?.feishu
  return c?.enabled&&c.boundOpenId&&c.boundChatId&&c.appId?{openId:c.boundOpenId,chatId:c.boundChatId,appId:c.appId,boundAt:c.boundAt??null}:null
}
const stamp=b=>b?JSON.stringify([b.openId,b.chatId,b.appId,b.boundAt??null]):''
export const inboundImageId=(o,to,eventId)=>digest(JSON.stringify([o,stamp(to),eventId])).slice(0,24)
const ownerSettings=ledger=>ledger.snapshot()?.settings||{}
export function createImageRelay({getCtx,ledger,reports,sendImage,now=Date.now}){
  const items=new Map(),pending=new Map();let closed=false
  function forget(id){const r=items.get(id);if(r)clearTimeout(r.timer);items.delete(id)}
  const owner=()=>ownerSettings(ledger).stewardId, binding=()=>imageBinding(ownerSettings(ledger))
  const isCurrent=r=>!!r&&r.owner===owner()&&r.until>now()&&(!r.bind||stamp(binding())===r.bind)&&(!r.guard||r.guard())
  function prune(){for(const [id,r] of items)if(!isCurrent(r))forget(id)}
  function checked(id){prune();return items.get(id)||err('图片不存在、已过期或原授权已改变')}
  function allowed(s){
    if(!s||!owner())return false
    if(s===owner()||Object.hasOwn(ledger.snapshot().watch||{},s))return true
    let hdr;try{hdr=getCtx().get('agents')?.get?.(s)?.session?.header}catch{return false}
    return hdr?.origin==='subagent'&&hdr.parentSession===owner()
  }
  const present=r=>({id:r.id,source:r.source,mediaType:r.type,bytes:r.b.length,expiresAt:r.until,deliveries:[...r.sends].map(([target,s])=>({target,state:s.state}))})
  async function stage({source,read,mediaType,to=null,eventId='',guard=null}){
    prune()
    if(closed)err('图片服务已关闭')
    const o=owner(),scope=stamp(to)
    if(!o)err('请先指定总管家')
    if(to&&scope!==stamp(binding()))err('私聊绑定已改变')
    const id=eventId?inboundImageId(o,to,eventId):randomUUID().replaceAll('-','').slice(0,24)
    if(items.has(id))return present(checked(id))
    if(pending.has(id))return pending.get(id)
    if(pending.size>=3||items.size>=40)err('图片暂存已满，请稍后再试或先移除旧图')
    const job=(async()=>{
      let b=await read();if(!Buffer.isBuffer(b))err('图片数据无效')
      const type=rasterType(b);if(mediaType&&mediaType!==type)err('图片格式与声明不符')
      const svc=getCtx().get('attachments')
      if(!svc?.validateImage)err('宿主缺少图片校验服务，未接受图片')
      try{await svc.validateImage({data:b,mediaType:type})}catch{err('宿主拒绝此图片：可能损坏、像素过大或格式不支持')}
      if(closed||o!==owner()||(scope&&scope!==stamp(binding()))||(guard&&!guard()))err('接收期间授权已改变')
      prune();if(items.size>=40||[...items.values()].reduce((n,r)=>n+r.b.length,0)+b.length>MAX_BYTES)err('图片暂存已满，请先移除旧图')
      const r={id,b,type,owner:o,bind:scope,guard,source,until:now()+TTL,sends:new Map()};items.set(id,r);r.timer=setTimeout(()=>forget(id),TTL);r.timer.unref?.();return present(r)
    })();pending.set(id,job)
    try{return await job}finally{pending.delete(id)}
  }
  async function deliver({id,target,caption='',to=null,onRequest}){
    const r=checked(id);if(to&&(stamp(to)!==stamp(binding())||r.bind!==stamp(to)))err('不是当前私聊接收的图片')
    if(typeof caption!=='string'||caption.length>2000)err('图片说明最多 2000 字')
    const external=target==='@feishu',dest=external?binding():null
    if(external&&!dest)err('未启用或绑定飞书私聊')
    if(!external&&!allowed(target))err('目标不属于当前总管家或常用子会话')
    if(external&&caption.trim())err('飞书图片不支持附注；请清空说明或发给会话')
    const k=external?'@feishu:'+digest(stamp(dest)).slice(0,12):target
    const prev=r.sends.get(k);if(prev&&prev.state!=='rejected')return {state:prev.state}
    if(r.sends.size>=32&&!prev)err('此图片的投递记录已满')
    const record={state:'sending'};r.sends.set(k,record)
    const valid=()=>items.get(id)===r&&isCurrent(r)&&(external?stamp(dest)===stamp(binding()):allowed(target))
    try{
      if(external){await sendImage(dest,r.b,valid,digest(JSON.stringify([r.owner,id,k])).slice(0,40));record.state='sent'}
      else {
        const ctl=getCtx().get('sessionController');if(!ctl?.prompt)err('宿主没有图片消息接口')
        const requestId='steward-image-'+digest(JSON.stringify([r.owner,id,target])).slice(0,48)
        if(!valid())err('授权已改变')
        reports?.issue?.(target,{to,requestId})
        onRequest?.(requestId)
        const content=[...(caption.trim()?[{type:'text',text:caption.trim()}]:[]),{type:'image',mediaType:r.type,data:r.b.toString('base64')}]
        const res=await ctl.prompt({sessionId:target,requestId,mode:'queue',content,clientTimeZone:Intl.DateTimeFormat().resolvedOptions().timeZone},new AbortController().signal)
        if(res?.accepted!==true)err('宿主没有明确接收图片')
        record.state='accepted';record.acceptedAt=now()
      }
    }catch(e){
      const reason=e?.data?.reason||e?.details?.reason||''
      if(e?.code==='session/attachment-invalid'||reason==='MODEL_DOES_NOT_SUPPORT_IMAGES'){
        record.state='rejected';err('目标模型不支持图片或宿主拒绝该图片；可换视觉模型后再试')
      }
      record.state='unknown';err('没有收到明确投递回执；请检查目标后再操作，不会自动重发')
    }
    return {state:record.state}
  }
  async function panel(input){
    if(input.action==='list'){prune();return [...items.values()].reverse().map(present)}
    if(input.action==='upload')return stage({source:'面板',mediaType:input.mediaType,read:()=>decoded(input.data)})
    if(input.action==='preview'){const r=checked(input.id);return {mediaType:r.type,data:r.b.toString('base64')}}
    if(input.action==='remove'){checked(input.id);forget(input.id);return {removed:true}}
    if(input.action==='send')return deliver({id:input.id,target:input.target,caption:input.caption})
    err('未知图片操作')
  }
  function recentAccepted(to){
    const out=new Map(),scope=stamp(to)
    if(!scope||scope!==stamp(binding()))return out
    prune()
    for(const r of items.values())if(r.bind===scope&&r.source==='飞书私聊'){
      for(const [target,receipt] of r.sends)if(receipt.state==='accepted'&&allowed(target)&&Number.isFinite(receipt.acceptedAt))
        out.set(target,Math.max(out.get(target)??-Infinity,receipt.acceptedAt))
    }
    return out
  }
  return {stage,deliver,panel,allowed,recentAccepted,dispose(){closed=true;for(const id of items.keys())forget(id)}}
}
