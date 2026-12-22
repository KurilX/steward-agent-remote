# 总管家（Steward）

把「你天天在用的那几个 DSH 会话」收进一张表，一个地方看全：谁在跑、用哪个模型、上下文多满、有几件事在等你拍板。点开一行就能看到那个会话的对话原文和工具调用，能给它发消息、代答它挂着的提问、按一下它等着的行动卡，也能切模型、存提纲，还能导出一张总览图或生成手机能打开分享链接。

---

## 一句话定位

**协调者（dsh-orchestrator）管「派活」，总管家管「看住已经在跑的活」。** 两者不抢同一件事：协调者面向还没拆的任务，总管家面向已经在你自己会话列表里的常用会话。第一版不接管协调者，只做它做不到的四件事：跨会话读原文、跨会话写（发消息/代答/按键）、手机侧总览与点开看详情、状态一眼可见。

## 它是怎么被用起来的

1. **指定总管家**：在任意一个会话里调 `steward_adopt`，把那个会话设成总管家。**全局只有一个**，设了新的旧的自动失效。设好之后，只有那个会话能看到 `steward_*` 这一组工具，别的会话里它们根本不出现。
2. **收会话进名单**：两个来源——
   - 你在会话标题栏点 ★（加星），直接进名单；
   - 助手觉得某个会话值得盯，调 `steward_watch suggest` 提一条建议，**进的是「建议池」不是名单**，你在面板上点「加入」才真进。
3. **看**：左侧栏图标区的「总管家」图标 → 打开主面板。表格一行一个会话：会话名 / 状态 / 模型 / 待处理 / 提纲 / 最近活动。
4. **动**：点行尾「详情」看原文；行里还能发消息、切模型、移出名单。

## 面板上有什么

**总览（0.3.5 起为「摘要 / 列表 / 对话 | 更多 / 设置」五个并行标签页；0.3.7 起按 `design/prototype.html` 改成两栏：左侧常用会话列表 + 右侧标题/标签页/内容）**
- **两栏外壳（0.3.7）**：左侧常用会话列表（头像 / 名称 / 置顶 / 状态点 / 待处理或提纲首行），点一项选中并切到对话页，可收起；窄屏（≤720px）折成顶部横条；**0.4.1 起** ≤600px / ≤420px 进一步适配手机：标签栏横向滚动、侧栏限高、弹层用 `100dvh`、输入框 16px、汇总表转卡片。右侧顶部是当前会话标题 / 状态 / 连接 / 刷新 + 五标签页
- **摘要页（0.3.4）**：总管家大头像、名称与 ID、`在跑 N` / `待拍板 N` / `常用 N`、总管家提纲全文（可滚动；0.3.11 起按「目标 / 已完成 / 正在做 / 阻碍」四节显示，每节不同颜色标签开头、字号与间距加大，旧文本原样兜底），「分享…」「总览页面」快捷入口，以及 **0.3.7 的常用会话汇总表**（0.3.9 起六列：会话 / 状态 / 活跃时间 / 大致情况 / 待拍板 / 待验收；后三列点「生成汇总」由模型生成，状态与活跃时间由程序按事实填；按状态整行变色，活跃时间按新鲜度分档）
- **列表页**：常用卡片与可逐层展开的子会话树；点卡片切到对话页
- **对话页（0.3.5）**：只留聊天与发送框；待答提示只在有提问 / 行动卡时出现；没有选中时提示去列表
- **更多页（0.3.5）**：导出总览图、最近总览图位置与「打开总览图」「打开所在文件夹」（0.3.9，`overview.open` op）、现有分享链接与二维码、建议与建议池、手动添加会话 ID
- **设置页（0.3.5）**：会话操作（打开 / 置顶 / 改名 / 移出 / 设为总管家）、元信息（模型 / cwd / 更新时间 / 会话 ID）、总管家头像、「自动生成提纲与汇总」开关（0.3.13，默认开启，关闭后回退手动）、提纲编辑器、模型切换；没有选中时提示去列表，但自动生成开关仍可改
- 会话卡片：会话名、状态、模型、待处理（提问 / 行动卡 / 队列）、提纲版本、最近活动
- 状态：`working` 在跑 / `needs-you` 等你拍板 / `queued` 排队 / `idle` 空闲 / `cold` 已休眠
- 模型：那个会话当前用的 provider/model（读的是会话自己的模型投影，不是猜的）
- 主会话带 agent 子会话时，卡片可**逐层展开 / 收起整棵树**；找不到父节点的孤儿也会列出来
- 「建议加入」区：助手建议的会话独立列出，点「加入」才进名单
- 顶栏：连接状态（实时 / 轮询 / 重连）、刷新；标签页在顶栏第二行（左侧摘要 / 列表 / 对话，右侧更多 / 设置）；原来的「更多」折叠区已移除
- **实时 / 增量**：优先订阅 `steward/follow` Remote stream（显示「实时更新」）；不可用或断开时退回 ≤2 秒一次增量轮询（带 `cursor` / `since`，只合并 `items` 与 `removed`，不整表替换，显示「轮询更新 / 重连中」）

