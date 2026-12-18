import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { createRequire } from "node:module";
import { EXIT_CODES } from "../packages/cli/src/args.mts";
import { createHeadlessHost } from "../packages/cli/src/headless-host.mts";
import { runCli } from "../packages/cli/src/index.mts";
import { createCliRenderer } from "../packages/cli/src/renderer.mts";
import {
  executeAgentTurn,
  expandAtFileReferences,
  resolveOrCreateSession,
  validateAgainstJsonSchema,
} from "../packages/cli/src/session-runner.mts";

const require = createRequire(import.meta.url);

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

function mockChatFetch(scriptedMessages, calls = []) {
  return async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    if (String(body.messages?.[0]?.content || "").includes("审批说明撰写助手")) {
      return {
        ok: true,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({ choices: [{ message: { role: "assistant", content: "- 操作摘要" } }] }),
      };
    }
    const message = scriptedMessages.length > 1 ? scriptedMessages.shift() : scriptedMessages[0];
    return {
      ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({
        choices: [{ message }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }),
    };
  };
}

async function makeDirs(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-cli-home-"));
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-cli-ws-"));
  t.after(async () => {
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  });
  return { home, ws };
}

const baseEnv = (home) => ({
  DYWORKER_HOME: home,
  DYWORKER_API_KEY: "sk-mock",
  DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
  DYWORKER_MODEL: "mock-model",
});

test("非交互 -p 支持 @文件展开、--skill 注入、stdin 管道、json/stream-json 与 -c 续接会话", async (t) => {
  const { home, ws } = await makeDirs(t);
  await fs.writeFile(path.join(ws, "notes.txt"), "合同金额：120万元", "utf8");
  const skillDir = path.join(ws, ".agents", "skills", "verify-contract");
  await fs.mkdir(skillDir, { recursive: true });
  await fs.writeFile(path.join(skillDir, "SKILL.md"), "---\nname: 核对合同\n---\n逐条核对合同原文。\n");
  await fs.mkdir(path.join(ws, "materials"));
  await fs.writeFile(path.join(ws, "materials", "附件.txt"), "该附件的内容");
  const history = await createHeadlessHost({ userDataDir: home, homeDir: home });
  try {
    await history.ctx.sessions.upsert({
      id: "record-1",
      title: "先前核对",
      workspacePath: ws,
      messages: [{ role: "assistant", content: "已在此前核对付款条件" }],
    });
  } finally {
    await history.dispose();
  }

  const calls = [];
  const fetchImpl = mockChatFetch(
    [
      {
        role: "assistant",
        content: "已收到材料，汇总结论如下。",
        tool_calls: [
          {
            id: "tc1",
            type: "function",
            function: {
              name: "finish_task",
              arguments: JSON.stringify({
                summary: "合同金额为 120 万元。",
                evidence: "已核对 @notes.txt 原文及管道输入内容。",
              }),
            },
          },
        ],
      },
    ],
    calls,
  );

  const out = createCapture();
  const err = createCapture();
  const stdinStream = Readable.from(["补充管道上下文：仅内部阅览\n"]);
  const code = await runCli(
    ["-p", "请审阅 @notes.txt @materials/ @session:record-1", "--skill", "核对合同", "--output-format", "json", "-C", ws],
    {
      env: baseEnv(home),
      cwd: ws,
      stdin: stdinStream,
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl,
    },
  );
  assert.equal(code, EXIT_CODES.OK);
  const parsed = JSON.parse(out.text());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.status, "done");
  assert.ok(parsed.sessionId);
  assert.ok(parsed.finalText.includes("120 万元"));

  // 验证模型请求体中包含 @notes.txt 内容、stdin 内容以及技能指令
  const sentUserMsg = calls[0].messages.find((m) => m.role === "user")?.content || "";
  assert.ok(sentUserMsg.includes("合同金额：120万元"));
  assert.match(sentUserMsg, /<referenced_directory path="materials\/">\n\[文件\] "附件\.txt"/);
  assert.match(sentUserMsg, /<referenced_session id="record-1">[\s\S]*已在此前核对付款条件/);
  assert.ok(sentUserMsg.includes("补充管道上下文：仅内部阅览"));
  assert.ok(sentUserMsg.includes("逐条核对合同原文"));
  assert.ok(!calls[0].messages.some((message) => String(message.content).includes("builtin-official-draft")));

  // 验证 stream-json 与 -c 续接同一个会话
  const streamOut = createCapture();
  const calls2 = [];
  const code2 = await runCli(
    ["exec", "继续补充结尾", "-c", "--output-format", "stream-json", "-C", ws],
    {
      env: baseEnv(home),
      cwd: ws,
      stdin: Readable.from([]),
      stdout: streamOut.stream,
      stderr: createCapture().stream,
      fetchImpl: mockChatFetch([{ role: "assistant", content: "已补充落款日期。" }], calls2),
    },
  );
  assert.equal(code2, EXIT_CODES.OK);
  const events = streamOut.text().trim().split("\n").map((l) => JSON.parse(l));
  const sessionEvt = events.find((e) => e.type === "session");
  assert.equal(sessionEvt.sessionId, parsed.sessionId, "-c 应恢复同一工作区最近会话");
  assert.ok(events.some((e) => e.type === "result" && e.ok === true));
});

