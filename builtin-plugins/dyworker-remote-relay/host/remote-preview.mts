// 桌面端远程安全文件预览、分级鉴权、安全附件收件与外发审批模块（纯 Node，不 import electron）。
// 核心原则：
// - 列表、搜索、附件、缩略图、预览共用同一套授权与资料分级检查
// - 电脑端按页/按需生成安全预览，绝不将“仅预览”降级为传原件
// - .docx/.pptx/.xlsx 剥离隐藏表、隐藏行列、批注、修订删除记录、演讲者备注与文档属性
// - .pdf 经 pdfjs-dist 按页提取文本，绝不传出 %PDF- 原件二进制流
// - HTML/SVG 消毒脚本、事件处理器、iframe 与外网资源
// - 手机上传附件严格校验类型/魔数/大小，存入任务收件区且禁止覆盖与执行
// - 未接入可信审批源时，原件下载/外发保持关闭；申请人绝不能自批
import AdmZip from "adm-zip";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  CLASSIFICATION_RANK,
  DEFAULT_PERSONAL_POLICY,
  isPathInsideRoot,
  isPathWithinWorkspaces,
  normalizeClassification,
  type EnterpriseRemotePolicy,
  type RemoteClassification,
} from "./remote-security.mts";
import { buildSummaryOnlyMaterial, summarizeStructuredTable } from "./remote-agent-guard.mts";
import type { RemoteCallerContext } from "./remote-relay.mts";

export const MAX_UPLOAD_FILES = 5;
export const MAX_SINGLE_UPLOAD_BYTES = 6 * 1024 * 1024;
export const MAX_TOTAL_UPLOAD_BYTES = 8 * 1024 * 1024;
const TEXT_SEGMENT_CHARS = 12_000;
const DEFAULT_SHEET_ROWS = 50;
const MAX_SHEET_ROWS = 200;

export interface FileClassificationManifest {
  defaultLevel?: RemoteClassification;
  rules?: Array<{
    prefix?: string;
    pattern?: string;
    level: RemoteClassification;
    summaryOnly?: boolean;
  }>;
  summaryOnlyFields?: string[];
}

export interface FileFingerprint {
  size: number;
  mtimeMs: number;
  ino: number;
}

export interface SafeFilePreviewResult {
  path: string;
  name: string;
  size: number;
  mimeType: string;
  previewMode:
    | "text-segments"
    | "document-pages"
    | "spreadsheet-table"
    | "pdf-page"
    | "image-preview"
    | "static-html"
    | "unsupported";
  classification: RemoteClassification;
  summaryOnly?: boolean;
  page?: number;
  totalPages?: number;
  content?: string;
  language?: string;
  sheets?: Array<{ index: number; name: string; rowCount: number; columnCount: number }>;
  activeSheetIndex?: number;
  headers?: string[];
  rows?: string[][];
  rowOffset?: number;
  rowLimit?: number;
  totalRows?: number;
  redactedColumns?: string[];
  outline?: Array<{ title: string; page: number }>;
  searchMatches?: Array<{ page: number; snippet: string }>;
  dataBase64?: string;
  isSVG?: boolean;
  echartsCharts?: Array<{ containerId?: string; option: Record<string, unknown> }>;
  hasDynamicCharts?: boolean;
  reason?: string;
  allowDownload: boolean;
  allowShare: boolean;
  allowCopy: boolean;
  previewOnly: true;
  fileVersionHash: string;
  watermark?: { enabled: boolean; text: string };
}

const SENSITIVE_NAME_PATTERNS = [
  /^\.env($|\.)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.keystore$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /credentials(\.json)?$/i,
  /\.dyworker-classification\.json$/i,
  /\.dyworker-recovery$/i,
];

const BLOCKED_UPLOAD_EXTENSIONS = new Set([
  ".sh", ".bash", ".zsh", ".fish", ".command", ".exe", ".dll", ".so", ".dylib",
  ".bat", ".cmd", ".ps1", ".vbs", ".wsf", ".scr", ".com", ".msi", ".app", ".dmg",
  ".pkg", ".deb", ".rpm", ".apk", ".ipa", ".jar", ".class", ".js", ".mjs", ".cjs",
  ".ts", ".mts", ".cts", ".py", ".rb", ".pl", ".php", ".go", ".wasm", ".bin",
]);

const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp",
  ".pdf", ".txt", ".md", ".csv", ".tsv", ".json", ".rtf",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".log",
]);

export function isSensitivePathSegment(relPath: string): boolean {
  const parts = String(relPath || "").split(/[\\/]+/).filter(Boolean);
  for (const part of parts) {
    if (part === ".git" || part === "node_modules" || part === ".ssh" || part === ".gnupg") return true;
    if (SENSITIVE_NAME_PATTERNS.some((re) => re.test(part))) return true;
  }
  return false;
}

export function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".txt": "text/plain",
    ".log": "text/plain",
    ".ini": "text/plain",
    ".conf": "text/plain",
    ".json": "application/json",
    ".echarts": "application/json",
    ".jsonl": "application/x-ndjson",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".cjs": "text/javascript",
    ".ts": "text/typescript",
    ".tsx": "text/typescript",
    ".mts": "text/typescript",
    ".py": "text/x-python",
    ".swift": "text/x-swift",
    ".css": "text/css",
    ".html": "text/html",
    ".htm": "text/html",
    ".xhtml": "text/html",
    ".xml": "application/xml",
    ".svg": "image/svg+xml",
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
    ".toml": "application/toml",
    ".csv": "text/csv",
    ".tsv": "text/tab-separated-values",
    ".sql": "text/sql",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".heic": "image/heic",
    ".bmp": "image/bmp",
    ".pdf": "application/pdf",
    ".rtf": "application/rtf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  return map[ext] || "application/octet-stream";
}

export async function readClassificationManifest(workspaceRoot: string): Promise<FileClassificationManifest> {
  const manifestPath = path.join(workspaceRoot, ".dyworker-classification.json");
  try {
    const raw = await fs.readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as FileClassificationManifest;
  } catch {
    return {};
  }
}

export function classifyRelativePath(
  relPath: string,
  manifest: FileClassificationManifest,
): { level: RemoteClassification; summaryOnly: boolean } {
  const normalized = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const rules = Array.isArray(manifest.rules) ? manifest.rules : [];
  for (const rule of rules) {
    if (!rule) continue;
    if (rule.prefix) {
      const p = String(rule.prefix).replace(/\\/g, "/").replace(/^\/+/, "");
      if (normalized === p || normalized.startsWith(p.endsWith("/") ? p : `${p}/`) || normalized.startsWith(p)) {
        return {
          level: normalizeClassification(rule.level, "internal"),
          summaryOnly: rule.summaryOnly === true,
        };
      }
    }
    if (rule.pattern) {
      try {
        const re = new RegExp(rule.pattern, "i");
        if (re.test(normalized)) {
          return {
            level: normalizeClassification(rule.level, "internal"),
            summaryOnly: rule.summaryOnly === true,
          };
        }
      } catch {}
    }
  }
  return {
    level: normalizeClassification(manifest.defaultLevel, "internal"),
    summaryOnly: false,
  };
}

export function isClassificationAllowed(
  level: RemoteClassification,
  maxLevel: RemoteClassification,
  policy: EnterpriseRemotePolicy,
): { ok: boolean; error?: string } {
  if (policy.blockedClassificationLevels?.includes(level)) {
    return { ok: false, error: `该文件资料等级（${level}）被安全策略禁止远程访问` };
  }
  if (CLASSIFICATION_RANK[level] > CLASSIFICATION_RANK[maxLevel]) {
    return { ok: false, error: `该文件资料等级（${level}）超出当前设备授权上限（${maxLevel}）` };
  }
  return { ok: true };
}

