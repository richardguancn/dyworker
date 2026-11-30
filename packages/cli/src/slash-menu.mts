import readline from "node:readline";
import { PassThrough } from "node:stream";

const slashCommands: ReadonlyArray<{ name: string; description: string; args?: string; detail?: string }> = [
  { name: "/help", description: "显示帮助" },
  { name: "/model", args: "[模型名]", description: "查看或临时切换当前会话模型" },
  { name: "/mode", args: "[模式]", description: "查看或切换审批模式", detail: "（interactive|reviewer|auto|full-access|deny-changes）" },
  { name: "/effort", args: "[low|medium|high]", description: "查看或切换推理强度" },
  { name: "/goal", args: "<目标>", description: "持续推进并验收目标" },
  { name: "/edit", args: "[草稿]", description: "用外置编辑器（$VISUAL/$EDITOR）撰写并发送提示词" },
  { name: "/image", args: "<路径> [提示词]", description: "附带本地图片提交给视觉模型分析" },
  { name: "/cost", description: "查看本会话累计用量、上下文占比与耗时" },
  { name: "/review", args: "[关注点]", description: "审查当前 Git 变更中的代码或文档" },
  { name: "/rewind", args: "[n]", description: "回退最近 n 轮对话（默认 1 轮）" },
  { name: "/skills", description: "列出当前工作区可用技能和工作模板" },
  { name: "/memory", args: "[add 文本|search 词]", description: "查看、新增或检索长期记忆" },
  { name: "/compact", description: "调用当前模型将早期对话压缩为语义摘要" },
  { name: "/resume", args: "[sessionId]", description: "列出或切换到历史会话" },
  { name: "/diff", description: "查看当前工作区 Git 变更摘要" },
  { name: "/status", description: "显示当前会话、工作区与模型状态" },
  { name: "/clear", description: "开启一个新的空白会话" },
  { name: "/exit", description: "退出 dyw" },
];

function matchSlashCommands(line: string) {
  if (!/^\/[a-z]*$/i.test(line)) return [];
  const prefix = line.toLowerCase();
  return slashCommands.filter(({ name }) => name.startsWith(prefix));
}

// 菜单使用 ASCII 和中文文本，给中文字符预留两列。
function terminalWidth(text: string): number {
  return text.length + (text.match(/[^\x00-\x7f]/g)?.length || 0);
}

function fitTerminalLine(text: string, columns: number): string {
  let width = 0;
  let end = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) <= 0x7f ? 1 : 2;
    if (width >= columns) break;
    end += ch.length;
  }
  return text.slice(0, end);
}

export function slashHelpText(): string {
  const labels = slashCommands.map(({ name, args }) => args ? `${name} ${args}` : name);
  const width = Math.max(...labels.map(terminalWidth));
  const lines = slashCommands.map(({ description, detail = "" }, index) => {
    const label = labels[index];
    return `  ${label}${" ".repeat(width - terminalWidth(label) + 2)}${description}${detail}`;
  });
  return ["可用斜杠命令：", ...lines, ""].join("\n");
}

export function completeSlashCommand(line: string): [string[], string] {
  return [matchSlashCommands(line).map(({ name }) => name), line];
}

type TerminalInput = NodeJS.ReadableStream & { setRawMode?: (enabled: boolean) => void };

class MenuInput extends PassThrough {
  handleKey?: (key: readline.Key, forward: () => boolean) => boolean;
  private readonly source: TerminalInput;

  constructor(source: TerminalInput) {
    super();
    this.source = source;
  }

  setRawMode(enabled: boolean) {
    this.source.setRawMode?.(enabled);
  }

  override emit(event: string | symbol, ...args: any[]): boolean {
    if (event === "keypress" && this.handleKey) {
      return this.handleKey(args[1] || {}, () => super.emit(event, ...args));
    }
    return super.emit(event, ...args);
  }
}

