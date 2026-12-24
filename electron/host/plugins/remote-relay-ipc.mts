// IPC 域插件：iOS 远程连接（服务中继 + IAM OIDC 登录）管理接口。
export function remoteRelayIpcPlugin(deps) {
  return {
    name: "ipc:remote-relay",
    inject: ["remoteRelay"],
    apply(ctx) {
      const { trustedHandle, readSettings, saveSettings, iamAuth } = deps;

      trustedHandle("remote-relay:get-state", async () => {
        return ctx.remoteRelay.getState();
      });

      trustedHandle("remote-relay:update-config", async (_event, payload) => {
        const current = await readSettings();
        const nextRemoteRelay = {
          enabled: payload?.enabled === true,
          relayUrl: String(payload?.relayUrl || "").trim().slice(0, 300),
          hostName: String(payload?.hostName || "").trim().slice(0, 64),
          iamIssuer: String(payload?.iamIssuer || "").trim().slice(0, 300),
          iamClientId: String(payload?.iamClientId || "").trim().slice(0, 120),
        };
        const updated = { ...current, remoteRelay: nextRemoteRelay };
        await saveSettings(updated);
        return await ctx.remoteRelay.syncSettings(updated);
      });

      trustedHandle("remote-relay:iam-login", async (_event, payload) => {
        try {
          if (!iamAuth) throw new Error("当前环境未初始化 IAM 认证模块");
          const current = await readSettings();
          const issuer = String(payload?.iamIssuer || current?.remoteRelay?.iamIssuer || current?.telemetry?.serviceUrl || "").trim();
          const clientId = String(payload?.iamClientId || current?.remoteRelay?.iamClientId || "").trim();
          await iamAuth.login({ issuer, clientId });
          const nextRemoteRelay = {
            ...(current?.remoteRelay || {}),
            iamIssuer: issuer,
            iamClientId: clientId,
          };
          const updated = { ...current, remoteRelay: nextRemoteRelay };
          await saveSettings(updated);
          const state = await ctx.remoteRelay.syncSettings(updated);
          return { ok: true, state };
        } catch (err: any) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      });

      trustedHandle("remote-relay:iam-logout", async () => {
        try {
          await iamAuth?.logout?.();
          const state = await ctx.remoteRelay.syncSettings();
          return { ok: true, state };
        } catch (err: any) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      });

      trustedHandle("remote-relay:create-pair-code", async () => {
        try {
          const state = await ctx.remoteRelay.createPairCode();
          return { ok: true, state };
        } catch (err: any) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      });

      trustedHandle("remote-relay:revoke-device", async (_event, payload) => {
        const deviceId = String(payload?.deviceId || "").trim();
        if (!deviceId) return { ok: false, error: "缺少设备标识" };
        const state = await ctx.remoteRelay.revokeDevice(deviceId);
        return { ok: true, state };
      });
    },
  };
}
