import type { OutputFormat } from "./args.mts";
import { stripTaskFailureNote } from "../../../electron/task-result.mts";

export interface CliRendererOptions {
  format: OutputFormat;
  color: boolean;
  isTTY?: boolean;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  sessionId?: string;
}

export interface RunUsageSummary {
  prompt: number;
  completion: number;
  total: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  cacheHitRate?: number;
  apiCalls?: number;
  estimatedCalls?: number;
  lastContext?: {
    used: number;
    completion: number;
    total: number;
    estimated?: boolean;
  };
}

export interface RunSummaryPayload {
  ok: boolean;
  status: string;
  sessionId: string;
  finalText: string;
  changes: any[];
  usage: RunUsageSummary;
  error?: string;
  approvalDenied?: boolean;
  durationMs: number;
}

export function createColorizer(enabled: boolean) {
  const wrap = (code: string, text: string) => (enabled ? `\x1b[${code}m${text}\x1b[0m` : text);
  return {
    dim: (t: string) => wrap("2", t),
    bold: (t: string) => wrap("1", t),
    cyan: (t: string) => wrap("36", t),
    green: (t: string) => wrap("32", t),
    yellow: (t: string) => wrap("33", t),
    red: (t: string) => wrap("31", t),
  };
}

function readOptionalMetric(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return num;
}

export function formatUnifiedDiff(diff: string, colorEnabled: boolean): string {
  const c = createColorizer(colorEnabled);
  return String(diff || "")
    .split("\n")
    .map((line) => {
      if (line.startsWith("+") && !line.startsWith("+++")) return c.green(line);
      if (line.startsWith("-") && !line.startsWith("---")) return c.red(line);
      if (line.startsWith("@@")) return c.cyan(line);
      return c.dim(line);
    })
    .join("\n");
}