test("非交互模式下触发人工审批应快速拒绝并以退出码 3 退出", async (t) => {
  const { home, ws } = await makeDirs(t);
  const fetchImpl = mockChatFetch([
    {
      role: "assistant",
      content: "",
      tool_calls: [
        {
          id: "tc-del",
          type: "function",
          function: { name: "delete_file", arguments: JSON.stringify({ path: "important.txt" }) },
        },
      ],
    },
    { role: "assistant", content: "操作已被审批策略拒绝，任务中止。" },
  ]);
  await fs.writeFile(path.join(ws, "important.txt"), "keep", "utf8");

  const out = createCapture();
  const code = await runCli(
    ["-p", "删除 important.txt", "-a", "interactive", "--json", "-C", ws],
    {
      env: baseEnv(home),
      cwd: ws,
      stdin: Readable.from([]),
      stdout: out.stream,
      stderr: createCapture().stream,
      fetchImpl,
    },
  );
  assert.equal(code, EXIT_CODES.APPROVAL_DENIED);
  const json = JSON.parse(out.text());
  assert.equal(json.approvalDenied, true);
  assert.equal(await fs.readFile(path.join(ws, "important.txt"), "utf8"), "keep");
});

test("交互审批选择 [a] 始终允许后，应将规则写入共享 standing-rules.json", async (t) => {
  const { home, ws } = await makeDirs(t);

  const host = await createHeadlessHost({ userDataDir: home, env: baseEnv(home) });
  try {
    const { session } = await resolveOrCreateSession(host.ctx, ws, { settings: host.runtimeConfig.settings });
    const fetchImpl = mockChatFetch([
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "tc-cmd",
            type: "function",
            function: { name: "run_command", arguments: JSON.stringify({ command: "node -e 1" }) },
          },
        ],
      },
      { role: "assistant", content: "命令已执行完成。" },
    ]);

    const out = createCapture();
    const res = await executeAgentTurn({
      host,
      workspacePath: ws,
      session,
      prompt: "运行 node 命令",
      approvalMode: "interactive",
      outputFormat: "text",
      color: false,
      nonInteractive: false,
      isTTY: true,
      stdout: out.stream,
      stderr: createCapture().stream,
      fetchImpl,
      onApprovalPrompt: async () => "a",
    });

    assert.equal(res.exitCode, EXIT_CODES.OK);
    const rules = await host.ctx.rules.list();
    assert.ok(rules.some((r) => r.kind === "command-prefix" && r.tool === "run_command" && r.pattern === "node -e"));
  } finally {
    await host.dispose();
  }
});

// 1x1 合法透明 PNG 字节（用于多模态图片输入测试）
const TINY_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

