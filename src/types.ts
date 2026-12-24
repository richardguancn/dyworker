import type { ContextLimitOverride } from '../electron/model-context.ts';
import type { ReasoningOverride } from '../electron/model-reasoning.ts';
import type { VisionOverride } from '../electron/model-vision.ts';

export type Role = "user" | "assistant" | "system";

export type ActivityKind =
  | "thinking"
  | "commentary"
  | "update_plan"
  | "list_files"
  | "view_image"
  | "read_file"
  | "ocr_file"
  | "write_file"
  | "edit_file"
  | "make_directory"
  | "append_file"
  | "copy_file"
  | "move_file"
  | "delete_file"
  | "find_files"
  | "search_in_files"
  | "get_datetime"
  | "export_excel_workbook"
  | "run_command"
  | "save_memory"
  | "search_history"
  | "read_history_context"
  | "list_skills"
  | "load_skill"
  | "save_skill"
  | "update_skill"
  | "plugin_inspect"
  | "plugin_manage"
  | "web_search"
  | "gov_search"
  | "fetch_web_page"
  | "scan_sensitive_info"
  | "check_official_document"
  | "dispatch_agent"
  | "ask_user"
  | "sleep_until"
  | "finish";

export interface ActivityRecord {
  id: string;
  kind: ActivityKind;
  title: string;
  detail?: string;
  status: "running" | "success" | "error";
  durationMs?: number;
  commentary?: string;
  // process-chain：活动挂到的计划步骤 id（plan-update 时补稳定 id）
  stepId?: string;
  // process-chain：活动阶段（plan/execute/verify/fix/deliver），失败后同目标重试打 fix
  phase?: "plan" | "execute" | "verify" | "fix" | "deliver";
  // process-chain：子代理分支标记，带 branch 的活动不混入主活动流
  branch?: { parentId: string; title?: string; depth: number };
  // 子代理（dispatch_agent）分支活动：展开该活动时嵌套显示的时间线，
  // 随 message.activities 一并落盘（sessions.json），会话重载后仍可见
  children?: ActivityRecord[];
}

export interface ApprovalAction {
  id: string;
  kind: string;
  title: string;
  details: string;
  // 模型生成的操作影响要点（Markdown 列表），审批卡上渲染在原始详情下方
  impact?: string;
  suggestedRule?: StandingRuleSuggestion;
}

// 常驻允许规则(见 electron/agent.mjs matchStandingRule):审批卡片「始终允许」生成
export interface StandingRuleSuggestion {
  kind: "path-glob" | "domain" | "mcp-tool" | "command-prefix";
  tool: string;
  pattern: string;
  label: string;
}

export interface StandingRule extends StandingRuleSuggestion {
  id: string;
  createdAt: string;
}

// 审批收件箱条目(见 electron/main.mjs createInboxItem):无人值守任务的审批/提问
export interface InboxItem {
  id: string;
  kind: "approval" | "question";
  sessionId: string;
  scheduleId?: string;
  tool?: string;
  title?: string;
  details?: string;
  // 模型生成的操作影响要点（Markdown 列表），收件箱审批卡上渲染
  impact?: string;
  question?: string;
  options?: string[];
  questionPresentation?: Pick<QuestionRequest, 'optionDescriptions' | 'header' | 'detail' | 'multiSelect' | 'answerFormat'>;
  createdAt: string;
  status: "pending" | "resolved" | "expired";
  resolution?: string;
  resolvedAt?: string;
}

// ask_user 工具的提问请求(交互会话内联显示)
export interface QuestionRequest {
  id: string;
  question: string;
  options: string[];
  optionDescriptions?: string[];
  header?: string;
  detail?: string;
  multiSelect?: boolean;
  answerFormat?: 'dsh';
}

export interface PlanStep {
  // 稳定 id（plan-update 时生成，同位置同名步骤保持同一 id），用于把活动挂到具体步骤下
  id?: string;
  title: string;
  status: "pending" | "in_progress" | "completed";
}

export interface FileChange {
  path: string;
  added: number;
  removed: number;
  diff?: string;
}

export interface DshVisibleTurn {
  user: {id:string;text:string;createdAt:string};
  replies: {id:string;text:string;createdAt:string;partial?:boolean;reasoning?:string;executedMessages:NonNullable<AgentResult['executedMessages']>}[];
}

export interface AgentResult {
  dshTurns?: DshVisibleTurn[];
  status: "done" | "paused" | "cancelled" | "error" | "sleeping" | "unverified";
  finalText: string;
  reason?: string;
  demo?: boolean;
  // 会话设有 /goal 且已核验整个目标达成时为 true；保留完成记录，不再驱动后续任务
  goalAchieved?: boolean;
  wake?: { wakeAt: string; reason: string };
  changes?: FileChange[];
  plan?: PlanStep[];
  memories?: Array<Omit<MemoryItem, "id" | "createdAt" | "workspacePath">>;
  workingContext?: string;
  executedMessages?: Array<{
    role: string;
    content: any;
    reasoning_content?: string;
    tool_calls?: any[];
    tool_call_id?: string;
  }>;
}

export interface DebugLogEntry {
  id: string;
  time: string;
  kind: "model-request" | "model-response" | "tool-call" | "tool-result";
  title: string;
  content: string;
}

// 统一轨迹事件（trace-console 底层，与 process-chain 共用同一条事件流）：
// 一切模型看到的内容都进这条 append-only 事件流，会话级落盘（userData/traces/<sessionId>.jsonl）可回放
export interface TraceEvent {
  seq: number;
  // 所属任务运行 id：跨 run 时 seq 会重置，控制台用 runId+seq 区分；历史回放合并依赖该字段
  runId?: string;
  time: string;
  turn: number;
  step: number;
  kind:
    | "model-request"
    // 首个流式增量（正文或思考）到达的时刻：只有它才能把「总时长」拆成
    // 首 token 延迟 + 生成时长，轨迹的请求计时面板要用
    | "model-first-token"
    | "model-response"
    | "tool-call"
    | "tool-result"
    | "token-usage"
    | "activity"
    | "activity-update"
    | "plan-update"
    | "file-change"
    | "context-compacted"
    // 上下文剪枝：较早的工具结果被占位符替换（microcompact），带上回收的估算 token
    | "context-pruned"
    | "agent-finished";
  direction: "in" | "out";
  target: "model" | "tool" | "system";
  // tool-result → tool-call、model-response → model-request、token-usage → 本轮请求/响应
  parentSeq?: number;
  title: string;
  content: string;
  usage?: {
    prompt: number;
    completion: number;
    estimated: boolean;
    /** 缓存命中的输入 token（供应商回报时才有） */
    cacheRead?: number;
    /** 写入缓存的输入 token */
    cacheWrite?: number;
    /** 推理（思考）token */
    reasoning?: number;
  };
  /** 请求的组成元信息（model-request 事件带出）：消息条数 / 工具定义条数与估算体积 */
  context?: {
    messages?: number;
    tools?: number;
    toolsTokens?: number;
    toolGroups?: Array<{ name: string; tools: string[] }>;
    systemTokens?: number;
    promptTokens?: number;
  };
  // 子代理嵌套深度（0=主代理，转发时加深）
  depth?: number;
  activityId?: string;
  // 活动类型（activity 投影带出，供后台任务拓扑页显示类型徽标）
  activityKind?: string;
  status?: string;
  phase?: string;
  stepId?: string;
  branch?: { parentId: string; title?: string; depth: number };
}

// 工具钩子规则(见 electron/agent.mjs evaluateHooks)
export interface HookRule {
  event?: string;
  tool: string | string[];
  path?: string;
  command?: string;
  action: "block" | "require_approval";
  message?: string;
}

// 一次模型调用的 token 用量记录；estimated=true 表示端点未回 usage、为本地估算
export interface UsageRecord {
  time: string;
  model: string;
  prompt: number;
  completion: number;
  estimated: boolean;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
}

// reviewer = 替我审批：低风险操作自动继续，越界操作由规则和审核助手判断，拿不准才转人工。
// allow-writes 仅作为旧版本数据的兼容值，新的界面和设置不再提供该模式。
export type ApprovalMode = "interactive" | "reviewer" | "allow-writes" | "full-access" | "deny-changes";

export interface RemoteRelayIamState {
  issuer: string;
  clientId: string;
  effectiveIssuer: string;
  loggedIn: boolean;
  userSub: string;
  userName: string;
  expiresAt: number;
}

export interface RemoteRelayPublicState {
  enabled: boolean;
  relayUrl: string;
  effectiveRelayUrl: string;
  relayUrlSource?: "custom" | "telemetry" | "default" | "none";
  hostId: string;
  hostName: string;
  connected: boolean;
  connecting: boolean;
  lastError: string;
  iam?: RemoteRelayIamState;
  pairCode: {
    code: string;
    expiresAt: number;
    qrPayload: string;
    qrRelayUrl?: string;
    qrDataUrl?: string;
  } | null;
  devices: Array<{
    deviceId: string;
    deviceName: string;
    pairedAt: string;
    lastSeenAt?: string;
    online: boolean;
  }>;
}

// 设置面板页签。原定义在 features/settings/SettingsDialog，因设置状态迁入 state 层而
// 上移到共享类型，SettingsDialog 继续 re-export 以保持既有引用路径不变。
export type BuiltinSettingsTab = "model" | "voice" | "search" | "network" | "power" | "plugins" | "updates" | "telemetry" | "channels" | "identity" | "appearance" | "memories" | "knowledge" | "skills" | "skill-libraries" | "plans" | "usage" | "hooks" | "about";
export type SettingsTab = BuiltinSettingsTab | (string & {});

export type AgentEvent =
  | { type: "dsh-conversation"; turns: DshVisibleTurn[] }
  | { type: "activity"; activity: ActivityRecord }
  | { type: "activity-update"; id: string; status: ActivityRecord["status"]; detail?: string; durationMs?: number; commentary?: string; branch?: { parentId: string; title?: string; depth: number } }
  | { type: "assistant-text"; text: string }
  // 推理模型的思考流（reasoning_content 累积文本）：不进正文，仅用于界面实时展示思考过程
  | { type: "assistant-reasoning"; text: string }
  | { type: "approval-request"; action: ApprovalAction }
  | { type: "approval-withdrawn"; actionId: string }
  | { type: "question-withdrawn"; requestId: string }
  | { type: "ask-user"; request: QuestionRequest }
  | { type: "debug-log"; entry: DebugLogEntry }
  | { type: "context-usage"; used: number; completion: number; total?: number; estimated: boolean }
  | { type: "context-compacted"; summary?: string }
  | { type: "queued"; count: number }
  | { type: "queue-start"; count: number }
  | { type: "token-usage"; model: string; prompt: number; completion: number; estimated: boolean }
  | { type: "file-change"; changes: FileChange[] }
  | { type: "plan-update"; steps: PlanStep[] }
  | { type: "memory-saved"; item: Omit<MemoryItem, "id" | "createdAt" | "workspacePath"> }
  | { type: "skill-saved"; item: { name: string; description: string; instructions: string } }
  | { type: "skill-updated"; item: { id: string; name: string; description: string; instructions: string } }
  | { type: "loop-state"; active: boolean; iteration: number; maximum: number; status: string }
  // 首条消息时由主进程并发生成的会话标题：渲染端仅在用户未手动重命名过时采用
  | { type: "session-title"; title: string }
  | { type: "agent-finished"; result: AgentResult }
  // 统一轨迹事件流（trace-console）：结构化投影，与 debug-log 等旧事件并行发出
  | { type: "trace"; trace: TraceEvent };

