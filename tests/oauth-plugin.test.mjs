// OAuth 统一身份认证 Cordis 插件集成测试（通用脱敏版）：
// 覆盖默认停用、手动启用后 ctx.auth 服务暴露、/api/auth/* 路由与脱敏边界、
// 未配置时引导配置、commandEnvRules 配置与环境变量注入、
// 历史 settings.json + auth-credentials.json 无感迁移、宿主事件与纤维级隔离、
// 客户端半边 bundle 插槽与事件订阅、以及 safeStorage 延迟就绪恢复。
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createHost, disposeHost } from "../electron/host/context.mts";
import { ClientPluginHost } from "../src/pluginRuntime/clientHost.ts";
import { createClientRuntime } from "../src/pluginRuntime/index.ts";

const BUILTIN_PLUGINS_DIR = path.resolve("builtin-plugins");
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${plain}`, "utf8"),
    decryptString: (buf) => {
      const text = Buffer.from(buf).toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("密文损坏");
      return text.slice(4);
    },
  };
}

async function makeTmpDir(t, tag) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dyworker-oauth-plugin-${tag}-`));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

async function enableOauthByDefault(dir) {
  const profileDir = path.join(dir, "plugins");
  await fs.mkdir(profileDir, { recursive: true });
  await fs.writeFile(
    path.join(profileDir, "dyworker.bundles.json"),
    JSON.stringify({
      version: 1,
      bundles: [],
      overrides: { "dyworker-oauth": { disabled: false } },
    }),
    "utf8",
  );
}

test("dyworker-oauth 默认停用：不挂载 ctx.auth，也不暴露 /api/auth/* 路由", async (t) => {
  const dir = await makeTmpDir(t, "default-disabled");
  const ctx = await createHost({
    userDataDir: dir,
    builtinPluginsDir: BUILTIN_PLUGINS_DIR,
    mountPlugins: true,
    safeStorage: fakeSafeStorage(),
    contracts: { ipcRegister: () => {}, ipcUnregister: () => {}, getWebContents: () => [] },
  });
  t.after(() => disposeHost(ctx));

  await settle();
  const entry = ctx.plugins.entries().find((item) => item.id === "dyworker-oauth");
  assert.ok(entry, "dyworker-oauth 应被扫描为内置插件");
  assert.equal(entry.builtin, true);
  assert.equal(entry.disabled, true);
  assert.equal(entry.active, false);
  assert.equal(ctx.get("auth"), undefined);
  const res = await ctx.connection.dispatch({ path: "/api/auth/state", method: "GET" });
  assert.equal(res.status, 404);
});

