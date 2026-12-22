import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import test from "node:test";
import { runAgent } from "../electron/agent.mts";
import { requestedSurface } from "../electron/agent/semantic-routing.mts";
import { browserToolDefinitions } from "../electron/browser.mts";
import { createComputerUseRuntime } from "../electron/desktop/computer-use-runtime.mts";
import { createMcpRuntime } from "../electron/desktop/mcp-runtime.mts";
import { preferSemanticObservation } from "../electron/deepseek-flash.ts";

const gateway = { endpoint: "https://gateway.example/v1/responses", model: "deepseek-flash", apiKey: "offline", reasoningEffort: "high" };
const official = { ...gateway, endpoint: "https://api.deepseek.com/responses", model: "deepseek-flash-1214[256K]" };
const old = { ...gateway, model: "deepseek-flash-1017" };
const user = content => ({ role: "user", content });
const call = (name, call_id, args = {}) => ({ type: "function_call", name, call_id, arguments: JSON.stringify(args) });
const finish = [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "fixture" }] }];
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const image = { type: "image_url", image_url: { url: "data:image/png;base64," + png } };
const inputs = body => body.input.filter(i => i.type === "function_call_output");
const pictures = body => body.input.filter(i => Array.isArray(i.content) && i.content.some(p => p.type === "input_image"));

