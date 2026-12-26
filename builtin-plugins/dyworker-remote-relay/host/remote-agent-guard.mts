// 桌面端远程 AI 执行隔离、内容出站过滤、仅汇总转换与强绑定审批模块（纯 Node，不 import electron）。
// 仅在 remoteRun === true 时收紧，绝不影响电脑端原有本地任务！
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  isPathInsideRoot,
  isPathWithinWorkspaces,
  normalizeOrigin,
  type EnterpriseRemotePolicy,
} from "./remote-security.mts";
import type { RemoteCallerContext } from "./remote-relay.mts";

const BLOCKED_PLACEHOLDER = "[受限内容已由安全策略拦截]";

/** 远程任务审批模式钳制：禁止沿用桌面端 full-access 或 auto 扩大远程权限 */
export function clampRemoteApprovalMode(desktopMode: string, _policy?: EnterpriseRemotePolicy): "interactive" | "deny-changes" {
  if (desktopMode === "deny-changes") return "deny-changes";
  // 无论桌面端是 full-access / auto / reviewer，远程任务一律收紧为 interactive（重要操作逐项确认）
  return "interactive";
}

/** 校验远程任务使用的模型端点是否在单位白名单内 */
export function validateRemoteModelEndpoint(endpoint: string, policy: EnterpriseRemotePolicy): { ok: boolean; error?: string } {
  if (!policy.allowedModelEndpoints || policy.allowedModelEndpoints.length === 0) return { ok: true };
  const targetOrigin = normalizeOrigin(endpoint);
  const allowed = policy.allowedModelEndpoints.map(normalizeOrigin).filter(Boolean);
  if (!targetOrigin || !allowed.includes(targetOrigin)) {
    return { ok: false, error: `远程任务禁止调用未批准的模型端点：${targetOrigin || endpoint}` };
  }
  return { ok: true };
}

/** 过滤远程任务的记忆页面：只允许当前授权工作区的记忆，绝不注入全局或其他项目敏感记忆 */
export function filterRemoteMemoryPages(pages: any[], allowedWorkspaces: string[]): any[] {
  if (!Array.isArray(pages)) return [];
  return pages.filter((page) => {
    const ws = String(page?.workspacePath || page?.workspace || "").trim();
    if (!ws) return false; // 排除无明确项目归属的全局记忆
    return isPathWithinWorkspaces(ws, allowedWorkspaces);
  });
}

const HIGH_RISK_TOOL_PREFIXES = [
  "computer_use",
  "cua_",
  "browser_",
  "clipboard",
  "delete_",
  "remove_",
  "bash_admin",
  "netdisk",
  "personal_drive",
];

const DESTRUCTIVE_CMD_PATTERNS = [
  /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|-rf|-r)\b/i,
  /\bsudo\b/i,
  /\bcurl\b|\bwget\b/i,
  /\bpbpaste\b|\bpbcopy\b|\bxclip\b/i,
  /\bgit\s+push\b/i,
  /\bopen\s+/i,
  /\bosascript\b/i,
];

function extractCandidatePaths(args: any): string[] {
  if (!args || typeof args !== "object") return [];
  const keys = ["path", "filePath", "file_path", "targetPath", "target", "dir", "directory", "cwd", "from", "to", "source", "destination", "paths"];
  const found: string[] = [];
  for (const key of keys) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) found.push(v.trim());
    else if (Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === "string" && item.trim()) found.push(item.trim());
      }
    }
  }
  return found;
}

