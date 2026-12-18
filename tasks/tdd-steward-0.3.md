# 总管家 0.3 TDD 计划与红灯基准测试

| 项 | 值 |
| --- | --- |
| 文档版本 | v2（2026-12-16，补入拍板结论、提问卡片与增量轮询/总览页面切片） |
| 关联 PRD | `tasks/prd-steward-0.3.md` |
| 测试位置 | `tests/*.test.mjs`（本轮新建） |
| 运行方式 | `node --test "tests/*.test.mjs"`（Node 24，内置 `node:test`；不能写成 `tests/` 目录） |
| 本轮状态 | **红灯基准**：测试描述 0.3 目标契约，当前实现必然失败；不改生产代码 |

### 0.1 v2 变更摘要
- 鱼片已拍板 OQ-1..OQ-6（见 PRD §2.1）：不代重启；实时首选 steward Remote stream、轮询兜底但必须增量；adopt 豁免 maxWatch；clear 保留常用取消置顶；提纲全文 + 展开按钮；总览是独立可访问面板页（非图片）；移除选中项自动选下一条。
- 新增 seam S9（提问卡片/代答）、S10（增量轮询合并）、S11（总览独立页），对应新切片 T8/T9/T10。
- S7 由「待确认」改为「已拍板首选」：steward Remote stream；viewer 不支持时走 S10 增量轮询。
- 状态名按 PRD FR-27 约定：`answered` / `stale` / `queued` / `bad-answer` / `delegated` / `caller-not-live` / `not-ready` / `failed`；抛错时结果保留宿主原始 `code`（如 `DELEGATED_CALLER`）。`refused` 只用于本地前置校验（缺 agent / 缺 userQuestions / 空 answers）。
- 增量契约精确化为：全量 `snapshot` 响应必须带不透明游标 `cursor`（状态变化前进、无变化保持）；带 `since:<cursor>` 时返回 `items`（新增或变更 rows，按 `sessionId` 为 key）+ `removed`（被移除的 `sessionId` 数组）+ 新 `cursor`；**未出现在 `items` 的旧条目保留**，删除只由 `removed` 显式表达；客户端按 key 覆盖/追加，不整表 replace；不带 `since` 的全量仍返回 `rows`。
- FR-28（移除当前选中会话后自动选中下一条、无下一条回空态并清折叠态）是客户端/浏览器行为，并入 T7 待验，本轮不写 React 测试。
- OQ-9（总览入口形态：主面板内视图 vs 第二 keyed 面板/独立 URL）与 OQ-10（可写 share 的 viewer 是否允许代答）**仍待拍板**：S11 / T10 只锁「可路由 HTML 页面、三区块、提纲全文 + 展开、页数据走 steward 自己的出口」这些不受形态影响的契约；测试里的 `overview` op 是**假设**，若实施选别的路由形态需同步改测试与 PRD。

---

## 1. 为什么先写红灯测试

六个问题里，大部分是「契约缺失」而非「算错」：`buildDetail` 根本不产结构化 blocks、`adopt` 根本不写 watch、`share.create` 根本不区分失败阶段、`renderOverview` 根本不产三区块。先写测试把目标契约钉死，避免实现阶段靠感觉「差不多修好了」。

约束：
- 测试只走**公共接口**：导出函数（`createOps`、`buildDetail`、`createStewardShare`、`renderOverview`）与 op 分发（`handle(op, body)`）。
- 不依赖内部变量名，不断言实现细节（如具体 CSS 类名、内部 Map 结构）。
- 每条测试标注对应的 PRD 需求（US/FR），失败时能直接对回需求。
- **不写实现**；红就是红，记录在案。

---

## 2. Seam 清单与确认状态

> TDD 要求先定 seam 再写测试。下面 seam 是按现有导出与 op 面推出来的**候选**，标注了「已确认 / 待确认」。未确认的测试仍写，但在文件头注明假设，避免把假设当事实。

| # | Seam | 公共接口 | 契约（目标） | 现状红因 | 状态 |
| --- | --- | --- | --- | --- | --- |
| S1 | 分享失败诊断 | `createStewardShare({service, ...})` / `handle('share.create')` | 失败返回 `ok:false, error:{code, message, details:{stage}}`；`stage` ∈ no-service / list / test-relay / create / add-sessions / capabilities | `share.js:34` 只返回 `steward/no-liveshare` 无 stage；`route.js:373` 只返回 `steward/failed` | 已确认（代码事实） |
| S2 | 分享列表错误不吞 | `handle('snapshot')` | 分享服务 `list()` 抛错时 `sharesError` 非空 | `route.js:101-115` catch 后 `shares=[]` | 已确认 |
| S3 | 详情结构化 | `buildDetail(ctx, id, opts)` / `handle('detail')` | 新增 `transcript[{turn, blocks[{kind,text}]}]`；系统注入块 `kind:'system-injection'`，不与 `user` 混；`turns`（数字数组）/`totalTurns`/`text` 保持不变 | 现只返回 `text` 字符串，无 `transcript` | 已确认 |
| S4 | adopt 联动 | `handle('adopt')` | 非 clear 时确保 watch 存在且 `pinned:true`、`addedBy:'adopt'`；snapshot 第一行 | `route.js:198-219` 只写 stewardId | 已确认 |
| S5 | 移除无残留 | `handle('watch.remove')` + snapshot | rows 不含被移除会话；无残留折叠/选中态（数据层可测部分） | 数据层已删，但前端态未清；需浏览器验证 | 部分确认 |
| S6 | 总览三区块 | `renderOverview(rows, {format:'html', ctx})` | 输出 HTML 含「提纲」「进度」「待拍板」区块；提纲全文 + 展开/收起；总览主形态为独立页面（非图片），PNG 仅作可选导出 | `overview.js` 只有单表 | 已确认（目标形状按 OQ-5 拍板） |
| S7 | 实时通道 | `steward` Remote（新增 `follow`）或 `sessionController.observeEvent` | 存在可订阅的流式入口；发送后可收到增量 | `remote.js` 只注册 `call` | **已拍板首选**：steward Remote stream；viewer 是否放行 stream 未验证 → 不可用时走 S10 |
| S8 | 客户端渲染 | `client.js` React 组件 | 折叠/展开、乐观插入、无空洞、弹窗不透明 | 现有实现缺这些 | 待浏览器验证 |
| S9 | 提问卡片 / 代答 | `answerQuestion(ctx, resolved, callId, answers)` / `handle('answer')` / `readDecisionProjections(ctx, id)` | 只答 `continued`；提交体 `{answers:[...]}`；`DELEGATED_CALLER` → `delegated`、`CALLER_NOT_LIVE` → `caller-not-live`、`REPLY_QUEUED` → `queued`、`BAD_ANSWER` → `bad-answer`、`false` → `stale`，全部保留原始 `code` 与可读中文；`questions[]` 带 `state`（`open`/`continued`）；`open` 的 callId 提交前置校验拒答为 `not-ready`、不调用宿主 `answer` | `observe.js:140-163` 未带 state；`act.js:8` 注释写旧单条契约、8–38 行把 `DELEGATED_CALLER`/`CALLER_NOT_LIVE` 落泛 `failed` 且无 `code`；`route.js:279-300` 错误码折叠、无 `open` 拒答 | 已确认（宿主契约来自 asar 只读源码） |
| S10 | 增量轮询合并 | 轮询响应契约（`handle('snapshot')`）与客户端 merge 纯函数 | 全量带 `cursor`；`since:<cursor>` → `items` + `removed` + 新 `cursor`；客户端按 key merge、不删未出现的老条目、不整表 replace；状态无变化 `cursor` 不变 | 现有 snapshot 每次整表 `rows`、无游标（`route.js:64-127`）；`REFRESH_MS=5000` 无增量 | 已确认（服务端契约可测；merge 纯函数阶段待实施） |
| S11 | 总览独立页契约 | `renderOverview` 输出 / 总览 op 或路由 | 总览可路由访问（HTML 页面）、viewer 可读；三区块齐全；提纲全文 + 可展开；页数据只经 steward 自己的 HTTP/Remote 出口；**测试假设新增 op `overview` 返回 `{html}`** | 现只生成临时 HTML/PNG（`overview.js` 单表 + 首行提纲），无页面路由、无 `overview` op（`route.js` 落 unknown-op） | 需求已确认，**入口形态待 OQ-9**、可写 viewer 代答待 OQ-10 |

