// 桌面端远程办公安全策略与设备授权核心模块（纯 Node，不 import electron，便于 node --test 直测）。
// 职责：
// - 定义设备授权范围（工作区、动作、资料分级、有效期、绑定身份）
// - 解析与校验可信单位策略（无有效策略为 personal；受管配置缺失/损坏/未达标为 managed-error，绝不静默降级）
// - 执行“单位上限 ∩ 用户授权”裁剪、路径归一化与越界检查、URL 脱敏与受管连接校验
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export type RemoteClassification = "public" | "internal" | "restricted" | "secret";

export const CLASSIFICATION_RANK: Record<RemoteClassification, number> = {
  public: 0,
  internal: 1,
  restricted: 2,
  secret: 3,
};

export interface RemoteDeviceActions {
  viewSessions: boolean;
  sendMessages: boolean;
  createSessions: boolean;
  uploadAttachments: boolean;
  cancelTasks: boolean;
  browseFiles: boolean;
  previewFiles: boolean;
  approveTasks: boolean;
  downloadOriginal: boolean;
  exportOrShare: boolean;
  copyContent: boolean;
}

export const ALL_ACTION_KEYS: Array<keyof RemoteDeviceActions> = [
  "viewSessions",
  "sendMessages",
  "createSessions",
  "uploadAttachments",
  "cancelTasks",
  "browseFiles",
  "previewFiles",
  "approveTasks",
  "downloadOriginal",
  "exportOrShare",
  "copyContent",
];

export const DEFAULT_DAILY_ACTIONS: RemoteDeviceActions = {
  viewSessions: true,
  sendMessages: true,
  createSessions: true,
  uploadAttachments: true,
  cancelTasks: true,
  browseFiles: true,
  previewFiles: true,
  approveTasks: true,
  downloadOriginal: false,
  exportOrShare: false,
  copyContent: false,
};

export const DENIED_ALL_ACTIONS: RemoteDeviceActions = {
  viewSessions: false,
  sendMessages: false,
  createSessions: false,
  uploadAttachments: false,
  cancelTasks: false,
  browseFiles: false,
  previewFiles: false,
  approveTasks: false,
  downloadOriginal: false,
  exportOrShare: false,
  copyContent: false,
};

export type RemoteDeviceTrust = "personal-phone" | "managed-device";

export type RemoteDeviceGrantStatus =
  | "pending"
  | "approved"
  | "legacy-needs-scope"
  | "revoked"
  | "expired";

export interface RemoteDeviceGrant {
  issuer: string;
  userSub: string;
  hostId: string;
  hostFingerprint: string;
  deviceId: string;
  publicKey: string;
  deviceName: string;
  status: RemoteDeviceGrantStatus;
  workspaces: string[];
  actions: RemoteDeviceActions;
  maxClassification: RemoteClassification;
  deviceTrust: RemoteDeviceTrust;
  approvedAt?: string;
  approvedBy?: string;
  expiresAt?: string;
  revokedAt?: string;
  revokeReason?: string;
  grantVersion: number;
}

export interface RemoteSensitivePatternRule {
  id: string;
  pattern: string;
  flags?: string;
  action: "block" | "redact";
  replacement?: string;
  label?: string;
}

export interface EnterpriseRemotePolicy {
  managed: boolean;
  orgName: string;
  policyVersion: string;
  enforceTls: boolean;
  allowLoopbackWsForTest?: boolean;
  allowedRelayOrigins: string[];
  requireIam: boolean;
  allowedIssuers: string[];
  maxActions: RemoteDeviceActions;
  allowedWorkspaces: string[]; // 空数组表示个人模式不限（受管模式下空数组表示无默认开放，需显式配置）
  maxGrantTtlHours: number;
  allowDownloadOriginal: boolean;
  allowShareOrExport: boolean;
  allowCopyPreview: boolean;
  watermarkEnabled: boolean;
  watermarkTemplate: string;
  requireDeviceBiometricForSensitive: boolean;
  maxClassificationPersonal: RemoteClassification;
  maxClassificationManaged: RemoteClassification;
  blockedClassificationLevels: RemoteClassification[];
  summaryOnlyClassificationLevels: RemoteClassification[];
  summaryOnlyFieldNames: string[];
  allowedModelEndpoints: string[];
  allowedToolCategories: string[];
  sensitivePatterns: RemoteSensitivePatternRule[];
  anomalyThresholds: {
    windowMs: number;
    maxFileReads: number;
    maxPreviewPages: number;
    maxErrors: number;
  };
  approvalAuthority: {
    trusted: boolean;
    source?: string;
  };
}

