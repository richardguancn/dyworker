#!/usr/bin/env node
import { createRelayServer, DEFAULT_RELAY_PATH } from "./relay-server.mjs";

function parseArgs(argv) {
  const result = {
    host: process.env.DYWORKER_RELAY_HOST || "0.0.0.0",
    port: Number(process.env.DYWORKER_RELAY_PORT || 4320),
    relayPath: process.env.DYWORKER_RELAY_PATH || DEFAULT_RELAY_PATH,
    trustProxy: process.env.DYWORKER_RELAY_TRUST_PROXY === "1" || process.env.DYWORKER_RELAY_TRUST_PROXY === "true",
    accessToken: process.env.DYWORKER_RELAY_ACCESS_TOKEN || "",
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
    else if (arg === "--max-conns" && argv[i + 1]) result.maxTotalConnections = Number(argv[++i]);
    else if (arg === "--max-conns-per-ip" && argv[i + 1]) result.maxConnectionsPerIp = Number(argv[++i]);
    else if (arg === "--help" || arg === "-h") {
      console.log(
        `用法: node packages/relay/src/cli.mjs [--host 0.0.0.0] [--port 4320] [--path ${DEFAULT_RELAY_PATH}] [--trust-proxy] [--access-token <token>] [--max-conns 5000] [--max-conns-per-ip 60]`,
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
console.log(`  AccessToken: ${options.accessToken ? "enabled" : "disabled"}`);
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