---

## 3. 切片顺序（红 → 绿逐个来）

不横向切片：一次只推进一个 seam 到绿，再动下一个。

| 切片 | 内容 | 测试文件 | 预计红因 |
| --- | --- | --- | --- |
| T1 | 分享失败诊断 | `tests/share-diagnostics.test.mjs` | 现有错误无 `details.stage`；无 `sharesError` |
| T2 | 详情结构化与系统注入 | `tests/detail-blocks.test.mjs` | `buildDetail` 不返回 `transcript`；系统注入未分类 |
| T3 | adopt 联动 | `tests/adopt-watch.test.mjs` | `adopt` 后 watch 无该会话 / 未置顶 |
| T4 | 移除无残留（数据层） | `tests/watch-remove.test.mjs` | 现有数据层已删 → 该条可能**直接绿**，用于锁定回归；前端空洞需浏览器测试 |
| T5 | 总览三区块 | `tests/overview-sections.test.mjs` | 现有 HTML 无提纲/进度/待拍板区块 |
| T6 | 实时通道契约 | `tests/realtime-contract.test.mjs` | `steward` Remote 无 stream 方法（S7 已拍板首选 steward Remote stream） |
| T7 | 客户端折叠/乐观/无空洞 | 浏览器测试（后续）或 React stub | 本轮不写（无法真实浏览器验证），列为实施阶段 |
| T8 | 提问卡片与代答 | `tests/question-answer.test.mjs`（新增） | `readDecisionProjections` 未带 `state`；`DELEGATED_CALLER` 落到泛 `failed`；`answerQuestion` 不校验 `open` 拒答 |
| T9 | 增量轮询合并 | `tests/polling-incremental.test.mjs`（新增） | 无游标字段；无 merge 纯函数（将只断言抽象契约） |
| T10 | 总览独立页面 | `tests/overview-page.test.mjs`（新增） | 总览无页面路由契约；提纲只有首行（`outlineFirstLine`） |

---

## 4. 测试环境与 stub 策略

- `createOps` 依赖 `{ getCtx, ledger, confirms, getStewardId }`。测试用内存 ledger（实现 `snapshot/mutate/audit`，与真实 `lib/ledger.js` 同形）和最小 confirms（`issue/consume/size`）。
- `ctx` 用最小 stub：`get(name)` 返回测试需要的服务或 `undefined`；`sessionQuery.observeSession` 返回带 `events` 的对象与 `dispose`。
- `buildDetail` 的输入事件按真实形状构造：`{ type:'user/message', data:{ turn, content:[{type:'text',text}] } }`、`{ type:'assistant/message', data:{ turn, message:{content:[...]} } }`。
- `renderOverview` 用 `format:'html'`，读取返回的 `path` 文件内容做断言（或让 `renderOverview` 返回 `html` 字段；现实现写文件，测试读文件）。
- 不引入第三方测试库；不修改生产代码。

---

## 5. 每个切片的验收定义（绿的标准）

| 切片 | 绿的标准 |
| --- | --- |
| T1 | ① 无服务时 `code='steward/liveshare-unavailable'`、`details.stage='no-service'`；② 服务抛错时 `code='steward/liveshare-failed'` 且 message 含底层文本；③ snapshot 的 `sharesError` 非空；④ 失败路径有 audit |
| T2 | 绿的标准：① `detail` 返回 `transcript`；② `<system-reminder>` 文本块 `kind='system-injection'`；③ 同轮 user 块不含系统注入；④ 长消息（>阈值）标 `collapsed:true`；⑤ `detail.text` 与 `detail.turns` 仍存在且原形 | 同左 |
| T3 | ① adopt 后 watch 有该会话且 `pinned:true`；② `addedBy='adopt'`；③ snapshot rows 第一条为该会话；④ clear 按 OQ-4 结论 |
| T4 | ① remove 后 snapshot rows 不含该会话；② 剩余 rows 顺序稳定（order 不跳号可接受，但排序结果稳定）；③ 移除不存在的会话不报错（幂等） |
| T5 | ① 返回 HTML 含「任务提纲」「执行进度」「待拍板」三个区块标题；② 提纲区含提纲文本；③ 进度区含 running/queue 信息；④ 待拍板区含问题/行动卡 |
| T6 | ① steward Remote 暴露可订阅入口（stream 或等价）；② 订阅能收到增量帧；③ 不可用时降级契约有定义（走 S10 增量轮询） |
| T8 | ① `readDecisionProjections` 返回的提问带 `state`（`open`/`continued`）；② `answerQuestion` 传 `{answers:[…]}`、true → `answered`、false → `stale`、`REPLY_QUEUED` → `queued`、`BAD_ANSWER` → `bad-answer`；③ `DELEGATED_CALLER` → `delegated`、`CALLER_NOT_LIVE` → `caller-not-live` 且保留 `code` 与中文说明（不落泛 `failed`）；④ `handle('answer')` 对 `open` 返回 `not-ready` 且不调宿主；⑤ 拒绝/失败仍写 audit |
| T9 | ① 全量 `snapshot` 带 `cursor`；② 带 `since` 返回 `items`/`removed`/新 `cursor`，未变旧条目不重复出现在 `items`；③ 移除只出现在 `removed`；④ 状态无变化时 `cursor` 不变、变化后前进 |
| T10 | ① `handle('overview')` 返回 `html` 完整文档；② 三区块齐全；③ 长提纲全文（尾标记）进页面且有展开/收起控件；④ 标明只读/viewer 视角与空态「暂无/未写提纲」；⑤ `image.render` 仍可用（PNG 仅可选导出）。**注**：测试假设 `overview` op 为页面出口；OQ-9 若选别的形态，改测试与实现一致的前缀形态 |

---

## 6. 已知风险与假设

- **S7 已拍板首选 steward Remote stream**：若实施时发现 viewer 不放行 stream，T6 的入口断言仍成立（stream 在服务端注册），客户端退到 S10 增量轮询；不绑定具体方法名。
- **OQ-9 未定**：总览入口形态（steward 主面板内视图 / 第二 keyed 面板 / 独立 URL）拍板前，T10 只锁「独立页面 HTML + 三区块 + 提纲全文 + 展开 + 页出口在 steward 面」；`handle('overview')` 是测试假设，形态变了要同步改 T10。
- **OQ-10 未定**：可写 share 的 viewer 是否允许代答原生提问待拍板；本轮 T8 只覆盖 owner/本机代答与只读 viewer 禁答，不替 OQ-10 表态。
- **S5 数据层已绿**：`watch.remove` 数据层本来就会删，红灯不会亮；真正的空洞是前端态问题，需浏览器测试。T4 只作为回归锁，不假装是红灯。
- **T7 本轮不做**：工作时段不拉浏览器，React 渲染行为无法真实验证；预览页只验证结构与交互逻辑。
- **`renderOverview` 写临时文件**：测试读返回的 `path`，注意清理临时文件。
- **ledger stub 与真实 `lib/ledger.js` 形状一致**：`snapshot()` 返回 `{settings, watch, suggest, outline, audit}` 的深拷贝；`mutate(fn)` 传入可变草稿并持久化。

---

## 7. 运行与记录

