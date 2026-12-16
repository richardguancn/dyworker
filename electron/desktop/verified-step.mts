import { setTimeout as delay } from "node:timers/promises";
import { bareModelName } from "../agent/model-discovery.mts";
import { computerUseAction, computerUseWindowHeader } from "../computer-use.mts";
import { isOfficialDeepSeekFlash } from "../deepseek-flash.ts";

export function supportsVerifiedStepModel(settings: any) {
  return isOfficialDeepSeekFlash(String(settings?.endpoint ?? ""), bareModelName(settings?.model));
}

export function useVerifiedSteps(settings: any, cliEnv?: NodeJS.ProcessEnv) {
  const enabled = cliEnv ? cliEnv.DYWORKER_CUA_VERIFIED_STEPS === "1" : settings?.verifiedDesktopSteps === true;
  return enabled && supportsVerifiedStepModel(settings);
}

// 只扩展已注册的控件动作，不引入新工具、脚本、坐标序列或新的授权路径。
export function verifiedStepCapable(tools: any[], name: string) {
  const props = (action: string) => tools.find(tool => computerUseAction(tool.function?.name) === action)
    ?.function.parameters?.properties;
  const action = props(name);
  return Boolean(props("get_app_state")?.app && action?.app && action?.element_index
    && (name === "click" || (name === "set_value" && action.value)));
}

export function withVerifiedSteps(tools: any[], enabled: boolean) {
  return tools.map(tool => {
    const fn = tool.function;
    const name = computerUseAction(fn?.name);
    if (name !== "click" && name !== "set_value") return tool;
    if (!fn.parameters?.properties || (!enabled && !fn.parameters.properties.verify_after)) return tool;
    const { verify_after, ...properties } = fn.parameters.properties;
    if (enabled && verifiedStepCapable(tools, name)) {
      const row = { type: "string", minLength: 1, maxLength: 180 };
      properties.verify_after = {
        type: "object", additionalProperties: false,
        description: "可选：仅普通完整控件树，单次后台控件动作后自动只读核对，无需另发核对请求。未确认勿重试。",
        properties: {
          target: { ...row, description: name === "click"
            ? "原观察中目标控件的整行描述，去掉缩进和数字编号。Windows/Linux 可省略末尾的 Frame 坐标。"
            : "目标字段编号之后、Value: 之前的完整描述，如 text field 名称。不要回传旧值或后面的动作、坐标。" },
          ...(name === "click" ? {
            appears: { ...row, description: "点击后预期唯一新增的完整控件描述，不含编号，如 text 已保存。Windows/Linux 不必预测末尾 Frame 坐标。仅单击左键。" },
          } : {}),
          timeout_ms: { type: "integer", minimum: 100, maximum: 3000, description: "读回预算，默认 1200 ms。" },
        },
        required: name === "click" ? ["target", "appears"] : ["target"],
      };
      if (name === "set_value") properties.verify_after.description += "仅支持有 Value: 的单行字段，按原编号、标签及新值精确核对。";
    }
    return { ...tool, function: { ...fn, parameters: { ...fn.parameters, properties } } };
  });
}

type Plan = {
  window: string; index: string; target: string; expected: string; sameField: boolean; nativeLayout: boolean; budget: number;
};
const literal = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim())
  && value.length <= 180 && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(value);
function tree(text: string) {
  const header = computerUseWindowHeader(text);
  if (!header || !/\nWindow: "[^"\r\n]+"/.test(header)
    || /^\s*\[(?:Accessibility tree truncated|.*nodes omitted)/im.test(text)) return;
  const rows = new Map<string, string>();
  for (const line of text.split("\n").slice(2)) {
    const match = /^\t*(\d+) (.+)$/.exec(line);
    if (!match) continue;
    if (rows.has(match[1])) return;
    rows.set(match[1], match[2]);
  }
  // 三端共同的状态接口不保证暴露唯一窗口号；保留完整根行（包括可用的原生 ID）。
  const root = rows.get("0");
  if (root) return { window: header + "\n" + root, rows };
}

// UIA、AT-SPI 会附上布局。新增控件按不含位置的描述去重；
// 派发前始终核对目标原行，填写后也要保留原有动作、坐标。
const frameSuffix = / Frame: \{x: -?\d+, y: -?\d+, width: \d+, height: \d+\}$/;
function withoutFrame(row: string) {
  return row.replace(frameSuffix, "");
}

function fieldValue(row: string, nativeLayout: boolean) {
  const body = nativeLayout ? withoutFrame(row) : row;
  const parts = nativeLayout ? body.split(" Secondary Actions: ") : [body];
  if (parts.length > 2 || parts[1] === "" || (nativeLayout && body.includes(" Frame: "))) return;
  const value = parts[0];
  if ((nativeLayout && !value) || /, \w+: /.test(value)) return;
  return { value, suffix: row.slice(value.length) };
}

function matchesAppearance(rows: Map<string, string>, expected: string, nativeLayout: boolean) {
  const label = nativeLayout ? withoutFrame(expected) : expected;
  return [...rows.values()].filter(row => (nativeLayout ? withoutFrame(row) : row) === label);
}