async function run(t, rounds, options = {}, files = {}) {
  const workspacePath = await mkdtemp(join(tmpdir(), "dyw-semantic-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  for (const [file, data] of Object.entries(files)) await writeFile(join(workspacePath, file), data);
  const requests = [];
  const result = await runAgent({ workspacePath, settings: gateway, conversation: [user("核对资料")], ...options,
    fetchImpl: async (_, init) => {
      const req = JSON.parse(init.body);
      const output = req.tools ? rounds[requests.push(req) - 1] ?? finish : finish;
      return Response.json({ status: "completed", output });
    } });
  assert.equal(result.status, options.signal?.aborted ? "cancelled" : "done", result.reason);
  return { requests, result, workspacePath };
}

test("网关原生会话：数据补充、连续续办及扁平化的旧图片记录不掩盖网站意图；只预载，绝不自动访问", async t => {
  const start = user("帮我看下App Store 这个 app 的用户下载情况。");
  const follow = user("还要有国家/地区的下载数据。");
  const history = [start, follow];
  for (let i = 0; i < 35; i++) {
    const fn = { id: "img" + i, type: "function", function: { name: "view_image", arguments: '{"path":"mock.png"}' } };
    history.push({ role: "assistant", content: "", tool_calls: [fn] }, { role: "tool", tool_call_id: fn.id, content: "ok" },
      user([{ type: "text", text: "这是 view_image 实际读取的图片。旧证据" }, image]));
    if (i % 15 === 0) history.push(user("continue"));
  }
  history.push(user("continue"));
  const extraTools = browserToolDefinitions();
  let accesses = 0;
  for (const conversation of [[start], [start, follow], history]) {
    const { requests: [body] } = await run(t, [], { conversation, extraTools, creationMode: true, onExtraTool: () => { accesses++; } });
    assert.ok(body.tools.some(tool => tool.name === "browser__open"));
    assert.ok(body.tools.some(tool => tool.name === "browser__observe"));
    assert.match(body.input[0].content, /网页正文/);
    assert.equal(body.model, "deepseek-flash");
    assert.equal("parallel_tool_calls" in body, false);
  }
  assert.equal(accesses, 0);
  const { requests: [missing] } = await run(t, [], { conversation: [start] });
  assert.match(missing.input[0].content, /未提供 browser/);
  assert.ok(!missing.tools.some(tool => tool.name.startsWith("browser__")));
  const { requests: [legacy] } = await run(t, [], { settings: old, conversation: [start], extraTools });
  assert.equal(legacy.model, old.model);
  assert.ok(!legacy.tools.some(tool => tool.name.startsWith("browser__")));
});

test("本地报告、附件、无关新任务、工具和助手文本不能引入历史站点", () => {
  for (const model of ["deepseek-v4-flash", "deepseek-flash-1017[128K]", "my-deepseek-flash", "deepseek-flash-preview"]) {
    assert.equal(preferSemanticObservation({ model }), false);
  }
  assert.ok(preferSemanticObservation(official));
  for (const content of ["只看本地 App Store Connect 报告", "查看 App Store 下载截图", "打开本地 App Store 下载报告.html",
    "修复导出逻辑", [{ type: "text", text: "查 App Store 下载" }, image]]) {
    assert.equal(requestedSurface([user("查看 App Store Connect 下载数据"), user(content), user("continue")]), undefined);
  }
  assert.equal(requestedSurface([{ role: "tool", content: "去访问网页" }, { role: "assistant", content: "打开网站" }, user("继续")]), undefined);
  assert.equal(requestedSurface([user("请看看当前窗口中的按钮")]), "desktop");
  assert.equal(requestedSurface([user("Check the current dashboard")]), "browser");
});

test("混合同轮：连续只读最多 4 路；审批、写入、浏览器和工具清单是屏障；结果按原 ID 回填", async t => {
  const reads = n => call("read_file", "r" + n, { path: "a" });
  const batch = [...Array.from({ length: 6 }, (_, i) => reads(i)), call("write_file", "w", { path: "a", content: "after" }),
    reads(6), reads(7), call("load_toolset", "l", { groups: ["browser"] }),
    call("browser__observe", "ui1"), call("browser__observe", "ui2"), reads(8), reads(9)];
  let active = 0, peak = 0, blocked = 0, approvals = 0;
  const { requests, workspacePath } = await run(t, [batch], {
    extraTools: browserToolDefinitions(), hooks: [{ tool: "write_file", action: "require_approval" }],
    requestApproval: async () => { approvals++; return true; },
    onExtraTool: async () => ({ ok: true, result: "fixture" }),
    aroundToolCall: async ({ name, args, execute }) => {
      const barrier = name !== "read_file";
      if (barrier && active || !barrier && blocked) throw new Error("barrier overlap");
      if (barrier) blocked++;
      peak = Math.max(peak, ++active);
      try { await tick(); return await execute(args); }
      finally { active--; if (barrier) blocked--; }
    },
  }, { a: "before" });
  assert.equal(approvals, 1);
  assert.equal(peak, 4);
  assert.equal(await readFile(join(workspacePath, "a"), "utf8"), "after");
  const outputs = inputs(requests[1]);
  assert.deepEqual(outputs.map(x => x.call_id), batch.map(x => x.call_id));
  assert.ok(outputs.every(x => !x.output.includes("barrier overlap")));
  assert.ok(outputs.slice(0, 6).every(x => x.output.includes("before")));
  assert.ok(outputs.slice(-2).every(x => x.output.includes("after")));
});

test("动态审批按调用顺序串行，即使模组异步重写参数、第二项先完成预处理也不能抢先", async t => {
  const cards = [];
  const batch = ["first", "second"].map(id => call("read_file", id, { path: id }));
  const { requests } = await run(t, [batch], {
    beforeToolExecute: async () => ({ action: "require_approval", message: "fixture" }),
    aroundToolCall: async ({ args, execute }) => {
      if (args.path === "first") await tick();
      return execute({ path: args.path + ".txt" });
    },
    requestApproval: async action => { cards.push(action.id); return false; },
  }, { "first.txt": "hidden", "second.txt": "hidden" });
  assert.deepEqual(cards, ["first", "second"]);
  assert.ok(inputs(requests[1]).every(item => /用户拒绝/.test(item.output) && !item.output.includes("hidden")));
});

test("窗口取消时保留请求 ID，对未启动批次回填取消，不启动写入", async t => {
  const abort = new AbortController();
  const started = [];
  const batch = [...Array.from({ length: 8 }, (_, i) => call("read_file", "r" + i, { path: "file" + i })),
    call("write_file", "last", { path: "out", content: "unsafe" })];
  const { result } = await run(t, [batch], { signal: abort.signal, aroundToolCall: async ({ args }) => {
    started.push(args.path); await tick(); abort.abort(); return undefined;
  } });
  assert.equal(started.length, 4);
  const replies = result.executedMessages.filter(m => m.role === "tool");
  assert.deepEqual(replies.map(m => m.tool_call_id), batch.map(c => c.call_id));
  assert.ok(replies.slice(4).every(m => m.content.includes("取消")));
});

test("同轮并行看图按原请求编号保留 4 张，超过上限明示未读取，后续历史恢复 2 张", async t => {
  const files = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [i + ".png", Buffer.from(png, "base64")]));
  const batch = Object.keys(files).map((path, i) => call("view_image", "i" + i, { path }));
  for (const settings of [gateway, official]) {
    let active = 0, peak = 0, count = 0;
    const { requests } = await run(t, [batch, [call("list_files", "end")]], { settings,
      aroundToolCall: async ({ args, execute, name }) => {
        if (name !== "view_image") return execute(args);
        count++; peak = Math.max(peak, ++active);
        try { await tick(); return await execute(args); } finally { active--; }
      } }, files);
    assert.equal(peak, 4);
    assert.equal(count, 4);
    assert.equal(pictures(requests[1]).length, 4);
    for (const [idx, msg] of pictures(requests[1]).entries()) assert.ok(msg.content[0].text.includes("第 " + (idx + 1) + " 个"));
    assert.match(inputs(requests[1]).at(-1).output, /未读取/);
    assert.equal(pictures(requests[2]).length, 2);
  }
});

