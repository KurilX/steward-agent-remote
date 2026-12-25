import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const src=fs.readFileSync(new URL('../dsh-steward/client.js',import.meta.url),'utf8').replaceAll('\r\n','\n')
function take(start,end){
 const i=src.indexOf(start),j=src.indexOf(end,i)
 assert.ok(i>=0&&j>i,start)
 return src.slice(i,j)+end
}
const req=take('    async function call(op, body, signal) {','\n    }')
const owner=take('    function localOrchestrationOwner(access) {','\n    }')
const render=take('          const renderPlan = () => {','\n          };')
const send=take('          const sendPlan = async (input) => {','\n          };')
function view(access,share=false){
 const planned={id:'fixture',status:'planned',at:Date.now()+1000,label:'待执行',text:'合成任务'},snapshot={jobs:[planned]}
 const sandbox={access,accessRef:{current:access},snapshot,historyMode:false,busy:false,stewardId:'owner',draftJob:'待执行',whenJob:'',t:k=>k,autoFor:()=>false,composer:{current:null},renderMemos:()=>null,renderGrouped:(rows,group)=>group(rows),
   h:(tag,props,...children)=>({tag,props,children}),__DSH_LIVESHARE_VIEWER__:share}
 const selected=vm.runInNewContext(owner+'\n'+send+'\n'+render+'\nrenderPlan()',sandbox)
 const flatten=x=>Array.isArray(x)?x.flatMap(flatten):x?.tag?[x,...flatten(x.children)]:[]
 return flatten(selected).filter(x=>x.tag==='button').map(x=>x.children.join(''))
}

test('native plan always uses the authenticated HTTP transport, other readonly snapshot stays on RPC',async()=>{
 const sent=[]
 const plan=vm.runInNewContext(req+'\ncall',{
   API:'/api/steward',runtimeCtx:{get:()=>({rpc:{async call(...x){sent.push(['rpc',...x]);return {ok:true,value:2}}}})},
   fetch:async (url,options)=>{sent.push(['HTTP',url,JSON.parse(options.body)]);return {ok:true,json:async()=>({ok:true,value:1})}},
   unwrapResult:r=>r.value,
 })
 assert.equal(await plan('plan',{action:'run',id:'fixture'}),1)
 assert.equal(await plan('snapshot',{}),2)
 assert.deepEqual(sent[0],['HTTP','/api/steward',{op:'plan',body:{action:'run',id:'fixture'}}])
 assert.equal(sent[1][0],'rpc')
})

test('actual schedule renderer exposes no mutation buttons to guest or read-only owner',()=>{
 const forbidden=/立即执行|加入排班|现在执行|取消排班/
 for(const [access,shared] of [[{mode:'viewer',readOnly:false},false],[{mode:'owner',readOnly:true},false],[{mode:'owner',readOnly:false},true]])
   assert.doesNotMatch(view(access,shared).join('|'),forbidden)
 assert.match(view({mode:'owner',readOnly:false}).join('|'),/现在执行\|取消排班/)
})