test("-i 图片输入、-o 输出落盘、--output-schema 校验、--allowed-tools/--disallowed-tools、--add-dir、--goal 与 --reasoning-effort", async (t) => {
  const { home, ws } = await makeDirs(t);
  const extraDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-cli-extra-"));
  t.after(() => fs.rm(extraDir, { recursive: true, force: true }).catch(() => {}));

  const imgPath = path.join(ws, "sample.png");
  await fs.writeFile(imgPath, Buffer.from(TINY_PNG_BASE64, "base64"));
  const schemaPath = path.join(ws, "schema.json");
  await fs.writeFile(
    schemaPath,
    JSON.stringify({ type: "object", required: ["title", "count"], properties: { title: { type: "string" }, count: { type: "number" } } }),
    "utf8",
  );
  const outFilePath = path.join(ws, "out", "report.json");

  // 1. 合法 JSON + 图片 + 推理强度 + 目标循环 + 落盘
  const calls = [];
  const fetchPass = mockChatFetch(
    [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "tc-finish-goal",
            type: "function",
            function: {
              name: "finish_task",
              arguments: JSON.stringify({
                summary: JSON.stringify({ title: "汇总", count: 3 }),
                evidence: "已读取图片并生成结构化报告",
                goalAchieved: true,
              }),
            },
          },
        ],
      },
    ],
    calls,
  );

  const out = createCapture();
  const code = await runCli(
    [
      "-p",
      "分析图片并输出报告",
      "-i",
      "sample.png",
      "-o",
      "out/report.json",
      "--output-schema",
      "schema.json",
      "--goal",
      "--reasoning-effort",
      "high",
      "--base-url",
      "https://api.openai.com/v1/chat/completions",
      "-m",
      "gpt-5.6",
      "--add-dir",
      extraDir,
      "--json",
      "-C",
      ws,
    ],
    {
      env: baseEnv(home),
      cwd: ws,
      stdin: Readable.from([]),
      stdout: out.stream,
      stderr: createCapture().stream,
      fetchImpl: fetchPass,
    },
  );
  assert.equal(code, EXIT_CODES.OK);
  const resJson = JSON.parse(out.text());
  assert.equal(resJson.ok, true);
  assert.equal(await fs.readFile(outFilePath, "utf8"), JSON.stringify({ title: "汇总", count: 3 }));
  // 验证请求消息包含 image_url 以及推理强度参数
  const sentUser = calls[0].messages.find((m) => m.role === "user");
  assert.ok(Array.isArray(sentUser.content));
  assert.ok(sentUser.content.some((part) => part.type === "image_url"));
  assert.equal(calls[0].reasoning_effort, "high");

  // 2. --output-schema 校验失败返回非 0 退出码且不写入 -o 输出文件
  const badOut = createCapture();
  const invalidOutFile = path.join(ws, "out", "invalid.json");
  const badCode = await runCli(
    ["-p", "输出结构化结果", "--output-schema", "schema.json", "-o", "out/invalid.json", "--json", "-C", ws],
    {
      env: baseEnv(home),
      cwd: ws,
      stdin: Readable.from([]),
      stdout: badOut.stream,
      stderr: createCapture().stream,
      fetchImpl: mockChatFetch([{ role: "assistant", content: "{\"title\": 123}" }]),
    },
  );
  assert.equal(badCode, EXIT_CODES.ERROR);
  const badJson = JSON.parse(badOut.text());
  assert.equal(badJson.status, "schema-error");
  await assert.rejects(() => fs.access(invalidOutFile));

  // 3. --disallowed-tools 拦截指定工具调用
  const toolCallsSeen = [];
  const blockedOut = createCapture();
  const blockedCode = await runCli(
    ["-p", "列目录", "--disallowed-tools", "list_files", "-a", "full-access", "--json", "-C", ws],
    {
      env: baseEnv(home),
      cwd: ws,
      stdin: Readable.from([]),
      stdout: blockedOut.stream,
      stderr: createCapture().stream,
      fetchImpl: mockChatFetch(
        [
          {
            role: "assistant",
            content: "",
            tool_calls: [{ id: "tc-blk", type: "function", function: { name: "list_files", arguments: "{}" } }],
          },
          { role: "assistant", content: "list_files 已被禁用。" },
        ],
        toolCallsSeen,
      ),
    },
  );
  assert.equal(blockedCode, EXIT_CODES.OK);
  const toolResultMsg = toolCallsSeen[1].messages.find((m) => m.role === "tool");
  assert.ok(String(toolResultMsg?.content || "").includes("--disallowed-tools"));
});

test("--runtime dsh 校验模型配置缺失时报错（不降级原生模拟）", async (t) => {
  const { home, ws } = await makeDirs(t);
  const out = createCapture();
  const err = createCapture();
  const code = await runCli(
    ["-p", "执行 DSH 任务", "--runtime", "dsh", "-C", ws],
    {
      env: { DYWORKER_HOME: home, DYWORKER_BASE_URL: "https://remote.example.com/v1", DYWORKER_MODEL: "deepseek-chat" },
      cwd: ws,
      stdin: Readable.from([]),
      stdout: out.stream,
      stderr: err.stream,
    },
  );
  assert.equal(code, EXIT_CODES.ERROR);
  assert.ok(err.text().includes("DSH 任务需要完整的模型服务设置") || out.text().includes("DSH"));
});

test("validateAgainstJsonSchema 支持嵌套对象、数组 items、enum、数值范围与 additionalProperties", () => {
  const schema = {
    type: "object",
    required: ["status", "items"],
    additionalProperties: false,
    properties: {
      status: { type: "string", enum: ["ok", "fail"] },
      items: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["name", "score"],
          properties: {
            name: { type: "string", minLength: 2 },
            score: { type: "number", minimum: 0, maximum: 100 },
          },
        },
      },
    },
  };

  assert.deepEqual(
    validateAgainstJsonSchema({ status: "ok", items: [{ name: "项目A", score: 95 }] }, schema),
    [],
  );

  const badErrors = validateAgainstJsonSchema(
    { status: "unknown", extra: 1, items: [{ name: "X", score: 150 }] },
    schema,
  );
  assert.ok(badErrors.some((e) => e.includes("$.status")));
  assert.ok(badErrors.some((e) => e.includes("$.items[0].name")));
  assert.ok(badErrors.some((e) => e.includes("$.items[0].score")));
  assert.ok(badErrors.some((e) => e.includes("extra")));
});

