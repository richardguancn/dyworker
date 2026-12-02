import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { createHost, disposeHost } from "../electron/host/context.mts";
import { createHeadlessHost } from "../packages/cli/src/headless-host.mts";
import { runCli } from "../packages/cli/src/index.mts";

function createCapture() {
  let out = "";
  const stream = new Writable({
    write(chunk, _enc, cb) {
      out += chunk.toString("utf8");
      cb();
    },
  });
  return { stream, text: () => out };
}

async function makeDirs(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-assets-home-"));
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-assets-ws-"));
  t.after(async () => {
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  });
  return { home, ws };
}

test("资产治理子命令：memory / rules / skill / sessions / mcp / audit", async (t) => {
  const { home, ws } = await makeDirs(t);
  const env = { DYWORKER_HOME: home };

  // 1. memory add & search
  const memAdd = createCapture();
  assert.equal(
    await runCli(["memory", "add", "所有正式公文必须标注发文字号", "--category", "rule", "--scope", "global", "--json"], {
      env,
      cwd: ws,
      stdout: memAdd.stream,
      stderr: createCapture().stream,
    }),
    0,
  );
  assert.equal(JSON.parse(memAdd.text()).ok, true);

  const memSearch = createCapture();
  assert.equal(
    await runCli(["memory", "search", "发文字号", "--json"], {
      env,
      cwd: ws,
      stdout: memSearch.stream,
      stderr: createCapture().stream,
    }),
    0,
  );
  const hits = JSON.parse(memSearch.text());
  assert.ok(hits.some((m) => String(m.content).includes("发文字号")));

  // 2. rules add / list / remove
  assert.equal(
    await runCli(
      ["rules", "add", "--kind", "command-prefix", "--tool", "run_command", "--pattern", "git status", "--json"],
      { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream },
    ),
    0,
  );
  const rulesList = createCapture();
  assert.equal(
    await runCli(["rules", "list", "--json"], { env, cwd: ws, stdout: rulesList.stream, stderr: createCapture().stream }),
    0,
  );
  const rules = JSON.parse(rulesList.text());
  assert.equal(rules.length, 1);
  assert.equal(
    await runCli(["rules", "remove", rules[0].id, "--json"], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );

  // 3. skill list / show
  const skillList = createCapture();
  assert.equal(
    await runCli(["skill", "list", "--json"], { env, cwd: ws, stdout: skillList.stream, stderr: createCapture().stream }),
    0,
  );
  const skills = JSON.parse(skillList.text());
  assert.ok(skills.some((s) => s.name === "技能制作"));
  assert.ok(!skills.some((s) => s.id === "builtin-official-draft" || s.id.startsWith("builtin-plugin:")));

  // 4. sessions & audit
  const host = await createHeadlessHost({ userDataDir: home, env });
  await host.ctx.sessions.upsert({
    id: "sess-demo-1",
    title: "测试导出会话",
    workspacePath: ws,
    createdAt: "2026-11-29T00:00:00.000Z",
    updatedAt: "2026-11-29T00:01:00.000Z",
    messages: [
      { role: "user", content: "你好" },
      { role: "assistant", content: "你好，请问有什么需要处理？" },
    ],
  });
  await host.ctx.sessions.flush();
  await host.ctx.audit.record({ tool: "write_file", decision: "executed", summary: "写入测试文件" });
  await host.dispose();

  const sessExport = createCapture();
  assert.equal(
    await runCli(["sessions", "export", "sess-demo-1", "--format", "md"], {
      env,
      cwd: ws,
      stdout: sessExport.stream,
      stderr: createCapture().stream,
    }),
    0,
  );
  assert.ok(sessExport.text().includes("# 测试导出会话"));

  const auditList = createCapture();
  assert.equal(
    await runCli(["audit", "list", "--json"], { env, cwd: ws, stdout: auditList.stream, stderr: createCapture().stream }),
    0,
  );
  const audits = JSON.parse(auditList.text());
  assert.ok(audits.some((a) => a.tool === "write_file"));

  const mcpList = createCapture();
  assert.equal(
    await runCli(["mcp", "list", "--json"], { env, cwd: ws, stdout: mcpList.stream, stderr: createCapture().stream }),
    0,
  );
  assert.deepEqual(JSON.parse(mcpList.text()), []);
});

test("CLI 不加载桌面办公技能，保留共享目录中的模板和自装技能", async (t) => {
  const { home, ws } = await makeDirs(t);
  const skillsFile = path.join(home, "skills.json");
  const desktop = await createHost({ userDataDir: home });
  try {
    assert.ok((await desktop.skills.read()).some((skill) => skill.name === "公文起草"));
    assert.ok(await desktop.skills.update({ id: "builtin-official-draft", name: "已改名的内置办公模板" }));
    assert.equal((await desktop.skills.setCuratedEnabled("openai-templates", true)).ok, true);
    assert.ok((await desktop.skills.read()).some((skill) => skill.pluginId === "openai-templates" && skill.enabled));
  } finally {
    await disposeHost(desktop);
  }
  const before = await fs.readFile(skillsFile, "utf8");
  const workspaceSkill = path.join(ws, ".agents", "skills", "local-skill");
  await fs.mkdir(workspaceSkill, { recursive: true });
  await fs.writeFile(path.join(workspaceSkill, "SKILL.md"), "---\nname: local-skill\n---\n核对工作区日志。\n");

  const cli = await createHeadlessHost({ userDataDir: home, homeDir: home, mountPlugins: true });
  try {
    const skills = await cli.ctx.skills.read(ws);
    assert.ok(skills.some((skill) => skill.name === "local-skill"));
    assert.ok(!skills.some((skill) => skill.id === "builtin-official-draft" || skill.id === "builtin-meeting-minutes"));
    assert.deepEqual(await cli.ctx.skills.listCurated(ws), []);
    assert.equal(await fs.readFile(skillsFile, "utf8"), before);

    const custom = await cli.ctx.skills.append({ name: "公文起草", instructions: "用户自定义的工作模板。" });
    assert.ok((await cli.ctx.skills.read(ws)).some((skill) => skill.id === custom.id && skill.name === "公文起草"));
    const stored = JSON.parse(await fs.readFile(skillsFile, "utf8"));
    assert.ok(stored.some((skill) => skill.id === "builtin-official-draft" && skill.name === "已改名的内置办公模板"));
  } finally {
    await cli.dispose();
  }
});

test("mcp add/disable/enable/remove、sessions search/delete、memory remove/consolidate 与 skill enable/disable/remove", async (t) => {
  const { home, ws } = await makeDirs(t);
  const env = { DYWORKER_HOME: home };

  // 预置只读桌面 settings.json 里的 MCP 服务器（CLI 停用/移除时不应篡改它）
  const desktopFile = path.join(home, "settings.json");
  const desktopRaw = JSON.stringify({
    mcpServers: [{ id: "desk-mcp", name: "桌面MCP", transport: "http", url: "https://mcp.desktop.test/sse", enabled: true }],
  });
  await fs.writeFile(desktopFile, desktopRaw, "utf8");

  // 1. MCP CRUD
  assert.equal(
    await runCli(
      ["mcp", "add", "local-fs", "--transport", "stdio", "--command", "npx", "--args", "-y @modelcontextprotocol/server-fs", "--env", "ROOT=/tmp", "--json"],
      { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream },
    ),
    0,
  );
  assert.equal(
    await runCli(["mcp", "disable", "desk-mcp", "--json"], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );
  const mcpAfterDisable = createCapture();
  assert.equal(
    await runCli(["mcp", "list", "--json"], { env, cwd: ws, stdout: mcpAfterDisable.stream, stderr: createCapture().stream }),
    0,
  );
  const mcpItems = JSON.parse(mcpAfterDisable.text());
  assert.equal(mcpItems.find((x) => x.id === "desk-mcp")?.enabled, false);
  assert.equal(mcpItems.find((x) => x.id === "local-fs")?.enabled, true);

  assert.equal(
    await runCli(["mcp", "enable", "desk-mcp", "--json"], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );
  assert.equal(
    await runCli(["mcp", "remove", "local-fs", "--json"], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );
  assert.equal(await fs.readFile(desktopFile, "utf8"), desktopRaw);

  // 2. sessions search / delete
  const host = await createHeadlessHost({ userDataDir: home, env });
  await host.ctx.sessions.upsert({
    id: "sess-search-1",
    title: "季度财务汇报",
    workspacePath: ws,
    createdAt: "2026-11-29T01:00:00Z",
    updatedAt: "2026-11-29T01:05:00Z",
    messages: [{ role: "user", content: "整理 2026 Q4 营收明细" }],
  });
  await host.ctx.sessions.flush();
  // 写入记忆与本地技能以便测试删除与启停
  const addedMem = await host.ctx.memory.append({ category: "fact", scope: "workspace", content: "测试待删记忆条目" }, ws, "");
  const addedSkill = await host.ctx.skills.append({ name: "待删技能", description: "测试", instructions: "步骤1" });
  await host.dispose();

  const searchOut = createCapture();
  assert.equal(
    await runCli(["sessions", "search", "营收明细", "--json"], { env, cwd: ws, stdout: searchOut.stream, stderr: createCapture().stream }),
    0,
  );
  assert.equal(JSON.parse(searchOut.text())[0].id, "sess-search-1");

  assert.equal(
    await runCli(["sessions", "delete", "sess-search-1", "--json"], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );
  const listAfterDel = createCapture();
  await runCli(["sessions", "list", "--json"], { env, cwd: ws, stdout: listAfterDel.stream, stderr: createCapture().stream });
  assert.equal(JSON.parse(listAfterDel.text()).some((s) => s.id === "sess-search-1"), false);

  // 3. memory consolidate / remove
  assert.equal(
    await runCli(["memory", "consolidate", "--json", "-C", ws], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );
  assert.equal(
    await runCli(["memory", "remove", addedMem.id, "--json", "-C", ws], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );

  // 4. skill disable / enable / remove
  assert.equal(
    await runCli(["skill", "disable", addedSkill.id, "--json", "-C", ws], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );
  assert.equal(
    await runCli(["skill", "enable", addedSkill.id, "--json", "-C", ws], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );
  assert.equal(
    await runCli(["skill", "remove", addedSkill.id, "--json", "-C", ws], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );
});

test("rules add --json 校验失败返回非 0 退出码，skill run 透传 -o 与 --output-schema", async (t) => {
  const { home, ws } = await makeDirs(t);
  const env = {
    DYWORKER_HOME: home,
    DYWORKER_API_KEY: "sk-assets-test",
    DYWORKER_BASE_URL: "https://mock.local/v1/chat/completions",
    DYWORKER_MODEL: "mock-model",
  };

  // 1. rules add --json 无效参数必须返回 EXIT_CODES.ERROR (1)
  const badRuleOut = createCapture();
  const badRuleCode = await runCli(
    ["rules", "add", "--kind", "invalid_kind", "--tool", "bash", "--pattern", "echo", "--json"],
    { env, cwd: ws, stdout: badRuleOut.stream, stderr: createCapture().stream },
  );
  assert.equal(badRuleCode, 1);
  assert.equal(JSON.parse(badRuleOut.text()).ok, false);

  // 2. skill run 透传 --output-schema 与 -o 落盘
  const host = await createHeadlessHost({ userDataDir: home, env });
  const addedSkill = await host.ctx.skills.append({ name: "json_skill", description: "输出JSON", instructions: "仅输出合法JSON" });
  await host.dispose();

  await fs.writeFile(
    path.join(ws, "schema.json"),
    JSON.stringify({ type: "object", required: ["summary"], properties: { summary: { type: "string" } } }),
    "utf8",
  );
  const skillRunOut = createCapture();
  const skillCode = await runCli(
    ["skill", "run", addedSkill.name, "生成结果", "-o", "result.json", "--output-schema", "schema.json", "--json", "-C", ws],
    {
      env,
      cwd: ws,
      stdout: skillRunOut.stream,
      stderr: createCapture().stream,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "{\"summary\":\"技能执行OK\"}" } }],
            usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 },
          }),
          { headers: { "content-type": "application/json" } },
        ),
    },
  );
  assert.equal(skillCode, 0);
  const savedText = await fs.readFile(path.join(ws, "result.json"), "utf8");
  assert.equal(JSON.parse(savedText).summary, "技能执行OK");
});
