import { createPortal } from "react-dom";
import { CircleAlert, Info, X } from "lucide-react";
import { t } from "../i18n";

type Props = {
  error: string;
  notice: string;
  dismissError: () => void;
  dismissNotice: () => void;
};

export function GlobalStatusToasts({ error, notice, dismissError, dismissNotice }: Props) {
  if ((!error && !notice) || typeof document === "undefined") return null;
  const closeLabel = t("common.closeHint", "关闭提示");

  // 脱离会话、输入区以及右侧面板。不占布局空间，不进入 dock 高度观测。
  return createPortal(
    <div className="global-status-toasts">
      {error && (
        <div className="status-toast error" role="alert">
          <CircleAlert size={16} className="status-toast-icon" aria-hidden="true" />
          <span className="status-toast-text">{error}</span>
          <button type="button" className="status-toast-dismiss" onClick={dismissError} title={closeLabel} aria-label={closeLabel}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}
      {notice && (
        <div className="status-toast" role="status">
          <Info size={16} className="status-toast-icon" aria-hidden="true" />
          <span className="status-toast-text">{notice}</span>
          <button type="button" className="status-toast-dismiss" onClick={dismissNotice} title={closeLabel} aria-label={closeLabel}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}
