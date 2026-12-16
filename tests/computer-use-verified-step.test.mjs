import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { runAgent } from "../electron/agent.mts";
import { createComputerUseRuntime } from "../electron/desktop/computer-use-runtime.mts";
import { createMcpRuntime } from "../electron/desktop/mcp-runtime.mts";
import { useVerifiedSteps, withVerifiedSteps } from "../electron/desktop/verified-step.mts";
import { createDshApproval } from "../electron/host/dsh-runtime/approval.mts";
import { deserializeSettings, serializeSettings } from "../electron/settings.mts";
import { createHeadlessHost } from "../packages/cli/src/headless-host.mts";
import { executeAgentTurn, resolveOrCreateSession } from "../packages/cli/src/session-runner.mts";

const prefix = "mcp__computer-use__";
const scope = { sessionId: "session", runId: "run", verifiedSteps: true };
const settings = { endpoint: "https://api.deepseek.com/v1/chat/completions", model: "deepseek-flash-1214[256K]",
  apiKey: "offline", verifiedDesktopSteps: true };
const condition = { target: "button 展开", appears: "text 已展开", timeout_ms: 500 };
const idOf = text => text.match(/观察编号：([^\n]+)/)?.[1];
const method = (name, ...keys) => ({ name, inputSchema: { type: "object", required: ["app"],
  properties: Object.fromEntries(["app", ...keys].map(k => [k, { type: "string" }])) } });

function fixture(t, platform, options = {}) {
  const calls = [];
  const app = platform === "darwin" ? "org.test.demo" : "123";
  const original = 'App=' + app + ' (pid 123)\nWindow: "Demo"\n0 standard window ID: 1234\n\t1 button 展开\n\t2 text field 标签 Value: 旧值';
  const state = { text: original, locked: false, closed: 0 };
  const tools = [method("get_app_state"), method("list_apps"), method("click", "element_index", "x", "y"),
    method("set_value", "element_index", "value"), method("press_key", "key")];
  const runtime = createComputerUseRuntime({ platform }, () => ({
    tools, connect: async () => {}, close: async () => { state.closed++; },
    callTool: async (name, args, context) => {
      calls.push({ name, args, context });
      if (name === "list_apps") return { text: "Demo — " + app + " [running]", images: [] };
      if (name === "get_app_state") {
        await options.read?.(state, calls);
        return { text: state.text, images: [], isError: state.error };
      }
      if (options.act) await options.act(state);
      else state.text = name === "click" ? original + "\n\t3 text 已展开" : original.replace("旧值", args.value);
      return { text: "accepted", images: [] };
    },
  }), { isScreenLocked: () => state.locked });
  t.after(() => runtime.stopAll());
  const call = (name, args = {}, context = {}) => runtime.call(prefix + name, { app, ...args }, { ...scope, ...context });
  const observed = async (args, name = "get_app_state") => idOf((await call(name, args)).result);
  return { app, calls, runtime, state, call, observed, original,
    inputs: () => calls.filter(c => !["get_app_state", "list_apps"].includes(c.name)),
    click: async () => ({ app, element_index: "1", observation_id: await observed(), verify_after: condition }) };
}

test("双重门控：设置往返、模型档案隔离，缺少控件读取能力时不提供额外参数", async t => {
  const { runtime } = fixture(t, "win32");
  const defaults = await runtime.definitions();
  const base = JSON.stringify(defaults);
  assert.equal(deserializeSettings({}).verifiedDesktopSteps, false);
  assert.equal(deserializeSettings(serializeSettings({ verifiedDesktopSteps: true })).verifiedDesktopSteps, true);
  assert.ok(useVerifiedSteps(settings));
  assert.ok(!useVerifiedSteps({ ...settings, verifiedDesktopSteps: false }));
  assert.ok(!useVerifiedSteps({ ...settings, model: "deepseek-flash-1017" }));
  assert.ok(!useVerifiedSteps({ ...settings, endpoint: "https://api.deepseek.com.invalid" }));
  assert.ok(!useVerifiedSteps(settings, {})); // CLI 不借用桌面设置
  assert.ok(useVerifiedSteps(settings, { DYWORKER_CUA_VERIFIED_STEPS: "1" }));
  const extended = withVerifiedSteps(defaults, true);
  const newParam = tool => tool.function.parameters.properties.verify_after;
  assert.deepEqual(extended.filter(newParam).map(t => t.function.name), [prefix + "click", prefix + "set_value"]);
  assert.equal(JSON.stringify(await runtime.definitions()), base);
  assert.equal(JSON.stringify(withVerifiedSteps(extended, false)), base);
  assert.ok(!withVerifiedSteps(defaults.slice(1), true).some(newParam));
});