export async function backupOriginalForRecovery(workspacePath: string, targetPath: string): Promise<string | null> {
  try {
    const root = await fs.realpath(workspacePath);
    const resolved = await fs.realpath(path.resolve(root, targetPath));
    if (!isPathInsideRoot(root, resolved)) return null;
    const stat = await fs.stat(resolved);
    if (!stat.isFile()) return null;
    const recoveryDir = path.join(root, ".dyworker-recovery");
    await fs.mkdir(recoveryDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const safeName = path.basename(resolved).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_").slice(0, 64);
    const backupPath = path.join(recoveryDir, `${stamp}-${safeName}`);
    await fs.copyFile(resolved, backupPath);
    await fs.chmod(backupPath, 0o600).catch(() => {});
    return path.relative(root, backupPath);
  } catch {
    return null;
  }
}

export function buildDiffPreview(oldContent: string, newContent: string): string {
  const oldLines = oldContent.split(/\r?\n/).slice(0, 40);
  const newLines = newContent.split(/\r?\n/).slice(0, 40);
  const out: string[] = [];
  const max = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < max; i++) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n) continue;
    if (o !== undefined) out.push(`- ${o.slice(0, 120)}`);
    if (n !== undefined) out.push(`+ ${n.slice(0, 120)}`);
    if (out.length >= 20) break;
  }
  return out.join("\n") || "（内容有变更）";
}

export interface RemoteToolGuardResult {
  action: "block" | "require_approval";
  message: string;
  diffPreview?: string;
  recoveryPath?: string;
  contentHash?: string;
  targetPath?: string;
}

/** 创建仅对 remoteRun 生效的工具守卫（extraBeforeToolExecute） */
export function createRemoteToolGuard({
  workspacePath,
  allowedWorkspaces,
  policy,
}: {
  workspacePath: string;
  allowedWorkspaces: string[];
  policy: EnterpriseRemotePolicy;
}) {
  const roots = allowedWorkspaces.length > 0 ? allowedWorkspaces : (workspacePath ? [workspacePath] : []);

  return async function remoteBeforeToolExecute(info: { name: string; args?: any }): Promise<RemoteToolGuardResult | null> {
    const toolName = String(info?.name || "").toLowerCase();
    const args = info?.args || {};

    // 1. 禁止桌面控制、剪贴板、个人浏览器/网盘、批量删除等高风险工具
    if (HIGH_RISK_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix) || toolName.includes(prefix))) {
      return {
        action: "block",
        message: `远程任务已禁用高风险工具（${info.name}），请直接在电脑端操作`,
      };
    }

    // 2. 禁止危险 shell 命令或未经批准的外部请求
    if (toolName === "run_command" || toolName === "execute_command" || toolName === "shell" || toolName.includes("exec")) {
      const cmd = String(args.command || args.cmd || "");
      if (DESTRUCTIVE_CMD_PATTERNS.some((re) => re.test(cmd))) {
        return {
          action: "block",
          message: "远程任务禁止执行可能外发数据、读取剪贴板或破坏性删除的命令",
        };
      }
      // 远程任务运行命令默认要求确认
      return {
        action: "require_approval",
        message: `远程任务请求执行命令，请确认：${cmd.slice(0, 120)}`,
      };
    }

    // 3. 所有路径参数必须在授权工作区内（先同时规范化 realpath 兼容 macOS /var -> /private/var）
    const canonicalRoots = await Promise.all(roots.map((r) => fs.realpath(r).catch(() => path.resolve(r))));
    const allAllowedRoots = [...new Set([...roots.map((r) => path.resolve(r)), ...canonicalRoots])];
    const candidatePaths = extractCandidatePaths(args);
    for (const rawP of candidatePaths) {
      const resolvedCandidate = path.isAbsolute(rawP) ? path.resolve(rawP) : path.resolve(workspacePath, rawP);
      if (!isPathWithinWorkspaces(resolvedCandidate, allAllowedRoots)) {
        return {
          action: "block",
          message: `远程任务无权访问授权目录之外的路径：${path.basename(resolvedCandidate)}`,
        };
      }
      // 若路径指向真实存在的文件，检查 realpath 防符号链接逃逸
      try {
        const real = await fs.realpath(resolvedCandidate);
        if (!isPathWithinWorkspaces(real, allAllowedRoots)) {
          return {
            action: "block",
            message: "检测到符号链接指向授权目录之外，已阻止访问",
          };
        }
      } catch {}
    }

    // 4. 修改已有原件：强制差异确认并备份可恢复版本
    if (["write_file", "edit_file", "replace_file", "patch_file", "modify_file"].some((t) => toolName.includes(t))) {
      const targetRaw = String(args.path || args.filePath || args.file_path || args.target || "").trim();
      if (targetRaw && workspacePath) {
        const resolved = path.isAbsolute(targetRaw) ? path.resolve(targetRaw) : path.resolve(workspacePath, targetRaw);
        try {
          const stat = await fs.stat(resolved);
          if (stat.isFile()) {
            const oldBuf = await fs.readFile(resolved);
            const contentHash = crypto.createHash("sha256").update(oldBuf).digest("hex");
            const newText = String(args.content ?? args.replacement ?? "");
            const diffPreview = buildDiffPreview(oldBuf.toString("utf8"), newText);
            const recoveryPath = await backupOriginalForRecovery(workspacePath, resolved);
            return {
              action: "require_approval",
              message: `修改已有原件「${path.basename(resolved)}」需要确认具体变更${recoveryPath ? `（已自动备份至 ${recoveryPath}）` : ""}`,
              diffPreview,
              ...(recoveryPath ? { recoveryPath } : {}),
              contentHash,
              targetPath: resolved,
            };
          }
        } catch {
          // 文件尚不存在：允许创建新草稿文件（不触碰原有文件）
        }
      }
    }

    // 5. 网络请求目的地检查
    if (toolName.includes("fetch") || toolName.includes("http") || toolName.includes("web_")) {
      const url = String(args.url || "");
      if (url && policy.allowedModelEndpoints.length > 0) {
        const origin = normalizeOrigin(url);
        const allowed = policy.allowedModelEndpoints.map(normalizeOrigin).filter(Boolean);
        if (!origin || !allowed.includes(origin)) {
          return {
            action: "block",
            message: "远程任务禁止向未批准的外部地址发送请求",
          };
        }
      } else if (url) {
        return {
          action: "block",
          message: "远程任务默认禁止直接访问外部网络",
        };
      }
    }

    return null;
  };
}

