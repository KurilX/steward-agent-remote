import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createPanelAppearanceActions} from '../dsh-steward/lib/panel-appearance-actions.js'
import {createLedgerStub} from './helpers.mjs'

const cfg={appId:'cli_1234567890abcdef',avatarUrl:'https://open.feishu.cn/img/fake.png?private=test-sentinel'}
const a=(source='text',text='月桂')=>({action:'apply',source,...(source==='text'?{text}:{})})
function f({settings={},onRequest=async()=>'allowed-once',scope}={}){
  const ledger=createLedgerStub({settings:{stewardId:'owner',...settings}}), agent={id:'owner'}, exec={agent,callId:'native-123',signal:new AbortController().signal}
  let approved=0
  const ctx={get:name=>name==='agents'?{get:id=>id==='owner'?agent:null}:name==='approval'?{request:async req=>{
    approved++;assert.equal(req.agent,agent);assert.equal(req.toolName,'steward_avatar');return onRequest(req,ledger)
  }}:name==='remoteAccess'?scope:undefined}
  const [tool]=createPanelAppearanceActions({getCtx:()=>ctx,ledger,getStewardId:()=>ledger.state.settings.stewardId})
  return {ledger,agent,exec,approved:()=>approved,run:(args,override)=>tool.execute(args,override??exec)}
}
test('preview/inspect are really read-only; never reveal stored URLs, paths, data or app ID',async()=>{
  const x=f({settings:{feishu:cfg,stewardAvatar:'https://example.com/secret-key',followBotAvatar:false}})
  const original=JSON.stringify(x.ledger.snapshot())
  for(const args of [{action:'inspect'},{action:'preview',source:'text',text:'月桂'},{action:'preview',source:'bot'}]){
    const res=await x.run(args);assert.ok(res.done&&!res.changed);assert.doesNotMatch(res.message,/https|example|fake\.png|sentinel|cli_/i)
  }
  assert.equal(JSON.stringify(x.ledger.snapshot()),original);assert.equal(x.approved(),0)
})
test('invalid strings, keys and explicit payloads cannot supply URLs, file paths or approvals',async()=>{
  const x=f()
  for(const arg of [a('text','https://'),a('text','x.com'),a('text','x/y'),a('text','💥\u202e'),a('text','123456789'),
    a('text','  '),{...a('bot'),text:'evil'},{...a(),confirmToken:'can-I-approve'},{action:'inspect',source:'text'},{action:'run'}]){
    assert.equal((await x.run(arg)).done,false)
  }
  assert.equal(x.approved(),0);assert.equal(x.ledger.state.audit.length,0)
})
test('short text writes only after exact host allowed-once; readback + idempotence + audit do not leak image payload',async()=>{
  const x=f({settings:{stewardAvatar:'https://example.com/token',followBotAvatar:false},onRequest:async req=>{
    assert.match(req.reason,/月桂/);assert.doesNotMatch(req.reason,/token|https/);return 'allowed-once'
  }})
  const r=await x.run(a());assert.ok(r.done&&r.changed);assert.equal(x.ledger.state.settings.stewardAvatar,'月桂')
  assert.equal(x.ledger.state.settings.followBotAvatar,false);assert.equal(x.ledger.state.audit.length,1);assert.equal(x.ledger.state.audit[0].confirmation,'host-allowed-once')
  assert.equal(x.ledger.state.audit[0].before.custom,true);assert.doesNotMatch(JSON.stringify(x.ledger.state.audit),/token|https|月桂/)
  assert.equal((await x.run(a())).changed,false);assert.equal((await x.run(a('text','不同'))).done,false)
  assert.equal((await x.run(a(),{...x.exec,callId:'new'})).changed,false)
  assert.match((await x.run({action:'inspect'})).message,/月桂/);assert.equal(x.approved(),1);assert.equal(x.ledger.state.audit.length,1)
})
test('follow uses existing configured cache only; manual restores the prior text, and clear persists',async()=>{
  const x=f({settings:{stewardAvatar:'梅',followBotAvatar:false,feishu:cfg}})
  const follow=await x.run(a('bot'));assert.ok(follow.changed);assert.match(follow.message,/缓存/);assert.equal(x.ledger.state.settings.stewardAvatar,'梅');assert.equal(x.ledger.state.settings.followBotAvatar,true)
  const manual=await x.run(a('manual'),{...x.exec,callId:'other'});assert.ok(manual.changed);assert.equal(x.ledger.state.settings.followBotAvatar,false);assert.match(manual.message,/梅/)
  const clear=await x.run(a('clear'),{...x.exec,callId:'clear'});assert.ok(clear.changed);assert.equal(x.ledger.state.settings.stewardAvatar,null);assert.equal(x.ledger.state.settings.followBotAvatar,false)
  assert.equal(x.ledger.state.audit.length,3);assert.deepEqual(x.ledger.state.audit.map(z=>z.before.follow),[false,true,false])
})
test('no cache, invalid origins, credentials in URL and foreign cached custom URLs cannot be enabled',async()=>{
  for(const avatarUrl of ['', 'http://open.feishu.cn/a','https://feishu.cn.evil.test/xx','https://u:pw@open.feishu.cn/a','https://127.0.0.1/','data:text/html,abc','https://feishu.cn:8443/a']){
    const x=f({settings:{feishu:{...cfg,avatarUrl}}});assert.equal((await x.run(a('bot'))).done,false);assert.equal(x.approved(),0)
  }
  const x=f({settings:{stewardAvatar:'https://link.test/local',followBotAvatar:true}})
  assert.equal((await x.run(a('manual'))).done,false);assert.equal(x.approved(),0)
})
test('forged owner/scope/parent/stale approval/missing approval or permanent consent cannot write',async()=>{
  for(const decision of [undefined,'allowed','allowed-always','denied',{allowed:true}]){
    const x=f({onRequest:async()=>decision});assert.equal((await x.run(a())).done,false);assert.equal(x.ledger.state.audit.length,0)
  }
  const x=f()
  for(const ctx of [{agent:{id:'owner'},callId:'x'},{...x.exec,parent:{}},{...x.exec,signal:AbortSignal.abort()},{...x.exec,callId:''}]){
    assert.equal((await x.run(a(),ctx)).done,false)
  }
  assert.equal(x.approved(),0)
  const y=f({scope:{allows:()=>false}});assert.equal((await y.run(a())).done,false);assert.equal(y.approved(),0)
  const z=f({onRequest:async(req,ledger)=>{ledger.state.settings.stewardId='other';return 'allowed-once'}});assert.equal((await z.run(a())).done,false);assert.equal(z.ledger.state.audit.length,0)
})
test('pending approval does not clobber concurrent avatar edit or switch to another bot',async()=>{
  const text=f({onRequest:async(_,ledger)=>{ledger.state.settings.stewardAvatar='春';return 'allowed-once'}})
  assert.equal((await text.run(a())).done,false);assert.equal(text.ledger.state.settings.stewardAvatar,'春')
  const bot=f({settings:{feishu:{...cfg},followBotAvatar:false},onRequest:async(_,ledger)=>{ledger.state.settings.feishu.appId='cli_0000000000000000';return 'allowed-once'}})
  assert.equal((await bot.run(a('bot'))).done,false);assert.equal(bot.ledger.state.settings.followBotAvatar,false)
})
