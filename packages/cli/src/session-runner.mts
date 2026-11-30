import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { findSensitiveReference } from "../../../electron/host/plugins/sensitive-path-guard.mts";
import { readLocalImageForModel } from "../../../electron/local-image.mts";
import { restoredConversation } from "../../../electron/session-archive.mts";
import { bindSessionModel, settingsForSession } from "../../../electron/session-model.mts";
import { taskResultText } from "../../../electron/task-result.mts";
import { createApprovalHandler } from "./approval.mts";
import { EXIT_CODES, type OutputFormat } from "./args.mts";
import type { HeadlessHost } from "./headless-host.mts";
import { createCliRenderer } from "./renderer.mts";

const MAX_AT_FILE_BYTES = 128 * 1024;
const MAX_STDIN_BYTES = 512 * 1024;

export async function readPipedStdin(
  stdin: NodeJS.ReadableStream = process.stdin,
  options: { initialTimeoutMs?: number } = {},
): Promise<string> {
  if ((stdin as any).isTTY || (stdin as any).readableEnded) return "";
  return await new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let gotData = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      stdin.off("data", onData);
      stdin.off("end", onDone);
      stdin.off("close", onDone);
      stdin.off("error", onDone);
    };

    const releaseIdleStdin = () => {
      (stdin as any).pause?.();
      (stdin as any).unref?.();
    };

    const finish = (releaseHandle = false) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (releaseHandle) releaseIdleStdin();
      resolve(Buffer.concat(chunks).toString("utf8").trim());
    };

    const onData = (chunk: unknown) => {
      if (settled) return;
      if (!gotData) {
        gotData = true;
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      total += buf.length;
      if (total > MAX_STDIN_BYTES) {
        chunks.push(buf.subarray(0, Math.max(0, MAX_STDIN_BYTES - (total - buf.length))));
        finish(true);
        return;
      }
      chunks.push(buf);
    };

    const onDone = () => finish(false);

    if (options.initialTimeoutMs && options.initialTimeoutMs > 0) {
      timer = setTimeout(() => {
        if (!gotData) finish(true);
      }, options.initialTimeoutMs);
      timer.unref?.();
    }

    stdin.on("data", onData);
    stdin.once("end", onDone);
    stdin.once("close", onDone);
    stdin.once("error", onDone);
    (stdin as any).resume?.();
  });
}

/**
 * 展开提示词中的 `@相对路径` 文件引用（仅限工作区内常规文本文件）。
 */
export async function expandAtFileReferences(prompt: string, workspacePath: string): Promise<string> {
  const refs = new Set<string>();
  const pattern = /(?:^|\s)@([^\s"'`<>]+)/g;
  for (const match of prompt.matchAll(pattern)) {
    const raw = match[1].replace(/[.,;:!?)]+$/, "");
    if (raw) refs.add(raw);
  }
  if (!refs.size) return prompt;

  const root = path.resolve(workspacePath);
  const realRoot = await fs.realpath(root).catch(() => root);
  const blocks: string[] = [];
  for (const rel of refs) {
    if (path.isAbsolute(rel)) continue;
    const target = path.resolve(root, rel);
    const relative = path.relative(root, target);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) continue;
    try {
      const realTarget = await fs.realpath(target);
      const realRel = path.relative(realRoot, realTarget);
      if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) continue;
      if (findSensitiveReference({ path: realTarget }, "read_file")) continue;
      const stat = await fs.stat(realTarget);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_AT_FILE_BYTES) {
        const handle = await fs.open(realTarget, "r");
        try {
          const buf = Buffer.alloc(MAX_AT_FILE_BYTES);
          const { bytesRead } = await handle.read(buf, 0, MAX_AT_FILE_BYTES, 0);
          blocks.push(`<referenced_file path="${rel}" truncated="true">\n${buf.subarray(0, bytesRead).toString("utf8")}\n</referenced_file>`);
        } finally {
          await handle.close();
        }
      } else {
        const text = await fs.readFile(realTarget, "utf8");
        blocks.push(`<referenced_file path="${rel}">\n${text}\n</referenced_file>`);
      }
    } catch {
      // 文件不存在或不可读时保留原始 @ 引用文本，不阻断执行
    }
  }
  if (!blocks.length) return prompt;
  return `${prompt}\n\n${blocks.join("\n\n")}`;
}

