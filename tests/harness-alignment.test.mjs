import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  adaptMessagesForModel,
  estimateTextTokens,
  runAgent,
  verifyTaskEvidence,
  Workspace,
} from "../electron/agent.mts";
import { systemPrompt } from "../electron/agent/prompt.mts";

test("Workspace.runCommand 遇到继承 stdio 的后台守护进程能在主进程退出后及时返回且不误杀后台进程", { skip: process.platform === "win32" }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-bg-daemon-"));
  let daemonPid = 0;
  t.after(async () => {
    if (daemonPid > 1) {
      try {
        process.kill(daemonPid, "SIGKILL");
      } catch {
        // 已退出
      }
    }
    await fs.rm(root, { recursive: true, force: true });
  });

  const pidFile = path.join(root, "daemon.pid");
  const ws = new Workspace(root);
  const startedAt = Date.now();
  const result = await ws.runCommand(`(sleep 10) & echo $! > ${JSON.stringify(pidFile)}; echo started`, {
    mode: "danger-full-access",
  });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /started/);
  assert.ok(elapsedMs < 3000, `主进程退出后应在短宽限内返回，实际耗时 ${elapsedMs}ms`);

  daemonPid = Number((await fs.readFile(pidFile, "utf8")).trim());
  assert.ok(Number.isInteger(daemonPid) && daemonPid > 1);
  // 确认后台子进程未被误杀
  process.kill(daemonPid, 0);
});

test("Workspace.runCommand 支持 custom timeoutMs 并在超时消息中保留已捕获输出", { skip: process.platform === "win32" }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-timeout-out-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const ws = new Workspace(root);
  const startedAt = Date.now();
  const result = await ws.runCommand("echo partial-before-hang && sleep 10", {
    mode: "danger-full-access",
    timeoutMs: 1200,
  });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(result.ok, false);
  assert.ok(elapsedMs < 5000, `自定义超时未生效，耗时 ${elapsedMs}ms`);
  assert.match(result.output, /已捕获输出/);
  assert.match(result.output, /partial-before-hang/);
});

test("verifyTaskEvidence 基于 runStartedAtMs 放行脚本真实修改的文件并拦截旧文件/不存在文件", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-verify-ts-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const runStartedAtMs = Date.now();
  const generatedFile = path.join(root, "summary.csv");
  await fs.writeFile(generatedFile, "period,count\n2025-08,3\n", "utf8");

  // 1) python 脚本内部写入 summary.csv + run_command 成功 -> verified
  const scriptWrite = verifyTaskEvidence({
    finalText: `已生成 ${generatedFile}，共 1 条记录。`,
    executedTools: [{ name: "run_command", args: { command: "python3 gen.py" }, status: "success", isReadOnly: false }],
    fileChanges: [],
    workspacePath: root,
    runStartedAtMs,
  });
  assert.equal(scriptWrite.verified, true);

  // 2) 运行开始前就存在的旧文件（mtime 回拨 60 秒）且命令无显式重定向 -> 仍被拦截
  const oldFile = path.join(root, "stale.csv");
  await fs.writeFile(oldFile, "old\n", "utf8");
  const past = new Date(runStartedAtMs - 60_000);
  await fs.utimes(oldFile, past, past);

  const staleBlocked = verifyTaskEvidence({
    finalText: "已生成 stale.csv 报告。",
    executedTools: [{ name: "run_command", args: { command: "echo ok" }, status: "success", isReadOnly: false }],
    fileChanges: [],
    workspacePath: root,
    runStartedAtMs,
  });
  assert.equal(staleBlocked.verified, false);
  assert.equal(staleBlocked.verdict, "unverified");
  assert.equal(staleBlocked.code, "TARGET_FILE_NOT_FOUND");

  // 3) 绝对路径声明与相对路径 write_file 双向匹配 -> verified
  const absOut = path.join(root, "out.csv");
  const relAbsMatch = verifyTaskEvidence({
    finalText: `已保存结果到 ${absOut}。`,
    executedTools: [{ name: "write_file", args: { path: "out.csv" }, status: "success", isReadOnly: false }],
    fileChanges: [{ path: "out.csv", added: 1, removed: 0 }],
    workspacePath: root,
    runStartedAtMs,
  });
  assert.equal(relAbsMatch.verified, true);
});