export type ManagedPolicyMode = "personal" | "managed" | "managed-error";

export interface ManagedPolicyResolution {
  mode: ManagedPolicyMode;
  policy: EnterpriseRemotePolicy;
  error?: string;
  source?: string;
}

export const DEFAULT_PERSONAL_POLICY: EnterpriseRemotePolicy = {
  managed: false,
  orgName: "",
  policyVersion: "personal-v1",
  enforceTls: false,
  allowLoopbackWsForTest: true,
  allowedRelayOrigins: [],
  requireIam: false,
  allowedIssuers: [],
  maxActions: {
    ...DEFAULT_DAILY_ACTIONS,
    downloadOriginal: false,
    exportOrShare: false,
    copyContent: true,
  },
  allowedWorkspaces: [],
  maxGrantTtlHours: 24 * 365,
  allowDownloadOriginal: false,
  allowShareOrExport: false,
  allowCopyPreview: false,
  watermarkEnabled: false,
  watermarkTemplate: "{{user}} · {{device}} · {{time}}",
  requireDeviceBiometricForSensitive: true,
  maxClassificationPersonal: "internal",
  maxClassificationManaged: "restricted",
  blockedClassificationLevels: ["secret"],
  summaryOnlyClassificationLevels: [],
  summaryOnlyFieldNames: ["id_card", "idNumber", "身份证", "身份证号", "银行卡", "银行账号", "手机号", "联系电话", "住址", "家庭住址", "密码", "secret", "token", "password"],
  allowedModelEndpoints: [],
  allowedToolCategories: ["read", "search", "draft", "summary"],
  sensitivePatterns: [],
  anomalyThresholds: {
    windowMs: 5 * 60_000,
    maxFileReads: 60,
    maxPreviewPages: 120,
    maxErrors: 25,
  },
  approvalAuthority: {
    trusted: false,
  },
};

export function normalizeClassification(raw: unknown, fallback: RemoteClassification = "internal"): RemoteClassification {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "public" || v === "internal" || v === "restricted" || v === "secret") return v;
  return fallback;
}

export function normalizeDeviceTrust(raw: unknown): RemoteDeviceTrust {
  return String(raw || "").trim() === "managed-device" ? "managed-device" : "personal-phone";
}

export function normalizeActions(raw: any, fallback: RemoteDeviceActions = DEFAULT_DAILY_ACTIONS): RemoteDeviceActions {
  const src = raw && typeof raw === "object" ? raw : {};
  const out: RemoteDeviceActions = { ...fallback };
  for (const key of ALL_ACTION_KEYS) {
    if (typeof src[key] === "boolean") {
      out[key] = src[key];
    }
  }
  return out;
}

export function normalizeWorkspacePath(raw: string): string {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  const resolved = path.resolve(clean);
  const root = path.parse(resolved).root;
  if (resolved === root) return resolved;
  return resolved.replace(/[\\/]+$/, "");
}