**详情（对话标签页；固定头部 + 独立滚动正文 + 底部固定发送框）**
- 会话头部与挂起提示（等你回答 / 等你按一下 / 工具出错 / 子会话卡住；没有待处理时不占位）
- **聊天式对话（0.3.4，0.3.5 起无边框轻气泡）**：用户消息浅色气泡靠右、总管家消息透明纯文本靠左并带头像（自定义或默认「管」字标识），双方不显示昵称；总管家消息 Markdown 安全渲染（标题/粗体/斜体/删除线/行内代码/代码块/列表/引用/分隔线/链接仅 `http(s)`），原始 HTML 只作为文本；用户消息保持纯文本；标签页改细下划线样式
- **轮次导航（0.7.1 参照 DSH `TurnNavigator`）**：正文不再显示「第 N 轮 / 纯文本」；对话左侧为固定 10px 节距的短横刻度轨道 `.stw-turn-rail`（吸顶、居中、独立滚动、无滚动条），每个可见轮一个 `.stw-turn-dot` 刻度；普通/用户/当前/悬停/聚焦各有不同刻度形态与颜色（SVG 或 CSS `::before` 短横，不再用彩色编号方块）；少于两轮不显示。点击只滚动当前对话滚动容器（按相对坐标对齐到目标轮上方 24px，不再用全局 `scrollIntoView`）；初始、贴底与回到底部时高亮最新一轮，离开底部后按 DSH 阅读线（容器顶下方 `min(96px, 20% 视口高)`，纯函数 `chatReadingThreshold`）高亮当前轮
- **对话原文（0.3 结构化）**：`transcript` 按轮次给出 `user` / `assistant` / `tool` / `result` / `note` / `system-injection` 块；**0.3.3 默认「简洁」模式**只显示 `user` / `assistant` / 纯文本（以及待拍板、子会话往来卡片），系统注入、工具调用、结果、结束原因（`note`）只在点「详细」后显示（其中系统注入仍独立成块、默认折叠为「系统注入 · N 行」）；**0.3.8 起气泡不再折叠**——用户 / 总管家气泡与往来卡片里的回复始终显示完整文本，不再出现「展开全文 / 收起」（后端 `collapsed` 标记保留，客户端忽略）；没有 `transcript` 的旧数据退回 `parseTurns(detail.text)`
- **对话滚动定位（0.3.8）**：滚动正文 `.stw-detail-body`，距底部 ≤48px 视为「在底部」（纯函数 `chatDistanceToBottom` / `isChatAtBottom` / `chatAutoScroll`）。用户发送消息（`sendAsk` / `retryOptimistic`）、切换会话、切到「对话」页时强制滚到底部；已在底部时管家新回复 / 乐观消息 / 详情静默刷新跟随下滚；用户把滚轮停在中间阅读时（`stick=false`）管家返回不改变位置，滚回底部后恢复跟随；点击轮次刻度只滚动当前对话容器，离开底部后自然变为不跟随。
- **回到底部（0.7.1）**：有溢出且离开底部时，滚动区右下角显示 34px 圆形按钮 `.stw-to-bottom`（参照 DSH `ChatView` 的 `.toBottom`：圆形、发光阴影、悬浮填充色、`aria-label`「回到底部」）；按钮放在滚动容器之外的 `.stw-chat-stage` 内、`.stw-to-bottom-slot` 绝对定位，不随正文滚动、不覆盖发送框（位于滚动区底部 14px，窄屏 12px）。点击后直接置底、`chatStick=true`、清 `chatForce`、高亮最新一轮；滚回底部或内容不足一屏时自动隐藏（`syncToBottom`）
- **侧栏小红点（0.3.8）**：总管家有新回复且用户没在看总管家对话时，左侧常用会话列表里的总管家条目显示 8px 红点 `.stw-side-unread`（`title` / `aria-label` 为「有新消息」），宿主侧栏图标 `PanelIcon` 右上角同步红点（模块级 `iconUnread` 共享状态 + `useEffect` 订阅）；打开总管家对话看过后熄灭。判定按最后一条管家回复的签名（轮次 + 长度 + FNV 哈希，纯函数 `lastAssistantSignature` / `stewardUnreadState`）：首次运行只记基线不误报；已读签名存 `localStorage`（`dsh-steward.seenReplies.v1`）；只看其它会话不会熄灭红点，切到「对话」页且选中总管家才熄。
- **总管家头像（0.3.3，0.3.5 起在「设置」页）**：选本地图片（PNG/JPEG/WebP/GIF，约 300KB 以内，读取为 data URL）、填 `http(s)` 图片地址或 8 个字符以内的文字，可保存与清除；存台账 `settings.stewardAvatar`，在摘要条、总管家卡片与详情标题显示，无头像时默认「管」字标识；只读分享不显示编辑入口
- **子会话往来（0.3.4，0.3.5 起挂在管家气泡上，0.3.6 起跨轮保留，0.3.8 起回复不折叠）**：查看窗口内每一轮真正触发了 `steward_ask` / `steward_answer` / `steward_decide` 时，都把往来卡片追加到触发它的那一轮最后一条管家气泡里（默认收起，不再单独成块）；自动通知或普通聊天开新回合后，旧轮次的卡片仍留在原处。旧数据没有轮次时挂到最新可见轮。展开后上面是总管家发过去的内容（含模式与时间，失败带错误），下面是该子会话在本次发送之后、下一次发送之前的最新助手回复（0.3.8 起直接显示完整回复，不再折叠）；可点「打开会话」。一次操作发给多个子会话就列出多张卡片。总管家自己的回复始终来自总管家会话，不混入子会话内容。
- **自动通知提示条（0.3.6）**：插件发给总管家的 `[自动通知]` 在对话里显示为居中的折叠提示条「N 个子会话完成了任务」（不在左也不在右，不当成用户发言，不带 emoji），默认收起，点开看通知原文；简洁模式下也显示。详细模式的工具块标题只写「工具调用」，同样不带图标字符。
- **Markdown 表格与汇总表（0.3.7，0.3.9 六列）**：聊天里的 GFM 管道表格渲染成真实 `<table>`（对齐、行内格式、转义竖线、缺列补空、横向滚动）；摘要页的「常用会话汇总」表为六列（会话 / 状态 / 活跃时间 / 大致情况 / 待拍板 / 待验收），每行会话名可点开，失败只显示可读原因。状态与活跃时间由程序从会话行写入（`status` / `updatedAt`，本地 `YYYY-MM-DD HH:mm`），不交给模型；面板行按状态加 `.stw-tr-needs`（等你拍板，红底左红线）/ `.stw-tr-working`（进行中，黄底左黄线），活跃时间用 `activeHeat`（纯函数：10 分钟内 `hot` 绿色加圆点 / 1 小时内 `warm` / 更早 `cool` / 无时间 `none` 显示「—」），完整时间放 `title`。
- **乐观发送**：发送后立刻在详情出现本地占位（「发送中…」）；失败标红并提供「重试 / 关闭」，输入框内容保留到成功
- **挂起的提问**：只对投影里 `continued` 状态开放提交；`open` 显示「模型还在跑，等挂起后才可作答」并禁用；服务端 `not-ready` / `delegated` / `caller-not-live` / `bad-answer` / `queued` / `stale` 各有对应中文提示，`queued` 保留草稿；另一端先答上后卡片自动收成「已在原生界面回答」；子代理（`DELEGATED_CALLER`）明确说明人不能代答
- **行动卡**：标题、简报、指令正文、参数、动作名；点「按这个」弹确认，只有 `accepted` / `settled` 算成功，`refused` / `failed` 显示原因
- **给这个会话发消息**：排队（等当前回合结束）或插话（当前回合内），可填内容；**Enter 发送、Shift+Enter 换行**，输入法选词中不发送；失败保留文本
- **提纲编辑器（在设置页）**：生成（真实模型总结）/ 保存；有未保存改动会提示，轮询和生成都不会覆盖手改的草稿；模型不可用时给出可读原因
- **切换模型**：下拉选模型，点「切换模型」后弹确认（普通会话提示会同时改全局默认；0.3.14 起子代理会话提示只改它自己、不动全局默认）
- **子代理会话切模型（0.3.14）**：面板能选中常用会话下的子会话（树里点进去）。`sessionController.selectModel` 对 `origin === 'subagent'` 会拒绝（`session/agent-busy`），所以 `observe.js` 的 `readSessionOrigin` 先判来源，`setSessionModel` 对子代理改走 `subagents.selectModel(childId, selection, { kind: 'user' }, AbortSignal)`；普通会话仍走 `sessionController.selectModel`。工具 `steward_model` 的 `set` 与面板 `model.set` 都要求二次确认口令 / 确认弹窗，只在用户明确指定时才执行。