export async function authorizeWorkspaceFile({
  workspacePath,
  filePath,
  caller,
}: {
  workspacePath: string;
  filePath: string;
  caller?: RemoteCallerContext;
}): Promise<{
  ok: true;
  root: string;
  resolved: string;
  relPath: string;
  stat: FileFingerprint;
  classification: RemoteClassification;
  summaryOnly: boolean;
  manifest: FileClassificationManifest;
} | { ok: false; code: string; error: string }> {
  let root: string;
  try {
    root = await fs.realpath(workspacePath);
  } catch {
    return { ok: false, code: "WORKSPACE_NOT_FOUND", error: "工作区目录不存在" };
  }

  if (caller) {
    const allowedCanonical: string[] = [];
    for (const ws of caller.effective.workspaces) {
      try {
        allowedCanonical.push(await fs.realpath(ws));
      } catch {
        allowedCanonical.push(ws);
      }
    }
    if (!isPathWithinWorkspaces(root, allowedCanonical)) {
      return { ok: false, code: "WORKSPACE_FORBIDDEN", error: "无权访问该工作区" };
    }
  }

  const candidate = path.resolve(root, filePath || ".");
  let resolved: string;
  try {
    resolved = await fs.realpath(candidate);
  } catch {
    return { ok: false, code: "FILE_NOT_FOUND", error: "文件不存在或无权读取" };
  }
  if (!isPathInsideRoot(root, resolved)) {
    return { ok: false, code: "PATH_TRAVERSAL", error: "文件超出工作区范围" };
  }
  const relPath = path.relative(root, resolved);
  if (isSensitivePathSegment(relPath)) {
    return { ok: false, code: "SENSITIVE_FILE_BLOCKED", error: "敏感配置或凭据文件禁止远程访问" };
  }
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    return { ok: false, code: "FILE_NOT_FOUND", error: "无法获取文件信息" };
  }
  if (!stat.isFile()) {
    return { ok: false, code: "NOT_A_FILE", error: "目标不是文件" };
  }

  const manifest = await readClassificationManifest(root);
  const { level, summaryOnly } = classifyRelativePath(relPath, manifest);
  if (caller) {
    const classCheck = isClassificationAllowed(level, caller.effective.maxClassification, caller.policy);
    if (!classCheck.ok) {
      return { ok: false, code: "CLASSIFICATION_DENIED", error: classCheck.error || "资料等级超出授权" };
    }
  }

  return {
    ok: true,
    root,
    resolved,
    relPath,
    stat: { size: stat.size, mtimeMs: stat.mtimeMs, ino: Number(stat.ino) },
    classification: level,
    summaryOnly: summaryOnly || Boolean(caller?.policy.summaryOnlyClassificationLevels?.includes(level)),
    manifest,
  };
}

