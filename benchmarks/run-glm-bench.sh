#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/benchmarks/.env.glm"

if [[ -z "${GLM_API_KEY:-}" && -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

MODE=""
HARNESSES="dyworker,claude-code,codex"
EXTRA_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --probe|--local|--harbor)
      MODE="$1"
      shift
      ;;
    --harnesses)
      HARNESSES="${2:-}"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
用法：
  bash benchmarks/run-glm-bench.sh --probe   [--harnesses dyworker,claude-code,codex]
  bash benchmarks/run-glm-bench.sh --local   [--harnesses dyworker,claude-code,codex] [附加参数...]
  bash benchmarks/run-glm-bench.sh --harbor  [--harnesses dyworker,dsh,pi,opencode,claude-code,codex] [附加参数...]

说明：
  1. 请先在 benchmarks/.env.glm 中填入 GLM_API_KEY（该文件已被 .gitignore 忽略）。
  2. --probe  ：10-20 秒内逐个探活三家 Harness 是否均能连上同一模型。
  3. --local  ：在本机隔离目录跑完 6 维横向对比，输出 benchmarks/local/report.{md,json}。
  4. --harbor ：启动 Docker 后运行 Terminal-Bench 对比矩阵（透传 --tasks / --n-tasks / --dry-run 等参数）。
EOF
      exit 0
      ;;
    *)
      EXTRA_ARGS+=("$1")
      shift
      ;;
  esac
done

if [[ -z "$MODE" ]]; then
  echo "请指定运行模式：--probe | --local | --harbor（加 --help 查看说明）" >&2
  exit 2
fi

if [[ -z "${GLM_API_KEY:-}" ]]; then
  cat >&2 <<EOF
[未检测到 GLM_API_KEY]
请打开文件填入你的智谱 API Key 后重跑：
  $ENV_FILE
或直接在终端导出环境变量：
  export GLM_API_KEY="你的智谱Key"
EOF
  exit 2
fi

export GLM_MODEL="${GLM_MODEL:-glm-5.4}"
export GLM_PLAN="${GLM_PLAN:-standard}"

case "$MODE" in
  --probe)
    exec node "$ROOT_DIR/benchmarks/local/run-harness-bench.mjs" \
      --preset glm \
      --harnesses "$HARNESSES" \
      --probe \
      "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}"
    ;;
  --local)
    exec node "$ROOT_DIR/benchmarks/local/run-harness-bench.mjs" \
      --preset glm \
      --harnesses "$HARNESSES" \
      --out-md "$ROOT_DIR/benchmarks/local/report.md" \
      --out-json "$ROOT_DIR/benchmarks/local/report.json" \
      "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}"
    ;;
  --harbor)
    if [[ "$HARNESSES" == "dyworker,claude-code,codex" ]]; then
      HARNESSES="dyworker,dsh,pi,opencode,claude-code,codex"
    fi
    IS_DRY_RUN=0
    for arg in "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}"; do
      if [[ "$arg" == "--dry-run" ]]; then
        IS_DRY_RUN=1
      fi
    done
    if [[ "$IS_DRY_RUN" -eq 0 ]] && ! docker info >/dev/null 2>&1; then
      echo "[Docker 未运行] 请先启动 Docker Desktop（或 OrbStack / Colima）后再运行 --harbor。" >&2
      exit 1
    fi
    exec python3 "$ROOT_DIR/benchmarks/harbor/run_matrix.py" \
      --preset glm \
      --glm-plan "$GLM_PLAN" \
      --dataset "terminal-bench@2.0" \
      --model "openai/$GLM_MODEL" \
      --harnesses "$HARNESSES" \
      "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}"
    ;;
esac
