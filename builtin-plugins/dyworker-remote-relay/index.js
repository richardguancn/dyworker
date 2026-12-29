// 生成物：由 scripts/build-plugins.mjs 从 host/index.* 打包而来，请勿手改。

// builtin-plugins/dyworker-remote-relay/host/index.mts
import { promises as fs7 } from "node:fs";
import path7 from "node:path";

// builtin-plugins/dyworker-remote-relay/host/completion-push.mts
import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { connect } from "node:http2";
function createCompletionPush(env = process.env) {
  const { DYWORKER_APNS_KEY_FILE: file, DYWORKER_APNS_KEY_ID: kid, DYWORKER_APNS_TEAM_ID: iss } = env;
  if (!file || !kid || !iss) return;
  const origin = env.DYWORKER_APNS_ENV === "development" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com";
  let jwt = "";
  let issuedAt = 0;
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return async (token, task, notification) => {
    if (!/^(?:[0-9a-f]{2}){16,256}$/.test(token)) return false;
    const now = Math.floor(Date.now() / 1e3);
    if (!jwt || now - issuedAt >= 3e3) {
      const key = createPrivateKey(await readFile(file));
      const data = encode({ alg: "ES256", kid }) + "." + encode({ iss, iat: now });
      jwt = data + "." + sign("sha256", Buffer.from(data), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
      issuedAt = now;
    }
    return new Promise((resolve) => {
      const client = connect(origin);
      const timer = setTimeout(() => finish(false), 8e3);
      function finish(ok) {
        clearTimeout(timer);
        resolve(ok);
        client.destroy();
      }
      client.on("error", () => finish(false));
      const request = client.request({
        ":method": "POST",
        ":path": "/3/device/" + token,
        authorization: "bearer " + jwt,
        "apns-topic": "com.maquesoft.dyworker.ios",
        "apns-push-type": "alert",
        "apns-collapse-id": notification,
        "apns-expiration": String(now + 3600)
      });
      request.on("error", () => finish(false));
      request.on("response", (headers) => finish(headers[":status"] === 200));
      request.end(JSON.stringify({
        aps: { alert: { title: "\u4EFB\u52A1\u5DF2\u5B8C\u6210", body: "\u8F7B\u70B9\u67E5\u770B\u7535\u8111\u7AEF\u7684\u5904\u7406\u7ED3\u679C\u3002" }, sound: "default" },
        task,
        notification
      }));
    });
  };
}

// builtin-plugins/dyworker-remote-relay/host/remote-relay.mts
import { execFile } from "node:child_process";
import crypto4 from "node:crypto";
import { promises as fs3 } from "node:fs";
import os2 from "node:os";
import path3 from "node:path";
import { promisify } from "node:util";

// builtin-plugins/dyworker-remote-relay/host/remote-e2ee.mts
import crypto from "node:crypto";
var X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
var HKDF_SALT = Buffer.from("dyworker-relay-e2ee-v1", "utf8");
var HKDF_INFO = Buffer.from("session-key", "utf8");
function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value || ""), "utf8").digest("hex");
}
function generateX25519KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  if (!Buffer.isBuffer(spki) || spki.length !== 44 || !spki.subarray(0, 12).equals(X25519_SPKI_PREFIX)) {
    throw new Error("X25519 SPKI \u5BFC\u51FA\u683C\u5F0F\u5F02\u5E38");
  }
  return {
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKeyBase64: spki.subarray(12).toString("base64")
  };
}
function deriveSharedKey(privateKeyPem, peerRawPublicKeyBase64) {
  const rawPeer = Buffer.from(String(peerRawPublicKeyBase64 || "").trim(), "base64");
  if (rawPeer.length !== 32) {
    throw new Error("\u5BF9\u7AEF X25519 \u516C\u94A5\u957F\u5EA6\u5FC5\u987B\u4E3A 32 \u5B57\u8282");
  }
  const peerSpki = Buffer.concat([X25519_SPKI_PREFIX, rawPeer]);
  const peerPublicKey = crypto.createPublicKey({ key: peerSpki, format: "der", type: "spki" });
  const privateKey = crypto.createPrivateKey({ key: privateKeyPem, format: "pem", type: "pkcs8" });
  const sharedSecret = crypto.diffieHellman({ privateKey, publicKey: peerPublicKey });
  const derived = crypto.hkdfSync("sha256", sharedSecret, HKDF_SALT, HKDF_INFO, 32);
  return Buffer.from(derived);
}
function encryptJson(key, value) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error("AES-256-GCM \u5BC6\u94A5\u957F\u5EA6\u5FC5\u987B\u4E3A 32 \u5B57\u8282");
  }
  const nonce = crypto.randomBytes(12);
  const plaintext = Buffer.from(JSON.stringify(value), "utf8");
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    nonce: nonce.toString("base64"),
    ct: ct.toString("base64"),
    tag: tag.toString("base64")
  };
}
function decryptJson(key, envelope) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error("AES-256-GCM \u5BC6\u94A5\u957F\u5EA6\u5FC5\u987B\u4E3A 32 \u5B57\u8282");
  }
  if (!envelope || envelope.v !== 1 || typeof envelope.nonce !== "string" || typeof envelope.ct !== "string" || typeof envelope.tag !== "string") {
    throw new Error("\u5BC6\u6587\u4FE1\u5C01\u683C\u5F0F\u65E0\u6548");
  }
  const nonce = Buffer.from(envelope.nonce, "base64");
  const ct = Buffer.from(envelope.ct, "base64");
  const tag = Buffer.from(envelope.tag, "base64");
  if (nonce.length !== 12 || tag.length !== 16) {
    throw new Error("\u5BC6\u6587 nonce \u6216 tag \u957F\u5EA6\u65E0\u6548");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(plaintext.toString("utf8"));
}

// builtin-plugins/dyworker-remote-relay/host/remote-security.mts
import crypto2 from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
var CLASSIFICATION_RANK = {
  public: 0,
  internal: 1,
  restricted: 2,
  secret: 3
};
var ALL_ACTION_KEYS = [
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
  "copyContent"
];
var DEFAULT_DAILY_ACTIONS = {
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
  copyContent: false
};
var DENIED_ALL_ACTIONS = {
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
  copyContent: false
};
var DEFAULT_PERSONAL_POLICY = {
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
    copyContent: true
  },
  allowedWorkspaces: [],
  maxGrantTtlHours: 24 * 365,
  allowDownloadOriginal: false,
  allowShareOrExport: false,
  allowCopyPreview: false,
  watermarkEnabled: false,
  watermarkTemplate: "{{user}} \xB7 {{device}} \xB7 {{time}}",
  requireDeviceBiometricForSensitive: true,
  maxClassificationPersonal: "internal",
  maxClassificationManaged: "restricted",
  blockedClassificationLevels: ["secret"],
  summaryOnlyClassificationLevels: [],
  summaryOnlyFieldNames: ["id_card", "idNumber", "\u8EAB\u4EFD\u8BC1", "\u8EAB\u4EFD\u8BC1\u53F7", "\u94F6\u884C\u5361", "\u94F6\u884C\u8D26\u53F7", "\u624B\u673A\u53F7", "\u8054\u7CFB\u7535\u8BDD", "\u4F4F\u5740", "\u5BB6\u5EAD\u4F4F\u5740", "\u5BC6\u7801", "secret", "token", "password"],
  allowedModelEndpoints: [],
  allowedToolCategories: ["read", "search", "draft", "summary"],
  sensitivePatterns: [],
  anomalyThresholds: {
    windowMs: 5 * 6e4,
    maxFileReads: 60,
    maxPreviewPages: 120,
    maxErrors: 25
  },
  approvalAuthority: {
    trusted: false
  }
};
function normalizeClassification(raw, fallback = "internal") {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "public" || v === "internal" || v === "restricted" || v === "secret") return v;
  return fallback;
}
function normalizeDeviceTrust(raw) {
  return String(raw || "").trim() === "managed-device" ? "managed-device" : "personal-phone";
}
function normalizeActions(raw, fallback = DEFAULT_DAILY_ACTIONS) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = { ...fallback };
  for (const key of ALL_ACTION_KEYS) {
    if (typeof src[key] === "boolean") {
      out[key] = src[key];
    }
  }
  return out;
}
function normalizeWorkspacePath(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  const resolved = path.resolve(clean);
  const root = path.parse(resolved).root;
  if (resolved === root) return resolved;
  return resolved.replace(/[\\/]+$/, "");
}
function normalizeWorkspaceList(paths) {
  if (!Array.isArray(paths)) return [];
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of paths) {
    const norm = normalizeWorkspacePath(String(item || ""));
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}
function isPathInsideRoot(root, target) {
  const normRoot = normalizeWorkspacePath(root);
  const normTarget = normalizeWorkspacePath(target);
  if (!normRoot || !normTarget) return false;
  const rel = path.relative(normRoot, normTarget);
  return rel === "" || rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
function isPathWithinWorkspaces(targetPath, allowedWorkspaces) {
  if (!targetPath || !Array.isArray(allowedWorkspaces) || allowedWorkspaces.length === 0) return false;
  const normTarget = normalizeWorkspacePath(targetPath);
  if (!normTarget) return false;
  return allowedWorkspaces.some((ws) => isPathInsideRoot(ws, normTarget));
}
function normalizeOrigin(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  try {
    const u = new URL(text);
    const proto = u.protocol === "wss:" ? "https:" : u.protocol === "ws:" ? "http:" : u.protocol;
    return `${proto}//${u.host}`.toLowerCase();
  } catch {
    return "";
  }
}
function sanitizeUrlForDisplayAndLog(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  try {
    const u = new URL(text);
    const sensitiveParams = ["token", "access_token", "id_token", "refresh_token", "code", "secret", "apikey", "api_key", "key", "password", "auth"];
    for (const param of sensitiveParams) {
      if (u.searchParams.has(param)) u.searchParams.set(param, "\u2022\u2022\u2022\u2022\u2022\u2022");
    }
    if (u.username) u.username = "\u2022\u2022\u2022";
    if (u.password) u.password = "\u2022\u2022\u2022";
    return u.toString();
  } catch {
    return text.replace(/([?&](?:token|access_token|secret|password|api_key|apikey|code)=)[^&\s]+/gi, "$1\u2022\u2022\u2022\u2022\u2022\u2022");
  }
}
function urlContainsCredentials(raw) {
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
function validateManagedRelayUrl(rawUrl, policy) {
  const text = String(rawUrl || "").trim();
  if (!text) return { ok: false, error: "\u53D7\u7BA1\u6A21\u5F0F\u4E0B\u7F3A\u5C11\u4E2D\u7EE7\u670D\u52A1\u5730\u5740" };
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: "\u4E2D\u7EE7\u670D\u52A1\u5730\u5740\u683C\u5F0F\u65E0\u6548" };
  }
  if (urlContainsCredentials(text)) {
    return { ok: false, error: "\u7981\u6B62\u5728\u4E2D\u7EE7\u5730\u5740\u6216\u67E5\u8BE2\u53C2\u6570\u4E2D\u643A\u5E26\u767B\u5F55\u51ED\u636E" };
  }
  const host = url.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if (policy.enforceTls) {
    const isSecure = url.protocol === "wss:";
    const allowedTestLoopback = Boolean(policy.allowLoopbackWsForTest && isLoopback && url.protocol === "ws:");
    if (!isSecure && !allowedTestLoopback) {
      return { ok: false, error: "\u5355\u4F4D\u7B56\u7565\u5F3A\u5236\u8981\u6C42\u52A0\u5BC6\u8FDE\u63A5\uFF08wss://\uFF09\uFF0C\u5DF2\u963B\u6B62\u4E0D\u5B89\u5168\u8FDE\u63A5" };
    }
  }
  if (policy.managed && Array.isArray(policy.allowedRelayOrigins) && policy.allowedRelayOrigins.length > 0) {
    const origin = normalizeOrigin(text);
    const allowed = policy.allowedRelayOrigins.map(normalizeOrigin).filter(Boolean);
    if (!allowed.includes(origin)) {
      return { ok: false, error: `\u4E2D\u7EE7\u5730\u5740 ${origin} \u4E0D\u5728\u5355\u4F4D\u5141\u8BB8\u7684\u63A5\u5165\u670D\u52A1\u5217\u8868\u4E2D` };
    }
  }
  return { ok: true };
}
function isLoopbackIssuer(issuer) {
  try {
    const h = new URL(issuer).hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}
function verifyPolicySignature(rawPayload, signatureBase64, publicKeyPem) {
  if (!signatureBase64 || !publicKeyPem) return false;
  try {
    const canonical = JSON.stringify(rawPayload);
    const sig = Buffer.from(signatureBase64, "base64");
    return crypto2.verify(null, Buffer.from(canonical, "utf8"), publicKeyPem, sig) || crypto2.verify("RSA-SHA256", Buffer.from(canonical, "utf8"), publicKeyPem, sig);
  } catch {
    return false;
  }
}
function parseEnterprisePolicy(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "\u5355\u4F4D\u7B56\u7565\u5185\u5BB9\u65E0\u6548" };
  }
  if (raw.managed !== true) {
    return { ok: false, error: "\u5355\u4F4D\u7B56\u7565\u7F3A\u5C11\u53D7\u7BA1\u6807\u8BB0\uFF08managed: true\uFF09" };
  }
  const orgName = String(raw.orgName || "").trim();
  const policyVersion = String(raw.policyVersion || "").trim();
  if (!orgName || !policyVersion) {
    return { ok: false, error: "\u5355\u4F4D\u7B56\u7565\u7F3A\u5C11 orgName \u6216 policyVersion" };
  }
  const allowedRelayOrigins = Array.isArray(raw.allowedRelayOrigins) ? raw.allowedRelayOrigins.map((item) => normalizeOrigin(String(item || ""))).filter(Boolean) : [];
  const allowedIssuers = Array.isArray(raw.allowedIssuers) ? raw.allowedIssuers.map((item) => String(item || "").trim().replace(/\/+$/, "")).filter(Boolean) : [];
  if (allowedRelayOrigins.length === 0) {
    return { ok: false, error: "\u53D7\u7BA1\u7B56\u7565\u5FC5\u987B\u660E\u786E\u914D\u7F6E allowedRelayOrigins" };
  }
  const requireIam = raw.requireIam !== false;
  if (requireIam && allowedIssuers.length === 0) {
    return { ok: false, error: "\u53D7\u7BA1\u7B56\u7565\u542F\u7528 IAM \u65F6\u5FC5\u987B\u660E\u786E\u914D\u7F6E allowedIssuers" };
  }
  const enforceTls = raw.enforceTls !== false;
  const allowLoopbackWsForTest = raw.allowLoopbackWsForTest === true;
  if (enforceTls) {
    for (const iss of allowedIssuers) {
      if (!iss.startsWith("https://") && !(allowLoopbackWsForTest && isLoopbackIssuer(iss))) {
        return { ok: false, error: `\u53D7\u7BA1\u7B56\u7565\u7684 IAM \u5730\u5740\u5FC5\u987B\u4F7F\u7528 HTTPS\uFF1A${iss}` };
      }
    }
  }
  const blockedLevelsRaw = Array.isArray(raw.blockedClassificationLevels) ? raw.blockedClassificationLevels.map((v) => normalizeClassification(v, "secret")) : ["secret"];
  const summaryLevelsRaw = Array.isArray(raw.summaryOnlyClassificationLevels) ? raw.summaryOnlyClassificationLevels.map((v) => normalizeClassification(v, "restricted")) : [];
  const maxGrantTtlHours = Number(raw.maxGrantTtlHours);
  const resolvedTtl = Number.isFinite(maxGrantTtlHours) && maxGrantTtlHours > 0 ? Math.min(maxGrantTtlHours, 24 * 365) : 24 * 7;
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
  const policy = {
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
    watermarkTemplate: String(raw.watermarkTemplate || "{{user}} \xB7 {{device}} \xB7 {{time}}").trim().slice(0, 120),
    requireDeviceBiometricForSensitive: raw.requireDeviceBiometricForSensitive !== false,
    maxClassificationPersonal: normalizeClassification(raw.maxClassificationPersonal, "internal"),
    maxClassificationManaged: normalizeClassification(raw.maxClassificationManaged, "restricted"),
    blockedClassificationLevels: [...new Set(blockedLevelsRaw)],
    summaryOnlyClassificationLevels: [...new Set(summaryLevelsRaw)],
    summaryOnlyFieldNames: Array.isArray(raw.summaryOnlyFieldNames) ? raw.summaryOnlyFieldNames.map((v) => String(v || "").trim()).filter(Boolean) : [...DEFAULT_PERSONAL_POLICY.summaryOnlyFieldNames],
    allowedModelEndpoints: Array.isArray(raw.allowedModelEndpoints) ? raw.allowedModelEndpoints.map((v) => String(v || "").trim().replace(/\/+$/, "")).filter(Boolean) : [],
    allowedToolCategories: Array.isArray(raw.allowedToolCategories) ? raw.allowedToolCategories.map((v) => String(v || "").trim()).filter(Boolean) : ["read", "search", "draft", "summary"],
    sensitivePatterns: Array.isArray(raw.sensitivePatterns) ? raw.sensitivePatterns.filter((r) => r && typeof r.pattern === "string" && r.pattern.length > 0).map((r, idx) => ({
      id: String(r.id || `rule-${idx + 1}`),
      pattern: String(r.pattern),
      flags: typeof r.flags === "string" ? r.flags : "gi",
      action: r.action === "redact" ? "redact" : "block",
      replacement: typeof r.replacement === "string" ? r.replacement : void 0,
      label: typeof r.label === "string" ? r.label : void 0
    })) : [],
    anomalyThresholds: {
      windowMs: Math.max(1e4, Number(rawThresholds.windowMs) || 5 * 6e4),
      maxFileReads: Math.max(1, Number(rawThresholds.maxFileReads) || 60),
      maxPreviewPages: Math.max(1, Number(rawThresholds.maxPreviewPages) || 120),
      maxErrors: Math.max(1, Number(rawThresholds.maxErrors) || 25)
    },
    approvalAuthority: {
      trusted: approvalTrusted,
      ...raw.approvalAuthority?.source ? { source: String(raw.approvalAuthority.source) } : {}
    }
  };
  return { ok: true, policy };
}
async function resolveManagedPolicy({
  policyFilePath = "",
  managedPolicyProvider = null,
  persistedManagedMarker = false,
  trustedPublicKeyPem = ""
} = {}) {
  let raw = null;
  let source = "";
  let attempted = false;
  if (typeof managedPolicyProvider === "function") {
    attempted = true;
    source = "provider";
    try {
      raw = await managedPolicyProvider();
    } catch (err) {
      return {
        mode: "managed-error",
        policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
        error: `\u65E0\u6CD5\u8BFB\u53D6\u5355\u4F4D\u53D7\u7BA1\u7B56\u7565\uFF1A${err instanceof Error ? err.message : String(err)}`,
        source
      };
    }
  } else if (policyFilePath) {
    attempted = true;
    source = policyFilePath;
    try {
      const content = await fs.readFile(policyFilePath, "utf8");
      raw = JSON.parse(content);
    } catch (err) {
      return {
        mode: "managed-error",
        policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
        error: `\u5355\u4F4D\u53D7\u7BA1\u7B56\u7565\u6587\u4EF6\u4E0D\u53EF\u7528\u6216\u683C\u5F0F\u635F\u574F\uFF0C\u5DF2\u963B\u6B62\u964D\u7EA7\u4E3A\u4E2A\u4EBA\u6A21\u5F0F\uFF08${err instanceof Error ? err.message : String(err)}\uFF09`,
        source
      };
    }
  }
  if (raw == null) {
    if (persistedManagedMarker || attempted) {
      return {
        mode: "managed-error",
        policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
        error: "\u8BE5\u7535\u8111\u66FE\u7ED1\u5B9A\u5355\u4F4D\u53D7\u7BA1\u914D\u7F6E\uFF0C\u4F46\u5F53\u524D\u7F3A\u5C11\u53EF\u4FE1\u5355\u4F4D\u7B56\u7565\uFF0C\u5DF2\u62D2\u7EDD\u9759\u9ED8\u5207\u6362\u4E3A\u4E2A\u4EBA\u6A21\u5F0F",
        source: source || "persisted-managed-marker"
      };
    }
    return {
      mode: "personal",
      policy: DEFAULT_PERSONAL_POLICY,
      source: "default-personal"
    };
  }
  if (trustedPublicKeyPem) {
    const signature = String(raw?.signature || "");
    const payload = raw?.policy && typeof raw.policy === "object" ? raw.policy : null;
    if (!payload || !verifyPolicySignature(payload, signature, trustedPublicKeyPem)) {
      return {
        mode: "managed-error",
        policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
        error: "\u5355\u4F4D\u53D7\u7BA1\u7B56\u7565\u7B7E\u540D\u6821\u9A8C\u5931\u8D25\uFF0C\u5DF2\u963B\u6B62\u751F\u6548",
        source
      };
    }
    raw = payload;
  } else if (raw?.policy && typeof raw.policy === "object" && raw.signature) {
    return {
      mode: "managed-error",
      policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
      error: "\u68C0\u6D4B\u5230\u5DF2\u7B7E\u540D\u5355\u4F4D\u7B56\u7565\uFF0C\u4F46\u7F3A\u5C11\u53EF\u4FE1\u9A8C\u7B7E\u516C\u94A5",
      source
    };
  }
  const parsed = parseEnterprisePolicy(raw);
  if (parsed.ok === false) {
    return {
      mode: "managed-error",
      policy: { ...DEFAULT_PERSONAL_POLICY, maxActions: { ...DENIED_ALL_ACTIONS } },
      error: parsed.error,
      source
    };
  }
  return {
    mode: "managed",
    policy: parsed.policy,
    source
  };
}
var BROAD_POSIX_PATHS = /* @__PURE__ */ new Set([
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
  "/private/tmp"
]);
var BROAD_WIN_PATHS = /* @__PURE__ */ new Set([
  "c:\\users",
  "c:\\windows",
  "c:\\program files",
  "c:\\program files (x86)",
  "c:\\programdata"
]);
function isBroadSystemWorkspacePath(rawPath) {
  const norm = normalizeWorkspacePath(rawPath);
  if (!norm) {
    return { broad: true, reason: "\u5DE5\u4F5C\u533A\u8DEF\u5F84\u4E0D\u80FD\u4E3A\u7A7A" };
  }
  const root = path.parse(norm).root;
  const isWin = process.platform === "win32" || /^[a-zA-Z]:[\\/]/.test(norm);
  const cmp = isWin ? norm.toLowerCase() : norm;
  if (norm === root) {
    return { broad: true, reason: "\u7981\u6B62\u76F4\u63A5\u6388\u6743\u6839\u76EE\u5F55\u3001\u7CFB\u7EDF\u76EE\u5F55\u6216\u7528\u6237\u4E3B\u76EE\u5F55\uFF0C\u8BF7\u9009\u62E9\u5177\u4F53\u9879\u76EE\u6587\u4EF6\u5939" };
  }
  const homeNorm = normalizeWorkspacePath(os.homedir());
  if (homeNorm && cmp === (isWin ? homeNorm.toLowerCase() : homeNorm)) {
    return { broad: true, reason: "\u7981\u6B62\u76F4\u63A5\u6388\u6743\u6839\u76EE\u5F55\u3001\u7CFB\u7EDF\u76EE\u5F55\u6216\u7528\u6237\u4E3B\u76EE\u5F55\uFF0C\u8BF7\u9009\u62E9\u5177\u4F53\u9879\u76EE\u6587\u4EF6\u5939" };
  }
  const tmpNorm = normalizeWorkspacePath(os.tmpdir());
  if (tmpNorm && cmp === (isWin ? tmpNorm.toLowerCase() : tmpNorm)) {
    return { broad: true, reason: "\u7981\u6B62\u76F4\u63A5\u6388\u6743\u6839\u76EE\u5F55\u3001\u7CFB\u7EDF\u76EE\u5F55\u6216\u7528\u6237\u4E3B\u76EE\u5F55\uFF0C\u8BF7\u9009\u62E9\u5177\u4F53\u9879\u76EE\u6587\u4EF6\u5939" };
  }
  if (BROAD_POSIX_PATHS.has(norm) || BROAD_WIN_PATHS.has(cmp)) {
    return { broad: true, reason: "\u7981\u6B62\u76F4\u63A5\u6388\u6743\u6839\u76EE\u5F55\u3001\u7CFB\u7EDF\u76EE\u5F55\u6216\u7528\u6237\u4E3B\u76EE\u5F55\uFF0C\u8BF7\u9009\u62E9\u5177\u4F53\u9879\u76EE\u6587\u4EF6\u5939" };
  }
  return { broad: false };
}
function validateGrantWorkspaces(rawWorkspaces, policy) {
  const workspaces = normalizeWorkspaceList(rawWorkspaces);
  if (workspaces.length === 0) {
    return { ok: false, error: "\u8BF7\u81F3\u5C11\u9009\u62E9\u4E00\u4E2A\u5141\u8BB8\u8BBF\u95EE\u7684\u5DE5\u4F5C\u533A\u76EE\u5F55" };
  }
  for (const ws of workspaces) {
    const check = isBroadSystemWorkspacePath(ws);
    if (check.broad) {
      return { ok: false, error: `${check.reason}\uFF08${ws}\uFF09` };
    }
  }
  if (policy.managed) {
    if (policy.allowedWorkspaces.length === 0) {
      return { ok: false, error: "\u5355\u4F4D\u7B56\u7565\u672A\u5F00\u653E\u4EFB\u4F55\u53EF\u8FDC\u7A0B\u8BBF\u95EE\u7684\u5DE5\u4F5C\u533A" };
    }
    const forbidden = workspaces.filter((ws) => !isPathWithinWorkspaces(ws, policy.allowedWorkspaces));
    if (forbidden.length > 0) {
      return { ok: false, error: "\u6240\u9009\u5DE5\u4F5C\u533A\u8D85\u51FA\u5355\u4F4D\u5141\u8BB8\u8303\u56F4" };
    }
  }
  return { ok: true, workspaces };
}
function computePolicyCaps(policy, mode) {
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
      approvalAuthorityTrusted: false
    };
  }
  const approvalTrusted = Boolean(policy.approvalAuthority?.trusted);
  const allowCopyPreview = policy.managed ? Boolean(policy.allowCopyPreview && policy.maxActions.copyContent) : Boolean(policy.maxActions.copyContent);
  const allowDownloadOriginal = Boolean(policy.managed && policy.allowDownloadOriginal && approvalTrusted);
  const allowShareOrExport = Boolean(policy.managed && policy.allowShareOrExport && approvalTrusted);
  return {
    managed: Boolean(policy.managed),
    maxGrantTtlHours: policy.maxGrantTtlHours,
    maxActions: {
      ...policy.maxActions,
      downloadOriginal: false,
      exportOrShare: false,
      copyContent: allowCopyPreview
    },
    allowedWorkspaces: policy.managed ? policy.allowedWorkspaces.filter((ws) => !isBroadSystemWorkspacePath(ws).broad) : [],
    allowCopyPreview,
    allowDownloadOriginal,
    allowShareOrExport,
    watermarkEnabled: policy.watermarkEnabled,
    approvalAuthorityTrusted: approvalTrusted
  };
}
function computeEffectiveGrant(policy, grant) {
  const grantWorkspaces = normalizeWorkspaceList(grant.workspaces);
  let workspaces;
  if (policy.managed) {
    workspaces = policy.allowedWorkspaces.length > 0 ? grantWorkspaces.filter((ws) => isPathWithinWorkspaces(ws, policy.allowedWorkspaces)) : [];
  } else {
    workspaces = grantWorkspaces;
  }
  const actions = { ...DENIED_ALL_ACTIONS };
  for (const key of ALL_ACTION_KEYS) {
    actions[key] = Boolean(policy.maxActions[key]) && Boolean(grant.actions?.[key]);
  }
  actions.downloadOriginal = false;
  actions.exportOrShare = false;
  actions.copyContent = Boolean(policy.maxActions.copyContent) && Boolean(grant.actions?.copyContent) && (policy.managed ? policy.allowCopyPreview : true);
  const policyCapClass = grant.deviceTrust === "managed-device" ? policy.maxClassificationManaged : policy.maxClassificationPersonal;
  const grantClass = normalizeClassification(grant.maxClassification, "internal");
  const maxClassification = CLASSIFICATION_RANK[grantClass] <= CLASSIFICATION_RANK[policyCapClass] ? grantClass : policyCapClass;
  const trustOkForExport = Boolean(policy.managed && policy.approvalAuthority?.trusted);
  return {
    workspaces,
    actions,
    maxClassification,
    watermarkEnabled: policy.watermarkEnabled,
    allowDownloadOriginal: Boolean(trustOkForExport && policy.allowDownloadOriginal),
    allowShareOrExport: Boolean(trustOkForExport && policy.allowShareOrExport),
    allowCopyPreview: actions.copyContent,
    requireReauthForSensitive: policy.requireDeviceBiometricForSensitive
  };
}
function isGrantExpired(grant, nowMs = Date.now()) {
  if (!grant.expiresAt) return false;
  const expMs = Date.parse(grant.expiresAt);
  if (!Number.isFinite(expMs)) return true;
  return expMs <= nowMs;
}
function clampGrantExpiry(requestedIso, policy, nowMs = Date.now()) {
  const maxMs = nowMs + policy.maxGrantTtlHours * 36e5;
  if (!requestedIso) {
    return new Date(maxMs).toISOString();
  }
  const reqMs = Date.parse(requestedIso);
  if (!Number.isFinite(reqMs) || reqMs <= nowMs) {
    return new Date(nowMs + 24 * 36e5).toISOString();
  }
  return new Date(Math.min(reqMs, maxMs)).toISOString();
}
function createLegacyNeedsScopeGrant({
  deviceId,
  deviceName,
  publicKey,
  hostId,
  hostFingerprint,
  issuer = "",
  userSub = ""
}) {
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
    grantVersion: 1
  };
}
function evaluateDeviceAccess({
  grant,
  policy,
  mode,
  expectedHostId,
  expectedIssuer = "",
  expectedUserSub = "",
  presentedPublicKey = "",
  requiredAction,
  targetWorkspacePath = "",
  nowMs = Date.now()
}) {
  if (mode === "managed-error") {
    return { ok: false, code: "MANAGED_POLICY_ERROR", error: "\u5355\u4F4D\u53D7\u7BA1\u7B56\u7565\u5F02\u5E38\uFF0C\u8FDC\u7A0B\u8BBF\u95EE\u5DF2\u6682\u505C" };
  }
  if (!grant) {
    return { ok: false, code: "DEVICE_UNAUTHORIZED", error: "\u8BBE\u5907\u672A\u83B7\u6388\u6743" };
  }
  if (grant.status === "revoked") {
    return { ok: false, code: "DEVICE_REVOKED", error: "\u8BBE\u5907\u6388\u6743\u5DF2\u88AB\u64A4\u9500" };
  }
  if (grant.status === "legacy-needs-scope") {
    return { ok: false, code: "DEVICE_SCOPE_REQUIRED", error: "\u8BE5\u65E7\u8BBE\u5907\u5C1A\u672A\u914D\u7F6E\u6388\u6743\u8303\u56F4\uFF0C\u8BF7\u5728\u7535\u8111\u7AEF\u8865\u9009\u5141\u8BB8\u7684\u5DE5\u4F5C\u533A" };
  }
  if (grant.status === "pending") {
    return { ok: false, code: "PENDING_APPROVAL", error: "\u8BBE\u5907\u6B63\u5728\u7B49\u5F85\u7535\u8111\u7AEF\u6838\u51C6" };
  }
  if (grant.status === "expired" || isGrantExpired(grant, nowMs)) {
    return { ok: false, code: "DEVICE_EXPIRED", error: "\u8BBE\u5907\u6388\u6743\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u5728\u7535\u8111\u7AEF\u91CD\u65B0\u6838\u51C6" };
  }
  if (expectedHostId && grant.hostId !== expectedHostId) {
    return { ok: false, code: "HOST_MISMATCH", error: "\u6388\u6743\u4E0E\u5F53\u524D\u7535\u8111\u4E0D\u5339\u914D" };
  }
  if (expectedIssuer && grant.issuer && grant.issuer.replace(/\/+$/, "") !== expectedIssuer.replace(/\/+$/, "")) {
    return { ok: false, code: "ISSUER_MISMATCH", error: "\u6388\u6743\u4E0E\u5F53\u524D\u8BA4\u8BC1\u670D\u52A1\u4E0D\u5339\u914D" };
  }
  if (expectedUserSub && grant.userSub && grant.userSub !== expectedUserSub) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: "\u6388\u6743\u4E0E\u5F53\u524D\u8D26\u53F7\u4E0D\u5339\u914D" };
  }
  if (presentedPublicKey && grant.publicKey !== presentedPublicKey) {
    return { ok: false, code: "DEVICE_IDENTITY_CHANGED", error: "\u8BBE\u5907\u8EAB\u4EFD\u5BC6\u94A5\u5DF2\u53D8\u5316\uFF0C\u9700\u91CD\u65B0\u6838\u51C6" };
  }
  const effective = computeEffectiveGrant(policy, grant);
  if (requiredAction && !effective.actions[requiredAction]) {
    return { ok: false, code: "PERMISSION_DENIED", error: `\u5F53\u524D\u8BBE\u5907\u672A\u88AB\u5141\u8BB8\u6267\u884C\u6B64\u64CD\u4F5C\uFF08${requiredAction}\uFF09` };
  }
  if (targetWorkspacePath) {
    if (!isPathWithinWorkspaces(targetWorkspacePath, effective.workspaces)) {
      return { ok: false, code: "WORKSPACE_FORBIDDEN", error: "\u65E0\u6743\u8BBF\u95EE\u8BE5\u5DE5\u4F5C\u533A" };
    }
  }
  return { ok: true, effective };
}
function renderWatermarkText(template, ctx) {
  const user = String(ctx.user || "\u5458\u5DE5").slice(0, 32);
  const device = String(ctx.device || "\u6388\u6743\u8BBE\u5907").slice(0, 32);
  const host = String(ctx.host || "DYWorker").slice(0, 32);
  const time = String(ctx.time || (/* @__PURE__ */ new Date()).toLocaleString("zh-CN", { hour12: false }));
  return String(template || "{{user}} \xB7 {{device}} \xB7 {{time}}").replaceAll("{{user}}", user).replaceAll("{{device}}", device).replaceAll("{{host}}", host).replaceAll("{{time}}", time);
}
function shortKeyFingerprint(publicKeyBase64) {
  const hash = crypto2.createHash("sha256").update(String(publicKeyBase64 || ""), "utf8").digest("hex");
  return `${hash.slice(0, 4)}-${hash.slice(4, 8)}`.toUpperCase();
}

// builtin-plugins/dyworker-remote-relay/host/remote-audit.mts
import crypto3 from "node:crypto";
import { promises as fs2 } from "node:fs";
import path2 from "node:path";
var MAX_AUDIT_FILE_BYTES = 10 * 1024 * 1024;
var MAX_RECENT_ACTIVITIES = 50;
function hashShort(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  return crypto3.createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}
function sanitizeIdentifier(raw, maxLen = 64) {
  const s = String(raw || "").replace(/[\r\n\t]+/g, " ").trim();
  if (/eyJ[A-Za-z0-9_-]{10,}\./.test(s)) return "[REDACTED_TOKEN]";
  if (/sk-[A-Za-z0-9_-]{16,}/.test(s)) return "[REDACTED_KEY]";
  if (/Bearer\s+\S+/i.test(s)) return "[REDACTED_BEARER]";
  return s.slice(0, maxLen);
}
function createRemoteAuditLogger(options = {}) {
  const filePath = options.filePath || "";
  const maxFileBytes = options.maxFileBytes || MAX_AUDIT_FILE_BYTES;
  const recent = [];
  const anomalyAlerts = [];
  const deviceWindows = /* @__PURE__ */ new Map();
  let writeChain = Promise.resolve();
  function defaultThresholds() {
    return options.getThresholds?.() || {
      windowMs: 5 * 6e4,
      maxFileReads: 60,
      maxPreviewPages: 120,
      maxErrors: 25
    };
  }
  async function appendLine(entry) {
    if (!filePath) return;
    try {
      await fs2.mkdir(path2.dirname(filePath), { recursive: true });
      const stat = await fs2.stat(filePath).catch(() => null);
      if (stat && stat.size >= maxFileBytes) {
        const rotated = `${filePath}.1`;
        await fs2.rename(filePath, rotated).catch(() => {
        });
      }
      await fs2.appendFile(filePath, `${JSON.stringify(entry)}
`, { encoding: "utf8", mode: 384 });
    } catch {
    }
  }
  function record(input) {
    const entry = {
      ts: (/* @__PURE__ */ new Date()).toISOString(),
      eventId: crypto3.randomUUID(),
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
      reasonCode: sanitizeIdentifier(input.reasonCode, 48)
    };
    recent.unshift(entry);
    if (recent.length > MAX_RECENT_ACTIVITIES) recent.length = MAX_RECENT_ACTIVITIES;
    if (filePath) {
      writeChain = writeChain.then(() => appendLine(entry)).catch(() => {
      });
    }
    return entry;
  }
  function trackAccess(deviceId, deviceName, kind, count = 1, nowMs = Date.now()) {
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
      reason = `\u77ED\u65F6\u95F4\u5185\u8BFB\u53D6\u6587\u4EF6\u6B21\u6570\u8FC7\u591A\uFF08${reads}/${thresholds.maxFileReads}\uFF09`;
    } else if (pages > thresholds.maxPreviewPages) {
      reason = `\u77ED\u65F6\u95F4\u5185\u9884\u89C8\u9875\u6570\u8FC7\u591A\uFF08${pages}/${thresholds.maxPreviewPages}\uFF09`;
    } else if (errors > thresholds.maxErrors) {
      reason = `\u77ED\u65F6\u95F4\u5185\u5F02\u5E38/\u62D2\u7EDD\u8BF7\u6C42\u8FC7\u591A\uFF08${errors}/${thresholds.maxErrors}\uFF09`;
    }
    if (reason) {
      const result = { anomaly: true, reason, counts: { reads, pages, errors } };
      anomalyAlerts.unshift({
        ts: new Date(nowMs).toISOString(),
        deviceId: cleanId,
        deviceName: sanitizeIdentifier(deviceName, 48),
        reason,
        counts: { reads, pages, errors }
      });
      if (anomalyAlerts.length > 20) anomalyAlerts.length = 20;
      options.onAnomaly?.(cleanId, result);
      return result;
    }
    return { anomaly: false, counts: { reads, pages, errors } };
  }
  function clearDeviceWindow(deviceId) {
    deviceWindows.delete(String(deviceId || "").trim());
  }
  return {
    record,
    trackAccess,
    clearDeviceWindow,
    getRecentActivities: () => [...recent],
    getAlerts: () => [...anomalyAlerts],
    flush: () => writeChain,
    filePath
  };
}

