// Opt-in Windows acceptance: installed official DSH + installed Chromium, real tool pipeline,
// actual authenticated HTML UI, three real durable fixture sessions, no production profile.
// The only test double is the deterministic offline LLM. No external Feishu connection.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
const [app,chrome]=process.argv.slice(2)
if(!app||!chrome)throw Error('Usage: node tests/official-panel-session-actions.mjs <DeepSeek Harness.exe> <chrome.exe>')
const dsh=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai')
const cli=path.join(dsh,'dsh-desktop-host','lib','cli.js')
const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-native-session-control-')),profile=path.join(home,'profiles','web'),local=path.join(profile,'node_modules','@local'),fixture=path.join(local,'qa')
const out=(file,x)=>fs.writeFile(file,JSON.stringify(x))
const pause=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,what,ms=25000){for(let t=Date.now();Date.now()-t<ms;){const v=await fn();if(v)return v;await pause(120)}throw Error('Timed out: '+what)}
async function stop(p){if(!p||p.exitCode!==null||p.signalCode!==null)return;const end=new Promise(r=>p.once('exit',r));p.kill();await Promise.race([end,pause(1200)])}
function start(exe,args,env){const child=spawn(exe,args,{cwd:home,stdio:['ignore','pipe','pipe'],windowsHide:true,env});let output='';for(const pipe of [child.stdout,child.stderr])pipe.on('data',buf=>output=(output+buf).slice(-60000));return {child,output:()=>output}}
async function native(ctx,{LlmAdapter,createLedger,createPanelSessionActions,fs,path}){
 const home=process.env.DSH_HOME,seed=process.env.LABEL_SEED==='1',ctl=ctx.sessionController,ledger=createLedger(),pick={provider:'labelqa',model:'offline'}
 const labels=['Session QA Owner','Session QA Worker','Suggestion QA Pending'],argsFile=path.join(home,'ids.json'),ids=seed?[]:JSON.parse(await fs.readFile(argsFile,'utf8')),seen=new Map()
 let hasIndex=false
 const scenarios={PIN:{tool:'steward_set_pin',op:'watch.pin',args:{session:'置顶验收助手',pinned:true}},RENAME:{tool:'steward_rename_session',op:'session.rename',args:{session:'置顶验收助手',title:'原生更名通过'}},DISMISS:{tool:'steward_dismiss_suggestion',op:'suggest.dismiss',args:{session:ids[2]}}}
 class Model extends LlmAdapter{
  async listModels(){return [{id:'offline',name:'Offline test'}]}
  async *stream(req){
   const text=JSON.stringify(req.messages.filter(m=>m.role==='user')).match(/SESSION-QA-(?:PIN|RENAME|DISMISS)/g)?.at(-1), key=text?.slice(11),cfg=scenarios[key]
   let count=seen.get(key)||0
   if(!seed&&cfg&&count<(hasIndex?2:1)){
     seen.set(key,count+1);const expand=hasIndex&&count===0
     const block={type:'tool-call',id:'qa-'+key+count,name:expand?'steward_panel_index':cfg.tool,arguments:JSON.stringify(expand?{group:'sessions',operation:cfg.op}:cfg.args)}
     yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments};yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:'tool-calls'}};return
   }
   const msg='QA fixture';yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:msg};yield {type:'block-end',index:0,block:{type:'text',text:msg}};yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 ctx.llm.registerAdapter(['labelqa'],new Model())
 if(seed){
  for(const title of labels){
   const {sessionId}=await ctl.create({cwd:home});ids.push(sessionId);const {agent}=await ctl.resolveAgent(sessionId);agent.model.select(pick)
   const end=new Promise(r=>{const d=ctx.on('session/event',(s,e)=>{if(s.id===sessionId&&e.type==='turn/end'){d();r()}})})
   await ctl.prompt({sessionId,requestId:'seed-'+ids.length,mode:'queue',content:[{type:'text',text:'fixture seed '+ids.length}]},new AbortController().signal);await end;await ctl.rename({sessionId,title})
  }
  await ledger.mutate(s=>{s.settings.stewardId=ids[0];s.watch[ids[1]]={sessionId:ids[1],alias:'置顶验收助手',tag:''};s.suggest[ids[2]]={sessionId:ids[2],reason:'SESSION-QA-SUGGESTION',suggestedAt:new Date().toISOString()}})
  await fs.writeFile(argsFile,JSON.stringify(ids));console.log('LABEL_QA_SEEDED')
 }else{
  const {agent}=await ctl.resolveAgent(ids[0]);agent.model.select(pick);await ctl.rename({sessionId:ids[0],title:labels[0]})
  hasIndex=!!ctx.tools.get('steward_panel_index',agent)
  ctx.on('session/event',(s,e)=>{if(s.id===ids[0]&&(e.type==='tool/result'||e.type==='turn/end'))console.log('LABEL_QA_EVENT '+e.type+' '+JSON.stringify(e.data).slice(0,600))})
  console.log('LABEL_QA_READY')
 }
}
await fs.mkdir(fixture,{recursive:true});
const pkg=path.join(local,'dsh-steward'),entry=await fs.readFile(path.join(process.cwd(),'dsh-steward/lib/tools.js'),'utf8');
if(entry.includes('createPanelSessionActions'))await fs.symlink(process.cwd(),pkg,'junction');
else {
 // Feature-only checkout before integration: mount drafts in a disposable copy of the real plugin.
 // The panel and approval call must use ONE plugin ledger; a second QA ledger would give stale readbacks.
 await fs.mkdir(pkg,{recursive:true});for(const file of ['package.json','dsh-steward','locale'])await fs.cp(path.join(process.cwd(),file),path.join(pkg,file),{recursive:true});
 const needle='  return {\n    dispose() {',normalized=entry.replaceAll('\r\n','\n');if(normalized.split(needle).length!==2)throw Error('registration anchor changed');
 await fs.writeFile(path.join(pkg,'dsh-steward/lib/tools.js'),"import {createPanelSessionActions} from './panel-session-actions.js'\n"+normalized.replace(needle,'  for(const d of createPanelSessionActions(deps))register(d)\n'+needle));
}

