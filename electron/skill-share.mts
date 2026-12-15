// 个人技能局域网分享打包与导入核心模块：
// - 支持两种技能形态统一打包为 .dyskill ZIP 包：
//   1. 本地模板（skills.json）：打包 name / description / instructions
//   2. 文件技能目录（SKILL.md 及同目录下脚本、参考资料等）：递归打包目录并忽略依赖与缓存文件
// - 支持单条分享与批量分享（自动排除精选插件技能，批量模式排除内置模板）
// - 接收方导入提供安全校验（防路径穿越、条目数与解压体积上限）以及同名冲突策略（默认另存，可选覆盖）
//
// 纯逻辑模块（不 import electron），便于单元测试与端到端回环测试。

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import AdmZip from "adm-zip";
import { discoverFileSkills, parseSkillDocument, SKILL_IMPORT_STAGE_PREFIX } from "./skills.mts";

export const SKILL_SHARE_FORMAT = "dyworker-skill-share";
export const SKILL_SHARE_VERSION = 1;
export const SKILL_SHARE_MANIFEST_FILE = "dyworker-skill-share.json";
export const SKILL_SHARE_EXTENSION = "dyskill";

export const MAX_SKILL_ARCHIVE_BYTES = 20 * 1024 * 1024;
export const MAX_SKILL_UNPACKED_BYTES = 60 * 1024 * 1024;
export const MAX_SKILL_ENTRY_COUNT = 5000; // 整包含清单，仍受压缩与解压体积双重限制。

const SKIP_DIR_NAMES = new Set(["node_modules", ".git", "__MACOSX", "__pycache__", ".venv", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".cache", ".next", ".ssh", ".aws", ".gnupg", ".env"]);
const SKIP_FILE_NAMES = new Set([".ds_store", "thumbs.db", ".npmrc", ".pypirc", ".netrc", "credentials.json", "secrets.json", "id_rsa", "id_ed25519", "id_ecdsa"]);

export interface SkillShareManifestEntry {
  mode: "template" | "directory";
  name: string;
  description: string;
  instructions?: string;
  folderName?: string;
  entryPrefix?: string;
  fileCount?: number;
}

export interface SkillShareManifest {
  format: string;
  version: number;
  exportedAt: string;
  appVersion: string;
  scopeLabel?: string;
  skills: SkillShareManifestEntry[];
}

function clean(value: unknown): string {
  return String(value ?? "").trim();
}

function isInsideRoot(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function shouldSkipName(name: string, isDir: boolean): boolean {
  if (!name) return true;
  name = name.toLowerCase();
  if (isDir) return SKIP_DIR_NAMES.has(name);
  if (SKIP_FILE_NAMES.has(name)) return true;
  if (name.startsWith(".env") && !/^\.env(?:\.[a-z0-9_-]+)*\.(?:example|sample|template)$/.test(name)) return true;
  if (/\.(?:log|tmp|pyc|pyo|pem|key|p12|pfx)$/.test(name)) return true;
  return false;
}

export function safeSkillFolderName(rawName: string): string {
  const raw = clean(rawName);
  const normalized = raw
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^\.+/, "_")
    .replace(/\.+$/, "")
    .replace(/-+/g, "-")
    .slice(0, 64);
  if (!normalized || normalized === "." || normalized === "..") {
    const hash = createHash("sha1").update(raw || "skill").digest("hex").slice(0, 8);
    return `shared-skill-${hash}`;
  }
  return normalized;
}

function safeFileStem(value: string): string {
  const stem = clean(value)
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return stem || "dyworker-skills";
}

function normalizeZipEntryName(rawName: string): string | null {
  const normalized = String(rawName || "").replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    return null;
  }
  const segments = normalized.split("/").filter((seg) => seg.length > 0 && seg !== ".");
  if (segments.some((seg) => seg === "..")) {
    return null;
  }
  return segments.join("/");
}

