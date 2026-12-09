"""Harbor BaseInstalledAgent adapter for DYWorker CLI (`dyw`).

Usage with Harbor CLI (`--agent-import-path`):
    harbor run \
      --dataset terminal-bench@2.0 \
      --agent-import-path benchmarks.harbor.dyworker_agent:DyworkerAgent \
      --model openai/deepseek-chat \
      -n 4
"""

from __future__ import annotations

import json
import os
import shlex
from pathlib import Path
from typing import Any, ClassVar

try:
    from harbor.agents.capabilities import AgentCapabilities
    from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
    from harbor.agents.installed.node_install import nvm_node_install_snippet
    from harbor.environments.base import BaseEnvironment
    from harbor.models.agent.context import AgentContext

    HAS_HARBOR = True
except ImportError:  # 允许在未安装 harbor 的纯 Python 环境中导入并跑离线测试
    HAS_HARBOR = False

    class AgentCapabilities:  # type: ignore[no-redef]
        def __init__(self, **kwargs: Any) -> None:
            for k, v in kwargs.items():
                setattr(self, k, v)

    class AgentContext:  # type: ignore[no-redef]
        def __init__(self, **kwargs: Any) -> None:
            self.n_input_tokens = kwargs.get("n_input_tokens")
            self.n_cache_tokens = kwargs.get("n_cache_tokens")
            self.n_output_tokens = kwargs.get("n_output_tokens")
            self.cost_usd = kwargs.get("cost_usd")
            self.model_usage = kwargs.get("model_usage")
            self.metadata = kwargs.get("metadata")

    class BaseEnvironment:  # type: ignore[no-redef]
        pass

    class BaseInstalledAgent:  # type: ignore[no-redef]
        capabilities = AgentCapabilities()

        def __init__(
            self,
            logs_dir: Path,
            model_name: str | None = None,
            extra_env: dict[str, str] | None = None,
            version: str | None = None,
            **kwargs: Any,
        ) -> None:
            self.logs_dir = Path(logs_dir)
            self.model_name = model_name
            self._extra_env = dict(extra_env or {})
            self._version = version
            self.environment_logs_dir = Path("/logs/agent")

    def with_prompt_template(fn: Any) -> Any:
        return fn

    def nvm_node_install_snippet(node_major: int = 22) -> str:
        return f"nvm install {node_major}"


try:
    from benchmarks.harbor.fast_builtin_agents import (
        fast_ensure_system_dependencies,
        try_install_prebuilt_bundle,
    )
except ImportError:
    from fast_builtin_agents import (
        fast_ensure_system_dependencies,
        try_install_prebuilt_bundle,
    )


_REPO_ROOT = Path(__file__).resolve().parents[2]
_REMOTE_TARBALL_PATH = "/tmp/dyworker-cli.tgz"
_REMOTE_DYW_HOME = "/tmp/dyworker-bench-home"
_OUTPUT_JSON_FILENAME = "dyworker-run.json"
_STDERR_LOG_FILENAME = "dyworker-stderr.log"
_TRAJECTORY_FILENAME = "trajectory.json"


def resolve_dyworker_model_env(
    model_name: str | None,
    base_env: dict[str, str] | None = None,
    *,
    base_url: str | None = None,
    reasoning_effort: str | None = None,
) -> dict[str, str]:
    """Map Harbor `provider/model` selector & host env vars into DYWorker CLI env."""
    source = dict(base_env or {})
    env: dict[str, str] = {}

    explicit_model = source.get("DYWORKER_MODEL")
    if explicit_model:
        env["DYWORKER_MODEL"] = explicit_model
    elif model_name:
        if "/" in model_name:
            provider, _, bare_model = model_name.partition("/")
            env["DYWORKER_MODEL"] = bare_model or model_name
            if (
                provider == "deepseek"
                and not base_url
                and not source.get("DYWORKER_BASE_URL")
                and not source.get("OPENAI_BASE_URL")
            ):
                env["DYWORKER_BASE_URL"] = "https://api.deepseek.com"
        else:
            env["DYWORKER_MODEL"] = model_name

    api_key = (
        source.get("DYWORKER_API_KEY")
        or source.get("OPENAI_API_KEY")
        or source.get("DEEPSEEK_API_KEY")
    )
    if api_key:
        env["DYWORKER_API_KEY"] = api_key

    resolved_base_url = base_url or source.get("DYWORKER_BASE_URL") or source.get("OPENAI_BASE_URL")
    if resolved_base_url:
        env["DYWORKER_BASE_URL"] = resolved_base_url

    reasoning = reasoning_effort or source.get("DYWORKER_REASONING_EFFORT")
    if reasoning:
        env["DYWORKER_REASONING_EFFORT"] = reasoning

    return env


