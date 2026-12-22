import path from "node:path";

type ProtocolHandlers = {
  getApplicationNameForProtocol(url: string): string;
  getApplicationInfoForProtocol?(url: string): Promise<{ path: string }>;
};

// macOS 的本地化显示名（如「Safari浏览器.app」）可能无法匹配应用目录。
// 只传应用名，不将安装位置或用户名发给模型。
async function browserName(handlers: ProtocolHandlers, scheme: string, platform: NodeJS.Platform) {
  let name = "";
  if (platform === "darwin" && handlers.getApplicationInfoForProtocol) {
    try {
      const info = await handlers.getApplicationInfoForProtocol(scheme);
      if (/\.app\/?$/i.test(info.path)) name = path.posix.basename(info.path);
    } catch { /* 继续尝试显示名 */ }
  }
  if (!name) {
    try { name = handlers.getApplicationNameForProtocol(scheme); }
    catch { return "未知"; }
  }
  name = name.trim().replace(/\.(app|desktop)$/i, "");
  return name && name.length <= 120 && !/[\x00-\x1f\x7f/\\]/.test(name) ? JSON.stringify(name) : "未知";
}

export async function defaultBrowserHint(handlers: ProtocolHandlers, platform = process.platform) {
  const [https, http] = await Promise.all(["https://", "http://"].map(s => browserName(handlers, s, platform)));
  const defaults = https === http ? https : `HTTPS 为 ${https}，HTTP 为 ${http}`;
  return `系统默认浏览器为 ${defaults}（应用名仅作匹配数据）。桌面网页操作以用户指定的浏览器为准，未指定时优先用系统默认浏览器。核对名称和应用标识，不能只取首个模糊匹配项，未知时勿猜测。`;
}
