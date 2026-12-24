import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { COMPUTER_USE_TOOL_PREFIX, createEmbeddedCuaDriverClient, discoverComputerUseServer } from "../electron/computer-use.mts";
import { createAiCursorOverlayController } from "../electron/desktop/ai-cursor-overlay.mts";
import { createComputerUseRuntime } from "../electron/desktop/computer-use-runtime.mts";
import { createDockerIsolatedDesktopProvider } from "../electron/desktop/docker-isolated-display.mts";
import { runIsolatedDirectoryWorker, runIsolatedDriverWorker } from "../electron/desktop/linux-isolated-worker.mts";
import { createMacosIsolatedDesktopProvider } from "../electron/desktop/macos-isolated-display.mts";
import { createWindowsIsolatedDesktopProvider, buildWindowsSandboxConfigXml } from "../electron/desktop/windows-isolated-display.mts";
import { captureFrameFromClient, createDirectoryJsonRpcClient, dispatchHumanInputToClient } from "../electron/desktop/remote-isolated-bridge.mts";
import { markBackgroundWindow, onlyBackgroundWindowsRemain } from "../electron/desktop/window-lifecycle.mts";
import { desktopIpcPlugin } from "../electron/host/plugins/desktop-ipc.mts";
import { deserializeSettings, serializeSettings } from "../electron/settings.mts";
import { cursorActionText, mapDomKeyName, mapPreviewPointToDesktop } from "../src/features/toolpanel/desktopPreviewUtils.ts";

const samplePngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFklEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";

const serverConfig = (platform = "darwin") => ({
  id: "computer-use",
  kind: "cua-driver",
  platform,
  arch: platform === "win32" ? "x64" : "arm64",
  modulePath: "",
  nativePackage: "",
  nativePath: "",
  command: "",
  args: [],
  env: {},
  requestTimeoutMs: 5000,
  shutdownGraceMs: 500,
});

function createFakeTool(name, extra = {}) {
  return {
    name,
    description: name,
    inputSchema: {
      type: "object",
      properties: {
        pid: { type: "integer" },
        window_id: { type: "integer" },
        ...extra,
      },
    },
  };
}

