/* A fixture-only design studio. The DSH client and the offline viewer execute this identical file. */
export function mountStudio(root,css) {
  const doc=root.ownerDocument, style=doc.createElement('style');style.textContent=css;
  const host=doc.createElement('div');host.className='shell';root.replaceChildren(style,host);
  const modes=[['A','巡航台','按状态扫一眼，异常与待拍板优先。'],['B','工作手册','一页一个主题，按目录逐项配置。'],['C','指令索引','从紧凑索引筛选，展开当前项目。']];
  const content={
    list:[['01','回归验收与长查询助手 A','待拍板','测试与验收','三项回归已通过，一项等待你确认。'],['02','总管家','运行中','管家助手','正在汇总常用会话的进展。'],['03','APW · 资源打包及并行任务','运行中','开发','四个任务正在排队，未占用验收会话。'],['04','界面可访问性与窄屏可读性专项审查','空闲','测试与验收','已完成上轮检查，可接新任务。'],['05','long-session-id-without-breaks-8498da652f754d3cac5a7d63da4eb856','空闲','开发','未设置别名时以会话标识展示。'],['06','例行巡查与通知','空闲','管家助手','仅对异常、恶化和恢复发送提醒。']],
    settings:[['01','巡查通知','全局','自动化','正常巡查写入记录；只让真正需要关注的变化打扰你。'],['02','会话标识','会话','基本信息','给列表里的当前会话取一个便于识别的别名。'],['03','生成模型','全局','自动化','时间线、提纲与汇总可以使用独立模型。'],['04','会话模型','会话','模型','预览模型选择，不改真实会话。正式操作的影响范围由宿主提示。']],
    more:[['01','日志与诊断','工具','诊断','先在本机脱敏，再审查和下载；这里仅演示操作流程。'],['02','飞书连接','通道','连接','查看连接与绑定状态；此预览不会连接飞书。'],['03','模型兜底','恢复','恢复','当前模型不可用且重试耗尽时，才使用兜底模型。'],['04','常用会话','管理','会话','查看建议并维护常用名单。'],['05','共享链接','权限','连接','区分只读与可操作共享；此预览不会创建链接。']]
  };
  const pages={list:'会话列表',settings:'设置',more:'更多'};const state={mode:'A',page:'list',q:'',filter:'全部',active:null,menu:false,dark:true,width:'auto',draft:{},msg:''};
  const icon={list:'≋',settings:'◉',more:'⊞'};
  const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const btn=(cmd,val,body,cls='',attr='')=>'<button type="button" class="'+cls+'" data-do="'+cmd+'" data-key="'+esc(val)+'" '+attr+'>'+body+'</button>';
  const badge=t=>'<span class="badge '+(t==='待拍板'?'alarm':t==='运行中'?'live':'')+'">'+esc(t)+'</span>';
  function field(row){
    const key=state.page+row[0],v=state.draft[key],name=row[1];let widget;
    if(state.page==='list') widget='<p class="scope">分组 '+esc(row[3])+' · 示例会话 '+row[0]+'</p>'+btn('confirm',key,'标记为已读','cta');
    else if(name==='会话标识') widget='<label>会话别名<input data-draft="'+key+'" value="'+esc(v??'回归验收助手')+'" maxlength="60"></label>'+btn('confirm',key,'保存预览值','cta');
    else if(name==='日志与诊断') widget='<div class="steps"><span>01 本机脱敏</span><span>02 预览审查</span><span>03 下载</span></div>'+btn('confirm',key,'查看模拟审查结果','cta');
    else if(name==='飞书连接'||name==='共享链接'||name==='常用会话')widget='<p class="scope">'+({'飞书连接':'通道离线 · 未使用任何凭证','共享链接':'目前没有生成的示例链接','常用会话':'示例库含 6 个会话'}[name])+'</p>'+btn('confirm',key,'查看示例详情','cta');
    else {const opts=name==='巡查通知'?['仅异常与恢复','每轮通知']:name==='模型兜底'?['关闭','备用模型 A','备用模型 B']:['跟随宿主','示例模型 A','示例模型 B'];widget='<label>'+esc(name)+'<select data-draft="'+key+'">'+opts.map(i=>'<option '+((v??opts[0])===i?'selected':'')+'>'+esc(i)+'</option>').join('')+'</select></label>'+btn('confirm',key,'应用到预览','cta');}
    return '<section class="detail" aria-label="条目详情"><div class="detail-top"><span class="kicker">条目 '+row[0]+'</span>'+btn('close','','收起','plain')+'</div><h3>'+esc(name)+'</h3><p>'+esc(row[4])+'</p>'+widget+(state.msg?'<p role="status" class="notice">'+esc(state.msg)+'</p>':'')+'</section>';
  }
  function render(focus){
    const {mode,page}=state;const all=content[page],idx=modes.findIndex(a=>a[0]===mode),selected=all.find(a=>a[0]===state.active);
    const facets=['全部',...new Set(all.map(a=>a[2]))],rows=all.filter(a=>(state.filter==='全部'||a[2]===state.filter)&&(!state.q||a.join(' ').toLowerCase().includes(state.q.toLowerCase())));
    host.dataset.theme=state.dark?'dark':'light';host.dataset.mode=mode;
    const controls='<div class="labtop"><span class="brand"><i></i> STEWARD <b>/</b> DESIGN LAB</span><span class="labhint">交互样机 · 不写入真实数据</span></div><div class="choices" aria-label="方案">'+modes.map(([k,n,l])=>btn('mode',k,'<span>'+k+'</span><strong>'+n+'</strong>','choice',`aria-pressed="${mode===k}" title="${l}"`)).join('')+'</div><div class="device"><label>模拟槽宽 <select data-width aria-label="模拟槽宽">'+['auto','320','390','520','760'].map(k=>'<option value="'+k+'" '+(state.width===k?'selected':'')+'>'+(k==='auto'?'随宿主':k+' px')+'</option>').join('')+'</select></label>'+btn('theme','',state.dark?'深色 → 浅色':'浅色 → 深色','plain')+'<span>槽位实宽 <b data-measure>…</b></span></div>';
    const tabs=Object.entries(pages).map(([k,n])=>btn('page',k,'<i>'+icon[k]+'</i> '+n,'tab',`aria-pressed="${page===k}"`)).join('');
    const intro='<div class="intro"><div class="kicker">'+['OPERATIONS / 01','FIELD NOTES / 02','INDEX / 03'][idx]+' <span>·</span> '+modes[idx][1]+'</div><h2>'+pages[page]+'</h2><p>'+({A:'先看状态，再决定要不要展开。',B:'选择章节，逐项阅读与调整。',C:'筛选、定位、展开，不离开索引。'}[mode])+'</p></div>';
    const filters='<div class="filters">'+facets.map(t=>btn('filter',t,esc(t),'chip',`aria-pressed="${state.filter===t}"`)).join('')+'</div>';
    const search='<label class="search"><span aria-hidden="true">⌕</span><input data-search aria-label="筛选当前页" placeholder="筛选名称、状态、分组…" value="'+esc(state.q)+'"></label>';
    const rowButton=(r,style)=>btn('item',r[0],'<span class="idx">'+r[0]+'</span><span class="text"><strong>'+esc(r[1])+'</strong><small>'+esc(r[3])+'</small></span>'+badge(r[2])+'<span class="arr" aria-hidden="true">›</span>',style+(state.active===r[0]?' sel':''),`aria-expanded="${state.active===r[0]}"`);
    const empty='<div class="empty">没有匹配的条目。'+btn('reset','','清除筛选','plain')+'</div>';
    let body;
    if(mode==='A'){const groups=page==='list'?['待拍板','运行中','空闲']:[...new Set(all.map(a=>a[3]))];body=intro+filters+'<div class="groups">'+groups.map(g=>{const rs=rows.filter(r=>(page==='list'?r[2]:r[3])===g);return rs.length?'<section class="group"><h4>'+esc(g)+'<em>'+rs.length+'</em></h4>'+rs.map(r=>rowButton(r,'card')+(state.active===r[0]?field(r):'')).join('')+'</section>':''}).join('')+'</div>'+(rows.length?'':empty);}
    else if(mode==='B'){const current=selected&&rows.includes(selected)?selected:rows[0];body=intro+'<div class="book">'+(rows.length?'<div class="toc"><h4>目次</h4>'+rows.map(r=>btn('item',r[0],'<span>'+r[0]+'</span>'+esc(r[1]),'tocrow'+(current===r?' sel':''),`aria-pressed="${current===r}"`)).join('')+'</div><div class="reading"><span class="page-number">'+current[0]+' / '+String(all.length).padStart(2,'0')+'</span>'+field(current)+'</div>':empty)+'</div>';}
    else{body=intro+search+filters+'<div class="indexlist">'+(rows.length?rows.map(r=>rowButton(r,'indexrow')+(state.active===r[0]?field(r):'')).join(''):empty)+'</div>';}
    host.innerHTML=controls+'<div class="slot"'+(state.width!=='auto'?' style="--slot:'+state.width+'px"':'')+'><div class="application"><div class="apphead"><span class="mark">管</span><div><strong>总管家</strong><small>工作区 / 演示</small></div><span class="local">LOCAL</span></div><nav aria-label="面板页面">'+tabs+'</nav><main>'+body+'</main></div></div>';
    const slot=host.querySelector('.slot');obs?.disconnect();obs?.observe(slot);measure(slot);
    if(focus==='search'){const x=host.querySelector('[data-search]');x?.focus();x?.setSelectionRange(x.value.length,x.value.length);}
    else if(focus){host.querySelector(focus)?.focus({preventScroll:true});}
  }
  function measure(slot){const o=host.querySelector('[data-measure]');if(o)o.textContent=Math.round(slot.getBoundingClientRect().width)+' px';}
  const obs=typeof ResizeObserver==='function'?new ResizeObserver(es=>{for(const e of es)measure(e.target)}):null;
  const click=e=>{const b=e.target.closest('[data-do]');if(!b)return;const {do:act,key}=b.dataset;state.msg='';let focus=null;
    if(act==='mode'){state.mode=key;state.active=null;state.q='';state.filter='全部';}
    if(act==='page'){state.page=key;state.active=null;state.filter='全部';state.q='';}
    if(act==='filter'){state.filter=key;state.active=null;}
    if(act==='theme')state.dark=!state.dark;
    if(act==='item'){state.active=state.active===key&&state.mode!=='B'?null:key;}
    if(act==='close'){const k=state.active;state.active=null;if(k)focus='[data-do="item"][data-key="'+k+'"]';if(state.mode==='B'){state.active=content[state.page][0][0];}}
    if(act==='reset'){state.filter='全部';state.q='';}
    if(act==='confirm'){state.msg=state.page==='more'&&key==='more01'?'模拟审查：2 个示例字段已遮盖；未读取日志。':'已在当前预览中生效，未写入 DSH。';}
    if(!focus&&act!=='item')focus='[data-do="'+act+'"][data-key="'+globalThis.CSS.escape(key)+'"]';
    render(focus);if(act==='item'){const el=host.querySelector('.detail');if(el){el.tabIndex=-1;el.focus({preventScroll:true});el.scrollIntoView({block:'nearest'});}}};
  const input=e=>{if(e.target.matches('[data-search]')){state.q=e.target.value;state.active=null;state.msg='';render('search');}else if(e.target.matches('[data-draft]'))state.draft[e.target.dataset.draft]=e.target.value;};
  const change=e=>{if(e.target.matches('[data-width]')){state.width=e.target.value;render('[data-width]');}else input(e);};
  host.addEventListener('click',click);host.addEventListener('input',input);host.addEventListener('change',change);render();
  return ()=>{obs?.disconnect();host.removeEventListener('click',click);host.removeEventListener('input',input);host.removeEventListener('change',change);root.replaceChildren();};
}