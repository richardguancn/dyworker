// 桌面端远程安全结构化审计日志与滑动窗口异常检测（纯 Node，不 import electron）。
// - 落盘 userData/remote-security-audit.jsonl（0600 权限，append-only，超限自动轮转）
// - 严格白名单字段，绝不写入聊天正文、提示词、文件内容、token、私钥或凭据
// - 提供按设备滑动窗口统计，超过阈值触发异常告警与 REAUTH_REQUIRED 再验证提示
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const MAX_AUDIT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_RECENT_ACTIVITIES = 50;

export interface RemoteAuditEntry {
  ts: string;
  eventId: string;
  actorSub: string;
  deviceId: string;
  deviceName: string;
  hostId: string;
  workspaceHash: string;
  resourceId: string;
  action: string;
  count: number;
  policyRule: string;
  decision: "allow" | "deny" | "block" | "warn" | "reauth" | "revoke" | "info";
  reasonCode: string;
}

export interface RemoteAuditInput {
  actorSub?: string;
  deviceId?: string;
  deviceName?: string;
  hostId?: string;
  workspacePath?: string;
  resourceId?: string;
  action: string;
  count?: number;
  policyRule?: string;
  decision: RemoteAuditEntry["decision"];
  reasonCode?: string;
}

export interface AnomalyCheckResult {
  anomaly: boolean;
  reason?: string;
  counts?: { reads: number; pages: number; errors: number };
}

function hashShort(raw: string): string {
  const text = String(raw || "").trim();
  if (!text) return "";
  return crypto.createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

function sanitizeIdentifier(raw: unknown, maxLen = 64): string {
  const s = String(raw || "").replace(/[\r\n\t]+/g, " ").trim();
  // 拦截明显像 token/JWT/密钥的长串
  if (/eyJ[A-Za-z0-9_-]{10,}\./.test(s)) return "[REDACTED_TOKEN]";
  if (/sk-[A-Za-z0-9_-]{16,}/.test(s)) return "[REDACTED_KEY]";
  if (/Bearer\s+\S+/i.test(s)) return "[REDACTED_BEARER]";
  return s.slice(0, maxLen);
}

export interface RemoteAuditOptions {
  filePath?: string;
  maxFileBytes?: number;
  getThresholds?: () => {
    windowMs: number;
    maxFileReads: number;
    maxPreviewPages: number;
    maxErrors: number;
  };
  onAnomaly?: (deviceId: string, info: AnomalyCheckResult) => void;
}

export function createRemoteAuditLogger(options: RemoteAuditOptions = {}) {
  const filePath = options.filePath || "";
  const maxFileBytes = options.maxFileBytes || MAX_AUDIT_FILE_BYTES;
  const recent: RemoteAuditEntry[] = [];
  const anomalyAlerts: Array<{ ts: string; deviceId: string; deviceName: string; reason: string; counts: any }> = [];
  // deviceId -> Array<{ ts: number; kind: "read" | "page" | "error"; count: number }>
  const deviceWindows = new Map<string, Array<{ ts: number; kind: "read" | "page" | "error"; count: number }>>();
  let writeChain = Promise.resolve();

  function defaultThresholds() {
    return (
      options.getThresholds?.() || {
        windowMs: 5 * 60_000,
        maxFileReads: 60,
        maxPreviewPages: 120,
        maxErrors: 25,
      }
    );
  }

  async function appendLine(entry: RemoteAuditEntry) {
    if (!filePath) return;
    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const stat = await fs.stat(filePath).catch(() => null);
      if (stat && stat.size >= maxFileBytes) {
        const rotated = `${filePath}.1`;
        await fs.rename(filePath, rotated).catch(() => {});
      }
      await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
    } catch {
      // 审计落盘失败不向外抛出敏感细节
    }
  }

  function record(input: RemoteAuditInput): RemoteAuditEntry {
    const entry: RemoteAuditEntry = {
      ts: new Date().toISOString(),
      eventId: crypto.randomUUID(),
      actorSub: sanitizeIdentifier(input.actorSub, 64),
      deviceId: sanitizeIdentifier(input.deviceId, 64),
      deviceName: sanitizeIdentifier(input.deviceName, 48),
      hostId: sanitizeIdentifier(input.hostId, 64),
      workspaceHash: input.workspacePath ? hashShort(input.workspacePath) : "",
      resourceId: input.resourceId ? hashShort(input.resourceId) : "",
      action: sanitizeIdentifier(input.action, 48),
      count: Math.max(0, Math.floor(Number(input.count ?? 1) || 0)),
      policyRule: sanitizeIdentifier(input.policyRule, 64),
      decision: input.decision,
      reasonCode: sanitizeIdentifier(input.reasonCode, 48),
    };
    recent.unshift(entry);
    if (recent.length > MAX_RECENT_ACTIVITIES) recent.length = MAX_RECENT_ACTIVITIES;
    if (filePath) {
      writeChain = writeChain.then(() => appendLine(entry)).catch(() => {});
    }
    return entry;
  }

  function trackAccess(
    deviceId: string,
    deviceName: string,
    kind: "read" | "page" | "error",
    count = 1,
    nowMs = Date.now(),
  ): AnomalyCheckResult {
    const cleanId = String(deviceId || "").trim();
    if (!cleanId) return { anomaly: false };
    const thresholds = defaultThresholds();
    const list = (deviceWindows.get(cleanId) || []).filter((e) => nowMs - e.ts <= thresholds.windowMs);
    list.push({ ts: nowMs, kind, count: Math.max(1, Math.floor(count)) });
    deviceWindows.set(cleanId, list);

    let reads = 0;
    let pages = 0;
    let errors = 0;
    for (const item of list) {
      if (item.kind === "read") reads += item.count;
      else if (item.kind === "page") pages += item.count;
      else if (item.kind === "error") errors += item.count;
    }

    let reason = "";
    if (reads > thresholds.maxFileReads) {
      reason = `短时间内读取文件次数过多（${reads}/${thresholds.maxFileReads}）`;
    } else if (pages > thresholds.maxPreviewPages) {
      reason = `短时间内预览页数过多（${pages}/${thresholds.maxPreviewPages}）`;
    } else if (errors > thresholds.maxErrors) {
      reason = `短时间内异常/拒绝请求过多（${errors}/${thresholds.maxErrors}）`;
    }

    if (reason) {
      const result: AnomalyCheckResult = { anomaly: true, reason, counts: { reads, pages, errors } };
      anomalyAlerts.unshift({
        ts: new Date(nowMs).toISOString(),
        deviceId: cleanId,
        deviceName: sanitizeIdentifier(deviceName, 48),
        reason,
        counts: { reads, pages, errors },
      });
      if (anomalyAlerts.length > 20) anomalyAlerts.length = 20;
      options.onAnomaly?.(cleanId, result);
      return result;
    }
    return { anomaly: false, counts: { reads, pages, errors } };
  }

  function clearDeviceWindow(deviceId: string) {
    deviceWindows.delete(String(deviceId || "").trim());
  }

  return {
    record,
    trackAccess,
    clearDeviceWindow,
    getRecentActivities: () => [...recent],
    getAlerts: () => [...anomalyAlerts],
    flush: () => writeChain,
    filePath,
  };
}
