import type { IsolatedDesktopCursorState } from "../../types";

export function mapPreviewPointToDesktop(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  desktopWidth: number,
  desktopHeight: number,
): { x: number; y: number } | null {
  if (!rect || rect.width <= 0 || rect.height <= 0 || desktopWidth <= 0 || desktopHeight <= 0) {
    return null;
  }
  const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  return {
    x: Math.round(rx * desktopWidth),
    y: Math.round(ry * desktopHeight),
  };
}

export function cursorActionText(cursor: IsolatedDesktopCursorState): string {
  const map: Record<IsolatedDesktopCursorState["action"], string> = {
    move: "移动",
    click: "点击",
    double_click: "双击",
    right_click: "右键",
    drag: "拖拽",
    scroll: "滚动",
    type: "输入",
    hotkey: "快捷键",
  };
  const verb = map[cursor.action] || "操作";
  const detail = String(cursor.label || "")
    .replace(/[\u0000-\u001F\u007F-\u009F\uFFF0-\uFFFF]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return detail ? `AI · ${verb} ${detail}` : `AI · ${verb}`;
}

export function mapDomKeyName(key: string): string {
  const special: Record<string, string> = {
    Enter: "Return",
    Backspace: "BackSpace",
    Tab: "Tab",
    Escape: "Escape",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    Delete: "Delete",
    " ": "space",
  };
  return special[key] || key;
}
