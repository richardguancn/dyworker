import { createHash, randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { COMPUTER_USE_TOOL_PREFIX } from "../computer-use.mts";

export interface LinuxCuaCallContext {
  sessionId: string;
  runId: string;
  signal?: AbortSignal;
}

export interface LinuxComputerUseRuntimeLike {
  call(
    fullName: string,
    args?: Record<string, any>,
    context?: Record<string, any>,
  ): Promise<{
    ok: boolean;
    result: string;
    images?: Array<{ mimeType: string; data: string }>;
    structuredContent?: any;
    observationId?: string;
  }>;
  getIsolatedStatus?: (sessionKey?: string) => Promise<any>;
}

export interface LinuxCuaProviderOptions {
  computerUse: LinuxComputerUseRuntimeLike;
  getSessionContext?: () => LinuxCuaCallContext;
}

const CAPABILITIES = {
  platform: "linux",
  systemInput: false,
  methods: [
    "getCapabilities",
    "listApps",
    "findApps",
    "getApp",
    "launchApp",
    "listWindows",
    "getState",
    "screenshot",
    "invoke",
    "click",
    "setValue",
    "typeText",
    "pressKey",
    "scroll",
    "drag",
    "mouseMove",
    "show",
    "activate",
  ],
  appLevelAccessibility: false,
  keyboard: ["window"],
  browser: false,
  coordinateSpace: "screenshot-pixels",
} as const;

function parsePngDimensions(base64: string): { width: number; height: number } {
  try {
    const buf = Buffer.from(base64, "base64");
    if (buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      if (width > 0 && height > 0) return { width, height };
    }
  } catch {}
  return { width: 1280, height: 800 };
}

function normalizeBounds(raw: any, fallbackWidth = 1280, fallbackHeight = 800) {
  const src = raw && typeof raw === "object" ? (raw.bounds && typeof raw.bounds === "object" ? raw.bounds : raw) : {};
  const x = Number.isFinite(Number(src.x)) ? Number(src.x) : 0;
  const y = Number.isFinite(Number(src.y)) ? Number(src.y) : 0;
  const w = Number(src.width ?? src.w);
  const h = Number(src.height ?? src.h);
  return {
    x,
    y,
    width: Number.isFinite(w) && w > 0 ? w : fallbackWidth,
    height: Number.isFinite(h) && h > 0 ? h : fallbackHeight,
  };
}

function extractObservationId(res: { observationId?: string; result: string }): string | undefined {
  if (typeof res.observationId === "string" && res.observationId.trim()) {
    return res.observationId.trim();
  }
  const matched = /观察编号：([^\n]+)/.exec(String(res.result || ""));
  return matched?.[1]?.trim() || undefined;
}

function parseAppsFromResult(res: { result: string; structuredContent?: any }, isolated: boolean) {
  const scApps: any[] = Array.isArray(res.structuredContent?.apps) ? res.structuredContent.apps : [];
  if (scApps.length > 0) {
    return scApps
      .filter((app) => app && app.running !== false)
      .map((app) => {
        const pid = Number.isInteger(Number(app.pid)) && Number(app.pid) > 0 ? Number(app.pid) : undefined;
        const name = String(app.name || app.app_name || (pid !== undefined ? `PID ${pid}` : "Application"));
        const identity = String(app.bundle_id || app.identity || (pid !== undefined ? String(pid) : name));
        const rawId = isolated ? `isolated:${pid ?? name}` : String(pid ?? identity);
        return {
          id: rawId,
          identity: isolated ? rawId : identity,
          name,
          isRunning: true as const,
          ...(pid !== undefined ? { pid } : {}),
          _isolated: isolated,
        };
      });
  }

  // 纯文本回退解析（兼容自定义 mock list_apps 输出）
  const rows: any[] = [];
  for (const line of String(res.result || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const pidMatch = /(?:pid[=:\s]+|\(pid\s+)(\d+)/i.exec(trimmed);
    const pid = pidMatch ? Number(pidMatch[1]) : undefined;
    const nameMatch = /^[-*]?\s*([^\(\n]+?)\s*(?:\(|pid[=:\s]|$)/i.exec(trimmed);
    const name = (nameMatch?.[1] || trimmed).trim();
    if (!name || /目前没有|running apps/i.test(name)) continue;
    const rawId = isolated ? `isolated:${pid ?? name}` : String(pid ?? name);
    rows.push({
      id: rawId,
      identity: rawId,
      name,
      isRunning: true as const,
      ...(pid !== undefined ? { pid } : {}),
      _isolated: isolated,
    });
  }
  return rows;
}

function parseWindowsFromResult(
  res: { result: string; structuredContent?: any },
  fallbackAppName: string,
  fallbackPid?: number,
) {
  let scWindows: any[] = Array.isArray(res.structuredContent?.windows) ? res.structuredContent.windows : [];
  if (scWindows.length === 0) {
    try {
      const parsed = JSON.parse(String(res.result || ""));
      if (Array.isArray(parsed)) scWindows = parsed;
      else if (Array.isArray(parsed?.windows)) scWindows = parsed.windows;
    } catch {}
  }
  return scWindows
    .filter((win) => win && (win.window_id != null || win.windowId != null))
    .map((win) => ({
      windowId: String(win.window_id ?? win.windowId),
      appName: String(win.app_name || win.appName || fallbackAppName),
      title: String(win.title ?? win.window_title ?? ""),
      bounds: normalizeBounds(win),
      isOnScreen: win.is_on_screen !== false,
      onCurrentSpace: win.on_current_space === undefined ? true : Boolean(win.on_current_space),
      _pid: Number.isInteger(Number(win.pid)) ? Number(win.pid) : fallbackPid,
    }));
}

function toCuaError(err: any): { code: string; message: string } {
  if (err && typeof err === "object" && typeof err.code === "string" && err.code) {
    return { code: err.code, message: String(err.message || err.code) };
  }
  return { code: "LINUX_CUA_ERROR", message: String(err?.message || err || "Linux CUA operation failed") };
}

/**
 * 为官方 @deepseek-ai/dsh-cua 构造 Linux 提供方插件：
 * 底层直接驱动 DYWorker 已经过跨沙箱与防死循环加固的 @trycua/cua-driver 运行时与隔离桌面。
 */
export function createLinuxCuaProvider(options: LinuxCuaProviderOptions) {
  const { computerUse, getSessionContext } = options;

  const currentCtx = (): LinuxCuaCallContext => {
    const c = getSessionContext?.();
    return {
      sessionId: c?.sessionId || "default",
      runId: c?.runId || randomUUID(),
      signal: c?.signal,
    };
  };

  const callTool = async (action: string, args: Record<string, any> = {}, isolated = false) => {
    const ctx = currentCtx();
    const payload = isolated ? { ...args, target_desktop: "isolated" } : args;
    return await computerUse.call(`${COMPUTER_USE_TOOL_PREFIX}${action}`, payload, {
      sessionId: ctx.sessionId,
      runId: ctx.runId,
      signal: ctx.signal,
    });
  };

  return {
    name: "cua-linux",
    inject: ["computerUse", "tools", "systemPrompt", "subprocess", "agents"],
    async apply(ctx: any, userConfig: any = {}) {
      const asModuleUrl = (spec: string) => spec;
      const [{ default: Schema }, { installCua }, { CuaConfigFields }, { COMMON_GUIDANCE, PLATFORM_INPUT_NOTES }] = await Promise.all([
        import("@deepseek-ai/schemastery"),
        import(asModuleUrl("@deepseek-ai/dsh-cua")),
        import(asModuleUrl("@deepseek-ai/dsh-cua/config")),
        import(asModuleUrl("@deepseek-ai/dsh-cua/guidance")),
      ]);

      const Config = Schema.object({
        ...CuaConfigFields,
      });
      const config = Config(userConfig);

      // 每条 Channel 连接维护独立的 appHandle / 观察快照映射，防止跨 Agent 状态串扰
      const createChannel = () => {
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        let resolveSettled!: () => void;
        const settledPromise = new Promise<void>((resolve) => {
          resolveSettled = resolve;
        });
        let closed = false;
        let handleCounter = 0;

        const apps = new Map<string, { pid?: number; name: string; isolated: boolean; id: string }>();
        const windowStates = new Map<string, {
          appHandle: string;
          windowId: string;
          pid?: number;
          isolated: boolean;
          observationId?: string;
          hasScreenshot: boolean;
          bounds: { x: number; y: number; width: number; height: number };
          cursorOrigin?: { x: number; y: number; scale: number };
        }>();

        const stateKey = (appHandle: string, windowId: string) => `${appHandle}::${windowId}`;

        const close = () => {
          if (closed) return;
          closed = true;
          try { stdin.end(); } catch {}
          try { stdout.end(); } catch {}
          resolveSettled();
        };

        const emitFrame = (frame: Record<string, any>) => {
          if (closed) return;
          stdout.write(`${JSON.stringify(frame)}\n`);
        };

        const collectApps = async (includeIsolated = true) => {
          const hostRes = await callTool("list_apps", {}, false);
          if (!hostRes.ok) throw Object.assign(new Error(hostRes.result), { code: "APP_LIST_FAILED" });
          const list = parseAppsFromResult(hostRes, false);

          if (includeIsolated && computerUse.getIsolatedStatus) {
            try {
              const iso = await computerUse.getIsolatedStatus();
              const hasActiveIsolated = Boolean(iso?.active || (Array.isArray(iso?.sessions) && iso.sessions.length > 0));
              if (hasActiveIsolated) {
                const isoRes = await callTool("list_windows", {}, true);
                if (isoRes.ok) {
                  const seenPids = new Set<number>();
                  for (const w of parseWindowsFromResult(isoRes, "IsolatedApp")) {
                    if (w._pid && !seenPids.has(w._pid)) {
                      seenPids.add(w._pid);
                      list.push({
                        id: `isolated:${w._pid}`,
                        identity: `isolated:${w._pid}`,
                        name: w.appName,
                        isRunning: true as const,
                        pid: w._pid,
                        _isolated: true,
                      });
                    }
                  }
                }
              }
            } catch {}
          }
          return list;
        };

        const resolveTargetApp = (appHandle: string) => {
          const entry = apps.get(appHandle);
          if (!entry) {
            throw Object.assign(new Error(`Invalid appHandle: ${appHandle}`), { code: "APP_ACCESS_REQUIRED" });
          }
          return entry;
        };

        const fetchWindowsForApp = async (app: { pid?: number; name: string; isolated: boolean }) => {
          const res = await callTool("list_windows", app.pid ? { pid: app.pid } : { app: app.name }, app.isolated);
          if (!res.ok) throw Object.assign(new Error(res.result), { code: "WINDOW_LIST_FAILED" });
          return parseWindowsFromResult(res, app.name, app.pid);
        };

        const refreshObservation = async (
          appHandle: string,
          windowId: string,
          app: { pid?: number; name: string; isolated: boolean },
          needsScreenshot: boolean,
          maxElements?: number,
          maxDepth?: number,
        ) => {
          const pid = app.pid;
          if (!pid) {
            throw Object.assign(new Error(`应用「${app.name}」缺少有效 PID，请先 listWindows 或重新选择`), { code: "WINDOW_NOT_FOUND" });
          }
          const res = await callTool(
            "get_window_state",
            {
              pid,
              window_id: Number(windowId),
              include_accessibility_tree: !needsScreenshot || maxElements !== undefined || maxDepth !== undefined,
              include_screenshot: needsScreenshot,
              ...(maxElements !== undefined ? { max_elements: maxElements } : {}),
              ...(maxDepth !== undefined ? { max_depth: maxDepth } : {}),
            },
            app.isolated,
          );
          if (!res.ok) throw Object.assign(new Error(res.result), { code: "WINDOW_OBSERVATION_FAILED" });

          const obsId = extractObservationId(res) || randomUUID();
          const img = Array.isArray(res.images) ? res.images[0] : undefined;
          const dims = img?.data ? parsePngDimensions(img.data) : undefined;
          const sc = res.structuredContent;
          const bounds = normalizeBounds(sc, dims?.width ?? 1280, dims?.height ?? 800);
          const origin = sc?.window_bounds ?? sc?.windowBounds ?? sc?.bounds ?? sc;
          const scale = Number(sc?.screenshot_scale ?? sc?.screenshotScale);

          const key = stateKey(appHandle, windowId);
          const prev = windowStates.get(key);
          const next = {
            appHandle,
            windowId,
            pid,
            isolated: app.isolated,
            observationId: obsId,
            hasScreenshot: Boolean(img?.data || prev?.hasScreenshot),
            bounds,
            cursorOrigin: !app.isolated && Number.isFinite(origin?.x) && Number.isFinite(origin?.y)
              ? { x: origin.x, y: origin.y, scale: Number.isFinite(scale) && scale > 0 ? scale : 1 }
              : undefined,
          };
          windowStates.set(key, next);
          return { res, state: next, img, dims };
        };

        const ensureActionObservation = async (
          appHandle: string,
          windowId: string,
          app: { pid?: number; name: string; isolated: boolean },
          requireScreenshot: boolean,
        ) => {
          const key = stateKey(appHandle, windowId);
          const existing = windowStates.get(key);
          if (existing?.observationId && (!requireScreenshot || existing.hasScreenshot)) {
            return existing;
          }
          const { state } = await refreshObservation(appHandle, windowId, app, requireScreenshot);
          return state;
        };

        const handleMethod = async (id: string, method: string, params: Record<string, any> = {}, wantsPrepare = false) => {
          if (method === "getCapabilities") {
            return {
              permissions: { accessibility: true, screenRecording: true },
              sessionLocked: false,
            };
          }

          if (method === "listApps") {
            const list = await collectApps(true);
            return list.map(({ _isolated: _ignored, ...row }) => row);
          }

          if (method === "findApps") {
            const rawQuery = params.query;
            if (typeof rawQuery === "string" && rawQuery.length > 0 && !rawQuery.trim()) {
              throw Object.assign(new Error("Whitespace-only query is not allowed"), { code: "INVALID_QUERY" });
            }
            const q = typeof rawQuery === "string" ? rawQuery.toLowerCase() : "";
            const list = await collectApps(true);
            const matched = q
              ? list.filter((item) => item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q))
              : list;
            return matched.map(({ _isolated: _ignored, ...row }) => ({
              id: row.id,
              identity: row.identity,
              displayName: row.name,
              isRunning: true as const,
              ...(row.pid !== undefined ? { pid: row.pid } : {}),
            }));
          }

          if (method === "getApp") {
            const selector = String(params.selector || "");
            const forceIsolated = selector.startsWith("isolated:");
            const cleanSelector = forceIsolated ? selector.slice("isolated:".length) : selector;
            const list = await collectApps(true);
            const found = list.find((item) => {
              if (forceIsolated && !item._isolated) return false;
              if (item.id === selector || item.identity === selector) return true;
              if (item.pid !== undefined && String(item.pid) === cleanSelector) return true;
              return item.name === cleanSelector || item.name.toLowerCase().includes(cleanSelector.toLowerCase());
            });
            if (!found) {
              throw Object.assign(new Error(`Application not found: ${selector}`), { code: "APP_NOT_FOUND" });
            }
            const appHandle = `linux-app-${++handleCounter}`;
            const authId = createHash("sha256").update(`linux:${found.id}:${found.name}`).digest("hex");
            apps.set(appHandle, {
              pid: found.pid,
              name: found.name,
              isolated: Boolean(found._isolated),
              id: found.id,
            });
            return {
              appHandle,
              name: found.name,
              running: true,
              authorization: {
                id: authId,
                name: found.name,
              },
            };
          }

          if (method === "launchApp") {
            const app = resolveTargetApp(String(params.appHandle));
            return { appHandle: String(params.appHandle), name: app.name, running: true };
          }

          if (method === "listWindows") {
            const app = resolveTargetApp(String(params.appHandle));
            const wins = await fetchWindowsForApp(app);
            return wins.map(({ _pid: _p, ...win }) => win);
          }

          if (method === "getState") {
            const appHandle = String(params.appHandle);
            const app = resolveTargetApp(appHandle);
            const wins = await fetchWindowsForApp(app);
            const cleanWins = wins.map(({ _pid: _p, ...win }) => win);
            const targetWinId = params.windowId !== undefined
              ? String(params.windowId)
              : cleanWins[0]?.windowId;
            if (!targetWinId) {
              throw Object.assign(new Error(`应用「${app.name}」当前没有可见窗口`), { code: "WINDOW_NOT_FOUND" });
            }
            if (!app.pid && wins[0]?._pid) app.pid = wins[0]._pid;

            const { res, state } = await refreshObservation(
              appHandle,
              targetWinId,
              app,
              false,
              params.maxElements,
              params.maxDepth,
            );
            return {
              appHandle,
              windowId: targetWinId,
              focusedWindowId: cleanWins[0]?.windowId ?? null,
              snapshotId: state.observationId!,
              tree: res.result,
              windows: cleanWins,
              truncated: Boolean(res.structuredContent?.truncated),
            };
          }

          if (method === "screenshot") {
            const appHandle = String(params.appHandle);
            const windowId = String(params.windowId);
            const app = resolveTargetApp(appHandle);
            const { img, dims, state } = await refreshObservation(appHandle, windowId, app, true);
            if (!img?.data || !dims) {
              throw Object.assign(new Error("未能截取目标窗口画面（可能不支持无头截屏或窗口不可用）"), { code: "SCREENSHOT_UNAVAILABLE" });
            }
            return {
              mimeType: "image/png" as const,
              data: img.data,
              pixelWidth: dims.width,
              pixelHeight: dims.height,
              windowId,
              bounds: {
                x: state.bounds.x,
                y: state.bounds.y,
                width: dims.width,
                height: dims.height,
              },
              coordinateSpace: "window-pixels" as const,
            };
          }

          if (method === "show") {
            return {
              dispatched: true,
              windowId: params.windowId !== undefined ? String(params.windowId) : null,
              foregroundChanged: false,
            };
          }

          if (method === "activate") {
            // Linux 后台模式下不抢占用户宿主机前台焦点
            return { dispatched: false, foregroundChanged: false };
          }

          // 仅换算给宿主显示的指针，底层操作仍使用原截图坐标。
          const preparePointer = (origin: { x: number; y: number; scale: number } | undefined,
            x: number, y: number, gesture: Record<string, any>) => {
            if (!wantsPrepare || !origin) return;
            const screenX = (v: number) => Math.round(origin.x + v / origin.scale);
            const screenY = (v: number) => Math.round(origin.y + v / origin.scale);
            emitFrame({
              type: "prepare", requestId: id, wait: false,
              pointer: {
                x: screenX(x), y: screenY(y),
                gesture: gesture.kind === "drag"
                  ? { ...gesture, toX: screenX(gesture.toX), toY: screenY(gesture.toY) }
                  : gesture,
              },
            });
          };
          if (method === "mouseMove") {
            const state = windowStates.get(stateKey(String(params.appHandle), String(params.windowId)));
            if (state && typeof params.x === "number" && typeof params.y === "number") {
              const x = params.relative ? params.x * state.bounds.width / 1000 : params.x;
              const y = params.relative ? params.y * state.bounds.height / 1000 : params.y;
              preparePointer(state.cursorOrigin, x, y, { kind: "move" });
            }
            return { dispatched: true, foregroundChanged: false, hoverRoute: "accessibility", systemPointerMoved: false };
          }

          // 以下均属于窗口动作（需要 appHandle + windowId + observation_id）
          const appHandle = String(params.appHandle);
          const app = resolveTargetApp(appHandle);
          let windowId = params.windowId !== undefined ? String(params.windowId) : undefined;
          if (!windowId) {
            const wins = await fetchWindowsForApp(app);
            windowId = wins[0]?.windowId;
            if (!app.pid && wins[0]?._pid) app.pid = wins[0]._pid;
          }
          if (!windowId) {
            throw Object.assign(new Error(`应用「${app.name}」当前没有可操作窗口`), { code: "WINDOW_NOT_FOUND" });
          }

          const hasCoords = (typeof params.x === "number" && typeof params.y === "number")
            || (typeof params.fromX === "number" && typeof params.toX === "number");
          const state = await ensureActionObservation(appHandle, windowId, app, hasCoords);
          const obsId = state.observationId!;
          const pid = state.pid ?? app.pid;
          if (!pid) {
            throw Object.assign(new Error(`应用「${app.name}」缺少有效 PID`), { code: "WINDOW_NOT_FOUND" });
          }

          const toPixels = (x: number, y: number) => params.relative === true
            ? [
                Math.round((x / 1000) * state.bounds.width),
                Math.round((y / 1000) * state.bounds.height),
              ]
            : [Math.round(x), Math.round(y)];

          const consumeObservation = () => {
            state.observationId = undefined;
          };

          if (method === "invoke") {
            const res = await callTool("click", {
              pid,
              window_id: Number(windowId),
              observation_id: obsId,
              element_token: String(params.elementId),
            }, app.isolated);
            consumeObservation();
            if (!res.ok) throw Object.assign(new Error(res.result), { code: "LINUX_CUA_ERROR" });
            return { dispatched: true, foregroundChanged: false };
          }

          if (method === "setValue") {
            const res = await callTool("set_value", {
              pid,
              window_id: Number(windowId),
              observation_id: obsId,
              element_token: String(params.elementId),
              value: typeof params.value === "string" ? params.value : JSON.stringify(params.value ?? ""),
            }, app.isolated);
            consumeObservation();
            if (!res.ok) throw Object.assign(new Error(res.result), { code: "LINUX_CUA_ERROR" });
            return { dispatched: true, foregroundChanged: false };
          }

          if (method === "click") {
            const toolName = params.clickCount === 2
              ? "double_click"
              : params.mouseButton === "right"
                ? "right_click"
                : "click";
            const actionArgs: Record<string, any> = {
              pid,
              window_id: Number(windowId),
              observation_id: obsId,
            };
            if (typeof params.elementId === "string" && params.elementId) {
              actionArgs.element_token = params.elementId;
            } else {
              const [px, py] = toPixels(Number(params.x || 0), Number(params.y || 0));
              actionArgs.x = px;
              actionArgs.y = py;
              preparePointer(state.cursorOrigin, px, py, {
                kind: "click", count: Number(params.clickCount || 1), holdMs: Number(params.holdMs || 0),
              });
            }
            const res = await callTool(toolName, actionArgs, app.isolated);
            consumeObservation();
            if (!res.ok) throw Object.assign(new Error(res.result), { code: "LINUX_CUA_ERROR" });
            return { dispatched: true, foregroundChanged: false };
          }

          if (method === "drag") {
            const [fromX, fromY] = toPixels(Number(params.fromX || 0), Number(params.fromY || 0));
            const [toX, toY] = toPixels(Number(params.toX || 0), Number(params.toY || 0));
            preparePointer(state.cursorOrigin, fromX, fromY, { kind: "drag", toX, toY, durationMs: 300 });
            const res = await callTool("drag", {
              pid,
              window_id: Number(windowId),
              observation_id: obsId,
              from_x: fromX,
              from_y: fromY,
              to_x: toX,
              to_y: toY,
            }, app.isolated);
            consumeObservation();
            if (!res.ok) throw Object.assign(new Error(res.result), { code: "LINUX_CUA_ERROR" });
            return { dispatched: true, foregroundChanged: false };
          }

          if (method === "scroll") {
            const [px, py] = toPixels(Number(params.x || 0), Number(params.y || 0));
            const dy = Number(params.deltaLinesY || 0);
            const dx = Number(params.deltaLinesX || 0);
            const useVertical = Math.abs(dy) >= Math.abs(dx);
            const direction = useVertical ? (dy > 0 ? "up" : "down") : (dx > 0 ? "left" : "right");
            const amount = Math.max(1, Math.abs(useVertical ? dy : dx));
            const res = await callTool("scroll", {
              pid,
              window_id: Number(windowId),
              observation_id: obsId,
              x: px,
              y: py,
              direction,
              amount,
            }, app.isolated);
            consumeObservation();
            if (!res.ok) throw Object.assign(new Error(res.result), { code: "LINUX_CUA_ERROR" });
            return { dispatched: true, foregroundChanged: false };
          }

          if (method === "typeText") {
            const res = await callTool("type_text", {
              pid,
              window_id: Number(windowId),
              observation_id: obsId,
              text: String(params.text ?? ""),
            }, app.isolated);
            consumeObservation();
            if (!res.ok) throw Object.assign(new Error(res.result), { code: "LINUX_CUA_ERROR" });
            return { dispatched: true, foregroundChanged: false };
          }

          if (method === "pressKey") {
            const modifiers = Array.isArray(params.modifiers) ? params.modifiers.map(String).filter(Boolean) : [];
            const key = String(params.key || "");
            const res = modifiers.length > 0
              ? await callTool("hotkey", {
                  pid,
                  window_id: Number(windowId),
                  observation_id: obsId,
                  keys: [...modifiers, key],
                }, app.isolated)
              : await callTool("press_key", {
                  pid,
                  window_id: Number(windowId),
                  observation_id: obsId,
                  key,
                }, app.isolated);
            consumeObservation();
            if (!res.ok) throw Object.assign(new Error(res.result), { code: "LINUX_CUA_ERROR" });
            return { dispatched: true, foregroundChanged: false };
          }

          throw Object.assign(new Error(`Linux CUA 暂不支持方法：${method}`), { code: "UNSUPPORTED_METHOD" });
        };

        let buffer = "";
        let tail = Promise.resolve();
        stdin.on("data", (chunk: Buffer | string) => {
          buffer += chunk.toString();
          let newline = buffer.indexOf("\n");
          while (newline >= 0) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf("\n");
            if (!line) continue;
            tail = tail.then(async () => {
              if (closed) return;
              let frame: any;
              try {
                frame = JSON.parse(line);
              } catch {
                return;
              }
              if (frame?.type === "cancel" || frame?.type === "dispatch") return;
              const id = String(frame?.id || "");
              try {
                const result = await handleMethod(id, String(frame?.method || ""), frame?.params || {}, Boolean(frame?.prepare));
                emitFrame({ id, result });
              } catch (error) {
                emitFrame({ id, error: toCuaError(error) });
              }
            });
          }
        });

        return {
          stdin,
          stdout,
          done: settledPromise,
          close,
          waitForClose: () => settledPromise,
        };
      };

      const linuxGuidance = COMMON_GUIDANCE.replace(
        PLATFORM_INPUT_NOTES,
        "On Linux, Computer Use executes in background window mode or isolated Xvfb/Docker desktop without taking over the system mouse or keyboard. Use launch_isolated_app before cua.getApp('isolated:...') when running an app inside an isolated desktop.\n\n",
      );

      installCua(ctx, config, {
        helperPath: "in-process-linux-cua",
        createChannel,
        heldInputState: false,
        getGuidance: () => linuxGuidance,
        capabilities: CAPABILITIES,
        acceptsPidSelector: true,
        permissionParameters: (_method: string, permission: string) => ({
          permission,
          settingsMessage: "Linux Computer Use operates background windows or the isolated Xvfb/Docker desktop.",
        }),
      });
    },
  };
}
