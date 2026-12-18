import { Bot, Check, ChevronRight, Clock, Folder, FolderOpen, Globe, Hand, LoaderCircle, Pencil, Play, Plus, ShieldAlert, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { defaultNextRun, formatScheduleTime, toDateTimeLocalValue } from "../../lib/format";
import { displayWorkspace } from "../../lib/text";
import { t } from "../../i18n";
import type { ApprovalMode, ScheduleEventConfig, ScheduleRecord } from "../../types";

export const composerApprovalModes = [
  {
    value: "interactive" as ApprovalMode,
    label: "请示批准", /* 请示批准 */
    description: "遇到需要授权的操作时先征求你的同意",
    icon: Hand,
  },
  {
    value: "reviewer" as ApprovalMode,
    label: "替我审批", /* 替我审批 */
    description: "低风险操作自动继续，只在越界、外发、破坏性或不明确时请示",
    icon: Bot,
  },
  {
    value: "full-access" as ApprovalMode,
    label: "完全访问权限", /* 完全访问权限 */
    description: "不受限制地访问互联网和您电脑上的任何文件",
    icon: ShieldAlert,
    warning: true,
  },
];

export function getApprovalModeDetails(mode: ApprovalMode) {
  switch (mode) {
    case "interactive":
      return {
        label: t("composer.approval.interactive", "请示批准"),
        description: t("composer.approval.interactiveDesc", "遇到需授权操作时先征求同意"),
      };
    case "full-access":
      return {
        label: t("composer.approval.fullAccess", "完全访问"),
        description: t("composer.approval.fullAccessDesc", "直接执行所有操作，不再确认"),
      };
    case "reviewer":
    default:
      return {
        label: t("composer.approval.reviewer", "替我审批"),
        description: t("composer.approval.reviewerDesc", "低风险自动继续，关键操作请示"),
      };
  }
}

// 计划表单里的审批口径说明：计划任务与到点续跑都按设置里的审批模式运行
// （生效规则见 electron/settings.mts 的 unattendedApprovalMode / wakeApprovalMode：
//  全局完全访问对计划/续跑同样生效；续跑保持"替我审批"由审核助手把关，不降级成 auto）。
// 文案与输入框上的模式说明同源，避免两处口径漂移。
const planApprovalModeNotes: Record<string, string> = {
  interactive: "每次需要授权的操作都会进审批收件箱，等你确认后才继续",
  reviewer: "工作区内的低风险操作由审核助手放行，越界、外发、破坏性操作才进审批收件箱等你确认",
  "full-access": "不再逐条向你确认（仍会拦截系统级安装等少数操作）",
  auto: "工作区内的读写自动放行，其余需要确认的操作进审批收件箱",
  "deny-changes": "只读运行，不会修改文件或运行命令",
};

// 计划表单里那句审批口径说明（整段拼好，避免 JSX 换行在中文里塞进空格）
function planApprovalHint(mode: ApprovalMode, allowWorkspaceWrites: boolean) {
  const label = composerApprovalModes.find((option) => option.value === mode)?.label || "替我审批";
  const note = planApprovalModeNotes[mode] || planApprovalModeNotes.reviewer;
  const suffix = allowWorkspaceWrites
    ? "。"
    : "；未开启「允许修改工作区文件」时整轮只读，不会改动任何文件。";
  return `计划执行与到点续跑都按设置里的审批模式运行：当前「${label}」——${note}${suffix}`;
}

const getRecurrenceLabels = (): Record<string, string> => ({
  once: t("plans.recurrence.once", "单次"),
  minutes_5: t("plans.recurrence.minutes5", "每 5 分钟"),
  minutes_15: t("plans.recurrence.minutes15", "每 15 分钟"),
  hourly: t("plans.recurrence.hourly", "每小时"),
  daily: t("plans.recurrence.daily", "每天"),
  weekly: t("plans.recurrence.weekly", "每周"),
});

export interface ScheduleDraft {
  id?: string;
  runtime?: "dyworker" | "dsh";
  name: string;
  prompt: string;
  triggerType?: "time" | "folder" | "url";
  eventConfig?: ScheduleEventConfig;
  recurrence: ScheduleRecord["recurrence"];
  nextRun: string;
  allowWorkspaceWrites: boolean;
  workspacePath?: string;
}

const createInitialDraft = (): ScheduleDraft => ({
  name: "",
  prompt: "",
  triggerType: "time",
  eventConfig: {
    watchPath: "",
    extensions: "",
    url: "",
    keyword: "",
    debounceSeconds: 30,
    sessionMode: "new",
  },
  recurrence: "daily",
  nextRun: defaultNextRun(),
  allowWorkspaceWrites: false,
  workspacePath: "",
  runtime: "dyworker",
});

function draftFromSchedule(plan: ScheduleRecord): ScheduleDraft {
  return {
    id: plan.id,
    name: plan.name,
    prompt: plan.prompt,
    runtime: plan.runtime || "dyworker",
    triggerType: plan.triggerType || "time",
    eventConfig: {
      watchPath: plan.eventConfig?.watchPath || "",
      extensions: plan.eventConfig?.extensions || "",
      url: plan.eventConfig?.url || "",
      keyword: plan.eventConfig?.keyword || "",
      debounceSeconds: plan.eventConfig?.debounceSeconds ?? 30,
      sessionMode: plan.eventConfig?.sessionMode === "reuse" ? "reuse" : "new",
      reusableSessionId: plan.eventConfig?.reusableSessionId,
    },
    recurrence: plan.recurrence,
    nextRun: toDateTimeLocalValue(plan.nextRun),
    workspacePath: plan.workspacePath || "",
    allowWorkspaceWrites: Boolean(plan.allowWorkspaceWrites),
  };
}

function cleanPlanSummary(raw: string): string {
  return String(raw || "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const TRIGGER_LABELS: Record<string, string> = {
  time: "定时触发",
  folder: "目录变更",
  url: "网页变更",
};

const scheduleHistoryStatusLabels: Record<string, string> = {
  cancelled: "已停止",
  success: "完成",
  failed: "失败",
  sleeping: "挂起",
  running: "运行中",
};

function getPlanStatusHead(status: ScheduleRecord["lastStatus"]): string {
  switch (status) {
    case "running":
      return t("plans.statusRunning", "正在执行…");
    case "sleeping":
      return t("plans.statusSleeping", "已挂起等待唤醒");
    case "cancelled":
      return t("plans.statusCancelled", "上次已停止");
    case "success":
      return t("plans.statusSuccess", "上次完成").replace(/[：:]\s*$/, "");
    case "failed":
      return t("plans.statusFailed", "上次失败").replace(/[：:]\s*$/, "");
    default:
      return "";
  }
}

export function PlansPanel({
  items,
  workspaceReady,
  currentWorkspacePath,
  approvalMode,
  onSave,
  onToggle,
  onDelete,
  onTrigger,
  onOpenSession,
  seed,
}: {
  items: ScheduleRecord[];
  workspaceReady: boolean;
  currentWorkspacePath?: string;
  approvalMode: ApprovalMode;
  onSave: (draft: ScheduleDraft) => Promise<boolean>;
  onToggle: (id: string, enabled: boolean) => void;
  onDelete: (id: string) => void;
  onTrigger: (id: string) => void;
  onOpenSession?: (sessionId: string) => void;
  seed?: { name: string; prompt: string } | null;
}) {
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<ScheduleDraft>(createInitialDraft);
  const [expandedSummaries, setExpandedSummaries] = useState<Record<string, boolean>>({});
  const [expandedHistories, setExpandedHistories] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!seed) return;
    setEditingId(null);
    setDraft({ ...createInitialDraft(), name: seed.name || "", prompt: seed.prompt || "" });
    setCreating(true);
  }, [seed]);

  const setTriggerType = (nextType: "time" | "folder" | "url") => {
    setDraft((current) => ({
      ...current,
      triggerType: nextType,
      recurrence: nextType !== "time" && current.recurrence === "daily"
        ? "minutes_5"
        : nextType === "time" && (current.recurrence === "minutes_5" || current.recurrence === "minutes_15")
          ? "daily"
          : current.recurrence,
    }));
  };

  const updateEventConfig = (patch: Partial<ScheduleEventConfig>) => {
    setDraft((current) => ({
      ...current,
      eventConfig: { ...(current.eventConfig || {}), ...patch },
    }));
  };

  const cancelForm = () => {
    setCreating(false);
    setEditingId(null);
    setDraft(createInitialDraft());
  };

  const startCreate = () => {
    if (creating) {
      cancelForm();
      return;
    }
    setEditingId(null);
    setDraft(createInitialDraft());
    setCreating(true);
  };

  const startEdit = (plan: ScheduleRecord) => {
    if (editingId === plan.id) {
      cancelForm();
      return;
    }
    setCreating(false);
    setDraft(draftFromSchedule(plan));
    setEditingId(plan.id);
  };

  const handleDelete = (id: string) => {
    if (editingId === id) {
      cancelForm();
    }
    onDelete(id);
  };

  const submit = async () => {
    setSaving(true);
    const payload: ScheduleDraft = draft.triggerType && draft.triggerType !== "time"
      ? draft
      : { ...draft, triggerType: "time", eventConfig: undefined };
    const ok = await onSave(payload);
    setSaving(false);
    if (ok) {
      cancelForm();
    }
  };

  const recurrenceLabels = getRecurrenceLabels();
  const activeTriggerType = draft.triggerType || "time";
  const canSubmitWorkspace = Boolean((draft.workspacePath || "").trim() || workspaceReady);
  const enabledCount = items.filter((item) => item.enabled).length;

  const renderPlanForm = (isEditing: boolean) => (
    <div className={`plan-form ${isEditing ? "editing" : ""}`.trim()}>
      <div className="plan-form-header">
        <strong>{isEditing ? t("plans.editPlan", "编辑计划") : t("plans.newPlan", "新建计划")}</strong>
        <button
          type="button"
          className="icon-button subtle tiny"
          onClick={cancelForm}
          aria-label={t("plans.cancel", "取消")}
          title={t("plans.cancel", "取消")}
        >
          <X size={15} />
        </button>
      </div>
      <div className="plan-trigger-tabs" role="tablist" aria-label={t("plans.triggerType", "触发方式")}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTriggerType === "time"}
          className={`plan-trigger-tab ${activeTriggerType === "time" ? "active" : ""}`}
          onClick={() => setTriggerType("time")}
        >
          {TRIGGER_LABELS.time}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTriggerType === "folder"}
          className={`plan-trigger-tab ${activeTriggerType === "folder" ? "active" : ""}`}
          onClick={() => setTriggerType("folder")}
        >
          <FolderOpen size={13} />
          {TRIGGER_LABELS.folder}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTriggerType === "url"}
          className={`plan-trigger-tab ${activeTriggerType === "url" ? "active" : ""}`}
          onClick={() => setTriggerType("url")}
        >
          <Globe size={13} />
          {TRIGGER_LABELS.url}
        </button>
      </div>
      <input
        value={draft.name}
        placeholder={t("plans.namePlaceholder", "计划名称，例如：每周五周报提醒")}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
      />
      <textarea
        value={draft.prompt}
        rows={3}
        placeholder={activeTriggerType === "time" ? t("plans.promptPlaceholder", "到时间要助手做什么，例如：汇总工作区本周的文档改动，整理成周报草稿") : "命中变更后要助手做什么，例如：整理新增资料并输出摘要（外部内容会隔离在只读标签中）"}
        onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
      />
      {activeTriggerType !== "time" && (
        <div className="plan-event-fields">
          {activeTriggerType === "folder" ? (
            <>
              <input
                value={draft.eventConfig?.watchPath || ""}
                placeholder={currentWorkspacePath ? `监控目录（留空则监控工作区：${currentWorkspacePath}）` : "监控目录（绝对路径或相对工作区路径）"}
                onChange={(event) => updateEventConfig({ watchPath: event.target.value })}
              />
              <div className="plan-event-inline-row">
                <input
                  value={draft.eventConfig?.extensions || ""}
                  placeholder="扩展名过滤，如 .pdf,.docx"
                  onChange={(event) => updateEventConfig({ extensions: event.target.value })}
                />
                <input
                  value={draft.eventConfig?.keyword || ""}
                  placeholder="关键词过滤（选填）"
                  onChange={(event) => updateEventConfig({ keyword: event.target.value })}
                />
              </div>
            </>
          ) : (
            <>
              <input
                value={draft.eventConfig?.url || ""}
                placeholder="监控公开网址，如 https://example.com/releases"
                onChange={(event) => updateEventConfig({ url: event.target.value })}
              />
              <input
                value={draft.eventConfig?.keyword || ""}
                placeholder="关键词过滤（仅文本命中该词时触发，选填）"
                onChange={(event) => updateEventConfig({ keyword: event.target.value })}
              />
            </>
          )}
          <div className="plan-event-inline-row">
            <input
              type="number"
              min={0}
              max={3600}
              value={draft.eventConfig?.debounceSeconds ?? 30}
              placeholder="防抖秒数（默认 30）"
              title="检测到变动后等待稳定的防抖秒数（0 表示立即触发）"
              onChange={(event) => updateEventConfig({ debounceSeconds: Math.max(0, Number(event.target.value) || 0) })}
            />
            <select
              aria-label="事件会话模式"
              value={draft.eventConfig?.sessionMode === "reuse" ? "reuse" : "new"}
              onChange={(event) => updateEventConfig({ sessionMode: event.target.value === "reuse" ? "reuse" : "new" })}
            >
              <option value="new">每次新建会话</option>
              <option value="reuse">复用同一监控会话</option>
            </select>
          </div>
        </div>
      )}
      <label className="plan-form-field">
        <span>{t("plans.runtime", "任务运行方式")}</span>
        <select
          aria-label={t("plans.runtime", "计划任务运行方式")}
          value={draft.runtime || "dyworker"}
          onChange={(event) => setDraft({ ...draft, runtime: event.target.value === "dsh" ? "dsh" : "dyworker" })}
        >
          <option value="dyworker">{t("plans.runtimeDyworker", "办公助手")}</option>
          <option value="dsh">{t("plans.runtimeDsh", "DSH 插件会话")}</option>
        </select>
      </label>
      <div className="plan-form-row">
        <select value={draft.recurrence} onChange={(event) => setDraft({ ...draft, recurrence: event.target.value as ScheduleRecord["recurrence"] })}>
          {activeTriggerType !== "time" && (
            <>
              <option value="minutes_5">{t("plans.recurrence.minutes5", "每 5 分钟")}</option>
              <option value="minutes_15">{t("plans.recurrence.minutes15", "每 15 分钟")}</option>
            </>
          )}
          <option value="once">{t("plans.recurrence.once", "单次")}</option>
          <option value="hourly">{t("plans.recurrence.hourly", "每小时")}</option>
          <option value="daily">{t("plans.recurrence.daily", "每天")}</option>
          <option value="weekly">{t("plans.recurrence.weekly", "每周")}</option>
        </select>
        <input type="datetime-local" value={draft.nextRun} onChange={(event) => setDraft({ ...draft, nextRun: event.target.value })} />
      </div>
      <div className="plan-form-row plan-form-workspace">
        <input
          value={draft.workspacePath || ""}
          placeholder={currentWorkspacePath ? `${t("plans.folderPrefix", "工作文件夹（留空使用：")}${currentWorkspacePath}）` : t("plans.folderChoose", "工作文件夹（请选择工作文件夹）")}
          onChange={(event) => setDraft({ ...draft, workspacePath: event.target.value })}
          title={t("plans.folderTitle", "计划执行时使用的工作文件夹；留空则使用当前工作区")}
        />
      </div>
      <label className={`plan-form-check ${draft.allowWorkspaceWrites ? "checked" : ""}`}>
        <input type="checkbox" checked={draft.allowWorkspaceWrites} onChange={(event) => setDraft({ ...draft, allowWorkspaceWrites: event.target.checked })} />
        <span className="plan-form-check-copy">
          <strong>{t("plans.allowWrites", "允许修改工作区文件")}</strong>
          <small>{t("plans.allowWritesDesc", "开启后助手可以创建和修改文件；关闭时只查看内容")}</small>
        </span>
      </label>
      <p className="plan-form-hint">{planApprovalHint(approvalMode, draft.allowWorkspaceWrites)}</p>
      <div className="plan-form-actions">
        <button type="button" className="button-secondary" disabled={saving} onClick={cancelForm}>
          {t("plans.cancel", "取消")}
        </button>
        <button type="button" className="button-primary plan-save" disabled={saving || !canSubmitWorkspace} onClick={() => void submit()}>
          {saving ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}
          {canSubmitWorkspace
            ? (isEditing ? t("plans.saveChanges", "保存修改") : t("plans.savePlan", "保存计划"))
            : t("plans.selectFolderFirst", "请先选择工作文件夹")}
        </button>
      </div>
    </div>
  );

  return (
    <div className="plans-panel">
      <div className="plans-toolbar">
        <span className="plans-stats">
          {items.length > 0
            ? t("plans.summaryStats", "共 {total} 个计划 · {enabled} 个已启用")
                .replace("{total}", String(items.length))
                .replace("{enabled}", String(enabledCount))
            : ""}
        </span>
        <button type="button" className="button-secondary plan-new-button" onClick={startCreate}>
          <Plus size={15} />
          {t("plans.newPlan", "新建计划")}
        </button>
      </div>
      {creating && renderPlanForm(false)}
      {!items.length && !creating && (
        <p className="panel-empty">{t("plans.emptyHint", "定时计划会让助手在指定时间自动执行任务，结果保存到最近任务里。")}</p>
      )}
      <div className="panel-list plans-list">
        {items.map((plan) => {
          if (editingId === plan.id) {
            return <div key={plan.id}>{renderPlanForm(true)}</div>;
          }
          const cleanedSummary = cleanPlanSummary(plan.lastSummary);
          const statusHead = getPlanStatusHead(plan.lastStatus);
          const summaryLong = cleanedSummary.length > 90;
          const summaryExpanded = Boolean(expandedSummaries[plan.id]);
          const historyCount = plan.history?.length || 0;
          const historyOpen = Boolean(expandedHistories[plan.id]);
          const showSummaryBody = plan.lastStatus === "success" || plan.lastStatus === "failed" || plan.lastStatus === "sleeping";

          return (
            <div className={`plan-item ${plan.enabled ? "" : "disabled"}`} key={plan.id}>
              <div className="plan-item-head">
                <div className="plan-item-main">
                  <div className="plan-item-title-row">
                    <strong className="plan-item-name" title={plan.prompt}>{plan.name}</strong>
                    {!plan.enabled && (
                      <span className="plan-badge muted">{t("plans.disabledBadge", "已停用")}</span>
                    )}
                    {plan.triggerType === "folder" && <span className="plan-event-badge">目录监控</span>}
                    {plan.triggerType === "url" && <span className="plan-event-badge">网页监控</span>}
                    {plan.runtime === "dsh" && <span className="plan-badge">DSH</span>}
                  </div>
                  <div className="plan-item-meta">
                    <Clock size={12} />
                    <span>{recurrenceLabels[plan.recurrence] || plan.recurrence}</span>
                    <span className="plan-meta-sep">·</span>
                    <span>{t("plans.nextRunPrefix", "下次 ")}{formatScheduleTime(plan.nextRun)}</span>
                    {plan.workspacePath && (
                      <>
                        <span className="plan-meta-sep">·</span>
                        <span className="plan-meta-workspace" title={plan.workspacePath}>
                          <Folder size={12} />
                          {displayWorkspace(plan.workspacePath)}
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <div className="plan-item-controls">
                  <label className="skill-switch" title={plan.enabled ? t("plans.clickDisable", "点击停用") : t("plans.clickEnable", "点击启用")}>
                    <input type="checkbox" checked={plan.enabled} onChange={(event) => onToggle(plan.id, event.target.checked)} />
                  </label>
                  <button
                    type="button"
                    className="icon-button subtle tiny"
                    onClick={() => startEdit(plan)}
                    aria-label={t("plans.editPlan", "编辑计划")}
                    title={t("plans.editPlan", "编辑计划")}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-button subtle tiny danger"
                    onClick={() => handleDelete(plan.id)}
                    aria-label={t("plans.deletePlan", "删除计划")}
                    title={t("plans.deletePlan", "删除计划")}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              {plan.lastFilterNote && (
                <p className="plan-filter-note">巡检状态：{plan.lastFilterNote}</p>
              )}
              {plan.lastStatus && (
                <div className={`plan-status-box ${plan.lastStatus}`}>
                  <div className="plan-status-head">
                    <span className="plan-status-dot" aria-hidden="true" />
                    <strong className="plan-status-label">{statusHead}</strong>
                    {summaryLong && showSummaryBody && (
                      <button
                        type="button"
                        className="bare-button plan-status-toggle"
                        onClick={() => setExpandedSummaries((prev) => ({ ...prev, [plan.id]: !prev[plan.id] }))}
                      >
                        {summaryExpanded ? t("plans.collapse", "收起") : t("plans.expand", "展开")}
                      </button>
                    )}
                  </div>
                  {showSummaryBody && (cleanedSummary || plan.lastStatus === "success" || plan.lastStatus === "failed") && (
                    <p className={`plan-status-text ${!summaryExpanded && summaryLong ? "clamped" : ""}`}>
                      {cleanedSummary || (plan.lastStatus === "success" ? t("plans.statusNormal", "正常") : t("plans.statusUnknown", "未知原因"))}
                    </p>
                  )}
                </div>
              )}
              <div className="plan-item-footer">
                {historyCount > 0 ? (
                  <button
                    type="button"
                    className="bare-button plan-history-toggle"
                    aria-expanded={historyOpen}
                    onClick={() => setExpandedHistories((prev) => ({ ...prev, [plan.id]: !prev[plan.id] }))}
                  >
                    <ChevronRight size={13} className={historyOpen ? "open" : ""} />
                    <span>{t("plans.historyCount", "运行记录（{count}）").replace("{count}", String(historyCount))}</span>
                  </button>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  className="bare-button plan-run-now"
                  onClick={() => onTrigger(plan.id)}
                  disabled={plan.lastStatus === "running"}
                >
                  {plan.lastStatus === "running" ? <LoaderCircle size={12} className="spin" /> : <Play size={11} />}
                  <span>{t("plans.runNow", "立即执行")}</span>
                </button>
              </div>
              {historyCount > 0 && historyOpen && (
                <div className="plan-history-list">
                  {plan.history!.map((entry, index) => {
                    const entrySummary = cleanPlanSummary(entry.summary);
                    return (
                      <div className={`plan-history-entry ${entry.status}`} key={`${entry.at}:${index}`}>
                        <div className="plan-history-head">
                          <span className="plan-history-status">
                            {scheduleHistoryStatusLabels[entry.status] || entry.status || t("plans.statusExecuted", "执行")}
                          </span>
                          <span className="plan-history-time">{formatScheduleTime(entry.at)}</span>
                          {entry.sessionId && onOpenSession ? (
                            <button type="button" className="bare-button plan-history-open" onClick={() => onOpenSession(entry.sessionId)}>
                              {t("plans.viewTranscript", "查看转录")}
                            </button>
                          ) : null}
                        </div>
                        {entrySummary ? <p>{entrySummary}</p> : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
