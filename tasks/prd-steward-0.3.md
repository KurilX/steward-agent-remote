# 总管家（dsh-steward）0.3 修复与面板重做 PRD

| 项 | 值 |
| --- | --- |
| 文档版本 | v2（2026-12-16，补入拍板结论与提问卡片兼容性调查） |
| 状态 | 待评审（本轮只交付 PRD / TDD 计划 / 红灯基准测试 / HTML 预览，不改实现） |
| 目标版本 | dsh-steward 0.3.0（当前 0.2.1） |
| 相关文件 | `dsh-steward/lib/route.js`、`lib/observe.js`、`lib/share.js`、`lib/overview.js`、`lib/remote.js`、`client.js` |
| 本轮交付物 | `tasks/prd-steward-0.3.md`（本文）、`tasks/tdd-steward-0.3.md`、`tests/*.test.mjs`、`tests/validate-preview.mjs`、`design/*.html`、`design/preview.css` |
| 输入来源 | 用户 2026-12-16 报出的 6 个问题 + 1 张透明重叠截图 + 1 条布局诉求（上半区过大、对话记录才是高频区）+ 同日对 OQ 与小决定的拍板 + 「DSH 原生提问时总管家也要能作答」的新增需求 |

### 1.2 本轮新增范围（2026-12-16 下午追加）

鱼片在评审 v1 后补了 6 条拍板与 1 条新需求，本版全部落档（详见 §2.1、§3.9、§10）：

1. 不代重启客户端——禁止要求重启；根因验证只能靠静态 / live 只读证据，或等鱼片自己重启后再验。
2. 实时更新首选 steward 自己的 Remote stream；不行则轮询，但**必须增量**（cursor/offset/seq 合并，不整表替换）。
3. 常用满 `maxWatch` 时 adopt 豁免上限。
4. 取消总管家时保留在常用、取消置顶（不自动移出常用）。
5. 移除当前选中会话后自动选中下一条。
6. 提纲全文进总览，太长给「展开」按钮；**总览不是图片，而是另一个面板页面，且分享连接者也能访问**。
7. 新增：DSH 发起提问（`ask_user_question`）时，总管家面板要有对应卡片，可点选项或自己输入；原生提问框保留、两边并存，**任一边先答上即放行**，另一边随之关闭/失效；并支持总管家替鱼片回答子对话里的提问。

---

## 1. Introduction / Overview

总管家面板当前有六个被用户实际遇到的问题，外加一条布局重做诉求。它们不是六个孤立的小 bug：**面板缺一条「数据可诊断 + 事件可推送 + 内容可分层」的骨架**，所以每处都退化成「一发即忘 + 5 秒整表轮询 + 原文平铺」。

本 PRD 定义 0.3 要修什么、验收怎么测、哪些不在本轮做。本轮**不修改任何实现代码**，也不动运行中的客户端；产物是 PRD、TDD 计划、先红的基准测试和可预览 HTML。

### 1.1 六个问题（用户口径，不可缩水）

| # | 用户原话/现象 | 代码事实（已核实） |
| --- | --- | --- |
| P1 | 生成分享链接失败：`这个 profile 没装 liveshare 能力（steward/failed）` | `lib/share.js:34`、`lib/route.js:373/410`、`lib/tools.js:689` 四处同一文案，把「未安装 / 未启用 / 加载失败 / 服务不可见」折叠成一句 |
| P2 | 对话详情里用户说过的话没法展开；`<system-reminder>` 等系统注入被当正文显示 | `lib/observe.js:316-370` `buildDetail` 只按 `block.type==='text'` 拼字符串，不分类；`client.js:1866-1893` 直接渲染文本块，无折叠控件 |
| P3 | 面板不能直接给总管家发消息并实时看到返回 | `lib/route.js:258-277` `ask` 一发即忘；`client.js:25` `REFRESH_MS=5000` 整表轮询 |
| P4 | 把会话移出常用后多出一个空白位置，后面的卡片没补上 | `lib/route.js:161-168` 只 `delete s.watch[id]`；`client.js:1757-1790` 按快照 rows 渲染，key 为 `row.sessionId || 'row-'+index`。**根因未定位**，见 §3.4 |
| P5 | 设为总管家后不会自动加入常用并置顶；不加入常用就不在面板显示 | `lib/route.js:198-219` `adopt` 只写 `settings.stewardId`，不写 `watch`；`watch.add`（136-159）`pinned` 默认 `false` |
| P6 | 总览图太简略 | `lib/overview.js` 单表一行一常用会话；`lib/route.js:422-426` 只传 `rows`，不含提纲全文、进度、待拍板明细 |
| P7 | 弹窗透明重叠（截图） | `client.js:512-513` `.stw-dialog` 用 `var(--dsw-alias-bg-elevated)`，**该 token 不在 live 主题 token 目录里**（只有 `bg-base/bg-layer-1/bg-layer-2/bg-overlay`）。列为待验证发现 |
| P8 | 面板上半部分占比太大，对话记录才是高频区 | `client.js:431` `.stw-header-area{max-height:55%}`；`client.js:462/520` 主区 grid 为「窄左列表 + 右详情」；发送框在详情最底部（1996-2010） |

---

## 2. Goals

| 目标 | 可度量结果 |
| --- | --- |
| G1 分享失败可解释、可自愈 | 失败时给出具体阶段与具体原因（服务缺失 / 未启用 / 加载失败 / 配置缺失 / 中继不可达 / 无 owner 凭据），并能区分「profile 没装」与「装了但没跑起来」 |
| G2 详情可读、可展开 | 系统注入内容与用户/助手正文分离并默认折叠；长消息默认折叠可展开；用户消息永不丢字 |
| G3 发送后立刻看到响应 | 发送后 ≤2s 出现用户消息；助手输出可见增量；连接断开有明确状态与重连 |
| G4 移出常用不留空洞 | 移除后列表连续、选中态不指向已移除会话、折叠态清理；由测试覆盖 |
| G5 设为总管家即出现在面板 | `adopt` 后会话自动进入常用且置顶；`clear` 行为明确 |
| G6 总览是一个可访问的面板页面 | 总览不再是图片，而是独立面板页（可路由、可分享给连接者）；至少三块：任务提纲（全文 + 展开按钮）、执行进度、待拍板事项；PNG 仅保留为可选导出 |
| G7 面板以对话记录为主区 | 头部/元信息区不占超过 30% 高度；对话记录为最高频可视区；手机与 PC viewer 同等可用 |
| G8 原生提问可在总管家面板作答 | DSH 的 `ask_user_question` 出现时，总管家面板有对应卡片（选项 / 自定义输入），与原生提问框并存；任一边先答上即放行，另一边自动关闭/失效；代答写审计 |
| G9 总管家可代答子对话提问 | 对常用会话的子对话提问也能在总管家面板作答（受宿主 `DELEGATED_CALLER` 等限制约束，见 §3.9；限制下如实拒绝并给出原因，不静默失败） |

### 2.1 鱼片拍板结论（2026-12-16 下午，已定，不再作为 Open Question）

