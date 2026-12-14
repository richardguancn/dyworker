import { ChevronDown, ChevronRight, Search, X } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "../../i18n";
import { buildReviewTree, filterWorkspaceEntries, resolveReviewPath, takeWorkspaceEntries, type ReviewTreeDir } from "../../lib/files";
import type { GitReviewFile, WorkspaceEntry } from "../../types";
import { FileTypeIcon, ReviewStats, ReviewStatusIcon, reviewStatusLabels } from "./ReviewPanels";

type ReviewFilesPaneProps = {
  files: GitReviewFile[];
  filter: string;
  onFilterChange: (value: string) => void;
  selectedPath: string;
  onSelect: (path: string) => void;
  workspacePath: string;
  workspaceEntries: WorkspaceEntry[];
  onOpenFile: (entry: WorkspaceEntry) => void;
};

// 分组和目录都只在展开时创建子行，避免在大工作区里递归渲染所有文件。
function TreeBranch({ name, depth, startOpen, children }: {
  name: string;
  depth?: number;
  startOpen: boolean;
  children: () => ReactNode;
}) {
  const [expanded, setExpanded] = useState(startOpen);
  const isGroup = depth === undefined;
  return (
    <div className={isGroup ? "review-tree-section" : "review-tree-dir"}>
      <button
        type="button"
        className={isGroup ? "review-tree-row review-tree-heading" : "review-tree-row dir"}
        style={isGroup ? undefined : { paddingLeft: 14 + Math.min(depth, 6) * 9 }}
        aria-expanded={expanded}
        title={name}
        onClick={() => setExpanded(!expanded)}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            setExpanded(event.key === "ArrowRight");
          }
        }}
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span className="review-tree-name">{name}</span>
      </button>
      {expanded && <div className={isGroup ? "review-tree" : "review-tree-children"}>{children()}</div>}
    </div>
  );
}

function FileRow({ path, depth, file, active, onClick }: {
  path: string;
  depth: number;
  file?: GitReviewFile;
  active: boolean;
  onClick: () => void;
}) {
  const name = path.split(/[\\/]/).pop() || path;
  return (
    <button
      type="button"
      className={`review-tree-row file${file ? " changed" : ""}${active ? " active" : ""}`}
      style={{ paddingLeft: 16 + Math.min(depth, 6) * 9 }}
      aria-current={active || undefined}
      title={file ? `${path}（${reviewStatusLabels[file.status]}）` : path}
      onClick={onClick}
    >
      <FileTypeIcon path={path} size={14} />
      <span className="review-tree-name">{name}</span>
      {file && <>
        <ReviewStats added={file.added} removed={file.removed} />
        <ReviewStatusIcon status={file.status} />
      </>}
    </button>
  );
}

const SEARCH_BATCH_SIZE = 120;

function AllFiles({ entries, query, byPath, workspacePath, selectedPath, onSelect, onOpenFile }: {
  entries: WorkspaceEntry[];
  query: string;
  byPath: Map<string, GitReviewFile>;
} & Pick<ReviewFilesPaneProps, "workspacePath" | "selectedPath" | "onSelect" | "onOpenFile">) {
  const [limit, setLimit] = useState(SEARCH_BATCH_SIZE);
  const matches = useMemo(() => filterWorkspaceEntries(entries, query, true), [entries, query]);
  const visible = useMemo(() => query ? takeWorkspaceEntries(matches, limit) : { entries: matches, hasMore: false }, [matches, query, limit]);
  const rows = (items: WorkspaceEntry[], depth: number): ReactNode => items.map((entry) => {
    if (entry.kind === "directory") {
      return (
        <TreeBranch key={entry.path} name={entry.name} depth={depth} startOpen={Boolean(query)}>
          {() => entry.children?.length ? rows(entry.children, depth + 1)
            : !visible.hasMore && <p className="review-tree-empty">空文件夹</p>}
        </TreeBranch>
      );
    }
    const file = byPath.get(pathKey(entry.path, workspacePath));
    return <FileRow key={entry.path} path={entry.path} depth={depth} file={file} active={file?.path === selectedPath}
      onClick={() => file ? onSelect(file.path) : onOpenFile(entry)} />;
  });
  return <>
    {!matches.length && <p className="review-tree-empty">{query ? "没有匹配的文件" : "暂无文件"}</p>}
    {rows(visible.entries, 0)}
    {visible.hasMore && <button type="button" className="review-tree-row review-tree-more" onClick={() => setLimit(limit + SEARCH_BATCH_SIZE)}>显示更多</button>}
  </>;
}

