// 统一身份认证（builtin-plugins/dyworker-oauth/oidc-manager.js）测试：用真实密钥对 + 回环 HTTP mock IdP，
// 覆盖 PKCE、授权 URL、完整登录流程、验签（RS256/ES256/篡改/iss/aud/exp/nonce）、
// 发现文档缓存与兜底、refresh 轮换与失效、登出、并发守卫、取消登录、回调超时、state 不匹配。
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import test from "node:test";
import {
  InvalidGrantError,
  buildAuthorizationUrl,
  createOidcAuthManager,
  generatePkcePair,
  randomToken,
  verifyIdToken,
} from "../builtin-plugins/dyworker-oauth/oidc-manager.js";

const CLIENT_ID = "dyworker";
const base64url = (buf) => Buffer.from(buf).toString("base64url");

function signJwt(privateKey, alg, claims, kid = "test-key") {
  const header = base64url(JSON.stringify({ alg, kid, typ: "JWT" }));
  const payload = base64url(JSON.stringify(claims));
  const signed = Buffer.from(`${header}.${payload}`);
  const signature = alg === "RS256"
    ? crypto.sign("RSA-SHA256", signed, privateKey)
    : crypto.sign("SHA256", signed, { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${header}.${payload}.${base64url(signature)}`;
}

// mock 统一认证服务：发现文档 / 授权（302 回 code）/ 换 token（真验证 PKCE）/
// userinfo / jwks / logout。state 上的计数器供断言用。
async function startMockIdp(t, { algorithm = "RS256", claims = {}, userinfoClaims = {}, omitDiscovery = false } = {}) {
  const pair = algorithm === "RS256"
    ? crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
    : crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "test-key", alg: algorithm, use: "sig" };
  const state = {
    challenges: new Map(), // code → code_challenge（授权时登记，换 token 时验证）
    discoveryHits: 0,
    jwksHits: 0,
    logoutHits: 0,
    revokedRefresh: null,
    refreshCount: 0,
    refreshFails: false,
    lastTokenRequest: null,
  };
  let issuer = "";
  const issueTokens = () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const idToken = signJwt(pair.privateKey, algorithm, {
      iss: issuer,
      aud: CLIENT_ID,
      sub: "u-1001",
      name: "张三",
      department: "研发部",
      phone_number: "13800000000",
      iat: nowSec,
      exp: nowSec + 3600,
      nonce: state.lastNonce,
      ...claims,
    });
    return {
      access_token: `at-${randomToken(8)}`,
      refresh_token: `rt-${randomToken(8)}-r${state.refreshCount}`,
      id_token: idToken,
      expires_in: 3600,
    };
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const json = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/openid-configuration") {
      state.discoveryHits += 1;
      if (omitDiscovery) return json(404, { error: "not_found" });
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/oauth2/authorize`,
        token_endpoint: `${issuer}/oauth2/token`,
        userinfo_endpoint: `${issuer}/oauth2/userinfo`,
        jwks_uri: `${issuer}/oauth2/jwks`,
        revocation_endpoint: `${issuer}/oauth2/revoke`,
        end_session_endpoint: `${issuer}/oauth2/logout`,
      });
    }
    if (url.pathname === "/oauth2/authorize") {
      const code = `code-${randomToken(6)}`;
      state.challenges.set(code, url.searchParams.get("code_challenge"));
      state.lastNonce = url.searchParams.get("nonce");
      res.writeHead(302, {
        location: `${url.searchParams.get("redirect_uri")}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(url.searchParams.get("state") || "")}`,
      });
      return res.end();
    }
    if (url.pathname === "/oauth2/token" && req.method === "POST") {
      const body = new URLSearchParams(await new Promise((resolve) => {
        let data = "";
        req.on("data", (chunk) => { data += chunk; });
        req.on("end", () => resolve(data));
      }));
      state.lastTokenRequest = Object.fromEntries(body);
      if (body.get("grant_type") === "authorization_code") {
        const code = body.get("code") || "";
        const expected = state.challenges.get(code);
        const actual = base64url(crypto.createHash("sha256").update(body.get("code_verifier") || "").digest());
        if (!expected || expected !== actual) return json(400, { error: "invalid_grant", error_description: "PKCE 校验失败" });
        if (body.get("client_id") !== CLIENT_ID) return json(400, { error: "invalid_client" });
        return json(200, issueTokens());
      }
      if (body.get("grant_type") === "refresh_token") {
        if (state.refreshFails) return json(400, { error: "invalid_grant", error_description: "refresh_token 已吊销" });
        state.refreshCount += 1;
        return json(200, issueTokens());
      }
      return json(400, { error: "unsupported_grant_type" });
    }
    if (url.pathname === "/oauth2/userinfo") {
      if (req.headers.authorization?.startsWith("Bearer at-")) {
        return json(200, { sub: "u-1001", name: "张三", department: "研发部", phone_number: "13800000000", ...userinfoClaims });
      }
      return json(401, { error: "invalid_token" });
    }
    if (url.pathname === "/oauth2/jwks") {
      state.jwksHits += 1;
      return json(200, { keys: [jwk] });
    }
    if (url.pathname === "/oauth2/revoke" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      state.revokedRefresh = Object.fromEntries(new URLSearchParams(body));
      return json(200, {});
    }
    if (url.pathname === "/oauth2/logout") {
      state.logoutHits += 1;
      return json(200, { ok: true });
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  issuer = `http://127.0.0.1:${server.address().port}`;
  return { get issuer() { return issuer; }, state, privateKey: pair.privateKey, publicJwk: jwk };
}

