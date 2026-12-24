import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { runAgent } from "../electron/agent.mts";
import { readReviewObservation } from "../electron/approval-context.mts";
import { getPromptDefinition } from "../electron/agent/prompt-locales.mts";
import { COMPUTER_USE_TOOL_PREFIX } from "../electron/computer-use.mts";
import { createComputerUseRuntime } from "../electron/desktop/computer-use-runtime.mts";

const prefix = COMPUTER_USE_TOOL_PREFIX;
const scope = { sessionId: "linux-trun-session", runId: "linux-trun-run" };
const idOf = result => result.result.match(/观察编号：([^\n]+)/)?.[1];

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function makePngBase64(width, height, paint) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = paint(x, y);
      const idx = y * stride + 1 + x * 4;
      raw[idx] = r; raw[idx + 1] = g; raw[idx + 2] = b; raw[idx + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

function mockTool(name, extraProps = {}, required = []) {
  return {
    name,
    description: `Native English description for ${name} which is verbose`,
    inputSchema: {
      type: "object",
      properties: {
        pid: { type: "integer" },
        window_id: { type: "integer" },
        scope: { type: "string" },
        delivery_mode: { type: "string" },
        capture_mode: { type: "string" },
        debug_image_out: { type: "string" },
        ui_tree_revision: { type: "integer" },
        ...extraProps,
      },
      required,
    },
  };
}

function linuxHarness({
  initialPng,
  freshPng,
  elements = [],
  treeMarkdown,
  truncated = false,
  revision = 1,
  sharedInput = false,
  isolatedProvider,
  failOnBackgroundClick = false,
} = {}) {
  const calls = [];
  let stateCalls = 0;
  let currentRev = revision;
  let lastObservedRev;
  const runtime = createComputerUseRuntime(
    { command: "unused", platform: "linux", arch: "x64", kind: "cua-driver", env: sharedInput ? { DYWORKER_CUA_ALLOW_SHARED_INPUT: "1" } : {} },
    () => ({
      tools: [
        mockTool("list_apps"),
        mockTool("list_windows", { app: { type: "string" }, on_screen_only: { type: "boolean" } }),
        mockTool("get_window_state", {
          include_accessibility_tree: { type: "boolean", description: "long english text" },
          include_screenshot: { type: "boolean", description: "long english text" },
          max_elements: { type: "integer", description: "long english text" },
          max_depth: { type: "integer", description: "long english text" },
          query: { type: "string" },
          since: { type: "string" },
        }, ["pid", "window_id"]),
        mockTool("click", {
          element_token: { type: "string" },
          x: { type: "number" },
          y: { type: "number" },
          button: { type: "string" },
          count: { type: "integer" },
          action: { type: "string" },
        }),
        mockTool("set_value", {
          element_token: { type: "string" },
          value: { type: "string" },
        }, ["value"]),
        mockTool("drag", {
          from_x: { type: "number" }, from_y: { type: "number" },
          to_x: { type: "number" }, to_y: { type: "number" },
        }, ["from_x", "from_y", "to_x", "to_y"]),
        mockTool("press_key", { key: { type: "string" } }, ["key"]),
        mockTool("hotkey", { keys: { type: "array", items: { type: "string" } } }, ["keys"]),
      ],
      async connect() {},
      async close() {},
      async callTool(name, args) {
        calls.push({ name, args });
        if (name === "list_apps") {
          return {
            text: "",
            structuredContent: {
              apps: [
                { name: "360极速浏览器", pid: 96832, running: true, active: false },
                { name: "旧应用", pid: 11111, running: false, active: false },
                { name: "无窗口的系统进程", pid: 22222, running: true, active: false },
              ],
            },
            images: [],
          };
        }
        if (name === "list_windows") {
          return {
            text: "", images: [],
            structuredContent: { windows: [
              { app_name: "360极速浏览器", pid: 96832, window_id: 777, is_on_screen: true },
              { app_name: "360极速浏览器", pid: 96832, window_id: 778, is_on_screen: true },
              { app_name: "不可见应用", pid: 33333, window_id: 779, is_on_screen: false },
            ] },
          };
        }
        if (name === "get_window_state") {
          stateCalls++;
          const rev = typeof currentRev === "function" ? currentRev(stateCalls) : currentRev;
          lastObservedRev = rev;
          const png = stateCalls === 1 ? initialPng : (typeof freshPng === "function" ? freshPng(stateCalls) : freshPng);
          const elList = typeof elements === "function" ? elements(stateCalls) : elements;
          const md = typeof treeMarkdown === "function" ? treeMarkdown(stateCalls) : treeMarkdown;
          return {
            text: md || "",
            structuredContent: {
              pid: 96832,
              window_id: 777,
              app_name: "360极速浏览器",
              window_title: "360极速浏览器 - OA待办",
              ui_tree_revision: rev,
              truncated,
              ...(md ? { tree_markdown: md } : {}),
              elements: elList,
            },
            images: args.include_screenshot && png ? [{ mimeType: "image/png", data: png }] : [],
          };
        }
        if (failOnBackgroundClick && args.delivery_mode === "background") {
          return { isError: true, errorCode: "background_unavailable", text: "background_unavailable: XSendEvent rejected", images: [] };
        }
        const expectedRev = typeof currentRev === "function" ? currentRev(stateCalls) : currentRev;
        if ((args.ui_tree_revision != null && args.ui_tree_revision !== expectedRev)
          || (lastObservedRev !== undefined && lastObservedRev !== expectedRev)) {
          return { isError: true, errorCode: "stale_revision", text: "stale_revision: revision mismatch", images: [] };
        }
        return { text: "ok", images: [] };
      },
    }),
    { isolatedProvider },
  );
  return { runtime, calls, bumpRevision: () => { currentRev = (typeof currentRev === "number" ? currentRev : 1) + 1; } };
}

test("Linux 后台不可用降级隔离桌面提示与坐标点击校验", async t => {
  const basePng = makePngBase64(200, 200, (x, y) => {
    if (x >= 80 && x <= 140 && y >= 90 && y <= 130) return [30, 120, 220, 255];
    return [245, 245, 245, 255];
  });

  // 1. 宿主机窗口不支持后台点击（background_unavailable）时，返回清晰提示，绝不偷切前台抢占键鼠
  {
    const { runtime, calls } = linuxHarness({ initialPng: basePng, freshPng: basePng, failOnBackgroundClick: true });
    t.after(() => runtime.stopAll());
    const obs = await runtime.call(prefix + "get_window_state", { pid: 96832, window_id: 777, include_screenshot: true }, scope);
    assert.equal(obs.ok, true);
    const clicked = await runtime.call(prefix + "click", { pid: 96832, window_id: 777, observation_id: idOf(obs), x: 110, y: 110 }, scope);
    assert.equal(clicked.ok, false);
    assert.match(clicked.result, /不支持后台无感操作.*未移动系统鼠标/);
    assert.equal(calls.find(c => c.name === "click").args.delivery_mode, "background");
  }

  // 2. 启用 Xvfb 隔离桌面后端时，开放 launch_isolated_app / get_isolated_desktop_state，且隔离动作允许 foreground 注入隔离 Xvfb 显示器
  {
    const isoCalls = [];
    const isoClient = {
      tools: [],
      async connect() {},
      async close() {},
      async callTool(name, args) {
        isoCalls.push({ name, args });
        if (name === "get_desktop_state") return { text: 'Display=:99 Window="QtApp"', images: [{ mimeType: "image/png", data: basePng }] };
        if (name === "get_window_state") {
          return {
            text: "",
            structuredContent: { pid: 888, window_id: 99, ui_tree_revision: 1, elements: [] },
            images: [{ mimeType: "image/png", data: basePng }],
          };
        }
        return { text: "ok", images: [] };
      },
    };
    const fakeProvider = {
      isAvailable: async () => ({ ok: true, backend: "Xvfb" }),
      getOrCreateSession: async () => ({
        display: ":99",
        client: isoClient,
        launchApp: async cmd => ({ ok: true, pid: 888, message: `已在 :99 启动 ${cmd}` }),
      }),
      stopSession: async () => {},
      stopAll: async () => {},
    };
    const { runtime } = linuxHarness({ initialPng: basePng, isolatedProvider: fakeProvider });
    t.after(() => runtime.stopAll());
    const defs = await runtime.definitions();
    assert.ok(defs.some(d => d.function.name === prefix + "launch_isolated_app"));
    assert.ok(defs.some(d => d.function.name === prefix + "get_isolated_desktop_state"));
    assert.ok(defs.find(d => d.function.name === prefix + "click").function.parameters.properties.target_desktop);

    const launch = await runtime.call(prefix + "launch_isolated_app", { command: "wps" }, scope);
    assert.equal(launch.ok, true);
    assert.match(launch.result, /:99/);

    const isoObs = await runtime.call(prefix + "get_window_state", { pid: 888, window_id: 99, target_desktop: "isolated", include_screenshot: true }, scope);
    assert.equal(isoObs.ok, true);
    assert.match(isoObs.result, /Linux 独立隔离桌面/);
    const isoClick = await runtime.call(prefix + "click", { pid: 888, window_id: 99, observation_id: idOf(isoObs), x: 100, y: 100, target_desktop: "isolated" }, scope);
    assert.equal(isoClick.ok, true, isoClick.result);
    assert.equal(isoCalls.find(c => c.name === "click").args.delivery_mode, "foreground");
  }
});

test("Linux 无障碍缺控件提示与不支持图片模型禁止坐标点击", async t => {
  const png = makePngBase64(100, 100, () => [200, 200, 200, 255]);
  const isoProvider = {
    isAvailable: async () => ({ ok: true, backend: "Xvfb" }),
    getOrCreateSession: async () => ({
      display: ":99",
      client: {
        tools: [],
        async connect() {},
        async close() {},
        async callTool() { return { text: "ok", images: [] }; },
      },
      launchApp: async () => ({ ok: true, message: "ok" }),
    }),
    stopSession: async () => {},
    stopAll: async () => {},
  };
  const { runtime, calls } = linuxHarness({ initialPng: png, freshPng: png, isolatedProvider: isoProvider });
  t.after(() => runtime.stopAll());

  // 1. 普通 get_window_state 返回无可用控件时给出明确提示（优先 browser__* 或隔离桌面）
  const bare = await runtime.call(prefix + "get_window_state", { pid: 96832, window_id: 777, include_screenshot: false }, scope);
  assert.equal(bare.ok, true);
  assert.match(bare.result, /未暴露可操作无障碍控件/);

  // 2. 支持视觉时正常截屏；随后因模型不支持图片（interfaceImagesSupported: false），禁止坐标点击与读取隔离桌面截图
  const obs = await runtime.call(prefix + "get_window_state", { pid: 96832, window_id: 777, include_screenshot: true }, scope);
  assert.equal(obs.ok, true);
  assert.equal(obs.images.length, 1);

  const blindClick = await runtime.call(
    prefix + "click",
    { pid: 96832, window_id: 777, observation_id: idOf(obs), x: 20, y: 20 },
    { ...scope, interfaceImagesSupported: false },
  );
  assert.equal(blindClick.ok, false);
  assert.match(blindClick.result, /不支持视觉识别.*element_token/);

  const blindIso = await runtime.call(prefix + "get_isolated_desktop_state", {}, { ...scope, interfaceImagesSupported: false });
  assert.equal(blindIso.ok, false);
  assert.match(blindIso.result, /不支持图片识别/);
  assert.ok(!calls.some(c => c.name === "click"));
});

test("Linux reviewer 模式：审核观察走 get_window_state，服从用户钩子，且执行前捕获 stale_revision", async t => {
  const png = makePngBase64(120, 120, () => [240, 240, 240, 255]);
  let stateCall = 0;
  const { runtime, calls, bumpRevision } = linuxHarness({
    initialPng: png,
    freshPng: png,
    revision: callsCount => (callsCount >= 3 ? 2 : 1),
  });
  t.after(() => runtime.stopAll());

  // hook 禁止观察时不绕过
  const blockedObs = await readReviewObservation({
    name: prefix + "click",
    args: { pid: 96832, window_id: 777, x: 50, y: 50 },
    availableNames: [prefix + "get_window_state"],
    check: async reader => reader === prefix + "get_window_state" ? { action: "block", message: "禁止读取窗口界面" } : undefined,
    execute: async () => assert.fail("不应绕过用户规则"),
  });
  assert.equal(blockedObs.available, false);
  assert.match(blockedObs.text, /禁止读取窗口界面/);

  // reviewer 模式端到端：第 1 次读取 revision=1 -> click 审核调用第 2 次 get_window_state (revision=1, 带截图) -> 审核放行后正式执行 click 时遇到第 3 次状态变更 -> stale_revision
  const { runtime: revRuntime, calls: revCalls, bumpRevision: bumpRev } = linuxHarness({
    initialPng: png,
    freshPng: png,
    revision: 1,
  });
  t.after(() => revRuntime.stopAll());
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-linux-reviewer-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const extraTools = await revRuntime.definitions();
  let step = 0;
  let reviewImages = 0;
  const approvals = [];
  const result = await runAgent({
    settings: { endpoint: "http://mock.local/v1/chat/completions", model: "vision-model", apiKey: "test", reviewerBackend: "main" },
    workspacePath: root,
    approvalMode: "reviewer",
    extraTools,
    onExtraTool: (name, args, ctx) => revRuntime.call(name, args, { ...scope, ...ctx }),
    requestApproval: async action => { approvals.push(action); return false; },
    conversation: [{ role: "user", content: "在 360 浏览器 (PID 96832, window_id 777) 点击待办坐标 (50, 50)" }],
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (String(body.messages?.[0]?.content || "").includes("安全审核助手")) {
        const last = body.messages.at(-1);
        if (Array.isArray(last?.content) && last.content.some(p => p.type === "image_url")) reviewImages++;
        // 审核通过后模拟界面发生变化（revision 升级）
        bumpRev();
        return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: '{"decision":"allow","reason":"用户授权点击待办"}' } }] }) };
      }
      step++;
      if (step === 1) {
        return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: prefix + "get_window_state", arguments: JSON.stringify({ pid: 96832, window_id: 777, include_screenshot: true }) } }] } }] }) };
      }
      if (step === 2) {
        const toolMsg = [...body.messages].reverse().find(m => m.role === "tool");
        const obsId = toolMsg?.content?.match(/观察编号：([^\n]+)/)?.[1];
        return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c2", type: "function", function: { name: prefix + "click", arguments: JSON.stringify({ pid: 96832, window_id: 777, observation_id: obsId, x: 50, y: 50 }) } }] } }] }) };
      }
      return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: "界面修订号过期，已停止等待重新观察。" } }] }) };
    },
  });
  assert.equal(approvals.length, 0);
  assert.equal(reviewImages, 1);
  assert.ok(revCalls.filter(c => c.name === "get_window_state").length >= 2);
  const clickCall = revCalls.find(c => c.name === "click");
  assert.equal(clickCall.args.delivery_mode, "background");
  assert.equal(clickCall.args.ui_tree_revision, undefined);
  assert.ok(result.executedMessages.some(m => m.role === "tool" && /界面修订号过期/.test(m.content)));
  void stateCall;
  void calls;
  void bumpRevision;
});

