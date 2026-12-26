import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Laptop,
  Lock,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { REMOTE_RELAY_CSS } from "./styles";
import type {
  PluginEventsBridge,
  RemoteRelayDeviceActions,
  RemoteRelayGrantInput,
  RemoteRelayPublicState,
  ShellUiBridge,
} from "./types";

const API_BASE = "/api/dyworker-remote-relay";
const STATE_EVENT_TOPIC = "dyworker-remote-relay:state-changed";
const STYLE_ID = "dyworker-remote-relay-style";

const DEFAULT_ACTIONS: RemoteRelayDeviceActions = {
  viewSessions: true,
  sendMessages: true,
  createSessions: true,
  uploadAttachments: true,
  cancelTasks: true,
  browseFiles: true,
  previewFiles: true,
  approveTasks: true,
  downloadOriginal: false,
  exportOrShare: false,
  copyContent: false,
};

const ACTION_LABELS: Array<{ key: keyof RemoteRelayDeviceActions; label: string; highRisk?: boolean }> = [
  { key: "viewSessions", label: "查看会话" },
  { key: "sendMessages", label: "发送/追问" },
  { key: "createSessions", label: "新建会话" },
  { key: "uploadAttachments", label: "上传附件" },
  { key: "cancelTasks", label: "停止任务" },
  { key: "browseFiles", label: "浏览文件" },
  { key: "previewFiles", label: "安全预览" },
  { key: "approveTasks", label: "任务审批" },
  { key: "copyContent", label: "允许复制", highRisk: true },
  { key: "downloadOriginal", label: "下载原件", highRisk: true },
  { key: "exportOrShare", label: "外发/分享", highRisk: true },
];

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

function parseWorkspacePaths(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveAccountSettingsTab(shellUi?: ShellUiBridge): string {
  const sections = shellUi?.listSettingsSections?.() ?? [];
  const match = sections.find((s) => s.id === "account")
    ?? sections.find((s) => s.icon === "key")
    ?? sections.find((s) => /account|auth|iam/i.test(s.id))
    ?? sections.find((s) => /账户|认证/.test(s.label));
  return match?.id || "account";
}

function ensurePluginStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = REMOTE_RELAY_CSS;
  document.head.appendChild(style);
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json()) as T;
  return data;
}

