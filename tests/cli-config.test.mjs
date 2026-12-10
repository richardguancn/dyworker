import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findSensitiveReference } from "../electron/host/plugins/sensitive-path-guard.mts";
import { resolveRuntimeConfig } from "../packages/cli/src/credentials.mts";
import { runCli } from "../packages/cli/src/index.mts";
import { cliConfigPath, cliCredentialsPath, resolveDefaultUserDataDir, resolveUserDataDir } from "../packages/cli/src/paths.mts";

function createCapture() {
  let out = "";
  const stream = new Writable({
    write(chunk, _enc, cb) {
      out += chunk.toString("utf8");
      cb();
    },
  });
  return { stream, text: () => out };
}

async function makeTmp(t, prefix = "dyw-cli-cfg-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  return dir;
}

test("三平台默认 userData 路径与显式覆盖优先级", () => {
  assert.equal(
    resolveDefaultUserDataDir("darwin", {}, "/Users/tester"),
    path.join("/Users/tester", "Library", "Application Support", "DYWorker"),
  );
  assert.equal(
    resolveDefaultUserDataDir("win32", { APPDATA: "C:\\Users\\tester\\AppData\\Roaming" }, "C:\\Users\\tester"),
    path.join("C:\\Users\\tester\\AppData\\Roaming", "DYWorker"),
  );
  assert.equal(
    resolveDefaultUserDataDir("linux", { XDG_CONFIG_HOME: "/home/tester/.cfg" }, "/home/tester"),
    path.join("/home/tester/.cfg", "DYWorker"),
  );
  assert.equal(
    resolveUserDataDir({
      homeFlag: "/custom/home-flag",
      env: { DYWORKER_HOME: "/env/home", DYWORKER_USER_DATA_DIR: "/env/ud" },
    }),
    path.resolve("/custom/home-flag"),
  );
  assert.equal(
    resolveUserDataDir({
      env: { DYWORKER_HOME: "/env/home", DYWORKER_USER_DATA_DIR: "/env/ud" },
    }),
    path.resolve("/env/home"),
  );
});

test("配置优先级与绝不覆盖桌面 settings.json 密文，cli-credentials 强制 0600", async (t) => {
  const home = await makeTmp(t);
  const desktopFile = path.join(home, "settings.json");
  const desktopPayload = {
    endpoint: "https://desktop.example.com/v1/chat/completions",
    model: "desktop-model",
    apiKey: "BASE64_ENCRYPTED_SECRET_PAYLOAD",
    encrypted: true,
    approvalMode: "interactive",
    profiles: [
      { id: "p1", name: "政务专线", endpoint: "https://gov.example.com/v1/chat/completions", model: "gov-pro", apiKey: "ENC_P1", encrypted: true },
    ],
  };
  await fs.writeFile(desktopFile, JSON.stringify(desktopPayload, null, 2), "utf8");

  // 1. CLI 登录落盘 cli-credentials.json（0600），且不得修改 settings.json
  const out1 = createCapture();
  const err1 = createCapture();
  const code1 = await runCli(
    ["auth", "login", "--api-key", "sk-cli-secret", "--base-url", "https://cli.example.com/v1/chat/completions", "--model", "cli-model"],
    { env: { DYWORKER_HOME: home }, stdout: out1.stream, stderr: err1.stream },
  );
  assert.equal(code1, 0);
  const afterDesktopRaw = await fs.readFile(desktopFile, "utf8");
  assert.deepEqual(JSON.parse(afterDesktopRaw), desktopPayload, "桌面 settings.json 应保持原样不改写");

  if (process.platform !== "win32") {
    const stat = await fs.stat(cliCredentialsPath(home));
    assert.equal(stat.mode & 0o777, 0o600, "cli-credentials.json 权限应为 0600");
  }

  // 2. config set 落盘 cli-config.json
  const out2 = createCapture();
  const code2 = await runCli(
    ["config", "set", "approvalMode", "auto"],
    { env: { DYWORKER_HOME: home }, stdout: out2.stream, stderr: createCapture().stream },
  );
  assert.equal(code2, 0);
  assert.ok(await fs.stat(cliConfigPath(home)));

  // 3. 验证层级：CLI flag > 环境变量 > cli-credentials/config > 桌面 settings
  const fromCreds = await resolveRuntimeConfig({ userDataDir: home, env: {} });
  assert.equal(fromCreds.settings.apiKey, "sk-cli-secret");
  assert.equal(fromCreds.settings.model, "cli-model");
  assert.equal(fromCreds.settings.approvalMode, "auto");
  assert.equal(fromCreds.sources.apiKey, "cli-credentials");

  const fromEnv = await resolveRuntimeConfig({
    userDataDir: home,
    env: {
      OPENAI_API_KEY: "sk-env-openai",
      DYWORKER_MODEL: "env-model",
      DYWORKER_APPROVAL_MODE: "full-access",
    },
  });
  assert.equal(fromEnv.settings.apiKey, "sk-env-openai");
  assert.equal(fromEnv.settings.model, "env-model");
  assert.equal(fromEnv.settings.approvalMode, "full-access");
  assert.equal(fromEnv.sources.apiKey, "env:OPENAI_API_KEY");

  const fromFlags = await resolveRuntimeConfig({
    userDataDir: home,
    env: { DYWORKER_API_KEY: "sk-env-dyw", DYWORKER_MODEL: "env-model" },
    flags: { apiKey: "sk-flag", model: "flag-model", runtime: "dsh" },
  });
  assert.equal(fromFlags.settings.apiKey, "sk-flag");
  assert.equal(fromFlags.settings.model, "flag-model");
  assert.equal(fromFlags.runtime, "dsh");
  assert.equal(fromFlags.sources.apiKey, "cli-flag");
});

