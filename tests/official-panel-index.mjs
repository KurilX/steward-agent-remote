// Optional Windows smoke: real bundled DSH services, two local test sessions,
// real tool registry / execution pipeline. No LLM, Feishu credentials or production profile.
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const [app]=process.argv.slice(2)
if(!app)throw Error('node tests/official-panel-index.mjs <installed DeepSeek Harness.exe>')
const cli=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js')
const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-native-panel-index-'))
const profile=path.join(home,'profiles','web'), local=path.join(profile,'node_modules','@local')
const fixtureRoot=path.join(local,'panel-index-fixture'), junction=path.join(local,'steward-source')
await fs.mkdir(fixtureRoot,{recursive:true})
await fs.symlink(fileURLToPath(new URL('../',import.meta.url)),junction,'junction')
const json=(p,v)=>fs.writeFile(p,JSON.stringify(v))
await json(path.join(profile,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@local/panel-index-fixture']}}})
await json(path.join(fixtureRoot,'package.json'),{name:'@local/panel-index-fixture',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.patch.yml'}}})
await fs.writeFile(path.join(fixtureRoot,'fixture.patch.yml'),"- insert:\n    - id: panel-index-fixture\n      name: '@local/panel-index-fixture'\n")
await fs.writeFile(path.join(fixtureRoot,'index.js'),[
 "import {createLedger} from '../steward-source/dsh-steward/lib/ledger.js'",
 "import {createTools} from '../steward-source/dsh-steward/lib/tools.js'",
 "import {createOrchestration} from '../steward-source/dsh-steward/lib/orchestration.js'",
 String(function install(){
  async function run(ctx){
   const make=async()=>{const obj=await ctx.sessionController.create({cwd:process.env.DSH_HOME});const id=obj.sessionId||obj.session?.sessionId;
    const q=await ctx.sessionQuery.observeSession(id,{projectionMode:'none'});q.dispose?.();const agent=ctx.get('agents').get(id);if(!agent)throw Error('official Agent not loaded');return agent}
   const agent=await make(), other=await make(), ledger=createLedger()
   await ledger.mutate(s=>{s.settings.stewardId=agent.id})
   const deps={ledger,getCtx:()=>ctx,getStewardId:()=>ledger.snapshot().settings.stewardId}
   const o=createOrchestration({...deps,reports:{}}), stop=o.start(), tools=createTools({...deps,orchestration:o})
   const entries=(scope)=>ctx.tools.getAll(scope).filter(d=>d.name.startsWith('steward_'))
   const names=scope=>entries(scope).map(d=>d.name).sort()
   const bytes=scope=>Buffer.byteLength(JSON.stringify(entries(scope).map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}))))
   const calls=async(scope,name,args)=>{const r=await ctx.tools.execute({agent:scope,calls:[{id:'panel-index-qa-'+Date.now(),type:'tool-call',name,arguments:JSON.stringify(args)}],signal:AbortSignal.timeout(6000)})
    const out=r.results[0]?.result;if(!out)throw Error('No host call result');return {isError:!!out.isError,text:out.content?.filter(b=>b.type==='text').map(b=>b.text).join('')||''}}
   try{
    const first=names(agent), offBytes=bytes(agent), outsider=names(other)
    const probe={...ctx.tools.get('steward_panel_index',agent),name:'qa_index_visibility_probe',execute:async()=>({message:'probe'})}
    const disposeProbe=ctx.tools.register(probe,{when:()=>false});let legacyIgnored;try{legacyIgnored=ctx.tools.get(probe.name,other)===probe}finally{disposeProbe()}
    const a=await calls(agent,'steward_panel_index',{});if(a.isError)throw Error('Index: '+a.text.slice(0,180));const groupCount=JSON.parse(a.text).groups.length
    const b=await calls(agent,'steward_panel_index',{group:'sessions'});if(b.isError)throw Error('Group: '+b.text);const size=JSON.parse(b.text).operations.length
    const noGrantYet=names(agent)
    const c=await calls(agent,'steward_panel_index',{group:'overview',operation:'snapshot'});if(c.isError)throw Error('Detail: '+c.text)
    const selected=names(agent), selectedTool=JSON.parse(c.text).tool, read=await calls(agent,'steward_overview',{});if(read.isError)throw Error('Read: '+read.text.slice(0,140))
    const reserved=await calls(agent,'steward_panel_index',{group:'planning',operation:'worklog.apply'})
    const foreign=await calls(other,'steward_panel_index',{})
    const on=await o.configure(true);const onNames=names(agent), onBytes=bytes(agent)
    const hidden=await calls(agent,'steward_panel_index',{group:'sessions',operation:'watch.add'})
    const blocked=await calls(agent,'steward_watch',{action:'list'})
    await o.configure(false);const afterOff=names(agent)
    return {first,offBytes,legacyIgnored,outsider,groupCount,size,noGrantYet,selected,selectedTool,readSucceeded:!read.isError,reserved:JSON.parse(reserved.text).callable,foreignDenied:foreign.isError,
    on:on.enabled,onNames,onBytes,hidden:JSON.parse(hidden.text).callable,blocked:blocked.isError,afterOff}
   }finally{tools.dispose();stop()}
  }
  return ctx=>{ctx.effect(()=>{const timer=setTimeout(()=>run(ctx).then(result=>console.log('NATIVE_INDEX_RESULT '+JSON.stringify(result)),e=>console.log('NATIVE_INDEX_RESULT '+JSON.stringify({error:String(e.message).slice(0,350)}))),700);return ()=>clearTimeout(timer)},'isolated panel index test')}
 }),
 "export const name='panel-index-fixture'",
 "export const inject=['sessionController','sessionQuery','tools']",
 'export const apply=install()',
].join('\n'))
const child=spawn(app,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{cwd:home,
  env:{...process.env,DSH_HOME:home,ELECTRON_RUN_AS_NODE:'1',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'},stdio:['ignore','pipe','pipe'],windowsHide:true})
let text='',timer
try{
  const r=await new Promise((resolve,reject)=>{
    const collect=b=>{text=(text+b).slice(-12000);const m=text.match(/NATIVE_INDEX_RESULT (\{.*\})\r?\n/);if(m)resolve(JSON.parse(m[1]))}
    child.stdout.on('data',collect);child.stderr.on('data',collect)
    child.on('error',reject);child.on('exit',code=>reject(Error('Official DSH exited '+code)))
    timer=setTimeout(()=>reject(Error('Official DSH fixture did not complete')),26000)
  })
  assert.ok(!r.error,r.error)
  console.log(JSON.stringify(r))
  assert.deepEqual(r.first,['steward_panel_index']);assert.deepEqual(r.outsider,[]);assert.equal(r.groupCount,7);assert.ok(r.size>0)
  assert.deepEqual(r.afterOff,r.first);assert.deepEqual(r.noGrantYet,r.first);assert.deepEqual(r.selected,['steward_overview','steward_panel_index']);assert.equal(r.selectedTool,'steward_overview')
  assert.ok(r.readSucceeded&&r.foreignDenied&&r.on&&r.blocked);assert.equal(r.reserved,false);assert.equal(r.hidden,false)
  assert.deepEqual(r.onNames,['steward_create_session','steward_detail','steward_orchestrate','steward_overview','steward_panel_index','steward_session_tag','steward_summary'])
}finally{
  clearTimeout(timer)
  if(child.exitCode===null)child.kill()
  if(child.exitCode===null)await Promise.race([new Promise(r=>child.once('exit',r)),new Promise(r=>setTimeout(r,1000))])
  // Detach the source junction before touching the temporary tree.
  await fs.unlink(junction).catch(()=>{})
  const exists=await fs.lstat(junction).then(()=>true,()=>false)
  if(!exists&&path.dirname(path.resolve(home))===path.resolve(os.tmpdir())&&path.basename(home).startsWith('steward-native-panel-index-'))
    await fs.rm(home,{recursive:true,force:true,maxRetries:3,retryDelay:100}).catch(()=>{})
}
