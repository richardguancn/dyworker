import { readStylesSource } from "./helpers/module-source.mjs";
// 插件 UI 接线契约：侧边栏入口位置、通道名两侧一致、面板真的接了桥。
//
// 渲染端是源码文本 + 人工验收；但"通道名两边不一致"这类问题只有真跑起来才会暴露
// （表现为点了没反应），所以这里用集合比对把它钉死在测试里。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as pagination from "../src/lib/pagination.ts";
import { readRendererSource } from "./helpers/renderer-source.mjs";

const read = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8");

// App.tsx 已按域拆分，契约断言改为扫整个渲染层源码。
const app = readRendererSource();
const panel = read("../src/PluginsPage.tsx");
const dialog = read("../src/AddPluginDialog.tsx");
const preload = read("../electron/preload.cjs");
const ipcPlugin = read("../electron/host/plugins/plugins-ipc.mts");

test("插件入口位于常驻主导航，打开插件页时高亮", () => {
  const railStart = app.indexOf('className="navigation-rail"');
  const railEnd = app.indexOf('</nav>', railStart);
  const pluginsIndex = app.indexOf("sidebar-plugins-button");
  assert.ok(railStart > 0 && pluginsIndex > railStart && pluginsIndex < railEnd);
  assert.match(app.slice(railStart, railEnd), /aria-label="插件"/);
  assert.match(app.slice(railStart, railEnd), /setSettingsTab\("plugins"\); setSettingsOpen\(true\)/);
  assert.match(app.slice(railStart, railEnd), /settingsOpen && settingsTab === "plugins" \? "active" : ""/);
  assert.match(app, /tab === "plugins" \? \([\s\S]{0,250}<PluginsPage/);
});

test("通道名两侧一致：preload 暴露的 plugins:* 与主进程注册的完全对应", () => {
  const exposed = new Set([...preload.matchAll(/invoke\("(plugins:[a-z-]+)"/g)].map((m) => m[1]));
  const registered = new Set([...ipcPlugin.matchAll(/ipc\.handle\("(plugins:[a-z-]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...exposed].sort(), [...registered].sort(), "preload 与主进程的插件通道必须一一对应");
  assert.ok(exposed.size >= 9, `至少 9 个通道，实际 ${exposed.size}`);
});

test("页面与弹窗各司其职：列表/启停在页面，安装与兼容性判定在「添加插件」弹窗", () => {
  for (const api of ["listPlugins", "enablePlugin", "disablePlugin", "configurePlugin", "uninstallPlugin", "reloadPlugins"]) {
    assert.match(panel, new RegExp(`bridge[?!]?\\.${api}\\b`), `插件页应调用 ${api}`);
  }
  for (const api of ["checkPluginCompatibility", "installPluginPackage"]) {
    assert.match(dialog, new RegExp(`bridge[?!]?\\.${api}\\b`), `添加弹窗应调用 ${api}`);
  }
  assert.match(dialog, /result\.matrix/, "安装失败时要能展示兼容矩阵");
  assert.match(dialog, /允许安装不完全兼容的插件/, "应提供显式放行开关");
  assert.match(panel, /plugin-row-error/, "条目失败原因要显示出来");
});

test("添加插件弹窗：支持 包名 / GitHub 地址 / 本地目录 三种来源", () => {
  assert.match(dialog, /输入插件的包名、GitHub 仓库地址或本地目录路径/, "副标题要说明三种来源");
  assert.match(dialog, /github\.com/, "占位/引导里要给出 GitHub 用法");
  assert.match(dialog, /本地目录/, "要提到本地目录");
  assert.match(dialog, /安装源/, "要有安装源选择");
  assert.match(dialog, /中国大陆镜像源/, "要提供大陆镜像源");
  assert.match(dialog, /registry\.npmmirror\.com/, "镜像源要写清 npm 走哪个源");
  assert.match(dialog, /代理会经手你拉取的代码/, "要诚实说明第三方代理经手代码");
  assert.match(dialog, /安装默认不运行插件的安装脚本/, "所有来源均应说明默认不执行代码");
  assert.match(dialog, /插件安装引导和示例/, "要有可展开的引导");
  // 风险提示照抄 DSH 的口径
  assert.match(dialog, /请确认插件来源可信/);
  assert.match(dialog, /插件不会自动更新/);
});

test("插件页是「页面」而不是「弹窗」：无遮罩层，渲染在主内容区内，切会话自动返回", () => {
  assert.ok(!panel.includes("plugins-overlay"), "不应再使用遮罩弹窗");
  assert.ok(!panel.includes("createPortal"), "不应挂在 portal 上");
  assert.match(app, /tab === "plugins" \? \([\s\S]{0,250}<PluginsPage/, "插件页在设置内容区内");
  assert.match(app, /id: "plugins",\s*label:.*插件/, "设置菜单应提供插件入口");
  assert.doesNotMatch(app, /id: "mcp", label: "MCP 工具"/, "MCP 合并进插件页");
  // 版式：行式卡片 + 开关（对齐 DSH）
  assert.match(panel, /plugin-card-icon/, "行首应有图标块");
  assert.match(panel, /plugin-switch/, "行尾应有开关");
  assert.match(panel, /plugins-add-button/, "右上应有「添加插件」按钮");
});

test("类型定义：桥接与结果类型都在 types.ts 里声明", () => {
  const types = read("../src/types.ts");
  for (const name of ["PluginEntryRecord", "PluginBundleRecord", "PluginCompatibility", "PluginListResult", "PluginInstallResult"]) {
    assert.match(types, new RegExp(`export interface ${name}\\b`), `缺少类型 ${name}`);
  }
  assert.match(types, /listPlugins\(\): Promise<PluginListResult>/);
  assert.match(types, /installPluginPackage\(payload: \{ input\?: string; spec\?: string/, "安装入参要支持 input/source");
});

test("样式：入口、插件页与添加弹窗的样式都已定义", () => {
  const css = readStylesSource(new URL("../src/styles.css", import.meta.url));
  for (const selector of [".sidebar-plugins-button", ".plugins-page", ".plugins-compat", ".plugin-card",
    ".plugin-row-error", ".plugin-switch", ".add-plugin-dialog", ".add-plugin-warning", ".add-plugin-submit", ".plugins-text-button", ".add-plugin-mirror-note", ".add-plugin-build-note", ".install-result", ".install-result-card", ".install-result-mark"]) {
    assert.ok(css.includes(selector), `缺少样式 ${selector}`);
  }
});

test("样式覆盖：插件页用到的类名都在 styles.css 里定义（类名对不上是\"看着坏掉\"的常见原因）", () => {
  const css = readStylesSource(new URL("../src/styles.css", import.meta.url));
  const used = new Set();

  for (const source of [panel, dialog]) {
    // 静态 className="a b c"
    for (const match of source.matchAll(/className="([^"{]+)"/g)) {
      for (const token of match[1].split(/\s+/)) if (token) used.add(token);
    }
    // 模板串：只取 ${...} 之外的字面部分
    for (const match of source.matchAll(/className=\{`([^`]+)`\}/g)) {
      const literal = match[1].replace(/\$\{[^}]*\}/g, " ");
      for (const token of literal.split(/\s+/)) if (token) used.add(token);
    }
  }

  // 这些是全局通用类（由其它样式文件/组件提供），不要求在本文件里
  const shared = new Set(["spin", "muted", "bad", "ok", "warn", "on", "active", "danger"]);
  // 文字按钮必须是自有类：全局 .bare-button 是 20px 图标按钮，用于文字会被压成一条
  assert.ok(!/className="bare-button"/.test(read("../src/PluginsPage.tsx")), "插件页不应把图标按钮当文字按钮用");
  assert.ok(!/className="bare-button"/.test(read("../src/AddPluginDialog.tsx")), "添加弹窗不应把图标按钮当文字按钮用");
  const missing = [...used].filter((token) => !shared.has(token) && !css.includes(`.${token}`));
  assert.deepEqual(missing, [], `以下类名没有样式定义：${missing.join(", ")}`);
});

test("插件页打开时：会话列表不显示选中高亮，点会话（含当前选中）都能切回", () => {
  // 实际渲染 Sidebar，而不是锁定高亮逻辑的实现表达式。
  const source = read("../src/app/Sidebar.tsx");
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const require = createRequire(import.meta.url);
  const mocks = {
    "../AppLoading": { AppLoadingIcon: () => null },
    "../AppLogo": { AppLogo: () => null },
    "../lib/pluginIcons": {},
    "../PluginSlotView": { PluginSlotView: () => null },
    "../lib/pagination": pagination,
    "../lib/text": { WORKSPACE_SESSION_LIMIT: 5, displayWorkspace: path => path },
    "../state/lanShareStore": {},
    "../state/layoutStore": { useLayoutStore: selector => selector({ pluginBundleVisuals: {} }) },
    "../state/settingsStore": { useSettingsStore: selector => selector({ settings: {} }) },
    "../i18n": { t: (_key, fallback) => fallback },
  };
  const exports = {};
  runInNewContext(code, { exports, require: id => Object.hasOwn(mocks, id) ? mocks[id] : require(id) });
  const sessions = [{ id: "a", title: "会话甲" }, { id: "b", title: "会话乙" }];
  const render = (overrides) => renderToStaticMarkup(createElement(exports.Sidebar, {
    platform: "darwin", activeId: "a", query: "", recentExpanded: true, sessions,
    workspaceSessionGroups: { recent: sessions, workspaces: [{ path: "/sample", sessions }] },
    workspaceGroupOpen: { "/sample": false }, workspaceSessionVisibleCounts: {},
    pluginWorkspacePages: [], runningSessionIds: new Set(), sleepingSessions: {},
    sessionPendingInboxCount: () => 0, ...overrides,
  }));
  const selected = /<button class="session-item active" title="会话甲"/;
  const selectedWorkspace = /class="workspace-session-row active"/;
  const conversation = render({});
  assert.match(conversation, selected);
  assert.match(conversation, selectedWorkspace);
  assert.doesNotMatch(conversation, /session-item active" title="会话乙"/);
  for (const mode of [{ pluginsPageOpen: true }, { botTeamPageOpen: true }, { activeWorkspacePage: { pluginId: "addon" } }]) {
    const html = render(mode);
    assert.doesNotMatch(html, selected);
    assert.doesNotMatch(html, selectedWorkspace);
    assert.match(html, /<button class="session-item " title="会话甲"/);
    assert.match(html, /<button class="session-item " title="会话乙"/);
  }
  // 点当前会话也要走同一入口；它不改变 activeId，不能依赖 activeId 的 effect 清理页面。
  assert.match(source, /className=\{`session-item [^\r\n]*onClick=\{\(\) => selectSession\(session\)\}/);
  const selectSession = read("../src/App.tsx").split("const selectSession = (session: SessionRecord) => {")[1]?.split("setActiveId(session.id)")[0];
  assert.ok(selectSession);
  for (const call of ["setPluginsPageOpen(false)", "setBotTeamPageOpen(false)", "setActiveWorkspacePage(null)"]) {
    assert.ok(selectSession.includes(call), `切换会话须在更新 activeId 前调用 ${call}`);
  }
});

test("安装源：官方源 / 中国大陆镜像源 / 自定义地址 三选一，自定义带地址输入与说明", () => {
  assert.match(dialog, /官方源/);
  assert.match(dialog, /中国大陆镜像源/);
  assert.match(dialog, /自定义地址/);
  assert.match(dialog, /registry\.npmmirror\.com/, "镜像源要标出实际地址");
  assert.match(dialog, /placeholder="https:\/\/npm\.example\.com\/"/, "自定义地址要有输入框");
  assert.match(dialog, /需要登录的源，请把凭据放在本机的 ~\/\.npmrc 里/, "凭据指引要对齐 DSH 口径");
  assert.match(dialog, /customRegistry/, "自定义地址要传给主进程");
  assert.match(dialog, /role="radiogroup"/, "安装源是单选组");
});

test("安装结果界面：成功给「已安装 + 立即启用」，不兼容给原因与「仍然安装」", () => {
  assert.match(dialog, /install-result/, "要有结果视图");
  assert.match(dialog, /已安装/, "成功显示「已安装」");
  assert.match(dialog, /立即启用/, "成功要能一键启用");
  assert.match(dialog, /enablePlugin/, "「立即启用」要真的调启用接口");
  assert.match(dialog, /查看安装详情/, "要有详情展开");
  assert.match(dialog, /无法运行/, "不兼容时同款界面说明");
  assert.match(dialog, /仍然安装（部分功能可能不可用）/, "给出显式放行并准确说明影响");
  assert.match(dialog, /setResult\(\{[\s\S]{0,200}?ok: false/, "拒绝时进入结果视图");
});

test("深浅色：插件页/弹窗必须走主题变量，不得写死浅色，并覆盖系统深色", () => {
  const css = readStylesSource(new URL("../src/styles.css", import.meta.url));
  const start = css.indexOf("/* ==== 插件入口 / 插件页 / 添加弹窗 / 安装结果 ====");
  assert.ok(start > 0, "应能定位到插件样式段");
  const block = css.slice(start);

  // 硬编码浅色是深色模式失效的根因：页面/弹窗/菜单/输入框/文字都要用变量
  for (const hardcoded of ["#fbfbf8", "#fffdf7", "background: #fff;", "#fafaf7", "#f4f4f0", "#f0f0ec"]) {
    assert.ok(!block.includes(hardcoded), `插件样式里不应写死浅色 ${hardcoded}（深色模式下会失效）`);
  }
  for (const token of ["var(--surface)", "var(--card)", "var(--border)", "var(--ink)", "var(--muted)", "var(--quiet)"]) {
    assert.ok(block.includes(token), `插件样式应使用主题变量 ${token}`);
  }

  // 主按钮用 ink/card 反色，深浅色自动成立
  assert.match(block, /\.plugins-add-button \{[^}]*background: var\(--ink\)[^}]*color: var\(--surface\)/s,
    "主按钮应反色而不是写死深色");
  assert.match(block, /\.add-plugin-submit \{[^}]*background: var\(--ink\)[^}]*color: var\(--surface\)/s,
    "安装按钮应反色而不是写死深色");

  // 状态色必须有深色取值：受控主题 + 跟随系统两条路都要覆盖
  assert.match(block, /html\[data-theme="dark"\] \{\s*--pl-ok-bg:/, "状态色要有受控深色取值");
  assert.match(block, /@media \(prefers-color-scheme: dark\)[\s\S]{0,200}?html:not\(\[data-theme\]\) \{\s*--pl-ok-bg:/,
    "未受控主题时要跟随系统深色");
  assert.match(block, /color-mix\(in srgb, var\(--plugin-tile/, "图标底色要按主题混入，避免浅色块在深色下刺眼");
});
