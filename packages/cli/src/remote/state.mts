// CLI 私聊与本地 Agent 完全隔离。进程间配对、撤销、去重和记忆共用一笔短事务。
// 不在这里导入 Agent、审批、工作区、MCP 或桌面会话。
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CLI_VERSION } from "../version.mts";

export const channelIds = ["wechat", "qq", "feishu"] as const;
export type Channel = typeof channelIds[number];
export type DirectText = {
  channel: Channel; userId: string; chatId: string; chatType: string;
  text: string; messageId: string; sentAt: number; media?: unknown;
};
export type Reply = { peer: string; session?: string; text?: string; question?: string; workspace?: string; confirming?: boolean };

export function fingerprint(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
const nonce = () => randomBytes(16).toString("hex");
const pairingMs = 5 * 60_000;
const freshnessMs = 5 * 60_000;
const privateId = (value: string) => typeof value === "string" && /^[^\s\p{C}]{1,256}$/u.test(value);
const secretLike = /\b(?:sk-[\w-]{10,}|Bearer\s+\S+|(?:access[_ -]?token|api[_ -]?key|secret|password|token)\s*[:=])|私钥|密钥|密码|验证码|-----BEGIN .*PRIVATE KEY/i;

function privateDatabase(home: string, name: string) {
  const dir = path.join(home, "cli-private");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory() || (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o077)))) {
    throw new Error("cli-private 目录须由当前用户独占（0700）。");
  }
  const file = path.join(dir, name);
  const fd = openSync(file, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW || 0), 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
      throw new Error("私聊数据库须为当前用户独占的普通文件（0600）。");
    }
  } finally { closeSync(fd); }
  return new DatabaseSync(file);
}

// 单独文件上的写锁只用于防重复启动；进程崩溃后由操作系统释放，不依赖 PID 文件。
export function lockReceiver(home: string) {
  const lease = privateDatabase(home, "receiver.lock");
  try {
    lease.exec("BEGIN IMMEDIATE");
    return () => lease.close();
  } catch {
    lease.close();
    throw new Error("该数据目录已有渠道服务，不能重复启动。");
  }
}

