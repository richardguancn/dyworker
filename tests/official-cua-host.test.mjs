import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";

import {
  OFFICIAL_CUA_RAW_TOOL_NAME,
  OFFICIAL_CUA_TOOL_NAME,
  createOfficialCuaHost,
  extractToolResult,
  isOfficialCuaPlatform,
  resolveCuaAnimatorExecutable,
  withCuaWorkerEnvironment,
} from "../dist/electron/desktop/official-cua-host.mjs";
import { desktopIpcPlugin } from "../dist/electron/host/plugins/desktop-ipc.mjs";
import { createMcpRuntime } from "../dist/electron/desktop/mcp-runtime.mjs";
import { isStatefulUiOperation } from "../dist/electron/approval-context.mjs";
import { mcpToolLabel } from "../dist/electron/agent/tool-summary.mjs";
import { classify } from "../dist/electron/risk.mjs";

function makeStubComputerUseRuntime() {
  const stopped = [];
  let stopAllCalled = 0;
  const calls = [];
  return {
    stopped,
    get stopAllCalled() {
      return stopAllCalled;
    },
    calls,
    definitions: async () => [
      { type: "function", function: { name: "mcp__computer-use__list_windows", description: "list", parameters: { type: "object", properties: {} } } },
      { type: "function", function: { name: "mcp__computer-use__click", description: "click", parameters: { type: "object", properties: {} } } },
      { type: "function", function: { name: "mcp__computer-use__launch_isolated_app", description: "isolated launch", parameters: { type: "object", properties: {} } } },
      { type: "function", function: { name: "mcp__computer-use__get_isolated_desktop_state", description: "isolated state", parameters: { type: "object", properties: {} } } },
    ],
    call: async (name, args, context) => {
      calls.push({ name, args, context });
      return { ok: true, result: `legacy:${name}` };
    },
    stopRun: async (sessionId, runId) => {
      stopped.push({ sessionId, runId });
    },
    stopAll: async () => {
      stopAllCalled += 1;
    },
    getIsolatedStatus: async () => ({ active: false }),
    captureIsolatedFrame: async () => ({ ok: false }),
    sendIsolatedInput: async () => ({ ok: false }),
    stopIsolatedSession: async () => {},
  };
}

test("CUA 脚本在沙箱内也使用 Node 模式，只识别实际执行的 DYWorker", () => {
  const self = "/Applications/DYWorker.app/Contents/MacOS/DYWorker";
  const worker = [self, "--max-old-space-size=512", "--experimental-vm-modules", "/app.asar.unpacked/process.js", "134217728"];
  const spec = {
    stdio: { stdin: "ignore", stdout: "pipe", stderr: "pipe", control: "pipe" },
    env: { PATH: "/usr/bin", HOME: undefined },
  };
  for (const prefix of [[], ["sandbox-exec", "-p", "(version 1)", "--"], ["bwrap", "--ro-bind", "/", "/", "--"]]) {
    const input = { ...spec, argv: [...prefix, ...worker] };
    const output = withCuaWorkerEnvironment(input, self, self);
    assert.equal(output.argv, input.argv);
    assert.equal(output.stdio, input.stdio);
    assert.deepEqual(output.env, { ...spec.env, ELECTRON_RUN_AS_NODE: "1", NODE_NO_WARNINGS: "1" });
    assert.equal(input.env.ELECTRON_RUN_AS_NODE, undefined);
  }
  for (const input of [
    { ...spec, argv: ["/bin/echo", self] },
    { ...spec, argv: ["sandbox-exec", "-p", self, "--", "/bin/echo", self] },
    { ...spec, argv: ["sandbox-exec", "-p", "profile", "--"] },
    { ...spec, argv: ["dyworker-cua-native", "--ensure-shared"], stdio: {} },
    { ...spec, argv: [self], stdio: {} },
  ]) assert.equal(withCuaWorkerEnvironment(input, self, self), input);
});