export function formatMarkdownTerminal(text: string, colorEnabled: boolean): string {
  if (!colorEnabled) return text;
  const c = createColorizer(true);
  let inFence = false;
  return String(text || "")
    .split("\n")
    .map((line) => {
      if (line.trim().startsWith("```")) {
        inFence = !inFence;
        return c.dim(line);
      }
      if (inFence) return c.cyan(line);
      if (/^#{1,6}\s/.test(line)) return c.bold(c.cyan(line));
      return line;
    })
    .join("\n");
}

export function createCliRenderer(options: CliRendererOptions) {
  const stdout = options.stdout || process.stdout;
  const stderr = options.stderr || process.stderr;
  const colorEnabled = options.color && options.format === "text";
  const c = createColorizer(colorEnabled);
  const terminal = stderr as NodeJS.WriteStream;
  const enableSpinner = Boolean(
    options.format === "text"
      && terminal.isTTY && options.isTTY !== false
      && process.env.TERM !== "dumb"
      && colorEnabled,
  );
  let printedAssistantLength = 0;
  let lastStreamedText = "";
  let startedNewLineForText = false;
  let lastReasoningPrinted = false;
  let lastChanges: any[] = [];
  let cumulativeUsage: {
    prompt: number;
    completion: number;
    total: number;
    cacheRead?: number;
    cacheWrite?: number;
    reasoning?: number;
    apiCalls: number;
    estimatedCalls: number;
  } = {
    prompt: 0,
    completion: 0,
    total: 0,
    apiCalls: 0,
    estimatedCalls: 0,
  };
  let lastContext: RunUsageSummary["lastContext"];
  const activityTitles = new Map<string, string>();

  const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let spinnerTimer: ReturnType<typeof setInterval> | null = null;
  let spinnerFrame = 0;
  // 状态行只用固定文案。命令和 heredoc 可以多行或很长，不得进入循环重绘。
  const spinnerLabels = { thinking: "模型推理中…", reasoning: "正在思考…", running: "执行中…" } as const;
  let spinnerState: keyof typeof spinnerLabels = "running";
  let spinnerPainted = false;

  function clearSpinnerLine() {
    if (!spinnerPainted) return;
    stderr.write("\r\x1b[K");
    spinnerPainted = false;
  }

  function startSpinner(state: keyof typeof spinnerLabels) {
    if (!enableSpinner) return;
    spinnerState = state;
    if (spinnerTimer) return;
    spinnerTimer = setInterval(() => {
      const columns = terminal.columns;
      if (!Number.isInteger(columns) || columns < 2) {
        clearSpinnerLine();
        return;
      }
      const frame = spinnerFrames[spinnerFrame % spinnerFrames.length];
      spinnerFrame += 1;
      // 中文字符与省略号按最多两列估算，并留一列避免触发终端自动换行。
      const label = spinnerLabels[spinnerState];
      const content = columns > 2 + label.length * 2
        ? `${c.cyan(frame)} ${c.dim(label)}`
        : c.cyan(columns === 2 ? "." : frame);
      stderr.write(`\r\x1b[K${content}`);
      spinnerPainted = true;
    }, 90);
    spinnerTimer.unref?.();
  }

  function stopSpinner() {
    if (spinnerTimer) {
      clearInterval(spinnerTimer);
      spinnerTimer = null;
    }
    clearSpinnerLine();
  }

  function writeStreamJson(obj: Record<string, any>) {
    stdout.write(`${JSON.stringify(obj)}\n`);
  }

  function resetTurnStreamState() {
    printedAssistantLength = 0;
    lastStreamedText = "";
    startedNewLineForText = false;
    lastReasoningPrinted = false;
  }

  function handleEvent(event: any) {
    if (!event || typeof event !== "object") return;

    if (event.type === "token-usage") {
      const prompt = Math.max(0, Number(event.prompt) || 0);
      const completion = Math.max(0, Number(event.completion) || 0);
      const total = Math.max(0, Number(event.total) || prompt + completion);
      const cacheRead = readOptionalMetric(event.cacheRead);
      const cacheWrite = readOptionalMetric(event.cacheWrite);
      const reasoning = readOptionalMetric(event.reasoning);
      const estimated = Boolean(event.estimated);

      cumulativeUsage.prompt += prompt;
      cumulativeUsage.completion += completion;
      cumulativeUsage.total += total;
      cumulativeUsage.apiCalls += 1;
      if (estimated) cumulativeUsage.estimatedCalls += 1;
      if (cacheRead !== undefined) cumulativeUsage.cacheRead = (cumulativeUsage.cacheRead ?? 0) + cacheRead;
      if (cacheWrite !== undefined) cumulativeUsage.cacheWrite = (cumulativeUsage.cacheWrite ?? 0) + cacheWrite;
      if (reasoning !== undefined) cumulativeUsage.reasoning = (cumulativeUsage.reasoning ?? 0) + reasoning;

      if (options.format === "stream-json") {
        writeStreamJson({
          type: "usage",
          prompt,
          completion,
          total,
          ...(cacheRead !== undefined ? { cacheRead } : {}),
          ...(cacheWrite !== undefined ? { cacheWrite } : {}),
          ...(reasoning !== undefined ? { reasoning } : {}),
          ...(estimated ? { estimated: true } : {}),
          model: event.model || "",
        });
      }
      return;
    }

    if (event.type === "context-usage") {
      const used = Math.max(0, Number(event.used ?? event.prompt) || 0);
      const completion = Math.max(0, Number(event.completion) || 0);
      const total = Math.max(0, Number(event.total) || used + completion);
      lastContext = {
        used,
        completion,
        total,
        ...(event.estimated !== undefined ? { estimated: Boolean(event.estimated) } : {}),
      };
      return;
    }

    if (event.type === "file-change" && Array.isArray(event.changes)) {
      lastChanges = event.changes;
      if (options.format === "stream-json") {
        writeStreamJson({ type: "file-change", changes: event.changes });
      }
      return;
    }

    if (event.type === "assistant-reasoning") {
      const text = String(event.text || "");
      if (options.format === "stream-json") {
        if (text) writeStreamJson({ type: "reasoning", text });
        return;
      }
      if (options.format === "text" && text && !lastReasoningPrinted && !startedNewLineForText) {
        lastReasoningPrinted = true;
        if (enableSpinner) startSpinner("reasoning");
        else stderr.write(`${c.dim("… 正在思考")}\n`);
      }
      return;
    }

    if (event.type === "assistant-text") {
      const full = String(event.text || "");
      if (full.length < printedAssistantLength) {
        if (full.trim() && lastStreamedText.trim() === full.trim()) {
          lastStreamedText = full;
          return;
        }
        printedAssistantLength = 0;
      }
      const delta = full.slice(printedAssistantLength);
      printedAssistantLength = full.length;
      lastStreamedText = full;
      if (!delta) return;

      if (options.format === "stream-json") {
        writeStreamJson({ type: "delta", text: delta });
      } else if (options.format === "text") {
        stopSpinner();
        if (startedNewLineForText === false) {
          startedNewLineForText = true;
        }
        stdout.write(delta);
      }
      return;
    }

    if (event.type === "activity" && event.activity) {
      const act = event.activity;
      if (act.kind === "thinking") {
        if (enableSpinner && !startedNewLineForText) startSpinner("thinking");
        return;
      }
      if (act.id && act.title) activityTitles.set(act.id, act.title);
      if (options.format === "stream-json") {
        writeStreamJson({
          type: "tool",
          phase: "start",
          id: act.id,
          kind: act.kind,
          title: act.title,
          detail: act.detail || "",
        });
      } else if (options.format === "text") {
        stopSpinner();
        if (startedNewLineForText) {
          stdout.write("\n");
          startedNewLineForText = false;
        }
        stderr.write(`${c.cyan("▸")} ${act.title}${act.detail ? c.dim(` (${String(act.detail).slice(0, 80)})`) : ""}\n`);
        if (enableSpinner) startSpinner("running");
      }
      return;
    }

    if (event.type === "activity-update") {
      const title = activityTitles.get(event.id) || "";
      if (options.format === "stream-json" && title) {
        writeStreamJson({
          type: "tool",
          phase: "update",
          id: event.id,
          title,
          status: event.status,
          detail: event.detail || "",
        });
      } else if (options.format === "text" && title && (event.status === "error" || event.status === "denied")) {
        stopSpinner();
        stderr.write(`${c.red("✗")} ${title}：${event.detail || event.status}\n`);
      } else if (options.format === "text" && title && event.status === "success") {
        stopSpinner();
      }
      return;
    }
  }

  function getLastUsage(): RunUsageSummary {
    if (cumulativeUsage.apiCalls > 0) {
      const cacheHitRate =
        cumulativeUsage.cacheRead !== undefined && cumulativeUsage.prompt > 0
          ? Number((cumulativeUsage.cacheRead / cumulativeUsage.prompt).toFixed(4))
          : undefined;
      return {
        prompt: cumulativeUsage.prompt,
        completion: cumulativeUsage.completion,
        total: cumulativeUsage.total,
        ...(cumulativeUsage.cacheRead !== undefined ? { cacheRead: cumulativeUsage.cacheRead } : {}),
        ...(cumulativeUsage.cacheWrite !== undefined ? { cacheWrite: cumulativeUsage.cacheWrite } : {}),
        ...(cumulativeUsage.reasoning !== undefined ? { reasoning: cumulativeUsage.reasoning } : {}),
        ...(cacheHitRate !== undefined ? { cacheHitRate } : {}),
        apiCalls: cumulativeUsage.apiCalls,
        estimatedCalls: cumulativeUsage.estimatedCalls,
        ...(lastContext ? { lastContext: { ...lastContext } } : {}),
      };
    }
    if (lastContext) {
      return {
        prompt: lastContext.used,
        completion: lastContext.completion,
        total: lastContext.total,
        lastContext: { ...lastContext },
      };
    }
    return { prompt: 0, completion: 0, total: 0 };
  }

  function finish(summary: RunSummaryPayload) {
    stopSpinner();
    const mergedChanges = summary.changes?.length ? summary.changes : lastChanges;
    const currentUsage = getLastUsage();
    const mergedUsage = summary.usage?.total || summary.usage?.apiCalls ? summary.usage : currentUsage;

    if (options.format === "json") {
      stdout.write(
        `${JSON.stringify(
          {
            ...summary,
            changes: mergedChanges,
            usage: mergedUsage,
          },
          null,
          2,
        )}\n`,
      );
      return;
    }

    if (options.format === "stream-json") {
      writeStreamJson({
        type: "result",
        ...summary,
        changes: mergedChanges,
        usage: mergedUsage,
      });
      return;
    }

    if (startedNewLineForText) {
      stdout.write("\n");
      startedNewLineForText = false;
    } else if (printedAssistantLength === 0 && summary.error && !stripTaskFailureNote(summary.finalText)) {
      stderr.write(`${c.red("错误：")}${summary.error}\n`);
    } else if (summary.finalText && printedAssistantLength === 0) {
      stdout.write(`${formatMarkdownTerminal(summary.finalText, colorEnabled)}\n`);
    } else if (printedAssistantLength === 0 && summary.status === "done") {
      stderr.write(`${c.yellow("（模型未返回可见回复内容）")}\n`);
    }

    if (mergedChanges.length) {
      stderr.write(`${c.dim(`变更文件：${mergedChanges.map((f: any) => `${f.path}(+${f.added}/-${f.removed})`).join("，")}`)}\n`);
      const firstDiff = mergedChanges.find((f: any) => f.diff);
      if (firstDiff && colorEnabled) {
        stderr.write(`${formatUnifiedDiff(String(firstDiff.diff).slice(0, 1200), colorEnabled)}\n`);
      }
    }
    const sec = (summary.durationMs / 1000).toFixed(1);
    const cacheInfo =
      mergedUsage.cacheHitRate !== undefined ? ` (cache ${(mergedUsage.cacheHitRate * 100).toFixed(1)}%)` : "";
    const tokenInfo = mergedUsage.total > 0 ? ` · tokens ${mergedUsage.total}${cacheInfo}` : "";
    stderr.write(`${c.dim(`[${summary.status}] ${sec}s${tokenInfo} · 会话 ${summary.sessionId}`)}\n`);
  }

  return {
    handleEvent,
    finish,
    stopSpinner,
    resetTurnStreamState,
    getLastUsage,
    getLastChanges: () => [...lastChanges],
  };
}
