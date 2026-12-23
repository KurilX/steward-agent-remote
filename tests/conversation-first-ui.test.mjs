import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

const source=readFileSync(new URL('../dsh-steward/client.js',import.meta.url),'utf8')
const owner={mode:'owner',readOnly:false}
function harness(){
  let mod,at=0
  const slots=[],react={createElement:(type,props,...children)=>({type,props:props||{},children}),
    useState:init=>{const n=at++;if(!(n in slots))slots[n]=typeof init==='function'?init():init;return [slots[n],v=>{slots[n]=typeof v==='function'?v(slots[n]):v}]},
    useRef:init=>{const n=at++;if(!(n in slots))slots[n]={current:init};return slots[n]},useEffect:()=>{},useMemo:fn=>fn(),useCallback:fn=>fn}
  const requests=[],rpc=[],sandbox={window:{__ModuleLoader__:{load:m=>{mod=m}}},fetch:async (url,opt)=>{requests.push([url,JSON.parse(opt.body)]);return {ok:true,json:async()=>({ok:true,value:{}})}}}
  vm.runInNewContext(source,sandbox);mod.factory(()=>react).apply({locale:{bind:()=>k=>k},effect:()=>{},get:()=>({rpc:{call:(...args)=>{rpc.push(args)}}})})
  const ui=sandbox.__stewardInternals
  return {ui,sandbox,requests,rpc,slots,render:()=>{at=0;return ui.PanelApp()}}
}
function find(n,type,out=[]){if(Array.isArray(n)){for(const ch of n)find(ch,type,out)}else if(n&&typeof n==='object'){
  if(n.type===type)out.push(n);for(const ch of n.children||[])find(ch,type,out)}return out}
test('owner receipts use the newest durable record per id; reject malformed capability instead of reporting off',()=>{
  const {ui}=harness(),raw={enabled:false,supported:true,jobs:[{id:'A',version:2,updatedAt:2,label:'ack',detail:'ok'},{id:'A',version:1,updatedAt:4,label:'stale'},{id:'B',version:1,updatedAt:5,label:'new'}]}
  const result=ui.orchestrationView(raw)
  assert.equal(result.jobs.length,2);assert.equal(result.jobs[0].id,'B');assert.equal(result.jobs[1].label,'ack')
  assert.throws(()=>ui.orchestrationView({supported:true,jobs:[]}))
  assert.throws(()=>ui.orchestrationView(null))
})
test('one component on the active owner surface, none on child chat or either share; no RPC fallback',async()=>{
  const app=harness(),{ui,slots,sandbox}=app
  app.render()
  slots[0]={stewardId:'root',rows:[{sessionId:'root',display:'Root',status:'idle'},{sessionId:'kid',display:'Kid',status:'idle'}],settings:{},cursor:'1'}
  slots[5]='root'
  const components=()=>find(app.render(),ui.OwnerOrchestration)
  slots[34]='chat';assert.equal(components().length,1);assert.equal(components()[0].props.compact,true)
  slots[5]='kid';assert.equal(components().length,0)
  slots[34]='settings';assert.equal(components().length,1);assert.equal(components()[0].props.compact,false)
  slots[34]='more';assert.equal(components().length,0)
  slots[34]='settings';sandbox.__DSH_LIVESHARE_VIEWER__={shareId:'read'};assert.equal(components().length,0)
  delete sandbox.__DSH_LIVESHARE_VIEWER__
  for(const readOnly of [true,false]){slots[37]={mode:'viewer',readOnly};assert.equal(components().length,0);assert.equal(ui.localOrchestrationOwner(slots[37]),false)}
  assert.equal(ui.localOrchestrationOwner(owner),true)
  await ui.call('supervisor.orchestration',{action:'get'});assert.equal(app.rpc.length,0);assert.equal(app.requests[0][0],'/api/steward')
})

