import { promises as fs } from "node:fs";
import path from "node:path";
import { deserializeSettings, normalizeApprovalMode } from "../../../electron/settings.mts";
import { cliConfigPath, cliCredentialsPath, desktopSettingsPath } from "./paths.mts";

export interface CliProfileCredential {
  endpoint?: string;
  model?: string;
  apiKey?: string;
}

export interface CliChannelCredentials {
  qq?: { enabled?: boolean; appId?: string; appSecret?: string };
  feishu?: { enabled?: boolean; appId?: string; appSecret?: string };
  wechat?: { enabled?: boolean; token?: string; userId?: string; baseUrl?: string };
}

export interface CliCredentialsFile {
  apiKey?: string;
  endpoint?: string;
  model?: string;
  defaultProfile?: string;
  profiles?: Record<string, CliProfileCredential>;
  channels?: CliChannelCredentials;
  updatedAt?: string;
}

export interface CliConfigFile {
  endpoint?: string;
  model?: string;
  profile?: string;
  approvalMode?: string;
  reasoningEffort?: string;
  runtime?: "native" | "dsh";
  maxTurns?: number;
  browserCdp?: boolean;
  computerUse?: boolean;
  mountPlugins?: boolean;
  serveHost?: string;
  servePort?: number;
  mcpServers?: any[];
  disabledMcpIds?: string[];
  updatedAt?: string;
}

export interface RuntimeConfigResolution {
  userDataDir: string;
  runtime: "native" | "dsh";
  settings: any;
  sources: {
    apiKey: string;
    endpoint: string;
    model: string;
    approvalMode: string;
    runtime: string;
    profile: string;
  };
  cliConfig: CliConfigFile;
  cliCredentials: CliCredentialsFile;
  desktopSettingsFound: boolean;
}

async function readJsonSafe<T>(filePath: string, fallback: T): Promise<{ exists: boolean; data: T }> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return { exists: true, data: parsed as T };
    }
    return { exists: true, data: fallback };
  } catch (error: any) {
    if (error?.code === "ENOENT") return { exists: false, data: fallback };
    return { exists: true, data: fallback };
  }
}

async function writeJsonWithMode(filePath: string, data: any, mode?: number): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    ...(mode ? { mode } : {}),
  });
  await fs.rename(temp, filePath);
  if (mode) {
    await fs.chmod(filePath, mode).catch(() => {});
  }
}

