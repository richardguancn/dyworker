// 把插件注册进插槽的界面贡献渲染出来，并让插件能"请求打开"宿主的面板。
//
// 分工：
//   - 插件通过 ctx.slots.register({ name: "sidebar.right.pane.tab", ... }, 组件) 登记贡献
//   - 这里把贡献渲染成 React 元素（props 带上插槽元信息与它声明的 inject()）
//   - 插件登记后由本模块通知壳层「请给我开一个右侧面板标签」，从而接进**已有的工具面板**
//
// 组件用 React.createElement 而不是 JSX：保持可在 Node 里被引用与测试。

import * as React from "react";
import type { ImageAttachmentRef } from "@deepseek-ai/dsh-attachment";
import { clientHost, onPanelOpenRequest } from "./pluginRuntime/clientHostSingleton.ts";
import { NativeTrajectoryView } from "./TraceView.tsx";
import { buildSessionEvents } from "./pluginRuntime/sessionEvents.ts";
import { ContentLoadingState } from "./AppLoading.tsx";

export interface PluginPanelRequest {
  pluginId: string;
  key: string;
  label: string;
  /** 是否顺带把右侧面板打开。内置插件开机注册时只登记标签、不抢用户的版面 */
  open?: boolean;
}

type PanelHandler = (request: PluginPanelRequest) => void;

const handlers = new Set<PanelHandler>();

/** 壳层订阅：有插件登记右侧面板标签、或插件主动要求打开面板时收到通知 */
export function onPluginPanelRequest(handler: PanelHandler): () => void {
  handlers.add(handler);
  // 插件通过 sidebarRight.openTab(kind) 主动开来时，走同一条通道
  const off = onPanelOpenRequest((kind) => {
    if (!kind) return;
    const label = clientHost().contributionsFor("sidebar.right.pane.tab")
      .map((contribution) => ({
        pluginId: contribution.pluginId || "",
        key: String(contribution.meta.key ?? contribution.meta.id ?? ""),
        label: typeof contribution.meta.label === "function"
          ? String((contribution.meta.label as () => unknown)())
          : String(contribution.meta.label ?? kind),
      }))
      .find((item) => item.key === kind);
    if (!label) return;
    handler({ pluginId: label.pluginId, key: kind, label: label.label || kind, open: true });
  });
  return () => { handlers.delete(handler); off(); };
}

/** 插件加载完成后调用：把它的插槽贡献通知壳层 */
// conversation.view 由会话区标签栏承载（见 App 的 conversation-tabs）；
// 右侧面板只接 sidebar.right.pane.tab
/**
 * 插件视图的错误边界。
 *
 * 为什么必须有：插件组件是第三方代码，渲染期抛错会**把整个会话区带崩**——
 * 实测 dsh-client-ui-trajectory 一渲染就抛，整棵 React 树被卸载、标签和面板全消失，
 * 界面上什么线索都没有。边界把错误限制在插件自己的格子里，并如实显示原因。
 */
class PluginSlotBoundary extends React.Component<{ children?: React.ReactNode; label: string }, { error: string }> {
  state = { error: "" };

  static getDerivedStateFromError(error: unknown) {
    return { error: String((error as Error)?.message || error) };
  }

  componentDidCatch(error: unknown) {
    console.error(`[plugin] 插件视图「${this.props.label}」渲染失败：`, error);
  }

  render() {
    if (this.state.error) {
      return React.createElement("div", { className: "plugin-slot-error" },
        `插件视图「${this.props.label}」渲染失败：${this.state.error}`);
    }
    return this.props.children;
  }
}

type TrajectoryImageProps = {
  attachment: ImageAttachmentRef;
  label?: string;
  thumbnail?: boolean;
  loadImage: (attachment: ImageAttachmentRef) => Promise<string>;
};

function TrajectoryImage({ attachment, label, thumbnail, loadImage }: TrajectoryImageProps) {
  const [url, setUrl] = React.useState<string>();
  React.useEffect(() => {
    let cancelled = false;
    void loadImage(attachment).then(
      value => { if (!cancelled) setUrl(value); },
      () => { if (!cancelled) setUrl(""); },
    );
    return () => { cancelled = true; };
  }, [attachment, loadImage]);
  const alt = label || attachment.name || "图片";
  if (!url) return React.createElement("span", null, url === "" ? `${alt}加载失败` : alt);
  return React.createElement("img", { src: url, alt, style: thumbnail
    ? { width: 48, height: 48, objectFit: "contain" }
    : { maxWidth: "100%", height: "auto" } });
}

