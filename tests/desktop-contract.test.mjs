import { readModuleSource, readStylesSource } from "./helpers/module-source.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readRendererSource } from "./helpers/renderer-source.mjs";

// 统一读成 LF，避免 Windows 检出 CRLF 时多行正则失效。
const readSource = (url) => fs.readFileSync(url, "utf8").replace(/\r\n/g, "\n");

// App.tsx 已按域拆分，契约断言改为扫整个渲染层源码，避免符号搬家就失效。
const app = readRendererSource();
const appearanceController = readSource(new URL("../src/appearance/controller.ts", import.meta.url));
const appearancePanel = readSource(new URL("../src/appearance/AppearanceSettingsPanel.tsx", import.meta.url));
const appearanceTokens = readSource(new URL("../src/appearance/tokens.ts", import.meta.url));
const appearanceCss = readSource(new URL("../src/appearance/appearance.css", import.meta.url));
const interactiveMessage = readSource(new URL("../src/InteractiveMessage.tsx", import.meta.url));
const imageAttachment = readSource(new URL("../src/ImageAttachment.tsx", import.meta.url));
const preload = readSource(new URL("../electron/preload.cjs", import.meta.url));
const main = readModuleSource(new URL("../electron/main.mts", import.meta.url));
const hostContext = readSource(new URL("../electron/host/context.mts", import.meta.url));
const hostAuditService = readSource(new URL("../electron/host/services/audit.mts", import.meta.url));
const hostSettingsService = readSource(new URL("../electron/host/services/settings.mts", import.meta.url));
const hostSessionsService = readSource(new URL("../electron/host/services/session-archive.mts", import.meta.url));
const hostAgentService = readSource(new URL("../electron/host/services/agent.mts", import.meta.url));
const runtimeDomainsSource = readSource(new URL("../electron/host/services/runtime-domains.mts", import.meta.url));
const rulesIpcSource = readSource(new URL("../electron/host/plugins/rules-ipc.mts", import.meta.url));
const rulesServiceSource = readSource(new URL("../electron/host/services/rules.mts", import.meta.url));
const inboxServiceSource = readSource(new URL("../electron/host/services/inbox.mts", import.meta.url));
const inboxIpcSource = readSource(new URL("../electron/host/plugins/inbox-ipc.mts", import.meta.url));
const skillsIpcSource = readSource(new URL("../electron/host/plugins/skills-ipc.mts", import.meta.url));
const gitIpcSource = readSource(new URL("../electron/host/plugins/git-ipc.mts", import.meta.url));
const tracesIpcSource = readSource(new URL("../electron/host/plugins/traces-ipc.mts", import.meta.url));
const usageHooksIpcSource = readSource(new URL("../electron/host/plugins/usage-hooks-ipc.mts", import.meta.url));
const auditIpcSource = readSource(new URL("../electron/host/plugins/audit-ipc.mts", import.meta.url));
const windowIpcSource = readSource(new URL("../electron/host/plugins/window-ipc.mts", import.meta.url));
const attachmentsIpcSource = readSource(new URL("../electron/host/plugins/attachments-ipc.mts", import.meta.url));
const clipboardIpcSource = readSource(new URL("../electron/host/plugins/clipboard-ipc.mts", import.meta.url));
const workspaceIpcSource = readSource(new URL("../electron/host/plugins/workspace-ipc.mts", import.meta.url));
const appUpdateIpcSource = readSource(new URL("../electron/host/plugins/app-update-ipc.mts", import.meta.url));
const localModelsIpcSource = readSource(new URL("../electron/host/plugins/local-models-ipc.mts", import.meta.url));
const speechIpcSource = readSource(new URL("../electron/host/plugins/speech-ipc.mts", import.meta.url));
const settingsIpcSource = readSource(new URL("../electron/host/plugins/settings-ipc.mts", import.meta.url));
const sessionsIpcSource = readSource(new URL("../electron/host/plugins/sessions-ipc.mts", import.meta.url));
const appIpcSource = readSource(new URL("../electron/host/plugins/app-ipc.mts", import.meta.url));
const appearanceIpcSource = readSource(new URL("../electron/host/plugins/appearance-ipc.mts", import.meta.url));
const browserIpcSource = readSource(new URL("../electron/host/plugins/browser-ipc.mts", import.meta.url));
const browserControlIpcSource = readSource(new URL("../electron/host/plugins/browser-control-ipc.mts", import.meta.url));
const browserImportIpcSource = readSource(new URL("../electron/host/plugins/browser-import-ipc.mts", import.meta.url));
const agentIpcSource = readSource(new URL("../electron/host/plugins/agent-ipc.mts", import.meta.url));
const skillsServiceSource = readSource(new URL("../electron/host/services/skills.mts", import.meta.url));
const officeSkillsSource = readSource(new URL("../electron/host/office-skills.json", import.meta.url));
const agent = readModuleSource(new URL("../electron/agent.mts", import.meta.url));
const browserSource = readSource(new URL("../electron/browser.mts", import.meta.url));
const browserImport = readSource(new URL("../electron/browser-import.mts", import.meta.url));
const localstorageImport = readSource(new URL("../electron/localstorage-import.mts", import.meta.url));
const settingsStorage = readSource(new URL("../electron/settings.mts", import.meta.url));
const appUpdater = readSource(new URL("../electron/app-updater.mts", import.meta.url));
const releaseWorkflow = readSource(new URL("../.github/workflows/release.yml", import.meta.url));
const afterPack = readSource(new URL("../build/afterPack.cjs", import.meta.url));
const packageJson = readSource(new URL("../package.json", import.meta.url));
const providers = readSource(new URL("../src/providers.ts", import.meta.url));
const types = readSource(new URL("../src/types.ts", import.meta.url));
const markdownLiveEditor = readSource(new URL("../src/markdownLiveEditor.ts", import.meta.url));
const styles = readStylesSource(new URL("../src/styles.css", import.meta.url));
const fileBrowserCss = readSource(new URL("../src/fileBrowser.css", import.meta.url));
const fileBrowserToolbar = readSource(new URL("../src/FileBrowserToolbar.tsx", import.meta.url));
const fileTextEditor = readSource(new URL("../src/FileTextEditor.tsx", import.meta.url));
const html = readSource(new URL("../index.html", import.meta.url));

