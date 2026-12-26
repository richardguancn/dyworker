import { hasAccount, maskPhone, useOAuthStore, type OAuthClientStore } from "./authStore";

function CloseIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

export function AccountDialog({ store }: { store: OAuthClientStore }) {
  const { state, config, accountDialogOpen } = useOAuthStore(store);
  if (!accountDialogOpen || !hasAccount(state.status)) return null;

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => store.closeAccountDialog()}>
      <div
        className="settings-dialog account-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="dialog-header">
          <div>
            <span className="dialog-kicker">统一身份认证</span>
            <h2 id="account-dialog-title">账号信息</h2>
          </div>
          <button className="icon-button" type="button" onClick={() => store.closeAccountDialog()} aria-label="关闭">
            <CloseIcon />
          </button>
        </div>
        <div className="account-detail">
          <div className="account-detail-row"><span>姓名</span><strong>{state.user?.name || "—"}</strong></div>
          <div className="account-detail-row"><span>部门</span><strong>{state.user?.department || "—"}</strong></div>
          <div className="account-detail-row"><span>手机号</span><strong>{maskPhone(state.user?.phone) || "—"}</strong></div>
          <div className="account-detail-row"><span>用户 ID</span><strong className="account-sub">{state.user?.sub || "—"}</strong></div>
          <div className="account-detail-row"><span>认证服务</span><strong className="account-sub">{state.issuer || config.issuer}</strong></div>
          {state.status === "renewing" ? (
            <div className="account-detail-row"><span>登录状态</span><strong>正在自动续期</strong></div>
          ) : state.expiresAt ? (
            <div className="account-detail-row"><span>当前凭证有效期</span><strong>{new Date(state.expiresAt).toLocaleString("zh-CN")}</strong></div>
          ) : null}
        </div>
        {state.lastError ? <p className="dialog-note account-error">{state.lastError}</p> : null}
        {state.persistenceWarning ? <p className="dialog-note account-error">{state.persistenceWarning}</p> : null}
        <div className="settings-actions">
          <button type="button" className="button-secondary" onClick={() => store.openAccountSettings()}>
            账户设置
          </button>
          <button type="button" className="button-secondary danger" onClick={() => void store.logout()}>
            登出
          </button>
        </div>
      </div>
    </div>
  );
}