export function prepareVerifiedStep(name: string, args: Record<string, any>, before: string, platform: string): Plan | undefined {
  const nativeLayout = platform === "win32" || platform === "linux";
  const spec = args.verify_after;
  const sameField = name === "set_value";
  if (!spec || typeof spec !== "object" || Array.isArray(spec)
    || Object.keys(spec).some(key => !["target", "timeout_ms", ...(sameField ? [] : ["appears"])].includes(key))
    || !literal(spec.target) || (spec.timeout_ms !== undefined
      && (!Number.isInteger(spec.timeout_ms) || spec.timeout_ms < 100 || spec.timeout_ms > 3000))) return;
  const allowed = ["app", "observation_id", "element_index", "background", "verify_after",
    ...(sameField ? ["value"] : ["mouse_button", "click_count"])];
  const index = args.element_index;
  if (Object.keys(args).some(key => !allowed.includes(key)) || typeof index !== "string" || !/^\d+$/.test(index)
    || (args.background !== undefined && args.background !== true)) return;
  const initial = tree(before);
  const target = initial?.rows.get(index);
  if (!target) return;
  let expected: string;
  if (sameField) {
    const parts = target.split(" Value: ");
    if (parts.length !== 2 || (nativeLayout ? parts[0].trimEnd() : parts[0]) !== spec.target || !literal(args.value)) return;
    const original = fieldValue(parts[1], nativeLayout);
    if (!original || original.value === args.value
      || (nativeLayout && / (?:Frame|Secondary Actions|Value): /.test(args.value))) return;
    expected = parts[0] + " Value: " + args.value + original.suffix;
  } else {
    if (name !== "click" || (spec.target !== target && !(nativeLayout && withoutFrame(target) === spec.target))
      || !literal(spec.appears)
      || (args.mouse_button !== undefined && args.mouse_button !== "left")
      || (args.click_count !== undefined && args.click_count !== 1)
      || matchesAppearance(initial.rows, spec.appears, nativeLayout).length) return;
    expected = spec.appears;
  }
  return { window: initial.window, index, target, expected, sameField, nativeLayout, budget: spec.timeout_ms ?? 1200 };
}

// macOS 预检允许部分无关行变化，仍须防止预期文字在派发前已出现。
export function stillPending(plan: Plan, before: string) {
  const current = tree(before);
  return current?.window === plan.window && current.rows.get(plan.index) === plan.target
    && (plan.sameField || !matchesAppearance(current.rows, plan.expected, plan.nativeLayout).length);
}

type Reason = "dispatch_unknown" | "interrupted" | "timeout" | "changed" | "ambiguous" | "read_error" | "matched";
const reasons: Record<Reason, string> = {
  dispatch_unknown: "动作可能已发送，未收到可靠回执", interrupted: "任务停止或锁屏", timeout: "读回超时",
  changed: "窗口、进程或控件树无法核对", ambiguous: "匹配不唯一", read_error: "读取失败", matched: "已确认预期控件变化",
};

export function stepReceipt(reason: Reason, reads = 0, elapsed = 0) {
  const ok = reason === "matched";
  const status = ok ? "verified" : reason === "dispatch_unknown" ? "dispatch_unknown" : "unverified";
  const verification = { status, reason, reads, elapsed_ms: Math.round(elapsed) };
  const message = ok ? "仅确认窗口状态，不代表后台业务已完成。" : "结果未确认，先重新观察，禁止自动重放此动作。";
  return { ok, verification, images: [],
    result: JSON.stringify(verification) + "\n" + (status === "dispatch_unknown" ? "" : "动作已发送。") + reasons[reason] + "。" + message };
}

// 动作已经发出。此函数仅持有读取能力，不重试输入，不签发观察编号，不透传新窗口内容。
export async function readBackStep(plan: Plan, read: (remaining: number) => Promise<{ text: string, isError?: boolean }>,
  stopped: () => boolean, signal?: AbortSignal) {
  const started = performance.now();
  let reads = 0;
  const remaining = () => Math.floor(plan.budget - (performance.now() - started));
  const finish = (reason: Reason) => stepReceipt(reason, reads, performance.now() - started);
  try {
    while (reads < 8) {
      if (stopped()) return finish("interrupted");
      const timeout = remaining();
      if (timeout <= 0) break;
      reads++;
      const state = await read(timeout);
      if (stopped()) return finish("interrupted");
      if (remaining() <= 0) break;
      if (state.isError) return finish("read_error");
      const current = tree(state.text);
      if (!current || current.window !== plan.window) return finish("changed");
      if (plan.sameField) {
        const field = current.rows.get(plan.index);
        if (field === plan.expected) return finish("matched");
        if (field !== plan.target) return finish("changed");
      } else {
        const matches = matchesAppearance(current.rows, plan.expected, plan.nativeLayout);
        if (matches.length > 1) return finish("ambiguous");
        if (matches.length === 1) {
          if (plan.nativeLayout && withoutFrame(plan.expected) !== plan.expected && matches[0] !== plan.expected) return finish("changed");
          return finish("matched");
        }
      }
      if (reads < 8) await delay(Math.min(remaining(), 100 * reads), undefined, { signal });
    }
    return finish("timeout");
  } catch {
    return finish(stopped() ? "interrupted" : remaining() <= 0 ? "timeout" : "read_error");
  }
}
