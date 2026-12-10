const { createHash } = require('node:crypto');
const { readFileSync, realpathSync, writeSync } = require('node:fs');
const { registerHooks } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

try {
  // @deepseek-ai/dsh-sandbox-windows-acl 0.2.1-alpha.1。升级依赖时须重验 Windows 桌面进程。
  const target = realpathSync(path.join(path.dirname(process.argv[1]), 'types-Cl_DXjhk.js'));
  const original = readFileSync(target);
  const expectedHash = '0bb3a34508785bdc34626542f9358d398fd9f60fdaf4b48201dfdff2122f25fc';
  if (createHash('sha256').update(original).digest('hex') !== expectedHash) {
    throw new Error('当前 Windows 命令保护组件与已验证版本不同');
  }

  // 受限进程启动时须能访问新建的控制台对象。为默认对象权限补入已有的当前登录会话 SID，
  // 保留原有能力 SID、令牌约束和文件目录授权。见 deepseek-ai/deepseek-harness#11223。
  const grant = 'setTokenDefaultDaclGrant(api, restrictedToken, this.tempWriteSidPtr ?? this.writeSidPtr ?? worldSid);';
  const source = original.toString('utf8').replace(grant,
    `${grant}\n\t\t\tif (this.mode === "workspace-write") setTokenDefaultDaclGrant(api, restrictedToken, logonSid);`);
  const targetUrl = pathToFileURL(target).href;
  registerHooks({
    load(url, context, nextLoad) {
      if (url !== targetUrl) return nextLoad(url, context);
      return { format: 'module', source, shortCircuit: true };
    },
  });
} catch (error) {
  try { writeSync(2, `dyworker-windows-acl-startup: ${error.message}\n`); }
  finally { process.exit(127); }
}
