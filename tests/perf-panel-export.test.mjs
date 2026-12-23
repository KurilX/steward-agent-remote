import test from 'node:test'
import assert from 'node:assert/strict'
import {createOps,createRoute} from '../dsh-steward/lib/route.js'
import {createExportReview,EXPORT_PAGE} from '../dsh-steward/lib/export-review.js'
import {createPerfStats} from '../dsh-steward/lib/perf-read.js'
import {createConfirmsStub,createCtxStub,createLedgerStub} from './helpers.mjs'
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const defer=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
const owner={ownerHttp:true}
function setup(services={},extra={},initial={}){
 const ledger=createLedgerStub(initial),deps={ledger,getCtx:()=>createCtxStub(services),getStewardId:()=>null,confirms:createConfirmsStub(),...extra}
 return {ops:createOps(deps),ledger,deps}
}
test('slow optional shares do not stall rows; late share result appears, identical overlapping reads coalesce',async()=>{
 const shares=defer();let shareCalls=0,listCalls=0
 const {ops}=setup({liveshareShares:{list:()=>{shareCalls++;return shares.promise}},
   sessionController:{list:()=>{listCalls++;return {items:[]}}}},{shareBudgetMs:25})
 const results=await Promise.all(Array.from({length:6},()=>ops.handle('snapshot',{})))
 assert.equal(listCalls,1);assert.equal(shareCalls,1)
 assert.ok(results.every(r=>r.ok && Array.isArray(r.value.rows) && r.value.sharesError))
 const again=await ops.handle('snapshot',{});assert.equal(shareCalls,1);assert.ok(again.value.sharesError)
 shares.resolve({shares:[{shareId:'demo',link:'synthetic'}]});await wait(2)
 const fresh=await ops.handle('snapshot',{since:again.value.cursor});assert.equal(fresh.value.shares[0].shareId,'demo');assert.equal(fresh.value.sharesError,null)
})
test('cold snapshots stay usable, dedupe hung adapters, recover with a bounded probe, ignore very late results',async()=>{
 const host=defer();let calls=0
 const {ops}=setup({sessionController:{list:()=>{
   calls++;return calls===1?host.promise:{items:[{sessionId:'root',projections:{values:{title:'recovered title'}}}]}
 },state:()=>({active:true,running:false,queue:[],pendingInput:[]})}},{snapshotStageMs:25,snapshotRetryMs:45},
 {settings:{stewardId:'root'},watch:{root:{sessionId:'root',alias:'Saved steward'}}})
 const cold=await ops.handle('snapshot',{});assert.ok(cold.ok)
 assert.equal(cold.value.rows[0].display,'Saved steward')
 assert.ok(cold.value.snapshotHealth.includes('snapshotDirectory'))
 const immediate=await ops.handle('snapshot',{since:cold.value.cursor});assert.ok(immediate.ok);assert.equal(calls,1);assert.deepEqual(immediate.value.removed,[])
 await wait(65)
 const fresh=await ops.handle('snapshot',{});assert.equal(fresh.value.rows[0].title,'recovered title');assert.deepEqual(fresh.value.snapshotHealth,[])
 host.resolve({items:[{sessionId:'root',projections:{values:{title:'stale title'}}}]});await wait(5)
 const late=await ops.handle('snapshot',{});assert.equal(late.value.rows[0].title,'recovered title')
 assert.equal(calls,3)
})
test('a timed-out source fails closed with progress; retry does not duplicate unresolved reads; a different session still exports',async()=>{
 let calls=0,dispose=0
 const hung=defer(), {ops}=setup({sessionQuery:{observeSession:async id=>{calls++;return id==='slow'?hung.promise:{events:[]}}}},{exportReadMs:45},
 {watch:{slow:{sessionId:'slow'},ok:{sessionId:'ok'}}})
 const exportOne=(id,token)=>ops.handle('diagnostics',{action:'preview',sessionId:id,token},owner)
 const p=exportOne('slow','a');await wait(10)
 assert.deepEqual((await ops.handle('diagnostics',{action:'status',token:'a'},owner)).value,{stage:'collect',done:0,total:1})
 assert.equal((await ops.handle('diagnostics',{action:'status',token:'b'},owner)).value.stage,'idle')
 assert.equal((await exportOne('slow','b')).error.code,'steward/export-busy')
 assert.match((await p).error.message,/超时/)
 assert.equal((await exportOne('slow','c')).ok,false);assert.equal(calls,1)
 assert.ok((await exportOne('ok','d')).ok);hung.resolve({events:[],dispose(){dispose++}});await wait(2);assert.equal(dispose,1)
})
test('large frozen preview pages concatenate byte-for-byte (including emoji); direct download is owner-only and removes sensitive data',async()=>{
 const log='example@example.net '+('文件🪡 alternate line. '.repeat(3200))
 const logger={records:[{message:log}]},svc={}, {ops,deps}=setup(svc,{logger})
 let http;svc.connection={fetch:{register:r=>{http=r.fetch}}};createRoute({...deps,ops})()
 const denied=await ops.handle('diagnostics',{action:'download',ownerHttp:true});assert.equal(denied.ok,false)
 const call=(body)=>http(new Request('http://localhost/api/steward',{method:'POST',body:JSON.stringify({op:'diagnostics',body})}))
 const started=await (await call({action:'preview',paged:true})).json(),v=started.value
 assert.equal(v.json,undefined);assert.ok(v.pages>1);assert.ok(v.chunk.length<=EXPORT_PAGE+1)
 const parts=[v.chunk];for(let page=1;page<v.pages;page++)parts.push((await (await call({action:'page',id:v.id,page})).json()).value.chunk)
 const raw=await call({action:'download',id:v.id});assert.match(raw.headers.get('content-disposition'),/attachment/)
 const json=await raw.text();assert.equal(json,parts.join(''));assert.ok(!json.includes('example@example'));assert.ok(!json.includes('\uFFFD'));assert.equal(JSON.parse(json).logs.length,1)
 assert.equal((await call({action:'download',id:'missing'})).status,409)
})
test('hung optional AI releases owner, never converts local-only masking into a completed review',async()=>{
 const review=createExportReview({reviewMs:35}),p=await review.prepare({text:'fixture'})
 const ctx={get:n=>n==='agentDefaultModel'?{currentSelection:()=>({provider:'p',model:'m'})}:n==='llm'?{async *stream(){await new Promise(()=>{})}}:null}
 const reply=await review.act({id:p.id,action:'review'},ctx,null,'a');assert.equal(reply.status,'unavailable');assert.equal(review.download(p.id),p.json)
})
test('aggregate performance data has no identifiers or arbitrary keys',()=>{
 const p=createPerfStats();p.note('sensitive-value',100);p.note('snapshot',10.49);p.note('snapshot',23.4,true)
 assert.deepEqual(p.snapshot(),{snapshot:{count:2,failures:1,lastMs:23,maxMs:23}})
})
