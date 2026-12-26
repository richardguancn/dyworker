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
const method = (name, required = [], ...keys) => ({ name, inputSchema: { type: "object",
  ...(required.length ? { required } : {}),
  properties: Object.fromEntries(["pid", "window_id", ...keys].map(k => [k,
    ["pid", "window_id"].includes(k) ? { type: "integer" }
      : ["include_screenshot", "include_accessibility_tree"].includes(k) ? { type: "boolean", default: true }
      : { type: "string" }])) } });

function fixture(t, platform, options = {}) {
  const calls = [];
  const pid = 123;
  const window_id = 1234;
  const btnToken = "s00000001:1";
  const fieldToken = "s00000001:2";
  const original = 'App=Demo (pid 123)\nWindow: "Demo"\n0 standard window ID: 1234\n\t1 button 展开\n\t2 text field 标签 Value: 旧值';
  const state = { pid, window_id, revision: 1, text: original, locked: false, closed: 0, error: false };
  const tools = [
    method("get_window_state", ["pid", "window_id"], "include_accessibility_tree", "include_screenshot", "query"),
    method("list_apps"),
    method("list_windows", [], "app", "pid"),
    method("click", [], "element_token", "x", "y"),
    method("set_value", ["value"], "element_token", "value"),
    method("press_key", ["key"], "key"),
  ];
  const runtime = createComputerUseRuntime({ platform, arch: "x64", kind: "cua-driver" }, () => ({
    tools, connect: async () => {}, close: async () => { state.closed++; },
    callTool: async (name, args, context) => {
      calls.push({ name, args, context });
      if (name === "list_apps") {
        await options.listApps?.(state, calls);
        return {
          text: `Demo — pid ${state.pid} [running]`,
          structuredContent: { apps: [{ name: "Demo", pid: state.pid, running: true, active: false }] },
          images: [],
        };
      }
      if (name === "get_window_state") {
        await options.read?.(state, calls);
        const matchPid = state.text.match(/pid (\d+)/);
        const matchWid = state.text.match(/ID: (\d+)/);
        const curPid = matchPid ? Number(matchPid[1]) : state.pid;
        const curWid = matchWid ? Number(matchWid[1]) : state.window_id;
        const title = state.text.match(/Window: "([^"]+)"/)?.[1] || "Demo";
        const appName = state.text.match(/App=([^\s(]+)/)?.[1] || "Demo";
        return {
          text: state.text,
          structuredContent: {
            pid: curPid,
            window_id: curWid,
            app_name: appName,
            window_title: title,
            ui_tree_revision: state.revision,
            tree_markdown: state.text,
            elements: [
              ...(state.text.includes("button 展开") ? [{ element_index: 1, role: "button", label: "展开", element_token: btnToken }] : []),
              ...(state.text.includes("button 发送") ? [{ element_index: 1, role: "button", label: "发送", element_token: btnToken }] : []),
              ...(state.text.includes("text field 标签") ? [{ element_index: 2, role: "text field", label: "标签", element_token: fieldToken }] : []),
            ],
          },
          images: [],
          isError: state.error,
        };
      }
      if (options.act) await options.act(state);
      else {
        state.revision += 1;
        state.text = name === "click" ? state.text + "\n\t3 text 已展开" : state.text.replace("旧值", args.value);
      }
      return { text: "accepted", images: [] };
    },
  }), { isScreenLocked: () => state.locked });
  t.after(() => runtime.stopAll());
  const call = (name, args = {}, context = {}) => runtime.call(prefix + name, args, { ...scope, ...context });
  const observed = async (args = {}, name = "get_window_state") =>
    idOf((await call(name, { pid, window_id, ...args })).result);
  return { pid, window_id, btnToken, fieldToken, calls, runtime, state, call, observed, original,
    inputs: () => calls.filter(c => !["get_window_state", "list_apps", "list_windows"].includes(c.name)),
    click: async () => ({ pid, window_id, element_token: btnToken, observation_id: await observed(), verify_after: condition }) };
}

