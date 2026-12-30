# DYWorker iOS 移动版 App Store 上架送审资料

> 本文档对齐 App Store Connect 后台字段，可直接复制粘贴。适用于 `DYWorkerMobile`（Bundle ID：`com.gdy.dyworker.ios`，版本 `1.0.0`，Build `1`）。

---

## 一、基础设置（General / App Information）

| 字段 | 填写内容 |
| :--- | :--- |
| 平台 (Platform) | iOS（仅 iPhone） |
| 套装 ID (Bundle ID) | `com.gdy.dyworker.ios` |
| 推荐 SKU | `dyworker-ios-001` |
| 简体中文名称 (Name, ≤30) | `DYWorker 移动版` |
| 英文名称 (Name, ≤30) | `DYWorker Mobile` |
| 主分类 (Primary Category) | 效率 (Productivity) |
| 次分类 (Secondary Category) | 商业 (Business) |
| 内容分级 (Age Rating) | 4+ |
| 价格 (Price) | 免费 (Free) |
| 版权 (Copyright) | `© 2026 Dengyu Guan. All rights reserved.` |
| 隐私政策网址 (Privacy Policy URL) | `https://github.com/richardguancn/dyworker/blob/main/docs/privacy-policy.zh-CN.md` |
| 技术支持网址 (Support URL) | `https://github.com/richardguancn/dyworker/blob/main/docs/support.zh-CN.md` |

> **名称提醒**：当前开发者账号下 Mac App 已占用 `DYWorker`，不同 Bundle ID 在同一语言下不能重名，因此 iOS 端建议使用 `DYWorker 移动版` / `DYWorker Mobile`。

---

## 二、商店元数据（可直接复制）

### 1. 简体中文（zh-Hans）

- **名称**（11 字符 / ≤30）：
  `DYWorker 移动版`
- **副标题**（15 字符 / ≤30）：
  `端到端加密的 AI 办公远程伴侣`
- **宣传文本**（56 字符 / ≤170）：
  随时随地跟进桌面端 AI 办公任务，高清预览文档与图表，安全完成远程审批。端到端加密传输，内置离线演示模式即装即体验。
- **关键词**（57 字符 / ≤100，英文逗号分隔）：
  `AI助手,办公助手,远程协同,端到端加密,文档预览,任务审批,效率工具,Markdown,工作区,语音输入`
- **完整描述**（约 520 字符 / ≤4000）：

```text
DYWorker 移动版是桌面端 DYWorker AI 办公助手的配套客户端，让你离开电脑时也能掌握任务进度、预览工作成果并安全处理待办审批。

【核心功能】
1. 远程任务跟踪与发起：随时查看桌面端多步骤 AI 任务的实时执行进度与对话记录，支持语音输入快速下达补充指令。
2. 成果物高清预览：原生渲染 Markdown 报告、结构化表格、代码高亮与 ECharts 可视化图表，并支持 PDF 等工作区文件受控预览。
3. 待处理审批中心：对需要人工确认的操作集中审批，敏感动作支持面容 ID（Face ID）本人身份核验。
4. 端到端加密连接：支持 IAM 统一账号自动发现同账号在线电脑，也支持扫码或 6 位配对码连接；所有传输数据采用 X25519 + AES-256-GCM 端到端加密，中继服务无法读取明文。
5. 应用层隐私防护：无正文任务完成提醒、后台自动隐私遮挡，不接入第三方广告或跨应用追踪。

【即装即体验】
首次打开即可直接进入内置「本地演示模式」，无需登录账号或连接电脑，即可完整浏览任务列表、报告预览、待处理审批和工作区文件效果。

【使用说明】
连接本人桌面主机需配合桌面端 DYWorker 使用；本应用免费下载，不含应用内购买。
```

### 2. English (en-US)

- **Name**（15 chars / ≤30）：
  `DYWorker Mobile`
- **Subtitle**（28 chars / ≤30）：
  `Encrypted AI Companion App`
- **Promotional Text**（124 chars / ≤170）：
  Follow desktop AI tasks on the go, review rich reports and charts, and approve actions securely with end-to-end encryption.
- **Keywords**（92 chars / ≤100）：
  `AI assistant,remote companion,productivity,encrypted,approvals,markdown,workspace,voice,E2EE`
- **Description**（~1,050 chars / ≤4000）：

```text
DYWorker Mobile is the iPhone companion app for the DYWorker desktop AI office assistant. Stay on top of running tasks, preview generated reports and files, and handle pending approvals securely from anywhere.

KEY FEATURES
1. Remote Task Tracking: Monitor multi-step AI tasks and conversation threads in real time, and dictate quick follow-ups with voice input.
2. Rich Deliverable Previews: View Markdown reports, structured tables, syntax-highlighted code, ECharts visualizations, and workspace files such as PDFs.
3. Approval Inbox: Review and approve pending actions from a unified inbox, with optional Face ID verification for sensitive operations.
4. End-to-End Encryption: Connect via IAM OIDC account discovery or QR code / 6-digit pairing code. Traffic is protected with X25519 key exchange and AES-256-GCM encryption so relay servers cannot read plaintext.
5. Privacy First: Content-free completion notifications, automatic background privacy curtain, and zero third-party ad or tracking SDKs.

TRY IT IMMEDIATELY
Launch the app to enter the built-in offline Demo Mode—no account or desktop host required to explore the task list, report preview, approval inbox, and workspace files.

NOTE
Connecting to your own computer requires the DYWorker desktop app. Free to download with no in-app purchases.
```