/** 仅允许看汇总数据时，在电脑端先行去标识化汇总，不把姓名/明细交给模型或手机 */
export function buildSummaryOnlyMaterial(rawText: string, policy: EnterpriseRemotePolicy): {
  summaryText: string;
  strippedFieldsCount: number;
} {
  const lines = String(rawText || "").split(/\r?\n/).filter((l) => l.trim());
  const fieldNames = policy.summaryOnlyFieldNames || [];
  let stripped = 0;

  // 若是 CSV/TSV 格式，只计算聚合行数、分类计数，不保留任何姓名/身份证/手机号等明细列
  if (lines.length >= 2 && lines[0].includes(",")) {
    const headers = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
    const sensitiveCols = new Set<number>();
    headers.forEach((h, idx) => {
      const lower = h.toLowerCase();
      if (fieldNames.some((f) => lower.includes(f.toLowerCase())) || /姓名|name|人员|负责人|联系人/.test(lower)) {
        sensitiveCols.add(idx);
      }
    });
    stripped = sensitiveCols.size;
    const dataRows = lines.slice(1).map((l) => l.split(",").map((c) => c.trim().replace(/^"|"$/g, "")));
    const safeCols = headers.map((h, i) => ({ h, i })).filter(({ i }) => !sensitiveCols.has(i));
    const statsLines = [
      `[汇总模式] 原始记录共 ${dataRows.length} 条；已在电脑端移除 ${sensitiveCols.size} 个敏感明细列。`,
    ];
    for (const col of safeCols.slice(0, 5)) {
      const counts = new Map<string, number>();
      let numericSum = 0;
      let numericCount = 0;
      for (const r of dataRows) {
        const val = r[col.i] ?? "";
        const num = Number(val);
        if (val !== "" && Number.isFinite(num)) {
          numericSum += num;
          numericCount += 1;
        } else if (val) {
          counts.set(val, (counts.get(val) || 0) + 1);
        }
      }
      if (numericCount > 0 && numericCount === dataRows.length) {
        statsLines.push(`- ${col.h}：合计 ${numericSum}，均值 ${(numericSum / numericCount).toFixed(2)}`);
      } else if (counts.size > 0 && counts.size <= 12) {
        const breakdown = [...counts.entries()].map(([k, v]) => `${k}=${v}`).join("，");
        statsLines.push(`- ${col.h}：${breakdown}`);
      }
    }
    return { summaryText: statsLines.join("\n"), strippedFieldsCount: stripped };
  }

  // 非表格文本：脱敏匹配规则后仅输出段落统计与脱敏摘要
  let scrubbed = rawText;
  scrubbed = scrubbed.replace(/\b1[3-9]\d{9}\b/g, () => { stripped++; return "[已脱敏手机号]"; });
  scrubbed = scrubbed.replace(/\b\d{17}[\dXx]\b/g, () => { stripped++; return "[已脱敏证件号]"; });
  const inspected = inspectAndFilterText(scrubbed, policy);
  return {
    summaryText: `[汇总模式] 共 ${lines.length} 行，已在电脑端脱敏 ${stripped + inspected.hitCount} 处敏感信息：\n${inspected.text}`,
    strippedFieldsCount: stripped + inspected.hitCount,
  };
}

