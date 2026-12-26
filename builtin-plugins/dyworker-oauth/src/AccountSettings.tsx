import { useEffect, useState } from "react";
import { hasAccount, isAuthConfigured, maskPhone, useOAuthStore, type OAuthClientStore } from "./authStore";

function UserIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="8" r="5" />
      <path d="M20 21a8 8 0 0 0-16 0" />
    </svg>
  );
}

export function AccountSettings({ store }: { store: OAuthClientStore }) {
  const { state, config } = useOAuthStore(store);
  const [issuer, setIssuer] = useState(config.issuer);
  const [clientId, setClientId] = useState(config.clientId);
  const [saving, setSaving] = useState(false);

  // 配置从主进程加载或保存更新后，同步输入框（仅在未编辑脏状态同步）
  useEffect(() => {
    setIssuer(config.issuer);
    setClientId(config.clientId);
  }, [config.issuer, config.clientId]);

  const dirty = issuer !== config.issuer || clientId !== config.clientId;
  const configured = isAuthConfigured(config);
  const hasSignedInAccount = hasAccount(state.status);
  const loggingIn = state.status === "logging-in";

  const save = async () => {
    setSaving(true);
    try {
      const result = await store.saveConfig({ issuer: issuer.trim(), clientId: clientId.trim() });
      if (result.ok && result.config) {
        setIssuer(result.config.issuer);
        setClientId(result.config.clientId);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="account-settings-panel">
      <div className="dialog-section-title">登录状态</div>
      <div className="account-status-card">
        <span className="avatar" data-auth-status={state.status}><UserIcon /></span>
        <div className="account-status-copy">
          {hasSignedInAccount ? (
            <>
              <strong>{state.user?.name || "已登录"}</strong>
              <small>
                {[state.user?.department, maskPhone(state.user?.phone)].filter(Boolean).join(" · ") || state.user?.sub || ""}
              </small>
              {state.status === "renewing" ? <small role="status">正在自动续期</small>
                : state.expiresAt ? <small>当前凭证有效期至 {new Date(state.expiresAt).toLocaleString("zh-CN")}</small> : null}
            </>
          ) : loggingIn ? (
            <>
              <strong>登录中…</strong>
              <small>请在系统浏览器中完成登录授权（可随时取消）</small>
            </>
          ) : (
            <>
              <strong>未登录</strong>
              <small>{configured ? "登录后可使用统一身份访问内部服务" : "请先在下方填写认证服务地址与 Client ID 并保存"}</small>
            </>
          )}
        </div>
        {hasSignedInAccount ? (
          <button type="button" className="button-secondary" onClick={() => void store.logout()}>登出</button>
        ) : loggingIn ? (
          <button type="button" className="button-secondary" onClick={() => void store.cancelLogin()}>取消登录</button>
        ) : (
          <button
            type="button"
            className="button-primary"
            disabled={!configured}
            title={!configured ? "请先配置认证服务地址与 Client ID" : undefined}
            onClick={() => void store.startLogin()}
          >
            登录
          </button>
        )}
      </div>
      {state.lastError ? <p className="dialog-note account-error">账户提示：{state.lastError}</p> : null}
      {state.persistenceWarning ? <p className="dialog-note account-error">{state.persistenceWarning}</p> : null}

      <div className="dialog-section-title">认证服务</div>
      <label>
        认证服务地址（Issuer）
        <input
          value={issuer}
          placeholder="https://auth.example.com"
          onChange={(event) => setIssuer(event.target.value)}
        />
      </label>
      <p className="dialog-note">统一认证服务地址。id_token 的 iss 校验严格匹配该值——认证服务的 IAM_ISSUER 配置必须与这里完全一致，否则验签会失败。</p>
      <label>
        Client ID
        <input
          value={clientId}
          placeholder="your-client-id"
          onChange={(event) => setClientId(event.target.value)}
        />
      </label>
      <p className="dialog-note">需在管理后台登记的接入端 client_id。redirect_uri 为 http://127.0.0.1:&lt;随机端口&gt;/callback，回环地址允许端口不同，登记 http://127.0.0.1/callback 即可。</p>
      <div className="settings-actions">
        <button type="button" className="button-primary" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "保存中…" : "保存配置"}
        </button>
      </div>
    </div>
  );
}
