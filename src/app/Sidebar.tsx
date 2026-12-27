// 任务侧栏：从 App.tsx 抽出的 <aside className="sidebar"> 整段与其中的会话项渲染闭包。
// 机械搬运，不改类名/文案/aria；App 内部逻辑（selectSession、createTask 等）仍留在 App.tsx，
// 这里只通过 props 接收状态与回调。
import { Bell, Bot, ChevronDown, ChevronRight, Download, Folder, FolderOpen, LayoutGrid, Moon, MoreHorizontal, Package, Pin, Radio, Search, SquarePen, X } from "lucide-react";
import { useMemo, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { AppLoadingIcon } from "../AppLoading";
import { AppLogo } from "../AppLogo";
import { PluginGlyph, resolvePluginVisual } from "../lib/pluginIcons";
import { PluginSlotView } from "../PluginSlotView";
import { nextWorkspaceVisibleCount, resolveWorkspaceVisibleCount } from "../lib/pagination";
import { WORKSPACE_SESSION_LIMIT, displayWorkspace } from "../lib/text";
import { useLanShareStore } from "../state/lanShareStore";
import { useLayoutStore } from "../state/layoutStore";
import { useSettingsStore } from "../state/settingsStore";
import { t } from "../i18n";
import type { InboxItem, PendingWakeRecord, SessionRecord } from "../types";

type WorkspaceSessionGroups = {
  workspaces: Array<{ path: string; sessions: SessionRecord[]; pinned: boolean }>;
  recent: SessionRecord[];
};

export interface SidebarProps {
  desktopToolbarLayout: boolean;
  newTaskButton: ReactNode;
  platform: string;
  inboxOpen: boolean;
  setInboxOpen: Dispatch<SetStateAction<boolean>>;
  setInboxItems: Dispatch<SetStateAction<InboxItem[]>>;
  inboxPendingCount: number;
  systemMessagesUnread: number;
  query: string;
  setQuery: Dispatch<SetStateAction<string>>;
  workspaceGroupOpen: Record<string, boolean>;
  setWorkspaceGroupOpen: Dispatch<SetStateAction<Record<string, boolean>>>;
  workspaceSessionGroups: WorkspaceSessionGroups;
  workspacePath: string;
  activeId: string;
  workspaceSessionVisibleCounts: Record<string, number>;
  setWorkspaceSessionVisibleCounts: Dispatch<SetStateAction<Record<string, number>>>;
  workspaceMenuPath: string | null;
  setWorkspaceMenuPath: Dispatch<SetStateAction<string | null>>;
  sessionMenuId: string | null;
  setSessionMenuId: Dispatch<SetStateAction<string | null>>;
  renamingId: string | null;
  setRenamingId: Dispatch<SetStateAction<string | null>>;
  pluginsPageOpen: boolean;
  botTeamPageOpen: boolean;
  setBotTeamPageOpen: Dispatch<SetStateAction<boolean>>;
  setPluginsPageOpen: Dispatch<SetStateAction<boolean>>;
  botTeamAvailable: boolean;
  pluginWorkspacePages: Array<{ pluginId: string; key: string; label: string; icon?: string; iconColor?: string }>;
  activeWorkspacePage: { pluginId: string; key: string; label: string; icon?: string; iconColor?: string } | null;
  setActiveWorkspacePage: Dispatch<SetStateAction<{ pluginId: string; key: string; label: string; icon?: string; iconColor?: string } | null>>;
  setRightPanelOpen: Dispatch<SetStateAction<boolean>>;
  setConversationView: Dispatch<SetStateAction<string>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setConversationSearchOpen: Dispatch<SetStateAction<boolean>>;
  setTerminalOpen: Dispatch<SetStateAction<boolean>>;
  recentExpanded: boolean;
  showArchived: boolean;
  setShowArchived: Dispatch<SetStateAction<boolean>>;
  sessions: SessionRecord[];
  runningSessionIds: Set<string>;
  sleepingSessions: Record<string, PendingWakeRecord>;
  skillSummarySessionId: string | null;
  fileManagerLabel: string;
  selectSession: (session: SessionRecord) => void;
  createTask: (targetWorkspacePath?: string) => void;
  renameSession: (id: string, title: string) => void;
  togglePin: (id: string) => void;
  archiveSession: (id: string) => void;
  unarchiveSession: (id: string) => void;
  deleteSession: (id: string) => void;
  exportSessionMarkdown: (session: SessionRecord) => void;
  /** 导出任务迁移包（.dyworker）：可导入到另一台电脑的 DYWorker */
  exportSessionPackage: (session: SessionRecord) => Promise<void>;
  /** 导出项目迁移包：该工作目录下全部任务 + 项目置顶状态 */
  exportProjectPackage: (workspacePath: string) => Promise<void>;
  /** 从迁移包导入任务或项目 */
  importSessionPackage: () => Promise<void>;
  summarizeSessionToSkill: (session: SessionRecord) => Promise<void>;
  toggleWorkspacePin: (targetWorkspacePath: string) => void;
  openWorkspaceInFileManager: (targetWorkspacePath: string) => Promise<void>;
  sessionPendingInboxCount: (sessionId: string) => number;
}

function RunningIndicator() {
  return <AppLoadingIcon className="session-running-icon" size={18} label="任务正在进行" />;
}

export function Sidebar(props: SidebarProps) {
  const {
    desktopToolbarLayout, newTaskButton, platform,
    inboxOpen, setInboxOpen, setInboxItems, inboxPendingCount, systemMessagesUnread,
    query, setQuery,
    workspaceGroupOpen, setWorkspaceGroupOpen, workspaceSessionGroups, workspacePath,
    activeId, workspaceSessionVisibleCounts, setWorkspaceSessionVisibleCounts,
    workspaceMenuPath, setWorkspaceMenuPath, sessionMenuId, setSessionMenuId,
    renamingId, setRenamingId,
    pluginsPageOpen, botTeamPageOpen, setBotTeamPageOpen, setPluginsPageOpen,
    botTeamAvailable, pluginWorkspacePages, activeWorkspacePage, setActiveWorkspacePage,
    setRightPanelOpen, setConversationView,
    setSettingsOpen, setConversationSearchOpen, setTerminalOpen,
    recentExpanded, showArchived, setShowArchived, sessions,
    runningSessionIds, sleepingSessions, skillSummarySessionId, fileManagerLabel,
    selectSession, createTask, renameSession, togglePin, archiveSession, unarchiveSession,
    deleteSession, exportSessionMarkdown, exportSessionPackage, exportProjectPackage, importSessionPackage,
    summarizeSessionToSkill, toggleWorkspacePin,
    openWorkspaceInFileManager, sessionPendingInboxCount,
  } = props;

  const pluginCustomizations = useSettingsStore((s) => s.settings.pluginCustomizations);
  const pluginBundleVisuals = useLayoutStore((s) => s.pluginBundleVisuals);

  const resetWorkspaceVisibleCount = (targetPath: string) => {
    setWorkspaceSessionVisibleCounts((current) => {
      if (!(targetPath in current)) return current;
      const next = { ...current };
      delete next[targetPath];
      return next;
    });
  };

  const selectedId = pluginsPageOpen || botTeamPageOpen || activeWorkspacePage ? null : activeId;
  // 收起时仍统计整个项目，包括搜索结果和当前分页之外的任务。
  const runningWorkspaces = useMemo(() => {
    const paths = new Set<string>();
    if (!runningSessionIds.size) return paths;
    for (const session of sessions) {
      if (session.workspacePath && runningSessionIds.has(session.id)) {
        paths.add(session.workspacePath.trim());
      }
    }
    return paths;
  }, [sessions, runningSessionIds]);

  const renderSessionItem = (session: SessionRecord) => {
    const selected = session.id === selectedId;
    const running = runningSessionIds.has(session.id);
    return (
    <div className={`session-item-wrap ${selected ? "active" : ""} ${session.pinned ? "pinned" : ""} ${session.archived ? "archived" : ""}`} key={session.id} data-menu-root>
      {renamingId === session.id ? (
        <input
          className="session-rename-input"
          autoFocus
          defaultValue={session.title}
          onKeyDown={(event) => {
            if (event.key === "Enter") renameSession(session.id, event.currentTarget.value);
            if (event.key === "Escape") setRenamingId(null);
          }}
          onBlur={(event) => renameSession(session.id, event.target.value)}
        />
      ) : (
        <button className={`session-item ${selected ? "active" : ""}`} onClick={() => selectSession(session)} title={session.title}>
          {session.pinned && <Pin size={12} className="pin-icon" />}
          {session.channel && (
            <span className={`session-channel-badge ${session.channel}`}>{session.channel === "qq" ? "QQ" : session.channel === "feishu" ? "飞书" : "微信"}</span>
          )}
          <span className="session-title">{session.title}</span>
          {session.unread && <span className="session-unread-dot" role="status" aria-label="有新的完成结果" title="有新的完成结果" />}
          {sessionPendingInboxCount(session.id) > 0 && (
            <span className="session-pending-dot" role="status" aria-label="有待审批事项" title="该任务有待确认的审批或提问" />
          )}
          {/* 挂起等待唤醒：列表里给出可见标记，否则用户不知道这个会话为什么发不出消息 */}
          {!running && sleepingSessions[session.id] && (
            <Moon
              className="session-sleeping-icon"
              size={14}
              aria-label="任务已挂起，等待自动唤醒"
            />
          )}
        </button>
      )}
      <button
        className="icon-button subtle tiny session-menu-button"
        aria-label="任务操作"
        aria-expanded={sessionMenuId === session.id}
        onClick={(event) => {
          event.stopPropagation();
          setWorkspaceMenuPath(null);
          setSessionMenuId(sessionMenuId === session.id ? null : session.id);
        }}
      >
        <MoreHorizontal size={14} />
      </button>
      {running && <RunningIndicator />}
      {sessionMenuId === session.id && (
        <div className="session-menu" role="menu">
          <button role="menuitem" onClick={() => { setSessionMenuId(null); setRenamingId(session.id); }}>重命名</button>
          <button role="menuitem" onClick={() => { setSessionMenuId(null); togglePin(session.id); }}>
            {session.pinned ? "取消置顶" : "置顶"}
          </button>
          {session.archived ? (
            <button role="menuitem" onClick={() => unarchiveSession(session.id)}>取消归档</button>
          ) : (
            <button role="menuitem" onClick={() => { setSessionMenuId(null); archiveSession(session.id); }}>归档</button>
          )}
          <button role="menuitem" onClick={() => { setSessionMenuId(null); exportSessionMarkdown(session); }}>导出为 Markdown</button>
          <button role="menuitem" onClick={() => { setSessionMenuId(null); void exportSessionPackage(session); }}>导出任务文件…</button>
          <button role="menuitem" onClick={() => {
            setSessionMenuId(null);
            useLanShareStore.getState().openLanShareSend({
              kind: "session",
              sessionId: session.id,
              title: session.title || "未命名任务",
            });
          }}>局域网分享…</button>
          <button
            role="menuitem"
            disabled={skillSummarySessionId === session.id}
            onClick={() => { setSessionMenuId(null); void summarizeSessionToSkill(session); }}
          >总结为工作模板</button>
          <button role="menuitem" className="danger" onClick={() => deleteSession(session.id)}>删除</button>
        </div>
      )}
    </div>
    );
  };

  return (
      <aside className="sidebar" aria-label="任务侧栏">
        <div className="native-controls-space" />
        <div className={desktopToolbarLayout ? "sidebar-primary-row" : "sidebar-brand-row"}>
          {desktopToolbarLayout ? newTaskButton : <span className="brand-button" aria-label="DYWorker">
            {platform !== "darwin" && <AppLogo />}
            <span>DYWorker</span>
          </span>}
          <div className="sidebar-brand-actions">
            <button
              className={`icon-button subtle inbox-button ${inboxOpen ? "active" : ""}`}
              aria-label="收件箱"
              title="收件箱：任务待办的审批与提问、系统消息（公告/版本提醒/维护通知）"
              onClick={() => {
                setInboxOpen(true);
                // 打开时重新拉取：主进程会顺带把孤儿 pending 条目判为失效，过期卡片不再滞留待处理区
                void window.dyworker?.listInbox?.().then(setInboxItems);
              }}
            >
              <Bell size={17} />
              {(inboxPendingCount > 0 || systemMessagesUnread > 0) && (
                <span className="inbox-badge">
                  {(inboxPendingCount + systemMessagesUnread) > 9 ? "9+" : (inboxPendingCount + systemMessagesUnread)}
                </span>
              )}
            </button>

            <button className="icon-button subtle" aria-label="搜索任务" onClick={() => setQuery((value) => value ? "" : " ")}>
              <Search size={18} />
            </button>

          </div>
        </div>

        {!desktopToolbarLayout && newTaskButton}

        {query !== "" && (
          <div className="sidebar-search-wrap">
            <Search size={15} />
            <input autoFocus value={query.trimStart()} onChange={(event) => setQuery(event.target.value)} placeholder={t("sidebar.searchTasks", "搜索任务")} />
            <button className="bare-button" onClick={() => setQuery("")} aria-label={t("sidebar.closeSearch", "关闭搜索")}><X size={14} /></button>
          </div>
        )}

        <div className="sidebar-scroll">
          <section className="sidebar-section workspace-session-section">
            <div className="recent-section-toggle-row">
              <button className="recent-section-toggle" aria-expanded={workspaceGroupOpen.__projects__ !== false}
                onClick={() => {
                  const nextOpen = workspaceGroupOpen.__projects__ === false;
                  setWorkspaceGroupOpen((current) => ({ ...current, __projects__: nextOpen }));
                  if (!nextOpen) setWorkspaceSessionVisibleCounts({});
                }}>
                <span>{t("sidebar.projects", "工作区")}</span>{workspaceGroupOpen.__projects__ === false ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              </button>
              <button
                className="icon-button subtle tiny"
                aria-label={t("sidebar.importPackage", "导入任务或项目")} /* aria-label="导入任务或项目" */
                title={t("sidebar.importPackageDesc", "导入任务或项目（支持 .dyworker 迁移包及 DeepSeek 导出 .zip / conversations.json）")}
                onClick={() => void importSessionPackage()}
              >
                <Download size={14} />
              </button>
            </div>
            {workspaceGroupOpen.__projects__ !== false && <div className="workspace-session-list">
                {workspaceSessionGroups.workspaces.map((group) => {
                  const expanded = workspaceGroupOpen[group.path] ?? group.path === workspacePath;
                  const selected = !expanded && group.sessions.some((session) => session.id === selectedId);
                  const running = !expanded && runningWorkspaces.has(group.path);
                  const isSearching = query.trim() !== "";
                  const totalSessions = group.sessions.length;
                  const visibleCount = resolveWorkspaceVisibleCount(
                    totalSessions,
                    workspaceSessionVisibleCounts[group.path],
                    isSearching,
                    WORKSPACE_SESSION_LIMIT,
                  );
                  const visibleGroupSessions = group.sessions.slice(0, visibleCount);
                  const remainingSessions = totalSessions - visibleCount;
                  const showPagination = totalSessions > WORKSPACE_SESSION_LIMIT && !isSearching;
                  return (
                    <div className={`workspace-session-group ${expanded ? "expanded" : ""} ${group.pinned ? "pinned" : ""}`} key={group.path} data-menu-root>
                      <div className={`workspace-session-row ${selected ? "active" : ""}`}>
                        <button
                          className="workspace-session-heading"
                          onClick={() => {
                            const nextExpanded = !expanded;
                            setWorkspaceGroupOpen((current) => ({ ...current, [group.path]: nextExpanded }));
                            if (!nextExpanded) resetWorkspaceVisibleCount(group.path);
                          }}
                          aria-expanded={expanded}
                          title={group.path}
                        >
                          {expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
                          <span>{displayWorkspace(group.path)}</span>
                          {group.pinned && <Pin size={12} className="workspace-pin-indicator" aria-label="已置顶" />}
                        </button>
                        <div className="workspace-session-actions">
                          <button
                            className="icon-button subtle tiny"
                            aria-label={`${displayWorkspace(group.path)} 更多操作`}
                            title="更多操作"
                            aria-expanded={workspaceMenuPath === group.path}
                            onClick={() => {
                              setSessionMenuId(null);
                              setWorkspaceMenuPath((current) => current === group.path ? null : group.path);
                            }}
                          >
                            <MoreHorizontal size={15} />
                          </button>
                          <button
                            className="icon-button subtle tiny"
                            aria-label={`在 ${displayWorkspace(group.path)} 中新建对话`}
                            title="新建对话"
                            onClick={() => createTask(group.path)}
                          >
                            <SquarePen size={15} />
                          </button>
                        </div>
                        {running && <RunningIndicator />}
                      </div>
                      {workspaceMenuPath === group.path && (
                        <div className="session-menu workspace-menu" role="menu">
                          <button role="menuitem" onClick={() => toggleWorkspacePin(group.path)}>
                            <Pin size={15} />
                            <span>{group.pinned ? "取消置顶项目" : "置顶项目"}</span>
                          </button>
                          <button role="menuitem" onClick={() => void openWorkspaceInFileManager(group.path)}>
                            <FolderOpen size={15} />
                            <span>{fileManagerLabel}</span>
                          </button>
                          <button role="menuitem" onClick={() => { setWorkspaceMenuPath(null); void exportProjectPackage(group.path); }}>
                            <Package size={15} />
                            <span>导出项目文件…</span>
                          </button>
                          <button role="menuitem" onClick={() => {
                            setWorkspaceMenuPath(null);
                            useLanShareStore.getState().openLanShareSend({
                              kind: "project",
                              workspacePath: group.path,
                              title: displayWorkspace(group.path),
                              subtitle: `${group.sessions.length} 个任务`,
                            });
                          }}>
                            <Radio size={15} />
                            <span>局域网分享项目…</span>
                          </button>
                          <button role="menuitem" onClick={() => { setWorkspaceMenuPath(null); void importSessionPackage(); }}>
                            <Download size={15} />
                            <span>导入任务或项目…</span>
                          </button>
                        </div>
                      )}
                      {expanded && (
                        <div className="session-list workspace-session-items">
                          {visibleGroupSessions.map(renderSessionItem)}
                          {showPagination && (
                            <div className="workspace-sessions-actions">
                              {remainingSessions > 0 ? (
                                <>
                                  <button
                                    type="button"
                                    className="workspace-sessions-toggle"
                                    onClick={() => {
                                      setWorkspaceSessionVisibleCounts((current) => ({
                                        ...current,
                                        [group.path]: nextWorkspaceVisibleCount(totalSessions, visibleCount, WORKSPACE_SESSION_LIMIT),
                                      }));
                                    }}
                                  >
                                    {`展开更多（还有 ${remainingSessions} 条）`}
                                  </button>
                                  {visibleCount > WORKSPACE_SESSION_LIMIT && (
                                    <button
                                      type="button"
                                      className="workspace-sessions-collapse"
                                      onClick={() => resetWorkspaceVisibleCount(group.path)}
                                    >
                                      收起
                                    </button>
                                  )}
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className="workspace-sessions-toggle"
                                  onClick={() => resetWorkspaceVisibleCount(group.path)}
                                >
                                  收起显示
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>}
            </section>

          {botTeamAvailable && <section className="sidebar-section bot-team-section">
            <button className={`recent-section-toggle bot-team-entry ${botTeamPageOpen ? "active" : ""}`}
              aria-label={t("sidebar.botTeam", "团队助手")} aria-current={botTeamPageOpen ? "page" : undefined}
              onClick={() => { setActiveWorkspacePage(null); setBotTeamPageOpen(true); setRightPanelOpen(false); setPluginsPageOpen(false); setConversationView("chat"); setSettingsOpen(false); setConversationSearchOpen(false); setTerminalOpen(false); }}>
              <Bot size={16} /><span>{t("sidebar.botTeam", "团队助手")}</span><ChevronRight size={13} />
            </button>
          </section>}

          {pluginWorkspacePages.length > 0 && <section className="sidebar-section bot-team-section" aria-label="扩展页面">
            {pluginWorkspacePages.map((page) => {
              const active = Boolean(activeWorkspacePage && activeWorkspacePage.pluginId === page.pluginId && activeWorkspacePage.key === page.key && !botTeamPageOpen);
              const singlePageOfPlugin = pluginWorkspacePages.filter((item) => item.pluginId === page.pluginId).length === 1;
              const bundleVisual = pluginBundleVisuals[page.pluginId];
              const visual = resolvePluginVisual([page.pluginId, `${page.pluginId}:${page.key}`], pluginCustomizations, {
                displayName: bundleVisual?.displayName || page.label,
                author: bundleVisual?.author || "",
                icon: bundleVisual?.icon || page.icon,
                iconColor: bundleVisual?.iconColor || page.iconColor,
              });
              const displayLabel = singlePageOfPlugin && visual.displayName ? visual.displayName : page.label;
              return (
                <button
                  key={`${page.pluginId}:${page.key}`}
                  className={`recent-section-toggle bot-team-entry ${active ? "active" : ""}`}
                  aria-label={displayLabel}
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    setActiveWorkspacePage(page);
                    setBotTeamPageOpen(false);
                    setRightPanelOpen(false);
                    setPluginsPageOpen(false);
                    setConversationView("chat");
                    setSettingsOpen(false);
                    setConversationSearchOpen(false);
                    setTerminalOpen(false);
                  }}
                >
                  <PluginGlyph iconId={visual.iconId} color={visual.iconColor} size={16} fallback="workspace-page" />
                  <span>{displayLabel}</span>
                  <ChevronRight size={13} />
                </button>
              );
            })}
          </section>}

          <section className="sidebar-section recent-section">
            <button
              className="recent-section-toggle"
              onClick={() => setWorkspaceGroupOpen((current) => ({ ...current, __recent__: !recentExpanded }))}
              aria-expanded={recentExpanded}
            >
              <span>{t("sidebar.recent", "最近记录")}</span>
              {recentExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            {recentExpanded && workspaceSessionGroups.recent.length ? (
              <div className="session-list">{workspaceSessionGroups.recent.map(renderSessionItem)}</div>
            ) : null}
            {sessions.some((session) => session.archived) && (
              <button className="archived-toggle" onClick={() => setShowArchived((value) => !value)}>
                {showArchived ? t("sidebar.hideArchived", "隐藏归档任务") : `${t("sidebar.showArchived", "查看归档")}（${sessions.filter((session) => session.archived).length}）`}
              </button>
            )}
          </section>
        </div>

        <div className="sidebar-plugin-actions"><PluginSlotView slot="sidebar.footer.action" wide hideEmpty /></div>
      </aside>
  );
}