// 有界文件 I/O，避免成千文件依次等待，也不为每个文件同时占用句柄。
const SKILL_IO_BATCH_SIZE = 16;
type SkillFile = { relPath: string; buffer: Buffer };
type SkillBudget = { remainingEntries: number; remainingBytes: number };

async function settleSkillIO<T, R>(items: T[], op: (item: T) => Promise<R>): Promise<R[]> {
  const results = await Promise.allSettled(items.map(op));
  return results.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

async function forEachSkillIO<T>(items: T[], op: (item: T) => Promise<unknown>): Promise<void> {
  for (let index = 0; index < items.length; index += SKILL_IO_BATCH_SIZE) {
    await settleSkillIO(items.slice(index, index + SKILL_IO_BATCH_SIZE), op);
  }
}

async function* walkSkillFiles(
  realRoot: string,
  currentDir: string,
  visited = new Set<string>(),
): AsyncGenerator<string> {
  const realCurrent = await fs.realpath(currentDir).catch(() => "");
  if (!realCurrent || !isInsideRoot(realRoot, realCurrent) || visited.has(realCurrent)) return;
  visited.add(realCurrent);

  const entries = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    let isFile = entry.isFile();
    let isDir = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      const realTarget = await fs.realpath(fullPath).catch(() => "");
      if (!realTarget || !isInsideRoot(realRoot, realTarget)) continue;
      // 不允许用链接别名把已排除的缓存或凭据带进分享包。
      const parts = path.relative(realRoot, realTarget).split(path.sep);
      if (parts.some((part, index) => shouldSkipName(part, index < parts.length - 1))) continue;
      const stat = await fs.stat(realTarget).catch(() => null);
      isDir = Boolean(stat?.isDirectory() && !shouldSkipName(path.basename(realTarget), true));
      isFile = Boolean(stat?.isFile());
    }
    if (isDir) {
      if (!shouldSkipName(entry.name, true)) yield* walkSkillFiles(realRoot, fullPath, visited);
    } else if (isFile && !shouldSkipName(entry.name, false)) {
      yield fullPath;
    }
  }
}

async function collectDirectoryFiles(rootDir: string, realRoot: string, budget: SkillBudget): Promise<SkillFile[]> {
  const out: SkillFile[] = [];
  let pending: string[] = [];
  const flush = async () => {
    const batch = pending;
    pending = [];
    const files = await settleSkillIO(batch, async (file) => {
      const handle = await fs.open(file, "r");
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) throw new Error("技能文件在打包期间发生变化，请重试");
        // 同一事件循环中先预扣预算再读取，并发不会越过解压容量上限。
        if (stat.size > budget.remainingBytes) throw new Error("个人技能解压体积超过 60MB 限制，请分批分享或精简附件");
        budget.remainingBytes -= stat.size;
        const data = Buffer.allocUnsafe(stat.size + 1);
        let offset = 0;
        while (offset < data.length) {
          const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        if (offset !== stat.size) throw new Error("技能文件在打包期间发生变化，请重试");
        return { relPath: path.relative(rootDir, file).split(path.sep).join("/"), buffer: data.subarray(0, offset) };
      } finally {
        await handle.close();
      }
    });
    out.push(...files);
  };

  for await (const file of walkSkillFiles(realRoot, rootDir)) {
    if (budget.remainingEntries <= 0) {
      throw new Error(`技能分享包超过 ${MAX_SKILL_ENTRY_COUNT - 1} 个技能文件，请分批分享；单个技能超限时请移走不需要的附件`);
    }
    budget.remainingEntries -= 1;
    pending.push(file);
    if (pending.length >= SKILL_IO_BATCH_SIZE) await flush();
  }
  if (pending.length) await flush();
  return out;
}