test("macOS 桌面权限仅由受信任的设置页按项请求，查询不发起授权", async () => {
  const handlers = new Map();
  const requests = [];
  const status = { application: "DYWorker Computer Use.app", accessibility: true, screenRecording: false };
  const deps = {
    trustedHandle: (name, handler) => handlers.set(name, handler),
    isTrustedRendererUrl: url => url === "app://settings",
    macPermissions: async (...args) => { requests.push(args); return status; },
  };
  desktopIpcPlugin(deps).apply();
  const run = handlers.get("computer-use:mac-permissions");
  const settings = { senderFrame: { url: "app://settings" } };
  await assert.rejects(run({ senderFrame: { url: "https://example.org" } }, { request: "accessibility" }), /来源无效/);
  await assert.rejects(run(settings, { request: "other" }), /未知/);
  assert.deepEqual(await run(settings), status);
  for (const request of ["accessibility", "screenRecording"]) {
    assert.deepEqual(await run(settings, { request, locale: "zh-CN" }), status);
  }
  assert.deepEqual(requests, [[undefined, undefined], ["accessibility", "zh-CN"], ["screenRecording", "zh-CN"]]);
  desktopIpcPlugin({ ...deps, macPermissions: undefined }).apply();
  await assert.rejects(handlers.get("computer-use:mac-permissions")(settings), /不支持/);
});

test("官方 CUA 平台判定与动画二进制缺失降级", () => {
  assert.equal(isOfficialCuaPlatform("darwin"), true);
  assert.equal(isOfficialCuaPlatform("win32"), true);
  assert.equal(isOfficialCuaPlatform("linux"), true);
  assert.equal(isOfficialCuaPlatform("aix"), false);

  // 二进制文件不存在时返回 null，不能抛异常中断宿主初始化
  const missingBin = resolveCuaAnimatorExecutable("darwin", "arm64", () => false);
  assert.equal(missingBin, null);

  // 二进制文件存在时返回对应平台路径
  const foundBin = resolveCuaAnimatorExecutable("darwin", "arm64", () => true);
  assert.ok(foundBin && foundBin.replaceAll("\\", "/").endsWith("native/bin/darwin-arm64/dsh-cua-animator"));
});

test("extractToolResult 提取文本、additionalContexts 与截图附件", async () => {
  const pngBytes = Buffer.from("fake-png-bytes", "utf8");
  const result = await extractToolResult(
    {
      results: [
        {
          callId: "c1",
          result: {
            isError: false,
            content: [
              { type: "text", text: "窗口列表已输出" },
              { type: "image", attachment: { id: "att-1", mediaType: "image/png" } },
            ],
            additionalContexts: [
              { content: [{ type: "text", text: "注意：左 Shift 键仍处于按住状态" }] },
            ],
          },
        },
      ],
    },
    {
      readImage: async (ref) => ({ ref, data: pngBytes }),
    },
  );

  assert.equal(result.ok, true);
  assert.match(result.result, /窗口列表已输出/);
  assert.match(result.result, /左 Shift 键仍处于按住状态/);
  assert.equal(result.images?.length, 1);
  assert.equal(result.images?.[0].mimeType, "image/png");
  assert.equal(result.images?.[0].data, pngBytes.toString("base64"));

  const empty = await extractToolResult(null);
  assert.equal(empty.ok, false);
});

test("Unsupported 平台或 Linux 缺运行时 createOfficialCuaHost 安全拒绝且 dispose 幂等", async () => {
  for (const opts of [{ platform: "aix" }, { platform: "linux" }]) {
    const host = createOfficialCuaHost(opts);
    assert.equal(host.isSupported(), false);
    assert.deepEqual(await host.definitions(), []);
    const res = await host.call({ code: "1 + 1" });
    assert.equal(res.ok, false);
    await host.stopRun("s1", "r1");
    await host.dispose();
    await host.dispose();
  }
});

function createSolidPngBase64(width, height) {
  const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      raw[px] = 40;
      raw[px + 1] = 120;
      raw[px + 2] = 240;
      raw[px + 3] = 255;
    }
  }
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return png.toString("base64");
}

