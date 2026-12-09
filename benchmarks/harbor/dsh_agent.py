"""Harbor BaseInstalledAgent adapter for DeepSeek Harness official CLI (`@deepseek-ai/dsh`).

Usage with Harbor CLI (`--agent-import-path`):
    harbor run \
      --dataset terminal-bench@2.0 \
      --agent-import-path benchmarks.harbor.dsh_agent:DshAgent \
      --model openai/glm-5.4 \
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


_DEFAULT_DSH_VERSION = "0.2.2-rc.5"
_REMOTE_DSH_HOME = "/tmp/dsh-bench-home"
_REMOTE_PATCH_PATH = f"{_REMOTE_DSH_HOME}/bench.patch.yml"
_REMOTE_TASK_PATH = f"{_REMOTE_DSH_HOME}/task.txt"
_EVENTS_JSONL_FILENAME = "dsh-events.jsonl"
_STDERR_LOG_FILENAME = "dsh-stderr.log"
_TRAJECTORY_FILENAME = "trajectory.json"
_API_KEY_ENV_VAR = "GLM_API_KEY"
_DEFAULT_GLM_BASE_URL = "https://open.bigmodel.cn/api/coding/paas/v4"


def resolve_dsh_model_env(
    model_name: str | None,
    base_env: dict[str, str] | None = None,
    *,
    base_url: str | None = None,
    reasoning_effort: str | None = None,
) -> dict[str, str]:
    """Resolve model id, endpoint URL, API format and key env for official `dsh` CLI."""
    source = dict(base_env or {})
    env: dict[str, str] = {}

    explicit_model = source.get("DSH_MODEL")
    if explicit_model:
        model_id = explicit_model
    elif model_name:
        if "/" in model_name:
            _provider, _, bare_model = model_name.partition("/")
            model_id = bare_model or model_name
        else:
            model_id = model_name
    else:
        model_id = ""

    if model_id:
        env["DSH_MODEL"] = model_id

    resolved_url = (
        base_url
        or source.get("DSH_BASE_URL")
        or source.get("OPENAI_BASE_URL")
        or _DEFAULT_GLM_BASE_URL
    )
    env["DSH_BASE_URL"] = resolved_url

    api_format = source.get("DSH_API_FORMAT") or "openai-completions"
    env["DSH_API_FORMAT"] = api_format

    api_key = (
        source.get("DSH_API_KEY")
        or source.get(_API_KEY_ENV_VAR)
        or source.get("OPENAI_API_KEY")
    )
    if api_key:
        env[_API_KEY_ENV_VAR] = api_key

    effort = reasoning_effort or source.get("DSH_REASONING_EFFORT")
    if effort:
        env["DSH_REASONING_EFFORT"] = effort

    return env


def build_dsh_patch_yaml(
    *,
    model_id: str,
    base_url: str,
    api_format: str = "openai-completions",
    api_key_env: str = _API_KEY_ENV_VAR,
    provider_id: str = "bench-provider",
    context_window: int = 200000,
    max_tokens: int = 16384,
) -> str:
    """Build Cordis patch YAML for `dsh --profile headless` without embedding secrets."""
    compat_block = ""
    if api_format == "openai-completions":
        compat_block = (
            "        compat:\n"
            "          supportsDeveloperRole: false\n"
            "          maxTokensField: max_tokens\n"
        )

    lines = [
        "- id: llm-pi-ai",
        "  config:",
        "    providers:",
        f"      {provider_id}:",
        f"        apiKeyEnv: {api_key_env}",
        f"        api: {api_format}",
        f"        baseURL: {json.dumps(base_url)}",
        f"        defaultContextWindow: {context_window}",
    ]
    if compat_block:
        lines.append(compat_block.rstrip("\n"))
    lines.extend(
        [
            "        models:",
            f"          - id: {json.dumps(model_id)}",
            f"            contextWindow: {context_window}",
            f"            maxTokens: {max_tokens}",
            "- id: agent-default-model",
            "  config:",
            f"    provider: {provider_id}",
            f"    model: {json.dumps(model_id)}",
            "- id: permission",
            "  config:",
            "    defaultPreset: danger-full-access",
            "- id: session-telemetry-otel",
            "  disabled: true",
            "- id: session-log-deepseek",
            "  disabled: true",
            "",
        ]
    )
    return "\n".join(lines)


def build_dsh_exec_command(
    *,
    patch_path: str = _REMOTE_PATCH_PATH,
    task_path: str = _REMOTE_TASK_PATH,
    events_jsonl_path: str,
    stderr_log_path: str,
) -> str:
    """Build deterministic non-interactive `dsh --profile headless` command."""
    parts = [
        "dsh",
        "--profile",
        "headless",
        "--patch",
        patch_path,
        "--json",
        "--permission-mode",
        "danger-full-access",
        "--approval-policy",
        "never",
        "-",
    ]
    cmd = " ".join(shlex.quote(p) for p in parts)
    nvm_preamble = (
        'if ! command -v dsh >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then '
        '. "$HOME/.nvm/nvm.sh"; fi'
    )
    return (
        f"{nvm_preamble}; "
        f"{cmd} < {shlex.quote(task_path)} "
        f"> {shlex.quote(events_jsonl_path)} "
        f"2> {shlex.quote(stderr_log_path)}"
    )


def _int_or_zero(value: Any) -> int:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return max(0, int(value))
    return 0


def _usage_prompt_tokens(usage: dict[str, Any]) -> int:
    """Compute total prompt tokens (uncached + cached) from DSH step usage."""
    raw_in = _int_or_zero(usage.get("inputTokens"))
    cache_read = _int_or_zero(usage.get("cacheReadTokens"))
    cache_write = _int_or_zero(usage.get("cacheWriteTokens"))
    out_t = _int_or_zero(usage.get("outputTokens"))
    total_t = _int_or_zero(usage.get("totalTokens"))
    if cache_read > 0 and (total_t == 0 or raw_in + cache_read + cache_write + out_t <= total_t + 16):
        return raw_in + cache_read + cache_write
    return raw_in


def parse_dsh_events_to_trajectory(
    events_path: Path,
    *,
    model_name: str,
) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """Parse `dsh --profile headless --json` events into ATIF-v1.6 trajectory & metrics."""
    if not events_path.is_file():
        return None, {}

    raw_lines = events_path.read_text(encoding="utf-8", errors="replace").splitlines()
    session_id = "dsh-session"
    steps: list[dict[str, Any]] = []

    total_input = 0
    total_output = 0
    total_cached = 0
    total_reasoning = 0
    final_reason: dict[str, Any] | None = None
    top_error: str | None = None

    pending_texts: list[str] = []
    pending_tool_calls: list[dict[str, Any]] = []
    pending_results: list[dict[str, Any]] = []

    def flush_agent_step(usage: dict[str, Any] | None = None) -> None:
        nonlocal pending_texts, pending_tool_calls, pending_results
        if not (pending_texts or pending_tool_calls or pending_results or usage):
            return
        step: dict[str, Any] = {
            "step_id": len(steps) + 1,
            "source": "agent",
            "message": "\n".join(t for t in pending_texts if t).strip(),
        }
        if pending_tool_calls:
            step["tool_calls"] = pending_tool_calls
        if pending_results:
            step["observation"] = {"results": pending_results}
        if isinstance(usage, dict):
            prompt_t = _usage_prompt_tokens(usage)
            comp_t = _int_or_zero(usage.get("outputTokens"))
            cache_t = _int_or_zero(usage.get("cacheReadTokens"))
            step["metrics"] = {
                "prompt_tokens": prompt_t,
                "completion_tokens": comp_t,
                "cached_tokens": cache_t,
            }
        steps.append(step)
        pending_texts = []
        pending_tool_calls = []
        pending_results = []

    for line in raw_lines:
        stripped = line.strip()
        if not stripped:
            continue
        try:
            ev = json.loads(stripped)
        except json.JSONDecodeError:
            continue
        if not isinstance(ev, dict):
            continue

        ev_type = ev.get("type")
        if ev_type == "session":
            if isinstance(ev.get("sessionId"), str) and ev["sessionId"]:
                session_id = ev["sessionId"]
        elif ev_type == "text":
            txt = ev.get("text")
            if isinstance(txt, str) and txt:
                pending_texts.append(txt)
        elif ev_type == "tool_call":
            call_id = str(ev.get("callId") or f"call-{len(pending_tool_calls) + 1}")
            tool_name = str(ev.get("tool") or "unknown")
            tool_input = ev.get("input")
            args = tool_input if isinstance(tool_input, dict) else {"raw": tool_input}
            pending_tool_calls.append(
                {
                    "tool_call_id": call_id,
                    "function_name": tool_name,
                    "arguments": args,
                }
            )
        elif ev_type == "tool_result":
            call_id = str(ev.get("callId") or "")
            status = str(ev.get("status") or "")
            res_text = ev.get("result")
            if res_text is None:
                res_text = ""
            res_obj: dict[str, Any] = {
                "source_call_id": call_id,
                "content": str(res_text),
            }
            if status == "error" or ev.get("error") is not None:
                res_obj["extra"] = {"is_error": True, "error": ev.get("error")}
            pending_results.append(res_obj)
        elif ev_type == "status":
            phase = ev.get("phase")
            if phase == "step_end":
                usage = ev.get("usage")
                if isinstance(usage, dict):
                    total_input += _usage_prompt_tokens(usage)
                    total_output += _int_or_zero(usage.get("outputTokens"))
                    total_cached += _int_or_zero(usage.get("cacheReadTokens"))
                    total_reasoning += _int_or_zero(usage.get("reasoningTokens"))
                    flush_agent_step(usage)
                else:
                    flush_agent_step(None)
        elif ev_type == "final":
            flush_agent_step(None)
            if isinstance(ev.get("reason"), dict):
                final_reason = ev["reason"]
            final_text = ev.get("text")
            if isinstance(final_text, str) and final_text and (not steps or steps[-1].get("message") != final_text):
                steps.append(
                    {
                        "step_id": len(steps) + 1,
                        "source": "agent",
                        "message": final_text,
                    }
                )
        elif ev_type == "error":
            if isinstance(ev.get("message"), str):
                top_error = ev["message"]

    flush_agent_step(None)

    reason_kind = str(final_reason.get("kind") or "") if final_reason else ""
    final_status = "done"
    if top_error or reason_kind == "error":
        final_status = "error"
    elif reason_kind == "aborted":
        final_status = "aborted"

    summary = {
        "n_input_tokens": total_input,
        "n_output_tokens": total_output,
        "n_cache_tokens": total_cached,
        "reasoning_tokens": total_reasoning,
        "final_status": final_status,
        "error": top_error or (final_reason.get("error") if final_reason else None),
        "session_id": session_id,
    }

    traj = {
        "schema_version": "ATIF-v1.6",
        "session_id": session_id,
        "agent": {
            "name": "dsh",
            "version": _DEFAULT_DSH_VERSION,
            "model_name": model_name,
        },
        "steps": steps,
        "final_metrics": {
            "total_prompt_tokens": total_input,
            "total_completion_tokens": total_output,
            "total_cached_tokens": total_cached,
            "total_steps": len(steps),
            "extra": {
                "status": final_status,
                "reasoning_tokens": total_reasoning,
                "error": summary["error"],
            },
        },
    }
    return traj, summary


def populate_dsh_context(
    context: AgentContext,
    *,
    logs_dir: Path,
    model_name: str,
    return_code: int | None = None,
) -> None:
    """Populate Harbor AgentContext and write ATIF trajectory.json from `dsh-events.jsonl`."""
    events_path = logs_dir / _EVENTS_JSONL_FILENAME
    traj, summary = parse_dsh_events_to_trajectory(events_path, model_name=model_name)

    if traj is not None:
        (logs_dir / _TRAJECTORY_FILENAME).write_text(
            json.dumps(traj, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

    metadata: dict[str, Any] = dict(context.metadata or {})
    if return_code is not None:
        metadata["exit_code"] = return_code
    if summary:
        if context.n_input_tokens is None:
            context.n_input_tokens = summary.get("n_input_tokens")
        if context.n_output_tokens is None:
            context.n_output_tokens = summary.get("n_output_tokens")
        if context.n_cache_tokens is None:
            context.n_cache_tokens = summary.get("n_cache_tokens")
        for key in ("reasoning_tokens", "final_status", "error", "session_id"):
            if summary.get(key) is not None:
                metadata[key] = summary[key]

    context.metadata = metadata or None


class DshAgent(BaseInstalledAgent):
    """Harbor adapter for DeepSeek Harness official CLI (`@deepseek-ai/dsh`)."""

    capabilities: ClassVar[AgentCapabilities] = AgentCapabilities(
        base_url=True,
        atif=True,
        reasoning_effort=False,
    )

    def __init__(
        self,
        logs_dir: Path,
        model_name: str | None = None,
        extra_env: dict[str, str] | None = None,
        version: str | None = None,
        *,
        base_url: str | None = None,
        package_spec: str | None = None,
        reasoning_effort: str | None = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(
            logs_dir=logs_dir,
            model_name=model_name,
            extra_env=extra_env,
            version=version,
            **kwargs,
        )
        self._package_spec = package_spec or os.environ.get("DSH_CLI_PACKAGE") or "@deepseek-ai/dsh"
        self._base_url_override = base_url
        self._reasoning_effort = reasoning_effort
        self._last_return_code: int | None = None
        self._resolved_model_id: str = ""

    @staticmethod
    def name() -> str:
        return "dsh"

    def get_version_command(self) -> str | None:
        return '. "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true; dsh --version'

    def parse_version(self, stdout: str) -> str:
        lines = [line.strip() for line in stdout.splitlines() if line.strip()]
        return lines[-1] if lines else "unknown"

    async def install(self, environment: BaseEnvironment) -> None:
        if (
            not self._version
            and await try_install_prebuilt_bundle(
                self,
                environment,
                "dsh",
                need_node=True,
                verify_cmd='. "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true; dsh --version',
            )
        ):
            await fast_ensure_system_dependencies(self, environment, ("python3",))
            return

        await fast_ensure_system_dependencies(self, environment, ("curl", "git", "python3"))

        version = self._version or os.environ.get("DSH_CLI_VERSION") or _DEFAULT_DSH_VERSION
        install_spec = f"{self._package_spec}@{version}"

        ensure_node_and_install = (
            "set -euo pipefail; "
            'NODE_MAJOR="$(node -p "process.versions.node.split(\'.\')[0]" 2>/dev/null || echo 0)"; '
            'if [ "$NODE_MAJOR" -lt 22 ]; then '
            f"{nvm_node_install_snippet(22)}; "
            "fi; "
            f"npm install -g --no-audit --no-fund {shlex.quote(install_spec)} && "
            "dsh --version"
        )
        await self.exec_as_agent(environment, command=ensure_node_and_install)

    @with_prompt_template
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        host_and_extra = {**os.environ, **getattr(self, "_extra_env", {})}
        resolved = resolve_dsh_model_env(
            self.model_name,
            host_and_extra,
            base_url=self._base_url_override,
            reasoning_effort=self._reasoning_effort,
        )

        model_id = resolved.get("DSH_MODEL")
        if not model_id:
            raise ValueError("DshAgent requires a model name (via --model or DSH_MODEL)")
        if _API_KEY_ENV_VAR not in resolved:
            raise ValueError("DshAgent requires an API key (GLM_API_KEY / DSH_API_KEY / OPENAI_API_KEY)")

        env_logs = self.environment_logs_dir.as_posix()
        env: dict[str, str] = {
            "DSH_HOME": _REMOTE_DSH_HOME,
            "DSH_PERMISSION_MODE": "danger-full-access",
            "DSH_TELEMETRY_MODE": "OFF",
            "NO_COLOR": "1",
            _API_KEY_ENV_VAR: resolved[_API_KEY_ENV_VAR],
        }

        patch_yaml = build_dsh_patch_yaml(
            model_id=model_id,
            base_url=resolved["DSH_BASE_URL"],
            api_format=resolved.get("DSH_API_FORMAT", "openai-completions"),
            api_key_env=_API_KEY_ENV_VAR,
        )

        await self.exec_as_agent(
            environment,
            command=f"mkdir -p {shlex.quote(_REMOTE_DSH_HOME)} {shlex.quote(env_logs)}",
            env=env,
        )

        local_patch = self.logs_dir / "dsh-bench.patch.yml"
        local_patch.write_text(patch_yaml, encoding="utf-8")
        await environment.upload_file(local_patch, _REMOTE_PATCH_PATH)

        local_task = self.logs_dir / "dsh-task.txt"
        local_task.write_text(instruction, encoding="utf-8")
        await environment.upload_file(local_task, _REMOTE_TASK_PATH)

        remote_events = f"{env_logs}/{_EVENTS_JSONL_FILENAME}"
        remote_stderr = f"{env_logs}/{_STDERR_LOG_FILENAME}"

        cmd = build_dsh_exec_command(
            patch_path=_REMOTE_PATCH_PATH,
            task_path=_REMOTE_TASK_PATH,
            events_jsonl_path=remote_events,
            stderr_log_path=remote_stderr,
        )
        self._resolved_model_id = model_id
        result = await self.exec_as_agent(environment, command=cmd, env=env)
        self._last_return_code = getattr(result, "return_code", None)

    def populate_context_post_run(self, context: AgentContext) -> None:
        populate_dsh_context(
            context,
            logs_dir=self.logs_dir,
            model_name=self._resolved_model_id or (self.model_name or ""),
            return_code=self._last_return_code,
        )
