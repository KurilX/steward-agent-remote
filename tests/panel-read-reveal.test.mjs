import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createPanelReveal,createPanelReadReveal} from '../dsh-steward/lib/panel-read-reveal.js'
import {createTools} from '../dsh-steward/lib/tools.js'
import {createOps} from '../dsh-steward/lib/route.js'
import {createLedgerStub} from './helpers.mjs'

function fixture(){
 let time=20,calls=0, changed=false;
 const ledger=createLedgerStub({settings:{stewardId:'owner'},watch:{w:{sessionId:'w',alias:'QA'}}}), qrReveal=createPanelReveal(()=>time), agent={id:'owner'};
 const approved={shareId:'valid-share',sessionId:'owner',link:'https://localhost/qa-secret',expiresAt:Date.now()+60000}
 const ctx={get:n=>({agents:{get:id=>id==='owner'?agent:null},remoteAccess:{allows:()=>true},liveshareShares:{list:async()=>({shares:[changed?{...approved,link:approved.link+'2'}:approved,{...approved,shareId:'another',sessionId:'other'}]})}}[n])};
 const deps={getStewardId:()=>ledger.snapshot().settings.stewardId,getCtx:()=>ctx,ledger,revisions:new Map([['w',100]]),qrReveal,renderShareQr:async()=>{calls++;return '<svg></svg>'}};
 return {ledger,agent,qrReveal,approved,renderCount:()=>calls,expire:()=>{time+=121000},deps,setChangedAfterRender:()=>{deps.renderShareQr=async()=>{changed=true;return '<svg></svg>'}}, tools:new Map(createPanelReadReveal(deps).map(x=>[x.name,x]))}
}
test('bounded follow read responds to revision change and denies foreign agents; no transcript or stream',async()=>{
 const x=fixture(), tool=x.tools.get('steward_follow_read');
 const initial=JSON.parse((await tool.execute({session:'QA'},{agent:x.agent})).message);assert.match(initial.cursor,/^[a-f0-9]{16}:100$/);assert.equal(initial.changed,null)
 assert.deepEqual(JSON.parse((await tool.execute({session:'QA',since:initial.cursor},{agent:x.agent})).message),{...initial,changed:false})
 x.deps.revisions.set('w',101);assert.equal(JSON.parse((await tool.execute({session:'QA',since:initial.cursor},{agent:x.agent})).message).changed,true)
 assert.match((await tool.execute({session:'QA'},{agent:{id:'owner'}})).message,/仅已绑定/)
 x.ledger.state.watch.other={sessionId:'other',alias:'QA'};assert.match((await tool.execute({session:'QA'},{agent:x.agent})).message,/重名/)
})
test('owner QR request is only a short panel notice; no token or QR past the owner route',async()=>{
 const x=fixture(),ops=createOps(x.deps), t=x.tools.get('steward_share_qr_reveal');
 await t.execute({shareId:'valid-share'},{agent:x.agent});assert.equal(x.qrReveal.pending('owner'),false)
 const result=await t.execute({},{agent:x.agent});assert.doesNotMatch(result.message,/qa-secret|valid-share|<svg/)
 assert.equal(x.qrReveal.pending('other'),false);assert.equal(x.qrReveal.pending('owner'),true)
 assert.equal((await ops.handle('share.qr',{action:'notice'})).error.code,'steward/owner-only')
 assert.equal((await ops.handle('share.qr',{shareId:'valid-share'})).error.code,'steward/owner-only')
 assert.equal(x.renderCount(),0)
 assert.deepEqual((await ops.handle('share.qr',{action:'notice'},{ownerHttp:true})).value,{pending:true})
 assert.equal((await ops.handle('share.qr',{link:x.approved.link},{ownerHttp:true})).ok,false)
 assert.equal((await ops.handle('share.qr',{shareId:'another'},{ownerHttp:true})).ok,false)
 assert.deepEqual((await ops.handle('share.qr',{shareId:'valid-share'},{ownerHttp:true})).value,{qr:'<svg></svg>'})
 assert.equal(x.qrReveal.pending('owner'),false);assert.equal(x.renderCount(),1)
 await t.execute({},{agent:x.agent});x.expire();assert.equal(x.qrReveal.pending('owner'),false)
 const stale=fixture();stale.setChangedAfterRender();const res=await createOps(stale.deps).handle('share.qr',{shareId:'valid-share'},{ownerHttp:true});
 assert.equal(res.ok,false);assert.ok(!('value'in res))
})

test('legacy share discovery is a count, not an alternate way to extract QR-equivalent credentials',async()=>{
 const x=fixture(), defs=new Map(), ctx=x.deps.getCtx()
 const tools=createTools({...x.deps,getCtx:()=>({...ctx,tools:{register(d){defs.set(d.name,d);return ()=>defs.delete(d.name)}}})})
 const v=await defs.get('steward_share').execute({action:'list'})
 assert.match(v.message,/1 个分享/);assert.doesNotMatch(v.message,/http|qa-secret|valid-share|another/)
 assert.equal(v.link,''); tools.dispose()
})
