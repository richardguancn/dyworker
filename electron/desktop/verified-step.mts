import { setTimeout as delay } from "node:timers/promises";
import { bareModelName } from "../agent/model-discovery.mts";
import { computerUseAction, computerUseWindowHeader } from "../computer-use.mts";
import { isOfficialDeepSeekFlash } from "../deepseek-flash.ts";

export function supportsVerifiedStepModel(settings: any) {
  return isOfficialDeepSeekFlash(String(settings?.endpoint ?? ""), bareModelName(settings?.model));
}

export function useVerifiedSteps(settings: any, cliEnv?: NodeJS.ProcessEnv) {
  const enabled = cliEnv ? cliEnv.DYWORKER_CUA_VERIFIED_STEPS === "1" : settings?.verifiedDesktopSteps !== false;
  return enabled && supportsVerifiedStepModel(settings);
}

// 只扩展已注册的控件动作，支持新旧两种观察契约
export function verifiedStepCapable(tools: any[], name: string) {
  const props = (action: string) => tools.find((tool) => computerUseAction(tool.function?.name) === action)
    ?.function.parameters?.properties;
  const action = props(name);
  const reader = props("get_window_state") || props("get_app_state");
  const hasTarget = Boolean(action?.element_token || action?.element_index);
  return Boolean(reader && hasTarget && (name === "click" || (name === "set_value" && action?.value)));
}

export function withVerifiedSteps(tools: any[], enabled: boolean) {
  return tools.map((tool) => {
    const fn = tool.function;
    const name = computerUseAction(fn?.name);
    if (name !== "click" && name !== "set_value") return tool;
    if (!fn.parameters?.properties || (!enabled && !fn.parameters.properties.verify_after)) return tool;
    const { verify_after, ...properties } = fn.parameters.properties;
    if (enabled && verifiedStepCapable(tools, name)) {
      const row = { type: "string", minLength: 1, maxLength: 180 };
      properties.verify_after = {
        type: "object",
        additionalProperties: false,
        description: "可选：单次后台控件动作后自动只读核对，无需另发核对请求。未确认勿重试。",
        properties: {
          target: {
            ...row,
            description: "原观察中目标控件的标识或描述文字。",
          },
          ...(name === "click"
            ? { appears: { ...row, description: "点击后预期唯一新增的控件或文本片段。" } }
            : {}),
          timeout_ms: { type: "integer", minimum: 100, maximum: 3000, description: "读回预算，默认 1200 ms。" },
        },
        required: name === "click" ? ["target", "appears"] : ["target"],
      };
    }
    return { ...tool, function: { ...fn, parameters: { ...fn.parameters, properties } } };
  });
}

export type VerifiedStepPlan = {
  windowKey: string;
  target: string;
  expected: string;
  sameField: boolean;
  budget: number;
};

const literal = (value: unknown): value is string =>
  typeof value === "string" && Boolean(value.trim()) && value.length <= 180
  && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(value);

function extractWindowIdentity(text: string): string | undefined {
  const header = computerUseWindowHeader(text);
  if (header) return header;
  const line = text.split("\n").find((row) => /^目标窗口：/.test(row));
  return line ? line.trim() : undefined;
}

const stripNodePrefix = (row: string) => row.replace(/^\s*(?:\[\d+\]|\d+)\s+/, "");
const matchesControlTarget = (row: string, target: string) =>
  stripNodePrefix(row).startsWith(target) || row.includes(`token=${target}`);

function bodyLines(text: string): string[] {
  return text.split(/\r?\n/).filter((row) => /^\s*(?:\[\d+\]|\d+)\s+/.test(row));
}

