// Optional real-browser smoke: node tests/owner-images-browser.mjs <DSH resources/app.asar> <headless browser exe>
// Runs with a fresh profile on loopback, using the installed host's React build, production client and owner HTTP route.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
import {createImageRelay} from '../dsh-steward/lib/image-relay.js'
import {createRoute} from '../dsh-steward/lib/route.js'
import {createLedgerStub} from './helpers.mjs'
const [asar,exe]=process.argv.slice(2)
if(!asar||!exe)throw Error('Specify installed DSH app.asar and a headless Chromium/Edge executable')
const fd=fs.openSync(asar,'r'),h=Buffer.alloc(16);fs.readSync(fd,h,0,16,0)
const raw=Buffer.alloc(h.readUInt32LE(12));fs.readSync(fd,raw,0,raw.length,16)
const tree=JSON.parse(raw).files,base=8+h.readUInt32LE(4)
const assets=new Map()
for(const name of ['client.rolldown-runtime.js','client.react.js','client.react-dom.js','client.react-dom-client.js']){
 const sub='dsh/node_modules/@deepseek-ai/dsh-client-ui-react/lib/'+name
 const e=sub.split('/').reduce((n,k)=>n.files[k],{files:tree});const b=Buffer.alloc(e.size)
 fs.readSync(fd,b,0,b.length,base+Number(e.offset));assets.set('/'+name,b)
}
fs.closeSync(fd)
assets.set('/steward.js',fs.readFileSync(new URL('../dsh-steward/client.js',import.meta.url)))
const prompts=[],sent=[];let fetchHandler
const ledger=createLedgerStub({settings:{stewardId:'root',feishu:{enabled:true,boundOpenId:'test-owner',appId:'test',boundAt:'one',boundChatId:'test-dm'}},watch:{child:{sessionId:'child'}}})
const services={attachments:{async validateImage(){ }},sessionController:{prompt:async p=>{prompts.push(p);return {accepted:true}}},connection:{fetch:{register:r=>{fetchHandler=r.fetch}}}}
const requests=new Map();const deps={ledger,requests,getCtx:()=>({get:k=>services[k]}),getStewardId:()=>ledger.state.settings.stewardId}
const images=createImageRelay({...deps,sendImage:async(dest,bytes,valid)=>{assert.ok(valid());sent.push(dest)}})
createRoute({...deps,images})()
const html='<!DOCTYPE html><meta charset=utf-8><div id="host"></div><script>const mods={},done={};window.__ModuleLoader__={load:d=>mods[d.chunk||d.id]=d.factory};function req(k){k=k.replace(/^\\.\\//,"");if(k==="react")k="client.react.js";return done[k]||(done[k]=mods[k](req))}</script>'+[...assets.keys()].map(k=>'<script src="'+k+'"></script>').join('')+'<script>('+String(async function exercise(){
 const until=async fn=>{for(let i=0;i<150;i++){if(fn())return;await new Promise(r=>setTimeout(r,50))}throw Error('timeout: '+document.body.innerText.slice(-180))}
 const send=result=>fetch('/result',{method:'POST',body:JSON.stringify(result)})
 try{
  const react=req('react'),dom=req('client.react-dom-client.js'),plugin=req('@local/dsh-steward')
  plugin.apply({locale:{bind:()=>k=>k},effect:()=>{},get:()=>null})
  dom.createRoot(document.getElementById('host')).render(react.createElement(window.__stewardInternals.OwnerImages,{sid:'root',rows:[{sessionId:'child',display:'测试子会话'}],canSendFeishu:true}))
  await until(()=>document.querySelector('summary'));document.querySelector('summary').click()
  await until(()=>document.querySelector('input[type=file]'))
  const data='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZioAAAAASUVORK5CYII='
  const f=new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],'synthetic.png',{type:'image/png'});const dt=new DataTransfer();dt.items.add(f)
  const input=document.querySelector('input[type=file]');input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}))
  await until(()=>document.querySelector('img')?.naturalWidth===1)
  const choose=v=>{const s=document.querySelectorAll('select')[1];s.value=v;s.dispatchEvent(new Event('change',{bubbles:true}))}
  const click=label=>[...document.querySelectorAll('button')].find(b=>b.textContent===label).click()
  choose('child');await until(()=>![...document.querySelectorAll('button')].find(b=>b.textContent==='发送图片').disabled);click('发送图片')
  await until(()=>document.querySelector('[role=status]')?.textContent==='宿主已接收图片'&&!document.querySelectorAll('select')[1].disabled);choose('@feishu');await until(()=>!document.querySelector('input[aria-label="图片说明"]'));click('发送图片')
  await until(()=>document.querySelector('[role=status]')?.textContent==='飞书已返回消息回执'&&![...document.querySelectorAll('button')].find(b=>b.textContent==='移除暂存').disabled);click('移除暂存');await until(()=>!document.querySelector('img'))
  const extra=document.body.appendChild(document.createElement('div'));dom.createRoot(extra).render(react.createElement(window.__stewardInternals.DispatchControls,{sid:'root'}))
  await until(()=>extra.querySelector('button'));click('查看派发记录');await until(()=>extra.textContent.includes('暂无派发记录'))
  click('新建管家助手');await until(()=>extra.querySelector('input'))
  const inputCwd=extra.querySelector('input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(inputCwd,await (await fetch('/test-cwd')).text());inputCwd.dispatchEvent(new Event('input',{bubbles:true}))
  await until(()=>![...extra.querySelectorAll('button')].find(b=>b.textContent==='申请创建').disabled)
  click('申请创建');await until(()=>extra.textContent.includes('待用户在「管家决策」'))
  await send({ok:true})
 }catch(e){await send({ok:false,why:e.message})}
})+')()</script>'
let complete
const result=new Promise(r=>{complete=r})
const server=http.createServer(async(q,res)=>{try{
 if(q.url==='/'){res.setHeader('content-type','text/html; charset=utf-8');res.end(html);return}
 if(assets.has(q.url)){res.setHeader('content-type','text/javascript');res.end(assets.get(q.url));return}
 const all=[];for await(const b of q)all.push(b);const body=Buffer.concat(all)
 if(q.url==='/api/steward'&&q.method==='POST'){const r=await fetchHandler(new Request('http://localhost/api/steward',{method:'POST',body}));res.setHeader('content-type','application/json');res.end(await r.text());return}
 if(q.url==='/test-cwd'){res.end(os.tmpdir());return}
 if(q.url==='/result'&&q.method==='POST'){complete(JSON.parse(body));res.end('ok');return}
 res.statusCode=404;res.end()
 }catch(e){res.statusCode=500;res.end(e.message)}})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'steward-image-browser-'))
