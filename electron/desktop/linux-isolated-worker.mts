import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import {
  createEmbeddedCuaDriverClient,
  discoverComputerUseServer,
  type ComputerUseClient,
} from "../computer-use.mts";
import {
  captureFrameFromClient,
  dispatchHumanInputToClient,
  spawnGuiProcessInEnv,
  type WorkerRpcRequest,
  type WorkerRpcResponse,
} from "./remote-isolated-bridge.mts";

export const ISOLATED_WORKER_ARG = "--dyworker-cua-isolated-worker";

function createWorkerSessionHandler() {
  let client: ComputerUseClient | null = null;
  const launchedProcs: ChildProcess[] = [];

  const cleanupChildren = () => {
    for (const child of launchedProcs) {
      try {
        if (child.exitCode === null) child.kill("SIGTERM");
      } catch {
        // 忽略已退出子进程
      }
    }
    launchedProcs.length = 0;
  };

  async function handle(req: WorkerRpcRequest): Promise<{ response: WorkerRpcResponse; shouldStop: boolean }> {
    try {
      if (req.method === "init") {
        const hasReachableModule = Boolean(req.server?.modulePath && existsSync(req.server.modulePath));
        const localServer = !hasReachableModule ? discoverComputerUseServer() : null;
        const resolvedServer = localServer
          ? { ...localServer, env: { ...localServer.env, ...(req.server?.env || {}) } }
          : (req.server ?? discoverComputerUseServer());
        if (!resolvedServer) throw new Error("缺少驱动配置");
        if (!client) {
          client = createEmbeddedCuaDriverClient(resolvedServer, {
            sessionLabel: `dyw-iso-${process.pid}`,
          });
          await client.connect();
        }
        return { response: { id: req.id, ok: true, tools: client.tools }, shouldStop: false };
      }

      if (req.method === "close") {
        cleanupChildren();
        if (client) {
          await client.close();
          client = null;
        }
        return { response: { id: req.id, ok: true }, shouldStop: true };
      }

      if (!client) throw new Error("隔离桌面驱动尚未初始化");

      if (req.method === "callTool") {
        const result = await client.callTool(req.toolName || "", req.args || {});
        return { response: { id: req.id, ok: true, result }, shouldStop: false };
      }

      if (req.method === "captureFrame") {
        const frame = await captureFrameFromClient(client, {
          maxDimension: req.maxDimension ?? 1280,
        });
        return { response: { id: req.id, ok: true, frame }, shouldStop: false };
      }

      if (req.method === "humanInput") {
        if (!req.input) throw new Error("缺少输入事件");
        const inputResult = await dispatchHumanInputToClient(client, req.input);
        return { response: { id: req.id, ok: true, inputResult }, shouldStop: false };
      }

      if (req.method === "launchApp") {
        const command = String(req.command || "").trim();
        if (!command) throw new Error("缺少启动命令");
        const launched = spawnGuiProcessInEnv(command, Array.isArray(req.launchArgs) ? req.launchArgs : [], {
          cwd: req.cwd,
          env: req.env,
          processRegistry: launchedProcs,
          onErrorLabel: "隔离桌面",
        });
        return { response: { id: req.id, ok: true, launched: { ok: launched.ok, pid: launched.pid, message: launched.message } }, shouldStop: false };
      }

      return {
        response: { id: req.id, ok: false, error: `未知请求方法：${String((req as any).method)}` },
        shouldStop: false,
      };
    } catch (error: any) {
      return {
        response: { id: req.id, ok: false, error: error?.message || String(error) },
        shouldStop: false,
      };
    }
  }

  return { handle, cleanupChildren };
}

/**
 * 在隔离 DISPLAY 子进程或容器 stdin/stdout 中运行的 JSON-RPC Worker，托管 @trycua/cua-driver 实例。
 */