| 编号 | 问题 | 拍板结论 | 落点 |
| --- | --- | --- | --- |
| OQ-1 | 分享根因验证是否允许重启客户端 | **不代重启**。禁止要求 / 引导重启；根因只能靠静态代码与 live 只读线索推进，或等鱼片自行重启后再验。PRD 的根因表述保持「候选、未实证」 | §3.1、§10 |
| OQ-2 | 实时通道优先哪条 | **首选 steward 自己的 Remote stream**；不可用时降级轮询，但**轮询必须增量**（cursor/offset/seq，客户端 merge 而非整表 replace） | §3.3、FR-7 |
| OQ-3 | 常用满 `maxWatch` 时 adopt | **豁免上限**：adopt 一个不在 watch 的会话必须成功，且不挤掉已有条目 | §3.5、FR-10 |
| OQ-4 | 取消总管家（adopt clear） | **保留在常用、取消置顶**，不自动移出常用 | §3.5、FR-11 |
| 小决定-1 | 移除当前选中会话后 | **自动选中下一条**（列表为空则回空态） | §3.4、FR-9 |
| 小决定-2 | 总览提纲长度 | **提纲全文进总览**；太长时给「展开 / 收起」按钮，默认截断到阈值 | §3.6、US-006 |
| 小决定-3 | 总览形态 | **不做图片主形态**；改为「另一个面板页面」，且可被分享连接者访问。PNG 仅作为可选导出保留 | §3.6、§8、FR-12 |

---

## 3. 事实基线与根因核查

> 本节的「已核实」均来自读代码 / live 只读查询；「待定位」是还没拿到决定性证据的，不许写成结论。

### 3.1 P1 分享失败

**已核实**
- desktop profile 已安装 `@deepseek-ai/dsh-experimental-liveshare@0.2.2-rc.5`，并在 `profiles/desktop/package.json` 的 `dsh.profile.bundles` 里。
- live 运行时版本：`0.3.0-rc.2`（`Runtime.getVersion`）。
- live 配置目录：`include:liveshare-share-host` 状态 **`inactive`**（`cordis_inspect Config`）；`include:steward` 状态 `absent`（= 正常在跑，只是没声明 Config schema）。
- 插件操作日志 `%APPDATA%/@deepseek-ai/dsh-desktop/plugin-operations/operations.jsonl`：2026-12-15T09:22:45Z 对 `include:liveshare-share-host` 的 enable 结算为 `application: "failed"`, `errorCode: "operation-error"`。
- liveshare 的 `apply()`（`lib/index.js:7865-8270`）在已读片段里**未见**会导致整个 apply 提前返回的分支（8000–8200 段也曾补读；其中 `noteViewerTurn` 内部的 return 不是 apply 早退），末尾无条件 `new LiveshareShares(ctx, …)`；`LiveshareShares` 继承自 `Service` 并在 `super(ctx, "liveshareShares")`（4876 行）注册服务名。所以**只要 apply 跑完，`ctx.get('liveshareShares')` 就有值**——反过来说，读不到 `liveshareShares` 强烈的指向「apply 根本没跑完 / 没被执行」。这是静态只读证据，未在 live 上实证。
- liveshare 包的 peerDependencies 里 `@deepseek-ai/dsh-scope: 0.2.2-rc.5`；app-boot 的兼容性检查（`dsh-app-boot` `unmetRequirements` / `evaluatePluginCompatibility`）对 `@deepseek-ai/dsh-*` 的 peer 逐条比对运行时版本，不满足则抛错、该 bundle 被跳过。
- `steward` 侧四处文案都是「没装 liveshare 能力」，包括 `snapshot` 里 `shares` 静默吞错为空数组（`route.js:101-115`）。

**2026-12-16 下午补充（只读，未重启）**
- 运行中的 `liveshareShares` 服务经 live catalog 确认**存在且为 owner-only Remote 面**（`share-viewer` peer 会被 Gateway 拒绝）。这带来两条约束：① view 连接者不能管理分享（`list/create/stop` 拿不到）；② 「总览页可被连接者访问」不能依赖 viewer 调 `liveshareShares`，必须经 steward 自己的出口（见 §3.6、§8）。
- 因为禁止代重启（OQ-1），**决定性验证只剩**：等鱼片自己重启后，读 host 启动 stderr 是否出现 `skipping profile bundle "@deepseek-ai/dsh-experimental-liveshare"`；或对 `include:liveshare-share-host` 做一次 enable 并捕获异常文本。在此之前，根因维持候选列表，不升级为结论。

**候选根因（待定位，不下结论）**
- C1：liveshare 与当前 DSH 0.3.0-rc.2 的 peer 范围不匹配（`dsh-scope 0.2.2-rc.5`），bundle 在启动时被跳过或插件加载失败 → 服务从未提供。
- C2：条目存在但处于 inactive/disabled（12-15 的 enable 失败后残留），即「装了但没启用」，与版本不匹配可同时成立。
- C3：启动时序问题（服务在 steward 首次取用时尚未 provide）。当前 `inactive` 让 C3 可能性较低，但未排除。

**决定性验证（按 OQ-1 拍板：不代重启，只能在鱼片自行重启后验）**
1. 等鱼片自己重启客户端后，读 host 启动 stderr 是否出现 `skipping profile bundle "@deepseek-ai/dsh-experimental-liveshare"`（该行由 `reportSkippedBundles` 打出）。
2. 在鱼片允许的时机对 `include:liveshare-share-host` 做一次启用并捕获具体异常文本（`plugin-operations` 的 errorCode 不足以定位）。
3. 在 DSH 0.3.0-rc.2 上安装与运行时匹配的 liveshare 版本，或在 profile 里写版本豁免（有风险，需鱼片另行拍板）。
4. 上述验证之前，根因只维持在「服务未提供 + 版本不匹配 / 未启用 / 时序」候选，**不写成结论**。

**产品层必须修（与根因无关）**：错误文案不得把多种失败折叠成「没装」；`snapshot` 不得静默吞掉分享服务的读取错误。

### 3.2 P2 详情与系统注入

- `buildDetail` 把每个 event 的 text block 无差别拼成 `👤 / 🐳` 行；`<system-reminder>`、`<available_skills>` 等系统注入与用户正文同格式，`detail.text` 无法区分。
- 客户端 `parseTurns`（`client.js:740-778`）再按 `👤/🐳/🔧/✓✗` 前缀还原成块；没有折叠、没有「系统注入」类别，长消息直接把 `.stw-msg-body`（`white-space:pre-wrap`）撑满。
- `detail` op 返回 `{...detail, attention, outline}`，turns 默认 8、`includeTools` 由 body 决定（`route.js:221-230`）。

**设计方向**：`buildDetail` **新增** `transcript: [{ turn: number|null, blocks: [{ kind, text, collapsed?, lines? }] }]`（现有 `turns` 是「保留的轮次数字数组」，`client.js:1529` 用 `detail.turns.length` 计显示轮数，**不能改成对象**），每块带 `kind`（user / assistant / tool / result / note / system-injection）；保留 `text` 兼容旧客户端。前端按 `kind` 渲染：系统注入为可折叠条（默认收起，标题写「系统注入 · N 行」），用户/助手长消息默认折叠并给「展开全文」。

### 3.3 P3 实时

- `ask` 只做 `controller.prompt({...})` + 审计 + 返回 `{accepted:true}`，无推送。
- 客户端 5 秒整表轮询 `snapshot`，`detail` 在操作后手动 reload。
- 宿主已有流式能力（live catalog 已核实）：`sessionController` 服务有 `@Remote({mode:'stream'}) observeEvent(request, signal): AsyncIterable<SessionEventFrame>`、`observeProjections`、`observeState`、`follow`；`sessionQuery.observeSession(sessionId, options)`。
- `steward` 自己的 Remote 目前只注册一个单次 `call`（`lib/remote.js:73-84`、`remote-status.json` 的 catalog 只有 `@local/dsh-steward#steward/call`）。
- Typert 的 stream 是 Host Remote 通道（AsyncIterable），**不是浏览器 EventSource SSE**。手机 viewer 上能否用（share capabilities 是否放行 stream endpoint）尚未验证。

