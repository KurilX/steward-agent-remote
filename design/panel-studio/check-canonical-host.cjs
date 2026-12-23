const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.STUDIO_PLAYWRIGHT||'playwright');
const o=process.env.STUDIO_TEST_OUTPUT,home=process.env.STUDIO_TEST_HOME;
const tabs=['summary','list','chat','plan','more','settings'];
(async()=>{
 const url=new URL(process.env.STUDIO_TEST_URL);assert.equal(url.hostname,'127.0.0.1');
 const ledger=()=>JSON.parse(fs.readFileSync(path.join(home,'state/dsh-steward/ledger.json'),'utf8'));
 assert.deepEqual(Object.keys(ledger().watch).sort(),['studio-a','studio-b','studio-steward'],'fixture only');
 const browser=await chromium.launch({channel:process.env.STUDIO_BROWSER||'chrome',headless:true,args:['--disable-background-networking']});
 try{
 const browserContext=await browser.newContext({locale:'zh-CN',viewport:{width:1100,height:900},colorScheme:'dark'});const page=await browserContext.newPage();
 page.setDefaultTimeout(10000);const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const opener=p=>p.getByRole('button',{name:'总管家',exact:true});
 async function enter(p){
   await opener(p).waitFor();
   for(let i=0;i<7;i++){let m=p.getByRole('dialog');if(await m.count()&&await m.first().isVisible()){const b=m.getByRole('button',{name:'继续',exact:true});if(await b.count()){if(await b.isEnabled())await b.click({timeout:900}).catch(()=>{});}else if(await m.getByText('开始使用',{exact:true}).count())await p.keyboard.press('Escape');}await p.waitForTimeout(260);}
   if(!await p.locator('.stw-page').isVisible())await opener(p).click();
   await p.locator('.stw-page').waitFor();
 }
 const tab=(p,t)=>p.locator('#stw-tab-'+t).click(), pane=(p,t)=>p.locator('#stw-tabpanel-'+t);
 await page.goto(url.href);await enter(page);
 const root=page.locator('.stw-page'), turns=pane(page,'chat').locator('[data-turn-key]');
 await tab(page,'chat');await turns.first().waitFor();const initial=await turns.count();assert(initial>=24);
 if(process.env.STUDIO_BASELINE==='1'){
   const pairs=[await pane(page,'chat').getByRole('button',{name:'查看派发记录',exact:true}).count(),await pane(page,'chat').getByRole('button',{name:'新建管家助手',exact:true}).count()];
   await page.reload();await enter(page);await tab(page,'chat');await turns.first().waitFor();
   const after=[await pane(page,'chat').getByRole('button',{name:'查看派发记录',exact:true}).count(),await pane(page,'chat').getByRole('button',{name:'新建管家助手',exact:true}).count()];
   console.log(JSON.stringify({baseline:true,initial,pairs,after}));return;
 }
 assert.equal(await root.getByText('界面选型 · 三套预览',{exact:true}).count(),0);
 for(const n of ['查看派发记录','新建管家助手'])assert.equal(await pane(page,'chat').getByRole('button',{name:n,exact:true}).count(),0);
 const older=pane(page,'chat').getByRole('button',{name:'加载更多之前的上下文',exact:true});await older.click();await page.waitForFunction(()=>document.querySelectorAll('#stw-tabpanel-chat [data-turn-key]').length>=44);const allTurns=await turns.count();
 // Send exactly one plain synthetic input through the real plugin composer. The fixture prompt accepts no other text.
 const started=(ledger().audit||[]).filter(a=>a.action==='ask').length;
 const box=pane(page,'chat').locator('.stw-composer-input');await box.fill('请写一段合成验收说明');await box.press('Enter');
 for(let k=0;k<35&&(ledger().audit||[]).filter(a=>a.action==='ask').length===started;k++)await page.waitForTimeout(130);
 const asks=ledger().audit.filter(a=>a.action==='ask');assert.equal(asks.length,started+1);assert.equal(asks.at(-1).target,'studio-steward');assert.equal(ledger().longQueries.length,15);
 const noButtons=()=>root.getByRole('button',{name:/查看派发记录|新建管家助手|界面选型/}).count();
 await tab(page,'more');assert.equal(await noButtons(),0);assert.equal(await root.locator('.stw-helper-management').count(),0);
 // Confirm explicit commands still work without exposing an alternate management widget.
 const control=async text=>await page.evaluate(async text=>{
   const r=await fetch('/api/steward',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({op:'owner.ask',body:{sessionId:'studio-steward',text,requestId:crypto.randomUUID()}})});
   return await r.json();
 },text);
 const past=await control('/tasks');assert.equal(past.ok,true);const receiptLines=past.value.message.split('\n').length;assert.equal(receiptLines,12);
 const proposal=await control('/helper '+home);assert.equal(proposal.ok,true);assert.match(proposal.value.message,/待用户在/);
 await root.getByRole('button',{name:/管家决策/}).click();
 const decision=root.getByRole('dialog',{name:'管家决策',exact:true});await decision.getByText(/确认新建会话/).waitFor();await decision.getByRole('button',{name:'拒绝',exact:true}).click();
 await decision.getByRole('button',{name:'关闭',exact:true}).click();
 await tab(page,'list');
 const list=pane(page,'list');await list.getByRole('button',{name:/会话操作/}).first().click();
 const dialog=root.getByRole('dialog').first();await dialog.waitFor();assert.equal(await dialog.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(32, 36, 48)');
 const close=dialog.getByRole('button',{name:/^(关闭|取消)$/});await close.first().click();
 await page.reload();await enter(page);await tab(page,'chat');await turns.first().waitFor();assert.equal(await root.locator('.stw-helper-management').count(),0);
 const navHost=await page.evaluate(()=>{const e=[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='总管家');return e&&getComputedStyle(e).getPropertyValue('--stw-cr-accent').trim()});assert(!navHost,'host theme must not be overridden');
 const matrix=[];for(const theme of ['dark','light']){
   await page.emulateMedia({colorScheme:theme});
   for(const width of [1440,1080,520,390,320]){
     await page.setViewportSize({width,height:900});await page.waitForTimeout(100);
     for(const t of tabs){
       await tab(page,t);
       const r=await pane(page,t).evaluate((e,args)=>{const b=e.getBoundingClientRect();const nav=[...document.querySelectorAll('.stw-tabs [role=tab]')];const work=document.querySelector('.stw-shell-main').getBoundingClientRect();return {...args,slot:Math.round(b.width),nav:nav.length,navFits:nav.every(x=>{const a=x.getBoundingClientRect();return a.left>=work.left-1&&a.right<=work.right+1}),horizontal:e.scrollWidth-e.clientWidth,palette:getComputedStyle(e).backgroundColor};},{theme,width,tab:t});
       assert.equal(r.nav,6);assert(r.navFits,JSON.stringify(r));assert(r.horizontal<=1,JSON.stringify(r));
       assert.equal(r.palette,theme==='dark'?'rgb(20, 22, 30)':'rgb(244, 245, 251)');matrix.push(r);
       if(o&&width===520&&theme==='dark'){await page.waitForTimeout(310);await page.screenshot({path:path.join(o,t+'-canonical.png')});}
       assert.equal(await noButtons(),0);assert.equal(await root.locator('.stw-helper-management').count(),0);
     }
   }
 }
 await page.setViewportSize({width:390,height:860});
 await root.getByRole('button',{name:'收起',exact:true}).first().click();assert(await root.getByRole('button',{name:'展开会话栏',exact:true}).isVisible());
 await root.getByRole('button',{name:'展开会话栏',exact:true}).click();
 assert.deepEqual(errors,[]);
 const result={initial,allTurns,receiptLines,helperButtons:0,sentDirect:asks.at(-1).target,viewer:'covered in component test only; no external share',hostScoped:true,matrix,errors};
 if(o)fs.writeFileSync(path.join(o,'canonical-ui-result.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify({...result,matrix:{cases:matrix.length,slotWidths:[...new Set(matrix.map(x=>x.slot))],tabs,themes:['dark','light']}}));
 }finally{await browser.close()}
})().catch(e=>{console.error(e.stack.replace(/token=[^&\s]+/g,'token=redacted'));process.exitCode=1});
