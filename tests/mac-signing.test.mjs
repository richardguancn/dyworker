import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { macCuaHelperPath } from '../dist/electron/desktop/mac-cua-helper.mjs';

const require = createRequire(import.meta.url);
const { build, scripts } = require('../package.json');
const developerId = require('../build/mac-developer-id.cjs');
const rules = build.mac.signIgnore.map(pattern => new RegExp(pattern));
const ignored = file => rules.some(rule => rule.test(file));
const app = '/output/DYWorker.app';

test('正式签名打包使用当前 Electron 自带的校验清单，允许复用缓存', () => {
  const { version } = require('electron/package.json');
  const download = developerId.electronDownload;
  assert.equal(download.force, false);
  assert.ok(!download.unsafelyDisableChecksums);
  assert.deepEqual(download.checksums, require('electron/checksums.json'));
  for (const arch of ['arm64', 'x64']) {
    assert.match(download.checksums[`electron-v${version}-darwin-${arch}.zip`], /^[a-f0-9]{64}$/);
  }
});

test('普通包和 Developer ID 包共用资源签名规则，并保留正式签名要求', () => {
  assert.deepEqual(developerId.mac.signIgnore, build.mac.signIgnore);
  assert.equal(developerId.forceCodeSigning, true);
  assert.equal(developerId.mac.hardenedRuntime, true);
  assert.equal(build.mac.timestamp, undefined, '正式签名仍使用默认可信时间戳');
  assert.equal(scripts['package:mac:signed'], 'node scripts/build.mjs package mac-signed');
});

test('语言、字体、PDF 资源及内置文档不逐个请求签名', () => {
  const resources = [
    'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/zh_CN.lproj/locale.pak',
    'Contents/Frameworks/Electron Framework.framework/Versions/Current/Resources/zh_CN.lproj/locale.pak',
    'Contents/Frameworks/Electron Framework.framework/Resources/zh_CN.lproj/locale.pak',
    'Contents/Resources/app.asar',
    ...['png','jpg','jpeg','gif','icns','xlsx','pptx','docx','json','wasm','bcmap','icc','pfb','ttf','otf','woff','woff2','nib','dat','bin'].map(ext => `Contents/Resources/resource.${ext}`),
    'Contents/Resources/app.asar.unpacked/node_modules/node-llama-cpp/llama/gitRelease.bundle',
  ];
  for (const resource of resources) assert.ok(ignored(`${app}/${resource}`), resource);
  assert.equal(ignored(`${app}/Contents/Resources/localeXpak`), false, '后缀前的点必须按字面匹配');
});

test('应用、辅助程序和所有原生模块继续签名，其他 bundle 也保留', () => {
  const executables = [
    app,
    `${app}/Contents/MacOS/DYWorker`,
    `${app}/Contents/Frameworks/DYWorker Helper.app`,
    `${app}/Contents/Frameworks/Electron Framework.framework`,
    `${app}/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework`,
    `${app}/Contents/Resources/app.asar.unpacked/node_modules/native/addon.node`,
    `${app}/Contents/Resources/app.asar.unpacked/node_modules/native/libnative.dylib`,
    `${app}/Contents/Resources/app.asar.unpacked/node_modules/native/libnative.so`,
    `${app}/Contents/Resources/app.asar.unpacked/node_modules/native/native.bundle`,
    `${app}/Contents/Resources/app.asar.unpacked/node_modules/node-llama-cpp/llama/gitReleaseXbundle`,
  ];
  for (const file of executables) assert.equal(ignored(file), false, file);
});

test('安装版使用独立的 DYWorker 助手，并随主应用签名，不分发上游应用', () => {
  const helper = path.join(app, 'Contents/Helpers/DYWorker Computer Use.app');
  const executable = macCuaHelperPath(path.join(app, 'Contents/Resources'));
  assert.equal(executable, path.resolve(helper, 'Contents/MacOS/dyworker-cua-native'));
  for (const file of [helper, executable, path.join(helper, 'Contents/Helpers/dyworker-app-cast-helper')]) {
    assert.equal(ignored(file), false, file);
  }
  assert.ok(build.files.includes('!node_modules/@deepseek-ai/dsh-cua-macos/native/**'));
  assert.ok(build.files.includes('!dist/electron/Helpers/**'));
});

test('macOS 开发版助手的应用名、图标、身份和签名与授权目标一致', { skip: process.platform !== 'darwin' }, () => {
  const executable = macCuaHelperPath();
  const contents = path.resolve(executable, '../..');
  const helper = path.dirname(contents);
  const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(contents, 'Info.plist')]));
  assert.equal(path.basename(helper), 'DYWorker Computer Use.app');
  assert.equal(info.CFBundleName, 'DYWorker Computer Use');
  assert.equal(info.CFBundleDisplayName, info.CFBundleName);
  assert.equal(info.CFBundleIdentifier, build.appId + '.computer-use');
  assert.equal(info.CFBundleExecutable, path.basename(executable));
  assert.deepEqual(readFileSync(path.join(contents, 'Resources', info.CFBundleIconFile)), readFileSync('build/icon.icns'));
  execFileSync('codesign', ['--verify', '--strict', '--deep', helper]);
});
