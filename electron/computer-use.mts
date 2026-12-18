import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const COMPUTER_USE_SERVER_ID = "computer-use";
export const COMPUTER_USE_TOOL_PREFIX = `mcp__${COMPUTER_USE_SERVER_ID}__`;

const CUA_NATIVE_PACKAGES: Record<string, { pkg: string; files: string[] }> = {
  "darwin-arm64": {
    pkg: "@trycua/cua-driver-darwin-arm64",
    files: ["cua_driver_node_runtime.node", "libcua_driver_sdk.dylib"],
  },
  "darwin-x64": {
    pkg: "@trycua/cua-driver-darwin-x64",
    files: ["cua_driver_node_runtime.node", "libcua_driver_sdk.dylib"],
  },
  "win32-x64": {
    pkg: "@trycua/cua-driver-win32-x64-msvc",
    files: ["cua_driver_node_runtime.node", "cua_driver_sdk.dll"],
  },
  "win32-arm64": {
    pkg: "@trycua/cua-driver-win32-arm64-msvc",
    files: ["cua_driver_node_runtime.node", "cua_driver_sdk.dll"],
  },
  "linux-x64": {
    pkg: "@trycua/cua-driver-linux-x64-gnu",
    files: ["cua_driver_node_runtime.node", "libcua_driver_sdk.so"],
  },
  "linux-arm64": {
    pkg: "@trycua/cua-driver-linux-arm64-gnu",
    files: ["cua_driver_node_runtime.node", "libcua_driver_sdk.so"],
  },
};

export interface ComputerUseServerConfig {
  id: typeof COMPUTER_USE_SERVER_ID;
  kind: "cua-driver";
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  modulePath: string;
  nativePackage: string;
  nativePath: string;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  requestTimeoutMs: number;
  shutdownGraceMs: number;
  isolateProcessTree?: boolean;
}

export interface ComputerUseToolResult {
  text: string;
  images: Array<{ mimeType: string; data: string }>;
  isError?: boolean;
  errorCode?: string;
  structuredContent?: any;
  action?: any;
  verification?: any;
}

export interface ComputerUseClient {
  tools: Array<{ name: string; description?: string; inputSchema?: any }>;
  connect(): Promise<void>;
  close(): Promise<void>;
  callTool(
    name: string,
    args?: Record<string, any>,
    options?: { signal?: AbortSignal; requestTimeoutMs?: number },
  ): Promise<ComputerUseToolResult>;
}

/**
 * 清理可能破坏后台安全契约的外部环境变量，统一桌面端与 CLI 的最小权限环境。
 */
export function computerUseEnv(hostEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(hostEnv).filter(([key]) =>
      !key.toUpperCase().startsWith("OPEN_COMPUTER_USE_")
      && !key.toUpperCase().startsWith("CUA_DRIVER_"),
    ),
  );
  return {
    ...env,
    CUA_DRIVER_EMBEDDED: "1",
  };
}

function findPackageJson(
  pkgName: string,
  searchAnchors: string[],
  pathExists: (p: string) => boolean,
): string | null {
  for (const anchor of searchAnchors) {
    if (!anchor) continue;
    const direct = path.join(anchor, "node_modules", ...pkgName.split("/"), "package.json");
    if (pathExists(direct)) return direct;
    try {
      const req = createRequire(anchor.endsWith(".json") ? anchor : path.join(anchor, "package.json"));
      const resolved = req.resolve(`${pkgName}/package.json`);
      if (pathExists(resolved)) return resolved;
    } catch {
      // ignore
    }
  }
  return null;
}

const CURRENT_MODULE_PATH = import.meta.url.startsWith("file:") ? fileURLToPath(import.meta.url) : "";

/**
 * 探测当前平台是否已就绪 @trycua/cua-driver 核心包及匹配的原生平台二进制。
 */
