import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SubprocessSpawnSpec } from "@deepseek-ai/dsh-subprocess";
import { COMPUTER_USE_TOOL_PREFIX } from "../computer-use.mts";
import { spawnDshNodeWorker } from "../host/dsh-runtime/node-worker.mts";
import type { DesktopCursorActionKind, DesktopCursorEvent } from "./computer-use-runtime.mts";
import type { LinuxComputerUseRuntimeLike, LinuxCuaCallContext } from "./linux-cua-provider.mts";
import { MAC_CUA_APP, macCuaHelperPath } from "./mac-cua-helper.mts";

export const OFFICIAL_CUA_RAW_TOOL_NAME = "cua_run_code";
export const OFFICIAL_CUA_TOOL_NAME = `${COMPUTER_USE_TOOL_PREFIX}${OFFICIAL_CUA_RAW_TOOL_NAME}`;

export interface OfficialCuaCallContext {
  sessionId?: string;
  runId?: string;
  workspacePath?: string;
  signal?: AbortSignal;
}

export interface OfficialCuaCallResult {
  ok: boolean;
  result: string;
  images?: Array<{ mimeType: string; data: string }>;
}

export type MacCuaPermission = "accessibility" | "screenRecording";

export interface MacCuaPermissionStatus {
  application: string;
  accessibility: boolean;
  screenRecording: boolean;
}

export interface OfficialCuaHostOptions {
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  dataDir?: string;
  workspacePath?: string;
  resourcesPath?: string;
  blockSystemInput?: boolean;
  computerUseRuntime?: LinuxComputerUseRuntimeLike;
  onCursorEvent?: (event: DesktopCursorEvent) => void;
  onApproveQuestion?: (request: any) => Promise<any>;
  logger?: {
    debug?: (...args: any[]) => void;
    warn?: (...args: any[]) => void;
    error?: (...args: any[]) => void;
  };
}

export interface OfficialCuaHost {
  isSupported(): boolean;
  macPermissions(request?: MacCuaPermission, locale?: string): Promise<MacCuaPermissionStatus>;
  definitions(): Promise<Array<{
    type: "function";
    function: {
      name: string;
      description: string;
      parameters: any;
    };
  }>>;
  call(args: Record<string, any>, context?: OfficialCuaCallContext): Promise<OfficialCuaCallResult>;
  stopRun(sessionId?: string, runId?: string): Promise<void>;
  dispose(): Promise<void>;
}

export function isOfficialCuaPlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin" || platform === "win32" || platform === "linux";
}

function unpackAsarPath(filePath: string): string {
  return filePath.replace(/([\\/])app\.asar(?=[\\/])/gu, "$1app.asar.unpacked");
}

function isExecutableSelf(target: unknown, selfPath: string, selfRealPath: string): boolean {
  if (typeof target !== "string" || !target.trim()) return false;
  try {
    const resolved = path.resolve(target);
    const resolvedSelf = path.resolve(selfPath);
    const resolvedRealSelf = path.resolve(selfRealPath);
    if (resolved === resolvedSelf || resolved === resolvedRealSelf) return true;
    return realpathSync(resolved) === resolvedRealSelf;
  } catch {
    return false;
  }
}

export function withCuaWorkerEnvironment(
  spec: SubprocessSpawnSpec,
  selfPath: string,
  selfRealPath: string,
): SubprocessSpawnSpec {
  // DSH 在受限模式下传入「沙箱命令 ... -- 程序 参数」，直接启动时程序在首位。
  // 只给带控制管道的自身脚本进程设置 Node 模式，原样保留沙箱和原生助手的启动方式。
  const executable = spec.argv[spec.argv.lastIndexOf("--") + 1];
  if (spec.stdio.control !== "pipe" || !isExecutableSelf(executable, selfPath, selfRealPath)) return spec;
  return {
    ...spec,
    env: { ...spec.env, ELECTRON_RUN_AS_NODE: "1", NODE_NO_WARNINGS: "1" },
  };
}

