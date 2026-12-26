// 客户端 OAuth 状态管理与宿主事件桥接（按插件实例隔离，不设全局单例）。
import { useSyncExternalStore } from "react";

export interface OAuthUser {
  sub?: string;
  name?: string;
  department?: string;
  phone?: string;
}

export interface OAuthState {
  status: "logged-out" | "logging-in" | "logged-in" | "renewing";
  user?: OAuthUser;
  expiresAt?: number;
  issuer?: string;
  lastError?: string;
  cancelled?: boolean;
  persistenceWarning?: string;
}

export function hasAccount(status: OAuthState["status"] | null) {
  return status === "logged-in" || status === "renewing";
}

export interface OAuthConfig {
  issuer: string;
  clientId: string;
}

export interface OAuthStoreSnapshot {
  state: OAuthState;
  config: OAuthConfig;
  accountDialogOpen: boolean;
  loaded: boolean;
}

export const DEFAULT_CONFIG: OAuthConfig = {
  issuer: "",
  clientId: "",
};

export function isAuthConfigured(config?: OAuthConfig | null): boolean {
  return Boolean(config?.issuer?.trim() && config?.clientId?.trim());
}

const OAUTH_STYLE_ID = "dyworker-oauth-styles";
const OAUTH_CSS = `
.reference-layout .rail-auth {
  display: flex;
  border: 0;
  padding: 4px;
  background: transparent;
  cursor: pointer;
  border-radius: 50%;
}
.account-settings-panel label {
  display: block;
  margin-bottom: 10px;
}
.account-status-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  margin-bottom: 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card);
}
.account-status-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.account-status-copy small {
  color: var(--muted);
  font-size: 12px;
}
.account-detail {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 12px;
}
.account-detail-row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 7px 2px;
  border-bottom: 1px solid var(--border);
  font-size: 13.5px;
}
.account-detail-row > span {
  flex: none;
  color: var(--muted);
}
.account-detail-row .account-sub {
  font-weight: 400;
  color: var(--muted);
  word-break: break-all;
}
.account-dialog {
  max-width: 440px;
}
.account-error {
  color: #b3564d;
}
.account-settings-panel .settings-actions,
.account-dialog .settings-actions {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 6px;
}
.account-dialog .settings-actions {
  justify-content: flex-end;
}
`;

export function maskPhone(phone?: string): string {
  const digits = String(phone || "").trim();
  return digits.length >= 7 ? `${digits.slice(0, 3)}****${digits.slice(-4)}` : digits;
}

function injectStyles(): () => void {
  if (typeof document === "undefined" || !document.head) return () => {};
  let style = document.getElementById(OAUTH_STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = OAUTH_STYLE_ID;
    style.textContent = OAUTH_CSS;
    document.head.appendChild(style);
  }
  return () => {
    const existing = document.getElementById(OAUTH_STYLE_ID);
    existing?.remove();
  };
}

