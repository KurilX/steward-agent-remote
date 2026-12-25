// Opt-in: real installed DSH + Chrome, official approval UI with synthetic sample data. Offline model and cached bot image only.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
const [app,chrome,checkout]=process.argv.slice(2)
if(!app||!chrome||!checkout)throw Error('Usage: node tests/official-panel-avatar.mjs <DeepSeek Harness.exe> <chrome.exe> <integrated checkout>')
const dsh=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai')
const cli=path.join(dsh,'dsh-desktop-host','lib','cli.js')
const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-avatar-qa-')),profile=path.join(home,'profiles','web'),local=path.join(profile,'node_modules','@local'),fixture=path.join(local,'qa')
const out=(file,x)=>fs.writeFile(file,JSON.stringify(x))
const pause=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,what,ms=25000){for(let t=Date.now();Date.now()-t<ms;){const v=await fn();if(v)return v;await pause(120)}throw Error('Timed out: '+what)}
async function stop(p){if(!p||p.exitCode!==null||p.signalCode!==null)return;const end=new Promise(r=>p.once('exit',r));p.kill();await Promise.race([end,pause(1200)])}
function start(exe,args,env){const child=spawn(exe,args,{cwd:home,stdio:['ignore','pipe','pipe'],windowsHide:true,env});let output='';for(const pipe of [child.stdout,child.stderr])pipe.on('data',buf=>output=(output+buf).slice(-60000));return {child,output:()=>output}}
async function native(ctx,{LlmAdapter,createLedger,fs,path}){
 const home=process.env.DSH_HOME,seed=process.env.AVATAR_SEED==='1',ctl=ctx.sessionController,ledger=createLedger(),pick={provider:'avatarqa',model:'offline'}
 const calls=new Map()
 class Model extends LlmAdapter{
  async listModels(){return [{id:'offline',name:'Offline avatar test'}]}
  async *stream(req){
   const source=JSON.stringify(req.messages)
   const plan=[['AVATAR-1-DENY','avatar.set',{action:'apply',source:'text',text:'不应出现'}],['AVATAR-2-TEXT','avatar.set',{action:'apply',source:'text',text:'月桂'}],['AVATAR-3-BOT','avatar.follow',{action:'apply',source:'bot'}],['AVATAR-4-MANUAL','avatar.follow',{action:'apply',source:'manual'}],['AVATAR-5-LONG','avatar.set',{action:'apply',source:'text',text:'山川日月风花雪夜'}]].filter(([marker])=>source.includes(marker)).at(-1)
   if(!seed&&plan){
    const [marker,operation,args]=plan
    const step=calls.get(marker)??0;calls.set(marker,step+1)
    if(step<2){
     const name=step===0?'steward_panel_index':'steward_avatar',id=marker+'-'+step
     const input=step===0?{group:'settings',operation}:args
     const block={type:'tool-call',id,name,arguments:JSON.stringify(input)}
     console.log('AVATAR_QA_STEP '+JSON.stringify({marker,step,name}))
     yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:block.arguments}
     yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:'tool-calls'}};return
    }
   }
   const text='QA fixture: outside services did not receive any messages.'
   yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 ctx.llm.registerAdapter(['avatarqa'],new Model())
 const file=path.join(home,'ids.json')
 if(seed){
  const {sessionId}=await ctl.create({cwd:home});const {agent}=await ctl.resolveAgent(sessionId);agent.model.select(pick)
  const done=new Promise(r=>{const d=ctx.on('session/event',(s,e)=>{if(s.id===sessionId&&e.type==='turn/end'){d();r()}})})
  await ctl.prompt({sessionId,requestId:'seed-avatar-owner',mode:'queue',content:[{type:'text',text:'fixture seed'}]},new AbortController().signal);await done;await ctl.rename({sessionId,title:'Avatar QA Owner'})
  await ledger.mutate(s=>{s.settings.stewardId=sessionId;s.watch[sessionId]={sessionId,alias:'总管家',pinned:true,order:0};s.settings.followBotAvatar=false;s.settings.stewardAvatar='梅';
    s.settings.feishu={...s.settings.feishu,enabled:false,appId:'cli_1234567890abcdef',avatarUrl:'https://open.feishu.cn/qa-avatar-cache.png'}})
  await fs.writeFile(file,JSON.stringify([sessionId]));console.log('AVATAR_QA_SEEDED')
 }else{
  const [id]=JSON.parse(await fs.readFile(file,'utf8'));const {agent}=await ctl.resolveAgent(id);agent.model.select(pick);await ctl.rename({sessionId:id,title:'Avatar QA Owner'})
  ctx.on('session/event',(s,e)=>{if(s.id===id&&e.type==='tool/result')console.log('AVATAR_QA_TOOL '+JSON.stringify(e.data).slice(0,1800));if(s.id===id&&e.type.startsWith('approval/'))console.log('AVATAR_QA_APPROVAL '+e.type+' '+JSON.stringify(e.data).slice(0,700))})
  console.log('AVATAR_QA_READY')
 }
}
await fs.mkdir(fixture,{recursive:true});await fs.symlink(path.resolve(checkout),path.join(local,'dsh-steward'),'junction')
await out(path.join(fixture,'package.json'),{name:'@local/qa',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.yml'}}})
await fs.writeFile(path.join(fixture,'fixture.yml'),"- insert:\n    - id: avatar-qa\n      name: '@local/qa'\n")
await fs.writeFile(path.join(fixture,'index.js'),[
 "import {LlmAdapter} from "+JSON.stringify(pathToFileURL(path.join(dsh,'dsh-llm','lib','index.js')).href),
 "import {createLedger} from '../dsh-steward/dsh-steward/lib/ledger.js'",
 "import fs from 'node:fs/promises';import path from 'node:path'",
 "export const name='avatar-qa',inject=['sessionController','llm','agents']",
 'const native='+String(native),
 "export function apply(ctx){ctx.effect(()=>{const t=setTimeout(()=>native(ctx,{LlmAdapter,createLedger,fs,path}).catch(e=>console.log('AVATAR_QA_ERROR '+String(e.message))),750);return ()=>clearTimeout(t)})}"
].join('\n'))
const begin=async seed=>{
 await out(path.join(profile,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',...seed?[]:['@local/dsh-steward'],'@local/qa']}}})
 return start(app,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{...process.env,ELECTRON_RUN_AS_NODE:'1',DSH_HOME:home,AVATAR_SEED:seed?'1':'0',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'})
}
let host,browser,ws
try{
 host=await begin(true);await until(()=>host.output().includes('AVATAR_QA_SEEDED'),'seed');await stop(host.child)
 const [owner]=JSON.parse(await fs.readFile(path.join(home,'ids.json'),'utf8'))
 host=await begin(false);await until(()=>host.output().includes('AVATAR_QA_READY'),'fixture readiness')
 const url=await until(()=>[...host.output().matchAll(/http:\/\/127\.0\.0\.1:\d+[^\s\x1b]*/g)].map(m=>m[0]).find(u=>u.includes('?')),'official guest-free local owner URL')
 const prof=path.join(home,'chromium')
 browser=start(chrome,['--headless','--disable-gpu','--disable-sync','--disable-background-networking','--no-first-run','--disable-extensions','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--lang=zh-CN','--window-size=1420,960','--remote-debugging-port=0','--user-data-dir='+prof,'about:blank'],process.env)
 const port=await until(()=>fs.readFile(path.join(prof,'DevToolsActivePort'),'utf8').then(x=>x.split(/\r?\n/)[0],()=>null),'isolated chromium')
 const tab=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page')
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})})
 const waiting=new Map();let id=0
 ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(waiting.has(m.id)){const cb=waiting.get(m.id);waiting.delete(m.id);m.error?cb[1](Error(m.error.message)):cb[0](m.result)}})
 const cdp=(method,params={})=>new Promise((r,j)=>{const k=++id;waiting.set(k,[r,j]);ws.send(JSON.stringify({id:k,method,params}))})
 const ev=async expression=>{const x=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(x.exceptionDetails)throw Error('Browser failed: '+x.exceptionDetails.text);return x.result.value}
 const snap=async name=>{const b=await cdp('Page.captureScreenshot');await fs.writeFile(path.join(home,name+'.png'),Buffer.from(b.data,'base64'))}
 await cdp('Page.navigate',{url})
 const find=String(function(){return [...document.querySelectorAll('button')].find(b=>/总管家|steward/i.test([b.getAttribute('aria-label'),b.title,b.textContent].join(' ')))})
 const init=async()=>until(()=>ev(`(()=>{const dialog=document.querySelector('[role=dialog]');if(dialog){[...dialog.querySelectorAll('button')].find(b=>/继续|Continue|Skip|跳过/.test(b.textContent)&&!b.disabled)?.click()}return Boolean((${find})())})()`),'DSH UI')
 await init()
 const chooseOwner=()=>until(()=>ev(`(()=>{const all=[...document.querySelectorAll('button,[role=button],a')]; const welcome=all.find(b=>b.innerText.trim()==='继续'||b.innerText.trim()==='Continue');if(welcome){welcome.click();return false}const node=[...document.querySelectorAll('body *')].find(b=>b.children.length===0&&b.textContent.trim()==='Avatar QA Owner')||all.find(b=>b.title==='Avatar QA Owner');if(node){node.click();return true} const folder=[...document.querySelectorAll('[aria-expanded=false]')].find(b=>b.textContent.includes('未分组')||b.getAttribute('aria-label')?.includes('未分组'));if(folder)folder.click();const text=[...document.querySelectorAll('span')].find(b=>b.textContent.trim()==='未分组');if(!folder&&!document.body.innerText.includes('Avatar QA Owner'))text?.click();return false})()`),'native owner session sidebar',15000).catch(async()=>{console.log('Sidebar:',await ev(`[...document.querySelectorAll('button,[role=button]')].map(b=>[b.innerText?.trim().slice(0,50),b.title,b.getAttribute('aria-label')]).slice(0,45)`));throw Error('Cannot select native owner')})

 await chooseOwner()

 // Separate isolated browser network path: fail all non-loopback requests, and fulfill
 // the one synthetic bot avatar image inside Chrome (no external Feishu HTTPS request).
 const cached='https://open.feishu.cn/qa-avatar-cache.png'
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" fill="#274ad2"/><rect x="19" y="26" width="58" height="44" rx="11" fill="#f4e998"/><circle cx="38" cy="48" r="5" fill="#274ad2"/><circle cx="58" cy="48" r="5" fill="#274ad2"/><path d="M42 59h12" stroke="#274ad2" stroke-width="4" stroke-linecap="round"/></svg>'
 let imageHits=0,unexpected=0
 const paused=async e=>{const m=JSON.parse(e.data);if(m.method!=='Fetch.requestPaused')return
  const {request,requestId}=m.params
  try{
   if(request.url===cached){imageHits++;await cdp('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'image/svg+xml'}],body:Buffer.from(svg).toString('base64')})}
   else{unexpected++;await cdp('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'})}
  }catch(err){console.error('Interception:',err.message)}
 }
 ws.addEventListener('message',paused)
 await cdp('Fetch.enable',{patterns:[{urlPattern:'https://*'}]})
 // The Chrome process also has an all-host DNS deny rule except loopback.
 const op=async(name,body)=>ev("fetch('/api/steward',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify("+JSON.stringify({op:name,body})+")}).then(r=>r.json())")
 const snapshot=async()=>{const r=await op('snapshot',{});assert.ok(r.ok);return r.value}
 const save=(marker,approve,phase)=>until(async()=>{
  const pane=await ev("document.body.innerText.slice(-2500)")
  if(!/仅更改本机总管家头像|steward_avatar/.test(pane))return false
  const isApproval=approve?
    /^(Allow once|Allow this time|Allow|允许一次|本次允许|允许|仅此一次|同意一次)$/i:
    /^(Deny|Reject|拒绝|不允许|取消)$/i
  const findButton="([...document.querySelectorAll('button')].find(b=>"+isApproval+".test(b.innerText.trim())&&b.checkVisibility()&&!b.disabled))"
  if(!await ev("Boolean("+findButton+")"))return false
  await snap(phase+'-approval')
  await ev(findButton+'.click()');return true
 },'authentic owner approval: '+marker,12000)
 const hostLogs=()=>host.output().split(/\r?\n/).filter(l=>l.includes('AVATAR_QA_TOOL')||l.includes('AVATAR_QA_APPROVAL')||l.includes('AVATAR_QA_ERROR')).slice(-8).join('\n')
 const action=async(marker,human,approve,phase)=>{
  const asked=await op('owner.ask',{sessionId:owner,text:marker+'：'+human})
  assert.ok(asked.ok,JSON.stringify(asked))
  try{
   assert.ok(await save(marker,approve,phase))
   const line=await until(()=>hostLogs().split('\n').find(l=>l.includes('AVATAR_QA_TOOL')&&l.includes(marker+'-1')),'avatar tool result '+marker,18000)
   return line
  }catch(e){console.log('Avatar failure:',hostLogs(),await ev("document.body.innerText.slice(-3300)"));await snap(phase+'-failure');throw e}
 }
 const openSettings=async()=>{
  await cdp('Page.reload',{ignoreCache:true});await init()
  await ev('('+find+')().click()')
  await until(()=>ev("(()=>{const t=document.getElementById('stw-tab-list');if(!t)return false;t.click();return true})()"),'Steward list tab')
  await until(()=>ev("(()=>{const ownerRow=document.querySelector('[data-cruise-session="+JSON.stringify(owner)+"]');if(!ownerRow?.checkVisibility())return false;ownerRow.click();return true})()"),'Steward entry in real panel')
  await until(()=>ev("(()=>{const s=document.getElementById('stw-tab-settings');if(!s)return false;s.click();return true})()"),'Steward settings tab')
  try{await until(()=>ev("!!document.querySelector('#stw-tabpanel-settings [data-stw-tool=avatar] .stw-avatar')?.checkVisibility()"),'rendered avatar setting')}
  catch(e){console.log('settings:',await ev("document.body.innerText.slice(-3500)"));await snap('avatar-settings-unavailable');throw e}
 }
 const readVisual=()=>ev("(()=>{const title=[...document.querySelectorAll('.stw-section-title')].find(x=>/^(总管家头像|Steward avatar)$/.test(x.innerText.trim())&&x.checkVisibility());if(!title)return null;const avatar=title.parentElement.querySelector('.stw-avatar');avatar?.scrollIntoView({block:'center'});const pic=avatar?.querySelector('img');const rect=avatar?.getBoundingClientRect();return {text:avatar?.innerText,image:pic?.getAttribute('src'),loaded:pic?.complete===true&&pic?.naturalWidth>0,visible:!!(rect?.width&&rect?.height&&rect.bottom>0&&rect.top<innerHeight),follow:title.parentElement.innerText.includes('正在跟随飞书机器人头像')||title.parentElement.innerText.includes('Using the bot avatar')};})()")
 const hide=await action('AVATAR-1-DENY','把总管家头像改成「不应出现」。',false,'avatar-no')
 assert.match(hide,/未取得本次宿主所有者单次确认|未取得本次宿主所有者确认/)
 assert.equal((await snapshot()).settings.stewardAvatar,'梅')
 assert.match(await action('AVATAR-2-TEXT','把总管家文字头像设置为「月桂」。',true,'avatar-text'),/已核实总管家头像/)
 let s=await snapshot();assert.equal(s.settings.stewardAvatar,'月桂');assert.equal(s.settings.followBotAvatar,false)
 await openSettings()
 const textBefore=await until(async()=>{const x=await readVisual();return x?.text==='月桂'&&x.visible&&!x.image?x:null},'visible text avatar')
 await snap('avatar-text-panel')
 await cdp('Page.reload',{ignoreCache:true});await init();await chooseOwner()
 assert.match(await action('AVATAR-3-BOT','使用已缓存的飞书机器人头像。',true,'avatar-bot'),/已核实总管家头像/)
 s=await snapshot();assert.equal(s.settings.stewardAvatar,'月桂');assert.equal(s.settings.followBotAvatar,true)
 await openSettings()
 const botAfter=await until(async()=>{const x=await readVisual();return x?.image===cached&&x.loaded&&x.follow&&x.visible?x:null},'visible loaded bot avatar and status label')
 await snap('avatar-bot-panel')
 await cdp('Page.reload',{ignoreCache:true});await init();await chooseOwner()
 assert.match(await action('AVATAR-4-MANUAL','停止跟随，恢复刚才的手动头像。',true,'avatar-manual'),/已核实总管家头像/)
 s=await snapshot();assert.equal(s.settings.stewardAvatar,'月桂');assert.equal(s.settings.followBotAvatar,false)
 await openSettings()
 const restored=await until(async()=>{const x=await readVisual();return x?.text==='月桂'&&x.visible&&!x.follow?x:null},'manual avatar visibly restored')
 await snap('avatar-restored-panel')
 const fitText=()=>ev("(()=>{const card=document.querySelector('#stw-tabpanel-settings [data-stw-tool=avatar]');const avatar=card?.querySelector('.stw-avatar');const span=avatar?.querySelector('.stw-avatar-text');const rows=[...span?.children||[]];if(!rows.length)return null;const a=avatar.getBoundingClientRect();const rects=rows.map(r=>{const box=r.getBoundingClientRect();return box.width>0&&box.left>=a.left&&box.right<=a.right&&box.top>=a.top&&box.bottom<=a.bottom});return {lines:rows.map(r=>r.textContent),fits:rects.every(Boolean),width:innerWidth};})()")
 const desktop=await fitText();assert.deepEqual(desktop?.lines,['月桂']);assert.ok(desktop?.fits)
 await cdp('Emulation.setDeviceMetricsOverride',{width:900,height:840,deviceScaleFactor:1,mobile:false})
 const narrow=await until(async()=>{const f=await fitText();return f?.width===900&&f.fits?f:null},'fitted 2-character text in narrow panel')
 assert.deepEqual(narrow.lines,['月桂']);await snap('avatar-text-narrow')
 await cdp('Emulation.clearDeviceMetricsOverride',{})
 await cdp('Page.reload',{ignoreCache:true});await init();await chooseOwner()
 assert.match(await action('AVATAR-5-LONG','设置八字头像「山川日月风花雪夜」。',true,'avatar-long'),/已核实总管家头像/)
 await cdp('Emulation.setDeviceMetricsOverride',{width:900,height:840,deviceScaleFactor:1,mobile:false})
 await openSettings()
 await ev("(async()=>{const card=document.querySelector('#stw-tabpanel-settings [data-stw-tool=avatar]');card.scrollIntoView({block:'center',behavior:'instant'});await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()")
 const long=await until(async()=>{const f=await fitText();return f?.width===900&&f.lines.length===2&&f.fits?f:null},'fitted 8-character avatar in narrow panel')
 assert.deepEqual(long.lines,['山川日月','风花雪夜']);await until(()=>ev("(()=>{const a=document.querySelector('#stw-tabpanel-settings [data-stw-tool=avatar] .stw-avatar')?.getBoundingClientRect();return !!(a&&a.top>90&&a.bottom<innerHeight)})()"),'8-character avatar inside screenshot viewport');await snap('avatar-long-narrow')

 const auditFile=path.join(home,'state','dsh-steward','ledger.json')
 const rows=JSON.parse(await fs.readFile(auditFile,'utf8')).audit?.filter(x=>x.action==='steward.avatar')
 assert.deepEqual(rows?.map(x=>[x.after.source,x.confirmation]),[['text','host-allowed-once'],['bot','host-allowed-once'],['manual','host-allowed-once'],['text','host-allowed-once']])
 assert.ok(imageHits>0)
 console.log(JSON.stringify({avatarSet:textBefore,avatarFollow:botAfter,avatarRestore:restored,desktop,narrow,long,declinePreserved:true,imageHits,externalHttpsBlocked:unexpected,artifactDir:home},null,2))
}finally{ws?.close();await stop(browser?.child);await stop(host?.child)}
