import { CLI_VERSION } from "./version.mts";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { compactConversation } from "../../../electron/agent.mts";
import { gitDiffStats, gitFileDiff, gitReviewOverview, listGitBranches } from "../../../electron/git.mts";
import { resolveModelContextLimit } from "../../../electron/model-context.ts";
import { restoredConversation } from "../../../electron/session-archive.mts";
import { normalizeApprovalMode } from "../../../electron/settings.mts";
import { EXIT_CODES } from "./args.mts";
import { readClipboardImage } from "./clipboard-image.mts";
import type { HeadlessHost } from "./headless-host.mts";
import { completeSlashCommand, createInputMenuReadline, slashHelpText } from "./input-menu.mts";
import { cliHistoryPath } from "./paths.mts";
import { createColorizer } from "./renderer.mts";
import { executeAgentTurn, resolveOrCreateSession } from "./session-runner.mts";

const MAX_CLI_HISTORY = 500;

type ReplLine = { raw: string; text: string; clipboardImages: string[] };

export function shouldSkipHistoryEntry(line: string): boolean {
  const trimmed = String(line || "").trim();
  if (!trimmed || trimmed === "/") return true;
  if (/^\/(exit|quit)\b/i.test(trimmed)) return true;
  if (/--(api-key|app-secret|token|webhook-secret)\b/i.test(trimmed)) return true;
  if (/\bBearer\s+[A-Za-z0-9._-]{8,}/i.test(trimmed)) return true;
  if (/\bsk-[A-Za-z0-9_-]{16,}/.test(trimmed)) return true;
  return false;
}

export async function loadCliHistory(userDataDir: string, maxEntries = MAX_CLI_HISTORY): Promise<string[]> {
  try {
    const raw = await fs.readFile(cliHistoryPath(userDataDir), "utf8");
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.slice(-Math.max(1, maxEntries));
  } catch {
    return [];
  }
}

