// 桌面端远程中继桥接服务（纯 Node 逻辑，不 import electron，便于 node --test 直测）。
// 职责：
// - 持久化本机 hostId / hostSecret / X25519 密钥对 / 已配对 iOS 设备列表（0600 权限）
// - 主动出站通过 WebSocket 连接服务中继（支持自动重连与心跳），无需公网 IP
// - 所有业务数据经 X25519 + HKDF-SHA256 + AES-256-GCM 端到端加密（E2EE）
// - 收敛暴露 12 个远程 RPC 指令，并将流式代理事件、会话更新、收件箱变化实时镜像给 iOS 端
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

export interface RemotePairedDevice {
  deviceId: string;
  deviceName: string;
  publicKey: string;
  tokenHash: string;
  pairedAt: string;
  lastSeenAt?: string;
}

export interface RemoteRelayIdentity {
  hostId: string;
  hostSecret: string;
  privateKeyPem: string;
  publicKeyBase64: string;
  devices: RemotePairedDevice[];
}

export interface RemoteRelayPersistedState extends RemoteRelayIdentity {
  machineFingerprint?: string;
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
  auth?: RemoteRelayAuthStatus;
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
    ".json": "application/json",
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
    ".xml": "application/xml",
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
    ".csv": "text/csv",
    ".sql": "text/sql",
    ".sh": "text/x-shellscript",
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

function isBinaryMime(mime: string, filePath: string): boolean {
  if (mime.startsWith("image/") || mime === "application/pdf") return true;
  if (mime.includes("officedocument") || mime === "application/msword" || mime === "application/vnd.ms-excel" || mime === "application/vnd.ms-powerpoint") {
    return true;
  }
  const ext = path.extname(filePath).toLowerCase();
  return [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".ico", ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".zip", ".gz", ".tar", ".mp3", ".wav", ".m4a", ".mp4", ".mov"].includes(ext);
}

export interface RemoteRelayDeps {
  stateFile: string;
  appVersion: string;
  platform?: string;
  defaultRelayUrl?: string;
  machineFingerprint?: string | (() => Promise<string> | string);
  qrToDataUrl?: (text: string) => Promise<string>;
  WebSocketImpl?: typeof WebSocket;
  authService?: ExternalAuthService | null;
  readSettings: () => Promise<any>;
  onStateChanged?: (state: RemoteRelayPublicState) => void;
  // 领域能力注入（12 个 RPC 的真实执行端）
  getHostInfo: () => Promise<any>;
  listSessions: () => Promise<any[]>;
  getSession: (sessionId: string) => Promise<any | null>;
  createSession: (params: { workspacePath: string; title?: string }) => Promise<any>;
  sendAgentPrompt: (params: {
    sessionId: string;
    prompt: string;
    attachments?: Array<{ name: string; mimeType: string; dataBase64: string }>;
  }) => Promise<any>;
  cancelAgent: (params: { sessionId: string; runId?: string }) => Promise<any>;
  resolveApproval: (params: { sessionId: string; actionId: string; approved: boolean }) => Promise<any>;
  resolveQuestion: (params: { sessionId: string; requestId: string; answer: string }) => Promise<any>;
  listInbox: () => Promise<any[]>;
  resolveInbox: (params: { id: string; approved?: boolean; answer?: string }) => Promise<any>;
  listWorkspaceFiles: (params: { workspacePath: string; relativePath?: string }) => Promise<any[]>;
  readWorkspaceFile: (params: { workspacePath: string; filePath: string }) => Promise<{
    path: string;
    name: string;
    size: number;
    mimeType?: string;
    isBinary?: boolean;
    contentText?: string;
    dataBase64?: string;
  }>;
  readSessionAttachment?: (params: {
    sessionId: string;
    messageId: string;
    attachmentIndex: number;
    thumbnail?: boolean;
  }) => Promise<{
    name: string;
    mimeType: string;
    size: number;
    dataBase64: string;
  }>;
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
  const onlineDevices = new Set<string>();
  const sharedKeys = new Map<string, Buffer>();
  const pendingPairRequests = new Map<string, { resolve: (val: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let activeAccountSub = "";
  const ownerMismatchRetriedSubs = new Set<string>();
  let resolvedHardwareFingerprint: string | null = null;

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

  function normalizeIdentity(raw: any): RemoteRelayIdentity | null {
    if (!raw?.hostId || !raw?.hostSecret || !raw?.privateKeyPem || !raw?.publicKeyBase64) {
      return null;
    }
    return {
      hostId: String(raw.hostId),
      hostSecret: String(raw.hostSecret),
      privateKeyPem: String(raw.privateKeyPem),
      publicKeyBase64: String(raw.publicKeyBase64),
      devices: Array.isArray(raw.devices) ? raw.devices : [],
    };
  }

  function getActiveIdentity(): RemoteRelayIdentity | null {
    if (!state) return null;
    if (activeAccountSub) {
      return state.accountStates?.[activeAccountSub] || null;
    }
    return state;
  }

  async function ensureActiveIdentity(sub: string): Promise<RemoteRelayIdentity> {
    await ensureLoaded();
    if (sub !== activeAccountSub) {
      sharedKeys.clear();
      activeAccountSub = sub;
    }
    if (sub) {
      if (!state!.accountStates) state!.accountStates = {};
      if (!state!.accountStates[sub]) {
        state!.accountStates[sub] = createIdentity();
        await persist();
      }
      return state!.accountStates[sub];
    }
    return state!;
  }

  async function rotateActiveAccountIdentity(): Promise<void> {
    if (!activeAccountSub || !state) return;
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

  async function ensureLoaded(): Promise<RemoteRelayPersistedState> {
    if (loaded && state) return state;
    const hardwareFp = await resolveHardwareFingerprint();
    try {
      const raw = await fs.readFile(deps.stateFile, "utf8");
      const parsed = JSON.parse(raw);
      const rootIdentity = normalizeIdentity(parsed);
      if (rootIdentity) {
        const storedFp = String(parsed?.machineFingerprint || "").trim();
        // 跨机拷贝检测：若已记录指纹且与本机硬件指纹不同，自动重建身份以防撞 hostId 互踢
        if (hardwareFp && storedFp && storedFp !== hardwareFp) {
          state = {
            ...createIdentity(),
            machineFingerprint: hardwareFp,
          };
          loaded = true;
          await persist();
          return state;
        }
        const accountStates: Record<string, RemoteRelayIdentity> = {};
        if (parsed?.accountStates && typeof parsed.accountStates === "object") {
          for (const [sub, entry] of Object.entries(parsed.accountStates)) {
            const cleanSub = String(sub || "").trim();
            const normalized = normalizeIdentity(entry);
            if (cleanSub && normalized) accountStates[cleanSub] = normalized;
          }
        }
        const nextFp = storedFp || hardwareFp || crypto.randomBytes(16).toString("hex");
        state = {
          ...rootIdentity,
          machineFingerprint: nextFp,
          ...(Object.keys(accountStates).length > 0 ? { accountStates } : {}),
        };
        loaded = true;
        if (!storedFp) {
          await persist();
        }
        return state;
      }
    } catch {
      // 首次使用或损坏时重新生成身份密钥
    }
    state = {
      ...createIdentity(),
      machineFingerprint: hardwareFp || crypto.randomBytes(16).toString("hex"),
    };
    loaded = true;
    await persist();
    return state;
  }

  async function persist() {
    if (!state) return;
    await fs.mkdir(path.dirname(deps.stateFile), { recursive: true });
    const tmp = `${deps.stateFile}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
    await fs.rename(tmp, deps.stateFile);
    await fs.chmod(deps.stateFile, 0o600).catch(() => {});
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

  function getPublicState(): RemoteRelayPublicState {
    const now = Date.now();
    if (pairCode && pairCode.expiresAt <= now) {
      pairCode = null;
    }
    const authSnap = readAuthSnapshot();
    const identity = getActiveIdentity();
    const hostFingerprint = getHostFingerprint();
    return {
      enabled,
      relayUrl,
      effectiveRelayUrl,
      relayUrlSource,
      hostId: identity?.hostId || "",
      ...(hostFingerprint ? { hostFingerprint } : {}),
      hostName,
      connected,
      connecting,
      lastError,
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
      pairCode,
      devices: (identity?.devices || []).map((d) => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        pairedAt: d.pairedAt,
        ...(d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {}),
        online: onlineDevices.has(d.deviceId),
      })),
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

  function sendEncrypted(deviceId: string, payload: any, id = ""): boolean {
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

  function broadcastEvent(event: string, data: any) {
    if (!connected || onlineDevices.size === 0) return;
    for (const deviceId of onlineDevices) {
      sendEncrypted(deviceId, { kind: "event", event, data });
    }
  }

  async function dispatchRpc(method: string, params: any = {}) {
    switch (method) {
      case "host.info":
        return deps.getHostInfo();
      case "sessions.list": {
        const sessions = await deps.listSessions();
        return { sessions };
      }
      case "sessions.get": {
        const sessionId = String(params?.sessionId || "").trim();
        if (!sessionId) throw new Error("缺少 sessionId");
        const session = await deps.getSession(sessionId);
        if (!session) throw new Error("未找到指定会话");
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
        return deps.readSessionAttachment({
          sessionId,
          messageId,
          attachmentIndex,
          thumbnail: params?.thumbnail !== false,
        });
      }
      case "sessions.create": {
        const workspacePath = String(params?.workspacePath || "").trim();
        if (!workspacePath) throw new Error("请选择工作区目录");
        const session = await deps.createSession({
          workspacePath,
          title: params?.title ? String(params.title).slice(0, 80) : undefined,
        });
        return { session };
      }
      case "agent.send": {
        const sessionId = String(params?.sessionId || "").trim();
        const prompt = String(params?.prompt || "").trim();
        const attachments = Array.isArray(params?.attachments) ? params.attachments : [];
        if (!sessionId) throw new Error("缺少 sessionId");
        if (!prompt && attachments.length === 0) throw new Error("消息内容不能为空");
        return deps.sendAgentPrompt({ sessionId, prompt, attachments });
      }
      case "agent.cancel": {
        const sessionId = String(params?.sessionId || "").trim();
        if (!sessionId) throw new Error("缺少 sessionId");
        return deps.cancelAgent({ sessionId, runId: params?.runId ? String(params.runId) : undefined });
      }
      case "agent.resolveApproval": {
        const sessionId = String(params?.sessionId || "").trim();
        const actionId = String(params?.actionId || "").trim();
        if (!sessionId || !actionId) throw new Error("审批参数不完整");
        return deps.resolveApproval({ sessionId, actionId, approved: Boolean(params?.approved) });
      }
      case "agent.resolveQuestion": {
        const sessionId = String(params?.sessionId || "").trim();
        const requestId = String(params?.requestId || "").trim();
        const answer = String(params?.answer || "");
        if (!sessionId || !requestId) throw new Error("提问参数不完整");
        return deps.resolveQuestion({ sessionId, requestId, answer });
      }
      case "inbox.list": {
        const items = await deps.listInbox();
        return { items };
      }
      case "inbox.resolve": {
        const id = String(params?.id || "").trim();
        if (!id) throw new Error("缺少收件箱条目 ID");
        return deps.resolveInbox({
          id,
          ...(params?.approved !== undefined ? { approved: Boolean(params.approved) } : {}),
          ...(params?.answer !== undefined ? { answer: String(params.answer) } : {}),
        });
      }
      case "workspace.listFiles": {
        const workspacePath = String(params?.workspacePath || "").trim();
        if (!workspacePath) throw new Error("缺少工作区路径");
        const entries = await deps.listWorkspaceFiles({
          workspacePath,
          relativePath: params?.relativePath ? String(params.relativePath) : "",
        });
        return { entries };
      }
      case "workspace.readFile": {
        const workspacePath = String(params?.workspacePath || "").trim();
        const filePath = String(params?.filePath || "").trim();
        if (!workspacePath || !filePath) throw new Error("缺少文件路径");
        const file = await deps.readWorkspaceFile({ workspacePath, filePath });
        if (file.size > MAX_REMOTE_FILE_BYTES) {
          throw new Error(`文件超过 8MB 预览上限（${Math.round(file.size / 1024 / 1024)}MB）`);
        }
        const mimeType = file.mimeType || guessMimeType(file.path);
        const binary = file.isBinary ?? isBinaryMime(mimeType, file.path);
        return { ...file, mimeType, isBinary: binary };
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
    if (dev) dev.lastSeenAt = new Date().toISOString();

    if (decoded?.kind === "req" && decoded.id && typeof decoded.method === "string") {
      try {
        const result = await dispatchRpc(decoded.method, decoded.params || {});
        sendEncrypted(deviceId, { kind: "res", id: decoded.id, ok: true, result }, String(decoded.id));
      } catch (err: any) {
        sendEncrypted(
          deviceId,
          { kind: "res", id: decoded.id, ok: false, error: err instanceof Error ? err.message : String(err) },
          String(decoded.id),
        );
      }
    }
  }

  async function handlePairRequest(msg: any) {
    const identity = getActiveIdentity();
    if (!identity) return;
    const now = Date.now();
    // 只有本机刚生成了未过期的配对码才允许接受配对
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
      const key = deriveSharedKey(identity.privateKeyPem, devicePublicKey);
      sharedKeys.set(deviceId, key);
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
    };
    identity.devices = [...identity.devices.filter((d) => d.deviceId !== deviceId), nextDevice];
    await persist();

    pairCode = null;
    onlineDevices.add(deviceId);
    sendRaw({
      type: "pair.accept",
      pairId,
      hostId: identity.hostId,
      ...(getHostFingerprint() ? { hostFingerprint: getHostFingerprint() } : {}),
      hostName,
      platform: deps.platform || process.platform,
      hostPublicKey: identity.publicKeyBase64,
      deviceId,
      deviceToken,
      deviceTokenHash: tokenHash,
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
    if (!reqId || !deviceId || !devicePublicKey) return;

    try {
      const key = deriveSharedKey(identity.privateKeyPem, devicePublicKey);
      sharedKeys.set(deviceId, key);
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
    };
    identity.devices = [...identity.devices.filter((d) => d.deviceId !== deviceId), nextDevice];
    await persist();

    onlineDevices.add(deviceId);
    sendRaw({
      type: "account.connectAccept",
      reqId,
      hostId: identity.hostId,
      ...(getHostFingerprint() ? { hostFingerprint: getHostFingerprint() } : {}),
      hostName,
      platform: deps.platform || process.platform,
      hostPublicKey: identity.publicKeyBase64,
      deviceId,
      deviceToken,
      deviceTokenHash: tokenHash,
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
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    const authSnap = readAuthSnapshot();
    const identity = await ensureActiveIdentity(authService && authSnap?.loggedIn ? authSnap.userSub : "");
    if (!identity || !WS) {
      lastError = "当前环境不支持 WebSocket";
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
          devices: curIdentity.devices.map((d) => ({ deviceId: d.deviceId, tokenHash: d.tokenHash })),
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
    const resolved = settings || (await deps.readSettings().catch(() => ({})));
    const cfg = resolved?.remoteRelay || {};
    const prevEffective = effectiveRelayUrl;
    const prevEnabled = enabled;
    const prevAuthKey = lastAuthKey;

    enabled = cfg.enabled === true;
    relayUrl = String(cfg.relayUrl || "").trim();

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

  async function createPairCode() {
    const authSnap = readAuthSnapshot();
    const identity = await ensureActiveIdentity(authService && authSnap?.loggedIn ? authSnap.userSub : "");
    if (!identity) throw new Error("主机身份未初始化");
    if (!enabled) throw new Error("请先开启「iOS 远程连接」");
    if (!effectiveRelayUrl) throw new Error("请先填写服务中继地址");
    if (!connected) {
      await connect();
      // 等待最多 3 秒完成注册
      const deadline = Date.now() + 3000;
      while (!connected && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!connected) throw new Error(lastError || "未连接到服务中继，请检查中继地址与服务状态");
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

    const qrRelayUrl = resolveQrRelayUrl(effectiveRelayUrl);
    const qrPayload = JSON.stringify({
      relayUrl: qrRelayUrl,
      code: String(created.code),
      hostName,
    });
    let qrDataUrl = "";
    if (deps.qrToDataUrl) {
      qrDataUrl = await deps.qrToDataUrl(qrPayload).catch(() => "");
    }
    pairCode = {
      code: String(created.code),
      expiresAt: Number(created.expiresAt),
      qrPayload,
      qrRelayUrl,
      ...(qrDataUrl ? { qrDataUrl } : {}),
    };
    emitState();
    return getPublicState();
  }

  async function revokeDevice(deviceId: string) {
    const authSnap = readAuthSnapshot();
    const identity = await ensureActiveIdentity(authService && authSnap?.loggedIn ? authSnap.userSub : "");
    if (!identity) return getPublicState();
    const target = String(deviceId || "").trim();
    identity.devices = identity.devices.filter((d) => d.deviceId !== target);
    sharedKeys.delete(target);
    onlineDevices.delete(target);
    await persist();
    if (connected) {
      sendRaw({
        type: "host.syncDevices",
        devices: identity.devices.map((d) => ({ deviceId: d.deviceId, tokenHash: d.tokenHash })),
      });
    }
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
    revokeDevice,
    emitAgentEvent: (sessionId: string, runId: string, event: any) => {
      // 过滤高频/仅桌面调试的 trace 大体积包，保留手机端所需的实时事件
      if (!event || event.type === "trace") return;
      broadcastEvent("agent.event", { sessionId, runId, event });
    },
    notifySessionsUpdated: (sessionId?: string) => {
      broadcastEvent("sessions.updated", { ...(sessionId ? { sessionId } : {}) });
    },
    notifyInboxUpdated: (pendingCount = 0) => {
      broadcastEvent("inbox.updated", { pendingCount });
    },
  };
}
