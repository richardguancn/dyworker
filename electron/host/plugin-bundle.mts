// 插件包（bundle）层：读取一个 npm 插件包声明的 bundle patch，并按 dsh 的
// patch 语义把它的条目合成进插件树。
//
// 兼容点（这是"能装 dsh 插件包"的关键）：
//   - DSH 插件包在 package.json 里用 `dsh.bundle.patch` 指向一个 YAML，
//     内容是 loader 的 patch 行（通常就是 `- insert: [{ id, name }]`）；
//     我们用同名字段解析，并额外接受 `dyworker.bundle.patch` 作为自有命名空间。
//   - patch 行的语义**直接复用上游实现**（applyEntryPatches，它同时被 dsh 的
//     挂载路径与 `dsh --dump-config` 使用），所以 insert / disable / config 覆盖、
//     id 定位、name 校验、未命中告警的行为与 dsh 完全一致。
//
// 本文件为纯逻辑：只读文件、算数据，不碰 ctx，也不 import electron。
import { readFileSync, realpathSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { applyEntryPatches } from "@deepseek-ai/cordis-plugin-include";
import { bundlePatchPaths, loadOverlayPatches } from "@deepseek-ai/dsh-app-boot";

// bundle 声明字段：先看自有命名空间，再看 dsh 的（dsh 包无需任何改动）
const BUNDLE_FIELDS = ["dyworker", "dsh"];

export class BundleError extends Error {}

/** DYWorker 支持子任务和后台工作，待办默认允许同时进行；显式配置保持原值。 */
export function pluginConfigDefaults(name: string, config: any) {
  if (name !== '@deepseek-ai/dsh-tool-todo') return config;
  if (config == null) return { allowParallelInProgress: true };
  if (typeof config !== 'object' || Array.isArray(config)) return config;
  return { allowParallelInProgress: true, ...config };
}

function applyConfigDefaults(row: any): any {
  const config = row.group && Array.isArray(row.config)
    ? row.config.map(applyConfigDefaults) : pluginConfigDefaults(row.name, row.config);
  return config === undefined ? row : { ...row, config };
}

/** 从入口文件向上找到包根（用 package.json 的 name 确认，避免落到上一级） */
function findPackageRoot(entry, spec) {
  let dir = path.dirname(entry);
  while (true) {
    const candidate = path.join(dir, "package.json");
    try {
      if (statSync(candidate).isFile()) {
        const manifest = JSON.parse(readFileSync(candidate, "utf8"));
        if (manifest.name === spec) return dir;
      }
    } catch {
      // 读不到就继续向上
    }
    const parent = path.dirname(dir);
    if (parent === dir || path.basename(dir) === "node_modules") return null;
    dir = parent;
  }
}

/** 解析 profile 里的包名 → 包目录（用 profile 自己的解析上下文） */
export function resolvePackageDir(profileManifest, spec) {
  // 残缺安装也要能读到清单，否则会把“已安装但缺入口”误报成“未安装”。
  if (/^(?:@[\w.-]+\/)?[\w.-]+$/.test(spec)) {
    const direct = path.join(path.dirname(profileManifest), "node_modules", spec);
    try {
      // npm 别名的目录名与清单 name 不同；目录仍由 profile 的依赖键决定。
      if (typeof JSON.parse(readFileSync(path.join(direct, "package.json"), "utf8")).name === 'string') return realpathSync(direct);
    } catch { /* 再按模块解析规则查找 */ }
  }
  const profileRequire = createRequire(profileManifest);
  const entries = [];
  try {
    entries.push(profileRequire.resolve(`${spec}/package.json`));
  } catch {
    // 包的 exports 可能不允许直接取 package.json
  }
  try {
    entries.push(profileRequire.resolve(spec));
  } catch {
    // 主入口也解析不到
  }
  for (const entry of entries) {
    const root = findPackageRoot(entry, spec);
    if (root) return root;
  }
  throw new BundleError(`插件包未安装到 profile：在 ${path.dirname(profileManifest)}/node_modules 下找不到 ${spec}`);
}

/** 读包清单 */
export async function readPackageManifest(pkgDir) {
  const file = path.join(pkgDir, "package.json");
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error: any) {
    throw new BundleError(`读不到插件包清单 ${file}：${error?.message || error}`);
  }
}