export function prepareVerifiedStep(
  name: string,
  args: Record<string, any>,
  before: string,
  _platform: string,
): VerifiedStepPlan | undefined {
  const spec = args.verify_after;
  const sameField = name === "set_value";
  if (!spec || typeof spec !== "object" || Array.isArray(spec)
    || Object.keys(spec).some((key) => !["target", "timeout_ms", ...(sameField ? [] : ["appears"])].includes(key))
    || !literal(spec.target)
    || (spec.timeout_ms !== undefined && (!Number.isInteger(spec.timeout_ms) || spec.timeout_ms < 100 || spec.timeout_ms > 3000))) {
    return;
  }
  const hasToken = typeof args.element_token === "string" && /^s[0-9a-f]{8}:[0-9]+$/.test(args.element_token);
  const hasIndex = typeof args.element_index === "string" && /^\d+$/.test(args.element_index);
  if ((!hasToken && !hasIndex) || (args.foreground === true) || (args.background === false)) return;

  if (/\[Accessibility tree truncated|控件树已截断/.test(before)) return;
  const windowKey = extractWindowIdentity(before);
  if (!windowKey) return;
  const rows = bodyLines(before);
  if (!rows.some((row) => matchesControlTarget(row, spec.target))) return;

  if (sameField) {
    if (!literal(args.value)) return;
    return {
      windowKey,
      target: spec.target,
      expected: String(args.value),
      sameField: true,
      budget: spec.timeout_ms ?? 1200,
    };
  }
  if (name !== "click" || !literal(spec.appears) || rows.some((row) => row.includes(spec.appears))) return;
  return {
    windowKey,
    target: spec.target,
    expected: spec.appears,
    sameField: false,
    budget: spec.timeout_ms ?? 1200,
  };
}

export function stillPending(plan: VerifiedStepPlan, before: string) {
  const windowKey = extractWindowIdentity(before);
  if (!windowKey || windowKey !== plan.windowKey) return false;
  const rows = bodyLines(before);
  if (!rows.some((row) => matchesControlTarget(row, plan.target))) return false;
  return plan.sameField || !rows.some((row) => row.includes(plan.expected));
}

type Reason = "dispatch_unknown" | "interrupted" | "timeout" | "changed" | "ambiguous" | "read_error" | "matched";
const reasons: Record<Reason, string> = {
  dispatch_unknown: "动作可能已发送，未收到可靠回执",
  interrupted: "任务停止或锁屏",
  timeout: "读回超时",
  changed: "窗口、进程或控件树无法核对",
  ambiguous: "匹配不唯一",
  read_error: "读取失败",
  matched: "已确认预期控件变化",
};

export function stepReceipt(reason: Reason, reads = 0, elapsed = 0) {
  const ok = reason === "matched";
  const status = ok ? "verified" : reason === "dispatch_unknown" ? "dispatch_unknown" : "unverified";
  const verification = { status, reason, reads, elapsed_ms: Math.round(elapsed) };
  const message = ok ? "仅确认窗口状态，不代表后台业务已完成。" : "结果未确认，先重新观察，禁止自动重放此动作。";
  return {
    ok,
    verification,
    images: [],
    result: `${JSON.stringify(verification)}\n${status === "dispatch_unknown" ? "" : "动作已发送。"}${reasons[reason]}。${message}`,
  };
}

export async function readBackStep(
  plan: VerifiedStepPlan,
  read: (remaining: number) => Promise<{ text: string; isError?: boolean }>,
  stopped: () => boolean,
  signal?: AbortSignal,
) {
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
      const currentKey = extractWindowIdentity(state.text);
      if (!currentKey || currentKey !== plan.windowKey) return finish("changed");
      const rows = bodyLines(state.text);
      if (plan.sameField) {
        const targetRows = rows.filter((row) => matchesControlTarget(row, plan.target));
        if (targetRows.length !== 1) return finish("changed");
        if (targetRows.some((row) => row.includes(`Value: ${plan.expected}`))) return finish("matched");
      } else {
        const matched = rows.filter((row) => row.includes(plan.expected));
        if (matched.length > 1) return finish("ambiguous");
        if (matched.length === 1) return finish("matched");
      }
      if (reads < 8) await delay(Math.min(remaining(), 100 * reads), undefined, { signal });
    }
    return finish("timeout");
  } catch {
    return finish(stopped() ? "interrupted" : remaining() <= 0 ? "timeout" : "read_error");
  }
}
