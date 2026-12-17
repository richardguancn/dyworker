import type { ComputerUseServerConfig } from "../computer-use.mts";
import type { IsolatedDesktopProvider } from "./computer-use-runtime.mts";
import { createDockerIsolatedDesktopProvider } from "./docker-isolated-display.mts";
import { createLinuxIsolatedDesktopProvider } from "./linux-isolated-display.mts";
import { createMacosIsolatedDesktopProvider } from "./macos-isolated-display.mts";
import { createWindowsIsolatedDesktopProvider } from "./windows-isolated-display.mts";

export function createPlatformIsolatedDesktopProvider(
  server: ComputerUseServerConfig | null,
  options: {
    platform?: NodeJS.Platform;
    env?: Record<string, string | undefined>;
  } = {},
): IsolatedDesktopProvider | undefined {
  if (!server) return undefined;
  const platform = options.platform ?? server.platform ?? process.platform;
  const env = options.env ?? process.env;

  if (env.DYWORKER_ISOLATED_BACKEND === "docker") {
    return createDockerIsolatedDesktopProvider(server, { platform, env });
  }
  if (platform === "linux") {
    return createLinuxIsolatedDesktopProvider(server, { platform });
  }
  if (platform === "darwin") {
    return createMacosIsolatedDesktopProvider(server, { platform, env });
  }
  if (platform === "win32") {
    return createWindowsIsolatedDesktopProvider(server, { platform, env });
  }
  return undefined;
}