export async function runIsolatedDriverWorker(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
) {
  const { handle, cleanupChildren } = createWorkerSessionHandler();
  const write = (payload: WorkerRpcResponse) => {
    output.write(`${JSON.stringify(payload)}\n`);
  };

  const rl = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      let req: WorkerRpcRequest;
      try {
        req = JSON.parse(line);
      } catch {
        continue;
      }
      const { response, shouldStop } = await handle(req);
      write(response);
      if (shouldStop) {
        rl.close();
        break;
      }
    }
  } finally {
    cleanupChildren();
  }
}

/**
 * 通过本地/容器 HTTP 端口提供隔离桌面桥接（供 Docker 容器与 Lume VM 复用）。
 */
export async function startIsolatedHttpWorkerServer(options: {
  port: number;
  host?: string;
  token?: string;
}) {
  const { handle, cleanupChildren } = createWorkerSessionHandler();
  let queue = Promise.resolve();

  const server = http.createServer((req, res) => {
    if (options.token && req.headers.authorization !== `Bearer ${options.token}`) {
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
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "not_found" }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      queue = queue.then(async () => {
        let payload: WorkerRpcRequest;
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "invalid_json" }));
          return;
        }
        const { response, shouldStop } = await handle(payload);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(response));
        if (shouldStop) {
          setTimeout(() => server.close(), 50).unref?.();
        }
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host ?? "127.0.0.1", () => resolve());
  });
  return {
    server,
    close: async () => {
      cleanupChildren();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * 通过共享目录文件信箱运行隔离桌面 Worker（供 Windows Sandbox .wsb MappedFolder 零网桥直连）。
 */
export async function runIsolatedDirectoryWorker(
  bridgeDir: string,
  options: { pollIntervalMs?: number; signal?: AbortSignal } = {},
) {
  mkdirSync(bridgeDir, { recursive: true });
  const { handle, cleanupChildren } = createWorkerSessionHandler();
  const pollMs = options.pollIntervalMs ?? 50;

  try {
    while (!options.signal?.aborted) {
      const entries = readdirSync(bridgeDir)
        .filter((name) => /^req-\d+\.json$/.test(name))
        .sort((a, b) => Number(a.slice(4, -5)) - Number(b.slice(4, -5)));

      for (const name of entries) {
        const reqPath = path.join(bridgeDir, name);
        let req: WorkerRpcRequest;
        try {
          req = JSON.parse(readFileSync(reqPath, "utf8"));
          rmSync(reqPath, { force: true });
        } catch {
          continue;
        }
        const { response, shouldStop } = await handle(req);
        const resTmp = path.join(bridgeDir, `.res-${req.id}.json.tmp`);
        const resPath = path.join(bridgeDir, `res-${req.id}.json`);
        writeFileSync(resTmp, JSON.stringify(response), "utf8");
        renameSync(resTmp, resPath);
        if (shouldStop) return;
      }

      await delay(pollMs);
    }
  } finally {
    cleanupChildren();
  }
}

function readArgValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

const isEntryPoint = process.argv.includes(ISOLATED_WORKER_ARG);
if (isEntryPoint) {
  const httpPortRaw = readArgValue("--http");
  const dirRpc = readArgValue("--dir-rpc");

  if (httpPortRaw) {
    const port = Number(httpPortRaw);
    const host = readArgValue("--host") || "127.0.0.1";
    const token = readArgValue("--token");
    startIsolatedHttpWorkerServer({ port, host, token })
      .then(({ server }) => {
        server.on("close", () => process.exit(0));
      })
      .catch((error) => {
        process.stderr.write(`[isolated-worker:http] fatal: ${error?.stack || error}\n`);
        process.exit(1);
      });
  } else if (dirRpc && existsSync(path.dirname(dirRpc))) {
    runIsolatedDirectoryWorker(dirRpc).then(
      () => process.exit(0),
      (error) => {
        process.stderr.write(`[isolated-worker:dir] fatal: ${error?.stack || error}\n`);
        process.exit(1);
      },
    );
  } else {
    runIsolatedDriverWorker().then(
      () => process.exit(0),
      (error) => {
        process.stderr.write(`[isolated-worker] fatal: ${error?.stack || error}\n`);
        process.exit(1);
      },
    );
  }
}
