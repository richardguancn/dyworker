import { CLI_VERSION } from "./version.mts";
export const EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  APPROVAL_DENIED: 3,
  INTERRUPTED: 130,
} as const;

export type OutputFormat = "text" | "json" | "stream-json";

export interface GlobalCliFlags {
  help: boolean;
  version: boolean;
  cd?: string;
  home?: string;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  profile?: string;
  approval?: string;
  runtime?: "native" | "dsh";
  skill?: string;
  maxTurns?: number;
  outputFormat: OutputFormat;
  jsonFlag: boolean;
  noColor: boolean;
  browserCdp: boolean;
  computerUse: boolean;
  printPrompt?: string;
  hasPrintFlag: boolean;
  continueSession: boolean;
  resumeFlag: boolean;
  resumeId?: string;
  images: string[];
  outputFile?: string;
  outputSchema?: string;
  atifOut?: string;
  goal: boolean;
  reasoningEffort?: "low" | "medium" | "high";
  addDirs: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  mountPlugins: boolean;
  noSensitivePathGuard: boolean;
}

export interface ParsedCliArgs {
  command: string;
  subcommand: string;
  positionals: string[];
  flags: GlobalCliFlags;
  commandFlags: Record<string, string | boolean>;
  error?: string;
}

const KNOWN_COMMANDS = new Set([
  "exec",
  "run",
  "auth",
  "channel",
  "config",
  "doctor",
  "models",
  "sessions",
  "skill",
  "memory",
  "rules",
  "mcp",
  "audit",
  "schedule",
  "hooks",
  "plugin",
  "completion",
  "upgrade",
  "serve",
  "mcp-serve",
]);

const VALUE_FLAGS = new Set([
  "-C",
  "--cd",
  "--home",
  "-m",
  "--model",
  "--base-url",
  "--api-key",
  "--profile",
  "-a",
  "--approval",
  "--runtime",
  "--skill",
  "--max-turns",
  "--output-format",
  "-i",
  "--image",
  "-o",
  "--output-file",
  "--output-schema",
  "--atif-out",
  "--reasoning-effort",
  "--add-dir",
  "--allowed-tools",
  "--disallowed-tools",
  "--host",
  "--port",
  "--token",
  "--format",
  "--category",
  "--scope",
  "--kind",
  "--tool",
  "--pattern",
  "--label",
  "--limit",
  "--since",
  "--name",
  "--prompt",
  "--recurrence",
  "--next-run",
  "--library",
  "--path",
  "--command",
  "--action",
  "--message",
  "--webhook-url",
  "--webhook-secret",
  "--cors-origin",
  "--transport",
  "--url",
  "--args",
  "--env",
  "--id",
  "--app-id",
  "--app-secret",
  "--user-id",
  "--registry",
  "--package",
]);