// 内存凭证存储（替代 main.mjs 的加密落盘）
function memoryStore() {
  const store = { value: null, clears: 0 };
  return {
    store,
    readCredentials: async () => store.value,
    writeCredentials: async (credentials) => { store.value = credentials; },
    clearCredentials: async () => { store.value = null; store.clears += 1; },
  };
}

// 模拟浏览器：拿到授权 URL 后请求 IdP 并跟随 302 到 App 的回环回调
function browserFollow() {
  return async (url) => {
    const res = await fetch(url, { redirect: "manual" });
    assert.equal(res.status, 302, "授权端点应返回 302");
    const location = res.headers.get("location");
    assert.ok(location, "授权端点应带 Location 头");
    const callbackRes = await fetch(location);
    assert.equal(callbackRes.status, 200, "回调应返回登录完成页");
  };
}

test("PKCE：verifier 43 字符、challenge 为 sha256 的 base64url、两次生成不同", () => {
  const first = generatePkcePair();
  const second = generatePkcePair();
  assert.equal(first.verifier.length, 43);
  assert.equal(first.challenge, base64url(crypto.createHash("sha256").update(first.verifier).digest()));
  assert.notEqual(first.verifier, second.verifier);
  assert.ok(randomToken().length > 10);
});

test("授权 URL：参数齐全且 scope 精确为 openid profile phone department", () => {
  const url = new URL(buildAuthorizationUrl({
    authorizationEndpoint: "http://localhost:8000/oauth2/authorize",
    clientId: CLIENT_ID,
    redirectUri: "http://127.0.0.1:45678/callback",
    state: "s1",
    nonce: "n1",
    challenge: "c1",
  }));
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(url.searchParams.get("redirect_uri"), "http://127.0.0.1:45678/callback");
  assert.equal(url.searchParams.get("scope"), "openid profile phone department");
  assert.equal(url.searchParams.get("state"), "s1");
  assert.equal(url.searchParams.get("nonce"), "n1");
  assert.equal(url.searchParams.get("code_challenge"), "c1");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
});