export function createOAuthClientStore(ctx: any) {
  let snapshot: OAuthStoreSnapshot = {
    state: { status: "logged-out" },
    config: { ...DEFAULT_CONFIG },
    accountDialogOpen: false,
    loaded: false,
  };
  let previousStatus: OAuthState["status"] | null = null;
  let disposed = false;
  const listeners = new Set<() => void>();

  const emitChange = () => {
    for (const listener of [...listeners]) listener();
  };

  const applyStateUpdate = (nextState: OAuthState, fromEvent = false) => {
    if (!nextState || typeof nextState !== "object") return;
    if (fromEvent) {
      if (previousStatus === "logging-in" && nextState.status === "logged-in") {
        ctx.shellUi?.notify?.(`已登录：${nextState.user?.name || nextState.user?.sub || "统一身份"}`);
      } else if (previousStatus === "logging-in" && nextState.status === "logged-out" && nextState.cancelled) {
        ctx.shellUi?.notify?.("已取消登录");
      } else if (previousStatus === "logging-in" && nextState.status === "logged-out" && nextState.lastError) {
        ctx.shellUi?.notify?.(`登录失败：${nextState.lastError}`);
      } else if (hasAccount(previousStatus) && nextState.status === "logged-out") {
        ctx.shellUi?.notify?.(nextState.lastError || "已登出");
      }
      if (nextState.persistenceWarning) ctx.shellUi?.notify?.(nextState.persistenceWarning);
    }
    previousStatus = nextState.status;
    snapshot = {
      ...snapshot,
      state: nextState,
      accountDialogOpen: hasAccount(nextState.status) && snapshot.accountDialogOpen,
    };
    emitChange();
  };

  async function refreshState() {
    try {
      const response = await fetch("/api/auth/state");
      if (!response.ok || disposed) return;
      const body = await response.json().catch(() => null);
      if (disposed || !body?.ok) return;
      snapshot = {
        ...snapshot,
        state: body.state || snapshot.state,
        config: body.config ? { ...DEFAULT_CONFIG, ...body.config } : snapshot.config,
        loaded: true,
      };
      if (previousStatus === null && body.state?.status) previousStatus = body.state.status;
      emitChange();
    } catch {
      // 初始拉取失败时保持默认未登录态，等待后续事件推送或手动操作重试
    }
  }

  ctx.effect(() => injectStyles());
  ctx.effect(() => {
    disposed = false;
    const off = ctx.pluginEvents?.on?.("auth:changed", (payload: unknown) => {
      if (!disposed && payload && typeof payload === "object") {
        applyStateUpdate(payload as OAuthState, true);
      }
    });
    void refreshState();
    return () => {
      disposed = true;
      off?.();
      listeners.clear();
    };
  });

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    openAccountDialog() {
      if (!hasAccount(snapshot.state.status)) return;
      snapshot = { ...snapshot, accountDialogOpen: true };
      emitChange();
    },
    closeAccountDialog() {
      if (!snapshot.accountDialogOpen) return;
      snapshot = { ...snapshot, accountDialogOpen: false };
      emitChange();
    },
    openAccountSettings() {
      snapshot = { ...snapshot, accountDialogOpen: false };
      emitChange();
      ctx.shellUi?.openSettings?.("account");
    },
    async startLogin() {
      if (!isAuthConfigured(snapshot.config)) {
        ctx.shellUi?.notify?.("请先在「设置 → 账户」配置认证服务地址与 Client ID");
        ctx.shellUi?.openSettings?.("account");
        return { ok: false, error: "请先配置认证服务地址与 Client ID" };
      }
      ctx.shellUi?.notify?.("已打开系统浏览器，请完成登录授权");
      try {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        const result = await response.json().catch(() => ({ ok: false, error: "登录请求响应无效" }));
        if (!result?.ok && result?.error && !result?.cancelled && snapshot.state.status !== "logging-in") {
          ctx.shellUi?.notify?.(result.error);
        }
        await refreshState();
        return result;
      } catch (error: any) {
        const message = String(error?.message || error || "发起登录失败");
        ctx.shellUi?.notify?.(message);
        return { ok: false, error: message };
      }
    },
    async cancelLogin() {
      try {
        const response = await fetch("/api/auth/cancel", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        const result = await response.json().catch(() => ({ ok: false, error: "取消登录失败" }));
        if (result && !result.ok) ctx.shellUi?.notify?.(result.error || "没有正在进行的登录");
        await refreshState();
        return result;
      } catch (error: any) {
        const message = String(error?.message || error || "取消登录失败");
        ctx.shellUi?.notify?.(message);
        return { ok: false, error: message };
      }
    },
    async logout() {
      snapshot = { ...snapshot, accountDialogOpen: false };
      emitChange();
      try {
        const response = await fetch("/api/auth/logout", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        const result = await response.json().catch(() => ({ ok: false, error: "登出失败" }));
        if (result && !result.ok) ctx.shellUi?.notify?.(result.error || "登出失败");
        await refreshState();
        return result;
      } catch (error: any) {
        const message = String(error?.message || error || "登出失败");
        ctx.shellUi?.notify?.(message);
        return { ok: false, error: message };
      }
    },
    async saveConfig(next: OAuthConfig): Promise<{ ok: boolean; error?: string; config?: OAuthConfig }> {
      try {
        const response = await fetch("/api/auth/config", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(next),
        });
        const body = await response.json().catch(() => ({ ok: false, error: "保存配置失败" }));
        if (!response.ok || !body?.ok) {
          const err = body?.error || "保存账户配置失败";
          ctx.shellUi?.notify?.(err);
          return { ok: false, error: err };
        }
        snapshot = { ...snapshot, config: body.config };
        emitChange();
        ctx.shellUi?.notify?.("账户配置已保存");
        return { ok: true, config: body.config };
      } catch (error: any) {
        const err = String(error?.message || error || "保存账户配置失败");
        ctx.shellUi?.notify?.(err);
        return { ok: false, error: err };
      }
    },
    notify(message: string) {
      ctx.shellUi?.notify?.(message);
    },
  };
}

export type OAuthClientStore = ReturnType<typeof createOAuthClientStore>;

export function useOAuthStore(store: OAuthClientStore): OAuthStoreSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
