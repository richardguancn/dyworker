import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createQqBotClient } from "../electron/channels/qq-bot.mts";
import { createFeishuClient, encodePbFrame } from "../electron/channels/feishu.mts";
import { createWechatChannel } from "../electron/channels/wechat.mts";
import { CLI_VERSION, runCli } from "../packages/cli/src/index.mts";
import { createServeApp } from "../packages/cli/src/commands/serve.mts";
import { openDirectStore } from "../packages/cli/src/remote/state.mts";
import { startDirectChannels } from "../packages/cli/src/remote/service.mts";

const bin = fileURLToPath(new URL("../packages/cli/bin/dyw.mjs", import.meta.url));
const scratch = async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "dyw-channel-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
};
const call = async (home, args, env = {}, code = 0) => {
  let out = "", error = "";
  const result = await runCli(["--home", home, "--json", ...args], {
    env, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { error += s; } },
  });
  assert.equal(result, code, error);
  return result ? error : JSON.parse(out);
};
const fixtureEnv = {
  DYWORKER_QQ_APP_ID: "app-1",
  DYWORKER_QQ_APP_SECRET: "only-for-test",
};
const message = (text, id, overrides = {}) => ({
  channel: "qq", userId: "user-1", chatId: "user-1", chatType: "dm", text,
  messageId: id, sentAt: Date.now(), ...overrides,
});
const receipt = (text) => text.match(/confirm \w+ ([0-9a-f]{32})$/)[1];

test("0.4.2: package/lock/bin 一致；纯渠道不继承桌面凭据，拒绝不安全 HTTP 组合", async (t) => {
  const home = await scratch(t);
  const pkg = JSON.parse(await readFile(new URL("../packages/cli/package.json", import.meta.url)));
  const lock = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url)));
  assert.equal(pkg.version, CLI_VERSION);
  assert.equal(lock.packages["packages/cli"].version, CLI_VERSION);
  assert.equal(execFileSync(process.execPath, [bin, "--version"], { encoding: "utf8" }).trim(), CLI_VERSION);
  await writeFile(path.join(home, "settings.json"), JSON.stringify({
    channels: { qq: { enabled: true, appId: "desktop", appSecret: "test" } },
  }));
  assert.ok((await call(home, ["channel", "status"])).every((row) => !row.enabled));
  assert.match(await call(home, ["channel", "run"], {}, 1), /未启用/);
  assert.match(await call(home, ["auth", "channel", "wechat", "--qr"], {}, 2), /交互终端/);
  assert.match(await call(home, ["channel", "run"], {
    DYWORKER_WECHAT_USER_ID: "wx", DYWORKER_WECHAT_TOKEN: "tok", DYWORKER_WECHAT_BASE_URL: "https://invalid.example",
  }, 1), /官方/);
  for (const input of [{ token: "short" }, { token: "z".repeat(32), listenHost: "0.0.0.0" },
    { token: "z".repeat(32), allowInsecureNoAuth: true }]) {
    await assert.rejects(createServeApp({ ...input, enableChannels: true }), /serve --channels/);
  }
});

test("私聊绑定需两端确认：有效期、旧回执、错误身份、跨进程防重放和限流", async (t) => {
  const home = await scratch(t);
  let now = Date.now();
  let db = openDirectStore(home, () => now);
  t.after(() => db.close());
  const take = (text, id, overrides = {}) => db.accept("qq", "bot", message(text, id, { sentAt: now, ...overrides }));
  const old = db.bind("qq", "bot");
  now += 301_000;
  assert.equal(take("/bind " + old, "old"), null);
  const first = db.bind("qq", "bot");
  const proof = receipt(take("/bind " + first, "first").text);
  assert.equal(take("/status", "pending"), null);
  const second = db.bind("qq", "bot");
  const expected = receipt(take("/bind " + second, "second").text);
  assert.equal(take("/bind " + second, "third", { userId: "other" }), null);
  assert.throws(() => db.confirm("qq", "bot", proof), /回执/);
  assert.throws(() => db.confirm("qq", "wrong-bot", expected), /回执/);
  db.confirm("qq", "bot", expected);
  assert.throws(() => db.confirm("qq", "bot", expected), /回执/);
  assert.throws(() => db.bind("qq", "bot"), /已绑定/);
  for (const wrong of [{ channel: "feishu" }, { userId: "user-2" }, { chatId: "other" },
    { media: [{}] }, { chatType: "group" }, { messageId: "" }, { sentAt: now - 302_000 },
    { sentAt: now + 40_000 }, { sentAt: NaN }]) assert.equal(take("/status", "x", wrong), null);
  assert.match(take("/remember 测试记忆", "saved").text, /已记住/);
  db.close();
  db = openDirectStore(home, () => now);
  assert.equal(take("/remember 测试记忆", "saved"), null);
  assert.match(take("/recall", "fetch").text, /测试记忆/);
  assert.match(take("/remember 密码=demo", "secret").text, /不要包含/);
  assert.equal(db.accept("qq", "other", message("/recall", "q")), null);
  for (let n = 0; n < 5; n++) assert.equal(take("/ask 测试", "ask" + n).question, "测试");
  assert.equal(take("/ask 测试", "quota"), null);
  if (process.platform !== "win32") {
    const dir = path.join(home, "cli-private");
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal((await stat(path.join(dir, "channels.sqlite"))).mode & 0o777, 0o600);
  }
});