export interface SessionAgentEvent {
  sessionId: string;
  runId: string;
  // 渠道（QQ/微信）任务转发的事件带 true；桌面端 runTask 的事件没有此字段，
  // 渠道流式归约器凭它区分来源，避免同一运行被渲染成两个气泡
  channelRun?: boolean;
  // 手机端（iOS App 中继）触发的任务标记为 true，桌面渲染端据此接管实时事件流与审批卡片
  remoteRun?: boolean;
  childRun?: boolean;
  event: AgentEvent;
}

export interface Attachment {
  commandGrantId?: string;
  name: string;
  path: string;
  size: number;
  mimeType: string;
  isImage?: boolean;
  isVoice?: boolean;
  isDirectory?: boolean;
  duration?: number;
  previewUrl?: string;
  // 来自输入框 @token 的内联引用：气泡里随正文按顺序展示，不再重复渲染成 chip
  inlineRef?: boolean;
}

// 会话内选中文字的引用注释：quote 存所选文本（已归一化），comment 为可选评论
export interface MessageAnnotation {
  id: string;
  quote: string;
  comment: string;
}

export interface ChatMessage {
  dshTurnId?: string;
  dshStreaming?: boolean;
  dshMessageId?: string;
  dshAttachments?: import('./pluginRuntime/inputTriggers').SubmitAttachment[];
  dshAttachmentNames?: string[];
  pluginReferences?: import('./pluginRuntime/vendor/dsh-draft-editor/index.js').DraftSnapshot['references'];
  id?: string;
  role: Role;
  content: string;
  // 关联的任务运行标识：排队消息用它定位会话存档中的最新内容
  runId?: string;
  // 引用技能时:content 含完整技能指令(发给模型),气泡只显示 displayContent + skillsUsed 标签
  displayContent?: string;
  skillsUsed?: string[];
  // 折叠的长粘贴块：content 已含原文（发给模型），气泡按块折叠展示、可展开查看
  pasteBlocks?: Array<{ id: string; text: string }>;
  // @「标题」引用的历史会话：content 已含摘要块（发给模型），气泡按标题高亮、可点击跳转
  sessionRefs?: Array<{ id: string; title: string }>;
  createdAt: string;
  attachments?: Attachment[];
  activities?: ActivityRecord[];
  // 引用注释：quote/comment 已拼进 content 发给模型，气泡按 chip + 只读列表展示
  annotations?: MessageAnnotation[];
  // 推理模型的思考过程（流式累积）：不进正文、不回传模型，仅用于界面展示
  reasoning?: string;
  changes?: FileChange[];  plan?: PlanStep[];
  durationMs?: number;
  taskStatus?: AgentResult["status"] | "queued";
  taskReason?: string;
  workingContext?: string;
  executedMessages?: AgentResult["executedMessages"];
}

export type ActionCardSlot = "sidebar.right.pane.tab" | "workspace.page" | "conversation.view" | "custom";

export interface ActionCardProposal {
  id: string;
  title: string;
  summary: string;
  recommendedSlot: ActionCardSlot;
  slotReason?: string;
  prompt: string;
}

export interface ActionCardDecision {
  status: "idle" | "creating" | "created" | "undone" | "dismissed" | "failed" | "cancelled";
  chosenSlot: ActionCardSlot;
  customPlacement?: string;
  pluginId?: string;
  pluginName?: string;
  pluginDir?: string;
  error?: string;
  reportedToModel?: boolean;
  updatedAt?: string;
}

export interface SessionRecord {
  id: string;
  modelSelection?: import('../electron/session-model.mts').SessionModelSelection;
  parentSessionId?: string;
  dshForkAtSeq?: number;
  runtime?: 'dyworker' | 'dsh';
  /** 开启「创造模式」：直接挂载插件自省与安装/热挂载工具并允许写入托管插件目录 */
  creationMode?: boolean;
  /** 本会话内可选操作卡片（Action Card）的处理记录，键为 cardId */
  actionCardDecisions?: Record<string, ActionCardDecision>;
  title: string;
  // 用户手动重命名过：不再被自动生成的会话标题覆盖
  titleCustom?: boolean;
  workspacePath: string;
  // /goal 设定的长期目标：注入会话内每个任务的系统提示，交付前对照自检；
  // 状态与用时保存在 goalState；兼容只有 goal 字符串的旧会话
  goal?: string;
  goalState?: {
    id: string;
    status: 'active' | 'paused' | 'blocked' | 'complete';
    createdAt: number;
    elapsedMs: number;
    activeSince?: number;
    reason?: string;
  };
  // 上一轮实际读取和操作得到的工作资料，作为下一轮的隐藏上下文保存
  workingContext?: string;
  // 来源渠道(QQ/微信/飞书消息驱动的会话),用于列表标识
  channel?: "qq" | "wechat" | "feishu";
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  contextTokens?: number;
  contextTokensExact?: boolean;
  contextModel?: string;
  contextEndpoint?: string;
  // 会话累计 token 用量（含每轮请求的输入与输出；端点不回 usage 时为估算值）
  tokenStats?: { prompt: number; completion: number; requests: number };
  pinned?: boolean;
  archived?: boolean;
  // 后台完成未读：任务在非当前会话完成时置 true，点开会话即清除（列表小绿点）
  unread?: boolean;
}

// 会话保存增量载荷：渲染端按引用身份对比出「变化的会话」只发增量，
// order 是当前全部会话的权威顺序（主进程据此删除已不存在的会话文件）；
// meta 是渠道同步用的轻量信息。旧版整档数组仍被主进程兼容。
export interface SessionSavePayload {
  changed: SessionRecord[];
  removed: string[];
  order: string[];
  // 当前选中的会话 id：随增量落盘，重启后恢复选中
  activeId?: string;
  meta: Array<{ id: string; channel?: "qq" | "wechat" | "feishu"; workspacePath?: string }>;
}

export interface WorkspaceEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
  children?: WorkspaceEntry[];
  repository?: boolean;
}

export interface WorkspaceContext {
  name: string;
  branch: string;
}

// 工作区 Git 状态（见 electron/git.mjs）：分支管理与提交推送
export interface GitBranchesInfo {
  isRepo: boolean;
  current: string;
  branches: string[];
  uncommitted: number;
  hasRemote: boolean;
}

export interface GitDiffStats {
  isRepo: boolean;
  added: number;
  removed: number;
  files: number;
  untracked: number;
}

// Codex 风格审阅视图：工作区改动 vs 基线（HEAD 或 upstream）
export interface GitReviewFile {
  path: string;
  status: "M" | "A" | "D" | "U";
  added: number;
  removed: number;
  binary?: boolean;
}

export interface GitReviewOverview {
  isRepo: boolean;
  current: string;
  upstream: string;
  base: string;
  files: GitReviewFile[];
  totals: { added: number; removed: number };
}

// 本机可导入数据的浏览器（导入 Cookie、密码与浏览记录，见 electron/browser-import.mjs）
export interface BrowserImportSource {
  id: string;
  name: string;
  userDataDir: string;
  profiles: { id: string; name: string }[];
}

export interface BrowserImportKinds {
  cookies: boolean;
  passwords: boolean;
  history: boolean;
  localstorage: boolean;
}

export interface BrowserImportResult {
  ok: boolean;
  browser?: string;
  cookies?: number;
  passwords?: number;
  history?: number;
  localStorageOrigins?: number;
  localStorageKeys?: number;
  warnings?: string[];
  weakProtection?: boolean;
  error?: string;
}

// 已导入的浏览记录条目（地址栏联想用）
export interface ImportedHistoryEntry {
  url: string;
  title: string;
  visits: number;
  lastVisit: number;
}

// 浏览器 Computer Use 控制状态
export interface BrowserControlState {
  status: "idle" | "acquiring" | "running" | "awaiting_approval" | "human_control" | "paused" | "completed" | "stopped" | "failed";
  controlSessionId: string;
  ownerSessionId: string;
  runId: string;
  tabId: string;
  webContentsId: number;
  leaseEpoch: number;
  actionText: string;
  pauseReason: string;
  elapsedMs: number;
  inputReleaseState?: 'ready' | 'pending' | 'failed';
}

export interface BackgroundBrowserHandoff {
  id: string;
  ownerSessionId: string;
  state: 'waiting' | 'opening' | 'human' | 'returning' | 'ready';
  reason: string;
  filePending?: boolean;
  selectingFile?: boolean;
}

export interface McpServerConfig {
  configUnavailable?: boolean;
  transport?: "stdio" | "http";
  url?: string;
  bearerTokenEnvVar?: string;
  headers?: Record<string, string>;
  envHeaders?: Record<string, string>;
  env?: Record<string, string>;
  envPassthrough?: string[];
  cwd?: string;
  bundle?: { manifest: Record<string, any>; directory: string; userConfig: Record<string, any> };

  id: string;
  name: string;
  command: string;
  args: string[];
  enabled: boolean;
}

// 已保存的模型配置档案:切换服务商/模型时一键带入,密钥在 main 进程加密落盘
export interface ModelProfile {
  id: string;
  name: string;
  endpoint: string;
  model: string;
  apiKey: string;
  // 思考强度（见 electron/model-reasoning.ts；空串 = 当前模型的默认配置）
  reasoningEffort?: string;
  transcriptionEndpoint?: string;
  transcriptionModel?: string;
}

// IM 消息渠道配置(见 electron/channels/):QQ 官方机器人 / 微信 ClawBot
// 微信登录凭据不进设置(主进程单独加密落盘),渲染端只持有开关
// modelProfileId 为空 = 渠道任务跟随桌面端当前模型;否则固定使用某个模型档案
// approvalMode:auto(自动执行,少打扰;越界路径由审核助手把关)/ reviewer(替我审批)/ interactive(严格逐次确认)
export interface ChannelsConfig {
  runtime?: "dyworker" | "dsh";
  qq: { enabled: boolean; appId: string; appSecret: string };
  wechat: { enabled: boolean };
  feishu: { enabled: boolean; appId: string; appSecret: string };
  modelProfileId: string;
  approvalMode?: "auto" | "reviewer" | "interactive";
}

export type ChannelConnectionStatus = "disabled" | "connecting" | "awaiting-scan" | "online" | "error";

export interface ChannelStatus {
  status: ChannelConnectionStatus;
  detail: string;
  qrUrl?: string;
}

