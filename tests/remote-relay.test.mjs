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
} from "../electron/remote-e2ee.mts";
import {
  createRemoteRelayManager,
  normalizeRemoteRelayUrl,
  resolveEffectiveRelayUrl,
  resolveQrRelayUrl,
} from "../electron/remote-relay.mts";
import { createDesktopRemoteRelayHandlers, extractMessageText } from "../electron/remote-relay-desktop.mts";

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

test("resolveEffectiveRelayUrl respects priority: custom > telemetry > default > none", () => {
  assert.deepEqual(
    resolveEffectiveRelayUrl({
      relayUrl: "wss://custom.example.com/relay?token=abc",
      telemetryServiceUrl: "https://safety.example.com",
      defaultRelayUrl: "wss://default.example.com/api/v1/dyworker/relay",
    }),
    { url: "wss://custom.example.com/relay?token=abc", source: "custom" },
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

  const manager = createRemoteRelayManager({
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
  // 等待桌面端完成 host.register
  for (let i = 0; i < 30 && !manager.getState().connected; i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(manager.getState().connected, true);

  const pairState = await manager.createPairCode();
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
  assert.deepEqual(resolvedApprovals[0], { sessionId: "s1", actionId: "act-1", approved: true });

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

  // 吊销设备后客户端应被踢下线
  const afterRevoke = await manager.revokeDevice("ios-dev-1");
  assert.equal(afterRevoke.devices.length, 0);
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
  assert.equal(capturedPayload.approvalMode, "reviewer");
  assert.equal(capturedPayload.demoMode, false);
  assert.ok(broadcastedUpdates.some((u) => u && typeof u === "object" && u.sessionId === "s-live" && u.userMessage?.content === "继续检查"));

  // 模拟 executeAgentRun 返回失败：必须向手机推送带 reason 的 agent-finished 事件
  runMock = async () => ({ ok: false, error: "模型配额不足" });
  await handlers.sendAgentPrompt({ sessionId: "s-live", prompt: "触发报错" });
  await new Promise((r) => setTimeout(r, 30));
  const errEvent = emittedEvents.find((e) => e.event?.type === "agent-finished" && e.event?.result?.status === "error");
  assert.ok(errEvent);
  assert.equal(errEvent.event.result.reason, "模型配额不足");

  await fs.rm(tmpDir, { recursive: true, force: true });
});