test("adaptMessagesForModel 对智谱 GLM/DeepSeek/Kimi 保留 reasoning_content，并对 OpenAI 剥离副本", () => {
  const sample = [{ role: "assistant", content: null, reasoning_content: "先分析日志路径", tool_calls: [] }];

  const glmAdapted = adaptMessagesForModel(sample, {
    endpoint: "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions",
    model: "glm-5.4",
  });
  assert.equal(glmAdapted[0].reasoning_content, "先分析日志路径");

  const openaiAdapted = adaptMessagesForModel(sample, {
    endpoint: "https://api.openai.com/v1/chat/completions",
    model: "gpt-4o",
  });
  assert.equal("reasoning_content" in openaiAdapted[0], false);
  assert.equal(sample[0].reasoning_content, "先分析日志路径");

  const deepseekAdapted = adaptMessagesForModel(sample, {
    endpoint: "https://api.deepseek.com/v1/chat/completions",
    model: "deepseek-reasoner",
  });
  assert.equal(deepseekAdapted[0].reasoning_content, "先分析日志路径");

  const kimiAdapted = adaptMessagesForModel(sample, {
    endpoint: "https://api.kimi.com/coding/v1/chat/completions",
    model: "kimi-k2.5",
  });
  assert.equal(kimiAdapted[0].reasoning_content, "先分析日志路径");
});

test("systemPrompt 无头模式精简并去除桌面噪音；runAgent 非交互模式移除 ask_user 与 action-card", async (t) => {
  const desktopPrompt = systemPrompt("/app", { enabled: false }, true, "", "general", "zh-CN");
  const cliPrompt = systemPrompt("/app", { enabled: false }, false, "", "general", "zh-CN", {
    headless: true,
    nonInteractive: true,
  });

  assert.doesNotMatch(cliPrompt, /echarts|open_file|\.dyworker\/tmp\/|get_app_state/);
  assert.ok(
    estimateTextTokens(cliPrompt) < estimateTextTokens(desktopPrompt) * 0.7,
    `CLI prompt (${estimateTextTokens(cliPrompt)}) 应明显精简于桌面版 (${estimateTextTokens(desktopPrompt)})`,
  );

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-headless-agent-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const requests = [];
  const result = await runAgent({
    settings: { endpoint: "http://mock.local/v1/chat/completions", model: "mock", apiKey: "test" },
    workspacePath: root,
    approvalMode: "full-access",
    headless: true,
    nonInteractive: true,
    conversation: [{ role: "user", content: "检查目录后回复完成" }],
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: "完成。" } }] }) };
    },
  });

  assert.equal(result.status, "done");
  assert.equal(requests.length, 1);
  const sysText = requests[0].messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
  assert.doesNotMatch(sysText, /action-card/);
  const toolNames = requests[0].tools.map((tool) => tool.function.name);
  assert.ok(!toolNames.includes("ask_user"), "nonInteractive 不应向模型暴露 ask_user");
  assert.ok(!toolNames.includes("update_plan"), "nonInteractive 不应向模型暴露 update_plan");
  assert.ok(!toolNames.includes("save_memory"), "nonInteractive 不应向模型暴露 save_memory");
  assert.ok(!toolNames.includes("finish_task"), "nonInteractive 非循环模式不应暴露 finish_task");
});

test("Workspace.readFile 支持常见运维/配置/证书纯文本后缀并继续拒绝未知二进制后缀", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-ext-read-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await fs.writeFile(path.join(root, "cert.pem"), "-----BEGIN CERTIFICATE-----", "utf8");
  await fs.writeFile(path.join(root, "openssl.cnf"), "[req]\ndistinguished_name = dn", "utf8");
  await fs.writeFile(path.join(root, "site.nginx"), "server { listen 80; }", "utf8");
  await fs.writeFile(path.join(root, "app.service"), "[Unit]\nDescription=App", "utf8");
  await fs.writeFile(path.join(root, "raw.zzz"), "opaque", "utf8");

  const ws = new Workspace(root);
  assert.match(await ws.readFile("cert.pem"), /BEGIN CERTIFICATE/);
  assert.match(await ws.readFile("openssl.cnf"), /distinguished_name/);
  assert.match(await ws.readFile("site.nginx"), /listen 80/);
  assert.match(await ws.readFile("app.service"), /Description=App/);
  await assert.rejects(ws.readFile("raw.zzz"), /\.zzz 格式的文件/);
});