function renderTrajectorySlot(name: string, { images, thumbnail, loadImage }: {
  images: Pick<TrajectoryImageProps, "attachment" | "label">[];
  thumbnail?: boolean;
  loadImage: TrajectoryImageProps["loadImage"];
}) {
  if (name !== "conversation.trajectory.images") return null;
  return images.map(image => React.createElement(TrajectoryImage, {
    ...image, key: image.attachment.attachmentId, thumbnail, loadImage,
  }));
}

const PANEL_SLOTS = ["sidebar.right.pane.tab"] as const;

/** 预取的投影键：DSH 的会话投影名字（目前只有上下文时间线） */
const PROJECTION_KEYS = ["contextTimeline", "contextHeaders", "contextActivity"] as const;

export function requestPluginPanels(pluginId: string, slots: string[], options: { open?: boolean } = {}): PluginPanelRequest[] {
  const active = PANEL_SLOTS.filter((slot) => slots.includes(slot));
  if (!active.length) return [];
  const requests = active.flatMap((slot) => clientHost().contributionsFor(slot)).filter(contribution =>
    !pluginId || contribution.pluginId === pluginId).map((contribution) => {
    const key = String(contribution.meta.key ?? contribution.meta.id ?? `${pluginId}-${contribution.sequence}`);
    const label = typeof contribution.meta.label === "function"
      ? String((contribution.meta.label as () => unknown)())
      : String(contribution.meta.label ?? pluginId);
    return { pluginId, key, label, open: options.open !== false };
  });
  for (const request of requests) for (const handler of handlers) handler(request);
  return requests;
}

/**
 * 渲染某个插件在右侧面板插槽里的贡献。
 * 未指定 pluginKey 时渲染该插槽的全部贡献（调试与预览用）。
 */
