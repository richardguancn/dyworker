// DYWorker 极简无状态 WebSocket 服务中继核心：
// - 只做设备在线注册、6 位一次性配对码交换（5 分钟过期）、密文信封转发
// - 不解析也不落盘任何聊天内容、文件或密钥
// - 支持直接旁挂到 safety 平台（dyw_safetysupervisionplatform）Nginx 的 /api/v1/dyworker/relay 路由
import crypto from "node:crypto";
import http from "node:http";
import { acceptWebSocketUpgrade } from "./ws-server.mjs";
import { createJwksVerifier } from "./jwks-verifier.mjs";

export const DEFAULT_RELAY_PATH = "/api/v1/dyworker/relay";
export const PAIR_CODE_TTL_MS = 5 * 60 * 1000;
const PAIR_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // 去除易混淆 0/O/1/I
const HEARTBEAT_INTERVAL_MS = 30_000;
const RATE_WINDOW_MS = 1000;
const PAIR_CREATE_WINDOW_MS = 60_000;
const MAX_CONSECUTIVE_RATE_VIOLATIONS = 5;

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value || ""), "utf8").digest("hex");
}

function safeEqualText(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function safeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  return safeEqualText(a.toLowerCase(), b.toLowerCase());
}

function normalizeIp(raw) {
  const value = String(raw || "").trim();
  if (!value) return "unknown";
  return value.startsWith("::ffff:") ? value.slice(7) : value;
}

function extractClientIp(req, trustProxy) {
  if (trustProxy) {
    const realIp = String(req.headers["x-real-ip"] || "").trim();
    if (realIp) return normalizeIp(realIp);
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (forwarded) return normalizeIp(forwarded);
  }
  return normalizeIp(req.socket?.remoteAddress);
}

function extractBearerHeader(req) {
  const auth = String(req.headers.authorization || "").trim();
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  return "";
}

function extractAccessToken(req, reqUrl, allowQueryToken = true) {
  const bearer = extractBearerHeader(req);
  if (bearer) return bearer;
  if (!allowQueryToken) return "";
  return String(reqUrl.searchParams.get("token") || "").trim();
}

function rejectUpgrade(socket, statusCode, statusText, message) {
  const body = JSON.stringify({ ok: false, error: message });
  socket.write(
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
      "Content-Type: application/json; charset=utf-8\r\n" +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      "Connection: close\r\n\r\n" +
      body,
  );
  socket.destroy();
}

function generatePairCode(existingCodes) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const bytes = crypto.randomBytes(6);
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += PAIR_ALPHABET[bytes[i] % PAIR_ALPHABET.length];
    }
    if (!existingCodes.has(code)) return code;
  }
  throw new Error("无法生成唯一配对码");
}

function normalizePath(raw) {
  const cleaned = String(raw || DEFAULT_RELAY_PATH).trim().replace(/\/+$/, "");
  return cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
}