test("完整登录流程：浏览器授权 → 回调 → 换 token → 验签 → 登录态与凭证落盘", async (t) => {
  const idp = await startMockIdp(t);
  const { store, ...handlers } = memoryStore();
  const notifications = [];
  let returnedToApp = 0;
  const manager = createOidcAuthManager({
    ...handlers,
    openExternal: browserFollow(),
    notify: (state) => notifications.push(state),
    onLoginSuccess: () => {
      assert.equal(manager.getState().status, "logged-in", "返回应用前应已更新登录态");
      assert.ok(store.value?.accessToken, "返回应用前应已保存凭证");
      returnedToApp += 1;
    },
  });
  const result = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(result.ok, true);
  assert.equal(returnedToApp, 1, "主动登录成功后应返回应用一次");
  const state = manager.getState();
  assert.equal(state.status, "logged-in");
  assert.equal(state.user?.name, "张三");
  assert.equal(state.user?.department, "研发部");
  assert.equal(state.user?.phone, "13800000000");
  assert.ok(store.value?.accessToken?.startsWith("at-"), "凭证应已写入");
  assert.ok(store.value?.refreshToken, "应存 refresh_token");
  assert.equal(store.value?.issuer, idp.issuer);
  // mock 侧已真验证 PKCE（verifier 不匹配会 400），到这里说明 PKCE 闭环
  assert.ok(notifications.some((item) => item.status === "logging-in"));
  assert.equal(notifications.at(-1).status, "logged-in");
  // getValidAccessToken 直接返回未过期 token
  const token = await manager.getValidAccessToken();
  assert.equal(token.ok, true);
  assert.ok(token.accessToken.startsWith("at-"));
});

test("部门 claim 兼容：IdP 下发复数 departments 数组时也能提取部门", async (t) => {
  const idp = await startMockIdp(t, {
    claims: { department: undefined, departments: ["审批科"] },
    userinfoClaims: { department: undefined, departments: ["审批科"] },
  });
  const manager = createOidcAuthManager({ ...memoryStore(), openExternal: browserFollow() });
  const result = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(result.ok, true);
  assert.equal(manager.getState().user?.department, "审批科");
});

test("部门 claim 兼容：departments 对象数组支持常见子键、isPrimary 主部门与跳过空项", async (t) => {
  const cases = [
    { departments: [{ dept_name: "综合科" }], expected: "综合科" },
    { departments: [{ departmentName: "法规科" }], expected: "法规科" },
    { departments: [{ name: "挂职组" }, { deptName: "办公室", isPrimary: true }], expected: "办公室" },
    { departments: [{ name: "  " }, { org_name: "应急管理科" }], expected: "应急管理科" },
    { departments: '[{"displayName":"技术研发部"}]', expected: "技术研发部" },
  ];
  for (const item of cases) {
    const idp = await startMockIdp(t, {
      claims: { department: undefined, departments: item.departments },
      userinfoClaims: { department: undefined, departments: item.departments },
    });
    const manager = createOidcAuthManager({ ...memoryStore(), openExternal: browserFollow() });
    const result = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
    assert.equal(result.ok, true);
    assert.equal(manager.getState().user?.department, item.expected);
  }
});

test("部门 claim 兼容：departments 为空数组时正常登录且部门为空", async (t) => {
  const idp = await startMockIdp(t, {
    claims: { department: undefined, departments: [] },
    userinfoClaims: { department: undefined, departments: [] },
  });
  const manager = createOidcAuthManager({ ...memoryStore(), openExternal: browserFollow() });
  const result = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(result.ok, true);
  assert.equal(manager.getState().user?.department, undefined);
});

test("发现文档缓存：两次登录只请求一次 well-known", async (t) => {
  const idp = await startMockIdp(t);
  const manager = createOidcAuthManager({ ...memoryStore(), openExternal: browserFollow() });
  await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(idp.state.discoveryHits, 1);
});

test("发现文档缺失/拉取失败：按 /oauth2/* 兜底端点仍能完成登录", async (t) => {
  const idp = await startMockIdp(t, { omitDiscovery: true });
  const manager = createOidcAuthManager({ ...memoryStore(), openExternal: browserFollow() });
  const result = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(result.ok, true);
  assert.equal(manager.getState().status, "logged-in");
});

