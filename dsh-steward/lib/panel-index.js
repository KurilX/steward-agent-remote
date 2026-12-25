// Public, static capability catalogue. No controller, ledger, file, RPC or fetch is injected.
const groups = [["overview","总览、详情、提纲与后台汇总"],["sessions","管理常用会话、分组与主管家身份"],["coordination","对话、派发、提问与决策"],["planning","待办、待验收、排班与个人周记"],["settings","模型、自动化策略与头像"],["sharing","飞书面板、绑定与分享"],["artifacts","报告、图片、诊断导出与审查"]]
const rows = `overview|snapshot|partial|会话状态与待处理事项|overview||只读总览近似；面板快照还含设置、分享等，不返回原始快照。
overview|follow|native|按需查看常用会话的修订变化|follow_read||只取一个可见会话的修订标记；不扫描对话，不开启长期订阅。
overview|detail|partial|会话最近消息与活动|detail||显示常用会话及其子会话，受范围校验；不是完整面板详情。
overview|outline.draft|native|生成会话提纲|outline|generate|限定可见会话，会使用模型。
overview|outline.save|native|保存会话提纲|outline|save|限定可见会话，会写入。
overview|overview|partial|打开全局概览|overview||提供结构化会话概览而非界面 HTML。
overview|summary.enqueue|native|发起常用会话汇总|summary||异步汇总；统筹模式仍须真实所有者回合。
overview|summary.status|native|查询后台汇总工作状态|summary_status||只读绑定主管家最近一次后台汇总；不返回内容，不启动重试。
sessions|watch.add|native|加入常用会话|watch|add|需所有者授权及原有确认令牌。
sessions|watch.remove|native|移出常用会话|watch|remove|沿用原名单及范围；按用户明确意图办理。
sessions|watch.rename|native|修改常用会话别名|watch|rename|仅改名单中的别名，不是重命名原会话。
sessions|session.rename|native|重命名宿主会话|rename_session||不同于别名。核对唯一会话和旧标题后，请所有者单次批准。
sessions|watch.pin|native|置顶或取消已有常用会话|set_pin||明确设置为置顶或取消，不做翻转；变更须所有者单次批准。
sessions|tags|partial|设置常用会话普通标签|session_tag||已有真实所有者批准与读回；不改变助手身份。创建或删除整个标签组仍请从面板。
sessions|suggest.dismiss|native|忽略常用会话建议|dismiss_suggestion||仅处理唯一已有的非活跃建议；单次批准后核对。
sessions|adopt|native|指定或取消主管家|adopt||有副作用，保留原有二次确认。
coordination|ask|native|向可见会话排队发话或插话|ask||限常用及其子会话；不是所有者私有命令入口。
coordination|owner.ask|partial|由所有者身份发起对话及私有命令|ask||仅普通发话有对应工具。/reports、/models、周记与授权票据依旧走已认证入口。
coordination|answer|native|回答等待中的子会话提问|answer||限可见范围；需有效 callId。
coordination|decide|native|处理子会话已有行动卡|decide||限可见范围；需真实行动卡，不是确认管家自己的申请。
coordination|supervisor.orchestration|partial|查看派发状态、配置派发开关|orchestrate|status|仅统筹开启时查任务状态等。启用、关闭或变更执行守卫仍由本机所有者操作。
coordination|session.confirm|reserved|确认或拒绝会话创建申请|||模型只能通过专门工具提案，不得确认自己的申请。
planning|memo|partial|备忘、待办、验收与归档|memo||模型只可列出和新增；人工勾选验收、归档、恢复不能假冒所有者。
planning|plan|native|申请新增、即刻执行或取消排班|plan_propose||所有者单次批准，创建需明确时区；不会反复投递。查看计划先选排班列表。
planning|plan.list|native|查看排班简表|plan_list||只取当前主管家的日期、编号和状态，不运行任务。
planning|worklog.get|reserved|阅读本周或历史工作记录|||私有；仅本机所有者或已绑定飞书私聊。
planning|worklog.inspect|reserved|查看助手编辑提案|||私有；仅已认证所有者渠道。
planning|worklog.edit|reserved|手工编辑周记|||面板直接编辑与模型代拟是两种行为。
planning|worklog.undo|reserved|撤回周记改动|||需验证所有者和版本。
planning|worklog.propose|reserved|让管家代拟周记修改|||可从所有者面板或已绑定私聊发起，不读取完整周记给普通模型工具。
planning|worklog.apply|reserved|确认周记编辑|||必须由所有者确认，不能让模型自批。
planning|worklog.reject|reserved|拒绝周记编辑|||保留所有者对提案的决定权。
planning|worklog.zone|reserved|设置周记时区|||影响日期边界，保留认证渠道。
settings|model.catalog|native|列出可选会话模型|model|list|仅模型目录，不含凭据。
settings|model.set|native|切换指定会话模型|model|set|限定范围并沿用二次确认，打断须单独明确。
settings|settings.generation|reserved|配置提纲、摘要和完成汇总模型|||影响后台费用与生成策略；完成汇总模型通过本机所有者入口。
settings|settings.autoDigest|reserved|配置自动汇总|||改变自动运行与费用策略，不从模型直改。
settings|settings.decision|reserved|自动拍板、等待时间和偏好|||不能由模型扩大自己的决策权限；所有者手动设置。
settings|settings.patrol|reserved|巡查通知模式|||本机所有者配置通知规则。
settings|supervisor.models|partial|固定命令切换或激活主管家|model||普通会话模型查询或切换不等于 /models 的离线恢复语义。
settings|supervisor.fallback|reserved|配置主管家兜底模型|||改变自动费用与路由策略，保留所有者入口。
settings|avatar.set|partial|预览、设置或清除文字头像|avatar|inspect,preview,apply|明确预览并单次批准；本机文件、输入外部网址仍只在所有者面板。
settings|avatar.follow|native|跟随已缓存的机器人头像|avatar|inspect,preview,apply|只使用原飞书绑定已缓存头像，来源 bot；手动来源可恢复用户原头像。
sharing|share.create|native|创建分享|share|create|保留访问范围、只读默认和二次确认。
sharing|share.stop|native|关闭分享|share|stop|使用现有会话分享逻辑。
sharing|share.qr|partial|请所有者在本机面板展示二维码|share_qr_reveal||只给本机面板短暂提醒，所有者亲自选择分享并点显示；模型和共享访客不会拿到凭证。
sharing|feishu.push|native|向已绑定飞书推送面板|feishu|push,push_session|仅已绑定目标，不能自填外部接收方。
sharing|feishu.overview|native|向已绑定私聊发送状态统计总览图|feishu_overview||本地内存生成 PNG；只包含统计不发送会话标题、正文、文件。需单次批准与明确发送回执。
sharing|feishu.link|reserved|向绑定飞书私聊发分享链接|||外发访问凭证，需核实接收者和权限。
sharing|feishu.configure|reserved|配置飞书应用凭据|||不将密钥带入模型对话。
sharing|feishu.connect|native|重连已配置和已绑定的飞书|feishu_connect||需所有者单次批准，不录入凭据、不连接新接收方。
sharing|feishu.disconnect|native|断开飞书连接|feishu|disconnect|已有能力；会影响收发，仅按明确授权办理。
sharing|feishu.bindCode|native|发起飞书绑定|feishu|bind|已有能力；绑定码是凭证，索引不生成也不返回。
sharing|feishu.qr.start|reserved|开始扫码绑定|||限交互式所有者流程。
sharing|feishu.qr.cancel|reserved|取消扫码绑定|||与当前所有者的扫码流程绑定。
sharing|feishu.unbind|native|解除飞书绑定|feishu|unbind|已有能力；破坏接收关系，需要明确授权。
sharing|feishu.reset|reserved|重置飞书配置|||影响凭证和接收渠道，不交给通用工具。
artifacts|supervisor.reports|reserved|报告列表、下载与交付|||所有者票据、敏感审查及发送回执均不可跳过。
artifacts|supervisor.images|reserved|图片收发、预览与转交|||需可信所有者渠道与目标确认，索引不列图片元数据。
artifacts|diagnostics|reserved|日志预览、分页、审查、遮盖与下载|||本机所有者专用，不得将原始记录灌进模型。
artifacts|image.render|native|生成总览图片|image||现有渲染工具，只生成不等于向其他人发送。
artifacts|overview.open|reserved|本机打开最近总览文件或文件夹|||宿主桌面副作用，不由模型索引打开。
sessions|watch.list|native|列出常用会话|watch|list|工具直接列出授权名单。
sessions|watch.suggest|native|建议加入常用会话|watch|suggest|提出建议，不直接添加。
coordination|session.request|native|申请创建普通会话或登记助手|create_session||只能申请，所有者确认后才执行。统筹开启时仅对已验证所有者明确请求创建助手放行。
coordination|orchestration.task|native|派单或调整尚未投递的任务|orchestrate|delegate,revise,cancel|仅原主管家、统筹启用、真实所有者回合与可见目标。
overview|outline.get|native|读取已有会话提纲|outline|get|仅可见会话。
settings|model.current|native|查看会话当前模型|model|get|仅可见会话。
sharing|feishu.status|native|查看飞书连接状态|feishu|status|沿用既有工具；索引本身不读取状态或绑定码。
sharing|share.inspect|native|查看分享与连接自检|share|list,test|只读安全摘要，不返回现有分享凭证，索引不查询分享或链接。`.split('\n').map(line => {
  const [group, id, coverage, summary, tool, actions, note] = line.split('|')
  return Object.freeze({group,id,coverage,summary,tool:tool ? 'steward_' + tool : null,actions:actions ? actions.split(',') : [],note})
})
export const indexGroups = () => groups.map(([name,summary])=>({name,summary}))
// Return a copy and no operational payloads. Export also used by drift-check/documentation.
export const indexRows = () => rows.map(r=>({...r,actions:[...r.actions]}))
const labels={native:'已接入',partial:'部分可用',gap:'尚未接入',reserved:'保留所有者 / 专用渠道'}

