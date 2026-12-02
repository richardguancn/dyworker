import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { McpClient } from "../electron/mcp.mts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("dyw mcp-serve 通过 stdio JSON-RPC 提供技能、记忆与办公检查工具", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-mcp-home-"));
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-mcp-ws-"));
  t.after(async () => {
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  });

  await fs.writeFile(path.join(ws, "draft.txt"), "关于开展检查的通知\n13800138000\n", "utf8");

  const binPath = path.join(root, "packages", "cli", "bin", "dyw.mjs");
  const client = new McpClient({
    command: process.execPath,
    args: [binPath, "mcp-serve", "--home", home, "-C", ws],
    env: { ...process.env, DYWORKER_HOME: home },
    cwd: ws,
    requestTimeoutMs: 15_000,
  });

  await client.connect();
  t.after(() => client.close());

  const toolNames = client.tools.map((tool) => tool.name);
  assert.ok(toolNames.includes("dyw_run_task"));
  assert.ok(toolNames.includes("dyw_list_skills"));
  assert.ok(toolNames.includes("dyw_add_memory"));
  assert.ok(toolNames.includes("dyw_search_memory"));
  assert.ok(toolNames.includes("dyw_list_sessions"));
  assert.ok(toolNames.includes("dyw_office_check"));

  const skillsRes = await client.callTool("dyw_list_skills", { workspacePath: ws });
  assert.equal(skillsRes.isError, false);
  assert.ok(skillsRes.text.includes("技能制作"));
  assert.doesNotMatch(skillsRes.text, /公文起草|会议纪要|builtin-plugin:/);

  const addRes = await client.callTool("dyw_add_memory", {
    content: "对外导出前必须做敏感信息脱敏",
    category: "rule",
    scope: "global",
  });
  assert.equal(addRes.isError, false);

  const searchRes = await client.callTool("dyw_search_memory", { query: "脱敏" });
  assert.equal(searchRes.isError, false);
  assert.ok(searchRes.text.includes("敏感信息脱敏"));

  const checkRes = await client.callTool("dyw_office_check", {
    mode: "sensitive",
    relativePath: "draft.txt",
    workspacePath: ws,
  });
  assert.equal(checkRes.isError, false);
  assert.ok(checkRes.text.includes("手机号"));
});