test("Linux CUA Bridge：createOfficialCuaHost 端到端驱动 cua API、截图回传与自动刷新 observation_id", async () => {
  const pngBase64 = createSolidPngBase64(120, 80);
  const calls = [];
  const cursorEvents = [];
  let obsSeq = 0;

  const mockRuntime = {
    async getIsolatedStatus() {
      return { active: false };
    },
    async call(fullName, args = {}, context = {}) {
      calls.push({ fullName, args, context });
      if (fullName === "mcp__computer-use__list_apps") {
        return {
          ok: true,
          result: "- Firefox (pid: 4321)",
          structuredContent: {
            apps: [{ name: "Firefox", bundle_id: "org.mozilla.firefox", pid: 4321, running: true }],
          },
        };
      }
      if (fullName === "mcp__computer-use__list_windows") {
        return {
          ok: true,
          result: JSON.stringify([{ window_id: 101, pid: 4321, app_name: "Firefox", title: "Home" }]),
          structuredContent: {
            windows: [
              {
                window_id: 101,
                pid: 4321,
                app_name: "Firefox",
                title: "Home",
                bounds: { x: 10, y: 20, width: 120, height: 80 },
                is_on_screen: true,
                on_current_space: true,
              },
            ],
          },
        };
      }
      if (fullName === "mcp__computer-use__get_window_state") {
        obsSeq += 1;
        const obsId = `obs-${obsSeq}`;
        return {
          ok: true,
          observationId: obsId,
          result: `观察编号：${obsId}\n[e1] text_field "Search" value=""\n[e2] button "Go"`,
          structuredContent: {
            observation_id: obsId,
            window_bounds: { x: -1250, y: -430, width: 60, height: 40 },
            frame_scale: 2,
            elements: [{ element_token: "e1", role: "text", focused: true }],
            truncated: false,
          },
          ...(args.include_screenshot ? { images: [{ mimeType: "image/png", data: pngBase64 }] } : {}),
        };
      }
      return { ok: true, result: `ok:${fullName}` };
    },
  };

  const host = createOfficialCuaHost({
    platform: "linux",
    computerUseRuntime: mockRuntime,
    onCursorEvent: (ev) => cursorEvents.push(ev),
  });

  try {
    assert.equal(host.isSupported(), true);
    const defs = await host.definitions();
    assert.equal(defs.length, 1);
    assert.equal(defs[0].function.name, OFFICIAL_CUA_TOOL_NAME);
    assert.match(defs[0].function.description, /displayName/);
    assert.match(defs[0].function.description, /\.windowId/);
    await assert.rejects(host.macPermissions(), /不支持/);

    const script = [
      "const caps = await cua.getCapabilities();",
      "const apps = await cua.listApps();",
      "const app = await cua.getApp('Firefox');",
      "const wins = await app.getWindows();",
      "const win = await app.getWindow(wins[0].windowId);",
      "const state = await win.getAccessibilityTree();",
      "const img = await win.getScreenshot();",
      "inspect(img);",
      "await win.setValue('e1', 'hello cua');",
      "await win.click([40, 25]);",
      "await win.drag([10, 20], [100, 60]);",
      "await win.typeText('world');",
      "console.log(JSON.stringify({ platform: caps.platform, appCount: apps.length, winCount: wins.length, snapshotId: state.snapshotId, imgW: img.width, imgH: img.height }));",
    ].join("\n");

    const res = await host.call(
      { code: script, description: "Linux CUA E2E" },
      { sessionId: "linux-s1", runId: "linux-r1" },
    );

    assert.equal(res.ok, true, `cua_run_code 应成功，实际输出：${res.result}`);
    assert.match(res.result, /"platform":"linux"/);
    assert.match(res.result, /"appCount":1/);
    assert.match(res.result, /"winCount":1/);
    assert.match(res.result, /"imgW":120/);
    assert.match(res.result, /"imgH":80/);
    assert.equal(res.images?.length, 1);
    assert.equal(res.images?.[0].mimeType, "image/png");
    assert.ok((res.images?.[0].data || "").length > 32);

    const setValueCall = calls.find((c) => c.fullName === "mcp__computer-use__set_value");
    const clickCall = calls.find((c) => c.fullName === "mcp__computer-use__click");
    const typeCall = calls.find((c) => c.fullName === "mcp__computer-use__type_text");
    assert.ok(setValueCall && clickCall && typeCall, "应依次派发 set_value / click / type_text");
    assert.equal(setValueCall.args.element_token, "e1");
    assert.equal(setValueCall.args.value, "hello cua");
    assert.equal(clickCall.args.x, 40);
    assert.equal(clickCall.args.y, 25);
    assert.equal(typeCall.args.text, "world");
    assert.equal(typeCall.args.element_token, "e1");

    const obsIds = [setValueCall.args.observation_id, clickCall.args.observation_id, typeCall.args.observation_id];
    assert.equal(new Set(obsIds).size, 3, "连续动作应自动重读并刷新各自独立的 observation_id");
    assert.equal(setValueCall.context.sessionId, "linux-s1");
    assert.equal(setValueCall.context.runId, "linux-r1");
    assert.ok(
      cursorEvents.some((ev) => ev.action === "click" && ev.x === -1230 && ev.y === -417 && ev.sessionId === "linux-s1"),
      "点击仍使用截图内坐标，虚拟鼠标应显示在副屏",
    );
    const drag = cursorEvents.find((ev) => ev.action === "drag");
    assert.deepEqual([drag.x, drag.y, drag.toX, drag.toY], [-1245, -420, -1200, -400]);
  } finally {
    await host.dispose();
  }
});