命令：
```
node --test "tests/*.test.mjs"
```
（注意：Node 24 下 `node --test tests/` 会把目录当模块解析报 MODULE_NOT_FOUND，必须用 glob。）

实际运行分两次（同一台机器、Node 24）：
- v1 基线（2026-12-16 约 14:40，7 个测试文件）：**22 条，通过 4，失败 18**。
- v2 补测后（2026-12-16 约 15:46，10 个测试文件）：**40 条，通过 8，失败 32**（新增 T8 9 条、T9 4 条、T10 5 条；通过里含 4 条原本就绿的回归锁 + 4 条已满足的 `answerQuestion` 既有映射）。

| 切片 | 文件 | 结果 |
| --- | --- | --- |
| T1 | `tests/share-diagnostics.test.mjs` | 5 条全红（错误码/阶段缺） |
| T2 | `tests/detail-blocks.test.mjs` | 5 条中 4 红 1 绿（兼容字段那条绿） |
| T3 | `tests/adopt-watch.test.mjs` | 4 条全红 |
| T4 | `tests/watch-remove.test.mjs` | 3 条全绿（**回归锁，本就不是红灯**） |
| T5 | `tests/overview-sections.test.mjs` | 4 条全红 |
| T6 | `tests/realtime-contract.test.mjs` | 1 条红 |
| T8 | `tests/question-answer.test.mjs`（新增 9 条） | 5 红 4 绿（绿：`{answers:[…]}` 提交体 → `answered`、`false → stale`、`REPLY_QUEUED → queued`、`BAD_ANSWER → bad-answer`——现有 `act.js` 已满足；红：投影 `state`、`open` 拒答、`DELEGATED_CALLER`、`CALLER_NOT_LIVE`、route 透出 delegated） |
| T9 | `tests/polling-incremental.test.mjs`（新增 4 条） | 4 条全红（无 `cursor`/`since`/`items`/`removed`） |
| T10 | `tests/overview-page.test.mjs`（新增 5 条） | 5 条全红（无 `overview` op；HTML 无提纲全文 / 展开控件 / 视角说明） |

红因要点：
- T1：`share.js:34` 返回 `steward/no-liveshare` 且无 `details.stage`；route `share.create` 无服务时返回 `steward/failed` 且无审计；snapshot 无 `sharesError`。
- T2：`buildDetail` 无 `transcript`；`<system-reminder>` 混入用户文本。
- T3：`adopt` 不写 watch，snapshot 第一行不是新总管家。
- T5：HTML 无「任务提纲 / 执行进度 / 待拍板」区块与「未写提纲」。
- T6：typert 注册里只有 `call`，没有流式/订阅入口。
- T8：`observe.js` 读提问未带 `state`；`route.js` answer 不校验 `open`（直接打宿主）；`act.js` 把 `DELEGATED_CALLER`/`CALLER_NOT_LIVE` 落进泛 `failed` 且无 `code`。
- T9：`snapshot()` 无 `cursor`，带 `since` 也返回整表 `rows`，没有 `items`/`removed`。
- T10：`handle('overview')` 是 unknown-op；`renderOverview` 只有单表、提纲只取首行，没有展开控件与只读视角说明。

> 待实施的 T7（浏览器）：折叠/展开、乐观插入、移出常用无空洞、弹窗不透明——本轮未做真实浏览器验证。

### 预览结构校验（非测试，但同属交付校验）

命令：`node tests/validate-preview.mjs`

结果（2026-12-16 约 15:47，含新增 `overview.html`）：**ALL OK** —— `design/` 下 **5 个页面**可读、内联脚本语法通过、本地引用全部存在、无外部资源引用、`var()` 引用的 token 全部有定义、未再使用已确认不存在的 `--dsw-alias-bg-elevated` / `--dsw-alias-border-l3`。

边界：该校验不启动浏览器，只证明「文件结构 + 脚本语法 + 引用完整」，**不证明视觉与交互在真实浏览器里正确**。

---

## 8. 运行记录

### v1（2026-12-16 约 14:40）

`node --test "tests/*.test.mjs"`（当时 7 个文件）：**22 条，通过 4，失败 18**。分项见 §7 上表。

### v2（2026-12-16 约 15:46，本轮实际运行）

`node --test "tests/*.test.mjs"`（10 个文件）：**40 条，通过 8，失败 32**。

通过（8）：T4 三条（`watch-remove`，回归锁，本就不是红灯）+ T2 一条（兼容字段 `text`/`turns` 原形）+ T8 四条（`{answers:[…]}` 提交体、`false → stale`、`REPLY_QUEUED → queued`、`BAD_ANSWER → bad-answer`——这些在现有 `act.js` 里已满足）。失败（32）即上表各红因；新增红主要集中在：投影缺 `state`、`open` 未拒答、`DELEGATED_CALLER`/`CALLER_NOT_LIVE` 落泛 `failed`、无 `cursor`/`items`/`removed`、无 `overview` op 与三区块 HTML。

边界：本轮只运行测试与预览校验、未起服务、未开浏览器、未改实现代码；红色为预期红灯基准，不是回归。

### v3（2026-12-16 实施完成后）

`node --test "tests/*.test.mjs"`（10 个文件）：**40 条，40 通过，0 失败**。原先的红灯基准全部转绿，覆盖 T1–T6、T8–T10；T7（客户端折叠/乐观插入/增量合并/移除选中/弹窗 token/布局）以 `client.js` 纯函数（`mergeSnapshot` / `pickNextSelected` / `turnsOfDetail` / `formatDiagnostic` / `isReadOnlyAccess`）+ React stub 渲染冒烟验证，未做真实浏览器验证。

`node tests/validate-preview.mjs`：**ALL OK**（5 个设计页 + overview.html）。

`node --check dsh-steward/client.js`：通过；`lib/*.js` 语法检查通过。

实现要点对照：
- T1 `lib/share.js` `shareFailure` / `probeLiveshare`；`route.js` 分享 op 阶段化 + 审计；`snapshot` 带 `sharesError` / `shareCapability`；`tools.js` 同样输出阶段。
- T2 `buildDetail` 返回 `transcript`（`user/assistant/tool/result/note/system-injection`），系统注入独立且默认折叠，长消息默认折叠保留全文；`text` / `turns` 保留。
- T3 `adopt` 自动写 `watch`（`addedBy:'adopt'`、`pinned:true`、豁免 `maxWatch`）；`clear` 只取消置顶。
- T4 数据层回归锁 + 客户端 `pickNextSelected` 自动选中下一条与折叠/草稿清理。
- T5 `buildOverviewHtml` 三区块 + 提纲 `<details>` 展开 + 空态/只读视角；`overview` op 返回 `{html, generatedAt}`。
- T6 `steward/follow` / `subscribe` stream descriptor（`mode:'stream'`，取消信号），增量帧 `{type:'delta'|'snapshot', value}`。
- T7 客户端：折叠/展开、系统注入样式、乐观发送+失败重试、增量游标合并、移除自动选中、紧凑头部（`30vh`）、`stw-detail-wrap` 固定发送框、三布局、提问卡片状态、只读横幅、总览页面入口、分享诊断块、`bg-layer-1` 弹窗兜底。
- T8 投影 `state`、`readQuestionState`、`open` → `not-ready` 不调宿主；`DELEGATED_CALLER` / `CALLER_NOT_LIVE` / `REPLY_QUEUED` / `BAD_ANSWER` / `ASK_TIMED_OUT` 映射并保留 `code`；失败写 audit。
- T9 `snapshot` 游标 + `items` / `removed` + 8 版历史，状态不变游标不变。
- T10 `overview` op + `image.render` 默认回退 `renderOverview`。

