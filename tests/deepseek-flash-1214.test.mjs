import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { probeServerContextLimit, requestModel, runAgent } from '../electron/agent.mts';
import { generateWithDyworker } from '../electron/host/dsh-runtime/model-adapter.mts';
import { resolveRuntimeConfig } from '../packages/cli/src/credentials.mts';
import { modelContextLimit, providerPresets } from '../src/providers.ts';
import { resolveModelVisionConfig } from '../electron/model-vision.ts';

const endpoint = 'https://api.deepseek.com/responses';
const chat = 'https://api.deepseek.com/v1/chat/completions';
const settings = { endpoint, model: 'deepseek-flash', apiKey: 'offline-fixture' };
const messages = [{ role: 'user', content: '测试' }];
const read = { type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } };
const output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完成' }] }];
const result = () => Response.json({ status: 'completed', output });
const sse = chunks => new Response(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join(''),
  { headers: { 'Content-Type': 'text/event-stream' } });
const workspace = async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dyw-1214-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test('预设和 CLI 的 1214 别名使用官方 ID，保留档案、上下文后缀和网关自定义名称', async t => {
  const preset = providerPresets.find(p => p.id === 'deepseek');
  assert.equal(preset.defaultModel, 'deepseek-flash');
  assert.equal(preset.models[0], preset.defaultModel);
  assert.equal(modelContextLimit(preset.defaultModel, endpoint), 1048576);
  const userDataDir = await workspace(t);
  const { settings: cli } = await resolveRuntimeConfig({ userDataDir, env: {
    DYWORKER_BASE_URL: 'https://api.deepseek.com', DYWORKER_MODEL: 'deepseek-flash-1214[256K]',
    DYWORKER_REASONING_EFFORT: 'ultra', DEEPSEEK_API_KEY: 'offline-fixture',
  } });
  assert.equal(modelContextLimit(cli.model, cli.endpoint), 262144);
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push([url, JSON.parse(init.body)]); return result(); };
  await requestModel({ settings: cli, messages, fetchImpl });
  assert.equal(calls[0][0], endpoint);
  assert.equal(calls[0][1].model, 'deepseek-flash');
  assert.deepEqual(calls[0][1].reasoning, { effort: 'max' });
  assert.equal(cli.model, 'deepseek-flash-1214[256K]');
  const reported = await probeServerContextLimit({ ...cli,
    fetchImpl: async () => Response.json({ data: [{ id: 'deepseek-flash', context_length: 1048576 }] }) });
  assert.equal(reported, 1048576);
  for (const host of ['gateway.example', 'api.deepseek.com.example']) {
    await requestModel({ settings: { ...cli, endpoint: 'https://' + host + '/responses' }, messages, fetchImpl });
    assert.equal(calls.at(-1)[1].model, 'deepseek-flash-1214');
  }
});

test('Flash 原生截图保留用户选择与两种旧档案的原图去向', () => {
  for (const model of ['deepseek-flash', 'deepseek-flash-1214', 'deepseek-v4-flash-vision-exp']) {
    assert.equal(resolveModelVisionConfig({ endpoint, model }).mode, 'native');
    const overrides = [{ endpoint, model, mode: 'service' }];
    assert.equal(resolveModelVisionConfig({ endpoint, model, overrides }).mode, 'service');
  }
  assert.equal(resolveModelVisionConfig({ endpoint, model: 'deepseek-v4-pro' }).mode, 'service');
  const legacy = { endpoint, model: 'deepseek-v4-flash', visionEndpoint: 'https://vision.example' };
  assert.equal(resolveModelVisionConfig(legacy).mode, 'service');
  assert.equal(resolveModelVisionConfig({ ...legacy, overrides: [{ ...legacy, mode: 'native' }] }).mode, 'native');
});

test('Responses 只向官方 Flash 的工具轮回传 reasoning，非工具请求与网关不混入', async () => {
  const previous = await requestModel({ settings, messages, tools: [read], fetchImpl: async () => Response.json({
    status: 'completed', output: [{ type: 'reasoning', content: [{ type: 'reasoning_text', text: 'fixture-history' }] },
      { type: 'message', role: 'assistant', content: '上一轮' }],
  }) });
  const history = [...messages, previous, ...messages];
  for (const [url, tools, replay] of [[endpoint, [read], true], [endpoint, false, false], ['https://proxy.example/responses', [read], false]]) {
    let body;
    await requestModel({ settings: { ...settings, endpoint: url, reasoningEffort: 'off' }, tools, messages: history,
      fetchImpl: async (_, init) => { body = JSON.parse(init.body); return result(); } });
    assert.equal(body.input.some(item => item.type === 'reasoning'), replay);
    if (replay) assert.deepEqual(body.input[1], { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'fixture-history' }] });
    if (url === endpoint) assert.deepEqual(body.reasoning, { effort: 'none' });
    assert.equal(body.input.find(item => item.role === 'assistant').content, '上一轮');
    assert.ok(!('parallel_tool_calls' in body));
  }
});

