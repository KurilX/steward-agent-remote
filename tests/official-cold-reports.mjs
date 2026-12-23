// Optional official DSH integration: two process starts, durable sessions, actual agent/turn/present tool.
// The provider and Feishu SDK are deterministic fakes; no browser, credentials, downloads, or external requests.
import fs from 'node:fs/promises'
import {spawn} from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const [app,baseline]=process.argv.slice(2)
if(!app)throw Error('Usage: node tests/official-cold-reports.mjs <installed DeepSeek Harness.exe> [unfixed checkout]')
const packages=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai')
const cli=path.join(packages,'dsh-desktop-host','lib','cli.js')
const adapter=pathToFileURL(path.join(packages,'dsh-llm','lib','index.js')).href
const marker='STEWARD_COLD_REPORTS_FIXTURE '
const fixture=String.raw`import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import {createReports} from '../steward/dsh-steward/lib/report-delivery.js'
import {createFeishuGateway} from '../steward/dsh-steward/lib/feishu.js'
import {createLedger} from '../steward/dsh-steward/lib/ledger.js'
import {createOps} from '../steward/dsh-steward/lib/route.js'
import {createConfirmStore} from '../steward/dsh-steward/lib/confirm.js'
import {LlmAdapter} from '`+adapter+String.raw`'
export const name='official-cold-reports-fixture'
export const inject=['agents','sessionController','llm','workingDirectory','sessionQuery']
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,what){for(let i=0;i<220;i++){const v=await fn();if(v)return v;await wait(30)}throw Error('Missing '+what)}
const credentials={readRecord:async()=>({kind:'grant',payload:{appSecret:'synthetic-fixture'}})}
const who='ou_fixture',dm='oc_fixture',app='cli_0123456789abcdef'
export function apply(ctx){
 ctx.effect(()=>{
  let round=0, commands=[], llmCalls=0
  class OfflineReportModel extends LlmAdapter {
   async listModels(){return [{id:'local',name:'Offline fixture'}]}
   async *stream(opts){
    llmCalls++
    const input=JSON.stringify(opts.messages)
    const hit=commands.at(-1)
    if(hit&&input.includes(hit.basename)&&hit.calls++===0){
      const block={type:'tool-call',id:'offline-present-'+(++round),name:'present',arguments:JSON.stringify({files:[{path:'reports/'+hit.basename}]})}
      yield {type:'block-start',index:0,blockType:'tool-call'}
      yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}
      yield {type:'block-end',index:0,block}
      yield {type:'finish',reason:{kind:'tool-calls'}}
      return
    }
    yield {type:'block-start',index:0,blockType:'text'}
    yield {type:'text-delta',index:0,text:'Synthetic receipt'}
    yield {type:'block-end',index:0,block:{type:'text',text:'Synthetic receipt'}}
    yield {type:'finish',reason:{kind:'stop'}}
   }
  }
  const unregister=ctx.llm.registerAdapter(['stewardfixture'],new OfflineReportModel())
  const run=async()=>{
   const real=ctx.sessionController,home=process.env.DSH_HOME, idsFile=path.join(home,'cold-ids.json')
   const outputs=[],uploads=[]
   const selected={provider:'stewardfixture',model:'local'}
   if(process.env.STEWARD_COLD_REPORTS_MODE==='seed'){
    const pair=[]
    for(const kind of ['steward','worker']){
     const cwd=path.join(home,kind),dir=path.join(cwd,'reports')
     const basename=(kind==='steward'?'绿舟':'蓝舟')+'验收报告.md'
     await fs.mkdir(dir,{recursive:true})
     await fs.writeFile(path.join(dir,basename),'# '+basename+'\nSynthetic official host artifact.')
     const {sessionId}=await real.create({cwd})
     const {agent}=await real.resolveAgent(sessionId)
     agent.model.select(selected)
     const finished=new Promise(r=>{const off=ctx.on('session/event',(s,e)=>{if(s.id===sessionId&&e.type==='turn/end'){off();r(e.data.reason?.kind)}})})
     await real.prompt({sessionId,requestId:'seed-'+kind,mode:'queue',content:[{type:'text',text:'Seed official session without report access'}]},new AbortController().signal)
     const outcome=await Promise.race([finished,wait(8000).then(()=>null)])
     assert.equal(outcome,'completed');pair.push({sessionId,basename})
    }
    await fs.writeFile(idsFile,JSON.stringify(pair))
    await wait(400)
    return {seeded:pair.length,modelCalls:llmCalls}
   }
   const [steward,helper]=JSON.parse(await fs.readFile(idsFile,'utf8'))
   assert.ok(!ctx.agents.get(steward.sessionId)&&!ctx.agents.get(helper.sessionId),'Both real persisted agents must be cold at restart')
   const ledger=createLedger()
   await ledger.mutate(s=>{
    s.settings.stewardId=steward.sessionId
    s.settings.feishu={enabled:true,appId:app,boundOpenId:who,boundChatId:dm,boundAt:123}
    s.watch[helper.sessionId]={sessionId:helper.sessionId,tag:'管家助手',alias:'离线验收助手'}
   })
   let hooks={},gateway,ops
   const wrapped={get:k=>k==='credentials'?credentials:ctx.get(k)}
   const reports=createReports({getCtx:()=>wrapped,ledger,sendFile:(...args)=>gateway.sendReportFile(...args),notify:(...args)=>gateway.notifyOrchestration(...args)})
   const native=[]
   ctx.on('session/event',(s,e)=>{
    if(e.type==='deliverables/presented')native.push(s.id)
    return reports.event(s,e)
   })
   class Client {
    async request(){return {bot:{open_id:'ou_synthetic'}}}
    im={message:{create:async p=>{outputs.push(p);return {code:0,data:{message_id:'fixture-'+outputs.length}}}},
      file:{create:async p=>{uploads.push(p);return {code:0,data:{file_key:'fixture-file-'+uploads.length}}}}}
   }
   class WSClient {constructor(p){this.p=p}async start(){this.p.onReady?.()}getConnectionStatus(){return {state:'connected'}} close(){}}
   class EventDispatcher {register(v){hooks=v;return this}}
   gateway=createFeishuGateway({getCtx:()=>wrapped,ledger,reports,getStewardId:()=>steward.sessionId,loadSdk:()=>({Client,WSClient,EventDispatcher,LoggerLevel:{error:1}}),
    handle:(op,body,trusted)=>ops.handle(op,body,trusted)})
   ops=createOps({getCtx:()=>wrapped,ledger,reports,confirms:createConfirmStore(),feishu:gateway,getStewardId:()=>steward.sessionId})
   try{
    await gateway.connect()
    for(const [i,target] of [steward,helper].entries()){
     assert.equal(ctx.agents.get(target.sessionId),undefined,'Target unexpectedly warm before inbound')
     commands.push({...target,calls:0})
     const text=i?'问 离线验收助手 /reports 把蓝舟验收报告发给我':'/reports 把最近完成的绿舟验收报告发给我'
     await hooks['im.message.receive_v1']({sender:{sender_type:'user',sender_id:{open_id:who}},
         message:{message_id:'cold-report-'+i,chat_id:dm,chat_type:'p2p',message_type:'text',content:JSON.stringify({text})}})
     await until(()=>uploads[i]||outputs.find(p=>p.data.msg_type==='text'&&/操作失败/.test(p.data.content)),'report result')
     const failure=outputs.find(p=>p.data.msg_type==='text'&&/操作失败/.test(p.data.content))
     if(failure)return {refused:JSON.parse(failure.data.content).text,native:native.length,modelCalls:llmCalls,uploads:uploads.length}
     assert.equal(uploads[i].data.file_name,target.basename)
     assert.ok(uploads[i].data.file.toString().includes('Synthetic official host artifact.'))
     await until(()=>outputs.filter(p=>p.data.msg_type==='file').length===i+1,'Feishu message receipt')
     assert.equal(outputs.filter(p=>p.data.msg_type==='file').at(-1).data.receive_id,who)
     const item=await until(async()=>(await reports.panel('list')).find(r=>r.sessionId===target.sessionId&&r.status==='sent'),'panel result')
     assert.deepEqual(Buffer.from((await reports.panel('download',item.id)).data,'base64'),uploads[i].data.file)
    }
    return {native:native.length,modelCalls:llmCalls,uploads:uploads.length,targets:commands.length}
   }finally{gateway.dispose()}
  }
  setTimeout(()=>run().then(value=>console.log('STEWARD_COLD_REPORTS_FIXTURE '+JSON.stringify(value)),e=>console.log('STEWARD_COLD_REPORTS_FIXTURE '+JSON.stringify({error:String(e.stack).slice(0,1200)}))),600)
  return ()=>unregister()
 },'offline official cold reports fixture')
}`
async function setup(src){
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-official-reports-'))
 const prof=path.join(home,'profiles','web'),local=path.join(prof,'node_modules','@local'),f=path.join(local,'official-cold-reports-fixture')
 await fs.mkdir(f,{recursive:true})
 await fs.symlink(path.resolve(src),path.join(local,'steward'),'junction')
 const json=(p,v)=>fs.writeFile(p,JSON.stringify(v))
 await json(path.join(prof,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@local/official-cold-reports-fixture']}}})
 await json(path.join(f,'package.json'),{name:'@local/official-cold-reports-fixture',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.patch.yml'}}})
 await fs.writeFile(path.join(f,'fixture.patch.yml'),"- insert:\n    - id: official-cold-reports-fixture\n      name: '@local/official-cold-reports-fixture'\n")
 await fs.writeFile(path.join(f,'index.js'),fixture)
 return home
}
async function processOnce(home,mode){
 const child=spawn(app,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{cwd:home,env:{...process.env,DSH_HOME:home,STEWARD_COLD_REPORTS_MODE:mode,ELECTRON_RUN_AS_NODE:'1',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'},stdio:['ignore','pipe','pipe'],windowsHide:true})
 let out='',timer
 try{
  return await new Promise((resolve,reject)=>{
   const collect=b=>{
    out=(out+b).slice(-30000)
    const i=out.indexOf(marker);if(i<0)return
    const line=out.slice(i+marker.length).match(/^[^\r\n]+(?=\r?\n)/)?.[0]
    if(line)resolve(JSON.parse(line))
   }
   child.stdout.on('data',collect);child.stderr.on('data',collect)
   child.once('error',reject)
   child.once('exit',code=>reject(Error('Official host exited '+code+' '+out.replace(/token=[^\s]+/g,'[REDACTED]').slice(-1800))))
   timer=setTimeout(()=>reject(Error('Missing test marker '+out.replace(/token=[^\s]+/g,'[REDACTED]').slice(-1800))),30000)
  })
 }finally{
  clearTimeout(timer)
  if(child.exitCode===null&&child.signalCode===null){child.kill();await new Promise(r=>child.once('exit',r))}
  // Isolated temporary profile with a junction. No destructive filesystem cleanup.
 }
}
async function run(src){
 const home=await setup(src), seeded=await processOnce(home,'seed')
 assert.equal(seeded.seeded,2,seeded.error)
 return processOnce(home,'test')
}
if(baseline){
 const old=await run(baseline);console.log('baseline',JSON.stringify(old))
 assert.match(old.refused,/报告授权不可用/)
 assert.equal(old.modelCalls,0);assert.equal(old.uploads,0)
}
const fixed=await run(process.cwd());console.log('fixed',JSON.stringify(fixed))
assert.ok(!fixed.error&&!fixed.refused,fixed.error||fixed.refused)
assert.equal(fixed.targets,2)
assert.equal(fixed.native,2);assert.equal(fixed.uploads,2);assert.ok(fixed.modelCalls>=2)

