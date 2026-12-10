import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import { commandGuidance } from '../electron/host/command-guidance.mts';
import { systemPrompt } from '../electron/agent/prompt.mts';
import { toolDefinitions } from '../electron/agent/tool-definitions.mts';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { prepareCommandExecution, unpackedCommandPath } from '../electron/command-execution.mts';

test('Windows 模型上下文和命令工具明确使用 cmd，区分 PowerShell、Bash 与保护故障', () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    const prompt = systemPrompt('C:\\工作 目录');
    assert.ok(prompt.includes(commandGuidance('win32')));
    assert.match(prompt, /cmd\.exe \/d \/s \/c/);
    assert.match(prompt, /<<EOF/);
    assert.match(prompt, /powershell\.exe -NoProfile -NonInteractive -File/);
    assert.match(prompt, /SANDBOX_UNAVAILABLE.*Cannot find the native Koffi module/);
    assert.match(prompt, /不得通过关闭保护、扩大权限或改用其他终端绕过故障/);
    const command = toolDefinitions().find(tool => tool.function.name === 'run_command');
    assert.match(command.function.description, /Windows.*cmd\.exe/);
  } finally { Object.defineProperty(process, 'platform', original); }
});

test('macOS 和 Linux 命令环境保持 Bash，与 Windows 指引分开', () => {
  for (const platform of ['darwin', 'linux']) {
    const guidance = commandGuidance(platform);
    assert.match(guidance, /\/bin\/bash -lc/);
    assert.doesNotMatch(guidance, /cmd\.exe|powershell\.exe/);
  }
});

test('打包后的已识别 Windows 保护入口从物理目录启动，权限参数完整保留', async () => {
  const runner = path.resolve('测试 应用/resources/app.asar/node_modules/@deepseek-ai/dsh-sandbox-windows-acl/lib/runner.js');
  const args = ['--workspace', 'C:\\工作 目录', '--temp', 'C:\\Temp'];
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '@deepseek-ai/dsh-sandbox-windows-acl/runner') return { url: pathToFileURL(runner).href, shortCircuit: true };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url.includes('/dsh-sandbox-local/lib/index.js')) return { format: 'module', shortCircuit: true, source: `
        import { Service } from '@deepseek-ai/cordis';
        export default class extends Service {
          constructor(ctx) { super(ctx, 'sandbox'); }
          confine(argv, policy) { return { argv: [process.execPath, ${JSON.stringify(runner)}, ...${JSON.stringify(args)}, '--mode', policy.mode, '--', ...argv],
            enforcement: 'partial', denialSignatures: ['Access is denied'],
            runnerFailureRules: [{ allowedExitCodes: [127], fatalSignatures: ['windows-acl-run: '] }] }; }
        }` };
      return next(url, context);
    },
  });
  try {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    const cwd = 'C:\\工作 目录';
    const unpackedRunner = runner.replace('app.asar', 'app.asar.unpacked');
    const readonly = await prepareCommandExecution('unused', { workspacePath: cwd, mode: 'read-only' });
    assert.equal(readonly.argv[1], unpackedRunner);
    assert.deepEqual(readonly.argv.slice(2, 9), [...args, '--mode', 'read-only', '--']);

    const writable = await prepareCommandExecution('unused', { workspacePath: cwd, mode: 'workspace-write' });
    assert.deepEqual(writable.argv.slice(0, 4), [process.execPath, '--require',
      fileURLToPath(new URL('../electron/scripts/windows_acl_startup.cjs', import.meta.url)), unpackedRunner]);
    assert.deepEqual(writable.argv.slice(4, 11), [...args, '--mode', 'workspace-write', '--']);
    assert.deepEqual(writable.argv.slice(11), readonly.argv.slice(9));
    assert.equal(writable.enforcement, 'partial');
    assert.deepEqual(writable.denialSignatures, readonly.denialSignatures);
    assert.deepEqual(writable.runnerFailureRules.at(-1), {
      allowedExitCodes: [127], fatalSignatures: ['dyworker-windows-acl-startup: '],
    });
    assert.equal(unpackedCommandPath('C:\\Program Files\\app.asar\\node_modules\\runner.js'), 'C:\\Program Files\\app.asar.unpacked\\node_modules\\runner.js');
    assert.equal(unpackedCommandPath(unpackedRunner), unpackedRunner);
  } finally { hooks.deregister(); Object.defineProperty(process, 'platform', original); }
});

test('Windows 启动修正仅加载固定依赖，加载失败时不启动命令', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dyworker-acl-startup-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const chunk = 'types-Cl_DXjhk.js';
  const dependency = fs.readFile(new URL(chunk, import.meta.resolve('@deepseek-ai/dsh-sandbox-windows-acl/runner')), 'utf8');
  const target = path.join(root, chunk);
  const runner = path.join(root, 'runner.mjs');
  const startupFix = fileURLToPath(new URL('../electron/scripts/windows_acl_startup.cjs', import.meta.url));
  const original = await dependency;
  await fs.writeFile(target, original);
  await fs.writeFile(runner, `
    import { registerHooks } from 'node:module';
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    const target = new URL(${JSON.stringify(chunk)}, import.meta.url);
    registerHooks({ load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      assert.equal(url, target.href);
      const line = 'if (this.mode === "workspace-write") setTokenDefaultDaclGrant(api, restrictedToken, logonSid);';
      const original = fs.readFileSync(target, 'utf8');
      assert.equal(String(loaded.source), original.replace('this.writeSidPtr ?? worldSid);', 'this.writeSidPtr ?? worldSid);\\n\\t\\t\\t' + line));
      return { ...loaded, source: 'export default true' };
    } });
    assert.equal((await import(target)).default, true);
    process.stdout.write('loaded');
  `);
  const run = () => spawnSync(process.execPath, ['--require', startupFix, runner], { encoding: 'utf8', timeout: 5000 });
  const success = run();
  assert.equal(success.status, 0, success.stderr);
  assert.equal(success.stdout, 'loaded');
  assert.equal(await fs.readFile(target, 'utf8'), original);

  await fs.appendFile(target, '\n// Unknown dependency bytes.');
  const failure = run();
  assert.equal(failure.status, 127, failure.stderr);
  assert.match(failure.stderr, /dyworker-windows-acl-startup:/);
  assert.equal(failure.stdout, '');
});
