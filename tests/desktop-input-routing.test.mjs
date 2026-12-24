import assert from "node:assert/strict";
import test from "node:test";
import { createComputerUseRuntime } from "../electron/desktop/computer-use-runtime.mts";
import { createMcpRuntime } from "../electron/desktop/mcp-runtime.mts";

const prefix = "mcp__computer-use__";
const scope = { runId: "input-guard", sessionId: "desktop" };

for (const platform of ["darwin", "win32", "linux"]) {
  test(platform + " 桌面 MCP：锁定窗口后台投递，仅读取可用，复核后切到前台也不会输入", async t => {
    const pid = 123;
    const window_id = 99;
    let activePid = 123;
    const sent = [];
    const schemaProps = {
      pid: { type: "integer" },
      window_id: { type: "integer" },
      element_token: { type: "string" },
      value: { type: "string" },
      text: { type: "string" },
      keys: { type: "array", items: { type: "string" } },
      scope: { type: "string" },
      delivery_mode: { type: "string" },
    };
    const tools = ["list_apps", "list_windows", "get_window_state", "click", "type_text", "hotkey", "set_value"].map(name => ({
      name,
      inputSchema: { type: "object", properties: schemaProps },
    }));
    const mock = () => ({
      tools,
      connect: async () => {},
      close: async () => {},
      callTool: async (name, input) => {
        if (name === "list_apps") {
          return {
            text: "",
            structuredContent: {
              apps: [
                { name: "Editor", pid: 123, running: true, active: activePid === 123 },
                { name: "DYWorker", pid: 456, running: true, active: activePid === 456 },
              ],
            },
            images: [],
          };
        }
        if (name === "get_window_state") {
          return {
            text: "",
            structuredContent: {
              pid,
              window_id,
              app_name: "Editor",
              window_title: "Editor",
              ui_tree_revision: 1,
              elements: [{ element_index: 1, depth: 0, role: "text field", label: "Label", element_token: "s00000001:1" }],
            },
            images: [],
          };
        }
        sent.push({ name, input });
        if (name === "set_value") {
          return { text: "ok", images: [], structuredContent: { effect: "confirmed", evidence: [{ kind: "value_readback" }] } };
        }
        return { text: "ok", images: [] };
      },
    });

    // 默认不开启 DYWORKER_CUA_ALLOW_SHARED_INPUT：不暴露 foreground 参数，且强制拦截桌面级与切窗/剪贴板热键
    const cuDefault = createComputerUseRuntime({ platform, arch: "x64", kind: "cua-driver" }, mock);
    const defsDefault = await cuDefault.definitions();
    assert.ok(defsDefault.some(d => d.function.name === prefix + "type_text"));
    assert.ok(!defsDefault.some(d => d.function.parameters.properties.foreground));
    assert.ok(!defsDefault.some(d => d.function.parameters.properties.delivery_mode));
    assert.ok(!defsDefault.some(d => d.function.parameters.properties.scope));

    const cu = createComputerUseRuntime({ platform, arch: "x64", kind: "cua-driver", env: {} }, mock);
    const host = createMcpRuntime({ mcpShuttingDown: false, computerUseRuntime: cu });
    t.after(async () => {
      await cuDefault.stopAll();
      await host.closeAllMcpClients();
    });

    const call = (name, args, extra) => host.callMcpTool({}, prefix + name, args, { ...scope, ...extra });
    const observe = async () => {
      const state = await call("get_window_state", { pid, window_id, include_screenshot: false });
      assert.ok(state.ok, state.result);
      const observation_id = /观察编号：([^\n]+)/.exec(state.result)?.[1];
      assert.ok(observation_id);
      return { pid, window_id, observation_id, element_token: "s00000001:1", value: "fixture" };
    };

    // 1. 目标正在前台活跃操作：get_window_state 只读放行，但复核与写入均被阻止
    const first = await observe();
    const review = args => call("get_window_state", args, { review: true, reviewAction: { name: "set_value", args } });
    assert.ok((await review(first)).preflightFailed);
    assert.equal((await call("set_value", first)).ok, false);

    // 2. 切回 DYWorker 后观察与复核通过，但正式派发前用户又切回目标应用：二次拦截不输入
    activePid = 456;
    const second = await observe();
    const approved = await review(second);
    assert.ok(approved.ok, approved.result);
    activePid = 123;
    assert.equal((await call("set_value", second)).ok, false);
    assert.equal(sent.length, 0);

    // 3. 拦截显式切前台/全局桌面注入以及剪贴板/切窗快捷键
    activePid = 456;
    const obs3 = await observe();
    assert.equal((await call("click", { ...obs3, foreground: true })).ok, false);
    assert.equal((await call("click", { ...obs3, scope: "desktop" })).ok, false);
    assert.equal((await call("hotkey", { pid, window_id, observation_id: obs3.observation_id, keys: ["cmd", "c"] })).ok, false);
    assert.equal((await call("hotkey", { pid, window_id, observation_id: obs3.observation_id, keys: ["alt", "tab"] })).ok, false);
    assert.equal(sent.length, 0);

    // 4. 目标始终在后台：click 与 set_value 成功派发，底层强制锁定 background + scope="window"
    const clickRes = await call("click", { pid, window_id, observation_id: obs3.observation_id, element_token: "s00000001:1" });
    assert.ok(clickRes.ok, clickRes.result);
    assert.equal(sent[0].input.delivery_mode, "background");
    assert.equal(sent[0].input.scope, "window");

    const obs4 = await observe();
    const finished = await call("set_value", obs4);
    assert.ok(finished.ok, finished.result);
    assert.deepEqual(sent.map(item => item.name), ["click", "set_value"]);
  });
}
