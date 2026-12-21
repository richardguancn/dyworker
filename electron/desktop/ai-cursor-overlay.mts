import type { DesktopCursorActionKind, DesktopCursorEvent } from "./computer-use-runtime.mts";

export interface OverlayWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverlayBrowserWindowLike {
  isDestroyed(): boolean;
  setIgnoreMouseEvents(ignore: boolean, options?: { forward?: boolean }): void;
  setAlwaysOnTop(flag: boolean, level?: string): void;
  setVisibleOnAllWorkspaces?(visible: boolean, options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean }): void;
  setBounds(bounds: OverlayWindowBounds, animate?: boolean): void;
  getBounds?(): OverlayWindowBounds;
  showInactive(): void;
  hide(): void;
  close(): void;
  loadURL(url: string): Promise<void> | void;
  webContents?: {
    executeJavaScript(code: string, userGesture?: boolean): Promise<any>;
  };
}

type Point = { x: number; y: number };
type CursorTarget = Point & { windowId?: number | string };

export interface AiCursorOverlayDeps {
  createWindow?: (options: Record<string, any>) => OverlayBrowserWindowLike | null;
  getWindowOrigin?: (id: number | string) => Point | undefined;
  screenToDipPoint?: (point: Point) => Point;
  getScreenWorkArea?: (point: { x: number; y: number }) => { x: number; y: number; width: number; height: number } | undefined;
  platform?: NodeJS.Platform;
  autoHideMs?: number;
  initialEnabled?: boolean;
}

const OVERLAY_WIDTH = 220;
const OVERLAY_HEIGHT = 120;
const CURSOR_ANCHOR_X = 22;
const CURSOR_ANCHOR_Y = 22;

export function actionLabelForCursor(action: DesktopCursorActionKind, customLabel?: string): string {
  const actionMap: Record<DesktopCursorActionKind, string> = {
    move: "移动",
    click: "点击",
    double_click: "双击",
    right_click: "右键",
    drag: "拖拽",
    scroll: "滚动",
    type: "输入",
    hotkey: "快捷键",
  };
  const verb = actionMap[action] || "操作";
  const detail = String(customLabel || "")
    .replace(/[\u0000-\u001F\u007F-\u009F\uFFF0-\uFFFF]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 14);
  return detail ? `AI · ${verb} ${detail}` : `AI · ${verb}`;
}

export function buildOverlayHtml(): string {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    overflow: hidden; background: transparent; user-select: none;
    pointer-events: none; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  #stage {
    position: relative; width: 100%; height: 100%;
    opacity: 0; transition: opacity 180ms ease;
  }
  #stage.visible { opacity: 1; }
  .ripple {
    position: absolute; left: ${CURSOR_ANCHOR_X}px; top: ${CURSOR_ANCHOR_Y}px;
    width: 14px; height: 14px; border-radius: 999px;
    border: 2px solid #3b82f6; transform: translate(-50%, -50%) scale(0.4);
    opacity: 0; pointer-events: none;
  }
  #stage.pulse .ripple {
    animation: dywPulse 650ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
  }
  @keyframes dywPulse {
    0% { transform: translate(-50%, -50%) scale(0.4); opacity: 0.95; }
    100% { transform: translate(-50%, -50%) scale(2.6); opacity: 0; }
  }
  .pointer {
    position: absolute; left: ${CURSOR_ANCHOR_X - 5}px; top: ${CURSOR_ANCHOR_Y - 3}px;
    transform-origin: 5px 3px;
    filter: drop-shadow(0 2px 6px rgba(15, 23, 42, 0.45));
  }
  .badge {
    position: absolute; left: ${CURSOR_ANCHOR_X + 14}px; top: ${CURSOR_ANCHOR_Y + 14}px;
    padding: 3px 8px; border-radius: 999px;
    background: rgba(15, 23, 42, 0.88); color: #f8fafc;
    border: 1px solid rgba(96, 165, 250, 0.55);
    font-size: 11px; font-weight: 600; line-height: 1.3;
    white-space: nowrap; max-width: 168px; overflow: hidden; text-overflow: ellipsis;
    box-shadow: 0 4px 12px rgba(15, 23, 42, 0.35);
    opacity: 0; transition: opacity 180ms ease;
  }
  .badge.visible { opacity: 1; }
