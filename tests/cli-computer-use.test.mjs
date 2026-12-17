import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { EXIT_CODES, parseCliArgs } from "../packages/cli/src/args.mts";
import { discoverCliComputerUseServer, isComputerUseEnvEnabled } from "../packages/cli/src/computer-use.mts";
import { createHeadlessHost } from "../packages/cli/src/headless-host.mts";
import { runCli } from "../packages/cli/src/index.mts";
import { executeAgentTurn, resolveOrCreateSession } from "../packages/cli/src/session-runner.mts";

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
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-cu-home-"));
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-cu-ws-"));
  t.after(async () => {
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  });
  return { home, ws };
}

function baseEnv(home) {
  return {
    DYWORKER_HOME: home,
    DYWORKER_API_KEY: "sk-cu-test",
    DYWORKER_BASE_URL: "https://mock.local/v1/chat/completions",
    DYWORKER_MODEL: "mock-model",
  };
}

function mockChatFetch(scriptedMessages, calls = []) {
  return async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    if (String(body.messages?.[0]?.content || "").includes("审批说明撰写助手")) {
      return {
        ok: true,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({ choices: [{ message: { role: "assistant", content: "- 操作电脑界面" } }] }),
      };
    }
    const message = scriptedMessages.length > 1 ? scriptedMessages.shift() : scriptedMessages[0];
    return {
      ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({
        choices: [{ message }],
        usage: { prompt_tokens: 15, completion_tokens: 10, total_tokens: 25 },
      }),
    };
  };
}

test("parseCliArgs 支持 --computer-use，config set computerUse 与 doctor --json 正确输出状态", async (t) => {
  const { home } = await makeDirs(t);

  const parsed = parseCliArgs(["--computer-use", "-p", "打开记事本"]);
  assert.equal(parsed.flags.computerUse, true);
  assert.equal(parsed.flags.printPrompt, "打开记事本");

  assert.equal(isComputerUseEnvEnabled({ DYWORKER_COMPUTER_USE: "1" }), true);
  assert.equal(isComputerUseEnvEnabled({ DYWORKER_COMPUTER_USE: "true" }), true);
  assert.equal(isComputerUseEnvEnabled({ DYWORKER_COMPUTER_USE: "0" }), false);

  // 通过 dyw config set computerUse true 持久开启
  assert.equal(
    await runCli(["config", "set", "computerUse", "true", "--json"], {
      env: { DYWORKER_HOME: home },
      stdout: createCapture().stream,
      stderr: createCapture().stream,
    }),
    EXIT_CODES.OK,
  );

  const docOut = createCapture();
  assert.equal(
    await runCli(["doctor", "--json"], {
      env: { DYWORKER_HOME: home },
      stdout: docOut.stream,
      stderr: createCapture().stream,
    }),
    EXIT_CODES.OK,
  );
  const docJson = JSON.parse(docOut.text());
  assert.equal(docJson.computerUse.enabled, true);
  assert.equal(typeof docJson.computerUse.available, "boolean");

  // 清除后恢复未启用
  assert.equal(
    await runCli(["config", "unset", "computerUse", "--json"], {
      env: { DYWORKER_HOME: home },
      stdout: createCapture().stream,
      stderr: createCapture().stream,
    }),
    EXIT_CODES.OK,
  );
  const docOut2 = createCapture();
  await runCli(["doctor", "--json"], {
    env: { DYWORKER_HOME: home },
    stdout: docOut2.stream,
    stderr: createCapture().stream,
  });
  assert.equal(JSON.parse(docOut2.text()).computerUse.enabled, false);
});

