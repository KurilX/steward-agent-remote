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