</style>
</head>
<body>
  <div id="stage">
    <div class="ripple"></div>
    <svg class="pointer" width="24" height="24" viewBox="0 0 24 24" fill="none">
      <path d="M5 3L19 11.5L12.6 13.4L9.7 19.5L5 3Z" fill="#3b82f6" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/>
    </svg>
    <div class="badge" id="badge"></div>
  </div>
  <script>
    window.__dywPlaceCursor = function(x, y) {
      const stage = document.getElementById('stage');
      stage.style.left = (x - ${CURSOR_ANCHOR_X}) + 'px';
      stage.style.top = (y - ${CURSOR_ANCHOR_Y}) + 'px';
      const right = window.innerWidth - x;
      const below = window.innerHeight - y;
      stage.querySelector('.pointer').style.transform = 'scale(' + (right < 18 ? -1 : 1) + ',' + (below < 18 ? -1 : 1) + ')';
      const badge = document.getElementById('badge');
      badge.style.transform = 'translate(' + Math.min(0, right - 14 - badge.offsetWidth) + 'px,' + (below < 40 ? -54 : 0) + 'px)';
    };
    window.__dywShowCursor = function(label, pulse, x, y) {
      const stage = document.getElementById('stage');
      const badge = document.getElementById('badge');
      stage.classList.remove('pulse');
      void stage.offsetWidth;
      stage.classList.add('visible');
      if (label) {
        badge.textContent = label;
        badge.classList.add('visible');
      } else {
        badge.classList.remove('visible');
      }
      window.__dywPlaceCursor(x, y);
      if (pulse) stage.classList.add('pulse');
    };
    window.__dywHideLabel = function() {
      document.getElementById('badge').classList.remove('visible');
      document.getElementById('stage').classList.remove('pulse');
    };
    window.__dywHideCursor = function() {
      document.getElementById('badge').classList.remove('visible');
      document.getElementById('stage').classList.remove('visible', 'pulse');
    };
  </script>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export function createAiCursorOverlayController(deps: AiCursorOverlayDeps = {}) {
  const platform = deps.platform ?? process.platform;
  const autoHideMs = deps.autoHideMs ?? 1800;
  let enabled = deps.initialEnabled !== false;
  let disposed = false;
  let overlayWin: OverlayBrowserWindowLike | null = null;
  let readyPromise: Promise<void> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let dragTimer: ReturnType<typeof setTimeout> | undefined;
  let followTimer: ReturnType<typeof setInterval> | undefined;
  let lastPoint: CursorTarget | null = null;

  function screenPoint(target: CursorTarget): Point | undefined {
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) return;
    if (target.windowId === undefined) return target;
    const origin = deps.getWindowOrigin?.(target.windowId);
    if (!origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.y)) return;
    const point = { x: Math.round(origin.x + target.x), y: Math.round(origin.y + target.y) };
    // Windows 要先相加，再按落点所在显示器的缩放换算，跨屏拖拽的两端可能不同。
    return platform === "win32" ? deps.screenToDipPoint?.(point) : point;
  }

  function clampBounds(targetX: number, targetY: number): OverlayWindowBounds {
    let x = Math.round(targetX - CURSOR_ANCHOR_X);
    let y = Math.round(targetY - CURSOR_ANCHOR_Y);
    const workArea = deps.getScreenWorkArea?.({ x: targetX, y: targetY });
    if (workArea) {
      // 让浮窗留在目标屏内，避免跨过接缝后被系统分配给另一块屏幕。
      x = Math.max(workArea.x, Math.min(workArea.x + workArea.width - OVERLAY_WIDTH, x));
      y = Math.max(workArea.y, Math.min(workArea.y + workArea.height - OVERLAY_HEIGHT, y));
    }
    return { x, y, width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT };
  }

  async function ensureWindow(bounds: OverlayWindowBounds): Promise<OverlayBrowserWindowLike | null> {
    if (disposed || !deps.createWindow) return null;
    if (overlayWin && !overlayWin.isDestroyed()) {
      await readyPromise;
      return overlayWin;
    }

    const win = deps.createWindow({
      ...bounds,
      transparent: true,
      frame: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      focusable: false,
      skipTaskbar: true,
      show: false,
      ...(platform === "darwin" ? { type: "panel" } : {}),
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (!win) return null;

    win.setIgnoreMouseEvents(true, { forward: true });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    overlayWin = win;
    readyPromise = Promise.resolve(win.loadURL(buildOverlayHtml())).catch(() => {});
    await readyPromise;
    return win;
  }

  function scheduleLabelHide() {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!overlayWin || overlayWin.isDestroyed()) return;
      overlayWin.webContents?.executeJavaScript("window.__dywHideLabel?.()", false).catch(() => {});
    }, autoHideMs);
    hideTimer.unref?.();
  }

  async function showAt(target: CursorTarget, label: string, pulse: boolean) {
    if (disposed || !enabled) return;
    if (followTimer) clearInterval(followTimer);
    let point = screenPoint(target);
    if (!point) return hide();
    lastPoint = target;
    const bounds = clampBounds(point.x, point.y);
    const win = await ensureWindow(bounds);
    if (!win || win.isDestroyed() || disposed || !enabled || lastPoint !== target) return;
    function place(point: Point, bounds: OverlayWindowBounds) {
      win.setBounds(bounds, false);
      const actual = win.getBounds?.() ?? bounds;
      return [point.x - actual.x, point.y - actual.y];
    }
    const [x, y] = place(point, bounds);
    win.showInactive();
    if (target.windowId !== undefined) {
      // 标签消失后箭头仍然常驻，窗口移屏时只更新位置，不重播点击动画。
      followTimer = setInterval(() => {
        const next = screenPoint(target);
        if (!next || win.isDestroyed()) return hide();
        if (next.x === point.x && next.y === point.y) return;
        point = next;
        const [x, y] = place(next, clampBounds(next.x, next.y));
        win.webContents?.executeJavaScript(`window.__dywPlaceCursor?.(${x}, ${y})`, false).catch(() => {});
      }, 200);
      followTimer.unref?.();
    }
    const safeLabel = JSON.stringify(label);
    await win.webContents?.executeJavaScript(`window.__dywShowCursor?.(${safeLabel}, ${Boolean(pulse)}, ${x}, ${y})`, false).catch(() => {});
    if (label && lastPoint === target) {
      scheduleLabelHide();
    }
  }

  async function reportAction(event: DesktopCursorEvent): Promise<void> {
    if (disposed || !enabled) return;
    // 隔离桌面内的光标在右侧「隔离桌面」预览面板内渲染，不弹到用户物理主桌面
    if (event.isolated) return;
    if (!event.hasScreenCoords && !event.windowRelative) return hide();
    const windowId = event.windowRelative ? event.windowId : undefined;
    if (event.windowRelative && windowId === undefined) return hide();

    if (dragTimer) {
      clearTimeout(dragTimer);
      dragTimer = undefined;
    }

    const label = actionLabelForCursor(event.action, event.label);
    const shouldPulse = event.action !== "move";
    const start = { x: event.x, y: event.y, windowId };
    await showAt(start, label, shouldPulse);
    if (lastPoint !== start) return;

    if (event.action === "drag" && typeof event.toX === "number" && typeof event.toY === "number") {
      const toX = event.toX;
      const toY = event.toY;
      dragTimer = setTimeout(() => {
        void showAt({ x: toX, y: toY, windowId }, label, true);
      }, 220);
      dragTimer.unref?.();
    }
  }

  function hide() {
    if (followTimer) {
      clearInterval(followTimer);
      followTimer = undefined;
    }
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = undefined;
    }
    if (dragTimer) {
      clearTimeout(dragTimer);
      dragTimer = undefined;
    }
    lastPoint = null;
    if (overlayWin && !overlayWin.isDestroyed()) {
      overlayWin.webContents?.executeJavaScript("window.__dywHideCursor?.()", false).catch(() => {});
      overlayWin.hide();
    }
  }

  function setEnabled(next: boolean) {
    const prev = enabled;
    const savedPoint = lastPoint;
    enabled = Boolean(next);
    if (!enabled) {
      hide();
      lastPoint = savedPoint;
    } else if (!prev && savedPoint) {
      void showAt(savedPoint, "", false);
    }
  }

  function isEnabled() {
    return enabled;
  }

  function dispose() {
    disposed = true;
    hide();
    if (overlayWin && !overlayWin.isDestroyed()) {
      try {
        overlayWin.close();
      } catch {
        // 忽略关闭异常
      }
    }
    overlayWin = null;
  }

  return {
    reportAction,
    hide,
    setEnabled,
    isEnabled,
    dispose,
  };
}