export function discoverComputerUseServer({
  mas = process.mas === true,
  platform = process.platform,
  arch = process.arch,
  resourcesPath = "",
  developmentPath = CURRENT_MODULE_PATH ? path.resolve(path.dirname(CURRENT_MODULE_PATH), "..") : process.cwd(),
  pathExists = existsSync,
  hostEnv = process.env,
}: {
  mas?: boolean;
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  resourcesPath?: string;
  developmentPath?: string;
  pathExists?: (p: string) => boolean;
  hostEnv?: NodeJS.ProcessEnv;
} = {}): ComputerUseServerConfig | null {
  if (mas) return null;
  const target = CUA_NATIVE_PACKAGES[`${platform}-${arch}`];
  if (!target) return null;

  const anchors = [
    resourcesPath ? path.join(resourcesPath, "app.asar.unpacked") : "",
    resourcesPath || "",
    developmentPath,
    path.resolve(developmentPath, ".."),
    CURRENT_MODULE_PATH,
  ].filter(Boolean);

  const corePkgJson = findPackageJson("@trycua/cua-driver", anchors, pathExists);
  if (!corePkgJson) return null;
  const coreDir = path.dirname(corePkgJson);
  const modulePath = path.join(coreDir, "dist", "index.js");
  if (!pathExists(modulePath)) return null;

  const nativePkgJson = findPackageJson(target.pkg, [coreDir, ...anchors], pathExists);
  if (!nativePkgJson) return null;
  const nativeDir = path.dirname(nativePkgJson);
  const missingNative = target.files.some((file) => !pathExists(path.join(nativeDir, file)));
  if (missingNative) return null;

  const nativePath = path.join(nativeDir, target.files[0]);
  return {
    id: COMPUTER_USE_SERVER_ID,
    kind: "cua-driver",
    platform,
    arch,
    modulePath,
    nativePackage: target.pkg,
    nativePath,
    command: modulePath,
    args: [],
    env: computerUseEnv(hostEnv),
    requestTimeoutMs: 35_000,
    shutdownGraceMs: 1500,
    isolateProcessTree: false,
  };
}

let sharedModulePromise: Promise<{ modulePath: string; mod: any }> | null = null;
let sharedDriverPromise: Promise<{ driver: any; module: any; tools: any[] }> | null = null;
let sharedDriverRefs = 0;

async function loadCuaModule(modulePath: string) {
  if (!sharedModulePromise) {
    sharedModulePromise = import(pathToFileURL(modulePath).href)
      .then((mod) => ({ modulePath, mod }))
      .catch((error) => {
        sharedModulePromise = null;
        throw error;
      });
  }
  const loaded = await sharedModulePromise;
  if (loaded.modulePath !== modulePath) {
    return import(pathToFileURL(modulePath).href);
  }
  return loaded.mod;
}

async function acquireSharedDriver(server: ComputerUseServerConfig) {
  sharedDriverRefs++;
  if (!sharedDriverPromise) {
    sharedDriverPromise = (async () => {
      const mod = await loadCuaModule(server.modulePath);
      const driver = mod.CuaDriver.create({
        embedded: true,
        claudeCodeCompatibility: false,
      });
      const rawTools = JSON.parse(await driver.listToolsJson());
      const tools = Array.isArray(rawTools) ? rawTools : (rawTools?.tools || []);
      return { driver, module: mod, tools };
    })().catch((error) => {
      sharedDriverPromise = null;
      throw error;
    });
  }
  try {
    return await sharedDriverPromise;
  } catch (error) {
    sharedDriverRefs = Math.max(0, sharedDriverRefs - 1);
    throw error;
  }
}

async function releaseSharedDriver() {
  sharedDriverRefs = Math.max(0, sharedDriverRefs - 1);
  if (sharedDriverRefs === 0 && sharedDriverPromise) {
    const pending = sharedDriverPromise;
    sharedDriverPromise = null;
    try {
      const { driver } = await pending;
      await driver.shutdown?.();
      driver.uniffiDestroy?.();
    } catch {
      // 忽略关闭阶段的非致命原生清理异常
    }
  }
}

export function normalizeCuaToolResult(raw: any): ComputerUseToolResult {
  let structuredContent: any;
  if (typeof raw?.structuredJson === "string" && raw.structuredJson.trim()) {
    try {
      structuredContent = JSON.parse(raw.structuredJson);
    } catch {
      structuredContent = undefined;
    }
  } else if (typeof raw?.rawJson === "string" && raw.rawJson.trim()) {
    try {
      structuredContent = JSON.parse(raw.rawJson)?.structuredContent;
    } catch {
      structuredContent = undefined;
    }
  }

  const images = Array.isArray(raw?.images)
    ? raw.images
        .map((img: any) => ({
          mimeType: String(img?.mimeType || "image/png"),
          data: String(img?.dataBase64 ?? img?.data ?? ""),
        }))
        .filter((img: { data: string }) => img.data.length > 0)
    : [];

  return {
    text: String(raw?.text ?? ""),
    images,
    isError: Boolean(raw?.isError),
    errorCode: raw?.errorCode ? String(raw.errorCode) : structuredContent?.error?.code,
    structuredContent,
    action: raw?.action,
    verification: raw?.verification,
  };
}

/**
 * 基于进程内 @trycua/cua-driver 创建客户端，按任务会谈标签隔离动作上下文。
 */
