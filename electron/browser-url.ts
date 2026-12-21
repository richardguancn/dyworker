// 用户和助手打开网页时共用地址补全规则。本地开发站点通常只提供 HTTP。
export function normalizeBrowserInput(input: string): string {
  const raw = input.trim();
  if (!raw || /^[a-z][a-z\d+.-]*:\/\//i.test(raw)) return raw;

  const hostEnd = raw.search(/[/?#]/);
  const head = hostEnd === -1 ? raw : raw.slice(0, hostEnd);
  const tail = hostEnd === -1 ? "" : raw.slice(hostEnd);
  const bareIpv6 = !head.startsWith("[") && (head.match(/:/g) || []).length > 1;
  const normalized = bareIpv6 ? `[${head}]${tail}` : raw;

  let host: string;
  try {
    host = new URL(`http://${normalized}`).hostname.toLowerCase().replace(/^\[|\]$|\.$/g, "");
  } catch {
    return raw;
  }

  // IPv6 环回、IPv4 映射、链路本地与 ULA 私网。
  const ipv6Local = host.includes(":") && (host.startsWith(":") || /^(fe[89ab]|fc|fd)/.test(host));
  const isLocal =
    host === "localhost" || /\.(?:localhost|local|test|internal|lan|home\.arpa)$/.test(host)
    || ipv6Local
    || /^(?:0|10|127)\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || /^169\.254\./.test(host)
    || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
    || (!host.includes(".") && !host.includes(":"));
  return `${isLocal ? "http" : "https"}://${normalized}`;
}
