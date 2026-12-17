import { createHash } from "node:crypto";
import { isComputerUseTool } from "./computer-use.mts";

// 不比较调用 ID、旁白和耗时：它们变化不能说明任务取得进展。
// 参数先归一化，避免只调整 JSON 空白或键顺序就绕过检测。
function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

const READ_STATE_TOOLS = new Set([
  "mcp__computer-use__get_window_state",
  "mcp__computer-use__get_isolated_desktop_state",
  "mcp__computer-use__list_windows",
  "mcp__computer-use__list_apps",
]);

function desktopTargetKey(args: unknown): string {
  if (!args || typeof args !== "object") return "desktop";
  const obj = args as Record<string, unknown>;
  if (obj.pid != null && obj.window_id != null) return `win:${obj.pid}:${obj.window_id}`;
  if (typeof obj.app === "string" && obj.app) return `app:${obj.app}`;
  if (obj.pid != null) return `pid:${obj.pid}`;
  return "desktop";
}

export class AgentLoopGuard {
  private lastSignature = "";
  private repeats = 0;
  private desktopFailures = new Map<string, number>();
  warning = "";
  pauseReason = "";

  observe(toolCalls: any[], outcomes: any[]): "continue" | "warn" | "pause" {
    this.warning = "";
    this.pauseReason = "";
    const evidence = toolCalls.map((call, index) => {
      let args = String(call?.function?.arguments || "{}");
      try { args = canonical(JSON.parse(args)); } catch { /* 非法参数仍按原文比较 */ }
      const outcome = outcomes[index];
      return {
        name: call?.function?.name || "",
        args,
        result: outcome?.message?.content ?? null,
        // 截图文字和路径相同、画面更新时，也算取得了新的观察结果。
        supplemental: (outcome?.supplementalMessages || []).map((message) => message.content),
      };
    });

    // 防止在无障碍/后台受阻时交替刷新窗口观察编号然后重复撞同一堵墙
    for (const { name, args, result } of evidence) {
      if (!isComputerUseTool(name) || typeof result !== "string") continue;
      if (READ_STATE_TOOLS.has(name)) continue;
      const targetKey = desktopTargetKey(args);
      if (result.startsWith("成功\n")) {
        for (const key of this.desktopFailures.keys()) {
          if (key.startsWith(`${targetKey}\n`)) this.desktopFailures.delete(key);
        }
        continue;
      }
      if (!result.startsWith("失败\n")) continue;
      const errorHead = result.slice("失败\n".length).split("\n")[0].trim();
      if (!errorHead) continue;
      const failureKey = `${targetKey}\n${name}\n${errorHead}`;
      const count = (this.desktopFailures.get(failureKey) || 0) + 1;
      this.desktopFailures.set(failureKey, count);
      if (count >= 3) {
        this.pauseReason = `同一桌面操作连续三次遇到相同阻碍，提醒后仍无进展：\n${errorHead}`;
        return "pause";
      }
      if (count === 2) {
        this.warning = "同一桌面操作再次遇到相同阻碍。仅重新观察刷新 observation_id 不会解决失败，请切换策略（如改用控件操作、browser__* 或隔离桌面）。";
        return "warn";
      }
    }

    const signature = createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
    this.repeats = signature === this.lastSignature ? this.repeats + 1 : 0;
    this.lastSignature = signature;
    if (this.repeats >= 3) return "pause";
    if (this.repeats === 2) return "warn";
    return "continue";
  }
}
