import assert from "node:assert/strict";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildChannelUserContent,
  createChannelExtraToolRouter,
  createServeApp,
} from "../packages/cli/src/commands/serve.mts";
import { saveCliCredential } from "../packages/cli/src/credentials.mts";
import { createHeadlessHost } from "../packages/cli/src/headless-host.mts";

async function makeDirs(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-serve-home-"));
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-serve-ws-"));
  t.after(async () => {
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  });
  return { home, ws };
}

test("dyw serve：非回环无令牌拒绝启动；回环服务支持鉴权、流式 SSE 与远程收件箱审批", async (t) => {
  const { home, ws } = await makeDirs(t);
  const env = {
    DYWORKER_HOME: home,
    DYWORKER_API_KEY: "sk-serve",
    DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
    DYWORKER_MODEL: "mock-model",
  };
  const host = await createHeadlessHost({ userDataDir: home, env });
  let app = null;
  t.after(async () => {
    await app?.stop().catch(() => {});
    await host.dispose();
  });

  // 1. 安全限制：监听 0.0.0.0 无 token 应拒绝启动
  await assert.rejects(
    () =>
      createServeApp({
        host,
        defaultWorkspacePath: ws,
        listenHost: "0.0.0.0",
        port: 0,
      }),
    /安全限制/,
  );

  // 2. 启动带 Bearer token 的服务
  await fs.writeFile(path.join(ws, "target.txt"), "delete me", "utf8");
  const mockFetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (String(body.messages?.[0]?.content || "").includes("审批说明撰写助手")) {
      return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: "- 删除文件" } }] }) };
    }
    const hasToolResult = body.messages.some((m) => m.role === "tool");
    if (!hasToolResult) {
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: "tc-srv-del",
                    type: "function",
                    function: { name: "delete_file", arguments: JSON.stringify({ path: "target.txt" }) },
                  },
                ],
              },
            },
          ],
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { role: "assistant", content: "已完成文件删除。" } }] }),
    };
  };

  app = await createServeApp({
    host,
    defaultWorkspacePath: ws,
    listenHost: "127.0.0.1",
    port: 0,
    token: "secret-token",
    fetchImpl: mockFetchImpl,
    stderr: { write: () => true },
  });

  // /health 免鉴权，/v1/runs 需鉴权
  const healthRes = await fetch(`${app.baseUrl}/health`);
  assert.equal(healthRes.status, 200);
  const unauthRes = await fetch(`${app.baseUrl}/v1/sessions`);
  assert.equal(unauthRes.status, 401);

  // 异步发起需审批任务，等待收件箱出现 pending 审批条目后远程放行
  const runRes = await fetch(`${app.baseUrl}/v1/runs`, {
    method: "POST",
    headers: {
      Authorization: "Bearer secret-token",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      prompt: "删除 target.txt",
      workspacePath: ws,
      approvalMode: "interactive",
    }),
  });
  assert.equal(runRes.status, 202);
  const { runId } = await runRes.json();

  // 轮询收件箱直到出现审批条目
  let pendingItem = null;
  for (let i = 0; i < 40; i += 1) {
    const inboxRes = await fetch(`${app.baseUrl}/v1/inbox`, {
      headers: { Authorization: "Bearer secret-token" },
    });
    const inboxJson = await inboxRes.json();
    pendingItem = inboxJson.items.find((x) => x.status === "pending");
    if (pendingItem) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.ok(pendingItem, "应产生待审批收件箱条目");

  const resolveRes = await fetch(`${app.baseUrl}/v1/inbox/${pendingItem.id}/resolve`, {
    method: "POST",
    headers: {
      Authorization: "Bearer secret-token",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ approved: true }),
  });
  assert.equal(resolveRes.status, 200);

  // 等待任务完成
  let finalRun = null;
  for (let i = 0; i < 40; i += 1) {
    const detailRes = await fetch(`${app.baseUrl}/v1/runs/${runId}`, {
      headers: { Authorization: "Bearer secret-token" },
    });
    finalRun = await detailRes.json();
    if (finalRun.status === "done") break;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(finalRun.status, "done");
  assert.ok(finalRun.finalText.includes("已完成文件删除"));

  // SSE 流式接口验证
  const sseRes = await fetch(`${app.baseUrl}/v1/runs/${runId}/events`, {
    headers: { Authorization: "Bearer secret-token" },
  });
  assert.equal(sseRes.status, 200);
  const sseBody = await sseRes.text();
  assert.ok(sseBody.includes("event: finished"));
});

