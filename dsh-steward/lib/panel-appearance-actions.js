import { createHash } from 'node:crypto'

// This native tool never loads a file or resolves/downloads an avatar. Files and arbitrary URLs
// remain a separate owner-panel operation. Only a retained bot cache from an allowed origin can
// be selected; reconfiguring the Feishu app already invalidates its avatar cache in feishu.js.
const NAME = 'steward_avatar'
const CACHE_HOSTS = ['feishu.cn','feishucdn.com','larksuite.com','larksuitecdn.com','larkoffice.com','larkofficecdn.com','larkcdn.com']
const fail = message => ({done:false,changed:false,message})
const ok = (message,changed=false) => ({done:true,changed,message})
const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const plain = value => typeof value === 'string' && value === value.trim() && [...value].length >= 1 && [...value].length <= 8 &&
  /^[\p{L}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F ]+$/u.test(value)
function hasBot(s) {
  const cfg=s.feishu
  if(!cfg || !/^cli_[a-f\d]{16}$/i.test(cfg.appId??'') || typeof cfg.avatarUrl!=='string' || cfg.avatarUrl.length>2048)return false
  try {const u = new URL(cfg.avatarUrl)
    return u.protocol==='https:' && !u.username && !u.password && !u.port &&
      CACHE_HOSTS.some(host=>u.hostname===host || u.hostname.endsWith('.'+host))
  } catch {return false}
}
const customName = value => !value?'默认头像':plain(value)?'文字「'+value+'」':'原面板配置的自定义头像'
const follows = s => s.followBotAvatar ?? !s.stewardAvatar
function appearance(s) {
  return follows(s) ? (hasBot(s)?'已配置机器人的缓存头像':'跟随机器人（暂无可用缓存）') : customName(s.stewardAvatar)
}
function checkArgs(a) {
  if(!a || typeof a!=='object' || Array.isArray(a) || Object.keys(a).some(k=>!['action','source','text'].includes(k)))return '仅接受 action、source 和 text，不接受文件、网址或权限令牌。'
  if(a.action==='inspect')return Object.hasOwn(a,'source')||Object.hasOwn(a,'text')?'inspect 不接受目标。':''
  if(!['preview','apply'].includes(a.action))return '请选择 inspect、preview 或 apply。'
  if(!['text','clear','bot','manual'].includes(a.source))return '请选择 text、clear、bot 或 manual。'
  if(a.source==='text')return plain(a.text)?'':'文字头像限 1–8 个可见文字、数字或单个 emoji；不支持链接、路径、控制符或文件。'
  return Object.hasOwn(a,'text')?'此头像来源不接受附加文字、网址或数据。':''
}
function makePlan(s,a) {
  if(a.source==='bot'&&!hasBot(s))return {error:'没有当前应用的可用飞书头像缓存。请在所有者面板同步；未发起联网或写入。'}
  if(a.source==='manual'&&s.stewardAvatar&&!plain(s.stewardAvatar))return {error:'原自定义头像是图片或其他媒体。请在所有者面板手动切换，未读取或发送该媒体。'}
  const follow=a.source==='bot'
  const value=a.source==='text'?a.text:a.source==='clear'?null:s.stewardAvatar??null
  const targeted={...s,stewardAvatar:value,followBotAvatar:follow}
  const key=digest(s.stewardAvatar??null,s.followBotAvatar??null,...(follow?[s.feishu?.appId,s.feishu?.domain,s.feishu?.avatarUrl]:[]))
  return {follow,value,key,before:appearance(s),after:appearance(targeted),
    // The default (missing) follow preference means automatic. A deliberate "clear/manual"
    // must store false even if the current visible fallback happens to look identical.
    wasFollowing:follows(s), hadCustom:!!s.stewardAvatar,
    same:(s.stewardAvatar??null)===value && (follow?follows(s)===true:s.followBotAvatar===false)}
}
export function createPanelAppearanceActions({getCtx,ledger,getStewardId}){
  const execute=async(a,exec)=>{
    const ctx=getCtx(), owner=getStewardId()
    const authorized=()=>{try{const scope=ctx.get('remoteAccess')
      return !!owner && getStewardId()===owner && ledger.snapshot().settings.stewardId===owner && (!scope||scope.allows({kind:'session',id:owner})===true) &&
        !exec?.parent && !exec?.signal?.aborted && exec?.agent?.id===owner && ctx.get('agents')?.get(owner)===exec.agent
    }catch{return false}}
    if(!authorized())return fail('仅当前绑定的总管家会话可操作自己的头像。')
    const error=checkArgs(a);if(error)return fail(error)
    const s=ledger.snapshot().settings
    if(a.action==='inspect')return ok('当前头像：'+appearance(s)+'。')
    const plan=makePlan(s,a);if(plan.error)return fail(plan.error)
    if(a.action==='preview')return ok('只读预览：'+plan.before+' → '+plan.after+'。未写入。')
    if(typeof exec.callId!=='string'||!exec.callId||exec.callId.length>256)return fail('缺少有效的宿主调用标识，未写入。')
    const id=digest(owner,exec.callId), intent=digest(a.source,a.text??'')
    const replay=snap=>snap.audit?.find(e=>e.action==='steward.avatar'&&e.stewardId===owner&&e.request===id)
    const prior=replay(ledger.snapshot())
    if(prior)return prior.intent===intent?ok('这个已确认的请求已处理，不会再次写入。当前：'+appearance(s)+'。'):fail('同一宿主请求不能重用于不同头像。')
    if(plan.same)return ok('已是请求的头像：'+plan.after+'。没有重复写入。')
    let decision
    try{
      decision=await ctx.get('approval')?.request({agent:exec.agent,toolName:NAME,callId:exec.callId,signal:exec.signal,
        reason:'仅更改本机总管家头像：'+plan.before+' → '+plan.after+'。不会改其他会话、连接飞书或发送消息。'})
    }catch{return fail('未取得本次宿主所有者确认，未写入。')}
    if(decision!=='allowed-once')return fail('未取得本次宿主所有者单次确认，未写入。')
    let changed=false
    try{
      const refusal=await ledger.mutate(state=>{
        if(!authorized())return '总管家身份或会话已变化，未写入。'
        const committed=replay(state)
        if(committed)return committed.intent===intent?'':'该调用已用于另一操作。'
        const next=makePlan(state.settings,a)
        if(next.error||next.key!==plan.key)return '等待确认时头像或机器人配置已变化，请重新预览并确认。'
        state.settings.followBotAvatar=next.follow;state.settings.stewardAvatar=next.value
        state.audit.push({at:new Date().toISOString(),stewardId:owner,action:'steward.avatar',target:owner,request:id,intent,
          before:{follow:plan.wasFollowing,custom:plan.hadCustom},after:{follow:next.follow,source:a.source},confirmation:'host-allowed-once'})
        if(state.audit.length>500)state.audit.splice(0,state.audit.length-500)
        changed=true;return ''
      })
      if(refusal)return fail(refusal)
      const state=ledger.snapshot()
      if(!authorized()||!replay(state)||state.settings.followBotAvatar!==plan.follow||(state.settings.stewardAvatar??null)!==plan.value)
        return fail('写入后的头像状态未能核实；未自动重试。')
      return ok('已核实总管家头像：'+appearance(state.settings)+'。',changed)
    }catch{return fail('无法确认头像写入结果；请重新查看当前头像，不会自动重试。')}
  }
  return [{name:NAME,description:'读当前头像、预览或经本机所有者单次审批设置文字头像、清除，或切换到已配置的飞书机器人缓存。不会读取文件、下载图片或外发。普通模型不能代批。',
    parameters:{action:{type:'string',required:true,enum:['inspect','preview','apply']},source:{type:'string',enum:['text','clear','bot','manual']},
      text:{type:'string',description:'仅 text 来源：1–8 个可见字符，不填网址或路径。'}},
    output:{schema:{type:'object',required:['done','changed','message'],properties:{done:{type:'boolean'},changed:{type:'boolean'},message:{type:'string'}}},render:(_,v)=>[{type:'text',text:v.message}]},
    timeoutMs:180000,isConcurrencySafe:()=>false,execute,presentCall:a=>({card:'generic',title:a.action==='apply'?'申请更新总管家头像':'查看总管家头像',kind:a.action==='apply'?'edit':'read'})}]
}
