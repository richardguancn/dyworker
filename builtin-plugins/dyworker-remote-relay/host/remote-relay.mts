// 桌面端远程中继桥接服务（纯 Node 逻辑，不 import electron，便于 node --test 直测）。
// 职责：
// - 持久化本机 hostId / hostSecret / X25519 密钥对 / 已配对 iOS 设备列表（0600 权限）
// - 主动出站通过 WebSocket 连接服务中继（支持自动重连与心跳），无需公网 IP
// - 所有业务数据经 X25519 + HKDF-SHA256 + AES-256-GCM 端到端加密（E2EE）
// - 收敛暴露 12 个远程 RPC 指令，并将流式代理事件、会话更新、收件箱变化实时镜像给 iOS 端
import { createCompletionPush, type CompletionPush } from "./completion-push.mts";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  decryptJson,
  deriveSharedKey,
  encryptJson,
  generateX25519KeyPair,
  sha256Hex,
  type E2EEEnvelope,
} from "./remote-e2ee.mts";
import {
  ALL_ACTION_KEYS,
  clampGrantExpiry,
  computeEffectiveGrant,
  computePolicyCaps,
  createLegacyNeedsScopeGrant,
  DEFAULT_DAILY_ACTIONS,
  DEFAULT_PERSONAL_POLICY,
  evaluateDeviceAccess,
  isGrantExpired,
  isPathWithinWorkspaces,
  normalizeActions,
  normalizeClassification,
  normalizeDeviceTrust,
  normalizeWorkspaceList,
  resolveManagedPolicy,
  sanitizeUrlForDisplayAndLog,
  shortKeyFingerprint,
  urlContainsCredentials,
  validateGrantWorkspaces,
  validateManagedRelayUrl,
  type EnterpriseRemotePolicy,
  type ManagedPolicyMode,
  type RemoteClassification,
  type RemoteDeviceActions,
  type RemoteDeviceGrant,
  type RemoteDeviceGrantStatus,
  type RemoteDeviceTrust,
  type RemotePolicyCaps,
} from "./remote-security.mts";
import { createRemoteAuditLogger, type RemoteAuditEntry } from "./remote-audit.mts";

export const DEFAULT_RELAY_PATH = "/api/v1/dyworker/relay";
export const MAX_REMOTE_FILE_BYTES = 8 * 1024 * 1024;
const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_RECONNECT_MS = 30_000;
const execFileAsync = promisify(execFile);
const machineFingerprintCache = new Map<string, Promise<string>>();

export function hashMachineFingerprint(platform: string, rawId: string): string {
  const clean = String(rawId || "").trim().toLowerCase();
  if (!clean) return "";
  return crypto
    .createHash("sha256")
    .update(`dyworker-host-fp-v1:${platform}:${clean}`, "utf8")
    .digest("hex")
    .slice(0, 32);
}

export function detectMachineFingerprint(platform: string = process.platform): Promise<string> {
  const cached = machineFingerprintCache.get(platform);
  if (cached) return cached;
  const task = (async () => {
    let rawId = "";
    try {
      if (platform === "darwin") {
        const { stdout } = await execFileAsync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
          encoding: "utf8",
          timeout: 2000,
        });
        const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(String(stdout || ""));
        if (match?.[1]) rawId = match[1];
      } else if (platform === "win32") {
        const { stdout } = await execFileAsync(
          "reg",
          ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
          { encoding: "utf8", timeout: 2000 },
        );
        const match = /MachineGuid\s+REG_\w+\s+([^\r\n]+)/i.exec(String(stdout || ""));
        if (match?.[1]) rawId = match[1];
      } else if (platform === "linux") {
        for (const candidate of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
          try {
            const text = await fs.readFile(candidate, "utf8");
            const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || "";
            if (firstLine) {
              rawId = firstLine;
              break;
            }
          } catch {}
        }
      }
    } catch {
      return "";
    }
    return hashMachineFingerprint(platform, rawId);
  })();
  machineFingerprintCache.set(platform, task);
  return task;
}

export interface SecretStorageLike {
  isEncryptionAvailable: () => boolean;
  encryptString: (plain: string) => Buffer;
  decryptString: (cipher: Buffer) => string;
}

export interface RemoteCallerContext {
  deviceId: string;
  deviceName: string;
  userSub: string;
  issuer: string;
  hostId: string;
  grant: RemoteDeviceGrant;
  effective: ReturnType<typeof computeEffectiveGrant>;
  policy: EnterpriseRemotePolicy;
  mode: ManagedPolicyMode;
  requestId: string;
}

export interface RemotePendingDeviceRequest {
  reqId: string;
  mode: "pair" | "account";
  deviceId: string;
  deviceName: string;
  devicePublicKey: string;
  deviceFingerprint: string;
  userSub: string;
  issuer: string;
  reason: string;
  requestedAt: string;
}

export interface RemoteGrantInput {
  workspaces: string[];
  actions?: Partial<RemoteDeviceActions>;
  maxClassification?: RemoteClassification;
  deviceTrust?: RemoteDeviceTrust;
  expiresAt?: string;
  ttlHours?: number;
  approvedBy?: string;
}

export interface RemotePairedDevice {
  deviceId: string;
  deviceName: string;
  publicKey: string;
  tokenHash: string;
  pairedAt: string;
  lastSeenAt?: string;
  grant?: RemoteDeviceGrant;
}

export interface RemoteRelayIdentity {
  hostId: string;
  hostSecret: string;
  hostSecretEncrypted?: boolean;
  privateKeyPem: string;
  privateKeyEncrypted?: boolean;
  publicKeyBase64: string;
  devices: RemotePairedDevice[];
  revokedDevices?: Array<{
    deviceId: string;
    publicKey: string;
    revokedAt: string;
    reason?: string;
  }>;
}

export interface RemoteRelayPersistedState extends RemoteRelayIdentity {
  schemaVersion?: number;
  secretsEncrypted?: boolean;
  machineFingerprint?: string;
  managedMarker?: boolean;
  accountStates?: Record<string, RemoteRelayIdentity>;
}

export type RelayUrlSource = "custom" | "auth" | "telemetry" | "default" | "none";

export interface RemoteRelayAuthStatus {
  available: boolean;
  loggedIn: boolean;
  userSub: string;
  userName: string;
}

export interface ExternalAuthService {
  provider?: string;
  getState: () => {
    status?: string;
    user?: { sub?: string; name?: string } | null;
    expiresAt?: number;
    issuer?: string;
  };
  getConfig?: () => Promise<{ issuer?: string; clientId?: string } | null> | { issuer?: string; clientId?: string } | null;
  getValidAccessToken: () => Promise<{
    ok: boolean;
    accessToken?: string;
    expiresAt?: number;
    requiresLogin?: boolean;
    error?: string;
  }>;
  onChange?: (listener: (state: any) => void) => (() => void) | void;
}

export interface RemoteRelayPublicState {
  enabled: boolean;
  relayUrl: string;
  effectiveRelayUrl: string;
  relayUrlSource: RelayUrlSource;
  hostId: string;
  hostFingerprint?: string;
  hostName: string;
  connected: boolean;
  connecting: boolean;
  lastError: string;
  managementMode: ManagedPolicyMode;
  policyCaps: RemotePolicyCaps;
  orgName?: string;
  policyVersion?: string;
  policyError?: string;
  secretStorageLocked?: boolean;
  secretStorageStatus?: "encrypted" | "plaintext-test" | "locked" | "unavailable";
  auth?: RemoteRelayAuthStatus;
  pairCode: {
    code: string;
    expiresAt: number;
    qrPayload: string;
    qrRelayUrl?: string;
    qrDataUrl?: string;
    preapprovedWorkspaces?: string[];
  } | null;
  pendingRequests: Array<{
    reqId: string;
    mode: "pair" | "account";
    deviceId: string;
    deviceName: string;
    deviceFingerprint: string;
    userSub: string;
    reason: string;
    requestedAt: string;
  }>;
  devices: Array<{
    deviceId: string;
    deviceName: string;
    deviceFingerprint: string;
    pairedAt: string;
    lastSeenAt?: string;
    online: boolean;
    status: RemoteDeviceGrantStatus;
    workspaces: string[];
    actions: RemoteDeviceActions;
    maxClassification: RemoteClassification;
    deviceTrust: RemoteDeviceTrust;
    expiresAt?: string;
    needsScopeUpgrade: boolean;
    reauthRequired?: boolean;
  }>;
  recentActivities?: RemoteAuditEntry[];
  anomalyAlerts?: Array<{ ts: string; deviceId: string; deviceName: string; reason: string; counts: any }>;
}

export function pickLanIPv4(interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): string {
  const candidates: Array<{ name: string; address: string; score: number }> = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (!info || info.internal || info.family !== "IPv4") continue;
      const addr = String(info.address || "").trim();
      if (!addr || addr.startsWith("127.") || addr.startsWith("169.254.")) continue;
      let score = 1;
      if (/^en\d+$|^wlan\d+$|^eth\d+$/.test(name)) score += 10;
      if (name === "en0" || name === "en1") score += 5;
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(addr)) score += 5;
      candidates.push({ name, address: addr, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return candidates[0]?.address || "";
}

export function resolveQrRelayUrl(
  effectiveUrl: string,
  interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces(),
): string {
  const raw = String(effectiveUrl || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]") {
      const lanIp = pickLanIPv4(interfaces);
      if (lanIp) {
        url.hostname = lanIp;
        return url.toString();
      }
    }
    return raw;
  } catch {
    return raw;
  }
}

