# steward-agent-remote

[![Version](https://img.shields.io/badge/version-0.6.1-blue.svg)](dsh-steward/CHANGELOG.md)
[![DSH Engine](https://img.shields.io/badge/DSH-0.3.0--rc.2-4c1.svg)](package.json)
[![Tests](https://img.shields.io/badge/tests-260%20passed-brightgreen.svg)](#本地校验)

DeepSeek Harness（DSH）插件 **总管家（`@local/dsh-steward`）** 的源码仓库，包含 Host/Client 实现、文档、静态与可交互设计预览，以及契约与 UI 测试套件。

## 安装

仓库根目录已提供 DSH bundle 清单，在 DSH「插件」页的**添加插件**里输入仓库地址即可安装（不需要子目录参数）：

```
github:KurilX/steward-agent-remote
```

也可以使用 `git+https://github.com/KurilX/steward-agent-remote.git` 或 `https://github.com/KurilX/steward-agent-remote`。

如需固定版本，在末尾追加 `#<完整提交哈希>`。旧的子目录写法 `github:KurilX/steward-agent-remote#path:/dsh-steward` 仍可用。安装后需在插件页启用 `@local/dsh-steward`（或按 DSH 提示立即启用）。

> **定位**：协调者（`dsh-orchestrator`）负责「拆解与派发任务」；总管家负责「**看住已经在跑的常用会话**」，提供跨会话状态总览、原文查看、消息干预、代答提问、执行行动卡、模型切换、排班备忘与远程操控（Liveshare 网页 / 飞书机器人）。

---

## 核心特性

### 1. 多会话总览与交互面板
- 侧栏铅笔和列表的「重命名」同步修改 DSH 原生标题并清除本地别名。只想改变面板显示时，可用设置中的「设置别名」。
- 展开对话页「用量」查看全会话按模型累计的输入、缓存命中、输出和估价。插件的提纲、汇总、时间线请求从本版起记入选用模型的会话，跨会话生成通常记在管家名下。缺失用量的调用只显示次数。
- 单价按每百万 tokens 的人民币金额在本机保存。默认参照 [DeepSeek 的高峰时段价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)，Pro 的输入、输出、缓存读取按 9、27、0.30 元计算，其余模型以 Flash 的 2、8、0.04 元为示例。缓存写入按普通输入计价。可按实际渠道调整，最终以服务商账单为准。
- **两栏工作台**：左侧为常用会话侧栏（状态点、置顶、未读红点，支持收起），右侧为并行标签页（摘要 / 列表 / 对话 / 日程 / 更多 / 设置），支持子会话树逐层展开。
- **状态与未读追踪**：统一归纳五种状态（`working` / `needs-you` / `queued` / `idle` / `cold`）；宿主左侧插件栏通过官方 `sidebar.panellist.trailing` 槽位显示未读红点。
- **聊天式对话体验**：支持 GFM 管道表格与安全 Markdown 渲染、轮次定位索引、简洁/详细模式切换、Enter 发送 / Shift+Enter 换行、乐观发送与智能自动滚动；默认加载最近 20 轮，顶部可按 +20 向上翻阅（上限 500 轮）。
- **移动端适配**：内置 `<=600px` / `<=420px` 响应式断点（标签栏横滚、汇总表自动转卡片、`100dvh` 弹层、16px 输入框防 iOS 聚焦放大）。

### 2. 智能提纲、汇总与自动通知
- 在 **设置 → 生成模型** 分别选择时间线、提纲和汇总的模型与自动开关。设置即时保存，对全部会话生效。切换模型后从下次生成开始使用，不改动会话或宿主默认模型。
- 时间线默认跟随总管家，提纲跟随目标会话，汇总默认跟随总管家。关闭时间线自动生成后仍保留任务记录与回复摘录。提纲和汇总关闭自动生成后可手动生成，沿用各自指定的模型。选择其他服务商时，该任务的摘录会发送给所选服务商。
- 项目提纲与汇总排除总管家自身。项目提纲每会话最多近 4 轮，共享 6000 字符摘录预算。单会话提纲最多近 8 轮，另附最多 4 条待处理迹象。提纲输出上限 1200 tokens。
- 汇总每会话最多近 6 轮、1600 字符摘录和 3 条待处理迹象，每批最多 6 个会话。自动生成复用素材未变的行。手动生成会重新请求模型。时间线只取本轮指令前 1000 字符、最后 16 条步骤和末尾 2400 字符回复，输出上限 550 tokens。以上字符数均指素材，实际 token 数还包括提示词等开销。
- **四节项目化提纲**：按「目标 / 已完成 / 正在做 / 阻碍」四节彩色标签渲染，每节内按实际项目独立分点（跨项目不合并）。
- **六列常用会话汇总**：`会话 / 状态 / 活跃时间 / 大致情况 / 待拍板 / 待验收`——状态与活跃时间由程序按事实填充，其余列由模型生成并落库持久化，工具（`steward_summary`）与面板共享同一份台账。
- **自动生成与防积压（Auto Digest）**：子会话回合结束后自动防抖并队列合并重生成提纲与汇总（并发保护，不覆盖用户手动修改）；可在设置中随时关闭。
- **自动通知（Auto Notify）**：监听 `turn/end` 与 `subagent/end`，去重、冷却、合并后向总管家发送精简提醒，在对话流中渲染为居中折叠提示条。

### 3. 日程排班、时间线与备忘录（0.5.0）
- **一次性排班与立即执行**：支持指定时间预约或立即派发指令（本机台账持久化，最多保留 200 条；停机到期任务恢复后补发，切换总管家自动暂停/恢复）。
- **自动工作时间线**：每轮管家对话结束后整理工作时间线，支持将历史任务带回输入框二次派单。
- **待办与待验收清单**：`摘要` 与 `日程` 页均提供清单视图；总管家可通过 `steward_memo` 查看与添加事项，完成与验收由用户亲自勾选；汇总表的非空待验收项会自动去重入库。
- **高清总览图渲染**：优先使用本机 Edge / Chrome 无头模式生成静态长图海报（含时间线、清单摘录与排班），缺少浏览器时降级尝试 `officeKit`；同时支持独立 HTML 总览页与快捷打开/定位文件。

### 4. 飞书原生工作台与手机分享
- 飞书机器人启用并完成绑定后，常用会话和子任务结束会合并私发给绑定用户。卡片按板块拆分，长内容和次要按钮可展开，列表和汇总支持翻页。长回复最多展示 4800 字符、12 段，拒卡时回退到 1200 字符以内的文字，完整对话保留在插件中。
- **扫码一键接入**：面板通过飞书设备注册流程（`init -> begin -> poll`）生成离线二维码，扫码自动创建 PersonalAgent 机器人、保存凭据、建立长连接并绑定唯一操作者；手动填写 App ID / App Secret 保留为折叠高级入口。
- **飞书头像同步**：连接期间自动读取并每 30 分钟刷新机器人头像，未设置自定义头像时默认跟随，也支持手动切换或恢复。
- **原生互动卡片与自然语言对话**：
  - 私聊发送自然语言自动以 `queue` 模式转发给总管家（成功优先回 OK 表情；忙碌时提示排队并支持 `插队 <内容>` 走 `steer` 打断）。
  - 仅首词精确匹配指令词时按本地指令执行（如 `面板`、`列表`、`汇总`、`提纲`、`总览图`、`待办`、`待验收`、`时间线`、`排班`、`看`、`问`、`答`、`按`、`模型`、`添加`、`移除`）。
  - 回传前自动将 GFM 管道表格转为按行分条格式、将本机路径链接转为可读纯文本，富文本回复走互动卡片（被拒自动回退纯文本）。
- **提问主动推送与暂存作答**：总管家或常用会话触发 `ask_user_question` 时自动推送带按钮的互动卡片；提问仍处于 `open` 状态时先暂存答案，挂起后自动提交并回执。
- **Liveshare 手机网页分享**：基于 Typert Remote（`steward/call` + `steward/follow` 实时流）与阶段化失败诊断，支持 `view`（只读）/ `write`（可写）权限、自定义有效期、二维码与一键私发飞书。

#### 飞书机器人自定义菜单配置（可选）

在飞书开放平台「机器人 -> 自定义菜单」中选择推送事件，订阅 `application.bot.menu_v6` 并发布应用后，可获得常驻快捷入口（仅响应绑定用户）：

| 菜单名称 | 事件值（Event Key） |
|---|---|
| 管家面板 | `steward_panel` |
| 总览图 | `steward_overview` |
| 待办 | `steward_todo` |
| 待验收 | `steward_review` |
| 时间线 | `steward_timeline` |
| 排班 | `steward_agenda` |

---

## 仓库结构

| 路径 | 说明 |
|---|---|
| `package.json` / `locale/` | 仓库根目录的 DSH bundle 清单与展示元信息：可直接用仓库地址安装，入口与资源指向 `dsh-steward/` |
| `dsh-steward/` | 插件主体：`index.js`（Host 入口）、`client.js`（Web Client）、`lib/`（业务模块）、`locale/`、`docs/DETAIL.md`、`cordis.patch.yml`、`icon.svg` |
| `design/` | 静态设计预览（桌面、手机、PC viewer、总览页）及可交互原型 `prototype.html`（纯本地 HTML/CSS/JS） |
| `tasks/` | PRD、TDD 与迭代设计计划（`prd-steward-0.3.md`、`tdd-steward-0.3.md` 等） |
| `tests/` | 契约与 UI 测试套件（`node:test`）及预览结构校验脚本 `validate-preview.mjs` |

### `dsh-steward/lib/` 模块一览

| 模块 | 职责 |
|---|---|
| `ledger.js` | 台账原子读改写、配置默认值与审计日志 |
| `tools.js` | 14 个 `steward_*` 工具定义、范围校验与二次确认 |
| `route.js` | 面板 `op` 统一分发（Typert Remote 与 `POST /api/steward` 共用）与增量游标 |
| `remote.js` | Typert Remote 注册（`steward/call`、`steward/follow`）与注册诊断 |
| `observe.js` / `act.js` | 跨会话观察（列表/详情/transcript/模型/子代理树）与写操作（发消息/代答/按键） |
| `outline.js` / `summary.js` | 模型驱动的四节项目化提纲与六列会话汇总 |
| `autodigest.js` / `notify.js` | 子会话完成后的自动重生成调度（最新优先合并）与自动通知（冷却/去重/防循环） |
| `memo.js` / `planner.js` | 待办/待验收备忘录（去重入库）与一次性排班/时间线引擎 |
| `board.js` / `overview.js` / `poster.js` | 看板数据聚合、HTML 总览页与本机 Edge/Chrome 无头总览海报渲染 |
| `feishu.js` | 飞书长连接网关、扫码创建、头像同步、指令与卡片渲染、提问推送与暂存作答 |
| `share.js` / `qr.js` / `confirm.js` | Liveshare 分享流程与阶段诊断、二维码生成、二次确认令牌 |

---

## 工具面（14 个工具）

> `steward_*` 工具**仅对被设为总管家的会话可见**。

| 工具 | 用途 | 范围限制 / 确认策略 |
|---|---|---|
| `steward_overview` | 获取常用会话状态、模型与待处理项 | 只读 |
| `steward_detail` | 读取会话最近轮次原文、工具调用与挂起项 | 仅限常用范围 / 只读 |
| `steward_summary` | 生成并落库六列常用会话汇总表 | anchor 限常用范围 / 直接执行 |
| `steward_outline` | 读取、生成或保存四节总管家提纲 | 仅限常用范围 / 直接执行 |
| `steward_memo` | 列出或添加待办/待验收事项（勾选由用户完成） | 直接执行 |
| `steward_ask` | 向会话发消息（`queue` 排队 / `steer` 插话） | 仅限常用范围 / 直接执行 |
| `steward_answer` | 代答会话中挂起的 `ask_user_question` | 仅限常用范围 / 直接执行 |
| `steward_decide` | 执行会话中挂起的行动卡 | 仅限常用范围 / 直接执行 |
| `steward_watch` | 管理常用名单（`list` / `suggest` / `add` / `remove` / `pin` / `rename`） | `add` **需用户确认口令**；`suggest` 可对范围外提建议 |
| `steward_model` | 查询模型目录/会话模型，切换模型（支持子代理会话） | 仅限常用范围 / `set` **需确认口令** |
| `steward_share` | 创建、列出或停止 Liveshare 手机分享链接 | **需确认口令** |
| `steward_adopt` | 指定或取消全局唯一总管家会话 | **需确认口令** |
| `steward_image` | 生成总览图（PNG / HTML） | 只读 |
| `steward_feishu` | 查看飞书状态、推送面板/详情、管理绑定与断开连接 | `push_session` 限常用范围 / 直接执行 |

---

## 数据存储

| 数据 | 位置 |
|---|---|
| 名单 / 建议池 / 总管家 / 提纲 / 汇总 / 备忘 / 排班 / 审计 | `$DSH_HOME/state/dsh-steward/ledger.json` |
| 飞书 App ID、平台与绑定信息（不含 Secret） | `ledger.json` -> `settings.feishu` |
| 飞书 App Secret | 宿主 `credentials`（key: `steward/feishu`）；降级文件 `feishu-secret.json` |
| Remote 注册诊断 | `$DSH_HOME/state/dsh-steward/remote-status.json` |
| 总览图输出目录 | `$DSH_HOME/state/dsh-steward/overview/` |
| 会话原文 | 不复制、不缓存，按需直读宿主 |

---

## 本地校验

```bash
# 运行全部契约与 UI 测试（当前 260 / 260 通过）
node --test "tests/*.test.mjs"

# 校验设计预览页结构、CSS 变量引用与内联脚本语法（预期 ALL OK）
node tests/validate-preview.mjs
```

---

## 版本摘要

详细变更记录见 [dsh-steward/CHANGELOG.md](dsh-steward/CHANGELOG.md)，完整使用手册见 [dsh-steward/README.md](dsh-steward/README.md) 与 [dsh-steward/docs/DETAIL.md](dsh-steward/docs/DETAIL.md)。

| 版本 | 核心变更 |
|---|---|
| **0.6.1** | 时间线、提纲与汇总支持独立选择模型和自动开关 |
| **0.6.0** | 飞书完成提醒和折叠卡片、会话计量、增量汇总、原生改名、滚动轮次与事项分组 |
| **0.5.1** | 仓库根目录提供 DSH bundle 清单，可直接输入仓库根地址安装（无需 `#path:/dsh-steward`） |
| **0.5.0** | 飞书原生工作台与自定义菜单、待办/待验收备忘录（`steward_memo`）、一次性排班与自动工作时间线、本机 Edge/Chrome 无头总览海报、飞书头像同步、Liveshare 链接私发飞书、自然语言转发 OK 表情回执 |
| **0.4.5** | 飞书自然语言回复排版优化：GFM 管道表格转按行分条、本机文件链接转可读文本、富文本回复走互动卡片（被拒回退纯文本） |
| **0.4.4** | 飞书静默转发与 `插队`（`steer`）、`ask_user_question` 主动推送与暂存自动作答、总管家常用会话范围限制与 `steward_watch add` 用户审批 |
| **0.4.3** | 飞书直接发送自然语言自动转给总管家并回传回复，仅首词精确匹配时走本地指令 |
| **0.4.2** | 飞书扫码自动创建 PersonalAgent 机器人并绑定，离线 SVG 二维码，手动入口折叠保留 |
| **0.4.1** | 提纲按项目分点、`steward_summary` 结果落库修复、面板移动端断点适配 |
| **0.4.0** | 新增飞书机器人分享通道（长连接、绑定码白名单、互动卡片与指令操控） |
| **0.3.x** | 两栏五标签工作台、模型提纲与六列汇总、自动通知/自动生成、子代理切模型、实时增量流与 Liveshare 只读分享 |

---

## 安全说明

- **凭据隔离**：飞书 App Secret 仅写入宿主 `credentials` 服务（降级时写入受限本地文件），不进入台账、快照、审计、日志或错误消息；仓库提交内容不包含本地临时文件、历史会话记录、个人配置或凭据（见 `.gitignore`）。
- **最小权限边界**：飞书网关仅响应已绑定的唯一 `open_id`（群聊还需 `@` 机器人）；总管家工具对范围外会话一律拒绝；新增常用会话、切模型、生成分享与切换总管家均要求二次确认口令。

## 已知边界与待实机验收项

- **跨会话系统批准**（批准/拒绝类确认）无宿主跨会话读取面，仅支持代答 `ask_user_question` 与执行行动卡。
- **飞书端到端实测**：扫码注册、提问推送与暂存作答、互动卡片富文本/表格渲染、自定义菜单回调与图片上传依赖真实飞书应用权限（长连接回调 `card.action.trigger`、菜单事件 `application.bot.menu_v6` 与图片上传权限），需在实机环境确认。
- **移动端真机验收**：`<=600px` / `<=420px` 断点、设计预览页与 Liveshare viewer 端到端交互以真实浏览器与手机实测为准。