test("auth status / config path / doctor --json 输出正确结构", async (t) => {
  const home = await makeTmp(t);
  await runCli(
    ["auth", "login", "--api-key", "sk-1234567890", "--base-url", "https://api.example.com/v1/chat/completions", "--model", "deepseek-chat"],
    { env: { DYWORKER_HOME: home }, stdout: createCapture().stream, stderr: createCapture().stream },
  );

  const authOut = createCapture();
  assert.equal(
    await runCli(["auth", "status", "--json"], { env: { DYWORKER_HOME: home }, stdout: authOut.stream, stderr: createCapture().stream }),
    0,
  );
  const authJson = JSON.parse(authOut.text());
  assert.equal(authJson.effective.hasApiKey, true);
  assert.ok(!authJson.effective.apiKeyMasked.includes("1234567890"));

  const docOut = createCapture();
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }] }),
  });
  assert.equal(
    await runCli(["doctor", "--probe", "--json"], {
      env: { DYWORKER_HOME: home },
      stdout: docOut.stream,
      stderr: createCapture().stream,
      fetchImpl: mockFetch,
    }),
    0,
  );
  const docJson = JSON.parse(docOut.text());
  assert.equal(docJson.ok, true);
  assert.equal(docJson.modelConfig.probe.ok, true);
  assert.equal(docJson.modelConfig.probe.count, 2);
});

test("敏感路径守卫保护 cli-credentials.json", () => {
  const hit = findSensitiveReference({ path: "/Users/test/Library/Application Support/DYWorker/cli-credentials.json" }, "read_file");
  assert.ok(hit, "cli-credentials.json 应触发敏感路径守卫");
  assert.equal(hit.label, "DYWorker 凭据库");
});

test("无头渠道环境变量注入、config set reasoningEffort 与 dyw models --remote --json", async (t) => {
  const home = await makeTmp(t);
  await runCli(["config", "set", "reasoningEffort", "high"], {
    env: { DYWORKER_HOME: home },
    stdout: createCapture().stream,
    stderr: createCapture().stream,
  });

  const resolved = await resolveRuntimeConfig({
    userDataDir: home,
    env: {
      DYWORKER_BASE_URL: "https://api.example.com/v1/chat/completions",
      DYWORKER_MODEL: "deepseek-reasoner",
      DYWORKER_API_KEY: "sk-models",
      DYWORKER_FEISHU_APP_ID: "cli_fs_id",
      DYWORKER_FEISHU_APP_SECRET: "cli_fs_sec",
      DYWORKER_QQ_APP_ID: "cli_qq_id",
      DYWORKER_QQ_APP_SECRET: "cli_qq_sec",
      DYWORKER_WECHAT_TOKEN: "wx_tok",
      DYWORKER_WECHAT_USER_ID: "wx_uid",
    },
  });
  assert.equal(resolved.settings.reasoningEffort, "high");
  assert.equal(resolved.settings.channels.feishu.enabled, true);
  assert.equal(resolved.settings.channels.feishu.appSecret, "cli_fs_sec");
  assert.equal(resolved.settings.channels.qq.appId, "cli_qq_id");
  assert.equal(resolved.settings.channels.wechat.token, "wx_tok");

  const modelsOut = createCapture();
  const code = await runCli(["models", "--remote", "--json"], {
    env: {
      DYWORKER_HOME: home,
      DYWORKER_BASE_URL: "https://api.example.com/v1/chat/completions",
      DYWORKER_MODEL: "deepseek-reasoner",
      DYWORKER_API_KEY: "sk-models",
    },
    stdout: modelsOut.stream,
    stderr: createCapture().stream,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: [{ id: "deepseek-chat", context_length: 128000 }, { id: "deepseek-reasoner" }] }),
    }),
  });
  assert.equal(code, 0);
  const modelsJson = JSON.parse(modelsOut.text());
  assert.equal(modelsJson.current.model, "deepseek-reasoner");
  assert.equal(modelsJson.remote.ok, true);
  assert.equal(modelsJson.remote.models.length, 2);
});

