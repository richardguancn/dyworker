// 客户端插件热卸载与热挂载工具：供创造模式热同步、推荐卡片创建/打开/恢复复用。
import { requestPluginPanels } from "../PluginSlotView";
import { useLayoutStore } from "../state/layoutStore";
import { pluginHotMountRef } from "../state/sharedRefs";
import { clientHost } from "./clientHostSingleton.ts";
import { removeClient, syncClient, type HotMountResult } from "./hotClient.ts";
export type { HotMountResult } from "./hotClient.ts";

function resolveContributionLabel(meta: Record<string, unknown>, fallback: string): string {
  const raw = meta?.label;
  if (typeof raw === "function") {
    try {
      return String((raw as () => unknown)());
    } catch {
      return fallback;
    }
  }
  return String(raw ?? meta?.id ?? fallback);
}

/** 从客户端宿主与模块加载器卸载指定插件（同时兼容 entry.id 与 package name） */
export async function unmountClientPlugin(idOrName: string, extraName = ""): Promise<void> {
  const id = String(idOrName || "").trim();
  if (!id) return;
  const layout = useLayoutStore.getState();
  const ownsView = clientHost().contributionsFor("conversation.view").some(item =>
    item.pluginId === id && String(item.meta.id ?? item.meta.key ?? "") === layout.conversationView);
  await removeClient(clientHost(), id, extraName);
  const latest = useLayoutStore.getState();
  if (latest.activeWorkspacePage?.pluginId === id) latest.setActiveWorkspacePage(null);
  if (ownsView && latest.conversationView === layout.conversationView) latest.setConversationView("chat");
}

/** 激活插件贡献的界面插槽 */
export function activateClientPluginSlot(
  pluginId: string,
  preferredSlot?: string,
  slotKey?: string,
): string | null {
  const id = String(pluginId || "").trim();
  if (!id) return null;
  const host = clientHost();
  const order = preferredSlot && ["sidebar.right.pane.tab", "workspace.page", "conversation.view"].includes(preferredSlot)
    ? [preferredSlot, "sidebar.right.pane.tab", "workspace.page", "conversation.view"].filter((v, i, arr) => arr.indexOf(v) === i)
    : ["sidebar.right.pane.tab", "workspace.page", "conversation.view"];

  const layout = useLayoutStore.getState();

  for (const slot of order) {
    const contributions = host.contributionsFor(slot).filter((item) => item.pluginId === id);
    if (!contributions.length) continue;

    if (slot === "sidebar.right.pane.tab") {
      layout.setPluginsPageOpen(false);
      layout.setBotTeamPageOpen(false);
      requestPluginPanels(id, ["sidebar.right.pane.tab"], { open: true });
      return slot;
    }

    const picked = slotKey
      ? contributions.find((item) => String(item.meta?.key ?? item.meta?.id ?? "") === slotKey) || contributions[0]
      : contributions[0];
    const key = String(picked.meta?.key ?? picked.meta?.id ?? "");
    if (!key) continue;
    const label = resolveContributionLabel(picked.meta || {}, id);

    if (slot === "workspace.page") {
      layout.setPluginsPageOpen(false);
      layout.setBotTeamPageOpen(false);
      layout.setActiveWorkspacePage({ pluginId: id, key, label });
      return slot;
    }

    if (slot === "conversation.view") {
      layout.setPluginsPageOpen(false);
      layout.setBotTeamPageOpen(false);
      layout.setActiveWorkspacePage(null);
      layout.setConversationView(key);
      return slot;
    }
  }
  return null;
}

/** 重新拉取并热挂载指定插件的客户端半边；可选自动切换到其贡献的 UI 插槽 */
export async function mountClientPlugin(
  idOrName: string,
  options: {
    bridge?: any;
    openSlot?: boolean | string;
    slotKey?: string;
  } = {},
): Promise<HotMountResult> {
  const bridge = options.bridge ?? (globalThis as any).dyworker;
  const rawTarget = String(idOrName || "").trim();
  if (!rawTarget || !bridge?.pluginClientBundles) {
    return { id: rawTarget, ok: false, hasClient: false, slots: [], error: "插件宿主桥接不可用" };
  }

  const result = await syncClient(clientHost(), bridge, rawTarget);
  if (result.ok && result.hasClient && options.openSlot) {
    const slot = activateClientPluginSlot(result.id, typeof options.openSlot === "string" ? options.openSlot : undefined, options.slotKey);
    if (!slot && typeof options.openSlot === "string") {
      return { ...result, ok: false, error: `插件未登记可打开的界面插槽：${options.openSlot}` };
    }
  }
  return result;
}

pluginHotMountRef.current = {
  mountClientPlugin,
  activateClientPluginSlot,
  unmountClientPlugin,
};