test("desktop controls are connected across renderer, preload, and main process", () => {
  for (const action of ["chooseAttachments", "saveClipboardImage", "readClipboardText", "writeClipboardText", "transcribeAudio", "readAudioAttachment"]) {
    assert.match(app, new RegExp(`dyworker\\??\\.${action}`));
    assert.match(preload, new RegExp(`${action}:`));
  }
  assert.match(attachmentsIpcSource, /trustedHandle\("attachments:choose"/);
  assert.match(main, /ctx\.plugin\(attachmentsIpcPlugin\(/);
  assert.match(attachmentsIpcSource, /trustedHandle\("attachments:save-clipboard-image"/);
  assert.match(clipboardIpcSource, /trustedHandle\("clipboard:read-text"/);
  assert.match(clipboardIpcSource, /trustedHandle\("clipboard:write-text"/);
  assert.match(speechIpcSource, /trustedHandle\("voice:transcribe"/);
  assert.match(speechIpcSource, /trustedHandle\("audio:read-attachment"/);
});

test("内置本地审核模型的下载与进度链路贯穿三端", () => {
  for (const action of ["getReviewerLocalStatus", "downloadReviewerLocalModel", "chooseReviewerLocalDir", "onReviewerLocalDownloadProgress"]) {
    assert.match(app, new RegExp(`dyworker\\??\\.${action}`));
    assert.match(preload, new RegExp(`${action}:`));
  }
  assert.match(localModelsIpcSource, /trustedHandle\("reviewer-local:status"/);
  assert.match(localModelsIpcSource, /trustedHandle\("reviewer-local:download"/);
  assert.match(localModelsIpcSource, /trustedHandle\("reviewer-local:choose-dir"/);
  assert.match(localModelsIpcSource, /reviewer-local:download-progress/);
  assert.match(main, /configureLocalReviewer\(/);
  assert.match(main, /applyReviewerModelDir\(/);
  assert.match(main, /resetLocalReviewerEngine\(\)/);
});

test("本地语音转写引擎（Qwen3-ASR）的下载、设置与转写链路贯穿三端", () => {
  for (const action of ["getVoiceLocalStatus", "downloadVoiceLocalModel", "chooseVoiceLocalDir", "onVoiceLocalDownloadProgress"]) {
    assert.match(app, new RegExp(`dyworker\\??\\.${action}`));
    assert.match(preload, new RegExp(`${action}:`));
  }
  assert.match(localModelsIpcSource, /trustedHandle\("voice-local:status"/);
  assert.match(localModelsIpcSource, /trustedHandle\("voice-local:download"/);
  assert.match(localModelsIpcSource, /trustedHandle\("voice-local:choose-dir"/);
  assert.match(localModelsIpcSource, /voice-local:download-progress/);
  // 转写主链路：本地引擎分支走 transcribeWithLocalAsr，云引擎保持原路径
  assert.match(main, /transcriptionEngine.*===.*"local"/);
  assert.match(main, /transcribeWithLocalAsr\(/);
  // 模型目录与审核模型同款策略：读取与保存设置时即时应用，下载前先落最新目录
  assert.match(settingsIpcSource, /applyAsrSettings\(settings\)/);
  // 渲染端本地引擎把录音转成 16k 单声道 WAV；引擎选择与下载入口在设置里
  assert.match(app, /blobToWavMono\(blob, 16000\)/);
  assert.match(app, /transcriptionEngine === "local"/);
  assert.match(app, /downloadVoiceLocalModel/);
  assert.match(settingsStorage, /normalizeTranscriptionEngine/);
  // 输入框里有语音输入开关，接通 toggleVoiceInput，并带录音/转写状态样式
  assert.match(app, /onClick=\{\(\) => void toggleVoiceInput\(\)\}/);
  assert.match(app, /voice-button \$\{voiceState === "recording" \? "recording" : ""\}/);
});

test("本地语音合成引擎（Qwen3-TTS）的下载、设置与合成链路贯穿三端", () => {
  for (const action of ["getTtsLocalStatus", "downloadTtsLocalModel", "chooseTtsLocalDir", "chooseTtsVoice", "readTtsVoiceFile", "writeTtsVoiceFile", "speakText", "onTtsLocalDownloadProgress"]) {
    assert.match(app, new RegExp(`dyworker\\??\\.${action}`));
    assert.match(preload, new RegExp(`${action}:`));
  }
  assert.match(localModelsIpcSource, /trustedHandle\("tts-local:status"/);
  assert.match(localModelsIpcSource, /trustedHandle\("tts-local:download"/);
  assert.match(localModelsIpcSource, /trustedHandle\("tts-local:choose-dir"/);
  assert.match(localModelsIpcSource, /trustedHandle\("tts-local:choose-voice"/);
  assert.match(localModelsIpcSource, /trustedHandle\("tts-local:read-voice"/);
  assert.match(localModelsIpcSource, /trustedHandle\("tts-local:write-voice"/);
  assert.match(speechIpcSource, /trustedHandle\("tts:speak"/);
  assert.match(localModelsIpcSource, /tts-local:download-progress/);
  // 合成主链路：本地引擎分支走 synthesizeWithLocalTts，云引擎保持原 /audio/speech 路径
  assert.match(main, /normalizeTtsEngine/);
  assert.match(main, /synthesizeWithLocalTts\(/);
  assert.match(settingsIpcSource, /applyTtsSettings\(settings\)/);
  // 引擎二进制与 ASR 共用同一份 llama.cpp 运行时
  assert.match(localModelsIpcSource, /downloadLocalAsrRuntime\(/);
  assert.match(app, /ttsEngine === "local"/);
  assert.match(app, /downloadTtsLocalModel/);
  assert.match(settingsStorage, /normalizeTtsEngine/);
});

test("消息框可以把剪贴板图片加入待发送附件", () => {
  assert.match(app, /onPaste=\{\(event\) => void handleComposerPaste\(event\)\}/);
  assert.match(app, /getAsFile\(\)/);
  assert.match(app, /已粘贴剪贴板图片/);
  assert.match(preload, /saveClipboardImage: \(payload\)/);
  assert.match(styles, /\.attachment-preview-image/);
});

test("首次启动必须选择身份,并可在设置中重新选择", () => {
  assert.match(app, /IdentitySetupDialog/);
  assert.match(app, /首次使用/);
  assert.match(app, /通用身份/);
  assert.match(app, /政府单位/);
  assert.match(app, /identitySetupOpen/);
  assert.match(app, /identity: null/);
  assert.match(app, /助手身份/);
  assert.match(styles, /\.identity-dialog/);
  assert.match(settingsStorage, /normalizeIdentity/);
  assert.match(settingsStorage, /identity: normalized\.identity/);
  // 签名身份变化导致密钥暂时解不开时，迁移/保存都必须保留旧密文而非写空值（否则密钥永久丢失）
  assert.match(settingsStorage, /preserveUndecryptableSecrets/);
  // 该回写逻辑已收编进 cordis 宿主的 SettingsService（main 经 ctx.settings 消费）
  assert.match(hostSettingsService, /preserveUndecryptableSecrets\(serializeSettings/);
});

test("身份会切换代理的默认工作语境", () => {
  const agent = readModuleSource(new URL("../electron/agent.mts", import.meta.url));
  assert.match(agent, /settings\?\.identity/);
  assert.match(agent, /面向个人、企业、开发者和各类组织/);
  assert.match(agent, /governmentMode/);
  assert.match(agent, /# 公文与政府事务/);
});

test("Responses 端点不会把语音转写请求误发到模型地址", () => {
  assert.match(main, /completions\\\/\?\$\/\.test\(url\.pathname\)\) return ""/);
});

test("composer preserves input method composition before keyboard submission", () => {
  assert.match(app, /onCompositionStart=/);
  assert.match(app, /onCompositionEnd=/);
  assert.match(app, /nativeEvent\.isComposing/);
  assert.match(app, /keyCode === 229/);
});

test("conversation tasks can run concurrently without leaking runtime state", () => {
  assert.match(app, /setRunningSessionIds/);
  assert.match(app, /runningSessionIds\.has\(activeSession\.id/);
  assert.match(app, /pendingApprovals\[activeSession\.id/);
  assert.match(app, /sessionAgentEvent\.sessionId !== taskSessionId \|\| sessionAgentEvent\.runId !== taskRunId/);
  assert.match(app, /cancelTask\(activeSession\.id, runId\)/);
  assert.match(app, /runningRunIdsRef\.current\.set\(taskSessionId, taskRunId\)/);
  assert.match(app, /agentUnsubscribeRefs\.current\.set\(taskRunId, unsubscribeAgent\)/);
  assert.doesNotMatch(app, /\|\| busy \|\|/);
  assert.match(main, /const activeAgents = new Map\(\)/);
  // 会话占用判定统一走 isSessionBusy（前台 run ∪ 自动唤醒续跑）：唤醒续跑不登记
  // activeAgents，只看 activeAgents 会让续跑期间的消息并发起第二个 run
  assert.match(main, /const isSessionBusy = \(sessionId\) => activeAgents\.has\(String\(sessionId\)\) \|\| wakeRuns\.has\(String\(sessionId\)\)/);
  assert.match(main, /if \(isSessionBusy\(sessionId\)\) return \{ ok: false, error: "这个任务还在执行/);
  assert.match(main, /activeAgents\.set\(sessionId, agentState\)/);
  assert.match(main, /activeAgents\.delete\(sessionId\)/);
  assert.match(main, /sender\.send\("agent:event", \{ sessionId, runId, event: agentEvent \}\)/);
  assert.match(main, /activeAgents\.set\(sessionId, agentState\);\n\s*trackTaskStart\(\);\n\s*try \{/);
  assert.match(agentIpcSource, /agentState\.abortController\.abort\(\)/);
  // 用户停止任务时撤回已登记的唤醒：入口提供 onCancelled，服务在取消检查后调用
  // 唤醒撤回已上收 ctx.scheduler
  assert.match(main, /onCancelled: \(\) => ctx\.scheduler\.cancelForSession\(sessionId\)/);
  assert.match(hostAgentService, /if \(isCancelled\(\)\) \{\s*await options\.onCancelled\?\.\(\)/);
  // 停止要立刻生效：运行中的命令进程组随取消信号被终止，而不是等 120s 超时
  assert.match(agent, /new Workspace\(workspacePath, \{ trustTempDirs, signal: cancellationSignal, isCancelled \}\)/);
  assert.match(agent, /任务已停止，命令被终止/);
  assert.match(agent, /process\.kill\(-child\.pid, "SIGKILL"\)/);
  assert.match(main, /const mcpClientConnections = new Map\(\)/);
  assert.match(main, /if \(pendingConnection\) return pendingConnection/);
  assert.match(preload, /cancelTask: \(sessionId, runId\)/);
  assert.match(app, /shouldScrollToBottomRef\.current !== activeId/);
  // 流式期间禁止反复触发"滚到底部"：patchAssistant 每个流式分片都会执行,
  // 若在这里重置 shouldScrollToBottomRef,会让会话视口反复平滑拉回底部,跟用户抢滚动条
  assert.doesNotMatch(app, /patchAssistant = \(updater[\s\S]{0,400}?shouldScrollToBottomRef/);
  assert.match(app, /sessionNotices\[activeSession\.id\]/);
  assert.match(app, /sessionErrors\[activeSession\.id\]/);
});

test("任务运行期间发送消息进入会话队列，排队消息未执行前可编辑或取消", () => {
  // 主进程：同一会话已有任务时入队并立即返回 queued，任务结束后自动推进下一条
  assert.match(main, /const sessionQueue = new SessionQueue\(\)/);
  assert.match(agentIpcSource, /sessionQueue\.push\(\{ sessionId, runId, payload, sender: event\.sender \}\)/);
  assert.match(agentIpcSource, /queued: true, runId/);
  assert.match(main, /drainSessionQueue\(sessionId\)/);
  assert.match(main, /queue-start/, "队列项开始执行时通知渲染端");
  assert.match(main, /queuedPayloadFromSession/, "执行前从会话存档取排队消息的最新内容");
  assert.match(main, /messages\.slice\(0, queuedIndex \+ 1\)/, "只截取到本条排队消息，不提前带入后面的排队消息");
  assert.match(agentIpcSource, /trustedHandle\("agent:remove-queued"/);
  // 立即执行：提到队首 + 取消当前任务，复用既有出队链路
  assert.match(agentIpcSource, /trustedHandle\("agent:run-queued-now"/);
  assert.match(agentIpcSource, /sessionQueue\.promote\(sessionId, runId\)/);
  // 预加载桥接
  assert.match(preload, /removeQueuedTask/);
  assert.match(preload, /agent:remove-queued/);
  assert.match(preload, /runQueuedTaskNow/);
  assert.match(preload, /agent:run-queued-now/);
  // 渲染端：运行中允许发送、排队状态与编辑/取消入口
  assert.match(app, /queuedRunIds/);
  assert.match(app, /agentEvent\.type === "queued"/);
  assert.match(app, /agentEvent\.type === "queue-start"/);
  assert.match(app, /activeTaskRunning && !queueSupported/);
  assert.match(app, /排队中的消息允许编辑/);
  assert.match(app, /editingQueuedRunId/);
  assert.match(app, /取消排队/);
  assert.match(app, /removeQueuedTask\(/);
  assert.match(app, /排队中/);
  // 排队消息不插进对话流渲染，统一收在输入框上方的队列卡片（对照 Codex）
  assert.match(app, /activeQueuedMessages/);
  assert.match(app, /不渲染在对话流里/);
  assert.match(app, /queue-card/);
  assert.match(app, /立即执行/);
  assert.match(app, /runQueuedMessageNow/);
  assert.match(app, /runQueuedTaskNow\(/);
  assert.match(app, /removeQueuedMessage/);
  // 立即执行不允许静默失败：点击即给反馈，invoke 异常显示可见错误而不是无反应
  assert.match(app, /正在停下当前任务，马上执行这条消息…/);
  assert.match(app, /这条消息已不在排队中，无法立即执行/);
  assert.match(app, /立即执行失败：/);
  // 提示条不被错误提示遮挡：error 存在时 notice 也要能显示出来
  assert.doesNotMatch(app, /!error && !activeSessionError && \(notice/);
  assert.match(app, /queueMenuRunId/);
  assert.match(app, /编辑内容（保持排队位置）/);
  assert.match(styles, /\.queue-card/);
  assert.match(styles, /\.queue-card-steer/);
  // 队列消息的监听器保留到真正执行完成，避免排队期间被提前取消
  assert.match(app, /排队消息的监听器一直保留到真正执行完成/);
  assert.match(app, /非排队消息的监听器在此收尾/);
});

test("待发消息与挂起唤醒提示独立成列表收在输入框上方，不与输入框混在同一张卡片", () => {
  const pendingAt = app.indexOf('className="composer-pending"');
  const composerAt = app.indexOf("className={`composer-card");
  const queueAt = app.indexOf('className="queue-card"');
  const sleepAt = app.indexOf('className="sleep-card"');
  assert.ok(pendingAt > 0, "必须存在待发送列表容器");
  assert.ok(composerAt > pendingAt, "待发送列表必须排在输入框卡片之前（位于输入框上方）");
  assert.ok(queueAt > pendingAt && queueAt < composerAt, "排队消息必须收在上方列表里，不能嵌进输入框卡片");
  assert.ok(sleepAt > pendingAt && sleepAt < composerAt, "挂起唤醒提示必须收在上方列表里，不能嵌进输入框卡片");
  assert.match(app, /aria-label="待发送列表"/);
  assert.match(app, /className="queue-card-head"/);
  // 计划条可能出现在列表与输入框之间，三者必须保持独立间距。
  const pendingRule = /\.composer-pending\s*\{([^}]*)\}/.exec(styles)?.[1] || "";
  assert.match(pendingRule, /width:\s*min\(940px,\s*76%\)/);
  assert.match(pendingRule, /margin-bottom:\s*10px/);
  assert.match(pendingRule, /pointer-events:\s*auto/);
  assert.doesNotMatch(styles, /\.composer-pending > :last-child\s*\{/);
  // 悬浮在对话流上方的卡片必须有加浓托底，半透明模式下不能透成一片
  assert.match(appearanceCss, /html\[data-translucent="true"\] \.sleep-card\s*\{[^}]*background:\s*var\(--card-raised, var\(--card\)\)/);
});

test("多轮任务会保存并传递上一轮工作记录", () => {
  assert.match(app, /workingContext/);
  assert.match(app, /workingContext: updatedSession\.workingContext/);
  assert.match(main, /workingContext: String\(payload\?\.workingContext \|\| ""\)/);
  assert.match(agent, /前几轮已经完成的工作记录/);
  assert.match(agent, /buildWorkingContext/);
});

test("应用更新基于 GitHub 标签，并贯通界面、预加载和主进程", () => {
  assert.match(packageJson, /"provider": "github"/);
  assert.match(packageJson, /"owner": "richardguancn"/);
  assert.match(packageJson, /"repo": "dyworker"/);
  assert.match(packageJson, /"tagNamePrefix": "v"/);
  assert.match(releaseWorkflow, /tags:\s*\n\s*- "v\*"/);
  assert.match(releaseWorkflow, /tag_version=.*GITHUB_REF_NAME#v/);
  assert.match(releaseWorkflow, /gh release create/);
  assert.match(appUpdater, /isReleaseTagForVersion/);
  assert.match(appUpdater, /parseGithubUpdateUrl/);
  assert.match(appUpdater, /setFeedURL/);
  assert.match(main, /createUpdaterController/);
  assert.match(main, /storedSettings\.updateUrl/);
  assert.match(main, /appUpdater\.getUpdateUrl\(\)/);
  assert.match(main, /appUpdater\.configure\(updateUrl\)/);
  assert.match(appUpdateIpcSource, /trustedHandle\("app-update:check"/);
  assert.match(main, /updater\.autoDownload = false/);
  // electron-updater 动态加载：缺失时只禁用自动更新，不影响窗口启动
  assert.match(main, /loadElectronUpdater/);
  assert.match(main, /module\.autoUpdater \|\| module\.default\?\.autoUpdater/);
  assert.match(main, /electron-updater 不可用，自动更新已禁用/);
  assert.match(main, /createWindow\(\)[\s\S]*loadElectronUpdater\(\)/);
  assert.match(packageJson, /"electron-updater"/);
  assert.match(preload, /onAppUpdateStatus/);
  assert.match(preload, /downloadAppUpdate/);
  assert.match(app, /AppUpdateDialog/);
  assert.match(app, /checkForAppUpdate/);
  assert.match(app, /更新地址/);
  assert.match(app, /draft\.updateUrl/);
  assert.match(settingsStorage, /updateUrl/);
  // macOS 无证书构建：afterPack 里 ad-hoc 重签名（Electron 自带 linker 签名过不了 ShipIt 深度校验），
  // 指定要求锚定 bundle identifier（默认 cdhash 每次构建都变，更新校验必然失败），
  // 并在构建期就做 codesign --verify，签名不合格直接失败
  assert.match(packageJson, /"afterPack": "build\/afterPack\.cjs"/);
  assert.match(afterPack, /--force/);
  assert.match(afterPack, /--deep/);
  assert.match(afterPack, /--sign", "-"/);
  assert.match(afterPack, /-r=designated => identifier/);
  assert.match(afterPack, /--verify/);
  assert.match(afterPack, /CSC_LINK/);
  // 旧版本签名校验过旧无法自动升级时，给出可操作的指引而不是原始英文报错
  assert.match(appUpdater, /did not pass validation/);
  assert.match(appUpdater, /手动安装一次后，之后的版本即可正常自动更新/);
  // Linux deb 更新 pkexec 提权失败（126/127：无 polkit 认证代理或授权取消）时，给出可操作的指引
  assert.match(appUpdater, /exited with code 12\[67\]/);
  assert.match(appUpdater, /polkit 认证代理/);
  // 更新错误常带无空格的长 URL/路径，对话框文本必须允许任意位置断行，否则会撑出窗口
  assert.match(styles, /\.app-update-copy[\s\S]*?overflow-wrap:\s*anywhere/);
});

test("opening a conversation starts at the latest message", () => {
  assert.match(app, /scrollTo\(\{ top: viewport\.scrollHeight \}\)/);
});

test("任务完成时保持工作计划实际进度不盲目标记完成", () => {
  assert.match(app, /const plan = result\.plan\?\.length \? result\.plan : current\.plan;/);
  assert.match(app, /<PlanProgress running=\{activeTaskRunning\} message=\{activeSession\?\.messages\[streamingAssistantIndex\]\}/);
  assert.match(app, /taskStatus: result\.status/);
  assert.match(main, /const finalPlan = plan;/);
  assert.doesNotMatch(main, /finalResult\.plan\.map\(\(step\) => \(\{ \.\.\.step, status: "completed" \}\)\)/);
});

test("workspace files can be dragged into the composer as references", () => {
  assert.match(app, /WORKSPACE_FILE_DRAG_TYPE/);
  assert.match(app, /draggable=\{!isDirectory\}/);
  assert.match(app, /onDrop=\{handleComposerDrop\}/);
  // 拖拽/@引用统一走内联 token 插入，不再堆成附件 chip
  assert.match(app, /insertFileToken\(file\)/);
  assert.match(app, /const insertFileToken = \(file: WorkspaceEntry\)/);
});

test("@ 引用文件按顺序内联展示，输入 / 可继续过滤路径", () => {
  // @ 查询允许包含 /：输入路径分隔符不再中断候选菜单
  assert.match(app, /@\(\[\^\\s@\]\*\)\$/);
  // 候选菜单选中后在 @ 位置原地插入「@文件名 」token
  assert.match(app, /const token = `@\$\{item\.file\.name\} `/);
  assert.match(app, /mentionTokenPathsRef/);
  // 发送时按出现顺序把 token 解析成内联引用附件
  assert.match(app, /inlineRef: true/);
  // 输入框镜像层给 token 画高亮底色；气泡正文同步内联高亮，不再重复渲染 chip
  assert.match(app, /composer-mirror/);
  // 镜像层与气泡共用 renderInlineTokens：@文件 与 /技能 token 都内联高亮
  assert.match(app, /renderInlineTokens\(composer, activeTokenNames, activeSkillNames/);
  assert.doesNotMatch(app, /renderFileTokenText/);
  assert.match(app, /attachment\.inlineRef/);
  assert.match(styles, /\.composer-mirror/);
  assert.match(styles, /\.file-token/);
  assert.match(styles, /\.skill-token/);
});

test("文本中间也能触发 @ 与 / 候选菜单，引用文件可点击打开", () => {
  // onChange 必须带上光标位置：只在文本末尾触发是 bug，中间输入 @ / 也要弹候选
  assert.match(app, /updateComposer\(event\.target\.value, event\.target\.selectionStart/);
  // 光标点击移动时同步候选菜单（点回 token 后面重新唤起，移开关闭）
  assert.match(app, /onSelect=\{\(event\)/);
  // updateComposer 以传入光标为准检测触发 token，而不是文本末尾
  assert.match(app, /const position = Math\.min\(Math\.max\(caret \?\? value\.length/);
  // 气泡里的 @文件 token 点击打开：优先用消息记录的内联附件路径
  assert.match(app, /const openMessageFile = \(name: string\)/);
  assert.match(app, /onFileToken=\{openMessageFile\}/);
  assert.match(app, /attachment\.inlineRef && attachment\.name === name/);
  assert.match(styles, /\.file-token\.clickable/);
  // /技能 token 内联融合在正文里；只有旧消息（正文无 token）才退回 chip
  assert.match(app, /legacySkillChips/);
  assert.match(app, /skillNames=\{messageSkillNames\}/);
});

test("@ 可引用历史会话：候选列出、内联 token、发送附带摘要、气泡可点击跳转", () => {
  // 会话 token 用 @「标题」定界：标题可含空格，不与 @文件 的 \S 正则互相截断
  assert.match(app, /const SESSION_TOKEN_REGEX = \/@「\(\[\^「」@\]\+\)」\/g/);
  // @ 候选里混排历史会话（排除当前会话/空会话/已归档），置顶与最近更新优先，上限 4 条
  assert.match(app, /session\.messages\.length > 0 && !session\.archived && session\.id !== activeSession\?\.id/);
  assert.match(app, /id: `session:\$\{session\.id\}`/);
  // 选中后在 @ 位置原地插入 token，并记录 标题→id（同名会话不串）
  assert.match(app, /const token = `@「\$\{session\.title\}」 `/);
  assert.match(app, /sessionTokenIdsRef\.current\.set\(session\.title, session\.id\)/);
  // 发送时解析 token：sessionRefs 随消息落盘，摘要块拼进 content 发给模型，正文保留 token 作 displayContent
  assert.match(app, /const resolvedSessionRefs: Array<\{ id: string; title: string \}> = \[\]/);
  assert.match(app, /formatSessionReference\(session\)/);
  assert.match(app, /content: skillsBlock \+ modelContent \+ pastedText \+ annotationText \+ sessionText/);
  assert.match(app, /sessionRefs\.length \? \{ sessionRefs \} : \{\}/);
  assert.match(types, /sessionRefs\?: Array<\{ id: string; title: string \}>/);
  // 摘要块带尾部对话与 read_session 指引，且受字符预算约束，不整段灌历史
  assert.match(app, /SESSION_REF_TOTAL_CHARS/);
  assert.match(app, /read_session 工具按 sessionId=/);
  // 镜像层与气泡共用 renderInlineTokens 高亮会话 token；气泡点击切到被引会话
  assert.match(app, /sessionTitles: activeSessionTitles/);
  assert.match(app, /const openMessageSession = \(title: string\)/);
  assert.match(app, /sessionTitles=\{messageSessionTitles\}/);
  assert.match(styles, /\.session-token/);
});

test("消息支持复制、时间显示和编辑后重新发送", () => {
  assert.match(app, /formatMessageTime/);
  assert.match(app, /copyMessage/);
  assert.match(app, /className="message-actions user"/);
  assert.match(app, /className="message-actions assistant"/);
  assert.match(app, /hideAssistantActions/);
  // 仍在输出中的助手消息（无终态 taskStatus）不显示时间/复制行；不能按末尾下标判断（后面可能有排队占位）
  assert.match(app, /streamingAssistantIndex/);
  assert.match(app, /!message\.taskStatus/);
  assert.doesNotMatch(app, /index === activeSession\.messages\.length - 1/);
  assert.match(app, /startMessageEdit/);
  assert.match(app, /setEditingMessage\(null\)/);
  assert.match(app, /activeSession\.messages\.slice\(0, editingMessage\.messageIndex\)/);
  assert.match(app, /重新发送/);
  assert.match(preload, /readWorkspaceMarkdown/);
  assert.match(styles, /\.message-actions/);
});

test("文件面板为左右分栏，Markdown 即时渲染编辑（Codex 式）", () => {
  assert.match(app, /isMarkdownFile/);
  assert.match(app, /previewKind === "markdown" \? window\.dyworker\?\.readWorkspaceMarkdown : window\.dyworker\?\.readWorkspaceFile/);
  assert.match(app, /function FilesSplitPanel/);
  assert.match(app, /从工作区目录树中选择文件/);
  // CodeMirror 装饰渲染编辑器按文件挂载，源码即文档
  assert.match(app, /function MarkdownLiveEditorPane/);
  assert.match(app, /<MarkdownLiveEditorPane\n\s*key=\{selection\.path\}/);
  assert.match(app, /import\("[^"]*markdownLiveEditor"\)/);
  assert.match(app, /plainSource=\{showSource\}/);
  assert.match(workspaceIpcSource, /trustedHandle\("workspace:read-markdown"/);
  assert.match(workspaceIpcSource, /return readWorkspaceMarkdown\(/);
  assert.match(styles, /\.file-split/);
  assert.match(styles, /\.markdown-live-editor/);
});

test("Markdown 编辑器：行首光标透视源码，其余行隐藏语法标记按渲染态编辑", () => {
  // CodeMirror 6 + lezer markdown（GFM 表格/任务列表/删除线）
  assert.match(markdownLiveEditor, /createMarkdownLiveEditor/);
  assert.match(markdownLiveEditor, /markdown\(\{ extensions: GFM \}\)/);
  assert.match(markdownLiveEditor, /Decoration\.set/);
  // 行首透视：光标为空选区且落在行首缩进范围内；未聚焦时整篇保持渲染态
  assert.match(markdownLiveEditor, /function lineRevealsSource/);
  assert.match(markdownLiveEditor, /r\.empty && r\.anchor >= start && r\.anchor <= end && r\.head >= start && r\.head <= end/);
  assert.match(markdownLiveEditor, /if \(!focused\) return false;/);
  // 语法标记零宽隐藏 + 渲染样式装饰
  assert.match(markdownLiveEditor, /Decoration\.replace\(\{\}\)/);
  assert.match(markdownLiveEditor, /"cm-md-strong"/);
  assert.match(markdownLiveEditor, /"cm-md-inlinecode"/);
  assert.match(markdownLiveEditor, /`cm-md-h\$\{level\}`/);
  assert.match(markdownLiveEditor, /cm-md-codeblock/);
  // 围栏代码块：光标不在块内时隐藏首尾围栏行
  assert.match(markdownLiveEditor, /fencesVisible = selectionTouches\(node\.from, node\.to\)/);
  // GFM 表格：光标不在表格内时整块替换为真实表格，点击表格进入源码编辑
  assert.match(markdownLiveEditor, /class TableWidget extends WidgetType/);
  assert.match(markdownLiveEditor, /parseMarkdownTable/);
  assert.match(markdownLiveEditor, /cm-md-table-widget/);
  assert.match(styles, /\.cm-md-table-widget table/);
  // 「查看源代码」纯源码模式经 Compartment 热切换
  assert.match(markdownLiveEditor, /setPlainSource/);
  assert.match(markdownLiveEditor, /renderCompartment\.reconfigure/);
  // Ctrl/Cmd+S 立即落盘走 onSaveRequest
  assert.match(markdownLiveEditor, /"Mod-s"/);
  assert.match(app, /onSaveRequest=\{\(\) => void flushSaves\(\)\}/);
});

test("文本文件打开即编辑并自动保存：面包屑与文件筛选（Codex 风格）", () => {
  assert.match(app, /isTextPreviewFile/);
  assert.match(app, /TEXT_PREVIEW_EXTENSIONS/);
  // 打开即编辑：不再有独立编辑按钮，编辑器直接可编辑
  assert.match(app, /FileTextEditor/);
  assert.match(fileTextEditor, /className="file-text-editor"/);
  assert.match(fileTextEditor, /EditorView\.editable\.of\(!readOnly\)/);
  assert.doesNotMatch(app, /CodeView/);
  assert.doesNotMatch(app, /highlight\.js\/lib\/common/);
  // 自动保存：防抖落盘 + 切文件/卸载前冲刷 + 崩溃备份草稿
  assert.match(app, /flushSaves/);
  assert.match(app, /scheduleSave/);
  assert.match(app, /pendingSavesRef/);
  assert.match(app, /writeWorkspaceFile/);
  assert.match(app, /FILE_DRAFTS_KEY/);
  assert.match(app, /file-save-state/);
  assert.match(app, /codeBreadcrumbSegments/);
  // 「打开」按钮改为在系统文件管理器中定位文件所在目录（shell.showItemInFolder）
  assert.match(fileBrowserToolbar, /revealInFolder/);
  assert.match(fileBrowserToolbar, /打开所在文件夹/);
  // markdown 默认即时渲染编辑，可切换纯源码编辑
  assert.match(fileBrowserToolbar, /查看源代码/);
  assert.match(fileBrowserToolbar, /查看预览/);
  // 右侧文件树显示开关（默认开启）与拖拽调宽分隔条
  assert.match(app, /treeVisible/);
  assert.match(fileBrowserToolbar, /隐藏文件树/);
  assert.match(app, /file-split-resizer/);
  assert.match(preload, /revealInFolder/);
  assert.match(workspaceIpcSource, /trustedHandle\("workspace:reveal"/);
  assert.match(workspaceIpcSource, /shell\.showItemInFolder/);
  assert.match(styles, /\.file-split-resizer/);
  assert.match(app, /filterWorkspaceEntries/);
  assert.match(app, /筛选文件…/);
  assert.match(app, /forceExpand/);
  assert.match(preload, /readWorkspaceFile/);
  assert.match(workspaceIpcSource, /trustedHandle\("workspace:read-file"/);
  assert.match(styles, /\.file-save-state/);
  assert.match(styles, /\.code-breadcrumb/);
  assert.match(styles, /\.tool-file-filter/);
});

test("文件浏览工具栏补齐复制路径、打开方式和更多菜单（对照参考界面）", () => {
  // 面包屑 + 复制路径（三种路径可选）+ 文件查找/预览 + 更多 + 打开 + 文件树
  assert.match(fileBrowserToolbar, /file-browser-breadcrumb/);
  assert.match(fileBrowserToolbar, /复制路径/);
  assert.match(fileBrowserToolbar, /绝对路径/);
  assert.match(fileBrowserToolbar, /相对于项目的路径/);
  assert.match(fileBrowserToolbar, /相对于仓库根目录/);
  assert.match(fileBrowserToolbar, /复制文件内容/);
  assert.match(fileBrowserToolbar, /启用自动换行/);
  assert.match(fileBrowserToolbar, /禁用自动换行/);
  assert.match(fileBrowserToolbar, /打开方式/);
  assert.match(fileBrowserToolbar, /默认应用/);
  assert.match(fileBrowserToolbar, /终端/);
  assert.match(fileBrowserToolbar, /另存为…/);
  // 复制结果有回执，失败有原因
  assert.match(fileBrowserToolbar, /已复制/);
  assert.match(fileBrowserToolbar, /file-browser-action-error/);
  // 工具栏不再有独立的查找/预览按钮，markdown 的源码切换放进「更多」菜单
  assert.doesNotMatch(fileBrowserToolbar, /<FileSearch size=\{18\} \/>/);
  assert.doesNotMatch(fileBrowserCss, /\.file-browser-pill\.icon\.square/);
  assert.match(fileBrowserToolbar, /onToggleSource && <button role="menuitem"/);
  // 「打开」显示文件默认应用的图标，取不到时回退到通用图标
  assert.match(fileBrowserToolbar, /fileAppIcon/);
  assert.match(fileBrowserToolbar, /file-browser-app-icon/);
  assert.match(fileBrowserCss, /\.file-browser-app-icon/);
  // 菜单按内容自适应宽度，并按面板与窗口收边
  assert.match(fileBrowserCss, /width: max-content/);
  assert.match(fileBrowserToolbar, /getBoundingClientRect\(\)\.width/);
  assert.match(fileBrowserToolbar, /file-browser-menu/);
  // 文件浏览页和独立预览页共用同一套工具栏
  assert.match(app, /<FileBrowserToolbar/);
  assert.match(readSource(new URL("../src/FilePreviewPanel.tsx", import.meta.url)), /<FileBrowserToolbar/);
  // 主进程通道：路径解析、终端、另存为、默认应用图标
  assert.match(workspaceIpcSource, /trustedHandle\('workspace:file-paths'/);
  assert.match(workspaceIpcSource, /trustedHandle\('workspace:file-terminal'/);
  assert.match(workspaceIpcSource, /trustedHandle\('workspace:file-save-as'/);
  assert.match(workspaceIpcSource, /trustedHandle\('workspace:file-icon'/);
  assert.match(preload, /fileBrowserPaths/);
  assert.match(preload, /openFileTerminal/);
  assert.match(preload, /fileAppIcon/);
});

test("审阅面板按 Git 基线逐文件展示 diff（Codex 风格）", () => {
  assert.match(app, /kind: "browser" \| "files" \| "review"/);
  assert.match(app, /activeToolPanelKind === "review"/);
  assert.match(app, /function GitReviewPanel/);
  assert.match(app, /function parseReviewDiff/);
  assert.match(app, /unmodified lines/);
  // 非 Git 仓库回退到上一轮改动审阅
  assert.match(app, /message\.role === "assistant" && message\.changes\?\.length/);
  assert.match(app, /上一轮/);
  assert.match(app, /gitReviewOverview/);
  assert.match(app, /gitFileDiff/);
  assert.match(app, /openToolPanelTab\("review"\)/);
  assert.match(preload, /git:review-overview/);
  assert.match(preload, /git:file-diff/);
  // git:* 已拆到 host/plugins/git-ipc.mts（领域是纯函数 git.mts，直接 import）
  assert.match(gitIpcSource, /trustedHandle\("git:review-overview"/);
  assert.match(gitIpcSource, /trustedHandle\("git:file-diff"/);
  assert.match(styles, /\.review-diff-row\.add/);
  assert.match(styles, /\.review-diff-gap/);
  assert.match(styles, /\.review-file-row/);
  assert.match(styles, /\.review-split/);
  assert.match(styles, /\.review-status-badge/);
  // 左栏堆叠展示全部文件 diff，点文件树滚动定位（对照 Codex）
  assert.match(app, /function ReviewFileDiffSection/);
  assert.match(app, /data-review-path/);
  assert.match(app, /scrollIntoView/);
  // 文件树带类型彩色图标与状态图标徽标
  assert.match(app, /function FileTypeIcon/);
  assert.match(app, /function ReviewStatusIcon/);
  assert.match(styles, /\.file-type-icon/);
  assert.match(styles, /\.review-status-icon/);
  // 基线选择器并入头部第一行，错误提示友好化（不抛 IPC 原文）
  assert.match(app, /读取 Git 状态失败，请点击右上角刷新重试/);
  assert.doesNotMatch(app, /review-base-arrow/);
  // 差异支持折叠/展开：单文件区块可折叠 + 头部「展开/折叠全部差异」按钮（对照 Codex）
  assert.match(app, /折叠全部差异/);
  assert.match(app, /展开全部差异/);
  assert.match(app, /collapsedPaths/);
  assert.match(app, /onToggleCollapse/);
  // 会话里的「查看更改」在右侧审阅窗口打开这条消息的改动（对照 Codex）
  assert.match(app, /查看更改/);
  assert.match(app, /openReview\(changes:[^{]*\{\s*requestReviewFocus\(changes\);\s*setRightPanelOpen\(true\);\s*openToolPanelTab\("review"\)/);
  assert.match(app, /fallbackChanges=\{reviewFocusChanges \|\| reviewChanges\}/);
});

test("+ 按钮打开下拉菜单，终端在底部打开且面板界面无变化（Codex 风格）", () => {
  assert.match(app, /toolPanelAddMenuOpen/);
  assert.match(app, /setToolPanelAddMenuOpen\(\(value\) => !value\)/);
  // 终端在底部展开，不关闭菜单页、不切换标签页
  assert.match(app, /终端在底部展开，右侧菜单保持可用/);
  assert.match(app, /if \(item\.key !== "terminal"\) setToolPanelMenuOpen\(false\)/);
  assert.match(app, /onClick: toggleTerminal/);
  assert.match(app, /slot="workspace\.terminal" pluginId="dyworker-terminal"/);
  assert.match(styles, /\.tool-panel-add-menu/);
  // 标签栏层叠上下文必须高于面板内的吸顶表头（z-index:2），否则表头会盖住下拉菜单顶部条目并拦截点击
  assert.match(styles, /\.tool-panel-tabs\s*\{[^}]*z-index:\s*[3-9]/s);
});

test("浏览器更多菜单支持导入 Cookie 和密码（含国产 Linux 浏览器）", () => {
  assert.match(app, /browserMoreOpen/);
  assert.match(app, /导入 Cookie 和密码…/);
  assert.match(app, /BrowserImportDialog/);
  assert.match(app, /listImportableBrowsers/);
  assert.match(app, /importBrowserData/);
  assert.match(preload, /browser-import:list/);
  assert.match(preload, /browser-import:import/);
  assert.match(browserImportIpcSource, /trustedHandle\("browser-import:list"/);
  assert.match(browserImportIpcSource, /trustedHandle\("browser-import:import"/);
  assert.match(browserImportIpcSource, /persist:dyworker-browser/);
  // 会话级 Cookie（登录态多为这种）导入时必须补有效期，否则持久分区重启即丢
  assert.match(browserImportIpcSource, /400 \* 86400/);
  assert.match(main, /imported-passwords\.json/);
  assert.match(browserImport, /browser360/);
  assert.match(browserImport, /qaxbrowser/);
  assert.match(browserImport, /peanuts/);
  assert.match(browserImport, /find-generic-password/);
  assert.match(browserImport, /node:sqlite/);
  // Chromium 时间戳（1601 纪元微秒，约 1.3e16）超出 2^53，必须按 BigInt 读取否则整个查询抛错
  assert.match(browserImport, /readBigInts:\s*true/);
  // localStorage 导入：SPA 站点（如 kimi）登录态在 localStorage，只导 Cookie 无法迁移
  assert.match(browserImport, /readLocalStorageLeveldb/);
  assert.match(browserImportIpcSource, /imported-localstorage\.json/);
  assert.match(browserImportIpcSource, /browser-import:localstorage-entries/);
  assert.match(browserImportIpcSource, /browser-import:localstorage-done/);
  assert.match(preload, /getImportedLocalStorage/);
  assert.match(preload, /markImportedLocalStorageDone/);
  assert.match(app, /站点数据/);
  // 只勾选站点数据时导入按钮也应可用
  assert.match(app, /anyKindOn = kinds\.passwords \|\| kinds\.cookies \|\| kinds\.history \|\| kinds\.localstorage/);
  // localStorage 值自带 1 字节编码标签（0x01=Latin-1/0x00=UTF-16LE），不剥掉令牌首字符会被污染
  assert.match(localstorageImport, /record\.value\[0\] === 1/);
  assert.match(localstorageImport, /record\.value\.subarray\(1\)/);
  assert.match(app, /getImportedLocalStorage/);
  assert.match(app, /markImportedLocalStorageDone/);
  // 对话框为 Codex 风格：标题 + 来源选择行 + 分类开关（密码/Cookie/浏览记录）
  assert.match(app, /从浏览器导入/);
  assert.match(app, /选择要导入到内置浏览器的数据/);
  assert.match(app, /导入前，请完全关闭/);
  assert.match(app, /已保存的密码/);
  assert.match(app, /浏览记录/);
  assert.match(app, /browser-import-switch/);
  // 浏览记录：读取 History 库（无需解密）落盘，地址栏用 datalist 联想
  assert.match(browserImport, /History/);
  assert.match(browserImport, /FROM urls/);
  assert.match(browserImportIpcSource, /imported-history\.json/);
  assert.match(browserImportIpcSource, /trustedHandle\("browser-import:history"/);
  assert.match(preload, /browser-import:history/);
  assert.match(app, /browser-history-suggestions/);
  // 只导入浏览记录或无需解密时不触发密钥链（按需解析解密密钥）
  assert.match(browserImport, /if \(!material\) \{\s*material = await resolveKeyMaterial/);
  assert.match(styles, /\.browser-more-menu/);
  assert.match(styles, /\.browser-import-dialog/);
  assert.match(styles, /\.browser-import-kinds/);
});

test("内置浏览器为 Codex 式多标签：webview 常驻、导航状态同步、缩放/查找/截图/历史", () => {
  // 每个浏览器标签页常驻一个 webview，切换标签不销毁页面
  assert.match(app, /browserWebviewsRef/);
  assert.match(app, /browser-tab-page/);
  assert.match(app, /aria-hidden=\{!isActive\}/);
  // webview 导航事件同步到标签页：地址/标题/图标/加载态/会话历史
  assert.match(app, /bindBrowserWebview/);
  assert.match(app, /did-navigate-in-page/);
  assert.match(app, /page-title-updated/);
  assert.match(app, /page-favicon-updated/);
  assert.match(app, /did-fail-load/);
  assert.match(app, /ERR_ABORTED 是导航被打断/);
  assert.match(app, /browserSessionHistory/);
  // 工具栏状态化：后退/前进按导航历史禁用，加载中变停止，顶部不确定进度条
  assert.match(app, /disabled=\{!activeToolPanelTab\.canGoBack\}/);
  assert.match(app, /停止加载/);
  assert.match(styles, /\.browser-progress\b/);
  assert.match(styles, /browser-progress-slide/);
  // 起始页快捷链接
  assert.match(app, /BROWSER_START_LINKS/);
  assert.match(styles, /\.browser-start-links/);
  // 更多菜单实装：缩放/页内查找/截图/系统浏览器打开
  assert.match(app, /changeBrowserZoom/);
  assert.match(app, /setZoomLevel/);
  assert.match(app, /openBrowserFind/);
  assert.match(app, /findInPage/);
  assert.match(styles, /\.browser-find-bar/);
  assert.match(app, /captureBrowserScreenshot/);
  assert.match(app, /openBrowserExternal/);
  assert.match(preload, /browser:open-external/);
  assert.match(browserIpcSource, /trustedHandle\("browser:open-external"/);
  assert.match(main, /shell\.openExternal/);
  // agent 的 browser__* 工具路由到当前显示的 webview（按调用会话归属过滤）
  assert.match(app, /setActiveBrowserContents/);
  assert.match(preload, /browser:active-contents/);
  assert.match(main, /ipcMain\.on\("browser:active-contents"/);
  assert.match(main, /function activeEmbeddedBrowserContents/);
  assert.match(main, /getContents: \(ownerSessionId\) => activeEmbeddedBrowserContents\(\{ forOwnerSessionId: ownerSessionId \}\)/);
});

test("内置浏览器可以多开标签页：⌘T/+ 菜单/工具栏 + 都新开，助手不再顶掉旧页面", () => {
  // 打开入口：新标签页统一走 openBrowserTab（已有网址/空白页复用规则在里面）
  assert.match(app, /const openBrowserTab = \(initialUrl\?: string/);
  assert.match(app, /kind: "browser", title: "新标签页", url: "" \}/);
  // ⌘T / Ctrl+T 是新标签页，不是「切到唯一那个浏览器标签页」
  assert.match(app, /if \(action === "browser"\) openBrowserTab\(\);/);
  // 用户开的标签页一律新开；只有助手打开网页时才会先用掉空白标签页
  assert.match(app, /const reuseBlank = options\.reuseBlank === true;/);
  assert.match(app, /openBrowserTab\(url, \{ reuseBlank: true \}\)/);
  // + 菜单里的浏览器项始终在，点一次开一个新标签页
  assert.match(app, /if \(item\.key === "browser"\) return true;/);
  assert.match(app, /if \(item\.key === "browser"\) \{[\s\S]{0,120}openBrowserTab\(\);/);
  // 浏览器工具栏上的新建标签页按钮
  assert.match(app, /aria-label="新建标签页"/);
  // 助手打开网页：开新标签页，不再把现有唯一标签页的网址改掉
  assert.match(app, /browserPanelCommandsRef\.current\?\.open\(url, String\(request\.tabId \|\| ""\)\)/);
  assert.doesNotMatch(app, /const browserTab = current\.find\(\(tab\) => tab\.kind === "browser"\)/);
  // 助手点名了标签页：在那个标签页里打开，不另开
  assert.match(app, /tab\.id === tabId && tab\.kind === "browser"/);
  // 标签页清单上报主进程（webContentsId 供主进程定位对应 webview）
  assert.match(app, /reportBrowserTabState/);
  assert.match(app, /ownerSessionId: activeIdRef\.current, tabs \}/);
  assert.match(preload, /reportBrowserTabs: \(payload\) => ipcRenderer\.send\("browser:tab-state", payload\)/);
  assert.match(main, /ipcMain\.on\("browser:tab-state"/);
  assert.match(main, /function browserPanelTabsFor\(ownerSessionId\)/);
  assert.match(main, /webContentsId: embeddedBrowserContentsById\.has\(Number\(tab\.webContentsId\)\)/);
  // 网页自己开的新窗口（target=_blank / window.open）在面板里开新标签页，而不是静默丢弃
  assert.match(main, /contents\.setWindowOpenHandler\(\(\{ url \}\) => \{/);
  // webview 必须允许弹窗请求，否则这些请求根本不上报（React 未知标签只认字符串属性）
  assert.match(app, /allowpopups: ""/);
  assert.match(main, /action: "open",\s*\n\s*url: target\.toString\(\),/);
  assert.match(main, /browserPanelTabState\.tabs\.length < BROWSER_PANEL_TAB_LIMIT/);
  // 助手自动操作期间不开新标签页（否则新页面会把自动化打断成人工确认）
  assert.match(main, /const automating = browserControlManager\.getStatus\(\)\.status === "running"/);
  // 主进程把切换/关闭指令发给渲染端并等上报，不自己推断面板状态
  assert.match(main, /function activateBrowserPanelTab\(renderer, tabId/);
  assert.match(main, /function closeBrowserPanelTab\(renderer, tabId/);
  assert.match(main, /activateTab: \(tabId, ownerSessionId(?:, credential)?\) => activateBrowserPanelTab\(renderer, tabId, \{ ownerSessionId(?:, token: credential\?\.token)? \}\)/);
  assert.match(main, /closeTab: \(tabId, ownerSessionId\) => closeBrowserPanelTab\(renderer, tabId, \{ ownerSessionId \}\)/);
  // 助手的标签页工具是真的：list 给全量标签页，activate 切过去并重新接管，close 关指定标签页
  assert.match(browserSource, /listTabs;\s*\nactivateTab;\s*\ncloseTab;/);
  assert.match(browserSource, /browser__tabs activate 必须提供 tabId 参数/);
  assert.match(browserSource, /return this\.tabListResult\(\);/);
  assert.match(browserSource, /return this\.activateTabById\(args\?\.tabId, captureScreenshot\);/);
  assert.match(browserSource, /if \(args\?\.tabId\) return this\.closeTabById\(args\.tabId\);/);
  assert.match(browserSource, /助手受控页/);
});

test("内置浏览器补齐完整功能：密码/下载/清除数据/打印/设备视图", () => {
  // ===== 密码和自动填充 =====
  // webview 专用 preload 只暴露“报告密码表单提交”，页面无法触及 ipcRenderer
  const webviewPreload = readSource(new URL("../electron/webview-preload.cjs", import.meta.url));
  assert.match(webviewPreload, /contextBridge\.exposeInMainWorld\("dyworkerPage"/);
  assert.match(webviewPreload, /sendToHost\("dyworker:password-submit"/);
  assert.doesNotMatch(webviewPreload, /require\("electron"\)\.ipcRenderer(?!\))/);
  assert.match(main, /webPreferences\.preload = path\.join\(here, "webview-preload\.cjs"\)/);
  assert.match(main, /webPreferences\.nodeIntegration = false/);
  // 保存/列表/解密/删除：列表不含明文，safeStorage 加密与导入密码同库
  assert.match(browserIpcSource, /trustedHandle\("browser:save-password"/);
  assert.match(browserIpcSource, /trustedHandle\("browser:list-passwords"/);
  assert.match(browserIpcSource, /safeStorage\.decryptString/);
  assert.match(main, /imported-passwords\.json/);
  assert.match(app, /browserPasswordPrompt/);
  assert.match(app, /保存密码提示条|保存 <strong>/);
  assert.match(app, /function BrowserPasswordsDialog/);
  assert.match(app, /browserPasswordFillScript/);
  assert.match(app, /填充已保存的密码/);
  // ===== 下载管理 =====
  assert.match(main, /browser:download-progress/);
  assert.match(main, /item\.on\("updated"/);
  assert.match(app, /browserDownloads/);
  assert.match(app, /revealInFolder\?\.\(entry\.path\)/);
  assert.match(preload, /browser:download-progress/);
  // ===== 清除浏览数据 =====
  assert.match(browserIpcSource, /trustedHandle\("browser:clear-data"/);
  assert.match(browserIpcSource, /clearStorageData/);
  assert.match(browserIpcSource, /clearCache\(\)/);
  assert.match(app, /browserClearKinds/);
  // ===== 打印与设备视图 =====
  assert.match(browserIpcSource, /trustedHandle\("browser:emulate-device"/);
  assert.match(browserIpcSource, /enableDeviceEmulation/);
  assert.match(app, /printBrowserPage/);
  assert.match(app, /BROWSER_VIEWPORT_PRESETS/);
  assert.match(app, /BROWSER_MOBILE_UA/);
  assert.match(app, /browser-viewport-bar/);
  assert.match(styles, /\.browser-password-bar/);
  assert.match(styles, /\.browser-viewport-bar/);
  assert.match(styles, /\.browser-fill-chip/);
  assert.match(styles, /\.browser-passwords-dialog/);
});

test("image attachments render real previews before and after sending", () => {
  // 原图经 local-image:read 按原尺寸读取，会话存档不再内嵌缩略图；
  // 消息气泡与输入区 chip 复用同一组件（ImageAttachmentView / ImageAttachmentThumb）
  assert.match(main, /ipcMain|local-image/);
  assert.doesNotMatch(main, /previewUrl = `data:image/);
  assert.match(app, /<ImageAttachmentView/);
  assert.match(app, /<ImageAttachmentThumb/);
  assert.match(imageAttachment, /className="attachment-preview-image"/);
  assert.doesNotMatch(app, /<figcaption[^>]*>\{attachment\.name\}<\/figcaption>/);
  assert.match(styles, /\.attachment-preview-image/);
  assert.match(styles, /\.image-attachment-chip > button\s*\{[^}]*position:\s*absolute/s);
  // 气泡内图片可直接复制；灯箱提供复制按钮
  assert.match(imageAttachment, /attachment-image-copy/);
  assert.match(imageAttachment, /copyImageToClipboard/);
  // 复制优先走主进程原生剪贴板（clipboard.writeImage），Web 剪贴板做兜底
  assert.match(imageAttachment, /writeClipboardImage/);
  assert.match(clipboardIpcSource, /trustedHandle\("clipboard:write-image"/);
  assert.match(main, /clipboard\.writeImage/);
  assert.match(preload, /clipboard:write-image/);
  assert.match(types, /writeClipboardImage/);
  // 灯箱优先原始尺寸展示，超过视口内容区 80% 时等比缩放（小图不放大）
  assert.match(app, /naturalWidth/);
  assert.match(app, /Math\.min\(1, maxDisplaySize\.width \/ naturalSize\.width/);
  assert.match(app, /viewportSize\.width \* 0\.8/);
  assert.match(styles, /\.image-lightbox-viewport \{[\s\S]*overflow: hidden/);
  assert.match(styles, /\.image-lightbox img \{[\s\S]*max-width: 80%/);
  assert.doesNotMatch(styles, /\.image-lightbox img\.pannable/);
});

test("多图消息预览支持左右箭头与键盘切换", () => {
  // 灯箱多图导航：左右箭头 + 序号 + 方向键循环切换
  assert.match(app, /imagePreviewPeers/);
  assert.match(app, /navigateImagePreview/);
  assert.match(app, /ArrowLeft/);
  assert.match(app, /ArrowRight/);
  assert.match(app, /image-lightbox-nav prev/);
  assert.match(app, /image-lightbox-nav next/);
  assert.match(app, /image-lightbox-counter/);
  assert.match(styles, /\.image-lightbox-nav \{/);
  // 切换图片时重置缩放测量，避免沿用上张图尺寸
  assert.match(app, /useEffect\(\(\) => setNaturalSize\(null\), \[preview\.url\]\)/);
  // 图片附件独立于气泡展示在上方，固定正方形缩略图
  assert.match(styles, /\.message-attachment-image \{[\s\S]*?width: 90px;[\s\S]*?height: 90px;/);
});

test("复制消息只复制文本，图片由缩略图单独复制", () => {
  // 图文混排进剪贴板时，部分粘贴目标（如输入框）只取到图片、丢掉文本：
  // 复制按钮/右键菜单一律纯文本，图片走缩略图上的复制按钮（writeClipboardImage 单图通道）
  assert.doesNotMatch(app, /copyMessageWithImages/);
  assert.doesNotMatch(imageAttachment, /copyMessageWithImages/);
  assert.doesNotMatch(preload, /writeClipboardRich/);
  assert.doesNotMatch(main, /clipboard:write-rich/);
  assert.match(app, /const copied = await copyTextToClipboard\(text\)/);
  assert.match(imageAttachment, /export async function copyImageToClipboard/);
});

test("title bar does not show a workspace folder chooser", () => {
  const topbar = app.match(/<header className="topbar">([\s\S]*?)<div className="topbar-menu-wrap"/)?.[1] || "";
  assert.doesNotMatch(topbar, /context-folder-chip/);
  assert.doesNotMatch(topbar, /chooseWorkspace/);
});

test("工作目录支持新建对话、置顶和在系统文件管理器中打开", () => {
  assert.match(types, /pinnedWorkspacePaths: string\[\]/);
  assert.match(app, /workspaceMenuPath/);
  assert.match(app, /pinnedWorkspacePaths\.includes\(path\)/);
  assert.match(app, /toggleWorkspacePin/);
  assert.match(app, /createTask\(group\.path\)/);
  assert.match(app, /openWorkspaceInFileManager\(group\.path\)/);
  assert.match(app, /在 Finder 中显示/);
  assert.match(app, /在文件资源管理器中显示/);
  assert.match(app, /在文件管理器中显示/);
  assert.match(app, /Number\(Boolean\(b\.pinned\)\) - Number\(Boolean\(a\.pinned\)\)/);
  assert.match(styles, /\.workspace-session-actions/);
  assert.match(styles, /\.workspace-menu/);
  assert.match(preload, /savePinnedWorkspaces: \(paths\).*workspace-pins:save/);
  assert.match(workspaceIpcSource, /trustedHandle\("workspace-pins:save"/);
});

test("主对话区为每个用户回合提供定位线和悬停简介", () => {
  assert.match(app, /conversationTurnPreview/);
  assert.match(app, /hoveredTurnIndex/);
  assert.match(app, /conversation-turn-marker/);
  assert.match(app, /conversationTurnRefs/);
  assert.match(app, /jumpToConversationTurn/);
  assert.match(app, /scrollIntoView\(\{ behavior: "smooth"/);
  assert.match(app, /conversation-turn-rail/);
  assert.match(app, /aria-describedby=\{hoveredTurnIndex === turnIndex/);
  assert.match(app, /role="tooltip"/);
  assert.match(styles, /\.conversation-turn-rail/);
  assert.match(app, /conversationTurns\.length > 5/);
  assert.match(styles, /\.conversation-turn-rail \{[\s\S]*top: 50%;[\s\S]*transform: translateY\(-50%\);/);
  assert.match(styles, /\.conversation-turn-rail \{[\s\S]*gap: 0;/);
  assert.match(styles, /\.conversation-turn-marker::before \{[\s\S]*width: 6px;[\s\S]*height: 2px;/);
  assert.match(styles, /\.conversation-turn-marker\.wave-distance-0::before[\s\S]*width: 26px;/);
  assert.match(styles, /\.conversation-turn-marker\.wave-distance-1::before[\s\S]*width: 20px;/);
  assert.match(app, /waveDistance/);
  assert.doesNotMatch(styles, /\.conversation-turn-marker\.active::before/);
  assert.match(styles, /\.conversation-turn-marker-wrap/);
  assert.match(styles, /\.conversation-turn-preview/);
  assert.match(styles, /@media \(max-width: 820px\)[\s\S]*conversation-turn-rail \{ display: none; \}/);
});

test("模型浏览器工具复用当前任务的右侧浏览器面板", () => {
  assert.match(app, /onBrowserPanelRequest/);
  assert.match(app, /setRightPanelOpen\(true\)/);
  assert.match(app, /createElement\("webview"/);
  assert.match(preload, /onBrowserPanelRequest/);
  assert.match(main, /browser:panel-request/);
  assert.match(main, /waitForEmbeddedBrowser/);
  assert.match(main, /new BrowserAgent\(\{[\s\S]*openPanel:/);
  assert.match(browserSource, /openPanel/);
  assert.match(browserSource, /右侧浏览器面板/);
  assert.doesNotMatch(browserSource, /new BrowserWindow/);
});

test("切换会话不穿透：面板按会话隔离，后台浏览器操作只作用于归属会话", () => {
  // ===== 渲染端：面板布局按会话隔离 =====
  // 目标会话没有保存布局时清空当前 tabs，上一会话的浏览器标签页与 webview
  // 不得原样留在本会话界面（后台任务还会继续操作它）
  assert.match(app, /PANEL_LAYOUT_PREFIX/);
  assert.match(app, /setToolPanelTabs\(\[\]\)/);
  // 恢复布局时统一重映射 tab id：各会话独立编号的 id（如都叫 browser-1）会
  // 与当前已挂载的 webview 撞 React key，导致跨会话复用同一个有状态页面
  assert.match(app, /idMap\.set\(tab\.id, nextId\)/);
  assert.match(app, /toolPanelTabSequenceRef\.current\+\+/);
  // ===== 激活 webview 归属上报 =====
  // 渲染端上报激活 webview 时带上当前激活会话，主进程据此判定页面归属
  assert.match(app, /setActiveBrowserContents\?\.\(id, activeIdRef\.current\)/);
  assert.match(preload, /"browser:active-contents", webContentsId, ownerSessionId/);
  assert.match(main, /ipcMain\.on\("browser:active-contents", \(event, webContentsId, ownerSessionId\)/);
  assert.match(main, /activeEmbeddedBrowserOwnerSessionId = id \? String\(ownerSessionId \|\| ""\) : ""/);
  // 激活页归属切到他人会话时暂停自动控制（纵深防御：页面没换但已是别人在看）
  assert.match(main, /ownerChangedToOther/);
  // ===== 主进程：按归属过滤候选页面 =====
  // A 会话的后台任务不得重新 acquire 到 B 会话正在看的页面
  assert.match(main, /function activeEmbeddedBrowserContents\(\{ forOwnerSessionId \} = \{\} as any\)/);
  assert.match(browserSource, /this\.getContents\?\.\(this\.currentContext\.ownerSessionId\)/);
  // ===== panel-request 归属校验 =====
  // 打开/关闭面板请求都带 ownerSessionId；渲染端只处理归属当前激活会话的请求
  assert.match(main, /browser:panel-request", \{ action: "open", url, tabId, ownerSessionId/);
  assert.match(main, /browser:panel-request", \{ action: "close", ownerSessionId/);
  assert.match(main, /requestCloseEmbeddedBrowser\(renderer, sessionId\)/);
  assert.match(app, /const requestOwner = String\(request\.ownerSessionId \|\| ""\)/);
  assert.match(app, /requestOwner !== String\(activeIdRef\.current \|\| ""\)/);
  // 面板激活页已归属他人时，后台会话的打开请求立即失败，不空等也不打在别人面板上
  assert.match(main, /当前浏览器面板正显示其他会话的页面/);
});

test("assistant local images only stay loaded near the viewport and share in-flight reads", () => {
  assert.match(interactiveMessage, /IntersectionObserver/);
  assert.match(interactiveMessage, /rootMargin:\s*"400px 0px"/);
  assert.match(interactiveMessage, /setShouldLoad\(entry\.isIntersecting\)/);
  assert.match(interactiveMessage, /localImageReads/);
  assert.match(interactiveMessage, /maxConcurrentLocalImageReads\s*=\s*3/);
  assert.match(interactiveMessage, /activeLocalImageReads\s*<\s*maxConcurrentLocalImageReads/);
  assert.match(interactiveMessage, /setState\(\{ status: "loading" \}\)/);
});

test("assistant local image reader is exposed only to the trusted renderer", () => {
  assert.match(preload, /readLocalImage:\s*\(path\).*local-image:read/);
  assert.match(main, /registerLocalImageIpc\(ipcMain,\s*\{\s*isTrustedSender:/s);
  assert.match(main, /isTrustedRendererUrl\(event\.senderFrame\?\.url\)/);
  assert.match(main, /webContents\.on\("will-navigate"/);
});

test("built-in model knowledge is always loaded and cannot be deleted as user memory", () => {
  // 内置认知以只读伪页面参与注入：不落盘、不进整合输入，模型无法改写；
  // 用户的手动编辑通过 memory-overrides.json 覆盖表生效，不改发布内容。
  // 记忆域已上收 ctx.memory（host/services/memory.mts）
  const memoryService = readSource(new URL("../electron/host/services/memory.mts", import.meta.url));
  assert.match(memoryService, /applyBuiltinMemoryOverrides/);
  assert.match(memoryService, /memory-overrides\.json/);
  assert.match(memoryService, /内置模型认知/);
  assert.match(memoryService, /if \(isBuiltinMemoryId\(id\)\)/);
});

test("composer uses the Codex permission menu and keeps secondary controls compact", () => {
  assert.match(app, /请示批准/);
  assert.match(app, /替我审批/);
  assert.match(app, /完全访问权限/);
  assert.doesNotMatch(app, /自动审核/);
  assert.match(app, /approval-mode-menu/);
  // 发送键提示语在挂起等待唤醒时改为引导先「立即继续」或「取消唤醒」
  assert.match(app, /activeSleeping \? "任务已挂起，请先点【立即继续】或【取消唤醒】" : "Enter 发送"/);
  assert.doesNotMatch(app, /className="shortcut-hint"/);
  assert.doesNotMatch(app, /className="loop-toggle"/);
  // 语音输入开关已回到输入框（mic 按钮接通 toggleVoiceInput，见本地语音契约测试）
  // 对照 Codex：运行中发送键与停止键合并为一个圆形按钮（有内容时是发送，空输入时是停止）
  assert.match(app, /activeTaskRunning && !canSend/);
  assert.match(app, /aria-label="停止当前任务"/);
  assert.match(app, /cancelTask\(activeSession\.id, runId\)/);
  // 任务完成播放提示音（WebAudio 合成，不依赖资源文件）
  assert.match(app, /playCompletionSound/);
  assert.match(app, /AudioContext/);
});

test("开启完全访问权限前必须经过明确确认", () => {
  assert.match(app, /fullAccessDialogOpen/);
  assert.match(app, /要开启完整访问权限吗\?/);
  assert.match(app, /文件和文件夹/);
  assert.match(app, /终端命令/);
  assert.match(app, /互联网和已连接的应用/);
  assert.match(app, /setFullAccessDialogOpen\(true\)/);
  assert.match(app, /setApprovalMode\("full-access"\)/);
  assert.match(app, /完整访问权限已开启/);
  assert.match(styles, /\.full-access-dialog/);
  assert.match(styles, /\.full-access-confirm/);
});

test("Codex skills are refreshed for the active workspace and managed in settings", () => {
  assert.match(preload, /listSkills: \(workspacePath\)/);
  assert.match(app, /listSkills\?\.\(workspacePath\)/);
  assert.match(app, /(?:id:\s*"skills",\s*label:|label:\s*"技能")/);
  assert.match(app, /skill-source-badge/);
  assert.match(app, /刷新技能/);
  assert.match(app, /搜索已安装技能/);
  assert.match(app, /没有匹配的技能/);
  assert.match(styles, /\.skill-search-field/);
  assert.doesNotMatch(app, /\[\.\.\.commands, \.\.\.skills\]\.slice/);
  // 技能装配收编进代理服务（main 注册解析器，服务每次运行读取）
  assert.match(main, /readSkills,/);
  assert.match(hostAgentService, /skills: await this\.resolvers\.readSkills\(workspacePath\)/);
  assert.match(preload, /createSkill: \(payload\)/);
});

test("会话可一键总结为工作模板", () => {
  // 入口：列表菜单与顶栏任务菜单各一项，挨着「导出为 Markdown」
  assert.match(app, /总结为工作模板/);
  assert.match(app, /summarizeSessionToSkill/);
  // 提炼走一次性对话且不带 session（避免侧边聊天检索工具污染 JSON 输出）
  assert.match(app, /buildSkillSummaryTranscript/);
  assert.match(app, /buildSkillSummaryMessages/);
  assert.match(app, /parseSkillDraft/);
  assert.match(app, /completeChat\(\{ settings, messages \}\)/);
  // 草稿对话框与保存链路
  assert.match(app, /SkillDraftDialog/);
  assert.match(app, /保存到技能库/);
  // 主进程：skills:* 已拆到 host/plugins/skills-ipc.mts（inject: ["skills","settings"]），
  // 创建走 ctx.skills.append 且返回创建记录
  assert.match(skillsIpcSource, /trustedHandle\("skills:create"/);
  assert.match(skillsIpcSource, /ctx\.skills\.append\(/);
  assert.match(main, /return await ctx\.skills\.append\(item\)/);
  assert.match(skillsServiceSource, /await this\.writeStored\(skills\);/);
  // preload 与类型贯通
  assert.match(preload, /createSkill:/);
  assert.match(types, /createSkill\(payload: \{ name: string/);
  // 样式
  assert.match(styles, /\.skill-draft-dialog/);
  assert.match(styles, /\.skill-draft-actions/);
});

test("技能库设置贯通配置、主进程和渲染端", () => {
  assert.match(types, /skillLibraries: SkillLibraryConfig\[\]/);
  assert.match(settingsStorage, /normalizeSkillLibraries/);
  assert.match(preload, /searchSkillLibraries: \(query\)/);
  assert.match(preload, /installSkillFromLibrary: \(payload\)/);
  // 技能库通道同样在 skills-ipc 插件里（依赖设置里的 skillLibraries）
  assert.match(skillsIpcSource, /trustedHandle\("skill-libraries:search"/);
  assert.match(skillsIpcSource, /trustedHandle\("skill-libraries:install"/);
  assert.match(skillsIpcSource, /inject: \["skills", "settings"\]/);
  assert.match(app, /(?:id:\s*"skill-libraries",\s*label:|label:\s*"技能库")/);
  assert.match(app, /searchSkillLibraries\(text\)/);
  assert.match(app, /search\(""\)/);
  assert.match(app, /技能列表/);
  assert.match(app, /没有找到匹配技能/);
  assert.match(app, /installSkillFromLibrary\(\{ libraryId: result\.libraryId, slug: result\.slug \}\)/);
});

test("Computer Use 在三个平台作为基础能力自动接入", () => {
  assert.match(main, /discoverComputerUseServer\(/);
  assert.match(main, /createComputerUseRuntime\(/);
  assert.match(main, /stopComputerUse/);
  assert.match(main, /COMPUTER_USE_SERVER_ID/);
  assert.match(main, /closeAllMcpClients/);
  assert.match(main, /app\.on\("before-quit"/);
  assert.match(main, /event\.preventDefault\(\)/);
  // 先关闭宿主和 MCP 客户端，再释放商店版文件授权，最后退出。
  assert.match(main, /await closeAllMcpClients\(\);\s*await backgroundBrowserHandoffs\.dispose\(\);\s*await macStoreFileAccess\.dispose\(\);\s*app\.quit\(\)/);
  assert.match(main, /if \(deps\.mcpShuttingDown\) throw new Error/);
  // 合并取消信号：入口信号 + 全局退出信号在服务里汇合
  assert.match(main, /isCancelled: \(\) => agentState\.cancelled/);
  assert.match(hostAgentService, /this\.resolvers\.isShuttingDown\(\) \|\| options\.isCancelled\?\.\(\)/);
  // 调度定时器（tick/首帧补偿/近邻唤醒）由 ctx.scheduler 的 dispose 统一清理
  const schedulerServiceSource = readSource(new URL("../electron/host/services/scheduler.mts", import.meta.url));
  assert.match(schedulerServiceSource, /clearInterval\(this\.schedulerTimer\)/);
  assert.match(main, /signal: abortController\.signal/);
  assert.doesNotMatch(main, /await client\.close\(\);\n\s*mcpClients\.delete/);
});

test("context ring exposes used tokens, total capacity, and percentage", () => {
  assert.match(app, /contextUsageSummary/);
  assert.match(app, /上下文窗口/);
  assert.match(app, /已用.*标记/);
});

test("linux launch includes the white-screen compatibility fallback", () => {
  assert.match(main, /process\.platform === "linux"/);
  assert.match(main, /app\.disableHardwareAcceleration\(\)/);
  assert.match(main, /mainWindow\.setMenuBarVisibility\(false\)/);
});

test("linux wayland sessions use X11 and show the window without waiting for renderer paint", () => {
  assert.match(main, /process\.env\.XDG_SESSION_TYPE === "wayland"/);
  assert.match(main, /process\.env\.DISPLAY/);
  // The ozone platform is chosen before JavaScript runs, so the flag must be
  // added by relaunching the process with it on the real command line.
  assert.match(main, /"--ozone-platform=x11"/);
  assert.match(main, /DYWORKER_X11_RELAUNCH/);
  assert.match(main, /show: process\.platform === "linux"/);
  assert.match(main, /if \(process\.platform !== "linux"\) deps\.mainWindow\.once\("ready-to-show"/);
});

test("desktop theme follows the macOS and Linux system appearance", () => {
  assert.match(main, /nativeTheme/);
  assert.match(main, /nativeTheme\.themeSource = "system"/);
  assert.match(main, /nativeTheme\.shouldUseDarkColors/);
  assert.match(main, /nativeTheme\.on\("updated"/);
  assert.match(main, /!mainWindow\.isDestroyed\(\)/);
  assert.match(main, /mainWindow\.setBackgroundColor/);
  assert.match(styles, /color-scheme:\s*light dark/);
  assert.match(styles, /@media \(prefers-color-scheme:\s*dark\)/);
  assert.match(html, /name="color-scheme" content="light dark"/);
});

test("外观自定义链路贯穿渲染端、preload 与主进程", () => {
  // 桥接三端契约（resetAppearance 仅供主进程菜单应急入口直连，渲染端经 onAppearanceReset 同步，见下）
  for (const action of ["getAppearance", "saveAppearance", "getAppearanceCapabilities", "importAppearanceImage", "readAppearanceImage", "previewAppearance", "cancelAppearancePreview", "onAppearanceReset"]) {
    assert.match(appearanceController + appearancePanel, new RegExp(`(dyworker|bridge)\\??\\.${action}`), `渲染端缺少 ${action}`);
    assert.match(preload, new RegExp(`${action}:`), `preload 缺少 ${action}`);
    assert.match(types, new RegExp(`${action}\\?`), `types 缺少 ${action}`);
  }
  assert.match(preload, /resetAppearance:/);
  assert.match(types, /resetAppearance\?/);
  for (const channel of ["appearance:get", "appearance:save", "appearance:capabilities", "appearance:import-image", "appearance:read-image", "appearance:preview", "appearance:cancel-preview", "appearance:reset"]) {
    assert.match(appearanceIpcSource, new RegExp(`trustedHandle\\("${channel}"`), `外观插件缺少 ${channel}`);
    assert.match(main, /ctx\.plugin\(appearanceIpcPlugin\(/, "主进程未挂载外观插件");
  }
  // 独立存储：外观不进入模型设置整包序列化
  assert.match(main, /dataFile\("appearance\.json"\)/);
  assert.match(main, /dataFile\("appearance-assets"\)/);
  assert.doesNotMatch(types.match(/export interface ProviderSettings \{[\s\S]*?\n\}/)[0], /appearance|theme/i);
  // 主题受控：显式 data-theme + 主题事件不再无条件覆盖用户选择
  assert.match(appearanceController, /dataset\.theme|data-theme/);
  assert.match(main, /syncNativeThemeSource/);
  assert.match(styles, /html\[data-theme="dark"\]/);
  // 字号/字体走变量，不用整页缩放
  assert.match(styles, /--font-ui-scale/);
  assert.match(appearanceCss, /--font-content-scale/);
  assert.doesNotMatch(appearanceCss + appearanceController, /zoom/);
  // 背景层不进入交互命中
  assert.match(appearanceCss, /\.appearance-backdrop/);
  assert.match(appearanceCss, /pointer-events:\s*none/);
  // 应急入口：应用菜单恢复默认外观
  assert.match(main, /恢复默认外观/);
  assert.match(main, /appearance:reset/);
  // 本机字体权限只放行主窗口，不向其他页面开放
  assert.match(main, /font-access/);
  assert.match(main, /webContents === deps\.mainWindow\?\.webContents/);
  // 浏览器预览缺少桥接时不谎报保存成功
  assert.match(appearanceController, /previewOnly/);
  // 透明度只作用于面板背景，不使用整体 opacity 变淡
  assert.doesNotMatch(appearanceController, /setOpacity/);
});

test("Linux/Windows 使用应用标题栏，mac 保留内嵌红绿灯", () => {
  assert.match(main, /frame: false/);
  // mac：隐藏系统标题栏，原生红绿灯定位进第一行工具栏（不与自绘按钮重复）
  assert.match(main, /titleBarStyle: "hidden"/);
  assert.match(main, /trafficLightPosition/);
  assert.match(main, /process\.platform === "darwin" \? \{ titleBarStyle/);
  // Windows 仍用自绘窗口按钮
  assert.match(app, /window-controls/);
  assert.match(app, /dyworker\?\.minimize/);
  assert.match(app, /dyworker\?\.toggleMaximize/);
  assert.match(app, /dyworker\?\.close/);
  // 独立的全宽工具栏：mac 使用原生红绿灯，Windows 保留三个窗口按钮。
  assert.match(app, /className="titlebar"/);
  assert.match(app, /className="navigation-rail"/);
  assert.match(app, /titlebar-right/);
  // mac 保留独立工具栏，红绿灯只占用工具栏左侧空间。
  const layout = readSource(new URL("../src/layout.css", import.meta.url));
  assert.match(layout, /platform-darwin \.titlebar \{[^}]*padding-left: 96px/);
  assert.match(layout, /platform-darwin \.window-controls/);
});

test("linux 隐藏系统标题栏，保留桌面阴影且不扩大窗口输入区域", () => {
  assert.match(main, /frame: false/);
  assert.match(main, /hasShadow: true/);
  assert.match(main, /transparent: process\.platform === "linux"/);
  assert.doesNotMatch(main, /LINUX_SHADOW_MARGIN|rebuildLinuxWindowAsSolid/);
  assert.doesNotMatch(app + styles, /native-window-frame/);
  assert.doesNotMatch(app, /platform === "linux" && conversationHeader|platform !== "linux" && \(/);
  const layout = readSource(new URL("../src/layout.css", import.meta.url));
  assert.doesNotMatch(layout, /platform-linux \.window-controls[^}]*display: none/);
  // Windows 的标签条与窗口按钮同行，Linux 的标签条直接在窗口按钮组左侧结束。
  assert.match(layout, /\.platform-win32 \.tool-panel-tabs \{[^}]*padding-right: calc\(var\(--window-controls-width\) \+ 8px\)/);
  assert.match(layout, /\.platform-linux \.tool-panel-tabs \{[^}]*right: calc\(var\(--window-controls-width\) - var\(--frame-gap\)\)/);
  assert.doesNotMatch(styles, /html\.window-shadow/);
  // 主窗口不能穿透鼠标；独立的隐藏后台浏览器必须忽略鼠标，两者不能混为一谈。
  assert.doesNotMatch(main, /(?:deps\.)?mainWindow\??\.setIgnoreMouseEvents\(true/);
  assert.doesNotMatch(app, /setIgnoreMouse\??\./);
});

test("消息行虚拟化：mac 与 linux 都关闭 content-visibility", () => {
  // Chromium 合成器对 content-visibility 子树有绘制偏移 bug：切换会话后整页左移、
  // 再切换又恢复；只挂 linux 时 mac 上会复现（右侧露出背景层），故两个平台都必须关闭
  assert.match(
    styles,
    /\.platform-linux \.message-row,\s*\.platform-darwin \.message-row \{\s*content-visibility: visible;\s*contain-intrinsic-size: none;/,
  );
});

test("顶栏会话工具默认不着色，只在菜单展开时显示选中底色", () => {
  const layout = readSource(new URL("../src/layout.css", import.meta.url));
  assert.match(layout, /\.reference-layout \.topbar \.conversation-tools-toggle \{[^}]*\}/);
  // 基础规则里不能写 background，否则默认就是选中态
  assert.doesNotMatch(layout, /\.conversation-tools-toggle \{[^}]*background/);
  assert.match(layout, /\.conversation-tools-toggle\.active \{[^}]*background: var\(--sidebar-active\)/);
  // 三个菜单任一展开时才挂 active
  assert.match(app, /conversationToolsOpen \|\| branchMenuOpen \|\| commitPanelOpen \? "active"/);
  // 右栏收起时顶栏按钮直接展开右栏，不再是下拉菜单
  assert.match(app, /className="titlebar-panel-actions"/);
  assert.match(app, /aria-label="展开右侧工具栏"[\s\S]{0,700}setRightPanelOpen\(true\)/);
  assert.doesNotMatch(app, /className="titlebar-panel-actions"[\s\S]{0,700}\{toolPanelAddMenu\}/);
});

test("linux 保留窗口诊断与空白重载", () => {
  // 启动时记录窗口几何、显示器信息，便于真机定位“进程在但界面不显示”
  assert.match(main, /logWindowGeometry/);
  assert.match(main, /screen\.getDisplayMatching/);
  // 渲染器加载失败、进程退出、preload 报错、控制台错误都输出日志
  assert.match(main, /did-fail-load/);
  assert.match(main, /render-process-gone/);
  assert.match(main, /preload-error/);
  assert.match(main, /console-message/);
  // 检查渲染器是否挂载内容，空白先重载一次，仍空白则记录诊断
  assert.match(main, /inspectRendererContent/);
  assert.match(main, /rootChildren/);
  assert.match(main, /renderer is blank; reloading once/);
  assert.match(main, /renderer still blank after reload/);
});

test("codex alignment surfaces are wired end to end", () => {
  const agent = readModuleSource(new URL("../electron/agent.mts", import.meta.url));
  // AGENTS.md 项目指令、edit_file 局部编辑、update_plan 计划、file-change 变更事件
  assert.match(agent, /loadProjectInstructions/);
  assert.match(agent, /AGENTS\.md/);
  assert.match(agent, /case "edit_file"/);
  assert.match(agent, /case "update_plan"/);
  assert.match(agent, /type: "file-change"/);
  assert.match(agent, /type: "plan-update"/);
  // 渲染端消费事件并展示计划进度与变更摘要
  assert.match(app, /agentEvent\.type === "file-change"/);
  assert.match(app, /agentEvent\.type === "plan-update"/);
  assert.match(app, /ChangesSummary/);
  assert.match(app, /PlanProgress/);
  // 改动卡片默认展开前 3 个文件，超出时「再显示 xx 个文件」点击展开（对照 Codex）
  assert.match(app, /changes\.slice\(0, 3\)/);
  assert.match(app, /再显示 \{hiddenCount\} 个文件/);
  assert.match(styles, /\.changes-more/);
  // /diff 视图与受信只读命令免审批
  assert.match(agent, /unifiedDiff/);
  assert.match(agent, /isAutoApprovableCommand/);
  assert.match(app, /DiffView/);
  // 政府办公：保密检查、公文格式检查、内置政务模板合并
  assert.match(agent, /scanSensitiveInfo/);
  assert.match(agent, /checkOfficialDocument/);
  assert.match(agent, /GB\/T 9704/);
  // 内置政务模板拆至 office-skills.json 由 ctx.skills 加载，「删除过的内置模板不复活」名单也在 ctx.skills
  assert.match(skillsServiceSource, /\.\.\/office-skills\.json/);
  assert.match(officeSkillsSource, /收发文登记/);
  assert.match(officeSkillsSource, /信息简报/);
  assert.match(officeSkillsSource, /领导摘要/);
  assert.match(skillsServiceSource, /skills-dismissed\.json/);
  // 时限计算、Word 导出、浏览器协作
  assert.match(agent, /calculateWorkdays/);
  assert.match(agent, /exportWordDocument/);
  assert.ok(fs.existsSync(new URL("../electron/scripts/make_docx.py", import.meta.url)));
  assert.match(main, /browserToolDefinitions/);
  assert.match(main, /routeExtraTool/);
  assert.ok(fs.existsSync(new URL("../electron/browser.mts", import.meta.url)));
  assert.match(browserSource, /webContents\?\.id !== webContentsId/);
  assert.match(browserSource, /removeListener\("will-download", this\.downloadHandler\)/);
  assert.match(browserSource, /dispose\(\)/);
  // 外部工具路由 dispose 统一在代理服务收尾执行（含渠道定制路由）
  assert.match(hostAgentService, /onExtraTool\?\.dispose\?\.\(\)/);
  assert.match(agent, /browserReadOnlyTools/);
  // 变更卡片可直接打开产出文件
  assert.match(app, /dyworker\.openPath/);
  // 侧栏工作区文件树与 /init 内置命令
  assert.match(app, /WorkspaceNode entry=\{entry\}/);
  assert.match(app, /\/init/);
  // 深度调研：博查 API 优先、摘要解析、SearXNG 摘要、内置深度调研技能
  assert.match(agent, /parseBochaResults/);
  assert.match(agent, /api\.bochaai\.com\/v1\/web-search/);
  assert.match(agent, /parseBingResults/);
  assert.match(agent, /cn\.bing\.com\/search/);
  assert.match(agent, /domesticSearchOnly/);
  assert.match(settingsStorage, /domesticSearchOnly/);
  assert.match(app, /domesticSearchOnly/);
  assert.match(app, /仅使用境内搜索/);
  assert.match(agent, /摘要：\$\{snippet\}/);
  assert.match(settingsStorage, /bochaApiKey/);
  assert.match(app, /bochaApiKey/);
  // 内置「深度调研」模板随办公模板拆至 office-skills.json，由 ctx.skills 加载
  assert.match(officeSkillsSource, /深度调研/);
  // 子代理派发：dispatch_agent 工具、深度限制防递归、审批串行化、渲染端活动类型
  assert.match(agent, /case "dispatch_agent"/);
  assert.match(agent, /子代理不能再派发子代理/);
  assert.match(agent, /queuedApproval/);
  assert.match(app, /dispatch_agent/);
  // 子代理那一行显示主题而不是任务提示词：派发工具带 title 主题，行标题经 subAgentTopic 归一
  assert.match(agent, /子任务主题/);
  assert.match(agent, /subAgentTopic/);
  assert.match(app, /process-subagent-text/);
  // 下拉菜单失焦关闭：统一 data-menu-root 标记 + 外部点击/Esc 监听
  assert.match(app, /data-menu-root/);
  assert.match(app, /anyMenuOpen/);
  // Hermes 式学习闭环：update_skill 技能自我改进、skill-updated 持久化、用户画像记忆
  assert.match(agent, /case "update_skill"/);
  assert.match(agent, /type: "skill-updated"/);
  assert.match(main, /skill-updated/);
  assert.match(main, /updateSkill/);
  assert.match(app, /skill-updated/);
  assert.match(agent, /用户画像/);
  // 控制台：debug-log 事件（模型请求/响应、工具调用/结果、SSE/JSON 传输标注）与渲染端抽屉
  assert.match(agent, /type: "debug-log"/);
  assert.match(agent, /onTransport/);
  assert.match(agent, /SSE 流式/);
  assert.match(app, /DebugConsole/);
  assert.match(app, /debug-log/);
  // 上下文占用：优先端点实测 usage（SSE include_usage / JSON usage），渲染端回退中文估算
  assert.match(agent, /include_usage/);
  assert.match(agent, /type: "context-usage"/);
  assert.match(agent, /onUsage/);
  assert.match(app, /contextTokens/);
  assert.match(app, /context-usage/);
  assert.match(providers, /k3:\s*1048576/);
  assert.match(providers, /deepseek-v4-flash-vision-exp/);
  assert.match(agent, /isDeepSeekNativeVisionModel/);
  assert.match(agent, /validateImagesForNativeVisionModel/);
  assert.match(agent, /DEEPSEEK_VISION_IMAGE_ROLES/);
  assert.match(app, /agentEvent\.used \+ agentEvent\.completion/);
  assert.match(app, /contextTokens:\s*total/);
  // 用量统计：token-usage 事件按模型落盘，渲染端表格汇总
  assert.match(agent, /type: "token-usage"/);
  assert.match(agent, /estimateMessagesTokens/);
  assert.match(main, /appendUsageStat/);
  assert.match(usageHooksIpcSource, /trustedHandle\("usage:list"/);
  assert.match(preload, /listUsageStats/);
  assert.match(app, /listUsageStats/);
  assert.match(app, /用量统计/);
  // Claude Code 借鉴：系统提示词静态/动态分层、工具描述分工策略、read_file 分页、microcompact 裁剪
  assert.match(agent, /# 任务纪律/);
  assert.match(agent, /静态纪律在前、会话动态信息在尾/);
  assert.match(agent, /读文件内容用 read_file（不要 cat）/);
  assert.match(agent, /sliceLines/);
  assert.match(agent, /pruneOldToolResults/);
  assert.match(agent, /contextLimit/);
  assert.match(main, /contextLimit/);
  assert.match(app, /contextLimit/);
  // 工具扩充：查找/检索/追加/复制/移动/删除/日期/Excel 导出
  assert.match(agent, /find_files/);
  assert.match(agent, /search_in_files/);
  assert.match(agent, /append_file/);
  assert.match(agent, /delete_file/);
  assert.match(agent, /get_datetime/);
  assert.match(agent, /export_excel_workbook/);
  // hooks 体系：before_tool 拦截，block / require_approval，用户级 + 工作区级
  assert.match(agent, /evaluateHooks/);
  assert.match(agent, /require_approval/);
  assert.match(main, /hooks\.json/);
  assert.match(main, /readHooks/);
  // 自动 compact 摘要：独立无工具请求、结构化摘要、失败熔断
  assert.match(agent, /compactConversation/);
  assert.match(agent, /tools === false/);
  assert.match(agent, /context-compacted/);
  assert.match(app, /context-compacted/);
  // 服务端判定上下文超限（本地估不准时）的兜底：强制压缩后重试，而不是直接终止任务
  assert.match(agent, /isContextOverflowError/);
  assert.match(agent, /context_length_exceeded|context\[_ \]\?length/);
  assert.match(agent, /服务端判定上下文超限，强制压缩/);
  assert.match(agent, /overflowRetries/);
  assert.match(agent, /pruneOldToolResults\(messages, contextLimit, true\)/);
  // 老式 .doc 转换器探测链 + 内置 hooks（保护 hooks.json、拦灾难命令）
  assert.match(agent, /extractLegacyDoc/);
  assert.match(agent, /textutil/);
  assert.match(agent, /builtinHooks/);
  assert.match(agent, /\.dyworker\/hooks\.json/);
  // /goal 跨轮目标驱动:斜杠命令 → 会话级 goal → 注入系统提示,goalDriven 强制持续执行
  assert.match(app, /builtin:goal/);
  assert.match(app, /goalDriven/);
  assert.match(app, /<GoalBanner/);
  // 达成闭环:finish_task 带 goalAchieved → 结果回传 → 渲染端解除目标;横幅可手动标记达成
  assert.match(app, /handleGoalAction/);
  assert.match(app, /result\.goalAchieved/);
  assert.match(main, /payload\?\.goal/);
  assert.match(agent, /长期目标是/);
  assert.match(agent, /goalAchieved/);
  // 防止休眠:prevent-app-suspension(屏幕照常锁屏)、任务计数跟踪、三档设置
  assert.match(main, /powerSaveBlocker/);
  assert.match(main, /prevent-app-suspension/);
  assert.match(main, /trackTaskStart/);
  assert.match(main, /normalizePreventSleep/);
  assert.match(app, /preventSleep/);
  assert.match(app, /仅任务运行期间/);
  // Codex 风格设置:双栏导航 + 搜索 + 分区;用量统计与钩子规则并入设置页
  assert.match(app, /settings-nav/);
  assert.match(app, /搜索设置…/);
  assert.match(app, /HooksPanel/);
  assert.match(app, /UsageStatsPanel/);
  assert.match(usageHooksIpcSource, /trustedHandle\("hooks:list"/);
  assert.match(usageHooksIpcSource, /trustedHandle\("hooks:open-user"/);
  assert.match(preload, /listHooks/);
  assert.match(preload, /openUserHooks/);
  // 多模型配置：设置页维护、输入区快速切换、主进程逐条加密保存密钥
  assert.match(app, /saveCurrentModel/);
  assert.match(app, /保存并使用/);
  assert.doesNotMatch(app, /把当前填写保存为配置/);
  assert.match(app, /删除后会立即生效/);
  assert.match(app, /activateModelProfile/);
  assert.match(app, /model-menu/);
  assert.match(hostSettingsService, /serializeSettings/);
  assert.match(hostSettingsService, /deserializeSettings/);
  assert.match(hostSettingsService, /needsSecretMigration/);
  assert.match(settingsStorage, /profiles: normalized\.profiles\.map/);
  assert.match(settingsStorage, /encryptSecret\(profile\.apiKey/);
  // 长期记忆：交互任务与定时任务默认复盘，非交互模式默认关闭（每轮任务结束前，服务内统一判定）
  assert.match(hostAgentService, /memoryReviewDue: options\.memoryReviewDue \?\? !options\.nonInteractive/);
  // 会话记忆：普通任务按会话 id 读取记忆页（session 作用域记忆随会话注入）
  assert.match(hostAgentService, /memoryPages: await this\.resolvers\.readMemoryPages\(sessionId\)/);
  assert.match(hostAgentService, /history: this\.resolvers\.history\(\)/);
  // 个人记忆知识库（LLM Wiki）：memory.json 只作队列，wiki 是唯一知识库。
  // 记忆域已上收 ctx.memory（host/services/memory.mts），IPC 在 memories-ipc 插件
  const memoryServiceSource = readSource(new URL("../electron/host/services/memory.mts", import.meta.url));
  const memoriesIpcSource = readSource(new URL("../electron/host/plugins/memories-ipc.mts", import.meta.url));
  assert.match(memoryServiceSource, /wikiReady\(\)/);
  assert.match(memoryServiceSource, /async consolidate\(/);
  assert.match(memoryServiceSource, /memory-overrides\.json|readOverrides\(\)/);
  assert.match(memoriesIpcSource, /trustedHandle\("memories:lint"/);
  assert.match(memoriesIpcSource, /inject: \["memory"\]/);
  assert.match(main, /void ctx\.memory\.wikiReady\(\)/);
  assert.match(app, /onSchedulesChanged[\s\S]*listMemories/);
  assert.match(main, /extractExplicitMemoryInstruction/);
  // IPC 纵深防御：所有 handler 必须经 trustedHandle 注册（校验 sender 是主渲染进程），
  // 唯一直接调用 ipcMain.handle 的地方是 trustedHandle 自己的定义
  assert.match(main, /function trustedHandle\(channel, handler\) \{\s*ipcMain\.handle\(channel/);
  const directHandles = main.match(/ipcMain\.handle\(/g) || [];
  assert.equal(directHandles.length, 1, "main.mjs 中只允许 trustedHandle 定义内出现一次 ipcMain.handle");
  // agent:send 入口已拆到 host/plugins/agent-ipc.mts；这里校验的是桌面任务执行体
  // executeAgentRun 内的顺序：显式记忆先于模型配置检查（配置缺失时也要先记下用户明说的记忆）
  const agentSend = main.slice(main.indexOf("async function executeAgentRun"));
  assert.ok(agentSend.indexOf("const explicitMemories") < agentSend.indexOf("if (!hasConfiguredModel(settings))"));
  assert.ok(agentSend.indexOf("assertDshModelSettings(") < agentSend.indexOf("const explicitMemories"));
  assert.match(agent, /externalPathsForTool/);
  assert.match(agent, /withModelTimeout/);
  // 工作区外路径:用户批准的目录授权在本次任务内覆盖子路径,审核助手放行仍单次
  assert.match(agent, /isAuthorized\(relativePath\)/);
  assert.match(agent, /批准后本次任务内有效；批准的是目录时，其子路径同样有效/);
  assert.match(agent, /persistExternalAuthorization/);
});

test("决策模型（Intern-Decision）的审批分档与工具组预路由贯穿设置、审核与主循环", () => {
  const review = readModuleSource(new URL("../electron/agent/review.mts", import.meta.url));
  const decisionClient = readModuleSource(new URL("../electron/agent/decision-client.mts", import.meta.url));
  const modelPanel = readSource(new URL("../src/features/settings/ModelSettingsPanel.tsx", import.meta.url));
  // 设置三端：审核来源下拉含 decision 选项，阈值字段进出渲染端与存储层
  assert.match(modelPanel, /value="decision"/);
  assert.match(modelPanel, /draft\.decisionEndpoint/);
  assert.match(modelPanel, /reviewerDecisionThreshold/);
  assert.match(modelPanel, /toolsetRouteThreshold/);
  assert.match(settingsStorage, /normalizeDecisionThreshold/);
  assert.match(settingsStorage, /v === "decision"/);
  // 审核分档：decision 后端走决策客户端按阈值映射，界面操作跳过，故障 fail-closed 转人工
  assert.match(review, /backend === "decision" && !isStatefulUiOperation\(action\.kind(?:,\s*action\.args)?\)/);
  assert.match(review, /requestDecisionReview\(/);
  assert.match(review, /mapDecisionApproval\(distribution, settings\?\.reviewerDecisionThreshold\)/);
  assert.match(review, /决策模型服务不可用/);
  // 审计标签标明决策模型来源；主循环首轮前预路由、静默降级
  assert.match(agent, /决策模型\(Intern-Decision\)/);
  assert.match(agent, /requestToolsetRoute\(/);
  assert.match(agent, /工具组预路由（决策模型）/);
  // 决策客户端：端点归一化、不可达负缓存、输入容量上限、noul 预路由
  assert.match(decisionClient, /normalizeDecisionEndpoint/);
  assert.match(decisionClient, /markUnreachable/);
  assert.match(decisionClient, /DECISION_MAX_TOKENS = 8192/);
  assert.match(decisionClient, /export async function requestToolsetRoute/);
});

test("决策模型本地托管贯穿下载、运行时、服务托管与设置 UI", () => {
  const localDecision = readModuleSource(new URL("../electron/local-decision.mts", import.meta.url));
  const decisionServer = readModuleSource(new URL("../electron/local-decision-server.mts", import.meta.url));
  const localModelsIpc = readModuleSource(new URL("../electron/host/plugins/local-models-ipc.mts", import.meta.url));
  const mainSource = readModuleSource(new URL("../electron/main.mts", import.meta.url));
  const preload = readModuleSource(new URL("../electron/preload.cjs", import.meta.url));
  const settingsDialog = readSource(new URL("../src/features/settings/SettingsDialog.tsx", import.meta.url));
  const modelPanel = readSource(new URL("../src/features/settings/ModelSettingsPanel.tsx", import.meta.url));
  // 注册表：官方仓库整包（权重 + inference.py + requirements.txt），带字节数与 sha256
  assert.match(localDecision, /Shanghai_AI_Laboratory\/Intern-Decision-2B/);
  assert.match(localDecision, /inference\.py/);
  assert.match(localDecision, /requirements\.txt/);
  assert.match(localDecision, /sha256/);
  // 运行时：系统 Python（3.12–3.14）→ venv → 官方 requirements 安装，marker 幂等
  assert.match(localDecision, /PYTHON_MIN_MINOR = 12/);
  assert.match(localDecision, /"runtime:venv"/);
  assert.match(localDecision, /pip", "install", "-r"/);
  assert.match(localDecision, /\.dyw-deps-ready/);
  // 服务托管：waitForHealth 轮询 /health、空闲停、stderr 尾巴，官方 DecisionEngine 包装仅听 127.0.0.1
  assert.match(decisionServer, /\/health/);
  assert.match(decisionServer, /IDLE_STOP_MS/);
  assert.match(decisionServer, /stderrTail/);
  assert.match(decisionServer, /decision_server\.py/);
  const serverScript = readModuleSource(new URL("../electron/scripts/decision_server.py", import.meta.url));
  assert.match(serverScript, /127\.0\.0\.1/);
  assert.match(serverScript, /from inference import DecisionEngine/);
  // IPC 四件套与 voice-local 同构；下载完成即后台预热
  assert.match(localModelsIpc, /decision-local:status/);
  assert.match(localModelsIpc, /decision-local:download/);
  assert.match(localModelsIpc, /decision-local:download-progress/);
  assert.match(localModelsIpc, /decision-local:choose-dir/);
  assert.match(localModelsIpc, /ensureDecisionRuntime/);
  assert.match(localModelsIpc, /ensureLocalDecisionServer/);
  // 壳层：目录注入 + 保存后预热 + 退出清理 + 设置归一化
  assert.match(mainSource, /configureLocalDecision/);
  assert.match(mainSource, /warmDecisionService/);
  assert.match(mainSource, /stopLocalDecisionServer/);
  assert.match(settingsStorage, /normalizeDecisionService/);
  // 渲染端：服务方式下拉（remote/local）+ 分阶段进度；preload 桥接四件套
  assert.match(modelPanel, /draft\.decisionService/);
  assert.match(modelPanel, /value="local"/);
  assert.match(modelPanel, /decisionPhaseRuntime/);
  assert.match(settingsDialog, /getDecisionLocalStatus/);
  assert.match(settingsDialog, /decisionDownloadPhase/);
  assert.match(preload, /decision-local:download-progress/);
});

test("openworker 移植机制端到端接线(风险分级/常驻规则/收件箱/自我唤醒/留痕/审计)", () => {
  const agent = readModuleSource(new URL("../electron/agent.mts", import.meta.url));
  const risk = readSource(new URL("../electron/risk.mts", import.meta.url));
  const auditSource = readSource(new URL("../electron/audit.mts", import.meta.url));

  // 1. 统一风险分级:risk.mjs 为单源,审批管线 evaluateApproval 驱动,approvalDecision 保持兼容包装
  assert.match(risk, /export const RISK/);
  assert.match(risk, /export function classify/);
  assert.match(agent, /from "\.\/risk\.mts"/);
  assert.match(agent, /export function evaluateApproval/);
  assert.match(agent, /export function approvalDecision\(opts = \{\} as any\) \{\n\s+return evaluateApproval/);

  // 2. 常驻允许规则:匹配/建议、rules IPC、审批卡始终允许按钮;
  //    run_command 支持受信只读命令与常用开发命令按 argv 前缀规则化(command-prefix),
  //    系统破坏命令、computer-use 永不规则化
  assert.match(agent, /export function matchStandingRule/);
  assert.match(agent, /export function suggestStandingRule/);
  assert.match(agent, /shell asks forever/);
  assert.match(agent, /command-prefix/);
  assert.match(agent, /ruleTrustedPrograms/);
  assert.match(agent, /commandChainingPattern/);
  // 审核助手:规则定边界、模型做判断,系统破坏/外部路径/本机界面/钩子绕过审核
  assert.match(agent, /REVIEWER_POLICY/);
  assert.match(agent, /export async function reviewApproval/);
  assert.match(agent, /export function isReviewerEligible/);
  assert.match(agent, /reviewer-allowed/);
  // 审计与调试日志标明决策来源模型（本地内置/自定义端点/当前模型）
  assert.match(agent, /本地内置 Qwen3-0\.6B/);
  assert.match(agent, /model: reviewerModelLabel/);
  assert.match(auditSource, /entry\?\.model/);
  assert.match(main, /"reviewer"/);
  assert.match(rulesServiceSource, /standing-rules\.json/);
  assert.match(hostContext, /new RulesService\(ctx/);
  // rules:* IPC 已拆到 host/plugins/rules-ipc.mts（域拆分样板），断言随之迁移
  assert.match(rulesIpcSource, /trustedHandle\("rules:list"/);
  assert.match(rulesIpcSource, /trustedHandle\("rules:add"/);
  assert.match(rulesIpcSource, /trustedHandle\("rules:delete"/);
  // 依赖改为 cordis inject 声明（不再是手工塞 deps 包）
  assert.match(rulesIpcSource, /inject: \["rules"\]/);
  // 领域逻辑收编进 ctx.rules 服务：探针入参形状是「保存时能生效」的关键
  assert.match(rulesServiceSource, /kind === "command-prefix" \? \{ command: pattern \}/);
  assert.match(rulesServiceSource, /suggestStandingRule\(probeTool/);
  assert.match(main, /ctx\.plugin\(rulesIpcPlugin\(/);
  assert.match(main, /readStandingRules,/);
  assert.match(main, /return await ctx\.rules\.list\(\)/);
  assert.match(hostAgentService, /standingRules: await this\.resolvers\.readStandingRules\(\)/);
  assert.match(preload, /listRules:/);
  assert.match(preload, /addRule:/);
  assert.match(preload, /deleteRule:/);
  assert.match(app, /始终允许/);
  assert.match(app, /suggestedRule/);

  // 3. 审计日志:audit.mts 追加+轮转（createAuditLog 由 host 的 AuditService 包装，
  //    main 经 cordis 服务 ctx.audit 消费）,agent 决策点上报,渲染端可打开
  assert.match(auditSource, /export function createAuditLog/);
  assert.match(agent, /auditRecord\(/);
  assert.match(hostAuditService, /createAuditLog/);
  assert.match(main, /const auditLog = ctx\.audit/);
  assert.match(main, /audit\.jsonl/);
  // audit-ipc 已迁移到契约层：通道经 ctx.ipc.handle 注册，并用 ctx.effect 绑定生命周期
  assert.match(auditIpcSource, /ctx\.ipc\.handle\("audit:open"/);
  assert.match(auditIpcSource, /ctx\.effect\(\(\) => ctx\.ipc\.handle/);
  assert.match(auditIpcSource, /inject: \["audit", "ipc", "storage", "window"\]/);
  assert.match(preload, /openAuditLog:/);
  assert.match(app, /打开审计日志/);

  // 4. 审批收件箱 + ask_user:无人值守审批/提问进收件箱挂起,解决后原地恢复;重启孤儿条目标已失效
  //    状态与语义已上收 ctx.inbox（host/services/inbox.mts），IPC 在 inbox-ipc 插件；
  //    行为逐条由 tests/inbox.test.mjs 钉住，这里只查接线
  assert.match(agent, /functionTool\("ask_user"/);
  assert.match(agent, /case "ask_user"/);
  assert.match(agent, /requestUserInput/);
  assert.match(inboxServiceSource, /inbox\.json/);
  assert.match(main, /ctx\.inbox\.create\(/);
  assert.match(inboxIpcSource, /trustedHandle\("inbox:list"/);
  assert.match(inboxIpcSource, /trustedHandle\("inbox:resolve"/);
  assert.match(inboxIpcSource, /trustedHandle\("inbox:dismiss"/);
  assert.match(inboxIpcSource, /inject: \["inbox"\]/);
  assert.match(main, /ctx\.inbox\.expireOrphaned\(\)/);
  assert.match(main, /ctx\.inbox\.expireAll\(/);
  // 孤儿 pending 条目（等待 promise 已消失）在读取列表前自动判为失效，杜绝“已失效钉子户”卡片
  assert.match(inboxServiceSource, /sweepOrphaned\(\)/);
  assert.match(inboxServiceSource, /await this\.sweepOrphaned\(\)/);
  assert.match(inboxServiceSource, /this\.pending\.has\(item\.id\)/);
  // settle 与 create 共用落盘队列，避免 read-modify-write 互相覆盖
  assert.match(inboxServiceSource, /const run = this\.persistQueue\.then/);
  // 渲染层：决议失败也刷新列表（过期卡片移入“最近已处理”）；打开收件箱时重新拉取
  assert.match(app, /无论成败都刷新/);
  assert.match(app, /setInboxOpen\(true\);\s*\/\/ 打开时重新拉取/);
  assert.match(agentIpcSource, /trustedHandle\("agent:resolve-question"/);
  assert.match(preload, /listInbox:/);
  assert.match(preload, /resolveInbox:/);
  assert.match(preload, /resolveQuestion:/);
  assert.match(preload, /onInboxChanged:/);
  assert.match(app, /审批收件箱/);
  assert.match(app, /InboxDialog/);
  assert.match(app, /QuestionCard/);
  assert.match(app, /agentEvent\.type === "ask-user"/);
  assert.match(app, /inbox-badge/);

  // 5. 自我唤醒:sleep_until 工具 → sleeping 结果 → wakes.json 落盘 → 调度 tick 到点续跑 → sessions:append 回写
  assert.match(agent, /functionTool\("sleep_until"/);
  assert.match(agent, /case "sleep_until"/);
  assert.match(agent, /status: "sleeping"/);
  assert.match(main, /wakes\.json/);
  assert.match(main, /registerWake/);
  assert.match(main, /checkDueWakes/);
  assert.match(main, /resumeWake/);
  assert.match(main, /visibleConversationForSession/);
  assert.match(main, /sessions:append/);
  const schedulesIpcSource = readSource(new URL("../electron/host/plugins/schedules-ipc.mts", import.meta.url));
  assert.match(schedulesIpcSource, /trustedHandle\("wakes:cancel-for-session"/);
  assert.match(schedulesIpcSource, /inject: \["scheduler"\]/);
  assert.match(preload, /onSessionAppend:/);
  assert.match(preload, /cancelWakesForSession:/);
  assert.match(app, /onSessionAppend/);
  assert.match(app, /result\.status === "sleeping"/);

  // 6. 定时任务完整留痕:headless 运行也产出完整活动流/变更/计划
  assert.match(main, /createTranscriptCollector/);
  assert.match(main, /collector\.buildMessages/);
  assert.match(main, /scheduleSessionId/);
  // 渲染端与 main 的留痕归约处理同一组事件,防漂移
  for (const eventType of ["activity-update", "file-change", "plan-update"]) {
    assert.match(app, new RegExp(agentEventTypeRegex(eventType)));
    assert.match(main, new RegExp(`agentEvent\\.type === "${eventType}"`));
  }
});

test("技能引用消息只显示标签与正文,不回显完整提示词", () => {
  const types = readSource(new URL("../src/types.ts", import.meta.url));
  // 完整技能指令仍在 content 里发给模型;气泡只渲染 displayContent + 技能标签
  assert.match(types, /displayContent\?: string/);
  assert.match(types, /skillsUsed\?: string\[\]/);
  assert.match(app, /skillsUsed: selectedSkills/);
  assert.match(app, /message\.displayContent \?\? message\.content/);
  // 引用以 Codex 风格的绿色 chip 内联展示（消息与输入框共用）
  assert.match(app, /ref-chip/);
  assert.match(app, /ref-attachment-chip/);
  assert.match(styles, /\.ref-chip/);
  assert.match(styles, /\.ref-attachment-chip/);
  // 文件型技能注入技能目录位置,agent 不必再全盘搜索技能文件
  assert.match(app, /技能目录:/);
  assert.match(app, /pathDirname/);
});

test("IM 消息渠道端到端接线(QQ 官方机器人 / 微信 ClawBot)", () => {
  const qqBot = readSource(new URL("../electron/channels/qq-bot.mts", import.meta.url));
  const wechat = readSource(new URL("../electron/channels/wechat.mts", import.meta.url));
  const manager = readSource(new URL("../electron/channels/manager.mts", import.meta.url));
  const workspaceCmd = readSource(new URL("../electron/channels/workspace.mts", import.meta.url));
  const types = readSource(new URL("../src/types.ts", import.meta.url));

  // 1. QQ 官方机器人:手写协议(appSecret→token、gateway、WSS identify/心跳/resume)、归一化与出站切片
  assert.match(qqBot, /getAppAccessToken/);
  assert.match(qqBot, /api\.sgroup\.qq\.com/);
  assert.match(qqBot, /export function createQqBotClient/);
  assert.match(qqBot, /export function normalizeQqEvent/);
  // chunkText 已移至 shared.mjs，qq-bot 保留 re-export（对外导出形态不变）
  assert.match(qqBot, /export \{ chunkText \}/);
  assert.match(qqBot, /export function parseApprovalReply/);
  assert.match(qqBot, /C2C_MESSAGE_CREATE/);
  assert.match(qqBot, /GROUP_AT_MESSAGE_CREATE/);
  assert.match(qqBot, /input_notify/);

  // 2. 微信 ClawBot:扫码登录(官方 ilink 接口)+ weixin-clawbot 长轮询,凭据由 onLogin 回调落盘
  assert.match(wechat, /ilink\/bot\/get_bot_qrcode/);
  assert.match(wechat, /ilink\/bot\/get_qrcode_status/);
  assert.match(wechat, /await import\("weixin-clawbot"\)/);
  assert.match(wechat, /export function createWechatChannel/);
  assert.match(wechat, /async sendTyping/);

  // 3. 管理层:reconcile 热切换、每聊天串行队列、待决路由(审批回复不进任务队列)
  assert.match(manager, /export function createChannelManager/);
  assert.match(manager, /pendingByChat/);
  assert.match(manager, /reconcile/);
  assert.match(manager, /adapter\.sendTyping/);

  // 4. 主进程接线:渠道任务引擎、工作区维度的忙碌守卫、决议共用入口、状态广播、生命周期
  assert.match(main, /from "\.\/channels\/manager\.mts"/);
  assert.match(main, /async function runChannelTask/);
  // 判忙只看同一工作区：不同工作区的桌面/定时任务不再挡住渠道消息
  assert.match(main, /from "\.\/workspace-busy\.mts"/);
  assert.match(main, /function workspaceBlockers\(workspacePath, ignoreSessionId = ""\)/);
  assert.match(main, /if \(!blockers\.length\) break;/);
  assert.ok(
    !/activeAgents\.size \|\| ctx\.scheduler\.running \|\| runningChannelTaskCount > 0/.test(main),
    "渠道任务不应再等整机空闲（任何工作区的任务都挡住它）",
  );
  assert.match(main, /ctx\.inbox\.resolve\(/);
  // channels:get-status 已拆到 host/plugins/channels-ipc.mts（inject: ["channelManager"]）
  const channelsIpcSource = readSource(new URL("../electron/host/plugins/channels-ipc.mts", import.meta.url));
  assert.match(channelsIpcSource, /trustedHandle\("channels:get-status"/);
  assert.match(channelsIpcSource, /inject: \["channelManager"\]/);
  assert.match(main, /ctx\.plugin\(channelsIpcPlugin\(/);
  assert.match(main, /broadcastChannelsStatus/);
  // 渠道域由插件负责「创建 + 停机」：main 只传工厂，不再持有模块级 channelManager
  assert.match(main, /ctx\.plugin\(channelsPlugin\(\(\) => createChannelManager\(/);
  assert.match(main, /ctx\.channelManager\.reconcile\(/);
  assert.match(runtimeDomainsSource, /stop: \(manager\) => manager\?\.stopAll\?\.\(\)/);
  assert.match(main, /channel-chats\.json/);
  assert.match(main, /channel-credentials\.json/);
  // 设置保存与启动时热生效
  assert.match(settingsIpcSource, /await reconcileChannels\(\)/);
  assert.match(main, /void reconcileChannels\(\)\.catch/);
  // 渠道内可整条发送「更换工作目录至…」切换该聊天操作目录,并回写 channel-chats.json
  assert.match(workspaceCmd, /export function parseWorkspaceSwitch/);
  assert.match(workspaceCmd, /export async function resolveWorkspaceSwitch/);
  assert.match(workspaceCmd, /export function looksLikePathDirective/);
  assert.match(main, /from "\.\.\/channels\/workspace\.mts"/);
  assert.match(main, /parseWorkspaceSwitch\(text\)/);
  assert.match(main, /resolveWorkspaceSwitch\(workspaceTarget, workspacePath\)/);
  assert.match(main, /looksLikePathDirective\(workspaceTarget\)/);
  assert.match(main, /工作目录已更换为/);

  // 5. 设置存储:channels 序列化、QQ appSecret 加密、微信凭据独立加密落盘
  assert.match(settingsStorage, /normalizeChannels/);
  assert.match(settingsStorage, /encryptChannelSecret/);
  assert.match(settingsStorage, /decryptChannelSecret/);

  // 6. 渲染端:消息渠道 tab、凭据表单、扫码二维码、状态订阅
  assert.match(app, /消息渠道/);
  assert.match(app, /ChannelsPanel/);
  assert.match(app, /getChannelsStatus/);
  assert.match(app, /onChannelsStatus/);
  assert.match(app, /awaiting-scan/);
  assert.match(preload, /getChannelsStatus:/);
  assert.match(preload, /onChannelsStatus:/);
  assert.match(types, /ChannelsConfig/);
  assert.match(types, /ChannelsStatusMap/);
  assert.match(styles, /\.channel-status-dot/);

  // 7. 渠道会话:立即上屏(先发用户消息)、失败也留痕、列表渠道徽标、可固定渠道模型
  assert.match(main, /sendUserMessage\(\)/);
  assert.match(main, /sendAssistantMessages/);
  assert.match(main, /channel,\s*runtime:channelRuntime,\s*createdAt/);
  assert.match(main, /出错了:\$\{message\}/);
  assert.match(main, /modelProfileId/);
  assert.match(settingsStorage, /modelProfileId/);
  assert.match(types, /channel\?: "qq" \| "wechat"/);
  assert.match(app, /session-channel-badge/);
  assert.match(app, /渠道任务模型/);
  assert.match(app, /workspacePath: payload\.workspacePath \|\| session\.workspacePath/);
  assert.match(main, /await sendTyping\(\)/);
  assert.doesNotMatch(main, /收到,正在处理…/);
  assert.match(main, /outboundAttachments = await buildChannelAttachments\(pendingMedia\)/);
  assert.match(main, /\(built\.at\(-1\) as any\)\.attachments = outboundAttachments/);
  assert.match(styles, /\.session-channel-badge/);

  // 7b. 渠道会话实时进度：运行期间把关键 agent 事件流式转发渲染端，
  //     不再等全部结束才一次性 append（否则用户只看到用户消息、AI 侧长时间无动静）
  assert.match(main, /CHANNEL_STREAM_EVENT_TYPES/, "渠道实时事件白名单");
  assert.match(main, /forwardChannelEvent/, "渠道任务运行期间转发事件");
  assert.match(main, /forwardChannelEvent\(agentEvent\)/, "emit 时透传运行中事件");
  assert.match(main, /type: "agent-finished"/, "渠道任务结束时发收尾事件");
  assert.match(app, /const target = sessionsRef\.current\.find/, "渲染端按会话定位渠道任务");
  assert.match(app, /!target\.channel/, "只处理渠道会话，不碰桌面会话");
  assert.match(app, /ensureChannelAssistant/, "渠道会话流式 assistant 占位");
  assert.match(app, /channelStreamIds/, "按会话跟踪流式消息 id");

  // 8. 渠道审批:收件箱 create 不能把内层 promise 包进 async 外层(会吞掉 .itemId,
  //    IM 回复「允许」路由不到挂起条目——regression);渠道审批模式与全局/会话设置统一。
  //    行为断言在 tests/inbox.test.mjs（create 返回值带 itemId 且决议后能恢复）
  assert.doesNotMatch(inboxServiceSource, /async create\(partial\)/);
  assert.match(inboxServiceSource, /pending\.itemId = item\.id/);
  assert.match(inboxServiceSource, /this\.persistQueue/);
  assert.match(main, /normalizeApprovalMode\(settings\?\.approvalMode\)/);
});

function agentEventTypeRegex(eventType) {
  return `agentEvent\\.type === "${eventType}"`;
}

test("main-process modules pass node --check syntax validation", async () => {
  const { execFileSync } = await import("node:child_process");
  const dir = new URL("../electron/", import.meta.url);
  for (const entry of fs.readdirSync(dir)) {
    if (!/\.(mjs|cjs)$/.test(entry)) continue;
    execFileSync(process.execPath, ["--check", fileURLToPath(new URL(entry, dir))], { stdio: "pipe" });
  }
});

test("分支管理与提交推送端到端接线（Codex 风格）", () => {
  // Git 入口移到会话工具菜单，保留分支管理功能。
  assert.match(app, /aria-label="Git 信息"/);
  assert.match(app, /创建并检出新分支/);
  assert.match(app, /未提交：\{gitInfo\.uncommitted\} 个文件/);
  assert.match(app, /switchBranch/);
  // 提交面板：AI 生成提交信息独立按钮、包含未暂存的更改、diff 统计、三个动作
  assert.match(app, /提交信息（留空按文件名自动生成）/);
  assert.match(app, /AI 生成提交信息/);
  assert.match(app, /包含未暂存的更改/);
  assert.match(app, /commit-diff-stats/);
  assert.match(app, /提交并推送/);
  // 主进程与 preload 的 Git 通道
  assert.match(gitIpcSource, /trustedHandle\("git:branches"/);
  assert.match(gitIpcSource, /trustedHandle\("git:commit"/);
  assert.match(gitIpcSource, /trustedHandle\("git:push"/);
  assert.match(main, /ctx\.plugin\(gitIpcPlugin\(/);
  assert.match(preload, /gitBranches/);
  assert.match(preload, /gitCommit/);
  assert.match(preload, /gitPush/);
  assert.match(styles, /\.branch-menu,/);
  assert.match(styles, /\.commit-panel\s*\{/);
});

test("右侧面板默认展示菜单且快捷键多平台适配", () => {
  // 初始没有任何标签页：浏览器只是菜单里的一个选项，用户选择之前什么都不打开（对照 Codex）
  // 状态已迁入 layoutStore（zustand），默认值不变
  assert.match(app, /toolPanelTabs: \[\],/);
  // 收起时的加号直接展示全部可用面板，选择后再展开。
  assert.match(app, /rightPanelOpen \? addMenuItems : toolPanelMenuItems\.filter/);
  // 菜单作为面板页面内容展示(对照 Codex),不是下拉浮层
  assert.match(app, /tool-panel-menu-page/);
  assert.doesNotMatch(app, /tool-panel-menu-host/);
  // 纯净菜单页(还没有真实标签页)不显示标签栏和 + 按钮；无标签页时始终派生显示菜单页
  // （拖动面板边框触发外部点击关闭也不会出现空白面板）
  assert.match(app, /menuPageShown = toolPanelMenuOpen \|\| toolPanelTabs\.length === 0/);
  assert.match(app, /pristineMenuPage = toolPanelTabs\.length === 0/);
  assert.match(app, /\{!pristineMenuPage && toolPanelTabs\.map/);
  // 只有插件登记的标签、且用户没点过任何一个时，也留在菜单页：
  // 内置插件开机异步登记，否则 activeToolPanelTab 回退到 tabs[0]，
  // 会变成「一打开右侧面板就是插件内容」
  assert.match(app, /pluginTabOnlyPendingChoice = !activeToolPanelTabId/);
  assert.match(app, /toolPanelTabs\.every\(\(tab\) => tab\.kind === "plugin"\)/);
  assert.match(app, /menuPageShown = toolPanelMenuOpen \|\| toolPanelTabs\.length === 0 \|\| pluginTabOnlyPendingChoice/);
  // 关掉最后一个标签页回到菜单页，而不是再开一个空白浏览器
  assert.doesNotMatch(app, /kind: "browser", title: "新标签页", url: "" \}\);\s*\n\s*setActiveToolPanelTabId\(id\)/);
  // 快捷键标签按平台切换（macOS 符号 / Windows·Linux 文字）
  assert.match(app, /shortcutLabel\("⌘T", "Ctrl\+T"\)/);
  assert.match(app, /shortcutLabel\("⌘P", "Ctrl\+P"\)/);
  assert.match(app, /shortcutLabel\("⌥⌘S", "Ctrl\+Alt\+S"\)/);
  // 快捷键实际接线
  assert.match(app, /resolvePanelShortcut\(event, platform\)/);
  assert.match(app, /onPanelShortcut/);
});

test("应用更新入口在设置的应用更新页,发现新版本时主导航底部出现下载按钮", () => {
  // 侧栏下载按钮：available/downloading/downloaded 三态
  assert.match(app, /function AppUpdateAction\(/);
  assert.match(app, /icon-button subtle app-update-button/);
  assert.match(app, /className="rail-profile" aria-label="设置"/);
  // 下载中把按钮变成圆环进度（SVG circle + dashoffset）
  assert.match(app, /app-update-ring/);
  assert.match(app, /strokeDashoffset/);
  assert.match(app, /strokeDasharray=\{circumference\}/);
  assert.match(styles, /\.app-update-ring-bar/);
  assert.match(styles, /\.app-update-ring-track/);
  // 更新按钮仍与设置入口放在同一组，移到常驻主导航底部。
  assert.match(app, /rail-footer[\s\S]*?<AppUpdateAction[\s\S]*?rail-profile/);
  // 更新内容（releaseNotes）展示
  assert.match(app, /app-update-notes/);
  assert.match(app, /status\.releaseNotes/);
  assert.match(styles, /\.app-update-notes-body/);
  // 主进程透传 releaseNotes（字符串或数组）
  assert.match(appUpdater, /releaseNotes/);
  assert.match(appUpdater, /releaseNotesText/);
  // 自动检查是静默的：启动后 + 每 6 小时
  assert.match(main, /check\(\{ silent: true \}\)/);
  assert.match(appUpdater, /silent/);
  // 设置页仍保留手动检查入口
  assert.match(app, /tab === "updates"/);
  assert.match(app, /settings-update-row/);
  assert.match(app, /onCheckUpdate=\{openAppUpdateDialog\}/);
  assert.match(app, /当前版本 \{appUpdate\.currentVersion/);
  assert.match(styles, /\.settings-update-row/);
  // 自动检查发现新版本不再强制弹窗，只点亮下载按钮
  assert.doesNotMatch(app, /status\.state === "available"\) setAppUpdateDialogOpen\(true\)/);
});

test("消息文本右键可复制选中内容,输入框右键支持复制/剪切/粘贴", () => {
  // 消息文本：选中后右键出现「复制」，只复制选中的文本
  assert.match(app, /handleMessageContextMenu/);
  assert.match(app, /window\.getSelection\(\)/);
  assert.match(app, /event\.currentTarget\.contains\(anchor\)/);
  assert.match(app, /copy-selection/);
  // 输入框：右键菜单含复制/剪切/粘贴，未选中时禁用复制与剪切
  assert.match(app, /handleComposerContextMenu/);
  assert.match(app, /selectionStart/);
  assert.match(app, /disabled: !hasSelection/);
  assert.match(app, /execCommand\("paste"\)/);
  assert.match(app, /navigator\.clipboard\?\.readText/);
  assert.match(app, /readClipboardText/);
  assert.match(app, /writeClipboardText/);
  assert.match(preload, /readClipboardText: \(\) =>/);
  assert.match(preload, /writeClipboardText: \(text\) =>/);
  assert.match(app, /已剪切/);
  assert.match(app, /粘贴失败，请检查剪贴板权限/);
  // 菜单关闭与贴边定位
  assert.match(app, /pointerdown/);
  assert.match(app, /context-menu/);
  assert.match(styles, /\.context-menu-item/);
  assert.match(styles, /\.context-menu\s*\{/);
});

test("会话存档保存链路做写放大治理：流式暂停常规保存 + 主进程合并写入", () => {
  // 主进程：sessions 存档按会话拆分（sessions/<id>.json + index.json），
  // 旧渲染端整档数组走合并写入器（2 秒间隔尾沿落盘）；增量直接 applyDelta。
  // 退出前 dispose 宿主（effect 中 flush），保证合并窗口内的最终快照不丢。
  // 装配已从 main 收敛到 cordis 宿主（host/context.mts + SessionsService）。
  assert.match(hostContext, /new SessionsService\(ctx, \{\s*dir: path\.join\(options\.userDataDir, "sessions"\),\s*legacyFile: path\.join\(options\.userDataDir, "sessions\.json"\)/);
  assert.match(hostSessionsService, /createCoalescedWriter\(\{/);
  assert.match(hostSessionsService, /minIntervalMs: 2000/);
  assert.match(hostSessionsService, /write: \(sessions\) => this\.archive\.saveAll\(sessions\)/);
  assert.match(hostSessionsService, /ctx\.effect\(\(\) => \(\) => this\.writer\.flush\(\)\)/);
  // sessions:save 已拆到 host/plugins/sessions-ipc.mts（存档走 ctx.sessions 服务）
  assert.match(sessionsIpcSource, /ctx\.sessions\.requestSave\(payload\)/);
  assert.match(sessionsIpcSource, /await ctx\.sessions\.applyDelta\(delta\)/);
  assert.match(main, /ctx\.plugin\(sessionsIpcPlugin\(/);
  assert.doesNotMatch(main, /writeJson\(dataFile\("sessions\.json"\)/);
  // 退出前等 disposeHost 完成（会话存档合并窗口的积压快照在服务清理里 flush），
  // 且必须是 await/race 真正等它，而不是 fire-and-forget
  assert.match(main, /app\.on\("before-quit"[\s\S]{0,2000}await Promise\.race\(\[\s*Promise\.resolve\(disposeHost\(ctx\)\)/);
  // 渲染端：按引用身份构建增量载荷（changed/removed/order/meta），不再整档重发
  assert.match(app, /createSessionSaveQueue/);
  assert.match(app, /sessionSaveQueue\.seed\(loaded/);
  assert.match(app, /sessionSaveQueue\.request\(sessionsRef\.current, activeIdRef\.current\)/);
  // 串行队列的成功确认、失败重试和快照合并由 performance-state.test.mjs 实际验证。
  assert.match(app, /if \(runningSessionIds\.size\) return;\s*\n\s*const timeout = window\.setTimeout\(\(\) => void saveSessionSnapshot\(\), 180\)/);
  assert.match(app, /SESSION_STREAMING_SAVE_INTERVAL_MS/);
  assert.match(app, /setInterval\(\(\) => \{\s*void saveSessionSnapshot\(\)/);

});

test("运行痕迹与渠道诊断日志有封顶清理，不再无限增长", () => {
  // traces 目录总量封顶 128MB（旧文件优先清理，当前轨迹保留）
  assert.match(main, /await enforceDirTotalSize\(traceDir, 128 \* 1024 \* 1024, \{ keep: \[traceFile\] \}\)/);
  // channel-debug.log 超过 5MB 截掉前半，只留近期记录
  assert.match(main, /await halveFileIfOversized\(file, 5 \* 1024 \* 1024\)/);
});

test("主进程产物布局与宿主装配顺序：打包后能加载渲染产物、启动不再 TDZ 崩溃", () => {
  // 1) 产物布局：main.mjs 在 dist/electron/，渲染产物在 dist/client/
  //    （package.json 的 build.files 与 main 字段）。相对 here 必须是 ../client；
  //    曾经的 ../dist/client 会解析成 dist/dist/client，打包后窗口空白。
  assert.match(main, /path\.join\(here, "\.\.\/client\/index\.html"\)/);
  assert.doesNotMatch(main, /"\.\.\/dist\/client\/index\.html"/);

  // 2) 启动顺序：createHost 的 registerService 回调在顶层 await 期间同步执行，
  //    此时模块后面声明的绑定仍处于 TDZ。运行期域改为在依赖就绪后的创建点 ctx.plugin，
  //    否则主进程启动即 ReferenceError（曾因 registerService 里引用 channelManager 崩过）。
  assert.doesNotMatch(main, /registerService:/);
  assert.doesNotMatch(main, /const channelManager = createChannelManager\(/);
  const channelsMounted = main.indexOf("ctx.plugin(channelsPlugin(() => createChannelManager(");
  const bgMounted = main.indexOf("ctx.plugin(backgroundTasksPlugin(() => createBackgroundTasksManager()))");
  assert.ok(channelsMounted > 0, "channels 域应由插件在创建点挂载");
  assert.ok(bgMounted > channelsMounted, "backgroundTasks 应在 channels 之后注册（dispose 逆序时先执行）");
  // 实例不再由本模块持有，消费点统一走 ctx.<name>
  assert.match(main, /ctx\.channelManager\.reconcile\(/);
  assert.match(main, /ctx\.plugin\(telemetryPlugin\(\(\) => createTelemetryController\(/);
  assert.match(main, /ctx\.plugin\(remoteMessagesPlugin\(\(hostCtx\) => createRemoteMessagesManager\(/);

  // 3) 收尾留痕：buildMessages 的 assistantContent 不能有默认值。定时/唤醒/渠道
  //    三处收尾只传 2 个参数，依赖 `assistantContent ?? fallback` 回退到
  //    result.finalText；默认成 "" 会让 `"" ?? fallback` 落成空串，
  //    会话留痕里存下空的助手正文。
  assert.match(main, /buildMessages\(userText, result, assistantContent\?: string\) \{/);
  assert.doesNotMatch(main, /assistantContent\s*=\s*""/);
});

// 渲染端写回闸门：引导失败时绝不允许把本地（空的/默认的）状态写回宿主。
// 真实事故：app:initial-state 抛错 → ready 仍被置真 → 用空状态保存 → 历史/配置被整批覆盖。
test("渲染端：引导失败后禁止任何写回", () => {
  assert.match(app, /bootstrapFailedRef/, "应有引导失败标记");
  assert.match(app, /bootstrapFailedRef\.current = true/, "getInitialState 失败时应置位");
  // 会话的两处保存（常规防抖 + 流式兜底）都必须带闸门
  const saveGuards = app.match(/if \(!ready \|\| !window\.dyworker \|\| bootstrapFailedRef\.current/g) || [];
  assert.ok(saveGuards.length >= 3, `会话与置顶的保存路径都应带闸门，实际 ${saveGuards.length} 处`);
  // 保存失败的原因既要进错误条，也要留给设置页就地提示（设置改成整页后错误条被遮住）
  assert.match(app, /if \(bootstrapFailedRef\.current\) \{\n\s+return failSave\(/, "手动保存设置也要被拦住");
  assert.match(app, /settingsSaveErrorRef\.current = message/, "保存失败原因要交给设置页");
});

// 过程思考项默认收起：内容只在用户点击时展开，流式进行中也不自动展开。
// 真实反馈：一段长推理自动展开会把整条过程流顶开，下面的过程行被挤出视野。
test("渲染端：过程思考项默认收起", () => {
  const start = app.indexOf("function ProcessThoughtItem");
  const end = app.indexOf("function ProcessSubagentItem");
  assert.ok(start > 0 && end > start, "App.tsx 里应有 ProcessThoughtItem");
  const block = app.slice(start, end);
  assert.match(block, /const \[open, setOpen\] = useState\(false\)/, "初始状态必须是收起");
  assert.doesNotMatch(block, /useState\(Boolean\(streaming\)\)/, "不得再按流式自动展开");
});

test("工作区会话默认展示最新5条，增量展开5条，收起后再展开重置为5条", () => {
  assert.match(app, /workspaceSessionVisibleCounts/);
  assert.match(app, /resolveWorkspaceVisibleCount/);
  assert.match(app, /nextWorkspaceVisibleCount/);
  assert.match(app, /resetWorkspaceVisibleCount\(group\.path\)/);
  assert.match(app, /if \(!nextOpen\) setWorkspaceSessionVisibleCounts\(\{\}\)/);
  assert.doesNotMatch(app, /hasActiveHiddenSession/);
  assert.doesNotMatch(app, /workspaceSessionsExpanded/);
});

test("长会话按15轮从最新到最旧向上懒加载，加载更多保持滚动锚定且导轨同步已加载轮次", () => {
  assert.match(app, /CONVERSATION_TURN_PAGE_SIZE/);
  assert.match(app, /sliceConversationWindow/);
  assert.match(app, /railTurns=\{conversationWindow\.loadedTurns\}/);
  assert.match(app, /scrollToTop/);
  assert.match(app, /conversationPrependAnchorRef/);
  assert.match(app, /suppressStickUntilRef/);
  assert.match(app, /conversation-load-more-bar/);
  assert.match(app, /conversation-load-more-button[\s\S]*>[\s\S]*加载更多/);
  assert.doesNotMatch(app, /conversation-turn-load-more/);
  assert.match(styles, /\.conversation-load-more-bar/);
});
