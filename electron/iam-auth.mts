// 桌面端 safety IAM（OIDC / OAuth 2.0 + PKCE S256）登录与凭证管理模块。
// 纯 Node 实现（不 import electron），openExternal 与 safeStorage 由壳层注入，便于 node --test 直测。
// 遵循 safety IAM 规则：
// - 桌面端回环回调使用动态端口 http://127.0.0.1:<port>/callback（RFC 8252 §7.3）
// - refresh_token 每次刷新后立即轮换（rotation），必须单飞串行刷新并立即原子落盘
// - refresh_token 优先经 safeStorage 加密保存，绝不写入普通明文日志或暴露给渲染层
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";

const LOGIN_TIMEOUT_MS = 2 * 60_000;
const REFRESH_BUFFER_SEC = 60;

export interface IamAuthPublicStatus {
  loggedIn: boolean;
  issuer: string;
  clientId: string;
  userSub: string;
  userName: string;
  expiresAt: number;
}

interface PersistedIamAuth {
  issuer: string;
  clientId: string;
  userSub: string;
  userName: string;
  accessToken: string;
  expiresAt: number; // epoch seconds
  refreshToken: string;
  refreshTokenEncrypted: boolean;
}

export function normalizeIamIssuer(raw: unknown): string {
  const value = String(raw || "").trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    const localHttp = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((!localHttp && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
      return "";
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeJwtPayload(jwt: string): any {
  try {
    const part = String(jwt || "").split(".")[1];
    if (!part) return {};
    const str = part.replace(/-/g, "+").replace(/_/g, "/");
    const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
    return JSON.parse(Buffer.from(str + pad, "base64").toString("utf8"));
  } catch {
    return {};
  }
}

function encryptText(plain: string, secretStorage: any): { value: string; encrypted: boolean } {
  if (!plain) return { value: "", encrypted: false };
  try {
    if (secretStorage?.isEncryptionAvailable?.()) {
      const buf = secretStorage.encryptString(plain);
      return { value: Buffer.from(buf).toString("base64"), encrypted: true };
    }
  } catch {}
  return { value: plain, encrypted: false };
}

function decryptText(stored: string, encrypted: boolean, secretStorage: any): string {
  if (!stored) return "";
  if (!encrypted) return stored;
  try {
    if (secretStorage?.isEncryptionAvailable?.()) {
      return String(secretStorage.decryptString(Buffer.from(stored, "base64")) || "");
    }
  } catch {}
  return "";
}

function htmlPage(title: string, message: string, ok = true): string {
  const color = ok ? "#16a34a" : "#dc2626";
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>` +
    `<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f5f6f3;color:#22231f}` +
    `.card{background:#fff;border:1px solid #e2e4de;border-radius:14px;padding:32px 36px;max-width:420px;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.06)}` +
    `h1{font-size:20px;margin:0 0 10px;color:${color}}p{font-size:14px;line-height:1.6;color:#5f635a;margin:0}</style></head>` +
    `<body><div class="card"><h1>${title}</h1><p>${message}</p></div></body></html>`;
}

export function createIamAuthManager(deps: {
  stateFile: string;
  safeStorage?: any;
  openExternal: (url: string) => Promise<any> | void;
  fetchImpl?: typeof fetch;
  onChanged?: (status: IamAuthPublicStatus) => void;
}) {
  const fetchFn = deps.fetchImpl || globalThis.fetch;
  let loaded = false;
  let record: {
    issuer: string;
    clientId: string;
    userSub: string;
    userName: string;
    accessToken: string;
    expiresAt: number;
    refreshToken: string;
  } | null = null;
  let inflightRefresh: Promise<string> | null = null;
  let activeLoginServer: http.Server | null = null;

  async function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    try {
      const raw = await fs.readFile(deps.stateFile, "utf8");
      const parsed: PersistedIamAuth = JSON.parse(raw);
      if (parsed?.issuer && parsed?.clientId) {
        const refreshToken = decryptText(
          String(parsed.refreshToken || ""),
          parsed.refreshTokenEncrypted === true,
          deps.safeStorage,
        );
        record = {
          issuer: normalizeIamIssuer(parsed.issuer),
          clientId: String(parsed.clientId).trim(),
          userSub: String(parsed.userSub || ""),
          userName: String(parsed.userName || ""),
          accessToken: String(parsed.accessToken || ""),
          expiresAt: Number(parsed.expiresAt || 0),
          refreshToken,
        };
      }
    } catch {
      record = null;
    }
  }

  async function persist() {
    await fs.mkdir(path.dirname(deps.stateFile), { recursive: true });
    if (!record) {
      await fs.rm(deps.stateFile, { force: true }).catch(() => {});
      return;
    }
    const enc = encryptText(record.refreshToken, deps.safeStorage);
    const data: PersistedIamAuth = {
      issuer: record.issuer,
      clientId: record.clientId,
      userSub: record.userSub,
      userName: record.userName,
      accessToken: record.accessToken,
      expiresAt: record.expiresAt,
      refreshToken: enc.value,
      refreshTokenEncrypted: enc.encrypted,
    };
    const tmp = `${deps.stateFile}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    await fs.rename(tmp, deps.stateFile);
    await fs.chmod(deps.stateFile, 0o600).catch(() => {});
  }

  function getPublicStatus(): IamAuthPublicStatus {
    const loggedIn = Boolean(record?.issuer && record?.clientId && (record?.refreshToken || (record?.accessToken && record.expiresAt > Math.floor(Date.now() / 1000))));
    return {
      loggedIn,
      issuer: record?.issuer || "",
      clientId: record?.clientId || "",
      userSub: record?.userSub || "",
      userName: record?.userName || "",
      expiresAt: record?.expiresAt || 0,
    };
  }

  function emitChanged() {
    try {
      deps.onChanged?.(getPublicStatus());
    } catch {}
  }

  async function exchangeToken(issuer: string, params: Record<string, string>) {
    const body = new URLSearchParams(params);
    const res = await fetchFn(`${issuer}/oauth2/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || !json?.access_token) {
      throw new Error(String(json?.error_description || json?.error || `换取登录凭证失败（HTTP ${res.status}）`));
    }
    return json;
  }

  async function login({ issuer: rawIssuer, clientId: rawClientId }: { issuer: string; clientId: string }) {
    await ensureLoaded();
    const issuer = normalizeIamIssuer(rawIssuer);
    const clientId = String(rawClientId || "").trim();
    if (!issuer) throw new Error("请先填写有效的 IAM 服务地址（https://...）");
    if (!clientId) throw new Error("请先填写桌面端接入的 Client ID");

    if (activeLoginServer) {
      try { activeLoginServer.close(); } catch {}
      activeLoginServer = null;
    }

    const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
    const codeChallenge = base64UrlEncode(crypto.createHash("sha256").update(codeVerifier).digest());
    const state = base64UrlEncode(crypto.randomBytes(16));

    const server = http.createServer();
    activeLoginServer = server;

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });

    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const redirectUri = `http://127.0.0.1:${port}/callback`;

    const authUrl = new URL(`${issuer}/oauth2/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", "openid profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    const callbackPromise = new Promise<{ code: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        try { server.close(); } catch {}
        if (activeLoginServer === server) activeLoginServer = null;
        reject(new Error("浏览器登录超时（2 分钟），请重试"));
      }, LOGIN_TIMEOUT_MS);
      if (typeof timer.unref === "function") timer.unref();

      server.on("request", (req, res) => {
        const reqUrl = new URL(req.url || "/", redirectUri);
        if (reqUrl.pathname !== "/callback") {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        const err = reqUrl.searchParams.get("error");
        const errDesc = reqUrl.searchParams.get("error_description") || err || "";
        const returnedState = reqUrl.searchParams.get("state") || "";
        const code = reqUrl.searchParams.get("code") || "";

        clearTimeout(timer);
        if (activeLoginServer === server) activeLoginServer = null;

        if (err) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(htmlPage("登录未完成", errDesc, false));
          server.close();
          reject(new Error(`IAM 登录失败：${errDesc}`));
          return;
        }
        if (!code || returnedState !== state) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(htmlPage("登录校验失败", "回调参数无效或状态不匹配，请回到 DYWorker 重试。", false));
          server.close();
          reject(new Error("OAuth 回调 state 校验失败"));
          return;
        }

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(htmlPage("登录成功", "已完成统一账号授权，你可以关闭此页面并返回 DYWorker。", true));
        server.close();
        resolve({ code });
      });
    });

    await deps.openExternal(authUrl.toString());
    const { code } = await callbackPromise;

    const tokenJson = await exchangeToken(issuer, {
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });

    const idClaims = decodeJwtPayload(String(tokenJson.id_token || ""));
    const accessClaims = decodeJwtPayload(String(tokenJson.access_token || ""));
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresIn = Number(tokenJson.expires_in || 300);

    record = {
      issuer,
      clientId,
      userSub: String(idClaims.sub || accessClaims.sub || ""),
      userName: String(idClaims.name || idClaims.preferred_username || idClaims.sub || accessClaims.sub || "已登录用户"),
      accessToken: String(tokenJson.access_token),
      expiresAt: Number(accessClaims.exp || nowSec + expiresIn),
      refreshToken: String(tokenJson.refresh_token || ""),
    };
    await persist();
    emitChanged();
    return getPublicStatus();
  }

  async function getAccessToken({
    issuer: rawIssuer,
    clientId: rawClientId,
    forceRefresh = false,
  }: { issuer?: string; clientId?: string; forceRefresh?: boolean } = {}): Promise<string> {
    await ensureLoaded();
    if (!record) throw new Error("尚未登录统一账号");
    const targetIssuer = rawIssuer ? normalizeIamIssuer(rawIssuer) : record.issuer;
    const targetClientId = rawClientId ? String(rawClientId).trim() : record.clientId;
    if (targetIssuer && record.issuer !== targetIssuer) {
      throw new Error("IAM 服务地址已变更，请重新登录");
    }
    if (targetClientId && record.clientId !== targetClientId) {
      throw new Error("IAM Client ID 已变更，请重新登录");
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (!forceRefresh && record.accessToken && record.expiresAt - nowSec > REFRESH_BUFFER_SEC) {
      return record.accessToken;
    }
    if (!record.refreshToken) {
      throw new Error("登录已过期，请重新登录统一账号");
    }
    if (inflightRefresh) return inflightRefresh;

    inflightRefresh = (async () => {
      try {
        const tokenJson = await exchangeToken(record!.issuer, {
          grant_type: "refresh_token",
          client_id: record!.clientId,
          refresh_token: record!.refreshToken,
        });
        const accessClaims = decodeJwtPayload(String(tokenJson.access_token || ""));
        const now = Math.floor(Date.now() / 1000);
        const expiresIn = Number(tokenJson.expires_in || 300);
        record = {
          ...record!,
          accessToken: String(tokenJson.access_token),
          expiresAt: Number(accessClaims.exp || now + expiresIn),
          // 轮换后的 refresh_token 必须立刻落盘覆盖旧值，避免重放导致凭证族撤销
          ...(tokenJson.refresh_token ? { refreshToken: String(tokenJson.refresh_token) } : {}),
        };
        await persist();
        emitChanged();
        return record.accessToken;
      } catch (err) {
        // 刷新失败时清空无效本地令牌，提示用户重新登录
        record = null;
        await persist();
        emitChanged();
        throw err;
      } finally {
        inflightRefresh = null;
      }
    })();

    return inflightRefresh;
  }

  async function logout() {
    await ensureLoaded();
    const current = record;
    record = null;
    await persist();
    emitChanged();
    if (current?.issuer && current?.refreshToken) {
      const body = new URLSearchParams({
        token: current.refreshToken,
        token_type_hint: "refresh_token",
        client_id: current.clientId,
      });
      await fetchFn(`${current.issuer}/oauth2/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    }
    return getPublicStatus();
  }

  return {
    ensureLoaded,
    login,
    logout,
    getAccessToken,
    getPublicStatus,
    getRecordExp: () => record?.expiresAt || 0,
  };
}
