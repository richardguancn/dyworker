import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createHeadlessHost } from "../packages/cli/src/headless-host.mts";
import { runCli } from "../packages/cli/src/index.mts";
import { cliHistoryPath } from "../packages/cli/src/paths.mts";
import {
  appendCliHistory,
  attachEscAbortListener,
  loadCliHistory,
  parseImageSlashArgs,
  resolveEditorCommand,
  rewindSessionMessages,
  runRepl,
  shouldSkipHistoryEntry,
} from "../packages/cli/src/repl.mts";
import { readPipedStdin } from "../packages/cli/src/session-runner.mts";

const execFileAsync = promisify(execFile);

function createCapture() {
  let out = "";
  const stream = new Writable({
    write(chunk, _enc, cb) {
      out += chunk.toString("utf8");
      cb();
    },
  });
  return { stream, text: () => out };
}

async function makeDirs(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-ux-home-"));
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-ux-ws-"));
  t.after(async () => {
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  });
  return { home, ws };
}

const TINY_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

test("输入历史持久化：敏感过滤、连续去重、多行归一化、500 条上限与 0600 权限", async (t) => {
  const { home, ws } = await makeDirs(t);

  assert.equal(shouldSkipHistoryEntry(""), true);
  assert.equal(shouldSkipHistoryEntry("/"), true);
  assert.equal(shouldSkipHistoryEntry("/exit"), true);
  assert.equal(shouldSkipHistoryEntry("dyw auth login --api-key sk-secret"), true);
  assert.equal(shouldSkipHistoryEntry("Authorization: Bearer abcdef123456"), true);
  assert.equal(shouldSkipHistoryEntry("sk-1234567890abcdef1234"), true);
  assert.equal(shouldSkipHistoryEntry("分析代码"), false);

  let hist = await loadCliHistory(home);
  assert.deepEqual(hist, []);

  hist = await appendCliHistory(home, "第一行\n第二行", hist, 3);
  hist = await appendCliHistory(home, "第一行 第二行", hist, 3); // 连续重复不追加
  hist = await appendCliHistory(home, "sk-1234567890abcdef1234", hist, 3); // 密钥跳过
  hist = await appendCliHistory(home, "第二条指令", hist, 3);
  hist = await appendCliHistory(home, "第三条指令", hist, 3);
  hist = await appendCliHistory(home, "第四条指令", hist, 3);
  assert.deepEqual(hist, ["第二条指令", "第三条指令", "第四条指令"]);

  const loaded = await loadCliHistory(home, 3);
  assert.deepEqual(loaded, ["第二条指令", "第三条指令", "第四条指令"]);
  // Windows 上 chmod 不映射为 POSIX 权限位，无法断言 0600
  if (process.platform !== "win32") {
    const stat = await fs.stat(cliHistoryPath(home));
    assert.equal(stat.mode & 0o777, 0o600);
  }

  // runRepl 写入历史（跳过 /exit）
  const host = await createHeadlessHost({
    userDataDir: home,
    env: {
      DYWORKER_HOME: home,
      DYWORKER_API_KEY: "sk-ux",
      DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
      DYWORKER_MODEL: "mock-model",
    },
  });
  t.after(() => host.dispose());

  await runRepl({
    host,
    workspacePath: ws,
    initialSession: { id: "sess-hist-1", title: "历史测试", messages: [] },
    color: false,
    stdin: Readable.from(["/status\n", "/exit\n"]),
    stdout: createCapture().stream,
    stderr: createCapture().stream,
  });
  const afterRepl = await loadCliHistory(home);
  assert.equal(afterRepl.at(-1), "/status");
  assert.equal(afterRepl.includes("/exit"), false);
});

