import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRelayServer } from "../packages/relay/src/relay-server.mjs";
import {
  decryptJson,
  deriveSharedKey,
  encryptJson,
  generateX25519KeyPair,
} from "../builtin-plugins/dyworker-remote-relay/host/remote-e2ee.mts";
import {
  createRemoteRelayManager,
  hashMachineFingerprint,
  normalizeRemoteRelayUrl,
  resolveEffectiveRelayUrl,
  resolveQrRelayUrl,
} from "../builtin-plugins/dyworker-remote-relay/host/remote-relay.mts";
import { createDesktopRemoteRelayHandlers, extractMessageText } from "../builtin-plugins/dyworker-remote-relay/host/remote-relay-desktop.mts";
import { readLocalImageForModel } from "../electron/local-image.mts";

test("normalizeRemoteRelayUrl supports explicit ws/wss/http/https and telemetry fallback", () => {
  assert.equal(
    normalizeRemoteRelayUrl("https://safety.example.com"),
    "wss://safety.example.com/api/v1/dyworker/relay",
  );
  assert.equal(
    normalizeRemoteRelayUrl("ws://127.0.0.1:4320/api/v1/dyworker/relay/"),
    "ws://127.0.0.1:4320/api/v1/dyworker/relay",
  );
  assert.equal(
    normalizeRemoteRelayUrl("", "https://safety.example.com/api/v1/dyworker"),
    "wss://safety.example.com/api/v1/dyworker/relay",
  );
});

test("resolveQrRelayUrl replaces loopback hosts with LAN IPv4 for mobile QR codes", () => {
  const fakeIfaces = {
    lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
    en0: [{ address: "192.168.3.58", family: "IPv4", internal: false }],
    utun0: [{ address: "10.0.0.2", family: "IPv4", internal: false }],
  };
  assert.equal(
    resolveQrRelayUrl("ws://127.0.0.1:4320/api/v1/dyworker/relay", fakeIfaces),
    "ws://192.168.3.58:4320/api/v1/dyworker/relay",
  );
  assert.equal(
    resolveQrRelayUrl("ws://localhost:4320/api/v1/dyworker/relay", fakeIfaces),
    "ws://192.168.3.58:4320/api/v1/dyworker/relay",
  );
  assert.equal(
    resolveQrRelayUrl("wss://safety.example.com/api/v1/dyworker/relay", fakeIfaces),
    "wss://safety.example.com/api/v1/dyworker/relay",
  );
});

test("resolveEffectiveRelayUrl respects priority: custom > auth > telemetry > default > none", () => {
  assert.deepEqual(
    resolveEffectiveRelayUrl({
      relayUrl: "wss://custom.example.com/relay?token=abc",
      authIssuer: "https://auth.example.com",
      telemetryServiceUrl: "https://safety.example.com",
      defaultRelayUrl: "wss://default.example.com/api/v1/dyworker/relay",
    }),
    { url: "wss://custom.example.com/relay?token=abc", source: "custom" },
  );
  assert.deepEqual(
    resolveEffectiveRelayUrl({
      relayUrl: "",
      authIssuer: "https://auth.example.com",
      telemetryServiceUrl: "https://safety.example.com",
      defaultRelayUrl: "wss://default.example.com/api/v1/dyworker/relay",
    }),
    { url: "wss://auth.example.com/api/v1/dyworker/relay", source: "auth" },
  );
  assert.deepEqual(
    resolveEffectiveRelayUrl({
      relayUrl: "",
      telemetryServiceUrl: "https://safety.example.com",
      defaultRelayUrl: "wss://default.example.com/api/v1/dyworker/relay",
    }),
    { url: "wss://safety.example.com/api/v1/dyworker/relay", source: "telemetry" },
  );
  assert.deepEqual(
    resolveEffectiveRelayUrl({
      relayUrl: "",
      telemetryServiceUrl: "",
      defaultRelayUrl: "wss://default.example.com/api/v1/dyworker/relay",
    }),
    { url: "wss://default.example.com/api/v1/dyworker/relay", source: "default" },
  );
  assert.deepEqual(
    resolveEffectiveRelayUrl({ relayUrl: "", telemetryServiceUrl: "", defaultRelayUrl: "" }),
    { url: "", source: "none" },
  );
});

