// 桌面版远程中继适配器：把 Electron 主进程的会话、代理执行、收件箱与工作区文件能力
// 收敛适配给 ctx.remoteRelay（12 个 RPC 指令），避免把大量胶水代码堆进 main.mts。
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_REMOTE_FILE_BYTES, type RemoteCallerContext } from "./remote-relay.mts";
import {
  DEFAULT_PERSONAL_POLICY,
  isPathWithinWorkspaces,
  renderWatermarkText,
} from "./remote-security.mts";
import {
  authorizeWorkspaceFile,
  classifyRelativePath,
  createExportApprovalStore,
  generateSafePreviewFromFile,
  isClassificationAllowed,
  isSensitivePathSegment,
  MAX_TOTAL_UPLOAD_BYTES,
  readClassificationManifest,
  sanitizeStaticHtmlForPreview,
  saveUploadToInboxArea,
  validateMobileUploadAttachment,
  verifyFileUnchanged,
} from "./remote-preview.mts";
import {
  buildSafeForkSessionData,
  clampRemoteApprovalMode,
  createApprovalBinding,
  createRemoteToolGuard,
  filterRemoteConversation,
  inspectAndFilterOutgoing,
  validateRemoteModelEndpoint,
  verifyApprovalBinding,
} from "./remote-agent-guard.mts";

function isInsideRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function guessMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".txt": "text/plain",
    ".log": "text/plain",
    ".ini": "text/plain",
    ".conf": "text/plain",
    ".json": "application/json",
    ".jsonl": "application/x-ndjson",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".cjs": "text/javascript",
    ".ts": "text/typescript",
    ".tsx": "text/typescript",
    ".mts": "text/typescript",
    ".py": "text/x-python",
    ".swift": "text/x-swift",
    ".css": "text/css",
    ".html": "text/html",
    ".htm": "text/html",
    ".xhtml": "text/html",
    ".xml": "application/xml",
    ".svg": "image/svg+xml",
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
    ".toml": "application/toml",
    ".csv": "text/csv",
    ".tsv": "text/tab-separated-values",
    ".sql": "text/sql",
    ".sh": "text/x-shellscript",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".heic": "image/heic",
    ".avif": "image/avif",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
    ".pdf": "application/pdf",
    ".rtf": "application/rtf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
  };
  return map[ext] || "application/octet-stream";
}

function sanitizeFileName(name: string): string {
  const base = path.basename(String(name || "attachment")).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_");
  return base.slice(0, 80) || "attachment";
}

function isAttachmentImage(attachment: any): boolean {
  if (!attachment || typeof attachment !== "object") return false;
  if (attachment.isImage === true || attachment.kind === "image") return true;
  if (String(attachment.mimeType || "").toLowerCase().startsWith("image/")) return true;
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(String(attachment.name || attachment.path || ""));
}

/** 统一从桌面 ChatMessage 提取展示正文：
 *  桌面端主字段是 content（技能引用时另有 displayContent），旧数据/远端可能含 text。 */
