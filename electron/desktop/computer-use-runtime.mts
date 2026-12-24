import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import {
  COMPUTER_USE_TOOL_PREFIX,
  checkMacOSPermissions,
  computerUseAction,
  computerUseKeyReceipt,
  createEmbeddedCuaDriverClient,
  type ComputerUseClient,
  type ComputerUseServerConfig,
} from "../computer-use.mts";
import { verifiedStepCapable, prepareVerifiedStep, readBackStep, stepReceipt, stillPending, type VerifiedStepPlan } from "./verified-step.mts";
import {
  captureFrameFromClient,
  dispatchHumanInputToClient,
  type DesktopCursorActionKind,
  type IsolatedCursorState,
  type IsolatedFrameResult,
  type IsolatedHumanInputEvent,
  type IsolatedSessionSnapshot,
} from "./remote-isolated-bridge.mts";

export type {
  DesktopCursorActionKind,
  IsolatedCursorState,
  IsolatedFrameResult,
  IsolatedHumanInputEvent,
  IsolatedSessionSnapshot,
};

export interface DesktopCursorEvent {
  sessionId: string;
  runId: string;
  isolated: boolean;
  action: DesktopCursorActionKind;
  x: number;
  y: number;
  toX?: number;
  toY?: number;
  hasScreenCoords: boolean;
  windowRelative?: boolean;
  label?: string;
  pid?: number;
  windowId?: number | string;
  screenWidth?: number;
  screenHeight?: number;
  timestamp: number;
}

export interface IsolatedSessionEvent {
  type: "created" | "app_launched" | "action" | "stopped";
  sessionKey: string;
  sessionId: string;
  runId: string;
  backend?: string;
  display?: string;
  command?: string;
  cursor?: IsolatedCursorState;
  timestamp: number;
}

export type ComputerUseClientFactory = (server: ComputerUseServerConfig) => ComputerUseClient;

export interface IsolatedDesktopSession {
  id: string;
  display: string;
  backend?: string;
  client: ComputerUseClient;
  launchApp(command: string, args?: string[], options?: { cwd?: string; env?: Record<string, string>; signal?: AbortSignal }): Promise<{ ok: boolean; pid?: number; message: string }>;
  captureFrame?(options?: { maxDimension?: number }): Promise<IsolatedFrameResult>;
  sendHumanInput?(input: IsolatedHumanInputEvent): Promise<{ ok: boolean; message?: string }>;
  close(): Promise<void>;
}

export interface IsolatedDesktopProvider {
  isAvailable(): Promise<{ ok: boolean; reason?: string; backend?: string }>;
  getOrCreateSession(sessionKey: string): Promise<IsolatedDesktopSession>;
  stopSession(sessionKey: string): Promise<void>;
  stopAll(): Promise<void>;
}

const READ_ONLY_TOOLS = new Set([
  "list_apps",
  "list_windows",
  "get_window_state",
  "verify_state",
  "check_permissions",
]);

const ACTION_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "scroll",
  "type_text",
  "press_key",
  "hotkey",
  "set_value",
  "invoke_menu",
]);

const DELIVERY_MODE_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "scroll",
  "type_text",
  "press_key",
  "hotkey",
  "invoke_menu",
]);

const SCOPE_WINDOW_TOOLS = new Set([
  "click",
  "drag",
  "scroll",
  "type_text",
  "press_key",
  "hotkey",
]);

const COORDINATE_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "scroll",
]);

const KEY_INPUT_TOOLS = new Set(["type_text", "press_key", "hotkey"]);

const ISOLATED_EXTRA_TOOLS = new Set(["launch_isolated_app", "get_isolated_desktop_state"]);

const FOREGROUND_BLOCK_MSG = "此操作可能占用系统鼠标或键盘，后台模式已阻止。请优先使用控件 element_token、set_value 或 invoke_menu；网页任务请使用 browser__*；Linux 下也可使用隔离桌面模式。不要改用系统命令模拟键鼠。";
const RESERVED_HOTKEY_MSG = "后台操作禁止使用系统剪贴板或切换应用快捷键（如 Cmd/Ctrl+C/V/X、Alt+Tab、Win 等）。请改用 set_value 或直接按控件操作。";

const TOOL_DESCRIPTIONS: Record<string, string> = {
  list_apps: "列出本机正在运行的应用及 pid、active 状态（只读）。",
  list_windows: "列出指定应用或当前桌面的窗口清单，获取精确 pid 与 window_id（只读）。",
  get_window_state: "读取指定后台窗口的控件树（含 element_token）并生成观察编号；按需截图。",
  verify_state: "轮询核对目标窗口与控件是否满足预期条件（只读）。",
  check_permissions: "查询当前本机操控权限与驱动运行状态（只读）。",
  click: "在后台点击指定窗口中的控件（element_token）或窗口截图坐标（x, y）。",
  double_click: "在后台双击指定窗口中的控件（element_token）或窗口截图坐标（x, y）。",
  right_click: "在后台右键点击指定窗口中的控件（element_token）或窗口截图坐标（x, y）。",
  drag: "在后台沿窗口截图坐标从起点拖拽到终点（from_x/y -> to_x/y）。",
  scroll: "在后台滚动指定窗口内的区域或控件。",
  type_text: "在后台向指定窗口或焦点控件输入文字。",
  press_key: "在后台向指定窗口发送单个按键（不支持系统切换/剪贴板组合键）。",
  hotkey: "在后台向指定窗口发送非系统级组合键（禁止剪贴板与切窗热键）。",
  set_value: "通过无障碍接口直接写入可编辑控件的值，无需模拟键鼠。",
  invoke_menu: "直接通过无障碍接口在后台触发应用菜单项路径（不弹窗、不抢焦点）。",
  launch_isolated_app: "在独立桌面中启动应用，操作前请核对窗口。",
  get_isolated_desktop_state: "读取隔离桌面当前完整画面与窗口状态（只读）。",
};

const PARAM_DESCRIPTIONS: Record<string, string> = {
  pid: "目标应用进程号 PID（整数）。",
  window_id: "目标窗口编号（来自 list_windows）。",
  element_token: "最新观察中控件的唯一令牌，格式如 s0000002a:11。",
  x: "相对目标窗口截图左上角的横向像素坐标。",
  y: "相对目标窗口截图左上角的纵向像素坐标。",
  from_x: "拖拽起点横向像素坐标。",
  from_y: "拖拽起点纵向像素坐标。",
  to_x: "拖拽终点横向像素坐标。",
  to_y: "拖拽终点纵向像素坐标。",
  button: "鼠标按键：left、right 或 middle。",
  count: "点击次数。",
  direction: "滚动方向：up、down、left 或 right。",
  by: "滚动步长单位：line 或 page。",
  amount: "滚动次数或幅度。",
  text: "要输入的文字内容。",
  key: "按键名（如 Return、Tab、Escape）。",
  keys: "组合键数组（如 [\"cmd\", \"a\"]，禁止剪贴板及系统切窗热键）。",
  modifiers: "附加修饰键列表。",
  modifier: "点击/拖拽时按住的修饰键列表。",
  value: "要写入控件的新字符串值。",
  path: "菜单层级标签数组（如 [\"文件\", \"保存\"]）。",
  query: "不区分大小写的控件文本过滤词，多个可用 | 分隔。",
  include_accessibility_tree: "是否读取无障碍控件树，默认 true。",
  include_screenshot: "是否截取目标窗口图像，默认 true。",
  max_elements: "控件树最大节点数（默认 250）。",
  max_depth: "控件树最大遍历深度（默认 25）。",
  since: "传入上次 snapshot_id，仅读取自该次以来的增量变化。",
  expect: "需要满足的窗口或控件断言数组。",
  timeout_ms: "等待超时的毫秒预算。",
  stable_samples: "连续满足断言的采样次数。",
};

const HIDDEN_NATIVE_PARAMS = new Set([
  "scope",
  "target",
  "session",
  "capture_mode",
  "delivery_mode",
  "display_only",
  "from_zoom",
  "debug_image_out",
  "post_action_wait",
  "screenshot_out_file",
  "screenshot_format",
  "screenshot_quality",
  "max_image_dimension",
  "max_dimension",
  "locked_input",
  "literal",
  "ui_tree_revision",
  "capture_id",
  "prompt",
  "probe_direct_capture",
]);

const OBSERVATION_ID_PROP = {
  type: "string",
  description: "最近一次 get_window_state 返回的观察编号。每次变更后须重新读取。",
};

const TARGET_DESKTOP_PROP = {
  type: "string",
  enum: ["host", "isolated"],
  description: "目标桌面上下文：host 为当前桌面后台（默认），isolated 为独立桌面。",
};