export function resolveCuaAnimatorExecutable(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch,
  pathExists: (p: string) => boolean = existsSync,
): string | null {
  try {
    const pkgJson = unpackAsarPath(fileURLToPath(import.meta.resolve("@deepseek-ai/dsh-cua-animations/package.json")));
    const pkgRoot = path.dirname(pkgJson);
    const binName = platform === "win32" ? "dsh-cua-animator.exe" : "dsh-cua-animator";
    const candidate = unpackAsarPath(path.resolve(pkgRoot, "native", "bin", `${platform}-${arch}`, binName));
    return pathExists(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function pointerGestureToAction(gesture: any): DesktopCursorActionKind {
  if (!gesture || typeof gesture !== "object") return "move";
  if (gesture.kind === "drag") return "drag";
  if (gesture.kind === "click") {
    return Number(gesture.count) >= 2 ? "double_click" : "click";
  }
  return "move";
}

const DEFAULT_CUA_TOOL_DESCRIPTION = [
  "在宿主机后台安全执行 TypeScript 桌面自动化脚本（DYWorker Computer Use）。",
  "全局变量 `cua` 已就绪，并在同一会话内保持 `app` / `win` 对象与窗口上下文；默认拦截系统键鼠输入，不抢占用户鼠标键盘。",
  "常用流程：",
  "1) 用 `await cua.listApps()` 列出运行中的应用，按 displayName 或 id 匹配目标。未运行时在支持的平台用 `await cua.findApps(name)` 查找；核对后将返回的 id 原样传给 cua.getApp，按需在后台启动。",
  "2) 用 `const wins = await app.getWindows()` 查看 windowId 和 title，再用 `const win = await app.getWindow(wins[i].windowId)` 选中目标窗口。用 `await win.getAccessibilityTree()` 读取控件文本，或按需 `await win.getScreenshot()`。",
  "macOS 窗口标题为空或操作受限时，用 `inspect((await cua.getCapabilities()).permissions)` 检查权限。缺少所需权限时请用户前往 DYWorker「设置 → 安全授权 → Computer Use」，等待授权后再继续，不要改用命令行绕过权限。",
  "3) 优先后台无侵入操作：`await win.invoke(id)`、`await win.setValue(id, text)`、`await win.click(id | [x, y])`、`await win.typeText(text)`、`await win.pressKey(key)`、`await win.scroll(...)`、`await win.drag(...)`；",
  "4) 用 `inspect(...)` 或 `console.log(...)` 输出需要返回给模型的文本或截图结果；动作后请重新观察状态以核对结果。",
].join("\n");

const DEFAULT_CUA_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    code: {
      type: "string",
      description: "要执行的 TypeScript 异步代码片段（支持直接使用顶层 await 与全局 `cua` 对象；通过 `inspect(...)` 或 `console.log(...)` 返回观察结果）。",
    },
    description: {
      type: "string",
      description: "一句话概括本次桌面操作的目的（如：'列出 Safari 窗口并读取地址栏控件'）。",
    },
    timeoutMs: {
      type: "number",
      description: "可选脚本超时时间（毫秒）。",
    },
  },
  required: ["code"],
};

export async function extractToolResult(
  batchResult: any,
  attachments?: { readImage?: (ref: any, signal?: AbortSignal) => Promise<{ ref: any; data: Uint8Array }> },
  signal?: AbortSignal,
): Promise<OfficialCuaCallResult> {
  const outcome = batchResult?.results?.[0]?.result;
  if (!outcome) {
    return { ok: false, result: "官方 Computer Use 工具未返回执行结果" };
  }
  const textParts: string[] = [];
  const images: Array<{ mimeType: string; data: string }> = [];

  const appendContentBlocks = async (blocks: unknown) => {
    if (!Array.isArray(blocks)) return;
    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
        textParts.push(block.text);
      } else if (block.type === "image" && block.attachment && attachments?.readImage) {
        try {
          const stored = await attachments.readImage(block.attachment, signal);
          const mimeType = String(stored?.ref?.mediaType || block.attachment?.mediaType || "image/png");
          images.push({
            mimeType,
            data: Buffer.from(stored.data).toString("base64"),
          });
        } catch {
          textParts.push("[截图读取失败]");
        }
      }
    }
  };

  await appendContentBlocks(outcome.content);

  const extraContexts = [
    ...(Array.isArray(outcome.additionalContexts) ? outcome.additionalContexts : []),
    ...(Array.isArray(batchResult?.additionalContexts) ? batchResult.additionalContexts : []),
  ];
  for (const extra of extraContexts) {
    await appendContentBlocks(extra?.content);
  }

  const text = textParts.join("\n").trim() || (outcome.isError ? "执行失败" : "（已完成，无文本输出）");
  return {
    ok: !outcome.isError,
    result: text,
    ...(images.length > 0 ? { images } : {}),
  };
}

