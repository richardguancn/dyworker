import readline from "node:readline/promises";
import { EXIT_CODES, type ParsedCliArgs } from "../args.mts";
import {
  maskSecret,
  readCliCredentials,
  removeCliChannelCredential,
  removeCliCredential,
  resolveRuntimeConfig,
  saveCliCredential,
} from "../credentials.mts";
import { cliCredentialsPath } from "../paths.mts";

async function readSecretMasked(
  promptText: string,
  stdin: NodeJS.ReadableStream,
  stderr: NodeJS.WritableStream,
): Promise<string> {
  const input: any = stdin;
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    const rl = readline.createInterface({ input: stdin, output: stderr, terminal: false });
    try {
      return (await rl.question(promptText)).trim();
    } finally {
      rl.close();
    }
  }

  return await new Promise<string>((resolve) => {
    const prevRaw = Boolean(input.isRaw);
    let value = "";
    const cleanup = () => {
      input.off("data", onData);
      try {
        input.setRawMode(prevRaw);
      } catch {}
      input.pause?.();
    };
    const onData = (chunk: Buffer | string) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      for (const ch of text) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          stderr.write("\n");
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          stderr.write("\n");
          resolve("");
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            stderr.write("\b \b");
          }
          continue;
        }
        if (ch >= " ") {
          value += ch;
          stderr.write("*");
        }
      }
    };
    try {
      input.setRawMode(true);
    } catch {}
    input.resume?.();
    input.on("data", onData);
    stderr.write(promptText);
  });
}

async function readPlainPrompt(
  promptText: string,
  stdin: NodeJS.ReadableStream,
  stderr: NodeJS.WritableStream,
): Promise<string> {
  const rl = readline.createInterface({
    input: stdin,
    output: stderr,
    terminal: Boolean((stdin as any).isTTY),
  });
  try {
    return (await rl.question(promptText)).trim();
  } finally {
    rl.close();
  }
}

