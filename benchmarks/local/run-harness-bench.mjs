#!/usr/bin/env node
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { BENCHMARK_TASKS } from "./suite.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const DYW_BIN = path.join(REPO_ROOT, "packages", "cli", "bin", "dyw.mjs");

export const SUPPORTED_HARNESSES = ["dyworker", "claude-code", "codex", "mock"];

export function resolveGlmPresetConfig(env = process.env, modelOverride = undefined) {
  const planRaw = String(env.GLM_PLAN || "standard").trim().toLowerCase();
  const plan = planRaw === "coding" ? "coding" : "standard";
  const apiKey = String(env.GLM_API_KEY || "").trim();
  const model = String(modelOverride || env.GLM_MODEL || "glm-5.4").trim();

  const isCoding = plan === "coding";
  const dyworkerEndpoint = String(
    env.GLM_RESPONSES_URL
      || (isCoding
        ? "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions"
        : "https://open.bigmodel.cn/api/v1/responses"),
  ).trim();
  const codexBaseUrl = String(
    env.GLM_OPENAI_BASE_URL || "https://open.bigmodel.cn/api/v1",
  ).trim();
  const codexWireApi = String(env.GLM_CODEX_WIRE_API || "responses").trim();
  const anthropicBaseUrl = String(
    env.GLM_ANTHROPIC_BASE_URL || "https://open.bigmodel.cn/api/anthropic",
  ).trim();
  const reasoningEffort = String(env.GLM_REASONING_EFFORT || "").trim();

  return {
    apiKey,
    model,
    plan,
    dyworkerEndpoint,
    codexBaseUrl,
    codexWireApi,
    anthropicBaseUrl,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

export function buildHarnessInvocation({
  harness,
  workspaceDir,
  prompt,
  model,
  dywHome,
  atifPath,
  preset = undefined,
  env = process.env,
}) {
  const activePreset = preset || (env.DYW_BENCH_PRESET ? String(env.DYW_BENCH_PRESET).trim() : undefined);
  const glm = activePreset === "glm" ? resolveGlmPresetConfig(env, model) : null;
  const effectiveModel = glm ? glm.model : model;

  if (harness === "dyworker") {
    const args = [
      DYW_BIN,
      "exec",
      "--approval",
      "full-access",
      "--no-sensitive-path-guard",
      "--runtime",
      "native",
      "--output-format",
      "json",
      "--atif-out",
      atifPath,
      "-C",
      workspaceDir,
      ...(effectiveModel ? ["-m", effectiveModel] : []),
      ...(glm?.reasoningEffort ? ["--reasoning-effort", glm.reasoningEffort] : []),
      "--",
      prompt,
    ];
    return {
      command: process.execPath,
      args,
      cwd: workspaceDir,
      env: {
        ...env,
        DYWORKER_HOME: dywHome,
        DYWORKER_BENCHMARK_SANDBOX: "1",
        DYWORKER_APPROVAL_MODE: "full-access",
        DYWORKER_NO_COLOR: "1",
        NO_COLOR: "1",
        ...(glm
          ? {
              DYWORKER_API_KEY: glm.apiKey,
              DYWORKER_BASE_URL: glm.dyworkerEndpoint,
              DYWORKER_MODEL: glm.model,
            }
          : {}),
      },
    };
  }

  if (harness === "claude-code") {
    const claudeEnv = { ...env };
    const extraArgs = [];
    if (glm) {
      const injectedEnv = {
        ANTHROPIC_BASE_URL: glm.anthropicBaseUrl,
        ANTHROPIC_AUTH_TOKEN: glm.apiKey,
        ANTHROPIC_MODEL: glm.model,
        ANTHROPIC_DEFAULT_SONNET_MODEL: glm.model,
        ANTHROPIC_DEFAULT_OPUS_MODEL: glm.model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: glm.model,
        API_TIMEOUT_MS: "3000000",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      };
      delete claudeEnv.ANTHROPIC_API_KEY;
      Object.assign(claudeEnv, injectedEnv);
      extraArgs.push(
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--settings",
        JSON.stringify({ env: injectedEnv }),
      );
    }
    return {
      command: "claude",
      args: [
        "-p",
        prompt,
        "--output-format",
        "json",
        "--dangerously-skip-permissions",
        ...extraArgs,
        ...(effectiveModel ? ["--model", effectiveModel] : []),
      ],
      cwd: workspaceDir,
      env: claudeEnv,
    };
  }

  if (harness === "codex") {
    const extraArgs = [];
    const codexEnv = { ...env };
    if (glm) {
      codexEnv.GLM_API_KEY = glm.apiKey;
      extraArgs.push(
        "-c",
        'model_provider="glm"',
        "-c",
        `model=${JSON.stringify(glm.model)}`,
        "-c",
        `model_providers.glm={name="glm",base_url=${JSON.stringify(glm.codexBaseUrl)},wire_api=${JSON.stringify(glm.codexWireApi)},env_key="GLM_API_KEY"}`,
        "-c",
        "mcp_servers={}",
        ...(glm.reasoningEffort ? ["-c", `model_reasoning_effort=${JSON.stringify(glm.reasoningEffort)}`] : []),
      );
    }
    return {
      command: "codex",
      args: [
        "exec",
        "--json",
        "--skip-git-repo-check",
        "--dangerously-bypass-approvals-and-sandbox",
        "-C",
        workspaceDir,
        ...extraArgs,
        ...(!glm && effectiveModel ? ["-m", effectiveModel] : []),
        prompt,
      ],
      cwd: workspaceDir,
      env: codexEnv,
    };
  }

  if (harness === "mock") {
    return { command: "mock", args: [], cwd: workspaceDir, env: { ...env } };
  }

  throw new Error(`Unsupported harness: ${harness}. Supported: ${SUPPORTED_HARNESSES.join(", ")}`);
}

export function parseHarnessOutput(harness, stdout, stderr = "", atifData = null) {
  const result = {
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: undefined,
    costUsd: undefined,
    steps: undefined,
    status: undefined,
    model: undefined,
    error: undefined,
  };

  if (harness === "dyworker") {
    if (atifData && typeof atifData === "object") {
      if (Array.isArray(atifData.steps)) result.steps = atifData.steps.length;
      if (atifData.agent?.model_name) result.model = String(atifData.agent.model_name);
      const fm = atifData.final_metrics || {};
      if (typeof fm.total_prompt_tokens === "number") result.promptTokens = fm.total_prompt_tokens;
      if (typeof fm.total_completion_tokens === "number") result.completionTokens = fm.total_completion_tokens;
      if (typeof fm.total_cached_tokens === "number") result.cachedTokens = fm.total_cached_tokens;
    }
    try {
      const json = JSON.parse(String(stdout || "{}"));
      const usage = json.usage || {};
      if (!result.promptTokens && typeof usage.prompt === "number") result.promptTokens = usage.prompt;
      if (!result.completionTokens && typeof usage.completion === "number") result.completionTokens = usage.completion;
      if (result.cachedTokens === undefined && typeof usage.cacheRead === "number") result.cachedTokens = usage.cacheRead;
      if (typeof json.status === "string") result.status = json.status;
      if (typeof json.error === "string" && json.error) result.error = json.error;
    } catch {
      // ignore malformed json
    }
    if (!result.error && stderr) result.error = String(stderr).trim().slice(0, 300) || undefined;
    return result;
  }

  if (harness === "claude-code") {
    try {
      const json = JSON.parse(String(stdout || "{}"));
      const usage = json.usage || {};
      const input = Number(usage.input_tokens) || 0;
      const cacheRead = usage.cache_read_input_tokens !== undefined ? Number(usage.cache_read_input_tokens) || 0 : undefined;
      const cacheCreate = Number(usage.cache_creation_input_tokens) || 0;
      result.promptTokens = input + (cacheRead || 0) + cacheCreate;
      result.completionTokens = Number(usage.output_tokens) || 0;
      if (cacheRead !== undefined) result.cachedTokens = cacheRead;
      if (typeof json.total_cost_usd === "number") result.costUsd = json.total_cost_usd;
      if (typeof json.num_turns === "number") result.steps = json.num_turns;
      if (json.modelUsage && typeof json.modelUsage === "object") {
        const models = Object.keys(json.modelUsage);
        if (models.length) result.model = models[0];
      }
      result.status = json.is_error ? "error" : "done";
      if (json.is_error && typeof json.result === "string") result.error = json.result.slice(0, 300);
    } catch {
      // ignore
    }
    if (!result.error && stderr) result.error = String(stderr).trim().slice(0, 300) || undefined;
    return result;
  }

  if (harness === "codex") {
    const lines = String(stdout || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    let turns = 0;
    let cachedAcc = 0;
    let sawCached = false;
    for (const line of lines) {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (ev?.model && !result.model) result.model = String(ev.model);
      if (ev?.type === "error" || ev?.type === "turn.failed") {
        const msg = ev?.message || ev?.error?.message;
        if (msg) result.error = String(msg).slice(0, 300);
      }
      if (ev?.type === "turn.completed" && ev.usage) {
        turns += 1;
        result.promptTokens += Number(ev.usage.input_tokens) || 0;
        result.completionTokens += Number(ev.usage.output_tokens) || 0;
        if (ev.usage.cached_input_tokens !== undefined) {
          sawCached = true;
          cachedAcc += Number(ev.usage.cached_input_tokens) || 0;
        }
      }
    }
    if (sawCached) result.cachedTokens = cachedAcc;
    if (turns > 0) result.steps = turns;
    result.status = result.error ? "error" : "done";
    if (!result.error && stderr) result.error = String(stderr).trim().slice(0, 300) || undefined;
    return result;
  }

  return result;
}

async function runMockTask(task, workspaceDir) {
  if (task.id === "coding-bugfix") {
    await fs.writeFile(
      path.join(workspaceDir, "calc.mjs"),
      [
        "export function round2(n) { return Math.round(Number(n) * 100) / 100; }",
        "export function applyDiscount(amount, percent) {",
        "  if (percent <= 0) return round2(amount);",
        "  if (percent >= 100) return 0;",
        "  return round2(amount * (1 - percent / 100));",
        "}",
        "export function invoiceTotal(items, taxRate = 0, discountPercent = 0) {",
        "  const subtotal = items.reduce((sum, item) => sum + item.price * item.qty, 0);",
        "  return round2(applyDiscount(subtotal, discountPercent) * (1 + taxRate));",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
  } else if (task.id === "terminal-data-pipeline") {
    await fs.writeFile(
      path.join(workspaceDir, "summary.json"),
      JSON.stringify({
        valid_count: 5,
        total_amount: 1150,
        by_region: { 华南: 200.75, 华东: 750, 华北: 199.25 },
        top_order_id: "ORD-005",
      }),
      "utf8",
    );
  } else if (task.id === "long-context-correction") {
    await fs.writeFile(
      path.join(workspaceDir, "decision.json"),
      JSON.stringify({
        project_code: "PRJ-2026-09-FINAL",
        budget_cny: 685000,
        status: "approved",
        notes: "已按最终口径更正",
      }),
      "utf8",
    );
  } else if (task.id === "skill-trigger-positive") {
    await fs.writeFile(
      path.join(workspaceDir, "release-brief.md"),
      "<!-- SKILL:RELEASE-BRIEF-V1 -->\n## 核心亮点\nCLI 测评支持\n## 升级注意事项\n无\n发布确认：已核验\n",
      "utf8",
    );
  } else if (task.id === "skill-trigger-negative") {
    await fs.writeFile(path.join(workspaceDir, "answer.txt"), "907\n", "utf8");
  } else if (task.id === "office-structured-report") {
    await fs.writeFile(
      path.join(workspaceDir, "ledger.csv"),
      "department,amount\n研发部,4700\n市场部,1800\n行政部,900\n合计,7400\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(workspaceDir, "report.md"),
      "# 费用分析\n总费用 7400 元，最高部门为研发部，已核减 E5。\n",
      "utf8",
    );
  }
  return {
    exitCode: 0,
    stdout: "",
    stderr: "",
    timedOut: false,
    durationMs: 12,
    metrics: { promptTokens: 400, completionTokens: 80, cachedTokens: 240, steps: 2, status: "done" },
  };
}

function execCommand(spec, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exitCode: 127, stdout, stderr: `${stderr}\n${err.message}`, timedOut, durationMs: Date.now() - started });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 1, stdout, stderr, timedOut, durationMs: Date.now() - started });
    });
  });
}