// builtin-plugins/dyworker-remote-relay/host/remote-relay.mts
var DEFAULT_RELAY_PATH = "/api/v1/dyworker/relay";
var MAX_REMOTE_FILE_BYTES = 8 * 1024 * 1024;
var HEARTBEAT_INTERVAL_MS = 25e3;
var MAX_RECONNECT_MS = 3e4;
var execFileAsync = promisify(execFile);
var machineFingerprintCache = /* @__PURE__ */ new Map();
function hashMachineFingerprint(platform, rawId) {
  const clean = String(rawId || "").trim().toLowerCase();
  if (!clean) return "";
  return crypto4.createHash("sha256").update(`dyworker-host-fp-v1:${platform}:${clean}`, "utf8").digest("hex").slice(0, 32);
}
function detectMachineFingerprint(platform = process.platform) {
  const cached = machineFingerprintCache.get(platform);
  if (cached) return cached;
  const task = (async () => {
    let rawId = "";
    try {
      if (platform === "darwin") {
        const { stdout } = await execFileAsync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
          encoding: "utf8",
          timeout: 2e3
        });
        const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(String(stdout || ""));
        if (match?.[1]) rawId = match[1];
      } else if (platform === "win32") {
        const { stdout } = await execFileAsync(
          "reg",
          ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
          { encoding: "utf8", timeout: 2e3 }
        );
        const match = /MachineGuid\s+REG_\w+\s+([^\r\n]+)/i.exec(String(stdout || ""));
        if (match?.[1]) rawId = match[1];
      } else if (platform === "linux") {
        for (const candidate of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
          try {
            const text = await fs3.readFile(candidate, "utf8");
            const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || "";
            if (firstLine) {
              rawId = firstLine;
              break;
            }
          } catch {
          }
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
function pickLanIPv4(interfaces = os2.networkInterfaces()) {
  const candidates = [];
  for (const [name2, list] of Object.entries(interfaces || {})) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (!info || info.internal || info.family !== "IPv4") continue;
      const addr = String(info.address || "").trim();
      if (!addr || addr.startsWith("127.") || addr.startsWith("169.254.")) continue;
      let score = 1;
      if (/^en\d+$|^wlan\d+$|^eth\d+$/.test(name2)) score += 10;
      if (name2 === "en0" || name2 === "en1") score += 5;
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(addr)) score += 5;
      candidates.push({ name: name2, address: addr, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return candidates[0]?.address || "";
}
function resolveQrRelayUrl(effectiveUrl, interfaces = os2.networkInterfaces()) {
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
function normalizeRemoteRelayUrl(raw, fallbackTelemetryUrl = "") {
  const input = String(raw || "").trim();
  if (input) {
    try {
      const normalized = input.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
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
function resolveEffectiveRelayUrl({
  relayUrl = "",
  authIssuer = "",
  telemetryServiceUrl = "",
  defaultRelayUrl = ""
}) {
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
function guessMimeType(filePath) {
  const ext = path3.extname(filePath).toLowerCase();
  const map = {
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
    ".mov": "video/quicktime"
  };
  return map[ext] || "application/octet-stream";
}
function isBinaryMime(mime, filePath) {
  if (mime === "image/svg+xml") return false;
  if (mime.startsWith("image/") || mime === "application/pdf" || mime.startsWith("audio/") || mime.startsWith("video/")) return true;
  if (mime.includes("officedocument") || mime === "application/msword" || mime === "application/vnd.ms-excel" || mime === "application/vnd.ms-powerpoint") {
    return true;
  }
  const ext = path3.extname(filePath).toLowerCase();
  return [".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic", ".avif", ".bmp", ".ico", ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".zip", ".gz", ".tar", ".mp3", ".wav", ".m4a", ".mp4", ".mov"].includes(ext);
}
function createRemoteRelayManager(deps) {
  const WS = deps.WebSocketImpl || globalThis.WebSocket;
  let state = null;
  let loaded = false;
  let ws = null;
  let enabled = false;
  let relayUrl = "";
  let effectiveRelayUrl = "";
  let relayUrlSource = "none";
  let authService = deps.authService ?? null;
  let offAuthChange = null;
  let authIssuer = "";
  let lastAuthKey = "";
  const defaultRelayUrl = String(deps.defaultRelayUrl ?? process.env.DYWORKER_DEFAULT_RELAY_URL ?? "").trim();
  let hostName = os2.hostname() || "DYWorker \u684C\u9762\u7AEF";
  let connected = false;
  let connecting = false;
  let stopped = false;
  let lastError = "";
  let reconnectAttempt = 0;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let authRefreshTimer = null;
  let pairCode = null;
  let pairCodePreapproved = null;
  const onlineDevices = /* @__PURE__ */ new Set();
  const push = deps.completionPush ?? createCompletionPush();
  const pushDevices = /* @__PURE__ */ new Map();
  const notifiedRuns = /* @__PURE__ */ new Set();
  const sharedKeys = /* @__PURE__ */ new Map();
  const pendingPairRequests = /* @__PURE__ */ new Map();
  const pendingDeviceApprovals = /* @__PURE__ */ new Map();
  const reauthRequiredDevices = /* @__PURE__ */ new Set();
  let activeAccountSub = "";
  const ownerMismatchRetriedSubs = /* @__PURE__ */ new Set();
  let resolvedHardwareFingerprint = null;
  let policyMode = "personal";
  let activePolicy = DEFAULT_PERSONAL_POLICY;
  let policyError = "";
  let secretStorageLocked = false;
  let secretStorageStatus = "unavailable";
  let loadPromise = null;
  let persistChain = Promise.resolve();
  const auditLogger = createRemoteAuditLogger({
    filePath: deps.auditFile || path3.join(path3.dirname(deps.stateFile), "remote-security-audit.jsonl"),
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
        count: info.counts?.reads || info.counts?.pages || 1
      });
      if (connected && onlineDevices.has(deviceId)) {
        sendEncryptedRaw(deviceId, {
          kind: "event",
          event: "security.reauthRequired",
          data: {
            code: "REAUTH_REQUIRED",
            message: info.reason || "\u68C0\u6D4B\u5230\u5F02\u5E38\u9AD8\u9891\u8BBF\u95EE\uFF0C\u8BF7\u5148\u9A8C\u8BC1\u672C\u4EBA\u8EAB\u4EFD"
          }
        });
      }
      emitState();
    }
  });
  function secretStorageAvailable() {
    try {
      return Boolean(deps.secretStorage?.isEncryptionAvailable?.());
    } catch {
      return false;
    }
  }
  function encryptSecretField(plain) {
    if (!plain) return { value: "", encrypted: false };
    if (secretStorageAvailable()) {
      return {
        value: deps.secretStorage.encryptString(plain).toString("base64"),
        encrypted: true
      };
    }
    if (deps.allowPlaintextSecretsForTests) {
      secretStorageStatus = "plaintext-test";
      return { value: plain, encrypted: false };
    }
    if (deps.secretStorage) {
      throw Object.assign(new Error("\u7CFB\u7EDF\u5B89\u5168\u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u5DF2\u963B\u6B62\u5C06\u957F\u671F\u79C1\u5BC6\u51ED\u636E\u964D\u7EA7\u4E3A\u660E\u6587"), {
        code: "SECRET_STORAGE_UNAVAILABLE"
      });
    }
    secretStorageStatus = "unavailable";
    return { value: plain, encrypted: false };
  }
  function decryptSecretField(value, encrypted) {
    if (!value) return { ok: true, value: "" };
    if (!encrypted) return { ok: true, value };
    if (!secretStorageAvailable()) {
      return { ok: false, error: "\u7CFB\u7EDF\u5B89\u5168\u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u65E0\u6CD5\u89E3\u5BC6\u957F\u671F\u79C1\u5BC6\u51ED\u636E\uFF1B\u5DF2\u4FDD\u7559\u539F\u6587\u4EF6\u4E14\u963B\u6B62\u964D\u7EA7" };
    }
    try {
      return { ok: true, value: deps.secretStorage.decryptString(Buffer.from(value, "base64")) };
    } catch {
      return { ok: false, error: "\u7CFB\u7EDF\u5B89\u5168\u5B58\u50A8\u89E3\u5BC6\u5931\u8D25\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u4EF6\u4E14\u963B\u6B62\u8986\u76D6\u6216\u964D\u7EA7\u4E3A\u660E\u6587" };
    }
  }
  async function resolveHardwareFingerprint() {
    if (resolvedHardwareFingerprint !== null) return resolvedHardwareFingerprint;
    let fp = "";
    try {
      if (typeof deps.machineFingerprint === "function") {
        fp = String(await deps.machineFingerprint() || "").trim().slice(0, 64);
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
  function getHostFingerprint() {
    return String(state?.machineFingerprint || resolvedHardwareFingerprint || "").trim();
  }
  function createIdentity() {
    const keys = generateX25519KeyPair();
    return {
      hostId: crypto4.randomUUID(),
      hostSecret: crypto4.randomBytes(32).toString("hex"),
      privateKeyPem: keys.privateKeyPem,
      publicKeyBase64: keys.publicKeyBase64,
      devices: []
    };
  }
  function normalizeGrant(raw, device, hostId, hostFingerprint) {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.workspaces)) {
      return createLegacyNeedsScopeGrant({
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        publicKey: device.publicKey,
        hostId,
        hostFingerprint
      });
    }
    const statusRaw = String(raw.status || "legacy-needs-scope");
    const validStatuses = ["pending", "approved", "legacy-needs-scope", "revoked", "expired"];
    const status = validStatuses.includes(statusRaw) ? statusRaw : "legacy-needs-scope";
    const workspaces = normalizeWorkspaceList(raw.workspaces);
    const effectiveStatus = status === "approved" && workspaces.length === 0 ? "legacy-needs-scope" : status;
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
      ...raw.approvedAt ? { approvedAt: String(raw.approvedAt) } : {},
      ...raw.approvedBy ? { approvedBy: String(raw.approvedBy) } : {},
      ...raw.expiresAt ? { expiresAt: String(raw.expiresAt) } : {},
      ...raw.revokedAt ? { revokedAt: String(raw.revokedAt) } : {},
      ...raw.revokeReason ? { revokeReason: String(raw.revokeReason) } : {},
      grantVersion: Math.max(1, Number(raw.grantVersion) || 1)
    };
  }
  function normalizeIdentity(raw, hostFingerprint = "") {
    if (!raw?.hostId || !raw?.hostSecret || !raw?.privateKeyPem || !raw?.publicKeyBase64) {
      return { ok: false, error: "\u8EAB\u4EFD\u6570\u636E\u4E0D\u5B8C\u6574" };
    }
    const decSecret = decryptSecretField(String(raw.hostSecret), raw.hostSecretEncrypted === true);
    if (decSecret.ok === false) return { ok: false, error: decSecret.error };
    const decPriv = decryptSecretField(String(raw.privateKeyPem), raw.privateKeyEncrypted === true);
    if (decPriv.ok === false) return { ok: false, error: decPriv.error };
    const hostId = String(raw.hostId);
    const devices = (Array.isArray(raw.devices) ? raw.devices : []).filter((d) => d && d.deviceId && d.publicKey && d.tokenHash).map((d) => {
      const deviceId = String(d.deviceId);
      const deviceName = String(d.deviceName || "iOS \u8BBE\u5907");
      const publicKey = String(d.publicKey);
      return {
        deviceId,
        deviceName,
        publicKey,
        tokenHash: String(d.tokenHash),
        pairedAt: String(d.pairedAt || (/* @__PURE__ */ new Date()).toISOString()),
        ...d.lastSeenAt ? { lastSeenAt: String(d.lastSeenAt) } : {},
        grant: normalizeGrant(d.grant, { deviceId, deviceName, publicKey }, hostId, hostFingerprint)
      };
    });
    const revokedDevices = Array.isArray(raw.revokedDevices) ? raw.revokedDevices.filter((r) => r && r.deviceId).map((r) => ({
      deviceId: String(r.deviceId),
      publicKey: String(r.publicKey || ""),
      revokedAt: String(r.revokedAt || (/* @__PURE__ */ new Date()).toISOString()),
      ...r.reason ? { reason: String(r.reason) } : {}
    })) : [];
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
        ...revokedDevices.length > 0 ? { revokedDevices } : {}
      }
    };
  }
  function getActiveIdentity() {
    if (!state) return null;
    if (activeAccountSub) {
      return state.accountStates?.[activeAccountSub] || null;
    }
    return state;
  }
  async function ensureActiveIdentity(sub) {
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
  async function rotateActiveAccountIdentity() {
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
    void connect2();
  }
  function serializeIdentityForDisk(identity) {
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
      ...identity.revokedDevices?.length ? { revokedDevices: identity.revokedDevices } : {}
    };
  }
  async function refreshManagedPolicy() {
    const resolution = await resolveManagedPolicy({
      policyFilePath: deps.managedPolicyFilePath ?? process.env.DYWORKER_MANAGED_POLICY_FILE ?? "",
      managedPolicyProvider: deps.managedPolicyProvider ?? null,
      persistedManagedMarker: Boolean(state?.managedMarker),
      trustedPublicKeyPem: deps.trustedPolicyPublicKeyPem || ""
    });
    policyMode = resolution.mode;
    activePolicy = resolution.policy;
    policyError = resolution.error || "";
    if (resolution.mode === "managed" && state && !state.managedMarker && !secretStorageLocked) {
      state.managedMarker = true;
      await persist().catch(() => {
      });
    }
    return resolution;
  }
  async function loadStateFromDisk() {
    const hardwareFp = await resolveHardwareFingerprint();
    let rawText = "";
    try {
      rawText = await fs3.readFile(deps.stateFile, "utf8");
    } catch (err) {
      if (err?.code !== "ENOENT") {
        secretStorageLocked = true;
        secretStorageStatus = "locked";
        lastError = `\u65E0\u6CD5\u8BFB\u53D6\u8FDC\u7A0B\u8BBE\u5907\u72B6\u6001\u6587\u4EF6\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u4EF6\uFF1A${err instanceof Error ? err.message : String(err)}`;
        loaded = true;
        return null;
      }
      state = {
        ...createIdentity(),
        schemaVersion: 2,
        machineFingerprint: hardwareFp || crypto4.randomBytes(16).toString("hex")
      };
      try {
        await persist();
        loaded = true;
      } catch (persistErr) {
        if (persistErr?.code === "SECRET_STORAGE_UNAVAILABLE") {
          secretStorageLocked = true;
          secretStorageStatus = "locked";
          loaded = true;
        }
        lastError = persistErr instanceof Error ? persistErr.message : String(persistErr);
      }
      return state;
    }
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      secretStorageLocked = true;
      secretStorageStatus = "locked";
      lastError = "\u8FDC\u7A0B\u8BBE\u5907\u72B6\u6001\u6587\u4EF6\u683C\u5F0F\u635F\u574F\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u4EF6\u5E76\u963B\u6B62\u4E0D\u5B89\u5168\u542F\u52A8";
      loaded = true;
      return null;
    }
    const storedFp = String(parsed?.machineFingerprint || "").trim();
    const nextFp = storedFp || hardwareFp || crypto4.randomBytes(16).toString("hex");
    const rootNormalized = normalizeIdentity(parsed, nextFp);
    if (rootNormalized.ok === false) {
      secretStorageLocked = true;
      secretStorageStatus = "locked";
      lastError = rootNormalized.error;
      loaded = true;
      return null;
    }
    if (hardwareFp && storedFp && storedFp !== hardwareFp) {
      state = {
        ...createIdentity(),
        schemaVersion: 2,
        machineFingerprint: hardwareFp,
        ...parsed?.managedMarker ? { managedMarker: true } : {}
      };
      loaded = true;
      await persist();
      return state;
    }
    const accountStates = {};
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
      ...parsed?.managedMarker ? { managedMarker: true } : {},
      ...Object.keys(accountStates).length > 0 ? { accountStates } : {}
    };
    secretStorageStatus = secretStorageAvailable() ? "encrypted" : deps.allowPlaintextSecretsForTests ? "plaintext-test" : "unavailable";
    loaded = true;
    if (!storedFp || anyNeedsReencrypt || Number(parsed?.schemaVersion || 0) < 2) {
      await persist().catch((persistErr) => {
        if (persistErr?.code === "SECRET_STORAGE_UNAVAILABLE") {
          secretStorageLocked = true;
          secretStorageStatus = "locked";
        }
        lastError = persistErr instanceof Error ? persistErr.message : String(persistErr);
      });
    }
    return state;
  }
  function ensureLoaded() {
    if (loaded && (state || secretStorageLocked)) return Promise.resolve(state);
    if (loadPromise) return loadPromise;
    loadPromise = loadStateFromDisk().finally(() => {
      loadPromise = null;
    });
    return loadPromise;
  }
  function persist() {
    const run = async () => {
      if (!state || secretStorageLocked) return;
      const serializedRoot = serializeIdentityForDisk(state);
      const diskState = {
        ...serializedRoot,
        schemaVersion: 2,
        secretsEncrypted: Boolean(serializedRoot.hostSecretEncrypted && serializedRoot.privateKeyEncrypted),
        machineFingerprint: state.machineFingerprint,
        ...state.managedMarker ? { managedMarker: true } : {}
      };
      if (state.accountStates && Object.keys(state.accountStates).length > 0) {
        diskState.accountStates = {};
        for (const [sub, entry] of Object.entries(state.accountStates)) {
          diskState.accountStates[sub] = serializeIdentityForDisk(entry);
        }
      }
      if (diskState.secretsEncrypted) secretStorageStatus = "encrypted";
      await fs3.mkdir(path3.dirname(deps.stateFile), { recursive: true });
      const tmp = `${deps.stateFile}.${process.pid}.${crypto4.randomUUID()}.tmp`;
      try {
        await fs3.writeFile(tmp, JSON.stringify(diskState, null, 2), { encoding: "utf8", mode: 384 });
        await fs3.rename(tmp, deps.stateFile);
        await fs3.chmod(deps.stateFile, 384).catch(() => {
        });
      } catch (err) {
        await fs3.rm(tmp, { force: true }).catch(() => {
        });
        throw err;
      }
    };
    const next = persistChain.catch(() => {
    }).then(run);
    persistChain = next;
    return next;
  }
  function getSharedKey(deviceId) {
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
    const expiresAtMs = rawExp > 0 ? rawExp > 1e12 ? rawExp : rawExp * 1e3 : 0;
    return { loggedIn, userSub, userName, issuer, expiresAtMs };
  }
  function bindAuthChangeListener() {
    offAuthChange?.();
    offAuthChange = null;
    if (!authService?.onChange) return;
    const unsubscribe = authService.onChange(() => {
      if (stopped) return;
      void syncSettings().catch(() => {
      });
    });
    if (typeof unsubscribe === "function") {
      offAuthChange = unsubscribe;
    }
  }
  function buildDeviceGrantFromInput(base, input) {
    const wsCheck = validateGrantWorkspaces(input.workspaces, activePolicy);
    if (wsCheck.ok === false) {
      throw new Error(wsCheck.error);
    }
    const workspaces = wsCheck.workspaces;
    const requestedExpires = input.expiresAt ? input.expiresAt : input.ttlHours && input.ttlHours > 0 ? new Date(Date.now() + input.ttlHours * 36e5).toISOString() : void 0;
    const expiresAt = clampGrantExpiry(requestedExpires, activePolicy);
    const caps = computePolicyCaps(activePolicy, policyMode);
    const rawActions = normalizeActions(input.actions, DEFAULT_DAILY_ACTIONS);
    for (const key of ALL_ACTION_KEYS) {
      rawActions[key] = Boolean(rawActions[key]) && Boolean(caps.maxActions[key]);
    }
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
      approvedAt: (/* @__PURE__ */ new Date()).toISOString(),
      approvedBy: String(input.approvedBy || "desktop-owner").slice(0, 64),
      ...expiresAt ? { expiresAt } : {},
      grantVersion: (base.prevVersion || 0) + 1
    };
  }
  function buildCallerContext(device, requestId = "") {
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
      requestId
    };
  }
  function isDeviceAuthorizedForAction(deviceId, requiredAction, targetWorkspacePath = "", allowWhenReauthRequired = false) {
    const identity = getActiveIdentity();
    if (!identity) {
      return { ok: false, code: "HOST_LOCKED", error: lastError || "\u4E3B\u673A\u8EAB\u4EFD\u672A\u5C31\u7EEA" };
    }
    const dev = identity.devices.find((d) => d.deviceId === deviceId);
    if (!dev) {
      return { ok: false, code: "DEVICE_REVOKED", error: "\u8BBE\u5907\u672A\u6388\u6743\u6216\u5DF2\u88AB\u79FB\u9664" };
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
      targetWorkspacePath
    });
    if (check.ok === false) {
      return { ok: false, code: check.code, error: check.error };
    }
    if (!allowWhenReauthRequired && reauthRequiredDevices.has(deviceId)) {
      return { ok: false, code: "REAUTH_REQUIRED", error: "\u68C0\u6D4B\u5230\u5F02\u5E38\u8BBF\u95EE\u6216\u7B56\u7565\u8981\u6C42\uFF0C\u8BF7\u5148\u5728\u624B\u673A\u4E0A\u9A8C\u8BC1\u672C\u4EBA\u8EAB\u4EFD" };
    }
    const caller = buildCallerContext(dev);
    if (!caller) return { ok: false, code: "DEVICE_UNAUTHORIZED", error: "\u65E0\u6CD5\u5EFA\u7ACB\u8BBE\u5907\u6388\u6743\u4E0A\u4E0B\u6587" };
    return { ok: true, device: dev, caller };
  }
  function getPublicState() {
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
      ...hostFingerprint ? { hostFingerprint } : {},
      hostName,
      connected,
      connecting,
      lastError,
      managementMode: policyMode,
      policyCaps: computePolicyCaps(activePolicy, policyMode),
      ...activePolicy.managed ? { orgName: activePolicy.orgName, policyVersion: activePolicy.policyVersion } : {},
      ...policyError ? { policyError } : {},
      ...secretStorageLocked ? { secretStorageLocked: true } : {},
      secretStorageStatus,
      ...authSnap ? {
        auth: {
          available: true,
          loggedIn: authSnap.loggedIn,
          userSub: authSnap.userSub,
          userName: authSnap.userName
        }
      } : {},
      pairCode: pairCode ? {
        ...pairCode,
        ...pairCode.qrRelayUrl ? { qrRelayUrl: sanitizeUrlForDisplayAndLog(pairCode.qrRelayUrl) } : {}
      } : null,
      pendingRequests: [...pendingDeviceApprovals.values()].map((p) => ({
        reqId: p.reqId,
        mode: p.mode,
        deviceId: p.deviceId,
        deviceName: p.deviceName,
        deviceFingerprint: p.deviceFingerprint,
        userSub: p.userSub,
        reason: p.reason,
        requestedAt: p.requestedAt
      })),
      devices: (identity?.devices || []).map((d) => {
        const grant = d.grant || createLegacyNeedsScopeGrant({
          deviceId: d.deviceId,
          deviceName: d.deviceName,
          publicKey: d.publicKey,
          hostId: identity?.hostId || "",
          hostFingerprint
        });
        const effective = computeEffectiveGrant(activePolicy, grant);
        const expired = grant.status === "approved" && isGrantExpired(grant);
        const status = expired ? "expired" : grant.status;
        return {
          deviceId: d.deviceId,
          deviceName: d.deviceName,
          deviceFingerprint: shortKeyFingerprint(d.publicKey),
          pairedAt: d.pairedAt,
          ...d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {},
          online: onlineDevices.has(d.deviceId),
          status,
          workspaces: effective.workspaces,
          actions: effective.actions,
          maxClassification: effective.maxClassification,
          deviceTrust: grant.deviceTrust,
          ...grant.expiresAt ? { expiresAt: grant.expiresAt } : {},
          needsScopeUpgrade: status === "legacy-needs-scope",
          ...reauthRequiredDevices.has(d.deviceId) ? { reauthRequired: true } : {}
        };
      }),
      recentActivities: auditLogger.getRecentActivities(),
      anomalyAlerts: auditLogger.getAlerts()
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
  function sendRaw(obj) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }
  function sendEncryptedRaw(deviceId, payload, id = "") {
    const identity = getActiveIdentity();
    if (!identity || !connected || !onlineDevices.has(deviceId)) return false;
    const key = getSharedKey(deviceId);
    if (!key) return false;
    try {
      const envelope = encryptJson(key, payload);
      return sendRaw({
        type: "envelope",
        id: id || crypto4.randomUUID(),
        hostId: identity.hostId,
        deviceId,
        payload: envelope
      });
    } catch {
      return false;
    }
  }
  function sendEncrypted(deviceId, payload, id = "", opts) {
    const check = isDeviceAuthorizedForAction(
      deviceId,
      opts?.requiredAction,
      opts?.targetWorkspacePath || "",
      Boolean(opts?.allowWhenReauthRequired)
    );
    if (!check.ok) return false;
    return sendEncryptedRaw(deviceId, payload, id);
  }
  function broadcastEventToAuthorized(event, data, opts) {
    if (!connected || onlineDevices.size === 0) return;
    for (const deviceId of [...onlineDevices]) {
      const check = isDeviceAuthorizedForAction(
        deviceId,
        opts?.requiredAction ?? "viewSessions",
        opts?.workspacePath || ""
      );
      if (!check.ok) continue;
      const sanitized = deps.sanitizeOutgoingEvent ? deps.sanitizeOutgoingEvent(event, data, check.caller) : data;
      if (sanitized === null) continue;
      const outgoing = opts?.pushing?.has(deviceId) ? { ...sanitized, pushPending: true } : sanitized;
      sendEncryptedRaw(deviceId, { kind: "event", event, data: outgoing });
    }
  }
  function requiredActionForMethod(method) {
    switch (method) {
      case "host.info":
      case "security.confirmReauth":
        return void 0;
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
        return void 0;
    }
  }
  async function resolveTargetWorkspaceForRpc(method, params) {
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
  async function dispatchRpc(method, params = {}, caller) {
    switch (method) {
      case "host.info":
        return { ...await deps.getHostInfo(caller), ...push ? { supportsPush: true } : {} };
      case "notifications.register": {
        const token = params?.token;
        if (token === "") {
          pushDevices.delete(caller.deviceId);
          return { ok: true };
        }
        const device = getActiveIdentity()?.devices.find((d) => d.deviceId === caller.deviceId);
        if (!push || !device || typeof token !== "string" || !/^(?:[0-9a-f]{2}){16,256}$/.test(token)) {
          throw new Error("\u65E0\u6CD5\u6CE8\u518C\u4EFB\u52A1\u63D0\u9192");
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
            reasonCode: "REAUTH_VERIFIED"
          });
          emitState();
          return { ok: true, reauthRequired: false };
        }
        return { ok: false, error: "\u672C\u4EBA\u8EAB\u4EFD\u9A8C\u8BC1\u672A\u901A\u8FC7" };
      }
      case "sessions.list": {
        const sessions = await deps.listSessions(caller);
        return { sessions };
      }
      case "sessions.models": {
        const sessionId = String(params?.sessionId || "").trim();
        if (!sessionId || !deps.listSessionModels) throw new Error("\u65E0\u6CD5\u8BFB\u53D6\u4F1A\u8BDD\u6A21\u578B");
        return deps.listSessionModels(sessionId, caller);
      }
      case "sessions.process": {
        const sessionId = String(params?.sessionId || "").trim();
        const messageId = String(params?.messageId || "").trim();
        if (!sessionId || !messageId || !deps.readProcess) throw new Error("\u65E0\u6CD5\u8BFB\u53D6\u5904\u7406\u8FC7\u7A0B");
        return deps.readProcess(sessionId, messageId, params.version, params.offset, caller);
      }
      case "sessions.get": {
        const sessionId = String(params?.sessionId || "").trim();
        if (!sessionId) throw new Error("\u7F3A\u5C11 sessionId");
        const session = await deps.getSession(sessionId, caller);
        if (!session) throw new Error("\u672A\u627E\u5230\u6307\u5B9A\u4F1A\u8BDD\u6216\u65E0\u6743\u8BBF\u95EE");
        return { session };
      }
      case "sessions.forkSafe": {
        const sessionId = String(params?.sessionId || "").trim();
        if (!sessionId) throw new Error("\u7F3A\u5C11 sessionId");
        if (!deps.forkSafeSession) throw new Error("\u5F53\u524D\u684C\u9762\u7AEF\u7248\u672C\u4E0D\u652F\u6301\u65B0\u5EFA\u5B89\u5168\u4F1A\u8BDD");
        const session = await deps.forkSafeSession({
          sessionId,
          title: params?.title ? String(params.title).slice(0, 80) : void 0
        }, caller);
        return { session };
      }
      case "sessions.readAttachment": {
        const sessionId = String(params?.sessionId || "").trim();
        const messageId = String(params?.messageId || "").trim();
        const attachmentIndex = Number(params?.attachmentIndex);
        if (!sessionId || !messageId || !Number.isInteger(attachmentIndex) || attachmentIndex < 0) {
          throw new Error("\u9644\u4EF6\u8BFB\u53D6\u53C2\u6570\u65E0\u6548");
        }
        if (!deps.readSessionAttachment) {
          throw new Error("\u5F53\u524D\u684C\u9762\u7AEF\u7248\u672C\u4E0D\u652F\u6301\u8BFB\u53D6\u6D88\u606F\u9644\u4EF6");
        }
        auditLogger.trackAccess(caller.deviceId, caller.deviceName, "read", 1);
        return deps.readSessionAttachment({
          sessionId,
          messageId,
          attachmentIndex,
          thumbnail: params?.thumbnail !== false
        }, caller);
      }
      case "sessions.previewAttachment": {
        const sessionId = String(params?.sessionId || "").trim();
        const messageId = String(params?.messageId || "").trim();
        const attachmentIndex = Number(params?.attachmentIndex);
        if (!sessionId || !messageId || !Number.isInteger(attachmentIndex) || attachmentIndex < 0) {
          throw new Error("\u9644\u4EF6\u9884\u89C8\u53C2\u6570\u65E0\u6548");
        }
        if (!deps.previewSessionAttachment) {
          throw new Error("\u5F53\u524D\u684C\u9762\u7AEF\u7248\u672C\u4E0D\u652F\u6301\u5B89\u5168\u9644\u4EF6\u9884\u89C8");
        }
        auditLogger.trackAccess(caller.deviceId, caller.deviceName, "page", 1);
        return deps.previewSessionAttachment({
          sessionId,
          messageId,
          attachmentIndex,
          page: params?.page ? Number(params.page) : void 0,
          sheetIndex: params?.sheetIndex !== void 0 ? Number(params.sheetIndex) : void 0,
          rowOffset: params?.rowOffset !== void 0 ? Number(params.rowOffset) : void 0,
          rowLimit: params?.rowLimit !== void 0 ? Number(params.rowLimit) : void 0,
          search: params?.search ? String(params.search) : void 0,
          thumbnail: params?.thumbnail === true
        }, caller);
      }
      case "sessions.create": {
        const workspacePath = String(params?.workspacePath || "").trim();
        if (!workspacePath) throw new Error("\u8BF7\u9009\u62E9\u5DE5\u4F5C\u533A\u76EE\u5F55");
        const session = await deps.createSession({
          workspacePath,
          title: params?.title ? String(params.title).slice(0, 80) : void 0
        }, caller);
        return { session };
      }
      case "agent.send": {
        const sessionId = String(params?.sessionId || "").trim();
        const prompt = String(params?.prompt || "").trim();
        const attachments = Array.isArray(params?.attachments) ? params.attachments : [];
        if (!sessionId) throw new Error("\u7F3A\u5C11 sessionId");
        if (!prompt && attachments.length === 0) throw new Error("\u6D88\u606F\u5185\u5BB9\u4E0D\u80FD\u4E3A\u7A7A");
        if (attachments.length > 0 && !caller.effective.actions.uploadAttachments) {
          throw Object.assign(new Error("\u5F53\u524D\u8BBE\u5907\u672A\u88AB\u5141\u8BB8\u4E0A\u4F20\u4EFB\u52A1\u9644\u4EF6"), { code: "PERMISSION_DENIED" });
        }
        return deps.sendAgentPrompt({
          sessionId,
          prompt,
          ...params?.modelChoice !== void 0 ? { modelChoice: params.modelChoice } : {},
          ...params?.clientRequestId ? { clientRequestId: String(params.clientRequestId).slice(0, 128) } : {},
          attachments
        }, caller);
      }
      case "agent.cancel": {
        const sessionId = String(params?.sessionId || "").trim();
        if (!sessionId) throw new Error("\u7F3A\u5C11 sessionId");
        return deps.cancelAgent({ sessionId, runId: params?.runId ? String(params.runId) : void 0 }, caller);
      }
      case "agent.resolveApproval": {
        const sessionId = String(params?.sessionId || "").trim();
        const actionId = String(params?.actionId || "").trim();
        if (!sessionId || !actionId) throw new Error("\u5BA1\u6279\u53C2\u6570\u4E0D\u5B8C\u6574");
        return deps.resolveApproval({
          sessionId,
          actionId,
          approved: Boolean(params?.approved),
          ...params?.expectedContentHash ? { expectedContentHash: String(params.expectedContentHash) } : {}
        }, caller);
      }
      case "agent.resolveQuestion": {
        const sessionId = String(params?.sessionId || "").trim();
        const requestId = String(params?.requestId || "").trim();
        const answer = String(params?.answer || "");
        if (!sessionId || !requestId) throw new Error("\u63D0\u95EE\u53C2\u6570\u4E0D\u5B8C\u6574");
        return deps.resolveQuestion({ sessionId, requestId, answer }, caller);
      }
      case "inbox.list": {
        const items = await deps.listInbox(caller);
        return { items };
      }
      case "inbox.resolve": {
        const id = String(params?.id || "").trim();
        if (!id) throw new Error("\u7F3A\u5C11\u6536\u4EF6\u7BB1\u6761\u76EE ID");
        return deps.resolveInbox({
          id,
          ...params?.approved !== void 0 ? { approved: Boolean(params.approved) } : {},
          ...params?.answer !== void 0 ? { answer: String(params.answer) } : {},
          ...params?.expectedContentHash ? { expectedContentHash: String(params.expectedContentHash) } : {}
        }, caller);
      }
      case "workspace.listFiles": {
        const workspacePath = String(params?.workspacePath || "").trim();
        if (!workspacePath) throw new Error("\u7F3A\u5C11\u5DE5\u4F5C\u533A\u8DEF\u5F84");
        const entries = await deps.listWorkspaceFiles({
          workspacePath,
          relativePath: params?.relativePath ? String(params.relativePath) : ""
        }, caller);
        return { entries };
      }
      case "workspace.searchFiles": {
        const workspacePath = String(params?.workspacePath || "").trim();
        const query = String(params?.query || "").trim();
        if (!workspacePath) throw new Error("\u7F3A\u5C11\u5DE5\u4F5C\u533A\u8DEF\u5F84");
        if (!deps.searchWorkspaceFiles) throw new Error("\u5F53\u524D\u684C\u9762\u7AEF\u7248\u672C\u4E0D\u652F\u6301\u5DE5\u4F5C\u533A\u641C\u7D22");
        const entries = await deps.searchWorkspaceFiles({ workspacePath, query }, caller);
        return { entries };
      }
      case "workspace.readFile": {
        const workspacePath = String(params?.workspacePath || "").trim();
        const filePath = String(params?.filePath || "").trim();
        if (!workspacePath || !filePath) throw new Error("\u7F3A\u5C11\u6587\u4EF6\u8DEF\u5F84");
        auditLogger.trackAccess(caller.deviceId, caller.deviceName, "read", 1);
        const file = await deps.readWorkspaceFile({ workspacePath, filePath }, caller);
        if (file.size > MAX_REMOTE_FILE_BYTES && !file.previewOnly) {
          throw new Error(`\u6587\u4EF6\u8D85\u8FC7 8MB \u9884\u89C8\u4E0A\u9650\uFF08${Math.round(file.size / 1024 / 1024)}MB\uFF09`);
        }
        const mimeType = file.mimeType || guessMimeType(file.path);
        const binary = file.isBinary ?? isBinaryMime(mimeType, file.path);
        return { ...file, mimeType, isBinary: binary };
      }
      case "workspace.previewFile": {
        const workspacePath = String(params?.workspacePath || "").trim();
        const filePath = String(params?.filePath || "").trim();
        if (!workspacePath || !filePath) throw new Error("\u7F3A\u5C11\u6587\u4EF6\u8DEF\u5F84");
        if (!deps.previewWorkspaceFile) throw new Error("\u5F53\u524D\u684C\u9762\u7AEF\u7248\u672C\u4E0D\u652F\u6301\u5B89\u5168\u5206\u9875\u9884\u89C8");
        auditLogger.trackAccess(caller.deviceId, caller.deviceName, "page", 1);
        return deps.previewWorkspaceFile({
          workspacePath,
          filePath,
          page: params?.page ? Number(params.page) : void 0,
          sheetIndex: params?.sheetIndex !== void 0 ? Number(params.sheetIndex) : void 0,
          rowOffset: params?.rowOffset !== void 0 ? Number(params.rowOffset) : void 0,
          rowLimit: params?.rowLimit !== void 0 ? Number(params.rowLimit) : void 0,
          search: params?.search ? String(params.search) : void 0
        }, caller);
      }
      case "files.requestExport": {
        if (!caller.effective.allowDownloadOriginal || !caller.policy.approvalAuthority?.trusted) {
          throw Object.assign(new Error("\u5F53\u524D\u672A\u542F\u7528\u7ECF\u53EF\u4FE1\u5355\u4F4D\u5BA1\u6279\u7684\u539F\u4EF6\u5916\u53D1\u4E0E\u4E0B\u8F7D\u80FD\u529B"), { code: "ORIGINAL_DOWNLOAD_DISABLED" });
        }
        if (!deps.requestFileExport) throw new Error("\u5F53\u524D\u672A\u542F\u7528\u539F\u4EF6\u5916\u53D1\u5BA1\u6279\u670D\u52A1");
        return deps.requestFileExport(params, caller);
      }
      case "files.approveExport": {
        if (!caller.effective.allowDownloadOriginal || !caller.policy.approvalAuthority?.trusted) {
          throw Object.assign(new Error("\u5F53\u524D\u672A\u542F\u7528\u7ECF\u53EF\u4FE1\u5355\u4F4D\u5BA1\u6279\u7684\u539F\u4EF6\u5916\u53D1\u4E0E\u4E0B\u8F7D\u80FD\u529B"), { code: "ORIGINAL_DOWNLOAD_DISABLED" });
        }
        if (!deps.approveFileExport) throw new Error("\u5F53\u524D\u672A\u63A5\u5165\u53EF\u4FE1\u5916\u53D1\u5BA1\u6279\u6E90");
        return deps.approveFileExport(params, caller);
      }
      case "files.downloadApproved": {
        if (!caller.effective.allowDownloadOriginal || !caller.policy.approvalAuthority?.trusted) {
          throw Object.assign(new Error("\u5F53\u524D\u672A\u542F\u7528\u7ECF\u53EF\u4FE1\u5355\u4F4D\u5BA1\u6279\u7684\u539F\u4EF6\u5916\u53D1\u4E0E\u4E0B\u8F7D\u80FD\u529B"), { code: "ORIGINAL_DOWNLOAD_DISABLED" });
        }
        if (!deps.downloadApprovedExport) throw new Error("\u5F53\u524D\u672A\u542F\u7528\u539F\u4EF6\u5BFC\u51FA\u80FD\u529B");
        return deps.downloadApprovedExport(params, caller);
      }
      default:
        throw new Error(`\u4E0D\u652F\u6301\u7684\u8FDC\u7A0B\u6307\u4EE4\uFF1A${method}`);
    }
  }
  async function handleIncomingEnvelope(msg) {
    const deviceId = String(msg?.deviceId || "").trim();
    const key = getSharedKey(deviceId);
    if (!key) return;
    let decoded;
    try {
      decoded = decryptJson(key, msg.payload);
    } catch {
      return;
    }
    const identity = getActiveIdentity();
    const dev = identity?.devices.find((d) => d.deviceId === deviceId);
    if (!dev || !identity) return;
    dev.lastSeenAt = (/* @__PURE__ */ new Date()).toISOString();
    if (decoded?.kind === "req" && decoded.id && typeof decoded.method === "string") {
      const reqId = String(decoded.id);
      const method = String(decoded.method);
      const params = decoded.params || {};
      const requiredAction = requiredActionForMethod(method);
      const allowWhenReauth = method === "security.confirmReauth" || method === "host.info";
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
              message: "\u6B64\u8BBE\u5907\u4E3A\u65E7\u7248\u672C\u914D\u5BF9\uFF0C\u8BF7\u5728\u7535\u8111\u7AEF\u4E00\u6B21\u6027\u8865\u9009\u5141\u8BB8\u8BBF\u95EE\u7684\u5DE5\u4F5C\u533A",
              allowDownloadOriginal: false,
              allowShareOrExport: false,
              allowCopyPreview: false,
              watermarkEnabled: activePolicy.watermarkEnabled,
              requireReauthForSensitive: activePolicy.requireDeviceBiometricForSensitive
            }
          }
        }, reqId);
        return;
      }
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
          reasonCode: preCheck.code
        });
        sendEncryptedRaw(deviceId, {
          kind: "res",
          id: reqId,
          ok: false,
          code: preCheck.code,
          error: preCheck.error
        }, reqId);
        return;
      }
      const caller = { ...preCheck.caller, requestId: reqId };
      try {
        const result = await dispatchRpc(method, params, caller);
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
            reasonCode: postCheck.code
          });
          sendEncryptedRaw(deviceId, {
            kind: "res",
            id: reqId,
            ok: false,
            code: postCheck.code,
            error: postCheck.error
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
          reasonCode: "OK"
        });
        sendEncryptedRaw(deviceId, { kind: "res", id: reqId, ok: true, result }, reqId);
      } catch (err) {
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
          reasonCode: errCode
        });
        sendEncryptedRaw(
          deviceId,
          { kind: "res", id: reqId, ok: false, code: errCode, error: err instanceof Error ? err.message : String(err) },
          reqId
        );
      }
    }
  }
  async function acceptDeviceConnection(params) {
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
    const deviceToken = crypto4.randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(deviceToken);
    const nextDevice = {
      deviceId,
      deviceName,
      publicKey: devicePublicKey,
      tokenHash,
      pairedAt: (/* @__PURE__ */ new Date()).toISOString(),
      lastSeenAt: (/* @__PURE__ */ new Date()).toISOString(),
      grant
    };
    identity.devices = [...identity.devices.filter((d) => d.deviceId !== deviceId), nextDevice];
    await persist();
    onlineDevices.add(deviceId);
    const common = {
      hostId: identity.hostId,
      ...getHostFingerprint() ? { hostFingerprint: getHostFingerprint() } : {},
      hostName,
      platform: deps.platform || process.platform,
      hostPublicKey: identity.publicKeyBase64,
      deviceId,
      deviceToken,
      deviceTokenHash: tokenHash
    };
    if (mode === "pair") {
      sendRaw({ type: "pair.accept", pairId: id, ...common });
    } else {
      sendRaw({ type: "account.connectAccept", reqId: id, ...common });
    }
    emitState();
  }
  function rejectDeviceConnection(mode, id, code, message) {
    if (mode === "pair") {
      sendRaw({ type: "pair.reject", pairId: id, code, message });
    } else {
      sendRaw({ type: "account.connectReject", reqId: id, code, message });
    }
  }
  function isDevicePreviouslyRevoked(identity, deviceId, devicePublicKey) {
    return Boolean(
      identity.revokedDevices?.some(
        (r) => r.deviceId === deviceId || devicePublicKey && r.publicKey === devicePublicKey
      )
    );
  }
  async function handlePairRequest(msg) {
    const identity = getActiveIdentity();
    if (!identity) return;
    const now = Date.now();
    if (!pairCode || pairCode.expiresAt <= now) {
      return;
    }
    const pairId = String(msg?.pairId || "").trim();
    const deviceId = String(msg?.deviceId || "").trim();
    const deviceName = String(msg?.deviceName || "iOS \u8BBE\u5907").trim().slice(0, 64);
    const devicePublicKey = String(msg?.devicePublicKey || "").trim();
    if (!pairId || !deviceId || !devicePublicKey) return;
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
    const wasRevoked = isDevicePreviouslyRevoked(identity, deviceId, devicePublicKey);
    const existing = identity.devices.find((d) => d.deviceId === deviceId);
    if (!wasRevoked && existing?.grant && existing.grant.status === "approved" && !isGrantExpired(existing.grant) && existing.publicKey === devicePublicKey && (!currentIssuer || !existing.grant.issuer || existing.grant.issuer === currentIssuer) && (!currentSub || !existing.grant.userSub || existing.grant.userSub === currentSub)) {
      await acceptDeviceConnection({
        mode: "pair",
        id: pairId,
        deviceId,
        deviceName: existing.deviceName,
        devicePublicKey,
        grant: { ...existing.grant, deviceName: existing.deviceName }
      });
      return;
    }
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
            prevVersion: existing?.grant?.grantVersion || 0
          },
          preapproved
        );
        auditLogger.record({
          actorSub: currentSub,
          deviceId,
          deviceName,
          hostId: identity.hostId,
          action: "device.pair.approve",
          decision: "allow",
          policyRule: policyMode,
          reasonCode: "PREAPPROVED_PAIR_CODE"
        });
        await acceptDeviceConnection({ mode: "pair", id: pairId, deviceId, deviceName, devicePublicKey, grant });
        return;
      } catch (err) {
        rejectDeviceConnection("pair", pairId, "GRANT_INVALID", err instanceof Error ? err.message : "\u9884\u9009\u6388\u6743\u8303\u56F4\u65E0\u6548");
        return;
      }
    }
    const reason = wasRevoked ? "\u8BE5\u8BBE\u5907\u6B64\u524D\u5DF2\u88AB\u64A4\u9500\u6388\u6743\uFF0C\u9700\u91CD\u65B0\u6838\u51C6" : existing && existing.publicKey !== devicePublicKey ? "\u68C0\u6D4B\u5230\u8BBE\u5907\u8EAB\u4EFD\u5BC6\u94A5\u53D8\u5316\uFF0C\u4E0D\u5F97\u7EE7\u627F\u539F\u6388\u6743\uFF0C\u9700\u91CD\u65B0\u6838\u51C6" : "\u65B0\u8BBE\u5907\u9996\u6B21\u914D\u5BF9\uFF0C\u8BF7\u786E\u8BA4\u5141\u8BB8\u7684\u5DE5\u4F5C\u533A\u4E0E\u6743\u9650";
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
      requestedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    auditLogger.record({
      actorSub: currentSub,
      deviceId,
      deviceName,
      hostId: identity.hostId,
      action: "device.pair.pending",
      decision: "info",
      policyRule: policyMode,
      reasonCode: wasRevoked ? "REVOKED_REAPPROVE" : existing ? "IDENTITY_CHANGED" : "FIRST_PAIR"
    });
    sendRaw({
      type: "pair.pending",
      pairId,
      code: "PENDING_APPROVAL",
      deviceFingerprint: fingerprint,
      message: "\u7B49\u5F85\u7535\u8111\u7AEF\u6838\u51C6\u6B64\u8BBE\u5907\u8BBF\u95EE\u6743\u9650"
    });
    emitState();
  }
  function emitState() {
    try {
      deps.onStateChanged?.(getPublicState());
    } catch {
    }
  }
  function scheduleAuthRefresh() {
    if (authRefreshTimer) {
      clearTimeout(authRefreshTimer);
      authRefreshTimer = null;
    }
    const snap = readAuthSnapshot();
    if (!authService || !snap?.loggedIn) return;
    const delayMs = snap.expiresAtMs > 0 ? Math.max(15e3, snap.expiresAtMs - Date.now() - 6e4) : 12e4;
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
          lastError = res?.error || "\u7EDF\u4E00\u8EAB\u4EFD\u7EED\u671F\u5931\u8D25\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55";
          emitState();
        }
      }).catch((err) => {
        if (authService !== currentAuth) return;
        lastError = err instanceof Error ? err.message : "\u7EDF\u4E00\u8EAB\u4EFD\u7EED\u671F\u5931\u8D25\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55";
        emitState();
      });
    }, delayMs);
    if (typeof authRefreshTimer.unref === "function") authRefreshTimer.unref();
  }
  async function handleAccountConnectRequest(msg) {
    const identity = getActiveIdentity();
    if (!identity) return;
    const reqId = String(msg?.reqId || "").trim();
    const deviceId = String(msg?.deviceId || "").trim();
    const deviceName = String(msg?.deviceName || "iOS \u8BBE\u5907").trim().slice(0, 64);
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
      rejectDeviceConnection("account", reqId, "ACCOUNT_MISMATCH", "\u8D26\u53F7\u8EAB\u4EFD\u4E0E\u5F53\u524D\u7535\u8111\u4E0D\u5339\u914D");
      return;
    }
    const wasRevoked = isDevicePreviouslyRevoked(identity, deviceId, devicePublicKey);
    const existing = identity.devices.find((d) => d.deviceId === deviceId);
    if (!wasRevoked && existing?.grant && existing.grant.status === "approved" && !isGrantExpired(existing.grant) && existing.publicKey === devicePublicKey && (!currentIssuer || !existing.grant.issuer || existing.grant.issuer === currentIssuer) && (!currentSub || existing.grant.userSub === currentSub)) {
      auditLogger.record({
        actorSub: currentSub,
        deviceId,
        deviceName: existing.deviceName,
        hostId: identity.hostId,
        action: "device.account.reconnect",
        decision: "allow",
        policyRule: policyMode,
        reasonCode: "VERIFIED_IDENTITY"
      });
      await acceptDeviceConnection({
        mode: "account",
        id: reqId,
        deviceId,
        deviceName: existing.deviceName,
        devicePublicKey,
        grant: { ...existing.grant, deviceName: existing.deviceName }
      });
      return;
    }
    const reason = wasRevoked ? "\u8BE5\u8BBE\u5907\u6B64\u524D\u5DF2\u88AB\u64A4\u9500\u6388\u6743\uFF0C\u9700\u91CD\u65B0\u6838\u51C6" : existing?.grant?.status === "legacy-needs-scope" ? "\u65E7\u914D\u5BF9\u8BBE\u5907\u7F3A\u5C11\u660E\u786E\u7684\u6388\u6743\u8303\u56F4\uFF0C\u8BF7\u5728\u7535\u8111\u7AEF\u8865\u9009\u5141\u8BB8\u7684\u5DE5\u4F5C\u533A" : existing && existing.publicKey !== devicePublicKey ? "\u8BBE\u5907\u8EAB\u4EFD\u5BC6\u94A5\u5DF2\u53D8\u5316\uFF0C\u4E0D\u5F97\u7EE7\u627F\u539F\u6388\u6743\uFF0C\u9700\u91CD\u65B0\u6838\u51C6" : "\u540C\u8D26\u53F7\u65B0\u8BBE\u5907\u9996\u6B21\u63A5\u5165\uFF0C\u8BF7\u5728\u7535\u8111\u7AEF\u6838\u51C6\u5DE5\u4F5C\u533A\u4E0E\u6743\u9650";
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
      requestedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    auditLogger.record({
      actorSub: currentSub,
      deviceId,
      deviceName,
      hostId: identity.hostId,
      action: "device.account.pending",
      decision: "info",
      policyRule: policyMode,
      reasonCode: wasRevoked ? "REVOKED_REAPPROVE" : existing?.grant?.status === "legacy-needs-scope" ? "LEGACY_NEEDS_SCOPE" : existing && existing.publicKey !== devicePublicKey ? "IDENTITY_CHANGED" : "FIRST_ACCOUNT_CONNECT"
    });
    sendRaw({
      type: "account.connectPending",
      reqId,
      code: "PENDING_APPROVAL",
      deviceFingerprint: fingerprint,
      message: "\u7B49\u5F85\u7535\u8111\u7AEF\u6838\u51C6\u6B64\u8BBE\u5907\u8BBF\u95EE\u6743\u9650"
    });
    emitState();
  }
  function handleRelayMessage(raw) {
    let msg;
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
      if (msg.code === "HOST_OWNER_MISMATCH" && activeAccountSub && !ownerMismatchRetriedSubs.has(activeAccountSub)) {
        ownerMismatchRetriedSubs.add(activeAccountSub);
        void rotateActiveAccountIdentity();
        return;
      }
      lastError = String(msg.message || msg.code || "\u4E2D\u7EE7\u9519\u8BEF");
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
    const delay = Math.min(MAX_RECONNECT_MS, 1e3 * Math.pow(2, reconnectAttempt));
    reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect2();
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
        current.close(1e3, "client closing");
      } catch {
      }
    }
  }
  async function connect2() {
    if (stopped || !enabled || !effectiveRelayUrl) return;
    if (secretStorageLocked) {
      lastError = lastError || "\u7CFB\u7EDF\u5B89\u5168\u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u5DF2\u963B\u6B62\u8FDE\u63A5";
      emitState();
      return;
    }
    if (policyMode === "managed-error") {
      lastError = policyError || "\u5355\u4F4D\u53D7\u7BA1\u7B56\u7565\u5F02\u5E38\uFF0C\u5DF2\u963B\u6B62\u8FDE\u63A5";
      emitState();
      return;
    }
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    const urlCheck = validateManagedRelayUrl(effectiveRelayUrl, activePolicy);
    if (!urlCheck.ok) {
      lastError = urlCheck.error || "\u4E2D\u7EE7\u5730\u5740\u4E0D\u7B26\u5408\u5B89\u5168\u7B56\u7565";
      emitState();
      return;
    }
    const authSnap = readAuthSnapshot();
    if (activePolicy.managed && activePolicy.requireIam) {
      if (!authService || !authSnap?.loggedIn) {
        lastError = "\u5355\u4F4D\u7B56\u7565\u8981\u6C42\u5148\u767B\u5F55\u6709\u6548\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1";
        emitState();
        return;
      }
      if (activePolicy.allowedIssuers.length > 0 && !activePolicy.allowedIssuers.includes(authIssuer)) {
        lastError = "\u5F53\u524D\u767B\u5F55\u8BA4\u8BC1\u670D\u52A1\u4E0D\u5728\u5355\u4F4D\u5141\u8BB8\u5217\u8868\u4E2D";
        emitState();
        return;
      }
    }
    const identity = await ensureActiveIdentity(authService && authSnap?.loggedIn ? authSnap.userSub : "");
    if (!identity || !WS) {
      lastError = lastError || "\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301 WebSocket";
      emitState();
      return;
    }
    connecting = true;
    emitState();
    let headers;
    if (authService && authSnap?.loggedIn) {
      try {
        const res = await authService.getValidAccessToken();
        if (!res?.ok || !res.accessToken) {
          connecting = false;
          lastError = res?.error || "\u7EDF\u4E00\u8EAB\u4EFD\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55";
          emitState();
          return;
        }
        headers = { Authorization: `Bearer ${res.accessToken}` };
      } catch (err) {
        connecting = false;
        lastError = err instanceof Error ? err.message : "\u7EDF\u4E00\u8EAB\u4EFD\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55";
        emitState();
        return;
      }
    }
    try {
      const socket = headers ? new WS(effectiveRelayUrl, { headers }) : new WS(effectiveRelayUrl);
      ws = socket;
      socket.addEventListener("open", () => {
        const curIdentity = getActiveIdentity();
        if (ws !== socket || !curIdentity) return;
        sendRaw({
          type: "host.register",
          hostId: curIdentity.hostId,
          ...getHostFingerprint() ? { hostFingerprint: getHostFingerprint() } : {},
          hostSecret: curIdentity.hostSecret,
          hostPublicKey: curIdentity.publicKeyBase64,
          name: hostName,
          platform: deps.platform || process.platform,
          appVersion: deps.appVersion,
          devices: curIdentity.devices.filter((d) => d.grant?.status !== "revoked").map((d) => ({ deviceId: d.deviceId, tokenHash: d.tokenHash }))
        });
        heartbeatTimer = setInterval(() => {
          if (ws === socket && socket.readyState === 1) sendRaw({ type: "ping" });
        }, HEARTBEAT_INTERVAL_MS);
        if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref();
      });
      socket.addEventListener("message", (event) => {
        if (ws !== socket) return;
        const data = typeof event.data === "string" ? event.data : String(event.data || "");
        handleRelayMessage(data);
      });
      socket.addEventListener("error", () => {
        if (ws !== socket) return;
        lastError = "\u65E0\u6CD5\u8FDE\u63A5\u5230\u670D\u52A1\u4E2D\u7EE7";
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
          waiter.reject(new Error("\u4E2D\u7EE7\u8FDE\u63A5\u5DF2\u65AD\u5F00"));
          pendingPairRequests.delete(k);
        }
        emitState();
        scheduleReconnect();
      });
    } catch (err) {
      connecting = false;
      lastError = err instanceof Error ? err.message : String(err);
      emitState();
      scheduleReconnect();
    }
  }
  async function syncSettings(settings) {
    await ensureLoaded();
    await refreshManagedPolicy();
    const resolved = settings || await deps.readSettings().catch(() => ({}));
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
      lastError = policyError || "\u5355\u4F4D\u53D7\u7BA1\u7B56\u7565\u5F02\u5E38\uFF0C\u8FDC\u7A0B\u8FDE\u63A5\u5DF2\u6682\u505C";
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
      defaultRelayUrl
    });
    effectiveRelayUrl = resolvedUrl.url;
    relayUrlSource = resolvedUrl.source;
    hostName = String(cfg.hostName || "").trim() || os2.hostname() || "DYWorker \u684C\u9762\u7AEF";
    if (!enabled || !effectiveRelayUrl) {
      closeSocket();
      if (enabled && !effectiveRelayUrl) {
        lastError = "\u8BF7\u5148\u586B\u5199\u670D\u52A1\u4E2D\u7EE7\u5730\u5740";
      } else {
        lastError = "";
      }
      emitState();
      return getPublicState();
    }
    const urlCheck = validateManagedRelayUrl(effectiveRelayUrl, activePolicy);
    if (!urlCheck.ok) {
      closeSocket();
      lastError = urlCheck.error || "\u4E2D\u7EE7\u5730\u5740\u4E0D\u7B26\u5408\u5B89\u5168\u7B56\u7565";
      emitState();
      return getPublicState();
    }
    if (prevEnabled !== enabled || prevEffective !== effectiveRelayUrl || prevAuthKey !== lastAuthKey) {
      closeSocket();
      reconnectAttempt = 0;
    }
    await connect2();
    emitState();
    return getPublicState();
  }
  async function createPairCode(preapproved) {
    if (secretStorageLocked) throw new Error(lastError || "\u7CFB\u7EDF\u5B89\u5168\u5B58\u50A8\u4E0D\u53EF\u7528");
    if (policyMode === "managed-error") throw new Error(policyError || "\u5355\u4F4D\u53D7\u7BA1\u7B56\u7565\u5F02\u5E38");
    const authSnap = readAuthSnapshot();
    const identity = await ensureActiveIdentity(authService && authSnap?.loggedIn ? authSnap.userSub : "");
    if (!identity) throw new Error("\u4E3B\u673A\u8EAB\u4EFD\u672A\u521D\u59CB\u5316");
    if (!enabled) throw new Error("\u8BF7\u5148\u5F00\u542F\u300CiOS \u8FDC\u7A0B\u8FDE\u63A5\u300D");
    if (!effectiveRelayUrl) throw new Error("\u8BF7\u5148\u586B\u5199\u670D\u52A1\u4E2D\u7EE7\u5730\u5740");
    const urlCheck = validateManagedRelayUrl(effectiveRelayUrl, activePolicy);
    if (!urlCheck.ok) throw new Error(urlCheck.error || "\u4E2D\u7EE7\u5730\u5740\u4E0D\u7B26\u5408\u5B89\u5168\u7B56\u7565");
    if (!connected) {
      await connect2();
      const deadline = Date.now() + 3e3;
      while (!connected && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!connected) throw new Error(lastError || "\u672A\u8FDE\u63A5\u5230\u670D\u52A1\u4E2D\u7EE7\uFF0C\u8BF7\u68C0\u67E5\u4E2D\u7EE7\u5730\u5740\u4E0E\u670D\u52A1\u72B6\u6001");
    }
    let validatedPreapproved = null;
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
      prev.reject(new Error("\u5DF2\u751F\u6210\u65B0\u7684\u914D\u5BF9\u8BF7\u6C42"));
      pendingPairRequests.delete("latest");
    }
    const created = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingPairRequests.delete("latest");
        reject(new Error("\u5411\u4E2D\u7EE7\u7533\u8BF7\u914D\u5BF9\u7801\u8D85\u65F6"));
      }, 6e3);
      pendingPairRequests.set("latest", { resolve, reject, timer });
      sendRaw({
        type: "pair.create",
        hostPublicKey: identity.publicKeyBase64,
        hostName,
        platform: deps.platform || process.platform
      });
    });
    const rawQrRelayUrl = resolveQrRelayUrl(effectiveRelayUrl);
    const safeQrRelayUrl = urlContainsCredentials(rawQrRelayUrl) ? (() => {
      try {
        const u = new URL(rawQrRelayUrl);
        u.username = "";
        u.password = "";
        u.search = "";
        return u.toString();
      } catch {
        return sanitizeUrlForDisplayAndLog(rawQrRelayUrl);
      }
    })() : rawQrRelayUrl;
    const qrPayload = JSON.stringify({
      relayUrl: safeQrRelayUrl,
      code: String(created.code),
      hostName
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
      ...qrDataUrl ? { qrDataUrl } : {},
      ...validatedPreapproved ? { preapprovedWorkspaces: validatedPreapproved.workspaces } : {}
    };
    emitState();
    return getPublicState();
  }
  async function approvePendingDevice(reqId, grantInput) {
    const pending = pendingDeviceApprovals.get(String(reqId || "").trim());
    if (!pending) throw new Error("\u5F85\u6838\u51C6\u8BF7\u6C42\u4E0D\u5B58\u5728\u6216\u5DF2\u8FC7\u671F");
    const identity = getActiveIdentity();
    if (!identity) throw new Error("\u4E3B\u673A\u8EAB\u4EFD\u672A\u521D\u59CB\u5316");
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
        prevVersion: existing?.grant?.grantVersion || 0
      },
      grantInput
    );
    pendingDeviceApprovals.delete(pending.reqId);
    if (identity.revokedDevices) {
      identity.revokedDevices = identity.revokedDevices.filter(
        (r) => !(r.deviceId === pending.deviceId && r.publicKey === pending.devicePublicKey)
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
      count: grant.workspaces.length
    });
    await acceptDeviceConnection({
      mode: pending.mode,
      id: pending.reqId,
      deviceId: pending.deviceId,
      deviceName: pending.deviceName,
      devicePublicKey: pending.devicePublicKey,
      grant
    });
    return getPublicState();
  }
  async function rejectPendingDevice(reqId, reason = "\u7535\u8111\u7AEF\u5DF2\u62D2\u7EDD\u6B64\u8BBE\u5907\u7684\u8BBF\u95EE\u8BF7\u6C42") {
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
      reasonCode: "MANUAL_REJECT"
    });
    rejectDeviceConnection(pending.mode, pending.reqId, "DEVICE_REJECTED", reason);
    emitState();
    return getPublicState();
  }
  async function updateDeviceGrant(deviceId, grantInput) {
    const authSnap = readAuthSnapshot();
    const identity = await ensureActiveIdentity(authService && authSnap?.loggedIn ? authSnap.userSub : "");
    if (!identity) throw new Error("\u4E3B\u673A\u8EAB\u4EFD\u672A\u521D\u59CB\u5316");
    const target = identity.devices.find((d) => d.deviceId === String(deviceId || "").trim());
    if (!target) throw new Error("\u672A\u627E\u5230\u6307\u5B9A\u8BBE\u5907");
    const nextGrant = buildDeviceGrantFromInput(
      {
        deviceId: target.deviceId,
        deviceName: target.deviceName,
        publicKey: target.publicKey,
        userSub: target.grant?.userSub || (authService && authSnap?.loggedIn ? authSnap.userSub : ""),
        issuer: target.grant?.issuer || (authService && authSnap?.loggedIn ? authIssuer : ""),
        hostId: identity.hostId,
        hostFingerprint: getHostFingerprint(),
        prevVersion: target.grant?.grantVersion || 0
      },
      grantInput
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
      count: nextGrant.workspaces.length
    });
    if (connected && onlineDevices.has(target.deviceId)) {
      sendEncryptedRaw(target.deviceId, {
        kind: "event",
        event: "security.grantUpdated",
        data: { grantVersion: nextGrant.grantVersion }
      });
    }
    emitState();
    return getPublicState();
  }
  async function disconnectDevice(deviceId, reason = "\u7535\u8111\u7AEF\u5DF2\u4E2D\u65AD\u6B64\u8BBE\u5907\u8FDE\u63A5") {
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
      reasonCode: "HOST_DISCONNECT"
    });
    emitState();
    return getPublicState();
  }
  async function revokeDevice(deviceId, reason = "\u8BBE\u5907\u6388\u6743\u5DF2\u88AB\u7535\u8111\u7AEF\u64A4\u9500") {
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
        revokedAt: (/* @__PURE__ */ new Date()).toISOString(),
        reason
      });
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
        devices: identity.devices.map((d) => ({ deviceId: d.deviceId, tokenHash: d.tokenHash }))
      });
      sendRaw({ type: "host.disconnectDevice", deviceId: target, reason });
    }
    try {
      await deps.onDeviceRevoked?.(target, reason);
    } catch {
    }
    auditLogger.record({
      actorSub: dev?.grant?.userSub || activeAccountSub || "",
      deviceId: target,
      deviceName: dev?.deviceName || "",
      hostId: identity.hostId,
      action: "device.revoke",
      decision: "revoke",
      policyRule: policyMode,
      reasonCode: "MANUAL_REVOKE"
    });
    emitState();
    return getPublicState();
  }
  function setAuthService(next) {
    authService = next ?? null;
    bindAuthChangeListener();
    if (!stopped) {
      void syncSettings().catch(() => {
      });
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
      waiter.reject(new Error("\u5E94\u7528\u6B63\u5728\u9000\u51FA"));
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
    emitAgentEvent: (sessionId, runId, event) => {
      if (!event || event.type === "trace") return;
      deps.observeAgentEvent?.(runId, event);
      void (async () => {
        const scope = deps.resolveSessionScope ? await Promise.resolve(deps.resolveSessionScope(sessionId)).catch(() => null) : null;
        if (!scope?.workspacePath) {
          return;
        }
        const pushing = /* @__PURE__ */ new Set();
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
            void push(registration.token, task, key).catch(() => false).then((ok) => {
              if (ok || !onlineDevices.has(deviceId) || pushDevices.get(deviceId) !== registration) return;
              if (!isDeviceAuthorizedForAction(deviceId, "viewSessions", scope.workspacePath).ok) return;
              sendEncryptedRaw(deviceId, { kind: "event", event: "task.completed", data: { sessionId, runId } });
            });
          }
        }
        broadcastEventToAuthorized(
          "agent.event",
          { sessionId, runId, event },
          { workspacePath: scope.workspacePath, requiredAction: "viewSessions", pushing }
        );
      })();
    },
    notifySessionsUpdated: (sessionId) => {
      void (async () => {
        if (sessionId) {
          const scope = deps.resolveSessionScope ? await Promise.resolve(deps.resolveSessionScope(sessionId)).catch(() => null) : null;
          if (!scope?.workspacePath) return;
          broadcastEventToAuthorized(
            "sessions.updated",
            { sessionId },
            { workspacePath: scope.workspacePath, requiredAction: "viewSessions" }
          );
          return;
        }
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
    }
  };
}

