# Steward for DSH

[简体中文](README.md) · **English** · [日本語](README.ja.md)

Steward (`@local/dsh-steward`) is a session-management plugin for DeepSeek Harness (DSH). Bring frequently used sessions into one workspace, track progress, answer pending questions, and review summaries. Use Feishu or Liveshare to check in from your phone.

Ordinary owner-panel and bound Feishu DM messages go to the steward's original conversation without automatic delegation. Explicit session targeting and scoped read-only investigations still work. Use `/tasks` for dispatch receipts or `/helper <absolute workspace path>` to request helper creation, which requires confirmation. For more elaborate workflows, use `dsh-orchestrator`.

Send `/reports send me the latest acceptance report` in the bound Feishu DM; describe an existing report rather than specifying a file path. The original `/report relative/path.md | task` form still works.

For task-bound report attachments and API-only supervisor model recovery, see the [delivery and fallback guide (Chinese)](dsh-steward/docs/REPORTS-AND-RECOVERY.md).

In the local owner's **Settings → Generation models → Task completion summary** (任务完成总结), choose a dedicated model or reset it to follow the steward. Dedicated reports use excerpts from the completed turn, appear on the timeline and in the bound Feishu DM without creating a new steward chat turn, and do not change chat, patrol or cross-session summary models. Failure is shown with an excerpt; the task is not retried.

> The repository root follows `main`. Pinning `#v0.8.0` stays on that release and does not include later routing and UI fixes. The live plugin uses the selected blue-violet Cruise design by default; There are no helper management buttons in that UI; explicit `/tasks` and `/helper <workspace>` commands still work.

## Quick start

**Compatibility:** The repository declares `^0.3.0-rc.2 || ^0.4.0-rc.2` for DSH. See the [bundle manifest](package.json).

1. In DSH, open **Plugins → Add plugin** and enter:

   ```text
   github:KurilX/steward-agent-remote
   ```

2. Install and enable `@local/dsh-steward`, then open the Steward panel (「总管家」).
3. Set one session as Steward and add the sessions you want to follow to Favorites (「常用」). Use tags to group sessions or pin important ones.
4. For phone access, pair the Feishu bot under **More → Feishu bot** (「更多 → 飞书机器人」), or create an expiring Liveshare link.

Installation uses the repository root; no subdirectory is required. You can also use the [GitHub repository URL](https://github.com/KurilX/steward-agent-remote), or append `#<full-commit-hash>` to pin a revision. The legacy source `github:KurilX/steward-agent-remote#path:/dsh-steward` still works.

## Features

| Feature | What it does |
| --- | --- |
| Session workspace | Track working, needs-attention, queued, idle, and cold sessions. Group or pin sessions and inspect transcripts, unread indicators, and child sessions. |
| Summaries and outlines | See goals, progress, and blockers by project. Generate cross-session summaries, with separate model choices for timelines, outlines, and summaries. |
| Pending questions and tasks | Review unanswered questions, to-dos, and items awaiting acceptance. Human answers and automated decisions are logged separately. |
| Scheduling and intervention | Schedule one-off work, message a favorite session immediately, review the work timeline, and switch session models when needed. |
| Phone access | Use interactive Feishu cards, or create expiring read-only or writable Liveshare links. |

### Scheduled checks and reviews

Scheduled check notifications default to exceptions only. Normal results stay in the timeline; unknown results are not treated as healthy. Switch to all notifications if you want to hear from every run. A summary adds a review only for a delivered artifact with an explicit manual check. The same artifact version is listed once per session. In the local review panel, preview legacy summary-generated entries, select which to archive, or restore archived entries. Manually added reviews are excluded.

### Timeout-based decisions

In the panel, open **Steward decisions → Automatic decisions** (「管家决策 → 自动拍板」). Set preferences and a wait time of `1–10080` minutes, then save with the feature enabled or disabled. The default wait is `60` minutes, and **automatic decisions are off by default**.

Each pending question has its own timer, starting when Steward first sees it. A timeout does not grant approval. Steward can choose only eligible, reversible local preferences when it can record a clean Git baseline. Actions that require human approval still wait, and a question already answered by a person is not submitted again. The audit records the selected options, rationale, time, and pre-decision Git commit. That commit is a rollback baseline, not a newly created commit, and it cannot recall a reply that was already sent.

### Feishu workspace

Once paired, send the bot one of these commands in a direct message. The command keywords are in Chinese regardless of the README language.

| Command | Action |
| --- | --- |
| `面板` / `列表` | Open the workspace or list favorite sessions. |
| `待答` | View pending questions. |
| `看 1` / `看 会话名` | Read recent messages from a session. Numbers refer to the current list. |
| `汇总` / `强制汇总` | View or refresh the summary. |

The front page emphasizes pending questions, Steward and favorite sessions, and summaries. Dispatch remains under **More actions and sessions** (「更多操作与会话」). Plain-language messages can also be forwarded to Steward. Interactive cards require the corresponding Feishu events, such as `card.action.trigger`. Persistent bot menus and image uploads require separate setup.

**Not receiving messages?** Outbound sends use HTTP, while inbound events use WebSocket. A successful outgoing message does not prove that the event connection is up. Check the connection and event subscriptions separately. See the [operator guide](dsh-steward/README.md) for menus and image permissions.

## Data and permissions

- The ledger and settings are stored locally at `$DSH_HOME/state/dsh-steward/ledger.json`. Transcripts are read from the host on demand. Review diagnostic exports before sharing; they may contain conversation content and runtime records.
- The Feishu App Secret is stored through the host credential service, with a local file as a fallback. Keep credential files, diagnostic exports, and access links out of version control.
- Feishu responds only to the paired operator. Steward tools are limited to managed sessions. Adding favorites, switching models, and creating shares follow the plugin's confirmation flow. If you choose a different model provider for generation, the excerpts needed for the request go to that provider.

## Development and checks

Run these commands from the repository root with Node.js:

```bash
node --test "tests/*.test.mjs"
node tests/validate-preview.mjs
```

| Path | Contents |
| --- | --- |
| [`dsh-steward/`](dsh-steward/) | Host entry point, web panel, and feature modules. |
| [`design/`](design/) | Desktop and mobile previews and an interactive prototype. Open `design/index.html` after cloning. |
| [`tests/`](tests/) | Contract, behavior, and UI regression tests. |

More resources (in Chinese): [Operator guide](dsh-steward/README.md) · [Technical details](dsh-steward/docs/DETAIL.md) · [Changelog](dsh-steward/CHANGELOG.md).
