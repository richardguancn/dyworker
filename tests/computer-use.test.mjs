import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { discoverComputerUseServer, isComputerUseTool } from '../electron/computer-use.mts';
import { createComputerUseRuntime } from '../electron/desktop/computer-use-runtime.mts';
import { evaluateApproval } from '../electron/agent/permissions.mts';
import { planTaskApproval } from '../electron/agent/review.mts';
import { readReviewObservation } from '../electron/approval-context.mts';
import { runAgent } from '../electron/agent.mts';

const prefix = 'mcp__computer-use__';
const scope = { sessionId: 'session', runId: 'run' };
const pid = 123;
const windowId = 901;
const idOf = result => result.result.match(/观察编号：([^\n]+)/)?.[1];

function makePngBase64(width = 120, height = 80) {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  const crc32 = buf => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

const VALID_PNG = makePngBase64(120, 80);

test('macOS、Linux 和 Windows 从安装包选取对应的 @trycua/cua-driver 与原生二进制', () => {
  const resourcesPath = path.resolve('test-resources');
  const unpackedRoot = path.join(resourcesPath, 'app.asar.unpacked', 'node_modules');
  const coreIndex = path.join(unpackedRoot, '@trycua', 'cua-driver', 'dist', 'index.js');
  const corePkg = path.join(unpackedRoot, '@trycua', 'cua-driver', 'package.json');

  for (const [platform, arch, nativePkg, nativeFiles] of [
    ['darwin', 'arm64', '@trycua/cua-driver-darwin-arm64', ['cua_driver_node_runtime.node', 'libcua_driver_sdk.dylib']],
    ['darwin', 'x64', '@trycua/cua-driver-darwin-x64', ['cua_driver_node_runtime.node', 'libcua_driver_sdk.dylib']],
    ['linux', 'x64', '@trycua/cua-driver-linux-x64-gnu', ['cua_driver_node_runtime.node', 'libcua_driver_sdk.so']],
    ['linux', 'arm64', '@trycua/cua-driver-linux-arm64-gnu', ['cua_driver_node_runtime.node', 'libcua_driver_sdk.so']],
    ['win32', 'x64', '@trycua/cua-driver-win32-x64-msvc', ['cua_driver_node_runtime.node', 'cua_driver_sdk.dll']],
    ['win32', 'arm64', '@trycua/cua-driver-win32-arm64-msvc', ['cua_driver_node_runtime.node', 'cua_driver_sdk.dll']],
  ]) {
    const nativeDir = path.join(unpackedRoot, ...nativePkg.split('/'));
    const validFiles = new Set([corePkg, coreIndex, path.join(nativeDir, 'package.json'), ...nativeFiles.map(f => path.join(nativeDir, f))]);
    const server = discoverComputerUseServer({
      platform,
      arch,
      resourcesPath,
      pathExists: p => validFiles.has(p),
      hostEnv: { OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS: '1', CUA_DRIVER_OVERRIDE: 'bad' },
    });
    assert.ok(server, `${platform}-${arch} 应成功解析`);
    assert.equal(server.kind, 'cua-driver');
    assert.equal(server.modulePath, coreIndex);
    assert.equal(server.nativePackage, nativePkg);
    assert.equal(server.nativePath, path.join(nativeDir, nativeFiles[0]));
    assert.equal(server.env.OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS, undefined);
    assert.equal(server.env.CUA_DRIVER_OVERRIDE, undefined);
    assert.equal(server.env.CUA_DRIVER_EMBEDDED, '1');
  }

  assert.equal(discoverComputerUseServer({ mas: true, platform: 'darwin', arch: 'arm64', pathExists: () => true }), null);
  assert.equal(discoverComputerUseServer({ platform: 'linux', arch: 'ia32', pathExists: () => true }), null);
  assert.equal(discoverComputerUseServer({ platform: 'win32', pathExists: () => false }), null);
  assert.equal(isComputerUseTool(prefix + 'click'), true);
});

function harness(platform = 'linux', { allowSharedInput = false, isScreenLocked } = {}) {
  const clients = [];
  const tool = (name, fields = [], required = []) => ({
    name,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(fields.map(field => [
        field,
        ['pid', 'window_id', 'max_elements', 'max_depth', 'timeout_ms', 'stable_samples', 'amount', 'count', 'duration_ms', 'steps'].includes(field)
          ? { type: 'integer' }
          : ['include_screenshot', 'include_accessibility_tree', 'on_screen_only', 'full_output', 'verbose'].includes(field)
            ? { type: 'boolean', default: true }
            : ['x', 'y', 'from_x', 'from_y', 'to_x', 'to_y'].includes(field)
              ? { type: 'number' }
              : ['path', 'keys', 'modifiers', 'modifier', 'expect'].includes(field)
                ? { type: 'array', items: { type: 'string' } }
                : { type: 'string' },
      ])),
      required,
    },
  });
  const tools = [
    tool('list_apps'),
    tool('list_windows', ['app', 'pid', 'on_screen_only']),
    tool('get_window_state', ['pid', 'window_id', 'include_screenshot', 'include_accessibility_tree', 'query', 'max_elements', 'max_depth', 'since'], ['pid', 'window_id']),
    tool('verify_state', ['pid', 'window_id', 'expect', 'timeout_ms', 'stable_samples', 'include_screenshot'], ['pid', 'window_id', 'expect']),
    tool('invoke_menu', ['pid', 'window_id', 'path'], ['pid', 'window_id', 'path']),
    tool('click', ['pid', 'window_id', 'element_token', 'x', 'y', 'action', 'button', 'count', 'modifier']),
    tool('double_click', ['pid', 'window_id', 'element_token', 'x', 'y']),
    tool('right_click', ['pid', 'window_id', 'element_token', 'x', 'y', 'modifier']),
    tool('drag', ['pid', 'window_id', 'from_x', 'from_y', 'to_x', 'to_y', 'button', 'duration_ms', 'steps'], ['from_x', 'from_y', 'to_x', 'to_y']),
    tool('scroll', ['pid', 'window_id', 'element_token', 'direction', 'by', 'amount', 'x', 'y'], ['direction']),
    tool('press_key', ['pid', 'window_id', 'element_token', 'key', 'modifiers', 'x', 'y'], ['key']),
    tool('hotkey', ['pid', 'window_id', 'element_token', 'keys', 'x', 'y'], ['keys']),
    tool('type_text', ['pid', 'window_id', 'element_token', 'text', 'x', 'y'], ['text']),
    tool('set_value', ['pid', 'window_id', 'element_token', 'value'], ['value']),
    tool('check_permissions'),
    tool('launch_app', ['app']),
    tool('bring_to_front', ['pid']),
    tool('js'),
  ];
  const calls = [];
  let lastObservedRevision;
  const fixture = {
    apps: [{ name: '文本编辑', bundle_id: 'com.example.editor', pid, running: true, active: false }],
    windows: [{ pid, window_id: windowId, app_name: '文本编辑', title: '便笺', is_on_screen: true }],
    revision: 1,
    elements: [
      { element_index: 0, depth: 0, role: 'button', label: '保存', element_token: 's00000001:0' },
      { element_index: 1, depth: 0, role: 'text field', label: '标题', value: '旧标题', element_token: 's00000001:1' },
    ],
    treeMarkdown: undefined,
    truncated: false,
    png: VALID_PNG,
    actionResult: undefined,
    handleAction: undefined,
  };
  const runtime = createComputerUseRuntime(
    { platform, arch: 'x64', kind: 'cua-driver', env: allowSharedInput ? { DYWORKER_CUA_ALLOW_SHARED_INPUT: '1' } : {} },
    () => {
      const client = {
        tools,
        closed: false,
        connect: async () => {},
        close: async () => { client.closed = true; },
        callTool: async (name, args) => {
          calls.push({ name, args, client });
          if (name === 'list_apps') {
            return { text: '', structuredContent: { apps: fixture.apps }, images: [] };
          }
          if (name === 'list_windows') {
            return { text: JSON.stringify(fixture.windows), structuredContent: { windows: fixture.windows }, images: [] };
          }
          if (name === 'get_window_state') {
            if (args.pid !== fixture.apps[0]?.pid) {
              return { isError: true, text: `未找到 pid=${args.pid} 的窗口`, images: [] };
            }
            lastObservedRevision = fixture.revision;
            const sc = {
              pid: args.pid,
              window_id: args.window_id,
              app_name: fixture.apps[0]?.name || '文本编辑',
              window_title: fixture.windows[0]?.title || '便笺',
              ui_tree_revision: fixture.revision,
              truncated: fixture.truncated,
              ...(fixture.treeMarkdown ? { tree_markdown: fixture.treeMarkdown } : {}),
              elements: fixture.elements,
            };
            return {
              text: '',
              structuredContent: sc,
              images: args.include_screenshot && fixture.png ? [{ mimeType: 'image/png', data: fixture.png }] : [],
            };
          }
          if (name === 'verify_state') {
            return fixture.verifyResult ?? { text: '状态验证通过', verification: { matched: true }, images: [] };
          }
          if (fixture.handleAction) return fixture.handleAction(name, args);
          if ((args.ui_tree_revision !== undefined && args.ui_tree_revision !== fixture.revision)
            || (lastObservedRevision !== undefined && lastObservedRevision !== fixture.revision)) {
            return { isError: true, errorCode: 'stale_revision', text: 'stale_revision', images: [] };
          }
          return fixture.actionResult ?? { text: 'ok', images: [] };
        },
      };
      clients.push(client);
      return client;
    },
    { isScreenLocked },
  );
  return { clients, calls, fixture, runtime, call: (name, args = {}, context = scope) => runtime.call(prefix + name, args, context) };
}

