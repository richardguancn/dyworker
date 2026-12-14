import {
  ChevronRight, Copy, Ellipsis, File, FileText, MessageSquarePlus, RotateCcw, SquareDot, SquareMinus, SquarePlus, Workflow,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { resolveReviewPath } from "../../lib/files";
import { useViewStore } from "../../state/viewStore";
import type { DyworkerBridge, GitReviewFile } from "../../types";
import { ReviewDiffView } from "./ReviewDiffView";
import { ReviewMenu } from "./ReviewMenu";
import type { ReviewFile } from "./reviewModel";

export const reviewStatusLabels: Record<GitReviewFile["status"], string> = { M: "已修改", A: "新增", D: "已删除", U: "未跟踪" };

export function ReviewStats({ added, removed }: { added: number; removed: number }) {
  if (!added && !removed) return null;
  return (
    <span className="review-stats" title={`新增 ${added} 行，删除 ${removed} 行`}>
      {added > 0 && <span className="review-added">+{added.toLocaleString()}</span>}
      {removed > 0 && <span className="review-removed">-{removed.toLocaleString()}</span>}
    </span>
  );
}

const fileTypes: [RegExp, string, string][] = [
  [/\.[cm]?tsx?$/i, "TS", "#2479cc"],
  [/\.[cm]?jsx?$/i, "JS", "#b38200"],
  [/\.jsonc?$/i, "{}", "#bf7d26"],
  [/\.(s?css|less)$/i, "CSS", "#815bd0"],
  [/\.html?$/i, "<>", "#d1543a"],
  [/\.(mdx?|markdown)$/i, "MD", "#13934e"],
  [/\.py$/i, "PY", "#3572a5"],
  [/\.go$/i, "GO", "#009ac4"],
  [/\.rs$/i, "RS", "#b7410e"],
  [/\.java$/i, "JV", "#b07219"],
  [/\.toml$/i, "TOML", "#6d8086"],
  [/\.sh$/i, "SH", "#479524"],
  [/\.svg$/i, "SVG", "#c78016"],
  [/\.(png|jpe?g|gif|webp)$/i, "IMG", "#8a6d3b"],
];

export function FileTypeIcon({ path, size = 15 }: { path: string; size?: number }) {
  if (/\.ya?ml$/i.test(path)) return <Workflow size={size + 1} className="review-workflow" aria-hidden="true" />;
  const match = fileTypes.find(([pattern]) => pattern.test(path));
  if (!match) return <File size={size} className="file-type-icon-fallback" aria-hidden="true" />;
  const [, label, color] = match;
  return (
    <span className="file-type-icon" style={{ color, width: size + 1, height: size, fontSize: label.length < 3 ? 8.5 : 6.5 }} aria-hidden="true">
      {label}
    </span>
  );
}

export function ReviewStatusIcon({ status }: { status: GitReviewFile["status"] }) {
  const Icon = status === "M" ? SquareDot : status === "D" ? SquareMinus : SquarePlus;
  return <Icon size={16} className={`review-status-icon status-${status.toLowerCase()}`} aria-label={reviewStatusLabels[status]} />;
}

type DiffResult = Awaited<ReturnType<DyworkerBridge["gitFileDiff"]>>;

// 仅为即将进入视口的文件读取对比，已打开过的文件折叠后保留结果。
function useFileDiff(file: ReviewFile, collapsed: boolean) {
  const section = useRef<HTMLElement>(null);
  const [result, setResult] = useState<DiffResult>();
  const git = file.git;
  useEffect(() => {
    if (!window.dyworker?.gitFileDiff || collapsed || !git || !section.current || result || file.binary) return;
    let cancelled = false;
    const readDiff = window.dyworker.gitFileDiff;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void readDiff({
        workspacePath: git.root, base: git.base, path: git.path, untracked: file.status === "U",
      }).then(response => { if (!cancelled) setResult(response); })
        .catch(() => { if (!cancelled) setResult({ ok: false }); });
    }, { root: section.current.parentElement, rootMargin: "250px 0px" });
    observer.observe(section.current);
    return () => { cancelled = true; observer.disconnect(); };
  }, [git, result, file.status, file.binary, collapsed]);
  return { section, result };
}

