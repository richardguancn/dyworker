#!/usr/bin/env python3
"""Batch matrix runner for comparing DYWorker against other harnesses on Harbor."""

from __future__ import annotations

import argparse
import os
import shlex
import subprocess
import sys
from datetime import datetime
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]

HARNESS_SPECS: dict[str, list[str]] = {
    "dyworker": ["--agent-import-path", "benchmarks.harbor.dyworker_agent:DyworkerAgent"],
    "dsh": ["--agent-import-path", "benchmarks.harbor.dsh_agent:DshAgent"],
    "claude-code": ["--agent-import-path", "benchmarks.harbor.fast_builtin_agents:FastClaudeCode"],
    "codex": ["--agent-import-path", "benchmarks.harbor.fast_builtin_agents:FastCodex"],
    "pi": ["--agent-import-path", "benchmarks.harbor.fast_builtin_agents:FastPi"],
    "opencode": ["--agent-import-path", "benchmarks.harbor.fast_builtin_agents:FastOpenCode"],
}

DEFAULT_HARNESSES = "dyworker,dsh,pi,opencode,claude-code,codex"


def _strip_provider(model: str) -> str:
    if "/" in model:
        _provider, _, bare = model.partition("/")
        return bare or model
    return model


def resolve_glm_harness_plan(
    *,
    harness: str,
    model: str,
    glm_plan: str = "coding",
    effort: str = "medium",
    pi_protocol: str = "openai",
    opencode_protocol: str = "anthropic",
    host_env: dict[str, str] | None = None,
) -> tuple[str, list[str], dict[str, str]]:
    """Return (harbor_model, extra_cli_args, subprocess_env_overrides) for GLM preset."""
    source = dict(host_env or {})
    bare_model = _strip_provider(model)
    glm_key = source.get("GLM_API_KEY", "")

    coding_chat_url = source.get(
        "GLM_CODING_CHAT_URL",
        "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions",
    )
    coding_openai_base = source.get(
        "GLM_CODING_OPENAI_BASE_URL",
        "https://open.bigmodel.cn/api/coding/paas/v4",
    )
    standard_openai_base = source.get(
        "GLM_STANDARD_OPENAI_BASE_URL",
        "https://open.bigmodel.cn/api/v1",
    )
    anthropic_base = source.get(
        "GLM_ANTHROPIC_BASE_URL",
        "https://open.bigmodel.cn/api/anthropic",
    )

    if harness == "dyworker":
        dyw_url = (
            coding_chat_url
            if glm_plan == "coding"
            else source.get("GLM_RESPONSES_URL", f"{standard_openai_base}/responses")
        )
        env_overrides = {
            "DYWORKER_MODEL": bare_model,
            "DYWORKER_BASE_URL": dyw_url,
            "DYWORKER_REASONING_EFFORT": effort,
        }
        if glm_key:
            env_overrides["DYWORKER_API_KEY"] = glm_key
        return f"openai/{bare_model}", [], env_overrides

    if harness == "dsh":
        dsh_base = coding_openai_base if glm_plan == "coding" else source.get(
            "GLM_STANDARD_CHAT_BASE_URL",
            "https://open.bigmodel.cn/api/paas/v4",
        )
        env_overrides = {
            "DSH_MODEL": bare_model,
            "DSH_BASE_URL": dsh_base,
            "DSH_API_FORMAT": "openai-completions",
        }
        if glm_key:
            env_overrides["DSH_API_KEY"] = glm_key
            env_overrides["GLM_API_KEY"] = glm_key
        return f"openai/{bare_model}", [], env_overrides

    if harness == "claude-code":
        cli_args = [
            "--base-url",
            anthropic_base,
            "--api-key-name",
            "ANTHROPIC_API_KEY",
            "--api-format",
            "anthropic_messages",
            "--effort",
            effort,
        ]
        env_overrides = {"ANTHROPIC_BASE_URL": anthropic_base}
        if glm_key:
            env_overrides["ANTHROPIC_API_KEY"] = glm_key
        return f"anthropic/{bare_model}", cli_args, env_overrides

    if harness == "codex":
        # Codex-CLI only speaks OpenAI Responses; Zhipu Coding Plan exposes /responses under /api/v1
        cli_args = [
            "--base-url",
            standard_openai_base,
            "--api-key-name",
            "OPENAI_API_KEY",
            "--api-format",
            "openai_responses",
            "--effort",
            effort,
        ]
        env_overrides = {"OPENAI_BASE_URL": standard_openai_base}
        if glm_key:
            env_overrides["OPENAI_API_KEY"] = glm_key
        return f"openai/{bare_model}", cli_args, env_overrides

    if harness == "opencode":
        if opencode_protocol == "anthropic":
            clean_base = anthropic_base.rstrip("/")
            opencode_anthropic_base = clean_base if clean_base.endswith("/v1") else f"{clean_base}/v1"
            cli_args = [
                "--base-url",
                opencode_anthropic_base,
                "--api-key-name",
                "ANTHROPIC_API_KEY",
                "--api-format",
                "anthropic_messages",
            ]
            env_overrides = {"ANTHROPIC_BASE_URL": opencode_anthropic_base}
            if glm_key:
                env_overrides["ANTHROPIC_API_KEY"] = glm_key
            return f"anthropic/{bare_model}", cli_args, env_overrides

        openai_base = coding_openai_base if glm_plan == "coding" else source.get(
            "GLM_STANDARD_CHAT_BASE_URL",
            "https://open.bigmodel.cn/api/paas/v4",
        )
        cli_args = [
            "--base-url",
            openai_base,
            "--api-key-name",
            "OPENAI_API_KEY",
            "--api-format",
            "openai_chat_completions",
        ]
        env_overrides = {"OPENAI_BASE_URL": openai_base}
        if glm_key:
            env_overrides["OPENAI_API_KEY"] = glm_key
        return f"openai/{bare_model}", cli_args, env_overrides

    if harness == "pi":
        if pi_protocol == "anthropic":
            cli_args = [
                "--base-url",
                anthropic_base,
                "--api-key-name",
                "ANTHROPIC_API_KEY",
                "--api-format",
                "anthropic_messages",
                "--effort",
                effort,
            ]
            env_overrides = {"ANTHROPIC_BASE_URL": anthropic_base}
            if glm_key:
                env_overrides["ANTHROPIC_API_KEY"] = glm_key
            return f"anthropic/{bare_model}", cli_args, env_overrides

        openai_base = coding_openai_base if glm_plan == "coding" else source.get(
            "GLM_STANDARD_CHAT_BASE_URL",
            "https://open.bigmodel.cn/api/paas/v4",
        )
        cli_args = [
            "--base-url",
            openai_base,
            "--api-key-name",
            "OPENAI_API_KEY",
            "--api-format",
            "openai_chat_completions",
            "--effort",
            effort,
        ]
        env_overrides = {"OPENAI_BASE_URL": openai_base}
        if glm_key:
            env_overrides["OPENAI_API_KEY"] = glm_key
        return f"openai/{bare_model}", cli_args, env_overrides

    raise ValueError(f"Unsupported harness '{harness}' for GLM preset")