**顶部操作**
- **总览页面（0.3 主形态）**：调用 `overview` op 拿完整 HTML（任务提纲 / 执行进度 / 待拍板三区块，提纲全文可展开/收起；0.3.11 起提纲同样按四节彩色标签显示），Blob 新窗口打开，弹窗被拦时面板内 iframe 预览；数据只经 steward 自己的 Remote/HTTP 出口，viewer 也可访问
- 导出图片（PNG，可选；宿主没有 PNG 渲染能力时降级为 HTML，并用警告色说明）
- 生成分享链接（见下）；能力探测不可用时按钮禁用并说明原因
- **只读查看**：viewer 按 `/__liveshare/context` 的 `sessionMode` 判定权限，只读时显示只读横幅并禁用全部写操作
- **分享失败诊断**：显示阶段（`validate` / `steward` / `no-service` / `service-error` / `test-relay` / `create` / `add-sessions` / `capabilities`）、错误码、底层信息与时间；可重试、可复制诊断文本

**自动通知（0.3.5，0.3.6 精简正文并折叠显示）**
- 监听宿主 `session/event` 的 `turn/end` 与 `subagent/end`；常用会话（及其子会话）完成一轮 / 子代理结束后，用 `sessionController.prompt`（`mode: 'queue'`）给总管家发一条 `[自动通知]`，提示它先用 `steward_detail` 看事实、再向用户总结进展。通知正文只含会话名与非正常结束原因，不再附子会话回复全文；面板里以居中折叠提示条显示。
- 防循环与限流：只通知常用范围内的会话；总管家自己的回合、总管家直接派出的子代理不通知；同一会话 8 秒冷却、同一轮去重；1.2 秒合并窗口内多个会话同时完成合成一条；两次通知至少隔 1.5 秒。`settings.autoNotify.enabled === false` 可关闭；失败只记警告。

