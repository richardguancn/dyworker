// 设置保存 / 应用更新 / 模型档案（模块级 actions）。
//
// 整组函数原样从 App.tsx 搬出，只是把「读写 state 的裸标识符」改成经 store 的
// getState() 解构拿到，并把跨模块共享的 ref 换成 sharedRefs 里的模块级单例；
// 函数体、文案与行为均保持不变，供 App、ConversationPane 等任意位置 import 调用。
import { settingsWithProfile } from "../lib/settings";
import type { ApprovalMode, ModelProfile, ProviderSettings, UserIdentity } from "../types";
import { useComposerStore } from "./composerStore";
import { useInboxStore } from "./inboxStore";
import { useLayoutStore } from "./layoutStore";
import { bootstrapFailedRef, composerModelsKeyRef, settingsSaveErrorRef } from "./sharedRefs";
import { useSettingsStore } from "./settingsStore";
import { useViewStore } from "./viewStore";
import { selectActiveSession, useSessionStore } from "./sessionStore";
import { updateSession } from "./sessionActions";
import { modelSelection, settingsForSession } from "../../electron/session-model.mts";
import { getModelReasoningConfig, updateReasoningOverride } from "../../electron/model-reasoning.ts";

function composerSettings() {
  return settingsForSession(useSettingsStore.getState().settings, selectActiveSession(useSessionStore.getState()));
}

function selectSessionModel(sessionId: string, settings: ProviderSettings, profileId?: string, useProfileKey = false) {
  updateSession(sessionId, session => ({ ...session, modelSelection: modelSelection(settings, profileId, useProfileKey) }));
  useViewStore.getState().setNotice('当前会话的模型已更新，下次回复使用');
}

export async function saveComposerReasoning(reasoningEffort: string, override?: Parameters<typeof updateReasoningOverride>[3] | null) {
  const session = selectActiveSession(useSessionStore.getState());
  if (!session) return false;
  const settings = composerSettings();
  if (override !== undefined) {
    const globalSettings = useSettingsStore.getState().settings;
    const reasoningOverrides = updateReasoningOverride(globalSettings.reasoningOverrides, settings.endpoint, settings.model, override);
    const config = getModelReasoningConfig({ endpoint: settings.endpoint, model: settings.model, overrides: reasoningOverrides });
    reasoningEffort = config.efforts.includes(reasoningEffort) ? reasoningEffort : '';
    if (!await saveProviderSettings({ ...globalSettings, reasoningOverrides }, override ? '思考档位已保存' : '已恢复自动识别思考档位')) return false;
  }
  selectSessionModel(session.id, { ...settings, reasoningEffort }, session.modelSelection?.profileId, session.modelSelection?.useProfileKey);
  return true;
}

export const saveProviderSettings = async (nextSettings: ProviderSettings, successMessage = "设置已保存") => {
  const { setSettings } = useSettingsStore.getState();
  const { setError, setNotice } = useViewStore.getState();
  const failSave = (message: string) => {
    // 设置是整页界面，聊天区的错误条在设置页打开时不可见，把原因一并留给设置页就地提示
    settingsSaveErrorRef.current = message;
    setError(message);
    return false;
  };
  if (bootstrapFailedRef.current) {
    return failSave("启动时未能读到本地配置，已阻止保存以免覆盖磁盘上的数据；请重启应用后重试。");
  }
  // 桥接缺失必须报错而不是"保存成功"：window.dyworker?.saveSettings 是可选链，
  // 没有 preload 时会静默返回 undefined，被当成保存成功——用户看到「设置已保存」，
  // 磁盘上一个字都没写（设置里改不动的现场）。浏览器里单独跑界面预览时没有桥接
  // 属于正常情况，那种场景不报错。
  if (!window.dyworker?.saveSettings && /Electron\//.test(navigator.userAgent)) {
    return failSave("桌面桥接没有加载（preload 缺失），设置无法写入磁盘。请重新构建并重启 DYWorker；若重启后依旧如此，说明安装包不完整。");
  }
  try {
    settingsSaveErrorRef.current = "";
    const result = await window.dyworker?.saveSettings(nextSettings);
    if (result && !result.ok) {
      return failSave(result.error || "模型设置保存失败");
    }
    setSettings({ ...nextSettings, updateUrl: result?.updateUrl || nextSettings.updateUrl });
    setNotice(successMessage);
    return true;
  } catch (saveError) {
    return failSave(saveError instanceof Error ? saveError.message : String(saveError));
  }
};

export const checkAppUpdate = async () => {
  if (window.dyworker?.mas) return;
  const { setAppUpdateDialogOpen } = useLayoutStore.getState();
  const { setNotice } = useViewStore.getState();
  setAppUpdateDialogOpen(true);
  try {
    const result = await window.dyworker?.checkForAppUpdate();
    if (result && !result.ok && result.error) setNotice(result.error);
  } catch (updateError) {
    setNotice(updateError instanceof Error ? updateError.message : String(updateError));
  }
};

