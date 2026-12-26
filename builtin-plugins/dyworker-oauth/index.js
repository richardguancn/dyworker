// DYWorker 统一身份认证插件（主机半边）：
// - 通过 ctx.provide("auth", authService) 向宿主及其他插件提供抽象认证服务
// - 注册 /api/auth/* 路由供渲染端调用（绝不向渲染端暴露 access_token 明文）
// - 通过 ctx.connection.emit("auth:changed", state) 实时推送登录态变化
// - 监听 host/window-focus、host/power-resume、host/screen-unlock 维持会话活性
// - 监听 command/resolve-env waterfall 为业务技能安全注入环境变量凭证
import { createOidcAuthManager } from "./oidc-manager.js";
import { createOAuthStorage } from "./storage-adapter.js";
import { createCommandEnvResolver } from "./command-env.js";

export const name = "dyworker-oauth";
export const inject = ["storage", "window", "connection"];

export function apply(ctx, pluginConfig = {}) {
  const store = createOAuthStorage(ctx.storage, pluginConfig);
  const listeners = new Set();
  let disposed = false;

  const manager = createOidcAuthManager({
    openExternal: (url) => ctx.window.shell.openExternal(url),
    readCredentials: () => store.readCredentials(),
    writeCredentials: (credentials) => store.writeCredentials(credentials),
    clearCredentials: () => store.clearCredentials(),
    onLoginSuccess: () => ctx.window.focus(),
    notify: (state) => {
      ctx.connection.emit("auth:changed", state);
      for (const listener of [...listeners]) {
        try {
          listener(state);
        } catch (error) {
          console.error("[oauth] 状态订阅处理失败：", error);
        }
      }
    },
  });

  ctx.effect(() => () => {
    disposed = true;
    listeners.clear();
    manager.shutdown();
  });

  const authService = {
    provider: "oidc",
    getState: () => manager.getState(),
    checkSession: () => manager.checkSession(),
    async startLogin(override = {}) {
      const config = await store.readConfig();
      const issuer = override?.issuer ? String(override.issuer).trim() : config.issuer;
      const clientId = override?.clientId ? String(override.clientId).trim() : config.clientId;
      if (!issuer || !clientId) {
        return { ok: false, error: "请先在「设置 → 账户」配置认证服务地址（Issuer）和 Client ID" };
      }
      return manager.startLogin({ issuer, clientId });
    },
    cancelLogin: (reason) => manager.cancelLogin(reason),
    logout: () => manager.logout(),
    getValidAccessToken: () => manager.getValidAccessToken(),
    getConfig: () => store.readConfig(),
    saveConfig: (patch) => store.saveConfig(patch),
    onChange(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  ctx.provide("auth", authService);

  // HTTP 路由（仅传递脱敏后的状态与非敏感配置，token 不出主进程）
  ctx.effect(() => ctx.connection.fetch.register({
    path: "/api/auth/state",
    methods: ["GET"],
    fetch: async () => Response.json({
      ok: true,
      state: manager.getState(),
      config: await store.readConfig(),
    }),
  }));

  ctx.effect(() => ctx.connection.fetch.register({
    path: "/api/auth/login",
    methods: ["POST"],
    fetch: async (request) => {
      try {
        const body = await request.json().catch(() => ({}));
        const result = await authService.startLogin(body);
        return Response.json(result, { status: result.ok ? 200 : 400 });
      } catch (error) {
        return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 400 });
      }
    },
  }));

  ctx.effect(() => ctx.connection.fetch.register({
    path: "/api/auth/cancel",
    methods: ["POST"],
    fetch: async () => Response.json(authService.cancelLogin()),
  }));

  ctx.effect(() => ctx.connection.fetch.register({
    path: "/api/auth/logout",
    methods: ["POST"],
    fetch: async () => {
      try {
        const result = await authService.logout();
        return Response.json(result);
      } catch (error) {
        return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 500 });
      }
    },
  }));

  ctx.effect(() => ctx.connection.fetch.register({
    path: "/api/auth/config",
    methods: ["GET", "POST"],
    fetch: async (request) => {
      if (request.method === "GET") {
        return Response.json({ ok: true, config: await store.readConfig() });
      }
      try {
        const body = await request.json().catch(() => ({}));
        const config = await store.saveConfig({
          issuer: body?.issuer,
          clientId: body?.clientId,
          ...(body?.commandEnvRules !== undefined ? { commandEnvRules: body.commandEnvRules } : {}),
        });
        return Response.json({ ok: true, config });
      } catch (error) {
        return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 400 });
      }
    },
  }));

  // 应用就绪（safeStorage 可用）与系统焦点/唤醒/解锁时检查并恢复凭证
  const checkAuthSession = () => {
    void manager.checkSession().catch((error) => {
      console.log(`[auth] 登录态检查失败：${error instanceof Error ? error.message : String(error)}`);
    });
  };
  ctx.on("host/app-ready", checkAuthSession);
  ctx.on("host/window-focus", checkAuthSession);
  ctx.on("host/power-resume", checkAuthSession);
  ctx.on("host/screen-unlock", checkAuthSession);

  // 命令执行前的业务技能凭证安全注入（Cordis waterfall 事件）
  const resolveCommandEnv = createCommandEnvResolver({
    getValidAccessToken: () => manager.getValidAccessToken(),
    getState: () => manager.getState(),
    getConfig: () => store.readConfig(),
  });
  ctx.on("command/resolve-env", async (command, current, next) => {
    const resolved = await resolveCommandEnv(command);
    if (!resolved) return next();
    if (resolved.error) return resolved;
    const merged = { ...(current || {}), env: { ...(current?.env || {}), ...(resolved.env || {}) } };
    const rest = await next();
    if (rest?.error) return rest;
    return rest?.env ? { env: { ...merged.env, ...rest.env } } : merged;
  });

  // 异步恢复上次登录态（不阻塞插件激活）
  // 先迁移旧版账户配置，避免模型设置读盘迁移时覆盖旧字段。
  void store.readConfig().then(() => {
    if (!disposed && ctx.storage.isReady?.() !== false) return manager.init();
  }).catch((error) => {
    console.log(`[auth] 登录态恢复失败：${error instanceof Error ? error.message : String(error)}`);
  });
}
