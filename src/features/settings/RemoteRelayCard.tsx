import { Check, Copy, Eye, EyeOff, Laptop, QrCode, RefreshCw, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { RemoteRelayPublicState } from "../../types";

function maskRelayToken(raw: string): string {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.searchParams.has("token")) {
      url.searchParams.set("token", "••••••");
      return url.toString();
    }
    return raw;
  } catch {
    return raw.replace(/([?&]token=)[^&]+/i, "$1••••••");
  }
}

export function RemoteRelayCard() {
  const [state, setState] = useState<RemoteRelayPublicState | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [relayUrl, setRelayUrl] = useState("");
  const [hostName, setHostName] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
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
      setError(next.lastError || "");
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

  const applyConfig = async (
    nextEnabled: boolean,
    nextUrl = relayUrl,
    nextName = hostName,
  ) => {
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
    setCopiedCode(false);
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

  const handleCopyCode = async (code: string) => {
    try {
      if (window.dyworker?.writeClipboardText) {
        await window.dyworker.writeClipboardText(code);
      } else {
        await navigator.clipboard.writeText(code);
      }
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {}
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

  const hasTokenParam = /[?&]token=/i.test(relayUrl);
  const remainingSec = state?.pairCode ? Math.max(0, Math.floor((state.pairCode.expiresAt - now) / 1000)) : 0;
  const statusClass = !enabled
    ? "is-off"
    : state?.connected
      ? "is-online"
      : state?.connecting
        ? "is-connecting"
        : "is-offline";
  const statusLabel = !enabled
    ? "未开启"
    : state?.connected
      ? "中继已连接"
      : state?.connecting
        ? "连接中…"
        : "未连接";

  const sourceLabel = state?.relayUrlSource === "auth"
    ? "自动复用统一认证服务地址"
    : state?.relayUrlSource === "telemetry"
      ? "自动复用安全监管平台"
      : state?.relayUrlSource === "default"
        ? "使用预置默认中继"
        : "自定义地址";

  return (
    <section className="remote-relay-card" aria-label="iOS 原生 App 远程连接">
      <div className="remote-relay-header">
        <div className="remote-relay-title-group">
          <div className="remote-relay-icon" aria-hidden="true">
            <Laptop size={16} />
          </div>
          <div>
            <div className="remote-relay-title">iOS 原生 App 远程连接（E2EE 服务中继）</div>
            <div className="remote-relay-subtitle">
              通过独立无状态中继端到端加密连接，中继不接触聊天与文件明文。
            </div>
          </div>
        </div>
        <div className="remote-relay-header-right">
          <span className={`remote-relay-status-pill ${statusClass}`}>
            <span className="remote-relay-status-dot" />
            {statusLabel}
          </span>
          <label className="skill-switch" title={enabled ? "点击关闭远程连接" : "点击开启远程连接"}>
            <input
              type="checkbox"
              checked={enabled}
              disabled={busy}
              onChange={(e) => void applyConfig(e.target.checked)}
            />
          </label>
        </div>
      </div>

      {state?.auth?.available && (
        <div className={`remote-relay-auth-banner${state.auth.loggedIn ? " is-logged-in" : ""}`}>
          <ShieldCheck size={14} />
          <span>
            {state.auth.loggedIn
              ? `已复用统一身份认证：${state.auth.userName || state.auth.userSub}`
              : "未登录统一身份认证（请在「设置 → 账户」登录后自动连接）"}
          </span>
        </div>
      )}

      <div className="remote-relay-form">
        <div className="remote-relay-field">
          <label className="remote-relay-field-label" htmlFor="remote-relay-url">
            {state?.auth?.available
              ? "中继地址（留空自动复用认证服务地址）"
              : "服务中继地址（留空自动复用运营地址）"}
          </label>
          <div className="remote-relay-url-wrap">
            <input
              id="remote-relay-url"
              className="remote-relay-input"
              type={hasTokenParam && !showToken ? "password" : "text"}
              value={relayUrl}
              placeholder="wss://域名/api/v1/dyworker/relay（留空自动推导）"
              onChange={(e) => setRelayUrl(e.target.value)}
            />
            {hasTokenParam && (
              <button
                type="button"
                className="remote-relay-eye-btn"
                title={showToken ? "隐藏令牌" : "显示完整地址"}
                aria-label={showToken ? "隐藏令牌" : "显示完整地址"}
                onClick={() => setShowToken((prev) => !prev)}
              >
                {showToken ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            )}
          </div>
        </div>

        <div className="remote-relay-row">
          <input
            className="remote-relay-input"
            value={hostName}
            placeholder="此电脑显示名称"
            aria-label="此电脑显示名称"
            onChange={(e) => setHostName(e.target.value)}
          />
          <button
            type="button"
            className="button-secondary"
            disabled={busy}
            onClick={() => void applyConfig(enabled)}
          >
            保存
          </button>
          <button
            type="button"
            className="button-secondary"
            disabled={busy}
            onClick={() => {
              const localUrl = "ws://127.0.0.1:4320/api/v1/dyworker/relay";
              setRelayUrl(localUrl);
              void applyConfig(true, localUrl, hostName);
            }}
          >
            本机测试
          </button>
        </div>
      </div>

      {state?.effectiveRelayUrl && (
        <div className="remote-relay-meta">
          <span>生效地址（{sourceLabel}）：</span>
          <code>{showToken ? state.effectiveRelayUrl : maskRelayToken(state.effectiveRelayUrl)}</code>
        </div>
      )}

      {error && (
        <div className="remote-relay-error" role="alert">
          {error}
        </div>
      )}

      {enabled && (
        <>
          <div className="remote-relay-actions">
            <button
              type="button"
              className="button-primary"
              disabled={busy}
              onClick={() => void handleCreatePairCode()}
            >
              {state?.pairCode && remainingSec > 0 ? <RefreshCw size={15} /> : <QrCode size={15} />}
              <span>{state?.pairCode && remainingSec > 0 ? "刷新配对码" : "生成配对码 / 二维码"}</span>
            </button>
          </div>

          {state?.pairCode && remainingSec > 0 && (
            <div className="remote-relay-pair-box">
              {state.pairCode.qrDataUrl && (
                <img className="remote-relay-qr" src={state.pairCode.qrDataUrl} alt="iOS 配对二维码" />
              )}
              <div className="remote-relay-pair-info">
                <div className="remote-relay-pair-label">用 iPhone 扫码，或在 App 内输入 6 位配对码</div>
                <div className="remote-relay-code-row">
                  <span className="remote-relay-code">{state.pairCode.code}</span>
                  <button
                    type="button"
                    className="remote-relay-copy-btn"
                    onClick={() => void handleCopyCode(state.pairCode!.code)}
                  >
                    {copiedCode ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copiedCode ? "已复制" : "复制"}</span>
                  </button>
                </div>
                <div className="remote-relay-pair-tip">
                  {Math.floor(remainingSec / 60)}:{String(remainingSec % 60).padStart(2, "0")} 后过期（一次有效）
                </div>
                {state.pairCode.qrRelayUrl && (
                  <div className="remote-relay-pair-tip">
                    手机连接：{showToken ? state.pairCode.qrRelayUrl : maskRelayToken(state.pairCode.qrRelayUrl)}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {(state?.devices?.length || 0) > 0 && (
        <div className="remote-relay-devices">
          <div className="remote-relay-devices-title">已配对设备（{state!.devices.length}）</div>
          <div className="remote-relay-device-list">
            {state!.devices.map((dev) => (
              <div key={dev.deviceId} className="remote-relay-device-row">
                <div className="remote-relay-device-main">
                  <div className="remote-relay-device-icon" aria-hidden="true">
                    <Smartphone size={14} />
                  </div>
                  <div className="remote-relay-device-text">
                    <span className="remote-relay-device-name">{dev.deviceName}</span>
                    <span className={`remote-relay-device-sub ${dev.online ? "is-online" : ""}`}>
                      {dev.online ? "在线" : "离线"} · 配对于 {new Date(dev.pairedAt).toLocaleString()}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="button-secondary"
                  disabled={busy}
                  onClick={() => void handleRevoke(dev.deviceId)}
                >
                  <Trash2 size={13} />
                  <span>移除</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
