import { promises as fs } from "node:fs";
import path from "node:path";
import { unattendedApprovalMode } from "../../../../electron/settings.mts";
import { EXIT_CODES, type ParsedCliArgs } from "../args.mts";
import type { HeadlessHost } from "../headless-host.mts";
import { executeAgentTurn, resolveOrCreateSession } from "../session-runner.mts";

function wantJson(parsed: ParsedCliArgs): boolean {
  return parsed.flags.jsonFlag || parsed.flags.outputFormat === "json";
}

async function readJsonArray(filePath: string): Promise<any[]> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeJsonArray(filePath: string, data: any[]): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await fs.rename(temp, filePath);
}

export async function runScheduleCommand(
  parsed: ParsedCliArgs,
  host: HeadlessHost,
  workspacePath: string,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
  fetchImpl?: typeof fetch,
): Promise<number> {
  const sub = parsed.subcommand || "list";
  const jsonOut = wantJson(parsed);

  if (sub === "list") {
    const items = await host.ctx.scheduler.list();
    if (jsonOut) {
      stdout.write(`${JSON.stringify(items, null, 2)}\n`);
    } else if (!items.length) {
      stdout.write("暂无定时计划。\n");
    } else {
      for (const s of items) {
        stdout.write(
          `${s.id}  [${s.enabled ? "启用" : "停用"}]  ${s.name}  (${s.recurrence})  下次=${s.nextRun || ""}  ${s.workspacePath}\n`,
        );
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "add") {
    const name = String(parsed.commandFlags.name || parsed.positionals[0] || "").trim();
    const prompt = String(parsed.commandFlags.prompt || parsed.positionals.slice(1).join(" ") || "").trim();
    const recurrence = String(parsed.commandFlags.recurrence || "daily").trim();
    const nextRun = String(parsed.commandFlags["next-run"] || new Date(Date.now() + 60_000).toISOString()).trim();
    const allowWorkspaceWrites = Boolean(parsed.commandFlags["allow-writes"]);
    const runtime = parsed.flags.runtime === "dsh" ? "dsh" : "dyworker";

    if (!name || !prompt) {
      stderr.write(
        "用法：dyw schedule add --name <名称> --prompt <任务内容> [--recurrence once|minutes_5|minutes_15|hourly|daily|weekly] [--next-run ISO] [--allow-writes]\n",
      );
      return EXIT_CODES.USAGE;
    }
    const res = await host.ctx.scheduler.save({
      name,
      prompt,
      workspacePath: path.resolve(workspacePath),
      recurrence,
      nextRun,
      allowWorkspaceWrites,
      runtime,
    });
    const created = res.ok
      ? (await host.ctx.scheduler.list()).findLast((item: any) => item.name === name)
      : undefined;
    const payload = res.ok && created ? { ...res, item: created } : res;
    if (jsonOut) {
      stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else if (res.ok) {
      stdout.write(`已创建定时计划：${created?.id || ""}（${name}）\n`);
    } else {
      stderr.write(`创建失败：${res.error || "参数无效"}\n`);
    }
    return res.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  }

  if (sub === "enable" || sub === "disable") {
    const id = parsed.positionals[0];
    if (!id) {
      stderr.write(`用法：dyw schedule ${sub} <scheduleId>\n`);
      return EXIT_CODES.USAGE;
    }
    const enabled = sub === "enable";
    const res = await host.ctx.scheduler.setEnabled({ id, enabled });
    if (jsonOut) stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else stdout.write(res.ok ? `已${enabled ? "启用" : "停用"}定时计划：${id}\n` : `操作失败：${res.error}\n`);
    return res.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  }

  if (sub === "remove" || sub === "rm" || sub === "delete") {
    const id = parsed.positionals[0];
    if (!id) {
      stderr.write("用法：dyw schedule remove <scheduleId>\n");
      return EXIT_CODES.USAGE;
    }
    const res = await host.ctx.scheduler.remove(id);
    if (jsonOut) stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else stdout.write(`已删除定时计划：${id}\n`);
    return EXIT_CODES.OK;
  }

  if (sub === "trigger") {
    const id = parsed.positionals[0];
    if (!id) {
      stderr.write("用法：dyw schedule trigger <scheduleId>\n");
      return EXIT_CODES.USAGE;
    }
    const items = await host.ctx.scheduler.list();
    const target = items.find((item: any) => String(item.id) === String(id));
    if (!target) {
      const errRes = { ok: false, error: "没有找到这个定时任务" };
      if (jsonOut) stdout.write(`${JSON.stringify(errRes, null, 2)}\n`);
      else stderr.write(`触发失败：${errRes.error}\n`);
      return EXIT_CODES.ERROR;
    }
    if (target.lastStatus === "running") {
      const errRes = { ok: false, error: "这个任务正在执行" };
      if (jsonOut) stdout.write(`${JSON.stringify(errRes, null, 2)}\n`);
      else stderr.write(`触发失败：${errRes.error}\n`);
      return EXIT_CODES.ERROR;
    }
    const wakes = await host.ctx.scheduler.readWakes();
    const suspended = wakes.some((wake: any) => wake.status === "pending" && String(wake.scheduleId) === String(id));
    if (target.lastStatus === "sleeping" && suspended) {
      const errRes = { ok: false, error: "这个任务已挂起等待唤醒，请先处理待唤醒记录" };
      if (jsonOut) stdout.write(`${JSON.stringify(errRes, null, 2)}\n`);
      else stderr.write(`触发失败：${errRes.error}\n`);
      return EXIT_CODES.ERROR;
    }

    const startedIso = new Date().toISOString();
    target.lastStatus = "running";
    target.lastRun = startedIso;
    target.updatedAt = startedIso;
    await host.ctx.scheduler.writeScheduleList(items);

    const targetWs = path.resolve(String(target.workspacePath || workspacePath));
    const schedRuntime = target.runtime === "dsh" ? "dsh" : "native";
    let sessionId = "";
    try {
      const { session } = await resolveOrCreateSession(host.ctx, targetWs, {
        runtime: schedRuntime,
        settings: host.runtimeConfig.settings,
      });
      sessionId = session.id;
      session.title = `计划：${String(target.name || "定时任务").slice(0, 30)}`;
      const mode = parsed.flags.approval
        || unattendedApprovalMode(
          host.runtimeConfig.settings.approvalMode,
          target.allowWorkspaceWrites ? "reviewer" : (target.approvalMode || "deny-changes"),
        );

      const turnResult = await executeAgentTurn({
        host,
        workspacePath: targetWs,
        session,
        prompt: String(target.prompt || ""),
        approvalMode: mode,
        runtime: schedRuntime,
        maxTurns: parsed.flags.maxTurns,
        outputFormat: jsonOut ? "json" : parsed.flags.outputFormat,
        color: !parsed.flags.noColor && Boolean((stdout as any).isTTY),
        nonInteractive: true,
        isTTY: false,
        stdout,
        stderr,
        fetchImpl,
      });
      if (turnResult.status !== "sleeping") {
        await host.ctx.scheduler.markFinished(
          target.id,
          turnResult.status === "done",
          turnResult.finalText || turnResult.error || "执行结束",
          turnResult.session.id,
          turnResult.status,
        );
      }
      return turnResult.exitCode;
    } catch (err: any) {
      const msg = err instanceof Error ? err.message : String(err);
      await host.ctx.scheduler.markFinished(target.id, false, msg, sessionId, "error").catch(() => {});
      if (jsonOut) {
        stdout.write(`${JSON.stringify({ ok: false, error: msg }, null, 2)}\n`);
      } else {
        stderr.write(`触发执行失败：${msg}\n`);
      }
      return EXIT_CODES.ERROR;
    }
  }

  stderr.write(`未知 schedule 子命令：${sub}（支持：list | add | enable | disable | remove | trigger）\n`);
  return EXIT_CODES.USAGE;
}

export async function runHooksCommand(
  parsed: ParsedCliArgs,
  userDataDir: string,
  workspacePath: string,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): Promise<number> {
  const sub = parsed.subcommand || "list";
  const jsonOut = wantJson(parsed);
  const scope = String(parsed.commandFlags.scope || "workspace").toLowerCase();
  if (scope !== "user" && scope !== "workspace") {
    stderr.write(`--scope 仅支持 user 或 workspace\n`);
    return EXIT_CODES.USAGE;
  }
  const userFile = path.join(userDataDir, "hooks.json");
  const wsFile = path.join(path.resolve(workspacePath), ".dyworker", "hooks.json");
  const targetFile = scope === "user" ? userFile : wsFile;

  if (sub === "list") {
    const [userHooks, workspaceHooks] = await Promise.all([readJsonArray(userFile), readJsonArray(wsFile)]);
    const payload = { user: userHooks, workspace: workspaceHooks };
    if (jsonOut) {
      stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      stdout.write(`用户级钩子（${userFile}）：${userHooks.length} 条\n`);
      userHooks.forEach((h, i) => stdout.write(`  [user #${i}] ${JSON.stringify(h)}\n`));
      stdout.write(`工作区级钩子（${wsFile}）：${workspaceHooks.length} 条\n`);
      workspaceHooks.forEach((h, i) => stdout.write(`  [workspace #${i}] ${JSON.stringify(h)}\n`));
    }
    return EXIT_CODES.OK;
  }

  if (sub === "add") {
    const tool = String(parsed.commandFlags.tool || "*").trim();
    const action = String(parsed.commandFlags.action || "require_approval").trim();
    if (!["block", "require_approval"].includes(action)) {
      stderr.write("--action 仅支持 block 或 require_approval\n");
      return EXIT_CODES.USAGE;
    }
    const rule: Record<string, any> = {
      event: "before_tool",
      tool: tool.includes(",") ? tool.split(",").map((s) => s.trim()).filter(Boolean) : tool,
      action,
      ...(parsed.commandFlags.path ? { path: String(parsed.commandFlags.path) } : {}),
      ...(parsed.commandFlags.command ? { command: String(parsed.commandFlags.command) } : {}),
      ...(parsed.commandFlags.message ? { message: String(parsed.commandFlags.message) } : {}),
    };
    const items = await readJsonArray(targetFile);
    items.push(rule);
    await writeJsonArray(targetFile, items);
    if (jsonOut) {
      stdout.write(`${JSON.stringify({ ok: true, scope, file: targetFile, rule }, null, 2)}\n`);
    } else {
      stdout.write(`已添加钩子规则到 ${targetFile}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "remove" || sub === "rm" || sub === "delete") {
    const rawIdx = parsed.positionals[0];
    const index = Number(rawIdx);
    if (rawIdx === undefined || !Number.isInteger(index) || index < 0) {
      stderr.write("用法：dyw hooks remove <index> [--scope workspace|user]\n");
      return EXIT_CODES.USAGE;
    }
    const items = await readJsonArray(targetFile);
    if (index >= items.length) {
      stderr.write(`索引越界：当前共有 ${items.length} 条规则\n`);
      return EXIT_CODES.ERROR;
    }
    const [removed] = items.splice(index, 1);
    await writeJsonArray(targetFile, items);
    if (jsonOut) {
      stdout.write(`${JSON.stringify({ ok: true, scope, removed }, null, 2)}\n`);
    } else {
      stdout.write(`已从 ${scope} 移除第 #${index} 条钩子规则。\n`);
    }
    return EXIT_CODES.OK;
  }

  stderr.write(`未知 hooks 子命令：${sub}（支持：list | add | remove）\n`);
  return EXIT_CODES.USAGE;
}

export async function runPluginCommand(
  parsed: ParsedCliArgs,
  host: HeadlessHost,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): Promise<number> {
  const sub = parsed.subcommand || "list";
  const jsonOut = wantJson(parsed);
  const plugins = host.ctx.get("plugins");
  if (!plugins) {
    stderr.write("插件宿主未挂载（请检查 --plugins 或 cli-config.json）。\n");
    return EXIT_CODES.ERROR;
  }

  if (sub === "list") {
    const status = plugins.status();
    const entries = plugins.entries();
    if (jsonOut) {
      stdout.write(`${JSON.stringify({ status, entries }, null, 2)}\n`);
    } else {
      stdout.write(`插件目录：${status.dir}（条目 ${status.count}，失败 ${status.failed}）\n`);
      for (const e of entries) {
        stdout.write(`  - ${e.id} (${e.name}) [${e.active ? "运行中" : e.disabled ? "已停用" : e.state}]\n`);
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "enable" || sub === "disable") {
    const target = parsed.positionals[0];
    if (!target) {
      stderr.write(`用法：dyw plugin ${sub} <idOrName>\n`);
      return EXIT_CODES.USAGE;
    }
    const res = await plugins.setEnabled(target, sub === "enable");
    if (jsonOut) stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else stdout.write(res.ok ? `已${sub === "enable" ? "启用" : "停用"}插件：${target}\n` : `操作失败：${res.error}\n`);
    return res.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  }

  if (sub === "install") {
    const input = parsed.positionals[0];
    if (!input) {
      stderr.write("用法：dyw plugin install <npmSpecOrPath>\n");
      return EXIT_CODES.USAGE;
    }
    const res = await plugins.installPackage({ input });
    if (jsonOut) stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else stdout.write(res?.ok === false ? `安装失败：${res.error}\n` : `插件安装完成：${input}\n`);
    return res?.ok === false ? EXIT_CODES.ERROR : EXIT_CODES.OK;
  }

  if (sub === "uninstall" || sub === "remove") {
    const spec = parsed.positionals[0];
    if (!spec) {
      stderr.write("用法：dyw plugin uninstall <packageNameOrId>\n");
      return EXIT_CODES.USAGE;
    }
    const res = await plugins.uninstall({ spec });
    if (jsonOut) stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else stdout.write(res.ok ? `已卸载插件：${spec}\n` : `卸载失败：${res.error}\n`);
    return res.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  }

  stderr.write(`未知 plugin 子命令：${sub}（支持：list | enable | disable | install | uninstall）\n`);
  return EXIT_CODES.USAGE;
}

export function runCompletionCommand(
  parsed: ParsedCliArgs,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): number {
  const shell = String(parsed.positionals[0] || "bash").trim().toLowerCase();
  const commands = "exec run auth channel config doctor models sessions skill memory rules hooks schedule plugin mcp audit completion upgrade serve mcp-serve";

  if (shell === "bash") {
    stdout.write(`_dyw_completions() {\n  local cur="\${COMP_WORDS[COMP_CWORD]}"\n  if [[ \${COMP_CWORD} -eq 1 ]]; then\n    COMPREPLY=( $(compgen -W "${commands}" -- "$cur") )\n  fi\n}\ncomplete -F _dyw_completions dyw\n`);
    return EXIT_CODES.OK;
  }
  if (shell === "zsh") {
    stdout.write(`#compdef dyw\n_dyw() {\n  local -a cmds\n  cmds=(${commands.split(" ").map((c) => `'${c}'`).join(" ")})\n  _describe 'command' cmds\n}\ncompdef _dyw dyw\n`);
    return EXIT_CODES.OK;
  }
  if (shell === "fish") {
    const lines = commands
      .split(" ")
      .map((c) => `complete -c dyw -n '__fish_use_subcommand' -a '${c}'`)
      .join("\n");
    stdout.write(`${lines}\n`);
    return EXIT_CODES.OK;
  }

  stderr.write(`不支持的 Shell 类型：${shell}（可选：bash | zsh | fish）\n`);
  return EXIT_CODES.USAGE;
}