test("Relay enforces pair brute-force lockout, access token, per-IP limits, and rate limits", async () => {
  const relay = createRelayServer({
    host: "127.0.0.1",
    port: 0,
    trustProxy: true,
    accessToken: "secret-relay-token",
    maxConnectionsPerIp: 2,
    maxPairFailuresPerIp: 3,
    pairLockoutMs: 60_000,
    maxMessagesPerSecond: 4,
    logger: { info() {} },
  });
  const info = await relay.listen();

  try {
    // 1. 无令牌应返回 401
    const unauth = await new Promise((resolve) => {
      const ws = new WebSocket(info.wsUrl);
      ws.addEventListener("error", () => resolve("rejected"));
      ws.addEventListener("open", () => {
        ws.close();
        resolve("opened");
      });
    });
    assert.equal(unauth, "rejected");

    // 2. 带正确 ?token= 令牌可连接，且连续 3 次错码触发 PAIR_RATE_LIMITED
    const authedUrl = `${info.wsUrl}?token=secret-relay-token`;
    const ws1 = new WebSocket(authedUrl);
    const msgs1 = [];
    await new Promise((resolve) => ws1.addEventListener("open", resolve));
    ws1.addEventListener("message", (ev) => msgs1.push(JSON.parse(String(ev.data))));

    const waitMsg = async (arr, pred) => {
      const start = Date.now();
      while (Date.now() - start < 2000) {
        const idx = arr.findIndex(pred);
        if (idx >= 0) return arr.splice(idx, 1)[0];
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error("timeout waiting for relay message");
    };

    for (let i = 0; i < 3; i++) {
      ws1.send(JSON.stringify({ type: "pair.claim", code: "BADCOD", deviceId: `d${i}`, devicePublicKey: "abc" }));
      const err = await waitMsg(msgs1, (m) => m.type === "pair.error");
      assert.equal(err.code, "PAIR_CODE_INVALID");
    }
    ws1.send(JSON.stringify({ type: "pair.claim", code: "BADCOD", deviceId: "d4", devicePublicKey: "abc" }));
    const locked = await waitMsg(msgs1, (m) => m.type === "pair.error");
    assert.equal(locked.code, "PAIR_RATE_LIMITED");
    assert.ok(locked.retryAfterSec > 0);

    // 3. 单 IP 超过 maxConnectionsPerIp=2 应拒绝第 3 个连接
    const ws2 = new WebSocket(authedUrl);
    await new Promise((resolve) => ws2.addEventListener("open", resolve));
    const thirdRejected = await new Promise((resolve) => {
      const ws3 = new WebSocket(authedUrl);
      ws3.addEventListener("error", () => resolve(true));
      ws3.addEventListener("open", () => {
        ws3.close();
        resolve(false);
      });
    });
    assert.equal(thirdRejected, true);

    // 4. 单连接消息超速触发 RATE_LIMITED
    for (let i = 0; i < 6; i++) ws2.send(JSON.stringify({ type: "ping" }));
    const msgs2 = [];
    ws2.addEventListener("message", (ev) => msgs2.push(JSON.parse(String(ev.data))));
    ws2.send(JSON.stringify({ type: "ping" }));
    const rateLimited = await waitMsg(msgs2, (m) => m.type === "error" && m.code === "RATE_LIMITED");
    assert.equal(rateLimited.code, "RATE_LIMITED");

    const health = await (await fetch(info.healthUrl)).json();
    assert.equal(health.authEnabled, true);
    assert.ok(health.rejectedConnections >= 2);
    assert.ok(health.pairRateLimitedCount >= 1);

    ws1.close();
    ws2.close();
  } finally {
    await relay.close();
  }
});

test("IAM RS256 JWT mode: Bearer header only, JWKS rotation, auth.refresh, account auto-discovery and cross-account isolation", async () => {
  const crypto = await import("node:crypto");
  const http = await import("node:http");

  const b64u = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const makeRsaKey = (kid) => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
    return { kid, jwk, privateKey };
  };

  let activeKey = makeRsaKey("kid-1");
  let publishedKeys = [activeKey.jwk];
  const jwksServer = http.createServer((req, res) => {
    if (req.url === "/oauth2/jwks") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ keys: publishedKeys }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => jwksServer.listen(0, "127.0.0.1", r));
  const jwksPort = jwksServer.address().port;
  const issuer = `http://127.0.0.1:${jwksPort}`;
  const jwksUrl = `${issuer}/oauth2/jwks`;

  const signJwt = (key, claims) => {
    const header = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid: key.kid }));
    const payload = b64u(JSON.stringify({ iss: issuer, token_use: "access", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, ...claims }));
    const input = `${header}.${payload}`;
    const sig = crypto.sign("RSA-SHA256", Buffer.from(input), key.privateKey);
    return `${input}.${b64u(sig)}`;
  };

  const relay = createRelayServer({
    host: "127.0.0.1",
    port: 0,
    jwksUrl,
    jwtIssuer: issuer,
    jwtAllowedAuds: ["dyw-desktop"],
    logger: { info() {} },
  });
  const info = await relay.listen();

  const waitMsg = async (arr, pred, timeoutMs = 3000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const idx = arr.findIndex(pred);
      if (idx >= 0) return arr.splice(idx, 1)[0];
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("timeout waiting for IAM relay message");
  };

  const openRejects = async (url, headers) =>
    new Promise((resolve) => {
      const ws = headers ? new WebSocket(url, { headers }) : new WebSocket(url);
      ws.addEventListener("error", () => resolve(true));
      ws.addEventListener("open", () => { ws.close(); resolve(false); });
    });

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-iam-relay-"));
  let hostManager;
  let phoneA;
  let phoneB;

  try {
    const tokenA = signJwt(activeKey, { sub: "user-a", aud: "dyw-desktop" });
    const tokenB = signJwt(activeKey, { sub: "user-b", aud: "dyw-desktop" });
    const wrongAudToken = signJwt(activeKey, { sub: "user-a", aud: "other-app" });

    // 1. 无凭证 / ?token= 放在 URL / 错误 aud 都必须被 401 拒绝
    assert.equal(await openRejects(info.wsUrl), true);
    assert.equal(await openRejects(`${info.wsUrl}?token=${tokenA}`), true);
    assert.equal(await openRejects(info.wsUrl, { Authorization: `Bearer ${wrongAudToken}` }), true);

    // 2. 模拟桌面主机通过插件 ctx.auth 契约动态挂载认证服务并连接中继（未填 relayUrl，自动按 auth.issuer 推导）
    let authState = {
      status: "logged-in",
      issuer,
      user: { sub: "user-a", name: "张三" },
      expiresAt: Date.now() + 300_000,
    };
    const authListeners = new Set();
    const externalAuthService = {
      provider: "oidc",
      getState: () => authState,
      getConfig: async () => ({ issuer, clientId: "dyw-desktop" }),
      getValidAccessToken: async () => ({ ok: true, accessToken: tokenA, expiresAt: authState.expiresAt }),
      onChange: (listener) => {
        authListeners.add(listener);
        return () => authListeners.delete(listener);
      },
    };
    const relayPort = new URL(info.wsUrl).port;
    const derivedIssuer = `http://127.0.0.1:${relayPort}`;
    authState.issuer = derivedIssuer;
    hostManager = createRemoteRelayManager({
      stateFile: path.join(tmpDir, "remote-relay.json"),
      appVersion: "0.5.0",
      platform: "darwin",
      readSettings: async () => ({
        remoteRelay: { enabled: true, relayUrl: "", hostName: "张三的 Mac" },
      }),
      getHostInfo: async () => ({ hostId: "h-a", hostName: "张三的 Mac", platform: "darwin", appVersion: "0.5.0", model: "deepseek-flash", approvalMode: "reviewer", workspaces: [] }),
      listSessions: async () => [],
      getSession: async () => null,
      createSession: async () => ({}),
      sendAgentPrompt: async () => ({ ok: true }),
      cancelAgent: async () => ({ ok: true }),
      resolveApproval: async () => ({ ok: true }),
      resolveQuestion: async () => ({ ok: true }),
      listInbox: async () => [],
      resolveInbox: async () => ({ ok: true }),
      listWorkspaceFiles: async () => [],
      readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
    });
    await hostManager.start();
    assert.equal(hostManager.getState().auth, undefined);
    // 模拟 Cordis ctx.inject(["auth"]) 回调挂接插件
    hostManager.setAuthService(externalAuthService);
    for (let i = 0; i < 40 && !hostManager.getState().connected; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(hostManager.getState().connected, true);
    assert.equal(hostManager.getState().relayUrlSource, "auth");
    assert.deepEqual(hostManager.getState().auth, {
      available: true,
      loggedIn: true,
      userSub: "user-a",
      userName: "张三",
    });
    const hostId = hostManager.getState().hostId;

    // 3. 模拟 user-a 的手机连接，自动发现名下主机并免扫码建立 E2EE 通道
    phoneA = new WebSocket(info.wsUrl, { headers: { Authorization: `Bearer ${tokenA}` } });
    const msgsA = [];
    await new Promise((r) => phoneA.addEventListener("open", r));
    phoneA.addEventListener("message", (ev) => msgsA.push(JSON.parse(String(ev.data))));
    phoneA.send(JSON.stringify({ type: "account.listHosts" }));
    const listA = await waitMsg(msgsA, (m) => m.type === "account.hosts");
    assert.equal(listA.hosts.length, 1);
    assert.equal(listA.hosts[0].hostId, hostId);

    const phoneKeys = generateX25519KeyPair();
    phoneA.send(JSON.stringify({
      type: "account.connect",
      hostId,
      deviceId: "ios-a-1",
      deviceName: "张三的 iPhone",
      devicePublicKey: phoneKeys.publicKeyBase64,
    }));
    // 新设备首次接入必须进入待核准队列，未经电脑端核准不得自动放行
    const pendingA = await waitMsg(msgsA, (m) => m.type === "account.connectPending");
    assert.equal(pendingA.code, "PENDING_APPROVAL");
    assert.equal(hostManager.getState().pendingRequests.length, 1);
    await hostManager.approvePendingDevice(pendingA.reqId, { workspaces: [tmpDir] });
    const connectedA = await waitMsg(msgsA, (m) => m.type === "account.connected");
    assert.equal(connectedA.hostId, hostId);
    const sharedKey = deriveSharedKey(phoneKeys.privateKeyPem, connectedA.hostPublicKey);
    phoneA.send(JSON.stringify({
      type: "envelope",
      id: "iam-rpc-1",
      hostId,
      deviceId: "ios-a-1",
      payload: encryptJson(sharedKey, { kind: "req", id: "iam-rpc-1", method: "host.info", params: {} }),
    }));
    const rpcEnv = await waitMsg(msgsA, (m) => m.type === "envelope" && m.id === "iam-rpc-1");
    const rpcRes = decryptJson(sharedKey, rpcEnv.payload);
    assert.equal(rpcRes.ok, true);
    assert.equal(rpcRes.result.hostName, "张三的 Mac");

    // 4. 密钥轮换（新 kid-2，按 safety 惯例旧 kid-1 在过渡窗口内仍保留在 JWKS）后，auth.refresh 自动拉新 JWKS 验签成功
    const prevKey = activeKey;
    activeKey = makeRsaKey("kid-2");
    publishedKeys = [prevKey.jwk, activeKey.jwk];
    const refreshedTokenA = signJwt(activeKey, { sub: "user-a", aud: "dyw-desktop" });
    phoneA.send(JSON.stringify({ type: "auth.refresh", accessToken: refreshedTokenA }));
    const refreshedMsg = await waitMsg(msgsA, (m) => m.type === "auth.refreshed");
    assert.ok(refreshedMsg.exp > 0);

    // 5. 跨账号隔离：user-b 看不到 user-a 的主机，强行连接返回 FORBIDDEN
    phoneB = new WebSocket(info.wsUrl, { headers: { Authorization: `Bearer ${tokenB}` } });
    const msgsB = [];
    await new Promise((r) => phoneB.addEventListener("open", r));
    phoneB.addEventListener("message", (ev) => msgsB.push(JSON.parse(String(ev.data))));
    phoneB.send(JSON.stringify({ type: "account.listHosts" }));
    const listB = await waitMsg(msgsB, (m) => m.type === "account.hosts");
    assert.equal(listB.hosts.length, 0);
    phoneB.send(JSON.stringify({
      type: "account.connect",
      hostId,
      deviceId: "ios-b-1",
      deviceName: "陌生人手机",
      devicePublicKey: phoneKeys.publicKeyBase64,
    }));
    const forbidden = await waitMsg(msgsB, (m) => m.type === "account.error");
    assert.equal(forbidden.code, "FORBIDDEN");

    // 6. 模拟 auth 插件触发登出事件与卸载解绑
    authState = { status: "logged-out", issuer: derivedIssuer, user: null, expiresAt: 0 };
    for (const listener of authListeners) listener(authState);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(hostManager.getState().auth, {
      available: true,
      loggedIn: false,
      userSub: "",
      userName: "",
    });
    hostManager.setAuthService(null);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(hostManager.getState().auth, undefined);
    assert.equal(authListeners.size, 0);
  } finally {
    phoneA?.close();
    phoneB?.close();
    await hostManager?.stop();
    await relay.close();
    jwksServer.closeAllConnections?.();
    await new Promise((r) => jwksServer.close(r));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("E2EE X25519 + HKDF-SHA256 + AES-256-GCM round-trip", () => {
  const host = generateX25519KeyPair();
  const phone = generateX25519KeyPair();
  const hostKey = deriveSharedKey(host.privateKeyPem, phone.publicKeyBase64);
  const phoneKey = deriveSharedKey(phone.privateKeyPem, host.publicKeyBase64);
  assert.deepEqual(hostKey, phoneKey);

  const payload = { kind: "req", id: "1", method: "host.info", params: { text: "你好 DYWorker 🔐" } };
  const envelope = encryptJson(phoneKey, payload);
  assert.equal(envelope.v, 1);
  const decrypted = decryptJson(hostKey, envelope);
  assert.deepEqual(decrypted, payload);

  // 篡改密文必须解密失败
  const tampered = { ...envelope, ct: Buffer.from("tampered").toString("base64") };
  assert.throws(() => decryptJson(hostKey, tampered));
});

test("Relay server + desktop manager + simulated iOS client full E2EE flow", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-relay-test-"));
  const relay = createRelayServer({ host: "127.0.0.1", port: 0, logger: { info() {} } });
  const info = await relay.listen();

  const healthRes = await fetch(info.healthUrl);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.service, "dyworker-relay");

  const resolvedApprovals = [];
  const sentPrompts = [];
  const pushes = [];

  const manager = createRemoteRelayManager({
    completionPush: async (...params) => { pushes.push(params); return false; },
    stateFile: path.join(tmpDir, "remote-relay.json"),
    appVersion: "0.5.0",
    platform: "darwin",
    readSettings: async () => ({
      remoteRelay: { enabled: true, relayUrl: info.wsUrl, hostName: "测试 Mac" },
    }),
    getHostInfo: async () => ({
      hostId: "test-host",
      hostName: "测试 Mac",
      platform: "darwin",
      appVersion: "0.5.0",
      model: "deepseek-flash",
      approvalMode: "reviewer",
      workspaces: [{ path: tmpDir, name: "demo-ws", pinned: true }],
      activeSessionId: "s1",
      runningSessionIds: [],
    }),
    listSessions: async () => [
      { id: "s1", title: "测试会话", workspacePath: tmpDir, updatedAt: new Date().toISOString(), messageCount: 1, running: false, pendingApprovalCount: 0, preview: "你好" },
    ],
    getSession: async (id) => ({ id, title: "测试会话", workspacePath: tmpDir, updatedAt: new Date().toISOString(), running: false, messages: [], pendingApprovals: [], pendingQuestions: [] }),
    createSession: async ({ workspacePath, title }) => ({ id: "s2", title: title || "新任务", workspacePath, updatedAt: new Date().toISOString(), running: false, messages: [], pendingApprovals: [], pendingQuestions: [] }),
    sendAgentPrompt: async (params) => {
      sentPrompts.push(params);
      return { ok: true, runId: "run-123" };
    },
    resolveSessionScope: async (sid) => (sid === "s1" ? { workspacePath: tmpDir } : null),
    cancelAgent: async () => ({ ok: true }),
    resolveApproval: async (params) => {
      resolvedApprovals.push(params);
      return { ok: true };
    },
    resolveQuestion: async () => ({ ok: true }),
    listInbox: async () => [{ id: "inb-1", kind: "approval", status: "pending", title: "测试审批" }],
    resolveInbox: async ({ id, approved }) => ({ ok: true, item: { id, status: "resolved", approved } }),
    listWorkspaceFiles: async () => [{ name: "hello.md", path: "hello.md", isDirectory: false, size: 12 }],
    readWorkspaceFile: async ({ filePath }) => {
      if (filePath.includes("..")) throw new Error("文件超出工作区范围");
      return { path: filePath, name: "hello.md", size: 12, mimeType: "text/markdown", isBinary: false, contentText: "# Hello" };
    },
  });

  await manager.start();
  assert.equal(manager.getState().auth, undefined);
  // 等待桌面端完成 host.register
  for (let i = 0; i < 30 && !manager.getState().connected; i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(manager.getState().connected, true);

  const pairState = await manager.createPairCode({ workspaces: [tmpDir] });
  const code = pairState.pairCode?.code;
  assert.ok(code && code.length === 6);

  // 模拟 iOS 客户端配对
  const phoneKeys = generateX25519KeyPair();
  const clientWs = new WebSocket(info.wsUrl);
  const received = [];
  await new Promise((resolve) => clientWs.addEventListener("open", resolve));
  clientWs.addEventListener("message", (ev) => received.push(JSON.parse(String(ev.data))));

  clientWs.send(JSON.stringify({
    type: "pair.claim",
    code,
    deviceId: "ios-dev-1",
    deviceName: "iPhone 17 Pro",
    devicePublicKey: phoneKeys.publicKeyBase64,
  }));

  const waitFor = async (predicate, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const idx = received.findIndex(predicate);
      if (idx >= 0) return received.splice(idx, 1)[0];
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("waitFor timeout");
  };

  const paired = await waitFor((m) => m.type === "pair.completed");
  assert.equal(paired.hostName, "测试 Mac");
  assert.ok(paired.deviceToken);
  const sharedKey = deriveSharedKey(phoneKeys.privateKeyPem, paired.hostPublicKey);

  const rpc = async (id, method, params = {}) => {
    clientWs.send(JSON.stringify({
      type: "envelope",
      id,
      hostId: paired.hostId,
      deviceId: "ios-dev-1",
      payload: encryptJson(sharedKey, { kind: "req", id, method, params }),
    }));
    const env = await waitFor((m) => m.type === "envelope" && m.id === id);
    return decryptJson(sharedKey, env.payload);
  };

  const hostRes = await rpc("1", "host.info");
  assert.equal(hostRes.ok, true);
  assert.equal(hostRes.result.model, "deepseek-flash");

  const sendRes = await rpc("2", "agent.send", { sessionId: "s1", prompt: "生成周报" });
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.result.runId, "run-123");
  assert.equal(sentPrompts.length, 1);

  const approvalRes = await rpc("3", "agent.resolveApproval", { sessionId: "s1", actionId: "act-1", approved: true });
  assert.equal(approvalRes.ok, true);
  assert.equal(resolvedApprovals[0].sessionId, "s1");
  assert.equal(resolvedApprovals[0].actionId, "act-1");
  assert.equal(resolvedApprovals[0].approved, true);

  const fileRes = await rpc("4", "workspace.readFile", { workspacePath: tmpDir, filePath: "hello.md" });
  assert.equal(fileRes.ok, true);
  assert.equal(fileRes.result.contentText, "# Hello");

  const traversalRes = await rpc("5", "workspace.readFile", { workspacePath: tmpDir, filePath: "../secret.env" });
  assert.equal(traversalRes.ok, false);

  // 主机主动推送实时流式事件
  manager.emitAgentEvent("s1", "run-123", { type: "assistant-text", text: "正在整理…" });
  const pushEnv = await waitFor((m) => m.type === "envelope" && m.id !== "5");
  const pushData = decryptJson(sharedKey, pushEnv.payload);
  assert.equal(pushData.kind, "event");
  assert.equal(pushData.event, "agent.event");
  assert.equal(pushData.data.event.text, "正在整理…");

  assert.equal(hostRes.result.supportsPush, true);
  const token = "ab".repeat(32);
  assert.equal((await rpc("bad", "notifications.register", { token: "invalid" })).ok, false);
  assert.equal((await rpc("register", "notifications.register", { token })).ok, true);
  for (const status of ["paused", "cancelled", "error", "done", "done"]) {
    manager.emitAgentEvent("s1", "run-123", { type: "agent-finished", result: { status, finalText: "private" } });
  }
  // 模拟苹果拒收，在线设备仍能收到一次本地提醒。
  await waitFor(m => m.type === "envelope" && decryptJson(sharedKey, m.payload).event === "task.completed");
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0][0], token);
  assert.match(pushes[0][1], /^[a-f0-9]{64}$/);
  assert.match(pushes[0][2], /^[a-f0-9]{64}$/);

  // 吊销设备后客户端应被踢下线
  const afterRevoke = await manager.revokeDevice("ios-dev-1");
  assert.equal(afterRevoke.devices.length, 0);
  manager.emitAgentEvent("s1", "run-456", { type: "agent-finished", result: { status: "done" } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(pushes.length, 1);
  const revokedMsg = await waitFor((m) => m.type === "error" && m.code === "DEVICE_REVOKED");
  assert.equal(revokedMsg.code, "DEVICE_REVOKED");

  clientWs.close();
  await manager.stop();
  await relay.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("Desktop remote relay adapter extracts content, awaits activeSessionId, filters workspaces, and merges live approvals", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-relay-adapter-"));
  const wsA = path.join(tmpDir, "project-a");
  const wsB = path.join(tmpDir, "project-b");
  await fs.mkdir(wsA, { recursive: true });
  await fs.mkdir(wsB, { recursive: true });

  assert.equal(extractMessageText({ content: "真实正文" }), "真实正文");
  assert.equal(extractMessageText({ content: "原始长指令", displayContent: "用户短文本" }), "用户短文本");
  assert.equal(extractMessageText({ content: [{ type: "text", text: "分段A" }, { type: "text", text: "分段B" }] }), "分段A\n分段B");

  const storedSessions = [
    {
      id: "s-live",
      title: "Actions打包签名",
      workspacePath: wsA,
      updatedAt: "2026-12-23T12:00:00.000Z",
      messages: [
        { id: "m1", role: "user", content: "那直接流水线打包吧。", createdAt: "2026-12-23T11:59:00.000Z" },
        {
          id: "m2",
          role: "assistant",
          content: "我发现两个重要进展：\n1. Mac 包测试已通过。",
          createdAt: "2026-12-23T12:00:00.000Z",
          activities: Array.from({ length: 45 }, (_, i) => ({ id: `a-${i}`, kind: "read_file", title: `step ${i}`, status: "success" })),
          changes: [{ path: "electron/main.mts", added: 10, removed: 2 }],
        },
      ],
    },
    {
      id: "s-archived",
      title: "已归档任务",
      workspacePath: wsB,
      archived: true,
      updatedAt: "2026-12-23T13:00:00.000Z",
      messages: [],
    },
    {
      id: "s-dead-ws",
      title: "旧机器路径任务",
      workspacePath: path.join(tmpDir, "non-existent-folder"),
      updatedAt: "2026-12-23T10:00:00.000Z",
      messages: [],
    },
  ];

  let approvedResult = null;
  let capturedPayload = null;
  const emittedEvents = [];
  const broadcastedUpdates = [];
  let runMock = async ({ payload }) => {
    capturedPayload = payload;
    return { ok: true, result: { status: "done", finalText: "已完成" } };
  };
  const activeAgents = new Map([
    [
      "s-live",
      {
        runId: "r-live",
        pending: new Map([
          ["act-1", (ok) => { approvedResult = ok; }],
        ]),
        pendingMeta: new Map([
          [
            "act-1",
            {
              kind: "approval",
              createdAt: "2026-12-23T12:01:00.000Z",
              payload: { id: "act-1", kind: "command", title: "执行打包命令", details: "npm run package:mac" },
            },
          ],
        ]),
      },
    ],
  ]);

  const handlers = createDesktopRemoteRelayHandlers({
    ctx: {
      sessions: {
        getActiveId: async () => "s-live",
        upsert: async (s) => {
          const idx = storedSessions.findIndex((item) => item.id === s.id);
          if (idx >= 0) storedSessions[idx] = s;
          else storedSessions.push(s);
        },
      },
      inbox: {
        list: async () => [
          { id: "inb-1", kind: "question", sessionId: "s-live", question: "是否发布？", status: "pending", createdAt: "2026-12-23T12:02:00.000Z" },
        ],
        resolve: async () => ({ id: "inb-1", status: "resolved" }),
      },
      scheduler: { cancelForSession: async () => {} },
      remoteRelay: {
        getState: () => ({ hostId: "h-1" }),
        notifySessionsUpdated() {},
        emitAgentEvent(sessionId, runId, event) { emittedEvents.push({ sessionId, runId, event }); },
        notifyInboxUpdated() {},
      },
    },
    userDataDir: tmpDir,
    appVersion: "0.5.0",
    readSettings: async () => ({
      endpoint: "https://api.deepseek.com",
      model: "deepseek-flash",
      apiKey: "sk-default",
      approvalMode: "reviewer",
      profiles: [{ id: "p-alt", endpoint: "https://alt.example.com", model: "alt-model", apiKey: "sk-alt" }],
    }),
    readAllSessions: async () => storedSessions,
    readPinnedWorkspaces: async () => [wsB],
    activeAgents,
    isSessionBusy: () => false,
    executeAgentRun: async (args) => runMock(args),
    getMainWindow: () => null,
    broadcastSessionsUpdated: (payload) => { broadcastedUpdates.push(payload); },
    broadcastInboxChanged: () => {},
  });

  const info = await handlers.getHostInfo();
  assert.equal(info.activeSessionId, "s-live");
  assert.deepEqual(info.workspaces.map((w) => w.name), ["project-b", "project-a"]);
  assert.equal(info.workspaces[0].pinned, true);
  assert.equal(info.workspaces[1].sessionCount, 1);

  const list = await handlers.listSessions();
  assert.equal(list.some((s) => s.id === "s-archived"), false);
  const summary = list.find((s) => s.id === "s-live");
  assert.ok(summary.preview.includes("Mac 包测试已通过"));
  assert.equal(summary.pendingApprovalCount, 1);

  const detail = await handlers.getSession("s-live");
  assert.equal(detail.messages[0].text, "那直接流水线打包吧。");
  assert.ok(detail.messages[1].text.includes("我发现两个重要进展"));
  assert.equal(detail.messages[1].totalActivities, 45);
  assert.equal(detail.messages[1].changes[0].added, 10);

  const inbox = await handlers.listInbox();
  assert.equal(inbox.length, 2);
  const liveItem = inbox.find((i) => i.source === "active-session");
  assert.ok(liveItem && liveItem.sessionTitle === "Actions打包签名");
  const resolved = await handlers.resolveInbox({ id: liveItem.id, approved: true });
  assert.equal(resolved.ok, true);
  assert.equal(approvedResult, true);

  await handlers.sendAgentPrompt({ sessionId: "s-live", prompt: "继续检查" });
  const latestUser = capturedPayload.messages.at(-1);
  assert.equal(latestUser.content, "继续检查");
  assert.equal(capturedPayload.remoteRun, true);
  assert.equal(capturedPayload.settings.endpoint, "https://api.deepseek.com");
  assert.equal(capturedPayload.settings.model, "deepseek-flash");
  assert.equal(capturedPayload.settings.apiKey, "sk-default");
  // 安全改造：远程任务禁止继承 reviewer/auto/full-access，收紧为 interactive
  assert.equal(capturedPayload.approvalMode, "interactive");
  assert.equal(capturedPayload.demoMode, false);
  assert.ok(broadcastedUpdates.some((u) => u && typeof u === "object" && u.sessionId === "s-live" && u.userMessage?.content === "继续检查"));

  const catalog = detail.modelCatalog;
  assert.doesNotMatch(JSON.stringify(catalog), /sk-default|sk-alt|https:|apiKey/);
  const flash = catalog.choices.find(item => item.id === catalog.selectedId);
  const alt = catalog.choices.find(item => item.name === "alt-model");
  assert.equal(alt.efforts.length, 0);
  const sendChoice = (id, effort) => handlers.sendAgentPrompt({
    sessionId: "s-live", prompt: "切换模型", modelChoice: { id, effort, endpoint: "https://invalid.example" },
  });
  await assert.rejects(sendChoice("missing", ""), /模型配置/);
  await assert.rejects(sendChoice(alt.id, "high"), /思考强度/);
  await sendChoice(alt.id, "");
  assert.equal(capturedPayload.settings.apiKey, "sk-alt");
  assert.equal(capturedPayload.settings.model, "alt-model");
  assert.equal((await handlers.getSession("s-live")).modelCatalog.selectedId, alt.id);
  await sendChoice(flash.id, "max");
  assert.equal(capturedPayload.settings.reasoningEffort, "max");
  assert.equal(capturedPayload.settings.apiKey, "sk-default");
  assert.equal(storedSessions.find(s => s.id === "s-live").modelSelection.reasoningEffort, "max");
  assert.equal(storedSessions.some(s => s.id !== "s-live" && s.modelSelection), false);

  // 模拟 executeAgentRun 返回失败：必须向手机推送带 reason 的 agent-finished 事件
  runMock = async () => ({ ok: false, error: "模型配额不足" });
  await handlers.sendAgentPrompt({ sessionId: "s-live", prompt: "触发报错" });
  await new Promise((r) => setTimeout(r, 30));
  const errEvent = emittedEvents.find((e) => e.event?.type === "agent-finished" && e.event?.result?.status === "error");
  assert.ok(errEvent);
  assert.equal(errEvent.event.result.reason, "模型配额不足");

  // 验证 sessions.get 透出当前 activeRunId
  const liveDetail = await handlers.getSession("s-live");
  assert.equal(liveDetail.activeRunId, "r-live");

  // 验证 sessionsIpcPlugin 在 PC 端保存编辑后的会话时会防抖通知 remoteRelay
  const { sessionsIpcPlugin } = await import("../electron/host/plugins/sessions-ipc.mts");
  const handlersMap = new Map();
  const notifiedIds = [];
  const fakeCtx = {
    sessions: { applyDelta: async () => {}, requestSave: () => {} },
    get: (name) => (name === "remoteRelay" ? { notifySessionsUpdated: (id) => notifiedIds.push(id ?? "*") } : null),
  };
  sessionsIpcPlugin({
    trustedHandle: (ch, fn) => handlersMap.set(ch, fn),
    syncChannelSessionWorkspaces: async () => {},
    channelMetaOf: () => [],
    backgroundBrowserHandoffs: null,
  }).apply(fakeCtx);
  await handlersMap.get("sessions:save")(null, { changed: [{ id: "s-edited" }], removed: [], order: ["s-edited"], activeId: "s-edited" });
  await new Promise((r) => setTimeout(r, 320));
  assert.deepEqual(notifiedIds, ["s-edited"]);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("resolveQuestion and live:question inbox emit question-withdrawn to desktop and mobile", async () => {
  const windowEvents = [];
  const emittedEvents = [];
  const answers = [];
  const activeAgents = new Map([
    [
      "s-q",
      {
        runId: "r-q",
        pending: new Map([
          ["q:req-1", (res) => answers.push({ id: "req-1", res })],
          ["q:req-2", (res) => answers.push({ id: "req-2", res })],
        ]),
        pendingMeta: new Map([
          ["q:req-1", { kind: "question", createdAt: "2026-12-24T03:00:00.000Z", payload: { id: "req-1", question: "选项 A 还是 B？" } }],
          ["q:req-2", { kind: "question", createdAt: "2026-12-24T03:01:00.000Z", payload: { id: "req-2", question: "从待处理回答" } }],
        ]),
      },
    ],
  ]);

  const handlers = createDesktopRemoteRelayHandlers({
    ctx: {
      sessions: { getActiveId: async () => "s-q", upsert: async () => {} },
      inbox: { list: async () => [], resolve: async () => null },
      scheduler: { cancelForSession: async () => {} },
      remoteRelay: {
        getState: () => ({ hostId: "h-1" }),
        notifySessionsUpdated() {},
        emitAgentEvent(sessionId, runId, event) { emittedEvents.push({ sessionId, runId, event }); },
        notifyInboxUpdated() {},
      },
    },
    userDataDir: os.tmpdir(),
    appVersion: "0.5.0",
    readSettings: async () => ({}),
    readAllSessions: async () => [{ id: "s-q", title: "提问测试", messages: [] }],
    readPinnedWorkspaces: async () => [],
    activeAgents,
    isSessionBusy: () => false,
    executeAgentRun: async () => ({ ok: true }),
    getMainWindow: () => ({
      isDestroyed: () => false,
      webContents: { send: (channel, payload) => windowEvents.push({ channel, payload }) },
    }),
    broadcastSessionsUpdated: () => {},
    broadcastInboxChanged: () => {},
  });

  // 1. 直接调用 resolveQuestion
  const r1 = await handlers.resolveQuestion({ sessionId: "s-q", requestId: "req-1", answer: "方案 A" });
  assert.equal(r1.ok, true);
  assert.deepEqual(answers[0], { id: "req-1", res: { ok: true, answer: "方案 A" } });
  assert.equal(windowEvents[0].channel, "agent:event");
  assert.equal(windowEvents[0].payload.sessionId, "s-q");
  assert.equal(windowEvents[0].payload.runId, "r-q");
  assert.equal(windowEvents[0].payload.event.type, "question-withdrawn");
  assert.equal(windowEvents[0].payload.event.requestId, "req-1");
  assert.equal(emittedEvents[0].sessionId, "s-q");
  assert.equal(emittedEvents[0].runId, "r-q");
  assert.equal(emittedEvents[0].event.type, "question-withdrawn");
  assert.equal(emittedEvents[0].event.requestId, "req-1");

  // 2. 通过 Inbox live:question: 路径回答
  const r2 = await handlers.resolveInbox({ id: "live:question:s-q:req-2", answer: "方案 B" });
  assert.equal(r2.ok, true);
  assert.deepEqual(answers[1], { id: "req-2", res: { ok: true, answer: "方案 B" } });
  assert.equal(windowEvents[1].payload.event.type, "question-withdrawn");
  assert.equal(windowEvents[1].payload.event.requestId, "req-2");
  assert.equal(emittedEvents[1].event.type, "question-withdrawn");
  assert.equal(emittedEvents[1].event.requestId, "req-2");

  // 3. 确认桌面渲染端监听路径均包含 question-withdrawn 分支
  const sendActionsSrc = await fs.readFile(path.resolve("src/state/sendMessageActions.ts"), "utf8");
  const streamRuntimeSrc = await fs.readFile(path.resolve("src/state/sessionStreamRuntime.ts"), "utf8");
  assert.ok(sendActionsSrc.includes('agentEvent.type === "question-withdrawn"'));
  assert.ok(streamRuntimeSrc.includes("event.type === 'question-withdrawn'"));
});

test("mobile sendAgentPrompt persists multiple image/file attachments with isImage metadata and PDF path hint", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-relay-attach-"));
  let capturedPayload = null;
  const session = {
    id: "s-attach",
    title: "附件测试",
    workspacePath: tmpDir,
    updatedAt: "2026-12-25T03:00:00.000Z",
    messages: [],
  };

  const handlers = createDesktopRemoteRelayHandlers({
    ctx: {
      sessions: {
        getActiveId: async () => "s-attach",
        flush: async () => {},
        upsert: async (next) => {
          Object.assign(session, next);
        },
      },
      inbox: { list: async () => [], resolve: async () => null },
      scheduler: { cancelForSession: async () => {} },
      remoteRelay: {
        getState: () => ({ hostId: "h-1" }),
        notifySessionsUpdated() {},
        emitAgentEvent() {},
        notifyInboxUpdated() {},
      },
    },
    userDataDir: tmpDir,
    appVersion: "0.5.0",
    readSettings: async () => ({ endpoint: "https://api.deepseek.com", model: "deepseek-flash", apiKey: "sk-test" }),
    readAllSessions: async () => [session],
    readPinnedWorkspaces: async () => [],
    activeAgents: new Map(),
    isSessionBusy: () => false,
    executeAgentRun: async ({ payload }) => {
      capturedPayload = payload;
      return { ok: true };
    },
    getMainWindow: () => null,
    broadcastSessionsUpdated: () => {},
    broadcastInboxChanged: () => {},
    readLocalImageForModel,
  });

  // 1x1 最小有效 PNG
  const tinyPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const textBase64 = Buffer.from("hello from mobile", "utf8").toString("base64");
  const pdfBase64 = Buffer.from("%PDF-1.4\n%fake", "utf8").toString("base64");

  const res = await handlers.sendAgentPrompt({
    sessionId: "s-attach",
    prompt: "",
    attachments: [
      { name: "photo.png", mimeType: "image/png", dataBase64: tinyPngBase64 },
      { name: "notes.txt", mimeType: "text/plain", dataBase64: textBase64 },
      { name: "report.pdf", mimeType: "application/pdf", dataBase64: pdfBase64 },
    ],
  });
  assert.equal(res.ok, true);
  assert.ok(capturedPayload);
  const latestUser = capturedPayload.messages.at(-1);
  assert.equal(latestUser.attachments.length, 3);
  const [imgAtt, txtAtt, pdfAtt] = latestUser.attachments;
  assert.equal(imgAtt.isImage, true);
  assert.equal(imgAtt.kind, "image");
  assert.equal(txtAtt.isImage, false);
  assert.equal(txtAtt.kind, "file");
  assert.equal(pdfAtt.isImage, false);
  assert.equal(pdfAtt.kind, "file");

  // 验证 providerMessageContent 将图片转为 image_url、展开文本、为 PDF 附上本地绝对路径与 read_file 指引
  const { providerMessageContent } = await import("../electron/desktop/attachments.mts");
  const modelContent = await providerMessageContent(latestUser);
  assert.ok(Array.isArray(modelContent));
  assert.equal(modelContent[0].type, "text");
  assert.ok(modelContent[0].text.includes("hello from mobile"));
  assert.ok(modelContent[0].text.includes(pdfAtt.path));
  assert.ok(modelContent[0].text.includes("read_file"));
  assert.equal(modelContent[1].type, "image_url");

  // 仅发空附件且无文字时必须显式报错，不能静默吞掉发出空消息
  await assert.rejects(
    () => handlers.sendAgentPrompt({
      sessionId: "s-attach",
      prompt: "",
      attachments: [{ name: "empty.jpg", mimeType: "image/jpeg", dataBase64: "" }],
    }),
    /附件/,
  );

  // 禁止上传可执行/脚本扩展名附件
  const oversizedBase64 = Buffer.alloc(9 * 1024 * 1024, 1).toString("base64");
  await assert.rejects(
    () => handlers.sendAgentPrompt({
      sessionId: "s-attach",
      prompt: "",
      attachments: [{ name: "huge.bin", mimeType: "application/octet-stream", dataBase64: oversizedBase64 }],
    }),
    /禁止上传可执行或脚本文件/,
  );

  // 超限合法扩展名附件（> 6MB）且无文字时必须报错
  await assert.rejects(
    () => handlers.sendAgentPrompt({
      sessionId: "s-attach",
      prompt: "",
      attachments: [{ name: "huge.pdf", mimeType: "application/pdf", dataBase64: oversizedBase64 }],
    }),
    /超过 6MB 上限/,
  );

  // 验证 getSession 保留 attachmentNames 同时返回结构化 attachments
  const detail = await handlers.getSession("s-attach");
  const lastMsg = detail.messages.at(-1);
  assert.deepEqual(lastMsg.attachmentNames, ["photo.png", "notes.txt", "report.pdf"]);
  assert.equal(lastMsg.attachments.length, 3);
  assert.deepEqual(
    lastMsg.attachments.map((a) => ({ index: a.index, name: a.name, isImage: a.isImage })),
    [
      { index: 0, name: "photo.png", isImage: true },
      { index: 1, name: "notes.txt", isImage: false },
      { index: 2, name: "report.pdf", isImage: false },
    ],
  );

  // 验证 readSessionAttachment 缩略图与原图拉取
  const thumbRes = await handlers.readSessionAttachment({
    sessionId: "s-attach",
    messageId: lastMsg.id,
    attachmentIndex: 0,
    thumbnail: true,
  });
  assert.equal(thumbRes.name, "photo.png");
  assert.equal(thumbRes.mimeType, "image/png");
  assert.ok(Buffer.from(thumbRes.dataBase64, "base64").length > 0);

  const fullRes = await handlers.readSessionAttachment({
    sessionId: "s-attach",
    messageId: lastMsg.id,
    attachmentIndex: 0,
    thumbnail: false,
  });
  assert.equal(fullRes.name, "photo.png");
  assert.ok(Buffer.from(fullRes.dataBase64, "base64").length > 0);

  // 验证越界索引与不存在消息的错误拦截
  await assert.rejects(
    () => handlers.readSessionAttachment({ sessionId: "s-attach", messageId: lastMsg.id, attachmentIndex: 9, thumbnail: true }),
    /未找到指定附件/,
  );
  await assert.rejects(
    () => handlers.readSessionAttachment({ sessionId: "s-attach", messageId: "missing-msg", attachmentIndex: 0, thumbnail: true }),
    /未找到指定消息/,
  );

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("IAM accounts isolate hostId/devices per userSub and auto-rotate on HOST_OWNER_MISMATCH", async () => {
  const crypto = await import("node:crypto");
  const http = await import("node:http");

  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "acct-iso-1", use: "sig", alg: "RS256" };
  const jwksServer = http.createServer((req, res) => {
    if (req.url === "/oauth2/jwks") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => jwksServer.listen(0, "127.0.0.1", r));
  const issuer = `http://127.0.0.1:${jwksServer.address().port}`;
  const signJwt = (sub) => {
    const b64u = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64u({ alg: "RS256", typ: "JWT", kid: "acct-iso-1" })}.${b64u({
      sub,
      aud: "dyw-desktop",
      iss: issuer,
      iat: now,
      exp: now + 600,
    })}`;
    return `${unsigned}.${crypto.sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
  };

  const relay = createRelayServer({
    host: "127.0.0.1",
    port: 0,
    jwksUrl: `${issuer}/oauth2/jwks`,
    jwtIssuer: issuer,
    jwtAllowedAuds: ["dyw-desktop"],
  });
  const info = await relay.listen();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-acct-iso-"));
  const stateFile = path.join(tmpDir, "remote-relay.json");

  let currentSub = "user-a";
  let authState = { status: "logged-in", issuer, user: { sub: "user-a", name: "甲" }, expiresAt: Date.now() + 300_000 };
  const listeners = new Set();
  const fakeAuthService = {
    provider: "oidc",
    getState: () => authState,
    getConfig: async () => ({ issuer, clientId: "dyw-desktop" }),
    getValidAccessToken: async () => ({ ok: true, accessToken: signJwt(currentSub), expiresAt: Date.now() + 300_000 }),
    onChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };

  const waitConnected = async (mgr) => {
    for (let i = 0; i < 60 && !mgr.getState().connected; i++) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(mgr.getState().connected, true, `expected connected, lastError=${mgr.getState().lastError}`);
  };

  const makeManager = () => createRemoteRelayManager({
    stateFile,
    appVersion: "0.5.0",
    platform: "darwin",
    authService: fakeAuthService,
    readSettings: async () => ({
      remoteRelay: { enabled: true, relayUrl: info.wsUrl, hostName: "共享电脑" },
    }),
    getHostInfo: async () => ({}),
    listSessions: async () => [],
    getSession: async () => null,
    createSession: async () => ({}),
    sendAgentPrompt: async () => ({ ok: true }),
    cancelAgent: async () => ({ ok: true }),
    resolveApproval: async () => ({ ok: true }),
    resolveQuestion: async () => ({ ok: true }),
    listInbox: async () => [],
    resolveInbox: async () => ({ ok: true }),
    listWorkspaceFiles: async () => [],
    readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
  });

  let mgr;
  let phoneA;
  try {
    // 1. user-a 登录并连接，配对一台手机
    mgr = makeManager();
    await mgr.start();
    await waitConnected(mgr);
    const hostIdA = mgr.getState().hostId;
    assert.ok(hostIdA);

    phoneA = new WebSocket(info.wsUrl, { headers: { Authorization: `Bearer ${signJwt("user-a")}` } });
    const msgsA = [];
    await new Promise((r) => phoneA.addEventListener("open", r));
    phoneA.addEventListener("message", (ev) => msgsA.push(JSON.parse(String(ev.data))));
    const phoneKeys = generateX25519KeyPair();
    phoneA.send(JSON.stringify({
      type: "account.connect",
      hostId: hostIdA,
      deviceId: "ios-a",
      deviceName: "甲的 iPhone",
      devicePublicKey: phoneKeys.publicKeyBase64,
    }));
    for (let i = 0; i < 40 && mgr.getState().pendingRequests.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(mgr.getState().pendingRequests.length, 1);
    await mgr.approvePendingDevice(mgr.getState().pendingRequests[0].reqId, { workspaces: [tmpDir] });
    assert.equal(mgr.getState().devices.length, 1);

    // 2. 同机切换到 user-b：生成独立 hostId、空设备列表，不撞 HOST_OWNER_MISMATCH
    currentSub = "user-b";
    authState = { status: "logged-in", issuer, user: { sub: "user-b", name: "乙" }, expiresAt: Date.now() + 300_000 };
    for (const fn of listeners) fn(authState);
    await new Promise((r) => setTimeout(r, 60));
    await waitConnected(mgr);
    const hostIdB = mgr.getState().hostId;
    assert.notEqual(hostIdB, hostIdA);
    assert.equal(mgr.getState().devices.length, 0);
    assert.equal(mgr.getState().lastError, "");

    // 3. 切回 user-a：恢复原先 hostId 与已配对设备
    currentSub = "user-a";
    authState = { status: "logged-in", issuer, user: { sub: "user-a", name: "甲" }, expiresAt: Date.now() + 300_000 };
    for (const fn of listeners) fn(authState);
    await new Promise((r) => setTimeout(r, 60));
    await waitConnected(mgr);
    assert.equal(mgr.getState().hostId, hostIdA);
    assert.equal(mgr.getState().devices.length, 1);

    // 4. 模拟跨机拷贝冲突：把 user-a 已注册的 hostId 写入 user-b 的 accountStates
    await mgr.stop();
    const persisted = JSON.parse(await fs.readFile(stateFile, "utf8"));
    persisted.accountStates["user-b"] = {
      ...persisted.accountStates["user-a"],
      devices: [],
    };
    await fs.writeFile(stateFile, JSON.stringify(persisted, null, 2), "utf8");

    currentSub = "user-b";
    authState = { status: "logged-in", issuer, user: { sub: "user-b", name: "乙" }, expiresAt: Date.now() + 300_000 };
    mgr = makeManager();
    await mgr.start();
    // 等待自动触发 HOST_OWNER_MISMATCH -> 轮换新 hostId -> 重连成功
    for (let i = 0; i < 60 && !(mgr.getState().connected && mgr.getState().hostId !== hostIdA); i++) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(mgr.getState().connected, true);
    assert.notEqual(mgr.getState().hostId, hostIdA);
    assert.equal(mgr.getState().lastError, "");
  } finally {
    phoneA?.close();
    await mgr?.stop();
    await relay.close();
    jwksServer.closeAllConnections?.();
    await new Promise((r) => jwksServer.close(r));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("remote relay uses getAsync and replace for existing sessions without calling readAllSessions", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-relay-single-session-"));
  const store = new Map();
  store.set("s-fast", {
    id: "s-fast",
    title: "单会话直读测试",
    workspacePath: tmpDir,
    updatedAt: "2026-12-25T07:00:00.000Z",
    messages: [],
  });
  let readAllSessionsCalls = 0;

  const handlers = createDesktopRemoteRelayHandlers({
    ctx: {
      sessions: {
        getActiveId: async () => "s-fast",
        getAsync: async (id) => store.get(String(id)) || null,
        flush: async () => {},
        // 模拟真实 session-archive.mts：upsert 对已存在会话直接跳过
        upsert: async (next) => {
          const key = String(next?.id || "");
          if (!key || store.has(key)) return;
          store.set(key, next);
        },
        replace: async (next) => {
          const key = String(next?.id || "");
          if (!key) return;
          store.set(key, next);
        },
      },
      inbox: { list: async () => [], resolve: async () => null },
      scheduler: { cancelForSession: async () => {} },
      remoteRelay: {
        getState: () => ({ hostId: "h-fast" }),
        notifySessionsUpdated() {},
        emitAgentEvent() {},
        notifyInboxUpdated() {},
      },
    },
    userDataDir: tmpDir,
    appVersion: "0.5.0",
    readSettings: async () => ({ endpoint: "https://api.deepseek.com", model: "deepseek-flash", apiKey: "sk-fast" }),
    readAllSessions: async () => {
      readAllSessionsCalls += 1;
      return [...store.values()];
    },
    readPinnedWorkspaces: async () => [],
    activeAgents: new Map(),
    isSessionBusy: () => false,
    executeAgentRun: async ({ payload }) => {
      handlers.observeAgentEvent(payload.runId, { type: "activity", activity: {
        id: "group", kind: "dispatch_agent", title: "核对结果", status: "running" } });
      handlers.observeAgentEvent(payload.runId, { type: "activity", activity: {
        id: "nested", kind: "thinking", title: "思考过程", status: "running", branch: { parentId: "group" } } });
      handlers.observeAgentEvent(payload.runId, { type: "activity-update", id: "nested", status: "success",
        detail: "子任务完成", durationMs: 13000, commentary: "已验证结果" });
      handlers.observeAgentEvent(payload.runId, { type: "activity-update", id: "group", status: "success" });
      return { ok: true, result: { status: "done", finalText: "单会话回复已完成" } };
    },
    getMainWindow: () => null,
    broadcastSessionsUpdated: () => {},
    broadcastInboxChanged: () => {},
    readLocalImageForModel,
  });

  try {
    const initial = await handlers.getSession("s-fast");
    assert.equal(initial.id, "s-fast");
    assert.equal(initial.messages.length, 0);

    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const sendRes = await handlers.sendAgentPrompt({
      sessionId: "s-fast",
      prompt: "测试直读与覆盖写盘",
      attachments: [{ name: "dot.png", mimeType: "image/png", dataBase64: pngBase64 }],
    });
    assert.equal(sendRes.ok, true);

    // 立刻回读必须能看到刚写入的用户消息（证明走的是 replace 而非会被跳过的 upsert）
    const midDetail = await handlers.getSession("s-fast");
    assert.equal(midDetail.messages.length >= 1, true);
    assert.equal(midDetail.messages[0].role, "user");
    assert.equal(midDetail.messages[0].text, "测试直读与覆盖写盘");

    // 读附件也应走单会话直读
    const attRes = await handlers.readSessionAttachment({
      sessionId: "s-fast",
      messageId: midDetail.messages[0].id,
      attachmentIndex: 0,
      thumbnail: true,
    });
    assert.equal(attRes.name, "dot.png");

    // 等待异步 executeAgentRun 完成并写回助手回复
    for (let i = 0; i < 40; i++) {
      const check = await handlers.getSession("s-fast");
      if (check.messages.length >= 2) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    const finalDetail = await handlers.getSession("s-fast");
    assert.equal(finalDetail.messages.length, 2);
    assert.equal(finalDetail.messages[1].role, "assistant");
    assert.equal(finalDetail.messages[1].text, "单会话回复已完成");
    const [group] = finalDetail.messages[1].activities;
    assert.equal(group.status, "success");
    assert.equal(group.children[0].commentary, "已验证结果");
    assert.equal(group.children[0].durationMs, 13000);

    assert.equal(readAllSessionsCalls, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("reconnecting with the same deviceId via pair.claim and account.connect deduplicates paired devices and rotates E2EE key", async () => {
  const crypto = await import("node:crypto");
  const http = await import("node:http");

  const waitMsg = async (arr, pred, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const idx = arr.findIndex(pred);
      if (idx >= 0) return arr.splice(idx, 1)[0];
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("timeout waiting for relay message");
  };

  const callRpc = async (ws, msgs, hostId, deviceId, sharedKey, id, method) => {
    ws.send(JSON.stringify({
      type: "envelope",
      id,
      hostId,
      deviceId,
      payload: encryptJson(sharedKey, { kind: "req", id, method, params: {} }),
    }));
    const env = await waitMsg(msgs, (m) => m.type === "envelope" && m.id === id);
    return decryptJson(sharedKey, env.payload);
  };

  // 1. 配对码 pair.claim 重复配对
  {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-dedup-pair-"));
    const relay = createRelayServer({ host: "127.0.0.1", port: 0, logger: { info() {} } });
    const info = await relay.listen();
    let manager;
    let ws1;
    let ws2;
    try {
      manager = createRemoteRelayManager({
        stateFile: path.join(tmpDir, "remote-relay.json"),
        appVersion: "0.5.0",
        platform: "darwin",
        readSettings: async () => ({
          remoteRelay: { enabled: true, relayUrl: info.wsUrl, hostName: "测试 Mac" },
        }),
        getHostInfo: async () => ({ hostName: "测试 Mac", model: "deepseek-flash" }),
        listSessions: async () => [],
        getSession: async () => null,
        createSession: async () => ({}),
        sendAgentPrompt: async () => ({ ok: true }),
        cancelAgent: async () => ({ ok: true }),
        resolveApproval: async () => ({ ok: true }),
        resolveQuestion: async () => ({ ok: true }),
        listInbox: async () => [],
        resolveInbox: async () => ({ ok: true }),
        listWorkspaceFiles: async () => [],
        readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
      });
      await manager.start();
      for (let i = 0; i < 40 && !manager.getState().connected; i++) {
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.equal(manager.getState().connected, true);

      const stableDeviceId = "ios-stable-1";
      const code1 = (await manager.createPairCode({ workspaces: [tmpDir] })).pairCode.code;
      const keys1 = generateX25519KeyPair();
      ws1 = new WebSocket(info.wsUrl);
      const msgs1 = [];
      await new Promise((r) => ws1.addEventListener("open", r));
      ws1.addEventListener("message", (ev) => msgs1.push(JSON.parse(String(ev.data))));
      ws1.send(JSON.stringify({
        type: "pair.claim",
        code: code1,
        deviceId: stableDeviceId,
        deviceName: "iPhone",
        devicePublicKey: keys1.publicKeyBase64,
      }));
      const paired1 = await waitMsg(msgs1, (m) => m.type === "pair.completed");
      assert.equal(manager.getState().devices.length, 1);
      assert.equal(manager.getState().devices[0].deviceId, stableDeviceId);

      // 第二次使用同一 deviceId、更换新 X25519 密钥对重新配对：安全要求必须重新由电脑端核准，不自动继承原授权
      const code2 = (await manager.createPairCode({ workspaces: [tmpDir] })).pairCode.code;
      const keys2 = generateX25519KeyPair();
      ws2 = new WebSocket(info.wsUrl);
      const msgs2 = [];
      await new Promise((r) => ws2.addEventListener("open", r));
      ws2.addEventListener("message", (ev) => msgs2.push(JSON.parse(String(ev.data))));
      ws2.send(JSON.stringify({
        type: "pair.claim",
        code: code2,
        deviceId: stableDeviceId,
        deviceName: "iPhone",
        devicePublicKey: keys2.publicKeyBase64,
      }));
      const pending2 = await waitMsg(msgs2, (m) => m.type === "pair.pending");
      assert.equal(pending2.code, "PENDING_APPROVAL");
      await manager.approvePendingDevice(pending2.pairId, { workspaces: [tmpDir] });
      const paired2 = await waitMsg(msgs2, (m) => m.type === "pair.completed");
      assert.equal(manager.getState().devices.length, 1);
      assert.equal(manager.getState().devices[0].deviceId, stableDeviceId);
      assert.notEqual(paired2.deviceToken, paired1.deviceToken);

      const sharedKey2 = deriveSharedKey(keys2.privateKeyPem, paired2.hostPublicKey);
      const res = await callRpc(ws2, msgs2, paired2.hostId, stableDeviceId, sharedKey2, "pair-rpc-2", "host.info");
      assert.equal(res.ok, true);
      assert.equal(res.result.hostName, "测试 Mac");
    } finally {
      ws1?.close();
      ws2?.close();
      await manager?.stop();
      await relay.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  // 2. IAM account.connect 重复直连
  {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "dedup-kid-1", use: "sig", alg: "RS256" };
    const jwksServer = http.createServer((req, res) => {
      if (req.url === "/oauth2/jwks") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => jwksServer.listen(0, "127.0.0.1", r));
    const issuer = `http://127.0.0.1:${jwksServer.address().port}`;
    const b64u = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64u({ alg: "RS256", typ: "JWT", kid: "dedup-kid-1" })}.${b64u({
      sub: "user-dedup",
      aud: "dyw-desktop",
      iss: issuer,
      iat: now,
      exp: now + 600,
    })}`;
    const token = `${unsigned}.${crypto.sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`;

    const relay = createRelayServer({
      host: "127.0.0.1",
      port: 0,
      jwksUrl: `${issuer}/oauth2/jwks`,
      jwtIssuer: issuer,
      jwtAllowedAuds: ["dyw-desktop"],
      logger: { info() {} },
    });
    const info = await relay.listen();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-dedup-acct-"));
    let manager;
    let phone1;
    let phone2;
    try {
      const authService = {
        provider: "oidc",
        getState: () => ({ status: "logged-in", issuer, user: { sub: "user-dedup", name: "测试账号" }, expiresAt: Date.now() + 300_000 }),
        getConfig: async () => ({ issuer, clientId: "dyw-desktop" }),
        getValidAccessToken: async () => ({ ok: true, accessToken: token, expiresAt: Date.now() + 300_000 }),
        onChange: () => () => {},
      };
      manager = createRemoteRelayManager({
        stateFile: path.join(tmpDir, "remote-relay.json"),
        appVersion: "0.5.0",
        platform: "darwin",
        authService,
        readSettings: async () => ({
          remoteRelay: { enabled: true, relayUrl: info.wsUrl, hostName: "测试 Mac" },
        }),
        getHostInfo: async () => ({ hostName: "测试 Mac", model: "deepseek-flash" }),
        listSessions: async () => [],
        getSession: async () => null,
        createSession: async () => ({}),
        sendAgentPrompt: async () => ({ ok: true }),
        cancelAgent: async () => ({ ok: true }),
        resolveApproval: async () => ({ ok: true }),
        resolveQuestion: async () => ({ ok: true }),
        listInbox: async () => [],
        resolveInbox: async () => ({ ok: true }),
        listWorkspaceFiles: async () => [],
        readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
      });
      await manager.start();
      for (let i = 0; i < 40 && !manager.getState().connected; i++) {
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.equal(manager.getState().connected, true);
      const hostId = manager.getState().hostId;
      const stableDeviceId = "ios-stable-acct-1";

      const keys1 = generateX25519KeyPair();
      phone1 = new WebSocket(info.wsUrl, { headers: { Authorization: `Bearer ${token}` } });
      const msgs1 = [];
      await new Promise((r) => phone1.addEventListener("open", r));
      phone1.addEventListener("message", (ev) => msgs1.push(JSON.parse(String(ev.data))));
      phone1.send(JSON.stringify({
        type: "account.connect",
        hostId,
        deviceId: stableDeviceId,
        deviceName: "iPhone",
        devicePublicKey: keys1.publicKeyBase64,
      }));
      const pend1 = await waitMsg(msgs1, (m) => m.type === "account.connectPending");
      await manager.approvePendingDevice(pend1.reqId, { workspaces: [tmpDir] });
      const conn1 = await waitMsg(msgs1, (m) => m.type === "account.connected");
      assert.equal(manager.getState().devices.length, 1);
      assert.equal(manager.getState().devices[0].deviceId, stableDeviceId);

      // 第二次使用同一 deviceId、更换新 X25519 密钥对重新直连：必须重新核准
      const keys2 = generateX25519KeyPair();
      phone2 = new WebSocket(info.wsUrl, { headers: { Authorization: `Bearer ${token}` } });
      const msgs2 = [];
      await new Promise((r) => phone2.addEventListener("open", r));
      phone2.addEventListener("message", (ev) => msgs2.push(JSON.parse(String(ev.data))));
      phone2.send(JSON.stringify({
        type: "account.connect",
        hostId,
        deviceId: stableDeviceId,
        deviceName: "iPhone",
        devicePublicKey: keys2.publicKeyBase64,
      }));
      const pend2 = await waitMsg(msgs2, (m) => m.type === "account.connectPending");
      assert.equal(pend2.code, "PENDING_APPROVAL");
      await manager.approvePendingDevice(pend2.reqId, { workspaces: [tmpDir] });
      const conn2 = await waitMsg(msgs2, (m) => m.type === "account.connected");
      assert.equal(manager.getState().devices.length, 1);
      assert.equal(manager.getState().devices[0].deviceId, stableDeviceId);
      assert.notEqual(conn2.deviceToken, conn1.deviceToken);

      const sharedKey2 = deriveSharedKey(keys2.privateKeyPem, conn2.hostPublicKey);
      const res = await callRpc(phone2, msgs2, hostId, stableDeviceId, sharedKey2, "acct-rpc-2", "host.info");
      assert.equal(res.ok, true);
      assert.equal(res.result.hostName, "测试 Mac");
    } finally {
      phone1?.close();
      phone2?.close();
      await manager?.stop();
      await relay.close();
      jwksServer.closeAllConnections?.();
      await new Promise((r) => jwksServer.close(r));
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }
});

test("IAM same account with two hosts returns both hosts with hostFingerprint and switches cleanly", async () => {
  const crypto = await import("node:crypto");
  const http = await import("node:http");

  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "multi-host-1", use: "sig", alg: "RS256" };
  const jwksServer = http.createServer((req, res) => {
    if (req.url === "/oauth2/jwks") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => jwksServer.listen(0, "127.0.0.1", r));
  const issuer = `http://127.0.0.1:${jwksServer.address().port}`;
  const signJwt = (sub) => {
    const b64u = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64u({ alg: "RS256", typ: "JWT", kid: "multi-host-1" })}.${b64u({
      sub,
      aud: "dyw-desktop",
      iss: issuer,
      iat: now,
      exp: now + 600,
    })}`;
    return `${unsigned}.${crypto.sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
  };

  const relay = createRelayServer({
    host: "127.0.0.1",
    port: 0,
    jwksUrl: `${issuer}/oauth2/jwks`,
    jwtIssuer: issuer,
    jwtAllowedAuds: ["dyw-desktop"],
    logger: { info() {} },
  });
  const info = await relay.listen();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-multi-host-"));
  const token = signJwt("same-user");

  const makeAuth = () => ({
    provider: "oidc",
    getState: () => ({ status: "logged-in", issuer, user: { sub: "same-user", name: "同账号用户" }, expiresAt: Date.now() + 300_000 }),
    getConfig: async () => ({ issuer, clientId: "dyw-desktop" }),
    getValidAccessToken: async () => ({ ok: true, accessToken: token, expiresAt: Date.now() + 300_000 }),
  });

  const makeHost = (name, fp, fileName, platform) => createRemoteRelayManager({
    stateFile: path.join(tmpDir, fileName),
    appVersion: "0.5.0",
    platform,
    machineFingerprint: fp,
    authService: makeAuth(),
    readSettings: async () => ({ remoteRelay: { enabled: true, relayUrl: info.wsUrl, hostName: name } }),
    getHostInfo: async () => ({ hostName: name }),
    listSessions: async () => [],
    getSession: async () => null,
    createSession: async () => ({}),
    sendAgentPrompt: async () => ({ ok: true }),
    cancelAgent: async () => ({ ok: true }),
    resolveApproval: async () => ({ ok: true }),
    resolveQuestion: async () => ({ ok: true }),
    listInbox: async () => [],
    resolveInbox: async () => ({ ok: true }),
    listWorkspaceFiles: async () => [],
    readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
  });

  const waitConnected = async (mgr) => {
    for (let i = 0; i < 60 && !mgr.getState().connected; i++) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(mgr.getState().connected, true);
  };

  const waitMsg = async (arr, pred, timeoutMs = 3000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const idx = arr.findIndex(pred);
      if (idx >= 0) return arr.splice(idx, 1)[0];
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("timeout waiting for relay message");
  };

  let host1;
  let host2;
  let phone;
  try {
    host1 = makeHost("办公室 Mac", "fp-mac-001", "host1.json", "darwin");
    host2 = makeHost("家里 Win", "fp-win-002", "host2.json", "win32");
    await host1.start();
    await host2.start();
    await waitConnected(host1);
    await waitConnected(host2);

    assert.equal(relay.stats().onlineHosts, 2);
    assert.equal(host1.getState().hostFingerprint, "fp-mac-001");
    assert.equal(host2.getState().hostFingerprint, "fp-win-002");

    phone = new WebSocket(info.wsUrl, { headers: { Authorization: `Bearer ${token}` } });
    const msgs = [];
    await new Promise((r) => phone.addEventListener("open", r));
    phone.addEventListener("message", (ev) => msgs.push(JSON.parse(String(ev.data))));

    phone.send(JSON.stringify({ type: "account.listHosts" }));
    const listMsg = await waitMsg(msgs, (m) => m.type === "account.hosts");
    assert.equal(listMsg.hosts.length, 2);
    const byId = new Map(listMsg.hosts.map((h) => [h.hostId, h]));
    assert.equal(byId.get(host1.getState().hostId)?.hostFingerprint, "fp-mac-001");
    assert.equal(byId.get(host2.getState().hostId)?.hostFingerprint, "fp-win-002");

    const phoneKeys = generateX25519KeyPair();
    phone.send(JSON.stringify({
      type: "account.connect",
      hostId: host1.getState().hostId,
      deviceId: "ios-switch-1",
      deviceName: "测试 iPhone",
      devicePublicKey: phoneKeys.publicKeyBase64,
    }));
    const pend1 = await waitMsg(msgs, (m) => m.type === "account.connectPending");
    await host1.approvePendingDevice(pend1.reqId, { workspaces: [tmpDir] });
    const conn1 = await waitMsg(msgs, (m) => m.type === "account.connected");
    assert.equal(conn1.hostId, host1.getState().hostId);
    assert.equal(conn1.hostFingerprint, "fp-mac-001");

    // 切换到第 2 台主机后，主机 2 也需独立核准；核准后主机 1 设备应离线，主机 2 设备应在线
    phone.send(JSON.stringify({
      type: "account.connect",
      hostId: host2.getState().hostId,
      deviceId: "ios-switch-2",
      deviceName: "测试 iPhone",
      devicePublicKey: phoneKeys.publicKeyBase64,
    }));
    const pend2 = await waitMsg(msgs, (m) => m.type === "account.connectPending");
    await host2.approvePendingDevice(pend2.reqId, { workspaces: [tmpDir] });
    const conn2 = await waitMsg(msgs, (m) => m.type === "account.connected");
    assert.equal(conn2.hostId, host2.getState().hostId);
    assert.equal(conn2.hostFingerprint, "fp-win-002");

    for (let i = 0; i < 40; i++) {
      const h1Online = host1.getState().devices.some((d) => d.online);
      const h2Online = host2.getState().devices.some((d) => d.online);
      if (!h1Online && h2Online) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(host1.getState().devices.some((d) => d.online), false);
    assert.equal(host2.getState().devices.some((d) => d.online), true);
  } finally {
    phone?.close();
    await host1?.stop();
    await host2?.stop();
    await relay.close();
    jwksServer.closeAllConnections?.();
    await new Promise((r) => jwksServer.close(r));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("machineFingerprint hashes stably, resets copied stateFile, and upgrades legacy state cleanly", async () => {
  const fp1 = hashMachineFingerprint("darwin", "ABC-123");
  const fp2 = hashMachineFingerprint("darwin", "abc-123 ");
  assert.equal(fp1, fp2);
  assert.match(fp1, /^[0-9a-f]{32}$/);
  assert.notEqual(fp1, "ABC-123");
  assert.equal(hashMachineFingerprint("darwin", "  "), "");

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-fp-"));
  const stateFile = path.join(tmpDir, "remote-relay.json");
  const baseDeps = {
    stateFile,
    appVersion: "0.5.0",
    platform: "darwin",
    readSettings: async () => ({ remoteRelay: { enabled: false, relayUrl: "", hostName: "测试机" } }),
    getHostInfo: async () => ({}),
    listSessions: async () => [],
    getSession: async () => null,
    createSession: async () => ({}),
    sendAgentPrompt: async () => ({ ok: true }),
    cancelAgent: async () => ({ ok: true }),
    resolveApproval: async () => ({ ok: true }),
    resolveQuestion: async () => ({ ok: true }),
    listInbox: async () => [],
    resolveInbox: async () => ({ ok: true }),
    listWorkspaceFiles: async () => [],
    readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
  };

  try {
    // 1. 机器 A 首次生成并写入指纹
    const mgrA = createRemoteRelayManager({ ...baseDeps, machineFingerprint: "fp-machine-a" });
    await mgrA.start();
    const hostIdA = mgrA.getState().hostId;
    assert.equal(mgrA.getState().hostFingerprint, "fp-machine-a");
    await mgrA.stop();

    // 写入一条模拟已配对设备，验证跨机拷贝后会清空
    const savedA = JSON.parse(await fs.readFile(stateFile, "utf8"));
    savedA.devices = [{ deviceId: "dev-a", deviceName: "A的手机", publicKey: "pk", tokenHash: "0".repeat(64), pairedAt: new Date().toISOString() }];
    await fs.writeFile(stateFile, JSON.stringify(savedA, null, 2), "utf8");

    // 2. 机器 B 读到同一份拷贝的 stateFile -> 自动重建新 hostId、清空 devices、更新指纹
    const mgrB = createRemoteRelayManager({ ...baseDeps, machineFingerprint: "fp-machine-b" });
    await mgrB.start();
    const hostIdB = mgrB.getState().hostId;
    assert.notEqual(hostIdB, hostIdA);
    assert.equal(mgrB.getState().hostFingerprint, "fp-machine-b");
    assert.equal(mgrB.getState().devices.length, 0);
    await mgrB.stop();

    // 3. 老格式配置无 machineFingerprint -> 保留原 hostId 与 devices，仅补写指纹
    const legacyKeys = generateX25519KeyPair();
    const legacyHostId = "legacy-host-id-1234";
    const legacyState = {
      hostId: legacyHostId,
      hostSecret: "s".repeat(64),
      privateKeyPem: legacyKeys.privateKeyPem,
      publicKeyBase64: legacyKeys.publicKeyBase64,
      devices: [{ deviceId: "legacy-dev", deviceName: "旧手机", publicKey: "pk", tokenHash: "1".repeat(64), pairedAt: new Date().toISOString() }],
    };
    await fs.writeFile(stateFile, JSON.stringify(legacyState, null, 2), "utf8");

    const mgrLegacy = createRemoteRelayManager({ ...baseDeps, machineFingerprint: "fp-machine-c" });
    await mgrLegacy.start();
    assert.equal(mgrLegacy.getState().hostId, legacyHostId);
    assert.equal(mgrLegacy.getState().devices.length, 1);
    assert.equal(mgrLegacy.getState().hostFingerprint, "fp-machine-c");
    await mgrLegacy.stop();

    const upgraded = JSON.parse(await fs.readFile(stateFile, "utf8"));
    assert.equal(upgraded.hostId, legacyHostId);
    assert.equal(upgraded.machineFingerprint, "fp-machine-c");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("readWorkspaceFile returns expected mimeType and text/binary classification for htm, svg, and pdf", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-preview-mime-"));
  try {
    const htmContent = "<h1>Hello</h1>";
    const svgContent = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>';
    const pdfBytes = Buffer.from("%PDF-1.4\n%fake\n");
    await fs.writeFile(path.join(tmpDir, "index.htm"), htmContent, "utf8");
    await fs.writeFile(path.join(tmpDir, "diagram.svg"), svgContent, "utf8");
    await fs.writeFile(path.join(tmpDir, "report.pdf"), pdfBytes);

    const handlers = createDesktopRemoteRelayHandlers({
      ctx: { sessions: {}, inbox: { list: async () => [] }, scheduler: { cancelForSession: async () => {} } },
      userDataDir: tmpDir,
      appVersion: "0.0.0-test",
      readSettings: async () => ({}),
      readAllSessions: async () => [],
      readPinnedWorkspaces: async () => [],
      activeAgents: new Map(),
      isSessionBusy: () => false,
      executeAgentRun: async () => ({ ok: true }),
      getMainWindow: () => null,
      broadcastSessionsUpdated: () => {},
      broadcastInboxChanged: () => {},
    });

    const htmRes = await handlers.readWorkspaceFile({ workspacePath: tmpDir, filePath: "index.htm" });
    assert.equal(htmRes.mimeType, "text/html");
    assert.equal(htmRes.isBinary, false);
    assert.equal(htmRes.contentText, htmContent);

    const svgRes = await handlers.readWorkspaceFile({ workspacePath: tmpDir, filePath: "diagram.svg" });
    assert.equal(svgRes.mimeType, "image/svg+xml");
    assert.equal(svgRes.isBinary, false);
    assert.equal(svgRes.contentText, svgContent);

    // 默认策略下 readWorkspaceFile 拒绝直接下发 PDF 原件二进制，防止旧版客户端绕过预览
    await assert.rejects(
      () => handlers.readWorkspaceFile({ workspacePath: tmpDir, filePath: "report.pdf" }),
      /默认不提供原件下载/,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("concurrent startup setAuthService, start, and syncSettings avoid ENOENT tmp races and false lock", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-concurrent-init-"));
  const stateFile = path.join(tmpDir, "remote-relay.json");
  const fakeSecretStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${String(plain)}`, "utf8"),
    decryptString: (buf) => {
      const text = Buffer.from(buf).toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("bad cipher");
      return text.slice(4);
    },
  };
  const authService = {
    getState: () => ({ status: "logged-in", user: { sub: "user-linux-1", name: "测试用户" }, issuer: "https://auth.example.com" }),
    onChange: () => () => {},
  };

  try {
    const mgr = createRemoteRelayManager({
      stateFile,
      appVersion: "0.5.0",
      platform: "linux",
      machineFingerprint: "fp-linux-concurrent",
      secretStorage: fakeSecretStorage,
      readSettings: async () => ({ remoteRelay: { enabled: false, relayUrl: "", hostName: "gdy-kylin" } }),
      getHostInfo: async () => ({}),
      listSessions: async () => [],
      getSession: async () => null,
      createSession: async () => ({}),
      sendAgentPrompt: async () => ({ ok: true }),
      cancelAgent: async () => ({ ok: true }),
      resolveApproval: async () => ({ ok: true }),
      resolveQuestion: async () => ({ ok: true }),
      listInbox: async () => [],
      resolveInbox: async () => ({ ok: true }),
      listWorkspaceFiles: async () => [],
      readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
    });

    // 模拟宿主插件加载时 setAuthService 与 start 并发触发，外加多次并发 syncSettings
    mgr.setAuthService(authService);
    await Promise.all([
      mgr.start(),
      mgr.syncSettings(),
      mgr.syncSettings(),
      mgr.syncSettings(),
    ]);

    const publicState = mgr.getState();
    assert.equal(publicState.secretStorageLocked, undefined);
    assert.equal(publicState.secretStorageStatus, "encrypted");
    assert.equal(publicState.lastError, "");

    const files = await fs.readdir(tmpDir);
    assert.ok(files.includes("remote-relay.json"));
    assert.deepEqual(files.filter((f) => f.endsWith(".tmp")), []);

    let saved = JSON.parse(await fs.readFile(stateFile, "utf8"));
    const deadline = Date.now() + 2000;
    while (!saved.accountStates?.["user-linux-1"] && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
      saved = JSON.parse(await fs.readFile(stateFile, "utf8"));
    }
    const finalFiles = await fs.readdir(tmpDir);
    assert.deepEqual(finalFiles.filter((f) => f.endsWith(".tmp")), []);
    assert.equal(saved.schemaVersion, 2);
    assert.equal(saved.secretsEncrypted, true);
    assert.equal(saved.accountStates?.["user-linux-1"]?.hostSecretEncrypted, true);

    await mgr.stop();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("手机处理过程保留所有步骤、说明、耗时、子任务与完整输出，按桌面规则恢复旧消息", async () => {
  const activities = Array.from({ length: 89 }, (_, index) => ({
    id: "a" + index, kind: "run_command", title: "命令 " + index, status: "success", detail: "结果 " + index,
  }));
  const longOutput = "完整的命令结果".repeat(120) + "最后一行";
  activities[0] = { id: "a0", kind: "thinking", status: "success", title: "思考过程",
    detail: "记录".repeat(4500), durationMs: 8000, commentary: "开始核对" };
  activities[1].children = [{ id: "nested", kind: "read_file", title: "子任务", status: "success",
    commentary: "子任务说明", detail: longOutput, privateField: "不下发" }];
  activities[88].detail = longOutput;
  const reply = { role: "assistant", content: "原表已核对", tool_calls: [{ function: { name: "read_file" } }] };
  const message = { id: "m1", role: "assistant", content: "完成", activities, durationMs: 10000,
    reasoning: "汇总".repeat(4000), plan: [{ title: "核对", status: "completed" }] };
  const old = { id: "m2", role: "assistant", activities: [{ id: "old", kind: "thinking", status: "success" }], executedMessages: [reply] };
  const session = { id: "s", workspacePath: "/project", messages: [message, old] };
  const handlers = createDesktopRemoteRelayHandlers({
    ctx: { sessions: { getAsync: async () => session } }, activeAgents: new Map(),
    readSettings: async () => ({}), isSessionBusy: () => false,
  });
  const { messages: [result, legacy] } = await handlers.getSession("s");
  assert.equal(result.activities.length, 89);
  assert.deepEqual(result.activities.map(a => a.id), activities.map(a => a.id));
  assert.equal(result.activities[0].durationMs, 8000);
  assert.equal(result.activities[0].commentary, "开始核对");
  assert.equal(result.activities[0].detail, activities[0].detail);
  assert.equal(result.reasoning, message.reasoning);
  assert.equal(result.durationMs, 10000);
  assert.deepEqual(result.plan, message.plan);
  assert.equal(result.activities[1].children[0].detail, longOutput);
  assert.equal(result.activities[1].children[0].commentary, "子任务说明");
  assert.equal(result.activities[1].children[0].privateField, undefined);
  assert.equal(result.activities.at(-1).detail, longOutput);
  assert.equal(legacy.activities[0].commentary, "原表已核对");
  assert.equal(legacy.executedMessages, undefined);
  old.executedMessages.push(reply);
  assert.equal((await handlers.getSession("s")).messages[1].activities[0].commentary, undefined);
});

test("超长处理过程按版本分段读取，保留跨段中文并重新检查权限和敏感信息", async () => {
  const message = { id: "m", role: "assistant", workspacePath: "/project", activities: [
    { id: "a", kind: "thinking", status: "success", title: "开头", commentary: "仅用于过滤测试的私密字串", detail: "文字🙂".repeat(70000) + "尾部" }
  ] };
  const session = { id: "s", workspacePath: "/project", messages: [message] };
  const handlers = createDesktopRemoteRelayHandlers({
    ctx: { sessions: { getAsync: async () => session } }, activeAgents: new Map(),
    readSettings: async () => ({}), isSessionBusy: () => false,
  });
  const caller = { effective: { workspaces: ["/project"], actions: { sendMessages: true } },
    policy: { sensitivePatterns: [{ id: "test", pattern: "仅用于过滤测试的私密字串", action: "block" }] } };
  const { processVersion, totalActivities } = (await handlers.getSession("s", caller)).messages[0];
  assert.ok(processVersion);
  assert.equal(totalActivities, 1);
  const read = offset => handlers.readProcess("s", "m", processVersion, offset, caller);
  await assert.rejects(read(-1), /读取位置/);
  const first = await read(0);
  const bytes = Buffer.from(first.chunk, "base64");
  assert.ok(bytes.length < first.totalBytes);
  const second = await read(bytes.length);
  const process = JSON.parse(Buffer.concat([bytes, Buffer.from(second.chunk, "base64")]).toString());
  assert.equal(process.activities[0].detail, message.activities[0].detail);
  assert.doesNotMatch(process.activities[0].commentary, /仅用于过滤测试的私密字串/);
  message.activities[0].title = "新版本";
  await assert.rejects(read(bytes.length), /已更新/);
  caller.effective.workspaces = ["/other"];
  await assert.rejects(read(0), /无权访问/);
});
