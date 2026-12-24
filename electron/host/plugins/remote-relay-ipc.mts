// IPC 域插件：iOS 远程连接（服务中继）管理接口。
export function remoteRelayIpcPlugin(deps) {
  return {
    name: "ipc:remote-relay",
    inject: ["remoteRelay"],
    apply(ctx) {
      const { trustedHandle, readSettings, saveSettings } = deps;

      trustedHandle("remote-relay:get-state", async () => {
        return ctx.remoteRelay.getState();
      });

      trustedHandle("remote-relay:update-config", async (_event, payload) => {
        const current = await readSettings();
        const nextRemoteRelay = {
          enabled: payload?.enabled === true,
          relayUrl: String(payload?.relayUrl || "").trim().slice(0, 300),
          hostName: String(payload?.hostName || "").trim().slice(0, 64),
        };
        const updated = { ...current, remoteRelay: nextRemoteRelay };
        await saveSettings(updated);
        return await ctx.remoteRelay.syncSettings(updated);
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
