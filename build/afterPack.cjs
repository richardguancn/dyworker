// macOS 无开发者证书时的兜底签名：Electron 官方二进制只带 ld 链接器的 ad-hoc 签名
//（Sealed Resources=none），codesign --verify --deep --strict 会报
// "code has no resources but signature indicates they must be present"，
// Squirrel/ShipIt 自动更新因此拒绝安装下载好的更新包。
// 这里用 ad-hoc 身份（-）重签名整个 bundle，让每个组件带上完整的资源封印，
// 深度校验即可通过，自动更新就能正常工作。
// 另外把指定要求（designated requirement）锚定到 bundle identifier：
// ad-hoc 默认的 DR 是 cdhash（每次构建都不同），electron-updater 下载完更新后
// 会用旧版本的 DR 校验新包，cdhash 必然不匹配（"代码未能满足指定的代码要求"）。
// 锚定 identifier 后，同一应用的新版本才能通过校验。
// 注意用 afterPack 而不是 afterSign：没有签名身份时 electron-builder 不会触发 afterSign。
// 之后如果配置了正式证书（CSC_LINK/CSC_NAME），electron-builder 会在本钩子之后用正式证书覆盖签名。
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const { stageKoffiNative } = require('./koffi-native.cjs');
const { stageCuaDriverNative } = require('./cua-native.cjs');
const { listPackage } = require('@electron/asar');

// 检查实际归档。平台单独设置排除规则可能令打包器额外匹配整个工作目录。
function checkAppArchive(archive) {
  for (const entry of listPackage(archive)) {
    const file = entry.replaceAll('\\', '/').replace(/^\//, '');
    const expected = /^(?:package\.json$|dist$|dist\/(?:client|electron)(?:\/|$)|(?:node_modules|builtin-plugins)(?:\/|$))/.test(file);
    if (!expected || /(?:^|\/)\.env(?:$|\.)|\.(?:p8|p12|pfx|key\.pem)$/i.test(file)) {
      throw new Error('安装包中发现非运行文件或敏感文件，已停止打包：' + file);
    }
  }
}

exports.default = async function afterPack(context) {
  const { Arch } = require('builder-util');
  const arch = Arch[context.arch];
  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);
  const isMac = context.electronPlatformName === "darwin" || context.electronPlatformName === "mas";
  const resources = isMac ? path.join(appPath, 'Contents', 'Resources') : path.join(context.appOutDir, 'resources');
  const unpackedDir = path.join(resources, 'app.asar.unpacked');
  checkAppArchive(path.join(resources, 'app.asar'));

  if (fs.existsSync(unpackedDir)) {
    stageCuaDriverNative({
      projectDir: context.packager.projectDir,
      unpackedDir,
      platform: context.electronPlatformName,
      arch,
    });
  }

  // Mac App Store 沙箱版严禁夹带跨应用控制与提权组件，由运行期自动降级关闭。
  if (context.electronPlatformName === "mas") return;

  if (context.electronPlatformName === "linux" && arch === "arm64") {
    // Electron 在 Linux 上加载的 GLib 会和 Sharp 原生库冲突。使用 Sharp 内置的 WebAssembly 回退。
    // https://sharp.pixelplumbing.com/install/#electron-and-linux
    const { version } = require(path.join(unpackedDir, "node_modules/sharp/package.json"));
    for (const file of [
      "dist/electron/computer-use.mjs",
      "dist/electron/desktop/linux-isolated-worker.mjs",
      "dist/electron/desktop/remote-isolated-bridge.mjs",
      "node_modules/@emnapi/runtime/index.js",
      "node_modules/tslib/tslib.js",
      "node_modules/@img/sharp-wasm32/index.cjs",
      `node_modules/@img/sharp-wasm32/lib/sharp-wasm32-${version}.node.js`,
      `node_modules/@img/sharp-wasm32/lib/sharp-wasm32-${version}.node.wasm`,
    ]) {
      if (!fs.existsSync(path.join(unpackedDir, file))) throw new Error(`Linux ARM64 桌面操作缺少 ${file}，拒绝打包。`);
    }
    if (fs.existsSync(path.join(unpackedDir, "node_modules/@img/sharp-linux-arm64/package.json"))) {
      throw new Error("Linux ARM64 包含与 Electron 冲突的 Sharp 原生库，请检查打包排除项。");
    }
  }

  if (isMac) {
    const helpers = path.join(context.packager.projectDir, "dist/electron/Helpers");
    const helper = path.join(helpers, "DYWorker Computer Use.app");
    execFileSync("codesign", ["--verify", "--deep", "--strict", helper]);
    execFileSync("lipo", [path.join(helper, "Contents/MacOS/dyworker-cua-native"), "-verify_arch", arch === "x64" ? "x86_64" : arch]);
    fs.cpSync(helper, path.join(appPath, "Contents/Helpers", path.basename(helper)), { recursive: true });
  }

  if (context.electronPlatformName === 'win32') {
    stageKoffiNative({ projectDir: context.packager.projectDir, unpackedDir, platform: 'win32', arch });
    if (process.platform === 'win32' && process.env.DYWORKER_SKIP_WIN_PROBE !== '1') {
      const executable = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
      const probe = path.join(unpackedDir, 'dist/electron/scripts/windows_package_probe.cjs');
      // cwd 设为应用目录，防止漏包时意外借用源码目录中的依赖。
      execFileSync(executable, [probe], { cwd: context.appOutDir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: '' },
        timeout: 90000, stdio: 'inherit' });
    }
  }
  const hasFormalIdentity = Boolean(
    process.env.CSC_LINK
    || process.env.CSC_NAME
    || context.packager.platformSpecificBuildOptions?.identity,
  );
  if (!isMac || context.electronPlatformName === "mas" || hasFormalIdentity) return;
  const bundleId = context.packager.appInfo.id;
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], { stdio: "inherit" });
  // 顶层再签一次，写入 identifier 锚定的指定要求（--deep 会破坏嵌套组件各自的 DR，所以分两步）
  execFileSync("codesign", ["--force", "--sign", "-", `-r=designated => identifier "${bundleId}"`, appPath], { stdio: "inherit" });
  // 构建期即做深度校验，签名不合格直接失败，不把坏的包发出去
  execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "inherit" });
};