export function createRelayServer({
  host = "127.0.0.1",
  port = 4320,
  relayPath = DEFAULT_RELAY_PATH,
  pairTtlMs = PAIR_CODE_TTL_MS,
  trustProxy = false,
  accessToken = "",
  allowQueryToken = true,
  jwksUrl = "",
  jwtIssuer = "",
  jwtAllowedAuds = [],
  jwtAllowedAppIds = [],
  maxTotalConnections = 5000,
  maxConnectionsPerIp = 60,
  maxPairFailuresPerIp = 5,
  pairLockoutMs = 5 * 60_000,
  maxPairCreatesPerMinute = 10,
  maxMessagesPerSecond = 60,
  idleTimeoutMs = 90_000,
  fetchImpl = globalThis.fetch,
  logger = console,
} = {}) {
  const wsPath = normalizePath(relayPath);
  const healthPaths = new Set(["/health", `${wsPath}/health`]);
  const acceptedWsPaths = new Set([wsPath, "/"]);
  const normalizedAccessToken = String(accessToken || "").trim();
  const jwksVerifier = jwksUrl
    ? createJwksVerifier({
        jwksUrl,
        issuer: jwtIssuer,
        allowedAudiences: jwtAllowedAuds,
        allowedAppIds: jwtAllowedAppIds,
        fetchImpl,
      })
    : null;
  const iamAuthEnabled = Boolean(jwksVerifier?.enabled);
  const startedAt = Date.now();

  let totalConnections = 0;
  let rejectedConnections = 0;
  let pairRateLimitedCount = 0;

  // hostId -> { hostId, hostSecretHash, ownerSub?, hostPublicKey?, name, platform, appVersion, conn, devices: Map<deviceId, tokenHash>, updatedAt }
  const hosts = new Map();
  // hostId -> Map<deviceId, WebSocketConnection>
  const clients = new Map();
  // sub -> Set<WebSocketConnection>（IAM 同账号自动发现订阅连接）
  const accountClients = new Map();
  // code -> { code, hostId, hostPublicKey, hostName, platform, expiresAt }
  const pairCodes = new Map();
  // pairId -> { pairId, code, hostId, deviceId, clientConn, expiresAt }
  const pendingPairs = new Map();
  // conn -> { role: "host" | "client" | "pairing" | "account", hostId?, deviceId?, tokenHash?, authSub? }
  const connMeta = new Map();
  // conn -> { ip, lastSeenAt, msgWindowStart, msgCount, rateViolations, authSub?, authExp?, authAud? }
  const connState = new Map();
  // ip -> active connection count
  const ipConnections = new Map();
  // ip -> { count, lockedUntil, lastFailureAt }
  const pairFailures = new Map();
  // hostId -> number[] (timestamps within last minute)
  const pairCreateHistory = new Map();

  function cleanupExpired() {
    const now = Date.now();
    for (const [code, entry] of pairCodes) {
      if (entry.expiresAt <= now) pairCodes.delete(code);
    }
    for (const [pairId, entry] of pendingPairs) {
      if (entry.expiresAt <= now) pendingPairs.delete(pairId);
    }
    for (const [ip, rec] of pairFailures) {
      const inactive = now - rec.lastFailureAt > pairLockoutMs * 2;
      if (inactive && (!rec.lockedUntil || rec.lockedUntil <= now)) {
        pairFailures.delete(ip);
      }
    }
    for (const [hId, list] of pairCreateHistory) {
      const filtered = list.filter((ts) => now - ts < PAIR_CREATE_WINDOW_MS);
      if (filtered.length === 0) pairCreateHistory.delete(hId);
      else pairCreateHistory.set(hId, filtered);
    }
  }

  function recordPairFailure(ip) {
    const now = Date.now();
    const rec = pairFailures.get(ip) || { count: 0, lockedUntil: 0, lastFailureAt: now };
    if (rec.lockedUntil && rec.lockedUntil <= now) {
      rec.count = 0;
      rec.lockedUntil = 0;
    }
    rec.count += 1;
    rec.lastFailureAt = now;
    if (rec.count >= maxPairFailuresPerIp) {
      rec.lockedUntil = now + pairLockoutMs;
    }
    pairFailures.set(ip, rec);
  }

  function getPairLockRemainingSec(ip) {
    const rec = pairFailures.get(ip);
    if (!rec?.lockedUntil) return 0;
    const remaining = rec.lockedUntil - Date.now();
    if (remaining <= 0) {
      pairFailures.delete(ip);
      return 0;
    }
    return Math.ceil(remaining / 1000);
  }

  function checkPairCreateQuota(hostId) {
    const now = Date.now();
    const list = (pairCreateHistory.get(hostId) || []).filter((ts) => now - ts < PAIR_CREATE_WINDOW_MS);
    if (list.length >= maxPairCreatesPerMinute) {
      pairCreateHistory.set(hostId, list);
      return false;
    }
    list.push(now);
    pairCreateHistory.set(hostId, list);
    return true;
  }

  function checkMessageRate(conn) {
    const st = connState.get(conn);
    if (!st) return true;
    const now = Date.now();
    st.lastSeenAt = now;
    if (now - st.msgWindowStart >= RATE_WINDOW_MS) {
      st.msgWindowStart = now;
      st.msgCount = 0;
      st.rateViolations = 0;
    }
    st.msgCount += 1;
    if (st.msgCount > maxMessagesPerSecond) {
      st.rateViolations += 1;
      conn.sendJson({ type: "error", code: "RATE_LIMITED", message: "消息频率过高，请稍后重试" });
      if (st.rateViolations >= MAX_CONSECUTIVE_RATE_VIOLATIONS) {
        conn.close(4029, "rate limited");
      }
      return false;
    }
    return true;
  }

  function buildStats() {
    let onlineHosts = 0;
    for (const h of hosts.values()) {
      if (h.conn && !h.conn.closed) onlineHosts++;
    }
    let onlineClients = 0;
    for (const m of clients.values()) onlineClients += m.size;
    return {
      onlineHosts,
      onlineClients,
      totalConnections,
      activePairCodes: pairCodes.size,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      authEnabled: iamAuthEnabled || Boolean(normalizedAccessToken),
      iamAuthEnabled,
      rejectedConnections,
      pairRateLimitedCount,
    };
  }

  function listHostsForSub(sub) {
    if (!sub) return [];
    const list = [];
    for (const h of hosts.values()) {
      if (h.ownerSub !== sub) continue;
      const online = Boolean(h.conn && !h.conn.closed);
      if (!online) continue;
      list.push({
        hostId: h.hostId,
        hostName: h.name,
        platform: h.platform,
        appVersion: h.appVersion,
        hostPublicKey: h.hostPublicKey || "",
        ...(h.hostFingerprint ? { hostFingerprint: h.hostFingerprint } : {}),
        online: true,
      });
    }
    return list;
  }

  function notifyAccountHosts(sub) {
    if (!sub) return;
    const set = accountClients.get(sub);
    if (!set || set.size === 0) return;
    const list = listHostsForSub(sub);
    for (const clientConn of [...set]) {
      if (clientConn.closed) {
        set.delete(clientConn);
        continue;
      }
      clientConn.sendJson({ type: "account.hosts", hosts: list });
    }
    if (set.size === 0) accountClients.delete(sub);
  }

  function getClientMap(hostId) {
    let map = clients.get(hostId);
    if (!map) {
      map = new Map();
      clients.set(hostId, map);
    }
    return map;
  }

  function notifyHostClientsStatus(hostId, online, hostName) {
    const map = clients.get(hostId);
    if (!map) return;
    for (const clientConn of map.values()) {
      clientConn.sendJson({ type: "host.status", hostId, online, ...(hostName ? { hostName } : {}) });
    }
  }

  function notifyHostDeviceStatus(hostId, deviceId, online) {
    const hostRecord = hosts.get(hostId);
    if (!hostRecord?.conn || hostRecord.conn.closed) return;
    hostRecord.conn.sendJson({ type: "device.status", deviceId, online });
  }

  function detachConnection(conn) {
    const st = connState.get(conn);
    if (st) {
      connState.delete(conn);
      totalConnections = Math.max(0, totalConnections - 1);
      const count = ipConnections.get(st.ip) || 0;
      if (count <= 1) ipConnections.delete(st.ip);
      else ipConnections.set(st.ip, count - 1);
      if (st.authSub) {
        const set = accountClients.get(st.authSub);
        if (set) {
          set.delete(conn);
          if (set.size === 0) accountClients.delete(st.authSub);
        }
      }
    }

    const meta = connMeta.get(conn);
    connMeta.delete(conn);
    if (!meta) return;

    if (meta.role === "host" && meta.hostId) {
      const record = hosts.get(meta.hostId);
      if (record && record.conn === conn) {
        record.conn = null;
        record.updatedAt = Date.now();
        // 清理该主机未完成的配对码
        for (const [code, entry] of pairCodes) {
          if (entry.hostId === meta.hostId) pairCodes.delete(code);
        }
        notifyHostClientsStatus(meta.hostId, false, record.name);
        if (record.ownerSub) notifyAccountHosts(record.ownerSub);
      }
    } else if (meta.role === "client" && meta.hostId && meta.deviceId) {
      const map = clients.get(meta.hostId);
      if (map && map.get(meta.deviceId) === conn) {
        map.delete(meta.deviceId);
        if (map.size === 0) clients.delete(meta.hostId);
        notifyHostDeviceStatus(meta.hostId, meta.deviceId, false);
      }
    }

    for (const [pairId, entry] of pendingPairs) {
      if (entry.clientConn === conn) pendingPairs.delete(pairId);
    }
  }

  function handleMessage(conn, rawText) {
    cleanupExpired();
    if (!checkMessageRate(conn)) return;
    const ip = connState.get(conn)?.ip || "unknown";
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      conn.sendJson({ type: "error", code: "INVALID_JSON", message: "消息格式无效" });
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") {
      conn.sendJson({ type: "error", code: "INVALID_MESSAGE", message: "缺少消息类型" });
      return;
    }

    if (msg.type === "ping") {
      conn.sendJson({ type: "pong", ts: Date.now() });
      return;
    }

    if (msg.type === "auth.refresh") {
      if (!iamAuthEnabled || !jwksVerifier) {
        conn.sendJson({ type: "auth.refreshed", exp: 0 });
        return;
      }
      const st = connState.get(conn);
      const nextToken = String(msg.accessToken || "").trim();
      void jwksVerifier.verify(nextToken).then((claims) => {
        if (!st || conn.closed) return;
        if (st.authSub && claims.sub !== st.authSub) {
          conn.sendJson({ type: "error", code: "AUTH_SUBJECT_MISMATCH", message: "续期账号与原连接不一致" });
          conn.close(4003, "subject mismatch");
          return;
        }
        st.authSub = claims.sub;
        st.authExp = claims.exp;
        st.authAud = claims.aud;
        conn.sendJson({ type: "auth.refreshed", exp: claims.exp });
      }).catch((err) => {
        if (conn.closed) return;
        conn.sendJson({ type: "error", code: "AUTH_REFRESH_FAILED", message: err instanceof Error ? err.message : "凭证续期失败" });
      });
      return;
    }

    if (msg.type === "account.listHosts") {
      const st = connState.get(conn);
      if (!iamAuthEnabled || !st?.authSub) {
        conn.sendJson({ type: "error", code: "IAM_NOT_ENABLED", message: "当前中继未启用 IAM 账号模式" });
        return;
      }
      let set = accountClients.get(st.authSub);
      if (!set) {
        set = new Set();
        accountClients.set(st.authSub, set);
      }
      set.add(conn);
      if (!connMeta.has(conn)) {
        connMeta.set(conn, { role: "account", authSub: st.authSub });
      }
      conn.sendJson({ type: "account.hosts", hosts: listHostsForSub(st.authSub) });
      return;
    }

    if (msg.type === "account.connect") {
      const st = connState.get(conn);
      if (!iamAuthEnabled || !st?.authSub) {
        conn.sendJson({ type: "account.error", code: "IAM_NOT_ENABLED", message: "当前中继未启用 IAM 账号模式" });
        return;
      }
      const targetHostId = String(msg.hostId || "").trim();
      const deviceId = String(msg.deviceId || "").trim();
      const deviceName = String(msg.deviceName || "iOS 设备").trim().slice(0, 64);
      const devicePublicKey = String(msg.devicePublicKey || "").trim();
      if (!targetHostId || !deviceId || !devicePublicKey) {
        conn.sendJson({ type: "account.error", code: "INVALID_CONNECT_REQUEST", message: "连接参数不完整" });
        return;
      }
      const hostRecord = hosts.get(targetHostId);
      if (!hostRecord || !hostRecord.conn || hostRecord.conn.closed) {
        conn.sendJson({ type: "account.error", code: "HOST_OFFLINE", message: "目标电脑当前不在线" });
        return;
      }
      if (hostRecord.ownerSub !== st.authSub) {
        conn.sendJson({ type: "account.error", code: "FORBIDDEN", message: "无权访问其他账号的主机" });
        return;
      }
      const reqId = crypto.randomUUID();
      pendingPairs.set(reqId, {
        pairId: reqId,
        mode: "account",
        hostId: targetHostId,
        deviceId,
        clientConn: conn,
        expiresAt: Date.now() + 120_000,
      });
      hostRecord.conn.sendJson({
        type: "account.connectRequest",
        reqId,
        deviceId,
        deviceName,
        devicePublicKey,
        userSub: st.authSub,
      });
      return;
    }

    if (msg.type === "account.connectPending") {
      const meta = connMeta.get(conn);
      if (meta?.role !== "host") {
        conn.sendJson({ type: "error", code: "UNAUTHORIZED", message: "仅主机可通知待核准状态" });
        return;
      }
      const reqId = String(msg.reqId || "").trim();
      const pending = pendingPairs.get(reqId);
      if (!pending || pending.hostId !== meta.hostId || pending.mode !== "account") return;
      if (!pending.clientConn.closed) {
        pending.clientConn.sendJson({
          type: "account.connectPending",
          reqId,
          hostId: meta.hostId,
          deviceId: pending.deviceId,
          code: String(msg.code || "PENDING_APPROVAL"),
          message: String(msg.message || "等待电脑端核准此设备访问"),
          ...(msg.deviceFingerprint ? { deviceFingerprint: String(msg.deviceFingerprint).slice(0, 32) } : {}),
        });
      }
      return;
    }

    if (msg.type === "account.connectReject") {
      const meta = connMeta.get(conn);
      if (meta?.role !== "host") {
        conn.sendJson({ type: "error", code: "UNAUTHORIZED", message: "仅主机可拒绝连接" });
        return;
      }
      const reqId = String(msg.reqId || "").trim();
      const pending = pendingPairs.get(reqId);
      if (!pending || pending.hostId !== meta.hostId || pending.mode !== "account") return;
      pendingPairs.delete(reqId);
      if (!pending.clientConn.closed) {
        pending.clientConn.sendJson({
          type: "account.error",
          code: String(msg.code || "DEVICE_REJECTED"),
          message: String(msg.message || "电脑端已拒绝此设备的连接请求"),
        });
      }
      return;
    }

    if (msg.type === "account.connectAccept") {
      const meta = connMeta.get(conn);
      if (meta?.role !== "host") {
        conn.sendJson({ type: "error", code: "UNAUTHORIZED", message: "仅主机可批准连接" });
        return;
      }
      const reqId = String(msg.reqId || "").trim();
      const pending = pendingPairs.get(reqId);
      if (!pending || pending.hostId !== meta.hostId || pending.mode !== "account") {
        conn.sendJson({ type: "error", code: "CONNECT_NOT_FOUND", message: "连接请求已过期" });
        return;
      }
      pendingPairs.delete(reqId);
      const hostRecord = hosts.get(meta.hostId);
      const deviceToken = String(msg.deviceToken || "").trim();
      const deviceTokenHash = String(msg.deviceTokenHash || "").trim().toLowerCase() || sha256Hex(deviceToken);
      if (!hostRecord || !deviceToken || !/^[0-9a-f]{64}$/.test(deviceTokenHash)) {
        pending.clientConn.sendJson({ type: "account.error", code: "CONNECT_FAILED", message: "主机响应无效" });
        return;
      }
      hostRecord.devices.set(pending.deviceId, deviceTokenHash);
      if (!pending.clientConn.closed) {
        // 若该连接此前绑定过其他主机，先清理旧 clients 映射并通知旧主机设备离线
        const prevMeta = connMeta.get(pending.clientConn);
        if (
          prevMeta?.role === "client"
          && prevMeta.hostId
          && prevMeta.deviceId
          && (prevMeta.hostId !== meta.hostId || prevMeta.deviceId !== pending.deviceId)
        ) {
          const prevMap = clients.get(prevMeta.hostId);
          if (prevMap && prevMap.get(prevMeta.deviceId) === pending.clientConn) {
            prevMap.delete(prevMeta.deviceId);
            if (prevMap.size === 0) clients.delete(prevMeta.hostId);
            notifyHostDeviceStatus(prevMeta.hostId, prevMeta.deviceId, false);
          }
        }
        const clientMap = getClientMap(meta.hostId);
        const prev = clientMap.get(pending.deviceId);
        clientMap.set(pending.deviceId, pending.clientConn);
        connMeta.set(pending.clientConn, {
          role: "client",
          hostId: meta.hostId,
          deviceId: pending.deviceId,
          tokenHash: deviceTokenHash,
          authSub: connState.get(pending.clientConn)?.authSub,
        });
        if (prev && prev !== pending.clientConn && !prev.closed) {
          prev.close(4000, "replaced by new connection");
        }
        const hostFingerprint = String(msg.hostFingerprint || hostRecord.hostFingerprint || "").trim().slice(0, 64);
        pending.clientConn.sendJson({
          type: "account.connected",
          hostId: meta.hostId,
          hostName: String(msg.hostName || hostRecord.name).slice(0, 64),
          platform: String(msg.platform || hostRecord.platform).slice(0, 32),
          hostPublicKey: String(msg.hostPublicKey || hostRecord.hostPublicKey || "").trim(),
          ...(hostFingerprint ? { hostFingerprint } : {}),
          deviceToken,
        });
        notifyHostDeviceStatus(meta.hostId, pending.deviceId, true);
      }
      return;
    }

    if (msg.type === "host.register") {
      const hostId = String(msg.hostId || "").trim();
      const hostSecret = String(msg.hostSecret || "").trim();
      if (!hostId || hostSecret.length < 16) {
        conn.sendJson({ type: "error", code: "INVALID_HOST", message: "主机标识或密钥无效" });
        return;
      }
      const secretHash = sha256Hex(hostSecret);
      const existing = hosts.get(hostId);
      const authSub = connState.get(conn)?.authSub || "";
      if (existing && !safeEqualHex(existing.hostSecretHash, secretHash)) {
        conn.sendJson({ type: "error", code: "HOST_AUTH_FAILED", message: "主机密钥校验失败" });
        conn.close(4003, "host auth failed");
        return;
      }
      if (iamAuthEnabled && existing?.ownerSub && existing.ownerSub !== authSub) {
        conn.sendJson({ type: "error", code: "HOST_OWNER_MISMATCH", message: "该主机已绑定其他账号" });
        conn.close(4003, "host owner mismatch");
        return;
      }
      if (existing?.conn && existing.conn !== conn && !existing.conn.closed) {
        existing.conn.close(4000, "replaced by new host connection");
      }

      const devices = new Map();
      if (Array.isArray(msg.devices)) {
        for (const item of msg.devices) {
          const deviceId = String(item?.deviceId || "").trim();
          const tokenHash = String(item?.tokenHash || "").trim().toLowerCase();
          if (deviceId && /^[0-9a-f]{64}$/.test(tokenHash)) {
            devices.set(deviceId, tokenHash);
          }
        }
      }

      const record = {
        hostId,
        hostSecretHash: secretHash,
        ownerSub: iamAuthEnabled ? authSub : "",
        hostPublicKey: String(msg.hostPublicKey || existing?.hostPublicKey || "").trim(),
        hostFingerprint: String(msg.hostFingerprint || existing?.hostFingerprint || "").trim().slice(0, 64),
        name: String(msg.name || "DYWorker 桌面端").trim().slice(0, 64),
        platform: String(msg.platform || "").trim().slice(0, 32),
        appVersion: String(msg.appVersion || "").trim().slice(0, 32),
        conn,
        devices,
        updatedAt: Date.now(),
      };
      hosts.set(hostId, record);
      connMeta.set(conn, { role: "host", hostId, ...(iamAuthEnabled ? { authSub } : {}) });

      // 若此前已有客户端等待该主机且其令牌已被主机吊销，立即断开
      const onlineDevices = [];
      const clientMap = clients.get(hostId);
      if (clientMap) {
        for (const [deviceId, clientConn] of [...clientMap.entries()]) {
          const cMeta = connMeta.get(clientConn);
          if (cMeta?.tokenHash && (!devices.has(deviceId) || !safeEqualHex(devices.get(deviceId), cMeta.tokenHash))) {
            clientConn.sendJson({ type: "error", code: "DEVICE_REVOKED", message: "设备授权已被桌面端移除" });
            clientConn.close(4003, "revoked");
            clientMap.delete(deviceId);
            continue;
          }
          onlineDevices.push(deviceId);
        }
      }

      conn.sendJson({ type: "host.registered", hostId, onlineDevices });
      notifyHostClientsStatus(hostId, true, record.name);
      if (record.ownerSub) notifyAccountHosts(record.ownerSub);
      return;
    }

    if (msg.type === "host.syncDevices") {
      const meta = connMeta.get(conn);
      if (meta?.role !== "host") {
        conn.sendJson({ type: "error", code: "UNAUTHORIZED", message: "未注册主机" });
        return;
      }
      const record = hosts.get(meta.hostId);
      if (!record) return;
      const devices = new Map();
      if (Array.isArray(msg.devices)) {
        for (const item of msg.devices) {
          const deviceId = String(item?.deviceId || "").trim();
          const tokenHash = String(item?.tokenHash || "").trim().toLowerCase();
          if (deviceId && /^[0-9a-f]{64}$/.test(tokenHash)) {
            devices.set(deviceId, tokenHash);
          }
        }
      }
      record.devices = devices;
      const clientMap = clients.get(meta.hostId);
      if (clientMap) {
        for (const [deviceId, clientConn] of [...clientMap.entries()]) {
          const cMeta = connMeta.get(clientConn);
          if (!devices.has(deviceId) || (cMeta?.tokenHash && !safeEqualHex(devices.get(deviceId), cMeta.tokenHash))) {
            clientConn.sendJson({ type: "error", code: "DEVICE_REVOKED", message: "设备授权已被桌面端移除" });
            clientConn.close(4003, "revoked");
            clientMap.delete(deviceId);
          }
        }
      }
      return;
    }

    if (msg.type === "host.disconnectDevice") {
      const meta = connMeta.get(conn);
      if (meta?.role !== "host") {
        conn.sendJson({ type: "error", code: "UNAUTHORIZED", message: "未注册主机" });
        return;
      }
      const deviceId = String(msg.deviceId || "").trim();
      const reason = String(msg.reason || "电脑端已中断此设备连接").slice(0, 120);
      const clientMap = clients.get(meta.hostId);
      const clientConn = clientMap?.get(deviceId);
      if (clientConn && !clientConn.closed) {
        clientConn.sendJson({ type: "error", code: "DEVICE_DISCONNECTED", message: reason });
        clientConn.close(4004, "disconnected by host");
        clientMap.delete(deviceId);
        if (clientMap.size === 0) clients.delete(meta.hostId);
        notifyHostDeviceStatus(meta.hostId, deviceId, false);
      }
      return;
    }

    if (msg.type === "pair.create") {
      const meta = connMeta.get(conn);
      if (meta?.role !== "host") {
        conn.sendJson({ type: "error", code: "UNAUTHORIZED", message: "仅主机可创建配对码" });
        return;
      }
      const hostPublicKey = String(msg.hostPublicKey || "").trim();
      if (!hostPublicKey) {
        conn.sendJson({ type: "error", code: "INVALID_KEY", message: "缺少主机公钥" });
        return;
      }
      if (!checkPairCreateQuota(meta.hostId)) {
        conn.sendJson({ type: "error", code: "RATE_LIMITED", message: "生成配对码过于频繁，请稍后再试" });
        return;
      }
      // 同一主机只保留最新有效配对码
      for (const [existingCode, entry] of pairCodes) {
        if (entry.hostId === meta.hostId) pairCodes.delete(existingCode);
      }
      const code = generatePairCode(pairCodes);
      const expiresAt = Date.now() + pairTtlMs;
      const record = hosts.get(meta.hostId);
      pairCodes.set(code, {
        code,
        hostId: meta.hostId,
        hostPublicKey,
        hostName: String(msg.hostName || record?.name || "DYWorker 桌面端").slice(0, 64),
        platform: String(msg.platform || record?.platform || "").slice(0, 32),
        expiresAt,
      });
      conn.sendJson({ type: "pair.created", code, expiresAt });
      return;
    }

    if (msg.type === "pair.claim") {
      const retryAfterSec = getPairLockRemainingSec(ip);
      if (retryAfterSec > 0) {
        pairRateLimitedCount += 1;
        conn.sendJson({
          type: "pair.error",
          code: "PAIR_RATE_LIMITED",
          retryAfterSec,
          message: `配对失败次数过多，请在 ${retryAfterSec} 秒后重试`,
        });
        return;
      }
      const code = String(msg.code || "").trim().toUpperCase();
      const deviceId = String(msg.deviceId || "").trim();
      const deviceName = String(msg.deviceName || "iOS 设备").trim().slice(0, 64);
      const devicePublicKey = String(msg.devicePublicKey || "").trim();
      if (!code || !deviceId || !devicePublicKey) {
        recordPairFailure(ip);
        conn.sendJson({ type: "pair.error", code: "INVALID_PAIR_REQUEST", message: "配对参数不完整" });
        return;
      }
      const entry = pairCodes.get(code);
      if (!entry || entry.expiresAt <= Date.now()) {
        pairCodes.delete(code);
        recordPairFailure(ip);
        conn.sendJson({ type: "pair.error", code: "PAIR_CODE_INVALID", message: "配对码无效或已过期" });
        return;
      }
      const hostRecord = hosts.get(entry.hostId);
      if (!hostRecord?.conn || hostRecord.conn.closed) {
        conn.sendJson({ type: "pair.error", code: "HOST_OFFLINE", message: "目标电脑当前不在线" });
        return;
      }
      // 成功命中有效配对码后清除该 IP 的失败计数
      pairFailures.delete(ip);
      // 一次性消费配对码
      pairCodes.delete(code);
      const pairId = crypto.randomUUID();
      pendingPairs.set(pairId, {
        pairId,
        code,
        mode: "pair",
        hostId: entry.hostId,
        deviceId,
        clientConn: conn,
        expiresAt: Date.now() + 120_000,
      });
      connMeta.set(conn, { role: "pairing", hostId: entry.hostId, deviceId });
      hostRecord.conn.sendJson({
        type: "pair.request",
        pairId,
        deviceId,
        deviceName,
        devicePublicKey,
      });
      return;
    }

    if (msg.type === "pair.pending") {
      const meta = connMeta.get(conn);
      if (meta?.role !== "host") return;
      const pairId = String(msg.pairId || "").trim();
      const pending = pendingPairs.get(pairId);
      if (!pending || pending.hostId !== meta.hostId) return;
      if (!pending.clientConn.closed) {
        pending.clientConn.sendJson({
          type: "pair.pending",
          pairId,
          hostId: meta.hostId,
          deviceId: pending.deviceId,
          code: String(msg.code || "PENDING_APPROVAL"),
          message: String(msg.message || "等待电脑端核准此设备访问"),
          ...(msg.deviceFingerprint ? { deviceFingerprint: String(msg.deviceFingerprint).slice(0, 32) } : {}),
        });
      }
      return;
    }

    if (msg.type === "pair.reject") {
      const meta = connMeta.get(conn);
      if (meta?.role !== "host") return;
      const pairId = String(msg.pairId || "").trim();
      const pending = pendingPairs.get(pairId);
      if (!pending || pending.hostId !== meta.hostId) return;
      pendingPairs.delete(pairId);
      if (!pending.clientConn.closed) {
        pending.clientConn.sendJson({
          type: "pair.error",
          code: String(msg.code || "PAIR_REJECTED"),
          message: String(msg.message || "电脑端已拒绝此设备的配对请求"),
        });
      }
      return;
    }

    if (msg.type === "pair.accept") {
      const meta = connMeta.get(conn);
      if (meta?.role !== "host") {
        conn.sendJson({ type: "error", code: "UNAUTHORIZED", message: "仅主机可批准配对" });
        return;
      }
      const pairId = String(msg.pairId || "").trim();
      const pending = pendingPairs.get(pairId);
      if (!pending || pending.hostId !== meta.hostId) {
        conn.sendJson({ type: "error", code: "PAIR_NOT_FOUND", message: "配对请求已过期" });
        return;
      }
      pendingPairs.delete(pairId);
      const hostRecord = hosts.get(meta.hostId);
      const deviceToken = String(msg.deviceToken || "").trim();
      const deviceTokenHash = String(msg.deviceTokenHash || "").trim().toLowerCase() || sha256Hex(deviceToken);
      if (!hostRecord || !deviceToken || !/^[0-9a-f]{64}$/.test(deviceTokenHash)) {
        pending.clientConn.sendJson({ type: "pair.error", code: "PAIR_FAILED", message: "主机配对响应无效" });
        return;
      }
      hostRecord.devices.set(pending.deviceId, deviceTokenHash);

      if (!pending.clientConn.closed) {
        // 配对成功后直接把该连接提升为已认证客户端
        const clientMap = getClientMap(meta.hostId);
        const prev = clientMap.get(pending.deviceId);
        clientMap.set(pending.deviceId, pending.clientConn);
        connMeta.set(pending.clientConn, {
          role: "client",
          hostId: meta.hostId,
          deviceId: pending.deviceId,
          tokenHash: deviceTokenHash,
        });
        if (prev && prev !== pending.clientConn && !prev.closed) {
          prev.close(4000, "replaced by new connection");
        }
        const hostFingerprint = String(msg.hostFingerprint || hostRecord.hostFingerprint || "").trim().slice(0, 64);
        pending.clientConn.sendJson({
          type: "pair.completed",
          hostId: meta.hostId,
          hostName: String(msg.hostName || hostRecord.name).slice(0, 64),
          platform: String(msg.platform || hostRecord.platform).slice(0, 32),
          hostPublicKey: String(msg.hostPublicKey || "").trim(),
          ...(hostFingerprint ? { hostFingerprint } : {}),
          deviceToken,
        });
        notifyHostDeviceStatus(meta.hostId, pending.deviceId, true);
      }
      return;
    }

    if (msg.type === "client.auth") {
      const hostId = String(msg.hostId || "").trim();
      const deviceId = String(msg.deviceId || "").trim();
      const deviceToken = String(msg.deviceToken || "").trim();
      if (!hostId || !deviceId || !deviceToken) {
        conn.sendJson({ type: "error", code: "INVALID_AUTH", message: "客户端认证参数不完整" });
        return;
      }
      const tokenHash = sha256Hex(deviceToken);
      const authSub = connState.get(conn)?.authSub || "";
      const hostRecord = hosts.get(hostId);
      if (hostRecord) {
        if (iamAuthEnabled && hostRecord.ownerSub && hostRecord.ownerSub !== authSub) {
          conn.sendJson({ type: "error", code: "FORBIDDEN", message: "无权访问其他账号的主机" });
          conn.close(4003, "forbidden");
          return;
        }
        const expectedHash = hostRecord.devices.get(deviceId);
        if (!expectedHash || !safeEqualHex(expectedHash, tokenHash)) {
          conn.sendJson({ type: "error", code: "DEVICE_UNAUTHORIZED", message: "设备未授权或已被桌面端移除" });
          conn.close(4003, "unauthorized");
          return;
        }
      }
      const clientMap = getClientMap(hostId);
      const prev = clientMap.get(deviceId);
      clientMap.set(deviceId, conn);
      connMeta.set(conn, { role: "client", hostId, deviceId, tokenHash, ...(iamAuthEnabled && authSub ? { authSub } : {}) });
      if (prev && prev !== conn && !prev.closed) {
        prev.close(4000, "replaced by new connection");
      }
      const hostOnline = Boolean(hostRecord?.conn && !hostRecord.conn.closed);
      conn.sendJson({
        type: "client.ready",
        hostId,
        hostOnline,
        ...(hostRecord?.name ? { hostName: hostRecord.name } : {}),
      });
      if (hostOnline) notifyHostDeviceStatus(hostId, deviceId, true);
      return;
    }

    if (msg.type === "envelope") {
      const meta = connMeta.get(conn);
      if (!meta || (meta.role !== "host" && meta.role !== "client")) {
        conn.sendJson({ type: "error", code: "UNAUTHORIZED", message: "请先完成认证" });
        return;
      }
      const id = String(msg.id || "");
      const payload = msg.payload;
      if (!payload || typeof payload !== "object" || payload.v !== 1 || !payload.nonce || !payload.ct || !payload.tag) {
        conn.sendJson({ type: "delivery.error", id, code: "INVALID_ENVELOPE", message: "密文信封格式无效" });
        return;
      }

      if (meta.role === "client") {
        const hostRecord = hosts.get(meta.hostId);
        if (!hostRecord?.conn || hostRecord.conn.closed) {
          conn.sendJson({ type: "delivery.error", id, code: "HOST_OFFLINE", message: "电脑端当前不在线" });
          return;
        }
        hostRecord.conn.sendJson({
          type: "envelope",
          id,
          hostId: meta.hostId,
          deviceId: meta.deviceId,
          payload,
        });
        return;
      }

      // 主机发给指定已配对设备
      const deviceId = String(msg.deviceId || "").trim();
      const target = clients.get(meta.hostId)?.get(deviceId);
      if (!target || target.closed) {
        conn.sendJson({ type: "delivery.error", id, code: "DEVICE_OFFLINE", message: "目标手机当前不在线" });
        return;
      }
      target.sendJson({
        type: "envelope",
        id,
        hostId: meta.hostId,
        deviceId,
        payload,
      });
      return;
    }

    conn.sendJson({ type: "error", code: "UNKNOWN_TYPE", message: `未知消息类型：${msg.type}` });
  }

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (healthPaths.has(reqUrl.pathname)) {
      const body = JSON.stringify({
        ok: true,
        service: "dyworker-relay",
        wsPath,
        ...buildStats(),
      });
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(body);
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Not Found" }));
  });

  server.on("upgrade", (req, socket, head) => {
    void (async () => {
      let reqUrl;
      let pathname = "/";
      try {
        reqUrl = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
        pathname = reqUrl.pathname.replace(/\/+$/, "") || "/";
      } catch {
        socket.destroy();
        return;
      }
      if (!acceptedWsPaths.has(pathname)) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }

      let authClaims = null;
      if (iamAuthEnabled && jwksVerifier) {
        // IAM JWT 模式：仅接受 Authorization: Bearer Header，禁止 ?token= 出现在 URL 中
        const bearer = extractBearerHeader(req);
        if (!bearer) {
          rejectedConnections += 1;
          rejectUpgrade(socket, 401, "Unauthorized", "请通过 Authorization: Bearer 提供有效的 IAM 访问凭证");
          return;
        }
        try {
          authClaims = await jwksVerifier.verify(bearer);
        } catch (err) {
          rejectedConnections += 1;
          rejectUpgrade(socket, 401, "Unauthorized", err instanceof Error ? err.message : "IAM 凭证校验失败");
          return;
        }
      } else if (normalizedAccessToken) {
        const provided = extractAccessToken(req, reqUrl, allowQueryToken);
        if (!provided || !safeEqualText(provided, normalizedAccessToken)) {
          rejectedConnections += 1;
          rejectUpgrade(socket, 401, "Unauthorized", "中继接入令牌无效");
          return;
        }
      }

      const ip = extractClientIp(req, trustProxy);
      const currentIpCount = ipConnections.get(ip) || 0;
      if (totalConnections >= maxTotalConnections || currentIpCount >= maxConnectionsPerIp) {
        rejectedConnections += 1;
        rejectUpgrade(socket, 429, "Too Many Requests", "连接数超过上限，请稍后重试");
        return;
      }

      const conn = acceptWebSocketUpgrade(req, socket, head);
      if (!conn) return;

      totalConnections += 1;
      ipConnections.set(ip, currentIpCount + 1);
      connState.set(conn, {
        ip,
        lastSeenAt: Date.now(),
        msgWindowStart: Date.now(),
        msgCount: 0,
        rateViolations: 0,
        ...(authClaims
          ? { authSub: authClaims.sub, authExp: authClaims.exp, authAud: authClaims.aud }
          : {}),
      });

      conn.on("pong", () => {
        const st = connState.get(conn);
        if (st) st.lastSeenAt = Date.now();
      });
      conn.on("message", (text) => handleMessage(conn, text));
      conn.on("close", () => detachConnection(conn));
      conn.on("error", () => detachConnection(conn));
    })();
  });

  const heartbeat = setInterval(() => {
    cleanupExpired();
    const now = Date.now();
    const nowSec = Math.floor(now / 1000);
    for (const [conn, st] of [...connState.entries()]) {
      if (conn.closed) {
        detachConnection(conn);
        continue;
      }
      if (iamAuthEnabled && st.authExp && nowSec > st.authExp + 30) {
        conn.close(4001, "token expired");
        continue;
      }
      if (now - st.lastSeenAt > idleTimeoutMs) {
        conn.close(4001, "idle timeout");
        continue;
      }
      conn.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);
  if (typeof heartbeat.unref === "function") heartbeat.unref();

  return {
    server,
    wsPath,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host;
      return {
        host,
        port: actualPort,
        wsUrl: `ws://${displayHost}:${actualPort}${wsPath}`,
        healthUrl: `http://${displayHost}:${actualPort}${wsPath}/health`,
      };
    },
    async close() {
      clearInterval(heartbeat);
      for (const conn of [...connState.keys()]) {
        conn.close(1001, "relay shutting down");
      }
      await new Promise((resolve) => server.close(() => resolve()));
      logger?.info?.("[relay] closed");
    },
    stats() {
      return buildStats();
    },
  };
}
