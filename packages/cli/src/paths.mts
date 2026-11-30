import os from "node:os";
import path from "node:path";

/**
 * 计算与 Electron 桌面版一致的默认 userData 目录。
 * - macOS: ~/Library/Application Support/DYWorker
 * - Windows: %APPDATA%/DYWorker
 * - Linux: ${XDG_CONFIG_HOME || ~/.config}/DYWorker
 */
export function resolveDefaultUserDataDir(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  homeDir: string = os.homedir(),
): string {
  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "DYWorker");
  }
  if (platform === "win32") {
    const appData = String(env.APPDATA || "").trim() || path.join(homeDir, "AppData", "Roaming");
    return path.join(appData, "DYWorker");
  }
  const xdgConfig = String(env.XDG_CONFIG_HOME || "").trim() || path.join(homeDir, ".config");
  return path.join(xdgConfig, "DYWorker");
}

/**
 * 解析 CLI 生效的数据目录。
 * 优先级：--home > DYWORKER_HOME > DYWORKER_USER_DATA_DIR > 桌面默认 userData。
 */
export function resolveUserDataDir(options: {
  homeFlag?: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  homeDir?: string;
} = {}): string {
  const env = options.env || process.env;
  const homeDir = options.homeDir || os.homedir();
  const explicit = String(
    options.homeFlag
      || env.DYWORKER_HOME
      || env.DYWORKER_USER_DATA_DIR
      || "",
  ).trim();
  if (explicit) {
    if (explicit === "~") return homeDir;
    if (explicit.startsWith("~/") || explicit.startsWith("~\\")) {
      return path.resolve(homeDir, explicit.slice(2));
    }
    return path.resolve(explicit);
  }
  return resolveDefaultUserDataDir(options.platform || process.platform, env, homeDir);
}

export function cliCredentialsPath(userDataDir: string): string {
  return path.join(userDataDir, "cli-credentials.json");
}

export function cliConfigPath(userDataDir: string): string {
  return path.join(userDataDir, "cli-config.json");
}

export function desktopSettingsPath(userDataDir: string): string {
  return path.join(userDataDir, "settings.json");
}

export function cliHistoryPath(userDataDir: string): string {
  return path.join(userDataDir, "cli-history");
}