const BOOLEAN_COMMAND_FLAGS = new Set([
  "--probe",
  "--remote",
  "--scheduler",
  "--channels",
  "--allow-insecure-no-auth",
  "--allow-private-webhooks",
  "--default",
  "--allow-writes",
  "--disable",
  "--qr",
]);

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const flags: GlobalCliFlags = {
    help: false,
    version: false,
    outputFormat: "text",
    jsonFlag: false,
    noColor: false,
    browserCdp: false,
    computerUse: false,
    hasPrintFlag: false,
    continueSession: false,
    resumeFlag: false,
    images: [],
    goal: false,
    addDirs: [],
    mountPlugins: false,
    noSensitivePathGuard: false,
  };
  const commandFlags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  let error: string | undefined;

  const takeValue = (raw: string, i: number): { value: string; nextIndex: number } | null => {
    const eq = raw.indexOf("=");
    if (eq > 0 && raw.startsWith("--")) {
      return { value: raw.slice(eq + 1), nextIndex: i };
    }
    if (i + 1 >= argv.length) return null;
    return { value: argv[i + 1], nextIndex: i + 1 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      flags.version = true;
      continue;
    }
    if (arg === "--no-color") {
      flags.noColor = true;
      continue;
    }
    if (arg === "--browser-cdp") {
      flags.browserCdp = true;
      continue;
    }
    if (arg === "--computer-use") {
      flags.computerUse = true;
      continue;
    }
    if (arg === "--goal") {
      flags.goal = true;
      continue;
    }
    if (arg === "--plugins") {
      flags.mountPlugins = true;
      continue;
    }
    if (arg === "--no-sensitive-path-guard") {
      flags.noSensitivePathGuard = true;
      continue;
    }
    if (arg === "-c" || arg === "--continue") {
      flags.continueSession = true;
      continue;
    }
    if (arg === "-r" || arg === "--resume") {
      flags.resumeFlag = true;
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        flags.resumeId = next;
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("--resume=")) {
      flags.resumeFlag = true;
      flags.resumeId = arg.slice("--resume=".length);
      continue;
    }
    if (arg === "-p" || arg === "--print") {
      flags.hasPrintFlag = true;
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        flags.printPrompt = next;
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("--print=")) {
      flags.hasPrintFlag = true;
      flags.printPrompt = arg.slice("--print=".length);
      continue;
    }
    if (arg === "--json") {
      flags.jsonFlag = true;
      flags.outputFormat = "json";
      continue;
    }
    if (BOOLEAN_COMMAND_FLAGS.has(arg)) {
      commandFlags[arg.slice(2)] = true;
      continue;
    }

    const flagName = arg.startsWith("--") && arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    if (VALUE_FLAGS.has(flagName)) {
      const taken = takeValue(arg, i);
      if (!taken) {
        error = `参数 ${flagName} 缺少值`;
        break;
      }
      i = taken.nextIndex;
      const val = taken.value;
      switch (flagName) {
        case "-C":
        case "--cd":
          flags.cd = val;
          break;
        case "--home":
          flags.home = val;
          break;
        case "-m":
        case "--model":
          flags.model = val;
          break;
        case "--base-url":
          flags.baseUrl = val;
          break;
        case "--api-key":
          flags.apiKey = val;
          break;
        case "--profile":
          flags.profile = val;
          break;
        case "-a":
        case "--approval":
          flags.approval = val;
          break;
        case "--runtime": {
          const norm = val.trim().toLowerCase();
          if (norm !== "native" && norm !== "dsh") {
            error = `不支持的 --runtime 值：${val}（可选：native | dsh）`;
          } else {
            flags.runtime = norm;
          }
          break;
        }
        case "--skill":
          flags.skill = val;
          break;
        case "--max-turns": {
          const n = Number(val);
          if (!Number.isInteger(n) || n <= 0) {
            error = `--max-turns 必须为正整数：${val}`;
          } else {
            flags.maxTurns = n;
          }
          break;
        }
        case "--output-format": {
          if (val !== "text" && val !== "json" && val !== "stream-json") {
            error = `不支持的 --output-format：${val}（可选：text | json | stream-json）`;
          } else {
            flags.outputFormat = val;
          }
          break;
        }
        case "-i":
        case "--image":
          flags.images.push(val);
          break;
        case "-o":
        case "--output-file":
          flags.outputFile = val;
          break;
        case "--output-schema":
          flags.outputSchema = val;
          break;
        case "--atif-out":
          flags.atifOut = val;
          break;
        case "--reasoning-effort": {
          const norm = val.trim().toLowerCase();
          if (norm !== "low" && norm !== "medium" && norm !== "high") {
            error = `不支持的 --reasoning-effort 值：${val}（可选：low | medium | high）`;
          } else {
            flags.reasoningEffort = norm;
          }
          break;
        }
        case "--add-dir":
          flags.addDirs.push(val);
          break;
        case "--allowed-tools":
          flags.allowedTools = val.split(",").map((s) => s.trim()).filter(Boolean);
          break;
        case "--disallowed-tools":
          flags.disallowedTools = val.split(",").map((s) => s.trim()).filter(Boolean);
          break;
        default:
          commandFlags[flagName.replace(/^--/, "")] = val;
          break;
      }
      if (error) break;
      continue;
    }

    if (arg.startsWith("-")) {
      error = `未知参数：${arg}`;
      break;
    }
    positionals.push(arg);
  }

  let command = "";
  let subcommand = "";
  let rest = [...positionals];

  const singleLayerCommands = new Set(["exec", "run", "doctor", "models", "serve", "mcp-serve", "completion", "upgrade"]);
  if (!flags.hasPrintFlag && rest.length > 0 && KNOWN_COMMANDS.has(rest[0])) {
    command = rest[0];
    rest = rest.slice(1);
    if (!singleLayerCommands.has(command)) {
      subcommand = rest[0] || "";
      if (subcommand) rest = rest.slice(1);
    }
  } else if (flags.hasPrintFlag) {
    command = "print";
  } else {
    command = "repl";
  }

  return {
    command,
    subcommand,
    positionals: rest,
    flags,
    commandFlags,
    ...(error ? { error } : {}),
  };
}