test("真实三渠道私聊解析在媒体下载前过滤群聊、附件、同名账号与非文本", async (t) => {
  const delivered = [];
  const common = {
    appId: "app@1", appSecret: "test", privateTextOnly: true,
    onMessage: (msg) => delivered.push(msg),
    mediaDir: await scratch(t), fetchImpl: async () => { assert.fail("unexpected network"); },
  };
  const qq = createQqBotClient(common);
  const data = { author: { user_openid: "a" }, id: "msg1", timestamp: new Date().toISOString(), content: "/status" };
  for (const evt of ["DIRECT_MESSAGE_CREATE", "GROUP_AT_MESSAGE_CREATE", "C2C_MESSAGE_CREATE"]) {
    qq._handleEvent(JSON.stringify({ op: 0, t: evt, d: data }));
    qq._handleEvent(JSON.stringify({ op: 0, t: evt, d: { ...data, attachments: [{ url: "https://invalid.example/" }] } }));
  }
  const feishu = createFeishuClient(common);
  const incoming = (chat_type, message_type, app_id = "app@1") => encodePbFrame({
    seqId: 1n, logId: 2n, method: 1, service: 1, headers: [{ key: "type", value: "event" }],
    payload: Buffer.from(JSON.stringify({
      header: { event_type: "im.message.receive_v1", app_id },
      event: {
        sender: { sender_type: "user", sender_id: { open_id: "b" } },
        message: { chat_type, message_type, chat_id: "chat", message_id: "msg2", create_time: String(Date.now()),
          content: JSON.stringify({ text: "/status", image_key: "test" }) },
      },
    })),
  });
  feishu._handleFrameData(incoming("group", "text"));
  feishu._handleFrameData(incoming(undefined, "text"));
  feishu._handleFrameData(incoming("p2p", "text", "wrong"));
  feishu._handleFrameData(incoming("p2p", "image"));
  feishu._handleFrameData(incoming("p2p", "text"));
  const bot = Object.assign(new EventEmitter(), { start() {}, end() {} });
  const wechat = createWechatChannel({
    ...common, token: "wx1", userId: "c",
    createBotImpl(opts) { assert.equal(opts.stateRoot, ""); assert.equal(opts.debug, false); return bot; },
  });
  await wechat.start();
  const ctx = {
    fromUserId: "c", message: { id: "msg3", kind: "text", text: "/status", createdAtMs: Date.now() },
    rawMessage: { message_type: 1, item_list: [{ type: 1 }], from_user_id: "c", context_token: "ctx" },
  };
  bot.emit("message", { ...ctx, rawMessage: { ...ctx.rawMessage, group_id: "group1" } });
  bot.emit("message", { ...ctx, rawMessage: { ...ctx.rawMessage, from_user_id: "other" } });
  bot.emit("message", { ...ctx, message: { ...ctx.message, kind: "file" } });
  bot.emit("message", ctx);
  await wechat.stop();
  await delay(10);
  assert.deepEqual(delivered.map((m) => [m.channel, m.userId, m.text]),
    [["qq", "a", "/status"], ["feishu", "b", "/status"], ["wechat", "c", "/status"]]);
  assert.ok(delivered.every((m) => Number.isSafeInteger(m.sentAt)));
  assert.deepEqual(await readdir(common.mediaDir), []);
});

