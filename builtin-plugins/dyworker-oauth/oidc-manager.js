// DYWorker 统一身份认证（OIDC 授权码 + PKCE）。
// 流程：主进程起临时回环 HTTP 服务监听 127.0.0.1:<随机端口>/callback →
// 系统浏览器打开授权页（IdP 未登录自动呈现登录页；已有中心会话则 302 直回）→
// 回调收 code → token 端点换凭证（PKCE verifier）→ JWKS 验签 id_token →
// userinfo 补充资料。凭证由插件存储适配器注入的 read/write/clearCredentials 加密落盘。
// 端点通过发现文档 /.well-known/openid-configuration 获取，字段缺失时按
// /oauth2/authorize|token|userinfo|jwks|logout 逐个兜底（本地开发端点表可能不全）。
//
// 验签用 node:crypto 手写（RS256/ES256），不引入 jose：IdP 算法集受控，
// 且 jose 为纯 ESM 大依赖。注意 ES256 必须传 dsaEncoding: "ieee-p1363"
// （JWS 签名是 raw R||S 64 字节，不是 DER）。
import crypto from "node:crypto";
import http from "node:http";

const DISCOVERY_CACHE_MS = 10 * 60_000;
const JWKS_CACHE_MS = 10 * 60_000;
const DISCOVERY_TIMEOUT_MS = 10_000;
const TOKEN_TIMEOUT_MS = 15_000;
const USERINFO_TIMEOUT_MS = 10_000;
const CALLBACK_TIMEOUT_MS = 5 * 60_000;
const CLOCK_SKEW_S = 60;
// 距过期不足 60s 视为临期，取 token 时先续期；主动续期提前 5 分钟调度
const REFRESH_AHEAD_MS = 60_000;
const REFRESH_SCHEDULE_AHEAD_MS = 5 * 60_000;
const REFRESH_RETRY_MS = 30_000;
export const AUTH_SCOPE = "openid profile phone department";

// refresh_token 被服务端吊销/过期（invalid_grant）：凭证已死，调用方应清本地凭证转未登录
export class InvalidGrantError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidGrantError";
  }
}

// 用户主动取消登录：不是失败，UI 不应弹「登录失败」，状态只回退到未登录
export class LoginCancelledError extends Error {
  constructor(message) {
    super(message);
    this.name = "LoginCancelledError";
  }
}

function base64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

export function randomToken(bytes = 16) {
  return base64url(crypto.randomBytes(bytes));
}