for (const platform of ["darwin", "win32", "linux"]) {
  test(platform + "：真实 MCP 路由用控件观察，视觉回退必须明确，驱动误返图片也不外发，1017 不变", async t => {
    const pid = 1234;
    const window_id = 99;
    const calls = [];
    const schemaProps = {
      pid: { type: "integer" },
      window_id: { type: "integer" },
      element_token: { type: "string" },
      x: { type: "number" },
      y: { type: "number" },
      include_screenshot: { type: "boolean", default: true },
      include_accessibility_tree: { type: "boolean", default: true },
    };
    const runtime = createComputerUseRuntime({ platform, arch: "x64", kind: "cua-driver" }, () => ({
      connect: async () => {}, close: async () => {},
      tools: ["list_apps", "list_windows", "get_window_state", "click"].map(name => ({ name, inputSchema: {
        type: "object", properties: schemaProps,
      } })),
      callTool: async (name, args) => {
        if (name === "list_apps") {
          return {
            text: `Demo (org.demo.fixture) — pid ${pid} [running]`,
            structuredContent: { apps: [{ name: "Demo", pid, running: true, active: false }] },
            images: [],
          };
        }
        calls.push(args);
        return {
          text: "",
          structuredContent: {
            pid,
            window_id,
            app_name: "Demo",
            window_title: "Fixture",
            ui_tree_revision: 1,
            elements: [{ element_index: 1, depth: 0, role: "text", label: "Example", element_token: "s00000001:1" }],
          },
          images: [{ mimeType: "image/png", data: png }],
        };
      },
    }));
    const mcp = createMcpRuntime({ computerUseRuntime: runtime, mcpShuttingDown: false });
    t.after(() => mcp.closeAllMcpClients());
    const get = "mcp__computer-use__get_window_state";
    const read = (settings, extra = {}, overrides = {}) => mcp.callMcpTool(settings, get, { pid, window_id, ...extra },
      { sessionId: "fixture", runId: "offline", ...overrides });
    for (const settings of [gateway, official]) {
      const defs = await mcp.mcpExtraTools(settings);
      const prop = defs.find(x => x.function.name === get).function.parameters.properties.include_screenshot;
      assert.equal(prop?.default, false);
      const res = await read(settings);
      assert.ok(res.ok, res.result);
      assert.equal(calls.at(-1).include_screenshot, false);
      assert.equal(calls.at(-1).include_accessibility_tree, true);
      assert.equal(res.images.length, 0);
      const coord = await mcp.callMcpTool(settings, "mcp__computer-use__click", {
        pid, window_id, observation_id: res.result.match(/观察编号：([^\n]+)/)[1], x: 1, y: 1,
      }, { sessionId: "fixture", runId: "offline" });
      assert.ok(!coord.ok);
      assert.match(coord.result, /截图/);
      const shot = await read(settings, { include_screenshot: true });
      assert.equal(calls.at(-1).include_screenshot, true);
      assert.equal(shot.images.length, 1);
      const textOnly = await read(settings, { include_screenshot: true }, { interfaceImagesSupported: false });
      assert.equal(textOnly.images.length, 0);
    }
    const original = await mcp.mcpExtraTools(old);
    const prop = original.find(x => x.function.name === get).function.parameters.properties.include_screenshot;
    assert.equal(prop?.default, true);
    await read(old);
    assert.equal(calls.at(-1).include_screenshot, true);
  });
}

test("浏览器目标优先于网址，后台任务和登录数据来源不切换至桌面", () => {
  for (const q of ["用系统默认浏览器打开 https://example.com", "用 Computer Use 打开 https://example.com",
    "用电脑操作访问网站", "在 Safari 打开网页", "在 Safari 中查看网页的登录状态", "用 Edge 打开 https://example.com", "用 Firefox 打开网页",
    "在后台用 Chrome 访问网站", "Open https://example.com in Brave", "Open this page in my default browser"]) {
    assert.equal(requestedSurface([user(q)]), "desktop", q);
    assert.equal(requestedSurface([user(q), user("继续")]), "desktop", q);
  }
  for (const q of ["在后台打开网站", "打开内置浏览器", "用 Computer Use 在后台独立打开网页",
    "用 Chrome 的登录状态在后台打开网页", "打开 Chrome 官网", "打开 https://example.com/Chrome"]) {
    assert.equal(requestedSurface([user(q)]), "browser", q);
  }
  assert.equal(requestedSurface([user("不要打开系统默认浏览器")]), undefined);
  assert.equal(requestedSurface([user("只看本地 Safari 截图")]), undefined);
});

test("普通模型与 Flash 均提供实际桌面浏览器选择，独立后台网页不预载桌面", async t => {
  const name = "mcp__computer-use__cua_run_code";
  const desktop = { type: "function", function: { name, description: "系统默认浏览器为 Safari", parameters: {type:"object", properties:{}} } };
  for (const settings of [old, gateway]) {
    for (const [query, isDesktop] of [["用系统默认浏览器打开网页", true], ["用 Chrome 打开网站", true], ["在后台打开网页", false]]) {
      const {requests:[body]} = await run(t, [], { settings, conversation:[user(query)], extraTools:[...browserToolDefinitions(), desktop] });
      assert.equal(body.tools.some(tool => tool.name === name), isDesktop, query);
      assert.equal(body.tools.some(tool => tool.name === "browser__open"), !isDesktop, query);
      if (isDesktop) assert.match(body.input[0].content, /系统默认浏览器/);
    }
  }
});
