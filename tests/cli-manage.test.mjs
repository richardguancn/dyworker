import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { createHeadlessHost } from "../packages/cli/src/headless-host.mts";
import { runCli } from "../packages/cli/src/index.mts";
import { compactSessionWithModel, runRepl } from "../packages/cli/src/repl.mts";
import { selectSessionInteractively } from "../packages/cli/src/session-runner.mts";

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
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-mgmt-home-"));
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-mgmt-ws-"));
  t.after(async () => {
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  });
  return { home, ws };
}

test("schedule / hooks / plugin / completion 管理子命令", async (t) => {
  const { home, ws } = await makeDirs(t);
  const env = { DYWORKER_HOME: home };

  // 1. schedule add / list / disable / enable / remove
  const addSched = createCapture();
  assert.equal(
    await runCli(
      ["schedule", "add", "--name", "每日早报", "--prompt", "总结进展", "--recurrence", "daily", "--allow-writes", "--json", "-C", ws],
      { env, cwd: ws, stdout: addSched.stream, stderr: createCapture().stream },
    ),
    0,
  );
  const addedSched = JSON.parse(addSched.text());
  assert.equal(addedSched.ok, true);
  const schedId = addedSched.item.id;

  const listSched = createCapture();
  assert.equal(
    await runCli(["schedule", "list", "--json", "-C", ws], { env, cwd: ws, stdout: listSched.stream, stderr: createCapture().stream }),
    0,
  );
  assert.equal(JSON.parse(listSched.text()).length, 1);

  assert.equal(
    await runCli(["schedule", "disable", schedId, "--json"], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );
  assert.equal(
    await runCli(["schedule", "enable", schedId, "--json"], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );
  assert.equal(
    await runCli(["schedule", "remove", schedId, "--json"], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );

  // 2. hooks add / list / remove
  assert.equal(
    await runCli(
      ["hooks", "add", "--tool", "delete_file", "--action", "block", "--path", "*.docx", "--message", "禁止删除公文", "--json", "-C", ws],
      { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream },
    ),
    0,
  );
  const listHooks = createCapture();
  assert.equal(
    await runCli(["hooks", "list", "--json", "-C", ws], { env, cwd: ws, stdout: listHooks.stream, stderr: createCapture().stream }),
    0,
  );
  assert.equal(JSON.parse(listHooks.text()).workspace.length, 1);
  assert.equal(
    await runCli(["hooks", "remove", "0", "--json", "-C", ws], { env, cwd: ws, stdout: createCapture().stream, stderr: createCapture().stream }),
    0,
  );

  // 3. plugin list
  const pluginList = createCapture();
  assert.equal(
    await runCli(["plugin", "list", "--json"], { env, cwd: ws, stdout: pluginList.stream, stderr: createCapture().stream }),
    0,
  );
  const pluginJson = JSON.parse(pluginList.text());
  assert.equal(pluginJson.status.mounted, true);

  // 4. completion bash / zsh / fish
  for (const shell of ["bash", "zsh", "fish"]) {
    const compOut = createCapture();
    assert.equal(
      await runCli(["completion", shell], { env, cwd: ws, stdout: compOut.stream, stderr: createCapture().stream }),
      0,
    );
    assert.ok(compOut.text().includes("dyw"));
  }
});

test("REPL /compact 调用模型摘要压缩与 -r 交互式会话选择", async (t) => {
  const { home, ws } = await makeDirs(t);
  const env = {
    DYWORKER_HOME: home,
    DYWORKER_API_KEY: "sk-compact",
    DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
    DYWORKER_MODEL: "mock-model",
  };
  const host = await createHeadlessHost({ userDataDir: home, env });
  t.after(() => host.dispose());

  const session = {
    id: "sess-compact-1",
    title: "长任务会话",
    workspacePath: ws,
    createdAt: "2026-11-29T00:00:00.000Z",
    updatedAt: "2026-11-29T00:05:00.000Z",
    messages: [
      { role: "user", content: "第一步需求" },
      { role: "assistant", content: "已完成第一步分析工作记录A" },
      { role: "assistant", content: "已完成第二步中间结果B" },
      { role: "assistant", content: "已完成第三步测试数据C" },
      { role: "assistant", content: "已完成第四步草稿D" },
      { role: "user", content: "最后一步要求" },
      { role: "assistant", content: "最新回答E" },
    ],
  };
  await host.ctx.sessions.upsert(session);
  await host.ctx.sessions.flush();

  const compacted = await compactSessionWithModel({
    host,
    session,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { role: "assistant", content: "1) 已完成步骤A-D\n2) 下一步继续" } }] }),
    }),
  });
  assert.equal(compacted.compacted, true);
  assert.ok(compacted.summary.includes("已完成步骤A-D"));
  assert.ok(compacted.session.messages.length < session.messages.length);
  const persistedCompacted = await host.ctx.sessions.getAsync("sess-compact-1");
  assert.equal(persistedCompacted.messages.length, compacted.session.messages.length);

  // 测试交互式会话选择器（模拟用户选择第 1 条）
  const picked = await selectSessionInteractively({
    ctx: host.ctx,
    workspacePath: ws,
    stdin: Readable.from(["1\n"]),
    stderr: createCapture().stream,
  });
  assert.equal(picked.id, "sess-compact-1");
});

