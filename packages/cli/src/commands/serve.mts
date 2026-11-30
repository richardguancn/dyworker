import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import { isSafePublicUrl } from "../../../../electron/agent/web-tools.mts";
import { isLoopbackHostname } from "../../../../electron/browser-cdp-external.mts";
import { createChannelManager, MAX_MEDIA_BYTES } from "../../../../electron/channels/manager.mts";
import {
  CHANNEL_MEDIA_EXTENSIONS,
  channelMediaToolDefinitions,
  mediaKindForExtension,
  verifyChannelMediaPath,
} from "../../../../electron/channels/media-tools.mts";
import { formatChannelApproval } from "../../../../electron/channels/shared.mts";
import { findSensitiveReference } from "../../../../electron/host/plugins/sensitive-path-guard.mts";
import { UNATTENDED_PENDING_TIMEOUT_MS } from "../../../../electron/host/services/inbox.mts";
import { readLocalImageForModel } from "../../../../electron/local-image.mts";
import { restoredConversation } from "../../../../electron/session-archive.mts";
import { bindSessionModel, settingsForSession } from "../../../../electron/session-model.mts";
import { normalizeApprovalMode, unattendedApprovalMode, wakeApprovalMode } from "../../../../electron/settings.mts";
import { taskResultText } from "../../../../electron/task-result.mts";
import { EXIT_CODES, type ParsedCliArgs } from "../args.mts";
import type { HeadlessHost } from "../headless-host.mts";
import {
  expandAtFileReferences,
  extractJsonFromText,
  matchSkillByName,
  resolveOrCreateSession,
  validateAgainstJsonSchema,
} from "../session-runner.mts";

const MAX_RETAINED_RUNS = 200;

function httpError(statusCode: number, message: string): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

async function readJsonBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.length;
    if (total > 4 * 1024 * 1024) {
      throw httpError(413, "请求体过大（上限 4MB）");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw httpError(400, "请求体不是合法 JSON");
  }
}

interface RunRecord {
  runId: string;
  sessionId: string;
  workspacePath: string;
  prompt: string;
  status: "queued" | "running" | "done" | "sleeping" | "paused" | "cancelled" | "error";
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  finalText?: string;
  error?: string;
  changes?: any[];
  webhookUrl?: string;
  webhookSecret?: string;
  events: any[];
  subscribers: Set<(event: any) => void>;
  abortController: AbortController;
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);

function applyCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse, corsOrigin: string) {
  const reqOrigin = String(req.headers.origin || "").trim();
  if (corsOrigin === "*") {
    res.setHeader("Access-Control-Allow-Origin", "*");
  } else if (corsOrigin) {
    const allowed = corsOrigin.split(",").map((s) => s.trim()).filter(Boolean);
    if (reqOrigin && allowed.includes(reqOrigin)) {
      res.setHeader("Access-Control-Allow-Origin", reqOrigin);
      res.setHeader("Vary", "Origin");
    } else if (allowed.length === 1) {
      res.setHeader("Access-Control-Allow-Origin", allowed[0]);
    }
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
}

function sendJson(res: http.ServerResponse, statusCode: number, body: any, req?: http.IncomingMessage, corsOrigin = "*") {
  if (req) applyCorsHeaders(req, res, corsOrigin);
  const encoded = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(encoded);
}

function writeSseEvent(res: http.ServerResponse, eventName: string, data: any) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${eventName}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

export function validateWebhookUrl(raw: unknown, allowPrivateWebhooks = false): string | undefined {
  const text = String(raw || "").trim();
  if (!text) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("webhookUrl 格式无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("webhookUrl 仅支持 http:// 或 https:// 协议");
  }
  if (url.username || url.password) {
    throw new Error("webhookUrl 不能包含账号或口令");
  }
  if (!allowPrivateWebhooks) {
    const safeCheck = isSafePublicUrl(text);
    if (!safeCheck.ok) {
      throw new Error(safeCheck.error || "webhookUrl 不允许指向本机或内网地址");
    }
  }
  return url.toString();
}

export async function buildChannelUserContent(text: string, media: any[]): Promise<{ promptText: string; content: any }> {
  const rawText = String(text || "").trim();
  const imageParts: any[] = [];
  const attachmentNotes: string[] = [];

  for (const item of Array.isArray(media) ? media : []) {
    if (!item || typeof item !== "object") continue;
    const filePath = String(item.filePath || "").trim();
    const fileName = String(item.fileName || (filePath ? path.basename(filePath) : "") || "").trim();
    const ext = filePath ? path.extname(filePath).toLowerCase() : "";
    const isImage = item.kind === "image" || (ext && IMAGE_EXTS.has(ext));
    if (isImage && filePath) {
      const imgRes = await readLocalImageForModel(filePath).catch(() => null);
      if (imgRes?.ok && imgRes.dataUrl) {
        imageParts.push({ type: "image_url", image_url: { url: imgRes.dataUrl } });
        continue;
      }
    }
    if (fileName || filePath) {
      attachmentNotes.push(`[收到附件：${fileName || path.basename(filePath)}${filePath ? ` (${filePath})` : ""}]`);
    }
  }

  const promptText = [rawText, ...attachmentNotes].filter(Boolean).join("\n");
  if (!imageParts.length) {
    return { promptText, content: promptText };
  }
  return {
    promptText,
    content: [{ type: "text", text: promptText || "请查看附带的图片。" }, ...imageParts],
  };
}

export function createChannelExtraToolRouter(params: {
  host: HeadlessHost;
  settings: any;
  workspacePath: string;
  sessionId: string;
  runId: string;
  signal: AbortSignal;
  channel: string;
  channelUserId: string;
  pendingMedia: any[];
}) {
  const baseRouter = params.host.createExtraToolRouter(params.settings, params.workspacePath, {
    sessionId: params.sessionId,
    runId: params.runId,
    signal: params.signal,
    channel: params.channel,
    channelUserId: params.channelUserId,
  });

  const route: any = async (toolName: string, toolArgs: any, toolContext: any = {}) => {
    if (toolName === "send_media") {
      const rawPath = String(toolArgs?.path || "").trim();
      const verified = await verifyChannelMediaPath(params.workspacePath, rawPath);
      if (!verified.ok) return { ok: false, result: verified.error };
      const stat = await fs.stat(verified.path).catch(() => null);
      if (!stat || !stat.isFile()) return { ok: false, result: `文件不存在：${rawPath}` };
      const ext = path.extname(verified.path).toLowerCase();
      if (!CHANNEL_MEDIA_EXTENSIONS.has(ext)) {
        return { ok: false, result: `不支持发送 ${ext || "无扩展名"} 文件` };
      }
      if (stat.size > MAX_MEDIA_BYTES) return { ok: false, result: "文件超过 50 MB，不能发送" };
      const fileName = path.basename(verified.path);
      params.pendingMedia.push({
        kind: mediaKindForExtension(ext),
        filePath: verified.path,
        fileName,
        ...(String(toolArgs?.caption || "").trim() ? { caption: String(toolArgs.caption).trim() } : {}),
      });
      return { ok: true, result: `已登记发送：${fileName}` };
    }
    return baseRouter(toolName, toolArgs, toolContext);
  };

  route.setExecutionContext = (nextCtx: any) => baseRouter.setExecutionContext?.(nextCtx);
  route.hasPendingHumanHandoff = () => Boolean(baseRouter.hasPendingHumanHandoff?.());
  route.setExecutionResult = (res: any) => baseRouter.setExecutionResult?.(res);
  route.dispose = async () => baseRouter.dispose?.();
  return route;
}

async function resolveSafeApiFilePath(
  workspacePath: string,
  addDirs: string[] | undefined,
  rawPath: string,
): Promise<string> {
  const roots = [workspacePath, ...(Array.isArray(addDirs) ? addDirs : [])]
    .map((d) => String(d || "").trim())
    .filter(Boolean)
    .map((d) => path.resolve(workspacePath, d));
  const realRoots = await Promise.all(roots.map((r) => fs.realpath(r).catch(() => r)));
  const resolved = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(workspacePath, rawPath);
  const realTarget = await fs.realpath(resolved).catch(() => resolved);

  const insideAllowed = realRoots.some((root) => {
    const rel = path.relative(root, realTarget);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  });
  if (!insideAllowed) {
    throw new Error(`文件路径越出允许的工作区范围：${rawPath}`);
  }
  const sensitiveHit = findSensitiveReference({ path: realTarget }, "read_file");
  if (sensitiveHit) {
    throw new Error(`拒绝读取敏感文件（${sensitiveHit.label}）：${rawPath}`);
  }
  return realTarget;
}

function serializeRunSummary(r: RunRecord) {
  return {
    runId: r.runId,
    sessionId: r.sessionId,
    workspacePath: r.workspacePath,
    prompt: r.prompt,
    status: r.status,
    createdAt: r.createdAt,
    ...(r.startedAt ? { startedAt: r.startedAt } : {}),
    ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}),
    ...(r.finalText !== undefined ? { finalText: r.finalText } : {}),
    ...(r.changes ? { changes: r.changes } : {}),
    ...(r.error ? { error: r.error } : {}),
  };
}

