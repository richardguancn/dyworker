import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHost, disposeHost } from "../../../electron/host/context.mts";
import { createBackgroundTasksManager } from "../../../electron/background-tasks.mts";
import { sensitivePathGuardPlugin } from "../../../electron/host/plugins/sensitive-path-guard.mts";
import { createExternalBrowserAgent } from "../../../electron/browser-cdp-external.mts";
import { browserToolDefinitions } from "../../../electron/browser.mts";
import { TaskBrowserRouter } from "../../../electron/desktop/task-browser-router.mts";
import { FEISHU_DOC_TOOL_NAMES, handleFeishuDocTool } from "../../../electron/channels/feishu-docs.mts";
import { COMPUTER_USE_SERVER_ID, isComputerUseTool } from "../../../electron/computer-use.mts";
import { useVerifiedSteps, withVerifiedSteps } from "../../../electron/desktop/verified-step.mts";
import { createComputerUseRuntime, withSemanticObservation } from "../../../electron/desktop/computer-use-runtime.mts";
import { createPlatformIsolatedDesktopProvider } from "../../../electron/desktop/platform-isolated-display.mts";
import { preferSemanticObservation } from "../../../electron/deepseek-flash.ts";
import { resolveMcpServer } from "../../../electron/mcp-config.mts";
import { HttpMcpClient } from "../../../electron/mcp-http.mts";
import { McpClient } from "../../../electron/mcp.mts";
import { handleSessionTool, SESSION_TOOL_NAMES, sessionToolDefinitions } from "../../../electron/session-tools.mts";
import { pluginToolResult } from "../../../electron/host/services/tools.mts";
import { discoverCliComputerUseServer, isComputerUseEnvEnabled, type ComputerUseSource } from "./computer-use.mts";
import { resolveRuntimeConfig, writeCliConfig, type RuntimeConfigResolution } from "./credentials.mts";

async function readJsonArray(filePath: string): Promise<any[]> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function sanitizeMcpInputSchema(schema: any) {
  if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
  const { $schema, ...rest } = schema;
  const cleaned: any = { ...rest };
  if (cleaned.type !== "object") cleaned.type = "object";
  if (!cleaned.properties || typeof cleaned.properties !== "object") cleaned.properties = {};
  if (Array.isArray(cleaned.required) && !cleaned.required.length) delete cleaned.required;
  return cleaned;
}

