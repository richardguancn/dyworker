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

export type RemoteFileAccessInspector = (resolvedFilePath: string) => Promise<{
  blocked: boolean;
  summaryOnly: boolean;
  reason?: string;
  summaryText?: string;
}>;

/** 创建仅对 remoteRun 生效的工具守卫（extraBeforeToolExecute） */
export function createRemoteToolGuard({
  workspacePath,
  allowedWorkspaces,
  policy,
  inspectFileAccess,
}: {
  workspacePath: string;
  allowedWorkspaces: string[];
  policy: EnterpriseRemotePolicy;
  inspectFileAccess?: RemoteFileAccessInspector;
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
      // 若路径指向真实存在的文件，检查 realpath 防符号链接逃逸及分级/仅汇总保护
      try {
        const real = await fs.realpath(resolvedCandidate);
        if (!isPathWithinWorkspaces(real, allAllowedRoots)) {
          return {
            action: "block",
            message: "检测到符号链接指向授权目录之外，已阻止访问",
          };
        }
        if (
          inspectFileAccess
          && /(read|view|open|cat|grep|search|find|inspect|load|stat|list)/i.test(toolName)
        ) {
          const stat = await fs.stat(real).catch(() => null);
          if (stat?.isFile()) {
            const access = await inspectFileAccess(real);
            if (access.blocked) {
              return {
                action: "block",
                message: access.reason || "该文件受安全策略保护，禁止远程 AI 读取",
              };
            }
            if (access.summaryOnly) {
              return {
                action: "block",
                message: `该文件受「仅汇总」策略保护，禁止直接读取原始明细。以下为电脑端生成的安全汇总：\n${access.summaryText || access.reason || "无法自动安全汇总"}`,
              };
            }
          }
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

const IDENTIFIER_OR_DETAIL_HEADER_RE =
  /姓名|名字|name|人员|个人|客户|企业|单位|公司|负责人|联系人|编号|工号|学号|单号|账号|账户|户名|证件|身份证|明细|备注|说明|手机|电话|住址|地址|邮箱|id|code|card|phone|tel|mobile|mail|address|desc|note/i;

const UNSAFE_CATEGORY_VALUE_RE = /[A-Za-z]{2,}\d{2,}|\d{3,}/;

function isIdentifierOrDetailHeader(header: string, restrictedFieldNames: string[]): boolean {
  const norm = String(header || "").trim().toLowerCase();
  if (!norm) return true;
  if (IDENTIFIER_OR_DETAIL_HEADER_RE.test(norm)) return true;
  return restrictedFieldNames.some((f) => {
    const clean = String(f || "").trim().toLowerCase();
    return clean && (norm === clean || norm.includes(clean));
  });
}

function isSafeCategoryValue(val: string): boolean {
  const clean = String(val || "").trim();
  if (!clean || clean.length > 16) return false;
  if (UNSAFE_CATEGORY_VALUE_RE.test(clean)) return false;
  return true;
}

function parseSimpleCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(field.trim());
      field = "";
    } else {
      field += ch;
    }
  }
  cells.push(field.trim());
  return cells;
}

export function summarizeStructuredTable(
  allRows: string[][],
  sheetName: string,
  restrictedFieldNames: string[] = [],
): {
  summaryRows: string[][];
  summaryText: string;
  redactedColumns: string[];
  totalRows: number;
  totalColumns: number;
} {
  if (!Array.isArray(allRows) || allRows.length === 0) {
    const summaryRows = [
      ["工作表", sheetName || "未命名表格"],
      ["总记录数", "0 条"],
      ["说明", "表格为空，无可用统计数据"],
    ];
    return {
      summaryRows,
      summaryText: `[汇总模式] ${sheetName || "未命名表格"}：表格为空（0 条记录）。`,
      redactedColumns: [],
      totalRows: 0,
      totalColumns: 0,
    };
  }
  const headers = (allRows[0] || []).map((h) => String(h ?? "").trim());
  const dataRows = allRows.slice(1).filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? "").trim() !== ""));
  const redactedColumns: string[] = [];
  const safeCols: Array<{ header: string; index: number }> = [];
  headers.forEach((h, idx) => {
    if (isIdentifierOrDetailHeader(h, restrictedFieldNames)) {
      if (h) redactedColumns.push(h);
    } else {
      safeCols.push({ header: h || `列${idx + 1}`, index: idx });
    }
  });

  const summaryRows: string[][] = [
    ["工作表", sheetName || "表格资料"],
    ["总记录数", `${dataRows.length} 条`],
    ["原始列数", `${headers.length} 列（已剥离 ${redactedColumns.length} 个明细/标识列）`],
  ];
  const statsLines: string[] = [
    `[汇总模式] ${sheetName || "表格资料"}：原始记录共 ${dataRows.length} 条；已在电脑端剥离 ${redactedColumns.length} 个明细/标识列，仅返回聚合统计结果。`,
  ];

  for (const col of safeCols.slice(0, 12)) {
    const values = dataRows
      .map((r) => String(r[col.index] ?? "").trim())
      .filter((v) => v !== "");
    if (values.length === 0) {
      summaryRows.push([`维度概览 · ${col.header}`, "全部为空"]);
      statsLines.push(`- ${col.header}：全部为空`);
      continue;
    }
    const nums = values.map((v) => Number(v));
    const allNumeric = nums.every((n) => Number.isFinite(n));
    if (allNumeric) {
      const sum = nums.reduce((acc, n) => acc + n, 0);
      const mean = sum / nums.length;
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      const sumStr = Number.isInteger(sum) ? String(sum) : sum.toFixed(2);
      const minStr = Number.isInteger(min) ? String(min) : min.toFixed(2);
      const maxStr = Number.isInteger(max) ? String(max) : max.toFixed(2);
      const detail = `有效 ${nums.length} 条，合计 ${sumStr}，均值 ${mean.toFixed(2)}，范围 ${minStr} ~ ${maxStr}`;
      summaryRows.push([`数值汇总 · ${col.header}`, detail]);
      statsLines.push(`- ${col.header}：${detail}`);
      continue;
    }
    const counts = new Map<string, number>();
    for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
    const distinctKeys = [...counts.keys()];
    const distinctCount = distinctKeys.length;
    const lowCardinality = distinctCount >= 1 && distinctCount <= 12 && (dataRows.length < 3 || distinctCount < dataRows.length);
    const allSafeValues = distinctKeys.every((k) => isSafeCategoryValue(k));
    if (lowCardinality && allSafeValues) {
      const breakdown = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([k, c]) => `${k} ${c} 条`)
        .join("，");
      summaryRows.push([`分类分布 · ${col.header}`, breakdown]);
      statsLines.push(`- ${col.header}：${breakdown}`);
    } else {
      const detail = `共 ${distinctCount} 个不同取值（高基数或含编号，已隐藏明细）`;
      summaryRows.push([`维度概览 · ${col.header}`, detail]);
      statsLines.push(`- ${col.header}：${detail}`);
    }
  }

  return {
    summaryRows,
    summaryText: statsLines.join("\n"),
    redactedColumns,
    totalRows: dataRows.length,
    totalColumns: headers.length,
  };
}

