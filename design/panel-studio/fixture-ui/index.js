// Isolated UI test only. Supplies fake transcripts and a no-op prompt transport.
export const name='steward-ui-fixture';
export const inject=['sessionQuery','sessionController'];
const fixtureId='studio-steward';const readable=new Set([fixtureId,'studio-a','studio-b']);
const label={['studio-steward']:'总管家 · 合成深对话', ['studio-a']:'Alpha · 白盒窄面板', ['studio-b']:'session-'+'unbroken-latin'.repeat(20)};
function events(id){
 if(!readable.has(id))return [];
 const total=id===fixtureId?44:2;
 return Array.from({length:total},(_,i)=>{const turn=i+1,time=1766000000000+i*5000;
 const wrap=i===43?'https://example.test/'+('abc'.repeat(60)):'';
 const msg=(role,text)=>({type:role+'/message',time,data:{message:{content:[{type:'text',text}]}}});
 return [{type:'turn/start',time,data:{turn}},msg('user','合成输入 '+turn),msg('assistant','合成回复 '+turn+'. '+wrap),{type:'turn/end',time:time+1200,data:{turn}}];}).flat();
}
export function apply(ctx){
 const q=ctx.sessionQuery,c=ctx.sessionController;const old={observe:q.observeSession,read:q.readSession,title:q.readTitleSnapshot,prompt:c.prompt};
 q.observeSession=async function(id,...args){return readable.has(id)?{events:events(id),header:{origin:'user'},dispose(){}}:old.observe.call(this,id,...args)};
 q.readSession=async function(id,...args){return readable.has(id)?{events:events(id)}:old.read.call(this,id,...args)};
 q.readTitleSnapshot=async function(id,...args){return readable.has(id)?{title:{title:label[id]}}:old.title.call(this,id,...args)};
 c.prompt=async function(request){
   if(request.sessionId!==fixtureId||request.content?.[0]?.text!=='请写一段合成验收说明')throw Error('Fixture refuses all other sends');
   return {accepted:true};
 };
 return ()=>{q.observeSession=old.observe;q.readSession=old.read;q.readTitleSnapshot=old.title;c.prompt=old.prompt};
}
