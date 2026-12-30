// Optional Windows integration: use the installed host's own compatibility gate,
// bundled agent loop, tool-free local adapter, private temporary workspace and
// session store. No production sessions, network model, reload or foreground UI.
// node tests/official-host-compat.mjs "<DeepSeek Harness.exe>"
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'

const exe=process.argv[2]
if(!exe || !path.isAbsolute(exe)) throw Error('Supply an absolute path to the installed DeepSeek Harness.exe')
const src=fileURLToPath(new URL('../',import.meta.url))
const packages=path.join(path.dirname(exe),'resources/app.asar/dsh/node_modules/@deepseek-ai')
const lib=(pkg)=>pathToFileURL(path.join(packages,pkg,'lib/index.js')).href
const cli=path.join(packages,'dsh-desktop-host/lib/cli.js')
const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-host-contract-'))
const profile=path.join(home,'profiles/web'), local=path.join(profile,'node_modules/@local')
const fixture=path.join(local,'compat-qa'),link=path.join(local,'dsh-steward')
const json=(p,v)=>fs.writeFile(p,JSON.stringify(v))
const wait=ms=>new Promise(r=>setTimeout(r,ms))

// This function is serialized into the isolated official host plugin.
async function run(ctx,{LlmAdapter,LlmError,compat,version,createLedger,fs,path}){
 const home=process.env.DSH_HOME, seed=process.env.COMPAT_SEED==='1'
 const provider='stewardcompatqa', selection={provider,model:'primary'}, target={provider,model:'spare'}
 const ledger=createLedger(),ctl=ctx.sessionController, idFile=path.join(home,'compat-id.json')
 const pause=ms=>new Promise(r=>setTimeout(r,ms))
 const marker='Offline steward compat zero-retry test'
 let attempts=0
 class Adapter extends LlmAdapter{
  async listModels(){return ['primary','spare'].map(id=>({provider,id,name:id}))}
  providerRetryPolicy(){return {mode:'normal',maxRetries:0,retryableCodes:['RATE_LIMIT'],initialDelayMs:0,maxDelayMs:1,jitterRatio:0}}
  async *stream(req){
   if(!req.purpose && req.sessionId && req.messages.some(m=>m.role==='user' && Array.isArray(m.content) && m.content.some(b=>b.type==='text' && b.text===marker))){attempts++;throw new LlmError('offline test limit','RATE_LIMIT')}
   yield {type:'block-start',index:0,blockType:'text'}
   yield {type:'text-delta',index:0,text:'offline'}
   yield {type:'block-end',index:0,block:{type:'text',text:'offline'}}
   yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 ctx.llm.registerAdapter([provider],new Adapter())
 const runtime=version()
 const manifest=JSON.parse(await fs.readFile(path.join(process.env.COMPAT_SOURCE,'package.json'),'utf8'))
 const sub=JSON.parse(await fs.readFile(path.join(process.env.COMPAT_SOURCE,'dsh-steward/package.json'),'utf8'))
 for(const m of [manifest,sub]){
  for(const v of ['0.3.0-rc.2','0.4.0-rc.2',runtime])if(compat(m,{},v)!==undefined)throw Error('supported version rejected '+v)
  for(const v of ['0.2.0','0.3.0-rc.1','0.4.0-rc.1','0.5.0','1.0.0'])if(!compat(m,{},v))throw Error('out-of-range version admitted '+v)
 }
 if(seed){
  const {sessionId}=await ctl.create({cwd:home}), found=await ctl.resolveAgent(sessionId)
  if(!found.agent)throw Error('seed resolve: '+found.error?.code)
  found.agent.model.select(selection)
  const done=new Promise(r=>{const off=ctx.on('session/event',(s,e)=>{if(s.id===sessionId&&e.type==='turn/end'){off();r()}})})
  await ctl.prompt({sessionId,mode:'queue',requestId:'seed-only',content:[{type:'text',text:'fixture seed'}]},new AbortController().signal);await done
  await ctl.rename({sessionId,title:'Isolated compatibility check'})
  await ledger.mutate(s=>{s.settings.stewardId=sessionId;s.settings.supervisorFallback={sessionId,...target}})
  await fs.writeFile(idFile,JSON.stringify(sessionId))
  return {runtime,seed:true}
 }
 const id=JSON.parse(await fs.readFile(idFile,'utf8'))
 const found=await ctl.resolveAgent(id)
 if(!found.agent)throw Error('reopen resolve: '+found.error?.code)
 found.agent.model.select(selection)
 const events=[], checks=[]
 for(const name of ['agent/request-error','agent/request-finish'])ctx.on(name,(v,next)=>{if(v.agent?.id===id)checks.push([name,v.reason?.kind,v.failure?.code||v.reason?.failure?.code,v.retryPolicy?.mode,v.retryPolicy?.maxRetries,v.turn,v.step,v.config?.provider||v.provider]);return next()})
 ctx.on('session/event',(session,e)=>{if(session.id===id){events.push(e.type);if(e.type==='turn/end')checks.push(['end',e.data.reason?.kind,e.data.reason?.error?.code]);}})
 const answer=await ctl.prompt({sessionId:id,mode:'queue',requestId:'compat-qa-only',content:[{type:'text',text:marker}]},new AbortController().signal)
 if(answer?.accepted===false)throw Error('fixture prompt not accepted')
 let receipt
 const started=Date.now()
 while(Date.now()-started<14000){
   const live=JSON.parse(await fs.readFile(path.join(home,'state/dsh-steward/ledger.json'),'utf8'))
   receipt=live.settings?.lastSupervisorFailover
   if(receipt?.sessionId===id && receipt.to===provider+'/spare')break
   await pause(120)
 }
 const projected=(await ctl.list({},new AbortController().signal)).items.find(s=>s.sessionId===id)?.projections?.values?.modelSelection?.next
 if(receipt?.sessionId!==id||receipt?.to!==provider+'/spare'||projected?.model!=='spare')throw Error('No confirmed private failover; attempts='+attempts+' events='+[...new Set(events)].join(',')+' projected='+projected?.model+' checks='+JSON.stringify(checks)+' catalog='+JSON.stringify((await ctx.get('modelController').catalog()).groups.filter(g=>g.id===provider).map(g=>g.models.map(m=>m.id))))
 return {runtime,seed:false,attempts,model:projected.model,turns:events.filter(t=>t==='turn/start').length,retries:events.filter(t=>t==='llm/retry').length}
}

async function launch(seed){
 await json(path.join(profile,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',...(seed?[]:['@local/dsh-steward']),'@local/compat-qa']}}})
 const child=spawn(exe,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{cwd:home,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,DSH_HOME:home,COMPAT_SOURCE:src,COMPAT_SEED:seed?'1':'0',ELECTRON_RUN_AS_NODE:'1',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'}})
 let timer
 try{return await new Promise((res,rej)=>{
  let out='';const collect=b=>{out=(out+b).slice(-32768);const m=out.match(/COMPAT_QA_RESULT (\{[^\r\n]+\})\r?\n/);if(m){try{const r=JSON.parse(m[1]);r.error?rej(Error(r.error)):res(r)}catch(e){rej(e)}}}
  child.stdout.on('data',collect);child.stderr.on('data',collect);child.on('error',rej);child.once('exit',n=>rej(Error('fixture host exited '+n)));timer=setTimeout(()=>rej(Error('fixture host timed out')),30000)
 })}finally{clearTimeout(timer);if(child.exitCode===null&&child.signalCode===null){const closed=new Promise(r=>child.once('exit',r));child.kill();await Promise.race([closed,wait(1200)])}}
}
try{
 await fs.mkdir(fixture,{recursive:true});await fs.symlink(src,link,'junction')
 await json(path.join(fixture,'package.json'),{name:'@local/compat-qa',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.yml'}}})
 await fs.writeFile(path.join(fixture,'fixture.yml'),"- insert:\n    - id: compat-qa\n      name: '@local/compat-qa'\n")
 await fs.writeFile(path.join(fixture,'index.js'),[
  'import {LlmAdapter,LlmError} from '+JSON.stringify(lib('dsh-llm')),
  'import {evaluatePluginCompatibility as compat,getDshRuntimeVersion as version} from '+JSON.stringify(lib('dsh-app-boot')),
  "import {createLedger} from '../dsh-steward/dsh-steward/lib/ledger.js'",
  "import fs from 'node:fs/promises';import path from 'node:path'",
  "export const name='compat-qa',inject=['sessionController','llm','agents']",
  'const run='+String(run),
  "export function apply(ctx){ctx.effect(()=>{const t=setTimeout(()=>run(ctx,{LlmAdapter,LlmError,compat,version,createLedger,fs,path}).then(r=>console.log('COMPAT_QA_RESULT '+JSON.stringify(r)),e=>console.log('COMPAT_QA_RESULT '+JSON.stringify({error:e.message}))),700);return ()=>clearTimeout(t)})}"
 ].join('\n'))
 await launch(true);const result=await launch(false);console.log(JSON.stringify(result))
 assert.equal(result.attempts,1);assert.equal(result.turns,1);assert.equal(result.retries,0);assert.equal(result.model,'spare')
}finally{
 await fs.unlink(link).catch(()=>{})
 if(!await fs.lstat(link).then(()=>true,()=>false) && path.dirname(path.resolve(home))===path.resolve(os.tmpdir()) && path.basename(home).startsWith('steward-host-contract-'))
  await fs.rm(home,{recursive:true,force:true,maxRetries:3,retryDelay:100})
}