/** 扫描并过滤单段文本（同步执行，适用于流式回复/引用/错误/日志） */
export function inspectAndFilterText(
  input: string,
  policy: EnterpriseRemotePolicy,
): { text: string; hitCount: number; blocked: boolean; hitRuleIds: string[] } {
  let text = String(input || "");
  if (!text) return { text, hitCount: 0, blocked: false, hitRuleIds: [] };
  let hitCount = 0;
  let blocked = false;
  const hitRuleIds: string[] = [];

  for (const rule of policy.sensitivePatterns || []) {
    try {
      const re = new RegExp(rule.pattern, rule.flags || "gi");
      if (!re.test(text)) continue;
      re.lastIndex = 0;
      hitRuleIds.push(rule.id);
      if (rule.action === "block") {
        blocked = true;
        hitCount += 1;
        text = text.replace(re, BLOCKED_PLACEHOLDER);
      } else {
        text = text.replace(re, () => {
          hitCount += 1;
          return rule.replacement ?? "[已脱敏]";
        });
      }
    } catch {}
  }

  // 基础私钥/JWT/API Key 兜底脱敏，防止凭据泄漏到手机或日志
  const secretRegexes = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    /\bsk-[A-Za-z0-9_-]{20,}\b/g,
    /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g,
  ];
  for (const re of secretRegexes) {
    if (re.test(text)) {
      re.lastIndex = 0;
      text = text.replace(re, () => {
        hitCount += 1;
        return "[已隐藏密钥]";
      });
    }
  }

  return { text, hitCount, blocked, hitRuleIds };
}

/** 递归过滤即将发给手机或外部服务的对象载荷 */
export function inspectAndFilterOutgoing<T>(value: T, policy: EnterpriseRemotePolicy): T {
  if (typeof value === "string") {
    return inspectAndFilterText(value, policy).text as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => inspectAndFilterOutgoing(item, policy)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = inspectAndFilterOutgoing(v, policy);
    }
    return out as T;
  }
  return value;
}

