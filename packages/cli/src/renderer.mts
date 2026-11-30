import type { OutputFormat } from "./args.mts";

export interface CliRendererOptions {
  format: OutputFormat;
  color: boolean;
  isTTY?: boolean;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  sessionId?: string;
}

export interface RunSummaryPayload {
  ok: boolean;
  status: string;
  sessionId: string;
  finalText: string;
  changes: any[];
  usage: {
    prompt: number;
    completion: number;
    total: number;
  };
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
  const enableSpinner = Boolean(
    options.format === "text"
      && (options.isTTY ?? Boolean((stderr as any).isTTY))
      && colorEnabled,
  );
  let printedAssistantLength = 0;
  let startedNewLineForText = false;
  let lastReasoningPrinted = false;
  let lastChanges: any[] = [];
  let lastUsage = { prompt: 0, completion: 0, total: 0 };
  const activityTitles = new Map<string, string>();

  const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let spinnerTimer: ReturnType<typeof setInterval> | null = null;
  let spinnerFrame = 0;
  let spinnerText = "";

  function clearSpinnerLine() {
    if (!spinnerText) return;
    stderr.write("\r\x1b[K");
    spinnerText = "";
  }

  function startSpinner(label: string) {
    if (!enableSpinner) return;
    spinnerText = label;
    if (spinnerTimer) return;
    spinnerTimer = setInterval(() => {
      const frame = spinnerFrames[spinnerFrame % spinnerFrames.length];
      spinnerFrame += 1;
      stderr.write(`\r\x1b[K${c.cyan(frame)} ${c.dim(spinnerText)}`);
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
    startedNewLineForText = false;
    lastReasoningPrinted = false;
  }

  function handleEvent(event: any) {
    if (!event || typeof event !== "object") return;

    if (event.type === "token-usage" || event.type === "context-usage") {
      const prompt = Number(event.prompt ?? event.used) || 0;
      const completion = Number(event.completion) || 0;
      const total = Number(event.total) || prompt + completion;
      lastUsage = { prompt, completion, total };
      if (options.format === "stream-json" && event.type === "token-usage") {
        writeStreamJson({ type: "usage", ...lastUsage, model: event.model || "" });
      }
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
      if (options.format === "text" && text && !lastReasoningPrinted) {
        lastReasoningPrinted = true;
        if (enableSpinner) startSpinner("正在思考…");
        else stderr.write(`${c.dim("… 正在思考")}\n`);
      }
      return;
    }

    if (event.type === "assistant-text") {
      const full = String(event.text || "");
      if (full.length < printedAssistantLength) {
        printedAssistantLength = 0;
      }
      const delta = full.slice(printedAssistantLength);
      printedAssistantLength = full.length;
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
        if (enableSpinner && !startedNewLineForText) startSpinner("模型推理中…");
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
        if (enableSpinner) startSpinner(`执行中：${act.title}`);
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

  function finish(summary: RunSummaryPayload) {
    stopSpinner();
    const mergedChanges = summary.changes?.length ? summary.changes : lastChanges;
    const mergedUsage = summary.usage?.total ? summary.usage : lastUsage;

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
    } else if (summary.finalText && printedAssistantLength === 0) {
      stdout.write(`${formatMarkdownTerminal(summary.finalText, colorEnabled)}\n`);
    }

    if (mergedChanges.length) {
      stderr.write(`${c.dim(`变更文件：${mergedChanges.map((f: any) => `${f.path}(+${f.added}/-${f.removed})`).join("，")}`)}\n`);
      const firstDiff = mergedChanges.find((f: any) => f.diff);
      if (firstDiff && colorEnabled) {
        stderr.write(`${formatUnifiedDiff(String(firstDiff.diff).slice(0, 1200), colorEnabled)}\n`);
      }
    }
    const sec = (summary.durationMs / 1000).toFixed(1);
    const tokenInfo = mergedUsage.total > 0 ? ` · tokens ${mergedUsage.total}` : "";
    stderr.write(`${c.dim(`[${summary.status}] ${sec}s${tokenInfo} · 会话 ${summary.sessionId}`)}\n`);
  }

  return {
    handleEvent,
    finish,
    stopSpinner,
    resetTurnStreamState,
    getLastUsage: () => ({ ...lastUsage }),
    getLastChanges: () => [...lastChanges],
  };
}