边界：仍未做真实浏览器截图/交互验收、手机 Liveshare viewer 端到端、第二浏览器上下文（viewer 权限）验证；`steward/follow` 在 viewer 上是否放行未实测，客户端已按降级路径兜底。

### v4（2026-12-16 晚，0.3.2 子会话往来与详情归轮修复）

起因：真实面板里总管家详情显示的像是 smallY 的对话，总管家自己的返回被挤掉。核对真实日志（总管家 `session-49243de1-…`、smallY `session-b5c6bead-…`）后确认三处实现问题：
1. 真实 DSH 的 `user/message` 没有 `data.turn`，`buildDetail` 把所有这类事件归到第 0 轮 → 第 1、2 轮的用户消息全挤到最前；按 `turn/start` 追踪当前轮次后修复，并去掉无内容的表头空轮。
2. `turn/end.reason` 是对象 `{kind:'completed'}`，旧代码直接拼接成 `（结束原因：[object Object]）` → 正常结束不提示，其余显示可读 `kind`/`message`。
3. `steward/follow` 实时流合并快照后从不重读选中详情，进入详情时的旧内容一直留着 → 每帧合并后静默 `loadDetail`；另外派生数据只看 `detail.sessionId === selected`，旧详情不再串会话。

新增：
- `buildDetail` 接受预读的 `events`（避免 route 里重复读一次），工具结果识别 `message.isError` 为 `✗`；客户端 `showTools` 默认 `false`（工具调用不再挤掉总管家答复）。
- `observe.js` 导出 `collectInteractions(ctx, events, { cache, turns, resolveName })`：从 `tool/call` 的 `steward_ask` / `steward_answer` / `steward_decide` 提取目标会话、发出内容、模式、时间与失败信息，按目标会话分组；读目标会话在最后一次发送之后的最新助手文本作为返回；route 的 `detail` op 返回 `interactions`，并按发送时间缓存目标回复避免 2 秒轮询重复读大日志。
- 客户端 `renderInteractions`：总管家对话原文下方按子会话逐张卡片（默认收起），展开显示「发过去」与「子会话返回」，长回复可展开，可打开会话；多子会话多张卡片。

`node --test "tests/*.test.mjs"`（13 个测试文件）：**56 条，56 通过，0 失败**（原 46 + `detail-turns-interactions` 6 + `interaction-cards` 4）。

`node tests/validate-preview.mjs`：**ALL OK**。`node --check`：`client.js` / `lib/observe.js` / `lib/route.js` 通过。

真实日志核验：用真实事件流跑 `buildDetail` + `collectInteractions`，轮次为 `[1,2]`、无 `[object Object]`，往来卡片为「发送 nihao（queue）→ smallY 返回『你好！有什么需要我帮忙的？』（turn 8）」；React stub 渲染确认总管家回复可见、卡片默认收起、展开后显示发送与回复、打开会话指向 smallY。未做真实浏览器 DOM 验收；面板需刷新页面后由宿主重新加载新的 client 包。

### v5（2026-12-16 晚，0.3.3 摘要条 / 简洁模式 / 头像）

起因：面板里布局 A 的顶部摘要条没掉了；默认对话区把系统注入、工具调用、结束原因全列出来，显得臃肿；总管家头像不可配。
1. **摘要条**：`snapshot` 增加 `stewardOutline`（总管家自己的提纲全文，只给摘要条用）；`snapshotWithCursor` 的 `meta` 指纹包含 settings / stewardId，`so` 指纹包含 stewardOutline，增量变化时一并返回 `settings` / `stewardId` / `outlineAuto` / `stewardOutline`。客户端新增 `renderSummaryBar()`：布局 A / C 显示头像、总管家名称、`在跑 N` / `待拍板 N` / `常用 N`、提纲首行与「分享…」「总览页面」；布局 B 按设计隐藏。有摘要条时顶栏不再重复标题/总管家/总览。
2. **简洁 / 详细模式**：客户端 `simpleTurns()` 过滤 `system-injection` / `tool` / `result` / `note`，并丢掉过滤后空掉的轮次；`showTools` 仍默认 `false`，对话区上方换成 `简洁` / `详细` 两档按钮（`setDetailMode`，切模式按当前模式重新 `loadDetail`）；系统注入在详细模式下仍默认折叠。
3. **头像**：`ledger.DEFAULT_SETTINGS.stewardAvatar = null`；`route.js` 新增 `avatar.set` op，支持 `http(s)` 图片地址（≤2048）、`data:image`（png/jpeg/webp/gif）base64、≤8 字符文字/emoji；拒绝 `javascript:` / svg / file / 超长文字 / >420000 字符的 data URL；空值清除。客户端在总管家详情「更多」里提供选图片（FileReader→data URL，约 300KB 上限）、地址/文字输入、保存与清除；只读分享隐藏入口；`avatarKind()` 决定按 `<img>` 还是文字渲染，默认鲸鱼图标兜底。

`node --test "tests/*.test.mjs"`（14 个测试文件）：**67 条，67 通过，0 失败**（原 56 + `summary-mode-avatar` 11）。

`node tests/validate-preview.mjs`：**ALL OK**。`node --check`：`client.js` / `lib/route.js` / `lib/ledger.js` 通过。未做真实浏览器 DOM 验收；面板需刷新页面后由宿主重新加载新的 client 包。

### v6（2026-12-16 晚，0.3.4 三标签页 / 聊天式对话）

起因：摘要界面依旧被挤压看不到；要三个并行标签页并去掉布局选择；对话按聊天软件样式（用户右、总管家左带头像、无昵称）；总管家消息做 Markdown；输入框 Enter 发送；轮次改成侧边小方块（用户轮标红）；子会话往来只在触发时弹出。
1. **三标签页**：`layout` 状态槽位替换为 `tab`（`summary / list / chat`，默认摘要），移除布局下拉、`LAYOUTS`/`LAYOUT_STORAGE_KEY` 与旧两栏/三栏 CSS；三个面板都渲染进树、非当前标签加 `hidden`；`selectSession` 切到 `chat`，`backToList` 回 `list`。摘要页保留 `.stw-summary` 类与「在跑 N / 待拍板 N / 常用 N」文字。
2. **聊天式气泡**：`renderTurn` 里 user 气泡靠右（`.stw-msg-row-user`）、assistant 靠左（`.stw-msg-row-assistant`）且旁挂 `renderAvatar` 头像（仅看总管家会话时）；去掉 `.stw-msg-who` 昵称行；乐观发送气泡同步改结构。
3. **Markdown**：新增 `safeMarkdownHref` / `markdownBlocks` / `renderInlineMarkdown` / `renderMarkdown`（React 节点、文本自动转义、链接仅 `http(s)`、`target=_blank rel=noreferrer noopener`）；`renderInlineMarkdown` 每次递归用独立 RegExp（共享带 `g` 的正则会在递归时死循环）。
4. **轮次小方块**：去掉 `stw-turn-head`「第 N 轮 / 纯文本」；每个 turn 容器带 `data-turn-key`，对话左侧 `.stw-turn-rail` 内每个可见轮一个小方块 `.stw-turn-dot`，含 user 块的轮加 `.stw-turn-dot-user`（红色）；点击设置 `activeTurn` 并 `scrollIntoView`。
5. **输入框**：`.stw-composer-input` 圆角/聚焦描边；提示「Enter 发送 · Shift+Enter 换行」；`onKeyDown`：Enter 且非 composing、非 Shift 时 `preventDefault()` + `sendAsk()`，Shift+Enter 不拦，Ctrl/Meta+Enter 仍发送。
6. **子会话往来仅触发轮**：`collectInteractions` 加 `turn/start` 轮次追踪（`turnOf` Map，优先 `data.turn`），在传了 `turns` 或 `latestOnly` 时只取最新有意义轮次的触发；请求的轮次窗口不含最新轮时返回空。`route.js` 的 detail 调用沿用 `turns: detail.turns`，因此自动生效。

