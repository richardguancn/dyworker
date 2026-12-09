"""Thin subclasses of Harbor's built-in agents with fast setup & OpenCode hang guard.

1. Uses prebuilt `linux/amd64` tarballs from `/tmp/harbor-agent-bundles/` when
   present (skipping repeated 4-11 minute `nvm` + `npm install` downloads across
   60 benchmark trials) and falls back cleanly to CN-mirrored online install.
2. Wraps `OpenCode.run()` with an inline stdout watchdog that exits cleanly 3s
   after `step_finish` (`reason` in `stop`/`end_turn`/`length`) if `opencode run`
   leaves background handles open instead of terminating.
"""

from __future__ import annotations

import os
import shlex
import uuid
from pathlib import Path
from typing import Any

try:
    from harbor.agents.installed.claude_code import ClaudeCode
    from harbor.agents.installed.codex import Codex
    from harbor.agents.installed.base import NonZeroAgentExitCodeError, with_prompt_template
    from harbor.agents.installed.node_install import nvm_node_install_snippet
    from harbor.agents.installed.opencode import OpenCode
    from harbor.agents.installed.pi import Pi
    from harbor.environments.base import BaseEnvironment
    from harbor.models.agent.context import AgentContext

    HAS_HARBOR = True
except ImportError:  # 允许在未安装 harbor 的纯 Python 环境中导入跑离线测试
    HAS_HARBOR = False

    class BaseEnvironment:  # type: ignore[no-redef]
        pass

    class AgentContext:  # type: ignore[no-redef]
        pass

    class NonZeroAgentExitCodeError(RuntimeError):  # type: ignore[no-redef]
        pass

    class _StubBuiltinAgent:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            self._version = kwargs.get("version")

    class ClaudeCode(_StubBuiltinAgent):  # type: ignore[no-redef]
        pass

    class Codex(_StubBuiltinAgent):  # type: ignore[no-redef]
        pass

    class OpenCode(_StubBuiltinAgent):  # type: ignore[no-redef]
        pass

    class Pi(_StubBuiltinAgent):  # type: ignore[no-redef]
        pass

    def nvm_node_install_snippet(node_major: int = 22) -> str:
        return f"nvm install {node_major}"

    def with_prompt_template(fn: Any) -> Any:
        return fn


_DEFAULT_NODE_MIRROR = "https://npmmirror.com/mirrors/node"
_DEFAULT_NPM_REGISTRY = "https://registry.npmmirror.com/"
_DEFAULT_BUNDLES_DIR = "/tmp/harbor-agent-bundles"

_PKG_BIN_MAP: dict[str, str] = {
    "curl": "curl",
    "git": "git",
    "python3": "python3",
    "bash": "bash",
    "ripgrep": "rg",
    "procps": "ps",
    "coreutils": "stdbuf",
}

# Inline watchdog to capture opencode JSONL output and prevent post-completion hangs.
_OPENCODE_WATCHDOG_PY = r"""
import json, os, signal, subprocess, sys, threading

log_path = sys.argv[1]
cmd = sys.argv[2:]
proc = subprocess.Popen(
    cmd,
    stdin=sys.stdin,
    stdout=subprocess.PIPE,
    stderr=subprocess.STDOUT,
    text=True,
    encoding="utf-8",
    errors="replace",
    bufsize=1,
    start_new_session=True,
)
stop_timer = None
forced_stop = False
lock = threading.Lock()

def terminate_group():
    global forced_stop
    with lock:
        if proc.poll() is not None:
            return
        forced_stop = True
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        proc.wait(timeout=2.0)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

with open(log_path, "w", encoding="utf-8") as logf:
    assert proc.stdout is not None
    for line in proc.stdout:
        sys.stdout.write(line)
        sys.stdout.flush()
        logf.write(line)
        logf.flush()
        stripped = line.strip()
        if not stripped.startswith("{"):
            continue
        try:
            ev = json.loads(stripped)
        except Exception:
            continue
        if not isinstance(ev, dict):
            continue
        etype = ev.get("type")
        if etype == "step_start":
            with lock:
                if stop_timer is not None:
                    stop_timer.cancel()
                    stop_timer = None
        elif etype == "step_finish":
            reason = (ev.get("part") or {}).get("reason")
            if reason in ("stop", "end_turn", "length"):
                with lock:
                    if stop_timer is not None:
                        stop_timer.cancel()
                    stop_timer = threading.Timer(3.0, terminate_group)
                    stop_timer.daemon = True
                    stop_timer.start()

with lock:
    if stop_timer is not None:
        stop_timer.cancel()
rc = proc.wait()
sys.exit(0 if forced_stop else rc)
""".strip()


