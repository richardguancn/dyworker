import semver from "semver";
import { EXIT_CODES, type ParsedCliArgs } from "../args.mts";

const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const DEFAULT_PACKAGE_NAME = "@dyworker/cli";

export async function runUpgradeCommand(
  parsed: ParsedCliArgs,
  context: {
    currentVersion: string;
    env?: Record<string, string | undefined>;
    stdout?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream;
    fetchImpl?: typeof fetch;
  },
): Promise<number> {
  const stdout = context.stdout || process.stdout;
  const stderr = context.stderr || process.stderr;
  const env = context.env || process.env;
  const jsonOut = parsed.flags.jsonFlag || parsed.flags.outputFormat === "json";
  const registry = String(
    parsed.commandFlags.registry
      || env.DYWORKER_NPM_REGISTRY
      || DEFAULT_REGISTRY,
  ).trim().replace(/\/+$/, "");
  const packageName = String(parsed.commandFlags.package || DEFAULT_PACKAGE_NAME).trim();
  const fetchImpl = context.fetchImpl || fetch;

  const url = `${registry}/${encodeURIComponent(packageName)}/latest`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  timer.unref?.();

  let payload: any = null;
  let errorMessage = "";
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!res.ok) {
      errorMessage = res.status === 404
        ? `远端源暂未发布 ${packageName}（HTTP 404：${registry}）`
        : `查询远端版本失败（HTTP ${res.status}）`;
    } else {
      payload = await res.json();
    }
  } catch (err: any) {
    errorMessage = err?.name === "AbortError"
      ? `查询远端版本超时：${registry}`
      : `查询远端版本失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    clearTimeout(timer);
  }

  const current = String(context.currentVersion || "0.0.0").trim();
  const latest = String(payload?.version || "").trim();

  if (errorMessage || !latest) {
    const errText = errorMessage || "远端返回中缺少 version 字段";
    const errOut = {
      ok: false,
      packageName,
      current,
      registry,
      error: errText,
    };
    if (jsonOut) stdout.write(`${JSON.stringify(errOut, null, 2)}\n`);
    else stderr.write(`检查更新失败：${errText}\n`);
    return EXIT_CODES.ERROR;
  }

  const validCurrent = semver.valid(current);
  const validLatest = semver.valid(latest);
  const updateAvailable = validCurrent && validLatest
    ? semver.gt(validLatest, validCurrent)
    : latest !== current;
  const upgradeCommand = `npm install -g ${packageName}@latest`;

  const result = {
    ok: true,
    packageName,
    registry,
    current,
    latest,
    updateAvailable,
    upgradeCommand,
  };

  if (jsonOut) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (updateAvailable) {
    stdout.write(`发现新版本：v${latest}（当前 v${current}）\n可执行升级命令：${upgradeCommand}\n`);
  } else {
    stdout.write(`当前已是最新版本（v${current}）。\n`);
  }
  return EXIT_CODES.OK;
}