test("--runtime dsh 完整跑通一轮模型交互并持久化会话", async (t) => {
  const { home, ws } = await makeDirs(t);
  const pluginsDir = path.join(home, "plugins", "node_modules");
  await fs.mkdir(pluginsDir, { recursive: true });
  await fs.symlink(
    path.dirname(require.resolve("dsh-office-tools/package.json")),
    path.join(pluginsDir, "dsh-office-tools"),
    "dir",
  );

  const host = await createHeadlessHost({
    userDataDir: home,
    env: baseEnv(home),
    mountPlugins: true,
  });
  t.after(() => host.dispose());
  assert.deepEqual(await host.ctx.plugins.dshSessionPlugins(), []);
  const installRes = await host.ctx.plugins.install({ spec: "dsh-office-tools", allowIncompatible: true });
  assert.equal(installRes.ok, true);

  const { session } = await resolveOrCreateSession(host.ctx, ws, {
    runtime: "dsh",
    settings: host.runtimeConfig.settings,
  });

  const out = createCapture();
  const res = await executeAgentTurn({
    host,
    workspacePath: ws,
    session,
    prompt: "用 DSH 引擎打个招呼",
    runtime: "dsh",
    approvalMode: "full-access",
    outputFormat: "json",
    color: false,
    nonInteractive: true,
    isTTY: false,
    stdout: out.stream,
    stderr: createCapture().stream,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "DSH CLI 执行完成！" }, finish_reason: "stop" }],
        }),
        { headers: { "content-type": "application/json" } },
      ),
  });

  assert.equal(res.exitCode, EXIT_CODES.OK);
  assert.equal(res.status, "done");
  assert.ok(res.finalText.includes("DSH CLI 执行完成"));
  const saved = await host.ctx.sessions.getAsync(res.session.id);
  assert.equal(saved.runtime, "dsh");
  assert.ok(saved.messages.some((m) => String(m.content || "").includes("DSH CLI 执行完成")));
});

test("-p 无参配合 stdin 管道、以及 -p --json <提示词> 均可正常解析执行", async (t) => {
  const { home, ws } = await makeDirs(t);
  const calls1 = [];
  const out1 = createCapture();
  const code1 = await runCli(["-p", "--json", "-C", ws], {
    env: baseEnv(home),
    cwd: ws,
    stdin: Readable.from(["这是管道传入的日志正文"]),
    stdout: out1.stream,
    stderr: createCapture().stream,
    fetchImpl: mockChatFetch([{ role: "assistant", content: "已分析管道输入" }], calls1),
  });
  assert.equal(code1, EXIT_CODES.OK);
  assert.ok(String(calls1[0].messages.at(-1).content).includes("这是管道传入的日志正文"));

  const calls2 = [];
  const out2 = createCapture();
  const code2 = await runCli(["-p", "--json", "总结正文", "-C", ws], {
    env: baseEnv(home),
    cwd: ws,
    stdin: Readable.from(["详细记录"]),
    stdout: out2.stream,
    stderr: createCapture().stream,
    fetchImpl: mockChatFetch([{ role: "assistant", content: "已总结" }], calls2),
  });
  assert.equal(code2, EXIT_CODES.OK);
  const userText = String(calls2[0].messages.at(-1).content);
  assert.ok(userText.includes("总结正文"));
  assert.ok(userText.includes("详细记录"));
});

test("@ 引用限制在工作区内，不展开敏感文件、外链和电子邮件", async (t) => {
  const { ws } = await makeDirs(t);
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-at-outside-"));
  t.after(() => fs.rm(outsideDir, { recursive: true, force: true }));
  const outsideFile = path.join(outsideDir, "outside-file.txt");
  await fs.writeFile(outsideFile, "OUTSIDE_SECRET_CONTENT", "utf8");

  await fs.writeFile(path.join(ws, "safe.txt"), "SAFE_WORKSPACE_DATA", "utf8");
  await fs.writeFile(path.join(ws, "example.com"), "EMAIL_SHOULD_NOT_EXPAND");
  await fs.writeFile(path.join(ws, ".env"), "SECRET_KEY=topsecret", "utf8");
  await fs.symlink(outsideFile, path.join(ws, "link-out.txt"));
  await fs.symlink(outsideDir, path.join(ws, "link-out-dir"));
  await fs.mkdir(path.join(ws, "docs"));
  await fs.writeFile(path.join(ws, "docs", "one.md"), "DOCUMENT_CONTENT");
  await fs.writeFile(path.join(ws, "docs", "id_rsa"), "PRIVATE_KEY_CONTENT");
  await fs.symlink(outsideFile, path.join(ws, "docs", "secret-link"));

  const expanded = await expandAtFileReferences("检查 @safe.txt、 @.env @link-out.txt @link-out-dir/ @docs/ @docs/id_rsa user@example.com", ws);
  assert.ok(expanded.includes("SAFE_WORKSPACE_DATA"));
  assert.match(expanded, /<referenced_directory path="docs\/">\n\[文件\] "one\.md"\n<\/referenced_directory>/);
  assert.doesNotMatch(expanded, /topsecret|OUTSIDE_SECRET_CONTENT|outside-file\.txt|DOCUMENT_CONTENT|PRIVATE_KEY_CONTENT|EMAIL_SHOULD_NOT_EXPAND|secret-link/);
});

