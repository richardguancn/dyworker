# `@dyworker/cli` (`dyw`)

[微信、QQ、飞书绑定与安全边界](#042微信qq飞书私聊) · [Linux 后台常驻](#linux-常驻部署)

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
| `DYWORKER_COMPUTER_USE` / `DYWORKER_COMPUTER_USE_DIR` | 设为 `1` 时启用本机桌面应用操作（Computer Use），或覆盖 `@trycua/cua-driver` 驱动目录 |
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

## 0.4.2：微信、QQ、飞书私聊

**升级注意**：旧版 `serve --channels` 的聊天任务、文件、审批、群聊入口不再接收消息。旧桌面配置、会话和本地记忆不会自动导入新渠道。新服务只使用 CLI 凭据或明确设置的渠道环境变量；默认不运行。独立的 HTTP API 仍可操作工作区，不要把它或它的令牌交给聊天平台。

### 配置、启动与绑定

所有命令要使用同一个系统用户和 `DYWORKER_HOME`。每个渠道只能配一个机器人和一个私聊身份。先选需要的渠道配置即可，不用把三个都配好。

```bash
# 在自己的交互终端执行，不要把密钥写到命令行或聊天里
dyw auth channel wechat --qr     # 微信 ClawBot：扫码后在手机上确认
dyw auth channel qq              # 输入 QQ 机器人 App ID / App Secret
dyw auth channel feishu          # 输入飞书应用 App ID / App Secret
dyw channel status               # 显示 CLI 凭据和配对状态，不代表平台在线
dyw channel run                  # 仅出站连接，无 HTTP 监听；前台用 Ctrl+C 退出
```

另开同一机器的终端，示例以飞书为例：

1. 执行 `dyw channel bind feishu`，在 5 分钟内将输出的 `/bind …` 私聊发送给该机器人。不要转发或发到群里。
2. 机器人只回复一次回执。**只执行本人在目标机器人私聊中收到的** `dyw channel confirm feishu …`，不要代别人确认。过期或发错时重新执行 bind，旧码立即失效。绑定码和回执只存摘要。
3. 私聊发送 `/status`，收到版本和在线状态即表明收发成功。微信、QQ 分别替换为 `wechat`、`qq`。
4. 丢失设备、账号异常或换机器人时，在可信终端执行 `dyw channel unbind feishu`，立即撤销绑定、废弃待确认码并清除该渠道记忆。需要停用时还要移除环境变量、执行 `dyw auth channel remove feishu` 并重启服务。不要只删除凭据后又恢复；凭据本身不是配对记录。轮换凭据后重新解绑、启动并配对。

平台条件：

- [微信 ClawBot / iLink](https://github.com/Tencent/openclaw-weixin)：复用项目已有的第三方 `weixin-clawbot` SDK，需安装可选依赖及支持该流程的账号。只接受 `https://ilinkai.weixin.qq.com`，不读取微信客户端或其他程序凭据；暂不支持跳转其他主机、需要二次验证码等扫码分支。另可使用已授权的 `DYWORKER_WECHAT_TOKEN` 和 `DYWORKER_WECHAT_USER_ID`。微信账号可用性与第三方接入权限以平台为准；不是企业微信。
- [QQ 开放平台](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html)：为机器人开通 WebSocket 事件和 C2C 收发，使用有权限的测试账号；不处理群消息、频道私信或 Webhook。
- [飞书开放平台](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive)：启用机器人，选择长连接，订阅 `im.message.receive_v1`，开通接收单聊和回复消息所需权限，发布到相应可见范围。仅处理 `p2p` 文本。
- 机器人应专用，不要同时在桌面或其他实例中连接同一账号。连接故障看服务日志的渠道状态；网络断线由适配器重连，凭据过期需本人重新授权并重启。

### 可以远程做什么

| 私聊输入 | 作用 |
| --- | --- |
| `/status` | 查询此 CLI 的版本与在线状态 |
| `/remember 周报格式是三段式` | 仅在当前绑定下记住一条普通文本 |
| `/recall 周报` | 检索最近 5 条匹配记忆；省略关键词则列最近 5 条 |
| `/forget 1` | 按编号删除一条自己的记忆 |
| `/ask 把这段话精简一下：……` | 可选的单轮纯文本问答。默认关闭，不使用本地 Agent、记忆或工具 |

私聊记忆保存在 `$DYWORKER_HOME/cli-private/channels.sqlite`，与本地 `dyw memory add|list|search|remove`、桌面记忆互相隔离，重启保留。每个绑定最多 100 条，每条 300 字。目录/数据库在 Unix 上分别为 0700/0600，内容**不做应用层加密**。密钥检测只能拦截部分常见格式，不要发送密码、验证码或机密资料。

如需问答，须由管理员在服务环境单独设置 `DYWORKER_CHANNEL_CHAT=1`、`DYWORKER_CHANNEL_CHAT_URL`（可信的 HTTPS OpenAI 兼容完整 chat/completions 地址）、`DYWORKER_CHANNEL_MODEL`、`DYWORKER_CHANNEL_API_KEY`。只把 `/ask` 后的文本发往指定模型，可能有费用。模型返回的工具请求不会执行；不解析 `@路径`、下载附件、代批、运行 Shell、MCP 或电脑操作。即使本地设置了 full-access 也不会放宽聊天权限。每个私聊每分钟最多处理 30 条消息，其中问答最多 5 条。超过 5 分钟、身份不完整、重复或超限的消息将被忽略，请保持服务器时钟同步。

### 可选：远程工作区（发任务，不开放远程 Shell）

现有绑定可继续使用。开启工作区需要**在服务账号的本机终端**授予当前绑定权限。未开通、换绑或修改策略后，不接受远程任务。Linux x86-64 / ARM64 任务需要非 root 服务账号和系统 `/usr/bin/bwrap`（[bubblewrap](https://github.com/containers/bubblewrap)，需支持用户命名空间、`--disable-userns` 和 `--seccomp`）；沙箱启动失败不会降级到宿主机执行。其他平台可单独使用模型复用，不运行项目任务。

先由管理员准备专用的项目副本或已脱敏的日志目录，推荐放在 `/srv`。目录及其父级不应由第三方改写，不要放凭据、生产数据、宿主机挂载或个人文件；远程任务能读该目录内的全部文件，而不是只读示例中写到的文件。脚本和测试依赖从可信来源预置，不在任务中联网安装。把下面示例保存到实际 `DYWORKER_HOME` 的 `cli-private/workspaces.json`（目录 0700、文件 0600、属主为运行 CLI 的账号）。替换示例目录和任务为你实际要授权的内容。

```json
{
  "qq": {
    "modelProfile": "@default",
    "projects": {
      "demo": {
        "root": "/srv/dyworker-workspaces/demo",
        "tasks": {
          "test": { "argv": ["/usr/bin/node", "--test", "tests/smoke.test.mjs"], "timeoutSeconds": 120 },
          "logs": { "argv": ["/usr/bin/tail", "-n", "8", "public.log"], "timeoutSeconds": 10, "shareOutput": true },
          "report": { "argv": ["/usr/bin/node", "scripts/public-report.mjs"], "timeoutSeconds": 30, "shareOutput": true }
        }
      }
    }
  }
}
```

- 在本机执行 `dyw channel workspace-enable qq`。之后在 QQ 发 `/projects`、`/tasks demo`、`/run demo test`，用返回的编号发 `/job 编号` 或 `/cancel 编号`。飞书和微信可使用各自独立的同格式策略。只支持固定任务，聊天不能追加命令、参数、文件路径或批准请求。
- 项目在沙箱内只读映射到 `/workspace`，可写临时目录为 `/tmp`，没有服务端环境变量和网络。测试如要写缓存，应指定到 `/tmp`。每个绑定同时 1 个任务，服务全局同时 2 个；默认 120 秒，上限 600 秒。编号和结果只保留在当前服务进程内，重启后不自动重跑。
- 默认只回传状态，不回传任何命令输出。只有任务设置 `shareOutput: true` 才把最多 1050 字的标准输出发给绑定私聊。**不会自动脱敏**，只给确定可发到第三方聊天平台的日志或报告任务开启；错误输出不会回传。用 `journalctl -u dyw-channel` 可看本地派发、结束、撤销记录。
- `modelProfile: "@default"` 复用同一账号用 `dyw auth login` 保存的默认模型，也可写明确的配置名；不重新填写密钥。支持保存了模型、密钥及可信 HTTPS Chat Completions 或 Responses 端点的 CLI 凭据。Responses 请明确填完整的 `https://…/v1/responses`；仅填根地址或版本目录时仍按 Chat Completions 处理；不会读桌面模型、会话或历史，也不会把工作区数据发给模型。只复用模型时用 `"projects": {}`；只派任务可去掉 `modelProfile`。未授权复用时，旧版单独配置的 `/ask` 行为不变。
- `dyw channel workspace-disable qq` 撤销工作区权限和本次 CLI 模型复用，保留 QQ 绑定和记忆；运行中任务发现撤销后终止。修改策略后须在本机重新执行 `workspace-enable`；不要把生产访问、删除、部署或任意 Shell 注入模板。

## Linux 常驻部署

推荐使用独立的非 root 服务用户，只运行 [dyw-channel.service](deploy/dyw-channel.service)，机器上预先为该用户提供 PATH 可见的 Node.js ≥ 22.18 和 `dyw`。服务设置了 ProtectHome，不能依赖个人目录下的 nvm。以下命令由管理员在已经安装软件包的机器上执行，**不是安装 CLI 时自动执行**。复制模板时从包目录运行：

```bash
# 首次部署，已存在的账号和目录沿用即可
sudo useradd --system --user-group --home-dir /var/lib/dyworker --shell /usr/sbin/nologin dyworker
sudo install -d -o dyworker -g dyworker -m 0700 /var/lib/dyworker
sudo install -m 0644 deploy/dyw-channel.service /etc/systemd/system/dyw-channel.service
# 以同一个服务用户写入 CLI 凭据，其他渠道按需添加
sudo -u dyworker env DYWORKER_HOME=/var/lib/dyworker dyw auth channel feishu
sudo systemctl daemon-reload
sudo systemctl enable --now dyw-channel
sudo -u dyworker env DYWORKER_HOME=/var/lib/dyworker dyw channel bind feishu
# 收到本人私聊回执后，同样以 sudo -u dyworker env DYWORKER_HOME=/var/lib/dyworker 为前缀执行 confirm
sudo systemctl status dyw-channel
sudo journalctl -u dyw-channel -n 40 --no-pager
# 停用：sudo systemctl disable --now dyw-channel
```

模板包含重启恢复、单实例锁、SIGTERM 停机和权限收紧。可选 `/etc/dyworker/channel.env` 须仅由管理员维护（root 0600），建议仅放独立问答配置；如用环境变量提供机器人凭据，执行 bind/confirm/status 的管理命令也必须带相同环境。不要把密钥写进 unit、脚本、仓库或镜像。

另外可选：

- [Dockerfile](deploy/Dockerfile)：先在仓库根目录执行 `npm run build:cli`，再从 `packages/cli` 构建镜像。默认非 root、无暴露端口。使用 `--restart unless-stopped`，持久化 `/data/dyworker`（须允许容器内 node 用户独占写入），用受保护的 `--env-file` 配置渠道。用 `docker exec -it <容器名> node /app/bin/dyw.mjs channel bind qq` 等命令配对。
- [dyw-serve.service](deploy/dyw-serve.service)：独立 HTTP API 与计划任务，需另建 `dyworker-api` 服务用户及可写工作区 `/srv/dyworker/workspace`，并在 root 0600 的 `/etc/dyworker/serve.env` 中设置至少 32 字符的随机 `DYWORKER_SERVE_TOKEN`。默认不启用渠道。必须合并使用时，`serve --channels` 只允许回环地址且要求同等长度令牌；不能再对同一数据目录启动 `channel run`。
