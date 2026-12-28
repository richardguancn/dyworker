import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { discoverComputerUseServer } from "../electron/computer-use.mts";
import { createLinuxIsolatedDesktopProvider } from "../electron/desktop/linux-isolated-display.mts";
import { ISOLATED_WORKER_ARG, runIsolatedDriverWorker } from "../electron/desktop/linux-isolated-worker.mts";

const require = createRequire(import.meta.url);
const { stageCuaDriverNative } = require("../build/cua-native.cjs");
const driverVersion = require("../package.json").dependencies["@trycua/cua-driver"];

test("桌面端、命令行和各平台驱动使用同一个已锁定版本", () => {
  const packages = require("../package-lock.json").packages;
  const driver = packages["node_modules/@trycua/cua-driver"];
  assert.equal(driver.version, driverVersion);
  assert.equal(require("../packages/cli/package.json").optionalDependencies["@trycua/cua-driver"], driverVersion);
  for (const name of Object.keys(driver.optionalDependencies)) {
    assert.equal(packages["node_modules/" + name].version, driverVersion);
  }
  assert.equal(packages["node_modules/sharp"].version, packages["node_modules/@img/sharp-wasm32"].version);
});

async function setupFakePackagingWorkspace(t, { coreVersion = driverVersion, nativeVersion = driverVersion, targetPkg = "@trycua/cua-driver-linux-arm64-gnu", files = ["cua_driver_node_runtime.node", "libcua_driver_sdk.so"] } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-cua-pack-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const projectDir = path.join(root, "project");
  const unpackedDir = path.join(root, "unpacked");
  await fs.mkdir(path.join(projectDir, "node_modules", "@trycua", "cua-driver", "dist"), { recursive: true });
  await fs.mkdir(path.join(projectDir, "node_modules", ...targetPkg.split("/")), { recursive: true });
  await fs.writeFile(path.join(projectDir, "package.json"), JSON.stringify({ name: "test-proj", version: "1.0.0" }), "utf8");
  await fs.writeFile(path.join(projectDir, "node_modules", "@trycua", "cua-driver", "package.json"), JSON.stringify({ name: "@trycua/cua-driver", version: coreVersion }), "utf8");
  await fs.writeFile(path.join(projectDir, "node_modules", "@trycua", "cua-driver", "dist", "index.js"), "export {};\n", "utf8");

  const srcNativeDir = path.join(projectDir, "node_modules", ...targetPkg.split("/"));
  await fs.writeFile(path.join(srcNativeDir, "package.json"), JSON.stringify({ name: targetPkg, version: nativeVersion }), "utf8");
  for (const file of files) {
    await fs.writeFile(path.join(srcNativeDir, file), `binary-${file}`, "utf8");
  }

  // 模拟 unpacked/node_modules 中已含核心包及多余宿主机平台包与 MAS @ubjs
  await fs.mkdir(path.join(unpackedDir, "node_modules", "@trycua", "cua-driver", "dist"), { recursive: true });
  await fs.writeFile(path.join(unpackedDir, "node_modules", "@trycua", "cua-driver", "package.json"), JSON.stringify({ name: "@trycua/cua-driver", version: coreVersion }), "utf8");
  await fs.writeFile(path.join(unpackedDir, "node_modules", "@trycua", "cua-driver", "dist", "index.js"), "export {};\n", "utf8");
  await fs.mkdir(path.join(unpackedDir, "node_modules", "@trycua", "cua-driver-darwin-arm64"), { recursive: true });
  await fs.mkdir(path.join(unpackedDir, "node_modules", "@ubjs", "win32"), { recursive: true });

  return { projectDir, unpackedDir };
}