export async function verifyFileUnchanged(resolvedPath: string, before: FileFingerprint): Promise<boolean> {
  try {
    const after = await fs.stat(resolvedPath);
    return after.size === before.size && after.mtimeMs === before.mtimeMs && Number(after.ino) === before.ino;
  } catch {
    return false;
  }
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function decodeXmlEntities(raw: string): string {
  return String(raw || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

export function sanitizeStaticHtmlForPreview(raw: string): string {
  let out = String(raw || "");
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  out = out.replace(/<script\b[^>]*\/>/gi, "");
  out = out.replace(/<(iframe|object|embed|applet|frame|frameset|base|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  out = out.replace(/<(iframe|object|embed|applet|frame|frameset|base|link)\b[^>]*\/?>/gi, "");
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "");
  // 移除内联事件处理器 on*="..."
  out = out.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // 拦截 javascript: / vbscript: 协议
  out = out.replace(/\b(href|src|xlink:href)\s*=\s*(["']?)\s*(?:javascript|vbscript):[^"'\s>]*\2/gi, '$1=""');
  // 拦截外部 http(s):// 图片/资源（仅保留 data: 内联图片与纯静态排版）
  out = out.replace(/\b(src|xlink:href)\s*=\s*(["'])https?:\/\/[^"']*\2/gi, '$1=""');
  out = out.replace(/url\(\s*["']?https?:\/\/[^)"']*["']?\s*\)/gi, "none");
  return out;
}

const MAX_EXTRACTED_ECHARTS = 12;
const STATIC_UNPARSABLE = Symbol("static_unparsable");

function skipJsWsAndComments(src: string, start: number): number {
  let i = start;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\u00a0") {
      i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end >= 0 ? end + 2 : n;
      continue;
    }
    break;
  }
  return i;
}

function readJsStringLiteral(src: string, start: number): { value: string; end: number } | null {
  const quote = src[start];
  if (quote !== "'" && quote !== '"' && quote !== "`") return null;
  let i = start + 1;
  let out = "";
  while (i < src.length) {
    const ch = src[i];
    if (quote === "`" && ch === "$" && src[i + 1] === "{") {
      // 含插值的模板字符串视为动态表达式
      return null;
    }
    if (ch === "\\") {
      const next = src[i + 1];
      if (next === undefined) return null;
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "b") out += "\b";
      else if (next === "f") out += "\f";
      else if (next === "u" && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) {
        out += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16));
        i += 6;
        continue;
      } else if (next === "\n" || next === "\r") {
        // 续行转义
      } else {
        out += next;
      }
      i += 2;
      continue;
    }
    if (ch === quote) {
      return { value: out, end: i + 1 };
    }
    out += ch;
    i += 1;
  }
  return null;
}

function findMatchingDelimiter(src: string, openIdx: number, openChar: string, closeChar: string): number {
  if (src[openIdx] !== openChar) return -1;
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i += 1;
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === ch) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function skipUnknownExpression(src: string, start: number, stopChars: string): number {
  let i = start;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return src.length;
      i = end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i += 1;
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === ch) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (paren === 0 && bracket === 0 && brace === 0 && stopChars.includes(ch)) {
      return i;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket += 1;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "{") brace += 1;
    else if (ch === "}") brace = Math.max(0, brace - 1);
    i += 1;
  }
  return i;
}

function parseStaticJsValue(
  src: string,
  start: number,
  env: Map<string, unknown>,
  depth = 0,
): { value: unknown; end: number } | null {
  if (depth > 24) return null;
  const i = skipJsWsAndComments(src, start);
  if (i >= src.length) return null;
  const ch = src[i];

  // 字符串
  if (ch === "'" || ch === '"' || ch === "`") {
    return readJsStringLiteral(src, i);
  }

  // 对象字面量（跳过包含函数或动态值的单个属性，保留其余数据）
  if (ch === "{") {
    const obj: Record<string, unknown> = Object.create(null);
    let p = skipJsWsAndComments(src, i + 1);
    while (p < src.length && src[p] !== "}") {
      let key = "";
      if (src[p] === "'" || src[p] === '"') {
        const keyLit = readJsStringLiteral(src, p);
        if (!keyLit) return null;
        key = keyLit.value;
        p = keyLit.end;
      } else {
        const keyMatch = /^[A-Za-z_$][\w$-]*/.exec(src.slice(p));
        if (!keyMatch) return null;
        key = keyMatch[0];
        p += key.length;
      }
      p = skipJsWsAndComments(src, p);
      if (src[p] === "(") {
        // ES6 方法简写如 formatter(params) { ... }，直接跳过
        const closeParen = findMatchingDelimiter(src, p, "(", ")");
        if (closeParen < 0) return null;
        p = skipJsWsAndComments(src, closeParen + 1);
        if (src[p] === "{") {
          const closeBrace = findMatchingDelimiter(src, p, "{", "}");
          if (closeBrace < 0) return null;
          p = skipJsWsAndComments(src, closeBrace + 1);
        }
        if (src[p] === ",") p = skipJsWsAndComments(src, p + 1);
        continue;
      }
      if (src[p] !== ":") return null;
      p = skipJsWsAndComments(src, p + 1);
      const valParsed = parseStaticJsValue(src, p, env, depth + 1);
      if (valParsed && valParsed.value !== STATIC_UNPARSABLE) {
        const nextPos = skipJsWsAndComments(src, valParsed.end);
        // 仅当后面确实是逗号或右花括号时才采纳（排除 `foo + bar` 之类复合表达式）
        if (src[nextPos] === "," || src[nextPos] === "}") {
          if (key !== "__proto__" && key !== "constructor" && key !== "prototype") {
            obj[key] = valParsed.value;
          }
          p = nextPos;
        } else {
          p = skipUnknownExpression(src, p, ",}");
        }
      } else {
        p = skipUnknownExpression(src, p, ",}");
      }
      if (src[p] === ",") p = skipJsWsAndComments(src, p + 1);
    }
    if (p >= src.length || src[p] !== "}") return null;
    return { value: obj, end: p + 1 };
  }

  // 数组字面量
  if (ch === "[") {
    const arr: unknown[] = [];
    let p = skipJsWsAndComments(src, i + 1);
    while (p < src.length && src[p] !== "]") {
      const elem = parseStaticJsValue(src, p, env, depth + 1);
      if (!elem || elem.value === STATIC_UNPARSABLE) return null;
      const nextPos = skipJsWsAndComments(src, elem.end);
      if (src[nextPos] !== "," && src[nextPos] !== "]") return null;
      arr.push(elem.value);
      p = nextPos;
      if (src[p] === ",") p = skipJsWsAndComments(src, p + 1);
    }
    if (p >= src.length || src[p] !== "]") return null;
    return { value: arr, end: p + 1 };
  }

  // 数字（含正负号、小数与科学计数）
  const numMatch = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
  if (numMatch) {
    const num = Number(numMatch[0]);
    if (Number.isFinite(num)) {
      return { value: num, end: i + numMatch[0].length };
    }
  }

  // JSON.parse("...")
  if (src.startsWith("JSON.parse", i)) {
    const openIdx = skipJsWsAndComments(src, i + "JSON.parse".length);
    if (src[openIdx] === "(") {
      const closeIdx = findMatchingDelimiter(src, openIdx, "(", ")");
      if (closeIdx > openIdx) {
        const inner = parseStaticJsValue(src, openIdx + 1, env, depth + 1);
        if (inner && typeof inner.value === "string") {
          try {
            return { value: JSON.parse(inner.value), end: closeIdx + 1 };
          } catch {
            return null;
          }
        }
      }
    }
  }

  // new echarts.graphic.LinearGradient(x, y, x2, y2, colorStops)
  const lgMatch = /^new\s+echarts\s*\.\s*graphic\s*\.\s*LinearGradient\s*\(/.exec(src.slice(i));
  if (lgMatch) {
    const openIdx = i + lgMatch[0].length - 1;
    const closeIdx = findMatchingDelimiter(src, openIdx, "(", ")");
    if (closeIdx > openIdx) {
      const argsStr = src.slice(openIdx + 1, closeIdx);
      const args: unknown[] = [];
      let ap = skipJsWsAndComments(argsStr, 0);
      while (ap < argsStr.length) {
        const parsedArg = parseStaticJsValue(argsStr, ap, env, depth + 1);
        if (!parsedArg || parsedArg.value === STATIC_UNPARSABLE) return null;
        args.push(parsedArg.value);
        ap = skipJsWsAndComments(argsStr, parsedArg.end);
        if (argsStr[ap] === ",") ap = skipJsWsAndComments(argsStr, ap + 1);
      }
      if (args.length >= 5) {
        return {
          value: {
            type: "linear",
            x: args[0],
            y: args[1],
            x2: args[2],
            y2: args[3],
            colorStops: args[4],
          },
          end: closeIdx + 1,
        };
      }
    }
  }

  // 关键字与顶层常量标识符（排除函数表达式）
  const identMatch = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
  if (identMatch) {
    const ident = identMatch[0];
    if (ident === "true") return { value: true, end: i + 4 };
    if (ident === "false") return { value: false, end: i + 5 };
    if (ident === "null") return { value: null, end: i + 4 };
    if (ident === "function" || ident === "new") return null;
    const afterIdent = skipJsWsAndComments(src, i + ident.length);
    if (src.startsWith("=>", afterIdent)) return null;
    if (env.has(ident)) {
      return { value: env.get(ident), end: i + ident.length };
    }
  }

  return null;
}

function resolveContainerIdFromArg(argText: string, elementVars: Map<string, string>): string | undefined {
  const clean = argText.trim();
  const byId = /document\s*\.\s*getElementById\s*\(\s*(['"])([^'"]+)\1\s*\)/.exec(clean);
  if (byId?.[2]) return byId[2].trim();
  const byQuery = /document\s*\.\s*querySelector\s*\(\s*(['"])#([A-Za-z0-9_.:-]+)\1\s*\)/.exec(clean);
  if (byQuery?.[2]) return byQuery[2].trim();
  if (/^[A-Za-z_$][\w$]*$/.test(clean) && elementVars.has(clean)) {
    return elementVars.get(clean);
  }
  return undefined;
}

function sanitizeJsonOption(option: unknown): Record<string, unknown> | null {
  if (!option || typeof option !== "object" || Array.isArray(option)) return null;
  try {
    const roundTripped = JSON.parse(JSON.stringify(option));
    if (!roundTripped || typeof roundTripped !== "object" || Array.isArray(roundTripped)) return null;
    if (Object.keys(roundTripped).length === 0) return null;
    return roundTripped as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * 纯词法静态提取 HTML 内联脚本中的 ECharts 配置（零代码执行、绝不放行 <script> 到移动端）。
 */
export function extractSafeEChartsFromHtml(rawHtml: string): {
  charts: Array<{ containerId?: string; option: Record<string, unknown> }>;
  hasEChartsHint: boolean;
} {
  const raw = String(rawHtml || "");
  const hasEChartsHint = /\becharts\s*\.\s*(?:init|setOption|registerMap|registerTheme|graphic|getInstanceByDom)\b/i.test(raw)
    || /<script\b[^>]*\bsrc\s*=\s*["'][^"']*echarts[^"']*["']/i.test(raw);
  if (!hasEChartsHint) {
    return { charts: [], hasEChartsHint: false };
  }

  // 仅收集无 src= 的内联脚本正文
  const inlineScripts: string[] = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  for (const match of raw.matchAll(scriptRe)) {
    const attrs = match[1] || "";
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const body = match[2] || "";
    if (body.trim()) inlineScripts.push(body);
  }
  const combined = inlineScripts.join("\n;\n");
  if (!combined.trim()) {
    return { charts: [], hasEChartsHint: true };
  }

  const env = new Map<string, unknown>();
  const elementVars = new Map<string, string>();
  const chartVars = new Map<string, string | undefined>();

  // 1. 收集简单的 DOM 容器变量绑定
  const elVarRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*document\s*\.\s*(?:getElementById|querySelector)\s*\(\s*(['"])(#?[A-Za-z0-9_.:-]+)\2\s*\)/g;
  for (const m of combined.matchAll(elVarRe)) {
    const varName = m[1];
    const idVal = m[3].replace(/^#/, "").trim();
    if (varName && idVal) elementVars.set(varName, idVal);
  }

  // 2. 收集简单的顶层常量字面量绑定（避免匹配 echarts.init(...)）
  const constVarRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g;
  for (const m of combined.matchAll(constVarRe)) {
    const varName = m[1];
    const rhsStart = (m.index ?? 0) + m[0].length;
    if (combined.slice(rhsStart, rhsStart + 40).trimStart().startsWith("echarts")) continue;
    if (combined.slice(rhsStart, rhsStart + 40).trimStart().startsWith("document.")) continue;
    const parsed = parseStaticJsValue(combined, rhsStart, env);
    if (parsed && parsed.value !== STATIC_UNPARSABLE) {
      const nextPos = skipJsWsAndComments(combined, parsed.end);
      const nextCh = combined[nextPos];
      if (!nextCh || nextCh === ";" || nextCh === "\n" || nextCh === ",") {
        env.set(varName, parsed.value);
      }
    }
  }

  // 3. 收集 echarts.init(container) 绑定的图表变量与容器 ID
  const initVarRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*echarts\s*\.\s*init\s*\(/g;
  for (const m of combined.matchAll(initVarRe)) {
    const varName = m[1];
    const openIdx = (m.index ?? 0) + m[0].length - 1;
    const closeIdx = findMatchingDelimiter(combined, openIdx, "(", ")");
    if (closeIdx < 0) continue;
    const inside = combined.slice(openIdx + 1, closeIdx);
    const firstArgEnd = skipUnknownExpression(inside, 0, ",");
    const containerId = resolveContainerIdFromArg(inside.slice(0, firstArgEnd), elementVars);
    chartVars.set(varName, containerId);
  }

  const charts: Array<{ containerId?: string; option: Record<string, unknown> }> = [];

  // 4. 提取链式 echarts.init(...).setOption(...)
  const chainRe = /echarts\s*\.\s*init\s*\(/g;
  for (const m of combined.matchAll(chainRe)) {
    if (charts.length >= MAX_EXTRACTED_ECHARTS) break;
    const initOpen = (m.index ?? 0) + m[0].length - 1;
    const initClose = findMatchingDelimiter(combined, initOpen, "(", ")");
    if (initClose < 0) continue;
    const afterInit = skipJsWsAndComments(combined, initClose + 1);
    const setOptMatch = /^\.\s*setOption\s*\(/.exec(combined.slice(afterInit));
    if (!setOptMatch) continue;
    const optOpen = afterInit + setOptMatch[0].length - 1;
    const optClose = findMatchingDelimiter(combined, optOpen, "(", ")");
    if (optClose < 0) continue;
    const insideInit = combined.slice(initOpen + 1, initClose);
    const firstInitArg = insideInit.slice(0, skipUnknownExpression(insideInit, 0, ","));
    const containerId = resolveContainerIdFromArg(firstInitArg, elementVars);
    const parsedOpt = parseStaticJsValue(combined, optOpen + 1, env);
    if (parsedOpt) {
      const cleanOpt = sanitizeJsonOption(parsedOpt.value);
      if (cleanOpt) {
        charts.push({ ...(containerId ? { containerId } : {}), option: cleanOpt });
      }
    }
  }

  // 5. 提取 chartVar.setOption(...)
  const setOptionRe = /\b([A-Za-z_$][\w$]*)\s*\.\s*setOption\s*\(/g;
  for (const m of combined.matchAll(setOptionRe)) {
    if (charts.length >= MAX_EXTRACTED_ECHARTS) break;
    const varName = m[1];
    if (!chartVars.has(varName)) continue;
    const optOpen = (m.index ?? 0) + m[0].length - 1;
    const optClose = findMatchingDelimiter(combined, optOpen, "(", ")");
    if (optClose < 0) continue;
    const parsedOpt = parseStaticJsValue(combined, optOpen + 1, env);
    if (parsedOpt) {
      const cleanOpt = sanitizeJsonOption(parsedOpt.value);
      if (cleanOpt) {
        const containerId = chartVars.get(varName);
        charts.push({ ...(containerId ? { containerId } : {}), option: cleanOpt });
      }
    }
  }

  return { charts, hasEChartsHint: true };
}

function paginateText(fullText: string, requestedPage = 1, search?: string): {
  content: string;
  page: number;
  totalPages: number;
  searchMatches: Array<{ page: number; snippet: string }>;
} {
  const chunks: string[] = [];
  if (!fullText) {
    chunks.push("");
  } else {
    let cursor = 0;
    while (cursor < fullText.length) {
      let end = Math.min(cursor + TEXT_SEGMENT_CHARS, fullText.length);
      if (end < fullText.length) {
        const newlineIdx = fullText.lastIndexOf("\n", end);
        if (newlineIdx > cursor + Math.floor(TEXT_SEGMENT_CHARS * 0.5)) {
          end = newlineIdx + 1;
        }
      }
      chunks.push(fullText.slice(cursor, end));
      cursor = end;
    }
  }
  const totalPages = chunks.length;
  const page = Math.max(1, Math.min(totalPages, Math.floor(requestedPage || 1)));
  const searchMatches: Array<{ page: number; snippet: string }> = [];
  const q = String(search || "").trim().toLowerCase();
  if (q) {
    for (let i = 0; i < chunks.length; i++) {
      const idx = chunks[i].toLowerCase().indexOf(q);
      if (idx >= 0) {
        const start = Math.max(0, idx - 24);
        const end = Math.min(chunks[i].length, idx + q.length + 48);
        searchMatches.push({ page: i + 1, snippet: chunks[i].slice(start, end).replace(/\s+/g, " ").trim() });
        if (searchMatches.length >= 20) break;
      }
    }
  }
  return { content: chunks[page - 1] ?? "", page, totalPages, searchMatches };
}

function isRestrictedFieldName(header: string, extraRestrictedFields: string[]): boolean {
  const norm = String(header || "").trim().toLowerCase();
  if (!norm) return false;
  return extraRestrictedFields.some((f) => {
    const clean = String(f || "").trim().toLowerCase();
    return clean && (norm === clean || norm.includes(clean));
  });
}

function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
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
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
      if (text[i + 1] === "\n") i++;
    } else if (ch === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

function filterTableColumns(
  allRows: string[][],
  restrictedFieldNames: string[],
  rowOffset = 0,
  rowLimit = DEFAULT_SHEET_ROWS,
  search?: string,
) {
  if (allRows.length === 0) {
    return { headers: [], rows: [], totalRows: 0, rowOffset: 0, rowLimit, redactedColumns: [], searchMatches: [] };
  }
  const rawHeaders = allRows[0];
  const keepIndices: number[] = [];
  const redactedColumns: string[] = [];
  rawHeaders.forEach((h, idx) => {
    if (isRestrictedFieldName(h, restrictedFieldNames)) {
      redactedColumns.push(h);
    } else {
      keepIndices.push(idx);
    }
  });
  const headers = keepIndices.map((idx) => rawHeaders[idx] ?? "");
  let bodyRows = allRows.slice(1).map((r) => keepIndices.map((idx) => r[idx] ?? ""));
  const q = String(search || "").trim().toLowerCase();
  if (q) {
    bodyRows = bodyRows.filter((r) => r.some((cell) => String(cell).toLowerCase().includes(q)));
  }
  const safeLimit = Math.max(1, Math.min(MAX_SHEET_ROWS, Math.floor(rowLimit || DEFAULT_SHEET_ROWS)));
  const safeOffset = Math.max(0, Math.min(bodyRows.length, Math.floor(rowOffset || 0)));
  const pageRows = bodyRows.slice(safeOffset, safeOffset + safeLimit);
  return {
    headers,
    rows: pageRows,
    totalRows: bodyRows.length,
    rowOffset: safeOffset,
    rowLimit: safeLimit,
    redactedColumns,
    searchMatches: [],
  };
}

/** 解析 .docx：彻底剥离批注（comments*.xml）、修订删除记录（<w:del>）、属性（docProps） */
export function extractDocxPages(buffer: Buffer): { ok: true; pages: string[] } | { ok: false; error: string } {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return { ok: false, error: "Word 文档损坏或已加密，无法安全预览" };
  }
  const docEntry = zip.getEntry("word/document.xml");
  if (!docEntry) {
    return { ok: false, error: "不是有效的 .docx 文档" };
  }
  let xml = docEntry.getData().toString("utf8");
  // 移除修订删除记录、批注范围引用和文档注记，确保不泄漏已删内容与批注
  xml = xml.replace(/<w:del\b[\s\S]*?<\/w:del>/gi, "");
  xml = xml.replace(/<w:commentReference\b[^>]*\/>/gi, "");
  xml = xml.replace(/<w:commentRangeStart\b[^>]*\/>/gi, "");
  xml = xml.replace(/<w:commentRangeEnd\b[^>]*\/>/gi, "");

  const paragraphs: string[] = [];
  const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi;
  let match: RegExpExecArray | null;
  while ((match = pRegex.exec(xml)) !== null) {
    const pXml = match[1];
    // 分页符标记
    const hasPageBreak = /<w:br\b[^>]*w:type="page"[^>]*\/?>|<w:lastRenderedPageBreak\b[^>]*\/?>/i.test(pXml);
    const texts: string[] = [];
    const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = tRegex.exec(pXml)) !== null) {
      if (tm[0].startsWith("<w:tab")) texts.push("\t");
      else if (tm[0].startsWith("<w:br")) texts.push("\n");
      else texts.push(decodeXmlEntities(tm[1]));
    }
    const line = texts.join("").trimEnd();
    if (line.trim()) paragraphs.push(line);
    if (hasPageBreak) paragraphs.push("\f");
  }

  // 按显式分页符或每 ~2200 字符切分
  const pages: string[] = [];
  let buf = "";
  for (const para of paragraphs) {
    if (para === "\f") {
      if (buf.trim()) {
        pages.push(buf.trim());
        buf = "";
      }
      continue;
    }
    if (buf.length > 0 && buf.length + para.length > 2200) {
      pages.push(buf.trim());
      buf = "";
    }
    buf += `${para}\n\n`;
  }
  if (buf.trim() || pages.length === 0) {
    pages.push(buf.trim());
  }
  return { ok: true, pages };
}

/** 解析 .pptx：跳过隐藏幻灯片（show="0"）、演讲者备注（notesSlides）、批注与文档属性 */
export function extractPptxPages(buffer: Buffer): { ok: true; pages: string[] } | { ok: false; error: string } {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return { ok: false, error: "幻灯片损坏或已加密，无法安全预览" };
  }
  const presEntry = zip.getEntry("ppt/presentation.xml");
  const relsEntry = zip.getEntry("ppt/_rels/presentation.xml.rels");
  if (!presEntry || !relsEntry) {
    return { ok: false, error: "不是有效的 .pptx 幻灯片" };
  }
  const relsXml = relsEntry.getData().toString("utf8");
  const rIdToTarget = new Map<string, string>();
  const relRegex = /<Relationship\b[^>]*>/gi;
  let rm: RegExpExecArray | null;
  while ((rm = relRegex.exec(relsXml)) !== null) {
    const tag = rm[0];
    const id = /\bId="([^"]+)"/i.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/i.exec(tag)?.[1];
    if (id && target) {
      const normalized = target.startsWith("/") ? target.slice(1) : target.startsWith("ppt/") ? target : `ppt/${target}`;
      rIdToTarget.set(id, normalized);
    }
  }
  const presXml = presEntry.getData().toString("utf8");
  const slidePaths: string[] = [];
  const sldRegex = /<p:sldId\b[^>]*r:id="([^"]+)"[^>]*\/?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = sldRegex.exec(presXml)) !== null) {
    const target = rIdToTarget.get(sm[1]);
    if (target) slidePaths.push(target);
  }

  const pages: string[] = [];
  for (const slidePath of slidePaths) {
    const entry = zip.getEntry(slidePath);
    if (!entry) continue;
    const xml = entry.getData().toString("utf8");
    // 跳过隐藏幻灯片 show="0"
    if (/<p:sld\b[^>]*\bshow="(?:0|false)"/i.test(xml)) continue;
    const texts: string[] = [];
    const tRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = tRegex.exec(xml)) !== null) {
      const txt = decodeXmlEntities(tm[1]).trim();
      if (txt) texts.push(txt);
    }
    pages.push(texts.join("\n"));
  }
  if (pages.length === 0) pages.push("（无可见幻灯片）");
  return { ok: true, pages };
}

function colRefToIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0]?.toUpperCase() || "A";
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

/** 解析 .xlsx：严格跳过 hidden/veryHidden 工作表（连表名都不返回）、跳过隐藏行列、剥离批注与属性 */
export function extractXlsxVisibleSheets(buffer: Buffer): {
  ok: true;
  sheets: Array<{ name: string; rows: string[][] }>;
} | { ok: false; error: string } {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return { ok: false, error: "工作簿损坏或已加密，无法安全预览" };
  }
  const wbEntry = zip.getEntry("xl/workbook.xml");
  const relsEntry = zip.getEntry("xl/_rels/workbook.xml.rels");
  if (!wbEntry || !relsEntry) {
    return { ok: false, error: "不是有效的 .xlsx 工作簿" };
  }
  const sharedStrings: string[] = [];
  const sstEntry = zip.getEntry("xl/sharedStrings.xml");
  if (sstEntry) {
    const sstXml = sstEntry.getData().toString("utf8");
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let sim: RegExpExecArray | null;
    while ((sim = siRegex.exec(sstXml)) !== null) {
      const parts: string[] = [];
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let tm: RegExpExecArray | null;
      while ((tm = tRegex.exec(sim[1])) !== null) {
        parts.push(decodeXmlEntities(tm[1]));
      }
      sharedStrings.push(parts.join(""));
    }
  }
  const relsXml = relsEntry.getData().toString("utf8");
  const relMap = new Map<string, string>();
  const relRegex = /<Relationship\b[^>]*>/gi;
  let rm: RegExpExecArray | null;
  while ((rm = relRegex.exec(relsXml)) !== null) {
    const tag = rm[0];
    const id = /\bId="([^"]+)"/i.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/i.exec(tag)?.[1];
    if (id && target) {
      const norm = target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target}`;
      relMap.set(id, norm);
    }
  }

  const wbXml = wbEntry.getData().toString("utf8");
  const sheets: Array<{ name: string; rows: string[][] }> = [];
  const sheetRegex = /<sheet\b[^>]*\/?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRegex.exec(wbXml)) !== null) {
    const tag = sm[0];
    const state = /\bstate="([^"]+)"/i.exec(tag)?.[1]?.toLowerCase() || "visible";
    // 严格跳过隐藏表与深度隐藏表，绝不返回其表名或单元格内容
    if (state === "hidden" || state === "veryhidden") continue;
    const name = decodeXmlEntities(/\bname="([^"]+)"/i.exec(tag)?.[1] || "Sheet");
    const rId = /\br:id="([^"]+)"/i.exec(tag)?.[1];
    if (!rId) continue;
    const sheetPath = relMap.get(rId);
    if (!sheetPath) continue;
    const sheetEntry = zip.getEntry(sheetPath);
    if (!sheetEntry) continue;
    const sXml = sheetEntry.getData().toString("utf8");

    // 收集隐藏列索引（1-based -> 0-based）
    const hiddenCols = new Set<number>();
    const colRegex = /<col\b[^>]*\/?>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = colRegex.exec(sXml)) !== null) {
      const cTag = cm[0];
      if (!/\bhidden="(?:1|true)"/i.test(cTag)) continue;
      const min = Number(/\bmin="(\d+)"/i.exec(cTag)?.[1] || 0);
      const max = Number(/\bmax="(\d+)"/i.exec(cTag)?.[1] || min);
      for (let c = min; c <= max && c > 0; c++) hiddenCols.add(c - 1);
    }

    const parsedRows: string[][] = [];
    const rowRegex = /<row\b([^>]*)>([\s\S]*?)<\/row>/gi;
    let rowMatch: RegExpExecArray | null;
    let maxCol = 0;
    while ((rowMatch = rowRegex.exec(sXml)) !== null) {
      const attrs = rowMatch[1];
      if (/\bhidden="(?:1|true)"/i.test(attrs)) continue; // 跳过隐藏行
      const rowXml = rowMatch[2];
      const cells: Array<{ col: number; val: string }> = [];
      const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = cellRegex.exec(rowXml)) !== null) {
        const cAttrs = cellMatch[1];
        const cInner = cellMatch[2] || "";
        const ref = /\br="([A-Z]+\d+)"/i.exec(cAttrs)?.[1] || "";
        const colIdx = ref ? colRefToIndex(ref) : cells.length;
        if (hiddenCols.has(colIdx)) continue;
        const type = /\bt="([^"]+)"/i.exec(cAttrs)?.[1] || "";
        let value = "";
        if (type === "inlineStr") {
          const tParts: string[] = [];
          const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
          let tm: RegExpExecArray | null;
          while ((tm = tRe.exec(cInner)) !== null) tParts.push(decodeXmlEntities(tm[1]));
          value = tParts.join("");
        } else {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(cInner);
          if (vMatch) {
            const rawVal = decodeXmlEntities(vMatch[1]);
            if (type === "s") {
              const sIdx = Number(rawVal);
              value = Number.isInteger(sIdx) && sIdx >= 0 ? (sharedStrings[sIdx] ?? "") : "";
            } else if (type === "b") {
              value = rawVal === "1" ? "TRUE" : "FALSE";
            } else {
              value = rawVal;
            }
          }
        }
        cells.push({ col: colIdx, val: value });
        if (colIdx > maxCol) maxCol = colIdx;
      }
      if (cells.length === 0) continue;
      const arr: string[] = [];
      for (const c of cells) {
        arr[c.col] = c.val;
      }
      parsedRows.push(arr);
    }
    // 压缩掉全部为隐藏列的空位
    const visibleColMap: number[] = [];
    for (let c = 0; c <= maxCol; c++) {
      if (!hiddenCols.has(c)) visibleColMap.push(c);
    }
    const compactRows = parsedRows.map((r) => visibleColMap.map((c) => r[c] ?? ""));
    sheets.push({ name, rows: compactRows });
  }
  return { ok: true, sheets };
}

/** 按页提取 PDF 文本与目录，绝不传出 PDF 原件二进制流 */
export async function extractPdfPage(
  buffer: Buffer,
  requestedPage = 1,
  search?: string,
): Promise<{
  ok: true;
  page: number;
  totalPages: number;
  content: string;
  outline: Array<{ title: string; page: number }>;
  searchMatches: Array<{ page: number; snippet: string }>;
} | { ok: false; error: string }> {
  try {
    const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      isEvalSupported: false,
      verbosity: 0,
    });
    const doc = await loadingTask.promise;
    const totalPages = Number(doc.numPages || 0);
    if (totalPages <= 0) {
      return { ok: false, error: "PDF 文档无有效页面" };
    }
    const pageNum = Math.max(1, Math.min(totalPages, Math.floor(requestedPage || 1)));
    const page = await doc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const lines: string[] = [];
    let currentLine = "";
    for (const item of textContent.items || []) {
      const str = String(item?.str || "");
      currentLine += str;
      if (item?.hasEOL) {
        lines.push(currentLine.trimEnd());
        currentLine = "";
      } else if (str && !str.endsWith(" ")) {
        currentLine += " ";
      }
    }
    if (currentLine.trim()) lines.push(currentLine.trimEnd());
    const content = lines.join("\n").trim();

    // 可选文内搜索（仅返回页码和局部片段，不泄漏整文档）
    const searchMatches: Array<{ page: number; snippet: string }> = [];
    const q = String(search || "").trim().toLowerCase();
    if (q) {
      for (let p = 1; p <= Math.min(totalPages, 200); p++) {
        const pg = p === pageNum ? page : await doc.getPage(p);
        const tc = await pg.getTextContent();
        const pageStr = (tc.items || []).map((i: any) => String(i?.str || "")).join(" ");
        const idx = pageStr.toLowerCase().indexOf(q);
        if (idx >= 0) {
          const start = Math.max(0, idx - 24);
          const end = Math.min(pageStr.length, idx + q.length + 48);
          searchMatches.push({ page: p, snippet: pageStr.slice(start, end).replace(/\s+/g, " ").trim() });
          if (searchMatches.length >= 20) break;
        }
      }
    }

    await doc.destroy?.();
    return {
      ok: true,
      page: pageNum,
      totalPages,
      content,
      outline: [],
      searchMatches,
    };
  } catch (err: any) {
    return { ok: false, error: `无法安全解析此 PDF（可能已加密或格式异常）：${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function generateSafePreviewFromFile({
  resolvedPath,
  relPath,
  displayName,
  size,
  classification,
  summaryOnly,
  manifest,
  caller,
  page = 1,
  sheetIndex = 0,
  rowOffset = 0,
  rowLimit = DEFAULT_SHEET_ROWS,
  search,
  imagePreviewLoader,
  watermarkText,
}: {
  resolvedPath: string;
  relPath: string;
  displayName: string;
  size: number;
  classification: RemoteClassification;
  summaryOnly: boolean;
  manifest: FileClassificationManifest;
  caller?: RemoteCallerContext;
  page?: number;
  sheetIndex?: number;
  rowOffset?: number;
  rowLimit?: number;
  search?: string;
  imagePreviewLoader?: (filePath: string) => Promise<{ ok: boolean; mimeType?: string; dataBase64?: string; error?: string }>;
  watermarkText?: string;
}): Promise<SafeFilePreviewResult> {
  const mimeType = guessMimeType(displayName);
  const ext = path.extname(displayName).toLowerCase();
  const allowCopy = Boolean(caller?.effective.allowCopyPreview);
  const watermark = caller?.effective.watermarkEnabled
    ? { enabled: true, text: watermarkText || "受控预览" }
    : undefined;
  const baseFields = {
    path: relPath,
    name: displayName,
    size,
    mimeType,
    classification,
    summaryOnly,
    allowDownload: false,
    allowShare: false,
    allowCopy,
    previewOnly: true as const,
    ...(watermark ? { watermark } : {}),
  };

  // 可执行文件/旧版二进制办公格式等无法可靠安全预览的格式
  if ([".doc", ".xls", ".ppt", ".exe", ".dll", ".dmg", ".pkg", ".zip", ".rar", ".7z", ".tar", ".gz", ".bin", ".sh"].includes(ext)) {
    return {
      ...baseFields,
      previewMode: "unsupported",
      fileVersionHash: "",
      reason: `格式 ${ext || "二进制文件"} 暂不支持电脑端安全预览，且默认不传输原件，请在电脑端打开查看`,
    };
  }

  const buffer = await fs.readFile(resolvedPath);
  const fileVersionHash = sha256Buffer(buffer);
  const restrictedFieldNames = [
    ...(caller?.policy.summaryOnlyFieldNames || []),
    ...(Array.isArray(manifest.summaryOnlyFields) ? manifest.summaryOnlyFields : []),
  ];

  // 图片：仅汇总模式下严禁返回预览图与缩略图；否则仅传重编码后的预览图（不传原图、不含 EXIF）
  if (mimeType.startsWith("image/") && mimeType !== "image/svg+xml") {
    if (summaryOnly) {
      return {
        ...baseFields,
        previewMode: "unsupported",
        fileVersionHash,
        reason: "该图片文件受「仅汇总」策略保护，无法在电脑端自动剔除画面中的逐条明细，已阻止传输预览图与缩略图",
      };
    }
    if (imagePreviewLoader) {
      const img = await imagePreviewLoader(resolvedPath);
      if (img.ok && img.dataBase64) {
        return {
          ...baseFields,
          mimeType: img.mimeType || "image/jpeg",
          previewMode: "image-preview",
          dataBase64: img.dataBase64,
          fileVersionHash,
        };
      }
      return {
        ...baseFields,
        previewMode: "unsupported",
        fileVersionHash,
        reason: img.error || "图片安全重编码失败，已阻止传输原图",
      };
    }
    return {
      ...baseFields,
      previewMode: "unsupported",
      fileVersionHash,
      reason: "当前环境缺少图片安全预览处理器，已阻止直接传输原图",
    };
  }

  // HTML / SVG：仅汇总模式下不返回原文，否则消毒后以静态安全模式返回
  if (ext === ".html" || ext === ".htm" || ext === ".xhtml" || ext === ".svg") {
    const rawHtml = buffer.toString("utf8");
    const clean = sanitizeStaticHtmlForPreview(rawHtml);
    if (summaryOnly) {
      const plainText = clean.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
      const lines = plainText.split(/\r?\n/).filter((l) => l.trim());
      const charCount = plainText.replace(/\s+/g, "").length;
      return {
        ...baseFields,
        previewMode: "document-pages",
        page: 1,
        totalPages: 1,
        searchMatches: [],
        content: [
          `[汇总模式] 该网页/矢量文件受「仅汇总」策略保护，未向手机传输原始页面内容。`,
          `- 文件：${displayName}`,
          `- 规模：约 ${lines.length} 个文本行，${charCount} 个字符（${size} 字节）`,
          `- 原因：非结构化页面无法在电脑端自动剥离全部逐条明细；如需查看详情请在电脑端打开或申请单次审批。`,
        ].join("\n"),
        fileVersionHash,
      };
    }
    const extracted = ext === ".svg" ? { charts: [], hasEChartsHint: false } : extractSafeEChartsFromHtml(rawHtml);
    return {
      ...baseFields,
      previewMode: "static-html",
      isSVG: ext === ".svg",
      content: clean,
      ...(extracted.charts.length > 0 ? { echartsCharts: extracted.charts } : {}),
      ...(extracted.charts.length === 0 && extracted.hasEChartsHint ? { hasDynamicCharts: true } : {}),
      fileVersionHash,
    };
  }

  // 多页 PDF：仅汇总模式下仅返回页数与规模统计；否则按页提取文本
  if (ext === ".pdf" || mimeType === "application/pdf") {
    const parsed = await extractPdfPage(buffer, page, summaryOnly ? undefined : search);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
    }
    if (summaryOnly) {
      return {
        ...baseFields,
        previewMode: "document-pages",
        page: 1,
        totalPages: 1,
        searchMatches: [],
        content: [
          `[汇总模式] 该 PDF 文档受「仅汇总」策略保护，未向手机传输原文段落。`,
          `- 文件：${displayName}`,
          `- 规模：共 ${parsed.totalPages} 页（${size} 字节）`,
          `- 原因：PDF 文档无法在电脑端自动剥离全部人名、编号及逐条明细；如需查看详情请在电脑端打开或申请单次审批。`,
        ].join("\n"),
        fileVersionHash,
      };
    }
    return {
      ...baseFields,
      previewMode: "pdf-page",
      page: parsed.page,
      totalPages: parsed.totalPages,
      content: parsed.content,
      outline: parsed.outline,
      searchMatches: parsed.searchMatches,
      fileVersionHash,
    };
  }

  // .docx Word 文档：仅汇总模式下仅返回页数与规模统计；否则按页提取（剥离批注、修订删除记录、属性）
  if (ext === ".docx") {
    const parsed = extractDocxPages(buffer);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
    }
    if (summaryOnly) {
      const charCount = parsed.pages.join("").replace(/\s+/g, "").length;
      return {
        ...baseFields,
        previewMode: "document-pages",
        page: 1,
        totalPages: 1,
        searchMatches: [],
        content: [
          `[汇总模式] 该 Word 文档受「仅汇总」策略保护，未向手机传输原文段落。`,
          `- 文件：${displayName}`,
          `- 规模：共 ${parsed.pages.length} 个可见分页，约 ${charCount} 个字符（${size} 字节）`,
          `- 原因：Word 文档无法在电脑端自动剥离全部人名、编号及逐条明细；如需查看详情请在电脑端打开或申请单次审批。`,
        ].join("\n"),
        fileVersionHash,
      };
    }
    const p = Math.max(1, Math.min(parsed.pages.length, Math.floor(page || 1)));
    const q = String(search || "").trim().toLowerCase();
    const searchMatches: Array<{ page: number; snippet: string }> = [];
    if (q) {
      parsed.pages.forEach((txt, idx) => {
        const i = txt.toLowerCase().indexOf(q);
        if (i >= 0 && searchMatches.length < 20) {
          searchMatches.push({
            page: idx + 1,
            snippet: txt.slice(Math.max(0, i - 24), Math.min(txt.length, i + q.length + 48)).replace(/\s+/g, " ").trim(),
          });
        }
      });
    }
    return {
      ...baseFields,
      previewMode: "document-pages",
      page: p,
      totalPages: parsed.pages.length,
      content: parsed.pages[p - 1] ?? "",
      searchMatches,
      fileVersionHash,
    };
  }

  // .pptx 幻灯片：仅汇总模式下仅返回页数统计；否则按页提取（跳过隐藏页与备注）
  if (ext === ".pptx") {
    const parsed = extractPptxPages(buffer);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
    }
    if (summaryOnly) {
      return {
        ...baseFields,
        previewMode: "document-pages",
        page: 1,
        totalPages: 1,
        searchMatches: [],
        content: [
          `[汇总模式] 该幻灯片受「仅汇总」策略保护，未向手机传输原文内容。`,
          `- 文件：${displayName}`,
          `- 规模：共 ${parsed.pages.length} 张可见幻灯片（${size} 字节）`,
          `- 原因：幻灯片无法在电脑端自动剥离全部人名、编号及逐条明细；如需查看详情请在电脑端打开或申请单次审批。`,
        ].join("\n"),
        fileVersionHash,
      };
    }
    const p = Math.max(1, Math.min(parsed.pages.length, Math.floor(page || 1)));
    return {
      ...baseFields,
      previewMode: "document-pages",
      page: p,
      totalPages: parsed.pages.length,
      content: parsed.pages[p - 1] ?? "",
      fileVersionHash,
    };
  }

  // .xlsx 工作簿：仅返回可见工作表、可见行列；仅汇总模式下只返回聚合统计表
  if (ext === ".xlsx") {
    const parsed = extractXlsxVisibleSheets(buffer);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
    }
    if (parsed.sheets.length === 0) {
      return {
        ...baseFields,
        previewMode: "spreadsheet-table",
        sheets: [],
        headers: [],
        rows: [],
        totalRows: 0,
        fileVersionHash,
      };
    }
    const safeIdx = Math.max(0, Math.min(parsed.sheets.length - 1, Math.floor(sheetIndex || 0)));
    const active = parsed.sheets[safeIdx];
    if (summaryOnly) {
      const agg = summarizeStructuredTable(active.rows, active.name, restrictedFieldNames);
      return {
        ...baseFields,
        previewMode: "spreadsheet-table",
        sheets: parsed.sheets.map((s, idx) => ({
          index: idx,
          name: s.name,
          rowCount: Math.max(0, s.rows.length - 1),
          columnCount: s.rows[0]?.length || 0,
        })),
        activeSheetIndex: safeIdx,
        headers: ["汇总维度 / 指标", "统计结果"],
        rows: agg.summaryRows,
        totalRows: agg.summaryRows.length,
        rowOffset: 0,
        rowLimit: agg.summaryRows.length,
        redactedColumns: agg.redactedColumns,
        content: agg.summaryText,
        searchMatches: [],
        fileVersionHash,
      };
    }
    const table = filterTableColumns(active.rows, restrictedFieldNames, rowOffset, rowLimit, search);
    return {
      ...baseFields,
      previewMode: "spreadsheet-table",
      sheets: parsed.sheets.map((s, idx) => ({
        index: idx,
        name: s.name,
        rowCount: Math.max(0, s.rows.length - 1),
        columnCount: s.rows[0]?.length || 0,
      })),
      activeSheetIndex: safeIdx,
      ...table,
      fileVersionHash,
    };
  }

  // CSV / TSV：仅汇总模式下只返回聚合统计表，绝不返回逐条记录
  if (ext === ".csv" || ext === ".tsv") {
    const rawRows = parseCsvRows(buffer.toString("utf8"), ext === ".tsv" ? "\t" : ",");
    if (summaryOnly) {
      const agg = summarizeStructuredTable(rawRows, displayName, restrictedFieldNames);
      return {
        ...baseFields,
        previewMode: "spreadsheet-table",
        sheets: [{ index: 0, name: displayName, rowCount: agg.totalRows, columnCount: agg.totalColumns }],
        activeSheetIndex: 0,
        headers: ["汇总维度 / 指标", "统计结果"],
        rows: agg.summaryRows,
        totalRows: agg.summaryRows.length,
        rowOffset: 0,
        rowLimit: agg.summaryRows.length,
        redactedColumns: agg.redactedColumns,
        content: agg.summaryText,
        searchMatches: [],
        fileVersionHash,
      };
    }
    const table = filterTableColumns(rawRows, restrictedFieldNames, rowOffset, rowLimit, search);
    return {
      ...baseFields,
      previewMode: "spreadsheet-table",
      sheets: [{ index: 0, name: displayName, rowCount: Math.max(0, rawRows.length - 1), columnCount: rawRows[0]?.length || 0 }],
      activeSheetIndex: 0,
      ...table,
      fileVersionHash,
    };
  }

  // 文本/Markdown/代码/JSON：仅汇总模式下只返回安全结构统计或聚合表，绝不返回原文
  if (buffer.subarray(0, 8192).includes(0)) {
    return {
      ...baseFields,
      previewMode: "unsupported",
      fileVersionHash,
      reason: "该文件为二进制格式，暂不支持电脑端安全预览，且默认不传输原件",
    };
  }
  const fullText = buffer.toString("utf8");
  if (summaryOnly) {
    if (ext === ".json") {
      try {
        const parsed = JSON.parse(fullText.trim());
        if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => item && typeof item === "object" && !Array.isArray(item))) {
          const keySet = new Set<string>();
          for (const row of parsed) {
            for (const k of Object.keys(row)) keySet.add(k);
          }
          const headers = [...keySet];
          const tableRows = [
            headers,
            ...parsed.map((row) => headers.map((h) => {
              const v = (row as Record<string, any>)[h];
              return v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
            })),
          ];
          const agg = summarizeStructuredTable(tableRows, displayName, restrictedFieldNames);
          return {
            ...baseFields,
            previewMode: "spreadsheet-table",
            sheets: [{ index: 0, name: displayName, rowCount: agg.totalRows, columnCount: agg.totalColumns }],
            activeSheetIndex: 0,
            headers: ["汇总维度 / 指标", "统计结果"],
            rows: agg.summaryRows,
            totalRows: agg.summaryRows.length,
            rowOffset: 0,
            rowLimit: agg.summaryRows.length,
            redactedColumns: agg.redactedColumns,
            content: agg.summaryText,
            searchMatches: [],
            fileVersionHash,
          };
        }
      } catch {}
    }
    const summary = buildSummaryOnlyMaterial(fullText, caller?.policy || DEFAULT_PERSONAL_POLICY, displayName);
    return {
      ...baseFields,
      previewMode: "document-pages",
      page: 1,
      totalPages: 1,
      content: summary.summaryText,
      searchMatches: [],
      fileVersionHash,
    };
  }
  const paged = paginateText(fullText, page, search);
  return {
    ...baseFields,
    previewMode: "text-segments",
    language: ext.replace(/^\./, ""),
    page: paged.page,
    totalPages: paged.totalPages,
    content: paged.content,
    searchMatches: paged.searchMatches,
    fileVersionHash,
  };
}

function isExecutableMagic(buf: Buffer): boolean {
  if (buf.length >= 4) {
    // ELF
    if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true;
    // Mach-O 32/64/fat
    const be = buf.readUInt32BE(0);
    if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(be)) return true;
  }
  if (buf.length >= 2) {
    // PE / MZ
    if (buf[0] === 0x4d && buf[1] === 0x5a) return true;
    // Shebang #!
    if (buf[0] === 0x23 && buf[1] === 0x21) return true;
  }
  return false;
}

export function validateMobileUploadAttachment(att: { name: string; mimeType: string; data: Buffer }): { ok: true; safeName: string } | { ok: false; error: string } {
  const baseName = path.basename(String(att.name || "attachment")).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_").slice(0, 80) || "attachment";
  const ext = path.extname(baseName).toLowerCase();
  if (BLOCKED_UPLOAD_EXTENSIONS.has(ext)) {
    return { ok: false, error: `禁止上传可执行或脚本文件（${ext}）` };
  }
  if (!ext || !ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
    return { ok: false, error: `不支持的附件类型（${ext || "无扩展名"}）` };
  }
  if (!att.data.length) {
    return { ok: false, error: "附件内容为空" };
  }
  if (att.data.length > MAX_SINGLE_UPLOAD_BYTES) {
    return { ok: false, error: `单个附件超过 6MB 上限（${Math.round(att.data.length / 1024 / 1024)}MB）` };
  }
  if (isExecutableMagic(att.data)) {
    return { ok: false, error: "检测到可执行文件特征，已拒绝接收" };
  }
  return { ok: true, safeName: baseName };
}

/** 将手机附件安全存入任务收件区：随机前缀 + wx 防覆盖 + 0600 无执行位 */
export async function saveUploadToInboxArea({
  userDataDir,
  sessionId,
  runId,
  safeName,
  data,
}: {
  userDataDir: string;
  sessionId: string;
  runId: string;
  safeName: string;
  data: Buffer;
}): Promise<string> {
  const cleanSession = String(sessionId || "default").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  const cleanRun = String(runId || "run").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  const inboxDir = path.join(userDataDir, "remote-inbox-uploads", cleanSession, cleanRun);
  await fs.mkdir(inboxDir, { recursive: true, mode: 0o700 });
  const fileName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName}`;
  const fullPath = path.join(inboxDir, fileName);
  const handle = await fs.open(fullPath, "wx", 0o600);
  try {
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
  return fullPath;
}

// ── 独立原件下载/外发审批管理器（未接入可信审批源时默认关闭）──
export interface ExportApprovalRecord {
  requestId: string;
  workspacePath: string;
  filePath: string;
  fileSha256: string;
  requesterSub: string;
  requesterDeviceId: string;
  recipient: string;
  purpose: string;
  status: "pending" | "approved" | "rejected" | "consumed" | "expired";
  approverSub?: string;
  approvedAt?: string;
  expiresAt: string;
}

export function createExportApprovalStore() {
  const records = new Map<string, ExportApprovalRecord>();

  async function requestExport(params: {
    workspacePath: string;
    filePath: string;
    recipient: string;
    purpose: string;
    ttlMinutes?: number;
  }, caller: RemoteCallerContext) {
    if (!caller.policy.approvalAuthority?.trusted || !caller.policy.allowDownloadOriginal) {
      throw Object.assign(
        new Error("尚未接入可信单位外发审批来源，原件下载/外发保持关闭；安全预览仍可正常使用"),
        { code: "EXPORT_APPROVAL_UNAVAILABLE" },
      );
    }
    const auth = await authorizeWorkspaceFile({
      workspacePath: params.workspacePath,
      filePath: params.filePath,
      caller,
    });
    if (auth.ok === false) throw Object.assign(new Error(auth.error), { code: auth.code });
    const buf = await fs.readFile(auth.resolved);
    const fileSha256 = sha256Buffer(buf);
    const requestId = crypto.randomUUID();
    const ttlMs = Math.max(60_000, Math.min(24 * 3600_000, (Number(params.ttlMinutes) || 15) * 60_000));
    const rec: ExportApprovalRecord = {
      requestId,
      workspacePath: auth.root,
      filePath: auth.relPath,
      fileSha256,
      requesterSub: caller.userSub,
      requesterDeviceId: caller.deviceId,
      recipient: String(params.recipient || "").trim().slice(0, 120),
      purpose: String(params.purpose || "").trim().slice(0, 200),
      status: "pending",
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    };
    records.set(requestId, rec);
    return { requestId, status: rec.status, fileSha256, expiresAt: rec.expiresAt };
  }

  function approveExport(params: {
    requestId: string;
    approved: boolean;
    approverSub: string;
    trustedAuthority: boolean;
  }) {
    if (!params.trustedAuthority) {
      throw Object.assign(new Error("非可信审批来源，拒绝处理外发审批"), { code: "UNTRUSTED_APPROVER" });
    }
    const rec = records.get(String(params.requestId || ""));
    if (!rec) throw new Error("未找到对应的外发申请");
    if (Date.parse(rec.expiresAt) <= Date.now()) {
      rec.status = "expired";
      throw new Error("该外发申请已过期");
    }
    if (rec.status !== "pending") {
      throw new Error("该外发申请已处理，不可重复审批");
    }
    // 申请人绝不能自己批准自己的外发申请
    if (params.approverSub && rec.requesterSub && params.approverSub === rec.requesterSub) {
      throw Object.assign(new Error("申请人不能自行批准外发/下载申请"), { code: "SELF_APPROVAL_FORBIDDEN" });
    }
    rec.status = params.approved ? "approved" : "rejected";
    rec.approverSub = params.approverSub;
    rec.approvedAt = new Date().toISOString();
    return { requestId: rec.requestId, status: rec.status, approverSub: rec.approverSub, approvedAt: rec.approvedAt };
  }

  async function consumeApprovedExport(params: {
    requestId: string;
    recipient?: string;
  }, caller: RemoteCallerContext) {
    if (!caller.policy.approvalAuthority?.trusted || !caller.policy.allowDownloadOriginal) {
      throw Object.assign(new Error("尚未接入可信单位外发审批来源，原件下载已关闭"), { code: "EXPORT_APPROVAL_UNAVAILABLE" });
    }
    const rec = records.get(String(params.requestId || ""));
    if (!rec) throw new Error("未找到外发批准记录");
    if (rec.status === "consumed") throw Object.assign(new Error("该外发批准已使用（仅限一次）"), { code: "APPROVAL_ALREADY_USED" });
    if (rec.status !== "approved") throw new Error("该文件未获有效外发批准");
    if (Date.parse(rec.expiresAt) <= Date.now()) {
      rec.status = "expired";
      throw new Error("外发批准已过期");
    }
    if (rec.requesterDeviceId !== caller.deviceId || (rec.requesterSub && rec.requesterSub !== caller.userSub)) {
      throw new Error("设备或申请人与外发批准不一致");
    }
    if (params.recipient && params.recipient !== rec.recipient) {
      throw new Error("接收人与外发批准不一致，请重新申请");
    }
    const auth = await authorizeWorkspaceFile({
      workspacePath: rec.workspacePath,
      filePath: rec.filePath,
      caller,
    });
    if (auth.ok === false) throw Object.assign(new Error(auth.error), { code: auth.code });
    const buf = await fs.readFile(auth.resolved);
    const currentHash = sha256Buffer(buf);
    if (currentHash !== rec.fileSha256) {
      throw Object.assign(new Error("文件版本已变更，原外发批准已失效，请重新申请"), { code: "FILE_VERSION_MISMATCH" });
    }
    rec.status = "consumed";
    return {
      name: path.basename(auth.resolved),
      mimeType: guessMimeType(auth.resolved),
      size: buf.length,
      fileSha256: currentHash,
      dataBase64: buf.toString("base64"),
    };
  }

  return { requestExport, approveExport, consumeApprovedExport };
}