/** 将一个或多个个人技能打包为 .dyskill ZIP 缓冲区 */
export async function buildSkillSharePackage(
  skills: any[],
  options: { appVersion?: string; scopeLabel?: string } = {},
): Promise<{
  ok: boolean;
  error?: string;
  buffer?: Buffer;
  fileName?: string;
  title?: string;
  meta?: {
    skillCount: number;
    templateCount: number;
    directoryCount: number;
    fileCount: number;
    skillNames: string[];
    scopeLabel: string;
  };
}> {
  const candidates = (Array.isArray(skills) ? skills : []).filter((skill) => skill && clean(skill.name) && !skill.pluginId);
  if (!candidates.length) {
    return { ok: false, error: "没有可分享的个人技能" };
  }

  const zip = new AdmZip();
  const manifestEntries: SkillShareManifestEntry[] = [];
  const budget = { remainingEntries: MAX_SKILL_ENTRY_COUNT - 1, remainingBytes: MAX_SKILL_UNPACKED_BYTES };
  let templateCount = 0;
  let directoryCount = 0;
  let totalFileCount = 0;

  for (let index = 0; index < candidates.length; index += 1) {
    const skill = candidates[index];
    const name = clean(skill.name);
    const description = clean(skill.description);

    if (clean(skill.path)) {
      const skillFile = path.resolve(clean(skill.path));
      const skillDir = path.dirname(skillFile);
      const realDir = await fs.realpath(skillDir).catch(() => "");
      if (!realDir) {
        return { ok: false, error: `技能「${name}」所在目录不存在或不可读取` };
      }
      let files: SkillFile[];
      try {
        files = await collectDirectoryFiles(skillDir, realDir, budget);
      } catch (error) {
        return { ok: false, error: String((error as Error)?.message || error) };
      }
      if (!files.some((file) => file.relPath === "SKILL.md")) {
        return { ok: false, error: `技能「${name}」目录中缺少 SKILL.md` };
      }

      const folderName = safeSkillFolderName(path.basename(skillDir) || name);
      const entryPrefix = `skills/${index + 1}-${folderName}`;
      for (const file of files) {
        zip.addFile(`${entryPrefix}/${file.relPath}`, file.buffer);
      }

      directoryCount += 1;
      totalFileCount += files.length;
      manifestEntries.push({
        mode: "directory",
        name,
        description,
        folderName,
        entryPrefix,
        fileCount: files.length,
      });
    } else {
      templateCount += 1;
      manifestEntries.push({
        mode: "template",
        name,
        description,
        instructions: String(skill.instructions ?? ""),
      });
    }
  }

  const scopeLabel = clean(options.scopeLabel) || (manifestEntries.length === 1 ? "单个技能" : "全部个人技能");
  const manifest: SkillShareManifest = {
    format: SKILL_SHARE_FORMAT,
    version: SKILL_SHARE_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: clean(options.appVersion),
    scopeLabel,
    skills: manifestEntries,
  };

  const manifestData = Buffer.from(JSON.stringify(manifest, null, 2), "utf8");
  if (manifestData.length > budget.remainingBytes) {
    return { ok: false, error: "个人技能解压体积超过 60MB 限制，请分批分享或精简附件" };
  }
  zip.addFile(SKILL_SHARE_MANIFEST_FILE, manifestData);
  const buffer = zip.toBuffer();

  if (buffer.length > MAX_SKILL_ARCHIVE_BYTES) {
    return { ok: false, error: "个人技能打包体积超过 20MB 限制，请分批分享" };
  }

  const title = manifestEntries.length === 1 ? manifestEntries[0].name : `${scopeLabel}（${manifestEntries.length} 个）`;
  const fileName = `${safeFileStem(manifestEntries.length === 1 ? manifestEntries[0].name : "dyworker-skills")}.${SKILL_SHARE_EXTENSION}`;

  return {
    ok: true,
    buffer,
    fileName,
    title,
    meta: {
      skillCount: manifestEntries.length,
      templateCount,
      directoryCount,
      fileCount: totalFileCount,
      skillNames: manifestEntries.map((item) => item.name).slice(0, 8),
      scopeLabel,
    },
  };
}