test("dyworker-oauth 启用后：提供 ctx.auth、/api/auth/* 路由、配置校验与停用彻底隔离", async (t) => {
  const dir = await makeTmpDir(t, "lifecycle");
  const broadcasted = [];
  let focused = 0;
  const ctx = await createHost({
    userDataDir: dir,
    builtinPluginsDir: BUILTIN_PLUGINS_DIR,
    mountPlugins: true,
    safeStorage: fakeSafeStorage(),
    contracts: {
      ipcRegister: () => {},
      ipcUnregister: () => {},
      showMainWindow: () => { focused += 1; },
      shell: { openExternal: async () => true },
      getWebContents: () => [{
        isDestroyed: () => false,
        send: (channel, payload) => broadcasted.push({ channel, payload }),
      }],
    },
  });

  try {
    const enabledFirst = await ctx.plugins.setEnabled("dyworker-oauth", true);
    assert.equal(enabledFirst.ok, true);
    await settle();

    const auth = ctx.get("auth");
    assert.ok(auth, "启用内置插件后应提供 ctx.auth 服务");
    assert.equal(auth.provider, "oidc");
    assert.equal(auth.getState().status, "logged-out");

    // 初始配置默认置空，且不暴露任何 token 接口
    const stateRes = await ctx.connection.dispatch({ path: "/api/auth/state", method: "GET" });
    assert.equal(stateRes.status, 200);
    const stateBody = JSON.parse(stateRes.body);
    assert.equal(stateBody.ok, true);
    assert.equal(stateBody.state.status, "logged-out");
    assert.equal(stateBody.config.issuer, "");
    assert.equal(stateBody.config.clientId, "");
    assert.deepEqual(stateBody.config.commandEnvRules, []);

    const routes = ctx.connection.list();
    assert.ok(routes.some((r) => r.includes("/api/auth/state")));
    assert.ok(!routes.some((r) => r.includes("access-token")), "token 不得经 HTTP 路由暴露");

    // 未配置 issuer / clientId 时调用登录返回 400 与友好引导提示
    const unconfiguredLogin = await ctx.connection.dispatch({
      path: "/api/auth/login",
      method: "POST",
      body: JSON.stringify({}),
    });
    assert.equal(unconfiguredLogin.status, 400);
    assert.match(JSON.parse(unconfiguredLogin.body).error || "", /设置 → 账户/);

    // 保存通用配置与自定义命令注入规则
    const cfgRes = await ctx.connection.dispatch({
      path: "/api/auth/config",
      method: "POST",
      body: JSON.stringify({
        issuer: "https://idp.example.com/",
        clientId: "client-demo-01",
        commandEnvRules: [{
          skillName: "demo-biz-query",
          pattern: "demo-biz-query[/\\\\]scripts[/\\\\]query\\.py",
          tokenEnv: "DEMO_BIZ_TOKEN",
          apiBaseEnv: "DEMO_BIZ_API_BASE",
          apiBaseSuffix: "/api/v1",
        }],
      }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgBody = JSON.parse(cfgRes.body);
    assert.equal(cfgBody.config.issuer, "https://idp.example.com");
    assert.equal(cfgBody.config.clientId, "client-demo-01");
    assert.equal(cfgBody.config.commandEnvRules.length, 1);

    // 非法 issuer 拒绝
    const badCfg = await ctx.connection.dispatch({
      path: "/api/auth/config",
      method: "POST",
      body: JSON.stringify({ issuer: "ftp://bad", clientId: "c" }),
    });
    assert.equal(badCfg.status, 400);

    // 未登录时命令命中配置规则应返回友好中文提示
    const envBlocked = await ctx.waterfall(
      "command/resolve-env",
      "python3 ~/.dyworker/skills/demo-biz-query/scripts/query.py --q test",
      null,
      () => null,
    );
    assert.match(envBlocked?.error || "", /需要统一身份认证登录态/);

    // 未命中规则的命令放行
    const envMiss = await ctx.waterfall("command/resolve-env", "ls -la", null, () => null);
    assert.equal(envMiss, null);

    // 停用插件：服务摘除、路由 404、命令钩子摘除
    const disabled = await ctx.plugins.setEnabled("dyworker-oauth", false);
    assert.equal(disabled.ok, true);
    await settle();
    assert.equal(ctx.get("auth"), undefined, "停用后 ctx.auth 应随 fiber 摘除");
    const afterDisableRoute = await ctx.connection.dispatch({ path: "/api/auth/state", method: "GET" });
    assert.equal(afterDisableRoute.status, 404, "停用后 /api/auth/state 应返回 404");
    const afterDisableEnv = await ctx.waterfall(
      "command/resolve-env",
      "python3 ~/.dyworker/skills/demo-biz-query/scripts/query.py",
      null,
      () => null,
    );
    assert.equal(afterDisableEnv, null, "停用后 command/resolve-env 监听器应摘除");

    // 重新启用：恢复服务、路由与先前保存的配置
    const enabled = await ctx.plugins.setEnabled("dyworker-oauth", true);
    assert.equal(enabled.ok, true);
    await settle();
    const restoredAuth = ctx.get("auth");
    assert.ok(restoredAuth, "重新启用后应恢复 ctx.auth 服务");
    const restoredCfg = await restoredAuth.getConfig();
    assert.equal(restoredCfg.issuer, "https://idp.example.com");
    assert.equal(restoredCfg.clientId, "client-demo-01");
    assert.equal(restoredCfg.commandEnvRules.length, 1);
    assert.equal(focused, 0);
  } finally {
    await disposeHost(ctx);
  }
});

test("dyworker-oauth 首次启动无感迁移历史 settings.json 与加密 auth-credentials.json，并支持技能环境变量注入", async (t) => {
  const dir = await makeTmpDir(t, "migrate");
  const safe = fakeSafeStorage();
  await enableOauthByDefault(dir);

  // 预置旧版 settings.json 与加密的 auth-credentials.json
  await fs.writeFile(
    path.join(dir, "settings.json"),
    JSON.stringify({
      endpoint: "https://api.example.com",
      model: "gpt-4o",
      authIssuer: "https://legacy-sso.example.com/",
      authClientId: "legacy-client-99",
    }),
    "utf8",
  );
  const futureExp = Date.now() + 30 * 60_000;
  await fs.writeFile(
    path.join(dir, "auth-credentials.json"),
    JSON.stringify({
      accessToken: safe.encryptString("access-secret-token").toString("base64"),
      accessTokenEncrypted: true,
      refreshToken: safe.encryptString("refresh-secret-token").toString("base64"),
      refreshTokenEncrypted: true,
      idToken: safe.encryptString("id-secret-token").toString("base64"),
      idTokenEncrypted: true,
      expiresAt: futureExp,
      issuer: "https://legacy-sso.example.com",
      clientId: "legacy-client-99",
      user: { sub: "u-1001", name: "张工", department: "研发部", phone: "13800138000" },
    }),
    "utf8",
  );

  const broadcasted = [];
  const ctx = await createHost({
    userDataDir: dir,
    builtinPluginsDir: BUILTIN_PLUGINS_DIR,
    mountPlugins: true,
    safeStorage: safe,
    contracts: {
      ipcRegister: () => {},
      ipcUnregister: () => {},
      getWebContents: () => [{
        isDestroyed: () => false,
        send: (channel, payload) => broadcasted.push({ channel, payload }),
      }],
    },
  });

  try {
    await settle(60);
    const auth = ctx.get("auth");
    assert.ok(auth);
    const config = await auth.getConfig();
    assert.equal(config.issuer, "https://legacy-sso.example.com");
    assert.equal(config.clientId, "legacy-client-99");

    const state = auth.getState();
    assert.equal(state.status, "logged-in");
    assert.equal(state.user?.name, "张工");
    assert.equal(state.user?.department, "研发部");

    // 验证凭证已迁移落盘到插件隔离目录
    const migratedCreds = JSON.parse(
      await fs.readFile(path.join(dir, "plugins", "data", "dyworker-oauth", "credentials.json"), "utf8"),
    );
    assert.equal(migratedCreds.accessTokenEncrypted, true);
    assert.equal(migratedCreds.issuer, "https://legacy-sso.example.com");

    // 触发通用宿主生命周期事件应推送最新登录态
    const beforeCount = broadcasted.length;
    ctx.emit("host/window-focus");
    await settle();
    assert.ok(
      broadcasted.slice(beforeCount).some((item) => item.channel === "plugin-events:emit" && item.payload?.topic === "auth:changed"),
      "host/window-focus 应触发插件检查并经通用事件通道广播 auth:changed",
    );

    // 配置命令环境变量注入规则后验证注入
    await auth.saveConfig({
      commandEnvRules: [{
        skillName: "demo-biz-query",
        pattern: "demo-biz-query[/\\\\]scripts[/\\\\]query\\.py",
        tokenEnv: "DEMO_BIZ_TOKEN",
        apiBaseEnv: "DEMO_BIZ_API_BASE",
        apiBaseSuffix: "/api/v1",
      }],
    });
    const envResult = await ctx.waterfall(
      "command/resolve-env",
      "python3 /skills/demo-biz-query/scripts/query.py --keyword test",
      null,
      () => null,
    );
    assert.deepEqual(envResult, {
      env: {
        DEMO_BIZ_TOKEN: "access-secret-token",
        DEMO_BIZ_API_BASE: "https://legacy-sso.example.com/api/v1",
      },
    });
    const nonScript = await ctx.waterfall("command/resolve-env", "cd /skills/demo-biz-query && env", null, () => null);
    assert.equal(nonScript, null, "未调用脚本的命令不得注入令牌");

    // 验证登出时同时清理插件与历史凭证，避免重启复活
    await auth.logout();
    assert.equal(auth.getState().status, "logged-out");
    const legacyAfterLogout = JSON.parse(await fs.readFile(path.join(dir, "auth-credentials.json"), "utf8"));
    assert.deepEqual(legacyAfterLogout, {});
  } finally {
    await disposeHost(ctx);
  }
});

test("dyworker-oauth 客户端 bundle：向宿主注册三个插槽、未配置引导设置并在卸载时自动回收", async (t) => {
  const bundleCode = await fs.readFile(path.join(BUILTIN_PLUGINS_DIR, "dyworker-oauth", "client.js"), "utf8");
  const fakeTarget = {
    fetch: async () => new Response(
      JSON.stringify({ ok: true, state: { status: "logged-out" }, config: { issuer: "", clientId: "" } }),
      { status: 200 },
    ),
  };
  const runtime = createClientRuntime({ target: fakeTarget });
  let pluginEventHandler = null;
  const notices = [];
  const openedTabs = [];

  fakeTarget.dyworker = {
    onPluginEvent: (cb) => {
      pluginEventHandler = cb;
      return () => { pluginEventHandler = null; };
    },
    pluginApiFetch: async () => ({
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ok: true,
        state: { status: "logged-out" },
        config: { issuer: "", clientId: "" },
      }),
    }),
  };

  const prevWindow = globalThis.window;
  const prevDyworker = globalThis.dyworker;
  const prevFetch = globalThis.fetch;
  globalThis.window = fakeTarget;
  globalThis.dyworker = fakeTarget.dyworker;
  globalThis.fetch = fakeTarget.fetch;
  t.after(() => {
    globalThis.window = prevWindow;
    globalThis.dyworker = prevDyworker;
    globalThis.fetch = prevFetch;
  });

  vm.runInNewContext(bundleCode, {
    window: fakeTarget,
    console,
    setTimeout,
    clearTimeout,
  });

  const record = runtime.loader.bundles_().find((b) => b.id === "dyworker-oauth");
  assert.ok(record && !record.error, `client.js 加载不应出错：${record?.error}`);

  const host = new ClientPluginHost({
    onNotify: (msg) => notices.push(msg),
    onOpenSettings: (tab) => openedTabs.push(tab),
  });
  t.after(() => host.dispose());

  const loaded = await host.load(record.exports, "dyworker-oauth");
  assert.equal(loaded.ok, true);
  assert.deepEqual(
    loaded.slots.sort(),
    ["rail.footer.action", "settings.section", "shell.overlay"],
  );

  // 设置页分区元数据完整
  const settingContrib = host.contributionsFor("settings.section").find((c) => c.pluginId === "dyworker-oauth");
  assert.equal(settingContrib?.meta.id, "account");
  assert.equal(settingContrib?.meta.group, "preferences");

  // 未配置时点击底栏登录按钮应引导前往「设置 → 账户」而不发登录请求
  const railContrib = host.contributionsFor("rail.footer.action").find((c) => c.pluginId === "dyworker-oauth");
  const injected = railContrib.meta.inject();
  const loginRes = await injected.store.startLogin();
  assert.equal(loginRes.ok, false);
  assert.ok(openedTabs.includes("account"), "未配置时应打开设置 → 账户");
  assert.ok(notices.some((msg) => /请先在「设置 → 账户」配置/.test(msg)));

  // 模拟主进程推送登录状态变更，验证 Toast 通知链路
  notices.length = 0;
  assert.equal(typeof pluginEventHandler, "function");
  pluginEventHandler({ topic: "auth:changed", payload: { status: "logging-in" } });
  pluginEventHandler({ topic: "auth:changed", payload: { status: "logged-in", user: { name: "李四" } } });
  assert.ok(notices.includes("已登录：李四"));
  pluginEventHandler({ topic: "auth:changed", payload: { status: "renewing", user: { name: "李四" } } });
  assert.deepEqual(notices, ["已登录：李四"], "临时续期时不提示退出登录");

  // 卸载插件后，插槽与事件监听必须全部释放
  await host.unload("dyworker-oauth");
  assert.equal(host.contributionsFor("rail.footer.action").length, 0);
  assert.equal(host.contributionsFor("shell.overlay").length, 0);
  assert.equal(host.contributionsFor("settings.section").length, 0);
});

test("dyworker-oauth 在 safeStorage.isReady() 为 false 时不提前调用 isEncryptionAvailable()", async (t) => {
  const dir = await makeTmpDir(t, "wait-ready");
  await enableOauthByDefault(dir);

  let ready = false;
  let availabilityCalls = 0;
  const safe = {
    isReady: () => ready,
    isEncryptionAvailable: () => {
      availabilityCalls += 1;
      if (!ready) throw new Error("禁止在 app.whenReady() 之前调用 safeStorage.isEncryptionAvailable()");
      return true;
    },
    encryptString: (plain) => Buffer.from(`enc:${plain}`, "utf8"),
    decryptString: (buf) => Buffer.from(buf).toString("utf8").replace(/^enc:/, ""),
  };

  const credsFile = path.join(dir, "plugins", "data", "dyworker-oauth", "credentials.json");
  await fs.mkdir(path.dirname(credsFile), { recursive: true });
  await fs.writeFile(credsFile, JSON.stringify({
    accessToken: Buffer.from("enc:ready-token", "utf8").toString("base64"),
    accessTokenEncrypted: true,
    refreshToken: Buffer.from("enc:ready-refresh", "utf8").toString("base64"),
    refreshTokenEncrypted: true,
    idToken: Buffer.from("enc:ready-id", "utf8").toString("base64"),
    idTokenEncrypted: true,
    expiresAt: Date.now() + 30 * 60_000,
    issuer: "https://idp.example.com",
    clientId: "client-ready",
    user: { sub: "u-ready", name: "陈科" },
  }), "utf8");

  const ctx = await createHost({
    userDataDir: dir,
    builtinPluginsDir: BUILTIN_PLUGINS_DIR,
    mountPlugins: true,
    safeStorage: safe,
    contracts: { ipcRegister: () => {}, ipcUnregister: () => {}, getWebContents: () => [] },
  });

  try {
    await settle(80);
    assert.equal(availabilityCalls, 0, "app.whenReady() 之前不得触碰 safeStorage.isEncryptionAvailable()");
    assert.equal(ctx.get("auth").getState().status, "logged-out");

    ready = true;
    ctx.emit("host/app-ready");
    await settle(80);
    assert.ok(availabilityCalls > 0, "host/app-ready 后应检查安全存储并恢复凭证");
    assert.equal(ctx.get("auth").getState().status, "logged-in");
    assert.equal(ctx.get("auth").getState().user?.name, "陈科");
  } finally {
    await disposeHost(ctx);
  }
});
