import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import compare_report
import dsh_agent
import dyworker_agent
import fast_builtin_agents
import run_matrix


class HarborIntegrationTests(unittest.TestCase):
    def test_resolve_dyworker_model_env(self) -> None:
        env = dyworker_agent.resolve_dyworker_model_env(
            "deepseek/deepseek-chat",
            {"OPENAI_API_KEY": "sk-test", "DYWORKER_REASONING_EFFORT": "medium"},
        )
        self.assertEqual(env["DYWORKER_MODEL"], "deepseek-chat")
        self.assertEqual(env["DYWORKER_BASE_URL"], "https://api.deepseek.com")
        self.assertEqual(env["DYWORKER_API_KEY"], "sk-test")
        self.assertEqual(env["DYWORKER_REASONING_EFFORT"], "medium")

    def test_build_exec_command_and_populate_context(self) -> None:
        cmd = dyworker_agent.build_exec_command(
            "Fix bug in app.py",
            runtime="dsh",
            atif_path="/logs/agent/trajectory.json",
            output_json_path="/logs/agent/dyworker-run.json",
            stderr_log_path="/logs/agent/dyworker-stderr.log",
            max_turns=15,
            reasoning_effort="high",
        )
        self.assertIn("--approval full-access", cmd)
        self.assertIn("--no-sensitive-path-guard", cmd)
        self.assertIn("--runtime dsh", cmd)
        self.assertIn("--max-turns 15", cmd)
        self.assertIn("--reasoning-effort high", cmd)
        self.assertIn("--atif-out /logs/agent/trajectory.json", cmd)

        with tempfile.TemporaryDirectory() as tmp:
            logs_dir = Path(tmp)
            (logs_dir / "dyworker-run.json").write_text(
                json.dumps(
                    {
                        "ok": True,
                        "status": "done",
                        "sessionId": "s-1",
                        "durationMs": 3200,
                        "usage": {
                            "prompt": 1000,
                            "completion": 200,
                            "total": 1200,
                            "cacheRead": 700,
                            "cacheHitRate": 0.7,
                            "apiCalls": 2,
                        },
                    }
                ),
                encoding="utf-8",
            )
            (logs_dir / "trajectory.json").write_text(
                json.dumps(
                    {
                        "schema_version": "ATIF-v1.6",
                        "session_id": "s-1",
                        "agent": {"name": "dyworker", "version": "0.4.1"},
                        "steps": [{"step_id": 1, "source": "user", "message": "hi"}],
                        "final_metrics": {
                            "total_prompt_tokens": 1000,
                            "total_completion_tokens": 200,
                            "total_cached_tokens": 700,
                            "total_steps": 1,
                        },
                    }
                ),
                encoding="utf-8",
            )
            ctx = dyworker_agent.AgentContext()
            dyworker_agent.populate_context_from_outputs(ctx, logs_dir=logs_dir, return_code=0)
            self.assertEqual(ctx.n_input_tokens, 1000)
            self.assertEqual(ctx.n_output_tokens, 200)
            self.assertEqual(ctx.n_cache_tokens, 700)
            self.assertEqual(ctx.metadata["exit_code"], 0)
            self.assertEqual(ctx.metadata["cacheHitRate"], 0.7)

    def test_compare_report_aggregation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for idx, (agent, reward, prompt, cache, comp, exc) in enumerate(
                [
                    ("dyworker", 1.0, 1000, 800, 100, None),
                    ("dyworker", 0.0, 2000, 1000, 200, None),
                    ("pi", 1.0, 1500, 900, 150, None),
                    ("pi", 0.0, 500, 0, 50, "AgentTimeoutError"),
                ]
            ):
                tdir = root / f"job-{agent}" / f"task-{idx}"
                (tdir / "agent").mkdir(parents=True)
                (tdir / "result.json").write_text(
                    json.dumps(
                        {
                            "task_name": f"task-{idx}",
                            "started_at": "2026-12-07T08:00:00Z",
                            "finished_at": "2026-12-07T08:00:10Z",
                            "agent_info": {"name": agent, "model_info": {"name": "deepseek-chat"}},
                            "agent_result": {
                                "n_input_tokens": prompt,
                                "n_cache_tokens": cache,
                                "n_output_tokens": comp,
                            },
                            "verifier_result": {"rewards": {"reward": reward}},
                            "exception_info": {"exception_type": exc} if exc else None,
                        }
                    ),
                    encoding="utf-8",
                )
                (tdir / "agent" / "trajectory.json").write_text(
                    json.dumps({"steps": [{"step_id": 1}, {"step_id": 2}]}),
                    encoding="utf-8",
                )

            records = compare_report.collect_trials([root / "job-dyworker", root / "job-pi"])
            self.assertEqual(len(records), 4)
            rows = compare_report.summarize_by_agent(
                records,
                pricing={"input_per_1m": 1.0, "cached_input_per_1m": 0.1, "output_per_1m": 2.0},
            )
            by_name = {r["agent"]: r for r in rows}
            self.assertEqual(by_name["dyworker"]["passed"], 1)
            self.assertEqual(by_name["dyworker"]["total"], 2)
            self.assertAlmostEqual(by_name["dyworker"]["cache_hit_rate"], 0.6)
            self.assertEqual(by_name["pi"]["failure_breakdown"], {"timeout": 1})
            md = compare_report.render_markdown_table(rows)
            self.assertIn("| dyworker | 50.0% |", md)

    def test_discover_tarball_prefers_packages_cli(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pkg_cli = root / "packages" / "cli"
            pkg_cli.mkdir(parents=True)
            old_root = root / "dyworker-cli-0.4.0.tgz"
            new_pkg = pkg_cli / "dyworker-cli-0.4.1.tgz"
            old_root.write_bytes(b"old")
            new_pkg.write_bytes(b"new")
            self.assertEqual(dyworker_agent.discover_cli_tarball(root), new_pkg)

    def test_atif_failure_diagnostics_and_prompt_tax(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Case 1: false_completion (normally exited, verifier failed)
            t1 = root / "job" / "task-fc"
            (t1 / "agent").mkdir(parents=True)
            (t1 / "result.json").write_text(
                json.dumps(
                    {
                        "task_name": "task-fc",
                        "agent_info": {"name": "dyworker", "model_info": {"name": "deepseek-chat"}},
                        "agent_result": {"n_input_tokens": 1800, "n_output_tokens": 200, "n_cache_tokens": 900},
                        "verifier_result": {"rewards": {"reward": 0.0}},
                    }
                ),
                encoding="utf-8",
            )
            (t1 / "agent" / "trajectory.json").write_text(
                json.dumps(
                    {
                        "steps": [
                            {"step_id": 1, "source": "user", "message": "go"},
                            {
                                "step_id": 2,
                                "source": "agent",
                                "message": "ok",
                                "metrics": {"prompt_tokens": 1100, "completion_tokens": 50},
                            },
                        ],
                        "final_metrics": {"extra": {"status": "done"}},
                    }
                ),
                encoding="utf-8",
            )

            # Case 2: tool_error_loop (3 consecutive errors on same tool)
            t2 = root / "job" / "task-loop"
            (t2 / "agent").mkdir(parents=True)
            (t2 / "result.json").write_text(
                json.dumps(
                    {
                        "task_name": "task-loop",
                        "agent_info": {"name": "dyworker", "model_info": {"name": "deepseek-chat"}},
                        "agent_result": {"n_input_tokens": 2500, "n_output_tokens": 300, "n_cache_tokens": 500},
                        "verifier_result": {"rewards": {"reward": 0.0}},
                    }
                ),
                encoding="utf-8",
            )
            loop_steps = [{"step_id": 1, "source": "user", "message": "go"}]
            for i in range(3):
                loop_steps.append(
                    {
                        "step_id": i + 2,
                        "source": "agent",
                        "message": "",
                        "tool_calls": [{"tool_call_id": f"c{i}", "function_name": "run_command", "arguments": {}}],
                        "observation": {"results": [{"source_call_id": f"c{i}", "content": "Error: exit 1"}]},
                        "metrics": {"prompt_tokens": 900 if i == 0 else 1000, "completion_tokens": 20},
                    }
                )
            (t2 / "agent" / "trajectory.json").write_text(
                json.dumps({"steps": loop_steps, "final_metrics": {"extra": {"status": "done"}}}),
                encoding="utf-8",
            )

            records = compare_report.collect_trials([root / "job"])
            rows = compare_report.summarize_by_agent(records)
            self.assertEqual(len(rows), 1)
            row = rows[0]
            self.assertEqual(row["median_first_prompt_tokens"], 1000)
            self.assertEqual(row["false_completion_count"], 1)
            self.assertEqual(row["failure_breakdown"], {"false_completion": 1, "tool_error_loop": 1})
            diag = compare_report.render_failure_diagnostics(records)
            self.assertIn("false_completion", diag)
            self.assertIn("tool_error_loop", diag)

    def test_run_matrix_dry_run_and_command_builder(self) -> None:
        cmd = run_matrix.build_harbor_command(
            harness="dyworker",
            dataset="terminal-bench@2.0",
            model="openai/deepseek-chat",
            n_tasks=20,
            n_concurrent=4,
            jobs_dir=Path("/tmp/jobs/dyw"),
        )
        self.assertIn("--agent-import-path", cmd)
        self.assertIn("benchmarks.harbor.dyworker_agent:DyworkerAgent", cmd)
        rc = run_matrix.main(
            [
                "--dry-run",
                "--preset",
                "glm",
                "--harnesses",
                "dyworker,dsh,pi,opencode,claude-code,codex",
                "--model",
                "openai/glm-5.4",
                "--tasks",
                "fix-git,openssl-selfsigned-cert",
            ]
        )
        self.assertEqual(rc, 0)

    def test_dsh_agent_patch_command_and_atif_parsing(self) -> None:
        env = dsh_agent.resolve_dsh_model_env(
            "openai/glm-5.4",
            {"GLM_API_KEY": "sk-glm-secret"},
        )
        self.assertEqual(env["DSH_MODEL"], "glm-5.4")
        self.assertEqual(env["DSH_BASE_URL"], "https://open.bigmodel.cn/api/coding/paas/v4")
        self.assertEqual(env["GLM_API_KEY"], "sk-glm-secret")

        patch = dsh_agent.build_dsh_patch_yaml(
            model_id="glm-5.4",
            base_url="https://open.bigmodel.cn/api/coding/paas/v4",
        )
        self.assertNotIn("sk-glm-secret", patch)
        self.assertIn("apiKeyEnv: GLM_API_KEY", patch)
        self.assertIn("defaultPreset: danger-full-access", patch)
        self.assertIn("supportsDeveloperRole: false", patch)

        cmd = dsh_agent.build_dsh_exec_command(
            events_jsonl_path="/logs/agent/dsh-events.jsonl",
            stderr_log_path="/logs/agent/dsh-stderr.log",
        )
        self.assertIn("dsh --profile headless --patch", cmd)
        self.assertIn("--permission-mode danger-full-access", cmd)
        self.assertIn("--approval-policy never", cmd)

        with tempfile.TemporaryDirectory() as tmp:
            trial_dir = Path(tmp)
            logs_dir = trial_dir / "agent"
            logs_dir.mkdir(parents=True)
            events = [
                {"type": "session", "sessionId": "s-dsh-1", "cwd": "/app"},
                {"type": "status", "phase": "turn_start", "turn": 1},
                {"type": "tool_call", "callId": "tc1", "tool": "bash", "input": {"command": "ls"}},
                {"type": "tool_result", "callId": "tc1", "status": "completed", "result": "ok"},
                {
                    "type": "status",
                    "phase": "step_end",
                    "turn": 1,
                    "step": 1,
                    "usage": {"inputTokens": 1200, "outputTokens": 80, "totalTokens": 1280},
                },
                {
                    "type": "status",
                    "phase": "step_end",
                    "turn": 1,
                    "step": 2,
                    "usage": {
                        "inputTokens": 500,
                        "outputTokens": 120,
                        "cacheReadTokens": 1000,
                        "totalTokens": 1620,
                    },
                },
                {"type": "final", "sessionId": "s-dsh-1", "reason": {"kind": "completed"}, "text": "Fixed."},
            ]
            (logs_dir / "dsh-events.jsonl").write_text(
                "\n".join(json.dumps(e) for e in events) + "\n",
                encoding="utf-8",
            )
            ctx = dsh_agent.AgentContext()
            dsh_agent.populate_dsh_context(ctx, logs_dir=logs_dir, model_name="glm-5.4", return_code=0)
            self.assertEqual(ctx.n_input_tokens, 2700)
            self.assertEqual(ctx.n_output_tokens, 200)
            self.assertEqual(ctx.n_cache_tokens, 1000)
            self.assertEqual(ctx.metadata["final_status"], "done")

            records = compare_report._load_trajectory_stats(trial_dir)
            self.assertEqual(records["first_prompt_tokens"], 1200)
            self.assertEqual(records["prompt_tokens"], 2700)

    def test_compare_report_agent_execution_duration_and_model_usage(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            tdir = root / "job-fast" / "task-0"
            tdir.mkdir(parents=True)
            (tdir / "result.json").write_text(
                json.dumps(
                    {
                        "task_name": "task-0",
                        "started_at": "2026-12-07T08:00:00Z",
                        "finished_at": "2026-12-07T08:10:00Z",
                        "agent_execution": {
                            "started_at": "2026-12-07T08:05:00Z",
                            "finished_at": "2026-12-07T08:05:45Z",
                        },
                        "agent_info": {"name": "codex", "model_info": {"name": "glm-5.4"}},
                        "agent_result": {
                            "model_usage": {
                                "glm-5.4": {
                                    "n_input_tokens": 5000,
                                    "n_cache_tokens": 3000,
                                    "n_output_tokens": 400,
                                }
                            }
                        },
                        "verifier_result": {"rewards": {"reward": 1.0}},
                    }
                ),
                encoding="utf-8",
            )
            records = compare_report.collect_trials([root / "job-fast"])
            self.assertEqual(len(records), 1)
            self.assertEqual(records[0]["duration_sec"], 45.0)
            self.assertEqual(records[0]["prompt_tokens"], 5000)
            self.assertEqual(records[0]["cached_tokens"], 3000)
            self.assertEqual(records[0]["completion_tokens"], 400)

    def test_glm_harness_plan_endpoints(self) -> None:
        m_cc, args_cc, _env_cc = run_matrix.resolve_glm_harness_plan(
            harness="claude-code",
            model="openai/glm-5.4",
            host_env={"GLM_API_KEY": "sk-secret"},
        )
        self.assertEqual(m_cc, "anthropic/glm-5.4")
        self.assertIn("https://open.bigmodel.cn/api/anthropic", args_cc)
        self.assertIn("anthropic_messages", args_cc)

        m_cx, args_cx, _env_cx = run_matrix.resolve_glm_harness_plan(
            harness="codex",
            model="openai/glm-5.4",
            host_env={"GLM_API_KEY": "sk-secret"},
        )
        self.assertEqual(m_cx, "openai/glm-5.4")
        self.assertIn("https://open.bigmodel.cn/api/v1", args_cx)
        self.assertIn("openai_responses", args_cx)

        m_oc, args_oc, _env_oc = run_matrix.resolve_glm_harness_plan(
            harness="opencode",
            model="openai/glm-5.4",
            host_env={"GLM_API_KEY": "sk-secret"},
        )
        self.assertEqual(m_oc, "anthropic/glm-5.4")
        self.assertIn("https://open.bigmodel.cn/api/anthropic/v1", args_oc)
        self.assertIn("anthropic_messages", args_oc)

    def test_opencode_watchdog_command(self) -> None:
        cmd = fast_builtin_agents.build_opencode_watchdog_command(
            execution_model_name="anthropic/glm-5.4",
            resume_flag="",
            cli_flags_arg="",
            instruction_path="/tmp/inst.txt",
            output_path="/logs/agent/opencode.txt",
        )
        self.assertIn("python3 -u -c", cmd)
        self.assertIn("/logs/agent/opencode.txt", cmd)
        self.assertIn("--model=anthropic/glm-5.4", cmd)
        self.assertIn("curl", fast_builtin_agents._PKG_BIN_MAP)
        self.assertEqual(fast_builtin_agents._PKG_BIN_MAP["ripgrep"], "rg")

    def test_try_install_prebuilt_bundle_includes_offline_uv_and_apt_timeout(self) -> None:
        import asyncio
        import os

        with tempfile.TemporaryDirectory() as tmp:
            bdir = Path(tmp)
            (bdir / "node22-linux-x64.tar.gz").write_bytes(b"node")
            (bdir / "dyworker-linux-x64.tar.gz").write_bytes(b"dyw")
            (bdir / "uv-linux-x64.tar.gz").write_bytes(b"uv")

            uploaded: list[tuple[Path, str]] = []
            commands: list[str] = []

            class _Env:
                async def upload_file(self, src: Path, dst: str) -> None:
                    uploaded.append((Path(src), dst))

            class _Res:
                def __init__(self, stdout: str = "") -> None:
                    self.stdout = stdout

            class _Agent:
                async def exec_as_agent(self, env: Any, command: str) -> _Res:
                    commands.append(command)
                    return _Res("OK")

                async def exec_as_root(self, env: Any, command: str) -> _Res:
                    commands.append(command)
                    return _Res("")

            old_dir = os.environ.get("HARBOR_AGENT_BUNDLES_DIR")
            os.environ["HARBOR_AGENT_BUNDLES_DIR"] = str(bdir)
            try:
                ok = asyncio.run(
                    fast_builtin_agents.try_install_prebuilt_bundle(
                        _Agent(),
                        _Env(),
                        "dyworker",
                        need_node=True,
                        verify_cmd="dyw --version",
                    )
                )
            finally:
                if old_dir is None:
                    os.environ.pop("HARBOR_AGENT_BUNDLES_DIR", None)
                else:
                    os.environ["HARBOR_AGENT_BUNDLES_DIR"] = old_dir

            self.assertTrue(ok)
            self.assertIn("/tmp/harbor-uv.tar.gz", [dst for _src, dst in uploaded])
            joined = "\n".join(commands)
            self.assertIn("/root/.local/bin/env", joined)
            self.assertIn("/etc/uv/uv.toml", joined)
            self.assertIn("99harbor-fast", joined)


if __name__ == "__main__":
    unittest.main()