**提纲模型调用（0.3.5）**
- `outline.draft` op 与 `steward_outline({ action:'generate' })` 都调用模型（0.3.9 起经 `resolveLlmService(ctx)` → `ctx.get('llm')`；直接读 `ctx.llm` 在宿主 Cordis ctx 上会抛 `cannot get property "llm" without inject`，因为插件 `inject` 只有 tools / connection）：优先使用指定的提纲模型，再读会话当前模型投影，其次默认模型，再到模型目录 default；60 秒超时，收集 `text-delta`，处理 `error` / `aborted` / `max-tokens`。
- 面板失败返回 `steward/outline-failed` + 可读原因；工具在模型不可用时回退为素材 + 本地骨架，由总管家自己写后再 `save`。
- **汇总模型调用（0.3.7，0.3.9 修）**：`summary` op 与 `steward_summary` 同样经 `resolveLlmService(ctx)`；模型只写「大致情况 / 待拍板 / 待验收」，状态与最近活跃由程序填。
- **汇总持久化（0.3.13，0.4.1 补工具路径）**：`summary` op 与 `steward_summary` 工具生成后都写台账 `digest.summary`（`generatedBy: 'manual'`，工具路径审计带 `by: 'tool'`），快照 `summary` 字段随全量/增量（`sm` 指纹）下发；刷新/重开面板仍显示上次汇总。此前工具不落库，是「总管家汇总完面板还要再点一次」的根因。

**独立生成模型（0.6.1）**

- 在设置中为时间线、提纲和汇总分别选择 DSH 目录中的模型。通过 `settings.generation` 更新单个任务的 `auto` 或 `selection`。后者为 `{provider, model}`，传入 `null` 恢复跟随。模型选择不调用宿主切换会话模型的接口。
- 单独的自动开关优先于旧联动开关。操作联动开关会重设提纲与汇总的自动开关，保留选定模型。时间线独立，关闭后仅记录回复摘录。模型变更从下一次生成生效，自动汇总不会跨模型复用缓存。

**自动生成提纲与汇总（0.3.13，`lib/autodigest.js`）**
- 监听宿主 `session/event` 的 `turn/end` 与 `subagent/end`，范围为常用名单及其 agent 子会话；总管家自己的回合、总管家直接派出的子代理不触发（与自动通知防循环口径一致）。每次完成一轮，自动用同一模型链重生成「总管家提纲」（`generatedBy: 'auto'`）与「常用会话汇总」，结果落库（`digest.summary`）。
- 队列语义：同一时间只跑一轮；正在跑时又有子任务完成，直接丢弃旧待办，只保留「最新一次完成」这一条，当前这轮结束后按最新数据再跑一轮，不积压重复调用；600ms 防抖把几乎同时完成的多个会话合并成一次，防抖按最新一次完成重新计时。
- 默认开启（`settings.autoDigest = { enabled: true }`）；设置页新增「自动生成提纲与汇总」开关（`settings.autoDigest` op），关闭后回退为面板手动按钮。汇总落库后快照带 `summary` 字段（增量 `sm` 指纹），刷新/重连后仍能看到最近一次结果，表格显示来源（自动生成 / 手动生成）。失败只记 `logger.warn`。
- 并发保护：写回前核对提纲 `revision` 与汇总 `generatedAt`，期间被手动保存/生成的结果不被覆盖；关闭开关或卸载插件后在途结果不落库、不再补跑。

