// 输入区 dock：从 ConversationPane 抽出的 <div className="composer-dock"> 整段
// （待发送列表、目标横幅、项目栏、粘贴折叠、注释条、附件条、
// 输入框与镜像层、工具栏、模型/审批菜单、语音与发送按钮、回到底部按钮）。
// 状态与回调由 App 经 ConversationPane 传入。
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, AtSign, Blocks, Check, ChevronDown, CornerDownRight, ListEnd, FileCode2, FileText, Folder, FolderOpen, GitBranch, LoaderCircle, MessageSquare, Mic, Moon, MoreHorizontal, Paperclip, Pencil, Plus, Search, Settings, Slash, Square, Trash2, X } from "lucide-react";
import { ContextRing } from "../usage/UsagePanels";
import { t, useLocale } from "../../i18n";
import { composerApprovalModes, getApprovalModeDetails } from "../plans/PlansPanel";
import { displayWorkspace, messageVisibleText, shortTitle } from "../../lib/text";
import { renderInlineTokens } from "../message/ClampedText";
import { DshComposer } from "../../DshComposer";
import { GoalBanner } from "../../GoalBanner";
import { PlanProgress } from "../../PlanProgress";
import { ModsPanelView } from "../../ModsPluginsPage";
import { ReasoningControl } from "../../ReasoningControl";
import { ImageAttachmentThumb } from "../../ImageAttachment";
import { PluginSlotView } from "../../PluginSlotView";
import { BackgroundBrowserHandoff } from "../browser/BackgroundBrowserHandoff";
import { formatWakeTime } from "../../wakeNote";
import { clientHost } from "../../pluginRuntime/clientHostSingleton.ts";
import { reasoningModelKey } from "../../../electron/model-reasoning.ts";
import { findContextLimitOverride, parseModelContextOverride } from "../../../electron/model-context.ts";
import { saveComposerReasoning } from "../../state/settingsActions";
import { createBranch, refreshGitInfo, switchBranch } from "../../state/gitActions";
import { useSessionStore } from "../../state/sessionStore";
import type { ConversationPaneProps } from "./ConversationPane";

export type ComposerDockProps = Pick<ConversationPaneProps,
  | "setComposerDockNode" | "setNotice"
  | "activeSession" | "activeId" | "activeSleeping" | "activeTaskRunning" | "activeScheduledRun"
  | "activeQueuedMessages" | "resumeSleepingTask" | "cancelSleepingTask"
  | "runQueuedMessageNow" | "removeQueuedMessage" | "setQueueMenuRunId" | "queueMenuRunId"
  | "startMessageEdit" | "copyMessage" | "handleGoalAction"
  | "chooseWorkspace" | "composerWorkspacePath" | "workspacePath" | "workspaceContext" | "clearWorkspace"
  | "streamingAssistantIndex"
  | "composerDragActive" | "handleComposerDragOver" | "handleComposerDragLeave" | "handleComposerDrop"
  | "editingMessage" | "queuedRunIds" | "cancelQueuedMessage" | "cancelMessageEdit"
  | "mentionMenu" | "mentionItems" | "mentionIndex" | "setMentionIndex" | "applyMention"
  | "composerPastes" | "setComposerPastes" | "expandedPasteId" | "setExpandedPasteId"
  | "annotations" | "setAnnotations" | "openAnnotationList" | "scheduleCloseAnnotationList"
  | "annotationListOpen" | "setAnnotationListOpen" | "setAnnotationEditor"
  | "attachments" | "setAttachments" | "openImagePreview"
  | "composerSessionId" | "composer" | "textareaRef" | "updateComposer" | "syncComposerDerivedState"
  | "onComposerKeyDown" | "handleComposerContextMenu" | "handleComposerPaste" | "composingRef" | "composerMirrorRef"
  | "activeTokenNames" | "activeSkillNames" | "activeSessionTitles"
  | "addMenuOpen" | "setAddMenuOpen" | "chooseAttachments"
  | "approvalMenuOpen" | "setApprovalMenuOpen" | "approvalMode" | "activeApprovalMode" | "ActiveApprovalIcon" | "selectApprovalMode"
  | "contextUsage"
  | "modelMenuOpen" | "setModelMenuOpen" | "settings" | "hasModel" | "ensureComposerModels" | "composerEffortLabel"
  | "activateModelProfile" | "composerModelsLoading" | "composerModels" | "switchComposerModel"
  | "saveProviderSettings" | "setSettingsTab" | "setSettingsOpen"
  | "voiceState" | "toggleVoiceInput"
  | "canSend" | "sendMessage" | "runningRunIdsRef"
  | "atBottom" | "viewportRef"
>;