function pathKey(path: string, workspacePath: string) {
  const absolute = resolveReviewPath(path, workspacePath).replace(/\\/g, "/").replace(/\/\.\//g, "/");
  return /^(?:[a-z]:\/|\/\/)/i.test(absolute) ? absolute.toLowerCase() : absolute;
}

export function ReviewFilesPane({
  files, filter, onFilterChange, selectedPath, onSelect, workspacePath, workspaceEntries, onOpenFile,
}: ReviewFilesPaneProps) {
  const input = useRef<HTMLInputElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const query = filter.trim();
  const workspaceQuery = useDeferredValue(query);
  const tree = useMemo(() => buildReviewTree(files, workspacePath), [files, workspacePath]);
  const byPath = useMemo(() => new Map(files.map((file) => [pathKey(file.path, workspacePath), file])), [files, workspacePath]);
  useEffect(() => {
    container.current?.querySelector(".review-tree-section:first-child .file.active")?.scrollIntoView({ block: "nearest" });
  }, [selectedPath, query]);

  const changedRows = (dir: ReviewTreeDir, depth: number): ReactNode => <>
    {dir.dirs.map((child) => (
      <TreeBranch key={child.path} name={child.name} depth={depth} startOpen>
        {() => changedRows(child, depth + 1)}
      </TreeBranch>
    ))}
    {dir.files.map((file) => (
      <FileRow key={file.path} path={file.path} depth={depth} file={file} active={file.path === selectedPath} onClick={() => onSelect(file.path)} />
    ))}
  </>;

  return (
    <div className="review-files-pane">
      <div className="review-file-filter">
        <Search size={15} />
        <input
          ref={input}
          className="review-filter-input"
          value={filter}
          placeholder={t("git.filterPlaceholder", "筛选文件…")}
          aria-label={t("git.filterAria", "筛选文件")}
          onChange={(event) => onFilterChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape" && filter) {
              event.stopPropagation();
              onFilterChange("");
            } else if (event.key === "Enter") {
              if (files.length) onSelect(files[0].path);
              else if (query && query === workspaceQuery) container.current?.querySelector<HTMLButtonElement>(".file")?.click();
            }
          }}
        />
        {filter && (
          <button type="button" aria-label={t("git.clearFilter", "清除筛选")} title={t("git.clearFilter", "清除筛选")}
            onClick={() => { onFilterChange(""); input.current?.focus(); }}>
            <X size={13} />
          </button>
        )}
      </div>
      <div className="review-tree-groups" ref={container} onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".review-tree-row"));
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        event.preventDefault();
        buttons[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
      }}>
        <TreeBranch name="已更改的文件" key={`changed:${query}`} startOpen>
          {() => files.length ? changedRows(tree, 0) : <p className="review-tree-empty">{query ? "没有匹配的文件" : "暂无更改"}</p>}
        </TreeBranch>
        {workspacePath && (
          <TreeBranch name="所有文件" key={`all:${workspaceQuery}`} startOpen>
            {() => <AllFiles entries={workspaceEntries} workspacePath={workspacePath} query={workspaceQuery}
              byPath={byPath} selectedPath={selectedPath} onSelect={onSelect} onOpenFile={onOpenFile} />}
          </TreeBranch>
        )}
      </div>
    </div>
  );
}
