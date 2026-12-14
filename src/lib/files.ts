// 工作区文件相关的纯函数：预览类型判定、面包屑、附件构造、名称筛选、diff 解析与目录树组装。
// 原先内联在 App.tsx，文件面板、审阅面板、输入框引用共用。
import type { Attachment, GitReviewFile, WorkspaceEntry } from "../types";

export const WORKSPACE_FILE_DRAG_TYPE = "application/x-dyworker-workspace-file";

// 会话记录既可能含工作区相对路径，也可能直接记录了跨工作区文件的完整路径。
export function resolveReviewPath(path: string, workspacePath: string): string {
  if (!path) return "";
  if (/^(?:[a-z]:[\\/]|[\\/])/i.test(path)) return path;
  if (!workspacePath) return "";
  const separator = workspacePath.includes("\\") ? "\\" : "/";
  return workspacePath.replace(/[\\/]+$/, "") + separator + path.replace(/[\\/]/g, separator);
}

export function isMarkdownFile(filePath: string) {
  return /\.(?:md|markdown)$/i.test(filePath);
}

// 可在代码标签页预览的文本文件类型(其余交给系统默认应用)
const TEXT_PREVIEW_EXTENSIONS = new Set([
  "js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "json", "jsonc",
  "css", "scss", "less", "html", "htm", "svg", "xml",
  "py", "sh", "bash", "zsh", "md", "markdown", "txt", "log",
  "yml", "yaml", "toml", "ini", "cfg", "conf", "env", "properties",
  "java", "c", "h", "cpp", "cc", "cxx", "hpp", "go", "rs", "rb", "php", "sql", "vue",
  "gitignore", "gitattributes", "editorconfig", "dockerignore", "npmignore",
]);