**方案（OQ-2 已拍板：steward 自己的 Remote stream 首选，轮询兜底但必须增量）**
1. steward Remote 增加 `follow`（`@Remote({mode:'stream'})`），内部转发宿主 stream 或按 ledger/session 事件节流推送；client 用订阅替代整表轮询。
2. 若 viewer 侧不放行 steward 的 stream：保留轮询，但**必须是增量**——响应带 `cursor` / `seq`（或 `since`），客户端按游标合并（append/merge），**不做整表 `replace`**；UI 明示「轮询更新」。
3. 无论哪条，发送后先乐观插入用户消息（灰态），收到服务端确认后转正；失败可重试。

**增量契约（测试锁定）**：`snapshot` 响应必须带 `cursor`（不透明游标字符串；状态变化时推进、无变化时保持不变；实现可用单调序号加缓存，或版本令牌）。带 `since:<cursor>` 调用时返回增量：`items`（新增或变更的 rows，按 `sessionId` 为 key）+ `removed`（被移除的 `sessionId` 数组，可为空）+ 新的 `cursor`。**未出现在 `items` 里的旧条目必须保留（不删除）**，删除只能通过 `removed` 显式表达；客户端按 key 覆盖/追加，不做整表 replace。不带 `since` 的全量 `snapshot` 仍返回 `rows`，只在首次加载 / 手动刷新时用。

### 3.4 P4 移出常用留空白

- 已核实：`watch.remove` 只删 watch 项；`snapshot` 按 watch 重建 rows；渲染用 `rows.map(renderRowCard)`，`renderRowCard` 返回 `null` 仅当 row 非对象。
- 未定位：可能是（a）`watch.remove` 后 `selected` 仍指向已移除会话，详情区占位/回退异常；（b）`collapsed` 里残留导致子会话树占位；（c）旧版 `index` key 复用导致 React 复用节点残留；（d）CSS（`.stw-list` 的 gap / 子节点 margin）造成视觉空洞。
- 验收必须可测：移除后 `rows` 数量减一、DOM 中无空卡片、选中态不指向已移除会话（**已拍板：自动选中下一条**，无下一条则回空态）、该会话的折叠态被清理。前端行为用浏览器测试；数据层用 `createOps` 测试。

### 3.5 P5 设为总管家联动

- 已核实：`adopt` 只写 `s.settings.stewardId`。`buildRows` 排序已按 `pinned ? -1 : 1` 再 `order` 再 `updatedAt`。
- 当前真实 ledger：`settings.stewardId = dsh-im-session-…（已脱敏）`，watch 两条，其中该会话 `pinned: true`（历史手工置顶），另一条 `pinned: false`。
- 需要新增行为：`adopt`（非 clear）时若不在 watch 则加入（`addedBy: 'adopt'`），并置 `pinned: true`；已在 watch 则置顶。**OQ-3 已拍板**：常用满 `maxWatch` 时 adopt 豁免上限，必须成功且不挤掉已有条目。**OQ-4 已拍板**：`clear`（取消总管家）时保留在 watch、取消置顶（`pinned: false`），不自动移出常用。

### 3.6 P6 总览面板页（原「总览图」，按拍板改造）

- 现有 `renderOverview(rows, {format, ctx})` 只拿 rows（一行一常用会话），`outlineFirstLine` 只取提纲首行，`pendingSummary` 最多 2 条。
- 可扩展数据：`ledger.outline[sessionId].outline`（全文）、`row.status/running/queueCount/pressure`、`row.pendingQuestions/pendingCards/pendingSummary`、`row.updatedAt`。
- 新总览至少三块：**任务提纲**（每会话提纲全文 + 过长时「展开 / 收起」按钮）、**执行进度**（运行中/排队数/待输入/上下文压力/最近活动）、**待拍板事项**（问题与行动卡，可点回面板）。
- **OQ 小决定-3 已拍板：总览不再是图片主形态，而是「另一个面板页面」**——独立路由/可分享页面（渲染为可交互 HTML，非 PNG），且**分享连接者也能访问**。因此需要：
  - 一个 steward 内的独立页面入口（URL 或 panel 路由），owner 与 viewer 都能打开；
  - 服务端出口不能依赖 `liveshareShares`（owner-only，viewer 会被 Gateway 拒）；应由 steward 自己的 HTTP/Remote 面提供只读总览数据（viewer 权限由 share 的 `sessionMode` 控制；view 只读、write 可操作）；
  - PNG 渲染降级为**可选导出**（保留现有 `renderOverview` 的 PNG/HTML 能力，但主入口不再走它）。

### 3.7 P7 弹窗透明

- `.stw-dialog` 背景 `var(--dsw-alias-bg-elevated)` 不在 live token 目录；`--dsw-alias-border-l3` 同样不在目录里（`client.js:440/452` 等多处使用），会回退成透明/无边框。
- 与 P4「空白」的关系**未证实**，不要写成因果。
- 修法：统一改用 live 存在的 token（`bg-layer-1/2`、`bg-overlay`、`border-l1/l2`），并在预览里给出 fallback。

### 3.8 P8 布局

- 现状：头部 `max-height:55%`（含标题、总管家、总览/分享按钮、分享结果、建议区、手动添加）；`>=900px` 时主区两列（列表 300–390px + 详情）；`<900px` 时打开详情隐藏列表。
- 高频区是对话记录 + 发送框，却被压在头部之后、详情底部。

### 3.9 新增需求：DSH 原生提问与总管家卡片并存

> 本节的宿主契约来自 asar 只读源码（`@deepseek-ai/dsh-user-questions/lib/index.js` 745 行、`@deepseek-ai/dsh-tool-ask-user/lib/index.js` 326 行、`@deepseek-ai/dsh-client-ui-user-questions/lib/client.js`）与 live `cordis_inspect`（service/event 目录）；未做真机交互验证。

