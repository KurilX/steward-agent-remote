// Opt-in: node tests/worklog-browser.mjs <installed DSH app.asar> <Chromium exe> [screenshot folder]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
import {createWorklog} from '../dsh-steward/lib/worklog.js'
import {createRoute} from '../dsh-steward/lib/route.js'
import {createConfirmsStub,createLedgerStub} from './helpers.mjs'

const [asar,exe,captures]=process.argv.slice(2)
if(!asar||!exe)throw Error('Specify already installed DSH app.asar and Chromium; no software is downloaded.')
const fd=fs.openSync(asar,'r'),head=Buffer.alloc(16),assets=new Map()
try{
  fs.readSync(fd,head,0,16,0)
  const raw=Buffer.alloc(head.readUInt32LE(12));fs.readSync(fd,raw,0,raw.length,16)
  const tree=JSON.parse(raw).files,base=8+head.readUInt32LE(4)
  for(const name of ['client.rolldown-runtime.js','client.react.js','client.react-dom.js','client.react-dom-client.js']){
    const e=('dsh/node_modules/@deepseek-ai/dsh-client-ui-react/lib/'+name).split('/').reduce((n,k)=>n.files[k],{files:tree})
    const bytes=Buffer.alloc(e.size);fs.readSync(fd,bytes,0,bytes.length,base+Number(e.offset));assets.set('/'+name,bytes)
  }
}finally{fs.closeSync(fd)}
assets.set('/steward.js',fs.readFileSync(new URL('../dsh-steward/client.js',import.meta.url)))
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'steward-worklog-browser-'))
const ledger=createLedgerStub({settings:{stewardId:'root'},watch:{root:{sessionId:'root',alias:'测试总管家'}}})
ledger.dir=path.join(temp,'isolated')
const K='2030-01-07', old='WEEKLY-QA 台账：等待真机，核对长行。\n'+('长原文 NoOverflow_'.repeat(18))
let fetchHandler
const prompts=[],requests=[],model=[]
const services={sessionController:{list:async()=>({items:[{sessionId:'root'}]}),prompt:async x=>{prompts.push(x);return {accepted:true}}},
  sessionQuery:{observeSession:async()=>({events:[],dispose(){}})},connection:{fetch:{register:r=>{fetchHandler=r.fetch}}}}
const deps={ledger,getCtx:()=>({get:k=>services[k]}),getStewardId:()=>ledger.state.settings.stewardId,confirms:createConfirmsStub()}
const worklog=createWorklog({...deps,now:()=>Date.parse('2030-01-10T02:00Z'),model:async arg=>{
  model.push(arg.instruction);return {changes:[arg.kind==='edit'?{kind:'edit',id:arg.entries[0].id,section:'next',text:'WEEKLY-QA 新版：安卓已验收。\n继续补 iOS。'}:
    {kind:'add',section:'progress',text:'合成管家提案，不会自动保存。'}]}
}})
createRoute({...deps,worklog})()
const owner={channel:'panel'}
const seed=change=>worklog.handle('worklog.edit',{key:K,baseRev:change.rev,operationId:'seed-op-'+change.rev,
  change:{kind:'add',section:change.section,text:change.text}},owner)
