import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { installSkillFromLibrary, searchSkillLibraries } from "../../../../electron/skill-libraries.mts";
import { EXIT_CODES, type ParsedCliArgs } from "../args.mts";
import { readCliConfig, writeCliConfig } from "../credentials.mts";
import type { HeadlessHost } from "../headless-host.mts";
import { executeAgentTurn, matchSkillByName, resolveOrCreateSession } from "../session-runner.mts";

function wantJson(parsed: ParsedCliArgs): boolean {
  return parsed.flags.jsonFlag || parsed.flags.outputFormat === "json";
}

function sessionToMarkdown(session: any): string {
  const lines = [
    `# ${session.title || "未命名会话"}`,
    "",
    `- 会话 ID：${session.id}`,
    `- 工作区：${session.workspacePath || "（无）"}`,
    `- 创建时间：${session.createdAt || ""}`,
    `- 更新时间：${session.updatedAt || ""}`,
    "",
  ];
  for (const msg of Array.isArray(session.messages) ? session.messages : []) {
    const roleLabel = msg.role === "user" ? "用户" : msg.role === "assistant" ? "助手" : msg.role || "消息";
    lines.push(`## ${roleLabel}${msg.createdAt ? ` (${msg.createdAt})` : ""}`);
    lines.push("");
    lines.push(typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content, null, 2));
    lines.push("");
  }
  return lines.join("\n");
}