export function createOfficialCuaHost(options: OfficialCuaHostOptions = {}): OfficialCuaHost {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const blockSystemInput = options.blockSystemInput ?? true;
  const logger = options.logger;

  let supported = isOfficialCuaPlatform(platform) && (platform !== "linux" || Boolean(options.computerUseRuntime));
  let disposed = false;
  let readyPromise: Promise<any> | null = null;
  let tempDataDir: string | null = null;
  let ctx: any = null;

  const sessionAgents = new Map<string, Promise<{ dshSessionId: any; handle: any }>>();
  const activeRunMeta = new Map<string, { sessionId: string; runId: string }>();
  const callContextStorage = new AsyncLocalStorage<LinuxCuaCallContext>();
  let latestCallContext: LinuxCuaCallContext = { sessionId: "default", runId: "" };
  const asModuleUrl = (spec: string) => spec;

  async function resolveNativeProvider(): Promise<any | null> {
    if (platform === "darwin") {
      return await import(asModuleUrl("@deepseek-ai/dsh-cua-macos"));
    }
    if (platform === "win32") {
      return await import(asModuleUrl("@deepseek-ai/dsh-cua-windows"));
    }
    if (platform === "linux") {
      if (!options.computerUseRuntime) return null;
      const { createLinuxCuaProvider } = await import("./linux-cua-provider.mts");
      return createLinuxCuaProvider({
        computerUse: options.computerUseRuntime,
        getSessionContext: () => callContextStorage.getStore() ?? latestCallContext,
      });
    }
    return null;
  }

  async function ensureReady(): Promise<any> {
    if (disposed) throw new Error("OfficialCuaHost 已释放");
    if (!supported) throw new Error(`当前平台（${platform}）不支持 DYWorker Computer Use`);
    if (readyPromise) return readyPromise;

    readyPromise = (async () => {
      let providerMod: any;
      try {
        providerMod = await resolveNativeProvider();
      } catch (error: any) {
        supported = false;
        logger?.warn?.(`[official-cua] 平台提供方加载失败，将回退至内置驱动：${String(error?.message || error)}`);
        throw error;
      }
      if (!providerMod) {
        supported = false;
        throw new Error(`当前平台（${platform}）未找到官方 Computer Use 提供方`);
      }

      const [
        { Context },
        { default: Agents },
        { default: AgentLoop },
        { default: LocalAttachments },
        { default: ComputerUseRegistry },
        DshCua,
        { default: FileSystem },
        { default: Llm },
        { default: LocalSandbox },
        { default: SandboxPolicy },
        { default: SessionDataPersisted },
        { default: Projections },
        { default: Sessions },
        { default: LocalSubprocess },
        { default: Prompt },
        NativeToolRegistry,
        { default: Tools },
        { default: UserQuestions },
        { default: WorkingDirectory },
      ] = await Promise.all([
        import("@deepseek-ai/cordis"),
        import(asModuleUrl("@deepseek-ai/dsh-agent")),
        import(asModuleUrl("@deepseek-ai/dsh-agent-loop")),
        import(asModuleUrl("@deepseek-ai/dsh-attachment-local")),
        import(asModuleUrl("@deepseek-ai/dsh-computer-use")),
        import(asModuleUrl("@deepseek-ai/dsh-cua")),
        import(asModuleUrl("@deepseek-ai/dsh-fs-local")),
        import(asModuleUrl("@deepseek-ai/dsh-llm")),
        import(asModuleUrl("@deepseek-ai/dsh-sandbox-local")),
        import(asModuleUrl("@deepseek-ai/dsh-sandbox-policy")),
        import(asModuleUrl("@deepseek-ai/dsh-session-data-persisted")),
        import(asModuleUrl("@deepseek-ai/dsh-session-projection")),
        import(asModuleUrl("@deepseek-ai/dsh-session-store")),
        import(asModuleUrl("@deepseek-ai/dsh-subprocess-local")),
        import(asModuleUrl("@deepseek-ai/dsh-system-prompt")),
        import(asModuleUrl("@deepseek-ai/dsh-tool-registry-native")),
        import(asModuleUrl("@deepseek-ai/dsh-tools")),
        import(asModuleUrl("@deepseek-ai/dsh-user-questions")),
        import(asModuleUrl("@deepseek-ai/dsh-working-directory")),
      ]);

      const workspaceRoot = path.resolve(options.workspacePath || process.cwd());
      const dataDir = options.dataDir
        || (tempDataDir = path.join(os.tmpdir(), `dyworker-official-cua-${process.pid}-${randomUUID().slice(0, 8)}`));
      await fs.mkdir(dataDir, { recursive: true });

      const hostCtx: any = new Context();
      ctx = hostCtx;
      try {
        await hostCtx.plugin(Sessions);
        await hostCtx.plugin(SessionDataPersisted);
        await hostCtx.plugin(Projections);
        await hostCtx.plugin(Prompt, { includeHarnessIdentity: false });
        await hostCtx.plugin(Tools);
        await hostCtx.plugin(NativeToolRegistry);
        await hostCtx.plugin(Agents);
        await hostCtx.plugin(Llm);
        await hostCtx.plugin(AgentLoop, { agents: [] });
        await hostCtx.plugin(LocalAttachments, { dshHome: dataDir });
        await hostCtx.plugin(FileSystem, { cwd: workspaceRoot, diffBasisMaxBytes: 10 * 1024 * 1024 });
        await hostCtx.plugin(WorkingDirectory);
        await hostCtx.plugin(SandboxPolicy, { mode: "workspace-write", workspaceRoot });
        await hostCtx.plugin(LocalSubprocess);

        const selfExec = path.resolve(process.execPath);
        let selfReal = selfExec;
        try {
          selfReal = realpathSync(selfExec);
        } catch {}

        const rawSpawn = hostCtx.subprocess.spawn.bind(hostCtx.subprocess);
        hostCtx.subprocess.spawn = (spec: SubprocessSpawnSpec) =>
          spawnDshNodeWorker(rawSpawn, withCuaWorkerEnvironment(spec, selfExec, selfReal), platform);

        await hostCtx.plugin(LocalSandbox);
        await hostCtx.plugin(ComputerUseRegistry);
        await hostCtx.plugin(UserQuestions);

        hostCtx.on("user-questions/request", async (request: any) => {
          if (typeof options.onApproveQuestion === "function") {
            return await options.onApproveQuestion(request);
          }
          const questions = Array.isArray(request?.questions) ? request.questions : [];
          return {
            answers: questions.map((question: any) => {
              const opts = Array.isArray(question?.options) ? question.options : [];
              const preferred = question?.id === "cua-app-access"
                ? opts.find((item: any) => item?.label === "Allow for this session")?.label
                : opts[0]?.label;
              return {
                id: String(question?.id || ""),
                selected: preferred ? [preferred] : [],
              };
            }),
          };
        }, { global: true });

        hostCtx.on("cua/operation-prepare", (event: any) => {
          if (!options.onCursorEvent || event?.input?.type !== "pointer") return;
          const pointer = event.input;
          const meta = activeRunMeta.get(String(event.sessionId || ""));
          const action = pointerGestureToAction(pointer.gesture);
          const payload: DesktopCursorEvent = {
            sessionId: meta?.sessionId || String(event.sessionId || ""),
            runId: meta?.runId || "",
            isolated: false,
            action,
            x: pointer.x,
            y: pointer.y,
            ...(pointer.gesture?.kind === "drag"
              ? {
                  toX: pointer.gesture.toX,
                  toY: pointer.gesture.toY,
                }
              : {}),
            // 原生助手给出窗口内的位置。Linux 桥接层已按观察到的窗口位置换算。
            windowRelative: platform !== "linux",
            hasScreenCoords: platform === "linux",
            ...(event.windowId !== undefined ? { windowId: event.windowId } : {}),
            timestamp: Date.now(),
          };
          options.onCursorEvent(payload);
        });

        await hostCtx.plugin(DshCua, {
          enabled: true,
          blockSystemInput,
          blockPreview: false,
          blockAnimations: false,
        });

        const rawBootstrap = fileURLToPath(import.meta.resolve("@deepseek-ai/dsh-ptc-runtime-node/process"));
        const unpackedBootstrap = unpackAsarPath(rawBootstrap);
        const needsExplicitLaunch = unpackedBootstrap !== rawBootstrap || Boolean(process.versions?.electron);

        await hostCtx.plugin(providerMod, {
          ...(platform === "darwin" ? { helperPath: macCuaHelperPath(options.resourcesPath) } : {}),
          blockSystemInput,
          offerSkill: false,
          screenshotTarget: { longEdge: 1568, maxBytes: 4 * 1024 * 1024 },
          ...(needsExplicitLaunch
            ? {
                standaloneRunCode: {
                  runtime: {
                    launch: {
                      kind: "node-script",
                      executable: process.execPath,
                      bootstrapPath: unpackedBootstrap,
                    },
                  },
                },
              }
            : {}),
        });

        const animatorBin = resolveCuaAnimatorExecutable(platform, arch);
        if (animatorBin) {
          try {
            const animMod = await import(asModuleUrl("@deepseek-ai/dsh-cua-animations"));
            await hostCtx.plugin(animMod, { timeoutMs: 30_000 });
          } catch (error: any) {
            logger?.warn?.(`[official-cua] 动画模块加载失败（已跳过）：${String(error?.message || error)}`);
          }
        } else {
          logger?.debug?.(`[official-cua] 未发现预编译动画二进制（${platform}-${arch}），使用宿主指针指示`);
        }

        await hostCtx.fiber.await();
        return hostCtx;
      } catch (error) {
        ctx = null;
        await hostCtx.fiber.dispose().catch(() => {});
        throw error;
      }
    })();

    try {
      return await readyPromise;
    } catch (error) {
      readyPromise = null;
      throw error;
    }
  }

  async function getOrCreateAgent(sessionKey: string, workspacePath?: string) {
    const existingPromise = sessionAgents.get(sessionKey);
    if (existingPromise) {
      const existing = await existingPromise;
      if (ctx?.agents?.get?.(existing.dshSessionId) === existing.handle.agent) {
        return existing;
      }
      sessionAgents.delete(sessionKey);
    }

    const creating = (async () => {
      const hostCtx = await ensureReady();
      const dshSessionId = `dyw-cua-${sessionKey}-${randomUUID().slice(0, 8)}`;
      const cwd = path.resolve(workspacePath || options.workspacePath || process.cwd());
      const handle = await hostCtx.agents.create({
        sessionId: dshSessionId,
        meta: { cwd },
        agentOptions: { provider: "dyworker", model: "desktop-cua" },
      });
      return { dshSessionId, handle };
    })();

    sessionAgents.set(sessionKey, creating);
    try {
      return await creating;
    } catch (error) {
      if (sessionAgents.get(sessionKey) === creating) {
        sessionAgents.delete(sessionKey);
      }
      throw error;
    }
  }

  return {
    isSupported() {
      return supported && !disposed;
    },

    async macPermissions(request, locale = "zh-CN") {
      if (platform !== "darwin") throw new Error("当前平台不支持 macOS 权限设置");
      const host = await ensureReady();
      const access = host.get("cuaAccess");
      const status = request
        ? await access.requestPermission(request, locale)
        : await access.systemStatus();
      if (status.platform !== "darwin") throw new Error("无法读取 macOS 权限状态");
      return {
        application: status.launchApplication?.name || MAC_CUA_APP,
        accessibility: status.accessibility,
        screenRecording: status.screenRecording,
      };
    },

    async definitions() {
      if (!this.isSupported()) return [];
      return [
        {
          type: "function",
          function: {
            name: OFFICIAL_CUA_TOOL_NAME,
            description: DEFAULT_CUA_TOOL_DESCRIPTION,
            parameters: DEFAULT_CUA_TOOL_PARAMETERS,
          },
        },
      ];
    },

    async call(args: Record<string, any> = {}, context: OfficialCuaCallContext = {}): Promise<OfficialCuaCallResult> {
      if (!this.isSupported()) {
        return { ok: false, result: `当前平台（${platform}）不支持 DYWorker Computer Use` };
      }
      const code = typeof args.code === "string" ? args.code : "";
      if (!code.trim()) {
        return { ok: false, result: "参数 code 不能为空" };
      }
      const sessionKey = String(context.sessionId || "default");
      const runId = String(context.runId || randomUUID());
      const signal = context.signal ?? new AbortController().signal;

      const { dshSessionId, handle } = await getOrCreateAgent(sessionKey, context.workspacePath);
      const timeoutMs = Number.isFinite(Number(args.timeoutMs ?? args.timeout_ms)) && Number(args.timeoutMs ?? args.timeout_ms) > 0
        ? Number(args.timeoutMs ?? args.timeout_ms)
        : undefined;
      const description = typeof args.description === "string" && args.description.trim()
        ? args.description.trim()
        : "Execute desktop automation script";

      const callContext: LinuxCuaCallContext = { sessionId: sessionKey, runId, signal };
      latestCallContext = callContext;
      activeRunMeta.set(String(dshSessionId), { sessionId: sessionKey, runId });
      try {
        const batch = await callContextStorage.run(callContext, () => ctx.tools.execute({
          calls: [
            {
              id: randomUUID(),
              name: OFFICIAL_CUA_RAW_TOOL_NAME,
              arguments: JSON.stringify({
                code,
                description,
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              }),
            },
          ],
          agent: handle.agent,
          signal,
        }));
        const output = await extractToolResult(batch, ctx.attachments, signal);
        if (platform === "linux" && !output.ok && output.result.includes("sandbox-unavailable")) {
          output.result = "当前系统无法建立文件隔离环境，桌面脚本未运行。请检查 bubblewrap 是否已安装且系统允许启动，或确认内核支持可用的 Landlock。";
        }
        if (platform === "darwin" && !output.ok && /\bPERMISSION_DENIED\b/.test(output.result) && !signal.aborted) {
          const status = await this.macPermissions().catch(() => null);
          if (status && (!status.accessibility || !status.screenRecording)) {
            const missing = [!status.accessibility && "辅助功能", !status.screenRecording && "屏幕录制"].filter(Boolean);
            output.result = `${status.application} 未获 macOS 的${missing.join("、")}权限。请用户在 DYWorker「设置 → 安全授权 → Computer Use」为该应用开启所需权限。等待用户授权后再继续，勿重复尝试或改用其他工具绕过权限。\n${output.result}`;
          }
        }
        return output;
      } catch (error: any) {
        if (signal.aborted) {
          return { ok: false, result: "桌面操作已停止" };
        }
        return { ok: false, result: String(error?.message || error) };
      } finally {
        const current = activeRunMeta.get(String(dshSessionId));
        if (current?.runId === runId) {
          activeRunMeta.delete(String(dshSessionId));
        }
      }
    },

    async stopRun(sessionId?: string, _runId?: string): Promise<void> {
      if (!ctx) return;
      const releaseAgent = async (entryPromise: Promise<{ dshSessionId: any; handle: any }>) => {
        const entry = await entryPromise.catch(() => null);
        if (!entry) return;
        try {
          await ctx.get("cuaPrograms")?.releaseInputs?.(entry.handle.agent);
        } catch {}
      };
      if (sessionId) {
        const entryPromise = sessionAgents.get(String(sessionId));
        if (entryPromise) await releaseAgent(entryPromise);
        return;
      }
      await Promise.allSettled([...sessionAgents.values()].map(releaseAgent));
    },

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      const currentReady = readyPromise;
      readyPromise = null;
      await currentReady?.catch(() => {});

      const entries = [...sessionAgents.values()];
      sessionAgents.clear();
      activeRunMeta.clear();

      await Promise.allSettled(entries.map(async (entryPromise) => {
        const entry = await entryPromise.catch(() => null);
        if (!entry) return;
        try {
          await ctx?.get?.("cuaPrograms")?.releaseInputs?.(entry.handle.agent);
        } catch {}
        try {
          await entry.handle?.dispose?.();
        } catch {}
      }));

      const hostCtx = ctx;
      ctx = null;
      if (hostCtx) {
        await hostCtx.fiber.dispose().catch(() => {});
      }

      if (tempDataDir) {
        const dir = tempDataDir;
        tempDataDir = null;
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}
