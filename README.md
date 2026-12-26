<div align="center">

# DYWorker

**本地运行的 AI 办公助手：说一句话，它自己读资料、写 Word、做 Excel、操作电脑。**

[![Release](https://img.shields.io/github/v/release/richardguancn/dyworker)](https://github.com/richardguancn/dyworker/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/richardguancn/dyworker/total)](https://github.com/richardguancn/dyworker/releases)
[![License](https://img.shields.io/github/license/richardguancn/dyworker)](LICENSE)
[![Stars](https://img.shields.io/github/stars/richardguancn/dyworker?style=social)](https://github.com/richardguancn/dyworker/stargazers)

**[⬇️ 下载安装包](https://github.com/richardguancn/dyworker/releases/latest)** · [功能介绍](#核心能力) · [官网](https://www.maquesoft.com) · [开发文档](docs/development.md)

</div>

![DYWorker 功能演示](docs/media/dyworker-demo.gif)

## 为什么选 DYWorker

- **本地优先，安全可控**：工作区文件、任务记录、记忆和配置默认留在本机，密钥加密保存；高风险操作先确认，全程可审计。
- **真实生成办公文件**：直接读写文本、PDF、Word、Excel、PPT，并把做好的 Word / Excel 生成到工作区里。
- **越用越懂你**：五类长期记忆（偏好/规则/禁忌/事实/经验）配合工作模板与 Skills 技能包，一次交代长期复用。
- **定时计划与自动续跑**：支持定时任务、长任务唤醒（1 分钟到 12 小时）与中断后自动续跑。
- **开放模型接入**：兼容 OpenAI Chat Completions 与 Responses API，内置 DeepSeek，也支持通义、智谱及单位内网自建模型。
- **多端协同与国产化**：支持接入 QQ 官方机器人和微信 ClawBot 远程派活；支持 macOS、Windows 及 Linux ARM64 / 麒麟 V10。

## 下载安装

从 [GitHub Releases](https://github.com/richardguancn/dyworker/releases/latest) 下载对应系统的安装包：

| 平台 | 安装包 |
| --- | --- |
| macOS（Apple 芯片） | [`*-arm64.dmg`](https://github.com/richardguancn/dyworker/releases/latest) |
| macOS（Intel） | [`*-x64.dmg`](https://github.com/richardguancn/dyworker/releases/latest) |
| Windows 10/11 | [`*-windows-x64-setup.exe`](https://github.com/richardguancn/dyworker/releases/latest) |
| Linux ARM64 / 麒麟 V10 | [`*.AppImage` / `*.deb`](https://github.com/richardguancn/dyworker/releases/latest) |

> 未签名的 Windows 安装包可能触发 SmartScreen 提示，确认来源后可继续安装。

三步上手：

1. 安装并打开 DYWorker，首次启动时选择“通用身份”或“政府单位”（后续可在“设置 → 助手身份”中修改）。
2. 打开“设置 → 模型服务”，选择服务商并填写服务地址、模型名称和密钥，点击“保存并使用”（使用 DeepSeek V4 Pro 看图时，按设置页提示补充视觉服务信息）。
3. 回到首页，点击“新建任务”并选择项目文件夹，输入目标即可开始执行。

## 核心能力

### 📁 以工作区为中心的任务对话

选择一个文件夹作为工作区，用自然语言描述目标。助手会自动拆解步骤、逐步执行；任务历史、执行过程和工作区文件随时可浏览、可追溯。

![新版任务对话与文件更改摘要](docs/screenshots/02-task-conversation.png)

### 📄 办公全家桶读写与文件生成

文本、PDF、Word、Excel、PPT 都能读取；还能直接创建和导出 Word 文档、Excel 表格——不是给一段文本让你自己贴，而是把真实文件生成到工作区里。回答中还支持图表、步骤条等可视化展示，便于对比和决策。

展开右侧工具栏并选择“文件”，可以浏览工作区目录、筛选文件和打开预览；文件也可以直接引用到输入框。

![新版工作区文件面板](docs/screenshots/workspace-files.png)

### 🧠 长期记忆 + 工作模板 + Skills

告诉它一次"我们单位的公文格式要求"，它就记住了。记忆分为偏好、规则、禁忌、事实、经验五类，可以全局通用，也可以只属于某个工作区。常用任务还能沉淀为**工作模板**，下次一键复用；同时支持安装 Skills 技能包，扩展专项能力。

![设置中的记忆管理](docs/screenshots/07-memory.png)

![Skills 技能包](docs/screenshots/08-skills.png)

打开“设置 → 技能库”即可搜索和安装 SkillHub 技能。首次使用前，请按 [SkillHub 安装说明](https://skillhub.cn/install/skillhub.md) 安装 CLI；安装后的技能会自动出现在“技能”列表中。技能库按来源列表管理，后续可以继续接入其他来源。

### ⏰ 计划任务与自动续跑

从左侧“计划任务”或“设置 → 定时计划”进入计划管理，点击“新建定时计划”安排任务。长任务还支持定时唤醒（1 分钟到 12 小时）与中断后自动续跑。

![设置中的定时计划](docs/screenshots/scheduled-plans.png)

### 🔌 开放模型接入

兼容常见的 **OpenAI Chat Completions 和 Responses API**，已内置 DeepSeek V4.1 Flash 和 V4 Pro，支持多套模型配置自由切换——DeepSeek、通义、智谱，或是单位内网自建的模型服务，填上地址和密钥就能用。密钥通过**系统安全存储加密保存**，绝不明文落盘。

DeepSeek 官方预设使用 `deepseek-flash`（[2026-12-14 更新至 V4.1-Flash-1214](https://api-docs.deepseek.com/zh-cn/news/news261214/)）。这是滚动模型名，不锁定快照。CLI 同样可设置 `DYWORKER_BASE_URL=https://api.deepseek.com/responses` 和 `DYWORKER_MODEL=deepseek-flash`。官方地址下输入 `deepseek-flash-1214` 或 `deepseek-v4.1-flash-1214` 会自动使用 `deepseek-flash`，第三方网关使用原部署名。支持 1M 上下文、关闭思考或低/高/最高三档（默认高）。[并行工具调用](https://api-docs.deepseek.com/zh-cn/guides/responses_api/)由模型自动决定。独立只读调用可并行，需审批的操作仍走原有流程。

官方 Flash 的附件图片和已授权的 [Computer Use](https://api-docs.deepseek.com/zh-cn/guides/computer_use/) 截图会直接随请求发给 DeepSeek，不需额外视觉服务，也不会自动开启桌面控制。[官方旧别名](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)虽然已由新模型承接，但 DYWorker 不改旧档案的参数或图片去向：`deepseek-v4-flash` 和 V4 Pro 仍默认走外部视觉服务，`deepseek-v4-flash-vision-exp` 仍默认原生。要使用新适配，请主动选 `deepseek-flash`。显式 1017 名称和第三方部署名原样保留，实际是否可调用由服务商决定。

本次适配使用模拟接口和本机临时工作区验证请求格式、工具续轮及异常处理；未用真实密钥调用付费接口，也未做手机或真实桌面操作验收。

![多套模型配置](docs/screenshots/09-model-config.png)

### 💬 QQ / 微信消息渠道

不在电脑前也能远程派活、收结果：支持接入 **QQ 官方机器人**和**微信 ClawBot**，手机上发消息即可。

打开“设置 → 消息渠道”，配置 QQ 机器人或微信 ClawBot，并选择渠道使用的模型和任务运行方式。

![新版消息渠道设置](docs/screenshots/channels.png)

### 🖥️ 本机操作与国产化支持

- 本机应用操作使用 [Cua Driver](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.84.1) 0.84.1。桌面端和命令行工具使用相同版本，各系统能执行的动作取决于应用和桌面环境。
- Linux 主桌面优先操作可见的后台窗口。遇到同名应用时按应用编号选择，再根据标题确认窗口。当前台窗口无法确认、目标应用正在前台或屏幕已锁定时，后台操作会暂停。填写表单优先指定输入框并核对写入结果。
- 需要键盘快捷键、拖动或操作自绘界面时，可在独立桌面打开新窗口。独立桌面有自己的显示、窗口管理器和会话总线，仍以当前用户的权限访问文件。它不保证复用主桌面的登录状态，也不能把已经打开的原窗口直接搬过去。部分应用只允许一个实例，如果无法确认新窗口归属，操作会停止。
- 在 Linux ARM64 上，已用 Debian 11 的 X11 环境验证中文输入、点击和截图。麒麟 V10 的具体版本、桌面会话和目标应用仍需分别验证。
- macOS 13 或更新版本可使用本机应用操作。独立助手 DYWorker Computer Use 需要 macOS 14 或更新版本。首次使用或从旧助手切换时，请在「设置 → 安全授权 → Computer Use」中为 DYWorker Computer Use.app 开启辅助功能和屏幕录制。Linux 主桌面需要已登录的图形会话和系统无障碍组件。
- 系统级能力通过 systemd-logind / freedesktop D-Bus 对接，麒麟/UOS 上尽力支持，不支持时静默降级，不会报错崩溃。

### 🔍 执行过程与文件审阅

- **执行轨迹**：在会话上方切换到“轨迹”，查看任务执行记录；“上下文”用于查看当前会话的上下文信息。需要启用对应内置插件。
- **文件更改**：回复中的“查看更改”可打开审阅，查看文件差异；审阅面板还支持暂存、放弃改动、提交和推送，破坏性操作会先请求确认。
- **文件工作台**：文件树行尾的引用按钮可把文件带进输入框；文本文件可在预览中编辑并保存，未保存草稿可跨会话和重启保留。
- **布局记忆**：右侧面板的标签页与宽度按会话保存，切换会话后恢复。

### ✨ 创造模式：一句话做出专属页面与工具

不必手写代码，点击输入框的 **「创造模式」** 开关或发送 `/create 你的需求`，即可让助手现场构建、静态校验并热挂载出专属于你的本地功能模块——包括左侧独立看板/数据大屏（支持 ECharts 图表与本地存储）、右侧随手工具面板、会话顶部视图，以及扩展 AI 能力的本地后台工具；普通对话中产生高价值结构化方案时，也会弹出可一键创建、撤销与恢复的功能推荐卡片。更多案例与可以直接复制的提示词请见：[创造模式使用指南](docs/creation-mode-guide.md)。

### 🧩 插件与外观设置

打开左侧“插件”或“设置 → 插件”，可查看“内置精选”“DSH 插件”“Claude Mods”“MCP”四类扩展。DSH 插件页可管理已安装与可安装插件，也可以安装本地插件；执行轨迹、上下文面板和终端等功能由内置插件提供。

![新版插件管理](docs/screenshots/plugins.png)

打开“设置 → 外观”，可以选择跟随系统、浅色或深色主题，调整背景色、背景图片、透明度和字体。更改后可先预览，点击“保存外观”保留。

![新版外观设置](docs/screenshots/appearance.png)

### 🛡️ 安全：全程可审计，关键操作必确认

- 风险命令和本机界面修改会先弹窗确认；
- 工作区外路径显示完整位置，单次操作单次授权；
- 可选接入 Intern-Decision 决策模型做审批分档：常规操作按校准概率自动放行或拒绝，概率不达阈值（可调）转人工确认，服务未启动时静默回退不影响使用；同一服务还会在首轮请求前按任务预选工具组，省一次加载往返；
- 文件、命令、联网、外部工具调用全部留痕；
- 密钥、登录凭据和任务数据只保存在本机用户数据目录。

![每一次工具调用，先判风险再执行](docs/diagrams/02_task-lifecycle.png)

## 数据与隐私

- **本地业务资料**：工作区文件、任务记录、记忆、技能和配置全部保存在本机，不上传云端。
- **模型请求**：执行任务时，对话内容会按你自己配置的模型服务地址发送给对应服务商；用本地模型则不出网。
- **使用统计与运营消息（可选，默认关闭）**：在「设置 → 统计与消息」中开启后，应用会向管理员配置的安全监管平台受控接口上传使用元数据——前台有效使用时长（只在窗口处于前台且近期有人工操作时计时）、日期、应用版本与平台，断网时先存本地（最多 7 天或 20MB）恢复后自动补传；不上传聊天内容、文件、提示词、模型地址与密钥，也不采集 MAC 地址、硬盘序列号、主机名和系统用户名。开启运营消息订阅后会接收公告、版本提醒与维护通知，未读消息在收件箱的「系统消息」页查看。两项功能可以分别开关；关闭统计会立即停止采集并清空待传队列，也可以随时在设置里删除此安装已上传的数据。政府或内网部署填写对应内部服务地址即可，留空表示完全不连接。

## 开发

本项目基于 Electron + React + TypeScript 构建，从源码运行、打包发布、测试与参与开发说明见 [docs/development.md](docs/development.md)。

主进程核心服务与 Cordis 宿主架构设计见 [docs/architecture.md](docs/architecture.md)。

![六类入口，一个代理执行服务](docs/diagrams/01_architecture.png)

## 支持项目

如果 DYWorker 对你有帮助，欢迎点一个 ⭐ Star，这是对作者最大的鼓励；问题和建议请提 [Issue](https://github.com/richardguancn/dyworker/issues)。

## 开源许可证

本项目使用 [MIT License](LICENSE)。
