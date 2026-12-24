import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { computerUseEnv, type ComputerUseServerConfig } from "../computer-use.mts";
import type { IsolatedDesktopProvider, IsolatedDesktopSession } from "./computer-use-runtime.mts";
import { ISOLATED_WORKER_ARG } from "./linux-isolated-worker.mts";
import {
  captureFrameFromClient,
  createLineJsonRpcClient,
  dispatchHumanInputToClient,
  type IsolatedWorkerBridgeClient,
} from "./remote-isolated-bridge.mts";

const execFileAsync = promisify(execFile);

export interface LinuxDisplayDeps {
  platform?: NodeJS.Platform;
  which?: (bin: string) => Promise<string | null>;
  pathExists?: (p: string) => boolean;
  spawnProc?: typeof spawn;
  execProc?: typeof execFileAsync;
  workerPath?: string;
  launchTimeoutMs?: number;
}

async function defaultWhich(bin: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("which", [bin], { timeout: 2000 });
    const first = stdout.trim().split(/\r?\n/)[0]?.trim();
    return first || null;
  } catch {
    return null;
  }
}

function findFreeDisplayNumber(
  pathExists: (p: string) => boolean,
  allocated: Set<number>,
): number {
  for (let n = 90; n <= 140; n++) {
    if (!allocated.has(n) && !pathExists(`/tmp/.X${n}-lock`) && !pathExists(`/tmp/.X11-unix/X${n}`)) {
      allocated.add(n);
      return n;
    }
  }
  throw new Error("没有可用的独立显示编号（90–140）。");
}

// Xauthority 的 FamilyWild 记录只用于这个显示编号，密钥不进入命令行或日志。
function writeDisplayAuth(file: string, displayNum: number) {
  const field = (buf: Buffer) => Buffer.concat([Buffer.from([0, buf.length]), buf]);
  writeFileSync(file, Buffer.concat([
    Buffer.from([0xff, 0xff, 0, 0]),
    field(Buffer.from(String(displayNum))),
    field(Buffer.from("MIT-MAGIC-COOKIE-1")),
    field(randomBytes(16)),
  ]), { mode: 0o600, flag: "wx" });
}

function belongsToLaunch(pid: number, child: ChildProcess) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !child.pid) return false;
  if (pid === child.pid) return child.exitCode === null && !child.signalCode;
  // detached 让启动器拥有独立的 Linux 会话。浏览器等应用的实际窗口可能属于其子进程。
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
    return Number(fields[3]) === child.pid;
  } catch {
    return false;
  }
}

function terminateChild(child: ChildProcess | undefined, graceMs = 1200): Promise<void> {
  if (!child?.pid || child.pid <= 1 || child.exitCode !== null || child.signalCode || child.killed) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      try {
        if (child.exitCode === null) child.kill("SIGKILL");
      } catch { /* ignore */ }
      done();
    }, graceMs);
    timer.unref?.();
    child.once("exit", done);
    try {
      if (!child.kill("SIGTERM")) done();
    } catch {
      done();
    }
  });
}

function createWorkerRpcClient(
  worker: ChildProcess,
  server: ComputerUseServerConfig,
): IsolatedWorkerBridgeClient {
  return createLineJsonRpcClient(
    {
      stdout: worker.stdout!,
      stdin: worker.stdin!,
      isAlive: () => worker.exitCode === null && Boolean(worker.stdin?.writable),
      onExitListen: (cb) => {
        worker.once("exit", cb);
      },
      onClose: () => terminateChild(worker, 800),
    },
    server,
  );
}

/**
 * 在 Linux 上按需创建轻量级 Xvfb 独立显示工作区与对应子进程驱动，
 * 让无障碍缺失或需复杂快捷键/拖拽的桌面软件彻底脱离用户主桌面键鼠运行。
 */