test("stageCuaDriverNative 支持跨架构拷贝、剔除不匹配架构、校验版本并在 MAS 模式下彻底清理", async (t) => {
  // 1. 跨架构打包 Linux ARM64：复制 linux-arm64-gnu 并清除 darwin-arm64
  {
    const { projectDir, unpackedDir } = await setupFakePackagingWorkspace(t);
    const dest = stageCuaDriverNative({ projectDir, unpackedDir, platform: "linux", arch: "arm64" });
    assert.ok(dest);
    const entries = await fs.readdir(path.join(unpackedDir, "node_modules", "@trycua"));
    assert.deepEqual(entries.sort(), ["cua-driver", "cua-driver-linux-arm64-gnu"]);
    const copiedNode = await fs.readFile(path.join(dest, "cua_driver_node_runtime.node"), "utf8");
    assert.equal(copiedNode, "binary-cua_driver_node_runtime.node");
  }

  // 2. 版本不一致时直接拒绝打包
  {
    const { projectDir, unpackedDir } = await setupFakePackagingWorkspace(t, { coreVersion: "0.76.2", nativeVersion: "0.75.0" });
    assert.throws(
      () => stageCuaDriverNative({ projectDir, unpackedDir, platform: "linux", arch: "arm64" }),
      /版本不一致/,
    );
  }

  {
    const { projectDir, unpackedDir } = await setupFakePackagingWorkspace(t);
    const pkg = path.join(unpackedDir, "node_modules/@trycua/cua-driver/package.json");
    await fs.writeFile(pkg, JSON.stringify({ version: "0.75.0" }));
    assert.throws(() => stageCuaDriverNative({ projectDir, unpackedDir, platform: "linux", arch: "arm64" }), /版本不一致/);
  }

  // 3. MAS 打包模式下彻底清理 @trycua 和 @ubjs
  {
    const { projectDir, unpackedDir } = await setupFakePackagingWorkspace(t);
    const res = stageCuaDriverNative({ projectDir, unpackedDir, platform: "mas", arch: "arm64" });
    assert.equal(res, null);
    await assert.rejects(fs.access(path.join(unpackedDir, "node_modules", "@trycua")));
    await assert.rejects(fs.access(path.join(unpackedDir, "node_modules", "@ubjs")));
  }
});

const dependencies = ["Xvfb", "dbus-daemon", "dbus-send", "xprop", "openbox"];
const findBinary = async (name) => dependencies.includes(name) ? "/usr/bin/" + name : null;
const checkDesktop = async (cmd, args, opts) => {
  assert.ok(opts.env.DBUS_SESSION_BUS_ADDRESS.startsWith("unix:path="));
  if (cmd === "/usr/bin/dbus-send") return { stdout: "ok", stderr: "" };
  assert.equal(cmd, "/usr/bin/xprop");
  return { stdout: "_NET_SUPPORTING_WM_CHECK(WINDOW): window id # 0x20020b", stderr: "" };
};

function createFakeProcess(pid) {
  const proc = new EventEmitter();
  proc.pid = pid;
  proc.exitCode = null;
  proc.killed = false;
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = (sig = "SIGTERM") => {
    proc.killed = true;
    proc.exitCode = sig === "SIGKILL" ? 137 : 0;
    queueMicrotask(() => proc.emit("exit", proc.exitCode));
    return true;
  };
  return proc;
}