test("macOS 树省略提示下通过 query 过滤并凭 element_token 精准写入，拒绝伪造令牌与 revision 过期", async t => {
  const { runtime, bumpRevision } = linuxHarness({
    truncated: true,
    elements: [
      { element_index: 10, depth: 2, role: "text field", label: "标题", value: "原标题", element_token: "s0000000a:10" },
      { element_index: 12, depth: 2, role: "button", label: "保存", element_token: "s0000000a:12" },
    ],
  });
  // 覆写 platform 为 darwin 以验证 macOS 后台流程同样执行截断提示与 element_token 校验
  const macRuntime = createComputerUseRuntime(
    { command: "unused", platform: "darwin", arch: "arm64", kind: "cua-driver" },
    () => ({
      tools: [
        mockTool("list_apps"),
        mockTool("list_windows"),
        mockTool("get_window_state", { include_screenshot: { type: "boolean" }, include_accessibility_tree: { type: "boolean" }, query: { type: "string" } }, ["pid", "window_id"]),
        mockTool("click", { element_token: { type: "string" } }),
        mockTool("set_value", { element_token: { type: "string" }, value: { type: "string" } }, ["value"]),
      ],
      async connect() {},
      async close() {},
      async callTool(name, args) {
        if (name === "list_apps") {
          return { text: "", structuredContent: { apps: [{ name: "Safari", pid: 222, running: true, active: false }] }, images: [] };
        }
        if (name === "get_window_state") {
          return {
            text: "",
            structuredContent: {
              pid: 222,
              window_id: 901,
              app_name: "Safari",
              window_title: "项目编辑 - Safari",
              ui_tree_revision: 5,
              truncated: true,
              elements: [
                { element_index: 10, depth: 1, role: "text field", label: "标题", value: "原标题", element_token: "s000000de:10" },
                { element_index: 12, depth: 1, role: "button", label: "保存", element_token: "s000000de:12" },
              ],
            },
            images: [],
          };
        }
        return { text: "ok", images: [] };
      },
    }),
  );
  t.after(async () => {
    await runtime.stopAll();
    await macRuntime.stopAll();
  });

  const obs = await macRuntime.call(prefix + "get_window_state", { pid: 222, window_id: 901, query: "标题|保存", include_screenshot: false }, scope);
  assert.equal(obs.ok, true, obs.result);
  assert.match(obs.result, /控件树已截断/);
  assert.match(obs.result, /token=s000000de:10/);

  // 伪造/不在本次观察里的 element_token 直接被拒且不消耗原观察或拒绝合法重试前的观察
  const badToken = await macRuntime.call(prefix + "set_value", {
    pid: 222, window_id: 901, observation_id: idOf(obs), element_token: "s000000de:999", value: "新标题",
  }, scope);
  assert.equal(badToken.ok, false);
  assert.match(badToken.result, /element_token 不在最近一次窗口观察中/);

  const valid = await macRuntime.call(prefix + "set_value", {
    pid: 222, window_id: 901, observation_id: idOf(obs), element_token: "s000000de:10", value: "新标题",
  }, scope);
  assert.equal(valid.ok, true, valid.result);

  // stale_revision 测试
  const obsRev = await runtime.call(prefix + "get_window_state", { pid: 96832, window_id: 777, include_screenshot: false }, scope);
  bumpRevision();
  const stale = await runtime.call(prefix + "click", {
    pid: 96832, window_id: 777, observation_id: idOf(obsRev), element_token: "s0000000a:12",
  }, scope);
  assert.equal(stale.ok, false);
  assert.match(stale.result, /界面修订号过期/);
});