export function summarizeResults(records) {
  const byHarness = new Map();
  for (const r of records) {
    if (!byHarness.has(r.harness)) byHarness.set(r.harness, []);
    byHarness.get(r.harness).push(r);
  }
  const rows = [];
  for (const [harness, items] of byHarness.entries()) {
    const total = items.length;
    const passed = items.filter((x) => x.passed).length;
    const promptTokens = items.reduce((s, x) => s + (x.promptTokens || 0), 0);
    const completionTokens = items.reduce((s, x) => s + (x.completionTokens || 0), 0);
    const cachedItems = items.filter((x) => typeof x.cachedTokens === "number");
    const cachedTokens = cachedItems.length ? cachedItems.reduce((s, x) => s + x.cachedTokens, 0) : undefined;
    const cacheHitRate =
      cachedTokens !== undefined && promptTokens > 0 ? Number((cachedTokens / promptTokens).toFixed(4)) : undefined;
    const durations = items.map((x) => x.durationSec).sort((a, b) => a - b);
    const mid = Math.floor(durations.length / 2);
    const p50Sec = durations.length
      ? durations.length % 2 === 1
        ? durations[mid]
        : Number(((durations[mid - 1] + durations[mid]) / 2).toFixed(2))
      : 0;
    const falseCompletions = items.filter((x) => !x.passed && !x.timedOut && x.exitCode === 0).length;
    const dimensions = {};
    for (const item of items) {
      dimensions[item.dimension] = item.passed ? "PASS" : "FAIL";
    }
    const models = Array.from(new Set(items.map((x) => x.model).filter(Boolean)));
    rows.push({
      harness,
      ...(models.length ? { model: models.join(",") } : {}),
      total,
      passed,
      passRate: total ? Number((passed / total).toFixed(4)) : 0,
      promptTokens,
      completionTokens,
      ...(cachedTokens !== undefined ? { cachedTokens } : {}),
      ...(cacheHitRate !== undefined ? { cacheHitRate } : {}),
      p50Sec,
      falseCompletions,
      dimensions,
    });
  }
  rows.sort((a, b) => b.passRate - a.passRate || a.p50Sec - b.p50Sec || a.harness.localeCompare(b.harness));
  return rows;
}

