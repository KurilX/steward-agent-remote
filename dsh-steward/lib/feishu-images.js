import {IMAGE_LIMIT,imageBinding,inboundImageId} from './image-relay.js'
import {createHash} from 'node:crypto'
const keyPattern=/^[A-Za-z0-9_-]{1,240}$/
const targetKey=x=>createHash('sha256').update(x).digest('hex').slice(0,10)
const response=s=>({accepted:'宿主已接收图片（不代表模型已答复）',sent:'飞书已返回消息回执',unknown:'投递状态未知，不会重复发送',sending:'正在发送，请勿重复提交',rejected:'目标拒绝图片'}[s]||'状态未知')
const same=(a,b)=>a&&b&&a.openId===b.openId&&a.chatId===b.chatId&&a.appId===b.appId&&a.boundAt===b.boundAt
export async function resource(client,messageId,imageKey){
  if(!keyPattern.test(messageId)||!keyPattern.test(imageKey)||!client?.im?.messageResource?.get)throw Error('图片资源接口不可用，或消息标识无效')
  let stream
  try{
    const v=await client.im.messageResource.get({path:{message_id:messageId,file_key:imageKey},params:{type:'image'}})
    stream=await v?.getReadableStream?.()
    if(!stream?.[Symbol.asyncIterator])throw Error()
    const chunks=[];let total=0
    for await(const data of stream){const b=Buffer.from(data);total+=b.length;if(total>IMAGE_LIMIT)throw Error();chunks.push(b)}
    return Buffer.concat(chunks,total)
  }catch{stream?.destroy?.();throw Error('无法读取飞书图片：请检查消息资源权限及 3 MiB 大小限制')}
}
export async function sendPrivateImage({client,to,data,current,valid,uuid}){
  const ok=()=>valid()&&same(to,current())
  if(!ok()||!client?.im?.image?.create||!client?.im?.message?.create)throw Error('私聊绑定或图片接口不可用')
  const v=await client.im.image.create({data:{image_type:'message',image:data}})
  const key=v?.data?.image_key??v?.image_key
  if((v?.code!==undefined&&v.code!==0)||typeof key!=='string'||!keyPattern.test(key)||!ok())throw Error('飞书未确认图片上传或私聊绑定已改变')
  const out=await client.im.message.create({params:{receive_id_type:'open_id'},data:{receive_id:to.openId,...(uuid?{uuid}:{}),msg_type:'image',content:JSON.stringify({image_key:key})}})
  if((out?.code!==undefined&&out.code!==0)||!out?.data?.message_id)throw Error('飞书未返回消息回执')
}
export function privateImageHandler({images,settings,client,reply,snapshot,watchRequest,live}){
  const ack=new Map()
  async function targets(){
    const s=await snapshot()
    const rows=(s.rows||[]).flatMap(r=>[r,...(r.children||[])])
    return [...new Map(rows.filter(r=>r?.sessionId&&images.allowed(r.sessionId)&&r.sessionId!==s.stewardId).map(r=>[r.sessionId,{id:r.sessionId,key:targetKey(r.sessionId),name:String(r.display||r.alias||r.title||r.sessionId).slice(0,40)}])).values()]
  }
  return async function intercept(data,gen,text){
    const msg=data?.message||{}, type=msg.message_type
    let postImages=[]
    if(type==='post'){
      let p;try{p=typeof msg.content==='string'?JSON.parse(msg.content):msg.content}catch{}
      const v=p?.content?p:(p?.zh_cn??p?.en_us??Object.values(p||{})[0]);
      if(Array.isArray(v?.content))for(const row of v.content)if(Array.isArray(row))for(const part of row)if(part?.tag==='img')postImages.push(part.image_key)
    }
    if(type!=='image'&&!postImages.length&&!/^\/?转图(?:\s|$)/.test(text||''))return false
    const c=imageBinding(settings()), oid=data?.sender?.sender_id?.open_id
    if(!c||oid!==c.openId||msg.chat_type!=='p2p'||msg.chat_id!==c.chatId||data?.sender?.sender_type!=='user'||!keyPattern.test(msg.message_id||''))return true
    if(!images)return true
    const fresh=()=>live(gen)&&same(c,imageBinding(settings()))
    const say=async s=>{if(fresh())await reply(c.openId,s,fresh)}
    const stamp=JSON.stringify([c.appId,c.boundAt,c.openId,c.chatId,msg.message_id])
    for(const [k,t] of ack)if(t<Date.now())ack.delete(k)
    if(ack.has(stamp)||ack.size>=2048)return true
    ack.set(stamp,Date.now()+1800000)
    try{
      if(type==='image'||postImages.length){
        if(postImages.length>1){await say('一条消息目前支持一张图。请逐张发送，多图未投递。');return true}
        if(type==='post'&&text.length>2000){await say('图片说明最多 2000 字，请缩短后重发。');return true}
        let body;try{body=postImages.length?{image_key:postImages[0]}:(typeof msg.content==='string'?JSON.parse(msg.content):msg.content)}catch{}
        if(typeof body?.image_key!=='string'||!keyPattern.test(body.image_key))throw Error('消息不含有效的飞书图片')
        const rec=await images.stage({source:'飞书私聊',to:c,eventId:msg.message_id,read:async()=>{const api=await client();if(!fresh())throw Error('绑定或连接已改变');return resource(api,msg.message_id,body.image_key)}})
        if(!fresh())return true
        const sid=settings().stewardId
        let state;try{state=response((await images.deliver({id:rec.id,target:sid,to:c,caption:type==='post'?text:'',onRequest:id=>watchRequest(sid,id,c,type==='post'?text:'',msg.message_id)})).state)}catch(e){state=e.message}
        if(!fresh())return true
        const list=await targets().catch(()=>[])
        await say('总管家：'+state+'。图片编号 '+rec.id+'（暂存 30 分钟）。\n可引用原图发送「转图 子会话名称 | 可选说明」，或使用：转图 '+rec.id+' 目标码 | 可选说明'+(list.length?'\n'+list.slice(0,12).map(t=>t.key+'  '+t.name).join('\n'):'\n也可在面板的「图片」里选目标。'))
      }else{
        const value=text.trim().replace(/^\/?转图(?:\s+|$)/,'')
        const bar=value.indexOf('|'), head=(bar<0?value:value.slice(0,bar)).trim(), caption=bar<0?'':value.slice(bar+1).trim()
        const explicit=/^([a-f0-9]{24})\s+(.+)$/.exec(head)
        const id=explicit?.[1]||(keyPattern.test(msg.parent_id||'')?inboundImageId(settings().stewardId,c,msg.parent_id):'')
        const who=(explicit?.[2]||head).trim()
        if(!id||!who){await say('请引用原图并发送「转图 子会话名称 | 说明」，或使用「转图 图片编号 目标码 | 说明」。');return true}
        const list=await targets()
        const matches=list.filter(t=>t.key===who||t.id===who||t.name===who)
        if(matches.length!==1){await say('目标不存在或不唯一，请到本机面板选择。');return true}
        const target=matches[0];if(!fresh())return true
        const v=await images.deliver({id,target:target.id,caption,to:c})
        await say(target.name+'：'+response(v.state))
      }
    }catch(e){await say(e?.message||'图片操作未成功')}
    return true
  }
}
