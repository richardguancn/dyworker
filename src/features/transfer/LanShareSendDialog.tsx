import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Brain, Check, Copy, Edit3, Eye, EyeOff, Folder, Link2, Loader2, MessageSquare, Package, Radio, RefreshCw, Send, Sparkles, UserCheck, X } from "lucide-react";
import { PluginGlyph, pluginTileStyle, resolvePluginVisual } from "../../lib/pluginIcons";
import { AppLoadingIcon } from "../../AppLoading";
import { useLanShareStore } from "../../state/lanShareStore";
import { useLayoutStore } from "../../state/layoutStore";
import { useSettingsStore } from "../../state/settingsStore";
import type { LanIdentity, LanOutgoingTransfer, LanPeerRecord, LanShareKind } from "../../types";

function kindLabel(kind: LanShareKind): string {
  if (kind === "project") return "项目";
  if (kind === "plugin") return "插件";
  if (kind === "skill") return "个人技能";
  if (kind === "memory") return "记忆";
  return "任务会话";
}

function platformLabel(platform: string): string {
  if (platform === "darwin") return "macOS";
  if (platform === "win32") return "Windows";
  if (platform === "linux") return "Linux";
  return platform || "未知系统";
}

function peerInitial(peer: { displayName?: string; account?: string }): string {
  const source = String(peer.displayName || peer.account || "同").trim();
  return source.slice(0, 1).toUpperCase() || "同";
}

