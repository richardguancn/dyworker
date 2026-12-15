// 个人技能与记忆局域网分享测试：
// - 个人技能打包/导入（本地模板、文件技能目录、附属文件、忽略目录、同名另存/覆盖、恶意路径穿越拦截、批量排除内置）
// - 记忆打包/导入（单条/整页/全量、排除内置与全量排除会话记忆、去重、跨机工作区路径转全局、会话记忆转全局）
// - 真实双宿主 lanShareIpcPlugin 端到端发送与接收闭环
import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";

import { createHost, disposeHost } from "../electron/host/context.mts";
import { lanShareIpcPlugin } from "../electron/host/plugins/lan-share-ipc.mts";
import {
  MAX_SKILL_UNPACKED_BYTES,
  SKILL_SHARE_FORMAT,
  SKILL_SHARE_MANIFEST_FILE,
  SKILL_SHARE_VERSION,
  buildSkillSharePackage,
  unpackAndImportSkillSharePackage,
} from "../electron/skill-share.mts";
import {
  buildMemorySharePackage,
  importMemorySharePackage,
  parseMemorySharePackage,
} from "../electron/memory-share.mts";
import { discoverFileSkills } from "../electron/skills.mts";
import { readModuleSource } from "./helpers/module-source.mjs";

async function mkSandbox(t, prefix = "dyw-sm-lan-") {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

async function waitUntil(fn, timeoutMs = 4000, stepMs = 30) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error("等待条件超时");
}

test("skill-share：本地模板打包与导入支持同名另存和勾选覆盖", async (t) => {
  const dataDir = await mkSandbox(t, "dyw-skill-tpl-");
  const homeDir = await mkSandbox(t, "dyw-skill-home-");
  const host = await createHost({ userDataDir: dataDir, homeDir });
  t.after(async () => { await disposeHost(host); });

  await host.skills.append({
    name: "周报整理",
    description: "原始周报模板",
    instructions: "1. 汇总本周工作",
  });

  const packaged = await buildSkillSharePackage([
    {
      id: "tpl-1",
      name: "周报整理",
      description: "同事优化后的周报模板",
      instructions: "1. 按项目汇总\n2. 列出下周计划",
    },
    {
      id: "plugin-skill-1",
      name: "精选插件技能",
      description: "应被自动排除",
      instructions: "x",
      pluginId: "dyworker-knowledge-base",
    },
  ]);

  assert.equal(packaged.ok, true, packaged.error);
  assert.equal(packaged.meta?.skillCount, 1);
  assert.equal(packaged.meta?.templateCount, 1);

  // 默认导入：同名另存，不覆盖本机原模板
  const importRename = await unpackAndImportSkillSharePackage({
    buffer: packaged.buffer,
    skillsService: host.skills,
    homeDir,
    overwriteExisting: false,
  });
  assert.equal(importRename.ok, true, importRename.error);
  assert.equal(importRename.added, 1);
  assert.equal(importRename.renamed, 1);
  assert.equal(importRename.overwritten, 0);

  let stored = await host.skills.readStored();
  const original = stored.find((s) => s.name === "周报整理");
  const copy = stored.find((s) => s.name === "周报整理（局域网分享）");
  assert.equal(original?.description, "原始周报模板");
  assert.equal(copy?.description, "同事优化后的周报模板");

  // 勾选覆盖：更新同名模板
  const importOverwrite = await unpackAndImportSkillSharePackage({
    buffer: packaged.buffer,
    skillsService: host.skills,
    homeDir,
    overwriteExisting: true,
  });
  assert.equal(importOverwrite.ok, true, importOverwrite.error);
  assert.equal(importOverwrite.overwritten, 1);

  stored = await host.skills.readStored();
  const updatedOriginal = stored.find((s) => s.name === "周报整理");
  assert.equal(updatedOriginal?.description, "同事优化后的周报模板");
});

