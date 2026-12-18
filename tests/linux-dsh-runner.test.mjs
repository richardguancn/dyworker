import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import LocalSandbox from "@deepseek-ai/dsh-sandbox-local";
import LocalSubprocess from "@deepseek-ai/dsh-subprocess-local";
import { createOfficialCuaHost } from "../electron/desktop/official-cua-host.mts";
import { spawnDshNodeWorker } from "../electron/host/dsh-runtime/node-worker.mts";

test("后台标记只用于 Linux 脚本的同步启动，正常返回、嵌套和抛错均恢复宿主环境", t => {
  const original = process.env.ELECTRON_RUN_AS_NODE;
  t.after(() => {
    if (original === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = original;
  });
  process.env.ELECTRON_RUN_AS_NODE = "original";
  const spec = { stdio: { control: "pipe" }, env: { ELECTRON_RUN_AS_NODE: "1" } };
  const readMode = () => process.env.ELECTRON_RUN_AS_NODE;
  const handle = {};
  const result = spawnDshNodeWorker(() => {
    assert.equal(readMode(), "1");
    assert.equal(spawnDshNodeWorker(readMode, spec, "linux"), "1");
    assert.equal(readMode(), "1");
    return handle;
  }, spec, "linux");
  assert.equal(result, handle);
  assert.equal(readMode(), "original");
  assert.throws(() => spawnDshNodeWorker(() => { throw new Error("启动失败"); }, spec, "linux"), /启动失败/);
  assert.equal(readMode(), "original");
  for (const platform of ["darwin", "win32"]) {
    assert.equal(spawnDshNodeWorker(readMode, spec, platform), "original");
  }
  assert.equal(spawnDshNodeWorker(readMode, { ...spec, env: {} }, "linux"), "original");
  assert.equal(spawnDshNodeWorker(readMode, { ...spec, stdio: {} }, "linux"), "original");
});

test("Linux 桌面操作通过 systemd 启动时，DSH 引导程序和脚本都以 Node 模式运行", async t => {
  // 只模拟平台探测。用实际 DSH 生成两层启动参数，在系统启动进程前截获它们。
  const confine = LocalSandbox.prototype.confine;
  t.mock.method(LocalSandbox.prototype, "confine", function (...args) {
    this.internals = { platform: "linux", probeBwrap: () => true };
    return confine.apply(this, args);
  });
  const spawn = LocalSubprocess.prototype.spawn;
  t.mock.method(LocalSubprocess.prototype, "spawn", function (spec) {
    this.internals.platform = "linux";
    this.linuxScope.select = () => ({
      kind: "scope", reason: "probe-available", literalArgv: [], generation: 1, probe: "first",
    });
    return spawn.call(this, spec);
  });

  const launches = [];
  const original = process.env.ELECTRON_RUN_AS_NODE;
  const intercept = t.mock.method(childProcess, "spawn", (file, args, options) => {
    const request = JSON.parse(readFileSync(options.env.DSH_SUBPROCESS_RUNNER, "utf8"));
    const start = args.indexOf("--") + 1;
    launches.push({
      file, bootstrap: args.slice(start, start + 3),
      runnerMode: options.env.ELECTRON_RUN_AS_NODE, workerMode: request.env.ELECTRON_RUN_AS_NODE,
    });
    throw new Error("测试截获启动请求");
  });
  syncBuiltinESMExports();
  t.after(() => {
    intercept.mock.restore();
    syncBuiltinESMExports();
    if (original === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = original;
  });
  delete process.env.ELECTRON_RUN_AS_NODE;
  const host = createOfficialCuaHost({ platform: "linux", computerUseRuntime: {
    getIsolatedStatus: async () => ({ active: false }),
    call: async () => assert.fail("脚本还没启动，不应访问桌面"),
  } });
  t.after(() => host.dispose());
  const result = await host.call({ code: "console.log(await cua.listApps())", timeoutMs: 3000 });
  assert.match(result.result, /测试截获启动请求/);
  assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.deepEqual(launches, [{
    file: "systemd-run",
    bootstrap: [process.execPath, fileURLToPath(import.meta.resolve("@deepseek-ai/dsh-subprocess-local/runner")), "--"],
    runnerMode: "1", workerMode: "1",
  }]);
});