test("dyw auth channel 管理 QQ / 飞书 / 微信 凭据并保持桌面 settings.json 只读", async (t) => {
  const home = await makeTmp(t);
  const desktopFile = path.join(home, "settings.json");
  const desktopPayload = JSON.stringify({ endpoint: "https://desktop.local/v1", model: "desktop-m" }, null, 2);
  await fs.writeFile(desktopFile, desktopPayload, "utf8");

  assert.equal(
    await runCli(
      ["auth", "channel", "feishu", "--app-id", "fs_cli_1", "--app-secret", "fs_sec_1", "--json"],
      { env: { DYWORKER_HOME: home }, stdout: createCapture().stream, stderr: createCapture().stream },
    ),
    0,
  );
  assert.equal(
    await runCli(
      ["auth", "channel", "wechat", "--token", "wx_tok_123456", "--user-id", "wx_u1", "--json"],
      { env: { DYWORKER_HOME: home }, stdout: createCapture().stream, stderr: createCapture().stream },
    ),
    0,
  );

  const statusOut = createCapture();
  assert.equal(
    await runCli(["auth", "status", "--json"], {
      env: { DYWORKER_HOME: home },
      stdout: statusOut.stream,
      stderr: createCapture().stream,
    }),
    0,
  );
  const statusJson = JSON.parse(statusOut.text());
  assert.equal(statusJson.channels.feishu.enabled, true);
  assert.equal(statusJson.channels.feishu.appId, "fs_cli_1");
  assert.equal(statusJson.channels.feishu.hasSecret, true);
  assert.equal(statusJson.channels.wechat.enabled, true);
  assert.ok(!statusJson.channels.wechat.tokenMasked.includes("wx_tok_123456"));

  if (process.platform !== "win32") {
    const stat = await fs.stat(path.join(home, "cli-credentials.json"));
    assert.equal(stat.mode & 0o777, 0o600);
  }

  assert.equal(
    await runCli(["auth", "channel", "remove", "feishu", "--json"], {
      env: { DYWORKER_HOME: home },
      stdout: createCapture().stream,
      stderr: createCapture().stream,
    }),
    0,
  );
  const resolved = await resolveRuntimeConfig({ userDataDir: home, env: {} });
  assert.equal(Boolean(resolved.settings.channels.feishu?.appId), false);
  assert.equal(resolved.settings.channels.wechat.token, "wx_tok_123456");
  // 确认桌面 settings.json 未被改写
  assert.equal(await fs.readFile(desktopFile, "utf8"), desktopPayload);
});

test("无桌面配置时 approvalMode 来源为 default、doctor --probe 失败返回非 0、models 列出 CLI 档案", async (t) => {
  const home = await makeTmp(t);
  const resolved = await resolveRuntimeConfig({ userDataDir: home, env: {} });
  assert.equal(resolved.sources.approvalMode, "default");

  const docFailOut = createCapture();
  const docCode = await runCli(["doctor", "--probe", "--json"], {
    env: { DYWORKER_HOME: home },
    stdout: docFailOut.stream,
    stderr: createCapture().stream,
  });
  assert.equal(docCode, 1);
  assert.equal(JSON.parse(docFailOut.text()).ok, false);

  await runCli(
    ["auth", "login", "--profile", "work", "--default", "--api-key", "sk-work-1", "--base-url", "https://work.local/v1", "--model", "work-m", "--json"],
    { env: { DYWORKER_HOME: home }, stdout: createCapture().stream, stderr: createCapture().stream },
  );
  const modelsOut = createCapture();
  const modelsCode = await runCli(["models", "--json"], {
    env: { DYWORKER_HOME: home },
    stdout: modelsOut.stream,
    stderr: createCapture().stream,
  });
  assert.equal(modelsCode, 0);
  const modelsJson = JSON.parse(modelsOut.text());
  const workProfile = modelsJson.profiles.find((p) => p.name === "work");
  assert.ok(workProfile);
  assert.equal(workProfile.source, "cli");
  assert.equal(workProfile.isDefault, true);
  assert.equal(workProfile.model, "work-m");

  // dyw config unset 清除配置项
  assert.equal(
    await runCli(["config", "set", "approvalMode", "auto", "--json"], {
      env: { DYWORKER_HOME: home },
      stdout: createCapture().stream,
      stderr: createCapture().stream,
    }),
    0,
  );
  const unsetOut = createCapture();
  assert.equal(
    await runCli(["config", "unset", "approvalMode", "--json"], {
      env: { DYWORKER_HOME: home },
      stdout: unsetOut.stream,
      stderr: createCapture().stream,
    }),
    0,
  );
  assert.equal(JSON.parse(unsetOut.text()).removed, true);
  const getAfterUnset = createCapture();
  await runCli(["config", "get", "approvalMode", "--json"], {
    env: { DYWORKER_HOME: home },
    stdout: getAfterUnset.stream,
    stderr: createCapture().stream,
  });
  assert.equal(JSON.parse(getAfterUnset.text()).value, null);

  // servePort 合法范围校验（1-65535）
  const badPortErr = createCapture();
  assert.equal(
    await runCli(["config", "set", "servePort", "99999"], {
      env: { DYWORKER_HOME: home },
      stdout: createCapture().stream,
      stderr: badPortErr.stream,
    }),
    2,
  );
  assert.ok(badPortErr.text().includes("1-65535"));
  assert.equal(
    await runCli(["config", "set", "servePort", "4321", "--json"], {
      env: { DYWORKER_HOME: home },
      stdout: createCapture().stream,
      stderr: createCapture().stream,
    }),
    0,
  );
});

