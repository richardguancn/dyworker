// 先构建 Electron 并在 5179 启动 Vite；真实 webview 使用独立临时资料目录和本地长网页。
import { app, BrowserWindow, ipcMain } from 'electron';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { browserIpcPlugin } from '../dist/electron/host/plugins/browser-ipc.mjs';

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check, description) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(`等待超时：${description}`);
}

async function main() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dyw-browser-layout-'));
  app.setPath('userData', profile);
  app.on('window-all-closed', () => {});
  await app.whenReady();
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited');

  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>Long page</title><style>
      body{margin:0;font:24px system-ui}.section{height:100px;padding:12px;box-sizing:border-box;background:#bde8ff;border-bottom:2px solid #18749d}
      .section:nth-child(even){background:#d1f1ce}
      </style>${Array.from({ length: 40 }, (_, i) => `<div class="section">Section ${i + 1}</div>`).join('')}`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const preload = path.join(profile, 'test-preload.cjs');
  await fs.writeFile(preload, `const { contextBridge, ipcRenderer } = require('electron');
    contextBridge.exposeInMainWorld('testOpenBrowser', payload => ipcRenderer.invoke('browser:open', payload));`);
  browserIpcPlugin({
    trustedHandle: (name, handler) => { if (name === 'browser:open') ipcMain.handle(name, handler); },
    isTrustedRendererUrl: origin => origin === 'http://127.0.0.1:5179/',
  }).apply({});
  const win = new BrowserWindow({ show: false, focusable: false, opacity: 0, width: 1440, height: 900,
    webPreferences: { preload, webviewTag: true, backgroundThrottling: false } });
  win.setIgnoreMouseEvents(true);
  const run = code => win.webContents.executeJavaScript(code);

  try {
    await win.loadURL('http://127.0.0.1:5179/');
    await waitFor(() => run("Boolean(document.querySelector('.reference-layout'))"), '应用加载');
    await run(`(async () => {
      window.__settingsStore.getState().setPlatform(${JSON.stringify(process.platform)});
      document.querySelector('.identity-backdrop button')?.click();
      window.__layoutStore.setState({sidebarOpen: true, toolPanelWidth: 602});
      const browser = await import('/src/state/browserActions.ts');
      browser.openBrowserTab();
    })()`);

    async function openAddress(address, expectedUrl) {
      await run(`(async () => {
        const browser = await import('/src/state/browserActions.ts');
        window.dyworker = { openBrowser: window.testOpenBrowser };
        try { await browser.openBrowserUrl(${JSON.stringify(address)}); }
        finally { delete window.dyworker; }
      })()`);
      await waitFor(() => run(`(() => {
        try { return document.querySelector('.browser-tab-page.active webview')?.getURL() === ${JSON.stringify(expectedUrl)}; }
        catch { return false; }
      })()`), `本地网页加载 ${address}`);
    }
    await openAddress(`localhost:${server.address().port}`, `http://localhost:${server.address().port}/`);
    await openAddress(`127.0.0.1:${server.address().port}`, url);

    async function measure() {
      return run(`(async () => {
        const content = document.querySelector('.browser-content').getBoundingClientRect();
        const view = document.querySelector('.browser-tab-page.active webview');
        const rect = view.getBoundingClientRect();
        const guest = await view.executeJavaScript('({width:innerWidth,height:innerHeight,scrollHeight:document.documentElement.scrollHeight})');
        return { contentWidth:content.width, viewWidth:rect.width, guestWidth:guest.width,
          contentHeight:content.height, viewHeight:rect.height,
          bottomGap:content.bottom-rect.bottom, guestHeight:guest.height,
          pageHeight:guest.scrollHeight, zoom:await view.getZoomFactor() };
      })()`);
    }

    async function check(label, reservedHeight) {
      await waitFor(async () => {
        try {
          const size = await measure();
          return size.viewHeight > 200 && Math.abs(size.bottomGap - reservedHeight) <= 1 &&
            Math.abs(size.viewWidth - size.contentWidth) <= 1 &&
            Math.abs(size.zoom - Math.min(1, Math.max(0.25, size.contentWidth / 1024))) < 0.001 &&
            Math.abs(size.guestWidth * size.zoom - size.viewWidth) <= 3 &&
            Math.abs(size.viewHeight - size.contentHeight + reservedHeight) <= 1 &&
            Math.abs(size.guestHeight * size.zoom - size.viewHeight) <= 3;
        } catch { return false; }
      }, label);
      const size = await measure();
      assert.ok(size.pageHeight > size.guestHeight, '长网页应可滚动');
      console.log(`${label}：${JSON.stringify(size)}`);
    }

    await check('首次打开', 0);
    const scrollTop = await run(`document.querySelector('.browser-tab-page.active webview').executeJavaScript('scrollTo(0, 1000); scrollY')`);
    assert.ok(scrollTop > 0, '真实网页应能向下滚动');

    await run(`(async () => {
      const { useBrowserStore } = await import('/src/state/browserStore.ts');
      useBrowserStore.getState().setBrowserControlState({status:'running',
        tabId:window.__layoutStore.getState().activeToolPanelTabId, actionText:'等待下一步'});
    })()`);
    await check('助手操作中', 64);
    if (process.argv[2]) {
      await delay(750);
      await fs.writeFile(process.argv[2], (await win.webContents.capturePage()).toPNG());
    }

    await run("document.querySelector('.tool-panel-expand-button').click()");
    await check('放大右侧面板', 64);
    await run("document.querySelector('.tool-panel-expand-button').click()");
    win.setSize(1100, 600);
    await check('缩小窗口', 64);

    await run(`(async () => {
      const browser = await import('/src/state/browserActions.ts');
      browser.selectBrowserViewportPreset(window.__layoutStore.getState().activeToolPanelTabId, 'mobile');
    })()`);
    await waitFor(() => run(`(() => {
      const content = document.querySelector('.browser-content');
      const frame = document.querySelector('.viewport-stage .browser-viewport-frame');
      return frame && frame.clientHeight > 100 && frame.clientHeight <= content.clientHeight - 64 - 36 + 1;
    })()`), '设备预览为操作浮条留出空间');
    await run(`(async () => {
      const browser = await import('/src/state/browserActions.ts');
      browser.closeBrowserViewportBar();
    })()`);
    await check('恢复普通网页', 64);

    await run(`(async () => {
      const { useBrowserStore } = await import('/src/state/browserStore.ts');
      useBrowserStore.getState().setBrowserControlState(null);
    })()`);
    await check('退出助手操作', 0);
    assert.equal(win.isVisible(), false);
  } finally {
    win.destroy();
    ipcMain.removeHandler('browser:open');
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true });
  }
}

main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
