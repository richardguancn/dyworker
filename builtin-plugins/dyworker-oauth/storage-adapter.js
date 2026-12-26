// 插件配置与加密凭证存储适配器（含历史数据无感迁移）。
// - 配置（非敏感）：plugins/data/dyworker-oauth/config.json
// - 凭证（token 逐字段 safeStorage 加密）：plugins/data/dyworker-oauth/credentials.json
// - 历史迁移：首次读取若插件数据不存在，则从 userData/settings.json（authIssuer/authClientId）
//   与 userData/auth-credentials.json 自动迁入，老用户升级无需重新配置与登录。
import path from "node:path";

export const DEFAULT_AUTH_ISSUER = "";
export const DEFAULT_AUTH_CLIENT_ID = "";
export const DEFAULT_COMMAND_ENV_RULES = [];

export function normalizeAuthIssuer(value, fallback = DEFAULT_AUTH_ISSUER) {
  const issuer = String(value || "").trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(issuer) ? issuer : fallback;
}

export function normalizeAuthClientId(value, fallback = DEFAULT_AUTH_CLIENT_ID) {
  return String(value || "").trim() || fallback;
}

function normalizeRules(rules) {
  if (!Array.isArray(rules) || !rules.length) return [];
  const cleaned = rules
    .filter((item) => item && typeof item.pattern === "string" && item.pattern.trim() && typeof item.tokenEnv === "string" && item.tokenEnv.trim())
    .map((item) => ({
      skillName: String(item.skillName || "").trim() || "业务技能",
      pattern: String(item.pattern).trim(),
      tokenEnv: String(item.tokenEnv).trim(),
      apiBaseEnv: String(item.apiBaseEnv || "").trim(),
      apiBaseSuffix: String(item.apiBaseSuffix ?? "/api/v1"),
    }));
  return cleaned.length ? cleaned : [];
}

const CONFIG_PATH = "dyworker-oauth/config.json";
const CREDENTIALS_PATH = "dyworker-oauth/credentials.json";

