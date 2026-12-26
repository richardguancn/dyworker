// 命令执行环境凭证注入器：
// 当命令命中配置的技能脚本模式时，从主进程 OAuth 管理器取得有效 access_token，
// 以子进程环境变量形式注入——token 绝不进入命令文本、审批弹窗或审计日志。
export function createCommandEnvResolver({ getValidAccessToken, getState, getConfig }) {
  return async function resolveCommandEnv(command) {
    const text = String(command || "");
    if (!text) return null;
    const config = await getConfig();
    const rules = Array.isArray(config?.commandEnvRules) ? config.commandEnvRules : [];
    const matched = rules.find((rule) => {
      try {
        return new RegExp(rule.pattern).test(text);
      } catch {
        return false;
      }
    });
    if (!matched) return null;

    const skillName = matched.skillName || "业务技能";
    const tokenResult = await getValidAccessToken();
    if (!tokenResult?.ok || !tokenResult.accessToken) {
      return {
        error: tokenResult?.requiresLogin
          ? `${skillName} 需要统一身份认证登录态：${tokenResult.error}。请先在「设置 → 账户」完成登录后重试。`
          : `${skillName} 暂时无法取得查询凭证：${tokenResult?.error || "续期未完成"}。应用会自动重试，请稍后再次查询。`,
      };
    }

    const env = { [matched.tokenEnv]: tokenResult.accessToken };
    if (matched.apiBaseEnv) {
      const issuer = String(getState()?.issuer || config?.issuer || "").trim().replace(/\/+$/, "");
      if (!issuer) {
        return { error: `${skillName} 缺少平台地址：未找到当前登录的认证服务地址，请重新登录。` };
      }
      const suffix = matched.apiBaseSuffix || "";
      env[matched.apiBaseEnv] = `${issuer}${suffix}`;
    }
    return { env };
  };
}
