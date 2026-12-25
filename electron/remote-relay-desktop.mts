// 桌面版远程中继适配器：把 Electron 主进程的会话、代理执行、收件箱与工作区文件能力
// 收敛适配给 ctx.remoteRelay（12 个 RPC 指令），避免把大量胶水代码堆进 main.mts。
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_REMOTE_FILE_BYTES } from "./remote-relay.mts";
import { readLocalImageForModel } from "./local-image.mts";
import { resolveModelContextLimit } from "./model-context.ts";
import { settingsForSession } from "./session-model.mts";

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
    ".json": "application/json",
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
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
    ".csv": "text/csv",
    ".sql": "text/sql",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".pdf": "application/pdf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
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

  function collectLivePendingItems(sessionTitleMap: Map<string, string>) {
    const items: any[] = [];
    for (const [sessionId, agentState] of activeAgents.entries()) {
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

  function formatSessionDetail(session: any) {
    const id = String(session?.id || "");
    const agentState = activeAgents.get(id);
    const pendingMeta = agentState?.pendingMeta instanceof Map ? [...agentState.pendingMeta.values()] : [];
    const pendingApprovals = pendingMeta
      .filter((m: any) => m?.kind === "approval")
      .map((m: any) => m.payload);
    const pendingQuestions = pendingMeta
      .filter((m: any) => m?.kind === "question")
      .map((m: any) => m.payload);
    const allMessages = Array.isArray(session?.messages) ? session.messages : [];
    const startIndex = Math.max(0, allMessages.length - 80);
    const messages = allMessages.slice(startIndex).map((m: any, offset: number) => {
      const msgId = String(m?.id || `msg-${startIndex + offset}`);
      const activities = Array.isArray(m?.activities) ? m.activities : [];
      const changes = Array.isArray(m?.changes) ? m.changes : [];
      const attachments = Array.isArray(m?.attachments) ? m.attachments : [];
      return {
        id: msgId,
        role: String(m?.role || "assistant"),
        text: extractMessageText(m),
        createdAt: String(m?.createdAt || new Date().toISOString()),
        runId: m?.runId ? String(m.runId) : undefined,
        reasoning: m?.reasoning ? String(m.reasoning).slice(0, 6000) : undefined,
        totalActivities: activities.length,
        activities: activities.slice(-60).map((a: any) => ({
          id: String(a?.id || crypto.randomUUID()),
          kind: String(a?.kind || "activity"),
          title: String(a?.title || ""),
          detail: a?.detail ? String(a.detail).slice(0, 400) : undefined,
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
      title: String(session?.title || "新任务"),
      workspacePath: String(session?.workspacePath || ""),
      updatedAt: String(session?.updatedAt || session?.createdAt || new Date().toISOString()),
      running: isSessionBusy(id),
      ...(agentState?.runId ? { activeRunId: String(agentState.runId) } : {}),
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

  return {
    async getHostInfo() {
      const [settings, rawSessions, pinned, rawActiveId] = await Promise.all([
        readSettings().catch(() => ({})),
        readAllSessions().catch(() => []),
        readPinnedWorkspaces().catch(() => []),
        Promise.resolve(ctx.sessions.getActiveId?.()).catch(() => ""),
      ]);
      const sessions = (Array.isArray(rawSessions) ? rawSessions : []).filter((s: any) => s?.archived !== true);
      const wsMap = new Map<string, { path: string; name: string; pinned: boolean; sessionCount: number; latestAt: string }>();

      for (const p of pinned) {
        const clean = String(p || "").trim();
        if (!clean || wsMap.has(clean)) continue;
        wsMap.set(clean, { path: clean, name: path.basename(clean) || clean, pinned: true, sessionCount: 0, latestAt: "" });
      }
      for (const s of sessions) {
        const clean = String(s?.workspacePath || "").trim();
        if (!clean) continue;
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

      return {
        hostId: String(ctx.remoteRelay?.getState?.()?.hostId || ""),
        hostName: String(settings?.remoteRelay?.hostName || "").trim() || os.hostname() || "DYWorker 桌面端",
        platform: process.platform,
        appVersion,
        model: String(settings?.model || ""),
        approvalMode: String(settings?.approvalMode || "reviewer"),
        workspaces,
        activeSessionId: typeof rawActiveId === "string" ? rawActiveId : "",
        runningSessionIds,
      };
    },

    async listSessions() {
      const sessions = await readAllSessions();
      return (Array.isArray(sessions) ? sessions : [])
        .filter((s: any) => s?.archived !== true)
        .sort((a: any, b: any) => String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || "")))
        .slice(0, 80)
        .map(summarizeSession);
    },

    async getSession(sessionId: string) {
      const target = await readSessionById(sessionId);
      if (!target) return null;
      return formatSessionDetail(target);
    },

    async createSession({ workspacePath, title }: { workspacePath: string; title?: string }) {
      const now = new Date().toISOString();
      const session = {
        id: crypto.randomUUID(),
        title: title?.trim() || "新任务",
        workspacePath: String(workspacePath).trim(),
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      await ctx.sessions.upsert(session);
      broadcastSessionsUpdated(session.id);
      ctx.remoteRelay?.notifySessionsUpdated(session.id);
      return formatSessionDetail(session);
    },

    async sendAgentPrompt({ sessionId, prompt, attachments = [] }: {
      sessionId: string;
      prompt: string;
      attachments?: Array<{ name: string; mimeType: string; dataBase64: string }>;
    }) {
      await ctx.sessions.flush?.().catch(() => {});
      if (isSessionBusy(sessionId)) {
        throw new Error("该任务正在电脑端执行，请等待完成或先点击停止");
      }
      let session = await readSessionById(sessionId);
      if (!session) throw new Error("未找到指定会话");

      // 把手机发来的图片/文件附件落盘到 userData/attachments/mobile/
      const savedAttachments: any[] = [];
      if (attachments.length > 0) {
        const attachDir = path.join(userDataDir, "attachments", "mobile");
        await fs.mkdir(attachDir, { recursive: true });
        for (const att of attachments.slice(0, 5)) {
          const data = Buffer.from(String(att.dataBase64 || ""), "base64");
          if (!data.length || data.length > MAX_REMOTE_FILE_BYTES) continue;
          const fileName = `${Date.now()}-${crypto.randomUUID().slice(0, 6)}-${sanitizeFileName(att.name)}`;
          const fullPath = path.join(attachDir, fileName);
          await fs.writeFile(fullPath, data);
          const mimeType = String(att.mimeType || guessMime(fullPath));
          const isImage = mimeType.startsWith("image/");
          const isVoice = mimeType.startsWith("audio/") || path.extname(fullPath).toLowerCase() === ".silk";
          savedAttachments.push({
            id: crypto.randomUUID(),
            name: String(att.name || fileName),
            path: fullPath,
            size: data.length,
            mimeType,
            isImage,
            isVoice,
            kind: isImage ? "image" : "file",
          });
        }
      }
      if (attachments.length > 0 && savedAttachments.length === 0 && !prompt) {
        throw new Error("附件无效或超过 8MB 大小上限，未能发送");
      }

      const runId = crypto.randomUUID();
      const now = new Date().toISOString();
      // 与桌面端 ChatMessage 契约保持一致：正文字段使用 content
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

      const baseSettings = await readSettings();
      const sessionSettings = settingsForSession(baseSettings || {}, session);
      const win = getMainWindow();
      const sender = win && !win.isDestroyed() ? win.webContents : null;

      // 异步启动代理执行，立即把 runId 返回给 iOS 端，后续进度经 agent.event 实时流式推送
      void executeAgentRun({
        sender,
        payload: {
          remoteRun: true,
          settings: sessionSettings,
          runtime: session.runtime,
          demoMode: false,
          sessionId,
          runId,
          workspacePath: session.workspacePath,
          contextLimit: resolveModelContextLimit({
            model: sessionSettings?.model,
            endpoint: sessionSettings?.endpoint,
            overrides: sessionSettings?.contextLimitOverrides,
          }),
          workingContext: session.workingContext,
          goal: session.goal,
          messages: session.messages,
          approvalMode: sessionSettings?.approvalMode,
          creationMode: Boolean(session.creationMode),
        },
      }).then(async (res: any) => {
        if (res?.ok === false) {
          const reason = String(res.error || "电脑端任务启动失败");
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
          // 防止桌面渲染端已写入同一 runId 的回复导致重复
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
        const reason = err instanceof Error ? err.message : String(err);
        console.warn("[remote-relay] executeAgentRun threw:", reason);
        ctx.remoteRelay?.emitAgentEvent(sessionId, runId, {
          type: "agent-finished",
          result: { status: "error", finalText: "", reason },
        });
      });

      return { ok: true, runId };
    },

    async cancelAgent({ sessionId, runId }: { sessionId: string; runId?: string }) {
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

    async resolveApproval({ sessionId, actionId, approved }: { sessionId: string; actionId: string; approved: boolean }) {
      const agentState = activeAgents.get(sessionId);
      const resolve = agentState?.pending?.get(actionId);
      if (!resolve) return { ok: false, error: "该审批已处理或已失效" };
      agentState.pending.delete(actionId);
      agentState.pendingMeta?.delete?.(actionId);
      resolve(Boolean(approved));
      // 通知桌面窗口与手机端双端同步消掉审批卡
      const event = { type: "approval-withdrawn", actionId };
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
      return { ok: true };
    },

    async resolveQuestion({ sessionId, requestId, answer }: { sessionId: string; requestId: string; answer: string }) {
      const agentState = activeAgents.get(sessionId);
      const key = `q:${requestId}`;
      const resolve = agentState?.pending?.get(key);
      if (!resolve) return { ok: false, error: "该提问已处理或已失效" };
      agentState.pending.delete(key);
      agentState.pendingMeta?.delete?.(key);
      resolve({ ok: true, answer: String(answer || "") });
      const event = { type: "question-withdrawn", requestId };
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
      return { ok: true };
    },

    async listInbox() {
      const [sessions, storedItems] = await Promise.all([
        readAllSessions().catch(() => []),
        ctx.inbox.list().catch(() => []),
      ]);
      const sessionTitleMap = new Map<string, string>();
      for (const s of Array.isArray(sessions) ? sessions : []) {
        if (s?.id) sessionTitleMap.set(String(s.id), String(s.title || "未命名任务"));
      }
      const liveItems = collectLivePendingItems(sessionTitleMap);
      const normalizedStored = (Array.isArray(storedItems) ? storedItems : []).map((item: any) => ({
        ...item,
        source: "inbox",
        sessionTitle: item?.sessionId ? sessionTitleMap.get(String(item.sessionId)) : undefined,
      }));
      return [...liveItems, ...normalizedStored];
    },

    async resolveInbox({ id, approved, answer }: { id: string; approved?: boolean; answer?: string }) {
      const rawId = String(id || "");
      if (rawId.startsWith("live:approval:")) {
        const rest = rawId.slice("live:approval:".length);
        const sep = rest.indexOf(":");
        if (sep > 0) {
          const sessionId = rest.slice(0, sep);
          const actionId = rest.slice(sep + 1);
          return this.resolveApproval({ sessionId, actionId, approved: Boolean(approved) });
        }
        return { ok: false, error: "实时审批标识无效" };
      }
      if (rawId.startsWith("live:question:")) {
        const rest = rawId.slice("live:question:".length);
        const sep = rest.indexOf(":");
        if (sep > 0) {
          const sessionId = rest.slice(0, sep);
          const requestId = rest.slice(sep + 1);
          return this.resolveQuestion({ sessionId, requestId, answer: String(answer || "") });
        }
        return { ok: false, error: "实时提问标识无效" };
      }
      const item = await ctx.inbox.resolve(rawId, {
        ...(approved !== undefined ? { approved: Boolean(approved) } : {}),
        ...(answer !== undefined ? { answer: String(answer) } : {}),
      });
      broadcastInboxChanged();
      return { ok: Boolean(item), ...(item ? { item } : {}) };
    },

    async listWorkspaceFiles({ workspacePath, relativePath = "" }: { workspacePath: string; relativePath?: string }) {
      const root = await fs.realpath(workspacePath);
      const candidate = path.resolve(root, relativePath || ".");
      const resolved = await fs.realpath(candidate);
      if (!isInsideRoot(root, resolved)) throw new Error("目录超出工作区范围");
      const dirents = await fs.readdir(resolved, { withFileTypes: true });
      const ignored = new Set([".git", "node_modules", ".DS_Store"]);
      const entries: any[] = [];
      for (const entry of dirents) {
        if (ignored.has(entry.name)) continue;
        const full = path.join(resolved, entry.name);
        try {
          const stat = await fs.stat(full);
          entries.push({
            name: entry.name,
            path: path.relative(root, full),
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

    async readWorkspaceFile({ workspacePath, filePath }: { workspacePath: string; filePath: string }) {
      const root = await fs.realpath(workspacePath);
      const candidate = path.resolve(root, filePath);
      const resolved = await fs.realpath(candidate);
      if (!isInsideRoot(root, resolved)) throw new Error("文件超出工作区范围");
      const stat = await fs.stat(resolved);
      if (!stat.isFile()) throw new Error("目标不是文件");
      if (stat.size > MAX_REMOTE_FILE_BYTES) {
        throw new Error("文件超过 8MB 预览上限");
      }
      const buffer = await fs.readFile(resolved);
      const mimeType = guessMime(resolved);
      const isBinary = mimeType.startsWith("image/")
        || mimeType === "application/pdf"
        || mimeType.includes("officedocument")
        || mimeType === "application/msword"
        || mimeType === "application/vnd.ms-excel"
        || mimeType === "application/vnd.ms-powerpoint"
        || buffer.subarray(0, 8192).includes(0);
      return {
        path: path.relative(root, resolved),
        name: path.basename(resolved),
        size: stat.size,
        mimeType,
        isBinary,
        ...(isBinary ? { dataBase64: buffer.toString("base64") } : { contentText: buffer.toString("utf8") }),
      };
    },

    async readSessionAttachment({ sessionId, messageId, attachmentIndex, thumbnail = true }: {
      sessionId: string;
      messageId: string;
      attachmentIndex: number;
      thumbnail?: boolean;
    }) {
      if (!Number.isInteger(attachmentIndex) || attachmentIndex < 0) {
        throw new Error("附件索引无效");
      }
      const target = await readSessionById(sessionId);
      if (!target) throw new Error("未找到指定会话");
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
          : { maxEdge: 2048, targetBytes: 1_200_000, hardMaxBytes: 4_000_000 };
        const img = await readLocalImageForModel(filePath, imgOptions);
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
            };
          }
        }
        if (stat.size <= MAX_REMOTE_FILE_BYTES) {
          const buffer = await fs.readFile(filePath);
          return {
            name,
            mimeType: fallbackMime,
            size: buffer.length,
            dataBase64: buffer.toString("base64"),
          };
        }
        throw new Error(img.error || "图片读取失败或超过预览上限");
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
  };
}