export function createLinuxIsolatedDesktopProvider(
  server: ComputerUseServerConfig | null,
  deps: LinuxDisplayDeps = {},
): IsolatedDesktopProvider {
  const platform = deps.platform ?? process.platform;
  const which = deps.which ?? defaultWhich;
  const pathExists = deps.pathExists ?? existsSync;
  const spawnProc = deps.spawnProc ?? spawn;
  const execProc = deps.execProc ?? execFileAsync;
  const defaultWorker = fileURLToPath(new URL("./linux-isolated-worker.mts", import.meta.url));
  const compiledWorker = fileURLToPath(new URL("./linux-isolated-worker.mjs", import.meta.url))
    .replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
  const fallbackWorker = fileURLToPath(new URL("./linux-isolated-worker.mjs", import.meta.url));
  const workerPath = deps.workerPath
    ?? (existsSync(defaultWorker)
      ? defaultWorker
      : (existsSync(compiledWorker) ? compiledWorker : fallbackWorker));

  const sessions = new Map<string, IsolatedDesktopSession>();
  const pendingSessions = new Map<string, Promise<IsolatedDesktopSession>>();
  const allocatedDisplays = new Set<number>();

  async function detectBackend() {
    if (platform !== "linux" || !server) {
      return { ok: false, reason: "当前平台或驱动不支持 Linux 隔离桌面。" };
    }
    const [backend, bus, send, xprop] = await Promise.all(["Xvfb", "dbus-daemon", "dbus-send", "xprop"].map(which));
    if (!backend) return { ok: false, reason: "独立桌面需要 Xvfb，请安装 xvfb。" };
    if (!bus || !send) return { ok: false, reason: "缺少 dbus-daemon 或 dbus-send，无法建立独立会话。" };
    if (!xprop) return { ok: false, reason: "缺少 xprop，请安装 x11-utils。" };
    for (const name of ["openbox", "xfwm4", "fluxbox", "metacity"]) {
      const wm = await which(name);
      if (wm) return { ok: true, backend, bus, send, xprop, wm };
    }
    return { ok: false, reason: "缺少窗口管理器，请安装 openbox。" };
  }

  async function createSession(sessionKey: string): Promise<IsolatedDesktopSession> {
    const probe = await detectBackend();
    if (!probe.backend || !server) throw new Error(probe.reason || "无法启动 Linux 隔离桌面。");
    const displayNum = findFreeDisplayNumber(pathExists, allocatedDisplays);
    const display = `:${displayNum}`;
    let runtimeDir: string | undefined;
    const managedApps = new Set<ChildProcess>();
    const services: ChildProcess[] = [];
    let client: IsolatedWorkerBridgeClient | undefined;
    let closed = false;
    let serviceError: Error | undefined;

    const close = async () => {
      if (closed) return;
      closed = true;
      try {
        await Promise.all([...managedApps].map((app) => terminateChild(app, 800)));
        await client?.close().catch(() => {});
        for (const service of services.reverse()) await terminateChild(service, 800);
        if (runtimeDir) rmSync(runtimeDir, { recursive: true, force: true });
      } finally {
        allocatedDisplays.delete(displayNum);
      }
    };

    try {
      runtimeDir = mkdtempSync(path.join(os.tmpdir(), "dyw-isolated-x11-"));
      const authFile = path.join(runtimeDir, "Xauthority");
      writeDisplayAuth(authFile, displayNum);
      const busAddress = `unix:path=${path.join(runtimeDir, "bus")}`;
      const makeEnv = (extra?: NodeJS.ProcessEnv) => {
        const env: NodeJS.ProcessEnv = {
          ...process.env, ...extra,
          DISPLAY: display, XAUTHORITY: authFile,
          DBUS_SESSION_BUS_ADDRESS: busAddress,
          XDG_RUNTIME_DIR: runtimeDir, XDG_SESSION_TYPE: "x11",
          GDK_BACKEND: "x11", QT_QPA_PLATFORM: "xcb",
          ELECTRON_OZONE_PLATFORM_HINT: "x11",
          NO_AT_BRIDGE: "0", GTK_MODULES: "atk-bridge",
          QT_ACCESSIBILITY: "1", QT_LINUX_ACCESSIBILITY_ALWAYS_ON: "1",
          CHROME_CONFIG_HOME: runtimeDir,
        };
        for (const key of ["ELECTRON_RUN_AS_NODE", "WAYLAND_DISPLAY", "WAYLAND_SOCKET",
          "AT_SPI_BUS_ADDRESS", "DBUS_SESSION_BUS_PID", "DBUS_SESSION_BUS_WINDOWID",
          "SESSION_MANAGER", "XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID",
          "CHROME_USER_DATA_DIR", "GDK_DISPLAY"]) delete env[key];
        return env;
      };
      const env = makeEnv();
      const driverEnv = computerUseEnv(env);
      const startService = (cmd: string, args: string[], worker = false) => {
        const proc = spawnProc(cmd, args, {
          env: worker ? { ...driverEnv, ELECTRON_RUN_AS_NODE: "1" } : env,
          stdio: worker ? ["pipe", "pipe", "ignore"] : "ignore",
        });
        services.push(proc);
        proc.once("error", (error) => { serviceError = error; });
        proc.once("exit", () => {
          if (!closed) serviceError = new Error(`独立桌面服务已退出：${path.basename(cmd)}`);
        });
        if (!proc.pid) throw new Error(`无法启动独立桌面服务：${cmd}`);
        return proc;
      };
      const ensureRunning = () => {
        if (serviceError) throw serviceError;
        if (closed) throw new Error("独立桌面已关闭。");
      };
      const waitUntil = async (description: string, check: () => Promise<boolean>) => {
        const deadline = Date.now() + 5000;
        do {
          ensureRunning();
          if (await check().catch(() => false)) return;
          await delay(100);
        } while (Date.now() < deadline);
        throw new Error(`无法确认${description}，已停止启动独立桌面。`);
      };
      startService(probe.backend, [display, "-screen", "0", "1440x900x24", "-nolisten", "tcp", "-auth", authFile]);
      await waitUntil("独立显示连接", async () => {
        if (!pathExists(`/tmp/.X11-unix/X${displayNum}`)) return false;
        await execProc(probe.xprop, ["-root", "_NET_SUPPORTING_WM_CHECK"], { env, timeout: 800 });
        return true;
      });
      startService(probe.bus, ["--session", "--nofork", "--nopidfile", `--address=${busAddress}`]);
      await waitUntil("独立 D-Bus 会话", async () => {
        await execProc(probe.send, ["--session", "--print-reply", "--dest=org.freedesktop.DBus",
          "/org/freedesktop/DBus", "org.freedesktop.DBus.ListNames"], { env, timeout: 800 });
        return true;
      });
      startService(probe.wm, []);
      await waitUntil("窗口管理器已接管独立显示", async () => {
        const { stdout } = await execProc(probe.xprop, ["-root", "_NET_SUPPORTING_WM_CHECK"], { env, timeout: 800 });
        return /0x0*[1-9a-f]/i.test(String(stdout));
      });
      const workerProc = startService(process.execPath, [workerPath, ISOLATED_WORKER_ARG], true);
      client = createWorkerRpcClient(workerProc, { ...server, env: driverEnv });
      await client.connect();
      ensureRunning();

      const backendLabel = "linux-xvfb";
      const session: IsolatedDesktopSession = {
        id: sessionKey,
        display,
        backend: backendLabel,
        client,
        async captureFrame(opts) {
          ensureRunning();
          if (client?.captureFrame) {
            const frame = await client.captureFrame(opts);
            return { ...frame, backend: frame.backend || backendLabel, display: frame.display || display };
          }
          return captureFrameFromClient(client!, { backend: backendLabel, display, maxDimension: opts?.maxDimension });
        },
        async sendHumanInput(input) {
          ensureRunning();
          if (client?.humanInput) return client.humanInput(input);
          return dispatchHumanInputToClient(client!, input);
        },
        async launchApp(command, args = [], options = {}) {
          let child: ChildProcess | undefined;
          try {
            ensureRunning();
            options.signal?.throwIfAborted();
            const launched = spawnProc(command, args, {
              cwd: options.cwd || process.cwd(),
              env: makeEnv(options.env),
              detached: true,
              stdio: "ignore",
            });
            child = launched;
            let spawnError: Error | undefined;
            launched.once("error", (error) => { spawnError = error; });
            if (!launched.pid) throw new Error(`未能启动隔离应用：${command}`);
            managedApps.add(launched);
            launched.once("exit", () => managedApps.delete(launched));
            const deadline = Date.now() + (deps.launchTimeoutMs ?? 15000);
            do {
              ensureRunning();
              if (spawnError) throw spawnError;
              const result = await client!.callTool("list_windows", { on_screen_only: true }, {
                signal: options.signal, requestTimeoutMs: Math.max(1, deadline - Date.now()),
              });
              ensureRunning();
              options.signal?.throwIfAborted();
              if (result.isError) throw new Error(result.text || "无法读取独立桌面的窗口。");
              const windows = result.structuredContent?.windows;
              const win = Array.isArray(windows) && windows.find((w) =>
                w?.is_on_screen !== false && Number(w?.window_id) > 0 && belongsToLaunch(Number(w.pid), launched));
              if (win) {
                const pid = Number(win.pid);
                return {
                  ok: true, pid,
                  message: `已在 Linux 隔离桌面（DISPLAY=${display}）确认 ${command} 的窗口（pid=${pid}，window_id=${win.window_id}）。使用 cua.getApp("isolated:${pid}") 选择该应用，请先核对窗口再操作。`,
                };
              }
              if ((launched.exitCode != null && launched.exitCode !== 0) || launched.signalCode) break;
              await delay(150);
            } while (Date.now() < deadline);
            throw new Error("未在独立桌面确认该应用的可见窗口。应用可能已退出或转到了其他桌面，请先检查，不要重复启动。");
          } catch (error: any) {
            await terminateChild(child, 500);
            return { ok: false, message: `启动隔离应用失败：${error?.message || String(error)}` };
          }
        },
        close,
      };
      return session;
    } catch (error) {
      await close();
      throw error;
    }
  }

  return {
    isAvailable: detectBackend,
    async getOrCreateSession(sessionKey: string) {
      const existing = sessions.get(sessionKey);
      if (existing) return existing;
      let pending = pendingSessions.get(sessionKey);
      if (!pending) {
        pending = createSession(sessionKey)
          .then((created) => {
            sessions.set(sessionKey, created);
            return created;
          })
          .finally(() => {
            pendingSessions.delete(sessionKey);
          });
        pendingSessions.set(sessionKey, pending);
      }
      return pending;
    },
    async stopSession(sessionKey: string) {
      await pendingSessions.get(sessionKey)?.catch(() => {});
      const existing = sessions.get(sessionKey);
      if (!existing) return;
      sessions.delete(sessionKey);
      await existing.close();
    },
    async stopAll() {
      await Promise.allSettled([...pendingSessions.values()]);
      const all = [...sessions.values()];
      sessions.clear();
      await Promise.allSettled(all.map((session) => session.close()));
    },
  };
}
