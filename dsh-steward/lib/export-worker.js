// This worker only receives local export data. It has no model/host services.
import { parentPort, workerData } from 'node:worker_threads'
import { scrub } from './scrub.js'
const MASK='[REDACTED]'
// Never transmit free-form text, dynamic keys or identifiers: expose only a closed
// vocabulary of field roles and lexical features. Model returns field positions only.
const roles=new Set('text message title tag target action error callId model sessionId owner question detail answer reason name'.split(' '))
const lexicon='login password user account server host intranet email secret key token access code auth private address contact customer project failed success timeout retry request response error connect build test 登录 密码 账号 内网 主机 邮箱 密钥 项目 客户'.split(' ')
function fields(obj, limit=Infinity){
 const rows=[]
 function walk(v,p,k){
   if(rows.length>=limit)return
   if(typeof v==='string'){rows.push({p,role:roles.has(k)?k:'other',v});return}
   if(v&&typeof v==='object')for(const [n,x] of Object.entries(v)){if(rows.length>=limit)break;walk(x,[...p,n],n)}
 }
 walk(obj,[],'');return rows
}

function encode(data) {
  const json=JSON.stringify(data,null,2)
  if(Buffer.byteLength(json)>32*1024*1024) throw Error('size')
  return {json}
}
function processLocal({action, raw, json, term, ids}) {
  if(action==='prepare') return encode(scrub(raw))
  const data=JSON.parse(json), rows=fields(data,action==='review'?201:Infinity)
  if(action==='review'){
    const cap=200
    return {partial:rows.length>cap, fields:rows.slice(0,cap).map(({role,v,p},id)=>{
      const lower=v.toLowerCase()
      return {path:p,masked:v===MASK,descriptor:{id,role,size:v.length<24?'short':'long',
        features:lexicon.filter(w=>lower.includes(w)),shape:/\d/.test(v)?'contains digits':'text'}}
    })}
  }
  const assign=(p,v)=>{let obj=data;for(const k of p.slice(0,-1))obj=obj[k];obj[p.at(-1)]=v}
  if(action==='literal'){
    if(typeof term!=='string'||!term.trim()||term.length>1024) throw Error()
    for(const {p,v} of rows)if(v.includes(term))assign(p,v.split(term).join(MASK))
  }else if(action==='mask'){
    if(!Array.isArray(ids)||!ids.length||ids.some(i=>!Number.isInteger(i)||!rows[i]))throw Error()
    for(const i of new Set(ids))assign(rows[i].p,MASK)
  }else throw Error()
  return encode(data)
}
try{parentPort.postMessage({ok:true,value:processLocal(workerData)})}
catch(e){parentPort.postMessage({ok:false,code:e.message==='size'?'size':'invalid'})}