await seed({rev:0,section:'blocked',text:old})
await seed({rev:1,section:'progress',text:'飞书测试样本：保留字面「**加粗**」与换行。\n没有真凭据。'})
const page='<!DOCTYPE html><html data-ds-theme="light"><meta charset=utf-8><style>html,body{margin:0}main{width:1080px;height:900px;outline:1px solid #65729f}</style><main id="host"></main><script>const mods={},done={};window.__ModuleLoader__={load:d=>mods[d.chunk||d.id]=d.factory};function req(k){k=k.replace(/^\\.\\//,"");if(k==="react")k="client.react.js";return done[k]||(done[k]=mods[k](req))}</script>'+
  [...assets.keys()].map(k=>'<script src="'+k+'"></script>').join('')+'<script>('+String(async function run(){
  const until=async (fn,label='')=>{for(let i=0;i<150;i++){const found=fn();if(found)return found;await new Promise(r=>setTimeout(r,45))}throw Error('等待 '+label+'： '+document.querySelector('main').innerText.slice(-700))}
  const need=(v,why)=>{if(!v)throw Error(why)}
  const box=document.querySelector('main')
  const errors=[];window.addEventListener('error',e=>errors.push(e.message));window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)))
  const visible=e=>e&&e.getClientRects().length>0
  const find=(s,root=box)=>[...root.querySelectorAll('button')].find(x=>visible(x)&&x.textContent.trim()===s)
  const click=async(s,root=box)=>{const x=await until(()=>{const b=find(s,root);return b&&!b.disabled?b:null},s);x.click();return x}
  const area=()=>box.querySelector('.stw-week')
  const text=()=>area()?.innerText||''
  const input=(el,value)=>{
    const base=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(base,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}))
  }
  const op=(op,body)=>fetch('/api/steward',{method:'POST',body:JSON.stringify({op,body})}).then(r=>r.json())
  const viewport=(w,theme)=>{box.style.width=w+'px';document.documentElement.dataset.dsTheme=theme}
  const snapshot=label=>fetch('/capture',{method:'POST',body:label})
  try{
    const react=req('react'), dom=req('client.react-dom-client.js'), plugin=req('@local/dsh-steward')
    plugin.apply({locale:{bind:()=>k=>window.__stewardInternals?.zh[k]??k},effect:()=>{},get:()=>null})
    const ui=window.__stewardInternals,root=dom.createRoot(box)
    root.render(react.createElement(ui.PanelApp))
    await until(()=>box.querySelector('.stw-page')&&find('日程'),'DSH 日程')
    need(!area(),'agenda was fetched in chat')
    await click('日程')
    await until(()=>box.textContent.includes('管家日程'),'原排班依旧显示')
    await click('本周工作')
    await until(()=>text().includes('等待真机'),'初始真实周记')
    const layout=[]
    for(const w of [320,390,520,1080]){
      for(const theme of ['light','dark']){
        viewport(w,theme)
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
        const pane=area(), bounds=box.getBoundingClientRect()
        need(pane.scrollWidth<=pane.clientWidth+1,'周卡横向溢出 '+w+' '+theme)
        const invalid=[...pane.querySelectorAll('button')].filter(visible).find(x=>{
          const r=x.getBoundingClientRect()
          return r.right>bounds.right+1||r.left<bounds.left-1||r.height<36
        })
        need(!invalid,'按钮溢出或过小 '+w+' '+theme+' '+invalid?.textContent)
        layout.push([w,theme])
      }
    }
    viewport(1080,'light');await new Promise(r=>setTimeout(r,380));await snapshot('worklog-1080-light')
    viewport(390,'dark');await new Promise(r=>setTimeout(r,380));await snapshot('worklog-390-dark')
    const add=await click('＋ 亲自记',area())
    const editor=await until(()=>area().querySelector('form textarea'),'手工编辑框')
    need(document.activeElement===editor,'手工焦点')
    input(editor,'手写验收样本\n第二行')
    await click('保存记录',area())
    await until(()=>text().includes('手写验收样本')&&text().includes('已保存。'),'手工回执')
    await until(()=>document.activeElement===add,'焦点返回')
    await click('撤销上一笔',area())
    await until(()=>!text().includes('手写验收样本')&&text().includes('已撤销'),'撤销回执')
    const row=[...area().querySelectorAll('article')].find(e=>e.innerText.includes('等待真机'))
    await click('请管家改',row)
    input(await until(()=>area().querySelector('form textarea')), '把「等待真机」改成安卓已验收')
    await click('生成差异',area())
    await until(()=>text().includes('等待确认')&&text().includes('安卓已验收'),'新旧差异')
    need((await op('worklog.get',{key:'2030-01-07'})).value.entries[0].section==='blocked','发生未经确认的写入')
    box.querySelector('[aria-label="管家代改差异"]').scrollIntoView({block:'start'});
    await new Promise(r=>setTimeout(r,160));await snapshot('worklog-diff-390-dark')
    await click('确认写入',area())
    await until(()=>text().includes('已写入')&&text().includes('总管家代改（已确认）'),'应用差异')
    const one=(await op('worklog.get',{key:'2030-01-07'})).value
    need(one.entries[0].section==='next','没保存')
    const exact='  第一行：照原样留下标签。\n\n第三行：<QA> **字面**  \n';
    const exactRow=[...area().querySelectorAll('article')].find(e=>e.innerText.includes('安卓已验收'))
    await click('请管家改',exactRow)
    input(await until(()=>area().querySelector('form textarea')),'把「安卓已验收」改成以下正文，分类不变\n正文逐字记录：\n'+exact)
    await click('生成差异',area())
    await until(()=>[...area().querySelectorAll('.stw-week-diff p')].some(e=>e.textContent===exact),'逐字差异包含空行、符号与边界空格')
    need((await op('worklog.get',{key:'2030-01-07'})).value.revision===one.revision,'逐字差异未确认前不得写入')
    await click('确认写入',area())
    await until(()=>[...area().querySelectorAll('article p')].some(e=>e.textContent===exact),'逐字写入结果')
    const latest=(await op('worklog.get',{key:'2030-01-07'})).value
    need(latest.entries[0].text===exact,'逐字正文与读回不一致')
    await click('上周',area());await until(()=>text().includes('2029-12-31')&&!text().includes('新版'),'周切换')
    await click('本周',area());await until(()=>text().includes('照原样留下标签'),'回到本周')
    await click('＋ 亲自记',area())
    input(await until(()=>area().querySelector('form textarea')), '保留草稿')
    await op('worklog.edit',{key:latest.key,baseRev:latest.revision,operationId:'race-browser-oxide',change:{kind:'add',section:'progress',text:'外部手改'}})
    await click('保存记录',area())
    await until(()=>text().includes('按最新版本重审')&&text().includes('保留草稿'),'冲突未覆盖')
    await click('取消手写',area())
    await click('排班与时间线');need(!visible(area()),'日程模式未恢复')
    await until(()=>box.innerText.includes('管家日程'),'原日程')
    need(errors.length===0,errors.join('; '))
    await fetch('/result',{method:'POST',body:JSON.stringify({ok:true,layout})})
  }catch(e){await fetch('/result',{method:'POST',body:JSON.stringify({ok:false,why:e.message,errors})})}
})+')()</script>'

