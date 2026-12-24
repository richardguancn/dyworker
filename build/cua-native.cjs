const { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');

const CUA_TARGETS = {
  'darwin-arm64': {
    pkg: '@trycua/cua-driver-darwin-arm64',
    files: ['cua_driver_node_runtime.node', 'libcua_driver_sdk.dylib'],
  },
  'darwin-x64': {
    pkg: '@trycua/cua-driver-darwin-x64',
    files: ['cua_driver_node_runtime.node', 'libcua_driver_sdk.dylib'],
  },
  'win32-x64': {
    pkg: '@trycua/cua-driver-win32-x64-msvc',
    files: ['cua_driver_node_runtime.node', 'cua_driver_sdk.dll'],
  },
  'win32-arm64': {
    pkg: '@trycua/cua-driver-win32-arm64-msvc',
    files: ['cua_driver_node_runtime.node', 'cua_driver_sdk.dll'],
  },
  'linux-x64': {
    pkg: '@trycua/cua-driver-linux-x64-gnu',
    files: ['cua_driver_node_runtime.node', 'libcua_driver_sdk.so'],
  },
  'linux-arm64': {
    pkg: '@trycua/cua-driver-linux-arm64-gnu',
    files: ['cua_driver_node_runtime.node', 'libcua_driver_sdk.so'],
  },
};

function readPackage(dir) {
  return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
}

/**
 * 校验并准备打包产物中的 @trycua/cua-driver 目标平台原生二进制，清理不匹配的宿主架构包。
 * 支持跨架构打包（如 Ubuntu x64 CI 打包 linux-arm64）。
 */
exports.stageCuaDriverNative = function stageCuaDriverNative({ projectDir, unpackedDir, platform, arch }) {
  const scopeDir = path.join(unpackedDir, 'node_modules', '@trycua');
  if (platform === 'mas') {
    rmSync(scopeDir, { recursive: true, force: true });
    rmSync(path.join(unpackedDir, 'node_modules', '@ubjs'), { recursive: true, force: true });
    return null;
  }

  const target = CUA_TARGETS[`${platform}-${arch}`];
  if (!target) throw new Error(`不支持的 @trycua/cua-driver 目标平台：${platform}-${arch}`);

  const resolve = createRequire(path.join(projectDir, 'package.json')).resolve;
  const resolvePkgDir = (pkgName) => {
    const localPkg = path.join(projectDir, 'node_modules', ...pkgName.split('/'), 'package.json');
    if (existsSync(localPkg)) return path.dirname(localPkg);
    try {
      return path.dirname(resolve(`${pkgName}/package.json`));
    } catch {
      return null;
    }
  };
  const coreDir = resolvePkgDir('@trycua/cua-driver');
  const nativeDir = resolvePkgDir(target.pkg);
  if (!coreDir || !nativeDir) {
    throw new Error(`缺少 ${target.pkg} 或 @trycua/cua-driver，请安装目标平台原生依赖后重试。`);
  }

  const corePkg = readPackage(coreDir);
  const nativePkg = readPackage(nativeDir);
  if (corePkg.version !== nativePkg.version) {
    throw new Error(`@trycua/cua-driver (${corePkg.version}) 与 ${target.pkg} (${nativePkg.version}) 版本不一致，拒绝打包。`);
  }
  for (const file of target.files) {
    const src = path.join(nativeDir, file);
    if (!existsSync(src)) throw new Error(`缺少原生文件 ${src}，拒绝打包。`);
  }

  const packagedCoreDir = path.join(scopeDir, 'cua-driver');
  if (!existsSync(path.join(packagedCoreDir, 'package.json')) || !existsSync(path.join(packagedCoreDir, 'dist/index.js'))) {
    throw new Error('应用包缺少 @trycua/cua-driver 核心文件，拒绝打包。');
  }
  if (readPackage(packagedCoreDir).version !== nativePkg.version) {
    throw new Error('应用包中的 @trycua/cua-driver 与目标平台原生依赖版本不一致，拒绝打包。');
  }

  const targetShortName = target.pkg.split('/')[1];
  for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('cua-driver-') && entry.name !== targetShortName) {
      rmSync(path.join(scopeDir, entry.name), { recursive: true, force: true });
    }
  }

  const destination = path.join(scopeDir, targetShortName);
  mkdirSync(destination, { recursive: true });
  cpSync(nativeDir, destination, { recursive: true, force: true });
  for (const file of target.files) {
    if (!existsSync(path.join(destination, file))) {
      throw new Error(`打包产物缺少 ${path.join(destination, file)}。`);
    }
  }
  return destination;
};