**宿主机制（已核实）**
- 服务 `ctx.userQuestions`（TypertRemoteService）提供 `ask` / `askTimed` / `answer` / `attachWait`。
- `answer(agent, callId, answer)`：`answer` 形如 `{answers: [{id, selected: string[], custom?: string}]}`（strict zod；**不是单条**）。只对投影里 `state === 'continued'` 的提问生效；该 Session 没这条提问 → 返回 `false`（陈旧）；已有排队回复（`queuedReplies` 或 `agent.inbox.nextTurn/nextStep`）→ 抛 `REPLY_QUEUED`；答案条数/ id 与问题对不上 → 抛 `BAD_ANSWER`。成功时把答案作为 user message steer 给 agent，并成为投影里关闭该提问的记录。
- 单次接受性由**宿主服务端串行校验**保证：先到的 answer 成功并写入 `queuedReplies`，后到的得到 `false`（提问已 settle）或 `REPLY_QUEUED`（回复尚未被 agent 接收）。因此**双端（原生 + 总管家）同时作答不会双放行**；但**后到端的 UI 不会自动消失**，需要客户端在收到 `stale`/`queued` 或轮询发现提问不在 `continued` 后自己关闭卡片并给提示。
- `assertLiveRoot(agent)`（540–544）：要求 `ctx.agents.get(agent.id) === agent`，否则 `CALLER_NOT_LIVE`；**且 `agent.session.header.origin === 'subagent'` 时抛 `DELEGATED_CALLER`**——「子代理运行中不能向人提问，请把未决问题写进子代理的最终结果」。这就是「总管家代答子对话提问」的硬边界：
  - 若子对话是 **subagent origin**（`subagents.listDescendants` 看到的 `activity` 那类），`answer` 会被 `DELEGATED_CALLER` 拒绝，总管家**无法**代答；
  - 若子对话是普通 Session（普通 fork / 带父元数据的会话，`ask()` JSDoc 682–685 说明这类仍可提问），则按 sessionId resolve 到活根 agent 后可以作答。
  - **结论**：PRD 要求「能代答子对话提问」这一能力必须按真实子会话形态区分；遇到 `DELEGATED_CALLER` 要明确提示「该子代理由另一个活代理托管，人不能代答」并给替代路径（把问题写进子代理最终结果 / 由托管它的父会话回答），不得静默失败。**待实证**：本机常用会话的子对话究竟是 subagent origin 还是普通 Session。
- `attachWait(agent, callId, signal)`（`@Remote({mode:'stream'})`）：一个作答 UI 可以挂住前台等待，返回 `remainingMs` 帧；超出超时或问题 settle 后结束。**steward 卡片若想和原生卡片一样「撑住等待窗」，需要走这条 stream**；不挂也能答（continued 状态本身可答），只是不会延长前台等待。
- 投影 `userQuestions`（stateVersion 2）：`{active: [{callId, questions, state: 'open' | 'continued'}], settled: [{callId, answers}]}`。`apply` 规则：
  - 只有「timed `ask_user_question` schema」调用的提问才会进投影（`request/header` 带 timeout 参数才算 timed）；
  - `tool/call` 入 active 初始 `state: 'open'`；`tool/result` 返回 `pending: true`（或 `TOOL_OUTCOME_UNKNOWN`）→ 变 `continued`，才有资格被 `answer`；返回答案 → settle；跳过/错误 → 移出 active；
  - `user/message` source.kind `user-question-reply` → settle。
- 安全边界（JSDoc 553–567，必须写进实现约束）：`answer` 只对 `continued` 生效；**LiveShare reader 通过 Session read role 也能到达 `answer()`**，当前之所以安全，是因为审批类（plan-review、CUA approval）走不带 `wait`/`timeout` 的 `ask`，永不会变成 `continued`、也不进投影。**若将来审批有 timed 形式，viewer 就能代答——届时必须加 owner-only 门禁**。本 PRD 要求：steward 卡片只展示投影里 `userQuestions` 的提问（即天然排除 plan-review/approval），不得自行把审批类塞进可答列表。
- 错误码：`NO_PROVIDER` / `PROVIDER_ERROR` / `ASK_ABORTED` / `BAD_ANSWER` / `REPLY_QUEUED` / `ASK_TIMED_OUT` / `ASK_CANCELLED` / `CALLER_NOT_LIVE` / `DELEGATED_CALLER` / `BAD_TIMEOUT` / `DUPLICATE_WAIT` / `EMPTY_QUESTIONS` / `BAD_INTENT`。
- 模型工具 `dsh-tool-ask-user`：timed 版带 `timeout` 参数（`-1` 或 1..2147483 秒，`registerTimedAskUser(ctx, 120)` 默认 120 秒），超时返回 `{pending: true, callId}` + `pendingNotice`（pending ≠ skipped，用户可稍后回）；blocking legacy 版无 timeout，**不进投影、无法经 `answer()` 作答**（只能走原生 waterfall UI）。
- 客户端 `dsh-client-ui-user-questions`：`QuestionFlow` 用 `useQuestionCard(pending.key)`；卡片 `state === 'continued'` 才可提交；`card.channel` 为 `'waterfall'` / `'rpc'` / `'none'`，`canSubmit = card.channel !== 'none'`；`card.closed` 且答案未被移走时 `actions.clear(pending.key)`（自动关闭）。

**steward 现有实现与差距（已核实）**
| 能力 | 现状 | 差距 |
| --- | --- | --- |
| 读待答提问 | `readDecisionProjections`（`observe.js:126-185`）读 `values.userQuestions.active` 全部条目，**未区分 `state`（open vs continued）** | 必须带 `state`，只把 `continued` 渲染为可提交；`open` 显示为「模型中，等待挂起」或直接不显示 |
| 呈现卡片 | `client.js:1602-1655` `renderQuestion`：header / text / 每题 `question` + `detail` + 选项按钮（单选 radio、多选 checkbox，`aria-checked`）、自定义输入、提交按钮；locale 有 `answerTitle/answerSubmit/answerStale/answerQueued/customPlaceholder` | 缺：卡片「已在原生界面回答」的关闭态提示；缺「另一侧先答上」的明确说明；缺子会话代答的界面入口/标记；缺只读 viewer 不可答时的禁用说明 |
| 提交 | `client.js:1280-1291` 组装 `[{id, selected, custom?}]` 调 `call('answer', {sessionId, callId, answers})`；`stale` 时丢草稿 + refresh + reloadDetail | 与 `answer(agent, callId, {answers})` 契约一致（`act.js:27` 已传 `{answers: list}`），但 `act.js` 头部注释仍写「单条 `{id, selected, custom}`」，需同步 |
| 路由 | `route.js:279-300` `answer` op：解析 `body.answers`，`resolveAgent(sessionId)`，`answerQuestion`，审计 `action:'answer'`；错误分类只在 `act.js` 里 | 缺明确错误码透出（`DELEGATED_CALLER` / `CALLER_NOT_LIVE` 现在落到 `failed` 泛文案）；缺子会话校验；缺 `open` 拒答 |
| 双端并存 | 原生 QuestionFlow 与 steward 卡片各自独立订阅投影 | 缺「另一侧已答」的客户端关闭逻辑（按 stale/queued 或投影刷新收敛）与提示；缺避免双提交的本地锁 |
| viewer 权限 | 现有 `answer` op 经过 Connection 鉴权（owner 已认证）；viewer 走的是 share 会话面 | 需明确：只读 share 禁止从 steward 面板代答；可写 share 是否允许代答需产品拍板（默认：只允许 owner 或可写 share，且写审计） |
| 子对话 | `withChildren` 会挂子会话行；`answer` op 未区分子会话形态 | 需按 `agent.session.header.origin` 判断；subagent origin 明确拒绝并提示替代路径；普通子 Session 允许 |

**产品要求**：见 §4 US-011 / US-012 与 §5 FR-21..FR-28。

---

## 4. User Stories

> 每条验收项可测。标 **Verify in browser** 的必须在真实浏览器里验收（本轮预览页只能验证结构与交互逻辑，不替代真实 DSH 验收）。

### US-001 分享失败时我知道到底卡在哪
作为总管家使用者，我想在点「生成分享链接」失败时看到具体原因，而不是一句「没装 liveshare 能力」。

