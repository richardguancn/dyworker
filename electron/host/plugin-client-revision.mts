import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

export function pluginClientRevision(file: string): string {
  const stat = statSync(file, { bigint: true });
  if (typeof stat.ctimeNs === "bigint" && typeof stat.mtimeNs === "bigint") {
    // 普通磁盘文件保留精确代次：即使大小和 mtime 相同，覆盖或替换也会换代。
    return `${stat.ino}-${stat.ctimeNs}-${stat.mtimeNs}-${stat.size}`;
  }
  // Electron ASAR 用合成的 Stats：ino 每次 stat 都不同，且不提供纳秒字段。
  // 用内容生成稳定代次；不同内容（包括同尺寸更新）仍不得穿过协议的版本校验。
  return `sha256-${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
}