export function normalizeWorkspaceList(paths: unknown): string[] {
  if (!Array.isArray(paths)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of paths) {
    const norm = normalizeWorkspacePath(String(item || ""));
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

export async function resolveCanonicalWorkspaces(paths: string[]): Promise<string[]> {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const norm = normalizeWorkspacePath(raw);
    if (!norm) continue;
    let canonical = norm;
    try {
      canonical = await fs.realpath(norm);
    } catch {
      // 保留归一化路径以便后续判断与错误提示
    }
    if (!seen.has(canonical)) {
      seen.add(canonical);
      out.push(canonical);
    }
  }
  return out;
}

export function isPathInsideRoot(root: string, target: string): boolean {
  const normRoot = normalizeWorkspacePath(root);
  const normTarget = normalizeWorkspacePath(target);
  if (!normRoot || !normTarget) return false;
  const rel = path.relative(normRoot, normTarget);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export function isPathWithinWorkspaces(targetPath: string, allowedWorkspaces: string[]): boolean {
  if (!targetPath || !Array.isArray(allowedWorkspaces) || allowedWorkspaces.length === 0) return false;
  const normTarget = normalizeWorkspacePath(targetPath);
  if (!normTarget) return false;
  return allowedWorkspaces.some((ws) => isPathInsideRoot(ws, normTarget));
}

export function normalizeOrigin(raw: string): string {
  const text = String(raw || "").trim();
  if (!text) return "";
  try {
    const u = new URL(text);
    // 统一将 ws/wss 与 http/https origin 视为等价（wss↔https、ws↔http），避免受管策略配置 https:// 时无法匹配 wss://
    const proto = u.protocol === "wss:" ? "https:" : u.protocol === "ws:" ? "http:" : u.protocol;
    return `${proto}//${u.host}`.toLowerCase();
  } catch {
    return "";
  }
}

export function sanitizeUrlForDisplayAndLog(raw: string): string {
  const text = String(raw || "").trim();
  if (!text) return "";
  try {
    const u = new URL(text);
    const sensitiveParams = ["token", "access_token", "id_token", "refresh_token", "code", "secret", "apikey", "api_key", "key", "password", "auth"];
    for (const param of sensitiveParams) {
      if (u.searchParams.has(param)) u.searchParams.set(param, "••••••");
    }
    if (u.username) u.username = "•••";
    if (u.password) u.password = "•••";
    return u.toString();
  } catch {
    return text.replace(/([?&](?:token|access_token|secret|password|api_key|apikey|code)=)[^&\s]+/gi, "$1••••••");
  }
}

export function urlContainsCredentials(raw: string): boolean {
  const text = String(raw || "").trim();
  if (!text) return false;
  try {
    const u = new URL(text);
    if (u.username || u.password) return true;
    const keys = [...u.searchParams.keys()].map((k) => k.toLowerCase());
    return keys.some((k) => ["token", "access_token", "id_token", "refresh_token", "secret", "password", "api_key", "apikey", "client_secret"].includes(k));
  } catch {
    return /[?&](?:token|access_token|id_token|refresh_token|secret|password|api_key|apikey|client_secret)=/i.test(text);
  }
}

export function validateManagedRelayUrl(rawUrl: string, policy: EnterpriseRemotePolicy): { ok: boolean; error?: string } {
  const text = String(rawUrl || "").trim();
  if (!text) return { ok: false, error: "受管模式下缺少中继服务地址" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: "中继服务地址格式无效" };
  }
  if (urlContainsCredentials(text)) {
    return { ok: false, error: "禁止在中继地址或查询参数中携带登录凭据" };
  }
  const host = url.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if (policy.enforceTls) {
    const isSecure = url.protocol === "wss:";
    const allowedTestLoopback = Boolean(policy.allowLoopbackWsForTest && isLoopback && url.protocol === "ws:");
    if (!isSecure && !allowedTestLoopback) {
      return { ok: false, error: "单位策略强制要求加密连接（wss://），已阻止不安全连接" };
    }
  }
  if (policy.managed && Array.isArray(policy.allowedRelayOrigins) && policy.allowedRelayOrigins.length > 0) {
    const origin = normalizeOrigin(text);
    const allowed = policy.allowedRelayOrigins.map(normalizeOrigin).filter(Boolean);
    if (!allowed.includes(origin)) {
      return { ok: false, error: `中继地址 ${origin} 不在单位允许的接入服务列表中` };
    }
  }
  return { ok: true };
}

function isLoopbackIssuer(issuer: string): boolean {
  try {
    const h = new URL(issuer).hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export function verifyPolicySignature(rawPayload: any, signatureBase64: string, publicKeyPem: string): boolean {
  if (!signatureBase64 || !publicKeyPem) return false;
  try {
    const canonical = JSON.stringify(rawPayload);
    const sig = Buffer.from(signatureBase64, "base64");
    return crypto.verify(null, Buffer.from(canonical, "utf8"), publicKeyPem, sig)
      || crypto.verify("RSA-SHA256", Buffer.from(canonical, "utf8"), publicKeyPem, sig);
  } catch {
    return false;
  }
}

export function parseEnterprisePolicy(raw: any): { ok: true; policy: EnterpriseRemotePolicy } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "单位策略内容无效" };
  }
  if (raw.managed !== true) {
    return { ok: false, error: "单位策略缺少受管标记（managed: true）" };
  }
  const orgName = String(raw.orgName || "").trim();
  const policyVersion = String(raw.policyVersion || "").trim();
  if (!orgName || !policyVersion) {
    return { ok: false, error: "单位策略缺少 orgName 或 policyVersion" };
  }
  const allowedRelayOrigins = Array.isArray(raw.allowedRelayOrigins)
    ? raw.allowedRelayOrigins.map((item: any) => normalizeOrigin(String(item || ""))).filter(Boolean)
    : [];
  const allowedIssuers = Array.isArray(raw.allowedIssuers)
    ? raw.allowedIssuers.map((item: any) => String(item || "").trim().replace(/\/+$/, "")).filter(Boolean)
    : [];
  if (allowedRelayOrigins.length === 0) {
    return { ok: false, error: "受管策略必须明确配置 allowedRelayOrigins" };
  }
  const requireIam = raw.requireIam !== false;
  if (requireIam && allowedIssuers.length === 0) {
    return { ok: false, error: "受管策略启用 IAM 时必须明确配置 allowedIssuers" };
  }
  const enforceTls = raw.enforceTls !== false;
  const allowLoopbackWsForTest = raw.allowLoopbackWsForTest === true;
  if (enforceTls) {
    for (const iss of allowedIssuers) {
      if (!iss.startsWith("https://") && !(allowLoopbackWsForTest && isLoopbackIssuer(iss))) {
        return { ok: false, error: `受管策略的 IAM 地址必须使用 HTTPS：${iss}` };
      }
    }
  }
  const blockedLevelsRaw: RemoteClassification[] = Array.isArray(raw.blockedClassificationLevels)
    ? raw.blockedClassificationLevels.map((v: any) => normalizeClassification(v, "secret"))
    : ["secret"];
  const summaryLevelsRaw: RemoteClassification[] = Array.isArray(raw.summaryOnlyClassificationLevels)
    ? raw.summaryOnlyClassificationLevels.map((v: any) => normalizeClassification(v, "restricted"))
    : [];
  const maxGrantTtlHours = Number(raw.maxGrantTtlHours);
  const resolvedTtl = Number.isFinite(maxGrantTtlHours) && maxGrantTtlHours > 0
    ? Math.min(maxGrantTtlHours, 24 * 365)
    : 24 * 7;

  const rawActions = raw.maxActions && typeof raw.maxActions === "object" ? raw.maxActions : {};
  const maxActions = normalizeActions(rawActions, DEFAULT_DAILY_ACTIONS);
  const approvalTrusted = raw.approvalAuthority?.trusted === true;
  const allowDownloadOriginal = raw.allowDownloadOriginal === true && approvalTrusted && maxActions.downloadOriginal;
  const allowShareOrExport = raw.allowShareOrExport === true && approvalTrusted && maxActions.exportOrShare;
  const allowCopyPreview = raw.allowCopyPreview === true && maxActions.copyContent;
  maxActions.downloadOriginal = allowDownloadOriginal;
  maxActions.exportOrShare = allowShareOrExport;
  maxActions.copyContent = allowCopyPreview;

  const rawThresholds = raw.anomalyThresholds && typeof raw.anomalyThresholds === "object" ? raw.anomalyThresholds : {};
  const policy: EnterpriseRemotePolicy = {
    managed: true,
    orgName,
    policyVersion,
    enforceTls,
    allowLoopbackWsForTest,
    allowedRelayOrigins,
    requireIam,
    allowedIssuers,
    maxActions,
    allowedWorkspaces: normalizeWorkspaceList(raw.allowedWorkspaces),
    maxGrantTtlHours: resolvedTtl,
    allowDownloadOriginal,
    allowShareOrExport,
    allowCopyPreview,
    watermarkEnabled: raw.watermarkEnabled !== false,
    watermarkTemplate: String(raw.watermarkTemplate || "{{user}} · {{device}} · {{time}}").trim().slice(0, 120),
    requireDeviceBiometricForSensitive: raw.requireDeviceBiometricForSensitive !== false,
    maxClassificationPersonal: normalizeClassification(raw.maxClassificationPersonal, "internal"),
    maxClassificationManaged: normalizeClassification(raw.maxClassificationManaged, "restricted"),
    blockedClassificationLevels: [...new Set(blockedLevelsRaw)],
    summaryOnlyClassificationLevels: [...new Set(summaryLevelsRaw)],
    summaryOnlyFieldNames: Array.isArray(raw.summaryOnlyFieldNames)
      ? raw.summaryOnlyFieldNames.map((v: any) => String(v || "").trim()).filter(Boolean)
      : [...DEFAULT_PERSONAL_POLICY.summaryOnlyFieldNames],
    allowedModelEndpoints: Array.isArray(raw.allowedModelEndpoints)
      ? raw.allowedModelEndpoints.map((v: any) => String(v || "").trim().replace(/\/+$/, "")).filter(Boolean)
      : [],
    allowedToolCategories: Array.isArray(raw.allowedToolCategories)
      ? raw.allowedToolCategories.map((v: any) => String(v || "").trim()).filter(Boolean)
      : ["read", "search", "draft", "summary"],
    sensitivePatterns: Array.isArray(raw.sensitivePatterns)
      ? raw.sensitivePatterns
          .filter((r: any) => r && typeof r.pattern === "string" && r.pattern.length > 0)
          .map((r: any, idx: number) => ({
            id: String(r.id || `rule-${idx + 1}`),
            pattern: String(r.pattern),
            flags: typeof r.flags === "string" ? r.flags : "gi",
            action: r.action === "redact" ? "redact" as const : "block" as const,
            replacement: typeof r.replacement === "string" ? r.replacement : undefined,
            label: typeof r.label === "string" ? r.label : undefined,
          }))
      : [],
    anomalyThresholds: {
      windowMs: Math.max(10_000, Number(rawThresholds.windowMs) || 5 * 60_000),
      maxFileReads: Math.max(1, Number(rawThresholds.maxFileReads) || 60),
      maxPreviewPages: Math.max(1, Number(rawThresholds.maxPreviewPages) || 120),
      maxErrors: Math.max(1, Number(rawThresholds.maxErrors) || 25),
    },
    approvalAuthority: {
      trusted: approvalTrusted,
      ...(raw.approvalAuthority?.source ? { source: String(raw.approvalAuthority.source) } : {}),
    },
  };
  return { ok: true, policy };
}