// Opt-in local browser smoke. Uses the already installed DSH React and Edge, synthetic
// data and an ephemeral loopback-only fixture. No user profile, network install or SDK key.
test('installed DSH React + browser: rollout, unknown receipts, narrow/wide, read-only and hidden views',{skip:!process.env.STEWARD_TEST_ASAR||!process.env.STEWARD_TEST_EDGE,timeout:50000},async()=>{
  const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path'),http=await import('node:http'),{spawn}=await import('node:child_process')
  const fd=fs.openSync(process.env.STEWARD_TEST_ASAR,'r'),header=Buffer.alloc(16),assets=new Map()
  try{
    fs.readSync(fd,header,0,16,0);const data=Buffer.alloc(header.readUInt32LE(12));fs.readSync(fd,data,0,data.length,16)
    const tree=JSON.parse(data).files,base=8+header.readUInt32LE(4)
    for(const name of ['client.rolldown-runtime.js','client.react.js','client.react-dom.js','client.react-dom-client.js']){
      const entry=('dsh/node_modules/@deepseek-ai/dsh-client-ui-react/lib/'+name).split('/').reduce((n,k)=>n.files[k],{files:tree})
      const bytes=Buffer.alloc(entry.size);fs.readSync(fd,bytes,0,bytes.length,base+Number(entry.offset));assets.set('/'+name,bytes)
    }
  }finally{fs.closeSync(fd)}
  assets.set('/steward.js',source)
  const script=async function(){
    const until=async fn=>{for(let i=0;i<120;i++){if(fn())return;await new Promise(r=>setTimeout(r,32))}throw Error('Timeout: '+document.body.innerText.slice(0,200))}
    const check=(v,why)=>{if(!v)throw Error(why)}
    try{
      const react=req('react'),dom=req('client.react-dom-client.js'),plugin=req('@local/dsh-steward')
      plugin.apply({locale:{bind:()=>k=>k},effect:()=>{},get:()=>null})
      const ui=window.__stewardInternals,host=document.querySelector('main'),root=dom.createRoot(host),owner={mode:'owner',readOnly:false}
      const nativeFetch=window.fetch,requests=[]
      let table={enabled:false,supported:true,reason:'',jobs:[]},failWrite=false,late=null
      window.fetch=async(url,o)=>{if(url!='/api/steward')return nativeFetch(url,o);const body=JSON.parse(o.body);check(body.op==='supervisor.orchestration','wrong route');requests.push(body.body)
        if(body.body.action==='configure'){table.enabled=body.body.enabled;if(failWrite)throw Error('lost receipt')}
        if(late)return new Promise(r=>{late.resolve=r})
        return {ok:true,json:async()=>({ok:true,value:JSON.parse(JSON.stringify(table))})}}
      const show=(key,compact=false,access=owner)=>root.render(react.createElement(ui.OwnerOrchestration,{key,sid:'root',access,compact,t:k=>ui.zh[k]}))
      const txt=k=>ui.zh[k],buttons=()=>[...host.querySelectorAll('button')],btn=k=>buttons().find(n=>n.textContent===txt(k)),click=k=>{const n=btn(k);check(n&&!n.disabled,k);n.click()}
      const css=document.createElement('style');css.textContent=ui.CSS;document.head.append(css)
      show('settings');await until(()=>btn('orchEnable')&&!btn('orchEnable').disabled)
      check(requests.every(r=>r.action==='get'),'mount configured')
      failWrite=true;click('orchEnable');await until(()=>host.textContent.includes(txt('orchWriteError')))
      check(!btn('orchEnable')&&!btn('orchDisable'),'ambiguous write allowed re-submit');failWrite=false
      click('orchRefresh');await until(()=>btn('orchDisable'));click('orchDisable');await until(()=>btn('orchEnable'))
      const long='同步任务ABCD_'.repeat(28);table.jobs=[{id:'T-015',label:long,detail:'已入队，未接单',version:2,updatedAt:3},{id:'T-015',label:'过时',detail:'过时',version:1,updatedAt:10}]
      table.latestReceipt='已入队，未接单';click('orchRefresh');await until(()=>host.querySelectorAll('li').length===1)
      host.querySelector('details').open=true
      for(const width of [320,928]){host.style.width=width+'px';check(host.getBoundingClientRect().width===width,'viewport not exercised');check(host.scrollWidth<=width+1,'horizontal overflow '+width)}
      table.supported=false;table.reason='没有受限工具会话';click('orchRefresh');await until(()=>host.textContent.includes(table.reason));check(!btn('orchEnable'),'unsupported host enabled')
      show('chat',true);await until(()=>host.querySelector('[data-stw-orchestration=receipt]'));check(host.querySelectorAll('details').length===1&&!host.querySelector('button'),'chat management controls appeared')
      late={};show('race',true);await until(()=>late.resolve)
      const before=requests.length;show('view',false,{mode:'viewer',readOnly:false});await until(()=>host.children.length===0)
      late.resolve({ok:true,json:async()=>({ok:true,value:table})});await new Promise(r=>setTimeout(r,100))
      check(!host.textContent.trim()&&requests.length===before,'owner result leaked to share')
      await nativeFetch('/result',{method:'POST',body:JSON.stringify({ok:true})})
    }catch(e){await fetch('/result',{method:'POST',body:JSON.stringify({ok:false,error:e.message})})}
  }
  let finish;const outcome=new Promise(r=>{finish=r}),s=http.createServer(async(q,r)=>{
    if(q.url==='/'){r.setHeader('Content-Type','text/html;charset=utf-8');r.end('<!doctype html><html><meta charset=utf-8><main class="stw-page"></main><script>const defs={},done={};window.__ModuleLoader__={load:d=>defs[d.chunk||d.id]=d.factory};function req(k){k=k.replace(/^\\.\\//,"");if(k==="react")k="client.react.js";return done[k]||(done[k]=defs[k](req))}</script>'+[...assets.keys()].map(k=>'<script src="'+k+'"></script>').join('')+'<script>('+script+')()</script>');return}
    if(assets.has(q.url)){r.setHeader('Content-Type','text/javascript');r.end(assets.get(q.url));return}
    if(q.url==='/result'){const chunks=[];for await (const c of q)chunks.push(c);finish(JSON.parse(Buffer.concat(chunks)));r.end();return}
    r.statusCode=404;r.end()
  })
  await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r))
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'stw-orchestration-ui-'))
  const child=spawn(process.env.STEWARD_TEST_EDGE,['--headless','--disable-gpu','--disable-background-networking','--disable-sync','--disable-component-update','--no-first-run','--disable-extensions','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--user-data-dir='+profile,'http://127.0.0.1:'+s.address().port+'/'],{windowsHide:true,stdio:'ignore'})
  let timer;try{const res=await Promise.race([outcome,new Promise((_,j)=>{timer=setTimeout(()=>j(Error('No browser result')),35000);child.once('error',j)})]);assert.ok(res.ok,res.error)}
  finally{clearTimeout(timer);s.closeAllConnections();s.close();child.kill();await Promise.race([new Promise(r=>child.once('close',r)),new Promise(r=>setTimeout(r,1000))]);if(path.dirname(path.resolve(profile))===path.resolve(os.tmpdir())&&path.basename(profile).startsWith('stw-orchestration-ui-')){try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:2,retryDelay:100})}catch{}}}
})