export function maskSecret(value: string): string {
  const s = String(value || "").trim();
  if (!s) return "（未配置）";
  if (s.length <= 8) return "*".repeat(s.length);
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

export async function readDesktopSettingsReadOnly(userDataDir: string): Promise<{ exists: boolean; settings: any }> {
  const { exists, data } = await readJsonSafe<Record<string, any>>(desktopSettingsPath(userDataDir), {});
  const settings = deserializeSettings(data, null);
  return { exists, settings };
}

export async function readCliCredentials(userDataDir: string): Promise<CliCredentialsFile> {
  const { data } = await readJsonSafe<CliCredentialsFile>(cliCredentialsPath(userDataDir), {});
  return data && typeof data === "object" && !Array.isArray(data) ? data : {};
}

export async function saveCliCredential(
  userDataDir: string,
  payload: {
    apiKey?: string;
    endpoint?: string;
    model?: string;
    profile?: string;
    setDefaultProfile?: boolean;
    channels?: CliChannelCredentials;
  },
): Promise<string> {
  const filePath = cliCredentialsPath(userDataDir);
  const current = await readCliCredentials(userDataDir);
  const next: CliCredentialsFile = {
    ...current,
    profiles: { ...(current.profiles || {}) },
    updatedAt: new Date().toISOString(),
  };
  if (payload.channels) {
    next.channels = {
      ...(current.channels || {}),
      ...payload.channels,
    };
  }
  const profileKey = String(payload.profile || "").trim();
  if (profileKey) {
    const existing = next.profiles?.[profileKey] || {};
    next.profiles![profileKey] = {
      ...existing,
      ...(payload.endpoint !== undefined ? { endpoint: String(payload.endpoint).trim() } : {}),
      ...(payload.model !== undefined ? { model: String(payload.model).trim() } : {}),
      ...(payload.apiKey !== undefined ? { apiKey: String(payload.apiKey).trim() } : {}),
    };
    if (payload.setDefaultProfile) {
      next.defaultProfile = profileKey;
    }
  } else {
    if (payload.apiKey !== undefined) next.apiKey = String(payload.apiKey).trim();
    if (payload.endpoint !== undefined) next.endpoint = String(payload.endpoint).trim();
    if (payload.model !== undefined) next.model = String(payload.model).trim();
  }
  await writeJsonWithMode(filePath, next, 0o600);
  return filePath;
}

export async function removeCliCredential(userDataDir: string, profile?: string): Promise<boolean> {
  const filePath = cliCredentialsPath(userDataDir);
  const current = await readCliCredentials(userDataDir);
  if (profile) {
    const key = String(profile).trim();
    if (!current.profiles || !(key in current.profiles)) return false;
    delete current.profiles[key];
    if (current.defaultProfile === key) delete current.defaultProfile;
    current.updatedAt = new Date().toISOString();
    await writeJsonWithMode(filePath, current, 0o600);
    return true;
  }
  try {
    await fs.rm(filePath, { force: true });
    return true;
  } catch {
    return false;
  }
}

export async function removeCliChannelCredential(
  userDataDir: string,
  channel: "qq" | "feishu" | "wechat",
): Promise<boolean> {
  const filePath = cliCredentialsPath(userDataDir);
  const current = await readCliCredentials(userDataDir);
  if (!current.channels || !(channel in current.channels)) return false;
  const nextChannels = { ...current.channels };
  delete nextChannels[channel];
  await writeJsonWithMode(
    filePath,
    {
      ...current,
      channels: nextChannels,
      updatedAt: new Date().toISOString(),
    },
    0o600,
  );
  return true;
}

export async function readCliConfig(userDataDir: string): Promise<CliConfigFile> {
  const { data } = await readJsonSafe<CliConfigFile>(cliConfigPath(userDataDir), {});
  return data && typeof data === "object" && !Array.isArray(data) ? data : {};
}

export async function writeCliConfig(userDataDir: string, next: CliConfigFile): Promise<string> {
  const filePath = cliConfigPath(userDataDir);
  await writeJsonWithMode(filePath, { ...next, updatedAt: new Date().toISOString() }, 0o600);
  return filePath;
}

function findDesktopProfile(desktopSettings: any, target: string) {
  const needle = String(target || "").trim().toLowerCase();
  if (!needle) return null;
  const list = Array.isArray(desktopSettings?.profiles) ? desktopSettings.profiles : [];
  return (
    list.find((p: any) => String(p?.id || "").trim().toLowerCase() === needle)
    || list.find((p: any) => String(p?.name || "").trim().toLowerCase() === needle)
    || list.find((p: any) => String(p?.model || "").trim().toLowerCase() === needle)
    || null
  );
}

export function mergeChannelsConfig(desktopChannels: any, cliChannels: CliChannelCredentials | undefined, env: Record<string, string | undefined>) {
  const base = desktopChannels && typeof desktopChannels === "object" ? desktopChannels : {};
  const qqBase = { ...(base.qq || {}), ...(cliChannels?.qq || {}) };
  if (env.DYWORKER_QQ_APP_ID || env.DYWORKER_QQ_APP_SECRET) {
    qqBase.enabled = true;
    if (env.DYWORKER_QQ_APP_ID) qqBase.appId = env.DYWORKER_QQ_APP_ID.trim();
    if (env.DYWORKER_QQ_APP_SECRET) qqBase.appSecret = env.DYWORKER_QQ_APP_SECRET.trim();
  }
  const feishuBase = { ...(base.feishu || {}), ...(cliChannels?.feishu || {}) };
  if (env.DYWORKER_FEISHU_APP_ID || env.DYWORKER_FEISHU_APP_SECRET) {
    feishuBase.enabled = true;
    if (env.DYWORKER_FEISHU_APP_ID) feishuBase.appId = env.DYWORKER_FEISHU_APP_ID.trim();
    if (env.DYWORKER_FEISHU_APP_SECRET) feishuBase.appSecret = env.DYWORKER_FEISHU_APP_SECRET.trim();
  }
  const wechatBase = { ...(base.wechat || {}), ...(cliChannels?.wechat || {}) };
  if (env.DYWORKER_WECHAT_TOKEN || env.DYWORKER_WECHAT_USER_ID) {
    wechatBase.enabled = true;
    if (env.DYWORKER_WECHAT_TOKEN) wechatBase.token = env.DYWORKER_WECHAT_TOKEN.trim();
    if (env.DYWORKER_WECHAT_USER_ID) wechatBase.userId = env.DYWORKER_WECHAT_USER_ID.trim();
    if (env.DYWORKER_WECHAT_BASE_URL) wechatBase.baseUrl = env.DYWORKER_WECHAT_BASE_URL.trim();
  }
  return {
    ...base,
    qq: qqBase,
    feishu: feishuBase,
    wechat: wechatBase,
  };
}

function mergeMcpServers(desktopServers: any, cliServers: any[] | undefined, disabledMcpIds: string[] | undefined) {
  const baseList = Array.isArray(desktopServers) ? desktopServers.map((s) => ({ ...s })) : [];
  const cliList = Array.isArray(cliServers) ? cliServers : [];
  const disabledSet = new Set((Array.isArray(disabledMcpIds) ? disabledMcpIds : []).map((s) => String(s).trim()).filter(Boolean));
  const merged: any[] = [];
  const indexByKey = new Map<string, number>();

  for (const s of baseList) {
    if (!s || typeof s !== "object") continue;
    const key = String(s.id || s.name || "").trim();
    if (key) indexByKey.set(key, merged.length);
    merged.push({ ...s, source: "desktop" });
  }

  for (const s of cliList) {
    if (!s || typeof s !== "object") continue;
    const key = String(s.id || s.name || "").trim();
    const entry = { ...s, source: "cli" };
    if (key && indexByKey.has(key)) {
      merged[indexByKey.get(key)!] = entry;
    } else {
      if (key) indexByKey.set(key, merged.length);
      merged.push(entry);
    }
  }

  return merged.map((s) => {
    const key = String(s.id || s.name || "").trim();
    if (key && disabledSet.has(key)) {
      return { ...s, enabled: false };
    }
    return s;
  });
}

/**
 * 解析运行时有效配置。
 * 优先级：CLI flags > 环境变量 > cli-credentials.json + cli-config.json > 只读桌面 settings.json。
 */
export async function resolveRuntimeConfig(options: {
  userDataDir: string;
  env?: Record<string, string | undefined>;
  flags?: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    profile?: string;
    approval?: string;
    runtime?: string;
    reasoningEffort?: string;
  };
}): Promise<RuntimeConfigResolution> {
  const env = options.env || process.env;
  const flags = options.flags || {};
  const [desktop, cliConfig, cliCredentials] = await Promise.all([
    readDesktopSettingsReadOnly(options.userDataDir),
    readCliConfig(options.userDataDir),
    readCliCredentials(options.userDataDir),
  ]);

  const baseSettings = { ...desktop.settings };
  const profileName = String(
    flags.profile
      || env.DYWORKER_PROFILE
      || cliConfig.profile
      || cliCredentials.defaultProfile
      || "",
  ).trim();

  const profileSource = flags.profile
    ? "cli-flag"
    : env.DYWORKER_PROFILE
      ? "env:DYWORKER_PROFILE"
      : cliConfig.profile
        ? "cli-config"
        : cliCredentials.defaultProfile
          ? "cli-credentials"
          : "none";

  const matchedDesktopProfile = profileName ? findDesktopProfile(baseSettings, profileName) : null;
  const matchedCliProfile = profileName && cliCredentials.profiles
    ? (cliCredentials.profiles[profileName]
      || (matchedDesktopProfile?.id ? cliCredentials.profiles[matchedDesktopProfile.id] : undefined)
      || (matchedDesktopProfile?.name ? cliCredentials.profiles[matchedDesktopProfile.name] : undefined))
    : undefined;

  let endpoint = String(baseSettings.endpoint || "").trim();
  let endpointSource = endpoint ? "desktop-settings" : "none";
  if (matchedDesktopProfile?.endpoint) {
    endpoint = String(matchedDesktopProfile.endpoint).trim();
    endpointSource = `desktop-profile:${matchedDesktopProfile.name || matchedDesktopProfile.id}`;
  }
  if (cliConfig.endpoint) {
    endpoint = String(cliConfig.endpoint).trim();
    endpointSource = "cli-config";
  }
  if (cliCredentials.endpoint) {
    endpoint = String(cliCredentials.endpoint).trim();
    endpointSource = "cli-credentials";
  }
  if (matchedCliProfile?.endpoint) {
    endpoint = String(matchedCliProfile.endpoint).trim();
    endpointSource = `cli-credentials:profile:${profileName}`;
  }
  if (env.DYWORKER_BASE_URL) {
    endpoint = String(env.DYWORKER_BASE_URL).trim();
    endpointSource = "env:DYWORKER_BASE_URL";
  } else if (env.OPENAI_BASE_URL) {
    endpoint = String(env.OPENAI_BASE_URL).trim();
    endpointSource = "env:OPENAI_BASE_URL";
  }
  if (flags.baseUrl) {
    endpoint = String(flags.baseUrl).trim();
    endpointSource = "cli-flag";
  }

  let model = String(baseSettings.model || "").trim();
  let modelSource = model ? "desktop-settings" : "none";
  if (matchedDesktopProfile?.model) {
    model = String(matchedDesktopProfile.model).trim();
    modelSource = `desktop-profile:${matchedDesktopProfile.name || matchedDesktopProfile.id}`;
  }
  if (cliConfig.model) {
    model = String(cliConfig.model).trim();
    modelSource = "cli-config";
  }
  if (cliCredentials.model) {
    model = String(cliCredentials.model).trim();
    modelSource = "cli-credentials";
  }
  if (matchedCliProfile?.model) {
    model = String(matchedCliProfile.model).trim();
    modelSource = `cli-credentials:profile:${profileName}`;
  }
  if (env.DYWORKER_MODEL) {
    model = String(env.DYWORKER_MODEL).trim();
    modelSource = "env:DYWORKER_MODEL";
  }
  if (flags.model) {
    model = String(flags.model).trim();
    modelSource = "cli-flag";
  }

  let apiKey = String(baseSettings.apiKey || "").trim();
  let apiKeySource = apiKey ? "desktop-settings" : "none";
  if (cliCredentials.apiKey) {
    apiKey = String(cliCredentials.apiKey).trim();
    apiKeySource = "cli-credentials";
  }
  if (matchedCliProfile?.apiKey) {
    apiKey = String(matchedCliProfile.apiKey).trim();
    apiKeySource = `cli-credentials:profile:${profileName}`;
  }
  if (env.DYWORKER_API_KEY) {
    apiKey = String(env.DYWORKER_API_KEY).trim();
    apiKeySource = "env:DYWORKER_API_KEY";
  } else if (env.OPENAI_API_KEY) {
    apiKey = String(env.OPENAI_API_KEY).trim();
    apiKeySource = "env:OPENAI_API_KEY";
  } else if (env.DEEPSEEK_API_KEY) {
    apiKey = String(env.DEEPSEEK_API_KEY).trim();
    apiKeySource = "env:DEEPSEEK_API_KEY";
  }
  if (flags.apiKey) {
    apiKey = String(flags.apiKey).trim();
    apiKeySource = "cli-flag";
  }

  let approvalMode = normalizeApprovalMode(baseSettings.approvalMode || "reviewer");
  let approvalSource = desktop.exists && baseSettings.approvalMode ? "desktop-settings" : "default";
  if (cliConfig.approvalMode) {
    approvalMode = normalizeApprovalMode(cliConfig.approvalMode);
    approvalSource = "cli-config";
  }
  if (env.DYWORKER_APPROVAL_MODE) {
    approvalMode = normalizeApprovalMode(env.DYWORKER_APPROVAL_MODE);
    approvalSource = "env:DYWORKER_APPROVAL_MODE";
  }
  if (flags.approval) {
    approvalMode = normalizeApprovalMode(flags.approval);
    approvalSource = "cli-flag";
  }

  const normalizeRuntime = (v: unknown) => (String(v || "").trim().toLowerCase() === "dsh" ? "dsh" : "native");
  let runtime: "native" | "dsh" = "native";
  let runtimeSource = "default";
  if (cliConfig.runtime) {
    runtime = normalizeRuntime(cliConfig.runtime);
    runtimeSource = "cli-config";
  }
  if (env.DYWORKER_RUNTIME) {
    runtime = normalizeRuntime(env.DYWORKER_RUNTIME);
    runtimeSource = "env:DYWORKER_RUNTIME";
  }
  if (flags.runtime) {
    runtime = normalizeRuntime(flags.runtime);
    runtimeSource = "cli-flag";
  }

  let reasoningEffort = String(baseSettings.reasoningEffort || "").trim();
  if (cliConfig.reasoningEffort) reasoningEffort = String(cliConfig.reasoningEffort).trim();
  if (env.DYWORKER_REASONING_EFFORT) reasoningEffort = String(env.DYWORKER_REASONING_EFFORT).trim();
  if (flags.reasoningEffort) reasoningEffort = String(flags.reasoningEffort).trim();

  const profiles = Array.isArray(baseSettings.profiles)
    ? baseSettings.profiles.map((p: any) => {
        const cliProf = cliCredentials.profiles?.[p.id] || cliCredentials.profiles?.[p.name];
        return cliProf?.apiKey ? { ...p, apiKey: cliProf.apiKey } : p;
      })
    : [];

  const settings = {
    ...baseSettings,
    endpoint,
    model,
    apiKey,
    approvalMode,
    reasoningEffort,
    profiles,
    mcpServers: mergeMcpServers(baseSettings.mcpServers, cliConfig.mcpServers, cliConfig.disabledMcpIds),
    channels: mergeChannelsConfig(baseSettings.channels, cliCredentials.channels, env),
  };

  return {
    userDataDir: options.userDataDir,
    runtime,
    settings,
    sources: {
      apiKey: apiKeySource,
      endpoint: endpointSource,
      model: modelSource,
      approvalMode: approvalSource,
      runtime: runtimeSource,
      profile: profileSource,
    },
    cliConfig,
    cliCredentials,
    desktopSettingsFound: desktop.exists,
  };
}