export type ChannelsStatusMap = Record<"qq" | "wechat" | "feishu", ChannelStatus>;

export type UserIdentity = "general" | "government";

export type AppUpdateState = "idle" | "checking" | "available" | "downloading" | "downloaded" | "not-available" | "error" | "unavailable";

export interface AppUpdateStatus {
  state: AppUpdateState;
  currentVersion: string;
  version?: string;
  releaseName?: string;
  releaseDate?: string;
  releaseNotes?: string;
  updateUrl?: string;
  percent?: number;
  bytesPerSecond?: number;
  transferred?: number;
  total?: number;
  error?: string;
}

// 内置本地审核模型（Qwen3-0.6B）下载状态
export interface ReviewerLocalStatus {
  configured: boolean;
  downloaded: boolean;
  sizeBytes: number;
  expectedBytes: number;
  filePath?: string;
}

// 本地语音转写（可选模型 + llama-server）状态
export interface VoiceLocalFileStatus {
  fileName: string;
  role: string;
  downloaded: boolean;
  sizeBytes: number;
  expectedBytes: number;
  filePath: string;
}

// 候选本地转写模型概要（设置界面下拉列表用）
export interface VoiceLocalModelSummary {
  id: string;
  label: string;
  note: string;
  downloaded: boolean;
  sizeBytes: number;
  expectedBytes: number;
}

export interface VoiceLocalStatus {
  engine: "cloud" | "local";
  model: {
    id: string;
    label: string;
    configured: boolean;
    files: VoiceLocalFileStatus[];
    downloaded: boolean;
    sizeBytes: number;
    expectedBytes: number;
  };
  // 全部候选模型的概要（model 为当前保存的模型）
  models: VoiceLocalModelSummary[];
  runtime: { available: boolean; path: string; source: string };
}

// 本地语音合成（Qwen3-TTS + llama-tts）状态；运行时与语音转写共用同一份 llama.cpp 包
export interface TtsLocalStatus {
  engine: "cloud" | "local";
  model: {
    id: string;
    label: string;
    configured: boolean;
    files: VoiceLocalFileStatus[];
    downloaded: boolean;
    sizeBytes: number;
    expectedBytes: number;
  };
  // 全部候选模型的概要（model 为当前保存的模型）
  models: VoiceLocalModelSummary[];
  runtime: { available: boolean; path: string; binDir: string };
}

// 本地决策模型（Intern-Decision）状态；Python venv 运行时对应语音的 llama.cpp 包
export interface DecisionLocalStatus {
  service: "remote" | "local";
  model: {
    id: string;
    label: string;
    configured: boolean;
    files: VoiceLocalFileStatus[];
    downloaded: boolean;
    sizeBytes: number;
    expectedBytes: number;
  };
  // 全部候选模型的概要（model 为当前保存的模型）
  models: VoiceLocalModelSummary[];
  runtime: { available: boolean; venvDir: string; venvPython: string };
}

export interface ProviderSettings {
  locale?: string;
  identity: UserIdentity | null;
  endpoint: string;
  model: string;
  // 思考强度（见 electron/model-reasoning.ts；空串 = 当前模型的默认配置）
  reasoningEffort: string;
  // 按接入地址和模型保存的手动能力覆盖；空档位列表表示不支持调整。
  reasoningOverrides?: ReasoningOverride[];
  // 按接入地址和模型保存的图片识别方式覆盖（native / service）
  visionOverrides?: VisionOverride[];
  // 按接入地址和模型保存的上下文窗口上限覆盖
  contextLimitOverrides?: ContextLimitOverride[];
  // 子代理（dispatch_agent）专用模型的档案 id；空串 = 跟随主模型
  subAgentProfileId: string;
  apiKey: string;
  visionEndpoint: string;
  visionModel: string;
  visionApiKey: string;
  profiles: ModelProfile[];
  transcriptionEndpoint: string;
  transcriptionModel: string;
  // 语音转写引擎：cloud 走 OpenAI 兼容 /audio/transcriptions，local 走内置 Qwen3-ASR + llama-server
  transcriptionEngine: "cloud" | "local";
  // 本地转写模型 ID（transcriptionEngine 为 local 时生效）
  asrModel: string;
  // 本地语音模型保存目录；留空存到应用数据目录 models/asr
  asrModelDir: string;
  // 自定义 llama-server 可执行文件路径；留空使用内置下载的引擎
  llamaServerPath: string;
  // 语音合成（渠道语音出站，OpenAI 兼容 /audio/speech；ttsApiKey 为空时回退主模型 apiKey）
  ttsEndpoint: string;
  ttsModel: string;
  // 语音合成引擎：cloud 走 OpenAI 兼容 /audio/speech，local 走内置 Qwen3-TTS + llama-tts
  ttsEngine: "cloud" | "local";
  // 本地合成模型（ttsEngine 为 local 时生效，与主进程 TTS_MODELS 对应）
  ttsLocalModel: string;
  // 本地语音合成模型保存目录；留空存到应用数据目录 models/tts
  ttsModelDir: string;
  // 本地合成参考音色音频路径（克隆音色）；留空用模型默认音色
  ttsVoicePath: string;
  ttsApiKey: string;
  // 审核助手独立模型（reviewer 模式自动审批判断用）；留空跟随主模型，可指向本地小模型端点
  reviewerEndpoint: string;
  reviewerModel: string;
  reviewerApiKey: string;
  // 审核助手模型来源：main 跟随主模型 / local 内置本地小模型 / custom 自定义端点 / decision 决策模型
  reviewerBackend: "main" | "local" | "custom" | "decision";
  reviewerProbability?: boolean;
  // 内置本地审核模型的保存目录；留空存到应用数据目录 models/reviewer
  reviewerModelDir: string;
  // 决策模型（Intern-Decision）服务地址：审批分档与工具组预路由共用；remote 模式生效
  decisionEndpoint: string;
  // 决策模型服务方式：remote 用户自起服务/远程端点，local 内置托管（Python venv + 本地权重）
  decisionService: "remote" | "local";
  // 本地托管决策模型（decisionService 为 local 时生效，与主进程 DECISION_MODELS 对应）
  decisionLocalModel: string;
  // 本地决策模型保存目录；留空存到应用数据目录 models/decision
  decisionModelDir: string;
  // 决策模型审批阈值：p(allow) 或 p(deny) 达到才自动放行/拒绝，否则转人工（0.5–0.99）
  reviewerDecisionThreshold: number;
  // 工具组预路由阈值：p(yes) 达到才预激活工具组（0.3–0.99）
  toolsetRouteThreshold: number;
  searxngEndpoint: string;
  bochaApiKey: string;
  // DeepSeek 原生搜索密钥：非 DeepSeek 端点下 web_search 默认走 DeepSeek 服务端搜索时用
  // （DeepSeek 端点下直接复用会话 apiKey，无需配置此项）
  deepseekSearchApiKey: string;
  domesticSearchOnly: boolean;
  // 桌面端审批模式(composer 下拉选择):记住上次选择,下次启动继续生效
  approvalMode: ApprovalMode;
  // 防止休眠:off 关闭 / tasks 仅任务运行期间 / always 始终唤醒(只阻止系统挂起,屏幕照常锁屏)
  preventSleep: "off" | "tasks" | "always";
  // 应用更新来源:默认 GitHub 仓库,也可切换到其他 GitHub 仓库
  updateUrl: string;
  mcpServers: McpServerConfig[];
  channels: ChannelsConfig;
  skillLibraries: SkillLibraryConfig[];
  // 厂商原生工具总开关（如 Kimi 开放平台官方 Formula 工具），默认开启
  enableNativeTools: boolean;
  // 默认关闭的原生工具（如 Kimi memory/excel 这类向服务端持久化或上传文件内容的工具）
  nativeToolsDisabled: string[];
  // 是否启用厂商内置联网搜索（如 Kimi 内置 $web_search），默认关闭
  enableWebSearchBuiltin: boolean;
  // 使用统计与运营消息设置：统计默认关闭；统计上传与消息订阅分别开关
  telemetry: TelemetrySettings;
  // 局域网发现与分享开关、自定义昵称及跨网段直连目标
  lanShare?: {
    enabled: boolean;
    nickname: string;
    manualPeers?: string[];
  };
  // iOS 远程连接（服务中继 + IAM 登录 + E2EE）
  remoteRelay?: {
    enabled: boolean;
    relayUrl: string;
    hostName: string;
    iamIssuer?: string;
    iamClientId?: string;
  };
  // 用户自定义的插件外观与展示信息（图标、颜色、重命名、作者），键为插件 packageName 或 entryId
  pluginCustomizations?: Record<string, PluginCustomization>;
  // 是否在已连接的 Browser Use 会话中启用完整 Chrome DevTools Protocol (CDP) 访问权限，默认关闭
  fullCdpAccess: boolean;
  verifiedDesktopSteps: boolean;
  aiCursorOverlay?: boolean;
}

export interface IsolatedDesktopCursorState {
  x: number;
  y: number;
  toX?: number;
  toY?: number;
  action: "move" | "click" | "double_click" | "right_click" | "drag" | "scroll" | "type" | "hotkey";
  label?: string;
  timestamp: number;
  screenWidth?: number;
  screenHeight?: number;
}

export interface IsolatedDesktopSessionSnapshot {
  sessionKey: string;
  id: string;
  display: string;
  backend: string;
  lastCursor?: IsolatedDesktopCursorState;
  launchedApps: string[];
  updatedAt: number;
}

export interface IsolatedDesktopStatus {
  ok: boolean;
  available?: boolean;
  backend?: string;
  reason?: string;
  aiCursorOverlay?: boolean;
  sessions?: IsolatedDesktopSessionSnapshot[];
  error?: string;
}

export interface IsolatedDesktopFrame {
  ok: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  screenWidth?: number;
  screenHeight?: number;
  cursor?: IsolatedDesktopCursorState;
  backend?: string;
  display?: string;
  message?: string;
}

export type IsolatedDesktopHumanInput =
  | { type: "click"; x: number; y: number; button?: "left" | "right" | "middle"; count?: number }
  | { type: "move"; x: number; y: number }
  | { type: "scroll"; x: number; y: number; direction: "up" | "down" | "left" | "right"; amount?: number }
  | { type: "type"; text: string }
  | { type: "key"; key: string; modifiers?: string[] };

export interface IsolatedDesktopEventPayload {
  type: "created" | "app_launched" | "action" | "stopped";
  sessionKey: string;
  sessionId: string;
  runId: string;
  backend?: string;
  display?: string;
  command?: string;
  cursor?: IsolatedDesktopCursorState;
  autoOpen?: boolean;
  timestamp: number;
}

export interface PluginCustomization {
  icon?: string;
  iconColor?: string;
  displayName?: string;
  author?: string;
}