test("交互终端支持 /、@ 菜单和文字、图片粘贴", { timeout: 10000 }, async (t) => {
  const term = process.env.TERM;
  process.env.TERM = "xterm-256color";
  t.after(() => {
    if (term === undefined) delete process.env.TERM;
    else process.env.TERM = term;
  });
  const { home, ws } = await makeDirs(t);
  const host = await createHeadlessHost({
    userDataDir: home,
    env: {
      DYWORKER_HOME: home,
      DYWORKER_API_KEY: "sk-menu",
      DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
      DYWORKER_MODEL: "mock-model",
    },
  });
  t.after(() => host.dispose());
  await host.ctx.sessions.upsert({
    id: "reference-session",
    title: "之前的排查",
    workspacePath: ws,
    messages: [{ role: "assistant", content: "旧会话中的结论", createdAt: new Date().toISOString() }],
  });
  await fs.writeFile(path.join(ws, "带 空格.txt"), "文本文件里的证据");
  await fs.mkdir(path.join(ws, "notes"));
  await fs.writeFile(path.join(ws, "notes", "draft.md"), "文件夹中的内容不自动展开");
  const stdin = new PassThrough();
  stdin.isTTY = true;
  stdin.setRawMode = () => {};
  t.after(() => stdin.end());
  const stdout = createCapture();
  Object.assign(stdout.stream, { isTTY: true, columns: 80, rows: 24 });
  const stderr = createCapture();
  const promptsSeen = [];
  const imageUrl = `data:image/png;base64,${TINY_PNG_BASE64}`;
  let clipboardImage = imageUrl;
  const done = runRepl({
    host,
    workspacePath: ws,
    initialSession: { id: "sess-slash-menu", messages: [] },
    color: false,
    stdin,
    stdout: stdout.stream,
    stderr: stderr.stream,
    readClipboardImage: async () => {
      await delay(20);
      return clipboardImage;
    },
    fetchImpl: async (_url, options) => {
      promptsSeen.push(JSON.parse(options.body).messages.at(-1).content);
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { role: "assistant", content: "收到普通消息" } }] }),
      };
    },
  });
  const waitFor = async (pattern, from = 0) => {
    const deadline = Date.now() + 1500;
    while (!pattern.test(stdout.text().slice(from))) {
      assert.ok(Date.now() < deadline, `未显示 ${pattern}：${JSON.stringify(stdout.text().slice(from))} ${stderr.text()}`);
      await delay(10);
    }
  };
  const press = (keys) => {
    const from = stdout.text().length;
    stdin.write(keys);
    return from;
  };

  await waitFor(/dyw> /);
  assert.ok(stdout.text().includes("\x1b[?2004h"));
  await waitFor(/> \/help.*显示帮助/, press("/"));
  await waitFor(/> \/model.*会话模型[\s\S]*\/mode.*审批模式/, press("mo"));
  await waitFor(/> \/mode.*审批模式/, press("\x1b[B"));
  await waitFor(/当前审批模式：[\s\S]*dyw> /, press("\r"));

  await waitFor(/> \/status.*模型状态/, press("/sta"));
  await waitFor(/tus /, press("\t"));
  await waitFor(/会话 ID：sess-slash-menu[\s\S]*dyw> /, press("\r"));

  await waitFor(/> \/goal/, press("/g"));
  await waitFor(/oal /, press("\x1b[B\r"));
  assert.deepEqual(promptsSeen, []);
  stdin.write("\x15");

  await waitFor(/可用斜杠命令：[\s\S]*\/exit[\s\S]*dyw> /, press("/\r"));
  const afterEscape = press("/");
  await waitFor(/> \/help/, afterEscape);
  await waitFor(/\x1b\[0J/, press("\x1b"));
  assert.doesNotMatch(stdout.text().slice(press("\x1b[A")), /> \//);
  stdin.write("\x15"); // 清除输入行

  await waitFor(/收到普通消息[\s\S]*dyw> /, press("普通消息\r"));
  assert.deepEqual(promptsSeen, ["普通消息"]);

  await waitFor(/\[会话\] 之前的排查/, press("对照 @之前"));
  await waitFor(/@session:reference-session /, press("\r"));
  await waitFor(/\[文件\] 带 空格\.txt/, press("@带"));
  await waitFor(/@"带 空格\.txt" /, press("\t"));
  await waitFor(/\[目录\] notes\//, press("@not"));
  await waitFor(/es\/ /, press("\r"));
  assert.equal(promptsSeen.length, 1);
  await waitFor(/收到普通消息[\s\S]*dyw> /, press("\r"));
  assert.match(promptsSeen[1], /<referenced_session id="reference-session">[\s\S]*旧会话中的结论/);
  assert.match(promptsSeen[1], /<referenced_file path="带 空格\.txt">\n文本文件里的证据/);
  assert.match(promptsSeen[1], /<referenced_directory path="notes\/">\n\[文件\] "draft\.md"/);
  assert.doesNotMatch(promptsSeen[1], /文件夹中的内容不自动展开/);

  const paste = `/exit\r\n  中文和缩进\r\n\r\n"""\n${"日志行：系统已启动\n".repeat(1500)}  末尾空白 \n`;
  stdin.write("\x1b[2");
  stdin.write("00~");
  const bytes = Buffer.from(paste);
  stdin.write(bytes.subarray(0, 10)); // 首个汉字跨数据块
  stdin.write(bytes.subarray(10));
  stdin.write("\x1b[201");
  await waitFor(/\[已粘贴 #1 · 1506 行\]/, press("~"));
  assert.equal(promptsSeen.length, 2);
  assert.doesNotMatch(stdout.text(), /系统已启动/);
  await waitFor(/收到普通消息[\s\S]*dyw> /, press("\r"));
  assert.equal(promptsSeen[2], paste.replace(/\r\n/g, "\n"));

  stdin.write("前文：");
  await waitFor(/\[已粘贴 #1 · 1 行\]/, press(`\x1b[200~${"超长单行".repeat(350)}\x1b[201~`));
  await waitFor(/dyw> [\s\S]*前文：/, press("\x7f")); // 退格移除整段
  await waitFor(/\[已粘贴 #2 · 2 行\]/, press("\x1b[200~  第一行\n第二行\x1b[201~"));
  await waitFor(/收到普通消息[\s\S]*dyw> /, press("：后文\r"));
  assert.equal(promptsSeen[3], "前文：  第一行\n第二行：后文");
  assert.doesNotMatch((await loadCliHistory(home)).join("\n"), /已粘贴|系统已启动|前文/);

  stdin.write("解释 ");
  await waitFor(/\[图片 #1\]/, press("\x16"));
  await waitFor(/\[图片 #2\]/, press("\x1bv"));
  assert.equal(promptsSeen.length, 4);
  stdin.write("\x7f");
  await waitFor(/收到普通消息[\s\S]*dyw> /, press(" 的问题\r"));
  assert.deepEqual(promptsSeen[4], [
    { type: "text", text: "解释 [图片 #1] 的问题" },
    { type: "image_url", image_url: { url: imageUrl } },
  ]);

  await waitFor(/收到普通消息[\s\S]*dyw> /, press("\x16\r"));
  assert.deepEqual(promptsSeen[5], [
    { type: "text", text: "请查看附带的图片。\n[图片 #1]" },
    { type: "image_url", image_url: { url: imageUrl } },
  ]);

  clipboardImage = null;
  await waitFor(/剪贴板里没有可用图片/, press("保留这段文字\x16\r"));
  assert.equal(promptsSeen.length, 6);
  await waitFor(/收到普通消息[\s\S]*dyw> /, press("\r"));
  assert.equal(promptsSeen[6], "保留这段文字");
  assert.doesNotMatch((await loadCliHistory(home)).join("\n"), /\[图片 #/);

  await waitFor(/> \/exit/, press("/ex"));
  stdin.write("it\r");
  assert.equal(await done, 0);
  assert.ok(stdout.text().endsWith("\x1b[?2004l"));
});

test("/edit 外置编辑器解析、写入发送与取消，以及 Esc 快捷中断（不误判方向键）", async (t) => {
  const { home, ws } = await makeDirs(t);

  assert.deepEqual(resolveEditorCommand({ VISUAL: "code --wait" }, "darwin"), { cmd: "code", args: ["--wait"] });
  assert.deepEqual(resolveEditorCommand({ EDITOR: "nano" }, "linux"), { cmd: "nano", args: [] });
  assert.deepEqual(resolveEditorCommand({}, "win32"), { cmd: "notepad", args: [] });
  assert.deepEqual(resolveEditorCommand({}, "darwin"), { cmd: "vi", args: [] });

  // Esc 监听器测试（用模拟 TTY stream）
  const fakeTty = new PassThrough();
  fakeTty.isTTY = true;
  fakeTty.isRaw = false;
  const rawTransitions = [];
  fakeTty.setRawMode = (mode) => {
    fakeTty.isRaw = mode;
    rawTransitions.push(mode);
  };
  const keysSeen = [];
  const guard = attachEscAbortListener(fakeTty, (key) => {
    keysSeen.push(key);
  });
  assert.equal(fakeTty.isRaw, true);
  fakeTty.emit("data", Buffer.from("\x1b[A")); // 方向键上不应触发 Esc 中断
  assert.equal(keysSeen.length, 0);
  fakeTty.emit("data", Buffer.from([0x1b])); // 单字节 Esc 应触发
  assert.deepEqual(keysSeen, ["esc"]);
  fakeTty.emit("data", Buffer.from([0x03])); // raw mode 下 Ctrl+C 应触发
  assert.deepEqual(keysSeen, ["esc", "ctrl-c"]);
  guard.pause();
  assert.equal(fakeTty.isRaw, false);
  fakeTty.emit("data", Buffer.from([0x1b])); // pause 后不触发
  assert.equal(keysSeen.length, 2);
  guard.resume();
  assert.equal(fakeTty.isRaw, true);
  guard.dispose();
  assert.equal(fakeTty.isRaw, false);

  // /edit 在 REPL 中生效（取消与发送两种路径）
  const host = await createHeadlessHost({
    userDataDir: home,
    env: {
      DYWORKER_HOME: home,
      DYWORKER_API_KEY: "sk-edit",
      DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
      DYWORKER_MODEL: "mock-model",
    },
  });
  t.after(() => host.dispose());

  const promptsSeen = [];
  const stdout = createCapture();
  let editCall = 0;
  const code = await runRepl({
    host,
    workspacePath: ws,
    initialSession: { id: "sess-edit-1", title: "编辑器测试", messages: [] },
    color: false,
    stdin: Readable.from(["/edit\n", "/edit 草稿前缀\n", "/exit\n"]),
    stdout: stdout.stream,
    stderr: createCapture().stream,
    openEditor: async (initial) => {
      editCall += 1;
      if (editCall === 1) return "   "; // 空内容取消
      return `${initial}：请输出精简清单`;
    },
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      promptsSeen.push(String(body.messages.at(-1).content));
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { role: "assistant", content: "编辑内容已处理。" } }] }),
      };
    },
  });
  assert.equal(code, 0);
  assert.ok(stdout.text().includes("未输入内容，已取消发送"));
  assert.ok(promptsSeen[0].includes("草稿前缀：请输出精简清单"));
  assert.ok(stdout.text().includes("编辑内容已处理"));
});

test("REPL /image、/cost、/review（Git Diff）与 /rewind 回退持久化", async (t) => {
  const { home, ws } = await makeDirs(t);

  assert.deepEqual(parseImageSlashArgs(`"/tmp/my dir/a.png" 描述图`), { imagePath: "/tmp/my dir/a.png", prompt: "描述图" });
  assert.deepEqual(parseImageSlashArgs(`/tmp/my\\ dir/b.png 检查`), { imagePath: "/tmp/my dir/b.png", prompt: "检查" });
  assert.deepEqual(parseImageSlashArgs(`sample.png`), { imagePath: "sample.png", prompt: "" });

  const rew = rewindSessionMessages(
    [
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
      { role: "assistant", content: "a2" },
    ],
    1,
  );
  assert.equal(rew.removedTurns, 1);
  assert.equal(rew.nextMessages.length, 2);
  assert.equal(rew.nextMessages[0].content, "q1");

  // 初始化 git 仓库并制造变更供 /review 读取
  execFileSync("git", ["init"], { cwd: ws, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: ws, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: ws, stdio: "ignore" });
  await fs.writeFile(path.join(ws, "app.js"), "const a = 1;\n", "utf8");
  execFileSync("git", ["add", "app.js"], { cwd: ws, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: ws, stdio: "ignore" });
  await fs.writeFile(path.join(ws, "app.js"), "const a = 2;\nconsole.log(a);\n", "utf8");
  await fs.writeFile(path.join(ws, "pic.png"), Buffer.from(TINY_PNG_BASE64, "base64"));

  const host = await createHeadlessHost({
    userDataDir: home,
    env: {
      DYWORKER_HOME: home,
      DYWORKER_API_KEY: "sk-wf",
      DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
      DYWORKER_MODEL: "mock-model",
    },
  });
  t.after(() => host.dispose());

  const seenBodies = [];
  const stdout = createCapture();
  const stderr = createCapture();
  const code = await runRepl({
    host,
    workspacePath: ws,
    initialSession: { id: "sess-wf-1", title: "工作流测试", workingContext: "待清理摘要", messages: [] },
    color: false,
    stdin: Readable.from([
      "/image missing.png\n",
      "/image pic.png 识别内容\n",
      "/review 检查潜在风险\n",
      "/cost\n",
      "/rewind 1\n",
      "/rewind 1\n",
      "/clear\n",
      "/cost\n",
      "/exit\n",
    ]),
    stdout: stdout.stream,
    stderr: stderr.stream,
    fetchImpl: async (_url, opts) => {
      seenBodies.push(JSON.parse(opts.body));
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { role: "assistant", content: `第${seenBodies.length}轮回复完成` } }],
          usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
        }),
      };
    },
  });

  assert.equal(code, 0);
  assert.ok(stderr.text().includes("找不到图片文件：missing.png"));

  // 第 1 次模型调用来自 /image
  const imgUserMsg = seenBodies[0].messages.at(-1);
  assert.ok(Array.isArray(imgUserMsg.content));
  assert.ok(imgUserMsg.content.some((p) => p.type === "image_url"));

  // 第 2 次模型调用来自 /review，应包含 app.js 的 diff 与关注点
  const reviewUserText = String(seenBodies[1].messages.at(-1).content);
  assert.ok(reviewUserText.includes("app.js"));
  assert.ok(reviewUserText.includes("const a = 2"));
  assert.ok(reviewUserText.includes("检查潜在风险"));

  // /cost 应输出 2 轮累计 Token
  const outText = stdout.text();
  assert.ok(outText.includes("对话轮数：2 轮"));
  assert.ok(outText.includes("合计：300"));

  // /rewind 1 两次回退全部消息后应同步清空 workingContext；/clear 后 /cost 统计归零
  assert.ok(outText.includes("已回退最近 1 轮对话"));
  const persisted = await host.ctx.sessions.getAsync("sess-wf-1");
  assert.equal(persisted.messages.length, 0);
  assert.equal(persisted.workingContext, "");
  assert.ok(outText.includes("对话轮数：0 轮"));
  assert.ok(outText.includes("合计：0"));
});

test("dyw upgrade 检查更新（有新版 / 已最新 / 404 / 网络失败）", async (t) => {
  const { home } = await makeDirs(t);

  // 1. 发现新版本
  const upOut = createCapture();
  const upCode = await runCli(["upgrade", "--json", "--registry", "https://registry.test.local"], {
    env: { DYWORKER_HOME: home },
    stdout: upOut.stream,
    stderr: createCapture().stream,
    fetchImpl: async (url) => {
      assert.equal(url, "https://registry.test.local/%40dyworker%2Fcli/latest");
      return { ok: true, status: 200, json: async () => ({ version: "9.9.9" }) };
    },
  });
  assert.equal(upCode, 0);
  const upJson = JSON.parse(upOut.text());
  assert.equal(upJson.ok, true);
  assert.equal(upJson.updateAvailable, true);
  assert.equal(upJson.latest, "9.9.9");

  // 2. 已是最新
  const sameOut = createCapture();
  const sameCode = await runCli(["upgrade", "--json"], {
    env: { DYWORKER_HOME: home },
    stdout: sameOut.stream,
    stderr: createCapture().stream,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ version: "0.4.1" }) }),
  });
  assert.equal(sameCode, 0);
  assert.equal(JSON.parse(sameOut.text()).updateAvailable, false);

  // 3. 404 未发布
  const notFoundOut = createCapture();
  const nfCode = await runCli(["upgrade", "--json"], {
    env: { DYWORKER_HOME: home },
    stdout: notFoundOut.stream,
    stderr: createCapture().stream,
    fetchImpl: async () => ({ ok: false, status: 404 }),
  });
  assert.equal(nfCode, 1);
  assert.equal(JSON.parse(notFoundOut.text()).ok, false);

  // 4. 网络异常
  const netErr = createCapture();
  const neCode = await runCli(["upgrade"], {
    env: { DYWORKER_HOME: home },
    stdout: createCapture().stream,
    stderr: netErr.stream,
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(neCode, 1);
  assert.ok(netErr.text().includes("ECONNREFUSED"));
});

