// 独立构建 @dyworker/cli（packages/cli/dist）：
// 编译 CLI 源码与无头必需的 electron 核心子集，并复制运行时静态脚本与模板，
// 确保打包产物脱离桌面壳与仓库源码即可通过 node / npm pack 自包含运行。
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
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
  "windows_acl_startup.cjs",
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
  "electron/scripts/windows_acl_startup.cjs",
  "electron/scripts/windows_command_runner.cjs",
  "electron/host/dsh-runtime/vendor/session-history.mjs",
];
const missing = requiredBuilt.filter((rel) => !existsSync(path.join(distDir, rel)));
if (missing.length) {
  console.error(`[build-cli] 产物缺少关键文件：${missing.join("、")}`);
  process.exit(1);
}

const builtins = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);
const staticElectronImports = [];
const externalImports = new Set();

function extractPackageName(spec) {
  return spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
}

function scanJs(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanJs(full);
    } else if (/\.(mjs|js|cjs)$/.test(entry.name)) {
      const content = readFileSync(full, "utf8");
      if (/^\s*import\s+[\s\S]*?\s+from\s+["']electron["']/m.test(content)) {
        staticElectronImports.push(path.relative(distDir, full));
      }
      for (const m of content.matchAll(/(?:^|[\n;])\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g)) {
        const spec = m[1];
        if (spec.startsWith(".") || spec.startsWith("/") || builtins.has(spec)) continue;
        externalImports.add(extractPackageName(spec));
      }
    }
  }
}
scanJs(distDir);
if (staticElectronImports.length) {
  console.error(`[build-cli] 检测到顶层静态 electron 导入：${staticElectronImports.join("、")}`);
  process.exit(1);
}

const cliPkg = JSON.parse(readFileSync(path.join(cliDir, "package.json"), "utf8"));
const cliDeps = new Set(Object.keys(cliPkg.dependencies || {}));
const missingDirectDeps = [...externalImports].filter((pkgName) => !cliDeps.has(pkgName)).sort();
if (missingDirectDeps.length) {
  console.error(`[build-cli] dist 静态导入缺少声明的 dependencies：${missingDirectDeps.join("、")}`);
  process.exit(1);
}

// 4. 校验 --legacy-peer-deps 独立安装时必需 peerDependencies 闭包无缺口
const rootNm = path.join(root, "node_modules");
const installed = new Map();
const queue = [...cliDeps];
while (queue.length) {
  const pkgName = queue.shift();
  if (installed.has(pkgName)) continue;
  const pkgDir = path.join(rootNm, pkgName);
  const pjPath = path.join(pkgDir, "package.json");
  if (!existsSync(pjPath)) continue;
  const pj = JSON.parse(readFileSync(pjPath, "utf8"));
  installed.set(pkgName, { pkgDir, pj });
  for (const depName of Object.keys(pj.dependencies || {})) {
    if (!installed.has(depName)) queue.push(depName);
  }
}

const missingPeers = [];
for (const [pkgName, { pkgDir, pj }] of installed) {
  const peers = pj.peerDependencies || {};
  const meta = pj.peerDependenciesMeta || {};
  for (const peerName of Object.keys(peers)) {
    if (meta[peerName]?.optional) continue;
    if (!installed.has(peerName) && !existsSync(path.join(pkgDir, "node_modules", peerName))) {
      missingPeers.push(`${peerName}（来自 ${pkgName}）`);
    }
  }
}
if (missingPeers.length) {
  console.error(`[build-cli] 缺少传递必需 peerDependencies（--legacy-peer-deps 安装会缺包）：\n  ${missingPeers.join("\n  ")}`);
  process.exit(1);
}

console.log("[build-cli] 构建并自检通过。");
