import { useEffect, useState } from "react";
import type { RemoteRelayPublicState } from "../../types";

export function RemoteRelayCard() {
  const [state, setState] = useState<RemoteRelayPublicState | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [relayUrl, setRelayUrl] = useState("");
  const [hostName, setHostName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let disposed = false;
    void window.dyworker?.getRemoteRelayState?.().then((initial) => {
      if (disposed || !initial) return;
      setState(initial);
      setEnabled(initial.enabled);
      setRelayUrl(initial.relayUrl);
      setHostName(initial.hostName);
    }).catch(() => {});
    const off = window.dyworker?.onRemoteRelayStateChanged?.((next) => {
      setState(next);
      setEnabled(next.enabled);
      if (next.lastError) setError(next.lastError);
      else setError("");
    });
    return () => {
      disposed = true;
      off?.();
    };
  }, []);

  useEffect(() => {
    if (!state?.pairCode) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state?.pairCode?.expiresAt]);

  const applyConfig = async (nextEnabled: boolean, nextUrl = relayUrl, nextName = hostName) => {
    setBusy(true);
    setError("");
    try {
      const updated = await window.dyworker?.updateRemoteRelayConfig?.({
        enabled: nextEnabled,
        relayUrl: nextUrl.trim(),
        hostName: nextName.trim(),
      });
      if (updated) {
        setState(updated);
        setEnabled(updated.enabled);
        setRelayUrl(updated.relayUrl);
        setHostName(updated.hostName);
        if (updated.lastError) setError(updated.lastError);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePairCode = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await window.dyworker?.createRemoteRelayPairCode?.();
      if (res?.ok && res.state) {
        setState(res.state);
      } else {
        setError(res?.error || "生成配对码失败");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (deviceId: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await window.dyworker?.revokeRemoteRelayDevice?.(deviceId);
      if (res?.ok && res.state) setState(res.state);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remainingSec = state?.pairCode ? Math.max(0, Math.floor((state.pairCode.expiresAt - now) / 1000)) : 0;
  const statusLabel = !enabled
    ? "未开启"
    : state?.connected
      ? "中继已连接"
      : state?.connecting
        ? "连接中…"
        : "未连接";
  const statusColor = !enabled
    ? "var(--muted)"
    : state?.connected
      ? "#16a34a"
      : state?.connecting
        ? "#d97706"
        : "#dc2626";

  return (
    <div style={{ marginBottom: 20, padding: 14, borderRadius: 12, border: "1px solid var(--border)", background: "var(--surface-2, rgba(127,127,127,0.05))" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 8 }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 14 }}>iOS 原生 App 远程连接（E2EE 服务中继）</div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
            通过独立无状态中继（可旁挂 safety 平台 Nginx）端到端加密连接，中继不接触聊天与文件明文。
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 12, fontWeight: 500, color: statusColor }}>● {statusLabel}</span>
          <label style={{ display: "flex", alignItems: "center", gap: 6, margin: 0, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={enabled}
              disabled={busy}
              onChange={(e) => void applyConfig(e.target.checked)}
            />
            <span style={{ fontSize: 13 }}>{enabled ? "已开启" : "开启"}</span>
          </label>
        </div>
      </div>

      <div className="mcp-add-form" style={{ marginTop: 10 }}>
        <input
          value={relayUrl}
          placeholder="wss://域名/api/v1/dyworker/relay（留空自动推导）"
          onChange={(e) => setRelayUrl(e.target.value)}
        />
        <input
          value={hostName}
          placeholder="此电脑显示名称"
          onChange={(e) => setHostName(e.target.value)}
          style={{ maxWidth: 160 }}
        />
        <button
          type="button"
          className="ghost-button"
          disabled={busy}
          onClick={() => void applyConfig(enabled)}
        >
          保存
        </button>
        <button
          type="button"
          className="ghost-button"
          disabled={busy}
          onClick={() => {
            const localUrl = "ws://127.0.0.1:4320/api/v1/dyworker/relay";
            setRelayUrl(localUrl);
            void applyConfig(true, localUrl, hostName);
          }}
        >
          填本机测试
        </button>
      </div>

      {state?.effectiveRelayUrl && (
        <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
          当前中继地址（{
            state.relayUrlSource === "telemetry"
              ? "自动复用安全监管平台地址"
              : state.relayUrlSource === "default"
                ? "使用预置默认中继"
                : "自定义地址"
          }）：{state.effectiveRelayUrl}
        </div>
      )}
      {error && (
        <div style={{ fontSize: 12, color: "#dc2626", marginTop: 6 }}>{error}</div>
      )}

      {enabled && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 12, flexWrap: "wrap" }}>
          <button
            type="button"
            className="primary-button"
            disabled={busy}
            onClick={() => void handleCreatePairCode()}
          >
            {state?.pairCode && remainingSec > 0 ? "刷新配对码" : "生成配对码 / 二维码"}
          </button>
          {state?.pairCode && remainingSec > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "8px 12px", borderRadius: 10, border: "1px solid var(--border)", background: "var(--surface, #fff)" }}>
              {state.pairCode.qrDataUrl && (
                <img src={state.pairCode.qrDataUrl} alt="iOS 配对二维码" style={{ width: 96, height: 96, borderRadius: 6 }} />
              )}
              <div>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>在 iOS App 输入 6 位配对码或扫码</div>
                <div style={{ fontSize: 24, fontWeight: 700, letterSpacing: 4, fontFamily: "monospace", marginTop: 2 }}>
                  {state.pairCode.code}
                </div>
                <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
                  {Math.floor(remainingSec / 60)}:{String(remainingSec % 60).padStart(2, "0")} 后过期（一次有效）
                </div>
                {state.pairCode.qrRelayUrl && (
                  <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 4, fontFamily: "monospace", wordBreak: "break-all" }}>
                    手机连接地址：{state.pairCode.qrRelayUrl}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {(state?.devices?.length || 0) > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>已配对设备（{state!.devices.length}）</div>
          {state!.devices.map((dev) => (
            <div
              key={dev.deviceId}
              className="mcp-server-row"
              style={{ padding: "6px 8px", borderRadius: 8 }}
            >
              <span className="mcp-server-name">
                <strong>{dev.deviceName}</strong>
                <small style={{ color: dev.online ? "#16a34a" : "var(--muted)" }}>
                  {dev.online ? "在线" : "离线"} · 配对于 {new Date(dev.pairedAt).toLocaleString()}
                </small>
              </span>
              <button
                type="button"
                className="ghost-button"
                disabled={busy}
                onClick={() => void handleRevoke(dev.deviceId)}
              >
                移除
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
