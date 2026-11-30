import { listServerModels } from "../../../../electron/agent/model-discovery.mts";
import { EXIT_CODES, type ParsedCliArgs } from "../args.mts";
import { resolveRuntimeConfig } from "../credentials.mts";

export async function runModelsCommand(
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
  const stderr = context.stderr || process.stderr;
  const jsonOut = parsed.flags.jsonFlag || parsed.flags.outputFormat === "json";
  const wantRemote = Boolean(parsed.commandFlags.remote);

  const resolution = await resolveRuntimeConfig({
    userDataDir: context.userDataDir,
    env: context.env,
    flags: parsed.flags,
  });

  const desktopProfiles = Array.isArray(resolution.settings.profiles)
    ? resolution.settings.profiles.map((p: any) => ({
        id: p.id,
        name: p.name,
        endpoint: p.endpoint,
        model: p.model,
        hasApiKey: Boolean(p.apiKey),
        source: "desktop",
        isDefault: resolution.cliCredentials.defaultProfile === p.id || resolution.cliCredentials.defaultProfile === p.name,
      }))
    : [];
  const profileMap = new Map<string, any>();
  for (const p of desktopProfiles) {
    profileMap.set(String(p.name || p.id), p);
  }
  for (const [name, p] of Object.entries(resolution.cliCredentials.profiles || {})) {
    const existing = profileMap.get(name);
    profileMap.set(name, {
      id: existing?.id || name,
      name,
      endpoint: p.endpoint || existing?.endpoint || "",
      model: p.model || existing?.model || "",
      hasApiKey: Boolean(p.apiKey || existing?.hasApiKey),
      source: "cli",
      isDefault: resolution.cliCredentials.defaultProfile === name,
    });
  }
  const savedProfiles = [...profileMap.values()];

  let remote: any = null;
  if (wantRemote) {
    if (!resolution.settings.endpoint) {
      remote = { ok: false, error: "未配置模型服务地址，无法拉取远端模型列表" };
    } else {
      remote = await listServerModels({
        endpoint: resolution.settings.endpoint,
        apiKey: resolution.settings.apiKey || "",
        fetchImpl: context.fetchImpl || fetch,
      });
    }
  }

  const payload = {
    current: {
      endpoint: resolution.settings.endpoint || "",
      model: resolution.settings.model || "",
      reasoningEffort: resolution.settings.reasoningEffort || "",
      source: resolution.sources.model,
    },
    profiles: savedProfiles,
    ...(wantRemote ? { remote } : {}),
  };

  if (jsonOut) {
    stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    stdout.write(`当前模型：${payload.current.model || "（未配置）"}  [${payload.current.source}]\n`);
    stdout.write(`当前端点：${payload.current.endpoint || "（未配置）"}\n`);
    if (savedProfiles.length) {
      stdout.write(`已保存档案（${savedProfiles.length} 个）：\n`);
      for (const p of savedProfiles) {
        stdout.write(`  - ${p.name} (${p.model}) -> ${p.endpoint}\n`);
      }
    }
    if (wantRemote) {
      if (remote?.ok) {
        stdout.write(`远端可用模型（${remote.models.length} 个）：\n`);
        for (const m of remote.models) {
          stdout.write(`  - ${m.id}${m.contextLimit ? `  [上下文 ${m.contextLimit}]` : ""}\n`);
        }
      } else {
        stderr.write(`拉取远端模型失败：${remote?.error || "未知错误"}\n`);
      }
    }
  }

  if (wantRemote && !remote?.ok) return EXIT_CODES.ERROR;
  return EXIT_CODES.OK;
}