for (const platform of ["darwin", "win32", "linux"]) {
  test(platform + ": 审核只读；单击或赋值各派发一次，读回无图像，不再使用原观察", async t => {
    const { call, click, inputs, observed, calls, state, original } = fixture(t, platform);
    const args = await click();
    const review = await call("get_app_state", { observation_id: args.observation_id },
      { review: true, reviewAction: { name: "click", args } });
    assert.ok(review.ok, review.result);
    assert.equal(inputs().length, 0);
    const result = await call("click", args);
    assert.equal(result.verification?.status, "verified", result.result);
    assert.equal(result.verification.reads, 1);
    assert.ok(result.verification.elapsed_ms >= 0);
    assert.ok(!idOf(result.result));
    assert.ok(!result.result.includes("旧值"));
    assert.equal(calls.at(-1).args.include_screenshot, false);
    assert.ok(calls.at(-1).context.requestTimeoutMs <= 500);
    assert.equal((await call("click", args)).ok, false);
    assert.equal(inputs().length, 1);
    assert.ok(!("verify_after" in inputs()[0].args));
    assert.equal(inputs()[0].args.click_method, "accessibility");
    state.text = original;
    const write = await call("set_value", { element_index: "2", observation_id: await observed(),
      value: "新值", verify_after: { target: "text field 标签" } });
    assert.equal(write.verification?.status, "verified", write.result);
    assert.equal(inputs().length, 2);
  });

  test(platform + ": 未开启、跨任务、共享输入、坐标、截断、伪造条件与过期目标均在派发前拦截", async t => {
    const { call, click, inputs, state, observed, original } = fixture(t, platform);
    const args = await click();
    for (const patch of [{ background: false }, { x: 5, y: 5 }, { element_index: 1 }, { click_count: 2 },
      { mouse_button: "right" }, { verify_after: null }, { verify_after: { ...condition, timeout_ms: 3001 } },
      { verify_after: { ...condition, script: "forbidden" } }, { verify_after: { ...condition, appears: "button 展开" } },
      { verify_after: { ...condition, target: "展开" } }]) {
      assert.equal((await call("click", { ...args, ...patch })).ok, false);
    }
    assert.ok(!(await call("click", args, { verifiedSteps: false })).ok);
    assert.ok(!(await call("click", args, { runId: "other" })).ok);
    assert.ok(!(await call("press_key", args)).ok);
    state.text = original.replace("展开", "发送");
    assert.ok(!(await call("click", args)).ok);
    state.text = original + "\n[Accessibility tree truncated: 3 nodes omitted]";
    assert.ok(!(await call("click", await click())).ok);
    state.text = original;
    if (platform === "linux") assert.ok(!(await call("click", { ...args, observation_id: await observed({}, "get_shared_app_state") })).ok);
    assert.ok(!(await call("click", { ...args, observation_id: await observed({ include_ax: false }) })).ok);
    assert.equal(inputs().length, 0);
  });

  test(platform + ": 错窗口、进程切换、重复证据、超时、锁屏、回执不明均不重放", async t => {
    for (const [reason, act] of [
      ["changed", s => { s.text = s.text.replace("Demo", "Confidential") + "\n3 text 已展开"; }],
      ["changed", s => { s.text = s.text.replace("pid 123", "pid 321") + "\n3 text 已展开"; }],
      ["changed", s => { s.text = s.text.replace("ID: 1234", "ID: 9999") + "\n3 text 已展开"; }],
      ["ambiguous", s => { s.text += "\n3 text 已展开\n4 text 已展开"; }],
      ["timeout", s => { s.text += "\n3 text 未展开"; }],
      ["interrupted", s => { s.locked = true; }],
      ["read_error", s => { s.error = true; }],
      ["dispatch_unknown", () => { throw new Error("MCP 请求超时：tools/call"); }],
    ]) {
      const { call, click, inputs } = fixture(t, platform, { act });
      const args = { ...await click(), verify_after: { ...condition, timeout_ms: 100 } };
      const result = await call("click", args);
      assert.equal(result.ok, false);
      assert.equal(result.verification?.reason, reason, result.result);
      assert.ok(!result.result.includes("Confidential") && !idOf(result.result));
      assert.ok(!(await call("click", args)).ok);
      assert.equal(inputs().length, 1);
    }
  });
}

