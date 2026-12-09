#!/usr/bin/env python3
"""Aggregate Harbor job outputs across agent harnesses with ATIF failure diagnostics."""

from __future__ import annotations

import argparse
import json
import re
import statistics
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any

_TOOL_ERROR_RE = re.compile(
    r"^(?:Error:|错误|失败\b|Traceback|Permission denied|command not found)",
    re.IGNORECASE | re.MULTILINE,
)


def _parse_iso_duration_sec(started_at: str | None, finished_at: str | None) -> float | None:
    if not started_at or not finished_at:
        return None
    try:
        s = datetime.fromisoformat(started_at.replace("Z", "+00:00"))
        e = datetime.fromisoformat(finished_at.replace("Z", "+00:00"))
        return max(0.0, (e - s).total_seconds())
    except ValueError:
        return None


def _extract_reward(trial_data: dict[str, Any]) -> float | None:
    vr = trial_data.get("verifier_result")
    if not isinstance(vr, dict):
        return None
    rewards = vr.get("rewards")
    if isinstance(rewards, dict) and rewards:
        if "reward" in rewards and isinstance(rewards["reward"], (int, float)):
            return float(rewards["reward"])
        numeric = [float(v) for v in rewards.values() if isinstance(v, (int, float))]
        if numeric:
            return sum(numeric) / len(numeric)
    return None


def _is_observation_error(result_item: dict[str, Any]) -> bool:
    extra = result_item.get("extra")
    if isinstance(extra, dict) and extra.get("is_error") is True:
        return True
    content = result_item.get("content")
    text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
    return bool(text and _TOOL_ERROR_RE.search(text.strip()))


