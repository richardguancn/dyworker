import { createFeishuClient } from "../../../../electron/channels/feishu.mts";
import { createQqBotClient } from "../../../../electron/channels/qq-bot.mts";
import { createWechatChannel } from "../../../../electron/channels/wechat.mts";
import { createWorkspaceJobs, readWorkspace, type TaskRunner } from "./workspace.mts";
import { mergeChannelsConfig, readCliCredentials } from "../credentials.mts";
import {
  channelIds, fingerprint, lockReceiver, openDirectStore, type Channel, type DirectText,
} from "./state.mts";

type Env = Record<string, string | undefined>;
const factories = { qq: createQqBotClient, feishu: createFeishuClient, wechat: createWechatChannel };

export function isWechatBase(value?: string) {
  return !value || /^https:\/\/ilinkai\.weixin\.qq\.com\/?$/.test(value);
}

// 不继承桌面机器人配置。轮换机器人凭据后，旧服务不能继续使用旧授权。
export async function channelAccounts(home: string, env: Env) {
  const config = mergeChannelsConfig({}, (await readCliCredentials(home)).channels, env);
  return channelIds.map((id) => {
    const item = config[id];
    const account = String(id === "wechat" ? item.userId || "" : item.appId || "").trim();
    const secret = String(id === "wechat" ? item.token || "" : item.appSecret || "").trim();
    const ready = Boolean(item.enabled && account && secret && (id !== "wechat" || isWechatBase(item.baseUrl)));
    return {
      id, enabled: Boolean(item.enabled), ready, bot: fingerprint(id, account, secret),
      credentials: id === "wechat" ? { token: secret, userId: account } : { appId: account, appSecret: secret },
    };
  });
}

// 单次纯文本模型调用：只把用户主动 /ask 的内容交给明确指定的服务。
// 不调用本地会话引擎，不解析 @文件、工具、历史消息或记忆，不接收模型返回的操作。
function chatConfig(env: Env) {
  if (env.DYWORKER_CHANNEL_CHAT !== "1") return null;
  const key = env.DYWORKER_CHANNEL_API_KEY?.trim();
  const model = env.DYWORKER_CHANNEL_MODEL?.trim();
  const url = URL.parse(env.DYWORKER_CHANNEL_CHAT_URL?.trim() || "");
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !key || !model) {
    throw new Error("纯文本问答需单独配置 HTTPS 的 DYWORKER_CHANNEL_CHAT_URL、DYWORKER_CHANNEL_MODEL 和 DYWORKER_CHANNEL_API_KEY。");
  }
  return { key, model, url };
}

export async function cliWorkspaceModel(home: string, profile: string) {
  const credentials = await readCliCredentials(home);
  const keyName = profile === "@default" ? credentials.defaultProfile : profile;
  const selected = keyName
    ? credentials.profiles && Object.hasOwn(credentials.profiles, keyName) ? credentials.profiles[keyName] : null
    : credentials;
  const value = selected?.endpoint;
  const model = selected?.model;
  const key = selected?.apiKey;
  if (typeof value !== "string" || typeof key !== "string" || !key.trim() ||
      typeof model !== "string" || !model.trim()) return null;
  const url = URL.parse(value.trim());
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  const pathname = url.pathname.replace(/\/+$/, "");
  if (pathname === "") url.pathname = "/v1/chat/completions";
  else if (!pathname.endsWith("/chat/completions")) {
    if (!/\/v[1-9]\d*(?:beta\d*)?$/.test(pathname)) return null;
    url.pathname = pathname + "/chat/completions";
  } else url.pathname = pathname;
  return { url, model: model.trim(), key: key.trim() };
}

async function ask(
  question: string, config: ReturnType<typeof chatConfig>, fetchImpl: typeof fetch, signal: AbortSignal,
) {
  if (!config) return "本机尚未开启远程问答。可使用 /status 和私聊记忆。";
  const response = await fetchImpl(config.url, {
    method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    headers: { Authorization: "Bearer " + config.key, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: config.model, stream: false, max_tokens: 512,
      messages: [
        { role: "system", content: "你是 DYWorker 纯文本问答助手，没有工具或服务器权限，不可声称已执行操作。" },
        { role: "user", content: question },
      ],
    }),
  });
  if (!response.ok) throw new Error();
  // 对压缩后响应也按实际解码字节数设限，避免模型返回异常大 JSON。
  const reader = response.body?.getReader();
  if (!reader) throw new Error();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 128 * 1024) throw new Error();
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const result = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.choices?.[0]?.message;
  if (result?.tool_calls || result?.function_call || typeof result?.content !== "string" || !result.content.trim()) {
    throw new Error();
  }
  return result.content.trim().slice(0, 1600);
}