export async function matchSkillByName(ctx: any, workspacePath: string, name: string) {
  const needle = String(name || "").trim().toLowerCase();
  if (!needle) return null;
  const list = await ctx.skills.read(workspacePath);
  return (
    list.find((s: any) => String(s?.id || "").toLowerCase() === needle)
    || list.find((s: any) => String(s?.name || "").toLowerCase() === needle)
    || list.find((s: any) => String(s?.name || "").toLowerCase().includes(needle))
    || null
  );
}

export async function findLatestSessionForWorkspace(ctx: any, workspacePath: string) {
  const all = await ctx.sessions.loadAll();
  const norm = path.resolve(workspacePath);
  const matching = (Array.isArray(all) ? all : []).filter(
    (s: any) => s?.workspacePath && path.resolve(String(s.workspacePath)) === norm,
  );
  const pool = matching.length ? matching : Array.isArray(all) ? all : [];
  pool.sort((a: any, b: any) => String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || "")));
  return pool[0] || null;
}

export async function selectSessionInteractively(options: {
  ctx: any;
  workspacePath: string;
  stdin?: NodeJS.ReadableStream;
  stderr?: NodeJS.WritableStream;
}): Promise<any | null> {
  const all = await options.ctx.sessions.loadAll();
  const norm = path.resolve(options.workspacePath);
  const sorted = [...(Array.isArray(all) ? all : [])].sort((a: any, b: any) => {
    const aSame = a?.workspacePath && path.resolve(String(a.workspacePath)) === norm ? 1 : 0;
    const bSame = b?.workspacePath && path.resolve(String(b.workspacePath)) === norm ? 1 : 0;
    if (aSame !== bSame) return bSame - aSame;
    return String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || ""));
  });
  const candidates = sorted.slice(0, 10);
  if (!candidates.length) return null;

  const stderr = options.stderr || process.stderr;
  const stdin = options.stdin || process.stdin;
  stderr.write("\n请选择要恢复的历史会话（回车默认第 1 条）：\n");
  candidates.forEach((s: any, idx: number) => {
    stderr.write(`  ${idx + 1}. ${s.title || "未命名"} [${s.updatedAt || ""}] (${s.id.slice(0, 8)})\n`);
  });

  const rl = readline.createInterface({
    input: stdin,
    output: stderr,
    terminal: Boolean((stdin as any).isTTY),
  });
  try {
    const raw = (await rl.question("输入序号: ")).trim();
    if (!raw) return candidates[0];
    const index = Number(raw);
    if (!Number.isInteger(index) || index < 1 || index > candidates.length) {
      throw new Error(`无效的会话序号：${raw}`);
    }
    return candidates[index - 1];
  } finally {
    rl.close();
  }
}