test("dyw serve：任务持久化重启恢复、maxRetainedRuns 淘汰、webhookUrl 回调与 OpenAI /v1/chat/completions 兼容端点", async (t) => {
  const { home, ws } = await makeDirs(t);
  const env = {
    DYWORKER_HOME: home,
    DYWORKER_API_KEY: "sk-serve-v2",
    DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
    DYWORKER_MODEL: "mock-model",
    DYWORKER_FEISHU_APP_ID: "fs-id",
    DYWORKER_FEISHU_APP_SECRET: "fs-sec",
  };

  const webhookCalls = [];
  const mockLlm = async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { role: "assistant", content: "服务端处理结果 OK" } }] }),
  });
  const mockWebhook = async (url, opts) => {
    webhookCalls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200 };
  };

  const host1 = await createHeadlessHost({ userDataDir: home, env });
  assert.equal(host1.runtimeConfig.settings.channels.feishu.appId, "fs-id");
  const app1 = await createServeApp({
    host: host1,
    defaultWorkspacePath: ws,
    listenHost: "127.0.0.1",
    port: 0,
    maxRetainedRuns: 2,
    fetchImpl: mockLlm,
    webhookFetchImpl: mockWebhook,
    stderr: { write: () => true },
  });

  // 1. OpenAI 兼容端点（非流式 + 流式 SSE）
  const chatRes = await fetch(`${app1.baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "dyworker", messages: [{ role: "user", content: "你好" }] }),
  });
  assert.equal(chatRes.status, 200);
  const chatJson = await chatRes.json();
  assert.equal(chatJson.object, "chat.completion");
  assert.equal(chatJson.choices[0].message.content, "服务端处理结果 OK");

  const streamRes = await fetch(`${app1.baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "dyworker", stream: true, messages: [{ role: "user", content: "流式" }] }),
  });
  assert.equal(streamRes.status, 200);
  const streamText = await streamRes.text();
  assert.ok(streamText.includes("chat.completion.chunk"));
  assert.ok(streamText.includes("data: [DONE]"));

  // 2. 带 webhookUrl 的 /v1/runs（同时触发 maxRetainedRuns=2 淘汰前两条）
  const runRes = await fetch(`${app1.baseUrl}/v1/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "触发回调", webhookUrl: "https://hooks.example.com/callback" }),
  });
  assert.equal(runRes.status, 202);
  const { runId: webhookRunId } = await runRes.json();

  for (let i = 0; i < 40; i += 1) {
    if (webhookCalls.some((c) => c.body?.event === "run.finished" && c.body?.runId === webhookRunId)) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(webhookCalls.some((c) => c.url === "https://hooks.example.com/callback" && c.body.status === "done"));

  await app1.stop();
  await host1.dispose();

  // 3. 重启后从 cli-serve-runs.json 恢复且最多保留 maxRetainedRuns 条
  const host2 = await createHeadlessHost({ userDataDir: home, env });
  const app2 = await createServeApp({
    host: host2,
    defaultWorkspacePath: ws,
    listenHost: "127.0.0.1",
    port: 0,
    maxRetainedRuns: 2,
    fetchImpl: mockLlm,
    stderr: { write: () => true },
  });
  t.after(async () => {
    await app2.stop();
    await host2.dispose();
  });

  const listRes = await fetch(`${app2.baseUrl}/v1/runs`);
  const listJson = await listRes.json();
  assert.equal(listJson.runs.length, 2);
  assert.ok(listJson.runs.some((r) => r.runId === webhookRunId && r.status === "done"));
});

test("serve --scheduler 触发 hooks.runScheduledTask、CORS/models/多轮 chat、SSRF 与 HMAC 验签", async (t) => {
  const { home, ws } = await makeDirs(t);
  const env = {
    DYWORKER_HOME: home,
    DYWORKER_API_KEY: "sk-serve-v3",
    DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
    DYWORKER_MODEL: "mock-model-v3",
  };
  const host = await createHeadlessHost({ userDataDir: home, env });
  const llmBodies = [];
  const webhookEvents = [];
  let app = null;
  t.after(async () => {
    await app?.stop().catch(() => {});
    await host.dispose();
  });

  // 预置一个已到期的定时计划
  await host.ctx.scheduler.save({
    name: "自动巡检",
    prompt: "生成今日巡检摘要",
    workspacePath: ws,
    recurrence: "daily",
    nextRun: new Date(Date.now() - 10_000).toISOString(),
  });

  app = await createServeApp({
    host,
    defaultWorkspacePath: ws,
    listenHost: "127.0.0.1",
    port: 0,
    token: "tok-v3",
    webhookSecret: "wh-secret-123",
    corsOrigin: "https://console.example.com",
    enableScheduler: true,
    fetchImpl: async (_url, opts) => {
      const parsed = JSON.parse(opts.body);
      llmBodies.push(parsed);
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { role: "assistant", content: "巡检与对话完成" } }] }),
      };
    },
    webhookFetchImpl: async (url, opts) => {
      webhookEvents.push({
        url,
        redirect: opts.redirect,
        headers: opts.headers,
        rawBody: opts.body,
        body: JSON.parse(opts.body),
      });
      return { ok: true, status: 200 };
    },
    stderr: { write: () => true },
  });

  // 1. 触发调度器检查，验证 hooks.runScheduledTask 真实执行并落盘 success
  await host.ctx.scheduler.checkDueSchedules({ awaitRun: true });
  const schedules = await host.ctx.scheduler.list();
  assert.equal(schedules[0].lastStatus, "success");
  assert.ok(schedules[0].lastSummary.includes("巡检与对话完成"));

  // 2. CORS OPTIONS 预检免鉴权返回 204
  const optRes = await fetch(`${app.baseUrl}/v1/models`, {
    method: "OPTIONS",
    headers: { Origin: "https://console.example.com" },
  });
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get("access-control-allow-origin"), "https://console.example.com");

  // 3. GET /v1/models（含 cli-credentials.json 中保存的档案模型）
  await saveCliCredential(home, { profile: "extra", model: "cli-profile-model", apiKey: "sk-extra" });
  const modelsRes = await fetch(`${app.baseUrl}/v1/models`, {
    headers: { Authorization: "Bearer tok-v3" },
  });
  assert.equal(modelsRes.status, 200);
  const modelsJson = await modelsRes.json();
  assert.equal(modelsJson.object, "list");
  assert.ok(modelsJson.data.some((m) => m.id === "mock-model-v3"));
  assert.ok(modelsJson.data.some((m) => m.id === "cli-profile-model"));

  // 4. POST /v1/chat/completions 保留 system 与多轮历史消息
  const beforeLen = llmBodies.length;
  const chatRes = await fetch(`${app.baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: "Bearer tok-v3", "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "dyworker",
      messages: [
        { role: "system", content: "你是严谨的政企助手" },
        { role: "user", content: "第一轮问题：预算多少？" },
        { role: "assistant", content: "第一轮回答：100 万" },
        { role: "user", content: "第二轮追问：占比呢？" },
      ],
    }),
  });
  assert.equal(chatRes.status, 200);
  const chatJson = await chatRes.json();
  const chatSessionId = chatJson.dyworker_session_id;
  const sentMsgs = llmBodies[beforeLen].messages;
  assert.ok(sentMsgs.some((m) => m.role === "user" && String(m.content).includes("第一轮问题")));
  assert.ok(sentMsgs.some((m) => m.role === "assistant" && String(m.content).includes("100 万")));
  assert.ok(sentMsgs.some((m) => m.role === "user" && String(m.content).includes("你是严谨的政企助手")));

  // 4b. 传入已有 sessionId 且再次传完整历史 messages 时，不应重复拼接历史消息
  const beforeDedupLen = llmBodies.length;
  const dedupRes = await fetch(`${app.baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: "Bearer tok-v3", "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "dyworker",
      sessionId: chatSessionId,
      messages: [
        { role: "user", content: "第二轮追问：占比呢？" },
        { role: "assistant", content: "巡检与对话完成" },
        { role: "user", content: "第三轮新问题：明细？" },
      ],
    }),
  });
  assert.equal(dedupRes.status, 200);
  const dedupMsgs = llmBodies[beforeDedupLen].messages;
  const round2Count = dedupMsgs.filter((m) => m.role === "user" && String(m.content).includes("第二轮追问")).length;
  assert.equal(round2Count, 1);

  // 4c. 非法 JSON 请求体应返回 400
  const badJsonRes = await fetch(`${app.baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: "Bearer tok-v3", "Content-Type": "application/json" },
    body: "{invalid-json",
  });
  assert.equal(badJsonRes.status, 400);

  // 5. Webhook SSRF 校验拒绝内网地址
  const ssrfRes = await fetch(`${app.baseUrl}/v1/runs`, {
    method: "POST",
    headers: { Authorization: "Bearer tok-v3", "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "SSRF 测试", webhookUrl: "http://169.254.169.254/latest/meta-data" }),
  });
  assert.equal(ssrfRes.status, 400);

  // 6. Webhook HMAC-SHA256 验签 + outputSchema 失败拦截
  const schemaFailRes = await fetch(`${app.baseUrl}/v1/runs`, {
    method: "POST",
    headers: { Authorization: "Bearer tok-v3", "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: "结构化输出",
      webhookUrl: "https://hooks.example.com/signed",
      outputSchema: { type: "object", required: ["code"] },
    }),
  });
  assert.equal(schemaFailRes.status, 202);
  const { runId: failRunId } = await schemaFailRes.json();

  for (let i = 0; i < 40; i += 1) {
    if (webhookEvents.some((w) => w.body?.runId === failRunId && w.body?.event === "run.finished")) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const hookHit = webhookEvents.find((w) => w.body?.runId === failRunId && w.body?.event === "run.finished");
  assert.ok(hookHit);
  assert.equal(hookHit.redirect, "error");
  assert.equal(hookHit.body.status, "error");
  const ts = hookHit.headers["X-DYWorker-Timestamp"];
  const sig = hookHit.headers["X-DYWorker-Signature"];
  assert.ok(ts && sig);
  const expectedSig = `sha256=${crypto.createHmac("sha256", "wh-secret-123").update(`${ts}.${hookHit.rawBody}`).digest("hex")}`;
  assert.equal(sig, expectedSig);
});