test("createLinuxIsolatedDesktopProvider 探针、显示服务分配、worker JSON-RPC 与退出清理完整流程", async (t) => {
  const server = discoverComputerUseServer();
  assert.ok(server);

  // 1. 非 Linux 或缺少 Xvfb 时安全降级不可用
  const darwinProvider = createLinuxIsolatedDesktopProvider(server, { platform: "darwin" });
  assert.equal((await darwinProvider.isAvailable()).ok, false);

  const noXProvider = createLinuxIsolatedDesktopProvider(server, {
    platform: "linux",
    which: async () => null,
  });
  const noX = await noXProvider.isAvailable();
  assert.equal(noX.ok, false);
  assert.match(noX.reason || "", /Xvfb/);

  for (const missing of dependencies) {
    const provider = createLinuxIsolatedDesktopProvider(server, {
      platform: "linux",
      which: async (bin) => bin === missing ? null : bin === "Xvnc" ? "/usr/bin/Xvnc" : findBinary(bin),
    });
    assert.equal((await provider.isAvailable()).ok, false, missing);
  }
  const full = createLinuxIsolatedDesktopProvider(server, { platform: "linux", which: findBinary, pathExists: () => true });
  await assert.rejects(full.getOrCreateSession("busy"), /没有可用/);

  // 2. 验证独立显示、D-Bus、窗口管理器与资源清理
  const spawned = [];
  const xSockets = new Set();
  const provider = createLinuxIsolatedDesktopProvider(server, {
    platform: "linux",
    which: findBinary,
    pathExists: (p) => xSockets.has(p),
    execProc: checkDesktop,
    launchTimeoutMs: 250,
    spawnProc: (cmd, args = [], opts = {}) => {
      const proc = createFakeProcess(10000 + spawned.length);
      if (cmd === "missing-app") {
        proc.pid = undefined;
        queueMicrotask(() => proc.emit("error", new Error("ENOENT")));
        return proc;
      }
      spawned.push({ cmd, args, opts, proc });
      if (cmd === "/usr/bin/Xvfb") {
        setTimeout(() => xSockets.add("/tmp/.X11-unix/X90"), 20);
      }
      if (Array.isArray(args) && args.includes(ISOLATED_WORKER_ARG)) {
        proc.stdin.on("data", (chunk) => {
          for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
            const req = JSON.parse(line);
            if (req.method === "init") {
              proc.stdout.write(`${JSON.stringify({ id: req.id, ok: true, tools: [{ name: "get_desktop_state" }, { name: "click" }] })}\n`);
            } else if (req.method === "callTool") {
              const pid = spawned.find((s) => s.cmd === "fake-app")?.proc.pid;
              const windows = [{ pid, window_id: 21, is_on_screen: true }];
              proc.stdout.write(`${JSON.stringify({ id: req.id, ok: true, result: {
                text: `called:${req.toolName}:${opts.env?.DISPLAY}`, images: [], structuredContent: { windows },
              } })}\n`);
            } else if (req.method === "close") {
              proc.stdout.write(`${JSON.stringify({ id: req.id, ok: true })}\n`);
            }
          }
        });
      }
      return proc;
    },
  });
  t.after(() => provider.stopAll());

  assert.equal((await provider.isAvailable()).ok, true);
  const session = await provider.getOrCreateSession("s1:r1");
  assert.equal(session.display, ":90");
  // 同 key 复用同一个会话
  assert.equal(await provider.getOrCreateSession("s1:r1"), session);

  const workerSpawn = spawned.find((s) => Array.isArray(s.args) && s.args.includes(ISOLATED_WORKER_ARG));
  assert.ok(workerSpawn);
  assert.equal(workerSpawn.opts.env.DISPLAY, ":90");
  const { DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR, XAUTHORITY } = workerSpawn.opts.env;
  assert.equal(DBUS_SESSION_BUS_ADDRESS, `unix:path=${path.join(XDG_RUNTIME_DIR, "bus")}`);
  const display = spawned.find((s) => s.cmd.endsWith("/Xvfb"));
  assert.equal(display.args.includes("-ac"), false);
  assert.equal(display.args[display.args.indexOf("-auth") + 1], XAUTHORITY);
  if (process.platform !== "win32") assert.equal((await fs.stat(XAUTHORITY)).mode & 0o777, 0o600);
  assert.ok((await fs.readFile(XAUTHORITY)).includes("MIT-MAGIC-COOKIE-1"));
  assert.equal(workerSpawn.opts.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(workerSpawn.opts.env.WAYLAND_DISPLAY, undefined);
  assert.equal(workerSpawn.opts.env.GTK_MODULES, "atk-bridge");

  const rpcRes = await session.client.callTool("get_desktop_state", {});
  assert.equal(rpcRes.text, "called:get_desktop_state::90");

  // 启动隔离应用应继承 DISPLAY=:90 且返回 pid
  const appLaunch = await session.launchApp("fake-app", ["--flag"], { env: {
    DISPLAY: ":0", DBUS_SESSION_BUS_ADDRESS: "host", ELECTRON_RUN_AS_NODE: "1", WAYLAND_DISPLAY: "wayland-0",
    XDG_SESSION_TYPE: "wayland", GDK_BACKEND: "wayland", QT_QPA_PLATFORM: "wayland", AT_SPI_BUS_ADDRESS: "host",
  } });
  assert.equal(appLaunch.ok, true, appLaunch.message);
  assert.match(appLaunch.message, /DISPLAY=:90/);

  const app = spawned.find((s) => s.cmd === "fake-app");
  assert.equal(appLaunch.pid, app.proc.pid);
  assert.equal(app.opts.env.DISPLAY, ":90");
  assert.equal(app.opts.env.XAUTHORITY, XAUTHORITY);
  assert.equal(app.opts.env.DBUS_SESSION_BUS_ADDRESS, DBUS_SESSION_BUS_ADDRESS);
  assert.equal(app.opts.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(app.opts.env.WAYLAND_DISPLAY, undefined);
  assert.equal(app.opts.env.AT_SPI_BUS_ADDRESS, undefined);
  assert.equal(app.opts.env.XDG_SESSION_TYPE, "x11");
  assert.equal(app.opts.env.GDK_BACKEND, "x11");
  assert.equal(app.opts.env.QT_QPA_PLATFORM, "xcb");
  const wrong = await session.launchApp("other-app");
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /未在独立桌面确认/);
  assert.equal(spawned.at(-1).proc.killed, true);
  const missing = await session.launchApp("missing-app");
  assert.equal(missing.ok, false);
  assert.equal(app.proc.killed, false);
  assert.equal((await session.client.callTool("get_desktop_state", {})).text, "called:get_desktop_state::90");
  await provider.stopAll();
  await assert.rejects(fs.access(XAUTHORITY));
  assert.ok(spawned.every((s) => s.proc.killed));
});

