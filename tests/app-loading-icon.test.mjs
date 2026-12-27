import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readStylesSource } from "./helpers/module-source.mjs";

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL("../src/AppLoading.tsx", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;

const exports = {};
vm.runInNewContext(js, { exports, require });
const { AppLoadingIcon, ContentLoadingState } = exports;

test("AppLoadingIcon 默认输出带 role=status、aria-label 和莫比乌斯路径", () => {
  const html = renderToStaticMarkup(createElement(AppLoadingIcon));
  assert.match(html, /role="status"/);
  assert.match(html, /aria-label="正在加载…"/);
  assert.match(html, /class="app-loading-icon"/);
  assert.match(html, /app-loading-track/);
  assert.match(html, /app-loading-flow/);
  assert.match(html, /app-loading-crest/);
  assert.match(html, /app-loading-glow/, "默认 36px 应启用次表面柔光晕");
});

test("同一页面渲染多个 AppLoadingIcon 时渐变 ID 互不冲突", () => {
  const html = renderToStaticMarkup(
    createElement("div", null,
      createElement(AppLoadingIcon, { size: 40 }),
      createElement(AppLoadingIcon, { size: 22 }),
    ),
  );
  const ids = [...html.matchAll(/<linearGradient id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 4, "每个图标实例的 linearGradient ID 必须唯一");
  // 22px 图标不启用 blur glow filter
  const filters = [...html.matchAll(/<filter id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(filters.length, 1);
});

test("decorative=true 时隐藏于辅助技术且不含 role=status", () => {
  const html = renderToStaticMarkup(createElement(AppLoadingIcon, { decorative: true, size: 20 }));
  assert.match(html, /aria-hidden="true"/);
  assert.doesNotMatch(html, /role="status"/);
});

test("ContentLoadingState 输出状态角色、文案及莫比乌斯图标", () => {
  const html = renderToStaticMarkup(createElement(ContentLoadingState, { label: "正在读取文件…" }));
  assert.match(html, /role="status"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /class="content-loading-state"/);
  assert.match(html, /正在读取文件…/);
  assert.match(html, /class="app-loading-icon"/);
  assert.match(html, /aria-hidden="true"/, "内部装饰图标避免重复朗读");

  const compactHtml = renderToStaticMarkup(createElement(ContentLoadingState, { compact: true, label: "加载中" }));
  assert.match(compactHtml, /class="content-loading-state compact"/);
});

test("样式文件包含 AppLoading 与关键帧定义，且省电模式保留流光动画", () => {
  const css = readStylesSource(new URL("../src/styles.css", import.meta.url));
  assert.ok(css.includes(".app-loading-icon"), "缺少 .app-loading-icon 样式");
  assert.ok(css.includes(".content-loading-state"), "缺少 .content-loading-state 样式");
  assert.ok(css.includes("@keyframes dyw-mobius-flow"), "缺少 dyw-mobius-flow 关键帧");
  const lwMatch = css.match(/html\[data-glass-lightweight="true"\][^{]*\{[^}]*\}/g) || [];
  for (const rule of lwMatch) {
    assert.doesNotMatch(rule, /dyw-mobius-breathe/, "省电模式不应把流光动画降级为静止呼吸");
    assert.doesNotMatch(rule, /\.app-loading-flow/, "省电模式不应覆盖 .app-loading-flow 动画");
  }
});