test("POST /v1/chat/completions 流式出错时透出错误文本而非静默结束", async (t) => {
  const { home, ws } = await makeDirs(t);
  const host = await createHeadlessHost({
    userDataDir: home,
    env: { DYWORKER_HOME: home },
  });
  const app = await createServeApp({
    host,
    defaultWorkspacePath: ws,
    listenHost: "127.0.0.1",
    port: 0,
    stderr: { write: () => true },
  });
  t.after(async () => {
    await app.stop();
    await host.dispose();
  });

  const res = await fetch(`${app.baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "dyworker", stream: true, messages: [{ role: "user", content: "触发错误" }] }),
  });
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.ok(body.includes("[错误]"));
  assert.ok(body.includes("未配置模型地址或模型名称"));
  assert.ok(body.includes("data: [DONE]"));
});

test("渠道包装路由保留默认工具路由并正确处理入站图片与附件", async (t) => {
  const { home, ws } = await makeDirs(t);
  const host = await createHeadlessHost({ userDataDir: home, env: { DYWORKER_HOME: home } });
  t.after(() => host.dispose());

  const pngPath = path.join(ws, "chart.png");
  await fs.writeFile(
    pngPath,
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"),
  );
  const pdfPath = path.join(ws, "doc.pdf");
  await fs.writeFile(pdfPath, "pdf-stub", "utf8");

  const built = await buildChannelUserContent("请帮我分析", [
    { kind: "image", filePath: pngPath, fileName: "chart.png" },
    { kind: "file", filePath: pdfPath, fileName: "doc.pdf" },
  ]);
  assert.ok(Array.isArray(built.content));
  assert.ok(built.content.some((p) => p.type === "image_url"));
  assert.ok(built.promptText.includes("doc.pdf"));

  const pendingMedia = [];
  const router = createChannelExtraToolRouter({
    host,
    settings: host.runtimeConfig.settings,
    workspacePath: ws,
    sessionId: "sess-ch-1",
    runId: "run-ch-1",
    signal: new AbortController().signal,
    channel: "feishu",
    channelUserId: "ou_123",
    pendingMedia,
  });

  // send_media 正常登记
  const mediaRes = await router("send_media", { path: "chart.png", caption: "图表" });
  assert.equal(mediaRes.ok, true);
  assert.equal(pendingMedia.length, 1);

  // 非 send_media 默认工具（如 list_sessions）应回落到宿主默认路由器，不被拦截
  const sessRes = await router("list_sessions", {});
  assert.equal(sessRes.ok, true);
  await router.dispose();
});

test("POST /v1/runs 拒绝越出工作区的 outputSchema/images 路径并支持流式 SSE 订阅", async (t) => {
  const { home, ws } = await makeDirs(t);
  const outsideSchema = path.join(os.tmpdir(), `dyw-outside-schema-${Date.now()}.json`);
  await fs.writeFile(outsideSchema, JSON.stringify({ type: "object" }), "utf8");
  t.after(() => fs.rm(outsideSchema, { force: true }).catch(() => {}));

  const host = await createHeadlessHost({
    userDataDir: home,
    env: {
      DYWORKER_HOME: home,
      DYWORKER_API_KEY: "sk-sec",
      DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
      DYWORKER_MODEL: "mock-model",
    },
  });
  const app = await createServeApp({
    host,
    defaultWorkspacePath: ws,
    listenHost: "127.0.0.1",
    port: 0,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { role: "assistant", content: "SSE 正常完成" } }] }),
    }),
    stderr: { write: () => true },
  });
  t.after(async () => {
    await app.stop();
    await host.dispose();
  });

  // 1. 越界 outputSchema 路径应拒绝读取
  const badSchemaRes = await fetch(`${app.baseUrl}/v1/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "越界测试", outputSchema: outsideSchema }),
  });
  assert.equal(badSchemaRes.status, 202);
  const { runId: badRunId } = await badSchemaRes.json();
  let badDetail = null;
  for (let i = 0; i < 40; i += 1) {
    const r = await (await fetch(`${app.baseUrl}/v1/runs/${badRunId}`)).json();
    if (r.status === "error") {
      badDetail = r;
      break;
    }
    await new Promise((res) => setTimeout(res, 20));
  }
  assert.ok(badDetail);
  assert.ok(badDetail.error.includes("越出允许的工作区范围"));

  // 2. 流式 POST /v1/runs 正常接收 created 与 finished 事件
  const sseRes = await fetch(`${app.baseUrl}/v1/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "流式测试", stream: true }),
  });
  assert.equal(sseRes.status, 200);
  const sseText = await sseRes.text();
  assert.ok(sseText.includes("event: created"));
  assert.ok(sseText.includes("event: finished"));
  assert.ok(sseText.includes("SSE 正常完成"));
});