const child=spawn(exe,['--headless','--disable-gpu','--disable-background-networking','--no-first-run','--disable-extensions','--user-data-dir='+temp,'http://127.0.0.1:'+server.address().port+'/'],{windowsHide:true,stdio:'ignore'})
let timer
try{
 const outcome=await Promise.race([result,new Promise((_,j)=>{timer=setTimeout(()=>j(Error('browser did not report')),35000);child.on('error',j)})])
 assert.ok(outcome.ok,outcome.why);assert.equal(prompts.length,1);assert.equal(prompts[0].sessionId,'child');assert.equal(prompts[0].content.at(-1).type,'image');assert.equal(sent.length,1);assert.equal(requests.size,1);console.log('PASS: owner panel → history → workspace input → pending helper confirmation without LLM');console.log('PASS: real host React + browser upload, 1px decoded preview, selected child image prompt, mocked bound Feishu delivery and removal')
}finally{clearTimeout(timer);server.closeAllConnections();server.close();child.kill();if(child.exitCode===null)await Promise.race([new Promise(r=>child.once('exit',r)),new Promise(r=>setTimeout(r,1200))]);if(path.dirname(path.resolve(temp))===path.resolve(os.tmpdir())&&path.basename(temp).startsWith('steward-image-browser-')){try{fs.rmSync(temp,{recursive:true,force:true,maxRetries:3,retryDelay:100})}catch{}}}
