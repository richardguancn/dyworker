import type { OfficialCuaHost } from "../../desktop/official-cua-host.mts";

// IPC 域插件：本机权限、隔离桌面状态、实时画面预览、AI 光标状态及人工接管输入透传。
export function desktopIpcPlugin(deps: {
  trustedHandle: (channel: string, handler: (event: any, payload?: any) => Promise<any>) => void;
  isTrustedRendererUrl: (url: unknown) => boolean;
  macPermissions?: OfficialCuaHost["macPermissions"];
  getIsolatedStatus: () => Promise<any>;
  captureIsolatedFrame: (sessionKey?: string, options?: { maxDimension?: number }) => Promise<any>;
  sendIsolatedInput: (sessionKey: string | undefined, input: any) => Promise<{ ok: boolean; message?: string }>;
  stopIsolatedSession: (sessionKey: string) => Promise<{ ok: boolean }>;
  isAiCursorEnabled: () => boolean;
  setAiCursorEnabled: (enabled: boolean) => void;
}) {
  return {
    name: "ipc:desktop",
    apply() {
      const {
        trustedHandle,
        isTrustedRendererUrl,
        getIsolatedStatus,
        captureIsolatedFrame,
        sendIsolatedInput,
        stopIsolatedSession,
        isAiCursorEnabled,
        setAiCursorEnabled,
      } = deps;

      trustedHandle("computer-use:mac-permissions", async (event, payload) => {
        if (!isTrustedRendererUrl(event.senderFrame?.url)) throw new Error("请求来源无效");
        if (!deps.macPermissions) throw new Error("当前版本不支持 macOS 桌面操作权限设置");
        const request = payload?.request;
        if (request !== undefined && request !== "accessibility" && request !== "screenRecording") {
          throw new Error("未知的 macOS 权限");
        }
        return deps.macPermissions(request, typeof payload?.locale === "string" ? payload.locale : undefined);
      });

      trustedHandle("isolated-desktop:status", async (event) => {
        if (!isTrustedRendererUrl(event.senderFrame?.url)) {
          return { ok: false, error: "请求来源无效" };
        }
        try {
          const status = await getIsolatedStatus();
          return {
            ok: true,
            ...status,
            aiCursorOverlay: isAiCursorEnabled(),
          };
        } catch (error: any) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      });

      trustedHandle("isolated-desktop:capture-frame", async (event, payload) => {
        if (!isTrustedRendererUrl(event.senderFrame?.url)) {
          return { ok: false, error: "请求来源无效" };
        }
        const sessionKey = typeof payload?.sessionKey === "string" ? payload.sessionKey : undefined;
        const maxDimension = Number(payload?.maxDimension);
        return captureIsolatedFrame(
          sessionKey,
          Number.isFinite(maxDimension) && maxDimension > 0 ? { maxDimension } : undefined,
        );
      });

      trustedHandle("isolated-desktop:input", async (event, payload) => {
        if (!isTrustedRendererUrl(event.senderFrame?.url)) {
          return { ok: false, message: "请求来源无效" };
        }
        if (!payload?.input || typeof payload.input !== "object") {
          return { ok: false, message: "缺少输入事件" };
        }
        const sessionKey = typeof payload?.sessionKey === "string" ? payload.sessionKey : undefined;
        return sendIsolatedInput(sessionKey, payload.input);
      });

      trustedHandle("isolated-desktop:stop-session", async (event, payload) => {
        if (!isTrustedRendererUrl(event.senderFrame?.url)) {
          return { ok: false, error: "请求来源无效" };
        }
        const sessionKey = String(payload?.sessionKey || "");
        if (!sessionKey) return { ok: false, error: "缺少会话标识" };
        return stopIsolatedSession(sessionKey);
      });

      trustedHandle("isolated-desktop:set-cursor-overlay", async (event, payload) => {
        if (!isTrustedRendererUrl(event.senderFrame?.url)) {
          return { ok: false, error: "请求来源无效" };
        }
        setAiCursorEnabled(payload?.enabled !== false);
        return { ok: true, aiCursorOverlay: isAiCursorEnabled() };
      });
    },
  };
}