export function renderHelpText(): string {
  return `DYWorker CLI (dyw) v${CLI_VERSION} — 本地与服务器 AI 办公及自动化助手

用法：
  dyw [选项]                          进入交互式终端会话（REPL）
  dyw -p "<目标>" [选项]              非交互执行单次任务（支持 stdin 管道）
  dyw exec "<目标>" [选项]            同 dyw -p（别名：dyw run）
  dyw -c | -r [sessionId]             继续上次、或交互选择/恢复指定历史会话
  dyw <子命令> [参数]                 执行认证、配置、资产治理或服务命令

常用选项：
  -C, --cd <dir>                      指定工作区目录（默认当前目录）
      --home <dir>                    指定数据目录（默认复用桌面版 userData）
      --add-dir <dir>                 授权额外工作区外读写目录（可多次传入）
  -m, --model <id>                    指定模型名称
      --base-url <url>                指定 OpenAI 兼容端点地址
      --api-key <key>                 指定 API Key
      --profile <name>                使用桌面/CLI 已配置的模型档案
      --reasoning-effort <lvl>        推理强度：low | medium | high
  -a, --approval <mode>               审批模式：interactive|reviewer|auto|full-access|deny-changes
      --allowed-tools <csv>           仅允许调用指定工具（逗号分隔）
      --disallowed-tools <csv>        禁止调用指定工具（逗号分隔）
      --runtime <native|dsh>          运行引擎（默认 native）
      --skill <name>                  指定并注入工作模板/技能
  -i, --image <path>                  附带本地图片给视觉模型分析（可多次传入）
      --goal                          开启持续目标循环与自动验收
      --max-turns <n>                 限制最大模型思考轮数
  -o, --output-file <path>            将最终交付正文写入指定文件
      --output-schema <file>          按 JSON Schema 文件校验模型最终输出
      --atif-out <file>               将运行轨迹按 ATIF 格式写入指定 JSON 文件
      --output-format <fmt>           输出格式：text | json | stream-json
      --json                          等同于 --output-format json
      --browser-cdp                   启用外部 Chromium CDP 浏览器工具
      --computer-use                  启用本机桌面应用操作（Computer Use）
      --plugins                       挂载 Cordis 扩展插件宿主
      --no-sensitive-path-guard       关闭敏感路径守卫（仅限配合 -a full-access 在隔离容器评测中使用）
      --no-color                      禁用 ANSI 彩色输出
  -h, --help                          显示帮助
  -v, --version                       显示版本号

子命令：
  auth login | status | logout | channel <qq|feishu|wechat|remove>
  auth channel wechat --qr            在本机交互终端扫码授权微信 ClawBot
  channel run | status                启动纯渠道服务（不监听端口）或查看配置和绑定
  channel bind | unbind <qq|feishu|wechat>
  channel confirm <渠道> <回执码>      本机核对私聊回执，完成双向配对
  channel workspace-enable | workspace-disable <渠道>   在本机授权或撤销远程工作区
  config list | get | set | unset | path      管理 CLI 配置与查看共享数据目录路径
  models [--remote] [--json]          查看已配置档案及拉取远端可用模型
  doctor [--probe] [--json]           诊断环境、凭据来源、模型连通性、Python/Office 与 MCP
  sessions list | show <id> | export <id> | search <q> | delete <id>
  skill list | show <name> | run <name> | search <q> | install <slug> | enable|disable|remove <name>
  memory list | add <text> | search <q> | lint | consolidate | remove <id>
  rules list | add --kind <k> --tool <t> --pattern <p> | remove <id>
  hooks list | add --tool <t> --action block|require_approval | remove <idx>
  schedule list | add | enable <id> | disable <id> | remove <id> | trigger <id>
  plugin list | enable <id> | disable <id> | install <spec> | uninstall <spec>
  mcp list | add <name> | remove <id> | enable <id> | disable <id> | test [id]
  audit list [--limit N] | export [--since ISO] [--format jsonl|json]
  completion bash | zsh | fish        生成 Shell 自动补全脚本
  upgrade [--registry <url>] [--json] 检查 CLI 远端最新版本并提示升级方式
  serve [--host 127.0.0.1] [--port 4318] [--token <t>] [--scheduler] [--channels]
  mcp-serve                           以 stdio MCP Server 暴露 DYWorker 能力

环境变量（优先级：CLI 参数 > 环境变量 > cli-credentials/cli-config > 桌面 settings.json）：
  DYWORKER_API_KEY / OPENAI_API_KEY / DEEPSEEK_API_KEY
  DYWORKER_BASE_URL / OPENAI_BASE_URL
  DYWORKER_MODEL / DYWORKER_PROFILE / DYWORKER_REASONING_EFFORT
  DYWORKER_APPROVAL_MODE / DYWORKER_RUNTIME
  DYWORKER_HOME / DYWORKER_USER_DATA_DIR / DYWORKER_SERVE_TOKEN
  DYWORKER_ATIF_OUT / DYWORKER_BENCHMARK_SANDBOX
  DYWORKER_COMPUTER_USE / DYWORKER_COMPUTER_USE_DIR
  DYWORKER_FEISHU_APP_ID / DYWORKER_FEISHU_APP_SECRET
  DYWORKER_QQ_APP_ID / DYWORKER_QQ_APP_SECRET
  DYWORKER_WECHAT_TOKEN / DYWORKER_WECHAT_USER_ID / DYWORKER_WECHAT_BASE_URL
  NO_COLOR / DYWORKER_NO_COLOR
`;
}
