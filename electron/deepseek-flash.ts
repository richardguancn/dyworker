// V4.1-Flash-1214 是官方滚动版本，不是独立 API ID。只识别官方 HTTPS 主机，
// 不改第三方网关（可能使用带日期的独立部署名称）。兼容名仍可调用，保留已有档案和覆盖设置。
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
export const DEEPSEEK_FLASH = 'deepseek-flash';
const releaseNames = new Set(['deepseek-flash-1214', 'deepseek-v4.1-flash-1214']);
// 1017、第三方部署、旧 V4 档案保留各自原有行为，不做前缀猜测。
const flashNames = new Set([DEEPSEEK_FLASH, ...releaseNames]);

// 客户端只读策略（包括同名兼容端点），不据此推断模型版本、协议或视觉能力。
// [256K] 等只覆盖上下文窗口。不要把 1017 或历史 V4 档案纳入新策略。
export function preferSemanticObservation(settings?: { model?: string } | null): boolean {
  const model = String(settings?.model ?? '').trim().replace(/\s*\[\d+(?:\.\d+)?\s*[km]?\]$/i, '');
  return flashNames.has(model.toLowerCase());
}

export function isOfficialDeepSeekFlash(endpoint: string, bareModel: string): boolean {
  if (!flashNames.has(bareModel.toLowerCase())) return false;
  try {
    return new URL(endpoint).origin === 'https://api.deepseek.com';
  } catch {
    return false;
  }
}

export function deepSeekWireModel(endpoint: string, bareModel: string): string {
  return isOfficialDeepSeekFlash(endpoint, bareModel) && releaseNames.has(bareModel.toLowerCase())
    ? DEEPSEEK_FLASH : bareModel;
}
