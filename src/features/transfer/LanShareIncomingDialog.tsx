import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Brain, Check, Folder, Loader2, MessageSquare, Package, Radio, Sparkles, UserCheck, X } from "lucide-react";
import { PluginGlyph, pluginTileStyle } from "../../lib/pluginIcons";
import { formatShareBytes } from "../../lib/pluginShare";
import { useLanShareStore } from "../../state/lanShareStore";
import { refreshMemories, refreshSkills } from "../../state/panelActions";
import { useSessionStore } from "../../state/sessionStore";
import { pluginHotMountRef } from "../../state/sharedRefs";
import { useViewStore } from "../../state/viewStore";
import type { LanIncomingOffer, LanShareKind, SessionRecord } from "../../types";

function kindTitle(kind: LanShareKind): string {
  if (kind === "project") return "项目";
  if (kind === "plugin") return "插件";
  if (kind === "skill") return "个人技能";
  if (kind === "memory") return "记忆";
  return "任务会话";
}

function describeOfferSummary(offer: LanIncomingOffer): string {
  if (offer.kind === "plugin") {
    return `包名：${offer.meta?.packageName || offer.fileName}${offer.meta?.pluginVersion ? ` · v${offer.meta.pluginVersion}` : ""}`;
  }
  if (offer.kind === "skill") {
    const count = Number(offer.meta?.skillCount || 1);
    const tplCount = Number(offer.meta?.templateCount || 0);
    const dirCount = Number(offer.meta?.directoryCount || 0);
    const fileCount = Number(offer.meta?.fileCount || 0);
    if (count === 1) {
      if (dirCount === 1) {
        return `1 个文件技能${fileCount ? `（含 ${fileCount} 个文件）` : ""}`;
      }
      return "1 个本地工作模板";
    }
    const detail = [tplCount ? `本地模板 ${tplCount}` : "", dirCount ? `文件技能 ${dirCount}` : ""].filter(Boolean).join("，");
    const names = Array.isArray(offer.meta?.skillNames) && offer.meta.skillNames.length
      ? ` · ${offer.meta.skillNames.slice(0, 3).join("、")}${offer.meta.skillNames.length > 3 ? " 等" : ""}`
      : "";
    return `共 ${count} 个个人技能${detail ? `（${detail}）` : ""}${names}`;
  }
  if (offer.kind === "memory") {
    const count = Number(offer.meta?.memoryCount || 1);
    const cats = Array.isArray(offer.meta?.categories) && offer.meta.categories.length
      ? ` · ${offer.meta.categories.join("、")}`
      : "";
    return `${count} 条记忆${cats}`;
  }
  return `${offer.meta?.sessionCount || 1} 个任务${offer.meta?.attachmentCount ? ` · ${offer.meta.attachmentCount} 个附件` : ""}`;
}

function platformLabel(platform: string): string {
  if (platform === "darwin") return "macOS";
  if (platform === "win32") return "Windows";
  if (platform === "linux") return "Linux";
  return platform || "";
}

