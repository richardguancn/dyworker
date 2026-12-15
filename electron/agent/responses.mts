// Responses 请求、用量与流式响应转换。
import { createModelStreamParser } from '../model-stream.mts';
import { messageText } from "./messages.mts";
import { modelTransportError,watchStreamIdle } from "./model-transport.mts";
import { MODEL_IDLE_TIMEOUT_MS } from "./shared.mts";

function responsesContent(role, content, deepseekFlash = false) {
  if (!Array.isArray(content)) return content;
  return content.map((part) => {
    if (part?.type === "text") {
      return { type: role === "assistant" ? "output_text" : "input_text", text: String(part.text || "") };
    }
    if (part?.type === "image_url" || part?.type === "input_image") {
      // Flash 允许 system 的图片，但不允许 assistant；非 Flash 沿用原有保守策略。
      if (role === "assistant" || (role === "system" && !deepseekFlash)) {
        return { type: role === "assistant" ? "output_text" : "input_text", text: "[图片已省略：该消息角色不支持携带图片]" };
      }
      const imageUrl = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
      const detail = part.image_url?.detail ?? (deepseekFlash ? part.detail : undefined);
      return { type: "input_image", image_url: String(imageUrl || ""), ...(detail ? { detail } : {}) };
    }
    return part;
  });
}

export function responsesInput(messages, { deepseekFlash = false, replayReasoning = false } = {}) {
  const input = [];
  for (const message of messages || []) {
    if (message?.role === "tool") {
      // function_call_output 的 output 支持字符串或内容块列表；
      // 含图片时保留数组结构，与 DeepSeek 视觉模型的 Responses API 对齐。
      const output = Array.isArray(message.content)
        ? responsesContent("user", message.content, deepseekFlash)
        : messageText(message);
      input.push({
        type: "function_call_output",
        call_id: String(message.tool_call_id || ""),
        output,
      });
      continue;
    }
    if (!["user", "assistant", "system", "developer"].includes(message?.role)) continue;
    // DeepSeek Responses 无状态；工具上下文要把明文 reasoning item 放在对应的 assistant /
    // function_call 之前。不要混入正文，不向其他供应商或纯文本压缩请求发送。
    if (replayReasoning && message.role === "assistant" && typeof message.reasoning_content === "string" && message.reasoning_content) {
      input.push({ type: "reasoning", content: [{ type: "reasoning_text", text: message.reasoning_content }] });
    }
    const content = message.content;
    if ((typeof content === "string" && content) || (Array.isArray(content) && content.length)) {
      input.push({ role: message.role, content: responsesContent(message.role, content, deepseekFlash) });
    }
    if (message.role === "assistant") {
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        if (call?.type !== "function" || !call.function?.name) continue;
        input.push({
          type: "function_call",
          call_id: String(call.id || ""),
          name: String(call.function.name),
          arguments: String(call.function.arguments || ""),
        });
      }
    }
  }
  return input;
}

function responsesTools(tools) {
  return (tools || []).map((tool) => {
    if (tool?.type !== "function" || !tool.function) return tool;
    return {
      type: "function",
      name: tool.function.name,
      description: tool.function.description,
      parameters: tool.function.parameters,
      ...(tool.function.strict !== undefined ? { strict: tool.function.strict } : {}),
    };
  });
}

/**
 * 供应商用量里的缓存与推理 token：各家字段名不同，取到哪个算哪个。
 *   OpenAI / DeepSeek：prompt_tokens_details.cached_tokens、prompt_cache_hit_tokens
 *   Anthropic 风格：cache_read_input_tokens / cache_creation_input_tokens
 *   推理：completion_tokens_details.reasoning_tokens
 * 拿不到就不带这些字段——界面据此显示"未记录"，而不是编一个数。
 */