// 对齐 Open Computer Use 1.1.4 的 UIA / AT-SPI 原生行：根也带制表缩进，
// Value 在 Secondary Actions、Frame 之前，新增控件的位置在点击前不可知。
for (const platform of ["win32", "linux"]) {
  const frame = " Frame: {x: 20, y: 10, width: 90, height: 35}";
  const root = 'App=Demo (pid 123)\nWindow: "Demo", App: Demo.\n\t0 window Demo' + frame;
  const press = platform === "win32" ? "button 展开 Secondary Actions: Invoke" : "push button 展开 Secondary Actions: click";
  const field = platform === "win32" ? "edit ID: Name" : "text 名称";
  const actions = platform === "win32" ? " Secondary Actions: SetValue" : " Secondary Actions: activate, show menu";
  const initial = root + "\n\t\t1 " + press + frame + "\n\t\t2 " + field + " Value: 旧值" + actions + frame;

  test(platform + ": 按原生控件行核对填值和新出现文字，不需预测新控件坐标", async t => {
    const { state, observed, call, inputs } = fixture(t, platform, { act(s) {
      s.text = s.text.includes("旧值") ? s.text.replace("旧值", "新值") : s.text + "\n\t\t3 text 已展开" + frame;
    } });
    state.text = initial;
    const write = await call("set_value", { observation_id: await observed(), element_index: "2",
      value: "新值", verify_after: { target: field } });
    assert.equal(write.verification?.status, "verified", write.result);
    const click = await call("click", { observation_id: await observed(), element_index: "1",
      verify_after: { target: press, appears: "text 已展开" } });
    assert.equal(click.verification?.status, "verified", click.result);
    assert.equal(inputs().length, 2);
    assert.equal(inputs()[1].args.click_method, "accessibility");
    const stale = await call("click", { observation_id: await observed(), element_index: "1",
      verify_after: { target: press + frame, appears: "text 已展开" } });
    assert.ok(!stale.ok && stale.preflightFailed);
    const moved = await call("click", { observation_id: await observed(), element_index: "1",
      verify_after: { target: press, appears: "text 已展开" + frame.replace("x: 20", "x: 55") } });
    assert.ok(!moved.ok && moved.preflightFailed);
    assert.equal(inputs().length, 2);
  });

  test(platform + ": 忽略新增控件坐标时仍检测重名；拒绝错位及含糊字段", async t => {
    const moved = frame.replace("x: 20", "x: 55");
    const { state, observed, call, inputs } = fixture(t, platform, { act(s) {
      if (s.text === initial) s.text += "\n\t\t3 text 已展开" + frame + "\n\t\t4 text 已展开" + moved;
      else s.text = s.text.replace("旧值" + actions + frame, "新值" + actions + moved);
    } });
    state.text = initial;
    const args = { observation_id: await observed(), element_index: "1" };
    assert.ok(!(await call("click", { ...args, verify_after: { target: press + moved, appears: "text 已展开" } })).ok);
    assert.equal(inputs().length, 0);
    const duplicate = await call("click", { ...args, verify_after: { target: press + frame, appears: "text 已展开" } });
    assert.equal(duplicate.verification?.reason, "ambiguous", duplicate.result);
    const write = () => observed().then(observation_id => call("set_value", { observation_id, element_index: "2",
      value: "新值", verify_after: { target: field } }));
    const changed = await write();
    assert.equal(changed.verification?.reason, "changed", changed.result);
    for (const ambiguous of ["旧值" + actions, "旧值" + moved, "旧值 Frame: 伪造"]) {
      state.text = initial.replace("旧值", ambiguous);
      assert.ok((await write()).preflightFailed);
    }
    assert.equal(inputs().length, 2);
  });
}

test("取消时停止正在读回及排队的操作；锁屏或取消发生在预检时不派发", async t => {
  for (const when of ["preflight", "readback", "lock"]) {
    const signal = new AbortController();
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const { click, call, inputs } = fixture(t, "linux", {
      read: async (state, calls) => {
        if (calls.length === (when === "readback" ? 4 : 2)) {
          entered.resolve();
          await resume.promise;
          if (when === "lock") state.locked = true;
        }
      },
    });
    const args = await click();
    const pending = call("click", args, { signal: signal.signal });
    await entered.promise;
    const queued = call("click", args, { signal: signal.signal });
    if (when !== "lock") signal.abort();
    resume.resolve();
    const replies = await Promise.all([pending, queued]);
    assert.ok(replies.every(r => !r.ok));
    assert.equal(inputs().length, when === "readback" ? 1 : 0);
    if (when === "readback") assert.equal(replies[0].verification?.reason, "interrupted");
    else assert.equal(replies[0].verification, undefined);
  }
});

