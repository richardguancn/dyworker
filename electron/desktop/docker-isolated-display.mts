import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { ComputerUseServerConfig } from "../computer-use.mts";
import type { IsolatedDesktopProvider, IsolatedDesktopSession } from "./computer-use-runtime.mts";
import {
  captureFrameFromClient,
  createHttpJsonRpcClient,
  dispatchHumanInputToClient,
  type IsolatedWorkerBridgeClient,
} from "./remote-isolated-bridge.mts";

const execFileAsync = promisify(execFile);

const CUA_DRIVER_VERSION = "0.84.1";
export const DEFAULT_ISOLATED_DOCKER_IMAGE = `dyworker-isolated-desktop:cua-${CUA_DRIVER_VERSION}`;
const CONTAINER_BRIDGE_PORT = 17990;

export interface DockerDisplayDeps {
  platform?: NodeJS.Platform;
  which?: (bin: string) => Promise<string | null>;
  execProc?: (file: string, args: string[], options?: Record<string, any>) => Promise<{ stdout: string; stderr: string }>;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  pathExists?: (p: string) => boolean;
}

const DOCKERFILE_TEMPLATE = `FROM node:22-bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \\
  xvfb openbox dbus-x11 xauth procps x11-utils fonts-noto-cjk libgtk-3-0 libnss3 libxss1 libxtst6 libatspi2.0-0 \\
  && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/dyworker-bridge
RUN npm init -y >/dev/null 2>&1 \\
  && npm install --omit=dev @trycua/cua-driver@${CUA_DRIVER_VERSION} @modelcontextprotocol/sdk
COPY bridge.mjs /opt/dyworker-bridge/bridge.mjs
COPY entrypoint.sh /opt/dyworker-bridge/entrypoint.sh
RUN chmod +x /opt/dyworker-bridge/entrypoint.sh
EXPOSE 17990
ENTRYPOINT ["/opt/dyworker-bridge/entrypoint.sh"]
`;

const ENTRYPOINT_SH = `#!/usr/bin/env bash
set -euo pipefail
export DISPLAY=:90
rm -f /tmp/.X90-lock /tmp/.X11-unix/X90
Xvfb :90 -screen 0 1440x900x24 -nolisten tcp -ac &
XVFB_PID=$!
for _ in $(seq 1 50); do
  if [ -S /tmp/.X11-unix/X90 ]; then break; fi
  sleep 0.1
done
if ! [ -S /tmp/.X11-unix/X90 ]; then
  echo "Xvfb failed to start" >&2
  exit 1
fi
if command -v dbus-launch >/dev/null 2>&1; then
  eval "$(dbus-launch --sh-syntax)" || true
fi
openbox >/dev/null 2>&1 &
trap 'kill "$XVFB_PID" 2>/dev/null || true' EXIT
exec node /opt/dyworker-bridge/bridge.mjs
`;

