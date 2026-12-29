import { createHash } from "node:crypto";
import { getModelReasoningConfig, selectedReasoningEffort } from "../../../electron/model-reasoning.ts";
import { modelSelection, settingsForSession } from "../../../electron/session-model.mts";
import { validateRemoteModelEndpoint } from "./remote-agent-guard.mts";
import type { EnterpriseRemotePolicy } from "./remote-security.mts";

// 手机只拿到可选项。每次发送都用电脑最新的配置重新匹配，不接受手机指定的地址或密钥。
export function remoteModels(settings: any, session: any, policy: EnterpriseRemotePolicy, discovered: string[] = []) {
  const current = settingsForSession(settings, session);
  const profiles = Array.isArray(settings.profiles) ? settings.profiles : [];
  const selections = new Map<string, ReturnType<typeof modelSelection>>();
  const choices: Array<{
    id: string; name: string; effort: string; efforts: Array<{ value: string; label: string }>;
  }> = [];
  function add(source: any, profileId?: string, name?: string) {
    if (!source?.endpoint || !source.model || !validateRemoteModelEndpoint(source.endpoint, policy).ok) return;
    const selection = modelSelection({ ...settings, ...source }, profileId, !!profileId);
    if (!selection) return;
    const id = createHash("sha256").update(JSON.stringify([selection.profileId, selection.endpoint, selection.model])).digest("hex");
    if (selections.has(id)) return id;
    const config = getModelReasoningConfig({ ...selection, overrides: settings.reasoningOverrides });
    const efforts = config.efforts.map(value => ({ value, label: config.labels[value] || value }));
    if (efforts.length && !config.defaultEffort) efforts.unshift({ value: "", label: "模型默认" });
    selections.set(id, selection);
    choices.push({
      id, name: name && name !== selection.model ? name + " · " + selection.model : selection.model,
      effort: selectedReasoningEffort(config, selection.reasoningEffort), efforts,
    });
    return id;
  }
  const profile = profiles.find(p => p.id === session.modelSelection?.profileId && p.endpoint === current.endpoint)
    ?? (!session.modelSelection?.useProfileKey
      ? profiles.find(p => p.endpoint === current.endpoint && p.model === current.model && p.apiKey === current.apiKey)
      : undefined);
  const selectedId = session.modelSelection?.useProfileKey && !profile ? undefined : add(current, profile?.id, profile?.name);
  add(settings);
  for (const p of profiles) add(p, p.id, p.name);
  if (selectedId && profile) {
    for (const model of discovered) {
      if (!profiles.some(p => p.endpoint === profile.endpoint && p.apiKey === profile.apiKey && p.model === model)) {
        add({ ...profile, model, reasoningEffort: "" }, profile.id);
      }
    }
  }
  return {
    catalog: { selectedId, choices },
    discoveryProfile: selectedId ? profile : undefined,
    resolve(input: unknown) {
      const { id, effort } = (input || {}) as any;
      const choice = choices.find(item => item.id === id);
      const selection = selections.get(id);
      if (!choice || !selection) throw new Error("模型配置已变更，请重新打开会话选择模型");
      if (effort !== "" && !choice.efforts.some(item => item.value === effort)) {
        throw new Error("该模型不支持所选思考强度，请重新选择");
      }
      return { ...selection, reasoningEffort: effort };
    },
  };
}
