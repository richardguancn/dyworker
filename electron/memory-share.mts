// 个人记忆局域网分享打包与导入核心模块：
// - 支持三种分享粒度：单条记忆（single）、整页/整类记忆（page）、全部长期记忆（all）
// - 默认排除随应用发布的内置模型认知（builtIn），全量分享额外排除临时会话记忆（session）
// - 接收方在 memoryService.mutate() 锁内去重并落盘 wiki，跨机不存在的项目目录自动降级为全局记忆
//
// 纯逻辑模块（不 import electron），便于单元测试与端到端回环测试。

import crypto from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { normalizeMemoryItem } from "./memory.mts";
import { integrateItems, readWikiPages } from "./memory-wiki.mts";
import { writeJson } from "./host/io.mts";

export const MEMORY_SHARE_FORMAT = "dyworker-memory-share";
export const MEMORY_SHARE_VERSION = 1;
export const MAX_MEMORY_SHARE_BYTES = 10 * 1024 * 1024;
export const MAX_MEMORY_SHARE_ITEMS = 2000;

export type MemoryShareScope = "single" | "page" | "all";

export interface MemoryShareItem {
  name: string;
  category: string;
  kind: string;
  content: string;
  scope: "global" | "workspace" | "session";
  workspacePath: string;
  workspaceName: string;
}

export interface MemorySharePackage {
  format: string;
  version: number;
  exportedAt: string;
  appVersion: string;
  scope: MemoryShareScope;
  title: string;
  items: MemoryShareItem[];
}

function clean(value: unknown): string {
  return String(value ?? "").trim();
}

function normalizeWorkspacePath(value: unknown): string {
  const workspacePath = clean(value);
  if (!workspacePath) return "";
  const normalized = path.normalize(workspacePath);
  const root = path.parse(normalized).root;
  return normalized === root ? root : normalized.replace(/[\\/]+$/, "");
}

function safeFileStem(value: string): string {
  const stem = clean(value)
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return stem || "dyworker-memories";
}

function memoryFingerprint(scope: string, workspacePath: string, content: string): string {
  return `${clean(scope)}::${normalizeWorkspacePath(workspacePath)}::${clean(content)}`;
}

function toShareItem(row: any, page: any): MemoryShareItem {
  const isSession = page?.relPath === "pages/session.md" || Boolean(row?.sessionId);
  const isWorkspace = !isSession && page?.scope === "workspace" && clean(page?.workspacePath);
  const workspacePath = isWorkspace ? normalizeWorkspacePath(page.workspacePath) : "";
  return {
    name: clean(row?.name).slice(0, 30),
    category: clean(row?.category) || clean(page?.title) || "常用信息",
    kind: clean(row?.kind) || "fact",
    content: clean(row?.content),
    scope: isSession ? "session" : isWorkspace ? "workspace" : "global",
    workspacePath,
    workspaceName: workspacePath ? path.basename(workspacePath) : "",
  };
}