test("TTY 模式带位置参数进入 REPL 时应保留首轮会话状态不丢失", async (t) => {
  const { home, ws } = await makeDirs(t);
  const ttyIn = Readable.from(["/status\n", "/exit\n"]);
  ttyIn.isTTY = true;
  const out = createCapture();
  out.stream.isTTY = true;

  const code = await runCli(["第一轮位置指令", "-C", ws], {
    env: baseEnv(home),
    cwd: ws,
    stdin: ttyIn,
    stdout: out.stream,
    stderr: createCapture().stream,
    fetchImpl: mockChatFetch([{ role: "assistant", content: "首轮位置指令已完成" }]),
  });
  assert.equal(code, EXIT_CODES.OK);
  const text = out.text();
  assert.ok(text.includes("首轮位置指令已完成"));
  assert.ok(text.includes("消息数：2"), "进入 REPL 后的 /status 应看到首轮产生的 2 条消息");
});

test("cli-config.json 的 maxTurns 生效且可被命令行 --max-turns 覆盖", async (t) => {
  const { home, ws } = await makeDirs(t);
  await fs.writeFile(path.join(ws, "note.txt"), "hello maxTurns", "utf8");

  const cfgCode = await runCli(["config", "set", "maxTurns", "1", "--json"], {
    env: baseEnv(home),
    stdout: createCapture().stream,
    stderr: createCapture().stream,
  });
  assert.equal(cfgCode, EXIT_CODES.OK);

  const twoTurnScript = () => [
    {
      role: "assistant",
      content: "",
      tool_calls: [
        {
          id: "call_read_note",
          type: "function",
          function: { name: "read_file", arguments: JSON.stringify({ path: "note.txt" }) },
        },
      ],
    },
    { role: "assistant", content: "已完成读取" },
  ];

  // 1. 不传 --max-turns 时应读取 cli-config.json 中的 maxTurns=1，在第 2 轮 thinking 截断
  const out1 = createCapture();
  const code1 = await runCli(["-p", "读取 note.txt", "--json", "-C", ws], {
    env: baseEnv(home),
    cwd: ws,
    stdin: Readable.from([]),
    stdout: out1.stream,
    stderr: createCapture().stream,
    fetchImpl: mockChatFetch(twoTurnScript()),
  });
  assert.equal(code1, EXIT_CODES.APPROVAL_DENIED);
  const res1 = JSON.parse(out1.text());
  assert.equal(res1.status, "max-turns");
  assert.ok(String(res1.error || "").includes("达到最大轮数上限（1）"));

  // 2. 命令行 --max-turns 5 应覆盖 cli-config.json 中的 1 并顺利完成
  const out2 = createCapture();
  const code2 = await runCli(["-p", "读取 note.txt", "--max-turns", "5", "--json", "-C", ws], {
    env: baseEnv(home),
    cwd: ws,
    stdin: Readable.from([]),
    stdout: out2.stream,
    stderr: createCapture().stream,
    fetchImpl: mockChatFetch(twoTurnScript()),
  });
  assert.equal(code2, EXIT_CODES.OK);
  const res2 = JSON.parse(out2.text());
  assert.equal(res2.status, "done");
  assert.ok(res2.finalText.includes("已完成读取"));
});

test("多轮调用应累计 token 用量与缓存/推理明细，并在 json 与 stream-json 中输出", async (t) => {
  const { home, ws } = await makeDirs(t);
  await fs.writeFile(path.join(ws, "alpha.txt"), "alpha content", "utf8");

  const usages = [
    {
      prompt_tokens: 100,
      completion_tokens: 20,
      total_tokens: 120,
      prompt_tokens_details: { cached_tokens: 60 },
      completion_tokens_details: { reasoning_tokens: 10 },
    },
    {
      prompt_tokens: 300,
      completion_tokens: 40,
      total_tokens: 340,
      prompt_tokens_details: { cached_tokens: 240 },
      completion_tokens_details: { reasoning_tokens: 15 },
    },
  ];
  const makeFetch = () => {
    let callIdx = 0;
    const replies = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "tc_alpha",
            type: "function",
            function: { name: "read_file", arguments: JSON.stringify({ path: "alpha.txt" }) },
          },
        ],
      },
      { role: "assistant", content: "多轮统计已完成。" },
    ];
    return async () => {
      const idx = Math.min(callIdx, replies.length - 1);
      const usage = usages[Math.min(callIdx, usages.length - 1)];
      callIdx += 1;
      return {
        ok: true,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({
          choices: [{ message: replies[idx] }],
          usage,
        }),
      };
    };
  };

  const outJson = createCapture();
  const codeJson = await runCli(["exec", "读取 alpha.txt", "-a", "full-access", "--json", "-C", ws], {
    env: baseEnv(home),
    cwd: ws,
    stdin: Readable.from([]),
    stdout: outJson.stream,
    stderr: createCapture().stream,
    fetchImpl: makeFetch(),
  });
  assert.equal(codeJson, EXIT_CODES.OK);
  const jsonPayload = JSON.parse(outJson.text());
  assert.equal(jsonPayload.usage.prompt, 400);
  assert.equal(jsonPayload.usage.completion, 60);
  assert.equal(jsonPayload.usage.total, 460);
  assert.equal(jsonPayload.usage.cacheRead, 300);
  assert.equal(jsonPayload.usage.reasoning, 25);
  assert.equal(jsonPayload.usage.cacheHitRate, 0.75);
  assert.equal(jsonPayload.usage.apiCalls, 2);
  assert.equal(jsonPayload.usage.lastContext.used, 300);

  const outStream = createCapture();
  const codeStream = await runCli(
    ["exec", "读取 alpha.txt", "-a", "full-access", "--output-format", "stream-json", "-C", ws],
    {
      env: baseEnv(home),
      cwd: ws,
      stdin: Readable.from([]),
      stdout: outStream.stream,
      stderr: createCapture().stream,
      fetchImpl: makeFetch(),
    },
  );
  assert.equal(codeStream, EXIT_CODES.OK);
  const events = outStream.text().trim().split("\n").map((line) => JSON.parse(line));
  const usageEvents = events.filter((e) => e.type === "usage");
  assert.equal(usageEvents.length, 2);
  assert.equal(usageEvents[0].cacheRead, 60);
  assert.equal(usageEvents[1].cacheRead, 240);
  const resultEvent = events.find((e) => e.type === "result");
  assert.equal(resultEvent.usage.prompt, 400);
  assert.equal(resultEvent.usage.cacheRead, 300);
});

