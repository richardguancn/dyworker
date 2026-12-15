import { CLI_VERSION } from "./version.mts";
import path from "node:path";
import process from "node:process";
import { EXIT_CODES, parseCliArgs, renderHelpText } from "./args.mts";
import {
  runAuditCommand,
  runMcpCommand,
  runMemoryCommand,
  runRulesCommand,
  runSessionsCommand,
  runSkillCommand,
} from "./commands/assets.mts";
import { runAuthCommand } from "./commands/auth.mts";
import { runConfigCommand } from "./commands/config.mts";
import { runDoctorCommand } from "./commands/doctor.mts";
import {
  runCompletionCommand,
  runHooksCommand,
  runPluginCommand,
  runScheduleCommand,
} from "./commands/manage.mts";
import { runMcpServeCommand } from "./commands/mcp-serve.mts";
import { runModelsCommand } from "./commands/models.mts";
import { runServeCommand } from "./commands/serve.mts";
import { runUpgradeCommand } from "./commands/upgrade.mts";
import { isComputerUseEnvEnabled } from "./computer-use.mts";
import { createHeadlessHost } from "./headless-host.mts";
import { resolveUserDataDir } from "./paths.mts";
import { runRepl } from "./repl.mts";
import { executeAgentTurn, readPipedStdin, resolveOrCreateSession } from "./session-runner.mts";

export { CLI_VERSION };

export interface RunCliIo {
  env?: Record<string, string | undefined>;
  cwd?: string;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  fetchImpl?: typeof fetch;
  onApprovalPrompt?: (action: any) => Promise<"y" | "a" | "n">;
}

