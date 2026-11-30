// IPC 域插件：局域网发现与点对点分享（lan-share:*）。
// - 启动即通过 UDP 广播自动发现同网段在线 DYWorker 用户（默认开启，可隐身、可自定义昵称）
// - 会话/项目分享复用 transfer-ipc.mts 的迁移打包与导入落盘流水线
// - 本地插件分享复用 plugin-share.mts 的 .dyplugin 打包与受管目录解包安装流水线

import { randomBytes } from "node:crypto";
import { promises as fsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LanShareService, parseLanShareKind } from "../../lan-share.mts";
import { buildMemorySharePackage, importMemorySharePackage } from "../../memory-share.mts";
import { tryBuildOfflineLocalInstallRunner } from "../../plugin-authoring.mts";
import {
  exportPluginSharePackage,
  resolvePluginCustomizationFromSettings,
  unpackSharePackageToManagedDir,
} from "../../plugin-share.mts";
import { exportFileName, parseTransferPackage } from "../../session-transfer.mts";
import { buildSkillSharePackage, unpackAndImportSkillSharePackage } from "../../skill-share.mts";
import { commitTransferPackageImport, prepareTransferPackagePayload } from "./transfer-ipc.mts";

function loadOrCreateDeviceId(dataDir: string): string {
  const file = path.join(dataDir, "lan-device-id.txt");
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (/^[a-f0-9]{16,64}$/i.test(existing)) return existing;
  } catch {}
  const generated = randomBytes(16).toString("hex");
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, `${generated}\n`, "utf8");
  } catch {}
  return generated;
}

export function resolveLanLoginAccount(settings: any): string {
  const candidates = [
    settings?.account?.username,
    settings?.account?.email,
    settings?.account?.displayName,
    settings?.account?.name,
    typeof settings?.account === "string" ? settings.account : "",
    settings?.channels?.wechat?.userId,
  ];
  for (const item of candidates) {
    const text = String(item || "").trim();
    if (text) return text;
  }
  return "";
}