验收项：
- [ ] 当 `ctx.get('liveshareShares')` 为 `undefined` 时，返回 `code: 'steward/liveshare-unavailable'` 且 `details.stage` 为 `no-service`，文案包含「未安装或未启用」两种可能并指引查看插件页。
- [ ] 当服务存在但 `list()`/`create()` 抛错时，返回 `code: 'steward/liveshare-failed'`，`message` 含底层错误文本（截断 ≤200 字），`details.stage` 区分 `list` / `test-relay` / `create` / `add-sessions` / `capabilities` / `stop`。
- [ ] 面板显示失败原因 + 「重试」+ 复制诊断信息（含阶段、错误码、时间）。
- [ ] `snapshot` 读取分享列表失败时，`sharesError` 字段非空，面板显示一条 warn，而不是空列表装没事。
- [ ] 任何成功/失败路径都在 audit 里留一条记录（含阶段）。
- [ ] **Verify in browser**：真实 DSH 里点一次分享，失败提示可读且不折叠根因；成功时二维码与链接可见。

### US-002 详情里我能展开用户消息，系统注入不再冒充正文
作为读者，我想长消息默认收起、点开能看全文，且 `<system-reminder>` 这类系统注入单独成条。

验收项：
- [ ] `detail` 新增 `transcript` 数组，每项含 `turn` 与 `blocks[]`，每块含 `kind` ∈ `{user, assistant, tool, result, note, system-injection}` 与 `text`；`kind: 'system-injection'` 的块 `text` 不混入同轮 `user` 块。
- [ ] 现有 `detail.turns`（轮次数字数组）、`totalTurns`、`text` 保持原形，旧客户端计数不受影响。
- [ ] 系统注入块默认 `collapsed: true`，前端渲染为「系统注入 · N 行」折叠条，点击展开/收起（aria-expanded 正确切换）。
- [ ] 用户/助手消息超过阈值（如 600 字符或 8 行）默认折叠，带「展开全文 / 收起」；展开后原文完整、无截断（截断只发生在预算层，且要提示）。
- [ ] 旧客户端（只读 `detail.text`）仍能拿到不含系统注入污染的可读文本。
- [ ] **Verify in browser**：真实会话里点开一条长用户消息能看到全文；系统注入条默认收起且不与用户消息混淆。

### US-003 我在面板里给总管家发消息，立刻看到回应
作为用户，我想在面板里直接给总管家发消息，发出去就看到消息与回复。

验收项：
- [ ] 发送后 ≤2s，当前会话详情出现我发的消息（乐观插入，带 pending 态）。
- [ ] 助手开始输出后，详情区可见增量文本；若流式通道不可用，降级为 ≤2s 轮询增量并在 UI 标注「轮询更新」。
- [ ] 发送失败（未授权/会话不存在/超时）时消息标红、可重试、输入框内容不丢。
- [ ] 连接断开时显示「实时连接断开，正在重连」，重连成功后补齐错过的消息（不重复、不丢）。
- [ ] 发送模式 queue / steer 保持现有语义，切换控件保留。
- [ ] **Verify in browser**：在面板里发一条消息，能看到用户消息与助手回复依次出现；切到后台再回来，消息不丢。

### US-004 移出常用后列表没有空洞
作为用户，我移除一个常用会话后，希望下面的卡片立刻补上来。

验收项：
- [ ] `watch.remove` 后 `snapshot.rows` 不含该会话；剩余 rows 的 `order` 连续或按既有排序稳定。
- [ ] 前端渲染后，列表容器内不存在空卡片/空占位节点；被移除会话的选中态清空（`selected` 不再指向它）。
- [ ] 被移除会话的折叠态从 `collapsed` 状态里清理。
- [ ] **已拍板（小决定-1）**：移除当前选中会话后，详情区自动选中下一条（按列表顺序）；没有下一条则回空态提示。
- [ ] **Verify in browser**：移除后列表无空洞，点别的卡片正常。

### US-005 设为总管家就出现在常用里并置顶
作为用户，我把某个会话设为总管家后，它应当自动进入常用并排在最前。

验收项：
- [ ] `adopt`（非 clear）成功后：该会话在 `watch` 中（若原不存在则新建，`addedBy: 'adopt'`），`pinned: true`；`snapshot.rows` 第一行就是它（无更高优先级 pinned 时）。
- [ ] 已在 watch 但 `pinned: false` 的会话被 adopt 后 `pinned: true`。
- [ ] **已拍板（OQ-3）**：达到 `maxWatch` 上限时，adopt 一个不在 watch 的会话仍要成功（豁免上限，总管家必须可见），且不挤掉其他条目。
- [ ] **已拍板（OQ-4）**：`clear` 后 `stewardId` 为 null；该会话**保留在 watch 中**、`pinned: false`（取消置顶），不自动移出常用。
- [ ] **Verify in browser**：在真实面板里对一条未加入常用的会话点「设为总管家」，它立刻出现在常用并置顶。

### US-006 总览是一个面板页面：提纲全文、进度、待拍板（非图片）
作为用户，我要的总览是一个能打开的页面（不是一张图），能看出每个会话在做什么、做到哪、要等我拍什么板；分享连接者也能访问。

验收项：
- [ ] **已拍板（小决定-3）**：总览主形态是**独立面板页面**（HTML，可交互），不是图片；`renderOverview` 的 PNG 仅作为可选导出保留。
- [ ] **已拍板（小决定-3）**：该页面可被分享连接者（viewer）访问；viewer 只读，owner / 可写 share 才可操作。
- [ ] 页面包含三个区块：任务提纲、执行进度、待拍板事项。
- [ ] **已拍板（小决定-2）**：提纲区每会话显示提纲**全文**（过长时默认截断到阈值并给「展开 / 收起」按钮，展开后可读全文）；无提纲时显示「未写提纲」。
- [ ] 进度区：运行中/空闲、排队数、待输入、上下文压力、最近活动时间。
- [ ] 待拍板区：问题与行动卡标题、会话名、等待时长；无待拍板时显示「暂无」。
- [ ] 可选导出 PNG 失败时仍降级 HTML 且 `message` 说明失败原因（保持现有行为，不再是主路径）。
- [ ] **Verify in browser**：点「总览」能打开独立页面，三块内容都在；用分享链接在同一/第二浏览器上下文以 viewer 身份也能打开该页面。

### US-007 弹窗不再透明重叠
作为用户，弹窗要能看清，不出现底下一层内容透出来。

验收项：
- [ ] `.stw-dialog` 背景使用 live 主题存在的 token（如 `--dsw-alias-bg-layer-1`）并带 `--dsw-alias-border-l2` 边框；遮罩用 `bg-overlay` 或 rgba 半透明遮罩。
- [ ] 不引用 live 目录里不存在的 token（`bg-elevated`、`border-l3` 等）；预览页给出 fallback 值。
- [ ] 弹窗内滚动区域 `max-height` 不超过视口 80%，内容不被裁切。
- [ ] **Verify in browser**：打开确认弹窗与分享选项弹窗，背景不透明、无重叠穿透。

### US-008 面板以对话记录为主区（布局重做）
作为高频用户，我想打开面板就看到对话记录，而不是先看一大块控制区。

验收项：
- [ ] 桌面（≥900px）：头部/元信息区高度不超过视口 30%（或收进可折叠的摘要条），对话记录区获得剩余高度并独立滚动。
- [ ] 发送框固定贴在对话记录下方（或详情区底部），不需要滚到最底才看到。
- [ ] 三个布局方向在预览里可切换：A 顶部摘要条 + 窄列表 + 对话主区；B 双栏 + 固定对话流；C 三栏/抽屉式子会话树。
- [ ] 窄屏（<900px）：单列，打开详情时列表隐藏；返回按钮可用；触控目标 ≥44px。
- [ ] 空态/加载/失败/加载更多 四态都有明确呈现。
- [ ] **Verify in browser**：真实面板里对话记录占主区，发送框可见。