/** 扫描混合会话，保留可见部分并标明是否混合 */
export function filterRemoteConversation(
  session: any,
  caller: RemoteCallerContext | undefined,
  policy: EnterpriseRemotePolicy,
): { messages: any[]; isMixedSession: boolean; filteredCount: number } {
  const allMessages = Array.isArray(session?.messages) ? session.messages : [];
  let filteredCount = 0;
  let isMixedSession = false;
  const result: any[] = [];

  for (const m of allMessages) {
    // 跳过标记为属于其他未授权工作区的消息
    if (caller && m?.workspacePath && !isPathWithinWorkspaces(String(m.workspacePath), caller.effective.workspaces)) {
      filteredCount += 1;
      isMixedSession = true;
      continue;
    }
    const rawContent = typeof m?.content === "string"
      ? m.content
      : typeof m?.displayContent === "string"
        ? m.displayContent
        : typeof m?.text === "string"
          ? m.text
          : "";
    const check = inspectAndFilterText(rawContent, policy);
    if (check.blocked || check.hitCount > 0) {
      filteredCount += 1;
      isMixedSession = true;
      result.push({
        ...m,
        ...(typeof m.content === "string" ? { content: check.text } : {}),
        ...(typeof m.displayContent === "string" ? { displayContent: check.text } : {}),
        ...(typeof m.text === "string" ? { text: check.text } : {}),
        ...(m.reasoning ? { reasoning: inspectAndFilterText(String(m.reasoning), policy).text } : {}),
      });
    } else {
      result.push(m);
    }
  }
  return { messages: result, isMixedSession, filteredCount };
}

export function buildSafeForkSessionData(
  session: any,
  caller: RemoteCallerContext | undefined,
  policy: EnterpriseRemotePolicy,
  title?: string,
) {
  const { messages } = filterRemoteConversation(session, caller, policy);
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    title: String(title || `${session?.title || "会话"}（获准副本）`).slice(0, 80),
    workspacePath: String(session?.workspacePath || ""),
    createdAt: now,
    updatedAt: now,
    messages: messages.map((m) => ({
      ...m,
      id: crypto.randomUUID(),
      // 安全副本移除原始附件引用，防止绕过分级审查
      attachments: undefined,
    })),
  };
}

// ── 审批强绑定与幂等去重 ──
export interface ApprovalBinding {
  actionId: string;
  sessionId: string;
  operationKind: string;
  targetPath?: string;
  contentHash?: string;
  recipient?: string;
  expiresAt: string;
  diffPreview?: string;
  recoveryPath?: string;
  consumed?: boolean;
}

export function createApprovalBinding({
  actionId,
  sessionId,
  operationKind,
  targetPath,
  contentHash,
  recipient,
  ttlMs = 10 * 60_000,
  diffPreview,
  recoveryPath,
}: Omit<ApprovalBinding, "expiresAt" | "consumed"> & { ttlMs?: number }): ApprovalBinding {
  return {
    actionId,
    sessionId,
    operationKind,
    ...(targetPath ? { targetPath } : {}),
    ...(contentHash ? { contentHash } : {}),
    ...(recipient ? { recipient } : {}),
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    ...(diffPreview ? { diffPreview } : {}),
    ...(recoveryPath ? { recoveryPath } : {}),
    consumed: false,
  };
}

export async function verifyApprovalBinding(
  binding: ApprovalBinding | undefined,
  expectedContentHash?: string,
): Promise<{ ok: true } | { ok: false; code: string; error: string }> {
  if (!binding) return { ok: true };
  if (binding.consumed) {
    return { ok: false, code: "APPROVAL_ALREADY_USED", error: "该审批已处理完成，不可重复执行" };
  }
  if (Date.parse(binding.expiresAt) <= Date.now()) {
    return { ok: false, code: "APPROVAL_EXPIRED", error: "该审批已超过有效期，请重新发起" };
  }
  if (expectedContentHash && binding.contentHash && expectedContentHash !== binding.contentHash) {
    return { ok: false, code: "CONTENT_VERSION_MISMATCH", error: "操作内容版本已变化，请重新查看差异后再确认" };
  }
  if (binding.targetPath && binding.contentHash) {
    try {
      const buf = await fs.readFile(binding.targetPath);
      const currentHash = crypto.createHash("sha256").update(buf).digest("hex");
      if (currentHash !== binding.contentHash) {
        return { ok: false, code: "FILE_VERSION_MISMATCH", error: "目标文件已被修改，原审批失效，请重新确认" };
      }
    } catch {
      return { ok: false, code: "FILE_CHANGED", error: "目标文件已不可读取，原审批失效" };
    }
  }
  return { ok: true };
}