test("readPipedStdin 首字节超时防阻塞与慢速有数据流完整读取", async () => {
  // 1. 永不关闭且无数据的空闲流应在 initialTimeoutMs 后返回空字符串且释放监听
  const idleStream = new PassThrough();
  const startedAt = Date.now();
  const idleOut = await readPipedStdin(idleStream, { initialTimeoutMs: 80 });
  const elapsed = Date.now() - startedAt;
  assert.equal(idleOut, "");
  assert.ok(elapsed < 1000, `空闲流超时耗时过长：${elapsed}ms`);
  assert.equal(idleStream.listenerCount("data"), 0);
  idleStream.destroy();

  // 2. 在超时前收到首块数据后应取消超时，并等待后续慢块直到 end()
  const activeStream = new PassThrough();
  setTimeout(() => activeStream.write("第一段"), 20);
  setTimeout(() => {
    activeStream.write("第二段");
    activeStream.end();
  }, 120);
  const activeOut = await readPipedStdin(activeStream, { initialTimeoutMs: 80 });
  assert.equal(activeOut, "第一段第二段");
});

test("真实跨进程 execFile 不关闭 stdin：多轮 -c 续接持久化与无参管道 -p", async (t) => {
  const { home, ws } = await makeDirs(t);
  const receivedBodies = [];

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      receivedBodies.push(JSON.parse(body));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: `跨进程回复第${receivedBodies.length}轮` } }],
          usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
        }),
      );
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const port = server.address().port;
  const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/cli/bin/dyw.mjs");
  const env = {
    ...process.env,
    DYWORKER_HOME: home,
    DYWORKER_API_KEY: "sk-ux-e2e",
    DYWORKER_BASE_URL: `http://127.0.0.1:${port}/v1/chat/completions`,
    DYWORKER_MODEL: "mock-e2e",
  };

  // 1. 不手动关闭 stdin 运行第一轮（验证不会因空闲管道挂死且能正常退出）
  const out1 = await execFileAsync(process.execPath, [bin, "-p", "第一轮问题", "--json", "-C", ws], {
    env,
    encoding: "utf8",
    timeout: 15000,
  });
  const r1 = JSON.parse(out1.stdout);
  assert.equal(r1.ok, true);
  assert.ok(r1.sessionId);

  // 2. 不手动关闭 stdin 运行第二轮 -c 续接，验证模型请求中带入第一轮 user + assistant 历史
  const out2 = await execFileAsync(process.execPath, [bin, "-p", "第二轮追问", "-c", "--json", "-C", ws], {
    env,
    encoding: "utf8",
    timeout: 15000,
  });
  const r2 = JSON.parse(out2.stdout);
  assert.equal(r2.ok, true);
  assert.equal(r2.sessionId, r1.sessionId);
  assert.ok(receivedBodies[1].messages.some((m) => m.role === "user" && String(m.content).includes("第一轮问题")));
  assert.ok(receivedBodies[1].messages.some((m) => m.role === "assistant" && String(m.content).includes("跨进程回复第1轮")));

  // 3. 第三个进程检查磁盘落盘 4 条消息
  const out3 = await execFileAsync(process.execPath, [bin, "sessions", "show", r1.sessionId, "--json"], {
    env,
    encoding: "utf8",
    timeout: 15000,
  });
  const shown = JSON.parse(out3.stdout);
  assert.equal(shown.messages.length, 4);

  // 4. 第四个进程验证管道输入配合无参 -p
  const out4 = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [bin, "-p", "--json", "-C", ws], { env, encoding: "utf8", timeout: 15000 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
    child.stdin.end("管道内容测试");
  });
  const r4 = JSON.parse(out4.stdout);
  assert.equal(r4.ok, true);
  assert.ok(receivedBodies[2].messages.some((m) => m.role === "user" && String(m.content).includes("管道内容测试")));
});
