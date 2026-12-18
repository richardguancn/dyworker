import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAC_CUA_NAME = "DYWorker Computer Use";
export const MAC_CUA_APP = `${MAC_CUA_NAME}.app`;
export const MAC_CUA_EXECUTABLE = "dyworker-cua-native";

// 开发版与安装版的 Helpers 分别位于 dist/electron 和主应用 Contents 下。
export function macCuaHelperPath(resourcesPath?: string): string {
  const parent = resourcesPath
    ? path.resolve(resourcesPath, "..")
    : fileURLToPath(new URL("../", import.meta.url));
  return path.join(parent, "Helpers", MAC_CUA_APP, "Contents", "MacOS", MAC_CUA_EXECUTABLE);
}
