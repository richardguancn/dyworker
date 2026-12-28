import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MAC_CUA_APP, MAC_CUA_EXECUTABLE, MAC_CUA_NAME } from "../electron/desktop/mac-cua-helper.mts";
import { canReuse, fingerprint, readReceipt, writeReceipt } from "./build-cache.mjs";

const companion = "dyworker-app-cast-helper";

// 从锁定版本的 Swift 源码编译，保留其独立启动、签名校验和权限引导逻辑。
// 只修改临时副本，确保安装版启动时也将独立助手放进 DYWorker 的应用支持目录。
function compileHelper(root, sources, cpu, executable) {
  const prebuilt = process.env.DYWORKER_MAC_CUA_BINARY;
  if (prebuilt && existsSync(prebuilt)) {
    execFileSync("lipo", [prebuilt, "-verify_arch", cpu]);
    mkdirSync(path.dirname(executable), { recursive: true });
    copyFileSync(prebuilt, executable);
    return;
  }
  const cache = path.join(root, "output/.build-cache/mac-cua", cpu);
  const binary = path.join(cache, MAC_CUA_EXECUTABLE);
  const receipt = path.join(cache, "build.json");
  const inputs = fingerprint(root, [path.relative(root, sources), "scripts/build-mac-computer-use.mjs",
    "electron/desktop/mac-cua-helper.mts"]) + execFileSync("xcrun", ["swiftc", "--version"])
    + execFileSync("xcrun", ["--show-sdk-path"]);
  if (!canReuse(readReceipt(receipt), inputs, fingerprint(cache, [MAC_CUA_EXECUTABLE]))) {
    mkdirSync(cache, { recursive: true });
    const temporary = mkdtempSync(path.join(cache, "sources-"));
    try {
      const files = readdirSync(sources).filter(name => name.endsWith(".swift")).sort().map(name => {
        const file = path.join(temporary, name);
        const source = readFileSync(path.join(sources, name), "utf8")
          .replaceAll("DeepSeek Harness/Computer Use", "DYWorker/Computer Use")
          .replaceAll("DSH Computer Use.app", MAC_CUA_APP)
          .replaceAll("dsh-cua-native", MAC_CUA_EXECUTABLE)
          .replaceAll("dsh-app-cast-helper", companion);
        writeFileSync(file, source);
        return file;
      });
      execFileSync("xcrun", ["swiftc", "-swift-version", "6", "-target", `${cpu}-apple-macosx14.0`,
        "-parse-as-library", "-whole-module-optimization", "-O", "-module-name", "DYWorkerComputerUse",
        ...files, "-o", binary], { stdio: "inherit" });
      writeReceipt(receipt, { version: 1, inputs, outputs: fingerprint(cache, [MAC_CUA_EXECUTABLE]) });
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }
  mkdirSync(path.dirname(executable), { recursive: true });
  copyFileSync(binary, executable);
}

export function compileMacCuaBinary(root, cpu, executable) {
  const sources = path.join(root, "node_modules/@deepseek-ai/dsh-cua-macos/native/Sources/CuaNative");
  compileHelper(root, sources, cpu, executable);
}

export function buildMacComputerUse(root, outDir) {
  const cpu = { arm64: "arm64", x64: "x86_64" }[process.arch];
  if (!cpu) throw new Error(`不支持的 macOS 架构：${process.arch}`);
  const native = path.join(root, "node_modules/@deepseek-ai/dsh-cua-macos/native");
  const bin = path.join(native, "bin", `darwin-${process.arch}`);
  const { bundle } = JSON.parse(readFileSync(path.join(bin, "current.json"), "utf8"));
  if (!/^[a-f0-9]{64}$/.test(bundle)) throw new Error("无效的 macOS 桌面助手版本");
  // 投屏子程序仅提供预编译版本，随主助手一起签名，保留两份第三方许可。
  const upstream = path.join(bin, bundle, "DSH Computer Use.app/Contents");
  const app = path.join(outDir, "Helpers", MAC_CUA_APP);
  const contents = path.join(app, "Contents");
  for (const dir of ["MacOS", "Helpers", "Resources"]) mkdirSync(path.join(contents, dir), { recursive: true });
  compileHelper(root, path.join(native, "Sources/CuaNative"), cpu, path.join(contents, "MacOS", MAC_CUA_EXECUTABLE));
  const cast = path.join(contents, "Helpers", companion);
  copyFileSync(path.join(upstream, "Helpers/dsh-app-cast-helper"), cast);
  for (const license of ["LICENSE.cua-driver", "LICENSE.frame-forwarding"]) {
    copyFileSync(path.join(upstream, "Resources", license), path.join(contents, "Resources", license));
  }
  copyFileSync(path.join(root, "build/icon.icns"), path.join(contents, "Resources/DYWorker.icns"));
  const { build } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const info = {
    CFBundleIdentifier: `${build.appId}.computer-use`,
    CFBundleName: MAC_CUA_NAME, CFBundleDisplayName: MAC_CUA_NAME,
    CFBundleExecutable: MAC_CUA_EXECUTABLE, CFBundleIconFile: "DYWorker.icns",
    CFBundlePackageType: "APPL", CFBundleVersion: "1", LSMinimumSystemVersion: "14.0", LSUIElement: true,
  };
  execFileSync("plutil", ["-convert", "xml1", "-o", path.join(contents, "Info.plist"), "-"], { input: JSON.stringify(info) });
  // 开发版也必须是可独立校验的应用。打正式包时由主应用的证书重新签名。
  for (const target of [cast, app]) {
    execFileSync("codesign", ["--force", "--sign", "-", "--options", "runtime", "--timestamp=none", target]);
  }
  execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
}
