// Owner commands are handled by the control plane, never queued behind an agent turn.
import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
export const createHelp = '要新建管家助手，请发送 /helper <工作区绝对路径>，然后在「管家决策」或飞书私聊确认；建好后重新发送任务。'
export function control(text) {
  const t=text.trim()
  if (/^(?:\/tasks|查看派发记录|派发记录)$/i.test(t)) return {kind:'history'}
  const m=t.match(/^(?:\/helper(?=\s|$)|(?:请|帮我)?(?:新建|创建)(?:一个)?(?:管家|助理)?助手(?:会话)?)(?:[\s：:]+([\s\S]+))?$/i)
  return m?{kind:'create',cwd:(m[1]||'').trim().replace(/^"([^"]+)"$/,'$1')}:null
}
// Default to work, including imperative questions. Only exact small-talk phrases are local.
export function light(text) {
  const t=text.trim().replace(/[。.!！?？~～\s]+$/u,'')
  if (/^(?:你好(?:呀|啊|吗)?|您好|在吗|哈[喽啰]|早安|早上好|晚安|hello|hi|hey)$/iu.test(t)) return '在。可以直接发任务，也可以问我派发进度。'
  if (/^(?:好(?:的)?|收到|谢谢(?:你)?|好的谢谢|明白了|辛苦了|ok(?:ay)?|thanks|thank you)$/iu.test(t)) return '收到。'
  if (/^(?:你是谁|你能做什么|怎么用|帮助|help)$/iu.test(t)) return '我负责协调。任务交给空闲助手；发 /tasks 看派发记录。'+createHelp
  return null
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
