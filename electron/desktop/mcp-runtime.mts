// 从桌面入口拆出的工具服务器连接与调用。
import { COMPUTER_USE_SERVER_ID,COMPUTER_USE_TOOL_PREFIX,computerUseAction,discoverComputerUseServer,isComputerUseTool } from "../computer-use.mts";
import { defaultBrowserHint } from "./default-browser.mts";
import { useVerifiedSteps, withVerifiedSteps } from "./verified-step.mts";
import { preferSemanticObservation } from "../deepseek-flash.ts";
import {
  createComputerUseRuntime,
  withSemanticObservation,
  type DesktopCursorEvent,
  type IsolatedDesktopProvider,
  type IsolatedSessionEvent,
} from "./computer-use-runtime.mts";
import {
  OFFICIAL_CUA_RAW_TOOL_NAME,
  OFFICIAL_CUA_TOOL_NAME,
  createOfficialCuaHost,
  isOfficialCuaPlatform,
  type OfficialCuaHost,
} from "./official-cua-host.mts";
import { createPlatformIsolatedDesktopProvider } from "./platform-isolated-display.mts";
import { resolveMcpServer } from "../mcp-config.mts";
import { HttpMcpClient } from "../mcp-http.mts";
import { McpClient } from "../mcp.mts";
import { estimateTextTokens } from "../agent/messages.mts";

