import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHost, disposeHost } from '../electron/host/context.mts';
import { executePluginManage, managedCreatedPluginsRoot } from '../electron/plugin-authoring.mts';

async function sandbox(t) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dyw-creative-reload-')));
  const managedRoot = managedCreatedPluginsRoot(dataDir);
  const dir = path.join(managedRoot, 'live-probe');
  await fs.mkdir(dir, { recursive: true });
  const ipc = new Map();
  const host = await createHost({ userDataDir: dataDir, homeDir: dataDir, mountPlugins: true,
    contracts: { ipcRegister: (key, fn) => ipc.set(key, fn), ipcUnregister: key => ipc.delete(key) } });
  t.after(async () => { await disposeHost(host); await fs.rm(dataDir, { recursive: true, force: true }); });
  const write = (file, text) => fs.writeFile(path.join(dir, file), text);
  await write('package.json', JSON.stringify({ name: 'live-probe', version: '0.1.0', type: 'module', main: 'index.js' }));
  await write('index.js', `import { value } from './helper.js';
    export const name = 'live-probe';
    export function apply(ctx) {
      const off = ctx.tools.register({ plugin: name, name: 'ping', description: value,
        handler: ({ pending }) => pending ?? value, parameters: { type: 'object', properties: {} } });
      ctx.effect(() => off);
    }`);
  await write('helper.js', 'export const value = "one";');
  const manage = (action, opts = {}) => executePluginManage(host, {
    action, target: action === 'install' ? dir : 'live-probe', openSlot: false,
  }, { managedRoot, dataDir, syncClientPlugin: async () => ({ ok: true }), ...opts });
  const name = 'plugin__live_probe__ping';
  const current = () => host.tools.definitions().filter(tool => tool.function.name === name).map(tool => tool.function.description);
  return { host, dir, write, manage, current, name, ipc };
}

test('同进程：安装→同版本间接模块改动→连续更新→停用启用→卸载→重新安装，无旧工具残留', async t => {
  const { manage, current, write, host, name } = await sandbox(t);
  const check = async action => {
    const result = await manage(action);
    assert.equal(result.ok, true, result.error);
  };
  await check('install');
  assert.deepEqual(current(), ['one']);
  const reviewedRevision = host.tools.revision;
  await write('helper.js', 'export const value = "two";');
  await check('reload');
  assert.deepEqual(current(), ['two']);
  const stale = await host.tools.execute(name, {}, { source: 'agent', expectedRevision: reviewedRevision });
  assert.equal(stale.blocked, true);
  assert.match(stale.error, /未执行/);
  assert.equal((await host.tools.execute(name, {}, { source: 'agent' })).result, 'two');
  await write('helper.js', 'export const value = "new";');
  await check('update');
  assert.deepEqual(current(), ['new']);
  await check('disable');
  assert.deepEqual(current(), []);
  await check('enable');
  assert.deepEqual(current(), ['new']);
  await check('uninstall');
  assert.deepEqual(current(), []);
  await check('install');
  assert.deepEqual(current(), ['new']);
});

test('宿主激活与客户端确认分开，客户端失败不可回报热同步成功', async t => {
  const { manage, current } = await sandbox(t);
  const result = await manage('install', { syncClientPlugin: async () => ({ ok: false, timeout: true }) });
  assert.equal(result.ok, false);
  assert.equal(result.hostApplied, true);
  assert.match(result.error, /超时/);
  assert.deepEqual(current(), ['one']);
  assert.equal((await manage('reload')).ok, true);
});

test('工具未结束时拒绝卸载和停用，不断开正在执行的任务', async t => {
  const { manage, current, host, name, ipc } = await sandbox(t);
  await host.plugin(pluginsIpcPlugin());
  assert.equal((await manage('install')).ok, true);
  const { resolve, promise } = Promise.withResolvers();
  const run = host.tools.execute(name, { pending: promise }, { source: 'agent', audit: false });
  try {
    assert.equal((await ipc.get('plugins:reload')({})).ok, false);
    for (const action of ['disable', 'uninstall']) {
      const result = await manage(action);
      assert.equal(result.ok, false);
      assert.match(result.error, /正在执行/);
      assert.deepEqual(current(), ['one']);
    }
  } finally { resolve('finished'); }
  assert.equal((await run).result, 'finished');
  assert.equal((await manage('uninstall')).ok, true);
  assert.deepEqual(current(), []);
});

