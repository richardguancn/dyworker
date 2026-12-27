import {
  ArrowUp, ChevronDown, ChevronsDownUp, ChevronsUpDown, Ellipsis, FileDiff, FileSearch, Folders,
  GitCommitHorizontal, RefreshCw, Sparkles, X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n";
import { ContentLoadingState } from "../../AppLoading";
import { useComposerStore } from "../../state/composerStore";
import { useViewStore } from "../../state/viewStore";
import type { FileChange, WorkspaceEntry } from "../../types";
import { ReviewFilesPane } from "./ReviewFilesPane";
import { ReviewMenu } from "./ReviewMenu";
import { ReviewFileDiffSection, ReviewStats } from "./ReviewPanels";
import { readReviewRepositories, repositoryFiles, reviewFileRoot, reviewRoots, reviewTotals, snapshotFiles, type ReviewRepository } from "./reviewModel";
import { useReviewGit } from "./useReviewGit";

type Props = {
  workspacePath: string;
  workspaceEntries: WorkspaceEntry[];
  fallbackChanges: FileChange[];
  latestChanges: FileChange[];
  onOpenFile: (path: string) => void;
  onRefresh: () => Promise<void>;
};

function addReviewComment(quote: string) {
  const { setAnnotationEditor } = useComposerStore.getState();
  const id = crypto.randomUUID();
  const anchor = document.activeElement?.getBoundingClientRect();
  setAnnotationEditor({ id, x: (anchor?.left || window.innerWidth) - 160, y: Math.min(window.innerHeight - 248, (anchor?.bottom || 0) + 6), draft: { id, quote, comment: "" } });
}

export function GitReviewPanel({ workspacePath, workspaceEntries, fallbackChanges, latestChanges, onOpenFile, onRefresh }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [treePreference, setTreePreference] = useState<boolean>();
  const treeVisible = treePreference ?? !compact;
  const [repositories, setRepositories] = useState<ReviewRepository[]>([]);
  const [errorText, setErrorText] = useState("");
  const [loading, setLoading] = useState(Boolean(workspacePath));
  const [revision, setRevision] = useState(0);
  const [scope, setScope] = useState("");
  const [source, setSource] = useState<"selected" | "latest" | "git">(fallbackChanges.length ? "selected" : "git");
  const [base, setBase] = useState("HEAD");
  const [selectedPath, setSelectedPath] = useState("");
  const [filter, setFilter] = useState("");
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(new Set());
  const rootsKey = useMemo(() => JSON.stringify(reviewRoots(workspacePath, workspaceEntries)), [workspacePath, workspaceEntries]);

  useLayoutEffect(() => {
    const node = panel.current!;
    const measure = () => setCompact(node.clientWidth < 492);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!workspacePath) return;
    void onRefresh().catch(() => useViewStore.getState().setError("无法刷新工作区文件"));
  }, [workspacePath, revision, onRefresh]);

  useEffect(() => {
    const read = window.dyworker?.gitReviewOverview;
    if (!read || !workspacePath) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErrorText("");
    void readReviewRepositories(JSON.parse(rootsKey), base, read, () => cancelled).then(({ repositories, failed }) => {
      if (cancelled) return;
      setRepositories(repositories);
      if (failed.length) setErrorText(t("git.readStatusFailed", "读取 Git 状态失败，请点击右上角刷新重试"));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [rootsKey, base, revision, workspacePath]);

  const history = fallbackChanges.length > 0 && fallbackChanges !== latestChanges;
  const snapshot = source !== "git" || (!loading && !repositories.length && fallbackChanges.length > 0);
  const scopes = useMemo(() => {
    const roots = repositories.map(repo => repo.root);
    if (snapshot && workspacePath && !roots.includes(workspacePath)) roots.unshift(workspacePath);
    return roots;
  }, [repositories, workspacePath, snapshot]);
  const previous = useMemo(() => snapshotFiles(source === "latest" ? latestChanges : fallbackChanges), [source, latestChanges, fallbackChanges]);
  const hasOutside = useMemo(() => snapshot && workspacePath && previous.some(file => !reviewFileRoot(file.path, workspacePath, scopes)), [snapshot, workspacePath, previous, scopes]);
  const activeScope = scopes.includes(scope) || (hasOutside && scope === "outside") ? scope : "";
  const activeRepos = repositories.filter(repo => !activeScope || repo.root === activeScope);
  const single = activeRepos.length === 1 ? activeRepos[0] : null;
  const git = useReviewGit(single?.root || "", () => setRevision(value => value + 1));
  const live = useMemo(() => repositoryFiles(repositories), [repositories]);
  const changedFiles = snapshot ? previous : live;
  const files = useMemo(() => {
    if (!activeScope) return changedFiles;
    return changedFiles.filter(file =>
      (file.git?.root || reviewFileRoot(file.path, workspacePath, scopes) || "outside") === activeScope);
  }, [changedFiles, activeScope, workspacePath, scopes]);
  const query = filter.trim().toLowerCase().replace(/\\/g, "/");
  const filteredFiles = useMemo(() => query ? files.filter(file =>
    file.path.toLowerCase().replace(/\\/g, "/").includes(query)) : files, [files, query]);
  const selected = filteredFiles.some(file => file.path === selectedPath) ? selectedPath : filteredFiles[0]?.path || "";
  const totals = useMemo(() => reviewTotals(files), [files]);
  const allCollapsed = filteredFiles.length > 0 && filteredFiles.every(file => collapsedPaths.has(file.path));

  function resetView() {
    git.reset();
    setSelectedPath("");
    setCollapsedPaths(new Set());
    setFilter("");
    if (pane.current) pane.current.scrollTop = 0;
  }

  function chooseScope(next: string) {
    resetView();
    setScope(next);
    setBase("HEAD");
  }

  function chooseSource(next: typeof source, nextBase = "HEAD") {
    resetView();
    if (!activeRepos.length || scope === "outside") setScope("");
    setSource(next);
    setBase(nextBase);
  }

  const scopeItems = [
    { label: "所有仓库", checked: !activeScope, onClick: () => chooseScope("") },
    ...scopes.map(root => ({
      label: repositories.find(repo => repo.root === root)?.prefix || root.split(/[\\/]/).filter(Boolean).pop() || root,
      checked: activeScope === root, onClick: () => chooseScope(root),
    })),
    ...(hasOutside ? [{ label: "工作区外", checked: activeScope === "outside", onClick: () => chooseScope("outside") }] : []),
  ];
  const sourceItems = [
    ...(history ? [{ label: "所选轮次", checked: source === "selected", onClick: () => chooseSource("selected") }] : []),
    ...(latestChanges.length ? [{ label: "上一轮", checked: snapshot && (!history || source === "latest"), onClick: () => chooseSource("latest") }] : []),
    ...(repositories.length || !snapshot ? [{ label: "未提交改动", checked: !snapshot && base === "HEAD", onClick: () => chooseSource("git") }] : []),
    ...(single?.overview.upstream ? [{
      label: single.overview.upstream, checked: !snapshot && base !== "HEAD",
      onClick: () => chooseSource("git", single.overview.upstream),
    }] : []),
  ];

  const toggleCollapse = (path: string) => setCollapsedPaths(current => {
    const next = new Set(current);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return next;
  });
  const toggleAll = () => setCollapsedPaths(current => {
    const next = new Set(current);
    for (const file of filteredFiles) {
      if (allCollapsed) next.delete(file.path);
      else next.add(file.path);
    }
    return next;
  });
  const scrollToFile = (path: string) => {
    setSelectedPath(path);
    if (collapsedPaths.has(path)) toggleCollapse(path);
    if (compact) setTreePreference(false);
    requestAnimationFrame(() => pane.current?.querySelector(`[data-review-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "start" }));
  };
  function followScroll() {
    const node = pane.current;
    if (!node) return;
    const { left, top } = node.getBoundingClientRect();
    const first = document.elementFromPoint(left + 18, top + 6)?.closest<HTMLElement>("[data-review-path]");
    if (first?.dataset.reviewPath && node.scrollTop + node.clientHeight < node.scrollHeight - 1) setSelectedPath(first.dataset.reviewPath);
  }
  const selectFilter = () => {
    setTreePreference(true);
    requestAnimationFrame(() => panel.current?.querySelector<HTMLInputElement>(".review-filter-input")?.select());
  };
  const busy = Boolean(git.busy);
  const showGit = !snapshot && single && !errorText;
  const actions = [
    { label: allCollapsed ? t("git.expandAll", "展开全部差异") : t("git.collapseAll", "折叠全部差异"),
      icon: allCollapsed ? <ChevronsUpDown size={15} /> : <ChevronsDownUp size={15} />, disabled: !filteredFiles.length, onClick: toggleAll },
    { label: t("git.refreshChanges", "刷新改动列表"), icon: <RefreshCw size={15} />, disabled: loading || busy, onClick: () => setRevision(value => value + 1) },
    ...(showGit ? [
      { label: "提交全部改动…", icon: <GitCommitHorizontal size={15} />, disabled: busy || loading, onClick: () => git.setCommitOpen(!git.commitOpen) },
      { label: "推送…", icon: <ArrowUp size={15} />, disabled: busy || loading, onClick: () => void git.run("push") },
    ] : []),
  ];

  return (
    <div ref={panel} className={`review-panel-body git-review${compact ? " compact" : ""}`}>
      <div className="review-header">
        <div className="review-scope">
          {(workspacePath || scopes.length > 0) &&
            <ReviewMenu label="选择仓库" className="review-base-select" items={scopeItems} disabled={busy}>
              <span>{scopeItems.find(item => item.checked)?.label || "所有仓库"}</span><ChevronDown size={12} />
            </ReviewMenu>}
          <ReviewMenu label="选择审阅范围" className="review-base-select" items={sourceItems} disabled={busy}>
            <span>{sourceItems.find(item => item.checked)?.label || "上一轮"}</span><ChevronDown size={12} />
          </ReviewMenu>
          <ReviewStats {...totals} />
        </div>
        <div className="review-tools">
          <ReviewMenu label="更多审阅操作" className="review-icon" items={actions} align="right"><Ellipsis size={16} /></ReviewMenu>
          <button className="review-icon" type="button" title="查找文件" aria-label="查找文件" onClick={selectFilter}><FileSearch size={16} /></button>
        </div>
        <button className="review-icon review-tree-toggle" type="button" title={treeVisible ? "隐藏文件树" : "显示文件树"}
          aria-label="切换文件树" aria-pressed={treeVisible} onClick={() => setTreePreference(!treeVisible)}>
          <Folders size={16} />
        </button>
      </div>
      {showGit && git.commitOpen && (
        <form className="review-commit-box" onSubmit={event => { event.preventDefault(); if (!busy) void git.run("commit"); }}>
          <input autoFocus value={git.commitMessage} onChange={event => git.setCommitMessage(event.target.value)} disabled={busy}
            placeholder={t("git.commitMsgPlaceholder", "提交信息（留空按文件名自动生成）")} aria-label={t("git.commitMsgAria", "提交信息")} />
          <button type="button" className="review-commit-go" onClick={() => void git.run("generate")} disabled={busy} title={t("git.aiGenerateHint", "用当前模型按改动生成提交信息")}>
            <Sparkles size={13} />{git.busy === "generate" ? t("git.generating", "生成中…") : t("git.aiGenerate", "AI 生成")}
          </button>
          <button type="submit" className="review-commit-go" disabled={busy}>{git.busy === "commit" ? t("git.committing", "提交中…") : "提交全部"}</button>
          <button type="button" className="review-icon" aria-label="取消提交" onClick={() => git.setCommitOpen(false)}><X size={14} /></button>
        </form>
      )}
      {(git.error || errorText) && <p className="panel-empty error-text" role="alert">{git.error || errorText}</p>}
      <div className="review-split" onKeyDown={event => {
        if (event.key === "Escape" && !filter && compact && treeVisible) setTreePreference(false);
      }}>
        <div className="review-diff-pane" ref={pane} onScroll={followScroll}>
          {loading && !snapshot ? <ContentLoadingState label={t("git.loadingChanges", "正在读取 Git 改动…")} />
            : !filteredFiles.length ? (
              <div className="browser-empty-state">
                <FileDiff size={38} />
                <strong>{query ? "没有匹配的更改" : t("git.noChanges", "没有待审阅的改动")}</strong>
                {query ? <button type="button" className="review-clear" onClick={() => setFilter("")}>清除筛选</button>
                  : !errorText && <span>{repositories.length ? "修改文件后会出现在这里" : workspacePath ? "当前文件夹没有可审阅的改动" : "选择工作文件夹后可在这里审阅改动"}</span>}
              </div>
            ) : filteredFiles.map(file => (
              <ReviewFileDiffSection key={file.git ? JSON.stringify([file.git.root, file.git.base, revision, file.path]) : file.path}
                file={file} active={file.path === selected} workspacePath={workspacePath}
                collapsed={collapsedPaths.has(file.path)} onToggleCollapse={toggleCollapse} onOpen={onOpenFile} onComment={addReviewComment}
                onAction={!snapshot && base === "HEAD" ? git.run : undefined} busy={busy} />
            ))}
        </div>
        {treeVisible && <ReviewFilesPane files={filteredFiles} filter={filter} onFilterChange={setFilter}
          selectedPath={selected} onSelect={scrollToFile} workspacePath={workspacePath} workspaceEntries={workspaceEntries}
          onOpenFile={entry => onOpenFile(entry.path)} />}
      </div>
    </div>
  );
}
