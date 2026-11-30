// 独立构建 @dyworker/cli（packages/cli/dist）：
// 编译 CLI 源码与无头必需的 electron 核心子集，并复制运行时静态脚本与模板，
// 确保打包产物脱离桌面壳与仓库源码即可通过 node / npm pack 自包含运行。
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliDir = path.join(root, "packages", "cli");
const distDir = path.join(cliDir, "dist");
const tscBin = path.join(root, "node_modules", "typescript", "bin", "tsc");

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

// 1. 静态资源复制（必须在 tsc 之前或并行，保持 dist/electron/* 相对布局与源码一致）
const electronOut = path.join(distDir, "electron");
mkdirSync(path.join(electronOut, "scripts"), { recursive: true });
mkdirSync(path.join(electronOut, "host", "dsh-runtime", "vendor"), { recursive: true });

cpSync(path.join(root, "electron", "reviewer-policy.md"), path.join(electronOut, "reviewer-policy.md"));
const requiredScripts = [
  "make_docx.py",
  "make_xlsx.py",
  "extract_office.py",
  "windows_command_runner.cjs",
  "windows_package_probe.cjs",
  "decision_server.py",
];
for (const name of requiredScripts) {
  const src = path.join(root, "electron", "scripts", name);
  if (existsSync(src)) {
    cpSync(src, path.join(electronOut, "scripts", name));
  }
}
cpSync(
  path.join(root, "electron", "host", "dsh-runtime", "vendor", "session-history.mjs"),
  path.join(electronOut, "host", "dsh-runtime", "vendor", "session-history.mjs"),
);

// 2. 编译 CLI 与无头核心
const tsc = spawnSync(process.execPath, [tscBin, "-p", path.join(cliDir, "tsconfig.json")], {
  cwd: root,
  stdio: "inherit",
});
if (tsc.status !== 0) {
  process.exit(tsc.status ?? 1);
}

try {
  chmodSync(path.join(cliDir, "bin", "dyw.mjs"), 0o755);
} catch {
  // Windows 等平台忽略 chmod 失败
}

// 3. 产物自检：入口齐全、静态脚本齐全、不存在顶层静态 electron 导入
const requiredBuilt = [
  "packages/cli/src/index.mjs",
  "electron/reviewer-policy.md",
  "electron/scripts/make_docx.py",
  "electron/scripts/make_xlsx.py",
  "electron/scripts/extract_office.py",
  "electron/host/dsh-runtime/vendor/session-history.mjs",
];
const missing = requiredBuilt.filter((rel) => !existsSync(path.join(distDir, rel)));
if (missing.length) {
  console.error(`[build-cli] 产物缺少关键文件：${missing.join("、")}`);
  process.exit(1);
}

const staticElectronImports = [];
function scanJs(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanJs(full);
    } else if (/\.(mjs|js)$/.test(entry.name)) {
      const content = readFileSync(full, "utf8");
      if (/^\s*import\s+[\s\S]*?\s+from\s+["']electron["']/m.test(content)) {
        staticElectronImports.push(path.relative(distDir, full));
      }
    }
  }
}
scanJs(distDir);
if (staticElectronImports.length) {
  console.error(`[build-cli] 检测到顶层静态 electron 导入：${staticElectronImports.join("、")}`);
  process.exit(1);
}

console.log("[build-cli] 构建并自检通过。");