test("验签：RS256 与 ES256 都通过", async (t) => {
  for (const algorithm of ["RS256", "ES256"]) {
    const idp = await startMockIdp(t, { algorithm });
    const manager = createOidcAuthManager({ ...memoryStore(), openExternal: browserFollow() });
    const result = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
    assert.equal(result.ok, true, `${algorithm} 登录应成功：${result.error || ""}`);
  }
});

test("验签拒绝：iss 不匹配时报错并同时给出实际与配置值（指向 IAM_ISSUER 配置）", async (t) => {
  const idp = await startMockIdp(t, { claims: {} });
  const nowSec = Math.floor(Date.now() / 1000);
  const badToken = signJwt(idp.privateKey, "RS256", {
    iss: "http://localhost:8000", // IAM_ISSUER 配错场景：与 mock issuer 不一致
    aud: CLIENT_ID,
    sub: "u-1",
    exp: nowSec + 3600,
    nonce: "n",
  });
  await assert.rejects(
    verifyIdToken(fetch, {
      jwksUri: `${idp.issuer}/oauth2/jwks`,
      idToken: badToken,
      issuer: idp.issuer,
      clientId: CLIENT_ID,
      nonce: "n",
    }),
    (error) => {
      assert.match(error.message, /iss=http:\/\/localhost:8000/);
      assert.match(error.message, /IAM_ISSUER/);
      return true;
    },
  );
});

test("验签拒绝：签名被篡改 / aud 错 / 过期 / nonce 错 / 非法算法", async (t) => {
  const idp = await startMockIdp(t);
  const jwksUri = `${idp.issuer}/oauth2/jwks`;
  const nowSec = Math.floor(Date.now() / 1000);
  const base = { iss: idp.issuer, aud: CLIENT_ID, sub: "u-1", exp: nowSec + 3600, nonce: "n" };
  const verify = (idToken, nonce = "n") => verifyIdToken(fetch, { jwksUri, idToken, issuer: idp.issuer, clientId: CLIENT_ID, nonce });

  const good = signJwt(idp.privateKey, "RS256", base);
  const tampered = good.slice(0, -4) + (good.endsWith("AAAA") ? "BBBB" : "AAAA");
  await assert.rejects(verify(tampered), /签名校验失败/);
  await assert.rejects(verify(signJwt(idp.privateKey, "RS256", { ...base, aud: "other-app" })), /接收方不匹配/);
  await assert.rejects(verify(signJwt(idp.privateKey, "RS256", { ...base, exp: nowSec - 3600 })), /已过期/);
  await assert.rejects(verify(good, "wrong-nonce"), /nonce 不匹配/);
  await assert.rejects(verify("abc.def"), /格式无效/);
  await assert.rejects(verify("abc.def.ghi"), /解析失败/);
  // alg=none 必须拒绝
  const noneToken = `${base64url(JSON.stringify({ alg: "none" }))}.${base64url(JSON.stringify(base))}.`;
  await assert.rejects(verify(noneToken), /不支持的签名算法/);
});

test("refresh：临期自动续期并轮换 refresh_token", async (t) => {
  const idp = await startMockIdp(t);
  const { store, ...handlers } = memoryStore();
  // 假时钟：登录后把时间推进到临期（剩 10s < 60s 阈值），触发静默续期
  let fakeNow = Date.now();
  let returnedToApp = 0;
  const manager = createOidcAuthManager({ ...handlers, openExternal: browserFollow(), now: () => fakeNow,
    onLoginSuccess: () => { returnedToApp += 1; },
  });
  t.after(() => manager.shutdown());
  await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(returnedToApp, 1);
  const before = store.value.refreshToken;
  fakeNow += 3590_000;
  const token = await manager.getValidAccessToken();
  assert.equal(token.ok, true);
  assert.equal(idp.state.refreshCount, 1);
  assert.notEqual(store.value.refreshToken, before, "refresh_token 应已轮换");
  assert.ok(store.value.expiresAt > fakeNow + 1000);
  assert.equal(returnedToApp, 1, "后台续期不应再次返回应用");
  await manager.init();
  assert.equal(returnedToApp, 1, "恢复已有会话不应返回应用");
});

