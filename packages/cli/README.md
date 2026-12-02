# `@dyworker/cli` (`dyw`)

DYWorker 无头命令行工具（`dyw`），面向本地终端、自动化脚本、CI/CD 流水线以及无图形界面的服务器常驻运行，与桌面端共享任务引擎、长期记忆、常驻规则、定时计划、会话存档与安全审计体系。CLI 可使用自己保存或安装的技能，也会发现当前工作区的技能。公文起草、会议纪要等内置办公模板和精选插件包由桌面端提供。

## 环境要求

- Node.js `>= 22.18`
- 办公文档导出/高级提取可选依赖 `python3`

## 快速开始

```bash
# 1. 保存 CLI 独立凭据（终端交互输入隐藏回显，0600 权限落盘，绝不改写桌面端 settings.json）
dyw auth login
# 或非交互传入：
dyw auth login --api-key "$DEEPSEEK_API_KEY" --base-url "https://api.deepseek.com" --model "deepseek-chat"

# 2. 检查环境与模型列表
dyw doctor --probe
dyw models --remote

# 3. 交互式终端会话（支持 Esc 中断、输入历史持久化、/edit、/image、/cost、/review、/rewind 等）
dyw

# 4. 非交互单次执行（支持管道、@引用、图片输入、Schema 校验与文件落盘）
dyw -p "汇总 @report.md 的核心结论并给出建议" -o summary.md
dyw -p "分析这张截图里的报错" -i screenshot.png
cat notes.txt | dyw exec "提取关键字段" --output-schema schema.json --output-format json
```

## 环境变量与配置优先级

优先级从高到低：**`CLI 参数 > 环境变量 > cli-credentials.json / cli-config.json > 桌面端只读 settings.json`**

| 环境变量 | 说明 |
| --- | --- |
| `DYWORKER_API_KEY` | 模型 API Key（回退 `OPENAI_API_KEY`、`DEEPSEEK_API_KEY`） |
| `DYWORKER_BASE_URL` | 模型服务地址（回退 `OPENAI_BASE_URL`） |
| `DYWORKER_MODEL` | 模型名称 |
| `DYWORKER_PROFILE` | 使用桌面或 CLI 中已保存的档案名/ID |
| `DYWORKER_REASONING_EFFORT` | 推理强度（`low` \| `medium` \| `high`） |
| `DYWORKER_APPROVAL_MODE` | `interactive` \| `reviewer` \| `auto` \| `full-access` \| `deny-changes` |
| `DYWORKER_RUNTIME` | `native` \| `dsh` |
| `DYWORKER_HOME` / `DYWORKER_USER_DATA_DIR` | 覆盖默认数据目录（默认自动复用桌面版 `userData`） |
| `DYWORKER_SERVE_TOKEN` | `dyw serve` 的 Bearer 鉴权令牌 |
| `DYWORKER_WEBHOOK_SECRET` | `dyw serve` Webhook HMAC-SHA256 签名密钥 |
| `DYWORKER_CORS_ORIGIN` | `dyw serve` CORS 允许源（默认 `*`） |
| `DYWORKER_ALLOW_PRIVATE_WEBHOOKS` | 设为 `1` 时允许 Webhook 回调内网地址（默认拦截 SSRF） |
| `DYWORKER_FEISHU_APP_ID` / `DYWORKER_FEISHU_APP_SECRET` | 无头飞书机器人凭据 |
| `DYWORKER_QQ_APP_ID` / `DYWORKER_QQ_APP_SECRET` | 无头 QQ 机器人凭据 |
| `DYWORKER_WECHAT_TOKEN` / `DYWORKER_WECHAT_USER_ID` | 无头微信 ClawBot 凭据 |
| `DYWORKER_COMPUTER_USE` / `DYWORKER_COMPUTER_USE_DIR` | 设为 `1` 时启用本机桌面应用操作（Computer Use），或覆盖 `open-computer-use` 二进制目录 |
| `DYWORKER_NO_COLOR` / `NO_COLOR` | 禁用终端彩色输出 |