test("--atif-out 在 Native 与 DSH 运行时下均导出合法 ATIF trajectory.json 且不重复累加用量", async (t) => {
  const { home, ws } = await makeDirs(t);
  await fs.writeFile(path.join(ws, "hello.txt"), "world", "utf8");

  const makeMultiRoundFetch = (toolCall) => {
    let idx = 0;
    const steps = [
      {
        message: {
          role: "assistant",
          content: "先调用工具",
          tool_calls: [toolCall],
        },
        usage: {
          prompt_tokens: 80,
          completion_tokens: 15,
          total_tokens: 95,
          prompt_tokens_details: { cached_tokens: 40 },
        },
      },
      {
        message: { role: "assistant", content: "已完成步骤。" },
        usage: {
          prompt_tokens: 120,
          completion_tokens: 10,
          total_tokens: 130,
          prompt_tokens_details: { cached_tokens: 80 },
        },
      },
    ];
    return async () => {
      const item = steps[Math.min(idx, steps.length - 1)];
      idx += 1;
      return {
        ok: true,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({
          choices: [{ message: item.message }],
          usage: item.usage,
        }),
      };
    };
  };

  const cases = [
    {
      runtime: "native",
      toolCall: {
        id: "call_read_hello",
        type: "function",
        function: { name: "read_file", arguments: JSON.stringify({ path: "hello.txt" }) },
      },
      expectedTool: "read_file",
      expectedResultSubstr: "world",
    },
    {
      runtime: "dsh",
      toolCall: {
        id: "call_save_mem",
        type: "function",
        function: {
          name: "save_memory",
          arguments: JSON.stringify({ content: "DSH 轨迹测试规则", kind: "rule", scope: "workspace" }),
        },
      },
      expectedTool: "save_memory",
      expectedResultSubstr: "记忆已保存",
    },
  ];

  for (const c of cases) {
    const outPath = path.join(ws, `traj-${c.runtime}.json`);
    const out = createCapture();
    const code = await runCli(
      ["exec", "执行任务", "-a", "full-access", "--runtime", c.runtime, "--atif-out", outPath, "--json", "-C", ws],
      {
        env: baseEnv(home),
        cwd: ws,
        stdin: Readable.from([]),
        stdout: out.stream,
        stderr: createCapture().stream,
        fetchImpl: makeMultiRoundFetch(c.toolCall),
      },
    );
    assert.equal(code, EXIT_CODES.OK, `${c.runtime} 运行应成功`);
    const traj = JSON.parse(await fs.readFile(outPath, "utf8"));
    assert.equal(traj.schema_version, "ATIF-v1.6");
    assert.equal(traj.agent.name, "dyworker");
    assert.equal(traj.agent.extra.runtime, c.runtime);
    assert.equal(traj.steps[0].source, "user");
    const agentSteps = traj.steps.filter((s) => s.source === "agent");
    assert.ok(agentSteps.length >= 2, `${c.runtime} 应至少记录 2 个 agent step`);
    const toolStep = agentSteps.find((s) => Array.isArray(s.tool_calls) && s.tool_calls.length > 0);
    assert.ok(toolStep, `${c.runtime} 应记录 tool_calls`);
    assert.equal(toolStep.tool_calls[0].function_name, c.expectedTool);
    assert.ok(
      toolStep.observation?.results?.some((r) => String(r.content || "").includes(c.expectedResultSubstr)),
      `${c.runtime} 应把工具返回挂到 observation.results`,
    );
    assert.equal(traj.final_metrics.total_prompt_tokens, 200);
    assert.equal(traj.final_metrics.total_completion_tokens, 25);
    assert.equal(traj.final_metrics.total_cached_tokens, 120);
    assert.equal(traj.final_metrics.extra.api_calls, 2);
  }
});