// ---- 使用统计与运营消息（方案《APP使用统计与消息推送实施方案-2026-09-24》）----
export interface TelemetrySettings {
  // 使用统计开关：默认关闭，开启后本地采集前台有效使用区间并批量上报
  statsEnabled: boolean;
  // 运营消息订阅开关：与统计互不影响，关闭统计仍可接收消息
  messagesEnabled: boolean;
  // 受控运营服务地址（HTTPS）；留空表示完全关闭；政府/内网版本配置内部部署地址
  serviceUrl: string;
  // 收到新消息时是否尝试系统通知（消息中心始终可查）
  notifyNewMessages: boolean;
  // 营销类消息是否弹系统通知（默认关闭，仅入中心）
  notifyMarketing: boolean;
  // 免打扰时段（本地时间 HH:mm-HH:mm，支持跨零点；空串关闭）
  quietHours: string;
  // 普通消息每日系统弹窗上限（0 = 不弹）
  dailyPopupLimit: number;
}

export interface TelemetryStatus {
  configured: boolean;
  serviceUrl: string;
  statsEnabled: boolean;
  messagesEnabled: boolean;
  registered: boolean;
  // safe-storage = 安全存储落盘 / session = 仅会话内（安全存储不可用）/ none
  credentialMode: "safe-storage" | "session" | "none";
  installationId: string;
  consentGeneration: number;
  queue: { pending: number; droppedOverflow: number; lastDroppedAt: string };
  lastSyncAt: string;
  lastError: string;
  nextRegistrationRetryAt?: string;
  clockOffsetMs: number | null;
  collecting: boolean;
}

// 运营消息（公告 announcement / 版本提醒 version / 维护通知 maintenance / 营销 marketing）
export interface SystemMessage {
  message_id: string;
  category: string;
  title: string;
  // 纯文本正文（服务端只允许纯文本或经清理的有限 Markdown）
  body: string;
  // 跳转仅允许 https 地址；空串表示无跳转
  link: string;
  published_at: string;
  expires_at: string;
  revoked: boolean;
  received_at: string;
  read_at: string;
  clicked_at: string;
  notified: boolean;
}

// ---- 外观自定义（独立存储于 userData/appearance.json，不随模型设置整包覆盖）----
export type AppearanceTheme = "system" | "light" | "dark";
export type AppearanceImageFit = "cover" | "contain" | "tile";
export type AppearanceGlassStrength = "subtle" | "standard" | "strong";

export interface AppearanceSettings {
  version: 1;
  theme: AppearanceTheme;
  dockIcon: "light" | "dark";
  accountAvatarColor: string;
  background: {
    // null = 使用该主题默认底色
    lightColor: string | null;
    darkColor: string | null;
    // 面板对应用背景的透明度 0..70（百分比），文字不随其变淡
    transparency: number;
    // 应用管理的资源 ID（appearance-assets 内文件名），非任意路径
    imageId: string | null;
    imageFit: AppearanceImageFit;
    // 图片遮罩 0..80（百分比）
    overlay: number;
  };
  glass: {
    enabled: boolean;
    strength: AppearanceGlassStrength;
    lightweight: boolean;
    // 透出桌面（macOS vibrancy / Windows 背景材质），平台不支持时自动降级
    systemBackdrop: boolean;
  };
  typography: {
    // system / sans-serif / serif / 本机字体家族名（主进程已校验）
    family: string;
    uiSize: 13 | 14 | 16 | 18;
    contentSize: number;
  };
}

// 平台能力：available 仅表示"可尝试"，不代表已生效
export interface AppearanceCapabilities {
  systemBackdrop: { available: boolean; kind: "vibrancy" | "background-material" | null; reason: string | null };
  glassDefault: "standard" | "lightweight";
  backdropFilter: boolean;
  platform: string;
}

// 本机实际效果状态（与用户选择分开，不持久化）
export interface AppearanceEffectiveState {
  applied: "vibrancy" | "background-material" | "none";
  reason?: string | null;
}

export interface AppearanceSnapshot {
  ok: boolean;
  settings: AppearanceSettings;
  revision: number;
  effective?: AppearanceEffectiveState;
  capabilities?: AppearanceCapabilities;
  error?: string;
  stale?: boolean;
}

export interface MemoryItem {
  id: string;
  category: string;
  content: string;
  kind: "preference" | "rule" | "taboo" | "fact" | "experience";
  scope: "global" | "workspace";
  workspacePath: string;
  relation: "extends" | "refines" | "supersedes";
  relatedMemoryId: string;
  createdAt: string;
  builtIn?: boolean;
}

export interface WikiMemoryRow {
  id: string;
  kind: string;
  category: string;
  content: string;
  // 命名记忆：用户可按名字引用的简短名字
  name?: string;
  // 会话记忆所属的任务会话 id（仅"会话记忆"页的行有值）
  sessionId?: string;
  // 内置模型认知（随应用发布）：只能编辑，不能删除
  builtIn?: boolean;
}

export interface WikiMemoryPage {
  relPath: string;
  title: string;
  scope: "global" | "workspace";
  workspacePath: string;
  rows: WikiMemoryRow[];
  content: string;
  updated: string;
}

export interface SkillRecord {
  id: string;
  name: string;
  description: string;
  instructions: string;
  enabled: boolean;
  builtIn?: boolean;
  pluginId?: string;
  pluginEntry?: boolean;
  availabilityReason?: string;
  source?: "builtin" | "saved" | "global" | "workspace";
  sourceLabel?: string;
  path?: string;
  readOnly?: boolean;
  createdAt: string;
}

export interface CuratedPluginRecord {
  id: string;
  name: string;
  originalName: string;
  summary: string;
  version: string;
  license: string;
  author: string;
  directory: string;
  homepage: string;
  local: boolean;
  enabled: boolean;
  scope: string;
  connections: string[];
  skills: Pick<SkillRecord, 'id' | 'name' | 'description' | 'path' | 'enabled'>[];
}

export interface SkillLibraryConfig {
  id: string;
  name: string;
  description: string;
  websiteUrl: string;
  searchUrl: string;
  enabled: boolean;
}

export interface SkillLibrarySearchResult {
  libraryId: string;
  libraryName: string;
  slug: string;
  name: string;
  description: string;
  version: string;
}

export interface ScheduleEventConfig {
  watchPath?: string;
  extensions?: string;
  url?: string;
  keyword?: string;
  debounceSeconds?: number;
  sessionMode?: "new" | "reuse";
  reusableSessionId?: string;
}

export interface ScheduleRecord {
  runtime?: "dyworker" | "dsh";
  id: string;
  name: string;
  prompt: string;
  workspacePath: string;
  triggerType?: "time" | "folder" | "url";
  eventConfig?: ScheduleEventConfig;
  recurrence: "minutes_5" | "minutes_15" | "once" | "hourly" | "daily" | "weekly";
  nextRun: string;
  lastRun: string;
  lastCheckAt?: string;
  lastFilterNote?: string;
  enabled: boolean;
  allowWorkspaceWrites: boolean;
  lastStatus: "" | "running" | "success" | "failed" | "sleeping" | "cancelled";
  lastSummary: string;
  createdAt: string;
  updatedAt: string;
  // 运行历史：每次执行追加一条（时间/结果/关联会话 id），保留最近 10 条
  history?: Array<{ at: string; status: string; summary: string; sessionId: string }>;
}

/** 待唤醒（主动挂起）记录：主进程 wakes.json 里 status=pending 的条目 */
export interface PendingWakeRecord {
  sessionId: string;
  wakeAt: string;
  reason: string;
}

/**
 * 计划任务开始运行的实时通知：主进程在起跑 agent 之前下发。
 * 渲染端先用它建出会话（用户消息 + 流式占位气泡），后续 agent:event（scheduleRun 打标）
 * 边跑边填充，结束时再由 sessions:prepend 下发权威转录原位归并。
 */
export interface ScheduleRunStarted {
  runtime?: "dyworker" | "dsh";
  sessionId: string;
  runId: string;
  scheduleId: string;
  title: string;
  workspacePath: string;
  prompt: string;
  startedAt: string;
  /** 用户点了「立即执行」（区别于到点自动运行）：界面可以把这次运行的会话直接推到眼前 */
  manual?: boolean;
  /** 事件监控复用已有会话 */
  reuseSession?: boolean;
}

