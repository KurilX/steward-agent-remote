# 变更记录

## 0.11.1 · 支持 DSH 0.4.0-rc.2

- 根目录与子包两种安装方式均声明支持 0.3 和 0.4 两条兼容线（各从 rc.2 起）。更新后不必为新版 DSH 另开兼容性豁免；不改已有配置或会话。
- 适配 0.4 新的模型请求完成事件：宿主有重试决定时原样传递；终态错误才允许为该会话切换已配置的兜底模型。旧版错误事件继续支持。

## 0.11.0 · 会话列表直达 DSH 原会话

- 在本机总管家侧栏或「列表」中点击会话，即可打开同一条 DSH 原生对话；子会话按其直接父会话定位，不按别名猜测、不创建或派发任务。
- 「面板对话」保留原来的内嵌阅读方式；侧栏可通过「⋮」选择。分享端仍在面板内浏览，不触发本机跳转。宿主不支持跳转、归档或历史未能载入时不离开面板；已切换却没有显示对应会话时恢复面板并提示。

## 0.10.0 · 分层面板工具与飞书私聊总览

自 [v0.9.1](https://github.com/KurilX/steward-agent-remote/releases/tag/v0.9.1) 以来的变更：

- [#27](https://github.com/KurilX/steward-agent-remote/pull/27)：总管家在本人明确授权后，可为唯一匹配的常用会话设置普通标签；写后核对，保留已有「管家助手」身份。
- [#28](https://github.com/KurilX/steward-agent-remote/pull/28)：工具目录按「组 → 操作 → 单个工具参数」逐层展开。增加受限的置顶、改名、忽略建议、汇总状态、排班、头像、会话跟随和分享提示；不开放任意接口，也不向模型暴露分享二维码或凭据。
- [#28](https://github.com/KurilX/steward-agent-remote/pull/28)：本人在已绑定的飞书机器人私聊发送「把总览图发我」，直接在同一私聊接收一张只显示四项数字的图。不需要再去 DSH 点一次；模型自主操作、连接/绑定、报告及文件仍遵循原来的批准与权限。重复回调或回执不明时不会自动重发。

**验收与升级**：自动回归 607 项通过、1 项跳过；在官方 Windows DSH + Chrome 隔离环境验收分层工具和审批路径。真实飞书网页实测收到一次合成统计图，未用生产统计；未测试手机端或重新绑定外部机器人。发版不会自动重载当前安装，真机验收后已经恢复原版。

## 0.9.1 · 飞书回执与冷启动就绪

自 [v0.9.0](https://github.com/KurilX/steward-agent-remote/releases/tag/v0.9.0) 以来的变更：

- [#21](https://github.com/KurilX/steward-agent-remote/pull/21)：`/report` 和 `/reports` 支持自然语言选报。唯一匹配才发送，歧义先问，无匹配不发；保留原路径格式、原文件版本和授权校验。
- [#22](https://github.com/KurilX/steward-agent-remote/pull/22)：补齐飞书长选项卡片测试，明确格式拒绝才退回全文，权限拒绝或缺回执不重复发消息。本项只改测试。
- [#23](https://github.com/KurilX/steward-agent-remote/pull/23)：跨工作区指定助手时提示补工作区，不一直等待，也不擅自改派。按任务区分接单、进度和回传，避免完成后又收到过期进度或重复结果。
- [#24](https://github.com/KurilX/steward-agent-remote/pull/24)：附件被飞书明确拒收时说明原因；超时或缺回执标为「投递未知」，均不自动重发。保留内部敏感拦截、脱敏复扫和绑定校验。
- [#25](https://github.com/KurilX/steward-agent-remote/pull/25)：本机所有者可显式刷新并核验冷启动时尚未加载的已绑定总管家。不会打开派发、创建任务、主动发飞书消息或改变原有飞书激活授权。

验收边界：语义选报曾在真实飞书网页的隔离助手会话核对附件；跨工作区拒派、接单至回传曾在较早候选版用隔离助手验证。本合版不计为完整飞书真机或手机验收。语义歧义卡显示内部背景，以及完成总结与附件回执不完全一致，是已知界面遗留。本版本不会自动更新或重载已安装的插件。

## 0.9.0 · 本周工作

自 [v0.8.1](https://github.com/KurilX/steward-agent-remote/releases/tag/v0.8.1) 起，本版新增一项功能：

- [#19](https://github.com/KurilX/steward-agent-remote/pull/19) **本周工作**：在「日程 → 本周工作」按周管理记录，可手动新增、编辑、删除和撤销。总管家不会自动把聊天或完成任务填进周记。
- 本机或已绑定飞书私聊可显式请总管家代改。先展示改前与改后，经本人确认才保存；放弃、重按旧卡片或版本冲突不会重复写入，不会误触发派单。
- 「正文逐字记录」模式保留换行、空行、缩进、标点与字面 Markdown，不经过模型改写。其他自然语言代改仍需确认。
- 在 Windows DSH 和真实飞书网页复测：五行正文逐字符一致、确认前为空、确认后只增一条、放弃不改原文、派发开启时未新增派单。未验收真实手机和多账号路径。
- 全量回归 510 项通过、1 项跳过、1 项是基线已有的侧栏点击遮挡。两个安装包清单同步为 0.9.0；发版不会自动重装本机插件。

## 0.8.1

从 [v0.8.0](https://github.com/KurilX/steward-agent-remote/releases/tag/v0.8.0) 到本版，共合入 10 个功能、修复或回滚 PR。普通消息仍先进总管家的原会话；对话优先派发须由所有者显式开启，不恢复旧版默认派发。

### 界面、冷启动与派发

- [#8](https://github.com/KurilX/steward-agent-remote/pull/8) 首屏先显示已授权的常用会话，把慢查询标为待核实；区分助手忙、待输入、工作区不符、未登记和宿主超时，不把未知误判为空闲或已移除。
- [#9](https://github.com/KurilX/steward-agent-remote/pull/9) 回滚 #3 的默认派发。普通面板和飞书消息恢复进入原会话，显式派发和历史回执保留。
- [#10](https://github.com/KurilX/steward-agent-remote/pull/10) 六个页面统一蓝紫巡航样式，覆盖导航、侧栏与弹层；移除在线选型及对话里叠加的派发按钮，保留 /tasks 和 /helper。
- [#11](https://github.com/KurilX/steward-agent-remote/pull/11) 首次引入对话优先统筹、异步派发和后台汇总。**这一版实现已由 #12 回撤**，不作为本版新增功能重复计算。
- [#12](https://github.com/KurilX/steward-agent-remote/pull/12) 因真实飞书验收未生成新的后台摘要，回撤 #11，恢复 #10 的代码树；后续只纳入重新验收的实现。
- [#17](https://github.com/KurilX/steward-agent-remote/pull/17) 首条已绑定飞书消息主动恢复总管家，复核身份和执行守卫，再为同一消息建单；只唤醒符合权限及工作区要求的已登记助手。分开派单指令与任务正文，接单不明不重发。真实飞书验证了冷启动后一条消息、一次派发、助手原样回传。

### 飞书报告与任务总结

- [#13](https://github.com/KurilX/steward-agent-remote/pull/13) 支持 /reports 加自然语言找报告，校验原文件版本并恢复冷会话授权；内部安全网关拦住原件时先通知，只有能安全脱敏的副本通过同一检查后才发送。修复长选项、折叠面板回调及会话定位消歧，并从回滚后重新引入已验收的原会话统筹与异步汇总。
- [#14](https://github.com/KurilX/steward-agent-remote/pull/14) 任务完成总结改用飞书原生卡片，修复常宽网页里的标题、粗体和列表。
- [#15](https://github.com/KurilX/steward-agent-remote/pull/15) 注册总管家工具时使用标准 JSON Schema，修复 WorkBuddy 接严格校验模型时的参数不兼容；不改 WorkBuddy 本体。
- [#16](https://github.com/KurilX/steward-agent-remote/pull/16) 任务完成总结按批次增加推理预算，区分输出截断、断流、超时和服务错误；失败保留原摘录，不擅自重试或切模型。

### 验收与已知限制

- 冷启动派发已在真实飞书网页和 Windows DSH 验收；完成回执可能同时出现在独立消息及总管家卡片里，属于重复显示，不是重复派发。手机和未覆盖的飞书路径不计为已通过。
- 剩余的分组侧栏长名称遮挡菜单点击问题在上一提交基线上也能复现。
- 根安装包和插件包版本同步。发布 Release 不自动更新本机插件；无需删除会话或台账。

## 0.8.0

### 界面与协作

- **蓝紫巡航**（#6）：正式「列表 / 设置 / 更多」采用巡航布局和蓝紫色。列表按状态归类并支持搜索，保留标签、子会话、详情和操作菜单；全局设置与当前会话设置分开。在窄面板里保留会话菜单点击区域。「界面选型」仍可查看不写配置的三套样机。
- **异步派发**（#3）：本机总管家面板和已绑定飞书私聊中的普通任务默认发给工作区匹配、已登记且空闲的助手；总管家不等助手完成，仍可处理轻量状态和协调。用 `/tasks` 查回执；没有匹配助手时用「新建管家助手」或 `/helper <工作区绝对路径>`，确认后再重发原任务。接单未知时不自动重发，也不让总管家接管。长查询只向授权助手派发结构化、限范围的调查；这些回执不生成待验收或审批。
- **任务完成总结**（#5）：本机「设置 → 生成模型 → 任务完成总结」可单独选模型；留空沿用总管家原有对话总结。指定后仅使用本轮完成摘录，将结果写入时间线并通知已绑定飞书；不改变对话、巡查或常用汇总模型，也不伪造对话回复。模型无法生成时保留带说明的摘录，不换模型或重派。宿主直属子代理仍走原回传。
- **决策与巡查**：自动拍板默认关闭；开启后可设 1–10080 分钟（默认 60），只对满足条件、可回滚的偏好决策生效，检查点和拍板结果留痕。常态定时巡查不再混为交付验收，默认只通知异常、恶化及恢复；支持在本机预览、选择归档及恢复旧记录。

### 飞书与权限

- **报告交付**（#1）：已绑定私聊或本机所有者可用 `/report 路径 | 任务` 接收本轮宿主交付文件。只允许获准且确切关联的工作区文件；未预先授权的路径需本机确认，超范围或命中敏感规则不发送。详情见[报告与恢复](docs/REPORTS-AND-RECOVERY.md)。
- **模型恢复**（#1）：`/models` 及「更多 → 总管家模型兜底」支持查看、切换、探活和合规的失败恢复。只改当前总管家，不改宿主默认；不重发失败任务。认证、权限和余额不足等不会触发自动切换。
- **图片转交**（#2）：本机所有者可在「对话 → 图片·收发与转交」操作；绑定飞书私聊可回复原图「转图 会话名 | 说明」。目标和身份按当前绑定及允许的会话范围校验。飞书首页快捷操作已重排，「派单」仍可从更多入口进入。

### 性能、诊断与文档

- **刷新**（#4）：面板共用快照并合并重复读取，先显示已有数据，不因慢分享服务拖住会话列表。核心宿主读取超时后保留现有画面，后台刷新不反复读取同一条未返回的详情。
- **脱敏导出**（#4 及此前改动）：本机所有者可按会话或全部收集，查看进度、分页预览、额外遮盖并下载同一份冻结内容。脱敏在本机工作线程执行；可选 AI 仅审查已脱敏字段特征，未完成、仅部分审查均明确提示，不等于无敏感信息。历史读取不全会报错，不退回原始日志。导出的 `performance` 只有阶段计数、失败数和耗时，不含消息正文或身份字段。
- **文档**：仓库 README 默认中文，提供 English 与日本語入口；两个安装清单均为 0.8.0，DSH 兼容约束仍为 `^0.3.0-rc.2`。

### 验收与升级

- 蓝紫巡航布局与结项模型保存曾用隔离 DSH 档案和合成数据验收。飞书对接和模型生成回归使用测试替身；本版不宣称修复所有飞书长连接断线情形。
- 发布标签不会改变现有安装。若日后要升级或回退，请先记录当前安装的版本/固定提交，退出运行任务后按需要单独操作；不应删除会话或台账作为回退手段。

## 0.7.2

- 修复重启 DSH 后飞书机器人「回调服务未在线」：`autoConnect` 启动时若凭据服务尚未就绪或网络临时失败，不再静默放弃，改为按指数退避自动重试（默认 2s 起、最长 60s，最多 20 次），并写入可读的 `lastError` 供面板与 `steward_feishu status` 查看。
- 连接状态以真实长连接握手为准：SDK `WSClient.start()` 返回但尚未 `onReady` 时显示「连接中」，`onReady` 后才算「已连接」并记录连接时间；握手超时（默认 30s）记为错误并自动重试；`onError` 终止性错误会清掉旧连接并交给自动重试。
- 手动连接/保存配置后即视为保持连接（`enabled=true`），启动失败也会被自动重试接管；用户主动「断开连接」或清空 App ID 后不会再被自动拉起。
- 补充 6 个回归测试：凭据延迟就绪自动重连、机器人信息接口临时失败自动重试、`start()` 返回但未握手时状态为「连接中」、长连接启动失败自动重试、握手超时自动重试、主动断开后不自动重连。

## 0.7.1

- 对话页新增圆形「回到底部」悬浮按钮（参照 DSH `ChatView`），仅在内容溢出且离开底部时显示；点击置底、恢复跟尾并高亮最新一轮。
- 轮次索引参照 DSH `TurnNavigator` 重做：10px 固定节距短横刻度、吸顶居中独立滚动、用户/当前/悬停/聚焦状态区分，少于两轮不显示。
- 修复轮次跳转与高亮：只滚动当前对话容器（不再全局 `scrollIntoView`）、离开底部按 DSH 阅读线定位、初始与贴底高亮最新一轮、加载更早上下文后保持阅读位置。
- 常用列表与侧栏改为「总管家及助手（置顶）→ 其他置顶 → 标签分组 → 未分组」；总管家与管家助手固定在最顶，置顶排序压过活跃状态，总管家空闲时不会被忙会话挤下去。
- 侧栏铅笔与列表卡片的「操作」改为条目操作子面板，把「重命名」和红色「移出常用」放在一起；移出常用仍需二次确认。
- 总管家提示词明确：长任务无空闲或工作区匹配的【管家助手】时不得自己承接，应拒绝并引导用户在面板或飞书新建助理助手（指定工作区目录，由用户确认）。
- 飞书提问卡片长选项改用正文序号短按钮「答 1 / 答 2」（按钮值仍回传完整标签），正文完整列出选项且提问卡不再折叠；超长按钮文案改为带省略号，不再静默截半。
- 修复置顶排序与后端 buildRows / 客户端增量排序不一致的问题；补充回归测试。

## 0.7.0

- 支持标签组、AI 分组建议、固定管家助手、指定工作区创建确认和按状态及活跃时间排序。
- 提问队列兼容直接等待和挂起两种路径，支持自定义答案、独立计时、可选自动决策和决策记录。待拍板同步到待办。
- 飞书私发管家完成总结。查看会话仅展示五条 AI 回复和用户消息，按需翻页，支持自检提问和模型搜索。
- 支持强制进度汇总、模型延迟或打断切换、JSON 排查导出。优化大列表读取、滚动索引、侧栏恢复和消息悬浮时间。

## 0.6.1

- 时间线、提纲、汇总可独立指定生成模型和自动开关，保留旧版默认设置。关闭时间线生成后保留任务记录和回复摘录。
- 手动和自动生成使用相同选择，按实际使用的模型统计费用。汇总切换模型后更新全部行。

## 0.6.0

- 常用会话与子任务完成后私发飞书，面板按钮使用会话名，长回复折叠，列表与汇总分页。
- 总管家的提纲与汇总只分析其他常用会话，限制摘录并复用未变化的汇总。时间线过滤系统注入。
- 对话页按模型显示用量和可调整单价的估算费用，轮次索引随消息滚动。
- 会话列表支持 DSH 原生重命名，待办与验收清单可按会话展开。

## 0.5.1 — 2026-12-21

支持在 DSH「添加插件」中直接输入仓库根地址安装总管家。

### 新增与调整

- **仓库根目录 bundle 清单**（根 `package.json`、根 `locale/{zh,en}.json`）：`exports` 指向 `dsh-steward/` 内的 Host/Client/图标，`dsh.bundle.patch` 指向 `dsh-steward/cordis.patch.yml`，`engines.dsh`、`dsh.client`、`files` 与子包保持一致；根 locale 的 `meta.detail` 指向 `dsh-steward/docs/DETAIL.md`。无需 `#path:/dsh-steward` 参数即可从 `https://github.com/KurilX/steward-agent-remote`、`git+https://github.com/KurilX/steward-agent-remote.git` 或 `github:KurilX/steward-agent-remote` 安装。
- **子包版本**同步升至 0.5.1；根清单的 `files` 保留 `dsh-steward/` 子包清单与实现，旧子目录安装方式继续可用。
- **测试**：新增 `tests/root-package.test.mjs` 校验根清单、导出文件、patch、locale 详情路径与 client 模块 id；全量 260 条通过。
- **安装实测**：在临时 Git 仓库用 `pnpm add git+file://...` 安装根包，并用当前 DSH 的 `readProfileManifest` / `bundlePatchPaths` / `loadOverlayPatches` / `readPluginMeta` 校验 patch 与元信息读取正常；`pnpm pack` 产物包含 `dsh-steward/` 实现与根 locale。
- **文档**：仓库 README 与 `dsh-steward/README.md` 补充从仓库根地址安装的说明。

## 0.4.5 — 2026-12-18

修复飞书里正常对话（不调面板）时回复排版乱掉的问题：模型回的 GFM 管道表格在飞书里不渲染，整张表挤成一堆 `|`。

### 修复

- **管道表格改成按行分条**（`lib/feishu.js` 新增 `convertMarkdownTables`）：识别 `| a | b |` + `|---|---|` 形式的表格，转成「首列作标题行 + 其余列 `· 列名：内容`」的块，不再残留 `|` 和分隔行；支持转义竖线 `\|`、列数不齐、只有表头无数据行、表格后接正文。
- **本机文件链接改可读文本**（`sanitizeLocalLinks`）：`[说明](<D:\...>)`、`file:///...`、UNC 路径改成「说明（路径）」，不再显示被手机聊天气泡挤碎的 `<D:...>` 尖括号路径；`http(s)` 外链保持不变。
- **富文本回复走互动卡片**（`sendReply`）：回传前先走 `formatReplyText`，原始回复含标题/列表/粗体/行内代码/外链/管道表格时用 `buildCards` 发「总管家回复」卡片（`sendCards` 被拒自带纯文本回退），否则或超过 2 万字的仍走 `sendText`。

### 测试

- `tests/feishu.test.mjs`：新增表格转换（含转义竖线/列数不齐/空表/普通文本不误伤）、本地链接转换（保留外链）、`formatReplyText`/`looksLikeMarkdown`、回传表格回复走卡片与卡片被拒回退纯文本且无管道残留等用例；全量 `node --test "tests/*.test.mjs"` **246 条，246 通过，0 失败**；`node tests/validate-preview.mjs` ALL OK。

### 未实测

- 卡片在真实飞书移动端/桌面端的渲染效果未实测，需实机发一句带列表/表格的话确认。

## 0.4.4 — 2026-12-18

飞书转发变安静并可插队；总管家/常用会话的提问会主动推到飞书；总管家只能碰常用会话范围内的会话，新增常用会话必须用户批准。

### 新增与调整

- **飞书静默转发与插队**（`lib/feishu.js`）：自然语言转给总管家成功后不再发「已转给总管家，排在当前回合后处理…」回执；只有快照里总管家正忙（`running === true` 或 `status === 'working'`）且以 `queue` 模式转发时，才提示「总管家正在忙，消息已排队；要插队请发送：插队 <内容>」。新增指令 `插队 <内容>`（`parseCommand` → `{ cmd: 'steer', args: [内容] }`），以 `mode: 'steer'` 调用 `ask` 打断总管家当前回合；空内容回格式提示。`FEISHU_HELP` 同步。
- **提问主动推送到飞书**（`lib/feishu.js`）：网关在 `session/event` 上监听 `tool/call`（`ask_user_question`）与 `tool/result`，对总管家和常用名单（含子会话）调面板 `detail` 读待答问题，将问题、选项与作答说明推成互动卡片到绑定聊天（`buildQuestionCards` / `renderQuestionParts` / `buildQuestionButtons`，含 `答 <选项>` 按钮）；同一 `sessionId:callId` 只推一次（30 分钟去重）。点按钮或发 `答 <会话> <callId> <答案>` 都走 `answer` op：若返回 `not-ready`（提问仍是 `open`，宿主等待中尚未挂起），答案先暂存在网关（30 分钟 TTL），后续 `tool/result`/`turn/end` 触发的同步发现可答后自动提交并回执；原生网页面板先答掉时得到 `stale` 并清理。插件不拦截原生 `user-questions/request`，不与网页端抢作答。
- **常用会话范围限制与新增审批**（`lib/tools.js`、`lib/ledger.js`、`index.js`）：总管家只能操作常用名单顶层会话、它们的子会话（经 `subagents.listDescendants` 过滤 `kind==='child'`）以及总管家自己的会话。范围外调用 `steward_detail / steward_outline / steward_ask / steward_answer / steward_decide / steward_model(get,set) / steward_feishu(push_session)` 与 `steward_summary` 的 `session`（anchor）直接返回可读拒绝，不读、不写、不审计。`steward_watch suggest` 仍允许范围外会话（只写建议池，不碰名单）。`steward_watch add` 改为需要 `confirmToken`：无有效口令（或口令绑定的不是这个会话）时只返回计划 + 口令、不写名单；成功后审计 `confirmation: 'twice'`。`DEFAULT_SETTINGS.confirmPolicy` 加 `watch: 'twice'`；测试 helper 的 `createConfirmsStub` 默认允许 `watch`。系统提示与空名单提示同步口径。

### 测试

- `tests/feishu.test.mjs`：原自然语言转发的回执断言改为「不再有默认回执，忙时有排队 + 插队提示」；新增空闲静默、`插队`（`steer`）与空内容、提问主动推送（按钮/去重/未绑定/范围外不读）、`tool/call` 事件驱动、`not-ready` 暂存后 `tool/result` 自动提交、文本 `答` 走暂存等用例。
- 新增 `tests/watch-scope.test.mjs`：范围外读写/代答/改模型/推送被拒且无副作用；常用顶层与子会话允许；`steward_watch add` 无令牌只回计划 + 口令、带令牌才写入并写审计、令牌绑错会话被拒；`suggest` 范围外只写建议池；`remove/rename` 不新建记录。
- `node --test "tests/*.test.mjs"`：**242 条，242 通过，0 失败**；`node --check` 覆盖改动的 `lib/feishu.js` / `lib/tools.js` / `lib/ledger.js` / `index.js`。

### 未实测

- 飞书提问推送、暂存答案自动提交、插队打断在真实飞书会话上未做端到端验证，需实机确认。

## 0.4.3 — 2026-12-18

飞书里直接发自然语言不再被拦成「不认识的指令」，而是转给总管家对话处理；只有开头正好是特定指令词时才走本地指令。

### 修复与调整

- **自然语言转给总管家**（`lib/feishu.js`）：`parseCommand` 未命中指令词时返回 `{ cmd: 'chat', args: [原文] }`；`runCommand` 新增 `chat` 分支，读取快照里的 `stewardId`，以 `queue` 模式调用 `ask` 把原文发给总管家会话（不打断总管家当前回合），并回复「已转给总管家，排在当前回合后处理」。没有指定总管家时给出可读提示，不发送。
- **仅指令词开头才走指令**：仍按原文第一个词（以空白分隔）精确匹配现有指令词（`面板 / 刷新 / 列表 / 汇总 / 生成汇总 / 提纲 / 总览图 / 看 / 问 / 答 / 按 / 模型 / 添加 / 移除 / 绑定 / 帮助`）；`问一下今天的进展`、`看1号会话` 这类带后缀或未以空白分隔的句子按自然语言转给总管家。指令词开头但参数不对时仍回原有格式提示。
- **回复回传飞书**：`lib/route.js` 的 `ask` op 支持可选 `requestId`（普通面板/工具调用不传，行为不变）；飞书转发时生成 `steward-feishu-*` 的 `requestId` 并登记，`lib/feishu.js` 的 `onSessionEvent` 在总管家会话 `user/message`（同 `rpcId`）到 `turn/end` 之间收集 `assistant/message` 文本，回合结束后发回原飞书聊天；失败只记日志。`index.js` 把宿主 `session/event` 接进网关（插件卸载时解除）。未在真实飞书会话上端到端验证，需实机发一句自然语言确认。
- **帮助文案**：`FEISHU_HELP` 顶部加一行说明自然语言会转给总管家；`README.md` / `docs/DETAIL.md` 同步。

### 测试

- `tests/feishu.test.mjs`：`parseCommand` 断言改为 `chat` 并补充带后缀句子不算指令；新增 1 条网关测试覆盖「自然语言 → `ask`（带 `requestId`、`queue`）→ 回传回复到原聊天」「`看 1` 仍走指令不走 `ask`」「没有总管家时提示且不发送」。
- `node --test "tests/*.test.mjs"`：**230 条，230 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**；`node --check` 覆盖改动的 `lib/feishu.js` / `lib/route.js` / `index.js`。

## 0.4.2 — 2026-12-18

飞书接入从「手动填 App ID / App Secret」升级为**用飞书扫码自动创建机器人并绑定**（参考 `@michengai/dsh-im-connect` 的设备注册流程），手动填写保留为折叠的高级入口。

### 新增

- **扫码创建机器人**：`lib/feishu.js` 新增飞书设备注册的纯函数 `accountsBase` / `parseFeishuQrBegin` / `parseFeishuQrPoll`（`init → begin → poll`，`archetype=PersonalAgent`、`auth_method=client_secret`、`request_user_info=open_id`），与网关方法 `startQr` / `cancelQr`，状态并入 `status().qr`。二维码内容 `verification_uri_complete` 用本机 `qrcode` 渲染成 SVG（离线，不依赖外部服务）。扫码成功后网关直接把 `client_id` / `client_secret` 存进宿主 credentials（Secret 不经过面板、不进台账 / 审计 / 状态），用原 `configure` 保存并连上长连接，再按 `user_info.open_id` 把扫码者绑定为唯一可操作用户，同时按 `open_id` 发一条欢迎私聊并把返回的 `chat_id` 记入绑定状态。`tenant_brand=lark` 时自动切到 Lark 国际版；`slow_down` 自适应拉长轮询间隔；`authorization_pending` 继续等待；`access_denied`、`expired_token` 给出可读错误。同一时间只保留一个扫码会话，新开顶掉旧会话，取消后旧轮询失效，过期后不再展示二维码；手动保存配置会取消还在等待的扫码。应用换了（App ID 变化）时扫码者改绑为新主人并清空旧私聊；同一应用已绑定其他用户时不覆盖（面板提示先解绑）。审计 `feishu-qr-start` / `feishu-qr-cancel` / `feishu-qr-create`。
- **路由**：新增 `feishu.qr.start`（可带 `domain: 'feishu' | 'lark'`）/ `feishu.qr.cancel` op，返回新快照；快照 `feishu.qr` 随 `fs` 指纹进增量；网关不支持扫码时返回 `steward/feishu-qr-unavailable`。
- **面板**：更多页飞书区块改为以「用飞书扫码创建并绑定机器人」为主路径——显示二维码、扫码提示、等待 / 保存 / 成功 / 过期 / 取消 / 失败状态、验证链接（扫码打不开时点开）、取消扫码 / 重新生成；平台选择保留；手动 App ID / App Secret / 保存并连接收进折叠的「手动填写（高级）」入口，用于已有企业自建应用的降级场景。文案中英双语；不新增 React hook 槽位（状态全来自快照）。

### 测试

- 新增 `tests/feishu-qr.test.mjs`（8 条）：begin / poll 解析（含 `expires_in`、Lark 品牌切换）、等待 / 成功 / 拒绝 / 过期 / `slow_down`、网关扫码成功保存凭据并绑定（Secret 不进台账 / 状态、`device_code` 不外露）、单会话与取消、过期与拒绝不落配置、网络失败可读、已有绑定不覆盖与换应用改绑、route op 与审计。
- 新增 `tests/feishu-ui.test.mjs` 1 条：扫码区块在等待 / 过期 / 失败状态下的界面与打标；手动输入折叠在 `details` 里。
- `node --test "tests/*.test.mjs"`：**229 条，229 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**；`node --check` 覆盖改动的 `lib/feishu.js` / `lib/route.js` / `client.js`。**未在真实飞书账号上做扫码端到端验证**（本机只能验证到飞书设备注册接口能返回 `init` / `begin` 数据，`poll` 需要真人用飞书扫一次），需用户实际扫一次码确认能否登记并连接。

## 0.4.1 — 2026-12-17

提纲按项目分点、面板手机分辨率适配、汇总持久化补漏（工具生成也落库）。

### 修复

- **汇总生成后刷新丢失（根因）**：总管家用的 `steward_summary` 工具只生成并返回结果，**不写台账**；面板摘要页读的是 `snapshot.summary`（台账 `digest.summary`），于是用户在对话里让总管家「汇总」后，面板仍显示空态或旧结果，只能再点一次「生成汇总」。现在 `steward_summary` 生成后与面板 `summary` op 写同一处（`digest.summary`，`generatedBy: 'manual'`）并写审计 `summary`（`after.by: 'tool'`）；面板 `summary` op 也补了审计；客户端拿到结果后同步写进本地快照，增量刷新回来不会因本地旧值覆盖而丢。

### 新增与调整

- **提纲按项目分点**：四节标签「目标：/ 已完成：/ 正在做：/ 阻碍：」保持不变；`lib/outline.js` 系统提示与素材要求改为每节按实际项目分点——每个项目单独一行、以 `- 【项目名】` 开头，一行只写一个项目；**不同项目不得合并到同一行或同一句**，只有同一项目下的子任务或同一件事的子集才可合并；项目名取会话里的项目名/仓库名/任务名，判断不出用会话名或任务名。每节 1–5 行、上限 600 字。`lib/tools.js` 模型失败时的骨架提示与 `index.js` 总管家系统提示同步补上该口径。旧提纲不受影响（仍按四节解析），但要更清晰需重新生成。
- **面板手机适配**：新增 `@media (max-width:600px)` 与 `@media (max-width:420px)` 断点。窄屏下：标签栏横向滚动（不再挤成多行）、常用会话汇总表由表格转成卡片（表头隐藏，每格用 `data-label` 显示列名）、侧栏限高可收起、弹层改用 `100dvh` 并贴顶、输入框字号 16px 防 iOS 聚焦放大、按钮/输入值/摘要 hero 自适应宽度、长文本与链接不横向溢出。汇总表每个 `td` 增加 `data-label`。

### 测试

- 新增 `tests/summary-persist.test.mjs`（3 条）：`steward_summary` 工具落库并写审计、快照读到；route `summary` 落库 + 审计 + 增量下发 + 无变化不重复；工具与手动写同一处互相可见。
- 新增 `tests/outline-project-split.test.mjs`（4 条）：系统提示/素材要求包含按项目分点与合并规则；项目行不被误认成节标题；面板正常渲染项目分点。
- 新增 `tests/mobile-layout.test.mjs`（2 条）：<=600/<=420 断点与关键规则存在且不破坏既有宽屏样式；汇总表单元格带 `data-label`。
- `node --test "tests/*.test.mjs"`：**220 条，220 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**；`node --check` 覆盖改动的 `index.js` / `lib/outline.js` / `lib/tools.js` / `lib/route.js` / `client.js`。**未做真实手机/浏览器截图验收**，需刷新面板后在窄窗口或手机上确认。

## 0.4.0 — 2026-12-17

分享新增「飞书机器人」通道：把总管家面板（提纲、汇总、常用列表、待你拍板）完整推到飞书互动卡片，并在飞书里直接用按钮/文字指令操控；只允许绑定的飞书用户查看与操作。

### 新增

- **`lib/feishu.js` 飞书网关**：用 `@larksuiteoapi/node-sdk`（动态 `createRequire` 从 DSH profile 根解析，不是 package 硬依赖）的 `WSClient` + `EventDispatcher` 建立长连接，注册 `im.message.receive_v1` 与 `card.action.trigger`；保存 App ID / 平台（飞书 / Lark），App Secret 走宿主 `credentials` 记录的 `steward/feishu`（没有 credentials 服务才降级 0600 本地文件），不进台账、快照、日志。
- **权限边界**：绑定码（8 位、10 分钟一次性）在面板生成，用户在飞书私聊发 `绑定 <码>` 完成绑定，记录 `open_id` 与 `chat_id`；已绑定时只认这个 `open_id`，消息（群里还需 @ 机器人）与卡片按钮（`operator.open_id`）两条入口都校验，陌生人一律忽略；解绑后飞书端不再响应。
- **卡片渲染与操控**：`buildCards` 按约 24KB 预算分卡（最多 6 张）、超长截断并在末卡注明，按钮挂最后一张；卡片被拒回退纯文本分片。面板卡含状态统计、总管家提纲、常用会话汇总、常用列表（含子会话）与待你拍板明细；详情卡含最近轮次对话、提纲、待答问题选项与行动卡，按钮可直接「答 A」「按 approve」；面板按钮可刷新/看列表/看汇总/看总管家/看会话。文字指令支持 `面板|刷新`、`列表`、`汇总`、`生成汇总`、`提纲`、`总览图`、`看 <会话> [详细]`、`问`、`答`、`按`、`模型`、`添加`、`移除`、`帮助`；全部走与网页面板同一套 op。
- **路由与工具**：新增 `feishu.status / configure / connect / disconnect / bindCode / unbind / reset / push` op（写操作记审计；configure 审计不含 Secret）；快照新增 `feishu` 字段并进增量指纹 `fs`；新增工具 `steward_feishu`（`status/push/push_session/bind/unbind/disconnect`）。
- **面板**：更多页新增「飞书机器人」区块（状态、机器人名、App ID/App Secret/平台输入、保存并连接、重连、断开、生成绑定码、已绑定用户与绑定码、推送当前面板/当前会话、解绑、清空配置二次确认）；摘要页「生成分享链接」弹层新增「分享方式」二选一（手机网页链接 / 推送到飞书机器人），飞书未就绪时给出提示与去「更多」页按钮。文案中英双语。

### 测试

- 新增 `tests/feishu.test.mjs`（21 条）：指令解析、文本/富文本提取、会话参数解析、答案映射、卡片分片/截断/纯文本回退、详情渲染与按钮构建；假 SDK 下端到端跑配置→长连接→绑定码→绑定→面板/详情推送→按钮答题/按卡→文本指令→群聊 @ 与陌生人拒绝→卡片拒收回退→disconnect/unbind/reset→autoConnect。
- 新增 `tests/feishu-ui.test.mjs`（9 条）：route 的 `feishu.*` op 与审计、snapshot/增量带 feishu 状态、未初始化降级；客户端更多页飞书区块（Secret 不回显、未就绪禁用推送）、分享弹层「分享方式」与就绪直推、清空配置二次确认。
- `node --test "tests/*.test.mjs"`：**211 条，211 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**；`node --check` 覆盖改动的 `index.js` / `lib/feishu.js` / `lib/route.js` / `lib/ledger.js` / `lib/tools.js` / `client.js`。**未在真实飞书应用上做端到端验证**（没有可用的飞书应用凭据）：需要用户在面板填 App ID/App Secret、绑定自己的飞书账号后实测卡片展示与操控。

## 0.3.14 — 2026-12-17

总管家（工具 `steward_model` 与面板设置页）现在能给常用会话下的**子代理会话**切模型；仍然只在用户明确要求 / 点击确认时才执行，不会自动改。

### 新增与修复

- **子代理会话切模型**：宿主 `sessionController.selectModel` 对 `origin === 'subagent'` 的会话会拒绝（`resolveAgent` 抛 `session/agent-busy`，ownership 归 subagent 路由），此前在面板或工具里对子会话切模型只会失败。新增 `observe.js` 的 `readSessionOrigin` 与 `setSessionModel`：普通会话仍走 `sessionController.selectModel`（宿主会同时更新全局默认，行为不变）；子代理会话改走 `subagents.selectModel(childId, selection, { kind: 'user' }, AbortSignal)`，只改这一个子代理、不动全局默认，成功即宿主返回持久化后的选择。
- **仅用户指定时执行**：工具 `steward_model` 的 `set` 仍必须带 `confirmToken`（二次确认口令，5 分钟一次性）；面板仍是「选模型 → 点切换 → 弹确认层 → 确认」才调用 `model.set`。系统提示补口径：只有用户明确要求把某个会话或子代理换成某个模型时才调 `steward_model` 的 `set`，不要主动改模型；普通会话切换后要说明全局默认被顺带更新，子代理会话只影响它自己。
- **面板提示区分**：行里新增 `origin`（`'subagent'` 时设置页模型区块与确认弹窗显示「这是子代理会话：只改它自己的模型，不改全局默认」，普通会话仍提示「宿主会同时把这个选择更新为全局默认模型」）。
- **错误可读**：宿主没有 `subagents.selectModel` 时返回 `steward/subagent-unavailable` 并说明；其他失败保留宿主错误码（如 `subagent/model-unavailable`），失败不写审计。

### 测试

- 新增 `tests/model-subagent.test.mjs`（7 条）：子代理走 `subagents.selectModel`（带 `{ kind: 'user' }` 与 `AbortSignal`，不调 `sessionController.selectModel`）；普通会话仍走 `sessionController.selectModel`；`readSessionOrigin` 三级回落；`model.set` 子代理路径必须带确认口令（无口令 `steward/confirm-required` 且不改模型）并写审计；失败给可读错误不写审计；缺 `subagents.selectModel` 明确提示；快照带 `origin`。
- `node --test "tests/*.test.mjs"`：**181 条，181 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**；`node --check` 覆盖改动的 `index.js` / `lib/observe.js` / `lib/route.js` / `lib/tools.js` / `client.js`。真机上还没实测子代理会话切模型，需刷新面板后找一条子会话验证。

## 0.3.13 — 2026-12-17

子会话完成一轮后，默认自动重生成总管家提纲与常用会话汇总；生成期间又有子任务完成时按「最新优先、不积压」合并；设置里可关闭回退手动生成。

### 新增

- **自动生成调度（`lib/autodigest.js`）**：监听宿主 `session/event` 的 `turn/end` 与 `subagent/end`，范围为常用名单及其 agent 子会话；总管家自己的回合与总管家直接派出的子代理不触发（与自动通知的防循环口径一致）。触发后用 `ctx.get('llm')` 的同一模型链重新生成「总管家提纲」（`generatedBy: 'auto'`）与「常用会话汇总」，结果都落库（`digest.summary`）。默认开启，`settings.autoDigest.enabled === false` 时关闭。
- **队列语义**：同一时间只跑一轮；正在跑的时候又有子任务完成，直接丢弃之前的待办，只保留「最新一次完成」这一条，等当前这轮结束后按最新数据再跑一轮（不会积压成 N 次调用）。600ms 防抖把几乎同时完成的多个会话合并成一轮；防抖按最新一次完成重新计时。
- **设置开关**：`ledger.DEFAULT_SETTINGS.autoDigest = { enabled: true }`；新增 op `settings.autoDigest`（`{ enabled }`，写审计并返回新快照）；面板设置页新增「自动生成提纲与汇总」区块（有选中会话与空选中时都显示，只读 viewer 禁用），按钮在「关闭自动生成 / 开启自动生成」之间切换；关闭后回退为原来的手动按钮（生成提纲 / 生成汇总）。
- **汇总落库与来源标记**：`summary` op 与自动生成都把结果写进 `digest.summary`，快照新增 `summary` 字段并在增量里随 `sm` 指纹下发，刷新/重连后面板仍能看到最近一次汇总；汇总表显示「生成于」与来源（自动生成 / 手动生成），提示文案在自动开启时说明会自动重生成。
- **并发与取消保护**：生成是异步的，期间用户可能手改并保存提纲、手动生成汇总、关闭开关或卸载插件。写回前再核对一次：提纲 `revision` 变了（手动保存过）就跳过这次提纲写入、汇总照常；汇总 `generatedAt` 变了（手动生成过）就跳过这次汇总写入；开关已关闭或插件已卸载则在途结果一律不落库、也不再补跑。提纲标题文案改为「提纲（自动生成或手动生成、可改、持久化）」。

### 测试

- 新增 `tests/auto-digest.test.mjs`（10 条）：默认开启完成一轮→提纲与汇总都重生成并落库；生成期间多次完成→丢弃旧待办只补跑最新一条（两轮而非四轮）；关闭开关不生成；总管家自己的回合/直派子代理/不在常用范围不触发；常用会话下的子代理结束触发；生成期间手动保存提纲→不覆盖用户版本、汇总照常；生成期间手动生成汇总→不覆盖手动结果；生成期间关闭开关→在途结果不落库；生成期间卸载插件→在途结果不落库且不再补跑；`settings.autoDigest` op 与快照 `summary`。
- 新增 `tests/auto-digest-ui.test.mjs`（3 条）：设置页开关默认显示已开启、关闭态显示已关闭、摘要页来源标记与自动/手动提示、手动按钮保留。
- `node --test "tests/*.test.mjs"`：**174 条，174 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**；`node --check` 覆盖改动的 `index.js` / `lib/autodigest.js` / `lib/ledger.js` / `lib/route.js` / `client.js`。未做真实浏览器验收，需刷新面板后实测。

## 0.3.12 — 2026-12-17

修摘要页在同时生成汇总与提纲后的 UI 挤压：提纲四节一长就把下方「常用会话汇总」表格压住，文字互相重叠。

### 修复

- **根因**：摘要页 `.stw-summary` 是固定高度的纵向 flex 滚动区（`flex:1 1 auto; min-height:0; overflow-y:auto`），其子块 `.stw-summary-outline-block` 原本带 `flex:1 1 auto; min-height:0`——被允许压缩。0.3.11 的四节提纲字号调大、内容变长后，浏览器把提纲块高度压到比内容更小，正文向下溢出，直接压在下面的汇总表上（截图里四行提纲文字叠在表头和表格行上）。
- **修法**：加 `.stw-summary>*{flex:0 0 auto;min-width:0}`，所有直接子块都不许被压缩；`.stw-summary-outline-block` 改 `flex:0 0 auto; min-height:auto`；新增 `.stw-summary-block{flex:0 0 auto;min-width:0}`；`.stw-outline` / `.stw-outline-section` 也补 `flex:0 0 auto`。滚动仍由 `.stw-summary` 自己负责，提纲变长时摘要页正常纵向滚动，汇总表被推到下面而不是被压住。

### 测试

- `tests/outline-sections-color.test.mjs` 新增 1 条（共 6 条）：断言 `.stw-summary` 是可纵向滚动区、`.stw-summary>*` 有 `flex:0 0 auto`、提纲块与汇总块都不再 `flex:1 1 auto` / `min-height:0`、表格容器横向可滚、渲染出的提纲块在汇总表之前且含四节容器。
- `node --test "tests/*.test.mjs"`：**161 条，161 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**。

## 0.3.11 — 2026-12-17

总管家提纲按「目标 / 已完成 / 正在做 / 阻碍」四节渲染，每节用不同颜色的标签开头，字号与间距加大，一眼分清四类信息。

### 新增 / 调整

- **提纲四节渲染**：`client.js` 新增 `matchOutlineHeading` / `parseOutlineSections` 与 `OUTLINE_SECTION_DEFS`，识别「目标 / 已完成 / 正在做 / 阻碍」四个节标题（兼容别名：已做、在做、正在进行、卡点、阻塞、目的等，以及 `**加粗**`、列表符号、`【】` 写法），把节标题之后的行归入该节正文。摘要页「总管家提纲」改为 `.stw-outline` 多节卡片：每节 `.stw-outline-section-<key>` 左侧有对应色边、开头是 `.stw-outline-tag-<key>` 彩色圆角标签（目标绿 / 已完成蓝 / 正在做橙 / 阻碍红），正文 `.stw-outline-body` 字号 16px、行高 1.9、节间距 12px，均比旧版 14px/1.7 更大；空节显示「暂无」。没有任何节标题的旧提纲（或骨架稿）仍按原纯文本 `.stw-summary-outline-text` 显示，不丢内容。
- **总览 HTML 同样四节**：`lib/overview.js` 的 `outlineBlock` 复用四节解析（`matchOutlineSection` / `parseOutlineSections` / `outlineBodyHtml`），页面内提纲替换为带彩色标签的 `.outline-sec` / `.outline-tag`（浅色与深色各一套配色）；旧格式原样 `<pre>` 兜底。
- **提纲提示词统一四节**：`lib/outline.js` 系统提示要求固定输出「目标：」「已完成：」「正在做：」「阻碍：」四节（可续多行、没有内容写「无」）；素材要求与 `lib/tools.js` 模型失败时的骨架提示同步改为四节标签。新增 zh/en 文案 `outlineGoal` / `outlineDone` / `outlineDoing` / `outlineBlocked` / `outlineEmptySection`。
- **预览同步**：`design/overview.html` 的任务提纲示例改为四节彩色标签样式。

### 测试

- 新增 `tests/outline-sections-color.test.mjs`（5 条）：四节与别名/多行解析、四节标签文字与各自不同颜色变量、正文 16px/1.9 与节间距 12px、旧纯文本提纲兜底、后端提示词含四个固定标签、总览 HTML 四节标签与配色。
- `node --test "tests/*.test.mjs"`：**160 条，160 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**。

## 0.3.10 — 2026-12-17

DSH 宿主左侧插件栏的红点修好了（改走官方 `sidebar.panellist.trailing` 槽位，轮询不再依赖面板挂载）；打开面板默认就是总管家对话页；对话默认显示最近 20 轮，滚到顶部可继续加载更早上下文；轮次定位索引随滚动更新高亮。

### 新增 / 调整

- **宿主侧栏红点**：0.3.8 把红点画在 `PanelIcon` 的 SVG 里，而且只有面板（`PanelApp`）挂载时才轮询 `checkStewardUnread`——面板关着就永远不亮，宿主图标还可能有缓存不重渲。0.3.10 改注册官方行尾槽位 `sidebar.panellist.trailing`（`id` 与面板同为 `steward`），新组件 `SidebarTrailing` 渲染一个 8px 的 `aria-hidden` 红点（不可交互、内联样式，不依赖面板里的 `<style>`）；未读检查提到模块级 `refreshSidebarUnread()`，由侧栏组件挂载时启动 `REFRESH_MS` 轮询（页面隐藏时暂停、切回时补查），1 秒内去重、面板轮询共用同一份已读签名（模块级缓存，避免面板关着时读到旧 localStorage）。在总管家对话页时（`sidebarView.viewing`）不亮，点开或切到对话页立即熄灭。`PanelIcon` 恢复成纯图标，面板内会话列表的红点保留。
- **默认打开总管家对话页**：`tab` / `tabRef` 初始值由 `summary` 改为 `chat`；快照首次到达时用纯函数 `autoStewardSelection()` 判断「还没自动选过 / 没选中会话 / 停在对话页 / 快照里有总管家」，命中就自动选中总管家（`selectSession`），用户自己选会话、切标签或返回列表后不再自动拉回。
- **默认最近 20 轮 + 顶部加载更早**：对话默认 `turns: 20`（原 10）；后端 `buildDetail` 的 `turns` 上限从 20 放开到 500（工具说明同步），`loadMoreTurns` 每次在已读轮数上 +20 直到 500；「加载更多之前的上下文」按钮从对话底部挪到对话顶部，并显示「已显示 N / 共 M 轮」；删掉「一次最多显示 20 轮」的提示（`turnsMax` 文案键已移除）。加载更早时记录旧高度与滚动位置（`chatOlderRef`），详情回来后按高度差还原滚动位置，保持原来阅读的那一轮不跳——不再自动滚到底部。
- **轮次定位索引随滚动**：新增纯函数 `activeTurnFromScroll(el, threshold)`：按对话容器里各轮的 `data-turn-key` 元素相对容器顶部的可视位置，取当前最上面可见的一轮；`onChatScroll` 里据此更新 `activeTurn`，`jumpToTurn` 同步更新 `activeTurnRef` 避免回跳；`activeTurn` 不在当前可见轮里时默认高亮第一轮。`.stw-turn-rail` 保持随内容滚动（无 sticky/fixed），点击定位仍走 `scrollIntoView`。

### 测试

- 新增 `tests/sidebar-unread-default-chat.test.mjs`（11 条）：`sidebar.panellist.trailing` 槽位注册与 `id=steward`、`SidebarTrailing` 红点渲染/不可交互/`aria-hidden`、`refreshSidebarUnread` 不依赖面板挂载（首记基线 → 新回复亮 → 正在看对话时灭）、默认标签为 `chat` 且 `detailTurns=20`、`autoStewardSelection` 各分支、顶部加载按钮位置与点击后请求 `turns: 40`、全部轮次加载后不再显示按钮、后端 `buildDetail({turns:40})` 返回 40 轮、`activeTurnFromScroll` 纯函数、滚动时高亮随可见轮更新、样式无 sticky/fixed。
- 更新 `tests/tabs-chat-ui.test.mjs`：默认激活标签由摘要改为对话。
- `node --test "tests/*.test.mjs"`：**155 条，155 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**。

## 0.3.9 — 2026-12-17

修「汇总 / 生成提纲失败：cannot get property "llm" without inject」（模型调用全部改走 `ctx.get('llm')`）；汇总表增加状态与活跃时间列并突出显示；总览图支持一键打开与打开所在文件夹。

### 新增 / 调整

- **修模型调用报错**：本插件 `inject` 只有 `tools` / `connection`，宿主 Cordis 的 ctx 代理只放行声明过的服务；`lib/outline.js`、`lib/summary.js` 里直接读 `ctx.llm` 会被抛 `cannot get property "llm" without inject`，导致「生成提纲失败」「汇总失败」两个走模型的按钮全挂。新增 `resolveLlmService(ctx)`：先 `ctx.get('llm')`（不需要 inject），再包一层 try/catch 兼容把 llm 挂在 ctx 上的普通单测桩。提纲、汇总两条链与工具 `steward_summary` / `steward_outline generate` 都走它；缺服务时的错误文案也改成 `ctx.get("llm")`。
- **汇总表状态 / 活跃时间**：`SUMMARY_COLUMNS` 扩为六列「会话 / 状态 / 活跃时间 / 大致情况 / 待拍板 / 待验收」。状态（中文标签）与活跃时间（本地 `YYYY-MM-DD HH:mm`）由程序按会话行事实填写，不让模型编；素材里也带上「最近活跃」供模型参考。面板表按状态突出整行（`needs-you` 红底左边线、`working` 黄底左边线），活跃时间按新鲜度分档（10 分钟内 `hot` 绿色加圆点、1 小时内 `warm`、更早 `cool`、无时间 `none` 显示「—」），行的完整时间放在 `title`。route 的 `summary` op 与工具 `steward_summary` 都开始把 `updatedAt` 传下去。
- **总览图快捷打开**：新增 op `overview.open`（`action: 'open' | 'reveal'`，可带 `path`）——一键打开最近一次总览图 / 打开所在文件夹。`image.render` 成功后把 `{path, format, at}` 记到台账 `settings.lastOverview`，没记录时在总览目录里回退找最近一份（兼容升级前已生成的文件）；只允许打开总览输出目录里的文件，目录外或不存在分别报 `steward/overview-denied` / `steward/overview-missing`。宿主 `desktopFiles` 服务可用时走它，否则（或它拒绝时）退回本机 OS 命令（Windows `explorer.exe /select` / `cmd start`，macOS `open` / `open -R`，Linux `xdg-open`）。面板「更多」页展示最近总览图路径与「打开总览图」「打开所在文件夹」两个按钮，成功/失败都有提示。

### 测试

- 新增 `tests/llm-inject-overview-open.test.mjs`（8 条）：用「读 `ctx.llm` 就抛 without inject」的代理模拟真实 Cordis 宿主，验证 `resolveLlmService`、提纲生成、汇总生成、route `summary` op 不再报错；汇总六列表头与状态/活跃时间取值；`image.render` 记路径、`overview.open` 打开/开文件夹/拒绝目录外路径/不存在报错/desktopFiles 不可用回退 OS。
- 新增 `tests/summary-activity-overview-ui.test.mjs`（5 条）：汇总表六列表头、状态徽标、活跃度分档与 `title`、缺时间显示「—」、行突出类；「更多」页总览图路径与两个按钮各调一次 `overview.open`、失败显示可读错误、未生成时不显示按钮。
- 更新 `tests/session-summary.test.mjs`、`tests/summary-table-ui.test.mjs` 的六列表头断言。
- `node --test "tests/*.test.mjs"`：**144 条，144 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**。

## 0.3.8 — 2026-12-17

对话气泡不再折叠；对话自动滚动定位（发送必到底部、底部跟随管家回复、中间阅读不打扰）；总管家有新回复时侧栏亮小红点。

### 新增 / 调整

- **对话气泡不折叠**：用户消息、总管家消息、子会话往来卡片里的回复都不再按长度截断，始终渲染完整文本（用户纯文本、管家 Markdown 渲染），不再出现「展开全文 / 收起」按钮。后端的 `collapsed` 折叠标记继续保留（兼容旧数据与既有契约），客户端渲染直接忽略；简洁 / 详细模式、系统注入折叠、自动通知折叠条、交互卡片默认收起都照旧。
- **对话自动滚动定位**：给 `.stw-detail-body` 挂 `ref` 与 `onScroll`，纯函数 `chatDistanceToBottom` / `isChatAtBottom`（距底 48px 内算在底部）/ `chatAutoScroll` 判断是否跟随。
  - **用户发送消息时强制到底部**（`sendAsk` / `retryOptimistic`），即使之前正在中间阅读；切换会话、切到「对话」标签页同样强制到底部。
  - **已在底部时**（距底 ≤48px），管家新回复 / 乐观消息 / 详情刷新会跟着往下滚。
  - **滚轮处于中间阅读时**，管家返回不改变滚动位置，也不打断阅读；滚回底部后恢复跟随。
- **侧栏小红点**：总管家有新回复且用户没在看总管家对话时，左侧常用会话列表里的总管家条目亮起 8px 红点（`title` / `aria-label` 为「有新消息」）；打开总管家对话看过后熄灭。未读判定按「最后一条管家回复的签名」（轮次 + 长度 + 哈希，纯函数 `lastAssistantSignature` / `stewardUnreadState`）：首次运行只记基线不误报，已读签名存 `localStorage`（`dsh-steward.seenReplies.v1`），刷新页面后仍记得。同时在宿主侧栏图标（`PanelIcon`）右上角同步一个红色圆点。

### 测试

- 新增 `tests/chat-scroll-unread.test.mjs`（10 条）：长消息气泡全文渲染与无 `clamped` / 折叠按钮、往来卡片回复不折叠、系统注入/自动通知/简洁详细切换仍正常、滚动距底判定与边界（48/49px）、容器 `ref`/`onScroll` 与跟随状态、发送强制到底部、切换会话强制定位、侧栏红点亮灭与只点其它会话不熄灭、回复签名与未读判定。
- `node --test "tests/*.test.mjs"`：**131 条，131 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**。

## 0.3.7 — 2026-12-17

常用会话汇总改由模型生成（表格：大致情况 / 待拍板 / 待验收）；修 Markdown 表格在面板里渲染不出来的问题；面板改成「左侧常用会话列表 + 右侧标签页/对话」两栏。

### 新增 / 调整

- **常用会话汇总（LLM）**：新增 `lib/summary.js`。`summarizeSessionsWithModel` 调 `ctx.llm.stream`，把每个常用会话最近 6 轮的对话与待处理迹象作为素材，要求模型只输出 JSON（`rows[].sessionId / situation / decisions / acceptance`），再用 `summaryTableMarkdown` 排成 Markdown 表格。模型失败 / 非 JSON / 截断都返回可读错误，**不用脚本模板兜底**。`route.js` 新增 `summary` op；`tools.js` 新增第 12 个工具 `steward_summary`（返回 `markdown` / `rows` / `provider` / `model` / `generatedAt`）；`index.js` 系统提示要求用户问「常用会话都在干啥 / 汇总」时调它并把表格贴出来。
- **面板摘要页汇总表**：摘要页新增「常用会话汇总」区块，点「生成汇总」调 `summary` op，用真正的 `<table>` 展示四列（会话 / 大致情况 / 待拍板 / 待验收），每行会话名可点开；失败时显示可读错误，不渲染假表格。
- **Markdown 表格渲染修复**：`client.js` 的 `markdownBlocks` / `renderMarkdown` 支持 GFM 管道表格（表头 + `| --- |` 分隔行、对齐、行内代码里的 `|`、`\|` 转义、缺列补空），不再把 `| --- |` 当普通段落文字；表格容器横向可滚，不撑爆气泡；段落与表格之间没有空行也能断开。
- **按原型改版面板布局**：主结构改成 `.stw-shell` 两栏——左侧 `.stw-side` 常用会话列表（头像/名称/置顶/状态点/待处理或提纲首行，点一项切到对话页，可收起），右侧 `.stw-work-head`（当前选中会话标题/状态/连接/刷新 + 五标签页）与标签面板；窄屏（≤720px）侧栏折成顶部横条。原来的「列表」标签页完整卡片、摘要/对话/更多/设置五页与全部功能保留。

### 测试

- 新增 `tests/markdown-table.test.mjs`（6 条）：GFM 表格解析、真实 `<table>` 输出、对齐/转义/缺列补空、段落与表格混排、误判防护、样式断言。
- 新增 `tests/session-summary.test.mjs`（8 条）：素材构建、真实模型调用与 JSON 解析、缺字段/多字段补全、模型失败/非 JSON/截断报错、表格转义、`summary` op 成功与失败、名单为空不调模型、读取每个会话对话。
- 新增 `tests/summary-table-ui.test.mjs`（5 条）：两栏布局与侧栏收起、侧栏点选切对话、汇总入口与空态、点生成调 `summary` op 并渲染四列表格、失败显示错误不渲染假表格。
- `node --test "tests/*.test.mjs"`：**121 条，121 通过，0 失败**。

## 0.3.6 — 2026-12-17

自动通知不再冒充用户发言、不再塞子会话回复全文；子会话往来恢复为历史记录，不再被新回合顶掉；新增可交互的 UI 原型预览。

### 新增 / 调整

- **自动通知渲染成居中的折叠提示条**：`buildDetail` 把插件通过 `sessionController.prompt` 发出的 `[自动通知]` 消息（`source.rpcId` 以 `steward-auto-` 开头，或正文以 `[自动通知]` 开头）单独归为 `auto-notify` 块，默认 `collapsed`，不再混成 `user` 块。客户端渲染为居中的一行「N 个子会话完成了任务」，既不在左也不在右；点开才显示通知原文。简洁模式下该提示条仍可见（系统注入 / 工具 / 结果 / 结束原因仍只在详细模式显示）。
- **去掉界面里的 emoji 标识**：自动通知提示条不再带 ⚡；详细模式的工具块标题去掉 🔧；总管家默认头像从 🐳 改为「管」字标识；`buildDetail` 兼容文本里的行首标记改为「用户：/助手：/工具：」（旧日志里的旧前缀仍能读取，但不再输出）；分享工具提示里的警告符号改为「注意：」。
- **通知正文精简**：`formatCompletionNotice` 去掉「最后回复」全文与 240 字截断，只保留会话名（含 `sessionId`）与非正常结束原因，提示总管家用 `steward_detail` 看最新事实。长文本与 Markdown 链接不再灌进总管家会话。
- **子会话往来跨轮保留**：`collectInteractions` 不再默认只取最新一轮——返回 `turns` 窗口内每一轮触发的发送，按「目标会话 + 触发轮次」分组，每条分组带 `turn` 字段；`latestOnly: true` 仍保留显式“只看最新一轮”语义。同一目标会话的多个轮次共用一次事件流读取，回复按 `[本次发送, 下一次发送)` 区间截取，缓存键带 `turn` 与 `since`。客户端按 `sent[].turn` 把卡片挂回触发轮次的管家气泡，因此自动通知或普通聊天开新回合后，旧的子会话往来卡片不会再消失。
- **可交互 UI 原型**：新增 `design/prototype.html`（纯本地状态，不连宿主）：会话列表、五标签页、简洁/详细切换、自动通知折叠条、子会话往来卡片展开、本地发送追加，以及「模拟：子会话完成一轮 / 普通对话新回合 / 重置演示」按钮；`design/index.html` 加入口，`tests/validate-preview.mjs` 纳入校验。

### 测试

- 新增 `tests/auto-notify-display.test.mjs`（5 条）：自动通知后端归类与折叠、无 source 前缀的旧数据识别、客户端居中折叠条与展开、简洁模式可见性、每轮往来各自挂载且新回合不顶掉旧卡片。
- 更新 `tests/auto-notify.test.mjs`（通知不再带最后回复全文）与 `tests/tabs-chat-ui.test.mjs`（后端往来保留窗口内各轮历史）。
- `node --test "tests/*.test.mjs"`：**102 条，102 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**。

## 0.3.5 — 2026-12-17

对话页回归纯对话，「更多 / 设置」独立成标签页；样式向原生对话靠拢；子会话往来直接挂在触发它的管家气泡上；总管家开始自动收到子会话完成通知；提纲改为真实模型总结。

### 新增 / 调整

- **五个并行标签页**：顶栏标签改为「摘要 / 列表 / 对话」在左、「更多 / 设置」在右。顶栏原来的「更多」折叠按钮与展开区移除，改为固定的「更多」标签页，不再把当前页面顶掉。五个面板都渲染进树、非当前标签用 `hidden` 隐藏。
- **对话页只留对话**：会话操作（打开 / 置顶 / 改名 / 移出 / 设为总管家）、元信息（模型 / cwd / 更新时间 / 会话 ID）、总管家头像、提纲编辑器、模型切换全部迁到「设置」标签页；「更多」页承载导出总览图、现有分享链接、建议与手动添加会话。对话页只剩待答提示（仅在有提问 / 行动卡时出现）、对话与底部发送框；没有待处理时不再常驻「待你拍板 · 暂无」区块。
- **样式向原生对话靠拢**：标签页从药丸块改成细下划线样式（激活标签用主题色下划线）；聊天气泡去掉边框：用户消息用浅色气泡靠右，总管家消息透明纯文本靠左并带头像；加大轮次与气泡间距。子会话往来卡片仍默认收起。
- **子会话往来挂到管家气泡上**：`collectInteractions` 为每条发送标上所属轮次（`turn`）；客户端 `renderTurn` 把往来卡片渲染进该轮最后一条管家气泡内部，不再另起「子会话往来」区块。仍只显示**最新一轮**真正触发的往来；旧数据没有轮次时挂到最新可见轮。
- **子会话完成后自动通知总管家**：`lib/notify.js` 监听宿主 `session/event` 的 `turn/end` 与 `subagent/end`，常用会话（及其子会话）完成一轮或子代理结束后，用 `sessionController.prompt`（`mode: 'queue'`）给总管家发一条 `[自动通知]`，提示它先用 `steward_detail` 看事实、再向用户总结进展。防循环与限流：总管家自己的回合、总管家直接派出的子代理不通知；不在常用范围内的会话不通知；同一会话 8 秒冷却、同一轮去重；多个会话在 1.2 秒合并窗口内同时完成时合成一条；两次通知至少间隔 1.5 秒。`settings.autoNotify.enabled === false` 可关闭；通知失败只记警告，不影响宿主。`index.js` 系统提示段补了收到 `[自动通知]` 后的行为口径。
- **提纲改为真实模型调用**：`lib/outline.js` 新增 `resolveOutlineModel`（优先会话当前模型投影 → `agentDefaultModel` → 模型目录 default）与 `summarizeOutlineWithModel`（`ctx.llm.stream`，60 秒超时，收集 `text-delta`，处理 `error` / `aborted` / `max-tokens`，剥掉模型套的 ``` 围栏）。面板「生成提纲」按钮对应的 `outline.draft` op 与 `steward_outline({ action:'generate' })` 都走这条链；面板失败返回 `steward/outline-failed` + 可读原因；工具在模型不可用时回退为素材 + 本地骨架，让总管家自己写。

### 测试

- 新增 `tests/tabs-v035.test.mjs`（7 条）：五标签与顶栏不再有更多折叠区、对话页只留聊天、设置页收纳、更多页独立、往来挂到管家气泡（含旧数据回退）、空选中空态、样式断言。
- 新增 `tests/outline-llm.test.mjs`（5 条）：真实 `ctx.llm.stream` 调用与 chunk 收集、模型选择优先级、可读错误（模型报错 / 空输出 / 无服务 / max-tokens）、`outline.draft` 接入。
- 新增 `tests/auto-notify.test.mjs`（9 条）：常用会话通知、陌生会话与总管家自身不通知、防循环、子代理通知、去重冷却、合并、无总管家 / 关闭时不发、发送失败不抛、纯函数格式。
- 更新 `tests/tabs-chat-ui.test.mjs` 的标签数断言为五标签。`node --test "tests/*.test.mjs"`：97 条全部通过（原 76 + 21）。
- `node --check dsh-steward/client.js`、`lib/notify.js`、`lib/outline.js`、`lib/route.js`、`lib/tools.js`、`index.js` 通过；`node tests/validate-preview.mjs` 见下。

## 0.3.4 — 2026-12-16

面板改成三个并行标签页、聊天式对话（左右气泡 + 管家头像 + Markdown + 轮次小方块），并让子会话往来只在本次触发时弹出。

### 新增 / 调整

- **三标签页取代布局选择**：去掉 0.3 的布局 A/B/C 下拉与 `localStorage` 记忆，改成顶栏「摘要 / 列表 / 对话」三个标签页，任意宽度下都整页全宽显示，不再把摘要挤在头部一条里。摘要页展示大头像、总管家名称与 ID、`在跑 N` / `待拍板 N` / `常用 N`、总管家提纲全文（可滚动）、分享/总览入口；列表页展示常用卡片与子会话树；对话页展示所选会话的详情与发送框。三个面板都渲染进树、非当前标签用 `hidden` 隐藏。在列表点卡片会切到对话页，`← 返回列表` 回到列表页。
- **聊天式对话 UI**：用户消息靠右、总管家消息靠左；总管家消息旁显示头像（自定义或默认鲸鱼），用户消息不带头像；双方都不再显示「用户 / 助手」昵称行；气泡加了圆角、最大宽度与左右尾巴样式。工具 / 系统注入 / 结果 / 结束原因仍只在「详细」模式显示。
- **总管家消息 Markdown 渲染**：纯客户端安全渲染（不拼 HTML 字符串、不用 `dangerouslySetInnerHTML`）：代码块、标题、粗体 / 斜体 / 删除线、行内代码、有序 / 无序列表、引用、分隔线、段落换行与链接（仅放行 `http(s)`，`target=_blank rel=noreferrer noopener`）；原始 HTML（如 `<script>`）只作为文本显示。用户消息保持纯文本。新增 `.stw-md*` 样式。
- **轮次小方块**：不再在正文里显示「第 N 轮 / 纯文本」标题；对话区左侧渲染一列轮次小方块，每个可见轮一个，可点击高亮并滚动到对应轮（`data-turn-key` + `scrollIntoView`）；含用户发言的轮次标红（`.stw-turn-dot-user`），其余为中性色。
- **输入框质感与 Enter 发送**：发送框加圆角、聚焦描边与内边距；提示「Enter 发送 · Shift+Enter 换行」；Enter 拦截默认换行并发送，Shift+Enter 保留换行，输入法 composing（`isComposing`）期间不发送；Ctrl/Meta+Enter 仍可发送。只读 / 发送中仍禁用。
- **子会话往来只在本次触发时弹出**：`collectInteractions` 现在跟着 `turn/start` 追踪每条 `tool/call` 属于哪一轮（事件自带 `data.turn` 的旧数据仍以它为准），在详情场景只取**最新一轮**的 `steward_ask` / `steward_answer` / `steward_decide`；最新一轮没触发子会话就返回空，正常聊天不再弹出旧轮次的往来卡片。查看的轮次窗口不包含最新轮时也不显示。

### 测试

- 新增 `tests/tabs-chat-ui.test.mjs`（9 条）：三标签页与无布局下拉、切标签显示、列表点卡片切对话、聊天气泡左右 / 头像 / 无昵称、Markdown 渲染与 `javascript:` / `<script>` 防护、无「第 N 轮」与轮次小方块（用户轮红、可点击高亮）、Enter / Shift+Enter / composing 发送行为、往来仅在触发轮显示、`collectInteractions` 只取最新一轮。
- `node --test "tests/*.test.mjs"`：76 条全部通过（原 67 + 9）。
- `node tests/validate-preview.mjs`：ALL OK；`node --check dsh-steward/client.js` 与 `lib/observe.js` 通过。

## 0.3.3 — 2026-12-16

恢复列表页摘要条、默认简洁对话模式，并支持配置总管家头像。

### 新增 / 调整

- **摘要条恢复**：面板顶部（布局 A / C）重新出现摘要条：总管家头像、名称、`在跑 N` / `待拍板 N` / `常用 N` 计数、总管家提纲首行，以及「分享…」「总览页面」两个快捷入口；布局 B 按设计不显示摘要条。带摘要条时头部重复的标题/总管家名/总览按钮收掉，只留连接状态、刷新与更多/布局。
- **默认简洁模式**：详情对话默认只显示用户消息、总管家（及各子会话卡片里的）回复、待拍板与子会话往来卡片；系统注入、工具调用、工具结果、结束原因（note）默认不显示。对话区上方提供 `简洁` / `详细` 两档切换，切到「详细」才把系统注入（仍默认折叠）、工具块与结束原因列出来。`showTools` 仍默认 `false`，切换时按当前模式重新拉取详情。
- **总管家头像**：新增 `avatar.set` op（HTTP 路由与 Typert Remote 共用），支持 `http(s)` 图片地址、`data:image`（PNG / JPEG / WebP / GIF）base64 或不超过 8 个字符的文字 / emoji；拒绝 `javascript:`、`data:image/svg+xml`、`file:`、超长文字与超大 data URL（>420000 字符）。头像存入台账 `settings.stewardAvatar`，在总管家卡片、详情标题与顶部摘要条显示，无头像时用默认鲸鱼图标兜底。配置入口在总管家详情的「更多」里：选图片（本地读取为 data URL，约 300KB 上限）、填图片地址/文字、保存与清除；只读分享不显示编辑入口。
- **增量快照带设置**：`snapshot` 的增量（带 `since`）在 settings / 总管家提纲变化时也会返回新的 `stewardId` / `settings` / `stewardOutline`，所以其他端靠增量轮询也能看到头像与提纲更新，不必等全量刷新；`snapshot` 另带 `stewardOutline`（总管家自己的提纲全文，只给摘要条用，其他行仍只给首行）。

### 测试

- 新增 `tests/summary-mode-avatar.test.mjs`（11 条）：头像 op 的五类输入/拒绝/清除、增量快照带 settings；客户端摘要条计数与头像渲染、默认简洁模式隐藏系统注入/工具/结果/结束原因、`详细` / `简洁` 切换、emoji 与默认头像兜底、只读隐藏编辑入口、`simpleTurns` / `avatarKind` 纯函数。
- `node --test "tests/*.test.mjs"`：67 条全部通过（原 56 + 11）。
- `node tests/validate-preview.mjs`：ALL OK；`node --check dsh-steward/client.js` 与 `lib/route.js` / `lib/ledger.js` 通过。

## 0.3.2 — 2026-12-16

修真实宿主下「总管家详情显示成子会话的内容 / 总管家自己的回复被挤掉」以及子会话往来看不到的问题。

### 修复

- **用户消息归错轮次**：真实 DSH 的 `user/message` 事件没有 `data.turn`，旧 `buildDetail` 把这类事件全塞进第 0 轮，导致总管家第 1、2 轮的用户消息都跑到最前面；现在按事件流里的 `turn/start` 追踪当前轮次（自带 `data.turn` 的旧数据仍以它为准），并丢掉没有任何可读内容的表头空轮（第 0 轮）。
- **`（结束原因：[object Object]）`**：`turn/end` 的 `reason` 在真实宿主是 `{kind:'completed'}` 这类对象，旧代码直接字符串拼接；现在正常结束（`completed`）不显示提示，其余只显示可读的 `kind` / `message`。
- **实时模式下详情不刷新**：`steward/follow` 实时流只推列表快照，旧代码合并快照后从不重读选中会话的详情，于是进入详情时是什么就一直显示什么（总管家的回复、子会话往来、待拍板都不更新）。现在每次流快照合并后都会静默重读当前选中会话的详情；选中项被移除时换下一条也带上当前 `turns / includeTools`。
- **详情可能画成上一个会话的内容**：选中会话切换到新技术之前，旧的 `detail` 还在 state 里，派生数据（播客轮次/待拍板）直接用 `detail` 算。现在只有 `detail.sessionId === selected` 时才用于派生与渲染，切换期间不会再把别的会话（比如 smallY）的原文当成当前会话正文。
- **工具调用默认收起**：真实总管家一轮会调十几次 `steward_*`，工具块默认展开会把总管家自己的答复挤到屏幕外。现在 `showTools` 默认 `false`，需要时勾选「显示工具调用」。
- **工具错误结果可读**：`tool/result` 的 `data.message.isError` 现在会被识别成 `✗ …`，不再一律显示 `✓ 完成`。

### 新增

- **子会话往来卡片**：`detail` op 新增 `interactions`（按目标子会话分组，最近有往来的排前面）：每组包含总管家发过去的每条内容（`steward_ask` / `steward_answer` / `steward_decide` 的参数摘要、模式、时间、是否失败）与子会话在最后一次发送之后的最新一条助手文本回复；发送失败带错误摘要。总管家自己的回复仍只来自总管家会话本身，不再混进子会话内容。面板在总管家对话原文下方按子会话逐张列出卡片（默认收起，点开看「发过去」与「子会话返回」，长回复可展开全文，可「打开会话」）；一次发给多个子会话就列多张卡片。后端对目标会话的回复读取按「发送时间未变 + 20 秒内」缓存，避免 2 秒轮询反复读整份大日志，同时子会话后续的新回复仍能刷出来。

### 测试

- 新增 `tests/detail-turns-interactions.test.mjs`（6 条）：真实事件形状下用户消息归轮、对象结束原因、旧数据兼容、往来按会话分组与发送时间过滤、多目标/失败、`detail` op 返回 `interactions`。
- 新增 `tests/interaction-cards.test.mjs`（4 条，React stub）：总管家回复可见、卡片默认收起、展开看发送与返回、多卡片顺序、旧详情不串台、工具调用默认隐藏。
- `node --test "tests/*.test.mjs"`：56 条全部通过（原 46 + 10）。

## 0.3.1 — 2026-12-16

修真实 DSH 0.3.0-rc.2 宿主下的两个契约错误（0.3.0 只跑了 stub 测试，没接真宿主）。

### 修复

- **发送失败：`Cannot read properties of undefined (reading 'throwIfAborted')`**
  宿主的 `sessionController.state / projections / list / prompt` 都把 `AbortSignal` 当必填参数（方法体第一行就是 `signal.throwIfAborted()`）。插件此前调用时没传，`prompt` 直接抛错，面板显示为 `发送失败：…（steward/failed）`；同一原因也会让 `state` / `projections` / `list` 静默失败，表现为状态、待拍板、模型投影读不出来。
  修法：`lib/observe.js` 导出 `NO_ABORT_SIGNAL`（一个永不中止的 `AbortSignal`），`state` / `projections` / `list` / `prompt`（route.js 与 tools.js 的 `steward_ask`）以及 `subagents.listDescendants` 全部带上它。
- **模型目录读不出来**：宿主没有 `sessionController.modelCatalog()`；真实入口是 `modelController.catalog()`（`@deepseek-ai/dsh-api-settings-controller`，Remote 名 `models/catalog`）。新增 `readModelCatalog(ctx)`，`route.js` 的 `model.catalog` 与 `steward_model({action:'list'})` 都改走它；缺服务时返回可读错误。

### 测试

- 新增 `tests/host-signals.test.mjs`（6 条）：用「不带 signal 就抛 throwIfAborted」的严格假宿主锁定上述契约（snapshot / ask / readState / readDecisionProjections / readPressure / readQuestionState / buildRows / model.catalog）。
- `node --test "tests/*.test.mjs"`：46 条全部通过（40 + 6）。

## 0.3.0 — 2026-12-16

按 `tasks/prd-steward-0.3.md` 实现 0.3：分享诊断、结构化详情与折叠、实时增量、提问卡片状态、总览独立页面与三栏布局。

### 新增

- **总览独立页面**：`lib/overview.js` 的 `buildOverviewHtml` 生成完整 HTML（任务提纲 / 执行进度 / 待拍板三区块，提纲全文固定在 `<details>` 中可展开/收起，空态与只读说明齐全）；`route.js` 新增 `overview` op 返回 `{ html, generatedAt }`，数据只经 steward 自己的 Remote/HTTP 出口，viewer 可用；面板顶部「总览页面」以 Blob 新窗口打开并提供内嵌 iframe 兜底，PNG 仅作「导出图片」保留（`image.render` 未注入渲染器时默认回退 `renderOverview`）。
- **结构化详情与折叠**：`buildDetail` 新增 `transcript: [{ turn, blocks: [{ kind, text, lineCount, collapsed? }] }]`；`<system-reminder>` 等系统注入独立成 `system-injection` 块并默认折叠；长 user/assistant 消息（>600 字或 >8 行）默认折叠、全文保留，可展开/收起；旧 `text` 字段与 `turns` 数字数组保留兼容，客户端在无 `transcript` 时退回 `parseTurns`。
- **实时通道**：`lib/remote.js` 注册 `steward/follow`（stream，`mode:'stream'`，带取消信号）与别名 `subscribe`；服务端按游标增量推送 `{type:'delta'|'snapshot', value}`。客户端优先订阅 stream，状态显示「实时更新」；不可用或断开时自动退回 **≤2 秒一次**的增量轮询（带游标），并显示「轮询更新 / 重连中」。
- **增量快照游标**：`snapshot` 返回不透明 `cursor`；带 `since` 时返回 `items`（新增/变更行）与 `removed`（显式移除），未出现的旧条目由客户端保留；状态无变化时游标不变，历史保留 8 版、过期回全量。客户端按 `sessionId` 合并，不整表替换。
- **提问卡片状态**：提问投影带 `state`（`open` / `continued`）；只有 `continued` 可提交，`open` 显示「模型还在跑，等它挂起后才可作答」并禁用；提交前服务端再校验一次，`open` 返回 `not-ready` 且不调用宿主。`answer` 错误码映射为 `delegated` / `caller-not-live` / `queued` / `bad-answer` / `stale`，保留 `code` 与中文原因；子代理提问（`DELEGATED_CALLER`）明确提示人不能代答。另一端先答上时卡片自动收成「已在原生界面回答」并提示。
- **分享失败诊断**：`shareFailure` / `probeLiveshare` 把失败拆成 `validate` / `steward` / `no-service` / `service-error` / `test-relay` / `create` / `add-sessions` / `capabilities` 阶段，返回 `code + details.stage + 底层信息`；`snapshot` 增加 `sharesError` 与 `shareCapability`；面板显示阶段诊断、可重试、可复制诊断文本，能力不可用时禁用「生成分享链接」并提示原因；`steward_share` 工具同样给出阶段与错误码。
- **客户端布局与交互**：头部压缩（`max-height:30vh`），详情改为「头部 + 独立滚动正文 + 底部固定发送框」；新增布局 A/B/C（宽屏下 C 为三栏，右侧抽屉放分享与建议），选择记在 `localStorage`；元信息、提纲、模型与分享/建议收进可折叠的「更多」。
- **乐观发送**：发送消息后立即在详情插入本地占位（「发送中…」），失败标红并提供「重试 / 关闭」，输入框内容保留到成功；成功后静默刷新详情并清理占位。
- **移除后的选中策略**：移出常用或列表里消失的会话会清理折叠态与答题草稿，选中项被移除时自动选中相邻下一条，没有下一条回空态。
- **只读查看**：viewer 页面按 `/__liveshare/context` 的 `sessionMode` 判定只读，显示只读横幅，禁用发送、答题、行动卡、改总分/别名/置顶/移出、模型、提纲保存等写操作。
- **adopt 自动入常用**：设为总管家时会话自动加入常用名单并置顶（`addedBy:'adopt'`、豁免 `maxWatch`）；取消只取消置顶，不移出常用。
- **主题变量修正**：弹窗与面板改用 live 主题 token（`bg-layer-1/2`、`bg-overlay`、`border-l1/l2`），不再引用不存在的 `bg-elevated` / `border-l3`，并给出不透明底色兜底。

### 测试与验证

- `node --test "tests/*.test.mjs"`：40 条全部通过（原红灯基准全部转绿）。
- `node tests/validate-preview.mjs`：ALL OK。
- `node --check dsh-steward/client.js` 与 `lib/*.js` 语法检查通过；客户端纯函数与一次渲染用 React stub 冒烟通过。
- 仍非实机：未做真实浏览器截图/交互验收，也未做手机 Liveshare viewer 端到端。

## 0.2.1 — 2026-12-16

修复重做面板时漏掉的客户端槽位注册：侧栏图标、主面板、会话头部按钮都不出现。

### 修复

- **`client.js` 的 `apply` 恢复了三段槽位注册**（此前只剩字典注册，三个入口全丢）：
  - `main`（`key: 'steward'`）→ 主面板 `PanelApp`
  - `sidebar.panellist`（`id: 'steward'`, `order: 6`, `label: () => t('panel')`）→ `PanelIcon`
  - `conversation.session.header.actions`（`id: 'steward-session-actions'`, `order: 6`）→ `SessionActions`
- 三段都用 `ctx.effect(() => ctx.slots.inject(... , () => ctx.slots.register(...)))` 包着，随插件卸载清理。

### 验证

- `node --check dsh-steward/client.js` 通过。
- 新增 `.apw-tmp/steward-slot-registration.mjs`（stub ctx）断言 `apply` 确实向上述三个槽位注册，且注册参数（`key` / `id` / `order`）正确。
- 已有 stub 测试全绿：纯函数/传输、面板交互 87/87、分享交互 54/54。
- 用 DSH 的 live slot inspector 核对：`main`、`sidebar.panellist`、`conversation.session.header.actions` 三个槽位的 occupants 都已包含 steward 且 `active: true`。
- 仍非实机：没有做真实浏览器截图 / 视觉验收，也没做手机 Liveshare viewer 端到端。

## 0.2.0 — 2026-12-15

适配 **DSH 0.3.0-rc.2**；重做面板并让手机 Liveshare viewer 能直接调总管家面板。

### 新增

- **Typert Remote 面板接口**（`lib/remote.js`）：`ctx.provide('steward', svc)` + `typert.register` 注册严格 descriptor `@local/dsh-steward#steward/call`，入参 `{op, body}`；失败抛 `isDSHRemoteError` + `code`。注册诊断写到 `$DSH_HOME/state/dsh-steward/remote-status.json`。桌面端和手机端共用这一条，`/api/steward` 只作没有 `connection` 时的回退。
- **分享授权链**（`lib/share.js`）：面板与 `steward_share` 共用的唯一创建路径：读实时能力目录挑分组 → relay 自检（明确不通就不创建）→ `create` → 把其余常用会话 `addSessions` → `setCapabilities({viewerPluginAccess:'custom', viewerPlugins:[{plugin, mode:'all'}]})`。每一步部分失败都保留在 `warnings` / `capabilities.error` 里，不吞。
- **手机分享选项**：权限 `view` / `write`、有效期 30 分钟 / 2 小时 / 12 小时 / 24 小时 / 7 天或自定义 1–10080 整数分钟；二次确认后才创建；结果区显示链接、权限、有效期、二维码与警告；已有链接可显示二维码 / 停止分享（也二次确认）。
- **子会话树**：主会话的 agent 子会话按父子关系多层展开/收起，孤儿与未知父节点也列出。
- **重做面板 UI**：窄屏（<900px）单列、详情整页、返回按钮；宽屏（≥900px）左列表右详情两栏各自滚动；正文 14px 起、提示 12px 起、按钮/输入 ≥40px、选项 44px；统一用宿主主题 CSS 变量。
- **详情阅读**：轮次按 10 轮分页（每次最多 20 轮）、可切换显示工具调用、截断明说；挂起项分提问（单选/多选/自定义答案、`detail` 说明）、行动卡（动作名 / 简报 / 参数）、工具出错、子会话卡住展示。
- **写操作反馈**：`answer` 的 `answered` / `stale` / `queued` / `refused`、`decide` 的 `accepted` / `settled` / `refused` / `failed` 各有提示；失败保留输入的草稿；提纲生成与轮询不会覆盖未保存的手改文字；`image.render` 返回 HTML 时用警告色说明是降级。
- **加载 / 失败 / 空态**：首次读取、轮询失败保留旧数据、空名单、模型目录为空或失败、二维码库缺失都有明确文案与重试。
- **安全**：二维码 SVG 只在白名单校验通过后内嵌；分享链接/会话文本都按纯文本渲染；写操作按 `busy` 防重复提交。

### 变更

- `package.json` 增加 `exports`（`.` / `./client` / `./locale/*.json` / `./icon`）与 `files`；`engines.dsh` 定为 `^0.3.0-rc.2`；版本升到 `0.2.0`。
- `steward_share` 与面板现在都会校验 `ttlMinutes` 为 1–10080 的整数（工具参数说明同步）；创建结果的提示会说明是否已授权手机 viewer 面板 Remote，部分失败时列出 warnings。
- `/api/steward` 的 op 面与 Remote 共用 `lib/route.js` 的 `createOps(deps).handle(op, body)`；`snapshot` 增加 `suggestions` / `suggestPool` / `shares` 字段供新版面板使用。
- 详情 `attention` 增加 `action-card` 的 `action`（动词名）及提问的完整正文/选项描述；`answer` / `decide` 返回带 `status` 与 `message` 的结构化结果。
- README / docs/DETAIL.md 同步到 0.2.0：数据目录更正为 `state/dsh-steward/`，补 Remote 数据面与分享授权流程。

### 验证口径

- 已做：`node --check`；纯函数与传输（`rpc` / `/api/steward` 回退）stub 测试；`PanelApp` / `SessionActions` 的 stub 渲染与交互测试；`share.js` 的 mock 单测；热重载后只读核对 `remote-status.json`（`provide.ok` / `register.ok`，catalog 含 `@local/dsh-steward#steward/call`）。
- **未做**：真实创建 Liveshare 分享、真机/手机 viewer 端到端、真实浏览器里的视觉验收。stub 不等于实机；手机侧是否渲染本插件面板仍以实际分享为准。

## 0.1.0 — 2026-12-14

首个可用版本。范围与落地方案 §10 M1 一致。

### 新增

- **总管家身份**：`steward_adopt` 指定全局唯一的管家会话；`steward_*` 11 个工具只在该会话可见。
- **常用名单**：手动加星（会话标题栏 ★ / 面板下拉 / `steward_watch add`）与助手建议池（`steward_watch suggest`，需你点「加入」）两条来源，互不越权。
- **总览表**：会话名、状态（working / needs-you / queued / idle / cold）、当前模型、待处理数量、提纲版本、最近活动。
- **详情抽屉**：跨会话读最近若干轮对话原文与工具调用，展示挂起的提问与行动卡。
- **跨会话写**：`steward_ask`（queue / steer）、`steward_answer`（代答提问）、`steward_decide`（执行行动卡）。
- **模型面**：`steward_model` list / get / set，带二次确认口令。
- **提纲**：`steward_outline` get / generate / save，手动按需生成并持久化，带版本号。
- **总览图**：`steward_image` 渲染成图，DOCX→PNG，渲染失败降级 HTML 并说明原因。
- **手机分享**：`steward_share` create / list / stop，Liveshare 链接，默认只读，relay 自检不通过则拒绝生成。
- **系统提示段**：只对总管家会话注入操作口径（先拿事实再回答、写操作确认分级、找不到就如实说）。

### 修复

- 助手「建议」原先会直接落进常用名单，等于助手可以自己把会话塞进来。改为独立 `suggest` 池：`steward_watch suggest` 只写池子并留审计，`add` 时才真进名单并清掉对应建议。

### 已知限制

- 别的会话里挂着的系统批准类确认（批准/拒绝）没有跨会话读取面，读不到也代不了；只能显示提问与行动卡。
- 往休眠会话发消息会唤醒它，可能立刻开始新回合。
- 提纲生成消耗总管家自身上下文，因此默认手动触发。
- 手机端是否渲染本插件面板槽位取决于 Liveshare viewer；不渲染时降级为看会话对话原文。