export function LanShareSendDialog() {
  const sendTarget = useLanShareStore((s) => s.sendTarget);
  const closeLanShareSend = useLanShareStore((s) => s.closeLanShareSend);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selfInfo, setSelfInfo] = useState<LanIdentity | null>(null);
  const [discoverable, setDiscoverable] = useState(true);
  const [nickname, setNickname] = useState("");
  const [editingNick, setEditingNick] = useState(false);
  const [nickDraft, setNickDraft] = useState("");
  const [peers, setPeers] = useState<LanPeerRecord[]>([]);
  const [localAddresses, setLocalAddresses] = useState<string[]>([]);
  const [manualInput, setManualInput] = useState("");
  const [connectingPeer, setConnectingPeer] = useState(false);
  const [copiedIp, setCopiedIp] = useState(false);
  const [transfersByPeer, setTransfersByPeer] = useState<Record<string, LanOutgoingTransfer>>({});
  const [sendingPeerId, setSendingPeerId] = useState("");
  const [error, setError] = useState("");
  const [discoveryError, setDiscoveryError] = useState("");

  const pluginCustomizations = useSettingsStore((s) => s.settings.pluginCustomizations);
  const pluginBundleVisuals = useLayoutStore((s) => s.pluginBundleVisuals);
  const bridge = typeof window !== "undefined" ? window.dyworker : undefined;

  const syncLanSettingsToStore = (patch: { enabled?: boolean; nickname?: string; manualPeers?: string[] }) => {
    const store = useSettingsStore.getState();
    const cur = store.settings;
    const prev = cur.lanShare || { enabled: true, nickname: "", manualPeers: [] };
    store.setSettings({
      ...cur,
      lanShare: {
        enabled: patch.enabled !== undefined ? patch.enabled : prev.enabled !== false,
        nickname: patch.nickname !== undefined ? patch.nickname : (prev.nickname || ""),
        manualPeers: patch.manualPeers !== undefined ? patch.manualPeers : (prev.manualPeers || []),
      },
    });
  };

  useEffect(() => {
    if (!sendTarget) return;
    let active = true;
    setLoading(true);
    setError("");
    setEditingNick(false);
    setTransfersByPeer({});

    const loadState = async () => {
      if (!bridge?.getLanShareState) {
        if (active) {
          setError("当前环境不支持局域网分享");
          setLoading(false);
        }
        return;
      }
      try {
        const state = await bridge.getLanShareState();
        if (!active) return;
        if (!state?.ok) {
          setError(state?.error || "获取局域网状态失败");
        } else {
          setSelfInfo(state.self || null);
          setDiscoverable(state.discoverable !== false);
          setNickname(state.nickname || "");
          setNickDraft(state.nickname || "");
          setLocalAddresses(Array.isArray(state.localAddresses) ? state.localAddresses : []);
          setPeers(Array.isArray(state.peers) ? state.peers : []);
          setDiscoveryError(state.discoveryError || "");
        }
        // 打开弹窗时主动再发一次探测包，加快列表出现
        const refreshed = await bridge.refreshLanSharePeers?.().catch(() => null);
        if (active && refreshed?.ok) {
          setPeers(Array.isArray(refreshed.peers) ? refreshed.peers : []);
          if (refreshed.self) setSelfInfo(refreshed.self);
        }
      } catch (err: any) {
        if (active) setError(String(err?.message || err));
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadState();

    const offPeers = bridge?.onLanSharePeersUpdated?.((nextPeers) => {
      if (active) setPeers(Array.isArray(nextPeers) ? nextPeers : []);
    });
    const offTransfer = bridge?.onLanShareTransferUpdate?.((transfer) => {
      if (!active || !transfer?.peerId) return;
      setTransfersByPeer((prev) => ({
        ...prev,
        [transfer.peerId]: transfer,
      }));
    });

    return () => {
      active = false;
      offPeers?.();
      offTransfer?.();
    };
  }, [bridge, sendTarget]);

  useEffect(() => {
    if (!sendTarget) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (editingNick) {
        setNickDraft(nickname);
        setEditingNick(false);
        return;
      }
      closeLanShareSend();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [closeLanShareSend, editingNick, nickname, sendTarget]);

  if (!sendTarget) return null;

  const handleRefresh = async () => {
    if (!bridge?.refreshLanSharePeers || refreshing) return;
    setRefreshing(true);
    setError("");
    try {
      const res = await bridge.refreshLanSharePeers();
      if (res?.ok) {
        setPeers(Array.isArray(res.peers) ? res.peers : []);
        if (res.self) setSelfInfo(res.self);
      }
    } catch (err: any) {
      setError(String(err?.message || err));
    } finally {
      window.setTimeout(() => setRefreshing(false), 300);
    }
  };

  const handleToggleDiscoverable = async () => {
    if (!bridge?.updateLanShareConfig) return;
    const nextEnabled = !discoverable;
    setDiscoverable(nextEnabled);
    const res = await bridge.updateLanShareConfig({ enabled: nextEnabled }).catch(() => null);
    if (res?.ok) {
      const resolved = res.discoverable !== false;
      setDiscoverable(resolved);
      if (res.self) setSelfInfo(res.self);
      syncLanSettingsToStore({ enabled: resolved });
    }
  };

  const handleSaveNickname = async () => {
    if (!bridge?.updateLanShareConfig) return;
    const res = await bridge.updateLanShareConfig({ nickname: nickDraft.trim() }).catch(() => null);
    if (res?.ok) {
      const nextNick = res.nickname || "";
      setNickname(nextNick);
      setNickDraft(nextNick);
      if (res.self) setSelfInfo(res.self);
      syncLanSettingsToStore({ nickname: nextNick });
    }
    setEditingNick(false);
  };

  const handleSendToPeer = async (peer: LanPeerRecord) => {
    if (!bridge?.sendLanShare || sendingPeerId) return;
    setError("");
    setSendingPeerId(peer.deviceId);
    try {
      const res = await bridge.sendLanShare({
        peerId: peer.deviceId,
        kind: sendTarget.kind,
        sessionId: sendTarget.sessionId,
        workspacePath: sendTarget.workspacePath,
        pluginTarget: sendTarget.pluginTarget,
        includeData: sendTarget.includeData,
        includeConfig: sendTarget.includeConfig,
        skillId: sendTarget.skillId,
        skillScope: sendTarget.skillScope,
        memoryScope: sendTarget.memoryScope,
        memoryId: sendTarget.memoryId,
        memoryPageRelPath: sendTarget.memoryPageRelPath,
      });
      if (res?.transfer) {
        setTransfersByPeer((prev) => ({
          ...prev,
          [peer.deviceId]: res.transfer!,
        }));
      }
      if (!res?.ok) {
        setError(res?.error || `发送给 ${peer.displayName} 失败`);
      }
    } catch (err: any) {
      setError(String(err?.message || err));
    } finally {
      setSendingPeerId("");
    }
  };

  const handleCancelTransfer = async (transfer: LanOutgoingTransfer) => {
    if (!bridge?.cancelLanShare) return;
    await bridge.cancelLanShare({ transferId: transfer.transferId }).catch(() => null);
  };

  const handleConnectManualPeer = async () => {
    const addr = manualInput.trim();
    if (!addr || !bridge?.addLanSharePeer || connectingPeer) return;
    setConnectingPeer(true);
    setError("");
    try {
      const res = await bridge.addLanSharePeer({ address: addr });
      if (!res?.ok) {
        setError(res?.error || "无法连接该地址");
        return;
      }
      if (Array.isArray(res.peers)) setPeers(res.peers);
      if (Array.isArray(res.manualPeers)) syncLanSettingsToStore({ manualPeers: res.manualPeers });
      setManualInput("");
    } catch (err: any) {
      setError(String(err?.message || err));
    } finally {
      setConnectingPeer(false);
    }
  };

  const handleCopyLocalIp = async (ip: string) => {
    try {
      if (bridge?.writeClipboardText) await bridge.writeClipboardText(ip);
      else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(ip);
      setCopiedIp(true);
      window.setTimeout(() => setCopiedIp(false), 1600);
    } catch {}
  };

  const KindIcon = sendTarget.kind === "project"
    ? Folder
    : sendTarget.kind === "plugin"
      ? Package
      : sendTarget.kind === "skill"
        ? Sparkles
        : sendTarget.kind === "memory"
          ? Brain
          : MessageSquare;
  const pluginKey = String(sendTarget.pluginTarget || "").trim();
  const bundleVisual = pluginKey ? pluginBundleVisuals[pluginKey] : undefined;
  const pluginVisual = sendTarget.kind === "plugin"
    ? resolvePluginVisual(
      [pluginKey],
      pluginCustomizations,
      {
        displayName: bundleVisual?.displayName || sendTarget.title,
        author: sendTarget.author || bundleVisual?.author || "",
        icon: sendTarget.icon || bundleVisual?.icon || "",
        iconColor: sendTarget.iconColor || bundleVisual?.iconColor || "",
      },
    )
    : null;
  const targetDisplayTitle = pluginVisual?.displayName || sendTarget.title;
  const targetIconStyle = sendTarget.kind === "plugin" && pluginVisual
    ? pluginTileStyle(pluginVisual.iconColor, pluginKey || sendTarget.title)
    : undefined;

  return createPortal(
    <div className="dialog-overlay lan-share-overlay" role="dialog" aria-label="局域网分享">
      <div className="add-plugin-dialog lan-share-dialog">
        <header className="add-plugin-header">
          <div className="add-plugin-header-title">
            <h2>局域网分享</h2>
            <p className="add-plugin-sub">点击同一局域网内的在线用户发送分享请求，对方同意后自动传输并导入。</p>
          </div>
          <button className="icon-button subtle" onClick={closeLanShareSend} aria-label="关闭">
            <X size={16} />
          </button>
        </header>

        <div className="lan-share-target-card">
          <div className="lan-share-target-icon" style={targetIconStyle}>
            {sendTarget.kind === "plugin" && pluginVisual
              ? <PluginGlyph iconId={pluginVisual.iconId} color={pluginVisual.iconColor} size={18} />
              : <KindIcon size={18} />}
          </div>
          <div className="lan-share-target-body">
            <div className="lan-share-target-head">
              <span className="plugin-tag">{kindLabel(sendTarget.kind)}</span>
              <strong>{targetDisplayTitle}</strong>
              {sendTarget.kind === "plugin" && pluginVisual?.author ? (
                <span className="plugin-tag">{pluginVisual.author}</span>
              ) : null}
            </div>
            {sendTarget.subtitle ? <p>{sendTarget.subtitle}</p> : null}
          </div>
        </div>

        <div className="lan-share-self-bar">
          <div className="lan-share-self-info">
            <div className="lan-share-self-name-row">
              <span className="lan-share-self-label">本机显示名称：</span>
              {editingNick ? (
                <div className="lan-share-nick-edit">
                  <input
                    value={nickDraft}
                    maxLength={40}
                    placeholder="输入显示昵称（留空使用账号或系统名）"
                    onChange={(e) => setNickDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleSaveNickname();
                      if (e.key === "Escape") { setNickDraft(nickname); setEditingNick(false); }
                    }}
                    autoFocus
                  />
                  <button type="button" className="plugins-text-button" onClick={() => void handleSaveNickname()}>保存</button>
                </div>
              ) : (
                <>
                  <strong>{selfInfo?.displayName || "本机"}</strong>
                  {selfInfo?.account ? (
                    <span className="lan-share-account-badge">
                      <UserCheck size={12} /> {selfInfo.account}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="lan-share-icon-link"
                    title="修改局域网显示昵称"
                    onClick={() => { setNickDraft(nickname); setEditingNick(true); }}
                  >
                    <Edit3 size={13} />
                  </button>
                </>
              )}
            </div>
            {localAddresses.length > 0 && (
              <div className="lan-share-self-ip-row">
                <span>本机 IP：{localAddresses[0]}</span>
                <button
                  type="button"
                  className="lan-share-icon-link"
                  title="复制本机 IP 发给跨网段同事"
                  onClick={() => void handleCopyLocalIp(localAddresses[0])}
                >
                  {copiedIp ? <Check size={12} /> : <Copy size={12} />}
                </button>
              </div>
            )}
          </div>

          <div className="lan-share-self-controls">
            <button
              type="button"
              className={`plugins-text-button ${discoverable ? "is-on" : ""}`}
              title={discoverable
                ? "当前允许局域网内其他设备发现并发送给你（也可在 设置 → 网络配置 中调整）"
                : "当前处于隐身状态，其他设备无法发现或发送给你（点击可开启，也可在 设置 → 网络配置 中调整）"}
              onClick={() => void handleToggleDiscoverable()}
            >
              {discoverable ? <Eye size={14} /> : <EyeOff size={14} />}
              <span>{discoverable ? "可被发现" : "已隐身（点此开启）"}</span>
            </button>
            <button
              type="button"
              className="plugins-text-button"
              onClick={() => void handleRefresh()}
              disabled={refreshing || loading}
            >
              <RefreshCw size={14} className={refreshing ? "spin" : ""} />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {discoveryError ? (
          <div className="plugins-message warn">
            <AlertTriangle size={14} />
            <span>局域网发现端口初始化受限：{discoveryError}</span>
          </div>
        ) : null}

        {error ? (
          <div className="plugins-message bad">
            <AlertTriangle size={14} /> <span>{error}</span>
          </div>
        ) : null}

        <div className="lan-share-manual-connect">
          <Link2 size={14} />
          <input
            type="text"
            aria-label="跨网段直连 IP"
            placeholder="跨子网找不到？直接输入对方 IP 连接（如 172.168.138.154）"
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleConnectManualPeer();
            }}
            disabled={connectingPeer}
          />
          <button
            type="button"
            className="plugins-text-button"
            disabled={!manualInput.trim() || connectingPeer}
            onClick={() => void handleConnectManualPeer()}
          >
            {connectingPeer ? <Loader2 size={13} className="spin" /> : null}
            <span>{connectingPeer ? "连接中" : "连接"}</span>
          </button>
        </div>

        <div className="lan-share-peers-section">
          <div className="lan-share-peers-head">
            <span><Radio size={14} /> 局域网在线用户（{peers.length}）</span>
          </div>

          {loading ? (
            <div className="add-plugin-created-loading">
              <AppLoadingIcon size={18} decorative /> 正在搜索同一局域网内的 DYWorker 用户…
            </div>
          ) : peers.length === 0 ? (
            <div className="lan-share-empty">
              <Radio size={22} />
              <strong>暂未发现其他在线用户</strong>
              <p>若双方在不同子网/VLAN（如 .139 与 .138 网段），路由器会拦截自动广播，请在上方直接输入对方 IP 连接（双方均需更新到最新版 DYWorker）。</p>
            </div>
          ) : (
            <div className="lan-share-peer-list">
              {peers.map((peer) => {
                const transfer = transfersByPeer[peer.deviceId];
                const isSendingThis = sendingPeerId === peer.deviceId;
                const isWaiting = transfer?.status === "waiting";
                const isTransferring = transfer?.status === "transferring";
                const isCompleted = transfer?.status === "completed";
                const isRejected = transfer?.status === "rejected";
                const isFailed = transfer?.status === "failed";

                return (
                  <div className="lan-share-peer-row" key={peer.deviceId}>
                    <div className="lan-share-peer-avatar">{peerInitial(peer)}</div>
                    <div className="lan-share-peer-info">
                      <div className="lan-share-peer-name">
                        <strong>{peer.displayName}</strong>
                        {peer.account ? (
                          <span className="lan-share-account-badge">
                            <UserCheck size={11} /> {peer.account}
                          </span>
                        ) : null}
                      </div>
                      <div className="lan-share-peer-meta">
                        <span>{peer.host || "未知设备"}</span>
                        <span>·</span>
                        <span>{platformLabel(peer.platform)}</span>
                        <span>·</span>
                        <span>{peer.ip}</span>
                      </div>
                      {isWaiting ? (
                        <div className="lan-share-peer-status waiting">等待对方点击同意…</div>
                      ) : isTransferring ? (
                        <div className="lan-share-peer-status waiting">正在传输并等待对方导入…</div>
                      ) : isCompleted ? (
                        <div className="lan-share-peer-status ok">对方已接收并完成导入</div>
                      ) : isRejected ? (
                        <div className="lan-share-peer-status warn">{transfer?.error || "对方已拒绝"}</div>
                      ) : isFailed ? (
                        <div className="lan-share-peer-status bad">{transfer?.error || "发送失败"}</div>
                      ) : null}
                    </div>
                    <div className="lan-share-peer-action">
                      {isWaiting && transfer ? (
                        <button
                          type="button"
                          className="plugins-text-button"
                          onClick={() => void handleCancelTransfer(transfer)}
                        >
                          取消
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="lan-share-send-btn"
                          disabled={Boolean(sendingPeerId) || isTransferring}
                          onClick={() => void handleSendToPeer(peer)}
                        >
                          {isSendingThis || isTransferring ? (
                            <Loader2 size={14} className="spin" />
                          ) : isCompleted ? (
                            <Check size={14} />
                          ) : (
                            <Send size={14} />
                          )}
                          <span>
                            {isSendingThis ? "发送中" : isCompleted ? "再次发送" : isRejected || isFailed ? "重发" : "发送"}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
