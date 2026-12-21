import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBrowserInput } from '../electron/browser-url.ts';
import { fetchPublicPage, isSafeBrowserUrl, isSafePublicUrl } from '../electron/agent/web-tools.mts';
import { browserIpcPlugin } from '../electron/host/plugins/browser-ipc.mts';

test('浏览器补全本机、内网及 IPv6 地址的 HTTP 协议', () => {
  for (const input of ['localhost:3000', '127.0.0.1:8000/path', '127.1:8080', '192.168.1.2:8080',
    'nas:8080', 'dev.test:3000', 'router.home.arpa', '[::1]:3000', 'localhost.:3000']) {
    assert.equal(normalizeBrowserInput(input), `http://${input}`);
  }
  assert.equal(normalizeBrowserInput('::1'), 'http://[::1]');
  assert.equal(normalizeBrowserInput('example.com/path'), 'https://example.com/path');
  assert.equal(normalizeBrowserInput('https://localhost:3000'), 'https://localhost:3000');
  assert.equal(isSafeBrowserUrl(normalizeBrowserInput('file:///etc/hosts')).ok, false);
});

test('内置浏览器入口允许本机和内网站点，公开网页读取提示改用浏览器', async () => {
  const handlers = new Map();
  browserIpcPlugin({ trustedHandle: (name, handler) => handlers.set(name, handler),
    isTrustedRendererUrl: url => url === 'file:///app/index.html' }).apply({});
  const open = handlers.get('browser:open');
  const event = { senderFrame: { url: 'file:///app/index.html' } };
  for (const url of ['http://localhost:3000/', 'http://127.0.0.1:3000/', 'http://[::1]:3000/', 'http://192.168.1.2:3000/']) {
    assert.equal(isSafeBrowserUrl(url).ok, true);
    assert.equal((await open(event, { url })).url, url);
    assert.equal(isSafePublicUrl(url).ok, false);
    await assert.rejects(fetchPublicPage(() => assert.fail('公开网页工具不应请求本机服务'), url), /browser__open/);
  }
  assert.equal((await open(event, { url: 'file:///etc/hosts' })).ok, false);
  assert.equal((await open({ senderFrame: { url: 'https://outside.example/' } }, { url: 'http://localhost:3000/' })).ok, false);
});