export interface ServeAppOptions {
  host: HeadlessHost;
  defaultWorkspacePath: string;
  listenHost?: string;
  port?: number;
  token?: string;
  allowInsecureNoAuth?: boolean;
  allowPrivateWebhooks?: boolean;
  webhookSecret?: string;
  corsOrigin?: string;
  enableScheduler?: boolean;
  enableChannels?: boolean;
  maxRetainedRuns?: number;
  fetchImpl?: typeof fetch;
  webhookFetchImpl?: typeof fetch;
  stderr?: NodeJS.WritableStream;
}

export async function createServeApp(options: ServeAppOptions) {
  const stderr = options.stderr || process.stderr;
  const listenHost = String(options.listenHost || "127.0.0.1").trim();
  const port = options.port ?? 4318;
  const token = String(options.token || "").trim();
  const corsOrigin = String(options.corsOrigin ?? "*").trim() || "*";
  const allowPrivateWebhooks = Boolean(options.allowPrivateWebhooks);
  const defaultWebhookSecret = String(options.webhookSecret || "").trim();
  const maxRetainedRuns = Math.max(1, options.maxRetainedRuns ?? MAX_RETAINED_RUNS);
  const webhookFetch = options.webhookFetchImpl || fetch;

  if (!isLoopbackHostname(listenHost) && !token && !options.allowInsecureNoAuth) {
    throw new Error(
      `安全限制：监听非回环地址（${listenHost}）必须通过 --token 或 DYWORKER_SERVE_TOKEN 配置访问令牌；如确需无鉴权启动请加 --allow-insecure-no-auth`,
    );
  }

  const { ctx } = options.host;
  const runs = new Map<string, RunRecord>();
  const runsStoreFile = path.join(options.host.userDataDir, "cli-serve-runs.json");
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let persistChain = Promise.resolve();

  // 启动恢复已持久化任务记录（未完成状态在重启后统一标为 interrupted）
  try {
    const raw = await fs.readFile(runsStoreFile, "utf8");
    const saved = JSON.parse(raw);
    if (Array.isArray(saved)) {
      for (const item of saved.slice(-maxRetainedRuns)) {
        if (!item?.runId) continue;
        const terminal = ["done", "sleeping", "paused", "cancelled", "error"].includes(item.status);
        runs.set(String(item.runId), {
          runId: String(item.runId),
          sessionId: String(item.sessionId || ""),
          workspacePath: String(item.workspacePath || options.defaultWorkspacePath),
          prompt: String(item.prompt || ""),
          status: terminal ? item.status : "error",
          createdAt: String(item.createdAt || new Date().toISOString()),
          ...(item.startedAt ? { startedAt: item.startedAt } : {}),
          ...(item.finishedAt ? { finishedAt: item.finishedAt } : {}),
          ...(item.finalText !== undefined ? { finalText: item.finalText } : {}),
          ...(item.changes ? { changes: item.changes } : {}),
          ...(terminal ? (item.error ? { error: item.error } : {}) : { error: "服务重启，任务已中断" }),
          events: [],
          subscribers: new Set(),
          abortController: new AbortController(),
        });
      }
    }
  } catch {
    // 首次启动无历史记录时忽略
  }

  function evictOldRuns() {
    if (runs.size <= maxRetainedRuns) return;
    for (const [id, r] of runs) {
      if (runs.size <= maxRetainedRuns) break;
      if (r.status === "running" || r.status === "queued") continue;
      runs.delete(id);
    }
  }

  async function flushRunsStore() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    evictOldRuns();
    const list = [...runs.values()].slice(-maxRetainedRuns).map(serializeRunSummary);
    persistChain = persistChain.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(runsStoreFile), { recursive: true });
      const temp = `${runsStoreFile}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(temp, JSON.stringify(list, null, 2), "utf8");
      await fs.rename(temp, runsStoreFile);
    });
    await persistChain;
  }

  function schedulePersistRuns() {
    evictOldRuns();
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void flushRunsStore().catch(() => {});
    }, 300);
    persistTimer.unref?.();
  }

  async function deliverWebhook(webhookUrl: string | undefined, event: string, payload: any, secret?: string) {
    if (!webhookUrl) return;
    const body = JSON.stringify({ event, timestamp: new Date().toISOString(), ...payload });
    const signingSecret = String(secret || defaultWebhookSecret || "").trim();
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (signingSecret) {
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = crypto.createHmac("sha256", signingSecret).update(`${ts}.${body}`).digest("hex");
      headers["X-DYWorker-Timestamp"] = ts;
      headers["X-DYWorker-Signature"] = `sha256=${sig}`;
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      timer.unref?.();
      try {
        const res = await webhookFetch(webhookUrl, {
          method: "POST",
          headers,
          body,
          redirect: "error",
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (res.ok) return;
      } catch {
        clearTimeout(timer);
      }
      if (attempt === 0) await new Promise((r) => setTimeout(r, 200));
    }
  }

  // 工作区并发串行锁：同一规范化路径下的任务顺序执行，不同工作区互不阻塞
  const workspaceQueues = new Map<string, Promise<void>>();
  let shuttingDown = false;
  let channelManager: any = null;

  const enqueueForWorkspace = (workspacePath: string, task: () => Promise<void>) => {
    const key = path.resolve(workspacePath);
    const prev = workspaceQueues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    const tracked = next.finally(() => {
      if (workspaceQueues.get(key) === tracked) {
        workspaceQueues.delete(key);
      }
    });
    workspaceQueues.set(key, tracked);
    return tracked;
  };

  const publishRunEvent = (record: RunRecord, eventName: string, payload: any) => {
    const packet = { event: eventName, data: payload, time: new Date().toISOString() };
    record.events.push(packet);
    if (record.events.length > 500) record.events.shift();
    for (const listener of record.subscribers) {
      listener(packet);
    }
  };

  const executeRunRecord = async (
    record: RunRecord,
    params: {
      skillName?: string;
      approvalMode?: string;
      model?: string;
      runtime?: "native" | "dsh";
      session: any;
      images?: string[];
      addDirs?: string[];
      allowedTools?: string[];
      disallowedTools?: string[];
      outputSchema?: any;
      goal?: boolean;
      maxTurns?: number;
      reasoningEffort?: string;
      systemInstruction?: string;
      conversationOverride?: any[];
      userContentOverride?: any;
    },
  ) => {
    await enqueueForWorkspace(record.workspacePath, async () => {
      if (shuttingDown || record.abortController.signal.aborted) {
        record.status = "cancelled";
        record.finishedAt = new Date().toISOString();
        schedulePersistRuns();
        publishRunEvent(record, "finished", { runId: record.runId, status: "cancelled" });
        void deliverWebhook(record.webhookUrl, "run.finished", serializeRunSummary(record), record.webhookSecret);
        return;
      }

      record.status = "running";
      record.startedAt = new Date().toISOString();
      schedulePersistRuns();
      publishRunEvent(record, "status", { runId: record.runId, status: "running", sessionId: record.sessionId });

      const config = await options.host.refreshConfig();
      const baseSettings = config.settings;
      const sessionSettings = settingsForSession(baseSettings, params.session);
      const effectiveSettings = {
        ...sessionSettings,
        ...(baseSettings.endpoint ? { endpoint: baseSettings.endpoint } : {}),
        ...(params.model ? { model: params.model } : baseSettings.model ? { model: baseSettings.model } : {}),
        ...(baseSettings.apiKey ? { apiKey: baseSettings.apiKey } : {}),
        ...(params.reasoningEffort ? { reasoningEffort: params.reasoningEffort } : {}),
      };

      if (!effectiveSettings.endpoint || !effectiveSettings.model) {
        record.status = "error";
        record.error = "未配置模型地址或模型名称";
        record.finishedAt = new Date().toISOString();
        schedulePersistRuns();
        publishRunEvent(record, "finished", { runId: record.runId, status: "error", error: record.error });
        void deliverWebhook(record.webhookUrl, "run.finished", serializeRunSummary(record), record.webhookSecret);
        return;
      }

      let composedPrompt = await expandAtFileReferences(record.prompt, record.workspacePath);
      if (params.skillName) {
        const skill = await matchSkillByName(ctx, record.workspacePath, params.skillName);
        if (!skill) {
          record.status = "error";
          record.error = `未找到技能：${params.skillName}`;
          record.finishedAt = new Date().toISOString();
          schedulePersistRuns();
          publishRunEvent(record, "finished", { runId: record.runId, status: "error", error: record.error });
          void deliverWebhook(record.webhookUrl, "run.finished", serializeRunSummary(record), record.webhookSecret);
          return;
        }
        composedPrompt = `【指定工作模板：${skill.name}】\n${skill.instructions}\n\n【任务目标】\n${composedPrompt}`;
      }
      if (params.systemInstruction) {
        composedPrompt = `【系统指令】\n${params.systemInstruction}\n\n【用户消息】\n${composedPrompt}`;
      }

      let parsedSchema: any = null;
      if (params.outputSchema) {
        try {
          if (typeof params.outputSchema === "string") {
            const schemaPath = await resolveSafeApiFilePath(
              record.workspacePath,
              params.addDirs,
              params.outputSchema,
            );
            parsedSchema = JSON.parse(await fs.readFile(schemaPath, "utf8"));
          } else if (typeof params.outputSchema === "object") {
            parsedSchema = params.outputSchema;
          }
          if (parsedSchema) {
            composedPrompt = `${composedPrompt}\n\n【输出格式要求】\n最终交付正文必须严格为合法 JSON（不要附加解释文字），且符合以下 JSON Schema：\n${JSON.stringify(parsedSchema, null, 2)}`;
          }
        } catch (err: any) {
          record.status = "error";
          record.error = `无法加载 outputSchema：${err instanceof Error ? err.message : String(err)}`;
          record.finishedAt = new Date().toISOString();
          schedulePersistRuns();
          publishRunEvent(record, "finished", { runId: record.runId, status: "error", error: record.error });
          void deliverWebhook(record.webhookUrl, "run.finished", serializeRunSummary(record), record.webhookSecret);
          return;
        }
      }

      const imageParts: any[] = [];
      for (const imgInput of params.images || []) {
        const rawImg = String(imgInput || "").trim();
        if (!rawImg) continue;
        if (rawImg.startsWith("data:image/")) {
          imageParts.push({ type: "image_url", image_url: { url: rawImg } });
          continue;
        }
        let resolvedImg = "";
        try {
          resolvedImg = await resolveSafeApiFilePath(record.workspacePath, params.addDirs, rawImg);
        } catch (err: any) {
          record.status = "error";
          record.error = `无法读取图片 ${imgInput}：${err instanceof Error ? err.message : String(err)}`;
          record.finishedAt = new Date().toISOString();
          schedulePersistRuns();
          publishRunEvent(record, "finished", { runId: record.runId, status: "error", error: record.error });
          void deliverWebhook(record.webhookUrl, "run.finished", serializeRunSummary(record), record.webhookSecret);
          return;
        }
        const imgRes = await readLocalImageForModel(resolvedImg).catch(() => null);
        if (!imgRes?.ok || !imgRes.dataUrl) {
          record.status = "error";
          record.error = `无法读取图片 ${imgInput}：${imgRes?.error || "未知错误"}`;
          record.finishedAt = new Date().toISOString();
          schedulePersistRuns();
          publishRunEvent(record, "finished", { runId: record.runId, status: "error", error: record.error });
          void deliverWebhook(record.webhookUrl, "run.finished", serializeRunSummary(record), record.webhookSecret);
          return;
        }
        imageParts.push({ type: "image_url", image_url: { url: imgRes.dataUrl } });
      }

      const allowedSet = params.allowedTools?.length ? new Set(params.allowedTools) : null;
      const disallowedSet = params.disallowedTools?.length ? new Set(params.disallowedTools) : null;
      const extraBeforeToolExecute =
        allowedSet || disallowedSet
          ? async ({ name }: { name: string }) => {
              if (disallowedSet?.has(name)) {
                return { action: "block" as const, message: `工具 ${name} 已被 disallowedTools 禁用` };
              }
              if (allowedSet && name !== "finish_task" && !allowedSet.has(name)) {
                return { action: "block" as const, message: `工具 ${name} 不在 allowedTools 允许列表中` };
              }
              return null;
            }
          : null;

      const trustedWriteRoots = (params.addDirs || []).map((dir) => path.resolve(record.workspacePath, String(dir)));
      const approvalMode = normalizeApprovalMode(params.approvalMode || effectiveSettings.approvalMode || "reviewer");
      const priorConversation = params.conversationOverride ?? restoredConversation(params.session.messages || []);
      let userMessageContent: any = composedPrompt;
      if (Array.isArray(params.userContentOverride)) {
        const extraImages = params.userContentOverride.filter((p: any) => p?.type === "image_url");
        userMessageContent = extraImages.length
          ? [{ type: "text", text: composedPrompt }, ...extraImages, ...imageParts]
          : composedPrompt;
      } else if (imageParts.length) {
        userMessageContent = [{ type: "text", text: composedPrompt }, ...imageParts];
      }

      const userMessage = {
        id: `${record.runId}:user`,
        runId: record.runId,
        role: "user",
        content: record.prompt,
        createdAt: record.createdAt,
      };

      const turnController = new AbortController();
      const combinedSignal = AbortSignal.any([record.abortController.signal, turnController.signal]);
      let turnsSeen = 0;
      let maxTurnsExceeded = false;

      try {
        const result = await ctx.agent.run({
          runId: record.runId,
          settings: effectiveSettings,
          workspacePath: record.workspacePath,
          sessionId: record.sessionId,
          runtime: params.runtime === "dsh" ? "dsh" : "dyworker",
          approvalMode,
          prompt: composedPrompt,
          workingContext: params.session.workingContext || "",
          conversation: [...priorConversation, { role: "user", content: userMessageContent }],
          ...(params.goal ? { goal: record.prompt, loop: { enabled: true, iteration: 1, maximum: params.maxTurns || 10 } } : {}),
          ...(trustedWriteRoots.length ? { trustedWriteRoots } : {}),
          ...(extraBeforeToolExecute ? { extraBeforeToolExecute } : {}),
          signal: combinedSignal,
          isCancelled: () => shuttingDown || combinedSignal.aborted,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          requestApproval: async (action: any, approvalSignal?: AbortSignal) => {
            const pending = ctx.inbox.create(
              {
                kind: "approval",
                sessionId: record.sessionId,
                tool: action.kind,
                title: action.title || action.kind,
                details: action.details,
                impact: action.impact,
              },
              {
                signal: approvalSignal
                  ? AbortSignal.any([approvalSignal, combinedSignal])
                  : combinedSignal,
              },
            );
            const inboxPayload = { runId: record.runId, itemId: pending.itemId, kind: "approval", title: action.title };
            publishRunEvent(record, "inbox", inboxPayload);
            void deliverWebhook(record.webhookUrl, "run.inbox", inboxPayload, record.webhookSecret);
            const resolution = await ctx.inbox.awaitWithTimeout(pending, "审批等待超时，已自动取消", UNATTENDED_PENDING_TIMEOUT_MS);
            return Boolean(resolution?.ok);
          },
          requestUserInput: async (request: any, questionSignal?: AbortSignal) => {
            const pending = ctx.inbox.create(
              {
                kind: "question",
                sessionId: record.sessionId,
                question: request.question,
                options: request.options,
                title: "任务提问",
              },
              {
                signal: questionSignal
                  ? AbortSignal.any([questionSignal, combinedSignal])
                  : combinedSignal,
              },
            );
            const inboxPayload = { runId: record.runId, itemId: pending.itemId, kind: "question", question: request.question };
            publishRunEvent(record, "inbox", inboxPayload);
            void deliverWebhook(record.webhookUrl, "run.inbox", inboxPayload, record.webhookSecret);
            return await ctx.inbox.awaitWithTimeout(pending, "提问等待超时，按已有信息继续", UNATTENDED_PENDING_TIMEOUT_MS);
          },
          emit: (agentEvent: any) => {
            if (params.maxTurns && agentEvent?.type === "activity" && agentEvent.activity?.kind === "thinking") {
              turnsSeen += 1;
              if (turnsSeen > params.maxTurns && !maxTurnsExceeded) {
                maxTurnsExceeded = true;
                turnController.abort(new Error(`达到最大轮数上限（${params.maxTurns}）`));
              }
            }
            publishRunEvent(record, "agent", agentEvent);
          },
        });

        const finalText = taskResultText(result, "", result?.reason || "");
        let schemaError = "";
        if (parsedSchema && result?.status === "done") {
          try {
            const parsedJson = extractJsonFromText(finalText);
            const schemaProblems = validateAgainstJsonSchema(parsedJson, parsedSchema);
            if (schemaProblems.length) {
              schemaError = `输出未通过 JSON Schema 校验：${schemaProblems.join("；")}`;
            }
          } catch (err: any) {
            schemaError = `输出不是合法 JSON：${err instanceof Error ? err.message : String(err)}`;
          }
        }

        const assistantMessage = {
          id: `${record.runId}:assistant`,
          runId: record.runId,
          role: "assistant",
          content: finalText,
          createdAt: new Date().toISOString(),
          taskStatus: schemaError ? "error" : result?.status || "done",
          ...(result?.reason ? { taskReason: result.reason } : {}),
          ...(Array.isArray(result?.changes) ? { changes: result.changes } : {}),
        };
        const updatedSession = bindSessionModel(
          {
            ...params.session,
            title:
              (!params.session.title || params.session.title === "CLI 任务") && record.prompt
                ? record.prompt.slice(0, 40)
                : params.session.title,
            workspacePath: record.workspacePath,
            updatedAt: new Date().toISOString(),
            ...(result?.workingContext !== undefined ? { workingContext: result.workingContext } : {}),
            messages: [...(params.session.messages || []), userMessage, assistantMessage],
          },
          effectiveSettings,
        );
        await ctx.sessions.replace(updatedSession);
        await ctx.sessions.flush();

        record.status = maxTurnsExceeded
          ? "error"
          : schemaError
            ? "error"
            : ((result?.status || "done") as any);
        record.finalText = finalText;
        record.changes = Array.isArray(result?.changes) ? result.changes : [];
        if (schemaError) record.error = schemaError;
        else if (maxTurnsExceeded) record.error = `达到最大轮数上限（${params.maxTurns}）`;
        else if (result?.reason && result.status === "error") record.error = result.reason;
        record.finishedAt = new Date().toISOString();
        schedulePersistRuns();
        publishRunEvent(record, "finished", {
          runId: record.runId,
          sessionId: record.sessionId,
          status: record.status,
          finalText,
          changes: record.changes,
          ...(record.error ? { error: record.error } : {}),
        });
        void deliverWebhook(record.webhookUrl, "run.finished", serializeRunSummary(record), record.webhookSecret);
      } catch (err: any) {
        const msg = err instanceof Error ? err.message : String(err);
        record.status = record.abortController.signal.aborted && !maxTurnsExceeded ? "cancelled" : "error";
        record.error = msg;
        record.finishedAt = new Date().toISOString();
        schedulePersistRuns();
        publishRunEvent(record, "finished", {
          runId: record.runId,
          sessionId: record.sessionId,
          status: record.status,
          error: msg,
        });
        void deliverWebhook(record.webhookUrl, "run.finished", serializeRunSummary(record), record.webhookSecret);
      }
    });
  };

  if (options.enableScheduler) {
    ctx.scheduler.hooks.isShuttingDown = () => shuttingDown;
    ctx.scheduler.hooks.runScheduledTask = async (schedule: any) => {
      const ws = path.resolve(String(schedule.workspacePath || options.defaultWorkspacePath));
      const runId = crypto.randomUUID();
      const schedRuntime = schedule.runtime === "dsh" ? "dsh" : "native";
      let sessionId = "";
      try {
        const { session } = await resolveOrCreateSession(ctx, ws, {
          runtime: schedRuntime,
          settings: options.host.runtimeConfig.settings,
        });
        sessionId = session.id;
        session.title = `计划：${String(schedule.name || "定时任务").slice(0, 30)}`;
        const record: RunRecord = {
          runId,
          sessionId: session.id,
          workspacePath: ws,
          prompt: String(schedule.prompt || ""),
          status: "queued",
          createdAt: new Date().toISOString(),
          events: [],
          subscribers: new Set(),
          abortController: new AbortController(),
        };
        runs.set(runId, record);
        const mode = unattendedApprovalMode(
          options.host.runtimeConfig.settings.approvalMode,
          schedule.allowWorkspaceWrites ? "reviewer" : (schedule.approvalMode || "deny-changes"),
        );
        await executeRunRecord(record, {
          approvalMode: mode,
          runtime: schedRuntime,
          session,
        });
        if (record.status !== "sleeping") {
          await ctx.scheduler.markFinished(
            schedule.id,
            record.status === "done",
            record.finalText || record.error || "执行结束",
            session.id,
            record.status,
          );
        }
      } catch (err: any) {
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.scheduler.markFinished(schedule.id, false, msg, sessionId, "error").catch(() => {});
      }
    };
    ctx.scheduler.hooks.resumeWake = async (wake: any) => {
      const ws = path.resolve(String(wake.workspacePath || options.defaultWorkspacePath));
      const { session } = await resolveOrCreateSession(ctx, ws, {
        resumeId: wake.sessionId,
        settings: options.host.runtimeConfig.settings,
      }).catch(() =>
        resolveOrCreateSession(ctx, ws, { settings: options.host.runtimeConfig.settings }),
      );
      const runId = crypto.randomUUID();
      const record: RunRecord = {
        runId,
        sessionId: session.id,
        workspacePath: ws,
        prompt: `（到点唤醒继续）${wake.reason || wake.prompt || ""}`,
        status: "queued",
        createdAt: new Date().toISOString(),
        events: [],
        subscribers: new Set(),
        abortController: new AbortController(),
      };
      runs.set(runId, record);
      const mode = wakeApprovalMode(options.host.runtimeConfig.settings.approvalMode, wake.approvalMode);
      await executeRunRecord(record, { approvalMode: mode, session });
    };
    await ctx.scheduler.start();
  }

  if (options.enableChannels) {
    const chatsFile = path.join(options.host.userDataDir, "channel-chats.json");
    const readChats = async () => {
      try {
        return JSON.parse(await fs.readFile(chatsFile, "utf8"));
      } catch {
        return {};
      }
    };
    const writeChats = async (chats: any) => {
      await fs.mkdir(path.dirname(chatsFile), { recursive: true });
      await fs.writeFile(chatsFile, JSON.stringify(chats, null, 2), "utf8");
    };
    channelManager = createChannelManager({
      readChats,
      writeChats,
      defaultWorkspace: () => path.resolve(options.defaultWorkspacePath),
      mediaDir: path.join(options.host.userDataDir, "channel-media"),
      wechatStateRoot: path.join(options.host.userDataDir, "wechat-state"),
      onRunTask: async ({ channel, chat, text, media, chatRecord, reply, replyMedia, registerPending, clearPending }: any) => {
        const ws = path.resolve(String(chatRecord.workspacePath || options.defaultWorkspacePath));
        const { session } = await resolveOrCreateSession(ctx, ws, {
          resumeId: chatRecord.sessionId,
          settings: options.host.runtimeConfig.settings,
        }).catch(() =>
          resolveOrCreateSession(ctx, ws, { settings: options.host.runtimeConfig.settings }),
        );
        chatRecord.sessionId = session.id;
        const { promptText, content: userContent } = await buildChannelUserContent(String(text || ""), media);
        const runId = crypto.randomUUID();
        const record: RunRecord = {
          runId,
          sessionId: session.id,
          workspacePath: ws,
          prompt: promptText,
          status: "queued",
          createdAt: new Date().toISOString(),
          events: [],
          subscribers: new Set(),
          abortController: new AbortController(),
        };
        runs.set(runId, record);
        const pendingMedia: any[] = [];
        await enqueueForWorkspace(ws, async () => {
          const config = await options.host.refreshConfig();
          const routeExtraTool = createChannelExtraToolRouter({
            host: options.host,
            settings: config.settings,
            workspacePath: ws,
            sessionId: session.id,
            runId,
            signal: record.abortController.signal,
            channel: String(channel || ""),
            channelUserId: String(chat?.userId || ""),
            pendingMedia,
          });
          const result = await ctx.agent.run({
            runId,
            settings: config.settings,
            workspacePath: ws,
            sessionId: session.id,
            approvalMode: config.settings.approvalMode || "reviewer",
            prompt: promptText,
            workingContext: session.workingContext || "",
            conversation: [...restoredConversation(session.messages || []), { role: "user", content: userContent }],
            isChannel: true,
            auditExtras: { channel },
            extraTools: channelMediaToolDefinitions().filter((t: any) => t?.function?.name === "send_media"),
            onExtraTool: routeExtraTool,
            signal: record.abortController.signal,
            isCancelled: () => shuttingDown || record.abortController.signal.aborted,
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            requestApproval: async (action: any) => {
              const pending = ctx.inbox.create({
                kind: "approval",
                sessionId: session.id,
                tool: action.kind,
                title: `${channel}:${chat?.chatId || ""} 申请：${action.title || action.kind}`,
                details: action.details,
                impact: action.impact,
              });
              registerPending?.({ itemId: pending.itemId, kind: "approval" });
              await reply?.(formatChannelApproval(action)).catch(() => {});
              const resolution = await ctx.inbox.awaitWithTimeout(pending, "审批等待超时，已自动取消");
              clearPending?.();
              return Boolean(resolution?.ok);
            },
          });
          const replyText = taskResultText(result, "", "没有产出结果");
          if (pendingMedia.length && typeof replyMedia === "function") {
            const parts = [
              { type: "text", text: replyText },
              ...pendingMedia.map((m) => ({
                type: "media",
                kind: m.kind,
                filePath: m.filePath,
                fileName: m.fileName,
                ...(m.caption ? { caption: m.caption } : {}),
              })),
            ];
            await replyMedia(parts).catch(async () => {
              await reply?.(replyText).catch(() => {});
            });
          } else {
            await reply?.(replyText).catch(() => {});
          }
          await ctx.sessions.replace({
            ...session,
            workspacePath: ws,
            updatedAt: new Date().toISOString(),
            messages: [
              ...(session.messages || []),
              { role: "user", content: promptText, createdAt: record.createdAt },
              { role: "assistant", content: replyText, createdAt: new Date().toISOString(), taskStatus: result?.status },
            ],
          });
          await ctx.sessions.flush();
        });
      },
      onResolvePending: async ({ pending, replyText }: any) => {
        if (!pending?.itemId) return false;
        const normalized = String(replyText || "").trim().toLowerCase();
        if (pending.kind === "approval") {
          const approved = ["y", "yes", "1", "允许", "同意"].includes(normalized);
          const denied = ["n", "no", "0", "拒绝", "取消"].includes(normalized);
          if (!approved && !denied) return false;
          await ctx.inbox.resolve(pending.itemId, { approved, via: "channel" });
          return true;
        }
        await ctx.inbox.resolve(pending.itemId, { answer: replyText, via: "channel" });
        return true;
      },
    });
    await channelManager.reconcile(options.host.runtimeConfig.settings?.channels || {});
  }

  const server = http.createServer(async (req, res) => {
    const json = (statusCode: number, body: any) => sendJson(res, statusCode, body, req, corsOrigin);
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
      const pathname = url.pathname;
      const method = (req.method || "GET").toUpperCase();

      if (method === "OPTIONS") {
        applyCorsHeaders(req, res, corsOrigin);
        res.writeHead(204);
        res.end();
        return;
      }

      if (method === "GET" && pathname === "/health") {
        json(200, {
          ok: true,
          version: "0.4.1",
          scheduler: Boolean(options.enableScheduler),
          channels: Boolean(options.enableChannels),
          activeRuns: [...runs.values()].filter((r) => r.status === "running" || r.status === "queued").length,
          retainedRuns: runs.size,
        });
        return;
      }

      if (token) {
        const authHeader = String(req.headers.authorization || "");
        const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
        if (provided !== token) {
          json(401, { ok: false, error: "未授权：缺少或无效的 Bearer Token" });
          return;
        }
      }

      // OpenAI Models 兼容端点
      if (method === "GET" && pathname === "/v1/models") {
        const runtimeCfg = await options.host.refreshConfig().catch(() => options.host.runtimeConfig);
        const cfg = runtimeCfg.settings;
        const ids = new Set<string>(["dyworker"]);
        if (cfg?.model) ids.add(String(cfg.model));
        for (const p of Array.isArray(cfg?.profiles) ? cfg.profiles : []) {
          if (p?.model) ids.add(String(p.model));
        }
        for (const p of Object.values(runtimeCfg.cliCredentials?.profiles || {})) {
          if (p?.model) ids.add(String(p.model));
        }
        const nowSec = Math.floor(Date.now() / 1000);
        json(200, {
          object: "list",
          data: [...ids].map((id) => ({
            id,
            object: "model",
            created: nowSec,
            owned_by: "dyworker",
          })),
        });
        return;
      }

      // OpenAI Chat Completions 兼容端点
      if (method === "POST" && pathname === "/v1/chat/completions") {
        const body = await readJsonBody(req);
        const messages = Array.isArray(body?.messages) ? body.messages : [];
        const extractText = (content: any): string => {
          if (typeof content === "string") return content.trim();
          if (Array.isArray(content)) {
            return content.map((p: any) => (p?.type === "text" ? String(p.text || "") : "")).join("\n").trim();
          }
          return "";
        };

        let lastUserIdx = -1;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i]?.role === "user") {
            lastUserIdx = i;
            break;
          }
        }
        const lastUser = lastUserIdx >= 0 ? messages[lastUserIdx] : null;
        const prompt = lastUser ? extractText(lastUser.content) : "";
        const lastUserImages = Array.isArray(lastUser?.content)
          ? lastUser.content.filter((p: any) => p?.type === "image_url" && p?.image_url?.url)
          : [];
        if (!prompt && !lastUserImages.length) {
          json(400, { error: { message: "messages 中缺少有效的 user 消息", type: "invalid_request_error" } });
          return;
        }

        const systemParts = messages
          .filter((m: any) => m?.role === "system")
          .map((m: any) => extractText(m.content))
          .filter(Boolean);
        const systemInstruction = systemParts.join("\n\n");
        const priorFromRequest = messages
          .slice(0, lastUserIdx)
          .filter((m: any) => m?.role === "user" || m?.role === "assistant")
          .map((m: any) => ({
            role: m.role,
            content: Array.isArray(m.content) ? m.content : extractText(m.content),
          }))
          .filter((m: any) => (typeof m.content === "string" ? m.content.length > 0 : m.content.length > 0));

        const workspacePath = path.resolve(String(body?.workspacePath || options.defaultWorkspacePath));
        const { session } = await resolveOrCreateSession(ctx, workspacePath, {
          resumeId: body?.sessionId ? String(body.sessionId) : undefined,
          settings: options.host.runtimeConfig.settings,
        });
        const runId = crypto.randomUUID();
        const record: RunRecord = {
          runId,
          sessionId: session.id,
          workspacePath,
          prompt: prompt || "请查看附带的图片。",
          status: "queued",
          createdAt: new Date().toISOString(),
          events: [],
          subscribers: new Set(),
          abortController: new AbortController(),
        };
        runs.set(runId, record);

        const wantStream = body?.stream === true;
        const modelName = body?.model && body.model !== "dyworker"
          ? String(body.model)
          : options.host.runtimeConfig.settings.model;
        const hasExistingSessionHistory = Boolean(
          body?.sessionId && Array.isArray(session.messages) && session.messages.length > 0,
        );
        const conversationOverride = !hasExistingSessionHistory && priorFromRequest.length
          ? priorFromRequest
          : undefined;
        const userContentOverride = lastUserImages.length ? lastUser.content : undefined;

        if (wantStream) {
          applyCorsHeaders(req, res, corsOrigin);
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          let sentLen = 0;
          const subscriber = (pkt: any) => {
            if (pkt.event === "agent" && pkt.data?.type === "assistant-text") {
              const full = String(pkt.data.text || "");
              if (full.length < sentLen) sentLen = 0;
              const delta = full.slice(sentLen);
              sentLen = full.length;
              if (delta) {
                res.write(
                  `data: ${JSON.stringify({
                    id: `chatcmpl-${runId}`,
                    object: "chat.completion.chunk",
                    created: Math.floor(Date.now() / 1000),
                    model: modelName || "dyworker",
                    choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
                  })}\n\n`,
                );
              }
            }
            if (pkt.event === "finished") {
              const fallbackText = pkt.data?.finalText
                || (pkt.data?.status === "error" && pkt.data?.error ? `[错误] ${pkt.data.error}` : "");
              if (sentLen === 0 && fallbackText) {
                res.write(
                  `data: ${JSON.stringify({
                    id: `chatcmpl-${runId}`,
                    object: "chat.completion.chunk",
                    created: Math.floor(Date.now() / 1000),
                    model: modelName || "dyworker",
                    choices: [{ index: 0, delta: { content: fallbackText }, finish_reason: null }],
                  })}\n\n`,
                );
              }
              res.write(
                `data: ${JSON.stringify({
                  id: `chatcmpl-${runId}`,
                  object: "chat.completion.chunk",
                  created: Math.floor(Date.now() / 1000),
                  model: modelName || "dyworker",
                  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                })}\n\n`,
              );
              res.write("data: [DONE]\n\n");
              record.subscribers.delete(subscriber);
              res.end();
            }
          };
          record.subscribers.add(subscriber);
          req.on("close", () => record.subscribers.delete(subscriber));
          void executeRunRecord(record, {
            approvalMode: body?.approvalMode ? String(body.approvalMode) : "auto",
            model: modelName,
            session,
            systemInstruction: systemInstruction || undefined,
            conversationOverride,
            userContentOverride,
          });
          return;
        }

        await executeRunRecord(record, {
          approvalMode: body?.approvalMode ? String(body.approvalMode) : "auto",
          model: modelName,
          session,
          systemInstruction: systemInstruction || undefined,
          conversationOverride,
          userContentOverride,
        });
        if (record.status === "error") {
          json(500, { error: { message: record.error || "执行失败", type: "server_error" } });
          return;
        }
        json(200, {
          id: `chatcmpl-${runId}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: modelName || "dyworker",
          dyworker_session_id: session.id,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: record.finalText || "" },
              finish_reason: "stop",
            },
          ],
        });
        return;
      }

      if (method === "POST" && pathname === "/v1/runs") {
        const body = await readJsonBody(req);
        const prompt = String(body?.prompt || "").trim();
        if (!prompt) {
          json(400, { ok: false, error: "缺少 prompt 参数" });
          return;
        }
        let webhookUrl: string | undefined;
        try {
          webhookUrl = validateWebhookUrl(body?.webhookUrl, allowPrivateWebhooks);
        } catch (err: any) {
          json(400, { ok: false, error: err.message });
          return;
        }
        const workspacePath = path.resolve(String(body?.workspacePath || options.defaultWorkspacePath));
        const { session } = await resolveOrCreateSession(ctx, workspacePath, {
          resumeId: body?.sessionId ? String(body.sessionId) : undefined,
          runtime: body?.runtime === "dsh" ? "dsh" : "native",
          settings: options.host.runtimeConfig.settings,
        });
        const runId = crypto.randomUUID();
        const record: RunRecord = {
          runId,
          sessionId: session.id,
          workspacePath,
          prompt,
          status: "queued",
          createdAt: new Date().toISOString(),
          ...(webhookUrl ? { webhookUrl } : {}),
          ...(body?.webhookSecret ? { webhookSecret: String(body.webhookSecret) } : {}),
          events: [],
          subscribers: new Set(),
          abortController: new AbortController(),
        };
        runs.set(runId, record);
        schedulePersistRuns();

        const wantStream = body?.stream === true;
        const runExecParams = {
          skillName: body?.skill ? String(body.skill) : undefined,
          approvalMode: body?.approvalMode ? String(body.approvalMode) : undefined,
          model: body?.model ? String(body.model) : undefined,
          runtime: body?.runtime === "dsh" ? ("dsh" as const) : ("native" as const),
          session,
          images: Array.isArray(body?.images) ? body.images.map(String) : undefined,
          addDirs: Array.isArray(body?.addDirs) ? body.addDirs.map(String) : undefined,
          allowedTools: Array.isArray(body?.allowedTools) ? body.allowedTools.map(String) : undefined,
          disallowedTools: Array.isArray(body?.disallowedTools) ? body.disallowedTools.map(String) : undefined,
          outputSchema: body?.outputSchema,
          goal: Boolean(body?.goal),
          maxTurns:
            typeof body?.maxTurns === "number" && Number.isInteger(body.maxTurns) && body.maxTurns > 0
              ? body.maxTurns
              : options.host.runtimeConfig.cliConfig?.maxTurns,
          reasoningEffort: body?.reasoningEffort ? String(body.reasoningEffort) : undefined,
        };

        if (wantStream) {
          applyCorsHeaders(req, res, corsOrigin);
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          writeSseEvent(res, "created", { runId, sessionId: session.id, status: "queued" });
          const subscriber = (pkt: any) => {
            writeSseEvent(res, pkt.event, pkt.data);
            if (pkt.event === "finished") {
              record.subscribers.delete(subscriber);
              res.end();
            }
          };
          record.subscribers.add(subscriber);
          req.on("close", () => {
            record.subscribers.delete(subscriber);
          });
          void executeRunRecord(record, runExecParams);
          return;
        }

        void executeRunRecord(record, runExecParams);
        json(202, {
          ok: true,
          runId,
          sessionId: session.id,
          workspacePath,
          status: record.status,
        });
        return;
      }

      if (method === "GET" && pathname === "/v1/runs") {
        json(200, {
          ok: true,
          runs: [...runs.values()].reverse().slice(0, 50).map(serializeRunSummary),
        });
        return;
      }

      const runDetailMatch = pathname.match(/^\/v1\/runs\/([^/]+)$/);
      if (method === "GET" && runDetailMatch) {
        const record = runs.get(decodeURIComponent(runDetailMatch[1]));
        if (!record) {
          json(404, { ok: false, error: "找不到指定任务" });
          return;
        }
        json(200, {
          ok: true,
          ...serializeRunSummary(record),
        });
        return;
      }

      const runEventsMatch = pathname.match(/^\/v1\/runs\/([^/]+)\/events$/);
      if (method === "GET" && runEventsMatch) {
        const record = runs.get(decodeURIComponent(runEventsMatch[1]));
        if (!record) {
          json(404, { ok: false, error: "找不到指定任务" });
          return;
        }
        applyCorsHeaders(req, res, corsOrigin);
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        for (const pkt of record.events) {
          writeSseEvent(res, pkt.event, pkt.data);
        }
        if (["done", "error", "cancelled", "paused", "sleeping"].includes(record.status)) {
          res.end();
          return;
        }
        const subscriber = (pkt: any) => {
          writeSseEvent(res, pkt.event, pkt.data);
          if (pkt.event === "finished") {
            record.subscribers.delete(subscriber);
            res.end();
          }
        };
        record.subscribers.add(subscriber);
        req.on("close", () => {
          record.subscribers.delete(subscriber);
        });
        return;
      }

      const runCancelMatch = pathname.match(/^\/v1\/runs\/([^/]+)\/cancel$/);
      if (method === "POST" && runCancelMatch) {
        const record = runs.get(decodeURIComponent(runCancelMatch[1]));
        if (!record) {
          json(404, { ok: false, error: "找不到指定任务" });
          return;
        }
        record.abortController.abort(new Error("API 请求取消任务"));
        json(200, { ok: true, runId: record.runId, status: "cancelling" });
        return;
      }

      if (method === "GET" && pathname === "/v1/sessions") {
        const sessions = await ctx.sessions.loadAll();
        json(200, {
          ok: true,
          sessions: (Array.isArray(sessions) ? sessions : []).map((s: any) => ({
            id: s.id,
            title: s.title || "",
            workspacePath: s.workspacePath || "",
            updatedAt: s.updatedAt || "",
            messageCount: Array.isArray(s.messages) ? s.messages.length : 0,
          })),
        });
        return;
      }

      const sessionMatch = pathname.match(/^\/v1\/sessions\/([^/]+)$/);
      if (method === "GET" && sessionMatch) {
        const session = await ctx.sessions.getAsync(decodeURIComponent(sessionMatch[1]));
        if (!session) {
          json(404, { ok: false, error: "找不到指定会话" });
          return;
        }
        json(200, { ok: true, session });
        return;
      }

      if (method === "GET" && pathname === "/v1/inbox") {
        const items = await ctx.inbox.list();
        json(200, { ok: true, items });
        return;
      }

      const inboxResolveMatch = pathname.match(/^\/v1\/inbox\/([^/]+)\/resolve$/);
      if (method === "POST" && inboxResolveMatch) {
        const id = decodeURIComponent(inboxResolveMatch[1]);
        const body = await readJsonBody(req);
        const result = await ctx.inbox.resolve(id, {
          approved: body?.approved,
          answer: body?.answer,
          via: "api",
        });
        json(result?.ok ? 200 : 400, result);
        return;
      }

      json(404, { ok: false, error: "接口不存在" });
    } catch (err: any) {
      const code = Number(err?.statusCode) || 500;
      json(code, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, listenHost);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const baseUrl = `http://${listenHost}:${actualPort}`;
  stderr.write?.(`[serve] DYWorker 无头服务已启动：${baseUrl}\n`);

  async function stop() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const r of runs.values()) {
      r.abortController.abort(new Error("服务正在关闭"));
    }
    await ctx.get?.("inbox")?.expireAll?.("服务正在关闭，任务已终止").catch(() => {});
    if (options.enableScheduler) {
      ctx.get?.("scheduler")?.stop?.();
    }
    if (channelManager) {
      await channelManager.stopAll().catch(() => {});
    }
    await flushRunsStore().catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    baseUrl,
    port: actualPort,
    runs,
    stop,
  };
}