export function readUsageExtras(usage) {
  if (!usage || typeof usage !== "object") return {};
  const promptDetails = usage.prompt_tokens_details || usage.input_tokens_details || {};
  const completionDetails = usage.completion_tokens_details || usage.output_tokens_details || {};
  const cacheRead = Number(
    usage.prompt_cache_hit_tokens ?? usage.cached_tokens ?? promptDetails.cached_tokens
      ?? usage.cache_read_input_tokens ?? usage.cacheReadTokens ?? NaN,
  );
  const cacheWrite = Number(
    usage.prompt_cache_creation_input_tokens ?? usage.cache_creation_input_tokens
      ?? promptDetails.cache_write_tokens ?? usage.cacheWriteTokens ?? NaN,
  );
  const reasoning = Number(
    completionDetails.reasoning_tokens ?? usage.reasoning_tokens ?? usage.reasoningTokens ?? NaN,
  );
  const out: { cacheRead?: number; cacheWrite?: number; reasoning?: number } = {};
  if (Number.isFinite(cacheRead) && cacheRead >= 0) out.cacheRead = cacheRead;
  if (Number.isFinite(cacheWrite) && cacheWrite >= 0) out.cacheWrite = cacheWrite;
  if (Number.isFinite(reasoning) && reasoning >= 0) out.reasoning = reasoning;
  return out;
}

export function normalizedUsage(usage, responsesApi) {
  if (!usage || typeof usage !== "object") return null;
  if (!responsesApi) return usage;
  const prompt = Number(usage.input_tokens) || 0;
  const completion = Number(usage.output_tokens) || 0;
  return {
    ...usage,
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: Number(usage.total_tokens) || prompt + completion,
  };
}

function extractResponseItemText(item) {
  if (!item || typeof item !== "object") return "";
  if ((item.type === "output_text" || item.type === "text") && typeof item.text === "string") {
    return item.text;
  }
  if (item.type === "refusal" && typeof item.refusal === "string") {
    return item.refusal;
  }
  if (item.type === "message") {
    if (typeof item.content === "string") return item.content;
    if (Array.isArray(item.content)) {
      let text = "";
      let refusal = "";
      for (const part of item.content) {
        if ((part?.type === "output_text" || part?.type === "text") && typeof part.text === "string") {
          text += part.text;
        } else if (part?.type === "refusal" && typeof part.refusal === "string") {
          refusal += part.refusal;
        }
      }
      return text || refusal;
    }
  }
  return "";
}

function extractResponseReasoningText(item) {
  if (!item || typeof item !== "object" || item.type !== "reasoning") return "";
  const parts: string[] = [];
  if (typeof item.text === "string" && item.text) parts.push(item.text);
  for (const list of [item.summary, item.content]) {
    if (!Array.isArray(list)) continue;
    for (const part of list) {
      if (typeof part === "string" && part) parts.push(part);
      else if (typeof part?.text === "string" && part.text) parts.push(part.text);
    }
  }
  return parts.join("\n");
}

export function messageFromResponses(result, { deepseekFlash = false } = {}) {
  if (result?.error) {
    throw new Error(`模型服务返回错误：${result.error.message || JSON.stringify(result.error)}`);
  }
  if (result?.status === "failed") throw new Error("模型生成失败");
  if (result?.status === "incomplete") {
    const reason = result.incomplete_details?.reason;
    // 长度截断不再终止任务：解析已收到的内容并打 truncated 标记，由 runAgent 决定拦截工具调用
    if (reason !== "max_output_tokens") {
      throw new Error(`模型输出未完成${reason ? `（${reason}）` : ""}`);
    }
  }
  let content = "";
  let reasoning = "";
  const toolCalls = [];
  for (const item of Array.isArray(result?.output) ? result.output : []) {
    const itemText = extractResponseItemText(item);
    if (itemText) {
      content += itemText;
      continue;
    }
    const itemReasoning = extractResponseReasoningText(item);
    if (itemReasoning) {
      reasoning = reasoning ? `${reasoning}\n${itemReasoning}` : itemReasoning;
      continue;
    }
    if (item?.type === "function_call" && item.name) {
      toolCalls.push({
        id: String(item.call_id || (deepseekFlash ? "" : item.id || `call-${toolCalls.length}`)),
        type: "function",
        function: { name: String(item.name), arguments: String(item.arguments || "") },
      });
    }
  }
  if (!content && typeof result?.output_text === "string" && result.output_text) {
    content = result.output_text;
  }
  const message: any = { role: "assistant", content: content || null };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.length) message.tool_calls = toolCalls;
  if (result?.status === "incomplete" && result?.incomplete_details?.reason === "max_output_tokens") {
    message.truncated = true;
  }
  return message;
}