test('卸载未成功不提前撤销界面；未通过检查的更新保留旧工具', async t => {
  const { manage, current, write, host } = await sandbox(t);
  assert.equal((await manage('install')).ok, true);
  await write('helper.js', 'export !!!');
  const update = await manage('reload');
  assert.equal(update.ok, false);
  assert.deepEqual(current(), ['one']);
  const saved = host.plugins.uninstall;
  let sync = 0;
  try {
    host.plugins.uninstall = async () => ({ ok: false, error: 'blocked' });
    assert.equal((await manage('uninstall', { syncClientPlugin: async () => { sync++; } })).ok, false);
    assert.equal(sync, 0);
  } finally { host.plugins.uninstall = saved; }
});

import { ClientPluginHost } from "../src/pluginRuntime/clientHost.ts";
import { installClientRuntime, resetClientRuntime, ensurePluginEcharts } from "../src/pluginRuntime/index.ts";
import { removeClient, syncClient } from "../src/pluginRuntime/hotClient.ts";
import { runAgent } from "../electron/agent.mts";
import { pluginsIpcPlugin } from "../electron/host/plugins/plugins-ipc.mts";
import { pluginAuthoringToolDefinitions } from "../electron/plugin-authoring.mts";

test('一个创造会话里安装、调用、更新、停用/启用、卸载同时更新工具和 IPC 插槽，不用重启', async t => {
  const { host, dir, write, manage, current, name, ipc } = await sandbox(t);
  await host.plugin(pluginsIpcPlugin());
  const bridge = {
    listPlugins: () => ipc.get('plugins:list')({}),
    pluginClientBundles: id => ipc.get('plugins:client-bundles')({}, id),
  };
  const view = label => `window.__ModuleLoader__.load({id:"live-probe",factory(){
    return { name:"live-probe", inject:["slots"], apply(ctx) {
      ctx.slots.inject("workspace.page", () => ctx.slots.register({key:"board",label:"${label}"}, () => null));
    }};
  }});`;
  await write("package.json", JSON.stringify({ name: 'live-probe', version: '0.1.0', type: 'module',
    main: 'index.js', exports: { ".":"./index.js", "./client":"./client.js" }, dyworker: { client: { platform: "web", inject: [] } } }));
  await write('client.js', view('初版'));
  await ensurePluginEcharts();
  const noop = () => {};
  const element = () => ({ style: {}, dataset: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop, getAttribute(key) { return this[key] }, removeAttribute: noop, appendChild: noop, removeChild: noop, remove: noop,
    addEventListener: noop, removeEventListener: noop, querySelector: () => null, querySelectorAll: () => [] });
  const target = globalThis.window = {location: new URL('http://localhost/'), addEventListener:noop, removeEventListener:noop,
    matchMedia: () => ({matches:false, addEventListener:noop, removeEventListener:noop}), setTimeout, clearTimeout };
  const doc = globalThis.document = { ...element(), body: element(), head: element(), documentElement: element(), createElement: element };
  let loads = 0, fail = false;
  doc.head.appendChild = async script => {
    loads++;
    const url = new URL(script.src);
    try {
      const [, encoded, index] = url.pathname.split("/");
      const file = await host.plugins.clientBundleFile(decodeURIComponent(encoded), Number(index));
      const source = await fs.readFile(file, 'utf8');
      doc.currentScript = fail ? element() : script;
      if (fail) target.__ModuleLoader__.load({ id: 'unrelated', factory: () => ({}) });
      else new Function('window', source)(target);
      doc.currentScript = null;
      script.onload();
    } catch (e) { doc.currentScript = null; script.onerror(e); }
  };
  installClientRuntime({ target });
  const client = new ClientPluginHost();
  t.after(async () => { await client.dispose(); resetClientRuntime(); delete globalThis.window; delete globalThis.document; });
  const labels = () => client.contributionsFor('workspace.page').map(c => c.meta.label);
  const syncClientPlugin = async req => {
    if (['disable','uninstall'].includes(req.action)) {
      await removeClient(client, req.pluginId, req.pkgName); return { ok: true };
    }
    const result = await syncClient(client, bridge, req.pluginId);
    assert.equal(result.ok, true, result.error);
    return result;
  };
  const results = [];
  const route = async (tool, args, context) => {
    if (tool === "plugin_manage") {
      const res = await manage(args.action, { syncClientPlugin });
      results.push([args.action, res.ok, res.error]);
      return res;
    }
    assert.equal(tool, name);
    assert.equal(context.pluginRevision, host.tools.revision);
    return host.tools.execute(name, args, { source: 'agent', expectedRevision: context.pluginRevision });
  };
  route.pluginTools = () => ({ revision: host.tools.revision, definitions: host.tools.definitions() });
  const requests = [];
  const steps = ['install', 'ping', 'reload', 'ping', 'disable', 'enable', 'uninstall', 'done'];
  const trace = [];
  const settings = { endpoint: "http://mock.local/v1/chat/completions", model: "mock", apiKey: "test" };
  const response = await runAgent({
    settings, workspacePath: dir, approvalMode: "interactive", creationMode: true, extraTools: pluginAuthoringToolDefinitions(),
    requestApproval: async () => true, onExtraTool: route, conversation: [{role:'user', content:'在临时目录制作测试插件并验证安装、更新与卸载。'}],
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      const tools = body.tools || [];
      const index = requests.length;
      const action = steps[index];
      const visible = tools.filter(t => t.function.name === name);
      trace.push([action, visible.map(t => t.function.description), labels()]);
      requests.push(body);
      if (action === 'reload') {
        await write('helper.js', 'export const value = "two";');
        await write('client.js', view('二版'));
      }
      if (action === 'disable') {
        const before = loads;
        const concurrent = await Promise.all([syncClient(client, bridge, 'live-probe'), syncClient(client, bridge, 'live-probe')]);
        assert.ok(concurrent.every(r => r.ok));
        assert.equal(loads, before);
        assert.deepEqual(labels(), ['二版']);
        fail = true;
        await write('client.js', view('失败'));
        const failed = await manage('reload', { syncClientPlugin: req => syncClient(client, bridge, req.pluginId) });
        assert.equal(failed.ok, false);
        assert.match(failed.error, /没有调用 __ModuleLoader__/);
        assert.deepEqual(labels(), ['二版']);
        fail = false;
        await write('client.js', view('二版'));
        assert.equal((await manage('reload', { syncClientPlugin })).ok, true);
      }
      const message = !action || action === 'done' ? { role: 'assistant', content: '插件验证完成。' } :
        { role:'assistant', content:null, tool_calls:[{ id: 'call-' + index, type:'function', function: {
          name: action === 'ping' ? name : 'plugin_manage',
          arguments: action === 'ping' ? '{}' : JSON.stringify({ action, target: action === 'install' ? dir : 'live-probe' }),
        } }] };
      return { ok: true, json: async () => ({ choices: [{message}] }) };
    },
  });
  assert.equal(response.status, 'done', JSON.stringify({ text:response.finalText, trace, results }));
  assert.deepEqual(trace, [
    ['install', [], []], ['ping', ['one'], ['初版']], ['reload', ['one'], ['初版']],
    ['ping', ['two'], ['二版']], ['disable', ['two'], ['二版']], ['enable', [], []],
    ['uninstall', ['two'], ['二版']], ['done', [], []],
  ], JSON.stringify(results));
  assert.match(JSON.stringify(requests[1].messages), /clientSync/);
  assert.match(JSON.stringify(requests[2].messages), /one/);
  assert.match(JSON.stringify(requests[4].messages), /two/);
  assert.equal(client.records_().length, 0);
  assert.deepEqual(current(), []);
});