def discover_cli_tarball(repo_root: Path = _REPO_ROOT) -> Path | None:
    """Locate local @dyworker/cli tarball if built via `npm pack` (prefer packages/cli/)."""
    pkg_candidates = sorted(
        (repo_root / "packages" / "cli").glob("dyworker-cli-*.tgz"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if pkg_candidates:
        return pkg_candidates[0]
    root_candidates = sorted(
        repo_root.glob("dyworker-cli-*.tgz"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    return root_candidates[0] if root_candidates else None


def build_exec_command(
    instruction: str,
    *,
    runtime: str = "native",
    atif_path: str,
    output_json_path: str,
    stderr_log_path: str,
    max_turns: int | None = None,
    reasoning_effort: str | None = None,
) -> str:
    """Build deterministic non-interactive `dyw exec` command for container sandbox."""
    parts = [
        "dyw",
        "exec",
        "--approval",
        "full-access",
        "--no-sensitive-path-guard",
        "--runtime",
        runtime,
        "--output-format",
        "json",
        "--atif-out",
        atif_path,
    ]
    if max_turns is not None and max_turns > 0:
        parts.extend(["--max-turns", str(max_turns)])
    if reasoning_effort:
        parts.extend(["--reasoning-effort", reasoning_effort])
    parts.extend(["--", instruction])

    cmd = " ".join(shlex.quote(p) for p in parts)
    nvm_preamble = (
        'if ! command -v dyw >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then '
        '. "$HOME/.nvm/nvm.sh"; fi'
    )
    return (
        f"{nvm_preamble}; "
        f"{cmd} > {shlex.quote(output_json_path)} 2> {shlex.quote(stderr_log_path)}"
    )


def populate_context_from_outputs(
    context: AgentContext,
    *,
    logs_dir: Path,
    return_code: int | None = None,
) -> None:
    """Populate Harbor AgentContext from ATIF trajectory and/or JSON summary."""
    usage_source: dict[str, Any] = {}
    metadata: dict[str, Any] = dict(context.metadata or {})
    if return_code is not None:
        metadata["exit_code"] = return_code

    run_json_path = logs_dir / _OUTPUT_JSON_FILENAME
    if run_json_path.is_file():
        try:
            payload = json.loads(run_json_path.read_text(encoding="utf-8"))
            if isinstance(payload, dict):
                usage = payload.get("usage")
                if isinstance(usage, dict):
                    usage_source = usage
                for key in ("status", "sessionId", "durationMs", "approvalDenied", "error"):
                    if key in payload and payload[key] is not None:
                        metadata[key] = payload[key]
        except Exception:
            pass

    trajectory_path = logs_dir / _TRAJECTORY_FILENAME
    if trajectory_path.is_file():
        try:
            traj = json.loads(trajectory_path.read_text(encoding="utf-8"))
            final_metrics = traj.get("final_metrics") if isinstance(traj, dict) else None
            if isinstance(final_metrics, dict):
                if context.n_input_tokens is None and "total_prompt_tokens" in final_metrics:
                    context.n_input_tokens = int(final_metrics["total_prompt_tokens"])
                if context.n_output_tokens is None and "total_completion_tokens" in final_metrics:
                    context.n_output_tokens = int(final_metrics["total_completion_tokens"])
                if context.n_cache_tokens is None and "total_cached_tokens" in final_metrics:
                    context.n_cache_tokens = int(final_metrics["total_cached_tokens"])
                extra = final_metrics.get("extra")
                if isinstance(extra, dict):
                    metadata["atif_extra"] = extra
        except Exception:
            pass

    if usage_source:
        if context.n_input_tokens is None and "prompt" in usage_source:
            context.n_input_tokens = int(usage_source["prompt"])
        if context.n_output_tokens is None and "completion" in usage_source:
            context.n_output_tokens = int(usage_source["completion"])
        if context.n_cache_tokens is None and "cacheRead" in usage_source:
            context.n_cache_tokens = int(usage_source["cacheRead"])
        for key in ("cacheWrite", "reasoning", "cacheHitRate", "apiCalls", "estimatedCalls"):
            if key in usage_source:
                metadata[key] = usage_source[key]

    context.metadata = metadata or None


class DyworkerAgent(BaseInstalledAgent):
    """Harbor adapter for DYWorker CLI (native runtime)."""

    RUNTIME: ClassVar[str] = "native"
    capabilities: ClassVar[AgentCapabilities] = AgentCapabilities(
        base_url=True,
        atif=True,
        reasoning_effort=True,
    )

    def __init__(
        self,
        logs_dir: Path,
        model_name: str | None = None,
        extra_env: dict[str, str] | None = None,
        version: str | None = None,
        *,
        runtime: str | None = None,
        tarball_path: str | None = None,
        package_spec: str | None = None,
        max_turns: int | None = None,
        reasoning_effort: str | None = None,
        base_url: str | None = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(
            logs_dir=logs_dir,
            model_name=model_name,
            extra_env=extra_env,
            version=version,
            **kwargs,
        )
        self._runtime = runtime or self.RUNTIME
        self._tarball_path = tarball_path or os.environ.get("DYWORKER_CLI_TARBALL")
        self._package_spec = package_spec or os.environ.get("DYWORKER_CLI_PACKAGE") or "@dyworker/cli"
        self._max_turns = max_turns
        self._reasoning_effort = reasoning_effort
        self._base_url_override = base_url
        self._last_return_code: int | None = None

    @staticmethod
    def name() -> str:
        return "dyworker"

    def get_version_command(self) -> str | None:
        return '. "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true; dyw --version'

    def parse_version(self, stdout: str) -> str:
        lines = [line.strip() for line in stdout.splitlines() if line.strip()]
        return lines[-1] if lines else "unknown"

    async def install(self, environment: BaseEnvironment) -> None:
        tarball = Path(self._tarball_path) if self._tarball_path else discover_cli_tarball()
        if (
            not self._tarball_path
            and not self._version
            and await try_install_prebuilt_bundle(
                self,
                environment,
                "dyworker",
                need_node=True,
                verify_cmd='. "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true; dyw --version',
            )
        ):
            await fast_ensure_system_dependencies(self, environment, ("python3",))
            return

        await fast_ensure_system_dependencies(self, environment, ("curl", "git", "python3"))

        install_target = _REMOTE_TARBALL_PATH if tarball and tarball.is_file() else (
            f"{self._package_spec}@{self._version}" if self._version else self._package_spec
        )
        if tarball and tarball.is_file():
            await environment.upload_file(tarball, _REMOTE_TARBALL_PATH)

        ensure_node_and_install = (
            "set -euo pipefail; "
            'NODE_MAJOR="$(node -p "process.versions.node.split(\'.\')[0]" 2>/dev/null || echo 0)"; '
            'if [ "$NODE_MAJOR" -lt 22 ]; then '
            f"{nvm_node_install_snippet(22)}; "
            "fi; "
            f"npm install -g --no-audit --no-fund --legacy-peer-deps {shlex.quote(install_target)} && "
            "dyw --version"
        )
        await self.exec_as_agent(environment, command=ensure_node_and_install)

    @with_prompt_template
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        env: dict[str, str] = {
            "DYWORKER_HOME": _REMOTE_DYW_HOME,
            "DYWORKER_BENCHMARK_SANDBOX": "1",
            "DYWORKER_APPROVAL_MODE": "full-access",
            "DYWORKER_NO_COLOR": "1",
            "NO_COLOR": "1",
        }

        host_and_extra = {**os.environ, **getattr(self, "_extra_env", {})}
        env.update(
            resolve_dyworker_model_env(
                self.model_name,
                host_and_extra,
                base_url=self._base_url_override,
                reasoning_effort=self._reasoning_effort,
            )
        )

        if not env.get("DYWORKER_MODEL"):
            raise ValueError("DYWorker requires a model name (via --model or DYWORKER_MODEL)")

        env_logs = self.environment_logs_dir.as_posix()
        remote_json = f"{env_logs}/{_OUTPUT_JSON_FILENAME}"
        remote_stderr = f"{env_logs}/{_STDERR_LOG_FILENAME}"
        remote_atif = f"{env_logs}/{_TRAJECTORY_FILENAME}"

        await self.exec_as_agent(
            environment,
            command=f"mkdir -p {shlex.quote(_REMOTE_DYW_HOME)} {shlex.quote(env_logs)}",
            env=env,
        )

        cmd = build_exec_command(
            instruction,
            runtime=self._runtime,
            atif_path=remote_atif,
            output_json_path=remote_json,
            stderr_log_path=remote_stderr,
            max_turns=self._max_turns,
            reasoning_effort=self._reasoning_effort or env.get("DYWORKER_REASONING_EFFORT"),
        )
        result = await self.exec_as_agent(environment, command=cmd, env=env)
        self._last_return_code = getattr(result, "return_code", None)

    def populate_context_post_run(self, context: AgentContext) -> None:
        populate_context_from_outputs(
            context,
            logs_dir=self.logs_dir,
            return_code=self._last_return_code,
        )
