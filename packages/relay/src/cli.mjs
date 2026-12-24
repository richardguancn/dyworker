#!/usr/bin/env node
import { createRelayServer, DEFAULT_RELAY_PATH } from "./relay-server.mjs";

function splitList(raw) {
  return String(raw || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const result = {
    host: process.env.DYWORKER_RELAY_HOST || "0.0.0.0",
    port: Number(process.env.DYWORKER_RELAY_PORT || 4320),
    relayPath: process.env.DYWORKER_RELAY_PATH || DEFAULT_RELAY_PATH,
    trustProxy: process.env.DYWORKER_RELAY_TRUST_PROXY === "1" || process.env.DYWORKER_RELAY_TRUST_PROXY === "true",
    accessToken: process.env.DYWORKER_RELAY_ACCESS_TOKEN || "",
    jwksUrl: process.env.DYWORKER_RELAY_JWKS_URL || "",
    jwtIssuer: process.env.DYWORKER_RELAY_JWT_ISSUER || "",
    jwtAllowedAuds: splitList(process.env.DYWORKER_RELAY_JWT_ALLOWED_AUDS),
    jwtAllowedAppIds: splitList(process.env.DYWORKER_RELAY_JWT_APP_ID),
    maxTotalConnections: Number(process.env.DYWORKER_RELAY_MAX_CONNS || 5000),
    maxConnectionsPerIp: Number(process.env.DYWORKER_RELAY_MAX_CONNS_PER_IP || 60),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--host" && argv[i + 1]) result.host = argv[++i];
    else if (arg === "--port" && argv[i + 1]) result.port = Number(argv[++i]);
    else if (arg === "--path" && argv[i + 1]) result.relayPath = argv[++i];
    else if (arg === "--trust-proxy") result.trustProxy = true;
    else if (arg === "--access-token" && argv[i + 1]) result.accessToken = argv[++i];
    else if (arg === "--jwks-url" && argv[i + 1]) result.jwksUrl = argv[++i];
    else if (arg === "--jwt-issuer" && argv[i + 1]) result.jwtIssuer = argv[++i];
    else if (arg === "--jwt-allowed-auds" && argv[i + 1]) result.jwtAllowedAuds = splitList(argv[++i]);
    else if (arg === "--jwt-app-id" && argv[i + 1]) result.jwtAllowedAppIds = splitList(argv[++i]);
    else if (arg === "--max-conns" && argv[i + 1]) result.maxTotalConnections = Number(argv[++i]);
    else if (arg === "--max-conns-per-ip" && argv[i + 1]) result.maxConnectionsPerIp = Number(argv[++i]);
    else if (arg === "--help" || arg === "-h") {
      console.log(
        `用法: node packages/relay/src/cli.mjs [--host 0.0.0.0] [--port 4320] [--path ${DEFAULT_RELAY_PATH}] [--trust-proxy] [--jwks-url <url>] [--jwt-issuer <url>] [--jwt-allowed-auds <id1,id2>] [--jwt-app-id <id>] [--access-token <token>] [--max-conns 5000] [--max-conns-per-ip 60]`,
      );
      process.exit(0);
    }
  }
  return result;
}

const options = parseArgs(process.argv.slice(2));
const relay = createRelayServer(options);
const info = await relay.listen();
console.log(`[dyworker-relay] 已启动`);
console.log(`  WebSocket:   ${info.wsUrl}`);
console.log(`  Health:      ${info.healthUrl}`);
console.log(`  TrustProxy:  ${options.trustProxy}`);
console.log(`  AuthMode:    ${options.jwksUrl ? "IAM RS256 JWT (Header Bearer)" : options.accessToken ? "Static AccessToken" : "Open"}`);
console.log(`  ConnLimits:  total=${options.maxTotalConnections}, perIp=${options.maxConnectionsPerIp}`);

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`[dyworker-relay] 收到 ${signal}，正在关闭...`);
  await relay.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