test("mcp-runtime 宿主机路由：官方 cua_run_code 与隔离桌面共存，停止/销毁双路径同步清理", async () => {
  const legacyRuntime = makeStubComputerUseRuntime();
  const officialCalls = [];
  const officialStopped = [];
  let officialDisposed = 0;

  const mockOfficial = {
    isSupported: () => true,
    definitions: async () => [
      { type: "function", function: { name: OFFICIAL_CUA_TOOL_NAME, description: "official cua", parameters: { type: "object", properties: { code: { type: "string" } }, required: ["code"] } } },
    ],
    call: async (args, context) => {
      officialCalls.push({ args, context });
      return { ok: true, result: `official:${args.code}` };
    },
    stopRun: async (sessionId, runId) => {
      officialStopped.push({ sessionId, runId });
    },
    dispose: async () => {
      officialDisposed += 1;
    },
  };

  const runtime = createMcpRuntime({
    mcpShuttingDown: false,
    computerUseRuntime: legacyRuntime,
    officialCuaHost: mockOfficial,
  });

  const defs = await runtime.mcpExtraTools({});
  const names = defs.map((d) => d.function.name);
  assert.deepEqual(names, [
    OFFICIAL_CUA_TOOL_NAME,
    "mcp__computer-use__launch_isolated_app",
    "mcp__computer-use__get_isolated_desktop_state",
  ]);
  assert.equal(names.includes("mcp__computer-use__click"), false);

  // 带前缀调用和裸名调用均路由到 officialCuaHost
  const r1 = await runtime.callMcpTool({}, OFFICIAL_CUA_TOOL_NAME, { code: "cua.listApps()" }, { sessionId: "s1", runId: "r1" });
  assert.equal(r1.ok, true);
  assert.equal(r1.result, "official:cua.listApps()");
  const r2 = await runtime.callMcpTool({}, OFFICIAL_CUA_RAW_TOOL_NAME, { code: "cua.findApps('a')" }, { sessionId: "s1", runId: "r2" });
  assert.equal(r2.ok, true);
  assert.equal(r2.result, "official:cua.findApps('a')");
  assert.equal(officialCalls.length, 2);

  // 隔离桌面工具仍走 legacyRuntime
  const r3 = await runtime.callMcpTool({}, "mcp__computer-use__launch_isolated_app", { command: "xclock" }, { sessionId: "s1" });
  assert.equal(r3.ok, true);
  assert.equal(r3.result, "legacy:mcp__computer-use__launch_isolated_app");
  assert.equal(legacyRuntime.calls.length, 1);

  await runtime.stopComputerUse("s1", "r1");
  assert.deepEqual(legacyRuntime.stopped, [{ sessionId: "s1", runId: "r1" }]);
  assert.deepEqual(officialStopped, [{ sessionId: "s1", runId: "r1" }]);

  await runtime.closeAllMcpClients();
  assert.equal(legacyRuntime.stopAllCalled, 1);
  assert.equal(officialDisposed, 1);
});

test("mcp-runtime 在不支持官方 CUA（Linux / 降级）时完整回退到内置驱动", async () => {
  const legacyRuntime = makeStubComputerUseRuntime();
  const runtime = createMcpRuntime({
    mcpShuttingDown: false,
    computerUseRuntime: legacyRuntime,
    officialCuaHost: {
      isSupported: () => false,
      definitions: async () => [],
      call: async () => ({ ok: false, result: "unsupported" }),
      stopRun: async () => {},
      dispose: async () => {},
    },
  });

  const defs = await runtime.mcpExtraTools({});
  assert.deepEqual(defs.map((d) => d.function.name), [
    "mcp__computer-use__list_windows",
    "mcp__computer-use__click",
    "mcp__computer-use__launch_isolated_app",
    "mcp__computer-use__get_isolated_desktop_state",
  ]);
});