test("双重门控：设置往返、模型档案隔离，缺少控件读取能力时不提供额外参数", async t => {
  const { runtime } = fixture(t, "win32");
  const defaults = await runtime.definitions();
  const base = JSON.stringify(defaults);
  assert.equal(deserializeSettings({}).verifiedDesktopSteps, true);
  assert.equal(deserializeSettings(serializeSettings({ verifiedDesktopSteps: false })).verifiedDesktopSteps, false);
  assert.equal(deserializeSettings(serializeSettings({ verifiedDesktopSteps: true })).verifiedDesktopSteps, true);
  assert.ok(useVerifiedSteps({ endpoint: settings.endpoint, model: settings.model }));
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
    const { pid, window_id, fieldToken, call, click, inputs, observed, calls, state, original } = fixture(t, platform);
    const args = await click();
    const review = await call("get_window_state", { observation_id: args.observation_id },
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
    assert.equal(inputs()[0].args.delivery_mode, "background");
    assert.equal(inputs()[0].args.scope, "window");
    state.text = original;
    state.revision += 1;
    const write = await call("set_value", { pid, window_id, element_token: fieldToken, observation_id: await observed(),
      value: "新值", verify_after: { target: "text field 标签" } });
    assert.equal(write.verification?.status, "verified", write.result);
    assert.equal(inputs().length, 2);
  });

  test(platform + ": 未开启、跨任务、共享输入、坐标、截断、伪造条件与过期目标均在派发前拦截", async t => {
    const { pid, window_id, call, click, inputs, state, observed, original } = fixture(t, platform);
    const args = await click();
    for (const patch of [{ background: false }, { foreground: true }, { delivery_mode: "foreground" }, { scope: "desktop" },
      { x: 5, y: 5 }, { element_token: "bad-token" },
      { verify_after: null }, { verify_after: { ...condition, timeout_ms: 3001 } },
      { verify_after: { ...condition, script: "forbidden" } }, { verify_after: { ...condition, appears: "button 展开" } },
      { verify_after: { ...condition, target: "展开" } }]) {
      assert.equal((await call("click", { ...args, ...patch })).ok, false);
    }
    assert.ok(!(await call("click", args, { verifiedSteps: false })).ok);
    assert.ok(!(await call("click", args, { runId: "other" })).ok);
    assert.ok(!(await call("press_key", { ...args, key: "Return" })).ok);
    state.text = original.replace("展开", "发送");
    state.revision += 1;
    const staleReview = await call("get_window_state", { observation_id: args.observation_id },
      { review: true, reviewAction: { name: "click", args } });
    assert.ok(!staleReview.ok && staleReview.preflightFailed);
    assert.ok(!(await call("click", { ...args, observation_id: await observed() })).ok);
    state.text = original + "\n[Accessibility tree truncated: 3 nodes omitted]";
    state.revision += 1;
    assert.ok(!(await call("click", await click())).ok);
    state.text = original;
    assert.ok(!(await call("click", { ...args, observation_id: await observed({ include_accessibility_tree: false }) })).ok);
    assert.equal(inputs().length, 0);
  });

  test(platform + ": 错窗口、进程切换、重复证据、超时、锁屏、回执不明均不重放", async t => {
    for (const [reason, act] of [
      ["changed", s => { s.text = s.text.replaceAll("Demo", "Confidential") + "\n\t3 text 已展开"; }],
      ["changed", s => { s.text = s.text.replace("pid 123", "pid 321") + "\n\t3 text 已展开"; }],
      ["changed", s => { s.text = s.text.replace("ID: 1234", "ID: 9999") + "\n\t3 text 已展开"; }],
      ["ambiguous", s => { s.text += "\n\t3 text 已展开\n\t4 text 已展开"; }],
      ["timeout", s => { s.text += "\n\t3 text 未展开"; }],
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

// 对齐 @trycua/cua-driver 的 UIA / AT-SPI 窗口树输出：按 role + label + Value + token 匹配，
// 不依赖猜测控件坐标，仍检测缺失/重名与控件变更。
for (const platform of ["win32", "linux"]) {
  const root = '0 window "Demo"';
  const press = platform === "win32" ? 'button "展开"' : 'push button "展开"';
  const field = platform === "win32" ? 'edit "Name"' : 'text "名称"';
  const initial = `${root}\n\t1 ${press} token=s00000001:1\n\t2 ${field} Value: 旧值 token=s00000001:2`;

  test(platform + ": 按控件行核对填值和新出现文字，不需预测新控件坐标", async t => {
    const { pid, window_id, btnToken, fieldToken, state, observed, call, inputs } = fixture(t, platform, { act(s) {
      s.revision += 1;
      s.text = s.text.includes("旧值") ? s.text.replace("旧值", "新值") : s.text + '\n\t3 text "已展开" token=s00000001:3';
    } });
    state.text = initial;
    const write = await call("set_value", { pid, window_id, observation_id: await observed(), element_token: fieldToken,
      value: "新值", verify_after: { target: field } });
    assert.equal(write.verification?.status, "verified", write.result);
    const click = await call("click", { pid, window_id, observation_id: await observed(), element_token: btnToken,
      verify_after: { target: press, appears: 'text "已展开"' } });
    assert.equal(click.verification?.status, "verified", click.result);
    assert.equal(inputs().length, 2);
    assert.equal(inputs()[1].args.delivery_mode, "background");
    assert.equal(inputs()[1].args.scope, "window");
    const duplicateAppears = await call("click", { pid, window_id, observation_id: await observed(), element_token: btnToken,
      verify_after: { target: press, appears: 'text "已展开"' } });
    assert.ok(!duplicateAppears.ok && duplicateAppears.preflightFailed);
    const missingTarget = await call("click", { pid, window_id, observation_id: await observed(), element_token: btnToken,
      verify_after: { target: 'button "不存在"', appears: 'text "新面板"' } });
    assert.ok(!missingTarget.ok && missingTarget.preflightFailed);
    assert.equal(inputs().length, 2);
  });

  test(platform + ": 重名新增控件判 ambiguous，目标控件从窗口消失判 changed", async t => {
    const { pid, window_id, btnToken, fieldToken, state, observed, call, inputs } = fixture(t, platform, { act(s) {
      s.revision += 1;
      if (s.text === initial) s.text += '\n\t3 text "已展开" token=s00000001:3\n\t4 text "已展开" token=s00000001:4';
      else s.text = `${root}\n\t1 ${press} token=s00000001:1`;
    } });
    state.text = initial;
    const args = { pid, window_id, observation_id: await observed(), element_token: btnToken };
    const duplicate = await call("click", { ...args, verify_after: { target: press, appears: 'text "已展开"' } });
    assert.equal(duplicate.verification?.reason, "ambiguous", duplicate.result);
    const write = () => observed().then(observation_id => call("set_value", { pid, window_id, observation_id, element_token: fieldToken,
      value: "新值", verify_after: { target: field } }));
    const changed = await write();
    assert.equal(changed.verification?.reason, "changed", changed.result);
    assert.equal(inputs().length, 2);
  });
}

test("取消时停止正在读回及排队的操作；锁屏或取消发生在预检时不派发", async t => {
  for (const when of ["preflight", "readback", "lock"]) {
    const signal = new AbortController();
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const hook = async () => {
      entered.resolve();
      await resume.promise;
    };
    const { click, call, inputs } = fixture(t, "linux", {
      listApps: async (state, calls) => {
        if ((when === "preflight" || when === "lock") && calls.length === 2) {
          await hook();
          if (when === "lock") state.locked = true;
        }
      },
      read: async (_state, calls) => {
        if (when === "readback" && calls.length === 4) {
          await hook();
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
    if (calls.length === 5) s.text += "\n\t3 text 已展开";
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

function scripted(pid, window_id, btnToken, enabled, log) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    const reply = message => Response.json({ choices: [{ message }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
    if (String(body.messages[0]?.content).includes("审批说明撰写助手")) return reply({role: "assistant", content: "点击展开"});
    const last = body.messages.filter(m => m.role === "tool").at(-1);
    const step = log.push(body);
    const action = (name, args) => reply({ role: "assistant", content: null,
      tool_calls: [{ id: "c" + step, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
    if (step === 1) return action("load_toolset", { groups: ["desktop"] });
    if (step === 2 || (step === 4 && !enabled)) return action(prefix + "get_window_state", { pid, window_id });
    if (step === 3) return action(prefix + "click", { pid, window_id, element_token: btnToken, observation_id: idOf(last.content),
      ...(enabled ? { verify_after: condition } : {}) });
    return reply({ role: "assistant", content: "结束" });
  };
}

test("桌面入口：同一模拟任务 A/B，点击一次；禁用旧模型、网关与手动拒绝后未派发", async t => {
  const workspacePath = await sandbox(t);
  for (const mode of ["classic", "verify", "deny", "1017", "gateway"]) {
    const { runtime, pid, window_id, btnToken, inputs, calls } = fixture(t, "darwin");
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
      fetchImpl: scripted(pid, window_id, btnToken, mode !== "classic", log),
    });
    const param = log[1]?.tools.find(tool => tool.function.name === prefix + "click")?.function.parameters.properties.verify_after;
    assert.equal(Boolean(param), ["verify", "deny"].includes(mode), mode);
    assert.equal(denied, mode === "deny" ? 1 : 0);
    assert.equal(inputs().length, ["classic", "verify"].includes(mode) ? 1 : 0, mode);
    if (mode === "verify" || mode === "classic") {
      assert.equal(log.length, mode === "verify" ? 4 : 5);
      assert.equal(calls.filter(c => c.name === "get_window_state").length, 2);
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
  const { runtime, inputs, pid, window_id, btnToken } = fixture(t, "linux");
  const host = await createHeadlessHost({ userDataDir: home, homeDir: home, enableComputerUse: true, computerUseRuntime: runtime,
    env: { DYWORKER_HOME: home, DYWORKER_MODEL: settings.model, DYWORKER_API_KEY: settings.apiKey,
      DYWORKER_BASE_URL: settings.endpoint, DYWORKER_CUA_VERIFIED_STEPS: "1" } });
  t.after(() => host.dispose());
  const { session } = await resolveOrCreateSession(host.ctx, workspacePath, { settings: host.runtimeConfig.settings });
  const log = [];
  const sink = new Writable({ write(_data, _enc, cb) { cb(); } });
  await executeAgentTurn({ host, workspacePath, session, prompt: "查看展开结果", approvalMode: "full-access",
    outputFormat: "json", color: false, nonInteractive: true, isTTY: false, stdin: Readable.from([]), stdout: sink, stderr: sink,
    fetchImpl: scripted(pid, window_id, btnToken, true, log) });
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
    : name === "../../PluginSlotView" ? { PluginSlotView: () => null }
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
  const { runtime, pid, window_id, btnToken, inputs } = fixture(t, "win32");
  const desktop = createMcpRuntime({ mcpShuttingDown: false, computerUseRuntime: runtime });
  const extraTools = (await desktop.mcpExtraTools(settings)).map(tool => tool.function)
    .filter(tool => [prefix + "get_window_state", prefix + "click"].includes(tool.name));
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
        const name = prefix + (n === 1 ? "get_window_state" : "click");
        const observation_id = idOf(request.messages.find(m => m.role === "tool")?.content?.[0]?.text || "");
        const args = JSON.stringify(n === 1 ? { pid, window_id } : { pid, window_id, element_token: btnToken, observation_id, verify_after: condition });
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