export function normalizeRemoteRelayUrl(raw: unknown, fallbackTelemetryUrl = ""): string {
  const input = String(raw || "").trim();
  if (input) {
    try {
      const normalized = input
        .replace(/^https:\/\//i, "wss://")
        .replace(/^http:\/\//i, "ws://");
      const url = new URL(normalized);
      if (url.protocol !== "ws:" && url.protocol !== "wss:") return "";
      const pathname = url.pathname.replace(/\/+$/, "");
      return `${url.origin}${pathname || DEFAULT_RELAY_PATH}${url.search}`;
    } catch {
      return "";
    }
  }
  const fallback = String(fallbackTelemetryUrl || "").trim();
  if (!fallback) return "";
  try {
    const url = new URL(fallback);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    const wsProto = url.protocol === "https:" ? "wss:" : "ws:";
    return `${wsProto}//${url.host}${DEFAULT_RELAY_PATH}`;
  } catch {
    return "";
  }
}

export function resolveEffectiveRelayUrl({
  relayUrl = "",
  authIssuer = "",
  telemetryServiceUrl = "",
  defaultRelayUrl = "",
}: {
  relayUrl?: string;
  authIssuer?: string;
  telemetryServiceUrl?: string;
  defaultRelayUrl?: string;
}): { url: string; source: RelayUrlSource } {
  const custom = normalizeRemoteRelayUrl(relayUrl);
  if (custom) return { url: custom, source: "custom" };
  const fromAuth = normalizeRemoteRelayUrl("", authIssuer);
  if (fromAuth) return { url: fromAuth, source: "auth" };
  const fromTelemetry = normalizeRemoteRelayUrl("", telemetryServiceUrl);
  if (fromTelemetry) return { url: fromTelemetry, source: "telemetry" };
  const fallbackDefault = normalizeRemoteRelayUrl(defaultRelayUrl);
  if (fallbackDefault) return { url: fallbackDefault, source: "default" };
  return { url: "", source: "none" };
}

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".txt": "text/plain",
    ".log": "text/plain",
    ".ini": "text/plain",
    ".conf": "text/plain",
    ".json": "application/json",
    ".echarts": "application/json",
    ".jsonl": "application/x-ndjson",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".cjs": "text/javascript",
    ".ts": "text/typescript",
    ".tsx": "text/typescript",
    ".jsx": "text/javascript",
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

function isBinaryMime(mime: string, filePath: string): boolean {
  if (mime === "image/svg+xml") return false;
  if (mime.startsWith("image/") || mime === "application/pdf" || mime.startsWith("audio/") || mime.startsWith("video/")) return true;
  if (mime.includes("officedocument") || mime === "application/msword" || mime === "application/vnd.ms-excel" || mime === "application/vnd.ms-powerpoint") {
    return true;
  }
  const ext = path.extname(filePath).toLowerCase();
  return [".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic", ".avif", ".bmp", ".ico", ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".zip", ".gz", ".tar", ".mp3", ".wav", ".m4a", ".mp4", ".mov"].includes(ext);
}

export interface RemoteRelayDeps {
  completionPush?: CompletionPush;
  stateFile: string;
  auditFile?: string;
  appVersion: string;
  platform?: string;
  defaultRelayUrl?: string;
  machineFingerprint?: string | (() => Promise<string> | string);
  qrToDataUrl?: (text: string) => Promise<string>;
  WebSocketImpl?: typeof WebSocket;
  authService?: ExternalAuthService | null;
  secretStorage?: SecretStorageLike | null;
  allowPlaintextSecretsForTests?: boolean;
  managedPolicyFilePath?: string;
  managedPolicyProvider?: (() => Promise<any> | any) | null;
  trustedPolicyPublicKeyPem?: string;
  readSettings: () => Promise<any>;
  onStateChanged?: (state: RemoteRelayPublicState) => void;
  onDeviceRevoked?: (deviceId: string, reason?: string) => Promise<void> | void;
  resolveSessionScope?: (sessionId: string) => Promise<{ workspacePath: string; isMixed?: boolean } | null> | { workspacePath: string; isMixed?: boolean } | null;
  countPendingInboxForCaller?: (caller: RemoteCallerContext) => Promise<number> | number;
  sanitizeOutgoingEvent?: (event: string, data: any, caller: RemoteCallerContext) => any;
  // 领域能力注入（所有远程 RPC 的真实执行端，均接收 caller 上下文做权限裁剪与复核）
  getHostInfo: (caller?: RemoteCallerContext) => Promise<any>;
  listSessions: (caller?: RemoteCallerContext) => Promise<any[]>;
  observeAgentEvent?: (runId: string, event: any) => void;
  readProcess?: (sessionId: string, messageId: string, version: string, offset: number, caller?: RemoteCallerContext) => Promise<any>;
  listSessionModels?: (sessionId: string, caller?: RemoteCallerContext) => Promise<any>;
  getSession: (sessionId: string, caller?: RemoteCallerContext) => Promise<any | null>;
  createSession: (params: { workspacePath: string; title?: string }, caller?: RemoteCallerContext) => Promise<any>;
  forkSafeSession?: (params: { sessionId: string; title?: string }, caller?: RemoteCallerContext) => Promise<any>;
  sendAgentPrompt: (params: {
    modelChoice?: unknown;
    sessionId: string;
    prompt: string;
    clientRequestId?: string;
    attachments?: Array<{ name: string; mimeType: string; dataBase64: string }>;
  }, caller?: RemoteCallerContext) => Promise<any>;
  cancelAgent: (params: { sessionId: string; runId?: string }, caller?: RemoteCallerContext) => Promise<any>;
  resolveApproval: (params: { sessionId: string; actionId: string; approved: boolean; expectedContentHash?: string }, caller?: RemoteCallerContext) => Promise<any>;
  resolveQuestion: (params: { sessionId: string; requestId: string; answer: string }, caller?: RemoteCallerContext) => Promise<any>;
  listInbox: (caller?: RemoteCallerContext) => Promise<any[]>;
  resolveInbox: (params: { id: string; approved?: boolean; answer?: string; expectedContentHash?: string }, caller?: RemoteCallerContext) => Promise<any>;
  listWorkspaceFiles: (params: { workspacePath: string; relativePath?: string }, caller?: RemoteCallerContext) => Promise<any[]>;
  searchWorkspaceFiles?: (params: { workspacePath: string; query: string }, caller?: RemoteCallerContext) => Promise<any[]>;
  readWorkspaceFile: (params: { workspacePath: string; filePath: string }, caller?: RemoteCallerContext) => Promise<{
    path: string;
    name: string;
    size: number;
    mimeType?: string;
    isBinary?: boolean;
    contentText?: string;
    dataBase64?: string;
    previewOnly?: boolean;
    [key: string]: any;
  }>;
  previewWorkspaceFile?: (params: {
    workspacePath: string;
    filePath: string;
    page?: number;
    sheetIndex?: number;
    rowOffset?: number;
    rowLimit?: number;
    search?: string;
  }, caller?: RemoteCallerContext) => Promise<any>;
  readSessionAttachment?: (params: {
    sessionId: string;
    messageId: string;
    attachmentIndex: number;
    thumbnail?: boolean;
  }, caller?: RemoteCallerContext) => Promise<any>;
  previewSessionAttachment?: (params: {
    sessionId: string;
    messageId: string;
    attachmentIndex: number;
    page?: number;
    sheetIndex?: number;
    rowOffset?: number;
    rowLimit?: number;
    search?: string;
    thumbnail?: boolean;
  }, caller?: RemoteCallerContext) => Promise<any>;
  requestFileExport?: (params: any, caller?: RemoteCallerContext) => Promise<any>;
  approveFileExport?: (params: any, caller?: RemoteCallerContext) => Promise<any>;
  downloadApprovedExport?: (params: any, caller?: RemoteCallerContext) => Promise<any>;
}

export function createRemoteRelayManager(deps: RemoteRelayDeps) {
  const WS = deps.WebSocketImpl || globalThis.WebSocket;
  let state: RemoteRelayPersistedState | null = null;
  let loaded = false;
  let ws: WebSocket | null = null;
  let enabled = false;
  let relayUrl = "";
  let effectiveRelayUrl = "";
  let relayUrlSource: RelayUrlSource = "none";
  let authService: ExternalAuthService | null = deps.authService ?? null;
  let offAuthChange: (() => void) | null = null;
  let authIssuer = "";
  let lastAuthKey = "";
  const defaultRelayUrl = String(deps.defaultRelayUrl ?? process.env.DYWORKER_DEFAULT_RELAY_URL ?? "").trim();
  let hostName = os.hostname() || "DYWorker 桌面端";
  let connected = false;
  let connecting = false;
  let stopped = false;
  let lastError = "";
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let authRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let pairCode: RemoteRelayPublicState["pairCode"] = null;
  let pairCodePreapproved: RemoteGrantInput | null = null;
  const onlineDevices = new Set<string>();
  const push = deps.completionPush ?? createCompletionPush();
  // 仅在当前主机身份内存中保存，断网后仍可通知。重新配对或撤权后不继承。
  const pushDevices = new Map<string, { token: string; publicKey: string }>();
  const notifiedRuns = new Set<string>();
  const sharedKeys = new Map<string, Buffer>();
  const pendingPairRequests = new Map<string, { resolve: (val: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const pendingDeviceApprovals = new Map<string, RemotePendingDeviceRequest>();
  const reauthRequiredDevices = new Set<string>();
  let activeAccountSub = "";
  const ownerMismatchRetriedSubs = new Set<string>();
  let resolvedHardwareFingerprint: string | null = null;
  let policyMode: ManagedPolicyMode = "personal";
  let activePolicy: EnterpriseRemotePolicy = DEFAULT_PERSONAL_POLICY;
  let policyError = "";
  let secretStorageLocked = false;
  let secretStorageStatus: RemoteRelayPublicState["secretStorageStatus"] = "unavailable";
  let loadPromise: Promise<RemoteRelayPersistedState | null> | null = null;
  let persistChain: Promise<void> = Promise.resolve();

  const auditLogger = createRemoteAuditLogger({
    filePath: deps.auditFile || path.join(path.dirname(deps.stateFile), "remote-security-audit.jsonl"),
    getThresholds: () => activePolicy.anomalyThresholds,
    onAnomaly: (deviceId, info) => {
      const identity = getActiveIdentity();
      const dev = identity?.devices.find((d) => d.deviceId === deviceId);
      reauthRequiredDevices.add(deviceId);
      auditLogger.record({
        actorSub: dev?.grant?.userSub || activeAccountSub || "",
        deviceId,
        deviceName: dev?.deviceName || "",
        hostId: identity?.hostId || "",
        action: "security.anomaly",
        decision: "reauth",
        policyRule: "anomaly-threshold",
        reasonCode: "REAUTH_REQUIRED",
        count: info.counts?.reads || info.counts?.pages || 1,
      });
      if (connected && onlineDevices.has(deviceId)) {
        sendEncryptedRaw(deviceId, {
          kind: "event",
          event: "security.reauthRequired",
          data: {
            code: "REAUTH_REQUIRED",
            message: info.reason || "检测到异常高频访问，请先验证本人身份",
          },
        });
      }
      emitState();
    },
  });

  function secretStorageAvailable(): boolean {
    try {
      return Boolean(deps.secretStorage?.isEncryptionAvailable?.());
    } catch {
      return false;
    }
  }

  function encryptSecretField(plain: string): { value: string; encrypted: boolean } {
    if (!plain) return { value: "", encrypted: false };
    if (secretStorageAvailable()) {
      return {
        value: deps.secretStorage!.encryptString(plain).toString("base64"),
        encrypted: true,
      };
    }
    if (deps.allowPlaintextSecretsForTests) {
      secretStorageStatus = "plaintext-test";
      return { value: plain, encrypted: false };
    }
    if (deps.secretStorage) {
      throw Object.assign(new Error("系统安全存储不可用，已阻止将长期私密凭据降级为明文"), {
        code: "SECRET_STORAGE_UNAVAILABLE",
      });
    }
    // 未注入 secretStorage（如纯单元测试默认场景），明确标记而非声称已加密
    secretStorageStatus = "unavailable";
    return { value: plain, encrypted: false };
  }

  function decryptSecretField(value: string, encrypted: boolean): { ok: true; value: string } | { ok: false; error: string } {
    if (!value) return { ok: true, value: "" };
    if (!encrypted) return { ok: true, value };
    if (!secretStorageAvailable()) {
      return { ok: false, error: "系统安全存储不可用，无法解密长期私密凭据；已保留原文件且阻止降级" };
    }
    try {
      return { ok: true, value: deps.secretStorage!.decryptString(Buffer.from(value, "base64")) };
    } catch {
      return { ok: false, error: "系统安全存储解密失败，已保留原文件且阻止覆盖或降级为明文" };
    }
  }

  async function resolveHardwareFingerprint(): Promise<string> {
    if (resolvedHardwareFingerprint !== null) return resolvedHardwareFingerprint;
    let fp = "";
    try {
      if (typeof deps.machineFingerprint === "function") {
        fp = String((await deps.machineFingerprint()) || "").trim().slice(0, 64);
      } else if (typeof deps.machineFingerprint === "string") {
        fp = deps.machineFingerprint.trim().slice(0, 64);
      } else {
        fp = await detectMachineFingerprint(deps.platform || process.platform);
      }
    } catch {
      fp = "";
    }
    resolvedHardwareFingerprint = fp;
    return fp;
  }

  function getHostFingerprint(): string {
    return String(state?.machineFingerprint || resolvedHardwareFingerprint || "").trim();
  }

  function createIdentity(): RemoteRelayIdentity {
    const keys = generateX25519KeyPair();
    return {
      hostId: crypto.randomUUID(),
      hostSecret: crypto.randomBytes(32).toString("hex"),
      privateKeyPem: keys.privateKeyPem,
      publicKeyBase64: keys.publicKeyBase64,
      devices: [],
    };
  }

  function normalizeGrant(raw: any, device: { deviceId: string; deviceName: string; publicKey: string }, hostId: string, hostFingerprint: string): RemoteDeviceGrant {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.workspaces)) {
      return createLegacyNeedsScopeGrant({
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        publicKey: device.publicKey,
        hostId,
        hostFingerprint,
      });
    }
    const statusRaw = String(raw.status || "legacy-needs-scope");
    const validStatuses: RemoteDeviceGrantStatus[] = ["pending", "approved", "legacy-needs-scope", "revoked", "expired"];
    const status: RemoteDeviceGrantStatus = validStatuses.includes(statusRaw as RemoteDeviceGrantStatus)
      ? (statusRaw as RemoteDeviceGrantStatus)
      : "legacy-needs-scope";
    const workspaces = normalizeWorkspaceList(raw.workspaces);
    const effectiveStatus: RemoteDeviceGrantStatus =
      status === "approved" && workspaces.length === 0 ? "legacy-needs-scope" : status;
    return {
      issuer: String(raw.issuer || "").trim().replace(/\/+$/, ""),
      userSub: String(raw.userSub || "").trim(),
      hostId: String(raw.hostId || hostId),
      hostFingerprint: String(raw.hostFingerprint || hostFingerprint),
      deviceId: device.deviceId,
      publicKey: String(raw.publicKey || device.publicKey),
      deviceName: String(raw.deviceName || device.deviceName),
      status: effectiveStatus,
      workspaces,
      actions: normalizeActions(raw.actions, effectiveStatus === "approved" ? DEFAULT_DAILY_ACTIONS : { ...DEFAULT_DAILY_ACTIONS, viewSessions: false, sendMessages: false, createSessions: false, uploadAttachments: false, cancelTasks: false, browseFiles: false, previewFiles: false, approveTasks: false }),
      maxClassification: normalizeClassification(raw.maxClassification, "internal"),
      deviceTrust: normalizeDeviceTrust(raw.deviceTrust),
      ...(raw.approvedAt ? { approvedAt: String(raw.approvedAt) } : {}),
      ...(raw.approvedBy ? { approvedBy: String(raw.approvedBy) } : {}),
      ...(raw.expiresAt ? { expiresAt: String(raw.expiresAt) } : {}),
      ...(raw.revokedAt ? { revokedAt: String(raw.revokedAt) } : {}),
      ...(raw.revokeReason ? { revokeReason: String(raw.revokeReason) } : {}),
      grantVersion: Math.max(1, Number(raw.grantVersion) || 1),
    };
  }

  function normalizeIdentity(raw: any, hostFingerprint = ""): { ok: true; identity: RemoteRelayIdentity; needsReencrypt: boolean } | { ok: false; error: string } {
    if (!raw?.hostId || !raw?.hostSecret || !raw?.privateKeyPem || !raw?.publicKeyBase64) {
      return { ok: false, error: "身份数据不完整" };
    }
    const decSecret = decryptSecretField(String(raw.hostSecret), raw.hostSecretEncrypted === true);
    if (decSecret.ok === false) return { ok: false, error: decSecret.error };
    const decPriv = decryptSecretField(String(raw.privateKeyPem), raw.privateKeyEncrypted === true);
    if (decPriv.ok === false) return { ok: false, error: decPriv.error };
    const hostId = String(raw.hostId);
    const devices: RemotePairedDevice[] = (Array.isArray(raw.devices) ? raw.devices : [])
      .filter((d: any) => d && d.deviceId && d.publicKey && d.tokenHash)
      .map((d: any) => {
        const deviceId = String(d.deviceId);
        const deviceName = String(d.deviceName || "iOS 设备");
        const publicKey = String(d.publicKey);
        return {
          deviceId,
          deviceName,
          publicKey,
          tokenHash: String(d.tokenHash),
          pairedAt: String(d.pairedAt || new Date().toISOString()),
          ...(d.lastSeenAt ? { lastSeenAt: String(d.lastSeenAt) } : {}),
          grant: normalizeGrant(d.grant, { deviceId, deviceName, publicKey }, hostId, hostFingerprint),
        };
      });
    const revokedDevices = Array.isArray(raw.revokedDevices)
      ? raw.revokedDevices
          .filter((r: any) => r && r.deviceId)
          .map((r: any) => ({
            deviceId: String(r.deviceId),
            publicKey: String(r.publicKey || ""),
            revokedAt: String(r.revokedAt || new Date().toISOString()),
            ...(r.reason ? { reason: String(r.reason) } : {}),
          }))
      : [];
    const needsReencrypt = secretStorageAvailable() && (raw.hostSecretEncrypted !== true || raw.privateKeyEncrypted !== true);
    return {
      ok: true,
      needsReencrypt,
      identity: {
        hostId,
        hostSecret: decSecret.value,
        privateKeyPem: decPriv.value,
        publicKeyBase64: String(raw.publicKeyBase64),
        devices,
        ...(revokedDevices.length > 0 ? { revokedDevices } : {}),
      },
    };
  }

  function getActiveIdentity(): RemoteRelayIdentity | null {
    if (!state) return null;
    if (activeAccountSub) {
      return state.accountStates?.[activeAccountSub] || null;
    }
    return state;
  }

  async function ensureActiveIdentity(sub: string): Promise<RemoteRelayIdentity | null> {
    await ensureLoaded();
    if (secretStorageLocked || !state) return null;
    if (sub !== activeAccountSub) {
      sharedKeys.clear();
      pushDevices.clear();
      activeAccountSub = sub;
    }
    if (sub) {
      if (!state.accountStates) state.accountStates = {};
      if (!state.accountStates[sub]) {
        state.accountStates[sub] = createIdentity();
        await persist();
      }
      return state.accountStates[sub];
    }
    return state;
  }

  async function rotateActiveAccountIdentity(): Promise<void> {
    if (!activeAccountSub || !state || secretStorageLocked) return;
    const sub = activeAccountSub;
    closeSocket();
    sharedKeys.clear();
    onlineDevices.clear();
    if (!state.accountStates) state.accountStates = {};
    state.accountStates[sub] = createIdentity();
    await persist();
    lastError = "";
    reconnectAttempt = 0;
    emitState();
    void connect();
  }

  function serializeIdentityForDisk(identity: RemoteRelayIdentity): RemoteRelayIdentity {
    const encSecret = encryptSecretField(identity.hostSecret);
    const encPriv = encryptSecretField(identity.privateKeyPem);
    return {
      hostId: identity.hostId,
      hostSecret: encSecret.value,
      hostSecretEncrypted: encSecret.encrypted,
      privateKeyPem: encPriv.value,
      privateKeyEncrypted: encPriv.encrypted,
      publicKeyBase64: identity.publicKeyBase64,
      devices: identity.devices,
      ...(identity.revokedDevices?.length ? { revokedDevices: identity.revokedDevices } : {}),
    };
  }

  async function refreshManagedPolicy() {
    const resolution = await resolveManagedPolicy({
      policyFilePath: deps.managedPolicyFilePath ?? process.env.DYWORKER_MANAGED_POLICY_FILE ?? "",
      managedPolicyProvider: deps.managedPolicyProvider ?? null,
      persistedManagedMarker: Boolean(state?.managedMarker),
      trustedPublicKeyPem: deps.trustedPolicyPublicKeyPem || "",
    });
    policyMode = resolution.mode;
    activePolicy = resolution.policy;
    policyError = resolution.error || "";
    if (resolution.mode === "managed" && state && !state.managedMarker && !secretStorageLocked) {
      state.managedMarker = true;
      await persist().catch(() => {});
    }
    return resolution;
  }

  async function loadStateFromDisk(): Promise<RemoteRelayPersistedState | null> {
    const hardwareFp = await resolveHardwareFingerprint();
    let rawText = "";
    try {
      rawText = await fs.readFile(deps.stateFile, "utf8");
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        // 文件存在但无法读取时，不做静默覆盖
        secretStorageLocked = true;
        secretStorageStatus = "locked";
        lastError = `无法读取远程设备状态文件，已保留原文件：${err instanceof Error ? err.message : String(err)}`;
        loaded = true;
        return null;
      }
      // 首次使用
      state = {
        ...createIdentity(),
        schemaVersion: 2,
        machineFingerprint: hardwareFp || crypto.randomBytes(16).toString("hex"),
      };
      try {
        await persist();
        loaded = true;
      } catch (persistErr: any) {
        if (persistErr?.code === "SECRET_STORAGE_UNAVAILABLE") {
          secretStorageLocked = true;
          secretStorageStatus = "locked";
          loaded = true;
        }
        lastError = persistErr instanceof Error ? persistErr.message : String(persistErr);
      }
      return state;
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      // 文件损坏时保留原文件供恢复，不静默清空撤销记录
      secretStorageLocked = true;
      secretStorageStatus = "locked";
      lastError = "远程设备状态文件格式损坏，已保留原文件并阻止不安全启动";
      loaded = true;
      return null;
    }

    const storedFp = String(parsed?.machineFingerprint || "").trim();
    const nextFp = storedFp || hardwareFp || crypto.randomBytes(16).toString("hex");
    const rootNormalized = normalizeIdentity(parsed, nextFp);
    if (rootNormalized.ok === false) {
      // 解密失败或安全存储不可用：保留原文件、不重建身份、不降级明文
      secretStorageLocked = true;
      secretStorageStatus = "locked";
      lastError = rootNormalized.error;
      loaded = true;
      return null;
    }

    // 跨机拷贝检测：若已记录指纹且与本机硬件指纹不同，自动重建身份以防撞 hostId 互踢
    // 保留 managedMarker，防止通过拷贝文件逃逸单位受管约束
    if (hardwareFp && storedFp && storedFp !== hardwareFp) {
      state = {
        ...createIdentity(),
        schemaVersion: 2,
        machineFingerprint: hardwareFp,
        ...(parsed?.managedMarker ? { managedMarker: true } : {}),
      };
      loaded = true;
      await persist();
      return state;
    }

    const accountStates: Record<string, RemoteRelayIdentity> = {};
    let anyNeedsReencrypt = rootNormalized.needsReencrypt;
    if (parsed?.accountStates && typeof parsed.accountStates === "object") {
      for (const [sub, entry] of Object.entries(parsed.accountStates)) {
        const cleanSub = String(sub || "").trim();
        if (!cleanSub) continue;
        const normalized = normalizeIdentity(entry, nextFp);
        if (normalized.ok === false) {
          secretStorageLocked = true;
          secretStorageStatus = "locked";
          lastError = normalized.error;
          loaded = true;
          return null;
        }
        accountStates[cleanSub] = normalized.identity;
        if (normalized.needsReencrypt) anyNeedsReencrypt = true;
      }
    }

    state = {
      ...rootNormalized.identity,
      schemaVersion: 2,
      secretsEncrypted: secretStorageAvailable(),
      machineFingerprint: nextFp,
      ...(parsed?.managedMarker ? { managedMarker: true } : {}),
      ...(Object.keys(accountStates).length > 0 ? { accountStates } : {}),
    };
    secretStorageStatus = secretStorageAvailable()
      ? "encrypted"
      : deps.allowPlaintextSecretsForTests
        ? "plaintext-test"
        : "unavailable";
    loaded = true;
    if (!storedFp || anyNeedsReencrypt || Number(parsed?.schemaVersion || 0) < 2) {
      await persist().catch((persistErr: any) => {
        if (persistErr?.code === "SECRET_STORAGE_UNAVAILABLE") {
          secretStorageLocked = true;
          secretStorageStatus = "locked";
        }
        lastError = persistErr instanceof Error ? persistErr.message : String(persistErr);
      });
    }
    return state;
  }

  function ensureLoaded(): Promise<RemoteRelayPersistedState | null> {
    if (loaded && (state || secretStorageLocked)) return Promise.resolve(state);
    if (loadPromise) return loadPromise;
    loadPromise = loadStateFromDisk().finally(() => {
      loadPromise = null;
    });
    return loadPromise;
  }

  function persist(): Promise<void> {
    const run = async () => {
      if (!state || secretStorageLocked) return;
      const serializedRoot = serializeIdentityForDisk(state);
      const diskState: RemoteRelayPersistedState = {
        ...serializedRoot,
        schemaVersion: 2,
        secretsEncrypted: Boolean(serializedRoot.hostSecretEncrypted && serializedRoot.privateKeyEncrypted),
        machineFingerprint: state.machineFingerprint,
        ...(state.managedMarker ? { managedMarker: true } : {}),
      };
      if (state.accountStates && Object.keys(state.accountStates).length > 0) {
        diskState.accountStates = {};
        for (const [sub, entry] of Object.entries(state.accountStates)) {
          diskState.accountStates[sub] = serializeIdentityForDisk(entry);
        }
      }
      if (diskState.secretsEncrypted) secretStorageStatus = "encrypted";
      await fs.mkdir(path.dirname(deps.stateFile), { recursive: true });
      const tmp = `${deps.stateFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(tmp, JSON.stringify(diskState, null, 2), { encoding: "utf8", mode: 0o600 });
        await fs.rename(tmp, deps.stateFile);
        await fs.chmod(deps.stateFile, 0o600).catch(() => {});
      } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
    };
    const next = persistChain.catch(() => {}).then(run);
    persistChain = next;
    return next;
  }

  function getSharedKey(deviceId: string): Buffer | null {
    const cached = sharedKeys.get(deviceId);
    if (cached) return cached;
    const identity = getActiveIdentity();
    const dev = identity?.devices.find((d) => d.deviceId === deviceId);
    if (!dev || !identity) return null;
    try {
      const key = deriveSharedKey(identity.privateKeyPem, dev.publicKey);
      sharedKeys.set(deviceId, key);
      return key;
    } catch {
      return null;
    }
  }

  function readAuthSnapshot() {
    if (!authService) return null;
    const raw = authService.getState?.() || {};
    const loggedIn = raw.status === "logged-in" || raw.status === "renewing";
    const userSub = String(raw.user?.sub || "");
    const userName = String(raw.user?.name || "");
    const issuer = String(raw.issuer || "").trim().replace(/\/+$/, "");
    const rawExp = Number(raw.expiresAt || 0);
    const expiresAtMs = rawExp > 0 ? (rawExp > 1e12 ? rawExp : rawExp * 1000) : 0;
    return { loggedIn, userSub, userName, issuer, expiresAtMs };
  }

  function bindAuthChangeListener() {
    offAuthChange?.();
    offAuthChange = null;
    if (!authService?.onChange) return;
    const unsubscribe = authService.onChange(() => {
      if (stopped) return;
      void syncSettings().catch(() => {});
    });
    if (typeof unsubscribe === "function") {
      offAuthChange = unsubscribe;
    }
  }

  function buildDeviceGrantFromInput(
    base: {
      deviceId: string;
      deviceName: string;
      publicKey: string;
      userSub: string;
      issuer: string;
      hostId: string;
      hostFingerprint: string;
      prevVersion?: number;
    },
    input: RemoteGrantInput,
  ): RemoteDeviceGrant {
    const wsCheck = validateGrantWorkspaces(input.workspaces, activePolicy);
    if (wsCheck.ok === false) {
      throw new Error(wsCheck.error);
    }
    const workspaces = wsCheck.workspaces;
    const requestedExpires = input.expiresAt
      ? input.expiresAt
      : input.ttlHours && input.ttlHours > 0
        ? new Date(Date.now() + input.ttlHours * 3600_000).toISOString()
        : undefined;
    const expiresAt = clampGrantExpiry(requestedExpires, activePolicy);
    const caps = computePolicyCaps(activePolicy, policyMode);
    const rawActions = normalizeActions(input.actions, DEFAULT_DAILY_ACTIONS);
    for (const key of ALL_ACTION_KEYS) {
      rawActions[key] = Boolean(rawActions[key]) && Boolean(caps.maxActions[key]);
    }
    // 设备级静态授权永不允许常驻开启下载原件与外发/分享
    rawActions.downloadOriginal = false;
    rawActions.exportOrShare = false;
    rawActions.copyContent = Boolean(rawActions.copyContent && caps.allowCopyPreview);

    return {
      issuer: base.issuer,
      userSub: base.userSub,
      hostId: base.hostId,
      hostFingerprint: base.hostFingerprint,
      deviceId: base.deviceId,
      publicKey: base.publicKey,
      deviceName: base.deviceName,
      status: "approved",
      workspaces,
      actions: rawActions,
      maxClassification: normalizeClassification(input.maxClassification, "internal"),
      deviceTrust: normalizeDeviceTrust(input.deviceTrust),
      approvedAt: new Date().toISOString(),
      approvedBy: String(input.approvedBy || "desktop-owner").slice(0, 64),
      ...(expiresAt ? { expiresAt } : {}),
      grantVersion: (base.prevVersion || 0) + 1,
    };
  }

  function buildCallerContext(device: RemotePairedDevice, requestId = ""): RemoteCallerContext | null {
    const identity = getActiveIdentity();
    if (!identity || !device.grant) return null;
    const effective = computeEffectiveGrant(activePolicy, device.grant);
    return {
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      userSub: device.grant.userSub || activeAccountSub || "",
      issuer: device.grant.issuer || authIssuer || "",
      hostId: identity.hostId,
      grant: device.grant,
      effective,
      policy: activePolicy,
      mode: policyMode,
      requestId,
    };
  }

  function isDeviceAuthorizedForAction(
    deviceId: string,
    requiredAction?: keyof RemoteDeviceActions,
    targetWorkspacePath = "",
    allowWhenReauthRequired = false,
  ): { ok: true; device: RemotePairedDevice; caller: RemoteCallerContext } | { ok: false; code: string; error: string } {
    const identity = getActiveIdentity();
    if (!identity) {
      return { ok: false, code: "HOST_LOCKED", error: lastError || "主机身份未就绪" };
    }
    const dev = identity.devices.find((d) => d.deviceId === deviceId);
    if (!dev) {
      return { ok: false, code: "DEVICE_REVOKED", error: "设备未授权或已被移除" };
    }
    const authSnap = readAuthSnapshot();
    const check = evaluateDeviceAccess({
      grant: dev.grant,
      policy: activePolicy,
      mode: policyMode,
      expectedHostId: identity.hostId,
      expectedIssuer: authService && authSnap?.loggedIn ? authIssuer : "",
      expectedUserSub: authService && authSnap?.loggedIn ? authSnap.userSub : "",
      presentedPublicKey: dev.publicKey,
      requiredAction,
      targetWorkspacePath,
    });
    if (check.ok === false) {
      return { ok: false, code: check.code, error: check.error };
    }
    if (!allowWhenReauthRequired && reauthRequiredDevices.has(deviceId)) {
      return { ok: false, code: "REAUTH_REQUIRED", error: "检测到异常访问或策略要求，请先在手机上验证本人身份" };
    }
    const caller = buildCallerContext(dev);
    if (!caller) return { ok: false, code: "DEVICE_UNAUTHORIZED", error: "无法建立设备授权上下文" };
    return { ok: true, device: dev, caller };
  }

  function getPublicState(): RemoteRelayPublicState {
    const now = Date.now();
    if (pairCode && pairCode.expiresAt <= now) {
      pairCode = null;
      pairCodePreapproved = null;
    }
    const authSnap = readAuthSnapshot();
    const identity = getActiveIdentity();
    const hostFingerprint = getHostFingerprint();
    return {
      enabled,
      relayUrl: sanitizeUrlForDisplayAndLog(relayUrl),
      effectiveRelayUrl: sanitizeUrlForDisplayAndLog(effectiveRelayUrl),
      relayUrlSource,
      hostId: identity?.hostId || "",
      ...(hostFingerprint ? { hostFingerprint } : {}),
      hostName,
      connected,
      connecting,
      lastError,
      managementMode: policyMode,
      policyCaps: computePolicyCaps(activePolicy, policyMode),
      ...(activePolicy.managed ? { orgName: activePolicy.orgName, policyVersion: activePolicy.policyVersion } : {}),
      ...(policyError ? { policyError } : {}),
      ...(secretStorageLocked ? { secretStorageLocked: true } : {}),
      secretStorageStatus,
      ...(authSnap
        ? {
            auth: {
              available: true,
              loggedIn: authSnap.loggedIn,
              userSub: authSnap.userSub,
              userName: authSnap.userName,
            },
          }
        : {}),
      pairCode: pairCode
        ? {
            ...pairCode,
            ...(pairCode.qrRelayUrl ? { qrRelayUrl: sanitizeUrlForDisplayAndLog(pairCode.qrRelayUrl) } : {}),
          }
        : null,
      pendingRequests: [...pendingDeviceApprovals.values()].map((p) => ({
        reqId: p.reqId,
        mode: p.mode,
        deviceId: p.deviceId,
        deviceName: p.deviceName,
        deviceFingerprint: p.deviceFingerprint,
        userSub: p.userSub,
        reason: p.reason,
        requestedAt: p.requestedAt,
      })),
      devices: (identity?.devices || []).map((d) => {
        const grant = d.grant || createLegacyNeedsScopeGrant({
          deviceId: d.deviceId,
          deviceName: d.deviceName,
          publicKey: d.publicKey,
          hostId: identity?.hostId || "",
          hostFingerprint,
        });
        const effective = computeEffectiveGrant(activePolicy, grant);
        const expired = grant.status === "approved" && isGrantExpired(grant);
        const status: RemoteDeviceGrantStatus = expired ? "expired" : grant.status;
        return {
          deviceId: d.deviceId,
          deviceName: d.deviceName,
          deviceFingerprint: shortKeyFingerprint(d.publicKey),
          pairedAt: d.pairedAt,
          ...(d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {}),
          online: onlineDevices.has(d.deviceId),
          status,
          workspaces: effective.workspaces,
          actions: effective.actions,
          maxClassification: effective.maxClassification,
          deviceTrust: grant.deviceTrust,
          ...(grant.expiresAt ? { expiresAt: grant.expiresAt } : {}),
          needsScopeUpgrade: status === "legacy-needs-scope",
          ...(reauthRequiredDevices.has(d.deviceId) ? { reauthRequired: true } : {}),
        };
      }),
      recentActivities: auditLogger.getRecentActivities(),
      anomalyAlerts: auditLogger.getAlerts(),
    };
  }

  function clearTimers() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (authRefreshTimer) {
      clearTimeout(authRefreshTimer);
      authRefreshTimer = null;
    }
  }

  function sendRaw(obj: any): boolean {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  function sendEncryptedRaw(deviceId: string, payload: any, id = ""): boolean {
    const identity = getActiveIdentity();
    if (!identity || !connected || !onlineDevices.has(deviceId)) return false;
    const key = getSharedKey(deviceId);
    if (!key) return false;
    try {
      const envelope: E2EEEnvelope = encryptJson(key, payload);
      return sendRaw({
        type: "envelope",
        id: id || crypto.randomUUID(),
        hostId: identity.hostId,
        deviceId,
        payload: envelope,
      });
    } catch {
      return false;
    }
  }

  function sendEncrypted(deviceId: string, payload: any, id = "", opts?: { requiredAction?: keyof RemoteDeviceActions; targetWorkspacePath?: string; allowWhenReauthRequired?: boolean }): boolean {
    // 发出前二次复核：防止处理期间撤权、过期或缩减目录范围后仍然返回数据
    const check = isDeviceAuthorizedForAction(
      deviceId,
      opts?.requiredAction,
      opts?.targetWorkspacePath || "",
      Boolean(opts?.allowWhenReauthRequired),
    );
    if (!check.ok) return false;
    return sendEncryptedRaw(deviceId, payload, id);
  }

  function broadcastEventToAuthorized(
    event: string,
    data: any,
    opts?: { workspacePath?: string; requiredAction?: keyof RemoteDeviceActions; pushing?: Set<string> },
  ) {
    if (!connected || onlineDevices.size === 0) return;
    for (const deviceId of [...onlineDevices]) {
      const check = isDeviceAuthorizedForAction(
        deviceId,
        opts?.requiredAction ?? "viewSessions",
        opts?.workspacePath || "",
      );
      if (!check.ok) continue;
      const sanitized = deps.sanitizeOutgoingEvent
        ? deps.sanitizeOutgoingEvent(event, data, check.caller)
        : data;
      if (sanitized === null) continue;
      const outgoing = opts?.pushing?.has(deviceId) ? { ...sanitized, pushPending: true } : sanitized;
      sendEncryptedRaw(deviceId, { kind: "event", event, data: outgoing });
    }
  }

  function requiredActionForMethod(method: string): keyof RemoteDeviceActions | undefined {
    switch (method) {
      case "host.info":
      case "security.confirmReauth":
        return undefined;
      case "notifications.register":
      case "sessions.list":
      case "sessions.get":
      case "sessions.process":
      case "inbox.list":
        return "viewSessions";
      case "sessions.create":
      case "sessions.forkSafe":
        return "createSessions";
      case "sessions.models":
      case "agent.send":
        return "sendMessages";
      case "agent.cancel":
        return "cancelTasks";
      case "agent.resolveApproval":
      case "agent.resolveQuestion":
      case "inbox.resolve":
        return "approveTasks";
      case "workspace.listFiles":
      case "workspace.searchFiles":
        return "browseFiles";
      case "workspace.readFile":
      case "workspace.previewFile":
      case "sessions.readAttachment":
      case "sessions.previewAttachment":
        return "previewFiles";
      case "files.requestExport":
      case "files.approveExport":
      case "files.downloadApproved":
        return "previewFiles";
      default:
        return undefined;
    }
  }

  async function resolveTargetWorkspaceForRpc(method: string, params: any): Promise<string> {
    if (params?.workspacePath && ["sessions.create", "workspace.listFiles", "workspace.searchFiles", "workspace.readFile", "workspace.previewFile", "files.requestExport", "files.downloadApproved"].includes(method)) {
      return String(params.workspacePath || "").trim();
    }
    if (params?.sessionId && deps.resolveSessionScope) {
      const scope = await Promise.resolve(deps.resolveSessionScope(String(params.sessionId))).catch(() => null);
      if (scope?.workspacePath) return String(scope.workspacePath).trim();
    }
    if (method === "inbox.resolve" && params?.id) {
      const rawId = String(params.id);
      if (rawId.startsWith("live:approval:") || rawId.startsWith("live:question:")) {
        const prefix = rawId.startsWith("live:approval:") ? "live:approval:" : "live:question:";
        const rest = rawId.slice(prefix.length);
        const sep = rest.indexOf(":");
        if (sep > 0 && deps.resolveSessionScope) {
          const scope = await Promise.resolve(deps.resolveSessionScope(rest.slice(0, sep))).catch(() => null);
          if (scope?.workspacePath) return String(scope.workspacePath).trim();
        }
      }
    }
    return "";
  }

  async function dispatchRpc(method: string, params: any = {}, caller: RemoteCallerContext) {
    switch (method) {
      case "host.info":
        return { ...await deps.getHostInfo(caller), ...(push ? { supportsPush: true } : {}) };
      case "notifications.register": {
        const token = params?.token;
        if (token === "") {
          pushDevices.delete(caller.deviceId);
          return { ok: true };
        }
        const device = getActiveIdentity()?.devices.find(d => d.deviceId === caller.deviceId);
        if (!push || !device || typeof token !== "string" || !/^(?:[0-9a-f]{2}){16,256}$/.test(token)) {
          throw new Error("无法注册任务提醒");
        }
        pushDevices.set(caller.deviceId, { token, publicKey: device.publicKey });
        return { ok: true };
      }
      case "security.confirmReauth": {
        if (params?.verified === true) {
          reauthRequiredDevices.delete(caller.deviceId);
          auditLogger.clearDeviceWindow(caller.deviceId);
          auditLogger.record({
            actorSub: caller.userSub,
            deviceId: caller.deviceId,
            deviceName: caller.deviceName,
            hostId: caller.hostId,
            action: "security.confirmReauth",
            decision: "allow",
            policyRule: "reauth",
            reasonCode: "REAUTH_VERIFIED",
          });
          emitState();
          return { ok: true, reauthRequired: false };
        }
        return { ok: false, error: "本人身份验证未通过" };
      }
      case "sessions.list": {
        const sessions = await deps.listSessions(caller);
        return { sessions };
      }
      case "sessions.models": {
        const sessionId = String(params?.sessionId || "").trim();
        if (!sessionId || !deps.listSessionModels) throw new Error("无法读取会话模型");
        return deps.listSessionModels(sessionId, caller);
      }
      case "sessions.process": {
        const sessionId = String(params?.sessionId || "").trim();
        const messageId = String(params?.messageId || "").trim();
        if (!sessionId || !messageId || !deps.readProcess) throw new Error("无法读取处理过程");
        return deps.readProcess(sessionId, messageId, params.version, params.offset, caller);
      }
      case "sessions.get": {
        const sessionId = String(params?.sessionId || "").trim();
        if (!sessionId) throw new Error("缺少 sessionId");
        const session = await deps.getSession(sessionId, caller);
        if (!session) throw new Error("未找到指定会话或无权访问");
        return { session };
      }
      case "sessions.forkSafe": {
        const sessionId = String(params?.sessionId || "").trim();
        if (!sessionId) throw new Error("缺少 sessionId");
        if (!deps.forkSafeSession) throw new Error("当前桌面端版本不支持新建安全会话");
        const session = await deps.forkSafeSession({
          sessionId,
          title: params?.title ? String(params.title).slice(0, 80) : undefined,
        }, caller);
        return { session };
      }
      case "sessions.readAttachment": {
        const sessionId = String(params?.sessionId || "").trim();
        const messageId = String(params?.messageId || "").trim();
        const attachmentIndex = Number(params?.attachmentIndex);
        if (!sessionId || !messageId || !Number.isInteger(attachmentIndex) || attachmentIndex < 0) {
          throw new Error("附件读取参数无效");
        }
        if (!deps.readSessionAttachment) {
          throw new Error("当前桌面端版本不支持读取消息附件");
        }
        auditLogger.trackAccess(caller.deviceId, caller.deviceName, "read", 1);
        return deps.readSessionAttachment({
          sessionId,
          messageId,
          attachmentIndex,
          thumbnail: params?.thumbnail !== false,
        }, caller);
      }
      case "sessions.previewAttachment": {
        const sessionId = String(params?.sessionId || "").trim();
        const messageId = String(params?.messageId || "").trim();
        const attachmentIndex = Number(params?.attachmentIndex);
        if (!sessionId || !messageId || !Number.isInteger(attachmentIndex) || attachmentIndex < 0) {
          throw new Error("附件预览参数无效");
        }
        if (!deps.previewSessionAttachment) {
          throw new Error("当前桌面端版本不支持安全附件预览");
        }
        auditLogger.trackAccess(caller.deviceId, caller.deviceName, "page", 1);
        return deps.previewSessionAttachment({
          sessionId,
          messageId,
          attachmentIndex,
          page: params?.page ? Number(params.page) : undefined,
          sheetIndex: params?.sheetIndex !== undefined ? Number(params.sheetIndex) : undefined,
          rowOffset: params?.rowOffset !== undefined ? Number(params.rowOffset) : undefined,
          rowLimit: params?.rowLimit !== undefined ? Number(params.rowLimit) : undefined,
          search: params?.search ? String(params.search) : undefined,
          thumbnail: params?.thumbnail === true,
        }, caller);
      }
      case "sessions.create": {
        const workspacePath = String(params?.workspacePath || "").trim();
        if (!workspacePath) throw new Error("请选择工作区目录");
        const session = await deps.createSession({
          workspacePath,
          title: params?.title ? String(params.title).slice(0, 80) : undefined,
        }, caller);
        return { session };
      }
      case "agent.send": {
        const sessionId = String(params?.sessionId || "").trim();
        const prompt = String(params?.prompt || "").trim();
        const attachments = Array.isArray(params?.attachments) ? params.attachments : [];
        if (!sessionId) throw new Error("缺少 sessionId");
        if (!prompt && attachments.length === 0) throw new Error("消息内容不能为空");
        if (attachments.length > 0 && !caller.effective.actions.uploadAttachments) {
          throw Object.assign(new Error("当前设备未被允许上传任务附件"), { code: "PERMISSION_DENIED" });
        }
        return deps.sendAgentPrompt({
          sessionId,
          prompt,
          ...(params?.modelChoice !== undefined ? { modelChoice: params.modelChoice } : {}),
          ...(params?.clientRequestId ? { clientRequestId: String(params.clientRequestId).slice(0, 128) } : {}),
          attachments,
        }, caller);
      }
      case "agent.cancel": {
        const sessionId = String(params?.sessionId || "").trim();
        if (!sessionId) throw new Error("缺少 sessionId");
        return deps.cancelAgent({ sessionId, runId: params?.runId ? String(params.runId) : undefined }, caller);
      }
      case "agent.resolveApproval": {
        const sessionId = String(params?.sessionId || "").trim();
        const actionId = String(params?.actionId || "").trim();
        if (!sessionId || !actionId) throw new Error("审批参数不完整");
        return deps.resolveApproval({
          sessionId,
          actionId,
          approved: Boolean(params?.approved),
          ...(params?.expectedContentHash ? { expectedContentHash: String(params.expectedContentHash) } : {}),
        }, caller);
      }
      case "agent.resolveQuestion": {
        const sessionId = String(params?.sessionId || "").trim();
        const requestId = String(params?.requestId || "").trim();
        const answer = String(params?.answer || "");
        if (!sessionId || !requestId) throw new Error("提问参数不完整");
        return deps.resolveQuestion({ sessionId, requestId, answer }, caller);
      }
      case "inbox.list": {
        const items = await deps.listInbox(caller);
        return { items };
      }
      case "inbox.resolve": {
        const id = String(params?.id || "").trim();
        if (!id) throw new Error("缺少收件箱条目 ID");
        return deps.resolveInbox({
          id,
          ...(params?.approved !== undefined ? { approved: Boolean(params.approved) } : {}),
          ...(params?.answer !== undefined ? { answer: String(params.answer) } : {}),
          ...(params?.expectedContentHash ? { expectedContentHash: String(params.expectedContentHash) } : {}),
        }, caller);
      }
      case "workspace.listFiles": {
        const workspacePath = String(params?.workspacePath || "").trim();
        if (!workspacePath) throw new Error("缺少工作区路径");
        const entries = await deps.listWorkspaceFiles({
          workspacePath,
          relativePath: params?.relativePath ? String(params.relativePath) : "",
        }, caller);
        return { entries };
      }
      case "workspace.searchFiles": {
        const workspacePath = String(params?.workspacePath || "").trim();
        const query = String(params?.query || "").trim();
        if (!workspacePath) throw new Error("缺少工作区路径");
        if (!deps.searchWorkspaceFiles) throw new Error("当前桌面端版本不支持工作区搜索");
        const entries = await deps.searchWorkspaceFiles({ workspacePath, query }, caller);
        return { entries };
      }
      case "workspace.readFile": {
        const workspacePath = String(params?.workspacePath || "").trim();
        const filePath = String(params?.filePath || "").trim();
        if (!workspacePath || !filePath) throw new Error("缺少文件路径");
        auditLogger.trackAccess(caller.deviceId, caller.deviceName, "read", 1);
        const file = await deps.readWorkspaceFile({ workspacePath, filePath }, caller);
        if (file.size > MAX_REMOTE_FILE_BYTES && !file.previewOnly) {
          throw new Error(`文件超过 8MB 预览上限（${Math.round(file.size / 1024 / 1024)}MB）`);
        }
        const mimeType = file.mimeType || guessMimeType(file.path);
        const binary = file.isBinary ?? isBinaryMime(mimeType, file.path);
        return { ...file, mimeType, isBinary: binary };
      }
      case "workspace.previewFile": {
        const workspacePath = String(params?.workspacePath || "").trim();
        const filePath = String(params?.filePath || "").trim();
        if (!workspacePath || !filePath) throw new Error("缺少文件路径");
        if (!deps.previewWorkspaceFile) throw new Error("当前桌面端版本不支持安全分页预览");
        auditLogger.trackAccess(caller.deviceId, caller.deviceName, "page", 1);
        return deps.previewWorkspaceFile({
          workspacePath,
          filePath,
          page: params?.page ? Number(params.page) : undefined,
          sheetIndex: params?.sheetIndex !== undefined ? Number(params.sheetIndex) : undefined,
          rowOffset: params?.rowOffset !== undefined ? Number(params.rowOffset) : undefined,
          rowLimit: params?.rowLimit !== undefined ? Number(params.rowLimit) : undefined,
          search: params?.search ? String(params.search) : undefined,
        }, caller);
      }
      case "files.requestExport": {
        if (!caller.effective.allowDownloadOriginal || !caller.policy.approvalAuthority?.trusted) {
          throw Object.assign(new Error("当前未启用经可信单位审批的原件外发与下载能力"), { code: "ORIGINAL_DOWNLOAD_DISABLED" });
        }
        if (!deps.requestFileExport) throw new Error("当前未启用原件外发审批服务");
        return deps.requestFileExport(params, caller);
      }
      case "files.approveExport": {
        if (!caller.effective.allowDownloadOriginal || !caller.policy.approvalAuthority?.trusted) {
          throw Object.assign(new Error("当前未启用经可信单位审批的原件外发与下载能力"), { code: "ORIGINAL_DOWNLOAD_DISABLED" });
        }
        if (!deps.approveFileExport) throw new Error("当前未接入可信外发审批源");
        return deps.approveFileExport(params, caller);
      }
      case "files.downloadApproved": {
        if (!caller.effective.allowDownloadOriginal || !caller.policy.approvalAuthority?.trusted) {
          throw Object.assign(new Error("当前未启用经可信单位审批的原件外发与下载能力"), { code: "ORIGINAL_DOWNLOAD_DISABLED" });
        }
        if (!deps.downloadApprovedExport) throw new Error("当前未启用原件导出能力");
        return deps.downloadApprovedExport(params, caller);
      }
      default:
        throw new Error(`不支持的远程指令：${method}`);
    }
  }

  async function handleIncomingEnvelope(msg: any) {
    const deviceId = String(msg?.deviceId || "").trim();
    const key = getSharedKey(deviceId);
    if (!key) return;
    let decoded: any;
    try {
      decoded = decryptJson(key, msg.payload);
    } catch {
      return;
    }
    const identity = getActiveIdentity();
    const dev = identity?.devices.find((d) => d.deviceId === deviceId);
    if (!dev || !identity) return;
    dev.lastSeenAt = new Date().toISOString();

    if (decoded?.kind === "req" && decoded.id && typeof decoded.method === "string") {
      const reqId = String(decoded.id);
      const method = String(decoded.method);
      const params = decoded.params || {};
      const requiredAction = requiredActionForMethod(method);
      const allowWhenReauth = method === "security.confirmReauth" || method === "host.info";

      // host.info 在设备需要补选范围时允许返回受限元数据，避免旧设备盲目报错无提示
      if (method === "host.info" && dev.grant?.status === "legacy-needs-scope") {
        sendEncryptedRaw(deviceId, {
          kind: "res",
          id: reqId,
          ok: true,
          result: {
            hostId: identity.hostId,
            hostName,
            platform: deps.platform || process.platform,
            appVersion: deps.appVersion,
            model: "",
            approvalMode: "interactive",
            workspaces: [],
            activeSessionId: "",
            runningSessionIds: [],
            security: {
              managementMode: policyMode,
              needsScopeUpgrade: true,
              message: "此设备为旧版本配对，请在电脑端一次性补选允许访问的工作区",
              allowDownloadOriginal: false,
              allowShareOrExport: false,
              allowCopyPreview: false,
              watermarkEnabled: activePolicy.watermarkEnabled,
              requireReauthForSensitive: activePolicy.requireDeviceBiometricForSensitive,
            },
          },
        }, reqId);
        return;
      }

      // 执行前第一次复核
      const targetWorkspace = await resolveTargetWorkspaceForRpc(method, params);
      const preCheck = isDeviceAuthorizedForAction(deviceId, requiredAction, targetWorkspace, allowWhenReauth);
      if (preCheck.ok === false) {
        auditLogger.trackAccess(deviceId, dev.deviceName, "error", 1);
        auditLogger.record({
          actorSub: dev.grant?.userSub || activeAccountSub || "",
          deviceId,
          deviceName: dev.deviceName,
          hostId: identity.hostId,
          workspacePath: targetWorkspace,
          action: method,
          decision: "deny",
          policyRule: policyMode,
          reasonCode: preCheck.code,
        });
        sendEncryptedRaw(deviceId, {
          kind: "res",
          id: reqId,
          ok: false,
          code: preCheck.code,
          error: preCheck.error,
        }, reqId);
        return;
      }

      const caller: RemoteCallerContext = { ...preCheck.caller, requestId: reqId };
      try {
        const result = await dispatchRpc(method, params, caller);
        // 发出前第二次复核：若处理期间设备被撤权、过期或缩减目录范围，丢弃结果绝不返回
        const postCheck = isDeviceAuthorizedForAction(deviceId, requiredAction, targetWorkspace, allowWhenReauth);
        if (postCheck.ok === false) {
          auditLogger.record({
            actorSub: caller.userSub,
            deviceId,
            deviceName: caller.deviceName,
            hostId: identity.hostId,
            workspacePath: targetWorkspace,
            action: method,
            decision: "block",
            policyRule: "post-check-revoke",
            reasonCode: postCheck.code,
          });
          sendEncryptedRaw(deviceId, {
            kind: "res",
            id: reqId,
            ok: false,
            code: postCheck.code,
            error: postCheck.error,
          }, reqId);
          return;
        }
        auditLogger.record({
          actorSub: caller.userSub,
          deviceId,
          deviceName: caller.deviceName,
          hostId: identity.hostId,
          workspacePath: targetWorkspace,
          resourceId: params?.filePath || params?.sessionId || "",
          action: method,
          decision: "allow",
          policyRule: policyMode,
          reasonCode: "OK",
        });
        sendEncryptedRaw(deviceId, { kind: "res", id: reqId, ok: true, result }, reqId);
      } catch (err: any) {
        const errCode = String(err?.code || "RPC_ERROR");
        auditLogger.trackAccess(deviceId, dev.deviceName, "error", 1);
        auditLogger.record({
          actorSub: caller.userSub,
          deviceId,
          deviceName: caller.deviceName,
          hostId: identity.hostId,
          workspacePath: targetWorkspace,
          action: method,
          decision: "deny",
          policyRule: policyMode,
          reasonCode: errCode,
        });
        sendEncryptedRaw(
          deviceId,
          { kind: "res", id: reqId, ok: false, code: errCode, error: err instanceof Error ? err.message : String(err) },
          reqId,
        );
      }
    }
  }

  async function acceptDeviceConnection(params: {
    mode: "pair" | "account";
    id: string;
    deviceId: string;
    deviceName: string;
    devicePublicKey: string;
    grant: RemoteDeviceGrant;
  }) {
    const identity = getActiveIdentity();
    if (!identity) return;
    const { mode, id, deviceId, deviceName, devicePublicKey, grant } = params;
    try {
      const key = deriveSharedKey(identity.privateKeyPem, devicePublicKey);
      sharedKeys.set(deviceId, key);
      pushDevices.delete(deviceId);
    } catch {
      return;
    }
    const deviceToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(deviceToken);
    const nextDevice: RemotePairedDevice = {
      deviceId,
      deviceName,
      publicKey: devicePublicKey,
      tokenHash,
      pairedAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      grant,
    };
    identity.devices = [...identity.devices.filter((d) => d.deviceId !== deviceId), nextDevice];
    await persist();

    onlineDevices.add(deviceId);
    const common = {
      hostId: identity.hostId,
      ...(getHostFingerprint() ? { hostFingerprint: getHostFingerprint() } : {}),
      hostName,
      platform: deps.platform || process.platform,
      hostPublicKey: identity.publicKeyBase64,
      deviceId,
      deviceToken,
      deviceTokenHash: tokenHash,
    };
    if (mode === "pair") {
      sendRaw({ type: "pair.accept", pairId: id, ...common });
    } else {
      sendRaw({ type: "account.connectAccept", reqId: id, ...common });
    }
    emitState();
  }

  function rejectDeviceConnection(mode: "pair" | "account", id: string, code: string, message: string) {
    if (mode === "pair") {
      sendRaw({ type: "pair.reject", pairId: id, code, message });
    } else {
      sendRaw({ type: "account.connectReject", reqId: id, code, message });
    }
  }

  function isDevicePreviouslyRevoked(identity: RemoteRelayIdentity, deviceId: string, devicePublicKey: string): boolean {
    return Boolean(
      identity.revokedDevices?.some(
        (r) => r.deviceId === deviceId || (devicePublicKey && r.publicKey === devicePublicKey),
      ),
    );
  }

  async function handlePairRequest(msg: any) {
    const identity = getActiveIdentity();
    if (!identity) return;
    const now = Date.now();
    if (!pairCode || pairCode.expiresAt <= now) {
      return;
    }
    const pairId = String(msg?.pairId || "").trim();
    const deviceId = String(msg?.deviceId || "").trim();
    const deviceName = String(msg?.deviceName || "iOS 设备").trim().slice(0, 64);
    const devicePublicKey = String(msg?.devicePublicKey || "").trim();
    if (!pairId || !deviceId || !devicePublicKey) return;

    // 校验公钥合法性
    try {
      deriveSharedKey(identity.privateKeyPem, devicePublicKey);
    } catch {
      return;
    }

    const authSnap = readAuthSnapshot();
    const currentIssuer = authService && authSnap?.loggedIn ? authIssuer : "";
    const currentSub = authService && authSnap?.loggedIn ? authSnap.userSub : "";
    const preapproved = pairCodePreapproved;
    pairCode = null;
    pairCodePreapproved = null;

    // 已撤销设备或已撤销公钥不允许静默恢复授权
    const wasRevoked = isDevicePreviouslyRevoked(identity, deviceId, devicePublicKey);
    const existing = identity.devices.find((d) => d.deviceId === deviceId);

    // 1. 同一身份且未撤权、未过期、未换公钥 -> 允许正常重连
    if (
      !wasRevoked
      && existing?.grant
      && existing.grant.status === "approved"
      && !isGrantExpired(existing.grant)
      && existing.publicKey === devicePublicKey
      && (!currentIssuer || !existing.grant.issuer || existing.grant.issuer === currentIssuer)
      && (!currentSub || !existing.grant.userSub || existing.grant.userSub === currentSub)
    ) {
      await acceptDeviceConnection({
        mode: "pair",
        id: pairId,
        deviceId,
        deviceName: existing.deviceName,
        devicePublicKey,
        grant: { ...existing.grant, deviceName: existing.deviceName },
      });
      return;
    }

    // 2. 仅个人模式下，配对码生成时桌面端已明确预选授权范围 -> 按预选范围核准（非已撤销设备的首次接入）
    //    单位受管模式下首次接入必须先进入待核准队列展示设备指纹，由电脑端确认该具体设备后再放行；正常重连仍走分支 1 免确认
    if (!activePolicy.managed && !wasRevoked && preapproved && preapproved.workspaces?.length > 0 && (!existing || existing.publicKey === devicePublicKey)) {
      try {
        const grant = buildDeviceGrantFromInput(
          {
            deviceId,
            deviceName,
            publicKey: devicePublicKey,
            userSub: currentSub,
            issuer: currentIssuer,
            hostId: identity.hostId,
            hostFingerprint: getHostFingerprint(),
            prevVersion: existing?.grant?.grantVersion || 0,
          },
          preapproved,
        );
        auditLogger.record({
          actorSub: currentSub,
          deviceId,
          deviceName,
          hostId: identity.hostId,
          action: "device.pair.approve",
          decision: "allow",
          policyRule: policyMode,
          reasonCode: "PREAPPROVED_PAIR_CODE",
        });
        await acceptDeviceConnection({ mode: "pair", id: pairId, deviceId, deviceName, devicePublicKey, grant });
        return;
      } catch (err: any) {
        rejectDeviceConnection("pair", pairId, "GRANT_INVALID", err instanceof Error ? err.message : "预选授权范围无效");
        return;
      }
    }

    // 3. 否则必须由电脑端显式核准（新设备、改名换身份、曾撤销、或无预选范围）
    const reason = wasRevoked
      ? "该设备此前已被撤销授权，需重新核准"
      : existing && existing.publicKey !== devicePublicKey
        ? "检测到设备身份密钥变化，不得继承原授权，需重新核准"
        : "新设备首次配对，请确认允许的工作区与权限";
    const fingerprint = shortKeyFingerprint(devicePublicKey);
    pendingDeviceApprovals.set(pairId, {
      reqId: pairId,
      mode: "pair",
      deviceId,
      deviceName,
      devicePublicKey,
      deviceFingerprint: fingerprint,
      userSub: currentSub,
      issuer: currentIssuer,
      reason,
      requestedAt: new Date().toISOString(),
    });
    auditLogger.record({
      actorSub: currentSub,
      deviceId,
      deviceName,
      hostId: identity.hostId,
      action: "device.pair.pending",
      decision: "info",
      policyRule: policyMode,
      reasonCode: wasRevoked ? "REVOKED_REAPPROVE" : existing ? "IDENTITY_CHANGED" : "FIRST_PAIR",
    });
    sendRaw({
      type: "pair.pending",
      pairId,
      code: "PENDING_APPROVAL",
      deviceFingerprint: fingerprint,
      message: "等待电脑端核准此设备访问权限",
    });
    emitState();
  }

  function emitState() {
    try {
      deps.onStateChanged?.(getPublicState());
    } catch {}
  }

  function scheduleAuthRefresh() {
    if (authRefreshTimer) {
      clearTimeout(authRefreshTimer);
      authRefreshTimer = null;
    }
    const snap = readAuthSnapshot();
    if (!authService || !snap?.loggedIn) return;
    const delayMs = snap.expiresAtMs > 0
      ? Math.max(15_000, snap.expiresAtMs - Date.now() - 60_000)
      : 120_000;
    const currentAuth = authService;
    authRefreshTimer = setTimeout(() => {
      authRefreshTimer = null;
      if (!connected || authService !== currentAuth) return;
      void currentAuth.getValidAccessToken().then((res) => {
        if (authService !== currentAuth || !connected) return;
        if (res?.ok && res.accessToken) {
          sendRaw({ type: "auth.refresh", accessToken: res.accessToken });
          scheduleAuthRefresh();
        } else {
          lastError = res?.error || "统一身份续期失败，请重新登录";
          emitState();
        }
      }).catch((err: any) => {
        if (authService !== currentAuth) return;
        lastError = err instanceof Error ? err.message : "统一身份续期失败，请重新登录";
        emitState();
      });
    }, delayMs);
    if (typeof authRefreshTimer.unref === "function") authRefreshTimer.unref();
  }

  async function handleAccountConnectRequest(msg: any) {
    const identity = getActiveIdentity();
    if (!identity) return;
    const reqId = String(msg?.reqId || "").trim();
    const deviceId = String(msg?.deviceId || "").trim();
    const deviceName = String(msg?.deviceName || "iOS 设备").trim().slice(0, 64);
    const devicePublicKey = String(msg?.devicePublicKey || "").trim();
    const msgUserSub = String(msg?.userSub || "").trim();
    if (!reqId || !deviceId || !devicePublicKey) return;

    try {
      deriveSharedKey(identity.privateKeyPem, devicePublicKey);
    } catch {
      return;
    }

    const authSnap = readAuthSnapshot();
    const currentIssuer = authService && authSnap?.loggedIn ? authIssuer : "";
    const currentSub = authService && authSnap?.loggedIn ? authSnap.userSub : msgUserSub;

    if (currentSub && msgUserSub && currentSub !== msgUserSub) {
      rejectDeviceConnection("account", reqId, "ACCOUNT_MISMATCH", "账号身份与当前电脑不匹配");
      return;
    }

    const wasRevoked = isDevicePreviouslyRevoked(identity, deviceId, devicePublicKey);
    const existing = identity.devices.find((d) => d.deviceId === deviceId);

    // 仅当同一认证服务、同一账号、同一 deviceId、同一公钥且已核准未过期时自动放行正常重连
    if (
      !wasRevoked
      && existing?.grant
      && existing.grant.status === "approved"
      && !isGrantExpired(existing.grant)
      && existing.publicKey === devicePublicKey
      && (!currentIssuer || !existing.grant.issuer || existing.grant.issuer === currentIssuer)
      && (!currentSub || existing.grant.userSub === currentSub)
    ) {
      auditLogger.record({
        actorSub: currentSub,
        deviceId,
        deviceName: existing.deviceName,
        hostId: identity.hostId,
        action: "device.account.reconnect",
        decision: "allow",
        policyRule: policyMode,
        reasonCode: "VERIFIED_IDENTITY",
      });
      await acceptDeviceConnection({
        mode: "account",
        id: reqId,
        deviceId,
        deviceName: existing.deviceName,
        devicePublicKey,
        grant: { ...existing.grant, deviceName: existing.deviceName },
      });
      return;
    }

    // 同账号新设备、改名换身份、旧版缺少范围或已撤销设备：一律进入电脑端核准队列，禁止自动授予全部权限
    const reason = wasRevoked
      ? "该设备此前已被撤销授权，需重新核准"
      : existing?.grant?.status === "legacy-needs-scope"
        ? "旧配对设备缺少明确的授权范围，请在电脑端补选允许的工作区"
        : existing && existing.publicKey !== devicePublicKey
          ? "设备身份密钥已变化，不得继承原授权，需重新核准"
          : "同账号新设备首次接入，请在电脑端核准工作区与权限";
    const fingerprint = shortKeyFingerprint(devicePublicKey);
    pendingDeviceApprovals.set(reqId, {
      reqId,
      mode: "account",
      deviceId,
      deviceName,
      devicePublicKey,
      deviceFingerprint: fingerprint,
      userSub: currentSub,
      issuer: currentIssuer,
      reason,
      requestedAt: new Date().toISOString(),
    });
    auditLogger.record({
      actorSub: currentSub,
      deviceId,
      deviceName,
      hostId: identity.hostId,
      action: "device.account.pending",
      decision: "info",
      policyRule: policyMode,
      reasonCode: wasRevoked
        ? "REVOKED_REAPPROVE"
        : existing?.grant?.status === "legacy-needs-scope"
          ? "LEGACY_NEEDS_SCOPE"
          : existing && existing.publicKey !== devicePublicKey
            ? "IDENTITY_CHANGED"
            : "FIRST_ACCOUNT_CONNECT",
    });
    sendRaw({
      type: "account.connectPending",
      reqId,
      code: "PENDING_APPROVAL",
      deviceFingerprint: fingerprint,
      message: "等待电脑端核准此设备访问权限",
    });
    emitState();
  }

  function handleRelayMessage(raw: string) {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    if (msg.type === "host.registered") {
      connected = true;
      connecting = false;
      reconnectAttempt = 0;
      lastError = "";
      if (activeAccountSub) ownerMismatchRetriedSubs.delete(activeAccountSub);
      onlineDevices.clear();
      if (Array.isArray(msg.onlineDevices)) {
        for (const id of msg.onlineDevices) onlineDevices.add(String(id));
      }
      scheduleAuthRefresh();
      emitState();
      return;
    }
    if (msg.type === "auth.refreshed") {
      scheduleAuthRefresh();
      return;
    }
    if (msg.type === "account.connectRequest") {
      void handleAccountConnectRequest(msg);
      return;
    }
    if (msg.type === "pair.created") {
      const waiter = pendingPairRequests.get("latest");
      if (waiter) {
        clearTimeout(waiter.timer);
        pendingPairRequests.delete("latest");
        waiter.resolve(msg);
      }
      return;
    }
    if (msg.type === "pair.request") {
      void handlePairRequest(msg);
      return;
    }
    if (msg.type === "device.status") {
      const deviceId = String(msg.deviceId || "").trim();
      if (deviceId) {
        if (msg.online) onlineDevices.add(deviceId);
        else onlineDevices.delete(deviceId);
        emitState();
      }
      return;
    }
    if (msg.type === "envelope") {
      void handleIncomingEnvelope(msg);
      return;
    }
    if (msg.type === "error") {
      if (
        msg.code === "HOST_OWNER_MISMATCH"
        && activeAccountSub
        && !ownerMismatchRetriedSubs.has(activeAccountSub)
      ) {
        ownerMismatchRetriedSubs.add(activeAccountSub);
        void rotateActiveAccountIdentity();
        return;
      }
      lastError = String(msg.message || msg.code || "中继错误");
      const waiter = pendingPairRequests.get("latest");
      if (waiter) {
        clearTimeout(waiter.timer);
        pendingPairRequests.delete("latest");
        waiter.reject(new Error(lastError));
      }
      emitState();
    }
  }

  function scheduleReconnect() {
    if (stopped || !enabled || !effectiveRelayUrl || reconnectTimer) return;
    const delay = Math.min(MAX_RECONNECT_MS, 1000 * Math.pow(2, reconnectAttempt));
    reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
    if (typeof reconnectTimer.unref === "function") reconnectTimer.unref();
  }

  function closeSocket() {
    clearTimers();
    const current = ws;
    ws = null;
    connected = false;
    connecting = false;
    onlineDevices.clear();
    if (current) {
      try {
        current.close(1000, "client closing");
      } catch {}
    }
  }

  async function connect() {
    if (stopped || !enabled || !effectiveRelayUrl) return;
    if (secretStorageLocked) {
      lastError = lastError || "系统安全存储不可用，已阻止连接";
      emitState();
      return;
    }
    if (policyMode === "managed-error") {
      lastError = policyError || "单位受管策略异常，已阻止连接";
      emitState();
      return;
    }
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    const urlCheck = validateManagedRelayUrl(effectiveRelayUrl, activePolicy);
    if (!urlCheck.ok) {
      lastError = urlCheck.error || "中继地址不符合安全策略";
      emitState();
      return;
    }
    const authSnap = readAuthSnapshot();
    if (activePolicy.managed && activePolicy.requireIam) {
      if (!authService || !authSnap?.loggedIn) {
        lastError = "单位策略要求先登录有效统一身份认证";
        emitState();
        return;
      }
      if (activePolicy.allowedIssuers.length > 0 && !activePolicy.allowedIssuers.includes(authIssuer)) {
        lastError = "当前登录认证服务不在单位允许列表中";
        emitState();
        return;
      }
    }
    const identity = await ensureActiveIdentity(authService && authSnap?.loggedIn ? authSnap.userSub : "");
    if (!identity || !WS) {
      lastError = lastError || "当前环境不支持 WebSocket";
      emitState();
      return;
    }

    connecting = true;
    emitState();

    let headers: Record<string, string> | undefined;
    if (authService && authSnap?.loggedIn) {
      try {
        const res = await authService.getValidAccessToken();
        if (!res?.ok || !res.accessToken) {
          connecting = false;
          lastError = res?.error || "统一身份登录已失效，请重新登录";
          emitState();
          return;
        }
        headers = { Authorization: `Bearer ${res.accessToken}` };
      } catch (err: any) {
        connecting = false;
        lastError = err instanceof Error ? err.message : "统一身份登录已失效，请重新登录";
        emitState();
        return;
      }
    }

    try {
      const socket = headers
        ? new (WS as any)(effectiveRelayUrl, { headers })
        : new WS(effectiveRelayUrl);
      ws = socket;

      socket.addEventListener("open", () => {
        const curIdentity = getActiveIdentity();
        if (ws !== socket || !curIdentity) return;
        sendRaw({
          type: "host.register",
          hostId: curIdentity.hostId,
          ...(getHostFingerprint() ? { hostFingerprint: getHostFingerprint() } : {}),
          hostSecret: curIdentity.hostSecret,
          hostPublicKey: curIdentity.publicKeyBase64,
          name: hostName,
          platform: deps.platform || process.platform,
          appVersion: deps.appVersion,
          devices: curIdentity.devices
            .filter((d) => d.grant?.status !== "revoked")
            .map((d) => ({ deviceId: d.deviceId, tokenHash: d.tokenHash })),
        });
        heartbeatTimer = setInterval(() => {
          if (ws === socket && socket.readyState === 1) sendRaw({ type: "ping" });
        }, HEARTBEAT_INTERVAL_MS);
        if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref();
      });

      socket.addEventListener("message", (event: any) => {
        if (ws !== socket) return;
        const data = typeof event.data === "string" ? event.data : String(event.data || "");
        handleRelayMessage(data);
      });

      socket.addEventListener("error", () => {
        if (ws !== socket) return;
        lastError = "无法连接到服务中继";
        emitState();
      });

      socket.addEventListener("close", () => {
        if (ws !== socket) return;
        ws = null;
        connected = false;
        connecting = false;
        onlineDevices.clear();
        clearTimers();
        for (const [k, waiter] of pendingPairRequests) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error("中继连接已断开"));
          pendingPairRequests.delete(k);
        }
        emitState();
        scheduleReconnect();
      });
    } catch (err: any) {
      connecting = false;
      lastError = err instanceof Error ? err.message : String(err);
      emitState();
      scheduleReconnect();
    }
  }

  async function syncSettings(settings?: any) {
    await ensureLoaded();
    await refreshManagedPolicy();
    const resolved = settings || (await deps.readSettings().catch(() => ({})));
    const cfg = resolved?.remoteRelay || {};
    const prevEffective = effectiveRelayUrl;
    const prevEnabled = enabled;
    const prevAuthKey = lastAuthKey;

    enabled = cfg.enabled === true;
    if (!enabled || secretStorageLocked || policyMode === "managed-error") pushDevices.clear();
    relayUrl = String(cfg.relayUrl || "").trim();

    if (secretStorageLocked) {
      closeSocket();
      emitState();
      return getPublicState();
    }
    if (policyMode === "managed-error") {
      closeSocket();
      lastError = policyError || "单位受管策略异常，远程连接已暂停";
      emitState();
      return getPublicState();
    }

    const authSnap = readAuthSnapshot();
    const nextSub = authService && authSnap?.loggedIn ? authSnap.userSub : "";
    await ensureActiveIdentity(nextSub);
    if (authService && authSnap) {
      let resolvedIssuer = authSnap.issuer;
      if (!resolvedIssuer) {
        const authCfg = await Promise.resolve(authService.getConfig?.()).catch(() => null);
        resolvedIssuer = String(authCfg?.issuer || "").trim().replace(/\/+$/, "");
      }
      authIssuer = resolvedIssuer;
      lastAuthKey = `${authSnap.loggedIn ? 1 : 0}:${authSnap.userSub}:${authIssuer}`;
    } else {
      authIssuer = "";
      lastAuthKey = "";
    }

    const resolvedUrl = resolveEffectiveRelayUrl({
      relayUrl,
      authIssuer,
      telemetryServiceUrl: resolved?.telemetry?.serviceUrl || "",
      defaultRelayUrl,
    });
    effectiveRelayUrl = resolvedUrl.url;
    relayUrlSource = resolvedUrl.source;
    hostName = String(cfg.hostName || "").trim() || os.hostname() || "DYWorker 桌面端";

    if (!enabled || !effectiveRelayUrl) {
      closeSocket();
      if (enabled && !effectiveRelayUrl) {
        lastError = "请先填写服务中继地址";
      } else {
        lastError = "";
      }
      emitState();
      return getPublicState();
    }

    const urlCheck = validateManagedRelayUrl(effectiveRelayUrl, activePolicy);
    if (!urlCheck.ok) {
      closeSocket();
      lastError = urlCheck.error || "中继地址不符合安全策略";
      emitState();
      return getPublicState();
    }

    if (
      prevEnabled !== enabled
      || prevEffective !== effectiveRelayUrl
      || prevAuthKey !== lastAuthKey
    ) {
      closeSocket();
      reconnectAttempt = 0;
    }
    await connect();
    emitState();
    return getPublicState();
  }

  async function createPairCode(preapproved?: RemoteGrantInput) {
    if (secretStorageLocked) throw new Error(lastError || "系统安全存储不可用");
    if (policyMode === "managed-error") throw new Error(policyError || "单位受管策略异常");
    const authSnap = readAuthSnapshot();
    const identity = await ensureActiveIdentity(authService && authSnap?.loggedIn ? authSnap.userSub : "");
    if (!identity) throw new Error("主机身份未初始化");
    if (!enabled) throw new Error("请先开启「iOS 远程连接」");
    if (!effectiveRelayUrl) throw new Error("请先填写服务中继地址");
    const urlCheck = validateManagedRelayUrl(effectiveRelayUrl, activePolicy);
    if (!urlCheck.ok) throw new Error(urlCheck.error || "中继地址不符合安全策略");
    if (!connected) {
      await connect();
      const deadline = Date.now() + 3000;
      while (!connected && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!connected) throw new Error(lastError || "未连接到服务中继，请检查中继地址与服务状态");
    }

    // 预选范围校验
    let validatedPreapproved: RemoteGrantInput | null = null;
    if (preapproved && Array.isArray(preapproved.workspaces) && preapproved.workspaces.length > 0) {
      const wsCheck = validateGrantWorkspaces(preapproved.workspaces, activePolicy);
      if (wsCheck.ok === false) {
        throw new Error(wsCheck.error);
      }
      validatedPreapproved = { ...preapproved, workspaces: wsCheck.workspaces };
    }

    const prev = pendingPairRequests.get("latest");
    if (prev) {
      clearTimeout(prev.timer);
      prev.reject(new Error("已生成新的配对请求"));
      pendingPairRequests.delete("latest");
    }

    const created = await new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingPairRequests.delete("latest");
        reject(new Error("向中继申请配对码超时"));
      }, 6000);
      pendingPairRequests.set("latest", { resolve, reject, timer });
      sendRaw({
        type: "pair.create",
        hostPublicKey: identity.publicKeyBase64,
        hostName,
        platform: deps.platform || process.platform,
      });
    });

    // 二维码中绝不写入任何登录凭据或查询 token
    const rawQrRelayUrl = resolveQrRelayUrl(effectiveRelayUrl);
    const safeQrRelayUrl = urlContainsCredentials(rawQrRelayUrl)
      ? (() => {
          try {
            const u = new URL(rawQrRelayUrl);
            u.username = "";
            u.password = "";
            u.search = "";
            return u.toString();
          } catch {
            return sanitizeUrlForDisplayAndLog(rawQrRelayUrl);
          }
        })()
      : rawQrRelayUrl;
    const qrPayload = JSON.stringify({
      relayUrl: safeQrRelayUrl,
      code: String(created.code),
      hostName,
    });
    let qrDataUrl = "";
    if (deps.qrToDataUrl) {
      qrDataUrl = await deps.qrToDataUrl(qrPayload).catch(() => "");
    }
    pairCodePreapproved = validatedPreapproved;
    pairCode = {
      code: String(created.code),
      expiresAt: Number(created.expiresAt),
      qrPayload,
      qrRelayUrl: safeQrRelayUrl,
      ...(qrDataUrl ? { qrDataUrl } : {}),
      ...(validatedPreapproved ? { preapprovedWorkspaces: validatedPreapproved.workspaces } : {}),
    };
    emitState();
    return getPublicState();
  }

  async function approvePendingDevice(reqId: string, grantInput: RemoteGrantInput) {
    const pending = pendingDeviceApprovals.get(String(reqId || "").trim());
    if (!pending) throw new Error("待核准请求不存在或已过期");
    const identity = getActiveIdentity();
    if (!identity) throw new Error("主机身份未初始化");
    const existing = identity.devices.find((d) => d.deviceId === pending.deviceId);
    const grant = buildDeviceGrantFromInput(
      {
        deviceId: pending.deviceId,
        deviceName: pending.deviceName,
        publicKey: pending.devicePublicKey,
        userSub: pending.userSub,
        issuer: pending.issuer,
        hostId: identity.hostId,
        hostFingerprint: getHostFingerprint(),
        prevVersion: existing?.grant?.grantVersion || 0,
      },
      grantInput,
    );
    pendingDeviceApprovals.delete(pending.reqId);
    // 重新核准时从撤销名单移除该精确公钥（必须由桌面端显式点击核准）
    if (identity.revokedDevices) {
      identity.revokedDevices = identity.revokedDevices.filter(
        (r) => !(r.deviceId === pending.deviceId && r.publicKey === pending.devicePublicKey),
      );
    }
    reauthRequiredDevices.delete(pending.deviceId);
    auditLogger.record({
      actorSub: pending.userSub,
      deviceId: pending.deviceId,
      deviceName: pending.deviceName,
      hostId: identity.hostId,
      action: "device.approve",
      decision: "allow",
      policyRule: policyMode,
      reasonCode: "MANUAL_APPROVAL",
      count: grant.workspaces.length,
    });
    await acceptDeviceConnection({
      mode: pending.mode,
      id: pending.reqId,
      deviceId: pending.deviceId,
      deviceName: pending.deviceName,
      devicePublicKey: pending.devicePublicKey,
      grant,
    });
    return getPublicState();
  }

  async function rejectPendingDevice(reqId: string, reason = "电脑端已拒绝此设备的访问请求") {
    const pending = pendingDeviceApprovals.get(String(reqId || "").trim());
    if (!pending) return getPublicState();
    pendingDeviceApprovals.delete(pending.reqId);
    const identity = getActiveIdentity();
    auditLogger.record({
      actorSub: pending.userSub,
      deviceId: pending.deviceId,
      deviceName: pending.deviceName,
      hostId: identity?.hostId || "",
      action: "device.reject",
      decision: "deny",
      policyRule: policyMode,
      reasonCode: "MANUAL_REJECT",
    });
    rejectDeviceConnection(pending.mode, pending.reqId, "DEVICE_REJECTED", reason);
    emitState();
    return getPublicState();
  }

  async function updateDeviceGrant(deviceId: string, grantInput: RemoteGrantInput) {
    const authSnap = readAuthSnapshot();
    const identity = await ensureActiveIdentity(authService && authSnap?.loggedIn ? authSnap.userSub : "");
    if (!identity) throw new Error("主机身份未初始化");
    const target = identity.devices.find((d) => d.deviceId === String(deviceId || "").trim());
    if (!target) throw new Error("未找到指定设备");
    const nextGrant = buildDeviceGrantFromInput(
      {
        deviceId: target.deviceId,
        deviceName: target.deviceName,
        publicKey: target.publicKey,
        userSub: target.grant?.userSub || (authService && authSnap?.loggedIn ? authSnap.userSub : ""),
        issuer: target.grant?.issuer || (authService && authSnap?.loggedIn ? authIssuer : ""),
        hostId: identity.hostId,
        hostFingerprint: getHostFingerprint(),
        prevVersion: target.grant?.grantVersion || 0,
      },
      grantInput,
    );
    target.grant = nextGrant;
    await persist();
    auditLogger.record({
      actorSub: nextGrant.userSub,
      deviceId: target.deviceId,
      deviceName: target.deviceName,
      hostId: identity.hostId,
      action: "device.grant.update",
      decision: "allow",
      policyRule: policyMode,
      reasonCode: `V${nextGrant.grantVersion}`,
      count: nextGrant.workspaces.length,
    });
    // 通知在线设备权限已更新（仅下发元信息提示重新拉取）
    if (connected && onlineDevices.has(target.deviceId)) {
      sendEncryptedRaw(target.deviceId, {
        kind: "event",
        event: "security.grantUpdated",
        data: { grantVersion: nextGrant.grantVersion },
      });
    }
    emitState();
    return getPublicState();
  }

  async function disconnectDevice(deviceId: string, reason = "电脑端已中断此设备连接") {
    const target = String(deviceId || "").trim();
    if (!target) return getPublicState();
    const identity = getActiveIdentity();
    const dev = identity?.devices.find((d) => d.deviceId === target);
    if (connected && onlineDevices.has(target)) {
      sendEncryptedRaw(target, { kind: "event", event: "security.disconnected", data: { reason } });
      sendRaw({ type: "host.disconnectDevice", deviceId: target, reason });
    }
    pushDevices.delete(target);
    onlineDevices.delete(target);
    auditLogger.record({
      actorSub: dev?.grant?.userSub || activeAccountSub || "",
      deviceId: target,
      deviceName: dev?.deviceName || "",
      hostId: identity?.hostId || "",
      action: "device.disconnect",
      decision: "warn",
      policyRule: policyMode,
      reasonCode: "HOST_DISCONNECT",
    });
    emitState();
    return getPublicState();
  }

  async function revokeDevice(deviceId: string, reason = "设备授权已被电脑端撤销") {
    const authSnap = readAuthSnapshot();
    const identity = await ensureActiveIdentity(authService && authSnap?.loggedIn ? authSnap.userSub : "");
    if (!identity) return getPublicState();
    const target = String(deviceId || "").trim();
    const dev = identity.devices.find((d) => d.deviceId === target);
    if (connected && onlineDevices.has(target)) {
      sendEncryptedRaw(target, { kind: "event", event: "security.wipeCache", data: { reason } });
    }
    if (dev) {
      if (!identity.revokedDevices) identity.revokedDevices = [];
      identity.revokedDevices.push({
        deviceId: dev.deviceId,
        publicKey: dev.publicKey,
        revokedAt: new Date().toISOString(),
        reason,
      });
      // 控制撤销表大小
      if (identity.revokedDevices.length > 200) {
        identity.revokedDevices = identity.revokedDevices.slice(-200);
      }
    }
    identity.devices = identity.devices.filter((d) => d.deviceId !== target);
    sharedKeys.delete(target);
    pushDevices.delete(target);
    onlineDevices.delete(target);
    reauthRequiredDevices.delete(target);
    auditLogger.clearDeviceWindow(target);
    await persist();
    if (connected) {
      sendRaw({
        type: "host.syncDevices",
        devices: identity.devices.map((d) => ({ deviceId: d.deviceId, tokenHash: d.tokenHash })),
      });
      sendRaw({ type: "host.disconnectDevice", deviceId: target, reason });
    }
    try {
      await deps.onDeviceRevoked?.(target, reason);
    } catch {}
    auditLogger.record({
      actorSub: dev?.grant?.userSub || activeAccountSub || "",
      deviceId: target,
      deviceName: dev?.deviceName || "",
      hostId: identity.hostId,
      action: "device.revoke",
      decision: "revoke",
      policyRule: policyMode,
      reasonCode: "MANUAL_REVOKE",
    });
    emitState();
    return getPublicState();
  }

  function setAuthService(next: ExternalAuthService | null) {
    authService = next ?? null;
    bindAuthChangeListener();
    if (!stopped) {
      void syncSettings().catch(() => {});
    }
  }

  bindAuthChangeListener();

  async function start() {
    stopped = false;
    await ensureLoaded();
    await syncSettings();
  }

  async function stop() {
    stopped = true;
    pushDevices.clear();
    offAuthChange?.();
    offAuthChange = null;
    for (const [k, waiter] of pendingPairRequests) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("应用正在退出"));
      pendingPairRequests.delete(k);
    }
    closeSocket();
  }

  return {
    start,
    stop,
    syncSettings,
    setAuthService,
    getState: getPublicState,
    createPairCode,
    approvePendingDevice,
    rejectPendingDevice,
    updateDeviceGrant,
    disconnectDevice,
    revokeDevice,
    getAuditLogger: () => auditLogger,
    emitAgentEvent: (sessionId: string, runId: string, event: any) => {
      // 过滤高频/仅桌面调试的 trace 大体积包，保留手机端所需的实时事件
      if (!event || event.type === "trace") return;
      deps.observeAgentEvent?.(runId, event);
      void (async () => {
        const scope = deps.resolveSessionScope
          ? await Promise.resolve(deps.resolveSessionScope(sessionId)).catch(() => null)
          : null;
        if (!scope?.workspacePath) {
          // 无法确认会话归属工作区时默认拒绝推送（fail-closed）
          return;
        }
        const pushing = new Set<string>();
        if (push && enabled && !stopped && event.type === "agent-finished" && event.result?.status === "done") {
          const key = sha256Hex(sessionId + ":" + runId);
          if (notifiedRuns.has(key)) return;
          notifiedRuns.add(key);
          if (notifiedRuns.size > 512) notifiedRuns.delete(notifiedRuns.values().next().value);
          for (const [deviceId, registration] of pushDevices) {
            const check = isDeviceAuthorizedForAction(deviceId, "viewSessions", scope.workspacePath);
            if (!check.ok || check.device.publicKey !== registration.publicKey) continue;
            pushing.add(deviceId);
            const task = sha256Hex(check.caller.hostId + ":" + sessionId);
            void push(registration.token, task, key).catch(() => false).then(ok => {
              if (ok || !onlineDevices.has(deviceId) || pushDevices.get(deviceId) !== registration) return;
              if (!isDeviceAuthorizedForAction(deviceId, "viewSessions", scope.workspacePath).ok) return;
              sendEncryptedRaw(deviceId, { kind: "event", event: "task.completed", data: { sessionId, runId } });
            });
          }
        }
        broadcastEventToAuthorized(
          "agent.event",
          { sessionId, runId, event },
          { workspacePath: scope.workspacePath, requiredAction: "viewSessions", pushing },
        );
      })();
    },
    notifySessionsUpdated: (sessionId?: string) => {
      void (async () => {
        if (sessionId) {
          const scope = deps.resolveSessionScope
            ? await Promise.resolve(deps.resolveSessionScope(sessionId)).catch(() => null)
            : null;
          if (!scope?.workspacePath) return;
          broadcastEventToAuthorized(
            "sessions.updated",
            { sessionId },
            { workspacePath: scope.workspacePath, requiredAction: "viewSessions" },
          );
          return;
        }
        // 未指定单个 sessionId 时，仅通知已核准且有 viewSessions 权限的设备自行拉取各自筛选后的列表
        broadcastEventToAuthorized("sessions.updated", {}, { requiredAction: "viewSessions" });
      })();
    },
    notifyInboxUpdated: (_pendingCount = 0) => {
      if (!connected || onlineDevices.size === 0) return;
      void (async () => {
        for (const deviceId of [...onlineDevices]) {
          const check = isDeviceAuthorizedForAction(deviceId, "viewSessions", "");
          if (!check.ok) continue;
          let count = 0;
          if (deps.countPendingInboxForCaller) {
            count = Number(await Promise.resolve(deps.countPendingInboxForCaller(check.caller)).catch(() => 0)) || 0;
          }
          sendEncryptedRaw(deviceId, { kind: "event", event: "inbox.updated", data: { pendingCount: count } });
        }
      })();
    },
  };
}