**加载 / 失败 / 空**
- 首次读取显示「读取中…」；读取失败显示原因和「重试」，旧数据仍在时保留旧数据
- 名单为空、模型目录为空、没有可执行的动作名、没有可分享的链接、二维码库缺失……都有对应文案，不用猜
- 移出常用或会话从列表消失时清理折叠态与答题草稿；若它是当前选中项，自动选中相邻下一条，没有下一条回到空态
- 所有写操作进行中禁用按钮，避免重复提交

**二次确认**
- 会先弹确认层的：行动卡「按这个」、切换模型、设为 / 取消总管家、把会话移出常用、生成分享链接、停止分享。
- 直接执行的：把会话加入常用（顶部下拉框 / 建议区的「加入」）、置顶 / 取消置顶、改别名、发送消息、提交答案、保存提纲。

## 手机分享

**Liveshare viewer 里的面板走 Typert Remote，不是 owner-only 的 HTTP 路由。**

- 宿主半 `lib/remote.js`：`ctx.provide('steward', svc)` + `typert.register(...)` 注册严格 descriptor `@local/dsh-steward#steward/call`，入参 `{op, body}`，失败抛带 `isDSHRemoteError` 与 `code` 的错误；注册诊断写到 `$DSH_HOME/state/dsh-steward/remote-status.json`
- 浏览器半 `call(op, body)` 优先用这个 Remote；桌面端和手机端共用同一份 `client.js`，只有没有 connection 时才退回 `POST /api/steward`

**创建分享（面板和 `steward_share` 共用 `lib/share.js`）**

1. 你选权限（`view` 只读 / `write` 可写）和有效期（30 分钟 / 2 小时 / 12 小时 / 24 小时 / 7 天 / 自定义 1–10080 的整数分钟）；liveshare 能力不可用时「生成分享链接」直接禁用并说明原因
2. 确认层点「确认生成链接」
3. relay 自检：明确返回 `ok:false` 就**不创建**，直接告诉你 relay 不通
4. 以总管家会话为入口 `create`，再把其余常用会话 `addSessions` 挂进去
5. 读实时能力目录，找出 `steward/call` 所在的分组，`setCapabilities({ viewerPluginAccess:'custom', viewerPlugins:[{ plugin, mode:'all' }] })`

**部分失败不吞**：创建失败按阶段返回 `code + details.stage + 底层信息`（`validate` / `steward` / `no-service` / `service-error` / `test-relay` / `create` / `add-sessions` / `capabilities`）；relay 自检异常、挂会话失败、读目录失败、授权失败分别进 `warnings` / `capabilities.error`；链接已创建但面板没授权成功时，面板用警告色显示「这个分享还没完全就绪」并列出原因，同时保留链接和停止分享按钮。已有链接在列表里可以看二维码或停止。

**安全提示**：拿到链接或二维码的人可以按所选权限操作这个面板；可写权限能看到对话原文、向会话发消息 / 答题 / 执行行动卡。只发给信任的人，用完随时停止。

**边界**：手机端是否真的渲染本插件面板槽位取决于 Liveshare viewer 的实装。链接本身至少能让对方用 Liveshare 原生能力看会话原文；面板槽位需要真实分享后在手机上确认，这是 0.2.0 尚未做端到端验证的部分。

## 飞书分享与操控（0.4.0）

分享不止能生成手机网页链接，还能**推送到飞书机器人**并在飞书里操作。实现见 `lib/feishu.js`。

**配置与连接**

- 0.4.2 起主路径是**扫码创建**：面板「更多」页 → 飞书区块选平台（飞书 / Lark），点「生成扫码二维码」，用飞书扫描并在飞书里确认。插件向飞书设备注册接口 `https://accounts.feishu.cn/oauth/v1/app/registration`（Lark 为 `accounts.larksuite.com`）依次发 `action=init`、`action=begin`（`archetype=PersonalAgent&auth_method=client_secret&request_user_info=open_id`）拿 `device_code` 与 `verification_uri_complete`，二维码内容由本机 `qrcode` 渲染成 SVG（离线，不依赖外部服务），随后按 `interval` 发 `action=poll&device_code=...`。成功返回 `client_id` / `client_secret` / `user_info.open_id` / `user_info.tenant_brand`（`lark` 自动切国际版）；`authorization_pending` 继续等，`slow_down` 间隔拉到 10s，`access_denied` / `expired_token` 给可读错误。凭据直接进网关，不经过面板、不进台账 / 审计 / 状态；成功后自动调用原有 `configure` 保存并连长连接，按 `open_id` 把扫码者绑定为唯一操作者（同一应用已绑定他人时不覆盖；换了 App ID 则改绑扫码者并清空旧私聊 `chat_id`），并发一条欢迎私聊回填 `chat_id`。同一时间只保留一个扫码会话，取消或重新生成让旧轮询失效；手动保存配置会取消等待中的扫码。
- 手动入口保留为折叠的高级路径：填 App ID（`cli_` + 16 位十六进制）、App Secret、平台（飞书 / Lark），点「保存并连接」。插件用 `@larksuiteoapi/node-sdk` 的 `WSClient` 建立长连接（事件订阅方式需在飞书后台选「使用长连接接收事件」），不需要公网回调地址。
- App Secret 存宿主 `credentials` 记录 `steward/feishu`（`kind: 'grant'`）；没有 credentials 服务时降级到 `$DSH_HOME/state/dsh-steward/feishu-secret.json`。Secret 不进台账、快照、审计、日志与错误消息。
- SDK 不是 package 硬依赖，运行时从 DSH profile 根目录 `createRequire` 解析；缺失时状态 `sdkAvailable:false`，面板禁用推送并提示原因。
- 状态机：`unconfigured` → `connecting` → `connected` / `stopped` / `error`（`lastError` 可读原因）。`settings.feishu.enabled` 为 true 时插件加载自动重连。