test("登录验签失败时不返回应用", async (t) => {
  const idp = await startMockIdp(t, { claims: { nonce: "invalid-nonce" } });
  let returnedToApp = 0;
  const manager = createOidcAuthManager({ ...memoryStore(), openExternal: browserFollow(),
    onLoginSuccess: () => { returnedToApp += 1; },
  });
  t.after(() => manager.shutdown());
  const result = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(result.ok, false);
  assert.match(result.error, /nonce 不匹配/);
  assert.equal(returnedToApp, 0);
});

test("返回应用失败不撤销已完成的登录", async (t) => {
  const idp = await startMockIdp(t);
  const manager = createOidcAuthManager({ ...memoryStore(), openExternal: browserFollow(),
    onLoginSuccess: async () => { throw new Error("窗口操作失败"); },
  });
  t.after(() => manager.shutdown());
  const result = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(result.ok, true);
  assert.equal(manager.getState().status, "logged-in");
});

test("refresh 失效（invalid_grant）：清凭证并转未登录", async (t) => {
  const idp = await startMockIdp(t);
  const { store, ...handlers } = memoryStore();
  const notifications = [];
  let fakeNow = Date.now();
  const manager = createOidcAuthManager({ ...handlers, openExternal: browserFollow(), now: () => fakeNow, notify: (s) => notifications.push(s) });
  const login = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(login.ok, true, `登录应成功：${login.error || ""}`);
  idp.state.refreshFails = true;
  fakeNow += 3590_000; // 推进到临期，强制走 refresh
  const token = await manager.getValidAccessToken();
  assert.equal(token.ok, false);
  assert.match(token.error, /登录已过期/);
  assert.equal(store.value, null, "凭证应被清空");
  assert.equal(manager.getState().status, "logged-out");
});

test("登出：清本地凭证并通知 IdP 退出端点", async (t) => {
  const idp = await startMockIdp(t);
  const { store, ...handlers } = memoryStore();
  // 授权 URL 跟随 302 完成登录；退出端点是 200 JSON，直接请求即可
  const openExternal = async (url) => {
    const res = await fetch(url, { redirect: "manual" });
    const location = res.headers.get("location");
    if (res.status === 302 && location) await fetch(location);
  };
  const manager = createOidcAuthManager({ ...handlers, openExternal });
  const login = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(login.ok, true, `登录应成功：${login.error || ""}`);
  const refreshToken = store.value.refreshToken;
  const result = await manager.logout();
  assert.equal(result.ok, true);
  assert.equal(store.value, null);
  assert.equal(manager.getState().status, "logged-out");
  assert.equal(idp.state.logoutHits, 1, "应调用退出端点（清浏览器侧 SSO 会话）");
  assert.deepEqual(idp.state.revokedRefresh, { client_id: CLIENT_ID, token: refreshToken, token_type_hint: "refresh_token" });
});

test("并发守卫：登录进行中再次发起返回友好错误", async (t) => {
  const idp = await startMockIdp(t);
  let releaseBrowser;
  const browserGate = new Promise((resolve) => { releaseBrowser = resolve; });
  const manager = createOidcAuthManager({
    ...memoryStore(),
    openExternal: async () => { await browserGate; }, // 卡住，模拟用户还没操作
  });
  const first = manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  await new Promise((resolve) => setImmediate(resolve));
  const second = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(second.ok, false);
  assert.match(second.error, /进行中/);
  // 放行第一个登录的 openExternal，让它推进到等待回调，再取消回调服务收尾
  releaseBrowser();
  await new Promise((resolve) => setTimeout(resolve, 50));
  manager.shutdown(); // 取消第一个登录（回调服务被取消，startLogin 以失败收尾）
  const firstResult = await first;
  assert.equal(firstResult.ok, false);
});