// builtin-plugins/dyworker-remote-relay/host/remote-relay-desktop.mts
import crypto7 from "node:crypto";

// src/processCommentary.ts
function processActivitiesWithCommentary(message) {
  const activities = message.activities || [];
  if (message.dshTurnId || !message.executedMessages?.length) return activities;
  const thoughts = activities.filter((activity) => activity.kind === "thinking" && !activity.branch);
  const replies = message.executedMessages.filter((entry) => entry.role === "assistant");
  if (!thoughts.length || thoughts.length !== replies.length || thoughts.some((activity) => activity.status !== "success")) return activities;
  const recovered = /* @__PURE__ */ new Map();
  thoughts.forEach((activity, index) => {
    const reply = replies[index];
    if (activity.commentary !== void 0 || !reply.tool_calls?.length || reply.tool_calls.some((call) => call?.function?.name === "finish_task")) return;
    const text = typeof reply.content === "string" ? reply.content.trim() : "";
    if (text) recovered.set(activity.id, text);
  });
  if (!recovered.size) return activities;
  return activities.map((activity) => recovered.has(activity.id) ? { ...activity, commentary: recovered.get(activity.id) } : activity);
}

// src/lib/activity.ts
function appendBranchActivity(list, activity) {
  const parentId = activity.branch?.parentId;
  if (!parentId) return { list, attached: false };
  let attached = false;
  const next = list.map((parent) => {
    if (parent.id !== parentId) return parent;
    attached = true;
    return { ...parent, children: [...parent.children || [], activity] };
  });
  return { list: next, attached };
}
function patchActivityTree(list, id, status, detail, durationMs, commentary) {
  return list.map((activity) => {
    if (activity.id === id) {
      return {
        ...activity,
        status,
        detail: detail ?? activity.detail,
        ...durationMs !== void 0 ? { durationMs } : {},
        ...commentary !== void 0 ? { commentary } : {}
      };
    }
    if (activity.children?.some((child) => child.id === id)) {
      return {
        ...activity,
        children: (activity.children || []).map((child) => child.id === id ? { ...child, status, detail: detail ?? child.detail, ...durationMs !== void 0 ? { durationMs } : {}, ...commentary !== void 0 ? { commentary } : {} } : child)
      };
    }
    return activity;
  });
}

// builtin-plugins/dyworker-remote-relay/host/remote-models.mts
import { createHash } from "node:crypto";

// electron/deepseek-flash.ts
var DEEPSEEK_FLASH = "deepseek-flash";
var releaseNames = /* @__PURE__ */ new Set(["deepseek-flash-1214", "deepseek-v4.1-flash-1214"]);
var flashNames = /* @__PURE__ */ new Set([DEEPSEEK_FLASH, ...releaseNames]);
function isOfficialDeepSeekFlash(endpoint, bareModel) {
  if (!flashNames.has(bareModel.toLowerCase())) return false;
  try {
    return new URL(endpoint).origin === "https://api.deepseek.com";
  } catch {
    return false;
  }
}

