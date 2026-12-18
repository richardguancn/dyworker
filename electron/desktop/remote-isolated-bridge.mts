import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { ComputerUseClient, ComputerUseServerConfig } from "../computer-use.mts";

export type DesktopCursorActionKind =
  | "move"
  | "click"
  | "double_click"
  | "right_click"
  | "drag"
  | "scroll"
  | "type"
  | "hotkey";

export interface IsolatedCursorState {
  x: number;
  y: number;
  toX?: number;
  toY?: number;
  action: DesktopCursorActionKind;
  label?: string;
  timestamp: number;
  screenWidth?: number;
  screenHeight?: number;
}

export type IsolatedHumanInputEvent =
  | { type: "click"; x: number; y: number; button?: "left" | "right" | "middle"; count?: number }
  | { type: "move"; x: number; y: number }
  | { type: "scroll"; x: number; y: number; direction: "up" | "down" | "left" | "right"; amount?: number }
  | { type: "type"; text: string }
  | { type: "key"; key: string; modifiers?: string[] };

export interface IsolatedFrameResult {
  ok: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  screenWidth?: number;
  screenHeight?: number;
  cursor?: IsolatedCursorState;
  backend?: string;
  display?: string;
  message?: string;
}

export interface IsolatedSessionSnapshot {
  sessionKey: string;
  id: string;
  display: string;
  backend: string;
  lastCursor?: IsolatedCursorState;
  launchedApps: string[];
  updatedAt: number;
}

export interface IsolatedWorkerBridgeClient extends ComputerUseClient {
  server?: ComputerUseServerConfig;
  captureFrame?: (options?: { maxDimension?: number }) => Promise<IsolatedFrameResult>;
  humanInput?: (input: IsolatedHumanInputEvent) => Promise<{ ok: boolean; message?: string }>;
  launchApp?: (
    command: string,
    args?: string[],
    options?: { cwd?: string; env?: Record<string, string> },
  ) => Promise<{ ok: boolean; pid?: number; message: string }>;
}

export interface WorkerRpcRequest {
  id: number;
  method: "init" | "callTool" | "captureFrame" | "humanInput" | "launchApp" | "close";
  server?: ComputerUseServerConfig;
  toolName?: string;
  args?: Record<string, any>;
  maxDimension?: number;
  input?: IsolatedHumanInputEvent;
  command?: string;
  launchArgs?: string[];
  cwd?: string;
  env?: Record<string, string>;
}

export interface WorkerRpcResponse {
  id: number;
  ok: boolean;
  tools?: ComputerUseClient["tools"];
  result?: Awaited<ReturnType<ComputerUseClient["callTool"]>>;
  frame?: IsolatedFrameResult;
  inputResult?: { ok: boolean; message?: string };
  launched?: { ok: boolean; pid?: number; message: string };
  error?: string;
}

export function pngDimensionsFromBase64(base64: string): { width: number; height: number } | undefined {
  try {
    const buf = Buffer.from(base64, "base64");
    if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
  } catch {
    // 忽略损坏图像头
  }
  return undefined;
}

export function formatDataUrlFromImage(img?: { mimeType?: string; data?: string }): {
  dataUrl?: string;
  width?: number;
  height?: number;
} {
  const data = typeof img?.data === "string" ? img.data.trim() : "";
  if (!data) return {};
  const mime = typeof img?.mimeType === "string" && img.mimeType.trim() ? img.mimeType.trim() : "image/png";
  const dims = pngDimensionsFromBase64(data);
  return {
    dataUrl: `data:${mime};base64,${data}`,
    width: dims?.width,
    height: dims?.height,
  };
}