test("取消登录：立即结束等待，不算失败（不写 lastError），且可立即重新登录", async (t) => {
  const idp = await startMockIdp(t);
  const notifications = [];
  let returnedToApp = 0;
  let browserBehavior = async () => {}; // 第一次：授权页被用户直接关掉，回调永不发生
  const manager = createOidcAuthManager({
    ...memoryStore(),
    openExternal: (url) => browserBehavior(url),
    notify: (state) => notifications.push(state),
    onLoginSuccess: () => { returnedToApp += 1; },
  });
  assert.equal(manager.cancelLogin().ok, false, "没有进行中的登录时应返回失败");
  const login = manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  await new Promise((resolve) => setTimeout(resolve, 50)); // 等回调服务就绪并进入等待
  const cancelResult = manager.cancelLogin("已取消登录");
  assert.equal(cancelResult.ok, true);
  const result = await login;
  assert.equal(result.ok, false);
  assert.equal(result.cancelled, true);
  assert.equal(returnedToApp, 0, "取消登录不应返回应用");
  assert.match(result.error, /取消/);
  const state = manager.getState();
  assert.equal(state.status, "logged-out");
  assert.equal(state.lastError, undefined, "主动取消不应记为登录失败");
  assert.ok(notifications.some((item) => item.status === "logged-out" && item.cancelled === true), "应推送带 cancelled 标记的状态");
  // 取消后立即可重新登录
  browserBehavior = browserFollow();
  const again = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(again.ok, true, `重新登录应成功：${again.error || ""}`);
  assert.equal(returnedToApp, 1);
});

test("回调超时：浏览器一直不操作，到点自动失败并关服务", async (t) => {
  const idp = await startMockIdp(t);
  const manager = createOidcAuthManager({
    ...memoryStore(),
    openExternal: async () => {}, // 用户从不打开/完成
    callbackTimeoutMs: 120,
  });
  const result = await manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  assert.equal(result.ok, false);
  assert.match(result.error, /超时/);
  assert.equal(manager.getState().status, "logged-out");
});

test("state 不匹配：回调被 400 拒绝，登录流程不推进", async (t) => {
  const idp = await startMockIdp(t);
  let callbackPort = 0;
  const manager = createOidcAuthManager({
    ...memoryStore(),
    openExternal: async (url) => {
      // 从授权 URL 里拿到 redirect_uri 的端口，但故意发错误 state
      const redirect = new URL(url).searchParams.get("redirect_uri");
      callbackPort = Number(new URL(redirect).port);
    },
    callbackTimeoutMs: 3000,
  });
  const login = manager.startLogin({ issuer: idp.issuer, clientId: CLIENT_ID });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(callbackPort > 0, "openExternal 应已收到授权 URL");
  const res = await fetch(`http://127.0.0.1:${callbackPort}/callback?code=x&state=wrong-state`);
  assert.equal(res.status, 400);
  manager.shutdown();
  const result = await login;
  assert.equal(result.ok, false);
});

test("InvalidGrantError 类型导出可用", () => {
  assert.ok(new InvalidGrantError("x") instanceof Error);
});

