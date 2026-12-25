// Opt-in only: official installed DSH, official installed Chrome and isolated fixtures.
// The model response is deterministic and offline; actual scope, approval, routes,
// session lifecycle, and UI are those of the installed host. No real Feishu traffic.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'

const [app, chrome, repo] = process.argv.slice(2)
if(!app||!chrome||!repo)throw Error('Usage: node tests/official-panel-planning.mjs <installed DSH> <installed Chrome> <integrated checkout>')
const dsh=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai')
const cli=path.join(dsh,'dsh-desktop-host','lib','cli.js')
const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-planning-qa-'))
const profile=path.join(home,'profiles','web'),local=path.join(profile,'node_modules','@local'),fixture=path.join(local,'qa')
const out=(f,x)=>fs.writeFile(f,JSON.stringify(x))
const pause=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,what,ms=25000){for(let t=Date.now();Date.now()-t<ms;){const v=await fn();if(v)return v;await pause(120)}throw Error('Timed out: '+what)}
async function stop(p){if(!p||p.exitCode!==null||p.signalCode!==null)return;const end=new Promise(r=>p.once('exit',r));p.kill();await Promise.race([end,pause(1800)])}
function start(exe,args,env){const child=spawn(exe,args,{cwd:home,stdio:['ignore','pipe','pipe'],windowsHide:true,env});let output='';for(const pipe of [child.stdout,child.stderr])pipe.on('data',buf=>output=(output+buf).slice(-120000));return {child,output:()=>output}}
console.log('EVIDENCE '+home)

