import { EXIT_CODES, type ParsedCliArgs } from "../args.mts";
import { channelAccounts, startDirectChannels } from "../remote/service.mts";
import { channelIds, openDirectStore, type Channel } from "../remote/state.mts";

const usage = "用法：dyw channel run | status | bind <渠道> | confirm <渠道> <回执码> | unbind <渠道>（微信 wechat / qq / feishu）";

export async function runChannelCommand(parsed: ParsedCliArgs, context: {
  userDataDir: string; env: Record<string, string | undefined>;
  stdout: NodeJS.WritableStream; stderr: NodeJS.WritableStream; fetchImpl?: typeof fetch;
}): Promise<number> {
  const { stdout, stderr, userDataDir: home, env } = context;
  const action = parsed.subcommand || "status";
  const [raw, receipt] = parsed.positionals;
  const id = raw as Channel;
  const json = parsed.flags.outputFormat === "json";
  const output = (data: unknown, message: string) => stdout.write((json ? JSON.stringify(data) : message) + "\n");
  if ((["run", "status"].includes(action) ? parsed.positionals.length !== 0 :
      !["bind", "confirm", "unbind"].includes(action) || !channelIds.includes(id) ||
      parsed.positionals.length !== (action === "confirm" ? 2 : 1)) ||
      Object.keys(parsed.commandFlags).length !== 0) {
    stderr.write(usage + "\n");
    return EXIT_CODES.USAGE;
  }
  try {
    if (action === "run") {
      const service = await startDirectChannels(context);
      try {
        await new Promise<void>((resolve) => {
          const stop = () => {
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
            resolve();
          };
          process.once("SIGINT", stop);
          process.once("SIGTERM", stop);
          stderr.write("[channel] 纯渠道服务已启动，不监听 HTTP 端口。按 Ctrl+C 停止。\n");
        });
      } finally { await service.stopAll(); }
      return EXIT_CODES.OK;
    }
    const accounts = await channelAccounts(home, env);
    const db = openDirectStore(home);
    try {
      if (action === "status") {
        const labels = { "different-account": "旧账号（需先解绑）", bound: "已绑定", confirm: "待本机确认", pending: "待私聊绑定", expired: "配对已过期", unbound: "未绑定" };
        const rows = accounts.map(({ id, enabled, ready, bot }) => ({
          channel: id, enabled, ready, pairing: db.status(id, bot),
        }));
        output(rows, rows.map((r) => r.channel + "：" + (!r.enabled ? "未启用" : r.ready ? "已配置" : "配置不完整") + " · " + labels[r.pairing]).join("\n"));
      } else if (action === "unbind") {
        db.unbind(id);
        output({ channel: id, pairing: "unbound" }, id + " 已撤销配对并清除对应私聊记忆。");
      } else {
        const account = accounts.find((item) => item.id === id);
        if (!account?.ready) throw new Error("请先配置此渠道的 CLI 凭据：dyw auth channel " + id);
        if (action === "bind") {
          const code = db.bind(id, account.bot);
          output({ channel: id, code, expiresInSeconds: 300 },
            "请确保 dyw channel run 正在运行。在 5 分钟内私聊该机器人发送：\n/bind " + code +
            "\n然后仅使用你本人收到的回执在本机确认。不要转发绑定码。");
        } else {
          db.confirm(id, account.bot, receipt);
          output({ channel: id, pairing: "bound" }, id + " 已绑定。请私聊发送 /status 验证。");
        }
      }
    } finally { db.close(); }
    return EXIT_CODES.OK;
  } catch (error) {
    stderr.write((error instanceof Error ? error.message : "渠道操作失败。") + "\n");
    return EXIT_CODES.ERROR;
  }
}
