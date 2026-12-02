import path from "node:path";
import { normalizeApprovalMode } from "../../../../electron/settings.mts";
import { EXIT_CODES, type ParsedCliArgs } from "../args.mts";
import { readCliConfig, writeCliConfig, type CliConfigFile } from "../credentials.mts";
import { cliConfigPath, cliCredentialsPath, desktopSettingsPath } from "../paths.mts";

const CONFIG_KEYS = new Set([
  "endpoint",
  "model",
  "profile",
  "approvalMode",
  "reasoningEffort",
  "runtime",
  "maxTurns",
  "browserCdp",
  "computerUse",
  "mountPlugins",
  "serveHost",
  "servePort",
]);

function coerceConfigValue(key: string, raw: string): any {
  if (key === "approvalMode") return normalizeApprovalMode(raw);
  if (key === "reasoningEffort") {
    const v = raw.trim().toLowerCase();
    if (!["", "low", "medium", "high"].includes(v)) throw new Error("reasoningEffort 仅支持 low | medium | high");
    return v;
  }
  if (key === "runtime") {
    const v = raw.trim().toLowerCase();
    if (v !== "native" && v !== "dsh") throw new Error(`runtime 仅支持 native 或 dsh`);
    return v;
  }
  if (key === "maxTurns") {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) throw new Error("maxTurns 必须为正整数");
    return n;
  }
  if (key === "servePort") {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error("servePort 必须为 1-65535 之间的整数");
    return n;
  }
  if (key === "browserCdp" || key === "computerUse" || key === "mountPlugins") {
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    throw new Error(`${key} 仅支持 true 或 false`);
  }
  return raw.trim();
}

export async function runConfigCommand(
  parsed: ParsedCliArgs,
  context: {
    userDataDir: string;
    stdout?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream;
  },
): Promise<number> {
  const stdout = context.stdout || process.stdout;
  const stderr = context.stderr || process.stderr;
  const sub = parsed.subcommand || "list";
  const jsonOut = parsed.flags.jsonFlag || parsed.flags.outputFormat === "json";

  if (sub === "path") {
    const paths = {
      userDataDir: context.userDataDir,
      cliConfig: cliConfigPath(context.userDataDir),
      cliCredentials: cliCredentialsPath(context.userDataDir),
      desktopSettingsReadOnly: desktopSettingsPath(context.userDataDir),
      sessionsDir: path.join(context.userDataDir, "sessions"),
      skillsFile: path.join(context.userDataDir, "skills.json"),
      memoryWikiDir: path.join(context.userDataDir, "memory-wiki"),
      rulesFile: path.join(context.userDataDir, "standing-rules.json"),
      auditFile: path.join(context.userDataDir, "audit.jsonl"),
    };
    if (jsonOut) {
      stdout.write(`${JSON.stringify(paths, null, 2)}\n`);
    } else {
      for (const [k, v] of Object.entries(paths)) {
        stdout.write(`${k}: ${v}\n`);
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "list") {
    const cfg = await readCliConfig(context.userDataDir);
    if (jsonOut) {
      stdout.write(`${JSON.stringify(cfg, null, 2)}\n`);
    } else {
      const entries = Object.entries(cfg);
      if (!entries.length) {
        stdout.write("cli-config.json 暂无配置项。\n");
      } else {
        for (const [k, v] of entries) {
          stdout.write(`${k} = ${JSON.stringify(v)}\n`);
        }
      }
    }
    return EXIT_CODES.OK;
  }

  if (sub === "get") {
    const key = parsed.positionals[0];
    if (!key) {
      stderr.write("用法：dyw config get <key>\n");
      return EXIT_CODES.USAGE;
    }
    const cfg = await readCliConfig(context.userDataDir);
    const val = (cfg as any)[key];
    if (jsonOut) {
      stdout.write(`${JSON.stringify({ key, value: val ?? null }, null, 2)}\n`);
    } else {
      stdout.write(`${val === undefined ? "" : String(val)}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "set") {
    const [key, value] = parsed.positionals;
    if (!key || value === undefined) {
      stderr.write(`用法：dyw config set <key> <value>\n可选键：${[...CONFIG_KEYS].join(", ")}\n`);
      return EXIT_CODES.USAGE;
    }
    if (!CONFIG_KEYS.has(key)) {
      stderr.write(`不支持的配置项：${key}\n可选键：${[...CONFIG_KEYS].join(", ")}\n`);
      return EXIT_CODES.USAGE;
    }
    let coerced: any;
    try {
      coerced = coerceConfigValue(key, value);
    } catch (err: any) {
      stderr.write(`${err.message}\n`);
      return EXIT_CODES.USAGE;
    }
    const cfg: CliConfigFile = await readCliConfig(context.userDataDir);
    (cfg as any)[key] = coerced;
    const savedPath = await writeCliConfig(context.userDataDir, cfg);
    if (jsonOut) {
      stdout.write(`${JSON.stringify({ ok: true, key, value: coerced, file: savedPath }, null, 2)}\n`);
    } else {
      stdout.write(`已设置 ${key} = ${JSON.stringify(coerced)}（${savedPath}）\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "unset" || sub === "delete" || sub === "rm") {
    const key = parsed.positionals[0];
    if (!key) {
      stderr.write(`用法：dyw config unset <key>\n可选键：${[...CONFIG_KEYS].join(", ")}\n`);
      return EXIT_CODES.USAGE;
    }
    if (!CONFIG_KEYS.has(key)) {
      stderr.write(`不支持的配置项：${key}\n可选键：${[...CONFIG_KEYS].join(", ")}\n`);
      return EXIT_CODES.USAGE;
    }
    const cfg: CliConfigFile = await readCliConfig(context.userDataDir);
    const existed = Object.prototype.hasOwnProperty.call(cfg, key);
    delete (cfg as any)[key];
    const savedPath = await writeCliConfig(context.userDataDir, cfg);
    if (jsonOut) {
      stdout.write(`${JSON.stringify({ ok: true, key, removed: existed, file: savedPath }, null, 2)}\n`);
    } else {
      stdout.write(existed ? `已清除配置项 ${key}（${savedPath}）\n` : `配置项 ${key} 当前未设置。\n`);
    }
    return EXIT_CODES.OK;
  }

  stderr.write(`未知 config 子命令：${sub}（支持：list | get | set | unset | path）\n`);
  return EXIT_CODES.USAGE;
}
