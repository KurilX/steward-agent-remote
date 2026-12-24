// Run with the installed, offline official DSH. Each baseline/candidate gets its own
// temporary profile, two host process starts, real durable sessions and tool guards.
// Only the model is deterministic; no external Feishu request, production data or keys.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
import {pathToFileURL} from 'node:url'
const [app,base]=process.argv.slice(2)
if(!app)throw Error('Usage: node tests/official-cold-dispatch.mjs <DeepSeek Harness.exe> [baseline tree]')
const pkg=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai')
const cli=path.join(pkg,'dsh-desktop-host','lib','cli.js')
const adapter=pathToFileURL(path.join(pkg,'dsh-llm','lib','index.js')).href
const marker='COLD_HELPER_RESULT '
async function exercise(ctx,{LlmAdapter,createLedger,createOrchestration,createTools,createOps,fs,path,assert}){
 const home=process.env.DSH_HOME,seed=process.env.COLD_PHASE==='seed',controller=ctx.sessionController,ledger=createLedger()
 const sleep=ms=>new Promise(r=>setTimeout(r,ms))
 const until=async fn=>{for(let i=0;i<300;i++){const x=fn();if(x)return x;await sleep(35)}throw Error('Fixture condition timed out')}
 let called=false,delegations=0,helperMessages=0,statusBefore
 class LocalModel extends LlmAdapter{
   async listModels(){return [{id:'local',name:'Local fixture'}]}
   async *stream(opts){
     if(!seed&&!called&&JSON.stringify(opts.messages).includes('唯一验收任务')){
       called=true;delegations++
       const block={type:'tool-call',id:'local-delegate',name:'steward_orchestrate',arguments:JSON.stringify({action:'delegate',goal:'核对离线示例'})}
       yield {type:'block-start',index:0,blockType:'tool-call'}
       yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}
       yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:'tool-calls'}};return
     }
     yield {type:'block-start',index:0,blockType:'text'}
     yield {type:'text-delta',index:0,text:'核对完成'}
     yield {type:'block-end',index:0,block:{type:'text',text:'核对完成'}}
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
     await fs.writeFile(file,JSON.stringify(ids));await sleep(300);return {seeded:2}
   }
   const [owner,helper]=JSON.parse(await fs.readFile(file,'utf8')),getCtx=()=>ctx
   assert.equal(ctx.agents.get(helper),undefined)
   const item=(await controller.list({},new AbortController().signal)).items.find(i=>i.sessionId===helper)
   statusBefore={agentAvailable:item?.agentAvailable,running:item?.running,cwdMatches:item?.cwd===home}
   assert.deepEqual(statusBefore,{agentAvailable:false,running:false,cwdMatches:true})
   await controller.resolveAgent(owner)
   await ledger.mutate(s=>{s.settings.stewardId=owner;s.watch[helper]={sessionId:helper,alias:'离线助手',tag:'管家助手'}})
   const orch=createOrchestration({getCtx,ledger}),stop=orch.start()
   createTools({getCtx,ledger,getStewardId:()=>owner,orchestration:orch})
   const ops=createOps({getCtx,ledger,getStewardId:()=>owner,requests:new Map(),orchestration:orch})
   const off=ctx.on('session/event',(s,e)=>{
     if(s.id===helper&&e.type==='user/message'&&e.data?.source?.rpcId?.startsWith('steward-work-'))helperMessages++
     void Promise.resolve(orch.event(s,e)).catch(()=>{})
   })
   try{
     const config=await ops.handle('supervisor.orchestration',{action:'configure',enabled:true},{ownerHttp:true})
     assert.equal(config.value?.enabled,true,JSON.stringify(config))
     const sent=await ops.handle('owner.ask',{sessionId:owner,text:'交给 离线助手 核对唯一验收任务',requestId:'official-owner'},{ownerHttp:true})
     assert.equal(sent.ok,true)
     await until(()=>['returned','ended','waiting','refused','unknown'].includes(orch.view().jobs[0]?.status))
     const j=orch.view().jobs[0],logical=ledger.snapshot().longQueries
     assert.equal(delegations,1)
     return {coldBefore:statusBefore.agentAvailable===false,dispatchEnabled:config.value.enabled,status:j.status,reasonCode:logical[0]?.reasonCode||null,helperMessages,records:logical.length,helperIsLive:!!ctx.agents.get(helper)}
   }finally{off();stop()}
 }finally{offModel()}
}
const source=[
 'import assert from "node:assert/strict";import fs from "node:fs/promises";import path from "node:path";',
 'import {LlmAdapter} from '+JSON.stringify(adapter),
 ...[['ledger','createLedger'],['orchestration','createOrchestration'],['tools','createTools'],['route','createOps']].map(([f,n])=>'import {'+n+'} from "../steward/dsh-steward/lib/'+f+'.js"'),
 'export const name="coldhelperfixture";export const inject=["agents","tools","llm","sessionController","workingDirectory","sessionQuery"];',
 'export function apply(ctx){ctx.effect(()=>{setTimeout(()=>('+exercise.toString()+')(ctx,{LlmAdapter,createLedger,createOrchestration,createTools,createOps,fs,path,assert}).then(p=>console.log("COLD_HELPER_RESULT "+JSON.stringify(p)),e=>console.log("COLD_HELPER_RESULT "+JSON.stringify({error:String(e.stack).slice(0,1000)}))),450);return ()=>{};})}'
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
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-cold-dispatch-')),prof=path.join(home,'profiles','web'),local=path.join(prof,'node_modules','@local'),f=path.join(local,'cold-helper')
 await fs.mkdir(f,{recursive:true});await fs.symlink(path.resolve(tree),path.join(local,'steward'),'junction')
 const json=(p,v)=>fs.writeFile(p,JSON.stringify(v))
 await json(path.join(prof,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@local/cold-helper']}}})
 await json(path.join(f,'package.json'),{name:'@local/cold-helper',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./host.yml'}}})
 await fs.writeFile(path.join(f,'host.yml'),"- insert:\n    - id: cold-helper\n      name: '@local/cold-helper'\n")
 await fs.writeFile(path.join(f,'index.js'),source)
 const seed=await start(home,'seed');assert.equal(seed.seeded,2,seed.error)
 const r=await start(home,'test');assert.ok(!r.error,r.error);return r
}
if(base){const old=await run(base);console.log('baseline',old);assert.equal(old.status,'waiting');assert.equal(old.helperMessages,0)}
const fixed=await run(process.cwd());console.log('candidate',fixed)
assert.equal(fixed.status,'returned');assert.equal(fixed.helperMessages,1);assert.equal(fixed.records,1);assert.equal(fixed.helperIsLive,true)
