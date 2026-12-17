import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ComputerUseServerConfig } from "../computer-use.mts";
import type { IsolatedDesktopProvider, IsolatedDesktopSession } from "./computer-use-runtime.mts";
import { createDockerIsolatedDesktopProvider } from "./docker-isolated-display.mts";
import { ISOLATED_WORKER_ARG } from "./linux-isolated-worker.mts";
import {
  captureFrameFromClient,
  createDirectoryJsonRpcClient,
  dispatchHumanInputToClient,
  type IsolatedWorkerBridgeClient,
} from "./remote-isolated-bridge.mts";

const execFileAsync = promisify(execFile);

export interface WindowsIsolatedDeps {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  which?: (bin: string) => Promise<string | null>;
  pathExists?: (p: string) => boolean;
  spawnProc?: typeof spawn;
  execProc?: (file: string, args: string[], options?: Record<string, any>) => Promise<{ stdout: string; stderr: string }>;
  dockerProvider?: IsolatedDesktopProvider;
  workerPath?: string;
  connectTimeoutMs?: number;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildWindowsSandboxConfigXml(options: {
  hostRuntimeFolder: string;
  bridgeHostFolder: string;
  sandboxLogonCommand: string;
  hostExecFolder?: string;
}): string {
  const execMount = options.hostExecFolder
    ? [
        "    <MappedFolder>",
        `      <HostFolder>${escapeXml(options.hostExecFolder)}</HostFolder>`,
        "      <SandboxFolder>C:\\dyworker-exec</SandboxFolder>",
        "      <ReadOnly>true</ReadOnly>",
        "    </MappedFolder>",
      ]
    : [];
  return [
    "<Configuration>",
    "  <VGpu>Default</VGpu>",
    "  <Networking>Enable</Networking>",
    "  <MappedFolders>",
    "    <MappedFolder>",
    `      <HostFolder>${escapeXml(options.hostRuntimeFolder)}</HostFolder>`,
    "      <SandboxFolder>C:\\dyworker-app</SandboxFolder>",
    "      <ReadOnly>true</ReadOnly>",
    "    </MappedFolder>",
    ...execMount,
    "    <MappedFolder>",
    `      <HostFolder>${escapeXml(options.bridgeHostFolder)}</HostFolder>`,
    "      <SandboxFolder>C:\\dyworker-bridge</SandboxFolder>",
    "      <ReadOnly>false</ReadOnly>",
    "    </MappedFolder>",
    "  </MappedFolders>",
    "  <LogonCommand>",
    `    <Command>${escapeXml(options.sandboxLogonCommand)}</Command>`,
    "  </LogonCommand>",
    "</Configuration>",
    "",
  ].join("\r\n");
}

async function defaultWhichWin(
  execProc: NonNullable<WindowsIsolatedDeps["execProc"]>,
  bin: string,
  candidates: string[],
  pathExists: (p: string) => boolean,
): Promise<string | null> {
  try {
    const { stdout } = await execProc("where", [bin], { timeout: 1500 });
    const first = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (first && pathExists(first)) return first;
  } catch {
    // 尝试常见系统路径
  }
  for (const candidate of candidates) {
    if (pathExists(candidate)) return candidate;
  }
  return null;
}

export function createWindowsIsolatedDesktopProvider(
  server: ComputerUseServerConfig | null,
  deps: WindowsIsolatedDeps = {},
): IsolatedDesktopProvider {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const pathExists = deps.pathExists ?? existsSync;
  const spawnProc = deps.spawnProc ?? spawn;
  const execProc: NonNullable<WindowsIsolatedDeps["execProc"]> = deps.execProc
    ?? ((file, args, options) => execFileAsync(file, args, options));
  const dockerFallback = deps.dockerProvider ?? createDockerIsolatedDesktopProvider(server, {
    platform,
    execProc,
    env,
    pathExists,
  });

  const defaultWorker = fileURLToPath(new URL("./linux-isolated-worker.mts", import.meta.url));
  const compiledWorker = fileURLToPath(new URL("./linux-isolated-worker.mjs", import.meta.url))
    .replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
  const fallbackWorker = fileURLToPath(new URL("./linux-isolated-worker.mjs", import.meta.url));
  const resolvedWorkerPath = deps.workerPath
    ?? (existsSync(defaultWorker)
      ? defaultWorker
      : (existsSync(compiledWorker) ? compiledWorker : fallbackWorker));

  const sandboxSessions = new Map<string, IsolatedDesktopSession>();
  const pendingSandbox = new Map<string, Promise<IsolatedDesktopSession>>();

  async function findSandboxBinary(): Promise<string | null> {
    if (platform !== "win32") return null;
    const systemRoot = env.SystemRoot || "C:\\Windows";
    const candidates = [
      path.win32.join(systemRoot, "System32", "WindowsSandbox.exe"),
      path.win32.join(systemRoot, "System32", "wsb.exe"),
    ];
    if (deps.which) {
      return (await deps.which("WindowsSandbox.exe")) || (await deps.which("wsb.exe"));
    }
    return (await defaultWhichWin(execProc, "WindowsSandbox.exe", candidates, pathExists))
      || (await defaultWhichWin(execProc, "wsb.exe", candidates, pathExists));
  }

  let activeMode: "sandbox" | "docker" | "none" = "none";

  async function isAvailable() {
    if (platform !== "win32" || !server) {
      activeMode = "none";
      return { ok: false, reason: "当前非 Windows 环境。" };
    }
    const sandboxBin = await findSandboxBinary();
    if (sandboxBin) {
      activeMode = "sandbox";
      return { ok: true, backend: "windows-sandbox" };
    }
    const dockerProbe = await dockerFallback.isAvailable();
    if (dockerProbe.ok) {
      activeMode = "docker";
      return { ok: true, backend: dockerProbe.backend || "docker-xvfb" };
    }
    activeMode = "none";
    return {
      ok: false,
      reason: "未检测到 Windows Sandbox（WindowsSandbox.exe）且 Docker 不可用。专业版/企业版请在“启用或关闭 Windows 功能”开启 Windows 沙盒，家庭版请启动 Docker Desktop。",
    };
  }

  async function createSandboxSession(sessionKey: string): Promise<IsolatedDesktopSession> {
    const sandboxBin = await findSandboxBinary();
    if (!sandboxBin || !server) {
      throw new Error("Windows Sandbox 当前不可用。");
    }

    const sessionRoot = mkdtempSync(path.join(os.tmpdir(), "dyw-wsb-"));
    const bridgeHostFolder = path.join(sessionRoot, "bridge");
    const rpcHostDir = path.join(bridgeHostFolder, "rpc");
    mkdirSync(rpcHostDir, { recursive: true });

    // 解析宿主机当前运行时根目录，映射到沙箱只读 C:\dyworker-app；若路径落在 .asar 文件内则上退到真实物理目录
    const unpackedAnchor = resolvedWorkerPath.replace(/([\\/])dist[\\/]electron[\\/]desktop[\\/][^\\/]+$/, "");
    let hostRuntimeFolder = unpackedAnchor !== resolvedWorkerPath
      ? unpackedAnchor
      : path.resolve(path.dirname(resolvedWorkerPath), "..", "..");
    if (/\.asar$/i.test(hostRuntimeFolder)) {
      hostRuntimeFolder = path.dirname(hostRuntimeFolder);
    }
    const workerRel = path.relative(hostRuntimeFolder, resolvedWorkerPath).split(path.sep).join("\\");
    const execName = path.basename(process.execPath);
    const execDir = path.dirname(process.execPath);
    const sameExecUnderRoot = execDir.toLowerCase().startsWith(hostRuntimeFolder.toLowerCase());
    const execCmdInSandbox = sameExecUnderRoot
      ? `C:\\dyworker-app\\${path.relative(hostRuntimeFolder, process.execPath).split(path.sep).join("\\")}`
      : `C:\\dyworker-exec\\${execName}`;

    const startScript = [
      "@echo off",
      "set ELECTRON_RUN_AS_NODE=1",
      `"${execCmdInSandbox}" "C:\\dyworker-app\\${workerRel}" ${ISOLATED_WORKER_ARG} --dir-rpc "C:\\dyworker-bridge\\rpc"`,
      "",
    ].join("\r\n");
    writeFileSync(path.join(bridgeHostFolder, "sandbox-start.cmd"), startScript, "utf8");

    const wsbFile = path.join(sessionRoot, "dyworker-isolated.wsb");
    const wsbXml = buildWindowsSandboxConfigXml({
      hostRuntimeFolder,
      hostExecFolder: sameExecUnderRoot ? undefined : execDir,
      bridgeHostFolder,
      sandboxLogonCommand: "cmd /c C:\\dyworker-bridge\\sandbox-start.cmd",
    });
    writeFileSync(wsbFile, wsbXml, "utf8");

    let sandboxProc: ChildProcess | undefined;
    let client: IsolatedWorkerBridgeClient | undefined;
    const display = `wsb://${path.basename(sessionRoot)}`;

    const cleanup = async () => {
      await client?.close().catch(() => {});
      if (sandboxProc && sandboxProc.exitCode === null && !sandboxProc.killed) {
        try {
          sandboxProc.kill("SIGTERM");
        } catch {
          // 忽略已退出
        }
      }
      rmSync(sessionRoot, { recursive: true, force: true });
    };

    try {
      const launchArgs = path.basename(sandboxBin).toLowerCase() === "wsb.exe"
        ? ["start", "--config", wsbFile]
        : [wsbFile];
      sandboxProc = spawnProc(sandboxBin, launchArgs, {
        stdio: "ignore",
        detached: false,
      });

      const sandboxServer: ComputerUseServerConfig = {
        ...server,
        env: { ...server.env, ELECTRON_RUN_AS_NODE: "1" },
      };
      const timeoutMs = deps.connectTimeoutMs ?? 45_000;
      client = createDirectoryJsonRpcClient(rpcHostDir, sandboxServer, {
        pollIntervalMs: 60,
        connectTimeoutMs: timeoutMs,
      });

      const exitAbort = new Promise<never>((_resolve, reject) => {
        if (sandboxProc?.exitCode !== null) {
          reject(new Error(`Windows Sandbox 进程提前退出（exit ${sandboxProc?.exitCode}）`));
          return;
        }
        sandboxProc?.once("exit", (code) => {
          reject(new Error(`Windows Sandbox 进程提前退出（exit ${code}）`));
        });
      });
      await Promise.race([client.connect(), exitAbort]);

      return {
        id: sessionKey,
        display,
        backend: "windows-sandbox",
        client,
        async captureFrame(opts) {
          if (client?.captureFrame) {
            const frame = await client.captureFrame(opts);
            return { ...frame, backend: "windows-sandbox", display };
          }
          return captureFrameFromClient(client!, { backend: "windows-sandbox", display, maxDimension: opts?.maxDimension });
        },
        async sendHumanInput(input) {
          if (client?.humanInput) return client.humanInput(input);
          return dispatchHumanInputToClient(client!, input);
        },
        async launchApp(command, args = [], options = {}) {
          if (client?.launchApp) return client.launchApp(command, args, options);
          return { ok: false, message: "沙箱桥接未实现启动命令。" };
        },
        async close() {
          await cleanup();
        },
      };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  return {
    isAvailable,
    async getOrCreateSession(sessionKey: string) {
      if (activeMode === "none") {
        await isAvailable();
      }
      if (activeMode === "sandbox") {
        const existing = sandboxSessions.get(sessionKey);
        if (existing) return existing;
        let pending = pendingSandbox.get(sessionKey);
        if (!pending) {
          pending = createSandboxSession(sessionKey)
            .then((created) => {
              sandboxSessions.set(sessionKey, created);
              return created;
            })
            .finally(() => pendingSandbox.delete(sessionKey));
          pendingSandbox.set(sessionKey, pending);
        }
        return pending;
      }
      if (activeMode === "docker") {
        return dockerFallback.getOrCreateSession(sessionKey);
      }
      throw new Error("当前 Windows 未启用 Windows Sandbox 或 Docker 隔离桌面。");
    },
    async stopSession(sessionKey: string) {
      const sbx = sandboxSessions.get(sessionKey);
      if (sbx) {
        sandboxSessions.delete(sessionKey);
        await sbx.close();
      }
      await dockerFallback.stopSession(sessionKey);
    },
    async stopAll() {
      const allSbx = [...sandboxSessions.values()];
      sandboxSessions.clear();
      await Promise.allSettled([
        ...allSbx.map((s) => s.close()),
        dockerFallback.stopAll(),
      ]);
    },
  };
}