// electron/model-reasoning.ts
var reasoningKinds = ["standard", "deepseek", "kimi", "glm", "qwen", "qwen-local", "minimax", "doubao"];
function reasoningModelKey(endpoint, model) {
  return JSON.stringify([String(endpoint || "").trim().replace(/\/+$/, ""), String(model || "").trim()]);
}
function normalizeReasoningOverrides(value) {
  const result = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of Array.isArray(value) ? value : []) {
    if (!item || typeof item !== "object") continue;
    const endpoint = String(item.endpoint || "").trim();
    const model = String(item.model || "").trim();
    const key = reasoningModelKey(endpoint, model);
    if (!endpoint || !model || seen.has(key) || !Array.isArray(item.options) || !reasoningKinds.includes(item.kind)) continue;
    const options = [];
    for (const option of item.options.slice(0, 32)) {
      const value2 = String(option?.value || "").trim();
      const label = String(option?.label || "").trim();
      if (!/^[a-zA-Z0-9_.-]{1,80}$/.test(value2) || !label || label.length > 80 || options.some((entry) => entry.value === value2)) continue;
      options.push({ value: value2, label });
    }
    const defaultEffort = String(item.defaultEffort || "").trim();
    result.push({
      endpoint,
      model,
      kind: item.kind,
      options,
      defaultEffort: options.some((option) => option.value === defaultEffort) ? defaultEffort : ""
    });
    seen.add(key);
  }
  return result;
}
function findReasoningOverride(overrides, endpoint, model) {
  const key = reasoningModelKey(endpoint, model);
  return normalizeReasoningOverrides(overrides).find((item) => reasoningModelKey(item.endpoint, item.model) === key);
}
var labels = {
  off: "\u5173\u95ED\u601D\u8003",
  on: "\u5F00\u542F\u601D\u8003",
  auto: "\u81EA\u52A8\u51B3\u5B9A",
  adaptive: "\u81EA\u9002\u5E94\u601D\u8003",
  minimal: "\u6700\u4F4E",
  low: "\u4F4E",
  medium: "\u4E2D",
  high: "\u9AD8",
  xhigh: "\u8D85\u9AD8",
  max: "\u6700\u9AD8",
  ultra: "\u6781\u9AD8"
};
var deepseekMapping = [
  ["minimal", "low"],
  ["low", "low"],
  ["medium", "high"],
  ["high", "high"],
  ["xhigh", "high"],
  ["max", "max"],
  ["ultra", "max"]
].map(([requested, actual]) => ({ requested, actual }));
function reasoningProvider(endpoint) {
  let host;
  try {
    host = new URL(String(endpoint || "").trim()).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === "api.deepseek.com") return "deepseek";
  if (["api.kimi.com", "api.kimi.ai"].includes(host)) return "kimi";
  if (["api.moonshot.cn", "api.moonshot.ai"].includes(host)) return "kimi-open";
  if (host === "open.bigmodel.cn") return "glm";
  if (["dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com", "dashscope-us.aliyuncs.com"].includes(host) || host.endsWith(".maas.aliyuncs.com")) return "qwen";
  if (["api.minimaxi.com", "api.minimax.io"].includes(host)) return "minimax";
  if (host === "api.openai.com") return "openai";
  if (host === "generativelanguage.googleapis.com") return "gemini";
  if (host === "api.x.ai") return "xai";
  if (/^ark\.[^.]+\.volces\.com$/.test(host)) return "doubao";
  return null;
}
function getModelReasoningConfig({ endpoint = "", provider, model = "", overrides }) {
  const override = findReasoningOverride(overrides, endpoint, model);
  if (override) return {
    kind: override.kind,
    efforts: override.options.map((option) => option.value),
    defaultEffort: override.defaultEffort,
    labels: Object.fromEntries(override.options.map((option) => [option.value, option.label])),
    aliases: {},
    source: "custom",
    description: override.options.length ? "\u4F7F\u7528\u6B64\u63A5\u5165\u5730\u5740\u548C\u6A21\u578B\u7684\u81EA\u5B9A\u4E49\u6863\u4F4D\u3002" : "\u6B64\u6A21\u578B\u5DF2\u8BBE\u4E3A\u4E0D\u652F\u6301\u8C03\u6574\u601D\u8003\u5F3A\u5EA6\u3002"
  };
  return getBuiltinReasoningConfig({ endpoint, provider, model });
}
function getBuiltinReasoningConfig({ endpoint = "", provider, model = "" }) {
  const id = provider ?? reasoningProvider(endpoint);
  const name2 = String(model || "").trim().replace(/\s*\[[\d.]+\s*[kKmM]?\]$/, "").toLowerCase();
  const config = (kind, efforts, defaultEffort = "", description = "", aliases = {}, customLabels = {}) => ({
    kind,
    efforts,
    defaultEffort,
    description,
    aliases,
    labels: { ...labels, ...customLabels }
  });
  switch (id) {
    case "deepseek":
      if (isOfficialDeepSeekFlash(endpoint, name2)) {
        return config(
          "deepseek",
          ["off", "low", "high", "max"],
          "high",
          "\u9ED8\u8BA4\u4F7F\u7528\u9AD8\u3002\u652F\u6301\u5173\u95ED\u601D\u8003\u3001\u4F4E\u3001\u9AD8\u3001\u6700\u9AD8\u3002",
          { none: "off", ...Object.fromEntries(deepseekMapping.map((item) => [item.requested, item.actual])) }
        );
      }
      return config(
        "deepseek",
        ["low", "high", "max"],
        "high",
        "\u601D\u8003\u9ED8\u8BA4\u5F00\u542F\uFF0C\u652F\u6301\u4F4E\u3001\u9AD8\u3001\u6700\u9AD8\u4E09\u6863\uFF0C\u9ED8\u8BA4\u4F7F\u7528\u9AD8\u3002",
        Object.fromEntries(deepseekMapping.map((item) => [item.requested, item.actual]))
      );
    case "kimi":
    case "kimi-open":
      if (!name2 || /^(k3|kimi-k3)(?:[-_]|$)/.test(name2)) {
        return config(
          "kimi",
          ["low", "high", "max"],
          "high",
          "\u9ED8\u8BA4\u4F7F\u7528\u9AD8\uFF08high\uFF09\u3002\u652F\u6301\u4F4E\u3001\u9AD8\u3001\u6700\u9AD8\u4E09\u6863\u3002",
          { minimal: "low", minimum: "low", light: "low", medium: "high", xhigh: "max", ultra: "max" }
        );
      }
      if (id === "kimi-open" && /^kimi-k2\.6(?:[-_]|$)/.test(name2)) {
        return config("kimi", ["off", "on"], "on", "\u8BE5\u6A21\u578B\u652F\u6301\u5F00\u542F\u6216\u5173\u95ED\u601D\u8003\uFF0C\u4E0D\u652F\u6301\u4F4E\u3001\u9AD8\u3001\u6700\u9AD8\u6863\u4F4D\u3002", { none: "off" });
      }
      return config("kimi", [], "", "\u8BE5\u6A21\u578B\u4E0D\u63D0\u4F9B\u5DF2\u786E\u8BA4\u53EF\u8C03\u7684\u601D\u8003\u5F3A\u5EA6\u6863\u4F4D\u3002");
    case "glm":
      if (/^glm-5\.4(?:[-_]|$)/.test(name2)) {
        return config(
          "glm",
          ["off", "low", "medium", "high", "max"],
          "high",
          "\u9ED8\u8BA4\u4F7F\u7528\u589E\u5F3A\u601D\u8003\uFF08high\uFF09\uFF0C\u652F\u6301\u5173\u95ED\u3001\u4F4E\u3001\u4E2D\u3001\u9AD8\u3001\u6700\u9AD8\u4E94\u6863\u3002",
          { none: "off", minimal: "low", xhigh: "max", ultra: "max" }
        );
      }
      if (!name2 || /^glm-5\.3(?:[-_]|$)/.test(name2)) {
        return config(
          "glm",
          ["low", "high", "max"],
          "max",
          "\u9ED8\u8BA4\u4F7F\u7528\u6DF1\u5EA6\u601D\u8003\uFF08max\uFF09\uFF1B\u8BE5\u6A21\u578B\u4E0D\u80FD\u5173\u95ED\u601D\u8003\u3002",
          {},
          { low: "\u8F7B\u91CF\u601D\u8003", high: "\u589E\u5F3A\u601D\u8003", max: "\u6DF1\u5EA6\u601D\u8003" }
        );
      }
      if (/^glm-5\.2(?:[-_]|$)/.test(name2)) {
        return config(
          "glm",
          ["off", "high", "max"],
          "max",
          "\u9ED8\u8BA4\u4F7F\u7528\u6DF1\u5EA6\u601D\u8003\uFF08max\uFF09\uFF1B\u65E7\u8BBE\u7F6E\u4E2D\u7684\u4F4E\u3001\u4E2D\u5BF9\u5E94\u589E\u5F3A\u601D\u8003\u3002",
          { none: "off", minimal: "off", low: "high", medium: "high", xhigh: "max" },
          { high: "\u589E\u5F3A\u601D\u8003", max: "\u6DF1\u5EA6\u601D\u8003" }
        );
      }
      if (/^glm-(5(?:\.[01])?|4\.[567])(?:[-_]|$)/.test(name2)) {
        return config("glm", ["off", "on"], "", "\u8BE5\u6A21\u578B\u652F\u6301\u601D\u8003\u5F00\u5173\uFF0C\u4E0D\u63D0\u4F9B\u5F3A\u5EA6\u6863\u4F4D\u3002", { none: "off" });
      }
      return config("glm", [], "", "\u8BE5\u6A21\u578B\u4E0D\u63D0\u4F9B\u5DF2\u786E\u8BA4\u53EF\u8C03\u7684\u601D\u8003\u5F3A\u5EA6\u6863\u4F4D\u3002");
    case "qwen":
      if (/^qwen3[.-]8(?:[-_]|$)/.test(name2)) {
        return config(
          "qwen",
          ["off", "low", "medium", "xhigh"],
          "xhigh",
          "\u9ED8\u8BA4\u4F7F\u7528\u8D85\u9AD8\uFF08xhigh\uFF09\u3002\u652F\u6301\u5173\u95ED\u3001\u4F4E\u3001\u4E2D\u3001\u8D85\u9AD8\u3002",
          { none: "off", minimal: "low", high: "xhigh", max: "xhigh" }
        );
      }
      return config("qwen", [], "", "\u8BE5\u6A21\u578B\u7684\u601D\u8003\u8BBE\u7F6E\u5C1A\u672A\u786E\u8BA4\uFF0C\u4F7F\u7528\u6A21\u578B\u9ED8\u8BA4\u3002");
    case "minimax":
      if (/^minimax-m3\.1-flash-preview(?:[-_]|$)/.test(name2)) {
        return config("minimax", ["low", "medium", "high", "xhigh", "max"], "max", "\u9ED8\u8BA4\u4F7F\u7528\u6700\u9AD8\uFF08max\uFF09\uFF1B\u8BE5\u6A21\u578B\u4E0D\u80FD\u5173\u95ED\u601D\u8003\u3002");
      }
      if (!name2 || name2 === "minimax-m3") return config("minimax", ["off", "adaptive"], "adaptive", "\u9ED8\u8BA4\u5F00\u542F\u81EA\u9002\u5E94\u601D\u8003\u3002", { none: "off", on: "adaptive" });
      return config("minimax", [], "", "\u8BE5\u6A21\u578B\u59CB\u7EC8\u5F00\u542F\u601D\u8003\uFF0C\u4E0D\u63D0\u4F9B\u5DF2\u786E\u8BA4\u53EF\u8C03\u7684\u5F3A\u5EA6\u6863\u4F4D\u3002");
    case "openai":
      if (/^gpt-5\.6(?:[-_]|$)/.test(name2)) return config("standard", ["off", "low", "medium", "high", "xhigh", "max"], "medium", "\u9ED8\u8BA4\u4F7F\u7528\u4E2D\uFF08medium\uFF09\u3002", { none: "off" });
      if (/^gpt-5\.3-codex(?:[-_]|$)/.test(name2)) return config("standard", ["low", "medium", "high", "xhigh"], "", "\u652F\u6301\u4F4E\u3001\u4E2D\u3001\u9AD8\u3001\u8D85\u9AD8\uFF1B\u4E0D\u652F\u6301\u5173\u95ED\u548C\u6700\u9AD8\u3002");
      if (/^gpt-5\.2(?:[-_]|$)/.test(name2)) return config("standard", ["off", "low", "medium", "high", "xhigh"], "off", "\u9ED8\u8BA4\u5173\u95ED\u601D\u8003\u3002", { none: "off" });
      return config("standard", [], "", "\u8BE5\u6A21\u578B\u7684\u601D\u8003\u5F3A\u5EA6\u652F\u6301\u8303\u56F4\u5C1A\u672A\u786E\u8BA4\uFF0C\u4F7F\u7528\u6A21\u578B\u9ED8\u8BA4\u3002");
    case "gemini":
      if (/^gemini-3\.1-pro(?:[-_]|$)/.test(name2)) return config("standard", ["low", "medium", "high"], "high", "\u9ED8\u8BA4\u4F7F\u7528\u9AD8\uFF08high\uFF09\uFF1B\u4E0D\u80FD\u5173\u95ED\u601D\u8003\u3002", { minimal: "low" });
      if (/^gemini-3-pro(?:[-_]|$)/.test(name2)) return config("standard", ["low", "high"], "high", "\u9ED8\u8BA4\u4F7F\u7528\u9AD8\uFF08high\uFF09\uFF1B\u4EC5\u652F\u6301\u4F4E\u3001\u9AD8\u3002");
      if (/^gemini-3-flash(?:[-_]|$)/.test(name2)) return config("standard", ["minimal", "low", "medium", "high"], "high", "\u9ED8\u8BA4\u4F7F\u7528\u9AD8\uFF08high\uFF09\uFF1B\u6700\u4F4E\u6863\u4ECD\u4F1A\u601D\u8003\u3002");
      if (/^gemini-2\.5-(pro|flash)(?:[-_]|$)/.test(name2)) return config("standard", [...name2.includes("-flash") ? ["off"] : [], "low", "medium", "high"], "", "\u9ED8\u8BA4\u4F7F\u7528\u6A21\u578B\u63A8\u8350\u7684\u601D\u8003\u9884\u7B97\u3002", { none: "off" });
      return config("standard", [], "", "\u8BE5\u6A21\u578B\u7684\u601D\u8003\u5F3A\u5EA6\u652F\u6301\u8303\u56F4\u5C1A\u672A\u786E\u8BA4\uFF0C\u4F7F\u7528\u6A21\u578B\u9ED8\u8BA4\u3002");
    case "xai":
      if (/^grok-4\.[567](?:[-_]|$)/.test(name2)) return config("standard", ["low", "medium", "high", ...name2.startsWith("grok-4.5") ? [] : ["xhigh"]], "high", "\u9ED8\u8BA4\u4F7F\u7528\u9AD8\uFF08high\uFF09\uFF1B\u4E0D\u80FD\u5173\u95ED\u601D\u8003\u3002", name2.startsWith("grok-4.5") ? { xhigh: "high" } : {});
      return config("standard", [], "", "\u8BE5\u6A21\u578B\u7684\u601D\u8003\u5F3A\u5EA6\u652F\u6301\u8303\u56F4\u5C1A\u672A\u786E\u8BA4\uFF0C\u4F7F\u7528\u6A21\u578B\u9ED8\u8BA4\u3002");
    case "doubao":
      if (name2 === "doubao-seed-evolving") return config("doubao", ["off", "low", "medium", "high"], "high", "\u9ED8\u8BA4\u4F7F\u7528\u9AD8\uFF08high\uFF09\uFF1B\u4E0D\u652F\u6301\u81EA\u52A8\u51B3\u5B9A\u662F\u5426\u601D\u8003\u3002", { none: "off", minimal: "off", xhigh: "high", max: "high" });
      if (name2 === "doubao-seed-1-6-250615") return config("doubao", ["off", "on", "auto"], "", "\u8BE5\u7248\u672C\u652F\u6301\u601D\u8003\u6A21\u5F0F\uFF0C\u4E0D\u652F\u6301\u5F3A\u5EA6\u6863\u4F4D\u3002", { none: "off" });
      return config("doubao", [], "", "\u8BF7\u786E\u8BA4\u6A21\u578B\u6216\u63A5\u5165\u70B9\u652F\u6301\u7684\u601D\u8003\u8BBE\u7F6E\uFF1B\u5F53\u524D\u4F7F\u7528\u6A21\u578B\u9ED8\u8BA4\u3002");
    default:
      if (id === "qwen-local") {
        return config(
          "qwen-local",
          ["off", "low", "medium", "xhigh"],
          "xhigh",
          "\u9ED8\u8BA4\u5F00\u542F\u601D\u8003\u5E76\u4F7F\u7528\u8D85\u9AD8\uFF08xhigh\uFF09\uFF1B\u9700\u672C\u5730\u670D\u52A1\u652F\u6301\u5BF9\u5E94\u8BBE\u7F6E\u3002",
          { none: "off", on: "xhigh", minimal: "low", high: "xhigh", max: "xhigh" }
        );
      }
      return { ...config("standard", [], "", "\u5C1A\u672A\u786E\u8BA4\u6B64\u670D\u52A1\u548C\u6A21\u578B\u652F\u6301\u54EA\u4E9B\u6863\u4F4D\u3002\u53EF\u7BA1\u7406\u6863\u4F4D\uFF0C\u6216\u4F7F\u7528\u6A21\u578B\u9ED8\u8BA4\u3002"), source: "unknown" };
  }
}
function selectedReasoningEffort(config, effort) {
  const raw = String(effort || "").trim();
  if (config.efforts.includes(raw)) return raw;
  const alias = config.aliases[raw];
  return alias && config.efforts.includes(alias) ? alias : config.defaultEffort;
}

// electron/session-model.mts
function modelSelection(settings, profileId, useProfileKey = false) {
  if (!settings?.endpoint || !settings?.model) return void 0;
  const matchesCredential = (item) => item.endpoint === settings.endpoint && item.apiKey === settings.apiKey;
  const profile = settings.profiles?.find((item) => matchesCredential(item) && item.model === settings.model) || settings.profiles?.find(matchesCredential);
  const id = profileId || profile?.id;
  return {
    profileId: id,
    endpoint: settings.endpoint,
    model: settings.model,
    reasoningEffort: settings.reasoningEffort || "",
    ...useProfileKey ? { useProfileKey: true } : {}
  };
}
function settingsForSession(settings, session) {
  const selection = session?.modelSelection;
  if (!selection) return settings;
  const profiles = settings.profiles || [];
  const matches = (item) => item.endpoint === selection.endpoint && item.model === selection.model;
  const profile = profiles.find((item) => item.id === selection.profileId && item.endpoint === selection.endpoint) || (!selection.useProfileKey ? profiles.find(matches) : void 0);
  return {
    ...settings,
    endpoint: selection.endpoint,
    model: selection.model,
    apiKey: profile?.apiKey ?? (!selection.useProfileKey && matches(settings) ? settings.apiKey : ""),
    ...profile?.transcriptionEndpoint !== void 0 ? { transcriptionEndpoint: profile.transcriptionEndpoint } : {},
    ...profile?.transcriptionModel ? { transcriptionModel: profile.transcriptionModel } : {},
    reasoningEffort: selection.reasoningEffort
  };
}

// builtin-plugins/dyworker-remote-relay/host/remote-agent-guard.mts
import crypto5 from "node:crypto";
import { promises as fs4 } from "node:fs";
import path4 from "node:path";
var BLOCKED_PLACEHOLDER = "[\u53D7\u9650\u5185\u5BB9\u5DF2\u7531\u5B89\u5168\u7B56\u7565\u62E6\u622A]";
function clampRemoteApprovalMode(desktopMode, _policy) {
  if (desktopMode === "deny-changes") return "deny-changes";
  return "interactive";
}
function validateRemoteModelEndpoint(endpoint, policy) {
  if (!policy.allowedModelEndpoints || policy.allowedModelEndpoints.length === 0) return { ok: true };
  const targetOrigin = normalizeOrigin(endpoint);
  const allowed = policy.allowedModelEndpoints.map(normalizeOrigin).filter(Boolean);
  if (!targetOrigin || !allowed.includes(targetOrigin)) {
    return { ok: false, error: `\u8FDC\u7A0B\u4EFB\u52A1\u7981\u6B62\u8C03\u7528\u672A\u6279\u51C6\u7684\u6A21\u578B\u7AEF\u70B9\uFF1A${targetOrigin || endpoint}` };
  }
  return { ok: true };
}
var HIGH_RISK_TOOL_PREFIXES = [
  "computer_use",
  "cua_",
  "browser_",
  "clipboard",
  "delete_",
  "remove_",
  "bash_admin",
  "netdisk",
  "personal_drive"
];
var DESTRUCTIVE_CMD_PATTERNS = [
  /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|-rf|-r)\b/i,
  /\bsudo\b/i,
  /\bcurl\b|\bwget\b/i,
  /\bpbpaste\b|\bpbcopy\b|\bxclip\b/i,
  /\bgit\s+push\b/i,
  /\bopen\s+/i,
  /\bosascript\b/i
];
function extractCandidatePaths(args) {
  if (!args || typeof args !== "object") return [];
  const keys = ["path", "filePath", "file_path", "targetPath", "target", "dir", "directory", "cwd", "from", "to", "source", "destination", "paths"];
  const found = [];
  for (const key of keys) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) found.push(v.trim());
    else if (Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === "string" && item.trim()) found.push(item.trim());
      }
    }
  }
  return found;
}
async function backupOriginalForRecovery(workspacePath, targetPath) {
  try {
    const root = await fs4.realpath(workspacePath);
    const resolved = await fs4.realpath(path4.resolve(root, targetPath));
    if (!isPathInsideRoot(root, resolved)) return null;
    const stat = await fs4.stat(resolved);
    if (!stat.isFile()) return null;
    const recoveryDir = path4.join(root, ".dyworker-recovery");
    await fs4.mkdir(recoveryDir, { recursive: true, mode: 448 });
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    const safeName = path4.basename(resolved).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_").slice(0, 64);
    const backupPath = path4.join(recoveryDir, `${stamp}-${safeName}`);
    await fs4.copyFile(resolved, backupPath);
    await fs4.chmod(backupPath, 384).catch(() => {
    });
    return path4.relative(root, backupPath);
  } catch {
    return null;
  }
}
function buildDiffPreview(oldContent, newContent) {
  const oldLines = oldContent.split(/\r?\n/).slice(0, 40);
  const newLines = newContent.split(/\r?\n/).slice(0, 40);
  const out = [];
  const max = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < max; i++) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n) continue;
    if (o !== void 0) out.push(`- ${o.slice(0, 120)}`);
    if (n !== void 0) out.push(`+ ${n.slice(0, 120)}`);
    if (out.length >= 20) break;
  }
  return out.join("\n") || "\uFF08\u5185\u5BB9\u6709\u53D8\u66F4\uFF09";
}
function createRemoteToolGuard({
  workspacePath,
  allowedWorkspaces,
  policy,
  inspectFileAccess
}) {
  const roots = allowedWorkspaces.length > 0 ? allowedWorkspaces : workspacePath ? [workspacePath] : [];
  return async function remoteBeforeToolExecute(info) {
    const toolName = String(info?.name || "").toLowerCase();
    const args = info?.args || {};
    if (HIGH_RISK_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix) || toolName.includes(prefix))) {
      return {
        action: "block",
        message: `\u8FDC\u7A0B\u4EFB\u52A1\u5DF2\u7981\u7528\u9AD8\u98CE\u9669\u5DE5\u5177\uFF08${info.name}\uFF09\uFF0C\u8BF7\u76F4\u63A5\u5728\u7535\u8111\u7AEF\u64CD\u4F5C`
      };
    }
    if (toolName === "run_command" || toolName === "execute_command" || toolName === "shell" || toolName.includes("exec")) {
      const cmd = String(args.command || args.cmd || "");
      if (DESTRUCTIVE_CMD_PATTERNS.some((re) => re.test(cmd))) {
        return {
          action: "block",
          message: "\u8FDC\u7A0B\u4EFB\u52A1\u7981\u6B62\u6267\u884C\u53EF\u80FD\u5916\u53D1\u6570\u636E\u3001\u8BFB\u53D6\u526A\u8D34\u677F\u6216\u7834\u574F\u6027\u5220\u9664\u7684\u547D\u4EE4"
        };
      }
      return {
        action: "require_approval",
        message: `\u8FDC\u7A0B\u4EFB\u52A1\u8BF7\u6C42\u6267\u884C\u547D\u4EE4\uFF0C\u8BF7\u786E\u8BA4\uFF1A${cmd.slice(0, 120)}`
      };
    }
    const canonicalRoots = await Promise.all(roots.map((r) => fs4.realpath(r).catch(() => path4.resolve(r))));
    const allAllowedRoots = [.../* @__PURE__ */ new Set([...roots.map((r) => path4.resolve(r)), ...canonicalRoots])];
    const candidatePaths = extractCandidatePaths(args);
    for (const rawP of candidatePaths) {
      const resolvedCandidate = path4.isAbsolute(rawP) ? path4.resolve(rawP) : path4.resolve(workspacePath, rawP);
      if (!isPathWithinWorkspaces(resolvedCandidate, allAllowedRoots)) {
        return {
          action: "block",
          message: `\u8FDC\u7A0B\u4EFB\u52A1\u65E0\u6743\u8BBF\u95EE\u6388\u6743\u76EE\u5F55\u4E4B\u5916\u7684\u8DEF\u5F84\uFF1A${path4.basename(resolvedCandidate)}`
        };
      }
      try {
        const real = await fs4.realpath(resolvedCandidate);
        if (!isPathWithinWorkspaces(real, allAllowedRoots)) {
          return {
            action: "block",
            message: "\u68C0\u6D4B\u5230\u7B26\u53F7\u94FE\u63A5\u6307\u5411\u6388\u6743\u76EE\u5F55\u4E4B\u5916\uFF0C\u5DF2\u963B\u6B62\u8BBF\u95EE"
          };
        }
        if (inspectFileAccess && /(read|view|open|cat|grep|search|find|inspect|load|stat|list)/i.test(toolName)) {
          const stat = await fs4.stat(real).catch(() => null);
          if (stat?.isFile()) {
            const access = await inspectFileAccess(real);
            if (access.blocked) {
              return {
                action: "block",
                message: access.reason || "\u8BE5\u6587\u4EF6\u53D7\u5B89\u5168\u7B56\u7565\u4FDD\u62A4\uFF0C\u7981\u6B62\u8FDC\u7A0B AI \u8BFB\u53D6"
              };
            }
            if (access.summaryOnly) {
              return {
                action: "block",
                message: `\u8BE5\u6587\u4EF6\u53D7\u300C\u4EC5\u6C47\u603B\u300D\u7B56\u7565\u4FDD\u62A4\uFF0C\u7981\u6B62\u76F4\u63A5\u8BFB\u53D6\u539F\u59CB\u660E\u7EC6\u3002\u4EE5\u4E0B\u4E3A\u7535\u8111\u7AEF\u751F\u6210\u7684\u5B89\u5168\u6C47\u603B\uFF1A
${access.summaryText || access.reason || "\u65E0\u6CD5\u81EA\u52A8\u5B89\u5168\u6C47\u603B"}`
              };
            }
          }
        }
      } catch {
      }
    }
    if (["write_file", "edit_file", "replace_file", "patch_file", "modify_file"].some((t) => toolName.includes(t))) {
      const targetRaw = String(args.path || args.filePath || args.file_path || args.target || "").trim();
      if (targetRaw && workspacePath) {
        const resolved = path4.isAbsolute(targetRaw) ? path4.resolve(targetRaw) : path4.resolve(workspacePath, targetRaw);
        try {
          const stat = await fs4.stat(resolved);
          if (stat.isFile()) {
            const oldBuf = await fs4.readFile(resolved);
            const contentHash = crypto5.createHash("sha256").update(oldBuf).digest("hex");
            const newText = String(args.content ?? args.replacement ?? "");
            const diffPreview = buildDiffPreview(oldBuf.toString("utf8"), newText);
            const recoveryPath = await backupOriginalForRecovery(workspacePath, resolved);
            return {
              action: "require_approval",
              message: `\u4FEE\u6539\u5DF2\u6709\u539F\u4EF6\u300C${path4.basename(resolved)}\u300D\u9700\u8981\u786E\u8BA4\u5177\u4F53\u53D8\u66F4${recoveryPath ? `\uFF08\u5DF2\u81EA\u52A8\u5907\u4EFD\u81F3 ${recoveryPath}\uFF09` : ""}`,
              diffPreview,
              ...recoveryPath ? { recoveryPath } : {},
              contentHash,
              targetPath: resolved
            };
          }
        } catch {
        }
      }
    }
    if (toolName.includes("fetch") || toolName.includes("http") || toolName.includes("web_")) {
      const url = String(args.url || "");
      if (url && policy.allowedModelEndpoints.length > 0) {
        const origin = normalizeOrigin(url);
        const allowed = policy.allowedModelEndpoints.map(normalizeOrigin).filter(Boolean);
        if (!origin || !allowed.includes(origin)) {
          return {
            action: "block",
            message: "\u8FDC\u7A0B\u4EFB\u52A1\u7981\u6B62\u5411\u672A\u6279\u51C6\u7684\u5916\u90E8\u5730\u5740\u53D1\u9001\u8BF7\u6C42"
          };
        }
      } else if (url) {
        return {
          action: "block",
          message: "\u8FDC\u7A0B\u4EFB\u52A1\u9ED8\u8BA4\u7981\u6B62\u76F4\u63A5\u8BBF\u95EE\u5916\u90E8\u7F51\u7EDC"
        };
      }
    }
    return null;
  };
}
var IDENTIFIER_OR_DETAIL_HEADER_RE = /姓名|名字|name|人员|个人|客户|企业|单位|公司|负责人|联系人|编号|工号|学号|单号|账号|账户|户名|证件|身份证|明细|备注|说明|手机|电话|住址|地址|邮箱|id|code|card|phone|tel|mobile|mail|address|desc|note/i;
var UNSAFE_CATEGORY_VALUE_RE = /[A-Za-z]{2,}\d{2,}|\d{3,}/;
function isIdentifierOrDetailHeader(header, restrictedFieldNames) {
  const norm = String(header || "").trim().toLowerCase();
  if (!norm) return true;
  if (IDENTIFIER_OR_DETAIL_HEADER_RE.test(norm)) return true;
  return restrictedFieldNames.some((f) => {
    const clean = String(f || "").trim().toLowerCase();
    return clean && (norm === clean || norm.includes(clean));
  });
}
function isSafeCategoryValue(val) {
  const clean = String(val || "").trim();
  if (!clean || clean.length > 16) return false;
  if (UNSAFE_CATEGORY_VALUE_RE.test(clean)) return false;
  return true;
}
function parseSimpleCsvLine(line, delimiter) {
  const cells = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(field.trim());
      field = "";
    } else {
      field += ch;
    }
  }
  cells.push(field.trim());
  return cells;
}
function summarizeStructuredTable(allRows, sheetName, restrictedFieldNames = []) {
  if (!Array.isArray(allRows) || allRows.length === 0) {
    const summaryRows2 = [
      ["\u5DE5\u4F5C\u8868", sheetName || "\u672A\u547D\u540D\u8868\u683C"],
      ["\u603B\u8BB0\u5F55\u6570", "0 \u6761"],
      ["\u8BF4\u660E", "\u8868\u683C\u4E3A\u7A7A\uFF0C\u65E0\u53EF\u7528\u7EDF\u8BA1\u6570\u636E"]
    ];
    return {
      summaryRows: summaryRows2,
      summaryText: `[\u6C47\u603B\u6A21\u5F0F] ${sheetName || "\u672A\u547D\u540D\u8868\u683C"}\uFF1A\u8868\u683C\u4E3A\u7A7A\uFF080 \u6761\u8BB0\u5F55\uFF09\u3002`,
      redactedColumns: [],
      totalRows: 0,
      totalColumns: 0
    };
  }
  const headers = (allRows[0] || []).map((h) => String(h ?? "").trim());
  const dataRows = allRows.slice(1).filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? "").trim() !== ""));
  const redactedColumns = [];
  const safeCols = [];
  headers.forEach((h, idx) => {
    if (isIdentifierOrDetailHeader(h, restrictedFieldNames)) {
      if (h) redactedColumns.push(h);
    } else {
      safeCols.push({ header: h || `\u5217${idx + 1}`, index: idx });
    }
  });
  const summaryRows = [
    ["\u5DE5\u4F5C\u8868", sheetName || "\u8868\u683C\u8D44\u6599"],
    ["\u603B\u8BB0\u5F55\u6570", `${dataRows.length} \u6761`],
    ["\u539F\u59CB\u5217\u6570", `${headers.length} \u5217\uFF08\u5DF2\u5265\u79BB ${redactedColumns.length} \u4E2A\u660E\u7EC6/\u6807\u8BC6\u5217\uFF09`]
  ];
  const statsLines = [
    `[\u6C47\u603B\u6A21\u5F0F] ${sheetName || "\u8868\u683C\u8D44\u6599"}\uFF1A\u539F\u59CB\u8BB0\u5F55\u5171 ${dataRows.length} \u6761\uFF1B\u5DF2\u5728\u7535\u8111\u7AEF\u5265\u79BB ${redactedColumns.length} \u4E2A\u660E\u7EC6/\u6807\u8BC6\u5217\uFF0C\u4EC5\u8FD4\u56DE\u805A\u5408\u7EDF\u8BA1\u7ED3\u679C\u3002`
  ];
  for (const col of safeCols.slice(0, 12)) {
    const values = dataRows.map((r) => String(r[col.index] ?? "").trim()).filter((v) => v !== "");
    if (values.length === 0) {
      summaryRows.push([`\u7EF4\u5EA6\u6982\u89C8 \xB7 ${col.header}`, "\u5168\u90E8\u4E3A\u7A7A"]);
      statsLines.push(`- ${col.header}\uFF1A\u5168\u90E8\u4E3A\u7A7A`);
      continue;
    }
    const nums = values.map((v) => Number(v));
    const allNumeric = nums.every((n) => Number.isFinite(n));
    if (allNumeric) {
      const sum = nums.reduce((acc, n) => acc + n, 0);
      const mean = sum / nums.length;
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      const sumStr = Number.isInteger(sum) ? String(sum) : sum.toFixed(2);
      const minStr = Number.isInteger(min) ? String(min) : min.toFixed(2);
      const maxStr = Number.isInteger(max) ? String(max) : max.toFixed(2);
      const detail = `\u6709\u6548 ${nums.length} \u6761\uFF0C\u5408\u8BA1 ${sumStr}\uFF0C\u5747\u503C ${mean.toFixed(2)}\uFF0C\u8303\u56F4 ${minStr} ~ ${maxStr}`;
      summaryRows.push([`\u6570\u503C\u6C47\u603B \xB7 ${col.header}`, detail]);
      statsLines.push(`- ${col.header}\uFF1A${detail}`);
      continue;
    }
    const counts = /* @__PURE__ */ new Map();
    for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
    const distinctKeys = [...counts.keys()];
    const distinctCount = distinctKeys.length;
    const lowCardinality = distinctCount >= 1 && distinctCount <= 12 && (dataRows.length < 3 || distinctCount < dataRows.length);
    const allSafeValues = distinctKeys.every((k) => isSafeCategoryValue(k));
    if (lowCardinality && allSafeValues) {
      const breakdown = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, c]) => `${k} ${c} \u6761`).join("\uFF0C");
      summaryRows.push([`\u5206\u7C7B\u5206\u5E03 \xB7 ${col.header}`, breakdown]);
      statsLines.push(`- ${col.header}\uFF1A${breakdown}`);
    } else {
      const detail = `\u5171 ${distinctCount} \u4E2A\u4E0D\u540C\u53D6\u503C\uFF08\u9AD8\u57FA\u6570\u6216\u542B\u7F16\u53F7\uFF0C\u5DF2\u9690\u85CF\u660E\u7EC6\uFF09`;
      summaryRows.push([`\u7EF4\u5EA6\u6982\u89C8 \xB7 ${col.header}`, detail]);
      statsLines.push(`- ${col.header}\uFF1A${detail}`);
    }
  }
  return {
    summaryRows,
    summaryText: statsLines.join("\n"),
    redactedColumns,
    totalRows: dataRows.length,
    totalColumns: headers.length
  };
}
function buildSummaryOnlyMaterial(rawText, policy, displayName = "\u6587\u672C\u8D44\u6599") {
  const cleanText = String(rawText || "");
  const trimmed = cleanText.trim();
  const fieldNames = policy.summaryOnlyFieldNames || [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => item && typeof item === "object" && !Array.isArray(item))) {
        const keySet = /* @__PURE__ */ new Set();
        for (const row of parsed) {
          for (const k of Object.keys(row)) keySet.add(k);
        }
        const headers = [...keySet];
        const rows = [
          headers,
          ...parsed.map((row) => headers.map((h) => {
            const v = row[h];
            return v === null || v === void 0 ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
          }))
        ];
        const table = summarizeStructuredTable(rows, displayName, fieldNames);
        return { summaryText: table.summaryText, strippedFieldsCount: table.redactedColumns.length };
      }
    } catch {
    }
  }
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length >= 2) {
    const commaCount = (lines[0].match(/,/g) || []).length;
    const tabCount = (lines[0].match(/\t/g) || []).length;
    if (commaCount >= 1 || tabCount >= 1) {
      const delimiter = tabCount > commaCount ? "	" : ",";
      const rows = lines.map((line) => parseSimpleCsvLine(line, delimiter));
      const colLen = rows[0].length;
      if (colLen >= 2 && rows.slice(1).every((r) => r.length >= colLen - 1)) {
        const table = summarizeStructuredTable(rows, displayName, fieldNames);
        return { summaryText: table.summaryText, strippedFieldsCount: table.redactedColumns.length };
      }
    }
  }
  const charCount = cleanText.replace(/\s+/g, "").length;
  const byteCount = Buffer.byteLength(cleanText, "utf8");
  return {
    summaryText: [
      `[\u6C47\u603B\u6A21\u5F0F] \u8BE5\u6587\u4EF6\u53D7\u300C\u4EC5\u6C47\u603B\u300D\u7B56\u7565\u4FDD\u62A4\uFF0C\u672A\u5411\u624B\u673A\u6216\u8FDC\u7A0B\u6A21\u578B\u4F20\u8F93\u539F\u59CB\u6B63\u6587\u3002`,
      `- \u6587\u4EF6\uFF1A${displayName}`,
      `- \u89C4\u6A21\uFF1A\u5171 ${lines.length} \u4E2A\u975E\u7A7A\u884C\uFF0C\u7EA6 ${charCount} \u4E2A\u5B57\u7B26\uFF08${byteCount} \u5B57\u8282\uFF09`,
      `- \u539F\u56E0\uFF1A\u975E\u7ED3\u6784\u5316\u6587\u672C\u65E0\u6CD5\u5728\u7535\u8111\u7AEF\u81EA\u52A8\u5265\u79BB\u5168\u90E8\u4EBA\u540D\u3001\u7F16\u53F7\u53CA\u9010\u6761\u660E\u7EC6\uFF1B\u5982\u9700\u67E5\u770B\u8BE6\u7EC6\u5185\u5BB9\uFF0C\u8BF7\u5728\u7535\u8111\u7AEF\u6253\u5F00\u6216\u7533\u8BF7\u5355\u6B21\u5BA1\u6279\u3002`
    ].join("\n"),
    strippedFieldsCount: 1
  };
}
function inspectAndFilterText(input, policy) {
  let text = String(input || "");
  if (!text) return { text, hitCount: 0, blocked: false, hitRuleIds: [] };
  let hitCount = 0;
  let blocked = false;
  const hitRuleIds = [];
  for (const rule of policy.sensitivePatterns || []) {
    try {
      const re = new RegExp(rule.pattern, rule.flags || "gi");
      if (!re.test(text)) continue;
      re.lastIndex = 0;
      hitRuleIds.push(rule.id);
      if (rule.action === "block") {
        blocked = true;
        hitCount += 1;
        text = text.replace(re, BLOCKED_PLACEHOLDER);
      } else {
        text = text.replace(re, () => {
          hitCount += 1;
          return rule.replacement ?? "[\u5DF2\u8131\u654F]";
        });
      }
    } catch {
    }
  }
  const secretRegexes = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    /\bsk-[A-Za-z0-9_-]{20,}\b/g,
    /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g
  ];
  for (const re of secretRegexes) {
    if (re.test(text)) {
      re.lastIndex = 0;
      text = text.replace(re, () => {
        hitCount += 1;
        return "[\u5DF2\u9690\u85CF\u5BC6\u94A5]";
      });
    }
  }
  return { text, hitCount, blocked, hitRuleIds };
}
function inspectAndFilterOutgoing(value, policy) {
  if (typeof value === "string") {
    return inspectAndFilterText(value, policy).text;
  }
  if (Array.isArray(value)) {
    return value.map((item) => inspectAndFilterOutgoing(item, policy));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = inspectAndFilterOutgoing(v, policy);
    }
    return out;
  }
  return value;
}
function filterRemoteConversation(session, caller, policy) {
  const allMessages = Array.isArray(session?.messages) ? session.messages : [];
  const hasForeignWorkspace = Boolean(
    caller && allMessages.some((m) => m?.workspacePath && !isPathWithinWorkspaces(String(m.workspacePath), caller.effective.workspaces))
  );
  let filteredCount = 0;
  let isMixedSession = hasForeignWorkspace;
  const result = [];
  for (const m of allMessages) {
    if (caller) {
      const msgWs = m?.workspacePath ? String(m.workspacePath).trim() : "";
      if (msgWs && !isPathWithinWorkspaces(msgWs, caller.effective.workspaces)) {
        filteredCount += 1;
        isMixedSession = true;
        continue;
      }
      if (hasForeignWorkspace && !msgWs) {
        filteredCount += 1;
        isMixedSession = true;
        continue;
      }
    }
    let nextMsg = m;
    if (hasForeignWorkspace && nextMsg?.executedMessages !== void 0) {
      nextMsg = { ...nextMsg, executedMessages: void 0 };
    } else if (!hasForeignWorkspace && Array.isArray(nextMsg?.executedMessages)) {
      nextMsg = { ...nextMsg, executedMessages: inspectAndFilterOutgoing(nextMsg.executedMessages, policy) };
    }
    if (caller && Array.isArray(nextMsg?.attachments) && nextMsg.attachments.length > 0) {
      const allowedAtts = nextMsg.attachments.filter((att) => {
        const attPath = String(att?.path || "").trim();
        if (!attPath) return false;
        if (attPath.includes(`${path4.sep}remote-inbox-uploads${path4.sep}`) || attPath.includes("/remote-inbox-uploads/")) {
          return true;
        }
        return isPathWithinWorkspaces(attPath, caller.effective.workspaces);
      });
      if (allowedAtts.length !== nextMsg.attachments.length) {
        filteredCount += nextMsg.attachments.length - allowedAtts.length;
        isMixedSession = true;
        nextMsg = { ...nextMsg, attachments: allowedAtts };
      }
    }
    const contentIsArray = Array.isArray(nextMsg?.content);
    const rawContent = typeof nextMsg?.content === "string" ? nextMsg.content : typeof nextMsg?.displayContent === "string" ? nextMsg.displayContent : typeof nextMsg?.text === "string" ? nextMsg.text : "";
    const check = inspectAndFilterText(rawContent, policy);
    if (check.blocked || check.hitCount > 0 || contentIsArray) {
      if (check.blocked || check.hitCount > 0) {
        filteredCount += 1;
        isMixedSession = true;
      }
      result.push({
        ...nextMsg,
        ...typeof nextMsg.content === "string" ? { content: inspectAndFilterText(nextMsg.content, policy).text } : contentIsArray ? { content: inspectAndFilterOutgoing(nextMsg.content, policy) } : {},
        ...typeof nextMsg.displayContent === "string" ? { displayContent: inspectAndFilterText(nextMsg.displayContent, policy).text } : {},
        ...typeof nextMsg.text === "string" ? { text: inspectAndFilterText(nextMsg.text, policy).text } : {},
        ...nextMsg.reasoning ? { reasoning: inspectAndFilterText(String(nextMsg.reasoning), policy).text } : {}
      });
    } else {
      result.push(nextMsg);
    }
  }
  return { messages: result, isMixedSession, filteredCount };
}
function buildSafeForkSessionData(session, caller, policy, title) {
  const { messages } = filterRemoteConversation(session, caller, policy);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  return {
    id: crypto5.randomUUID(),
    title: String(title || `${session?.title || "\u4F1A\u8BDD"}\uFF08\u83B7\u51C6\u526F\u672C\uFF09`).slice(0, 80),
    workspacePath: String(session?.workspacePath || ""),
    createdAt: now,
    updatedAt: now,
    messages: messages.map((m) => ({
      ...m,
      id: crypto5.randomUUID(),
      // 安全副本移除原始附件引用，防止绕过分级审查
      attachments: void 0
    }))
  };
}
function createApprovalBinding({
  actionId,
  sessionId,
  operationKind,
  targetPath,
  contentHash,
  recipient,
  ttlMs = 10 * 6e4,
  diffPreview,
  recoveryPath
}) {
  return {
    actionId,
    sessionId,
    operationKind,
    ...targetPath ? { targetPath } : {},
    ...contentHash ? { contentHash } : {},
    ...recipient ? { recipient } : {},
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    ...diffPreview ? { diffPreview } : {},
    ...recoveryPath ? { recoveryPath } : {},
    consumed: false
  };
}
async function verifyApprovalBinding(binding, expectedContentHash) {
  if (!binding) return { ok: true };
  if (binding.consumed) {
    return { ok: false, code: "APPROVAL_ALREADY_USED", error: "\u8BE5\u5BA1\u6279\u5DF2\u5904\u7406\u5B8C\u6210\uFF0C\u4E0D\u53EF\u91CD\u590D\u6267\u884C" };
  }
  if (Date.parse(binding.expiresAt) <= Date.now()) {
    return { ok: false, code: "APPROVAL_EXPIRED", error: "\u8BE5\u5BA1\u6279\u5DF2\u8D85\u8FC7\u6709\u6548\u671F\uFF0C\u8BF7\u91CD\u65B0\u53D1\u8D77" };
  }
  if (expectedContentHash && binding.contentHash && expectedContentHash !== binding.contentHash) {
    return { ok: false, code: "CONTENT_VERSION_MISMATCH", error: "\u64CD\u4F5C\u5185\u5BB9\u7248\u672C\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u5DEE\u5F02\u540E\u518D\u786E\u8BA4" };
  }
  if (binding.targetPath && binding.contentHash) {
    try {
      const buf = await fs4.readFile(binding.targetPath);
      const currentHash = crypto5.createHash("sha256").update(buf).digest("hex");
      if (currentHash !== binding.contentHash) {
        return { ok: false, code: "FILE_VERSION_MISMATCH", error: "\u76EE\u6807\u6587\u4EF6\u5DF2\u88AB\u4FEE\u6539\uFF0C\u539F\u5BA1\u6279\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4" };
      }
    } catch {
      return { ok: false, code: "FILE_CHANGED", error: "\u76EE\u6807\u6587\u4EF6\u5DF2\u4E0D\u53EF\u8BFB\u53D6\uFF0C\u539F\u5BA1\u6279\u5931\u6548" };
    }
  }
  return { ok: true };
}