function updateSkillMarkdownName(rawContent: string, newName: string): string {
  const safeYamlName = JSON.stringify(newName);
  const match = String(rawContent || "").match(/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/);
  if (!match) {
    return `---\nname: ${safeYamlName}\n---\n\n${String(rawContent || "").trimStart()}`;
  }
  const [, prefix, fmBody, suffix] = match;
  const rest = String(rawContent || "").slice(match[0].length);
  const lines = fmBody.split(/\r?\n/);
  let replaced = false;
  const nextLines = lines.map((line) => {
    if (!replaced && /^name\s*:/i.test(line)) {
      replaced = true;
      return `name: ${safeYamlName}`;
    }
    return line;
  });
  if (!replaced) {
    nextLines.unshift(`name: ${safeYamlName}`);
  }
  return `${prefix}${nextLines.join("\n")}${suffix}${rest}`;
}

function pickUniqueSkillName(baseName: string, takenLower: Set<string>, suffixBase = "（局域网分享）"): string {
  const base = clean(baseName) || "分享技能";
  let candidate = `${base}${suffixBase}`;
  let idx = 2;
  while (takenLower.has(candidate.toLocaleLowerCase())) {
    candidate = `${base}（局域网分享 ${idx}）`;
    idx += 1;
  }
  return candidate;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function pickAvailableFolder(rootDir: string, baseFolder: string): Promise<string> {
  const safeBase = safeSkillFolderName(baseFolder);
  if (!(await pathExists(path.join(rootDir, safeBase)))) {
    return safeBase;
  }
  let idx = 2;
  while (idx < 1000) {
    const candidate = `${safeBase}-${idx}`;
    if (!(await pathExists(path.join(rootDir, candidate)))) {
      return candidate;
    }
    idx += 1;
  }
  return `${safeBase}-${Date.now()}`;
}

async function installSkillFiles(
  installRoot: string,
  targetDir: string,
  itemFiles: SkillFile[],
  originalName: string,
  finalSkillName: string,
  isOverwrite: boolean,
): Promise<void> {
  const parent = await fs.realpath(path.dirname(targetDir));
  const realRoot = await fs.realpath(installRoot);
  if (!isInsideRoot(realRoot, parent)) throw new Error("技能目标目录路径不合法");
  // 暂存目录与目标同盘，所有文件写完再一次改名发布；发现器不读取暂存目录。
  const staging = await fs.mkdtemp(path.join(parent, SKILL_IMPORT_STAGE_PREFIX));
  const next = path.join(staging, "next");
  const backup = path.join(staging, "previous");
  let keepBackup = false;
  try {
    const directories = new Set([next]);
    const writes = itemFiles.map(({ relPath, buffer }) => {
      const outPath = path.resolve(next, relPath);
      if (!isInsideRoot(next, outPath) || outPath === next) throw new Error("技能文件写入路径越界，已中止导入");
      directories.add(path.dirname(outPath));
      const data = relPath === "SKILL.md" && finalSkillName !== originalName
        ? updateSkillMarkdownName(buffer.toString("utf8"), finalSkillName) : buffer;
      return { outPath, data };
    });
    await forEachSkillIO([...directories], (dir) => fs.mkdir(dir, { recursive: true }));
    // wx 保证包内相互冲突的目标文件不会因为并发而互相覆盖。
    await forEachSkillIO(writes, ({ outPath, data }) => fs.writeFile(outPath, data, { flag: "wx" }));

    let movedPrevious = false;
    if (isOverwrite) {
      try {
        await fs.rename(targetDir, backup);
        movedPrevious = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    } else if (await pathExists(targetDir)) {
      throw new Error("技能目标目录在导入期间发生变化，请重试");
    }
    try {
      await fs.rename(next, targetDir);
    } catch (error) {
      if (movedPrevious) {
        try {
          await fs.rename(backup, targetDir);
        } catch {
          keepBackup = true;
          throw new Error(`技能导入未完成，原版本已保留在 ${backup}`);
        }
      }
      throw error;
    }
  } finally {
    if (!keepBackup) await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

/** 解析 .dyskill 分享包并导入到接收方本地模板与 ~/.agents/skills 目录 */
export async function unpackAndImportSkillSharePackage(options: {
  buffer: Buffer;
  skillsService: {
    readStored: () => Promise<any[]>;
    append: (item: { name: string; description: string; instructions: string }) => Promise<any>;
    update: (item: { id: string; name: string; description: string; instructions: string }) => Promise<any>;
  };
  homeDir: string;
  overwriteExisting?: boolean;
  senderName?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  added?: number;
  overwritten?: number;
  renamed?: number;
  total?: number;
  importedNames?: string[];
}> {
  const { buffer, skillsService, homeDir, overwriteExisting = false } = options;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, error: "技能分享包为空" };
  }
  if (buffer.length > MAX_SKILL_ARCHIVE_BYTES) {
    return { ok: false, error: "技能分享包超过大小限制" };
  }

  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return { ok: false, error: "技能分享包格式损坏，无法解压" };
  }

  const rawEntries = zip.getEntries();
  if (rawEntries.length > MAX_SKILL_ENTRY_COUNT) {
    return { ok: false, error: "技能分享包包含过多文件，已拒绝导入" };
  }

  let totalUnpackedBytes = 0;
  const safeFiles = new Map<string, Buffer>();
  let manifestText = "";

  for (const entry of rawEntries) {
    const cleanPath = normalizeZipEntryName(entry.entryName);
    if (!cleanPath) {
      return { ok: false, error: "技能分享包包含非法路径，已拒绝导入" };
    }
    if (entry.isDirectory) continue;

    const declared = entry.header.size;
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > MAX_SKILL_UNPACKED_BYTES - totalUnpackedBytes) {
      return { ok: false, error: "技能分享包解压后体积超出限制，已拒绝导入" };
    }
    let data: Buffer;
    try {
      data = entry.getData();
      if (data.length !== declared) return { ok: false, error: "技能分享包条目长度无效，已拒绝导入" };
    } catch {
      return { ok: false, error: "技能分享包条目无法解压，已拒绝导入" };
    }
    totalUnpackedBytes += data.length;
    if (totalUnpackedBytes > MAX_SKILL_UNPACKED_BYTES) {
      return { ok: false, error: "技能分享包解压后体积超出限制，已拒绝导入" };
    }

    if (cleanPath === SKILL_SHARE_MANIFEST_FILE) {
      manifestText = data.toString("utf8");
    } else {
      safeFiles.set(cleanPath, data);
    }
  }

  if (!manifestText) {
    return { ok: false, error: "技能分享包缺少清单文件" };
  }

  let manifest: SkillShareManifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    return { ok: false, error: "技能分享包清单格式无效" };
  }

  if (
    manifest?.format !== SKILL_SHARE_FORMAT
    || Number(manifest?.version) !== SKILL_SHARE_VERSION
    || !Array.isArray(manifest?.skills)
    || manifest.skills.length === 0
  ) {
    return { ok: false, error: "不支持的技能分享包版本或内容为空" };
  }

  const installRoot = path.join(path.resolve(homeDir), ".agents", "skills");
  await fs.mkdir(installRoot, { recursive: true });

  const existingFileSkills = await discoverFileSkills({ homeDir });
  const existingFileSkillNames = new Set(existingFileSkills.map((item) => clean(item?.name).toLocaleLowerCase()).filter(Boolean));
  const storedSkills = await skillsService.readStored();
  const storedByLowerName = new Map<string, any>();
  for (const item of storedSkills) {
    const key = clean(item?.name).toLocaleLowerCase();
    if (key && !storedByLowerName.has(key)) {
      storedByLowerName.set(key, item);
    }
  }

  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  const importedNames: string[] = [];

  for (const item of manifest.skills) {
    if (!item || (item.mode !== "template" && item.mode !== "directory")) {
      return { ok: false, error: "技能分享清单包含无效条目" };
    }

    if (item.mode === "template") {
      const baseName = clean(item.name);
      if (!baseName) continue;
      const lower = baseName.toLocaleLowerCase();
      const existing = storedByLowerName.get(lower);

      if (existing) {
        if (overwriteExisting) {
          await skillsService.update({
            id: existing.id,
            name: existing.name,
            description: clean(item.description),
            instructions: String(item.instructions ?? ""),
          });
          overwritten += 1;
          importedNames.push(existing.name);
        } else {
          const taken = new Set([...storedByLowerName.keys(), ...existingFileSkillNames]);
          const nextName = pickUniqueSkillName(baseName, taken);
          const created = await skillsService.append({
            name: nextName,
            description: clean(item.description),
            instructions: String(item.instructions ?? ""),
          });
          storedByLowerName.set(nextName.toLocaleLowerCase(), created);
          added += 1;
          renamed += 1;
          importedNames.push(nextName);
        }
      } else {
        const created = await skillsService.append({
          name: baseName,
          description: clean(item.description),
          instructions: String(item.instructions ?? ""),
        });
        storedByLowerName.set(lower, created);
        added += 1;
        importedNames.push(baseName);
      }
      continue;
    }

    // 文件技能目录导入
    const prefix = normalizeZipEntryName(item.entryPrefix || "");
    if (!prefix || !prefix.startsWith("skills/")) {
      return { ok: false, error: "文件技能目录前缀不合法，已拒绝导入" };
    }
    const prefixSlash = `${prefix}/`;
    const itemFiles: Array<{ relPath: string; buffer: Buffer }> = [];
    for (const [entryPath, fileBuf] of safeFiles.entries()) {
      if (entryPath.startsWith(prefixSlash)) {
        const rel = entryPath.slice(prefixSlash.length);
        if (rel) itemFiles.push({ relPath: rel, buffer: fileBuf });
      }
    }
    const skillMdEntry = itemFiles.find((f) => f.relPath === "SKILL.md");
    if (!skillMdEntry) {
      return { ok: false, error: `技能「${clean(item.name) || prefix}」缺少 SKILL.md` };
    }

    const parsedDoc = parseSkillDocument(skillMdEntry.buffer.toString("utf8"), "/virtual/SKILL.md", "global");
    const originalName = clean(parsedDoc?.name || item.name || item.folderName || "分享技能");
    const baseFolder = safeSkillFolderName(item.folderName || originalName);
    const directTargetDir = path.join(installRoot, baseFolder);
    if (!isInsideRoot(installRoot, directTargetDir)) {
      return { ok: false, error: "技能目标目录路径不合法" };
    }

    const dirExists = await pathExists(directTargetDir);
    const nameExists = existingFileSkillNames.has(originalName.toLocaleLowerCase());
    let targetDir = directTargetDir;
    let finalSkillName = originalName;
    let isOverwrite = false;

    if (dirExists || nameExists) {
      if (overwriteExisting) {
        if (!dirExists) {
          const sameNameExisting = existingFileSkills.find((record) => clean(record?.name).toLocaleLowerCase() === originalName.toLocaleLowerCase());
          if (sameNameExisting?.path) {
            const existingDir = path.dirname(path.resolve(sameNameExisting.path));
            if (isInsideRoot(installRoot, existingDir) && existingDir !== installRoot) targetDir = existingDir;
          }
        }
        isOverwrite = true;
      } else {
        const nextFolder = await pickAvailableFolder(installRoot, baseFolder);
        targetDir = path.join(installRoot, nextFolder);
        if (nameExists) {
          const taken = new Set([...existingFileSkillNames, ...storedByLowerName.keys()]);
          finalSkillName = pickUniqueSkillName(originalName, taken);
          renamed += 1;
        }
      }
    }

    try {
      await installSkillFiles(installRoot, targetDir, itemFiles, originalName, finalSkillName, isOverwrite);
    } catch (error) {
      return { ok: false, error: String((error as Error)?.message || error) };
    }

    existingFileSkillNames.add(finalSkillName.toLocaleLowerCase());
    if (isOverwrite) overwritten += 1;
    else added += 1;
    importedNames.push(finalSkillName);
  }

  return {
    ok: true,
    added,
    overwritten,
    renamed,
    total: added + overwritten,
    importedNames,
  };
}
