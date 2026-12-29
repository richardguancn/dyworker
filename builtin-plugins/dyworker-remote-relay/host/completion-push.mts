import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { connect } from "node:http2";

// 只在受信任的自托管电脑配置。发布包不包含签名密钥，推送正文不含任务内容。
export type CompletionPush = (token: string, task: string, notification: string) => Promise<boolean>;

export function createCompletionPush(env = process.env): CompletionPush | undefined {
  const { DYWORKER_APNS_KEY_FILE: file, DYWORKER_APNS_KEY_ID: kid, DYWORKER_APNS_TEAM_ID: iss } = env;
  if (!file || !kid || !iss) return;
  const origin = env.DYWORKER_APNS_ENV === "development"
    ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com";
  let jwt = "";
  let issuedAt = 0;
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return async (token, task, notification) => {
    if (!/^(?:[0-9a-f]{2}){16,256}$/.test(token)) return false;
    const now = Math.floor(Date.now() / 1000);
    if (!jwt || now - issuedAt >= 3000) {
      const key = createPrivateKey(await readFile(file));
      const data = encode({ alg: "ES256", kid }) + "." + encode({ iss, iat: now });
      jwt = data + "." + sign("sha256", Buffer.from(data), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
      issuedAt = now;
    }
    return new Promise<boolean>(resolve => {
      const client = connect(origin);
      const timer = setTimeout(() => finish(false), 8000);
      function finish(ok: boolean) {
        clearTimeout(timer);
        resolve(ok);
        client.destroy();
      }
      client.on("error", () => finish(false));
      const request = client.request({
        ":method": "POST", ":path": "/3/device/" + token,
        authorization: "bearer " + jwt,
        "apns-topic": "com.maquesoft.dyworker.ios",
        "apns-push-type": "alert", "apns-collapse-id": notification,
        "apns-expiration": String(now + 3600),
      });
      request.on("error", () => finish(false));
      request.on("response", headers => finish(headers[":status"] === 200));
      request.end(JSON.stringify({
        aps: { alert: { title: "任务已完成", body: "轻点查看电脑端的处理结果。" }, sound: "default" },
        task, notification,
      }));
    });
  };
}
