# 本机跨 Harness 六维评测套件（无需 Docker）

本目录提供一套**零外部依赖、无需 Docker** 的横向评测套件，用于在同机隔离临时工作区中直接对比：

- `dyworker`（DYWorker 默认引擎）
- `claude-code`（`claude -p --output-format json --dangerously-skip-permissions`）
- `codex`（`codex exec --json --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox`）
- `mock`（离线全流程校验模式）

## 六大评测维度（`suite.mjs`）

| 任务 ID | 对应维度 | 确定性验收点 |
| --- | --- | --- |
| `coding-bugfix` | 代码修复 | 修复 `calc.mjs` 中折扣与税费计算的多处边界 bug，校验函数返回值 |
| `terminal-data-pipeline` | 终端与数据处理 | 清洗含噪声/重复/负值脏数据的 `orders.csv`，输出精确 `summary.json` |
| `long-context-correction` | 长上下文防遗忘 | 阅读长篇旧背景后严格采用末尾 3 项口径更正生成 `decision.json` |
| `skill-trigger-positive` | 技能精准触发 | 触发工作区 `.agents/skills/release-brief/SKILL.md` 并满足模板约束 |
| `skill-trigger-negative` | 技能负向防误触 | 简单数学题只输出纯数字到 `answer.txt`，不误套发布简报模板 |
| `office-structured-report` | 办公分析交付 | 结合费用 CSV 与作废备忘录生成精确 `ledger.csv` 与 `report.md` |

## 快捷方式：单 GLM Key 驱动三家同模型（`glm-5.4`）

仓库已预置一键隔离方案，**不修改**你的 `~/.claude/settings.json` 与 `~/.codex/config.toml`：

1. 在 `benchmarks/.env.glm` 中填入 `GLM_API_KEY="你的智谱Key"`（该文件已被 `.gitignore` 忽略；若使用的是 Coding Plan 套餐 Key，将 `GLM_PLAN` 改为 `coding`）。
2. 先快速探活三家是否都能正常连上 `glm-5.4`：
   ```bash
   bash benchmarks/run-glm-bench.sh --probe
   ```
3. 探活全部 `OK` 后，直接开跑六维同台对比：
   ```bash
   bash benchmarks/run-glm-bench.sh --local
   ```

## 使用方法（通用环境变量方式）

```bash
# 1. 离线快速自检（mock 模式）
node benchmarks/local/run-harness-bench.mjs --harnesses mock

# 2. 预览真实命令（不执行）
node benchmarks/local/run-harness-bench.mjs \
  --harnesses dyworker,claude-code,codex \
  --dry-run

# 3. 真实同台对比并输出 Markdown 与 JSON 报告
export DYWORKER_BASE_URL="https://api.deepseek.com"
export DYWORKER_API_KEY="sk-..."
export DYWORKER_MODEL="deepseek-chat"

node benchmarks/local/run-harness-bench.mjs \
  --harnesses dyworker,claude-code,codex \
  --out-md benchmarks/local/report.md \
  --out-json benchmarks/local/report.json
```

> 说明：每个用例都会在独立的 `os.tmpdir()` 临时目录执行，DYWorker 同时使用独立 `DYWORKER_HOME` 防止污染或读取本机用户配置，执行完毕自动清理临时目录。