def _mirror_env() -> dict[str, str]:
    if os.environ.get("HARBOR_DISABLE_CN_MIRRORS") == "1":
        return {}
    return {
        "NVM_NODEJS_ORG_MIRROR": os.environ.get("NVM_NODEJS_ORG_MIRROR", _DEFAULT_NODE_MIRROR),
        "NPM_CONFIG_REGISTRY": os.environ.get("NPM_CONFIG_REGISTRY", _DEFAULT_NPM_REGISTRY),
    }


def _bundles_dir() -> Path:
    return Path(os.environ.get("HARBOR_AGENT_BUNDLES_DIR", _DEFAULT_BUNDLES_DIR))


async def switch_apt_mirror_to_aliyun(agent: Any, environment: BaseEnvironment) -> None:
    """Switch Debian/Ubuntu APT sources to Aliyun mirror and configure fast timeouts."""
    if os.environ.get("HARBOR_DISABLE_CN_MIRRORS") == "1":
        return
    await agent.exec_as_root(
        environment,
        command=(
            "if command -v apt-get >/dev/null 2>&1; then "
            "for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do "
            'if [ -f "$f" ]; then sed -i -E '
            "'s#https?://(deb|security|httpredir)\\.debian\\.org#http://mirrors.aliyun.com#g; "
            "s#https?://(archive|security)\\.ubuntu\\.com#http://mirrors.aliyun.com#g' "
            '"$f" || true; fi; done; '
            "mkdir -p /etc/apt/apt.conf.d && "
            'printf \'Acquire::Retries "1";\\nAcquire::http::Timeout "15";\\nAcquire::https::Timeout "15";\\n\' '
            "> /etc/apt/apt.conf.d/99harbor-fast || true; "
            "fi"
        ),
    )


async def fast_ensure_system_dependencies(
    agent: Any,
    environment: BaseEnvironment,
    packages: tuple[str, ...],
) -> None:
    """Check if mapped binaries already exist before calling `apt-get` via CN mirror."""
    if not packages:
        return
    checks: list[str] = []
    for pkg in packages:
        binary = _PKG_BIN_MAP.get(pkg)
        if not binary:
            checks = []
            break
        checks.append(f'command -v {shlex.quote(binary)} >/dev/null 2>&1 || echo "MISSING:{pkg}"')

    missing: list[str] = list(packages)
    if checks:
        res = await agent.exec_as_agent(environment, command="; ".join(checks))
        stdout = getattr(res, "stdout", None) or ""
        missing = [
            line.split("MISSING:", 1)[1].strip()
            for line in stdout.splitlines()
            if "MISSING:" in line
        ]
        if not missing:
            return

    await switch_apt_mirror_to_aliyun(agent, environment)
    await agent.ensure_system_dependencies(environment, tuple(missing))