test("dyw schedule trigger 脱离 serve 独立执行计划并更新运行历史", async (t) => {
  const { home, ws } = await makeDirs(t);
  const env = {
    DYWORKER_HOME: home,
    DYWORKER_API_KEY: "sk-sched-trig",
    DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
    DYWORKER_MODEL: "mock-model",
  };
  const addOut = createCapture();
  assert.equal(
    await runCli(
      ["schedule", "add", "--name", "独立触发", "--prompt", "汇报状态", "--recurrence", "daily", "--json", "-C", ws],
      { env, cwd: ws, stdout: addOut.stream, stderr: createCapture().stream },
    ),
    0,
  );
  const schedId = JSON.parse(addOut.text()).item.id;

  const trigOut = createCapture();
  const trigCode = await runCli(
    ["schedule", "trigger", schedId, "--json", "-C", ws],
    {
      env,
      cwd: ws,
      stdout: trigOut.stream,
      stderr: createCapture().stream,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ choices: [{ message: { role: "assistant", content: "定时任务执行完毕 OK" } }] }),
      }),
    },
  );
  assert.equal(trigCode, 0);
  const trigJson = JSON.parse(trigOut.text());
  assert.equal(trigJson.ok, true);
  assert.ok(trigJson.finalText.includes("定时任务执行完毕 OK"));

  const listOut = createCapture();
  await runCli(["schedule", "list", "--json", "-C", ws], { env, cwd: ws, stdout: listOut.stream, stderr: createCapture().stream });
  const list = JSON.parse(listOut.text());
  const updated = list.find((s) => s.id === schedId);
  assert.equal(updated.lastStatus, "success");
  assert.ok(updated.lastRun);
  assert.ok(updated.history.length >= 1);

  // 未配置模型时触发应优雅失败并将 lastStatus 落为 failed（不能卡在 running）
  const errCode = await runCli(
    ["schedule", "trigger", schedId, "--json", "-C", ws],
    {
      env: { DYWORKER_HOME: home },
      cwd: ws,
      stdout: createCapture().stream,
      stderr: createCapture().stream,
    },
  );
  assert.notEqual(errCode, 0);
  const listAfterErrOut = createCapture();
  await runCli(["schedule", "list", "--json", "-C", ws], { env, cwd: ws, stdout: listAfterErrOut.stream, stderr: createCapture().stream });
  const afterErr = JSON.parse(listAfterErrOut.text()).find((s) => s.id === schedId);
  assert.equal(afterErr.lastStatus, "failed");
});

test("REPL 输入不存在的 /resume 会话不会崩溃退出，可继续正常使用", async (t) => {
  const { home, ws } = await makeDirs(t);
  const host = await createHeadlessHost({
    userDataDir: home,
    env: {
      DYWORKER_HOME: home,
      DYWORKER_API_KEY: "sk-repl",
      DYWORKER_BASE_URL: "http://mock.local/v1/chat/completions",
      DYWORKER_MODEL: "mock-model",
    },
  });
  t.after(() => host.dispose());

  const stdout = createCapture();
  const stderr = createCapture();
  const code = await runRepl({
    host,
    workspacePath: ws,
    initialSession: { id: "sess-repl-1", title: "初始会话", messages: [] },
    color: false,
    stdin: Readable.from(["/resume not-exist-id\n", "/status\n", "/exit\n"]),
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  assert.equal(code, 0);
  assert.ok(stderr.text().includes("找不到指定的会话"));
  assert.ok(stdout.text().includes("sess-repl-1"));
});