def build_harbor_command(
    *,
    harness: str,
    dataset: str,
    model: str,
    n_tasks: int | None = None,
    n_concurrent: int = 2,
    jobs_dir: Path,
    include_task_names: list[str] | None = None,
    extra_cli_args: list[str] | None = None,
    job_name: str | None = None,
) -> list[str]:
    if harness not in HARNESS_SPECS:
        supported = ", ".join(sorted(HARNESS_SPECS))
        raise ValueError(f"Unknown harness '{harness}'. Supported: {supported}")

    cmd = [
        "uv",
        "run",
        "--offline",
        "--python",
        "3.12",
        "--with",
        "harbor",
        "harbor",
        "run",
        "--dataset",
        dataset,
        *HARNESS_SPECS[harness],
        "--model",
        model,
        "--n-concurrent",
        str(n_concurrent),
        "--agent-setup-timeout-multiplier",
        "2.0",
        "--jobs-dir",
        str(jobs_dir),
    ]
    if os.environ.get("HARBOR_DISABLE_CN_MIRRORS") != "1":
        node_mirror = os.environ.get("NVM_NODEJS_ORG_MIRROR", "https://npmmirror.com/mirrors/node")
        npm_registry = os.environ.get("NPM_CONFIG_REGISTRY", "https://registry.npmmirror.com/")
        cmd.extend(
            [
                "--ae",
                f"NVM_NODEJS_ORG_MIRROR={node_mirror}",
                "--ae",
                f"NPM_CONFIG_REGISTRY={npm_registry}",
            ]
        )
    if job_name:
        cmd.extend(["--job-name", job_name])
    if include_task_names:
        for task_name in include_task_names:
            cmd.extend(["-i", task_name])
    elif n_tasks is not None:
        cmd.extend(["--n-tasks", str(n_tasks)])
    if extra_cli_args:
        cmd.extend(extra_cli_args)
    return cmd


def parse_harnesses(raw: str) -> list[str]:
    items = [item.strip() for item in raw.split(",") if item.strip()]
    if not items:
        raise ValueError("At least one harness must be provided.")
    for item in items:
        if item not in HARNESS_SPECS:
            supported = ", ".join(sorted(HARNESS_SPECS))
            raise ValueError(f"Unsupported harness '{item}'. Supported: {supported}")
    return items


def parse_task_names(items: list[str] | None) -> list[str]:
    if not items:
        return []
    result: list[str] = []
    seen: set[str] = set()
    for item in items:
        for part in item.split(","):
            name = part.strip()
            if name and name not in seen:
                seen.add(name)
                result.append(name)
    return result


