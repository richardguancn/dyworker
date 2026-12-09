#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const [major, minor] = process.versions.node.split(".").map((n) => Number(n) || 0);
if (major < 22 || (major === 22 && minor < 18)) {
  process.stderr.write(
    `[dyw] 需要 Node.js >= 22.18（当前为 ${process.versions.node}），请升级 Node.js 后重试。\n`,
  );
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const builtEntry = path.resolve(here, "../dist/packages/cli/src/index.mjs");
const devEntry = path.resolve(here, "../src/index.mts");
const entry = existsSync(builtEntry) ? builtEntry : devEntry;

if (!existsSync(entry)) {
  process.stderr.write(`[dyw] 找不到 CLI 入口文件：${builtEntry}\n`);
  process.exit(1);
}

const { runCli } = await import(pathToFileURL(entry).href);
const code = await runCli(process.argv.slice(2));
const exitCode = typeof code === "number" && Number.isInteger(code) ? code : 0;
process.exitCode = exitCode;
// 兜底防止已脱离的守护进程或遗留句柄阻止 CLI 进程退出
setTimeout(() => process.exit(exitCode), 50).unref();