const CONTAINER_BRIDGE_MJS = `const { spawn } = await import("node:child_process");
const http = (await import("node:http")).default;
const { EmbeddedCuaDriverHost, EmbeddedPermissionMode } = await import("@trycua/cua-driver/embedded");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");

const PORT = Number(process.env.DYWORKER_BRIDGE_PORT || 17990);
const TOKEN = process.env.DYWORKER_BRIDGE_TOKEN || "";

let host = null;
let mcp = null;
let tools = [];
const launched = [];

async function ensureConnected() {
  if (mcp) return;
  host = EmbeddedCuaDriverHost.withOptions({
    permissionMode: EmbeddedPermissionMode.Standard,
  });
  const conn = await host.start();
  const envVars = Object.fromEntries((conn.mcp.environment || []).map((e) => [e.name, e.value]));
  const transport = new StdioClientTransport({
    command: conn.mcp.command,
    args: conn.mcp.args,
    env: { ...process.env, ...envVars },
  });
  mcp = new Client({ name: "dyworker-docker-bridge", version: "1.0.0" }, { capabilities: {} });
  await mcp.connect(transport);
  const listed = await mcp.listTools();
  tools = (listed.tools || []).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
}

function normalizeMcpResult(res) {
  const parts = Array.isArray(res?.content) ? res.content : [];
  const text = parts.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join("\\n");
  const images = parts
    .filter((p) => p?.type === "image" && typeof p.data === "string")
    .map((p) => ({ type: "image", mimeType: p.mimeType || "image/png", data: p.data }));
  return {
    text,
    images,
    structuredContent: res?.structuredContent,
    isError: Boolean(res?.isError),
  };
}

async function callTool(name, args = {}) {
  await ensureConnected();
  const res = await mcp.callTool({ name, arguments: args });
  return normalizeMcpResult(res);
}

function pngDimensions(b64) {
  try {
    const buf = Buffer.from(b64, "base64");
    if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
  } catch {}
  return {};
}

async function handleRpc(req) {
  if (req.method === "init") {
    await ensureConnected();
    return { id: req.id, ok: true, tools };
  }
  if (req.method === "callTool") {
    const result = await callTool(req.toolName || "", req.args || {});
    return { id: req.id, ok: true, result };
  }
  if (req.method === "captureFrame") {
    const res = await callTool("get_desktop_state", { max_image_dimension: req.maxDimension ?? 1280 });
    const img = res.images?.[0];
    if (res.isError || !img?.data) {
      return { id: req.id, ok: true, frame: { ok: false, message: res.text || "无画面" } };
    }
    const dims = pngDimensions(img.data);
    const width = Number(res.structuredContent?.screenshot_width || dims.width || 0) || dims.width;
    const height = Number(res.structuredContent?.screenshot_height || dims.height || 0) || dims.height;
    const screenWidth = Number(res.structuredContent?.screen_width || 0) || width;
    const screenHeight = Number(res.structuredContent?.screen_height || 0) || height;
    return {
      id: req.id,
      ok: true,
      frame: {
        ok: true,
        dataUrl: \`data:\${img.mimeType || "image/png"};base64,\${img.data}\`,
        width,
        height,
        screenWidth,
        screenHeight,
      },
    };
  }
  if (req.method === "humanInput") {
    await ensureConnected();
    const accepts = (toolName, prop) => {
      const props = tools.find((t) => t?.name === toolName)?.inputSchema?.properties;
      return !props || Object.hasOwn(props, prop);
    };
    const ev = req.input || {};
    const desktopTarget = { kind: "desktop", display_id: "primary" };
    let res = { isError: true, text: "不支持的输入事件" };
    if (ev.type === "move") {
      res = await callTool("move_cursor", {
        x: Math.round(ev.x), y: Math.round(ev.y), target: desktopTarget,
        ...(accepts("move_cursor", "delivery_mode") ? { delivery_mode: "foreground" } : {}),
      });
    } else if (ev.type === "click") {
      const count = Math.max(1, Math.min(3, Math.round(ev.count ?? 1)));
      res = await callTool("click", {
        x: Math.round(ev.x), y: Math.round(ev.y), ...(ev.button ? { button: ev.button } : {}),
        ...(count > 1 ? { count } : {}), target: desktopTarget,
        ...(accepts("click", "delivery_mode") ? { delivery_mode: "foreground" } : {}),
      });
    } else if (ev.type === "scroll") {
      res = await callTool("scroll", {
        x: Math.round(ev.x), y: Math.round(ev.y), direction: ev.direction, by: "line",
        amount: Math.max(1, Math.round(ev.amount ?? 3)), target: desktopTarget,
        ...(accepts("scroll", "delivery_mode") ? { delivery_mode: "foreground" } : {}),
      });
    } else if (ev.type === "type") {
      res = await callTool("type_text", { text: String(ev.text || ""), target: desktopTarget });
    } else if (ev.type === "key") {
      const mods = Array.isArray(ev.modifiers) ? ev.modifiers.filter(Boolean) : [];
      res = mods.length
        ? await callTool("hotkey", { keys: [...mods, ev.key], target: desktopTarget })
        : await callTool("press_key", { key: ev.key, target: desktopTarget });
    }
    return { id: req.id, ok: true, inputResult: { ok: !res.isError, message: res.text } };
  }
  if (req.method === "launchApp") {
    const cmd = String(req.command || "").trim();
    if (!cmd) throw new Error("缺少命令");
    const child = spawn(cmd, Array.isArray(req.launchArgs) ? req.launchArgs : [], {
      cwd: req.cwd,
      env: { ...process.env, ...(req.env || {}) },
      stdio: "ignore",
      detached: true,
    });
    child.unref();
    launched.push(child);
    return { id: req.id, ok: true, launched: { ok: Boolean(child.pid), pid: child.pid, message: \`已在 Docker 隔离桌面启动 \${cmd}（pid=\${child.pid}）。\` } };
  }
  if (req.method === "close") {
    for (const c of launched) { try { if (c.exitCode === null) c.kill("SIGTERM"); } catch {} }
    if (mcp) await mcp.close().catch(() => {});
    if (host) await host.stop().catch(() => {});
    return { id: req.id, ok: true };
  }
  return { id: req.id, ok: false, error: \`未知方法：\${req.method}\` };
}

let queue = Promise.resolve();
const server = http.createServer((req, res) => {
  if (TOKEN && req.headers.authorization !== \`Bearer \${TOKEN}\`) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
    return;
  }
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.method !== "POST" || req.url !== "/rpc") {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    queue = queue.then(async () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const result = await handleRpc(body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
      }
    });
  });
});

server.listen(PORT, "0.0.0.0");
`;