export async function appendCliHistory(
  userDataDir: string,
  entry: string,
  currentHistory: string[],
  maxEntries = MAX_CLI_HISTORY,
): Promise<string[]> {
  const normalized = String(entry || "").replace(/\r?\n/g, " ").trim();
  if (shouldSkipHistoryEntry(normalized)) return currentHistory;
  const next = [...currentHistory];
  if (next[next.length - 1] !== normalized) {
    next.push(normalized);
  }
  const bounded = next.slice(-Math.max(1, maxEntries));
  try {
    const filePath = cliHistoryPath(userDataDir);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, `${bounded.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
    await fs.rename(temp, filePath);
    await fs.chmod(filePath, 0o600).catch(() => {});
  } catch {
    // 历史落盘失败不阻断交互主流程
  }
  return bounded;
}

export function resolveEditorCommand(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): { cmd: string; args: string[] } {
  const raw = String(env.VISUAL || env.EDITOR || "").trim();
  if (raw) {
    const tokens = raw.split(/\s+/).filter(Boolean);
    if (tokens.length) {
      return { cmd: tokens[0], args: tokens.slice(1) };
    }
  }
  return { cmd: platform === "win32" ? "notepad" : "vi", args: [] };
}

export function parseImageSlashArgs(raw: string): { imagePath: string; prompt: string } {
  const text = String(raw || "").trim();
  if (!text) return { imagePath: "", prompt: "" };
  const first = text[0];
  if (first === '"' || first === "'") {
    const endIdx = text.indexOf(first, 1);
    if (endIdx > 1) {
      return {
        imagePath: text.slice(1, endIdx),
        prompt: text.slice(endIdx + 1).trim(),
      };
    }
  }
  let imagePath = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      imagePath += text[i + 1];
      i += 2;
      continue;
    }
    if (/\s/.test(ch)) break;
    imagePath += ch;
    i += 1;
  }
  return {
    imagePath,
    prompt: text.slice(i).trim(),
  };
}

export function rewindSessionMessages(
  messages: any[],
  turns = 1,
): { nextMessages: any[]; removedTurns: number; removedMessages: number } {
  const list = Array.isArray(messages) ? [...messages] : [];
  const targetTurns = Math.max(0, Math.floor(turns));
  let removedTurns = 0;
  for (let t = 0; t < targetTurns; t += 1) {
    let lastUserIdx = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i]?.role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx < 0) break;
    list.splice(lastUserIdx);
    removedTurns += 1;
  }
  return {
    nextMessages: list,
    removedTurns,
    removedMessages: (Array.isArray(messages) ? messages.length : 0) - list.length,
  };
}

export function attachEscAbortListener(
  stdin: NodeJS.ReadableStream,
  onInterrupt: (key: "esc" | "ctrl-c") => void,
) {
  const input: any = stdin;
  const supported = Boolean(input?.isTTY && typeof input?.setRawMode === "function");
  if (!supported) {
    return { pause: () => {}, resume: () => {}, dispose: () => {} };
  }

  let active = false;
  let prevRaw = Boolean(input.isRaw);
  const onData = (chunk: Buffer | string) => {
    const isCtrlC = Buffer.isBuffer(chunk) ? chunk.includes(0x03) : chunk.includes("\x03");
    if (isCtrlC) {
      onInterrupt("ctrl-c");
      return;
    }
    const isSingleEsc = Buffer.isBuffer(chunk)
      ? chunk.length === 1 && chunk[0] === 0x1b
      : chunk === "\x1b";
    if (isSingleEsc) {
      onInterrupt("esc");
    }
  };

  const resume = () => {
    if (active) return;
    active = true;
    prevRaw = Boolean(input.isRaw);
    try {
      input.setRawMode(true);
    } catch {}
    input.resume?.();
    input.on("data", onData);
  };

  const pause = () => {
    if (!active) return;
    active = false;
    input.off("data", onData);
    try {
      input.setRawMode(prevRaw);
    } catch {}
  };

  const dispose = () => {
    pause();
  };

  resume();
  return { pause, resume, dispose };
}

export async function compactSessionWithModel(options: {
  host: HeadlessHost;
  session: any;
  fetchImpl?: typeof fetch;
}): Promise<{ compacted: boolean; summary?: string; session: any; message: string }> {
  const prior = restoredConversation(options.session.messages || []);
  if (prior.length < 4) {
    return { compacted: false, session: options.session, message: "当前对话较短，无需压缩。" };
  }
  const settings = options.host.runtimeConfig.settings;
  if (!settings?.endpoint || !settings?.model) {
    return { compacted: false, session: options.session, message: "未配置模型，无法生成语义压缩摘要。" };
  }

  const workMessages: any[] = [{ role: "system", content: "DYWorker 会话历史" }, ...prior];
  let summary = "";
  const ok = await compactConversation({
    messages: workMessages,
    settings,
    fetchImpl: options.fetchImpl || fetch,
    signal: new AbortController().signal,
    keepRecent: Math.min(4, Math.max(1, prior.length - 2)),
    contextLimit: 100,
    onSummary: (text: string) => {
      summary = text;
    },
  });

  if (!ok) {
    return { compacted: false, session: options.session, message: "当前历史轮次暂不需要摘要压缩，已保持原样。" };
  }

  const nextMessages = workMessages
    .slice(1)
    .map((m: any, idx: number) => ({
      id: `compact-${Date.now()}-${idx}`,
      role: m.role,
      content: m.content,
      createdAt: new Date().toISOString(),
    }));
  const updated = {
    ...options.session,
    workingContext: [options.session.workingContext, summary ? `[上下文摘要]\n${summary}` : ""].filter(Boolean).join("\n\n"),
    messages: nextMessages,
    updatedAt: new Date().toISOString(),
  };
  await options.host.ctx.sessions.replace(updated);
  await options.host.ctx.sessions.flush();
  return {
    compacted: true,
    summary,
    session: updated,
    message: `已完成语义压缩（压缩前 ${prior.length} 条 → 压缩后 ${nextMessages.length} 条）。`,
  };
}

export interface ReplOptions {
  host: HeadlessHost;
  workspacePath: string;
  initialSession: any;
  approvalMode?: string;
  reasoningEffort?: string;
  runtime?: "native" | "dsh";
  skillName?: string;
  maxTurns?: number;
  addDirs?: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  color: boolean;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  fetchImpl?: typeof fetch;
  readClipboardImage?: () => Promise<string | null>;
  openEditor?: (initialText: string) => Promise<string | null>;
}

export async function runRepl(options: ReplOptions): Promise<number> {
  const stdin = options.stdin || process.stdin;
  const stdout = options.stdout || process.stdout;
  const stderr = options.stderr || process.stderr;
  const c = createColorizer(options.color);
  const isTTY = Boolean((stdin as any).isTTY && (stdout as any).isTTY);
  const supportsInputMenu = isTTY && process.env.TERM !== "dumb";

  let session = options.initialSession;
  let currentModel = options.host.runtimeConfig.settings.model || "";
  let currentMode = options.approvalMode || options.host.runtimeConfig.settings.approvalMode || "reviewer";
  let currentEffort = options.reasoningEffort || options.host.runtimeConfig.settings.reasoningEffort || "";
  let currentRuntime: "native" | "dsh" = options.runtime || options.host.runtimeConfig.runtime || "native";
  let activeTurnController: AbortController | null = null;
  let lastIdleSigintAt = 0;
  let historyLines = await loadCliHistory(options.host.userDataDir);
  const sessionStats = {
    turns: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    lastTotalTokens: 0,
    totalDurationMs: 0,
  };
  const resetSessionStats = () => {
    sessionStats.turns = 0;
    sessionStats.promptTokens = 0;
    sessionStats.completionTokens = 0;
    sessionStats.totalTokens = 0;
    sessionStats.lastTotalTokens = 0;
    sessionStats.totalDurationMs = 0;
  };

  const printBanner = () => {
    stdout.write(`\n${c.bold("DYWorker CLI (dyw)")} ${c.dim(`v${CLI_VERSION}`)}\n`);
    stdout.write(`${c.dim("工作区：")}${path.resolve(options.workspacePath)}\n`);
    stdout.write(
      `${c.dim("模型：")}${currentModel || "未配置"}${currentEffort ? ` (${currentEffort})` : ""}  ${c.dim("审批：")}${currentMode}  ${c.dim("引擎：")}${currentRuntime}  ${c.dim("会话：")}${session.id}\n`,
    );
    const slashHint = supportsInputMenu ? "输入 / 选命令，输入 @ 引用会话、文件或目录（↑↓ 选择、Tab 补全）" : "输入 / 或 /help 后回车查看命令";
    const multilineHint = supportsInputMenu ? "可直接粘贴多行，Ctrl+V 或 Alt+V 粘贴图片，回车发送" : "行尾 \\ 或 \"\"\" 支持多行";
    stdout.write(`${c.dim(`输入任务直接对话，${slashHint}，${multilineHint}，Esc 或 Ctrl+C 中断当前轮次。`)}\n\n`);
  };

  printBanner();

  const queuedLines: ReplLine[] = [];
  let activePromptResolver: ((line: ReplLine | null) => void) | null = null;
  let allowSlashMenu = false;
  let rlEnded = false;
  let suppressClose = false;
  let exitRequested = false;

  const onSigint = () => {
    if (activeTurnController) {
      stderr.write(`\n${c.yellow("[中断]")} 正在停止当前任务轮次（会话已保留）…\n`);
      activeTurnController.abort(new Error("用户中断"));
      return;
    }
    const now = Date.now();
    if (now - lastIdleSigintAt < 2000) {
      exitRequested = true;
      stdout.write("\n已退出。\n");
      rl.close();
    } else {
      lastIdleSigintAt = now;
      stdout.write(`\n${c.dim("再按一次 Ctrl+C 或输入 /exit 退出。")}\n`);
    }
  };

  const attachRlHandlers = (
    target: readline.Interface,
    readDraft: (raw: string) => ReplLine = (raw) => ({ raw, text: raw, clipboardImages: [] }),
  ) => {
    target.on("SIGINT", onSigint);
    target.on("line", (raw: string) => {
      const line = readDraft(raw);
      if (activePromptResolver) {
        const resolve = activePromptResolver;
        activePromptResolver = null;
        resolve(line);
      } else {
        queuedLines.push(line);
      }
    });
    target.on("close", () => {
      if (suppressClose) return;
      rlEnded = true;
      if (activePromptResolver) {
        const resolve = activePromptResolver;
        activePromptResolver = null;
        resolve(null);
      }
    });
  };

  const createRl = () => {
    rlEnded = false;
    const lineOptions = {
      escapeCodeTimeout: 50,
      completer: completeSlashCommand,
      history: [...historyLines].reverse(),
      historySize: MAX_CLI_HISTORY,
    };
    const inputMenu = supportsInputMenu
      ? createInputMenuReadline(stdin, stdout, lineOptions, {
        promptKind: () => activePromptResolver ? (allowSlashMenu ? "main" : "continuation") : null,
        workspacePath: options.workspacePath,
        readClipboardImage: options.readClipboardImage || readClipboardImage,
        readSessions: async () => {
          const root = path.resolve(options.workspacePath);
          const sessions = await options.host.ctx.sessions.loadAll();
          return sessions.filter((entry: any) => entry?.id && entry.messages?.length)
            .sort((a: any, b: any) => {
              const local = (entry: any) => entry.workspacePath && path.resolve(entry.workspacePath) === root ? 1 : 0;
              return local(b) - local(a) || String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
            })
            .map((entry: any) => ({ id: String(entry.id), title: String(entry.title || "") }));
        },
      })
      : null;
    const instance = inputMenu?.rl ?? readline.createInterface({ ...lineOptions, input: stdin, output: stdout, terminal: isTTY });
    attachRlHandlers(instance, inputMenu?.readDraft);
    return instance;
  };

  let rl = createRl();

  const recreateRl = () => {
    suppressClose = false;
    rl = createRl();
  };

  const closeRlTemporarily = () => {
    suppressClose = true;
    rl.close();
  };

  const askLine = (promptText: string, slashMenu = false): Promise<ReplLine | null> => {
    if (queuedLines.length > 0) {
      return Promise.resolve(queuedLines.shift()!);
    }
    if (rlEnded) {
      return Promise.resolve(null);
    }
    return new Promise<ReplLine | null>((resolve) => {
      allowSlashMenu = slashMenu;
      activePromptResolver = resolve;
      rl.setPrompt(promptText);
      rl.prompt();
    });
  };

  const defaultOpenEditor = async (initialText: string): Promise<string | null> => {
    if (!isTTY) {
      throw new Error("非交互终端不支持调用外置编辑器，请直接输入或使用 -p");
    }
    const { cmd, args } = resolveEditorCommand(process.env, process.platform);
    const tmpFile = path.join(os.tmpdir(), `dyw-edit-${process.pid}-${Date.now()}.md`);
    await fs.writeFile(tmpFile, initialText, "utf8");
    closeRlTemporarily();
    try {
      const res = spawnSync(cmd, [...args, tmpFile], { stdio: "inherit" });
      if (res.error) {
        throw new Error(`无法启动编辑器「${cmd}」：${res.error.message}`);
      }
      if (res.status !== 0) {
        return null;
      }
      return await fs.readFile(tmpFile, "utf8");
    } finally {
      await fs.rm(tmpFile, { force: true }).catch(() => {});
      recreateRl();
    }
  };

  const readLogicalInput = async (): Promise<ReplLine | null> => {
    const firstLine = await askLine(`${c.cyan("dyw>")} `, true);
    if (!firstLine) return null;
    const fenced = firstLine.raw.trim() === '"""';
    if (!fenced && !firstLine.raw.endsWith("\\")) return firstLine;

    const withoutTrailingBackslash = (line: ReplLine) => ({ ...line, raw: line.raw.slice(0, -1), text: line.text.slice(0, -1) });
    const lines = fenced ? [] : [withoutTrailingBackslash(firstLine)];
    while (true) {
      const line = await askLine(`${c.dim("...>")} `);
      if (!line || (fenced && line.raw.trim() === '"""')) break;
      const continued = !fenced && line.raw.endsWith("\\");
      lines.push(continued ? withoutTrailingBackslash(line) : line);
      if (!fenced && !continued) break;
    }
    return {
      raw: lines.map(({ raw }) => raw).join("\n"),
      text: lines.map(({ text }) => text).join("\n"),
      clipboardImages: lines.flatMap(({ clipboardImages }) => clipboardImages),
    };
  };

  async function runUserPrompt(promptText: string, turnOpts: { goalMode?: boolean; images?: string[]; clipboardImages?: string[] } = {}) {
    activeTurnController = new AbortController();
    let pausedRlForApproval = false;
    let closedRlForTurn = false;
    let escTriggeredAt = 0;
    if (isTTY) {
      closeRlTemporarily();
      closedRlForTurn = true;
    }
    const escGuard = attachEscAbortListener(stdin, (key) => {
      if (key === "esc") escTriggeredAt = Date.now();
      if (activeTurnController && !activeTurnController.signal.aborted) {
        const tag = key === "ctrl-c" ? "[Ctrl+C 中断]" : "[Esc 中断]";
        const reason = key === "ctrl-c" ? "用户中断" : "用户按 Esc 中断";
        stderr.write(`\n${c.yellow(tag)} 正在停止当前任务轮次（会话已保留）…\n`);
        activeTurnController.abort(new Error(reason));
      }
    });
    const startedAt = Date.now();
    try {
      const outcome = await executeAgentTurn({
        host: options.host,
        workspacePath: options.workspacePath,
        session,
        prompt: promptText,
        skillName: options.skillName,
        images: turnOpts.images,
        clipboardImages: turnOpts.clipboardImages,
        approvalMode: currentMode,
        reasoningEffort: currentEffort,
        runtime: currentRuntime,
        goal: Boolean(turnOpts.goalMode),
        maxTurns: options.maxTurns,
        addDirs: options.addDirs,
        allowedTools: options.allowedTools,
        disallowedTools: options.disallowedTools,
        outputFormat: "text",
        color: options.color,
        nonInteractive: false,
        isTTY,
        stdin,
        stdout,
        stderr,
        fetchImpl: options.fetchImpl,
        signal: activeTurnController.signal,
        beforePrompt: () => {
          escGuard.pause();
          if (!closedRlForTurn) {
            pausedRlForApproval = true;
            closeRlTemporarily();
          }
        },
        afterPrompt: () => {
          if (pausedRlForApproval) {
            pausedRlForApproval = false;
            recreateRl();
            if (isTTY) rl.pause();
          }
          escGuard.resume();
        },
      });
      session = outcome.session;
      sessionStats.turns += 1;
      sessionStats.promptTokens += Number(outcome.usage?.prompt) || 0;
      sessionStats.completionTokens += Number(outcome.usage?.completion) || 0;
      const turnTotal = Number(outcome.usage?.total) || 0;
      sessionStats.totalTokens += turnTotal;
      if (turnTotal > 0) sessionStats.lastTotalTokens = turnTotal;
      sessionStats.totalDurationMs += Date.now() - startedAt;
    } catch (error: any) {
      stderr.write(`${c.red("错误：")}${error instanceof Error ? error.message : String(error)}\n`);
    } finally {
      escGuard.dispose();
      activeTurnController = null;
      if (escTriggeredAt > 0) {
        const remain = 65 - (Date.now() - escTriggeredAt);
        if (remain > 0) {
          await new Promise((r) => setTimeout(r, remain));
        }
      }
      if (closedRlForTurn || pausedRlForApproval) {
        recreateRl();
      }
    }
  }

  async function handleSlashCommand(raw: string, clipboardImages: string[]): Promise<"continue" | "exit"> {
    const parts = raw.trim().split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const argRest = raw.trim().slice(parts[0].length).trim();

    switch (cmd) {
      case "/":
      case "/help":
        stdout.write(slashHelpText());
        return "continue";

      case "/exit":
      case "/quit":
        return "exit";

      case "/model":
        if (!argRest) {
          stdout.write(`当前模型：${currentModel || "未配置"}\n`);
        } else {
          currentModel = argRest;
          options.host.runtimeConfig.settings.model = argRest;
          stdout.write(`已切换当前会话模型为：${currentModel}\n`);
        }
        return "continue";

      case "/mode":
        if (!argRest) {
          stdout.write(`当前审批模式：${currentMode}\n`);
        } else {
          currentMode = normalizeApprovalMode(argRest);
          stdout.write(`已切换审批模式为：${currentMode}\n`);
        }
        return "continue";

      case "/effort":
        if (!argRest) {
          stdout.write(`当前推理强度：${currentEffort || "默认"}\n`);
        } else if (!["low", "medium", "high"].includes(argRest.toLowerCase())) {
          stdout.write("可选推理强度：low | medium | high\n");
        } else {
          currentEffort = argRest.toLowerCase();
          options.host.runtimeConfig.settings.reasoningEffort = currentEffort;
          stdout.write(`已切换推理强度为：${currentEffort}\n`);
        }
        return "continue";

      case "/goal":
        if (!argRest) {
          stdout.write("用法：/goal <需要持续推进并验收的目标>\n");
          return "continue";
        }
        await runUserPrompt(argRest, { goalMode: true, clipboardImages });
        return "continue";

      case "/edit": {
        const edited = await (options.openEditor ? options.openEditor(argRest) : defaultOpenEditor(argRest));
        const text = String(edited || "").trim();
        if (!text) {
          stdout.write("未输入内容，已取消发送。\n");
          return "continue";
        }
        stdout.write(`${c.dim(`已从编辑器读取 ${text.length} 字符，正在发送…`)}\n`);
        await runUserPrompt(text, { clipboardImages });
        return "continue";
      }

      case "/image": {
        const { imagePath, prompt } = parseImageSlashArgs(argRest);
        if (!imagePath) {
          stdout.write("用法：/image <图片路径> [附加提示词]\n");
          return "continue";
        }
        const resolvedImg = path.isAbsolute(imagePath)
          ? imagePath
          : path.resolve(options.workspacePath, imagePath);
        if (!existsSync(resolvedImg)) {
          stderr.write(`${c.red("错误：")}找不到图片文件：${imagePath}\n`);
          return "continue";
        }
        await runUserPrompt(prompt || "请分析附带的图片内容。", { images: [resolvedImg], clipboardImages });
        return "continue";
      }

      case "/cost": {
        const settings = options.host.runtimeConfig.settings;
        const limit = resolveModelContextLimit({
          model: currentModel || settings?.model,
          endpoint: settings?.endpoint,
          overrides: settings?.contextLimitOverrides,
        });
        const pct = limit > 0 && sessionStats.lastTotalTokens > 0
          ? `${((sessionStats.lastTotalTokens / limit) * 100).toFixed(1)}% (${sessionStats.lastTotalTokens} / ${limit})`
          : `未知（上下文上限 ${limit}）`;
        stdout.write(
          [
            `会话累计统计（${session.id}）：`,
            `  对话轮数：${sessionStats.turns} 轮（累计耗时 ${(sessionStats.totalDurationMs / 1000).toFixed(1)}s）`,
            `  输入 Token：${sessionStats.promptTokens} · 输出 Token：${sessionStats.completionTokens} · 合计：${sessionStats.totalTokens}`,
            `  最近上下文占用：${pct}`,
            "",
          ].join("\n"),
        );
        return "continue";
      }

      case "/review": {
        const overview = await gitReviewOverview(options.workspacePath, "HEAD");
        if (!overview.isRepo) {
          stdout.write("当前工作区不是 Git 仓库，无法自动读取 Diff。\n");
          return "continue";
        }
        if (!overview.files.length) {
          stdout.write("当前工作区相对 HEAD 没有未提交变更。\n");
          return "continue";
        }
        const summaryLines = overview.files
          .slice(0, 30)
          .map((f: any) => `- [${f.status}] ${f.path} (+${f.added}/-${f.removed})`);
        const diffSections: string[] = [];
        let budget = 16000;
        for (const f of overview.files.filter((x: any) => x.status !== "D").slice(0, 5)) {
          if (budget <= 0) break;
          const res = await gitFileDiff(options.workspacePath, "HEAD", f.path, f.status === "U");
          if (res?.ok && !res.binary && res.diff) {
            const snippet = res.diff.slice(0, budget);
            diffSections.push(`### ${f.path}\n\`\`\`diff\n${snippet}\n\`\`\``);
            budget -= snippet.length;
          }
        }
        const reviewPrompt = [
          `请对当前工作区 Git 变更进行全面审查（分支 ${overview.current}，共 ${overview.files.length} 个变更文件，+${overview.totals.added}/-${overview.totals.removed}）：`,
          argRest ? `重点关注：${argRest}` : "重点检查：逻辑错误、安全隐患、边界条件、回归风险与可维护性。",
          "",
          "变更文件列表：",
          ...summaryLines,
          ...(diffSections.length ? ["", "关键 Diff：", ...diffSections] : []),
        ].join("\n");
        await runUserPrompt(reviewPrompt, { clipboardImages });
        return "continue";
      }

      case "/rewind": {
        const turns = argRest ? Number(argRest) : 1;
        if (!Number.isInteger(turns) || turns <= 0) {
          stdout.write("用法：/rewind [回退轮数，正整数，默认 1]\n");
          return "continue";
        }
        const { nextMessages, removedTurns, removedMessages } = rewindSessionMessages(session.messages || [], turns);
        if (removedTurns === 0) {
          stdout.write("当前会话暂无可回退的对话记录。\n");
          return "continue";
        }
        session = {
          ...session,
          messages: nextMessages,
          ...(nextMessages.length === 0 ? { workingContext: "" } : {}),
          updatedAt: new Date().toISOString(),
        };
        await options.host.ctx.sessions.replace(session);
        await options.host.ctx.sessions.flush();
        stdout.write(`已回退最近 ${removedTurns} 轮对话（移除 ${removedMessages} 条消息，当前剩余 ${nextMessages.length} 条）。\n`);
        return "continue";
      }

      case "/skills": {
        const skills = await options.host.ctx.skills.read(options.workspacePath);
        const enabled = skills.filter((s: any) => s.enabled !== false);
        stdout.write(`共 ${enabled.length} 个启用技能：\n`);
        for (const s of enabled.slice(0, 30)) {
          stdout.write(`  - ${c.bold(s.name)} (${s.id})${s.description ? `：${s.description}` : ""}\n`);
        }
        return "continue";
      }

      case "/memory": {
        if (!argRest) {
          const items = await options.host.ctx.memory.knowledgeRows({ allWorkspaces: true });
          stdout.write(`共 ${items.length} 条长期记忆（显示最近 10 条）：\n`);
          for (const item of items.slice(-10)) {
            stdout.write(`  - [${item.scope || "global"}/${item.category || "fact"}] ${item.content}\n`);
          }
          return "continue";
        }
        if (argRest.startsWith("add ")) {
          const text = argRest.slice(4).trim();
          if (!text) {
            stdout.write("用法：/memory add <记忆内容>\n");
            return "continue";
          }
          await options.host.ctx.memory.append(
            { category: "fact", scope: "workspace", content: text },
            options.workspacePath,
            session.id,
          );
          stdout.write("已写入工作区长期记忆。\n");
          return "continue";
        }
        if (argRest.startsWith("search ")) {
          const needle = argRest.slice(7).trim().toLowerCase();
          const items = await options.host.ctx.memory.knowledgeRows({ allWorkspaces: true });
          const hits = items.filter((m: any) => String(m?.content || "").toLowerCase().includes(needle));
          stdout.write(`命中 ${hits.length} 条：\n`);
          for (const item of hits.slice(0, 20)) {
            stdout.write(`  - [${item.scope || "global"}] ${item.content}\n`);
          }
          return "continue";
        }
        stdout.write("用法：/memory [add <文本> | search <关键词>]\n");
        return "continue";
      }

      case "/compact": {
        const res = await compactSessionWithModel({
          host: options.host,
          session,
          fetchImpl: options.fetchImpl,
        });
        session = res.session;
        stdout.write(`${res.message}\n`);
        return "continue";
      }

      case "/resume": {
        if (!argRest) {
          const all = await options.host.ctx.sessions.loadAll();
          const sorted = [...(Array.isArray(all) ? all : [])]
            .sort((a: any, b: any) => String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || "")))
            .slice(0, 10);
          stdout.write("最近会话（输入 /resume <id> 切换）：\n");
          for (const s of sorted) {
            stdout.write(`  - ${s.id}  [${s.updatedAt || ""}]  ${s.title || "未命名"}\n`);
          }
          return "continue";
        }
        const resolved = await resolveOrCreateSession(options.host.ctx, options.workspacePath, {
          resumeId: argRest,
          settings: options.host.runtimeConfig.settings,
        });
        session = resolved.session;
        resetSessionStats();
        stdout.write(`已切换到会话 ${session.id}（${session.title || "未命名"}，${session.messages?.length || 0} 条消息）。\n`);
        return "continue";
      }

      case "/diff": {
        const [branches, stats, overview] = await Promise.all([
          listGitBranches(options.workspacePath),
          gitDiffStats(options.workspacePath),
          gitReviewOverview(options.workspacePath).catch(() => null),
        ]);
        if (!branches.isRepo) {
          stdout.write("当前工作区不是 Git 仓库。\n");
          return "continue";
        }
        stdout.write(
          `分支：${branches.current} · 变更文件：${stats.files}（+${stats.added}/-${stats.removed}）· 未跟踪：${stats.untracked}\n`,
        );
        if (overview && Array.isArray((overview as any).files) && (overview as any).files.length) {
          for (const f of (overview as any).files.slice(0, 20)) {
            stdout.write(`  ${f.status || "M"}  ${f.path}\n`);
          }
        }
        return "continue";
      }

      case "/status": {
        const cu = options.host.computerUse;
        const cuStatus = cu?.active
          ? `已启用（已就绪，来源 ${cu.source}）`
          : cu?.enabled
            ? "已启用（未检测到 @trycua/cua-driver 运行组件）"
            : cu?.available
              ? "可用未启用（可通过 --computer-use 或 config set computerUse true 开启）"
              : "未安装";
        stdout.write(
          [
            `工作区：${path.resolve(options.workspacePath)}`,
            `数据目录：${options.host.userDataDir}`,
            `会话 ID：${session.id}（消息数：${session.messages?.length || 0}）`,
            `模型：${currentModel || "未配置"}${currentEffort ? ` (${currentEffort})` : ""}（端点：${options.host.runtimeConfig.settings.endpoint || "未配置"}）`,
            `审批模式：${currentMode} · 引擎：${currentRuntime}`,
            `本机操作：${cuStatus}`,
            "",
          ].join("\n"),
        );
        return "continue";
      }

      case "/clear": {
        const now = new Date().toISOString();
        session = {
          id: crypto.randomUUID(),
          title: "CLI 任务",
          workspacePath: path.resolve(options.workspacePath),
          runtime: currentRuntime === "dsh" ? "dsh" : "dyworker",
          createdAt: now,
          updatedAt: now,
          messages: [],
        };
        resetSessionStats();
        stdout.write(`已开启新会话：${session.id}\n`);
        return "continue";
      }

      default:
        stdout.write(`未知斜杠命令：${cmd}（输入 /help 查看全部命令）\n`);
        return "continue";
    }
  }

  try {
    while (!exitRequested) {
      const input = await readLogicalInput();
      if (input === null) break;
      const trimmed = input.text.trim();
      if (!trimmed) continue;

      const hasPaste = input.raw !== input.text;
      if (!hasPaste && !input.clipboardImages.length) {
        historyLines = await appendCliHistory(options.host.userDataDir, trimmed, historyLines);
      }

      if (input.raw.trimStart().startsWith("/")) {
        try {
          const action = await handleSlashCommand(trimmed, input.clipboardImages);
          if (action === "exit") break;
        } catch (error: any) {
          stderr.write(`${c.red("错误：")}${error instanceof Error ? error.message : String(error)}\n`);
        }
        continue;
      }

      const prompt = input.clipboardImages.length && !trimmed.replace(/\[图片 #\d+\]/g, "").trim()
        ? `请查看附带的图片。\n${trimmed}`
        : hasPaste ? input.text : trimmed;
      await runUserPrompt(prompt, { clipboardImages: input.clipboardImages });
    }
  } finally {
    rl.close();
  }

  return EXIT_CODES.OK;
}