/** 仅允许看汇总数据时，在电脑端先行聚合统计，绝不把原文明细交给模型或手机 */
export function buildSummaryOnlyMaterial(
  rawText: string,
  policy: EnterpriseRemotePolicy,
  displayName = "文本资料",
): {
  summaryText: string;
  strippedFieldsCount: number;
} {
  const cleanText = String(rawText || "");
  const trimmed = cleanText.trim();
  const fieldNames = policy.summaryOnlyFieldNames || [];

  // 1. JSON 对象数组：提取表头后走结构化表格汇总
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => item && typeof item === "object" && !Array.isArray(item))) {
        const keySet = new Set<string>();
        for (const row of parsed) {
          for (const k of Object.keys(row)) keySet.add(k);
        }
        const headers = [...keySet];
        const rows = [
          headers,
          ...parsed.map((row) => headers.map((h) => {
            const v = (row as Record<string, any>)[h];
            return v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
          })),
        ];
        const table = summarizeStructuredTable(rows, displayName, fieldNames);
        return { summaryText: table.summaryText, strippedFieldsCount: table.redactedColumns.length };
      }
    } catch {
      // 不是合法 JSON 数组时按非结构化文本处理
    }
  }

  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim());
  // 2. CSV / TSV 表格：按分隔符解析后走结构化表格汇总
  if (lines.length >= 2) {
    const commaCount = (lines[0].match(/,/g) || []).length;
    const tabCount = (lines[0].match(/\t/g) || []).length;
    if (commaCount >= 1 || tabCount >= 1) {
      const delimiter = tabCount > commaCount ? "\t" : ",";
      const rows = lines.map((line) => parseSimpleCsvLine(line, delimiter));
      const colLen = rows[0].length;
      if (colLen >= 2 && rows.slice(1).every((r) => r.length >= colLen - 1)) {
        const table = summarizeStructuredTable(rows, displayName, fieldNames);
        return { summaryText: table.summaryText, strippedFieldsCount: table.redactedColumns.length };
      }
    }
  }

  // 3. 非结构化自由文本：绝不返回原文段落，仅输出安全规模统计与受限说明
  const charCount = cleanText.replace(/\s+/g, "").length;
  const byteCount = Buffer.byteLength(cleanText, "utf8");
  return {
    summaryText: [
      `[汇总模式] 该文件受「仅汇总」策略保护，未向手机或远程模型传输原始正文。`,
      `- 文件：${displayName}`,
      `- 规模：共 ${lines.length} 个非空行，约 ${charCount} 个字符（${byteCount} 字节）`,
      `- 原因：非结构化文本无法在电脑端自动剥离全部人名、编号及逐条明细；如需查看详细内容，请在电脑端打开或申请单次审批。`,
    ].join("\n"),
    strippedFieldsCount: 1,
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

/** 扫描混合会话，保留可见部分并标明是否混合；一旦发现异项目消息，同时剔除来源不清（无 workspacePath）的旧消息与异项目附件 */
export function filterRemoteConversation(
  session: any,
  caller: RemoteCallerContext | undefined,
  policy: EnterpriseRemotePolicy,
): { messages: any[]; isMixedSession: boolean; filteredCount: number } {
  const allMessages = Array.isArray(session?.messages) ? session.messages : [];
  const hasForeignWorkspace = Boolean(
    caller
    && allMessages.some((m) => m?.workspacePath && !isPathWithinWorkspaces(String(m.workspacePath), caller.effective.workspaces)),
  );
  let filteredCount = 0;
  let isMixedSession = hasForeignWorkspace;
  const result: any[] = [];

  for (const m of allMessages) {
    if (caller) {
      const msgWs = m?.workspacePath ? String(m.workspacePath).trim() : "";
      if (msgWs && !isPathWithinWorkspaces(msgWs, caller.effective.workspaces)) {
        filteredCount += 1;
        isMixedSession = true;
        continue;
      }
      if (hasForeignWorkspace && !msgWs) {
        filteredCount += 1;
        isMixedSession = true;
        continue;
      }
    }

    let nextMsg = m;
    // 混合会话中剥离历史执行工具链，防止工具输出夹带异项目内容
    if (hasForeignWorkspace && nextMsg?.executedMessages !== undefined) {
      nextMsg = { ...nextMsg, executedMessages: undefined };
    } else if (!hasForeignWorkspace && Array.isArray(nextMsg?.executedMessages)) {
      nextMsg = { ...nextMsg, executedMessages: inspectAndFilterOutgoing(nextMsg.executedMessages, policy) };
    }

    // 过滤指向明确未授权目录的附件引用（保留授权工作区与隔离收件区附件）
    if (caller && Array.isArray(nextMsg?.attachments) && nextMsg.attachments.length > 0) {
      const allowedAtts = nextMsg.attachments.filter((att: any) => {
        const attPath = String(att?.path || "").trim();
        if (!attPath) return false;
        if (attPath.includes(`${path.sep}remote-inbox-uploads${path.sep}`) || attPath.includes("/remote-inbox-uploads/")) {
          return true;
        }
        return isPathWithinWorkspaces(attPath, caller.effective.workspaces);
      });
      if (allowedAtts.length !== nextMsg.attachments.length) {
        filteredCount += nextMsg.attachments.length - allowedAtts.length;
        isMixedSession = true;
        nextMsg = { ...nextMsg, attachments: allowedAtts };
      }
    }

    const contentIsArray = Array.isArray(nextMsg?.content);
    const rawContent = typeof nextMsg?.content === "string"
      ? nextMsg.content
      : typeof nextMsg?.displayContent === "string"
        ? nextMsg.displayContent
        : typeof nextMsg?.text === "string"
          ? nextMsg.text
          : "";
    const check = inspectAndFilterText(rawContent, policy);
    if (check.blocked || check.hitCount > 0 || contentIsArray) {
      if (check.blocked || check.hitCount > 0) {
        filteredCount += 1;
        isMixedSession = true;
      }
      result.push({
        ...nextMsg,
        ...(typeof nextMsg.content === "string"
          ? { content: inspectAndFilterText(nextMsg.content, policy).text }
          : contentIsArray
            ? { content: inspectAndFilterOutgoing(nextMsg.content, policy) }
            : {}),
        ...(typeof nextMsg.displayContent === "string"
          ? { displayContent: inspectAndFilterText(nextMsg.displayContent, policy).text }
          : {}),
        ...(typeof nextMsg.text === "string"
          ? { text: inspectAndFilterText(nextMsg.text, policy).text }
          : {}),
        ...(nextMsg.reasoning ? { reasoning: inspectAndFilterText(String(nextMsg.reasoning), policy).text } : {}),
      });
    } else {
      result.push(nextMsg);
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