test("窗口切换后使旧观察失效并返回新观察；读取失败时不保留任何旧观察", async t => {
  let mode = "page1";
  const runtime = createComputerUseRuntime(
    { command: "unused", platform: "darwin", arch: "arm64", kind: "cua-driver" },
    () => ({
      tools: [
        mockTool("list_apps"),
        mockTool("get_window_state", { include_screenshot: { type: "boolean" }, include_accessibility_tree: { type: "boolean" } }, ["pid", "window_id"]),
        mockTool("click", { element_token: { type: "string" } }),
      ],
      async connect() {},
      async close() {},
      async callTool(name) {
        if (name === "list_apps") {
          return { text: "", structuredContent: { apps: [{ name: "Safari", pid: 222, running: true, active: false }] }, images: [] };
        }
        if (mode === "error") return { isError: true, text: "窗口已关闭", images: [] };
        if (mode === "page2") {
          return {
            text: "",
            structuredContent: {
              pid: 222, window_id: 901, app_name: "Safari", window_title: "项目详情 - Safari", ui_tree_revision: 2,
              elements: [{ element_index: 3, depth: 1, role: "button", label: "下一步", element_token: "s000000de:3" }],
            },
            images: [],
          };
        }
        return {
          text: "",
          structuredContent: {
            pid: 222, window_id: 901, app_name: "Safari", window_title: "首页 - Safari", ui_tree_revision: 1,
            elements: [{ element_index: 1, depth: 1, role: "button", label: "刷新", element_token: "s000000de:1" }],
          },
          images: [],
        };
      },
    }),
  );
  t.after(() => runtime.stopAll());

  const obs1 = await runtime.call(prefix + "get_window_state", { pid: 222, window_id: 901, include_screenshot: false }, scope);
  const id1 = idOf(obs1);
  assert.ok(id1);

  mode = "page2";
  const obs2 = await runtime.call(prefix + "get_window_state", { pid: 222, window_id: 901, include_screenshot: false }, scope);
  const id2 = idOf(obs2);
  assert.equal(obs2.ok, true);
  assert.ok(id2 && id2 !== id1);
  assert.match(obs2.result, /\[3\] button "下一步" token=s000000de:3/);
  assert.match(obs2.result, /目标窗口：pid=222 window_id=901/);

  const staleClick = await runtime.call(prefix + "click", { pid: 222, window_id: 901, observation_id: id1, element_token: "s000000de:1" }, scope);
  assert.equal(staleClick.ok, false);
  assert.match(staleClick.result, /观察编号无效或已过期/);

  const clickNew = await runtime.call(prefix + "click", { pid: 222, window_id: 901, observation_id: id2, element_token: "s000000de:3" }, scope);
  assert.equal(clickNew.ok, true, clickNew.result);

  const obs3 = await runtime.call(prefix + "get_window_state", { pid: 222, window_id: 901, include_screenshot: false }, scope);
  const id3 = idOf(obs3);
  mode = "error";
  const failedRead = await runtime.call(prefix + "get_window_state", { pid: 222, window_id: 901, include_screenshot: false }, scope);
  assert.equal(failedRead.ok, false);
  const clickAfterError = await runtime.call(prefix + "click", { pid: 222, window_id: 901, observation_id: id3, element_token: "s000000de:3" }, scope);
  assert.equal(clickAfterError.ok, false);
  assert.match(clickAfterError.result, /观察编号无效或已过期/);
});

