// Reproducible synthetic comparison; optional argument: checked-out baseline repository.
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {createLedgerStub,createConfirmsStub} from './helpers.mjs'
const mod=p=>import(pathToFileURL(path.resolve(process.argv[2]||'.','dsh-steward/lib/'+p+'.js')))
const {createOps}=await mod('route')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const ids=Array.from({length:10},(_,i)=>'test-'+i),history=new Map(),watch={},items=[]
for(const [idx,id] of ids.entries()){
  watch[id]={sessionId:id};items.push({sessionId:id,projections:{values:{title:id}}})
  const events=[];history.set(id,events)
  for(let i=0;i<(idx<7?35:34);i++){
    const event=(type,data)=>events.push({type,data,time:10000+i})
    event('turn/start',{turn:i})
    event('user/message',{content:'Synthetic user question '+i})
    event('assistant/message',{message:{content:('Synthetic status update. 邮箱 user@example.org. '+id+' '+i+' ').repeat(49)}})
    for(let j=0;j<(i%4===0?13:12);j++)event(j%2===0?'tool/call':'tool/result',{name:'fixture',callId:'test-'+i+'-'+j})
  }
}
const ledger=createLedgerStub({watch,settings:{stewardId:ids[0]},audit:Array.from({length:385},(_,i)=>({at:i,action:'fixture',target:'test-0'}))})
const services={sessionController:{list:async()=>({items})},sessionQuery:{
  observeSession:async id=>{await wait(8);return {events:history.get(id),dispose(){}}},
  readTitleSnapshot:async id=>{await wait(5);return {title:{title:id}}}},
  liveshareShares:{list:async()=>{await wait(1250);return {shares:[]}}}}
const ops=createOps({getCtx:()=>({get:k=>services[k]}),ledger,getStewardId:()=>ids[0],confirms:createConfirmsStub()})
const results=[]
for(let n=0;n<3;n++){
  const st=performance.now();await ops.handle('snapshot',{});const snapshotMs=performance.now()-st
  let max=0,last=performance.now();const tick=()=>{const now=performance.now();max=Math.max(max,now-last);last=now}
  const timer=setInterval(tick,5),start=performance.now()
  const v=await ops.handle('diagnostics',{action:'preview',paged:true},{ownerHttp:true})
  tick();clearInterval(timer);if(!v.ok)throw Error(v.error?.code)
  const json=v.value.json??ops.downloadPreview(v.value.id)
  const data=JSON.parse(json),chars=json.length
  if(data.sessions.length!==10||data.audit.length!==385||json.includes('user@example.org'))throw Error('fixture integrity')
  const {exportedAt,performance:stats,...comparable}=data
  results.push({snapshotMs:+snapshotMs.toFixed(1),exportMs:+(last-start).toFixed(1),maxTimerGapMs:+max.toFixed(1),bytes:Buffer.byteLength(json),characters:chars,
    firstResponseBytes:Buffer.byteLength(JSON.stringify(v)),turns:data.sessions.reduce((s,r)=>s+r.turns.length,0),interactions:data.sessions.reduce((s,r)=>s+r.interactions.length,0),
    identicalContentCheck:(await import('node:crypto')).createHash('sha256').update(JSON.stringify(comparable)).digest('hex').slice(0,12)})
  await wait(1850)
}
console.log(JSON.stringify(results))