export function panelIndex(args={}, definitionFor, shown) {
  if (!args || typeof args!=='object' || Array.isArray(args) || Object.keys(args).some(k=>k!=='group'&&k!=='operation')) return {error:'仅接受 group 和 operation；目录不执行操作。'}
  const {group,operation}=args
  if(group===undefined&&operation===undefined)return {groups:indexGroups()}
  if(typeof group!=='string'||!groups.some(([id])=>id===group))return {error:'请选择首页的一个有效组名。'}
  if(operation===undefined)return {group,operations:rows.filter(r=>r.group===group).map(({id,summary})=>({name:id,summary}))}
  const row=rows.find(r=>r.group===group&&r.id===operation)
  if(!row)return {error:'该组没有这个操作；请先查看该组的目录。'}
  const out={group,operation:row.id,summary:row.summary,coverage:labels[row.coverage],note:row.note}
  if(!row.tool)return {...out,callable:false}
  const definition=definitionFor(row.tool)
  if(!definition || !shown(row.tool))return {...out,callable:false,availability:definition?'当前模式未启用此工具或守卫未就绪；不可用其他接口代替。':'当前宿主未注册对应工具。'}
  // Do not copy handlers, runtime arguments, outputs or tokens. Only statically registered JSON Schema.
  return {...out,callable:true,tool:row.tool,...(row.actions.length?{actions:row.actions}:{}),parameters:JSON.parse(JSON.stringify(definition.parameters)),availability:'仍受该工具现有目标、回合、同意和执行守卫限制；此查询不代表已执行。'}
}

export function indexDraft({owner,definitionFor,shown,orchestrationReady,select}){
  return {
    name:'steward_panel_index',description:'只读面板目录：无参数看组；group 看条目；再加 operation 看权限、单项契约并在下一步显示该原生工具。',
    parameters:{group:{type:'string'},operation:{type:'string'}},
    output:{schema:{type:'object',properties:{message:{type:'string'}},required:['message']},render:(_,v)=>[{type:'text',text:v.message}]},
    isConcurrencySafe:()=>true,
    async execute(args,ctx){const id=owner();if(!id||ctx?.agent?.id!==id)return {message:'仅当前总管家可查阅目录。'};const out=panelIndex(args,definitionFor,name=>shown(name)&&(name!=='steward_orchestrate'||orchestrationReady()));if(out.callable===true)select?.(out.tool,ctx.agent);return {message:JSON.stringify(out)}},
    presentCall:()=>({card:'generic',title:'查看面板能力目录',kind:'read'})
  }
}