test("auth login 交互输入在提示输出前先关闭回显 (setRawMode(true)) 且掩码显示", async (t) => {
  const home = await makeTmp(t);
  const events = [];
  const ttyIn = new PassThrough();
  ttyIn.isTTY = true;
  ttyIn.isRaw = false;
  ttyIn.setRawMode = (mode) => {
    ttyIn.isRaw = mode;
    events.push(`raw:${mode}`);
  };

  let errOut = "";
  const errStream = new Writable({
    write(chunk, _enc, cb) {
      const s = chunk.toString("utf8");
      errOut += s;
      events.push(`stderr:${s}`);
      cb();
    },
  });

  const runPromise = runCli(["auth", "login", "--base-url", "https://mock.local/v1", "--model", "m1", "--json"], {
    env: { DYWORKER_HOME: home },
    stdin: ttyIn,
    stdout: createCapture().stream,
    stderr: errStream,
  });

  // 等待进入 readSecretMasked 后发送密钥并回车
  await new Promise((r) => setTimeout(r, 20));
  ttyIn.write("sk-tty-secret\r");
  const code = await runPromise;
  assert.equal(code, 0);

  const firstRawIdx = events.indexOf("raw:true");
  const promptIdx = events.findIndex((e) => e.startsWith("stderr:") && e.includes("API Key"));
  assert.ok(firstRawIdx >= 0 && promptIdx > firstRawIdx, `setRawMode(true) 必须早于提示语写入：${JSON.stringify(events)}`);
  assert.equal(errOut.includes("sk-tty-secret"), false);
  assert.ok(errOut.includes("*************"));
});

test("@dyworker/cli dependencies 满足 --legacy-peer-deps 传递必需 peerDependencies 闭包", async () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const cliPkg = JSON.parse(await fs.readFile(path.join(rootDir, "packages/cli/package.json"), "utf8"));
  const rootNm = path.join(rootDir, "node_modules");

  const installed = new Map();
  const queue = Object.keys(cliPkg.dependencies || {});
  while (queue.length) {
    const pkgName = queue.shift();
    if (installed.has(pkgName)) continue;
    const pkgDir = path.join(rootNm, pkgName);
    const pjPath = path.join(pkgDir, "package.json");
    let pj;
    try {
      pj = JSON.parse(await fs.readFile(pjPath, "utf8"));
    } catch {
      continue;
    }
    installed.set(pkgName, { pkgDir, pj });
    for (const depName of Object.keys(pj.dependencies || {})) {
      if (!installed.has(depName)) queue.push(depName);
    }
  }

  const missing = [];
  for (const [pkgName, { pkgDir, pj }] of installed) {
    const peers = pj.peerDependencies || {};
    const meta = pj.peerDependenciesMeta || {};
    for (const peerName of Object.keys(peers)) {
      if (meta[peerName]?.optional) continue;
      let hasNested = false;
      try {
        await fs.access(path.join(pkgDir, "node_modules", peerName));
        hasNested = true;
      } catch {}
      if (!installed.has(peerName) && !hasNested) {
        missing.push(`${peerName} <- ${pkgName}`);
      }
    }
  }

  assert.deepEqual(missing, [], `存在未闭包的必需 peerDependencies: ${missing.join(", ")}`);
});