const failure = (result: string) => ({ ok: false, result, images: [] as any[] });
const preflightFailure = (result: string) => ({ ok: false, preflightFailed: true, result, images: [] as any[] });

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function parseWindowId(value: unknown): number | string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const num = Number(value.trim());
    return Number.isSafeInteger(num) ? num : value.trim();
  }
  return undefined;
}

function isFocusAction(action: unknown): boolean {
  const normalized = String(action ?? "").replace(/[\s_-]/g, "").toLowerCase();
  return /^(?:ax)?(?:raise|activate|focus|setfocus|grabfocus|setforegroundwindow|makemain|makekey|copy|cut|paste)$/.test(normalized);
}

function isReservedShortcutKey(rawKey: unknown, extraModifiers?: unknown): boolean {
  const parts = String(rawKey ?? "")
    .toLowerCase()
    .split(/[+\s-]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (Array.isArray(extraModifiers)) {
    for (const m of extraModifiers) parts.push(String(m).toLowerCase().trim());
  }
  const has = (...keys: string[]) => keys.some((k) => parts.includes(k));
  const hasMod = has("ctrl", "control", "cmd", "command", "meta", "super", "win");
  const hasCmdOrMeta = has("cmd", "command", "meta", "super", "win");
  return (
    (hasMod && has("c", "x", "v", "insert", "ins", "space", "escape", "esc"))
    || (has("shift") && has("insert", "ins", "delete", "del"))
    || (has("alt", "option", "cmd", "command", "meta", "super", "win") && has("tab"))
    || (has("alt", "option") && has("f4", "space", "esc", "escape"))
    || (has("ctrl", "control") && has("alt", "option") && has("del", "delete"))
    || (hasCmdOrMeta && has("h", "q"))
    || (hasCmdOrMeta && has("shift") && has("3", "4", "5"))
    || has("win", "super")
  );
}

function isReservedKeyInput(name: string, args: Record<string, any>): boolean {
  if (name === "press_key") return isReservedShortcutKey(args.key, args.modifiers);
  if (name === "hotkey") {
    const keys = Array.isArray(args.keys) ? args.keys : [];
    return isReservedShortcutKey(keys.join("+"));
  }
  if (Array.isArray(args.modifier) && args.modifier.some((m: unknown) => ["win", "super"].includes(String(m).toLowerCase()))) {
    return true;
  }
  return false;
}

function pointsOfAction(name: string, args: Record<string, any>): [number, number][] | undefined {
  if (name === "drag") {
    return [
      [Number(args.from_x), Number(args.from_y)],
      [Number(args.to_x), Number(args.to_y)],
    ];
  }
  if ((COORDINATE_TOOLS.has(name) || name === "type_text" || name === "press_key" || name === "hotkey")
    && args.x !== undefined && args.y !== undefined) {
    return [[Number(args.x), Number(args.y)]];
  }
  return undefined;
}

function buildModelToolDefinition(
  nativeTool: { name: string; description?: string; inputSchema?: any },
  {
    allowSharedInput,
    isolatedAvailable,
  }: { allowSharedInput: boolean; isolatedAvailable: boolean },
) {
  const schema = nativeTool.inputSchema || {};
  const nativeProps = schema.properties || {};
  const properties: Record<string, any> = {};

  for (const [field, prop] of Object.entries(nativeProps)) {
    if (HIDDEN_NATIVE_PARAMS.has(field)) continue;
    const desc = PARAM_DESCRIPTIONS[field];
    properties[field] = desc && prop && typeof prop === "object"
      ? { ...prop, description: desc }
      : prop;
  }

  const isAction = ACTION_TOOLS.has(nativeTool.name);
  const needsObs = isAction || nativeTool.name === "verify_state";
  if (needsObs) {
    properties.observation_id = OBSERVATION_ID_PROP;
  }
  if (allowSharedInput && DELIVERY_MODE_TOOLS.has(nativeTool.name)) {
    properties.foreground = {
      type: "boolean",
      description: "默认后台操作（false）。仅在用户明确授权共享桌面鼠键且背景投递受限时才可传 true。",
    };
  }
  if (isolatedAvailable && (["list_apps", "list_windows", "get_window_state"].includes(nativeTool.name) || isAction || nativeTool.name === "verify_state")) {
    properties.target_desktop = TARGET_DESKTOP_PROP;
  }

  const baseRequired: string[] = Array.isArray(schema.required)
    ? schema.required.filter((req: string) => !HIDDEN_NATIVE_PARAMS.has(req))
    : [];
  if (needsObs && !baseRequired.includes("observation_id")) {
    baseRequired.push("observation_id");
  }

  const summary = TOOL_DESCRIPTIONS[nativeTool.name] || nativeTool.description || nativeTool.name;
  const suffix = isAction ? " 动作后须重新读取窗口状态核对结果。" : "";

  return {
    type: "function",
    function: {
      name: `${COMPUTER_USE_TOOL_PREFIX}${nativeTool.name}`,
      description: `【本机应用操作】${summary}${suffix}`,
      parameters: {
        type: "object",
        additionalProperties: false,
        properties,
        ...(baseRequired.length ? { required: baseRequired } : {}),
      },
    },
  };
}

/**
 * 对 DeepSeek Flash 语义观察模式：默认不截取窗口图像，仅读取无障碍结构；模型明确请求时才截图。
 */
export function withSemanticObservation(tools: any[], enabled: boolean) {
  if (!enabled) return tools;
  return tools.map((tool) => {
    const fn = tool?.function;
    const props = fn?.parameters?.properties;
    const actionName = computerUseAction(fn?.name);
    if ((actionName !== "get_window_state" && actionName !== "get_app_state") || !props?.include_screenshot) {
      return tool;
    }
    return {
      ...tool,
      function: {
        ...fn,
        description: "【本机应用操作】读取目标窗口的无障碍控件树并生成观察编号，默认不截图。",
        parameters: {
          ...fn.parameters,
          properties: {
            ...props,
            include_screenshot: {
              ...props.include_screenshot,
              default: false,
              description: "只有控件树信息不足、需要坐标点击或核对外观时才传 true；有控件令牌时省略。",
            },
          },
        },
      },
    };
  });
}

// Linux 的 list_apps 会枚举没有窗口的进程，active 字段也不能代表当前焦点。
async function linuxForegroundPid(env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  if (env.XDG_SESSION_TYPE === "wayland" || env.WAYLAND_DISPLAY) return undefined;
  const xprop = promisify(execFile);
  const options = { env, signal, timeout: 1200 };
  try {
    const root = await xprop("xprop", ["-root", "_NET_ACTIVE_WINDOW"], options);
    const id = /0x[0-9a-f]+/i.exec(root.stdout)?.[0];
    if (!id || !Number(id)) return undefined;
    const active = await xprop("xprop", ["-id", id, "_NET_WM_PID"], options);
    const pid = Number(/=\s*(\d+)/.exec(active.stdout)?.[1]);
    return isPositiveInt(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

function formatListAppsOutput(result: Awaited<ReturnType<ComputerUseClient["callTool"]>>) {
  const apps = result.structuredContent?.apps;
  if (!Array.isArray(apps)) return result.text;
  const running = apps.filter((app: any) => app && app.running !== false);
  if (!running.length) return "当前没有检测到正在运行的桌面应用。";
  return running
    .map((app: any) => {
      const flags = [
        app.running !== false ? "running" : "",
        app.active ? "active/frontmost" : "",
      ].filter(Boolean).join(", ");
      const idPart = app.bundle_id || app.bundleId ? ` (${app.bundle_id || app.bundleId})` : "";
      return `${app.name || "未知应用"}${idPart} — pid ${app.pid} [${flags}]`;
    })
    .join("\n");
}

function formatWindowStateOutput(
  result: Awaited<ReturnType<ComputerUseClient["callTool"]>>,
  observationId: string,
  {
    includeScreenshot,
    isolated,
    isolatedLabel,
  }: { includeScreenshot: boolean; isolated: boolean; isolatedLabel?: string },
) {
  const sc = result.structuredContent;
  const elements: any[] = Array.isArray(sc?.elements) ? sc.elements : [];
  const observations: any[] = Array.isArray(sc?.observations) ? sc.observations : [];
  const snapshotId = typeof sc?.snapshot_id === "string" ? sc.snapshot_id : "";
  const tokenByIndex = new Map<string, string>();
  for (const el of elements) {
    const idx = el?.element_index ?? el?.elementIndex;
    const tok = el?.element_token || el?.elementToken;
    if (idx != null && tok) tokenByIndex.set(String(idx), String(tok));
  }

  const hasDiff = typeof sc?.tree_diff === "string" && Boolean(sc.tree_diff.trim());
  const hasMarkdown = typeof sc?.tree_markdown === "string" && Boolean(sc.tree_markdown.trim());
  const hasTree = Boolean(hasDiff || hasMarkdown || elements.length || observations.length || result.text.trim());

  const headerLines = [
    `观察编号：${observationId}`,
    isolated ? `当前上下文：${isolatedLabel || "Linux 独立隔离桌面（Xvfb）"}` : "",
    sc?.pid != null && sc?.window_id != null
      ? `目标窗口：pid=${sc.pid} window_id=${sc.window_id}${sc.app_name ? ` (${sc.app_name})` : ""}${sc.window_title ? ` "${sc.window_title}"` : ""}`
      : "",
    snapshotId ? `快照编号（snapshot_id）：${snapshotId}` : "",
    sc?.ui_tree_revision != null ? `树版本号：${sc.ui_tree_revision}` : "",
    sc?.since_status ? `增量状态：${sc.since_status}` : "",
  ].filter(Boolean);

  const annotateMarkdownTokens = (md: string) =>
    md
      .split(/\r?\n/)
      .map((line) => {
        if (/\btoken=s[0-9a-f]{8}:[0-9]+/i.test(line)) return line;
        const m = /^(\s*(?:[+~-]\s+)?)\[(\d+)\]\s/.exec(line);
        if (!m) return line;
        const tok = tokenByIndex.get(m[2]) || (snapshotId ? `${snapshotId}:${m[2]}` : "");
        return tok ? `${line} token=${tok}` : line;
      })
      .join("\n");

  let body = "";
  if (hasDiff) {
    body = annotateMarkdownTokens(sc.tree_diff.trim());
  } else if (hasMarkdown) {
    body = annotateMarkdownTokens(sc.tree_markdown.trim());
  } else if (elements.length || observations.length) {
    const elLines = elements.map((el: any) => {
      const token = el.element_token || el.elementToken || "";
      const label = el.label ? ` "${el.label}"` : "";
      const val = el.value !== undefined && el.value !== "" ? ` Value: ${el.value}` : "";
      const disabled = el.enabled === false ? " (disabled)" : "";
      return `${"  ".repeat(Math.min(12, el.depth || 0))}[${el.element_index ?? el.elementIndex ?? "?"}] ${el.role}${disabled}${label}${val}${token ? ` token=${token}` : ""}`;
    });
    const obsLines = observations.map((obs: any) => {
      const label = obs.label ? ` "${obs.label}"` : "";
      const val = obs.value !== undefined && obs.value !== "" ? ` Value: ${obs.value}` : "";
      return `${"  ".repeat(Math.min(12, obs.depth || 0))}(只读文本) ${obs.role}${label}${val}`;
    });
    body = [...elLines, ...obsLines].join("\n");
  } else {
    body = result.text.trim();
  }

  const notes: string[] = [];
  if (sc?.truncated) {
    notes.push(sc.truncation_hint || "控件树已截断，可传更大 max_elements 或使用 query 过滤关键字。");
  }
  if (!hasTree || (elements.length === 0 && !hasMarkdown && !hasDiff)) {
    notes.push(
      isolated
        ? "当前隔离窗口未暴露内部无障碍控件，请通过 get_window_state(include_screenshot=true) 截图坐标操作。"
        : "当前窗口未暴露可操作无障碍控件；网页任务请优先使用 browser__*。如需坐标操作请确保截图已开启且目标支持后台投递。",
    );
  }
  if (!includeScreenshot) {
    notes.push("本次观察未附带截图（仅控件树）；若需坐标操作请重新读取并传 include_screenshot=true。");
  }

  return [...headerLines, body, ...notes].filter(Boolean).join("\n");
}

function mapActionFailure(result: Awaited<ReturnType<ComputerUseClient["callTool"]>>): string {
  const code = result.errorCode || result.structuredContent?.error?.code || "";
  const raw = result.text || result.structuredContent?.error?.hint || "操作未能执行。";
  if (code === "background_unavailable" || /background_unavailable/i.test(raw)) {
    return `当前控件或应用不支持后台无感操作（已阻止，未移动系统鼠标也未抢占焦点）：${raw}\n建议：改用控件 element_token、set_value 设值或 invoke_menu 菜单触发；网页请用 browser__*。不要改用系统命令或脚本模拟键鼠。`;
  }
  if (code === "stale_revision" || /stale_revision/i.test(raw)) {
    return "窗口状态已发生变化（界面修订号过期），请重新调用 get_window_state 获取最新观察后再试。";
  }
  return raw;
}

function parseRunningPidStatus(
  listAppsRes: Awaited<ReturnType<ComputerUseClient["callTool"]>>,
  pid: number,
): { found: boolean; running: boolean; active: boolean } {
  const apps = listAppsRes.structuredContent?.apps;
  if (Array.isArray(apps)) {
    const matched = apps.find((item: any) => Number(item?.pid) === pid);
    if (!matched) return { found: false, running: false, active: false };
    return {
      found: true,
      running: matched.running !== false,
      active: matched.active === true,
    };
  }
  // 兼容旧版或测试文本夹具格式
  const line = String(listAppsRes.text || "")
    .split(/\r?\n/)
    .find((row) => new RegExp(`(?:pid\\s+${pid}\\b|—\\s+${pid}\\s+\\[)`).test(row));
  if (!line) return { found: false, running: false, active: false };
  return {
    found: true,
    running: /\brunning\b/i.test(line),
    active: /\b(?:active|frontmost)\b/i.test(line),
  };
}

function pngDimensions(base64: string): { width: number; height: number } | undefined {
  try {
    const buf = Buffer.from(base64, "base64");
    if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
  } catch { /* ignore */ }
  return undefined;
}

function mapActionKind(name: string, args: Record<string, any>): DesktopCursorActionKind | undefined {
  if (name === "double_click") return "double_click";
  if (name === "click") return args.button === "right" ? "right_click" : "click";
  if (name === "move_cursor") return "move";
  if (name === "drag") return "drag";
  if (name === "scroll") return "scroll";
  if (name === "type_text" || name === "set_value") return "type";
  if (name === "hotkey") return "hotkey";
  return undefined;
}

function parseWindowBounds(sc: any): { x: number; y: number; width: number; height: number } | undefined {
  const b = sc?.window_bounds || sc?.windowBounds || sc?.bounds;
  if (!b || typeof b !== "object") return undefined;
  const x = Number(b.x);
  const y = Number(b.y);
  const width = Number(b.width);
  const height = Number(b.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

function resolveCursorEvent(
  name: string,
  args: Record<string, any>,
  obs: {
    pid: number;
    windowId: number | string;
    isolated: boolean;
    windowBounds?: { x: number; y: number; width: number; height: number };
    screenshotScale?: number;
    elements: Map<string, { label?: string; role?: string; index?: string; value?: string; frame?: { x: number; y: number; w: number; h: number } }>;
  },
  ctx: { sessionId: string; runId: string },
): DesktopCursorEvent | undefined {
  const action = mapActionKind(name, args);
  if (!action) return undefined;
  const scale = obs.screenshotScale && obs.screenshotScale > 0 ? obs.screenshotScale : 1;
  const bounds = obs.windowBounds;
  let x: number | undefined;
  let y: number | undefined;
  let toX: number | undefined;
  let toY: number | undefined;
  let hasScreenCoords = Boolean(bounds);
  let label: string | undefined;

  const toScreenFromLocal = (lx: number, ly: number) => {
    const scaledX = lx / scale;
    const scaledY = ly / scale;
    return bounds
      ? { gx: Math.round(bounds.x + scaledX), gy: Math.round(bounds.y + scaledY) }
      : { gx: Math.round(scaledX), gy: Math.round(scaledY) };
  };

  if (action === "drag" && typeof args.from_x === "number" && typeof args.from_y === "number") {
    const p1 = toScreenFromLocal(args.from_x, args.from_y);
    x = p1.gx;
    y = p1.gy;
    if (typeof args.to_x === "number" && typeof args.to_y === "number") {
      const p2 = toScreenFromLocal(args.to_x, args.to_y);
      toX = p2.gx;
      toY = p2.gy;
    }
  } else if (typeof args.x === "number" && typeof args.y === "number") {
    const pt = toScreenFromLocal(args.x, args.y);
    x = pt.gx;
    y = pt.gy;
  } else if (typeof args.element_token === "string" && args.element_token) {
    const el = obs.elements.get(args.element_token);
    label = el?.label || el?.role;
    const frame = el?.frame;
    if (frame && [frame.x, frame.y, frame.w, frame.h].every(Number.isFinite)) {
      const cx = frame.x + frame.w / 2;
      const cy = frame.y + frame.h / 2;
      if (bounds) {
        const insideScreenBounds = cx >= bounds.x && cx <= bounds.x + bounds.width && cy >= bounds.y && cy <= bounds.y + bounds.height;
        x = Math.round(insideScreenBounds ? cx : bounds.x + cx);
        y = Math.round(insideScreenBounds ? cy : bounds.y + cy);
        hasScreenCoords = true;
      } else {
        x = Math.round(cx);
        y = Math.round(cy);
        hasScreenCoords = true;
      }
    } else if (bounds) {
      x = Math.round(bounds.x + bounds.width / 2);
      y = Math.round(bounds.y + bounds.height / 2);
      hasScreenCoords = true;
    }
  } else if (bounds) {
    x = Math.round(bounds.x + bounds.width / 2);
    y = Math.round(bounds.y + bounds.height / 2);
    hasScreenCoords = true;
  }

  if (x === undefined || y === undefined) return undefined;
  return {
    sessionId: ctx.sessionId,
    runId: ctx.runId,
    isolated: obs.isolated,
    action,
    x,
    y,
    ...(toX !== undefined && toY !== undefined ? { toX, toY } : {}),
    hasScreenCoords,
    label,
    pid: obs.pid,
    windowId: obs.windowId,
    timestamp: Date.now(),
  };
}

export function createComputerUseRuntime(
  server: ComputerUseServerConfig | null,
  newClient?: ComputerUseClientFactory,
  deps: {
    isScreenLocked?: () => boolean;
    isolatedProvider?: IsolatedDesktopProvider;
    /** 由宿主提供前台状态时优先使用。 */
    checkActiveForeground?: (ctx: { platform: string; pid: number; signal?: AbortSignal }) => Promise<boolean>;
    onCursorEvent?: (event: DesktopCursorEvent) => void;
    onIsolatedSessionEvent?: (event: IsolatedSessionEvent) => void;
  } = {},
) {
  const allowSharedInput = Boolean(server?.env?.DYWORKER_CUA_ALLOW_SHARED_INPUT === "1");
  const clientFactory: ComputerUseClientFactory = newClient ?? ((cfg) => createEmbeddedCuaDriverClient(cfg));
  const isScreenLocked = typeof deps.isScreenLocked === "function" ? deps.isScreenLocked : () => false;
  const isolatedProvider = deps.isolatedProvider;

  type Observation = {
    id: string;
    pid: number;
    windowId: number | string;
    snapshotId?: string;
    uiTreeRevision?: number;
    hasScreenshot: boolean;
    imageSize?: { width: number; height: number };
    windowBounds?: { x: number; y: number; width: number; height: number };
    screenshotScale?: number;
    isolated: boolean;
    text: string;
    elements: Map<string, { label?: string; role?: string; index?: string; value?: string; frame?: { x: number; y: number; w: number; h: number } }>;
    rawArgs: Record<string, any>;
  };

  type Run = {
    client?: ComputerUseClient;
    connected?: Promise<void>;
    closed: boolean;
    closing?: Promise<void>;
    observation?: Observation;
  };

  type IsolatedMeta = {
    sessionKey: string;
    sessionId: string;
    runId: string;
    session: IsolatedDesktopSession;
    backend: string;
    launchedApps: string[];
    lastCursor?: IsolatedCursorState;
    updatedAt: number;
  };

  const runs = new Map<string, Run>();
  const isolatedMeta = new Map<string, IsolatedMeta>();
  let catalogPromise: Promise<any[]> | undefined;
  let isolatedProbePromise: Promise<{ ok: boolean; reason?: string; backend?: string }> | undefined;
  // 同桌面操作按物理桌面串行排队，避免并发状态踩踏
  let desktopQueue = Promise.resolve();
  let disposed = false;

  const scopeKey = (sessionId: string, runId: string) => JSON.stringify([sessionId, runId]);

  async function probeIsolatedBackend(): Promise<{ ok: boolean; reason?: string; backend?: string }> {
    if (!isolatedProvider || !server) {
      return { ok: false, reason: "当前环境未配置隔离桌面后端。" };
    }
    isolatedProbePromise ??= isolatedProvider
      .isAvailable()
      .catch((err: any) => ({ ok: false, reason: err?.message || String(err) }));
    return isolatedProbePromise;
  }

  async function isIsolatedAvailable(): Promise<boolean> {
    const probe = await probeIsolatedBackend();
    return Boolean(probe.ok);
  }

  function registerIsolatedSession(sessionKey: string, sessionId: string, runId: string, session: IsolatedDesktopSession, backendHint?: string): IsolatedMeta {
    const existing = isolatedMeta.get(sessionKey);
    if (existing) {
      existing.session = session;
      existing.updatedAt = Date.now();
      return existing;
    }
    const created: IsolatedMeta = {
      sessionKey,
      sessionId,
      runId,
      session,
      backend: session.backend || backendHint || "isolated-desktop",
      launchedApps: [],
      updatedAt: Date.now(),
    };
    isolatedMeta.set(sessionKey, created);
    deps.onIsolatedSessionEvent?.({
      type: "created",
      sessionKey,
      sessionId,
      runId,
      backend: created.backend,
      display: session.display,
      timestamp: created.updatedAt,
    });
    return created;
  }

  async function definitions() {
    if (!server || disposed) return [];
    catalogPromise ??= (async () => {
      const probeResult = await probeIsolatedBackend();
      const isolatedAvailable = Boolean(probeResult.ok);
      const isolatedDescSuffix = server.platform === "linux"
        ? "Linux 独立隔离桌面（Xvfb）"
        : `独立隔离桌面（${probeResult.backend || server.platform}）`;
      const probe = clientFactory(server);
      try {
        await probe.connect();
        const nativeTools = (probe.tools || []).filter(
          (tool) => READ_ONLY_TOOLS.has(tool.name) || ACTION_TOOLS.has(tool.name),
        );
        const defs = nativeTools.map((tool) =>
          buildModelToolDefinition(tool, { allowSharedInput, isolatedAvailable }),
        );
        if (isolatedAvailable) {
          defs.push(
            {
              type: "function",
              function: {
                name: `${COMPUTER_USE_TOOL_PREFIX}launch_isolated_app`,
                description: `【本机应用操作】在 ${isolatedDescSuffix} 中启动应用，操作前须核对目标窗口。`,
                parameters: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    command: { type: "string", description: "要启动的应用可执行命令或路径，如 firefox、wps、libreoffice。" },
                    args: { type: "array", items: { type: "string" }, description: "可选命令行参数列表。" },
                    cwd: { type: "string", description: "可选工作目录路径。" },
                  },
                  required: ["command"],
                },
              },
            },
            {
              type: "function",
              function: {
                name: `${COMPUTER_USE_TOOL_PREFIX}get_isolated_desktop_state`,
                description: `【本机应用操作】查看 ${isolatedDescSuffix} 的当前画面截图和窗口情况（只读）。`,
                parameters: {
                  type: "object",
                  additionalProperties: false,
                  properties: {},
                },
              },
            },
          );
        }
        return defs;
      } finally {
        await probe.close().catch(() => {});
      }
    })().catch((error) => {
      catalogPromise = undefined;
      console.warn(`[computer-use] 无法读取本机操作工具：${error?.message || String(error)}`);
      return [];
    });
    return catalogPromise;
  }

  async function closeRun(run: Run) {
    run.closed = true;
    if (run.client) {
      run.closing ??= run.client.close();
      await run.closing.catch(() => {});
    }
  }

  async function stopRun(sessionId: string, runId: string) {
    const key = scopeKey(sessionId, runId);
    const run = runs.get(key);
    if (run) {
      await closeRun(run);
      if (runs.get(key) === run) runs.delete(key);
    }
    const meta = isolatedMeta.get(key);
    isolatedMeta.delete(key);
    if (isolatedProvider) {
      await isolatedProvider.stopSession(key).catch(() => {});
    }
    if (meta) {
      deps.onIsolatedSessionEvent?.({
        type: "stopped",
        sessionKey: key,
        sessionId: meta.sessionId,
        runId: meta.runId,
        backend: meta.backend,
        display: meta.session.display,
        timestamp: Date.now(),
      });
    }
  }

  async function stopAll() {
    disposed = true;
    const metas = [...isolatedMeta.values()];
    isolatedMeta.clear();
    await Promise.all([
      ...[...runs.values()].map(closeRun),
      isolatedProvider?.stopAll().catch(() => {}) ?? Promise.resolve(),
    ]);
    runs.clear();
    for (const meta of metas) {
      deps.onIsolatedSessionEvent?.({
        type: "stopped",
        sessionKey: meta.sessionKey,
        sessionId: meta.sessionId,
        runId: meta.runId,
        backend: meta.backend,
        display: meta.session.display,
        timestamp: Date.now(),
      });
    }
  }

  function preflightGuard(
    name: string,
    args: Record<string, any>,
    {
      isolated,
      visionEnabled,
    }: { isolated: boolean; visionEnabled: boolean },
  ): string | undefined {
    if (!READ_ONLY_TOOLS.has(name) && !ACTION_TOOLS.has(name) && !ISOLATED_EXTRA_TOOLS.has(name)) {
      return `未开放本机操作工具：${name}`;
    }
    if (args.scope === "desktop" || args.target?.kind === "desktop") {
      return FOREGROUND_BLOCK_MSG;
    }
    const wantsForeground = args.delivery_mode === "foreground" || args.background === false || args.foreground === true;
    if (!isolated && wantsForeground && !allowSharedInput) {
      return FOREGROUND_BLOCK_MSG;
    }
    if (name === "click" && isFocusAction(args.action)) {
      return "禁止调用抢占输入焦点或触发剪贴板的动作，请选择具体按钮或使用 set_value。";
    }
    if (ACTION_TOOLS.has(name) && isReservedKeyInput(name, args)) {
      return RESERVED_HOTKEY_MSG;
    }
    if (name === "get_isolated_desktop_state" && !visionEnabled) {
      return "当前模型不支持图片识别，无法读取隔离桌面截图。";
    }
    return undefined;
  }

  async function call(
    fullName: string,
    args: Record<string, any> = {},
    {
      sessionId = "",
      runId = "",
      signal,
      review = false,
      reviewAction,
      interfaceImagesSupported = true,
      verifiedSteps = false,
      semanticObservation = false,
    }: {
      sessionId?: string;
      runId?: string;
      signal?: AbortSignal;
      review?: boolean;
      reviewAction?: { name: string; args: Record<string, any> };
      interfaceImagesSupported?: boolean;
      verifiedSteps?: boolean;
      semanticObservation?: boolean;
    } = {},
  ) {
    const name = computerUseAction(fullName);
    const visionEnabled = interfaceImagesSupported !== false;
    if (!server || disposed) return failure("当前系统没有可用的本机应用操作驱动。");
    if (!sessionId || !runId || signal?.aborted) return failure("本机操作需要有效的运行中任务。");

    const candidate = review && reviewAction ? reviewAction : { name, args };
    const refuse = review ? preflightFailure : failure;

    const candidateIsolated = candidate.args?.target_desktop === "isolated"
      || ISOLATED_EXTRA_TOOLS.has(candidate.name);

    const guardError = preflightGuard(candidate.name, candidate.args || {}, {
      isolated: candidateIsolated,
      visionEnabled,
    });
    if (guardError) return refuse(guardError);

    const available = await definitions();
    const toolDef = available.find((t) => t.function.name === fullName)?.function;
    if (!toolDef) return failure("当前平台未提供这项本机操作能力。");

    const verifyAfter = Object.hasOwn(candidate.args || {}, "verify_after");
    if (verifyAfter && (!verifiedSteps || !verifiedStepCapable(available, candidate.name))) {
      return preflightFailure("当前模型、设置或动作不支持 verify_after，未执行。");
    }
    if (signal?.aborted || disposed) return failure("任务已停止。");

    // 纯 macOS 权限查询
    if (name === "check_permissions" && server.platform === "darwin" && newClient === undefined) {
      return checkMacOSPermissions(server, { prompt: false }).then((res) => ({
        ok: res.ok,
        result: res.message,
        images: [],
      }));
    }

    if (!candidateIsolated && isScreenLocked()) {
      return failure("当前屏幕已锁定，原生桌面操作暂不可用。网页任务请使用 browser__*（支持锁屏运行）。");
    }

    const key = scopeKey(sessionId, runId);
    let run = runs.get(key);
    if (!run) {
      run = { closed: false };
      runs.set(key, run);
    }
    const current = run;
    const onAbort = () => {
      void closeRun(current).then(() => {
        if (runs.get(key) === current) runs.delete(key);
      });
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const operation = desktopQueue.then(async () => {
      if (current.closed || signal?.aborted || disposed) return failure("任务已停止。");

      const isolatedProbe = await probeIsolatedBackend();
      const isolatedAvailable = Boolean(isolatedProbe.ok);
      const useIsolated = candidateIsolated;
      if (useIsolated && !isolatedAvailable) {
        return failure(isolatedProbe.reason || "当前环境未启用或不支持独立隔离桌面。");
      }

      const getClient = async (): Promise<ComputerUseClient> => {
        if (useIsolated && isolatedProvider) {
          const session = await isolatedProvider.getOrCreateSession(key);
          if (current.closed || signal?.aborted || disposed) throw new Error("任务已停止。");
          registerIsolatedSession(key, sessionId, runId, session, isolatedProbe.backend);
          return session.client;
        }
        if (!current.client) {
          const client = clientFactory(server);
          current.client = client;
          current.connected = client.connect();
        }
        await current.connected;
        if (current.closed || signal?.aborted || disposed) throw new Error("任务已停止。");
        return current.client;
      };

      const send = async (toolName: string, input: Record<string, any>, timeoutMs?: number) => {
        signal?.throwIfAborted();
        if (current.closed || disposed || (!useIsolated && isScreenLocked())) {
          throw new Error("任务已停止或屏幕已锁定。");
        }
        const client = await getClient();
        return client.callTool(toolName, input, { signal, requestTimeoutMs: timeoutMs });
      };

      // 隔离桌面专用工具
      if (name === "launch_isolated_app") {
        const cmd = String(args.command || "").trim();
        if (!cmd) return failure("请提供要启动的命令。");
        const session = await isolatedProvider!.getOrCreateSession(key);
        if (current.closed || signal?.aborted || disposed) return failure("任务已停止。");
        const meta = registerIsolatedSession(key, sessionId, runId, session, isolatedProbe.backend);
        const launched = await session.launchApp(
          cmd,
          Array.isArray(args.args) ? args.args.map(String) : undefined,
          { ...(typeof args.cwd === "string" ? { cwd: args.cwd } : {}), signal },
        );
        if (current.closed || signal?.aborted || disposed) return failure("任务已停止。");
        if (launched.ok) {
          if (!meta.launchedApps.includes(cmd)) meta.launchedApps.push(cmd);
          meta.updatedAt = Date.now();
          deps.onIsolatedSessionEvent?.({
            type: "app_launched",
            sessionKey: key,
            sessionId,
            runId,
            backend: meta.backend,
            display: session.display,
            command: cmd,
            cursor: meta.lastCursor,
            timestamp: meta.updatedAt,
          });
        }
        return launched.ok
          ? { ok: true, result: launched.message, images: [] }
          : failure(launched.message);
      }

      if (name === "get_isolated_desktop_state") {
        const res = await send("get_desktop_state", { max_image_dimension: 1280 });
        if (res.isError) return failure(res.text || "无法获取隔离桌面状态。");
        const desktopLabel = server.platform === "linux"
          ? "Linux 独立隔离桌面"
          : `独立隔离桌面（${isolatedProbe.backend || server.platform}）`;
        return {
          ok: true,
          result: `${desktopLabel}当前画面：\n${res.text}\n提示：若需点击或输入隔离桌面内的窗口，请先调用 list_windows(target_desktop="isolated") 与 get_window_state(pid, window_id, target_desktop="isolated") 获取 window_id 与 observation_id。`,
          images: visionEnabled ? res.images : [],
        };
      }

      if (name === "check_permissions") {
        const res = await send("check_permissions", { prompt: false });
        const sc = res.structuredContent;
        return {
          ok: !res.isError, result: res.text, images: [],
          ...(server.platform === "linux" && sc
            ? { structuredContent: { x11: sc.x11 === true, atspi: sc.atspi === true } } : {}),
        };
      }

      if (name === "list_apps") {
        if (server.platform === "linux") {
          const listed = await send("list_windows", { on_screen_only: true });
          if (listed.isError) return failure(listed.text);
          const apps = new Map<number, { name: string; pid: number; running: boolean }>();
          for (const win of listed.structuredContent?.windows ?? []) {
            const pid = Number(win?.pid);
            if (!isPositiveInt(pid) || !Number(win?.window_id) || win.is_on_screen === false || apps.has(pid)) continue;
            apps.set(pid, { name: win.app_name || win.title || `PID ${pid}`, pid, running: true });
          }
          const structuredContent = { apps: [...apps.values()] };
          return { ok: true, result: formatListAppsOutput({ ...listed, structuredContent }), images: [], structuredContent };
        }
        const res = await send("list_apps", {});
        return res.isError
          ? failure(res.text)
          : {
              ok: true,
              result: formatListAppsOutput(res),
              images: [],
              ...(res.structuredContent !== undefined ? { structuredContent: res.structuredContent } : {}),
            };
      }

      if (name === "list_windows") {
        const req: Record<string, any> = {};
        if (typeof args.app === "string" && args.app.trim()) req.app = args.app.trim();
        if (isPositiveInt(args.pid)) req.pid = args.pid;
        if (typeof args.on_screen_only === "boolean") req.on_screen_only = args.on_screen_only;
        const res = await send("list_windows", req);
        return res.isError
          ? failure(res.text)
          : {
              ok: true,
              result: res.text || JSON.stringify(res.structuredContent || {}),
              images: [],
              ...(res.structuredContent !== undefined ? { structuredContent: res.structuredContent } : {}),
            };
      }

      // 准备 VerifiedStep（可选）
      const previous = current.observation;
      const plan: VerifiedStepPlan | undefined = verifyAfter && previous && previous.id === args.observation_id
        && previous.rawArgs?.include_accessibility_tree !== false
        ? prepareVerifiedStep(candidate.name, candidate.args, previous.text, server.platform)
        : undefined;
      if (verifyAfter && !plan) {
        return preflightFailure("verify_after 需要完整的最近一次窗口控件观察与有效预期条件。未执行。");
      }

      const verifyHostTargetBackground = async (): Promise<string | undefined> => {
        if (server.platform === "linux" && !newClient) {
          const listed = await send("list_windows", { pid: previous!.pid, on_screen_only: true });
          const windows = listed.structuredContent?.windows;
          if (listed.isError || !Array.isArray(windows) || !windows.some((w) =>
            Number(w?.pid) === previous!.pid && parseWindowId(w.window_id) === previous!.windowId && w.is_on_screen !== false)) {
            return "无法确认目标窗口仍在原桌面并属于原应用，已暂停操作。";
          }
          if (!useIsolated && !deps.checkActiveForeground) {
            const active = await linuxForegroundPid(server.env, signal);
            if (!active) return "无法确认当前前台窗口，已暂停后台操作。请检查 X11 会话和 xprop，或使用独立桌面。";
            return active === previous!.pid ? "目标应用当前在前台，已暂停后台操作，以免打断你的输入。" : undefined;
          }
        }
        if (useIsolated) return undefined;
        if (deps.checkActiveForeground) {
          const isFront = await deps.checkActiveForeground({ platform: server.platform, pid: previous!.pid, signal });
          if (isFront) {
            return "目标应用当前正在前台由你操作，为避免打断你的鼠标或键盘输入已暂停；请切回 DYWorker 或其他窗口后重新观察。";
          }
          return undefined;
        }
        const appsRes = await send("list_apps", {});
        const status = !appsRes.isError ? parseRunningPidStatus(appsRes, previous!.pid) : { found: false, running: false, active: false };
        if (status.found) {
          if (!status.running) {
            return "目标应用已退出或未运行，请重新确认目标应用。";
          }
          if (status.active) {
            return "目标应用当前正在前台由你操作，为避免打断你的鼠标或键盘输入已暂停；请切回 DYWorker 或其他窗口后重新观察。";
          }
          return undefined;
        }

        // XPC / SavePanel / 独立二进制等未在 list_apps 登记时，改查窗口栈确认存活且未居于最前焦点
        const pidWins = await send("list_windows", { pid: previous!.pid });
        const pidWinList: any[] = Array.isArray(pidWins.structuredContent?.windows) ? pidWins.structuredContent.windows : [];
        if (pidWins.isError || !pidWinList.length) {
          return appsRes.isError
            ? "无法确认目标进程前后台状态，为避免打断你的输入已暂停操作。"
            : "目标应用已退出或未运行，请重新确认目标应用。";
        }
        const apps: any[] = Array.isArray(appsRes.structuredContent?.apps) ? appsRes.structuredContent.apps : [];
        if (apps.some((a) => a && a.running !== false && a.active === true && Number(a.pid) !== previous!.pid)) {
          return undefined;
        }
        const onScreenWins = await send("list_windows", { on_screen_only: true });
        const allWins: any[] = Array.isArray(onScreenWins.structuredContent?.windows) ? onScreenWins.structuredContent.windows : [];
        const ranked = allWins.filter((w) => w && w.kind !== "window_sharing_indicator" && w.z_index != null);
        if (ranked.length) {
          const maxZ = Math.max(...ranked.map((w) => Number(w.z_index)));
          const topIsTarget = ranked.some((w) => Number(w.z_index) === maxZ && Number(w.pid) === previous!.pid);
          if (topIsTarget) {
            return "目标窗口当前处于桌面最前端，为避免打断你的鼠标或键盘输入已暂停；请切回 DYWorker 后重新观察。";
          }
          return undefined;
        }
        return "无法确认该未登记窗口是否在前台，为避免误伤用户输入已暂停。";
      };

      const validateTargetBinding = (
        actionName: string,
        targetArgs: Record<string, any>,
        obs: Observation | undefined,
      ): string | undefined => {
        if (!obs || obs.id !== targetArgs.observation_id) {
          return "观察编号无效或已过期，请先调用 get_window_state 读取目标窗口最新状态。";
        }
        if (obs.isolated !== useIsolated) {
          return "目标桌面上下文（宿主机 vs 隔离桌面）与观察阶段不一致，请重新观察。";
        }
        if (targetArgs.pid !== undefined && Number(targetArgs.pid) !== obs.pid) {
          return "目标 pid 与当前观察窗口不一致，请重新观察。";
        }
        if (targetArgs.window_id !== undefined && parseWindowId(targetArgs.window_id) !== obs.windowId) {
          return "目标 window_id 与当前观察窗口不一致，请重新观察。";
        }
        if (actionName !== "drag" && ((targetArgs.x !== undefined) !== (targetArgs.y !== undefined))) {
          return "坐标操作必须同时提供有效的 x 与 y。";
        }
        if (actionName === "double_click" && targetArgs.x !== undefined && !useIsolated) {
          return "宿主机后台模式禁止对 double_click 使用坐标点击（无窗口坐标隔离）；请改用控件 element_token 或 click(x, y)。";
        }
        const pts = pointsOfAction(actionName, targetArgs);
        if (pts) {
          if (!visionEnabled) {
            return "当前模型不支持视觉识别，禁止按截图坐标操作；请改用控件 element_token。";
          }
          if (!obs.hasScreenshot) {
            return "坐标操作需要附带窗口截图的最新观察（include_screenshot=true）。";
          }
          const maxW = obs.imageSize?.width ?? Infinity;
          const maxH = obs.imageSize?.height ?? Infinity;
          if (pts.some(([px, py]) => !Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0 || px >= maxW || py >= maxH)) {
            return "操作坐标超出本次窗口截图范围。";
          }
        }
        if (typeof targetArgs.element_token === "string" && targetArgs.element_token) {
          if (!/^s[0-9a-f]{8}:[0-9]+$/.test(targetArgs.element_token)) {
            return "element_token 格式无效，请直接引用最近一次 get_window_state 返回的令牌。";
          }
          if (obs.elements.size > 0 && !obs.elements.has(targetArgs.element_token)) {
            return "目标 element_token 不在最近一次窗口观察中，请重新读取界面。";
          }
        }
        return undefined;
      };

      // 审核期只读复核分支
      if (review) {
        if (ACTION_TOOLS.has(candidate.name)) {
          const bindErr = validateTargetBinding(candidate.name, candidate.args || {}, previous);
          if (bindErr) return preflightFailure(bindErr);
          const bgErr = await verifyHostTargetBackground();
          if (bgErr) return preflightFailure(bgErr);
        } else if (!previous || previous.id !== args.observation_id) {
          return preflightFailure("当前窗口观察已失效，请重新调用 get_window_state 读取目标窗口。");
        }
        const fresh = await send("get_window_state", { ...previous!.rawArgs, session: "dyw-review" });
        if (fresh.isError) return { ...failure(fresh.text), preflightFailed: true };
        const freshSc = fresh.structuredContent;
        if (freshSc?.pid != null && Number(freshSc.pid) !== previous.pid) {
          return preflightFailure("目标窗口进程已变化，请重新观察后再确认。");
        }
        if (freshSc?.window_id != null && parseWindowId(freshSc.window_id) !== previous.windowId) {
          return preflightFailure("目标窗口已切换，请重新观察后再确认。");
        }

        // 不再用整窗微秒级 ui_tree_revision 一刀切拒审（动态窗口思考期间必跳变），
        // 改为核验目标控件或目标窗口尺寸是否发生实质变化。
        const freshElements: any[] = Array.isArray(freshSc?.elements) ? freshSc.elements : [];
        const extractFrame = (el: any) => {
          const f = el?.frame;
          if (!f || typeof f !== "object") return undefined;
          const x = Number(f.x);
          const y = Number(f.y);
          const w = Number(f.w ?? f.width);
          const h = Number(f.h ?? f.height);
          return [x, y, w, h].every(Number.isFinite) ? { x, y, w, h } : undefined;
        };
        const targetToken = typeof candidate.args?.element_token === "string" ? candidate.args.element_token : "";
        if (targetToken && previous.elements.has(targetToken)) {
          const prevEl = previous.elements.get(targetToken)!;
          let matched = freshElements.find((el) => String(el?.element_token || el?.elementToken || "") === targetToken);
          // 注意：当底层使用固定编号 token（例如 mock 测试里同一个 s00000001:1 被替换成另一个控件 label）时，
          // 即使 token 字符串碰巧相同，只要 role 或 label 已经改变，也视为原目标控件消失。
          if (matched && ((prevEl.role && String(matched?.role || "") !== prevEl.role)
            || (prevEl.label && String(matched?.label || "") !== prevEl.label))) {
            matched = undefined;
          }
          if (!matched && (prevEl.role || prevEl.label)) {
            const sameSemantic = freshElements.filter((el) => {
              const roleOk = prevEl.role ? String(el?.role || "") === prevEl.role : true;
              const labelOk = prevEl.label ? String(el?.label || "") === prevEl.label : true;
              return roleOk && labelOk;
            });
            if (sameSemantic.length === 1) {
              matched = sameSemantic[0];
            } else if (sameSemantic.length > 1 && prevEl.frame) {
              const px = prevEl.frame.x + prevEl.frame.w / 2;
              const py = prevEl.frame.y + prevEl.frame.h / 2;
              let bestDist = Infinity;
              for (const el of sameSemantic) {
                const f = extractFrame(el);
                if (!f) continue;
                const d = Math.hypot((f.x + f.w / 2) - px, (f.y + f.h / 2) - py);
                if (d < bestDist) {
                  bestDist = d;
                  matched = el;
                }
              }
            } else if (sameSemantic.length > 1) {
              matched = sameSemantic[0];
            }
          }
          if (!matched && freshElements.length > 0) {
            return preflightFailure("目标控件已消失，请重新观察后再确认。");
          }
          if (matched && prevEl.frame) {
            const freshFrame = extractFrame(matched);
            if (freshFrame) {
              const drift = Math.hypot(
                (freshFrame.x + freshFrame.w / 2) - (prevEl.frame.x + prevEl.frame.w / 2),
                (freshFrame.y + freshFrame.h / 2) - (prevEl.frame.y + prevEl.frame.h / 2),
              );
              if (drift > 32) {
                return preflightFailure("目标控件位置明显变化，请重新观察后再确认。");
              }
            }
          }
        } else if (pointsOfAction(candidate.name, candidate.args || {})) {
          const freshBounds = parseWindowBounds(freshSc);
          if (previous.windowBounds && freshBounds) {
            const dw = Math.abs(freshBounds.width - previous.windowBounds.width);
            const dh = Math.abs(freshBounds.height - previous.windowBounds.height);
            if (dw > 16 || dh > 16) {
              return preflightFailure("目标窗口尺寸已变化，请重新观察后再确认。");
            }
          }
        }

        // 同类只读工具（get_window_state / verify_state）：仅在非动作复核时要求无实质树变动
        if (!ACTION_TOOLS.has(candidate.name) && previous.uiTreeRevision != null && freshSc?.ui_tree_revision != null
          && freshSc.ui_tree_revision !== previous.uiTreeRevision) {
          return preflightFailure("目标窗口控件树已发生变化，请重新观察后再确认。");
        }
        const isoContextLabel = server.platform === "linux"
          ? "Linux 独立隔离桌面（Xvfb）"
          : `独立隔离桌面（${isolatedProbe.backend || server.platform}）`;
        const refreshedText = formatWindowStateOutput(fresh, previous.id, {
          includeScreenshot: previous.hasScreenshot && visionEnabled,
          isolated: previous.isolated,
          isolatedLabel: isoContextLabel,
        });
        const normalizeCompare = (txt: string) => txt
          .replace(/^快照编号（snapshot_id）：[^\n]*\n?/m, "")
          .replace(/\s+token=s[0-9a-f]{8}:[0-9]+/gi, "");
        if (previous.uiTreeRevision == null
          && !freshElements.length
          && !parseWindowBounds(freshSc)
          && normalizeCompare(refreshedText) !== normalizeCompare(previous.text)) {
          return preflightFailure("目标窗口内容已发生变化，请重新观察后再确认。");
        }
        return {
          ok: true,
          result: refreshedText,
          images: previous.hasScreenshot && visionEnabled ? fresh.images : [],
        };
      }

      // 窗口观察：get_window_state
      if (name === "get_window_state") {
        current.observation = undefined;
        const pid = Number(args.pid);
        const windowId = parseWindowId(args.window_id);
        if (!isPositiveInt(pid) || windowId === undefined) {
          return failure("请提供有效的目标 pid 和 window_id（可先调用 list_windows 获取）。");
        }
        const wantsScreenshot = semanticObservation
          ? args.include_screenshot === true
          : args.include_screenshot !== false;
        const includeScreenshot = visionEnabled && wantsScreenshot;
        const includeAx = args.include_accessibility_tree !== false;
        if (!includeAx && !includeScreenshot) {
          return failure("include_accessibility_tree 与 include_screenshot 不能同时为 false。");
        }
        const rawArgs: Record<string, any> = {
          pid,
          window_id: Number(windowId),
          include_accessibility_tree: includeAx,
          include_screenshot: includeScreenshot,
          tree_format: "both",
          ...(typeof args.query === "string" && args.query.trim() ? { query: args.query.trim() } : {}),
          ...(isPositiveInt(args.max_elements) ? { max_elements: args.max_elements } : {}),
          ...(isPositiveInt(args.max_depth) ? { max_depth: args.max_depth } : {}),
          ...(typeof args.since === "string" && args.since.trim() ? { since: args.since.trim() } : {}),
        };
        current.observation = undefined;
        const res = await send("get_window_state", rawArgs);
        if (res.isError) return failure(res.text || "无法读取目标窗口状态。");

        const id = randomUUID();
        const sc = res.structuredContent;
        if ((sc?.pid != null && Number(sc.pid) !== pid)
          || (sc?.window_id != null && parseWindowId(sc.window_id) !== windowId)) {
          return failure("实际窗口与请求的应用或窗口不一致，请重新选择目标。");
        }
        const elementsMap = new Map<string, { label?: string; role?: string; index?: string; value?: string; frame?: { x: number; y: number; w: number; h: number } }>();
        if (Array.isArray(sc?.elements)) {
          for (const el of sc.elements) {
            const token = el.element_token || el.elementToken;
            if (token) {
              const f = el.frame && typeof el.frame === "object"
                ? {
                    x: Number(el.frame.x),
                    y: Number(el.frame.y),
                    w: Number(el.frame.w ?? el.frame.width),
                    h: Number(el.frame.h ?? el.frame.height),
                  }
                : undefined;
              const validFrame = f && [f.x, f.y, f.w, f.h].every(Number.isFinite) ? f : undefined;
              elementsMap.set(String(token), {
                label: el.label,
                role: el.role,
                index: el.element_index != null ? String(el.element_index) : undefined,
                value: el.value,
                frame: validFrame,
              });
            }
          }
        }
        const firstImg = includeScreenshot ? res.images[0] : undefined;
        const actualHasScreenshot = Boolean(includeScreenshot && firstImg?.data && sc?.screenshot_frame_valid !== false);
        const imageSize = actualHasScreenshot && firstImg?.data
          ? (sc?.screenshot_width && sc?.screenshot_height
            ? { width: Number(sc.screenshot_width), height: Number(sc.screenshot_height) }
            : pngDimensions(firstImg.data))
          : undefined;
        const isoContextLabel = server.platform === "linux"
          ? "Linux 独立隔离桌面（Xvfb）"
          : `独立隔离桌面（${isolatedProbe.backend || server.platform}）`;
        const formatted = formatWindowStateOutput(res, id, {
          includeScreenshot: actualHasScreenshot,
          isolated: useIsolated,
          isolatedLabel: isoContextLabel,
        });
        const screenshotScale = Number(sc?.screenshot_scale || sc?.screenshotScale || sc?.frame_scale || 1) || 1;
        const windowBounds = parseWindowBounds(sc);
        current.observation = {
          id,
          pid,
          windowId,
          snapshotId: sc?.snapshot_id,
          uiTreeRevision: typeof sc?.ui_tree_revision === "number" ? sc.ui_tree_revision : undefined,
          hasScreenshot: actualHasScreenshot,
          imageSize,
          windowBounds,
          screenshotScale,
          isolated: useIsolated,
          text: formatted,
          elements: elementsMap,
          rawArgs,
        };
        return {
          ok: true,
          result: formatted,
          images: actualHasScreenshot ? res.images : [],
          observationId: id,
          ...(sc !== undefined ? { structuredContent: sc } : {}),
        };
      }

      // 后续动作和 verify_state 必须绑定最新的观察编号
      const bindingError = validateTargetBinding(name, args, previous);
      if (bindingError) return failure(bindingError);
      const activeObs = previous!;

      // verify_state 为只读验证
      if (name === "verify_state") {
        const res = await send("verify_state", {
          pid: activeObs.pid,
          window_id: Number(activeObs.windowId),
          expect: args.expect,
          ...(isPositiveInt(args.timeout_ms) ? { timeout_ms: args.timeout_ms } : {}),
          ...(isPositiveInt(args.stable_samples) ? { stable_samples: args.stable_samples } : {}),
          include_screenshot: Boolean(visionEnabled && args.include_screenshot),
        });
        return {
          ok: !res.isError,
          result: res.text,
          images: visionEnabled && args.include_screenshot ? res.images : [],
          verification: res.verification,
        };
      }

      // 同桌面模式下，检查目标应用是否正被用户在前台交互（防打断用户输入）
      const bgError = await verifyHostTargetBackground();
      if (bgError) return failure(bgError);

      // 消费当前观察（防重复重放同一动作）
      current.observation = undefined;

      // 组装干净的底层调用参数
      const nativeArgs: Record<string, any> = {};
      for (const field of Object.keys(toolDef.parameters.properties || {})) {
        if (field === "observation_id" || field === "foreground" || field === "target_desktop" || field === "verify_after") continue;
        if (args[field] !== undefined) nativeArgs[field] = args[field];
      }
      nativeArgs.pid = previous.pid;
      nativeArgs.window_id = Number(previous.windowId);
      // 不再向底层动作透传易过期的整窗微秒级 ui_tree_revision，避免动态窗口触发 stale_revision 死循环。
      if (SCOPE_WINDOW_TOOLS.has(name)) {
        nativeArgs.scope = "window";
      }
      if (DELIVERY_MODE_TOOLS.has(name)) {
        const explicitForeground = allowSharedInput && args.foreground === true;
        nativeArgs.delivery_mode = useIsolated || explicitForeground ? "foreground" : "background";
      }

      if (current.closed || signal?.aborted || disposed || (!useIsolated && isScreenLocked())) {
        return failure("任务已停止或屏幕已锁定。");
      }

      const cursorEvent = resolveCursorEvent(name, args, previous, { sessionId, runId });
      const emitActionCursor = () => {
        if (!cursorEvent) return;
        deps.onCursorEvent?.(cursorEvent);
        if (useIsolated) {
          const meta = isolatedMeta.get(key);
          const cursorState: IsolatedCursorState = {
            x: cursorEvent.x,
            y: cursorEvent.y,
            toX: cursorEvent.toX,
            toY: cursorEvent.toY,
            action: cursorEvent.action,
            label: cursorEvent.label,
            timestamp: cursorEvent.timestamp,
          };
          if (meta) {
            meta.lastCursor = cursorState;
            meta.updatedAt = cursorEvent.timestamp;
            deps.onIsolatedSessionEvent?.({
              type: "action",
              sessionKey: key,
              sessionId,
              runId,
              backend: meta.backend,
              display: meta.session.display,
              cursor: cursorState,
              timestamp: cursorEvent.timestamp,
            });
          }
        }
      };

      let actionResult;
      try {
        actionResult = await send(name, nativeArgs);
      } catch (error: any) {
        if (plan) {
          await closeRun(current).catch(() => {});
          if (runs.get(key) === current) runs.delete(key);
          return stepReceipt("dispatch_unknown");
        }
        throw error;
      }

      if (!actionResult.isError) {
        emitActionCursor();
      }

      if (plan) {
        if (actionResult.isError) return stepReceipt("dispatch_unknown");
        const read = async (remaining: number) => {
          const after = await send("get_window_state", {
            ...previous.rawArgs,
            include_screenshot: false,
          }, remaining);
          return {
            text: formatWindowStateOutput(after, "verify", {
              includeScreenshot: false,
              isolated: useIsolated,
              isolatedLabel: server.platform === "linux"
                ? undefined
                : `独立隔离桌面（${isolatedProbe.backend || server.platform}）`,
            }),
            isError: after.isError,
          };
        };
        return readBackStep(plan, read, () => current.closed || disposed || signal?.aborted || (!useIsolated && isScreenLocked()), signal);
      }

      if (actionResult.isError) {
        return failure(mapActionFailure(actionResult));
      }
      if (server.platform === "linux" && name === "set_value") {
        const receipt = actionResult.structuredContent;
        const matched = receipt?.verified === true || (receipt?.effect === "confirmed"
          && Array.isArray(receipt.evidence) && receipt.evidence.some((item) => item?.kind === "value_readback"));
        if (!matched) {
          return failure("已发送写入请求，但未能核对写入结果。请重新查看目标字段，不要直接重复写入。");
        }
      }

      const receipt = KEY_INPUT_TOOLS.has(name) ? computerUseKeyReceipt(name, actionResult.text) : undefined;
      return {
        ok: true,
        result: receipt || `${actionResult.text}\n请重新调用 get_window_state 核对界面变化。`,
        images: [],
        action: actionResult.action,
      };
    }).catch(async (error: any) => {
      await closeRun(current);
      if (runs.get(key) === current && !signal?.aborted) runs.delete(key);
      return failure(signal?.aborted ? "任务已停止。" : `本机操作未获得响应：${error?.message || String(error)}`);
    }).finally(() => signal?.removeEventListener("abort", onAbort));

    desktopQueue = operation.then(() => {}, () => {});
    return operation;
  }

  async function getIsolatedStatus(sessionKey?: string) {
    const probe = await probeIsolatedBackend();
    const sessions: IsolatedSessionSnapshot[] = [...isolatedMeta.values()]
      .filter((meta) => sessionKey === undefined || meta.sessionKey === sessionKey)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((meta) => ({
        sessionKey: meta.sessionKey,
        id: meta.session.id,
        display: meta.session.display,
        backend: meta.backend,
        lastCursor: meta.lastCursor,
        launchedApps: [...meta.launchedApps],
        updatedAt: meta.updatedAt,
      }));
    return {
      available: Boolean(probe.ok),
      backend: probe.backend,
      reason: probe.reason,
      sessions,
    };
  }

  function pickTargetSessionMeta(sessionKey?: string): IsolatedMeta | undefined {
    if (sessionKey !== undefined) return isolatedMeta.get(sessionKey);
    return isolatedMeta.size === 1 ? isolatedMeta.values().next().value : undefined;
  }

  async function captureIsolatedFrame(sessionKey?: string, options?: { maxDimension?: number }): Promise<IsolatedFrameResult> {
    const meta = pickTargetSessionMeta(sessionKey);
    if (!meta) {
      return { ok: false, message: "找不到唯一的独立桌面，请确认目标会话仍在运行并指定它的编号。" };
    }
    const frame = meta.session.captureFrame
      ? await meta.session.captureFrame(options)
      : await captureFrameFromClient(meta.session.client, {
          backend: meta.backend,
          display: meta.session.display,
          lastCursor: meta.lastCursor,
          maxDimension: options?.maxDimension,
        });
    return {
      ...frame,
      cursor: meta.lastCursor ?? frame.cursor,
      backend: frame.backend || meta.backend,
      display: frame.display || meta.session.display,
    };
  }

  async function sendIsolatedInput(
    sessionKey: string | undefined,
    input: IsolatedHumanInputEvent,
  ): Promise<{ ok: boolean; message?: string }> {
    const meta = pickTargetSessionMeta(sessionKey);
    if (!meta) {
      return { ok: false, message: "找不到唯一的独立桌面，请确认目标会话仍在运行并指定它的编号。" };
    }
    const res = meta.session.sendHumanInput
      ? await meta.session.sendHumanInput(input)
      : await dispatchHumanInputToClient(meta.session.client, input);
    if (res.ok) {
      meta.updatedAt = Date.now();
    }
    return res;
  }

  async function stopIsolatedSession(sessionKey: string): Promise<{ ok: boolean }> {
    const meta = isolatedMeta.get(sessionKey);
    if (!meta) {
      await isolatedProvider?.stopSession(sessionKey).catch(() => {});
      return { ok: true };
    }
    isolatedMeta.delete(sessionKey);
    await (isolatedProvider?.stopSession(sessionKey) ?? meta.session.close()).catch(() => {});
    deps.onIsolatedSessionEvent?.({
      type: "stopped",
      sessionKey,
      sessionId: meta.sessionId,
      runId: meta.runId,
      backend: meta.backend,
      display: meta.session.display,
      timestamp: Date.now(),
    });
    return { ok: true };
  }

  return {
    definitions,
    call,
    stopRun,
    stopAll,
    isScreenLocked: deps.isScreenLocked,
    getIsolatedStatus,
    captureIsolatedFrame,
    sendIsolatedInput,
    stopIsolatedSession,
  };
}