export async function resolveManagedPolicy({
  policyFilePath = "",
  managedPolicyProvider = null,
  persistedManagedMarker = false,
  trustedPublicKeyPem = "",
}: {
  policyFilePath?: string;
  managedPolicyProvider?: (() => Promise<any> | any) | null;
  persistedManagedMarker?: boolean;
  trustedPublicKeyPem?: string;
} = {}): Promise<ManagedPolicyResolution> {
  let raw: any = null;
  let source = "";
  let attempted = false;

  if (typeof managedPolicyProvider === "function") {
    attempted = true;
    source = "provider";
    try {
      raw = await managedPolicyProvider();
    } catch (err: any) {
      return {
        mode: "managed-error",
        policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
        error: `无法读取单位受管策略：${err instanceof Error ? err.message : String(err)}`,
        source,
      };
    }
  } else if (policyFilePath) {
    attempted = true;
    source = policyFilePath;
    try {
      const content = await fs.readFile(policyFilePath, "utf8");
      raw = JSON.parse(content);
    } catch (err: any) {
      return {
        mode: "managed-error",
        policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
        error: `单位受管策略文件不可用或格式损坏，已阻止降级为个人模式（${err instanceof Error ? err.message : String(err)}）`,
        source,
      };
    }
  }

  // 若历史配置标记了受管部署，但此刻没有可信单位策略，严禁静默切回个人模式
  if (raw == null) {
    if (persistedManagedMarker || attempted) {
      return {
        mode: "managed-error",
        policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
        error: "该电脑曾绑定单位受管配置，但当前缺少可信单位策略，已拒绝静默切换为个人模式",
        source: source || "persisted-managed-marker",
      };
    }
    return {
      mode: "personal",
      policy: DEFAULT_PERSONAL_POLICY,
      source: "default-personal",
    };
  }

  if (trustedPublicKeyPem) {
    const signature = String(raw?.signature || "");
    const payload = raw?.policy && typeof raw.policy === "object" ? raw.policy : null;
    if (!payload || !verifyPolicySignature(payload, signature, trustedPublicKeyPem)) {
      return {
        mode: "managed-error",
        policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
        error: "单位受管策略签名校验失败，已阻止生效",
        source,
      };
    }
    raw = payload;
  } else if (raw?.policy && typeof raw.policy === "object" && raw.signature) {
    // 含签名信封但无验签公钥时拒绝假装可信
    return {
      mode: "managed-error",
      policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
      error: "检测到已签名单位策略，但缺少可信验签公钥",
      source,
    };
  }

  const parsed = parseEnterprisePolicy(raw);
  if (parsed.ok === false) {
    return {
      mode: "managed-error",
      policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
      error: parsed.error,
      source,
    };
  }
  return {
    mode: "managed",
    policy: parsed.policy,
    source,
  };
}