test('工具白名单精选：过滤危险原语（launch_app/bring_to_front/js），仅派发后台窗口动作且变更后拒绝旧观察', async t => {
  const { calls, fixture, runtime, call } = harness('linux');
  t.after(() => runtime.stopAll());
  const definitions = await runtime.definitions();
  assert.ok(definitions.some(d => d.function.name === prefix + 'list_windows'));
  assert.ok(definitions.some(d => d.function.name === prefix + 'get_window_state'));
  assert.ok(definitions.some(d => d.function.name === prefix + 'set_value'));
  assert.ok(definitions.some(d => d.function.name === prefix + 'invoke_menu'));
  assert.ok(!definitions.some(d => d.function.name === prefix + 'launch_app'));
  assert.ok(!definitions.some(d => d.function.name === prefix + 'bring_to_front'));
  assert.ok(!definitions.some(d => d.function.name === prefix + 'js'));

  const obs = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false });
  assert.equal(obs.ok, true, obs.result);
  assert.match(obs.result, /\[0\] button "保存" token=s00000001:0/);

  const clicked = await call('click', { pid, window_id: windowId, observation_id: idOf(obs), element_token: 's00000001:0' });
  assert.equal(clicked.ok, true, clicked.result);
  const clickArgs = calls.find(c => c.name === 'click').args;
  assert.equal(clickArgs.delivery_mode, 'background');
  assert.equal(clickArgs.scope, 'window');
  assert.equal(clickArgs.ui_tree_revision, undefined);

  // 同一 observation_id 不能重放
  const replay = await call('click', { pid, window_id: windowId, observation_id: idOf(obs), element_token: 's00000001:0' });
  assert.equal(replay.ok, false);

  // 若读取后 revision 发生变更，底层返回 stale_revision -> 友好拦截
  const obs2 = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false });
  fixture.revision = 2;
  const stale = await call('click', { pid, window_id: windowId, observation_id: idOf(obs2), element_token: 's00000001:0' });
  assert.equal(stale.ok, false);
  assert.match(stale.result, /界面修订号过期/);
});

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform} 强后台护栏：禁止全局桌面注入、切前台、焦点抢占动作及剪贴板/切窗热键`, async t => {
    const { calls, runtime, call } = harness(platform);
    t.after(() => runtime.stopAll());

    const obs = await call('get_window_state', { pid, window_id: windowId, include_screenshot: true });
    assert.equal(obs.ok, true);
    const observation_id = idOf(obs);

    for (const blocked of [
      { name: 'click', args: { pid, window_id: windowId, observation_id, element_token: 's00000001:0', background: false } },
      { name: 'click', args: { pid, window_id: windowId, observation_id, element_token: 's00000001:0', foreground: true } },
      { name: 'click', args: { pid, window_id: windowId, observation_id, element_token: 's00000001:0', delivery_mode: 'foreground' } },
      { name: 'click', args: { pid, window_id: windowId, observation_id, element_token: 's00000001:0', scope: 'desktop' } },
      { name: 'click', args: { pid, window_id: windowId, observation_id, element_token: 's00000001:0', action: 'AXRaise' } },
      { name: 'click', args: { pid, window_id: windowId, observation_id, element_token: 's00000001:0', action: 'SetForegroundWindow' } },
      { name: 'press_key', args: { pid, window_id: windowId, observation_id, key: 'cmd+v' } },
      { name: 'press_key', args: { pid, window_id: windowId, observation_id, key: 'c', modifiers: ['ctrl'] } },
      { name: 'hotkey', args: { pid, window_id: windowId, observation_id, keys: ['alt', 'tab'] } },
      { name: 'hotkey', args: { pid, window_id: windowId, observation_id, keys: ['cmd', 'space'] } },
      { name: 'press_key', args: { pid, window_id: windowId, observation_id, key: 'win' } },
    ]) {
      const res = await call(blocked.name, blocked.args);
      assert.equal(res.ok, false, `${blocked.name} ${JSON.stringify(blocked.args)} 应被阻止`);
    }
    assert.ok(!calls.some(c => !['list_apps', 'get_window_state'].includes(c.name)));

    // 常规快捷键（如全选 cmd+a）与 Enter 正常在后台发送
    const safeKey = await call('hotkey', { pid, window_id: windowId, observation_id, keys: ['cmd', 'a'] });
    assert.equal(safeKey.ok, true, safeKey.result);
    assert.equal(calls.at(-1).args.delivery_mode, 'background');
    assert.equal(calls.at(-1).args.scope, 'window');
  });
}

test('目标应用正在前台由用户操作或已退出时立即停止，绝不把文字输入用户接管的窗口', async t => {
  const { calls, fixture, runtime, call } = harness('darwin');
  t.after(() => runtime.stopAll());

  const obs = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false });
  const observation_id = idOf(obs);

  // 1. 复核或执行时用户切到目标前台 -> 立即阻止
  fixture.apps[0].active = true;
  const frontReview = await call('get_window_state', { pid, window_id: windowId, observation_id },
    { ...scope, review: true, reviewAction: { name: 'type_text', args: { pid, window_id: windowId, observation_id, text: '机密' } } });
  assert.equal(frontReview.ok, false);
  assert.equal(frontReview.preflightFailed, true);

  const frontType = await call('type_text', { pid, window_id: windowId, observation_id, text: '机密' });
  assert.equal(frontType.ok, false);
  assert.match(frontType.result, /正在前台由你操作/);

  // 2. 应用已退出 -> 阻止并要求重新确认，不重启应用
  fixture.apps[0].active = false;
  fixture.apps[0].running = false;
  const exited = await call('type_text', { pid, window_id: windowId, observation_id, text: '机密' });
  assert.equal(exited.ok, false);
  assert.match(exited.result, /已退出或未运行/);
  assert.ok(!calls.some(c => c.name === 'type_text'));

  // 3. 用户切回 DYWorker（目标回后台且运行中）-> 成功发送
  fixture.apps[0].running = true;
  const okType = await call('type_text', { pid, window_id: windowId, observation_id, text: '后台输入' });
  assert.equal(okType.ok, true, okType.result);
  assert.equal(calls.at(-1).args.delivery_mode, 'background');
});

test('多窗口按 (pid, window_id) 隔离且支持 set_value / invoke_menu 后台无感触发', async t => {
  const { calls, fixture, runtime, call } = harness('win32');
  t.after(() => runtime.stopAll());

  const windows = await call('list_windows', { pid });
  assert.equal(windows.ok, true);

  const obs = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false });
  const observation_id = idOf(obs);

  // 跨 pid 或跨 window_id 提交必须拦截
  const wrongPid = await call('click', { pid: 999, window_id: windowId, observation_id, element_token: 's00000001:0' });
  assert.equal(wrongPid.ok, false);
  assert.match(wrongPid.result, /目标 pid 与当前观察窗口不一致/);

  const wrongWin = await call('click', { pid, window_id: 902, observation_id, element_token: 's00000001:0' });
  assert.equal(wrongWin.ok, false);
  assert.match(wrongWin.result, /目标 window_id 与当前观察窗口不一致/);

  // set_value 直接写入控件值
  const write = await call('set_value', { pid, window_id: windowId, observation_id, element_token: 's00000001:1', value: '新标题' });
  assert.equal(write.ok, true, write.result);
  assert.equal(calls.at(-1).name, 'set_value');

  // invoke_menu 后台触发菜单（即使不带 screenshot / mouse 坐标）
  fixture.revision = 2;
  const obs2 = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false });
  const menu = await call('invoke_menu', { pid, window_id: windowId, observation_id: idOf(obs2), path: ['文件', '保存'] });
  assert.equal(menu.ok, true, menu.result);
  assert.equal(calls.at(-1).args.delivery_mode, 'background');
  assert.deepEqual(calls.at(-1).args.path, ['文件', '保存']);
});

test('键盘动作只回报已发送，重新 get_window_state 才返回完整界面和新观察编号', async t => {
  const { calls, fixture, runtime, call } = harness('darwin');
  t.after(() => runtime.stopAll());

  const before = await call('get_window_state', { pid, window_id: windowId, max_elements: 250 });
  assert.equal(calls.at(-1).args.max_elements, 250);

  fixture.actionResult = {
    text: `App=com.example.editor (pid ${pid})\nWindow: "便笺"\n0 text entry area 刚输入的内容`,
    images: [{ mimeType: 'image/png', data: VALID_PNG }],
  };
  const args = { pid, window_id: windowId, observation_id: idOf(before), key: 'Return' };
  const sent = await call('press_key', args);
  assert.equal(sent.ok, true);
  assert.match(sent.result, /操作已发送[\s\S]*便笺[\s\S]*请重新读取界面/);
  assert.doesNotMatch(sent.result, /刚输入的内容|观察编号/);
  assert.deepEqual(sent.images, []);

  // 不能重复使用旧观察
  assert.match((await call('press_key', args)).result, /观察编号无效或已过期/);

  fixture.revision = 2;
  fixture.elements = [{ element_index: 0, depth: 0, role: 'text area', label: '内容', value: '刚输入的内容', element_token: 's00000002:0' }];
  const after = await call('get_window_state', { pid, window_id: windowId });
  assert.match(after.result, /刚输入的内容/);
  assert.notEqual(idOf(after), idOf(before));
  assert.equal(after.images.length, 1);

  fixture.actionResult = { text: '目标不支持键盘输入', isError: true };
  const failed = await call('press_key', { ...args, observation_id: idOf(after) });
  assert.equal(failed.ok, false);
  assert.equal(failed.result, '目标不支持键盘输入');
});

test('隔离桌面与键鼠操作的审批路由在各模式下确定且服从用户钩子', () => {
  for (const approvalMode of ['deny-changes', 'interactive', 'auto', 'allow-writes', 'reviewer', 'full-access']) {
    assert.equal(evaluateApproval({ approvalMode, name: prefix + 'get_window_state', args: {} }), 'allow');
    assert.equal(planTaskApproval({ approvalMode, name: prefix + 'get_window_state', args: {} }), 'execute');
    assert.equal(evaluateApproval({ approvalMode, name: prefix + 'get_isolated_desktop_state', args: {} }), 'allow');
    assert.equal(planTaskApproval({ approvalMode, name: prefix + 'get_isolated_desktop_state', args: {} }), 'execute');
  }
  assert.equal(planTaskApproval({ approvalMode: 'full-access', name: prefix + 'get_isolated_desktop_state', args: {}, hook: { action: 'block' } }), 'deny');
  assert.equal(planTaskApproval({ approvalMode: 'reviewer', name: prefix + 'get_isolated_desktop_state', args: {}, hookRequiresApproval: true, hook: { action: 'require_approval' } }), 'confirm');

  for (const [approvalMode, expectedDecision, expectedRoute] of [
    ['deny-changes', 'deny', 'deny'],
    ['interactive', 'ask', 'confirm'],
    ['auto', 'ask', 'confirm'],
    ['allow-writes', 'ask', 'confirm'],
    ['reviewer', 'ask', 'review'],
    ['full-access', 'allow', 'execute'],
  ]) {
    for (const args of [{}, { foreground: true }]) {
      assert.equal(evaluateApproval({ approvalMode, name: prefix + 'press_key', args }), expectedDecision, `${approvalMode}: ${JSON.stringify(args)}`);
      assert.equal(planTaskApproval({ approvalMode, name: prefix + 'press_key', args }), expectedRoute, `${approvalMode}: ${JSON.stringify(args)}`);
    }
    assert.equal(
      planTaskApproval({ approvalMode, name: prefix + 'launch_isolated_app', args: { command: 'wps' } }),
      approvalMode === 'deny-changes' ? 'deny' : approvalMode === 'full-access' ? 'execute' : 'confirm',
    );
  }
});

test('本机真实 @trycua/cua-driver 可加载工具并执行只读查寻', async t => {
  const server = discoverComputerUseServer();
  assert.ok(server, 'npm 安装应带有本机 @trycua/cua-driver 依赖');
  const runtime = createComputerUseRuntime(server);
  t.after(() => runtime.stopAll());
  const tools = await runtime.definitions();
  assert.ok(tools.some(tool => tool.function.name === prefix + 'list_windows'));
  assert.ok(tools.some(tool => tool.function.name === prefix + 'get_window_state'));
  assert.ok(tools.some(tool => tool.function.name === prefix + 'set_value'));

  const listed = await runtime.call(prefix + 'list_apps', {}, scope);
  if (process.platform === 'linux' && !process.env.DISPLAY) {
    assert.equal(listed.ok, false);
    assert.match(listed.result, /DISPLAY/i);
  } else {
    assert.equal(listed.ok, true, listed.result);
  }
  if (process.platform === 'darwin') {
    const permission = await runtime.call(prefix + 'check_permissions', {}, scope);
    assert.match(permission.result, permission.ok ? /已取得辅助功能和屏幕录制权限/ : /缺少权限：/);
  }
  const refused = await runtime.call(prefix + 'click', { pid: 1, window_id: 1, element_token: 's00000001:0' }, scope);
  assert.match(refused.result, /观察编号无效或已过期/);
  await runtime.stopRun(scope.sessionId, scope.runId);
});

test('停止任务与锁屏：停止时关闭连接并跳过等待动作；宿主机锁屏阻断非隔离操作', async t => {
  const controller = new AbortController();
  const context = { ...scope, signal: controller.signal };
  const { clients, calls, runtime, call } = harness('win32');
  t.after(() => runtime.stopAll());
  const observation = await call('get_window_state', { pid, window_id: windowId }, context);
  const client = clients.at(-1);
  const invoke = client.callTool;
  let started;
  const waiting = new Promise(resolve => { started = resolve; });
  let end;
  client.callTool = (name, args, options) => {
    if (name !== 'list_apps') return invoke(name, args, options);
    return new Promise(resolve => { end = resolve; started(); });
  };
  const input = { pid, window_id: windowId, observation_id: idOf(observation), element_token: 's00000001:0' };
  const pending = call('click', input, context);
  await waiting;
  const queued = call('click', input, context);
  controller.abort();
  end({ text: '', structuredContent: { apps: [{ name: '文本编辑', pid, running: true, active: false }] }, images: [] });
  const results = await Promise.all([pending, queued]);
  assert.ok(results.every(result => !result.ok));
  assert.equal(client.closed, true);
  assert.ok(!calls.some(row => row.name === 'click'));

  // 锁屏拦截
  const lockedRuntime = harness('darwin', { isScreenLocked: () => true });
  t.after(() => lockedRuntime.runtime.stopAll());
  const lockedRead = await lockedRuntime.call('get_window_state', { pid, window_id: windowId });
  assert.equal(lockedRead.ok, false);
  assert.match(lockedRead.result, /当前屏幕已锁定/);
});

test('background_unavailable 友好错误映射与保存面板复核只读文字控件', async t => {
  const { calls, fixture, runtime, call } = harness('darwin');
  t.after(() => runtime.stopAll());

  const original = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false });
  const args = { pid, window_id: windowId, element_token: 's00000001:1', observation_id: idOf(original), value: '/tmp/New_6.txt' };
  const review = await readReviewObservation({
    name: prefix + 'set_value',
    args,
    availableNames: [prefix + 'get_window_state'],
    execute: (name, input, context) => runtime.call(name, input, { ...scope, ...context }),
  });
  assert.equal(review.available, true, review.text);
  assert.match(review.text, /"标题" Value: 旧标题/);
  assert.deepEqual(review.images, []);
  assert.equal(calls.at(-1).args.include_screenshot, false);

  // review 后目标控件消失 -> review preflightFailed
  fixture.revision = 2;
  fixture.elements = [
    { element_index: 0, depth: 0, role: 'button', label: '关闭', element_token: 's00000002:0' },
  ];
  const changedReview = await readReviewObservation({
    name: prefix + 'set_value',
    args,
    availableNames: [prefix + 'get_window_state'],
    execute: (name, input, context) => runtime.call(name, input, { ...scope, ...context }),
  });
  assert.equal(changedReview.available, false);
  assert.equal(changedReview.preflightFailed, true);

  // 底层不支持后台 -> 返回提示文本并不动鼠键
  const obs2 = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false });
  fixture.handleAction = () => ({ isError: true, errorCode: 'background_unavailable', text: 'CGEventPostToPid rejected' });
  const bgErr = await call('click', { pid, window_id: windowId, observation_id: idOf(obs2), element_token: 's00000002:0' });
  assert.equal(bgErr.ok, false);
  assert.match(bgErr.result, /不支持后台无感操作.*未移动系统鼠标/);
});

test('坐标点击截图边界检查：超出截图尺寸或未带截图时均拒绝', async t => {
  const { calls, runtime, call } = harness('darwin');
  t.after(() => runtime.stopAll());

  const noShot = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false });
  const noShotClick = await call('click', { pid, window_id: windowId, observation_id: idOf(noShot), x: 10, y: 10 });
  assert.equal(noShotClick.ok, false);
  assert.match(noShotClick.result, /附带窗口截图/);

  const withShot = await call('get_window_state', { pid, window_id: windowId, include_screenshot: true });
  const outOfBounds = await call('click', { pid, window_id: windowId, observation_id: idOf(withShot), x: 999, y: 10 });
  assert.equal(outOfBounds.ok, false);
  assert.match(outOfBounds.result, /超出本次窗口截图范围/);
  assert.ok(!calls.some(row => row.name === 'click'));
});

test('本地预检未通过（过期观察 / 无截图坐标点击）标记 preflightFailed，runAgent 短路跳过远程审核', async t => {
  const { runtime, call } = harness('darwin');
  t.after(() => runtime.stopAll());

  const noImage = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false });
  const missingImgReview = await readReviewObservation({
    name: prefix + 'click',
    args: { pid, window_id: windowId, observation_id: idOf(noImage), x: 10, y: 10 },
    availableNames: [prefix + 'get_window_state'],
    execute: (name, input, context) => runtime.call(name, input, { ...scope, ...context }),
  });
  assert.equal(missingImgReview.available, false);
  assert.equal(missingImgReview.preflightFailed, true);

  const staleReview = await readReviewObservation({
    name: prefix + 'click',
    args: { pid, window_id: windowId, observation_id: 'expired-id', element_token: 's00000001:0' },
    availableNames: [prefix + 'get_window_state'],
    execute: (name, input, context) => runtime.call(name, input, { ...scope, ...context }),
  });
  assert.equal(staleReview.available, false);
  assert.equal(staleReview.preflightFailed, true);

  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'cu-preflight-agent-'));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  const extraTools = await runtime.definitions();
  const modelReplies = [
    {
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: 'call_stale_click',
        type: 'function',
        function: {
          name: prefix + 'click',
          arguments: JSON.stringify({ pid, window_id: windowId, observation_id: 'expired-obs', element_token: 's00000001:0' }),
        },
      }],
    },
    { role: 'assistant', content: '检测到观察已过期，已中止本次无效点击。' },
  ];
  let modelCalls = 0;
  let reviewCalls = 0;
  const agentRes = await runAgent({
    settings: { endpoint: 'http://mock.local/v1/chat/completions', model: 'mock-model', apiKey: 'k' },
    workspacePath: work,
    approvalMode: 'reviewer',
    extraTools,
    conversation: [{ role: 'user', content: '点击保存按钮' }],
    onExtraTool: (name, args, context) => runtime.call(name, args, { ...scope, ...context }),
    requestApproval: async () => false,
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      if (String(body.messages?.[0]?.content || '').includes('安全审核助手')) {
        reviewCalls += 1;
        return { ok: true, json: async () => ({ choices: [{ message: { role: 'assistant', content: '{"decision":"allow","reason":"allow"}' } }] }) };
      }
      if (modelCalls === 1) {
        const toolReply = body.messages.find(m => m.role === 'tool' && m.tool_call_id === 'call_stale_click');
        assert.match(String(toolReply?.content || ''), /观察编号无效或已过期/);
      }
      const message = modelReplies[modelCalls++];
      return { ok: true, json: async () => ({ choices: [{ message }] }) };
    },
  });

  assert.equal(agentRes.status, 'done');
  assert.equal(reviewCalls, 0);
  assert.equal(modelCalls, 2);
});

test('增量观察（since）与只读断言（verify_state）正确透传并绑定位当前观察', async t => {
  const { runtime, call, calls } = harness('darwin');
  t.after(() => runtime.stopAll());

  const first = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false });
  assert.equal(first.ok, true);
  const delta = await call('get_window_state', { pid, window_id: windowId, include_screenshot: false, since: 'snap-1' });
  assert.equal(delta.ok, true);
  assert.equal(calls.at(-1).args.since, 'snap-1');

  const verified = await call('verify_state', {
    pid,
    window_id: windowId,
    observation_id: idOf(delta),
    expect: ['报告[完成]'],
    timeout_ms: 800,
    stable_samples: 2,
  });
  assert.equal(verified.ok, true);
  assert.equal(calls.at(-1).name, 'verify_state');
  assert.equal(calls.at(-1).args.timeout_ms, 800);
  assert.equal(calls.at(-1).args.stable_samples, 2);
});

test('替我审批：长窗口中间的真实目标随复核上下文送审，普通导航一次通过；发送、钩子、拒绝不被复用', async t => {
  const { runtime, fixture, calls, call } = harness('darwin');
  t.after(() => runtime.stopAll());

  const targetToken = 's00000001:502';
  const sendToken = 's00000001:503';
  fixture.elements = [
    { element_index: 502, depth: 2, role: 'button', label: '查看目录', element_token: targetToken },
    { element_index: 503, depth: 2, role: 'button', label: '发送邮件', element_token: sendToken },
  ];
  fixture.treeMarkdown = [
    '0 standard window 办公系统',
    ...Array.from({ length: 1000 }, (_, i) => i === 500 ? '\t501 group 档案浏览'
      : i === 501 ? `\t\t[502] button "查看目录" token=${targetToken}`
      : i === 502 ? `\t\t[503] button "发送邮件" token=${sendToken}`
      : `\t${i + 1} button 普通导航 xxxxxxxxxxxxxxxx`),
  ].join('\n');

  const probe = await readReviewObservation({
    name: prefix + 'click',
    args: { pid, window_id: windowId, element_token: targetToken },
    availableNames: [prefix + 'get_window_state'],
    execute: async () => ({ ok: true, result: fixture.treeMarkdown }),
  });
  assert.ok(probe.text.length < 6001);
  assert.match(probe.text, /档案浏览[\s\S]*查看目录/);

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-review-target-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let step = 0, asked = 0, reviewed = 0;
  const reply = message => ({ ok: true, json: async () => ({ choices: [{ message }] }) });
  const run = await runAgent({
    workspacePath: root,
    approvalMode: 'reviewer',
    settings: { endpoint: 'http://mock.local/v1/chat/completions', model: 'mock', apiKey: 'test' },
    conversation: [{ role: 'user', content: '在办公系统查看目录，不能直接发送。' }],
    extraTools: await runtime.definitions(),
    onExtraTool: (name, args, context) => call(name.slice(prefix.length), args, { ...scope, ...context }),
    requestApproval: async () => { asked++; return false; },
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      if (String(body.messages[0]?.content).includes('安全审核助手')) {
        reviewed++;
        const evidence = JSON.stringify(body.messages.at(-1).content);
        const allowed = reviewed === 1 && evidence.includes('本次复核的目标控件') && evidence.includes('查看目录');
        return reply({ role: 'assistant', content: JSON.stringify({ decision: allowed ? 'allow' : 'ask', reason: allowed ? '当前任务内只读导航' : '需要新增授权' }) });
      }
      step++;
      if (step > 4) return reply({ role: 'assistant', content: '已查看目录。' });
      const read = step % 2 === 1;
      const previous = [...body.messages].reverse().find(m => m.role === 'tool');
      const args = read
        ? { pid, window_id: windowId }
        : { pid, window_id: windowId, element_token: step === 2 ? targetToken : sendToken, observation_id: previous.content.match(/观察编号：([^\n]+)/)?.[1] };
      return reply({ role: 'assistant', content: null, tool_calls: [{ id: 'desk' + step, type: 'function', function: { name: prefix + (read ? 'get_window_state' : 'click'), arguments: JSON.stringify(args) } }] });
    },
  });
  assert.equal(reviewed, 2, JSON.stringify(run.executedMessages?.filter(m => m.role === 'tool').map(m => m.content.slice(0, 100))));
  assert.equal(asked, 1);
  assert.deepEqual(calls.filter(c => c.name === 'click').map(c => c.args.element_token), [targetToken]);
  assert.equal(planTaskApproval({ name: prefix + 'click', args: { pid, window_id: windowId, element_token: targetToken }, approvalMode: 'reviewer', hook: { action: 'require_approval' } }), 'confirm');
  assert.equal(planTaskApproval({ name: prefix + 'click', args: { pid, window_id: windowId, element_token: targetToken }, approvalMode: 'deny-changes' }), 'deny');
});


test('安全深度审计：snapshot_id/tree_diff/observations 解析、double_click 裸坐标禁令与未入榜窗口 z_index 兜底', async t => {
  const { runtime, fixture, calls, call } = harness('darwin');
  t.after(() => runtime.stopAll());

  // 1. tree_markdown 自动补全 token、snapshot_id、tree_diff 与 observations
  fixture.treeMarkdown = '[0] button "保存"\n[1] text field "标题"';
  const { runtime: rt2, call: call2, setTopPid, setAppsFail, getCalls } = (() => {
    const mockCalls = [];
    let windowsData = [{ pid: 700, window_id: 7001, app_name: 'OpenPanel', title: 'Save', is_on_screen: true, z_index: 5 },
      { pid: 456, window_id: 4561, app_name: 'DYWorker', title: 'Main', is_on_screen: true, z_index: 20 }];
    let listAppsFail = false;
    let listAppsData = [{ name: 'DYWorker', pid: 456, running: true, active: false }]; // 注意故意不包含 pid 700 (XPC Panel)
    const r = createComputerUseRuntime(
      { platform: 'darwin', arch: 'arm64', kind: 'cua-driver' },
      () => ({
        tools: [
          { name: 'list_apps', inputSchema: { type: 'object', properties: {} } },
          { name: 'list_windows', inputSchema: { type: 'object', properties: { pid: { type: 'integer' }, on_screen_only: { type: 'boolean' } } } },
          { name: 'get_window_state', inputSchema: { type: 'object', required: ['pid', 'window_id'], properties: { pid: { type: 'integer' }, window_id: { type: 'integer' }, include_screenshot: { type: 'boolean', default: true }, since: { type: 'string' } } } },
          { name: 'click', inputSchema: { type: 'object', properties: { pid: { type: 'integer' }, window_id: { type: 'integer' }, element_token: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } } } },
          { name: 'double_click', inputSchema: { type: 'object', properties: { pid: { type: 'integer' }, window_id: { type: 'integer' }, element_token: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } } } },
          { name: 'hotkey', inputSchema: { type: 'object', required: ['keys'], properties: { pid: { type: 'integer' }, window_id: { type: 'integer' }, keys: { type: 'array', items: { type: 'string' } } } } },
        ],
        async connect() {},
        async close() {},
        async callTool(name, args) {
          mockCalls.push({ name, args });
          if (name === 'list_apps') {
            return listAppsFail ? { isError: true, text: 'failed', images: [] } : { text: '', structuredContent: { apps: listAppsData }, images: [] };
          }
          if (name === 'list_windows') {
            return { text: '', structuredContent: { windows: args.pid ? windowsData.filter(w => w.pid === args.pid) : windowsData }, images: [] };
          }
          if (name === 'get_window_state') {
            if (args.since) {
              return {
                text: '',
                structuredContent: {
                  pid: 700, window_id: 7001, snapshot_id: 's00000002', ui_tree_revision: 2,
                  since_status: 'diff', tree_diff: '+ [2] button "确认"',
                },
                images: [],
              };
            }
            return {
              text: '',
              structuredContent: {
                pid: 700, window_id: 7001, app_name: 'OpenPanel', window_title: 'Save',
                snapshot_id: 's00000001', ui_tree_revision: 1,
                tree_markdown: '[0] button "选择文件"',
                elements: [{ element_index: 0, depth: 0, role: 'button', label: '选择文件', element_token: 's00000001:0' }],
              },
              images: [{ mimeType: 'image/png', data: VALID_PNG }],
            };
          }
          return { text: 'ok', images: [] };
        },
      }),
    );
    return {
      runtime: r,
      call: (n, a, ctx = scope) => r.call(prefix + n, a, ctx),
      setTopPid: (p) => { windowsData[0].z_index = p === 700 ? 99 : 5; },
      setAppsFail: (v) => { listAppsFail = v; },
      getCalls: () => mockCalls,
      setActiveOther: (v) => { listAppsData[0].active = v; },
    };
  })();
  t.after(() => rt2.stopAll());

  // markdown 自动注解 snapshot_id & token=s00000001:0
  const obs = await rt2.call(prefix + 'get_window_state', { pid: 700, window_id: 7001, include_screenshot: true }, scope);
  assert.equal(obs.ok, true, obs.result);
  assert.match(obs.result, /快照编号（snapshot_id）：s00000001/);
  assert.match(obs.result, /\[0\] button "选择文件" token=s00000001:0/);

  // 2. review 使用独立 session="dyw-review" 读取，不失效主会话 token
  const reviewRes = await rt2.call(prefix + 'get_window_state', { observation_id: idOf(obs) },
    { ...scope, review: true, reviewAction: { name: 'click', args: { pid: 700, window_id: 7001, observation_id: idOf(obs), element_token: 's00000001:0' } } });
  assert.equal(reviewRes.ok, true, reviewRes.result);
  assert.equal(getCalls().findLast(c => c.name === 'get_window_state').args.session, 'dyw-review');

  // 3. double_click 禁止宿主机屏幕裸坐标、半残坐标与扩展系统截图/锁屏热键
  assert.equal((await call2('double_click', { pid: 700, window_id: 7001, observation_id: idOf(obs), x: 10, y: 10 })).ok, false);
  assert.equal((await call2('click', { pid: 700, window_id: 7001, observation_id: idOf(obs), x: 10 })).ok, false);
  for (const keys of [['cmd', 'q'], ['cmd', 'h'], ['cmd', 'shift', '4'], ['alt', 'f4'], ['ctrl', 'cmd', 'q']]) {
    assert.equal((await call2('hotkey', { pid: 700, window_id: 7001, observation_id: idOf(obs), keys })).ok, false);
  }

  // 4. pid=700 不在 list_apps 名单内：若它占最高 z_index (99) 且无其他 active app，拦截防止误输入
  setTopPid(700);
  const blockedTop = await call2('click', { pid: 700, window_id: 7001, observation_id: idOf(obs), element_token: 's00000001:0' });
  assert.equal(blockedTop.ok, false);
  assert.match(blockedTop.result, /处于桌面最前端/);

  // 5. list_apps 查询失败且未查到窗口归属前也阻断（z_index=99） -> 切回后台（z_index=5）并读增量 tree_diff 后成功后台点击
  setAppsFail(true);
  const obsFail = await call2('get_window_state', { pid: 700, window_id: 7001, include_screenshot: false });
  assert.equal((await call2('click', { pid: 700, window_id: 7001, observation_id: idOf(obsFail), element_token: 's00000001:0' })).ok, false);

  setAppsFail(false);
  setTopPid(456);
  const diffObs = await call2('get_window_state', { pid: 700, window_id: 7001, since: 's00000001', include_screenshot: false });
  assert.match(diffObs.result, /增量状态：diff/);
  assert.match(diffObs.result, /\+ \[2\] button "确认" token=s00000002:2/);
  const bgClick = await call2('click', { pid: 700, window_id: 7001, observation_id: idOf(diffObs), element_token: 's00000002:2' });
  assert.equal(bgClick.ok, true, bgClick.result);

  void runtime; void fixture; void calls; void call;
});

test('Linux 写入必须获得驱动回读确认，结果不明确时不重试', async t => {
  const { fixture, runtime, call, calls } = harness('linux');
  t.after(() => runtime.stopAll());
  const submit = async structuredContent => {
    fixture.actionResult = { text: 'ok', images: [], structuredContent };
    const obs = await call('get_window_state', { pid, window_id: windowId });
    return call('set_value', {
      pid, window_id: windowId, observation_id: idOf(obs), element_token: 's00000001:1', value: '麒麟',
    });
  };
  const evidence = [{ kind: 'value_readback' }];
  assert.equal((await submit({ effect: 'confirmed', evidence })).ok, true);
  for (const response of [{ effect: 'unverifiable' }, { effect: 'confirmed', evidence: [] }, undefined]) {
    const result = await submit(response);
    assert.equal(result.ok, false);
    assert.match(result.result, /不要直接重复写入/);
  }
  assert.equal(calls.filter(c => c.name === 'set_value').length, 4);
});
