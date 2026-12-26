# 开发与打包

## 从源码运行

**环境要求**：Node.js ≥ 22.18、npm 10+；支持 macOS、Windows 10/11、常见 Linux 桌面（含麒麟 V10）。

```bash
npm ci
npm run dev:electron
```

只启动网页界面预览（本机文件、插件和系统能力需要桌面应用）：

```bash
npm run dev
```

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

渲染进程与主进程通过 IPC 通信；主进程核心服务挂载在 Cordis 宿主上统一装配与生命周期管理，桌面会话、定时任务、定时唤醒、IM 渠道、插件创作和 DSH 子会话六类入口共用同一个代理执行服务（`AgentService`），并按 `runtime` 分流到默认代理循环或 DSH 运行时。详细设计见 [docs/architecture.md](architecture.md)。

![六类入口，一个代理执行服务](diagrams/01_architecture.png)

任务执行与审批流程见 [diagrams/02_task-lifecycle.png](diagrams/02_task-lifecycle.png)。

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
Cordis 宿主（`electron/host/`）上统一装配与生命周期管理，六个任务入口
（桌面会话/定时任务/定时唤醒/IM 渠道/插件创作/DSH 子会话）共用同一个代理执行服务（`AgentService`），并按 `runtime` 分流到默认代理循环或 DSH 运行时，详见
[docs/architecture.md](architecture.md)。

## 参与开发

开发环境需要 Node.js ≥ 22.18（测试直接运行 TypeScript 源码）与 npm 10+。
提交改动前请至少运行 `npm run verify`。修复问题时请补充能够复现问题的自动测试。不要提交 `node_modules/`、`dist/`、`output/`、`.env`、证书、私钥、模型密钥或任何真实密钥。
