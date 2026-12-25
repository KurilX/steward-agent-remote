// Opt-in Windows acceptance: installed official DSH + installed Chromium, real tool pipeline,
// actual authenticated HTML UI, two real durable fixture sessions, no production profile.
// The only test double is the deterministic offline LLM. No external Feishu connection.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
const [app,chrome,evidenceDir,encoderPath]=process.argv.slice(2)
if(!app||!chrome)throw Error('Usage: node tests/official-panel-read-reveal.mjs <DeepSeek Harness.exe> <chrome.exe>')
const dsh=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai')
const cli=path.join(dsh,'dsh-desktop-host','lib','cli.js')
const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-panel-read-qa-')),profile=path.join(home,'profiles','web'),local=path.join(profile,'node_modules','@local'),fixture=path.join(local,'qa')
const out=(file,x)=>fs.writeFile(file,JSON.stringify(x))
const pause=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,what,ms=25000){for(let t=Date.now();Date.now()-t<ms;){const v=await fn();if(v)return v;await pause(120)}throw Error('Timed out: '+what)}
async function stop(p){if(!p||p.exitCode!==null||p.signalCode!==null)return;const end=new Promise(r=>p.once('exit',r));p.kill();await Promise.race([end,pause(1200)])}
function start(exe,args,env){const child=spawn(exe,args,{cwd:home,stdio:['ignore','pipe','pipe'],windowsHide:true,env});let output='';for(const pipe of [child.stdout,child.stderr])pipe.on('data',buf=>output=(output+buf).slice(-60000));return {child,output:()=>output}}
async function native(ctx,{LlmAdapter,createLedger,fs,path}){
 const home=process.env.DSH_HOME,seed=process.env.LABEL_SEED==='1',ctl=ctx.sessionController,ledger=createLedger(),pick={provider:'labelqa',model:'offline'}
 const counters=new Map(),cursor=new Map()
 class Model extends LlmAdapter{
  async listModels(){return [{id:'offline',name:'Offline index test'}]}
  async *stream(req){
   const latest=[...(req.messages||[])].reverse().find(x=>x.role==='user'&&JSON.stringify(x).includes('INDEX-QA-'))
   let resultText=''
   const key=JSON.stringify(latest??'').match(/INDEX-QA-(FOLLOW1|FOLLOW2|FOLLOW3|QR)/)?.[1]
   if(!seed&&key){
    const n=counters.get(key)||0;counters.set(key,n+1)
    const qr=key==='QR',pair=qr?['sharing','share.qr']:['overview','follow'];
    const spec=n===0?['steward_panel_index',{group:pair[0],operation:pair[1]}]:n===1?(qr?['steward_share_qr_reveal',{}]:['steward_follow_read',{session:'标签验收助手',...(key!=='FOLLOW1'?{since:cursor.get('FOLLOW1')}: {})}]):null
    if(spec){
      const [name,args]=spec
      const block={type:'tool-call',id:'qa-index-'+key+'-'+n,name,arguments:JSON.stringify(args)}
      yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments};yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:'tool-calls'}};return
    }
    if(!qr){
      const raw=JSON.stringify(req.messages).replaceAll('\\"','"')
      const v=[...raw.matchAll(/"cursor":"([a-f0-9]{16}:[0-9]+)","changed":(null|true|false)/g)].at(-1)
      if(v){cursor.set(key,v[1]);resultText=v[2]==='false'?'常用会话没有新修订':v[2]==='true'?'常用会话有新修订':'已取得常用会话修订游标';console.log('INDEX_RESULT_'+key+' '+v[1]+' '+v[2])}
    }
   }
   const text=resultText||'隔离验收 '+(key||'fixture')+' 完成'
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
  const [id,worker]=JSON.parse(await fs.readFile(file,'utf8'));const {agent}=await ctl.resolveAgent(id);agent.model.select(pick);await ctl.rename({sessionId:id,title:'Label QA Owner'})
  ctx.on('session/event',(s,e)=>{if(s.id===id&&e.type==='tool/result')console.log('LABEL_QA_TOOL '+JSON.stringify(e.data).slice(0,1800));if(s.id===worker&&e.type==='turn/end')console.log('FOLLOW_WORKER_FINISHED');if(s.id===id&&e.type.startsWith('approval/'))console.log('LABEL_QA_APPROVAL '+e.type+' '+JSON.stringify(e.data).slice(0,320))})
  await ctl.resolveAgent(worker);await ctl.rename({sessionId:worker,title:'Label QA Worker 2'})
  const end=new Promise(r=>{const d=ctx.on('session/event',(s,e)=>{if(s.id===worker&&e.type==='turn/end'){d();r()}})})
  await ctl.prompt({sessionId:worker,requestId:'seed-revision',mode:'queue',content:[{type:'text',text:'生成人工测试修订'}]},AbortSignal.timeout(6000));await end
  console.log('LABEL_QA_READY')
 }
}
await fs.mkdir(fixture,{recursive:true});
const plugin=path.join(local,'dsh-steward')
const qrJunction=path.join(home,'profiles','desktop','node_modules','qrcode')
if(encoderPath){await fs.mkdir(path.dirname(qrJunction),{recursive:true});await fs.symlink(path.resolve(encoderPath),qrJunction,'junction')}
await fs.copyFile('package.json',path.join(await fs.mkdir(plugin,{recursive:true}).then(()=>plugin),'package.json'))
await fs.cp('dsh-steward',path.join(plugin,'dsh-steward'),{recursive:true});await fs.cp('locale',path.join(plugin,'locale'),{recursive:true});
const plugFile=path.join(plugin,'dsh-steward','index.js')
const origIndex=await fs.readFile(plugFile,'utf8')
await fs.writeFile(plugFile,origIndex.replace('const getCtx = () => ctx',`const syntheticShares={list:async()=>({shares:[{shareId:'qa-share',link:'https://qa.invalid/share',sessionMode:'view',sessionId:ledger.snapshot().settings.stewardId,expiresAt:Date.now()+60000}]})};const getCtx = () => new Proxy(ctx,{get(t,k){if(k==='get')return id=>id==='liveshareShares'?syntheticShares:t.get(id);return Reflect.get(t,k,t)}})`))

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
 const snap=async name=>{const b=await cdp('Page.captureScreenshot');await fs.writeFile(path.join(evidenceDir||home,name+'.png'),Buffer.from(b.data,'base64'))}
 await cdp('Page.navigate',{url})
 const find=String(function(){return [...document.querySelectorAll('button')].find(b=>/总管家|steward/i.test([b.getAttribute('aria-label'),b.title,b.textContent].join(' ')))})
 const init=async()=>until(()=>ev(`(()=>{const dialog=document.querySelector('[role=dialog]');if(dialog){[...dialog.querySelectorAll('button')].find(b=>/继续|Continue|Skip|跳过/.test(b.textContent)&&!b.disabled)?.click()}return Boolean((${find})())})()`),'DSH UI')
 await init()
 await until(()=>ev(`(()=>{const all=[...document.querySelectorAll('button,[role=button],a')]; const welcome=all.find(b=>b.innerText.trim()==='继续'||b.innerText.trim()==='Continue');if(welcome){welcome.click();return false}const node=[...document.querySelectorAll('body *')].find(b=>b.children.length===0&&b.textContent.trim()==='Label QA Owner')||all.find(b=>b.title==='Label QA Owner');if(node){node.click();return true} const folder=[...document.querySelectorAll('[aria-expanded=false]')].find(b=>b.textContent.includes('未分组')||b.getAttribute('aria-label')?.includes('未分组'));if(folder)folder.click();const text=[...document.querySelectorAll('span')].find(b=>b.textContent.trim()==='未分组');if(!folder&&!document.body.innerText.includes('Label QA Owner'))text?.click();return false})()`),'native owner session sidebar',15000).catch(async()=>{console.log('Sidebar:',await ev(`[...document.querySelectorAll('button,[role=button]')].map(b=>[b.innerText?.trim().slice(0,50),b.title,b.getAttribute('aria-label')]).slice(0,45)`));throw Error('Cannot select native owner')})
 const op=async(name,body)=>ev(`fetch('/api/steward',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify({op:name,body})})}).then(r=>r.json())`)
 if(evidenceDir)await fs.mkdir(evidenceDir,{recursive:true})
 async function ask(text){const r=await op('owner.ask',{sessionId:owner,text});assert.ok(r.ok,JSON.stringify(r))}
 await ask('INDEX-QA-FOLLOW1')
 await until(()=>host.output().includes('INDEX_RESULT_FOLLOW1'),'native follow tool result')
 await ask('INDEX-QA-FOLLOW2')
 await until(()=>host.output().includes('INDEX_RESULT_FOLLOW2'),'same revision result')
 assert.match(host.output(),/INDEX_RESULT_FOLLOW2 [a-f0-9:]+ false/);await until(()=>ev("document.body.innerText.includes('常用会话没有新修订')"),'visual follow result');await snap('panel-follow-unchanged')
 const oldWorkerEnds=(host.output().match(/FOLLOW_WORKER_FINISHED/g)||[]).length
 assert.ok((await op('owner.ask',{sessionId:helper,text:'隔离助手新增一条本地测试修订'})).ok)
 await until(()=> (host.output().match(/FOLLOW_WORKER_FINISHED/g)||[]).length>oldWorkerEnds,'worker new revision')
 await ask('INDEX-QA-FOLLOW3');await until(()=>host.output().includes('INDEX_RESULT_FOLLOW3'),'new revision result');assert.match(host.output(),/INDEX_RESULT_FOLLOW3 [a-f0-9:]+ true/);await until(()=>ev("document.body.innerText.includes('常用会话有新修订')"),'visual changed result');await snap('panel-follow-changed')
 await ask('INDEX-QA-QR')
 await until(async()=> (await op('share.qr',{action:'notice'})).value?.pending===true,'native model raises owner-only QR cue')
 // Open the plugin tab, not a same-named shell action.
 const open=await ev(`(()=>{const curr=document.getElementById('stw-tab-more');if(!curr){const b=(${find})();b?.click();return false}curr.click();return true})()`)
 if(!open)await until(()=>ev(`(()=>{const b=document.getElementById('stw-tab-more');if(!b)return false;b.click();return true})()`),'Steward More tab')
 await until(()=>ev(`document.getElementById('stw-tab-more')?.getAttribute('aria-selected')==='true'&&document.body.innerText.includes('总管家请求展示分享二维码')`),'visual owner-only QR cue')
 await ev("[...document.querySelectorAll('[role=status]')].find(e=>e.textContent.includes('总管家请求展示分享二维码'))?.scrollIntoView({block:'center'})");await pause(260);await snap('panel-owner-qr-reveal-cue')
 assert.equal(await ev("Boolean(document.querySelector('.stw-qr svg'))"),false)
 const manual=await op('share.qr',{shareId:'qa-share'})
 if(manual.ok){
   const button=`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='显示二维码')`
   await until(()=>ev(`(()=>{const b=${button};if(!b)return false;b.click();return true})()`),'owner explicitly clicks QR')
   await until(()=>ev("Boolean(document.querySelector('.stw-qr svg'))"),'owner QR visible');await ev("document.querySelector('.stw-qr svg').scrollIntoView({block:'center'})");await pause(260);await snap('panel-owner-qr-display')
 }else{
   assert.equal(manual.error.code,'steward/no-qrcode',JSON.stringify(manual))
   await until(()=>ev("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='显示二维码')"),'owner button exists')
   await ev("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='显示二维码')?.click()")
   await until(()=>ev("document.body.innerText.includes('没有可用的 qrcode 库')"),'no encoder UI explains fallback');await snap('panel-owner-qr-missing-encoder')
 }
 console.log(JSON.stringify({followSame:true,qrPrivateCue:true,qrEncoderAvailable:manual.ok,evidenceDir:evidenceDir||home}))
}finally{try{ws?.close()}catch{}await stop(browser?.child);await stop(host?.child);if(encoderPath)await fs.unlink(qrJunction).catch(()=>{});console.log('Isolated QA directory:',home)}