export interface RemotePolicyCaps {
  managed: boolean;
  maxGrantTtlHours: number;
  maxActions: RemoteDeviceActions;
  allowedWorkspaces: string[];
  allowCopyPreview: boolean;
  allowDownloadOriginal: boolean;
  allowShareOrExport: boolean;
  watermarkEnabled: boolean;
  approvalAuthorityTrusted: boolean;
}

const BROAD_POSIX_PATHS = new Set([
  "/Users",
  "/home",
  "/Volumes",
  "/System",
  "/Library",
  "/Applications",
  "/etc",
  "/var",
  "/private",
  "/private/var",
  "/private/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/opt",
  "/tmp",
  "/private/tmp",
]);

const BROAD_WIN_PATHS = new Set([
  "c:\\users",
  "c:\\windows",
  "c:\\program files",
  "c:\\program files (x86)",
  "c:\\programdata",
]);

export function isBroadSystemWorkspacePath(rawPath: string): { broad: boolean; reason?: string } {
  const norm = normalizeWorkspacePath(rawPath);
  if (!norm) {
    return { broad: true, reason: "工作区路径不能为空" };
  }
  const root = path.parse(norm).root;
  const isWin = process.platform === "win32" || /^[a-zA-Z]:[\\/]/.test(norm);
  const cmp = isWin ? norm.toLowerCase() : norm;
  if (norm === root) {
    return { broad: true, reason: "禁止直接授权根目录、系统目录或用户主目录，请选择具体项目文件夹" };
  }
  const homeNorm = normalizeWorkspacePath(os.homedir());
  if (homeNorm && cmp === (isWin ? homeNorm.toLowerCase() : homeNorm)) {
    return { broad: true, reason: "禁止直接授权根目录、系统目录或用户主目录，请选择具体项目文件夹" };
  }
  const tmpNorm = normalizeWorkspacePath(os.tmpdir());
  if (tmpNorm && cmp === (isWin ? tmpNorm.toLowerCase() : tmpNorm)) {
    return { broad: true, reason: "禁止直接授权根目录、系统目录或用户主目录，请选择具体项目文件夹" };
  }
  if (BROAD_POSIX_PATHS.has(norm) || BROAD_WIN_PATHS.has(cmp)) {
    return { broad: true, reason: "禁止直接授权根目录、系统目录或用户主目录，请选择具体项目文件夹" };
  }
  return { broad: false };
}