test("discoverCliComputerUseServer 支持 DYWORKER_COMPUTER_USE_PATH 与 DYWORKER_COMPUTER_USE_DIR 覆盖", async (t) => {
  const { ws } = await makeDirs(t);
  const customModule = path.join(ws, "fake-cua-driver.js");
  await fs.writeFile(customModule, "export class CuaDriver {}\n", "utf8");

  const byPath = discoverCliComputerUseServer({
    env: {
      DYWORKER_COMPUTER_USE_PATH: customModule,
      OPEN_COMPUTER_USE_SECRET: "leak",
      CUA_DRIVER_TOKEN: "leak",
      OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS: "1",
    },
  });
  assert.equal(byPath.source, "env");
  assert.equal(byPath.server?.kind, "cua-driver");
  assert.equal(byPath.server?.modulePath, customModule);
  assert.equal(byPath.server?.command, customModule);
  assert.deepEqual(byPath.server?.args, []);
  assert.equal(byPath.server?.env?.OPEN_COMPUTER_USE_SECRET, undefined);
  assert.equal(byPath.server?.env?.CUA_DRIVER_TOKEN, undefined);
  assert.equal(byPath.server?.env?.OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS, undefined);
  assert.equal(byPath.server?.env?.CUA_DRIVER_EMBEDDED, "1");

  const customDir = path.join(ws, "custom-cu-dist");
  const coreDir = path.join(customDir, "node_modules", "@trycua", "cua-driver");
  const linuxNativeDir = path.join(customDir, "node_modules", "@trycua", "cua-driver-linux-x64-gnu");
  await fs.mkdir(path.join(coreDir, "dist"), { recursive: true });
  await fs.mkdir(linuxNativeDir, { recursive: true });
  await fs.writeFile(path.join(coreDir, "package.json"), JSON.stringify({ name: "@trycua/cua-driver", version: "0.76.2" }), "utf8");
  await fs.writeFile(path.join(coreDir, "dist", "index.js"), "export {};\n", "utf8");
  await fs.writeFile(path.join(linuxNativeDir, "package.json"), JSON.stringify({ name: "@trycua/cua-driver-linux-x64-gnu" }), "utf8");
  await fs.writeFile(path.join(linuxNativeDir, "cua_driver_node_runtime.node"), "native", "utf8");
  await fs.writeFile(path.join(linuxNativeDir, "libcua_driver_sdk.so"), "sdk", "utf8");

  const byDir = discoverCliComputerUseServer({
    platform: "linux",
    arch: "x64",
    env: { DYWORKER_COMPUTER_USE_DIR: customDir },
  });
  assert.equal(byDir.source, "env");
  assert.equal(byDir.server?.nativePackage, "@trycua/cua-driver-linux-x64-gnu");
  assert.equal(
    await fs.realpath(byDir.server?.nativePath || ""),
    await fs.realpath(path.join(linuxNativeDir, "cua_driver_node_runtime.node")),
  );
});