export function lanShareIpcPlugin(deps: any) {
  return {
    name: "ipc:lan-share",
    // 调用 ctx.plugins.installPackage / setEnabled 时，cordis 4 会校验当前 fiber 是否声明了 loader
    inject: ["sessions", "plugins", "loader", "skills", "memory"],
    apply(ctx: any) {
      const {
        trustedHandle,
        app,
        appVersion,
        readSettings,
        saveSettings,
        getMainWindow,
        getWebContents,
        notifyPluginsUpdated,
        notifyLanIncoming,
      } = deps;

      const dataDir = String(deps.dataDir || app?.getPath?.("userData") || os.tmpdir());
      const deviceId = loadOrCreateDeviceId(dataDir);

      let cachedSettings: any = deps.initialSettings || { lanShare: { enabled: true, nickname: "" } };
      const refreshSettingsSnapshot = async () => {
        try {
          cachedSettings = await readSettings();
        } catch {}
      };

      const broadcast = (channel: string, payload: any) => {
        const list = typeof getWebContents === "function" ? getWebContents() : [];
        for (const wc of list) {
          if (!wc || wc.isDestroyed?.()) continue;
          try {
            wc.send?.(channel, payload);
          } catch {}
        }
      };

      const service = new LanShareService({
        deviceId,
        appVersion: String(appVersion || app?.getVersion?.() || ""),
        ...(deps.serviceOptions || {}),
        getConfig: () => ({
          discoverable: cachedSettings?.lanShare?.enabled !== false,
          nickname: String(cachedSettings?.lanShare?.nickname || ""),
          loginAccount: resolveLanLoginAccount(cachedSettings),
          manualPeers: Array.isArray(cachedSettings?.lanShare?.manualPeers) ? cachedSettings.lanShare.manualPeers : [],
        }),
        onPeersChanged: (peers) => {
          broadcast("lan-share:peers-updated", peers);
        },
        onIncomingOffer: (offer) => {
          broadcast("lan-share:incoming-request", offer);
          const win = getMainWindow?.();
          const needNotify = !win || win.isDestroyed?.() || !win.isVisible?.() || win.isMinimized?.() || !win.isFocused?.();
          if (needNotify) {
            notifyLanIncoming?.(offer);
          }
        },
        onIncomingCancelled: (transferId) => {
          broadcast("lan-share:incoming-cancelled", { transferId });
        },
        onTransferUpdate: (transfer) => {
          broadcast("lan-share:transfer-update", transfer);
        },
        onImportPayload: async (offer, buffer, importOptions) => {
          if (offer.kind === "plugin") {
            const storageRoot = ctx.get("storage")?.root || path.join(ctx.plugins?.dir || dataDir, "data");
            const unpacked = await unpackSharePackageToManagedDir({
              buffer,
              fileName: offer.fileName,
              dataDir,
              storageRoot,
              importData: importOptions?.importData !== false,
              overwriteData: Boolean(importOptions?.overwriteData),
              importConfig: importOptions?.importConfig !== false,
            });
            if (!unpacked?.ok || !unpacked.pluginDir) {
              return unpacked;
            }
            const localFast = await tryBuildOfflineLocalInstallRunner(unpacked.pluginDir);
            const installed = await ctx.plugins.installPackage({
              input: unpacked.pluginDir,
              allowIncompatible: Boolean(importOptions?.allowIncompatible),
              ...(localFast?.ok && localFast.run ? { run: localFast.run } : {}),
            });
            if (!installed?.ok) {
              return installed;
            }
            const entries = typeof ctx.plugins.entries === "function" ? ctx.plugins.entries() : [];
            const matched = entries.find((item: any) =>
              item && (item.id === installed.id || item.name === unpacked.packageName || item.id === unpacked.packageName),
            );
            const entryId = String(matched?.id || installed.id || unpacked.packageName);
            if (matched?.disabled) {
              await ctx.plugins.setEnabled(entryId, true).catch(() => null);
            }
            if (unpacked.pluginConfig !== undefined && typeof ctx.plugins.configure === "function") {
              await ctx.plugins.configure(entryId, unpacked.pluginConfig).catch(() => null);
            }
            notifyPluginsUpdated?.();
            const result = {
              ...installed,
              ok: true,
              entryId,
              packageName: unpacked.packageName,
              displayName: unpacked.displayName,
              version: unpacked.version,
              pluginDir: unpacked.pluginDir,
              importedDataFiles: unpacked.importedDataFiles,
              skippedDataFiles: unpacked.skippedDataFiles,
              importedConfig: unpacked.pluginConfig !== undefined,
            };
            broadcast("lan-share:imported", { kind: "plugin", offer, result });
            return result;
          }

          if (offer.kind === "skill") {
            const result = await unpackAndImportSkillSharePackage({
              buffer,
              skillsService: ctx.skills,
              homeDir: ctx.skills?.homeDir || os.homedir(),
              overwriteExisting: Boolean(importOptions?.overwriteExisting),
              senderName: offer.sender?.displayName,
            });
            if (result?.ok) {
              broadcast("lan-share:imported", { kind: "skill", offer, result });
            }
            return result;
          }

          if (offer.kind === "memory") {
            const result = await importMemorySharePackage({
              buffer,
              memoryService: ctx.memory,
              senderName: offer.sender?.displayName,
            });
            if (result?.ok) {
              broadcast("lan-share:imported", { kind: "memory", offer, result });
            }
            return result;
          }

          // 会话 / 项目迁移包导入
          const parsed = parseTransferPackage(buffer.toString("utf8"));
          if (!parsed.ok || !parsed.package) {
            return { ok: false, error: parsed.error || "收到的会话数据格式无效" };
          }
          const result = await commitTransferPackageImport(ctx, deps, parsed.package, { source: "lan" });
          if (result?.ok) {
            broadcast("lan-share:imported", { kind: offer.kind, offer, result });
          }
          return result;
        },
      });

      const startService = () => service.start().catch(() => {});
      if (deps.initialSettings) {
        void startService();
      } else {
        void refreshSettingsSnapshot().then(startService).catch(() => {});
      }
      deps.onLanShareReady?.({
        syncSettings: (nextSettings: any) => {
          if (nextSettings && typeof nextSettings === "object") {
            cachedSettings = nextSettings;
          }
          service.syncVisibility();
          void service.refreshPeersAsync().catch(() => {});
        },
      });
      ctx.effect(() => () => {
        deps.onLanShareReady?.(null);
        return service.stop();
      });

      trustedHandle("lan-share:get-state", async () => {
        await refreshSettingsSnapshot();
        return { ok: true, ...service.getState() };
      });

      trustedHandle("lan-share:update-config", async (_event, payload) => {
        try {
          const current = await readSettings();
          const prev = current?.lanShare || { enabled: true, nickname: "", manualPeers: [] };
          const nextLanShare = {
            enabled: payload?.enabled !== undefined ? Boolean(payload.enabled) : prev.enabled !== false,
            nickname: payload?.nickname !== undefined ? String(payload.nickname || "").trim().slice(0, 40) : String(prev.nickname || ""),
            manualPeers: Array.isArray(prev.manualPeers) ? prev.manualPeers : [],
          };
          const nextSettings = { ...current, lanShare: nextLanShare };
          await saveSettings(nextSettings);
          cachedSettings = nextSettings;
          service.syncVisibility();
          return { ok: true, ...service.getState() };
        } catch (error: any) {
          return { ok: false, error: String(error?.message || error) };
        }
      });

      trustedHandle("lan-share:refresh-peers", async () => {
        await refreshSettingsSnapshot();
        const peers = await service.refreshPeersAsync();
        return { ok: true, peers, self: service.getIdentity() };
      });

      trustedHandle("lan-share:add-peer", async (_event, payload) => {
        try {
          await refreshSettingsSnapshot();
          const probe = await service.probeManualTarget(String(payload?.address || ""));
          if (!probe.ok) {
            return { ok: false, error: probe.error || "连接目标地址失败" };
          }
          const current = await readSettings();
          const prev = current?.lanShare || { enabled: true, nickname: "", manualPeers: [] };
          const nextList = [
            probe.normalized!,
            ...(Array.isArray(prev.manualPeers) ? prev.manualPeers : []).filter((item: string) => item !== probe.normalized),
          ].slice(0, 20);
          const nextSettings = {
            ...current,
            lanShare: {
              enabled: prev.enabled !== false,
              nickname: String(prev.nickname || ""),
              manualPeers: nextList,
            },
          };
          await saveSettings(nextSettings);
          cachedSettings = nextSettings;
          return {
            ok: true,
            peer: probe.peer,
            peers: service.getPeers(),
            manualPeers: nextList,
            self: service.getIdentity(),
          };
        } catch (error: any) {
          return { ok: false, error: String(error?.message || error) };
        }
      });

      trustedHandle("lan-share:remove-peer", async (_event, payload) => {
        try {
          const target = String(payload?.address || "").trim();
          const current = await readSettings();
          const prev = current?.lanShare || { enabled: true, nickname: "", manualPeers: [] };
          const nextList = (Array.isArray(prev.manualPeers) ? prev.manualPeers : []).filter((item: string) => item !== target);
          const nextSettings = {
            ...current,
            lanShare: {
              enabled: prev.enabled !== false,
              nickname: String(prev.nickname || ""),
              manualPeers: nextList,
            },
          };
          await saveSettings(nextSettings);
          cachedSettings = nextSettings;
          return { ok: true, peers: service.getPeers(), manualPeers: nextList };
        } catch (error: any) {
          return { ok: false, error: String(error?.message || error) };
        }
      });

      trustedHandle("lan-share:send", async (_event, payload) => {
        try {
          await refreshSettingsSnapshot();
          const peerId = String(payload?.peerId || "").trim();
          const kind = parseLanShareKind(payload?.kind) || "session";
          const resolvedAppVersion = String(appVersion || app?.getVersion?.() || "");

          if (kind === "skill") {
            const allSkills = await ctx.skills.read(String(payload?.workspacePath || ""));
            let targets: any[] = [];
            let scopeLabel = "单个技能";
            if (payload?.skillScope === "all") {
              targets = allSkills.filter((item: any) => item && !item.pluginId && !item.builtIn && item.source !== "builtin");
              scopeLabel = "全部个人技能";
            } else {
              const skillId = String(payload?.skillId || "").trim();
              if (!skillId) return { ok: false, error: "缺少要分享的技能标识" };
              const matched = allSkills.find((item: any) => String(item?.id || "") === skillId && !item?.pluginId);
              if (!matched) return { ok: false, error: "找不到要分享的个人技能" };
              targets = [matched];
            }
            const packaged = await buildSkillSharePackage(targets, { appVersion: resolvedAppVersion, scopeLabel });
            if (!packaged.ok || !packaged.buffer) {
              return { ok: false, error: packaged.error || "个人技能打包失败" };
            }
            return await service.sendOffer({
              peerId,
              kind: "skill",
              title: packaged.title!,
              fileName: packaged.fileName!,
              meta: packaged.meta,
              payloadBuffer: packaged.buffer,
            });
          }

          if (kind === "memory") {
            const pages = await ctx.memory.list();
            const memoryScope = payload?.memoryScope === "single" || payload?.memoryScope === "page" ? payload.memoryScope : "all";
            const packaged = buildMemorySharePackage({
              pages,
              scope: memoryScope,
              memoryId: payload?.memoryId,
              pageRelPath: payload?.memoryPageRelPath,
              appVersion: resolvedAppVersion,
            });
            if (!packaged.ok || !packaged.buffer) {
              return { ok: false, error: packaged.error || "记忆打包失败" };
            }
            return await service.sendOffer({
              peerId,
              kind: "memory",
              title: packaged.title!,
              fileName: packaged.fileName!,
              meta: packaged.meta,
              payloadBuffer: packaged.buffer,
            });
          }

          if (kind === "plugin") {
            const target = String(payload?.pluginTarget || "").trim();
            if (!target) return { ok: false, error: "缺少要分享的插件标识" };
            const storageRoot = ctx.get("storage")?.root || path.join(ctx.plugins?.dir || dataDir, "data");
            const entries = typeof ctx.plugins?.entries === "function" ? ctx.plugins.entries() : [];
            const bundles = typeof ctx.plugins?.bundles_ === "function" ? ctx.plugins.bundles_() : [];
            const matchedEntry = entries.find((item: any) => item && (item.id === target || item.name === target));
            const matchedBundle = bundles.find((item: any) => item && (item.name === target || item.packageName === target));
            const customization = resolvePluginCustomizationFromSettings(cachedSettings, [
              matchedBundle?.packageName,
              matchedBundle?.name,
              matchedEntry?.name,
              matchedEntry?.id,
              target,
            ]);
            const tempDir = await fsSync.mkdtemp(path.join(os.tmpdir(), "dyworker-lan-plugin-"));
            const tempFile = path.join(tempDir, "share.dyplugin");
            try {
              const exported = await exportPluginSharePackage(ctx, {
                target,
                outputPath: tempFile,
                includeData: Boolean(payload?.includeData),
                includeConfig: Boolean(payload?.includeConfig),
                dataDir,
                storageRoot,
                appVersion: String(appVersion || app?.getVersion?.() || ""),
                ...(customization ? { customization } : {}),
              });
              if (!exported?.ok || !exported.path) {
                return { ok: false, error: exported?.error || "插件打包失败" };
              }
              const buffer = await fsSync.readFile(exported.path);
              return await service.sendOffer({
                peerId,
                kind: "plugin",
                title: exported.displayName || exported.packageName || target,
                fileName: path.basename(exported.path),
                meta: {
                  packageName: exported.packageName,
                  pluginVersion: exported.version,
                  ...(exported.author ? { author: exported.author } : {}),
                  ...(exported.icon ? { icon: exported.icon } : {}),
                  ...(exported.iconColor ? { iconColor: exported.iconColor } : {}),
                  includesData: exported.includesData,
                  includedDataFiles: exported.includedDataFiles || [],
                  includesConfig: Boolean(exported.includesConfig),
                  warningsCount: exported.warnings?.length || 0,
                },
                payloadBuffer: buffer,
              });
            } finally {
              await fsSync.rm(tempDir, { recursive: true, force: true }).catch(() => {});
            }
          }

          const prepared = await prepareTransferPackagePayload(ctx, deps, {
            kind,
            sessionId: payload?.sessionId,
            workspacePath: payload?.workspacePath,
            includeAttachments: payload?.includeAttachments !== false,
          });
          if (!prepared.ok) return prepared;

          const { title, pkg } = prepared;
          const payloadBuffer = Buffer.from(JSON.stringify(pkg), "utf8");
          return await service.sendOffer({
            peerId,
            kind,
            title,
            fileName: exportFileName(title, kind),
            meta: {
              sessionCount: pkg.sessions.length,
              attachmentCount: pkg.attachments.length,
              skippedAttachmentCount: pkg.skippedAttachments.length,
              projectTitle: pkg.project?.title || "",
            },
            payloadBuffer,
          });
        } catch (error: any) {
          return { ok: false, error: String(error?.message || error) };
        }
      });

      trustedHandle("lan-share:cancel-send", async (_event, payload) => {
        return await service.cancelOutgoing(String(payload?.transferId || "").trim());
      });

      trustedHandle("lan-share:respond-incoming", async (_event, payload) => {
        const transferId = String(payload?.transferId || "").trim();
        const accepted = Boolean(payload?.accepted);
        return await service.respondIncoming(transferId, {
          accepted,
          importOptions: {
            importData: payload?.importData !== false,
            overwriteData: Boolean(payload?.overwriteData),
            overwriteExisting: Boolean(payload?.overwriteExisting),
            importConfig: payload?.importConfig !== false,
            allowIncompatible: Boolean(payload?.allowIncompatible),
          },
        });
      });
    },
  };
}