### US-009 手机端（Liveshare viewer）同等可用
作为手机用户，我扫码后能在应用里看总览、看详情、给总管家发消息并看到回复。

验收项：
- [ ] 手机端可用：总览、会话列表、详情（含折叠/展开）、发送（queue/steer）、待拍板回答/行动卡。
- [ ] 只读 share（`sessionMode: 'view'`）下发送控件禁用并显示原因；可写 share 下可用。
- [ ] 流式不可用时明确显示「轮询更新」，不假装实时。
- [ ] 触控目标 ≥44px；安全区（刘海/底部条）留白。
- [ ] **Verify in browser**（手机或窄视口）：扫码链接打开后上述流程走通。

### US-010 其他 PC 连接时的权限与状态可见
作为在另一台 PC 上打开分享链接的人，我要知道我能做什么、不能做什么。

验收项：
- [ ] 顶部显示当前权限：只读 / 可写、分享过期时间、连接状态。
- [ ] 部分失败（如某个 capability 未授予）时显示 warnings 列表，不阻塞其余功能。
- [ ] 发送/拍板失败时给出具体原因（权限不足 / 分享已过期 / 会话不可用）。
- [ ] 桌面宽度下布局与 US-008 一致（三方向可切）。
- [ ] **Verify in browser**：另一台 PC 或第二浏览器上下文打开分享链接，权限提示与失败提示正确。

### US-011 原生提问出现时，总管家面板也有卡片，两边谁先答都放行
作为鱼片，我在别处干活时，DSH 弹出的 `ask_user_question` 我要能在总管家面板里看到并作答，不用切回原生窗口；如果我在原生窗口先答了，总管家这张卡片要自己收掉，别让我答第二次。

验收项：
- [ ] 宿主投影 `userQuestions.active` 里 `state: 'continued'` 的提问，在总管家面板显示为可作答卡片；`state: 'open'` 的提问不显示（或显示为不可答的「等待挂起」态，不能提交）。
- [ ] 卡片展示 header、每题 question、detail（若有）、选项（单选/多选）与自定义输入；提交体形如 `{answers: [{id, selected: string[], custom?}]}`，与宿主 `answer(agent, callId, {answers})` 契约一致。
- [ ] **两边并存**：原生提问框保留不隐藏；总管家卡片提交后写 `answered`，原生一侧随投影 settle 自动关闭；若原生先答，总管家在下次刷新/推送发现该提问不在 `continued` 时**自动关闭卡片并提示「已在原生界面回答」**，不得让用户再点一次提交。
- [ ] **单次放行**：两端并发提交时，宿主串行校验保证只放行一次；后到者返回 `false`（stale）或抛 `REPLY_QUEUED`，steward 显示对应提示（"这个提问已经被回答或这一轮结束了" / "回复已排队"），不写第二份答案。
- [ ] 提交中按钮禁用，防连点；失败（`BAD_ANSWER` / 网络）保留草稿并显示可读原因。
- [ ] 只读（view 模式）分享连接者看到卡片但**不可提交**，并显示原因；可写 share 是否能代答按产品拍板（默认仅 owner 或可写 share，且写审计）。实现细节见 §3.9 安全边界：审批类提问（plan-review / approval）不进入该卡片列表。
- [ ] 每次提交（含失败）写 audit：`action: 'answer'`, `target: sessionId`, `after: {callId, status, count}`。
- [ ] **Verify in browser**：在真实 DSH 里让某个会话触发 timed `ask_user_question`，分别在总管家面板和原生窗口各答一次，确认只放行一次、另一端自动关闭。

### US-012 总管家替鱼片回答子对话里的提问
作为鱼片，子对话（常用会话的下级会话）停下来问人时，我也想在总管家面板里直接替它作答，或至少知道为什么不能代答。

验收项：
- [ ] 子会话行若带可答提问，在总管家面板显示对应卡片（标记「子对话」），提交走同一 `answer` 路径。
- [ ] 若子会话是 `subagent` origin（宿主 `assertLiveRoot` 会抛 `DELEGATED_CALLER`），面板**不得静默失败**：显示明确提示「这个子对话由另一个活代理托管，人不能代答」，并给出替代路径（把问题写进子代理最终结果 / 由托管它的父会话回答）。
- [ ] 若子会话是普通 Session（非 subagent origin），代答成功，写审计（`target` 为子会话 sessionId）并刷新该子会话与父行的待答状态。
- [ ] 代答不改变原有父子关系与常用名单；不把子会话自动加入 watch。
- [ ] **Verify in browser**：在一个含子会话提问的真实会话上验证两种形态（若本机只有一种形态，记录实测到的是哪一种，并在 PRD 的「待实证」里回填）。

---

## 5. Functional Requirements