export function PluginSlotView({ pluginId, pluginKey, slot = "sidebar.right.pane.tab", sessionId, session, wide, hideEmpty = false, workspacePath, visible, onClose, emptyMessage = "这个位置还没有内容" }: { pluginId?: string; pluginKey?: string; slot?: string; sessionId?: string; session?: unknown; wide?: boolean; hideEmpty?: boolean; workspacePath?: string; visible?: boolean; onClose?: () => void; emptyMessage?: string }) {
  const host = clientHost();
  const [, force] = React.useReducer((value: number) => value + 1, 0);
  React.useEffect(() => host.subscribe(() => force()), [host]);
  const isDsh = (session as any)?.runtime === 'dsh';
  const contributions = host.contributionsFor(slot).filter((contribution) => {
    // DSH 会话使用原样插件和权威事件；内置上下文组件读取的是本应用的估算接口。
    if (isDsh && contribution.pluginId === 'dyworker-context') return false;
    if (pluginId && contribution.pluginId !== pluginId) return false;
    if (pluginKey) {
      const key = String(contribution.meta.key ?? contribution.meta.id ?? "");
      if (key !== pluginKey) return false;
    }
    return true;
  });

  const conversation = slot === 'conversation.view';
  const isTrajectory = (item: typeof contributions[number]) => conversation
    && item.pluginId === '@deepseek-ai/dsh-client-ui-trajectory' && item.meta.id === 'trajectory';
  const needsSessionData = contributions.some(item => isDsh || !isTrajectory(item));
  const activeTargets = conversation ? contributions.map(item => String(item.meta.id ?? item.meta.key ?? '')).filter(Boolean) : [];

  // 会话提供的数据和单个视图 inject 的数据来自两处。切换期间不能借用上一个会话的来源。
  const current = host.uiSession.adapter.current;
  const scope = React.useSyncExternalStore(current.subscribe, current.getSnapshot, current.getSnapshot) as any;
  const sessionScope = isDsh && conversation && sessionId && scope.key === sessionId ? scope : undefined;
  const targetKey = JSON.stringify(activeTargets);
  React.useEffect(() => {
    if (sessionId && isDsh) {
      for (const target of JSON.parse(targetKey) as string[]) host.activateSessionView(sessionId, target);
    }
  }, [host, sessionId, isDsh, sessionScope, targetKey]);

  // DSH 客户端契约：壳层给插件视图提供 sessionId 与 useProjection(key)。
  // useProjection 是**同步**钩子（插件在渲染期调用），所以先按已知键预取，再同步返回缓存值；
  // 取不到（null）插件会进入 cold 分支，走它自己的 /api 路由。
  const [projections, setProjections] = React.useState<Record<string, unknown>>({});
  const [projectionError, setProjectionError] = React.useState('');
  React.useEffect(() => {
    setProjectionError('');
    if (!sessionId || !needsSessionData) return;
    let cancelled = false;
    let loading = false;
    if (isDsh) {
      if (!(host.ctx as any).sessions.binding(sessionId)) return;
      void host.openSessionHistory(sessionId).catch(error => {
        if (!cancelled) setProjectionError(String(error?.message || error));
      });
      if (slot === 'conversation.view') void host.refreshSubagents(sessionId).catch(error => {
        if (!cancelled) setProjectionError(String(error?.message || error));
      });
      return () => {cancelled=true;};
    }
    setProjections({});
    const load = async () => {
      if (loading || cancelled) return;
      loading = true;
      const next: Record<string, unknown> = {};
      for (const key of PROJECTION_KEYS) {
        try {
          const result = await (window as any).dyworker?.pluginProjection?.({ sessionId, key });
          next[key] = result?.ok ? result.value : null;
        } catch {
          next[key] = null;
        }
      }
      if (!cancelled) setProjections(next);
      loading = false;
    };
    void load();
    const timer = window.setInterval(() => void load(), 1500);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [host, sessionId, isDsh, sessionScope, needsSessionData, slot]);

  const useProjection = React.useCallback((key: string) => (isDsh
    ? host.sessionHistoryProjections(sessionId || '')?.[String(key)] : projections[String(key)]) ?? null, [host, sessionId, isDsh, projections]);

  // 把会话消息喂给视图运行时（DSH 视图插件订阅的是事件流，不是消息数组）。
  // 喂完它会把装配好的视图快照放进 snapshot.views，插件据此渲染真实内容。
  const sessionMessages = (session as any)?.messages;
  React.useEffect(() => {
    if (isDsh || !needsSessionData) return;
    const events = buildSessionEvents(Array.isArray(sessionMessages) ? sessionMessages : []);
    if (sessionId) host.ingestSessionEvents(events, sessionId);
  }, [host, sessionId, sessionMessages, isDsh, needsSessionData]);

  if (!contributions.length) {
    if (hideEmpty) return null;
    return React.createElement("div", { className: "plugin-slot-empty" }, emptyMessage);
  }

  const error = projectionError || (isDsh && sessionId && (
    host.sessionHistorySnapshot(sessionId)?.openError?.message || host.sessionHistoryControlError(sessionId)?.message
  ));
  return React.createElement(
    "div",
    { className: "plugin-slot-view", "data-plugin": pluginId || "", "data-slot": slot },
    error ? React.createElement('p', { className: 'plugin-slot-error' }, error) : null,
    contributions.map((contribution) => {
      const meta = contribution.meta as Record<string, unknown>;
      const key = JSON.stringify([contribution.sequence, sessionId]);
      if (isTrajectory(contribution)) {
        if (!sessionId) return React.createElement('p', { key, className: 'plugins-empty' }, '先选一个会话。');
        // 普通会话的完整请求和工具记录保存在本地，不能交给 DSH 的会话读取器。
        if (!isDsh) return React.createElement('div', { key, className: 'plugin-slot-item' },
          React.createElement(PluginSlotBoundary, { label: '轨迹' },
            React.createElement(NativeTrajectoryView, { sessionId, messages: sessionMessages })));
        if (!sessionScope?.hooks.trajectory) {
          return (host.ctx as any).sessions.binding(sessionId)
            ? React.createElement(ContentLoadingState, { key, label: '正在读取轨迹…' })
            : React.createElement('p', { key, className: 'plugins-empty' }, '当前会话不可用，请重新选择会话。');
        }
      }
      let injected: Record<string, unknown> = {};
      if (typeof meta.inject === "function") {
        try {
          injected = ((meta.inject as (id: string) => Record<string, unknown>)(sessionId || "")) || {};
        } catch (error: any) {
          return React.createElement('div', { key, className: 'plugin-slot-error' },
            `插件视图数据没取到：${String(error?.message || error)}`);
        }
      }
      // DSH 会话视图的壳层契约：插件视图从 props 里拿这几个钩子/回调
      //   useSession(selector)  → 读会话快照（views/openState/loadingOlder/hasMore…）
      //   useDuration(selector) → 读插件自己的 duration store（inject 里给的 hooks.duration）
      const snapshot = isDsh ? {
        ...host.sessionHistorySnapshot(sessionId || ''), views:host.sessionViewSnapshots(sessionId || ''),
      } : {
        views: host.sessionViewSnapshots(sessionId || ''),
        openState: "ready",
        loadingOlder: false,
        hasMore: false,
      };
      const durationStore = (injected.hooks as any)?.duration;
      const readDuration = () => {
        try {
          if (typeof durationStore?.get === "function") return durationStore.get();
          if (typeof durationStore?.getState === "function") return durationStore.getState();
        } catch {
          // 读不到就当作没有：视图自己会退化成默认值
        }
        return null;
      };
      const props = {
        ...sessionScope?.props,
        ...injected,
        ...(isTrajectory(contribution) ? { renderSlot: renderTrajectorySlot } : {}),
        wide,
        workspacePath, visible, onClose,
        useSessions: (selector: (value: unknown) => unknown = value => value) => selector(React.useSyncExternalStore(host.sessionCatalogStore.subscribe, host.sessionCatalogStore.getSnapshot, host.sessionCatalogStore.getSnapshot)),
        useWorkspaces: (selector: (value: unknown) => unknown = value => value) => selector(React.useSyncExternalStore(host.workspaceListStore.subscribe, host.workspaceListStore.getSnapshot, host.workspaceListStore.getSnapshot)),
        useSession: (selector: (value: unknown) => unknown) => selector(snapshot),
        useDuration: (selector: (value: unknown) => unknown) => selector(readDuration()),
        inspect: undefined,
        onInspectDone: () => undefined,
        name: meta.name,
        key: meta.key,
        id: meta.id,
        host: "sidebar",
        // DSH 宿主视图契约（插件按这两个 prop 决定渲染什么）
        sessionId: sessionId || "",
        useProjection,
        // 插件按 props.t 取文案。**必须绑定到插件自己的命名空间**：
        // 之前给的是恒等函数，界面上直接显示原始键名（toolbar.duration 这种）。
        t: typeof injected.t === "function"
          ? injected.t
          : (typeof meta.locale === "string" && meta.locale
              ? (host.ctx as any).locale?.bind?.(String(meta.locale)) ?? ((text: string) => text)
              : (text: string) => text),
      };
      // 官方插槽把 hooks 中的命名数据源转换为 useXxx。读取真实快照并订阅，
      // 配置保存和异步更新才能使原样插件组件重新渲染。
      // 内置 useSession 还向旧版视图提供 views，不用官方的同名来源覆盖它。
      const { session: _session, ...sessionHooks } = sessionScope?.hooks ?? {};
      const hooks = { ...sessionHooks, ...(injected.hooks as any) };
      for (const [key, store] of Object.entries(hooks)) {
        const source = store as any;
        const read = () => typeof source.getSnapshot === 'function' ? source.getSnapshot()
          : typeof source.get === 'function' ? source.get() : source.getState();
        if (!source || typeof source.subscribe !== 'function'
          || !['getSnapshot', 'get', 'getState'].some(method => typeof source[method] === 'function')) continue;
        (props as any)[`use${key.charAt(0).toUpperCase()}${key.slice(1)}`] = (selector: (value: unknown) => unknown = value => value) =>
          selector(React.useSyncExternalStore(listener => source.subscribe(listener), read, read));
      }
      const component = contribution.component;
      const element = typeof component === "function"
        ? React.createElement(component as React.ComponentType<any>, props)
        : (component as React.ReactNode);
      return React.createElement(
        "div",
        { className: "plugin-slot-item", key },
        React.createElement(PluginSlotBoundary, { label: String(meta.key ?? meta.id ?? "插件视图") }, element),
      );
    }),
  );
}
