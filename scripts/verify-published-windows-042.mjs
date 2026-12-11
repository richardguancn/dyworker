import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

assert.equal(process.platform, 'win32');
const assets = path.resolve(process.argv[2]);
const temp = await mkdtemp(path.join(os.tmpdir(), 'dyworker-published-'));
const application = path.join(temp, '用户应用', 'DYWorker');
const executable = path.join(application, 'DYWorker.exe');
const resources = path.join(application, 'resources');
const archive = path.join(resources, 'app.asar');
const startup = path.join(resources, 'app.asar.unpacked', 'dist', 'electron', 'scripts', 'windows_acl_startup.cjs');
const work = path.join(temp, '项目 工作区');
const outside = path.join(temp, 'outside.txt');
const userData = path.join(temp, 'user-data');
const marker = path.join(process.env.APPDATA, 'dyworker', 'release-upgrade-check.txt');
const payload = path.join(temp, 'probe.cjs');

async function install(name, sha) {
  const file = path.join(assets, name);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  assert.equal(hash.digest('hex'), sha, name);
  const result = spawnSync(file, ['/S', '/currentuser', '/D=' + application], {
    windowsVerbatimArguments: true,
    argv0: '"' + file + '"',
    timeout: 360000,
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, String(result.stdout) + String(result.stderr));
  assert.ok(existsSync(executable), 'Missing installed DYWorker');
  console.log('Installed ' + name);
}

await mkdir(work);
await writeFile(outside, 'preserve me');
await writeFile(payload, `
module.exports = (async () => {
  const { Workspace } = await import(${JSON.stringify(pathToFileURL(path.join(archive, 'dist/electron/agent.mjs')).href)});
  const desktop = require('electron').app;
  await desktop.whenReady();
  const workspace = new Workspace(${JSON.stringify(work)}, { trustTempDirs: false });
  const version = desktop.getVersion();
  const entry = await workspace.runCommand('cd /d "${work.replaceAll('\\', '\\\\')}" && echo DYW_DESKTOP_OK', { timeoutMs: 15000 });
  const write = await workspace.runCommand('echo DYW_INSIDE_OK>inside.txt', { timeoutMs: 15000 });
  const blocked = await workspace.runCommand('echo SHOULD_FAIL>"${outside.replaceAll('\\', '\\\\')}"', { timeoutMs: 15000 });
  return { version, entry, write, blocked };
})();
`);

async function probe() {
  const env = { ...process.env, DYWORKER_USER_DATA_DIR: userData };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const child = spawn(executable, ['--inspect=127.0.0.1:0'], {
    env,
    cwd: application,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume();
  let errors = '';
  let socket;
  const childClosed = once(child, 'close');
  childClosed.catch(() => {});
  try {
    const endpoint = await new Promise((resolve, reject) => {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', chunk => {
        errors += chunk;
        const match = errors.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/);
        if (match) resolve(match[1]);
      });
      childClosed.then(([code]) => reject(new Error('DYWorker closed before startup: ' + code)), reject);
      const timeout = setTimeout(() => reject(new Error('No debugger endpoint from DYWorker')), 25000);
      timeout.unref();
    });
    // Electron starts the inspector during bootstrap, before require('node:module') is ready.
    await Promise.race([delay(6000), childClosed.then(([code]) => {
      throw new Error('DYWorker closed during startup: ' + code);
    })]);
    socket = new WebSocket(endpoint);
    await once(socket, 'open', { signal: AbortSignal.timeout(15000) });
    const report = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Desktop command probe timed out')), 100000);
      timeout.unref();
      socket.addEventListener('message', ({ data }) => {
        const reply = JSON.parse(data);
        if (reply.id !== 1) return;
        clearTimeout(timeout);
        if (reply.error || reply.result.exceptionDetails) {
          reject(new Error(JSON.stringify(reply.error ?? reply.result.exceptionDetails)));
          return;
        }
        resolve(reply.result.result.value);
      });
      socket.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          expression: 'process.getBuiltinModule("node:module").createRequire(process.execPath)(' + JSON.stringify(payload) + ')',
          awaitPromise: true,
          returnByValue: true,
        },
      }));
    });
    console.log(JSON.stringify(report));
    return report;
  } catch (error) {
    console.error(errors);
    throw error;
  } finally {
    socket?.close();
    child.kill();
    await childClosed;
  }
}

await install('dyworker-0.4.2-windows-x64-setup.exe', '450f188d41c060452f41f0cf5143aa56937a131cd2bb65f4db9433f4bdefd551');
assert.equal(existsSync(startup), false);
const old = await probe();
assert.equal(old.version, '0.4.2');
await rm(path.join(work, 'inside.txt'), { force: true });
await mkdir(path.dirname(marker), { recursive: true });
await writeFile(marker, 'existing user data');
await install('dyworker-0.4.2-windows-x64-setup-fix-d34332a1.exe', 'f9590290a7fd17e2f759bf32bd55221ebc5b7960b28614dda970f7faea9226c4');
assert.ok(existsSync(startup), 'Windows startup repair missing after same-version upgrade');
assert.equal(await readFile(marker, 'utf8'), 'existing user data');
const fixed = await probe();
assert.equal(fixed.version, old.version);
assert.equal(fixed.entry.ok, true, JSON.stringify(fixed.entry));
assert.match(JSON.stringify(fixed.entry), /DYW_DESKTOP_OK/);
assert.equal(fixed.write.ok, true, JSON.stringify(fixed.write));
assert.equal((await readFile(path.join(work, 'inside.txt'), 'utf8')).trim(), 'DYW_INSIDE_OK');
assert.equal(fixed.blocked.ok, false, JSON.stringify(fixed.blocked));
assert.equal(await readFile(outside, 'utf8'), 'preserve me');
console.log('Published installer and real desktop command path verified after same-version upgrade.');