export function generatePkcePair() {
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

// issuer 规范化：去空白与尾斜杠；非 http(s) 抛错（防垃圾值进入 URL 拼接）
export function normalizeIssuer(value) {
  const issuer = String(value || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(issuer)) throw new Error("认证服务地址必须是 HTTP 或 HTTPS URL");
  return issuer;
}

export function buildAuthorizationUrl({ authorizationEndpoint, clientId, redirectUri, state, nonce, challenge }) {
  const url = new URL(authorizationEndpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: AUTH_SCOPE,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

async function readJsonResponse(response, what) {
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`${what}返回了非 JSON 内容（HTTP ${response.status}）`);
  }
  if (!response.ok) {
    const detail = body?.error_description || body?.error || `HTTP ${response.status}`;
    throw new Error(`${what}失败：${detail}`);
  }
  return body;
}

// 发现文档：缓存 10 分钟；拉取失败或字段缺失时按 /oauth2/* 兜底（不直接判死）
async function fetchDiscovery(fetchImpl, issuer, cache) {
  const cached = cache.get(issuer);
  if (cached && Date.now() - cached.fetchedAt < DISCOVERY_CACHE_MS) return cached.doc;
  const fallback = {
    authorization_endpoint: `${issuer}/oauth2/authorize`,
    token_endpoint: `${issuer}/oauth2/token`,
    userinfo_endpoint: `${issuer}/oauth2/userinfo`,
    jwks_uri: `${issuer}/oauth2/jwks`,
    end_session_endpoint: `${issuer}/oauth2/logout`,
  };
  let doc = null;
  try {
    const response = await fetchImpl(`${issuer}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    if (response.ok) doc = await response.json();
  } catch {
    doc = null; // 网络失败也走兜底
  }
  const endpoints = {
    authorizationEndpoint: String(doc?.authorization_endpoint || fallback.authorization_endpoint),
    tokenEndpoint: String(doc?.token_endpoint || fallback.token_endpoint),
    userinfoEndpoint: String(doc?.userinfo_endpoint || fallback.userinfo_endpoint),
    jwksUri: String(doc?.jwks_uri || fallback.jwks_uri),
    revocationEndpoint: doc?.revocation_endpoint ? String(doc.revocation_endpoint) : null,
    // 退出端点允许缺失：没有就只清本地凭证
    endSessionEndpoint: doc?.end_session_endpoint ? String(doc.end_session_endpoint) : null,
    discovered: Boolean(doc),
  };
  cache.set(issuer, { doc: endpoints, fetchedAt: Date.now() });
  return endpoints;
}

async function fetchJwks(fetchImpl, jwksUri, cache, { forceRefresh = false } = {}) {
  const cached = cache.get(jwksUri);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_CACHE_MS) return cached.keys;
  const response = await fetchImpl(jwksUri, { signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) });
  const body = await readJsonResponse(response, "获取签名公钥");
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  if (!keys.length) throw new Error("签名公钥列表为空");
  cache.set(jwksUri, { keys, fetchedAt: Date.now() });
  return keys;
}

// id_token 验签 + claims 校验，返回 payload（sub/name/department/phone 等）。
// nonce 传 null 表示跳过 nonce 校验（refresh 流程颁发的 id_token 无 nonce 语义）。
export async function verifyIdToken(fetchImpl, { jwksUri, idToken, issuer, clientId, nonce, now = () => Date.now(), jwksCache }) {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) throw new Error("id_token 格式无效（应为三段 JWT）");
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    throw new Error("id_token 解析失败（header/payload 不是合法 JSON）");
  }
  // 算法白名单：拒绝 none 与 HS 系列（HS256 会把公钥当 HMAC 密钥用，是经典降级攻击）
  if (header.alg !== "RS256" && header.alg !== "ES256") {
    throw new Error(`不支持的签名算法：${header.alg || "（缺失）"}（仅支持 RS256/ES256）`);
  }
  const cache = jwksCache || new Map();
  let keys = await fetchJwks(fetchImpl, jwksUri, cache);
  const findKey = (list) => list.find((key) =>
    (!header.kid || key.kid === header.kid)
    && (header.alg === "RS256" ? key.kty === "RSA" : key.kty === "EC"));
  let jwk = findKey(keys);
  if (!jwk) {
    // 找不到 kid 可能是密钥轮换，强制刷新一次再匹配
    keys = await fetchJwks(fetchImpl, jwksUri, cache, { forceRefresh: true });
    jwk = findKey(keys);
  }
  if (!jwk) throw new Error(`签名公钥中找不到匹配的密钥（kid=${header.kid || "无"}）`);
  const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
  const signed = Buffer.from(`${encodedHeader}.${encodedPayload}`);
  const signature = Buffer.from(encodedSignature, "base64url");
  const verified = header.alg === "RS256"
    ? crypto.verify("RSA-SHA256", signed, publicKey, signature)
    : crypto.verify("SHA256", signed, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature);
  if (!verified) throw new Error("id_token 签名校验失败");

  const expectedIssuer = normalizeIssuer(issuer);
  const actualIssuer = String(payload.iss || "").replace(/\/+$/, "");
  if (actualIssuer !== expectedIssuer) {
    throw new Error(`id_token 的签发方不匹配：token 中 iss=${actualIssuer || "（缺失）"}，配置的 issuer=${expectedIssuer}（请检查认证服务的 IAM_ISSUER 配置）`);
  }
  const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audience.includes(clientId)) {
    throw new Error(`id_token 的接收方不匹配：aud=${audience.join(",") || "（缺失）"}，client_id=${clientId}`);
  }
  const nowSec = Math.floor(now() / 1000);
  if (!payload.exp || Number(payload.exp) < nowSec - CLOCK_SKEW_S) throw new Error("id_token 已过期");
  if (payload.iat && Number(payload.iat) > nowSec + CLOCK_SKEW_S) throw new Error("id_token 的签发时间在未来");
  if (nonce !== null && payload.nonce !== nonce) throw new Error("id_token 的 nonce 不匹配");
  return payload;
}

async function exchangeCode(fetchImpl, { tokenEndpoint, code, verifier, redirectUri, clientId }) {
  const response = await fetchImpl(tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
    }).toString(),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  const body = await readJsonResponse(response, "换取登录凭证");
  if (!body?.access_token) throw new Error("换取登录凭证失败：响应缺少 access_token");
  return {
    accessToken: String(body.access_token),
    refreshToken: body.refresh_token ? String(body.refresh_token) : "",
    idToken: body.id_token ? String(body.id_token) : "",
    expiresIn: Number(body.expires_in || 3600),
  };
}

async function refreshTokens(fetchImpl, { tokenEndpoint, refreshToken, clientId }) {
  const response = await fetchImpl(tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
    }).toString(),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (response.status === 400 || response.status === 401) {
    const body = await response.json().catch(() => null);
    if (body?.error === "invalid_grant") throw new InvalidGrantError("登录已过期，请重新登录");
    // 配置错误或认证服务异常不能当作刷新凭证已失效，也不能清除本地凭证。
    throw new Error(`刷新登录凭证失败：${body?.error || `HTTP ${response.status}`}`);
  }
  const body = await readJsonResponse(response, "刷新登录凭证");
  if (!body?.access_token) throw new Error("刷新登录凭证失败：响应缺少 access_token");
  return {
    accessToken: String(body.access_token),
    // 服务端可能轮换 refresh_token；不带新值时保留旧的
    refreshToken: body.refresh_token ? String(body.refresh_token) : refreshToken,
    idToken: body.id_token ? String(body.id_token) : "",
    expiresIn: Number(body.expires_in || 3600),
  };
}

// userinfo 是 best-effort：失败不阻塞登录（id_token claims 通常已含姓名/部门/手机）
async function fetchUserinfo(fetchImpl, { userinfoEndpoint, accessToken }) {
  try {
    const response = await fetchImpl(userinfoEndpoint, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(USERINFO_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

// 登录完成/失败时回给浏览器的人文页面
function callbackPage(title, detail) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f7f6f3;color:#3a3d37}
main{text-align:center;max-width:420px;padding:32px}h1{font-size:20px;margin:0 0 8px}p{color:#7b7e76;font-size:14px;line-height:1.7}</style></head>
<body><main><h1>${title}</h1><p>${detail}</p></main><script>setTimeout(() => window.close(), 1500)</script></body></html>`;
}

// 回环回调服务：listen(0) 由内核原子分配端口（不用探测-释放-重绑，消灭竞态）；
// unref 保证绝不拖住进程退出。返回 { port, waitForCallback }，waitForCallback 在
// 收到合法回调 / 授权被拒 / 超时三种结局 settle，且无论成败都会关闭服务。
function startCallbackServer(timeoutMs) {
  return new Promise((resolveListen, rejectListen) => {
    let expectedState = null;
    let settled = false;
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      if (error) {
        // 用户在授权页拒绝/出错
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(callbackPage("登录未完成", "授权被拒绝或取消，可以关闭此页面后重试。"));
        settle(new Error(`授权失败：${url.searchParams.get("error_description") || error}`));
        return;
      }
      if (!code || !state) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(callbackPage("回调参数缺失", "回调缺少 code 或 state 参数。"));
        return;
      }
      if (state !== expectedState) {
        // 陌生 state：可能是 CSRF/登录混淆，不推进流程
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(callbackPage("登录状态校验失败", "state 不匹配，请回到 DYWorker 重新发起登录。"));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(callbackPage("正在完成登录", "登录成功后将自动返回 DYWorker，您可以关闭此页面。"));
      settle(null, { code });
    });
    const timeout = setTimeout(() => settle(new Error("登录超时：浏览器未完成授权")), timeoutMs);
    timeout.unref?.();
    function settle(err, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      server.close();
      if (err) waitReject(err);
      else waitResolve(value);
    }
    let waitResolve;
    let waitReject;
    const waitForCallback = new Promise((res, rej) => {
      waitResolve = res;
      waitReject = rej;
    });
    // 防止 Promise 未捕获告警：调用方一定 await，但超时场景下先挂一个空 catch
    waitForCallback.catch(() => {});
    server.unref();
    server.on("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      resolveListen({
        port: server.address().port,
        setExpectedState: (state) => { expectedState = state; },
        waitForCallback,
        cancel: (reason) => settle(new LoginCancelledError(reason || "登录已取消")),
      });
    });
  });
}