test("HeadlessHost 接入 Computer Use：工具注入、只读执行、非交互拦截高风险写操作与生命周期清理", async (t) => {
  const { home, ws } = await makeDirs(t);

  // 1. 未启用 computerUse 时：工具列表中不含 mcp__computer-use__*
  const disabledHost = await createHeadlessHost({
    userDataDir: home,
    env: baseEnv(home),
    enableComputerUse: false,
  });
  assert.equal(disabledHost.computerUse.enabled, false);
  assert.equal(disabledHost.computerUse.active, false);

  const { session: s0 } = await resolveOrCreateSession(disabledHost.ctx, ws, {
    settings: disabledHost.runtimeConfig.settings,
  });
  const callsDisabled = [];
  await executeAgentTurn({
    host: disabledHost,
    workspacePath: ws,
    session: s0,
    prompt: "普通对话",
    approvalMode: "reviewer",
    outputFormat: "json",
    color: false,
    nonInteractive: true,
    isTTY: false,
    stdin: Readable.from([]),
    stdout: createCapture().stream,
    stderr: createCapture().stream,
    fetchImpl: mockChatFetch([{ role: "assistant", content: "普通完成" }], callsDisabled),
  });
  assert.equal(
    callsDisabled[0].tools.some((tool) => String(tool?.function?.name || "").startsWith("mcp__computer-use__")),
    false,
  );
  const loadToolsetDisabled = callsDisabled[0].tools.find((tool) => tool?.function?.name === "load_toolset");
  const groupsDisabled = loadToolsetDisabled?.function?.parameters?.properties?.groups?.items?.enum || [];
  assert.equal(groupsDisabled.includes("desktop"), false, "未启用 computerUse 时 load_toolset 不应包含 desktop 分组");
  await disabledHost.dispose();

  // 2. 启用 computerUse 并注入 mock runtime
  const runtimeCalls = [];
  const stoppedRuns = [];
  let stopAllCount = 0;
  const mockCuRuntime = {
    async definitions() {
      return [
        {
          type: "function",
          function: {
            name: "mcp__computer-use__list_apps",
            description: "列出应用",
            parameters: { type: "object", properties: {} },
          },
        },
        {
          type: "function",
          function: {
            name: "mcp__computer-use__click",
            description: "点击控件",
            parameters: {
              type: "object",
              properties: {
                app: { type: "string" },
                observation_id: { type: "string" },
                element_index: { type: "number" },
              },
              required: ["app", "observation_id"],
            },
          },
        },
      ];
    },
    async call(fullName, args, ctx) {
      runtimeCalls.push({ fullName, args, sessionId: ctx.sessionId, runId: ctx.runId });
      if (fullName === "mcp__computer-use__list_apps") {
        return { ok: true, result: "TextEdit — com.apple.TextEdit [running]" };
      }
      return { ok: true, result: "clicked" };
    },
    async stopRun(sessionId, runId) {
      stoppedRuns.push({ sessionId, runId });
    },
    async stopAll() {
      stopAllCount += 1;
    },
  };

  const host = await createHeadlessHost({
    userDataDir: home,
    env: baseEnv(home),
    enableComputerUse: true,
    computerUseRuntime: mockCuRuntime,
  });
  assert.equal(host.computerUse.enabled, true);
  assert.equal(host.computerUse.active, true);

  // 2A. 启用后 load_toolset 应暴露 desktop 分组；激活后在非交互模式下调用只读 list_apps 应正常执行
  const { session: s1 } = await resolveOrCreateSession(host.ctx, ws, { settings: host.runtimeConfig.settings });
  const callsEnabled = [];
  const res1 = await executeAgentTurn({
    host,
    workspacePath: ws,
    session: s1,
    prompt: "列出当前打开的应用",
    approvalMode: "reviewer",
    outputFormat: "json",
    color: false,
    nonInteractive: true,
    isTTY: false,
    stdin: Readable.from([]),
    stdout: createCapture().stream,
    stderr: createCapture().stream,
    fetchImpl: mockChatFetch(
      [
        {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "lt_1",
              type: "function",
              function: { name: "load_toolset", arguments: JSON.stringify({ groups: ["desktop"] }) },
            },
          ],
        },
        {
          role: "assistant",
          content: "",
          tool_calls: [{ id: "cu_1", type: "function", function: { name: "mcp__computer-use__list_apps", arguments: "{}" } }],
        },
        { role: "assistant", content: "当前打开了 TextEdit" },
      ],
      callsEnabled,
    ),
  });
  assert.equal(res1.exitCode, EXIT_CODES.OK);
  const loadToolsetEnabled = callsEnabled[0].tools.find((tool) => tool?.function?.name === "load_toolset");
  const groupsEnabled = loadToolsetEnabled?.function?.parameters?.properties?.groups?.items?.enum || [];
  assert.ok(groupsEnabled.includes("desktop"), `启用 computerUse 后应包含 desktop 分组：${JSON.stringify(groupsEnabled)}`);
  assert.ok(callsEnabled[1].tools.some((tool) => tool?.function?.name === "mcp__computer-use__list_apps"));
  assert.equal(runtimeCalls.length, 1);
  assert.equal(runtimeCalls[0].fullName, "mcp__computer-use__list_apps");
  assert.ok(stoppedRuns.length >= 1);

  // 2B. 非交互 interactive 模式下调用变更操作 click 应被人工审批守卫直接拦截并以退出码 3 结束
  const { session: s2 } = await resolveOrCreateSession(host.ctx, ws, { settings: host.runtimeConfig.settings });
  const resDenied = await executeAgentTurn({
    host,
    workspacePath: ws,
    session: s2,
    prompt: "点击按钮",
    approvalMode: "interactive",
    outputFormat: "json",
    color: false,
    nonInteractive: true,
    isTTY: false,
    stdin: Readable.from([]),
    stdout: createCapture().stream,
    stderr: createCapture().stream,
    fetchImpl: mockChatFetch([
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "lt_2",
            type: "function",
            function: { name: "load_toolset", arguments: JSON.stringify({ groups: ["desktop"] }) },
          },
        ],
      },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "cu_2",
            type: "function",
            function: {
              name: "mcp__computer-use__click",
              arguments: JSON.stringify({ app: "com.apple.TextEdit", observation_id: "obs-1", element_index: 1 }),
            },
          },
        ],
      },
      { role: "assistant", content: "操作被拒绝" },
    ]),
  });
  assert.equal(resDenied.exitCode, EXIT_CODES.APPROVAL_DENIED);
  assert.equal(runtimeCalls.length, 1, "未授权 click 不应实际执行");

  // 2C. full-access 模式下 click 应放行并实际执行
  const { session: s3 } = await resolveOrCreateSession(host.ctx, ws, { settings: host.runtimeConfig.settings });
  const resFull = await executeAgentTurn({
    host,
    workspacePath: ws,
    session: s3,
    prompt: "在完全访问模式点击按钮",
    approvalMode: "full-access",
    outputFormat: "json",
    color: false,
    nonInteractive: true,
    isTTY: false,
    stdin: Readable.from([]),
    stdout: createCapture().stream,
    stderr: createCapture().stream,
    fetchImpl: mockChatFetch([
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "lt_3",
            type: "function",
            function: { name: "load_toolset", arguments: JSON.stringify({ groups: ["desktop"] }) },
          },
        ],
      },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "cu_3",
            type: "function",
            function: {
              name: "mcp__computer-use__click",
              arguments: JSON.stringify({ app: "com.apple.TextEdit", observation_id: "obs-1", element_index: 1 }),
            },
          },
        ],
      },
      { role: "assistant", content: "已点击完成" },
    ]),
  });
  assert.equal(resFull.exitCode, EXIT_CODES.OK);
  assert.equal(runtimeCalls.length, 2);
  assert.equal(runtimeCalls[1].fullName, "mcp__computer-use__click");

  await host.dispose();
  assert.equal(stopAllCount, 1);
});

