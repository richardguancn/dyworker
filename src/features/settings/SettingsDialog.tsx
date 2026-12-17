import { BarChart3, Bell, Check, Copy, FileCode2, Globe, History, Info, KeyRound, ListTodo, LoaderCircle, MessagesSquare, Mic, Moon, Network, Palette, RefreshCw, Search, Settings, ShieldAlert, Trash2, UserRound, Wifi } from "lucide-react";
import { CSSProperties, FormEvent, ReactNode, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { beginSession, discardSession } from "../../appearance/controller";
import { hasConfiguredModel } from "../../../electron/host/dsh-runtime/model-settings.mts";
import { matchProvider, providerPresets } from "../../providers";
import { AppearanceSettingsPanel } from "../../appearance/AppearanceSettingsPanel";
import { McpSettingsPanel } from "../../McpSettingsPanel";
import { PluginsPage } from "../../PluginsPage";
import { PluginIcon } from "../../PluginIcon";
import { PluginSlotView } from "../../PluginSlotView";
import { clientHost } from "../../pluginRuntime/clientHostSingleton";
import { MemoriesPanel } from "../memory/MemoryPanels";
import { SkillLibrariesPanel, SkillsPanel } from "../skills/SkillPanels";
import { PlansPanel } from "../plans/PlansPanel";
import type { ScheduleDraft } from "../plans/PlansPanel";
import { UsageStatsPanel } from "../usage/UsagePanels";
import { ChannelsPanel, HooksPanel, IdentitySettingsPanel, TelemetrySettingsSection } from "./SettingsSubPanels";
import { ModelSettingsPanel } from "./ModelSettingsPanel";
import { VoiceSettingsPanel } from "./VoiceSettingsPanel";
import type { ApprovalMode, AppUpdateStatus, DecisionLocalStatus, ModelProfile, ProviderSettings, ReviewerLocalStatus, ScheduleRecord, SettingsTab, SkillRecord, TtsLocalStatus, UsageRecord, VoiceLocalStatus, WikiMemoryPage, WikiMemoryRow } from "../../types";
import { blobToWavMono } from "../../lib/audio";
import { settingsWithProfile } from "../../lib/settings";
import { useLanShareStore } from "../../state/lanShareStore";
import { useSettingsStore } from "../../state/settingsStore";
import { t, useLocale } from "../../i18n";

export type { SettingsTab } from "../../types";

// 图标既可能是 lucide 的，也可能是应用内自绘的（如插件图标），只要求接受 size
export type SettingsNavIcon = (props: { size?: number; className?: string }) => ReactNode;

// 本地模型下载进度归一：按 modelId 更新 models 列表与当前 model 概要（voice/tts/decision 共用）
function withModelDownloadProgress<T extends { model: { id: string; sizeBytes: number; expectedBytes: number }; models: Array<{ id: string; sizeBytes: number; expectedBytes: number }> }>(current: T, progress: { modelId?: string; received: number; total: number }): T {
  const models = current.models.map((model) => (
    model.id === progress.modelId
      ? { ...model, sizeBytes: progress.received, expectedBytes: progress.total }
      : model
  ));
  const model = current.model.id === progress.modelId
    ? { ...current.model, sizeBytes: progress.received, expectedBytes: progress.total }
    : current.model;
  return { ...current, model, models };
}

export type SettingsNavGroupId = "services" | "preferences" | "resources" | "advanced";

export interface SettingsNavItem {
  id: SettingsTab;
  label: string;
  icon: SettingsNavIcon;
  keywords?: string[];
  order?: number;
}

// Codex 风格设置导航:左侧分组 + 搜索,右侧分区内容
export const getSettingsNav = (): { groupId: SettingsNavGroupId; group: string; items: SettingsNavItem[] }[] => [
  { groupId: "services", group: t("nav.group.services", "基础服务"), items: [
    { id: "model", label: t("nav.model.label", "AI模型"), icon: Settings, order: 10 },
    { id: "voice", label: t("nav.voice.label", "语音声音"), icon: Mic, order: 20 },
    { id: "search", label: t("nav.search.label", "联网搜索"), icon: Search, order: 30 },
    { id: "network", label: t("nav.network.label", "网络配置"), icon: Wifi, keywords: ["网络", "局域网", "被发现", "隐身", "分享", "跨网段", "IP", "lan"], order: 40 },
    { id: "channels", label: t("nav.channels.label", "消息连接"), icon: MessagesSquare, keywords: ["消息渠道", "微信", "飞书", "QQ"], order: 50 },
  ] },
  { groupId: "preferences", group: t("nav.group.preferences", "偏好设置"), items: [
    { id: "identity", label: t("nav.identity.label", "角色设定"), icon: UserRound, order: 20 },
    { id: "appearance", label: t("nav.appearance.label", "外观显示"), icon: Palette, keywords: ["外观", "主题", "背景", "透明", "玻璃", "字体", "字号", "语言", "language", "theme", "font"], order: 30 },
    { id: "power", label: t("nav.power.label", "休眠控制"), icon: Moon, order: 40 },
    { id: "updates", label: t("nav.updates.label", "软件更新"), icon: RefreshCw, order: 50 },
    { id: "about", label: t("nav.about.label", "关于软件"), icon: Info, keywords: ["开发者", "管灯余", "出品", "大亚湾区营促局", "GitHub", "邮箱"], order: 60 },
  ] },
  { groupId: "resources", group: t("nav.group.resources", "能力扩展"), items: [
    { id: "plugins", label: t("nav.plugins.label", "插件"), icon: PluginIcon, keywords: ["扩展", "MCP", "mcpb", "DSH", "Claude Mods"], order: 10 },
    { id: "memories", label: t("nav.memories.label", "长期记忆"), icon: History, order: 20 },
    { id: "knowledge", label: t("nav.knowledge.label", "资料库"), icon: Network, keywords: ["知识图谱", "关系图谱", "资料"], order: 30 },
    { id: "skills", label: t("nav.skills.label", "快捷技能"), icon: FileCode2, order: 40 },
    { id: "skill-libraries", label: t("nav.skill-libraries.label", "技能市场"), icon: Globe, order: 50 },
    { id: "plans", label: t("nav.plans.label", "定时任务"), icon: ListTodo, order: 60 },
  ] },
  { groupId: "advanced", group: t("nav.group.advanced", "高级设置"), items: [
    { id: "usage", label: t("nav.usage.label", "用量明细"), icon: BarChart3, order: 10 },
    { id: "telemetry", label: t("nav.telemetry.label", "通知反馈"), icon: Bell, keywords: ["统计", "运营", "消息", "公告", "日活", "遥测", "telemetry"], order: 20 },
    { id: "hooks", label: t("nav.hooks.label", "安全授权"), icon: ShieldAlert, keywords: ["权限", "钩子", "规则", "审计", "CDP", "Browser Use", "Chrome DevTools", "浏览器", "Computer Use", "控件", "读回"], order: 30 },
  ] },
];

function resolveSectionIcon(iconMeta: unknown): SettingsNavIcon {
  if (iconMeta === "key") return KeyRound;
  return PluginIcon;
}

export function SettingsDialog({
  sidebarWidth,
  value,
  onClose,
  onSave,
  saveErrorRef,
  memories,
  onDeleteMemory,
  onEditMemory,
  onLintMemories,
  memoriesLinting,
  memoriesLintMessage,
  skills,
  onToggleSkill,
  onDeleteSkill,
  onEditSkill,
  onRefreshSkills,
  onOpenSkill,
  onCreateSkill,
  schedules,
  workspaceReady,
  currentWorkspacePath,
  approvalMode,
  onSaveSchedule,
  onToggleSchedule,
  onDeleteSchedule,
  onTriggerSchedule,
  onOpenScheduleSession,
  usageRecords,
  onClearUsage,
  tab,
  onTabChange,
  planSeed,
  appUpdate,
  onCheckUpdate,
  onCreatePlugin,
  sessionId,
}: {
  onCreatePlugin: () => void;
  sessionId?: string;
  sidebarWidth: number;
  value: ProviderSettings;
  onClose: () => void;
  onSave: (value: ProviderSettings, successMessage?: string) => Promise<boolean>;
  saveErrorRef: React.MutableRefObject<string>;
  memories: WikiMemoryPage[];
  onDeleteMemory: (id: string) => void;
  onEditMemory: (row: WikiMemoryRow) => void;
  onLintMemories: () => void;
  memoriesLinting: boolean;
  memoriesLintMessage: string;
  skills: SkillRecord[];
  onToggleSkill: (id: string, enabled: boolean) => void;
  onDeleteSkill: (id: string) => void;
  onEditSkill: (skill: SkillRecord) => void;
  onRefreshSkills: () => void;
  onOpenSkill: (skill: SkillRecord) => void;
  onCreateSkill: () => void;
  schedules: ScheduleRecord[];
  workspaceReady: boolean;
  currentWorkspacePath?: string;
  approvalMode: ApprovalMode;
  onSaveSchedule: (draft: ScheduleDraft) => Promise<boolean>;
  onToggleSchedule: (id: string, enabled: boolean) => void;
  onDeleteSchedule: (id: string) => void;
  onTriggerSchedule: (id: string) => void;
  onOpenScheduleSession?: (sessionId: string) => void;
  usageRecords: UsageRecord[] | null;
  onClearUsage: () => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  planSeed?: { name: string; prompt: string } | null;
  appUpdate: AppUpdateStatus;
  onCheckUpdate: () => void;
}) {
  const [locale] = useLocale();
  const host = clientHost();
  const [pluginRevision, bumpPluginRevision] = useReducer((value: number) => value + 1, 0);
  useEffect(() => host.subscribe(() => bumpPluginRevision()), [host]);

  const dynamicSections = useMemo(() => {
    return host.contributionsFor("settings.section")
      .map((contribution) => {
        const meta = contribution.meta as Record<string, unknown>;
        const key = String(meta.key ?? meta.id ?? "").trim();
        const group = typeof meta.group === "string" ? meta.group.trim() : "";
        // 知识库已由内置 "knowledge" tab 承接；仅注册了 group 的通用分区动态加入设置导航
        if (!key || !group || key === "knowledge-base") return null;
        const label = typeof meta.label === "function"
          ? String((meta.label as () => unknown)())
          : String(meta.label ?? key);
        const keywords = Array.isArray(meta.keywords) ? meta.keywords.map(String) : undefined;
        const order = typeof meta.order === "number" ? meta.order : 50;
        return {
          id: key as SettingsTab,
          pluginId: contribution.pluginId || "",
          key,
          groupId: (["services", "preferences", "resources", "advanced"].includes(group) ? group : "resources") as SettingsNavGroupId,
          label,
          keywords,
          order,
          icon: resolveSectionIcon(meta.icon),
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
  }, [host, pluginRevision]);

  const settingsNav = useMemo(() => {
    const isMacStore = Boolean(window.dyworker?.mas);
    const base = getSettingsNav().map((group) => ({
      ...group,
      items: isMacStore ? group.items.filter((item) => item.id !== "updates") : [...group.items],
    }));
    for (const section of dynamicSections) {
      const targetGroup = base.find((group) => group.groupId === section.groupId) || base[2];
      if (!targetGroup.items.some((item) => item.id === section.id)) {
        targetGroup.items.push({
          id: section.id,
          label: section.label,
          icon: section.icon,
          keywords: section.keywords,
          order: section.order,
        });
      }
    }
    for (const group of base) {
      group.items.sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
    }
    return base;
  }, [locale, dynamicSections]);

  const activeDynamicSection = dynamicSections.find((section) => section.id === tab) || null;
  useEffect(() => {
    const validIds = new Set(settingsNav.flatMap((group) => group.items.map((item) => item.id)));
    if (!validIds.has(tab)) onTabChange("model");
  }, [settingsNav, tab, onTabChange]);
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft((current) => ({
      ...current,
      identity: value.identity ?? current.identity,
      pluginCustomizations: value.pluginCustomizations,
      mcpServers: value.mcpServers,
      channels: value.channels,
      skillLibraries: value.skillLibraries,
      approvalMode: value.approvalMode,
      fullCdpAccess: value.fullCdpAccess,
      verifiedDesktopSteps: value.verifiedDesktopSteps,
      aiCursorOverlay: value.aiCursorOverlay,
      reasoningOverrides: value.reasoningOverrides,
      visionOverrides: value.visionOverrides,
      contextLimitOverrides: value.contextLimitOverrides,
      profiles: value.profiles,
      ...(tab !== "network" ? { lanShare: value.lanShare } : {}),
    }));
  }, [value, tab]);
  const [providerId, setProviderId] = useState(() => matchProvider(value.endpoint));
  const [saving, setSaving] = useState(false);
  // 保存结果就地提示：设置已是整页界面，保存后不关闭，因此需要有页面内的反馈
  const [saveStatus, setSaveStatus] = useState<{ text: string; failed: boolean } | null>(null);
  const [navQuery, setNavQuery] = useState("");
  const [profileId, setProfileId] = useState(() => (
    (value.profiles || []).find((item) => item.endpoint === value.endpoint && item.model === value.model && item.apiKey === value.apiKey)?.id || ""
  ));
  useEffect(() => {
    setDraft(current => ({
      ...current,
      endpoint: value.endpoint,
      model: value.model,
      apiKey: value.apiKey,
      reasoningEffort: value.reasoningEffort,
      transcriptionEndpoint: value.transcriptionEndpoint,
      transcriptionModel: value.transcriptionModel,
    }));
    setProviderId(matchProvider(value.endpoint));
    setProfileId(value.profiles?.find(item => item.endpoint === value.endpoint && item.model === value.model && item.apiKey === value.apiKey)?.id || "");
  }, [value.endpoint, value.model, value.apiKey]);
  const profiles = draft.profiles || [];
  const activeLabel = settingsNav.flatMap((group) => group.items).find((item) => item.id === tab)?.label || t("common.save", "设置");
  const preset = providerPresets.find((item) => item.id === providerId) || providerPresets[providerPresets.length - 1];
  const modelComplete = hasConfiguredModel(draft);
  // 内置本地审核模型：状态与下载进度（模型 tab 打开时才拉取）
  const [reviewerLocal, setReviewerLocal] = useState<ReviewerLocalStatus | null>(null);
  const [reviewerDownloading, setReviewerDownloading] = useState(false);
  const [reviewerDownloadError, setReviewerDownloadError] = useState("");
  // 本地托管决策模型：状态、下载阶段（runtime:* / model）与进度（模型 tab 打开时才拉取）
  const [decisionLocal, setDecisionLocal] = useState<DecisionLocalStatus | null>(null);
  const [decisionDownloading, setDecisionDownloading] = useState(false);
  const [decisionDownloadPhase, setDecisionDownloadPhase] = useState("");
  const [decisionDownloadError, setDecisionDownloadError] = useState("");
  // 凭证预检：保存前先验证服务地址/模型/密钥可用性，避免任务运行时才发现配错
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<{ ok: boolean; text: string } | null>(null);
  // 同一密钥下的可用模型列表（GET /models）：输入密钥后自动拉取，填充「模型名称」下拉
  const [modelsFetching, setModelsFetching] = useState(false);
  const [modelOptions, setModelOptions] = useState<Array<{ id: string; contextLimit?: number }> | null>(null);
  const [modelsError, setModelsError] = useState("");
  // 网络配置：本机局域网 IP、端口及发现通道状态（打开网络配置页时按需拉取）
  const [lanStatus, setLanStatus] = useState<{ localAddresses: string[]; httpPort: number; discoveryError?: string } | null>(null);
  const [copiedLanIp, setCopiedLanIp] = useState(false);

  useEffect(() => {
    if (tab !== "network") return;
    let cancelled = false;
    void window.dyworker?.getLanShareState?.()
      .then((state) => {
        if (cancelled || !state?.ok) return;
        setLanStatus({
          localAddresses: Array.isArray(state.localAddresses) ? state.localAddresses : [],
          httpPort: Number(state.httpPort || 0),
          discoveryError: state.discoveryError || "",
        });
        const syncedLanShare = {
          enabled: state.discoverable !== false,
          nickname: String(state.nickname || ""),
          manualPeers: Array.isArray(state.manualPeers) ? state.manualPeers : [],
        };
        setDraft((current) => ({ ...current, lanShare: syncedLanShare }));
        const store = useSettingsStore.getState();
        store.setSettings({ ...store.settings, lanShare: syncedLanShare });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [tab]);

  const toggleLanDiscoverable = async (nextEnabled: boolean) => {
    const prevLanShare = {
      enabled: draft.lanShare?.enabled !== false,
      nickname: draft.lanShare?.nickname || "",
      manualPeers: Array.isArray(draft.lanShare?.manualPeers) ? draft.lanShare!.manualPeers! : [],
    };
    setDraft((current) => ({
      ...current,
      lanShare: { ...prevLanShare, enabled: nextEnabled },
    }));
    try {
      const res = await window.dyworker?.updateLanShareConfig?.({ enabled: nextEnabled });
      if (!res?.ok) {
        setDraft((current) => ({ ...current, lanShare: prevLanShare }));
        flashSaveStatus(res?.error || t("network.toggleFail", "切换局域网可见状态失败"), true);
        return;
      }
      const syncedLanShare = {
        enabled: res.discoverable !== false,
        nickname: String(res.nickname ?? prevLanShare.nickname),
        manualPeers: Array.isArray(res.manualPeers) ? res.manualPeers : prevLanShare.manualPeers,
      };
      setDraft((current) => ({ ...current, lanShare: syncedLanShare }));
      const store = useSettingsStore.getState();
      store.setSettings({ ...store.settings, lanShare: syncedLanShare });
      flashSaveStatus(syncedLanShare.enabled
        ? t("network.discoverableOnSaved", "已开启局域网可被发现")
        : t("network.discoverableOffSaved", "已切换为局域网隐身"));
    } catch (err: any) {
      setDraft((current) => ({ ...current, lanShare: prevLanShare }));
      flashSaveStatus(String(err?.message || err || t("network.toggleFail", "切换局域网可见状态失败")), true);
    }
  };

  const removeLanManualPeer = async (peerAddr: string) => {
    const prevLanShare = {
      enabled: draft.lanShare?.enabled !== false,
      nickname: draft.lanShare?.nickname || "",
      manualPeers: Array.isArray(draft.lanShare?.manualPeers) ? draft.lanShare!.manualPeers! : [],
    };
    const optimisticList = prevLanShare.manualPeers.filter((item) => item !== peerAddr);
    setDraft((current) => ({
      ...current,
      lanShare: { ...prevLanShare, manualPeers: optimisticList },
    }));
    try {
      const res = await window.dyworker?.removeLanSharePeer?.({ address: peerAddr });
      if (res && !res.ok) {
        setDraft((current) => ({ ...current, lanShare: prevLanShare }));
        flashSaveStatus(res.error || t("network.removePeerFail", "移除跨网段设备失败"), true);
        return;
      }
      const finalPeers = Array.isArray(res?.manualPeers) ? res.manualPeers : optimisticList;
      const nextLanShare = { ...prevLanShare, manualPeers: finalPeers };
      setDraft((current) => ({ ...current, lanShare: nextLanShare }));
      const store = useSettingsStore.getState();
      store.setSettings({ ...store.settings, lanShare: nextLanShare });
      flashSaveStatus(t("network.removePeerOk", "已移除该跨网段设备"));
    } catch (err: any) {
      setDraft((current) => ({ ...current, lanShare: prevLanShare }));
      flashSaveStatus(String(err?.message || err || t("network.removePeerFail", "移除跨网段设备失败")), true);
    }
  };

  // 外观会话：弹窗打开创建草稿（预览改动），关闭（取消/Esc/点遮罩/×）恢复已保存外观。
  // 放在弹窗层级而不是外观面板内：在设置内部切换栏目保留草稿。begin/discard 均幂等。
  useEffect(() => {
    beginSession();
    return () => discardSession();
  }, []);

  // Esc 关闭设置（与现有弹窗一致；菜单或局域网分享弹窗打开时不穿透关闭设置页）
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const lan = useLanShareStore.getState();
      if (lan.sendTarget || lan.incomingQueue.length > 0) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // 保存成功提示：自动消失，避免停留在设置页时一直亮着
  const saveStatusTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (saveStatusTimer.current !== null) window.clearTimeout(saveStatusTimer.current);
  }, []);
  const flashSaveStatus = (text: string, failed = false) => {
    setSaveStatus({ text, failed });
    if (saveStatusTimer.current !== null) window.clearTimeout(saveStatusTimer.current);
    saveStatusTimer.current = window.setTimeout(() => setSaveStatus(null), failed ? 6000 : 2600);
  };

  const runCredentialProbe = async () => {
    if (!draft.endpoint.trim() || !draft.model.trim()) {
      setProbeResult({ ok: false, text: "请先填写服务地址和模型名称再验证。" });
      return;
    }
    setProbing(true);
    setProbeResult(null);
    try {
      const result = await window.dyworker?.probeCredentials({ endpoint: draft.endpoint, model: draft.model, apiKey: draft.apiKey });
      setProbeResult(result
        ? { ok: Boolean(result.ok), text: result.ok ? result.message || "验证通过" : result.error || "验证失败" }
        : { ok: false, text: "当前环境不支持凭证验证。" });
    } catch (error) {
      setProbeResult({ ok: false, text: `验证失败：${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setProbing(false);
    }
  };

  // 输入完密钥后自动拉取该密钥可用的模型列表（GET /models），填充「模型名称」下拉；
  // 700ms 防抖等输入稳定，服务地址或密钥一变就重新拉（本地服务无需密钥时仍可用预设清单手填）
  useEffect(() => {
    if (tab !== "model") return;
    const endpoint = draft.endpoint.trim();
    const apiKey = draft.apiKey.trim();
    if (!endpoint || !apiKey) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setModelsFetching(true);
      window.dyworker?.listModels({ endpoint, apiKey })
        .then((result) => {
          if (cancelled) return;
          if (result?.ok && result.models?.length) {
            setModelOptions(result.models);
            setModelsError("");
          } else {
            setModelOptions(null);
            setModelsError(result?.error || "获取可用模型失败，可手动填写模型名称。");
          }
        })
        .catch((error) => {
          if (!cancelled) setModelsError(`获取可用模型失败：${error instanceof Error ? error.message : String(error)}`);
        })
        .finally(() => {
          if (!cancelled) setModelsFetching(false);
        });
    }, 700);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tab, draft.endpoint, draft.apiKey]);

  // 模型名称下拉候选：服务端拉取的列表在前（对该密钥是权威的），预设清单兜底补充
  const modelChoices: Array<{ id: string; contextLimit?: number }> = (() => {
    const fetched = modelOptions ?? [];
    const extras = preset.models
      .filter((model) => !fetched.some((item) => item.id === model))
      .map((model) => ({ id: model }));
    return [...fetched, ...extras];
  })();

  useEffect(() => {
    if (tab !== "model") return;
    const dyworker = window.dyworker;
    if (!dyworker) return;
    // 本地审核模型与本地决策模型共用一个订阅：状态各拉一次，进度各自归账
    void dyworker.getReviewerLocalStatus().then((status) => setReviewerLocal(status)).catch(() => { });
    void dyworker.getDecisionLocalStatus().then((status) => setDecisionLocal(status)).catch(() => { });
    const cleanups = [
      dyworker.onReviewerLocalDownloadProgress((progress) => {
        setReviewerLocal((current) => (current ? { ...current, sizeBytes: progress.received, expectedBytes: progress.total } : current));
      }),
      dyworker.onDecisionLocalDownloadProgress((progress) => {
        // 决策下载的运行时阶段（Python/venv/pip 依赖）没有整体字节口径：只展示阶段
        setDecisionDownloadPhase(String(progress.phase || ""));
        if (String(progress.phase || "").startsWith("runtime:")) return;
        setDecisionLocal((current) => (current ? withModelDownloadProgress(current, progress) : current));
      }),
    ];
    return () => cleanups.forEach((unsubscribe) => unsubscribe());
  }, [tab]);

  // 审核模型与决策模型的本地下载共用一套启动/报错/状态回填；决策多一个阶段文案复位
  const startLocalModelDownload = async (kind: "reviewer" | "decision") => {
    const downloading = kind === "reviewer" ? reviewerDownloading : decisionDownloading;
    if (downloading) return;
    const setActive = kind === "reviewer" ? setReviewerDownloading : setDecisionDownloading;
    const setError = kind === "reviewer" ? setReviewerDownloadError : setDecisionDownloadError;
    const setStatus = (kind === "reviewer" ? setReviewerLocal : setDecisionLocal) as (status: typeof reviewerLocal | typeof decisionLocal) => void;
    setActive(true);
    setError("");
    try {
      const result = kind === "reviewer"
        ? await window.dyworker?.downloadReviewerLocalModel()
        : await window.dyworker?.downloadDecisionLocalModel({ modelId: draft.decisionLocalModel });
      if (result?.status) setStatus(result.status);
      if (result?.ok === false) setError(result.error || "下载失败，请重试");
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setActive(false);
      if (kind === "decision") setDecisionDownloadPhase("");
    }
  };
  const startReviewerLocalDownload = () => startLocalModelDownload("reviewer");

  const startDecisionLocalDownload = () => startLocalModelDownload("decision");

  // 内置本地语音转写（可选模型 + llama-server）：状态与下载进度（voice tab 打开时才拉取）
  const [voiceLocal, setVoiceLocal] = useState<VoiceLocalStatus | null>(null);
  const [voiceDownloading, setVoiceDownloading] = useState(false);
  const [voiceDownloadError, setVoiceDownloadError] = useState("");

  useEffect(() => {
    if (tab !== "voice") return;
    const dyworker = window.dyworker;
    if (!dyworker?.getVoiceLocalStatus) return;
    dyworker.getVoiceLocalStatus().then((status) => setVoiceLocal(status)).catch(() => { });
    return dyworker.onVoiceLocalDownloadProgress((progress) => {
      setVoiceLocal((current) => (current ? withModelDownloadProgress(current, progress) : current));
    });
  }, [tab]);

  const startVoiceLocalDownload = async (modelId?: string) => {
    if (voiceDownloading) return;
    setVoiceDownloading(true);
    setVoiceDownloadError("");
    try {
      const result = await window.dyworker?.downloadVoiceLocalModel(modelId ? { modelId } : undefined);
      if (result?.status) setVoiceLocal(result.status);
      if (result?.ok === false) setVoiceDownloadError(result.error || "下载失败，请重试");
    } catch (error) {
      setVoiceDownloadError(error instanceof Error ? error.message : String(error));
    } finally {
      setVoiceDownloading(false);
    }
  };

  // 内置本地语音合成（Qwen3-TTS + llama-tts）：状态与下载进度（voice tab 打开时才拉取）
  const [ttsLocal, setTtsLocal] = useState<TtsLocalStatus | null>(null);
  const [ttsDownloading, setTtsDownloading] = useState(false);
  const [ttsDownloadPhase, setTtsDownloadPhase] = useState("");
  const [ttsDownloadError, setTtsDownloadError] = useState("");

  useEffect(() => {
    if (tab !== "voice") return;
    const dyworker = window.dyworker;
    if (!dyworker?.getTtsLocalStatus) return;
    dyworker.getTtsLocalStatus().then((status) => setTtsLocal(status)).catch(() => { });
    return dyworker.onTtsLocalDownloadProgress((progress) => {
      // 引擎（与转写共用）与模型两阶段字节口径不同：引擎阶段只展示状态，模型阶段更新整体进度
      setTtsDownloadPhase(String(progress.phase || ""));
      if (String(progress.phase || "").startsWith("runtime:")) return;
      setTtsLocal((current) => (current ? withModelDownloadProgress(current, progress) : current));
    });
  }, [tab]);

  const startTtsLocalDownload = async (modelId?: string) => {
    if (ttsDownloading) return;
    setTtsDownloading(true);
    setTtsDownloadError("");
    try {
      const result = await window.dyworker?.downloadTtsLocalModel(modelId ? { modelId } : undefined);
      if (result?.status) setTtsLocal(result.status);
      if (result?.ok === false) setTtsDownloadError(result.error || "下载失败，请重试");
    } catch (error) {
      setTtsDownloadError(error instanceof Error ? error.message : String(error));
    } finally {
      setTtsDownloading(false);
      setTtsDownloadPhase("");
    }
  };

  // 本地引擎（miniaudio）只认 wav/mp3/flac/ogg(vorbis)；m4a/aac/opus 等压缩格式要系统装 ffprobe 才能解。
  // 选完文件后在渲染层用 Web Audio 解码，统一转成 24kHz 单声道 wav（Qwen3-TTS 原生采样率）再交给引擎。
  const [ttsVoiceConverting, setTtsVoiceConverting] = useState(false);
  const [ttsVoiceConvertHint, setTtsVoiceConvertHint] = useState("");

  const pickAndPrepareTtsVoice = async () => {
    const picked = await window.dyworker?.chooseTtsVoice();
    if (!picked?.path) return;
    const ext = (picked.path.split(".").pop() || "").toLowerCase();
    if (["wav", "mp3", "flac"].includes(ext)) {
      setDraft((current) => ({ ...current, ttsVoicePath: picked.path! }));
      setTtsVoiceConvertHint("");
      return;
    }
    setTtsVoiceConverting(true);
    setTtsVoiceConvertHint(`正在把 ${ext ? `.${ext}` : "音频"} 转换成 wav…`);
    try {
      const read = await window.dyworker?.readTtsVoiceFile({ path: picked.path });
      if (!read?.ok || !read.bytes?.length) throw new Error(read?.error || "读取音频失败");
      // IPC 结构化克隆拿到的是 Uint8Array<ArrayBufferLike>：拷贝成独立 ArrayBuffer 再建 Blob
      const sourceBuffer = read.bytes.buffer.slice(read.bytes.byteOffset, read.bytes.byteOffset + read.bytes.byteLength) as ArrayBuffer;
      const wav = await blobToWavMono(new Blob([sourceBuffer]), 24000);
      const write = await window.dyworker?.writeTtsVoiceFile({ bytes: wav });
      if (!write?.ok || !write.path) throw new Error(write?.error || "保存转换结果失败");
      setDraft((current) => ({ ...current, ttsVoicePath: write.path! }));
      setTtsVoiceConvertHint(`已把 ${ext ? `.${ext}` : "音频"} 转换成 wav，保存设置后生效`);
    } catch (error) {
      setTtsVoiceConvertHint(`转换失败：${error instanceof Error ? error.message : String(error)}，请改用 wav/mp3/flac 格式`);
    } finally {
      setTtsVoiceConverting(false);
    }
  };

  const applyProvider = (id: string) => {
    setProviderId(id);
    const next = providerPresets.find((item) => item.id === id);
    if (next?.id === "custom") {
      setProfileId("");
      setDraft((current) => ({
        ...current,
        endpoint: "",
        model: "",
        apiKey: "",
        reasoningEffort: "",
        transcriptionEndpoint: "",
      }));
      return;
    }
    if (next && next.id !== "custom") {
      const saved = profiles.find((item) => item.endpoint === next.endpoint && item.model === next.defaultModel)
        || profiles.find((item) => item.endpoint === next.endpoint);
      setProfileId(saved?.id || "");
      setDraft((current) => saved ? settingsWithProfile(current, saved) : {
        ...current,
        endpoint: next.endpoint,
        model: next.defaultModel,
        apiKey: "",
        // 换厂商后原强度档位可能不再适用，回到新模型的默认配置
        reasoningEffort: "",
      });
    }
  };

  const applyProfile = (id: string) => {
    setProfileId(id);
    const profile = profiles.find((item) => item.id === id);
    if (!profile) return;
    setProviderId(matchProvider(profile.endpoint));
    setDraft((current) => settingsWithProfile(current, profile));
  };

  const applyEndpoint = (endpoint: string) => {
    const saved = profiles.find((item) => item.endpoint === endpoint.trim() && item.model === draft.model.trim());
    setProfileId(saved?.id || "");
    setProviderId(matchProvider(endpoint));
    setDraft((current) => saved ? settingsWithProfile(current, saved) : {
      ...current,
      endpoint,
      apiKey: endpoint.trim() === current.endpoint.trim() ? current.apiKey : "",
      reasoningEffort: endpoint.trim() === current.endpoint.trim() ? current.reasoningEffort : "",
    });
  };

  const applyModel = (model: string) => {
    const saved = profiles.find((item) => item.endpoint === draft.endpoint.trim() && item.apiKey === draft.apiKey.trim()
      && item.model === model.trim());
    setDraft((current) => ({
      ...current,
      model,
      reasoningEffort: saved?.reasoningEffort ?? (model.trim() === current.model.trim() ? current.reasoningEffort : ""),
      transcriptionEndpoint: saved?.transcriptionEndpoint ?? current.transcriptionEndpoint,
      transcriptionModel: saved?.transcriptionModel || current.transcriptionModel,
    }));
  };

  const saveCurrentModel = (current: ProviderSettings) => {
    let shortProvider = preset.name.replace(/（.*?）/g, "");
    if (preset.id === "custom") {
      try {
        shortProvider = new URL(current.endpoint.trim()).host;
      } catch {
        shortProvider = "自定义";
      }
    }
    const endpoint = current.endpoint.trim();
    const model = current.model.trim();
    const apiKey = current.apiKey.trim();
    const name = `${shortProvider} · ${model}`.trim();
    const sameCredential = (item: ModelProfile) => item.endpoint === endpoint && item.apiKey === apiKey;
    const existing = profiles.find((item) => item.id === profileId && item.endpoint === endpoint)
      || profiles.find((item) => sameCredential(item) && item.model === model)
      || profiles.find(sameCredential);
    const profile: ModelProfile = {
      id: existing?.id || crypto.randomUUID(),
      name,
      endpoint,
      model,
      apiKey,
      reasoningEffort: current.reasoningEffort || "",
      transcriptionEndpoint: current.transcriptionEndpoint,
      transcriptionModel: current.transcriptionModel,
    };
    const list = profiles.filter((item) => item.id !== profile.id
      && !(sameCredential(item) && item.model === model));
    return {
      ...current,
      endpoint,
      model,
      apiKey,
      profiles: [...list, profile],
    };
  };

  const removeProfile = async () => {
    if (!profileId) return;
    if (!window.confirm("删除后会立即生效，关闭设置或点击取消也无法恢复。确定删除这套模型配置吗？")) return;
    const remaining = profiles.filter((item) => item.id !== profileId);
    const next = remaining[0];
    const nextDraft = next ? {
      ...settingsWithProfile(draft, next),
      profiles: remaining,
    } : {
      ...draft,
      endpoint: "",
      model: "",
      apiKey: "",
      transcriptionEndpoint: "",
      profiles: [],
    };
    setSaving(true);
    const saved = await onSave(nextDraft, "模型配置已删除");
    setSaving(false);
    if (!saved) return;
    setProfileId(next?.id || "");
    setProviderId(next ? matchProvider(next.endpoint) : "custom");
    setDraft(nextDraft);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (tab === "model" && !modelComplete) return;
    setSaving(true);
    setSaveStatus(null);
    const latest = useSettingsStore.getState().settings;
    let nextDraft: ProviderSettings;
    if (tab === "network") {
      nextDraft = { ...latest, lanShare: draft.lanShare };
    } else if (tab === "power") {
      nextDraft = { ...latest, preventSleep: draft.preventSleep };
    } else if (tab === "updates") {
      nextDraft = { ...latest, updateUrl: draft.updateUrl };
    } else if (tab === "search") {
      nextDraft = {
        ...latest,
        deepseekSearchApiKey: draft.deepseekSearchApiKey,
        bochaApiKey: draft.bochaApiKey,
        searxngEndpoint: draft.searxngEndpoint,
        domesticSearchOnly: draft.domesticSearchOnly,
      };
    } else if (tab === "telemetry") {
      nextDraft = { ...latest, telemetry: draft.telemetry };
    } else if (tab === "voice") {
      nextDraft = {
        ...latest,
        transcriptionEndpoint: draft.transcriptionEndpoint,
        transcriptionModel: draft.transcriptionModel,
        transcriptionEngine: draft.transcriptionEngine,
        asrModel: draft.asrModel,
        asrModelDir: draft.asrModelDir,
        llamaServerPath: draft.llamaServerPath,
        ttsEndpoint: draft.ttsEndpoint,
        ttsModel: draft.ttsModel,
        ttsEngine: draft.ttsEngine,
        ttsLocalModel: draft.ttsLocalModel,
        ttsModelDir: draft.ttsModelDir,
        ttsVoicePath: draft.ttsVoicePath,
        ttsApiKey: draft.ttsApiKey,
      };
    } else if (tab === "model") {
      const modelSaved = saveCurrentModel(draft);
      nextDraft = {
        ...modelSaved,
        identity: latest.identity ?? modelSaved.identity,
        lanShare: latest.lanShare,
        pluginCustomizations: latest.pluginCustomizations,
        mcpServers: latest.mcpServers,
        channels: latest.channels,
        skillLibraries: latest.skillLibraries,
        approvalMode: latest.approvalMode,
        fullCdpAccess: latest.fullCdpAccess,
        verifiedDesktopSteps: latest.verifiedDesktopSteps,
        aiCursorOverlay: latest.aiCursorOverlay,
        telemetry: latest.telemetry,
        preventSleep: latest.preventSleep,
        updateUrl: latest.updateUrl,
        searxngEndpoint: latest.searxngEndpoint,
        bochaApiKey: latest.bochaApiKey,
        deepseekSearchApiKey: latest.deepseekSearchApiKey,
        domesticSearchOnly: latest.domesticSearchOnly,
        reasoningOverrides: latest.reasoningOverrides,
        visionOverrides: latest.visionOverrides,
        contextLimitOverrides: latest.contextLimitOverrides,
      };
    } else {
      nextDraft = { ...latest, ...draft, identity: latest.identity ?? draft.identity };
    }
    const saved = await onSave(
      nextDraft,
      tab === "model" ? t("common.modelSaved", "AI 模型已保存并启用") : t("common.saved", "设置已保存"),
    );
    setSaving(false);
    if (!saved) {
      flashSaveStatus(`保存失败：${saveErrorRef.current || "请重试"}`, true);
      return;
    }
    // 设置是整页界面：保存后留在原页，只就地提示结果
    if (tab === "model") {
      setDraft(nextDraft);
      const active = (nextDraft.profiles || []).find(
        (item) => item.endpoint === nextDraft.endpoint && item.model === nextDraft.model,
      );
      setProfileId(active?.id || "");
    }
    flashSaveStatus(tab === "model" ? t("common.modelSaved", "AI 模型已保存并启用") : t("common.saved", "设置已保存"));
  };

  return (
    <section className="settings-page" aria-label={t("nav.settings", "设置")} style={{ "--settings-sidebar-width": `${sidebarWidth}px` } as CSSProperties}>
      <div className="settings-dialog settings-v2">
        <aside className="settings-nav" aria-label={t("nav.settingsNav", "设置导航")}>
          {/* 不再放关闭按钮：Esc 与左侧图标栏都能退出设置。 */}
          <div className="settings-nav-heading"><h1>{t("nav.settings", "设置")}</h1></div>
          <div className="settings-nav-search">
            <Search size={13} />
            <input aria-label="搜索设置" value={navQuery} placeholder={t("nav.searchPlaceholder", "搜索设置…")} onChange={(event) => setNavQuery(event.target.value)} />
          </div>
          <div className="settings-nav-scroll">
          {settingsNav.map((group) => {
            const query = navQuery.trim().toLowerCase();
            const items = group.items.filter((item) => !query
              || item.label.toLowerCase().includes(query)
              || (item.keywords ?? []).some((keyword) => keyword.toLowerCase().includes(query)));
            if (!items.length) return null;
            return (
              <div key={group.group}>
                <div className="settings-nav-group">{group.group}</div>
                {items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`settings-nav-item ${tab === item.id ? "active" : ""}`}
                      onClick={() => onTabChange(item.id)}
                    >
                      <Icon size={14} />
                      {item.label}
                    </button>
                  );
                })}
              </div>
            );
          })}
          </div>
        </aside>
        <div className={`settings-content${tab === "knowledge" ? " knowledge-settings" : ""}`}>
        <div className="dialog-header"><h2>{activeLabel}</h2></div>
        {tab === "identity" ? (
          <IdentitySettingsPanel
            value={draft}
            onSave={async (next, message) => {
              const saved = await onSave(next, message);
              if (saved) setDraft(next);
              return saved;
            }}
          />
        ) : tab === "about" ? (
          <dl className="settings-about">
            <div><dt>{t("about.developer", "开发者")}</dt><dd>{t("about.authorName", "管灯余")}</dd></div>
            <div><dt>出品方</dt><dd>大亚湾区营促局</dd></div>
            <div><dt>GitHub</dt><dd><a href="http://github.com/richardguancn/" target="_blank" rel="noreferrer"
              onClick={(event) => {
                if (window.dyworker?.openBrowserExternal) {
                  event.preventDefault();
                  void window.dyworker.openBrowserExternal("http://github.com/richardguancn/");
                }
              }}>github.com/richardguancn</a></dd></div>
            <div><dt>{t("about.email", "邮箱")}</dt><dd>guandengyu@gmail.com</dd></div>
          </dl>
        ) : tab === "appearance" ? (
          <AppearanceSettingsPanel />
        ) : activeDynamicSection ? (
          <PluginSlotView
            slot="settings.section"
            pluginId={activeDynamicSection.pluginId}
            pluginKey={activeDynamicSection.key}
            emptyMessage="请在「插件」中启用该插件。"
          />
        ) : tab === "plugins" ? (
          <PluginsPage onCreate={onCreatePlugin} sessionId={sessionId} onSkillsChanged={onRefreshSkills} mcpPanel={<McpSettingsPanel value={value} onSave={onSave} />} />
        ) : ["model", "voice", "search", "network", "power", ...(window.dyworker?.mas ? [] : ["updates"]), "telemetry"].includes(tab) ? (
          <form onSubmit={submit}>
        {tab === "model" && (
          <ModelSettingsPanel
            draft={draft}
            setDraft={setDraft}
            profiles={profiles}
            profileId={profileId}
            providerId={providerId}
            preset={preset}
            saving={saving}
            applyProfile={applyProfile}
            removeProfile={removeProfile}
            applyProvider={applyProvider}
            applyEndpoint={applyEndpoint}
            applyModel={applyModel}
            probing={probing}
            probeResult={probeResult}
            runCredentialProbe={runCredentialProbe}
            modelsFetching={modelsFetching}
            modelOptions={modelOptions}
            modelsError={modelsError}
            modelChoices={modelChoices}
            reviewerLocal={reviewerLocal}
            reviewerDownloading={reviewerDownloading}
            reviewerDownloadError={reviewerDownloadError}
            startReviewerLocalDownload={startReviewerLocalDownload}
            decisionLocal={decisionLocal}
            decisionDownloading={decisionDownloading}
            decisionDownloadPhase={decisionDownloadPhase}
            decisionDownloadError={decisionDownloadError}
            startDecisionLocalDownload={startDecisionLocalDownload}
          />
        )}
        {tab === "power" && (<>
        <div className="dialog-section-title">{t("power.title", "休眠控制")}</div>
        <label>
          {t("power.preventSleep", "防休眠模式")}
          <select
            value={draft.preventSleep}
            onChange={(event) => setDraft({ ...draft, preventSleep: event.target.value as ProviderSettings["preventSleep"] })}
          >
            <option value="off">{t("power.off", "不阻止")}</option>
            <option value="tasks">{t("power.tasks", "仅任务运行期间（推荐）")}</option>
            <option value="always">{t("power.always", "始终唤醒")}</option>
          </select>
        </label>
        <p className="dialog-note">{t("power.note", "保持电脑清醒，长任务不中断；锁屏照常生效。")}</p>
        </>)}
        {tab === "updates" && !window.dyworker?.mas && (<>
        <div className="dialog-section-title">{t("updates.title", "软件更新")}</div>
        <div className="settings-update-row">
          <span className="settings-update-status">
            {t("updates.currentVersion", "当前版本")} {appUpdate.currentVersion || t("common.unknown", "未知")}{/* 当前版本 {appUpdate.currentVersion} */}
            {appUpdate.state === "available" && ` · ${t("updates.newFound", "发现新版本")} ${appUpdate.version || ""}`}
            {appUpdate.state === "downloaded" && ` · ${t("updates.downloaded", "更新已下载，可安装")}`}
            {appUpdate.state === "downloading" && ` · ${t("updates.downloading", "正在下载")} ${Math.round(appUpdate.percent || 0)}%`}
            {appUpdate.state === "checking" && ` · ${t("updates.checking", "正在检查…")}`}
            {appUpdate.state === "not-available" && ` · ${t("updates.latest", "已是最新")}`}
          </span>
          <button type="button" className="settings-update-check" onClick={onCheckUpdate}>
            {appUpdate.state === "downloaded" ? t("updates.install", "安装更新") : appUpdate.state === "available" ? t("updates.view", "查看更新") : t("updates.check", "检查更新")}
          </button>
        </div>
        {draft.updateUrl && (
          <button
            type="button"
            className="app-update-latest-link"
            onClick={() => void window.dyworker?.openBrowserExternal?.(`${draft.updateUrl}/releases/latest`)}
          >
            {t("updates.browserDownload", "在浏览器中下载最新版本")}
          </button>
        )}
        <div className="dialog-section-title">{t("updates.sourceTitle", "更新来源")}</div>
        <label>
          {t("updates.sourceUrl", "更新地址")}
          <input
            type="url"
            value={draft.updateUrl}
            placeholder="https://59.33.255.205/dyworker-updates/"
            onChange={(event) => setDraft({ ...draft, updateUrl: event.target.value })}
          />
        </label>
        <p className="dialog-note">默认使用单位自建升级服务器（https://59.33.255.205/dyworker-updates/）。也可以改成 GitHub 仓库地址（https://github.com/组织名/仓库名）；GitHub 来源按 v + 版本号的标签检查发布版本，例如 v0.1.17。</p>
        </>)}
        {tab === "telemetry" && (
          <TelemetrySettingsSection draft={draft} setDraft={setDraft} />
        )}
        {tab === "search" && (<>
        <div className="dialog-section-title">{t("search.title", "联网搜索")}</div>
        <label>
          {t("search.deepseekKey", "默认搜索密钥")}
          <input
            value={draft.deepseekSearchApiKey}
            type="password"
            placeholder={t("search.deepseekPlaceholder", "platform.deepseek.com 申请；非 DeepSeek 模型时的默认搜索后端")}
            onChange={(event) => setDraft({ ...draft, deepseekSearchApiKey: event.target.value })}
          />
        </label>
        <label>
          {t("search.bochaKey", "博查 API 密钥")}
          <input
            value={draft.bochaApiKey}
            type="password"
            placeholder={t("search.bochaPlaceholder", "AI 搜索服务，结果带摘要，调研类任务更稳（bochaai.com）")}
            onChange={(event) => setDraft({ ...draft, bochaApiKey: event.target.value })}
          />
        </label>
        <label>
          {t("search.searxng", "SearXNG 服务地址")}
          <input
            value={draft.searxngEndpoint}
            placeholder={t("search.searxngPlaceholder", "自建开源搜索，如 http://192.168.1.10:8080；留空用国内引擎")}
            onChange={(event) => setDraft({ ...draft, searxngEndpoint: event.target.value })}
          />
        </label>
        <label className="dialog-check">
          <input
            type="checkbox"
            checked={draft.domesticSearchOnly}
            onChange={(event) => setDraft({ ...draft, domesticSearchOnly: event.target.checked })}
          />
          {t("search.domesticOnly", "仅使用境内搜索（查询不出境）")}
        </label>
        <p className="dialog-note">{t("search.note", "配置联网搜索密钥，为大模型提供实时网络检索。")}</p>
        </>)}
        {tab === "network" && (<>
        <div className="dialog-section-title">{t("network.lanTitle", "局域网发现与分享")}</div>
        <label className="dialog-check">
          <input
            type="checkbox"
            checked={draft.lanShare?.enabled !== false}
            onChange={(event) => { void toggleLanDiscoverable(event.target.checked); }}
          />
          {t("network.lanDiscoverable", "允许在局域网内被发现（默认开启）")}
        </label>
        <p className="dialog-note">
          {t("network.lanDiscoverableNote", "开启后，同一局域网或已配置的跨网段同事可以发现你的设备并向你发送任务、项目或插件（导入前仍需你手动确认）；关闭后本机进入隐身状态。")}
        </p>
        <label>
          {t("network.lanNickname", "本机局域网显示名称")}
          <input
            type="text"
            maxLength={40}
            value={draft.lanShare?.nickname || ""}
            placeholder={t("network.lanNicknamePlaceholder", "留空则默认使用登录账号或系统用户名")}
            onChange={(event) => setDraft({
              ...draft,
              lanShare: {
                enabled: draft.lanShare?.enabled !== false,
                nickname: event.target.value,
                manualPeers: Array.isArray(draft.lanShare?.manualPeers) ? draft.lanShare!.manualPeers : [],
              },
            })}
          />
        </label>
        <div className="network-lan-card">
          <div className="network-lan-info-row">
            <span>{t("network.lanVisibilityStatus", "当前可见状态")}</span>
            <span className="network-lan-info-value">
              {draft.lanShare?.enabled !== false
                ? t("network.statusVisible", "可被发现")
                : t("network.statusHidden", "已隐身")}
            </span>
          </div>
          <div className="network-lan-info-row">
            <span>{t("network.localIp", "本机局域网 IP")}</span>
            <span className="network-lan-info-value">
              <span>{lanStatus?.localAddresses?.length ? lanStatus.localAddresses.join(" · ") : t("common.detecting", "检测中…")}</span>
              {lanStatus?.localAddresses?.[0] ? (
                <button
                  type="button"
                  className="plugins-text-button"
                  onClick={() => {
                    const ip = lanStatus.localAddresses[0];
                    if (!ip) return;
                    void (window.dyworker?.writeClipboardText
                      ? window.dyworker.writeClipboardText(ip)
                      : navigator.clipboard?.writeText?.(ip)
                    ).then(() => {
                      setCopiedLanIp(true);
                      window.setTimeout(() => setCopiedLanIp(false), 1600);
                    }).catch(() => {});
                  }}
                >
                  {copiedLanIp ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedLanIp ? t("common.copied", "已复制") : t("common.copy", "复制")}</span>
                </button>
              ) : null}
            </span>
          </div>
          <div className="network-lan-info-row">
            <span>{t("network.servicePort", "分享接收端口")}</span>
            <span className="network-lan-info-value">
              {lanStatus?.httpPort ? `TCP ${lanStatus.httpPort}` : "TCP 41235"}
            </span>
          </div>
          {lanStatus?.discoveryError ? (
            <p className="dialog-note">{t("network.discoveryErrorPrefix", "自动广播端口提示：")}{lanStatus.discoveryError}</p>
          ) : null}
        </div>

        <div className="dialog-section-title">{t("network.manualPeersTitle", "已保存的跨网段直连设备")}</div>
        {Array.isArray(draft.lanShare?.manualPeers) && draft.lanShare!.manualPeers!.length > 0 ? (
          <div className="network-lan-peer-list">
            {draft.lanShare!.manualPeers!.map((peerAddr) => (
              <div className="network-lan-peer-row" key={peerAddr}>
                <span>{peerAddr}</span>
                <button
                  type="button"
                  className="plugins-text-button danger"
                  onClick={() => { void removeLanManualPeer(peerAddr); }}
                >
                  <Trash2 size={12} /> {t("common.remove", "移除")}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="dialog-note">
            {t("network.manualPeersEmpty", "暂未保存跨网段设备。如与同事不在同一 /24 网段且无法自动发现，可在「局域网分享」弹窗中输入对方 IP 添加直连。")}
          </p>
        )}
        </>)}
        {tab === "voice" && (
          <VoiceSettingsPanel
            draft={draft}
            setDraft={setDraft}
            voiceLocal={voiceLocal}
            voiceDownloading={voiceDownloading}
            voiceDownloadError={voiceDownloadError}
            startVoiceLocalDownload={startVoiceLocalDownload}
            ttsLocal={ttsLocal}
            ttsDownloading={ttsDownloading}
            ttsDownloadPhase={ttsDownloadPhase}
            ttsDownloadError={ttsDownloadError}
            startTtsLocalDownload={startTtsLocalDownload}
            ttsVoiceConverting={ttsVoiceConverting}
            ttsVoiceConvertHint={ttsVoiceConvertHint}
            pickAndPrepareTtsVoice={pickAndPrepareTtsVoice}
          />
        )}
        <div className="dialog-actions">
          <span className={`settings-save-status${saveStatus?.failed ? " error" : ""}`} role="status">{saveStatus?.text || ""}</span>
          <button type="button" className="button-secondary" onClick={onClose}>{t("common.cancel", "取消")}</button>
          <button type="submit" className="button-primary" disabled={saving || (tab === "model" && !modelComplete)}>
            {saving ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}
            {tab === "model" ? t("common.saveAndUse", "保存并使用") : t("common.save", "保存设置")}
          </button>
        </div>
          </form>
        ) : tab === "memories" ? (
          <MemoriesPanel pages={memories} onDelete={onDeleteMemory} onEdit={onEditMemory} onLint={onLintMemories} linting={memoriesLinting} lintMessage={memoriesLintMessage} />
        ) : tab === "knowledge" ? (
          <PluginSlotView slot="settings.section" pluginId="dyworker-knowledge-base" pluginKey="knowledge-base" emptyMessage="请在「插件」中启用知识库。" />
        ) : tab === "skills" ? (
          <SkillsPanel
            items={skills}
            onToggle={onToggleSkill}
            onDelete={onDeleteSkill}
            onEdit={onEditSkill}
            onRefresh={onRefreshSkills}
            onOpen={onOpenSkill}
            onCreate={onCreateSkill}
          />
        ) : tab === "skill-libraries" ? (
          <SkillLibrariesPanel value={value} onSave={onSave} onRefreshSkills={onRefreshSkills} />
        ) : tab === "usage" ? (
          <>
            <UsageStatsPanel records={usageRecords} />
            <div className="dialog-actions">
              <button type="button" className="button-secondary" onClick={onClearUsage}>{t("usage.clearRecords", "清空记录")}</button>
            </div>
          </>
        ) : tab === "hooks" ? (
          <HooksPanel value={value} onSave={onSave} />
        ) : tab === "channels" ? (
          <ChannelsPanel value={value} onSave={onSave} />
        ) : (
          <PlansPanel
            items={schedules}
            workspaceReady={workspaceReady}
            currentWorkspacePath={currentWorkspacePath}
            approvalMode={approvalMode}
            onSave={onSaveSchedule}
            onToggle={onToggleSchedule}
            onDelete={onDeleteSchedule}
            onTrigger={onTriggerSchedule}
            onOpenSession={onOpenScheduleSession}
            seed={planSeed}
          />
        )}
        </div>
      </div>
    </section>
  );
}