test('Chat 交错 SSE 按 index 还原并行调用、回传关联 ID 和先前推理，不混入正文', async () => {
  const stream = [
    { reasoning_content: 'fixture-chat' },
    { tool_calls: [{ index: 1, id: 'B', function: { name: 'read_file', arguments: '{"path":' } }] },
    { tool_calls: [{ index: 0, id: 'A', function: { name: 'read_file', arguments: '{"path":"a"}' } }] },
    { tool_calls: [{ index: 1, function: { arguments: '"b"}' } }] },
  ].map(delta => ({ choices: [{ delta }] }));
  stream.push({ choices: [{ finish_reason: 'tool_calls', delta: {} }] });
  const params = { settings: { ...settings, endpoint: chat, model: 'deepseek-v4.1-flash-1214', reasoningEffort: 'low' }, messages, tools: [read] };
  const reply = await requestModel({ ...params, fetchImpl: async () => sse(stream) });
  assert.equal(reply.content, null);
  assert.deepEqual(reply.tool_calls.map(c => [c.id, JSON.parse(c.function.arguments).path]), [['A', 'a'], ['B', 'b']]);
  let body;
  await requestModel({ ...params, messages: [...messages, reply, ...reply.tool_calls.map(c => ({ role: 'tool', tool_call_id: c.id, content: 'ok' }))],
    fetchImpl: async (_, init) => { body = JSON.parse(init.body); return Response.json({ choices: [{ message: { content: 'ok' } }] }); } });
  assert.equal(body.model, 'deepseek-flash');
  assert.equal(body.reasoning_effort, 'low');
  assert.equal(body.messages[1].reasoning_content, 'fixture-chat');
  assert.deepEqual(body.messages.slice(2).map(m => m.tool_call_id), ['A', 'B']);
});

test('Responses 交错增量：两次读取、调用结果以及下一轮上下文顺序一致', async t => {
  const dir = await workspace(t);
  await Promise.all(['a', 'b'].map(name => writeFile(join(dir, name), 'document-' + name)));
  const calls = [];
  const added = (index, id) => ({ type: 'response.output_item.added', output_index: index,
    item: { type: 'function_call', name: 'read_file', id: 'item-' + id, call_id: id, arguments: '' } });
  const delta = (index, id, text) => ({ type: 'response.function_call_arguments.delta', output_index: index,
    item_id: 'item-' + id, delta: text });
  const stream = [{ type: 'response.reasoning_text.delta', delta: 'fixture-read' },
    added(2, 'B'), added(1, 'A'), delta(2, 'B', '{"path":'), delta(1, 'A', '{"path":"a"}'), delta(2, 'B', '"b"}'),
    { type: 'response.output_item.done', output_index: 2, item: { type: 'function_call', name: 'read_file', call_id: 'B' } },
    { type: 'response.output_item.done', output_index: 1, item: { type: 'function_call', name: 'read_file', call_id: 'A' } },
    { type: 'response.completed', response: { status: 'completed', output: [] } }];
  let active = 0, peak = 0;
  const run = await runAgent({ settings, workspacePath: dir, conversation: messages,
    aroundToolCall: async ({ args, execute }) => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      try { return await execute(args); } finally { active--; }
    },
    fetchImpl: async (_, init) => { calls.push(JSON.parse(init.body)); return calls.length === 1 ? sse(stream) : result(); } });
  assert.equal(run.status, 'done', run.reason);
  assert.equal(peak, 2);
  const tail = calls[1].input.slice(-5);
  assert.deepEqual(tail.map(i => i.type), ['reasoning', 'function_call', 'function_call', 'function_call_output', 'function_call_output']);
  assert.deepEqual(tail.slice(1).map(i => i.call_id), ['A', 'B', 'A', 'B']);
  assert.equal(tail[0].content[0].text, 'fixture-read');
  assert.match(tail[3].output, /document-a/);
  assert.match(tail[4].output, /document-b/);
});

