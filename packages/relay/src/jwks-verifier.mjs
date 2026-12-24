// 零第三方依赖的 OIDC JWKS 拉取与 RS256 JWT 本地验签器（纯 node:crypto + fetch）。
// 适配 safety IAM（/oauth2/jwks，RS256，支持 kid 平滑换钥）。
import crypto from "node:crypto";

const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const MIN_REFRESH_COOLDOWN_MS = 30_000;
const DEFAULT_CLOCK_LEEWAY_SEC = 30;

function base64UrlToBuffer(input) {
  const str = String(input || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  return Buffer.from(str + pad, "base64");
}

function parseJsonBase64Url(input) {
  return JSON.parse(base64UrlToBuffer(input).toString("utf8"));
}

function normalizeList(value) {
  if (Array.isArray(value)) return value.map((v) => String(v || "").trim()).filter(Boolean);
  return String(value || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

export function createJwksVerifier({
  jwksUrl = "",
  issuer = "",
  allowedAudiences = [],
  allowedAppIds = [],
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  clockLeewaySec = DEFAULT_CLOCK_LEEWAY_SEC,
  fetchImpl = globalThis.fetch,
} = {}) {
  const normalizedUrl = String(jwksUrl || "").trim();
  const normalizedIssuer = String(issuer || "").trim().replace(/\/+$/, "");
  const audSet = new Set(normalizeList(allowedAudiences));
  const appIdSet = new Set(normalizeList(allowedAppIds).map(String));

  let cachedKeys = []; // Array<{ kid, keyObject }>
  let loadedAt = 0;
  let lastForceRefreshAt = 0;
  let inflightFetch = null;

  async function refreshJwks(force = false) {
    if (!normalizedUrl) throw new Error("未配置 JWKS 地址");
    const now = Date.now();
    if (!force && cachedKeys.length > 0 && now - loadedAt < cacheTtlMs) {
      return cachedKeys;
    }
    if (force && now - lastForceRefreshAt < MIN_REFRESH_COOLDOWN_MS && cachedKeys.length > 0) {
      return cachedKeys;
    }
    if (inflightFetch) return inflightFetch;

    inflightFetch = (async () => {
      try {
        if (force) lastForceRefreshAt = Date.now();
        const res = await fetchImpl(normalizedUrl, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error(`拉取 JWKS 失败（HTTP ${res.status}）`);
        const body = await res.json();
        const keys = Array.isArray(body?.keys) ? body.keys : [];
        const imported = [];
        for (const jwk of keys) {
          if (!jwk || jwk.kty !== "RSA" || !jwk.n || !jwk.e) continue;
          try {
            const keyObject = crypto.createPublicKey({ key: jwk, format: "jwk" });
            imported.push({ kid: String(jwk.kid || ""), keyObject });
          } catch {}
        }
        if (imported.length === 0) throw new Error("JWKS 未包含有效的 RSA 公钥");
        cachedKeys = imported;
        loadedAt = Date.now();
        return cachedKeys;
      } finally {
        inflightFetch = null;
      }
    })();

    return inflightFetch;
  }

  function verifySignature(signingInput, signature, candidates) {
    for (const item of candidates) {
      try {
        if (crypto.verify("RSA-SHA256", signingInput, item.keyObject, signature)) {
          return true;
        }
      } catch {}
    }
    return false;
  }

  return {
    enabled: Boolean(normalizedUrl),
    async verify(rawToken) {
      const token = String(rawToken || "").trim();
      if (!token) throw new Error("缺少访问凭证");
      const parts = token.split(".");
      if (parts.length !== 3) throw new Error("JWT 格式无效");

      let header;
      let claims;
      try {
        header = parseJsonBase64Url(parts[0]);
        claims = parseJsonBase64Url(parts[1]);
      } catch {
        throw new Error("JWT 解析失败");
      }
      if (!header || header.alg !== "RS256") {
        throw new Error("仅支持 RS256 签名算法");
      }
      if (!claims || typeof claims !== "object") {
        throw new Error("JWT 载荷无效");
      }

      const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, "utf8");
      const signature = base64UrlToBuffer(parts[2]);
      const kid = String(header.kid || "");

      let keys = await refreshJwks(false);
      let candidates = kid ? keys.filter((k) => k.kid === kid) : keys;
      let ok = candidates.length > 0 && verifySignature(signingInput, signature, candidates);

      // 遇到未知 kid 或首次验签失败时，强制刷新一次 JWKS 以兼容平滑换钥
      if (!ok) {
        keys = await refreshJwks(true);
        candidates = kid ? keys.filter((k) => k.kid === kid) : keys;
        ok = candidates.length > 0 && verifySignature(signingInput, signature, candidates);
      }
      if (!ok) throw new Error("JWT 签名校验失败");

      const nowSec = Math.floor(Date.now() / 1000);
      if (claims.exp !== undefined) {
        const exp = Number(claims.exp);
        if (!Number.isFinite(exp) || nowSec > exp + clockLeewaySec) {
          throw new Error("JWT 已过期");
        }
      }
      if (claims.nbf !== undefined) {
        const nbf = Number(claims.nbf);
        if (Number.isFinite(nbf) && nowSec + clockLeewaySec < nbf) {
          throw new Error("JWT 尚未生效");
        }
      }
      if (claims.token_use !== undefined && claims.token_use !== "access") {
        throw new Error("凭证类型不是 access_token");
      }
      if (normalizedIssuer) {
        const actualIss = String(claims.iss || "").trim().replace(/\/+$/, "");
        if (actualIss !== normalizedIssuer) throw new Error("JWT 签发方不匹配");
      }
      if (audSet.size > 0) {
        const rawAud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
        const matched = rawAud.some((a) => audSet.has(String(a || "").trim()));
        if (!matched) throw new Error("JWT 接收方（client_id）不在允许列表");
      }
      if (appIdSet.size > 0) {
        const appId = String(claims.app_id ?? "").trim();
        if (!appIdSet.has(appId)) throw new Error("JWT 所属应用不在允许列表");
      }

      const sub = String(claims.sub || "").trim();
      if (!sub) throw new Error("JWT 缺少用户标识 sub");

      return {
        sub,
        aud: Array.isArray(claims.aud) ? String(claims.aud[0] || "") : String(claims.aud || ""),
        appId: claims.app_id !== undefined ? String(claims.app_id) : "",
        exp: Number(claims.exp || 0),
        sid: String(claims.sid || ""),
        scope: String(claims.scope || ""),
      };
    },
  };
}
