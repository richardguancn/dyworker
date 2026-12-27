# DYWorker 图标素材

当前使用版本：**风格 C · 熔岩红橙光雕玉石 `∞` 莫比乌斯环**（由 WebGL2 GLSL 精确解析 SDF + 物理 Clearcoat / Subsurface 光线追踪渲染，16× 超采样，严格线性色彩空间与三角形波去色带）。

- **画布**：1024 × 1024，正方形，sRGB 色彩配置。
- **外形**：Apple 连续曲率超椭圆（$n = 5.0$），透明四角，细腻顶光玻璃内描边。
- **深色底板**：温润深炭黑曜石丝绒暗底（`#161315` → `#060607`）。
- **浅色底板**：温润暖瓷浅灰（`#F5F4EF` → `#E3E4DD`），与浅色界面底色统一，并带极细外轮廓微描边。
- **主体色彩**：洋红 `#DC145C` → 熔岩珊瑚红 `#FA382E` → 炽暖琥珀橙 `#FF800A`，实体玉石次表面透光 + 柔和玫瑰金清漆光棱。

## 文件

- `../icon.png`、`../icon-dark.png`：1024 × 1024 深色满幅超椭圆 PNG（逐字节一致），用于 Windows / Linux 窗口图标及 Linux 菜单图标源图。
- `../icon-light.png`：1024 × 1024 浅色满幅超椭圆 PNG，用于 Windows / Linux 浅色窗口图标。
- `../dock-dark.png`、`../dock-light.png`：macOS Dock 专用图标（824 × 824 居中于 1024 × 1024，四边 100px 透明留白，详见 `../dock-icons.md`）。
- `../icon.icns`：macOS 应用打包图标（824 × 824 居中带柔和底部投影，含 10 套标准尺寸），供主应用与 `DYWorker Computer Use` 助手共用。
- `../icons/`：由 `npm run build:icons` 从 `../icon.png` 自动生成的 Linux 8 种尺寸菜单图标与校验清单 `sources.json`。
- `../dyworker.svg`、`../dyworker-dark.svg`、`../dyworker-light.svg`：纯净无接缝 1024 × 1024 矢量 Logo，供界面 `AppLogo.tsx` 小尺寸展示。
- `foreground.svg`、`background-dark.svg`、`background-light.svg`：供 Apple Icon Composer / 设计归档使用的 1024 × 1024 分层矢量源（风格 C，底板为满幅正方形，前景为透明底莫比乌斯 `∞`）。
- `../../apps/ios/DYWorkerMobile/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon-{Dark,Light,Tinted}.png`：含深色、浅色与 iOS 18 着色模式三套不透明（无 Alpha）1024 × 1024 图标。
- `../../apps/ios/DYWorkerMobile/Resources/Assets.xcassets/BrandLogo.imageset`、`LaunchBackground.colorset` 及 `DYWorkerLoadingView.swift`：iOS 启动屏、隐私遮挡层及同源莫比乌斯加载动效。

## 加载图标

应用内内容加载动效组件 `src/AppLoading.tsx`（样式 `src/styles/app-loading.css`）延续本套风格 C 莫比乌斯 `∞` 与洋红→珊瑚红→琥珀橙流光语言，自适应深浅主题并支持系统减弱动态效果偏好。
