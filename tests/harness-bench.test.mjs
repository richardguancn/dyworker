import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildHarnessInvocation,
  parseHarnessOutput,
  renderComparisonMarkdown,
  resolveGlmPresetConfig,
  runBenchmarkSuite,
} from "../benchmarks/local/run-harness-bench.mjs";
import { BENCHMARK_TASKS } from "../benchmarks/local/suite.mjs";

test("suite.mjs 全部 6 道评测任务均具备独立 setup 与正/负向确定性 verify", async (t) => {
  assert.equal(BENCHMARK_TASKS.length, 6);
  for (const task of BENCHMARK_TASKS) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dyw-suite-${task.id}-`));
    t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
    await task.setup(dir);
    const initial = await task.verify(dir);
    assert.equal(initial.passed, false, `${task.id} 初始未修复/未交付状态 verify 必须返回 false`);
  }
});

test("parseHarnessOutput 兼容解析 dyworker、claude-code 与 codex 输出指标", () => {
  const dyw = parseHarnessOutput(
    "dyworker",
    JSON.stringify({ status: "done", usage: { prompt: 300, completion: 50, cacheRead: 210 } }),
    "",
    {
      steps: [{ step_id: 1 }, { step_id: 2 }, { step_id: 3 }],
      final_metrics: { total_prompt_tokens: 300, total_completion_tokens: 50, total_cached_tokens: 210 },
    },
  );
  assert.deepEqual(dyw, {
    promptTokens: 300,
    completionTokens: 50,
    cachedTokens: 210,
    costUsd: undefined,
    steps: 3,
    status: "done",
    model: undefined,
    error: undefined,
  });

  const claude = parseHarnessOutput(
    "claude-code",
    JSON.stringify({
      is_error: false,
      num_turns: 4,
      total_cost_usd: 0.025,
      modelUsage: { "deepseek-flash[1M]": { inputTokens: 100 } },
      usage: { input_tokens: 100, cache_read_input_tokens: 400, cache_creation_input_tokens: 50, output_tokens: 80 },
    }),
  );
  assert.equal(claude.promptTokens, 550);
  assert.equal(claude.cachedTokens, 400);
  assert.equal(claude.completionTokens, 80);
  assert.equal(claude.costUsd, 0.025);
  assert.equal(claude.steps, 4);
  assert.equal(claude.model, "deepseek-flash[1M]");

  const codex = parseHarnessOutput(
    "codex",
    [
      JSON.stringify({ type: "thread.started" }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 200, cached_input_tokens: 120, output_tokens: 30 } }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 300, cached_input_tokens: 240, output_tokens: 40 } }),
    ].join("\n"),
  );
  assert.equal(codex.promptTokens, 500);
  assert.equal(codex.cachedTokens, 360);
  assert.equal(codex.completionTokens, 70);
  assert.equal(codex.steps, 2);
});

test("buildHarnessInvocation 与 runBenchmarkSuite(mock) 端到端产出 6 维对比表", async () => {
  const dywSpec = buildHarnessInvocation({
    harness: "dyworker",
    workspaceDir: "/tmp/ws",
    prompt: "hello",
    dywHome: "/tmp/dyw",
    atifPath: "/tmp/traj.json",
    model: "deepseek-chat",
  });
  assert.ok(dywSpec.args.includes("--no-sensitive-path-guard"));
  assert.ok(dywSpec.args.includes("--atif-out"));
  assert.equal(dywSpec.env.DYWORKER_BENCHMARK_SANDBOX, "1");

  const dry = await runBenchmarkSuite({ harnesses: ["dyworker", "claude-code", "codex"], dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.planned.length, 18);

  const res = await runBenchmarkSuite({ harnesses: ["mock"] });
  assert.equal(res.dryRun, false);
  assert.equal(res.records.length, 6);
  assert.equal(res.summary[0].passed, 6);
  assert.equal(res.summary[0].passRate, 1);
  const md = renderComparisonMarkdown(res.summary, res.records);
  assert.ok(md.includes("| mock | - | 100.0% | 6/6 |"));
  assert.ok(md.includes("分维度逐题对比"));
});

test("resolveGlmPresetConfig 与 --preset glm 为三家生成隔离参数与环境变量", () => {
  const std = resolveGlmPresetConfig({ GLM_API_KEY: "sk-glm-std" });
  assert.equal(std.model, "glm-5.4");
  assert.equal(std.dyworkerEndpoint, "https://open.bigmodel.cn/api/v1/responses");
  assert.equal(std.codexBaseUrl, "https://open.bigmodel.cn/api/v1");
  assert.equal(std.codexWireApi, "responses");
  assert.equal(std.anthropicBaseUrl, "https://open.bigmodel.cn/api/anthropic");

  const coding = resolveGlmPresetConfig({ GLM_API_KEY: "sk-glm-code", GLM_PLAN: "coding" });
  assert.equal(coding.dyworkerEndpoint, "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions");
  assert.equal(coding.codexBaseUrl, "https://open.bigmodel.cn/api/v1");
  assert.equal(coding.codexWireApi, "responses");

  const glmEnv = { GLM_API_KEY: "sk-glm-test", GLM_MODEL: "glm-5.4", GLM_PLAN: "standard" };
  const dyw = buildHarnessInvocation({
    harness: "dyworker",
    workspaceDir: "/tmp/ws",
    prompt: "hi",
    dywHome: "/tmp/h",
    atifPath: "/tmp/t.json",
    preset: "glm",
    env: glmEnv,
  });
  assert.equal(dyw.env.DYWORKER_API_KEY, "sk-glm-test");
  assert.equal(dyw.env.DYWORKER_MODEL, "glm-5.4");
  assert.equal(dyw.env.DYWORKER_BASE_URL, "https://open.bigmodel.cn/api/v1/responses");

  const claude = buildHarnessInvocation({
    harness: "claude-code",
    workspaceDir: "/tmp/ws",
    prompt: "hi",
    preset: "glm",
    env: { ...glmEnv, ANTHROPIC_API_KEY: "old-should-drop" },
  });
  assert.ok(claude.args.includes("--setting-sources"));
  assert.ok(claude.args.includes("--strict-mcp-config"));
  assert.ok(claude.args.includes("--settings"));
  assert.equal(claude.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(claude.env.ANTHROPIC_AUTH_TOKEN, "sk-glm-test");
  assert.equal(claude.env.ANTHROPIC_BASE_URL, "https://open.bigmodel.cn/api/anthropic");

  const codex = buildHarnessInvocation({
    harness: "codex",
    workspaceDir: "/tmp/ws",
    prompt: "hi",
    preset: "glm",
    env: glmEnv,
  });
  assert.equal(codex.env.GLM_API_KEY, "sk-glm-test");
  assert.ok(codex.args.includes('model_provider="glm"'));
  assert.ok(codex.args.includes("mcp_servers={}"));
  assert.ok(codex.args.some((a) => a.includes('base_url="https://open.bigmodel.cn/api/v1"')));
});