export function openDirectStore(home: string, now = Date.now) {
  const db = privateDatabase(home, "channels.sqlite");
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS pairs(
      channel TEXT PRIMARY KEY, bot TEXT NOT NULL, challenge TEXT, receipt TEXT,
      peer TEXT, expires INTEGER, bound TEXT, since INTEGER
    );
    CREATE TABLE IF NOT EXISTS workspace_grants(
      channel TEXT PRIMARY KEY, binding TEXT NOT NULL, digest TEXT NOT NULL, epoch TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notes(
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, content TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS seen(id TEXT PRIMARY KEY, peer TEXT NOT NULL, at INTEGER NOT NULL, ask INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS seen_at ON seen(at);
    CREATE INDEX IF NOT EXISTS seen_peer_at ON seen(peer, at);
  `);
  function write<T>(action: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = action();
      db.exec("COMMIT");
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const get = (channel: Channel) => db.prepare("SELECT * FROM pairs WHERE channel=?").get(channel);
  const matches = (channel: Channel, bot: string, result: Reply) => {
    const entry = get(channel);
    return entry?.bot === bot && (result.confirming
      ? entry.peer === result.peer && Number(entry.expires) > now()
      : entry.bound && entry.bound === result.session && entry.peer === result.peer);
  };
  function notes(owner: string, text: string): string {
    if (text.startsWith("/remember ")) {
      const content = text.slice(10).trim();
      if (!content || content.length > 300 || secretLike.test(content) || /[\p{Cc}\p{Cf}]/u.test(content)) {
        return "请只保存 1–300 字的单行普通文本，不要包含口令、验证码或密钥。";
      }
      if (Number(db.prepare("SELECT COUNT(*) AS n FROM notes WHERE owner=?").get(owner).n) >= 100) {
        return "已达到 100 条记忆上限，请先用 /forget 编号 删除旧记录。";
      }
      const result = db.prepare("INSERT INTO notes(owner,content) VALUES(?,?)").run(owner, content);
      return "已记住 #" + result.lastInsertRowid + "，仅此私聊可查。";
    }
    if (text === "/recall" || text.startsWith("/recall ")) {
      const term = text.slice(7).trim();
      const rows = db.prepare("SELECT id,content FROM notes WHERE owner=? AND instr(lower(content),lower(?))>0 ORDER BY id DESC LIMIT 5").all(owner, term);
      return rows.map((row) => "#" + row.id + " " + row.content).join("\n") || "没有匹配的私聊记忆。";
    }
    if (/^\/forget [1-9]\d{0,14}$/.test(text)) {
      const result = db.prepare("DELETE FROM notes WHERE owner=? AND id=?").run(owner, Number(text.slice(8)));
      return result.changes ? "已删除这条记忆。" : "未找到该条记忆。";
    }
    return "可用：/status、/remember 内容、/recall [关键词]、/forget 编号、/ask 问题（需启用）。不接受远程审批、文件或命令。";
  }
  return {
    close() { db.close(); },
    matches,
    workspaceGrant(channel: Channel, bot: string) {
      const grant = db.prepare("SELECT g.digest, g.epoch FROM workspace_grants g JOIN pairs p ON p.channel=g.channel AND p.bound=g.binding WHERE g.channel=? AND p.bot=?").get(channel, bot);
      return grant ? { digest: String(grant.digest), epoch: String(grant.epoch) } : null;
    },
    enableWorkspace(channel: Channel, bot: string, digest: string) {
      return write(() => {
        const record = get(channel);
        if (!record?.bound || record.bot !== bot) throw new Error("请先绑定并确认此渠道。");
        db.prepare("INSERT OR REPLACE INTO workspace_grants(channel,binding,digest,epoch) VALUES(?,?,?,?)")
          .run(channel, record.bound, digest, nonce());
      });
    },
    disableWorkspace(channel: Channel) {
      db.prepare("DELETE FROM workspace_grants WHERE channel=?").run(channel);
    },
    status(channel: Channel, bot: string) {
      const record = get(channel);
      if (!record) return "unbound";
      if (record.bot !== bot) return "different-account";
      if (record.bound) return "bound";
      if (Number(record.expires) <= now()) return "expired";
      return record.receipt ? "confirm" : "pending";
    },
    bind(channel: Channel, bot: string) {
      return write(() => {
        if (get(channel)?.bound) throw new Error("已绑定，请先在本机解绑。");
        const code = nonce();
        db.prepare("INSERT OR REPLACE INTO pairs(channel,bot,challenge,expires) VALUES(?,?,?,?)")
          .run(channel, bot, fingerprint(code), now() + pairingMs);
        return code;
      });
    },
    confirm(channel: Channel, bot: string, receipt: string) {
      const changed = db.prepare(`UPDATE pairs SET bound=?,since=?,challenge=NULL,receipt=NULL,expires=NULL
        WHERE channel=? AND bot=? AND receipt=? AND expires>? AND peer IS NOT NULL AND bound IS NULL`)
        .run(nonce(), now(), channel, bot, fingerprint(receipt), now()).changes;
      if (!changed) throw new Error("回执不正确或已过期，请重新发起绑定。");
    },
    unbind(channel: Channel) {
      write(() => {
        db.prepare("DELETE FROM notes WHERE owner=(SELECT bound FROM pairs WHERE channel=?)").run(channel);
        db.prepare("DELETE FROM workspace_grants WHERE channel=?").run(channel);
        db.prepare("DELETE FROM pairs WHERE channel=?").run(channel);
      });
    },
    accept(channel: Channel, bot: string, msg: DirectText): Reply | null {
      const at = now();
      if (!msg || msg.channel !== channel || msg.chatType !== "dm" || msg.media ||
          !privateId(msg.userId) || !privateId(msg.chatId) || !privateId(msg.messageId) ||
          !Number.isSafeInteger(msg.sentAt) || msg.sentAt < at - freshnessMs || msg.sentAt > at + 30_000 ||
          typeof msg.text !== "string" || !msg.text.trim() || msg.text.length > 2000) return null;
      const peer = fingerprint(channel, bot, msg.userId, msg.chatId);
      const text = msg.text.trim();
      const id = fingerprint(peer, msg.messageId);
      const pair = /^\/bind ([a-f0-9]{32})$/.exec(text);
      const ask = text.startsWith("/ask ");
      return write(() => {
        const record = get(channel);
        if (!record || record.bot !== bot) return null;
        if (pair) {
          if (record.bound || record.receipt || Number(record.expires) <= at ||
              fingerprint(pair[1]) !== record.challenge) return null;
        } else if (!record.bound || record.peer !== peer || msg.sentAt < Number(record.since) - 1000) return null;
        db.prepare("DELETE FROM seen WHERE at<?").run(at - 2 * freshnessMs);
        const usage = db.prepare("SELECT COUNT(*) AS n, SUM(ask) AS calls FROM seen WHERE peer=? AND at>?").get(peer, at - 60_000);
        if (Number(usage.n) >= 30 || (ask && Number(usage.calls) >= 5)) return null;
        if (!db.prepare("INSERT OR IGNORE INTO seen(id,peer,at,ask) VALUES(?,?,?,?)").run(id, peer, at, Number(ask)).changes) return null;
        if (pair) {
          const receipt = nonce();
          db.prepare("UPDATE pairs SET peer=?,challenge=NULL,receipt=? WHERE channel=?")
            .run(peer, fingerprint(receipt), channel);
          return { peer, confirming: true, text: "仅在自己的终端执行（切勿转发）：dyw channel confirm " + channel + " " + receipt };
        }
        const session = String(record.bound);
        if (text === "/status") return { peer, session, text: "DYWorker CLI " + CLI_VERSION + " 在线；仅限此私聊，未开放服务器工具。" };
        if (ask) {
          const question = text.slice(5).trim();
          if (secretLike.test(question)) return { peer, session, text: "请移除敏感信息再提问。" };
          return { peer, session, question };
        }
        if (/^\/(?:projects|tasks|run|job|cancel)(?:\s|$)/.test(text)) return { peer, session, workspace: text };
        return { peer, session, text: notes(session, text) };
      });
    },
  };
}