**绑定（只允许一个飞书用户）**

1. 面板生成 8 位绑定码（10 分钟、一次性）。
2. 用户在飞书**私聊机器人**发送 `绑定 <码>`，成功即记录 `openId` 与 `chatId`，绑定码作废，写审计 `feishu-bind`。
3. 之后只受理该 `openId`：消息入口（私聊直接、群聊必须 @ 机器人）与卡片按钮入口（`operator.open_id`）都校验；未绑定用户、陌生人指令与按钮一律忽略（未绑定时只受理绑定码，其他消息回一条绑定提示）。
4. 解绑清空绑定关系，飞书端立刻不再响应。

**展示与操控**

- 面板卡片：状态统计（在跑 / 待拍板 / 常用）、总管家与总管家提纲、常用会话汇总（三列）、常用列表（序号、状态、模型、待处理、提纲首行、子会话）、待你拍板明细（提问与行动卡带 callId），按钮：刷新 / 常用列表 / 汇总 / 看总管家 / 看某个会话。
- 详情卡片：最近轮次对话（simple 口径：用户 / 助手 / 自动通知 / 系统注入）、提纲、待答问题与选项、行动卡；按钮可直接「答 <选项>」「按 <动作>」，还有刷新面板 / 看列表 / 刷新本会话。
- 文字指令（**第一个词正好是指令词**才触发）：`面板|刷新`、`列表`、`汇总`、`生成汇总`、`提纲`、`总览图`、`看 <会话> [详细]`、`问 <会话> <内容>`、`答 <会话> <callId> <答案>`（多问题用 `|` 分隔；答案可用选项序号、选项标签或自由文本）、`按 <会话> <callId> [动作名]`、`模型 <会话> [provider/model]`、`添加 <sessionId>`、`移除 <会话>`、`帮助`。`<会话>` 支持序号 / 名称 / 会话 id。
- 直接发自然语言：不以指令词开头的文本自动转给总管家对话（`ask` op，`queue` 模式，带 `steward-feishu-*` 的 `requestId`）；没有指定总管家时回可读提示。总管家会话的 `user/message`（同 `rpcId`）到 `turn/end` 之间的 `assistant/message` 文本由网关 `onSessionEvent` 收集，回合结束后回传到原飞书聊天；`index.js` 订阅宿主 `session/event` 并转发，卸载时解除。
- 0.4.4 转发成功不再回默认回执；只有快照里总管家在跑（`running === true` 或 `status === 'working'`）且以 `queue` 模式转发时才提示已排队并告知 `插队 <内容>`。`插队 <内容>` 以 `mode: 'steer'` 调用 `ask`，打断总管家当前回合。
- 0.4.4 提问主动推送：网关监听 `session/event` 的 `tool/call`（`name === 'ask_user_question'`）与 `tool/result`，在总管家及常用名单（含子会话）范围内调面板 `detail` 读待答问题，把问题、选项与作答方式推成互动卡片到绑定聊天；同一 `sessionId:callId` 只推一次（30 分钟去重）。按钮为 `{ a:'ans', s, c, q, v:[label] }`；文字用 `答 <会话> <callId> <答案>`。若 `answer` op 返回 `not-ready`（提问仍是 `open`，宿主未挂起），答案暂存在网关（30 分钟 TTL），后续同步发现可答时自动提交并回执；已被原生网页面板先答掉时得到 `stale` 并清理暂存。原生网页端仍以 `user-questions/request` 作答，本插件不拦截该事件。
- 0.4.5 回复排版（`formatReplyText` / `convertMarkdownTables` / `sanitizeLocalLinks` / `looksLikeMarkdown`）：自然语言转给总管家后的助手回复在回传前先处理——GFM 管道表格改成按行分条（首列作标题行，其余列写成 `· 列名：内容`；只有一列或无数据行时给简写），`D:\...`、`\\server\...`、`file://` 的本机链接改成「文字（路径）」，`http(s)` 外链不动。原始文本若含标题/列表/粗体/行内代码/外链/管道表格则用 `buildCards` 发「总管家回复」互动卡片（被拒回退纯文本），否则和超过 2 万字的回复仍走 `sendText`。
- 所有操作都调用与网页面板相同的 `handle(op, body)`（`snapshot` / `detail` / `answer` / `decide` / `ask` / `model.set` / `watch.*` / `summary` / `image.render`），写操作照常落审计。
- 卡片按字节预算分块，完整请求预留 24 KB 上限，按钮翻页。拒卡时以续读方式获取剩余文字。

