export interface AtifCollectorOptions {
  sessionId: string;
  agentName?: string;
  agentVersion: string;
  modelName?: string;
  runtime: string;
  prompt: string;
}

export interface AtifToolCall {
  tool_call_id: string;
  function_name: string;
  arguments: Record<string, unknown>;
}

export interface AtifObservationResult {
  source_call_id?: string | null;
  content?: string | null;
}

export interface AtifMetrics {
  prompt_tokens?: number;
  completion_tokens?: number;
  cached_tokens?: number;
  extra?: Record<string, unknown>;
}

export interface AtifStep {
  step_id: number;
  timestamp: string;
  source: "system" | "user" | "agent";
  model_name?: string;
  message: string;
  reasoning_content?: string;
  tool_calls?: AtifToolCall[];
  observation?: {
    results: AtifObservationResult[];
  };
  metrics?: AtifMetrics;
  extra?: Record<string, unknown>;
}

export interface AtifTrajectory {
  schema_version: "ATIF-v1.6";
  session_id: string;
  agent: {
    name: string;
    version: string;
    model_name?: string;
    extra?: Record<string, unknown>;
  };
  steps: AtifStep[];
  final_metrics: {
    total_prompt_tokens?: number;
    total_completion_tokens?: number;
    total_cached_tokens?: number;
    total_steps: number;
    extra?: Record<string, unknown>;
  };
}

function readOptionalNonNegInt(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n);
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseArgumentsObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    const parsed = tryParseJson(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { raw };
  }
  if (raw === undefined || raw === null) return {};
  return { raw };
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (content === null || content === undefined) return "";
  return String(content);
}

function parseToolNameFromTitle(title: string): string {
  const m = /^调用工具\s+(.+)$/.exec(title.trim());
  return m ? m[1].trim() : title.trim() || "unknown_tool";
}

function buildMetricsFromUsage(usage: {
  prompt?: unknown;
  completion?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  reasoning?: unknown;
  estimated?: unknown;
}): AtifMetrics {
  const promptTokens = readOptionalNonNegInt(usage.prompt);
  const completionTokens = readOptionalNonNegInt(usage.completion);
  const cachedTokens = readOptionalNonNegInt(usage.cacheRead);
  const cacheWriteTokens = readOptionalNonNegInt(usage.cacheWrite);
  const reasoningTokens = readOptionalNonNegInt(usage.reasoning);
  const extra: Record<string, unknown> = {};
  if (cacheWriteTokens !== undefined) extra.cache_write_tokens = cacheWriteTokens;
  if (reasoningTokens !== undefined) extra.reasoning_tokens = reasoningTokens;
  if (usage.estimated === true) extra.estimated = true;

  return {
    ...(promptTokens !== undefined ? { prompt_tokens: promptTokens } : {}),
    ...(completionTokens !== undefined ? { completion_tokens: completionTokens } : {}),
    ...(cachedTokens !== undefined ? { cached_tokens: cachedTokens } : {}),
    ...(Object.keys(extra).length ? { extra } : {}),
  };
}

