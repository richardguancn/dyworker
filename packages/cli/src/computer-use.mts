import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { COMPUTER_USE_SERVER_ID, discoverComputerUseServer } from "../../../electron/computer-use.mts";

const require = createRequire(import.meta.url);

export type ComputerUseSource = "env" | "npm-package" | "dev-default" | "desktop-app" | "custom" | "none";

export interface CliComputerUseDiscovery {
  server: ReturnType<typeof discoverComputerUseServer>;
  source: ComputerUseSource;
}

export function isComputerUseEnvEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const val = String(env.DYWORKER_COMPUTER_USE || "").trim().toLowerCase();
  return val === "1" || val === "true" || val === "yes" || val === "on";
}

function sanitizeComputerUseEnv(hostEnv: Record<string, string | undefined>): Record<string, string | undefined> {
  const env = Object.fromEntries(
    Object.entries(hostEnv).filter(([key]) => !key.toUpperCase().startsWith("OPEN_COMPUTER_USE_")),
  );
  Object.assign(env, {
    OPEN_COMPUTER_USE_DISABLE_APP_AGENT_PROXY: "1",
    OPEN_COMPUTER_USE_ACTION_READ_BACK: "0",
    OPEN_COMPUTER_USE_VIRTUAL_DISPLAY_ENABLED: "0",
    OPEN_COMPUTER_USE_VISUAL_CURSOR: "0",
    OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS: "0",
  });
  return env;
}

/**
 * 在 CLI 环境中按优先级发现 open-computer-use 可执行二进制：
 * 1. 环境变量 DYWORKER_COMPUTER_USE_PATH / DYWORKER_COMPUTER_USE_DIR
 * 2. 已安装的 npm 包 open-computer-use/dist
 * 3. 开发仓库默认路径 node_modules/open-computer-use/dist
 * 4. macOS 下已安装的 /Applications/DYWorker.app/Contents/Resources
 */
export function discoverCliComputerUseServer(options: {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  mas?: boolean;
  pathExists?: (p: string) => boolean;
} = {}): CliComputerUseDiscovery {
  const hostEnv = options.env || process.env;
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const mas = options.mas ?? (process.mas === true);
  const pathExists = options.pathExists || existsSync;

  const explicitFile = String(hostEnv.DYWORKER_COMPUTER_USE_PATH || "").trim();
  if (explicitFile) {
    const resolved = path.resolve(explicitFile);
    if (pathExists(resolved)) {
      return {
        server: {
          id: COMPUTER_USE_SERVER_ID,
          platform,
          command: resolved,
          cwd: path.dirname(resolved),
          args: ["mcp"],
          env: sanitizeComputerUseEnv(hostEnv),
          requestTimeoutMs: 35_000,
          shutdownGraceMs: 1500,
          isolateProcessTree: true,
        },
        source: "env",
      };
    }
  }

  const explicitDir = String(hostEnv.DYWORKER_COMPUTER_USE_DIR || "").trim();
  if (explicitDir) {
    const resolvedDir = path.resolve(explicitDir);
    const asDev = discoverComputerUseServer({
      mas,
      platform,
      arch,
      developmentPath: resolvedDir,
      pathExists,
      hostEnv,
    });
    if (asDev) return { server: asDev, source: "env" };
    const asRes = discoverComputerUseServer({
      mas,
      platform,
      arch,
      resourcesPath: resolvedDir,
      pathExists,
      hostEnv,
    });
    if (asRes) return { server: asRes, source: "env" };
  }

  try {
    const pkgJson = require.resolve("open-computer-use/package.json");
    const distDir = path.join(path.dirname(pkgJson), "dist");
    const fromPkg = discoverComputerUseServer({
      mas,
      platform,
      arch,
      developmentPath: distDir,
      pathExists,
      hostEnv,
    });
    if (fromPkg) return { server: fromPkg, source: "npm-package" };
  } catch {
    // optionalDependencies 未安装时跳过
  }

  const defaultDev = discoverComputerUseServer({
    mas,
    platform,
    arch,
    pathExists,
    hostEnv,
  });
  if (defaultDev) return { server: defaultDev, source: "dev-default" };

  if (platform === "darwin") {
    const fromDesktopApp = discoverComputerUseServer({
      mas,
      platform,
      arch,
      resourcesPath: "/Applications/DYWorker.app/Contents/Resources",
      pathExists,
      hostEnv,
    });
    if (fromDesktopApp) return { server: fromDesktopApp, source: "desktop-app" };
  }

  return { server: null, source: "none" };
}
