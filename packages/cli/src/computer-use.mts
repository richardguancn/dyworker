import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  COMPUTER_USE_SERVER_ID,
  computerUseEnv,
  discoverComputerUseServer,
  type ComputerUseServerConfig,
} from "../../../electron/computer-use.mts";

const require = createRequire(import.meta.url);

export type ComputerUseSource = "env" | "npm-package" | "dev-default" | "desktop-app" | "custom" | "none";

export interface CliComputerUseDiscovery {
  server: ComputerUseServerConfig | null;
  source: ComputerUseSource;
}

export function isComputerUseEnvEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const val = String(env.DYWORKER_COMPUTER_USE || "").trim().toLowerCase();
  return val === "1" || val === "true" || val === "yes" || val === "on";
}

/**
 * 在 CLI 环境中按优先级发现 @trycua/cua-driver 运行模块与原生二进制：
 * 1. 环境变量 DYWORKER_COMPUTER_USE_PATH / DYWORKER_COMPUTER_USE_DIR
 * 2. 已安装的 npm 包 @trycua/cua-driver
 * 3. 开发仓库默认路径 node_modules/@trycua/cua-driver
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
          kind: "cua-driver",
          platform,
          arch,
          modulePath: resolved,
          nativePackage: "",
          nativePath: resolved,
          command: resolved,
          args: [],
          env: computerUseEnv(hostEnv),
          requestTimeoutMs: 35_000,
          shutdownGraceMs: 1500,
          isolateProcessTree: false,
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
    const pkgJson = require.resolve("@trycua/cua-driver/package.json");
    const pkgRoot = path.resolve(path.dirname(pkgJson), "..", "..", "..");
    const fromPkg = discoverComputerUseServer({
      mas,
      platform,
      arch,
      developmentPath: pkgRoot,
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