export async function runServeCommand(
  parsed: ParsedCliArgs,
  host: HeadlessHost,
  workspacePath: string,
  options: {
    env: Record<string, string | undefined>;
    stdout?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream;
    fetchImpl?: typeof fetch;
  },
): Promise<number> {
  const stderr = options.stderr || process.stderr;
  const listenHost = String(parsed.commandFlags.host || host.runtimeConfig.cliConfig.serveHost || "127.0.0.1");
  const portRaw = parsed.commandFlags.port ?? host.runtimeConfig.cliConfig.servePort ?? 4318;
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    stderr.write(`无效端口号：${portRaw}\n`);
    return EXIT_CODES.USAGE;
  }
  const token = String(parsed.commandFlags.token || options.env.DYWORKER_SERVE_TOKEN || "");
  const webhookSecret = String(parsed.commandFlags["webhook-secret"] || options.env.DYWORKER_WEBHOOK_SECRET || "");
  const corsOrigin = String(parsed.commandFlags["cors-origin"] || options.env.DYWORKER_CORS_ORIGIN || "*");
  const allowPrivateWebhooks = Boolean(
    parsed.commandFlags["allow-private-webhooks"] || options.env.DYWORKER_ALLOW_PRIVATE_WEBHOOKS === "1",
  );

  const app = await createServeApp({
    host,
    defaultWorkspacePath: workspacePath,
    listenHost,
    port,
    token,
    allowInsecureNoAuth: Boolean(parsed.commandFlags["allow-insecure-no-auth"]),
    allowPrivateWebhooks,
    webhookSecret,
    corsOrigin,
    enableScheduler: Boolean(parsed.commandFlags.scheduler),
    enableChannels: Boolean(parsed.commandFlags.channels),
    fetchImpl: options.fetchImpl,
    stderr,
  });

  await new Promise<void>((resolve) => {
    const shutdown = async () => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      await app.stop();
      resolve();
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });

  return EXIT_CODES.OK;
}