/** 根据所选粒度打包个人记忆为 JSON 缓冲区 */
export function buildMemorySharePackage(options: {
  pages: any[];
  scope: MemoryShareScope;
  memoryId?: string;
  pageRelPath?: string;
  appVersion?: string;
}): {
  ok: boolean;
  error?: string;
  buffer?: Buffer;
  fileName?: string;
  title?: string;
  meta?: {
    memoryCount: number;
    scope: MemoryShareScope;
    scopeLabel: string;
    categories: string[];
    preview: string;
    workspaceItemCount: number;
  };
} {
  const pages = Array.isArray(options.pages) ? options.pages : [];
  const scope: MemoryShareScope = options.scope === "single" || options.scope === "page" ? options.scope : "all";

  let items: MemoryShareItem[] = [];
  let title = "全部个人记忆";
  let scopeLabel = "全部个人记忆";

  if (scope === "single") {
    const targetId = clean(options.memoryId);
    if (!targetId) return { ok: false, error: "缺少要分享的记忆标识" };
    let matched: { row: any; page: any } | null = null;
    for (const page of pages) {
      for (const row of page?.rows || []) {
        if (clean(row?.id) === targetId) {
          matched = { row, page };
          break;
        }
      }
      if (matched) break;
    }
    if (!matched) return { ok: false, error: "找不到指定的记忆" };
    if (matched.row?.builtIn || matched.page?.relPath === "pages/builtin.md") {
      return { ok: false, error: "内置模型认知不支持局域网分享" };
    }
    const shareItem = toShareItem(matched.row, matched.page);
    if (!shareItem.content) return { ok: false, error: "记忆内容为空，无法分享" };
    items = [shareItem];
    title = shareItem.name || shareItem.content.slice(0, 28);
    scopeLabel = "单条记忆";
  } else if (scope === "page") {
    const relPath = clean(options.pageRelPath);
    if (!relPath) return { ok: false, error: "缺少要分享的记忆页面路径" };
    if (relPath === "pages/builtin.md") {
      return { ok: false, error: "内置模型认知不支持局域网分享" };
    }
    const page = pages.find((item) => clean(item?.relPath) === relPath);
    if (!page) return { ok: false, error: "找不到指定的记忆页面" };
    items = (page.rows || [])
      .filter((row: any) => !row?.builtIn && clean(row?.content))
      .map((row: any) => toShareItem(row, page));
    title = clean(page.title) || "记忆页面";
    scopeLabel = page.scope === "workspace" ? "项目记忆页" : "记忆分类页";
  } else {
    for (const page of pages) {
      if (!page || page.relPath === "pages/builtin.md" || page.relPath === "pages/session.md") continue;
      for (const row of page.rows || []) {
        if (row?.builtIn || row?.sessionId || !clean(row?.content)) continue;
        items.push(toShareItem(row, page));
      }
    }
    title = "全部个人记忆";
    scopeLabel = "全部长期记忆";
  }

  if (!items.length) {
    return { ok: false, error: "没有可分享的个人记忆" };
  }
  if (items.length > MAX_MEMORY_SHARE_ITEMS) {
    return { ok: false, error: `单次最多分享 ${MAX_MEMORY_SHARE_ITEMS} 条记忆，请按页面分批分享` };
  }

  const pkg: MemorySharePackage = {
    format: MEMORY_SHARE_FORMAT,
    version: MEMORY_SHARE_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: clean(options.appVersion),
    scope,
    title,
    items,
  };

  const buffer = Buffer.from(JSON.stringify(pkg, null, 2), "utf8");
  if (buffer.length > MAX_MEMORY_SHARE_BYTES) {
    return { ok: false, error: "记忆分享数据超过 10MB 限制，请分批分享" };
  }

  const categories = [...new Set(items.map((item) => item.category).filter(Boolean))].slice(0, 5);
  const workspaceItemCount = items.filter((item) => item.scope === "workspace").length;
  const preview = items[0].content.slice(0, 80);

  return {
    ok: true,
    buffer,
    fileName: `${safeFileStem(title)}.dymemory.json`,
    title,
    meta: {
      memoryCount: items.length,
      scope,
      scopeLabel,
      categories,
      preview,
      workspaceItemCount,
    },
  };
}

/** 解析并校验接收到的记忆分享包 */
export function parseMemorySharePackage(raw: string | Buffer): {
  ok: boolean;
  error?: string;
  package?: MemorySharePackage;
} {
  let parsed: any;
  try {
    const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw || "");
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "收到的记忆数据格式无效" };
  }

  if (
    !parsed
    || parsed.format !== MEMORY_SHARE_FORMAT
    || Number(parsed.version) !== MEMORY_SHARE_VERSION
    || !Array.isArray(parsed.items)
  ) {
    return { ok: false, error: "不支持的记忆分享包格式或版本" };
  }

  if (parsed.items.length === 0 || parsed.items.length > MAX_MEMORY_SHARE_ITEMS) {
    return { ok: false, error: "记忆分享包条目数量无效" };
  }

  return { ok: true, package: parsed as MemorySharePackage };
}