let done,capture=async()=>{}
const result=new Promise(r=>{done=r})
const server=http.createServer(async(q,res)=>{
  try{
    if(q.url==='/'){res.setHeader('content-type','text/html; charset=utf-8');res.end(page);return}
    if(assets.has(q.url)){res.setHeader('content-type','text/javascript');res.end(assets.get(q.url));return}
    const chunks=[];for await(const b of q)chunks.push(b)
    const body=Buffer.concat(chunks)
    if(q.url==='/api/steward'&&q.method==='POST'){
      requests.push(JSON.parse(body).op)
      const r=await fetchHandler(new Request('http://localhost/api/steward',{method:'POST',body}))
      res.setHeader('content-type','application/json');res.end(await r.text());return
    }
    if(q.url==='/capture'){await capture(String(body));res.end('ok');return}
    if(q.url==='/result'){done(JSON.parse(body));res.end('ok');return}
    res.statusCode=404;res.end()
  }catch(e){res.statusCode=500;res.end(e.message)}
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
const profile=path.join(temp,'chrome')
const child=spawn(exe,['--headless','--disable-gpu','--disable-background-networking','--disable-sync',
  '--no-first-run','--disable-extensions','--disable-component-update','--window-size=1180,1100',
  '--user-data-dir='+profile,'--remote-debugging-port=0','about:blank'],{windowsHide:true,stdio:'ignore'})
let timer,ws
const wait=ms=>new Promise(r=>setTimeout(r,ms))
try{
  const portFile=path.join(profile,'DevToolsActivePort')
  const until=Date.now()+10000
  while(!fs.existsSync(portFile)&&Date.now()<until){await wait(80)}
  const base='http://127.0.0.1:'+fs.readFileSync(portFile,'utf8').split('\n')[0].trim()
  const [tab]=await (await fetch(base+'/json/list')).json()
  let seq=0;const commands=new Map()
  ws=new WebSocket(tab.webSocketDebuggerUrl)
  ws.addEventListener('message',({data})=>{
    const x=JSON.parse(data), d=commands.get(x.id)
    if(d){commands.delete(x.id);x.error?d.reject(Error(JSON.stringify(x.error))):d.resolve(x.result)}
  })
  await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})})
  const command=(method,params)=>new Promise((resolve,reject)=>{
    const id=++seq;commands.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))
  })
  capture=async name=>{
    if(!captures)return
    assert.match(name,/^worklog-[a-z0-9-]+$/)
    fs.mkdirSync(captures,{recursive:true})
    const x=await command('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:name.includes('-1080-')?1080:390,height:900,scale:1}})
    const dest=path.join(captures,name+'.png')
    fs.writeFileSync(dest,Buffer.from(x.data,'base64'));console.log('Screenshot '+dest)
  }
  await command('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/'})
  const report=await Promise.race([result,new Promise((_,j)=>{timer=setTimeout(()=>j(Error('browser did not report')),45000)})])
  assert.equal(report.ok,true,JSON.stringify(report));assert.equal(report.layout.length,8);assert.equal(model.length,1)
  assert.equal(prompts.length,0);assert.ok(requests.includes('worklog.propose')&&requests.includes('worklog.apply'))
  console.log('PASS (local Chromium + installed DSH React, isolated routes): 4 widths × light/dark, tab, focus, manual edit, undo, model/verbatim confirmed diff, conflict, week navigation.')
}finally{
  clearTimeout(timer);worklog.dispose();ws?.close();server.closeAllConnections();server.close();child.kill()
  if(child.exitCode===null)await Promise.race([new Promise(r=>child.once('exit',r)),wait(1500)])
  if(path.dirname(path.resolve(temp))===path.resolve(os.tmpdir())&&path.basename(temp).startsWith('steward-worklog-browser-')){
    try{fs.rmSync(temp,{recursive:true,force:true,maxRetries:3,retryDelay:100})}catch{}
  }
}