export function RemoteRelayCard({
  pluginEvents,
  shellUi,
}: {
  pluginEvents?: PluginEventsBridge;
  shellUi?: ShellUiBridge;
}) {
  const [state, setState] = useState<RemoteRelayPublicState | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [relayUrl, setRelayUrl] = useState("");
  const [hostName, setHostName] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [grantWorkspaceInput, setGrantWorkspaceInput] = useState("");
  const [grantTtlHours, setGrantTtlHours] = useState(168);
  const [grantActions, setGrantActions] = useState<RemoteRelayDeviceActions>({ ...DEFAULT_ACTIONS });
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [showActivities, setShowActivities] = useState(false);

  useEffect(() => {
    ensurePluginStyles();
    let disposed = false;
    void fetchJson<RemoteRelayPublicState>(`${API_BASE}/state`)
      .then((initial) => {
        if (disposed || !initial) return;
        setState(initial);
        setEnabled(initial.enabled);
        setRelayUrl(initial.relayUrl || "");
        setHostName(initial.hostName || "");
      })
      .catch((err) => {
        if (!disposed) setError(err instanceof Error ? err.message : String(err));
      });
    const off = pluginEvents?.on?.(STATE_EVENT_TOPIC, (payload) => {
      const next = payload as RemoteRelayPublicState | null;
      if (!next) return;
      setState(next);
      setEnabled(next.enabled);
      setError(next.lastError || "");
    });
    return () => {
      disposed = true;
      off?.();
    };
  }, [pluginEvents]);

  useEffect(() => {
    if (!state?.pairCode) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state?.pairCode?.expiresAt]);

  const buildGrantPayload = (): RemoteRelayGrantInput => ({
    workspaces: parseWorkspacePaths(grantWorkspaceInput),
    actions: { ...grantActions },
    ttlHours: Math.max(1, Number(grantTtlHours) || 168),
  });

  const postAction = async (subPath: string, body?: unknown) =>
    fetchJson<{ ok: boolean; state?: RemoteRelayPublicState; error?: string }>(`${API_BASE}${subPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });

  const applyConfig = async (nextEnabled: boolean, nextUrl = relayUrl, nextName = hostName) => {
    setBusy(true);
    setError("");
    try {
      const updated = await fetchJson<RemoteRelayPublicState & { ok?: boolean; error?: string }>(`${API_BASE}/config`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          enabled: nextEnabled,
          relayUrl: nextUrl.trim(),
          hostName: nextName.trim(),
        }),
      });
      if (updated && updated.ok === false) {
        setError(updated.error || "保存配置失败");
      } else if (updated) {
        setState(updated);
        setEnabled(updated.enabled);
        setRelayUrl(updated.relayUrl || "");
        setHostName(updated.hostName || "");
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
      const workspaces = parseWorkspacePaths(grantWorkspaceInput);
      const res = await postAction("/pair-code", workspaces.length > 0 ? { preapproved: buildGrantPayload() } : {});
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

  const handleApprovePending = async (reqId: string) => {
    const workspaces = parseWorkspacePaths(grantWorkspaceInput);
    if (workspaces.length === 0) {
      setError("请先填写至少一个允许访问的工作区目录绝对路径");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await postAction("/pending/approve", { reqId, grant: buildGrantPayload() });
      if (res?.ok && res.state) setState(res.state);
      else setError(res?.error || "核准设备失败");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRejectPending = async (reqId: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await postAction("/pending/reject", { reqId });
      if (res?.ok && res.state) setState(res.state);
      else setError(res?.error || "拒绝失败");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDeviceGrant = async (deviceId: string) => {
    const workspaces = parseWorkspacePaths(grantWorkspaceInput);
    if (workspaces.length === 0) {
      setError("请至少填写一个允许访问的工作区目录");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await postAction("/devices/grant", { deviceId, grant: buildGrantPayload() });
      if (res?.ok && res.state) {
        setState(res.state);
        setEditingDeviceId(null);
      } else {
        setError(res?.error || "更新授权失败");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async (deviceId: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await postAction("/devices/disconnect", { deviceId });
      if (res?.ok && res.state) setState(res.state);
      else setError(res?.error || "断开设备失败");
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
      const res = await postAction("/devices/revoke", { deviceId });
      if (res?.ok && res.state) setState(res.state);
      else setError(res?.error || "移除设备失败");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCode = async (code: string) => {
    try {
      const bridge = (window as unknown as { dyworker?: { writeClipboardText?: (text: string) => Promise<void> } }).dyworker;
      if (bridge?.writeClipboardText) {
        await bridge.writeClipboardText(code);
      } else {
        await navigator.clipboard.writeText(code);
      }
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // 忽略剪贴板异常
    }
  };

  const authAvailable = Boolean(state?.auth?.available);
  const authLoggedIn = Boolean(state?.auth?.loggedIn);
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
    : state?.secretStorageLocked
      ? "安全存储锁定"
      : state?.managementMode === "managed-error"
        ? "受管策略异常"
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

  const renderRelayUrlField = () => (
    <>
      <div className="remote-relay-field">
        <label className="remote-relay-field-label" htmlFor="remote-relay-url">
          {authAvailable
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

      {state?.effectiveRelayUrl && (
        <div className="remote-relay-meta">
          <span>生效地址（{sourceLabel}）：</span>
          <code>{showToken ? state.effectiveRelayUrl : maskRelayToken(state.effectiveRelayUrl)}</code>
        </div>
      )}
    </>
  );

  const renderLocalTestButton = () => (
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
  );

  const renderPairSection = () => enabled && (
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
              {Math.floor(remainingSec / 60)}:{String(remainingSec % 60).padStart(2, "0")} 后过期（一次有效，二维码不含登录凭据）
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
  );

  const renderGrantFields = (idPrefix: string) => (
    <>
      <div className="remote-relay-field">
        <label className="remote-relay-field-label" htmlFor={`${idPrefix}-workspaces`}>
          授权工作区路径（多个目录用逗号或换行分隔）
        </label>
        <input
          id={`${idPrefix}-workspaces`}
          className="remote-relay-input"
          value={grantWorkspaceInput}
          placeholder="/Users/你/项目甲, /Users/你/项目乙"
          onChange={(e) => setGrantWorkspaceInput(e.target.value)}
        />
      </div>
      <div className="remote-relay-grant-grid">
        {ACTION_LABELS.map((item) => (
          <label
            key={item.key}
            className={`remote-relay-grant-check${item.highRisk && state?.managementMode === "managed" ? " is-high-risk" : ""}`}
          >
            <input
              type="checkbox"
              checked={grantActions[item.key]}
              onChange={(e) => setGrantActions((prev) => ({ ...prev, [item.key]: e.target.checked }))}
            />
            <span>{item.label}</span>
          </label>
        ))}
        <label className="remote-relay-grant-check">
          <span>有效期(小时)</span>
          <input
            type="number"
            min={1}
            max={8760}
            className="remote-relay-input remote-relay-ttl-input"
            value={grantTtlHours}
            onChange={(e) => setGrantTtlHours(Number(e.target.value) || 168)}
          />
        </label>
      </div>
    </>
  );

  const showManagedOrLockBanner =
    state?.managementMode === "managed"
    || state?.managementMode === "managed-error"
    || Boolean(state?.secretStorageLocked);

  return (
    <section className="remote-relay-card" aria-label="App 远程连接">
      <div className="remote-relay-header">
        <div className="remote-relay-title-group">
          <div className="remote-relay-icon" aria-hidden="true">
            <Laptop size={16} />
          </div>
          <div>
            <div className="remote-relay-title">App 远程连接（E2EE 服务中继）</div>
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

      {showManagedOrLockBanner && (
        <div
          className={`remote-relay-banner${state?.managementMode === "managed" && !state?.secretStorageLocked ? " is-managed" : " is-error"}`}
        >
          {state?.managementMode === "managed-error" || state?.secretStorageLocked
            ? <ShieldAlert size={14} />
            : state?.managementMode === "managed"
              ? <ShieldCheck size={14} />
              : <Lock size={14} />}
          <span>
            {state?.managementMode === "managed"
              ? `单位受管 · ${state.orgName || "已启用策略"}`
              : state?.managementMode === "managed-error"
                ? "受管策略异常（已阻止降级）"
                : "个人模式"}
            {state?.secretStorageLocked ? " · 凭据解密失败，已保留原文件" : ""}
          </span>
        </div>
      )}

      {authAvailable && (
        <div className="remote-relay-auth-card">
          <div className="remote-relay-auth-head">
            <span className="remote-relay-auth-title">
              <ShieldCheck size={15} />
              <span>统一身份认证</span>
            </span>
            <span className={`remote-relay-auth-status${authLoggedIn ? " is-logged-in" : ""}`}>
              {authLoggedIn
                ? `已复用账号：${state?.auth?.userName || state?.auth?.userSub}`
                : "未登录"}
            </span>
          </div>
          <p className="remote-relay-auth-desc">
            {authLoggedIn
              ? "在 App 中登录同一统一账号即可自动发现并建立端到端加密连接。"
              : "请在账户设置中登录统一身份认证，登录后即可自动发现并建立端到端加密连接。"}
          </p>
          <button
            type="button"
            className="remote-relay-auth-btn"
            onClick={() => shellUi?.openSettings?.(resolveAccountSettingsTab(shellUi))}
          >
            账户设置
          </button>
        </div>
      )}

      <div className="remote-relay-form">
        {!authAvailable && renderRelayUrlField()}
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
          {!authAvailable && renderLocalTestButton()}
        </div>
      </div>

      {!authAvailable && renderPairSection()}

      {(error || state?.policyError) && (
        <div className="remote-relay-error" role="alert">
          {error || state?.policyError}
        </div>
      )}

      {!authAvailable && (state?.anomalyAlerts?.length || 0) > 0 && (
        <div className="remote-relay-error" role="alert">
          异常提醒：{state!.anomalyAlerts![0].deviceName} - {state!.anomalyAlerts![0].reason}
        </div>
      )}

      {(state?.pendingRequests?.length || 0) > 0 && (
        <div className="remote-relay-devices is-pending">
          <div className="remote-relay-devices-title">
            <AlertTriangle size={14} color="#d97706" />
            <span>待核准设备（{state!.pendingRequests!.length}）</span>
          </div>
          <div className="remote-relay-grant-editor" style={{ borderTop: 0, paddingTop: 0, marginBottom: 10 }}>
            {renderGrantFields("remote-pending-grant")}
          </div>
          <div className="remote-relay-device-list">
            {state!.pendingRequests!.map((req) => (
              <div key={req.reqId} className="remote-relay-device-row">
                <div className="remote-relay-device-top">
                  <div className="remote-relay-device-main">
                    <div className="remote-relay-device-icon" aria-hidden="true">
                      <Smartphone size={14} />
                    </div>
                    <div className="remote-relay-device-text">
                      <span className="remote-relay-device-name">
                        {req.deviceName} · 指纹 {req.deviceFingerprint}
                      </span>
                      <span className="remote-relay-device-sub">{req.reason}</span>
                    </div>
                  </div>
                  <div className="remote-relay-device-actions">
                    <button
                      type="button"
                      className="button-primary"
                      disabled={busy}
                      onClick={() => void handleApprovePending(req.reqId)}
                    >
                      <Check size={13} />
                      <span>核准</span>
                    </button>
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={busy}
                      onClick={() => void handleRejectPending(req.reqId)}
                    >
                      <X size={13} />
                      <span>拒绝</span>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {(state?.devices?.length || 0) > 0 && (
        <div className="remote-relay-devices">
          <div className="remote-relay-devices-title">已配对设备（{state!.devices.length}）</div>
          <div className="remote-relay-device-list">
            {state!.devices.map((dev) => {
              const isEditing = editingDeviceId === dev.deviceId;
              return (
                <div key={dev.deviceId} className="remote-relay-device-row">
                  <div className="remote-relay-device-top">
                    <div className="remote-relay-device-main">
                      <div className="remote-relay-device-icon" aria-hidden="true">
                        <Smartphone size={14} />
                      </div>
                      <div className="remote-relay-device-text">
                        <span className="remote-relay-device-name">
                          <span>{dev.deviceName}</span>
                          {dev.needsScopeUpgrade && <span className="remote-relay-badge">待补选范围</span>}
                          {dev.reauthRequired && <span className="remote-relay-badge">待再验证</span>}
                        </span>
                        <span className={`remote-relay-device-sub${dev.online ? " is-online" : ""}`}>
                          {dev.online ? "在线" : "离线"} · 配对于 {new Date(dev.pairedAt).toLocaleString()}
                        </span>
                      </div>
                    </div>
                    <div className="remote-relay-device-actions">
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={busy}
                        onClick={() => {
                          if (isEditing) {
                            setEditingDeviceId(null);
                          } else {
                            setEditingDeviceId(dev.deviceId);
                            setGrantWorkspaceInput((dev.workspaces || []).join(", "));
                            if (dev.actions) setGrantActions({ ...dev.actions });
                          }
                        }}
                      >
                        <SlidersHorizontal size={13} />
                        <span>{dev.needsScopeUpgrade ? "补选范围" : "权限"}</span>
                      </button>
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
                  </div>
                  {isEditing && (
                    <div className="remote-relay-grant-editor">
                      {renderGrantFields(`remote-dev-${dev.deviceId}`)}
                      <div className="remote-relay-grant-footer">
                        {dev.online && (
                          <button
                            type="button"
                            className="button-secondary"
                            disabled={busy}
                            onClick={() => void handleDisconnect(dev.deviceId)}
                          >
                            <Unplug size={13} />
                            <span>断开</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="button-primary"
                          disabled={busy}
                          onClick={() => void handleSaveDeviceGrant(dev.deviceId)}
                        >
                          保存权限
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="remote-relay-advanced">
        <button
          type="button"
          className="remote-relay-advanced-toggle"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
        >
          {advancedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>高级设置与安全记录</span>
        </button>

        {advancedOpen && (
          <div className="remote-relay-advanced-body">
            {authAvailable && (
              <>
                {renderRelayUrlField()}
                <div className="remote-relay-actions" style={{ marginTop: 0 }}>
                  <button
                    type="button"
                    className="button-secondary"
                    disabled={busy}
                    onClick={() => void applyConfig(enabled)}
                  >
                    保存中继地址
                  </button>
                  {renderLocalTestButton()}
                </div>
                {renderPairSection()}
              </>
            )}

            <div className="remote-relay-field">
              <div className="remote-relay-field-label">
                默认授权范围模板（用于新设备配对码预选与核准）
              </div>
              {renderGrantFields("remote-default-grant")}
            </div>

            {state?.secretStorageStatus && (
              <div className="remote-relay-meta" style={{ marginTop: 0 }}>
                <Lock size={12} />
                <span>
                  {state.secretStorageStatus === "encrypted"
                    ? "长期凭据已使用系统安全存储加密"
                    : state.secretStorageStatus === "locked"
                      ? "凭据解密失败，已保留原文件"
                      : state.secretStorageStatus === "plaintext-test"
                        ? "当前为测试明文存储模式"
                        : "当前环境系统安全存储不可用"}
                </span>
              </div>
            )}

            {(state?.anomalyAlerts?.length || 0) > 0 && (
              <div className="remote-relay-error" style={{ marginTop: 0 }} role="alert">
                异常提醒：{state!.anomalyAlerts![0].deviceName} - {state!.anomalyAlerts![0].reason}
              </div>
            )}

            {(state?.recentActivities?.length || 0) > 0 && (
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <span className="remote-relay-field-label">
                    远程安全记录（最近 {state!.recentActivities!.length} 条，无正文/密钥）
                  </span>
                  <button
                    type="button"
                    className="button-secondary"
                    style={{ height: 26, minHeight: 26, padding: "0 10px", fontSize: 11 }}
                    onClick={() => setShowActivities((prev) => !prev)}
                  >
                    {showActivities ? "收起" : "展开"}
                  </button>
                </div>
                {showActivities && (
                  <div className="remote-relay-audit-list">
                    {state!.recentActivities!.map((entry) => (
                      <div key={entry.eventId} className="remote-relay-audit-item">
                        [{new Date(entry.ts).toLocaleTimeString()}] {entry.deviceName || entry.deviceId.slice(0, 8)} · {entry.action} · {entry.decision} ({entry.reasonCode})
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