export function createEmbeddedCuaDriverClient(
  server: ComputerUseServerConfig,
  options: { sessionLabel?: string } = {},
): ComputerUseClient {
  const sessionLabel = options.sessionLabel || `dyw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let acquired: { driver: any; module: any; tools: any[] } | null = null;
  let sessionStarted = false;
  let closed = false;

  const client: ComputerUseClient = {
    tools: [],
    async connect() {
      if (closed) throw new Error("本机操作连接已关闭");
      if (acquired) return;
      const instance = await acquireSharedDriver(server);
      acquired = instance;
      client.tools = instance.tools;
      try {
        await instance.driver.startSession(
          instance.module.StartSessionInput.new({ session: sessionLabel }),
        );
        sessionStarted = true;
      } catch {
        // 某些单次探测场景可复用隐式会话
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      const current = acquired;
      acquired = null;
      if (current && sessionStarted) {
        sessionStarted = false;
        try {
          await current.driver.endSession(
            current.module.EndSessionInput.new({ session: sessionLabel }),
          );
        } catch {
          // 忽略已过期会话结束错误
        }
      }
      if (current) {
        await releaseSharedDriver();
      }
    },
    async callTool(name, args = {}, opts = {}) {
      if (closed || !acquired) throw new Error("本机操作客户端未连接或已停止");
      const payload = sessionStarted && !Object.hasOwn(args, "session")
        ? { ...args, session: sessionLabel }
        : args;
      const raw = await acquired.driver.callTool(
        name,
        JSON.stringify(payload),
        opts.signal ? { signal: opts.signal } : undefined,
      );
      return normalizeCuaToolResult(raw);
    },
  };
  return client;
}

/**
 * 在 Electron 主进程查询并（可选）引导 macOS 辅助功能与屏幕录制权限。
 */
export async function checkMacOSPermissions(
  server: ComputerUseServerConfig | null,
  { prompt = false }: { prompt?: boolean } = {},
): Promise<{ ok: boolean; accessibility: boolean; screenRecording: boolean; message: string }> {
  if (process.platform !== "darwin") {
    return { ok: true, accessibility: true, screenRecording: true, message: "当前平台无需 macOS TCC 权限。" };
  }
  if (!server) {
    return { ok: false, accessibility: false, screenRecording: false, message: "当前环境未就绪 Cua 驱动。" };
  }
  try {
    const electronEntry = path.join(path.dirname(server.modulePath), "electron.js");
    const mod = await import(pathToFileURL(electronEntry).href);
    const status = prompt
      ? mod.requestMacOSPermissions()
      : await (async () => {
          const client = createEmbeddedCuaDriverClient(server, { sessionLabel: "dyw-perm-probe" });
          try {
            await client.connect();
            const res = await client.callTool("check_permissions", { prompt: false });
            const sc = res.structuredContent;
            return {
              accessibility: Boolean(sc?.accessibility),
              screenRecording: Boolean(sc?.screen_recording),
            };
          } finally {
            await client.close();
          }
        })();

    const granted = mod.hasRequiredMacOSPermissions(status);
    if (prompt && !status.screenRecording) {
      await mod.openMacOSScreenRecordingSettings?.().catch(() => {});
    }
    return {
      ok: granted,
      accessibility: Boolean(status.accessibility),
      screenRecording: Boolean(status.screenRecording),
      message: granted
        ? "已取得辅助功能和屏幕录制权限。"
        : `缺少权限：${!status.accessibility ? "辅助功能 " : ""}${!status.screenRecording ? "屏幕录制" : ""}。请在「系统设置 → 隐私与安全性」中为 DYWorker 授权后重试。`,
    };
  } catch (error: any) {
    return {
      ok: false,
      accessibility: false,
      screenRecording: false,
      message: `检查权限失败：${error?.message || String(error)}`,
    };
  }
}

export function isComputerUseTool(name: unknown): boolean {
  return String(name || "").startsWith(COMPUTER_USE_TOOL_PREFIX);
}

export function computerUseAction(name: unknown): string {
  return isComputerUseTool(name) ? String(name).slice(COMPUTER_USE_TOOL_PREFIX.length) : "";
}

export function computerUseWindowHeader(text: string): string | undefined {
  return /^(?:App=[^\r\n]+ \(pid \d+\)\r?\nWindow: [^\r\n]+|window_id=\d+\s+pid=\d+[^\r\n]*)/.exec(text)?.[0];
}

export function computerUseKeyReceipt(action: string, text: string): string | undefined {
  if (action !== "press_key" && action !== "type_text" && action !== "hotkey") return;
  const header = computerUseWindowHeader(text);
  if (header) return `操作已发送。\n${header}\n请重新读取界面，确认操作结果。`;
}

// 兼容历史内建 Linux 插件名保护规则
export function isLinuxSharedDesktopTool(name: unknown): boolean {
  return String(name || "").startsWith("plugin__dyworker_linux_computer_use__");
}
