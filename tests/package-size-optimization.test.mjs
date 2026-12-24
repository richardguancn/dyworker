import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = require('../package.json');
const masConfig = require('../build/mac-app-store.cjs');
const developerIdConfig = require('../build/mac-developer-id.cjs');
const { Minimatch } = require('minimatch');

test('各平台最终打包范围仅包含应用文件，不递归收集工作目录', () => {
  const { doMergeConfigs } = require('app-builder-lib/out/util/config/config.js');
  const { getMainFileMatchers } = require('app-builder-lib/out/fileMatcher.js');
  for (const [name, raw, platform] of [
    ['macOS', pkg.build, 'mac'], ['Windows', pkg.build, 'win'], ['Linux', pkg.build, 'linux'],
    ['Developer ID', developerIdConfig, 'mac'], ['Mac App Store', masConfig, 'mac'],
  ]) {
    // 使用实际配置合并和文件选择逻辑。只读 build.files 会漏掉平台额外生成的全目录匹配器。
    const config = doMergeConfigs([structuredClone(raw)]);
    const out = path.resolve(root, config.directories.output);
    const info = { projectDir: root, buildResourcesDir: 'build', config, debugLogger: { isEnabled: false } };
    const filters = getMainFileMatchers(root, out, s => s, config[platform], { info, projectDir: root }, out, false)
      .map(matcher => matcher.createFilter());
    const selected = file => filters.some(filter => filter(path.resolve(root, file), { isDirectory: () => false }));
    for (const file of ['output/old/release.dmg', 'output/signing/key.p8', '.env', 'docs/report.pdf', 'qa-tmp/recording.mp4', 'src/main.ts']) {
      assert.equal(selected(file), false, name + ' 意外包含 ' + file);
    }
    for (const file of ['package.json', 'dist/client/index.html', 'dist/electron/main.mjs', 'builtin-plugins/test/client.js']) {
      assert.equal(selected(file), true, name + ' 缺少 ' + file);
    }
  }
});

// 与 app-builder-lib/out/electron/ElectronFramework.js 保持一致的语言匹配语义
function matchesElectronLanguage(wantedLanguages, fileBaseName) {
  const language = fileBaseName.toLowerCase();
  return wantedLanguages
    .map(item => item.trim().toLowerCase())
    .filter(Boolean)
    .some(wanted =>
      wanted === language
      || wanted.startsWith(`${language}-`)
      || wanted.startsWith(`${language}_`),
    );
}

// 与 app-builder-lib/out/fileMatcher.js 的 getNodeModuleFileMatcher 保持一致
function createNodeModuleExcludeMatcher(files) {
  const excludes = (files || [])
    .filter(pattern => typeof pattern === 'string' && pattern.startsWith('!'))
    .map(pattern => new Minimatch(pattern.slice(1), { dot: true }));
  return relPath => excludes.some(matcher => matcher.match(relPath));
}

test('签名前拒绝归档内的旧包、私钥和本地环境文件', async t => {
  const { createPackage } = require('@electron/asar');
  const { Arch } = require('builder-util');
  const afterPack = require('../build/afterPack.cjs').default;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dyw-archive-check-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  for (const [i, file] of ['output/old.dmg', 'dist/client/key.p8', 'builtin-plugins/tool/.env', 'dist/electron/application.key.pem'].entries()) {
    const dir = path.join(folder, String(i));
    const source = path.join(dir, 'source');
    const resources = path.join(dir, 'DYWorker.app/Contents/Resources');
    fs.mkdirSync(resources, { recursive: true });
    fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    fs.writeFileSync(path.join(source, file), 'test fixture');
    await createPackage(source, path.join(resources, 'app.asar'));
    await assert.rejects(afterPack({
      electronPlatformName: 'darwin', arch: Arch.arm64, appOutDir: dir,
      packager: { projectDir: source, appInfo: { productFilename: 'DYWorker' } },
    }), /非运行文件或敏感文件/);
  }
});

test('echarts 仅作为前端构建依赖，不随 Electron node_modules 重复打包', () => {
  assert.equal(pkg.dependencies.echarts, undefined, 'echarts 不应留在 dependencies 中');
  assert.ok(pkg.devDependencies.echarts, 'echarts 应位于 devDependencies 中供 Vite 打包');
});

test('Electron 语言裁剪同时兼容 macOS (.lproj) 与 Windows/Linux (.pak)，覆盖全部 8 种应用语言', () => {
  const locales = fs.readdirSync(path.join(root, 'src/i18n/locales'))
    .filter(name => name.endsWith('.json'))
    .map(name => name.replace(/\.json$/, ''))
    .sort();
  assert.equal(locales.length, 8);

  const wanted = pkg.build.electronLanguages;
  assert.ok(Array.isArray(wanted) && wanted.length > 0);
  assert.deepEqual(masConfig.electronLanguages, wanted);
  assert.deepEqual(developerIdConfig.electronLanguages, wanted);

  // macOS Electron Framework 中的 8 种目标 .lproj 必须全部保留
  for (const lproj of ['en', 'de', 'es', 'fr', 'ja', 'ko', 'zh_CN', 'zh_TW']) {
    assert.equal(matchesElectronLanguage(wanted, lproj), true, `macOS 应保留 ${lproj}.lproj`);
  }
  // Windows/Linux locales 中的 8 种目标 .pak 必须全部保留
  for (const pak of ['en-US', 'de', 'es', 'fr', 'ja', 'ko', 'zh-CN', 'zh-TW']) {
    assert.equal(matchesElectronLanguage(wanted, pak), true, `Win/Linux 应保留 ${pak}.pak`);
  }
  // 非目标语言及多余性别/地区变体应被剔除
  for (const unused of ['ta', 'ru', 'ar', 'vi', 'pt_BR', 'en_GB', 'es_419', 'en_FEMININE', 'zh_CN_MASCULINE']) {
    assert.equal(matchesElectronLanguage(wanted, unused), false, `应剔除 ${unused}`);
  }
});

