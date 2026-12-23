# 总管家：三套界面选型

这是正式接线之前的**交互样机**，仅使用虚构数据。生产配置、会话、飞书及权限不变。分支基于 6031d83，不默认替换列表、设置或更多页。

- A 巡航台：按状态/功能分组，卡片原位展开。
- B 工作手册：目录 + 单项阅读；窄槽下自动改上下布局。
- C 指令索引：搜索 + 状态筛选 + 紧凑的可展开行。

直接双击 **Steward-Panel-Review.html**：三套交互、明暗模式、宽度选择、三张真实 DSH 截图在一个离线文件中。不联网，无个人数据，无存储副作用。每次重新打开即还原示例。三套候选只作为离线设计档案，不会出现在正式插件中。

修改 `studio.js` 和 `studio.css` 后执行 `node design/panel-studio/build.mjs`。只生成离线样机，不修改插件入口。固定资料 `evidence/` 只记录使用本机 DSH 隔离 web profile 和虚构会话完成的验收，资料与实装不对应时应先重新采集（不要复制或公开真实资料）。更新报告运行 `node design/panel-studio/report.mjs`。

## 正式宿主验收
在临时的 DSH_HOME 内启动本机官方 web profile，以本地包安装总管家，核对安装的 client.js 与此分支 SHA256 相同；只监听 127.0.0.1 并使用 --no-open。不要用生产资料目录。普通浏览器的独立静态页不能替代此项。check-host.cjs 是旧选型版本的验收脚本，现行正式版使用 check-cruise-host.cjs。设置 STUDIO_TEST_URL 为隔离实例临时登录 URL（不要记录在仓库）；STUDIO_PLAYWRIGHT 为 Playwright 安装位置，如需保存图片再设置 STUDIO_TEST_OUTPUT 为已有目录。运行 `node design/panel-studio/check-host.cjs`。测试不使用真实凭证、不请求模型、不收发飞书。

## 已选定：巡航排版 + 指令索引蓝紫

正式「列表 / 设置 / 更多」使用巡航布局和蓝紫色。列表同时保留按标签入口、原会话菜单、子会话和资料展开。按状态不重写实际状态：待问题或批准归到需你处理；运行、待排队；空闲、尚未启动；无法判断独立显示。搜索只用本地已加载的简短元信息。全局设置和当前会话设置分开。更多的兜底、诊断、飞书、共享、常用管理调用依旧是原先的权限和流程。

运行 `check-cruise-host.cjs` 需要、且只能使用隔离测试 DSH 的回环 URL。额外设 `STUDIO_LEDGER` 为该测试资料下的插件设置文件、`STUDIO_TEST_OUTPUT` 为已创建输出目录；脚本会在该测试档案里移动再还原虚构标签、切换再还原测试巡查设置。勿指向正式 DSH。截图确认后执行 `node design/panel-studio/render-cruise-review.mjs <验收目录> <输出 HTML>`。三方向样机保留为离线档案；正式入口只显示选定蓝紫巡航界面。

结项模型实测需另在隔离资料安装 `fixture-provider/`，提供一个很长的合成目录项，并拒绝任何推理调用。脚本从真实宿主 UI 选择它，核对台账保存及刷新保留，再清成默认并验证未修改其他生成设置。不要将测试 provider 安装到实际使用的 DSH profile。
## 正式六页验收
`check-canonical-host.cjs` 仅接受代表合成会话的隔离测试台账，依赖 `fixture-ui/` 的假转录及拒绝其他请求的 prompt 适配器，禁止在真实配置中运行。设置 `STUDIO_TEST_HOME` 为该测试资料，另设 `STUDIO_TEST_URL`、`STUDIO_TEST_OUTPUT`（可选）与现有 Playwright 路径。覆盖六页、双色、折叠与弹层，正式六页均不渲染派发或创建助手按钮；旧历史或显式助手申请仍走 /tasks 和 /helper。旧版截图/对照档案皆离线。