export async function resolveOrCreateSession(
  ctx: any,
  workspacePath: string,
  options: {
    continueSession?: boolean;
    resumeFlag?: boolean;
    resumeId?: string;
    isTTY?: boolean;
    stdin?: NodeJS.ReadableStream;
    stderr?: NodeJS.WritableStream;
    runtime?: "native" | "dsh";
    settings?: any;
  },
) {
  if (options.resumeId) {
    const found = await ctx.sessions.getAsync(options.resumeId);
    if (!found) {
      throw new Error(`找不到指定的会话：${options.resumeId}`);
    }
    return { session: found, isNew: false };
  }
  if (options.resumeFlag) {
    if (options.isTTY) {
      const picked = await selectSessionInteractively({
        ctx,
        workspacePath,
        stdin: options.stdin,
        stderr: options.stderr,
      });
      if (picked) return { session: picked, isNew: false };
    } else {
      const latest = await findLatestSessionForWorkspace(ctx, workspacePath);
      if (latest) return { session: latest, isNew: false };
    }
  }
  if (options.continueSession) {
    const latest = await findLatestSessionForWorkspace(ctx, workspacePath);
    if (latest) return { session: latest, isNew: false };
  }
  const now = new Date().toISOString();
  const draft: any = {
    id: crypto.randomUUID(),
    title: "CLI 任务",
    workspacePath: path.resolve(workspacePath),
    runtime: options.runtime === "dsh" ? "dsh" : "dyworker",
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  const session = bindSessionModel(draft, options.settings || {});
  return { session, isNew: true };
}

export function extractJsonFromText(raw: string): any {
  const trimmed = String(raw || "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

function jsonTypeMatches(value: any, expectedType: string): boolean {
  if (expectedType === "array") return Array.isArray(value);
  if (expectedType === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  if (expectedType === "integer") return typeof value === "number" && Number.isInteger(value);
  if (expectedType === "number") return typeof value === "number" && Number.isFinite(value);
  if (expectedType === "boolean") return typeof value === "boolean";
  if (expectedType === "string") return typeof value === "string";
  if (expectedType === "null") return value === null;
  return true;
}

function jsonDeepEqual(a: any, b: any): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((item, idx) => jsonDeepEqual(item, b[idx]));
  }
  if (typeof a === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && jsonDeepEqual(a[k], b[k]));
  }
  return false;
}

export function validateAgainstJsonSchema(data: any, schema: any, currentPath = "$"): string[] {
  const errors: string[] = [];
  if (!schema || typeof schema !== "object") return errors;

  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const branchErrors = schema.anyOf.map((sub: any) => validateAgainstJsonSchema(data, sub, currentPath));
    if (!branchErrors.some((errs: string[]) => errs.length === 0)) {
      errors.push(`${currentPath} 未满足 anyOf 中的任何分支`);
      return errors;
    }
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const matched = schema.oneOf.filter((sub: any) => validateAgainstJsonSchema(data, sub, currentPath).length === 0).length;
    if (matched !== 1) {
      errors.push(`${currentPath} 应恰好匹配 oneOf 中的 1 个分支（实际匹配 ${matched} 个）`);
      return errors;
    }
  }

  if ("const" in schema && !jsonDeepEqual(data, schema.const)) {
    errors.push(`${currentPath} 必须等于常量 ${JSON.stringify(schema.const)}`);
    return errors;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item: any) => jsonDeepEqual(data, item))) {
    errors.push(`${currentPath} 必须是枚举值之一：${schema.enum.map((v: any) => JSON.stringify(v)).join(", ")}`);
    return errors;
  }

  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type) ? schema.type.map(String) : [String(schema.type)];
    if (!allowedTypes.some((t) => jsonTypeMatches(data, t))) {
      errors.push(`${currentPath} 类型应为 ${allowedTypes.join(" | ")}`);
      return errors;
    }
  }

  if (typeof data === "string") {
    if (typeof schema.minLength === "number" && data.length < schema.minLength) {
      errors.push(`${currentPath} 长度应 >= ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && data.length > schema.maxLength) {
      errors.push(`${currentPath} 长度应 <= ${schema.maxLength}`);
    }
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(data)) {
          errors.push(`${currentPath} 未匹配正则 ${schema.pattern}`);
        }
      } catch {
        // 忽略无效正则定义
      }
    }
  }

  if (typeof data === "number" && Number.isFinite(data)) {
    if (typeof schema.minimum === "number" && data < schema.minimum) {
      errors.push(`${currentPath} 应 >= ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && data > schema.maximum) {
      errors.push(`${currentPath} 应 <= ${schema.maximum}`);
    }
  }

  if (Array.isArray(data)) {
    if (typeof schema.minItems === "number" && data.length < schema.minItems) {
      errors.push(`${currentPath} 元素数量应 >= ${schema.minItems}`);
    }
    if (typeof schema.maxItems === "number" && data.length > schema.maxItems) {
      errors.push(`${currentPath} 元素数量应 <= ${schema.maxItems}`);
    }
    if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
      data.forEach((item, idx) => {
        errors.push(...validateAgainstJsonSchema(item, schema.items, `${currentPath}[${idx}]`));
      });
    }
  }

  if (data !== null && typeof data === "object" && !Array.isArray(data)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!(reqKey in data)) errors.push(`${currentPath} 缺少必填字段：${reqKey}`);
      }
    }
    const props = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    for (const [prop, propSchema] of Object.entries<any>(props)) {
      if (prop in data) {
        errors.push(...validateAgainstJsonSchema(data[prop], propSchema, `${currentPath}.${prop}`));
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(data)) {
        if (!(key in props)) {
          errors.push(`${currentPath} 包含未允许的额外字段：${key}`);
        }
      }
    } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      for (const key of Object.keys(data)) {
        if (!(key in props)) {
          errors.push(...validateAgainstJsonSchema(data[key], schema.additionalProperties, `${currentPath}.${key}`));
        }
      }
    }
  }
  return errors;
}

