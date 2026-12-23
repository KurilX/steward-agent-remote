// Owner commands are handled by the control plane, never queued behind an agent turn.
import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
export const createHelp = '要新建管家助手，请发送 /helper <工作区绝对路径>，然后在「管家决策」或飞书私聊确认；建好后重新发送任务。'
export function control(text) {
  const t=text.trim()
  if (/^(?:\/tasks|查看派发记录|派发记录)$/i.test(t)) return {kind:'history'}
  const m=t.match(/^\/helper(?:\s+([\s\S]+))?$/i)
  return m?{kind:'create',cwd:(m[1]||'').trim().replace(/^"([^"]+)"$/,'$1')}:null
}
export function proposeHelper({ledger,requests,owner,cwd,title,assistant=true,requestId}) {
  if(!requests||!owner||ledger.snapshot().settings.stewardId!==owner)throw Error('请先设置总管家')
  if(!title||title.length>100||!path.isAbsolute(cwd)||cwd.startsWith('//')||path.normalize(cwd).startsWith('\\\\')||!fs.statSync(cwd,{throwIfNoEntry:false})?.isDirectory())throw Error('请提供已有的本机工作区绝对路径。')
  const at=Date.now()
  for(const [id,r] of requests)if(r.expires<at)requests.delete(id)
  const token=requestId?createHash('sha256').update(owner+'\0'+requestId).digest('hex'):null
  if(token && (ledger.snapshot().helperRequests||[]).includes(token))return {message:'这条创建指令已经处理过；请查看确认卡或常用助手名单。'}
  if(token && [...requests.values()].some(r=>r.token===token))return {message:'已有同一条待确认申请，未重复提交。'}
  if(requests.size>=64)throw Error('待确认的创建申请已满，请先处理')
  const request={id:randomUUID(),owner,cwd,title,assistant,token,expires:at+600000}
  requests.set(request.id,request)
  return {request,message:'待用户在「管家决策」或飞书私聊确认新建 '+title+'，10 分钟有效。未创建、未重放原任务。'}
}
