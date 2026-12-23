// Windows only, optional: compare two source trees with the existing official DSH CLI
// and Chromium. Fresh credentials-free profiles, junctions to source, localhost only.
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
const [baseline, app, chrome]=process.argv.slice(2)
const checkRollback=process.argv.includes('--assert-rollback')
if(!baseline||!app||!chrome)throw Error('node tests/official-cold-entry.mjs <baseline-tree> <DeepSeek Harness.exe> <headless Chromium>')
const cli=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js')
const pause=ms=>new Promise(r=>setTimeout(r,ms))
async function waitFor(fn,ms=20000) {
  const until=Date.now()+ms
  for(;Date.now()<until;){try{const v=await fn();if(v)return v}catch{}await pause(60)}
  throw Error('Fixture timed out waiting for readiness')
}
function start(exe,args,env) {
  const child=spawn(exe,args,{env,stdio:['ignore','pipe','pipe'],windowsHide:true})
  let output=''
  for(const s of [child.stdout,child.stderr])s.on('data',b=>{output=(output+b).slice(-50000)})
  return {child,output:()=>output}
}
async function setup(home,src){
  const table=path.join(home,'state','dsh-steward'), prof=path.join(home,'profiles','web')
  const local=path.join(prof,'node_modules','@local'), fixture=path.join(local,'steward-cold-fixture')
  await fs.mkdir(fixture,{recursive:true});await fs.mkdir(table,{recursive:true})
  await fs.symlink(path.resolve(src),path.join(local,'dsh-steward'),'junction')
  const json=(p,v)=>fs.writeFile(p,JSON.stringify(v,null,2))
  await json(path.join(prof,'package.json'),{name:'dsh-profile-web',private:true,dsh:{profile:{bundles:[
    '@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@local/dsh-steward','@local/steward-cold-fixture']}}})
  await json(path.join(fixture,'package.json'),{name:'@local/steward-cold-fixture',private:true,type:'module',exports:'./index.js',dsh:{bundle:{patch:'./fixture.patch.yml'}}})
  await fs.writeFile(path.join(fixture,'fixture.patch.yml'),"- insert:\n    - id: steward-cold-fixture\n      name: '@local/steward-cold-fixture'\n")
  await fs.writeFile(path.join(fixture,'index.js'),String.raw`export const name='steward-cold-fixture'
export const inject=['sessionController','schedule']
export function apply(ctx){
  ctx.effect(()=>{
    const directory=ctx.sessionController, schedule=ctx.schedule
    if(${checkRollback}){
      let seen=0
      directory.prompt=async (p,signal)=>{
        signal.throwIfAborted()
        const expected=['请修改 synthetic README','你好，接着刚才的对话。']
        if(p.sessionId!=='steward-synthetic'||p.mode!=='queue'||p.content?.[0]?.text!==expected[seen++]||!p.requestId.startsWith('test-owner-'))throw Error('unexpected prompt target or payload')
        return {accepted:true}
      }
    }
    directory.list=()=>new Promise(()=>{})
    schedule.catalog=()=>new Promise(()=>{})
    return ()=>{}
  },'test: unresponsive reads')
}`)
  await json(path.join(table,'ledger.json'),{version:1,settings:{stewardId:'steward-synthetic'},watch:
    Object.fromEntries([['steward-synthetic','Synthetic Steward'],['assistant-synthetic-a','Synthetic Helper A'],['assistant-synthetic-b','Synthetic Helper B']].map(([sessionId,alias],order)=>[sessionId,{sessionId,alias,order,tag:'管家助手'}]))})
}
async function stop(child){if(!child)return;if(child.exitCode===null&&child.signalCode===null)child.kill();await Promise.race([new Promise(r=>child.once('exit',r)),pause(800)])}
async function examine(src,label){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'steward-official-cold-'))
  let gateway, browser, ws
  try{
    await setup(home,src)
    const env={...process.env,DSH_HOME:home,ELECTRON_RUN_AS_NODE:'1',npm_config_offline:'true',DSH_DISABLE_TELEMETRY:'1'}
    gateway=start(app,['--expose-internals',cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],env)
    let url
    try{url=await waitFor(()=>{
      if(gateway.child.exitCode!==null)return
      const urls=[...(gateway.output().matchAll(/http:\/\/127\.0\.0\.1:\d+[^\s\x1b]*/g))].map(x=>x[0])
      return urls.find(x=>x.includes('token='))||urls.find(x=>x.includes('?'))
    },24000)}catch{const o=gateway.output();throw Error('Official host failed: '+o.split(/\r?\n/).filter(l=>/error|fail/i.test(l)).slice(-6).join(' ').replace(/(token|authorization|credential)[=:][^\s]+/gi,'[REDACTED]').slice(0,700))}
    const profile=path.join(home,'chromium')
    browser=start(chrome,['--headless','--disable-gpu','--disable-background-networking','--no-first-run','--disable-extensions','--lang=zh-CN','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],process.env)
    const port=await waitFor(async()=>(await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0])
    const tab=await waitFor(async()=>(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'))
    ws=new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})})
    let serial=0;const pending=new Map()
    ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}})
    const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++serial;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))})
    const evalIn=async(expression)=>{
      const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
      if(r.exceptionDetails)throw Error('browser fixture expression failed')
      return r.result.value
    }
    await cdp('Page.navigate',{url})
    const buttonSearch=String(function stewardButton(){
      return [...document.querySelectorAll('button')].find(b=>/总管家|steward/i.test([b.title,b.getAttribute('aria-label'),b.textContent].filter(Boolean).join(' ')))
    })
    const invoke='('+buttonSearch+')()'
    try{await waitFor(()=>evalIn(`(()=>{const dialog=document.querySelector('[role=dialog]');if(dialog){
      const ok=[...dialog.querySelectorAll('button')].find(b=>/继续|Continue|Skip|跳过/i.test(b.textContent)&&!b.disabled);ok?.click();}
      return Boolean(${invoke})})()`),16000)}
    catch{const report=await evalIn(`({title:document.title,buttons:[...document.querySelectorAll('button')].slice(0,12).map(b=>(b.getAttribute('aria-label')||b.title||b.textContent).trim().slice(0,30)),api:location.pathname.includes('api')})`);throw Error('Panel button not ready: '+JSON.stringify(report))}
    const results=await evalIn(`(async()=>{
      const button=${invoke}
      button.click()
      const request=async()=>{const start=performance.now(); const r=await fetch('/api/steward',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({op:'snapshot',body:{}})});const v=await r.json();return {ms:Math.round(performance.now()-start),ok:v.ok,rows:v.value?.rows?.length,health:v.value?.snapshotHealth||[],error:v.error?.code};};
      const first=await request(),second=await request()
      for(let i=0;i<60 && !document.body.innerText.includes('Synthetic Steward') && first.ok;i++)await new Promise(r=>setTimeout(r,50))
      const sends=[]
      if(${checkRollback}&&first.ok){
        for(const [i,text] of ['请修改 synthetic README','你好，接着刚才的对话。'].entries()){
          const r=await fetch('/api/steward',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({op:'owner.ask',body:{sessionId:'steward-synthetic',text,requestId:'test-owner-'+i}})});
          sends.push(await r.json());
        }
      }
      return {first,second,sends,rendered:document.body.innerText.includes('Synthetic Steward'),degradedUI:/尚未核实|live details are pending/.test(document.body.innerText)}
    })()`)
    console.log(JSON.stringify({label,...results}))
    return results
  }finally{
    ws?.close();await stop(browser?.child);await stop(gateway?.child)
    // No automatic recursive cleanup of unknown paths/junctions; isolated fixture
    // is small and does not contain the production profile or test credentials.
  }
}
const old=checkRollback?null:await examine(baseline,'0.8.0-baseline')
const fixed=await examine(process.cwd(),'fix')
if(old){assert.equal(old.first.ok,false);assert.equal(old.second.ok,false)}
assert.equal(fixed.first.ok,true);assert.equal(fixed.first.rows,3);assert.ok(fixed.first.health.length)
assert.equal(fixed.second.ok,true);assert.ok(fixed.rendered);assert.ok(fixed.degradedUI)
if(checkRollback)assert.deepEqual(fixed.sends.map(r=>r.value),[{accepted:true},{accepted:true}])
