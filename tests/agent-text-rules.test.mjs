// 把文档里“靠文字约定”的架构规则变成会失败的检查。
// 来源：docs/architecture.md 的「新增一个能力域」「插件工具的受管链路」、
//       electron/host/services/storage.mts 顶部注释里的目录穿越承诺。
// 这些规则此前只写在文字里，代码走样时没人会发现。
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

async function walk(dir, filter, out = [], rel = "") {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "vendor" || entry.name === "dist") continue;
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await walk(path.join(dir, entry.name), filter, out, r);
    else if (filter(entry.name)) out.push(r);
  }
  return out;
}

test("架构约定：领域模块不 import electron，只有壳层可以", async () => {
  const files = await walk(path.join(root, "electron"), (n) => /\.mts$/.test(n));
  // 壳层 = 主入口 + 桌面/浏览器运行时（本来就负责 Electron 对象），其余一律视为领域模块
  const shell = new Set([
    "main.mts",
    "desktop/window-runtime.mts",
    "desktop/browser-runtime.mts",
  ]);
  const offenders = [];
  for (const file of files) {
    if (shell.has(file)) continue;
    const source = await fs.readFile(path.join(root, "electron", file), "utf8");
    if (/from\s+["']electron["']|from\s+["']electron\/|require\(\s*["']electron["']\s*\)/.test(source)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `以下领域模块直接依赖 electron，平台能力应改为注入：${offenders.join(", ")}`);
  // 反向约束：壳层白名单不能悄悄扩大。新增壳层文件必须显式改这里。
  for (const file of shell) {
    assert.ok(files.includes(file), `壳层白名单里的 ${file} 已不存在，请从白名单移除`);
  }
});

test("架构约定：有清理动作的服务把停机 promise 交给 ctx.effect", async () => {
  // 文档：disposer 要 return 异步停机 promise，否则 disposeHost 不会等它跑完。
  // 这里只查“写了 async disposer 却没把它交给 ctx.effect”的明显漏法。
  const dir = path.join(root, "electron/host/services");
  const offenders = [];
  for (const file of await fs.readdir(dir)) {
    if (!file.endsWith(".mts")) continue;
    const source = await fs.readFile(path.join(dir, file), "utf8");
    // 发现 () => async () => {...} 形式的 disposer，必须作为 ctx.effect 的实参出现
    const asyncDisposer = /\(\)\s*=>\s*async\s*\(\)\s*=>/.test(source);
    const passedToEffect = /ctx\.effect\(\s*\(\)\s*=>\s*async\s*\(\)\s*=>/.test(source);
    if (asyncDisposer && !passedToEffect) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `异步停机函数没有交给 ctx.effect，disposeHost 不会等它：${offenders.join(", ")}`);
});

test("插件存储：相对路径不能逃出插件数据目录", async (t) => {
  const { StorageService } = await import("../electron/host/services/storage.mts");
  const { Context } = await import("@deepseek-ai/cordis");
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-storage-lint-"));
  t.after(() => fs.rm(userData, { recursive: true, force: true }).catch(() => {}));
  const pluginRoot = path.join(userData, "plugins", "data");

  const ctx = new Context();
  const service = new StorageService(ctx, { root: pluginRoot, hostDir: userData });
  await ctx.fiber.await();

  // 正常相对名落在插件目录内
  assert.equal(service.resolve("state.json"), path.join(pluginRoot, "state.json"));
  assert.equal(service.resolve("nested/a/b.json"), path.join(pluginRoot, "nested/a/b.json"));

  // 穿越到插件目录之外：一律拒绝
  for (const bad of ["../settings.json", "../../secret.key", "a/../../b.json", "./../x", "a/b/../../../x", "nested/../../outside.json"]) {
    assert.throws(() => service.resolve(bad), /越界/, `应拒绝：${bad}`);
  }
  // 注意：....//x 不是穿越——它是一个名为 .... 的目录，仍在插件目录内，应当放行。
  // 把这类写进拒绝名单会得到“测试失败但代码没错”的假警报。
  assert.equal(service.resolve("....//x"), path.join(pluginRoot, "....", "x"));
  // Windows 风格分隔符在 POSIX 上不是分隔符：会落成一个文件名，仍在目录内，不构成越界；
  // 在 Windows 上则是真正的分隔符，必须按越界拒绝。
  if (process.platform === "win32") {
    assert.throws(() => service.resolve("..\\..\\x"), /越界/);
  } else {
    assert.equal(service.resolve("..\\..\\x"), path.join(pluginRoot, "..\\..\\x"));
  }
  // 绝对路径：只允许 userData 内
  assert.equal(service.resolve(path.join(userData, "settings.json")), path.join(userData, "settings.json"));
  assert.throws(() => service.resolve(path.join(os.tmpdir(), "elsewhere.json")), /越界/);
  // 绝对路径的边界是宿主目录 userData：userData 之外一律拒绝，包括同前缀的兄弟目录
  const siblingOfUserData = path.join(`${userData}-backup`, "x.json");
  assert.throws(() => service.resolve(siblingOfUserData), /越界/, "userData 的同前缀兄弟目录必须判为越界");
  // 宿主目录内的其他子目录是允许的（迁移期插件可显式读宿主文件），这一点与相对名不同：
  // 相对名只能落在插件数据根内，绝对名可以落在宿主目录内任何位置。
  assert.equal(service.resolve(path.join(userData, "plugins-backup", "x.json")), path.join(userData, "plugins-backup", "x.json"));
  // 空名字
  assert.throws(() => service.resolve(""), /需要文件名/);
});