export function validateGrantWorkspaces(
  rawWorkspaces: unknown,
  policy: EnterpriseRemotePolicy,
): { ok: true; workspaces: string[] } | { ok: false; error: string } {
  const workspaces = normalizeWorkspaceList(rawWorkspaces);
  if (workspaces.length === 0) {
    return { ok: false, error: "请至少选择一个允许访问的工作区目录" };
  }
  for (const ws of workspaces) {
    const check = isBroadSystemWorkspacePath(ws);
    if (check.broad) {
      return { ok: false, error: `${check.reason}（${ws}）` };
    }
  }
  if (policy.managed) {
    if (policy.allowedWorkspaces.length === 0) {
      return { ok: false, error: "单位策略未开放任何可远程访问的工作区" };
    }
    const forbidden = workspaces.filter((ws) => !isPathWithinWorkspaces(ws, policy.allowedWorkspaces));
    if (forbidden.length > 0) {
      return { ok: false, error: "所选工作区超出单位允许范围" };
    }
  }
  return { ok: true, workspaces };
}

export function computePolicyCaps(
  policy: EnterpriseRemotePolicy,
  mode: ManagedPolicyMode,
): RemotePolicyCaps {
  if (mode === "managed-error") {
    return {
      managed: false,
      maxGrantTtlHours: policy.maxGrantTtlHours,
      maxActions: { ...DENIED_ALL_ACTIONS },
      allowedWorkspaces: [],
      allowCopyPreview: false,
      allowDownloadOriginal: false,
      allowShareOrExport: false,
      watermarkEnabled: policy.watermarkEnabled,
      approvalAuthorityTrusted: false,
    };
  }
  const approvalTrusted = Boolean(policy.approvalAuthority?.trusted);
  const allowCopyPreview = policy.managed
    ? Boolean(policy.allowCopyPreview && policy.maxActions.copyContent)
    : Boolean(policy.maxActions.copyContent);
  const allowDownloadOriginal = Boolean(policy.managed && policy.allowDownloadOriginal && approvalTrusted);
  const allowShareOrExport = Boolean(policy.managed && policy.allowShareOrExport && approvalTrusted);
  return {
    managed: Boolean(policy.managed),
    maxGrantTtlHours: policy.maxGrantTtlHours,
    maxActions: {
      ...policy.maxActions,
      downloadOriginal: false,
      exportOrShare: false,
      copyContent: allowCopyPreview,
    },
    allowedWorkspaces: policy.managed
      ? policy.allowedWorkspaces.filter((ws) => !isBroadSystemWorkspacePath(ws).broad)
      : [],
    allowCopyPreview,
    allowDownloadOriginal,
    allowShareOrExport,
    watermarkEnabled: policy.watermarkEnabled,
    approvalAuthorityTrusted: approvalTrusted,
  };
}