export function createMcpRuntime(deps: {
  mcpShuttingDown: boolean;
  computerUseRuntime?: ReturnType<typeof createComputerUseRuntime>;
  officialCuaHost?: OfficialCuaHost | null;
  enableOfficialCua?: boolean;
  protocolHandlers?: Parameters<typeof defaultBrowserHint>[0];
  isolatedProvider?: IsolatedDesktopProvider;
  resourcesPath?: string;
  isScreenLocked?: () => boolean;
  onCursorEvent?: (event: DesktopCursorEvent) => void;
  onIsolatedSessionEvent?: (event: IsolatedSessionEvent) => void;
  getMainWindow?: () => { isDestroyed?: () => boolean; isVisible?: () => boolean; isMinimized?: () => boolean; isFocused?: () => boolean; getBounds?: () => { x: number; y: number; width: number; height: number } } | undefined;
}) {


// ---- MCP 工具服务器（stdio） ----

const mcpClients = new Map();
const mcpClientConnections = new Map();
const discoveredComputerUse = discoverComputerUseServer({ resourcesPath: deps.resourcesPath });
const computerUse = deps.computerUseRuntime ?? createComputerUseRuntime(discoveredComputerUse, undefined, {
  isScreenLocked: deps.isScreenLocked,
  isolatedProvider: deps.isolatedProvider ?? createPlatformIsolatedDesktopProvider(discoveredComputerUse),
  onCursorEvent: deps.onCursorEvent,
  onIsolatedSessionEvent: deps.onIsolatedSessionEvent,
});
const shouldAutoOfficialCua =
  !deps.computerUseRuntime
  && deps.enableOfficialCua !== false
  && isOfficialCuaPlatform()
  && (process.platform !== "linux" || Boolean(discoveredComputerUse));
const officialCuaHost: OfficialCuaHost | null = deps.officialCuaHost !== undefined
  ? deps.officialCuaHost
  : (shouldAutoOfficialCua
      ? createOfficialCuaHost({
          resourcesPath: deps.resourcesPath,
          computerUseRuntime: computerUse,
          onCursorEvent: deps.onCursorEvent,
        })
      : null);
const ISOLATED_TOOL_ACTIONS = new Set(["launch_isolated_app", "get_isolated_desktop_state"]);

function mcpServersOf(settings) {
  const list = Array.isArray(settings?.mcpServers) ? settings.mcpServers : [];
  const configured = list.filter((server) =>
    server
    && server.enabled !== false
    && String(server.transport === "http" ? server.url : server.command || "").trim()
    && String(server.id || "") !== COMPUTER_USE_SERVER_ID);
  return configured;
}

function mcpServerArgs(server) {
  if (Array.isArray(server.args)) return server.args.map(String);
  return String(server.args || "").split(" ").filter(Boolean);
}

async function getMcpClient(server) {
  if (deps.mcpShuttingDown) throw new Error("应用正在退出，已停止新建本机操作连接");
  const key = JSON.stringify(server);
  const existing = mcpClients.get(key);
  if (existing?.process || existing?.connected) return existing;
  const pendingConnection = mcpClientConnections.get(key);
  if (pendingConnection) return pendingConnection;
  const connection = Promise.resolve().then(async () => {
    // Register the pending connection before awaiting cleanup, so simultaneous tasks share it.
    for (const [oldKey, client] of mcpClients) {
      const old = JSON.parse(oldKey);
      if (oldKey !== key && old.id === server.id && !client.pending?.size && !client.activeRequests) {
        mcpClients.delete(oldKey);
        await client.close();
      }
    }
    const resolved = resolveMcpServer({...server, args: mcpServerArgs(server)});
    const client = server.transport === "http" ? new HttpMcpClient(resolved) : new McpClient(resolved);
    try {
      await client.connect();
      if (deps.mcpShuttingDown) {
        await client.close();
        throw new Error("应用正在退出，已停止新建本机操作连接");
      }
      mcpClients.set(key, client);
      return client;
    } catch (error: any) {
      await client.close();
      throw error;
    }
  });
  mcpClientConnections.set(key, connection);
  try {
    return await connection;
  } finally {
    if (mcpClientConnections.get(key) === connection) mcpClientConnections.delete(key);
  }
}

// MCP 的 inputSchema 是通用 JSON Schema，可能带 $schema 声明或空的 required 数组，
// 严格校验的 OpenAI 兼容服务（vLLM/LM Studio 等）会拒绝，这里统一清洗成标准工具参数格式
function sanitizeMcpInputSchema(schema) {
  if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
  const { $schema, ...rest } = schema;
  const cleaned = { ...rest };
  if (cleaned.type !== "object") cleaned.type = "object";
  if (!cleaned.properties || typeof cleaned.properties !== "object") cleaned.properties = {};
  if (Array.isArray(cleaned.required) && !cleaned.required.length) delete cleaned.required;
  return cleaned;
}

async function mcpExtraTools(settings) {
  let desktopTools: any[];
  if (officialCuaHost?.isSupported()) {
    const officialTools = await officialCuaHost.definitions();
    const isolatedTools = (await computerUse.definitions()).filter((tool: any) =>
      ISOLATED_TOOL_ACTIONS.has(computerUseAction(tool?.function?.name)));
    desktopTools = [...officialTools, ...isolatedTools];
  } else {
    desktopTools = withSemanticObservation(
      withVerifiedSteps(await computerUse.definitions(), useVerifiedSteps(settings)),
      preferSemanticObservation(settings),
    );
  }
  // 每次装配任务工具时重新查询。只给本机应用发现工具提供名称，不改变隔离桌面。
  const hint = deps.protocolHandlers && desktopTools.length ? await defaultBrowserHint(deps.protocolHandlers) : "";
  const extra = desktopTools.map(tool => {
    const fn = tool.function;
    if (!hint || ![OFFICIAL_CUA_TOOL_NAME, COMPUTER_USE_TOOL_PREFIX + "list_apps"].includes(fn?.name)) return tool;
    return { ...tool, function: { ...fn, description: hint + "\n" + fn.description } };
  });
  for (const server of mcpServersOf(settings)) {
    try {
      const client = await getMcpClient(server);
      for (const tool of client.tools) {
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
      // 单个服务器连不上不影响其他工具；但必须留日志，否则用户配了 MCP 后
      // 界面上毫无反馈（工具列表里既没有它、也没有任何报错），只能靠猜。
      console.warn(
        `[mcp] 服务器「${server.name || server.command}」连接失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return extra;
}

async function callMcpTool(settings, fullName, args, context = {} as any) {
  if ((fullName === OFFICIAL_CUA_TOOL_NAME || fullName === OFFICIAL_CUA_RAW_TOOL_NAME) && officialCuaHost?.isSupported()) {
    return officialCuaHost.call(args, context);
  }
  if (isComputerUseTool(fullName)) return computerUse.call(fullName, args, {
    ...context, verifiedSteps: useVerifiedSteps(settings), semanticObservation: preferSemanticObservation(settings),
  });
  const { signal } = context;
  const rest = fullName.slice(5);
  for (const server of mcpServersOf(settings)) {
    const prefix = `${server.id || server.name}__`;
    if (!rest.startsWith(prefix)) continue;
    const client = await getMcpClient(server);
    try {
      const toolName = rest.slice(prefix.length);
      const result = await client.callTool(toolName, args, { signal });
      return { ok: !result.isError, result: result.text, images: result.images };
    } catch (error: any) {
      if (!client.process && !client.connected) mcpClients.delete(JSON.stringify(server));
      if (signal?.aborted) return { ok: false, result: "任务已停止" };
      throw error;
    }
  }
  return { ok: false, result: `没有找到 MCP 工具：${fullName}` };
}

function cachedMcpStats(settings) {
  return (Array.isArray(settings?.mcpServers) ? settings.mcpServers : []).map(server => {
    if (server.enabled === false) return { id: server.id, enabled: false };
    const client = mcpClients.get(JSON.stringify(server));
    if (!client || (!client.process && !client.connected)) return { id: server.id, enabled: true };
    const definitions = client.tools.map(tool => ({ name: `mcp__${server.id || server.name}__${tool.name}`,
      description: `【MCP:${server.name}】${tool.description || tool.name}`, parameters: sanitizeMcpInputSchema(tool.inputSchema) }));
    return { id: server.id, enabled: true, count: definitions.length, tokens: estimateTextTokens(JSON.stringify(definitions)) };
  });
}

async function closeAllMcpClients() {
  const clients = [...mcpClients.values()];
  mcpClients.clear();
  await Promise.allSettled([
    computerUse.stopAll(),
    officialCuaHost ? officialCuaHost.dispose() : Promise.resolve(),
    ...clients.map((client) => client.close()),
  ]);
}
async function stopComputerUse(sessionId?: string, runId?: string) {
  await Promise.allSettled([
    computerUse.stopRun(sessionId, runId),
    officialCuaHost ? officialCuaHost.stopRun(sessionId, runId) : Promise.resolve(),
  ]);
}
  return {
    mcpExtraTools,
    callMcpTool,
    closeAllMcpClients,
    cachedMcpStats,
    stopComputerUse,
    macPermissions: officialCuaHost?.macPermissions?.bind(officialCuaHost),
    getIsolatedStatus: computerUse.getIsolatedStatus,
    captureIsolatedFrame: computerUse.captureIsolatedFrame,
    sendIsolatedInput: computerUse.sendIsolatedInput,
    stopIsolatedSession: computerUse.stopIsolatedSession,
  };
}