export function extractMessageText(message: any): string {
  if (!message || typeof message !== "object") return "";
  if (typeof message.displayContent === "string" && message.displayContent.trim()) {
    return message.displayContent;
  }
  const content = message.content;
  if (typeof content === "string" && content.length > 0) {
    return content;
  }
  if (Array.isArray(content)) {
    const joined = content
      .map((part: any) => {
        if (typeof part === "string") return part;
        if (part?.type === "text" && typeof part.text === "string") return part.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
    if (joined) return joined;
  }
  if (typeof message.text === "string" && message.text.length > 0) {
    return message.text;
  }
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  if (attachments.length > 0) {
    const names = attachments.map((a: any) => String(a?.name || "附件")).slice(0, 3).join("、");
    return `[附件：${names}${attachments.length > 3 ? ` 等 ${attachments.length} 个` : ""}]`;
  }
  return "";
}

function lastMessagePreview(session: any): string {
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const raw = extractMessageText(messages[i]).replace(/[`#>*_\-\[\]]+/g, " ").replace(/\s+/g, " ").trim();
    if (raw) return raw.slice(0, 120);
  }
  return "";
}

async function pathExists(target: string): Promise<boolean> {
  if (!target) return false;
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

export function createDesktopRemoteRelayHandlers(deps: {
  ctx: any;
  userDataDir: string;
  appVersion: string;
  readSettings: () => Promise<any>;
  readAllSessions: () => Promise<any[]>;
  readPinnedWorkspaces: () => Promise<string[]>;
  activeAgents: Map<string, any>;
  isSessionBusy: (sessionId: string) => boolean;
  executeAgentRun: (input: { payload: any; sender: any }) => Promise<any>;
  getMainWindow: () => any;
  broadcastSessionsUpdated: (payload?: string | { sessionId?: string; userMessage?: any; title?: string }) => void;
  broadcastInboxChanged: () => void;
  readLocalImageForModel?: (filePath: string, options?: any) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  resolveModelContextLimit?: (input: { model?: string; endpoint?: string; overrides?: any }) => number;
  settingsForSession?: (baseSettings: any, session: any) => any;
}) {
  const {
    ctx,
    userDataDir,
    appVersion,
    readSettings,
    readAllSessions,
    readPinnedWorkspaces,
    activeAgents,
    isSessionBusy,
    executeAgentRun,
    getMainWindow,
    broadcastSessionsUpdated,
    broadcastInboxChanged,
  } = deps;
  const readLocalImage = deps.readLocalImageForModel ?? (async () => ({ ok: false, error: "未注入图片安全重编码能力" }));
  const resolveContextLimit = deps.resolveModelContextLimit ?? (() => 128000);
  const resolveSessionSettings = deps.settingsForSession ?? ((baseSettings: any) => baseSettings);

  function collectLivePendingItems(sessionTitleMap: Map<string, string>, caller?: RemoteCallerContext) {
    const items: any[] = [];
    for (const [sessionId, agentState] of activeAgents.entries()) {
      const wsPath = String(agentState?.workspacePath || "").trim();
      if (caller && (!wsPath || !isPathWithinWorkspaces(wsPath, caller.effective.workspaces))) {
        continue;
      }
      const pendingMeta = agentState?.pendingMeta;
      if (!(pendingMeta instanceof Map)) continue;
      const sessionTitle = sessionTitleMap.get(sessionId) || "当前任务";
      for (const [key, entry] of pendingMeta.entries()) {
        if (!entry || !entry.payload) continue;
        const payload = entry.payload;
        if (entry.kind === "approval") {
          const actionId = String(payload.id || key);
          items.push({
            id: `live:approval:${sessionId}:${actionId}`,
            kind: "approval",
            source: "active-session",
            sessionId,
            sessionTitle,
            tool: payload.kind ? String(payload.kind) : undefined,
            title: String(payload.title || "待审核操作"),
            details: payload.details ? String(payload.details) : undefined,
            impact: payload.impact ? String(payload.impact) : undefined,
            ...(payload.binding ? { binding: payload.binding } : {}),
            question: undefined,
            options: undefined,
            createdAt: String(entry.createdAt || new Date().toISOString()),
            status: "pending",
          });
        } else if (entry.kind === "question") {
          const requestId = String(payload.id || String(key).replace(/^q:/, ""));
          items.push({
            id: `live:question:${sessionId}:${requestId}`,
            kind: "question",
            source: "active-session",
            sessionId,
            sessionTitle,
            tool: "ask_user",
            title: payload.header ? String(payload.header) : "助手提问",
            details: payload.detail ? String(payload.detail) : undefined,
            impact: undefined,
            question: String(payload.question || ""),
            options: Array.isArray(payload.options) ? payload.options.map(String) : [],
            createdAt: String(entry.createdAt || new Date().toISOString()),
            status: "pending",
          });
        }
      }
    }
    return items;
  }

  function isSessionAllowedForCaller(session: any, caller?: RemoteCallerContext): boolean {
    if (!caller) return true;
    const ws = String(session?.workspacePath || "").trim();
    if (!ws) return false;
    return isPathWithinWorkspaces(ws, caller.effective.workspaces);
  }

  const exportStore = createExportApprovalStore();
  // 幂等去重表：`${deviceId}:${sessionId}:${clientRequestId}` -> runId
  const idempotentRequests = new Map<string, { runId: string; createdAt: number }>();

  function getPolicy(caller?: RemoteCallerContext) {
    return caller?.policy || DEFAULT_PERSONAL_POLICY;
  }

  function formatWatermarkForCaller(caller?: RemoteCallerContext): string {
    if (!caller?.effective.watermarkEnabled) return "";
    return renderWatermarkText(caller.policy.watermarkTemplate, {
      user: caller.userSub || "用户",
      device: caller.deviceName || "设备",
      host: caller.hostId.slice(0, 8),
    });
  }

  async function countPendingInboxForCaller(caller: RemoteCallerContext): Promise<number> {
    const items = await handlers.listInbox(caller);
    return items.filter((item: any) => item?.status === "pending").length;
  }

  async function countAllPendingInbox(): Promise<number> {
    let count = 0;
    for (const agentState of activeAgents.values()) {
      if (agentState?.pendingMeta instanceof Map) count += agentState.pendingMeta.size;
    }
    try {
      const stored = await ctx.inbox.list();
      if (Array.isArray(stored)) {
        count += stored.filter((item: any) => item?.status === "pending").length;
      }
    } catch {}
    return count;
  }

  function summarizeSession(session: any) {
    const id = String(session?.id || "");
    const agentState = activeAgents.get(id);
    const pendingMeta = agentState?.pendingMeta instanceof Map ? [...agentState.pendingMeta.values()] : [];
    const pendingApprovalCount = pendingMeta.filter((m: any) => m?.kind === "approval" || m?.kind === "question").length;
    return {
      id,
      title: String(session?.title || "新任务"),
      workspacePath: String(session?.workspacePath || ""),
      updatedAt: String(session?.updatedAt || session?.createdAt || new Date().toISOString()),
      messageCount: Array.isArray(session?.messages) ? session.messages.length : 0,
      running: isSessionBusy(id),
      pendingApprovalCount,
      preview: lastMessagePreview(session),
    };
  }

  function formatSessionDetail(session: any, caller?: RemoteCallerContext) {
    const id = String(session?.id || "");
    const policy = getPolicy(caller);
    const agentState = activeAgents.get(id);
    const pendingMeta = agentState?.pendingMeta instanceof Map ? [...agentState.pendingMeta.values()] : [];
    const pendingApprovals = pendingMeta
      .filter((m: any) => m?.kind === "approval")
      .map((m: any) => inspectAndFilterOutgoing(m.payload, policy));
    const pendingQuestions = pendingMeta
      .filter((m: any) => m?.kind === "question")
      .map((m: any) => inspectAndFilterOutgoing(m.payload, policy));
    const { messages: filteredRawMessages, isMixedSession, filteredCount } = caller
      ? filterRemoteConversation(session, caller, policy)
      : { messages: Array.isArray(session?.messages) ? session.messages : [], isMixedSession: false, filteredCount: 0 };
    const allMessages = filteredRawMessages;
    const startIndex = Math.max(0, allMessages.length - 80);
    const messages = allMessages.slice(startIndex).map((m: any, offset: number) => {
      const msgId = String(m?.id || `msg-${startIndex + offset}`);
      const activities = Array.isArray(m?.activities) ? m.activities : [];
      const changes = Array.isArray(m?.changes) ? m.changes : [];
      const attachments = Array.isArray(m?.attachments) ? m.attachments : [];
      const rawText = extractMessageText(m);
      const safeText = caller ? inspectAndFilterOutgoing(rawText, policy) : rawText;
      return {
        id: msgId,
        role: String(m?.role || "assistant"),
        text: safeText,
        createdAt: String(m?.createdAt || new Date().toISOString()),
        runId: m?.runId ? String(m.runId) : undefined,
        reasoning: m?.reasoning
          ? inspectAndFilterOutgoing(String(m.reasoning).slice(0, 6000), policy)
          : undefined,
        totalActivities: activities.length,
        activities: activities.slice(-60).map((a: any) => ({
          id: String(a?.id || crypto.randomUUID()),
          kind: String(a?.kind || "activity"),
          title: inspectAndFilterOutgoing(String(a?.title || ""), policy),
          detail: a?.detail ? inspectAndFilterOutgoing(String(a.detail).slice(0, 400), policy) : undefined,
          status: String(a?.status || "success"),
        })),
        ...(changes.length
          ? {
              changes: changes.slice(0, 30).map((c: any) => ({
                path: String(c?.path || ""),
                added: Number(c?.added || 0),
                removed: Number(c?.removed || 0),
              })),
            }
          : {}),
        ...(attachments.length
          ? {
              attachmentNames: attachments.slice(0, 10).map((a: any) => String(a?.name || "附件")),
              attachments: attachments.slice(0, 10).map((a: any, index: number) => {
                const name = String(a?.name || (a?.path ? path.basename(String(a.path)) : "附件"));
                const mimeType = String(a?.mimeType || (a?.path ? guessMime(String(a.path)) : "application/octet-stream"));
                return {
                  id: String(a?.id || `${msgId}-att-${index}`),
                  index,
                  name,
                  mimeType,
                  size: Number(a?.size || 0),
                  isImage: isAttachmentImage(a),
                };
              }),
            }
          : {}),
      };
    });
    return {
      id,
      title: caller ? inspectAndFilterOutgoing(String(session?.title || "新任务"), policy) : String(session?.title || "新任务"),
      workspacePath: String(session?.workspacePath || ""),
      updatedAt: String(session?.updatedAt || session?.createdAt || new Date().toISOString()),
      running: isSessionBusy(id),
      ...(agentState?.runId ? { activeRunId: String(agentState.runId) } : {}),
      ...(isMixedSession ? { isMixedSession: true, filteredMessageCount: filteredCount } : {}),
      messages,
      pendingApprovals,
      pendingQuestions,
    };
  }

  async function readSessionById(sessionId: string): Promise<any | null> {
    if (typeof ctx.sessions?.getAsync === "function") {
      return (await ctx.sessions.getAsync(sessionId)) ?? null;
    }
    const sessions = await readAllSessions();
    return (Array.isArray(sessions) ? sessions : []).find((s: any) => String(s?.id) === String(sessionId)) || null;
  }

  async function saveExistingSession(nextSession: any): Promise<void> {
    if (typeof ctx.sessions?.replace === "function") {
      await ctx.sessions.replace(nextSession);
      return;
    }
    await ctx.sessions.upsert(nextSession);
  }

  const handlers = {
    resolveSessionScope: async (sessionId: string) => {
      const target = await readSessionById(sessionId).catch(() => null);
      if (!target) return null;
      return { workspacePath: String(target.workspacePath || "").trim() };
    },
    countPendingInboxForCaller,
    sanitizeOutgoingEvent: (event: string, data: any, caller: RemoteCallerContext) => {
      if (event === "agent.event" || event === "sessions.updated") {
        return inspectAndFilterOutgoing(data, caller.policy);
      }
      return data;
    },
    async getHostInfo(caller?: RemoteCallerContext) {
      const [settings, rawSessions, pinned, rawActiveId] = await Promise.all([
        readSettings().catch(() => ({})),
        readAllSessions().catch(() => []),
        readPinnedWorkspaces().catch(() => []),
        Promise.resolve(ctx.sessions.getActiveId?.()).catch(() => ""),
      ]);
      const sessions = (Array.isArray(rawSessions) ? rawSessions : [])
        .filter((s: any) => s?.archived !== true && isSessionAllowedForCaller(s, caller));
      const wsMap = new Map<string, { path: string; name: string; pinned: boolean; sessionCount: number; latestAt: string }>();

      for (const p of pinned) {
        const clean = String(p || "").trim();
        if (!clean || wsMap.has(clean)) continue;
        if (caller && !isPathWithinWorkspaces(clean, caller.effective.workspaces)) continue;
        wsMap.set(clean, { path: clean, name: path.basename(clean) || clean, pinned: true, sessionCount: 0, latestAt: "" });
      }
      for (const s of sessions) {
        const clean = String(s?.workspacePath || "").trim();
        if (!clean) continue;
        if (caller && !isPathWithinWorkspaces(clean, caller.effective.workspaces)) continue;
        const updatedAt = String(s?.updatedAt || s?.createdAt || "");
        const existing = wsMap.get(clean);
        if (existing) {
          existing.sessionCount += 1;
          if (updatedAt > existing.latestAt) existing.latestAt = updatedAt;
        } else {
          wsMap.set(clean, {
            path: clean,
            name: path.basename(clean) || clean,
            pinned: false,
            sessionCount: 1,
            latestAt: updatedAt,
          });
        }
      }

      const candidates = [...wsMap.values()].sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.latestAt.localeCompare(a.latestAt);
      });
      const checks = await Promise.all(candidates.slice(0, 50).map(async (ws) => ({
        ws,
        exists: await pathExists(ws.path),
      })));
      const workspaces = checks
        .filter((item) => item.exists)
        .slice(0, 40)
        .map(({ ws }) => ({
          path: ws.path,
          name: ws.name,
          pinned: ws.pinned,
          sessionCount: ws.sessionCount,
        }));

      const runningSessionIds = sessions
        .map((s: any) => String(s?.id || ""))
        .filter((id: string) => id && isSessionBusy(id));
      const allowedActiveId = typeof rawActiveId === "string"
        && sessions.some((s: any) => String(s?.id || "") === rawActiveId)
        ? rawActiveId
        : "";
      const policy = getPolicy(caller);
      const effectiveApproval = clampRemoteApprovalMode(String(settings?.approvalMode || "interactive"), policy);

      return {
        hostId: String(ctx.remoteRelay?.getState?.()?.hostId || ""),
        hostName: String(settings?.remoteRelay?.hostName || "").trim() || os.hostname() || "DYWorker 桌面端",
        platform: process.platform,
        appVersion,
        model: String(settings?.model || ""),
        approvalMode: caller ? effectiveApproval : String(settings?.approvalMode || "reviewer"),
        workspaces,
        activeSessionId: allowedActiveId,
        runningSessionIds,
        security: {
          managementMode: caller?.mode || "personal",
          ...(policy.managed ? { orgName: policy.orgName, policyVersion: policy.policyVersion } : {}),
          allowDownloadOriginal: Boolean(caller?.effective.allowDownloadOriginal),
          allowShareOrExport: Boolean(caller?.effective.allowShareOrExport),
          allowCopyPreview: Boolean(caller?.effective.allowCopyPreview),
          watermarkEnabled: Boolean(caller?.effective.watermarkEnabled),
          ...(caller?.effective.watermarkEnabled ? { watermarkText: formatWatermarkForCaller(caller) } : {}),
          requireReauthForSensitive: Boolean(caller?.effective.requireReauthForSensitive),
          deviceTrust: caller?.grant.deviceTrust || "personal-phone",
          needsScopeUpgrade: false,
          approvalAuthorityTrusted: Boolean(policy.approvalAuthority?.trusted),
        },
      };
    },

    async listSessions(caller?: RemoteCallerContext) {
      const policy = getPolicy(caller);
      const sessions = await readAllSessions();
      return (Array.isArray(sessions) ? sessions : [])
        .filter((s: any) => s?.archived !== true && isSessionAllowedForCaller(s, caller))
        .sort((a: any, b: any) => String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || "")))
        .slice(0, 80)
        .map((s: any) => {
          const summary = summarizeSession(s);
          if (!caller) return summary;
          return {
            ...summary,
            title: inspectAndFilterOutgoing(summary.title, policy),
            preview: inspectAndFilterOutgoing(summary.preview, policy),
          };
        });
    },

    async getSession(sessionId: string, caller?: RemoteCallerContext) {
      const target = await readSessionById(sessionId);
      if (!target) return null;
      if (!isSessionAllowedForCaller(target, caller)) return null;
      return formatSessionDetail(target, caller);
    },

    async createSession({ workspacePath, title }: { workspacePath: string; title?: string }, caller?: RemoteCallerContext) {
      const cleanWs = String(workspacePath).trim();
      if (caller && !isPathWithinWorkspaces(cleanWs, caller.effective.workspaces)) {
        throw Object.assign(new Error("无权在该工作区创建会话"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const now = new Date().toISOString();
      const session = {
        id: crypto.randomUUID(),
        title: title?.trim() || "新任务",
        workspacePath: cleanWs,
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      await ctx.sessions.upsert(session);
      broadcastSessionsUpdated(session.id);
      ctx.remoteRelay?.notifySessionsUpdated(session.id);
      return formatSessionDetail(session, caller);
    },

    async forkSafeSession({ sessionId, title }: { sessionId: string; title?: string }, caller?: RemoteCallerContext) {
      const target = await readSessionById(sessionId);
      if (!target || !isSessionAllowedForCaller(target, caller)) {
        throw Object.assign(new Error("未找到指定会话或无权访问"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const nextSession = buildSafeForkSessionData(target, caller, getPolicy(caller), title);
      await ctx.sessions.upsert(nextSession);
      broadcastSessionsUpdated(nextSession.id);
      ctx.remoteRelay?.notifySessionsUpdated(nextSession.id);
      return formatSessionDetail(nextSession, caller);
    },

    async sendAgentPrompt({ sessionId, prompt, clientRequestId, attachments = [] }: {
      sessionId: string;
      prompt: string;
      clientRequestId?: string;
      attachments?: Array<{ name: string; mimeType: string; dataBase64: string }>;
    }, caller?: RemoteCallerContext) {
      await ctx.sessions.flush?.().catch(() => {});
      let session = await readSessionById(sessionId);
      if (!session) throw new Error("未找到指定会话");
      if (!isSessionAllowedForCaller(session, caller)) {
        throw Object.assign(new Error("无权向该工作区的会话发送消息"), { code: "WORKSPACE_FORBIDDEN" });
      }

      // 幂等去重：断线重连携带同一 clientRequestId 时只执行一次
      const cleanReqId = String(clientRequestId || "").trim();
      const idemKey = cleanReqId ? `${caller?.deviceId || "local"}:${sessionId}:${cleanReqId}` : "";
      if (idemKey) {
        const hit = idempotentRequests.get(idemKey);
        if (hit) {
          return { ok: true, runId: hit.runId, deduplicated: true };
        }
      }

      const baseSettings = await readSettings();
      const sessionSettings = resolveSessionSettings(baseSettings || {}, session);
      const policy = getPolicy(caller);
      if (caller) {
        const endpointCheck = validateRemoteModelEndpoint(String(sessionSettings?.endpoint || ""), policy);
        if (!endpointCheck.ok) {
          throw Object.assign(new Error(endpointCheck.error || "模型端点未获批准"), { code: "MODEL_ENDPOINT_FORBIDDEN" });
        }
      }

      if (isSessionBusy(sessionId)) {
        throw new Error("该任务正在电脑端执行，请等待完成或先点击停止");
      }

      // 校验并安全落盘手机附件到隔离任务收件区（禁执行、禁覆盖）
      const runId = crypto.randomUUID();
      const savedAttachments: any[] = [];
      if (attachments.length > 0) {
        if (caller && !caller.effective.actions.uploadAttachments) {
          throw Object.assign(new Error("当前设备未被允许上传附件"), { code: "PERMISSION_DENIED" });
        }
        let totalBytes = 0;
        const rejectedReasons: string[] = [];
        for (const att of attachments.slice(0, 5)) {
          const data = Buffer.from(String(att.dataBase64 || ""), "base64");
          const check = validateMobileUploadAttachment({
            name: String(att.name || "attachment"),
            mimeType: String(att.mimeType || ""),
            data,
          });
          if (check.ok === false) {
            rejectedReasons.push(check.error);
            continue;
          }
          totalBytes += data.length;
          if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
            rejectedReasons.push("附件总大小超过 8MB 上限");
            break;
          }
          const fullPath = await saveUploadToInboxArea({
            userDataDir,
            sessionId,
            runId,
            safeName: check.safeName,
            data,
          });
          const mimeType = String(att.mimeType || guessMime(fullPath));
          const isImage = mimeType.startsWith("image/");
          const isVoice = mimeType.startsWith("audio/") || path.extname(fullPath).toLowerCase() === ".silk";
          savedAttachments.push({
            id: crypto.randomUUID(),
            name: check.safeName,
            path: fullPath,
            size: data.length,
            mimeType,
            isImage,
            isVoice,
            kind: isImage ? "image" : "file",
          });
        }
        if (savedAttachments.length === 0 && !prompt) {
          throw new Error(rejectedReasons[0] || "附件无效或超过 8MB 大小上限，未能发送");
        }
      }

      if (idemKey) {
        idempotentRequests.set(idemKey, { runId, createdAt: Date.now() });
        if (idempotentRequests.size > 500) {
          const cutoff = Date.now() - 3600_000;
          for (const [k, v] of idempotentRequests) {
            if (v.createdAt < cutoff) idempotentRequests.delete(k);
          }
        }
      }

      const now = new Date().toISOString();
      const userMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: prompt,
        createdAt: now,
        runId,
        ...(savedAttachments.length ? { attachments: savedAttachments } : {}),
      };
      const prevMessages = Array.isArray(session.messages) ? session.messages : [];
      const nextTitle = (!session.title || session.title === "新任务") && prompt
        ? prompt.slice(0, 18)
        : session.title;
      session = {
        ...session,
        title: nextTitle,
        updatedAt: now,
        messages: [...prevMessages, userMessage],
      };
      await saveExistingSession(session);
      await ctx.sessions.flush?.().catch(() => {});
      broadcastSessionsUpdated({ sessionId, userMessage, title: session.title });
      ctx.remoteRelay?.notifySessionsUpdated(sessionId);

      const win = getMainWindow();
      const sender = win && !win.isDestroyed() ? win.webContents : null;
      // 远程任务强制收紧审批模式，绝不继承桌面端 full-access 或 auto
      const remoteApprovalMode = clampRemoteApprovalMode(String(sessionSettings?.approvalMode || "interactive"), policy);
      const allowedWorkspaces = caller?.effective.workspaces || [session.workspacePath];
      const remoteToolGuard = createRemoteToolGuard({
        workspacePath: session.workspacePath,
        allowedWorkspaces,
        policy,
      });
      const formatRemoteApprovalAction = (action: any, info: { sessionId: string; runId: string }) => ({
        ...inspectAndFilterOutgoing(action, policy),
        binding: createApprovalBinding({
          actionId: String(action?.id || info.runId),
          sessionId: info.sessionId,
          operationKind: String(action?.kind || "tool"),
          targetPath: action?.targetPath ? String(action.targetPath) : undefined,
          contentHash: action?.contentHash ? String(action.contentHash) : undefined,
          diffPreview: action?.diffPreview ? String(action.diffPreview) : undefined,
          recoveryPath: action?.recoveryPath ? String(action.recoveryPath) : undefined,
        }),
      });

      void executeAgentRun({
        sender,
        payload: {
          remoteRun: true,
          remoteDeviceId: caller?.deviceId || "",
          remoteAllowedWorkspaces: allowedWorkspaces,
          remotePolicy: policy,
          remoteToolGuard,
          formatRemoteApprovalAction,
          settings: sessionSettings,
          runtime: session.runtime,
          demoMode: false,
          sessionId,
          runId,
          workspacePath: session.workspacePath,
          contextLimit: resolveContextLimit({
            model: sessionSettings?.model,
            endpoint: sessionSettings?.endpoint,
            overrides: sessionSettings?.contextLimitOverrides,
          }),
          workingContext: session.workingContext,
          goal: session.goal,
          messages: session.messages,
          approvalMode: remoteApprovalMode,
          creationMode: false,
        },
      }).then(async (res: any) => {
        if (res?.ok === false) {
          const reason = inspectAndFilterOutgoing(String(res.error || "电脑端任务启动失败"), policy);
          console.warn("[remote-relay] executeAgentRun failed:", reason);
          ctx.remoteRelay?.emitAgentEvent(sessionId, runId, {
            type: "agent-finished",
            result: { status: "error", finalText: "", reason },
          });
          broadcastSessionsUpdated(sessionId);
          ctx.remoteRelay?.notifySessionsUpdated(sessionId);
          return;
        }
        if (res?.ok && res?.result) {
          const current = (await readSessionById(sessionId).catch(() => null)) || session;
          const msgs = Array.isArray(current.messages) ? current.messages : [];
          const hasAssistantForRun = msgs.some((m: any) => m?.role === "assistant" && String(m?.runId || "") === runId);
          let replyText = String(res.result.finalText || "");
          if (!replyText && Array.isArray(res.result.dshTurns) && res.result.dshTurns.length > 0) {
            const lastTurn = res.result.dshTurns[res.result.dshTurns.length - 1];
            const replies = Array.isArray(lastTurn?.replies) ? lastTurn.replies : [];
            replyText = replies.map((r: any) => String(r?.text || "")).filter(Boolean).join("\n\n");
          }
          if (!replyText && res.result.reason) {
            replyText = String(res.result.reason);
          }
          if (!hasAssistantForRun && replyText) {
            const assistantMsg = {
              id: crypto.randomUUID(),
              role: "assistant",
              content: replyText,
              createdAt: new Date().toISOString(),
              runId,
              taskStatus: res.result.status,
              ...(res.result.changes ? { changes: res.result.changes } : {}),
            };
            await saveExistingSession({
              ...current,
              updatedAt: assistantMsg.createdAt,
              messages: [...msgs, assistantMsg],
            });
            await ctx.sessions.flush?.().catch(() => {});
          }
          broadcastSessionsUpdated(sessionId);
          ctx.remoteRelay?.notifySessionsUpdated(sessionId);
        }
      }).catch((err: any) => {
        const reason = inspectAndFilterOutgoing(err instanceof Error ? err.message : String(err), policy);
        console.warn("[remote-relay] executeAgentRun threw:", reason);
        ctx.remoteRelay?.emitAgentEvent(sessionId, runId, {
          type: "agent-finished",
          result: { status: "error", finalText: "", reason },
        });
      });

      return { ok: true, runId };
    },

    async cancelAgent({ sessionId, runId }: { sessionId: string; runId?: string }, caller?: RemoteCallerContext) {
      const target = await readSessionById(sessionId);
      if (caller && (!target || !isSessionAllowedForCaller(target, caller))) {
        throw Object.assign(new Error("无权停止该工作区的任务"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const agentState = activeAgents.get(sessionId);
      if (!agentState) return { ok: false };
      if (runId && agentState.runId !== runId) return { ok: false };
      agentState.cancelled = true;
      agentState.abortController.abort();
      for (const resolve of agentState.pending.values()) resolve(false);
      agentState.pending.clear();
      agentState.pendingMeta?.clear?.();
      await ctx.scheduler.cancelForSession(sessionId);
      ctx.remoteRelay?.notifyInboxUpdated(await countAllPendingInbox());
      return { ok: true };
    },

    async resolveApproval({ sessionId, actionId, approved, expectedContentHash }: {
      sessionId: string;
      actionId: string;
      approved: boolean;
      expectedContentHash?: string;
    }, caller?: RemoteCallerContext) {
      const target = await readSessionById(sessionId);
      if (caller && (!target || !isSessionAllowedForCaller(target, caller))) {
        throw Object.assign(new Error("无权处理该工作区的审批"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const agentState = activeAgents.get(sessionId);
      const resolve = agentState?.pending?.get(actionId);
      const meta = agentState?.pendingMeta?.get(actionId);
      if (!resolve) {
        return { ok: false, confirmed: false, error: "该审批已处理或已失效" };
      }
      const binding = meta?.payload?.binding;
      const bindCheck = await verifyApprovalBinding(binding, expectedContentHash);
      if (bindCheck.ok === false) {
        return { ok: false, confirmed: false, code: bindCheck.code, error: bindCheck.error };
      }
      if (binding) binding.consumed = true;
      agentState.pending.delete(actionId);
      agentState.pendingMeta?.delete?.(actionId);
      resolve(Boolean(approved));
      const confirmedAt = new Date().toISOString();
      const event = { type: "approval-withdrawn", actionId, confirmedAt };
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send("agent:event", {
          sessionId,
          runId: agentState.runId,
          ...(agentState.remoteRun ? { remoteRun: true } : {}),
          event,
        });
      }
      ctx.remoteRelay?.emitAgentEvent(sessionId, agentState.runId, event);
      ctx.remoteRelay?.notifyInboxUpdated(await countAllPendingInbox());
      return { ok: true, confirmed: true, confirmedAt, actionId, approved: Boolean(approved) };
    },

    async resolveQuestion({ sessionId, requestId, answer }: { sessionId: string; requestId: string; answer: string }, caller?: RemoteCallerContext) {
      const target = await readSessionById(sessionId);
      if (caller && (!target || !isSessionAllowedForCaller(target, caller))) {
        throw Object.assign(new Error("无权回答该工作区的提问"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const agentState = activeAgents.get(sessionId);
      const key = `q:${requestId}`;
      const resolve = agentState?.pending?.get(key);
      if (!resolve) return { ok: false, confirmed: false, error: "该提问已处理或已失效" };
      agentState.pending.delete(key);
      agentState.pendingMeta?.delete?.(key);
      resolve({ ok: true, answer: String(answer || "") });
      const confirmedAt = new Date().toISOString();
      const event = { type: "question-withdrawn", requestId, confirmedAt };
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send("agent:event", {
          sessionId,
          runId: agentState.runId,
          ...(agentState.remoteRun ? { remoteRun: true } : {}),
          event,
        });
      }
      ctx.remoteRelay?.emitAgentEvent(sessionId, agentState.runId, event);
      ctx.remoteRelay?.notifyInboxUpdated(await countAllPendingInbox());
      return { ok: true, confirmed: true, confirmedAt, requestId };
    },

    async listInbox(caller?: RemoteCallerContext) {
      const policy = getPolicy(caller);
      const [sessions, storedItems] = await Promise.all([
        readAllSessions().catch(() => []),
        ctx.inbox.list().catch(() => []),
      ]);
      const allowedSessionIds = new Set<string>();
      const sessionTitleMap = new Map<string, string>();
      for (const s of Array.isArray(sessions) ? sessions : []) {
        if (!s?.id) continue;
        if (!isSessionAllowedForCaller(s, caller)) continue;
        allowedSessionIds.add(String(s.id));
        sessionTitleMap.set(String(s.id), inspectAndFilterOutgoing(String(s.title || "未命名任务"), policy));
      }
      const liveItems = collectLivePendingItems(sessionTitleMap, caller);
      const normalizedStored = (Array.isArray(storedItems) ? storedItems : [])
        .filter((item: any) => !caller || (item?.sessionId && allowedSessionIds.has(String(item.sessionId))))
        .map((item: any) => inspectAndFilterOutgoing({
          ...item,
          source: "inbox",
          sessionTitle: item?.sessionId ? sessionTitleMap.get(String(item.sessionId)) : undefined,
        }, policy));
      return [...liveItems, ...normalizedStored];
    },

    async resolveInbox({ id, approved, answer, expectedContentHash }: {
      id: string;
      approved?: boolean;
      answer?: string;
      expectedContentHash?: string;
    }, caller?: RemoteCallerContext) {
      const rawId = String(id || "");
      if (rawId.startsWith("live:approval:")) {
        const rest = rawId.slice("live:approval:".length);
        const sep = rest.indexOf(":");
        if (sep > 0) {
          const sessionId = rest.slice(0, sep);
          const actionId = rest.slice(sep + 1);
          return handlers.resolveApproval({ sessionId, actionId, approved: Boolean(approved), expectedContentHash }, caller);
        }
        return { ok: false, confirmed: false, error: "实时审批标识无效" };
      }
      if (rawId.startsWith("live:question:")) {
        const rest = rawId.slice("live:question:".length);
        const sep = rest.indexOf(":");
        if (sep > 0) {
          const sessionId = rest.slice(0, sep);
          const requestId = rest.slice(sep + 1);
          return handlers.resolveQuestion({ sessionId, requestId, answer: String(answer || "") }, caller);
        }
        return { ok: false, confirmed: false, error: "实时提问标识无效" };
      }
      if (caller) {
        const list = await ctx.inbox.list().catch(() => []);
        const targetItem = (Array.isArray(list) ? list : []).find((x: any) => String(x?.id) === rawId);
        if (!targetItem) return { ok: false, confirmed: false, error: "未找到对应待处理项" };
        const session = targetItem.sessionId ? await readSessionById(String(targetItem.sessionId)) : null;
        if (!session || !isSessionAllowedForCaller(session, caller)) {
          throw Object.assign(new Error("无权处理该待办事项"), { code: "WORKSPACE_FORBIDDEN" });
        }
      }
      const item = await ctx.inbox.resolve(rawId, {
        ...(approved !== undefined ? { approved: Boolean(approved) } : {}),
        ...(answer !== undefined ? { answer: String(answer) } : {}),
      });
      broadcastInboxChanged();
      return { ok: Boolean(item), confirmed: Boolean(item), ...(item ? { item } : {}) };
    },

    async listWorkspaceFiles({ workspacePath, relativePath = "" }: { workspacePath: string; relativePath?: string }, caller?: RemoteCallerContext) {
      const root = await fs.realpath(workspacePath);
      if (caller) {
        const allowedCanonical = await Promise.all(
          caller.effective.workspaces.map((ws) => fs.realpath(ws).catch(() => ws)),
        );
        if (!isPathWithinWorkspaces(root, allowedCanonical)) {
          throw Object.assign(new Error("无权浏览该工作区"), { code: "WORKSPACE_FORBIDDEN" });
        }
      }
      const candidate = path.resolve(root, relativePath || ".");
      const resolved = await fs.realpath(candidate);
      if (!isInsideRoot(root, resolved)) throw new Error("目录超出工作区范围");
      const manifest = await readClassificationManifest(root);
      const dirents = await fs.readdir(resolved, { withFileTypes: true });
      const ignored = new Set([".git", "node_modules", ".DS_Store", ".dyworker-recovery"]);
      const entries: any[] = [];
      for (const entry of dirents) {
        if (ignored.has(entry.name)) continue;
        const full = path.join(resolved, entry.name);
        const rel = path.relative(root, full);
        if (isSensitivePathSegment(rel)) continue;
        if (caller && !entry.isDirectory()) {
          const { level } = classifyRelativePath(rel, manifest);
          if (!isClassificationAllowed(level, caller.effective.maxClassification, caller.policy).ok) {
            continue;
          }
        }
        try {
          const stat = await fs.stat(full);
          entries.push({
            name: entry.name,
            path: rel,
            isDirectory: entry.isDirectory(),
            size: entry.isDirectory() ? 0 : stat.size,
            updatedAt: stat.mtime.toISOString(),
          });
        } catch {}
        if (entries.length >= 200) break;
      }
      entries.sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-CN", { numeric: true });
      });
      return entries;
    },

    async searchWorkspaceFiles({ workspacePath, query }: { workspacePath: string; query: string }, caller?: RemoteCallerContext) {
      const root = await fs.realpath(workspacePath);
      if (caller) {
        const allowedCanonical = await Promise.all(
          caller.effective.workspaces.map((ws) => fs.realpath(ws).catch(() => ws)),
        );
        if (!isPathWithinWorkspaces(root, allowedCanonical)) {
          throw Object.assign(new Error("无权搜索该工作区"), { code: "WORKSPACE_FORBIDDEN" });
        }
      }
      const q = String(query || "").trim().toLowerCase();
      if (!q) return handlers.listWorkspaceFiles({ workspacePath, relativePath: "" }, caller);
      const manifest = await readClassificationManifest(root);
      const ignored = new Set([".git", "node_modules", ".DS_Store", ".dyworker-recovery"]);
      const results: any[] = [];
      async function walk(dir: string, depth: number) {
        if (depth > 5 || results.length >= 100) return;
        const dirents = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const entry of dirents) {
          if (results.length >= 100) break;
          if (ignored.has(entry.name)) continue;
          const full = path.join(dir, entry.name);
          const rel = path.relative(root, full);
          if (isSensitivePathSegment(rel)) continue;
          if (entry.isDirectory()) {
            await walk(full, depth + 1);
            continue;
          }
          if (caller) {
            const { level } = classifyRelativePath(rel, manifest);
            if (!isClassificationAllowed(level, caller.effective.maxClassification, caller.policy).ok) {
              continue;
            }
          }
          if (entry.name.toLowerCase().includes(q) || rel.toLowerCase().includes(q)) {
            const stat = await fs.stat(full).catch(() => null);
            if (stat?.isFile()) {
              results.push({
                name: entry.name,
                path: rel,
                isDirectory: false,
                size: stat.size,
                updatedAt: stat.mtime.toISOString(),
              });
            }
          }
        }
      }
      await walk(root, 0);
      return results;
    },

    async previewWorkspaceFile(params: {
      workspacePath: string;
      filePath: string;
      page?: number;
      sheetIndex?: number;
      rowOffset?: number;
      rowLimit?: number;
      search?: string;
    }, caller?: RemoteCallerContext) {
      const auth = await authorizeWorkspaceFile({
        workspacePath: params.workspacePath,
        filePath: params.filePath,
        caller,
      });
      if (auth.ok === false) throw Object.assign(new Error(auth.error), { code: auth.code });
      const preview = await generateSafePreviewFromFile({
        resolvedPath: auth.resolved,
        relPath: auth.relPath,
        displayName: path.basename(auth.resolved),
        size: auth.stat.size,
        classification: auth.classification,
        summaryOnly: auth.summaryOnly,
        manifest: auth.manifest,
        caller,
        page: params.page,
        sheetIndex: params.sheetIndex,
        rowOffset: params.rowOffset,
        rowLimit: params.rowLimit,
        search: params.search,
        watermarkText: formatWatermarkForCaller(caller),
        imagePreviewLoader: async (p) => {
          const img = await readLocalImage(p, { maxEdge: 1600, targetBytes: 900_000, hardMaxBytes: 3_000_000 });
          if (img.ok && img.dataUrl) {
            const match = /^data:([^;]+);base64,(.+)$/.exec(img.dataUrl);
            if (match) return { ok: true, mimeType: match[1], dataBase64: match[2] };
          }
          return { ok: false, error: img.error || "图片安全重编码失败" };
        },
      });
      // 处理期间文件发生变化时重新判定，避免返回过期或刚被升密的内容
      const unchanged = await verifyFileUnchanged(auth.resolved, auth.stat);
      if (!unchanged) {
        throw Object.assign(new Error("文件在生成预览期间发生变化，请重新打开"), { code: "FILE_CHANGED_RETRY" });
      }
      return inspectAndFilterOutgoing(preview, getPolicy(caller));
    },

    async readWorkspaceFile({ workspacePath, filePath }: { workspacePath: string; filePath: string }, caller?: RemoteCallerContext) {
      const auth = await authorizeWorkspaceFile({ workspacePath, filePath, caller });
      if (auth.ok === false) throw Object.assign(new Error(auth.error), { code: auth.code });
      const mimeType = guessMime(auth.resolved);
      const ext = path.extname(auth.resolved).toLowerCase();
      const canDownloadOriginal = Boolean(caller?.effective.allowDownloadOriginal);

      // 兼容旧版手机客户端：默认严禁通过 workspace.readFile 取得 PDF / Office 原件二进制或未经消毒的 HTML
      if (!canDownloadOriginal) {
        if ([".pdf", ".docx", ".xlsx", ".pptx", ".doc", ".xls", ".ppt"].includes(ext) || mimeType === "application/pdf" || mimeType.includes("officedocument")) {
          throw Object.assign(
            new Error("默认不提供原件下载，请升级手机端使用安全分页预览，或在电脑端查看原件"),
            { code: "ORIGINAL_DOWNLOAD_DISABLED" },
          );
        }
        if (mimeType.startsWith("image/") && mimeType !== "image/svg+xml") {
          const img = await readLocalImage(auth.resolved, { maxEdge: 1600, targetBytes: 900_000, hardMaxBytes: 3_000_000 });
          if (img.ok && img.dataUrl) {
            const match = /^data:([^;]+);base64,(.+)$/.exec(img.dataUrl);
            if (match) {
              return {
                path: auth.relPath,
                name: path.basename(auth.resolved),
                size: Buffer.byteLength(match[2], "base64"),
                mimeType: match[1],
                isBinary: true,
                previewOnly: true,
                dataBase64: match[2],
              };
            }
          }
          throw Object.assign(new Error("默认不传输原图，且安全预览图生成失败"), { code: "ORIGINAL_DOWNLOAD_DISABLED" });
        }
        if (auth.stat.size > MAX_REMOTE_FILE_BYTES) {
          throw new Error("文件超过预览上限");
        }
        const buffer = await fs.readFile(auth.resolved);
        const unchanged = await verifyFileUnchanged(auth.resolved, auth.stat);
        if (!unchanged) throw Object.assign(new Error("文件已变化，请重试"), { code: "FILE_CHANGED_RETRY" });
        if (buffer.subarray(0, 8192).includes(0)) {
          throw Object.assign(new Error("默认不传输二进制原件"), { code: "ORIGINAL_DOWNLOAD_DISABLED" });
        }
        let text = buffer.toString("utf8");
        if (ext === ".html" || ext === ".htm" || ext === ".xhtml" || ext === ".svg") {
          text = sanitizeStaticHtmlForPreview(text);
        }
        const filteredText = caller ? inspectAndFilterOutgoing(text, caller.policy) : text;
        return {
          path: auth.relPath,
          name: path.basename(auth.resolved),
          size: Buffer.byteLength(filteredText, "utf8"),
          mimeType,
          isBinary: false,
          previewOnly: true,
          contentText: filteredText,
        };
      }

      if (auth.stat.size > MAX_REMOTE_FILE_BYTES) {
        throw new Error("文件超过 8MB 预览上限");
      }
      const buffer = await fs.readFile(auth.resolved);
      const isBinary = (mimeType.startsWith("image/") && mimeType !== "image/svg+xml")
        || mimeType === "application/pdf"
        || mimeType.startsWith("audio/")
        || mimeType.startsWith("video/")
        || mimeType.includes("officedocument")
        || mimeType === "application/msword"
        || mimeType === "application/vnd.ms-excel"
        || mimeType === "application/vnd.ms-powerpoint"
        || buffer.subarray(0, 8192).includes(0);
      return {
        path: auth.relPath,
        name: path.basename(auth.resolved),
        size: auth.stat.size,
        mimeType,
        isBinary,
        ...(isBinary ? { dataBase64: buffer.toString("base64") } : { contentText: buffer.toString("utf8") }),
      };
    },

    async previewSessionAttachment({ sessionId, messageId, attachmentIndex, page, sheetIndex, rowOffset, rowLimit, search, thumbnail = false }: {
      sessionId: string;
      messageId: string;
      attachmentIndex: number;
      page?: number;
      sheetIndex?: number;
      rowOffset?: number;
      rowLimit?: number;
      search?: string;
      thumbnail?: boolean;
    }, caller?: RemoteCallerContext) {
      if (!Number.isInteger(attachmentIndex) || attachmentIndex < 0) {
        throw new Error("附件索引无效");
      }
      const target = await readSessionById(sessionId);
      if (!target || !isSessionAllowedForCaller(target, caller)) {
        throw Object.assign(new Error("未找到指定会话或无权访问"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const allMessages = Array.isArray(target.messages) ? target.messages : [];
      const message = allMessages.find((m: any, idx: number) => String(m?.id || `msg-${idx}`) === String(messageId));
      if (!message) throw new Error("未找到指定消息");
      const attachments = Array.isArray(message.attachments) ? message.attachments : [];
      const att = attachments[attachmentIndex];
      if (!att) throw new Error("未找到指定附件");
      const filePath = String(att.path || "").trim();
      if (!filePath) throw new Error("附件文件路径为空");
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) throw new Error("附件目标不是文件");

      const name = String(att.name || path.basename(filePath));
      const preview = await generateSafePreviewFromFile({
        resolvedPath: filePath,
        relPath: name,
        displayName: name,
        size: stat.size,
        classification: "internal",
        summaryOnly: false,
        manifest: {},
        caller,
        page,
        sheetIndex,
        rowOffset,
        rowLimit,
        search,
        watermarkText: formatWatermarkForCaller(caller),
        imagePreviewLoader: async (p) => {
          const opts = thumbnail
            ? { maxEdge: 480, targetBytes: 90_000, hardMaxBytes: 350_000 }
            : { maxEdge: 1600, targetBytes: 900_000, hardMaxBytes: 3_000_000 };
          const img = await readLocalImage(p, opts);
          if (img.ok && img.dataUrl) {
            const match = /^data:([^;]+);base64,(.+)$/.exec(img.dataUrl);
            if (match) return { ok: true, mimeType: match[1], dataBase64: match[2] };
          }
          return { ok: false, error: img.error || "图片预览生成失败" };
        },
      });
      return inspectAndFilterOutgoing(preview, getPolicy(caller));
    },

    async readSessionAttachment({ sessionId, messageId, attachmentIndex, thumbnail = true }: {
      sessionId: string;
      messageId: string;
      attachmentIndex: number;
      thumbnail?: boolean;
    }, caller?: RemoteCallerContext) {
      if (!Number.isInteger(attachmentIndex) || attachmentIndex < 0) {
        throw new Error("附件索引无效");
      }
      const target = await readSessionById(sessionId);
      if (!target || !isSessionAllowedForCaller(target, caller)) {
        throw Object.assign(new Error("未找到指定会话或无权访问"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const allMessages = Array.isArray(target.messages) ? target.messages : [];
      const message = allMessages.find((m: any, idx: number) => String(m?.id || `msg-${idx}`) === String(messageId));
      if (!message) throw new Error("未找到指定消息");
      const attachments = Array.isArray(message.attachments) ? message.attachments : [];
      const att = attachments[attachmentIndex];
      if (!att) throw new Error("未找到指定附件");
      const filePath = String(att.path || "").trim();
      if (!filePath) throw new Error("附件文件路径为空");
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) throw new Error("附件目标不是文件");

      const name = String(att.name || path.basename(filePath));
      const fallbackMime = String(att.mimeType || guessMime(filePath));

      if (isAttachmentImage(att)) {
        const imgOptions = thumbnail
          ? { maxEdge: 480, targetBytes: 90_000, hardMaxBytes: 350_000 }
          : { maxEdge: 1600, targetBytes: 900_000, hardMaxBytes: 3_000_000 };
        const img = await readLocalImage(filePath, imgOptions);
        if (img.ok && img.dataUrl) {
          const match = /^data:([^;]+);base64,(.+)$/.exec(img.dataUrl);
          if (match) {
            const mimeType = match[1];
            const dataBase64 = match[2];
            return {
              name,
              mimeType,
              size: Buffer.byteLength(dataBase64, "base64"),
              dataBase64,
              previewOnly: true,
            };
          }
        }
        throw new Error(img.error || "图片安全预览生成失败，已阻止传输原图");
      }

      if (!caller?.effective.allowDownloadOriginal) {
        const ext = path.extname(name).toLowerCase();
        if ([".pdf", ".docx", ".xlsx", ".pptx", ".doc", ".xls", ".ppt"].includes(ext)) {
          throw Object.assign(
            new Error("默认不提供附件原件下载，请升级手机端使用安全分页预览"),
            { code: "ORIGINAL_DOWNLOAD_DISABLED" },
          );
        }
      }

      if (stat.size > MAX_REMOTE_FILE_BYTES) {
        throw new Error("文件超过 8MB 预览上限");
      }
      const buffer = await fs.readFile(filePath);
      return {
        name,
        mimeType: fallbackMime,
        size: buffer.length,
        dataBase64: buffer.toString("base64"),
      };
    },

    requestFileExport: (params: any, caller?: RemoteCallerContext) => {
      if (!caller) throw new Error("缺少调用方身份");
      return exportStore.requestExport(params, caller);
    },
    approveFileExport: async (params: any, caller?: RemoteCallerContext) => {
      const trusted = Boolean(caller?.policy.approvalAuthority?.trusted && params?.trustedAuthority === true);
      return exportStore.approveExport({
        requestId: String(params?.requestId || ""),
        approved: Boolean(params?.approved),
        approverSub: String(params?.approverSub || caller?.userSub || ""),
        trustedAuthority: trusted,
      });
    },
    downloadApprovedExport: (params: any, caller?: RemoteCallerContext) => {
      if (!caller) throw new Error("缺少调用方身份");
      return exportStore.consumeApprovedExport(params, caller);
    },
  };
  return handlers;
}