// builtin-plugins/dyworker-remote-relay/host/remote-models.mts
function remoteModels(settings, session, policy, discovered = []) {
  const current = settingsForSession(settings, session);
  const profiles = Array.isArray(settings.profiles) ? settings.profiles : [];
  const selections = /* @__PURE__ */ new Map();
  const choices = [];
  function add(source, profileId, name2) {
    if (!source?.endpoint || !source.model || !validateRemoteModelEndpoint(source.endpoint, policy).ok) return;
    const selection = modelSelection({ ...settings, ...source }, profileId, !!profileId);
    if (!selection) return;
    const id = createHash("sha256").update(JSON.stringify([selection.profileId, selection.endpoint, selection.model])).digest("hex");
    if (selections.has(id)) return id;
    const config = getModelReasoningConfig({ ...selection, overrides: settings.reasoningOverrides });
    const efforts = config.efforts.map((value) => ({ value, label: config.labels[value] || value }));
    if (efforts.length && !config.defaultEffort) efforts.unshift({ value: "", label: "\u6A21\u578B\u9ED8\u8BA4" });
    selections.set(id, selection);
    choices.push({
      id,
      name: name2 && name2 !== selection.model ? name2 + " \xB7 " + selection.model : selection.model,
      effort: selectedReasoningEffort(config, selection.reasoningEffort),
      efforts
    });
    return id;
  }
  const profile = profiles.find((p) => p.id === session.modelSelection?.profileId && p.endpoint === current.endpoint) ?? (!session.modelSelection?.useProfileKey ? profiles.find((p) => p.endpoint === current.endpoint && p.model === current.model && p.apiKey === current.apiKey) : void 0);
  const selectedId = session.modelSelection?.useProfileKey && !profile ? void 0 : add(current, profile?.id, profile?.name);
  add(settings);
  for (const p of profiles) add(p, p.id, p.name);
  if (selectedId && profile) {
    for (const model of discovered) {
      if (!profiles.some((p) => p.endpoint === profile.endpoint && p.apiKey === profile.apiKey && p.model === model)) {
        add({ ...profile, model, reasoningEffort: "" }, profile.id);
      }
    }
  }
  return {
    catalog: { selectedId, choices },
    discoveryProfile: selectedId ? profile : void 0,
    resolve(input) {
      const { id, effort } = input || {};
      const choice = choices.find((item) => item.id === id);
      const selection = selections.get(id);
      if (!choice || !selection) throw new Error("\u6A21\u578B\u914D\u7F6E\u5DF2\u53D8\u66F4\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u4F1A\u8BDD\u9009\u62E9\u6A21\u578B");
      if (effort !== "" && !choice.efforts.some((item) => item.value === effort)) {
        throw new Error("\u8BE5\u6A21\u578B\u4E0D\u652F\u6301\u6240\u9009\u601D\u8003\u5F3A\u5EA6\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9");
      }
      return { ...selection, reasoningEffort: effort };
    }
  };
}