test("真实 @trycua/cua-driver 集成探测（若本机已安装驱动包）", async (t) => {
  const cu = discoverCliComputerUseServer();
  if (!cu.server) {
    t.skip("当前环境未安装 @trycua/cua-driver 原生依赖，跳过真实驱动集成探测");
    return;
  }

  const { home } = await makeDirs(t);
  const host = await createHeadlessHost({
    userDataDir: home,
    env: baseEnv(home),
    enableComputerUse: true,
  });
  t.after(() => host.dispose());

  assert.equal(host.computerUse.available, true);
  assert.equal(host.computerUse.active, true);

  const defs = await host.ctx.agent.resolvers.mcpExtraTools(host.runtimeConfig.settings);
  const names = defs.map((d) => d?.function?.name);
  assert.ok(names.includes("mcp__computer-use__list_apps"), `缺少 list_apps：${names.join(", ")}`);
  assert.ok(names.includes("mcp__computer-use__list_windows"), `缺少 list_windows：${names.join(", ")}`);
  assert.ok(names.includes("mcp__computer-use__get_window_state"), `缺少 get_window_state：${names.join(", ")}`);
  assert.ok(names.includes("mcp__computer-use__click"), `缺少 click：${names.join(", ")}`);
  assert.ok(names.includes("mcp__computer-use__set_value"), `缺少 set_value：${names.join(", ")}`);
});