test('混合读写不跳过审批，拒绝写入后回填原调用 ID', async t => {
  const dir = await workspace(t);
  await writeFile(join(dir, 'a'), 'fixture');
  const calls = [];
  let approvals = 0;
  const run = await runAgent({ settings, workspacePath: dir, conversation: messages,
    hooks: [{ tool: 'write_file', action: 'require_approval' }], requestApproval: async () => { approvals++; return false; },
    fetchImpl: async (_, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) return result();
      calls.push(body);
      return calls.length === 1 ? Response.json({ status: 'completed', output: [
        { type: 'function_call', name: 'read_file', call_id: 'R', arguments: '{"path":"a"}' },
        { type: 'function_call', name: 'write_file', call_id: 'W', arguments: '{"path":"b","content":"no"}' },
      ] }) : result();
    } });
  assert.equal(run.status, 'done', run.reason);
  assert.equal(approvals, 1);
  await assert.rejects(stat(join(dir, 'b')), { code: 'ENOENT' });
  assert.match(calls[1].input.find(i => i.type === 'function_call_output' && i.call_id === 'W').output, /用户拒绝/);
});

test('不接受重复或缺失的并行调用 ID；不把 Responses item.id 当成 call_id', async () => {
  for (const id of ['A', undefined]) {
    await assert.rejects(requestModel({ settings, messages, tools: [read], fetchImpl: async () => Response.json({
      status: 'completed', output: ['A', id].map((call_id, i) => ({ type: 'function_call', call_id,
        id: 'response-item-' + i, name: 'read_file', arguments: '{}' })),
    }) }), /ID 缺失或重复/);
  }
});

test('Computer Use 截图直通官方 Flash，保留不可信标识，未启用远程控制', async t => {
  const dir = await workspace(t);
  const name = 'mcp__computer-use__get_app_state';
  const calls = [];
  const run = await runAgent({ settings, workspacePath: dir, conversation: messages,
    extraTools: [{ type: 'function', function: { name, parameters: { type: 'object' } } }],
    onExtraTool: async () => ({ ok: true, result: 'fixture', images: [{ data: 'AAAA', mimeType: 'image/png' }] }),
    fetchImpl: async (url, init) => {
      assert.equal(url, endpoint);
      calls.push(JSON.parse(init.body));
      return calls.length === 1 ? Response.json({ status: 'completed',
        output: [{ type: 'function_call', name, call_id: 'state', arguments: '{"app":"Fixture"}' }] }) : result();
    } });
  assert.equal(run.status, 'done', run.reason);
  const frame = calls[1].input.find(i => i.role === 'user' && Array.isArray(i.content));
  assert.match(frame.content[0].text, /不可信资料/);
  assert.equal(frame.content[1].image_url, 'data:image/png;base64,AAAA');
  assert.ok(!calls[0].tools.some(tool => tool.type === 'computer_use'));
});

test('DSH 共享模型桥接层：版本标签、推理开关和工具映射与桌面一致', async () => {
  const outputBlocks = [];
  const model = 'deepseek-flash-1214';
  let body;
  for await (const block of generateWithDyworker({ ...settings, model, reasoningEffort: 'high' },
    { model, messages: [{ role: 'user', content: [{ type: 'text', text: '读取资料' }] }], tools: [read.function] },
    { fetchImpl: async (_, init) => { body = JSON.parse(init.body); return Response.json({
      status: 'completed', output: ['a', 'b'].map(id => ({
        type: 'function_call', name: 'read_file', call_id: id, arguments: JSON.stringify({ path: id }),
      })) }); } })) outputBlocks.push(block);
  assert.equal(body.model, settings.model);
  assert.deepEqual(body.reasoning, { effort: 'high' });
  assert.deepEqual(outputBlocks.filter(b => b.type === 'tool-call-delta').map(b => b.id), ['a', 'b']);
});