export function createOidcAuthManager({
  fetchImpl = fetch,
  openExternal,
  readCredentials,
  writeCredentials,
  clearCredentials,
  notify = () => {},
  onLoginSuccess = () => {},
  now = () => Date.now(),
  callbackTimeoutMs = CALLBACK_TIMEOUT_MS,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  const discoveryCache = new Map();
  const jwksCache = new Map();
  let loginInFlight = null;
  let callbackServer = null;
  let refreshTimer = null;
  let refreshInFlight = null;
  let credentialGeneration = 0;
  let stopped = false;
  // 内存态凭证：safeStorage 不可用时 writeCredentials 降级 no-op，token 只驻内存
  let memoryCredentials = null;
  let credentialsLoaded = false;
  let credentialStoreQueue = Promise.resolve();
  let persistenceWarning = "";
  let currentState = { status: "logged-out" };

  const publish = (state) => {
    currentState = state;
    notify({ ...state, ...(persistenceWarning ? { persistenceWarning } : {}) });
  };

  const hasValidAccess = (credentials) => Boolean(credentials?.accessToken && credentials.expiresAt > now());

  function publishSession(credentials, lastError) {
    publish({
      status: hasValidAccess(credentials) ? "logged-in" : "renewing",
      user: credentials.user || undefined,
      issuer: credentials.issuer,
      expiresAt: credentials.expiresAt,
      ...(lastError ? { lastError } : {}),
    });
  }

  async function persistCredentials(credentials) {
    memoryCredentials = credentials;
    credentialsLoaded = true;
    try {
      credentialStoreQueue = credentialStoreQueue.catch(() => {}).then(() => writeCredentials(credentials));
      await credentialStoreQueue;
    } catch (error) {
      // safeStorage 不可用等场景：只驻内存，本次运行有效，绝不落明文
      persistenceWarning = "系统安全存储不可用，登录状态仅本次运行有效";
      console.log(`[auth] 凭证落盘失败，仅保留在内存：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function wipeCredentials() {
    credentialGeneration += 1;
    cancelRefreshTimer();
    memoryCredentials = null;
    credentialsLoaded = true;
    try {
      // 等待旧写入结束后再清除，避免登出时被进行中的续期重新写回。
      credentialStoreQueue = credentialStoreQueue.catch(() => {}).then(() => clearCredentials());
      await credentialStoreQueue;
    } catch {
      // 清理失败不阻塞状态切换
    }
  }

  async function loadCredentials() {
    if (credentialsLoaded) return memoryCredentials;
    const generation = credentialGeneration;
    let loaded = null;
    try {
      loaded = await readCredentials();
    } catch {
      // 安全存储尚未就绪（如 app.whenReady() 之前）时不缓存 null，等待就绪后重试读盘。
      return memoryCredentials;
    }
    if (generation !== credentialGeneration || credentialsLoaded) return memoryCredentials;
    memoryCredentials = loaded;
    credentialsLoaded = true;
    return memoryCredentials;
  }

  function cancelRefreshTimer() {
    if (refreshTimer !== null) clearTimeoutImpl(refreshTimer);
    refreshTimer = null;
  }

  function scheduleRefresh(credentials, retry = false) {
    cancelRefreshTimer();
    if (stopped || !credentials?.expiresAt) return;
    const remaining = credentials.expiresAt - now();
    const delay = !credentials.refreshToken ? Math.max(1, remaining) : retry
      ? Math.min(REFRESH_RETRY_MS, remaining > 0 ? remaining : REFRESH_RETRY_MS)
      : Math.max(remaining - REFRESH_SCHEDULE_AHEAD_MS, Math.min(30_000, Math.max(remaining, 1)));
    refreshTimer = setTimeoutImpl(() => {
      refreshTimer = null;
      return silentRefresh().catch((error) => {
        console.log(`[auth] 定时续期失败：${error instanceof Error ? error.message : String(error)}`);
      });
    }, delay);
    refreshTimer.unref?.();
  }

  // 所有入口共享一次续期，避免轮换 refresh_token 时并发使用旧值。
  function silentRefresh() {
    if (refreshInFlight) return refreshInFlight;
    const generation = credentialGeneration;
    const task = performSilentRefresh(generation).catch(async (error) => {
      if (!stopped && generation === credentialGeneration) {
        if (error instanceof InvalidGrantError) {
          await wipeCredentials();
          publish({ status: "logged-out", lastError: error.message });
        } else {
          const credentials = await loadCredentials();
          if (!stopped && generation === credentialGeneration && credentials) {
            publishSession(credentials, "暂时无法续期，正在自动重试。平台查询可能需要等续期成功后再用。");
            scheduleRefresh(credentials, true);
          }
        }
      }
      throw error;
    }).finally(() => { if (refreshInFlight === task) refreshInFlight = null; });
    refreshInFlight = task;
    return task;
  }

  async function performSilentRefresh(generation) {
    const credentials = await loadCredentials();
    if (stopped || generation !== credentialGeneration) throw new Error("登录状态已变更");
    if (!credentials?.refreshToken) throw new InvalidGrantError("登录已过期，请重新登录");
    if (!hasValidAccess(credentials) && currentState.status !== "renewing") publishSession(credentials);
    const issuer = normalizeIssuer(credentials.issuer);
    const endpoints = await fetchDiscovery(fetchImpl, issuer, discoveryCache);
    const tokens = await refreshTokens(fetchImpl, {
      tokenEndpoint: endpoints.tokenEndpoint,
      refreshToken: credentials.refreshToken,
      clientId: credentials.clientId,
    });
    let user = credentials.user;
    // refresh 响应若颁发新 id_token 则验签更新用户资料（无 nonce 语义，传 null 跳过）
    if (tokens.idToken) {
      const payload = await verifyIdToken(fetchImpl, {
        jwksUri: endpoints.jwksUri,
        idToken: tokens.idToken,
        issuer,
        clientId: credentials.clientId,
        nonce: null,
        now,
        jwksCache,
      });
      user = { ...user, ...pickUserClaims(payload) };
    }
    // 资料字段不全（如部门缺失）时，续期顺带 best-effort 补拉 userinfo，免重登即可补全
    if (!user?.department && tokens.accessToken) {
      const userinfo = await fetchUserinfo(fetchImpl, {
        userinfoEndpoint: endpoints.userinfoEndpoint,
        accessToken: tokens.accessToken,
      });
      if (userinfo) user = { ...user, ...pickUserClaims(userinfo) };
    }
    const next = {
      ...credentials,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      idToken: tokens.idToken || credentials.idToken,
      expiresAt: now() + tokens.expiresIn * 1000,
      user,
    };
    if (stopped || generation !== credentialGeneration) throw new Error("登录状态已变更");
    await persistCredentials(next);
    if (stopped || generation !== credentialGeneration) throw new Error("登录状态已变更");
    publish({ status: "logged-in", user, expiresAt: next.expiresAt, issuer });
    scheduleRefresh(next);
    return next;
  }

  return {
    // 恢复、唤醒和回到窗口都使用同一检查入口。
    async init() {
      stopped = false;
      return this.checkSession();
    },

    async checkSession() {
      if (stopped || loginInFlight) return;
      const generation = credentialGeneration;
      const credentials = await loadCredentials();
      if (stopped || loginInFlight || generation !== credentialGeneration) return;
      if (!hasValidAccess(credentials) && !credentials?.refreshToken) {
        if (credentials) await wipeCredentials();
        publish({ status: "logged-out" });
        return;
      }
      publishSession(credentials);
      try {
        if (credentials.refreshToken && (!hasValidAccess(credentials) || credentials.expiresAt - now() < REFRESH_SCHEDULE_AHEAD_MS)) {
          await silentRefresh();
        } else {
          scheduleRefresh(credentials);
        }
      } catch (error) {
        // 续期入口已统一处理状态、失效清理及暂时失败后的重试。
        console.log(`[auth] 登录状态检查失败：${error instanceof Error ? error.message : String(error)}`);
      }
    },

    getState() {
      return { ...currentState, ...(persistenceWarning ? { persistenceWarning } : {}) };
    },

    async startLogin({ issuer, clientId }) {
      if (loginInFlight) return { ok: false, error: "登录已在进行中，请在浏览器完成授权" };
      const normalizedIssuer = normalizeIssuer(issuer);
      const normalizedClientId = String(clientId || "").trim();
      if (!normalizedClientId) return { ok: false, error: "请先在设置-账户中填写 Client ID" };
      credentialGeneration += 1;
      cancelRefreshTimer();
      // 已开始的新登录不复用上一次会话的续期。
      refreshInFlight = null;
      loginInFlight = (async () => {
        try {
          const endpoints = await fetchDiscovery(fetchImpl, normalizedIssuer, discoveryCache);
          const { verifier, challenge } = generatePkcePair();
          const state = randomToken();
          const nonce = randomToken();
          callbackServer = await startCallbackServer(callbackTimeoutMs);
          callbackServer.setExpectedState(state);
          const redirectUri = `http://127.0.0.1:${callbackServer.port}/callback`;
          const authorizationUrl = buildAuthorizationUrl({
            authorizationEndpoint: endpoints.authorizationEndpoint,
            clientId: normalizedClientId,
            redirectUri,
            state,
            nonce,
            challenge,
          });
          publish({ status: "logging-in", issuer: normalizedIssuer });
          await openExternal(authorizationUrl);
          const { code } = await callbackServer.waitForCallback;
          const tokens = await exchangeCode(fetchImpl, {
            tokenEndpoint: endpoints.tokenEndpoint,
            code,
            verifier,
            redirectUri,
            clientId: normalizedClientId,
          });
          if (!tokens.idToken) throw new Error("换取登录凭证失败：响应缺少 id_token");
          const payload = await verifyIdToken(fetchImpl, {
            jwksUri: endpoints.jwksUri,
            idToken: tokens.idToken,
            issuer: normalizedIssuer,
            clientId: normalizedClientId,
            nonce,
            now,
            jwksCache,
          });
          const userinfo = await fetchUserinfo(fetchImpl, {
            userinfoEndpoint: endpoints.userinfoEndpoint,
            accessToken: tokens.accessToken,
          });
          const user = { ...pickUserClaims(payload), ...(userinfo ? pickUserClaims(userinfo) : {}) };
          const credentials = {
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            idToken: tokens.idToken,
            expiresAt: now() + tokens.expiresIn * 1000,
            issuer: normalizedIssuer,
            clientId: normalizedClientId,
            user,
          };
          await persistCredentials(credentials);
          publish({ status: "logged-in", user, expiresAt: credentials.expiresAt, issuer: normalizedIssuer });
          scheduleRefresh(credentials);
          // 仅用户主动登录成功后唤回应用；恢复会话、后台续期不抢焦点。
          // 窗口操作失败不能撤销已经完成的登录。
          try {
            await onLoginSuccess();
          } catch (error) {
            console.log(`[auth] 返回应用失败：${error instanceof Error ? error.message : String(error)}`);
          }
          return { ok: true };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // 主动取消不算失败：不写 lastError（设置页不显示「最近一次登录失败」），只回退状态
          if (error instanceof LoginCancelledError) {
            publish({ status: "logged-out", cancelled: true });
            return { ok: false, cancelled: true, error: message };
          }
          publish({ status: "logged-out", lastError: message });
          return { ok: false, error: message };
        } finally {
          callbackServer = null;
          loginInFlight = null;
        }
      })();
      return loginInFlight;
    },

    // 取消进行中的登录（用户关掉授权页/点取消）：系统浏览器不会通知标签页关闭，
    // 不提供显式取消就只能干等回调超时。立即结束回调服务，流程以「已取消」收尾。
    cancelLogin(reason = "已取消登录") {
      if (!callbackServer) return { ok: false, error: "没有正在进行的登录" };
      callbackServer.cancel(reason);
      return { ok: true };
    },

    // API 鉴权预留：业务接口取有效 access_token 的唯一出口（token 不出主进程）
    async getValidAccessToken() {
      const credentials = await loadCredentials();
      if (!credentials?.accessToken && !credentials?.refreshToken) return { ok: false, requiresLogin: true, error: "尚未登录" };
      const generation = credentialGeneration;
      try {
        const needsRefresh = !hasValidAccess(credentials)
          || (credentials.refreshToken && credentials.expiresAt - now() < REFRESH_AHEAD_MS);
        const valid = refreshInFlight || needsRefresh ? await (refreshInFlight || silentRefresh()) : credentials;
        if (stopped || generation !== credentialGeneration) return { ok: false, requiresLogin: true, error: "登录状态已变更" };
        return { ok: true, accessToken: valid.accessToken, expiresAt: valid.expiresAt };
      } catch (error) {
        if (error instanceof InvalidGrantError) return { ok: false, requiresLogin: true, error: "登录已过期，请重新登录" };
        if (!stopped && generation === credentialGeneration && hasValidAccess(credentials)) {
          return { ok: true, accessToken: credentials.accessToken, expiresAt: credentials.expiresAt };
        }
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, requiresLogin: false, error: `刷新登录凭证失败：${message}` };
      }
    },

    async logout() {
      const credentials = await loadCredentials();
      // 先清本地，再尽力通知 IdP 清浏览器侧 SSO 会话；远端失败不影响本地登出
      await wipeCredentials();
      publish({ status: "logged-out" });
      try {
        if (credentials?.issuer) {
          const issuer = normalizeIssuer(credentials.issuer);
          const endpoints = await fetchDiscovery(fetchImpl, issuer, discoveryCache);
          if (endpoints.revocationEndpoint && credentials.refreshToken) {
            try {
              const response = await fetchImpl(endpoints.revocationEndpoint, {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({ client_id: credentials.clientId, token: credentials.refreshToken,
                  token_type_hint: "refresh_token" }).toString(),
                redirect: "error",
                signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
              });
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
            } catch (error) {
              console.log(`[auth] 撤销续期凭证失败：${error instanceof Error ? error.message : String(error)}`);
            }
          }
          if (endpoints.endSessionEndpoint && openExternal) {
            const url = new URL(endpoints.endSessionEndpoint);
            if (credentials.idToken) url.searchParams.set("id_token_hint", credentials.idToken);
            await openExternal(url.toString());
          }
        }
      } catch (error) {
        console.log(`[auth] 通知认证服务退出失败（本地已登出）：${error instanceof Error ? error.message : String(error)}`);
      }
      return { ok: true };
    },

    shutdown() {
      stopped = true;
      credentialGeneration += 1;
      cancelRefreshTimer();
      callbackServer?.cancel("应用已退出");
    },
  };
}