async def try_install_prebuilt_bundle(
    agent: Any,
    environment: BaseEnvironment,
    bundle_name: str,
    *,
    need_node: bool = True,
    verify_cmd: str,
) -> bool:
    """Install a prebuilt linux/amd64 agent tarball if present & compatible."""
    if os.environ.get("HARBOR_DISABLE_PREBUILT_BUNDLES") == "1":
        return False

    bdir = _bundles_dir()
    agent_tar = bdir / f"{bundle_name}-linux-x64.tar.gz"
    node_tar = bdir / "node22-linux-x64.tar.gz"
    if not agent_tar.is_file():
        return False
    if need_node and not node_tar.is_file():
        return False

    compat_res = await agent.exec_as_agent(
        environment,
        command=(
            'ARCH="$(uname -m)"; '
            'if [ "$ARCH" != "x86_64" ] || ldd --version 2>&1 | grep -qi musl || [ -f /etc/alpine-release ]; '
            'then echo "INCOMPATIBLE"; else echo "OK"; fi'
        ),
    )
    if "OK" not in (getattr(compat_res, "stdout", None) or ""):
        return False

    remote_node = "/tmp/harbor-node22.tar.gz"
    remote_agent = f"/tmp/harbor-{bundle_name}.tar.gz"
    extract_parts = []
    if need_node:
        await environment.upload_file(node_tar, remote_node)
        extract_parts.append(
            f"tar -xzf {shlex.quote(remote_node)} -C / && "
            f"rm -f {shlex.quote(remote_node)} && "
            'for b in /opt/harbor-runtime/node/bin/*; do if [ -e "$b" ]; then ln -sf "$b" "/usr/local/bin/$(basename "$b")"; fi; done'
        )
    await environment.upload_file(agent_tar, remote_agent)
    extract_parts.append(
        f"tar -xzf {shlex.quote(remote_agent)} -C / && "
        f"rm -f {shlex.quote(remote_agent)} && "
        f'for b in /opt/harbor-runtime/{bundle_name}/bin/* /opt/harbor-runtime/{bundle_name}/node_modules/.bin/*; do '
        'if [ -e "$b" ]; then ln -sf "$b" "/usr/local/bin/$(basename "$b")"; fi; done'
    )
    uv_tar = bdir / "uv-linux-x64.tar.gz"
    if uv_tar.is_file():
        remote_uv = "/tmp/harbor-uv.tar.gz"
        await environment.upload_file(uv_tar, remote_uv)
        extract_parts.append(
            f"tar -xzf {shlex.quote(remote_uv)} -C / && "
            f"rm -f {shlex.quote(remote_uv)} && "
            "mkdir -p /root/.local/bin && "
            'for b in /opt/harbor-runtime/uv/bin/*; do '
            'if [ -e "$b" ]; then ln -sf "$b" "/usr/local/bin/$(basename "$b")" && ln -sf "$b" "/root/.local/bin/$(basename "$b")"; fi; done && '
            'printf \'export PATH="/root/.local/bin:/usr/local/bin:$PATH"\\n\' > /root/.local/bin/env && '
            "chmod +x /root/.local/bin/env"
        )
        if os.environ.get("HARBOR_DISABLE_CN_MIRRORS") != "1":
            extract_parts.append(
                "mkdir -p /etc/uv && "
                'printf \'[[index]]\\nurl = "https://mirrors.aliyun.com/pypi/simple/"\\ndefault = true\\n\' > /etc/uv/uv.toml'
            )
    await agent.exec_as_root(
        environment,
        command="set -euo pipefail; mkdir -p /usr/local/bin /opt/harbor-runtime; " + " && ".join(extract_parts),
    )
    if need_node:
        await agent.exec_as_agent(
            environment,
            command=(
                'mkdir -p "$HOME/.nvm"; '
                'printf \'export PATH="/opt/harbor-runtime/node/bin:/usr/local/bin:$PATH"\\n\' > "$HOME/.nvm/nvm.sh"'
            ),
        )
    await agent.exec_as_agent(environment, command=verify_cmd)
    await switch_apt_mirror_to_aliyun(agent, environment)
    return True


