import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { resolveBrowserUploadFiles, findObservedFileNode } from '../electron/browser-upload.mts';
import { externalPathsForTool } from '../electron/agent/command-policy.mts';
import { Workspace } from '../electron/agent/workspace.mts';
import { readReviewObservation, requiresFullParameterReview, reviewActionFacts } from '../electron/approval-context.mts';
import { matchStandingRule, suggestStandingRule } from '../electron/agent/standing-rules.mts';
import { isReviewerEligible, planTaskApproval, reviewApproval } from '../electron/agent/review.mts';
import { BrowserControlManager } from '../electron/browser-control.mts';
import { browserToolDefinitions } from '../electron/browser.mts';
import { classify } from '../electron/risk.mts';
import { browserKeyDefinition } from '../electron/browser-keyboard.mts';
import { createComputerUseRuntime } from '../electron/desktop/computer-use-runtime.mts';
import { COMPUTER_USE_TOOL_PREFIX } from '../electron/computer-use.mts';

test('桌面点击校验：拒绝单边坐标与宿主机双击裸坐标', async t => {
  const runtime = createComputerUseRuntime(
    { command: 'unused', platform: 'darwin', arch: 'arm64', kind: 'cua-driver' },
    () => ({
      tools: [
        { name: 'list_apps', inputSchema: { type: 'object', properties: {} } },
        { name: 'get_window_state', inputSchema: { type: 'object', properties: { pid: { type: 'integer' }, window_id: { type: 'integer' }, include_screenshot: { type: 'boolean' }, include_accessibility_tree: { type: 'boolean' } } } },
        { name: 'click', inputSchema: { type: 'object', properties: { pid: { type: 'integer' }, window_id: { type: 'integer' }, x: { type: 'number' }, y: { type: 'number' } } } },
        { name: 'double_click', inputSchema: { type: 'object', properties: { pid: { type: 'integer' }, window_id: { type: 'integer' }, x: { type: 'number' }, y: { type: 'number' } } } },
      ],
      async connect() {},
      async close() {},
      async callTool(name) {
        if (name === 'list_apps') return { text: '', structuredContent: { apps: [{ pid: 77, running: true, active: false }] }, images: [] };
        if (name === 'get_window_state') {
          return {
            text: '',
            structuredContent: { pid: 77, window_id: 9, elements: [] },
            images: [{ mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFklEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC' }],
          };
        }
        return { text: 'ok', images: [] };
      },
    }),
  );
  t.after(() => runtime.stopAll());
  const scope = { sessionId: 'align-s', runId: 'align-r' };
  const obs = await runtime.call(COMPUTER_USE_TOOL_PREFIX + 'get_window_state', { pid: 77, window_id: 9, include_screenshot: true }, scope);
  const observation_id = obs.result.match(/观察编号：([^\n]+)/)?.[1];
  const halfCoord = await runtime.call(COMPUTER_USE_TOOL_PREFIX + 'click', { pid: 77, window_id: 9, observation_id, x: 5 }, scope);
  assert.equal(halfCoord.ok, false);
  assert.match(halfCoord.result, /必须同时提供有效的 x 与 y/);
  const obs2 = await runtime.call(COMPUTER_USE_TOOL_PREFIX + 'get_window_state', { pid: 77, window_id: 9, include_screenshot: true }, scope);
  const observation_id2 = obs2.result.match(/观察编号：([^\n]+)/)?.[1];
  const doubleBare = await runtime.call(COMPUTER_USE_TOOL_PREFIX + 'double_click', { pid: 77, window_id: 9, observation_id: observation_id2, x: 5, y: 5 }, scope);
  assert.equal(doubleBare.ok, false);
  assert.match(doubleBare.result, /禁止对 double_click 使用坐标/);
});

test('浏览器快捷键解释修饰键、方向键、删除键和跨平台全选', () => {
  assert.deepEqual(browserKeyDefinition('Shift+Tab'), { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
  assert.equal(browserKeyDefinition('ControlOrMeta+a', 'darwin').modifiers, 4);
  assert.equal(browserKeyDefinition('ControlOrMeta+a', 'linux').modifiers, 2);
  assert.equal(browserKeyDefinition('ArrowLeft').windowsVirtualKeyCode, 37);
  assert.equal(browserKeyDefinition('Delete').windowsVirtualKeyCode, 46);
  assert.deepEqual(browserKeyDefinition('Control+/'), { key: '/', code: 'Slash', windowsVirtualKeyCode: 191, modifiers: 2 });
  assert.deepEqual(browserKeyDefinition('Control++'), { key: '+', code: 'Equal', windowsVirtualKeyCode: 187, modifiers: 10 });
  assert.deepEqual(browserKeyDefinition('Shift+1'), { key: '!', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 8 });
  assert.deepEqual(browserKeyDefinition('F24'), { key: 'F24', code: 'F24', windowsVirtualKeyCode: 135, modifiers: 0 });
  assert.throws(() => browserKeyDefinition('Invented+a'), /未知/);
  assert.throws(() => browserKeyDefinition('unknown'), /不支持/);
});

test('上传只接受存在的普通文件，拒绝空列表、目录、越界路径和越界链接', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cu-upload-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const work = path.join(root, 'work'); await fs.mkdir(work);
  await fs.writeFile(path.join(work, '简历.pdf'), '%PDF-1.4\n代表性简历');
  await fs.writeFile(path.join(root, 'outside.pdf'), 'outside');
  await fs.symlink(path.join(root, 'outside.pdf'), path.join(work, 'shortcut.pdf'));
  assert.deepEqual(await resolveBrowserUploadFiles(['简历.pdf'], work), [path.join(work, '简历.pdf')]);
  for (const files of [[], ['.'], ['../outside.pdf'], ['shortcut.pdf'], ['missing.pdf'], [''], [null], Array(21).fill('简历.pdf')]) {
    await assert.rejects(resolveBrowserUploadFiles(files, work));
  }
});

test('文件输入框定位穿透同源子页和 Shadow DOM，不能拿错观察中的文件框', () => {
  const target = { nodeName: 'INPUT', backendNodeId: 44, attributes: ['type', 'file', 'data-dyworker-obs', 'obs-a', 'data-dyworker-ref', '9'] };
  const tree = { children: [{ contentDocument: { children: [{ shadowRoots: [{ children: [target] }] }] } }] };
  assert.equal(findObservedFileNode(tree, 'obs-a', 9), target);
  assert.equal(findObservedFileNode(tree, 'obs-b', 9), null);
  assert.equal(findObservedFileNode(tree, 'obs-a', 8), null);
});

test('操作审核优先用不更改观察编号的核对入口，上传仍为需审核的外部操作', async () => {
  const calls = [];
  const result = await readReviewObservation({ name: 'browser__act', args: { observationId: 'original', action: { type: 'upload', files: ['简历.pdf'] } },
    availableNames: browserToolDefinitions().map(tool => tool.function.name),
    execute: async (name, args) => { calls.push({ name, args }); return { ok: true, result: '上传简历页面' }; } });
  assert.equal(result.available, true);
  assert.equal(calls[0].name, 'browser__inspect');
  assert.equal(classify('browser__inspect').consequential, false);
  assert.equal(classify('browser__act', { action: { type: 'upload' } }).consequential, true);
  assert.equal(classify('mcp__computer-use__insert_text').consequential, true);
});

test('读取和审核不消耗连续动作次数，实际动作消耗一次且重复动作不重放', async () => {
  const manager = new BrowserControlManager();
  await manager.acquireControl({ ownerSessionId: 'a', runId: 'r', tabId: 't', workspacePath: '/tmp', webContents: { isDestroyed: () => false, on() {}, once() {} } });
  const context = { ownerSessionId: 'a', runId: 'r' };
  let count = 0;
  manager.session.adapter = { setLeaseChecker() {}, inspect: async () => ({ ok: true }), act: async () => { count++; return { ok: true }; } };
  for (let i = 0; i < 80; i++) assert.equal((await manager.inspect({ context })).ok, true);
  assert.equal(manager.session.actionCount, 0);
  const action = { observationId: 'o', actionId: 'save', action: { type: 'click' }, context };
  await manager.act(action); await manager.act(action);
  assert.equal(count, 1); assert.equal(manager.session.actionCount, 1);
});

test('常驻规则不静默放行 Linux 共享桌面工具，且不影响替我审批自动放行', async () => {
  const rules = [
    { kind: 'plugin-tool', pattern: 'plugin__dyworker_linux_computer_use__click' },
    { kind: 'plugin-tool', pattern: 'plugin__custom_demo__hello' },
    { kind: 'mcp-tool', pattern: 'mcp__computer-use__click' },
  ];
  assert.equal(matchStandingRule(rules, 'plugin__dyworker_linux_computer_use__click', { use_shared_desktop: true }), false);
  assert.equal(suggestStandingRule('plugin__dyworker_linux_computer_use__click', { use_shared_desktop: true }), null);
  assert.equal(matchStandingRule(rules, 'mcp__computer-use__click', {}), false);
  assert.equal(matchStandingRule(rules, 'plugin__custom_demo__hello', {}), true);

  for (const name of [
    'mcp__computer-use__click',
    'mcp__computer-use__launch_app',
    'plugin__dyworker_linux_computer_use__click',
    'browser__open',
  ]) {
    assert.equal(isReviewerEligible({ name, approvalMode: 'reviewer' }), true);
    assert.equal(planTaskApproval({ name, args: {}, approvalMode: 'reviewer', standingRules: rules }), 'review');
  }

  assert.match(reviewActionFacts({ kind: 'plugin__dyworker_linux_computer_use__click', args: { use_shared_desktop: true } }), /当前可见桌面会话/);
  assert.match(reviewActionFacts({ kind: 'mcp__computer-use__launch_app', args: { app: 'Notes', background: false } }), /当前桌面共享输入或截图/);
  assert.match(reviewActionFacts({ kind: 'browser__open', args: { url: 'https://example.com', sessionSource: 'firefox' } }), /sessionSource=firefox/);
  assert.equal(requiresFullParameterReview({ kind: 'plugin__dyworker_linux_computer_use__click', args: { use_shared_desktop: true } }), true);
  assert.equal(requiresFullParameterReview({ kind: 'mcp__computer-use__launch_app', args: { app: 'Notes', background: false } }), true);
  assert.equal(requiresFullParameterReview({ kind: 'mcp__computer-use__launch_app', args: { app: 'Notes', background: true } }), false);
  assert.equal(requiresFullParameterReview({ kind: 'browser__open', args: { url: 'https://example.com', sessionSource: 'auto' } }), true);
  assert.equal(requiresFullParameterReview({ kind: 'browser__open', args: { url: 'https://example.com' } }), false);

  const requests = [];
  const verdict = await reviewApproval({
    settings: { endpoint: 'https://api.example.com/v1', model: 'test-model', apiKey: 'k', reviewerBackend: 'main', reviewerProbability: true },
    context: '用户要求在当前 Linux 桌面点击确认按钮',
    action: {
      kind: 'plugin__dyworker_linux_computer_use__click',
      title: '点击确认',
      args: { use_shared_desktop: true, element_index: 1 },
      details: JSON.stringify({ use_shared_desktop: true, element_index: 1 }),
    },
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '{"decision":"allow","reason":"符合用户当前桌面操作要求"}' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(verdict.decision, 'allow');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].logprobs, undefined);
  assert.match(String(requests[0].messages?.[1]?.content || ''), /当前可见桌面会话/);
});

test('browser__act(upload) 支持经只读授权的工作区外本地文件并拒绝未授权符号链接', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cu-ext-upload-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const work = path.join(root, 'work');
  const downloads = path.join(root, 'downloads');
  await fs.mkdir(work);
  await fs.mkdir(downloads);
  const video = path.join(downloads, 'demo.mp4');
  const secret = path.join(downloads, 'secret.mp4');
  const workSymlink = path.join(work, 'link-secret.mp4');
  const outsideSymlink = path.join(downloads, 'outside-link.mp4');
  await fs.writeFile(video, 'video-bytes');
  await fs.writeFile(secret, 'secret-bytes');
  await fs.symlink(secret, workSymlink);
  await fs.symlink(secret, outsideSymlink);

  // 未传 allowExternalPath 时默认严格拒绝工作区外文件
  await assert.rejects(resolveBrowserUploadFiles([video], work), /工作区之外/);

  const workspace = new Workspace(work, { trustTempDirs: false });
  const uploadArgs = { observationId: 'obs-1', actionId: 'up-1', action: { type: 'upload', ref: 0, files: [video] } };
  assert.deepEqual(externalPathsForTool(workspace, 'browser__act', uploadArgs), [video]);

  const release = workspace.authorizeExternalPaths([video], { persist: false });
  assert.deepEqual(externalPathsForTool(workspace, 'browser__act', uploadArgs), []);
  const allowExternalPath = (targetPath) => workspace.isAuthorized(targetPath, { forWrite: false });

  assert.deepEqual(await resolveBrowserUploadFiles([video], work, { allowExternalPath }), [video]);
  await assert.rejects(resolveBrowserUploadFiles([secret], work, { allowExternalPath }), /工作区之外/);
  await assert.rejects(resolveBrowserUploadFiles([workSymlink], work, { allowExternalPath }), /工作区之外/);
  await assert.rejects(resolveBrowserUploadFiles([outsideSymlink], work, { allowExternalPath }), /工作区之外/);

  release();
  await assert.rejects(resolveBrowserUploadFiles([video], work, { allowExternalPath }), /工作区之外/);
});