export const openAppUpdateDialog = () => {
  if (window.dyworker?.mas) return;
  const { appUpdate } = useSettingsStore.getState();
  const { setAppUpdateDialogOpen } = useLayoutStore.getState();
  setAppUpdateDialogOpen(true);
  if (["idle", "not-available", "error", "unavailable"].includes(appUpdate.state)) void checkAppUpdate();
};

export const downloadAppUpdate = () => {
  const { setNotice } = useViewStore.getState();
  void window.dyworker?.downloadAppUpdate().then((result) => {
    if (!result.ok && result.error) setNotice(result.error);
  });
};

export const installAppUpdate = () => {
  const { setNotice } = useViewStore.getState();
  void window.dyworker?.installAppUpdate().then((result) => {
    if (!result.ok && result.error) setNotice(result.error);
  });
};

export const chooseIdentity = (identity: UserIdentity) => {
  const { settings } = useSettingsStore.getState();
  return saveProviderSettings({ ...settings, identity }, "身份设置已保存");
};

export const selectApprovalMode = async (nextMode: ApprovalMode) => {
  const { settings, setApprovalMode } = useSettingsStore.getState();
  const { setApprovalMenuOpen } = useLayoutStore.getState();
  const { setFullAccessDialogOpen } = useInboxStore.getState();
  if (nextMode === "full-access") {
    setApprovalMenuOpen(false);
    setFullAccessDialogOpen(true);
    return;
  }
  setApprovalMenuOpen(false);
  const saved = await saveProviderSettings({ ...settings, approvalMode: nextMode }, "审批模式已更新，对后续操作立即生效");
  if (saved) setApprovalMode(nextMode);
};

export const confirmFullAccess = async () => {
  const { settings, setApprovalMode } = useSettingsStore.getState();
  const { setFullAccessDialogOpen } = useInboxStore.getState();
  const saved = await saveProviderSettings({ ...settings, approvalMode: "full-access" }, "完整访问权限已开启");
  if (!saved) return false;
  setApprovalMode("full-access");
  setFullAccessDialogOpen(false);
  return true;
};

export const activateModelProfile = async (profile: ModelProfile) => {
  const session = selectActiveSession(useSessionStore.getState());
  if (!session) return;
  const { setModelMenuOpen } = useLayoutStore.getState();
  setModelMenuOpen(false);
  selectSessionModel(session.id, settingsWithProfile(composerSettings(), profile), profile.id);
};

// 模型菜单打开时拉一次「此密钥可用的模型」；同一 endpoint+key 只拉一次，换地址或密钥后重新拉
export const ensureComposerModels = () => {
  const settings = composerSettings();
  const { setComposerModels, setComposerModelsLoading } = useComposerStore.getState();
  const endpoint = settings.endpoint.trim();
  const key = `${endpoint}\n${settings.apiKey.trim()}`;
  if (!endpoint || !window.dyworker?.listModels || composerModelsKeyRef.current === key) return;
  composerModelsKeyRef.current = key;
  setComposerModels(null);
  setComposerModelsLoading(true);
  const retryOnNextOpen = () => {
    if (composerModelsKeyRef.current !== key) return;
    composerModelsKeyRef.current = "";
    setComposerModels([]);
    setComposerModelsLoading(false);
  };
  window.dyworker.listModels({ endpoint, apiKey: settings.apiKey })
    .then((result) => {
      if (!result?.ok) return retryOnNextOpen();
      if (composerModelsKeyRef.current === key) setComposerModels(result.models || []);
    })
    .catch(retryOnNextOpen)
    .finally(() => { if (composerModelsKeyRef.current === key) setComposerModelsLoading(false); });
};

// 聊天切换只改当前会话的模型，沿用当前密钥所属的配置。
export const switchComposerModel = async (modelId: string) => {
  const settings = composerSettings();
  const session = selectActiveSession(useSessionStore.getState());
  if (!session) return;
  const { setModelMenuOpen } = useLayoutStore.getState();
  const endpoint = settings.endpoint.trim();
  const model = modelId.trim();
  if (!endpoint || !model) return;
  setModelMenuOpen(false);
  if (model === settings.model) return;
  const profileId = settings.profiles?.find(item => item.id === session.modelSelection?.profileId
    && item.endpoint === endpoint && item.apiKey === settings.apiKey)?.id || modelSelection(settings)?.profileId;
  const next = { ...settings, model, reasoningEffort: "" };
  if (profileId) {
    selectSessionModel(session.id, next, profileId, true);
    return;
  }
  // 旧设置可能只有全局密钥，先保存这份原始配置，供会话持续引用。
  const profile: ModelProfile = {
    id: crypto.randomUUID(),
    name: settings.model,
    endpoint,
    model: settings.model,
    apiKey: settings.apiKey.trim(),
    reasoningEffort: settings.reasoningEffort,
    transcriptionEndpoint: settings.transcriptionEndpoint,
    transcriptionModel: settings.transcriptionModel,
  };
  const globalSettings = useSettingsStore.getState().settings;
  if (await saveProviderSettings({ ...globalSettings, profiles: [...(globalSettings.profiles || []), profile] })) {
    selectSessionModel(session.id, next, profile.id, true);
  }
};
