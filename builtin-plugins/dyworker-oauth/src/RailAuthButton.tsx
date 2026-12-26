import { hasAccount, useOAuthStore, type OAuthClientStore } from "./authStore";

function UserIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="8" r="5" />
      <path d="M20 21a8 8 0 0 0-16 0" />
    </svg>
  );
}

function LoaderIcon({ size = 15 }: { size?: number }) {
  return (
    <svg className="spin" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}

export function RailAuthButton({ store }: { store: OAuthClientStore }) {
  const { state } = useOAuthStore(store);
  const hasSignedInAccount = hasAccount(state.status);

  const handleClick = () => {
    if (hasSignedInAccount) {
      store.openAccountDialog();
    } else if (state.status === "logging-in") {
      store.notify("登录进行中，请在浏览器完成授权；如需取消请到 设置 → 账户");
    } else {
      void store.startLogin();
    }
  };

  return (
    <button
      className="rail-auth"
      type="button"
      onClick={handleClick}
      disabled={state.status === "logging-in"}
      aria-label={hasSignedInAccount ? "账号信息" : "登录统一身份认证"}
      title={hasSignedInAccount ? "查看账号信息" : state.status === "logging-in" ? "登录中…" : "登录统一身份认证"}
    >
      <span className="avatar" data-auth-status={state.status}>
        {state.status === "logging-in" ? <LoaderIcon size={15} /> : <UserIcon size={15} />}
      </span>
    </button>
  );
}