export function computeEffectiveGrant(
  policy: EnterpriseRemotePolicy,
  grant: RemoteDeviceGrant,
): {
  workspaces: string[];
  actions: RemoteDeviceActions;
  maxClassification: RemoteClassification;
  watermarkEnabled: boolean;
  allowDownloadOriginal: boolean;
  allowShareOrExport: boolean;
  allowCopyPreview: boolean;
  requireReauthForSensitive: boolean;
} {
  const grantWorkspaces = normalizeWorkspaceList(grant.workspaces);
  let workspaces: string[];
  if (policy.managed) {
    // 受管模式下只能授权单位允许列表内的目录（用户只能收紧）
    workspaces = policy.allowedWorkspaces.length > 0
      ? grantWorkspaces.filter((ws) => isPathWithinWorkspaces(ws, policy.allowedWorkspaces))
      : [];
  } else {
    workspaces = grantWorkspaces;
  }

  const actions: RemoteDeviceActions = { ...DENIED_ALL_ACTIONS };
  for (const key of ALL_ACTION_KEYS) {
    actions[key] = Boolean(policy.maxActions[key]) && Boolean(grant.actions?.[key]);
  }
  // 设备级静态授权永不提供常驻原件下载/外发开关；原件外发只能走单次文件审批接口
  actions.downloadOriginal = false;
  actions.exportOrShare = false;
  actions.copyContent = Boolean(policy.maxActions.copyContent)
    && Boolean(grant.actions?.copyContent)
    && (policy.managed ? policy.allowCopyPreview : true);

  const policyCapClass = grant.deviceTrust === "managed-device"
    ? policy.maxClassificationManaged
    : policy.maxClassificationPersonal;
  const grantClass = normalizeClassification(grant.maxClassification, "internal");
  const maxClassification = CLASSIFICATION_RANK[grantClass] <= CLASSIFICATION_RANK[policyCapClass]
    ? grantClass
    : policyCapClass;

  const trustOkForExport = Boolean(policy.managed && policy.approvalAuthority?.trusted);
  return {
    workspaces,
    actions,
    maxClassification,
    watermarkEnabled: policy.watermarkEnabled,
    allowDownloadOriginal: Boolean(trustOkForExport && policy.allowDownloadOriginal),
    allowShareOrExport: Boolean(trustOkForExport && policy.allowShareOrExport),
    allowCopyPreview: actions.copyContent,
    requireReauthForSensitive: policy.requireDeviceBiometricForSensitive,
  };
}

export function isGrantExpired(grant: RemoteDeviceGrant, nowMs = Date.now()): boolean {
  if (!grant.expiresAt) return false;
  const expMs = Date.parse(grant.expiresAt);
  if (!Number.isFinite(expMs)) return true;
  return expMs <= nowMs;
}

export function clampGrantExpiry(requestedIso: string | undefined, policy: EnterpriseRemotePolicy, nowMs = Date.now()): string | undefined {
  const maxMs = nowMs + policy.maxGrantTtlHours * 3600_000;
  if (!requestedIso) {
    return new Date(maxMs).toISOString();
  }
  const reqMs = Date.parse(requestedIso);
  if (!Number.isFinite(reqMs) || reqMs <= nowMs) {
    return new Date(nowMs + 24 * 3600_000).toISOString();
  }
  return new Date(Math.min(reqMs, maxMs)).toISOString();
}

export function createLegacyNeedsScopeGrant({
  deviceId,
  deviceName,
  publicKey,
  hostId,
  hostFingerprint,
  issuer = "",
  userSub = "",
}: {
  deviceId: string;
  deviceName: string;
  publicKey: string;
  hostId: string;
  hostFingerprint: string;
  issuer?: string;
  userSub?: string;
}): RemoteDeviceGrant {
  return {
    issuer,
    userSub,
    hostId,
    hostFingerprint,
    deviceId,
    publicKey,
    deviceName,
    status: "legacy-needs-scope",
    workspaces: [],
    actions: { ...DENIED_ALL_ACTIONS },
    maxClassification: "internal",
    deviceTrust: "personal-phone",
    grantVersion: 1,
  };
}