test("Token 优化与安全裁剪：list_apps 过滤已退出应用、屏蔽底层危险参数且提示词统一指向 get_window_state", async t => {
  const { runtime } = linuxHarness();
  t.after(() => runtime.stopAll());

  const defs = await runtime.definitions();
  const stateTool = defs.find(d => d.function.name === prefix + "get_window_state");
  assert.ok(stateTool);
  assert.equal(stateTool.function.parameters.properties.debug_image_out, undefined);
  assert.equal(stateTool.function.parameters.properties.capture_mode, undefined);
  const clickTool = defs.find(d => d.function.name === prefix + "click");
  assert.equal(clickTool.function.parameters.properties.scope, undefined);
  assert.equal(clickTool.function.parameters.properties.delivery_mode, undefined);
  assert.equal(clickTool.function.parameters.properties.ui_tree_revision, undefined);

  const listed = await runtime.call(prefix + "list_apps", {}, scope);
  assert.equal(listed.ok, true);
  assert.match(listed.result, /360极速浏览器 — pid 96832 \[running\]/);
  assert.doesNotMatch(listed.result, /11111|22222|33333/);
  assert.deepEqual(listed.structuredContent.apps.map((app) => app.pid), [96832]);

  for (const locale of ["zh-CN", "zh-TW", "en-US", "ja-JP", "fr-FR", "ko-KR"]) {
    const prompt = getPromptDefinition(locale).applicationSafety;
    assert.match(prompt, /get_window_state/);
    assert.match(prompt, /observation_id/);
  }
});