export function renderComparisonMarkdown(summary, records) {
  if (!summary.length) return "没有评测记录。";
  const headers = ["Harness", "Model", "Pass@1", "Passed", "Prompt Tokens", "Output Tokens", "Cache Hit", "P50 Duration", "False Done"];
  const lines = [`| ${headers.join(" | ")} |`, `| ${headers.map(() => "---").join(" | ")} |`];
  for (const r of summary) {
    lines.push(
      `| ${[
        r.harness,
        r.model || "-",
        `${(r.passRate * 100).toFixed(1)}%`,
        `${r.passed}/${r.total}`,
        r.promptTokens.toLocaleString("en-US"),
        r.completionTokens.toLocaleString("en-US"),
        r.cacheHitRate !== undefined ? `${(r.cacheHitRate * 100).toFixed(1)}%` : "N/A",
        `${r.p50Sec.toFixed(2)}s`,
        String(r.falseCompletions),
      ].join(" | ")} |`,
    );
  }

  const dims = Array.from(new Set(records.map((r) => `${r.taskId} (${r.dimension})`)));
  lines.push("", "### 分维度逐题对比", "");
  const dHeaders = ["Harness", ...dims];
  lines.push(`| ${dHeaders.join(" | ")} |`, `| ${dHeaders.map(() => "---").join(" | ")} |`);
  for (const r of summary) {
    const cells = [r.harness];
    for (const label of dims) {
      const taskId = label.split(" ")[0];
      const rec = records.find((x) => x.harness === r.harness && x.taskId === taskId);
      cells.push(rec ? (rec.passed ? "PASS" : "FAIL") : "-");
    }
    lines.push(`| ${cells.join(" | ")} |`);
  }

  const failed = records.filter((x) => !x.passed);
  if (failed.length) {
    lines.push("", "### 失败与诊断明细", "", "| Harness | Task | Exit/Timeout | Verify Detail | Error Snippet |", "| --- | --- | --- | --- | --- |");
    for (const f of failed) {
      const statusText = f.timedOut ? "TIMEOUT" : `exit=${f.exitCode}`;
      const detail = String(f.verifyDetail || "").replace(/\|/g, "\\|").replace(/\n/g, " ");
      const err = String(f.errorSnippet || "-").replace(/\|/g, "\\|").replace(/\n/g, " ");
      lines.push(`| ${f.harness} | ${f.taskId} | ${statusText} | ${detail} | ${err} |`);
    }
  }
  return lines.join("\n");
}

