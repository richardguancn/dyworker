import { isSyntheticToolImageContext, messageText } from "./messages.mts";
import { getBrowserUseGuidance, getDesktopUseGuidance } from "../host/computer-use-guidance.mts";

// 仅决定首轮提供哪些 *已注册* 工具，不访问账户、不打开页面，也不将历史观察视为当前授权。
type Surface = "desktop" | "browser";
export function requestedSurface(conversation: any[]): Surface | undefined {
  for (let i = conversation.length - 1; i >= 0; i--) {
    const turn = conversation[i];
    if (turn?.role !== "user" || isSyntheticToolImageContext(turn)) continue;
    const query = messageText(turn).trim().slice(0, 3000);
    // 只顺着明显的续办与补充向前回溯，普通新任务不能继承旧站点。
    const offline = /本地|离线|附件|截图|截圖|图片|照片|\.html?\b|\.(?:csv|xlsx?|pdf|png|jpe?g)\b|\b(?:offline|local|screenshots?|attachments?)\b/i.test(query)
      || (Array.isArray(turn.content) && turn.content.some(part => ["image_url", "input_image"].includes(part?.type)));
    if (/不要(?:再)?(?:登录|联网|打开|访问)|无需联网|只(?:查|看|用|读)文件|do not (?:open|visit|browse)/i.test(query)) return;
    const direct = /(?:打开|登录|访问|切换到|操作|进入|前往|open\b|log in\b|visit\b|go to\b|navigate to\b)/i.test(query);
    const liveSource = /https?:\/\/|(?:登录|访问|前往|切换到)|(?:打开|在|使用)\s*(?:网站|网页|浏览器|桌面应用|当前窗口)|\b(?:visit|online|live|browser|website)\b/i.test(query);
    if (offline && !liveSource) return;
    const inspect = direct || /查|看下|看看|帮我看|核对|导出|翻页|点击|填写|检索|\b(?:find|check|show|get|export|click|fill|inspect)\b/i.test(query);
    if (inspect) {
      if (/桌面应用|当前窗口|桌面客户端|正在运行的应用|前台窗口|(?:在|用|切换到)\s*(?:访达|Finder|Safari|记事本|Notepad)|\b(?:desktop app|active window|foreground app)\b/i.test(query)) return "desktop";
      if (/https?:\/\/|网站|網頁|网页|浏览器|瀏覽器|管理后台|\b(?:app\s*store\s*connect|google play console|website|browser|dashboard|web page)\b/i.test(query)
        || (/\bapp\s*store\b/i.test(query) && /下载|安装量|销售|营收|评论|地区|数据|\b(?:downloads?|sales|analytics|reviews?)\b/i.test(query))) return "browser";
    }
    if (offline || !/^(?:(?:请\s*)?(?:继续|接着|接著|续跑)|还要|还有|再加|补充|另外还|(?:please\s+)?(?:continue|resume|carry on|also include)\b)/i.test(query)) return;
  }
}

export const batchReadLimit = 4;

export function semanticGuidance(locale: string, surface: Surface | undefined, available: boolean) {
  const zh = locale.startsWith("zh");
  const lines = [zh
    ? "独立且参数已知的只读操作，在同一回复内并列发出多个工具调用，不要每读一项就等一轮。审批、写入、依赖结果的操作和同一界面的交互必须有序。"
    : "Issue independent reads with known inputs as multiple tool calls in one response. Keep approvals, effects, dependent steps and interactions with the same UI ordered."];
  lines.push(zh
    ? "凡有 HTML、代码、表格或原始文本可读时，直接 read_file 或脚本解析，禁止截图后调 view_image 读字/数据。仅在非文本扫描件、设计排版视觉自检或用户指定分析图片时用 view_image（同轮最多 " + batchReadLimit + " 张），避免逐图裁剪；向用户展示图片直接用 Markdown 路径。旧画面不能证明实时状态。"
    : "Read HTML, code, tables, and plain text directly via read_file or scripts—never render screenshots to read text/data with view_image. Use view_image only for non-text scans, visual design/layout checks, or user-requested image analysis (up to " + batchReadLimit + " per turn), and show images to users via Markdown links. Old images do not prove live state.");
  if (!surface) return lines.join("\n");
  if (!available) {
    lines.push(zh
      ? "当前任务未提供 " + surface + " 操作工具。需要实时操作且无其他已授权专用工具时，明确说明工具不可用，不要改用命令截屏或猜测结果。"
      : "The " + surface + " toolset is unavailable. When live access is required and no authorized alternative exists, report that limitation. Do not substitute shell screenshots or guesses.");
  } else {
    lines.push(zh
      ? "需要实时查询时，优先用已授权的专用接口、网页正文/元素或桌面控件；按需核对最新观察。只有无可读内容、坐标操作或视觉核验才显式请求截图，不用命令循环截屏。"
      : "For live queries use an authorized API, page text/elements or desktop controls and fresh observations. Request images only for missing semantics, coordinates or visual checks; avoid shell screenshot loops.");
    lines.push(surface === "browser" ? getBrowserUseGuidance(locale) : getDesktopUseGuidance(locale));
  }
  return lines.join("\n");
}
