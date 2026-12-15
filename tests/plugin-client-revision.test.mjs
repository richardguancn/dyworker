import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { createPackage } from "@electron/asar";
import { pluginClientRevision } from "../electron/host/plugin-client-revision.mts";

const require = createRequire(import.meta.url);

test("普通热更新使用精确文件代次：同大小、同 mtime 的替换仍会换代", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-client-file-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "client.js");
  const next = path.join(dir, "next.js");
  const time = new Date("2026-01-01T00:00:00Z");
  await fs.writeFile(file, "// A\n");
  await fs.utimes(file, time, time);
  const before = pluginClientRevision(file);
  assert.equal(pluginClientRevision(file), before);
  await fs.writeFile(next, "// B\n");
  await fs.utimes(next, time, time);
  await fs.rename(next, file);
  assert.notEqual(pluginClientRevision(file), before);
});

test("真实 Electron ASAR：多次读取保持相同代次，同尺寸的不同脚本不混用", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dyw-client-asar-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, "package");
  await fs.mkdir(input);
  await fs.writeFile(path.join(input, "a.js"), "// A\n");
  await fs.writeFile(path.join(input, "b.js"), "// B\n");
  const asar = path.join(dir, "app.asar");
  await createPackage(input, asar);
  const revisionUrl = new URL("../electron/host/plugin-client-revision.mts", import.meta.url).href;
  execFileSync(require("electron"), ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import { pluginClientRevision } from ${JSON.stringify(revisionUrl)};
    const a = ${JSON.stringify(path.join(asar, "a.js"))};
    const b = ${JSON.stringify(path.join(asar, "b.js"))};
    const first = pluginClientRevision(a);
    assert.equal(readFileSync(a, "utf8"), "// A\\n");
    assert.equal(pluginClientRevision(a), first);
    assert.equal(pluginClientRevision(a), first);
    assert.notEqual(pluginClientRevision(b), first);
  `], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, timeout: 15000, stdio: "pipe" });
});
