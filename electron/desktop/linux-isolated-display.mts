import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ComputerUseClient, ComputerUseServerConfig } from "../computer-use.mts";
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
  const fallback = 90 + Math.floor(Math.random() * 50);
  allocated.add(fallback);
  return fallback;
}

async function waitForXSocket(displayNum: number, pathExists: (p: string) => boolean, proc: ChildProcess, timeoutMs = 5000) {
  const socketPath = `/tmp/.X11-unix/X${displayNum}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`虚拟显示服务提前退出（exit ${proc.exitCode}）`);
    }
    if (pathExists(socketPath)) return;
    await delay(80);
  }
  throw new Error(`等待隔离显示套接字超时：${socketPath}`);
}

function terminateChild(child: ChildProcess | undefined, graceMs = 1200): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    child.once("exit", done);
    try {
      child.kill("SIGTERM");
    } catch {
      done();
      return;
    }
    const timer = setTimeout(() => {
      try {
        if (child.exitCode === null) child.kill("SIGKILL");
      } catch { /* ignore */ }
      done();
    }, graceMs);
    timer.unref?.();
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
 * 在 Linux 上按需创建轻量级 Xvfb/Xvnc 独立显示工作区与对应子进程驱动，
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
    const xvfb = await which("Xvfb");
    if (xvfb) return { ok: true, backend: xvfb };
    const xvnc = await which("Xvnc");
    if (xvnc) return { ok: true, backend: xvnc };
    return {
      ok: false,
      reason: "未检测到 Xvfb 或 Xvnc，无法启动独立隔离桌面（可安装 xvfb 开启）。",
    };
  }

  async function createSession(sessionKey: string): Promise<IsolatedDesktopSession> {
    const probe = await detectBackend();
    if (!probe.ok || !probe.backend || !server) {
      throw new Error(probe.reason || "无法启动 Linux 隔离桌面。");
    }

    const displayNum = findFreeDisplayNumber(pathExists, allocatedDisplays);
    const display = `:${displayNum}`;
    const runtimeDir = mkdtempSync(path.join(os.tmpdir(), "dyw-isolated-x11-"));
    const managedApps = new Set<ChildProcess>();
    let displayServer: ChildProcess | undefined;
    let wmProcess: ChildProcess | undefined;
    let dbusPid: number | undefined;
    let workerProc: ChildProcess | undefined;
    let client: IsolatedWorkerBridgeClient | undefined;

    const cleanupOnFail = async () => {
      allocatedDisplays.delete(displayNum);
      for (const app of managedApps) await terminateChild(app, 500);
      await client?.close().catch(() => {});
      await terminateChild(workerProc, 500);
      await terminateChild(wmProcess, 500);
      if (dbusPid) {
        try { process.kill(dbusPid, "SIGTERM"); } catch { /* ignore */ }
      }
      await terminateChild(displayServer, 800);
      rmSync(runtimeDir, { recursive: true, force: true });
    };

    try {
      const isXvfb = path.basename(probe.backend) === "Xvfb";
      const displayArgs = isXvfb
        ? [display, "-screen", "0", "1440x900x24", "-nolisten", "tcp", "-ac"]
        : [display, "-geometry", "1440x900", "-depth", "24", "-SecurityTypes", "None", "-nolisten", "tcp"];

      displayServer = spawnProc(probe.backend, displayArgs, {
        stdio: "ignore",
      });
      await waitForXSocket(displayNum, pathExists, displayServer);

      const isolatedEnv: Record<string, string> = {
        ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === "string")) as Record<string, string>,
        DISPLAY: display,
        XDG_RUNTIME_DIR: runtimeDir,
        NO_AT_BRIDGE: "0",
        GTK_MODULES: "atk-bridge",
        QT_ACCESSIBILITY: "1",
        ELECTRON_RUN_AS_NODE: "1",
      };
      delete isolatedEnv.WAYLAND_DISPLAY;

      // 尝试拉起独立 DBus 会话，隔离 AT-SPI 无障碍树
      const dbusLaunch = await which("dbus-launch");
      if (dbusLaunch) {
        try {
          const { stdout } = await execProc(dbusLaunch, ["--sh-syntax"], {
            env: isolatedEnv,
            timeout: 3000,
          });
          const addr = /DBUS_SESSION_BUS_ADDRESS='([^']+)'/.exec(stdout)?.[1];
          const pidMatch = /DBUS_SESSION_BUS_PID=(\d+)/.exec(stdout)?.[1];
          if (addr) isolatedEnv.DBUS_SESSION_BUS_ADDRESS = addr;
          if (pidMatch) dbusPid = Number(pidMatch);
        } catch {
          // 无 dbus-launch 时沿用默认连接
        }
      }

      // 尝试拉起轻量窗口管理器，改善多窗口、最大化与焦点行为
      for (const wm of ["openbox", "xfwm4", "fluxbox", "metacity"]) {
        const wmBin = await which(wm);
        if (wmBin) {
          wmProcess = spawnProc(wmBin, [], { env: isolatedEnv, stdio: "ignore" });
          break;
        }
      }

      workerProc = spawnProc(process.execPath, [workerPath, ISOLATED_WORKER_ARG], {
        env: isolatedEnv,
        stdio: ["pipe", "pipe", "pipe"],
      });
      client = createWorkerRpcClient(workerProc, { ...server, env: isolatedEnv });
      await client.connect();

      const backendLabel = `linux-${path.basename(probe.backend).toLowerCase()}`;
      const session: IsolatedDesktopSession = {
        id: sessionKey,
        display,
        backend: backendLabel,
        client,
        async captureFrame(opts) {
          if (client?.captureFrame) {
            const frame = await client.captureFrame(opts);
            return { ...frame, backend: frame.backend || backendLabel, display: frame.display || display };
          }
          return captureFrameFromClient(client!, { backend: backendLabel, display, maxDimension: opts?.maxDimension });
        },
        async sendHumanInput(input) {
          if (client?.humanInput) return client.humanInput(input);
          return dispatchHumanInputToClient(client!, input);
        },
        async launchApp(command, args = [], options = {}) {
          try {
            const child = spawnProc(command, args, {
              cwd: options.cwd || process.cwd(),
              env: { ...isolatedEnv, ...(options.env || {}) },
              stdio: "ignore",
            });
            if (!child.pid) {
              return { ok: false, message: `未能启动隔离应用：${command}` };
            }
            managedApps.add(child);
            child.once("exit", () => managedApps.delete(child));
            await delay(450);
            if (child.exitCode !== null) {
              return { ok: false, message: `隔离应用已退出（退出码 ${child.exitCode}）：${command}` };
            }
            return {
              ok: true,
              pid: child.pid,
              message: `已在 Linux 隔离桌面（DISPLAY=${display}）启动 ${command}（pid=${child.pid}）。请用 list_windows(target_desktop="isolated", pid=${child.pid}) 获取窗口编号后操作。`,
            };
          } catch (error: any) {
            return { ok: false, message: `启动隔离应用失败：${error?.message || String(error)}` };
          }
        },
        async close() {
          try {
            for (const app of [...managedApps]) {
              await terminateChild(app, 800);
            }
            managedApps.clear();
            await client?.close().catch(() => {});
            await terminateChild(workerProc, 800);
            await terminateChild(wmProcess, 800);
            if (dbusPid) {
              try { process.kill(dbusPid, "SIGTERM"); } catch { /* ignore */ }
            }
            await terminateChild(displayServer, 1000);
            rmSync(runtimeDir, { recursive: true, force: true });
          } finally {
            allocatedDisplays.delete(displayNum);
          }
        },
      };
      return session;
    } catch (error) {
      await cleanupOnFail();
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
      const existing = sessions.get(sessionKey);
      if (!existing) return;
      sessions.delete(sessionKey);
      await existing.close();
    },
    async stopAll() {
      const all = [...sessions.values()];
      sessions.clear();
      await Promise.allSettled(all.map((session) => session.close()));
    },
  };
}