`node --test "tests/*.test.mjs"`（15 个测试文件）：**76 条，76 通过，0 失败**（原 67 + `tabs-chat-ui` 9）。

`node tests/validate-preview.mjs`：**ALL OK**。`node --check`：`client.js` / `lib/observe.js` 通过。未做真实浏览器 DOM 验收；面板需刷新页面后由宿主重新加载新的 client 包。

### v7（2026-12-17，0.3.5 五标签页 / 往来挂气泡 / 自动通知 / 提纲模型化）

起因：对话页混进元信息与设置项、顶栏「更多」会把页面顶掉；气泡与标签样式太像卡片；子会话往来单独成块；子会话完成后总管家不知道；提纲生成只是本地骨架，不是模型总结。
1. **五标签页**：`TAB_IDS = ['summary','list','chat','more','settings']`，左侧三页、右侧「更多 / 设置」（`.stw-tabs-left/right`）；顶栏移除 `moreOpen` 折叠按钮与展开区，旧 `moreOpen` 状态槽位保留未用（不新增 hook，旧的槽位索引测试不受影响）。
2. **对话页只留对话**：`renderDetail` 拆出 `renderSessionSettings`（元信息 / 操作 / 头像 / 提纲 / 模型），「更多」页 `renderMorePage`（导出 / 分享列表 / 建议 / 手动添加 / 分享诊断）；`renderAttention` 无内容时返回 `null`，不再常驻「待你拍板 · 暂无」空区块。
3. **原生对话样式**：`.stw-tabs` 底部细线 + `.stw-tab-active` 主题色 2px 下划线；`.stw-msg-user` 浅色（`--stw-active`）靠右、`.stw-msg-assistant` 透明无边框靠左带头像；`gap` 加大到 16px。
4. **往来挂管家气泡**：`renderInteractions` 拆成 `renderInteractionCard(item, index, turnTag)` 与 `interactionsForTurn(turnNo, isAssistant, isLastAssistant)`；`renderTurn` 在每轮最后一条 assistant 气泡内渲染 `.stw-interactions`（含小标题 `interactionsTitle` + 卡片），仍默认收起；带 `turn` 的新数据按轮归属，旧数据挂最新可见轮。`collectInteractions` 仍按 `turns` 过滤最新轮，卡片只显示触发轮的发送。
5. **自动通知**：新增 `lib/notify.js`（`createAutoNotify` / `formatCompletionNotice` / `NOTIFY_BATCH_MS`），监听 `session/event` 的 `turn/end` 与 `subagent/end`；常用名单及 `subagents.listDescendants` 的子会话树才算范围；总管家自身与总管家直接派出的子代理跳过；1.2 秒合并、8 秒同会话冷却、同一轮去重、两次通知至少 1.5 秒；`sessionController.prompt`（queue）+ `NO_ABORT_SIGNAL`；失败只 `logger.warn`。`index.js` 用 `ctx.effect` 注册两个监听并在清理时注销，系统提示段补 `[自动通知]` 行为口径。
6. **提纲模型化**：`lib/outline.js` 新增 `resolveOutlineModel` / `summarizeOutlineWithModel` / `generateOutline`（`ctx.llm.stream`、60 秒超时、收集 `text-delta`、检查 `finish.reason.kind` 的 error/aborted/max-tokens、剥 ``` 围栏、空输出报错）；`route.js` 的 `outline.draft` 与 `tools.js` 的 `steward_outline generate` 接入，面板失败返回 `steward/outline-failed`，工具失败回退素材 + 骨架。；`tools.js` 工具描述与 `index.js` 提示同步更新。
7. **客户端文案**：新增 `tabMore` / `tabSettings` / `settingsHint` / `settingsTitle` / `morePageTitle`；提纲相关改成模型总结口径（`outlineDraft` 生成提纲、`outlineDrafting` 模型总结中…、`outlineEmpty` 等）。

`node --test "tests/*.test.mjs"`（18 个测试文件）：**97 条，97 通过，0 失败**（原 76 + `auto-notify` 9 + `outline-llm` 5 + `tabs-v035` 7）。

`node tests/validate-preview.mjs`：**ALL OK**。`node --check`：`client.js` / `index.js` / `lib/notify.js` / `lib/outline.js` / `lib/route.js` / `lib/tools.js` 通过。未做真实浏览器 DOM 验收；面板需刷新页面后由宿主重新加载新的 client 包。

### v8（2026-12-17，0.3.6 通知折叠 / 往来跨轮保留 / 可交互原型）

起因：真实自动通知在面板里显示成右侧用户气泡、正文里塞了很长的子会话最后回复；通知触发新回合后，之前对话里挂着的子会话往来卡片全部消失；用户要一份带本地交互的 UI 原型用于大改参考。
1. **通知折叠条**：`buildDetail` 识别 `source.rpcId` 以 `steward-auto-` 开头或正文以 `[自动通知]` 开头的用户事件，归为 `auto-notify` 块（默认 `collapsed`，不进 `user`，不标用户前缀）；`client.js` 的 `renderTurn` 新增 `auto-notify` 分支，渲染 `.stw-notify` / `.stw-notify-head` / `.stw-notify-body`，一行「N 个子会话完成了任务」，`parseAutoNotifyCount` 取 `[自动通知] N 个` 或列表行数；`SIMPLE_HIDDEN_KINDS` 不含 `auto-notify`，简洁模式可见。
2. **通知正文精简**：`formatCompletionNotice` 删除 `最后回复` 行与 `REPLY_CLIP`；`flush()` 不再为回复额外读事件流（`reply` 仅透传）——长文本与 Markdown 链接不再进总管家会话。
3. **往来跨轮保留**：`collectInteractions` 去掉 `turnFilter !== null` 触发的 `scopeToLatest`，只保留 `latestOnly` 显式语义；按 `target + turn` 分组并输出 `turn`；窗口过滤统一用 `turnOf`；同一目标多轮共用一次 `readEvents`，返回按 `[since, nextSince)` 截取，缓存键为 `session + turn + since`（名字单独缓存）。
4. **客户端按轮挂载**：`interactionsForTurn` 无需改动（已有 `sent[].turn` 匹配与旧数据回退最新可见轮）；`renderInteractionCard` 的 `cardKey` 已带 `turnTag`。
5. **原型**：新增 `design/prototype.html`，`design/index.html` 加入口，`tests/validate-preview.mjs` 页面清单加入 `prototype.html`。
6. **测试**：新增 `tests/auto-notify-display.test.mjs`（5 条）；更新 `tests/auto-notify.test.mjs` 3 处断言与 `tests/tabs-chat-ui.test.mjs` 往来断言。

`node --test "tests/*.test.mjs"`（19 个测试文件）：**102 条，102 通过，0 失败**。

`node tests/validate-preview.mjs`：**ALL OK**。`node --check`：`client.js` / `lib/observe.js` / `lib/notify.js` 通过。未做真实浏览器 DOM 验收；面板需刷新页面后由宿主重新加载新的 client 包。

### v9（2026-12-17，0.3.6 追加：界面去掉 emoji 标识）

反馈：界面上的 emoji 标识不专业。
1. **通知提示条**：去掉开头的 ⚡，只保留「N 个子会话完成了任务」（原型 `design/prototype.html` 同步）。
2. **工具块**：详细模式 `.stw-msg-tool` 标题去掉 🔧，只写「工具调用 / Tool call」。
3. **默认头像**：`avatarDefault` 从 🐳 改为「管」字；头像仍可自定义为图片或短文字，界面默认不再用 emoji。
4. **兼容文本**：`buildDetail` 的 `detail.text` 行首标记改为「用户：/助手：/工具：」（自动通知行用 `[自动通知]`）；`parseTurns` 与 `draftOutline` 同时兼容旧日志里的旧前缀。
5. **工具输出**：`tools.js` 分享未就绪警告的 ⚠ 改为「注意：」。
6. 测试：更新 `tests/summary-mode-avatar.test.mjs` 的默认头像断言为「管」字。

`node --test "tests/*.test.mjs"`：**102 条，102 通过，0 失败**。`node tests/validate-preview.mjs`：**ALL OK**。界面代码与原型页已无 emoji 字符（仅兼容旧日志的正则里保留旧前缀）。

### v10（2026-12-17，0.3.7 常用会话汇总 / 表格渲染 / 面板两栏改版）

反馈：常用会话要能汇总成表格（每个会话「大致情况 / 待拍板 / 待验收」），且内容必须由 LLM 生成而不是脚本拼；面板里 Markdown 表格渲染不出来；面板要向 `design/prototype.html` 靠齐。
1. **Markdown 表格**：`client.js` 新增 `isMarkdownTableDelimiter` / `splitMarkdownTableRow` / `markdownTableAlign`，`markdownBlocks` 识别说明行之后的 `| --- |` 表头并输出 `table` 块（段落遇到表头也断开）；`renderMarkdown` 渲染成 `table/thead/tbody/th/td`，支持对齐、单元格行内格式、`` `a|b` `` 不拆、`\|` 转义、缺列补空；新增 `.stw-md-table*` 等样式（横向可滚）。
2. **常用会话汇总**：新增 `lib/summary.js`（`SUMMARY_COLUMNS`、`buildSummaryMaterial`、`summarizeSessionsWithModel`、`summaryTableMarkdown`、`generateSessionSummaries`），真实调 `ctx.llm.stream`，系统提示要求模型只输出 JSON，解析后按输入会话顺序补全（缺字段写「无」）；模型失败/非 JSON/截断抛可读错误，没有脚本模板兜底。
3. **出口**：`route.js` 新增 `summary` op（`steward/summary-empty` / `steward/summary-failed`）；`tools.js` 新增第 12 个工具 `steward_summary`（返回 markdown/rows/provider/model/generatedAt）；`index.js` 系统提示补「用户要汇总时调 steward_summary 并原样贴表格」。
4. **面板摘要页汇总表**：`renderSummaryTable` 渲染四列表格，每行会话名可点开，失败显示可读错误不渲染假表格；新增 `generateSummary` 调 `summary` op；新增 `summary*` i18n 键（zh/en）。
5. **面板两栏改版**：主结构改 `.stw-shell` → 左 `.stw-side`（常用会话项 / 收起按钮）+ 右 `.stw-shell-main` → `.stw-work-head`（选中会话标题/状态/连接/刷新 + 五标签页）+ 标签面板；≤720px 侧栏折到顶部横条。原「列表」页完整卡片与全部功能保留。
6. **测试**：新增 `tests/markdown-table.test.mjs`(6)、`tests/session-summary.test.mjs`(8)、`tests/summary-table-ui.test.mjs`(5)。

`node --test "tests/*.test.mjs"`（22 个测试文件）：**121 条，121 通过，0 失败**。`node tests/validate-preview.mjs`：**ALL OK**。`node --check`：`client.js` / `lib/summary.js` / `lib/route.js` / `lib/tools.js` / `index.js` 通过。未做真实浏览器 DOM 验收；面板需刷新页面后由宿主重新加载新的 client 包。

### v11（2026-12-17，0.3.8 对话气泡不折叠 / 滚动定位 / 侧栏红点）

反馈：总管家对话气泡不要折叠；管家发回消息和用户发送消息时没有自动定位到聊天最底部，滚轮在中间阅读时管家返回不应影响定位、用户发送要自动到底部且处于底部时管家返回要跟着往下；管家有消息时面板侧边栏要有小红点。
1. **气泡不折叠**：`renderTurn` 的 user/assistant 分支与 `renderInteractionCard` 的 reply 去掉 `collapsed` / `long` / `clamped` 与 `.stw-fold-btn`「展开全文 / 收起」，始终渲染完整文本（user 纯文本、assistant Markdown、往来回复纯文本）；后端 `buildDetail` 的 `collapsed` 标记保留不动（`tests/detail-blocks.test.mjs` 仍断言它）。简洁/详细切换、系统注入折叠、自动通知折叠条、交互卡片默认收起均保留。
2. **滚动定位**：新增模块级纯函数 `chatDistanceToBottom` / `isChatAtBottom`（阈值 `CHAT_BOTTOM_THRESHOLD = 48`）/ `chatAutoScroll(stick, force)`；`PanelApp` 新增 `chatBodyRef` / `chatStickRef` / `chatForceRef` 与 `scrollChatToBottom` / `onChatScroll`，`.stw-detail-body` 挂 `ref` 与 `onScroll`；`sendAsk` / `retryOptimistic` / `selectSession` / 切到「对话」标签时设 `force=true, stick=true` 并立即置底；`useEffect`（依赖 `selected / tab / activeDetail / optimistic / visibleTurns.length / showTools`）仅在 `chatAutoScroll(stick, force)` 为真时置底；用户滚到中间阅读（`stick=false`）时管家静默刷新不改变滚动位置，滚回底部恢复跟随。
3. **侧栏小红点**：新增状态槽位 54 `unreadSteward`（追加在 `sideCollapsed` 之后）；纯函数 `lastAssistantSignature`（轮次 + 长度 + FNV 哈希）/ `stewardUnreadState`（`none` / `baseline` / `unread` / `seen`）；`checkStewardUnread` 在没看总管家对话时按 `REFRESH_MS` 拉 `detail(stewardId, turns:1)` 比对签名，签名变了就亮红点，首次只记基线；`noteStewardDetail` 在详情回来时记已读并熄灯；`markStewardSeen` 在点管家条目/切到对话页时熄灯；已读签名存 `localStorage` 键 `dsh-steward.seenReplies.v1`。侧栏管家条目渲染 `.stw-side-unread`（8px 红点，`title`/`aria-label` 为「有新消息」）；`PanelIcon` 通过模块级 `iconUnread` 订阅同步宿主侧栏图标红点。新增 zh/en 文案 `unreadNew`。
4. **测试**：新增 `tests/chat-scroll-unread.test.mjs`（10 条）。`node --test "tests/*.test.mjs"`：**131 条，131 通过，0 失败**。`node tests/validate-preview.mjs`：**ALL OK**。`node --check dsh-steward/client.js` 通过。未做真实浏览器 DOM 验收；滚动与未读轮询依赖 `useEffect`，测试为 React stub/结构校验，需刷新面板后实测。

### v12（2026-12-17，0.3.9 模型调用修复 / 汇总活跃时间 / 总览图快捷打开）

反馈：汇总与生成提纲报 `cannot get property "llm" without inject`（走模型的都挂）；汇总要列活跃时间并用特殊样式突出状态与活跃时间；总览图位置要一键打开总览图与一键打开所在文件夹。
1. **模型调用**：根因是宿主 Cordis ctx 代理只放行 `inject` 声明的服务（插件 `inject` 仅 `tools` / `connection`），`outline.js` / `summary.js` 直接读 `ctx.llm` 抛 `cannot get property "llm" without inject`。新增 `resolveLlmService(ctx)`（`lib/outline.js`）：先 `ctx.get('llm')`，再 try/catch 读直接属性兼容单测桩；`summarizeOutlineWithModel`、`summarizeSessionsWithModel`、`generateOutline`（工具链共用）全走它；错误文案改为 `ctx.get("llm")`。新增测试用「读 `ctx.llm` 就抛 without inject」的 Proxy 模拟真实宿主。
2. **汇总状态 / 活跃时间**：`SUMMARY_COLUMNS` 改六列 `['会话','状态','活跃时间','大致情况','待拍板','待验收']`；新增 `summaryStatusLabel`、`formatActiveAt`；`buildSummaryMaterial` 带「最近活跃」；`summarizeSessionsWithModel` 每行补 `status` / `updatedAt`（来自会话行，不让模型编）；route `summary` 与 tools `steward_summary` 传 `updatedAt`。面板 `renderSummaryTable` 加状态列（中文徽标）与活跃时间列（`formatTime` + `activeHeat` 分档 hot/warm/cool/none，title 完整时间），行加 `.stw-tr-needs` / `.stw-tr-working` 按状态整行变色 + 左侧色条；新增 CSS `.stw-status-cell` / `.stw-activity` / `.stw-act-*` / `.stw-tr-*`。
3. **总览图一键打开**：`image.render` 成功后 `rememberOverview` 把 `{path,format,at}` 写入台账 `settings.lastOverview`；新增 op `overview.open`（`action: open|reveal`，可带 `path`，缺省用 `lastOverview` 或扫描总览目录最近文件），只允许总览目录内的文件（`steward/overview-denied`），不存在报 `steward/overview-missing`；`openHostTarget` 优先 `ctx.get('desktopFiles').open(...)`（`canOpen()` 为真时），不可用/被拒时退回 OS 命令（win `explorer.exe /select,"…"` / `cmd /d /c start "" "…"`、mac `open` / `open -R`、linux `xdg-open`）。客户端 `exportOverviewImage` 记 `overviewImageRef`，「更多」页新增「最近一次总览图」区：路径 + 「打开总览图」「打开所在文件夹」按钮（调 `overview.open`），未生成过显示提示不显示按钮。
4. **测试**：新增 `tests/llm-inject-overview-open.test.mjs`(8)、`tests/summary-activity-overview-ui.test.mjs`(5)；更新 `tests/session-summary.test.mjs`、`tests/summary-table-ui.test.mjs` 六列表头断言。`node --test "tests/*.test.mjs"`：**144 条，144 通过，0 失败**。`node tests/validate-preview.mjs`：**ALL OK**。`node --check` 覆盖 client.js / lib 下改动文件。未做真实浏览器验收；模型调用与总览图打开依赖宿主服务，刷新面板后实测。

### v13（2026-12-17，0.3.10 宿主侧栏红点 / 默认对话页 / 最近 20 轮 / 轮次索引随滚动）

反馈：总管家有新消息时 DSH 宿主左侧置顶插件栏图标没有红点；打开面板应默认显示总管家对话页；一次最多显示 20 轮不对，应默认显示最近 20 轮且滚到最上面可加载更多更早上下文；可点击定位的轮次索引固定死了不随滚轮移动。
1. **宿主侧栏红点**：0.3.8 把红点画在 `PanelIcon` 的 SVG 内且只有 `PanelApp` 挂载时才轮询，面板关着就不亮。0.3.10 改注册官方行尾槽位 `sidebar.panellist.trailing`（`id` 同面板 `steward`），新组件 `SidebarTrailing` 渲染 `aria-hidden` 的 8px 内联样式红点（无交互元素）；未读检查提为模块级 `refreshSidebarUnread()`（`snapshot` 取 `stewardId` → 比较行 `updatedAt` 去重 → `detail(sid, turns:1)` → `lastAssistantSignature` 比对，`baseline` 只记不亮、`unread` 亮、`none` 灭），由侧栏组件挂载即启动 `REFRESH_MS` 轮询（`document.hidden` 跳过、`visibilitychange` 补查），1 秒内去重；已读签名改模块级 `seenRepliesMap()` / `rememberSeenReply()` 与面板共用；`sidebarView` 记录面板是否正看总管家对话，正在看时不亮；`PanelIcon` 恢复纯图标，面板内列表红点保留。
2. **默认打开总管家对话页**：`tab` / `tabRef` 初始改 `chat`；快照到达时 `autoStewardSelection()` 判断「未自动选过 / 未选中 / 在对话页 / 快照有总管家」后自动 `selectSession(stewardId)`，用户手动选会话、切标签或返回列表后不再拉回。
3. **默认最近 20 轮 + 顶部加载更早**：`detailTurns` / `detailQueryRef` / `detailTurnsRef` 及 `selectSession` 的 `turns` 从 10 改 20；后端 `buildDetail` 的 `turns` 上限 20 → 500（`tools.js` 描述同步）；`loadMoreTurns` 每次 +20 不再受 20 上限限制，顶部渲染「加载更多之前的上下文」+「已显示 N / 共 M 轮」，删除底部按钮与「一次最多显示 20 轮」（`turnsMax`）；`chatOlderRef` 记旧高度与滚动位置，详情回来按高度差还原阅读位置。
4. **轮次索引随滚动**：新增纯函数 `activeTurnFromScroll(el, threshold)`（按 `[data-turn-key]` 元素相对容器顶部位置取当前最上面可见轮）；`onChatScroll` 更新 `activeTurn`（经 `activeTurnRef` 去重），`jumpToTurn` 同步 `activeTurnRef`；`activeTurn` 不在可见轮时默认高亮第一轮；`.stw-turn-rail` 无 sticky/fixed，保持随内容滚动。
5. **测试**：新增 `tests/sidebar-unread-default-chat.test.mjs`(11)；更新 `tests/tabs-chat-ui.test.mjs` 默认标签为对话。`node --test "tests/*.test.mjs"`：**155 条，155 通过，0 失败**。`node tests/validate-preview.mjs`：**ALL OK**。`node --check`：`client.js` / `lib/observe.js` / `lib/tools.js` 通过。测试为 React stub/结构校验，真实行为需刷新面板实测。

### v14（2026-12-17，0.3.11 提纲四节彩色标签）

反馈：总管家提纲的各个部分用不同颜色的标签作为开头（例如绿色的「目标」），方便一目了然，增大字体大小跟间距。
1. **提纲四节渲染**：`client.js` 新增 `OUTLINE_SECTION_DEFS`、`matchOutlineHeading`、`parseOutlineSections`，识别「目标 / 已完成 / 正在做 / 阻碍」四个节标题（兼容别名：已做、在做、正在进行、卡点、阻塞、目的；兼容 `**加粗**`、列表符号、`【】`），节标题之后的行归入该节正文。摘要页「总管家提纲」改为 `.stw-outline` 多节卡片：`.stw-outline-section-<key>` 左侧对应色边，开头 `.stw-outline-tag-<key>` 彩色圆角标签（目标绿 / 已完成蓝 / 正在做橙 / 阻碍红），正文 `.stw-outline-body` 16px / 行高 1.9，节间距 12px（旧版 14px / 1.7）；空节显示「暂无」；无节标题的旧提纲仍按原 `.stw-summary-outline-text` 纯文本显示。
2. **总览 HTML 同步**：`lib/overview.js` 新增 `matchOutlineSection` / `parseOutlineSections` / `outlineBodyHtml`，提纲改为 `.outline-sec` + `.outline-tag`（浅色/深色两套配色），旧格式原样 `<pre>` 兜底。
3. **提示词统一四节**：`lib/outline.js` 系统提示与素材要求、`lib/tools.js` 模型失败骨架提示都要求「目标：」「已完成：」「正在做：」「阻碍：」四节。新增 zh/en 文案 `outlineGoal` / `outlineDone` / `outlineDoing` / `outlineBlocked` / `outlineEmptySection`。
4. **预览**：`design/overview.html` 任务提纲示例改为四节彩色标签。
5. **测试**：新增 `tests/outline-sections-color.test.mjs`(5)。`node --test "tests/*.test.mjs"`：**160 条，160 通过，0 失败**。`node tests/validate-preview.mjs`：**ALL OK**。`node --check`：`client.js` / `lib/outline.js` / `lib/overview.js` / `lib/tools.js` 通过。未做真实浏览器验收，需刷新面板后实测。

### v15（2026-12-17，0.3.12 摘要页 UI 挤压修复）

反馈：同时生成汇总跟提纲之后，摘要页面出现 UI 的严重挤压，无法阅读（提纲四行文字叠在汇总表表头与行上）。
1. **根因**：`.stw-summary` 是固定高度的纵向 flex 滚动容器（`flex:1 1 auto; min-height:0; overflow-y:auto`），而 `.stw-summary-outline-block` 原本写的是 `flex:1 1 auto; min-height:0`，允许被压缩；0.3.11 四节提纲字号调大、内容变长后，提纲块被压到比内容还矮，正文向下溢出压住下方汇总表。
2. **修法**：新增 `.stw-summary>*{flex:0 0 auto;min-width:0}`，所有直接子块不许被压缩；`.stw-summary-outline-block` 改 `flex:0 0 auto; min-height:auto`；新增 `.stw-summary-block{flex:0 0 auto;min-width:0}`；`.stw-outline` / `.stw-outline-section` 补 `flex:0 0 auto`。滚动仍由 `.stw-summary` 负责。
3. **测试**：`tests/outline-sections-color.test.mjs` 新增 1 条（共 6 条），断言摘要页子块 `flex:0 0 auto`、提纲块不再有 `flex:1 1 auto` / `min-height:0`、表格容器横向可滚、提纲块在汇总表之前。`node --test "tests/*.test.mjs"`：**161 条，161 通过，0 失败**。`node tests/validate-preview.mjs`：**ALL OK**。`node --check dsh-steward/client.js` 通过。未做真实浏览器验收，需刷新面板后实测。

### v16（2026-12-17，0.3.13 提纲汇总默认自动生成）

反馈：提纲跟汇总改为默认自动每次有子对话完成任务都重新生成一遍；注意处理「正在汇总时另一个或多个子任务同时完成」的情况，按队列处理，直接丢弃前面的，按最新最后面加入的任务时刻的情况进行总结；设置里支持开关，关闭时回退为手动生成。
1. **自动生成调度器**：新增 `lib/autodigest.js`（`createAutoDigest` / `AUTO_DIGEST_DEBOUNCE_MS = 600`），`index.js` 在 `steward: auto-digest` effect 里监听宿主 `session/event` 的 `turn/end` 与 `subagent/end`。范围与自动通知一致：常用名单及其 `subagents.listDescendants` 子会话树；总管家自己的回合、总管家直接派出的子代理、不在常用范围的会话都不触发。触发后用 `generateOutline(ctx, stewardId)` 重生成总管家提纲（`generatedBy: 'auto'`）与 `generateSessionSummaries` 重生成常用会话汇总（`generatedBy: 'auto'`），都经 `ledger.mutate` 落库（`outline[stewardId]` 与 `digest.summary`），写 `auto-digest` 审计；失败只记 `logger.warn`，不影响宿主。
2. **队列语义**：`running` 期间只保留一个 `pending`（最新一条完成）；`schedule()` 直接覆盖 `pending` 并累计 `stats.coalesced`，不再排成 N 个待办；当前这轮结束后 `while (pending)` 按最新数据再跑一轮（最多再补一轮，期间继续覆盖）。600ms 防抖以最新一次完成重新计时（先 clearTimeout 再 setTimeout），把几乎同时完成的多个会话合并成一轮。每轮包含 1 次提纲模型调用 + 1 次汇总模型调用（按顶层常用会话数计 token；汇总素材每会话最多 1400 字、最近 6 轮，提纲读总管家最近 8 轮）。
3. **设置与落库**：`ledger.DEFAULT_SETTINGS.autoDigest = { enabled: true }`（保留 `outlineAuto` 兼容位）；`route.js` 新增 op `settings.autoDigest`（`{ enabled }`，写审计并返回新快照）；`summary` op 与自动生成都写 `digest.summary`，快照新增 `summary` 字段并在 `currentFingerprints` 加 `sm` 指纹、增量下发 `summary`。`client.js` 新增 `autoDigestEnabled`（读 `snapshot.settings.autoDigest.enabled !== false`，缺省开启）、`saveAutoDigest(enabled)`（用 ref 防重入，不占 state 槽位）、设置页「自动生成提纲与汇总」区块（有选中会话与空选中时都显示，只读禁用）、摘要页汇总表显示「自动生成 / 手动生成」来源并优先显示快照里落库的最新结果，自动开启时提示改为会自动重生成。
4. **并发保护与文案**：`log` 是异步的，`runOnce` 开始时记下提纲 `revision` 与汇总 `generatedAt`；写回前再核对——用户这期间手改并保存了提纲就跳过这次提纲写入（汇总照常），手动生成了汇总就跳过这次汇总写入；`disposed` 或开关已关闭时在途结果一律不落库、也不再补跑（`while` 循环退出前 `if (disposed) break`）。`outlineTitle` 中英文从「手动生成」改为「自动生成或手动生成」。
5. **测试**：新增 `tests/auto-digest.test.mjs`(10) 与 `tests/auto-digest-ui.test.mjs`(3)，`tests/helpers.mjs` 补 `autoDigest: { enabled: true }`。`node --test "tests/*.test.mjs"`：**174 条，174 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**；`node --check` 覆盖 `index.js` / `lib/autodigest.js` / `lib/ledger.js` / `lib/route.js` / `client.js`。未做真实浏览器验收，需刷新面板后实测。

### v17（2026-12-17，0.3.14 总管家改子会话模型）

反馈：总管家要能改其他子对话用的模型，且仅在用户指定时才执行。
1. **宿主契约（实测源码）**：`sessionController.selectModel` 走 `resolveAgent`，对 `origin === 'subagent'` 的会话返回 `session/agent-busy`（「owned by subagent routing」）——所以此前对子会话切模型必然失败。官方入口是 `subagents.selectModel(childId, selection, { kind: 'user' }, signal)`：先 `validateModelSelection`，记录选择后等持久化屏障，再返回 `{ selected }`；不改全局默认（`sessionController.selectModel` 才会 `agentDefaultModel.saveSelection`）。对应 Remote 是 `subagent.selectModel` / `selectModelByUser`，工具面是 `list_subagent_models` 与 `subagent` 的 provider/model 参数。
2. **实现**：`lib/observe.js` 新增 `readSessionOrigin(ctx, sessionId)`（活会话头 → `sessionQuery.observeSession` → `sessionController.list` 的 `origin`）与 `setSessionModel(ctx, sessionId, selection)`——子代理走 `subagents.selectModel(..., { kind: 'user' }, NO_ABORT_SIGNAL)`（`kind: 'subagent'`、提示不改全局默认），普通会话走 `sessionController.selectModel`（`kind: 'session'`、提示全局默认被顺带更新），缺服务时给出 `steward/subagent-unavailable` / `steward/session-unavailable` 可读原因。`buildRows` 行里带 `origin`。`route.js` 的 `model.set` 与 `tools.js` 的 `steward_model` `set` 都改走 `setSessionModel`，仍要求确认口令 / 确认弹窗；`tools.js` 描述与 `index.js` 系统提示补「只在用户明确要求时才调 set，不要主动改模型」。
3. **面板**：设置页选中子会话时模型区块与确认弹窗显示 `modelSubagentWarn`（「这是子代理会话：只改它自己的模型，不改全局默认」），普通会话仍用 `modelGlobalWarn`。
4. **测试**：新增 `tests/model-subagent.test.mjs`(7)。`node --test "tests/*.test.mjs"`：**181 条，181 通过，0 失败**；`node tests/validate-preview.mjs`：**ALL OK**；`node --check` 覆盖 `index.js` / `lib/observe.js` / `lib/route.js` / `lib/tools.js` / `client.js`。未做真机子代理切模型验证。
