# steward-agent-remote

DSH（DeepSeek Harness）插件 **总管家 / dsh-steward** 的工作成果仓库：现有实现代码、文档、设计预览与红灯基准测试。

## 目录

| 路径 | 内容 |
|---|---|
| `dsh-steward/` | 插件实现（Host 半 `index.js` + `lib/`，Client 半 `client.js`），含 README / CHANGELOG / docs/DETAIL.md / locale / icon / cordis.patch.yml |
| `design/` | 0.3 静态设计预览（桌面 A/B/C、手机、PC viewer、总览独立页面），纯本地 HTML/CSS/JS，不连接服务 |
| `tasks/` | `prd-steward-0.3.md`（PRD）与 `tdd-steward-0.3.md`（TDD 计划与红灯基准记录） |
| `tests/` | 0.3 契约红灯基准（`node --test "tests/*.test.mjs"`）与预览结构校验脚本 |

## 当前状态

- 插件实现版本：**0.2.1**（适配 DSH 0.3.0-rc.2）。
- 0.3 的 PRD / TDD / 测试 / 设计预览已完成；测试是**预期红灯基准**，其中大量用例在当前实现上失败，代表待实现目标，不是实现回归。最近一次运行：`node --test "tests/*.test.mjs"` 共 40 条，8 通过、32 失败。
- 预览页只保证结构与脚本语法正确（`node tests/validate-preview.mjs` → ALL OK），**未做真实浏览器视觉/交互验收**，也未做手机 Liveshare viewer 端到端验证。

## 本地校验

```bash
node --test "tests/*.test.mjs"   # 红灯基准（预期有失败）
node tests/validate-preview.mjs  # 预览页结构校验（预期 ALL OK）
```

## 安全说明

仓库只提交上述四个目录的源码、文档、预览与测试；本地临时目录、历史会话记录、个人配置与凭据均不纳入版本控制（见 `.gitignore`）。提交前已扫描常见凭据模式与宿主会话标识，并将示例中的真实会话标识替换为演示值。