async function startMockBridgeServer(t, { token = "" } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    if (token && req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
      return;
    }
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      calls.push(body);
      res.writeHead(200, { "content-type": "application/json" });
      if (body.method === "init") {
        res.end(JSON.stringify({ id: body.id, ok: true, tools: [createFakeTool("get_desktop_state"), createFakeTool("click", { x: { type: "number" }, y: { type: "number" } })] }));
      } else if (body.method === "captureFrame") {
        res.end(JSON.stringify({
          id: body.id,
          ok: true,
          frame: { ok: true, dataUrl: `data:image/png;base64,${samplePngBase64}`, width: 1440, height: 900 },
        }));
      } else if (body.method === "humanInput") {
        res.end(JSON.stringify({ id: body.id, ok: true, inputResult: { ok: true, message: "sent" } }));
      } else if (body.method === "launchApp") {
        res.end(JSON.stringify({ id: body.id, ok: true, launched: { ok: true, pid: 5150, message: `已启动 ${body.command}` } }));
      } else if (body.method === "callTool") {
        res.end(JSON.stringify({ id: body.id, ok: true, result: { text: `ok:${body.toolName}`, images: [] } }));
      } else {
        res.end(JSON.stringify({ id: body.id, ok: true }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { port: server.address().port, calls };
}

test("Docker 隔离桌面提供者：环境探针、容器生命周期、抓帧与人工接管输入", async (t) => {
  const unavailable = createDockerIsolatedDesktopProvider(serverConfig("darwin"), {
    which: async () => null,
    pathExists: () => false,
  });
  const unavailRes = await unavailable.isAvailable();
  assert.equal(unavailRes.ok, false);
  assert.match(unavailRes.reason, /未检测到 Docker/);

  const bridge = await startMockBridgeServer(t);
  const dockerCalls = [];
  const provider = createDockerIsolatedDesktopProvider(serverConfig("darwin"), {
    platform: "darwin",
    which: async () => "/usr/local/bin/docker",
    execProc: async (_file, args) => {
      dockerCalls.push(args);
      if (args[0] === "info") return { stdout: "27.0.0\n", stderr: "" };
      if (args[0] === "image" && args[1] === "inspect") return { stdout: "ok\n", stderr: "" };
      if (args[0] === "run") return { stdout: "cid-123\n", stderr: "" };
      if (args[0] === "port") return { stdout: `127.0.0.1:${bridge.port}\n`, stderr: "" };
      if (args[0] === "rm") return { stdout: "", stderr: "" };
      return { stdout: "", stderr: "" };
    },
    fetchImpl: async (url, init) => {
      // 跳过 bearer token 比对（mock server 允许无 token；真实环境会校验随机 token）
      const headers = { ...(init?.headers || {}) };
      delete headers.authorization;
      return fetch(url, { ...init, headers });
    },
  });
  t.after(() => provider.stopAll());

  const avail = await provider.isAvailable();
  assert.equal(avail.ok, true);
  assert.equal(avail.backend, "docker-xvfb");

  const session = await provider.getOrCreateSession("s1");
  assert.equal(session.backend, "docker-xvfb");

  const launched = await session.launchApp("firefox", ["--new-window"]);
  assert.equal(launched.ok, true);
  assert.equal(launched.pid, 5150);

  const frame = await session.captureFrame();
  assert.equal(frame.ok, true);
  assert.equal(frame.width, 1440);
  assert.match(frame.dataUrl, /^data:image\/png;base64,/);

  const inputRes = await session.sendHumanInput({ type: "click", x: 120, y: 240, button: "left" });
  assert.equal(inputRes.ok, true);

  await provider.stopSession("s1");
  assert.ok(dockerCalls.some((c) => c[0] === "rm" && c[1] === "-f"));
});

test("macOS 隔离提供者：Lume VM 优先并在缺失时自动回退至 Docker 兜底", async (t) => {
  const bridge = await startMockBridgeServer(t);

  // 1. Lume VM 就绪时走 macos-lume
  const lumeProvider = createMacosIsolatedDesktopProvider(serverConfig("darwin"), {
    platform: "darwin",
    arch: "arm64",
    env: { DYWORKER_LUME_BRIDGE_URL: `http://127.0.0.1:${bridge.port}` },
    dockerProvider: {
      isAvailable: async () => ({ ok: true, backend: "docker-xvfb" }),
      getOrCreateSession: async () => { throw new Error("should not call docker"); },
      stopSession: async () => {},
      stopAll: async () => {},
    },
  });
  const lumeAvail = await lumeProvider.isAvailable();
  assert.equal(lumeAvail.ok, true);
  assert.equal(lumeAvail.backend, "macos-lume");
  const lumeSession = await lumeProvider.getOrCreateSession("mac-lume");
  assert.equal(lumeSession.backend, "macos-lume");
  assert.equal((await lumeSession.captureFrame()).ok, true);
  await lumeProvider.stopAll();

  // 2. 无 Lume 且无 bridge 时无缝回退至 Docker 兜底
  let dockerUsed = false;
  const fallbackProvider = createMacosIsolatedDesktopProvider(serverConfig("darwin"), {
    platform: "darwin",
    arch: "arm64",
    env: {},
    which: async () => null,
    pathExists: () => false,
    fetchImpl: async () => { throw new Error("no lume daemon"); },
    dockerProvider: {
      isAvailable: async () => ({ ok: true, backend: "docker-xvfb" }),
      getOrCreateSession: async (key) => {
        dockerUsed = true;
        return {
          id: key,
          display: "docker:90",
          backend: "docker-xvfb",
          client: { tools: [], connect: async () => {}, close: async () => {}, callTool: async () => ({ text: "ok", images: [] }) },
          launchApp: async () => ({ ok: true, message: "docker ok" }),
          close: async () => {},
        };
      },
      stopSession: async () => {},
      stopAll: async () => {},
    },
  });
  const fbAvail = await fallbackProvider.isAvailable();
  assert.equal(fbAvail.ok, true);
  assert.equal(fbAvail.backend, "docker-xvfb");
  await fallbackProvider.getOrCreateSession("fallback-1");
  assert.equal(dockerUsed, true);
});

test("Windows 隔离提供者：生成规范 .wsb 配置、目录文件桥接 RPC 与家庭版 Docker 回退", async (t) => {
  const xml = buildWindowsSandboxConfigXml({
    hostRuntimeFolder: "C:\\Program Files\\DYWorker\\resources",
    hostExecFolder: "C:\\Program Files\\DYWorker",
    bridgeHostFolder: "C:\\Temp\\dyw-bridge&demo",
    sandboxLogonCommand: "cmd /c C:\\dyworker-bridge\\sandbox-start.cmd",
  });
  assert.match(xml, /<ReadOnly>true<\/ReadOnly>/);
  assert.match(xml, /<HostFolder>C:\\Temp\\dyw-bridge&amp;demo<\/HostFolder>/);
  assert.match(xml, /<SandboxFolder>C:\\dyworker-exec<\/SandboxFolder>/);

  // 端到端测试 Windows Sandbox .wsb 生成、目录 RPC 通信、抓帧与销毁清理临时目录
  let capturedWsbPath = "";
  let stopResponder = false;
  const winProvider = createWindowsIsolatedDesktopProvider(
    { ...serverConfig("win32"), env: {} },
    {
      platform: "win32",
      which: async (bin) => (bin === "WindowsSandbox.exe" ? "C:\\Windows\\System32\\WindowsSandbox.exe" : null),
      pathExists: () => true,
      connectTimeoutMs: 4000,
      spawnProc: (_cmd, args) => {
        const proc = new EventEmitter();
        proc.pid = 7788;
        proc.exitCode = null;
        proc.killed = false;
        proc.kill = () => {
          proc.killed = true;
          proc.exitCode = 0;
          stopResponder = true;
          queueMicrotask(() => proc.emit("exit", 0));
          return true;
        };
        capturedWsbPath = args.at(-1);
        const rpcDir = path.join(path.dirname(capturedWsbPath), "bridge", "rpc");
        void (async () => {
          while (!stopResponder) {
            try {
              const entries = await fs.readdir(rpcDir);
              for (const name of entries.filter((f) => /^req-\d+\.json$/.test(f))) {
                const reqFile = path.join(rpcDir, name);
                const req = JSON.parse(await fs.readFile(reqFile, "utf8"));
                await fs.rm(reqFile, { force: true });
                let payload = { id: req.id, ok: true };
                if (req.method === "init") {
                  payload.tools = [createFakeTool("click")];
                } else if (req.method === "captureFrame") {
                  payload.frame = { ok: true, dataUrl: `data:image/png;base64,${samplePngBase64}`, width: 1280, height: 720 };
                } else if (req.method === "launchApp") {
                  payload.launched = { ok: true, pid: 902, message: `沙箱已启动 ${req.command}` };
                } else if (req.method === "humanInput") {
                  payload.inputResult = { ok: true, message: "ok" };
                }
                await fs.writeFile(path.join(rpcDir, `res-${req.id}.json`), JSON.stringify(payload), "utf8");
              }
            } catch {
              // 目录尚未建好或已停止
            }
            await new Promise((r) => setTimeout(r, 15));
          }
        })();
        return proc;
      },
    },
  );
  t.after(() => {
    stopResponder = true;
    return winProvider.stopAll();
  });
  assert.equal((await winProvider.isAvailable()).backend, "windows-sandbox");
  const wsbSession = await winProvider.getOrCreateSession("wsb-1");
  assert.equal(wsbSession.backend, "windows-sandbox");
  assert.match(await fs.readFile(capturedWsbPath, "utf8"), /<LogonCommand>/);
  assert.equal((await wsbSession.launchApp("notepad.exe")).pid, 902);
  assert.equal((await wsbSession.captureFrame()).width, 1280);
  assert.equal((await wsbSession.sendHumanInput({ type: "type", text: "你好" })).ok, true);
  await winProvider.stopSession("wsb-1");
  await assert.rejects(fs.stat(path.dirname(capturedWsbPath)));

  // 额外验证共享目录 RPC 客户端能识别底层真实 runIsolatedDirectoryWorker 模块的导出且无异常
  assert.equal(typeof runIsolatedDirectoryWorker, "function");
  assert.equal(typeof createDirectoryJsonRpcClient, "function");

  // Windows 家庭版（无 WindowsSandbox.exe）降级 Docker
  const winHome = createWindowsIsolatedDesktopProvider(serverConfig("win32"), {
    platform: "win32",
    which: async () => null,
    pathExists: () => false,
    dockerProvider: {
      isAvailable: async () => ({ ok: true, backend: "docker-xvfb" }),
      getOrCreateSession: async (id) => ({
        id,
        display: "docker:90",
        backend: "docker-xvfb",
        client: { tools: [], connect: async () => {}, close: async () => {}, callTool: async () => ({ text: "ok", images: [] }) },
        launchApp: async () => ({ ok: true, message: "ok" }),
        close: async () => {},
      }),
      stopSession: async () => {},
      stopAll: async () => {},
    },
  });
  const homeAvail = await winHome.isAvailable();
  assert.equal(homeAvail.ok, true);
  assert.equal(homeAvail.backend, "docker-xvfb");
  await winHome.stopAll();
});

test("跨平台 Runtime 隔离开放、AI 绝对光标定位、实时抓帧与人工接管输入", async (t) => {
  const cursorEvents = [];
  const isoEvents = [];
  const inputLog = [];
  const fakeIsoClient = {
    tools: [],
    async connect() {},
    async close() {},
    async callTool(name, args) {
      inputLog.push({ name, args });
      if (name === "get_desktop_state") {
        return { text: "Display=docker:90", images: [{ mimeType: "image/png", data: samplePngBase64 }] };
      }
      if (name === "get_window_state") {
        return {
          text: "",
          structuredContent: {
            pid: 333,
            window_id: 44,
            window_bounds: { x: 20, y: 30, width: 600, height: 400 },
            screenshot_scale: 2,
            elements: [{ element_index: 1, role: "button", label: "登录", element_token: "s0000014d:1", frame: { x: 100, y: 80, w: 60, h: 20 } }],
          },
          images: [{ mimeType: "image/png", data: samplePngBase64 }],
        };
      }
      return { text: "ok", images: [] };
    },
  };
  const provider = {
    isAvailable: async () => ({ ok: true, backend: "docker-xvfb" }),
    getOrCreateSession: async (id) => ({
      id,
      display: "docker:90",
      backend: "docker-xvfb",
      client: fakeIsoClient,
      launchApp: async (cmd) => ({ ok: true, pid: 333, message: `已启动 ${cmd}` }),
      close: async () => {},
    }),
    stopSession: async () => {},
    stopAll: async () => {},
  };
  const hostClient = () => ({
    tools: [
      createFakeTool("list_apps"),
      createFakeTool("get_window_state", { include_screenshot: { type: "boolean" }, include_accessibility_tree: { type: "boolean" } }),
      createFakeTool("click", { x: { type: "number" }, y: { type: "number" }, element_token: { type: "string" } }),
    ],
    async connect() {},
    async close() {},
    async callTool(name) {
      if (name === "list_apps") {
        return { text: "", structuredContent: { apps: [{ pid: 901, running: true, active: false }] }, images: [] };
      }
      if (name === "get_window_state") {
        return {
          text: "",
          structuredContent: {
            pid: 901,
            window_id: 12,
            window_bounds: { x: 100, y: 200, width: 800, height: 600 },
            screenshot_scale: 2,
            elements: [{ element_index: 5, role: "button", label: "提交", element_token: "s00000385:5", frame: { x: 150, y: 250, w: 80, h: 30 } }],
          },
          images: [{ mimeType: "image/png", data: samplePngBase64 }],
        };
      }
      return { text: "ok", images: [] };
    },
  });

  const runtime = createComputerUseRuntime(serverConfig("darwin"), hostClient, {
    isolatedProvider: provider,
    onCursorEvent: (ev) => cursorEvents.push(ev),
    onIsolatedSessionEvent: (ev) => isoEvents.push(ev),
  });
  t.after(() => runtime.stopAll());

  // 1. macOS 上有可用隔离后端时开放隔离工具
  const defs = await runtime.definitions();
  assert.ok(defs.some((d) => d.function.name === `${COMPUTER_USE_TOOL_PREFIX}launch_isolated_app`));
  assert.ok(defs.some((d) => d.function.name === `${COMPUTER_USE_TOOL_PREFIX}get_isolated_desktop_state`));

  const scope = { sessionId: "ui-s1", runId: "ui-r1" };
  // 2. 宿主机后台控件点击触发精确全屏逻辑坐标（frame 中心: x=150+40=190, y=250+15=265）
  const hostObs = await runtime.call(`${COMPUTER_USE_TOOL_PREFIX}get_window_state`, { pid: 901, window_id: 12, include_screenshot: true }, scope);
  const obsId = hostObs.result.match(/观察编号：([^\n]+)/)?.[1];
  await runtime.call(`${COMPUTER_USE_TOOL_PREFIX}click`, { pid: 901, window_id: 12, observation_id: obsId, element_token: "s00000385:5" }, scope);
  assert.equal(cursorEvents.length, 1);
  assert.equal(cursorEvents[0].isolated, false);
  assert.equal(cursorEvents[0].x, 190);
  assert.equal(cursorEvents[0].y, 265);
  assert.equal(cursorEvents[0].label, "提交");

  // 3. 隔离应用启动 -> 状态查询 -> 抓帧 -> 人工点击转发
  const launched = await runtime.call(`${COMPUTER_USE_TOOL_PREFIX}launch_isolated_app`, { command: "wechat" }, scope);
  assert.equal(launched.ok, true);
  assert.ok(isoEvents.some((e) => e.type === "app_launched" && e.command === "wechat"));

  const status = await runtime.getIsolatedStatus();
  assert.equal(status.available, true);
  assert.equal(status.sessions.length, 1);
  assert.deepEqual(status.sessions[0].launchedApps, ["wechat"]);
  assert.equal((await runtime.getIsolatedStatus("another-run")).sessions.length, 0);
  assert.equal((await runtime.captureIsolatedFrame("another-run")).ok, false);
  assert.equal((await runtime.sendIsolatedInput("another-run", { type: "click", x: 1, y: 1 })).ok, false);
  assert.equal(inputLog.length, 0);

  const frame = await runtime.captureIsolatedFrame(status.sessions[0].sessionKey);
  assert.equal(frame.ok, true);
  assert.equal(frame.width, 10);

  const humanRes = await runtime.sendIsolatedInput(status.sessions[0].sessionKey, {
    type: "click",
    x: 420,
    y: 180,
    button: "left",
  });
  assert.equal(humanRes.ok, true);
  assert.ok(inputLog.some((c) => c.name === "click" && c.args.x === 420 && c.args.target?.kind === "desktop"));

  await runtime.stopIsolatedSession(status.sessions[0].sessionKey);
  assert.ok(isoEvents.some((e) => e.type === "stopped"));
});

function createTestCursor(options = {}) {
  const createdWindows = [];
  const overlay = createAiCursorOverlayController({
    platform: "darwin",
    autoHideMs: 40,
    getScreenWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
    ...options,
    createWindow: (opts) => {
      const win = {
        opts,
        bounds: null,
        visible: false,
        destroyed: false,
        ignoredMouse: false,
        workspaceCalls: [],
        scripts: [],
        isDestroyed: () => win.destroyed,
        setIgnoreMouseEvents: (ignore) => { win.ignoredMouse = ignore; },
        setAlwaysOnTop: () => {},
        setVisibleOnAllWorkspaces: (visible, options) => { win.workspaceCalls.push({ visible, options }); },
        setBounds: (b) => { win.bounds = b; },
        showInactive: () => { win.visible = true; },
        hide: () => { win.visible = false; },
        close: () => { win.destroyed = true; },
        loadURL: async () => {},
        webContents: { executeJavaScript: async (code) => { win.scripts.push(code); } },
      };
      createdWindows.push(win);
      return win;
    },
  });
  return { overlay, createdWindows };
}

test("副屏窗口内的光标跟随移屏，窗口关闭后隐藏，已有屏幕坐标不重复换算", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let origin = { x: -396, y: -1462 };
  const { overlay, createdWindows } = createTestCursor({
    getWindowOrigin: id => id === "42" ? origin : undefined,
    getScreenWorkArea: point => point.y < 0
      ? { x: -556, y: -1692, width: 3008, height: 1692 }
      : { x: 0, y: 0, width: 1710, height: 1107 },
    screenToDipPoint: () => assert.fail("macOS 窗口坐标不应按像素再次缩放"),
  });
  t.after(() => overlay.dispose());
  const event = { action: "click", x: 110, y: 80, windowId: "42", windowRelative: true, hasScreenCoords: false };
  await overlay.reportAction({ ...event, windowId: "missing" });
  assert.equal(createdWindows.length, 0);
  await overlay.reportAction(event);
  const [win] = createdWindows;
  assert.deepEqual([win.opts.x, win.opts.y], [-308, -1404]);
  origin = { x: 200, y: 264 };
  t.mock.timers.tick(250);
  assert.deepEqual([win.bounds.x, win.bounds.y], [288, 322]);
  origin = { x: 652, y: -83 };
  t.mock.timers.tick(250);
  assert.equal(win.bounds.y + win.bounds.height, 0);
  assert.match(win.scripts.at(-1), /__dywPlaceCursor\?\.\(22, 117\)/);
  origin = undefined;
  t.mock.timers.tick(250);
  assert.equal(win.visible, false);
  await overlay.reportAction({ ...event, windowRelative: false, hasScreenCoords: true });
  assert.equal(win.visible, true);
  assert.deepEqual([win.bounds.x, win.bounds.y], [88, 58]);
});

test("Windows 跨屏拖拽按起点和终点各自所在屏幕的缩放定位", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { overlay, createdWindows } = createTestCursor({
    platform: "win32",
    getWindowOrigin: () => ({ x: 1600, y: 200 }),
    screenToDipPoint: ({ x, y }) => x < 1920 ? { x, y } : { x: 1920 + (x - 1920) / 2, y: y / 2 },
    getScreenWorkArea: ({ x }) => ({ x: x < 1920 ? 0 : 1920, y: 0, width: 1920, height: 1080 }),
  });
  t.after(() => overlay.dispose());
  await overlay.reportAction({
    action: "drag", windowId: "71", windowRelative: true, hasScreenCoords: false,
    x: 60, y: 100, toX: 720, toY: 400,
  });
  const [win] = createdWindows;
  assert.deepEqual([win.bounds.x, win.bounds.y], [1638, 278]);
  t.mock.timers.tick(250);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([win.bounds.x, win.bounds.y], [2098, 278]);
});

test("AI 悬浮光标浮窗不抢焦点、隔离动作不弹主屏、支持快速关闭开关", async () => {
  const { overlay, createdWindows } = createTestCursor();

  // 隔离桌面或无屏幕坐标动作不创建物理浮窗
  await overlay.reportAction({
    sessionId: "s", runId: "r", isolated: true, action: "click", x: 100, y: 100, hasScreenCoords: true, timestamp: Date.now(),
  });
  assert.equal(createdWindows.length, 0);

  // 宿主机坐标动作展示无焦点浮窗，且清洗特殊控制符（如 \uFFFC）
  await overlay.reportAction({
    sessionId: "s", runId: "r", isolated: false, action: "click", x: 300, y: 200, hasScreenCoords: true, label: "首次下载次数\uFFFC", timestamp: Date.now(),
  });
  assert.equal(createdWindows.length, 1);
  assert.equal(createdWindows[0].opts.focusable, false);
  assert.equal(createdWindows[0].opts.transparent, true);
  assert.equal(createdWindows[0].ignoredMouse, true);
  assert.deepEqual(createdWindows[0].workspaceCalls, [
    { visible: true, options: { visibleOnFullScreen: true, skipTransformProcessType: true } },
  ]);
  assert.equal(createdWindows[0].visible, true);
  assert.equal(createdWindows[0].bounds.x, 300 - 22);
  assert.match(createdWindows[0].scripts[0], /首次下载次数/);
  assert.ok(!createdWindows[0].scripts[0].includes("\uFFFC"));

  // 等待 autoHideMs 到期后：仅隐藏鼠标旁边的文本标签，蓝色鼠标指针本身常驻保持可见
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(createdWindows[0].visible, true);
  assert.ok(createdWindows[0].scripts.some((code) => code.includes("__dywHideLabel")));

  // 开关关闭后立即隐藏；再次打开开关后在最后位置恢复静默常驻指针（不带旧文本）
  overlay.setEnabled(false);
  assert.equal(createdWindows[0].visible, false);
  overlay.setEnabled(true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(createdWindows[0].visible, true);
  assert.match(createdWindows[0].scripts.at(-1), /__dywShowCursor\?\.\(""/);

  // 任务退出/暂停调用 hide() 后立即隐藏指针且清除 lastPoint（后续重启开关不会把旧任务光标复活）
  overlay.hide();
  assert.equal(createdWindows[0].visible, false);
  assert.ok(createdWindows[0].scripts.at(-1).includes("__dywHideCursor"));
  const scriptsBeforeToggle = createdWindows[0].scripts.length;
  overlay.setEnabled(false);
  overlay.setEnabled(true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(createdWindows[0].visible, false);
  assert.equal(createdWindows[0].scripts.length, scriptsBeforeToggle + 1);

  overlay.dispose();
  assert.equal(createdWindows[0].destroyed, true);
});

test("desktopIpcPlugin 校验来源、Settings 持久化 aiCursorOverlay、deb recommends 含 xvfb/openbox", async () => {
  const handlers = new Map();
  let overlayState = true;
  const plugin = desktopIpcPlugin({
    trustedHandle: (ch, fn) => handlers.set(ch, fn),
    isTrustedRendererUrl: (url) => String(url || "").startsWith("app://dyworker"),
    getIsolatedStatus: async () => ({ available: true, backend: "docker-xvfb", sessions: [] }),
    captureIsolatedFrame: async () => ({ ok: true, dataUrl: `data:image/png;base64,${samplePngBase64}` }),
    sendIsolatedInput: async () => ({ ok: true }),
    stopIsolatedSession: async () => ({ ok: true }),
    isAiCursorEnabled: () => overlayState,
    setAiCursorEnabled: (next) => { overlayState = next; },
  });
  plugin.apply();

  const untrusted = await handlers.get("isolated-desktop:status")({ senderFrame: { url: "https://evil.example" } });
  assert.equal(untrusted.ok, false);

  const trusted = await handlers.get("isolated-desktop:status")({ senderFrame: { url: "app://dyworker/index.html" } });
  assert.equal(trusted.ok, true);
  assert.equal(trusted.aiCursorOverlay, true);

  await handlers.get("isolated-desktop:set-cursor-overlay")(
    { senderFrame: { url: "app://dyworker/index.html" } },
    { enabled: false },
  );
  assert.equal(overlayState, false);

  const defaults = deserializeSettings({});
  assert.equal(defaults.fullCdpAccess, true);
  assert.equal(defaults.verifiedDesktopSteps, true);
  assert.equal(defaults.aiCursorOverlay, true);
  assert.equal(deserializeSettings(serializeSettings({ aiCursorOverlay: false })).aiCursorOverlay, false);
  assert.equal(cursorActionText({ x: 1, y: 1, action: "click", label: "首次下载\uFFFC", timestamp: 1 }), "AI · 点击 首次下载");

  const pkg = JSON.parse(await fs.readFile(path.resolve("package.json"), "utf8"));
  assert.ok(pkg.build.deb.recommends.includes("xvfb"));
  for (const dep of ["bubblewrap", "dbus", "x11-utils", "at-spi2-core", "libgbm1", "libasound2"]) {
    assert.ok(pkg.build.deb.depends.includes(dep), dep);
  }
  assert.ok(pkg.build.deb.recommends.includes("openbox"));

  assert.deepEqual(
    mapPreviewPointToDesktop(350, 225, { left: 100, top: 100, width: 500, height: 250 }, 1440, 900),
    { x: 720, y: 450 },
  );
  assert.equal(mapPreviewPointToDesktop(10, 10, { left: 0, top: 0, width: 0, height: 0 }, 1440, 900), null);
  assert.equal(mapDomKeyName("Enter"), "Return");
  assert.equal(mapDomKeyName(" "), "space");
  assert.equal(cursorActionText({ x: 1, y: 1, action: "click", label: "确定", timestamp: 1 }), "AI · 点击 确定");
});

test("真实验收契约：asarUnpack 完整覆盖解包 Worker 相对导入闭包，且悬浮光标窗不阻塞应用关闭退出", async () => {
  const pkg = JSON.parse(await fs.readFile(path.resolve("package.json"), "utf8"));
  const unpackPatterns = pkg.build.asarUnpack || [];
  const matchesUnpack = (distRel) =>
    unpackPatterns.some((pattern) => {
      if (pattern === distRel) return true;
      if (pattern.endsWith("/**/*")) {
        const prefix = pattern.slice(0, -4);
        return distRel.startsWith(prefix);
      }
      return false;
    });

  // 从源码递归追踪 linux-isolated-worker.mts 的全部相对导入，映射到 dist/electron/**/*.mjs 核验全部进 asarUnpack
  const visited = new Set();
  async function traceSrc(srcFile) {
    const abs = path.resolve(srcFile);
    if (visited.has(abs)) return;
    visited.add(abs);
    const content = await fs.readFile(abs, "utf8");
    const re = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;
    for (const m of content.matchAll(re)) {
      await traceSrc(path.resolve(path.dirname(abs), m[1]));
    }
  }
  await traceSrc("electron/desktop/linux-isolated-worker.mts");
  assert.ok(visited.size >= 3);

  for (const srcAbs of visited) {
    const relFromElectron = path.relative(path.resolve("electron"), srcAbs).split(path.sep).join("/");
    const distRel = `dist/electron/${relFromElectron.replace(/\.mts$/, ".mjs").replace(/\.ts$/, ".js")}`;
    assert.equal(
      matchesUnpack(distRel),
      true,
      `解包隔离 Worker 依赖文件 ${distRel} 未列入 package.json 的 build.asarUnpack，打包运行将报 ERR_MODULE_NOT_FOUND`,
    );
  }

  // 主进程源码必须把 aiCursorOverlay 创建的窗口登记为后台辅助窗，避免主窗口关闭后进程无法退出
  const mainSrc = await fs.readFile(path.resolve("electron/main.mts"), "utf8");
  assert.match(mainSrc, /createAiCursorOverlayController\([\s\S]*?markBackgroundWindow\(win\)/);

  const mainWin = { isDestroyed: () => false };
  const cursorWin = { isDestroyed: () => false };
  markBackgroundWindow(cursorWin);
  assert.equal(onlyBackgroundWindowsRemain([mainWin, cursorWin]), false);
  mainWin.isDestroyed = () => true;
  assert.equal(onlyBackgroundWindowsRemain([mainWin, cursorWin]), true);
});

test("真实验收契约：人工接管动作参数 100% 符合真实 @trycua/cua-driver Schema、HiDPI 屏幕尺寸透传及跨沙箱驱动发现", async (t) => {
  // 1. HiDPI 缩略图与逻辑屏幕尺寸分离验证
  const hidpiFrame = await captureFrameFromClient({
    tools: [],
    connect: async () => {},
    close: async () => {},
    callTool: async () => ({
      isError: false,
      text: "ok",
      images: [{ mimeType: "image/png", data: samplePngBase64 }],
      structuredContent: {
        screenshot_width: 1280,
        screenshot_height: 800,
        screen_width: 1920,
        screen_height: 1200,
      },
    }),
  });
  assert.equal(hidpiFrame.ok, true);
  assert.equal(hidpiFrame.width, 1280);
  assert.equal(hidpiFrame.height, 800);
  assert.equal(hidpiFrame.screenWidth, 1920);
  assert.equal(hidpiFrame.screenHeight, 1200);

  // 2. 与本机真实 @trycua/cua-driver MCP Schema 逐项校验人工输入（含双击 count=2 走 click 而非无 target 的 double_click）
  const realSrv = discoverComputerUseServer();
  if (realSrv) {
    const realClient = createEmbeddedCuaDriverClient(realSrv);
    await realClient.connect();
    t.after(() => realClient.close());
    const schemaByName = new Map(realClient.tools.map((tool) => [tool.name, tool.inputSchema]));

    const recorded = [];
    const verifyingClient = {
      tools: realClient.tools,
      connect: async () => {},
      close: async () => {},
      callTool: async (name, args) => {
        const schema = schemaByName.get(name);
        assert.ok(schema, `真实驱动不存在工具 ${name}`);
        const allowedProps = new Set(Object.keys(schema.properties || {}));
        if (schema.additionalProperties === false) {
          for (const key of Object.keys(args || {})) {
            assert.ok(
              allowedProps.has(key),
              `工具 ${name} 收到真实 Schema 不允许的参数字段 "${key}"（允许：${[...allowedProps].join(", ")}）`,
            );
          }
        }
        for (const reqKey of schema.required || []) {
          assert.notEqual(args?.[reqKey], undefined, `工具 ${name} 缺少必填字段 "${reqKey}"`);
        }
        recorded.push({ name, args });
        return { isError: false, text: "verified", images: [] };
      },
    };

    const inputs = [
      { type: "move", x: 100, y: 200 },
      { type: "click", x: 100, y: 200, button: "left", count: 1 },
      { type: "click", x: 100, y: 200, button: "right", count: 1 },
      { type: "click", x: 150, y: 250, button: "left", count: 2 },
      { type: "scroll", x: 300, y: 400, direction: "down", amount: 3 },
      { type: "type", text: "验收通过" },
      { type: "key", key: "Return" },
      { type: "key", key: "a", modifiers: ["ctrl"] },
    ];
    for (const ev of inputs) {
      const res = await dispatchHumanInputToClient(verifyingClient, ev);
      assert.equal(res.ok, true, res.message);
    }
    assert.ok(recorded.some((r) => r.name === "click" && r.args.count === 2));
    assert.ok(!recorded.some((r) => r.name === "double_click"));

    // 2.5 Linux/Windows 原生驱动的 move_cursor Schema 不含 delivery_mode（additionalProperties: false），必须自动省略
    const strictLinuxWinMoveArgs = [];
    const strictMoveClient = {
      tools: [
        {
          name: "move_cursor",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["x", "y"],
            properties: {
              x: { type: "number" },
              y: { type: "number" },
              cursor_id: { type: "string" },
              scope: { type: "string" },
              target: { type: "object" },
            },
          },
        },
      ],
      connect: async () => {},
      close: async () => {},
      callTool: async (name, args) => {
        assert.equal(name, "move_cursor");
        assert.equal(Object.hasOwn(args || {}, "delivery_mode"), false, "Linux/Windows move_cursor 不允许携带 delivery_mode");
        strictLinuxWinMoveArgs.push(args);
        return { isError: false, text: "ok", images: [] };
      },
    };
    const strictMoveRes = await dispatchHumanInputToClient(strictMoveClient, { type: "move", x: 100, y: 200 });
    assert.equal(strictMoveRes.ok, true, strictMoveRes.message);
    assert.equal(strictLinuxWinMoveArgs.length, 1);

    // 3. 跨沙箱/VM 传入宿主机不可达路径时，Worker 自动回退到本地 discoverComputerUseServer()
    const inStream = new PassThrough();
    const outStream = new PassThrough();
    const lines = [];
    let outBuf = "";
    outStream.on("data", (chunk) => {
      outBuf += chunk.toString("utf8");
      const parts = outBuf.split("\n");
      outBuf = parts.pop() ?? "";
      for (const line of parts) {
        if (line.trim()) lines.push(JSON.parse(line));
      }
    });
    const workerLoop = runIsolatedDriverWorker(inStream, outStream);
    inStream.write(JSON.stringify({
      id: 1,
      method: "init",
      server: { ...realSrv, modulePath: "/nonexistent-host-mount/cua-driver/dist/index.js" },
    }) + "\n");
    const deadline = Date.now() + 8000;
    while (!lines.length && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(lines[0]?.ok, true, lines[0]?.error);
    assert.ok(Array.isArray(lines[0]?.tools) && lines[0].tools.length > 0);
    inStream.write(JSON.stringify({ id: 2, method: "close" }) + "\n");
    inStream.end();
    await workerLoop;
  }
});

test("动态窗口审核期复核：ui_tree_revision 跳变但目标控件语义与位置未变时放行，控件消失时仍拦截", async () => {
  let currentRevision = 1001;
  let includeButton = true;
  let capturedNativeArgs = null;

  const client = {
    connect: async () => {},
    tools: [
      { name: "get_window_state", description: "read", inputSchema: { type: "object", properties: {} } },
      { name: "list_apps", description: "apps", inputSchema: { type: "object", properties: {} } },
      {
        name: "click",
        description: "click",
        inputSchema: {
          type: "object",
          properties: {
            pid: { type: "integer" },
            window_id: { type: "integer" },
            element_token: { type: "string" },
          },
        },
      },
    ],
    async callTool(name, rawArgs) {
      if (name === "get_window_state") {
        const elements = includeButton
          ? [{ element_token: `s0000002a:${currentRevision}`, element_index: 1, role: "button", label: "提交", frame: { x: 100, y: 200, w: 80, h: 30 } }]
          : [{ element_token: `s0000002a:${currentRevision}`, element_index: 1, role: "staticText", label: "加载中", frame: { x: 100, y: 200, w: 80, h: 30 } }];
        return {
          text: includeButton ? "1 button 提交" : "1 staticText 加载中",
          images: [],
          structuredContent: {
            pid: 1234,
            window_id: 42,
            ui_tree_revision: currentRevision,
            elements,
          },
          isError: false,
        };
      }
      if (name === "click") {
        capturedNativeArgs = rawArgs;
        return { text: "clicked", images: [], isError: false };
      }
      if (name === "list_apps") {
        return { text: "app", structuredContent: { apps: [{ pid: 1234, running: true, active: false }] }, images: [], isError: false };
      }
      return { text: "ok", images: [], isError: false };
    },
    async close() {},
  };

  const runtime = createComputerUseRuntime(
    { command: "mock-cua", args: [], platform: "darwin" },
    () => client,
  );
  await runtime.definitions();
  const obs = await runtime.call(`${COMPUTER_USE_TOOL_PREFIX}get_window_state`, { pid: 1234, window_id: 42 }, { sessionId: "s", runId: "r" });
  assert.equal(obs.ok, true, obs.result);
  const obsId = obs.result.match(/观察编号：([^\n]+)/)?.[1]?.trim();
  const token = "s0000002a:1001";

  // 思考期间整窗 ui_tree_revision 跳变，但目标按钮仍存在原位 -> 审核复核应放行
  currentRevision = 999999;
  const reviewOk = await runtime.call(
    `${COMPUTER_USE_TOOL_PREFIX}get_window_state`,
    { pid: 1234, window_id: 42, observation_id: obsId },
    {
      sessionId: "s",
      runId: "r",
      review: true,
      reviewAction: { name: "click", args: { pid: 1234, window_id: 42, observation_id: obsId, element_token: token } },
    },
  );
  assert.equal(reviewOk.ok, true, reviewOk.result);

  // 目标控件消失 -> 审核复核仍必须拒绝
  includeButton = false;
  const reviewMissing = await runtime.call(
    `${COMPUTER_USE_TOOL_PREFIX}get_window_state`,
    { pid: 1234, window_id: 42, observation_id: obsId },
    {
      sessionId: "s",
      runId: "r",
      review: true,
      reviewAction: { name: "click", args: { pid: 1234, window_id: 42, observation_id: obsId, element_token: token } },
    },
  );
  assert.equal(reviewMissing.ok, false);
  assert.match(reviewMissing.result, /目标控件已消失/);

  // 恢复控件后执行动作，不应再把整窗 ui_tree_revision 透传给底层 click
  includeButton = true;
  const execRes = await runtime.call(
    `${COMPUTER_USE_TOOL_PREFIX}click`,
    { pid: 1234, window_id: 42, observation_id: obsId, element_token: token },
    { sessionId: "s", runId: "r" },
  );
  assert.equal(execRes.ok, true, execRes.result);
  assert.equal(capturedNativeArgs.ui_tree_revision, undefined);

  await runtime.stopAll();
});
