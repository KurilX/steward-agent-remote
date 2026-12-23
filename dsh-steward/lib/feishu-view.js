// Read-only selector. Never open or ask a model to read transcripts to infer a target.
const nf=value=>typeof value==='string'?value.slice(0,256).normalize('NFKC').trim().toLowerCase():''
const compact=s=>nf(s).replace(/[\p{White_Space}\p{P}\p{S}]/gu,'')
const names=row=>[row.alias,row.title,row.display,row.label].filter(Boolean)
const label=row=>names(row).map(nf).filter(n=>n&&n!==nf(row.sessionId))
const assistant=e=>Boolean(e.parent)||/(?:助手|子代理|助手会话|assistant|helper|worker)/i.test([...label(e.row),e.row.tag].join(' '))
const concepts=[
  ['feishu',/(?:飞书|lark|feishu)/gi],['image',/(?:图片|图像|图片附件|转图|视觉|image|picture|photo|vision)/gi],
  ['test',/(?:测试|验收|回归|自检|qa\b|test|regression|acceptance)/gi],
  ['layout',/(?:排版|布局|样式|页面|layout|styling)/gi],['deploy',/(?:部署|发布|上线|deploy|release)/gi],['bench',/(?:跑分|性能|压测|基准|benchmark|performance)/gi],
  ['document',/(?:文档|报告|文稿|report|document)/gi],['assistant',/(?:助手|子代[理里]|助理|assistant|helper|worker)/gi]
]
const recentImage=/图片|图像|转图|image|picture|photo/i
const imageReceipt=/收到|接收|转发到|发给|交给|收过|接到|收件|receiv/i
const recent=/最近|最新|刚才|上次|刚刚|last|recent|latest/i
const match=(p,s)=>new RegExp(p.source,p.flags.includes('i')?'i':'').test(s)
const simplify=p=>p
  .replace(/帮我(?:查找|看看|查看|找出|找找|查查|看一下|看下)?|我想(?:看看|看一下|看下|查看|看)|请(?:帮我)?|查看|看一下|看一眼|看看|看下|打开|那个|那位|这位|这一条|这个|这条|哪个|会话|频道|聊天|负责|处理|跟进|做过|帮忙|相关|有关|关于|用来|进行|用的|看到|专门|上次|刚才|最近|最新|刚刚|收到|接收|转发到|发给|交给|收过|接到|收件|那[个次条]|这[个次条]|的/g,' ')
  .replace(/\b(?:show|me|open|view|the|please|that|which|is|who|handles?|handling|we|with|for|a|an|about|in|on|of|topic|work|session|conversation|last|recent|latest|received?|receiving)\b/gi,' ')
export const ordinalOf=input=>{
  const text=nf(input),m=/^(?:(?:列表)?第\s*|#\s*)?([0-9]{1,4})(?:\s*(?:个|条|号))?$/.exec(text)
  return m?Number(m[1]):null
}
export function targetsOf(top,stewardId){
  const entries=new Map()
  const add=(row,parent=null)=>{
    if(typeof row?.sessionId!=='string'||!row.sessionId||entries.size>=256)return
    if(parent===null||!entries.has(row.sessionId))entries.set(row.sessionId,{row,parent:parent||entries.get(row.sessionId)?.parent||null})
    if(parent===null)for(const child of Array.isArray(row.children)?row.children.slice(0,96):[])add(child,row)
  }
  for(const row of Array.isArray(top)?top.slice(0,96):[])add(row)
  if(stewardId&&entries.has(stewardId)){
    const e=entries.get(stewardId);e.synonyms=['总管家','主管家','steward']
  }
  return [...entries.values()]
}
export function resolveView(entries,input,{numbers,receipts}={}){
  if(typeof input!=='string'||input.length>256)return {mode:'none'}
  const text=nf(input),key=compact(text)
  if(!text||!key)return {mode:'none'}
  const output=(hits,reason='')=>hits.length===1?{mode:'one',entry:hits[0]}:hits.length?{mode:'many',entries:hits,reason}:{mode:'none',reason}
  const ordinal=ordinalOf(text)
  if(ordinal!==null){
    const wanted=Number.isSafeInteger(ordinal)&&ordinal>0?numbers?.[ordinal-1]:null
    return wanted?output(entries.filter(e=>e.row.sessionId===wanted),'ordinal'):output([],'ordinal')
  }
  const id=entries.filter(e=>nf(e.row.sessionId)===text)
  if(id.length)return output(id)
  const exact=entries.filter(e=>[...label(e.row),...(e.synonyms||[])].some(n=>compact(n)===key))
  if(exact.length)return output(exact)
  const partial=entries.filter(e=>[...label(e.row),...(e.synonyms||[])].some(n=>compact(n).includes(key))||nf(e.row.sessionId).includes(text))
  if(partial.length)return output(partial)
  // Domain words are simple synonyms only; unknown names must still occur in scoped metadata.
  if(/不看|不要|不是|除了|排除|除外|\b(?:not|except)\b/i.test(text))return {mode:'none'}
  const active=concepts.filter(([,re])=>match(re,text)).map(([name])=>name)
  const useReceipts=recentImage.test(text)&&imageReceipt.test(text)
  let rest=simplify(text)
  for(const [,re] of concepts)rest=rest.replace(re,' ')
  const tokens=(rest.match(/[\p{Script=Han}]{2,}|[a-z0-9][a-z0-9_-]{1,}/giu)||[]).map(compact).filter(Boolean)
  if(tokens.length>10||(!active.length&&!tokens.length))return {mode:'none'}
  const hits=entries.filter(e=>{
    const metadata=[...label(e.row),e.row.tag,...(e.synonyms||[])].filter(Boolean).join(' ')
    const scope=compact(metadata+' '+[...label(e.parent||{}),e.parent?.tag].filter(Boolean).join(' '))
    if(tokens.some(token=>!scope.includes(token)))return false
    if(!active.every(name=>name==='assistant'?assistant(e):name==='image'&&useReceipts?true:match(concepts.find(c=>c[0]===name)[1],metadata)))return false
    return !useReceipts||Number.isFinite(receipts?.get(e.row.sessionId))
  })
  if(useReceipts&&recent.test(text)&&hits.length>1){
    const latest=Math.max(...hits.map(e=>receipts.get(e.row.sessionId)))
    return output(hits.filter(e=>receipts.get(e.row.sessionId)===latest),'images')
  }
  return output(hits,useReceipts?'images':'')
}