export async function captureFrameFromClient(
  client: ComputerUseClient,
  meta: { backend?: string; display?: string; lastCursor?: IsolatedCursorState; maxDimension?: number } = {},
): Promise<IsolatedFrameResult> {
  try {
    const res = await client.callTool("get_desktop_state", {
      max_image_dimension: meta.maxDimension ?? 1280,
    });
    if (res.isError) {
      return { ok: false, backend: meta.backend, display: meta.display, message: res.text || "无法抓取隔离桌面画面。" };
    }
    const first = res.images?.[0];
    const formatted = formatDataUrlFromImage(first);
    if (!formatted.dataUrl) {
      return { ok: false, backend: meta.backend, display: meta.display, message: "隔离桌面未返回截图数据。" };
    }
    const sc = res.structuredContent;
    const width = Number(sc?.screenshot_width || sc?.screenshotWidth || formatted.width || 0) || formatted.width;
    const height = Number(sc?.screenshot_height || sc?.screenshotHeight || formatted.height || 0) || formatted.height;
    const screenWidth = Number(sc?.screen_width || sc?.screenWidth || 0) || width;
    const screenHeight = Number(sc?.screen_height || sc?.screenHeight || 0) || height;
    return {
      ok: true,
      dataUrl: formatted.dataUrl,
      width,
      height,
      screenWidth,
      screenHeight,
      cursor: meta.lastCursor,
      backend: meta.backend,
      display: meta.display,
    };
  } catch (error: any) {
    return {
      ok: false,
      backend: meta.backend,
      display: meta.display,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function toolAcceptsProperty(client: ComputerUseClient, toolName: string, prop: string): boolean {
  const tool = client.tools?.find((item) => item?.name === toolName);
  const props = tool?.inputSchema?.properties;
  if (!props || typeof props !== "object") return true;
  return Object.hasOwn(props, prop);
}

export async function dispatchHumanInputToClient(
  client: ComputerUseClient,
  input: IsolatedHumanInputEvent,
): Promise<{ ok: boolean; message?: string }> {
  const desktopTarget = { kind: "desktop", display_id: "primary" };
  try {
    switch (input.type) {
      case "move": {
        const res = await client.callTool("move_cursor", {
          x: Math.round(input.x),
          y: Math.round(input.y),
          target: desktopTarget,
          ...(toolAcceptsProperty(client, "move_cursor", "delivery_mode") ? { delivery_mode: "foreground" } : {}),
        });
        return { ok: !res.isError, message: res.text };
      }
      case "click": {
        const count = Math.max(1, Math.min(3, Math.round(input.count ?? 1)));
        const res = await client.callTool("click", {
          x: Math.round(input.x),
          y: Math.round(input.y),
          ...(input.button ? { button: input.button } : {}),
          ...(count > 1 ? { count } : {}),
          target: desktopTarget,
          ...(toolAcceptsProperty(client, "click", "delivery_mode") ? { delivery_mode: "foreground" } : {}),
        });
        return { ok: !res.isError, message: res.text };
      }
      case "scroll": {
        const res = await client.callTool("scroll", {
          x: Math.round(input.x),
          y: Math.round(input.y),
          direction: input.direction,
          by: "line",
          amount: Math.max(1, Math.round(input.amount ?? 3)),
          target: desktopTarget,
          ...(toolAcceptsProperty(client, "scroll", "delivery_mode") ? { delivery_mode: "foreground" } : {}),
        });
        return { ok: !res.isError, message: res.text };
      }
      case "type": {
        const res = await client.callTool("type_text", {
          text: String(input.text ?? ""),
          target: desktopTarget,
        });
        return { ok: !res.isError, message: res.text };
      }
      case "key": {
        const mods = Array.isArray(input.modifiers) ? input.modifiers.filter(Boolean) : [];
        if (mods.length > 0) {
          const res = await client.callTool("hotkey", {
            keys: [...mods, input.key],
            target: desktopTarget,
          });
          return { ok: !res.isError, message: res.text };
        }
        const res = await client.callTool("press_key", {
          key: input.key,
          target: desktopTarget,
        });
        return { ok: !res.isError, message: res.text };
      }
      default:
        return { ok: false, message: "不支持的输入事件类型。" };
    }
  } catch (error: any) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

export function spawnGuiProcessInEnv(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: Record<string, string>;
    spawnProc?: typeof spawn;
    processRegistry?: ChildProcess[];
    onErrorLabel?: string;
  } = {},
): { ok: boolean; pid?: number; message: string; child?: ChildProcess } {
  const spawnImpl = options.spawnProc ?? spawn;
  try {
    const child = spawnImpl(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: "ignore",
      detached: true,
    });
    child.unref?.();
    if (!child.pid) {
      return { ok: false, message: `未能启动 ${command}` };
    }
    child.on("error", () => {});
    options.processRegistry?.push(child);
    const label = options.onErrorLabel || "隔离桌面";
    return {
      ok: true,
      pid: child.pid,
      child,
      message: `已在${label}中启动 ${command}（pid=${child.pid}）。`,
    };
  } catch (error: any) {
    return {
      ok: false,
      message: `启动失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function buildRpcBridgeClient(
  server: ComputerUseServerConfig,
  sendRpc: (
    payload: Omit<WorkerRpcRequest, "id">,
    timeoutMs?: number,
    signal?: AbortSignal,
  ) => Promise<WorkerRpcResponse>,
  onClose?: () => Promise<void> | void,
): IsolatedWorkerBridgeClient {
  let connected = false;
  let closed = false;

  const client: IsolatedWorkerBridgeClient = {
    server,
    tools: [],
    async connect() {
      if (connected) return;
      const res = await sendRpc({ method: "init", server }, 30_000);
      client.tools = Array.isArray(res?.tools) ? res.tools : [];
      connected = true;
    },
    async callTool(name, args, options) {
      if (!connected) await client.connect();
      const res = await sendRpc({ method: "callTool", toolName: name, args }, options?.requestTimeoutMs ?? 30_000, options?.signal);
      return res.result!;
    },
    async captureFrame(options) {
      if (!connected) await client.connect();
      const res = await sendRpc({ method: "captureFrame", maxDimension: options?.maxDimension ?? 1280 }, 15_000);
      return res.frame ?? { ok: false, message: "未返回截图数据。" };
    },
    async humanInput(input) {
      if (!connected) await client.connect();
      const res = await sendRpc({ method: "humanInput", input }, 15_000);
      return res.inputResult ?? { ok: Boolean(res.ok), message: res.error };
    },
    async launchApp(command, launchArgs = [], options) {
      if (!connected) await client.connect();
      const res = await sendRpc({
        method: "launchApp",
        command,
        launchArgs,
        cwd: options?.cwd,
        env: options?.env,
      }, 15_000);
      return res.launched ?? { ok: false, message: "未返回应用启动结果。" };
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        await sendRpc({ method: "close" }, 3000).catch(() => {});
      } finally {
        await onClose?.();
      }
    },
  };
  return client;
}

export function createLineJsonRpcClient(
  streams: {
    stdout: Readable;
    stdin: Writable;
    onClose?: () => Promise<void> | void;
    onExitListen?: (cb: () => void) => void;
    isAlive?: () => boolean;
  },
  server: ComputerUseServerConfig,
): IsolatedWorkerBridgeClient {
  let nextId = 1;
  let closed = false;
  const pending = new Map<number, { resolve: (val: WorkerRpcResponse) => void; reject: (err: Error) => void }>();

  const rl = createInterface({ input: streams.stdout, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg: WorkerRpcResponse;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (!msg.ok) waiter.reject(new Error(msg.error || "隔离桌面工作进程调用失败"));
    else waiter.resolve(msg);
  });

  const rejectAll = (reason: string) => {
    for (const [id, waiter] of pending) {
      pending.delete(id);
      waiter.reject(new Error(reason));
    }
  };

  streams.onExitListen?.(() => {
    closed = true;
    rejectAll("隔离桌面工作进程已退出");
  });

  const sendRpc = (
    payload: Omit<WorkerRpcRequest, "id">,
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<WorkerRpcResponse> => {
    if (closed || (streams.isAlive && !streams.isAlive())) {
      return Promise.reject(new Error("隔离桌面会话已关闭"));
    }
    if (signal?.aborted) {
      return Promise.reject(new Error("任务已取消"));
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        if (!pending.has(id)) return;
        pending.delete(id);
        cleanup();
        reject(new Error("任务已取消"));
      };
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        cleanup();
        reject(new Error(`隔离桌面请求超时：${payload.method}`));
      }, timeoutMs);
      timer.unref?.();
      signal?.addEventListener("abort", onAbort, { once: true });
      pending.set(id, {
        resolve: (val) => {
          cleanup();
          resolve(val);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });
      try {
        streams.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
      } catch (err: any) {
        cleanup();
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  return buildRpcBridgeClient(server, sendRpc, async () => {
    closed = true;
    rl.close();
    rejectAll("隔离桌面会话已结束");
    await streams.onClose?.();
  });
}

export function createHttpJsonRpcClient(
  baseUrl: string,
  server: ComputerUseServerConfig,
  options: {
    headers?: Record<string, string>;
    fetchImpl?: typeof fetch;
    onClose?: () => Promise<void> | void;
  } = {},
): IsolatedWorkerBridgeClient {
  const fetchFn = options.fetchImpl ?? fetch;
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  let closed = false;
  let nextId = 1;

  const sendRpc = async (
    payload: Omit<WorkerRpcRequest, "id">,
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<WorkerRpcResponse> => {
    if (closed) throw new Error("隔离桌面会话已关闭");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`远端隔离桌面请求超时：${payload.method}`)), timeoutMs);
    timer.unref?.();
    const onParentAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onParentAbort, { once: true });
    try {
      const response = await fetchFn(`${normalizedBase}/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(options.headers || {}),
        },
        body: JSON.stringify({ id: nextId++, ...payload } satisfies WorkerRpcRequest),
        signal: controller.signal,
      });
      const data = (await response.json()) as WorkerRpcResponse;
      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${response.status}`);
      }
      return data;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onParentAbort);
    }
  };

  return buildRpcBridgeClient(server, sendRpc, async () => {
    closed = true;
    await options.onClose?.();
  });
}

export function createDirectoryJsonRpcClient(
  bridgeDir: string,
  server: ComputerUseServerConfig,
  options: {
    pollIntervalMs?: number;
    connectTimeoutMs?: number;
    onClose?: () => Promise<void> | void;
  } = {},
): IsolatedWorkerBridgeClient {
  mkdirSync(bridgeDir, { recursive: true });
  const pollMs = options.pollIntervalMs ?? 60;
  let closed = false;
  let nextId = 1;

  const sendRpc = async (
    payload: Omit<WorkerRpcRequest, "id">,
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<WorkerRpcResponse> => {
    const resolvedTimeout = payload.method === "init" && options.connectTimeoutMs
      ? options.connectTimeoutMs
      : timeoutMs;
    if (closed) throw new Error("隔离桌面会话已关闭");
    const id = nextId++;
    const reqTmp = path.join(bridgeDir, `.req-${id}.json.tmp`);
    const reqFile = path.join(bridgeDir, `req-${id}.json`);
    const resFile = path.join(bridgeDir, `res-${id}.json`);
    writeFileSync(reqTmp, JSON.stringify({ id, ...payload } satisfies WorkerRpcRequest), "utf8");
    renameSync(reqTmp, reqFile);

    const deadline = Date.now() + resolvedTimeout;
    while (Date.now() < deadline) {
      if (closed || signal?.aborted) throw new Error("隔离桌面操作已取消");
      if (existsSync(resFile)) {
        try {
          const raw = readFileSync(resFile, "utf8");
          const parsed = JSON.parse(raw) as WorkerRpcResponse;
          rmSync(resFile, { force: true });
          if (!parsed.ok) throw new Error(parsed.error || "沙箱调用失败");
          return parsed;
        } catch (err: any) {
          if (err instanceof SyntaxError) {
            await delay(20);
            continue;
          }
          throw err;
        }
      }
      await delay(pollMs);
    }
    throw new Error(`等待沙箱响应超时（${payload.method}）`);
  };

  return buildRpcBridgeClient(server, sendRpc, async () => {
    closed = true;
    await options.onClose?.();
  });
}