export interface ExecuteTurnOptions {
  host: HeadlessHost;
  workspacePath: string;
  session: any;
  prompt: string;
  skillName?: string;
  images?: string[];
  outputFile?: string;
  outputSchema?: string;
  goal?: boolean;
  reasoningEffort?: string;
  addDirs?: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  approvalMode?: string;
  runtime?: "native" | "dsh";
  maxTurns?: number;
  outputFormat: OutputFormat;
  color: boolean;
  nonInteractive: boolean;
  isTTY: boolean;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onApprovalPrompt?: (action: any) => Promise<"y" | "a" | "n">;
  onEvent?: (event: any) => void;
  beforePrompt?: () => void;
  afterPrompt?: () => void;
}

export interface ExecuteTurnResult {
  exitCode: number;
  status: string;
  session: any;
  finalText: string;
  changes: any[];
  usage: { prompt: number; completion: number; total: number };
  approvalDenied: boolean;
  error?: string;
}

export async function executeAgentTurn(options: ExecuteTurnOptions): Promise<ExecuteTurnResult> {
  const { ctx } = options.host;
  const startedAt = Date.now();
  const baseSettings = options.host.runtimeConfig.settings;
  const sessionSettings = settingsForSession(baseSettings, options.session);
  const effectiveSettings = {
    ...sessionSettings,
    ...(baseSettings.endpoint ? { endpoint: baseSettings.endpoint } : {}),
    ...(baseSettings.model ? { model: baseSettings.model } : {}),
    ...(baseSettings.apiKey ? { apiKey: baseSettings.apiKey } : {}),
    ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
  };

  if (!effectiveSettings.endpoint || !effectiveSettings.model) {
    throw new Error("未配置模型地址或模型名称；请运行 `dyw auth login` 或设置 DYWORKER_BASE_URL / DYWORKER_MODEL");
  }

  let composedPrompt = await expandAtFileReferences(options.prompt, options.workspacePath);
  if (options.skillName) {
    const skill = await matchSkillByName(ctx, options.workspacePath, options.skillName);
    if (!skill) {
      throw new Error(`未找到名称或 ID 匹配「${options.skillName}」的工作模板/技能`);
    }
    composedPrompt = `【指定工作模板：${skill.name}】\n${skill.instructions}\n\n【任务目标】\n${composedPrompt}`;
  }

  let parsedSchema: any = null;
  if (options.outputSchema) {
    const schemaPath = path.resolve(options.workspacePath, options.outputSchema);
    const rawSchema = await fs.readFile(schemaPath, "utf8");
    parsedSchema = JSON.parse(rawSchema);
    composedPrompt = `${composedPrompt}\n\n【输出格式要求】\n最终交付正文必须严格为合法 JSON（不要附加解释文字），且符合以下 JSON Schema：\n${JSON.stringify(parsedSchema, null, 2)}`;
  }

  const imageParts: any[] = [];
  for (const imgInput of options.images || []) {
    const resolvedImg = path.isAbsolute(imgInput) ? imgInput : path.resolve(options.workspacePath, imgInput);
    const imgRes = await readLocalImageForModel(resolvedImg);
    if (!imgRes.ok || !imgRes.dataUrl) {
      throw new Error(`无法读取图片 ${imgInput}：${imgRes.error || "未知错误"}`);
    }
    imageParts.push({
      type: "image_url",
      image_url: { url: imgRes.dataUrl },
    });
  }

  const effectiveMode = options.approvalMode || effectiveSettings.approvalMode || "reviewer";
  const effectiveRuntime = options.runtime
    || (options.session?.runtime === "dsh" ? "dsh" : options.host.runtimeConfig.runtime)
    || "native";

  const renderer = createCliRenderer({
    format: options.outputFormat,
    color: options.color,
    isTTY: options.isTTY,
    stdout: options.stdout,
    stderr: options.stderr,
    sessionId: options.session.id,
  });

  if (options.outputFormat === "stream-json") {
    (options.stdout || process.stdout).write(
      `${JSON.stringify({ type: "session", sessionId: options.session.id, workspacePath: options.workspacePath })}\n`,
    );
  }

  const approval = createApprovalHandler({
    mode: effectiveMode,
    isTTY: options.isTTY,
    nonInteractive: options.nonInteractive,
    ctx,
    stdin: options.stdin,
    stderr: options.stderr,
    onPrompt: options.onApprovalPrompt,
    beforePrompt: () => {
      renderer.stopSpinner();
      options.beforePrompt?.();
    },
    afterPrompt: options.afterPrompt,
  });

  const turnController = new AbortController();
  const combinedSignal = options.signal
    ? AbortSignal.any([turnController.signal, options.signal])
    : turnController.signal;

  let turnsSeen = 0;
  let maxTurnsExceeded = false;
  const rawMaxTurns = options.maxTurns ?? options.host.runtimeConfig.cliConfig?.maxTurns;
  const effectiveMaxTurns =
    typeof rawMaxTurns === "number" && Number.isInteger(rawMaxTurns) && rawMaxTurns > 0
      ? rawMaxTurns
      : undefined;

  const allowedSet = options.allowedTools?.length ? new Set(options.allowedTools) : null;
  const disallowedSet = options.disallowedTools?.length ? new Set(options.disallowedTools) : null;
  const extraBeforeToolExecute =
    allowedSet || disallowedSet
      ? async ({ name }: { name: string }) => {
          if (disallowedSet?.has(name)) {
            return { action: "block" as const, message: `工具 ${name} 已被 --disallowed-tools 禁用` };
          }
          if (allowedSet && name !== "finish_task" && !allowedSet.has(name)) {
            return { action: "block" as const, message: `工具 ${name} 不在 --allowed-tools 允许列表中` };
          }
          return null;
        }
      : null;

  const trustedWriteRoots = (options.addDirs || []).map((dir) => path.resolve(options.workspacePath, dir));

  const priorConversation = restoredConversation(options.session.messages || []);
  const currentUserMessage = imageParts.length
    ? { role: "user", content: [{ type: "text", text: composedPrompt }, ...imageParts] }
    : { role: "user", content: composedPrompt };
  const conversation = [...priorConversation, currentUserMessage];

  const runId = crypto.randomUUID();
  const userMessage = {
    id: `${runId}:user`,
    runId,
    role: "user",
    content: options.prompt,
    createdAt: new Date(startedAt).toISOString(),
  };

  let result: any;
  let caughtError = "";
  try {
    result = await ctx.agent.run({
      runId,
      settings: effectiveSettings,
      workspacePath: path.resolve(options.workspacePath),
      sessionId: options.session.id,
      runtime: effectiveRuntime === "dsh" ? "dsh" : "dyworker",
      approvalMode: effectiveMode,
      prompt: composedPrompt,
      workingContext: options.session.workingContext || "",
      conversation,
      ...(options.goal ? { goal: options.prompt, loop: { enabled: true, iteration: 1, maximum: effectiveMaxTurns || 10 } } : {}),
      ...(trustedWriteRoots.length ? { trustedWriteRoots } : {}),
      ...(extraBeforeToolExecute ? { extraBeforeToolExecute } : {}),
      signal: combinedSignal,
      isCancelled: () => combinedSignal.aborted,
      requestApproval: approval.requestApproval,
      requestUserInput: approval.requestUserInput,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      emit: (event: any) => {
        if (effectiveMaxTurns && event?.type === "activity" && event.activity?.kind === "thinking") {
          turnsSeen += 1;
          if (turnsSeen > effectiveMaxTurns && !maxTurnsExceeded) {
            maxTurnsExceeded = true;
            turnController.abort(new Error(`达到最大轮数上限（${effectiveMaxTurns}）`));
          }
        }
        renderer.handleEvent(event);
        options.onEvent?.(event);
      },
    });
  } catch (error: any) {
    caughtError = error instanceof Error ? error.message : String(error);
    result = {
      status: combinedSignal.aborted && !maxTurnsExceeded ? "cancelled" : "error",
      finalText: "",
      reason: caughtError,
    };
  }

  let finalText = taskResultText(result, "", caughtError || result?.reason || "");
  let schemaError = "";
  if (parsedSchema && result?.status === "done") {
    try {
      const parsedJson = extractJsonFromText(finalText);
      const schemaProblems = validateAgainstJsonSchema(parsedJson, parsedSchema);
      if (schemaProblems.length) {
        schemaError = `输出未通过 JSON Schema 校验：${schemaProblems.join("；")}`;
      }
    } catch (err: any) {
      schemaError = `输出不是合法 JSON：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  if (options.outputFile && finalText && !schemaError && result?.status === "done") {
    const outPath = path.resolve(options.workspacePath, options.outputFile);
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, finalText, "utf8");
  }

  const approvalDenied = approval.wasDenied();
  const status = maxTurnsExceeded
    ? "max-turns"
    : schemaError
      ? "schema-error"
      : approvalDenied && (options.nonInteractive || result?.status !== "done")
        ? "approval-denied"
        : String(result?.status || "error");
  const changes = Array.isArray(result?.changes) ? result.changes : renderer.getLastChanges();
  const usage = renderer.getLastUsage();

  const assistantMessage = {
    id: `${runId}:assistant`,
    runId,
    role: "assistant",
    content: finalText || (caughtError ? `执行失败：${caughtError}` : ""),
    createdAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    taskStatus: result?.status || "error",
    ...(result?.reason ? { taskReason: result.reason } : {}),
    ...(changes.length ? { changes } : {}),
    ...(Array.isArray(result?.executedMessages) ? { executedMessages: result.executedMessages } : {}),
  };

  const nextTitle =
    (!options.session.title || options.session.title === "CLI 任务") && options.prompt.trim()
      ? options.prompt.trim().slice(0, 40)
      : options.session.title;

  const updatedSession = bindSessionModel(
    {
      ...options.session,
      title: nextTitle,
      workspacePath: path.resolve(options.workspacePath),
      updatedAt: new Date().toISOString(),
      ...(result?.workingContext !== undefined ? { workingContext: result.workingContext } : {}),
      messages: [...(options.session.messages || []), userMessage, assistantMessage],
    },
    effectiveSettings,
  );

  await ctx.sessions.replace(updatedSession);
  await ctx.sessions.flush();

  const effectiveError =
    schemaError
    || (maxTurnsExceeded ? `达到最大轮数上限（${effectiveMaxTurns}）` : "")
    || caughtError
    || result?.reason;
  const exitCode =
    schemaError
      ? EXIT_CODES.ERROR
      : status === "done" || status === "sleeping"
        ? EXIT_CODES.OK
        : status === "cancelled"
          ? EXIT_CODES.INTERRUPTED
          : approvalDenied || maxTurnsExceeded
            ? EXIT_CODES.APPROVAL_DENIED
            : EXIT_CODES.ERROR;

  renderer.finish({
    ok: exitCode === EXIT_CODES.OK,
    status,
    sessionId: updatedSession.id,
    finalText,
    changes,
    usage,
    ...(effectiveError ? { error: effectiveError } : {}),
    ...(approvalDenied ? { approvalDenied: true } : {}),
    durationMs: Date.now() - startedAt,
  });

  return {
    exitCode,
    status,
    session: updatedSession,
    finalText,
    changes,
    usage,
    approvalDenied,
    ...(effectiveError ? { error: effectiveError } : {}),
  };
}