export async function runCli(argv: string[], io: RunCliIo = {}): Promise<number> {
  const env = io.env || process.env;
  const stdin = io.stdin || process.stdin;
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const parsed = parseCliArgs(argv);

  if (parsed.flags.version) {
    stdout.write(`${CLI_VERSION}\n`);
    return EXIT_CODES.OK;
  }
  if (parsed.flags.help) {
    stdout.write(renderHelpText());
    return EXIT_CODES.OK;
  }
  if (parsed.error) {
    stderr.write(`参数错误：${parsed.error}\n使用 dyw --help 查看帮助。\n`);
    return EXIT_CODES.USAGE;
  }

  const workspacePath = path.resolve(parsed.flags.cd || io.cwd || process.cwd());
  const userDataDir = resolveUserDataDir({
    homeFlag: parsed.flags.home,
    env,
  });
  const isTTY = Boolean((stdin as any).isTTY && (stdout as any).isTTY);
  const useColor =
    !parsed.flags.noColor
    && !env.NO_COLOR
    && !env.DYWORKER_NO_COLOR
    && Boolean((stdout as any).isTTY);

  // 轻量管理命令不启动完整 Cordis 宿主，响应更快且零副作用
  if (parsed.command === "channel") {
    const { runChannelCommand } = await import("./commands/channel.mts");
    return await runChannelCommand(parsed, { userDataDir, env, stdout, stderr, fetchImpl: io.fetchImpl });
  }
  if (parsed.command === "auth") {
    return await runAuthCommand(parsed, { userDataDir, env, stdout, stderr, stdin });
  }
  if (parsed.command === "config") {
    return await runConfigCommand(parsed, { userDataDir, stdout, stderr });
  }
  if (parsed.command === "doctor") {
    return await runDoctorCommand(parsed, { userDataDir, env, stdout, stderr, fetchImpl: io.fetchImpl });
  }
  if (parsed.command === "models") {
    return await runModelsCommand(parsed, { userDataDir, env, stdout, stderr, fetchImpl: io.fetchImpl });
  }
  if (parsed.command === "hooks") {
    return await runHooksCommand(parsed, userDataDir, workspacePath, stdout, stderr);
  }
  if (parsed.command === "completion") {
    return runCompletionCommand(parsed, stdout, stderr);
  }
  if (parsed.command === "upgrade") {
    return await runUpgradeCommand(parsed, {
      currentVersion: CLI_VERSION,
      env,
      stdout,
      stderr,
      fetchImpl: io.fetchImpl,
    });
  }

  const effectiveApprovalForHost = parsed.flags.approval || env.DYWORKER_APPROVAL_MODE || "";
  const disableSensitivePathGuard =
    (parsed.flags.noSensitivePathGuard || env.DYWORKER_BENCHMARK_SANDBOX === "1")
    && effectiveApprovalForHost === "full-access";
  const wantDshRuntime =
    (parsed.flags.runtime || env.DYWORKER_RUNTIME || "").trim().toLowerCase() === "dsh";

  const host = await createHeadlessHost({
    userDataDir,
    env,
    flags: {
      apiKey: parsed.flags.apiKey,
      baseUrl: parsed.flags.baseUrl,
      model: parsed.flags.model,
      profile: parsed.flags.profile,
      approval: parsed.flags.approval,
      runtime: parsed.flags.runtime,
      reasoningEffort: parsed.flags.reasoningEffort,
    },
    enableExternalBrowser: parsed.flags.browserCdp,
    enableComputerUse: parsed.flags.computerUse || isComputerUseEnvEnabled(env),
    mountPlugins: parsed.flags.mountPlugins || parsed.command === "plugin" || wantDshRuntime,
    disableSensitivePathGuard,
  });

  try {
    if (parsed.command === "sessions") {
      return await runSessionsCommand(parsed, host, stdout, stderr);
    }
    if (parsed.command === "skill") {
      return await runSkillCommand(parsed, host, workspacePath, {
        isTTY,
        stdin,
        stdout,
        stderr,
        fetchImpl: io.fetchImpl,
      });
    }
    if (parsed.command === "memory") {
      return await runMemoryCommand(parsed, host, workspacePath, stdout, stderr);
    }
    if (parsed.command === "rules") {
      return await runRulesCommand(parsed, host, stdout, stderr);
    }
    if (parsed.command === "schedule") {
      return await runScheduleCommand(parsed, host, workspacePath, stdout, stderr, io.fetchImpl);
    }
    if (parsed.command === "plugin") {
      return await runPluginCommand(parsed, host, stdout, stderr);
    }
    if (parsed.command === "mcp") {
      return await runMcpCommand(parsed, host, stdout, stderr);
    }
    if (parsed.command === "audit") {
      return await runAuditCommand(parsed, host, stdout, stderr);
    }
    if (parsed.command === "serve") {
      return await runServeCommand(parsed, host, workspacePath, {
        env,
        stdout,
        stderr,
        fetchImpl: io.fetchImpl,
      });
    }
    if (parsed.command === "mcp-serve") {
      return await runMcpServeCommand(parsed, host, workspacePath);
    }

    const isNonInteractivePrint = parsed.command === "print" || parsed.command === "exec" || parsed.command === "run";
    const positionalPrompt = parsed.positionals.join(" ").trim();
    const basePrompt = parsed.flags.hasPrintFlag
      ? [String(parsed.flags.printPrompt || "").trim(), positionalPrompt].filter(Boolean).join(" ")
      : positionalPrompt;
    const pipedInput = isNonInteractivePrint || !isTTY
      ? await readPipedStdin(stdin, basePrompt ? { initialTimeoutMs: 150 } : {})
      : "";

    if (isNonInteractivePrint || (!isTTY && (positionalPrompt || pipedInput))) {
      const fullPrompt = [basePrompt, pipedInput ? `<stdin>\n${pipedInput}\n</stdin>` : ""].filter(Boolean).join("\n\n");
      if (!fullPrompt) {
        stderr.write("请提供任务描述，例如：dyw -p \"总结工作区文档\" 或通过管道传入内容。\n");
        return EXIT_CODES.USAGE;
      }

      const { session } = await resolveOrCreateSession(host.ctx, workspacePath, {
        continueSession: parsed.flags.continueSession,
        resumeFlag: parsed.flags.resumeFlag,
        resumeId: parsed.flags.resumeId,
        isTTY: false,
        runtime: parsed.flags.runtime || host.runtimeConfig.runtime,
        settings: host.runtimeConfig.settings,
      });

      const controller = new AbortController();
      const onSigint = () => controller.abort(new Error("用户中断"));
      process.once("SIGINT", onSigint);
      try {
        const result = await executeAgentTurn({
          host,
          workspacePath,
          session,
          prompt: fullPrompt,
          skillName: parsed.flags.skill,
          images: parsed.flags.images,
          outputFile: parsed.flags.outputFile,
          outputSchema: parsed.flags.outputSchema,
          atifOut: parsed.flags.atifOut || env.DYWORKER_ATIF_OUT,
          goal: parsed.flags.goal,
          reasoningEffort: parsed.flags.reasoningEffort,
          addDirs: parsed.flags.addDirs,
          allowedTools: parsed.flags.allowedTools,
          disallowedTools: parsed.flags.disallowedTools,
          approvalMode: parsed.flags.approval,
          runtime: parsed.flags.runtime,
          maxTurns: parsed.flags.maxTurns,
          outputFormat: parsed.flags.outputFormat,
          color: useColor,
          nonInteractive: true,
          isTTY: false,
          stdin,
          stdout,
          stderr,
          fetchImpl: io.fetchImpl,
          signal: controller.signal,
          onApprovalPrompt: io.onApprovalPrompt,
        });
        return result.exitCode;
      } finally {
        process.off("SIGINT", onSigint);
      }
    }

    let { session } = await resolveOrCreateSession(host.ctx, workspacePath, {
      continueSession: parsed.flags.continueSession,
      resumeFlag: parsed.flags.resumeFlag,
      resumeId: parsed.flags.resumeId,
      isTTY,
      stdin,
      stderr,
      runtime: parsed.flags.runtime || host.runtimeConfig.runtime,
      settings: host.runtimeConfig.settings,
    });

    if (positionalPrompt) {
      const initialOutcome = await executeAgentTurn({
        host,
        workspacePath,
        session,
        prompt: positionalPrompt,
        skillName: parsed.flags.skill,
        images: parsed.flags.images,
        outputFile: parsed.flags.outputFile,
        outputSchema: parsed.flags.outputSchema,
        goal: parsed.flags.goal,
        reasoningEffort: parsed.flags.reasoningEffort,
        addDirs: parsed.flags.addDirs,
        allowedTools: parsed.flags.allowedTools,
        disallowedTools: parsed.flags.disallowedTools,
        approvalMode: parsed.flags.approval,
        runtime: parsed.flags.runtime,
        maxTurns: parsed.flags.maxTurns,
        outputFormat: "text",
        color: useColor,
        nonInteractive: false,
        isTTY,
        stdin,
        stdout,
        stderr,
        fetchImpl: io.fetchImpl,
        onApprovalPrompt: io.onApprovalPrompt,
      });
      session = initialOutcome.session;
    }

    return await runRepl({
      host,
      workspacePath,
      initialSession: session,
      approvalMode: parsed.flags.approval,
      reasoningEffort: parsed.flags.reasoningEffort,
      runtime: parsed.flags.runtime,
      skillName: parsed.flags.skill,
      maxTurns: parsed.flags.maxTurns,
      addDirs: parsed.flags.addDirs,
      allowedTools: parsed.flags.allowedTools,
      disallowedTools: parsed.flags.disallowedTools,
      color: useColor,
      stdin,
      stdout,
      stderr,
      fetchImpl: io.fetchImpl,
    });
  } catch (err: any) {
    stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT_CODES.ERROR;
  } finally {
    await host.dispose();
  }
}