export async function startDirectChannels(options: {
  userDataDir: string; env: Env; stderr: NodeJS.WritableStream; fetchImpl?: typeof fetch;
  clients?: Partial<typeof factories>; taskRunner?: TaskRunner;
}) {
  const { userDataDir: home, env, stderr } = options;
  const enabled = (await channelAccounts(home, env)).filter((item) => item.enabled);
  if (!enabled.length) throw new Error("未启用 CLI 渠道，请先运行 dyw auth channel <wechat|qq|feishu>。");
  if (enabled.some((item) => !item.ready)) throw new Error("渠道凭据不完整或微信地址非受支持的官方 iLink 地址，请检查 dyw channel status。");
  const config = chatConfig(env);
  const clients = { ...factories, ...options.clients };
  const request = options.fetchImpl || fetch;
  const controller = new AbortController();
  const serviceFetch: typeof fetch = (url, init) => request(url, {
    ...init, redirect: "error",
    signal: AbortSignal.any([controller.signal, init?.signal || AbortSignal.timeout(30_000)]),
  });
  const adapters = new Map<Channel, { stop(): Promise<void>; sendText(msg: DirectText, text: string): Promise<void> }>();
  const release = lockReceiver(home);
  let db: ReturnType<typeof openDirectStore>;
  let stopped = false;
  const current = async (id: Channel, bot: string) => (await channelAccounts(home, env))
    .some((account) => account.id === id && account.ready && account.bot === bot);
  const authorize = async (owner: { channel: Channel; bot: string; peer: string; session: string; epoch: string }, digest: string) => {
    if (stopped || !await current(owner.channel, owner.bot) || stopped ||
        !db.matches(owner.channel, owner.bot, owner)) return false;
    const grant = db.workspaceGrant(owner.channel, owner.bot);
    return grant?.epoch === owner.epoch && grant.digest === digest &&
      readWorkspace(home, owner.channel)?.digest === digest;
  };
  const jobs = createWorkspaceJobs(home, authorize, (event) => stderr.write("[workspace] " + event + "\\n"), options.taskRunner);

  async function stopAll() {
    if (stopped) return;
    stopped = true;
    controller.abort();
    await Promise.allSettled([jobs.stop(), ...[...adapters.values()].map((adapter) => adapter.stop())]);
    try { db?.close(); } finally { release(); }
  }

  try {
    db = openDirectStore(home);
    for (const { id, bot, credentials } of enabled) {
      // 对单个渠道保持有界并发；未经授权的私聊不会写入本地会话或收件箱。
      let active = 0;
      const onMessage = async (msg: DirectText) => {
        if (stopped || active >= 8) return;
        active++;
        try {
          if (!await current(id, bot) || stopped) return;
          const result = db.accept(id, bot, msg);
          if (!result) return;
          let reply = result.text;
          const grant = result.session && db.workspaceGrant(id, bot);
          const owner = grant && result.session ? { channel: id, bot, peer: result.peer, session: result.session, epoch: grant.epoch } : null;
          let scoped = false;
          if (result.workspace) {
            scoped = Boolean(owner && grant && await authorize(owner, grant.digest).catch(() => false));
            reply = scoped && owner ? await jobs.handle(result.workspace, owner) : "未授权远程工作区，请在服务器终端开启。";
          }
          if (result.question) {
            const authorized = owner && grant && await authorize(owner, grant.digest).catch(() => false);
            const profile = authorized ? readWorkspace(home, id)?.policy.modelProfile : undefined;
            scoped = Boolean(profile);
            const chat = profile ? await cliWorkspaceModel(home, profile) : config;
            if (scoped && owner && grant && !await authorize(owner, grant.digest).catch(() => false)) return;
            reply = profile && !chat ? "授权的 CLI 模型不可用：请在服务账号下检查 dyw auth login 和 HTTPS Chat Completions 端点。"
              : await ask(result.question, chat, request, controller.signal).catch(() => "问答暂不可用，未执行工具或自动重试。");
          }
          if (owner && grant && (msg.text.trim() === "/status" || reply?.startsWith("可用：/status")) &&
              await authorize(owner, grant.digest).catch(() => false)) {
            scoped = true;
            reply = msg.text.trim() === "/status"
              ? result.text?.replace("未开放服务器工具。", "已开启远程工作区。发 /projects 查看已授权项目。")
              : "发 /projects 查看工作区，/ask 问题 可问答；仍可用 /status、/remember、/recall、/forget。";
          }
          if (!reply || !await current(id, bot) || stopped || !db.matches(id, bot, result) ||
              (scoped && owner && grant && !await authorize(owner, grant.digest).catch(() => false))) return;
          await adapters.get(id)?.sendText(msg, reply);
        } catch {
          if (!stopped) stderr.write("[channel] " + id + " 消息处理失败，未记录正文。\n");
        } finally { active--; }
      };
      const onStatus = ({ status }: { status: string }) => {
        if (["online", "connecting", "expired", "error", "disabled"].includes(status)) {
          stderr.write("[channel] " + id + " " + status + "\n");
        }
      };
      const adapter = clients[id]({ ...credentials, privateTextOnly: true, fetchImpl: serviceFetch, onMessage, onStatus });
      adapters.set(id, adapter);
      await adapter.start();
    }
    return { stopAll };
  } catch {
    await stopAll();
    throw new Error("渠道启动失败，请检查凭据、客户端依赖和私聊目录权限。");
  }
}
