// A small deterministic owner command, not a model parser or a public operation.
import {createHash} from 'node:crypto'
const phrases=new Set([
  '把总览图发我','把总览图发给我','请把总览图发我','请把总览图发给我',
  '发我总览图','发我一张总览图','发给我一张总览图','发送统计总览图',
])
const ttl=10*60_000
const maxTickets=512
export function isOwnerOverviewPhrase(text) {
  return typeof text==='string'&&text.length<=96&&phrases.has(text.normalize('NFC').trim().replace(/[。！!]$/u,'').trimEnd())
}
export function textRequestsOwnerOverview(message) {
  if(message?.message_type!=='text'||typeof message.content!=='string'||message.content.length>512||
     [message.parent_id,message.root_id,message.thread_id,message.upper_message_id].some(Boolean)||
     (message.mentions!=null&&(!Array.isArray(message.mentions)||message.mentions.length)))return false
  try{
    const o=JSON.parse(message.content)
    return o&&Object.keys(o).length===1&&isOwnerOverviewPhrase(o.text)
  }catch{return false}
}
export function ownerOverviewTicket(message,appId,domain,now=Date.now()) {
  if(typeof message?.message_id!=='string'||!/^om_[\w-]{1,128}$/u.test(message.message_id)||
     !/^[0-9]{13}$/u.test(message.create_time??''))return null
  const made=Number(message.create_time)
  if(made>now+30_000||made+ttl<=now)return null
  return {key:createHash('sha256').update(JSON.stringify([domain,appId,message.message_id])).digest('hex'),expires:made+ttl}
}
export function activeOverviewTickets(rows,now=Date.now()) {
  return Array.isArray(rows)?rows.filter(r=>typeof r?.key==='string'&&Number.isSafeInteger(r.expires)&&r.expires>now):[]
}
export function claimOwnerOverview(s,ticket,now=Date.now()) {
  const rows=activeOverviewTickets(s.ownerOverviewTickets,now)
  if(ticket.expires<=now||rows.length>=maxTickets||rows.some(row=>row.key===ticket.key))return false
  s.ownerOverviewTickets=[...rows,ticket]
  return true
}