export function evaluateDeviceAccess({
  grant,
  policy,
  mode,
  expectedHostId,
  expectedIssuer = "",
  expectedUserSub = "",
  presentedPublicKey = "",
  requiredAction,
  targetWorkspacePath = "",
  nowMs = Date.now(),
}: {
  grant: RemoteDeviceGrant | undefined;
  policy: EnterpriseRemotePolicy;
  mode: ManagedPolicyMode;
  expectedHostId: string;
  expectedIssuer?: string;
  expectedUserSub?: string;
  presentedPublicKey?: string;
  requiredAction?: keyof RemoteDeviceActions;
  targetWorkspacePath?: string;
  nowMs?: number;
}): { ok: true; effective: ReturnType<typeof computeEffectiveGrant> } | { ok: false; code: string; error: string } {
  if (mode === "managed-error") {
    return { ok: false, code: "MANAGED_POLICY_ERROR", error: "单位受管策略异常，远程访问已暂停" };
  }
  if (!grant) {
    return { ok: false, code: "DEVICE_UNAUTHORIZED", error: "设备未获授权" };
  }
  if (grant.status === "revoked") {
    return { ok: false, code: "DEVICE_REVOKED", error: "设备授权已被撤销" };
  }
  if (grant.status === "legacy-needs-scope") {
    return { ok: false, code: "DEVICE_SCOPE_REQUIRED", error: "该旧设备尚未配置授权范围，请在电脑端补选允许的工作区" };
  }
  if (grant.status === "pending") {
    return { ok: false, code: "PENDING_APPROVAL", error: "设备正在等待电脑端核准" };
  }
  if (grant.status === "expired" || isGrantExpired(grant, nowMs)) {
    return { ok: false, code: "DEVICE_EXPIRED", error: "设备授权已过期，请在电脑端重新核准" };
  }
  if (expectedHostId && grant.hostId !== expectedHostId) {
    return { ok: false, code: "HOST_MISMATCH", error: "授权与当前电脑不匹配" };
  }
  if (expectedIssuer && grant.issuer && grant.issuer.replace(/\/+$/, "") !== expectedIssuer.replace(/\/+$/, "")) {
    return { ok: false, code: "ISSUER_MISMATCH", error: "授权与当前认证服务不匹配" };
  }
  if (expectedUserSub && grant.userSub && grant.userSub !== expectedUserSub) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: "授权与当前账号不匹配" };
  }
  if (presentedPublicKey && grant.publicKey !== presentedPublicKey) {
    return { ok: false, code: "DEVICE_IDENTITY_CHANGED", error: "设备身份密钥已变化，需重新核准" };
  }
  const effective = computeEffectiveGrant(policy, grant);
  if (requiredAction && !effective.actions[requiredAction]) {
    return { ok: false, code: "PERMISSION_DENIED", error: `当前设备未被允许执行此操作（${requiredAction}）` };
  }
  if (targetWorkspacePath) {
    if (!isPathWithinWorkspaces(targetWorkspacePath, effective.workspaces)) {
      return { ok: false, code: "WORKSPACE_FORBIDDEN", error: "无权访问该工作区" };
    }
  }
  return { ok: true, effective };
}

export function renderWatermarkText(
  template: string,
  ctx: { user?: string; device?: string; host?: string; time?: string },
): string {
  const user = String(ctx.user || "员工").slice(0, 32);
  const device = String(ctx.device || "授权设备").slice(0, 32);
  const host = String(ctx.host || "DYWorker").slice(0, 32);
  const time = String(ctx.time || new Date().toLocaleString("zh-CN", { hour12: false }));
  return String(template || "{{user}} · {{device}} · {{time}}")
    .replaceAll("{{user}}", user)
    .replaceAll("{{device}}", device)
    .replaceAll("{{host}}", host)
    .replaceAll("{{time}}", time);
}

export function shortKeyFingerprint(publicKeyBase64: string): string {
  const hash = crypto.createHash("sha256").update(String(publicKeyBase64 || ""), "utf8").digest("hex");
  return `${hash.slice(0, 4)}-${hash.slice(4, 8)}`.toUpperCase();
}

export function hashResourceId(value: string): string {
  return crypto.createHash("sha256").update(String(value || ""), "utf8").digest("hex").slice(0, 16);
}