def build_subprocess_env(overrides: dict[str, str]) -> dict[str, str]:
    env = dict(os.environ)
    existing_pp = env.get("PYTHONPATH", "")
    repo_str = str(_REPO_ROOT)
    if existing_pp:
        parts = existing_pp.split(os.pathsep)
        if repo_str not in parts:
            env["PYTHONPATH"] = os.pathsep.join([repo_str, existing_pp])
    else:
        env["PYTHONPATH"] = repo_str
    env.update(overrides)
    return env


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Run a controlled Harbor comparison matrix across multiple agent harnesses."
    )
    parser.add_argument("--dataset", default="terminal-bench@2.0", help="Harbor dataset selector.")
    parser.add_argument("--model", required=True, help="Unified model selector, e.g. openai/glm-5.4.")
    parser.add_argument(
        "--harnesses",
        default=DEFAULT_HARNESSES,
        help="Comma-separated list of harnesses.",
    )
    parser.add_argument(
        "--preset",
        choices=("none", "glm"),
        default="none",
        help="Optional provider preset to configure per-harness Harbor endpoints & env.",
    )
    parser.add_argument(
        "--glm-plan",
        choices=("coding", "standard"),
        default=os.environ.get("GLM_PLAN", "coding"),
        help="Zhipu GLM API plan (used with --preset glm).",
    )
    parser.add_argument("--effort", default="medium", help="Unified reasoning effort (default: medium).")
    parser.add_argument(
        "--pi-protocol",
        choices=("openai", "anthropic"),
        default="openai",
        help="Wire protocol for Pi under --preset glm.",
    )
    parser.add_argument(
        "--opencode-protocol",
        choices=("openai", "anthropic"),
        default="anthropic",
        help="Wire protocol for OpenCode under --preset glm.",
    )
    parser.add_argument(
        "--tasks",
        "--include-task-name",
        dest="include_tasks",
        action="append",
        help="Task name(s) to run across all harnesses (repeatable or comma-separated).",
    )
    parser.add_argument("--n-tasks", type=int, default=10, help="Number of tasks per harness (ignored if --tasks is set).")
    parser.add_argument("--n-concurrent", type=int, default=2, help="Concurrent sandboxes.")
    parser.add_argument("--jobs-root", type=Path, help="Output directory root for Harbor jobs.")
    parser.add_argument("--pricing", type=Path, help="Optional token pricing JSON for compare_report.py.")
    parser.add_argument("--dry-run", action="store_true", help="Print planned commands without executing.")
    args = parser.parse_args(argv)

    harnesses = parse_harnesses(args.harnesses)
    task_names = parse_task_names(args.include_tasks)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    jobs_root = args.jobs_root or (Path("benchmarks/harbor/jobs") / stamp)

    planned: list[tuple[str, Path, list[str], dict[str, str]]] = []
    for harness in harnesses:
        jobs_dir = jobs_root
        job_name = harness
        if args.preset == "glm":
            target_model, extra_cli, env_overrides = resolve_glm_harness_plan(
                harness=harness,
                model=args.model,
                glm_plan=args.glm_plan,
                effort=args.effort,
                pi_protocol=args.pi_protocol,
                opencode_protocol=args.opencode_protocol,
                host_env=dict(os.environ),
            )
        else:
            target_model, extra_cli, env_overrides = args.model, [], {}

        cmd = build_harbor_command(
            harness=harness,
            dataset=args.dataset,
            model=target_model,
            n_tasks=None if task_names else args.n_tasks,
            n_concurrent=args.n_concurrent,
            jobs_dir=jobs_dir,
            include_task_names=task_names,
            extra_cli_args=extra_cli,
            job_name=job_name,
        )
        planned.append((harness, jobs_dir / job_name, cmd, env_overrides))

    if args.dry_run:
        print(f"# Dry-run matrix ({len(planned)} harnesses) -> {jobs_root}")
        for harness, _job_dir, cmd, env_overrides in planned:
            redacted_env = {
                k: ("***" if "KEY" in k or "TOKEN" in k else v)
                for k, v in sorted(env_overrides.items())
            }
            print(f"[{harness}] {shlex.join(cmd)}  env={redacted_env}")
        return 0

    jobs_root.mkdir(parents=True, exist_ok=True)
    failures: list[tuple[str, int]] = []
    for harness, _job_dir, cmd, env_overrides in planned:
        print(f"\n==> Running {harness}: {shlex.join(cmd)}", flush=True)
        proc = subprocess.run(
            cmd,
            cwd=str(_REPO_ROOT),
            env=build_subprocess_env(env_overrides),
            check=False,
        )
        if proc.returncode != 0:
            failures.append((harness, proc.returncode))

    report_script = Path(__file__).resolve().parent / "compare_report.py"
    job_run_dirs = [job_dir for _h, job_dir, _c, _e in planned if job_dir.is_dir()]
    if job_run_dirs:
        report_cmd = [
            sys.executable,
            str(report_script),
            *[str(p) for p in job_run_dirs],
            "--diagnose",
            "--out-md",
            str(jobs_root / "report.md"),
            "--out-json",
            str(jobs_root / "report.json"),
        ]
        if args.pricing:
            report_cmd.extend(["--pricing", str(args.pricing)])
        subprocess.run(report_cmd, check=False)

    if failures:
        summary = ", ".join(f"{h}(exit={c})" for h, c in failures)
        print(f"\n[run_matrix] 部分 Harness 执行返回非零退出码：{summary}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