**面板与路由**

- op：`feishu.status`（不写审计）、`feishu.configure`（写审计，不含 Secret）、`feishu.qr.start` / `feishu.qr.cancel`（扫码创建；写审计 `feishu-qr-start` / `feishu-qr-cancel`，成功时网关另记 `feishu-qr-create`）/ `feishu.connect` / `feishu.disconnect` / `feishu.unbind` / `feishu.reset`（清配置并删 Secret）/ `feishu.bindCode` / `feishu.push`（`sessionId` 可选，推当前面板或某会话详情）。
- 快照新增 `feishu` 字段（只含状态、机器人、绑定信息，无 Secret），增量指纹 `fs`；字段变化会推送增量。
- 分享弹层「分享方式」二选一：手机网页链接（保留原有权限/有效期流程）/ 推送到飞书机器人（就绪可直接推，未就绪提示去更多页）。
- 工具 `steward_feishu`：`status / push / push_session / bind / unbind / disconnect`。
- 未在真实飞书应用上做端到端验证：需要用户填自己飞书应用的 App ID / App Secret、完成绑定后实测卡片渲染与按钮/指令。

## 13 个工具

| 工具 | 干什么 | 要不要二次确认 |
|---|---|---|
| `steward_overview` | 拿名单里每个会话的状态/模型/待处理 | 只读 |
| `steward_watch` | 加星（0.4.4 起 add 需用户确认口令）、移出、置顶、列名单、记一条建议 | add 二次确认，其余直接执行 |
| `steward_detail` | 读某个会话最近几轮的原文 + 工具调用 + 挂起项 | 只读 |
| `steward_outline` | 读 / 拿素材 / 存提纲 | 直接执行 |
| `steward_ask` | 给某个会话发一条消息（queue 排队 / steer 插话） | 直接执行 |
| `steward_answer` | 替那个会话里挂起的提问作答 | 直接执行 |
| `steward_decide` | 替那个会话里挂着的行动卡做选择 | 直接执行 |
| `steward_model` | 看模型目录、看某会话模型、切模型（普通会话与子代理会话都支持：子代理走 `subagents.selectModel`，不改全局默认） | **要确认口令** |
| `steward_share` | 生成/列出/停止手机分享链接（`mode` view/write，`ttlMinutes` 1–10080） | **要确认口令** |
| `steward_adopt` | 设/清总管家 | **要确认口令** |
| `steward_image` | 把总览渲染成一张图 | 只读 |
| `steward_summary` | 汇总常用会话：模型生成每个会话的「大致情况 / 待拍板 / 待验收」，程序补状态与活跃时间，返回六列 Markdown 表格；结果自动落库到 `digest.summary`（面板刷新可读） | 直接执行（写台账） |
| `steward_feishu` | 飞书分享：看状态 / 推送面板或会话详情 / 生成绑定码 / 解绑 / 断开 | 直接执行 |

确认口径是刻意的：**看和「一次性动作」直接干，会改全局状态或对外暴露的动作必须先拿口令。**
0.4.4 起所有按会话操作的工具（`detail / outline / ask / answer / decide / model / feishu push_session`）只接受**常用会话名单里的顶层会话及其子会话，加上总管家自己的会话**；范围外一律返回可读拒绝，不读取、不写入、不写审计。想新增常用会话只能用 `steward_watch suggest` 进入建议池，等用户在面板批准；工具 `steward_watch add` 也改为必须先拿到用户确认口令才写入，不再无确认加名单。

## 数据存在哪

- 台账：`$DSH_HOME/state/dsh-steward/ledger.json`（名单、建议池、总管家 id、提纲、审计记录）
- Remote 注册诊断：`$DSH_HOME/state/dsh-steward/remote-status.json`
- 总览图导出：`$DSH_HOME/state/dsh-steward/overview/`（总览页面主形态不落盘，实时由 `overview` op 生成）
- 配置：**不碰 profile 的 `cordis.patch.yml`**；本插件没有必填配置项
- 会话内容：**不复制、不缓存**，每次读都直接问宿主，读的就是会话本身

