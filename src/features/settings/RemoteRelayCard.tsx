import { Check, Copy, Eye, EyeOff, Laptop, LogIn, LogOut, QrCode, RefreshCw, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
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
  const [iamIssuer, setIamIssuer] = useState("");
  const [iamClientId, setIamClientId] = useState("");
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
      setIamIssuer(initial.iam?.issuer || "");
      setIamClientId(initial.iam?.clientId || "");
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
    nextIamIssuer = iamIssuer,
    nextIamClientId = iamClientId,
  ) => {
    setBusy(true);
    setError("");
    try {
      const updated = await window.dyworker?.updateRemoteRelayConfig?.({
        enabled: nextEnabled,
        relayUrl: nextUrl.trim(),
        hostName: nextName.trim(),
        iamIssuer: nextIamIssuer.trim(),
        iamClientId: nextIamClientId.trim(),
      });
      if (updated) {
        setState(updated);
        setEnabled(updated.enabled);
        setRelayUrl(updated.relayUrl);
        setHostName(updated.hostName);
        setIamIssuer(updated.iam?.issuer || "");
        setIamClientId(updated.iam?.clientId || "");
        if (updated.lastError) setError(updated.lastError);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleIamLogin = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await window.dyworker?.loginRemoteRelayIam?.({
        iamIssuer: iamIssuer.trim(),
        iamClientId: iamClientId.trim(),
      });
      if (res?.ok && res.state) {
        setState(res.state);
        setIamIssuer(res.state.iam?.issuer || iamIssuer.trim());
        setIamClientId(res.state.iam?.clientId || iamClientId.trim());
      } else {
        setError(res?.error || "IAM 登录失败");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleIamLogout = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await window.dyworker?.logoutRemoteRelayIam?.();
      if (res?.ok && res.state) setState(res.state);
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

  const sourceLabel = state?.relayUrlSource === "telemetry"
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

      <div className="remote-relay-iam-box">
        <div className="remote-relay-iam-head">
          <span className="remote-relay-iam-title">
            <ShieldCheck size={14} />
            <span>统一账号认证（IAM OIDC，推荐）</span>
          </span>
          {state?.iam?.loggedIn ? (
            <span className="remote-relay-iam-user">已登录：{state.iam.userName || state.iam.userSub}</span>
          ) : (
            <span className="remote-relay-field-label">未登录（登录后无需在 URL 暴露令牌）</span>
          )}
        </div>
        <div className="remote-relay-iam-grid">
          <input
            className="remote-relay-input"
            value={iamIssuer}
            placeholder="IAM 服务地址（如 https://你的平台域名，留空复用运营地址）"
            aria-label="IAM 服务地址"
            onChange={(e) => setIamIssuer(e.target.value)}
          />
          <input
            className="remote-relay-input"
            value={iamClientId}
            placeholder="桌面端 Client ID"
            aria-label="桌面端 Client ID"
            onChange={(e) => setIamClientId(e.target.value)}
          />
        </div>
        <div className="remote-relay-iam-actions">
          {state?.iam?.loggedIn ? (
            <button
              type="button"
              className="button-secondary"
              disabled={busy}
              onClick={() => void handleIamLogout()}
            >
              <LogOut size={13} />
              <span>退出登录</span>
            </button>
          ) : (
            <button
              type="button"
              className="button-primary"
              disabled={busy || !iamClientId.trim()}
              onClick={() => void handleIamLogin()}
            >
              <LogIn size={13} />
              <span>登录统一账号</span>
            </button>
          )}
          <button
            type="button"
            className="button-secondary"
            disabled={busy}
            onClick={() => void applyConfig(enabled)}
          >
            保存配置
          </button>
        </div>
      </div>

      <div className="remote-relay-form">
        <div className="remote-relay-field">
          <label className="remote-relay-field-label" htmlFor="remote-relay-url">
            中继地址（使用 IAM 登录时可留空自动推导）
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
