import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { ComputerUseServerConfig } from "../computer-use.mts";
import type { IsolatedDesktopProvider, IsolatedDesktopSession } from "./computer-use-runtime.mts";
import { createDockerIsolatedDesktopProvider } from "./docker-isolated-display.mts";
import {
  captureFrameFromClient,
  createHttpJsonRpcClient,
  dispatchHumanInputToClient,
  type IsolatedWorkerBridgeClient,
} from "./remote-isolated-bridge.mts";

const execFileAsync = promisify(execFile);

const DEFAULT_LUME_API_URL = "http://localhost:7777";
const DEFAULT_GUEST_BRIDGE_PORT = 17990;

export interface MacosIsolatedDeps {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: Record<string, string | undefined>;
  which?: (bin: string) => Promise<string | null>;
  execProc?: (file: string, args: string[], options?: Record<string, any>) => Promise<{ stdout: string; stderr: string }>;
  fetchImpl?: typeof fetch;
  dockerProvider?: IsolatedDesktopProvider;
  pathExists?: (p: string) => boolean;
}

type LumeVmInfo = {
  name: string;
  status?: string;
  ipAddress?: string;
  vncUrl?: string;
};

function sanitizeVmName(raw: string): string {
  const vm = raw.trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(vm)) {
    throw new Error(`Lume 虚拟机名称包含非法字符：${vm}`);
  }
  return vm;
}

async function defaultWhichLume(
  execProc: NonNullable<MacosIsolatedDeps["execProc"]>,
  pathExists: (p: string) => boolean,
): Promise<string | null> {
  try {
    const { stdout } = await execProc("which", ["lume"], { timeout: 1500 });
    const first = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (first) return first;
  } catch {
    // 忽略 GUI PATH 缺项
  }
  for (const p of ["/opt/homebrew/bin/lume", "/usr/local/bin/lume"]) {
    if (pathExists(p)) return p;
  }
  return null;
}