export function responsesPayload({ model, messages, tools, stream, reasoning, deepseekFlash = false }) {
  const input = responsesInput(messages, { deepseekFlash, replayReasoning: deepseekFlash && tools?.length > 0 });
  const payload: any = { model, input, stream };
  if (reasoning) payload.reasoning = reasoning;
  if (tools !== false) {
    payload.tools = responsesTools(tools);
    payload.tool_choice = "auto";
  }
  return payload;
}

export async function readResponsesStream(response, { onText, onUsage, idleTimeoutMs = MODEL_IDLE_TIMEOUT_MS, onReasoning = null, signal = null, deepseekFlash = false }) {
  const reader = response.body.getReader();
  const idleWatch = watchStreamIdle(reader, idleTimeoutMs, signal);
  const decoder = new TextDecoder();
  let content = "";
  let refusal = "";
  let reasoning = "";
  let terminalResponse = null;
  let failure = null;
  const toolCalls = new Map();
  const outputIndexToToolKey = new Map<string, string>();
  const confirmedCalls = new Set<string>();

  const toolKey = (event, item) => {
    // 交错增量可能只有 item_id，开头或结束 item 才给 call_id。按 output_index
    // 合并同一个工具，不能把两种 ID 当作两次调用。
    if (deepseekFlash && event?.output_index !== undefined) return String(event.output_index);
    const explicit = item?.id || event?.item_id || item?.call_id;
    if (explicit) return String(explicit);
    if (event?.output_index !== undefined) {
      return outputIndexToToolKey.get(String(event.output_index)) || String(event.output_index);
    }
    return String(toolCalls.size);
  };
  const storeTool = (event, item, replaceArguments = false) => {
    if (item?.type !== "function_call" && !event?.type?.startsWith("response.function_call_arguments.")) return;
    const key = toolKey(event, item);
    if (deepseekFlash && replaceArguments) confirmedCalls.add(key);
    if (event?.output_index !== undefined) {
      outputIndexToToolKey.set(String(event.output_index), key);
    }
    const current = toolCalls.get(key) || {
      id: String(item?.call_id || (!deepseekFlash && item?.id) || ""),
      type: "function",
      function: { name: String(item?.name || ""), arguments: "" },
    };
    if (item?.call_id || (!deepseekFlash && item?.id)) current.id = String(item.call_id || item.id);
    if (item?.name) current.function.name = String(item.name);
    if (item?.arguments !== undefined) {
      current.function.arguments = replaceArguments ? String(item.arguments || "") : current.function.arguments + String(item.arguments || "");
    }
    toolCalls.set(key, current);
  };

  const applyEvent = (event) => {
    if (!event || typeof event !== "object") return;
    if (event.type === "response.output_text.delta") {
      const piece = typeof event.delta === "string"
        ? event.delta
        : (typeof event.delta?.text === "string" ? event.delta.text : "");
      if (piece) {
        content += piece;
        onText?.(content);
      }
    } else if (event.type === "response.output_text.done" && typeof event.text === "string" && event.text && !content) {
      content = event.text;
      onText?.(content);
    } else if (event.type === "response.refusal.delta" && typeof event.delta === "string") {
      refusal += event.delta;
    } else if (event.type === "response.refusal.done" && typeof event.refusal === "string" && event.refusal && !refusal) {
      refusal = event.refusal;
    } else if (event.type === "response.content_part.done" && event.part) {
      if (!content && (event.part.type === "output_text" || event.part.type === "text") && typeof event.part.text === "string" && event.part.text) {
        content = event.part.text;
        onText?.(content);
      } else if (!refusal && event.part.type === "refusal" && typeof event.part.refusal === "string" && event.part.refusal) {
        refusal = event.part.refusal;
      }
    } else if (/reasoning(_summary)?(_text)?\.delta$/.test(String(event.type || "")) && typeof event.delta === "string") {
      // 推理模型的思考增量（response.reasoning_text.delta / reasoning_summary_text.delta）：
      // 不进正文，单独透出做进度展示
      reasoning += event.delta;
      onReasoning?.(reasoning);
    } else if ((event.type === "response.reasoning_text.done" || event.type === "response.reasoning_summary_text.done") && typeof event.text === "string" && event.text && !reasoning) {
      reasoning = event.text;
      onReasoning?.(reasoning);
    } else if (event.type === "response.output_item.added") {
      storeTool(event, event.item);
    } else if (event.type === "response.output_item.done") {
      storeTool(event, event.item, true);
      if (event.item?.type === "message" && !content) {
        const itemText = extractResponseItemText(event.item);
        if (itemText) {
          content = itemText;
          onText?.(content);
        }
      } else if (event.item?.type === "reasoning" && !reasoning) {
        const itemReasoning = extractResponseReasoningText(event.item);
        if (itemReasoning) {
          reasoning = itemReasoning;
          onReasoning?.(reasoning);
        }
      }
    } else if (event.type === "response.function_call_arguments.delta") {
      storeTool(event, { type: "function_call", arguments: event.delta });
    } else if (event.type === "response.function_call_arguments.done") {
      storeTool(event, { type: "function_call", arguments: event.arguments }, true);
    } else if (["response.completed", "response.incomplete"].includes(event.type)) {
      terminalResponse = event.response || null;
      if (deepseekFlash && event.type === "response.incomplete") terminalResponse = { ...terminalResponse, status: "incomplete" };
    } else if (event.type === "response.failed") {
      failure = event.response?.error || event.error || { message: "模型生成失败" };
      terminalResponse = event.response || null;
    }
  };

  const consumeBlock = (block) => {
    const data = block.split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n")
      .trim();
    if (!data || data === "[DONE]") return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    applyEvent(event);
  };

  const parser = createModelStreamParser(consumeBlock);
  try {
    while (!terminalResponse && !failure) {
      const { done, value } = await reader.read();
      if (done) break;
      idleWatch.reset();
      parser.feed(decoder.decode(value, { stream: true }));
    }
  } finally {
    idleWatch.dispose();
  }
  idleWatch.throwIfTripped();
  parser.finish(decoder.decode());

  if (failure) throw new Error(`模型生成失败：${failure.message || JSON.stringify(failure)}`);
  if (terminalResponse) {
    if (terminalResponse.usage) onUsage?.(normalizedUsage(terminalResponse.usage, true));
    const message = messageFromResponses(terminalResponse, { deepseekFlash });
    // 个别实现终态 response 不含输出文本、思考或工具调用时，用流式增量兜底，避免已收到的内容丢失
    if (!message.content && (content || refusal)) message.content = content || refusal;
    if (!message.reasoning_content && reasoning) message.reasoning_content = reasoning;
    if (!message.tool_calls?.length) {
      if (deepseekFlash && !message.truncated && confirmedCalls.size !== toolCalls.size) {
        throw new Error("DeepSeek 未确认全部工具调用，本批未执行");
      }
      const calls = (deepseekFlash
        ? [...toolCalls.entries()].sort(([a], [b]) => Number(a) - Number(b)).map(([, call]) => call)
        : [...toolCalls.values()]).filter((call) => call.function.name);
      if (calls.length) message.tool_calls = calls;
    }
    return message;
  }
  throw modelTransportError("模型流式响应意外中断，未收到终止事件", "MODEL_STREAM_INTERRUPTED");
}