| 编号 | 需求 | 优先级 | 关联 |
| --- | --- | --- | --- |
| FR-1 | `share.create` / `share.stop` / `steward_share` 返回可诊断错误：`code` + `details.stage` + 底层 `message`；不得再输出「没装 liveshare 能力」这种折叠文案 | P0 | US-001 |
| FR-2 | 新增分享能力探测：区分 `no-service`（未安装或未启用）与 `service-error`（服务在但抛错）；面板展示探测结果 | P0 | US-001 |
| FR-3 | `snapshot` 的分享读取失败写入 `sharesError`，不再静默为空数组 | P1 | US-001 |
| FR-4 | `buildDetail` 新增 `transcript`（含 `system-injection` 类别），保留 `text` 与 `turns` 原形 | P0 | US-002 |
| FR-5 | 系统注入块默认可折叠；长消息默认可折叠可展开；折叠阈值可配置（默认 600 字符/8 行） | P0 | US-002 |
| FR-6 | 发送后乐观插入用户消息；服务端确认后转正；失败可重试且不丢输入 | P0 | US-003 |
| FR-7 | 提供实时更新通道：**首选 steward 自己的 Remote stream**（`@Remote({mode:'stream'})`）；不可用时降级为轮询但**必须增量**（`snapshot` 带 `cursor`；`since` 返回 `items` + `removed`；客户端按 key merge，不整表 replace，未出现的老条目保留），并标注「轮询更新」 | P0 | US-003, US-009 |
| FR-8 | 连接状态可见（已连接/重连中/断开），重连后补齐消息不重复 | P1 | US-003, US-010 |
| FR-9 | `watch.remove` 后数据层无残留（rows/选中/折叠态），前端无空节点 | P0 | US-004 |
| FR-10 | `adopt`（非 clear）自动加入 watch 并置顶；`addedBy: 'adopt'`；**已拍板：已达 `maxWatch` 时豁免上限** | P0 | US-005 |
| FR-11 | `adopt` clear 时**已拍板：保留 watch、取消置顶（`pinned:false`）**，不自动移出常用 | P1 | US-005 |
| FR-12 | 总览改为**独立面板页面**（非图片、可路由、分享连接者可访问），输出三区块：提纲（全文 + 展开/收起） / 进度 / 待拍板；数据源从 ledger + rows 汇总；PNG 仅作可选导出 | P1 | US-006 |
| FR-13 | 样式只用 live 主题 token；不存在的 token 移除并给 fallback | P0 | US-007 |
| FR-14 | 桌面头部/元信息区 ≤30% 高度（或折叠进摘要条）；对话区独立滚动；发送框固定可见 | P0 | US-008 |
| FR-15 | 三个桌面布局方向可切换且状态持久化（预览里用切换条演示） | P1 | US-008 |
| FR-16 | 手机端单列 + 44px 触控 + 安全区；只读/可写权限按 share 配置生效 | P0 | US-009 |
| FR-17 | PC viewer 显示权限、过期时间、连接状态、warnings | P1 | US-010 |
| FR-18 | 现有 op 契约（snapshot/detail/ask/answer/decide/adopt/watch.*/model.*/share.*/image.render）保持向后兼容；新增字段只增不改 | P0 | 全部 |
| FR-19 | 所有失败路径写 audit；错误不吞（除明确标注可忽略的清理路径） | P1 | US-001, US-003 |
| FR-20 | 真实浏览器验收清单（手动）随 0.3 发布：US-001/002/003/004/005/006/007/008/009/010/011/012 | P0 | 全部 |
| FR-21 | 提问卡片只显示投影 `userQuestions.active` 里 `state:'continued'` 的提问；`open` 不可提交；卡片字段：header、每题 question/detail/options/multiSelect、callId、state、会话标记；服务端 `answer` 在提交前校验该 callId 仍是可答态，`open` 直接返回 `status:'not-ready'` 且不调用宿主 `answer` | P0 | US-011 |
| FR-22 | 提交体 `{answers:[{id, selected[], custom?}]}` 直传宿主 `answer(agent, callId, {answers})`；每 question id 恰好一项，空 selected 且无 custom 视为跳过 | P0 | US-011 |
| FR-23 | 原生与 steward 卡片并存；steward 提交后原生自动关闭；原生先答时 steward 卡片在刷新/推送后自动关闭并提示「已在原生界面回答」；两端并发只放行一次（后到者显示 stale / queued 提示） | P0 | US-011 |
| FR-24 | 提交中禁用按钮防连点；失败（BAD_ANSWER / 网络 / stale / queued）保留草稿并显示可读原因；每次提交（含失败）写 audit | P0 | US-011 |
| FR-25 | 只读分享连接者（view）能看到卡片但不可提交并显示原因；审批类（plan-review / approval）提问不得进入总管家可答列表 | P0 | US-011 |
| FR-26 | 子对话提问：普通 Session 子对话可代答并写审计；`subagent` origin 子对话遇到 `DELEGATED_CALLER` 时明确提示不可代答并给替代路径 | P1 | US-012 |
| FR-27 | 错误分类：`CALLER_NOT_LIVE` / `DELEGATED_CALLER` / `REPLY_QUEUED` / `BAD_ANSWER` / `ASK_TIMED_OUT` 映射为可读中文状态，不折叠成泛 `failed`；结果保留宿主原始 `code`；状态名约定：`refused` / `not-ready`（提问仍是 `open`）/ `stale` / `queued` / `bad-answer` / `delegated` / `caller-not-live` / `failed` | P1 | US-011, US-012 |
| FR-28 | 移除当前选中会话后自动选中下一条（无下一条回空态），并清理该会话折叠态（小决定-1） | P1 | US-004 |

---

## 6. Non-Goals

- 本轮不改实现代码、不改版本号、不改 CHANGELOG、不动运行中的客户端。
- 不重新设计总管家的系统提示词与工具集（`index.js` 的 prompt 段）。
- 不做多用户协作/权限体系；Liveshare 的权限模型沿用宿主。
- 不实现跨设备同步的已读状态、消息编辑、撤回。
- 不替换或 fork Liveshare 插件；不为了分享去改 profile 依赖（除非用户在 Open Questions 里拍板）。
- 不做移动端原生 App；手机端是 Liveshare viewer 的响应式页面。

---

## 7. Design Considerations

### 7.1 设计系统（从 live token 目录取）
- 背景层：`--dsw-alias-bg-base`、`--dsw-alias-bg-layer-1`、`--dsw-alias-bg-layer-2`、`--dsw-alias-bg-overlay`
- 边框：`--dsw-alias-border-l1`、`--dsw-alias-border-l2`（**`border-l3` 不在目录，需要 fallback**）
- 文字：`--dsw-alias-label-primary`、`--dsw-alias-label-secondary`、`--dsw-alias-label-tertiary`
- 品牌/状态：`--dsw-alias-brand-primary`、`--dsw-alias-state-warn-primary`、`--dsw-alias-state-error-primary`
- 交互：`--dsw-alias-interactive-bg-hover`
- 字体：系统字体栈（不引入 Inter/外部字体、不堆 emoji 当图标）
- 圆角/间距：沿用现有 10px 圆角、8px 间距节奏

### 7.2 布局方向（桌面，≥900px）
| 方向 | 结构 | 适用 |
| --- | --- | --- |
| A 摘要条 + 窄列表 + 对话主区 | 顶部一条 ≤64px 摘要（总管家、状态、待拍板计数、总览/分享按钮）；左侧 240–300px 列表；右侧对话主区，发送框贴底 | 日常高频，推荐默认 |
| B 双栏 + 固定对话流 | 左侧列表（可折叠成图标条）；右侧对话流固定高度，内部滚动；头部信息收进对话流顶部一行 | 屏幕较矮 / 专注单会话 |
| C 三栏 + 抽屉式子会话树 | 左列表 / 中对话 / 右抽屉（提纲、待拍板、子会话树）；窄屏抽屉变底部弹层 | 多会话并行、需要总览 |

- 上半区控制项（总览、分享、手动添加、建议）收进「更多」或抽屉，不再常驻占用 55%。
- 对话记录：用户消息右对齐或左对齐均可，但必须带角色标识与时间；系统注入单独样式（灰底、虚线边、默认折叠）；长消息折叠。
- 发送框：textarea + queue/steer 切换 + 发送按钮；发送中禁用；失败保留内容。
- 实时状态：顶部细条显示连接状态（已连接/重连中/断开/轮询模式）。

### 7.3 预览交付（本轮，实际文件；v2 更新）

`design/` 下：
- `index.html` 汇总入口（链接到下面各页 + 演示要点对照需求）
- `desktop.html`（一个页面内用顶部切换条切 A/B/C 三个布局方向）
- `mobile.html`（窄屏单列，只读分享样例）
- `pc-viewer.html`（其他 PC：可写分享样例，含权限条、warnings、待拍板）
- `overview.html`（**新增**：总览独立面板页原型——非图片，三区块，提纲全文 + 展开/收起，owner 与 viewer 两种视角标注）
- `preview.css`（共用样式，token 兜底值集中在此）

每页内置演示数据（会话名、提纲、待拍板、长消息、系统注入块、提问卡片样例），可交互：折叠/展开、切布局、发消息（本地模拟流式）、移出常用演示（无空洞、自动选中下一条）、设为总管家、弹窗不透明、**提问卡片作答（选项 + 自定义，提交后显示「已提交」，另一侧先答时显示关闭态）**、子对话代答与只读 viewer 不可答提示。**静态预览不连接服务，所有写入都是本地模拟。**

---

## 8. Technical Considerations

