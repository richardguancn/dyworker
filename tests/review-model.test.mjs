import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gitFileDiff, gitReviewOverview } from "../electron/git.mts";
import { listWorkspace } from "../electron/workspace.mts";
import {
  readReviewRepositories, repositoryFiles, reviewFileRoot, reviewRoots, reviewTotals, snapshotFiles,
} from "../src/features/review/reviewModel.ts";
import { buildReviewTree, filterWorkspaceEntries, flattenWorkspaceTargets, parseReviewDiff, resolveReviewPath } from "../src/lib/files.ts";

test("真实父子仓库中同名文件独立计数，按各自的仓库路径生成对比", async (t) => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-review-"));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const nested = path.join(workspace, "packages", "模块 one");
  for (const [root, content] of [[workspace, "父仓库\n"], [nested, "子仓库\n第二行\n"]]) {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: root });
    await fs.writeFile(path.join(root, "src", "index.ts"), content);
  }
  const entries = await listWorkspace(workspace);
  const roots = reviewRoots(workspace, entries);
  assert.deepEqual(roots, [workspace, nested]);
  assert.deepEqual(filterWorkspaceEntries(entries, ".git"), [], "检测仓库时不应暴露 .git 目录");
  const { repositories, failed } = await readReviewRepositories(roots, "HEAD",
    ({ workspacePath, base }) => gitReviewOverview(workspacePath, base), () => false);
  assert.deepEqual(failed, []);
  assert.deepEqual(repositories.map(repo => repo.prefix), ["", "packages/模块 one"]);
  const files = repositoryFiles(repositories);
  assert.deepEqual(files.map(file => file.path), ["src/index.ts", "packages/模块 one/src/index.ts"]);
  assert.deepEqual(reviewTotals(files), { added: 3, removed: 0 });
  for (const [index, file] of files.entries()) {
    assert.equal(file.git.root, roots[index]);
    assert.equal(file.git.path, "src/index.ts");
    assert.equal(file.status, "U");
    const result = await gitFileDiff(file.git.root, file.git.base, file.git.path, true);
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(parseReviewDiff(result.diff).map(line => line.text), index ? ["子仓库", "第二行"] : ["父仓库"]);
  }

  const matches = filterWorkspaceEntries(entries, "模块 ONE\\src\\INDEX", true);
  assert.deepEqual(flattenWorkspaceTargets(matches, workspace).map(entry => entry.relativePath), [
    "packages", "packages/模块 one", "packages/模块 one/src", "packages/模块 one/src/index.ts",
  ]);
  assert.deepEqual(filterWorkspaceEntries(entries, path.basename(workspace), true), []);
  assert.deepEqual(filterWorkspaceEntries(entries, "src/index.ts"), [], "普通文件面板默认只筛选名称");
});

test("父仓库列出的未跟踪子仓库目录不重复计入，路径前缀相近的文件仍保留", () => {
  const untracked = (path) => ({ path, status: "U", added: 1, removed: 0 });
  const files = repositoryFiles([
    { root: "/work", prefix: "", overview: { base: "HEAD", files: [untracked("api/"), untracked("api-next/main.ts")] } },
    { root: "/work/api", prefix: "api", overview: { base: "origin/main", files: [untracked("main.ts")] } },
  ]);
  assert.deepEqual(files.map(file => file.path), ["api-next/main.ts", "api/main.ts"]);
  assert.deepEqual(files[1].git, { root: "/work/api", path: "main.ts", base: "origin/main" });
  assert.deepEqual(reviewTotals(files), { added: 2, removed: 0 });
});

test("历史记录只用当轮保存的内容，缺少逐行记录时保留统计，不借用同路径的当前差异", () => {
  const changes = [
    { path: "src/index.ts", added: 8, removed: 5 },
    { path: "new.txt", added: 1, removed: 0, diff: "--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+新增" },
    { path: "old.txt", added: 0, removed: 1, diff: "--- a/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-删除" },
  ];
  const files = snapshotFiles(changes);
  assert.deepEqual(files.map(file => file.status), ["M", "A", "D"]);
  assert.deepEqual(files[0], { ...changes[0], status: "M" });
  assert.ok(files.every(file => !file.git));
  assert.equal(files[1].diff, changes[1].diff);
  assert.deepEqual(reviewTotals(files), { added: 9, removed: 6 });
  assert.deepEqual(reviewTotals([]), { added: 0, removed: 0 });
});

