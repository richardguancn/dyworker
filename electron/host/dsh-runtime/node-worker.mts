import type { SubprocessHandle, SubprocessSpawnSpec } from "@deepseek-ai/dsh-subprocess";

/** DSH 在 Linux 上可能先经 systemd-run 启动自己的 runner.js，再执行目标脚本。 */
export function spawnDshNodeWorker(
  spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle,
  spec: SubprocessSpawnSpec,
  platform: NodeJS.Platform = process.platform,
): SubprocessHandle {
  if (platform !== "linux" || spec.stdio.control !== "pipe" || spec.env?.ELECTRON_RUN_AS_NODE !== "1") {
    return spawn(spec);
  }
  // runner 和脚本都用 process.execPath。DSH 只给后者传 spec.env，前者从宿主同步复制环境。
  // 仅在同步 spawn 期间设置，不能等到脚本结束，否则用户打开的其他 Electron 应用也会受影响。
  const previous = process.env.ELECTRON_RUN_AS_NODE;
  try {
    process.env.ELECTRON_RUN_AS_NODE = "1";
    return spawn(spec);
  } finally {
    if (previous === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = previous;
  }
}
