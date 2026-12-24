// Run with the installed, offline official DSH. Each baseline/candidate gets its own
// temporary profile, two host process starts, real durable sessions and tool guards.
// Only the model is deterministic; no external Feishu request, production data or keys.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
import {pathToFileURL} from 'node:url'
const [app,...options]=process.argv.slice(2)
const withWorklog=options.includes('--with-worklog'),base=options.find(a=>a!=='--with-worklog')
if(!app||base&&withWorklog)throw Error('Usage: node tests/official-feishu-first-dispatch.mjs <DeepSeek Harness.exe> [baseline tree | --with-worklog]')
const pkg=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai')
const cli=path.join(pkg,'dsh-desktop-host','lib','cli.js')
const adapter=pathToFileURL(path.join(pkg,'dsh-llm','lib','index.js')).href
const marker='FIRST_FEISHU_RESULT '
async function exercise(ctx,{LlmAdapter,createLedger,createOrchestration,createTools,createOps,createFeishuGateway,createWorklog,fs,path,assert}){
 const home=process.env.DSH_HOME,seed=process.env.COLD_PHASE==='seed',controller=ctx.sessionController,ledger=createLedger()
 const sleep=ms=>new Promise(r=>setTimeout(r,ms))
 const until=async fn=>{for(let i=0;i<300;i++){const x=fn();if(x)return x;await sleep(35)}throw Error('Fixture condition timed out')}
 const dm='oc_first_dispatch_fixture',openId='ou_first_dispatch_fixture',appId='cli_0123456789abcdef'
 const sentinel='QA-FEISHU-FIRST-DISPATCH-OK', helperName='管家助手 · Receipt-QA', instruction='交给 '+helperName+' 核对唯一验收任务，然后由助手只回 '+sentinel
 const brief='不读写文件，只回复 '+sentinel, fromOwner='本轮只做文字验证，不读取文件。', stale='助手已经开始执行任务。'
 let called=false,delegations=0,helperMessages=0,ownerMessages=0,coldBefore=false
 const outputs=[],workerInputs=[],toolResults=[];let hooks={}
 const asText=x=>JSON.stringify(x??null)
 class LocalModel extends LlmAdapter{
   async listModels(){return [{id:'local',name:'Local fixture'}]}
   async *stream(opts){
     const input=asText(opts.messages)
     if(!seed&&!called&&input.includes('唯一验收任务')){
       called=true;delegations++
       const block={type:'tool-call',id:'local-delegate',name:'steward_orchestrate',arguments:JSON.stringify({action:'delegate',goal:brief})}
       yield {type:'block-start',index:0,blockType:'tool-call'}
       yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}
       yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:'tool-calls'}};return
     }
     const worker=!seed&&input.includes('任务正文：')&&input.includes(brief)
     if(worker)workerInputs.push(input)
     const text=seed?'Seed':worker?sentinel:stale+fromOwner
     yield {type:'block-start',index:0,blockType:'text'}
     yield {type:'text-delta',index:0,text}
     yield {type:'block-end',index:0,block:{type:'text',text}}
     yield {type:'finish',reason:{kind:'stop'}}
   }
 }
 const offModel=ctx.llm.registerAdapter(['coldhelperfixture'],new LocalModel())
 try{
   const file=path.join(home,'test-ids.json')
   if(seed){
     const ids=[]
     for(const role of ['owner','helper']){
       const {sessionId}=await controller.create({cwd:home})
       const {agent}=await controller.resolveAgent(sessionId);agent.model.select({provider:'coldhelperfixture',model:'local'})
       const done=new Promise(r=>{const off=ctx.on('session/event',(s,e)=>{if(s.id===sessionId&&e.type==='turn/end'){off();r(e.data.reason?.kind)}})})
       await controller.prompt({sessionId,requestId:'seed-'+role,mode:'queue',content:[{type:'text',text:'offline seed'}]},new AbortController().signal)
       assert.equal(await done,'completed');ids.push(sessionId)
     }
     const [owner,helper]=ids
     await ledger.mutate(s=>{s.settings.stewardId=owner;s.settings.feishu={enabled:true,appId,boundOpenId:openId,boundChatId:dm,boundAt:15};s.watch[helper]={sessionId:helper,alias:helperName,tag:'管家助手'}})
     const orch=createOrchestration({getCtx:()=>ctx,ledger}),stop=orch.start()
     try{const config=await orch.configure(true);assert.equal(config.enabled,true)}finally{stop()}
     await fs.writeFile(file,JSON.stringify(ids));await sleep(300);return {seeded:2}
   }
   const [owner,helper]=JSON.parse(await fs.readFile(file,'utf8')),getCtx=()=>ctx
   assert.equal(ctx.agents.get(owner),undefined)
   assert.equal(ctx.agents.get(helper),undefined)
   const item=(await controller.list({},new AbortController().signal)).items.find(i=>i.sessionId===helper)
   coldBefore=item?.agentAvailable===false&&item.running===false&&item.cwd===home
   assert.equal(coldBefore,true)
   const creds={readRecord:async()=>({kind:'grant',payload:{appSecret:'fixture-only'}})}
   const wrapped={get:k=>k==='credentials'?creds:ctx.get(k),tools:ctx.tools}
   let gateway
   let weeklyModelCalls=0
   const worklog=createWorklog?.({getCtx:()=>wrapped,ledger,getStewardId:()=>owner,model:async()=>{
     weeklyModelCalls++;throw Error('Verbatim worklog must not call the model')
   }})
   const orch=createOrchestration({getCtx:()=>wrapped,ledger,send:(...args)=>gateway.notifyOrchestration(...args)}),stop=orch.start()
   createTools({getCtx,ledger,getStewardId:()=>owner,orchestration:orch})
   class Client {
     async request(){return {bot:{open_id:'ou_synthetic_robot'}}}
     im={message:{create:async p=>{outputs.push(p);return {code:0,data:{message_id:'fixture-out-'+outputs.length}}}},
       messageReaction:{create:async()=>({code:0,data:{reaction_id:'fixture-react'}})}}
   }
   class WSClient {constructor(p){this.p=p}async start(){this.p.onReady?.()}getConnectionStatus(){return {state:'connected'}} close(){}}
   class EventDispatcher {register(v){hooks=v;return this}}
   let ops
   gateway=createFeishuGateway({getCtx:()=>wrapped,ledger,getStewardId:()=>owner,orchestration:orch,worklog,
    loadSdk:()=>({Client,WSClient,EventDispatcher,LoggerLevel:{error:1}}),handle:(...args)=>ops.handle(...args)})
   ops=createOps({getCtx:()=>wrapped,ledger,getStewardId:()=>owner,requests:new Map(),orchestration:orch,feishu:gateway,worklog})
   const off=ctx.on('session/event',(s,e)=>{
     if(s.id===helper&&e.type==='user/message'&&e.data?.source?.rpcId?.startsWith('steward-work-'))helperMessages++
     if(s.id===owner&&e.type==='user/message'&&e.data?.source?.rpcId==='steward-feishu-fixture-first')ownerMessages++
     if(s.id===owner&&['tool/result','tool/result-message'].includes(e.type))toolResults.push(asText(e.data))
     void Promise.resolve(orch.event(s,e)).catch(()=>{})
     gateway.onSessionEvent(s,e)
   })
   try{
     await gateway.connect()
     const config=orch.view()
     assert.equal(config.enabled,true);assert.equal(config.supported,false)
     assert.equal(ctx.agents.get(owner),undefined);assert.equal(ctx.agents.get(helper),undefined)
     const inbound=(id,who=openId,chat=dm,type='p2p',text=instruction)=>hooks['im.message.receive_v1']({sender:{sender_type:'user',sender_id:{open_id:who}},
      message:{message_id:id,chat_id:chat,chat_type:type,message_type:'text',content:JSON.stringify({text})}})
     await inbound('bad-sender','ou_other')
     assert.equal(ctx.agents.get(owner),undefined)
     let weekly
     if(worklog){
       const week='2030-01-07'
       const body='  第一行：仅合成内容。\n第二行：先保留分类、标签与折行。\n\n第三行：<QA> **原样** | @_user_87。\n第四行：Iori-QA 和\u00a0空白。\n第五行：END-WEEKLY-COLD  \n'
       const text='本周记录 '+week+'：帮我加一条，分类：下一步\n正文逐字记录：\n'+body
       const post=(id,content)=>inbound(id,openId,dm,'p2p',content)
       const decode=p=>JSON.parse(p.data.content||'{}')
       const resultSince=(start,re)=>until(()=>outputs.slice(start).find(p=>p.data.receive_id===dm&&re.test(decode(p).text||'')))
       const read=async()=>{
         const r=await ops.handle('worklog.get',{key:week},{ownerHttp:true})
         assert.equal(r.ok,true);return r.value
       }
       async function propose(id,content){
         const start=outputs.length
         await post(id,content)
         const wire=await until(()=>outputs.slice(start).find(p=>p.data.receive_id===dm&&decode(p).header?.title?.content==='本周工作 · 待确认'))
         const card=decode(wire), exact=card.elements.find(x=>x.text?.content===body)
         assert.equal(exact?.text?.tag,'plain_text')
         const [apply,reject]=card.elements.filter(x=>x.tag==='action').flatMap(x=>x.actions)
         assert.deepEqual([apply.text.content,reject.text.content],['确认写入','放弃提案'])
         return {apply,reject}
       }
       const click=(b,chat=dm)=>hooks['card.action.trigger']({operator:{open_id:openId},context:{open_chat_id:chat},action:{value:b.value}})
       const reject=await propose('weekly-reject',text)
       assert.equal((await read()).revision,0)
       let start=outputs.length
       await click(reject.reject);await resultSince(start,/已放弃/)
       start=outputs.length
       await click(reject.apply);await resultSince(start,/不再可确认|已经处理/)
       assert.equal((await read()).revision,0)
       const accept=await propose('weekly-accept',text)
       await click(accept.apply,'oc_scope_fixture_wrong')
       assert.equal((await read()).revision,0)
       start=outputs.length
       await click(accept.apply);await resultSince(start,/已写入本周工作记录/)
       start=outputs.length
       await click(accept.apply);await resultSince(start,/没有重复操作/)
       const result=await read()
       assert.equal(result.revision,1);assert.equal(result.entries.length,1)
       assert.equal(result.entries[0].section,'next');assert.equal(result.entries[0].text,body)
       await post('weekly-view','本周记录 '+week+'：查看')
       await until(()=>outputs.find(p=>p.data.receive_id===dm&&decode(p).header?.title?.content==='本周工作 · 记录'&&decode(p).elements.some(x=>x.text?.content===body)))
       assert.equal(weeklyModelCalls,0)
       assert.equal(ctx.agents.get(owner),undefined);assert.equal(ctx.agents.get(helper),undefined)
       assert.equal(orch.view().jobs.length,0)
       weekly={verbatim:true,onlyOneWrite:true,declineAndOldCard:true,coldSurvived:true,models:weeklyModelCalls}
     }
     await inbound('fixture-first') // owner sends the first genuine conversation request just once
     await until(()=>outputs.find(p=>asText(p.data).includes(fromOwner)))
     const receiptBody=p=>{const out=JSON.parse(p.data.content||'{}');return out.header?.title?.content==='系统任务回执 · 助手已回传'&&out.elements?.some(e=>e.text?.content==='助手回报：\n'+sentinel)}
     const blocked=toolResults.some(t=>t.includes('无法核实本轮所有者或工具守卫'))
     if(!blocked){
       if(typeof orch.deliverTaskReply==='function')assert.ok(outputs.every(p=>!asText(p.data).includes(stale)))
       await until(()=>orch.view().jobs.some(j=>j.status==='returned'))
       await until(()=>outputs.find(receiptBody))
     }
     // SDK duplicate callback is not a second user utterance and must not create a new turn/job.
     await inbound('fixture-first');await sleep(150)
     const [j]=ledger.snapshot().orchestrationJobs||[],logical=ledger.snapshot().longQueries||[]
     const echo=outputs.filter(receiptBody)
     const ownerEcho=outputs.filter(p=>asText(p.data).includes(fromOwner))
     assert.equal(delegations,1);assert.equal(ownerMessages,1)
     assert.ok(ownerEcho.every(p=>(p.data.receive_id===dm||p.data.receive_id===openId)&&!asText(p.data).includes(sentinel)))
     assert.ok(echo.every(p=>p.data.receive_id===openId||p.data.receive_id===dm))
     if(workerInputs.length)assert.ok(workerInputs.every(p=>p.includes(brief)&&!p.includes(instruction)))
     return {coldOwnerAndHelper:coldBefore,dispatchEnabled:config.enabled,status:j?.status||'no-task',blocked,helperMessages,ownerMessages,records:logical.length,echoes:echo.length,storedLiteral:j?.result===sentinel,...(weekly?{weekly}:{})}
   }finally{off();stop();gateway.dispose();worklog?.dispose()}
 }finally{offModel()}
}
const source=[
 'import assert from "node:assert/strict";import fs from "node:fs/promises";import path from "node:path";',
 'import {LlmAdapter} from '+JSON.stringify(adapter),
 ...[['ledger','createLedger'],['orchestration','createOrchestration'],['tools','createTools'],['route','createOps'],['feishu','createFeishuGateway'],...(withWorklog?[['worklog','createWorklog']]:[])].map(([f,n])=>'import {'+n+'} from "../steward/dsh-steward/lib/'+f+'.js"'),
 'export const name="coldhelperfixture";export const inject=["agents","tools","llm","sessionController","workingDirectory","sessionQuery"];',
 'export function apply(ctx){ctx.effect(()=>{setTimeout(()=>('+exercise.toString()+')(ctx,{LlmAdapter,createLedger,createOrchestration,createTools,createOps,createFeishuGateway,createWorklog:typeof createWorklog==="function"?createWorklog:undefined,fs,path,assert}).then(p=>console.log("FIRST_FEISHU_RESULT "+JSON.stringify(p)),e=>console.log("FIRST_FEISHU_RESULT "+JSON.stringify({error:String(e.stack).slice(0,1000)}))),450);return ()=>{};})}'
].join('\n')
async function start(home,phase){
 const child=spawn(app,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{cwd:home,env:{...process.env,DSH_HOME:home,COLD_PHASE:phase,ELECTRON_RUN_AS_NODE:'1',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'},stdio:['ignore','pipe','pipe'],windowsHide:true})
 let timer,out=''
 try{return await new Promise((resolve,reject)=>{
   const collect=data=>{out=(out+data.toString()).slice(-30000);const p=out.indexOf(marker),line=p>=0&&out.slice(p+marker.length).match(/^[^\r\n]+(?=\r?\n)/)?.[0];if(line){try{resolve(JSON.parse(line))}catch(e){reject(e)}}}
   child.stdout.on('data',collect);child.stderr.on('data',collect);child.once('error',reject)
   child.once('exit',code=>reject(Error('Official host exited '+code)));timer=setTimeout(()=>reject(Error('Official fixture timed out: '+out.split(/\r?\n/).filter(l=>/error|fail/i.test(l)).slice(-4).join(' ').replace(/token=\S+/gi,'[redacted]').slice(0,550))),40000)
 })}finally{clearTimeout(timer);if(child.exitCode===null&&child.signalCode===null){child.kill();await new Promise(r=>child.once('exit',r))}}
}
async function run(tree){
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-first-feishu-')),prof=path.join(home,'profiles','web'),local=path.join(prof,'node_modules','@local'),f=path.join(local,'cold-helper')
 await fs.mkdir(f,{recursive:true});await fs.symlink(path.resolve(tree),path.join(local,'steward'),'junction')
 const json=(p,v)=>fs.writeFile(p,JSON.stringify(v))
 await json(path.join(prof,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@local/cold-helper']}}})
 await json(path.join(f,'package.json'),{name:'@local/cold-helper',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./host.yml'}}})
 await fs.writeFile(path.join(f,'host.yml'),"- insert:\n    - id: cold-helper\n      name: '@local/cold-helper'\n")
 await fs.writeFile(path.join(f,'index.js'),source)
 const seed=await start(home,'seed');assert.equal(seed.seeded,2,seed.error)
 const r=await start(home,'test');assert.ok(!r.error,r.error);return r
}
if(base){const old=await run(base);console.log('baseline',old);assert.equal(old.status,'no-task');assert.equal(old.blocked,true);assert.equal(old.helperMessages,0)}
const fixed=await run(process.cwd());console.log('candidate',fixed)
assert.deepEqual(fixed,{coldOwnerAndHelper:true,dispatchEnabled:true,status:'returned',blocked:false,helperMessages:1,ownerMessages:1,records:1,echoes:1,storedLiteral:true,
 ...(withWorklog?{weekly:{verbatim:true,onlyOneWrite:true,declineAndOldCard:true,coldSurvived:true,models:0}}:{})})