export function createAtifCollector(options: AtifCollectorOptions) {
  const steps: AtifStep[] = [
    {
      step_id: 1,
      timestamp: new Date().toISOString(),
      source: "user",
      message: options.prompt,
    },
  ];

  // 记录 trace.seq 与对应 agent step 及 tool_call_id 的关联，兼容 Native 与 DSH 两条事件流
  const seqToToolCall = new Map<number, { stepIndex: number; toolCallId: string }>();
  const requestSeqToStepIndex = new Map<number, number>();
  let latestAgentStepIndex = -1;
  let pendingUsage: AtifMetrics | null = null;

  let totalPrompt = 0;
  let totalCompletion = 0;
  let totalCached: number | undefined;
  let totalCacheWrite: number | undefined;
  let totalReasoning: number | undefined;
  let apiCalls = 0;
  let estimatedCalls = 0;

  function ensureCurrentAgentStep(timestamp: string, modelName?: string): AtifStep {
    if (latestAgentStepIndex >= 0) {
      return steps[latestAgentStepIndex];
    }
    const step: AtifStep = {
      step_id: steps.length + 1,
      timestamp,
      source: "agent",
      ...(modelName ? { model_name: modelName } : {}),
      message: "",
    };
    steps.push(step);
    latestAgentStepIndex = steps.length - 1;
    return step;
  }

  function handleTrace(trace: any) {
    if (!trace || typeof trace !== "object") return;
    const timestamp = typeof trace.time === "string" && trace.time ? trace.time : new Date().toISOString();
    const kind = String(trace.kind || "");

    if (kind === "model-response") {
      const parsed = typeof trace.content === "string" ? tryParseJson(trace.content) : trace.content;
      const msgObj = parsed && typeof parsed === "object" ? (parsed as Record<string, any>) : null;
      const messageText = msgObj ? extractMessageText(msgObj.content) : String(trace.content ?? "");
      const reasoningRaw = msgObj?.reasoning_content ?? msgObj?.reasoning;
      const reasoningContent = typeof reasoningRaw === "string" && reasoningRaw.trim() ? reasoningRaw : undefined;

      const rawCalls = Array.isArray(msgObj?.tool_calls) ? msgObj.tool_calls : [];
      const toolCalls: AtifToolCall[] = rawCalls
        .map((tc: any, idx: number) => {
          const fn = tc?.function || tc;
          const fnName = String(fn?.name || tc?.name || "").trim();
          if (!fnName) return null;
          return {
            tool_call_id: String(tc?.id || tc?.callId || `call_${steps.length + 1}_${idx + 1}`),
            function_name: fnName,
            arguments: parseArgumentsObject(fn?.arguments ?? tc?.arguments),
          };
        })
        .filter((x): x is AtifToolCall => Boolean(x));

      const stepMetrics = trace.usage ? buildMetricsFromUsage(trace.usage) : pendingUsage || undefined;
      pendingUsage = null;

      const step: AtifStep = {
        step_id: steps.length + 1,
        timestamp,
        source: "agent",
        ...(options.modelName ? { model_name: options.modelName } : {}),
        message: messageText,
        ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        ...(stepMetrics ? { metrics: stepMetrics } : {}),
      };
      steps.push(step);
      latestAgentStepIndex = steps.length - 1;
      if (typeof trace.parentSeq === "number") {
        requestSeqToStepIndex.set(trace.parentSeq, latestAgentStepIndex);
      }
      return;
    }

    if (kind === "tool-call") {
      const step = ensureCurrentAgentStep(timestamp, options.modelName);
      const stepIndex = steps.indexOf(step);
      const fnName = parseToolNameFromTitle(String(trace.title || ""));
      const argsObj = parseArgumentsObject(trace.content);
      if (!step.tool_calls) step.tool_calls = [];

      // Native 模型响应已自带 tool_calls 时优先匹配同名的未绑定 callId；否则补充一条
      let matched = step.tool_calls.find((tc) => tc.function_name === fnName && !Array.from(seqToToolCall.values()).some((v) => v.stepIndex === stepIndex && v.toolCallId === tc.tool_call_id));
      if (!matched) {
        matched = {
          tool_call_id: `seq_${trace.seq || step.tool_calls.length + 1}`,
          function_name: fnName,
          arguments: argsObj,
        };
        step.tool_calls.push(matched);
      }
      if (typeof trace.seq === "number") {
        seqToToolCall.set(trace.seq, { stepIndex, toolCallId: matched.tool_call_id });
      }
      return;
    }

    if (kind === "tool-result") {
      const parentSeq = typeof trace.parentSeq === "number" ? trace.parentSeq : undefined;
      const linked = parentSeq !== undefined ? seqToToolCall.get(parentSeq) : undefined;
      if (parentSeq !== undefined) seqToToolCall.delete(parentSeq);

      const targetStep =
        linked && steps[linked.stepIndex]
          ? steps[linked.stepIndex]
          : ensureCurrentAgentStep(timestamp, options.modelName);
      if (!targetStep.observation) {
        targetStep.observation = { results: [] };
      }
      targetStep.observation.results.push({
        source_call_id: linked?.toolCallId ?? null,
        content: String(trace.content ?? ""),
      });
      return;
    }

    if (kind === "context-compacted" || kind === "context-pruned") {
      steps.push({
        step_id: steps.length + 1,
        timestamp,
        source: "system",
        message: String(trace.title || kind),
        ...(trace.content ? { extra: { detail: String(trace.content) } } : {}),
      });
    }
  }

  function handleEvent(event: any) {
    if (!event || typeof event !== "object") return;

    // 仅从顶层 token-usage 事件做累计（trace.kind === "token-usage" 为同一次调用投影，避免翻倍）
    if (event.type === "token-usage") {
      const prompt = readOptionalNonNegInt(event.prompt) ?? 0;
      const completion = readOptionalNonNegInt(event.completion) ?? 0;
      const cacheRead = readOptionalNonNegInt(event.cacheRead);
      const cacheWrite = readOptionalNonNegInt(event.cacheWrite);
      const reasoning = readOptionalNonNegInt(event.reasoning);

      totalPrompt += prompt;
      totalCompletion += completion;
      apiCalls += 1;
      if (event.estimated === true) estimatedCalls += 1;
      if (cacheRead !== undefined) totalCached = (totalCached ?? 0) + cacheRead;
      if (cacheWrite !== undefined) totalCacheWrite = (totalCacheWrite ?? 0) + cacheWrite;
      if (reasoning !== undefined) totalReasoning = (totalReasoning ?? 0) + reasoning;

      const metrics = buildMetricsFromUsage(event);
      if (latestAgentStepIndex >= 0 && !steps[latestAgentStepIndex].metrics) {
        steps[latestAgentStepIndex].metrics = metrics;
      } else {
        pendingUsage = metrics;
      }
      return;
    }

    if (event.type === "trace" && event.trace) {
      handleTrace(event.trace);
    }
  }

  function build(summary: {
    status: string;
    finalText?: string;
    durationMs?: number;
    error?: string;
  }): AtifTrajectory {
    // 若模型直接结束但未触发 trace model-response（例如异常/极简模拟场景），补全末尾 agent 文本步
    if (latestAgentStepIndex < 0 && (summary.finalText || summary.error)) {
      steps.push({
        step_id: steps.length + 1,
        timestamp: new Date().toISOString(),
        source: "agent",
        ...(options.modelName ? { model_name: options.modelName } : {}),
        message: summary.finalText || summary.error || "",
        ...(pendingUsage ? { metrics: pendingUsage } : {}),
      });
      pendingUsage = null;
    }

    const cacheHitRate =
      totalCached !== undefined && totalPrompt > 0
        ? Number((totalCached / totalPrompt).toFixed(4))
        : undefined;

    const finalExtra: Record<string, unknown> = {
      runtime: options.runtime,
      status: summary.status,
      api_calls: apiCalls,
      estimated_calls: estimatedCalls,
      ...(summary.durationMs !== undefined ? { duration_ms: summary.durationMs } : {}),
      ...(totalCacheWrite !== undefined ? { cache_write_tokens: totalCacheWrite } : {}),
      ...(totalReasoning !== undefined ? { reasoning_tokens: totalReasoning } : {}),
      ...(cacheHitRate !== undefined ? { cache_hit_rate: cacheHitRate } : {}),
      ...(summary.error ? { error: summary.error } : {}),
    };

    return {
      schema_version: "ATIF-v1.6",
      session_id: options.sessionId,
      agent: {
        name: options.agentName || "dyworker",
        version: options.agentVersion,
        ...(options.modelName ? { model_name: options.modelName } : {}),
        extra: { runtime: options.runtime },
      },
      steps,
      final_metrics: {
        total_prompt_tokens: totalPrompt,
        total_completion_tokens: totalCompletion,
        ...(totalCached !== undefined ? { total_cached_tokens: totalCached } : {}),
        total_steps: steps.length,
        extra: finalExtra,
      },
    };
  }

  return {
    handleEvent,
    build,
  };
}
