import { execFile } from "node:child_process";
import { constants, existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverExternalCdpBrowsers } from "../../../../electron/browser-cdp-external.mts";
import { listServerModels } from "../../../../electron/agent/model-discovery.mts";
import { EXIT_CODES, type ParsedCliArgs } from "../args.mts";
import { discoverCliComputerUseServer, isComputerUseEnvEnabled } from "../computer-use.mts";
import { maskSecret, resolveRuntimeConfig } from "../credentials.mts";

function checkPython3(): Promise<{ ok: boolean; version: string }> {
  return new Promise((resolve) => {
    execFile("python3", ["--version"], { timeout: 3000 }, (err, stdout, stderr) => {
      if (err) return resolve({ ok: false, version: "" });
      resolve({ ok: true, version: String(stdout || stderr).trim() });
    });
  });
}

export async function runDoctorCommand(
  parsed: ParsedCliArgs,
  context: {
    userDataDir: string;
    env: Record<string, string | undefined>;
    stdout?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream;
    fetchImpl?: typeof fetch;
  },
): Promise<number> {
  const stdout = context.stdout || process.stdout;
  const jsonOut = parsed.flags.jsonFlag || parsed.flags.outputFormat === "json";
  const shouldProbeModel = Boolean(parsed.commandFlags.probe);

  const [resolution, python, cdpResult] = await Promise.all([
    resolveRuntimeConfig({
      userDataDir: context.userDataDir,
      env: context.env,
      flags: parsed.flags,
    }),
    checkPython3(),
    discoverExternalCdpBrowsers().catch(() => ({ ok: false, browsers: [] as any[] })),
  ]);
  const cdpBrowsers = Array.isArray((cdpResult as any)?.browsers) ? (cdpResult as any).browsers : [];

  let dirWritable = false;
  try {
    await fs.mkdir(context.userDataDir, { recursive: true });
    await fs.access(context.userDataDir, constants.R_OK | constants.W_OK);
    dirWritable = true;
  } catch {
    dirWritable = false;
  }

  // 检查 Office Python 助手脚本是否存在
  const electronDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../electron");
  const officeScripts = ["make_docx.py", "make_xlsx.py", "extract_office.py"].map((name) => ({
    name,
    exists: existsSync(path.join(electronDir, "scripts", name)),
  }));

  let modelProbe: any = { skipped: true };
  if (shouldProbeModel) {
    if (!resolution.settings.endpoint) {
      modelProbe = { skipped: false, ok: false, error: "未配置 endpoint" };
    } else {
      const listed = await listServerModels({
        endpoint: resolution.settings.endpoint,
        apiKey: resolution.settings.apiKey || "",
        fetchImpl: context.fetchImpl || fetch,
      });
      modelProbe = {
        skipped: false,
        ok: Boolean(listed?.ok),
        ...(listed?.ok ? { count: listed.count || 0 } : { error: listed?.error || "探测失败" }),
      };
    }
  }

  const mcpServers = Array.isArray(resolution.settings.mcpServers)
    ? resolution.settings.mcpServers
        .filter((s: any) => s && String(s.id || "") !== "computer-use")
        .map((s: any) => ({
          id: s.id || s.name,
          name: s.name || s.id,
          transport: s.transport || "stdio",
          enabled: s.enabled !== false,
        }))
    : [];

  const cu = discoverCliComputerUseServer({ env: context.env });
  const computerUseEnabled = Boolean(
    parsed.flags.computerUse
      || resolution.cliConfig.computerUse
      || isComputerUseEnvEnabled(context.env),
  );

  const ok = dirWritable && (!shouldProbeModel || Boolean(modelProbe.ok));
  const report = {
    ok,
    node: {
      version: process.versions.node,
      platform: process.platform,
      arch: process.arch,
    },
    userDataDir: {
      path: context.userDataDir,
      writable: dirWritable,
      desktopSettingsFound: resolution.desktopSettingsFound,
    },
    modelConfig: {
      endpoint: resolution.settings.endpoint || "",
      model: resolution.settings.model || "",
      apiKeyMasked: maskSecret(resolution.settings.apiKey || ""),
      hasApiKey: Boolean(resolution.settings.apiKey),
      approvalMode: resolution.settings.approvalMode,
      runtime: resolution.runtime,
      sources: resolution.sources,
      probe: modelProbe,
    },
    office: {
      python3: python,
      scripts: officeScripts,
    },
    mcp: {
      configuredCount: mcpServers.length,
      servers: mcpServers,
    },
    externalCdp: {
      detectedCount: cdpBrowsers.length,
      browsers: cdpBrowsers.map((b: any) => ({
        browser: b.browser,
        port: b.port,
        targets: Array.isArray(b.targets) ? b.targets.length : 0,
      })),
    },
    computerUse: {
      enabled: computerUseEnabled,
      available: Boolean(cu.server),
      source: cu.source,
      platform: process.platform,
      command: cu.server?.command || "",
    },
  };

  if (jsonOut) {
    stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    stdout.write(
      [
        `DYWorker CLI 环境诊断 (doctor)`,
        `  Node.js: ${report.node.version} (${report.node.platform}/${report.node.arch})`,
        `  数据目录: ${report.userDataDir.path} (${dirWritable ? "可读写" : "不可写"})`,
        `  桌面配置: ${report.userDataDir.desktopSettingsFound ? "已共享（只读）" : "未发现"}`,
        `  模型端点: ${report.modelConfig.endpoint || "（未配置）"} [${report.modelConfig.sources.endpoint}]`,
        `  模型名称: ${report.modelConfig.model || "（未配置）"} [${report.modelConfig.sources.model}]`,
        `  API Key : ${report.modelConfig.apiKeyMasked} [${report.modelConfig.sources.apiKey}]`,
        ...(shouldProbeModel
          ? [`  连通探测: ${modelProbe.ok ? `成功（发现 ${modelProbe.count} 个模型）` : `失败：${modelProbe.error}`}`]
          : []),
        `  Python3 : ${python.ok ? python.version : "未检测到"}`,
        `  Office脚本: ${officeScripts.every((s) => s.exists) ? "齐全" : "部分缺失"}`,
        `  已配 MCP : ${mcpServers.length} 个`,
        `  外部 CDP : ${cdpBrowsers.length} 个运行中实例`,
        `  本机操作: ${cu.server ? (computerUseEnabled ? "已启用（已就绪）" : "可用（未启用，可加 --computer-use 或 dyw config set computerUse true）") : "未检测到 @trycua/cua-driver 运行组件"}`,
        "",
      ].join("\n"),
    );
  }

  return ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
}
