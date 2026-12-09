# DYWorker Harbor 第三方基准评测套件

本目录用于将 `@dyworker/cli`（`dyw`）接入开源基准调度框架 [Harbor](https://harborframework.com/)，并在完全一致的容器沙盒、模型后端与验收器（Verifier）下，与 **Claude Code、Codex CLI、Pi、OpenCode** 等主流 Harness 进行横向对比。

## 1. 准备工作

1. 构建并打包最新的 `@dyworker/cli`：

```bash
npm --prefix packages/cli run build
npm --prefix packages/cli pack
```

生成的 `packages/cli/dyworker-cli-*.tgz` 会被 `DyworkerAgent` 自动发现并注入容器（也可通过 `DYWORKER_CLI_TARBALL` 显式指定路径）。

2. 启动本地 Docker Daemon，并准备 Python 3.12+ 与 `uv`：

```bash
uv python install 3.12
```

3. 配置统一的待测模型凭据（确保所有参评 Harness 使用相同模型与端点）：

```bash
export DYWORKER_BASE_URL="https://api.deepseek.com"
export DYWORKER_API_KEY="sk-..."
export DYWORKER_MODEL="deepseek-chat"
# 若对照 Codex / Pi / OpenCode，也同步导出对应标准环境变量：
export OPENAI_BASE_URL="$DYWORKER_BASE_URL"
export OPENAI_API_KEY="$DYWORKER_API_KEY"
```

## 2. 运行第 1 阶段横向对比（Terminal-Bench 抽样子集）

建议先用 20 题左右的分层抽样跑通完整对比基线（同模型、同并发、同超限设置）：

```bash
# 1) DYWorker
uv run --python 3.12 --with harbor harbor run \
  --dataset terminal-bench@2.0 \
  --agent-import-path benchmarks.harbor.dyworker_agent:DyworkerAgent \
  --model openai/deepseek-chat \
  --n-concurrent 4 \
  --n-tasks 20 \
  --jobs-dir benchmarks/harbor/jobs/dyworker

# 2) 对照组：Pi / Codex / Claude Code / OpenCode（以实际接入端点支持的格式为准）
uv run --python 3.12 --with harbor harbor run \
  --dataset terminal-bench@2.0 \
  --agent pi \
  --model openai/deepseek-chat \
  --n-concurrent 4 \
  --n-tasks 20 \
  --jobs-dir benchmarks/harbor/jobs/pi
```

> 说明：`DyworkerAgent` 会在容器内设置 `DYWORKER_HOME=/tmp/dyworker-bench-home`、`DYWORKER_BENCHMARK_SANDBOX=1`、`--approval full-access --no-sensitive-path-guard`，并导出标准 ATIF 轨迹到 `/logs/agent/trajectory.json`。

## 3. 一键批跑矩阵与失败归因（第 2 阶段）

可以使用 `run_matrix.py` 一键串行调度多个 Harness，并在跑完后自动输出横向对比表与失败归因诊断（`Prompt Tax (P50)`、`false_completion`、`tool_error_loop`、`approval_denied` 等）：

```bash
# 先预览批跑命令（--dry-run）
python3 benchmarks/harbor/run_matrix.py \
  --dataset terminal-bench@2.0 \
  --model openai/deepseek-chat \
  --harnesses dyworker,claude-code,codex,pi \
  --n-tasks 20 \
  --n-concurrent 4 \
  --dry-run

# 正式执行并自动汇总报告到 benchmarks/harbor/jobs/<timestamp>/report.{md,json}
python3 benchmarks/harbor/run_matrix.py \
  --dataset terminal-bench@2.0 \
  --model openai/deepseek-chat \
  --harnesses dyworker,claude-code,codex,pi \
  --n-tasks 20 \
  --n-concurrent 4
```

也可以手动运行汇总脚本（加 `--diagnose` 输出逐题失败归因明细）：

```bash
python3 benchmarks/harbor/compare_report.py \
  benchmarks/harbor/jobs/dyworker/* \
  benchmarks/harbor/jobs/pi/* \
  --diagnose \
  --out-md benchmarks/harbor/report.md \
  --out-json benchmarks/harbor/report.json
```

如需按自定义单价换算费用（美元 / 1M tokens），可传入 `--pricing pricing.json`：

```json
{
  "input_per_1m": 0.28,
  "cached_input_per_1m": 0.028,
  "output_per_1m": 0.42
}
```
