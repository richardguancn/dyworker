# 架构与数据图

本目录保存 DYWorker 的架构图、任务生命周期图与发版数据图（均包含 HTML/SVG 源文件与 2x 渲染 PNG）。

| 文件 | 内容 | 依据来源 |
| --- | --- | --- |
| [`01_architecture.png`](01_architecture.png) | 六类入口汇入 `AgentService` 的分层架构 | `electron/preload.cjs`, `electron/webview-preload.cjs`, `electron/main.mts`, `electron/host/context.mts`, `electron/host/services/agent.mts`, `electron/host/services/runtime-domains.mts`, `electron/host/services/dsh-runtime.mts`, `electron/agent.mts`, `electron/desktop/automation-runtime.mts`, `electron/desktop/channel-runtime.mts`, `electron/plugin-authoring.mts`, `electron/host/dsh-runtime/child-entry.mts` |
| [`02_task-lifecycle.png`](02_task-lifecycle.png) | 工具调用风险分类、审批路由、审计与循环保护流程 | `electron/risk.mts`, `electron/agent/permissions.mts`, `electron/approval-policy.mts`, `electron/agent/decision-client.mts`, `electron/agent/review.mts`, `electron/command-protection.mts`, `electron/audit.mts`, `electron/agent-loop-guard.mts`, `electron/agent.mts`, `electron/goal.mts` |
| [`03_release-timeline.png`](03_release-timeline.png) | 13 个版本发布节奏与单版本安装包下载量 | GitHub Releases API (`repos/richardguancn/dyworker/releases`) |
| [`04_downloads-by-platform.png`](04_downloads-by-platform.png) | 按平台汇总的安装包累计下载量（不含 `.blockmap` 与 `latest*.yml`） | GitHub Releases API (`repos/richardguancn/dyworker/releases`) |

> 说明：`03_release-timeline.png` 与 `04_downloads-by-platform.png` 为 **2026-12-26** 的数据快照（共 13 个版本、474 次安装包下载），不会自动更新。

## 重新渲染

在本目录执行以下命令可从对应 HTML 源文件重新生成 2x PNG（`01`、`02` 高度 `<H>` 为 `640`，`03` 为 `460`，`04` 为 `360`）：

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --force-device-scale-factor=2 --hide-scrollbars --window-size=960,<H> --screenshot=<name>.png file://$PWD/<name>.html
```