export async function runSessionsCommand(
  parsed: ParsedCliArgs,
  host: HeadlessHost,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): Promise<number> {
  const sub = parsed.subcommand || "list";
  const jsonOut = wantJson(parsed);
  const all = await host.ctx.sessions.loadAll();
  const sorted = [...(Array.isArray(all) ? all : [])].sort((a: any, b: any) =>
    String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || "")),
  );

  if (sub === "list") {
    const limit = Math.max(1, Number(parsed.commandFlags.limit) || 30);
    const items = sorted.slice(0, limit).map((s: any) => ({
      id: s.id,
      title: s.title || "未命名",
      workspacePath: s.workspacePath || "",
      runtime: s.runtime || "dyworker",
      messageCount: Array.isArray(s.messages) ? s.messages.length : 0,
      updatedAt: s.updatedAt || "",
    }));
    if (jsonOut) {
      stdout.write(`${JSON.stringify(items, null, 2)}\n`);
    } else if (!items.length) {
      stdout.write("暂无历史会话。\n");
    } else {
      for (const item of items) {
        stdout.write(`${item.id}  [${item.updatedAt}]  (${item.messageCount}条)  ${item.title}  ${item.workspacePath}\n`);
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "show" || sub === "export") {
    const id = parsed.positionals[0];
    if (!id) {
      stderr.write(`用法：dyw sessions ${sub} <sessionId>\n`);
      return EXIT_CODES.USAGE;
    }
    const session = await host.ctx.sessions.getAsync(id);
    if (!session) {
      stderr.write(`找不到会话：${id}\n`);
      return EXIT_CODES.ERROR;
    }
    if (sub === "show") {
      if (jsonOut) {
        stdout.write(`${JSON.stringify(session, null, 2)}\n`);
      } else {
        stdout.write(sessionToMarkdown(session));
      }
      return EXIT_CODES.OK;
    }
    const fmt = String(parsed.commandFlags.format || (jsonOut ? "json" : "md")).toLowerCase();
    if (fmt === "json") {
      stdout.write(`${JSON.stringify(session, null, 2)}\n`);
    } else if (fmt === "md" || fmt === "markdown") {
      stdout.write(sessionToMarkdown(session));
    } else {
      stderr.write(`不支持的导出格式：${fmt}（可选：json | md）\n`);
      return EXIT_CODES.USAGE;
    }
    return EXIT_CODES.OK;
  }

  if (sub === "search") {
    const query = parsed.positionals.join(" ").trim().toLowerCase();
    if (!query) {
      stderr.write("用法：dyw sessions search <关键词> [--limit N]\n");
      return EXIT_CODES.USAGE;
    }
    const limit = Math.max(1, Number(parsed.commandFlags.limit) || 20);
    const extractText = (c: any) =>
      typeof c === "string"
        ? c
        : Array.isArray(c)
          ? c.map((p: any) => (p?.type === "text" ? String(p.text || "") : "")).join("\n")
          : "";
    const matches: any[] = [];
    for (const s of sorted) {
      const title = String(s?.title || "");
      let snippet = "";
      const msgs = Array.isArray(s?.messages) ? s.messages : [];
      for (const m of msgs) {
        const text = extractText(m?.content);
        if (text.toLowerCase().includes(query)) {
          snippet = text.slice(0, 120);
          break;
        }
      }
      if (title.toLowerCase().includes(query) || snippet) {
        matches.push({
          id: s.id,
          title: title || "未命名",
          workspacePath: s.workspacePath || "",
          updatedAt: s.updatedAt || "",
          snippet,
        });
      }
      if (matches.length >= limit) break;
    }
    if (jsonOut) {
      stdout.write(`${JSON.stringify(matches, null, 2)}\n`);
    } else if (!matches.length) {
      stdout.write("未命中匹配的会话。\n");
    } else {
      for (const m of matches) {
        stdout.write(`${m.id}  [${m.updatedAt}]  ${m.title}${m.snippet ? ` — ${m.snippet}` : ""}\n`);
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "delete" || sub === "rm" || sub === "remove") {
    const id = parsed.positionals[0];
    if (!id) {
      stderr.write("用法：dyw sessions delete <sessionId>\n");
      return EXIT_CODES.USAGE;
    }
    const existing = await host.ctx.sessions.getAsync(id);
    if (!existing) {
      stderr.write(`找不到会话：${id}\n`);
      return EXIT_CODES.ERROR;
    }
    await host.ctx.sessions.applyDelta({ removed: [id] });
    await host.ctx.sessions.flush();
    if (jsonOut) {
      stdout.write(`${JSON.stringify({ ok: true, id }, null, 2)}\n`);
    } else {
      stdout.write(`已删除会话：${id}\n`);
    }
    return EXIT_CODES.OK;
  }

  stderr.write(`未知 sessions 子命令：${sub}（支持：list | show | export | search | delete）\n`);
  return EXIT_CODES.USAGE;
}

export async function runSkillCommand(
  parsed: ParsedCliArgs,
  host: HeadlessHost,
  workspacePath: string,
  options: {
    isTTY: boolean;
    stdin?: NodeJS.ReadableStream;
    stdout?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream;
    fetchImpl?: typeof fetch;
  },
): Promise<number> {
  const stdout = options.stdout || process.stdout;
  const stderr = options.stderr || process.stderr;
  const sub = parsed.subcommand || "list";
  const jsonOut = wantJson(parsed);
  const skills = await host.ctx.skills.read(workspacePath);

  if (sub === "list") {
    const items = (Array.isArray(skills) ? skills : []).map((s: any) => ({
      id: s.id,
      name: s.name,
      description: s.description || "",
      enabled: s.enabled !== false,
      source: s.source || "builtin",
    }));
    if (jsonOut) {
      stdout.write(`${JSON.stringify(items, null, 2)}\n`);
    } else {
      for (const s of items) {
        const mark = s.enabled ? "启用" : "停用";
        stdout.write(`[${mark}] ${s.name} (${s.id})${s.description ? ` — ${s.description}` : ""}\n`);
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "show") {
    const target = parsed.positionals[0];
    if (!target) {
      stderr.write("用法：dyw skill show <nameOrId>\n");
      return EXIT_CODES.USAGE;
    }
    const found = await matchSkillByName(host.ctx, workspacePath, target);
    if (!found) {
      stderr.write(`未找到技能：${target}\n`);
      return EXIT_CODES.ERROR;
    }
    if (jsonOut) {
      stdout.write(`${JSON.stringify(found, null, 2)}\n`);
    } else {
      stdout.write(`名称：${found.name}\nID：${found.id}\n状态：${found.enabled !== false ? "启用" : "停用"}\n描述：${found.description || ""}\n\n指令：\n${found.instructions || ""}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "run") {
    const skillName = parsed.positionals[0];
    if (!skillName) {
      stderr.write("用法：dyw skill run <nameOrId> [prompt]\n");
      return EXIT_CODES.USAGE;
    }
    const prompt = parsed.positionals.slice(1).join(" ").trim() || `请按「${skillName}」技能要求处理当前工作区任务。`;
    const { session } = await resolveOrCreateSession(host.ctx, workspacePath, {
      continueSession: parsed.flags.continueSession,
      resumeId: parsed.flags.resumeId,
      runtime: parsed.flags.runtime || host.runtimeConfig.runtime,
      settings: host.runtimeConfig.settings,
    });
    const result = await executeAgentTurn({
      host,
      workspacePath,
      session,
      prompt,
      skillName,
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
      outputFormat: parsed.flags.outputFormat,
      color: !parsed.flags.noColor && Boolean((stdout as any).isTTY),
      nonInteractive: true,
      isTTY: options.isTTY,
      stdin: options.stdin,
      stdout,
      stderr,
      fetchImpl: options.fetchImpl,
    });
    return result.exitCode;
  }

  if (sub === "search") {
    const query = parsed.positionals.join(" ").trim();
    if (!query) {
      stderr.write("用法：dyw skill search <关键词>\n");
      return EXIT_CODES.USAGE;
    }
    const out = await searchSkillLibraries(host.runtimeConfig.settings?.skillLibraries, query);
    if (jsonOut) {
      stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    } else {
      for (const item of out.results || []) {
        stdout.write(`${item.slug}  [${item.libraryName || item.libraryId}]  ${item.name || ""} — ${item.description || ""}\n`);
      }
      for (const w of out.warnings || []) stderr.write(`[警告] ${w}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "install") {
    const slug = parsed.positionals[0];
    if (!slug) {
      stderr.write("用法：dyw skill install <slug> [--library <id>]\n");
      return EXIT_CODES.USAGE;
    }
    const libraries = host.runtimeConfig.settings?.skillLibraries;
    const libraryId = String(parsed.commandFlags.library || "skillhub");
    const installed = await installSkillFromLibrary(libraries, libraryId, slug, { homeDir: os.homedir() });
    if (jsonOut) {
      stdout.write(`${JSON.stringify(installed, null, 2)}\n`);
    } else {
      stdout.write(`已安装技能 ${installed.slug} 到 ${installed.targetDir}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "enable" || sub === "disable") {
    const target = parsed.positionals[0];
    if (!target) {
      stderr.write(`用法：dyw skill ${sub} <nameOrId>\n`);
      return EXIT_CODES.USAGE;
    }
    const found = await matchSkillByName(host.ctx, workspacePath, target);
    if (!found) {
      stderr.write(`未找到技能：${target}\n`);
      return EXIT_CODES.ERROR;
    }
    const enabled = sub === "enable";
    const res = await host.ctx.skills.setEnabled({ id: found.id, enabled, workspacePath });
    if (jsonOut) stdout.write(`${JSON.stringify({ ...res, id: found.id, enabled }, null, 2)}\n`);
    else stdout.write(res?.ok ? `已${enabled ? "启用" : "停用"}技能：${found.name} (${found.id})\n` : `操作失败：${res?.error || "未知错误"}\n`);
    return res?.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  }

  if (sub === "remove" || sub === "rm" || sub === "delete") {
    const target = parsed.positionals[0];
    if (!target) {
      stderr.write("用法：dyw skill remove <nameOrId>\n");
      return EXIT_CODES.USAGE;
    }
    const found = await matchSkillByName(host.ctx, workspacePath, target);
    if (!found) {
      stderr.write(`未找到技能：${target}\n`);
      return EXIT_CODES.ERROR;
    }
    const res = await host.ctx.skills.remove(found.id);
    if (jsonOut) stdout.write(`${JSON.stringify({ ...res, id: found.id }, null, 2)}\n`);
    else stdout.write(res?.ok ? `已移除技能：${found.name} (${found.id})\n` : `移除失败：${res?.error || "未知错误"}\n`);
    return res?.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  }

  stderr.write(`未知 skill 子命令：${sub}（支持：list | show | run | search | install | enable | disable | remove）\n`);
  return EXIT_CODES.USAGE;
}

export async function runMemoryCommand(
  parsed: ParsedCliArgs,
  host: HeadlessHost,
  workspacePath: string,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): Promise<number> {
  const sub = parsed.subcommand || "list";
  const jsonOut = wantJson(parsed);

  if (sub === "list") {
    const items = await host.ctx.memory.knowledgeRows({ allWorkspaces: true });
    if (jsonOut) {
      stdout.write(`${JSON.stringify(items, null, 2)}\n`);
    } else if (!items.length) {
      stdout.write("暂无长期记忆。\n");
    } else {
      for (const m of items) {
        stdout.write(`[${m.scope || "global"}/${m.category || "fact"}] ${m.content} (${m.id})\n`);
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "add") {
    const content = parsed.positionals.join(" ").trim();
    if (!content) {
      stderr.write("用法：dyw memory add <文本> [--category preference|rule|taboo|fact|experience] [--scope global|workspace]\n");
      return EXIT_CODES.USAGE;
    }
    const category = String(parsed.commandFlags.category || "fact");
    const scope = String(parsed.commandFlags.scope || "workspace");
    const added = await host.ctx.memory.append(
      { category, scope, content },
      scope === "global" ? "" : path.resolve(workspacePath),
      "",
    );
    if (jsonOut) {
      stdout.write(`${JSON.stringify({ ok: true, item: added }, null, 2)}\n`);
    } else {
      stdout.write(`已添加记忆 [${scope}/${category}]：${content}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "search") {
    const query = parsed.positionals.join(" ").trim().toLowerCase();
    if (!query) {
      stderr.write("用法：dyw memory search <关键词>\n");
      return EXIT_CODES.USAGE;
    }
    const items = await host.ctx.memory.knowledgeRows({ allWorkspaces: true });
    const hits = items.filter(
      (m: any) =>
        String(m?.content || "").toLowerCase().includes(query)
        || String(m?.category || "").toLowerCase().includes(query),
    );
    if (jsonOut) {
      stdout.write(`${JSON.stringify(hits, null, 2)}\n`);
    } else if (!hits.length) {
      stdout.write("未命中相关记忆。\n");
    } else {
      for (const m of hits) {
        stdout.write(`[${m.scope || "global"}/${m.category || "fact"}] ${m.content} (${m.id})\n`);
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "lint") {
    const report = await host.ctx.memory.lint();
    if (jsonOut) {
      stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      stdout.write(`记忆库健康检查完成：${JSON.stringify(report)}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "consolidate") {
    const report = await host.ctx.memory.consolidate({ lint: false });
    if (jsonOut) {
      stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      stdout.write(`记忆整合完成：${JSON.stringify(report)}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "remove" || sub === "rm" || sub === "delete") {
    const id = parsed.positionals[0];
    if (!id) {
      stderr.write("用法：dyw memory remove <memoryId>\n");
      return EXIT_CODES.USAGE;
    }
    const res = await host.ctx.memory.remove(id);
    if (jsonOut) {
      stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else {
      stdout.write(res?.ok ? `已删除记忆：${id}\n` : `删除失败：${res?.error || "未知错误"}\n`);
    }
    return res?.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  }

  stderr.write(`未知 memory 子命令：${sub}（支持：list | add | search | lint | consolidate | remove）\n`);
  return EXIT_CODES.USAGE;
}

export async function runRulesCommand(
  parsed: ParsedCliArgs,
  host: HeadlessHost,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): Promise<number> {
  const sub = parsed.subcommand || "list";
  const jsonOut = wantJson(parsed);

  if (sub === "list") {
    const rules = await host.ctx.rules.list();
    if (jsonOut) {
      stdout.write(`${JSON.stringify(rules, null, 2)}\n`);
    } else if (!rules.length) {
      stdout.write("暂无常驻允许规则。\n");
    } else {
      for (const r of rules) {
        stdout.write(`${r.id}  [${r.kind}]  tool=${r.tool}  pattern=${r.pattern}  (${r.label || ""})\n`);
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "add") {
    const kind = String(parsed.commandFlags.kind || "");
    const tool = String(parsed.commandFlags.tool || "");
    const pattern = String(parsed.commandFlags.pattern || "");
    const label = String(parsed.commandFlags.label || pattern);
    if (!kind || !tool || !pattern) {
      stderr.write("用法：dyw rules add --kind <path-glob|domain|mcp-tool|command-prefix> --tool <tool> --pattern <pattern> [--label <label>]\n");
      return EXIT_CODES.USAGE;
    }
    const res = await host.ctx.rules.add({ kind, tool, pattern, label });
    if (jsonOut) {
      stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else if (res.ok) {
      stdout.write(res.duplicated ? "规则已存在（已忽略重复添加）。\n" : `已添加常驻规则：[${kind}] ${tool} -> ${pattern}\n`);
    } else {
      stderr.write(`添加失败：${res.error || "规则无效"}\n`);
    }
    return res.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  }

  if (sub === "remove" || sub === "rm" || sub === "delete") {
    const id = parsed.positionals[0];
    if (!id) {
      stderr.write("用法：dyw rules remove <ruleId>\n");
      return EXIT_CODES.USAGE;
    }
    const res = await host.ctx.rules.remove(id);
    if (jsonOut) {
      stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else {
      stdout.write(`已移除规则：${id}\n`);
    }
    return EXIT_CODES.OK;
  }

  stderr.write(`未知 rules 子命令：${sub}（支持：list | add | remove）\n`);
  return EXIT_CODES.USAGE;
}

function parseEnvPairs(raw: unknown): Record<string, string> | undefined {
  const text = String(raw || "").trim();
  if (!text) return undefined;
  const out: Record<string, string> = {};
  for (const part of text.split(",")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1);
    if (k) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export async function runMcpCommand(
  parsed: ParsedCliArgs,
  host: HeadlessHost,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): Promise<number> {
  const sub = parsed.subcommand || "list";
  const jsonOut = wantJson(parsed);
  const allConfigured = (Array.isArray(host.runtimeConfig.settings?.mcpServers) ? host.runtimeConfig.settings.mcpServers : []).filter(
    (s: any) =>
      s
      && String(s.transport === "http" ? s.url : s.command || "").trim()
      && String(s.id || "") !== "computer-use",
  );
  const enabledServers = host.mcp.serversOf(host.runtimeConfig.settings);

  if (sub === "list") {
    const list = allConfigured.map((s: any) => ({
      id: s.id || s.name,
      name: s.name || s.id,
      transport: s.transport || "stdio",
      enabled: s.enabled !== false,
      source: s.source || "desktop",
      target: s.transport === "http" ? s.url : `${s.command} ${Array.isArray(s.args) ? s.args.join(" ") : s.args || ""}`.trim(),
    }));
    if (jsonOut) {
      stdout.write(`${JSON.stringify(list, null, 2)}\n`);
    } else if (!list.length) {
      stdout.write("暂未配置 MCP 服务器。\n");
    } else {
      for (const s of list) {
        const mark = s.enabled ? "启用" : "停用";
        stdout.write(`${s.id}  [${mark}]  (${s.transport}/${s.source})  ${s.name} -> ${s.target}\n`);
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "add") {
    const name = String(parsed.commandFlags.name || parsed.positionals[0] || "").trim();
    const rawUrl = String(parsed.commandFlags.url || "").trim();
    const rawCommand = String(parsed.commandFlags.command || "").trim();
    const transport = String(parsed.commandFlags.transport || (rawUrl ? "http" : "stdio")).trim().toLowerCase();
    if (!name || (transport !== "stdio" && transport !== "http")) {
      stderr.write(
        "用法：dyw mcp add <name> [--transport stdio|http] --command <cmd> [--args \"...\"] [--url <url>] [--env \"K=V,K2=V2\"] [--id <id>] [--disable]\n",
      );
      return EXIT_CODES.USAGE;
    }
    if (transport === "http" && !rawUrl) {
      stderr.write("HTTP MCP 服务器必须指定 --url <url>\n");
      return EXIT_CODES.USAGE;
    }
    if (transport === "stdio" && !rawCommand) {
      stderr.write("stdio MCP 服务器必须指定 --command <cmd>\n");
      return EXIT_CODES.USAGE;
    }

    const id = String(parsed.commandFlags.id || name).trim();
    const rawArgs = typeof parsed.commandFlags.args === "string"
      ? parsed.commandFlags.args.split(/\s+/).filter(Boolean)
      : parsed.positionals.slice(1);
    const envObj = parseEnvPairs(parsed.commandFlags.env);
    const enabled = !Boolean(parsed.commandFlags.disable);

    const entry: any = {
      id,
      name,
      transport,
      enabled,
      ...(transport === "http" ? { url: rawUrl } : { command: rawCommand, args: rawArgs }),
      ...(envObj ? { env: envObj } : {}),
    };

    const cfg = await readCliConfig(host.userDataDir);
    const list = Array.isArray(cfg.mcpServers) ? [...cfg.mcpServers] : [];
    const idx = list.findIndex((s: any) => String(s?.id || s?.name) === id || String(s?.name) === name);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    const disabledMcpIds = (Array.isArray(cfg.disabledMcpIds) ? cfg.disabledMcpIds : []).filter((d) => d !== id && d !== name);
    const filePath = await writeCliConfig(host.userDataDir, {
      ...cfg,
      mcpServers: list,
      disabledMcpIds,
    });
    await host.refreshConfig();

    if (jsonOut) {
      stdout.write(`${JSON.stringify({ ok: true, item: entry, file: filePath }, null, 2)}\n`);
    } else {
      stdout.write(`已保存 MCP 服务器「${name}」(${id}) 到 ${filePath}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "remove" || sub === "rm" || sub === "delete") {
    const target = parsed.positionals[0];
    if (!target) {
      stderr.write("用法：dyw mcp remove <idOrName>\n");
      return EXIT_CODES.USAGE;
    }
    const cfg = await readCliConfig(host.userDataDir);
    const list = Array.isArray(cfg.mcpServers) ? cfg.mcpServers : [];
    const inCli = list.some((s: any) => String(s?.id || s?.name) === target || String(s?.name) === target);
    const inMerged = allConfigured.find((s: any) => String(s?.id || s?.name) === target || String(s?.name) === target);
    if (!inCli && !inMerged) {
      stderr.write(`未找到 MCP 服务器：${target}\n`);
      return EXIT_CODES.ERROR;
    }

    if (inCli) {
      const nextList = list.filter((s: any) => String(s?.id || s?.name) !== target && String(s?.name) !== target);
      await writeCliConfig(host.userDataDir, { ...cfg, mcpServers: nextList });
      await host.refreshConfig();
      if (jsonOut) stdout.write(`${JSON.stringify({ ok: true, id: target, mode: "removed" }, null, 2)}\n`);
      else stdout.write(`已从 cli-config.json 移除 MCP 服务器：${target}\n`);
      return EXIT_CODES.OK;
    }

    // 仅存在于只读桌面 settings.json 时，在 CLI 侧禁用屏蔽
    const key = String(inMerged.id || inMerged.name || target);
    const disabledSet = new Set(Array.isArray(cfg.disabledMcpIds) ? cfg.disabledMcpIds : []);
    disabledSet.add(key);
    await writeCliConfig(host.userDataDir, { ...cfg, disabledMcpIds: [...disabledSet] });
    await host.refreshConfig();
    if (jsonOut) stdout.write(`${JSON.stringify({ ok: true, id: key, mode: "disabled-desktop-override" }, null, 2)}\n`);
    else stdout.write(`桌面 settings.json 为只读，已在 CLI 侧禁用 MCP 服务器：${key}\n`);
    return EXIT_CODES.OK;
  }

  if (sub === "enable" || sub === "disable") {
    const target = parsed.positionals[0];
    if (!target) {
      stderr.write(`用法：dyw mcp ${sub} <idOrName>\n`);
      return EXIT_CODES.USAGE;
    }
    const matched = allConfigured.find((s: any) => String(s?.id || s?.name) === target || String(s?.name) === target);
    if (!matched) {
      stderr.write(`未找到 MCP 服务器：${target}\n`);
      return EXIT_CODES.ERROR;
    }
    const enabled = sub === "enable";
    const key = String(matched.id || matched.name || target);
    const cfg = await readCliConfig(host.userDataDir);
    const list = Array.isArray(cfg.mcpServers) ? [...cfg.mcpServers] : [];
    const cliIdx = list.findIndex((s: any) => String(s?.id || s?.name) === key || String(s?.name) === target);
    if (cliIdx >= 0) {
      list[cliIdx] = { ...list[cliIdx], enabled };
    }
    const disabledSet = new Set(Array.isArray(cfg.disabledMcpIds) ? cfg.disabledMcpIds : []);
    if (enabled) {
      disabledSet.delete(key);
      disabledSet.delete(target);
    } else if (cliIdx < 0) {
      disabledSet.add(key);
    }
    await writeCliConfig(host.userDataDir, {
      ...cfg,
      ...(cliIdx >= 0 ? { mcpServers: list } : {}),
      disabledMcpIds: [...disabledSet],
    });
    await host.refreshConfig();
    if (jsonOut) stdout.write(`${JSON.stringify({ ok: true, id: key, enabled }, null, 2)}\n`);
    else stdout.write(`已${enabled ? "启用" : "停用"} MCP 服务器：${key}\n`);
    return EXIT_CODES.OK;
  }

  if (sub === "test") {
    const targetId = parsed.positionals[0];
    const pool = targetId
      ? enabledServers.filter((s: any) => s.id === targetId || s.name === targetId)
      : enabledServers;
    if (targetId && !pool.length) {
      stderr.write(`未找到已启用的 MCP 服务器：${targetId}\n`);
      return EXIT_CODES.ERROR;
    }
    const results: any[] = [];
    for (const s of pool) {
      try {
        const client = await host.mcp.getClient(s);
        results.push({
          id: s.id || s.name,
          name: s.name || s.id,
          ok: true,
          toolCount: Array.isArray(client.tools) ? client.tools.length : 0,
        });
      } catch (err: any) {
        results.push({
          id: s.id || s.name,
          name: s.name || s.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (jsonOut) {
      stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    } else if (!results.length) {
      stdout.write("没有可测试的 MCP 服务器。\n");
    } else {
      for (const r of results) {
        stdout.write(r.ok ? `[OK] ${r.name}：${r.toolCount} 个工具\n` : `[FAIL] ${r.name}：${r.error}\n`);
      }
    }
    return results.some((r) => !r.ok) ? EXIT_CODES.ERROR : EXIT_CODES.OK;
  }

  stderr.write(`未知 mcp 子命令：${sub}（支持：list | add | remove | enable | disable | test）\n`);
  return EXIT_CODES.USAGE;
}

export async function runAuditCommand(
  parsed: ParsedCliArgs,
  host: HeadlessHost,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): Promise<number> {
  const sub = parsed.subcommand || "list";
  const jsonOut = wantJson(parsed);
  const auditFile = host.ctx.audit.file();

  let lines: string[] = [];
  try {
    const raw = await fs.readFile(auditFile, "utf8");
    lines = raw.split(/\r?\n/).filter(Boolean);
  } catch (err: any) {
    if (err?.code !== "ENOENT") throw err;
  }

  const records = lines
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  const sinceRaw = typeof parsed.commandFlags.since === "string" ? parsed.commandFlags.since : "";
  const filtered = sinceRaw
    ? records.filter((r: any) => String(r?.time || "") >= sinceRaw)
    : records;

  if (sub === "list") {
    const limit = Math.max(1, Number(parsed.commandFlags.limit) || 30);
    const slice = filtered.slice(-limit);
    if (jsonOut) {
      stdout.write(`${JSON.stringify(slice, null, 2)}\n`);
    } else if (!slice.length) {
      stdout.write("暂无审计记录。\n");
    } else {
      for (const r of slice) {
        stdout.write(`[${r.time || ""}] ${r.decision || ""} · ${r.tool || ""} · ${r.summary || ""}\n`);
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "export") {
    const fmt = String(parsed.commandFlags.format || (jsonOut ? "json" : "jsonl")).toLowerCase();
    if (fmt === "json") {
      stdout.write(`${JSON.stringify(filtered, null, 2)}\n`);
    } else if (fmt === "jsonl") {
      for (const r of filtered) {
        stdout.write(`${JSON.stringify(r)}\n`);
      }
    } else {
      stderr.write(`不支持的审计导出格式：${fmt}（可选：jsonl | json）\n`);
      return EXIT_CODES.USAGE;
    }
    return EXIT_CODES.OK;
  }

  stderr.write(`未知 audit 子命令：${sub}（支持：list | export）\n`);
  return EXIT_CODES.USAGE;
}