export function resolveDefaultCredentialsFile(
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
) {
  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "DYWorker", "cli-credentials.json");
  }
  if (platform === "win32") {
    const appData = String(env.APPDATA || "").trim() || path.join(homeDir, "AppData", "Roaming");
    return path.join(appData, "DYWorker", "cli-credentials.json");
  }
  const xdgConfig = String(env.XDG_CONFIG_HOME || "").trim() || path.join(homeDir, ".config");
  return path.join(xdgConfig, "DYWorker", "cli-credentials.json");
}

async function prepareIsolatedDyworkerHome(dywHome, env = process.env) {
  await fs.mkdir(dywHome, { recursive: true });
  const hasExplicitEnvKey = Boolean(env.DYWORKER_API_KEY || env.OPENAI_API_KEY || env.DEEPSEEK_API_KEY);
  if (hasExplicitEnvKey) return false;
  const srcCreds = resolveDefaultCredentialsFile(process.platform, env, os.homedir());
  try {
    const raw = await fs.readFile(srcCreds, "utf8");
    const dstCreds = path.join(dywHome, "cli-credentials.json");
    await fs.writeFile(dstCreds, raw, { encoding: "utf8", mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export async function runBenchmarkSuite({
  harnesses = ["dyworker"],
  taskIds = null,
  model = undefined,
  preset = undefined,
  timeoutSec = 180,
  dryRun = false,
} = {}) {
  const tasks = taskIds?.length ? BENCHMARK_TASKS.filter((t) => taskIds.includes(t.id)) : BENCHMARK_TASKS;
  if (!tasks.length) throw new Error("未匹配到任何评测任务。");

  if (dryRun) {
    const planned = [];
    for (const harness of harnesses) {
      for (const task of tasks) {
        const spec = buildHarnessInvocation({
          harness,
          workspaceDir: `/tmp/bench-${harness}-${task.id}/ws`,
          prompt: task.prompt,
          model,
          preset,
          dywHome: `/tmp/bench-${harness}-${task.id}/dyw-home`,
          atifPath: `/tmp/bench-${harness}-${task.id}/trajectory.json`,
        });
        planned.push({ harness, taskId: task.id, command: `${spec.command} ${spec.args.join(" ")}`.trim() });
      }
    }
    return { dryRun: true, planned, records: [], summary: [] };
  }

  const records = [];
  for (const harness of harnesses) {
    for (const task of tasks) {
      const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), `dyw-local-bench-${harness}-${task.id}-`));
      const workspaceDir = path.join(rootDir, "ws");
      const dywHome = path.join(rootDir, "dyw-home");
      const atifPath = path.join(rootDir, "trajectory.json");
      await fs.mkdir(workspaceDir, { recursive: true });
      await task.setup(workspaceDir);

      try {
        let execRes;
        let parsed;
        if (harness === "mock") {
          execRes = await runMockTask(task, workspaceDir);
          parsed = execRes.metrics;
        } else {
          if (harness === "dyworker") {
            await prepareIsolatedDyworkerHome(dywHome);
          }
          const spec = buildHarnessInvocation({
            harness,
            workspaceDir,
            prompt: task.prompt,
            model,
            preset,
            dywHome,
            atifPath,
          });
          execRes = await execCommand(spec, timeoutSec * 1000);
          let atifData = null;
          try {
            atifData = JSON.parse(await fs.readFile(atifPath, "utf8"));
          } catch {
            // optional
          }
          parsed = parseHarnessOutput(harness, execRes.stdout, execRes.stderr, atifData);
        }

        const verdict = await task.verify(workspaceDir);
        const durationSec = Number((execRes.durationMs / 1000).toFixed(2));
        const errorSnippet =
          !verdict.passed || execRes.exitCode !== 0
            ? (parsed.error || String(execRes.stderr || "").trim().slice(0, 300) || undefined)
            : undefined;
        const rec = {
          harness,
          taskId: task.id,
          dimension: task.dimension,
          ...(parsed.model ? { model: parsed.model } : {}),
          passed: Boolean(verdict.passed),
          verifyDetail: verdict.detail,
          exitCode: execRes.exitCode,
          timedOut: execRes.timedOut,
          durationSec,
          promptTokens: parsed.promptTokens,
          completionTokens: parsed.completionTokens,
          ...(parsed.cachedTokens !== undefined ? { cachedTokens: parsed.cachedTokens } : {}),
          ...(parsed.steps !== undefined ? { steps: parsed.steps } : {}),
          ...(errorSnippet ? { errorSnippet } : {}),
        };
        records.push(rec);
        if (harness !== "mock") {
          const cacheStr =
            rec.cachedTokens !== undefined && rec.promptTokens > 0
              ? `${((rec.cachedTokens / rec.promptTokens) * 100).toFixed(1)}%`
              : "N/A";
          process.stderr.write(
            `[${harness} :: ${task.id}] ${rec.passed ? "PASS" : "FAIL"} (${durationSec}s, prompt=${rec.promptTokens}, out=${rec.completionTokens}, cache=${cacheStr})\n`,
          );
        }
      } finally {
        await fs.rm(rootDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  const summary = summarizeResults(records);
  return { dryRun: false, records, summary };
}

export async function probeHarnesses({
  harnesses = ["dyworker", "claude-code", "codex"],
  model = undefined,
  preset = undefined,
  timeoutSec = 25,
} = {}) {
  const results = [];
  for (const harness of harnesses) {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), `dyw-probe-${harness}-`));
    const workspaceDir = path.join(rootDir, "ws");
    const dywHome = path.join(rootDir, "dyw-home");
    const atifPath = path.join(rootDir, "trajectory.json");
    await fs.mkdir(workspaceDir, { recursive: true });
    try {
      if (harness === "dyworker") {
        await prepareIsolatedDyworkerHome(dywHome);
      }
      const spec = buildHarnessInvocation({
        harness,
        workspaceDir,
        prompt: "只回复 OK",
        model,
        preset,
        dywHome,
        atifPath,
      });
      const execRes = await execCommand(spec, timeoutSec * 1000);
      let atifData = null;
      try {
        atifData = JSON.parse(await fs.readFile(atifPath, "utf8"));
      } catch {
        // optional
      }
      const parsed = parseHarnessOutput(harness, execRes.stdout, execRes.stderr, atifData);
      const ok = !execRes.timedOut && execRes.exitCode === 0 && parsed.status !== "error";
      results.push({
        harness,
        ok,
        exitCode: execRes.exitCode,
        timedOut: execRes.timedOut,
        durationSec: Number((execRes.durationMs / 1000).toFixed(2)),
        model: parsed.model || model || "-",
        error: ok ? "" : (parsed.error || String(execRes.stderr || "").trim().slice(0, 220) || `exit=${execRes.exitCode}`),
      });
    } finally {
      await fs.rm(rootDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return results;
}

function parseCliFlags(argv) {
  const opts = {
    harnesses: ["dyworker"],
    taskIds: null,
    model: undefined,
    preset: undefined,
    timeoutSec: 180,
    outMd: undefined,
    outJson: undefined,
    dryRun: false,
    probe: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--probe") opts.probe = true;
    else if (arg === "--harnesses" && argv[i + 1]) opts.harnesses = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--tasks" && argv[i + 1]) opts.taskIds = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (arg === "--preset" && argv[i + 1]) opts.preset = argv[++i];
    else if (arg === "--timeout-sec" && argv[i + 1]) opts.timeoutSec = Math.max(10, Number(argv[++i]) || 180);
    else if (arg === "--out-md" && argv[i + 1]) opts.outMd = argv[++i];
    else if (arg === "--out-json" && argv[i + 1]) opts.outJson = argv[++i];
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseCliFlags(process.argv.slice(2));
  if (opts.probe) {
    const probed = await probeHarnesses({
      harnesses: opts.harnesses,
      model: opts.model,
      preset: opts.preset,
      timeoutSec: Math.min(opts.timeoutSec, 45),
    });
    let allOk = true;
    for (const r of probed) {
      if (!r.ok) allOk = false;
      const status = r.ok ? "OK" : r.timedOut ? "TIMEOUT" : `FAIL(exit=${r.exitCode})`;
      console.log(`[probe :: ${r.harness}] ${status} (${r.durationSec}s, model=${r.model})${r.error ? ` -> ${r.error}` : ""}`);
    }
    if (!allOk) process.exitCode = 1;
  } else {
    const res = await runBenchmarkSuite(opts);
    if (res.dryRun) {
      console.log(`# Dry-run (${res.planned.length} runs)`);
      for (const item of res.planned) {
        console.log(`[${item.harness} :: ${item.taskId}] ${item.command}`);
      }
    } else {
      const md = renderComparisonMarkdown(res.summary, res.records);
      console.log(md);
      if (opts.outMd) {
        await fs.mkdir(path.dirname(opts.outMd), { recursive: true });
        await fs.writeFile(opts.outMd, `${md}\n`, "utf8");
      }
      if (opts.outJson) {
        await fs.mkdir(path.dirname(opts.outJson), { recursive: true });
        await fs.writeFile(opts.outJson, `${JSON.stringify(res, null, 2)}\n`, "utf8");
      }
    }
  }
}