test("异步控件在第 2 次读回时出现，写操作仍只有一次", async t => {
  const { click, call, inputs } = fixture(t, "win32", { act: () => {}, read: (s, calls) => {
    if (calls.length === 5) s.text += "\n3 text 已展开";
  } });
  const result = await call("click", await click());
  assert.equal(result.verification?.reads, 2);
  assert.ok(result.ok);
  assert.equal(inputs().length, 1);
});

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "dyw-verified-step-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function scripted(app, enabled, log) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    const reply = message => Response.json({ choices: [{ message }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
    if (String(body.messages[0]?.content).includes("审批说明撰写助手")) return reply({role: "assistant", content: "点击展开"});
    const last = body.messages.filter(m => m.role === "tool").at(-1);
    const step = log.push(body);
    const action = (name, args) => reply({ role: "assistant", content: null,
      tool_calls: [{ id: "c" + step, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
    if (step === 1) return action("load_toolset", { groups: ["desktop"] });
    if (step === 2 || (step === 4 && !enabled)) return action(prefix + "get_app_state", { app });
    if (step === 3) return action(prefix + "click", { app, element_index: "1", observation_id: idOf(last.content),
      ...(enabled ? { verify_after: condition } : {}) });
    return reply({ role: "assistant", content: "结束" });
  };
}

test("桌面入口：同一模拟任务 A/B，点击一次；禁用旧模型、网关与手动拒绝后未派发", async t => {
  const workspacePath = await sandbox(t);
  for (const mode of ["classic", "verify", "deny", "1017", "gateway"]) {
    const { runtime, app, inputs, calls } = fixture(t, "darwin");
    const desktop = createMcpRuntime({ mcpShuttingDown: false, computerUseRuntime: runtime });
    t.after(() => desktop.closeAllMcpClients());
    const profile = { ...settings, verifiedDesktopSteps: mode !== "classic" };
    if (mode === "1017") profile.model = "deepseek-flash-1017";
    if (mode === "gateway") profile.endpoint = "https://mock.invalid/v1/chat/completions";
    const tools = await desktop.mcpExtraTools(profile);
    const inherited = ["1017", "gateway"].includes(mode);
    const log = [];
    let denied = 0;
    await runAgent({
      settings: profile, workspacePath, approvalMode: mode === "deny" ? "interactive" : "full-access",
      conversation: [{ role: "user", content: "查看展开结果" }],
      extraTools: inherited ? await desktop.mcpExtraTools(settings) : tools,
      onExtraTool: (name, args, context) => desktop.callMcpTool(profile, name, args, { ...scope, ...context }),
      requestApproval: async () => { denied++; return false; },
      fetchImpl: scripted(app, mode !== "classic", log),
    });
    const param = log[1]?.tools.find(tool => tool.function.name === prefix + "click")?.function.parameters.properties.verify_after;
    assert.equal(Boolean(param), ["verify", "deny"].includes(mode), mode);
    assert.equal(denied, mode === "deny" ? 1 : 0);
    assert.equal(inputs().length, ["classic", "verify"].includes(mode) ? 1 : 0, mode);
    if (mode === "verify" || mode === "classic") {
      assert.equal(log.length, mode === "verify" ? 4 : 5);
      assert.equal(calls.filter(c => c.name === "get_app_state").length, 3);
      assert.ok(JSON.stringify(log.at(-1).messages).includes(mode === "verify" ? "verified" : "3 text 已展开"));
    }
  }
});

test("DSH 审批路径：拒绝带 verify_after 的点击，不产生控件输入", async t => {
  const { runtime, click, inputs } = fixture(t, "win32");
  const args = await click();
  let prompts = 0;
  const approve = createDshApproval({ approvalMode: "interactive",
    extraTools: withVerifiedSteps(await runtime.definitions(), true),
    requestApproval: async () => { prompts++; return false; },
  });
  assert.equal(await approve({ name: prefix + "click", args, signal: new AbortController().signal }), false);
  assert.equal(prompts, 1);
  assert.equal(inputs().length, 0);
});

test("CLI 入口：开启 Computer Use 后显式开启读回，工具注册、路由和回执", async t => {
  const home = await sandbox(t);
  const workspacePath = await sandbox(t);
  const { runtime, inputs, app } = fixture(t, "linux");
  const host = await createHeadlessHost({ userDataDir: home, homeDir: home, enableComputerUse: true, computerUseRuntime: runtime,
    env: { DYWORKER_HOME: home, DYWORKER_MODEL: settings.model, DYWORKER_API_KEY: settings.apiKey,
      DYWORKER_BASE_URL: settings.endpoint, DYWORKER_CUA_VERIFIED_STEPS: "1" } });
  t.after(() => host.dispose());
  const { session } = await resolveOrCreateSession(host.ctx, workspacePath, { settings: host.runtimeConfig.settings });
  const log = [];
  const sink = new Writable({ write(_data, _enc, cb) { cb(); } });
  await executeAgentTurn({ host, workspacePath, session, prompt: "查看展开结果", approvalMode: "full-access",
    outputFormat: "json", color: false, nonInteractive: true, isTTY: false, stdin: Readable.from([]), stdout: sink, stderr: sink,
    fetchImpl: scripted(app, true, log) });
  assert.ok(log[1].tools.find(tool => tool.function.name === prefix + "click").function.parameters.properties.verify_after);
  assert.equal(inputs().length, 1);
  assert.ok(JSON.stringify(log.at(-1).messages).includes("verified"));
});

test("设置 → 安全授权：关闭和开启时分别渲染控件读回开关，独立于 CDP 权限", async () => {
  const ts = (await import("typescript")).default;
  const { createRequire } = await import("node:module");
  const { runInNewContext } = await import("node:vm");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const source = await readFile(new URL("../src/features/settings/SettingsSubPanels.tsx", import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const local = createRequire(import.meta.url);
  const exports = {};
  runInNewContext(js, { exports, require: name => name === "../../i18n" ? { t: (_, text) => text }
    : name.startsWith("../../") ? {} : local(name) });
  for (const on of [false, true]) {
    const value = deserializeSettings(serializeSettings({ verifiedDesktopSteps: on, fullCdpAccess: !on }));
    const html = renderToStaticMarkup(createElement(exports.HooksPanel, { value }));
    assert.ok(html.includes('aria-checked="' + on + '" aria-labelledby="verified-step-label"'));
    assert.ok(html.includes("操作后核对控件（试验）"));
    assert.equal(value.fullCdpAccess, !on);
  }
});

test("DSH 会话：真实工具授权与消息传递接入模拟 Windows 控件，唯一回执传回模型", { timeout: 30000 }, async t => {
  const { OfficialDshSession } = await import("../electron/host/dsh-runtime/full-session.mts");
  const root = await sandbox(t);
  const profileDir = join(root, "plugins"), workspacePath = join(root, "workspace");
  await mkdir(join(profileDir, "node_modules"), { recursive: true });
  await mkdir(workspacePath);
  await writeFile(join(profileDir, "package.json"), '{"name":"offline","private":true}');
  const { runtime, app, inputs } = fixture(t, "win32");
  const desktop = createMcpRuntime({ mcpShuttingDown: false, computerUseRuntime: runtime });
  const extraTools = (await desktop.mcpExtraTools(settings)).map(tool => tool.function)
    .filter(tool => [prefix + "get_app_state", prefix + "click"].includes(tool.name));
  let prompts = 0;
  const requests = [];
  const session = new OfficialDshSession({ profileDir, dataDir: join(root, "data"), workspacePath,
    sessionId: "fixture", plugins: [], fixedExtraTools: extraTools.map(tool => tool.name), extraTools,
    approve: createDshApproval({ approvalMode: "interactive", extraTools,
      requestApproval: async item => { prompts++; return item.kind === prefix + "click"; } }),
    onExtraTool: (name, args, context) => desktop.callMcpTool(settings, name, args,
      { sessionId: "fixture", runId: "dsh", signal: context.signal }),
    async *generate(request) {
      const n = requests.push(request);
      if (n <= 2) {
        const id = "step" + n;
        const name = prefix + (n === 1 ? "get_app_state" : "click");
        const observation_id = idOf(request.messages.find(m => m.role === "tool")?.content?.[0]?.text || "");
        const args = JSON.stringify(n === 1 ? { app } : { app, element_index: "1", observation_id, verify_after: condition });
        yield { type: "block-start", index: 0, blockType: "tool-call" };
        yield { type: "tool-call-delta", index: 0, id, name, argumentsDelta: args };
        yield { type: "block-end", index: 0, block: { type: "tool-call", id, name, arguments: args } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      } else {
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "text-delta", index: 0, text: "完成" };
        yield { type: "block-end", index: 0, block: { type: "text", text: "完成" } };
        yield { type: "finish", reason: { kind: "stop" } };
      }
    },
  });
  try {
    await session.start();
    await session.request("prompt", { text: "查看展开结果" });
    assert.equal(requests.length, 3);
    const replies = requests.at(-1).messages.filter(m => m.role === "tool");
    assert.ok(JSON.stringify(replies.at(-1)).includes("verified"), JSON.stringify(replies));
    assert.equal(prompts, 1);
    assert.equal(inputs().length, 1);
  } finally {
    await session.close();
    await desktop.closeAllMcpClients();
  }
});
