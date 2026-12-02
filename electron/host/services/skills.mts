// 工作模板（技能）服务 ctx.skills：把 main.mts 里的模板读写、内置模板合并、
// 文件技能（SKILL.md）发现与覆盖表收编为 cordis 服务。
// 职责边界：
//   - read(workspacePath)：内置/本地（skills.json）+ 文件技能 + 覆盖表 → 合并后的可见列表
//   - append/update/remove/setEnabled：本地模板的增改删与启停（文件技能只走覆盖表）
//   - create(payload)：会话「总结为工作模板」落盘入口
// 用户目录（homeDir）与数据目录（dir）由宿主注入，本文件不依赖 electron。
import { Service } from "@deepseek-ai/cordis";
import path from "node:path";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { discoverFileSkills, mergeSkillRecords } from "../../skills.mts";
import { readJson, writeJson } from "../io.mts";
import { authoringSkills } from "../../authoring-skills.ts";
import { visualOutputSkill } from "../chart-guidance.mts";
import { readCuratedPlugins, bundledCuratedRoot } from '../../curated-plugins.mts';

declare module "@deepseek-ai/cordis" {
  interface Context {
    skills: SkillsService;
  }
}

const coreBuiltInSkills = [
  visualOutputSkill,
  ...authoringSkills,
];
const coreBuiltInSkillIds = new Set(coreBuiltInSkills.map(({ id }) => id));

export class SkillsService extends Service {
  dir;
  homeDir;
  curated;
  private readonly includeDesktopSkills: boolean;
  private officeSkills?: Promise<typeof coreBuiltInSkills>;
  private pluginMutations = Promise.resolve();

  constructor(ctx, config = {} as any) {
    super(ctx, "skills");
    this.dir = config.dir;
    this.homeDir = config.homeDir;
    this.includeDesktopSkills = config.includeDesktopSkills !== false;
    this.curated = this.includeDesktopSkills
      ? readCuratedPlugins(config.curatedRoot || bundledCuratedRoot())
        .catch((err: any) => (err?.code === "ENOENT" ? [] : Promise.reject(err)))
      : Promise.resolve([]);
  }

  file(name) {
    return path.join(this.dir, name);
  }

  // 用户删掉过的内置模板不再复活（按名字记录）
  async listDismissed() {
    const items = await readJson(this.file("skills-dismissed.json"), []);
    return Array.isArray(items) ? items : [];
  }

  async readStored() {
    const file = this.file("skills.json");
    const items = await readJson(file, []);
    const list = Array.isArray(items) ? items : [];
    // 合并新增的内置模板（老用户升级也能获得）；用户删除过的内置模板不复活。
    // 名字和 id 任一命中都视为已存在：用户改名内置模板后不应再补一份原版。
    const dismissed = new Set(await this.listDismissed());
    const present = new Set(list.map((item) => String(item?.name || "")));
    const presentIds = new Set(list.map((item) => String(item?.id || "")));
    if (this.includeDesktopSkills) {
      this.officeSkills ??= readFile(new URL("../office-skills.json", import.meta.url), "utf8").then((data) => JSON.parse(data));
    }
    const defaults = this.officeSkills ? [...coreBuiltInSkills, ...await this.officeSkills] : coreBuiltInSkills;
    const missing = defaults.filter((skill) => !present.has(skill.name) && !presentIds.has(skill.id) && !dismissed.has(skill.name));
    if (!missing.length) return list;
    const merged = [
      ...list,
      ...missing.map((skill) => ({ ...skill, enabled: true, builtIn: true, createdAt: new Date().toISOString() })),
    ];
    await writeJson(file, merged);
    return merged;
  }

  async readOverrides() {
    const stored = await readJson(this.file("skill-overrides.json"), {});
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  }

  async read(workspacePath = "") {
    const [storedSkills, fileSkills, overrides, plugins, pluginOverrides] = await Promise.all([
      this.readStored(),
      discoverFileSkills({ homeDir: this.homeDir, workspacePath }),
      this.readOverrides(),
      this.curated,
      this.readPluginOverrides(),
    ]);
    const bundled = plugins.flatMap(plugin => plugin.skills.map(skill => ({ ...skill,
      enabled: plugin.local && pluginOverrides[plugin.id] === true && overrides[skill.id] !== false,
      availabilityReason: !plugin.local ? '需要的在线服务尚未接通' : pluginOverrides[plugin.id] !== true ? '请先在插件页启用此插件' : '',
    })));
    // 插件总开关优先于单个技能开关；不能让旧的 true 覆盖总停用或尚未接通的服务。
    // 共用桌面数据目录时，只过滤显示和使用范围，保留已落盘的桌面模板及其修改。
    const visibleStoredSkills = this.includeDesktopSkills ? storedSkills : storedSkills.filter(
      (skill) => !(skill?.builtIn || skill?.source === "builtin") || coreBuiltInSkillIds.has(skill?.id),
    );
    return mergeSkillRecords(visibleStoredSkills, [...fileSkills, ...bundled], overrides).map(skill => {
      if (skill.pluginId && !bundled.find(item => item.id === skill.id)?.enabled) return { ...skill, enabled: false };
      return skill;
    });
  }

