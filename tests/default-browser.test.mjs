import test from "node:test";
import assert from "node:assert/strict";
import { defaultBrowserHint } from "../electron/desktop/default-browser.mts";
import { createMcpRuntime } from "../electron/desktop/mcp-runtime.mts";

test("macOS 使用应用目录名称，不泄露安装路径，缺失路径时尝试显示名", async () => {
  const handlers = {
    getApplicationInfoForProtocol: async () => ({path: "/Users/Example/Applications/Safari.app"}),
    getApplicationNameForProtocol: () => "Safari浏览器.app",
  };
  const hint = await defaultBrowserHint(handlers, "darwin");
  assert.match(hint, /"Safari"/);
  assert.doesNotMatch(hint, /Users|Example|Safari浏览器/);
  handlers.getApplicationInfoForProtocol = async () => { throw Error("unknown"); };
  handlers.getApplicationNameForProtocol = () => "Firefox.app";
  assert.match(await defaultBrowserHint(handlers, "darwin"), /"Firefox"/);
});

test("分别查询两类网址的默认浏览器，未知或异常值不猜测", async () => {
  const handlers = { getApplicationNameForProtocol: s => s === "http://" ? "firefox.desktop" : "Google Chrome" };
  assert.match(await defaultBrowserHint(handlers, "linux"), /HTTPS 为 "Google Chrome".*HTTP 为 "firefox"/);
  for (const value of ["", "bad\nname", "C:\\Users\\browser.exe"]) {
    const hint = await defaultBrowserHint({ getApplicationNameForProtocol: () => value }, "win32");
    assert.match(hint, /系统默认浏览器为 未知/);
  }
});

test("新任务重新读取默认浏览器，两种桌面工具均收到名称，不改写原工具", async () => {
  for (const official of [true, false]) {
    const action = official ? "cua_run_code" : "list_apps";
    let current = "Safari";
    const tools = [{type:"function", function:{name:"mcp__computer-use__" + action, description:"original"}}];
    const runtime = createMcpRuntime({
      mcpShuttingDown: false,
      protocolHandlers: {getApplicationNameForProtocol: () => current},
      computerUseRuntime: {definitions: async () => official ? [] : tools},
      officialCuaHost: official ? {isSupported: () => true, definitions: async () => tools} : null,
    });
    assert.match((await runtime.mcpExtraTools({}))[0].function.description, /"Safari"/);
    current = "Microsoft Edge";
    const next = (await runtime.mcpExtraTools({}))[0].function.description;
    assert.match(next, /"Microsoft Edge"/);
    assert.doesNotMatch(next, /Safari/);
    assert.equal(tools[0].function.description, "original");
  }
});