function createHeadlessMcpRuntime(isShuttingDown: () => boolean) {
  const clients = new Map<string, any>();
  const pendingConnections = new Map<string, Promise<any>>();

  const serversOf = (settings: any) => {
    const list = Array.isArray(settings?.mcpServers) ? settings.mcpServers : [];
    return list.filter(
      (server: any) =>
        server
        && server.enabled !== false
        && String(server.transport === "http" ? server.url : server.command || "").trim()
        && String(server.id || "") !== COMPUTER_USE_SERVER_ID,
    );
  };

  const argsOf = (server: any) =>
    Array.isArray(server.args) ? server.args.map(String) : String(server.args || "").split(" ").filter(Boolean);

  async function getClient(server: any) {
    if (isShuttingDown()) throw new Error("CLI 正在退出，已停止新建 MCP 连接");
    const key = JSON.stringify(server);
    const existing = clients.get(key);
    if (existing?.process || existing?.connected) return existing;
    const inflight = pendingConnections.get(key);
    if (inflight) return inflight;

    const conn = Promise.resolve().then(async () => {
      const resolved = resolveMcpServer({ ...server, args: argsOf(server) });
      const client: any = server.transport === "http" ? new HttpMcpClient(resolved) : new McpClient(resolved);
      try {
        await client.connect();
        if (isShuttingDown()) {
          await client.close();
          throw new Error("CLI 正在退出，已停止新建 MCP 连接");
        }
        clients.set(key, client);
        return client;
      } catch (error) {
        await client.close().catch(() => {});
        throw error;
      }
    });
    pendingConnections.set(key, conn);
    try {
      return await conn;
    } finally {
      if (pendingConnections.get(key) === conn) pendingConnections.delete(key);
    }
  }

  async function extraTools(settings: any) {
    const extra: any[] = [];
    for (const server of serversOf(settings)) {
      try {
        const client = await getClient(server);
        for (const tool of client.tools || []) {
          extra.push({
            type: "function",
            function: {
              name: `mcp__${server.id || server.name}__${tool.name}`,
              description: `【MCP:${server.name}】${tool.description || tool.name}`,
              parameters: sanitizeMcpInputSchema(tool.inputSchema),
            },
          });
        }
      } catch (error: any) {
        console.warn(
          `[mcp] 服务器「${server.name || server.command || server.url}」连接失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return extra;
  }

  async function callTool(settings: any, fullName: string, args: any, context: any = {}) {
    const { signal } = context;
    const rest = fullName.slice(5);
    for (const server of serversOf(settings)) {
      const prefix = `${server.id || server.name}__`;
      if (!rest.startsWith(prefix)) continue;
      const client = await getClient(server);
      try {
        const toolName = rest.slice(prefix.length);
        const result = await client.callTool(toolName, args, { signal });
        return { ok: !result.isError, result: result.text, images: result.images };
      } catch (error: any) {
        if (!client.process && !client.connected) clients.delete(JSON.stringify(server));
        if (signal?.aborted) return { ok: false, result: "任务已停止" };
        throw error;
      }
    }
    return { ok: false, result: `没有找到 MCP 工具：${fullName}` };
  }

  async function closeAll() {
    const active = [...clients.values()];
    clients.clear();
    await Promise.allSettled(active.map((c) => c.close?.()));
  }

  return { serversOf, getClient, extraTools, callTool, closeAll };
}

export interface HeadlessHostOptions {
  userDataDir: string;
  homeDir?: string;
  env?: Record<string, string | undefined>;
  flags?: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    profile?: string;
    approval?: string;
    runtime?: string;
    reasoningEffort?: string;
  };
  enableExternalBrowser?: boolean;
  enableComputerUse?: boolean;
  computerUseRuntime?: ReturnType<typeof createComputerUseRuntime>;
  computerUseServer?: ReturnType<typeof discoverCliComputerUseServer>["server"];
  mountPlugins?: boolean;
  disableSensitivePathGuard?: boolean;
  schedulerHooks?: any;
}

export interface HeadlessHost {
  ctx: any;
  userDataDir: string;
  runtimeConfig: RuntimeConfigResolution;
  refreshConfig: () => Promise<RuntimeConfigResolution>;
  createExtraToolRouter: (settings: any, workspacePath: string, routerCtx?: any) => any;
  mcp: ReturnType<typeof createHeadlessMcpRuntime>;
  computerUse: {
    enabled: boolean;
    available: boolean;
    active: boolean;
    source: ComputerUseSource;
    command: string;
    stopRun: (sessionId: string, runId: string) => Promise<void>;
    stopAll: () => Promise<void>;
  };
  backgroundTasks: ReturnType<typeof createBackgroundTasksManager>;
  dispose: () => Promise<void>;
}

const noopSafeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: () => {
    throw new Error("无头 CLI 环境不支持修改桌面加密凭据");
  },
  decryptString: () => {
    throw new Error("无头 CLI 环境不支持解密桌面加密凭据");
  },
};

export async function createHeadlessHost(options: HeadlessHostOptions): Promise<HeadlessHost> {
  const userDataDir = options.userDataDir;
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const flags = options.flags || {};
  let shuttingDown = false;
  let runtimeConfig = await resolveRuntimeConfig({ userDataDir, env, flags });
  const enableExternalBrowser = Boolean(options.enableExternalBrowser || runtimeConfig.cliConfig.browserCdp);
  const enableComputerUse = Boolean(
    options.enableComputerUse
      || runtimeConfig.cliConfig.computerUse
      || isComputerUseEnvEnabled(env),
  );
  const mountPlugins = Boolean(options.mountPlugins || runtimeConfig.cliConfig.mountPlugins);

  const discoveredCU = options.computerUseServer !== undefined
    ? { server: options.computerUseServer, source: (options.computerUseServer ? "custom" : "none") as ComputerUseSource }
    : discoverCliComputerUseServer({ env });
  const computerUseRuntime = enableComputerUse
    ? (options.computerUseRuntime ?? (discoveredCU.server
      ? createComputerUseRuntime(discoveredCU.server, undefined, {
          isolatedProvider: createPlatformIsolatedDesktopProvider(discoveredCU.server, { env }),
        })
      : null))
    : null;
  if (enableComputerUse && !computerUseRuntime) {
    console.warn(
      "[computer-use] 已开启本机操作，但未检测到 @trycua/cua-driver 运行组件；请确认已安装可选依赖 @trycua/cua-driver 或设置 DYWORKER_COMPUTER_USE_DIR。",
    );
  }

  const mcp = createHeadlessMcpRuntime(() => shuttingDown);
  const backgroundTasks = createBackgroundTasksManager();
  const externalBrowsers = new Set<any>();

  // 进程内用法防抖落盘到 usage-stats.json（与桌面版口径一致）
  let usageWriteTimer: ReturnType<typeof setTimeout> | null = null;
  let usageCache: any[] | null = null;
  const usageFile = path.join(userDataDir, "usage-stats.json");
  async function flushUsageStats() {
    if (usageWriteTimer) {
      clearTimeout(usageWriteTimer);
      usageWriteTimer = null;
    }
    if (!usageCache) return;
    await fs.mkdir(userDataDir, { recursive: true });
    const temp = `${usageFile}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(usageCache, null, 2), "utf8");
    await fs.rename(temp, usageFile);
  }

  let ctx: any;

  const readHooks = async (workspacePath: string) => {
    const userHooks = await readJsonArray(path.join(userDataDir, "hooks.json"));
    const workspaceHooks = workspacePath
      ? await readJsonArray(path.join(String(workspacePath), ".dyworker", "hooks.json"))
      : [];
    return [...userHooks, ...workspaceHooks];
  };

  const searchHistory = async (query: string, limit = 10, offset = 0) => {
    const needle = String(query || "").trim().toLowerCase();
    if (!needle) return [];
    const sessions = await ctx.sessions.loadAll();
    const hits: any[] = [];
    for (const session of Array.isArray(sessions) ? sessions : []) {
      const messages = Array.isArray(session?.messages) ? session.messages : [];
      for (const msg of messages) {
        const text = String(msg?.content || "");
        if (!text.toLowerCase().includes(needle)) continue;
        hits.push({
          sessionId: session.id,
          title: session.title || "",
          role: msg.role || "assistant",
          snippet: text.slice(0, 300),
          createdAt: msg.createdAt || session.updatedAt || "",
        });
      }
    }
    return hits.slice(offset, offset + limit);
  };

  const readHistoryContext = async (sessionId: string) => {
    const session = await ctx.sessions.getAsync(sessionId);
    if (!session) return null;
    return {
      id: session.id,
      title: session.title || "",
      workspacePath: session.workspacePath || "",
      messages: (session.messages || []).slice(-30),
    };
  };

  const createExtraToolRouter = (settings: any, workspacePath: string, routerCtx: any = {}) => {
    const sessionId = String(routerCtx.sessionId || "");
    const runId = String(routerCtx.runId || "");
    const signal: AbortSignal | undefined = routerCtx.signal;
    const channel = String(routerCtx.channel || "");
    const channelUserId = String(routerCtx.channelUserId || "");
    const lifetime = new AbortController();
    let currentRun = { sessionId, runId, signal };
    let externalBrowser: any = null;

    const ensureBrowser = () => {
      if (!enableExternalBrowser) {
        throw new Error("当前未启用外部浏览器 CDP（请添加 --browser-cdp 或在 cli-config.json 开启 browserCdp）");
      }
      if (!externalBrowser) {
        const isFullCdpAccessEnabled = () => settings?.fullCdpAccess !== false;
        externalBrowser = new TaskBrowserRouter({
          visible: null,
          createBackground: null,
          ownerSessionId: currentRun.sessionId,
          runId: currentRun.runId,
          isFullCdpAccessEnabled,
          createExternal: () => createExternalBrowserAgent({
            ownerSessionId: currentRun.sessionId,
            runId: currentRun.runId,
            workspacePath,
            isFullCdpAccessEnabled,
          }),
        });
        externalBrowsers.add(externalBrowser);
      }
      return externalBrowser;
    };

    const route: any = async (name: string, args: any, context: any = {}) => {
      if (SESSION_TOOL_NAMES.has(String(name))) {
        const sessions = await ctx.sessions.loadAll();
        return handleSessionTool(name, args, { sessions });
      }
      if (FEISHU_DOC_TOOL_NAMES.has(String(name))) {
        return handleFeishuDocTool(name, args, {
          appId: settings?.channels?.feishu?.appId || "",
          appSecret: settings?.channels?.feishu?.appSecret || "",
          defaultOpenId: channel === "feishu" ? channelUserId : "",
        });
      }
      if (String(name).startsWith("browser__")) {
        const browser = ensureBrowser();
        if (name !== "browser__connect" && browser.mode !== "external") {
          return { ok: false, errorCode: "TARGET_UNAVAILABLE", result: "CLI 只支持已授权的外部浏览器，请先用 browser__connect 建立连接。" };
        }
        return browser.handle(name, args, { allowExternalPath: context.allowExternalPath, semanticObservation: preferSemanticObservation(settings) });
      }
      if (isComputerUseTool(name)) {
        if (!computerUseRuntime) {
          return {
            ok: false,
            result: "当前未启用或未检测到本机操作（Computer Use）组件，请添加 --computer-use 或运行 dyw config set computerUse true",
          };
        }
        const toolSignal = AbortSignal.any([lifetime.signal, ...[currentRun.signal, context.signal].filter(Boolean)]);
        return computerUseRuntime.call(name, args, {
          sessionId: currentRun.sessionId,
          runId: currentRun.runId,
          signal: toolSignal,
          review: context.review === true, reviewAction: context.reviewAction,
          interfaceImagesSupported: context.interfaceImagesSupported,
          verifiedSteps: useVerifiedSteps(settings, env),
          semanticObservation: preferSemanticObservation(settings),
        });
      }
      if (ctx.tools.owns(name)) {
        const executed = await ctx.tools.execute(name, args, {
          sessionId,
          runId,
          source: "agent",
          signal: context.signal || currentRun.signal,
          workspacePath,
        });
        if (!executed.ok) throw new Error(executed.error || "插件工具执行失败");
        return pluginToolResult(executed.result);
      }
      const toolSignal = AbortSignal.any([lifetime.signal, ...[currentRun.signal, context.signal].filter(Boolean)]);
      return mcp.callTool(settings, name, args, { ...currentRun, signal: toolSignal });
    };

    route.setExecutionContext = (nextCtx: any) => {
      currentRun = nextCtx;
    };
    route.hasPendingHumanHandoff = () => false;
    route.setExecutionResult = () => {};
    route.dispose = async () => {
      lifetime.abort(new Error("任务已结束"));
      await computerUseRuntime?.stopRun(currentRun.sessionId, currentRun.runId).catch(() => {});
      if (externalBrowser) {
        externalBrowsers.delete(externalBrowser);
        await externalBrowser.dispose?.().catch(() => {});
        externalBrowser = null;
      }
    };

    return route;
  };

  ctx = await createHost({
    userDataDir,
    homeDir,
    safeStorage: noopSafeStorage,
    includeDesktopSkills: false,
    mountPlugins,
    startBackgroundTask: (p: any) => backgroundTasks.startTask(p),
    agentResolvers: {
      isShuttingDown: () => shuttingDown,
      readHooks,
      readMemoryPages: (sessionId = "") => ctx.memory.pages(sessionId),
      readSkills: (workspacePath = "") => ctx.skills.read(workspacePath),
      readStandingRules: () => ctx.rules.list(),
      appendMemory: (item: any, workspacePath: string, sessionId = "") => ctx.memory.append(item, workspacePath, sessionId),
      memoriesFromAgentResult: (result: any) => ctx.memory.fromAgentResult(result),
      appendSkill: (item: any) => ctx.skills.append(item),
      appendUsageStat: async (event: any) => {
        if (usageCache === null) usageCache = await readJsonArray(usageFile);
        usageCache.push({
          time: new Date().toISOString(),
          model: String(event?.model || "未命名模型"),
          prompt: Math.max(0, Math.round(Number(event?.prompt) || 0)),
          completion: Math.max(0, Math.round(Number(event?.completion) || 0)),
          estimated: event?.estimated === true,
        });
        if (usageWriteTimer) clearTimeout(usageWriteTimer);
        usageWriteTimer = setTimeout(() => {
          void flushUsageStats().catch(() => {});
        }, 1000);
        usageWriteTimer.unref?.();
      },
      history: () => ({ search: searchHistory, readContext: readHistoryContext }),
      hasPendingWakeForSession: (sessionId: string) => ctx.scheduler.hasPendingForSession(sessionId),
      registerWake: (wake: any) => ctx.scheduler.registerWake(wake),
      mcpExtraTools: async (settings: any) => {
        const cuDefs = computerUseRuntime ? withSemanticObservation(withVerifiedSteps(await computerUseRuntime.definitions(), useVerifiedSteps(settings, env)), preferSemanticObservation(settings)) : [];
        const userMcpDefs = await mcp.extraTools(settings);
        return [...cuDefs, ...userMcpDefs];
      },
      agentExtraTools: (mcpTools: any[] = []) => [
        ...mcpTools,
        ...(enableExternalBrowser ? browserToolDefinitions() : []),
        ...sessionToolDefinitions(),
        ...ctx.tools.definitions(),
      ],
      createExtraToolRouter,
      auditRecord: (entry: any) => ctx.audit.record(entry),
    },
    schedulerHooks: options.schedulerHooks,
  });

  // 严格保护桌面 settings.json 不被 CLI 写覆盖或因无法解密 safeStorage 报错：
  // 覆写 ctx.settings.read / write，读返回合并后的无头有效配置，写只落盘到 cli-config.json。
  ctx.settings.read = async () => {
    runtimeConfig = await resolveRuntimeConfig({ userDataDir, env, flags });
    return runtimeConfig.settings;
  };
  ctx.settings.write = async (next: any) => {
    const merged = {
      ...runtimeConfig.cliConfig,
      ...(next?.endpoint !== undefined ? { endpoint: String(next.endpoint) } : {}),
      ...(next?.model !== undefined ? { model: String(next.model) } : {}),
      ...(next?.approvalMode !== undefined ? { approvalMode: String(next.approvalMode) } : {}),
    };
    await writeCliConfig(userDataDir, merged);
    runtimeConfig = await resolveRuntimeConfig({ userDataDir, env, flags });
    return String(next?.updateUrl || "");
  };

  if (!options.disableSensitivePathGuard) {
    ctx.plugin(sensitivePathGuardPlugin());
  }
  await ctx.fiber.await();

  return {
    ctx,
    userDataDir,
    get runtimeConfig() {
      return runtimeConfig;
    },
    async refreshConfig() {
      runtimeConfig = await resolveRuntimeConfig({ userDataDir, env, flags });
      return runtimeConfig;
    },
    createExtraToolRouter,
    mcp,
    computerUse: {
      enabled: enableComputerUse,
      available: Boolean(computerUseRuntime || discoveredCU.server),
      active: Boolean(computerUseRuntime),
      source: discoveredCU.source,
      command: discoveredCU.server?.command || "",
      stopRun: (sessionId: string, runId: string) => computerUseRuntime?.stopRun(sessionId, runId) ?? Promise.resolve(),
      stopAll: () => computerUseRuntime?.stopAll() ?? Promise.resolve(),
    },
    backgroundTasks,
    async dispose() {
      shuttingDown = true;
      await flushUsageStats().catch(() => {});
      backgroundTasks.cleanupAll();
      await Promise.allSettled([...externalBrowsers].map((b) => b.dispose?.()));
      externalBrowsers.clear();
      await computerUseRuntime?.stopAll().catch(() => {});
      await mcp.closeAll().catch(() => {});
      await disposeHost(ctx);
    },
  };
}