/** 将记忆分享包去重并安全导入到接收方长期记忆知识库（wiki） */
export async function importMemorySharePackage(options: {
  buffer: Buffer;
  memoryService: {
    mutate: <T>(op: () => T | Promise<T>) => Promise<T>;
    wikiReady: () => Promise<void>;
    wikiRoot: () => string;
    readSaved: () => Promise<any[]>;
    provenance: () => Promise<{ aliases: Record<string, string>; sources: Record<string, any[]> }>;
    file: (name: string) => string;
  };
  pathExists?: (p: string) => boolean;
  senderName?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  added?: number;
  skipped?: number;
  convertedToGlobal?: number;
  total?: number;
}> {
  const { buffer, memoryService, pathExists = existsSync, senderName } = options;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, error: "记忆分享数据为空" };
  }
  if (buffer.length > MAX_MEMORY_SHARE_BYTES) {
    return { ok: false, error: "记忆分享数据超过大小限制" };
  }

  const parsed = parseMemorySharePackage(buffer);
  if (!parsed.ok || !parsed.package) {
    return { ok: false, error: parsed.error || "记忆分享数据无效" };
  }

  return await memoryService.mutate(async () => {
    await memoryService.wikiReady();
    const root = memoryService.wikiRoot();
    const [existingPages, savedItems] = await Promise.all([
      readWikiPages(root),
      memoryService.readSaved(),
    ]);

    const seen = new Set<string>();
    for (const page of existingPages) {
      const pageScope = page.scope === "workspace" ? "workspace" : "global";
      const pageWorkspace = pageScope === "workspace" ? page.workspacePath || "" : "";
      for (const row of page.rows || []) {
        if (!clean(row?.content)) continue;
        seen.add(memoryFingerprint(pageScope, pageWorkspace, row.content));
      }
    }
    for (const item of savedItems) {
      if (!item || item.scope === "session" || !clean(item.content)) continue;
      seen.add(memoryFingerprint(item.scope, item.workspacePath || "", item.content));
    }

    const toIntegrate: any[] = [];
    let skipped = 0;
    let convertedToGlobal = 0;

    for (const rawItem of parsed.package!.items) {
      const rawContent = clean(rawItem?.content);
      if (!rawContent) continue;

      let targetScope: "global" | "workspace" = "global";
      let targetWorkspace = "";

      if (rawItem?.scope === "workspace") {
        const candidateWorkspace = normalizeWorkspacePath(rawItem.workspacePath);
        if (candidateWorkspace && pathExists(candidateWorkspace)) {
          targetScope = "workspace";
          targetWorkspace = candidateWorkspace;
        } else {
          targetScope = "global";
          targetWorkspace = "";
          convertedToGlobal += 1;
        }
      } else {
        targetScope = "global";
        targetWorkspace = "";
      }

      const normalized = normalizeMemoryItem({
        id: crypto.randomUUID(),
        name: clean(rawItem?.name),
        category: clean(rawItem?.category) || "常用信息",
        kind: clean(rawItem?.kind),
        content: rawContent,
        scope: targetScope,
        workspacePath: targetWorkspace,
        createdAt: new Date().toISOString(),
      });
      if (!normalized) continue;

      const fp = memoryFingerprint(normalized.scope, normalized.workspacePath, normalized.content);
      if (seen.has(fp)) {
        skipped += 1;
        continue;
      }

      seen.add(fp);
      toIntegrate.push(normalized);
    }

    if (toIntegrate.length > 0) {
      const logTitle = clean(senderName) ? `局域网导入（来自 ${clean(senderName)}）` : "局域网导入";
      await integrateItems(root, toIntegrate, { logTitle });
      const provenance = await memoryService.provenance();
      for (const item of toIntegrate) {
        provenance.sources[item.id] = [{ ...item, originSessionId: "" }];
      }
      await writeJson(memoryService.file("memory-provenance.json"), provenance);
    }

    return {
      ok: true,
      added: toIntegrate.length,
      skipped,
      convertedToGlobal,
      total: parsed.package!.items.length,
    };
  });
}