---

## 三、App 隐私（营养标签）填写对照表

- **是否用于追踪（Tracking）**：**否**（应用不收集 IDFA，不接入广告或跨应用追踪 SDK）。
- **数据收集声明（Data Collection）**：
  - 开发者服务器**不收集**用户的任务内容、工作区文件、对话记录、麦克风音频或生物特征信息。
  - 认证令牌与设备私钥仅保存在 iOS 系统钥匙串（Keychain）中；会话数据在用户自己的桌面端与手机端之间经 X25519 + AES-256-GCM 端到端加密传输。
  - 仅在用户主动启用语音输入时，系统语音识别可能按 Apple 隐私政策处理音频。
  - **App Store Connect 选择建议**：如仅按开发者实际收集范围申报，可选择 **「未从此 App 收集数据」**（Data Not Collected），与 `PrivacyInfo.xcprivacy` 中 `NSPrivacyTracking = false`、`NSPrivacyCollectedDataTypes = []` 保持一致。

---

## 四、出口合规问卷（Export Compliance）对照表

应用在 `RelayCrypto.swift` 中使用 Apple 系统框架 `CryptoKit`（X25519 + HKDF-SHA256 + AES-256-GCM）以及标准 HTTPS/TLS，因此在 App Store Connect 提示出口合规时应如实填写：

| 问题 | 建议选择 |
| :--- | :--- |
| 您的 App 是否使用加密？ | **是 (Yes)** |
| 您的 App 是否符合豁免条件？（仅限标准身份验证/端到端数据保护且使用系统自带加密，或属于 EAR 第 740.17(b)(1) / 开源/非专有标准加密豁免范围） | **请按实际情况核对选择**（标准 AES/Curve25519 通信保护且使用操作系统 CryptoKit 的情形，通常勾选「是，使用标准加密算法」相关选项） |
| 是否在法国分发？ | 如不面向法国分发，可在「价格与销售范围」排除法国，即可免除法国加密备案申报 |

---

## 五、App 审核备注（App Review Notes，中英双语）

直接复制粘贴到 App Store Connect → **App 审核信息 → 备注 (Notes)**（无需填写登录账号密码，勾掉「需要登录」）：

```text
【中文说明】
本应用是桌面端 DYWorker 的移动端配套客户端，无需注册账号或连接外部电脑即可完整体验。
1. 免登录直接体验：首次打开 App 即默认进入内置「本地演示模式」，可直接浏览「任务」列表、点击任务查看 Markdown 报告与表格预览、切换「待处理」体验审批流、切换「工作区」预览文件，并可点击左上角「演示模式」查看统一账号登录与扫码/配对码连接界面。
2. 系统权限触发路径：
   - 相机：点击左上角「演示模式」→ 展开「使用二维码 / 6 位配对码（备用）」→「扫描桌面端二维码配对」，或在对话内拍照发送图片；
   - 相册：进入任务对话后点击附件按钮选取图片；
   - 麦克风与语音识别：进入任务对话后点击输入框旁的语音按钮；
   - 面容 ID（Face ID）：敏感资料访问或远程审批复核时触发；
   - 本地网络：连接同一局域网内的 DYWorker 中继服务时触发；
   - 推送通知：连接在线主机后启用无正文任务完成提醒。

【English Notes for App Review】
DYWorker Mobile is the iPhone companion app for the DYWorker desktop app. No sign-in or external desktop host is required to test the full UI:
1. Immediate Offline Experience: Upon launch, the app automatically enters the built-in Demo Mode with sample data. Reviewers can browse Tasks, open a task to inspect Markdown/table/chart previews, test approvals in the Inbox tab, browse Workspace files, and tap "演示模式" (top-left) to inspect the IAM OIDC login and QR/6-digit pairing sheet.
2. Permission Triggers:
   - Camera: Top-left pill → expand QR/6-digit pairing → Scan QR code (or capture image inside a chat).
   - Photo Library: Inside a chat → attach an image.
   - Microphone & Speech Recognition: Inside a chat → tap the voice input button (recognized text is placed in the input box for user review before sending).
   - Face ID: Triggered when verifying identity for sensitive files or remote approvals.
   - Local Network: Used when connecting to a DYWorker relay on the local network.
   - Notifications: Content-free task completion alerts after connecting an online host.
```

---

## 六、销售地区与发布提醒

- **中国大陆区**：在 Apple App Store 中国大陆区正式上架需填写**工信部 App ICP 备案号**。如暂未完成备案，建议先在「价格与销售范围」中取消勾选中国大陆（面向海外区先行上线），或先使用本次构建开启 **TestFlight** 分发给内部及外部测试者。
- **截图清单**：已生成 5 张 6.9" iPhone（`1320×2868`）截图，位于 `output/ios-app-store-screenshots/`：
  1. `01-tasks-list.png`（任务列表）
  2. `02-task-detail.png`（对话详情与 Markdown 报告预览）
  3. `03-inbox-approvals.png`（待处理审批）
  4. `04-workspace-files.png`（工作区文件）
  5. `05-host-connection.png`（连接与主机面板）
- **线上文档同步**：推送 `docs/privacy-policy.zh-CN.md` 与 `docs/support.zh-CN.md` 到 GitHub `main` 分支后，上面的隐私政策与技术支持网址即会生效。