- **Remote stream 协议**：Typert `@Remote({mode:'stream'})` 返回 AsyncIterable；`steward` 目前只注册 `call`（`lib/remote.js`）。新增 `follow` 需要同时更新 descriptor、remote-methods 标记与 `remote-status.json` 的 catalog 输出。**OQ-2 已拍板**：这是首选方案。
- **Viewer 端 stream 可用性**：share 的 `capabilities` 与 `viewerPlugins` 是否放行 stream endpoint 未验证 → viewer 上若不放行，按拍板走「增量轮询」兜底（cursor/seq + merge），并标注「轮询更新」。
- **增量轮询契约**：轮询响应必须带游标（`cursor`/`seq`）与变更条目；客户端按 key merge，不整表 replace；全量 snapshot 只在首次/手动刷新时用。客户端混合流与轮询时以游标去重。
- **总览页路由**：`main` slot 是 keyed 槽位（`key` 由 owner 派发，已有 `conversation`），`sidebar.panellist` 是全局面板图标列表（steward 已注册 `id:'steward'`）。总览可作为 steward 主面板内的一个视图/路由，或另一个 keyed 面板页；无论哪种，**数据出口必须经 steward 自己的 HTTP/Remote 面**（`liveshareShares` 是 owner-only，viewer 拿不到），viewer 访问按 share `sessionMode` 只读/可写控制。具体是「同一 panel 内切换视图」还是「第二个 keyed 面板 + 独立 URL」，本轮只写需求与预览，不作为实现承诺。
- **提问卡片与宿主契约**（详见 §3.9）：`userQuestions.answer(agent, callId, {answers})` 只答 `continued`；单次接受性由宿主串行校验（后到得 `false` 或 `REPLY_QUEUED`），steward 侧只需正确展示 stale/queued 并自动收卡；`assertLiveRoot` 的 `DELEGATED_CALLER` 是子对话代答的硬边界；审批类不进投影，不得自行塞入可答列表；`attachWait` stream 可选（用于撑住前台等待窗），不强制。
- **兼容性**：`detail.text` 必须保留（旧客户端、`parseTurns` 降级路径）；新增 blocks 不得破坏现有 `parseTurns` 的输入假设。
- **性能**：轮询降级时必须做增量（since/游标），避免每 1–2s 拉全量 8 轮详情。
- **测试 seam**（详见 TDD 文档）：`createStewardShare`、`createOps({getCtx,ledger,confirms,getStewardId}).handle(op, body)`、`buildDetail(ctx, sessionId, opts)`、`renderOverview(rows, opts)`。client 渲染用 React stub 或浏览器测试。
- **安全**：错误文本里不得回显凭据/令牌；分享链接只在 owner 面板显示；viewer 只读时不得暴露写接口。

---

## 9. Success Metrics

| 指标 | 目标 |
| --- | --- |
| 分享失败可解释率 | 100% 的失败路径返回 `stage` + 底层 `message` |
| 详情系统注入误判 | 0 个 `<system-reminder>` 出现在 `user` 块 |
| 发送到可见延迟 | ≤2s（流式）或 ≤2s 轮询并标注 |
| 移除常用后空洞 | 0（浏览器验收 + 数据层测试） |
| adopt 后可见性 | 100% 的 adopt 成功案例在 snapshot 第一行 |
| 总览区块数 | ≥3（提纲/进度/待拍板），且总览为可访问页面而非图片 |
| 头部高度占比 | ≤30%（≥900px 视口） |
| 原生/steward 双端作答 | 并发提交下只放行一次；另一端在 2s 内自动关闭并给提示 |
| 提问卡片可答态准确率 | 只显示 `continued`；`open` 不可提交（测试覆盖） |
| 子对话代答失败可解释率 | 100%（`DELEGATED_CALLER` / `CALLER_NOT_LIVE` 有明确中文提示与替代路径） |

---

## 10. Open Questions

> **已拍板（2026-12-16 下午，鱼片）**：OQ-1 / OQ-2 / OQ-3 / OQ-4 / OQ-5 / OQ-6 全部有结论，汇总见 §2.1；下面保留原文并标注结论，便于追溯。

- **OQ-1（分享根因）**：是否允许在 18:00 后（或用户指定时间）重启/重载客户端做一次启用 liveshare 的验证，并捕获具体异常？若不允许，PRD 的根因只到「服务未提供 + 版本不匹配为候选」。 → **已拍板：不代重启，禁止要求重启；根因验证只能静态只读，或等鱼片自行重启后再验。**
- **OQ-2（实时通道）**：首选 steward Remote stream 还是直订阅宿主 `sessionController` stream？手机 viewer 上哪条可用需要实测；若都不行，是否接受「≤2s 轮询 + 标注」作为 0.3 的降级方案？ → **已拍板：首选 steward 自己的 Remote stream；不可用时轮询兜底但必须增量（cursor/seq + merge，不整表 replace）。**
- **OQ-3（adopt 上限）**：常用名单满 `maxWatch` 时 adopt 一个不在 watch 的会话：豁免上限（推荐）还是报错让用户先移出一个？ → **已拍板：豁免上限。**
- **OQ-4（adopt clear）**：取消总管家时，是否保留在常用并取消置顶（推荐），还是保留置顶/移出常用？ → **已拍板：保留在常用、取消置顶。**
- **OQ-5（总览提纲）**：提纲全文进总览还是只放前 N 行？全文会让总览图很长。 → **已拍板：提纲全文进总览，过长给「展开 / 收起」按钮。**
- **OQ-6（移除选中项）**：移除当前选中的会话后，详情区回空态还是自动选下一个？ → **已拍板：自动选中下一条（无下一条回空态）。**
- **OQ-7（长消息阈值）**：默认 600 字符 / 8 行是否合适？是否按类型（用户 vs 助手）区分？
- **OQ-8（分享失败文案）**：面板上是显示「未安装或未启用」并给插件页链接，还是显示 `inactive` 这类状态原词？
- **OQ-9（新增，待拍板）**：总览独立页的入口形态——steward 主面板内的一个视图（切 tab / 视图），还是第二个 keyed 面板 + 独立 URL？两者都能被 viewer 访问，但路由与权限实现不同。
- **OQ-10（新增，待拍板）**：可写 share 的 viewer 是否允许从总管家面板代答原生提问？默认建议「只允许 owner」或「可写 share 也允许但写审计」，需鱼片确认。

---

## 11. Checklist

- [x] PRD 评审通过；OQ-1..OQ-6 已拍板（见 §2.1）；OQ-7 取 600 字 / 8 行，OQ-8 取「未安装或未启用 + 阶段」，OQ-9 取「主面板内总览视图 + `overview` op 返回 HTML」，OQ-10 取「viewer 只读时禁答、可写 share 仍禁答由宿主串行校验」（均已定）
- [x] TDD 计划（`tasks/tdd-steward-0.3.md`）与红灯测试（`tests/`）评审通过
- [x] 预览页评审通过（`design/`）
- [x] 实施阶段：先红后绿逐个 seam 推进（T1/T2/T3/T4/T5/T6/T7/T8/T9/T10 全部完成，`node --test "tests/*.test.mjs"` 40/40 通过）
- [ ] 真实浏览器验收：US-001/002/003/004/005/006/007/008/009/010/011/012（**未做**，仅有 React stub 渲染冒烟）
- [ ] 手机端真机或窄视口验收（**未做**）
- [ ] 第二 PC / 第二浏览器上下文验收（viewer 权限）（**未做**）
- [x] 更新 README / CHANGELOG / DETAIL.md（已更新，版本 0.3.0）
