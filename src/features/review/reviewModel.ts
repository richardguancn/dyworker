import type { FileChange, GitReviewFile, GitReviewOverview, WorkspaceEntry } from "../../types";
import { resolveReviewPath } from "../../lib/files.ts";

export type ReviewRepository = { root: string; prefix: string; overview: GitReviewOverview };
export type ReviewFile = GitReviewFile & {
  diff?: string;
  // 跨仓库展示使用工作区路径，实际操作始终传回原仓库和原路径。
  git?: { root: string; path: string; base: string };
};

const normalize = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");

function pathKey(path: string) {
  const value = normalize(path);
  const windows = /^(?:[a-z]:|\/\/)/i.test(value);
  const parts: string[] = [];
  for (const part of (windows ? value.toLowerCase() : value).split("/")) {
    if (part === ".") continue;
    if (part === "..") {
      if (parts.length > 1) parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

export function reviewRoots(workspace: string, entries: WorkspaceEntry[]) {
  if (!workspace) return [];
  const roots = [workspace];
  const prefix = pathKey(workspace) + "/";
  const visit = (items: WorkspaceEntry[]) => {
    for (const item of items) {
      if (item.kind !== "directory") continue;
      if (item.repository && pathKey(item.path).startsWith(prefix)) roots.push(item.path);
      if (item.children) visit(item.children);
    }
  };
  visit(entries);
  return roots;
}

// 分批加载，避免同时为每个子仓库启动多个 Git 进程。
export async function readReviewRepositories(
  roots: string[], base: string, read: (payload: { workspacePath: string; base: string }) => Promise<GitReviewOverview>,
  cancelled: () => boolean,
) {
  const repositories: ReviewRepository[] = [];
  const workspace = normalize(roots[0] || "");
  const failed: string[] = [];
  for (let start = 0; start < roots.length && !cancelled(); start += 3) {
    const batch = roots.slice(start, start + 3);
    const results = await Promise.allSettled(batch.map(workspacePath => read({ workspacePath, base })));
    results.forEach((result, index) => {
      const root = batch[index];
      if (result.status === "rejected") failed.push(root);
      else if (result.value?.isRepo) {
        const prefix = normalize(root).slice(workspace.length + 1);
        repositories.push({ root, prefix, overview: result.value });
      }
    });
  }
  return { repositories, failed };
}

export function repositoryFiles(repos: ReviewRepository[]): ReviewFile[] {
  const nested = new Set(repos.map(repo => repo.prefix).filter(Boolean));
  return repos.flatMap(({ root, prefix, overview }) => overview.files.flatMap(file => {
    const path = prefix ? prefix + "/" + file.path : file.path;
    // 父仓库可能也将子仓库目录列为未跟踪项。
    if (file.status === "U" && nested.has(normalize(path))) return [];
    return [{ ...file, path, git: { root, base: overview.base, path: file.path } }];
  }));
}

export function snapshotFiles(changes: FileChange[]): ReviewFile[] {
  return changes.map(change => ({
    ...change,
    status: /^--- \/dev\/null\r?\n\+\+\+ /.test(change.diff || "") ? "A"
      : /^--- [^\n]*\n\+\+\+ \/dev\/null(?:\r?\n|$)/.test(change.diff || "") ? "D" : "M",
  }));
}

export function reviewFileRoot(path: string, workspace: string, roots: string[]) {
  const target = pathKey(resolveReviewPath(path, workspace));
  let best = "";
  for (const root of roots) {
    if (target.startsWith(pathKey(root) + "/") && root.length > best.length) best = root;
  }
  return best;
}

export function reviewTotals(files: FileChange[]) {
  return files.reduce((total, file) => ({ added: total.added + file.added, removed: total.removed + file.removed }), { added: 0, removed: 0 });
}