test("skill-share：文件技能目录打包忽略依赖缓存，导入后可被发现且同名另存不隐藏", async (t) => {
  const srcRoot = await mkSandbox(t, "dyw-skill-src-");
  const senderSkillDir = path.join(srcRoot, "office-audit");
  await fs.mkdir(path.join(senderSkillDir, "scripts"), { recursive: true });
  await fs.mkdir(path.join(senderSkillDir, "references"), { recursive: true });
  await fs.mkdir(path.join(senderSkillDir, "node_modules", "pkg"), { recursive: true });

  const skillMdPath = path.join(senderSkillDir, "SKILL.md");
  await fs.writeFile(
    skillMdPath,
    "---\nname: 办公审计\ndescription: 同事分享的审计技能\n---\n\n# 步骤\n1. 检查台账\n",
    "utf8",
  );
  await fs.writeFile(path.join(senderSkillDir, "scripts", "helper.sh"), "#!/bin/sh\necho ok\n", "utf8");
  await fs.writeFile(path.join(senderSkillDir, "references", "guide.md"), "# 参考手册\n", "utf8");
  await fs.writeFile(path.join(senderSkillDir, "node_modules", "pkg", "index.js"), "ignored", "utf8");
  await fs.writeFile(path.join(senderSkillDir, ".DS_Store"), "ignored", "utf8");

  const packaged = await buildSkillSharePackage([
    {
      id: `file:${skillMdPath}`,
      name: "办公审计",
      description: "同事分享的审计技能",
      path: skillMdPath,
    },
  ]);

  assert.equal(packaged.ok, true, packaged.error);
  assert.equal(packaged.meta?.directoryCount, 1);
  assert.equal(packaged.meta?.fileCount, 3); // SKILL.md + helper.sh + guide.md

  // 验证 zip 中不含 node_modules / .DS_Store
  const zipCheck = new AdmZip(packaged.buffer);
  const names = zipCheck.getEntries().map((e) => e.entryName);
  assert.ok(names.some((n) => n.endsWith("/SKILL.md")));
  assert.ok(names.some((n) => n.endsWith("/scripts/helper.sh")));
  assert.ok(names.some((n) => n.endsWith("/references/guide.md")));
  assert.equal(names.some((n) => n.includes("node_modules") || n.includes(".DS_Store")), false);

  const receiverDataDir = await mkSandbox(t, "dyw-skill-recv-data-");
  const receiverHomeDir = await mkSandbox(t, "dyw-skill-recv-home-");
  const receiverHost = await createHost({ userDataDir: receiverDataDir, homeDir: receiverHomeDir });
  t.after(async () => { await disposeHost(receiverHost); });

  // 接收方本机已有一个同名文件技能
  const existingDir = path.join(receiverHomeDir, ".agents", "skills", "office-audit");
  await fs.mkdir(existingDir, { recursive: true });
  await fs.writeFile(
    path.join(existingDir, "SKILL.md"),
    "---\nname: 办公审计\ndescription: 本机旧版审计技能\n---\n\n旧内容\n",
    "utf8",
  );

  // 1. 默认不覆盖：另存为新目录且更新 frontmatter name，确保两个技能都能被 discoverFileSkills 发现
  const renameImport = await unpackAndImportSkillSharePackage({
    buffer: packaged.buffer,
    skillsService: receiverHost.skills,
    homeDir: receiverHomeDir,
    overwriteExisting: false,
  });
  assert.equal(renameImport.ok, true, renameImport.error);
  assert.equal(renameImport.added, 1);
  assert.equal(renameImport.renamed, 1);

  const discoveredAfterRename = await discoverFileSkills({ homeDir: receiverHomeDir });
  assert.ok(discoveredAfterRename.some((s) => s.name === "办公审计" && s.description === "本机旧版审计技能"));
  const sharedCopy = discoveredAfterRename.find((s) => s.name === "办公审计（局域网分享）");
  assert.ok(sharedCopy, "另存后的文件技能应能被 discoverFileSkills 发现");
  assert.equal(sharedCopy.description, "同事分享的审计技能");
  const copiedHelper = await fs.readFile(path.join(path.dirname(sharedCopy.path), "scripts", "helper.sh"), "utf8");
  assert.match(copiedHelper, /echo ok/);

  // 2. 勾选覆盖：替换原目录
  const overwriteImport = await unpackAndImportSkillSharePackage({
    buffer: packaged.buffer,
    skillsService: receiverHost.skills,
    homeDir: receiverHomeDir,
    overwriteExisting: true,
  });
  assert.equal(overwriteImport.ok, true, overwriteImport.error);
  assert.equal(overwriteImport.overwritten, 1);
  const discoveredAfterOverwrite = await discoverFileSkills({ homeDir: receiverHomeDir });
  const replaced = discoveredAfterOverwrite.find((s) => s.name === "办公审计");
  assert.equal(replaced?.description, "同事分享的审计技能");
});

