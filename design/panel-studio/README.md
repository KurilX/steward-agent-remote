# 总管家：三套界面选型

这是正式接线之前的**交互样机**，仅使用虚构数据。生产配置、会话、飞书及权限不变。分支基于 6031d83，不默认替换列表、设置或更多页。

- A 巡航台：按状态/功能分组，卡片原位展开。
- B 工作手册：目录 + 单项阅读；窄槽下自动改上下布局。
- C 指令索引：搜索 + 状态筛选 + 紧凑的可展开行。

直接双击 **Steward-Panel-Review.html**：三套交互、明暗模式、宽度选择、三张真实 DSH 截图在一个离线文件中。不联网，无个人数据，无存储副作用。每次重新打开即还原示例。宿主安装分支后可在「总管家 → 界面选型 · 三套预览」进入完全相同的组件。

修改 `studio.js` 和 `studio.css` 后执行 `node design/panel-studio/build.mjs`。生成代码进入 DSH 的单文件客户端入口及基础离线样机。固定资料 `evidence/` 只记录使用本机 DSH 隔离 web profile 和虚构会话完成的验收，资料与实装不对应时应先重新采集（不要复制或公开真实资料）。更新报告运行 `node design/panel-studio/report.mjs`。

## 正式宿主验收
在临时的 DSH_HOME 内启动本机官方 web profile，以本地包安装总管家，核对安装的 client.js 与此分支 SHA256 相同；只监听 127.0.0.1 并使用 --no-open。不要用生产资料目录。普通浏览器的独立静态页不能替代此项。设置 STUDIO_TEST_URL 为隔离实例临时登录 URL（不要记录在仓库）；STUDIO_PLAYWRIGHT 为 Playwright 安装位置，如需保存图片再设置 STUDIO_TEST_OUTPUT 为已有目录。运行 `node design/panel-studio/check-host.cjs`。测试不使用真实凭证、不请求模型、不收发飞书。