export function fileExtension(filePath: string) {
  const name = filePath.split(/[\\/]/).pop() || "";
  if (name.startsWith(".") && !name.includes(".", 1)) return name.slice(1).toLowerCase(); // .gitignore 等点文件
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isTextPreviewFile(filePath: string) {
  return TEXT_PREVIEW_EXTENSIONS.has(fileExtension(filePath));
}

// 面包屑:工作区名 › 目录 › 文件
export function codeBreadcrumbSegments(filePath: string, workspacePath: string) {
  const root = workspacePath.replace(/[\\/]+$/, "");
  let relative = filePath;
  if (root && (filePath.startsWith(`${root}/`) || filePath.startsWith(`${root}\\`))) {
    relative = filePath.slice(root.length + 1);
  }
  const workspaceName = root.split(/[\\/]/).pop() || root;
  return [workspaceName, ...relative.split(/[\\/]/).filter(Boolean)];
}

export function workspaceRelativePath(entryPath: string, workspacePath: string): string {
  const norm = (value: string) => String(value || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const root = norm(workspacePath);
  const target = norm(entryPath);
  if (root && (target === root || target.startsWith(`${root}/`))) {
    return target.slice(root.length).replace(/^\/+/, "");
  }
  return target.split("/").pop() || target;
}

export function workspaceFileAttachment(file: WorkspaceEntry): Attachment {
  const isImage = /\.(png|jpe?g|gif|bmp|webp)$/i.test(file.name);
  return {
    name: file.name,
    path: file.path,
    size: 0,
    mimeType: isImage ? "image/*" : "text/plain",
    isImage,
  };
}

export function workspaceDirectoryAttachment(dir: WorkspaceEntry, tokenName?: string): Attachment {
  const cleanName = tokenName || (dir.name.endsWith("/") ? dir.name : `${dir.name}/`);
  return {
    name: cleanName,
    path: dir.path,
    size: 0,
    mimeType: "inode/directory",
    isImage: false,
    isDirectory: true,
  };
}

export interface WorkspaceTarget extends WorkspaceEntry {
  relativePath: string;
  mentionToken: string;
}

export function flattenWorkspaceTargets(entries: WorkspaceEntry[], workspacePath: string): WorkspaceTarget[] {
  const out: WorkspaceTarget[] = [];
  const walk = (list: WorkspaceEntry[]) => {
    for (const entry of list || []) {
      const rel = workspaceRelativePath(entry.path, workspacePath) || entry.name;
      const isDir = entry.kind === "directory";
      out.push({
        ...entry,
        relativePath: rel,
        mentionToken: isDir ? `${rel.replace(/\/+$/, "")}/` : entry.name,
      });
      if (entry.children?.length) walk(entry.children);
    }
  };
  walk(entries);
  return out;
}

export function filterAtMentionTargets(targets: WorkspaceTarget[], rawQuery: string, limit = 12): WorkspaceTarget[] {
  const query = String(rawQuery || "").trim().replace(/^@+/, "");
  const lower = query.toLowerCase();
  const hasSlash = lower.includes("/");

  if (!lower) {
    // 无查询词时：顶层条目优先，目录排在同级文件之前
    const scored = targets.map((item, idx) => {
      const depth = item.relativePath.split("/").length;
      return { item, score: (depth === 1 ? 0 : 100 + depth) + (item.kind === "directory" ? 0 : 10), idx };
    });
    scored.sort((a, b) => a.score - b.score || a.idx - b.idx);
    return scored.slice(0, limit).map((row) => row.item);
  }

  if (hasSlash) {
    const slashIdx = lower.lastIndexOf("/");
    const dirPrefix = lower.slice(0, slashIdx);
    const tail = lower.slice(slashIdx + 1);
    const directChildren: WorkspaceTarget[] = [];
    const fallbackMatches: WorkspaceTarget[] = [];

    for (const item of targets) {
      const relLower = item.relativePath.toLowerCase();
      if (dirPrefix) {
        if (!relLower.startsWith(`${dirPrefix}/`)) {
          if (relLower.includes(lower)) fallbackMatches.push(item);
          continue;
        }
        const rest = relLower.slice(dirPrefix.length + 1);
        if (!rest.includes("/")) {
          if (!tail || rest.startsWith(tail) || rest.includes(tail)) directChildren.push(item);
        } else if (tail && rest.includes(tail)) {
          fallbackMatches.push(item);
        }
      } else {
        // 以 `/` 开头：匹配顶层
        if (!relLower.includes("/") && (!tail || relLower.includes(tail))) directChildren.push(item);
        else if (relLower.includes(tail)) fallbackMatches.push(item);
      }
    }
    const sortDirFirst = (a: WorkspaceTarget, b: WorkspaceTarget) => {
      if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
      if (tail) {
        const aStarts = a.name.toLowerCase().startsWith(tail) ? 0 : 1;
        const bStarts = b.name.toLowerCase().startsWith(tail) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
      }
      return a.relativePath.localeCompare(b.relativePath, "zh-CN", { numeric: true });
    };
    directChildren.sort(sortDirFirst);
    fallbackMatches.sort(sortDirFirst);
    return [...directChildren, ...fallbackMatches].slice(0, limit);
  }

  const matched = targets
    .filter((item) => item.name.toLowerCase().includes(lower) || item.relativePath.toLowerCase().includes(lower))
    .map((item, idx) => {
      const nameLower = item.name.toLowerCase();
      const starts = nameLower.startsWith(lower) ? 0 : 1;
      const dirWeight = item.kind === "directory" ? 0 : 1;
      const depth = item.relativePath.split("/").length;
      return { item, score: starts * 100 + dirWeight * 10 + depth, idx };
    });
  matched.sort((a, b) => a.score - b.score || a.idx - b.idx);
  return matched.slice(0, limit).map((row) => row.item);
}

// 默认按名称筛选。审阅面板还匹配工作区内的相对路径，不让工作区名称命中所有文件。
export function filterWorkspaceEntries(entries: WorkspaceEntry[], query: string, matchPath = false): WorkspaceEntry[] {
  const keyword = (matchPath ? query.replace(/\\/g, "/") : query).trim().toLowerCase();
  if (!keyword) return entries;
  const walk = (list: WorkspaceEntry[], prefix: string): WorkspaceEntry[] => {
    const filtered: WorkspaceEntry[] = [];
    for (const entry of list) {
      const path = prefix + entry.name;
      const matches = path.toLowerCase().includes(keyword);
      if (entry.kind === "directory") {
        const children = entry.children?.length ? walk(entry.children, matchPath ? path + "/" : "") : [];
        if (matches || children.length) filtered.push({ ...entry, children });
      } else if (matches) {
        filtered.push(entry);
      }
    }
    return filtered;
  };
  return walk(entries, "");
}

// 按展开后的显示顺序取前 count 行，保留目录层级和已完整展示的分支对象。
export function takeWorkspaceEntries(entries: WorkspaceEntry[], count: number) {
  let remaining = count;
  let hasMore = false;
  const take = (list: WorkspaceEntry[]): WorkspaceEntry[] => {
    const visible: WorkspaceEntry[] = [];
    for (const entry of list) {
      if (remaining <= 0) {
        hasMore = true;
        break;
      }
      remaining -= 1;
      const children = entry.children?.length ? take(entry.children) : entry.children;
      visible.push(hasMore ? { ...entry, children } : entry);
    }
    return visible;
  };
  return { entries: take(entries), hasMore };
}

export type ReviewDiffRow =
  | { type: "add"; newNo: number; text: string }
  | { type: "del"; oldNo: number; text: string }
  | { type: "ctx"; oldNo: number; newNo: number; text: string }
  | { type: "edit"; number: number }
  | { type: "truncated" }
  | { type: "gap"; count: number };

// Git 返回单次对比，会话会把同一文件的多次编辑拼接起来。按区块的行数
// 识别下一段文件头，避免把正文中以 --- / +++ 开头的变更误判为文件头。
export function parseReviewDiff(diff: string): ReviewDiffRow[] {
  const rows: ReviewDiffRow[] = [];
  const hunkPattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
  let oldNo = 1;
  let newNo = 1;
  let oldEnd = 1;
  let newEnd = 1;
  let edit = 1;
  for (const line of diff.split(/\r?\n/)) {
    const hunk = hunkPattern.exec(line);
    if (hunk) {
      // 长度为 0 时起点是改动前一行；省略长度则表示 1 行。
      const oldCount = Number(hunk[2] ?? 1);
      const newCount = Number(hunk[4] ?? 1);
      const nextOld = Number(hunk[1]) + (oldCount ? 0 : 1);
      const nextNew = Number(hunk[3]) + (newCount ? 0 : 1);
      const gap = oldCount ? nextOld - oldNo : nextNew - newNo;
      if (gap > 0) rows.push({ type: "gap", count: gap });
      oldNo = nextOld;
      newNo = nextNew;
      oldEnd = oldNo + oldCount;
      newEnd = newNo + newCount;
      continue;
    }
    if (line === "…（内容过长，已截断）") {
      rows.push({ type: "truncated" });
      oldEnd = oldNo;
      newEnd = newNo;
      continue;
    }
    if (oldNo >= oldEnd && newNo >= newEnd) {
      if (line.startsWith("--- ") && rows.length) {
        rows.push({ type: "edit", number: ++edit });
        oldNo = newNo = oldEnd = newEnd = 1;
      }
      continue;
    }
    const marker = line[0];
    const text = line.slice(1);
    if (marker === "+") rows.push({ type: "add", newNo: newNo++, text });
    else if (marker === "-") rows.push({ type: "del", oldNo: oldNo++, text });
    else if (marker === " ") rows.push({ type: "ctx", oldNo: oldNo++, newNo: newNo++, text });
  }
  return rows;
}

export type ReviewTreeDir = { name: string; path: string; dirs: ReviewTreeDir[]; files: GitReviewFile[] };

// 把扁平的文件路径列表组装成目录树（对照 Codex 审阅页右侧的分组文件列表）
export function buildReviewTree(files: GitReviewFile[], workspacePath = ""): ReviewTreeDir {
  const root: ReviewTreeDir = { name: "", path: "", dirs: [], files: [] };
  const directories = new Map<string, ReviewTreeDir>();
  const prefix = workspacePath.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
  const windows = /^(?:[a-z]:\/|\/\/)/i.test(prefix);
  for (const file of files) {
    // 保留文件的原始路径供跳转，只有目录展示使用相对路径。工作区外的路径保留根标记。
    let path = file.path.replace(/\\/g, "/").replace(/^\.\//, "");
    if (workspacePath && (windows ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix))) {
      path = path.slice(prefix.length);
    }
    const segments = path.split("/").filter(Boolean);
    if (segments.length > 1 && path.startsWith("/")) segments[0] = (path.startsWith("//") ? "//" : "/") + segments[0];
    let node = root;
    for (let index = 0; index < segments.length - 1; index++) {
      const dirPath = node.path ? `${node.path}/${segments[index]}` : segments[index];
      let next = directories.get(dirPath);
      if (!next) {
        next = { name: segments[index], path: dirPath, dirs: [], files: [] };
        directories.set(dirPath, next);
        node.dirs.push(next);
      }
      node = next;
    }
    node.files.push(file);
  }
  return root;
}
