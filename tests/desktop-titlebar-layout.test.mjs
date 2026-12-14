// 窗口标题栏排布契约（源码文本层面，够用且不依赖 CSS 解析器）。
//
// Linux 与 Windows 的窗口都由应用自绘标题栏：品牌与侧栏同列，收起手柄贴着品牌，
// 侧栏首行放新建任务与收件箱。macOS 保留原生红绿灯，不参与这套排布。
// 这类改动一旦漏掉某个平台，表现就是"某一侧的标题栏空一块"，靠源码钉住。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readRendererSource } from "./helpers/renderer-source.mjs";

const read = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8");
const layout = read("../src/layout.css");
// App.tsx 已按域拆分，契约断言改为扫整个渲染层源码。
const app = readRendererSource();

test("标题栏品牌排布同时覆盖 Windows 与 Linux", () => {
  assert.match(layout, /:is\(\.platform-win32, \.platform-linux\) \.titlebar-left \{/, "标题栏左区要同时匹配 win32 与 linux");
  assert.match(layout, /:is\(\.platform-win32, \.platform-linux\) \.titlebar-brand \{/, "品牌文字要同时匹配 win32 与 linux");
  assert.match(layout, /:is\(\.platform-win32, \.platform-linux\) \.titlebar-app-logo \{/, "导航栏顶部的应用图标要同时匹配 win32 与 linux");
  assert.doesNotMatch(layout, /\.platform-linux \.titlebar-left\s*\{/, "标题栏排布不能只留给 Linux");
});

test("收起侧栏与窄窗口沿用同一套标题栏排布", () => {
  assert.match(layout, /:is\(\.platform-win32, \.platform-linux\)\.sidebar-collapsed \.titlebar-left \{/);
  assert.match(layout, /:is\(\.platform-win32, \.platform-linux\)\.sidebar-collapsed \.titlebar-brand \{ display: none; \}/);
  assert.match(layout, /--titlebar-content-left: calc\(var\(--rail-width\) \+ 40px\)/);
});

test("窗口外框的细线收边只用于 Linux", () => {
  // Windows 有系统绘制的窗口外框与阴影，不需要再补一圈细线把窗口和桌面分开。
  assert.match(layout, /html:has\(\.reference-layout\.platform-linux\) #root::after \{[\s\S]*?border: 1px solid/);
  assert.doesNotMatch(layout, /:is\(\.platform-win32, \.platform-linux\)[^{]*\{\s*(?:outline|border): 1px solid/);
});

test("窗口按钮独立于标题栏，拖动区域不覆盖按钮", () => {
  assert.match(app, /<\/header>\s*<div className="window-controls"/);
  assert.match(layout, /\.reference-layout > \.window-controls \{[^}]*position: absolute;[^}]*top: 0;[^}]*right: 0;/);
  assert.match(layout, /width: calc\(100% \+ var\(--frame-gap\) - var\(--window-controls-width\)\)/);
  assert.match(layout, /\.reference-layout > \.window-controls \* \{ -webkit-app-region: no-drag; \}/);
});

test("标签栏拖动区域必须避开窗口按钮", () => {
  // 共用标签栏横跨窗口按钮时不允许拖动；Linux 标签栏已从几何范围上避开按钮，
  // 可以恢复空白处拖动，同时保持交互控件的 no-drag。
  assert.match(layout, /\.reference-layout \.tool-panel-tabs \{ -webkit-app-region: initial; \}/, "参考布局里标签条必须清掉自己的拖动区域");
  // 只有明确避开窗口按钮的 Linux 标签栏可以声明 drag。
  const tabsRules = [...layout.matchAll(/\.reference-layout[^{}]*\.tool-panel-tabs[^{}]*\{([^}]*)\}/g)];
  assert.ok(tabsRules.length > 0, "layout.css 应有作用于参考布局标签条的规则");
  for (const rule of tabsRules) {
    if (/\.platform-linux \.tool-panel-tabs\s*\{/.test(rule[0])) {
      assert.match(rule[1], /right: calc\(var\(--window-controls-width\) - var\(--frame-gap\)\)/);
      assert.match(rule[1], /app-region: drag/);
    } else assert.doesNotMatch(rule[1], /app-region: drag/);
  }
});

test("界面按「除 macOS 外都自绘标题栏」决定排布，且不留 Linux 专用分支", () => {
  assert.match(app, /const desktopToolbarLayout = \(platform \|\| "linux"\) !== "darwin";/);
  assert.doesNotMatch(app, /const linuxLayout/, "旧变量应已改名，避免只在 Linux 生效");
  for (const usage of [
    'desktopToolbarLayout && <span className="titlebar-app-logo">',
    'desktopToolbarLayout && <span className="titlebar-brand">',
    'desktopToolbarLayout ? "sidebar-primary-row" : "sidebar-brand-row"',
    '{!desktopToolbarLayout && newTaskButton}',
  ]) {
    assert.ok(app.includes(usage), `App.tsx 应使用共享排布：${usage}`);
  }
});

test("右栏放大是公共布局：切标签不清状态，收起后恢复分栏，不改分栏宽度", () => {
  const panel = read("../src/features/toolpanel/ToolPanel.tsx");
  const toolbar = panel.slice(panel.indexOf('className="tool-panel-tabs"'), panel.indexOf('className={\x60tool-panel-scroll'));
  assert.match(toolbar, /className="icon-button subtle tool-panel-expand-button"[\s\S]{0,150}onClick=\{onToggleExpanded\}/);
  assert.doesNotMatch(toolbar, /reviewMode|activeToolPanelKind === "review"/);
  assert.match(app, /if \(!rightPanelOpen\) setRightPanelExpanded\(false\); \}, \[rightPanelOpen\]/);
  assert.match(app, /expanded=\{showExpandedRightPanel\}\s*onToggleExpanded=\{\(\) => setRightPanelExpanded\(value => !value\)\}/);
  assert.match(app, /rightPanelOpen && !showExpandedRightPanel && \(\s*<div\s+className="panel-resize-handle panel-resize-right"/);
  assert.match(layout, /\.tool-panel\.tool-panel-expanded \{[^}]*inset: var\(--titlebar-height\)[^}]*overflow: hidden;[^}]*border-radius: var\(--right-panel-radius\)/);
  assert.match(layout, /\.tool-panel-expanded \.tool-panel-tabs \{[^}]*inset: auto;/);
  assert.match(layout, /\.tool-panel-scroll \{[^}]*isolation: isolate;/);
});

test("Mac 只在右侧栏放大时移动两个会话操作，分屏和关闭时仍在会话标题栏", () => {
  const chrome = read("../src/app/ShellLayout.tsx");
  assert.match(chrome, /macExpandedActions = platform === "darwin" && rightPanelExpanded && !settingsOpen && !pluginsPageOpen && showConversationActions/);
  assert.match(chrome, /showConversationActions && !macExpandedActions && <div className="topbar-right/);
  const actions = chrome.slice(chrome.indexOf('<div className="titlebar-right">'), chrome.indexOf('<div className="window-controls">'));
  assert.match(actions, /macExpandedActions && <div className="titlebar-conversation-actions no-drag">\s*\{taskMenu\}\s*\{conversationTools\}/);
  assert.match(layout, /\.platform-darwin \.titlebar-right \{ margin-left: auto;/);
  assert.match(app, /rightPanelExpanded=\{showExpandedRightPanel\}/);
  assert.match(layout, /\.platform-darwin\.right-panel-expanded \.titlebar-conversation \{[^}]*var\(--mac-expanded-actions-space, 0px\)/);
  assert.doesNotMatch(layout, /\.platform-darwin \.tool-panel-tabs \{[^}]*--mac-expanded-actions-space/);
});

test("新建标签菜单与加号共用定位基准，窗口变化时重算", () => {
  const panel = read("../src/features/toolpanel/ToolPanel.tsx");
  const markup = panel.slice(panel.indexOf('<div className="tool-panel-add-action"'), panel.indexOf('<div className="tool-panel-header-actions'));
  assert.match(markup, /ref=\{addTabActionRef\}[\s\S]*?tool-panel-new-tab[\s\S]*?<\/button>\s*\{rightPanelOpen && toolPanelAddMenu\}/);
  assert.match(panel, /new ResizeObserver\(align\);[\s\S]{0,150}observer.observe\(panel\)/);
  assert.match(layout, /\.tool-panel-add-action > \.tool-panel-add-menu \{[^}]*left: var\(--add-tab-menu-offset, 0px\);[^}]*right: auto;/);
});

test("展开时标题栏会话菜单的层级高于右侧面板，系统窗口按钮规则不变", () => {
  assert.match(layout, /\.platform-darwin \.titlebar-right:has\(\.titlebar-conversation-actions\),[^{}]*\.titlebar-conversation \.topbar-right \{[^}]*z-index: calc\(var\(--expanded-tool-panel-layer\) \+ 1\);/);
  assert.match(layout, /\.tool-panel\.tool-panel-expanded \{[^}]*z-index: var\(--expanded-tool-panel-layer\);/);
  assert.match(layout, /\.reference-layout > \.window-controls \{[^}]*z-index: 50;/);
});