export function LanShareIncomingDialog() {
  const incomingQueue = useLanShareStore((s) => s.incomingQueue);
  const setIncomingQueue = useLanShareStore((s) => s.setIncomingQueue);
  const pushIncomingOffer = useLanShareStore((s) => s.pushIncomingOffer);
  const removeIncomingOffer = useLanShareStore((s) => s.removeIncomingOffer);

  const [busyAction, setBusyAction] = useState<"" | "accept" | "reject">("");
  const [importData, setImportData] = useState(true);
  const [overwriteData, setOverwriteData] = useState(false);
  const [overwriteExisting, setOverwriteExisting] = useState(false);
  const [importConfig, setImportConfig] = useState(true);
  const [error, setError] = useState("");

  const current = incomingQueue[0] || null;
  const bridge = typeof window !== "undefined" ? window.dyworker : undefined;

  useEffect(() => {
    if (!current) return;
    setImportData(Boolean(current.meta?.includesData));
    setOverwriteData(false);
    setOverwriteExisting(false);
    setImportConfig(Boolean(current.meta?.includesConfig));
    setError("");
  }, [current?.transferId]);

  useEffect(() => {
    if (!bridge) return;
    void bridge.getLanShareState?.().then((state) => {
      if (state?.ok && Array.isArray(state.incoming) && state.incoming.length) {
        setIncomingQueue(state.incoming);
      }
    }).catch(() => {});

    const offIncoming = bridge.onLanShareIncoming?.((offer) => {
      pushIncomingOffer(offer);
    });
    const offCancelled = bridge.onLanShareIncomingCancelled?.((payload) => {
      if (payload?.transferId) removeIncomingOffer(payload.transferId);
    });
    const offImported = bridge.onLanShareImported?.((payload) => {
      const { setNotice, setError: setViewError } = useViewStore.getState();
      if (payload?.kind === "plugin") {
        const res = payload.result || {};
        const entryId = String(res.entryId || res.packageName || "");
        if (entryId) {
          void pluginHotMountRef.current.mountClientPlugin(entryId, { openSlot: true }).catch(() => null);
        }
        setNotice(`已从局域网接收并安装插件「${res.displayName || payload.offer?.title || entryId}」`);
        return;
      }

      if (payload?.kind === "skill") {
        void refreshSkills(false);
        const res = payload.result || {};
        const parts = [`已从局域网接收并导入 ${res.total ?? res.added ?? 0} 个个人技能`];
        if (res.overwritten) parts.push(`覆盖 ${res.overwritten} 个`);
        if (res.renamed) parts.push(`同名另存 ${res.renamed} 个`);
        setNotice(parts.join("，"));
        return;
      }

      if (payload?.kind === "memory") {
        void refreshMemories();
        const res = payload.result || {};
        const parts = [`已从局域网接收并导入 ${res.added ?? 0} 条记忆`];
        if (res.skipped) parts.push(`跳过 ${res.skipped} 条重复`);
        if (res.convertedToGlobal) parts.push(`${res.convertedToGlobal} 条项目记忆转为全局`);
        setNotice(parts.join("，"));
        return;
      }

      const res = payload?.result;
      const imported: SessionRecord[] = Array.isArray(res?.sessions) ? res.sessions : [];
      if (!imported.length) return;
      const { setSessions, setPendingAutoOpenSessionId, setPinnedWorkspacePaths } = useSessionStore.getState();
      const importedIds = new Set(imported.map((item) => item.id));
      setSessions((list) => [...imported, ...list.filter((item) => !importedIds.has(item.id))]);
      if (res?.pinnedWorkspace) {
        setPinnedWorkspacePaths((list) => (list.includes(res.pinnedWorkspace) ? list : [...list, res.pinnedWorkspace]));
      }
      setPendingAutoOpenSessionId(imported[0].id);

      const parts = [`已从局域网接收并导入 ${res?.added || imported.length} 个任务`];
      if (res?.attachments) parts.push(`${res.attachments} 个附件`);
      if (res?.renamed) parts.push(`${res.renamed} 个任务编号重复已另存`);
      setNotice(parts.join("，"));
      if (res?.missingWorkspaces?.length) {
        setViewError(`以下工作目录在本机不存在，任务已导入但工作目录不可用：${res.missingWorkspaces.join("、")}`);
      }
    });

    return () => {
      offIncoming?.();
      offCancelled?.();
      offImported?.();
    };
  }, [bridge, pushIncomingOffer, removeIncomingOffer, setIncomingQueue]);

  if (!current) return null;

  const handleRespond = async (accepted: boolean) => {
    if (!bridge?.respondLanShareIncoming || busyAction) return;
    setError("");
    setBusyAction(accepted ? "accept" : "reject");
    try {
      const res = await bridge.respondLanShareIncoming({
        transferId: current.transferId,
        accepted,
        importData,
        overwriteData,
        overwriteExisting,
        importConfig,
      });
      if (!accepted) {
        removeIncomingOffer(current.transferId);
        return;
      }
      if (!res?.ok) {
        const message = res?.error || "接收并导入失败";
        if (useLanShareStore.getState().incomingQueue.some((offer) => offer.transferId === current.transferId)) {
          setError(message);
        } else {
          useViewStore.getState().setError(message);
        }
        return;
      }
      removeIncomingOffer(current.transferId);
    } catch (err: any) {
      setError(String(err?.message || err));
    } finally {
      setBusyAction("");
    }
  };

  const KindIcon = current.kind === "project"
    ? Folder
    : current.kind === "plugin"
      ? Package
      : current.kind === "skill"
        ? Sparkles
        : current.kind === "memory"
          ? Brain
          : MessageSquare;
  const senderLabel = current.sender?.displayName || current.sender?.account || current.sender?.host || "局域网用户";
  const hasPluginData = current.kind === "plugin" && Boolean(current.meta?.includesData);
  const hasPluginConfig = current.kind === "plugin" && Boolean(current.meta?.includesConfig);
  const isSkillOffer = current.kind === "skill";
  const isMemoryOffer = current.kind === "memory";
  const memoryPreview = isMemoryOffer ? String(current.meta?.preview || "").trim() : "";
  const workspaceItemCount = isMemoryOffer ? Number(current.meta?.workspaceItemCount || 0) : 0;
  const pluginIconId = current.kind === "plugin" ? String(current.meta?.icon || "").trim() : "";
  const pluginIconColor = current.kind === "plugin" ? String(current.meta?.iconColor || "").trim() : "";
  const pluginAuthor = current.kind === "plugin" ? String(current.meta?.author || "").trim() : "";
  const pluginTileCss = current.kind === "plugin"
    ? pluginTileStyle(pluginIconColor, String(current.meta?.packageName || current.title))
    : undefined;

  return createPortal(
    <div className="dialog-overlay lan-share-overlay" role="dialog" aria-label="收到局域网分享">
      <div className="add-plugin-dialog lan-share-incoming-dialog">
        <header className="add-plugin-header">
          <div className="add-plugin-header-title">
            <h2>
              收到局域网分享
              {incomingQueue.length > 1 ? `（1 / ${incomingQueue.length}）` : ""}
            </h2>
            <p className="add-plugin-sub">确认接收后将自动从发送方传输并导入到你的 DYWorker。</p>
          </div>
          <button
            className="icon-button subtle"
            disabled={busyAction !== ""}
            onClick={() => void handleRespond(false)}
            aria-label="拒绝并关闭"
          >
            <X size={16} />
          </button>
        </header>

        <div className="lan-share-sender-card">
          <div className="lan-share-peer-avatar">{senderLabel.slice(0, 1).toUpperCase()}</div>
          <div className="lan-share-peer-info">
            <div className="lan-share-peer-name">
              <strong>{senderLabel}</strong>
              {current.sender?.account ? (
                <span className="lan-share-account-badge">
                  <UserCheck size={11} /> {current.sender.account}
                </span>
              ) : null}
            </div>
            <div className="lan-share-peer-meta">
              <Radio size={11} />
              <span>{current.sender?.host || "未知设备"}</span>
              {current.sender?.platform ? (
                <>
                  <span>·</span>
                  <span>{platformLabel(current.sender.platform)}</span>
                </>
              ) : null}
              <span>·</span>
              <span>{current.senderIp}</span>
            </div>
          </div>
        </div>

        <div className="lan-share-target-card">
          <div className="lan-share-target-icon" style={pluginTileCss}>
            {current.kind === "plugin"
              ? <PluginGlyph iconId={pluginIconId} color={pluginIconColor} size={18} />
              : <KindIcon size={18} />}
          </div>
          <div className="lan-share-target-body">
            <div className="lan-share-target-head">
              <span className="plugin-tag">{kindTitle(current.kind)}</span>
              <strong>{current.title}</strong>
              {pluginAuthor ? <span className="plugin-tag">{pluginAuthor}</span> : null}
              <span className="plugin-tag">{formatShareBytes(current.sizeBytes)}</span>
            </div>
            <p>{describeOfferSummary(current)}</p>
          </div>
        </div>

        {isSkillOffer ? (
          <div className="plugin-share-data-box">
            <label className="plugin-share-checkbox">
              <input
                type="checkbox"
                checked={overwriteExisting}
                disabled={busyAction !== ""}
                onChange={(e) => setOverwriteExisting(e.target.checked)}
              />
              <span>如本机已有同名技能，允许覆盖（默认另存保留本机技能）</span>
            </label>
          </div>
        ) : null}

        {isMemoryOffer && (memoryPreview || workspaceItemCount > 0) ? (
          <div className="plugin-share-data-box">
            {memoryPreview ? <p className="dialog-note">{memoryPreview}{memoryPreview.length >= 80 ? "…" : ""}</p> : null}
            {workspaceItemCount > 0 ? (
              <p className="dialog-note">包含 {workspaceItemCount} 条项目记忆，若本机无对应工作目录将自动转为全局记忆导入。</p>
            ) : null}
          </div>
        ) : null}

        {hasPluginData || hasPluginConfig ? (
          <div className="plugin-share-data-box">
            {hasPluginData ? (
              <>
                <label className="plugin-share-checkbox">
                  <input
                    type="checkbox"
                    checked={importData}
                    disabled={busyAction !== ""}
                    onChange={(e) => setImportData(e.target.checked)}
                  />
                  <span>导入发送方附带的插件数据（{Array.isArray(current.meta?.includedDataFiles) ? current.meta.includedDataFiles.length : 1} 个文件）</span>
                </label>
                {importData ? (
                  <label className="plugin-share-checkbox plugin-share-overwrite">
                    <input
                      type="checkbox"
                      checked={overwriteData}
                      disabled={busyAction !== ""}
                      onChange={(e) => setOverwriteData(e.target.checked)}
                    />
                    <span>如本机已有同名数据文件，允许覆盖（默认跳过保留本机数据）</span>
                  </label>
                ) : null}
              </>
            ) : null}
            {hasPluginConfig ? (
              <label className="plugin-share-checkbox">
                <input
                  type="checkbox"
                  checked={importConfig}
                  disabled={busyAction !== ""}
                  onChange={(e) => setImportConfig(e.target.checked)}
                />
                <span>导入发送方附带的插件设置配置</span>
              </label>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <div className="plugins-message bad">
            <AlertTriangle size={14} /> <span>{error}</span>
          </div>
        ) : null}

        <div className="add-plugin-actions">
          <button
            type="button"
            className="plugins-text-button"
            disabled={busyAction !== ""}
            onClick={() => void handleRespond(false)}
          >
            {busyAction === "reject" ? <Loader2 size={14} className="spin" /> : null}
            <span>拒绝</span>
          </button>
          <button
            type="button"
            className="add-plugin-submit"
            disabled={busyAction !== ""}
            onClick={() => void handleRespond(true)}
          >
            {busyAction === "accept" ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
            <span>{busyAction === "accept" ? "正在传输并导入…" : "同意并导入"}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