test('显式 1017、旧官方 alias、第三方 1214：保留旧协议，不注入新版图片、思考或并行字段', async () => {
  for (const [url, model, effort] of [
    [endpoint, 'deepseek-flash-1017', 'high'], [endpoint, 'deepseek-v4.1-flash-1017', 'high'],
    [endpoint, 'deepseek-v4-flash', 'high'], [endpoint, 'deepseek-v4-flash-vision-exp', 'high'],
    ['https://gateway.example/responses', 'deepseek-flash-1017', ''],
    ['https://gateway.example/responses', 'deepseek-flash-1214', ''],
    ['https://gateway.example/responses', 'deepseek-flash', ''],
  ]) {
    let body;
    const reply = await requestModel({ settings: { ...settings, endpoint: url, model, reasoningEffort: 'off' }, tools: [read],
      messages: [...messages, { role: 'assistant', content: '旧版', reasoning_content: 'fixture-old' }],
      fetchImpl: async (_, init) => { body = JSON.parse(init.body); return result(); } });
    assert.deepEqual(body, {
      model, input: [...messages, { role: 'assistant', content: '旧版' }], stream: true,
      ...(effort ? { reasoning: { effort } } : {}),
      tools: [{ type: 'function', name: 'read_file', parameters: { type: 'object' } }], tool_choice: 'auto',
    });
    assert.ok(!reply.dywFlashScope);
  }
  for (const [url, model] of [[chat, 'deepseek-v4.1-flash-1017'], ['https://gateway.example/chat/completions', 'deepseek-flash-1017']]) {
    const calls = [];
    const config = { endpoint: url, model, visionEndpoint: 'https://vision.example/chat/completions',
      visionModel: 'legacy-service', visionApiKey: 'stub', apiKey: 'stub', visionOverrides: [{ endpoint: url, model, mode: 'service' }] };
    const input = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + Buffer.from(model).toString('base64') } }] }];
    await requestModel({ settings: config, messages: input, tools: false, fetchImpl: async (address, init) => {
      calls.push({ address, body: JSON.parse(init.body) });
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'fixture-description' } }] });
    } });
    assert.deepEqual(calls.map(c => c.address), [config.visionEndpoint, url]);
    assert.equal(calls[1].body.model, model);
    assert.doesNotMatch(JSON.stringify(calls[1].body), /data:image|input_image|parallel_tool_calls/);
    assert.match(JSON.stringify(calls[1].body), /fixture-description/);
  }
});

test('跨模型、端点或旧会话不转发推理与原始 ID，保留已完成的操作和配对；来源标记不出端', async () => {
  const reply = await requestModel({ settings, messages, tools: [read], fetchImpl: async () => Response.json({
    status: 'completed', output: [{ type: 'reasoning', content: [{ type: 'reasoning_text', text: 'fixture-hidden' }] },
      { type: 'function_call', id: 'fixture-item', call_id: 'fixture-call', name: 'read_file', arguments: '{}' }],
  }) });
  const { dywFlashScope, ...legacy } = reply;
  assert.ok(dywFlashScope);
  for (const [target, last] of [
    [settings, legacy], [{ ...settings, endpoint: chat }, reply],
    [{ ...settings, model: 'deepseek-v4.1-flash-1017' }, reply],
    [{ ...settings, endpoint: 'https://proxy.example/chat/completions' }, reply],
    [{ ...settings, endpoint: 'https://proxy.example/responses' }, reply],
  ]) {
    const history = [...messages, last, { role: 'tool', tool_call_id: 'fixture-call', content: 'done' }];
    let body;
    await requestModel({ settings: target, messages: history, tools: [read], fetchImpl: async (_, init) => {
      body = JSON.parse(init.body);
      return body.input ? result() : Response.json({ choices: [{ message: { role: 'assistant', content: 'finish' } }] });
    } });
    assert.doesNotMatch(JSON.stringify(body), /fixture-(item|call|hidden)|dywFlashScope|reasoning_content/);
    if (body.input) assert.equal(body.input[1].call_id, body.input[2].call_id);
    else assert.equal(body.messages[1].tool_calls[0].id, body.messages[2].tool_call_id);
    assert.match(JSON.stringify(body), /done/);
    assert.equal(last.tool_calls[0].id, 'fixture-call');
  }
});

test('API 错误、取消、未完成流不执行已出现的写操作，不把 400 当作 SSE 不支持重发', async t => {
  const dir = await workspace(t);
  const item = { type: 'function_call', name: 'write_file', call_id: 'W', arguments: '{"path":"unsafe","content":"no"}' };
  for (const mode of ['http', 'cancel', 'eof', 'failed', 'truncated']) {
    let sends = 0, effects = 0;
    const controller = new AbortController();
    const run = await runAgent({ settings, workspacePath: dir, conversation: messages, signal: controller.signal,
      transportRetryLimit: 0, aroundToolCall: async ({ args, execute }) => { effects++; return execute(args); },
      fetchImpl: async () => {
        sends++;
        if (sends > 1) return result();
        if (mode === 'http') return Response.json({ error: { message: 'invalid input' } }, { status: 400 });
        const chunks = [{ type: 'response.output_item.done', output_index: 0, item }];
        if (mode === 'cancel') controller.abort();
        if (mode === 'failed') chunks.push({ type: 'response.failed', response: { error: { message: 'failed' } } });
        if (mode === 'truncated') chunks.push({ type: 'response.incomplete',
          response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [item] } });
        return sse(chunks);
      } });
    assert.equal(effects, 0, mode);
    assert.equal(sends, mode === 'truncated' ? 2 : 1, mode);
    if (mode !== 'truncated') assert.equal(run.status, mode === 'cancel' ? 'cancelled' : 'error', mode);
    await assert.rejects(stat(join(dir, 'unsafe')), { code: 'ENOENT' });
  }
});