async function defaultWhichDocker(
  execProc: NonNullable<DockerDisplayDeps["execProc"]>,
  platform: NodeJS.Platform,
  pathExists: (p: string) => boolean,
): Promise<string | null> {
  const cmd = platform === "win32" ? "where" : "which";
  try {
    const { stdout } = await execProc(cmd, ["docker"], { timeout: 1500 });
    const first = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (first) return first;
  } catch {
    // 桌面 GUI 进程 PATH 可能不包含 Homebrew / Docker Desktop 目录
  }
  const candidates = platform === "darwin"
    ? ["/usr/local/bin/docker", "/opt/homebrew/bin/docker", "/Applications/Docker.app/Contents/Resources/bin/docker"]
    : platform === "win32"
      ? ["C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe"]
      : ["/usr/bin/docker", "/usr/local/bin/docker"];
  for (const candidate of candidates) {
    if (pathExists(candidate)) return candidate;
  }
  return null;
}

function sanitizeDockerImage(raw?: string): string {
  const image = String(raw || "").trim() || DEFAULT_ISOLATED_DOCKER_IMAGE;
  if (!/^[a-zA-Z0-9._:/-]+$/.test(image)) {
    throw new Error(`Docker 镜像名称包含非法字符：${image}`);
  }
  return image;
}

function parseMappedHostUrl(portOutput: string): string {
  const line = portOutput.trim().split(/\r?\n/)[0]?.trim() || "";
  const m = /(?:[\d.]+|\[::\]|localhost):(\d+)/.exec(line);
  if (!m) throw new Error(`未能解析 Docker 映射端口：${portOutput}`);
  return `http://127.0.0.1:${m[1]}`;
}

