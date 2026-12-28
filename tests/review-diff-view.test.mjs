import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { build, stop } from "esbuild";
import { parseReviewDiff } from "../src/lib/files.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dyworker-review-diff-"));
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
const output = path.join(temp, "render.cjs");
const built = await build({
  stdin: {
    contents: `import { renderToStaticMarkup } from "react-dom/server";
      import { ReviewDiffView } from "./src/features/review/ReviewDiffView";
      export const render = (props) => renderToStaticMarkup(<ReviewDiffView {...props} />);`,
    resolveDir: process.cwd(), loader: "tsx",
  },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", write: false,
});
fs.writeFileSync(output, built.outputFiles[0].contents);
const { render } = createRequire(import.meta.url)(output);
await stop();

test("合并同一文件的连续编辑时区分文件头、正文和截断提示", () => {
  const header = "--- a/报告.txt\n+++ b/报告.txt\n";
  const diff = header + "@@ -1,3 +1,3 @@\n--- 原文\n+++ 新文\n…（内容过长，已截断）\n" +
    header + "@@ -3 +3 @@\n-前\n\\ No newline at end of file\n+后\n" +
    header + "@@ -1 +1 @@\n-头\n+尾";
  assert.deepEqual(parseReviewDiff(diff), [
    { type: "del", oldNo: 1, text: "-- 原文" },
    { type: "add", newNo: 1, text: "++ 新文" },
    { type: "truncated" },
    { type: "edit", number: 2 },
    { type: "gap", count: 2 },
    { type: "del", oldNo: 3, text: "前" },
    { type: "add", newNo: 3, text: "后" },
    { type: "edit", number: 3 },
    { type: "del", oldNo: 1, text: "头" },
    { type: "add", newNo: 1, text: "尾" },
  ]);
});

test("无上下文的纯新增、纯删除和后续区块都保留准确行号", () => {
  const diff = "@@ -5,0 +6,2 @@\r\n+一\r\n+二\r\n@@ -8 +9,0 @@\r\n-三\r\n@@ -11,2 +12,2 @@\r\n 四\r\n-五\r\n+六\r\n";
  assert.deepEqual(parseReviewDiff(diff), [
    { type: "gap", count: 5 },
    { type: "add", newNo: 6, text: "一" },
    { type: "add", newNo: 7, text: "二" },
    { type: "gap", count: 2 },
    { type: "del", oldNo: 8, text: "三" },
    { type: "gap", count: 2 },
    { type: "ctx", oldNo: 11, newNo: 12, text: "四" },
    { type: "del", oldNo: 12, text: "五" },
    { type: "add", newNo: 13, text: "六" },
  ]);
});

test("单列行号可评论，改动片段不切开表情，源码按文本安全显示", () => {
  const diff = "@@ -6,2 +6,2 @@\n shell: bash\n-状态😀\n+状态😁";
  const html = render({ diff, path: "release.yml", onComment() {} });
  assert.equal(html.match(/class="review-diff-no"/g).length, 3);
  assert.match(html, /5 unmodified lines/);
  assert.match(html, /hljs-string">bash/);
  assert.match(html, /aria-label="评论删除前第 7 行"/);
  assert.match(html, /aria-label="评论第 7 行"/);
  assert.match(html, /<mark>[^😀]*😀[^😁]*<\/mark>/);
  assert.match(html, /<mark>[^😀]*😁[^😀]*<\/mark>/);
  for (const name of ["page.html", "note.unknown"]) {
    const card = render({ diff: "@@ -0,0 +1 @@\n+<script>alert('文本')</script>", path: name });
    assert.doesNotMatch(card, /<button|<script/);
    assert.match(card, /&lt;/);
  }
});

test("大文件按批展示，超长行和空行仍可见", () => {
  const long = "a".repeat(6000);
  const html = render({ diff: "@@ -0,0 +1,401 @@\n+" + long + "\n" + "+\n".repeat(399) + "+最后一行", path: "big.js" });
  assert.ok(html.includes(long));
  assert.equal(html.match(/review-diff-row add/g).length, 400);
  assert.doesNotMatch(html, /最后一行/);
  assert.match(html, /显示更多差异/);
  assert.match(render({ diff: "" }), /暂无可展示/);
});