async function native(ctx,{LlmAdapter,createLedger,fs,path}){
 const home=process.env.DSH_HOME,seed=process.env.PLAN_SEED==='1',ctl=ctx.sessionController,ledger=createLedger(),pick={provider:'planqa',model:'offline'}
 const rounds=new Map()
 const markers={
   SUMMARY:['overview','summary.status','steward_summary_status',{receiptId:'S-qa-pass'}],
   MISS:['overview','summary.status','steward_summary_status',{receiptId:'S-qa-missing'}],
   LIST:['planning','plan.list','steward_plan_list',{limit:10}],
   ADD:['planning','plan','steward_plan_propose',{action:'add',text:'合成验收：青纸日程，只允许在隔离环境运行。'}],
   DUP:['planning','plan','steward_plan_propose',{action:'add',text:'合成验收：青纸日程，只允许在隔离环境运行。'}],
   DENY:['planning','plan','steward_plan_propose',{action:'run'}],
   RUN:['planning','plan','steward_plan_propose',{action:'run'}],
   CANCEL:['planning','plan','steward_plan_propose',{action:'cancel'}],
 }
 let events=[],orchestratedProbe=false
 class Model extends LlmAdapter{
  async listModels(){return[{id:'offline',name:'Offline synthetic Planning model'}]}
  async *stream(req){
   const input=JSON.stringify(req.messages)
   const newest=req.messages.findLast(m=>m.role==='user'),latest=JSON.stringify(newest?.content??'');
   const runFixture=latest.includes('运行青纸支线')
   const actualSchedule=req.messages.filter(m=>m.role==='user').some(m=>(Array.isArray(m.content)?m.content.filter(b=>b.type==='text').map(b=>b.text).join('\n'):m.content)==='合成验收：统筹运行青纸支线，只检查本轮是否拥有调度授权。')
   if(latest.includes('统筹运行青纸支线'))console.log('PLAN_QA_GUARDED_FIXTURE scheduled='+actualSchedule+' tool='+String(JSON.stringify(req.tools??[]).includes('steward_orchestrate')))
   if(!seed&&actualSchedule&&JSON.stringify(req.tools??[]).includes('steward_orchestrate')&&!orchestratedProbe){
     orchestratedProbe=true
     const block={type:'tool-call',id:'qa-guarded-probe',name:'steward_orchestrate',arguments:JSON.stringify({action:'cancel',task:'QA-does-not-exist'})}
     yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}
     yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:'tool-calls'}};return
   }
   const hit=runFixture?null:[...input.matchAll(/PLAN-QA-(SUMMARY|MISS|LIST|ADD|DUP|DENY|RUN|CANCEL)-([A-Za-z0-9_-]+)/g)].at(-1)
   const marker=hit?.[0], step=hit?rounds.get(marker)??0:3
   if(!seed&&hit&&step<2){
     rounds.set(marker,step+1)
     const [group,operation,name,args]=markers[hit[1]]
     const actual=step===0?{group,operation}:({...args})
     if(step===1&&actual.action==='add') actual.at=new Date(+hit[2]).toISOString()
     if(step===1&&['run','cancel'].includes(actual.action)) actual.id=hit[2]
     if(step===1&&!JSON.stringify(req.tools).includes('"name":"'+name+'"'))console.log('PLAN_QA_NO_DEFINITION '+name+' '+JSON.stringify(req.tools).slice(0,900))
     const block={type:'tool-call',id:'qa-'+hit[1]+'-'+step+'-'+rounds.size,name:step===0?'steward_panel_index':name,arguments:JSON.stringify(actual)}
     yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}
     yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:'tool-calls'}};return
   }
   const last=events.at(-1), label=last?.message?.content?.find(b=>b.type==='text')?.text
   let text=marker?'验收工具回合已结束。':'隔离验收：合成任务已收到，没有操作业务数据。'
   if(marker&&label)text=label
   yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 ctx.llm.registerAdapter(['planqa'],new Model())
 const file=path.join(home,'ids.json')
 if(seed){
  const ids=[]
  for(const role of ['owner','worker']){
   const {sessionId}=await ctl.create({cwd:home});ids.push(sessionId);const {agent}=await ctl.resolveAgent(sessionId);agent.model.select(pick)
   const done=new Promise(r=>{const d=ctx.on('session/event',(s,e)=>{if(s.id===sessionId&&e.type==='turn/end'){d();r()}})})
   await ctl.prompt({sessionId,requestId:'seed-'+role,mode:'queue',content:[{type:'text',text:'fixture seed '+role}]},new AbortController().signal);await done
   await ctl.rename({sessionId,title:role==='owner'?'Planning QA Owner':'Planning QA Worker'})
  }
  const [owner,worker]=ids
  await ledger.mutate(s=>{
    s.settings.stewardId=owner;s.watch[worker]={sessionId:worker,alias:'隔离汇总对象'}
    s.digest.manualSummaryJob={id:'S-qa-pass',owner,status:'done',stage:'complete',delivery:'sent',at:Date.now(),count:1}
    s.digest.summary={privateFixture:'QA_SECRET_CONTENT_MUST_NOT_BE_PRINTED'}
    s.jobs.push({id:'PL-qa-other',sessionId:worker,at:Date.now()+3600000,text:'QA_OTHER_PLAN_MUST_NOT_BE_PRINTED',status:'planned'},
      {id:'PL-qa-run',sessionId:owner,at:Date.now()+7200000,text:'合成验收：运行青纸支线，仅产生一条隔离会话回复。',status:'planned'},
      {id:'PL-qa-orch',sessionId:owner,at:Date.now()+10800000,text:'合成验收：统筹运行青纸支线，只检查本轮是否拥有调度授权。',status:'planned'})
  })
  await fs.writeFile(file,JSON.stringify(ids));console.log('PLAN_QA_SEEDED')
 }else{
  const [id]=JSON.parse(await fs.readFile(file,'utf8'));const {agent}=await ctl.resolveAgent(id);agent.model.select(pick);await ctl.rename({sessionId:id,title:'Planning QA Owner'})
  ctx.on('session/event',(s,e)=>{
    if(s.id!==id)return
    if(e.type==='tool/result'){events.push(e.data);console.log('PLAN_QA_TOOL '+JSON.stringify(e.data).slice(0,4000))}
    if(e.type.startsWith('approval/'))console.log('PLAN_QA_APPROVAL '+e.type)
    if(e.type==='user/message'&&['PL-qa-run','PL-qa-orch'].includes(e.data?.source?.rpcId))console.log('PLAN_QA_SCHEDULED_USER_EVENT '+e.data.source.rpcId)
    if(e.type==='turn/end')console.log('PLAN_QA_TURN_END')
  })
  console.log('PLAN_QA_READY')
 }
}
await fs.mkdir(fixture,{recursive:true});await fs.symlink(path.resolve(repo),path.join(local,'dsh-steward'),'junction')
await out(path.join(fixture,'package.json'),{name:'@local/qa',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.yml'}}})
await fs.writeFile(path.join(fixture,'fixture.yml'),"- insert:\n    - id: planning-qa\n      name: '@local/qa'\n")
await fs.writeFile(path.join(fixture,'index.js'),[
 "import {LlmAdapter} from "+JSON.stringify(pathToFileURL(path.join(dsh,'dsh-llm','lib','index.js')).href),
 "import {createLedger} from '../dsh-steward/dsh-steward/lib/ledger.js'",
 "import fs from 'node:fs/promises';import path from 'node:path'",
 "export const name='planning-qa',inject=['sessionController','llm','agents']",
 'const native='+String(native),
 "export function apply(ctx){ctx.effect(()=>{const t=setTimeout(()=>native(ctx,{LlmAdapter,createLedger,fs,path}).catch(e=>console.log('PLAN_QA_ERROR '+String(e.message))),750);return ()=>clearTimeout(t)})}"
].join('\n'))
const begin=async seed=>{
 await out(path.join(profile,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',...seed?[]:['@local/dsh-steward'],'@local/qa']}}})
 return start(app,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{...process.env,ELECTRON_RUN_AS_NODE:'1',DSH_HOME:home,PLAN_SEED:seed?'1':'0',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'})
}
let host,browser,ws,ev,snap
try{
 host=await begin(true);await until(()=>host.output().includes('PLAN_QA_SEEDED'),'seed');await stop(host.child)
 const [owner]=JSON.parse(await fs.readFile(path.join(home,'ids.json'),'utf8'))
 host=await begin(false);await until(()=>host.output().includes('PLAN_QA_READY'),'fixture readiness')
 const url=await until(()=>[...host.output().matchAll(/http:\/\/127\.0\.0\.1:\d+[^\s\x1b]*/g)].map(m=>m[0]).find(u=>u.includes('?')),'local authenticated owner URL')
 const prof=path.join(home,'chromium')
 browser=start(chrome,['--headless','--disable-gpu','--disable-sync','--disable-background-networking','--no-first-run','--disable-extensions','--lang=zh-CN','--window-size=1420,960','--force-device-scale-factor=1','--remote-debugging-port=0','--user-data-dir='+prof,'about:blank'],process.env)
 const port=await until(()=>fs.readFile(path.join(prof,'DevToolsActivePort'),'utf8').then(x=>x.split(/\r?\n/)[0],()=>null),'isolated Chrome')
 const tab=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page')
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})})
 const waiting=new Map();let id=0
 ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(waiting.has(m.id)){const cb=waiting.get(m.id);waiting.delete(m.id);m.error?cb[1](Error(m.error.message)):cb[0](m.result)}})
 const cdp=(method,params={})=>new Promise((r,j)=>{const k=++id;waiting.set(k,[r,j]);ws.send(JSON.stringify({id:k,method,params}))})
 ev=async expression=>{const x=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(x.exceptionDetails)throw Error('Browser failed: '+x.exceptionDetails.text);return x.result.value}
 snap=async name=>{const b=await cdp('Page.captureScreenshot');await fs.writeFile(path.join(home,name+'.png'),Buffer.from(b.data,'base64'))}
 await cdp('Page.navigate',{url})
 const find=String(function(){return [...document.querySelectorAll('button')].find(b=>/总管家|steward/i.test([b.getAttribute('aria-label'),b.title,b.textContent].join(' ')))})
 const init=async()=>until(()=>ev('(()=>{const dialog=document.querySelector("[role=dialog]");if(dialog){[...dialog.querySelectorAll("button")].find(b=>/继续|Continue|Skip|跳过/.test(b.textContent)&&!b.disabled)?.click()}return Boolean(('+find+')())})()'),'DSH UI')
 await init()
 const selectOwner=async()=>until(()=>ev('(()=>{const all=[...document.querySelectorAll("button,[role=button],a")];const welcome=all.find(b=>b.innerText.trim()==="继续"||b.innerText.trim()==="Continue");if(welcome){welcome.click();return false}const node=[...document.querySelectorAll("body *")].find(b=>b.children.length===0&&b.textContent.trim()==="Planning QA Owner")||all.find(b=>b.title==="Planning QA Owner");if(node){node.click();return true}const folder=[...document.querySelectorAll("[aria-expanded=false]")].find(b=>b.textContent.includes("未分组")||b.getAttribute("aria-label")?.includes("未分组"));if(folder)folder.click();const text=[...document.querySelectorAll("span")].find(b=>b.textContent.trim()==="未分组");if(!folder&&!document.body.innerText.includes("Planning QA Owner"))text?.click();return false})()'),'select native owner session')
 await selectOwner()
 const op=async(name,body)=>ev("fetch('/api/steward',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify("+JSON.stringify({op:name,body})+")}).then(r=>r.json())")
 const notes=()=>host.output().split(/\r?\n/).filter(l=>l.includes('PLAN_QA_'))
 const selectButton=async (rx,click=true)=>ev('(()=>{const b=[...document.querySelectorAll("button")].find(b=>b.checkVisibility()&&!b.disabled&&('+rx+').test(b.innerText.trim()));if(b&&'+click+')b.click();return !!b})()')
 const readJobs=async()=>{const x=await op('snapshot',{});assert.equal(x.ok,true);return x.value.jobs}
 const run=async marker=>{
   const ended=notes().filter(s=>s.includes('PLAN_QA_TURN_END')).length
   const call=await op('owner.ask',{sessionId:owner,text:'请按隔离验收指令检索总管家目录并执行操作：PLAN-QA-'+marker})
   assert.equal(call.ok,true,JSON.stringify(call))
   return async()=>{await until(()=>notes().filter(s=>s.includes('PLAN_QA_TURN_END')).length>ended,'real turn '+marker);await pause(300)}
 }
 const has=rx=>ev('('+rx+').test(document.body.innerText)')
 const visual=async (rx,name)=>{
   await until(()=>has(rx),'visible UI '+name,10000)
   await snap(name)
 }
 const receiptBefore=await op('summary.status',{})
 assert.equal(receiptBefore.value.id,'S-qa-pass')
 assert.equal(receiptBefore.value.delivery,'sent') 
 const sum=await run('SUMMARY-1');await sum()
 assert.ok(notes().some(x=>x.includes('最近后台汇总：S-qa-pass · 已完成')&&x.includes('未重跑')),notes().at(-2))
 // The real DSH may collapse tool outputs. Open the matching detail if it exists.
 // Offline adapter repeats the exact real tool output for the owner to see in native chat.
 await visual(/最近后台汇总：S-qa-pass · 已完成 · 投递 sent。未重跑。/,'summary-actual-01')
 const missing=await run('MISS-2');await missing()
 assert.ok(notes().some(x=>x.includes('当前主管家没有匹配的最近汇总回执')))
 assert.deepEqual(await op('summary.status',{}),receiptBefore)
 assert.ok(!notes().some(x=>x.includes('QA_SECRET_CONTENT_MUST_NOT_BE_PRINTED')))
 console.log('SUMMARY_EXACT_ID_MISSING_ID_NO_REQUEUE_PASS')
 const when=Date.now()+3600000
 const add=await run('ADD-'+when)
 await until(()=>has(/允许一次|仅本次|Allow once|仅限本次|Allow this time/i),'owner approval: add')
 assert.ok(!(await readJobs()).some(j=>j.text.includes('青纸日程')))
 await snap('plan-actual-01-owner-approval')
 assert.ok(await selectButton(/^(Allow once|Allow this time|允许一次|仅本次|仅限本次|允许本次|同意一次)$/i))
 await add()
 const j=(await readJobs()).find(j=>j.text.includes('青纸日程'))
 assert.ok(j?.status==='planned',JSON.stringify(j))
 assert.ok(notes().some(x=>x.includes('日程已读回')&&x.includes(j.id)))
 const dup=await run('DUP-'+when);await dup()
 assert.equal((await readJobs()).filter(x=>x.text.includes('青纸日程')).length,1)
 assert.ok(notes().some(x=>x.includes('已处理过，未重复操作')))
 const list=await run('LIST-3');await list()
 assert.ok(notes().some(x=>x.includes('待执行排班')&&x.includes(j.id)&&x.includes('青纸日程')))
 assert.ok(!notes().some(x=>x.includes('QA_OTHER_PLAN_MUST_NOT_BE_PRINTED')))
 const deny=await run('DENY-'+j.id)
 await until(()=>selectButton(/^(Deny|Reject|拒绝|不允许|拒绝此次)$/i,false),'owner denial of immediate planned task')
 await snap('plan-actual-02-run-owner-preview')
 assert.ok(await selectButton(/^(Deny|Reject|拒绝|不允许|拒绝此次)$/i));await deny()
 assert.equal((await readJobs()).find(row=>row.id===j.id)?.status,'planned')
 await ev('('+find+')().click()')
 await until(()=>selectButton(/^日程$/),'real schedule UI')
 await until(()=>ev('[...document.querySelectorAll(".stw-job[data-status=planned]")].some(e=>e.checkVisibility()&&e.innerText.includes("青纸日程")&&e.innerText.includes("取消排班")&&e.innerText.includes("现在执行"))'),'actual schedule card')
 await ev('[...document.querySelectorAll(".stw-job[data-status=planned]")].find(e=>e.checkVisibility()&&e.innerText.includes("青纸日程"))?.scrollIntoView({block:"center"})');await pause(900);await snap('plan-actual-03-schedule-list')
 // The DSH conversation, not the plugin panel, hosts approval controls.
 await selectOwner()
 const cancel=await run('CANCEL-'+j.id)
 await until(()=>has(/允许一次|仅本次|Allow once|仅限本次|Allow this time/i),'owner approval: cancel')
 await snap('plan-actual-04-cancel-owner-preview')
 assert.ok(await selectButton(/^(Allow once|Allow this time|允许一次|仅本次|仅限本次|允许本次|同意一次)$/i));await cancel()
 assert.equal((await readJobs()).find(row=>row.id===j.id)?.status,'cancelled')
 await ev('('+find+')().click()')
 await until(()=>selectButton(/^日程$/),'real schedule UI after cancel')
 await until(()=>selectButton(/^时间线/),'show timeline')
 const history=await until(()=>ev('(()=>{const e=[...document.querySelectorAll(".stw-job[data-status=cancelled]")].find(e=>e.checkVisibility()&&e.innerText.includes("青纸日程"));if(!e)return null;e.scrollIntoView({block:"center"});return e.innerText})()'),'timeline cancelled job')
 await pause(900);await snap('plan-actual-05-history-cancelled')
 assert.match(history??'',/已取消/)
 console.log('PLAN_OWNER_UI_ALLOW_ADD_DUP_LIST_DENY_RUN_CANCEL_PASS')
 await selectOwner()
 const execute=await run('RUN-PL-qa-run')
 await until(()=>selectButton(/^(Allow once|Allow this time|允许一次|仅本次|仅限本次|允许本次|同意一次)$/i,false),'owner approval: scheduled run')
 assert.equal((await readJobs()).find(row=>row.id==='PL-qa-run')?.status,'planned')
 await snap('plan-actual-06-approved-run-preview')
 assert.ok(await selectButton(/^(Allow once|Allow this time|允许一次|仅本次|仅限本次|允许本次|同意一次)$/i));await execute()
 await until(()=>notes().some(x=>x.includes('PLAN_QA_SCHEDULED_USER_EVENT PL-qa-run')),'actual owner turn for accepted run')
 await until(async()=>(await readJobs()).find(row=>row.id==='PL-qa-run')?.status==='done','scheduled job actual completion')
 assert.equal(notes().filter(x=>x.includes('PLAN_QA_SCHEDULED_USER_EVENT PL-qa-run')).length,1)
 await ev('('+find+')().click()')
 await until(()=>selectButton(/^日程$/),'real schedule UI after run')
 await until(()=>selectButton(/^时间线/),'show timeline after run')
 const finished=await until(()=>ev('(()=>{const e=[...document.querySelectorAll(".stw-job[data-status=done]")].find(e=>e.checkVisibility()&&e.querySelector("strong")?.innerText.includes("运行青纸支线"));if(!e)return null;e.scrollIntoView({block:"center"});return e.innerText})()'),'timeline completed job')
 assert.match(finished,/已结束/);await pause(900);await snap('plan-actual-07-history-completed')
 console.log('PLAN_OWNER_UI_ALLOW_RUN_ONCE_AND_FINISH_PASS')
 const orch=await op('supervisor.orchestration',{action:'configure',enabled:true});assert.ok(orch.ok&&orch.value.enabled&&orch.value.supported,JSON.stringify(orch))
 await until(()=>selectButton(/^排班表/),'schedule in verified orchestration mode')
 const getOrchCard=String(function(){return [...document.querySelectorAll('.stw-job[data-status=planned]')].find(e=>e.checkVisibility()&&e.querySelector('strong')?.innerText.includes('统筹运行青纸支线'))})
 await until(()=>ev('(()=>{const n=('+getOrchCard+')();if(n)n.scrollIntoView({block:"center"});return !!n})()'),'scheduled model task in guarded mode');await pause(700);await snap('plan-actual-08-orchestrated-hold')
 assert.ok(await ev('(()=>{const b=[...('+getOrchCard+')().querySelectorAll("button")].find(b=>b.checkVisibility()&&!b.disabled&&b.innerText.trim()==="现在执行");if(b)b.click();return !!b})()'))
 await until(()=>notes().some(x=>x.includes('PLAN_QA_SCHEDULED_USER_EVENT PL-qa-orch')),'approved guarded schedule receives one exact owner turn')
 await until(async()=>(await readJobs()).find(row=>row.id==='PL-qa-orch')?.status==='done','guarded schedule completes')
 assert.equal(notes().filter(x=>x.includes('PLAN_QA_SCHEDULED_USER_EVENT PL-qa-orch')).length,1)
 await until(()=>selectButton(/^时间线/),'view guarded timeline')
 await until(()=>ev('(()=>{const e=[...document.querySelectorAll(".stw-job[data-status=done]")].find(e=>e.checkVisibility()&&e.querySelector("strong")?.innerText.includes("统筹运行青纸支线"));if(!e)return false;e.scrollIntoView({block:"center"});return e.innerText.includes("已结束")})()'),'guarded schedule actual completed card')
 await pause(700);await snap('plan-actual-09-orchestrated-history')
 console.log('PLAN_GUARDED_HOST_AUTHORIZED_ONCE_AND_VISIBLE_PASS')
 const probe=notes().find(x=>x.includes('qa-guarded-probe'))
 if(probe){assert.match(probe,/无此任务/);console.log('PLAN_GUARDED_PROBE_MISSING_TASK_REFUSED_PASS')}
 else console.log('PLAN_GUARDED_PROBE_ADAPTER_NOT_TRIGGERED (independent of real UI and persisted task checks)')
}catch(e){
 if(ev)console.log('VISIBLE '+await ev('document.body.innerText.slice(0,6000)').catch(()=>''));if(snap)await snap('failure').catch(()=>{})
 throw e
}finally{
 const relevant=(host?.output()??'').split(/\r?\n/).filter(l=>l.includes('PLAN_QA_'))
 await fs.writeFile(path.join(home,'sanitized-native-events.log'),relevant.join('\n'))
 for(const line of relevant)console.log(line)
 ws?.close();await stop(browser?.child);await stop(host?.child)
}