test("文件正文中的 /dev/null 不会被错当成新增或删除的文件头", () => {
  const [file] = snapshotFiles([{
    path: "notes.txt", added: 1, removed: 1,
    diff: "--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@\n--- /dev/null\n+++ /dev/null\n",
  }]);
  assert.equal(file.status, "M");
});

test("工作区内外路径按目录边界区分，相对路径归入最深一层仓库", () => {
  const workspace = "/home/work";
  const roots = [workspace, "/home/work/api", "/home/work/api/docs"];
  assert.equal(reviewFileRoot("api/docs/index.md", workspace, roots), roots[2]);
  assert.equal(reviewFileRoot("./api/src/main.ts", workspace, roots), roots[1]);
  assert.equal(reviewFileRoot("api/docs/../main.ts", workspace, roots), roots[1]);
  assert.equal(reviewFileRoot("../other/src/main.ts", workspace, roots), "");
  assert.equal(reviewFileRoot("/home/work/api-next/index.md", workspace, roots), workspace);
  assert.equal(reviewFileRoot("/home/work-next/index.md", workspace, roots), "");
  assert.equal(resolveReviewPath("file.ts", ""), "");
  assert.equal(resolveReviewPath("/outside/file.ts", workspace), "/outside/file.ts");
  assert.deepEqual(reviewRoots("", []), []);
  const items = ["./src/a.ts", "/home/work/src/b.ts", "/home/work-next/src/a.ts"].map(path => ({ path }));
  const tree = buildReviewTree(items, workspace);
  assert.deepEqual(tree.dirs.map(dir => dir.name), ["src", "/home"]);
  assert.deepEqual(tree.dirs[0].files, items.slice(0, 2));
  assert.equal(tree.dirs[1].dirs[0].dirs[0].files[0].path, items[2].path);
});

test("Windows 盘符、网络路径和混合分隔符在文件树与仓库筛选中保持一致", () => {
  const workspace = "C:\\Work";
  const roots = [workspace, "C:\\Work\\pkg"];
  const networkPath = "\\\\server\\share\\index.ts";
  const nestedPath = "c:\\WORK\\pkg";
  assert.deepEqual(reviewRoots(workspace, [
    { name: "pkg", kind: "directory", repository: true, path: nestedPath },
    { name: "other", kind: "directory", repository: true, path: "C:\\Work-next\\other" },
  ]), [workspace, nestedPath]);
  assert.equal(resolveReviewPath("pkg/src/index.ts", workspace), "C:\\Work\\pkg\\src\\index.ts");
  assert.equal(resolveReviewPath(networkPath, workspace), networkPath);
  assert.equal(reviewFileRoot("c:/work/PKG/src/index.ts", workspace, roots), roots[1]);
  assert.equal(reviewFileRoot("D:\\Work\\index.ts", workspace, roots), "");
  const share = "\\\\server\\SHARE";
  assert.equal(reviewFileRoot(networkPath, share, [share]), share);
  const tree = buildReviewTree([{ path: "c:/work/pkg/a.ts" }, { path: "pkg\\b.ts" }, { path: networkPath }], workspace);
  assert.deepEqual(tree.dirs.map(dir => dir.name), ["pkg", "//server"]);
  assert.deepEqual(tree.dirs[0].files.map(file => file.path), ["c:/work/pkg/a.ts", "pkg\\b.ts"]);
});

test("单个仓库不可读时其余仓库仍可审阅，取消后不再读取下一批", async () => {
  const roots = ["/work", "/work/api", "/work/web", "/work/mobile"];
  const requested = [];
  let cancelled = false;
  const result = await readReviewRepositories(roots, "origin/main", async ({ workspacePath, base }) => {
    requested.push([workspacePath, base]);
    if (workspacePath === roots[0]) return { isRepo: false };
    if (workspacePath === roots[1]) throw new Error("读取失败");
    cancelled = true;
    return { isRepo: true, files: [], base };
  }, () => cancelled);
  assert.deepEqual(requested, roots.slice(0, 3).map(root => [root, "origin/main"]));
  assert.deepEqual(result.failed, [roots[1]]);
  assert.deepEqual(result.repositories.map(repo => repo.prefix), ["web"]);
});