export function ComposerDock(props: ComposerDockProps) {
  const [locale] = useLocale();
  const {
    setComposerDockNode, setNotice,
    activeSession, activeId, activeSleeping, activeTaskRunning, activeScheduledRun,
    activeQueuedMessages, resumeSleepingTask, cancelSleepingTask,
    runQueuedMessageNow, removeQueuedMessage, setQueueMenuRunId, queueMenuRunId,
    startMessageEdit, copyMessage, handleGoalAction,
    chooseWorkspace, composerWorkspacePath, workspacePath, workspaceContext, clearWorkspace,
    streamingAssistantIndex,
    composerDragActive, handleComposerDragOver, handleComposerDragLeave, handleComposerDrop,
    editingMessage, queuedRunIds, cancelQueuedMessage, cancelMessageEdit,
    mentionMenu, mentionItems, mentionIndex, setMentionIndex, applyMention,
    composerPastes, setComposerPastes, expandedPasteId, setExpandedPasteId,
    annotations, setAnnotations, openAnnotationList, scheduleCloseAnnotationList,
    annotationListOpen, setAnnotationListOpen, setAnnotationEditor,
    attachments, setAttachments, openImagePreview,
    composerSessionId, composer, textareaRef, updateComposer, syncComposerDerivedState,
    onComposerKeyDown, handleComposerContextMenu, handleComposerPaste, composingRef, composerMirrorRef,
    activeTokenNames, activeSkillNames, activeSessionTitles,
    addMenuOpen, setAddMenuOpen, chooseAttachments,
    approvalMenuOpen, setApprovalMenuOpen, approvalMode, activeApprovalMode, ActiveApprovalIcon, selectApprovalMode,
    contextUsage,
    modelMenuOpen, setModelMenuOpen, settings, hasModel, ensureComposerModels, composerEffortLabel,
    activateModelProfile, composerModelsLoading, composerModels, switchComposerModel,
    saveProviderSettings, setSettingsTab, setSettingsOpen,
    voiceState, toggleVoiceInput,
    canSend, sendMessage, runningRunIdsRef,
    atBottom, viewportRef,
  } = props;
  const profiles = settings.profiles || [];
  const sameCredential = (profile: typeof profiles[number]) => profile.endpoint === settings.endpoint && profile.apiKey === settings.apiKey;
  const credentials = new Set<string>();
  const savedCredentials = modelMenuOpen ? profiles.filter((profile) => {
    const credential = JSON.stringify([profile.endpoint, profile.apiKey]);
    if (credentials.has(credential)) return false;
    credentials.add(credential);
    return true;
  }) : [];
  const modelChoices = new Map<string, { id: string; contextLimit?: number }>();
  if (modelMenuOpen && hasModel) {
    for (const item of composerModels || []) {
      const override = findContextLimitOverride(settings.contextLimitOverrides, settings.endpoint, item.id);
      modelChoices.set(item.id, { ...item, contextLimit: override?.contextLimit || item.contextLimit });
    }
    for (const model of [settings.model, ...profiles.filter(sameCredential).map(profile => profile.model)]) {
      const { name, contextLimit } = parseModelContextOverride(model);
      if (!modelChoices.has(name) || model === settings.model) {
        const override = findContextLimitOverride(settings.contextLimitOverrides, settings.endpoint, model);
        modelChoices.set(name, { id: model, contextLimit: contextLimit || override?.contextLimit || modelChoices.get(name)?.contextLimit });
      }
    }
  }
  const creationModeActive = Boolean(activeSession?.creationMode && activeSession?.runtime !== "dsh");
  const prevCreationRef = useRef<{ sessionId: string; active: boolean }>({
    sessionId: activeSession?.id || activeId || "",
    active: creationModeActive,
  });
  const [creationEntering, setCreationEntering] = useState(false);
  const [creationEnterSeq, setCreationEnterSeq] = useState(0);
  const gitInfo = useSessionStore((state) => state.gitInfo);
  const gitBusy = useSessionStore((state) => state.gitBusy);
  const [composerBranchMenuOpen, setComposerBranchMenuOpen] = useState(false);
  const [composerBranchQuery, setComposerBranchQuery] = useState("");
  const [composerCreatingBranch, setComposerCreatingBranch] = useState(false);
  const [composerNewBranchName, setComposerNewBranchName] = useState("");
  const composerBranchWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setComposerBranchMenuOpen(false);
    setComposerCreatingBranch(false);
    setComposerNewBranchName("");
  }, [composerWorkspacePath]);

  useEffect(() => {
    if (!composerBranchMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && composerBranchWrapRef.current?.contains(event.target)) return;
      setComposerBranchMenuOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setComposerBranchMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [composerBranchMenuOpen]);

  const currentBranch = gitInfo?.isRepo ? gitInfo.current : workspaceContext?.branch || "";
  const filteredComposerBranches = (gitInfo?.branches || []).filter(
    (name) => !composerBranchQuery.trim() || name.toLowerCase().includes(composerBranchQuery.trim().toLowerCase()),
  );

  useEffect(() => {
    const currentId = activeSession?.id || activeId || "";
    const prev = prevCreationRef.current;
    prevCreationRef.current = { sessionId: currentId, active: creationModeActive };

    // 仅在同一会话内从关闭切换到开启时播放双点合围与背景过渡，切会话不误触发
    if (prev.sessionId === currentId && !prev.active && creationModeActive) {
      setCreationEnterSeq((seq) => seq + 1);
      setCreationEntering(true);
      const timer = window.setTimeout(() => setCreationEntering(false), 1600);
      return () => window.clearTimeout(timer);
    }
    if (!creationModeActive) {
      setCreationEntering(false);
    }
  }, [activeSession?.id, activeId, creationModeActive]);

  return (
        <div className="composer-dock" ref={setComposerDockNode}>
          <BackgroundBrowserHandoff sessionId={activeId} running={activeTaskRunning} />
          {/* 待发消息与挂起提示保持原有交互，与全局 Toast 无布局耦合。 */}
          {(activeSleeping || (activeTaskRunning && activeQueuedMessages.length > 0)) && (
            <div className="composer-pending" aria-label="待发送列表">
              {activeSleeping && (
                <div className="sleep-card" role="status" aria-label="任务已挂起">
                  <Moon size={14} className="sleep-card-icon" />
                  <span className="sleep-card-text">
                    {t("composer.sleepingWakePrefix", "任务已挂起，将于")} <strong>{formatWakeTime(activeSleeping.wakeAt)}</strong> {t("composer.sleepingWakeSuffix", "自动唤醒继续")}
                    {activeSleeping.reason ? `（${t("common.reason", "原因")}：${activeSleeping.reason}）` : ""}；{t("composer.sleepingNoReceive", "期间不再接收新消息")}
                  </span>
                  <span className="sleep-card-actions">
                    <button
                      type="button"
                      className="sleep-card-button primary"
                      onClick={() => activeSession && void resumeSleepingTask(activeSession.id)}
                    >
                      {t("composer.resumeNow", "立即继续")}
                    </button>
                    <button
                      type="button"
                      className="sleep-card-button"
                      onClick={() => activeSession && void cancelSleepingTask(activeSession.id)}
                    >
                      {t("composer.cancelWake", "取消唤醒")}
                    </button>
                  </span>
                </div>
              )}
              {activeTaskRunning && activeQueuedMessages.length > 0 && (
                <div className="queue-card" role="status" aria-label="待发送的消息">
                  <div className="queue-card-head">
                    <span className="queue-card-title">{t("composer.queuedTitle", "待发送")}</span>
                    <span className="queue-card-count">{activeQueuedMessages.length} {t("composer.queuedCountUnit", "条")}</span>
                    <span className="queue-card-hint">{t("composer.queuedHint", "当前任务结束后依次执行")}</span>
                  </div>
                  {activeQueuedMessages.map((entry) => (
                    <div className="queue-card-row" key={entry.message.runId}>
                      <ListEnd size={16} className="queue-card-icon" aria-hidden="true" />
                      <div className="queue-card-content">
                        {messageVisibleText(entry.message) && <span className="queue-card-text" title={messageVisibleText(entry.message)}>
                          {messageVisibleText(entry.message)}
                        </span>}
                        {entry.message.attachments?.some(attachment => attachment.isImage) && (
                          <div className="queue-card-images" aria-label="待发送的图片">
                            {entry.message.attachments.filter(attachment => attachment.isImage).map((attachment, index) => (
                              <ImageAttachmentThumb
                                key={`${attachment.path || attachment.previewUrl}-${index}`}
                                attachment={attachment}
                                onPreview={payload => openImagePreview(payload, entry.message.attachments!.filter(item => item.isImage))}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                      <span className="queue-card-actions">
                        <button
                          type="button"
                          className="queue-card-steer"
                          onClick={() => void runQueuedMessageNow(entry)}
                          title={t("composer.queuedRunNowHint", "停下当前任务，立即执行这条消息")}
                          aria-label={t("composer.queuedRunNow", "立即执行")}
                        >
                          <CornerDownRight size={15} aria-hidden="true" />
                          <span className="queue-card-steer-label">{t("composer.queuedRunNow", "立即执行")}</span>
                        </button>
                        <button
                          type="button"
                          className="icon-button subtle tiny"
                          onClick={() => void removeQueuedMessage(entry.message.runId || "", entry.messageIndex)}
                          aria-label="删除这条排队消息"
                          title="删除这条排队消息"
                        >
                          <Trash2 size={14} />
                        </button>
                        <span className="queue-card-more-wrap" data-menu-root>
                          <button
                            type="button"
                            className="icon-button subtle tiny"
                            onClick={() => setQueueMenuRunId((current) => current === entry.message.runId ? null : entry.message.runId || null)}
                            aria-label="排队消息更多操作"
                            title="更多操作"
                            aria-expanded={queueMenuRunId === entry.message.runId}
                          >
                            <MoreHorizontal size={14} />
                          </button>
                          {queueMenuRunId === entry.message.runId && (
                            <div className="session-menu queue-card-menu" role="menu">
                              <button
                                role="menuitem"
                                onClick={() => {
                                  setQueueMenuRunId(null);
                                  // 原地编辑：保持排队位置，开始执行时按新内容运行
                                  startMessageEdit(entry.message, entry.messageIndex);
                                }}
                              >
                                编辑内容（保持排队位置）
                              </button>
                              <button
                                role="menuitem"
                                onClick={() => {
                                  setQueueMenuRunId(null);
                                  void copyMessage(entry.message);
                                }}
                              >
                                复制内容
                              </button>
                            </div>
                          )}
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {!activeSession?.messages.length && <div className="composer-project-bar" aria-label="当前工作上下文">
            <div className="composer-project-selection">
              <button type="button" className="composer-project-button" onClick={() => void chooseWorkspace()}
                title={composerWorkspacePath || "选择工作文件夹"}>
                <Folder size={16} /><span>{composerWorkspacePath ? workspaceContext?.name || displayWorkspace(composerWorkspacePath) : "选择项目"}</span>
              </button>
              {composerWorkspacePath && <button type="button" className="icon-button subtle tiny" onClick={clearWorkspace}
                aria-label="移除当前工作目录" title="不在项目中工作"><X size={13} /></button>}
            </div>
            {currentBranch && (
              <div className="composer-branch-wrap" ref={composerBranchWrapRef} data-menu-root>
                <button
                  type="button"
                  className={`composer-context-item composer-project-branch ${composerBranchMenuOpen ? "active" : ""}`.trim()}
                  aria-haspopup="menu"
                  aria-expanded={composerBranchMenuOpen}
                  title={`切换分支（当前：${currentBranch}）`}
                  onClick={() => {
                    setComposerBranchMenuOpen((open) => {
                      const next = !open;
                      if (next) {
                        setComposerBranchQuery("");
                        setComposerCreatingBranch(false);
                        setComposerNewBranchName("");
                        void refreshGitInfo();
                      }
                      return next;
                    });
                  }}
                >
                  <GitBranch size={14} />
                  <span>{currentBranch}</span>
                  <ChevronDown size={13} className="composer-branch-chevron" />
                </button>
                {composerBranchMenuOpen && (
                  <div className="branch-menu composer-branch-menu" role="menu" aria-label="选择分支">
                    <div className="branch-search">
                      <Search size={14} />
                      <input
                        autoFocus
                        aria-label="搜索分支"
                        placeholder={`搜索 ${workspaceContext?.name || displayWorkspace(composerWorkspacePath)} 分支`}
                        value={composerBranchQuery}
                        onChange={(event) => setComposerBranchQuery(event.target.value)}
                      />
                    </div>
                    <div className="branch-list">
                      {!gitInfo ? (
                        <div className="branch-empty">正在读取分支…</div>
                      ) : filteredComposerBranches.length ? (
                        filteredComposerBranches.map((name) => (
                          <button
                            type="button"
                            className={`branch-item ${name === gitInfo.current ? "current" : ""}`}
                            role="menuitemradio"
                            aria-checked={name === gitInfo.current}
                            key={name}
                            disabled={gitBusy === "switch"}
                            onClick={() => void switchBranch(name, () => setComposerBranchMenuOpen(false))}
                          >
                            <GitBranch size={14} />
                            <span className="branch-item-name">{name}</span>
                            {name === gitInfo.current && gitInfo.uncommitted > 0 && (
                              <span className="branch-item-meta">未提交：{gitInfo.uncommitted} 个文件</span>
                            )}
                            {name === gitInfo.current && <Check size={15} />}
                          </button>
                        ))
                      ) : (
                        <div className="branch-empty">没有匹配的分支</div>
                      )}
                    </div>
                    {composerCreatingBranch ? (
                      <div className="branch-create">
                        <input
                          autoFocus
                          aria-label="新分支名称"
                          placeholder="新分支名称，Enter 确认"
                          value={composerNewBranchName}
                          onChange={(event) => setComposerNewBranchName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              void createBranch(composerNewBranchName, () => {
                                setComposerNewBranchName("");
                                setComposerCreatingBranch(false);
                                setComposerBranchMenuOpen(false);
                              });
                            }
                            if (event.key === "Escape") {
                              event.stopPropagation();
                              setComposerCreatingBranch(false);
                              setComposerNewBranchName("");
                            }
                          }}
                        />
                        <button
                          type="button"
                          disabled={!composerNewBranchName.trim() || gitBusy === "switch"}
                          onClick={() => void createBranch(composerNewBranchName, () => {
                            setComposerNewBranchName("");
                            setComposerCreatingBranch(false);
                            setComposerBranchMenuOpen(false);
                          })}
                        >
                          创建
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="branch-create-toggle" role="menuitem" onClick={() => setComposerCreatingBranch(true)}>
                        <Plus size={14} />
                        <span>创建并检出新分支…</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>}
          <PlanProgress running={activeTaskRunning} message={activeSession?.messages[streamingAssistantIndex]}
            goal={activeSession?.goal && activeSession.goalState?.status !== 'complete' ? <GoalBanner key={`${activeSession.id}:${activeSession.goalState?.id || 'legacy'}`}
              session={activeSession} busy={activeTaskRunning} onAction={(action) => handleGoalAction(activeSession.id, action)} /> : null} />
          <div
            className={`composer-card ${composerDragActive ? "drag-over" : ""} ${creationModeActive ? "creation-mode" : ""} ${creationEntering ? "creation-entering" : ""}`.trim()}
            onDragOver={handleComposerDragOver}
            onDragLeave={handleComposerDragLeave}
            onDrop={handleComposerDrop}
          >
            {creationModeActive && creationEntering && (
              <div key={`bg-${creationEnterSeq}`} className="composer-creation-fx" aria-hidden="true">
                <span className="composer-creation-bg-wave" />
                <span className="composer-creation-meet-flash" />
              </div>
            )}
            {creationModeActive && (
              <div
                key={`ring-${creationEnterSeq}`}
                className={`composer-creation-ring ${creationEntering ? "entering" : "settled"}`}
                aria-hidden="true"
              />
            )}
            {editingMessage && editingMessage.sessionId === activeSession?.id && (
              <div className="message-editing-banner" role="status">
                <Pencil size={13} />
                <span>{t("composer.editing", "正在编辑：{title}", { title: shortTitle(messageVisibleText(editingMessage.original)) })}</span>
                {editingMessage.original.runId && queuedRunIds.has(editingMessage.original.runId) && (
                  <button type="button" className="danger" onClick={() => void cancelQueuedMessage()}>{t("composer.cancelQueued", "取消排队")}</button>
                )}
                <button type="button" onClick={cancelMessageEdit}>{t("composer.cancelEdit", "取消编辑")}</button>
              </div>
            )}
            {mentionMenu && (
              <div className="mention-menu" role="listbox">
                {activeSession?.runtime === 'dsh' && clientHost().inputHeaders(activeSession.id).map(crumb => (
                  <button key={`${crumb.source}:${crumb.index}`} type="button" className="plugin-input-crumb" disabled={crumb.current}
                    aria-label={`返回 ${crumb.label}`} onClick={() => clientHost().pickInputCrumb(activeSession.id, crumb.source, crumb.index)}>{crumb.label}</button>
                ))}
                {mentionItems.length ? mentionItems.map((item, index) => (
                  <button
                    key={item.id}
                    role="option"
                    aria-selected={index === mentionIndex}
                    className={index === mentionIndex ? "active" : ""}
                    onMouseEnter={() => setMentionIndex(index)}
                    onClick={() => applyMention(index)}
                  >
                    <span><strong>{item.title}</strong><small>{item.detail}</small></span>
                  </button>
                )) : (
                  <p className="mention-empty">{mentionMenu.kind === "slash" ? "没有匹配的技能" : "没有匹配的会话、文件夹或文件"}</p>
                )}
              </div>
            )}
            {activeSession?.runtime === 'dsh' && clientHost().inputClaim(activeSession.id) && (
              <p className="plugin-input-claim" role="status">命令：{clientHost().inputClaim(activeSession.id)?.name}
                {clientHost().inputClaim(activeSession.id)?.invalid ? ' · 插件已停用，请重新选择' : clientHost().inputClaim(activeSession.id)?.hint ? ` · ${clientHost().inputClaim(activeSession.id)?.hint}` : ''}</p>
            )}
            {composerPastes.length > 0 && (
              <div className="composer-paste-folds">
                {composerPastes.map((block) => {
                  const expanded = expandedPasteId === block.id;
                  return (
                    <div className={`paste-fold${expanded ? " expanded" : ""}`} key={block.id}>
                      <div className="paste-fold-header">
                        <FileText size={14} />
                        <button
                          type="button"
                          className="paste-fold-toggle"
                          onClick={() => setExpandedPasteId(expanded ? "" : block.id)}
                          aria-expanded={expanded}
                        >
                          已折叠长文本 · {block.text.length.toLocaleString()} 字 · {expanded ? "收起" : "展开查看"}
                        </button>
                        <button
                          type="button"
                          className="paste-fold-remove"
                          onClick={() => setComposerPastes((current) => current.filter((item) => item.id !== block.id))}
                          aria-label="移除长文本"
                        >
                          <X size={13} />
                        </button>
                      </div>
                      {expanded && <pre className="paste-fold-preview">{block.text}</pre>}
                    </div>
                  );
                })}
              </div>
            )}
            {annotations.length > 0 && (
              <div
                className="annotation-strip"
                onMouseEnter={openAnnotationList}
                onMouseLeave={scheduleCloseAnnotationList}
              >
                <span className="annotation-chip">
                  <MessageSquare size={13} />
                  <span>{annotations.length} 条注释</span>
                  <button
                    type="button"
                    onClick={() => {
                      setAnnotations([]);
                      setAnnotationListOpen(false);
                      setAnnotationEditor(null);
                    }}
                    aria-label="清空全部注释"
                    title="清空全部注释"
                  >
                    <X size={13} />
                  </button>
                </span>
                {annotationListOpen && (
                  <div className="annotation-list-popup" role="list">
                    {annotations.map((annotation, index) => (
                      <div className="annotation-list-item" key={annotation.id} role="listitem">
                        <span className="annotation-index">{index + 1}。</span>
                        <div className="annotation-item-main">
                          <div className="annotation-item-head">
                            <span className="annotation-field-label">所选文本：</span>
                            <span className="annotation-list-actions">
                              <button
                                type="button"
                                aria-label="编辑评论"
                                title="编辑评论"
                                onClick={(event) => {
                                  setAnnotationListOpen(false);
                                  setAnnotationEditor({ id: annotation.id, x: event.clientX, y: event.clientY });
                                }}
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                aria-label="删除该注释"
                                title="删除该注释"
                                onClick={() => {
                                  setAnnotations((current) => current.filter((item) => item.id !== annotation.id));
                                  setAnnotationEditor((current) => current?.id === annotation.id ? null : current);
                                }}
                              >
                                <Trash2 size={13} />
                              </button>
                            </span>
                          </div>
                          <span className="annotation-quote" title={annotation.quote}>{annotation.quote}</span>
                          {annotation.comment.trim() && (
                            <>
                              <span className="annotation-field-label">用户评论：</span>
                              <span className="annotation-comment" title={annotation.comment}>{annotation.comment}</span>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="composer-body">
              {/* 技能引用以 /技能名 内联 token 留在正文里（删 token 即移除），不再单独占一行 chip */}
              {attachments.length > 0 && (
                <div className="attachment-strip" role="group" aria-label={`已选择 ${attachments.length} 项`}>
                  {attachments.map((attachment) => (
                    <span
                      className={`attachment-chip${attachment.isImage ? " image-attachment-chip" : " ref-attachment-chip"}`}
                      key={attachment.path}
                    >
                      {attachment.isImage
                        ? (
                          <ImageAttachmentThumb
                            attachment={attachment}
                            onPreview={(payload) => openImagePreview(payload, attachments.filter((item) => item.isImage))}
                          />
                        )
                        : /\.[cm]?[jt]sx?$/i.test(attachment.name) ? <FileCode2 size={14} /> : <FileText size={14} />}
                      {!attachment.isImage && <span title={attachment.path}>{attachment.name}</span>}
                      <button
                        type="button"
                        onClick={() => setAttachments((current) => current.filter((item) => item.path !== attachment.path))}
                        aria-label={`移除附件 ${attachment.name}`}
                      >
                        <X size={13} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {activeSession && <ModsPanelView sessionId={activeSession.id} />}
              {activeSession?.runtime === 'dsh' && <div className="dsh-input-overlay">
                <PluginSlotView key={activeSession.id} slot="conversation.input.overlay"
                  sessionId={activeSession.id} session={activeSession} hideEmpty />
              </div>}
              <div className="composer-input-wrap">
                {activeSession?.runtime === 'dsh' && composerSessionId !== activeId ? <p role="status">正在恢复本会话输入…</p> : activeSession?.runtime === 'dsh' ? <DshComposer key={activeSession.id} sessionId={activeSession.id}
                  value={composer} inputRef={textareaRef} onChange={updateComposer} onSelect={syncComposerDerivedState}
                  onKeyDown={onComposerKeyDown} onContextMenu={handleComposerContextMenu}
                  onPaste={event => void handleComposerPaste(event)}
                  onCompositionStart={() => { composingRef.current = true; }} onCompositionEnd={() => { composingRef.current = false; }} /> : <>
                {/* 镜像层：渲染在 textarea 之下，给正文里的 @文件/@「会话」token 画内联高亮底色 */}
                <div className="composer-mirror" ref={composerMirrorRef} aria-hidden>
                  {renderInlineTokens(composer, activeTokenNames, activeSkillNames, { keyPrefix: "mirror", sessionTitles: activeSessionTitles })}
                </div>
                <textarea
                  ref={node => { textareaRef.current = node; }}
                  value={composer}
                  onChange={(event) => updateComposer(event.target.value, event.target.selectionStart ?? event.target.value.length)}
                  onPaste={(event) => void handleComposerPaste(event)}
                  onSelect={(event) => {
                    // 光标点击/移动时同步候选菜单：点回 @token//token 后面可重新唤起，移开即关闭。
                    // 这里只同步菜单、不写 composer：React 会把 onSelect 合成到 keydown/keyup，
                    // 而这两个事件派发在 DOM 更新之前，照抄 DOM 会把刚清空的正文写回去
                    // （实测 bug：回车发送后消息已发出、输入框内容还在）
                    if (composingRef.current) return;
                    const target = event.currentTarget;
                    if (target.selectionStart !== target.selectionEnd) return;
                    syncComposerDerivedState(target.value, target.selectionStart ?? target.value.length);
                  }}
                  onContextMenu={handleComposerContextMenu}
                  onKeyDown={onComposerKeyDown}
                  onScroll={(event) => {
                    if (composerMirrorRef.current) composerMirrorRef.current.scrollTop = event.currentTarget.scrollTop;
                  }}
                  onCompositionStart={() => { composingRef.current = true; }}
                  onCompositionEnd={() => { composingRef.current = false; }}
                  placeholder={t("composer.placeholder", "描述要完成的工作")}
                  lang={locale}
                  inputMode="text"
                  autoComplete="off"
                  spellCheck={false}
                  rows={2}
                />
                </>}
              </div>
            </div>
            <div className="composer-toolbar">
              <div className="composer-actions">
                <div className="add-menu-wrap" data-menu-root>
                  <button
                    className={`icon-button ${addMenuOpen ? "active" : ""}`}
                    onMouseDown={event => { if (activeSession?.runtime === 'dsh') event.preventDefault(); }}
                    onClick={() => setAddMenuOpen((value) => !value)}
                    aria-label="添加内容"
                    aria-expanded={addMenuOpen}
                  >
                    <Plus size={19} />
                  </button>
                  {addMenuOpen && (
                    <div className="add-menu" role="menu">
                      <button role="menuitem" onClick={() => void chooseWorkspace()}>
                        <FolderOpen size={16} />
                        <span><strong>{workspacePath ? t("composer.changeWorkspace", "更换文件夹") : t("composer.chooseWorkspace", "选择文件夹")}</strong><small>{t("composer.workspaceDesc", "允许读取和修改项目文件")}</small></span>
                      </button>
                      <button role="menuitem" onClick={() => void chooseAttachments()}>
                        <Paperclip size={16} />
                        <span><strong>{t("composer.addAttachment", "添加附件")}</strong><small>{t("composer.attachmentDesc", "支持文本、代码和图片")}</small></span>
                      </button>
                      {activeSession?.runtime === 'dsh' && clientHost().inputSourcesForLaunch().map(source =>
                        <button role="menuitem" key={`input-source:${source.trigger}:${source.name}`}
                          onMouseDown={event => event.preventDefault()} onClick={() => {
                          setAddMenuOpen(false);
                          try { clientHost().toggleInputSource(activeSession.id, source.name, source.trigger); }
                          catch (error) { setNotice(String((error as any)?.message || error)); }
                        }}>
                          {source.trigger === '/' ? <Slash size={16} /> : <AtSign size={16} />}
                          <span><strong>{source.name}</strong><small>{source.trigger === '/' ? '选择插件命令' : '插入插件引用'}</small></span>
                        </button>)}
                    </div>
                  )}
                </div>
                <div className="approval-mode-wrap" data-menu-root>
                  <button
                    type="button"
                    className={`approval-mode-button ${approvalMenuOpen ? "active" : ""} ${approvalMode === "full-access" ? "warning" : ""}`}
                    onClick={() => setApprovalMenuOpen((value) => !value)}
                    aria-haspopup="menu"
                    aria-expanded={approvalMenuOpen}
                    aria-label={getApprovalModeDetails(approvalMode).label}
                    title={getApprovalModeDetails(approvalMode).description}
                  >
                    <ActiveApprovalIcon size={15} />
                    <span>{getApprovalModeDetails(approvalMode).label}</span>
                  </button>
                  {approvalMenuOpen && (
                    <div className="approval-mode-menu" role="menu">
                      <div className="approval-mode-menu-title">{t("composer.approval.menuTitle", "操作审批方式")}</div>
                      {composerApprovalModes.map((option) => {
                        const OptionIcon = option.icon;
                        const selected = option.value === approvalMode;
                        const details = getApprovalModeDetails(option.value);
                        return (
                          <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            className={`${selected ? "selected" : ""} ${option.warning ? "warning" : ""}`}
                            key={option.value}
                            onClick={() => selectApprovalMode(option.value)}
                          >
                            <OptionIcon size={19} />
                            <span>
                              <strong>{details.label}</strong>
                              <small>{details.description}</small>
                            </span>
                            {selected && <Check size={16} className="approval-mode-check" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                {activeSession?.runtime !== "dsh" && (
                  <button
                    type="button"
                    className={`creation-mode-toggle ${activeSession?.creationMode ? "active" : ""} ${creationEntering ? "entering" : ""}`.trim()}
                    onClick={() => {
                      const targetId = activeSession?.id || activeId;
                      if (!targetId) return;
                      const next = !activeSession?.creationMode;
                      const { setSessions, setNewTaskDraft } = useSessionStore.getState();
                      setSessions((current) => current.map((item) => item.id === targetId ? { ...item, creationMode: next } : item));
                      setNewTaskDraft((current) => current && current.id === targetId ? { ...current, creationMode: next } : current);
                      setNotice(next ? "已开启创造模式：可让 AI 创建并热挂载页面或插件" : "已关闭创造模式");
                    }}
                    aria-pressed={Boolean(activeSession?.creationMode)}
                    title={activeSession?.creationMode ? "创造模式已开启：AI 可创建并热挂载个性化页面与插件（点击关闭）" : "开启创造模式：让 AI 为你创建专属页面、看板或插件"}
                  >
                    <Blocks size={14} />
                    <span>创造模式</span>
                  </button>
                )}
              </div>
              <div className="composer-actions composer-send-actions">
                <ContextRing used={contextUsage.used} limit={contextUsage.limit} exact={contextUsage.exact} />
                <div className="model-menu-wrap" data-menu-root>
                  <button
                    className={`composer-mode ${modelMenuOpen ? "active" : ""}`}
                    title={hasModel ? settings.model : t("composer.demoModeHint", "当前为免密钥演示模式，可直接发送消息体验；点击配置自有 AI 模型")}
                    onClick={() => {
                      if (settings.profiles?.length || settings.endpoint) {
                        setModelMenuOpen((value) => {
                          const next = !value;
                          if (next) ensureComposerModels();
                          return next;
                        });
                      } else {
                        setSettingsTab("model");
                        setSettingsOpen(true);
                      }
                    }}
                    aria-expanded={modelMenuOpen}
                  >
                    <span>{hasModel ? `${settings.model}${composerEffortLabel ? ` · ${composerEffortLabel}` : ""}` : t("composer.demoMode", "演示模式")}</span>
                    {hasModel && <ChevronDown size={13} />}
                  </button>
                  {modelMenuOpen && (
                    <div className="model-menu" role="menu">
                      {savedCredentials.some(profile => !sameCredential(profile)) ? (<>
                        <div className="model-menu-title">{t("model.savedProfiles", "常用模型")}</div>
                        {savedCredentials.map((profile) => {
                          const active = sameCredential(profile);
                          return (
                            <button
                              key={profile.id}
                              type="button"
                              role="menuitem"
                              className={active ? "active" : ""}
                              onClick={() => void activateModelProfile(profile)}
                              aria-current={active || undefined}
                            >
                              <span>
                                <strong>{profile.name}</strong>
                                <small>{profile.model}</small>
                              </span>
                              {active && <Check size={14} />}
                            </button>
                          );
                        })}
                      </>) : null}
                      {composerModelsLoading ? (
                        <div className="model-menu-title">
                          <LoaderCircle className="spin" size={12} />
                          {t("composer.fetchingModels", "正在获取可用模型…")}
                        </div>
                      ) : modelChoices.size ? (<>
                        <div className="model-menu-title">{t("composer.availableModels", "此密钥可用模型")}</div>
                        {[...modelChoices.values()].map((item) => {
                            const active = settings.model === item.id;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                role="menuitem"
                                className={active ? "active" : ""}
                                onClick={() => void switchComposerModel(item.id)}
                                aria-current={active || undefined}
                              >
                                <span>
                                  <strong>{item.id}</strong>
                                  {item.contextLimit
                                    ? <small>{item.contextLimit >= 1048576 ? `${Math.round(item.contextLimit / 1048576)}M` : `${Math.round(item.contextLimit / 1024)}K`} {t("composer.contextLimitSuffix", "上下文")}</small>
                                    : null}
                                </span>
                                {active && <Check size={14} />}
                              </button>
                            );
                          })}
                      </>) : null}
                      {hasModel && <>
                        <ReasoningControl key={reasoningModelKey(settings.endpoint, settings.model)}
                          endpoint={settings.endpoint} model={settings.model} effort={settings.reasoningEffort} overrides={settings.reasoningOverrides}
                          onChange={reasoningEffort => void saveComposerReasoning(reasoningEffort)}
                          onConfigure={override => saveComposerReasoning(settings.reasoningEffort, override)} />
                        <p className="model-menu-hint">{t("composer.sessionScopeHint", "模型和思考强度仅用于当前会话，其他会话保持各自的选择。")}</p>
                        <p className="model-menu-hint">{t("composer.promptCacheHint", "切换模型或思考强度会使已有的提示词缓存失效；介意额外的 token 消耗时，建议新建会话。")}</p>
                      </>}
                      <button
                        type="button"
                        role="menuitem"
                        className="manage-models"
                        onClick={() => {
                          setModelMenuOpen(false);
                          setSettingsTab("model");
                          setSettingsOpen(true);
                        }}
                      >
                        <Settings size={14} />
                        {t("composer.manageModels", "管理模型配置")}
                      </button>
                    </div>
                  )}
                </div>

                {/* 语音输入开关：点击开始录音，再次点击结束并转写进输入框 */}
                <button
                  type="button"
                  className={`icon-button voice-button ${voiceState === "recording" ? "recording" : ""} ${voiceState === "transcribing" ? "transcribing" : ""}`}
                  onClick={() => void toggleVoiceInput()}
                  disabled={voiceState === "transcribing"}
                  aria-label={voiceState === "recording" ? t("voice.stopRecording", "结束录音") : t("voice.startVoice", "语音输入")}
                  title={voiceState === "recording" ? t("voice.recordingHint", "正在录音，再次点击结束") : t("voice.startVoice", "语音输入")}
                >
                  {voiceState === "transcribing" ? <LoaderCircle size={19} className="spin" /> : <Mic size={19} />}
                </button>
                {/* 所有入口都登记可取消的运行标识；没有输入时停止，有输入时提交追加要求。 */}
                {activeTaskRunning && !canSend ? (
                    <button
                      className="send-button stop"
                      onClick={() => {
                        if (!activeSession) return;
                        const runId = runningRunIdsRef.current.get(activeSession.id);
                        if (runId) void window.dyworker?.cancelTask(activeSession.id, runId);
                      }}
                      aria-label={t("composer.stopCurrentTask", "停止当前任务")} /* aria-label="停止当前任务" */
                      title={activeScheduledRun ? t("composer.stopScheduledRunHint", "停止当前计划任务（排队中的消息仍会继续执行）") : t("composer.stopTaskHint", "停止当前任务（排队中的消息仍会继续执行）")}
                    >
                      <Square size={14} fill="currentColor" />
                    </button>
                ) : (
                  <button
                    className="send-button"
                    onClick={() => void sendMessage()}
                    disabled={!canSend}
                    aria-label={editingMessage ? t("composer.resend", "重新发送") : t("composer.send", "发送")}
                    title={activeSleeping ? t("composer.sleepingHint", "任务已挂起，请先点【立即继续】或【取消唤醒】") : t("composer.enterSend", "Enter 发送")} /* activeSleeping ? "任务已挂起，请先点【立即继续】或【取消唤醒】" : "Enter 发送" */
                  >
                    <ArrowUp size={19} />
                  </button>
                )}
              </div>
            </div>
          </div>
          {!atBottom && (
            <button className="jump-bottom" onClick={() => viewportRef.current?.scrollTo({ top: viewportRef.current.scrollHeight, behavior: "smooth" })} aria-label="滚动到底部">
              <ArrowDown size={18} />
            </button>
          )}
        </div>
  );
}
