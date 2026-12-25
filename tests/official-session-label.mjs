// Opt-in Windows acceptance: installed official DSH + installed Chromium, real tool pipeline,
// actual authenticated HTML UI, two real durable fixture sessions, no production profile.
// The only test double is the deterministic offline LLM. No external Feishu connection.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
const [app,chrome]=process.argv.slice(2)
if(!app||!chrome)throw Error('Usage: node tests/official-session-label.mjs <DeepSeek Harness.exe> <chrome.exe>')
const dsh=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai')
const cli=path.join(dsh,'dsh-desktop-host','lib','cli.js')
const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-label-qa-')),profile=path.join(home,'profiles','web'),local=path.join(profile,'node_modules','@local'),fixture=path.join(local,'qa')
const out=(file,x)=>fs.writeFile(file,JSON.stringify(x))
const pause=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,what,ms=25000){for(let t=Date.now();Date.now()-t<ms;){const v=await fn();if(v)return v;await pause(120)}throw Error('Timed out: '+what)}
async function stop(p){if(!p||p.exitCode!==null||p.signalCode!==null)return;const end=new Promise(r=>p.once('exit',r));p.kill();await Promise.race([end,pause(1200)])}
function start(exe,args,env){const child=spawn(exe,args,{cwd:home,stdio:['ignore','pipe','pipe'],windowsHide:true,env});let output='';for(const pipe of [child.stdout,child.stderr])pipe.on('data',buf=>output=(output+buf).slice(-60000));return {child,output:()=>output}}
async function native(ctx,{LlmAdapter,createLedger,fs,path}){
 const home=process.env.DSH_HOME,seed=process.env.LABEL_SEED==='1',ctl=ctx.sessionController,ledger=createLedger(),pick={provider:'labelqa',model:'offline'}
 let calls=0
 class Model extends LlmAdapter{
  async listModels(){return [{id:'offline',name:'Offline label test'}]}
  async *stream(req){
   const input=JSON.stringify(req.messages)
   if(!seed&&input.includes('LABEL-QA-MODEL')&&calls<2){
    const open=calls++===0
    const block={type:'tool-call',id:open?'qa-index-open':'qa-tag-1',name:open?'steward_panel_index':'steward_session_tag',arguments:JSON.stringify(open?{group:'sessions',operation:'tags'}:{session:'标签验收助手',label:'自进化'})}
    yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}
    yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:'tool-calls'}};return
   }
   const text='QA fixture'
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
   await ctl.prompt({sessionId,requestId:'seed-'+role,mode:'queue',content:[{type:'text',text:'fixture seed '+role}]},new AbortController().signal);await done;await ctl.rename({sessionId,title:role==='owner'?'Label QA Owner':'Label QA Worker'})
  }
  await ledger.mutate(s=>{s.settings.stewardId=ids[0];s.watch[ids[1]]={sessionId:ids[1],alias:'标签验收助手',tag:'管家助手'};s.settings.tags=['管家助手']})
  await fs.writeFile(file,JSON.stringify(ids));console.log('LABEL_QA_SEEDED')
 }else{
  const [id]=JSON.parse(await fs.readFile(file,'utf8'));const {agent}=await ctl.resolveAgent(id);agent.model.select(pick);await ctl.rename({sessionId:id,title:'Label QA Owner'})
  ctx.on('session/event',(s,e)=>{if(s.id===id&&e.type==='tool/result')console.log('LABEL_QA_TOOL '+JSON.stringify(e.data).slice(0,1800));if(s.id===id&&e.type.startsWith('approval/'))console.log('LABEL_QA_APPROVAL '+e.type+' '+JSON.stringify(e.data).slice(0,320))})
  console.log('LABEL_QA_READY')
 }
}
await fs.mkdir(fixture,{recursive:true});await fs.symlink(process.cwd(),path.join(local,'dsh-steward'),'junction')
await out(path.join(fixture,'package.json'),{name:'@local/qa',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.yml'}}})
await fs.writeFile(path.join(fixture,'fixture.yml'),"- insert:\n    - id: label-qa\n      name: '@local/qa'\n")
await fs.writeFile(path.join(fixture,'index.js'),[
 "import {LlmAdapter} from "+JSON.stringify(pathToFileURL(path.join(dsh,'dsh-llm','lib','index.js')).href),
 "import {createLedger} from '../dsh-steward/dsh-steward/lib/ledger.js'",
 "import fs from 'node:fs/promises';import path from 'node:path'",
 "export const name='label-qa',inject=['sessionController','llm','agents']",
 'const native='+String(native),
 "export function apply(ctx){ctx.effect(()=>{const t=setTimeout(()=>native(ctx,{LlmAdapter,createLedger,fs,path}).catch(e=>console.log('LABEL_QA_ERROR '+String(e.message))),750);return ()=>clearTimeout(t)})}"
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
 await until(()=>ev(`(()=>{const all=[...document.querySelectorAll('button,[role=button],a')]; const welcome=all.find(b=>b.innerText.trim()==='继续'||b.innerText.trim()==='Continue');if(welcome){welcome.click();return false}const node=[...document.querySelectorAll('body *')].find(b=>b.children.length===0&&b.textContent.trim()==='Label QA Owner')||all.find(b=>b.title==='Label QA Owner');if(node){node.click();return true} const folder=[...document.querySelectorAll('[aria-expanded=false]')].find(b=>b.textContent.includes('未分组')||b.getAttribute('aria-label')?.includes('未分组'));if(folder)folder.click();const text=[...document.querySelectorAll('span')].find(b=>b.textContent.trim()==='未分组');if(!folder&&!document.body.innerText.includes('Label QA Owner'))text?.click();return false})()`),'native owner session sidebar',15000).catch(async()=>{console.log('Sidebar:',await ev(`[...document.querySelectorAll('button,[role=button]')].map(b=>[b.innerText?.trim().slice(0,50),b.title,b.getAttribute('aria-label')]).slice(0,45)`));throw Error('Cannot select native owner')})
 // The exact live owner session is selected before the host emits its approval request.
 const op=async(name,body)=>ev(`fetch('/api/steward',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify({op:name,body})})}).then(r=>r.json())`)
 // Initiate a real, tool-calling native model turn from the authenticated owner's live app.
 const asked=await op('owner.ask',{sessionId:owner,text:'LABEL-QA-MODEL：把标签验收助手的普通标签改为自进化。'})
 assert.ok(asked.ok,JSON.stringify(asked))
 let clicked=false
 for(let n=0;n<100&&!host.output().split(/\r?\n/).some(l=>l.includes('LABEL_QA_TOOL ')&&l.includes('qa-tag-1'));n++){
  const ok=await ev(`(()=>{const msg=document.body.innerText;if(!/自进化|steward_session_tag/.test(msg))return false;const btn=[...document.querySelectorAll('button')].find(b=>/^(Allow once|Allow this time|Allow|允许一次|本次允许|允许|仅此一次|同意一次)$/i.test(b.innerText.trim()));if(!btn)return false;btn.click();return true})()`)
  clicked||=ok;await pause(120)
 }
 if(!clicked){console.log('Approval UI:',await ev("document.body.innerText.slice(0,1800)"));await snap('approval-pending')}
 const diag=()=>host.output().split(/\r?\n/).filter(l=>l.includes('LABEL_QA_TOOL')||l.includes('LABEL_QA_APPROVAL')||l.includes('LABEL_QA_ERROR')).slice(-5).join('\n').slice(-1500)
 console.log('Native outcome:',diag(),'approval clicked:',clicked)
 const view=await op('snapshot',{});assert.ok(view.ok)
 const first=view.value.rows.find(r=>r.sessionId===helper)
 const nativeWritten=first.customLabel==='自进化'
 const command=await op('owner.ask',{sessionId:owner,text:'/tag 标签验收助手 | 自进化'})
 assert.ok(command.ok&&command.value.message.includes('自进化'),JSON.stringify(command))
 assert.match((await op('owner.ask',{sessionId:owner,text:'/tag 标签验收助手 | 自进化'})).value.message,/已是/)
 await cdp('Page.reload',{ignoreCache:true});await init();await ev('('+find+')().click()')
 await until(()=>ev(`(()=>{const bs=[...document.querySelectorAll('button')];const b=bs.find(b=>/^列表(?:\s*\d+)?$|^List(?:\s*\d+)?$/i.test(b.textContent.trim()));if(b)b.click();return !!document.querySelector('[data-cruise-session="${helper}"]')})()`),'rendered list')
 const getBadges=()=>ev(`[...document.querySelector('[data-cruise-session="${helper}"]').querySelectorAll('.stw-cruise-session-tag')].map(e=>({text:e.innerText,visible:e.checkVisibility()&&e.getBoundingClientRect().width>0}))`)
 const badges=await getBadges()
 assert.deepEqual(badges,[{text:'管家助手',visible:true},{text:'自进化',visible:true}])
 await snap('labels-desktop')
 console.log(JSON.stringify({nativeWritten,clicked,badges,command:command.value.message,screenshot:path.join(home,'labels-desktop.png')}))
 assert.ok(nativeWritten&&clicked,'Native tool must have obtained one-shot consent and actually written the label')
 const renderAfterSearch=async q=>ev(`(async()=>{const n=document.querySelector('input[type=search][placeholder*="标签"]');if(!n)return null;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(n,${JSON.stringify(q)});n.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>setTimeout(r,120));return !!document.querySelector('[data-cruise-session="${helper}"]')})()`)
 assert.equal(await renderAfterSearch('不存在的验收标签'),false)
 assert.equal(await renderAfterSearch('自进化'),true)
 console.log('Search by the new custom label: pass')
}finally{ws?.close();await stop(browser?.child);await stop(host?.child)}