def build_opencode_watchdog_command(
    *,
    execution_model_name: str,
    resume_flag: str,
    cli_flags_arg: str,
    instruction_path: str,
    output_path: str,
) -> str:
    """Wrap `opencode run --format=json` with a post-stop watchdog to avoid 900s hangs."""
    opencode_cmd = (
        f"opencode --model={shlex.quote(execution_model_name)} run --format=json "
        f"{resume_flag}{cli_flags_arg}--thinking --dangerously-skip-permissions"
    )
    return (
        "[ -f ~/.nvm/nvm.sh ] && . ~/.nvm/nvm.sh; "
        f"python3 -u -c {shlex.quote(_OPENCODE_WATCHDOG_PY)} "
        f"{shlex.quote(output_path)} {opencode_cmd} "
        f"2>&1 <{shlex.quote(instruction_path)}"
    )


class FastPi(Pi):
    """Pi adapter with prebuilt linux/amd64 bundle acceleration."""

    async def install(self, environment: BaseEnvironment) -> None:
        if await try_install_prebuilt_bundle(
            self,
            environment,
            "pi",
            need_node=True,
            verify_cmd='. "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true; pi --version',
        ):
            return
        await super().install(environment)


class FastClaudeCode(ClaudeCode):
    """ClaudeCode adapter skipping heavy Debian `nodejs`/`npm` apt packages."""

    async def install(self, environment: BaseEnvironment) -> None:
        if await self.is_requested_version_installed(environment):
            self.logger.debug("Claude Code is already available at the requested version")
            return

        if await try_install_prebuilt_bundle(
            self,
            environment,
            "claude",
            need_node=False,
            verify_cmd=(
                'mkdir -p "$HOME/.local/bin" && '
                'ln -sf /usr/local/bin/claude "$HOME/.local/bin/claude" && '
                'export PATH="$HOME/.local/bin:$PATH" && '
                "claude --version"
            ),
        ):
            await fast_ensure_system_dependencies(self, environment, ("bash", "procps"))
            return

        await fast_ensure_system_dependencies(self, environment, ("curl", "bash", "procps"))

        await self.exec_as_root(
            environment,
            command=(
                "if command -v apk >/dev/null 2>&1; then"
                " apk add --no-cache libgcc libstdc++; fi"
            ),
        )
        target = self._version or "latest"
        await self.exec_as_agent(
            environment,
            command=(
                "set -euo pipefail; "
                "curl -fsSL https://downloads.claude.ai/claude-code-releases/bootstrap.sh"
                f" | bash -s -- {target} && "
                "echo 'export PATH=\"$HOME/.local/bin:$PATH\"' >> ~/.bashrc && "
                'export PATH="$HOME/.local/bin:$PATH" && '
                "claude --version"
            ),
        )


class FastCodex(Codex):
    """Codex adapter using prebuilt bundle or Node/npm mirrors on glibc distros."""

    async def install(self, environment: BaseEnvironment) -> None:
        if await self.is_requested_version_installed(environment):
            self.logger.debug("Codex is already available at the requested version")
            return

        if await try_install_prebuilt_bundle(
            self,
            environment,
            "codex",
            need_node=True,
            verify_cmd="codex --version",
        ):
            await self.exec_as_root(
                environment,
                command=(
                    'if ! command -v rg >/dev/null 2>&1; then '
                    'RG_BIN="$(find /opt/harbor-runtime/codex -type f -name rg 2>/dev/null | head -n 1)"; '
                    'if [ -n "$RG_BIN" ]; then chmod 755 "$RG_BIN" && ln -sf "$RG_BIN" /usr/local/bin/rg; fi; '
                    'fi'
                ),
            )
            await fast_ensure_system_dependencies(self, environment, ("bash", "ripgrep"))
            return

        await fast_ensure_system_dependencies(self, environment, ("curl", "bash", "ripgrep"))

        await self.exec_as_root(
            environment,
            command=(
                "if ldd --version 2>&1 | grep -qi musl || [ -f /etc/alpine-release ]; then "
                "apk add --no-cache nodejs npm; fi"
            ),
        )
        version_spec = f"@{self._version}" if self._version else "@latest"
        await self.exec_as_agent(
            environment,
            command=(
                "set -euo pipefail; "
                "if ldd --version 2>&1 | grep -qi musl || [ -f /etc/alpine-release ]; then "
                f"npm install -g --no-audit --no-fund @openai/codex{version_spec}; "
                "else "
                f"{nvm_node_install_snippet(22)} && "
                f"npm install -g --no-audit --no-fund @openai/codex{version_spec}; "
                "fi && "
                "codex --version"
            ),
            env=_mirror_env(),
        )
        await self.exec_as_root(
            environment,
            command=(
                "for bin in node codex; do"
                '  BIN_PATH="$(which "$bin" 2>/dev/null || true)";'
                '  if [ -n "$BIN_PATH" ] && [ "$BIN_PATH" != "/usr/local/bin/$bin" ]; then'
                '    ln -sf "$BIN_PATH" "/usr/local/bin/$bin";'
                "  fi;"
                " done"
            ),
        )


