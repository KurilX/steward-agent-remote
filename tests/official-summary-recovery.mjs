// Optional, Windows: existing official DSH + actual SessionQuery and real synthetic
// sessions, artificial provider slow response, no credentials and localhost only.
// node tests/official-summary-recovery.mjs <#11 source tree> <DeepSeek Harness.exe>
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
const [baseline,app]=process.argv.slice(2)
if(!baseline||!app)throw Error('Expected #11 tree and installed official DSH exe')
const cli=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js')
const fixture=String.raw`import {createLedger} from '../dsh-steward/dsh-steward/lib/ledger.js'
import {queueSummary,summarySettled} from '../dsh-steward/dsh-steward/lib/summary-work.js'
import {createOps} from '../dsh-steward/dsh-steward/lib/route.js'
export const name='summary-regression-fixture'
export const inject=['sessionController','sessionQuery']
const pause=ms=>new Promise(r=>setTimeout(r,ms))
export function apply(ctx){
 ctx.effect(()=>{
  let gone=false
  async function test(){
   const actual=ctx.sessionController, query=ctx.sessionQuery
   const [owner,helper]=await Promise.all([actual.create({cwd:process.env.DSH_HOME}),actual.create({cwd:process.env.DSH_HOME})])
   const sid=owner.sessionId||owner.session?.sessionId, hid=helper.sessionId||helper.session?.sessionId
   if(!sid||!hid)throw Error('Fixture create returned no session id')
   const observation=await query.observeSession(hid,{projectionMode:'none'})
   if(!Array.isArray(observation.events))throw Error('Official reader did not return events')
   observation.dispose?.()
   const ledger=createLedger()
   await ledger.mutate(s=>{
    s.settings.stewardId=sid
    s.settings.generation={summary:{auto:false,selection:{provider:'fixture',model:'no-network'}}}
    s.digest.summary={generatedAt:'old',rows:[]}
    s.watch[hid]={sessionId:hid,alias:'Synthetic watched worker'}
   })
   let modelStarted, elapsed, modelCalls=0, reads=0, prompts=0
   const started=new Promise(r=>modelStarted=r)
   const fake={async *stream(opts){
    modelCalls++; modelStarted()
    if(!String(opts.messages[0].content[0].text).includes(hid))throw Error('This was not the watched real session')
    await pause(64100)
    opts.signal.throwIfAborted()
    yield {type:'text-delta',text:JSON.stringify({rows:[{sessionId:hid,situation:'Completed from official host input'}]})}
    yield {type:'finish',reason:'stop'}
   }}
   const controller=new Proxy(actual,{get(target,key){
    if(key==='prompt')return async request=>{if(request?.sessionId!==sid)throw Error('Incorrect supervisor');prompts++;return {accepted:true}}
    const method=target[key];return typeof method==='function'?method.bind(target):method
   }})
   const reader={observeSession:(...args)=>{reads++;return query.observeSession(...args)},readSession:id=>query.readSession(id),readTitleSnapshot:(...args)=>query.readTitleSnapshot(...args)}
   const wrapped={get(key){return key==='llm'?fake:key==='sessionController'?controller:key==='sessionQuery'?reader:ctx.get(key)}}
   const ops=createOps({getCtx:()=>wrapped,ledger,getStewardId:()=>sid})
   const start=Date.now(),queued=await queueSummary({ctx:wrapped,ledger})
   await Promise.race([started,pause(12000).then(()=>{throw Error('Official read did not reach model: '+ledger.snapshot().digest.manualSummaryJob?.code)})])
   const reply=await ops.handle('owner.ask',{sessionId:sid,text:'new owner conversation stays available',requestId:'test-summary-owner'},{ownerHttp:true})
   await summarySettled(ledger);elapsed=Date.now()-start
   const {manualSummaryJob,summary}=ledger.snapshot().digest
   if(!gone)console.log('STEWARD_SUMMARY_FIXTURE '+JSON.stringify({queued:queued.queued,chat:reply.ok,elapsed,modelCalls,reads,prompts,status:manualSummaryJob.status,code:manualSummaryJob.code,newReport:summary.generatedAt!=='old'}))
  }
  setTimeout(()=>test().catch(e=>console.log('STEWARD_SUMMARY_FIXTURE '+JSON.stringify({error:String(e.message).slice(0,140)}))),750)
  return ()=>{gone=true}
 },'official summary fixture')
}`
async function examine(tree){
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-summary-official-'))
 const prof=path.join(home,'profiles','web'),local=path.join(prof,'node_modules','@local'),f=path.join(local,'summary-regression-fixture')
 await fs.mkdir(f,{recursive:true})
 await fs.symlink(path.resolve(tree),path.join(local,'dsh-steward'),'junction')
 await fs.writeFile(path.join(prof,'package.json'),JSON.stringify({name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@local/summary-regression-fixture']}}}))
 await fs.writeFile(path.join(f,'package.json'),JSON.stringify({name:'@local/summary-regression-fixture',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.patch.yml'}}}))
 await fs.writeFile(path.join(f,'fixture.patch.yml'),"- insert:\n    - id: summary-regression-fixture\n      name: '@local/summary-regression-fixture'\n")
 await fs.writeFile(path.join(f,'index.js'),fixture)
 const child=spawn(app,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{cwd:home,env:{...process.env,DSH_HOME:home,ELECTRON_RUN_AS_NODE:'1',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'},stdio:['ignore','pipe','pipe'],windowsHide:true})
 let output='', timer
 try{
  return await new Promise((resolve,reject)=>{
   const collect=b=>{
    output=(output+b).slice(-25000)
    const l=output.match(/STEWARD_SUMMARY_FIXTURE (\{.*\})\r?\n/)
    if(l){try{resolve(JSON.parse(l[1]))}catch(err){reject(err)}}
   }
   child.stdout.on('data',collect);child.stderr.on('data',collect)
   child.once('error',reject);child.once('exit',code=>reject(Error('official host exited '+code)))
   timer=setTimeout(()=>reject(Error('official host did not return the expected fixture marker')),105000)
  })
 }finally{
  clearTimeout(timer)
  if(child.exitCode===null&&child.signalCode===null)child.kill()
  await new Promise(r=>{if(child.exitCode!==null||child.signalCode!==null){r();return}const end=setTimeout(r,1000);child.once('exit',()=>{clearTimeout(end);r()})})
  // Leave the small temporary, credentials-free profile. Never recursively delete a junction.
 }
}
const [old,fixed]=await Promise.all([examine(baseline),examine(process.cwd())])
console.log(JSON.stringify({old,fixed}))
for(const result of [old,fixed]){
 assert.ok(!result.error,result.error)
 assert.equal(result.queued,true)
 assert.equal(result.chat,true)
 assert.equal(result.prompts,1)
 assert.ok(result.reads>=1)
 assert.equal(result.modelCalls,1)
}
assert.equal(old.status,'failed');assert.equal(old.newReport,false)
assert.equal(fixed.status,'done');assert.equal(fixed.newReport,true)
assert.ok(fixed.elapsed>=64000&&fixed.elapsed<90000)
