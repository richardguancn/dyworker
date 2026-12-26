# dyworker-oauth（统一身份认证插件）

基于 Cordis 架构实现的 DYWorker 内置 OIDC / OAuth2 统一身份认证插件。默认停用，可在插件页手动启用后前往「设置 → 账户」配置认证服务地址（Issuer）与 Client ID。

## 能力范围

- **标准 OIDC 授权码 + PKCE 登录**：使用本地回环临时端口回调与系统浏览器授权，支持 RS256 / ES256 JWKS 公钥验签、userinfo 补拉及定时静默续期。
- **主进程安全凭证管理**：通过 `ctx.storage` 使用系统 `safeStorage` 逐字段加密持久化凭证，`access_token` 仅留存在主进程内，不向渲染进程暴露明文令牌。
- **抽象 `ctx.auth` 服务**：为宿主与其他 Cordis 插件提供统一的认证服务接口，并在窗口聚焦、电源唤醒及解锁屏幕时自动检查并续期会话。
- **技能环境变量安全注入**：通过 `command/resolve-env` waterfall 事件在子进程执行期按配置的规则注入业务接口凭证，不进入命令文本与审计日志。
- **声明式 UI 插槽**：向 `rail.footer.action`、`shell.overlay` 与 `settings.section` 贡献登录入口、账号信息弹窗和「设置 → 账户」面板，支持在插件页实时启停。