test("approval-context / risk / tool-summary 对 cua_run_code 分类准确", () => {
  assert.equal(isStatefulUiOperation(OFFICIAL_CUA_TOOL_NAME, { code: "cua.listApps()" }), false);
  assert.equal(classify(OFFICIAL_CUA_TOOL_NAME, { code: "cua.listApps()" }).consequential, true);
  assert.equal(classify(OFFICIAL_CUA_TOOL_NAME, { code: "cua.listApps()" }).computerUseMutation, true);
  assert.equal(mcpToolLabel(OFFICIAL_CUA_TOOL_NAME), "本机应用 / cua_run_code");
});

test("Linux 只选择本次任务的可见窗口，重名、错误窗口或输入目标不明确时停止", async t => {
  const context = { sessionId: "target", runId: "scoped" };
  const key = JSON.stringify([context.sessionId, context.runId]);
  const calls = [];
  const win = (pid, window_id, app_name) => ({
    pid, window_id, app_name, title: String(window_id), is_on_screen: true,
    bounds: { x: 0, y: 0, width: 640, height: 480 },
  });
  let locked = false;
  let mismatch = false;
  let includeCurrent = true;
  const runtime = {
    isScreenLocked: () => locked,
    async getIsolatedStatus(scope) {
      assert.equal(scope, key);
      return { sessions: [{ sessionKey: "unrelated" }, ...(includeCurrent ? [{ sessionKey: key }] : [])] };
    },
    async call(fullName, args) {
      const name = fullName.replace("mcp__computer-use__", "");
      calls.push({ name, args });
      const success = structuredContent => ({ ok: true, result: "ok", structuredContent });
      if (name === "check_permissions") return success({ x11: true, atspi: false });
      if (name === "list_windows") {
        return success({ windows: args.target_desktop === "isolated"
          ? [win(900, 101, "Editor")]
          : [win(100, 100, "Editor"), win(100, 101, "Editor"), win(200, 201, "Editor"),
              { ...win(300, 301, "Hidden"), is_on_screen: false }] });
      }
      if (name === "get_window_state") {
        return { ...success({ pid: mismatch ? 800 : args.pid, window_id: args.window_id, elements: [] }),
          observationId: 'observed-' + calls.length };
      }
      return success({});
    },
  };
  const host = createOfficialCuaHost({ platform: "linux", computerUseRuntime: runtime });
  t.after(() => host.dispose());
  const run = code => host.call({ code, description: "检查窗口选择" }, context);
  const check = async (code, pattern) => {
    const result = await run(code);
    assert.match(result.result, pattern, result.result);
  };
  await check("console.log(JSON.stringify(await cua.getCapabilities()))", /"accessibility":false/);
  await check("console.log((await cua.listApps()).map(x => x.id).join(','))", /100,200,isolated:900/);
  await check("await cua.getApp('Editor')", /多个匹配的应用/);
  await check("await cua.getApp('900')", /not found/i);
  await check("await (await (await cua.getApp('100')).getWindow('201')).getAccessibilityTree()", /可见目标窗口/);
  assert.equal(calls.some(c => c.name === "get_window_state"), false);
  await check("await (await (await cua.getApp('100')).getWindow('100')).typeText('test')", /无法确认正在接收/);
  assert.equal(calls.some(c => c.name === "type_text"), false);
  mismatch = true;
  await check("await (await (await cua.getApp('100')).getWindow('100')).getAccessibilityTree()", /目标窗口已变化/);
  mismatch = false;
  const isolated = await run("await (await (await cua.getApp('isolated:900')).getWindow('101')).typeText('麒麟')");
  assert.equal(isolated.ok, true, isolated.result);
  const sent = calls.filter(c => c.name === "type_text");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].args.pid, 900);
  assert.equal(sent[0].args.target_desktop, "isolated");
  includeCurrent = false;
  calls.length = 0;
  await check("await cua.getApp('isolated:900')", /not found/i);
  assert.ok(calls.every(c => c.name === "check_permissions"), JSON.stringify(calls));
  calls.length = 0;
  locked = true;
  await check("console.log(JSON.stringify(await cua.getCapabilities()))", /"sessionLocked":true/);
  assert.equal(calls.length, 0);
});
