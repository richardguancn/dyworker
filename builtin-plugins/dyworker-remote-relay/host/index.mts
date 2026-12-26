// 内置插件：App 远程连接（E2EE 服务中继）主进程入口。
// 通过 inject 等待宿主在 app.whenReady() 后注入 remoteRelayBridge，避免过早接触 safeStorage。
import { promises as fs } from "node:fs";
import path from "node:path";
import { createRemoteRelayManager } from "./remote-relay.mts";
import { createDesktopRemoteRelayHandlers } from "./remote-relay-desktop.mts";
import { isBroadSystemWorkspacePath, normalizeWorkspacePath } from "./remote-security.mts";

export const name = "dyworker-remote-relay";
export const inject = ["remoteRelayBridge", "connection", "storage", "sessions", "inbox", "scheduler"];

const API_BASE = "/api/dyworker-remote-relay";
const STATE_EVENT_TOPIC = "dyworker-remote-relay:state-changed";

async function readJsonBody(request: Request): Promise<any> {
  try {
    const text = await request.text();
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

export function apply(ctx: any) {
  const bridge = ctx.remoteRelayBridge;
  const hostDir = String(ctx.storage?.hostDir || bridge.userDataDir || "");
  const stateFile = ctx.storage.resolve(path.join(hostDir, "remote-relay.json"));
  const auditFile = ctx.storage.resolve(path.join(hostDir, "remote-security-audit.jsonl"));

  const handlers = createDesktopRemoteRelayHandlers({
    ctx,
    userDataDir: bridge.userDataDir || hostDir,
    appVersion: bridge.appVersion,
    readSettings: bridge.readSettings,
    readAllSessions: bridge.readAllSessions,
    readPinnedWorkspaces: bridge.readPinnedWorkspaces,
    activeAgents: bridge.activeAgents,
    isSessionBusy: bridge.isSessionBusy,
    executeAgentRun: bridge.executeAgentRun,
    getMainWindow: bridge.getMainWindow,
    broadcastSessionsUpdated: bridge.broadcastSessionsUpdated,
    broadcastInboxChanged: bridge.broadcastInboxChanged,
    readLocalImageForModel: bridge.readLocalImageForModel,
    resolveModelContextLimit: bridge.resolveModelContextLimit,
    settingsForSession: bridge.settingsForSession,
  });

  const manager = createRemoteRelayManager({
    stateFile,
    auditFile,
    appVersion: bridge.appVersion,
    platform: bridge.platform || process.platform,
    defaultRelayUrl: bridge.defaultRelayUrl,
    secretStorage: bridge.secretStorage,
    allowPlaintextSecretsForTests: bridge.allowPlaintextSecretsForTests,
    WebSocketImpl: bridge.WebSocketImpl,
    managedPolicyFilePath: bridge.managedPolicyFilePath,
    managedPolicyProvider: bridge.managedPolicyProvider,
    trustedPolicyPublicKeyPem: bridge.trustedPolicyPublicKeyPem,
    qrToDataUrl: bridge.qrToDataUrl,
    readSettings: bridge.readSettings,
    onDeviceRevoked: async (deviceId) => {
      // 立即中断该已撤销设备发起的所有运行中远程任务
      const activeAgents = bridge.activeAgents;
      if (activeAgents && typeof activeAgents.entries === "function") {
        for (const [sid, agentState] of activeAgents.entries()) {
          if (agentState?.remoteRun && agentState?.remoteDeviceId === deviceId) {
            agentState.cancelled = true;
            agentState.abortController?.abort?.();
            for (const resolve of agentState.pending?.values?.() || []) resolve(false);
            agentState.pending?.clear?.();
            agentState.pendingMeta?.clear?.();
            await ctx.scheduler?.cancelForSession?.(sid)?.catch?.(() => {});
          }
        }
      }
    },
    onStateChanged: (nextState) => {
      ctx.connection.emit(STATE_EVENT_TOPIC, nextState);
    },
    ...handlers,
  });

  ctx.provide("remoteRelay", manager);

  // 按 Cordis 可选依赖注入复用统一身份认证插件的 ctx.auth
  ctx.inject(["auth"], (authCtx: any) => {
    manager.setAuthService(authCtx.auth);
    authCtx.effect(() => () => {
      manager.setAuthService(null);
    });
  });

  const registerRoute = (subPath: string, method: "GET" | "POST", handler: (request: Request) => Promise<Response> | Response) => {
    ctx.effect(() =>
      ctx.connection.fetch.register({
        path: `${API_BASE}${subPath}`,
        methods: [method],
        fetch: async (request: Request) => {
          try {
            return await handler(request);
          } catch (err: any) {
            return Response.json(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              { status: 500 },
            );
          }
        },
      }),
    );
  };

  registerRoute("/state", "GET", () => Response.json(manager.getState()));

  registerRoute("/workspaces", "GET", async () => {
    const state = manager.getState();
    if (state.managementMode === "managed-error") {
      return Response.json({ ok: true, mode: "managed-error", workspaces: [] });
    }
    const [rawPinned, rawSessions] = await Promise.all([
      Promise.resolve(bridge.readPinnedWorkspaces?.()).catch(() => []),
      Promise.resolve(bridge.readAllSessions?.()).catch(() => []),
    ]);
    const pinnedSet = new Set<string>();
    for (const p of Array.isArray(rawPinned) ? rawPinned : []) {
      const norm = normalizeWorkspacePath(String(p || ""));
      if (norm) pinnedSet.add(norm);
    }
    const sessionStats = new Map<string, { count: number; latestAt: string }>();
    for (const s of Array.isArray(rawSessions) ? rawSessions : []) {
      if (!s || s.archived === true) continue;
      const norm = normalizeWorkspacePath(String(s.workspacePath || ""));
      if (!norm) continue;
      const updatedAt = String(s.updatedAt || s.createdAt || "");
      const prev = sessionStats.get(norm);
      if (prev) {
        prev.count += 1;
        if (updatedAt > prev.latestAt) prev.latestAt = updatedAt;
      } else {
        sessionStats.set(norm, { count: 1, latestAt: updatedAt });
      }
    }

    if (state.managementMode === "managed") {
      const allowed = (state.policyCaps?.allowedWorkspaces || [])
        .map((ws) => normalizeWorkspacePath(ws))
        .filter((ws) => ws && !isBroadSystemWorkspacePath(ws).broad);
      const uniqueAllowed = [...new Set(allowed)];
      const workspaces = uniqueAllowed.map((ws) => ({
        path: ws,
        name: path.basename(ws) || ws,
        pinned: pinnedSet.has(ws),
        sessionCount: sessionStats.get(ws)?.count || 0,
        source: "managed" as const,
      }));
      return Response.json({ ok: true, mode: "managed", workspaces });
    }

    const candidateMap = new Map<string, { path: string; pinned: boolean; sessionCount: number; latestAt: string }>();
    for (const ws of pinnedSet) {
      if (isBroadSystemWorkspacePath(ws).broad) continue;
      candidateMap.set(ws, {
        path: ws,
        pinned: true,
        sessionCount: sessionStats.get(ws)?.count || 0,
        latestAt: sessionStats.get(ws)?.latestAt || "",
      });
    }
    for (const [ws, stat] of sessionStats.entries()) {
      if (candidateMap.has(ws) || isBroadSystemWorkspacePath(ws).broad) continue;
      candidateMap.set(ws, {
        path: ws,
        pinned: false,
        sessionCount: stat.count,
        latestAt: stat.latestAt,
      });
    }
    const sorted = [...candidateMap.values()].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.latestAt.localeCompare(a.latestAt);
    });
    const checked = await Promise.all(
      sorted.slice(0, 80).map(async (item) => {
        try {
          const st = await fs.stat(item.path);
          return st.isDirectory() ? item : null;
        } catch {
          return null;
        }
      }),
    );
    const workspaces = checked
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .slice(0, 50)
      .map((item) => ({
        path: item.path,
        name: path.basename(item.path) || item.path,
        pinned: item.pinned,
        sessionCount: item.sessionCount,
        source: item.pinned ? ("pinned" as const) : ("session" as const),
      }));
    return Response.json({ ok: true, mode: "personal", workspaces });
  });

  registerRoute("/config", "POST", async (request) => {
    const payload = await readJsonBody(request);
    const current = (await bridge.readSettings().catch(() => ({}))) || {};
    const nextRemoteRelay = {
      enabled: payload?.enabled === true,
      relayUrl: String(payload?.relayUrl || "").trim().slice(0, 300),
      hostName: String(payload?.hostName || "").trim().slice(0, 64),
    };
    const updated = { ...current, remoteRelay: nextRemoteRelay };
    await bridge.saveSettings(updated);
    const state = await manager.syncSettings(updated);
    return Response.json(state);
  });

  registerRoute("/pair-code", "POST", async (request) => {
    const body = await readJsonBody(request);
    const state = await manager.createPairCode(body?.preapproved);
    return Response.json({ ok: true, state });
  });

  registerRoute("/pending/approve", "POST", async (request) => {
    const body = await readJsonBody(request);
    const reqId = String(body?.reqId || "").trim();
    if (!reqId) return Response.json({ ok: false, error: "缺少待核准请求标识" }, { status: 400 });
    const state = await manager.approvePendingDevice(reqId, body?.grant || {});
    return Response.json({ ok: true, state });
  });

  registerRoute("/pending/reject", "POST", async (request) => {
    const body = await readJsonBody(request);
    const reqId = String(body?.reqId || "").trim();
    if (!reqId) return Response.json({ ok: false, error: "缺少待核准请求标识" }, { status: 400 });
    const state = await manager.rejectPendingDevice(reqId, body?.reason);
    return Response.json({ ok: true, state });
  });

  registerRoute("/devices/grant", "POST", async (request) => {
    const body = await readJsonBody(request);
    const deviceId = String(body?.deviceId || "").trim();
    if (!deviceId) return Response.json({ ok: false, error: "缺少设备标识" }, { status: 400 });
    const state = await manager.updateDeviceGrant(deviceId, body?.grant || {});
    return Response.json({ ok: true, state });
  });

  registerRoute("/devices/disconnect", "POST", async (request) => {
    const body = await readJsonBody(request);
    const deviceId = String(body?.deviceId || "").trim();
    if (!deviceId) return Response.json({ ok: false, error: "缺少设备标识" }, { status: 400 });
    const state = await manager.disconnectDevice(deviceId, body?.reason);
    return Response.json({ ok: true, state });
  });

  registerRoute("/devices/revoke", "POST", async (request) => {
    const body = await readJsonBody(request);
    const deviceId = String(body?.deviceId || "").trim();
    if (!deviceId) return Response.json({ ok: false, error: "缺少设备标识" }, { status: 400 });
    const state = await manager.revokeDevice(deviceId, body?.reason);
    return Response.json({ ok: true, state });
  });

  ctx.effect(() => () => manager.stop());
  void manager.start().catch(() => {});
}
