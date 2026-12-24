# DYWorker

DYWorker 是一款本地运行的 AI 工作助手。选择一个文件夹作为工作区，用自然语言描述目标，助手就会自己拆解步骤、逐步执行：读资料、理内容、写文档、做表格、操作办公软件，并在有风险的操作前先请求确认。你的任务资料、文件与配置默认全部保留在本机；模型对话会按你配置的模型服务地址发送给对应服务商（见下文「数据与隐私」）。

本仓库只保留当前 Electron + React + TypeScript 桌面版，不包含旧 Qt/C++ 版本、历史构建产物和在线原型托管代码。

![DYWorker 新版主界面：新建任务](docs/screenshots/01-main-interface.png)

> 下列截图来自当前版本的 macOS 桌面应用，使用独立的演示环境；对话内容采用项目自带示例，文件面板使用演示文件夹，不代表本次实际执行了示例任务。其他系统的窗口按钮和快捷键会有所不同。

## 新版界面导览

- **左侧导航**：进入首页、计划任务、插件和设置；侧栏按项目与最近对话整理任务，支持搜索和导入。
- **中间工作区**：点击“新建任务”，选择项目文件夹，再输入目标。已有任务可在“对话”“轨迹”“上下文”之间切换；后两项由内置插件提供。
- **输入框**：通过“添加内容”带入资料，选择审批方式，并在右下角配置或切换模型。
- **右侧工具栏**：从窗口右上角展开，按需打开文件、审阅、浏览器、侧边聊天和后台任务；终端由内置插件提供。
- **设置页面**：按服务、偏好、资源和高级分组，也可以直接搜索设置项。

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

## 数据与隐私

- **本地业务资料**：工作区文件、任务记录、记忆、技能和配置全部保存在本机，不上传云端。
- **模型请求**：执行任务时，对话内容会按你自己配置的模型服务地址发送给对应服务商；用本地模型则不出网。
- **使用统计与运营消息（可选，默认关闭）**：在「设置 → 统计与消息」中开启后，应用会向管理员配置的安全监管平台受控接口上传使用元数据——前台有效使用时长（只在窗口处于前台且近期有人工操作时计时）、日期、应用版本与平台，断网时先存本地（最多 7 天或 20MB）恢复后自动补传；不上传聊天内容、文件、提示词、模型地址与密钥，也不采集 MAC 地址、硬盘序列号、主机名和系统用户名。开启运营消息订阅后会接收公告、版本提醒与维护通知，未读消息在收件箱的「系统消息」页查看。两项功能可以分别开关；关闭统计会立即停止采集并清空待传队列，也可以随时在设置里删除此安装已上传的数据。政府或内网部署填写对应内部服务地址即可，留空表示完全不连接。

## 快速开始

**环境要求**：Node.js ≥ 22.18、npm 10+；支持 macOS、Windows 10/11、常见 Linux 桌面（含麒麟 V10）。

```bash
npm ci
npm run dev:electron
```

只启动网页界面预览（本机文件、插件和系统能力需要桌面应用）：

```bash
npm run dev
```

首次启动时先选择“通用身份”或“政府单位”，之后打开“设置 → 模型服务”，选择服务商并填写服务地址、模型名称和密钥，点击“保存并使用”。回到首页，点击“新建任务”并选择项目文件夹，就可以描述目标；使用 DeepSeek V4 Pro 看图时，再按设置页提示补充视觉服务信息。身份可以在“设置 → 助手身份”中修改。

## 打包发布

首次打包前会自动构建并运行全部测试。重复打包时，如果源码、配置、测试、依赖和构建产物均未变化，会复用本机已通过的检查；文件变化或产物被删除、改写后会自动重新检查。`npm run verify` 每次都运行全部测试。

在 macOS 上构建桌面版时，需安装包含 Swift 6 的 Xcode 或命令行工具，以便编译 DYWorker Computer Use 助手。使用安装包无需安装开发工具。

