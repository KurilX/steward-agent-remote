# 变更记录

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
