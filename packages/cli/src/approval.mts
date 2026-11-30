import readline from "node:readline/promises";

export interface DeniedApprovalRecord {
  id: string;
  kind: string;
  title: string;
  reason: string;
}

export interface ApprovalHandlerOptions {
  mode: string;
  isTTY: boolean;
  nonInteractive: boolean;
  ctx: any;
  stdin?: NodeJS.ReadableStream;
  stderr?: NodeJS.WritableStream;
  /** 测试或自定义交互注入回调 */
  onPrompt?: (action: any) => Promise<"y" | "a" | "n">;
  /** 审批询问前/后回调（用于暂停/恢复终端输出提示） */
  beforePrompt?: () => void;
  afterPrompt?: () => void;
}

export function createApprovalHandler(options: ApprovalHandlerOptions) {
  const deniedActions: DeniedApprovalRecord[] = [];
  const stderr = options.stderr || process.stderr;
  const stdin = options.stdin || process.stdin;

  async function askInteractive(action: any, signal?: AbortSignal): Promise<boolean> {
    if (options.onPrompt) {
      const choice = await options.onPrompt(action);
      if (choice === "a") {
        if (action?.suggestedRule && options.ctx?.rules) {
          await options.ctx.rules.add(action.suggestedRule).catch(() => {});
        }
        return true;
      }
      if (choice === "y") return true;
      deniedActions.push({
        id: String(action?.id || ""),
        kind: String(action?.kind || ""),
        title: String(action?.title || ""),
        reason: "用户拒绝操作",
      });
      return false;
    }

    options.beforePrompt?.();
    const rl = readline.createInterface({
      input: stdin,
      output: stderr,
      terminal: Boolean((stdin as any).isTTY),
    });
    const abortListener = () => {
      try {
        rl.close();
      } catch {}
    };
    signal?.addEventListener("abort", abortListener, { once: true });

    try {
      const hasRule = Boolean(action?.suggestedRule);
      stderr.write(`\n[需要确认] ${action?.title || action?.kind || "高风险操作"}\n`);
      if (action?.details) {
        stderr.write(`详情：${String(action.details).trim()}\n`);
      }
      if (action?.impact) {
        stderr.write(`影响：${String(action.impact).trim()}\n`);
      }

      while (true) {
        if (signal?.aborted) return false;
        const promptHint = hasRule
          ? "请选择 [y]本次允许 / [a]始终允许 / [n]拒绝 / [d]查看详情: "
          : "请选择 [y]本次允许 / [n]拒绝 / [d]查看详情: ";
        let answer = "";
        try {
          answer = (await rl.question(promptHint)).trim().toLowerCase();
        } catch {
          return false;
        }
        if (answer === "d") {
          stderr.write(`--- 操作参数详情 ---\n${JSON.stringify(action, null, 2)}\n--------------------\n`);
          continue;
        }
        if (answer === "y" || answer === "yes") {
          return true;
        }
        if (answer === "a" && hasRule) {
          const added = await options.ctx?.rules?.add?.(action.suggestedRule).catch(() => null);
          if (added?.ok) {
            stderr.write(`[规则] 已添加常驻允许规则：${action.suggestedRule.label || action.suggestedRule.pattern}\n`);
          }
          return true;
        }
        if (answer === "a" && !hasRule) {
          stderr.write("[提示] 该操作不支持始终允许，请输入 y 或 n。\n");
          continue;
        }
        if (answer === "n" || answer === "no" || answer === "") {
          deniedActions.push({
            id: String(action?.id || ""),
            kind: String(action?.kind || ""),
            title: String(action?.title || ""),
            reason: "用户拒绝操作",
          });
          return false;
        }
        stderr.write("无效输入，请输入 y / a / n / d。\n");
      }
    } finally {
      signal?.removeEventListener("abort", abortListener);
      rl.close();
      options.afterPrompt?.();
    }
  }

  async function requestApproval(action: any, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    // 非交互模式或无 TTY 时，禁止挂起等输入：立即拒绝并记录原因，外层据此以退出码 3 结束
    if (options.nonInteractive || !options.isTTY) {
      const reason = `非交互模式下触发需人工审批的操作「${action?.title || action?.kind || "未知操作"}」，已拒绝执行`;
      deniedActions.push({
        id: String(action?.id || ""),
        kind: String(action?.kind || ""),
        title: String(action?.title || ""),
        reason,
      });
      await options.ctx?.audit?.record?.({
        tool: String(action?.kind || "approval"),
        decision: "denied",
        approvalMode: options.mode,
        summary: String(action?.title || ""),
        detail: reason,
      });
      return false;
    }
    return askInteractive(action, signal);
  }

  async function requestUserInput(request: any, signal?: AbortSignal): Promise<any> {
    if (options.nonInteractive || !options.isTTY) {
      return {
        ok: false,
        answer: "",
        cancelled: true,
        reason: "非交互模式下不支持提问交互，按已有信息继续",
      };
    }
    options.beforePrompt?.();
    const rl = readline.createInterface({
      input: stdin,
      output: stderr,
      terminal: Boolean((stdin as any).isTTY),
    });
    const abortListener = () => {
      try {
        rl.close();
      } catch {}
    };
    signal?.addEventListener("abort", abortListener, { once: true });
    try {
      stderr.write(`\n[助手提问] ${String(request?.question || "")}\n`);
      if (request?.detail) stderr.write(`${String(request.detail)}\n`);
      const opts: string[] = Array.isArray(request?.options) ? request.options.map(String) : [];
      if (opts.length) {
        opts.forEach((opt, idx) => {
          const desc = request?.optionDescriptions?.[idx];
          stderr.write(`  ${idx + 1}. ${opt}${desc ? ` — ${desc}` : ""}\n`);
        });
      }
      const raw = await rl.question(opts.length ? "请输入序号或直接回答: " : "请输入回答: ");
      const trimmed = raw.trim();
      const idx = Number(trimmed);
      const selected = opts.length && Number.isInteger(idx) && idx >= 1 && idx <= opts.length
        ? opts[idx - 1]
        : trimmed;
      return { ok: true, answer: selected };
    } catch {
      return { ok: false, answer: "", cancelled: true };
    } finally {
      signal?.removeEventListener("abort", abortListener);
      rl.close();
      options.afterPrompt?.();
    }
  }

  return {
    requestApproval,
    requestUserInput,
    getDeniedActions: () => [...deniedActions],
    wasDenied: () => deniedActions.length > 0,
  };
}