export function createOAuthStorage(storage, pluginConfig = {}) {
  const defaultIssuer = normalizeAuthIssuer(pluginConfig?.issuer, DEFAULT_AUTH_ISSUER);
  const defaultClientId = normalizeAuthClientId(pluginConfig?.clientId, DEFAULT_AUTH_CLIENT_ID);
  const defaultRules = normalizeRules(pluginConfig?.commandEnvRules);

  const legacySettingsPath = () => path.join(storage.hostDir, "settings.json");
  const legacyCredentialsPath = () => path.join(storage.hostDir, "auth-credentials.json");

  function hasEncryptedCredentials(stored) {
    if (!stored || typeof stored !== "object") return false;
    return Boolean(
      (stored.accessToken && stored.accessTokenEncrypted === true)
      || (stored.refreshToken && stored.refreshTokenEncrypted === true),
    );
  }

  function decodeCredentials(stored) {
    if (!stored || typeof stored !== "object") return null;
    if (hasEncryptedCredentials(stored) && !storage.isEncryptionAvailable()) {
      throw new Error("系统安全存储暂不可用，无法解密登录凭证");
    }
    const credentials = {
      accessToken: storage.decryptSecret(stored.accessToken, stored.accessTokenEncrypted === true),
      refreshToken: storage.decryptSecret(stored.refreshToken, stored.refreshTokenEncrypted === true),
      idToken: storage.decryptSecret(stored.idToken, stored.idTokenEncrypted === true),
      expiresAt: Number(stored.expiresAt || 0),
      issuer: String(stored.issuer || ""),
      clientId: String(stored.clientId || ""),
      user: stored.user && typeof stored.user === "object" ? stored.user : null,
    };
    if (!credentials.refreshToken && !credentials.accessToken) return null;
    return credentials;
  }

  function encodeCredentials(credentials) {
    const accessToken = storage.encryptSecret(credentials.accessToken);
    const refreshToken = storage.encryptSecret(credentials.refreshToken);
    const idToken = storage.encryptSecret(credentials.idToken);
    return {
      accessToken: accessToken.value,
      accessTokenEncrypted: accessToken.encrypted,
      refreshToken: refreshToken.value,
      refreshTokenEncrypted: refreshToken.encrypted,
      idToken: idToken.value,
      idTokenEncrypted: idToken.encrypted,
      expiresAt: Number(credentials.expiresAt || 0),
      issuer: String(credentials.issuer || ""),
      clientId: String(credentials.clientId || ""),
      user: credentials.user && typeof credentials.user === "object" ? credentials.user : null,
    };
  }

  return {
    async readConfig() {
      const existing = await storage.readJson(CONFIG_PATH, null);
      if (existing && typeof existing === "object") {
        return {
          issuer: normalizeAuthIssuer(existing.issuer, defaultIssuer),
          clientId: normalizeAuthClientId(existing.clientId, defaultClientId),
          commandEnvRules: normalizeRules(existing.commandEnvRules ?? defaultRules),
        };
      }
      // 首次启动无感迁移：从旧 settings.json 继承 authIssuer / authClientId
      let legacy = null;
      try {
        legacy = await storage.readJson(legacySettingsPath(), null);
      } catch {
        legacy = null;
      }
      const migrated = {
        issuer: normalizeAuthIssuer(legacy?.authIssuer, defaultIssuer),
        clientId: normalizeAuthClientId(legacy?.authClientId, defaultClientId),
        commandEnvRules: defaultRules,
      };
      try {
        await storage.writeJson(CONFIG_PATH, migrated);
      } catch {
        // 落盘失败不阻断返回配置
      }
      return migrated;
    },

    async saveConfig(patch = {}) {
      const current = await this.readConfig();
      const rawIssuer = patch.issuer !== undefined ? String(patch.issuer || "").trim().replace(/\/+$/, "") : current.issuer;
      if (!/^https?:\/\//i.test(rawIssuer)) {
        throw new Error("认证服务地址必须是 HTTP 或 HTTPS URL");
      }
      const nextClientId = patch.clientId !== undefined ? String(patch.clientId || "").trim() : current.clientId;
      if (!nextClientId) {
        throw new Error("Client ID 不能为空");
      }
      const existing = await storage.readJson(CONFIG_PATH, null);
      const next = {
        ...(typeof existing?.modelEndpoint === "string" && existing.modelEndpoint ? { modelEndpoint: existing.modelEndpoint } : {}),
        issuer: rawIssuer,
        clientId: nextClientId,
        commandEnvRules: patch.commandEnvRules !== undefined ? normalizeRules(patch.commandEnvRules) : current.commandEnvRules,
      };
      await storage.writeJson(CONFIG_PATH, next);
      return {
        issuer: next.issuer,
        clientId: next.clientId,
        commandEnvRules: next.commandEnvRules,
      };
    },

    async readCredentials() {
      const stored = await storage.readJson(CREDENTIALS_PATH, null);
      if (stored && typeof stored === "object") {
        return decodeCredentials(stored);
      }
      // 首次启动无感迁移：从旧 userData/auth-credentials.json 读取历史凭证
      let legacy = null;
      try {
        legacy = await storage.readJson(legacyCredentialsPath(), null);
      } catch {
        legacy = null;
      }
      const decoded = decodeCredentials(legacy);
      if (!decoded) return null;
      try {
        await storage.writeJson(CREDENTIALS_PATH, encodeCredentials(decoded));
      } catch {
        // 安全存储写盘失败时不阻塞已解密的内存态返回
      }
      return decoded;
    },

    async writeCredentials(credentials) {
      await storage.writeJson(CREDENTIALS_PATH, encodeCredentials(credentials));
    },

    async clearCredentials() {
      await storage.writeJson(CREDENTIALS_PATH, {});
      // 同时清空历史路径（若存在），避免登出后下次启动再次触发历史迁移
      try {
        if (await storage.exists(legacyCredentialsPath())) {
          await storage.writeJson(legacyCredentialsPath(), {});
        }
      } catch {
        // 旧路径清理失败不阻断登出
      }
    },
  };
}