test("--no-sensitive-path-guard 仅在 full-access 模式下生效，不绕过默认或 interactive 安全守卫", async (t) => {
  const { home, ws } = await makeDirs(t);
  await fs.writeFile(path.join(ws, ".env"), "TEST_TOKEN=ok\n", "utf8");

  const makeReadEnvFetch = () =>
    mockChatFetch([
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "tc-env",
            type: "function",
            function: { name: "read_file", arguments: JSON.stringify({ path: ".env" }) },
          },
        ],
      },
      { role: "assistant", content: "已读取 .env。" },
    ]);

  // 1. 默认 -a full-access 仍被敏感路径守卫拦下（退出码 3）
  const outDefault = createCapture();
  const codeDefault = await runCli(["exec", "读取 .env", "-a", "full-access", "--json", "-C", ws], {
    env: baseEnv(home),
    cwd: ws,
    stdin: Readable.from([]),
    stdout: outDefault.stream,
    stderr: createCapture().stream,
    fetchImpl: makeReadEnvFetch(),
  });
  assert.equal(codeDefault, EXIT_CODES.APPROVAL_DENIED);
  assert.equal(JSON.parse(outDefault.text()).approvalDenied, true);

  // 2. -a interactive --no-sensitive-path-guard 仍不能放行敏感路径
  const outInteractive = createCapture();
  const codeInteractive = await runCli(
    ["exec", "读取 .env", "-a", "interactive", "--no-sensitive-path-guard", "--json", "-C", ws],
    {
      env: baseEnv(home),
      cwd: ws,
      stdin: Readable.from([]),
      stdout: outInteractive.stream,
      stderr: createCapture().stream,
      fetchImpl: makeReadEnvFetch(),
    },
  );
  assert.equal(codeInteractive, EXIT_CODES.APPROVAL_DENIED);
  assert.equal(JSON.parse(outInteractive.text()).approvalDenied, true);

  // 3. 仅 -a full-access 配合 --no-sensitive-path-guard 时才允许容器评测放行
  const outSandbox = createCapture();
  const codeSandbox = await runCli(
    ["exec", "读取 .env", "-a", "full-access", "--no-sensitive-path-guard", "--json", "-C", ws],
    {
      env: baseEnv(home),
      cwd: ws,
      stdin: Readable.from([]),
      stdout: outSandbox.stream,
      stderr: createCapture().stream,
      fetchImpl: makeReadEnvFetch(),
    },
  );
  assert.equal(codeSandbox, EXIT_CODES.OK);
  assert.equal(JSON.parse(outSandbox.text()).status, "done");
});

test("createCliRenderer 正确处理流式末尾 trim、正文后思考事件与空回复错误兜底", () => {
  // 1) 流式正文末尾带换行，随后收到 trim() 后的终态事件，不应重复打印
  const out1 = createCapture();
  const err1 = createCapture();
  const r1 = createCliRenderer({ format: "text", color: false, isTTY: false, stdout: out1.stream, stderr: err1.stream, sessionId: "s1" });
  r1.handleEvent({ type: "assistant-text", text: "你好，我是助手。\n" });
  r1.handleEvent({ type: "assistant-text", text: "你好，我是助手。" });
  r1.handleEvent({ type: "assistant-reasoning", text: "思考补充" });
  r1.finish({
    ok: true,
    status: "done",
    sessionId: "s1",
    finalText: "你好，我是助手。",
    changes: [],
    usage: { prompt: 10, completion: 5, total: 15 },
    durationMs: 200,
  });
  assert.equal(out1.text(), "你好，我是助手。\n\n");
  assert.doesNotMatch(err1.text(), /正在思考/);

  // 2) 未输出正文且存在 error 时，stderr 必须打印错误信息而非静默只输出 [error]
  const out2 = createCapture();
  const err2 = createCapture();
  const r2 = createCliRenderer({ format: "text", color: false, isTTY: false, stdout: out2.stream, stderr: err2.stream, sessionId: "s2" });
  r2.finish({
    ok: false,
    status: "error",
    sessionId: "s2",
    finalText: "",
    changes: [],
    usage: { prompt: 10, completion: 0, total: 10 },
    error: "模型仅输出了思考过程但未返回可见回复内容",
    durationMs: 300,
  });
  assert.equal(out2.text(), "");
  assert.match(err2.text(), /错误：模型仅输出了思考过程但未返回可见回复内容/);
  assert.match(err2.text(), /\[error\]/);

  // 3) 极端情况下 status === "done" 但无正文，stderr 给出明确提示
  const out3 = createCapture();
  const err3 = createCapture();
  const r3 = createCliRenderer({ format: "text", color: false, isTTY: false, stdout: out3.stream, stderr: err3.stream, sessionId: "s3" });
  r3.finish({
    ok: true,
    status: "done",
    sessionId: "s3",
    finalText: "",
    changes: [],
    usage: { prompt: 10, completion: 0, total: 10 },
    durationMs: 100,
  });
  assert.match(err3.text(), /模型未返回可见回复内容/);
});