class FastOpenCode(OpenCode):
    """OpenCode adapter with prebuilt bundle install and post-stop exit watchdog."""

    async def install(self, environment: BaseEnvironment) -> None:
        await fast_ensure_system_dependencies(self, environment, ("coreutils", "python3"))
        if await self.is_requested_version_installed(environment):
            self.logger.debug("OpenCode is already available at the requested version")
            return

        if await try_install_prebuilt_bundle(
            self,
            environment,
            "opencode",
            need_node=True,
            verify_cmd="opencode --version",
        ):
            return

        await fast_ensure_system_dependencies(self, environment, ("curl", "bash"))
        await self.exec_as_root(
            environment,
            command=(
                "if ldd --version 2>&1 | grep -qi musl || [ -f /etc/alpine-release ]; then "
                "apk add --no-cache nodejs npm; fi"
            ),
        )
        version_spec = f"@{self._version}" if self._version else "@latest"
        await self.exec_as_agent(
            environment,
            command=(
                "set -euo pipefail; "
                "if ldd --version 2>&1 | grep -qi musl || [ -f /etc/alpine-release ]; then "
                "node --version && npm --version; "
                f"else {nvm_node_install_snippet(22)}; fi && "
                f"npm i -g --no-audit --no-fund opencode-ai{version_spec} && "
                "opencode --version"
            ),
            env=_mirror_env(),
        )

    @with_prompt_template
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        self._instruction = instruction

        if not self.model_name:
            raise ValueError("Model name must be in the format provider/model_name")

        env = dict(self.model_connection.env)
        env["OPENCODE_FAKE_VCS"] = "git"
        env["XDG_DATA_HOME"] = (
            self.environment_logs_dir / "opencode" / "xdg-data"
        ).as_posix()
        env["XDG_STATE_HOME"] = (
            self.environment_logs_dir / "opencode" / "xdg-state"
        ).as_posix()

        skills_command = self._build_register_skills_command()
        if skills_command:
            await self.exec_as_agent(environment, command=skills_command, env=env)

        mcp_command = self._build_register_config_command()
        if mcp_command:
            await self.exec_as_agent(environment, command=mcp_command, env=env)

        cli_flags = self.build_cli_flags()
        cli_flags_arg = (cli_flags + " ") if cli_flags else ""
        resume_flag = "--continue " if self._resume else ""
        instruction_path = f"/tmp/opencode-instruction-{uuid.uuid4().hex}.txt"
        await self._upload_config_text(
            environment,
            content=instruction,
            remote_path=instruction_path,
            filename="instruction.txt",
        )

        output_path = (self.environment_logs_dir / self._OUTPUT_FILENAME).as_posix()
        cmd = build_opencode_watchdog_command(
            execution_model_name=self._execution_model_name(),
            resume_flag=resume_flag,
            cli_flags_arg=cli_flags_arg,
            instruction_path=instruction_path,
            output_path=output_path,
        )
        await self.exec_as_agent(environment, command=cmd, env=env)

        if messages := self._error_messages():
            raise NonZeroAgentExitCodeError(
                "OpenCode emitted error event(s): " + "; ".join(messages[:3])
            )
