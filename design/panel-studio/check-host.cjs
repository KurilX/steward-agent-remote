// Pass the URL printed by a fresh private loopback DSH profile; never commit its temporary token.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.STUDIO_PLAYWRIGHT||'playwright');
(async()=>{const url=new URL(process.env.STUDIO_TEST_URL);assert(['localhost','127.0.0.1','[::1]'].includes(url.hostname));const out=process.env.STUDIO_TEST_OUTPUT;
const b=await chromium.launch({channel:process.env.STUDIO_BROWSER||'chrome',headless:true});try{
 const p=await b.newPage({locale:'zh-CN',viewport:{width:1280,height:900}});p.setDefaultTimeout(6000);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.goto(url.href);await p.getByRole('button',{name:'总管家',exact:true}).waitFor();
 for(let t=0;t<6;t++){await p.waitForTimeout(250);let m=p.getByRole('dialog');if(await m.count()&&await m.first().isVisible()){let next=m.getByRole('button',{name:'继续',exact:true});if(await next.count())await next.click();else await p.keyboard.press('Escape');}}
 await p.getByRole('button',{name:'总管家',exact:true}).click();await p.getByRole('button',{name:'界面选型 · 三套预览',exact:true}).click();
 const root=p.locator('[data-steward-design-studio]'),loc=s=>root.locator(s);
 const fire=async(s)=>{await loc(s).first().click();};
 const report=[];for(const width of [1440,1080,850,390,320]){await p.setViewportSize({width,height:900});await p.waitForTimeout(90);
 for(const mode of ['A','B','C']){await fire('[data-do=mode][data-key='+mode+']');
 for(const page of ['list','settings','more']){await fire('[data-do=page][data-key='+page+']');
 const target=page==='list'?'05':'01';await fire('[data-do=item][data-key="'+target+'"]');const h=loc('.detail h3');assert(await h.isVisible());
 if(page==='settings'){const sel=loc('.detail select');await sel.selectOption('每轮通知');}
 await fire('.detail .cta');assert(await loc('.notice').isVisible());
 const layout=await loc('.slot').evaluate(slot=>{const app=slot.querySelector('.application'),b=app.getBoundingClientRect();const outside=[...app.querySelectorAll('button,select,input')].filter(x=>x.getClientRects().length).filter(x=>{const r=x.getBoundingClientRect();return r.left<b.left-1||r.right>b.right+1}).map(x=>x.textContent);return {width:Math.round(b.width),scroll:app.scrollWidth-app.clientWidth,outside};});assert(layout.scroll<=1);assert.deepEqual(layout.outside,[]);
 report.push({viewport:width,mode,page,slot:layout.width});
 if(out&&width===1080&&((mode==='A'&&page==='list')||(mode==='B'&&page==='settings')||(mode==='C'&&page==='more'))){await loc('.shell').evaluate(el=>{let n=el.parentNode.host;while(n){if(n.scrollTop)n.scrollTop=0;n=n.parentElement}});await p.screenshot({path:path.join(out,mode+'-host.png')});}
 }if(mode==='C'){await fire('[data-do=page][data-key=list]');await loc('[data-search]').fill('8498da');assert.equal(await loc('.indexrow').count(),1);await loc('[data-search]').fill('NOTHING_MATCHES');await fire('[data-do=reset]');assert.equal(await loc('.indexrow').count(),6);}
 }}
 await loc('[data-width]').selectOption('320');assert((await loc('.slot').boundingBox()).width<=320);await fire('[data-do=theme]');assert.equal(await loc('.shell').getAttribute('data-theme'),'light');
 await p.getByRole('button',{name:'退出界面选型',exact:true}).click();assert.equal(await root.count(),0);
 assert.deepEqual(errors,[]);const summary={host:'DeepSeek Harness · installed web profile',cells:report.length,results:report,pageErrors:errors};
 if(out)fs.writeFileSync(path.join(out,'acceptance.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify({cells:report.length,widths:[...new Set(report.map(r=>r.slot))],pageErrors:errors.length}));
 }finally{await b.close()}
})().catch(e=>{console.error(e.message.replace(/token=[^&\s]+/g,'token=redacted'));process.exitCode=1});