await out(path.join(fixture,'package.json'),{name:'@local/qa',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.yml'}}})
await fs.writeFile(path.join(fixture,'fixture.yml'),"- insert:\n    - id: label-qa\n      name: '@local/qa'\n")
await fs.writeFile(path.join(fixture,'index.js'),[
 "import {LlmAdapter} from "+JSON.stringify(pathToFileURL(path.join(dsh,'dsh-llm','lib','index.js')).href),
 "import {createLedger} from '../dsh-steward/dsh-steward/lib/ledger.js'",
 "import {createPanelSessionActions} from '../dsh-steward/dsh-steward/lib/panel-session-actions.js'",
 "import fs from 'node:fs/promises';import path from 'node:path'",
 "export const name='label-qa',inject=['sessionController','llm','agents','tools','approval','sessionQuery']",
 'const native='+String(native),
 "export function apply(ctx){ctx.effect(()=>{const t=setTimeout(()=>native(ctx,{LlmAdapter,createLedger,createPanelSessionActions,fs,path}).catch(e=>console.log('LABEL_QA_ERROR '+String(e.message))),750);return ()=>clearTimeout(t)})}"
].join('\n'))
const begin=async seed=>{
 await out(path.join(profile,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',...seed?[]:['@local/dsh-steward'],'@local/qa']}}})
 return start(app,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{...process.env,ELECTRON_RUN_AS_NODE:'1',DSH_HOME:home,LABEL_SEED:seed?'1':'0',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'})
}
let host,browser,ws
try{
 host=await begin(true);await until(()=>host.output().includes('LABEL_QA_SEEDED'),'seed');await stop(host.child)
 const [owner,helper,suggested]=JSON.parse(await fs.readFile(path.join(home,'ids.json'),'utf8'))
 host=await begin(false);await until(()=>{const e=host.output().match(/LABEL_QA_ERROR ([^\r\n]+)/);if(e)throw Error(e[1]);return host.output().includes('LABEL_QA_READY')},'fixture readiness')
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
 const chooseOwner=async()=>{ await until(()=>ev(`(()=>{const all=[...document.querySelectorAll('button,[role=button],a')]; const welcome=all.find(b=>b.innerText.trim()==='继续'||b.innerText.trim()==='Continue');if(welcome){welcome.click();return false}const node=[...document.querySelectorAll('body *')].find(b=>b.children.length===0&&b.textContent.trim()==='Session QA Owner')||all.find(b=>b.title==='Session QA Owner');if(node){node.click();return true} const folder=[...document.querySelectorAll('[aria-expanded=false]')].find(b=>b.textContent.includes('未分组')||b.getAttribute('aria-label')?.includes('未分组'));if(folder)folder.click();const text=[...document.querySelectorAll('span')].find(b=>b.textContent.trim()==='未分组');if(!folder&&!document.body.innerText.includes('Session QA Owner'))text?.click();return false})()`),'native owner session sidebar',15000).catch(async()=>{console.log('Sidebar:',await ev(`[...document.querySelectorAll('button,[role=button]')].map(b=>[b.innerText?.trim().slice(0,50),b.title,b.getAttribute('aria-label')]).slice(0,45)`));throw Error('Cannot select native owner')})
};await chooseOwner()
 // The exact live owner session is selected before the host emits its approval request.
 const op=async(name,body)=>ev(`fetch('/api/steward',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify({op:name,body})})}).then(r=>r.json())`)
 const visButtons=String(function(){return [...document.querySelectorAll('button')].filter(b=>b.checkVisibility()&&b.getBoundingClientRect().width>0)})
 const pass=[],shots=[]
 const selectTab=async match=>{await until(()=>ev(`(()=>{const b=(${visButtons})().find(b=>b.matches('[role="tab"]')&&new RegExp(${JSON.stringify(match)},'i').test(b.textContent.trim()));if(b)b.click();return !!b})()`),'visible panel tab '+match)}
 // Validate pre-existing suggestion in the actual owner UI, then return to native owner chat for the approval dialogs.
 const openPanel=async()=>{await cdp('Page.reload',{ignoreCache:true});await init();await ev('('+find+')().click()');await selectTab('^(更多|More)$')}
 const pending=await op('snapshot',{});assert.ok(pending.ok&&pending.value.suggestPool.some(s=>s.sessionId===suggested))
 await openPanel();
 const watchInfo=()=>ev(`(()=>{const g=document.querySelector('[data-stw-group="watch"]');if(!g||!g.checkVisibility()||document.querySelector('#stw-tab-more')?.getAttribute('aria-selected')!=='true')return null;g.scrollIntoView({block:'start'});return g.innerText})()`);
 const beforeSuggest=await until(async()=>{const t=await watchInfo();return t?.includes('SESSION-QA-SUGGESTION')&&t},'suggestion visible in actual More → session management');
 await snap('suggestion-before');shots.push('suggestion-before.png');await cdp('Page.reload',{ignoreCache:true});await init();await chooseOwner()
 // These are authenticated reads used for postconditions, never the mutation path.
 for(const [key,tool] of [['PIN','steward_set_pin'],['RENAME','steward_rename_session'],['DISMISS','steward_dismiss_suggestion']]){
  const text='SESSION-QA-'+key+'：'+({PIN:'请把置顶验收助手置顶。',RENAME:'请把置顶验收助手的真实标题改为原生更名通过。',DISMISS:'请忽略这个建议：'+suggested})[key]
  const prompt=await op('owner.ask',{sessionId:owner,text});assert.ok(prompt.ok,JSON.stringify(prompt))
  const allow=String(function(){return [...document.querySelectorAll('button')].find(b=>b.checkVisibility()&&!b.disabled&&/^(Allow once|Allow this time|Allow|允许一次|本次允许|允许|仅此一次|同意一次)$/i.test(b.innerText.trim()))})
  await until(()=>ev(`(()=>{const b=(${allow})();return !!b && document.body.innerText.includes(${JSON.stringify(tool)})})()`),'one-time native approval '+key,22000).catch(async e=>{console.log('Fixture UI:',await ev('document.body.innerText.slice(-1800)'));console.log(host.output().split(/\r?\n/).filter(l=>l.includes('LABEL_QA_EVENT')).slice(-4));throw e})
  const why=await ev('document.body.innerText');await snap(key+'-approval');shots.push(key+'-approval.png')
  await ev(`(${allow})().click()`)
  const result=await until(async()=>{const s=await op('snapshot',{});const row=s.value?.rows?.find(r=>r.sessionId===helper);return (key==='PIN'?row?.pinned===true:key==='RENAME'?row?.title==='原生更名通过'&&!row.alias:!s.value?.suggestPool.some(x=>x.sessionId===suggested))&&s.value},'readback '+key).catch(e=>{console.log('Native tool receipt',host.output().split(/\r?\n/).filter(l=>l.includes('LABEL_QA_EVENT')).slice(-7));throw e})
  pass.push({key,approval:why.includes(tool),readBack:true});await pause(450)
 }
 await openPanel();await selectTab('^(列表|List)(\\s*\\d+)?$')
 const finalRow=await until(()=>ev(`(()=>{const b=document.querySelector('[data-cruise-session="${helper}"]');if(!b?.checkVisibility())return null;return b.closest('.stw-cruise-session')?.innerText})()`),'visible refreshed row')
 assert.match(finalRow,/原生更名通过/);assert.match(finalRow,/已置顶|Pinned/i);await snap('native-renamed-and-pinned');shots.push('native-renamed-and-pinned.png')
 await selectTab('^(更多|More)$')
 const noSuggestion=await until(async()=>{const t=await watchInfo();return !!t&&!t.includes('SESSION-QA-SUGGESTION')},'suggestion removed in visible More session management')
 assert.ok(noSuggestion);await snap('dismissed');shots.push('dismissed.png')
 console.log(JSON.stringify({pass,finalRow,noSuggestion,evidence:home,shots}))
}finally{ws?.close();await stop(browser?.child);await stop(host?.child)}