test("skill-share：打包在读取前检查解压后文件大小", async (t) => {
  const dir = await mkSandbox(t, "dyw-skill-size-");
  const file = path.join(dir, "SKILL.md");
  await fs.writeFile(file, "---\nname: 大技能\ndescription: 大小上限回归\n---\n");
  const attachment = path.join(dir, "attachment.dat");
  await fs.writeFile(attachment, "");
  await fs.truncate(attachment, MAX_SKILL_UNPACKED_BYTES);
  const result = await buildSkillSharePackage([{ name: "大技能", path: file }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /60MB/);
  assert.equal(result.buffer, undefined);
});

test("skill-share：拦截包含路径穿越的恶意 zip 包", async (t) => {
  const dataDir = await mkSandbox(t, "dyw-skill-sec-data-");
  const homeDir = await mkSandbox(t, "dyw-skill-sec-home-");
  const host = await createHost({ userDataDir: dataDir, homeDir });
  t.after(async () => { await disposeHost(host); });

  const evilZip = new AdmZip();
  evilZip.addFile(SKILL_SHARE_MANIFEST_FILE, Buffer.from(JSON.stringify({
    format: SKILL_SHARE_FORMAT,
    version: SKILL_SHARE_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: "0.4.1",
    skills: [{ mode: "directory", name: "evil", description: "", folderName: "evil", entryPrefix: "skills/1-evil" }],
  }), "utf8"));
  evilZip.addFile("placeholder.txt", Buffer.from("pwn", "utf8"));
  evilZip.getEntry("placeholder.txt").entryName = "skills/1-evil/../../evil.txt";

  const res = await unpackAndImportSkillSharePackage({
    buffer: evilZip.toBuffer(),
    skillsService: host.skills,
    homeDir,
  });
  assert.equal(res.ok, false);
  assert.match(res.error || "", /非法路径/);
});

test("memory-share：单条/整页/全量打包、去重、跨机不存在工作区转全局及会话记忆转全局", async (t) => {
  const senderDataDir = await mkSandbox(t, "dyw-mem-sender-");
  const receiverDataDir = await mkSandbox(t, "dyw-mem-recv-");
  const existingWorkspace = await mkSandbox(t, "dyw-mem-ws-exists-");
  const missingWorkspace = path.join(os.tmpdir(), `dyw-mem-ws-missing-${Date.now()}`);

  const senderHost = await createHost({ userDataDir: senderDataDir });
  const receiverHost = await createHost({ userDataDir: receiverDataDir });
  t.after(async () => {
    await disposeHost(senderHost);
    await disposeHost(receiverHost);
  });

  const mem1 = await senderHost.memory.append({
    name: "报销格式",
    category: "用户偏好",
    kind: "preference",
    content: "报销表格优先使用 Excel 并按部门汇总",
    scope: "global",
  }, "");
  const mem2 = await senderHost.memory.append({
    name: "现有项目约定",
    category: "项目规则",
    kind: "rule",
    content: "存在目录项目的接口必须返回 JSON",
    scope: "workspace",
  }, existingWorkspace);
  const mem3 = await senderHost.memory.append({
    name: "跨机项目约定",
    category: "项目规则",
    kind: "rule",
    content: "仅发送方存在的项目需保留测试覆盖",
    scope: "workspace",
  }, missingWorkspace);
  const sessionMem = await senderHost.memory.append({
    name: "临时约定",
    category: "常用信息",
    kind: "fact",
    content: "本次会话的临时口径是按季度统计",
    scope: "session",
  }, "", "sess-123");

  // 整合入 wiki（会话记忆保留在队列）
  await senderHost.memory.consolidate();
  const senderPages = await senderHost.memory.list();

  // 1. 全量打包自动排除内置认知与临时会话记忆
  const allPkg = buildMemorySharePackage({ pages: senderPages, scope: "all" });
  assert.equal(allPkg.ok, true, allPkg.error);
  const parsedAll = parseMemorySharePackage(allPkg.buffer);
  assert.equal(parsedAll.ok, true);
  assert.equal(parsedAll.package?.items.length, 3);
  assert.equal(parsedAll.package?.items.some((i) => i.content.includes("按季度统计")), false);

  // 接收方先预存一条与 mem1 完全重复的记忆
  await receiverHost.memory.append({
    category: "用户偏好",
    kind: "preference",
    content: "报销表格优先使用 Excel 并按部门汇总",
    scope: "global",
  }, "");
  await receiverHost.memory.consolidate();

  // 导入全量包
  const importAllRes = await importMemorySharePackage({
    buffer: allPkg.buffer,
    memoryService: receiverHost.memory,
    senderName: "张三",
  });
  assert.equal(importAllRes.ok, true, importAllRes.error);
  assert.equal(importAllRes.added, 2);
  assert.equal(importAllRes.skipped, 1);
  assert.equal(importAllRes.convertedToGlobal, 1);

  const receiverPages = await receiverHost.memory.list();
  const wsPage = receiverPages.find((p) => p.scope === "workspace" && p.workspacePath === existingWorkspace);
  assert.ok(wsPage?.rows.some((r) => r.content === "存在目录项目的接口必须返回 JSON"));
  const globalRulesPage = receiverPages.find((p) => p.relPath === "pages/rules.md");
  assert.ok(globalRulesPage?.rows.some((r) => r.content === "仅发送方存在的项目需保留测试覆盖"));

  // 2. 单条会话记忆分享：导入接收方时转为全局长期记忆
  const singleSessionPkg = buildMemorySharePackage({
    pages: senderPages,
    scope: "single",
    memoryId: sessionMem.id,
  });
  assert.equal(singleSessionPkg.ok, true, singleSessionPkg.error);
  const importSingleRes = await importMemorySharePackage({
    buffer: singleSessionPkg.buffer,
    memoryService: receiverHost.memory,
  });
  assert.equal(importSingleRes.ok, true);
  assert.equal(importSingleRes.added, 1);
  const afterSinglePages = await receiverHost.memory.list();
  const factsPage = afterSinglePages.find((p) => p.relPath === "pages/facts.md");
  assert.ok(factsPage?.rows.some((r) => r.content === "本次会话的临时口径是按季度统计"));

  // 3. 禁止分享内置模型认知
  const builtinPage = senderPages.find((p) => p.relPath === "pages/builtin.md");
  const builtinSingle = buildMemorySharePackage({
    pages: senderPages,
    scope: "single",
    memoryId: builtinPage.rows[0].id,
  });
  assert.equal(builtinSingle.ok, false);
  const builtinWholePage = buildMemorySharePackage({
    pages: senderPages,
    scope: "page",
    pageRelPath: "pages/builtin.md",
  });
  assert.equal(builtinWholePage.ok, false);
  assert.ok(mem1 && mem2 && mem3);
});

test("真实双宿主 lanShareIpcPlugin 端到端闭环：局域网分享个人技能与记忆", async (t) => {
  const senderDataDir = await mkSandbox(t, "dyw-e2e-sender-data-");
  const senderHomeDir = await mkSandbox(t, "dyw-e2e-sender-home-");
  const receiverDataDir = await mkSandbox(t, "dyw-e2e-recv-data-");
  const receiverHomeDir = await mkSandbox(t, "dyw-e2e-recv-home-");

  const senderHandlers = new Map();
  const receiverHandlers = new Map();
  const receiverBroadcasts = [];

  const senderHost = await createHost({ userDataDir: senderDataDir, homeDir: senderHomeDir, mountPlugins: true });
  const receiverHost = await createHost({ userDataDir: receiverDataDir, homeDir: receiverHomeDir, mountPlugins: true });

  // 在发送方创建 1 个本地模板、1 个文件技能、1 条长期记忆
  const tpl = await senderHost.skills.append({
    name: "晨会纪要模板",
    description: "局域网共享的晨会模板",
    instructions: "1. 今日进展\n2. 阻塞项",
  });
  const fileSkillDir = path.join(senderHomeDir, ".agents", "skills", "weekly-kpi");
  await fs.mkdir(fileSkillDir, { recursive: true });
  await fs.writeFile(
    path.join(fileSkillDir, "SKILL.md"),
    "---\nname: 周度KPI核对\ndescription: 自动核对周度指标\n---\n\n按口径汇总指标。\n",
    "utf8",
  );
  const referencesDir = path.join(fileSkillDir, "references");
  await fs.mkdir(referencesDir);
  for (let index = 0; index < 510; index += 1) {
    await fs.writeFile(path.join(referencesDir, `reference-${index}.md`), `# Reference ${index}\n`);
  }
  await fs.writeFile(path.join(fileSkillDir, ".env.local"), "PRIVATE_FIXTURE=not-for-sharing");
  await fs.writeFile(path.join(fileSkillDir, ".env.example"), "PRIVATE_FIXTURE=");
  await fs.mkdir(path.join(fileSkillDir, ".venv"));
  await fs.writeFile(path.join(fileSkillDir, ".venv", "dependency.txt"), "not for sharing");
  await senderHost.memory.append({
    name: "文档字号",
    category: "用户偏好",
    kind: "preference",
    content: "正式汇报文档正文统一使用三号仿宋",
    scope: "global",
  }, "");
  await senderHost.memory.consolidate();

  await senderHost.plugin(lanShareIpcPlugin({
    trustedHandle: (ch, fn) => senderHandlers.set(ch, fn),
    dataDir: senderDataDir,
    appVersion: "0.4.1",
    initialSettings: { lanShare: { enabled: true, nickname: "发送端", manualPeers: [] } },
    readSettings: async () => ({ lanShare: { enabled: true, nickname: "发送端", manualPeers: [] } }),
    saveSettings: async () => "",
    getWebContents: () => [],
    serviceOptions: { discoveryPort: 0, httpPort: 0, bindHost: "127.0.0.1", broadcastTargets: [], heartbeatIntervalMs: 60_000 },
  }));

  await receiverHost.plugin(lanShareIpcPlugin({
    trustedHandle: (ch, fn) => receiverHandlers.set(ch, fn),
    dataDir: receiverDataDir,
    appVersion: "0.4.1",
    initialSettings: { lanShare: { enabled: true, nickname: "接收端", manualPeers: [] } },
    readSettings: async () => ({ lanShare: { enabled: true, nickname: "接收端", manualPeers: [] } }),
    saveSettings: async () => "",
    getWebContents: () => [{ isDestroyed: () => false, send: (ch, payload) => receiverBroadcasts.push({ ch, payload }) }],
    serviceOptions: { discoveryPort: 0, httpPort: 0, bindHost: "127.0.0.1", broadcastTargets: [], heartbeatIntervalMs: 60_000 },
  }));

  t.after(async () => {
    await disposeHost(senderHost);
    await disposeHost(receiverHost);
  });

  const recvState = await waitUntil(async () => {
    const s = await receiverHandlers.get("lan-share:get-state")();
    return s?.httpPort > 0 ? s : null;
  });

  const addPeerRes = await senderHandlers.get("lan-share:add-peer")(null, { address: `127.0.0.1:${recvState.httpPort}` });
  assert.equal(addPeerRes.ok, true, addPeerRes.error);
  const receiverPeerId = addPeerRes.peer.deviceId;

  // 1. 分享全部个人技能（同时含本地模板 + 文件技能）
  const sendSkillRes = await senderHandlers.get("lan-share:send")(null, {
    peerId: receiverPeerId,
    kind: "skill",
    skillScope: "all",
    workspacePath: "",
  });
  assert.equal(sendSkillRes.ok, true, sendSkillRes.error);

  const skillOfferEvt = await waitUntil(() =>
    receiverBroadcasts.find((b) => b.ch === "lan-share:incoming-request" && b.payload?.kind === "skill"),
  );
  const acceptSkillRes = await receiverHandlers.get("lan-share:respond-incoming")(null, {
    transferId: skillOfferEvt.payload.transferId,
    accepted: true,
    overwriteExisting: false,
  });
  assert.equal(acceptSkillRes.ok, true, acceptSkillRes.error);

  const receiverSkills = await receiverHost.skills.read("");
  assert.ok(receiverSkills.some((s) => s.name === "晨会纪要模板" && !s.path));
  const importedSkill = receiverSkills.find((s) => s.name === "周度KPI核对" && Boolean(s.path));
  assert.ok(importedSkill);
  const importedDir = path.dirname(importedSkill.path);
  assert.equal((await fs.readdir(path.join(importedDir, "references"))).length, 510);
  assert.equal(await fs.readFile(path.join(importedDir, "references", "reference-509.md"), "utf8"), "# Reference 509\n");
  assert.equal(await fs.readFile(path.join(importedDir, ".env.example"), "utf8"), "PRIVATE_FIXTURE=");
  await assert.rejects(fs.access(path.join(importedDir, ".env.local")), { code: "ENOENT" });
  await assert.rejects(fs.access(path.join(importedDir, ".venv")), { code: "ENOENT" });
  assert.ok(receiverBroadcasts.some((b) => b.ch === "lan-share:imported" && b.payload?.kind === "skill"));

  // 2. 分享全部个人记忆
  const sendMemRes = await senderHandlers.get("lan-share:send")(null, {
    peerId: receiverPeerId,
    kind: "memory",
    memoryScope: "all",
  });
  assert.equal(sendMemRes.ok, true, sendMemRes.error);

  const memOfferEvt = await waitUntil(() =>
    receiverBroadcasts.find((b) => b.ch === "lan-share:incoming-request" && b.payload?.kind === "memory"),
  );
  const acceptMemRes = await receiverHandlers.get("lan-share:respond-incoming")(null, {
    transferId: memOfferEvt.payload.transferId,
    accepted: true,
  });
  assert.equal(acceptMemRes.ok, true, acceptMemRes.error);

  const receiverPages = await receiverHost.memory.list();
  const prefPage = receiverPages.find((p) => p.relPath === "pages/preferences.md");
  assert.ok(prefPage?.rows.some((r) => r.content === "正式汇报文档正文统一使用三号仿宋"));
  assert.ok(receiverBroadcasts.some((b) => b.ch === "lan-share:imported" && b.payload?.kind === "memory"));
  assert.ok(tpl.id);
});

test("前后端局域网分享技能与记忆源码契约检查", () => {
  const skillPanel = readModuleSource(new URL("../src/features/skills/SkillPanels.tsx", import.meta.url));
  const memoryPanel = readModuleSource(new URL("../src/features/memory/MemoryPanels.tsx", import.meta.url));
  const sendDialog = readModuleSource(new URL("../src/features/transfer/LanShareSendDialog.tsx", import.meta.url));
  const incomingDialog = readModuleSource(new URL("../src/features/transfer/LanShareIncomingDialog.tsx", import.meta.url));
  const settingsDialog = readModuleSource(new URL("../src/features/settings/SettingsDialog.tsx", import.meta.url));

  assert.match(skillPanel, /kind:\s*"skill"/);
  assert.match(skillPanel, /skillScope:\s*"all"/);
  assert.match(skillPanel, /skillScope:\s*"single"/);
  assert.match(memoryPanel, /kind:\s*"memory"/);
  assert.match(memoryPanel, /memoryScope:\s*"all"/);
  assert.match(memoryPanel, /memoryScope:\s*"page"/);
  assert.match(memoryPanel, /memoryScope:\s*"single"/);
  assert.match(sendDialog, /lan-share-overlay/);
  assert.match(incomingDialog, /lan-share-overlay/);
  assert.match(incomingDialog, /refreshSkills/);
  assert.match(incomingDialog, /refreshMemories/);
  assert.match(settingsDialog, /useLanShareStore\.getState\(\)/);
});

test("skill-share：暂存写入失败时不覆盖旧技能，不留下可被加载的半成品", async (t) => {
  const homeDir = await mkSandbox(t, "dyw-skill-staged-import-");
  const installRoot = path.join(homeDir, ".agents", "skills");
  const original = path.join(installRoot, "sample");
  await fs.mkdir(original, { recursive: true });
  const initial = "---\nname: sample\ndescription: 原版技能\n---\n\n原版内容\n";
  await fs.writeFile(path.join(original, "SKILL.md"), initial);
  const zip = new AdmZip();
  zip.addFile(SKILL_SHARE_MANIFEST_FILE, Buffer.from(JSON.stringify({
    format: SKILL_SHARE_FORMAT, version: SKILL_SHARE_VERSION,
    skills: [{ mode: "directory", name: "sample", folderName: "sample", entryPrefix: "skills/1-sample" }],
  })));
  zip.addFile("skills/1-sample/SKILL.md", Buffer.from("---\nname: sample\ndescription: 新版技能\n---\n\n新内容\n"));
  // 同一个名称不能既是普通文件又是目录。
  zip.addFile("skills/1-sample/references", Buffer.from("plain file"));
  zip.addFile("skills/1-sample/references/doc.md", Buffer.from("an attachment"));
  const result = await unpackAndImportSkillSharePackage({
    buffer: zip.toBuffer(), homeDir, overwriteExisting: true,
    skillsService: { readStored: async () => [], append: async () => {}, update: async () => {} },
  });
  assert.equal(result.ok, false);
  assert.equal(await fs.readFile(path.join(original, "SKILL.md"), "utf8"), initial);
  assert.deepEqual(await fs.readdir(installRoot), ["sample"]);
  assert.deepEqual((await discoverFileSkills({ homeDir })).map((skill) => skill.name), ["sample"]);
});