// 虚拟时间驱动后台定时器，不调用查询入口，覆盖闲置、断网和唤醒情形。
function refreshScenario(t) {
  const { store, ...handlers } = memoryStore();
  let clock = Date.now();
  let sequence = 0;
  const timers = new Map();
  const requests = [];
  const notifications = [];
  const state = { error: null, gate: null, activeToken: 'refresh-0' };
  store.value = {
    issuer: 'https://idp.example', clientId: CLIENT_ID,
    accessToken: 'access-0', refreshToken: state.activeToken,
    expiresAt: clock + 3_600_000, user: { name: '测试用户', department: '测试部门' },
  };
  const manager = createOidcAuthManager({
    ...handlers,
    now: () => clock,
    notify: (value) => notifications.push(value),
    setTimeoutImpl: (callback, delay) => {
      const id = ++sequence;
      timers.set(id, { callback, at: clock + delay });
      return id;
    },
    clearTimeoutImpl: (id) => timers.delete(id),
    fetchImpl: async (url, init) => {
      if (url.endsWith('/.well-known/openid-configuration')) return Response.json({});
      assert.ok(url.endsWith('/oauth2/token'));
      const body = new URLSearchParams(init.body);
      requests.push(body.get('refresh_token'));
      if (state.gate) await state.gate;
      if (state.error === 'network') throw new Error('模拟断网');
      if (state.error) return Response.json({ error: state.error }, { status: state.error === 'invalid_client' ? 401 : 400 });
      if (body.get('refresh_token') !== state.activeToken) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      state.activeToken = `refresh-${requests.length}`;
      return Response.json({ access_token: `access-${requests.length}`, refresh_token: state.activeToken, expires_in: 3600 });
    },
  });
  t.after(() => manager.shutdown());
  return {
    manager, store, timers, state, requests, notifications,
    advance: (ms) => { clock += ms; },
    fire: async () => {
      assert.equal(timers.size, 1, '始终只保留一个续期定时器');
      const [id, timer] = [...timers][0];
      timers.delete(id);
      clock = Math.max(clock, timer.at);
      await timer.callback();
    },
  };
}

test('后台续期：闲置时提前续期并继续安排下一次，不依赖调用技能', async (t) => {
  const s = refreshScenario(t);
  await s.manager.init();
  const before = s.store.value.expiresAt;
  await s.fire();
  assert.equal(s.requests.length, 1);
  assert.equal(s.manager.getState().status, 'logged-in');
  assert.ok(s.store.value.expiresAt > before);
  await s.fire();
  assert.equal(s.requests.length, 2);
  assert.equal(s.timers.size, 1);
});

test('后台续期：服务明确拒绝刷新凭证时立即变为未登录并停止重试', async (t) => {
  const s = refreshScenario(t);
  await s.manager.init();
  s.state.error = 'invalid_grant';
  await s.fire();
  assert.equal(s.manager.getState().status, 'logged-out');
  assert.match(s.manager.getState().lastError, /重新登录/);
  assert.equal(s.store.value, null);
  assert.equal(s.timers.size, 0);
  assert.equal(s.notifications.at(-1).status, 'logged-out');
});

test('后台续期：断网超过凭证期限仍保留账户，恢复网络后自动续期', async (t) => {
  const s = refreshScenario(t);
  await s.manager.init();
  s.state.error = 'network';
  await s.fire();
  assert.equal(s.manager.getState().status, 'logged-in');
  assert.match(s.manager.getState().lastError, /自动重试/);
  assert.equal(s.timers.size, 1);
  s.advance(300_000);
  await s.fire();
  assert.equal(s.manager.getState().status, 'renewing');
  assert.equal(s.manager.getState().user.name, '测试用户');
  assert.ok(s.store.value.refreshToken, '暂时失败不能清除刷新凭证');
  s.state.error = null;
  await s.fire();
  assert.equal(s.manager.getState().status, 'logged-in');
  assert.equal(s.manager.getState().lastError, undefined);
  assert.equal(s.store.clears, 0);
});

test('后台续期：401 invalid_client 不得误删仍可能有效的刷新凭证', async (t) => {
  const s = refreshScenario(t);
  await s.manager.init();
  s.state.error = 'invalid_client';
  await s.fire();
  assert.equal(s.store.clears, 0);
  assert.equal(s.timers.size, 1);
  s.state.error = null;
  await s.fire();
  assert.equal(s.manager.getState().status, 'logged-in');
});

test('会话恢复：已过期的本地凭证不能先通知已登录', async (t) => {
  const s = refreshScenario(t);
  s.advance(7_200_000);
  s.state.error = 'network';
  await s.manager.init();
  assert.equal(s.notifications.some((item) => item.status === 'logged-in'), false);
  assert.equal(s.manager.getState().status, 'renewing');
  assert.equal(s.timers.size, 1);
});