/**
 * 取包声明的 bundle patch。
 * @returns { patchFile, patches }；包内没有声明时返回 patches: null（调用方走默认单条目）
 */
export async function readBundlePatch(pkgDir, manifest) {
  let bundle = null;
  let namespace: string | null = null;
  for (const field of BUNDLE_FIELDS) {
    const value = manifest?.[field]?.bundle;
    if (value && Object.hasOwn(value, "patch")) {
      bundle = value;
      namespace = field;
      break;
    }
  }
  if (!bundle) return { patchFile: null, patchFiles: [], namespace: null, patches: null };
  try {
    // 复用官方解析器：多文件顺序、!!js、相对入口锚定都与 DSH 一致。
    const patchFiles = bundlePatchPaths(pkgDir, bundle);
    const patches = patchFiles.flatMap(file => loadOverlayPatches("dyworker", file));
    return { patchFile: patchFiles[0] ?? null, patchFiles, namespace, patches };
  } catch (error: any) {
    throw new BundleError(`插件包 ${manifest.name} 的配置加载失败：${error?.message || error}`);
  }
}

/**
 * 按 dsh 语义把 bundle patch 依次叠加到基础条目上。
 * @param baseRows 基础条目（用户层）
 * @param bundlePatches 已按安装顺序排好的 patch 列表数组
 * @param warn 未命中 patch 的告警收集器
 */
export function composeRows(baseRows, bundlePatches, warn: any = () => {}) {
  // 官方启动时将所有层合成一次；克隆插入项，避免后续覆盖污染保存的原层。
  return applyEntryPatches(structuredClone(baseRows || []), structuredClone((bundlePatches || []).flat()), warn).data.map(applyConfigDefaults);
}

/** 包名（spec）→ 默认条目 id：取最后一段并去掉 scope */
export function defaultEntryId(spec) {
  const tail = String(spec).split("/").pop() || String(spec);
  return tail.replace(/[^a-zA-Z0-9._-]/g, "-");
}

/**
 * 组装一个插件包的安装记录：解析包 → 读 patch → 给出条目与元信息。
 * 包没有声明 patch 时，退化成"单条目"（该包主入口本身就是一个 cordis 插件）。
 */
export async function describeBundle(profileManifest, spec, { id }: any = {}) {
  const pkgDir = resolvePackageDir(profileManifest, spec);
  const manifest = await readPackageManifest(pkgDir);
  const { patchFile, patchFiles, namespace, patches } = await readBundlePatch(pkgDir, manifest);
  const entryId = id || defaultEntryId(spec);
  const author = typeof manifest.author === "string" ? manifest.author.trim() : String(manifest.author?.name || "").trim();
  const displayName = String(manifest.dyworker?.displayName || manifest.dyworker?.title || manifest.displayName || "").trim();
  const icon = String(manifest.dyworker?.icon || "").trim();
  const iconColor = String(manifest.dyworker?.iconColor || "").trim();
  return {
    name: spec,
    packageName: manifest.name || spec,
    version: manifest.version || "",
    description: String(manifest.description || ""),
    ...(displayName ? { displayName } : {}),
    ...(author ? { author } : {}),
    ...(icon ? { icon } : {}),
    ...(iconColor ? { iconColor } : {}),
    dir: pkgDir,
    entryUrl: pathToFileURL(pkgDir).href,
    patchFile,
    patchFiles,
    namespace,
    patches: patches ?? [{ insert: [{ id: entryId, name: spec }] }],
    declared: Boolean(patches),
  };
}