export interface DyworkerBridge {
  createTerminal(payload: { workspacePath?: string; cols: number; rows: number }): Promise<{ ok: boolean; id?: string; cwd?: string; pid?: number; error?: string }>;
  readTerminal(payload: { id: string }): Promise<{ ok: boolean; chunks?: { seq: number; data: string }[]; seq?: number; exited?: boolean; exitCode?: number; error?: string }>;
  writeTerminal(payload: { id: string; data: string }): Promise<{ ok: boolean; error?: string }>;
  resizeTerminal(payload: { id: string; cols: number; rows: number }): Promise<{ ok: boolean; error?: string }>;
  closeTerminal(payload: { id: string }): Promise<{ ok: boolean; error?: string }>;
  onTerminalEvent(callback: (event: { id: string; seq?: number; data?: string; exited?: boolean; exitCode?: number }) => void): () => void;
  /** 同步平台标识（preload 直接读 process.platform）：首帧渲染即用，不经过 IPC */
  readonly platform: string;
  /** 是否 Mac App Store 商店分发版（用于屏蔽外链更新入口等商店合规控制） */
  readonly mas?: boolean;
  getInitialState(): Promise<{
    sessions: SessionRecord[];
    // 渲染端上次选中的会话 id（可能已不存在，调用方需校验后回退）
    activeSessionId?: string;
    workspacePath: string;
    settings: ProviderSettings;
    pinnedWorkspacePaths: string[];
    platform: string;
    windowShadow: boolean;
    windowMaximized: boolean;
  }>;
  saveSessions(payload: SessionRecord[] | SessionSavePayload): Promise<{ ok: boolean; error?: string }>;
  savePinnedWorkspaces(paths: string[]): Promise<{ ok: boolean; error?: string }>;
  /**
   * 导出任务/项目为迁移包（.dyworker）：kind=session 导出一个任务，
   * kind=project 导出该工作目录下的全部任务与项目置顶状态。
   * 附件按预算内联，超预算的只记名单（skippedAttachments）。
   */
  exportSessionPackage(payload: {
    kind: "session" | "project";
    sessionId?: string;
    workspacePath?: string;
    includeAttachments?: boolean;
  }): Promise<{
    ok: boolean;
    canceled?: boolean;
    path?: string;
    title?: string;
    sessions?: number;
    attachments?: number;
    skippedAttachments?: Array<{ name: string; reason: string }>;
    error?: string;
  }>;
  /**
   * 从迁移包导入任务/项目：原目录在本机不存在时主进程会逐个询问落点。
   * 返回的 sessions 已落盘，渲染端合并进会话列表即可（顺序为导入先后）。
   */
  importSessionPackage(): Promise<{
    ok: boolean;
    canceled?: boolean;
    kind?: "session" | "project";
    sessions?: SessionRecord[];
    added?: number;
    renamed?: number;
    attachments?: number;
    skippedAttachments?: string[];
    missingWorkspaces?: string[];
    pinnedWorkspace?: string;
    project?: { path: string; title: string; pinned?: boolean } | null;
    source?: string;
    error?: string;
  }>;
  getLanShareState?(): Promise<LanShareState>;
  updateLanShareConfig?(payload: { enabled?: boolean; nickname?: string }): Promise<LanShareState>;
  refreshLanSharePeers?(): Promise<{ ok: boolean; peers: LanPeerRecord[]; self?: LanIdentity }>;
  addLanSharePeer?(payload: { address: string }): Promise<{ ok: boolean; peer?: LanPeerRecord; peers?: LanPeerRecord[]; manualPeers?: string[]; self?: LanIdentity; error?: string }>;
  removeLanSharePeer?(payload: { address: string }): Promise<{ ok: boolean; peers?: LanPeerRecord[]; manualPeers?: string[]; error?: string }>;
  sendLanShare?(payload: {
    peerId: string;
    kind: LanShareKind;
    sessionId?: string;
    workspacePath?: string;
    pluginTarget?: string;
    includeData?: boolean;
    includeConfig?: boolean;
    skillId?: string;
    skillScope?: "single" | "all";
    memoryScope?: "single" | "page" | "all";
    memoryId?: string;
    memoryPageRelPath?: string;
  }): Promise<{ ok: boolean; transferId?: string; transfer?: LanOutgoingTransfer; error?: string }>;
  cancelLanShare?(payload: { transferId: string }): Promise<{ ok: boolean; error?: string }>;
  respondLanShareIncoming?(payload: {
    transferId: string;
    accepted: boolean;
    importData?: boolean;
    overwriteData?: boolean;
    overwriteExisting?: boolean;
    importConfig?: boolean;
  }): Promise<{ ok: boolean; accepted?: boolean; kind?: LanShareKind; importResult?: any; error?: string }>;
  onLanSharePeersUpdated?(callback: (peers: LanPeerRecord[]) => void): () => void;
  onLanShareIncoming?(callback: (offer: LanIncomingOffer) => void): () => void;
  onLanShareIncomingCancelled?(callback: (payload: { transferId: string }) => void): () => void;
  onLanShareTransferUpdate?(callback: (transfer: LanOutgoingTransfer) => void): () => void;
  onLanShareImported?(callback: (payload: { kind: LanShareKind; offer: LanIncomingOffer; result: any }) => void): () => void;
  chooseWorkspace(): Promise<{ canceled: boolean; path?: string; entries?: WorkspaceEntry[] }>;
  chooseAttachments(sessionId?: string): Promise<{ canceled: boolean; attachments: Attachment[] }>;
  serializeCommandAttachments(payload: { sessionId: string; grantIds: string[] }): Promise<{ ok: boolean; attachments?: import('./pluginRuntime/inputTriggers').SubmitAttachment[]; error?: string }>;
  browserFileUpload(payload: { action: string; sessionId: string; uploadId?: string; data?: string; name?: string }): Promise<{ ok: boolean; value?: unknown; error?: string }>;
  saveClipboardImage(payload: { data: number[]; mimeType: string; sessionId?: string }): Promise<{ ok: boolean; attachment?: Attachment; error?: string }>;
  readClipboardText(): Promise<string>;
  writeClipboardText(text: string): Promise<{ ok: boolean }>;
  writeClipboardImage(payload: { dataUrl?: string; path?: string }): Promise<{ ok: boolean; error?: string }>;
  readLocalImage(path: string): Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  refreshWorkspace(path: string): Promise<WorkspaceEntry[]>;
  getWorkspaceContext(path: string): Promise<WorkspaceContext>;
  gitBranches(workspacePath: string): Promise<GitBranchesInfo>;
  gitDiffStats(workspacePath: string): Promise<GitDiffStats>;
  gitCheckout(workspacePath: string, branch: string): Promise<{ ok: boolean; error?: string }>;
  gitCreateBranch(workspacePath: string, branch: string): Promise<{ ok: boolean; error?: string }>;
  gitCommit(payload: { workspacePath: string; message: string; includeUnstaged: boolean }): Promise<{ ok: boolean; message?: string; error?: string }>;
  gitSuggestCommitMessage(workspacePath: string): Promise<{ ok: boolean; message?: string; error?: string }>;
  gitPush(workspacePath: string): Promise<{ ok: boolean; error?: string }>;
  gitReviewOverview(payload: { workspacePath: string; base?: string }): Promise<GitReviewOverview>;
  gitFileDiff(payload: { workspacePath: string; base?: string; path: string; untracked?: boolean }): Promise<{ ok: boolean; diff?: string; binary?: boolean; truncated?: boolean; error?: string }>;
  listImportableBrowsers(): Promise<BrowserImportSource[]>;
  importBrowserData(payload: { id: string; userDataDir: string; profileId: string; kinds: BrowserImportKinds }): Promise<BrowserImportResult>;
  listImportedHistory(): Promise<ImportedHistoryEntry[]>;
  getImportedLocalStorage(origin: string): Promise<Record<string, string> | null>;
  markImportedLocalStorageDone(origin: string): Promise<{ ok: boolean }>;
  readWorkspaceMarkdown(workspacePath: string, filePath: string): Promise<{ ok: boolean; content?: string; error?: string }>;
  readFilePreview(workspacePath: string, filePath: string): Promise<FilePreviewResult>;
  fileBrowserPaths(workspacePath: string, filePath: string): Promise<{ ok: boolean; absolute?: string; projectRelative?: string; repositoryRelative?: string; error?: string }>;
  openFileTerminal(workspacePath: string, filePath: string): Promise<{ ok: boolean; error?: string }>;
  saveFileAs(workspacePath: string, filePath: string, content?: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>;
  fileAppIcon(workspacePath: string, filePath: string): Promise<{ ok: boolean; data?: string; error?: string }>;
  choosePreviewFile(): Promise<{ canceled: boolean; path?: string; workspacePath?: string }>;
  onFilePanelRequest(callback: (request: { path: string; workspacePath: string; ownerSessionId: string }) => void): () => void;
  readWorkspaceFile(workspacePath: string, filePath: string): Promise<{ ok: boolean; content?: string; binary?: boolean; error?: string }>;
  writeWorkspaceFile(workspacePath: string, filePath: string, content: string): Promise<{ ok: boolean; path?: string; bytes?: number; error?: string }>;
  gitStage(workspacePath: string, paths: string[]): Promise<{ ok: boolean; error?: string }>;
  gitDiscard(workspacePath: string, paths: string[]): Promise<{ ok: boolean; error?: string }>;
  listTraces(sessionId: string): Promise<{ ok: boolean; count: number; size: number; updatedAt: string }>;
  readTraces(payload: { sessionId: string; offset?: number; limit?: number }): Promise<{ ok: boolean; records: TraceEvent[]; total: number; offset: number; nextOffset?: number }>;
  openPath(path: string): Promise<{ ok: boolean; error?: string }>;
  revealInFolder(path: string): Promise<{ ok: boolean; error?: string }>;
  openBrowser(payload: { url: string; workspacePath?: string }): Promise<{ ok: boolean; result?: string; error?: string; url?: string }>;
  /** 上报当前显示的内置浏览器 webview 及其所属激活会话，agent 的 browser__* 工具只作用于可见页面 */
  setActiveBrowserContents?(webContentsId: number, ownerSessionId?: string): void;
  /** 上报面板里的浏览器标签页清单，agent 的 browser__tabs 工具据此列出、切换、关闭标签页 */
  reportBrowserTabs?(payload: {
    ownerSessionId?: string;
    tabs: Array<{ id: string; title: string; url: string; active: boolean; webContentsId: number }>;
  }): void;
  /** 在系统默认浏览器打开 http/https 网址 */
  openBrowserExternal?(url: string): Promise<{ ok: boolean; error?: string }>;
  /** 内置浏览器设备模拟（手机/平板视图），宽高为 0 时关闭 */
  emulateDevice?(webContentsId: number, width: number, height: number): Promise<{ ok: boolean; error?: string }>;
  /** 保存登录密码（safeStorage 加密落盘） */
  savePassword?(origin: string, username: string, password: string): Promise<{ ok: boolean; error?: string }>;
  /** 列出已保存的密码（不含明文）；origin 为空时返回全部 */
  listPasswords?(origin: string): Promise<{ ok: boolean; passwords?: Array<{ origin: string; username: string; source: string; importedAt: string }>; error?: string }>;
  /** 按条解密密码（填充用） */
  revealPassword?(origin: string, username: string): Promise<{ ok: boolean; password?: string; error?: string }>;
  /** 删除一条已保存的密码 */
  deletePassword?(origin: string, username: string): Promise<{ ok: boolean; error?: string }>;
  /** 清除内置浏览器的浏览数据 */
  clearBrowserData?(kinds: { cookies: boolean; cache: boolean; siteData: boolean }): Promise<{ ok: boolean; error?: string }>;
  /** 内置浏览器下载进度广播 */
  onBrowserDownloadProgress?(callback: (record: { id: string; filename: string; path: string; received: number; total: number; state: "progressing" | "interrupted" | "completed" | "cancelled"; startedAt: number }) => void): () => void;
  /** 助手发来的浏览器面板指令：open 打开网页（默认新标签页）、activate/close-tab 操作指定标签页、close 收起面板 */
  onBrowserPanelRequest(callback: (request: { action: "open" | "close" | "activate" | "close-tab"; url?: string; tabId?: string; ownerSessionId?: string; token?: string }) => void): () => void;
  validateBrowserSwitch(request: { token: string; ownerSessionId: string; tabId: string }): Promise<boolean>;
  /** 浏览器 Computer Use：用户主动接管控制权 */
  takeoverBrowserControl?(): Promise<{ ok: boolean; status?: string; result?: string }>;
  /** 浏览器 Computer Use：用户交还控制权让助手继续 */
  resumeBrowserControl?(payload?: { ownerSessionId?: string; runId?: string }): Promise<{ ok: boolean; status?: string; result?: string }>;
  /** 浏览器 Computer Use：停止当前操作 */
  stopBrowserControl?(): Promise<{ ok: boolean; status?: string; result?: string }>;
  /** 浏览器 Computer Use：获取当前控制状态 */
  getBrowserControlStatus?(): Promise<BrowserControlState>;
  listBackgroundBrowserHandoffs?(): Promise<BackgroundBrowserHandoff[]>;
  showBackgroundBrowserHandoff?(id: string): Promise<{ ok: boolean; result?: string }>;
  readyBackgroundBrowserHandoff?(id: string): Promise<{ ok: boolean; result?: string; ownerSessionId?: string; runId?: string }>;
  chooseBackgroundBrowserFile?(id: string): Promise<{ ok: boolean; result?: string }>;
  discardBackgroundBrowserHandoff?(id: string): Promise<{ ok: boolean; result?: string }>;
  onBackgroundBrowserHandoffs?(callback: (entries: BackgroundBrowserHandoff[]) => void): () => void;
  /** 浏览器 Computer Use：监听控制状态广播 */
  onBrowserControlState?(callback: (state: BrowserControlState) => void): () => void;
  /** 浏览器 Computer Use：监听控制恢复广播（用于自动触发续跑任务） */
  onBrowserControlResumed?(callback: (payload: { ownerSessionId?: string; runId?: string; tabId?: string }) => void): () => void;
  /** 不传权限名时仅读取状态，指定权限后打开对应的 macOS 设置。 */
  macComputerUsePermissions?(request?: "accessibility" | "screenRecording", locale?: string): Promise<{
    application: string;
    accessibility: boolean;
    screenRecording: boolean;
  }>;
  /** 隔离桌面（跨平台虚拟显示/沙盒/容器）：查询后端可用性与运行会话 */
  getIsolatedDesktopStatus?(): Promise<IsolatedDesktopStatus>;
  /** 隔离桌面：抓取最新实时画面与 AI 光标位置 */
  captureIsolatedDesktopFrame?(payload?: { sessionKey?: string; maxDimension?: number }): Promise<IsolatedDesktopFrame>;
  /** 隔离桌面：人工接管鼠标或键盘输入透传 */
  sendIsolatedDesktopInput?(payload: { sessionKey?: string; input: IsolatedDesktopHumanInput }): Promise<{ ok: boolean; message?: string }>;
  /** 隔离桌面：停止并回收指定隔离会话 */
  stopIsolatedDesktopSession?(payload: { sessionKey: string }): Promise<{ ok: boolean; error?: string }>;
  /** 切换是否显示 AI 操作鼠标指示 */
  setAiCursorOverlay?(payload: { enabled: boolean }): Promise<{ ok: boolean; aiCursorOverlay?: boolean; error?: string }>;
  /** 隔离桌面状态及 AI 操作实时事件订阅 */
  onIsolatedDesktopState?(callback: (event: IsolatedDesktopEventPayload) => void): () => void;
  mcpStats(): Promise<Array<{ id: string; enabled: boolean; count?: number; tokens?: number }>>;
  importMcpBundle(): Promise<{ canceled?: boolean; ok?: boolean; error?: string; server?: McpServerConfig }>;
  saveSettings(settings: ProviderSettings): Promise<{ ok: boolean; error?: string; updateUrl?: string }>;
  // 通用插件实时事件订阅：主进程插件通过 ctx.connection.emit(topic, payload) 推送
  onPluginEvent?(callback: (event: { topic: string; payload?: unknown }) => void): () => void;
  // ---- 外观自定义（独立于模型设置存储；浏览器预览环境无此桥接，调用方需按 undefined 降级） ----
  getAppearance?(): Promise<AppearanceSnapshot>;
  saveAppearance?(payload: { settings: AppearanceSettings; revision: number }): Promise<AppearanceSnapshot>;
  getAppearanceCapabilities?(): Promise<AppearanceCapabilities>;
  /** 打开系统文件选择器导入背景图，返回暂存资源 ID；保存外观后才成为正式引用 */
  importAppearanceImage?(): Promise<{ ok: boolean; canceled?: boolean; imageId?: string; width?: number; height?: number; error?: string }>;
  /** 按资源 ID 读取已校验图片字节，渲染端创建 Blob URL 显示 */
  readAppearanceImage?(imageId: string): Promise<{ ok: boolean; bytes?: Uint8Array; mime?: string; error?: string }>;
  /** 仅窗口底色/系统材质类预览；纯页面样式预览留在渲染端 */
  previewAppearance?(settings: AppearanceSettings): Promise<{ ok: boolean; effective?: AppearanceEffectiveState }>;
  /** 取消原生预览，恢复到最后保存状态；discardStaged 回收草稿引用但未保存的暂存图片 */
  cancelAppearancePreview?(payload?: { discardStaged?: string[] }): Promise<{ ok: boolean; effective?: AppearanceEffectiveState }>;
  resetAppearance?(): Promise<AppearanceSnapshot>;
  /** 应用菜单"恢复默认外观"应急入口触发时广播 */
  onPanelShortcut?(callback: (action: import('../electron/panel-shortcuts').PanelShortcut) => void): () => void;
  onAppearanceReset?(callback: (snapshot: AppearanceSnapshot) => void): () => void;
  probeCredentials(payload: { endpoint: string; model: string; apiKey: string }): Promise<{ ok: boolean; status?: number; latencyMs?: number; message?: string; error?: string }>;
  /** 拉取同一服务地址 + 密钥下的可用模型列表（GET /models），用于模型名称下拉切换 */
  listModels(payload: { endpoint: string; apiKey: string }): Promise<{ ok: boolean; count?: number; models?: Array<{ id: string; contextLimit?: number }>; error?: string }>;
  getReviewerLocalStatus(): Promise<ReviewerLocalStatus>;
  downloadReviewerLocalModel(): Promise<{ ok: boolean; skipped?: boolean; error?: string; status?: ReviewerLocalStatus }>;
  chooseReviewerLocalDir(): Promise<{ canceled: boolean; path?: string }>;
  onReviewerLocalDownloadProgress(callback: (progress: { received: number; total: number; percent: number }) => void): () => void;
  getVoiceLocalStatus(): Promise<VoiceLocalStatus>;
  downloadVoiceLocalModel(payload?: { modelId?: string }): Promise<{ ok: boolean; error?: string; status?: VoiceLocalStatus }>;
  chooseVoiceLocalDir(): Promise<{ canceled: boolean; path?: string }>;
  onVoiceLocalDownloadProgress(callback: (progress: { phase: string; received: number; total: number; percent: number; modelId?: string }) => void): () => void;
  getTtsLocalStatus(): Promise<TtsLocalStatus>;
  downloadTtsLocalModel(payload?: { modelId?: string }): Promise<{ ok: boolean; error?: string; status?: TtsLocalStatus }>;
  chooseTtsLocalDir(): Promise<{ canceled: boolean; path?: string }>;
  chooseTtsVoice(): Promise<{ canceled: boolean; path?: string }>;
  getDecisionLocalStatus(): Promise<DecisionLocalStatus>;
  downloadDecisionLocalModel(payload?: { modelId?: string }): Promise<{ ok: boolean; error?: string; status?: DecisionLocalStatus }>;
  chooseDecisionLocalDir(): Promise<{ canceled: boolean; path?: string }>;
  onDecisionLocalDownloadProgress(callback: (progress: { phase: string; received: number; total: number; percent: number; modelId?: string }) => void): () => void;
  // 参考音色转码：读原始字节给渲染层 Web Audio 解码，再把转换出的 wav 写回主进程
  readTtsVoiceFile(payload: { path: string }): Promise<{ ok: boolean; error?: string; bytes?: Uint8Array }>;
  writeTtsVoiceFile(payload: { bytes: Uint8Array }): Promise<{ ok: boolean; error?: string; path?: string }>;
  // 会话内朗读：合成文本并返回 wav（渲染层用 Blob 播放）
  speakText(payload: { text: string }): Promise<{ ok: boolean; error?: string; wav?: Uint8Array }>;
  onTtsLocalDownloadProgress(callback: (progress: { phase: string; received: number; total: number; percent: number; modelId?: string }) => void): () => void;
  getAppUpdateStatus(): Promise<AppUpdateStatus>;
  checkForAppUpdate(): Promise<{ ok: boolean; state: AppUpdateState; version?: string; error?: string }>;
  downloadAppUpdate(): Promise<{ ok: boolean; state: AppUpdateState | "installing"; error?: string }>;
  installAppUpdate(): Promise<{ ok: boolean; state: AppUpdateState | "installing"; error?: string }>;
  onAppUpdateStatus(callback: (status: AppUpdateStatus) => void): () => void;
  completeChat(payload: {
    settings: ProviderSettings;
    messages: ChatMessage[];
    // 侧边聊天传入当前主会话：主进程据此开放 search/read_current_session 只读检索工具
    session?: SessionRecord;
  }): Promise<{ content: string; demo?: boolean }>;
  sendTask(payload: {
    settings: ProviderSettings;
    runtime?: 'dyworker' | 'dsh';
    demoMode?: boolean;
    workspacePath: string;
    contextLimit?: number;
    goal?: string;
    goalId?: string;
    workingContext?: string;
    messages: ChatMessage[];
    loop?: { enabled: boolean; maximum: number };
    approvalMode?: ApprovalMode;
    creationMode?: boolean;
    sessionId?: string;
    runId?: string;
  }): Promise<{ ok: boolean; result?: AgentResult; queued?: boolean; runId?: string; error?: string }>;
  removeQueuedTask(payload: { sessionId: string; runId: string }): Promise<{ ok: boolean; removed?: boolean }>;
  continueChildTask(payload: {sessionId:string;runId:string;prompt:any}): Promise<{ok:boolean;value?:{messageId:string};runId?:string;error?:{message:string}}>;
  runQueuedTaskNow(payload: { sessionId: string; runId: string }): Promise<{ ok: boolean; error?: string }>;
  resolveApproval(sessionId: string, actionId: string, approved: boolean): Promise<{ ok: boolean }>;
  cancelTask(sessionId: string, runId: string): Promise<{ ok: boolean }>;
  onAgentEvent(callback: (event: SessionAgentEvent) => void): () => void;
  listMemories(): Promise<WikiMemoryPage[]>;
  listUsageStats(): Promise<UsageRecord[]>;
  clearUsageStats(): Promise<{ ok: boolean }>;
  listHooks(): Promise<{ builtin: HookRule[]; user: HookRule[]; userPath: string }>;
  openUserHooks(): Promise<string>;
  listRules(): Promise<StandingRule[]>;
  addRule(rule: StandingRuleSuggestion): Promise<{ ok: boolean; error?: string; duplicated?: boolean }>;
  deleteRule(id: string): Promise<{ ok: boolean }>;
  openAuditLog(): Promise<string>;
  listInbox(): Promise<InboxItem[]>;
  resolveInbox(payload: { id: string; approved?: boolean; answer?: string }): Promise<{ ok: boolean; error?: string }>;
  dismissInbox(id: string): Promise<{ ok: boolean; error?: string }>;
  // ---- 使用统计与运营消息（不暴露设备凭据；凭据只在主进程保存）----
  /** 渲染端人工活动信号（点击/按键/滚动节流后 fire-and-forget），只记录发生时间 */
  reportUserActivity(): void;
  getTelemetryStatus(): Promise<TelemetryStatus>;
  /** 删除此安装已上传数据：撤销凭据并触发服务端删除流程 */
  deleteTelemetryData(): Promise<{ ok: boolean; deleted?: boolean; error?: string }>;
  listSystemMessages(): Promise<SystemMessage[]>;
  markSystemMessageRead(messageId: string): Promise<{ ok: boolean }>;
  markSystemMessageClicked(messageId: string): Promise<{ ok: boolean }>;
  onSystemMessagesChanged(callback: () => void): () => void;
  onSystemMessagesFocus(callback: (payload: { messageId: string }) => void): () => void;
  resolveQuestion(sessionId: string, requestId: string, answer: string): Promise<{ ok: boolean }>;
  onInboxChanged(callback: () => void): () => void;
  onInboxFocusItem?(callback: (item: InboxItem) => void): () => void;
  onWakeStatus?(callback: (payload: { sessionId: string; status: "running" | "idle"; runId?: string; wakeAt?: string; reason?: string; manual?: boolean }) => void): () => void;
  deleteMemory(id: string): Promise<{ ok: boolean; removed?: boolean }>;
  exportKnowledge(payload: { kind: "memories" | "knowledge" | "graph" | "image"; image?: string }): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>;
  knowledgeLocalFolders(payload: { action: "list" | "connect" | "refresh" | "disconnect"; id?: string; category?: string }): Promise<{
    ok: boolean; canceled?: boolean; error?: string;
    progress?: { processed: number; file?: string };
    folders?: { id: string; path: string; category: string }[];
    report?: { updated: number; unchanged: number; removed: number; skipped: number; failed: number;
      issues: { path: string; reason: string }[] };
  }>;
  updateMemory(payload: { id: string; content: string; category?: string; name?: string; kind?: string }): Promise<{ ok: boolean; error?: string }>;
  lintMemories(): Promise<{ ok: boolean; applied?: number; error?: string; message?: string }>;
  listSkills(workspacePath?: string): Promise<SkillRecord[]>;
  listCuratedPlugins(workspacePath?: string): Promise<CuratedPluginRecord[]>;
  setCuratedPluginEnabled(id: string, enabled: boolean): Promise<{ ok: boolean; error?: string }>;
  setSkillEnabled(id: string, enabled: boolean, workspacePath?: string): Promise<{ ok: boolean }>;
  deleteSkill(id: string): Promise<{ ok: boolean; error?: string }>;
  createSkill(payload: { name: string; description: string; instructions: string }): Promise<{ ok: boolean; item?: SkillRecord; error?: string }>;
  updateSkill(payload: { id: string; name: string; description: string; instructions: string }): Promise<{ ok: boolean; item?: SkillRecord; error?: string }>;
  searchSkillLibraries(query: string): Promise<{ ok: boolean; results: SkillLibrarySearchResult[]; warnings: string[]; error?: string }>;
  installSkillFromLibrary(payload: { libraryId: string; slug: string }): Promise<{ ok: boolean; slug?: string; targetDir?: string; error?: string }>;
  listSchedules(): Promise<ScheduleRecord[]>;
  saveSchedule(payload: Partial<ScheduleRecord>): Promise<{ ok: boolean; error?: string }>;
  deleteSchedule(id: string): Promise<{ ok: boolean }>;
  setScheduleEnabled(id: string, enabled: boolean): Promise<{ ok: boolean }>;
  triggerSchedule(id: string): Promise<{ ok: boolean; error?: string; started?: boolean }>;
  onSchedulesChanged(callback: () => void): () => void;
  /**
   * 计划任务开始运行（主进程 runScheduledTask 起跑前下发）：渲染端据此立刻建出这次运行的
   * 会话与流式占位气泡，用户点「立即执行」后不用等任务跑完（可能几十分钟）才看到它。
   */
  onScheduleRunStarted?(callback: (payload: ScheduleRunStarted) => void): () => void;
  onSessionPrepend(callback: (session: SessionRecord) => void): () => void;
  onDshSessionRenamed(callback: (payload: {sessionId:string;title:string}) => void): () => void;
  onDshSessionCreated(callback: (payload: {session:SessionRecord}) => void): () => void;
  onSessionAppend(callback: (payload: { sessionId: string; workspacePath: string; channel?: "qq" | "wechat" | "feishu"; runId?: string; messages: ChatMessage[]; goalState?: SessionRecord['goalState'] }) => void): () => void;
  cancelWakesForSession(sessionId: string): Promise<{ ok: boolean }>;
  /** 主进程待唤醒列表：渲染端“挂起中”状态的权威来源（重启后同样准确） */
  listPendingWakes?(): Promise<PendingWakeRecord[]>;
  /** 立即继续挂起的任务：取走待唤醒并马上续跑，不等约定时间 */
  resumeWakeNow?(sessionId: string): Promise<{ ok: boolean; error?: string }>;
  getChannelsStatus(): Promise<ChannelsStatusMap>;
  onChannelsStatus(callback: (statusMap: ChannelsStatusMap) => void): () => void;
  getRemoteRelayState?(): Promise<RemoteRelayPublicState>;
  updateRemoteRelayConfig?(payload: { enabled: boolean; relayUrl: string; hostName: string; iamIssuer?: string; iamClientId?: string }): Promise<RemoteRelayPublicState>;
  loginRemoteRelayIam?(payload: { iamIssuer: string; iamClientId: string }): Promise<{ ok: boolean; state?: RemoteRelayPublicState; error?: string }>;
  logoutRemoteRelayIam?(): Promise<{ ok: boolean; state?: RemoteRelayPublicState; error?: string }>;
  createRemoteRelayPairCode?(): Promise<{ ok: boolean; state?: RemoteRelayPublicState; error?: string }>;
  revokeRemoteRelayDevice?(deviceId: string): Promise<{ ok: boolean; state?: RemoteRelayPublicState; error?: string }>;
  onRemoteRelayStateChanged?(callback: (state: RemoteRelayPublicState) => void): () => void;
  onRemoteSessionsUpdated?(callback: (payload: { sessionId?: string; userMessage?: ChatMessage; title?: string }) => void): () => void;
  transcribeAudio(payload: {
    settings: ProviderSettings;
    audio: number[];
    mimeType: string;
  }): Promise<{ text: string }>;
  readAudioAttachment(path: string): Promise<{
    ok: boolean;
    wav?: Uint8Array;
    bytes?: Uint8Array;
    mimeType?: string;
    duration?: number;
    error?: string;
  }>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  onWindowStateChange(callback: (maximized: boolean) => void): () => void;
  reportWindowPointerDown(): void;
  // Linux 透明阴影窗口：指针进入/离开透明留白区时切换点击穿透
  setIgnoreMouse(ignore: boolean): void;
  // Linux 上忽略态由主进程轮询光标恢复后通知渲染端复位本地状态
  onWindowIgnoreMouseRestored(callback: () => void): () => void;
  listBackgroundTasks(sessionId?: string): Promise<BackgroundTaskRecord[]>;
  startBackgroundTask(payload: { command: string; cwd?: string; sessionId?: string; name?: string }): Promise<BackgroundTaskRecord>;
  stopBackgroundTask(taskId: string): Promise<{ ok: boolean }>;
  restartBackgroundTask(taskId: string): Promise<BackgroundTaskRecord>;
  getBackgroundTaskLogs(taskId: string): Promise<string[]>;
  onBackgroundTaskUpdate(callback: (event: { type: string; task: BackgroundTaskRecord }) => void): () => void;
  // 插件管理（通道名见 electron/preload.cjs）
  listPlugins(): Promise<PluginListResult>;
  modsList():Promise<{entries:any[];catalog:any[];scope:string}>;
  modsInstall(input:{catalogId?:string;directory?:string;config?:unknown}):Promise<{ok:boolean;error?:string}>;
  modsCheck(directory:string):Promise<{ok:boolean;errors:string[]}>;
  modsEnable(input:{id:string;enabled:boolean}):Promise<{ok:boolean}>;
  modsConfigure(input:{id:string;config:unknown}):Promise<{ok:boolean}>;
  modsUninstall(id:string):Promise<{ok:boolean}>;
  modsSnapshot(input:{sessionId:string}):Promise<any[]>;
  modsAction(input:{sessionId:string;id:string;command?:string;args?:string;event?:string;actionId?:string;value?:unknown}):Promise<any>;
  modsChooseDirectory():Promise<string|null>;
  pluginCatalog(payload?:{force?:boolean}): Promise<{
    plugins:import('./pluginCatalog').CatalogPlugin[];revision:string;publishedAt:string;
    source:'bundled'|'cache'|'platform';fetchedAt:number|null;notice:string;
  }>;
  pluginDetails(id: string): Promise<PluginDetailRecord>;
  checkPluginCompatibility(spec: string): Promise<PluginCompatibility>;
  installPlugin(payload: { spec: string; id?: string; allowIncompatible?: boolean }): Promise<PluginInstallResult>;
  installPluginPackage(payload: { input?: string; spec?: string; version?: string; source?: "default" | "cn" | "custom"; customRegistry?: string; allowIncompatible?: boolean }): Promise<PluginInstallResult>;
  enablePlugin(id: string): Promise<{ ok: boolean; error?: string }>;
  disablePlugin(id: string): Promise<{ ok: boolean; error?: string }>;
  configurePlugin(payload: { id: string; config: unknown }): Promise<{ ok: boolean; error?: string }>;
  updatePluginMetadata?(payload: { target: string; displayName?: string; author?: string; icon?: string; iconColor?: string }): Promise<{ ok: boolean; updatedSource?: boolean; updatedInstalled?: boolean; error?: string }>;
  uninstallPlugin(id: string): Promise<{ ok: boolean; error?: string }>;
  reloadPlugins(): Promise<{ ok: boolean; count?: number }>;
  /** 客户端半边（dsh.client）入口：只返回 URL，真正执行在渲染端的客户端运行时 */
  pluginClientBundles(id: string): Promise<PluginClientBundlesResult>;
  /** 插件视图要的会话投影（DSH 客户端契约里的 useProjection） */
  pluginProjection(payload: { sessionId: string; key: string }): Promise<{ ok: boolean; value?: unknown; error?: string }>;
  /** 创造模式默认托管目录（<userData>/created-plugins） */
  managedPluginsRoot?(): Promise<string>;
  choosePluginDirectory?(): Promise<string | null>;
  listCreatedPlugins?(): Promise<CreatedLocalPluginRecord[]>;
  inspectPluginExport?(target: string): Promise<PluginExportInspection>;
  exportPluginPackage?(payload: { target: string; includeData?: boolean; includeConfig?: boolean }): Promise<PluginExportResult>;
  choosePluginShareFile?(): Promise<string | null>;
  inspectPluginSharePackage?(payload: { filePath?: string; dataBase64?: string; fileName?: string }): Promise<PluginSharePackagePreview>;
  importPluginSharePackage?(payload: {
    filePath?: string;
    dataBase64?: string;
    fileName?: string;
    importData?: boolean;
    overwriteData?: boolean;
    importConfig?: boolean;
    allowIncompatible?: boolean;
  }): Promise<PluginShareImportResult>;
  getPathForFile?(file: File): string;
  /** 接收主进程发起的客户端热挂载/卸载请求并回传结果 */
  onPluginSyncRequest?(callback: (payload: {
    requestId: string;
    action: "install" | "reload" | "enable" | "disable" | "uninstall";
    pluginId: string;
    pkgName?: string;
    openSlot?: boolean | string;
  }) => void): () => void;
  replyPluginSync?(payload: {
    requestId: string;
    id?: string;
    name?: string;
    ok: boolean;
    hasClient?: boolean;
    slots?: string[];
    error?: string;
  }): void;
  onPluginsUpdated?(callback: () => void): () => void;
  /** 通过对话末尾创建卡片在后台生成并安装插件 */
  createPluginFromCard?(payload: {
    sessionId: string;
    cardId: string;
    title: string;
    summary: string;
    prompt: string;
    chosenSlot: ActionCardSlot;
    customPlacement?: string;
    workspacePath?: string;
    recentMessages?: Array<{ role: string; content: string }>;
    settings: ProviderSettings;
    approvalMode: ApprovalMode;
  }): Promise<{
    ok: boolean;
    cancelled?: boolean;
    pluginId?: string;
    pkgName?: string;
    pluginDir?: string;
    slot?: string;
    message?: string;
    error?: string;
  }>;
  cancelCardPluginCreation?(payload: { sessionId: string; cardId: string }): Promise<{ ok: boolean; cancelled?: boolean }>;
  dshOperation(payload: { sessionId: string; action: 'session-create' | 'session-fork' | 'global-search' | 'global-search-cancel' | 'overview' | 'snapshot' | 'family' | 'child-snapshot' | 'session-image' | 'history-page' | 'history-open' | 'history-next' | 'history-close' | 'history-list' | 'history-control-open' | 'history-state' | 'history-search' | 'session-rename' | 'session-command' | 'settings-describe' | 'settings-update' | 'settings-mutate' | 'inject' | 'compact' | 'input-snapshot' | 'input-admit' | 'input-update-queue' | 'input-cancel' | 'child-prompt' | 'child-interrupt'; payload?: unknown }): Promise<{ ok: boolean; value?: any; error?: { message: string; code?: string; details?: any } }>;

}

export interface BackgroundTaskRecord {
  id: string;
  sessionId: string;
  command: string;
  cwd: string;
  name: string;
  status: "running" | "stopped" | "error";
  startTime: string;
  endTime?: string | null;
  exitCode?: number | null;
  ports: number[];
  urls: string[];
  outputTail: string[];
  pid?: number;
}


// ---- 插件管理（host/plugins/plugins-ipc.mts 的通道契约）----

export interface PluginEntryRecord {
  id: string;
  name: string;
  description: string;
  /** 客户端半边声明（dsh.client）；手工加进清单、没有 bundle 记录的条目也靠它 */
  client?: { platform?: string; inject?: string[] } | null;
  /** 内置插件（随应用分发，默认启用，可在插件页停用） */
  builtin?: boolean;
  unsupportedReason?: string | null;
  disabled: boolean;
  config: unknown;
  active: boolean;
  state?: "active" | "pending" | "loading" | "failed" | "disabled" | "stopping" | "session-required";
  missingServices?: string[];
  error: string | null;
}

export interface PluginBundleRecord {
  name: string;
  packageName: string;
  version: string;
  description: string;
  displayName?: string;
  author?: string;
  icon?: string;
  iconColor?: string;
  source?: { kind: string; input: string; source: string } | null;
  /** 客户端半边声明（dsh.client）；没有界面半边的插件为 null */
  client?: { platform?: string; inject?: string[] } | null;
  patchFile: string | null;
  declared: boolean;
  installed: boolean;
  pinnedVersion: string | null;
  drift: string | null;
  error: string | null;
}

/** 兼容性判定：runnable 能跑；partial 同名服务语义不同；unsupported 跑不了（含原因） */
export interface PluginCompatibility {
  runtime?: "host" | "tool-bridge" | "dsh-session";
  name: string;
  version: string;
  verdict: "runnable" | "partial" | "unsupported" | "pending";
  reasons: string[];
  matrix: string;
  missingPackages: string[];
  clientHalf: { platform?: string; inject?: string[] } | null;
  hostHalf: { entry: string; importable: boolean | null; metadataOnly?: boolean; importError: string | null; inject: string[]; hints: string[] };
  services: Array<{ name: string; state: "fulfilled" | "name-only" | "missing"; reason: string }>;
}

export interface PluginListResult {
  entries: PluginEntryRecord[];
  bundles: PluginBundleRecord[];
  warnings: string[];
  status: { dir: string; tree: string; mounted: boolean; count: number; failed: number };
}

export interface PluginDetailRecord {
  entry: PluginEntryRecord;
  bundle: PluginBundleRecord | null;
  metadata: { name: string; version: string; description: string; displayName?: string; author: string; icon?: string; iconColor?: string; license: string; homepage: string; repository: string;
    engines: Array<{ name: string; version: string }>; dependencies: Array<{ name: string; version: string }>;
    peerDependencies: Array<{ name: string; version: string }> } | null;
  readme: string;
  readmeTruncated: boolean;
  metadataError: string | null;
}

/** 插件客户端半边（dsh.client）的入口清单：只给 URL，执行在渲染端 */
export interface PluginClientBundlesResult {
  ok: boolean;
  id?: string;
  name?: string;
  version?: string;
  platform?: string;
  /** 插件声明的客户端服务（cordis inject），界面用它说明"还差哪些服务" */
  inject?: string[];
  entries?: Array<{ subpath: string; relative: string; primary: boolean; url: string }>;
  /** 它声明的客户端模块（依赖在前）：slots/locale/settings 这些服务由它们提供 */
  modules?: Array<{ spec: string; url: string }>;
  /** 声明了但本机没装的客户端模块 */
  missingModules?: string[];
  error?: string;
}

export interface CreatedLocalPluginRecord {
  dir: string;
  folderName: string;
  packageName: string;
  displayName: string;
  description: string;
  version: string;
  installed: boolean;
  active: boolean;
  disabled?: boolean;
  entryId?: string;
  hasClient: boolean;
  hasThirdPartyDeps: boolean;
  valid: boolean;
  error?: string;
}

export interface PluginInstallResult {
  ok: boolean;
  name?: string;
  id?: string;
  error?: string;
  incompatible?: boolean;
  verdict?: string;
  matrix?: string;
  entry?: PluginEntryRecord;
  stage?: string;
  /** 兼容性分析（拒绝时用来展示逐条原因） */
  analysis?: PluginCompatibility & { matrix?: string };
  downloaded?: { ok?: boolean; kind?: string; ranInstallScripts?: boolean; error?: string };
  source?: { kind?: string; input?: string; source?: string };
  dir?: string;
}

export interface PluginSensitiveFinding {
  kind: "secret" | "local-path";
  file: string;
  preview: string;
  reason: string;
}

export interface PluginExportInspection {
  ok: boolean;
  error?: string;
  shareKind?: "local" | "remote";
  isBuiltin?: boolean;
  packageName?: string;
  entryId?: string;
  displayName?: string;
  author?: string;
  icon?: string;
  iconColor?: string;
  version?: string;
  description?: string;
  sourceDir?: string;
  hasClient?: boolean;
  hasThirdPartyDeps?: boolean;
  defaultFileName?: string;
  pluginFileCount?: number;
  dataFiles?: Array<{ relativePath: string; size: number }>;
  dataTotalBytes?: number;
  hasConfig?: boolean;
  pluginWarnings?: PluginSensitiveFinding[];
  dataWarnings?: PluginSensitiveFinding[];
  configWarnings?: PluginSensitiveFinding[];
  sourceKind?: string;
  installSpec?: string;
  homepage?: string;
  repository?: string;
  shareText?: string;
}

export interface PluginExportResult {
  ok: boolean;
  canceled?: boolean;
  error?: string;
  shareKind?: "local" | "remote";
  path?: string;
  packageName?: string;
  displayName?: string;
  author?: string;
  icon?: string;
  iconColor?: string;
  version?: string;
  includesData?: boolean;
  includedDataFiles?: string[];
  includesConfig?: boolean;
  fileCount?: number;
  bytes?: number;
  warnings?: PluginSensitiveFinding[];
  installSpec?: string;
  shareText?: string;
}

export interface PluginSharePackagePreview {
  ok: boolean;
  error?: string;
  format?: "dyplugin" | "zip";
  fileName?: string;
  filePath?: string;
  packageName?: string;
  displayName?: string;
  author?: string;
  icon?: string;
  iconColor?: string;
  version?: string;
  description?: string;
  exportedAt?: string;
  appVersion?: string;
  hasClient?: boolean;
  hasThirdPartyDeps?: boolean;
  dependencies?: string[];
  warnings?: string[];
  pluginFileCount?: number;
  includesData?: boolean;
  includesConfig?: boolean;
  dataFiles?: Array<{ relativePath: string; size: number }>;
  conflictingDataFiles?: string[];
  alreadyInstalled?: boolean;
  alreadyBuiltin?: boolean;
  installedVersion?: string;
  managedDirExists?: boolean;
}

export interface PluginShareImportResult extends PluginInstallResult {
  entryId?: string;
  packageName?: string;
  displayName?: string;
  version?: string;
  pluginDir?: string;
  importedDataFiles?: string[];
  skippedDataFiles?: string[];
  importedConfig?: boolean;
}

export type LanShareKind = "session" | "project" | "plugin" | "skill" | "memory";

export interface LanIdentity {
  deviceId: string;
  displayName: string;
  account: string;
  host: string;
  platform: string;
  appVersion: string;
}

export interface LanPeerRecord {
  deviceId: string;
  displayName: string;
  account: string;
  host: string;
  platform: string;
  appVersion: string;
  ip: string;
  httpPort: number;
  lastSeenAt: number;
}

export interface LanIncomingOffer {
  transferId: string;
  kind: LanShareKind;
  title: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  downloadToken: string;
  senderIp: string;
  sender: {
    deviceId: string;
    displayName: string;
    account: string;
    host: string;
    platform: string;
    httpPort: number;
  };
  meta: Record<string, any>;
  receivedAt: number;
  expiresAt: number;
}

export interface LanOutgoingTransfer {
  transferId: string;
  peerId: string;
  peerName: string;
  kind: LanShareKind;
  title: string;
  fileName: string;
  sizeBytes: number;
  status: "waiting" | "transferring" | "completed" | "rejected" | "cancelled" | "failed";
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface LanShareState {
  ok: boolean;
  error?: string;
  self?: LanIdentity;
  discoverable?: boolean;
  nickname?: string;
  httpPort?: number;
  discoveryPort?: number;
  discoveryError?: string;
  localAddresses?: string[];
  manualPeers?: string[];
  peers?: LanPeerRecord[];
  incoming?: LanIncomingOffer[];
  outgoing?: LanOutgoingTransfer[];
}

declare global {
  interface Window {
    dyworker?: DyworkerBridge;
  }
}

export type FilePreviewResult = {
  ok: boolean;
  path?: string;
  name?: string;
  size?: number;
  kind?: "image" | "pdf" | "html" | "markdown" | "text" | "unsupported";
  mime?: string;
  data?: string;
  content?: string;
  note?: string;
  error?: string;
};