test('唤醒检查：错过定时器后主动续期，不必等调用技能', async (t) => {
  const s = refreshScenario(t);
  await s.manager.init();
  s.advance(7_200_000);
  await s.manager.checkSession();
  assert.equal(s.requests.length, 1);
  assert.equal(s.manager.getState().status, 'logged-in');
  assert.equal(s.timers.size, 1);
});

test('并发续期：后台、唤醒和多个查询共用同一请求，轮换后仍保持登录', async (t) => {
  const s = refreshScenario(t);
  await s.manager.init();
  s.advance(3_600_000);
  let release;
  s.state.gate = new Promise((resolve) => { release = resolve; });
  const background = s.fire();
  const pending = [s.manager.checkSession(), s.manager.getValidAccessToken(), s.manager.getValidAccessToken()];
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.requests.length, 1);
  release();
  const [, first, second] = await Promise.all(pending);
  await background;
  assert.equal(first.ok, true);
  assert.equal(first.accessToken, second.accessToken);
  assert.equal(s.requests.length, 1);
  assert.equal(s.store.clears, 0);
  assert.equal(s.manager.getState().status, 'logged-in');
});

test('退出登录：进行中的后台续期不能重新恢复已退出的账户', async (t) => {
  const s = refreshScenario(t);
  await s.manager.init();
  let release;
  s.state.gate = new Promise((resolve) => { release = resolve; });
  const background = s.fire();
  await new Promise((resolve) => setImmediate(resolve));
  await s.manager.logout();
  release();
  await background;
  assert.equal(s.manager.getState().status, 'logged-out');
  assert.equal(s.store.value, null);
  assert.equal(s.timers.size, 0);
});

test('查询凭证：暂时续期失败应提示重试，不能要求重新登录', async (t) => {
  const s = refreshScenario(t);
  await s.manager.init();
  s.advance(3_600_000);
  s.state.error = 'network';
  const result = await s.manager.getValidAccessToken();
  assert.equal(result.ok, false);
  assert.equal(result.requiresLogin, false);
  assert.equal(s.store.clears, 0);
  s.state.error = null;
  const recovered = await s.manager.getValidAccessToken();
  assert.equal(recovered.ok, true);
  assert.equal(s.manager.getState().status, 'logged-in');
});

test('查询凭证：续期暂时失败时仍可用尚未到期的凭证查询', async (t) => {
  const s = refreshScenario(t);
  await s.manager.init();
  s.advance(3_570_000);
  s.state.error = 'network';
  const result = await s.manager.getValidAccessToken();
  assert.equal(result.ok, true);
  assert.equal(result.accessToken, 'access-0');
  s.advance(30_000);
  const expired = await s.manager.getValidAccessToken();
  assert.equal(expired.ok, false);
  assert.equal(expired.requiresLogin, false);
});

test('退出登录：等待中的凭证保存必须先完成再清除，不能被旧写入覆盖', async (t) => {
  const s = refreshScenario(t);
  await s.manager.init();
  let release;
  let writing;
  const enteredWrite = new Promise((resolve) => { writing = resolve; });
  const writeGate = new Promise((resolve) => { release = resolve; });
  let disk = s.store.value;
  const manager = createOidcAuthManager({
    readCredentials: async () => disk,
    writeCredentials: async (next) => { writing(); await writeGate; disk = next; },
    clearCredentials: async () => { disk = null; },
    fetchImpl: async (url) => url.endsWith('/.well-known/openid-configuration')
      ? Response.json({}) : Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 }),
    now: () => s.store.value.expiresAt,
  });
  t.after(() => manager.shutdown());
  const recovering = manager.init();
  await enteredWrite;
  const logout = manager.logout();
  release();
  await Promise.all([recovering, logout]);
  assert.equal(disk, null);
  assert.equal(manager.getState().status, 'logged-out');
  assert.equal((await manager.getValidAccessToken()).requiresLogin, true);
});
