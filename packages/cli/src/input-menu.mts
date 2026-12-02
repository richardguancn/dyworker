import readline from "node:readline";
import { MODEL_TOTAL_IMAGES_MAX_CHARS } from "../../../electron/local-image.mts";
import { activeReference, listReferenceCandidates, type ReferenceCandidate, type ReferenceSession } from "./references.mts";
import { DISABLE_TERMINAL_PASTE, ENABLE_TERMINAL_PASTE, TerminalPasteInput } from "./terminal-paste.mts";

const FOLD_PASTE_CHARS = 1000;
const pasteMarkerPattern = /\[已粘贴 #\d+ · \d+ 行\]/g;
const imageMarkerPattern = /\[图片 #\d+\]/g;

type SlashCommand = { name: string; description: string; args?: string; detail?: string };

const slashCommands: ReadonlyArray<SlashCommand> = [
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

class MenuInput extends TerminalPasteInput {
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

export function createInputMenuReadline(
  source: TerminalInput,
  output: NodeJS.WritableStream & { columns?: number; rows?: number },
  options: Omit<readline.ReadLineOptions, "input" | "output" | "terminal">,
  menu: {
    promptKind: () => "main" | "continuation" | null;
    workspacePath: string;
    readSessions: () => Promise<ReferenceSession[]>;
    readClipboardImage: () => Promise<string | null>;
  },
) {
  // 先让 readline 解析按键，菜单只拦截自己用到的键。其余按键交给 readline 编辑或查历史。
  const input = new MenuInput(source);
  const rl = readline.createInterface({ ...options, input, output, terminal: true });
  let menuRows = 0;
  let selected = 0;
  let selectedPrefix = "";
  let movedSelection = false;
  let dismissedLine: string | null = null;
  let sessions: ReferenceSession[] = [];
  let requestedSessions = false;
  let closed = false;
  let pasting = false;
  let readingClipboard = false;
  let clipboardNotice = "";
  let pendingEnter: (() => boolean) | undefined;
  const pastedBlocks = new Map<string, string>();
  const pastedImages = new Map<string, string>();
  let cachedReferences: { line: string; matches: ReferenceCandidate[] } | undefined;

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

  const candidates = (): { matches: SlashCommand[]; kind: "slash" } | { matches: ReferenceCandidate[]; kind: "reference"; start: number } | undefined => {
    const prompt = menu.promptKind();
    if (!prompt || pasting || rl.line === dismissedLine || rl.cursor !== rl.line.length) return;
    const reference = activeReference(rl.line);
    if (reference) {
      if (!requestedSessions && !reference.quoted && !reference.query.includes("/")) {
        requestedSessions = true;
        void menu.readSessions().then((items) => {
          if (closed) return;
          sessions = items;
          cachedReferences = undefined;
          selectedPrefix = "";
          clearMenu();
          drawMenu();
        }).catch(() => {});
      }
      if (cachedReferences?.line !== rl.line) {
        cachedReferences = { line: rl.line, matches: listReferenceCandidates(menu.workspacePath, reference, sessions) };
      }
      const { matches } = cachedReferences;
      if (rl.line !== selectedPrefix) {
        selectedPrefix = rl.line;
        selected = Math.max(0, matches.findIndex(({ token }) => token === rl.line.slice(reference.start)));
        movedSelection = false;
      }
      return { matches, kind: "reference", start: reference.start };
    }
    if (prompt !== "main" || rl.getCursorPos().rows > 0) return;
    const matches = matchSlashCommands(rl.line);
    if (rl.line !== selectedPrefix) {
      selectedPrefix = rl.line;
      selected = Math.max(0, matches.findIndex(({ name }) => name === rl.line.toLowerCase()));
      movedSelection = false;
    }
    return { matches, kind: "slash" };
  };

  const drawRows = (lines: string[]) => {
    if (!lines.length) return;
    const columns = output.columns || 80;
    const { cols } = rl.getCursorPos();
    output.write(`\r\n${lines.map((line) => fitTerminalLine(line, columns)).join("\r\n")}`);
    readline.moveCursor(output, 0, -lines.length);
    readline.cursorTo(output, cols);
    menuRows = lines.length;
  };

  const drawMenu = () => {
    if (clipboardNotice) {
      drawRows([clipboardNotice]);
      return;
    }
    const current = candidates();
    if (!current) return;
    const { matches } = current;
    const limit = Math.min(7, (output.rows || 24) - 2, matches.length);
    if (limit <= 0) return;
    const start = Math.min(Math.max(0, selected - limit + 1), matches.length - limit);
    const lines = matches.slice(start, start + limit).map((item, index) => {
      const label = "kind" in item
        ? `[${item.kind}] ${item.name}${item.description ? `  ${item.description}` : ""}`
        : `${item.name.padEnd(9)}  ${item.description}`;
      return `${start + index === selected ? ">" : " "} ${label.replace(/[\p{Cc}\p{Cf}]/gu, " ")}`;
    });
    drawRows(lines);
  };

  input.onPasteStart = () => {
    pasting = true;
    clearMenu();
  };
  input.onPasteEnd = (text) => {
    pasting = false;
    if (!text) return;
    if (text.length < FOLD_PASTE_CHARS && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(text)) {
      rl.write(text);
    } else {
      const lines = text.split(/[\n\u2028\u2029]/).length;
      let index = pastedBlocks.size + 1;
      let marker = `[已粘贴 #${index} · ${lines} 行]`;
      while (rl.line.includes(marker) || pastedBlocks.has(marker)) {
        marker = `[已粘贴 #${++index} · ${lines} 行]`;
      }
      pastedBlocks.set(marker, text);
      rl.write(marker);
    }
    dismissedLine = null;
    drawMenu();
  };

  const removePasteBlock = (key: readline.Key): boolean => {
    const backspace = key.name === "backspace" || (key.ctrl && key.name === "h");
    if (!backspace && key.name !== "delete") return false;
    const position = rl.cursor - (backspace ? 1 : 0);
    for (const marker of [...pastedBlocks.keys(), ...pastedImages.keys()]) {
      const start = rl.line.indexOf(marker);
      if (start < 0 || position < start || position >= start + marker.length) continue;
      const before = rl.line.slice(0, start);
      const after = rl.line.slice(start + marker.length);
      rl.write(null, { name: "end" });
      rl.write(null, { ctrl: true, name: "u" });
      if (after) rl.write(after);
      rl.write(null, { name: "home" });
      if (before) rl.write(before);
      return true;
    }
    return false;
  };

  const pasteImage = async () => {
    readingClipboard = true;
    try {
      const image = await menu.readClipboardImage();
      if (closed) return;
      if (!image) throw new Error("剪贴板里没有可用图片。");
      const attachedSize = [...pastedImages].reduce((size, [marker, value]) =>
        size + (rl.line.includes(marker) ? value.length : 0), 0);
      if (attachedSize + image.length > MODEL_TOTAL_IMAGES_MAX_CHARS) throw new Error("这条消息的图片过多或过大。");
      let index = pastedImages.size + 1;
      let marker = `[图片 #${index}]`;
      while (rl.line.includes(marker) || pastedImages.has(marker)) marker = `[图片 #${++index}]`;
      clearMenu();
      pastedImages.set(marker, image);
      rl.write(marker);
      if (pendingEnter) pendingEnter();
      else drawMenu();
    } catch (error) {
      if (closed) return;
      clearMenu();
      clipboardNotice = error instanceof Error ? error.message.replace(/[\p{Cc}\p{Cf}]/gu, " ") : "无法读取剪贴板图片。";
      drawMenu();
    } finally {
      readingClipboard = false;
      pendingEnter = undefined;
    }
  };

  input.handleKey = (key, forward) => {
    clearMenu();
    clipboardNotice = "";
    if (menu.promptKind() && key.name === "v" && !key.shift && (key.ctrl || key.meta)) {
      if (!readingClipboard) void pasteImage();
      return true;
    }
    if (readingClipboard && (key.name === "return" || key.name === "enter") && !key.ctrl && !key.meta && !key.shift) {
      pendingEnter = forward;
      return true;
    }
    if (key.name === "escape" || (key.ctrl && key.name === "c")) pendingEnter = undefined;
    if (removePasteBlock(key)) {
      drawMenu();
      return true;
    }
    if (key.name === "tab" && !key.shift) dismissedLine = null;
    const current = candidates();
    if (current?.matches.length && !key.ctrl && !key.meta && !key.shift) {
      const { matches } = current;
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
        case "tab":
        case "return":
        case "enter": {
          const tab = key.name === "tab";
          if (current.kind === "reference") {
            const { token } = current.matches[selected];
            const typed = rl.line.slice(current.start);
            if (!tab && !movedSelection && typed === token) break;
            if (token.startsWith(typed)) {
              rl.write(`${token.slice(typed.length)} `);
            } else {
              const prefix = rl.line.slice(0, current.start);
              rl.write(null, { ctrl: true, name: "u" });
              rl.write(`${prefix}${token} `);
            }
            return true;
          }
          const command = current.matches[selected];
          const rest = command.name.slice(rl.line.length);
          if (tab) {
            rl.write(`${rest} `);
            return true;
          }
          if (rl.line === "/" && !movedSelection) break;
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
  rl.on("history", (history: string[]) => {
    // 会话会保留完整的消息，快捷输入历史无需记录占位符或重复保存大段材料。
    if (history[0] && [...pastedBlocks.keys(), ...pastedImages.keys()].some((marker) => history[0].includes(marker))) history.shift();
  });
  output.on("resize", onResize);
  source.on("error", onError);
  rl.on("close", () => {
    closed = true;
    clearMenu();
    output.write(DISABLE_TERMINAL_PASTE);
    input.handleKey = undefined;
    source.unpipe(input);
    source.off("error", onError);
    output.off("resize", onResize);
    input.destroy();
  });
  output.write(ENABLE_TERMINAL_PASTE);
  source.pipe(input);
  return {
    rl,
    readDraft(raw: string) {
      const text = raw.replace(pasteMarkerPattern, (marker) => pastedBlocks.get(marker) ?? marker);
      const images = [...new Set(raw.match(imageMarkerPattern) || [])].flatMap((marker) => {
        const image = pastedImages.get(marker);
        return image ? [image] : [];
      });
      pastedBlocks.clear();
      pastedImages.clear();
      return { raw, text, clipboardImages: images };
    },
  };
}