async function copyPath(path: string) {
  const { setNotice, setError } = useViewStore.getState();
  try {
    if (window.dyworker?.writeClipboardText) {
      if (!(await window.dyworker.writeClipboardText(path)).ok) throw new Error();
    } else await navigator.clipboard.writeText(path);
    setNotice("已复制文件路径");
  } catch {
    setError("无法复制文件路径");
  }
}

export function ReviewFileDiffSection({ workspacePath, file, active, collapsed, onToggleCollapse, onOpen, onComment, onAction, busy }: {
  workspacePath: string;
  file: ReviewFile;
  active: boolean;
  collapsed: boolean;
  onToggleCollapse: (path: string) => void;
  onOpen: (path: string) => void;
  onComment: (quote: string) => void;
  onAction?: (kind: "stage" | "discard", file: ReviewFile) => void;
  busy: boolean;
}) {
  const { section, result } = useFileDiff(file, collapsed);
  const { path } = file;
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  const target = resolveReviewPath(path, workspacePath);
  const diff = file.git ? result?.diff : file.diff;
  const unavailable = file.binary || result?.binary ? "二进制文件无法展示对比。"
    : !file.git ? "这轮只记录了增删行数，没有保存逐行内容。"
    : !result ? "正在生成对比…"
    : !result.ok ? "无法读取对比，请刷新后重试。" : "没有可展示的文本差异。";
  const items = [
    { label: "打开文件", icon: <FileText size={15} />, disabled: !target || file.status === "D", onClick: () => onOpen(target) },
    { label: "复制路径", icon: <Copy size={15} />, onClick: () => void copyPath(path) },
    ...(onAction ? [
      { label: "暂存文件", icon: <SquarePlus size={15} />, disabled: busy, onClick: () => onAction("stage", file) },
      { label: "放弃改动…", icon: <RotateCcw size={15} />, disabled: busy, danger: true, onClick: () => onAction("discard", file) },
    ] : []),
  ];
  return (
    <section ref={section} className={`review-file-section${active ? " active" : ""}${collapsed ? " collapsed" : ""}`} data-review-path={path}>
      <div className="review-diff-filebar-wrap">
        <button className="review-diff-filebar" type="button" title={`${path}（${collapsed ? "展开差异" : "折叠差异"}）`}
          aria-expanded={!collapsed} onClick={() => onToggleCollapse(path)}>
          {collapsed ? <ChevronRight size={15} /> : <FileTypeIcon path={path} />}
          <span className="review-diff-filepath">
            {separator > 0 && <span className="review-path-dir"><bdi dir="ltr">{path.slice(0, separator)}</bdi></span>}
            <span className="review-path-name">{path.slice(separator)}</span>
          </span>
          <ReviewStats {...file} />
        </button>
        <div className="review-file-actions">
          <button type="button" className="review-icon" title="添加文件评论" aria-label={`评论 ${path}`} onClick={() => onComment(path)}>
            <MessageSquarePlus size={15} />
          </button>
          <ReviewMenu label={`${path} 的更多操作`} items={items} className="review-icon" align="right"><Ellipsis size={16} /></ReviewMenu>
        </div>
      </div>
      {!collapsed && (diff ? (
        <>
          <ReviewDiffView path={path} diff={diff} onComment={(line, side, text) =>
            onComment(`${path}（${side === "old" ? "原文件" : "修改后"}第 ${line} 行）\n${text.slice(0, 1500)}`)} />
          {result?.truncated && <p className="panel-empty">对比内容过大，仅显示前 400 KB。</p>}
        </>
      ) : <p className="panel-empty">{unavailable}</p>)}
    </section>
  );
}