test("runIsolatedDriverWorker JSON-RPC 正确处理 init / callTool / 错误方法 / close 生命周期", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-iso-worker-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const stubModule = path.join(dir, "stub-cua-driver.mjs");
  await fs.writeFile(stubModule, `
export const StartSessionInput = { new: (v) => v };
export const EndSessionInput = { new: (v) => v };
export class CuaDriver {
  static create() { return new CuaDriver(); }
  constructor() { this.closed = false; }
  async listToolsJson() {
    return JSON.stringify([{ name: "list_apps", description: "apps", inputSchema: { type: "object", properties: {} } }]);
  }
  async startSession() {}
  async endSession() {}
  async callTool(name) {
    return { isError: false, text: "ok:" + name, structuredJson: JSON.stringify({ apps: [] }) };
  }
  async shutdown() { this.closed = true; }
}
`, "utf8");

  const input = new PassThrough();
  const output = new PassThrough();
  const responses = [];
  output.on("data", (buf) => {
    for (const line of buf.toString("utf8").split("\n").filter(Boolean)) {
      responses.push(JSON.parse(line));
    }
  });

  const workerPromise = runIsolatedDriverWorker(input, output);
  const send = (payload) => new Promise((resolve) => {
    const startCount = responses.length;
    input.write(`${JSON.stringify(payload)}\n`);
    const timer = setInterval(() => {
      if (responses.length > startCount) {
        clearInterval(timer);
        resolve(responses[responses.length - 1]);
      }
    }, 10);
  });

  const beforeInit = await send({ id: 1, method: "callTool", toolName: "list_apps", args: {} });
  assert.equal(beforeInit.ok, false);
  assert.match(beforeInit.error, /尚未初始化/);

  const initRes = await send({
    id: 2,
    method: "init",
    server: { id: "computer-use", kind: "cua-driver", platform: "linux", arch: "x64", modulePath: stubModule, nativePackage: "", nativePath: "", command: stubModule, args: [], env: {}, requestTimeoutMs: 5000, shutdownGraceMs: 500 },
  });
  assert.equal(initRes.ok, true);
  assert.equal(initRes.tools[0].name, "list_apps");

  const callRes = await send({ id: 3, method: "callTool", toolName: "list_apps", args: {} });
  assert.equal(callRes.ok, true);
  assert.equal(callRes.result.text, "ok:list_apps");

  const badMethod = await send({ id: 4, method: "unknown_op" });
  assert.equal(badMethod.ok, false);
  assert.match(badMethod.error, /未知请求方法/);

  const closeRes = await send({ id: 5, method: "close" });
  assert.equal(closeRes.ok, true);
  input.end();
  await workerPromise;
});


test("createLinuxIsolatedDesktopProvider 并发调用同一 sessionKey 只拉起一个 Xvfb 且不同会话不冲突", async (t) => {
  const server = discoverComputerUseServer();
  assert.ok(server);
  const displays = [];
  const xSockets = new Set();
  const provider = createLinuxIsolatedDesktopProvider(server, {
    platform: "linux",
    which: findBinary,
    execProc: checkDesktop,
    pathExists: (p) => xSockets.has(p),
    spawnProc: (cmd, args = []) => {
      const proc = createFakeProcess(20000 + displays.length);
      if (cmd === "/usr/bin/Xvfb") {
        const disp = args[0];
        displays.push(disp);
        setTimeout(() => xSockets.add(`/tmp/.X11-unix/X${disp.slice(1)}`), 15);
      }
      if (Array.isArray(args) && args.includes(ISOLATED_WORKER_ARG)) {
        proc.stdin.on("data", (chunk) => {
          for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
            const req = JSON.parse(line);
            proc.stdout.write(`${JSON.stringify({ id: req.id, ok: true, tools: [] })}\n`);
          }
        });
      }
      return proc;
    },
  });
  t.after(() => provider.stopAll());

  const [a1, a2, b1] = await Promise.all([
    provider.getOrCreateSession("same:1"),
    provider.getOrCreateSession("same:1"),
    provider.getOrCreateSession("other:2"),
  ]);
  assert.equal(a1, a2);
  assert.notEqual(a1.display, b1.display);
  assert.deepEqual(displays.sort(), [":90", ":91"]);
});