export function createDockerIsolatedDesktopProvider(
  server: ComputerUseServerConfig | null,
  deps: DockerDisplayDeps = {},
): IsolatedDesktopProvider {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const pathExists = deps.pathExists ?? existsSync;
  const execProc: NonNullable<DockerDisplayDeps["execProc"]> = deps.execProc
    ?? ((file, args, options) => execFileAsync(file, args, options));
  const fetchFn = deps.fetchImpl ?? fetch;
  const whichDocker = deps.which
    ? () => deps.which!("docker")
    : () => defaultWhichDocker(execProc, platform, pathExists);

  const sessions = new Map<string, IsolatedDesktopSession>();
  const pendingSessions = new Map<string, Promise<IsolatedDesktopSession>>();

  async function detectBackend() {
    if (!server) return { ok: false, reason: "当前环境未配置本机桌面驱动。" };
    const dockerBin = await whichDocker();
    if (!dockerBin) {
      return { ok: false, reason: "未检测到 Docker CLI，无法使用 Docker 容器隔离桌面。" };
    }
    try {
      await execProc(dockerBin, ["info", "--format", "{{.ServerVersion}}"], { timeout: 2500 });
      return { ok: true, backend: "docker-xvfb", dockerBin };
    } catch {
      return {
        ok: false,
        reason: "检测到 Docker CLI，但 Docker 守护进程未运行。请先启动 Docker Desktop / dockerd。",
      };
    }
  }

  async function ensureImage(dockerBin: string, image: string) {
    try {
      await execProc(dockerBin, ["image", "inspect", image], { timeout: 5000 });
      return;
    } catch {
      if (image !== DEFAULT_ISOLATED_DOCKER_IMAGE) {
        throw new Error(`未找到指定的隔离桌面镜像 ${image}，请先执行 docker pull 或更换镜像。`);
      }
    }
    const buildDir = mkdtempSync(path.join(os.tmpdir(), "dyw-docker-build-"));
    try {
      writeFileSync(path.join(buildDir, "Dockerfile"), DOCKERFILE_TEMPLATE, "utf8");
      writeFileSync(path.join(buildDir, "entrypoint.sh"), ENTRYPOINT_SH, "utf8");
      writeFileSync(path.join(buildDir, "bridge.mjs"), CONTAINER_BRIDGE_MJS, "utf8");
      await execProc(dockerBin, ["build", "-t", image, buildDir], { timeout: 300_000 });
    } finally {
      rmSync(buildDir, { recursive: true, force: true });
    }
  }

  async function waitForHealth(baseUrl: string, token: string, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetchFn(`${baseUrl}/health`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(1500),
        });
        if (res.ok) return;
      } catch {
        // 容器正在拉起 Xvfb 与 bridge
      }
      await delay(150);
    }
    throw new Error("等待 Docker 隔离桌面桥接服务就绪超时。");
  }

  async function createSession(sessionKey: string): Promise<IsolatedDesktopSession> {
    const probe = await detectBackend();
    if (!probe.ok || !probe.dockerBin || !server) {
      throw new Error(probe.reason || "Docker 隔离桌面不可用。");
    }
    const image = sanitizeDockerImage(env.DYWORKER_ISOLATED_DOCKER_IMAGE);
    await ensureImage(probe.dockerBin, image);

    const token = randomBytes(24).toString("hex");
    const containerName = `dyw-iso-${randomUUID().slice(0, 12)}`;
    const display = `${containerName}:90`;
    let containerStarted = false;
    let client: IsolatedWorkerBridgeClient | undefined;

    const cleanupContainer = async () => {
      await client?.close().catch(() => {});
      if (containerStarted) {
        await execProc(probe.dockerBin!, ["rm", "-f", containerName], { timeout: 5000 }).catch(() => {});
      }
    };

    try {
      await execProc(
        probe.dockerBin,
        [
          "run",
          "-d",
          "--rm",
          "--name",
          containerName,
          "-p",
          `127.0.0.1::${CONTAINER_BRIDGE_PORT}`,
          "-e",
          `DYWORKER_BRIDGE_TOKEN=${token}`,
          "-e",
          `DYWORKER_BRIDGE_PORT=${CONTAINER_BRIDGE_PORT}`,
          image,
        ],
        { timeout: 20_000 },
      );
      containerStarted = true;

      const { stdout: portOut } = await execProc(
        probe.dockerBin,
        ["port", containerName, `${CONTAINER_BRIDGE_PORT}/tcp`],
        { timeout: 5000 },
      );
      const baseUrl = parseMappedHostUrl(portOut);
      await waitForHealth(baseUrl, token);

      client = createHttpJsonRpcClient(baseUrl, server, {
        headers: { authorization: `Bearer ${token}` },
        fetchImpl: fetchFn,
      });
      await client.connect();

      const session: IsolatedDesktopSession = {
        id: sessionKey,
        display,
        backend: "docker-xvfb",
        client,
        async captureFrame(opts) {
          if (client?.captureFrame) {
            const frame = await client.captureFrame(opts);
            return { ...frame, backend: "docker-xvfb", display };
          }
          return captureFrameFromClient(client!, { backend: "docker-xvfb", display, maxDimension: opts?.maxDimension });
        },
        async sendHumanInput(input) {
          if (client?.humanInput) return client.humanInput(input);
          return dispatchHumanInputToClient(client!, input);
        },
        async launchApp(command, args = [], options = {}) {
          if (client?.launchApp) {
            return client.launchApp(command, args, options);
          }
          return { ok: false, message: "当前容器桥接不支持启动命令。" };
        },
        async close() {
          await cleanupContainer();
        },
      };
      return session;
    } catch (error) {
      await cleanupContainer();
      throw error;
    }
  }

  return {
    async isAvailable() {
      const res = await detectBackend();
      return { ok: res.ok, backend: res.backend, reason: res.reason };
    },
    async getOrCreateSession(sessionKey: string) {
      const existing = sessions.get(sessionKey);
      if (existing) return existing;
      let pending = pendingSessions.get(sessionKey);
      if (!pending) {
        pending = createSession(sessionKey)
          .then((created) => {
            sessions.set(sessionKey, created);
            return created;
          })
          .finally(() => {
            pendingSessions.delete(sessionKey);
          });
        pendingSessions.set(sessionKey, pending);
      }
      return pending;
    },
    async stopSession(sessionKey: string) {
      const existing = sessions.get(sessionKey);
      if (!existing) return;
      sessions.delete(sessionKey);
      await existing.close();
    },
    async stopAll() {
      const all = [...sessions.values()];
      sessions.clear();
      await Promise.allSettled(all.map((session) => session.close()));
    },
  };
}
