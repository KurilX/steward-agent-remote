import {randomUUID} from 'node:crypto'
const schema={type:'object',properties:{message:{type:'string'}},required:['message']}
const output={schema,render:(_,v)=>[{type:'text',text:v.message}]}
function owned(ctx,id,exec){
  try{return !!id&&exec?.agent?.id===id&&!exec.parent&&!exec.signal?.aborted&&ctx.get('agents')?.get(id)===exec.agent&&visible(ctx,id)}
  catch{return false}
}
function visible(ctx,id){const a=ctx.get('remoteAccess');return !a?.allows||a.allows({kind:'session',id})===true}

export function createPanelReveal(now=Date.now){
  let reveal
  return {
    request(owner){reveal={owner,until:now()+120000}},
    pending(owner){return !!owner&&reveal?.owner===owner&&now()<reveal.until},
    clear(owner){if(reveal?.owner===owner)reveal=undefined}
  }
}

export function createPanelReadReveal({getCtx,getStewardId,ledger,revisions,qrReveal}) {
  const epoch=randomUUID().replaceAll('-','').slice(0,16)
  return [
    {name:'steward_follow_read',description:'按需读取一个常用会话的简短修订状态；不是订阅。仅返回版本、是否有变化，不读正文。',
      parameters:{session:{type:'string',required:true,description:'准确的常用会话 ID 或唯一完整别名'},since:{type:'string',description:'上一轮针对同一会话返回的游标'}},output,
      isConcurrencySafe:()=>true,
      async execute({session,since},exec){
        const ctx=getCtx(),owner=getStewardId()
        if(!owned(ctx,owner,exec))return {message:'仅已绑定的总管家可查看自身范围的状态。'}
        const s=String(session??'').trim()
        if(!s||s.length>200||since!==undefined&&(typeof since!=='string'||!/^[a-f0-9]{16}:[1-9][0-9]{0,15}$/.test(since)))return {message:'请输入准确 ID / 唯一完整别名和可选的有效修订值。'}
        const entries=Object.entries(ledger.snapshot().watch??{}).filter(([id,row])=>id===row?.sessionId&&visible(ctx,id))
        const direct=entries.find(([id])=>id===s), aliases=entries.filter(([,row])=>row.alias===s)
        const hits=direct?[direct]:aliases
        if(hits.length!==1)return {message:hits.length?'常用会话别名重名，请指定准确 ID。':'未找到可见的常用会话。'}
        const [id]=hits[0],v=revisions?.get(id)
        if(!Number.isSafeInteger(v)||v<1)return {message:'还没有本次运行的修订记录；未建立订阅。'}
        const cursor=epoch+':'+v
        return {message:JSON.stringify({cursor,changed:since===undefined?null:cursor!==since})}
      }},
    {name:'steward_share_qr_reveal',description:'只在本机所有者的分享区提示手动展示二维码。不会读取、生成、发送二维码或分享链接。',
      parameters:{},output,isConcurrencySafe:()=>true,
      async execute(args,exec){
        const ctx=getCtx(),owner=getStewardId()
        if(!owned(ctx,owner,exec)||Object.keys(args??{}).length||!qrReveal)return {message:'只能由已绑定总管家请求本机所有者手动展示。'}
        qrReveal.request(owner)
        return {message:'已在本机面板「更多 → 分享」发出提示。请所有者自己选择有效的分享并点「显示二维码」；这条消息不含凭证。'}
      }}
  ]
}