export function createSlashMenuReadline(
  source: TerminalInput,
  output: NodeJS.WritableStream & { columns?: number; rows?: number },
  options: Omit<readline.ReadLineOptions, "input" | "output" | "terminal">,
  canShowMenu: () => boolean,
): readline.Interface {
  // 先让 readline 解析按键，菜单只拦截自己用到的键。其余按键交给 readline 编辑或查历史。
  const input = new MenuInput(source);
  const rl = readline.createInterface({ ...options, input, output, terminal: true });
  let menuRows = 0;
  let selected = 0;
  let selectedPrefix = "";
  let movedSelection = false;
  let dismissedLine: string | null = null;

  const clearMenu = () => {
    if (!menuRows) return;
    const { cols } = rl.getCursorPos();
    readline.moveCursor(output, 0, 1);
    readline.cursorTo(output, 0);
    readline.clearScreenDown(output);
    readline.moveCursor(output, 0, -1);
    readline.cursorTo(output, cols);
    menuRows = 0;
  };

  const candidates = () => {
    if (!canShowMenu() || rl.line === dismissedLine || rl.cursor !== rl.line.length || rl.getCursorPos().rows > 0) {
      return [];
    }
    const matches = matchSlashCommands(rl.line);
    if (rl.line !== selectedPrefix) {
      selectedPrefix = rl.line;
      selected = Math.max(0, matches.findIndex(({ name }) => name === rl.line.toLowerCase()));
      movedSelection = false;
    }
    return matches;
  };

  const drawMenu = () => {
    const matches = candidates();
    const limit = Math.min(7, (output.rows || 24) - 2, matches.length);
    if (limit <= 0) return;
    const start = Math.min(Math.max(0, selected - limit + 1), matches.length - limit);
    const lines = matches.slice(start, start + limit).map(({ name, description }, index) =>
      fitTerminalLine(`${start + index === selected ? ">" : " "} ${name.padEnd(9)}  ${description}`, output.columns || 80),
    );
    const { cols } = rl.getCursorPos();
    output.write(`\r\n${lines.join("\r\n")}`);
    readline.moveCursor(output, 0, -lines.length);
    readline.cursorTo(output, cols);
    menuRows = lines.length;
  };

  input.handleKey = (key, forward) => {
    clearMenu();
    if (key.name === "tab" && !key.shift) dismissedLine = null;
    const matches = candidates();
    if (matches.length && !key.ctrl && !key.meta && !key.shift) {
      switch (key.name) {
        case "up":
        case "down": {
          const step = key.name === "down" ? 1 : -1;
          selected = (selected + step + matches.length) % matches.length;
          movedSelection = true;
          drawMenu();
          return true;
        }
        case "escape":
          dismissedLine = rl.line;
          return true;
        case "tab": {
          const command = matches[selected];
          rl.write(`${command.name.slice(rl.line.length)} `);
          return true;
        }
        case "return":
        case "enter": {
          if (rl.line === "/" && !movedSelection) break;
          const command = matches[selected];
          const rest = command.name.slice(rl.line.length);
          // 部分命令先补全，带必填参数的命令等用户补齐再执行。
          if ((!movedSelection && rest) || (movedSelection && command.args?.startsWith("<"))) {
            rl.write(`${rest} `);
            return true;
          }
          if (rest) rl.write(rest);
          break;
        }
      }
    }
    const previousLine = rl.line;
    if (key.ctrl && key.name === "c") dismissedLine = previousLine;
    const handled = forward();
    if (rl.line !== previousLine) {
      const readingHistory = key.name === "up" || key.name === "down" || (key.ctrl && (key.name === "p" || key.name === "n"));
      dismissedLine = readingHistory ? rl.line : null;
    }
    drawMenu();
    return handled;
  };

  const onResize = () => {
    // readline 在这个监听器前重画输入行并清理下方内容。
    menuRows = 0;
    drawMenu();
  };
  const onError = (error: Error) => input.emit("error", error);
  output.on("resize", onResize);
  source.on("error", onError);
  rl.on("close", () => {
    clearMenu();
    input.handleKey = undefined;
    source.unpipe(input);
    source.off("error", onError);
    output.off("resize", onResize);
    input.destroy();
  });
  source.pipe(input);
  return rl;
}
