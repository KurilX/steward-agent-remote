import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import path from 'node:path'
import {NO_ABORT_SIGNAL} from './observe.js'
export const DEFAULT_DECISION_WAIT_MINUTES=60
export function validDecisionWait(v){return Number.isInteger(v)&&v>=1&&v<=10080}
export function decisionWaitMinutes(s){return validDecisionWait(s?.decisionWaitMinutes)?s.decisionWaitMinutes:DEFAULT_DECISION_WAIT_MINUTES}
// Unknown, delegated and approval requests remain with the human. Only bounded local presentation preferences are eligible.
const question=/^(?:请)?(?:选择|确定|采用|使用)?(?:界面|页面|面板|文档|报告)?(?:布局|配色|主题|颜色|字体|字号|间距|排版|样式|命名风格|命名规范|文档格式|报告格式|排序方式)(?:方案|风格|方式)?[？?。]?$/u
const option=/^(?:紧凑|宽松|默认|舒适|简洁|详细|深色|浅色|跟随系统|单栏|双栏|三栏|左右分栏|上下分栏|表格|列表|卡片|Markdown|纯文本|中文|英文|升序|降序|驼峰|下划线|短横线|黑色|白色|蓝色|绿色|红色|灰色|紫色|大|中|小)$/iu
const risk=/付款|付费|购买|充值|支付|删除|清空|覆盖|重置|回滚|授权|权限|密钥|密码|敏感|隐私|发布|上线|部署|推送|发信|发送|外部|联网|生产|远程|执行命令|安装|卸载|重启|审批|确认|批准|接受风险|approve|authoriz|permit|payment|delete|reset|deploy|publish|send|secret|credential|permission|install|restart|production|external/i
export function locallyReversible(item){return !item?.delegated&&item?.kind==='question'&&item.questions?.length>0&&!risk.test(item.context||'')&&item.questions.every(q=>(!q.intent||['preference','clarification'].includes(q.intent.kind))&&question.test(String(q.question||'').trim())&&!risk.test([q.header,q.detail,...(q.options||[]).map(o=>o.description)].join(' '))&&q.options?.length>=2&&q.options.every(o=>option.test(String(o.label||'').trim())))}
const run=promisify(execFile)
async function git(cwd,args){const {stdout}=await run('git',['--no-optional-locks','-C',cwd,...args],{windowsHide:true,timeout:5000,maxBuffer:1024*1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});return stdout.trim()}
export async function captureDecisionCheckpoint(ctx,item){
 const listed=await ctx.get('sessionController').list({},NO_ABORT_SIGNAL)
 const cwd=listed?.items?.find(r=>r.sessionId===item.sessionId)?.cwd
 if(typeof cwd!=='string'||!path.isAbsolute(cwd))throw Error('无法确定会话工作目录')
 const repository=await git(cwd,['rev-parse','--show-toplevel'])
 if(await git(repository,['status','--porcelain=v1','--untracked-files=all']))throw Error('工作区存在未提交修改，不能建立无损回滚点')
 const commit=await git(repository,['rev-parse','--verify','HEAD^{commit}'])
 if(!/^[0-9a-f]{40,64}$/i.test(commit))throw Error('无法确定有效 Git 提交')
 return {repository,commit,kind:'clean-git-head',capturedAt:Date.now()}
}