test('node_modules 排除规则准确裁剪调试文件、审核开发资料、多余 TS 工具与 PDF 重复版本，同时保留运行期文件', () => {
  const isExcluded = createNodeModuleExcludeMatcher(pkg.build.files);

  const mustExclude = [
    // 调试与类型声明文件
    'node_modules/@xterm/xterm/lib/xterm.js.map',
    'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs.map',
    'node_modules/node-llama-cpp/dist/index.js.map',
    'node_modules/zod/index.d.ts',
    'node_modules/pdfjs-dist/legacy/build/pdf.d.mts',
    'node_modules/some-pkg/index.d.cts',
    // 本地审核开发资料
    'node_modules/node-llama-cpp/llama/gitRelease.bundle',
    'node_modules/node-llama-cpp/llama/addon/addon.cpp',
    'node_modules/node-llama-cpp/llama/cmake/something.cmake',
    'node_modules/node-llama-cpp/llama/patches/fix.patch',
    'node_modules/node-llama-cpp/llama/toolchains/x.cmake',
    'node_modules/node-llama-cpp/llama/xpack/x.json',
    'node_modules/node-llama-cpp/llama/CMakeLists.txt',
    'node_modules/node-llama-cpp/templates/node-typescript/package.json',
    // 精简插件开发工具（TypeScript）
    'node_modules/typescript/bin/tsc',
    'node_modules/typescript/lib/_tsc.js',
    'node_modules/typescript/lib/_tsserver.js',
    'node_modules/typescript/lib/tsserverlibrary.js',
    'node_modules/typescript/lib/zh-cn/diagnosticMessages.generated.json',
    'node_modules/typescript/lib/ru/diagnosticMessages.generated.json',
    // PDF 重复版本与无用组件
    'node_modules/pdfjs-dist/build/pdf.mjs',
    'node_modules/pdfjs-dist/build/pdf.worker.mjs',
    'node_modules/pdfjs-dist/web/pdf_viewer.mjs',
    'node_modules/pdfjs-dist/legacy/web/pdf_viewer.mjs',
    'node_modules/pdfjs-dist/image_decoders/pdf.image_decoders.mjs',
    'node_modules/pdfjs-dist/legacy/image_decoders/pdf.image_decoders.mjs',
    'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs',
    'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
    'node_modules/pdfjs-dist/legacy/build/pdf.sandbox.mjs',
    'node_modules/pdfjs-dist/legacy/build/pdf.sandbox.min.mjs',
  ];
  for (const rel of mustExclude) {
    assert.equal(isExcluded(rel), true, `应排除 ${rel}`);
  }

  const mustKeep = [
    // 本地审核运行期
    'node_modules/node-llama-cpp/package.json',
    'node_modules/node-llama-cpp/dist/index.js',
    'node_modules/node-llama-cpp/llama/binariesGithubRelease.json',
    'node_modules/node-llama-cpp/llama/llama.cpp.info.json',
    'node_modules/node-llama-cpp/llama/grammars/json.gbnf',
    'node_modules/@node-llama-cpp/mac-arm64-metal/bins/mac-arm64-metal/llama-addon.node',
    // 模组读取运行期
    'node_modules/typescript/package.json',
    'node_modules/typescript/lib/typescript.js',
    // PDF 文本解析运行期
    'node_modules/pdfjs-dist/package.json',
    'node_modules/pdfjs-dist/legacy/build/pdf.mjs',
    'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
    'node_modules/pdfjs-dist/cmaps/Adobe-GB1-UCS2.bcmap',
    'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf',
    'node_modules/pdfjs-dist/wasm/openjpeg.wasm',
  ];
  for (const rel of mustKeep) {
    assert.equal(isExcluded(rel), false, `必须保留运行期文件 ${rel}`);
  }

  // MAS 与 Developer ID 打包配置必须继承同一组排除规则
  const masExcluded = createNodeModuleExcludeMatcher(masConfig.files);
  const devIdExcluded = createNodeModuleExcludeMatcher(developerIdConfig.files);
  for (const sample of [
    'node_modules/node-llama-cpp/llama/gitRelease.bundle',
    'node_modules/typescript/lib/_tsc.js',
    'node_modules/pdfjs-dist/build/pdf.mjs',
    'node_modules/@xterm/xterm/lib/xterm.js.map',
  ]) {
    assert.equal(masExcluded(sample), true, `MAS 配置应排除 ${sample}`);
    assert.equal(devIdExcluded(sample), true, `Developer ID 配置应排除 ${sample}`);
  }
});
