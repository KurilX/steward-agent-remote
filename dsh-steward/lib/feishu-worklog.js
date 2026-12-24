// Dedicated card format: user and model text is plain text, never Markdown/Feishu tags.
import {SECTIONS} from './worklog-store.js'

const div=content=>({tag:'div',text:{tag:'plain_text',content}})
const button=(content,value,type='default')=>({tag:'button',text:{tag:'plain_text',content},value,type})
const week=w=>w.key+' 至 '+w.end+' · '+w.zone
const shell=(title,elements)=>({config:{wide_screen_mode:true,enable_forward:false},header:{template:'blue',title:{tag:'plain_text',content:title}},elements})
const blocks=({section,text})=>[
  div(SECTIONS[section]??'推进'),
  // Do not use line limits or truncate the source; split long sections only for card legibility.
  ...(text.match(/[\s\S]{1,500}/gu)||[]).map(div)
]
export function worklogWeekCard(w,pageId){
  const actions=[
    ...(w.page>0?[button('上一页',{a:'worklogPage',id:pageId,page:w.page-1})]:[]),
    ...(w.page+1<w.pages?[button('下一页',{a:'worklogPage',id:pageId,page:w.page+1})]:[]),
  ]
  return shell('本周工作 · 记录',[
    div(week(w)),div(w.count?'共 '+w.count+' 条 · 第 '+(w.page+1)+' / '+w.pages+' 页':'这周还没有记录，不会自动汇总。'),
    ...w.entries.flatMap((x,i)=>[div('第 '+(w.page*2+i+1)+' 条'),...blocks(x)]),
    ...(actions.length?[{tag:'action',actions}]:[])
  ])
}
export function worklogProposalCard(p){
  return shell('本周工作 · 待确认',[
    div(week(p)),div('以下是完整差异。未经确认，不会修改原记录。'),
    ...p.diff.flatMap(x=>[
      div(({add:'新增',edit:'修改',delete:'删除'})[x.kind]+' · 改前'),
      ...(x.before?blocks(x.before):[div('无记录')]), div('改后'),
      ...(x.after?blocks(x.after):[div('移除此条记录')])
    ]),{tag:'action',actions:[
      button('确认写入',{a:'worklogDecision',id:p.id,apply:true},'primary'),
      button('放弃提案',{a:'worklogDecision',id:p.id,apply:false})
    ]}
  ])
}