## 主要命令

- **会话内命令**：运行 `dyw` 后，输入 `/` 即可打开菜单，继续输入可筛选。用 `↑` / `↓` 选择、`Tab` 补全、`Enter` 确认、`Esc` 收起。直接输入完整命令也可以执行。单独输入 `/` 后回车可查看完整列表。
- **粘贴长文本**：直接粘贴多行日志、代码或长段落，输入框会显示行数。可以在前后补写说明，按回车一起发送。把光标放在粘贴标记后按退格，可移除整段。终端不支持粘贴识别时可用 `/edit`，或用独占一行的 `"""` 开始和结束多行输入。
- **粘贴图片**：复制截图后，在会话输入框按 `Ctrl+V`，终端拦截该按键时可试 `Alt+V`。出现 `[图片 #1]` 后可继续输入文字或粘贴更多图片。回车一起发送，标记后按退格移除该图。Linux 桌面使用 `wl-paste` 或 `xclip` 读取剪贴板。通过 SSH 连接远端时，可用 `/image <路径>` 附加远端的图片文件。
- **引用资料**：在消息中输入 `@`，按会话标题或路径筛选，用 `↑` / `↓` 选择、`Tab` 或 `Enter` 插入。输入 `@docs/` 可以继续筛选目录下的条目。也可以在交互模式或 `-p` 中直接写 `@session:<会话ID>`、`@README.md`、`@docs/` 或 `@"带 空格的路径.txt"`。发送时会附上会话最近的消息、文本文件内容或目录的一级条目清单。
- **执行与会话**：`dyw`、`dyw -p "<目标>"`、`dyw exec "<目标>"`、`dyw -c`（续接上次会话）、`dyw -r [id]`（列表选择或恢复指定会话）；附加 `--computer-use` 或配置 `dyw config set computerUse true` 可开启本机桌面应用操作能力
- **凭据、模型与诊断**：`dyw auth login|status|logout|channel <qq|feishu|wechat|remove>`、`dyw config list|get|set|unset|path`、`dyw models [--remote]`、`dyw doctor [--probe]`
- **资产与治理**：
  - `dyw sessions list|show|export|search|delete`
  - `dyw skill list|show|run|search|install|enable|disable|remove`
  - `dyw memory list|add|search|lint|consolidate|remove`
  - `dyw mcp list|add|remove|enable|disable|test`
  - `dyw rules`、`dyw hooks`、`dyw schedule`（含 `trigger` 独立同步执行）、`dyw plugin`、`dyw audit`
- **Shell 自动补全与自检更新**：`dyw completion bash|zsh|fish`、`dyw upgrade [--registry <url>]`
- **REPL 进阶快捷键与命令**：输入历史持久化至 `cli-history`（`0600`）、单按 `Esc` 中断生成、`/edit` 唤起 `$VISUAL`/`$EDITOR`、`/image` 发图、`/cost` 统计消耗、`/review` Git Diff 审查、`/rewind` 回退对话轮次
- **服务器常驻 API**：`dyw serve --host 127.0.0.1 --port 4318 --token <secret> [--webhook-secret <s>] [--cors-origin <origin>] [--scheduler] [--channels]`
  - 原生任务接口：`/v1/runs`（支持 `webhookUrl` 回调、HMAC 签名、SSRF 校验、`outputSchema`、`disallowedTools`、`addDirs` 与记录持久化）、`/v1/inbox`
  - OpenAI 兼容接口：`GET /v1/models`、`POST /v1/chat/completions`（支持非流式、SSE 流式、`system` 指令与多轮消息历史）
- **stdio MCP Server**：`dyw mcp-serve`

## 服务器部署模板

仓库自带 Docker 与 Linux `systemd` 部署模板：
- [deploy/Dockerfile](deploy/Dockerfile)
- [deploy/dyw-serve.service](deploy/dyw-serve.service)