macOS 的构建、完整检查和打包命令会在运行期间阻止系统自动睡眠，结束或退出后自动释放；屏幕仍可自动熄灭。

macOS 打包时，图片、字体、语言包和文档等资源由外层应用签名保护，不再逐个请求联网签名；应用程序、原生模块和动态库仍正常签名并校验。普通打包和 Developer ID 配置共用这项设置。

构建会并行处理桌面端和页面，并显示每一步及总耗时。记录保存在 `output/.build-cache/`，不会提交或随应用发布。需要完全重新构建和检查时，在打包命令后加 `-- --force`，例如 `npm run package:mac -- --force`。

| 平台 | 命令 | 产物 |
| --- | --- | --- |
| Windows x64 | `npm run package:windows:x64` | setup.exe（按当前用户安装，免管理员权限） |
| macOS | `npm run package:mac` | `.dmg` + `.zip`（当前架构） |
| Linux ARM64 / 麒麟 V10 | `npm run package:linux:arm64` | `.AppImage` + `.deb` |

产物统一位于 `output/electron/`。

Windows 和 Linux 安装包的应用图标由 `package.json` 中的 `build.win.icon`、`build.linux.icon` 分别指定。Windows 默认使用 `build/icon.png`，打包时自动转换格式；Linux 使用 `build/icons/` 中的多尺寸 PNG，构建时会从同一张圆角原图自动更新。更换默认图案时，替换 `build/icon.png` 后重新打包，也可运行 `npm run build:icons` 单独更新 Linux 菜单图标。Linux 图标包含 16、24、32、48、64、128、256、512 像素八种尺寸，避免应用菜单只收到未被主题收录的 1024 像素图标。

在「设置 → 外观」中，macOS 可选择 Dock 图标，Windows 和 Linux 可选择运行窗口的深色或浅色图标，支持预览、取消和保存；图标选择独立于界面主题，保存后重启仍保留。启动器和固定快捷方式的图标由安装包提供，不随窗口图标选择改变。

