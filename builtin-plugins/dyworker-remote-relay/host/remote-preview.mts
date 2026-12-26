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
  isPathInsideRoot,
  isPathWithinWorkspaces,
  normalizeClassification,
  type EnterpriseRemotePolicy,
  type RemoteClassification,
} from "./remote-security.mts";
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

  // 图片：仅传重编码后的预览图（不传原图、不含 EXIF）
  if (mimeType.startsWith("image/") && mimeType !== "image/svg+xml") {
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

  // HTML / SVG：电脑端消毒后以静态安全模式返回
  if (ext === ".html" || ext === ".htm" || ext === ".xhtml" || ext === ".svg") {
    const clean = sanitizeStaticHtmlForPreview(buffer.toString("utf8"));
    return {
      ...baseFields,
      previewMode: "static-html",
      isSVG: ext === ".svg",
      content: clean,
      fileVersionHash,
    };
  }

  // 多页 PDF：按页提取文本
  if (ext === ".pdf" || mimeType === "application/pdf") {
    const parsed = await extractPdfPage(buffer, page, search);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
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

  // .docx Word 文档：按页提取（剥离批注、修订删除记录、属性）
  if (ext === ".docx") {
    const parsed = extractDocxPages(buffer);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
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

  // .pptx 幻灯片：按页提取（跳过隐藏页与备注）
  if (ext === ".pptx") {
    const parsed = extractPptxPages(buffer);
    if (parsed.ok === false) {
      return { ...baseFields, previewMode: "unsupported", fileVersionHash, reason: parsed.error };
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

  // .xlsx 工作簿：仅返回可见工作表、可见行列、剥离受限字段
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
    const table = filterTableColumns(active.rows, summaryOnly ? restrictedFieldNames : restrictedFieldNames, rowOffset, rowLimit, search);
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

  // CSV / TSV：解析后剥离受限列并分页
  if (ext === ".csv" || ext === ".tsv") {
    const rawRows = parseCsvRows(buffer.toString("utf8"), ext === ".tsv" ? "\t" : ",");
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

  // 文本/Markdown/代码/JSON：分段返回
  if (buffer.subarray(0, 8192).includes(0)) {
    return {
      ...baseFields,
      previewMode: "unsupported",
      fileVersionHash,
      reason: "该文件为二进制格式，暂不支持电脑端安全预览，且默认不传输原件",
    };
  }
  const paged = paginateText(buffer.toString("utf8"), page, search);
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