export async function runAuthCommand(
  parsed: ParsedCliArgs,
  context: {
    userDataDir: string;
    env: Record<string, string | undefined>;
    stdout?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream;
    stdin?: NodeJS.ReadableStream;
  },
): Promise<number> {
  const stdout = context.stdout || process.stdout;
  const stderr = context.stderr || process.stderr;
  const stdin = context.stdin || process.stdin;
  const sub = parsed.subcommand || "status";
  const jsonOut = parsed.flags.jsonFlag || parsed.flags.outputFormat === "json";

  if (sub === "login") {
    let apiKey = String(parsed.flags.apiKey || "").trim();
    let endpoint = String(parsed.flags.baseUrl || "").trim();
    let model = String(parsed.flags.model || "").trim();
    const profile = String(parsed.flags.profile || "").trim();
    const setDefaultProfile = Boolean(parsed.commandFlags.default);
    const isInteractive = Boolean((stdin as any).isTTY);

    if (!apiKey && isInteractive) {
      apiKey = await readSecretMasked("请输入 API Key（输入将隐藏）: ", stdin, stderr);
      if (!endpoint) {
        endpoint = await readPlainPrompt("请输入模型服务地址（回车保持默认/跳过）: ", stdin, stderr);
      }
      if (!model) {
        model = await readPlainPrompt("请输入模型名称（回车保持默认/跳过）: ", stdin, stderr);
      }
    }
    if (!apiKey && !endpoint && !model) {
      stderr.write("请提供 --api-key（或在交互终端运行 `dyw auth login` 输入）。\n");
      return EXIT_CODES.USAGE;
    }

    const filePath = await saveCliCredential(context.userDataDir, {
      ...(apiKey ? { apiKey } : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(model ? { model } : {}),
      ...(profile ? { profile, setDefaultProfile } : {}),
    });

    if (jsonOut) {
      stdout.write(`${JSON.stringify({ ok: true, filePath, profile: profile || undefined }, null, 2)}\n`);
    } else {
      stdout.write(`凭据已保存到 ${filePath}（权限 0600，未改动桌面 settings.json）。\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "channel") {
    const first = String(parsed.positionals[0] || "").trim().toLowerCase();
    const isInteractive = Boolean((stdin as any).isTTY);
    if (first === "remove" || first === "rm" || first === "delete") {
      const target = String(parsed.positionals[1] || "").trim().toLowerCase();
      if (target !== "qq" && target !== "feishu" && target !== "wechat") {
        stderr.write("用法：dyw auth channel remove <qq|feishu|wechat>\n");
        return EXIT_CODES.USAGE;
      }
      const removed = await removeCliChannelCredential(context.userDataDir, target);
      if (jsonOut) {
        stdout.write(`${JSON.stringify({ ok: removed, channel: target }, null, 2)}\n`);
      } else {
        stdout.write(removed ? `已清除 ${target} 渠道凭据。\n` : `未在 CLI 凭据中找到 ${target} 渠道配置。\n`);
      }
      return EXIT_CODES.OK;
    }

    if (first !== "qq" && first !== "feishu" && first !== "wechat") {
      stderr.write(
        "用法：\n"
          + "  dyw auth channel <qq|feishu> --app-id <id> [--app-secret <secret>] [--disable]\n"
          + "  dyw auth channel wechat --token <token> [--user-id <id>] [--base-url <url>] [--disable]\n"
          + "  dyw auth channel remove <qq|feishu|wechat>\n",
      );
      return EXIT_CODES.USAGE;
    }

    const enabled = !Boolean(parsed.commandFlags.disable);
    if (first === "qq" || first === "feishu") {
      let appId = String(parsed.commandFlags["app-id"] || "").trim();
      let appSecret = String(parsed.commandFlags["app-secret"] || "").trim();
      if (!appId && isInteractive && enabled) {
        appId = await readPlainPrompt(`请输入 ${first} App ID: `, stdin, stderr);
      }
      if (!appSecret && isInteractive && enabled) {
        appSecret = await readSecretMasked(`请输入 ${first} App Secret（输入将隐藏）: `, stdin, stderr);
      }
      if (!appId && !appSecret && !parsed.commandFlags.disable) {
        stderr.write(`请提供 --app-id 与 --app-secret（或在交互终端运行）。\n`);
        return EXIT_CODES.USAGE;
      }
      const currentCreds = await readCliCredentials(context.userDataDir);
      const prev = (currentCreds.channels?.[first] || {}) as any;
      const filePath = await saveCliCredential(context.userDataDir, {
        channels: {
          [first]: {
            enabled,
            ...(appId ? { appId } : prev.appId ? { appId: prev.appId } : {}),
            ...(appSecret ? { appSecret } : prev.appSecret ? { appSecret: prev.appSecret } : {}),
          },
        },
      });
      if (jsonOut) {
        stdout.write(`${JSON.stringify({ ok: true, channel: first, enabled, filePath }, null, 2)}\n`);
      } else {
        stdout.write(`${first} 渠道凭据已保存到 ${filePath}（权限 0600）。\n`);
      }
      return EXIT_CODES.OK;
    }

    // 仅本机 TTY 可扫码，二维码不得写入重定向输出、JSON 或后台日志。
    if (parsed.commandFlags.qr) {
      if (!isInteractive || !(stderr as any).isTTY || jsonOut || !enabled || parsed.flags.baseUrl ||
          parsed.commandFlags.token || parsed.commandFlags["user-id"]) {
        stderr.write("请在交互终端单独执行 dyw auth channel wechat --qr。\n");
        return EXIT_CODES.USAGE;
      }
      try {
        const { runWechatQrLogin } = await import("../../../../electron/channels/wechat.mts");
        const { default: qr } = await import("qrcode");
        const { isWechatBase } = await import("../remote/service.mts");
        const result = await runWechatQrLogin({
          fetchImpl: (url: string, init: RequestInit = {}) => fetch(url, { ...init, redirect: "error" }),
          renderQr: (value: string) => qr.toString(value, { type: "terminal", small: true }),
          onQr: (text: string) => stderr.write("请本人使用微信扫码授权 ClawBot，不要转发：\n" + text + "\n"),
          onScan: () => stderr.write("已扫码，请在手机上确认。\n"),
        });
        if (!isWechatBase(result.baseUrl)) throw new Error();
        await saveCliCredential(context.userDataDir, { channels: { wechat: { enabled: true, ...result } } });
        stdout.write("微信授权已保存。请启动渠道服务，并通过 dyw channel bind wechat 单独绑定。\n");
        return EXIT_CODES.OK;
      } catch {
        stderr.write("微信授权未完成。请检查账号是否支持当前 ClawBot 登录流程。\n");
        return EXIT_CODES.ERROR;
      }
    }
    // wechat
    let token = String(parsed.commandFlags.token || "").trim();
    let userId = String(parsed.commandFlags["user-id"] || "").trim();
    if (!token && !userId && isInteractive && enabled) {
      userId = await readPlainPrompt("请输入微信 iLink User ID（或用 --qr 扫码）: ", stdin, stderr);
    }
    const baseUrl = String(parsed.commandFlags["base-url"] || parsed.flags.baseUrl || "").trim();
    if (!token && isInteractive && enabled) {
      token = await readSecretMasked("请输入微信 Bot Token（输入将隐藏）: ", stdin, stderr);
    }
    if (!token && !userId && !parsed.commandFlags.disable) {
      stderr.write("请提供 --token 或 --user-id（或在交互终端运行）。\n");
      return EXIT_CODES.USAGE;
    }
    const currentCreds = await readCliCredentials(context.userDataDir);
    const prev = (currentCreds.channels?.wechat || {}) as any;
    const filePath = await saveCliCredential(context.userDataDir, {
      channels: {
        wechat: {
          enabled,
          ...(token ? { token } : prev.token ? { token: prev.token } : {}),
          ...(userId ? { userId } : prev.userId ? { userId: prev.userId } : {}),
          ...(baseUrl ? { baseUrl } : prev.baseUrl ? { baseUrl: prev.baseUrl } : {}),
        },
      },
    });
    if (jsonOut) {
      stdout.write(`${JSON.stringify({ ok: true, channel: "wechat", enabled, filePath }, null, 2)}\n`);
    } else {
      stdout.write(`wechat 渠道凭据已保存到 ${filePath}（权限 0600）。\n`);
    }
    return EXIT_CODES.OK;
  }

  if (sub === "status") {
    const [resolution, rawCreds] = await Promise.all([
      resolveRuntimeConfig({
        userDataDir: context.userDataDir,
        env: context.env,
        flags: parsed.flags,
      }),
      readCliCredentials(context.userDataDir),
    ]);

    const ch = resolution.settings.channels || {};
    const channelsSummary = {
      qq: { enabled: Boolean(ch.qq?.enabled), appId: ch.qq?.appId || "", hasSecret: Boolean(ch.qq?.appSecret) },
      feishu: { enabled: Boolean(ch.feishu?.enabled), appId: ch.feishu?.appId || "", hasSecret: Boolean(ch.feishu?.appSecret) },
      wechat: { enabled: Boolean(ch.wechat?.enabled), userId: ch.wechat?.userId || "", tokenMasked: maskSecret(ch.wechat?.token || "") },
    };

    const payload = {
      userDataDir: context.userDataDir,
      credentialsFile: cliCredentialsPath(context.userDataDir),
      desktopSettingsFound: resolution.desktopSettingsFound,
      effective: {
        endpoint: resolution.settings.endpoint || "",
        model: resolution.settings.model || "",
        apiKeyMasked: maskSecret(resolution.settings.apiKey || ""),
        hasApiKey: Boolean(resolution.settings.apiKey),
        approvalMode: resolution.settings.approvalMode,
        reasoningEffort: resolution.settings.reasoningEffort || "",
        runtime: resolution.runtime,
      },
      sources: resolution.sources,
      cliProfiles: Object.keys(rawCreds.profiles || {}),
      defaultProfile: rawCreds.defaultProfile || "",
      channels: channelsSummary,
    };

    if (jsonOut) {
      stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      stdout.write(
        [
          `数据目录：${payload.userDataDir}`,
          `CLI 凭据文件：${payload.credentialsFile}`,
          `桌面 settings.json：${payload.desktopSettingsFound ? "已检测到（只读）" : "未检测到"}`,
          `生效端点：${payload.effective.endpoint || "（未配置）"}  [${payload.sources.endpoint}]`,
          `生效模型：${payload.effective.model || "（未配置）"}  [${payload.sources.model}]`,
          `生效密钥：${payload.effective.apiKeyMasked}  [${payload.sources.apiKey}]`,
          `审批模式：${payload.effective.approvalMode}  [${payload.sources.approvalMode}]`,
          `运行引擎：${payload.effective.runtime}  [${payload.sources.runtime}]`,
          ...(payload.effective.reasoningEffort ? [`推理强度：${payload.effective.reasoningEffort}`] : []),
          ...(payload.cliProfiles.length ? [`CLI 档案：${payload.cliProfiles.join(", ")}`] : []),
          `渠道状态：QQ=${channelsSummary.qq.enabled ? "启用" : "停用"} | 飞书=${channelsSummary.feishu.enabled ? "启用" : "停用"} | 微信=${channelsSummary.wechat.enabled ? "启用" : "停用"}`,
          "",
        ].join("\n"),
      );
    }
    return EXIT_CODES.OK;
  }

  if (sub === "logout") {
    const profile = String(parsed.flags.profile || parsed.positionals[0] || "").trim();
    const removed = await removeCliCredential(context.userDataDir, profile || undefined);
    if (jsonOut) {
      stdout.write(`${JSON.stringify({ ok: removed, profile: profile || null }, null, 2)}\n`);
    } else {
      stdout.write(removed ? "已清除 CLI 凭据。\n" : "未找到可清除的 CLI 凭据。\n");
    }
    return EXIT_CODES.OK;
  }

  stderr.write(`未知 auth 子命令：${sub}（支持：login | status | logout | channel）\n`);
  return EXIT_CODES.USAGE;
}