def _load_dyworker_run_json(trial_dir: Path) -> dict[str, Any]:
    run_path = trial_dir / "agent" / "dyworker-run.json"
    if not run_path.is_file():
        return {}
    try:
        data = json.loads(run_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _load_trajectory_stats(trial_dir: Path) -> dict[str, Any]:
    traj_path = trial_dir / "agent" / "trajectory.json"
    if not traj_path.is_file():
        return {}
    try:
        data = json.loads(traj_path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(data, dict):
        return {}

    steps = data.get("steps") if isinstance(data.get("steps"), list) else []
    final_metrics = data.get("final_metrics") or {}
    final_extra = final_metrics.get("extra") if isinstance(final_metrics.get("extra"), dict) else {}

    first_prompt_tokens: int | None = None
    tool_calls_count = 0
    tool_errors_count = 0
    consec_same_error = 0
    has_tool_error_loop = False
    last_failed_tool: str | None = None

    for step in steps:
        if not isinstance(step, dict):
            continue
        if step.get("source") == "agent":
            metrics = step.get("metrics")
            if first_prompt_tokens is None and isinstance(metrics, dict):
                pt = metrics.get("prompt_tokens")
                if isinstance(pt, (int, float)) and pt >= 0:
                    first_prompt_tokens = int(pt)

        tool_calls = step.get("tool_calls") if isinstance(step.get("tool_calls"), list) else []
        call_id_to_name = {
            str(tc.get("tool_call_id")): str(tc.get("function_name") or "")
            for tc in tool_calls
            if isinstance(tc, dict)
        }
        tool_calls_count += len(tool_calls)

        obs = step.get("observation")
        results = obs.get("results") if isinstance(obs, dict) and isinstance(obs.get("results"), list) else []
        step_had_error = False
        step_error_tool: str | None = None
        for res in results:
            if not isinstance(res, dict):
                continue
            if _is_observation_error(res):
                tool_errors_count += 1
                step_had_error = True
                src_id = str(res.get("source_call_id") or "")
                step_error_tool = call_id_to_name.get(src_id) or (
                    next(iter(call_id_to_name.values()), None)
                )

        if step_had_error:
            if step_error_tool and step_error_tool == last_failed_tool:
                consec_same_error += 1
            else:
                consec_same_error = 1
                last_failed_tool = step_error_tool or "__unknown__"
            if consec_same_error >= 3:
                has_tool_error_loop = True
        elif tool_calls:
            consec_same_error = 0
            last_failed_tool = None

    return {
        "steps": len(steps),
        "prompt_tokens": final_metrics.get("total_prompt_tokens"),
        "completion_tokens": final_metrics.get("total_completion_tokens"),
        "cached_tokens": final_metrics.get("total_cached_tokens"),
        "cost_usd": final_metrics.get("total_cost_usd"),
        "first_prompt_tokens": first_prompt_tokens,
        "tool_calls_count": tool_calls_count,
        "tool_errors_count": tool_errors_count,
        "has_tool_error_loop": has_tool_error_loop,
        "final_status": final_extra.get("status"),
    }


def _classify_failure(trial: dict[str, Any]) -> str | None:
    if trial.get("passed"):
        return None
    exc = str(trial.get("exception_type") or "")
    status = str(trial.get("final_status") or "")
    if "Timeout" in exc or status == "timeout":
        return "timeout"
    if trial.get("approval_denied") or status == "approval-denied":
        return "approval_denied"
    if status == "max-turns":
        return "max_turns"
    if trial.get("has_tool_error_loop"):
        return "tool_error_loop"
    if exc or status == "error":
        return "runtime_error"
    return "false_completion"


def _compute_cost_usd(
    *,
    prompt_tokens: int,
    cached_tokens: int,
    completion_tokens: int,
    reported_cost: float | None,
    pricing: dict[str, float] | None,
) -> float | None:
    if reported_cost is not None and reported_cost > 0:
        return reported_cost
    if not pricing:
        return None
    input_per_m = float(pricing.get("input_per_1m", 0.0))
    cached_per_m = float(pricing.get("cached_input_per_1m", input_per_m))
    output_per_m = float(pricing.get("output_per_1m", 0.0))
    uncached_prompt = max(0, prompt_tokens - cached_tokens)
    return (
        uncached_prompt * input_per_m
        + cached_tokens * cached_per_m
        + completion_tokens * output_per_m
    ) / 1_000_000.0


def collect_trials(job_dirs: list[Path]) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for job_dir in job_dirs:
        if not job_dir.exists():
            continue
        for result_file in sorted(job_dir.glob("*/result.json")):
            trial_dir = result_file.parent
            try:
                data = json.loads(result_file.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(data, dict):
                continue

            agent_info = data.get("agent_info") or {}
            agent_name = str(agent_info.get("name") or data.get("agent_name") or "unknown")
            model_info = agent_info.get("model_info") or {}
            model_name = str(model_info.get("name") or "")

            agent_result = data.get("agent_result") or {}
            agent_meta = agent_result.get("metadata") if isinstance(agent_result.get("metadata"), dict) else {}
            traj_stats = _load_trajectory_stats(trial_dir)
            run_json = _load_dyworker_run_json(trial_dir)

            prompt_tokens = agent_result.get("n_input_tokens")
            completion_tokens = agent_result.get("n_output_tokens")
            cached_tokens = agent_result.get("n_cache_tokens")
            reported_cost = agent_result.get("cost_usd")

            model_usage = agent_result.get("model_usage")
            if isinstance(model_usage, dict) and model_usage:
                mu_in = sum(
                    int(m.get("n_input_tokens") or 0)
                    for m in model_usage.values()
                    if isinstance(m, dict)
                )
                mu_out = sum(
                    int(m.get("n_output_tokens") or 0)
                    for m in model_usage.values()
                    if isinstance(m, dict)
                )
                mu_cache = sum(
                    int(m.get("n_cache_tokens") or 0)
                    for m in model_usage.values()
                    if isinstance(m, dict)
                )
                mu_costs = [
                    float(m["cost_usd"])
                    for m in model_usage.values()
                    if isinstance(m, dict) and isinstance(m.get("cost_usd"), (int, float))
                ]
                if prompt_tokens is None and mu_in > 0:
                    prompt_tokens = mu_in
                if completion_tokens is None and mu_out > 0:
                    completion_tokens = mu_out
                if cached_tokens is None and (mu_cache > 0 or mu_in > 0):
                    cached_tokens = mu_cache
                if reported_cost is None and mu_costs:
                    reported_cost = sum(mu_costs)

            if prompt_tokens is None:
                prompt_tokens = traj_stats.get("prompt_tokens")
            if completion_tokens is None:
                completion_tokens = traj_stats.get("completion_tokens")
            if cached_tokens is None:
                cached_tokens = traj_stats.get("cached_tokens")
            if reported_cost is None:
                reported_cost = traj_stats.get("cost_usd")

            reward = _extract_reward(data)
            passed = reward is not None and reward >= 1.0
            exception_info = data.get("exception_info")
            exc_type = (
                str(exception_info.get("exception_type"))
                if isinstance(exception_info, dict) and exception_info.get("exception_type")
                else None
            )

            exec_info = data.get("agent_execution") or {}
            duration_sec = _parse_iso_duration_sec(exec_info.get("started_at"), exec_info.get("finished_at"))
            if duration_sec is None:
                duration_sec = _parse_iso_duration_sec(data.get("started_at"), data.get("finished_at"))

            final_status = (
                agent_meta.get("status")
                or run_json.get("status")
                or traj_stats.get("final_status")
            )
            approval_denied = bool(
                agent_meta.get("approvalDenied") or run_json.get("approvalDenied")
            )

            rec = {
                "task_name": str(data.get("task_name") or trial_dir.name),
                "agent": agent_name,
                "model": model_name,
                "passed": passed,
                "reward": reward,
                "exception_type": exc_type,
                "final_status": final_status,
                "approval_denied": approval_denied,
                "prompt_tokens": int(prompt_tokens or 0),
                "completion_tokens": int(completion_tokens or 0),
                "cached_tokens": int(cached_tokens) if cached_tokens is not None else None,
                "first_prompt_tokens": traj_stats.get("first_prompt_tokens"),
                "reported_cost_usd": float(reported_cost) if reported_cost is not None else None,
                "duration_sec": duration_sec,
                "steps": traj_stats.get("steps"),
                "tool_calls_count": traj_stats.get("tool_calls_count", 0),
                "tool_errors_count": traj_stats.get("tool_errors_count", 0),
                "has_tool_error_loop": bool(traj_stats.get("has_tool_error_loop")),
            }
            rec["failure_category"] = _classify_failure(rec)
            records.append(rec)
    return records


def summarize_by_agent(
    records: list[dict[str, Any]],
    *,
    pricing: dict[str, float] | None = None,
) -> list[dict[str, Any]]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for rec in records:
        grouped[rec["agent"]].append(rec)

    rows: list[dict[str, Any]] = []
    for agent, items in sorted(grouped.items()):
        total = len(items)
        passed = sum(1 for x in items if x["passed"])
        pass_rate = passed / total if total else 0.0

        sum_prompt = sum(x["prompt_tokens"] for x in items)
        sum_completion = sum(x["completion_tokens"] for x in items)
        cached_values = [x["cached_tokens"] for x in items if x["cached_tokens"] is not None]
        sum_cached = sum(cached_values) if cached_values else None
        cache_hit_rate = (
            (sum_cached / sum_prompt) if (sum_cached is not None and sum_prompt > 0) else None
        )

        first_prompts = [x["first_prompt_tokens"] for x in items if isinstance(x.get("first_prompt_tokens"), int)]
        median_first_prompt = int(statistics.median(first_prompts)) if first_prompts else None

        total_tool_calls = sum(int(x.get("tool_calls_count") or 0) for x in items)
        total_tool_errors = sum(int(x.get("tool_errors_count") or 0) for x in items)
        avg_tool_calls = (total_tool_calls / total) if total and total_tool_calls > 0 else None
        tool_error_rate = (total_tool_errors / total_tool_calls) if total_tool_calls > 0 else None

        costs = [
            _compute_cost_usd(
                prompt_tokens=x["prompt_tokens"],
                cached_tokens=x["cached_tokens"] or 0,
                completion_tokens=x["completion_tokens"],
                reported_cost=x["reported_cost_usd"],
                pricing=pricing,
            )
            for x in items
        ]
        known_costs = [c for c in costs if c is not None]
        total_cost = sum(known_costs) if known_costs else None
        cost_per_pass = (total_cost / passed) if (total_cost is not None and passed > 0) else None

        durations = [x["duration_sec"] for x in items if x["duration_sec"] is not None]
        median_duration = statistics.median(durations) if durations else None
        avg_duration = (sum(durations) / len(durations)) if durations else None

        steps_list = [x["steps"] for x in items if isinstance(x["steps"], int)]
        avg_steps = (sum(steps_list) / len(steps_list)) if steps_list else None

        failures: Counter[str] = Counter()
        for x in items:
            cat = x.get("failure_category")
            if cat:
                failures[cat] += 1

        rows.append(
            {
                "agent": agent,
                "total": total,
                "passed": passed,
                "pass_rate": round(pass_rate, 4),
                "total_prompt_tokens": sum_prompt,
                "total_completion_tokens": sum_completion,
                "total_cached_tokens": sum_cached,
                "cache_hit_rate": round(cache_hit_rate, 4) if cache_hit_rate is not None else None,
                "median_first_prompt_tokens": median_first_prompt,
                "avg_tool_calls": round(avg_tool_calls, 2) if avg_tool_calls is not None else None,
                "tool_error_rate": round(tool_error_rate, 4) if tool_error_rate is not None else None,
                "false_completion_count": failures.get("false_completion", 0),
                "total_cost_usd": round(total_cost, 6) if total_cost is not None else None,
                "cost_per_pass_usd": round(cost_per_pass, 6) if cost_per_pass is not None else None,
                "median_duration_sec": round(median_duration, 2) if median_duration is not None else None,
                "avg_duration_sec": round(avg_duration, 2) if avg_duration is not None else None,
                "avg_steps": round(avg_steps, 2) if avg_steps is not None else None,
                "failure_breakdown": dict(failures),
            }
        )

    rows.sort(key=lambda r: (-r["pass_rate"], r["cost_per_pass_usd"] or float("inf"), r["agent"]))
    return rows


def render_markdown_table(rows: list[dict[str, Any]]) -> str:
    if not rows:
        return "未在指定目录中找到任何 Harbor trial 结果（`*/result.json`）。"
    headers = [
        "Harness",
        "Pass@1",
        "Passed/Total",
        "Prompt Tax (P50)",
        "Prompt Tokens",
        "Output Tokens",
        "Cache Hit",
        "Cost/Pass (USD)",
        "P50 Duration",
        "Avg Steps",
        "Failures",
    ]
    lines = [
        "| " + " | ".join(headers) + " |",
        "| " + " | ".join(["---"] * len(headers)) + " |",
    ]
    for r in rows:
        pass_pct = f"{r['pass_rate'] * 100:.1f}%"
        prompt_tax = (
            f"{r['median_first_prompt_tokens']:,}"
            if r.get("median_first_prompt_tokens") is not None
            else "N/A"
        )
        cache_pct = f"{r['cache_hit_rate'] * 100:.1f}%" if r["cache_hit_rate"] is not None else "N/A"
        cpp = f"${r['cost_per_pass_usd']:.4f}" if r["cost_per_pass_usd"] is not None else "N/A"
        p50 = f"{r['median_duration_sec']:.1f}s" if r["median_duration_sec"] is not None else "N/A"
        steps = f"{r['avg_steps']:.1f}" if r["avg_steps"] is not None else "N/A"
        fail_str = ", ".join(f"{k}:{v}" for k, v in sorted(r["failure_breakdown"].items())) or "-"
        lines.append(
            "| "
            + " | ".join(
                [
                    r["agent"],
                    pass_pct,
                    f"{r['passed']}/{r['total']}",
                    prompt_tax,
                    f"{r['total_prompt_tokens']:,}",
                    f"{r['total_completion_tokens']:,}",
                    cache_pct,
                    cpp,
                    p50,
                    steps,
                    fail_str,
                ]
            )
            + " |"
        )
    return "\n".join(lines)


def render_failure_diagnostics(records: list[dict[str, Any]]) -> str:
    failed = [r for r in records if not r.get("passed")]
    if not failed:
        return "所有任务均通过，无失败归因条目。"
    headers = [
        "Harness",
        "Task",
        "Category",
        "Exception / Status",
        "Steps",
        "Tool Calls (Err)",
        "Prompt Tokens",
    ]
    lines = [
        "| " + " | ".join(headers) + " |",
        "| " + " | ".join(["---"] * len(headers)) + " |",
    ]
    for r in sorted(failed, key=lambda x: (x["agent"], str(x["failure_category"]), x["task_name"])):
        status_desc = r.get("exception_type") or r.get("final_status") or "-"
        steps = str(r["steps"]) if r.get("steps") is not None else "N/A"
        tc = f"{r.get('tool_calls_count', 0)} ({r.get('tool_errors_count', 0)})"
        lines.append(
            "| "
            + " | ".join(
                [
                    r["agent"],
                    r["task_name"],
                    str(r.get("failure_category") or "unknown"),
                    str(status_desc),
                    steps,
                    tc,
                    f"{r['prompt_tokens']:,}",
                ]
            )
            + " |"
        )
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Aggregate Harbor job results across agent harnesses.")
    parser.add_argument("job_dirs", nargs="+", type=Path, help="One or more Harbor job directories.")
    parser.add_argument("--pricing", type=Path, help="Optional JSON file with input_per_1m, cached_input_per_1m, output_per_1m.")
    parser.add_argument("--diagnose", action="store_true", help="Include per-task failure attribution table.")
    parser.add_argument("--out-md", type=Path, help="Write Markdown report to file.")
    parser.add_argument("--out-json", type=Path, help="Write structured JSON report to file.")
    args = parser.parse_args()

    pricing = None
    if args.pricing:
        pricing = json.loads(args.pricing.read_text(encoding="utf-8"))

    records = collect_trials(args.job_dirs)
    summary = summarize_by_agent(records, pricing=pricing)
    md = render_markdown_table(summary)
    if args.diagnose:
        md = f"{md}\n\n### 失败归因明细\n\n{render_failure_diagnostics(records)}"
    print(md)

    if args.out_md:
        args.out_md.parent.mkdir(parents=True, exist_ok=True)
        args.out_md.write_text(md + "\n", encoding="utf-8")
    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(
            json.dumps({"summary": summary, "trials": records}, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
