// 普通下载版：要求 Developer ID 正式签名，安全检查由交付前的独立步骤完成。
const { build } = require('../package.json');

module.exports = {
  ...build,
  extends: null,
  // force: false 让 electron-builder 26 将 checksums 传给 @electron/get。
  // 使用当前 Electron 自带的清单校验缓存和新下载的文件，避免每次联网取清单。
  electronDownload: { force: false, checksums: require('electron/checksums.json') },
  forceCodeSigning: true,
  publish: null,
  directories: { ...build.directories, output: 'output/developer-id' },
  dmg: { ...build.dmg, sign: true },
  mac: {
    ...build.mac,
    target: ['dmg', 'zip'],
    identity: 'Dengyu Guan (FB2LB8L36P)',
    hardenedRuntime: true,
    notarize: false,
    extendInfo: {
      NSMicrophoneUsageDescription: '用于将你的语音转换为任务输入。',
      NSAppleEventsUsageDescription: '根据你的任务操作其他应用。',
    },
  },
};
