import { MessageSquarePlus } from "lucide-react";
import { memo, useMemo, useState, type KeyboardEvent } from "react";
import { highlightCode } from "../../codeHighlight";
import { fileExtension, parseReviewDiff, type ReviewDiffRow } from "../../lib/files";

const PAGE_SIZE = 400;
const MAX_HIGHLIGHT_LENGTH = 1200;

// 将相邻的删除和新增逐行配对，标出两端相同内容之间的变化。
// 按 Unicode 码点比较，避免拆开表情等占两个 UTF-16 单元的字符。
function replacementSpans(rows: ReviewDiffRow[]) {
  const spans = new Map<number, [string, string, string]>();
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].type !== "del") continue;
    let removed = i;
    while (rows[i]?.type === "del") i++;
    for (let added = i; removed < i && rows[added]?.type === "add"; removed++, added++) {
      const before = rows[removed];
      const after = rows[added];
      if (before.type !== "del" || after.type !== "add") break;
      if (Math.max(before.text.length, after.text.length) > MAX_HIGHLIGHT_LENGTH) continue;
      const a = Array.from(before.text);
      const b = Array.from(after.text);
      const limit = Math.min(a.length, b.length);
      let start = 0;
      let end = 0;
      while (start < limit && a[start] === b[start]) start++;
      while (end < limit - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
      const prefix = a.slice(0, start).join("");
      const suffix = a.slice(a.length - end).join("");
      if (a.length > start + end) spans.set(removed, [prefix, a.slice(start, a.length - end).join(""), suffix]);
      if (b.length > start + end) spans.set(added, [prefix, b.slice(start, b.length - end).join(""), suffix]);
    }
  }
  return spans;
}

const DiffText = memo(function DiffText({ text, language, parts }: { text: string; language: string; parts?: string[] }) {
  const highlight = (value: string) => {
    if (!value || value.length > MAX_HIGHLIGHT_LENGTH) return value;
    const html = highlightCode(value, language);
    return html == null ? value : <span dangerouslySetInnerHTML={{ __html: html }} />;
  };
  return <code className="review-diff-text">{parts
    ? <>{highlight(parts[0])}<mark>{highlight(parts[1])}</mark>{highlight(parts[2])}</>
    : highlight(text)}</code>;
});

// 每个文件只有一个 Tab 停靠点，用上下键移动至相邻的行号。
function moveCommentFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button.review-diff-no"));
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  buttons[index + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
}

export function ReviewDiffView({ diff, path = "", onComment }: {
  diff: string;
  path?: string;
  onComment?: (line: number, side: "old" | "new", text: string) => void;
}) {
  const rows = useMemo(() => parseReviewDiff(diff), [diff]);
  const spans = useMemo(() => replacementSpans(rows), [rows]);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const extension = fileExtension(path);
  const language = /^(?:[cm]?ts|tsx)$/.test(extension) ? "typescript"
    : /^(?:[cm]?js|jsx)$/.test(extension) ? "javascript" : extension;
  if (!rows.length) return <p className="panel-empty">暂无可展示的修改内容。</p>;
  const firstLine = rows.findIndex((row) => "text" in row);
  return (
    <div className="review-diff" onKeyDown={onComment ? moveCommentFocus : undefined}>
      {rows.slice(0, limit).map((row, index) => {
        if (row.type === "gap") return <div className="review-diff-gap" key={index}>{row.count} {row.count === 1 ? "unmodified line" : "unmodified lines"}</div>;
        if (row.type === "edit") return <div className="review-diff-gap" key={index}>第 {row.number} 次编辑</div>;
        if (row.type === "truncated") return <div className="review-diff-gap" key={index}>本次编辑内容过长，仅保留了部分差异。</div>;
        const line = row.type === "del" ? row.oldNo : row.newNo;
        const title = `评论${row.type === "del" ? "删除前" : ""}第 ${line} 行`;
        return (
          <div className={`review-diff-row ${row.type}`} key={index}>
            {onComment ? (
              <button
                type="button"
                className="review-diff-no"
                tabIndex={index === firstLine ? 0 : -1}
                title={title}
                aria-label={title}
                onClick={() => onComment(line, row.type === "del" ? "old" : "new", row.text)}
              >
                <span>{line}</span>
                <MessageSquarePlus size={14} aria-hidden="true" />
              </button>
            ) : <span className="review-diff-no">{line}</span>}
            <DiffText text={row.text} language={language} parts={spans.get(index)} />
          </div>
        );
      })}
      {rows.length > limit && (
        <button className="review-diff-more" type="button" onClick={() => setLimit((count) => count + PAGE_SIZE)}>
          显示更多差异
        </button>
      )}
    </div>
  );
}
