// Opt-in Windows acceptance: installed official DSH + installed Chromium, real tool pipeline,
// actual authenticated HTML UI, two real durable fixture sessions, no production profile.
// Deterministic offline LLM and local fake Feishu SDK. No external Feishu connection.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
const [app,chrome,checkout=process.cwd()]=process.argv.slice(2)
if(!app||!chrome)throw Error('Usage: node tests/official-panel-feishu-actions.mjs <DeepSeek Harness.exe> <chrome.exe>')
const dsh=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai')
const cli=path.join(dsh,'dsh-desktop-host','lib','cli.js')
const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-feishu-controls-qa-')),profile=path.join(home,'profiles','web'),local=path.join(profile,'node_modules','@local'),fixture=path.join(local,'qa')
const out=(file,x)=>fs.writeFile(file,JSON.stringify(x))
const pause=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,what,ms=25000){for(let t=Date.now();Date.now()-t<ms;){const v=await fn();if(v)return v;await pause(120)}throw Error('Timed out: '+what)}
async function stop(p){if(!p||p.exitCode!==null||p.signalCode!==null)return;const end=new Promise(r=>p.once('exit',r));p.kill();await Promise.race([end,pause(1200)])}
function start(exe,args,env){const child=spawn(exe,args,{cwd:home,stdio:['ignore','pipe','pipe'],windowsHide:true,env});let output='';for(const pipe of [child.stdout,child.stderr])pipe.on('data',buf=>output=(output+buf).slice(-60000));return {child,output:()=>output}}
async function native(ctx,{LlmAdapter,createLedger,setApprovalPolicy,fs,path}){
 const home=process.env.DSH_HOME,seed=process.env.LABEL_SEED==='1',ctl=ctx.sessionController,ledger=createLedger(),pick={provider:'labelqa',model:'offline'}
 const stages=new Map();let latestResult=''
 class Model extends LlmAdapter{
  async listModels(){return [{id:'offline',name:'Offline label test'}]}
  async *stream(req){
   const input=JSON.stringify(req.messages),marker=[...input.matchAll(/FSCONTROL-([a-z]+)-([0-9]+)/g)].at(-1)
   const op=marker?.[1],step=stages.get(marker?.[0])||0
   if(!seed&&op&&step<2){
    stages.set(marker[0],step+1)
    const tool=op==='connect'?'steward_feishu_connect':'steward_feishu_overview'
    const args=step===0?{group:'sharing',operation:op==='connect'?'feishu.connect':'feishu.overview'}:{}
    const block={type:'tool-call',id:'qafs-'+op+'-'+marker[2]+'-'+step,name:step===0?'steward_panel_index':tool,arguments:JSON.stringify(args)}
    yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}
    yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:'tool-calls'}};return
   }
   const text=latestResult||'Offline QA session'
   yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 ctx.llm.registerAdapter(['labelqa'],new Model())
 const file=path.join(home,'ids.json')
 if(seed){
  const ids=[]
  for(const role of ['owner','helper']){
   const {sessionId}=await ctl.create({cwd:home});ids.push(sessionId);const {agent}=await ctl.resolveAgent(sessionId);agent.model.select(pick)
   const done=new Promise(r=>{const d=ctx.on('session/event',(s,e)=>{if(s.id===sessionId&&e.type==='turn/end'){d();r()}})})
   await ctl.prompt({sessionId,requestId:'seed-'+role,mode:'queue',content:[{type:'text',text:'fixture seed '+role}]},new AbortController().signal);await done;await ctl.rename({sessionId,title:role==='owner'?'Controls QA Owner':'Label QA Worker'});if(role==='owner')setApprovalPolicy(agent.session,'never')
  }
  await ledger.mutate(s=>{s.settings.stewardId=ids[0];s.watch[ids[1]]={sessionId:ids[1],alias:'标签验收助手',tag:'管家助手'};s.settings.tags=['管家助手']})
  await ctx.get('credentials').modifyRecord('steward/feishu',async()=>({kind:'grant',payload:{appSecret:'SYNTHETIC-DO-NOT-USE'}}));
   await ledger.mutate(s=>{s.settings.feishu={enabled:false,domain:'feishu',appId:'cli_0123456789abcdef',boundOpenId:'ou_testowner',boundChatId:'oc_testonly',boundAt:'2030-01-01'}});
   await fs.writeFile(file,JSON.stringify(ids));console.log('LABEL_QA_SEEDED')
 }else{
  const [id]=JSON.parse(await fs.readFile(file,'utf8'));const {agent}=await ctl.resolveAgent(id);agent.model.select(pick);await ctl.rename({sessionId:id,title:'Controls QA Owner'})
  ctx.on('session/event',(s,e)=>{if(s.id===id&&e.type==='user/message'&&JSON.stringify(e.data).includes('把总览图发我'))console.log('LABEL_QA_DIRECT_LEAK');if(s.id===id&&e.type==='tool/result'){const str=JSON.stringify(e.data);if(!str.includes('steward_panel_index')){const m=str.match(/飞书已返回统计总览图的消息回执。|已核实长连接在线。|无法确认飞书是否已收到，未自动补发。请先查看已绑定的私聊。|未获得本次所有者确认，没有执行。/);if(m)latestResult=m[0];const text=e.data?.message?.content?.find(x=>x.type==='text')?.text;if(text?.includes('从不询问'))latestResult=text}console.log('LABEL_QA_TOOL '+str.slice(0,1800))};if(s.id===id&&e.type.startsWith('approval/'))console.log('LABEL_QA_APPROVAL '+e.type+' '+JSON.stringify(e.data).slice(0,320))})
  console.log('LABEL_QA_READY')
 }
}
await fs.mkdir(fixture,{recursive:true});await fs.symlink(checkout,path.join(local,'dsh-steward'),'junction')
await out(path.join(fixture,'package.json'),{name:'@local/qa',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.yml'}}})
await fs.writeFile(path.join(fixture,'fixture.yml'),"- insert:\n    - id: label-qa\n      name: '@local/qa'\n")
await fs.writeFile(path.join(fixture,'index.js'),[
 "import {LlmAdapter} from "+JSON.stringify(pathToFileURL(path.join(dsh,'dsh-llm','lib','index.js')).href),
 "import {createLedger} from '../dsh-steward/dsh-steward/lib/ledger.js'",
 "import {setApprovalPolicy} from "+JSON.stringify(pathToFileURL(path.join(dsh,'dsh-user-approval','lib','index.js')).href),
 "import fs from 'node:fs/promises';import path from 'node:path'",
 "export const name='label-qa',inject=['sessionController','llm','agents']",
 'const native='+String(native),
 "export function apply(ctx){ctx.effect(()=>{const t=setTimeout(()=>native(ctx,{LlmAdapter,createLedger,setApprovalPolicy,fs,path}).catch(e=>console.log('LABEL_QA_ERROR '+String(e.message))),750);return ()=>clearTimeout(t)})}"
].join('\n'))
// Install only a local inline SDK fixture in this temporary DSH_HOME. No network transport is implemented.
const fake=path.join(home,'profiles','desktop','node_modules','@larksuiteoapi','node-sdk')
await fs.mkdir(fake,{recursive:true});await out(path.join(fake,'package.json'),{name:'@larksuiteoapi/node-sdk',version:'0.0.0',main:'index.cjs'})
await fs.writeFile(path.join(fake,'index.cjs'),[
 "const fs=require('node:fs'),p=require('node:path'),home=process.env.DSH_HOME",
 "class Client{constructor(){this.im={image:{create:async r=>{fs.writeFileSync(p.join(home,'stats.png'),r.data.image);return {data:{image_key:'img_qa'}}}},message:{create:async r=>{if(r.data.msg_type==='image'){const to=r.data.receive_id;const kind=r.params.receive_id_type;if(!(to==='ou_testowner'&&kind==='open_id'||to==='oc_testonly'&&kind==='chat_id'))throw Error('incorrect test target');fs.appendFileSync(p.join(home,'sends.txt'),kind+'\\n');return fs.existsSync(p.join(home,'unknown.flag'))?{code:0}:{code:0,data:{message_id:'om_synthetic'}}}return {code:0,data:{message_id:'om_synthetic_notice'}}}}}}async request(){return {bot:{open_id:'ou_fakebot',app_name:'离线验收机器人'}}}}",
 "class WSClient{constructor(p){this.p=p}async start({eventDispatcher}){this.p.onReady();fs.appendFileSync(p.join(home,'connects.txt'),'connect\\n');this.timer=setInterval(()=>{const file=p.join(home,'mock-sdk-event.json');if(!fs.existsSync(file))return;const list=JSON.parse(fs.readFileSync(file,'utf8'));fs.unlinkSync(file);for(const msg of list)eventDispatcher.handlers['im.message.receive_v1'](msg);fs.appendFileSync(p.join(home,'mock-sdk-event-delivered.txt'),'event\\n')},80);this.timer.unref()}close(){clearInterval(this.timer)}}",
 "class EventDispatcher{register(handlers){this.handlers=handlers;return this}}",
 "module.exports={Client,WSClient,EventDispatcher,LoggerLevel:{error:1}}"
].join('\n'))
const begin=async seed=>{
 await out(path.join(profile,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',...seed?[]:['@local/dsh-steward'],'@local/qa']}}})
 return start(app,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{...process.env,ELECTRON_RUN_AS_NODE:'1',DSH_HOME:home,LABEL_SEED:seed?'1':'0',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'})
}
let host,browser,ws
try{
 host=await begin(true);await until(()=>host.output().includes('LABEL_QA_SEEDED'),'seed');await stop(host.child)
 const [owner,helper]=JSON.parse(await fs.readFile(path.join(home,'ids.json'),'utf8'))
 host=await begin(false);await until(()=>host.output().includes('LABEL_QA_READY'),'fixture readiness')
 const url=await until(()=>[...host.output().matchAll(/http:\/\/127\.0\.0\.1:\d+[^\s\x1b]*/g)].map(m=>m[0]).find(u=>u.includes('?')),'official guest-free local owner URL')
 const prof=path.join(home,'chromium')
 browser=start(chrome,['--headless','--disable-gpu','--disable-sync','--disable-background-networking','--no-first-run','--disable-extensions','--lang=zh-CN','--window-size=1420,960','--remote-debugging-port=0','--user-data-dir='+prof,'about:blank'],process.env)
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
 await until(()=>ev(`(()=>{const all=[...document.querySelectorAll('button,[role=button],a')]; const welcome=all.find(b=>b.innerText.trim()==='继续'||b.innerText.trim()==='Continue');if(welcome){welcome.click();return false}const node=[...document.querySelectorAll('body *')].find(b=>b.children.length===0&&b.textContent.trim()==='Controls QA Owner')||all.find(b=>b.title==='Controls QA Owner');if(node){node.click();return true} const folder=[...document.querySelectorAll('[aria-expanded=false]')].find(b=>b.textContent.includes('未分组')||b.getAttribute('aria-label')?.includes('未分组'));if(folder)folder.click();const text=[...document.querySelectorAll('span')].find(b=>b.textContent.trim()==='未分组');if(!folder&&!document.body.innerText.includes('Controls QA Owner'))text?.click();return false})()`),'native owner session sidebar',15000).catch(async()=>{console.log('Sidebar:',await ev(`[...document.querySelectorAll('button,[role=button]')].map(b=>[b.innerText?.trim().slice(0,50),b.title,b.getAttribute('aria-label')]).slice(0,45)`));throw Error('Cannot select native owner')})
 // The exact live owner session is selected before the host emits its approval request.
 const op=async(name,body)=>ev(`fetch('/api/steward',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify({op:name,body})})}).then(r=>r.json())`)

 // Configure a synthetic credential *through the test instance* so the live gateway cache is populated.
 const configured=await op('feishu.configure',{appId:'cli_0123456789abcdef',domain:'feishu',appSecret:'SYNTHETIC-DO-NOT-USE'});assert.ok(configured.ok);assert.ok((await op('feishu.disconnect',{})).ok);await fs.writeFile(path.join(home,'connects.txt'),'');
 const before=(await op('feishu.status',{})).value;console.log('Fixture readiness (booleans only):',JSON.stringify({state:before?.state,secret:before?.hasSecret,sdk:before?.sdkAvailable,bound:!!before?.bound,configured:!!before?.appId}));
 const shown=async text=>ev("document.body.innerText.includes("+JSON.stringify(text)+")")
 const allow='^(Allow once|Allow this time|Allow|允许一次|本次允许|允许|仅此一次|同意一次)$',deny='^(Deny|Deny once|Deny this time|拒绝|拒绝一次|不允许|取消|Cancel)$'
 async function run(kind,n,permit,reason,expected){
   const marker='FSCONTROL-'+kind+'-'+n
   const asked=await op('owner.ask',{sessionId:owner,text:marker+': 请'+(kind==='connect'?'连接已绑定的测试飞书机器人。':'给当前绑定的测试私聊发送会话统计图。')})
   assert.ok(asked.ok,JSON.stringify(asked))
   const buttonExpr=(pattern,click)=>'(()=>{const btn=[...document.querySelectorAll("button")].find(b=>b.checkVisibility()&&new RegExp('+JSON.stringify(pattern)+',"i").test(b.innerText.trim()));if(!btn)return false;'+(click?'btn.click();':'')+'return true})()'
   await until(async()=>{const d=host.output();if(d.includes('qafs-'+kind+'-'+n+'-1')&&d.includes('未就绪，未发送'))throw Error('candidate reported not-ready');return await shown(reason)&&await ev(buttonExpr(permit?allow:deny,false))},'visible native confirmation: '+marker)
   await snap(marker+'-approval')
   assert.ok(await ev(buttonExpr(permit?allow:deny,true)))
   await until(async()=>await shown(expected),'visible real tool result: '+marker)
   await snap(marker+'-result')
   await pause(600)
 }
 const blocked=await op('owner.ask',{sessionId:owner,text:'FSCONTROL-connect-0: 保持当前权限并试连接验收机器人。'})
 assert.ok(blocked.ok)
 await until(()=>shown('当前 DSH 会话的审批模式为「从不询问」'),'readable native never guidance')
 assert.equal(await fs.readFile(path.join(home,'connects.txt'),'utf8'),'')
 assert.doesNotMatch(host.output(),/LABEL_QA_APPROVAL approval\/asked/)
 await snap('FSCONTROL-connect-never-no-send')
 // A genuine owner message arrives through the locally stubbed SDK dispatcher while this
 // official DSH session is in the full-access preset. It must not reach the model.
 const presetButton="(?:访问模式，当前|Access mode, current)"
 await until(()=>ev('(()=>{const b=[...document.querySelectorAll("button")].find(x=>new RegExp('+JSON.stringify(presetButton)+').test(x.getAttribute("aria-label")||"")&&x.checkVisibility());if(!b)return false;b.click();return true})()'),'open real preset selector')
 const modes=String.raw`/^(完全权限|完全访问(?:权限)?|完全访问文件|完整权限|全部权限|Full (?:File )?Access)$/i`
 await until(()=>ev("(()=>{const b=[...document.querySelectorAll('button,[role=option],[role=menuitem],span')].find(x=>x.checkVisibility()&&"+modes+".test(x.innerText?.trim()));if(!b)return false;b.click();return true})()"),'select native full-access preset').catch(async err=>{console.log('Preset options:',await ev("[...document.querySelectorAll('button,[role=option],[role=menuitem]')].filter(x=>x.checkVisibility()).map(x=>x.innerText?.trim()).filter(Boolean).slice(-25)"));throw err})
 await until(()=>ev("(()=>{const dialog=document.querySelector('[role=dialog]');if(!dialog||!/确认启用完全权限|Enable Full Access/i.test(dialog.textContent))return false;const check=dialog.querySelector('input[type=checkbox],[role=checkbox]');if(!check||!check.checkVisibility())return false;if(!check.checked&&check.getAttribute('aria-checked')!=='true')check.click();return true})()"),'acknowledge the official risk warning for synthetic fixture only')
 await until(()=>ev("(()=>{const button=[...document.querySelectorAll('button')].find(x=>!x.disabled&&x.checkVisibility()&&/^(启用完全权限|Enable Full Access)$/i.test(x.innerText.trim()));if(!button)return false;button.click();return true})()"),'confirm full access for isolated fixture session')
 await snap('FSCONTROL-owner-full-preset-check')
 console.log('Full preset selector result:',await ev("[...document.querySelectorAll('button')].map(b=>[b.getAttribute('aria-label'),b.innerText?.trim()]).filter(x=>x[0]?.match(/访问模式|Access mode/)||/权限|Full Access/.test(x[1]||'')).slice(-15)"))
 await until(()=>ev("Array.from(document.querySelectorAll('button')).some(b=>/^(访问模式，当前：|Access mode, current: )(完全权限|完全访问(?:权限)?|完全访问文件|完整权限|全部权限|Full (?:File )?Access)$/i.test(b.getAttribute('aria-label')||''))"),'full-access verified in real UI',4000)
 const beforeDirect=host.output()
 assert.ok((await op('feishu.connect',{})).ok,'owner directly starts only the local fake SDK')
 await until(async()=>((await op('feishu.status',{})).value?.state==='connected'),'mock SDK online')
 const received={schema:'2.0',event_type:'im.message.receive_v1',app_id:'cli_0123456789abcdef',sender:{sender_type:'user',sender_id:{open_id:'ou_testowner'}},
   message:{message_id:'om_synthetic_owner_explicit',create_time:String(Date.now()),chat_id:'oc_testonly',chat_type:'p2p',message_type:'text',content:JSON.stringify({text:'把总览图发我'})}}
 const wrong={...received,message:{...received.message,message_id:'om_synthetic_wrong',chat_id:'oc_other'}}
 await out(path.join(home,'mock-sdk-event.json'),[wrong,received,received])
 await until(()=>fs.readFile(path.join(home,'sends.txt'),'utf8').then(x=>x.includes('chat_id'),()=>false),'one fixed image to exact private chat')
 await pause(450)
 assert.equal(await fs.readFile(path.join(home,'sends.txt'),'utf8'),'chat_id\n')
 assert.doesNotMatch(host.output().slice(beforeDirect.length),/LABEL_QA_APPROVAL|LABEL_QA_DIRECT_LEAK/)
 await snap('FSCONTROL-owner-DM-full-access-no-approval')
 const ownerPng=await fs.readFile(path.join(home,'stats.png'))
 assert.equal(ownerPng.readUint32BE(0),0x89504e47)
 await fs.writeFile(path.join(home,'FSCONTROL-owner-DM-captured-PNG.png'),ownerPng)
 await fs.writeFile(path.join(home,'sends.txt'),'');await fs.writeFile(path.join(home,'connects.txt'),'')
 assert.ok((await op('feishu.disconnect',{})).ok)
 // Same official workspace-write selector the actual owner can operate. This is a synthetic Session.
 const picker="(?:访问模式，当前|Access mode, current)"
 await until(()=>ev('(()=>{const b=[...document.querySelectorAll("button")].find(x=>new RegExp('+JSON.stringify(picker)+').test(x.getAttribute("aria-label")||"")&&x.checkVisibility());if(!b)return false;b.click();return true})()'),'show real current session permission menu')
 await until(()=>ev("(()=>{const b=[...document.querySelectorAll('button,[role=option],[role=menuitem],span')].find(x=>x.checkVisibility()&&/^(工作区内修改|Workspace Write)$/i.test(x.innerText?.trim()));if(!b)return false;b.click();return true})()"),'select native workspace-write preset')
 await until(()=>ev("Array.from(document.querySelectorAll('button')).some(b=>/^(访问模式，当前：工作区内修改|Access mode, current: Workspace Write)$/.test(b.getAttribute('aria-label')||''))"),'actual owner session switched to ask')
 await run('connect',1,false,'已有配置','未获得本次所有者确认')
 assert.equal(await fs.readFile(path.join(home,'connects.txt'),'utf8'),'');
 await run('connect',2,true,'已有配置','已核实长连接在线')
 await run('overview',3,true,'不附带会话名称','飞书已返回统计总览图的消息回执')
 await fs.writeFile(path.join(home,'unknown.flag'),'test')
 await run('overview',4,true,'不附带会话名称','无法确认飞书是否已收到')
 const count=path=>fs.readFile(path,'utf8').then(x=>x.match(/\S+/g)?.length??0)
 assert.equal(await count(path.join(home,'connects.txt')),1);assert.equal(await count(path.join(home,'sends.txt')),2)
 console.log(JSON.stringify({result:'6 native DSH Chrome workflows passed',verified:['owner-DM-full-access-fixed-PNG-without-model-or-approval','never-blocks-before-any-effect','rejected','connected','sent-synthetic','unknown-no-retry'],externalFeishu:false,home}))
}catch(e){console.error('FAIL:',e.message,'HTML artifacts:',home,'host:',host?.output().split(/\r?\n/).filter(l=>l.includes('LABEL_QA_')).slice(-8).join(' ').slice(-2200));throw e}finally{ws?.close();await stop(browser?.child);await stop(host?.child)}
