import { createRequire } from "node:module";

type Koffi = typeof import("koffi");
type ReadOrigin = (id: number) => { x: number; y: number } | undefined;

function macWindowOrigin(koffi: Koffi): ReadOrigin {
  const cg = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
  const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
  const copyInfo = cg.func("void *CGWindowListCopyWindowInfo(uint32_t, uint32_t)");
  const count = cf.func("long CFArrayGetCount(void *)");
  const first = cf.func("void *CFArrayGetValueAtIndex(void *, long)");
  const value = cf.func("void *CFDictionaryGetValue(void *, void *)");
  const release = cf.func("void CFRelease(void *)");
  const boundsKey = koffi.decode(cg.symbol("kCGWindowBounds"), "void *");
  const visibleKey = koffi.decode(cg.symbol("kCGWindowIsOnscreen"), "void *");
  const isTrue = cf.func("uint8_t CFBooleanGetValue(void *)");
  const readRect = cg.func("bool CGRectMakeWithDictionaryRepresentation(void *, void *)");

  return (id) => {
    // kCGWindowListOptionIncludingWindow 只查询目标窗口，返回值和 macOS 输入都以点为单位。
    const list = copyInfo(1 << 3, id);
    if (!list) return;
    try {
      if (!count(list)) return;
      const row = first(list, 0);
      const visible = value(row, visibleKey);
      if (!visible || !isTrue(visible)) return;
      const bounds = value(row, boundsKey);
      const rect = new Float64Array(4);
      if (bounds && readRect(bounds, rect)) return { x: rect[0], y: rect[1] };
    } finally {
      release(list);
    }
  };
}

function windowsWindowOrigin(koffi: Koffi): ReadOrigin {
  const user = koffi.load("user32.dll");
  const dwm = koffi.load("dwmapi.dll");
  const visible = user.func("int __stdcall IsWindowVisible(uintptr_t)");
  const minimized = user.func("int __stdcall IsIconic(uintptr_t)");
  const attribute = dwm.func("int __stdcall DwmGetWindowAttribute(uintptr_t, uint32_t, void *, uint32_t)");
  const getRect = user.func("int __stdcall GetWindowRect(uintptr_t, void *)");
  return (id) => {
    if (!visible(id) || minimized(id)) return;
    // 与 Windows 操作使用同一可见窗框，去掉透明的调整大小边框。坐标仍为物理像素。
    const rect = new Int32Array(4);
    if (attribute(id, 9, rect, rect.byteLength) === 0 || getRect(id, rect)) {
      return { x: rect[0], y: rect[1] };
    }
  };
}

let readOrigin: ReadOrigin | undefined;

export function getCursorWindowOrigin(windowId: number | string) {
  if (process.platform !== "darwin" && process.platform !== "win32") return;
  const id = Number(windowId);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 0xffffffff) return;
  if (!readOrigin) {
    try {
      const koffi: Koffi = createRequire(import.meta.url)("koffi");
      readOrigin = process.platform === "darwin" ? macWindowOrigin(koffi) : windowsWindowOrigin(koffi);
    } catch {
      // 系统查询不可用时不猜测位置，也不阻塞桌面操作。
      readOrigin = () => undefined;
    }
  }
  return readOrigin(id);
}