// 部门字段在各家 IdP 的 claim 命名并不统一（标准无此字段），逐个兜底；
// 有的返回数组或 { name } 对象，统一取字符串名称
const DEPARTMENT_CLAIM_KEYS = [
  "department", "departments", "dept", "deptName", "dept_name", "departmentName",
  "org", "orgName", "org_name", "organization", "organizationName",
  "ou", "unit", "company",
];

const DEPARTMENT_OBJECT_KEYS = [
  "name", "label", "title",
  "deptName", "dept_name", "departmentName", "department_name",
  "orgName", "org_name", "displayName", "display_name", "fullName", "full_name",
  "departments", "dept", "org", "text", "value",
];

function claimText(value, depth = 0) {
  if (depth > 3 || value == null) return "";
  if (Array.isArray(value)) {
    const primary = value.find(
      (item) => item && typeof item === "object" && (item.isPrimary === true || item.is_primary === true || item.primary === true),
    );
    if (primary) {
      const primaryText = claimText(primary, depth + 1);
      if (primaryText) return primaryText;
    }
    for (const item of value) {
      const text = claimText(item, depth + 1);
      if (text) return text;
    }
    return "";
  }
  if (typeof value === "object") {
    for (const key of DEPARTMENT_OBJECT_KEYS) {
      const text = claimText(value[key], depth + 1);
      if (text) return text;
    }
    return "";
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return "";
    if ((trimmed.startsWith("[") && trimmed.endsWith("]")) || (trimmed.startsWith("{") && trimmed.endsWith("}"))) {
      try {
        return claimText(JSON.parse(trimmed), depth + 1);
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }
  return String(value).trim();
}

// 仅输出值的类型/键名形状，不输出明文值，避免日志泄露用户资料
function describeClaimShape(value, depth = 0) {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) {
    if (value.length === 0) return "array(0)";
    return depth < 2 ? `array(${value.length}):${describeClaimShape(value[0], depth + 1)}` : `array(${value.length})`;
  }
  if (typeof value === "object") return `object{${Object.keys(value).join(",") || "(空)"}}`;
  if (typeof value === "string") return `string(${value.trim().length})`;
  return typeof value;
}

// 从 id_token payload / userinfo 中提取展示用用户资料字段
function pickUserClaims(claims) {
  if (!claims || typeof claims !== "object") return {};
  const user = {};
  if (claims.sub) user.sub = String(claims.sub);
  if (claims.name) user.name = String(claims.name);
  for (const key of DEPARTMENT_CLAIM_KEYS) {
    const department = claimText(claims[key]);
    if (department) { user.department = department; break; }
  }
  if (claims.phone_number || claims.phone) user.phone = String(claims.phone_number || claims.phone);
  // 诊断：拿不到部门时记录实际下发的 claim 键及候选键的值形状（不含值，避免泄露资料）
  if (!user.department) {
    const matchedKeys = DEPARTMENT_CLAIM_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(claims, key));
    if (matchedKeys.length > 0) {
      const shapes = matchedKeys.map((key) => `${key}=${describeClaimShape(claims[key])}`).join("; ");
      console.log(`[auth] 部门字段未提取到名称（${shapes}），本次下发的 claims 键：${Object.keys(claims).join(", ") || "(空)"}`);
    } else {
      console.log(`[auth] 未找到部门字段，本次下发的 claims 键：${Object.keys(claims).join(", ") || "(空)"}`);
    }
  }
  return user;
}