## 边界（这些它做不到，别指望）

- **别的会话里挂着的「批准/拒绝」类系统确认，读不到也代不了**：宿主把这类待批内容放在那个会话自己的回合里，没有跨会话的读取面。能看到的是提问（ask_user_question）与行动卡。
- **往冷会话发消息会把它唤醒**，那一刻它可能开始新回合——发之前想清楚。
- **提纲生成要吃掉总管家自己的上下文**：默认按需手动点，不自动跑。
- **手机网页要能打开，得 relay 通**；relay 明确不通时不创建链接并说明原因，不会给你一个坏链接。
- **手机上的面板**需要 Liveshare viewer 加载同一份 `client.js` 并渲染插件槽位；这以真实分享后的手机实测为准，0.2.0 只完成了 Remote 注册 / 授权链与客户端逻辑的 stub 验证。
- **轮次**默认读最近 30 轮；对话顶部「加载更多之前的上下文」每次 +30，直到 500 轮保护上限。
- **提问只能答 `continued` 的**：`open`（模型还在跑）不可提交；子代理（subagent origin）的提问会被 `DELEGATED_CALLER` 拒绝，需由父会话处理或写进子代理结果。
- **查看端是否放行 Remote stream 未实测**：不放行时自动退回 ≤2 秒增量轮询，功能不受影响。
- **「打开会话」按钮**需要宿主提供 `uiWorkspace.openSession`；手机端通常没有，此时按钮禁用并说明。

## 和 IM 助手的关系

不冲突，也不互相依赖。IM 插件负责「在聊天软件里跟你对话」，总管家负责「在网页/手机上给你一张看得见的总览」。手机侧可以走 Liveshare 链接；0.4.0 起也可以直接推送到**自己建的飞书机器人**（长连接，不走 im-connect 的渠道配置与状态目录，只在飞书里和你绑定的那个账号交互，不开放给别人）。

## 卸载/关闭会怎样

关掉插件：面板入口消失，`steward_*` 工具消失，台账文件留在 `$DSH_HOME/state/dsh-steward/` 不会被删（重新启用就还在）。会话本身完全不受影响——它从来没有改过任何会话的内容。

---

适用 DSH 版本：**0.3.0-rc.2**（`package.json` 的 `engines.dsh: ^0.3.0-rc.2`）。本版为 **0.4.5**，完整变更见 [CHANGELOG.md](../CHANGELOG.md)。

> 0.4.1：提纲四节内按项目分点（跨项目不合并，只有同一项目子集才合并）；面板新增手机断点（≤600/≤420px，汇总表转卡片、标签栏横滚、dvh 弹层）；`steward_summary` 工具生成结果改为落库，修复刷新后汇总丢失。
>
> 0.4.0：新增飞书机器人分享通道（长连接、绑定码绑定唯一飞书用户、面板/详情互动卡片推送、按钮与文字指令操控、只认绑定的 open_id、Secret 走 credentials 记录）。
> 0.4.4：飞书转发静默（仅总管家在跑时提示已排队并可「插队 <内容>」）；总管家/常用会话的提问主动推送到飞书（按钮/文字作答，open 时暂存、挂起后自动提交）；总管家限定常用会话及子会话范围，新增常用会话必须用户批准。
> 0.4.5：飞书自然语言回复的管道表格改按行分条、本机文件链接改「文字（路径）」、富文本回复走互动卡片（被拒回退纯文本）。

> 0.3.4：面板改为「摘要 / 列表 / 对话」三个并行标签页；聊天式对话（用户靠右、总管家靠左带头像、无昵称、Markdown 渲染、轮次小方块、Enter 发送 / Shift+Enter 换行）；子会话往来只在最新一轮触发时显示。

> 0.3.3：恢复列表页摘要条；详情默认简洁模式（只留用户与总管家回复、待拍板与子会话卡片），系统注入/工具/结果/结束原因收进「详细」模式；新增可配置总管家头像（图片上传 / 图片地址 / 短文字或 emoji）并随快照与增量下发。

> 0.3.1 修复：宿主的 `sessionController.state / projections / list / prompt` 要求 `AbortSignal` 必填参数，插件漏传会让「发送消息」报 `Cannot read properties of undefined (reading 'throwIfAborted')`，也会让状态/待拍板读不出来；模型目录改走 `modelController.catalog()`。
>
> 0.3.2 修复：真实 DSH 的 `user/message` 不带 `data.turn`（此前全被归到第 0 轮）、`turn/end.reason` 是对象（此前显示 `[object Object]`）、实时流合并后不重读详情、旧详情跨会话串台；工具调用默认收起，并在总管家回复下方按子会话列出可展开的往来卡片。
