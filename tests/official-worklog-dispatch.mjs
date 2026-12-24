// Optional Windows smoke: real bundled DSH services, two local test sessions,
// lab-only prompt/model adapters. No production state or real Feishu credentials.
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const [app]=process.argv.slice(2)
if(!app)throw Error('node tests/official-worklog-dispatch.mjs <installed DeepSeek Harness.exe>')
const cli=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js')
const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-native-worklog-'))
const profile=path.join(home,'profiles','web'), local=path.join(profile,'node_modules','@local')
const fixtureRoot=path.join(local,'worklog-dispatch-fixture'), junction=path.join(local,'steward-source')
await fs.mkdir(fixtureRoot,{recursive:true})
await fs.symlink(fileURLToPath(new URL('../',import.meta.url)),junction,'junction')
const json=(p,v)=>fs.writeFile(p,JSON.stringify(v))
await json(path.join(profile,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@local/worklog-dispatch-fixture']}}})
await json(path.join(fixtureRoot,'package.json'),{name:'@local/worklog-dispatch-fixture',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.patch.yml'}}})
await fs.writeFile(path.join(fixtureRoot,'fixture.patch.yml'),"- insert:\n    - id: worklog-dispatch-fixture\n      name: '@local/worklog-dispatch-fixture'\n")
await fs.writeFile(path.join(fixtureRoot,'index.js'),[
 "import {createLedger} from '../steward-source/dsh-steward/lib/ledger.js'",
 "import {createWorklog} from '../steward-source/dsh-steward/lib/worklog.js'",
 "import {createOps} from '../steward-source/dsh-steward/lib/route.js'",
 "import {createOrchestration} from '../steward-source/dsh-steward/lib/orchestration.js'",
 String(function install(){
  async function run(ctx){
    const actual=ctx.sessionController, query=ctx.sessionQuery
    const a=await actual.create({cwd:process.env.DSH_HOME}),b=await actual.create({cwd:process.env.DSH_HOME})
    const sid=a.sessionId||a.session?.sessionId,hid=b.sessionId||b.session?.sessionId
    if(!sid||!hid)throw Error('Official create did not return two sessions')
    for(const id of [sid,hid]){
      const q=await query.observeSession(id,{projectionMode:'none'})
      if(!Array.isArray(q.events))throw Error('No official session observation')
      q.dispose?.()
    }
    const ledger=createLedger()
    await ledger.mutate(s=>{s.settings.stewardId=sid;s.watch[hid]={sessionId:hid,tag:'管家助手',alias:'QA 助手甲'}})
    const prompts=[],calls=[]
    const controller=new Proxy(actual,{get(target,key){
      if(key==='prompt')return async req=>{prompts.push(req.sessionId);return {accepted:true}}
      const method=target[key];return typeof method==='function'?method.bind(target):method
    }})
    const llm={async *stream(opts){
      calls.push(opts.messages[0].content[0].text)
      yield {type:'text-delta',text:JSON.stringify({changes:[{kind:'add',section:'progress',text:'WEEKLY-NATIVE-QA：合成结果。'}]})}
      yield {type:'finish',reason:'stop'}
    }}
    const wrapped={tools:ctx.tools,get:key=>key==='sessionController'?controller:key==='llm'?llm:
      key==='agentDefaultModel'?{currentSelection:()=>({provider:'lab',model:'no-network'})}:ctx.get(key)}
    const deps={ledger,getCtx:()=>wrapped,getStewardId:()=>sid,requests:new Map()}
    const orchestration=createOrchestration({...deps,reports:{}})
    const worklog=createWorklog(deps),stop=orchestration.start()
    const ops=createOps({...deps,orchestration,worklog})
    const own={ownerHttp:true},key='2030-01-07'
    const op=(name,body,auth=own)=>ops.handle(name,body,auth)
    try{
      const on=await op('supervisor.orchestration',{action:'configure',enabled:true})
      if(!on.ok)throw Error(on.error.message)
      const ask=(text,id)=>op('owner.ask',{sessionId:sid,text,requestId:id})
      const ordinary=await ask('请 QA 助手甲核对合成文档','native-weekly-ordinary')
      if(!ordinary.ok)throw Error(ordinary.error.message)
      await orchestration.event({id:sid},{type:'user/message',data:{source:{kind:'user',rpcId:'native-weekly-ordinary'}}})
      await orchestration.propose({action:'delegate',goal:'核对合成文档',helper:hid})
      await orchestration.tick()
      await orchestration.event({id:sid},{type:'turn/end',data:{}})
      const dispatch=orchestration.view().jobs[0]?.status, promptTargets=prompts.map(id=>id===sid?'steward':id===hid?'helper':'other')
      const weekly=await ask('本周记录 '+key+'：帮我加一条合成结果','native-weekly-write')
      if(!weekly.ok)throw Error(weekly.error.message)
      const before=(await op('worklog.get',{key})).value
      await worklog.settled(before.proposal)
      const diff=await op('worklog.inspect',{id:before.proposal})
      const outsider=await op('worklog.apply',{id:before.proposal},{})
      const confirmed=await op('worklog.apply',{id:before.proposal})
      const final=(await op('worklog.get',{key})).value
      return {enabled:on.value.enabled,dispatch,promptTargets,promptsAfter:prompts.length,jobCount:orchestration.view().jobs.length,
        calls:calls.length,before:before.revision,diff:diff.value?.state,outsider:outsider.ok,confirmed:confirmed.value?.state,after:final.revision}
    }finally{worklog.dispose();stop()}
  }
  return ctx=>{ctx.effect(()=>{const timer=setTimeout(()=>run(ctx).then(
    result=>console.log('NATIVE_WORKLOG_RESULT '+JSON.stringify(result)),
    e=>console.log('NATIVE_WORKLOG_RESULT '+JSON.stringify({error:String(e.message).slice(0,350)}))),700)
    return ()=>clearTimeout(timer)
  },'isolated worklog test')}
 }),
 "export const name='worklog-dispatch-fixture'",
 "export const inject=['sessionController','sessionQuery','tools']",
 'export const apply=install()',
].join('\n'))
const child=spawn(app,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{cwd:home,
  env:{...process.env,DSH_HOME:home,ELECTRON_RUN_AS_NODE:'1',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'},stdio:['ignore','pipe','pipe'],windowsHide:true})
let text='',timer
try{
  const r=await new Promise((resolve,reject)=>{
    const collect=b=>{text=(text+b).slice(-12000);const m=text.match(/NATIVE_WORKLOG_RESULT (\{.*\})\r?\n/);if(m)resolve(JSON.parse(m[1]))}
    child.stdout.on('data',collect);child.stderr.on('data',collect)
    child.on('error',reject);child.on('exit',code=>reject(Error('Official DSH exited '+code)))
    timer=setTimeout(()=>reject(Error('Official DSH fixture did not complete')),26000)
  })
  assert.ok(!r.error,r.error)
  console.log(JSON.stringify(r))
  assert.deepEqual(r,{enabled:true,dispatch:'accepted',promptTargets:['steward','helper'],promptsAfter:2,jobCount:1,calls:1,before:0,
    diff:'pending',outsider:false,confirmed:'applied',after:1})
}finally{
  clearTimeout(timer)
  if(child.exitCode===null)child.kill()
  if(child.exitCode===null)await Promise.race([new Promise(r=>child.once('exit',r)),new Promise(r=>setTimeout(r,1000))])
  // Detach the source junction before touching the temporary tree.
  await fs.unlink(junction).catch(()=>{})
  const exists=await fs.lstat(junction).then(()=>true,()=>false)
  if(!exists&&path.dirname(path.resolve(home))===path.resolve(os.tmpdir())&&path.basename(home).startsWith('steward-native-worklog-'))
    await fs.rm(home,{recursive:true,force:true,maxRetries:3,retryDelay:100}).catch(()=>{})
}