  async readPluginOverrides() {
    const stored = await readJson(this.file('curated-plugin-overrides.json'), {});
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  }

  async listCurated(workspacePath = '') {
    const [plugins, overrides, skills] = await Promise.all([this.curated, this.readPluginOverrides(), this.read(workspacePath)]);
    return plugins.map(({ skills: originals, ...plugin }) => ({ ...plugin,
      enabled: plugin.local && overrides[plugin.id] === true,
      skills: originals.map(original => {
        const skill = skills.find(item => item.id === original.id);
        return { id: original.id, name: original.name, description: original.description,
          path: original.path, enabled: skill?.enabled === true };
      }),
    }));
  }

  setCuratedEnabled(id, enabled) {
    const result = this.pluginMutations.then(async () => {
      const plugin = (await this.curated).find(item => item.id === id);
      if (!plugin) return { ok: false, error: '找不到这个内置插件' };
      if (enabled && !plugin.local) return { ok: false, error: '此插件需要的在线服务尚未接通' };
      const overrides = await this.readPluginOverrides();
      overrides[id] = Boolean(enabled);
      await writeJson(this.file('curated-plugin-overrides.json'), overrides);
      return { ok: true };
    });
    this.pluginMutations = result.then(() => {}, () => {});
    return result;
  }

  async writeStored(items) {
    await writeJson(this.file("skills.json"), items);
  }

  async append(item) {
    const skills = await this.readStored();
    const record = {
      id: crypto.randomUUID(),
      name: String(item.name || ""),
      description: String(item.description || ""),
      instructions: String(item.instructions || ""),
      enabled: true,
      createdAt: new Date().toISOString(),
    };
    skills.push(record);
    await this.writeStored(skills);
    return record;
  }

  // 技能自我改进（借鉴 Hermes Agent 的学习闭环）：按 id 更新已有模板的名称、说明与执行要求
  async update(item) {
    const skills = await this.readStored();
    const index = skills.findIndex((skill) => String(skill.id) === String(item.id));
    if (index < 0) return null;
    const name = String(item.name ?? "").trim() || skills[index].name;
    skills[index] = {
      ...skills[index],
      name,
      description: String(item.description || skills[index].description || ""),
      instructions: String(item.instructions || skills[index].instructions || ""),
    };
    await this.writeStored(skills);
    return skills[index];
  }

  // 启停：本地模板直接改 skills.json；文件技能（只读）走覆盖表
  async setEnabled(payload) {
    const id = String(payload?.id || "");
    const storedSkills = await this.readStored();
    const storedSkill = storedSkills.find((item) => String(item.id) === id);
    if (storedSkill) {
      storedSkill.enabled = Boolean(payload?.enabled);
      await this.writeStored(storedSkills);
      return { ok: true };
    }
    const allSkills = await this.read(String(payload?.workspacePath || ""));
    const fileSkill = allSkills.find((item) => String(item.id) === id && item.readOnly);
    if (!fileSkill) return { ok: false };
    if (payload?.enabled && fileSkill.availabilityReason) return { ok: false, error: fileSkill.availabilityReason };
    const overrides = await this.readOverrides();
    overrides[id] = Boolean(payload?.enabled);
    await writeJson(this.file("skill-overrides.json"), overrides);
    return { ok: true };
  }

  async remove(id) {
    const skills = await this.readStored();
    const target = skills.find((item) => String(item.id) === String(id));
    if (!target) return { ok: false, error: "文件技能请在来源目录中管理" };
    await this.writeStored(skills.filter((item) => String(item.id) !== String(id)));
    if (target?.builtIn) {
      const dismissed = await this.listDismissed();
      if (!dismissed.includes(target.name)) {
        dismissed.push(target.name);
        await writeJson(this.file("skills-dismissed.json"), dismissed);
      }
    }
    return { ok: true };
  }
}