export function createMacosIsolatedDesktopProvider(
  server: ComputerUseServerConfig | null,
  deps: MacosIsolatedDeps = {},
): IsolatedDesktopProvider {
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const env = deps.env ?? process.env;
  const pathExists = deps.pathExists ?? existsSync;
  const fetchFn = deps.fetchImpl ?? fetch;
  const execProc: NonNullable<MacosIsolatedDeps["execProc"]> = deps.execProc
    ?? ((file, args, options) => execFileAsync(file, args, options));
  const whichLume = deps.which
    ? () => deps.which!("lume")
    : () => defaultWhichLume(execProc, pathExists);
  const dockerFallback = deps.dockerProvider ?? createDockerIsolatedDesktopProvider(server, {
    platform,
    execProc,
    fetchImpl: fetchFn,
    env,
    pathExists,
  });

  const lumeSessions = new Map<string, IsolatedDesktopSession>();
  const pendingLumeSessions = new Map<string, Promise<IsolatedDesktopSession>>();

  const lumeApiBase = (env.DYWORKER_LUME_API_URL || DEFAULT_LUME_API_URL).replace(/\/+$/, "");
  const bridgePort = Number(env.DYWORKER_LUME_BRIDGE_PORT || DEFAULT_GUEST_BRIDGE_PORT) || DEFAULT_GUEST_BRIDGE_PORT;
  const bridgeToken = env.DYWORKER_LUME_BRIDGE_TOKEN;
  const explicitBridgeUrl = env.DYWORKER_LUME_BRIDGE_URL?.trim();

  async function probeBridgeHealth(baseUrl: string): Promise<boolean> {
    try {
      const res = await fetchFn(`${baseUrl.replace(/\/+$/, "")}/health`, {
        headers: bridgeToken ? { authorization: `Bearer ${bridgeToken}` } : undefined,
        signal: AbortSignal.timeout(1500),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function listLumeVms(lumeBin: string | null): Promise<LumeVmInfo[]> {
    try {
      const res = await fetchFn(`${lumeApiBase}/lume/vms`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) return list;
      }
    } catch {
      // 若守护 REST API 未启动，尝试 lume CLI
    }
    if (!lumeBin) return [];
    try {
      const { stdout } = await execProc(lumeBin, ["ls", "--format", "json"], { timeout: 2500 });
      const parsed = JSON.parse(stdout);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async function getLumeVmDetails(vmName: string, lumeBin: string | null): Promise<LumeVmInfo | undefined> {
    try {
      const res = await fetchFn(`${lumeApiBase}/lume/vms/${encodeURIComponent(vmName)}`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) return (await res.json()) as LumeVmInfo;
    } catch {
      // fallback CLI
    }
    if (!lumeBin) return undefined;
    try {
      const { stdout } = await execProc(lumeBin, ["get", vmName, "--format", "json"], { timeout: 3000 });
      const parsed = JSON.parse(stdout);
      return Array.isArray(parsed) ? parsed[0] : parsed;
    } catch {
      return undefined;
    }
  }

  async function probeLumeTarget(): Promise<{
    ok: boolean;
    vmName?: string;
    bridgeUrl?: string;
    lumeBin?: string | null;
    reason?: string;
  }> {
    if (explicitBridgeUrl && await probeBridgeHealth(explicitBridgeUrl)) {
      return { ok: true, bridgeUrl: explicitBridgeUrl, vmName: env.DYWORKER_LUME_VM || "lume-vm" };
    }
    if (platform !== "darwin" || arch !== "arm64") {
      return { ok: false, reason: "Lume VM 仅支持 Apple Silicon (arm64) macOS。" };
    }
    const lumeBin = await whichLume();
    const vms = await listLumeVms(lumeBin);
    if (!vms.length) {
      return {
        ok: false,
        lumeBin,
        reason: lumeBin
          ? "已检测到 lume CLI，但尚未创建虚拟机镜像。"
          : "未安装 Lume CLI（trycua/lume）且未检测到 Lume 服务。",
      };
    }

    const preferredName = env.DYWORKER_LUME_VM?.trim();
    const selected = preferredName
      ? vms.find((v) => v.name === preferredName)
      : vms.find((v) => /dyworker|cua|desktop/i.test(v.name)) || vms.find((v) => v.status === "running") || vms[0];
    if (!selected?.name) {
      return { ok: false, lumeBin, reason: `未找到指定 Lume 虚拟机：${preferredName}` };
    }
    const bridgeUrl = selected.ipAddress ? `http://${selected.ipAddress}:${bridgePort}` : undefined;
    if (bridgeUrl && await probeBridgeHealth(bridgeUrl)) {
      return { ok: true, vmName: selected.name, bridgeUrl, lumeBin };
    }
    // 若 VM 尚未拉起或桥接未就绪，如配置了 DYWORKER_LUME_VM 且可启动则返回就绪状态；否则交由 Docker 兜底避免阻塞普通对话
    if (preferredName) {
      return { ok: true, vmName: selected.name, bridgeUrl, lumeBin };
    }
    return {
      ok: false,
      lumeBin,
      reason: `Lume VM "${selected.name}" 未运行桥接服务（端口 ${bridgePort} 无响应）。`,
    };
  }

  async function ensureLumeBridgeUrl(vmName: string, lumeBin: string | null, existingUrl?: string): Promise<string> {
    if (existingUrl && await probeBridgeHealth(existingUrl)) return existingUrl;
    const safeVm = sanitizeVmName(vmName);

    let started = false;
    try {
      const runRes = await fetchFn(`${lumeApiBase}/lume/vms/${encodeURIComponent(safeVm)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ noDisplay: true }),
        signal: AbortSignal.timeout(10_000),
      });
      started = runRes.ok;
    } catch {
      // fallback CLI
    }
    if (!started && lumeBin) {
      await execProc(lumeBin, ["run", safeVm, "--no-display"], { timeout: 15_000 }).catch(() => {});
    }

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const detail = await getLumeVmDetails(safeVm, lumeBin);
      if (detail?.ipAddress) {
        const candidate = `http://${detail.ipAddress}:${bridgePort}`;
        if (await probeBridgeHealth(candidate)) return candidate;
      }
      await delay(500);
    }
    throw new Error(`等待 Lume 虚拟机 "${safeVm}" 启动隔离桥接服务（端口 ${bridgePort}）超时。`);
  }

  async function createLumeSession(sessionKey: string, vmName: string, bridgeUrl: string, lumeBin: string | null): Promise<IsolatedDesktopSession> {
    if (!server) throw new Error("缺少桌面驱动配置。");
    const resolvedUrl = await ensureLumeBridgeUrl(vmName, lumeBin, bridgeUrl);
    const display = `lume://${vmName}`;
    const client: IsolatedWorkerBridgeClient = createHttpJsonRpcClient(resolvedUrl, server, {
      headers: bridgeToken ? { authorization: `Bearer ${bridgeToken}` } : undefined,
      fetchImpl: fetchFn,
    });
    await client.connect();

    return {
      id: sessionKey,
      display,
      backend: "macos-lume",
      client,
      async captureFrame(opts) {
        if (client.captureFrame) {
          const frame = await client.captureFrame(opts);
          return { ...frame, backend: "macos-lume", display };
        }
        return captureFrameFromClient(client, { backend: "macos-lume", display, maxDimension: opts?.maxDimension });
      },
      async sendHumanInput(input) {
        if (client.humanInput) return client.humanInput(input);
        return dispatchHumanInputToClient(client, input);
      },
      async launchApp(command, args = [], options = {}) {
        if (client.launchApp) return client.launchApp(command, args, options);
        return { ok: false, message: "Lume 桥接未实现启动应用。" };
      },
      async close() {
        await client.close().catch(() => {});
      },
    };
  }

  let activeMode: "lume" | "docker" | "none" = "none";

  async function isAvailable() {
    if (platform !== "darwin" || !server) {
      activeMode = "none";
      return { ok: false, reason: "当前非 macOS 环境。" };
    }
    const lumeProbe = await probeLumeTarget();
    if (lumeProbe.ok) {
      activeMode = "lume";
      return { ok: true, backend: "macos-lume" };
    }
    const dockerProbe = await dockerFallback.isAvailable();
    if (dockerProbe.ok) {
      activeMode = "docker";
      return { ok: true, backend: dockerProbe.backend || "docker-xvfb" };
    }
    activeMode = "none";
    const lumeMsg = (lumeProbe.reason || "Lume VM 未就绪").replace(/[。；\s]+$/, "");
    const dockerMsg = (dockerProbe.reason || "未运行").replace(/[。；\s]+$/, "");
    return {
      ok: false,
      reason: `${lumeMsg}；Docker 兜底亦不可用：${dockerMsg}。请启动 Docker Desktop，或按 Apple Silicon 引导运行 Lume VM。`,
    };
  }

  return {
    isAvailable,
    async getOrCreateSession(sessionKey: string) {
      if (activeMode === "none") {
        await isAvailable();
      }
      if (activeMode === "lume") {
        const existing = lumeSessions.get(sessionKey);
        if (existing) return existing;
        let pending = pendingLumeSessions.get(sessionKey);
        if (!pending) {
          pending = (async () => {
            const lumeProbe = await probeLumeTarget();
            if (!lumeProbe.ok || !lumeProbe.vmName) {
              throw new Error(lumeProbe.reason || "Lume VM 未就绪。");
            }
            const created = await createLumeSession(
              sessionKey,
              lumeProbe.vmName,
              lumeProbe.bridgeUrl || "",
              lumeProbe.lumeBin ?? null,
            );
            lumeSessions.set(sessionKey, created);
            return created;
          })().finally(() => pendingLumeSessions.delete(sessionKey));
          pendingLumeSessions.set(sessionKey, pending);
        }
        return pending;
      }
      if (activeMode === "docker") {
        return dockerFallback.getOrCreateSession(sessionKey);
      }
      throw new Error("当前 macOS 未就绪 Lume VM 或 Docker 隔离桌面。");
    },
    async stopSession(sessionKey: string) {
      const lume = lumeSessions.get(sessionKey);
      if (lume) {
        lumeSessions.delete(sessionKey);
        await lume.close();
      }
      await dockerFallback.stopSession(sessionKey);
    },
    async stopAll() {
      const allLume = [...lumeSessions.values()];
      lumeSessions.clear();
      await Promise.allSettled([
        ...allLume.map((s) => s.close()),
        dockerFallback.stopAll(),
      ]);
    },
  };
}
