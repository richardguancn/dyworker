const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("dyworker", {
  // 同步暴露平台（sandbox preload 可直接读 process.platform）：首帧渲染就要用它决定
  // 显示自绘标题栏还是避让 mac 红绿灯，走异步 IPC 会闪现一帧错误布局
  platform: process.platform,
  mas: process.mas === true,
  createTerminal: (payload) => ipcRenderer.invoke('terminal:create', payload),
  readTerminal: (payload) => ipcRenderer.invoke('terminal:read', payload),
  writeTerminal: (payload) => ipcRenderer.invoke('terminal:write', payload),
  resizeTerminal: (payload) => ipcRenderer.invoke('terminal:resize', payload),
  closeTerminal: (payload) => ipcRenderer.invoke('terminal:close', payload),
  onTerminalEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('terminal:event', listener);
    return () => ipcRenderer.removeListener('terminal:event', listener);
  },
  getInitialState: () => ipcRenderer.invoke("app:initial-state"),
  saveSessions: (sessions) => ipcRenderer.invoke("sessions:save", sessions),
  // 任务/项目跨机迁移：导出为 .dyworker 迁移包 / 从迁移包导入
  exportSessionPackage: (payload) => ipcRenderer.invoke("sessions:export-package", payload),
  importSessionPackage: () => ipcRenderer.invoke("sessions:import-package"),
  // 局域网发现与点对点分享
  getLanShareState: () => ipcRenderer.invoke("lan-share:get-state"),
  updateLanShareConfig: (payload) => ipcRenderer.invoke("lan-share:update-config", payload),
  refreshLanSharePeers: () => ipcRenderer.invoke("lan-share:refresh-peers"),
  addLanSharePeer: (payload) => ipcRenderer.invoke("lan-share:add-peer", payload),
  removeLanSharePeer: (payload) => ipcRenderer.invoke("lan-share:remove-peer", payload),
  sendLanShare: (payload) => ipcRenderer.invoke("lan-share:send", payload),
  cancelLanShare: (payload) => ipcRenderer.invoke("lan-share:cancel-send", payload),
  respondLanShareIncoming: (payload) => ipcRenderer.invoke("lan-share:respond-incoming", payload),
  onLanSharePeersUpdated: (callback) => {
    const listener = (_event, peers) => callback(peers);
    ipcRenderer.on("lan-share:peers-updated", listener);
    return () => ipcRenderer.removeListener("lan-share:peers-updated", listener);
  },
  onLanShareIncoming: (callback) => {
    const listener = (_event, offer) => callback(offer);
    ipcRenderer.on("lan-share:incoming-request", listener);
    return () => ipcRenderer.removeListener("lan-share:incoming-request", listener);
  },
  onLanShareIncomingCancelled: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("lan-share:incoming-cancelled", listener);
    return () => ipcRenderer.removeListener("lan-share:incoming-cancelled", listener);
  },
  onLanShareTransferUpdate: (callback) => {
    const listener = (_event, transfer) => callback(transfer);
    ipcRenderer.on("lan-share:transfer-update", listener);
    return () => ipcRenderer.removeListener("lan-share:transfer-update", listener);
  },
  onLanShareImported: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("lan-share:imported", listener);
    return () => ipcRenderer.removeListener("lan-share:imported", listener);
  },
  savePinnedWorkspaces: (paths) => ipcRenderer.invoke("workspace-pins:save", paths),
  chooseWorkspace: () => ipcRenderer.invoke("workspace:choose"),
  chooseAttachments: (sessionId) => ipcRenderer.invoke("attachments:choose", sessionId),
  serializeCommandAttachments: (payload) => ipcRenderer.invoke('attachments:command-serialize', payload),
  browserFileUpload: (payload) => ipcRenderer.invoke('attachments:browser-upload', payload),
  saveClipboardImage: (payload) => ipcRenderer.invoke("attachments:save-clipboard-image", payload),
  readClipboardText: () => ipcRenderer.invoke("clipboard:read-text"),
  writeClipboardText: (text) => ipcRenderer.invoke("clipboard:write-text", text),
  writeClipboardImage: (payload) => ipcRenderer.invoke("clipboard:write-image", payload),
  readLocalImage: (path) => ipcRenderer.invoke("local-image:read", path),
  refreshWorkspace: (path) => ipcRenderer.invoke("workspace:refresh", path),
  getWorkspaceContext: (path) => ipcRenderer.invoke("workspace:context", path),
  readWorkspaceMarkdown: (workspacePath, filePath) => ipcRenderer.invoke("workspace:read-markdown", { workspacePath, filePath }),
  readFilePreview: (workspacePath, filePath) => ipcRenderer.invoke("workspace:preview-file", { workspacePath, filePath }),
  fileBrowserPaths: (workspacePath, filePath) => ipcRenderer.invoke('workspace:file-paths', { workspacePath, filePath }),
  openFileTerminal: (workspacePath, filePath) => ipcRenderer.invoke('workspace:file-terminal', { workspacePath, filePath }),
  saveFileAs: (workspacePath, filePath, content) => ipcRenderer.invoke('workspace:file-save-as', { workspacePath, filePath, content }),
  fileAppIcon: (workspacePath, filePath) => ipcRenderer.invoke('workspace:file-icon', { workspacePath, filePath }),
  choosePreviewFile: () => ipcRenderer.invoke("workspace:choose-preview-file"),
  onFilePanelRequest: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on("file:panel-request", listener);
    return () => ipcRenderer.removeListener("file:panel-request", listener);
  },
  readWorkspaceFile: (workspacePath, filePath) => ipcRenderer.invoke("workspace:read-file", { workspacePath, filePath }),
  writeWorkspaceFile: (workspacePath, filePath, content) => ipcRenderer.invoke("workspace:write-file", { workspacePath, filePath, content }),
  listTraces: (sessionId) => ipcRenderer.invoke("traces:list", sessionId),
  readTraces: (payload) => ipcRenderer.invoke("traces:read", payload),
  gitBranches: (workspacePath) => ipcRenderer.invoke("git:branches", workspacePath),
  gitDiffStats: (workspacePath) => ipcRenderer.invoke("git:diff-stats", workspacePath),
  gitCheckout: (workspacePath, branch) => ipcRenderer.invoke("git:checkout", { workspacePath, branch }),
  gitCreateBranch: (workspacePath, branch) => ipcRenderer.invoke("git:create-branch", { workspacePath, branch }),
  gitCommit: (payload) => ipcRenderer.invoke("git:commit", payload),
  gitSuggestCommitMessage: (workspacePath) => ipcRenderer.invoke("git:suggest-commit-message", workspacePath),
  gitPush: (workspacePath) => ipcRenderer.invoke("git:push", workspacePath),
  gitReviewOverview: (payload) => ipcRenderer.invoke("git:review-overview", payload),
  gitFileDiff: (payload) => ipcRenderer.invoke("git:file-diff", payload),
  gitStage: (workspacePath, paths) => ipcRenderer.invoke("git:stage", { workspacePath, paths }),
  gitDiscard: (workspacePath, paths) => ipcRenderer.invoke("git:discard", { workspacePath, paths }),
  listImportableBrowsers: () => ipcRenderer.invoke("browser-import:list"),
  importBrowserData: (payload) => ipcRenderer.invoke("browser-import:import", payload),
  listImportedHistory: () => ipcRenderer.invoke("browser-import:history"),
  getImportedLocalStorage: (origin) => ipcRenderer.invoke("browser-import:localstorage-entries", origin),
  markImportedLocalStorageDone: (origin) => ipcRenderer.invoke("browser-import:localstorage-done", origin),
  openPath: (path) => ipcRenderer.invoke("workspace:open", path),
  revealInFolder: (path) => ipcRenderer.invoke("workspace:reveal", path),
  openBrowser: (payload) => ipcRenderer.invoke("browser:open", payload),
  // 上报当前显示的内置浏览器 webview 及其所属激活会话：agent 的 browser__* 工具只作用于可见页面
  setActiveBrowserContents: (webContentsId, ownerSessionId) => ipcRenderer.send("browser:active-contents", webContentsId, ownerSessionId),
  // 上报面板里的浏览器标签页清单：助手的 browser__tabs 工具据此列出、切换、关闭标签页
  reportBrowserTabs: (payload) => ipcRenderer.send("browser:tab-state", payload),
  // 在系统默认浏览器打开网址
  openBrowserExternal: (url) => ipcRenderer.invoke("browser:open-external", url),
  // 设备模拟（手机/平板视图）：width/height 为 0 时关闭
  emulateDevice: (webContentsId, width, height) => ipcRenderer.invoke("browser:emulate-device", { webContentsId, width, height }),
  // 内置浏览器密码管理：保存/列表（不含明文）/按条解密/删除
  savePassword: (origin, username, password) => ipcRenderer.invoke("browser:save-password", { origin, username, password }),
  listPasswords: (origin) => ipcRenderer.invoke("browser:list-passwords", origin),
  revealPassword: (origin, username) => ipcRenderer.invoke("browser:reveal-password", { origin, username }),
  deletePassword: (origin, username) => ipcRenderer.invoke("browser:delete-password", { origin, username }),
  // 清除内置浏览器的浏览数据（Cookie/缓存/站点数据）
  clearBrowserData: (kinds) => ipcRenderer.invoke("browser:clear-data", kinds),
  // 下载进度广播
  onBrowserDownloadProgress: (callback) => {
    const listener = (_event, record) => callback(record);
    ipcRenderer.on("browser:download-progress", listener);
    return () => ipcRenderer.removeListener("browser:download-progress", listener);
  },
  onBrowserPanelRequest: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on("browser:panel-request", listener);
    return () => ipcRenderer.removeListener("browser:panel-request", listener);
  },
  takeoverBrowserControl: () => ipcRenderer.invoke("browser-control:takeover"),
  resumeBrowserControl: (payload) => ipcRenderer.invoke("browser-control:resume", payload),
  stopBrowserControl: () => ipcRenderer.invoke("browser-control:stop"),
  getBrowserControlStatus: () => ipcRenderer.invoke("browser-control:status"),
  validateBrowserSwitch: (request) => ipcRenderer.invoke('browser-control:validate-switch', request),
  listBackgroundBrowserHandoffs: () => ipcRenderer.invoke('background-browser-handoff:list'),
  showBackgroundBrowserHandoff: (id) => ipcRenderer.invoke('background-browser-handoff:show', id),
  readyBackgroundBrowserHandoff: (id) => ipcRenderer.invoke('background-browser-handoff:ready', id),
  chooseBackgroundBrowserFile: (id) => ipcRenderer.invoke('background-browser-handoff:choose-file', id),
  discardBackgroundBrowserHandoff: (id) => ipcRenderer.invoke('background-browser-handoff:discard', id),
  onBackgroundBrowserHandoffs: (callback) => {
    const listener = (_event, entries) => callback(entries);
    ipcRenderer.on('background-browser-handoff:state', listener);
    return () => ipcRenderer.removeListener('background-browser-handoff:state', listener);
  },
  onBrowserControlState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("browser-control:state", listener);
    return () => ipcRenderer.removeListener("browser-control:state", listener);
  },
  onBrowserControlResumed: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("browser-control:resumed", listener);
    return () => ipcRenderer.removeListener("browser-control:resumed", listener);
  },
  macComputerUsePermissions: (request, locale) => ipcRenderer.invoke("computer-use:mac-permissions", { request, locale }),
  getIsolatedDesktopStatus: () => ipcRenderer.invoke("isolated-desktop:status"),
  captureIsolatedDesktopFrame: (payload) => ipcRenderer.invoke("isolated-desktop:capture-frame", payload),
  sendIsolatedDesktopInput: (payload) => ipcRenderer.invoke("isolated-desktop:input", payload),
  stopIsolatedDesktopSession: (payload) => ipcRenderer.invoke("isolated-desktop:stop-session", payload),
  setAiCursorOverlay: (payload) => ipcRenderer.invoke("isolated-desktop:set-cursor-overlay", payload),
  onIsolatedDesktopState: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("isolated-desktop:state", listener);
    return () => ipcRenderer.removeListener("isolated-desktop:state", listener);
  },
  mcpStats: () => ipcRenderer.invoke("settings:mcp-stats"),
  importMcpBundle: () => ipcRenderer.invoke("settings:import-mcp-bundle"),
  saveSettings: (settings) => ipcRenderer.invoke("settings:save", settings),
  // 通用插件实时事件订阅：主进程插件通过 ctx.connection.emit(topic, payload) 推送
  onPluginEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("plugin-events:emit", listener);
    return () => ipcRenderer.removeListener("plugin-events:emit", listener);
  },
  // ---- 外观自定义：独立存储， trustedHandle 在主进程校验来源 ----
  getAppearance: () => ipcRenderer.invoke("appearance:get"),
  saveAppearance: (payload) => ipcRenderer.invoke("appearance:save", payload),
  getAppearanceCapabilities: () => ipcRenderer.invoke("appearance:capabilities"),
  importAppearanceImage: () => ipcRenderer.invoke("appearance:import-image"),
  readAppearanceImage: (imageId) => ipcRenderer.invoke("appearance:read-image", imageId),
  previewAppearance: (settings) => ipcRenderer.invoke("appearance:preview", settings),
  cancelAppearancePreview: (payload) => ipcRenderer.invoke("appearance:cancel-preview", payload),
  resetAppearance: () => ipcRenderer.invoke("appearance:reset"),
  onPanelShortcut: (callback) => {
    const listener = (_event, action) => {
      if (["browser", "files", "terminal", "review", "chat"].includes(action)) callback(action);
    };
    ipcRenderer.on("panel:shortcut", listener);
    return () => ipcRenderer.removeListener("panel:shortcut", listener);
  },
  onAppearanceReset: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on("appearance:reset", listener);
    return () => ipcRenderer.removeListener("appearance:reset", listener);
  },
  probeCredentials: (payload) => ipcRenderer.invoke("settings:probe-credentials", payload),
  // 拉取同一密钥下的可用模型列表（GET /models），设置页下拉切换模型用
  listModels: (payload) => ipcRenderer.invoke("settings:list-models", payload),
  getReviewerLocalStatus: () => ipcRenderer.invoke("reviewer-local:status"),
  downloadReviewerLocalModel: () => ipcRenderer.invoke("reviewer-local:download"),
  chooseReviewerLocalDir: () => ipcRenderer.invoke("reviewer-local:choose-dir"),
  onReviewerLocalDownloadProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("reviewer-local:download-progress", listener);
    return () => ipcRenderer.removeListener("reviewer-local:download-progress", listener);
  },
  getVoiceLocalStatus: () => ipcRenderer.invoke("voice-local:status"),
  downloadVoiceLocalModel: (payload) => ipcRenderer.invoke("voice-local:download", payload),
  chooseVoiceLocalDir: () => ipcRenderer.invoke("voice-local:choose-dir"),
  onVoiceLocalDownloadProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("voice-local:download-progress", listener);
    return () => ipcRenderer.removeListener("voice-local:download-progress", listener);
  },
  getTtsLocalStatus: () => ipcRenderer.invoke("tts-local:status"),
  downloadTtsLocalModel: (payload) => ipcRenderer.invoke("tts-local:download", payload),
  chooseTtsLocalDir: () => ipcRenderer.invoke("tts-local:choose-dir"),
  chooseTtsVoice: () => ipcRenderer.invoke("tts-local:choose-voice"),
  readTtsVoiceFile: (payload) => ipcRenderer.invoke("tts-local:read-voice", payload),
  writeTtsVoiceFile: (payload) => ipcRenderer.invoke("tts-local:write-voice", payload),
  speakText: (payload) => ipcRenderer.invoke("tts:speak", payload),
  onTtsLocalDownloadProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("tts-local:download-progress", listener);
    return () => ipcRenderer.removeListener("tts-local:download-progress", listener);
  },
  getDecisionLocalStatus: () => ipcRenderer.invoke("decision-local:status"),
  downloadDecisionLocalModel: (payload) => ipcRenderer.invoke("decision-local:download", payload),
  chooseDecisionLocalDir: () => ipcRenderer.invoke("decision-local:choose-dir"),
  onDecisionLocalDownloadProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("decision-local:download-progress", listener);
    return () => ipcRenderer.removeListener("decision-local:download-progress", listener);
  },
  getAppUpdateStatus: () => ipcRenderer.invoke("app-update:status"),
  checkForAppUpdate: () => ipcRenderer.invoke("app-update:check"),
  downloadAppUpdate: () => ipcRenderer.invoke("app-update:download"),
  installAppUpdate: () => ipcRenderer.invoke("app-update:install"),
  onAppUpdateStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("app-update:status", listener);
    return () => ipcRenderer.removeListener("app-update:status", listener);
  },
  completeChat: (payload) => ipcRenderer.invoke("chat:complete", payload),
  sendTask: (payload) => ipcRenderer.invoke("agent:send", payload),
  continueChildTask: (payload) => ipcRenderer.invoke('agent:continue-child', payload),
  removeQueuedTask: (payload) => ipcRenderer.invoke("agent:remove-queued", payload),
  runQueuedTaskNow: (payload) => ipcRenderer.invoke("agent:run-queued-now", payload),
  resolveApproval: (sessionId, actionId, approved) => ipcRenderer.invoke("agent:resolve-approval", { sessionId, actionId, approved }),
  cancelTask: (sessionId, runId) => ipcRenderer.invoke("agent:cancel", { sessionId, runId }),
  onAgentEvent: (callback) => {
    const listener = (_event, agentEvent) => callback(agentEvent);
    ipcRenderer.on("agent:event", listener);
    return () => ipcRenderer.removeListener("agent:event", listener);
  },
  listMemories: () => ipcRenderer.invoke("memories:list"),
  listUsageStats: () => ipcRenderer.invoke("usage:list"),
  listHooks: () => ipcRenderer.invoke("hooks:list"),
  openUserHooks: () => ipcRenderer.invoke("hooks:open-user"),
  listRules: () => ipcRenderer.invoke("rules:list"),
  addRule: (rule) => ipcRenderer.invoke("rules:add", rule),
  deleteRule: (id) => ipcRenderer.invoke("rules:delete", id),
  openAuditLog: () => ipcRenderer.invoke("audit:open"),
  listInbox: () => ipcRenderer.invoke("inbox:list"),
  resolveInbox: (payload) => ipcRenderer.invoke("inbox:resolve", payload),
  dismissInbox: (id) => ipcRenderer.invoke("inbox:dismiss", id),
  // ---- 使用统计与运营消息（不暴露设备凭据；凭据只在主进程保存）----
  reportUserActivity: () => ipcRenderer.send("telemetry:activity"),
  getTelemetryStatus: () => ipcRenderer.invoke("telemetry:status"),
  deleteTelemetryData: () => ipcRenderer.invoke("telemetry:delete-data"),
  listSystemMessages: () => ipcRenderer.invoke("system-messages:list"),
  markSystemMessageRead: (messageId) => ipcRenderer.invoke("system-messages:mark-read", messageId),
  markSystemMessageClicked: (messageId) => ipcRenderer.invoke("system-messages:mark-clicked", messageId),
  onSystemMessagesChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("system-messages:changed", listener);
    return () => ipcRenderer.removeListener("system-messages:changed", listener);
  },
  onSystemMessagesFocus: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("system-messages:focus", listener);
    return () => ipcRenderer.removeListener("system-messages:focus", listener);
  },
  resolveQuestion: (sessionId, requestId, answer) => ipcRenderer.invoke("agent:resolve-question", { sessionId, requestId, answer }),
  onInboxChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("inbox:changed", listener);
    return () => ipcRenderer.removeListener("inbox:changed", listener);
  },
  clearUsageStats: () => ipcRenderer.invoke("usage:clear"),
  deleteMemory: (id) => ipcRenderer.invoke("memories:delete", id),
  exportKnowledge: (payload) => ipcRenderer.invoke("knowledge:export", payload),
  knowledgeLocalFolders: (payload) => ipcRenderer.invoke("knowledge:local-folders", payload),
  updateMemory: (payload) => ipcRenderer.invoke("memories:update", payload),
  lintMemories: () => ipcRenderer.invoke("memories:lint"),
  listSkills: (workspacePath) => ipcRenderer.invoke("skills:list", workspacePath),
  listCuratedPlugins: (workspacePath) => ipcRenderer.invoke('curated-plugins:list', workspacePath),
  setCuratedPluginEnabled: (id, enabled) => ipcRenderer.invoke('curated-plugins:set-enabled', { id, enabled }),
  setSkillEnabled: (id, enabled, workspacePath) => ipcRenderer.invoke("skills:set-enabled", { id, enabled, workspacePath }),
  deleteSkill: (id) => ipcRenderer.invoke("skills:delete", id),
  createSkill: (payload) => ipcRenderer.invoke("skills:create", payload),
  updateSkill: (payload) => ipcRenderer.invoke("skills:update", payload),
  searchSkillLibraries: (query) => ipcRenderer.invoke("skill-libraries:search", { query }),
  installSkillFromLibrary: (payload) => ipcRenderer.invoke("skill-libraries:install", payload),
  listSchedules: () => ipcRenderer.invoke("schedules:list"),
  saveSchedule: (payload) => ipcRenderer.invoke("schedules:save", payload),
  deleteSchedule: (id) => ipcRenderer.invoke("schedules:delete", id),
  setScheduleEnabled: (id, enabled) => ipcRenderer.invoke("schedules:set-enabled", { id, enabled }),
  triggerSchedule: (id) => ipcRenderer.invoke("schedules:trigger-now", id),
  onSchedulesChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("schedules:changed", listener);
    return () => ipcRenderer.removeListener("schedules:changed", listener);
  },
  onScheduleRunStarted: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("schedules:run-started", listener);
    return () => ipcRenderer.removeListener("schedules:run-started", listener);
  },
  onSessionPrepend: (callback) => {
    const listener = (_event, session) => callback(session);
    ipcRenderer.on("sessions:prepend", listener);
    return () => ipcRenderer.removeListener("sessions:prepend", listener);
  },
  onSessionAppend: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("sessions:append", listener);
    return () => ipcRenderer.removeListener("sessions:append", listener);
  },
  onDshSessionRenamed: (callback) => {
    const listener = (_event,payload) => callback(payload);
    ipcRenderer.on('sessions:dsh-renamed',listener);
    return () => ipcRenderer.removeListener('sessions:dsh-renamed',listener);
  },
  onDshSessionCreated: (callback) => {
    const listener=(_event,payload)=>callback(payload);
    ipcRenderer.on('sessions:dsh-created',listener);
    return ()=>ipcRenderer.removeListener('sessions:dsh-created',listener);
  },
  cancelWakesForSession: (sessionId) => ipcRenderer.invoke("wakes:cancel-for-session", sessionId),
  listPendingWakes: () => ipcRenderer.invoke("wakes:list-pending"),
  resumeWakeNow: (sessionId) => ipcRenderer.invoke("wakes:resume-now", sessionId),
  onWakeStatus: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("wake:status", listener);
    return () => ipcRenderer.removeListener("wake:status", listener);
  },
  onInboxFocusItem: (callback) => {
    const listener = (_event, item) => callback(item);
    ipcRenderer.on("inbox:focus-item", listener);
    return () => ipcRenderer.removeListener("inbox:focus-item", listener);
  },
  getChannelsStatus: () => ipcRenderer.invoke("channels:get-status"),
  onChannelsStatus: (callback) => {
    const listener = (_event, statusMap) => callback(statusMap);
    ipcRenderer.on("channels:status", listener);
    return () => ipcRenderer.removeListener("channels:status", listener);
  },
  // iOS 远程连接（服务中继 + IAM 登录）
  getRemoteRelayState: () => ipcRenderer.invoke("remote-relay:get-state"),
  updateRemoteRelayConfig: (payload) => ipcRenderer.invoke("remote-relay:update-config", payload),
  loginRemoteRelayIam: (payload) => ipcRenderer.invoke("remote-relay:iam-login", payload),
  logoutRemoteRelayIam: () => ipcRenderer.invoke("remote-relay:iam-logout"),
  createRemoteRelayPairCode: () => ipcRenderer.invoke("remote-relay:create-pair-code"),
  revokeRemoteRelayDevice: (deviceId) => ipcRenderer.invoke("remote-relay:revoke-device", { deviceId }),
  onRemoteRelayStateChanged: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("remote-relay:state-changed", listener);
    return () => ipcRenderer.removeListener("remote-relay:state-changed", listener);
  },
  onRemoteSessionsUpdated: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("sessions:remote-updated", listener);
    return () => ipcRenderer.removeListener("sessions:remote-updated", listener);
  },
  transcribeAudio: (payload) => ipcRenderer.invoke("voice:transcribe", payload),
  readAudioAttachment: (path) => ipcRenderer.invoke("audio:read-attachment", { path }),
  minimize: () => ipcRenderer.invoke("window:minimize"),
  toggleMaximize: () => ipcRenderer.invoke("window:toggle-maximize"),
  close: () => ipcRenderer.invoke("window:close"),
  onWindowStateChange: (callback) => {
    const listener = (_event, maximized) => callback(maximized);
    ipcRenderer.on("window:maximized-changed", listener);
    return () => ipcRenderer.removeListener("window:maximized-changed", listener);
  },
  reportWindowPointerDown: () => ipcRenderer.send("window:pointer-down"),
  // Linux 透明阴影窗口：指针进入/离开透明留白区时切换点击穿透（fire-and-forget）
  setIgnoreMouse: (ignore) => ipcRenderer.send("window:set-ignore-mouse", Boolean(ignore)),
  // Linux 上忽略态由主进程轮询光标位置恢复（forward 选项不支持 Linux），
  // 恢复后通知渲染端复位本地状态，避免下一次切换漏发
  onWindowIgnoreMouseRestored: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("window:ignore-mouse-restored", listener);
    return () => ipcRenderer.removeListener("window:ignore-mouse-restored", listener);
  },
  listBackgroundTasks: (sessionId) => ipcRenderer.invoke("background-tasks:list", sessionId),
  startBackgroundTask: (payload) => ipcRenderer.invoke("background-tasks:start", payload),
  stopBackgroundTask: (taskId) => ipcRenderer.invoke("background-tasks:stop", taskId),
  restartBackgroundTask: (taskId) => ipcRenderer.invoke("background-tasks:restart", taskId),
  getBackgroundTaskLogs: (taskId) => ipcRenderer.invoke("background-tasks:get-logs", taskId),
  onBackgroundTaskUpdate: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("background-tasks:update", listener);
    return () => ipcRenderer.removeListener("background-tasks:update", listener);
  },
  // 插件管理（主机侧 host/plugins/plugins-ipc.mts）。通道名即契约，改名要同步两边。
  listPlugins: () => ipcRenderer.invoke("plugins:list"),
  modsList: () => ipcRenderer.invoke('mods:list'),
  modsInstall: (input) => ipcRenderer.invoke('mods:install',input),
  modsCheck: (directory) => ipcRenderer.invoke('mods:check',directory),
  modsEnable: (input) => ipcRenderer.invoke('mods:enable',input),
  modsConfigure: (input) => ipcRenderer.invoke('mods:configure',input),
  modsUninstall: (id) => ipcRenderer.invoke('mods:uninstall',id),
  modsSnapshot: (input) => ipcRenderer.invoke('mods:snapshot',input),
  modsAction: (input) => ipcRenderer.invoke('mods:action',input),
  modsChooseDirectory: () => ipcRenderer.invoke('mods:choose-directory'),
  pluginCatalog: (payload) => ipcRenderer.invoke("plugins:catalog", payload),
  pluginDetails: (id) => ipcRenderer.invoke("plugins:detail", id),
  checkPluginCompatibility: (spec) => ipcRenderer.invoke("plugins:compatibility", spec),
  installPlugin: (payload) => ipcRenderer.invoke("plugins:install", payload),
  installPluginPackage: (payload) => ipcRenderer.invoke("plugins:install-package", payload),
  enablePlugin: (id) => ipcRenderer.invoke("plugins:enable", id),
  disablePlugin: (id) => ipcRenderer.invoke("plugins:disable", id),
  configurePlugin: (payload) => ipcRenderer.invoke("plugins:configure", payload),
  updatePluginMetadata: (payload) => ipcRenderer.invoke("plugins:update-metadata", payload),
  uninstallPlugin: (id) => ipcRenderer.invoke("plugins:uninstall", id),
  reloadPlugins: () => ipcRenderer.invoke("plugins:reload"),
  pluginClientBundles: (id) => ipcRenderer.invoke("plugins:client-bundles", id),
  // 插件 HTTP 路由：渲染端对 /api/* 的 fetch 经这里进主进程执行
  pluginApiFetch: (payload) => ipcRenderer.invoke("plugin-api:fetch", payload),
  pluginApiCancel: (requestId) => ipcRenderer.invoke("plugin-api:cancel", requestId),
  pluginApiRoutes: () => ipcRenderer.invoke("plugin-api:routes"),
  // 插件视图要的会话投影（sessionId + key）
  pluginProjection: (payload) => ipcRenderer.invoke("plugins:projection", payload),
  dshOperation: (payload) => ipcRenderer.invoke('plugins:dsh-operation', payload),
  managedPluginsRoot: () => ipcRenderer.invoke("plugins:managed-root"),
  choosePluginDirectory: () => ipcRenderer.invoke("plugins:choose-directory"),
  listCreatedPlugins: () => ipcRenderer.invoke("plugins:list-created"),
  inspectPluginExport: (target) => ipcRenderer.invoke("plugins:inspect-export", { target }),
  exportPluginPackage: (payload) => ipcRenderer.invoke("plugins:export-package", payload),
  choosePluginShareFile: () => ipcRenderer.invoke("plugins:choose-share-file"),
  inspectPluginSharePackage: (payload) => ipcRenderer.invoke("plugins:inspect-share-package", payload),
  importPluginSharePackage: (payload) => ipcRenderer.invoke("plugins:import-share-package", payload),
  getPathForFile: (file) => {
    try {
      return webUtils?.getPathForFile?.(file) || "";
    } catch {
      return "";
    }
  },
  createPluginFromCard: (payload) => ipcRenderer.invoke("plugins:card-create", payload),
  cancelCardPluginCreation: (payload) => ipcRenderer.invoke("plugins:card-cancel", payload),
  onPluginSyncRequest: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on("plugins:sync-request", listener);
    return () => ipcRenderer.removeListener("plugins:sync-request", listener);
  },
  replyPluginSync: (payload) => ipcRenderer.send("plugins:sync-reply", payload),
  onPluginsUpdated: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("plugins:updated", listener);
    return () => ipcRenderer.removeListener("plugins:updated", listener);
  },
});
