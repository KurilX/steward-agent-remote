# 总管家 dsh-steward

> 把常用会话收进一张表：看状态、看原文、看要你拍板的事，随手发消息、切模型、存提纲。

一个 DSH 插件（Host 半 + 浏览器 Client 半）。它**不派活**——派活是协调者的事；它负责看住**已经在跑的会话**，并且能对它们动手。

## 为什么需要一个新的

协调者（`@wjj865-code/dsh-orchestrator`）解决的是「把一个大任务拆成子任务并跟踪」。但日常真正高频的需求是另一件事：

- 我手上有七八个会话在跑，**现在谁在动、谁在等我、谁挂了**？
- 某个会话**到底说了什么**，我不想一个个点进去翻。
- 有个会话卡在**一个提问**上等我回，我不想切过去。
- 这个会话的模型太贵了/太慢了，**换成另一个**。
- 人不在电脑前，**手机上能不能看一眼**。

这些协调者都不做。总管家专门做这些，并且**刻意只管「常用的那一小撮」**，不是一个全量会话管理器。

## 装与开

插件以 bundle 形式装进 profile，`cordis.patch.yml` 只做一件事：

```yaml
- insert:
    - id: steward
      name: '@local/dsh-steward'
```

当前版本适配 **DSH 0.3.0-rc.2**（`package.json` 的 `engines.dsh` 为 `^0.3.0-rc.2`；另外导出 `./client`、`./locale/*.json`、`./icon`）。

启用后左侧栏图标区出现「总管家」图标；主面板 `main` 槽位同样是这个面板。**侧栏图标、主面板、会话头部按钮都是 `client.js` 的 `apply` 通过 `ctx.slots.inject` + `ctx.slots.register` 注册的**，改客户端代码时别漏掉这三段。

> **注意**：面板能打开，但 `steward_*` 这 11 个工具**只对被设为总管家的那个会话可见**。没设之前，工具在全机器都不可见——这是设计，不是故障。

## 用法

### 1. 指定总管家（全局唯一）

```
steward_adopt({ session: "<你的会话 id>" })
```

不带参数返回「现在是谁」；`clear: true` 取消。设新的，旧的自动失效。

### 2. 把会话收进名单

两个来源，权限不同：

| 来源 | 怎么进 | 谁决定 |
|---|---|---|
| 手动加星 | 会话标题栏 ★，或面板顶部下拉框「加入常用」，或 `steward_watch { action:'add' }` | 你 |
| 助手建议 | 助手调 `steward_watch { action:'suggest' }` | **进建议池，你在面板点「加入」才进名单** |

建议池独立于名单，忽略（`suggest.dismiss`）就消失。这是刻意的：助手不能自己把会话塞进你的名单。

### 3. 看

`steward_overview` 或直接开面板。每张卡片：会话名 / 状态 / 模型 / 待处理数（提问、行动卡、队列）/ 提纲首行 / 最近活动。带了 agent 子会话的主会话卡片可以**整棵树展开/收起**，最深到多层，孤儿或找不到父节点的也会列出来。

状态只有五种：`working`（在跑）、`needs-you`（等你拍板）、`queued`（排队）、`idle`（空闲）、`cold`（休眠）。

**面板布局**：

- **窄屏（手机 / 小于 900px）**：单列。点卡片 → 详情占据整列，`← 返回总览` 回去；正文 14px 起，提示小字 12px 起，按钮和输入框最小高 40px（选项 44px）。
- **宽屏（≥ 900px）**：左列是常用会话列表，右栏是详情，两列各自滚动。
- **详情里**：轮次按 10 轮一页往后加载（最多 20 轮），可勾选是否显示工具调用；截断了会明说；挂起的提问（单选 / 多选 / 自定义答案）、行动卡、工具出错、子会话卡住都会列出来；下面是提纲编辑、给这个会话发消息（排队 / 插话）、切模型。
- **加载 / 失败 / 空**：首次读取显示「读取中…」；失败显示原因和「重试」；旧数据还在时刷新失败会保留旧数据并说明；名单为空有明确提示。每 5 秒刷新一次（页面在后台时不刷，回到前台会立刻补一次）。
- **二次确认**：行动卡执行、切模型、改总管家、移出常用、停止分享、生成分享链接都会弹确认层；写操作进行中按钮禁用，防重复。
- 侧栏图标入口与会话头部的 ★ / 总管家按钮仍在（`SessionActions`）。

### 4. 动

| 想做的事 | 工具 | 确认 |
|---|---|---|
| 读某会话最近几轮原文 + 工具调用 + 挂起项 | `steward_detail` | 只读 |
| 给某会话发消息（`queue` 排队 / `steer` 插话） | `steward_ask` | 直接执行 |
| 代答它挂着的提问 | `steward_answer` | 直接执行 |
| 执行它挂着的行动卡 | `steward_decide` | 直接执行 |
| 切模型 | `steward_model` | **二次确认口令** |
| 手机分享链接 | `steward_share` | **二次确认口令** |
| 设总管家 | `steward_adopt` | **二次确认口令** |
| 总览图 | `steward_image` | 只读 |

面板里这些操作的结果都会说清楚：答案提交的 `answered` / `stale` / `queued` / `refused` 各有对应提示，`queued` 保留草稿；行动卡只有 `accepted` / `settled` 算成功，`refused` / `failed` 显示原因；问队列或插话失败不清空已输入的文字；提纲生成期间你又改了文字，不会覆盖你的版本；保存失败保留草稿。

### 5. 提纲

提纲是**给人看的摘要**，不是自动摘要流水线：

```
steward_outline({ action:'generate' })  → 返回最近几轮原文素材
（总管家自己读素材、写好提纲文本）
steward_outline({ action:'save', outline:'…', turnsCovered:N })
```

