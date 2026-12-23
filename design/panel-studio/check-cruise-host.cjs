const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');const {chromium}=require(process.env.STUDIO_PLAYWRIGHT||'playwright');
(async()=>{const url=new URL(process.env.STUDIO_TEST_URL);assert(['localhost','127.0.0.1','[::1]'].includes(url.hostname));const out=process.env.STUDIO_TEST_OUTPUT;
const browser=await chromium.launch({channel:process.env.STUDIO_BROWSER||'chrome',headless:true});try{
  const p=await browser.newPage({locale:'zh-CN',viewport:{width:1280,height:900},colorScheme:'dark'});p.setDefaultTimeout(7000);
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.goto(url.href);await p.getByRole('button',{name:'总管家',exact:true}).waitFor();
  async function reopen(){await p.reload();await dismissWelcome();if(!(await p.locator('.stw-page').isVisible()))await p.getByRole('button',{name:'总管家',exact:true}).click();await p.locator('.stw-page').waitFor();await tab('设置');}
  async function dismissWelcome(){for(let i=0;i<8;i++){await p.waitForTimeout(250);const m=p.getByRole('dialog');if(await m.count()&&await m.first().isVisible()){const next=m.getByRole('button',{name:'继续',exact:true});if(await next.count()){if(await next.isEnabled())await next.click({timeout:900}).catch(()=>{});}else if(m.getByText('开始使用',{exact:true}))await p.keyboard.press('Escape');}}}
  await dismissWelcome();
  await p.getByRole('button',{name:'总管家',exact:true}).click();
  const byTab=tab=>p.locator('.stw-tab[data-tab="'+tab+'"],[role=tab][aria-controls="stw-tabpanel-'+tab+'"]');
  async function tab(name){await p.locator('#stw-tab-'+({列表:'list',设置:'settings',更多:'more'})[name]).click();}
  const page=key=>p.locator('[data-tab="'+key+'"].stw-tabpanel');
  await tab('列表');const list=page('list');
  const card=key=>list.locator('[data-cruise-session="'+key+'"]');
  await card('studio-b').waitFor();
  const search=list.getByRole('searchbox');
  const title='回归验收与窄屏长标题专项检查 · Alpha';
  await search.fill('Alpha 开发');assert.equal(await list.locator('[data-cruise-session]').count(),1);
  await search.fill('test-empty-sure');await list.getByText('没有符合条件的会话').waitFor();
  await search.fill('');assert.equal(await list.locator('[data-cruise-session]').count(),3);
  const group=list.getByRole('group',{name:'会话状态'});await group.getByRole('button',{name:/待你处理/}).click();assert.equal(await list.locator('[data-cruise-session]').count(),0);
  await group.getByRole('button',{name:/全部状态/}).click();
  await list.getByRole('button',{name:'按标签',exact:true}).click();assert.equal(await list.locator('[data-cruise-session]').count(),3);
  const tag=list.getByRole('combobox',{name:'分组 · '+title,exact:true});await tag.selectOption('并行测试');await p.waitForTimeout(550);assert.equal(await tag.inputValue(),'并行测试');await tag.selectOption('开发');
  await list.getByRole('button',{name:'按状态',exact:true}).click();
  const info=card('studio-b').locator('xpath=../..').locator('summary').first();
  await info.click();assert.equal(await info.locator('..').getAttribute('open'),'');
  await card('studio-a').click();assert(await page('chat').isVisible());await tab('设置');
  const settings=page('settings'),patrol=settings.getByRole('combobox',{name:'定时巡查通知',exact:true});
  if(await patrol.inputValue()==='all'){await patrol.selectOption('exceptions');await p.waitForTimeout(400);}
  await patrol.selectOption('all');await p.waitForTimeout(400);
  const readLedger=()=>JSON.parse(fs.readFileSync(process.env.STUDIO_LEDGER,'utf8'));
  assert.equal(readLedger().settings.patrolNotify,'all');
  await reopen();assert.equal(await patrol.inputValue(),'all');await patrol.selectOption('exceptions');await p.waitForTimeout(400);assert.equal(readLedger().settings.patrolNotify,'exceptions');
  const completion=settings.locator('.stw-cruise-completion'),completionSelect=completion.getByRole('combobox',{name:'任务完成总结生成模型',exact:true});
  const modelID='unauthenticated-fixture-long-model-id-'+'m'.repeat(145),provider='steward-catalog-fixture';
  const findOption=async()=>await completionSelect.locator('option').evaluateAll((options,prefix)=>options.find(o=>o.value.includes(prefix))?.value,provider);
  await p.waitForFunction(id=>[...document.querySelectorAll('.stw-cruise-completion option')].some(o=>o.value.includes(id)),provider);
  const fixtureValue=await findOption();assert(fixtureValue,'fixture should be discovered by official DSH');
  const saved=()=>readLedger().settings.generation?.completion?.selection??null;
  const pollSaved=async pred=>{const until=Date.now()+6000;while(Date.now()<until){if(pred(saved()))return;await p.waitForTimeout(150);}throw Error('persisted fixture selection did not reach expected state')};
  if(saved()){await completionSelect.selectOption('');await pollSaved(x=>!x);}
  const before=readLedger().settings.generation||{};delete before.completion;
  await completionSelect.selectOption(fixtureValue);await pollSaved(x=>x?.provider===provider&&x?.model===modelID);
  await p.waitForFunction(value=>document.querySelector('.stw-cruise-completion select')?.value===value,fixtureValue);assert.equal(await completionSelect.inputValue(),fixtureValue);assert.equal(await completion.locator('.stw-cruise-model-ident').textContent(),provider+'/'+modelID);
  await reopen();await p.waitForFunction(id=>document.querySelector('.stw-cruise-completion select')?.value.includes(id),provider);
  await tab('更多');const more=page('more');
  await more.getByRole('button',{name:'导出日志和交互记录',exact:true}).click();
  const status=more.getByRole('status').filter({hasText:/脱敏预览已就绪|无法安全完成导出|未能完整读取会话|读取会话记录超时|本机脱敏|请导出常用会话/});
  await status.first().waitFor({timeout:35000});const diagnostic=await status.first().textContent();
  if(diagnostic.includes('脱敏预览已就绪')){await more.getByRole('textbox',{name:/脱敏后的/}).waitFor();await more.getByRole('button',{name:'取消导出',exact:true}).click();}
  assert.equal(await more.getByRole('textbox',{name:/脱敏后的/}).count(),0);
  const report=[];
  async function readControlBounds(tabName, viewport, scale){const pTab=page(tabName),panel=pTab.locator('.stw-cruise-page');await panel.waitFor();await pTab.locator('.stw-cruise-head').scrollIntoViewIfNeeded();return await panel.evaluate((el,a)=>{const frame=el.getBoundingClientRect();const widths=el.scrollWidth-el.clientWidth;const visible=[...el.querySelectorAll('button,input,textarea,select,summary')].filter(n=>n.getClientRects().length);const outside=visible.filter(n=>{const r=n.getBoundingClientRect();return r.left<frame.left-1||r.right>frame.right+1}).map(n=>(n.getAttribute('aria-label')||n.textContent||n.tagName).trim());return {...a,slot:Math.round(frame.width/a.scale),overflow:widths,outside,controls:visible.length,color:getComputedStyle(el).backgroundColor,theme:document.documentElement.dataset.dsTheme};},{tab:tabName,viewport,scale});}
  async function grid(viewport,scale){await p.setViewportSize({width:viewport,height:900});await p.evaluate(s=>{document.documentElement.style.zoom=String(s)},scale);await p.waitForTimeout(160);for(const [k,n] of Object.entries({list:'列表',settings:'设置',more:'更多'})){await tab(n);const r=await readControlBounds(k,viewport,scale);report.push(r);assert(r.controls>0);assert(r.overflow<=1,JSON.stringify(r));assert.deepEqual(r.outside,[],JSON.stringify(r));
    if(k==='list'){await search.fill('studio-b');await card('studio-b').waitFor();await search.fill('');}
    if(k==='settings'){assert(await patrol.isEnabled());assert(await completionSelect.isEnabled());await completionSelect.scrollIntoViewIfNeeded();await p.getByText('仅用于完成通知',{exact:true}).scrollIntoViewIfNeeded();}
    if(k==='more')await more.getByRole('combobox',{name:'诊断范围',exact:true}).selectOption('');
    if(out&&viewport===1080&&scale===1){if(k==='settings')await p.locator('[data-stw-group=global]').scrollIntoViewIfNeeded();await p.screenshot({path:path.join(out,k+'-real-dsh.png')});}
  }}
  for(const width of [1440,1080,850,390,320]) await grid(width,1);
  await grid(1050,1.5);await grid(850,2);
  await p.emulateMedia({colorScheme:'light'});await p.waitForTimeout(300);const light=await readControlBounds('more',850,2);assert.notEqual(light.color,report.at(-1).color,'host follows system light/dark');
  await tab('设置');await completionSelect.selectOption('');await pollSaved(x=>!x);await reopen();assert.equal(await completionSelect.inputValue(),'');
  const after=readLedger().settings.generation||{};delete after.completion;assert.deepEqual(after,before);
  assert.deepEqual(errors,[]);
  if(out)fs.writeFileSync(path.join(out,'cruise-acceptance.json'),JSON.stringify({report,errors,diagnostic},null,2));console.log(JSON.stringify({diagnostic,checks:report.length,widths:[...new Set(report.map(r=>r.slot))],palette:[report.at(-1).color,light.color],errors,transactions:'tag move, patrol persist/reload/restore, completion model persist/reload/reset (no inference), diagnostic action',ownerProfile:'isolated'}));
}finally{await browser.close()}})().catch(e=>{console.error(e.stack.replace(/token=[^&\s]+/g,'token=redacted'));process.exitCode=1});