- **Windows**：推荐在 Windows 10/11 的 PowerShell 中执行 `npm ci && npm run package:windows:x64`。未签名的安装程序可能触发 SmartScreen 提示，正式公开发布时建议配置 Windows 代码签名证书后再打包（证书和密码不要写入仓库）。
- **macOS**：`npm run package:mac` 使用当前 Mac 的处理器架构生成 `.dmg` 和 `.zip`。正式发布并自动更新时需要使用有效的 Apple 签名。
- **Linux ARM64 / 麒麟 V10** 可用 `npm run package:linux:arm64` 生成 `.AppImage` 和 `.deb`。跨架构构建需要安装与核心包版本匹配的 `@trycua/cua-driver-linux-arm64-gnu`。打包时会检查驱动、工作进程及截图组件。Linux ARM64 安装包使用 Sharp 的 WebAssembly 实现，避开 [Electron 与原生图像库的兼容问题](https://sharp.pixelplumbing.com/install/#electron-and-linux)。
  - 推荐在 X11 会话中使用。控件读取需要 GTK、AT-SPI 等组件，前台窗口检查依赖 `x11-utils` 中的 `xprop`。Wayland 下无法可靠确认前台窗口时，主桌面的写入和点击会暂停。
  - 桌面自动化脚本需要可用的文件隔离机制。安装包声明了 `bubblewrap` 依赖。若系统策略禁用它且内核不支持可用的 Landlock，脚本会停止。请保留系统安全设置。
  - 本地独立桌面还需要 `xvfb`、`dbus-daemon`、`dbus-send`、`xprop` 和窗口管理器（推荐 `openbox`）。精简安装可能跳过推荐包 `xvfb` 与 `openbox`。使用 AppImage 时需自行准备系统依赖。不会自动改用免认证的 Xvnc。
- 最可靠的发布方式是在对应系统上打包：Windows 包在 Windows 上生成，macOS 包在 macOS 上生成，Linux 包在 Linux 上生成。

### GitHub 标签发布与自动更新

应用会在启动后自动检查 GitHub Releases，并以发布标签作为版本依据。发布时必须让标签和 `package.json` 版本一致：例如版本是 `0.1.17`，标签必须是 `v0.1.17`。推送 `v*` 标签后，GitHub Actions 会生成各平台安装包并发布到该标签对应的 Release；已安装的应用发现新版本后会提示下载并重启安装。

正式发布请使用 GitHub Actions，并为 macOS 配置签名相关密钥；未签名的 macOS 应用不能完成自动更新。

如需在 macOS 或 Linux 上交叉生成 Windows 安装程序，可使用 electron-builder 官方的 Wine Docker 镜像：

```bash
docker run --rm -it \
  --platform linux/amd64 \
  -v "$PWD:/project" \
  -w /project \
  electronuserland/builder:wine \
  /bin/bash -lc "npm ci && npm run package:windows:x64"
```

## 检查代码

```bash
npm test        # 运行全部自动测试
npm run build   # 类型检查并构建；未变化且完整的产物可复用
npm run verify  # 构建 + 全部测试一次完成
```

## 架构总览

渲染进程与主进程通过 IPC 通信；主进程核心服务挂载在 Cordis 宿主上统一装配与生命周期管理，桌面会话、定时唤醒、定时任务、IM 渠道四类任务入口共用同一个代理执行服务。详细设计见 [docs/architecture.md](docs/architecture.md)。

```mermaid
flowchart TB
    subgraph UI["渲染进程 React"]
        U["任务对话 · 执行轨迹 · 上下文 · 文件审阅 · 设置/插件/计划任务"]
    end
    subgraph HOST["Electron 主进程 · Cordis 宿主"]
        E["AgentService：桌面会话 / 定时唤醒 / 定时任务 / IM 渠道，四类入口统一装配"]
        S["核心服务：settings 加密存储 · audit 审计 · sessions 会话存档 · memory 长期记忆 · skills 工作模板 · scheduler 定时计划 · inbox 无人值守审批 · rules 允许规则"]
        R["运行期域插件：IM 渠道（QQ/微信） · 后台任务 · 用量统计"]
    end
    L["代理循环核心：工具调用 · 上下文管理 · 多步规划"]
    T["工具集：文件 · Office 文档读写 · 浏览器 · 终端 · 本机操作 · MCP"]
    G["安全：敏感路径守卫 · 关键操作审批 · 全程审计留痕"]
    M["OpenAI 兼容模型服务：DeepSeek / 通义 / 智谱 / 内网自建"]
    U -->|"IPC"| E
    R -->|"渠道任务"| E
    E --> S
    E --> L
    L --> T
    L --> G
    L -->|"HTTPS"| M
```

## 项目结构

```text
build/             打包图标
docs/              架构说明（architecture.md）、界面截图与验收记录
electron/          桌面主进程（TypeScript）；host/ 为 Cordis 宿主与服务装配
src/               React 界面
tests/             自动测试
index.html         页面入口
package.json       项目命令和打包配置
```

主进程架构：核心服务（设置/审计/会话存档/代理执行/运行期域）挂载在
Cordis 宿主（`electron/host/`）上统一装配与生命周期管理，四个任务入口
（桌面/定时唤醒/定时任务/IM 渠道）共用一个代理执行服务，详见
[docs/architecture.md](docs/architecture.md)。

## 参与开发

开发环境需要 Node.js ≥ 22.18（测试直接运行 TypeScript 源码）与 npm 10+。
提交改动前请至少运行 `npm run verify`。修复问题时请补充能够复现问题的自动测试。不要提交 `node_modules/`、`dist/`、`output/`、`.env`、证书、私钥、模型密钥或任何真实密钥。

## 开源许可证

本项目使用 [MIT License](LICENSE)。