test("executeAgentTurn 对空回复自动重试成功，持续空回复返回非 0 退出码并输出错误", async (t) => {
  const { home, ws } = await makeDirs(t);
  const host = await createHeadlessHost({
    userDataDir: home,
    env: {
      DYWORKER_HOME: home,
      DYWORKER_API_KEY: "sk-empty",
      DYWORKER_BASE_URL: "https://open.bigmodel.cn/api/v1/responses",
      DYWORKER_MODEL: "glm-5.4",
    },
  });
  t.after(() => host.dispose());

  // 1) 首轮空响应，重试后返回正常正文
  let attempt1 = 0;
  const out1 = createCapture();
  const err1 = createCapture();
  const { session: s1 } = await resolveOrCreateSession(host.ctx, ws, { settings: host.runtimeConfig.settings });
  const res1 = await executeAgentTurn({
    host,
    workspacePath: ws,
    session: s1,
    prompt: "hi",
    outputFormat: "text",
    color: false,
    nonInteractive: false,
    isTTY: false,
    stdout: out1.stream,
    stderr: err1.stream,
    fetchImpl: async () => {
      attempt1 += 1;
      if (attempt1 === 1) {
        return {
          ok: true,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({ status: "completed", output: [] }),
        };
      }
      return {
        ok: true,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({
          status: "completed",
          output: [{ type: "message", content: [{ type: "output_text", text: "你好，有什么可以帮你？" }] }],
        }),
      };
    },
  });
  assert.equal(res1.exitCode, EXIT_CODES.OK);
  assert.equal(res1.status, "done");
  assert.match(out1.text(), /你好，有什么可以帮你？/);

  // 2) 持续空响应返回 EXIT_CODES.ERROR 并把错误打印到 stderr
  const out2 = createCapture();
  const err2 = createCapture();
  const { session: s2 } = await resolveOrCreateSession(host.ctx, ws, { settings: host.runtimeConfig.settings });
  const res2 = await executeAgentTurn({
    host,
    workspacePath: ws,
    session: s2,
    prompt: "hi",
    outputFormat: "text",
    color: false,
    nonInteractive: false,
    isTTY: false,
    stdout: out2.stream,
    stderr: err2.stream,
    fetchImpl: async () => ({
      ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ status: "completed", output: [] }),
    }),
  });
  assert.equal(res2.exitCode, EXIT_CODES.ERROR);
  assert.equal(res2.status, "error");
  assert.equal(out2.text(), "");
  assert.match(err2.text(), /错误：.*空回复/);
});

test("CLI spinner keeps colored multiline commands on one transient row and never animates redirected stderr", async (t) => {
  const oldTerm = process.env.TERM;
  process.env.TERM = "xterm-256color";
  t.after(() => {
    if (oldTerm === undefined) delete process.env.TERM;
    else process.env.TERM = oldTerm;
  });
  const title = "运行命令：python3 - <<'EOF'\nimport re\n" + "宽".repeat(120) + "\nEOF";
  const start = { type: "activity", activity: { id: "one", kind: "shell", title } };
  const done = { type: "activity-update", id: "one", status: "success" };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 220));
  const make = (columns, tty) => {
    const output = [];
    const terminal = { isTTY: tty, columns, write: (text) => output.push(text) };
    return { terminal, output, renderer: createCliRenderer({ format: "text", color: true, isTTY: true, stderr: terminal }) };
  };
  const { terminal, output, renderer } = make(80, true);
  try {
    renderer.handleEvent(start);
    await pause();
    terminal.columns = 3;
    await pause();
    renderer.handleEvent(done);
    const frames = output.filter((chunk) => chunk.startsWith("\r\x1b[K") && chunk.length > 4);
    assert.ok(frames.some((chunk) => chunk.includes("执行中…")));
    assert.ok(frames.some((chunk) => /^[\u2800-\u28ff]$/u.test(chunk.slice(4).replace(/\x1b\[[0-9;]*m/g, ""))));
    assert.ok(frames.every((chunk) => !/[\r\n]/.test(chunk.slice(4)) && !chunk.includes("import re")));
    assert.equal(output.filter((chunk) => chunk.includes(title)).length, 1);
    assert.equal(output.at(-1), "\r\x1b[K");
    const clearedLength = output.length;
    await pause();
    assert.equal(output.length, clearedLength);
  } finally { renderer.stopSpinner(); }

  const redirected = make(80, false);
  try {
    redirected.renderer.handleEvent(start);
    await pause();
    redirected.renderer.handleEvent(done);
    assert.equal(redirected.output.length, 1);
    assert.ok(redirected.output[0].includes(title));
  } finally { redirected.renderer.stopSpinner(); }
});