默认**手动按需生成**，避免每轮烧上下文。第一版预留了 `outlineAuto` 的接口位但不启用。

## 手机上怎么看

面板顶部「生成分享链接」→ 先选**手机上的权限**（只读 `view` / 可写 `write`）和**有效期**（30 分钟、2 小时、12 小时、24 小时、7 天，或自定义 1–10080 的整数分钟）→ 再在确认层点「确认生成链接」。真正创建只发生在最后一次确认之后。

生成流程（`lib/share.js`，面板与 `steward_share` 工具共用同一条路径）：

1. 读实时能力目录，找出 `steward/call` 所在的分组名（找不到再退回 `steward`）。
2. `testRelay()` 自检；明确返回 `ok:false` 就**不创建链接**，返回 `steward/relay-down` 并说明原因。自检自身抛异常不阻断创建，但会记进 warnings。
3. `create({ sessionId: 总管家, accessMode:'open', ttlMinutes, sessionMode })`。
4. `addSessions` 把总管家以外的常用会话也挂进去；失败记 warning。
5. `setCapabilities({ shareId, viewerPluginAccess:'custom', viewerPlugins:[{ plugin, mode:'all' }] })`，给手机 viewer 授权 `steward/call`。失败仍然保留链接，但返回 `capabilities.ok:false` 并在面板上用警告色明确写出。

**部分失败不吞**：面板结果区会列出 warnings 和 `capabilities.error`，提示条也变成警告色；没拿到链接时会明说「服务端没有返回分享链接」，不会显示一个空链接。已有链接列表里每条都能看二维码或停止分享（停止也二次确认）。

- 默认 `view`（只读）；要能发消息、答题必须显式选 `write`。
- 默认 12 小时有效，随时可停；一个链接覆盖「总览 + 点开看各会话详情」。
- 二维码只有在服务端返回的是干净 `<svg>` 时才内嵌显示；否则退回「显示二维码」按钮，再不行就只给链接文字。拿到链接或二维码的人可以按所选权限操作面板，只发给信得过的人。

### 数据面：为什么手机也能用

客户端 `call(op, body)` **优先走 Typert Remote `@local/dsh-steward#steward/call`**（`lib/remote.js` 在 `ctx.provide('steward', svc)` 后向 `typert.register` 注册严格 descriptor，方法 `call({op, body})`，失败抛 `isDSHRemoteError` + `code`）。桌面端 owner 也走同一条；只有拿不到 `connection` 时才退回 owner-only 的 `POST /api/steward`。手机 Liveshare viewer 拿不到 owner route，靠的就是这条 Remote + 上面的 `setCapabilities` 授权。

注册诊断写在 `$DSH_HOME/state/dsh-steward/remote-status.json`（`at` / `provide` / `register` / `visible` / `catalog`），可用于确认 `steward/call` 是否进了 shareable catalog。**授权与注册本身不等于端到端验证**：viewer 是否渲染插件槽位、扫码后的实际交互仍取决于 Liveshare viewer 的实装，需真实分享后在手机上确认。

## 数据

| 什么 | 在哪 |
|---|---|
| 名单 / 建议池 / 总管家 id / 提纲 / 审计 | `$DSH_HOME/state/dsh-steward/ledger.json` |
| Remote 注册诊断 | `$DSH_HOME/state/dsh-steward/remote-status.json` |
| 总览图导出 | `$DSH_HOME/state/dsh-steward/overview/` |
| 会话内容 | **不复制、不缓存**，每次直读宿主 |
| 插件配置 | 不写 profile 的 `cordis.patch.yml`；本插件无必填配置 |

关掉插件：入口与工具消失，台账保留，会话本身毫发无损。

## 已知边界

- **别的会话里挂着的系统批准（批准/拒绝类）读不到也代不了**：宿主没有跨会话读这类内容的接口。能代的是 `ask_user_question` 提问与行动卡。
- **往休眠会话发消息会唤醒它**，可能立刻开新回合。
- **提纲生成消耗总管家自身上下文**，所以默认手动。
- 状态来自会话元数据，最多有一轮刷新的滞后（面板每 5 秒刷新一次）。
- **手机上的面板**依赖 Liveshare viewer 是否加载同一份 `client.js` 并渲染插件槽位；这需要真实分享后在手机端确认，本仓库的自动化只做到协议/注册与客户端逻辑的 stub 验证，不等于端到端验收。
- **轮次**一次最多读 20 轮（每页 +10）；更早的内容不在面板里显示。
- **总览图**：宿主没有 `officeKit.renderImages` 时只能生成 HTML，面板会用警告色说明这是降级，不冒充 PNG。
- **面板「打开会话」**需要宿主提供 `uiWorkspace.openSession`；手机端通常没有，按钮会禁用并说明。

## 文件

```
index.js            Host 入口：注册工具面、面板路由、Typert Remote、系统提示段
client.js           浏览器半：主面板（总览/详情/写操作/分享）+ 侧栏图标 + 会话标题栏按钮
lib/ledger.js       台账（原子读改写 + 审计）
lib/tools.js        11 个工具
lib/route.js        面板 op 分发（Typert Remote 与 POST /api/steward 共用）
lib/remote.js       Typert Remote 注册（steward/call）+ 注册诊断
lib/share.js        分享创建唯一路径（relay 自检 → create → addSessions → setCapabilities，带 warnings）
lib/observe.js      跨会话观察（列表/详情/挂起项）
lib/act.js          跨会话写（发消息/代答/按键）
lib/overview.js     总览渲染（DOCX → PNG，失败降级 HTML）
lib/qr.js           二维码
lib/outline.js      提纲
lib/confirm.js      二次确认令牌
locale/{zh,en}.json 插件元信息（详情页标题与说明）
docs/DETAIL.md      插件详情页正文
```