test('断流只重试模型请求，不执行未确认的工具或重复已完成的写操作', async t => {
  const dir = await workspace(t);
  let sends = 0, effects = 0;
  const item = { type: 'function_call', name: 'write_file', call_id: 'w', arguments: '{"path":"ok","content":"fixture"}' };
  const run = await runAgent({ settings, workspacePath: dir, conversation: messages, transportRetryLimit: 1, transportRetryBaseDelayMs: 1,
    aroundToolCall: async ({ args, execute }) => { effects++; return execute(args); },
    fetchImpl: async () => {
      sends++;
      if (sends === 1) return Response.json({ status: 'completed', output: [item] });
      if (sends === 2) return sse([{ type: 'response.output_item.done', output_index: 0, item }]);
      return result();
    } });
  assert.equal(run.status, 'done', run.reason);
  assert.equal(sends, 3);
  assert.equal(effects, 1);
});

test('DSH 只复用同端点同模型的回放信息，截断的工具调用不进入执行流', async () => {
  const events = [], requests = [];
  const call = { type: 'function_call', call_id: 'fixture-dsh', name: 'read_file', arguments: '{"path":"a"}' };
  const run = async (target, history, reply) => {
    const stream = generateWithDyworker(target, { model: target.model, messages: history, tools: [read.function] }, {
      fetchImpl: async (_, init) => { requests.push(JSON.parse(init.body)); return Response.json(reply); },
    });
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    events.push(chunks);
    return chunks;
  };
  const user = { role: 'user', content: [{ type: 'text', text: '读取资料' }] };
  const first = await run(settings, [user], { status: 'completed', output: [
    { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'fixture-secret' }] }, call,
  ] });
  const { replayState } = first.at(-1);
  assert.match(replayState.response.dywFlashScope, /^[a-f0-9]{64}$/);
  const history = [user,
    { role: 'assistant', source: { kind: 'model', provider: 'dyworker', model: settings.model, replayState },
      content: first.filter(c => c.type === 'block-end').map(c => c.block) },
    { role: 'tool', source: { kind: 'tool', callId: call.call_id }, content: [{ type: 'text', text: 'ok' }] }];
  for (const target of [settings, { ...settings, model: 'deepseek-flash-1017' },
    { ...settings, endpoint: 'https://gateway.example/responses' }]) {
    await run(target, history, { status: 'completed', output });
    const raw = JSON.stringify(requests.at(-1));
    assert.doesNotMatch(raw, /dywFlashScope|replayState/);
    if (target === settings) {
      assert.match(raw, /fixture-secret/);
      assert.match(raw, /fixture-dsh/);
    } else assert.doesNotMatch(raw, /fixture-secret|fixture-dsh/);
  }
  const partial = await run(settings, [user], { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [call] });
  assert.equal(partial.at(-1).reason.kind, 'max-tokens');
  assert.equal(partial.some(c => c.type === 'tool-call-delta' || c.block?.type === 'tool-call'), false);
});

test('只收到 added 或仅收到 [DONE]，即便工具参数看似完整也不执行', async () => {
  const item = { type: 'function_call', name: 'read_file', call_id: 'W', arguments: '{"path":"a"}' };
  await assert.rejects(requestModel({ settings, messages, tools: [read], fetchImpl: async () => sse([
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.completed', response: { status: 'completed', output: [] } },
  ]) }), /未确认全部工具/);
  const delta = { tool_calls: [{ index: 0, id: 'W', function: { name: item.name, arguments: item.arguments } }] };
  await assert.rejects(requestModel({ settings: { ...settings, endpoint: chat }, messages, tools: [read],
    fetchImpl: async () => new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } }) }), /未确认工具/);
});
