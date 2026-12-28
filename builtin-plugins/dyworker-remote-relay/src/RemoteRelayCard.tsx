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
  RemoteRelayPolicyCaps,
  RemoteRelayPublicState,
  RemoteRelayWorkspaceOption,
  ShellUiBridge,
} from "./types";

const API_BASE = "/api/dyworker-remote-relay";
const STATE_EVENT_TOPIC = "dyworker-remote-relay:state-changed";
const STYLE_ID = "dyworker-remote-relay-style";

type GrantPreset = "readonly" | "collaborate";

const READONLY_ACTIONS: RemoteRelayDeviceActions = {
  viewSessions: true,
  sendMessages: false,
  createSessions: false,
  uploadAttachments: false,
  cancelTasks: false,
  browseFiles: true,
  previewFiles: true,
  approveTasks: false,
  downloadOriginal: false,
  exportOrShare: false,
  copyContent: false,
};

const COLLABORATE_ACTIONS: RemoteRelayDeviceActions = {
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

const COLLABORATE_ACTION_NAMES: Array<{ key: keyof RemoteRelayDeviceActions; label: string }> = [
  { key: "sendMessages", label: "发送/追问" },
  { key: "createSessions", label: "新建会话" },
  { key: "uploadAttachments", label: "上传附件" },
  { key: "cancelTasks", label: "停止任务" },
  { key: "approveTasks", label: "任务审批" },
];

const TTL_PRESETS = [
  { label: "24 小时", hours: 24 },
  { label: "7 天", hours: 168 },
  { label: "30 天", hours: 720 },
];

function computeActionsForPreset(
  preset: GrantPreset,
  allowCopy: boolean,
  caps?: RemoteRelayPolicyCaps,
): RemoteRelayDeviceActions {
  const base = preset === "collaborate" ? { ...COLLABORATE_ACTIONS } : { ...READONLY_ACTIONS };
  if (caps) {
    for (const key of Object.keys(base) as Array<keyof RemoteRelayDeviceActions>) {
      base[key] = Boolean(base[key] && caps.maxActions[key]);
    }
  }
  base.downloadOriginal = false;
  base.exportOrShare = false;
  base.copyContent = Boolean(allowCopy && (!caps || caps.allowCopyPreview));
  return base;
}

function inferPresetFromActions(
  actions?: Partial<RemoteRelayDeviceActions>,
  collaborateAllowed = true,
): GrantPreset {
  if (!collaborateAllowed) return "readonly";
  if (!actions) return "collaborate";
  const hasWrite = Boolean(
    actions.sendMessages
    || actions.createSessions
    || actions.uploadAttachments
    || actions.cancelTasks
    || actions.approveTasks,
  );
  return hasWrite ? "collaborate" : "readonly";
}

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
  const [availableWorkspaces, setAvailableWorkspaces] = useState<RemoteRelayWorkspaceOption[]>([]);
  const [workspacesLoading, setWorkspacesLoading] = useState(false);
  const [selectedWorkspaces, setSelectedWorkspaces] = useState<string[]>([]);
  const [grantTtlHours, setGrantTtlHours] = useState(168);
  const [grantPreset, setGrantPreset] = useState<GrantPreset>("collaborate");
  const [grantAllowCopy, setGrantAllowCopy] = useState(false);
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [showActivities, setShowActivities] = useState(false);

  const loadAvailableWorkspaces = async () => {
    setWorkspacesLoading(true);
    try {
      const res = await fetchJson<{ ok?: boolean; workspaces?: RemoteRelayWorkspaceOption[] }>(`${API_BASE}/workspaces`);
      if (Array.isArray(res?.workspaces)) {
        setAvailableWorkspaces(res.workspaces);
      }
    } catch {
      // 忽略候选目录读取失败，保留已有状态
    } finally {
      setWorkspacesLoading(false);
    }
  };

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
    void loadAvailableWorkspaces();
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
    if (!state?.managementMode) return;
    void loadAvailableWorkspaces();
  }, [state?.managementMode]);

  const caps = state?.policyCaps;
  const isManaged = state?.managementMode === "managed";
  const isManagedError = state?.managementMode === "managed-error";
  const secretStorageLockedLabel = state?.secretStorageLocked
    ? (state.lastError?.includes("不可用")
        ? "系统安全存储不可用，已阻止明文降级"
        : "凭据解密失败，已保留原文件")
    : "";
  const maxTtlHours = Math.max(1, caps?.maxGrantTtlHours || 24 * 365);
  const copyAllowedByPolicy = !isManagedError && (!caps || caps.allowCopyPreview);
  const collaborateAllowed = !isManagedError && (
    !caps || COLLABORATE_ACTION_NAMES.some((item) => Boolean(caps.maxActions[item.key]))
  );
  const restrictedCollaborateLabels = caps
    ? COLLABORATE_ACTION_NAMES.filter((item) => !caps.maxActions[item.key]).map((item) => item.label)
    : [];
  const effectivePreset: GrantPreset = collaborateAllowed ? grantPreset : "readonly";

  useEffect(() => {
    if (!collaborateAllowed && grantPreset !== "readonly") {
      setGrantPreset("readonly");
    }
  }, [collaborateAllowed, grantPreset]);

  useEffect(() => {
    if (!copyAllowedByPolicy && grantAllowCopy) {
      setGrantAllowCopy(false);
    }
  }, [copyAllowedByPolicy, grantAllowCopy]);

  useEffect(() => {
    if (grantTtlHours > maxTtlHours) {
      setGrantTtlHours(maxTtlHours);
    }
  }, [grantTtlHours, maxTtlHours]);

  useEffect(() => {
    if (!state?.pairCode) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state?.pairCode?.expiresAt]);

  const clampTtl = (hours: number) => Math.min(Math.max(1, Math.round(Number(hours) || 168)), maxTtlHours);

  const toggleWorkspace = (wsPath: string) => {
    setSelectedWorkspaces((prev) =>
      prev.includes(wsPath) ? prev.filter((item) => item !== wsPath) : [...prev, wsPath],
    );
  };

  const resolveValidSelectedWorkspaces = (): string[] => {
    if (isManaged && caps) {
      const allowedSet = new Set(availableWorkspaces.map((ws) => ws.path));
      return selectedWorkspaces.filter((ws) => allowedSet.has(ws));
    }
    return selectedWorkspaces;
  };

  const buildGrantPayload = (): RemoteRelayGrantInput => ({
    workspaces: resolveValidSelectedWorkspaces(),
    actions: computeActionsForPreset(effectivePreset, copyAllowedByPolicy && grantAllowCopy, caps),
    ttlHours: clampTtl(grantTtlHours),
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
      const workspaces = resolveValidSelectedWorkspaces();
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
    const workspaces = resolveValidSelectedWorkspaces();
    if (workspaces.length === 0) {
      setError("请先从下方列表勾选至少一个允许访问的工作区");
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
    const workspaces = resolveValidSelectedWorkspaces();
    if (workspaces.length === 0) {
      setError("请至少勾选一个允许访问的工作区");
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

  const buildWorkspaceOptions = (currentGranted?: string[]): RemoteRelayWorkspaceOption[] => {
    const list = [...availableWorkspaces];
    if (!isManaged && !isManagedError && Array.isArray(currentGranted)) {
      const known = new Set(list.map((ws) => ws.path));
      for (const p of currentGranted) {
        if (!p || known.has(p)) continue;
        known.add(p);
        const parts = p.split(/[\\/]/).filter(Boolean);
        list.push({
          path: p,
          name: parts[parts.length - 1] || p,
          source: "granted",
        });
      }
    }
    return list;
  };

  const renderWorkspaceSourceLabel = (source: RemoteRelayWorkspaceOption["source"]) => {
    if (source === "managed") return "单位允许";
    if (source === "pinned") return "已置顶";
    if (source === "granted") return "当前已授权";
    return "近期会话";
  };

  const renderGrantFields = (idPrefix: string, currentGranted?: string[]) => {
    const options = buildWorkspaceOptions(currentGranted);
    const emptyMessage = isManagedError
      ? "受管策略异常，暂不可配置授权目录。"
      : isManaged
        ? "单位策略暂未开放可远程访问的工作区，请联系管理员配置。"
        : "暂无可选项目工作区，请先在桌面端打开或置顶具体项目文件夹后点击刷新。";
    const maxDaysLabel = maxTtlHours >= 24 && maxTtlHours % 24 === 0
      ? `${maxTtlHours / 24} 天`
      : `${maxTtlHours} 小时`;

    return (
      <>
        <div className="remote-relay-field">
          <div className="remote-relay-ws-head">
            <span className="remote-relay-field-label">
              {isManaged ? "授权工作区（仅限单位白名单内勾选）" : "授权工作区（从本机已知项目勾选）"}
            </span>
            <button
              type="button"
              className="remote-relay-ws-refresh"
              disabled={workspacesLoading}
              onClick={() => void loadAvailableWorkspaces()}
            >
              <RefreshCw size={11} />
              <span>{workspacesLoading ? "刷新中…" : "刷新"}</span>
            </button>
          </div>
          {options.length === 0 ? (
            <div className="remote-relay-ws-empty">{emptyMessage}</div>
          ) : (
            <div className="remote-relay-ws-list" role="group" aria-label="允许访问的工作区">
              {options.map((ws) => {
                const checked = selectedWorkspaces.includes(ws.path);
                return (
                  <label
                    key={`${idPrefix}-${ws.path}`}
                    className={`remote-relay-ws-item${checked ? " is-selected" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isManagedError}
                      onChange={() => toggleWorkspace(ws.path)}
                    />
                    <div className="remote-relay-ws-info">
                      <span className="remote-relay-ws-name">
                        <span>{ws.name}</span>
                        <span className={`remote-relay-ws-tag${ws.source === "managed" ? " is-managed" : ""}`}>
                          {renderWorkspaceSourceLabel(ws.source)}
                        </span>
                      </span>
                      <span className="remote-relay-ws-path" title={ws.path}>
                        {ws.path}
                      </span>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <div className="remote-relay-field">
          <span className="remote-relay-field-label">权限档位</span>
          <div className="remote-relay-preset-grid" role="radiogroup" aria-label="设备权限档位">
            <button
              type="button"
              role="radio"
              aria-checked={effectivePreset === "readonly"}
              disabled={isManagedError}
              className={`remote-relay-preset-card${effectivePreset === "readonly" ? " is-active" : ""}${isManagedError ? " is-locked" : ""}`}
              onClick={() => setGrantPreset("readonly")}
            >
              <span className="remote-relay-preset-title">只读查看与预览</span>
              <span className="remote-relay-preset-desc">
                仅可查看会话、浏览所选目录与安全预览文件，不可发送指令或审批。
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={effectivePreset === "collaborate"}
              disabled={!collaborateAllowed}
              className={`remote-relay-preset-card${effectivePreset === "collaborate" ? " is-active" : ""}${!collaborateAllowed ? " is-locked" : ""}`}
              onClick={() => {
                if (collaborateAllowed) setGrantPreset("collaborate");
              }}
            >
              <span className="remote-relay-preset-title">
                <span>日常办公协同</span>
                {!collaborateAllowed && (
                  <span className="remote-relay-lock-tag">
                    <Lock size={10} />
                    <span>由单位策略限制为只读</span>
                  </span>
                )}
              </span>
              <span className="remote-relay-preset-desc">
                支持查看会话、发送追问、上传附件、安全预览与任务审批（受远程沙箱保护）。
              </span>
              {collaborateAllowed && restrictedCollaborateLabels.length > 0 && (
                <span className="remote-relay-preset-note">
                  已按单位策略限制：{restrictedCollaborateLabels.join("、")}
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="remote-relay-grant-options">
          <label className={`remote-relay-grant-check${!copyAllowedByPolicy ? " is-locked" : ""}`}>
            <input
              type="checkbox"
              checked={copyAllowedByPolicy && grantAllowCopy}
              disabled={!copyAllowedByPolicy}
              onChange={(e) => {
                if (copyAllowedByPolicy) setGrantAllowCopy(e.target.checked);
              }}
            />
            <span>允许预览时复制内容</span>
            {!copyAllowedByPolicy && (
              <span className="remote-relay-lock-tag">
                <Lock size={10} />
                <span>由单位策略禁止</span>
              </span>
            )}
          </label>

          <div className="remote-relay-policy-note">
            <Lock size={12} />
            <span>
              {caps?.allowDownloadOriginal
                ? "原件下载与外发已由单位单次文件审批流管控，不可在设备权限中常驻开启。"
                : "原件下载与外发默认关闭，不支持由设备授权自行开启。"}
            </span>
          </div>

          <div className="remote-relay-ttl-row">
            <span>授权有效期</span>
            {TTL_PRESETS.map((preset) => {
              const disabled = isManagedError || preset.hours > maxTtlHours;
              const active = grantTtlHours === preset.hours;
              return (
                <button
                  key={`${idPrefix}-ttl-${preset.hours}`}
                  type="button"
                  disabled={disabled}
                  className={`remote-relay-ttl-chip${active ? " is-active" : ""}`}
                  onClick={() => setGrantTtlHours(preset.hours)}
                >
                  {preset.label}
                </button>
              );
            })}
            <input
              type="number"
              min={1}
              max={maxTtlHours}
              disabled={isManagedError}
              className="remote-relay-input remote-relay-ttl-input"
              aria-label="授权有效期小时数"
              value={grantTtlHours}
              onChange={(e) => setGrantTtlHours(clampTtl(Number(e.target.value)))}
            />
            <span>小时</span>
            <span className="remote-relay-ttl-cap">
              {isManaged ? `单位上限：${maxTtlHours} 小时` : `最长 ${maxDaysLabel}`}
            </span>
          </div>
        </div>
      </>
    );
  };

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

      {state && (
        <div
          className={`remote-relay-banner${
            isManagedError || state.secretStorageLocked
              ? " is-error"
              : isManaged
                ? " is-managed"
                : " is-personal"
          }`}
        >
          {isManagedError || state.secretStorageLocked
            ? <ShieldAlert size={15} />
            : isManaged
              ? <ShieldCheck size={15} />
              : <Lock size={14} />}
          <div className="remote-relay-banner-body">
            <span className="remote-relay-banner-title">
              {isManaged
                ? `单位受管 · ${state.orgName || "已启用策略"}`
                : isManagedError
                  ? "受管策略异常（已暂停远程访问，阻止降级为个人模式）"
                  : "个人自用模式（未接入单位受管策略）"}
              {state.secretStorageLocked ? ` · ${secretStorageLockedLabel}` : ""}
            </span>
            <span className="remote-relay-banner-sub">
              {isManaged
                ? `安全上限由单位策略锁定（仅允许在白名单与权限上限内进一步收紧，不可放宽）${state.policyCaps?.watermarkEnabled ? " · 已强制预览水印" : ""}`
                : isManagedError
                  ? "请联系管理员检查单位策略配置或签名公钥。"
                  : "当前配置仅用于本机防手机丢失、防误操作与项目隔离；企业强制管控需由管理员下发受管策略。"}
            </span>
          </div>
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
                            setSelectedWorkspaces([...(dev.workspaces || [])]);
                            setGrantPreset(
                              dev.needsScopeUpgrade
                                ? (collaborateAllowed ? "collaborate" : "readonly")
                                : inferPresetFromActions(dev.actions, collaborateAllowed),
                            );
                            setGrantAllowCopy(Boolean(dev.actions?.copyContent && copyAllowedByPolicy));
                            if (dev.expiresAt) {
                              const remainHours = Math.ceil((Date.parse(dev.expiresAt) - Date.now()) / 3600_000);
                              if (Number.isFinite(remainHours) && remainHours > 0) {
                                setGrantTtlHours(clampTtl(remainHours));
                              }
                            }
                            void loadAvailableWorkspaces();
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
                      {renderGrantFields(`remote-dev-${dev.deviceId}`, dev.workspaces)}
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
                      ? (secretStorageLockedLabel || "凭据解密失败，已保留原文件")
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