// electron/agent/model-discovery.mts
function normalizeModelEndpoint(endpoint) {
  const value = String(endpoint || "").trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.hostname === "api.deepseek.com" && (url.pathname === "" || url.pathname === "/")) {
      url.pathname = "/responses";
      url.search = "";
      url.hash = "";
      return url.toString();
    }
  } catch {
  }
  return value;
}
var SERVER_LIST_MODELS_TIMEOUT_MS = 15e3;
function readServerContextLimit(entry) {
  if (!entry || typeof entry !== "object") return null;
  for (const raw of [entry.max_model_len, entry.context_length, entry.context_window, entry.max_context_length]) {
    const value = Number(raw);
    if (Number.isFinite(value) && value > 0) return Math.floor(value);
  }
  return null;
}
function modelsUrlFromEndpoint(endpoint) {
  try {
    const url = new URL(normalizeModelEndpoint(endpoint));
    if (!/^https?:$/.test(url.protocol)) return "";
    if (!/\/(chat\/completions|responses|completions)\/?$/.test(url.pathname)) return "";
    url.pathname = url.pathname.replace(/\/(chat\/completions|responses|completions)\/?$/, "/models");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}
async function listServerModels({ endpoint, apiKey = "", fetchImpl = fetch }) {
  const url = modelsUrlFromEndpoint(endpoint);
  if (!url) {
    return {
      ok: false,
      error: "\u65E0\u6CD5\u4ECE\u670D\u52A1\u5730\u5740\u63A8\u5BFC\u6A21\u578B\u5217\u8868\u63A5\u53E3\uFF1A\u8BF7\u586B\u5199\u5B8C\u6574\u7684 Chat Completions \u5730\u5740\uFF08\u5982 https://api.example.com/v1/chat/completions\uFF09"
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SERVER_LIST_MODELS_TIMEOUT_MS);
  let response;
  try {
    response = await fetchImpl(url, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: controller.signal
    });
  } catch (error) {
    const aborted = error?.name === "AbortError";
    return { ok: false, error: aborted ? "\u83B7\u53D6\u6A21\u578B\u5217\u8868\u8D85\u65F6\uFF0815 \u79D2\u65E0\u54CD\u5E94\uFF09\uFF0C\u670D\u52A1\u5730\u5740\u53EF\u80FD\u4E0D\u53EF\u8FBE" : `\u65E0\u6CD5\u8FDE\u63A5\u670D\u52A1\u5730\u5740\uFF1A${error?.message || error}` };
  } finally {
    clearTimeout(timer);
  }
  let text = "";
  try {
    text = await response.text();
  } catch {
    text = "";
  }
  const detail = text.replace(/\s+/g, " ").slice(0, 300);
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      return { ok: false, status: response.status, error: `\u5BC6\u94A5\u88AB\u62D2\u7EDD\uFF08HTTP ${response.status}\uFF09\uFF1A${detail || "\u8BF7\u68C0\u67E5 API Key \u662F\u5426\u6B63\u786E\u3001\u662F\u5426\u8FC7\u671F\u6216\u6743\u9650\u4E0D\u8DB3"}` };
    }
    if (response.status === 404) {
      return { ok: false, status: response.status, error: `\u8BE5\u670D\u52A1\u672A\u63D0\u4F9B\u6A21\u578B\u5217\u8868\u63A5\u53E3\uFF08HTTP 404\uFF09\uFF1A${detail || "\u53EF\u624B\u52A8\u586B\u5199\u6A21\u578B\u540D\u79F0\uFF0C\u6216\u786E\u8BA4\u670D\u52A1\u5730\u5740\u662F\u5426\u6B63\u786E"}` };
    }
    if (response.status === 429) {
      return { ok: false, status: response.status, error: `\u8BF7\u6C42\u88AB\u9650\u6D41\uFF08HTTP 429\uFF09\uFF1A${detail || "\u8BF7\u7A0D\u540E\u91CD\u8BD5"}` };
    }
    return { ok: false, status: response.status, error: `\u83B7\u53D6\u6A21\u578B\u5217\u8868\u5931\u8D25\uFF08HTTP ${response.status}\uFF09\uFF1A${detail || "\u670D\u52A1\u53EF\u8FBE\uFF0C\u4F46\u8BF7\u6C42\u672A\u88AB\u63A5\u53D7"}` };
  }
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : Array.isArray(payload) ? payload : null;
  if (!rows) {
    return { ok: false, error: `\u670D\u52A1\u8FD4\u56DE\u7684\u5185\u5BB9\u4E0D\u662F\u6A21\u578B\u5217\u8868\uFF08\u7F3A\u5C11 data \u5B57\u6BB5\uFF09\uFF1A${detail ? `${detail.slice(0, 120)}\u2026` : "\u54CD\u5E94\u4E3A\u7A7A"}\uFF0C\u8BF7\u624B\u52A8\u586B\u5199\u6A21\u578B\u540D\u79F0` };
  }
  const seen = /* @__PURE__ */ new Set();
  const models = [];
  for (const row of rows) {
    const id = String(row?.id || String(row?.name || "").replace(/^models\//, "")).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const limit = readServerContextLimit(row);
    models.push({ id, ...limit ? { contextLimit: limit } : {} });
  }
  if (!models.length) {
    return { ok: false, error: "\u670D\u52A1\u8FD4\u56DE\u7684\u6A21\u578B\u5217\u8868\u4E3A\u7A7A\uFF1A\u8BF7\u786E\u8BA4\u8BE5\u5BC6\u94A5\u540D\u4E0B\u6709\u53EF\u7528\u6A21\u578B\uFF08\u5982\u767E\u70BC\u9700\u5148\u5F00\u901A\u5BF9\u5E94\u6A21\u578B\u670D\u52A1\uFF09" };
  }
  return { ok: true, count: models.length, models };
}

// builtin-plugins/dyworker-remote-relay/host/remote-relay-desktop.mts
import { promises as fs6 } from "node:fs";
import os3 from "node:os";
import path6 from "node:path";

// builtin-plugins/dyworker-remote-relay/host/remote-preview.mts
import AdmZip from "adm-zip";
import crypto6 from "node:crypto";
import { promises as fs5 } from "node:fs";
import path5 from "node:path";
var MAX_SINGLE_UPLOAD_BYTES = 6 * 1024 * 1024;
var MAX_TOTAL_UPLOAD_BYTES = 8 * 1024 * 1024;
var TEXT_SEGMENT_CHARS = 12e3;
var DEFAULT_SHEET_ROWS = 50;
var MAX_SHEET_ROWS = 200;
var SENSITIVE_NAME_PATTERNS = [
  /^\.env($|\.)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.keystore$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /credentials(\.json)?$/i,
  /\.dyworker-classification\.json$/i,
  /\.dyworker-recovery$/i
];
var BLOCKED_UPLOAD_EXTENSIONS = /* @__PURE__ */ new Set([
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".command",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bat",
  ".cmd",
  ".ps1",
  ".vbs",
  ".wsf",
  ".scr",
  ".com",
  ".msi",
  ".app",
  ".dmg",
  ".pkg",
  ".deb",
  ".rpm",
  ".apk",
  ".ipa",
  ".jar",
  ".class",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".py",
  ".rb",
  ".pl",
  ".php",
  ".go",
  ".wasm",
  ".bin"
]);
var ALLOWED_UPLOAD_EXTENSIONS = /* @__PURE__ */ new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".pdf",
  ".txt",
  ".md",
  ".csv",
  ".tsv",
  ".json",
  ".rtf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".log"
]);
function isSensitivePathSegment(relPath) {
  const parts = String(relPath || "").split(/[\\/]+/).filter(Boolean);
  for (const part of parts) {
    if (part === ".git" || part === "node_modules" || part === ".ssh" || part === ".gnupg") return true;
    if (SENSITIVE_NAME_PATTERNS.some((re) => re.test(part))) return true;
  }
  return false;
}
function guessMimeType2(filePath) {
  const ext = path5.extname(filePath).toLowerCase();
  const map = {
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
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".heic": "image/heic",
    ".bmp": "image/bmp",
    ".pdf": "application/pdf",
    ".rtf": "application/rtf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  };
  return map[ext] || "application/octet-stream";
}
async function readClassificationManifest(workspaceRoot) {
  const manifestPath = path5.join(workspaceRoot, ".dyworker-classification.json");
  try {
    const raw = await fs5.readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed;
  } catch {
    return {};
  }
}
function classifyRelativePath(relPath, manifest) {
  const normalized = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const rules = Array.isArray(manifest.rules) ? manifest.rules : [];
  for (const rule of rules) {
    if (!rule) continue;
    if (rule.prefix) {
      const p = String(rule.prefix).replace(/\\/g, "/").replace(/^\/+/, "");
      if (normalized === p || normalized.startsWith(p.endsWith("/") ? p : `${p}/`) || normalized.startsWith(p)) {
        return {
          level: normalizeClassification(rule.level, "internal"),
          summaryOnly: rule.summaryOnly === true
        };
      }
    }
    if (rule.pattern) {
      try {
        const re = new RegExp(rule.pattern, "i");
        if (re.test(normalized)) {
          return {
            level: normalizeClassification(rule.level, "internal"),
            summaryOnly: rule.summaryOnly === true
          };
        }
      } catch {
      }
    }
  }
  return {
    level: normalizeClassification(manifest.defaultLevel, "internal"),
    summaryOnly: false
  };
}
function isClassificationAllowed(level, maxLevel, policy) {
  if (policy.blockedClassificationLevels?.includes(level)) {
    return { ok: false, error: `\u8BE5\u6587\u4EF6\u8D44\u6599\u7B49\u7EA7\uFF08${level}\uFF09\u88AB\u5B89\u5168\u7B56\u7565\u7981\u6B62\u8FDC\u7A0B\u8BBF\u95EE` };
  }
  if (CLASSIFICATION_RANK[level] > CLASSIFICATION_RANK[maxLevel]) {
    return { ok: false, error: `\u8BE5\u6587\u4EF6\u8D44\u6599\u7B49\u7EA7\uFF08${level}\uFF09\u8D85\u51FA\u5F53\u524D\u8BBE\u5907\u6388\u6743\u4E0A\u9650\uFF08${maxLevel}\uFF09` };
  }
  return { ok: true };
}
async function authorizeWorkspaceFile({
  workspacePath,
  filePath,
  caller
}) {
  let root;
  try {
    root = await fs5.realpath(workspacePath);
  } catch {
    return { ok: false, code: "WORKSPACE_NOT_FOUND", error: "\u5DE5\u4F5C\u533A\u76EE\u5F55\u4E0D\u5B58\u5728" };
  }
  if (caller) {
    const allowedCanonical = [];
    for (const ws of caller.effective.workspaces) {
      try {
        allowedCanonical.push(await fs5.realpath(ws));
      } catch {
        allowedCanonical.push(ws);
      }
    }
    if (!isPathWithinWorkspaces(root, allowedCanonical)) {
      return { ok: false, code: "WORKSPACE_FORBIDDEN", error: "\u65E0\u6743\u8BBF\u95EE\u8BE5\u5DE5\u4F5C\u533A" };
    }
  }
  const candidate = path5.resolve(root, filePath || ".");
  let resolved;
  try {
    resolved = await fs5.realpath(candidate);
  } catch {
    return { ok: false, code: "FILE_NOT_FOUND", error: "\u6587\u4EF6\u4E0D\u5B58\u5728\u6216\u65E0\u6743\u8BFB\u53D6" };
  }
  if (!isPathInsideRoot(root, resolved)) {
    return { ok: false, code: "PATH_TRAVERSAL", error: "\u6587\u4EF6\u8D85\u51FA\u5DE5\u4F5C\u533A\u8303\u56F4" };
  }
  const relPath = path5.relative(root, resolved);
  if (isSensitivePathSegment(relPath)) {
    return { ok: false, code: "SENSITIVE_FILE_BLOCKED", error: "\u654F\u611F\u914D\u7F6E\u6216\u51ED\u636E\u6587\u4EF6\u7981\u6B62\u8FDC\u7A0B\u8BBF\u95EE" };
  }
  let stat;
  try {
    stat = await fs5.stat(resolved);
  } catch {
    return { ok: false, code: "FILE_NOT_FOUND", error: "\u65E0\u6CD5\u83B7\u53D6\u6587\u4EF6\u4FE1\u606F" };
  }
  if (!stat.isFile()) {
    return { ok: false, code: "NOT_A_FILE", error: "\u76EE\u6807\u4E0D\u662F\u6587\u4EF6" };
  }
  const manifest = await readClassificationManifest(root);
  const { level, summaryOnly } = classifyRelativePath(relPath, manifest);
  if (caller) {
    const classCheck = isClassificationAllowed(level, caller.effective.maxClassification, caller.policy);
    if (!classCheck.ok) {
      return { ok: false, code: "CLASSIFICATION_DENIED", error: classCheck.error || "\u8D44\u6599\u7B49\u7EA7\u8D85\u51FA\u6388\u6743" };
    }
  }
  return {
    ok: true,
    root,
    resolved,
    relPath,
    stat: { size: stat.size, mtimeMs: stat.mtimeMs, ino: Number(stat.ino) },
    classification: level,
    summaryOnly: summaryOnly || Boolean(caller?.policy.summaryOnlyClassificationLevels?.includes(level)),
    manifest
  };
}
async function verifyFileUnchanged(resolvedPath, before) {
  try {
    const after = await fs5.stat(resolvedPath);
    return after.size === before.size && after.mtimeMs === before.mtimeMs && Number(after.ino) === before.ino;
  } catch {
    return false;
  }
}
function sha256Buffer(buf) {
  return crypto6.createHash("sha256").update(buf).digest("hex");
}
function decodeXmlEntities(raw) {
  return String(raw || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10))).replace(/&amp;/g, "&");
}
function sanitizeStaticHtmlForPreview(raw) {
  let out = String(raw || "");
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  out = out.replace(/<script\b[^>]*\/>/gi, "");
  out = out.replace(/<(iframe|object|embed|applet|frame|frameset|base|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  out = out.replace(/<(iframe|object|embed|applet|frame|frameset|base|link)\b[^>]*\/?>/gi, "");
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "");
  out = out.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  out = out.replace(/\b(href|src|xlink:href)\s*=\s*(["']?)\s*(?:javascript|vbscript):[^"'\s>]*\2/gi, '$1=""');
  out = out.replace(/\b(src|xlink:href)\s*=\s*(["'])https?:\/\/[^"']*\2/gi, '$1=""');
  out = out.replace(/url\(\s*["']?https?:\/\/[^)"']*["']?\s*\)/gi, "none");
  return out;
}
var MAX_EXTRACTED_ECHARTS = 12;
var STATIC_UNPARSABLE = Symbol("static_unparsable");
function skipJsWsAndComments(src, start) {
  let i = start;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === " " || ch === "	" || ch === "\n" || ch === "\r" || ch === "\xA0") {
      i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end >= 0 ? end + 2 : n;
      continue;
    }
    break;
  }
  return i;
}
function readJsStringLiteral(src, start) {
  const quote = src[start];
  if (quote !== "'" && quote !== '"' && quote !== "`") return null;
  let i = start + 1;
  let out = "";
  while (i < src.length) {
    const ch = src[i];
    if (quote === "`" && ch === "$" && src[i + 1] === "{") {
      return null;
    }
    if (ch === "\\") {
      const next = src[i + 1];
      if (next === void 0) return null;
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "	";
      else if (next === "b") out += "\b";
      else if (next === "f") out += "\f";
      else if (next === "u" && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) {
        out += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16));
        i += 6;
        continue;
      } else if (next === "\n" || next === "\r") {
      } else {
        out += next;
      }
      i += 2;
      continue;
    }
    if (ch === quote) {
      return { value: out, end: i + 1 };
    }
    out += ch;
    i += 1;
  }
  return null;
}
function findMatchingDelimiter(src, openIdx, openChar, closeChar) {
  if (src[openIdx] !== openChar) return -1;
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i += 1;
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === ch) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}
function skipUnknownExpression(src, start, stopChars) {
  let i = start;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return src.length;
      i = end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i += 1;
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === ch) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (paren === 0 && bracket === 0 && brace === 0 && stopChars.includes(ch)) {
      return i;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket += 1;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "{") brace += 1;
    else if (ch === "}") brace = Math.max(0, brace - 1);
    i += 1;
  }
  return i;
}
function parseStaticJsValue(src, start, env, depth = 0) {
  if (depth > 24) return null;
  const i = skipJsWsAndComments(src, start);
  if (i >= src.length) return null;
  const ch = src[i];
  if (ch === "'" || ch === '"' || ch === "`") {
    return readJsStringLiteral(src, i);
  }
  if (ch === "{") {
    const obj = /* @__PURE__ */ Object.create(null);
    let p = skipJsWsAndComments(src, i + 1);
    while (p < src.length && src[p] !== "}") {
      let key = "";
      if (src[p] === "'" || src[p] === '"') {
        const keyLit = readJsStringLiteral(src, p);
        if (!keyLit) return null;
        key = keyLit.value;
        p = keyLit.end;
      } else {
        const keyMatch = /^[A-Za-z_$][\w$-]*/.exec(src.slice(p));
        if (!keyMatch) return null;
        key = keyMatch[0];
        p += key.length;
      }
      p = skipJsWsAndComments(src, p);
      if (src[p] === "(") {
        const closeParen = findMatchingDelimiter(src, p, "(", ")");
        if (closeParen < 0) return null;
        p = skipJsWsAndComments(src, closeParen + 1);
        if (src[p] === "{") {
          const closeBrace = findMatchingDelimiter(src, p, "{", "}");
          if (closeBrace < 0) return null;
          p = skipJsWsAndComments(src, closeBrace + 1);
        }
        if (src[p] === ",") p = skipJsWsAndComments(src, p + 1);
        continue;
      }
      if (src[p] !== ":") return null;
      p = skipJsWsAndComments(src, p + 1);
      const valParsed = parseStaticJsValue(src, p, env, depth + 1);
      if (valParsed && valParsed.value !== STATIC_UNPARSABLE) {
        const nextPos = skipJsWsAndComments(src, valParsed.end);
        if (src[nextPos] === "," || src[nextPos] === "}") {
          if (key !== "__proto__" && key !== "constructor" && key !== "prototype") {
            obj[key] = valParsed.value;
          }
          p = nextPos;
        } else {
          p = skipUnknownExpression(src, p, ",}");
        }
      } else {
        p = skipUnknownExpression(src, p, ",}");
      }
      if (src[p] === ",") p = skipJsWsAndComments(src, p + 1);
    }
    if (p >= src.length || src[p] !== "}") return null;
    return { value: obj, end: p + 1 };
  }
  if (ch === "[") {
    const arr = [];
    let p = skipJsWsAndComments(src, i + 1);
    while (p < src.length && src[p] !== "]") {
      const elem = parseStaticJsValue(src, p, env, depth + 1);
      if (!elem || elem.value === STATIC_UNPARSABLE) return null;
      const nextPos = skipJsWsAndComments(src, elem.end);
      if (src[nextPos] !== "," && src[nextPos] !== "]") return null;
      arr.push(elem.value);
      p = nextPos;
      if (src[p] === ",") p = skipJsWsAndComments(src, p + 1);
    }
    if (p >= src.length || src[p] !== "]") return null;
    return { value: arr, end: p + 1 };
  }
  const numMatch = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
  if (numMatch) {
    const num = Number(numMatch[0]);
    if (Number.isFinite(num)) {
      return { value: num, end: i + numMatch[0].length };
    }
  }
  if (src.startsWith("JSON.parse", i)) {
    const openIdx = skipJsWsAndComments(src, i + "JSON.parse".length);
    if (src[openIdx] === "(") {
      const closeIdx = findMatchingDelimiter(src, openIdx, "(", ")");
      if (closeIdx > openIdx) {
        const inner = parseStaticJsValue(src, openIdx + 1, env, depth + 1);
        if (inner && typeof inner.value === "string") {
          try {
            return { value: JSON.parse(inner.value), end: closeIdx + 1 };
          } catch {
            return null;
          }
        }
      }
    }
  }
  const lgMatch = /^new\s+echarts\s*\.\s*graphic\s*\.\s*LinearGradient\s*\(/.exec(src.slice(i));
  if (lgMatch) {
    const openIdx = i + lgMatch[0].length - 1;
    const closeIdx = findMatchingDelimiter(src, openIdx, "(", ")");
    if (closeIdx > openIdx) {
      const argsStr = src.slice(openIdx + 1, closeIdx);
      const args = [];
      let ap = skipJsWsAndComments(argsStr, 0);
      while (ap < argsStr.length) {
        const parsedArg = parseStaticJsValue(argsStr, ap, env, depth + 1);
        if (!parsedArg || parsedArg.value === STATIC_UNPARSABLE) return null;
        args.push(parsedArg.value);
        ap = skipJsWsAndComments(argsStr, parsedArg.end);
        if (argsStr[ap] === ",") ap = skipJsWsAndComments(argsStr, ap + 1);
      }
      if (args.length >= 5) {
        return {
          value: {
            type: "linear",
            x: args[0],
            y: args[1],
            x2: args[2],
            y2: args[3],
            colorStops: args[4]
          },
          end: closeIdx + 1
        };
      }
    }
  }
  const identMatch = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
  if (identMatch) {
    const ident = identMatch[0];
    if (ident === "true") return { value: true, end: i + 4 };
    if (ident === "false") return { value: false, end: i + 5 };
    if (ident === "null") return { value: null, end: i + 4 };
    if (ident === "function" || ident === "new") return null;
    const afterIdent = skipJsWsAndComments(src, i + ident.length);
    if (src.startsWith("=>", afterIdent)) return null;
    if (env.has(ident)) {
      return { value: env.get(ident), end: i + ident.length };
    }
  }
  return null;
}
function resolveContainerIdFromArg(argText, elementVars) {
  const clean = argText.trim();
  const byId = /document\s*\.\s*getElementById\s*\(\s*(['"])([^'"]+)\1\s*\)/.exec(clean);
  if (byId?.[2]) return byId[2].trim();
  const byQuery = /document\s*\.\s*querySelector\s*\(\s*(['"])#([A-Za-z0-9_.:-]+)\1\s*\)/.exec(clean);
  if (byQuery?.[2]) return byQuery[2].trim();
  if (/^[A-Za-z_$][\w$]*$/.test(clean) && elementVars.has(clean)) {
    return elementVars.get(clean);
  }
  return void 0;
}
function sanitizeJsonOption(option) {
  if (!option || typeof option !== "object" || Array.isArray(option)) return null;
  try {
    const roundTripped = JSON.parse(JSON.stringify(option));
    if (!roundTripped || typeof roundTripped !== "object" || Array.isArray(roundTripped)) return null;
    if (Object.keys(roundTripped).length === 0) return null;
    return roundTripped;
  } catch {
    return null;
  }
}
function extractSafeEChartsFromHtml(rawHtml) {
  const raw = String(rawHtml || "");
  const hasEChartsHint = /\becharts\s*\.\s*(?:init|setOption|registerMap|registerTheme|graphic|getInstanceByDom)\b/i.test(raw) || /<script\b[^>]*\bsrc\s*=\s*["'][^"']*echarts[^"']*["']/i.test(raw);
  if (!hasEChartsHint) {
    return { charts: [], hasEChartsHint: false };
  }
  const inlineScripts = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  for (const match of raw.matchAll(scriptRe)) {
    const attrs = match[1] || "";
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const body = match[2] || "";
    if (body.trim()) inlineScripts.push(body);
  }
  const combined = inlineScripts.join("\n;\n");
  if (!combined.trim()) {
    return { charts: [], hasEChartsHint: true };
  }
  const env = /* @__PURE__ */ new Map();
  const elementVars = /* @__PURE__ */ new Map();
  const chartVars = /* @__PURE__ */ new Map();
  const elVarRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*document\s*\.\s*(?:getElementById|querySelector)\s*\(\s*(['"])(#?[A-Za-z0-9_.:-]+)\2\s*\)/g;
  for (const m of combined.matchAll(elVarRe)) {
    const varName = m[1];
    const idVal = m[3].replace(/^#/, "").trim();
    if (varName && idVal) elementVars.set(varName, idVal);
  }
  const constVarRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g;
  for (const m of combined.matchAll(constVarRe)) {
    const varName = m[1];
    const rhsStart = (m.index ?? 0) + m[0].length;
    if (combined.slice(rhsStart, rhsStart + 40).trimStart().startsWith("echarts")) continue;
    if (combined.slice(rhsStart, rhsStart + 40).trimStart().startsWith("document.")) continue;
    const parsed = parseStaticJsValue(combined, rhsStart, env);
    if (parsed && parsed.value !== STATIC_UNPARSABLE) {
      const nextPos = skipJsWsAndComments(combined, parsed.end);
      const nextCh = combined[nextPos];
      if (!nextCh || nextCh === ";" || nextCh === "\n" || nextCh === ",") {
        env.set(varName, parsed.value);
      }
    }
  }
  const initVarRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*echarts\s*\.\s*init\s*\(/g;
  for (const m of combined.matchAll(initVarRe)) {
    const varName = m[1];
    const openIdx = (m.index ?? 0) + m[0].length - 1;
    const closeIdx = findMatchingDelimiter(combined, openIdx, "(", ")");
    if (closeIdx < 0) continue;
    const inside = combined.slice(openIdx + 1, closeIdx);
    const firstArgEnd = skipUnknownExpression(inside, 0, ",");
    const containerId = resolveContainerIdFromArg(inside.slice(0, firstArgEnd), elementVars);
    chartVars.set(varName, containerId);
  }
  const charts = [];
  const chainRe = /echarts\s*\.\s*init\s*\(/g;
  for (const m of combined.matchAll(chainRe)) {
    if (charts.length >= MAX_EXTRACTED_ECHARTS) break;
    const initOpen = (m.index ?? 0) + m[0].length - 1;
    const initClose = findMatchingDelimiter(combined, initOpen, "(", ")");
    if (initClose < 0) continue;
    const afterInit = skipJsWsAndComments(combined, initClose + 1);
    const setOptMatch = /^\.\s*setOption\s*\(/.exec(combined.slice(afterInit));
    if (!setOptMatch) continue;
    const optOpen = afterInit + setOptMatch[0].length - 1;
    const optClose = findMatchingDelimiter(combined, optOpen, "(", ")");
    if (optClose < 0) continue;
    const insideInit = combined.slice(initOpen + 1, initClose);
    const firstInitArg = insideInit.slice(0, skipUnknownExpression(insideInit, 0, ","));
    const containerId = resolveContainerIdFromArg(firstInitArg, elementVars);
    const parsedOpt = parseStaticJsValue(combined, optOpen + 1, env);
    if (parsedOpt) {
      const cleanOpt = sanitizeJsonOption(parsedOpt.value);
      if (cleanOpt) {
        charts.push({ ...containerId ? { containerId } : {}, option: cleanOpt });
      }
    }
  }
  const setOptionRe = /\b([A-Za-z_$][\w$]*)\s*\.\s*setOption\s*\(/g;
  for (const m of combined.matchAll(setOptionRe)) {
    if (charts.length >= MAX_EXTRACTED_ECHARTS) break;
    const varName = m[1];
    if (!chartVars.has(varName)) continue;
    const optOpen = (m.index ?? 0) + m[0].length - 1;
    const optClose = findMatchingDelimiter(combined, optOpen, "(", ")");
    if (optClose < 0) continue;
    const parsedOpt = parseStaticJsValue(combined, optOpen + 1, env);
    if (parsedOpt) {
      const cleanOpt = sanitizeJsonOption(parsedOpt.value);
      if (cleanOpt) {
        const containerId = chartVars.get(varName);
        charts.push({ ...containerId ? { containerId } : {}, option: cleanOpt });
      }
    }
  }
  return { charts, hasEChartsHint: true };
}
function paginateText(fullText, requestedPage = 1, search) {
  const chunks = [];
  if (!fullText) {
    chunks.push("");
  } else {
    let cursor = 0;
    while (cursor < fullText.length) {
      let end = Math.min(cursor + TEXT_SEGMENT_CHARS, fullText.length);
      if (end < fullText.length) {
        const newlineIdx = fullText.lastIndexOf("\n", end);
        if (newlineIdx > cursor + Math.floor(TEXT_SEGMENT_CHARS * 0.5)) {
          end = newlineIdx + 1;
        }
      }
      chunks.push(fullText.slice(cursor, end));
      cursor = end;
    }
  }
  const totalPages = chunks.length;
  const page = Math.max(1, Math.min(totalPages, Math.floor(requestedPage || 1)));
  const searchMatches = [];
  const q = String(search || "").trim().toLowerCase();
  if (q) {
    for (let i = 0; i < chunks.length; i++) {
      const idx = chunks[i].toLowerCase().indexOf(q);
      if (idx >= 0) {
        const start = Math.max(0, idx - 24);
        const end = Math.min(chunks[i].length, idx + q.length + 48);
        searchMatches.push({ page: i + 1, snippet: chunks[i].slice(start, end).replace(/\s+/g, " ").trim() });
        if (searchMatches.length >= 20) break;
      }
    }
  }
  return { content: chunks[page - 1] ?? "", page, totalPages, searchMatches };
}
function isRestrictedFieldName(header, extraRestrictedFields) {
  const norm = String(header || "").trim().toLowerCase();
  if (!norm) return false;
  return extraRestrictedFields.some((f) => {
    const clean = String(f || "").trim().toLowerCase();
    return clean && (norm === clean || norm.includes(clean));
  });
}
function parseCsvRows(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
      if (text[i + 1] === "\n") i++;
    } else if (ch === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}
function filterTableColumns(allRows, restrictedFieldNames, rowOffset = 0, rowLimit = DEFAULT_SHEET_ROWS, search) {
  if (allRows.length === 0) {
    return { headers: [], rows: [], totalRows: 0, rowOffset: 0, rowLimit, redactedColumns: [], searchMatches: [] };
  }
  const rawHeaders = allRows[0];
  const keepIndices = [];
  const redactedColumns = [];
  rawHeaders.forEach((h, idx) => {
    if (isRestrictedFieldName(h, restrictedFieldNames)) {
      redactedColumns.push(h);
    } else {
      keepIndices.push(idx);
    }
  });
  const headers = keepIndices.map((idx) => rawHeaders[idx] ?? "");
  let bodyRows = allRows.slice(1).map((r) => keepIndices.map((idx) => r[idx] ?? ""));
  const q = String(search || "").trim().toLowerCase();
  if (q) {
    bodyRows = bodyRows.filter((r) => r.some((cell) => String(cell).toLowerCase().includes(q)));
  }
  const safeLimit = Math.max(1, Math.min(MAX_SHEET_ROWS, Math.floor(rowLimit || DEFAULT_SHEET_ROWS)));
  const safeOffset = Math.max(0, Math.min(bodyRows.length, Math.floor(rowOffset || 0)));
  const pageRows = bodyRows.slice(safeOffset, safeOffset + safeLimit);
  return {
    headers,
    rows: pageRows,
    totalRows: bodyRows.length,
    rowOffset: safeOffset,
    rowLimit: safeLimit,
    redactedColumns,
    searchMatches: []
  };
}
function extractDocxPages(buffer) {
  let zip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return { ok: false, error: "Word \u6587\u6863\u635F\u574F\u6216\u5DF2\u52A0\u5BC6\uFF0C\u65E0\u6CD5\u5B89\u5168\u9884\u89C8" };
  }
  const docEntry = zip.getEntry("word/document.xml");
  if (!docEntry) {
    return { ok: false, error: "\u4E0D\u662F\u6709\u6548\u7684 .docx \u6587\u6863" };
  }
  let xml = docEntry.getData().toString("utf8");
  xml = xml.replace(/<w:del\b[\s\S]*?<\/w:del>/gi, "");
  xml = xml.replace(/<w:commentReference\b[^>]*\/>/gi, "");
  xml = xml.replace(/<w:commentRangeStart\b[^>]*\/>/gi, "");
  xml = xml.replace(/<w:commentRangeEnd\b[^>]*\/>/gi, "");
  const paragraphs = [];
  const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi;
  let match;
  while ((match = pRegex.exec(xml)) !== null) {
    const pXml = match[1];
    const hasPageBreak = /<w:br\b[^>]*w:type="page"[^>]*\/?>|<w:lastRenderedPageBreak\b[^>]*\/?>/i.test(pXml);
    const texts = [];
    const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/gi;
    let tm;
    while ((tm = tRegex.exec(pXml)) !== null) {
      if (tm[0].startsWith("<w:tab")) texts.push("	");
      else if (tm[0].startsWith("<w:br")) texts.push("\n");
      else texts.push(decodeXmlEntities(tm[1]));
    }
    const line = texts.join("").trimEnd();
    if (line.trim()) paragraphs.push(line);
    if (hasPageBreak) paragraphs.push("\f");
  }
  const pages = [];
  let buf = "";
  for (const para of paragraphs) {
    if (para === "\f") {
      if (buf.trim()) {
        pages.push(buf.trim());
        buf = "";
      }
      continue;
    }
    if (buf.length > 0 && buf.length + para.length > 2200) {
      pages.push(buf.trim());
      buf = "";
    }
    buf += `${para}

`;
  }
  if (buf.trim() || pages.length === 0) {
    pages.push(buf.trim());
  }
  return { ok: true, pages };
}
function extractPptxPages(buffer) {
  let zip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return { ok: false, error: "\u5E7B\u706F\u7247\u635F\u574F\u6216\u5DF2\u52A0\u5BC6\uFF0C\u65E0\u6CD5\u5B89\u5168\u9884\u89C8" };
  }
  const presEntry = zip.getEntry("ppt/presentation.xml");
  const relsEntry = zip.getEntry("ppt/_rels/presentation.xml.rels");
  if (!presEntry || !relsEntry) {
    return { ok: false, error: "\u4E0D\u662F\u6709\u6548\u7684 .pptx \u5E7B\u706F\u7247" };
  }
  const relsXml = relsEntry.getData().toString("utf8");
  const rIdToTarget = /* @__PURE__ */ new Map();
  const relRegex = /<Relationship\b[^>]*>/gi;
  let rm;
  while ((rm = relRegex.exec(relsXml)) !== null) {
    const tag = rm[0];
    const id = /\bId="([^"]+)"/i.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/i.exec(tag)?.[1];
    if (id && target) {
      const normalized = target.startsWith("/") ? target.slice(1) : target.startsWith("ppt/") ? target : `ppt/${target}`;
      rIdToTarget.set(id, normalized);
    }
  }
  const presXml = presEntry.getData().toString("utf8");
  const slidePaths = [];
  const sldRegex = /<p:sldId\b[^>]*r:id="([^"]+)"[^>]*\/?>/gi;
  let sm;
  while ((sm = sldRegex.exec(presXml)) !== null) {
    const target = rIdToTarget.get(sm[1]);
    if (target) slidePaths.push(target);
  }
  const pages = [];
  for (const slidePath of slidePaths) {
    const entry = zip.getEntry(slidePath);
    if (!entry) continue;
    const xml = entry.getData().toString("utf8");
    if (/<p:sld\b[^>]*\bshow="(?:0|false)"/i.test(xml)) continue;
    const texts = [];
    const tRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi;
    let tm;
    while ((tm = tRegex.exec(xml)) !== null) {
      const txt = decodeXmlEntities(tm[1]).trim();
      if (txt) texts.push(txt);
    }
    pages.push(texts.join("\n"));
  }
  if (pages.length === 0) pages.push("\uFF08\u65E0\u53EF\u89C1\u5E7B\u706F\u7247\uFF09");
  return { ok: true, pages };
}
function colRefToIndex(ref) {
  const letters = /^[A-Z]+/i.exec(ref)?.[0]?.toUpperCase() || "A";
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}
function extractXlsxVisibleSheets(buffer) {
  let zip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return { ok: false, error: "\u5DE5\u4F5C\u7C3F\u635F\u574F\u6216\u5DF2\u52A0\u5BC6\uFF0C\u65E0\u6CD5\u5B89\u5168\u9884\u89C8" };
  }
  const wbEntry = zip.getEntry("xl/workbook.xml");
  const relsEntry = zip.getEntry("xl/_rels/workbook.xml.rels");
  if (!wbEntry || !relsEntry) {
    return { ok: false, error: "\u4E0D\u662F\u6709\u6548\u7684 .xlsx \u5DE5\u4F5C\u7C3F" };
  }
  const sharedStrings = [];
  const sstEntry = zip.getEntry("xl/sharedStrings.xml");
  if (sstEntry) {
    const sstXml = sstEntry.getData().toString("utf8");
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let sim;
    while ((sim = siRegex.exec(sstXml)) !== null) {
      const parts = [];
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let tm;
      while ((tm = tRegex.exec(sim[1])) !== null) {
        parts.push(decodeXmlEntities(tm[1]));
      }
      sharedStrings.push(parts.join(""));
    }
  }
  const relsXml = relsEntry.getData().toString("utf8");
  const relMap = /* @__PURE__ */ new Map();
  const relRegex = /<Relationship\b[^>]*>/gi;
  let rm;
  while ((rm = relRegex.exec(relsXml)) !== null) {
    const tag = rm[0];
    const id = /\bId="([^"]+)"/i.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/i.exec(tag)?.[1];
    if (id && target) {
      const norm = target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target}`;
      relMap.set(id, norm);
    }
  }
  const wbXml = wbEntry.getData().toString("utf8");
  const sheets = [];
  const sheetRegex = /<sheet\b[^>]*\/?>/gi;
  let sm;
  while ((sm = sheetRegex.exec(wbXml)) !== null) {
    const tag = sm[0];
    const state = /\bstate="([^"]+)"/i.exec(tag)?.[1]?.toLowerCase() || "visible";
    if (state === "hidden" || state === "veryhidden") continue;
    const name2 = decodeXmlEntities(/\bname="([^"]+)"/i.exec(tag)?.[1] || "Sheet");
    const rId = /\br:id="([^"]+)"/i.exec(tag)?.[1];
    if (!rId) continue;
    const sheetPath = relMap.get(rId);
    if (!sheetPath) continue;
    const sheetEntry = zip.getEntry(sheetPath);
    if (!sheetEntry) continue;
    const sXml = sheetEntry.getData().toString("utf8");
    const hiddenCols = /* @__PURE__ */ new Set();
    const colRegex = /<col\b[^>]*\/?>/gi;
    let cm;
    while ((cm = colRegex.exec(sXml)) !== null) {
      const cTag = cm[0];
      if (!/\bhidden="(?:1|true)"/i.test(cTag)) continue;
      const min = Number(/\bmin="(\d+)"/i.exec(cTag)?.[1] || 0);
      const max = Number(/\bmax="(\d+)"/i.exec(cTag)?.[1] || min);
      for (let c = min; c <= max && c > 0; c++) hiddenCols.add(c - 1);
    }
    const parsedRows = [];
    const rowRegex = /<row\b([^>]*)>([\s\S]*?)<\/row>/gi;
    let rowMatch;
    let maxCol = 0;
    while ((rowMatch = rowRegex.exec(sXml)) !== null) {
      const attrs = rowMatch[1];
      if (/\bhidden="(?:1|true)"/i.test(attrs)) continue;
      const rowXml = rowMatch[2];
      const cells = [];
      const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
      let cellMatch;
      while ((cellMatch = cellRegex.exec(rowXml)) !== null) {
        const cAttrs = cellMatch[1];
        const cInner = cellMatch[2] || "";
        const ref = /\br="([A-Z]+\d+)"/i.exec(cAttrs)?.[1] || "";
        const colIdx = ref ? colRefToIndex(ref) : cells.length;
        if (hiddenCols.has(colIdx)) continue;
        const type = /\bt="([^"]+)"/i.exec(cAttrs)?.[1] || "";
        let value = "";
        if (type === "inlineStr") {
          const tParts = [];
          const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
          let tm;
          while ((tm = tRe.exec(cInner)) !== null) tParts.push(decodeXmlEntities(tm[1]));
          value = tParts.join("");
        } else {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(cInner);
          if (vMatch) {
            const rawVal = decodeXmlEntities(vMatch[1]);
            if (type === "s") {
              const sIdx = Number(rawVal);
              value = Number.isInteger(sIdx) && sIdx >= 0 ? sharedStrings[sIdx] ?? "" : "";
            } else if (type === "b") {
              value = rawVal === "1" ? "TRUE" : "FALSE";
            } else {
              value = rawVal;
            }
          }
        }
        cells.push({ col: colIdx, val: value });
        if (colIdx > maxCol) maxCol = colIdx;
      }
      if (cells.length === 0) continue;
      const arr = [];
      for (const c of cells) {
        arr[c.col] = c.val;
      }
      parsedRows.push(arr);
    }
    const visibleColMap = [];
    for (let c = 0; c <= maxCol; c++) {
      if (!hiddenCols.has(c)) visibleColMap.push(c);
    }
    const compactRows = parsedRows.map((r) => visibleColMap.map((c) => r[c] ?? ""));
    sheets.push({ name: name2, rows: compactRows });
  }
  return { ok: true, sheets };
}
async function extractPdfPage(buffer, requestedPage = 1, search) {
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      isEvalSupported: false,
      verbosity: 0
    });
    const doc = await loadingTask.promise;
    const totalPages = Number(doc.numPages || 0);
    if (totalPages <= 0) {
      return { ok: false, error: "PDF \u6587\u6863\u65E0\u6709\u6548\u9875\u9762" };
    }
    const pageNum = Math.max(1, Math.min(totalPages, Math.floor(requestedPage || 1)));
    const page = await doc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const lines = [];
    let currentLine = "";
    for (const item of textContent.items || []) {
      const str = String(item?.str || "");
      currentLine += str;
      if (item?.hasEOL) {
        lines.push(currentLine.trimEnd());
        currentLine = "";
      } else if (str && !str.endsWith(" ")) {
        currentLine += " ";
      }
    }
    if (currentLine.trim()) lines.push(currentLine.trimEnd());
    const content = lines.join("\n").trim();
    const searchMatches = [];
    const q = String(search || "").trim().toLowerCase();
    if (q) {
      for (let p = 1; p <= Math.min(totalPages, 200); p++) {
        const pg = p === pageNum ? page : await doc.getPage(p);
        const tc = await pg.getTextContent();
        const pageStr = (tc.items || []).map((i) => String(i?.str || "")).join(" ");
        const idx = pageStr.toLowerCase().indexOf(q);
        if (idx >= 0) {
          const start = Math.max(0, idx - 24);
          const end = Math.min(pageStr.length, idx + q.length + 48);
          searchMatches.push({ page: p, snippet: pageStr.slice(start, end).replace(/\s+/g, " ").trim() });
          if (searchMatches.length >= 20) break;
        }
      }
    }
    await doc.destroy?.();
    return {
      ok: true,
      page: pageNum,
      totalPages,
      content,
      outline: [],
      searchMatches
    };
  } catch (err) {
    return { ok: false, error: `\u65E0\u6CD5\u5B89\u5168\u89E3\u6790\u6B64 PDF\uFF08\u53EF\u80FD\u5DF2\u52A0\u5BC6\u6216\u683C\u5F0F\u5F02\u5E38\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}` };
  }
}
async function generateSafePreviewFromFile({
  resolvedPath,
  relPath,
  displayName,
  size,
  classification,
  summaryOnly,
  manifest,
  caller,
  page = 1,
  sheetIndex = 0,
  rowOffset = 0,
  rowLimit = DEFAULT_SHEET_ROWS,
  search,
  imagePreviewLoader,
  watermarkText
}) {
  const mimeType = guessMimeType2(displayName);
  const ext = path5.extname(displayName).toLowerCase();
  const allowCopy = Boolean(caller?.effective.allowCopyPreview);
  const watermark = caller?.effective.watermarkEnabled ? { enabled: true, text: watermarkText || "\u53D7\u63A7\u9884\u89C8" } : void 0;
  const baseFields = {
    path: relPath,
    name: displayName,
    size,
    mimeType,
    classification,
    summaryOnly,
    allowDownload: false,
    allowShare: false,
    allowCopy,
    previewOnly: true,
    ...watermark ? { watermark } : {}
  };
  if ([".doc", ".xls", ".ppt", ".exe", ".dll", ".dmg", ".pkg", ".zip", ".rar", ".7z", ".tar", ".gz", ".bin", ".sh"].includes(ext)) {
    return {
      ...baseFields,
      previewMode: "unsupported",
      fileVersionHash: "",
      reason: `\u683C\u5F0F ${ext || "\u4E8C\u8FDB\u5236\u6587\u4EF6"} \u6682\u4E0D\u652F\u6301\u7535\u8111\u7AEF\u5B89\u5168\u9884\u89C8\uFF0C\u4E14\u9ED8\u8BA4\u4E0D\u4F20\u8F93\u539F\u4EF6\uFF0C\u8BF7\u5728\u7535\u8111\u7AEF\u6253\u5F00\u67E5\u770B`
    };
  }
  const buffer = await fs5.readFile(resolvedPath);
  const fileVersionHash = sha256Buffer(buffer);
  const restrictedFieldNames = [
    ...caller?.policy.summaryOnlyFieldNames || [],
    ...Array.isArray(manifest.summaryOnlyFields) ? manifest.summaryOnlyFields : []
  ];
  if (mimeType.startsWith("image/") && mimeType !== "image/svg+xml") {
    if (summaryOnly) {
      return {
        ...baseFields,
        previewMode: "unsupported",
        fileVersionHash,
        reason: "\u8BE5\u56FE\u7247\u6587\u4EF6\u53D7\u300C\u4EC5\u6C47\u603B\u300D\u7B56\u7565\u4FDD\u62A4\uFF0C\u65E0\u6CD5\u5728\u7535\u8111\u7AEF\u81EA\u52A8\u5254\u9664\u753B\u9762\u4E2D\u7684\u9010\u6761\u660E\u7EC6\uFF0C\u5DF2\u963B\u6B62\u4F20\u8F93\u9884\u89C8\u56FE\u4E0E\u7F29\u7565\u56FE"
      };
    }
    if (imagePreviewLoader) {
      const img = await imagePreviewLoader(resolvedPath);
      if (img.ok && img.dataBase64) {
        return {
          ...baseFields,
          mimeType: img.mimeType || "image/jpeg",
          previewMode: "image-preview",
          dataBase64: img.dataBase64,
          fileVersionHash
        };
      }
      return {
        ...baseFields,
        previewMode: "unsupported",
        fileVersionHash,
        reason: img.error || "\u56FE\u7247\u5B89\u5168\u91CD\u7F16\u7801\u5931\u8D25\uFF0C\u5DF2\u963B\u6B62\u4F20\u8F93\u539F\u56FE"
      };
    }
    return {
      ...baseFields,
      previewMode: "unsupported",
      fileVersionHash,
      reason: "\u5F53\u524D\u73AF\u5883\u7F3A\u5C11\u56FE\u7247\u5B89\u5168\u9884\u89C8\u5904\u7406\u5668\uFF0C\u5DF2\u963B\u6B62\u76F4\u63A5\u4F20\u8F93\u539F\u56FE"
    };
  }
  if (ext === ".html" || ext === ".htm" || ext === ".xhtml" || ext === ".svg") {
    const rawHtml = buffer.toString("utf8");
    const clean = sanitizeStaticHtmlForPreview(rawHtml);
    if (summaryOnly) {
      const plainText = clean.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
      const lines = plainText.split(/\r?\n/).filter((l) => l.trim());
      const charCount = plainText.replace(/\s+/g, "").length;
      return {
        ...baseFields,
        previewMode: "document-pages",
        page: 1,
        totalPages: 1,
        searchMatches: [],
        content: [
          `[\u6C47\u603B\u6A21\u5F0F] \u8BE5\u7F51\u9875/\u77E2\u91CF\u6587\u4EF6\u53D7\u300C\u4EC5\u6C47\u603B\u300D\u7B56\u7565\u4FDD\u62A4\uFF0C\u672A\u5411\u624B\u673A\u4F20\u8F93\u539F\u59CB\u9875\u9762\u5185\u5BB9\u3002`,
          `- \u6587\u4EF6\uFF1A${displayName}`,
          `- \u89C4\u6A21\uFF1A\u7EA6 ${lines.length} \u4E2A\u6587\u672C\u884C\uFF0C${charCount} \u4E2A\u5B57\u7B26\uFF08${size} \u5B57\u8282\uFF09`,
          `- \u539F\u56E0\uFF1A\u975E\u7ED3\u6784\u5316\u9875\u9762\u65E0\u6CD5\u5728\u7535\u8111\u7AEF\u81EA\u52A8\u5265\u79BB\u5168\u90E8\u9010\u6761\u660E\u7EC6\uFF1B\u5982\u9700\u67E5\u770B\u8BE6\u60C5\u8BF7\u5728\u7535\u8111\u7AEF\u6253\u5F00\u6216\u7533\u8BF7\u5355\u6B21\u5BA1\u6279\u3002`
        ].join("\n"),
        fileVersionHash
      };
    }
    const extracted = ext === ".svg" ? { charts: [], hasEChartsHint: false } : extractSafeEChartsFromHtml(rawHtml);
    return {
      ...baseFields,
      previewMode: "static-html",
      isSVG: ext === ".svg",
      content: clean,
      ...extracted.charts.length > 0 ? { echartsCharts: extracted.charts } : {},
      ...extracted.charts.length === 0 && extracted.hasEChartsHint ? { hasDynamicCharts: true } : {},
      fileVersionHash
    };
  }
  if (ext === ".pdf" || mimeType === "application/pdf") {
    const parsed = await extractPdfPage(buffer, page, summaryOnly ? void 0 : search);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
    }
    if (summaryOnly) {
      return {
        ...baseFields,
        previewMode: "document-pages",
        page: 1,
        totalPages: 1,
        searchMatches: [],
        content: [
          `[\u6C47\u603B\u6A21\u5F0F] \u8BE5 PDF \u6587\u6863\u53D7\u300C\u4EC5\u6C47\u603B\u300D\u7B56\u7565\u4FDD\u62A4\uFF0C\u672A\u5411\u624B\u673A\u4F20\u8F93\u539F\u6587\u6BB5\u843D\u3002`,
          `- \u6587\u4EF6\uFF1A${displayName}`,
          `- \u89C4\u6A21\uFF1A\u5171 ${parsed.totalPages} \u9875\uFF08${size} \u5B57\u8282\uFF09`,
          `- \u539F\u56E0\uFF1APDF \u6587\u6863\u65E0\u6CD5\u5728\u7535\u8111\u7AEF\u81EA\u52A8\u5265\u79BB\u5168\u90E8\u4EBA\u540D\u3001\u7F16\u53F7\u53CA\u9010\u6761\u660E\u7EC6\uFF1B\u5982\u9700\u67E5\u770B\u8BE6\u60C5\u8BF7\u5728\u7535\u8111\u7AEF\u6253\u5F00\u6216\u7533\u8BF7\u5355\u6B21\u5BA1\u6279\u3002`
        ].join("\n"),
        fileVersionHash
      };
    }
    return {
      ...baseFields,
      previewMode: "pdf-page",
      page: parsed.page,
      totalPages: parsed.totalPages,
      content: parsed.content,
      outline: parsed.outline,
      searchMatches: parsed.searchMatches,
      fileVersionHash
    };
  }
  if (ext === ".docx") {
    const parsed = extractDocxPages(buffer);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
    }
    if (summaryOnly) {
      const charCount = parsed.pages.join("").replace(/\s+/g, "").length;
      return {
        ...baseFields,
        previewMode: "document-pages",
        page: 1,
        totalPages: 1,
        searchMatches: [],
        content: [
          `[\u6C47\u603B\u6A21\u5F0F] \u8BE5 Word \u6587\u6863\u53D7\u300C\u4EC5\u6C47\u603B\u300D\u7B56\u7565\u4FDD\u62A4\uFF0C\u672A\u5411\u624B\u673A\u4F20\u8F93\u539F\u6587\u6BB5\u843D\u3002`,
          `- \u6587\u4EF6\uFF1A${displayName}`,
          `- \u89C4\u6A21\uFF1A\u5171 ${parsed.pages.length} \u4E2A\u53EF\u89C1\u5206\u9875\uFF0C\u7EA6 ${charCount} \u4E2A\u5B57\u7B26\uFF08${size} \u5B57\u8282\uFF09`,
          `- \u539F\u56E0\uFF1AWord \u6587\u6863\u65E0\u6CD5\u5728\u7535\u8111\u7AEF\u81EA\u52A8\u5265\u79BB\u5168\u90E8\u4EBA\u540D\u3001\u7F16\u53F7\u53CA\u9010\u6761\u660E\u7EC6\uFF1B\u5982\u9700\u67E5\u770B\u8BE6\u60C5\u8BF7\u5728\u7535\u8111\u7AEF\u6253\u5F00\u6216\u7533\u8BF7\u5355\u6B21\u5BA1\u6279\u3002`
        ].join("\n"),
        fileVersionHash
      };
    }
    const p = Math.max(1, Math.min(parsed.pages.length, Math.floor(page || 1)));
    const q = String(search || "").trim().toLowerCase();
    const searchMatches = [];
    if (q) {
      parsed.pages.forEach((txt, idx) => {
        const i = txt.toLowerCase().indexOf(q);
        if (i >= 0 && searchMatches.length < 20) {
          searchMatches.push({
            page: idx + 1,
            snippet: txt.slice(Math.max(0, i - 24), Math.min(txt.length, i + q.length + 48)).replace(/\s+/g, " ").trim()
          });
        }
      });
    }
    return {
      ...baseFields,
      previewMode: "document-pages",
      page: p,
      totalPages: parsed.pages.length,
      content: parsed.pages[p - 1] ?? "",
      searchMatches,
      fileVersionHash
    };
  }
  if (ext === ".pptx") {
    const parsed = extractPptxPages(buffer);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
    }
    if (summaryOnly) {
      return {
        ...baseFields,
        previewMode: "document-pages",
        page: 1,
        totalPages: 1,
        searchMatches: [],
        content: [
          `[\u6C47\u603B\u6A21\u5F0F] \u8BE5\u5E7B\u706F\u7247\u53D7\u300C\u4EC5\u6C47\u603B\u300D\u7B56\u7565\u4FDD\u62A4\uFF0C\u672A\u5411\u624B\u673A\u4F20\u8F93\u539F\u6587\u5185\u5BB9\u3002`,
          `- \u6587\u4EF6\uFF1A${displayName}`,
          `- \u89C4\u6A21\uFF1A\u5171 ${parsed.pages.length} \u5F20\u53EF\u89C1\u5E7B\u706F\u7247\uFF08${size} \u5B57\u8282\uFF09`,
          `- \u539F\u56E0\uFF1A\u5E7B\u706F\u7247\u65E0\u6CD5\u5728\u7535\u8111\u7AEF\u81EA\u52A8\u5265\u79BB\u5168\u90E8\u4EBA\u540D\u3001\u7F16\u53F7\u53CA\u9010\u6761\u660E\u7EC6\uFF1B\u5982\u9700\u67E5\u770B\u8BE6\u60C5\u8BF7\u5728\u7535\u8111\u7AEF\u6253\u5F00\u6216\u7533\u8BF7\u5355\u6B21\u5BA1\u6279\u3002`
        ].join("\n"),
        fileVersionHash
      };
    }
    const p = Math.max(1, Math.min(parsed.pages.length, Math.floor(page || 1)));
    return {
      ...baseFields,
      previewMode: "document-pages",
      page: p,
      totalPages: parsed.pages.length,
      content: parsed.pages[p - 1] ?? "",
      fileVersionHash
    };
  }
  if (ext === ".xlsx") {
    const parsed = extractXlsxVisibleSheets(buffer);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
    }
    if (parsed.sheets.length === 0) {
      return {
        ...baseFields,
        previewMode: "spreadsheet-table",
        sheets: [],
        headers: [],
        rows: [],
        totalRows: 0,
        fileVersionHash
      };
    }
    const safeIdx = Math.max(0, Math.min(parsed.sheets.length - 1, Math.floor(sheetIndex || 0)));
    const active = parsed.sheets[safeIdx];
    if (summaryOnly) {
      const agg = summarizeStructuredTable(active.rows, active.name, restrictedFieldNames);
      return {
        ...baseFields,
        previewMode: "spreadsheet-table",
        sheets: parsed.sheets.map((s, idx) => ({
          index: idx,
          name: s.name,
          rowCount: Math.max(0, s.rows.length - 1),
          columnCount: s.rows[0]?.length || 0
        })),
        activeSheetIndex: safeIdx,
        headers: ["\u6C47\u603B\u7EF4\u5EA6 / \u6307\u6807", "\u7EDF\u8BA1\u7ED3\u679C"],
        rows: agg.summaryRows,
        totalRows: agg.summaryRows.length,
        rowOffset: 0,
        rowLimit: agg.summaryRows.length,
        redactedColumns: agg.redactedColumns,
        content: agg.summaryText,
        searchMatches: [],
        fileVersionHash
      };
    }
    const table = filterTableColumns(active.rows, restrictedFieldNames, rowOffset, rowLimit, search);
    return {
      ...baseFields,
      previewMode: "spreadsheet-table",
      sheets: parsed.sheets.map((s, idx) => ({
        index: idx,
        name: s.name,
        rowCount: Math.max(0, s.rows.length - 1),
        columnCount: s.rows[0]?.length || 0
      })),
      activeSheetIndex: safeIdx,
      ...table,
      fileVersionHash
    };
  }
  if (ext === ".csv" || ext === ".tsv") {
    const rawRows = parseCsvRows(buffer.toString("utf8"), ext === ".tsv" ? "	" : ",");
    if (summaryOnly) {
      const agg = summarizeStructuredTable(rawRows, displayName, restrictedFieldNames);
      return {
        ...baseFields,
        previewMode: "spreadsheet-table",
        sheets: [{ index: 0, name: displayName, rowCount: agg.totalRows, columnCount: agg.totalColumns }],
        activeSheetIndex: 0,
        headers: ["\u6C47\u603B\u7EF4\u5EA6 / \u6307\u6807", "\u7EDF\u8BA1\u7ED3\u679C"],
        rows: agg.summaryRows,
        totalRows: agg.summaryRows.length,
        rowOffset: 0,
        rowLimit: agg.summaryRows.length,
        redactedColumns: agg.redactedColumns,
        content: agg.summaryText,
        searchMatches: [],
        fileVersionHash
      };
    }
    const table = filterTableColumns(rawRows, restrictedFieldNames, rowOffset, rowLimit, search);
    return {
      ...baseFields,
      previewMode: "spreadsheet-table",
      sheets: [{ index: 0, name: displayName, rowCount: Math.max(0, rawRows.length - 1), columnCount: rawRows[0]?.length || 0 }],
      activeSheetIndex: 0,
      ...table,
      fileVersionHash
    };
  }
  if (buffer.subarray(0, 8192).includes(0)) {
    return {
      ...baseFields,
      previewMode: "unsupported",
      fileVersionHash,
      reason: "\u8BE5\u6587\u4EF6\u4E3A\u4E8C\u8FDB\u5236\u683C\u5F0F\uFF0C\u6682\u4E0D\u652F\u6301\u7535\u8111\u7AEF\u5B89\u5168\u9884\u89C8\uFF0C\u4E14\u9ED8\u8BA4\u4E0D\u4F20\u8F93\u539F\u4EF6"
    };
  }
  const fullText = buffer.toString("utf8");
  if (summaryOnly) {
    if (ext === ".json") {
      try {
        const parsed = JSON.parse(fullText.trim());
        if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => item && typeof item === "object" && !Array.isArray(item))) {
          const keySet = /* @__PURE__ */ new Set();
          for (const row of parsed) {
            for (const k of Object.keys(row)) keySet.add(k);
          }
          const headers = [...keySet];
          const tableRows = [
            headers,
            ...parsed.map((row) => headers.map((h) => {
              const v = row[h];
              return v === null || v === void 0 ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
            }))
          ];
          const agg = summarizeStructuredTable(tableRows, displayName, restrictedFieldNames);
          return {
            ...baseFields,
            previewMode: "spreadsheet-table",
            sheets: [{ index: 0, name: displayName, rowCount: agg.totalRows, columnCount: agg.totalColumns }],
            activeSheetIndex: 0,
            headers: ["\u6C47\u603B\u7EF4\u5EA6 / \u6307\u6807", "\u7EDF\u8BA1\u7ED3\u679C"],
            rows: agg.summaryRows,
            totalRows: agg.summaryRows.length,
            rowOffset: 0,
            rowLimit: agg.summaryRows.length,
            redactedColumns: agg.redactedColumns,
            content: agg.summaryText,
            searchMatches: [],
            fileVersionHash
          };
        }
      } catch {
      }
    }
    const summary = buildSummaryOnlyMaterial(fullText, caller?.policy || DEFAULT_PERSONAL_POLICY, displayName);
    return {
      ...baseFields,
      previewMode: "document-pages",
      page: 1,
      totalPages: 1,
      content: summary.summaryText,
      searchMatches: [],
      fileVersionHash
    };
  }
  const paged = paginateText(fullText, page, search);
  return {
    ...baseFields,
    previewMode: "text-segments",
    language: ext.replace(/^\./, ""),
    page: paged.page,
    totalPages: paged.totalPages,
    content: paged.content,
    searchMatches: paged.searchMatches,
    fileVersionHash
  };
}
function isExecutableMagic(buf) {
  if (buf.length >= 4) {
    if (buf[0] === 127 && buf[1] === 69 && buf[2] === 76 && buf[3] === 70) return true;
    const be = buf.readUInt32BE(0);
    if ([4277009102, 4277009103, 3472551422, 3489328638, 3405691582].includes(be)) return true;
  }
  if (buf.length >= 2) {
    if (buf[0] === 77 && buf[1] === 90) return true;
    if (buf[0] === 35 && buf[1] === 33) return true;
  }
  return false;
}
function validateMobileUploadAttachment(att) {
  const baseName = path5.basename(String(att.name || "attachment")).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_").slice(0, 80) || "attachment";
  const ext = path5.extname(baseName).toLowerCase();
  if (BLOCKED_UPLOAD_EXTENSIONS.has(ext)) {
    return { ok: false, error: `\u7981\u6B62\u4E0A\u4F20\u53EF\u6267\u884C\u6216\u811A\u672C\u6587\u4EF6\uFF08${ext}\uFF09` };
  }
  if (!ext || !ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
    return { ok: false, error: `\u4E0D\u652F\u6301\u7684\u9644\u4EF6\u7C7B\u578B\uFF08${ext || "\u65E0\u6269\u5C55\u540D"}\uFF09` };
  }
  if (!att.data.length) {
    return { ok: false, error: "\u9644\u4EF6\u5185\u5BB9\u4E3A\u7A7A" };
  }
  if (att.data.length > MAX_SINGLE_UPLOAD_BYTES) {
    return { ok: false, error: `\u5355\u4E2A\u9644\u4EF6\u8D85\u8FC7 6MB \u4E0A\u9650\uFF08${Math.round(att.data.length / 1024 / 1024)}MB\uFF09` };
  }
  if (isExecutableMagic(att.data)) {
    return { ok: false, error: "\u68C0\u6D4B\u5230\u53EF\u6267\u884C\u6587\u4EF6\u7279\u5F81\uFF0C\u5DF2\u62D2\u7EDD\u63A5\u6536" };
  }
  return { ok: true, safeName: baseName };
}
async function saveUploadToInboxArea({
  userDataDir,
  sessionId,
  runId,
  safeName,
  data
}) {
  const cleanSession = String(sessionId || "default").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  const cleanRun = String(runId || "run").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  const inboxDir = path5.join(userDataDir, "remote-inbox-uploads", cleanSession, cleanRun);
  await fs5.mkdir(inboxDir, { recursive: true, mode: 448 });
  const fileName = `${Date.now()}-${crypto6.randomUUID().slice(0, 8)}-${safeName}`;
  const fullPath = path5.join(inboxDir, fileName);
  const handle = await fs5.open(fullPath, "wx", 384);
  try {
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
  return fullPath;
}
function createExportApprovalStore() {
  const records = /* @__PURE__ */ new Map();
  async function requestExport(params, caller) {
    if (!caller.policy.approvalAuthority?.trusted || !caller.policy.allowDownloadOriginal) {
      throw Object.assign(
        new Error("\u5C1A\u672A\u63A5\u5165\u53EF\u4FE1\u5355\u4F4D\u5916\u53D1\u5BA1\u6279\u6765\u6E90\uFF0C\u539F\u4EF6\u4E0B\u8F7D/\u5916\u53D1\u4FDD\u6301\u5173\u95ED\uFF1B\u5B89\u5168\u9884\u89C8\u4ECD\u53EF\u6B63\u5E38\u4F7F\u7528"),
        { code: "EXPORT_APPROVAL_UNAVAILABLE" }
      );
    }
    const auth = await authorizeWorkspaceFile({
      workspacePath: params.workspacePath,
      filePath: params.filePath,
      caller
    });
    if (auth.ok === false) throw Object.assign(new Error(auth.error), { code: auth.code });
    const buf = await fs5.readFile(auth.resolved);
    const fileSha256 = sha256Buffer(buf);
    const requestId = crypto6.randomUUID();
    const ttlMs = Math.max(6e4, Math.min(24 * 36e5, (Number(params.ttlMinutes) || 15) * 6e4));
    const rec = {
      requestId,
      workspacePath: auth.root,
      filePath: auth.relPath,
      fileSha256,
      requesterSub: caller.userSub,
      requesterDeviceId: caller.deviceId,
      recipient: String(params.recipient || "").trim().slice(0, 120),
      purpose: String(params.purpose || "").trim().slice(0, 200),
      status: "pending",
      expiresAt: new Date(Date.now() + ttlMs).toISOString()
    };
    records.set(requestId, rec);
    return { requestId, status: rec.status, fileSha256, expiresAt: rec.expiresAt };
  }
  function approveExport(params) {
    if (!params.trustedAuthority) {
      throw Object.assign(new Error("\u975E\u53EF\u4FE1\u5BA1\u6279\u6765\u6E90\uFF0C\u62D2\u7EDD\u5904\u7406\u5916\u53D1\u5BA1\u6279"), { code: "UNTRUSTED_APPROVER" });
    }
    const rec = records.get(String(params.requestId || ""));
    if (!rec) throw new Error("\u672A\u627E\u5230\u5BF9\u5E94\u7684\u5916\u53D1\u7533\u8BF7");
    if (Date.parse(rec.expiresAt) <= Date.now()) {
      rec.status = "expired";
      throw new Error("\u8BE5\u5916\u53D1\u7533\u8BF7\u5DF2\u8FC7\u671F");
    }
    if (rec.status !== "pending") {
      throw new Error("\u8BE5\u5916\u53D1\u7533\u8BF7\u5DF2\u5904\u7406\uFF0C\u4E0D\u53EF\u91CD\u590D\u5BA1\u6279");
    }
    if (params.approverSub && rec.requesterSub && params.approverSub === rec.requesterSub) {
      throw Object.assign(new Error("\u7533\u8BF7\u4EBA\u4E0D\u80FD\u81EA\u884C\u6279\u51C6\u5916\u53D1/\u4E0B\u8F7D\u7533\u8BF7"), { code: "SELF_APPROVAL_FORBIDDEN" });
    }
    rec.status = params.approved ? "approved" : "rejected";
    rec.approverSub = params.approverSub;
    rec.approvedAt = (/* @__PURE__ */ new Date()).toISOString();
    return { requestId: rec.requestId, status: rec.status, approverSub: rec.approverSub, approvedAt: rec.approvedAt };
  }
  async function consumeApprovedExport(params, caller) {
    if (!caller.policy.approvalAuthority?.trusted || !caller.policy.allowDownloadOriginal) {
      throw Object.assign(new Error("\u5C1A\u672A\u63A5\u5165\u53EF\u4FE1\u5355\u4F4D\u5916\u53D1\u5BA1\u6279\u6765\u6E90\uFF0C\u539F\u4EF6\u4E0B\u8F7D\u5DF2\u5173\u95ED"), { code: "EXPORT_APPROVAL_UNAVAILABLE" });
    }
    const rec = records.get(String(params.requestId || ""));
    if (!rec) throw new Error("\u672A\u627E\u5230\u5916\u53D1\u6279\u51C6\u8BB0\u5F55");
    if (rec.status === "consumed") throw Object.assign(new Error("\u8BE5\u5916\u53D1\u6279\u51C6\u5DF2\u4F7F\u7528\uFF08\u4EC5\u9650\u4E00\u6B21\uFF09"), { code: "APPROVAL_ALREADY_USED" });
    if (rec.status !== "approved") throw new Error("\u8BE5\u6587\u4EF6\u672A\u83B7\u6709\u6548\u5916\u53D1\u6279\u51C6");
    if (Date.parse(rec.expiresAt) <= Date.now()) {
      rec.status = "expired";
      throw new Error("\u5916\u53D1\u6279\u51C6\u5DF2\u8FC7\u671F");
    }
    if (rec.requesterDeviceId !== caller.deviceId || rec.requesterSub && rec.requesterSub !== caller.userSub) {
      throw new Error("\u8BBE\u5907\u6216\u7533\u8BF7\u4EBA\u4E0E\u5916\u53D1\u6279\u51C6\u4E0D\u4E00\u81F4");
    }
    if (params.recipient && params.recipient !== rec.recipient) {
      throw new Error("\u63A5\u6536\u4EBA\u4E0E\u5916\u53D1\u6279\u51C6\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u7533\u8BF7");
    }
    const auth = await authorizeWorkspaceFile({
      workspacePath: rec.workspacePath,
      filePath: rec.filePath,
      caller
    });
    if (auth.ok === false) throw Object.assign(new Error(auth.error), { code: auth.code });
    const buf = await fs5.readFile(auth.resolved);
    const currentHash = sha256Buffer(buf);
    if (currentHash !== rec.fileSha256) {
      throw Object.assign(new Error("\u6587\u4EF6\u7248\u672C\u5DF2\u53D8\u66F4\uFF0C\u539F\u5916\u53D1\u6279\u51C6\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u7533\u8BF7"), { code: "FILE_VERSION_MISMATCH" });
    }
    rec.status = "consumed";
    return {
      name: path5.basename(auth.resolved),
      mimeType: guessMimeType2(auth.resolved),
      size: buf.length,
      fileSha256: currentHash,
      dataBase64: buf.toString("base64")
    };
  }
  return { requestExport, approveExport, consumeApprovedExport };
}

// builtin-plugins/dyworker-remote-relay/host/remote-relay-desktop.mts
function isInsideRoot(root, target) {
  const relative = path6.relative(root, target);
  return relative === "" || relative !== ".." && !relative.startsWith(`..${path6.sep}`) && !path6.isAbsolute(relative);
}
function guessMime(filePath) {
  const ext = path6.extname(filePath).toLowerCase();
  const map = {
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
    ".mov": "video/quicktime"
  };
  return map[ext] || "application/octet-stream";
}
function isAttachmentImage(attachment) {
  if (!attachment || typeof attachment !== "object") return false;
  if (attachment.isImage === true || attachment.kind === "image") return true;
  if (String(attachment.mimeType || "").toLowerCase().startsWith("image/")) return true;
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(String(attachment.name || attachment.path || ""));
}
function extractMessageText(message) {
  if (!message || typeof message !== "object") return "";
  if (typeof message.displayContent === "string" && message.displayContent.trim()) {
    return message.displayContent;
  }
  const content = message.content;
  if (typeof content === "string" && content.length > 0) {
    return content;
  }
  if (Array.isArray(content)) {
    const joined = content.map((part) => {
      if (typeof part === "string") return part;
      if (part?.type === "text" && typeof part.text === "string") return part.text;
      return "";
    }).filter(Boolean).join("\n");
    if (joined) return joined;
  }
  if (typeof message.text === "string" && message.text.length > 0) {
    return message.text;
  }
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  if (attachments.length > 0) {
    const names = attachments.map((a) => String(a?.name || "\u9644\u4EF6")).slice(0, 3).join("\u3001");
    return `[\u9644\u4EF6\uFF1A${names}${attachments.length > 3 ? ` \u7B49 ${attachments.length} \u4E2A` : ""}]`;
  }
  return "";
}
function lastMessagePreview(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const raw = extractMessageText(list[i]).replace(/[`#>*_\-\[\]]+/g, " ").replace(/\s+/g, " ").trim();
    if (raw) return raw.slice(0, 120);
  }
  return "";
}
async function pathExists(target) {
  if (!target) return false;
  try {
    await fs6.access(target);
    return true;
  } catch {
    return false;
  }
}
function createDesktopRemoteRelayHandlers(deps) {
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
    broadcastInboxChanged
  } = deps;
  const readLocalImage = deps.readLocalImageForModel ?? (async () => ({ ok: false, error: "\u672A\u6CE8\u5165\u56FE\u7247\u5B89\u5168\u91CD\u7F16\u7801\u80FD\u529B" }));
  const resolveContextLimit = deps.resolveModelContextLimit ?? (() => 128e3);
  const resolveSessionSettings = deps.settingsForSession ?? settingsForSession;
  const discovered = /* @__PURE__ */ new Map();
  async function modelsFor(settings, session, caller, discover = false) {
    const policy = getPolicy(caller);
    const base = remoteModels(settings, session, policy);
    const profile = base.discoveryProfile;
    if (!profile) return base;
    const key = crypto7.createHash("sha256").update(JSON.stringify([profile.id, profile.endpoint, profile.apiKey])).digest("hex");
    let entry = discovered.get(key);
    if (discover && (!entry || entry.until < Date.now())) {
      const result = await listServerModels(profile).catch(() => null);
      if (result?.ok) {
        entry = { until: Date.now() + 3e5, models: result.models.slice(0, 200).map((m) => m.id) };
        if (discovered.size >= 32) discovered.delete(discovered.keys().next().value);
        discovered.set(key, entry);
      }
    }
    return entry && entry.until >= Date.now() ? remoteModels(settings, session, policy, entry.models) : base;
  }
  function collectLivePendingItems(sessionTitleMap, caller) {
    const items = [];
    for (const [sessionId, agentState] of activeAgents.entries()) {
      const wsPath = String(agentState?.workspacePath || "").trim();
      if (caller && (!wsPath || !isPathWithinWorkspaces(wsPath, caller.effective.workspaces))) {
        continue;
      }
      const pendingMeta = agentState?.pendingMeta;
      if (!(pendingMeta instanceof Map)) continue;
      const sessionTitle = sessionTitleMap.get(sessionId) || "\u5F53\u524D\u4EFB\u52A1";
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
            tool: payload.kind ? String(payload.kind) : void 0,
            title: String(payload.title || "\u5F85\u5BA1\u6838\u64CD\u4F5C"),
            details: payload.details ? String(payload.details) : void 0,
            impact: payload.impact ? String(payload.impact) : void 0,
            ...payload.binding ? { binding: payload.binding } : {},
            question: void 0,
            options: void 0,
            createdAt: String(entry.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
            status: "pending"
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
            title: payload.header ? String(payload.header) : "\u52A9\u624B\u63D0\u95EE",
            details: payload.detail ? String(payload.detail) : void 0,
            impact: void 0,
            question: String(payload.question || ""),
            options: Array.isArray(payload.options) ? payload.options.map(String) : [],
            createdAt: String(entry.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
            status: "pending"
          });
        }
      }
    }
    return items;
  }
  function isSessionAllowedForCaller(session, caller) {
    if (!caller) return true;
    const ws = String(session?.workspacePath || "").trim();
    if (!ws) return false;
    return isPathWithinWorkspaces(ws, caller.effective.workspaces);
  }
  const exportStore = createExportApprovalStore();
  const idempotentRequests = /* @__PURE__ */ new Map();
  function getPolicy(caller) {
    return caller?.policy || DEFAULT_PERSONAL_POLICY;
  }
  function formatWatermarkForCaller(caller) {
    if (!caller?.effective.watermarkEnabled) return "";
    return renderWatermarkText(caller.policy.watermarkTemplate, {
      user: caller.userSub || "\u7528\u6237",
      device: caller.deviceName || "\u8BBE\u5907",
      host: caller.hostId.slice(0, 8)
    });
  }
  async function countPendingInboxForCaller(caller) {
    const items = await handlers.listInbox(caller);
    return items.filter((item) => item?.status === "pending").length;
  }
  async function countAllPendingInbox() {
    let count = 0;
    for (const agentState of activeAgents.values()) {
      if (agentState?.pendingMeta instanceof Map) count += agentState.pendingMeta.size;
    }
    try {
      const stored = await ctx.inbox.list();
      if (Array.isArray(stored)) {
        count += stored.filter((item) => item?.status === "pending").length;
      }
    } catch {
    }
    return count;
  }
  function summarizeSession(session, caller) {
    const id = String(session?.id || "");
    const policy = getPolicy(caller);
    const agentState = activeAgents.get(id);
    const pendingMeta = agentState?.pendingMeta instanceof Map ? [...agentState.pendingMeta.values()] : [];
    const pendingApprovalCount = pendingMeta.filter((m) => m?.kind === "approval" || m?.kind === "question").length;
    const { messages: visibleMessages, isMixedSession } = caller ? filterRemoteConversation(session, caller, policy) : { messages: Array.isArray(session?.messages) ? session.messages : [], isMixedSession: false };
    const preview = lastMessagePreview(visibleMessages);
    return {
      id,
      title: caller ? inspectAndFilterOutgoing(String(session?.title || "\u65B0\u4EFB\u52A1"), policy) : String(session?.title || "\u65B0\u4EFB\u52A1"),
      workspacePath: String(session?.workspacePath || ""),
      updatedAt: String(session?.updatedAt || session?.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
      messageCount: visibleMessages.length,
      running: isSessionBusy(id),
      pendingApprovalCount,
      preview: caller ? inspectAndFilterOutgoing(preview, policy) : preview,
      ...isMixedSession ? { isMixedSession: true } : {}
    };
  }
  function formatPreviewAsText(preview) {
    if (typeof preview?.content === "string" && preview.content.trim()) {
      return preview.content;
    }
    if (preview?.previewMode === "spreadsheet-table" && Array.isArray(preview?.rows)) {
      const lines = preview.rows.map((r) => r.join("\uFF1A"));
      return lines.join("\n");
    }
    return String(preview?.reason || "\u8BE5\u6587\u4EF6\u53D7\u300C\u4EC5\u6C47\u603B\u300D\u7B56\u7565\u4FDD\u62A4\uFF0C\u65E0\u6CD5\u63D0\u4F9B\u539F\u59CB\u660E\u7EC6\u3002");
  }
  async function findAuthorizedWorkspaceRoot(resolvedPath, caller) {
    for (const ws of caller.effective.workspaces) {
      const canonicalWs = await fs6.realpath(ws).catch(() => ws);
      if (isPathWithinWorkspaces(resolvedPath, [ws, canonicalWs])) {
        return canonicalWs;
      }
    }
    return void 0;
  }
  async function inspectRemoteFileAccess(resolvedFilePath, caller) {
    if (!caller) return { blocked: false, summaryOnly: false };
    const inboxRoot = path6.join(userDataDir, "remote-inbox-uploads");
    let canonicalInbox = inboxRoot;
    try {
      canonicalInbox = await fs6.realpath(inboxRoot);
    } catch {
    }
    if (isInsideRoot(canonicalInbox, resolvedFilePath)) {
      const level = "internal";
      const classCheck = isClassificationAllowed(level, caller.effective.maxClassification, caller.policy);
      if (!classCheck.ok) {
        return { blocked: true, summaryOnly: false, reason: classCheck.error || "\u9644\u4EF6\u8D44\u6599\u7B49\u7EA7\u8D85\u51FA\u6388\u6743" };
      }
      const isSummaryOnly = Boolean(caller.policy.summaryOnlyClassificationLevels?.includes(level));
      if (!isSummaryOnly) return { blocked: false, summaryOnly: false };
      const stat = await fs6.stat(resolvedFilePath).catch(() => null);
      const preview2 = stat ? await generateSafePreviewFromFile({
        resolvedPath: resolvedFilePath,
        relPath: path6.basename(resolvedFilePath),
        displayName: path6.basename(resolvedFilePath),
        size: stat.size,
        classification: level,
        summaryOnly: true,
        manifest: {},
        caller
      }) : null;
      return { blocked: false, summaryOnly: true, summaryText: preview2 ? formatPreviewAsText(preview2) : void 0 };
    }
    const matchingWs = await findAuthorizedWorkspaceRoot(resolvedFilePath, caller);
    if (!matchingWs) {
      return { blocked: true, summaryOnly: false, reason: "\u65E0\u6743\u8BBF\u95EE\u6388\u6743\u76EE\u5F55\u4E4B\u5916\u7684\u6587\u4EF6" };
    }
    const auth = await authorizeWorkspaceFile({
      workspacePath: matchingWs,
      filePath: resolvedFilePath,
      caller
    });
    if (auth.ok === false) {
      return { blocked: true, summaryOnly: false, reason: auth.error };
    }
    if (!auth.summaryOnly) return { blocked: false, summaryOnly: false };
    const preview = await generateSafePreviewFromFile({
      resolvedPath: auth.resolved,
      relPath: auth.relPath,
      displayName: path6.basename(auth.resolved),
      size: auth.stat.size,
      classification: auth.classification,
      summaryOnly: true,
      manifest: auth.manifest,
      caller
    });
    return { blocked: false, summaryOnly: true, summaryText: formatPreviewAsText(preview) };
  }
  async function sanitizeMessageAttachmentsForRemoteRun(messages, caller) {
    if (!caller) return messages;
    const inboxRoot = path6.join(userDataDir, "remote-inbox-uploads");
    let canonicalInbox = inboxRoot;
    try {
      canonicalInbox = await fs6.realpath(inboxRoot);
    } catch {
    }
    const out = [];
    for (const msg of messages) {
      const atts = Array.isArray(msg?.attachments) ? msg.attachments : [];
      if (atts.length === 0) {
        out.push(msg);
        continue;
      }
      const safeAtts = [];
      const extraNotes = [];
      for (const att of atts) {
        const rawPath = String(att?.path || "").trim();
        if (!rawPath) continue;
        let resolved;
        try {
          resolved = await fs6.realpath(rawPath);
        } catch {
          continue;
        }
        const displayName = String(att?.name || path6.basename(resolved));
        const inInbox = isInsideRoot(canonicalInbox, resolved);
        const matchingWs = !inInbox ? await findAuthorizedWorkspaceRoot(resolved, caller) : void 0;
        if (!inInbox && !matchingWs) {
          extraNotes.push(`[\u53D7\u9650\u9644\u4EF6 ${displayName} \u5DF2\u6309\u5DE5\u4F5C\u533A\u6743\u9650\u62E6\u622A]`);
          continue;
        }
        const access = await inspectRemoteFileAccess(resolved, caller);
        if (access.blocked) {
          extraNotes.push(`[\u53D7\u9650\u9644\u4EF6 ${displayName} \u5DF2\u6309\u5B89\u5168\u7B56\u7565\u62E6\u622A\uFF1A${access.reason || "\u7981\u6B62\u8BBF\u95EE"}]`);
          continue;
        }
        if (access.summaryOnly) {
          extraNotes.push(`[\u9644\u4EF6 ${displayName} \u4EC5\u5141\u8BB8\u6C47\u603B\u6A21\u5F0F]
${access.summaryText || "\u65E0\u6CD5\u5728\u7535\u8111\u7AEF\u81EA\u52A8\u5B89\u5168\u6C47\u603B"}`);
          continue;
        }
        safeAtts.push(att);
      }
      const baseText = typeof msg?.content === "string" ? msg.content : extractMessageText(msg);
      const nextContent = extraNotes.length > 0 ? [baseText, ...extraNotes].filter(Boolean).join("\n\n") : msg.content;
      out.push({
        ...msg,
        content: nextContent,
        ...safeAtts.length > 0 ? { attachments: safeAtts } : { attachments: void 0 }
      });
    }
    return out;
  }
  async function authorizeSessionAttachmentForCaller(sessionId, messageId, attachmentIndex, caller) {
    if (!Number.isInteger(attachmentIndex) || attachmentIndex < 0) {
      return { ok: false, code: "INVALID_ARGUMENT", error: "\u9644\u4EF6\u7D22\u5F15\u65E0\u6548" };
    }
    const target = await readSessionById(sessionId);
    if (!target || !isSessionAllowedForCaller(target, caller)) {
      return { ok: false, code: "WORKSPACE_FORBIDDEN", error: "\u672A\u627E\u5230\u6307\u5B9A\u4F1A\u8BDD\u6216\u65E0\u6743\u8BBF\u95EE" };
    }
    const visibleMessages = caller ? filterRemoteConversation(target, caller, getPolicy(caller)).messages : Array.isArray(target.messages) ? target.messages : [];
    const allMessages = Array.isArray(target.messages) ? target.messages : [];
    const targetIdx = allMessages.findIndex((m, idx) => String(m?.id || `msg-${idx}`) === String(messageId));
    if (targetIdx < 0) return { ok: false, code: "NOT_FOUND", error: "\u672A\u627E\u5230\u6307\u5B9A\u6D88\u606F" };
    const rawMessage = allMessages[targetIdx];
    const messageIsVisible = !caller || visibleMessages.some((m) => m?.id && m.id === rawMessage?.id) || visibleMessages.includes(rawMessage);
    if (!messageIsVisible) {
      return { ok: false, code: "WORKSPACE_FORBIDDEN", error: "\u65E0\u6743\u8BBF\u95EE\u8BE5\u6D88\u606F\u4E2D\u7684\u9644\u4EF6" };
    }
    const attachments = Array.isArray(rawMessage.attachments) ? rawMessage.attachments : [];
    const att = attachments[attachmentIndex];
    if (!att) return { ok: false, code: "NOT_FOUND", error: "\u672A\u627E\u5230\u6307\u5B9A\u9644\u4EF6" };
    const rawFilePath = String(att.path || "").trim();
    if (!rawFilePath) return { ok: false, code: "NOT_FOUND", error: "\u9644\u4EF6\u6587\u4EF6\u8DEF\u5F84\u4E3A\u7A7A" };
    let resolved;
    try {
      resolved = await fs6.realpath(rawFilePath);
    } catch {
      return { ok: false, code: "NOT_FOUND", error: "\u9644\u4EF6\u6587\u4EF6\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u8BFB\u53D6" };
    }
    const stat = await fs6.stat(resolved).catch(() => null);
    if (!stat?.isFile()) return { ok: false, code: "NOT_A_FILE", error: "\u9644\u4EF6\u76EE\u6807\u4E0D\u662F\u6587\u4EF6" };
    const name2 = String(att.name || path6.basename(resolved));
    const mimeType = String(att.mimeType || guessMime(resolved));
    if (!caller) {
      return {
        ok: true,
        filePath: resolved,
        name: name2,
        size: stat.size,
        mimeType,
        att,
        classification: "internal",
        summaryOnly: false,
        manifest: {}
      };
    }
    const inboxRoot = path6.join(userDataDir, "remote-inbox-uploads");
    let canonicalInbox = inboxRoot;
    try {
      canonicalInbox = await fs6.realpath(inboxRoot);
    } catch {
    }
    if (isInsideRoot(canonicalInbox, resolved)) {
      const level = "internal";
      const classCheck = isClassificationAllowed(level, caller.effective.maxClassification, caller.policy);
      if (!classCheck.ok) {
        return { ok: false, code: "CLASSIFICATION_DENIED", error: classCheck.error || "\u9644\u4EF6\u8D44\u6599\u7B49\u7EA7\u8D85\u51FA\u6388\u6743" };
      }
      return {
        ok: true,
        filePath: resolved,
        name: name2,
        size: stat.size,
        mimeType,
        att,
        classification: level,
        summaryOnly: Boolean(caller.policy.summaryOnlyClassificationLevels?.includes(level)),
        manifest: {}
      };
    }
    const matchingWs = await findAuthorizedWorkspaceRoot(resolved, caller);
    if (!matchingWs) {
      return { ok: false, code: "WORKSPACE_FORBIDDEN", error: "\u9644\u4EF6\u4E0D\u5728\u6388\u6743\u5DE5\u4F5C\u533A\u5185\uFF0C\u5DF2\u62D2\u7EDD\u8BBF\u95EE" };
    }
    const auth = await authorizeWorkspaceFile({ workspacePath: matchingWs, filePath: resolved, caller });
    if (auth.ok === false) {
      return { ok: false, code: auth.code, error: auth.error };
    }
    return {
      ok: true,
      filePath: auth.resolved,
      name: name2,
      size: auth.stat.size,
      mimeType,
      att,
      classification: auth.classification,
      summaryOnly: auth.summaryOnly,
      manifest: auth.manifest
    };
  }
  function messageProcess(message, caller) {
    const policy = getPolicy(caller);
    const rows = Array.isArray(message.activities) ? processActivitiesWithCommentary(message) : [];
    function project(items, prefix) {
      return items.map((item, index) => {
        const id = String(item?.id || prefix + index);
        return {
          id,
          kind: String(item?.kind || "activity"),
          title: String(item?.title || ""),
          detail: typeof item?.detail === "string" ? item.detail : void 0,
          status: String(item?.status || "success"),
          commentary: typeof item?.commentary === "string" ? item.commentary : void 0,
          durationMs: Number.isFinite(item?.durationMs) ? item.durationMs : void 0,
          children: Array.isArray(item?.children) ? project(item.children, id + ".") : void 0
        };
      });
    }
    return inspectAndFilterOutgoing({
      reasoning: message.reasoning ? String(message.reasoning) : void 0,
      durationMs: Number.isFinite(message.durationMs) ? message.durationMs : void 0,
      plan: Array.isArray(message.plan) ? message.plan.map((step) => ({ title: String(step?.title || ""), status: String(step?.status || "pending") })) : void 0,
      activities: project(rows, "activity-")
    }, policy);
  }
  async function formatSessionDetail(session, caller) {
    const settings = !caller || caller.effective.actions.sendMessages ? await readSettings().catch(() => null) : null;
    const catalog = settings ? (await modelsFor(settings, session, caller)).catalog : void 0;
    const id = String(session?.id || "");
    const policy = getPolicy(caller);
    const agentState = activeAgents.get(id);
    const pendingMeta = agentState?.pendingMeta instanceof Map ? [...agentState.pendingMeta.values()] : [];
    const pendingApprovals = pendingMeta.filter((m) => m?.kind === "approval").map((m) => inspectAndFilterOutgoing(m.payload, policy));
    const pendingQuestions = pendingMeta.filter((m) => m?.kind === "question").map((m) => inspectAndFilterOutgoing(m.payload, policy));
    const { messages: filteredRawMessages, isMixedSession, filteredCount } = caller ? filterRemoteConversation(session, caller, policy) : { messages: Array.isArray(session?.messages) ? session.messages : [], isMixedSession: false, filteredCount: 0 };
    const allMessages = filteredRawMessages;
    const startIndex = Math.max(0, allMessages.length - 80);
    let remainingProcessBytes = 2 * 1024 * 1024;
    const messages = allMessages.slice(startIndex).map((m, offset) => {
      const msgId = String(m?.id || `msg-${startIndex + offset}`);
      const process2 = messageProcess(m, caller);
      const encoded = JSON.stringify(process2);
      const bytes = Buffer.byteLength(encoded);
      const deferred = bytes > Math.min(remainingProcessBytes, 256 * 1024);
      if (!deferred) remainingProcessBytes -= bytes;
      const changes = Array.isArray(m?.changes) ? m.changes : [];
      const attachments = Array.isArray(m?.attachments) ? m.attachments : [];
      const rawText = extractMessageText(m);
      const safeText = caller ? inspectAndFilterOutgoing(rawText, policy) : rawText;
      return {
        id: msgId,
        role: String(m?.role || "assistant"),
        text: safeText,
        createdAt: String(m?.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
        runId: m?.runId ? String(m.runId) : void 0,
        totalActivities: process2.activities.length,
        ...deferred ? { activities: [], processVersion: crypto7.createHash("sha256").update(encoded).digest("hex") } : process2,
        ...changes.length ? {
          changes: changes.slice(0, 30).map((c) => ({
            path: String(c?.path || ""),
            added: Number(c?.added || 0),
            removed: Number(c?.removed || 0)
          }))
        } : {},
        ...attachments.length ? {
          attachmentNames: attachments.slice(0, 10).map((a) => String(a?.name || "\u9644\u4EF6")),
          attachments: attachments.slice(0, 10).map((a, index) => {
            const name2 = String(a?.name || (a?.path ? path6.basename(String(a.path)) : "\u9644\u4EF6"));
            const mimeType = String(a?.mimeType || (a?.path ? guessMime(String(a.path)) : "application/octet-stream"));
            return {
              id: String(a?.id || `${msgId}-att-${index}`),
              index,
              name: name2,
              mimeType,
              size: Number(a?.size || 0),
              isImage: isAttachmentImage(a)
            };
          })
        } : {}
      };
    });
    return {
      id,
      title: caller ? inspectAndFilterOutgoing(String(session?.title || "\u65B0\u4EFB\u52A1"), policy) : String(session?.title || "\u65B0\u4EFB\u52A1"),
      workspacePath: String(session?.workspacePath || ""),
      updatedAt: String(session?.updatedAt || session?.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
      running: isSessionBusy(id),
      ...agentState?.runId ? { activeRunId: String(agentState.runId) } : {},
      ...isMixedSession ? { isMixedSession: true, filteredMessageCount: filteredCount } : {},
      ...catalog?.choices.length ? { modelCatalog: catalog } : {},
      messages,
      pendingApprovals,
      pendingQuestions
    };
  }
  async function readSessionById(sessionId) {
    if (typeof ctx.sessions?.getAsync === "function") {
      return await ctx.sessions.getAsync(sessionId) ?? null;
    }
    const sessions = await readAllSessions();
    return (Array.isArray(sessions) ? sessions : []).find((s) => String(s?.id) === String(sessionId)) || null;
  }
  async function saveExistingSession(nextSession) {
    if (typeof ctx.sessions?.replace === "function") {
      await ctx.sessions.replace(nextSession);
      return;
    }
    await ctx.sessions.upsert(nextSession);
  }
  const remoteRuns = /* @__PURE__ */ new Map();
  const handlers = {
    observeAgentEvent(runId, event) {
      const run = remoteRuns.get(runId);
      if (!run) return;
      if (event.type === "activity" && event.activity) {
        const item = event.activity;
        if (item.branch) run.activities = appendBranchActivity(run.activities, item).list;
        else run.activities.push(item);
      } else if (event.type === "activity-update") {
        run.activities = patchActivityTree(run.activities, event.id, event.status, event.detail, event.durationMs, event.commentary);
      } else if (event.type === "plan-update") {
        run.plan = event.steps;
      } else if (event.type === "assistant-reasoning") {
        run.reasoning = event.text;
      } else if (event.type === "context-compacted") {
        run.activities.push({
          id: crypto7.randomUUID(),
          kind: "commentary",
          status: "success",
          title: "\u4E0A\u4E0B\u6587\u5DF2\u538B\u7F29",
          detail: event.summary || "\u4E0A\u4E0B\u6587\u5DF2\u538B\u7F29\uFF0C\u5DF2\u4FDD\u7559\u7EE7\u7EED\u4EFB\u52A1\u6240\u9700\u7684\u5185\u5BB9\u3002"
        });
      }
    },
    async readProcess(sessionId, messageId, version, offset, caller) {
      const target = await readSessionById(sessionId);
      if (!target || !isSessionAllowedForCaller(target, caller)) throw new Error("\u672A\u627E\u5230\u6307\u5B9A\u4F1A\u8BDD\u6216\u65E0\u6743\u8BBF\u95EE");
      const visible = filterRemoteConversation(target, caller, getPolicy(caller)).messages;
      const message = visible.find((m, index) => String(m?.id || "msg-" + index) === messageId);
      if (!message) throw new Error("\u672A\u627E\u5230\u6307\u5B9A\u6D88\u606F\u6216\u65E0\u6743\u8BBF\u95EE");
      const bytes = Buffer.from(JSON.stringify(messageProcess(message, caller)));
      if (crypto7.createHash("sha256").update(bytes).digest("hex") !== version) {
        throw new Error("\u5904\u7406\u8FC7\u7A0B\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5");
      }
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length) throw new Error("\u65E0\u6548\u7684\u8BFB\u53D6\u4F4D\u7F6E");
      const chunk = bytes.subarray(offset, offset + 512 * 1024);
      return { chunk: chunk.toString("base64"), totalBytes: bytes.length };
    },
    resolveSessionScope: async (sessionId) => {
      const target = await readSessionById(sessionId).catch(() => null);
      if (!target) return null;
      return { workspacePath: String(target.workspacePath || "").trim() };
    },
    countPendingInboxForCaller,
    sanitizeOutgoingEvent: (event, data, caller) => {
      if (event === "agent.event") {
        const evWs = data?.event?.workspacePath ? String(data.event.workspacePath).trim() : "";
        if (evWs && !isPathWithinWorkspaces(evWs, caller.effective.workspaces)) {
          return null;
        }
        return inspectAndFilterOutgoing(data, caller.policy);
      }
      if (event === "sessions.updated") {
        return inspectAndFilterOutgoing(data, caller.policy);
      }
      return data;
    },
    async getHostInfo(caller) {
      const [settings, rawSessions, pinned, rawActiveId] = await Promise.all([
        readSettings().catch(() => ({})),
        readAllSessions().catch(() => []),
        readPinnedWorkspaces().catch(() => []),
        Promise.resolve(ctx.sessions.getActiveId?.()).catch(() => "")
      ]);
      const sessions = (Array.isArray(rawSessions) ? rawSessions : []).filter((s) => s?.archived !== true && isSessionAllowedForCaller(s, caller));
      const wsMap = /* @__PURE__ */ new Map();
      for (const p of pinned) {
        const clean = String(p || "").trim();
        if (!clean || wsMap.has(clean)) continue;
        if (caller && !isPathWithinWorkspaces(clean, caller.effective.workspaces)) continue;
        wsMap.set(clean, { path: clean, name: path6.basename(clean) || clean, pinned: true, sessionCount: 0, latestAt: "" });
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
            name: path6.basename(clean) || clean,
            pinned: false,
            sessionCount: 1,
            latestAt: updatedAt
          });
        }
      }
      const candidates = [...wsMap.values()].sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.latestAt.localeCompare(a.latestAt);
      });
      const checks = await Promise.all(candidates.slice(0, 50).map(async (ws) => ({
        ws,
        exists: await pathExists(ws.path)
      })));
      const workspaces = checks.filter((item) => item.exists).slice(0, 40).map(({ ws }) => ({
        path: ws.path,
        name: ws.name,
        pinned: ws.pinned,
        sessionCount: ws.sessionCount
      }));
      const runningSessionIds = sessions.map((s) => String(s?.id || "")).filter((id) => id && isSessionBusy(id));
      const allowedActiveId = typeof rawActiveId === "string" && sessions.some((s) => String(s?.id || "") === rawActiveId) ? rawActiveId : "";
      const policy = getPolicy(caller);
      const effectiveApproval = clampRemoteApprovalMode(String(settings?.approvalMode || "interactive"), policy);
      return {
        hostId: String(ctx.remoteRelay?.getState?.()?.hostId || ""),
        hostName: String(settings?.remoteRelay?.hostName || "").trim() || os3.hostname() || "DYWorker \u684C\u9762\u7AEF",
        platform: process.platform,
        appVersion,
        model: String(settings?.model || ""),
        approvalMode: caller ? effectiveApproval : String(settings?.approvalMode || "reviewer"),
        workspaces,
        activeSessionId: allowedActiveId,
        runningSessionIds,
        security: {
          managementMode: caller?.mode || "personal",
          ...policy.managed ? { orgName: policy.orgName, policyVersion: policy.policyVersion } : {},
          allowDownloadOriginal: Boolean(caller?.effective.allowDownloadOriginal),
          allowShareOrExport: Boolean(caller?.effective.allowShareOrExport),
          allowCopyPreview: Boolean(caller?.effective.allowCopyPreview),
          watermarkEnabled: Boolean(caller?.effective.watermarkEnabled),
          ...caller?.effective.watermarkEnabled ? { watermarkText: formatWatermarkForCaller(caller) } : {},
          requireReauthForSensitive: Boolean(caller?.effective.requireReauthForSensitive),
          deviceTrust: caller?.grant.deviceTrust || "personal-phone",
          needsScopeUpgrade: false,
          approvalAuthorityTrusted: Boolean(policy.approvalAuthority?.trusted)
        }
      };
    },
    async listSessions(caller) {
      const sessions = await readAllSessions();
      return (Array.isArray(sessions) ? sessions : []).filter((s) => s?.archived !== true && isSessionAllowedForCaller(s, caller)).sort((a, b) => String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || ""))).slice(0, 80).map((s) => summarizeSession(s, caller));
    },
    async listSessionModels(sessionId, caller) {
      if (caller && !caller.effective.actions.viewSessions) throw new Error("\u65E0\u6743\u8BFB\u53D6\u4F1A\u8BDD\u6A21\u578B");
      const target = await readSessionById(sessionId);
      if (!target || !isSessionAllowedForCaller(target, caller)) throw new Error("\u672A\u627E\u5230\u6307\u5B9A\u4F1A\u8BDD\u6216\u65E0\u6743\u8BBF\u95EE");
      return (await modelsFor(await readSettings(), target, caller, true)).catalog;
    },
    async getSession(sessionId, caller) {
      const target = await readSessionById(sessionId);
      if (!target) return null;
      if (!isSessionAllowedForCaller(target, caller)) return null;
      return formatSessionDetail(target, caller);
    },
    async createSession({ workspacePath, title }, caller) {
      const cleanWs = String(workspacePath).trim();
      if (caller && !isPathWithinWorkspaces(cleanWs, caller.effective.workspaces)) {
        throw Object.assign(new Error("\u65E0\u6743\u5728\u8BE5\u5DE5\u4F5C\u533A\u521B\u5EFA\u4F1A\u8BDD"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const session = {
        id: crypto7.randomUUID(),
        title: title?.trim() || "\u65B0\u4EFB\u52A1",
        workspacePath: cleanWs,
        createdAt: now,
        updatedAt: now,
        messages: []
      };
      await ctx.sessions.upsert(session);
      broadcastSessionsUpdated(session.id);
      ctx.remoteRelay?.notifySessionsUpdated(session.id);
      return formatSessionDetail(session, caller);
    },
    async forkSafeSession({ sessionId, title }, caller) {
      const target = await readSessionById(sessionId);
      if (!target || !isSessionAllowedForCaller(target, caller)) {
        throw Object.assign(new Error("\u672A\u627E\u5230\u6307\u5B9A\u4F1A\u8BDD\u6216\u65E0\u6743\u8BBF\u95EE"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const nextSession = buildSafeForkSessionData(target, caller, getPolicy(caller), title);
      await ctx.sessions.upsert(nextSession);
      broadcastSessionsUpdated(nextSession.id);
      ctx.remoteRelay?.notifySessionsUpdated(nextSession.id);
      return formatSessionDetail(nextSession, caller);
    },
    async sendAgentPrompt({ sessionId, prompt, clientRequestId, modelChoice, attachments = [] }, caller) {
      await ctx.sessions.flush?.().catch(() => {
      });
      let session = await readSessionById(sessionId);
      if (!session) throw new Error("\u672A\u627E\u5230\u6307\u5B9A\u4F1A\u8BDD");
      if (!isSessionAllowedForCaller(session, caller)) {
        throw Object.assign(new Error("\u65E0\u6743\u5411\u8BE5\u5DE5\u4F5C\u533A\u7684\u4F1A\u8BDD\u53D1\u9001\u6D88\u606F"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const cleanReqId = String(clientRequestId || "").trim();
      const idemKey = cleanReqId ? `${caller?.deviceId || "local"}:${sessionId}:${cleanReqId}` : "";
      if (idemKey) {
        const hit = idempotentRequests.get(idemKey);
        if (hit) {
          return { ok: true, runId: hit.runId, deduplicated: true };
        }
      }
      const baseSettings = await readSettings();
      if (modelChoice !== void 0) {
        const models = await modelsFor(baseSettings, session, caller);
        session = { ...session, modelSelection: models.resolve(modelChoice) };
      }
      const sessionSettings = resolveSessionSettings(baseSettings || {}, session);
      const policy = getPolicy(caller);
      if (caller) {
        const endpointCheck = validateRemoteModelEndpoint(String(sessionSettings?.endpoint || ""), policy);
        if (!endpointCheck.ok) {
          throw Object.assign(new Error(endpointCheck.error || "\u6A21\u578B\u7AEF\u70B9\u672A\u83B7\u6279\u51C6"), { code: "MODEL_ENDPOINT_FORBIDDEN" });
        }
      }
      if (isSessionBusy(sessionId)) {
        throw new Error("\u8BE5\u4EFB\u52A1\u6B63\u5728\u7535\u8111\u7AEF\u6267\u884C\uFF0C\u8BF7\u7B49\u5F85\u5B8C\u6210\u6216\u5148\u70B9\u51FB\u505C\u6B62");
      }
      const runId = crypto7.randomUUID();
      const savedAttachments = [];
      if (attachments.length > 0) {
        if (caller && !caller.effective.actions.uploadAttachments) {
          throw Object.assign(new Error("\u5F53\u524D\u8BBE\u5907\u672A\u88AB\u5141\u8BB8\u4E0A\u4F20\u9644\u4EF6"), { code: "PERMISSION_DENIED" });
        }
        let totalBytes = 0;
        const rejectedReasons = [];
        for (const att of attachments.slice(0, 5)) {
          const data = Buffer.from(String(att.dataBase64 || ""), "base64");
          const check = validateMobileUploadAttachment({
            name: String(att.name || "attachment"),
            mimeType: String(att.mimeType || ""),
            data
          });
          if (check.ok === false) {
            rejectedReasons.push(check.error);
            continue;
          }
          totalBytes += data.length;
          if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
            rejectedReasons.push("\u9644\u4EF6\u603B\u5927\u5C0F\u8D85\u8FC7 8MB \u4E0A\u9650");
            break;
          }
          const fullPath = await saveUploadToInboxArea({
            userDataDir,
            sessionId,
            runId,
            safeName: check.safeName,
            data
          });
          const mimeType = String(att.mimeType || guessMime(fullPath));
          const isImage = mimeType.startsWith("image/");
          const isVoice = mimeType.startsWith("audio/") || path6.extname(fullPath).toLowerCase() === ".silk";
          savedAttachments.push({
            id: crypto7.randomUUID(),
            name: check.safeName,
            path: fullPath,
            size: data.length,
            mimeType,
            isImage,
            isVoice,
            kind: isImage ? "image" : "file"
          });
        }
        if (savedAttachments.length === 0 && !prompt) {
          throw new Error(rejectedReasons[0] || "\u9644\u4EF6\u65E0\u6548\u6216\u8D85\u8FC7 8MB \u5927\u5C0F\u4E0A\u9650\uFF0C\u672A\u80FD\u53D1\u9001");
        }
      }
      if (idemKey) {
        idempotentRequests.set(idemKey, { runId, createdAt: Date.now() });
        if (idempotentRequests.size > 500) {
          const cutoff = Date.now() - 36e5;
          for (const [k, v] of idempotentRequests) {
            if (v.createdAt < cutoff) idempotentRequests.delete(k);
          }
        }
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const userMessage = {
        id: crypto7.randomUUID(),
        role: "user",
        content: prompt,
        workspacePath: session.workspacePath,
        createdAt: now,
        runId,
        ...savedAttachments.length ? { attachments: savedAttachments } : {}
      };
      const prevMessages = Array.isArray(session.messages) ? session.messages : [];
      const nextTitle = (!session.title || session.title === "\u65B0\u4EFB\u52A1") && prompt ? prompt.slice(0, 18) : session.title;
      const filteredPrev = caller ? filterRemoteConversation({ ...session, messages: prevMessages }, caller, policy) : { messages: prevMessages, isMixedSession: false, filteredCount: 0 };
      const sanitizedPrevMessages = caller ? await sanitizeMessageAttachmentsForRemoteRun(filteredPrev.messages, caller) : prevMessages;
      const remoteMessages = [...sanitizedPrevMessages, userMessage];
      session = {
        ...session,
        title: nextTitle,
        updatedAt: now,
        messages: [...prevMessages, userMessage]
      };
      await saveExistingSession(session);
      await ctx.sessions.flush?.().catch(() => {
      });
      if (modelChoice !== void 0) broadcastSessionsUpdated(sessionId);
      else broadcastSessionsUpdated({ sessionId, userMessage, title: session.title });
      ctx.remoteRelay?.notifySessionsUpdated(sessionId);
      const win = getMainWindow();
      const sender = win && !win.isDestroyed() ? win.webContents : null;
      const remoteApprovalMode = clampRemoteApprovalMode(String(sessionSettings?.approvalMode || "interactive"), policy);
      const allowedWorkspaces = caller?.effective.workspaces || [session.workspacePath];
      const remoteToolGuard = createRemoteToolGuard({
        workspacePath: session.workspacePath,
        allowedWorkspaces,
        policy,
        inspectFileAccess: caller ? (resolvedPath) => inspectRemoteFileAccess(resolvedPath, caller) : void 0
      });
      const formatRemoteApprovalAction = (action, info) => ({
        ...inspectAndFilterOutgoing(action, policy),
        binding: createApprovalBinding({
          actionId: String(action?.id || info.runId),
          sessionId: info.sessionId,
          operationKind: String(action?.kind || "tool"),
          targetPath: action?.targetPath ? String(action.targetPath) : void 0,
          contentHash: action?.contentHash ? String(action.contentHash) : void 0,
          diffPreview: action?.diffPreview ? String(action.diffPreview) : void 0,
          recoveryPath: action?.recoveryPath ? String(action.recoveryPath) : void 0
        })
      });
      remoteRuns.set(runId, { activities: [] });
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
            overrides: sessionSettings?.contextLimitOverrides
          }),
          workingContext: filteredPrev.isMixedSession ? "" : session.workingContext,
          goal: filteredPrev.isMixedSession ? "" : session.goal,
          messages: remoteMessages,
          approvalMode: remoteApprovalMode,
          creationMode: false
        }
      }).then(async (res) => {
        if (res?.ok === false) {
          const reason = inspectAndFilterOutgoing(String(res.error || "\u7535\u8111\u7AEF\u4EFB\u52A1\u542F\u52A8\u5931\u8D25"), policy);
          console.warn("[remote-relay] executeAgentRun failed:", reason);
          ctx.remoteRelay?.emitAgentEvent(sessionId, runId, {
            type: "agent-finished",
            result: { status: "error", finalText: "", reason }
          });
          broadcastSessionsUpdated(sessionId);
          ctx.remoteRelay?.notifySessionsUpdated(sessionId);
          return;
        }
        if (res?.ok && res?.result) {
          const current = await readSessionById(sessionId).catch(() => null) || session;
          const msgs = Array.isArray(current.messages) ? current.messages : [];
          const hasAssistantForRun = msgs.some((m) => m?.role === "assistant" && String(m?.runId || "") === runId);
          let replyText = String(res.result.finalText || "");
          if (!replyText && Array.isArray(res.result.dshTurns) && res.result.dshTurns.length > 0) {
            const lastTurn = res.result.dshTurns[res.result.dshTurns.length - 1];
            const replies = Array.isArray(lastTurn?.replies) ? lastTurn.replies : [];
            replyText = replies.map((r) => String(r?.text || "")).filter(Boolean).join("\n\n");
          }
          if (!replyText && res.result.reason) {
            replyText = String(res.result.reason);
          }
          if (!hasAssistantForRun && replyText) {
            const assistantMsg = {
              id: crypto7.randomUUID(),
              role: "assistant",
              content: replyText,
              workspacePath: session.workspacePath,
              createdAt: (/* @__PURE__ */ new Date()).toISOString(),
              runId,
              taskStatus: res.result.status,
              ...remoteRuns.get(runId),
              ...res.result.plan?.length ? { plan: res.result.plan } : {},
              ...res.result.changes ? { changes: res.result.changes } : {}
            };
            await saveExistingSession({
              ...current,
              updatedAt: assistantMsg.createdAt,
              messages: [...msgs, assistantMsg]
            });
            await ctx.sessions.flush?.().catch(() => {
            });
          }
          broadcastSessionsUpdated(sessionId);
          ctx.remoteRelay?.notifySessionsUpdated(sessionId);
        }
      }).catch((err) => {
        const reason = inspectAndFilterOutgoing(err instanceof Error ? err.message : String(err), policy);
        console.warn("[remote-relay] executeAgentRun threw:", reason);
        ctx.remoteRelay?.emitAgentEvent(sessionId, runId, {
          type: "agent-finished",
          result: { status: "error", finalText: "", reason }
        });
      }).finally(() => remoteRuns.delete(runId));
      return { ok: true, runId };
    },
    async cancelAgent({ sessionId, runId }, caller) {
      const target = await readSessionById(sessionId);
      if (caller && (!target || !isSessionAllowedForCaller(target, caller))) {
        throw Object.assign(new Error("\u65E0\u6743\u505C\u6B62\u8BE5\u5DE5\u4F5C\u533A\u7684\u4EFB\u52A1"), { code: "WORKSPACE_FORBIDDEN" });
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
    async resolveApproval({ sessionId, actionId, approved, expectedContentHash }, caller) {
      const target = await readSessionById(sessionId);
      if (caller && (!target || !isSessionAllowedForCaller(target, caller))) {
        throw Object.assign(new Error("\u65E0\u6743\u5904\u7406\u8BE5\u5DE5\u4F5C\u533A\u7684\u5BA1\u6279"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const agentState = activeAgents.get(sessionId);
      const resolve = agentState?.pending?.get(actionId);
      const meta = agentState?.pendingMeta?.get(actionId);
      if (!resolve) {
        return { ok: false, confirmed: false, error: "\u8BE5\u5BA1\u6279\u5DF2\u5904\u7406\u6216\u5DF2\u5931\u6548" };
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
      const confirmedAt = (/* @__PURE__ */ new Date()).toISOString();
      const event = { type: "approval-withdrawn", actionId, confirmedAt };
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send("agent:event", {
          sessionId,
          runId: agentState.runId,
          ...agentState.remoteRun ? { remoteRun: true } : {},
          event
        });
      }
      ctx.remoteRelay?.emitAgentEvent(sessionId, agentState.runId, event);
      ctx.remoteRelay?.notifyInboxUpdated(await countAllPendingInbox());
      return { ok: true, confirmed: true, confirmedAt, actionId, approved: Boolean(approved) };
    },
    async resolveQuestion({ sessionId, requestId, answer }, caller) {
      const target = await readSessionById(sessionId);
      if (caller && (!target || !isSessionAllowedForCaller(target, caller))) {
        throw Object.assign(new Error("\u65E0\u6743\u56DE\u7B54\u8BE5\u5DE5\u4F5C\u533A\u7684\u63D0\u95EE"), { code: "WORKSPACE_FORBIDDEN" });
      }
      const agentState = activeAgents.get(sessionId);
      const key = `q:${requestId}`;
      const resolve = agentState?.pending?.get(key);
      if (!resolve) return { ok: false, confirmed: false, error: "\u8BE5\u63D0\u95EE\u5DF2\u5904\u7406\u6216\u5DF2\u5931\u6548" };
      agentState.pending.delete(key);
      agentState.pendingMeta?.delete?.(key);
      resolve({ ok: true, answer: String(answer || "") });
      const confirmedAt = (/* @__PURE__ */ new Date()).toISOString();
      const event = { type: "question-withdrawn", requestId, confirmedAt };
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send("agent:event", {
          sessionId,
          runId: agentState.runId,
          ...agentState.remoteRun ? { remoteRun: true } : {},
          event
        });
      }
      ctx.remoteRelay?.emitAgentEvent(sessionId, agentState.runId, event);
      ctx.remoteRelay?.notifyInboxUpdated(await countAllPendingInbox());
      return { ok: true, confirmed: true, confirmedAt, requestId };
    },
    async listInbox(caller) {
      const policy = getPolicy(caller);
      const [sessions, storedItems] = await Promise.all([
        readAllSessions().catch(() => []),
        ctx.inbox.list().catch(() => [])
      ]);
      const allowedSessionIds = /* @__PURE__ */ new Set();
      const sessionTitleMap = /* @__PURE__ */ new Map();
      for (const s of Array.isArray(sessions) ? sessions : []) {
        if (!s?.id) continue;
        if (!isSessionAllowedForCaller(s, caller)) continue;
        allowedSessionIds.add(String(s.id));
        sessionTitleMap.set(String(s.id), inspectAndFilterOutgoing(String(s.title || "\u672A\u547D\u540D\u4EFB\u52A1"), policy));
      }
      const liveItems = collectLivePendingItems(sessionTitleMap, caller);
      const normalizedStored = (Array.isArray(storedItems) ? storedItems : []).filter((item) => !caller || item?.sessionId && allowedSessionIds.has(String(item.sessionId))).map((item) => inspectAndFilterOutgoing({
        ...item,
        source: "inbox",
        sessionTitle: item?.sessionId ? sessionTitleMap.get(String(item.sessionId)) : void 0
      }, policy));
      return [...liveItems, ...normalizedStored];
    },
    async resolveInbox({ id, approved, answer, expectedContentHash }, caller) {
      const rawId = String(id || "");
      if (rawId.startsWith("live:approval:")) {
        const rest = rawId.slice("live:approval:".length);
        const sep = rest.indexOf(":");
        if (sep > 0) {
          const sessionId = rest.slice(0, sep);
          const actionId = rest.slice(sep + 1);
          return handlers.resolveApproval({ sessionId, actionId, approved: Boolean(approved), expectedContentHash }, caller);
        }
        return { ok: false, confirmed: false, error: "\u5B9E\u65F6\u5BA1\u6279\u6807\u8BC6\u65E0\u6548" };
      }
      if (rawId.startsWith("live:question:")) {
        const rest = rawId.slice("live:question:".length);
        const sep = rest.indexOf(":");
        if (sep > 0) {
          const sessionId = rest.slice(0, sep);
          const requestId = rest.slice(sep + 1);
          return handlers.resolveQuestion({ sessionId, requestId, answer: String(answer || "") }, caller);
        }
        return { ok: false, confirmed: false, error: "\u5B9E\u65F6\u63D0\u95EE\u6807\u8BC6\u65E0\u6548" };
      }
      if (caller) {
        const list = await ctx.inbox.list().catch(() => []);
        const targetItem = (Array.isArray(list) ? list : []).find((x) => String(x?.id) === rawId);
        if (!targetItem) return { ok: false, confirmed: false, error: "\u672A\u627E\u5230\u5BF9\u5E94\u5F85\u5904\u7406\u9879" };
        const session = targetItem.sessionId ? await readSessionById(String(targetItem.sessionId)) : null;
        if (!session || !isSessionAllowedForCaller(session, caller)) {
          throw Object.assign(new Error("\u65E0\u6743\u5904\u7406\u8BE5\u5F85\u529E\u4E8B\u9879"), { code: "WORKSPACE_FORBIDDEN" });
        }
      }
      const item = await ctx.inbox.resolve(rawId, {
        ...approved !== void 0 ? { approved: Boolean(approved) } : {},
        ...answer !== void 0 ? { answer: String(answer) } : {}
      });
      broadcastInboxChanged();
      return { ok: Boolean(item), confirmed: Boolean(item), ...item ? { item } : {} };
    },
    async listWorkspaceFiles({ workspacePath, relativePath = "" }, caller) {
      const root = await fs6.realpath(workspacePath);
      if (caller) {
        const allowedCanonical = await Promise.all(
          caller.effective.workspaces.map((ws) => fs6.realpath(ws).catch(() => ws))
        );
        if (!isPathWithinWorkspaces(root, allowedCanonical)) {
          throw Object.assign(new Error("\u65E0\u6743\u6D4F\u89C8\u8BE5\u5DE5\u4F5C\u533A"), { code: "WORKSPACE_FORBIDDEN" });
        }
      }
      const candidate = path6.resolve(root, relativePath || ".");
      const resolved = await fs6.realpath(candidate);
      if (!isInsideRoot(root, resolved)) throw new Error("\u76EE\u5F55\u8D85\u51FA\u5DE5\u4F5C\u533A\u8303\u56F4");
      const manifest = await readClassificationManifest(root);
      const dirents = await fs6.readdir(resolved, { withFileTypes: true });
      const ignored = /* @__PURE__ */ new Set([".git", "node_modules", ".DS_Store", ".dyworker-recovery"]);
      const entries = [];
      for (const entry of dirents) {
        if (ignored.has(entry.name)) continue;
        const full = path6.join(resolved, entry.name);
        const rel = path6.relative(root, full);
        if (isSensitivePathSegment(rel)) continue;
        if (caller && !entry.isDirectory()) {
          const { level } = classifyRelativePath(rel, manifest);
          if (!isClassificationAllowed(level, caller.effective.maxClassification, caller.policy).ok) {
            continue;
          }
        }
        try {
          const stat = await fs6.stat(full);
          entries.push({
            name: entry.name,
            path: rel,
            isDirectory: entry.isDirectory(),
            size: entry.isDirectory() ? 0 : stat.size,
            updatedAt: stat.mtime.toISOString()
          });
        } catch {
        }
        if (entries.length >= 200) break;
      }
      entries.sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-CN", { numeric: true });
      });
      return entries;
    },
    async searchWorkspaceFiles({ workspacePath, query }, caller) {
      const root = await fs6.realpath(workspacePath);
      if (caller) {
        const allowedCanonical = await Promise.all(
          caller.effective.workspaces.map((ws) => fs6.realpath(ws).catch(() => ws))
        );
        if (!isPathWithinWorkspaces(root, allowedCanonical)) {
          throw Object.assign(new Error("\u65E0\u6743\u641C\u7D22\u8BE5\u5DE5\u4F5C\u533A"), { code: "WORKSPACE_FORBIDDEN" });
        }
      }
      const q = String(query || "").trim().toLowerCase();
      if (!q) return handlers.listWorkspaceFiles({ workspacePath, relativePath: "" }, caller);
      const manifest = await readClassificationManifest(root);
      const ignored = /* @__PURE__ */ new Set([".git", "node_modules", ".DS_Store", ".dyworker-recovery"]);
      const results = [];
      async function walk(dir, depth) {
        if (depth > 5 || results.length >= 100) return;
        const dirents = await fs6.readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const entry of dirents) {
          if (results.length >= 100) break;
          if (ignored.has(entry.name)) continue;
          const full = path6.join(dir, entry.name);
          const rel = path6.relative(root, full);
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
            const stat = await fs6.stat(full).catch(() => null);
            if (stat?.isFile()) {
              results.push({
                name: entry.name,
                path: rel,
                isDirectory: false,
                size: stat.size,
                updatedAt: stat.mtime.toISOString()
              });
            }
          }
        }
      }
      await walk(root, 0);
      return results;
    },
    async previewWorkspaceFile(params, caller) {
      const auth = await authorizeWorkspaceFile({
        workspacePath: params.workspacePath,
        filePath: params.filePath,
        caller
      });
      if (auth.ok === false) throw Object.assign(new Error(auth.error), { code: auth.code });
      const preview = await generateSafePreviewFromFile({
        resolvedPath: auth.resolved,
        relPath: auth.relPath,
        displayName: path6.basename(auth.resolved),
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
          const img = await readLocalImage(p, { maxEdge: 1600, targetBytes: 9e5, hardMaxBytes: 3e6 });
          if (img.ok && img.dataUrl) {
            const match = /^data:([^;]+);base64,(.+)$/.exec(img.dataUrl);
            if (match) return { ok: true, mimeType: match[1], dataBase64: match[2] };
          }
          return { ok: false, error: img.error || "\u56FE\u7247\u5B89\u5168\u91CD\u7F16\u7801\u5931\u8D25" };
        }
      });
      const unchanged = await verifyFileUnchanged(auth.resolved, auth.stat);
      if (!unchanged) {
        throw Object.assign(new Error("\u6587\u4EF6\u5728\u751F\u6210\u9884\u89C8\u671F\u95F4\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00"), { code: "FILE_CHANGED_RETRY" });
      }
      return inspectAndFilterOutgoing(preview, getPolicy(caller));
    },
    async readWorkspaceFile({ workspacePath, filePath }, caller) {
      const auth = await authorizeWorkspaceFile({ workspacePath, filePath, caller });
      if (auth.ok === false) throw Object.assign(new Error(auth.error), { code: auth.code });
      const mimeType = guessMime(auth.resolved);
      const ext = path6.extname(auth.resolved).toLowerCase();
      if (auth.summaryOnly) {
        const preview = await generateSafePreviewFromFile({
          resolvedPath: auth.resolved,
          relPath: auth.relPath,
          displayName: path6.basename(auth.resolved),
          size: auth.stat.size,
          classification: auth.classification,
          summaryOnly: true,
          manifest: auth.manifest,
          caller,
          watermarkText: formatWatermarkForCaller(caller)
        });
        if (preview.previewMode === "unsupported") {
          throw Object.assign(new Error(preview.reason || "\u8BE5\u6587\u4EF6\u53D7\u300C\u4EC5\u6C47\u603B\u300D\u7B56\u7565\u4FDD\u62A4\uFF0C\u65E0\u6CD5\u8FD4\u56DE\u539F\u4EF6\u6216\u9884\u89C8\u56FE"), { code: "SUMMARY_ONLY_REQUIRED" });
        }
        const summaryText = inspectAndFilterOutgoing(formatPreviewAsText(preview), getPolicy(caller));
        return {
          path: auth.relPath,
          name: path6.basename(auth.resolved),
          size: Buffer.byteLength(summaryText, "utf8"),
          mimeType: "text/plain",
          isBinary: false,
          previewOnly: true,
          summaryOnly: true,
          contentText: summaryText
        };
      }
      const canDownloadOriginal = Boolean(caller?.effective.allowDownloadOriginal);
      if (!canDownloadOriginal) {
        if ([".pdf", ".docx", ".xlsx", ".pptx", ".doc", ".xls", ".ppt"].includes(ext) || mimeType === "application/pdf" || mimeType.includes("officedocument")) {
          throw Object.assign(
            new Error("\u9ED8\u8BA4\u4E0D\u63D0\u4F9B\u539F\u4EF6\u4E0B\u8F7D\uFF0C\u8BF7\u5347\u7EA7\u624B\u673A\u7AEF\u4F7F\u7528\u5B89\u5168\u5206\u9875\u9884\u89C8\uFF0C\u6216\u5728\u7535\u8111\u7AEF\u67E5\u770B\u539F\u4EF6"),
            { code: "ORIGINAL_DOWNLOAD_DISABLED" }
          );
        }
        if (mimeType.startsWith("image/") && mimeType !== "image/svg+xml") {
          const img = await readLocalImage(auth.resolved, { maxEdge: 1600, targetBytes: 9e5, hardMaxBytes: 3e6 });
          if (img.ok && img.dataUrl) {
            const match = /^data:([^;]+);base64,(.+)$/.exec(img.dataUrl);
            if (match) {
              return {
                path: auth.relPath,
                name: path6.basename(auth.resolved),
                size: Buffer.byteLength(match[2], "base64"),
                mimeType: match[1],
                isBinary: true,
                previewOnly: true,
                dataBase64: match[2]
              };
            }
          }
          throw Object.assign(new Error("\u9ED8\u8BA4\u4E0D\u4F20\u8F93\u539F\u56FE\uFF0C\u4E14\u5B89\u5168\u9884\u89C8\u56FE\u751F\u6210\u5931\u8D25"), { code: "ORIGINAL_DOWNLOAD_DISABLED" });
        }
        if (auth.stat.size > MAX_REMOTE_FILE_BYTES) {
          throw new Error("\u6587\u4EF6\u8D85\u8FC7\u9884\u89C8\u4E0A\u9650");
        }
        const buffer2 = await fs6.readFile(auth.resolved);
        const unchanged = await verifyFileUnchanged(auth.resolved, auth.stat);
        if (!unchanged) throw Object.assign(new Error("\u6587\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5"), { code: "FILE_CHANGED_RETRY" });
        if (buffer2.subarray(0, 8192).includes(0)) {
          throw Object.assign(new Error("\u9ED8\u8BA4\u4E0D\u4F20\u8F93\u4E8C\u8FDB\u5236\u539F\u4EF6"), { code: "ORIGINAL_DOWNLOAD_DISABLED" });
        }
        let text = buffer2.toString("utf8");
        if (ext === ".html" || ext === ".htm" || ext === ".xhtml" || ext === ".svg") {
          text = sanitizeStaticHtmlForPreview(text);
        }
        const filteredText = caller ? inspectAndFilterOutgoing(text, caller.policy) : text;
        return {
          path: auth.relPath,
          name: path6.basename(auth.resolved),
          size: Buffer.byteLength(filteredText, "utf8"),
          mimeType,
          isBinary: false,
          previewOnly: true,
          contentText: filteredText
        };
      }
      if (auth.stat.size > MAX_REMOTE_FILE_BYTES) {
        throw new Error("\u6587\u4EF6\u8D85\u8FC7 8MB \u9884\u89C8\u4E0A\u9650");
      }
      const buffer = await fs6.readFile(auth.resolved);
      const isBinary = mimeType.startsWith("image/") && mimeType !== "image/svg+xml" || mimeType === "application/pdf" || mimeType.startsWith("audio/") || mimeType.startsWith("video/") || mimeType.includes("officedocument") || mimeType === "application/msword" || mimeType === "application/vnd.ms-excel" || mimeType === "application/vnd.ms-powerpoint" || buffer.subarray(0, 8192).includes(0);
      return {
        path: auth.relPath,
        name: path6.basename(auth.resolved),
        size: auth.stat.size,
        mimeType,
        isBinary,
        ...isBinary ? { dataBase64: buffer.toString("base64") } : { contentText: buffer.toString("utf8") }
      };
    },
    async previewSessionAttachment({ sessionId, messageId, attachmentIndex, page, sheetIndex, rowOffset, rowLimit, search, thumbnail = false }, caller) {
      const attAuth = await authorizeSessionAttachmentForCaller(sessionId, messageId, attachmentIndex, caller);
      if (attAuth.ok === false) {
        throw Object.assign(new Error(attAuth.error), { code: attAuth.code });
      }
      const preview = await generateSafePreviewFromFile({
        resolvedPath: attAuth.filePath,
        relPath: attAuth.name,
        displayName: attAuth.name,
        size: attAuth.size,
        classification: attAuth.classification,
        summaryOnly: attAuth.summaryOnly,
        manifest: attAuth.manifest,
        caller,
        page,
        sheetIndex,
        rowOffset,
        rowLimit,
        search,
        watermarkText: formatWatermarkForCaller(caller),
        imagePreviewLoader: async (p) => {
          const opts = thumbnail ? { maxEdge: 480, targetBytes: 9e4, hardMaxBytes: 35e4 } : { maxEdge: 1600, targetBytes: 9e5, hardMaxBytes: 3e6 };
          const img = await readLocalImage(p, opts);
          if (img.ok && img.dataUrl) {
            const match = /^data:([^;]+);base64,(.+)$/.exec(img.dataUrl);
            if (match) return { ok: true, mimeType: match[1], dataBase64: match[2] };
          }
          return { ok: false, error: img.error || "\u56FE\u7247\u9884\u89C8\u751F\u6210\u5931\u8D25" };
        }
      });
      return inspectAndFilterOutgoing(preview, getPolicy(caller));
    },
    async readSessionAttachment({ sessionId, messageId, attachmentIndex, thumbnail = true }, caller) {
      const attAuth = await authorizeSessionAttachmentForCaller(sessionId, messageId, attachmentIndex, caller);
      if (attAuth.ok === false) {
        throw Object.assign(new Error(attAuth.error), { code: attAuth.code });
      }
      const { filePath, name: name2, size, mimeType: fallbackMime, att, summaryOnly } = attAuth;
      if (summaryOnly) {
        throw Object.assign(
          new Error("\u8BE5\u9644\u4EF6\u53D7\u300C\u4EC5\u6C47\u603B\u300D\u7B56\u7565\u4FDD\u62A4\uFF0C\u7981\u6B62\u4F20\u8F93\u539F\u4EF6\u3001\u7F29\u7565\u56FE\u6216\u539F\u59CB\u660E\u7EC6\uFF0C\u8BF7\u4F7F\u7528\u5B89\u5168\u6C47\u603B\u9884\u89C8"),
          { code: "SUMMARY_ONLY_REQUIRED" }
        );
      }
      if (isAttachmentImage(att)) {
        const imgOptions = thumbnail ? { maxEdge: 480, targetBytes: 9e4, hardMaxBytes: 35e4 } : { maxEdge: 1600, targetBytes: 9e5, hardMaxBytes: 3e6 };
        const img = await readLocalImage(filePath, imgOptions);
        if (img.ok && img.dataUrl) {
          const match = /^data:([^;]+);base64,(.+)$/.exec(img.dataUrl);
          if (match) {
            const mimeType = match[1];
            const dataBase64 = match[2];
            return {
              name: name2,
              mimeType,
              size: Buffer.byteLength(dataBase64, "base64"),
              dataBase64,
              previewOnly: true
            };
          }
        }
        throw new Error(img.error || "\u56FE\u7247\u5B89\u5168\u9884\u89C8\u751F\u6210\u5931\u8D25\uFF0C\u5DF2\u963B\u6B62\u4F20\u8F93\u539F\u56FE");
      }
      if (!caller?.effective.allowDownloadOriginal) {
        const ext = path6.extname(name2).toLowerCase();
        if ([".pdf", ".docx", ".xlsx", ".pptx", ".doc", ".xls", ".ppt"].includes(ext)) {
          throw Object.assign(
            new Error("\u9ED8\u8BA4\u4E0D\u63D0\u4F9B\u9644\u4EF6\u539F\u4EF6\u4E0B\u8F7D\uFF0C\u8BF7\u5347\u7EA7\u624B\u673A\u7AEF\u4F7F\u7528\u5B89\u5168\u5206\u9875\u9884\u89C8"),
            { code: "ORIGINAL_DOWNLOAD_DISABLED" }
          );
        }
      }
      if (size > MAX_REMOTE_FILE_BYTES) {
        throw new Error("\u6587\u4EF6\u8D85\u8FC7 8MB \u9884\u89C8\u4E0A\u9650");
      }
      const buffer = await fs6.readFile(filePath);
      return {
        name: name2,
        mimeType: fallbackMime,
        size: buffer.length,
        dataBase64: buffer.toString("base64")
      };
    },
    requestFileExport: (params, caller) => {
      if (!caller) throw new Error("\u7F3A\u5C11\u8C03\u7528\u65B9\u8EAB\u4EFD");
      return exportStore.requestExport(params, caller);
    },
    approveFileExport: async (params, caller) => {
      const trusted = Boolean(caller?.policy.approvalAuthority?.trusted && params?.trustedAuthority === true);
      return exportStore.approveExport({
        requestId: String(params?.requestId || ""),
        approved: Boolean(params?.approved),
        approverSub: String(params?.approverSub || caller?.userSub || ""),
        trustedAuthority: trusted
      });
    },
    downloadApprovedExport: (params, caller) => {
      if (!caller) throw new Error("\u7F3A\u5C11\u8C03\u7528\u65B9\u8EAB\u4EFD");
      return exportStore.consumeApprovedExport(params, caller);
    }
  };
  return handlers;
}

// builtin-plugins/dyworker-remote-relay/host/index.mts
var name = "dyworker-remote-relay";
var inject = ["remoteRelayBridge", "connection", "storage", "sessions", "inbox", "scheduler"];
var API_BASE = "/api/dyworker-remote-relay";
var STATE_EVENT_TOPIC = "dyworker-remote-relay:state-changed";
async function readJsonBody(request) {
  try {
    const text = await request.text();
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}
function apply(ctx) {
  const bridge = ctx.remoteRelayBridge;
  const hostDir = String(ctx.storage?.hostDir || bridge.userDataDir || "");
  const stateFile = ctx.storage.resolve(path7.join(hostDir, "remote-relay.json"));
  const auditFile = ctx.storage.resolve(path7.join(hostDir, "remote-security-audit.jsonl"));
  const handlers = createDesktopRemoteRelayHandlers({
    ctx,
    userDataDir: bridge.userDataDir || hostDir,
    appVersion: bridge.appVersion,
    readSettings: bridge.readSettings,
    readAllSessions: bridge.readAllSessions,
    readPinnedWorkspaces: bridge.readPinnedWorkspaces,
    activeAgents: bridge.activeAgents,
    isSessionBusy: bridge.isSessionBusy,
    executeAgentRun: bridge.executeAgentRun,
    getMainWindow: bridge.getMainWindow,
    broadcastSessionsUpdated: bridge.broadcastSessionsUpdated,
    broadcastInboxChanged: bridge.broadcastInboxChanged,
    readLocalImageForModel: bridge.readLocalImageForModel,
    resolveModelContextLimit: bridge.resolveModelContextLimit,
    settingsForSession: bridge.settingsForSession
  });
  const manager = createRemoteRelayManager({
    stateFile,
    auditFile,
    appVersion: bridge.appVersion,
    platform: bridge.platform || process.platform,
    defaultRelayUrl: bridge.defaultRelayUrl,
    secretStorage: bridge.secretStorage,
    allowPlaintextSecretsForTests: bridge.allowPlaintextSecretsForTests,
    WebSocketImpl: bridge.WebSocketImpl,
    managedPolicyFilePath: bridge.managedPolicyFilePath,
    managedPolicyProvider: bridge.managedPolicyProvider,
    trustedPolicyPublicKeyPem: bridge.trustedPolicyPublicKeyPem,
    qrToDataUrl: bridge.qrToDataUrl,
    readSettings: bridge.readSettings,
    onDeviceRevoked: async (deviceId) => {
      const activeAgents = bridge.activeAgents;
      if (activeAgents && typeof activeAgents.entries === "function") {
        for (const [sid, agentState] of activeAgents.entries()) {
          if (agentState?.remoteRun && agentState?.remoteDeviceId === deviceId) {
            agentState.cancelled = true;
            agentState.abortController?.abort?.();
            for (const resolve of agentState.pending?.values?.() || []) resolve(false);
            agentState.pending?.clear?.();
            agentState.pendingMeta?.clear?.();
            await ctx.scheduler?.cancelForSession?.(sid)?.catch?.(() => {
            });
          }
        }
      }
    },
    onStateChanged: (nextState) => {
      ctx.connection.emit(STATE_EVENT_TOPIC, nextState);
    },
    ...handlers
  });
  ctx.provide("remoteRelay", manager);
  ctx.inject(["auth"], (authCtx) => {
    manager.setAuthService(authCtx.auth);
    authCtx.effect(() => () => {
      manager.setAuthService(null);
    });
  });
  const registerRoute = (subPath, method, handler) => {
    ctx.effect(
      () => ctx.connection.fetch.register({
        path: `${API_BASE}${subPath}`,
        methods: [method],
        fetch: async (request) => {
          try {
            return await handler(request);
          } catch (err) {
            return Response.json(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              { status: 500 }
            );
          }
        }
      })
    );
  };
  registerRoute("/state", "GET", () => Response.json(manager.getState()));
  registerRoute("/workspaces", "GET", async () => {
    const state = manager.getState();
    if (state.managementMode === "managed-error") {
      return Response.json({ ok: true, mode: "managed-error", workspaces: [] });
    }
    const [rawPinned, rawSessions] = await Promise.all([
      Promise.resolve(bridge.readPinnedWorkspaces?.()).catch(() => []),
      Promise.resolve(bridge.readAllSessions?.()).catch(() => [])
    ]);
    const pinnedSet = /* @__PURE__ */ new Set();
    for (const p of Array.isArray(rawPinned) ? rawPinned : []) {
      const norm = normalizeWorkspacePath(String(p || ""));
      if (norm) pinnedSet.add(norm);
    }
    const sessionStats = /* @__PURE__ */ new Map();
    for (const s of Array.isArray(rawSessions) ? rawSessions : []) {
      if (!s || s.archived === true) continue;
      const norm = normalizeWorkspacePath(String(s.workspacePath || ""));
      if (!norm) continue;
      const updatedAt = String(s.updatedAt || s.createdAt || "");
      const prev = sessionStats.get(norm);
      if (prev) {
        prev.count += 1;
        if (updatedAt > prev.latestAt) prev.latestAt = updatedAt;
      } else {
        sessionStats.set(norm, { count: 1, latestAt: updatedAt });
      }
    }
    if (state.managementMode === "managed") {
      const allowed = (state.policyCaps?.allowedWorkspaces || []).map((ws) => normalizeWorkspacePath(ws)).filter((ws) => ws && !isBroadSystemWorkspacePath(ws).broad);
      const uniqueAllowed = [...new Set(allowed)];
      const workspaces2 = uniqueAllowed.map((ws) => ({
        path: ws,
        name: path7.basename(ws) || ws,
        pinned: pinnedSet.has(ws),
        sessionCount: sessionStats.get(ws)?.count || 0,
        source: "managed"
      }));
      return Response.json({ ok: true, mode: "managed", workspaces: workspaces2 });
    }
    const candidateMap = /* @__PURE__ */ new Map();
    for (const ws of pinnedSet) {
      if (isBroadSystemWorkspacePath(ws).broad) continue;
      candidateMap.set(ws, {
        path: ws,
        pinned: true,
        sessionCount: sessionStats.get(ws)?.count || 0,
        latestAt: sessionStats.get(ws)?.latestAt || ""
      });
    }
    for (const [ws, stat] of sessionStats.entries()) {
      if (candidateMap.has(ws) || isBroadSystemWorkspacePath(ws).broad) continue;
      candidateMap.set(ws, {
        path: ws,
        pinned: false,
        sessionCount: stat.count,
        latestAt: stat.latestAt
      });
    }
    const sorted = [...candidateMap.values()].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.latestAt.localeCompare(a.latestAt);
    });
    const checked = await Promise.all(
      sorted.slice(0, 80).map(async (item) => {
        try {
          const st = await fs7.stat(item.path);
          return st.isDirectory() ? item : null;
        } catch {
          return null;
        }
      })
    );
    const workspaces = checked.filter((item) => item !== null).slice(0, 50).map((item) => ({
      path: item.path,
      name: path7.basename(item.path) || item.path,
      pinned: item.pinned,
      sessionCount: item.sessionCount,
      source: item.pinned ? "pinned" : "session"
    }));
    return Response.json({ ok: true, mode: "personal", workspaces });
  });
  registerRoute("/config", "POST", async (request) => {
    const payload = await readJsonBody(request);
    const current = await bridge.readSettings().catch(() => ({})) || {};
    const nextRemoteRelay = {
      enabled: payload?.enabled === true,
      relayUrl: String(payload?.relayUrl || "").trim().slice(0, 300),
      hostName: String(payload?.hostName || "").trim().slice(0, 64)
    };
    const updated = { ...current, remoteRelay: nextRemoteRelay };
    await bridge.saveSettings(updated);
    const state = await manager.syncSettings(updated);
    return Response.json(state);
  });
  registerRoute("/pair-code", "POST", async (request) => {
    const body = await readJsonBody(request);
    const state = await manager.createPairCode(body?.preapproved);
    return Response.json({ ok: true, state });
  });
  registerRoute("/pending/approve", "POST", async (request) => {
    const body = await readJsonBody(request);
    const reqId = String(body?.reqId || "").trim();
    if (!reqId) return Response.json({ ok: false, error: "\u7F3A\u5C11\u5F85\u6838\u51C6\u8BF7\u6C42\u6807\u8BC6" }, { status: 400 });
    const state = await manager.approvePendingDevice(reqId, body?.grant || {});
    return Response.json({ ok: true, state });
  });
  registerRoute("/pending/reject", "POST", async (request) => {
    const body = await readJsonBody(request);
    const reqId = String(body?.reqId || "").trim();
    if (!reqId) return Response.json({ ok: false, error: "\u7F3A\u5C11\u5F85\u6838\u51C6\u8BF7\u6C42\u6807\u8BC6" }, { status: 400 });
    const state = await manager.rejectPendingDevice(reqId, body?.reason);
    return Response.json({ ok: true, state });
  });
  registerRoute("/devices/grant", "POST", async (request) => {
    const body = await readJsonBody(request);
    const deviceId = String(body?.deviceId || "").trim();
    if (!deviceId) return Response.json({ ok: false, error: "\u7F3A\u5C11\u8BBE\u5907\u6807\u8BC6" }, { status: 400 });
    const state = await manager.updateDeviceGrant(deviceId, body?.grant || {});
    return Response.json({ ok: true, state });
  });
  registerRoute("/devices/disconnect", "POST", async (request) => {
    const body = await readJsonBody(request);
    const deviceId = String(body?.deviceId || "").trim();
    if (!deviceId) return Response.json({ ok: false, error: "\u7F3A\u5C11\u8BBE\u5907\u6807\u8BC6" }, { status: 400 });
    const state = await manager.disconnectDevice(deviceId, body?.reason);
    return Response.json({ ok: true, state });
  });
  registerRoute("/devices/revoke", "POST", async (request) => {
    const body = await readJsonBody(request);
    const deviceId = String(body?.deviceId || "").trim();
    if (!deviceId) return Response.json({ ok: false, error: "\u7F3A\u5C11\u8BBE\u5907\u6807\u8BC6" }, { status: 400 });
    const state = await manager.revokeDevice(deviceId, body?.reason);
    return Response.json({ ok: true, state });
  });
  ctx.effect(() => () => manager.stop());
  void manager.start().catch(() => {
  });
}
export {
  apply,
  inject,
  name
};