test("三渠道独立绑定、记忆和撤销；无工具问答不看工作区或已保存记忆，撤销丢弃迟到的结果", async (t) => {
  const home = await scratch(t);
  const env = {
    ...fixtureEnv, DYWORKER_FEISHU_APP_ID: "app-1", DYWORKER_FEISHU_APP_SECRET: "only-for-test",
    DYWORKER_WECHAT_USER_ID: "user-1", DYWORKER_WECHAT_TOKEN: "wx-test",
    DYWORKER_CHANNEL_CHAT: "1", DYWORKER_CHANNEL_MODEL: "test-only", DYWORKER_CHANNEL_API_KEY: "test-model-key",
    DYWORKER_CHANNEL_CHAT_URL: "https://model.invalid/v1/chat/completions", DYWORKER_APPROVAL_MODE: "full-access",
  };
  const reply = [], active = {}, requests = [];
  let log = "";
  let resume;
  const waiting = new Promise((resolve) => { resume = resolve; });
  let started;
  const processing = new Promise((resolve) => { started = resolve; });
  const opts = {
    env, userDataDir: home, stderr: { write: (s) => { log += s; } },
    clients: Object.fromEntries(["qq", "wechat", "feishu"].map((id) => [id, (args) => {
      assert.equal(args.privateTextOnly, true);
      active[id] = args.onMessage;
      return { async start() {}, async stop() {}, async sendText(msg, text) { reply.push({ id, msg, text }); } };
    }])),
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), init });
      const question = JSON.parse(init.body).messages.at(-1).content;
      if (question === "正在解绑") { started(); await waiting; }
      const message = question === "工具调用" ? { tool_calls: [{}], content: "错误文本" } : { content: "纯文本" };
      return Response.json({ choices: [{ message }] });
    },
  };
  let service = await startDirectChannels(opts);
  t.after(() => service.stopAll());
  await assert.rejects(startDirectChannels(opts), /不能重复/);
  let sequence = 0;
  const send = async (channel, text, overrides) => {
    const count = reply.length;
    await active[channel](message(text, String(sequence++), { channel, ...overrides }));
    return reply[count]?.text;
  };
  for (const id of Object.keys(active)) {
    assert.equal(await send(id, "/ask 无权"), undefined);
    const { code } = await call(home, ["channel", "bind", id], env);
    const proof = receipt(await send(id, "/bind " + code));
    assert.equal(await send(id, "/status"), undefined);
    await call(home, ["channel", "confirm", id, proof], env);
    assert.match(await send(id, "/status"), /在线/);
    assert.match(await send(id, "/remember " + id + "-私密偏好"), /已记住/);
    assert.equal(await send(id, "/recall", { userId: "other" }), undefined);
  }
  await service.stopAll();
  service = await startDirectChannels(opts);
  const noteIds = {};
  for (const id of Object.keys(active)) {
    const note = await send(id, "/recall");
    noteIds[id] = note.match(/^#(\d+)/)[1];
    assert.match(note, new RegExp("^#\\d+ " + id + "-私密偏好$"));
    assert.match(await send(id, "1"), /不接受远程审批/);
    assert.match(await send(id, "帮我运行终端命令并发送 @文件"), /不接受远程审批/);
  }
  assert.equal(requests.length, 0);
  assert.match(await send("qq", "/forget " + noteIds.feishu), /未找到/);
  assert.match(await send("qq", "/forget " + noteIds.qq), /已删除/);
  assert.equal(await send("feishu", "/ask @README.md"), "纯文本");
  assert.equal(requests[0].url, env.DYWORKER_CHANNEL_CHAT_URL);
  assert.equal(requests[0].init.redirect, "error");
  const body = JSON.parse(requests[0].init.body);
  assert.deepEqual(body.messages.at(-1), { role: "user", content: "@README.md" });
  assert.equal(body.tools, undefined);
  assert.doesNotMatch(requests[0].init.body, /私密偏好|only-for-test/);
  assert.match(await send("wechat", "/ask 工具调用"), /未执行工具/);
  const inflight = send("qq", "/ask 正在解绑");
  await processing;
  await call(home, ["channel", "unbind", "qq"], env);
  resume();
  assert.equal(await inflight, undefined);
  assert.equal(await send("qq", "/status"), undefined);
  await call(home, ["channel", "unbind", "feishu"], env);
  const { code } = await call(home, ["channel", "bind", "feishu"], env);
  const proof = receipt(await send("feishu", "/bind " + code));
  await call(home, ["channel", "confirm", "feishu", proof], env);
  assert.match(await send("feishu", "/recall"), /没有匹配/);
  assert.doesNotMatch(log, /私密偏好|only-for-test|test-model-key/);
  assert.deepEqual(await readdir(home), ["cli-private"]);
});

test("真实 dyw channel run：隔离假网关，进程收到 SIGTERM 正常退出，重启可重新获得锁", { timeout: 15000 }, async (t) => {
  const home = await scratch(t);
  const fake = path.join(home, "transport.mjs");
  await writeFile(fake, [
    'globalThis.fetch = async (url) => {',
    '  if (url === "https://bots.qq.com/app/getAppAccessToken") return Response.json({ access_token:"fixture" });',
    '  if (url === "https://api.sgroup.qq.com/gateway") return Response.json({ url:"wss://api.sgroup.qq.com/ws" });',
    '  throw new Error("Unexpected request");',
    '};',
    'globalThis.WebSocket = class {',
    '  constructor() { this.timer = setInterval(() => {}, 1000); }',
    '  close() { clearInterval(this.timer); process.stderr.write("transport-closed\\n"); }',
    '};',
  ].join("\n"));
  for (let attempt = 0; attempt < 2; attempt++) {
    const child = spawn(process.execPath, ["--import", fake, bin, "--home", home, "channel", "run"], {
      env: { ...fixtureEnv, PATH: process.env.PATH, HOME: home }, stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
    let log = "";
    const done = once(child, "exit");
    child.stderr.on("data", (chunk) => {
      log += chunk;
      if (log.includes("纯渠道服务已启动") && !child.killed) child.kill("SIGTERM");
    });
    assert.deepEqual(await done, [0, null], log);
    assert.match(log, /transport-closed/);
    assert.doesNotMatch(log, /only-for-test|fixture|无头服务已启动/);
  }
});
