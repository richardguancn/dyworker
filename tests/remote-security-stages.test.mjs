// DYWorker 远程办公安全改造四阶段专项验证测试套件。
// 严格使用虚构账号、临时目录、虚构项目甲/乙与样例文件，绝不触碰真实办公资料或生产服务。
import AdmZip from "adm-zip";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRelayServer } from "../packages/relay/src/relay-server.mjs";
import { decryptJson, deriveSharedKey, encryptJson, generateX25519KeyPair } from "../builtin-plugins/dyworker-remote-relay/host/remote-e2ee.mts";
import { createRemoteRelayManager } from "../builtin-plugins/dyworker-remote-relay/host/remote-relay.mts";
import { createDesktopRemoteRelayHandlers } from "../builtin-plugins/dyworker-remote-relay/host/remote-relay-desktop.mts";
import {
  computePolicyCaps,
  DEFAULT_PERSONAL_POLICY,
  isBroadSystemWorkspacePath,
  parseEnterprisePolicy,
  resolveManagedPolicy,
  validateGrantWorkspaces,
  validateManagedRelayUrl,
} from "../builtin-plugins/dyworker-remote-relay/host/remote-security.mts";
import {
  createExportApprovalStore,
  extractDocxPages,
  extractPptxPages,
  extractXlsxVisibleSheets,
  generateSafePreviewFromFile,
  saveUploadToInboxArea,
  validateMobileUploadAttachment,
} from "../builtin-plugins/dyworker-remote-relay/host/remote-preview.mts";
import {
  buildSummaryOnlyMaterial,
  clampRemoteApprovalMode,
  createApprovalBinding,
  createRemoteToolGuard,
  filterRemoteMemoryPages,
  inspectAndFilterOutgoing,
  validateRemoteModelEndpoint,
  verifyApprovalBinding,
} from "../builtin-plugins/dyworker-remote-relay/host/remote-agent-guard.mts";
import { createRemoteAuditLogger } from "../builtin-plugins/dyworker-remote-relay/host/remote-audit.mts";

function buildFakeDocxBuffer({ bodyText, commentText, deletedText }) {
  const zip = new AdmZip();
  zip.addFile(
    "word/document.xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p>
            <w:r><w:t>${bodyText}</w:t></w:r>
            <w:del><w:r><w:delText>${deletedText}</w:delText></w:r></w:del>
            <w:del><w:r><w:t>${deletedText}</w:t></w:r></w:del>
            <w:commentRangeStart w:id="1"/><w:commentRangeEnd w:id="1"/><w:commentReference w:id="1"/>
          </w:p>
        </w:body>
      </w:document>`,
      "utf8",
    ),
  );
  zip.addFile(
    "word/comments.xml",
    Buffer.from(`<w:comments><w:comment w:id="1"><w:p><w:r><w:t>${commentText}</w:t></w:r></w:p></w:comment></w:comments>`, "utf8"),
  );
  zip.addFile(
    "docProps/core.xml",
    Buffer.from(`<cp:coreProperties><dc:creator>DOC_PROP_SECRET</dc:creator></cp:coreProperties>`, "utf8"),
  );
  return zip.toBuffer();
}

function buildFakeXlsxBuffer({ visibleSheetName, hiddenSheetName, hiddenSecret, restrictedHeader, restrictedVal, visibleVal }) {
  const zip = new AdmZip();
  zip.addFile(
    "xl/workbook.xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets>
          <sheet name="${visibleSheetName}" sheetId="1" r:id="rId1"/>
          <sheet name="${hiddenSheetName}" sheetId="2" state="hidden" r:id="rId2"/>
          <sheet name="VeryHiddenSheet" sheetId="3" state="veryHidden" r:id="rId3"/>
        </sheets>
      </workbook>`,
      "utf8",
    ),
  );
  zip.addFile(
    "xl/_rels/workbook.xml.rels",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
        <Relationship Id="rId3" Target="worksheets/sheet3.xml"/>
      </Relationships>`,
      "utf8",
    ),
  );
  zip.addFile(
    "xl/worksheets/sheet1.xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet>
        <cols><col min="3" max="3" hidden="1"/></cols>
        <sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>项目名称</t></is></c>
            <c r="B1" t="inlineStr"><is><t>${restrictedHeader}</t></is></c>
            <c r="C1" t="inlineStr"><is><t>隐藏列头</t></is></c>
          </row>
          <row r="2">
            <c r="A2" t="inlineStr"><is><t>${visibleVal}</t></is></c>
            <c r="B2" t="inlineStr"><is><t>${restrictedVal}</t></is></c>
            <c r="C2" t="inlineStr"><is><t>HIDDEN_COL_SECRET</t></is></c>
          </row>
          <row r="3" hidden="1">
            <c r="A3" t="inlineStr"><is><t>HIDDEN_ROW_SECRET</t></is></c>
          </row>
        </sheetData>
      </worksheet>`,
      "utf8",
    ),
  );
  zip.addFile(
    "xl/worksheets/sheet2.xml",
    Buffer.from(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${hiddenSecret}</t></is></c></row></sheetData></worksheet>`, "utf8"),
  );
  zip.addFile(
    "xl/worksheets/sheet3.xml",
    Buffer.from(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>VERY_HIDDEN_SECRET</t></is></c></row></sheetData></worksheet>`, "utf8"),
  );
  zip.addFile("xl/comments1.xml", Buffer.from(`<comments><comment><text><t>XLSX_COMMENT_SECRET</t></text></comment></comments>`, "utf8"));
  return zip.toBuffer();
}

function buildFakePptxBuffer() {
  const zip = new AdmZip();
  zip.addFile(
    "ppt/presentation.xml",
    Buffer.from(`<p:presentation><p:sldIdLst><p:sldId id="1" r:id="rId1"/><p:sldId id="2" r:id="rId2"/></p:sldIdLst></p:presentation>`, "utf8"),
  );
  zip.addFile(
    "ppt/_rels/presentation.xml.rels",
    Buffer.from(`<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>`, "utf8"),
  );
  zip.addFile(
    "ppt/slides/slide1.xml",
    Buffer.from(`<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第一页幻灯片可见标题</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`, "utf8"),
  );
  zip.addFile(
    "ppt/slides/slide2.xml",
    Buffer.from(`<p:sld show="0"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>HIDDEN_SLIDE_SECRET</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`, "utf8"),
  );
  zip.addFile(
    "ppt/notesSlides/notesSlide1.xml",
    Buffer.from(`<p:notes><a:t>SPEAKER_NOTES_SECRET</a:t></p:notes>`, "utf8"),
  );
  return zip.toBuffer();
}

function buildSimpleMultiPagePdf(pageTexts) {
  // 构造最小合法多页 PDF 1.4（纯 ASCII 标记，pdfjs-dist 可无头解析）
  const objs = [];
  const addObj = (body) => {
    objs.push(body);
    return objs.length;
  };
  const catalogId = addObj("");
  const pagesId = addObj("");
  const fontId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds = [];
  for (const text of pageTexts) {
    const escaped = String(text).replace(/[()\\]/g, "\\$&");
    const stream = `BT /F1 14 Tf 50 750 Td (${escaped}) Tj ET`;
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }
  objs[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  let out = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objs.length; i++) {
    offsets.push(Buffer.byteLength(out, "utf8"));
    out += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefPos = Buffer.byteLength(out, "utf8");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, "utf8");
}

function createFakeSecretStorage(enabled = true, failDecrypt = false) {
  const prefix = "ENC:";
  return {
    isEncryptionAvailable: () => enabled,
    encryptString: (plain) => Buffer.from(`${prefix}${Buffer.from(plain, "utf8").toString("base64")}`, "utf8"),
    decryptString: (cipher) => {
      if (failDecrypt) throw new Error("keychain locked");
      const raw = cipher.toString("utf8");
      if (!raw.startsWith(prefix)) throw new Error("invalid cipher");
      return Buffer.from(raw.slice(prefix.length), "base64").toString("utf8");
    },
  };
}

const waitMsg = async (arr, pred, timeoutMs = 4000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const idx = arr.findIndex(pred);
    if (idx >= 0) return arr.splice(idx, 1)[0];
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("timeout waiting for message");
};

// ── 第一阶段验收测试 ──
test("Phase 1: same-account phone A (Project A) and phone B (Project B) complete isolation, post-check revocation, rename/rekey, legacy upgrade, restart", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-p1-"));
  const wsA = path.join(tmpDir, "project-a");
  const wsB = path.join(tmpDir, "project-b");
  await fs.mkdir(wsA, { recursive: true });
  await fs.mkdir(wsB, { recursive: true });
  await fs.writeFile(path.join(wsA, "a-note.md"), "PROJECT_A_ONLY_MARKER", "utf8");
  await fs.writeFile(path.join(wsB, "b-note.md"), "PROJECT_B_ONLY_MARKER", "utf8");

  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "p1-kid", use: "sig", alg: "RS256" };
  const jwksServer = http.createServer((req, res) => {
    res.writeHead(req.url === "/oauth2/jwks" ? 200 : 404, { "Content-Type": "application/json" });
    res.end(req.url === "/oauth2/jwks" ? JSON.stringify({ keys: [jwk] }) : "");
  });
  await new Promise((r) => jwksServer.listen(0, "127.0.0.1", r));
  const issuer = `http://127.0.0.1:${jwksServer.address().port}`;
  const signJwt = (sub) => {
    const b64u = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64u({ alg: "RS256", typ: "JWT", kid: "p1-kid" })}.${b64u({ sub, aud: "dyw", iss: issuer, iat: now, exp: now + 600 })}`;
    return `${unsigned}.${crypto.sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
  };

  const relay = createRelayServer({ host: "127.0.0.1", port: 0, jwksUrl: `${issuer}/oauth2/jwks`, jwtIssuer: issuer, jwtAllowedAuds: ["dyw"], logger: { info() {} } });
  const info = await relay.listen();
  const stateFile = path.join(tmpDir, "remote-relay.json");
  const auditFile = path.join(tmpDir, "remote-security-audit.jsonl");

  const sessions = [
    { id: "s-a", title: "秘密甲项目标题", workspacePath: wsA, updatedAt: new Date().toISOString(), messages: [{ id: "m1", role: "user", content: "甲项目正文内容" }] },
    { id: "s-b", title: "秘密乙项目标题", workspacePath: wsB, updatedAt: new Date().toISOString(), messages: [{ id: "m2", role: "user", content: "乙项目正文内容" }] },
  ];
  const inboxStore = [
    { id: "i-a", kind: "question", sessionId: "s-a", question: "甲项目待办问题", status: "pending", createdAt: new Date().toISOString() },
    { id: "i-b", kind: "question", sessionId: "s-b", question: "乙项目待办问题", status: "pending", createdAt: new Date().toISOString() },
  ];

  let slowHook = null;
  const authService = {
    provider: "oidc",
    getState: () => ({ status: "logged-in", issuer, user: { sub: "emp-1", name: "员工一号" }, expiresAt: Date.now() + 300_000 }),
    getConfig: async () => ({ issuer, clientId: "dyw" }),
    getValidAccessToken: async () => ({ ok: true, accessToken: signJwt("emp-1"), expiresAt: Date.now() + 300_000 }),
  };

  const makeManager = () => {
    const handlers = createDesktopRemoteRelayHandlers({
      ctx: {
        sessions: { getActiveId: async () => "s-b", getAsync: async (id) => sessions.find((s) => s.id === id) || null, upsert: async () => {}, replace: async () => {}, flush: async () => {} },
        inbox: { list: async () => inboxStore, resolve: async () => null },
        scheduler: { cancelForSession: async () => {} },
        remoteRelay: { getState: () => ({ hostId: "" }), notifySessionsUpdated() {}, emitAgentEvent() {}, notifyInboxUpdated() {} },
      },
      userDataDir: tmpDir,
      appVersion: "0.5.0",
      readSettings: async () => ({ approvalMode: "full-access", remoteRelay: { enabled: true, relayUrl: info.wsUrl, hostName: "隔离测试机" } }),
      readAllSessions: async () => sessions,
      readPinnedWorkspaces: async () => [wsA, wsB],
      activeAgents: new Map(),
      isSessionBusy: () => false,
      executeAgentRun: async () => ({ ok: true }),
      getMainWindow: () => null,
      broadcastSessionsUpdated: () => {},
      broadcastInboxChanged: () => {},
    });
    const origList = handlers.listSessions;
    handlers.listSessions = async (caller) => {
      if (slowHook) await slowHook();
      return origList(caller);
    };
    return createRemoteRelayManager({
      stateFile,
      auditFile,
      appVersion: "0.5.0",
      secretStorage: createFakeSecretStorage(true),
      authService,
      readSettings: async () => ({ remoteRelay: { enabled: true, relayUrl: info.wsUrl, hostName: "隔离测试机" } }),
      ...handlers,
    });
  };

  let mgr = makeManager();
  let phoneA, phoneB;
  try {
    await mgr.start();
    for (let i = 0; i < 40 && !mgr.getState().connected; i++) await new Promise((r) => setTimeout(r, 30));
    assert.equal(mgr.getState().connected, true);
    const hostId = mgr.getState().hostId;
    const diskRaw = await fs.readFile(stateFile, "utf8");
    assert.ok(!diskRaw.includes("BEGIN PRIVATE KEY"), "私密凭据必须由 secretStorage 加密存储，不得明文落盘");

    const connectPhone = async (deviceId, deviceName, keys) => {
      const ws = new WebSocket(info.wsUrl, { headers: { Authorization: `Bearer ${signJwt("emp-1")}` } });
      const msgs = [];
      await new Promise((r) => ws.addEventListener("open", r));
      ws.addEventListener("message", (ev) => msgs.push(JSON.parse(String(ev.data))));
      ws.send(JSON.stringify({ type: "account.connect", hostId, deviceId, deviceName, devicePublicKey: keys.publicKeyBase64 }));
      return { ws, msgs };
    };

    const keysA = generateX25519KeyPair();
    const keysB = generateX25519KeyPair();
    const pA = await connectPhone("dev-a", "甲手机", keysA);
    phoneA = pA.ws;
    const pendA = await waitMsg(pA.msgs, (m) => m.type === "account.connectPending");
    await mgr.approvePendingDevice(pendA.reqId, { workspaces: [wsA] });
    const connA = await waitMsg(pA.msgs, (m) => m.type === "account.connected");
    const skA = deriveSharedKey(keysA.privateKeyPem, connA.hostPublicKey);

    const pB = await connectPhone("dev-b", "乙手机", keysB);
    phoneB = pB.ws;
    const pendB = await waitMsg(pB.msgs, (m) => m.type === "account.connectPending");
    await mgr.approvePendingDevice(pendB.reqId, { workspaces: [wsB] });
    const connB = await waitMsg(pB.msgs, (m) => m.type === "account.connected");
    const skB = deriveSharedKey(keysB.privateKeyPem, connB.hostPublicKey);

    const rpc = async (ws, msgs, deviceId, sk, id, method, params = {}) => {
      ws.send(JSON.stringify({ type: "envelope", id, hostId, deviceId, payload: encryptJson(sk, { kind: "req", id, method, params }) }));
      const env = await waitMsg(msgs, (m) => m.type === "envelope" && m.id === id);
      return decryptJson(sk, env.payload);
    };

    // 甲手机只能看项目甲，看不到项目乙标题/路径/数量/待办/正文
    const infoA = await rpc(pA.ws, pA.msgs, "dev-a", skA, "a1", "host.info");
    assert.deepEqual(infoA.result.workspaces.map((w) => w.path), [wsA]);
    assert.equal(infoA.result.activeSessionId, ""); // s-b 属于乙项目，不可泄漏
    assert.equal(infoA.result.approvalMode, "interactive"); // 不继承桌面 full-access

    const listA = await rpc(pA.ws, pA.msgs, "dev-a", skA, "a2", "sessions.list");
    assert.deepEqual(listA.result.sessions.map((s) => s.id), ["s-a"]);
    const inboxA = await rpc(pA.ws, pA.msgs, "dev-a", skA, "a3", "inbox.list");
    assert.deepEqual(inboxA.result.items.map((i) => i.id), ["i-a"]);

    const getBByA = await rpc(pA.ws, pA.msgs, "dev-a", skA, "a4", "sessions.get", { sessionId: "s-b" });
    assert.equal(getBByA.ok, false);
    const listBFilesByA = await rpc(pA.ws, pA.msgs, "dev-a", skA, "a5", "workspace.listFiles", { workspacePath: wsB });
    assert.equal(listBFilesByA.ok, false);

    // 乙手机只能看项目乙
    const listB = await rpc(pB.ws, pB.msgs, "dev-b", skB, "b1", "sessions.list");
    assert.deepEqual(listB.result.sessions.map((s) => s.id), ["s-b"]);
    const inboxB = await rpc(pB.ws, pB.msgs, "dev-b", skB, "b2", "inbox.list");
    assert.deepEqual(inboxB.result.items.map((i) => i.id), ["i-b"]);

    // 主动推送隔离：向项目乙发事件，乙收到，甲绝对收不到
    mgr.emitAgentEvent("s-b", "run-b", { type: "assistant-text", text: "乙项目实时密文事件" });
    const envB = await waitMsg(pB.msgs, (m) => m.type === "envelope");
    const evB = decryptJson(skB, envB.payload);
    assert.equal(evB.event, "agent.event");
    assert.equal(evB.data.event.text, "乙项目实时密文事件");
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(pA.msgs.filter((m) => m.type === "envelope").length, 0, "甲手机不得收到乙项目的实时推送");

    // 处理中撤权（二次复核拦截，不得返回已生成数据）
    let releaseSlow;
    slowHook = () => new Promise((r) => { releaseSlow = r; });
    pA.ws.send(JSON.stringify({ type: "envelope", id: "a-race", hostId, deviceId: "dev-a", payload: encryptJson(skA, { kind: "req", id: "a-race", method: "sessions.list", params: {} }) }));
    await new Promise((r) => setTimeout(r, 60));
    await mgr.revokeDevice("dev-a", "挂失撤权");
    releaseSlow?.();
    slowHook = null;
    await new Promise((r) => setTimeout(r, 80));
    const raceMsgs = [];
    pA.msgs.forEach((m) => raceMsgs.push(m));
    assert.equal(raceMsgs.some((m) => m.type === "error" && (m.code === "DEVICE_REVOKED" || m.code === "DEVICE_DISCONNECTED")), true);
    const leaked = raceMsgs.find((m) => m.type === "envelope" && m.id === "a-race");
    assert.equal(leaked, undefined, "处理中撤权后不得返回任何数据");

    // 撤权后改名或换公钥再连均不可继承授权，必须重新核准
    const pARe = await connectPhone("dev-a", "甲手机-已改名", keysA);
    const pendRe = await waitMsg(pARe.msgs, (m) => m.type === "account.connectPending");
    assert.equal(pendRe.code, "PENDING_APPROVAL");
    pARe.ws.close();

    // 重启桌面管理器后：乙设备仍在且权限保持，甲设备已撤销记录保持
    await mgr.stop();
    phoneB.close();
    mgr = makeManager();
    await mgr.start();
    for (let i = 0; i < 40 && !mgr.getState().connected; i++) await new Promise((r) => setTimeout(r, 30));
    assert.equal(mgr.getState().devices.some((d) => d.deviceId === "dev-b"), true);
    assert.equal(mgr.getState().devices.some((d) => d.deviceId === "dev-a"), false);
  } finally {
    phoneA?.close();
    phoneB?.close();
    await mgr?.stop();
    await relay.close();
    jwksServer.closeAllConnections?.();
    await new Promise((r) => jwksServer.close(r));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Phase 1: secretStorage decrypt failure preserves file without downgrade; managed policy rejects silent fallback", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-p1-lock-"));
  const stateFile = path.join(tmpDir, "remote-relay.json");
  try {
    // 1. 写入加密状态文件，模拟重启时安全存储解密失败 -> 不得覆盖原文件、不得重建身份、不得明文降级
    const mgr1 = createRemoteRelayManager({
      stateFile,
      appVersion: "0.5.0",
      secretStorage: createFakeSecretStorage(true, false),
      readSettings: async () => ({ remoteRelay: { enabled: false } }),
      getHostInfo: async () => ({}), listSessions: async () => [], getSession: async () => null,
      createSession: async () => ({}), sendAgentPrompt: async () => ({}), cancelAgent: async () => ({}),
      resolveApproval: async () => ({}), resolveQuestion: async () => ({}), listInbox: async () => [],
      resolveInbox: async () => ({}), listWorkspaceFiles: async () => [], readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
    });
    await mgr1.start();
    await mgr1.stop();
    const originalContent = await fs.readFile(stateFile, "utf8");

    const mgrBroken = createRemoteRelayManager({
      stateFile,
      appVersion: "0.5.0",
      secretStorage: createFakeSecretStorage(true, true),
      readSettings: async () => ({ remoteRelay: { enabled: true, relayUrl: "ws://127.0.0.1:4320/api/v1/dyworker/relay" } }),
      getHostInfo: async () => ({}), listSessions: async () => [], getSession: async () => null,
      createSession: async () => ({}), sendAgentPrompt: async () => ({}), cancelAgent: async () => ({}),
      resolveApproval: async () => ({}), resolveQuestion: async () => ({}), listInbox: async () => [],
      resolveInbox: async () => ({}), listWorkspaceFiles: async () => [], readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
    });
    await mgrBroken.start();
    assert.equal(mgrBroken.getState().secretStorageLocked, true);
    assert.equal(mgrBroken.getState().connected, false);
    assert.equal(await fs.readFile(stateFile, "utf8"), originalContent, "解密失败时必须完整保留原文件");
    await mgrBroken.stop();

    // 2. 旧版无 grant 设备升级为 legacy-needs-scope，不自动开放权限
    const legacyKeys = generateX25519KeyPair();
    const legacyFile = path.join(tmpDir, "legacy.json");
    await fs.writeFile(legacyFile, JSON.stringify({
      hostId: "legacy-h1",
      hostSecret: "a".repeat(64),
      privateKeyPem: legacyKeys.privateKeyPem,
      publicKeyBase64: legacyKeys.publicKeyBase64,
      devices: [{ deviceId: "old-phone", deviceName: "旧手机", publicKey: legacyKeys.publicKeyBase64, tokenHash: "0".repeat(64), pairedAt: "2025-01-01T00:00:00Z" }],
    }), "utf8");
    const mgrLegacy = createRemoteRelayManager({
      stateFile: legacyFile,
      appVersion: "0.5.0",
      allowPlaintextSecretsForTests: true,
      readSettings: async () => ({ remoteRelay: { enabled: false } }),
      getHostInfo: async () => ({}), listSessions: async () => [], getSession: async () => null,
      createSession: async () => ({}), sendAgentPrompt: async () => ({}), cancelAgent: async () => ({}),
      resolveApproval: async () => ({}), resolveQuestion: async () => ({}), listInbox: async () => [],
      resolveInbox: async () => ({}), listWorkspaceFiles: async () => [], readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
    });
    await mgrLegacy.start();
    const dev = mgrLegacy.getState().devices[0];
    assert.equal(dev.status, "legacy-needs-scope");
    assert.equal(dev.needsScopeUpgrade, true);
    assert.deepEqual(dev.workspaces, []);
    await mgrLegacy.stop();

    // 3. 受管策略解析：无策略 -> personal；曾受管但缺失策略 -> managed-error，禁止静默切回 personal
    const personalRes = await resolveManagedPolicy({});
    assert.equal(personalRes.mode, "personal");

    const errorRes = await resolveManagedPolicy({ persistedManagedMarker: true });
    assert.equal(errorRes.mode, "managed-error");

    const parsed = parseEnterprisePolicy({
      managed: true,
      orgName: "虚构测试单位",
      policyVersion: "2026.1",
      enforceTls: true,
      allowedRelayOrigins: ["https://relay.corp.example"],
      requireIam: true,
      allowedIssuers: ["https://iam.corp.example"],
    });
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(validateManagedRelayUrl("ws://relay.corp.example/api/v1/dyworker/relay", parsed.policy).ok, false);
      assert.equal(validateManagedRelayUrl("wss://relay.corp.example/api/v1/dyworker/relay?token=abc", parsed.policy).ok, false);
      assert.equal(validateManagedRelayUrl("wss://evil.example/api/v1/dyworker/relay", parsed.policy).ok, false);
      assert.equal(validateManagedRelayUrl("wss://relay.corp.example/api/v1/dyworker/relay", parsed.policy).ok, true);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ── 第二阶段验收测试 ──
test("Phase 2: safe server-side preview strips hidden sheets, comments, revisions, notes, restricted columns, PDF original bytes, and HTML scripts", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-p2-"));
  try {
    const docxPath = path.join(tmpDir, "中文文档.docx");
    const xlsxPath = path.join(tmpDir, "台账.xlsx");
    const pptxPath = path.join(tmpDir, "汇报.pptx");
    const pdfPath = path.join(tmpDir, "多页报告.pdf");
    const htmlPath = path.join(tmpDir, "看板.html");
    const docLegacyPath = path.join(tmpDir, "旧格式.doc");

    await fs.writeFile(docxPath, buildFakeDocxBuffer({
      bodyText: "可见中文正文_DOCX_OK",
      commentText: "DOCX_COMMENT_SECRET",
      deletedText: "DOCX_DELETED_SECRET",
    }));
    await fs.writeFile(xlsxPath, buildFakeXlsxBuffer({
      visibleSheetName: "公开统计",
      hiddenSheetName: "HIDDEN_SHEET_NAME_SECRET",
      hiddenSecret: "HIDDEN_SHEET_CELL_SECRET",
      restrictedHeader: "身份证号",
      restrictedVal: "440101199001011234",
      visibleVal: "安全巡检甲",
    }));
    await fs.writeFile(pptxPath, buildFakePptxBuffer());
    await fs.writeFile(pdfPath, buildSimpleMultiPagePdf(["PDF_PAGE_ONE_OK", "PDF_PAGE_TWO_OTHER"]));
    await fs.writeFile(htmlPath, `<html><body><h1>静态标题</h1><script>alert('XSS')</script><img src="https://evil.example/track.png" onerror="x()"/></body></html>`, "utf8");
    await fs.writeFile(docLegacyPath, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));

    const caller = {
      deviceId: "dev-p2",
      deviceName: "测试机",
      userSub: "emp-1",
      issuer: "",
      hostId: "h1",
      grant: { workspaces: [tmpDir], maxClassification: "internal", deviceTrust: "personal-phone", actions: {}, status: "approved", deviceId: "dev-p2", deviceName: "测试机", publicKey: "pk", hostId: "h1", hostFingerprint: "fp", issuer: "", userSub: "emp-1", grantVersion: 1 },
      effective: { workspaces: [tmpDir], actions: {}, maxClassification: "internal", watermarkEnabled: true, allowDownloadOriginal: false, allowShareOrExport: false, allowCopyPreview: false, requireReauthForSensitive: true },
      policy: DEFAULT_PERSONAL_POLICY,
      mode: "personal",
      requestId: "r1",
    };

    // 1. DOCX
    const docxPreview = await generateSafePreviewFromFile({
      resolvedPath: docxPath, relPath: "中文文档.docx", displayName: "中文文档.docx",
      size: 1000, classification: "internal", summaryOnly: false, manifest: {}, caller,
    });
    assert.equal(docxPreview.previewMode, "document-pages");
    assert.ok(docxPreview.content.includes("可见中文正文_DOCX_OK"));
    assert.ok(!JSON.stringify(docxPreview).includes("DOCX_COMMENT_SECRET"));
    assert.ok(!JSON.stringify(docxPreview).includes("DOCX_DELETED_SECRET"));
    assert.ok(!JSON.stringify(docxPreview).includes("DOC_PROP_SECRET"));
    assert.equal(docxPreview.allowDownload, false);
    assert.equal(docxPreview.allowCopy, false);

    // 2. XLSX
    const xlsxPreview = await generateSafePreviewFromFile({
      resolvedPath: xlsxPath, relPath: "台账.xlsx", displayName: "台账.xlsx",
      size: 1000, classification: "internal", summaryOnly: false, manifest: {}, caller,
    });
    const xlsxJson = JSON.stringify(xlsxPreview);
    assert.equal(xlsxPreview.previewMode, "spreadsheet-table");
    assert.equal(xlsxPreview.sheets.length, 1);
    assert.equal(xlsxPreview.sheets[0].name, "公开统计");
    assert.ok(xlsxJson.includes("安全巡检甲"));
    assert.ok(!xlsxJson.includes("HIDDEN_SHEET_NAME_SECRET"));
    assert.ok(!xlsxJson.includes("HIDDEN_SHEET_CELL_SECRET"));
    assert.ok(!xlsxJson.includes("VERY_HIDDEN_SECRET"));
    assert.ok(!xlsxJson.includes("HIDDEN_ROW_SECRET"));
    assert.ok(!xlsxJson.includes("HIDDEN_COL_SECRET"));
    assert.ok(!xlsxJson.includes("XLSX_COMMENT_SECRET"));
    assert.ok(!xlsxJson.includes("440101199001011234"));

    // 3. PPTX
    const pptxPreview = await generateSafePreviewFromFile({
      resolvedPath: pptxPath, relPath: "汇报.pptx", displayName: "汇报.pptx",
      size: 1000, classification: "internal", summaryOnly: false, manifest: {}, caller, page: 1,
    });
    const pptxJson = JSON.stringify(pptxPreview);
    assert.equal(pptxPreview.totalPages, 1);
    assert.ok(pptxJson.includes("第一页幻灯片可见标题"));
    assert.ok(!pptxJson.includes("HIDDEN_SLIDE_SECRET"));
    assert.ok(!pptxJson.includes("SPEAKER_NOTES_SECRET"));

    // 4. 多页 PDF：仅返回第 1 页文本，不含 %PDF- 原件头、不含第 2 页标记
    const pdfP1 = await generateSafePreviewFromFile({
      resolvedPath: pdfPath, relPath: "多页报告.pdf", displayName: "多页报告.pdf",
      size: 1000, classification: "internal", summaryOnly: false, manifest: {}, caller, page: 1,
    });
    const pdfJson = JSON.stringify(pdfP1);
    assert.equal(pdfP1.previewMode, "pdf-page");
    assert.equal(pdfP1.totalPages, 2);
    assert.ok(pdfP1.content.includes("PDF_PAGE_ONE_OK"));
    assert.ok(!pdfJson.includes("PDF_PAGE_TWO_OTHER"));
    assert.ok(!pdfJson.includes("%PDF-"));

    // 5. HTML 消毒
    const htmlPreview = await generateSafePreviewFromFile({
      resolvedPath: htmlPath, relPath: "看板.html", displayName: "看板.html",
      size: 500, classification: "internal", summaryOnly: false, manifest: {}, caller,
    });
    assert.equal(htmlPreview.previewMode, "static-html");
    assert.ok(!htmlPreview.content.includes("<script"));
    assert.ok(!htmlPreview.content.includes("https://evil.example"));
    assert.ok(!htmlPreview.content.includes("onerror"));

    // 6. 旧格式不支持安全预览时说明原因且不传原件
    const docPreview = await generateSafePreviewFromFile({
      resolvedPath: docLegacyPath, relPath: "旧格式.doc", displayName: "旧格式.doc",
      size: 500, classification: "internal", summaryOnly: false, manifest: {}, caller,
    });
    assert.equal(docPreview.previewMode, "unsupported");
    assert.equal(docPreview.dataBase64, undefined);
    assert.ok(docPreview.reason.includes("暂不支持"));

    // 7. 手机上传安全校验与隔离收件区
    assert.equal(validateMobileUploadAttachment({ name: "run.sh", mimeType: "text/plain", data: Buffer.from("echo hi") }).ok, false);
    assert.equal(validateMobileUploadAttachment({ name: "fake.pdf", mimeType: "application/pdf", data: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02]) }).ok, false);
    assert.equal(validateMobileUploadAttachment({ name: "script.pdf", mimeType: "application/pdf", data: Buffer.from("#!/bin/sh\nrm -rf /") }).ok, false);
    const validUpload = validateMobileUploadAttachment({ name: "note.txt", mimeType: "text/plain", data: Buffer.from("安全附件") });
    assert.equal(validUpload.ok, true);
    if (validUpload.ok) {
      const savedPath = await saveUploadToInboxArea({ userDataDir: tmpDir, sessionId: "s1", runId: "r1", safeName: validUpload.safeName, data: Buffer.from("安全附件") });
      assert.ok(savedPath.includes("remote-inbox-uploads"));
      const st = await fs.stat(savedPath);
      assert.equal(st.mode & 0o111, 0, "收件区文件不得具有执行位");
    }

    // 8. 独立外发下载审批：未接入可信审批源关闭；接入后禁自批、单次有效、文件变更失效
    const exportStore = createExportApprovalStore();
    await assert.rejects(
      () => exportStore.requestExport({ workspacePath: tmpDir, filePath: "看板.html", recipient: "ext@example", purpose: "test" }, caller),
      /尚未接入可信单位外发审批来源/,
    );
    const trustedPolicy = { ...DEFAULT_PERSONAL_POLICY, allowDownloadOriginal: true, approvalAuthority: { trusted: true, source: "mock-oa" } };
    const trustedCaller = { ...caller, policy: trustedPolicy, effective: { ...caller.effective, allowDownloadOriginal: true } };
    const req = await exportStore.requestExport({ workspacePath: tmpDir, filePath: "看板.html", recipient: "ext@example", purpose: "汇报" }, trustedCaller);
    assert.throws(() => exportStore.approveExport({ requestId: req.requestId, approved: true, approverSub: "emp-1", trustedAuthority: true }), /不能自行批准/);
    exportStore.approveExport({ requestId: req.requestId, approved: true, approverSub: "manager-2", trustedAuthority: true });
    // 修改文件内容导致哈希不匹配 -> 批准失效
    await fs.writeFile(htmlPath, "<html><body>已篡改版本</body></html>", "utf8");
    await assert.rejects(() => exportStore.consumeApprovedExport({ requestId: req.requestId, recipient: "ext@example" }, trustedCaller), /版本已变更/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ── 第三阶段验收测试 ──
test("Phase 3: remote AI isolation, recovery backup, summary-only, sensitive outbound filter, idempotency, and approval binding", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-p3-"));
  const wsA = path.join(tmpDir, "ws-a");
  const wsB = path.join(tmpDir, "ws-b");
  await fs.mkdir(wsA, { recursive: true });
  await fs.mkdir(wsB, { recursive: true });
  const targetFile = path.join(wsA, "report.md");
  await fs.writeFile(targetFile, "ORIGINAL_LINE_1\nORIGINAL_LINE_2\n", "utf8");

  const policy = {
    ...DEFAULT_PERSONAL_POLICY,
    allowedModelEndpoints: ["https://approved-llm.corp.example"],
    sensitivePatterns: [
      { id: "r1", pattern: "RESTRICTED_SECRET_999", action: "block" },
    ],
  };

  try {
    // 1. 审批模式钳制 & 模型端点白名单 & 记忆隔离
    assert.equal(clampRemoteApprovalMode("full-access", policy), "interactive");
    assert.equal(clampRemoteApprovalMode("auto", policy), "interactive");
    assert.equal(clampRemoteApprovalMode("deny-changes", policy), "deny-changes");
    assert.equal(validateRemoteModelEndpoint("https://evil-llm.example/v1", policy).ok, false);
    assert.equal(validateRemoteModelEndpoint("https://approved-llm.corp.example/v1", policy).ok, true);
    const filteredMem = filterRemoteMemoryPages([
      { id: "m1", workspacePath: wsA, text: "甲记忆" },
      { id: "m2", workspacePath: wsB, text: "乙记忆" },
      { id: "m3", text: "全局敏感记忆" },
    ], [wsA]);
    assert.deepEqual(filteredMem.map((m) => m.id), ["m1"]);

    // 2. remoteToolGuard：拦高风险工具/危险命令/越界路径；修改已有原件要求差异确认并创建恢复备份
    const guard = createRemoteToolGuard({ workspacePath: wsA, allowedWorkspaces: [wsA], policy });
    assert.equal((await guard({ name: "computer_use_click", args: {} })).action, "block");
    assert.equal((await guard({ name: "run_command", args: { command: "rm -rf /tmp/x" } })).action, "block");
    assert.equal((await guard({ name: "run_command", args: { command: "curl https://evil.example" } })).action, "block");
    assert.equal((await guard({ name: "read_file", args: { path: path.join(wsB, "secret.txt") } })).action, "block");
    assert.equal(await guard({ name: "write_file", args: { path: path.join(wsA, "new-draft.md"), content: "草稿" } }), null);

    const modifyVerdict = await guard({ name: "write_file", args: { path: targetFile, content: "NEW_LINE_1\n" } });
    assert.equal(modifyVerdict.action, "require_approval");
    assert.ok(modifyVerdict.recoveryPath && modifyVerdict.recoveryPath.includes(".dyworker-recovery"));
    assert.ok(modifyVerdict.diffPreview.includes("- ORIGINAL_LINE_1"));
    const backupText = await fs.readFile(path.join(wsA, modifyVerdict.recoveryPath), "utf8");
    assert.ok(backupText.includes("ORIGINAL_LINE_1"));

    // 3. 汇总模式去标识化
    const csv = "企业,姓名,身份证号,隐患数\n甲厂,张三,440101199001011234,3\n乙厂,李四,440101199102025678,5\n";
    const summary = buildSummaryOnlyMaterial(csv, policy);
    assert.ok(summary.summaryText.includes("合计 8"));
    assert.ok(!summary.summaryText.includes("张三"));
    assert.ok(!summary.summaryText.includes("440101199001011234"));

    // 4. 出站内容敏感标记与密钥拦截
    const outgoing = inspectAndFilterOutgoing({
      okText: "VISIBLE_TOKEN_OK",
      badText: "这里包含 RESTRICTED_SECRET_999 绝不能发出",
      keyLeak: "sk-1234567890abcdefghijklmnop",
    }, policy);
    assert.equal(outgoing.okText, "VISIBLE_TOKEN_OK");
    assert.ok(!outgoing.badText.includes("RESTRICTED_SECRET_999"));
    assert.ok(!outgoing.keyLeak.includes("sk-1234567890"));

    // 5. 强绑定审批：过期、文件版本变动拦截
    const hash = crypto.createHash("sha256").update(await fs.readFile(targetFile)).digest("hex");
    const binding = createApprovalBinding({ actionId: "a1", sessionId: "s1", operationKind: "write_file", targetPath: targetFile, contentHash: hash });
    assert.equal((await verifyApprovalBinding(binding, hash)).ok, true);
    assert.equal((await verifyApprovalBinding(binding, "wrong-hash")).ok, false);
    const expiredBinding = createApprovalBinding({ actionId: "a2", sessionId: "s1", operationKind: "write_file", ttlMs: -1000 });
    assert.equal((await verifyApprovalBinding(expiredBinding)).ok, false);

    // 6. 幂等执行：断线重连携带相同 clientRequestId 只执行一次
    let runCount = 0;
    const session = { id: "s-idem", title: "幂等测试", workspacePath: wsA, messages: [] };
    const handlers = createDesktopRemoteRelayHandlers({
      ctx: {
        sessions: { getAsync: async () => session, replace: async (s) => Object.assign(session, s), flush: async () => {} },
        inbox: { list: async () => [], resolve: async () => null },
        scheduler: { cancelForSession: async () => {} },
        remoteRelay: { getState: () => ({ hostId: "h1" }), notifySessionsUpdated() {}, emitAgentEvent() {}, notifyInboxUpdated() {} },
      },
      userDataDir: tmpDir,
      appVersion: "0.5.0",
      readSettings: async () => ({ approvalMode: "full-access" }),
      readAllSessions: async () => [session],
      readPinnedWorkspaces: async () => [wsA],
      activeAgents: new Map(),
      isSessionBusy: () => false,
      executeAgentRun: async () => { runCount += 1; return { ok: true, result: { status: "done", finalText: "done" } }; },
      getMainWindow: () => null,
      broadcastSessionsUpdated: () => {},
      broadcastInboxChanged: () => {},
    });
    const first = await handlers.sendAgentPrompt({ sessionId: "s-idem", prompt: "只执行一次", clientRequestId: "req-xyz-1" });
    const retry = await handlers.sendAgentPrompt({ sessionId: "s-idem", prompt: "只执行一次", clientRequestId: "req-xyz-1" });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(first.runId, retry.runId);
    assert.equal(retry.deduplicated, true);
    assert.equal(runCount, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ── 第四阶段验收测试 ──
test("Phase 4: structured audit log contains no plaintext/keys; anomaly threshold triggers reauth warning", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-p4-"));
  const auditFile = path.join(tmpDir, "audit.jsonl");
  let triggered = null;
  try {
    const logger = createRemoteAuditLogger({
      filePath: auditFile,
      getThresholds: () => ({ windowMs: 60_000, maxFileReads: 3, maxPreviewPages: 5, maxErrors: 5 }),
      onAnomaly: (deviceId, info) => { triggered = { deviceId, info }; },
    });
    logger.record({
      actorSub: "sk-1234567890abcdefghijklmnop",
      deviceId: "dev-1",
      deviceName: "测试手机",
      hostId: "host-1",
      workspacePath: "/Users/fake/secret-project-name",
      resourceId: "绝密文档原文_MUST_NOT_APPEAR.docx",
      action: "workspace.previewFile",
      decision: "allow",
      policyRule: "personal",
      reasonCode: "OK",
    });
    for (let i = 0; i < 4; i++) {
      logger.trackAccess("dev-1", "测试手机", "read", 1);
    }
    await logger.flush();

    const disk = await fs.readFile(auditFile, "utf8");
    assert.ok(!disk.includes("绝密文档原文_MUST_NOT_APPEAR"), "审计日志不得记录原始文件名/正文");
    assert.ok(!disk.includes("secret-project-name"), "审计日志不得记录明文工作区路径");
    assert.ok(!disk.includes("sk-1234567890"), "审计日志不得记录密钥");
    assert.ok(triggered && triggered.deviceId === "dev-1");
    assert.ok(logger.getAlerts().length >= 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Hardening: broad workspace rejection, static download/export denial, policyCaps exposure, and UI guardrails", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-hardening-"));
  const wsA = path.join(tmpDir, "project-alpha");
  const wsB = path.join(tmpDir, "project-beta");
  await fs.mkdir(wsA, { recursive: true });
  await fs.mkdir(wsB, { recursive: true });

  try {
    // 1. 宽泛目录拦截：拒绝根目录、系统目录、用户主目录及 tmpdir 根自身，放行具体项目子目录
    const rootPath = path.parse(tmpDir).root;
    assert.equal(isBroadSystemWorkspacePath(rootPath).broad, true);
    assert.equal(isBroadSystemWorkspacePath(os.homedir()).broad, true);
    assert.equal(isBroadSystemWorkspacePath(os.tmpdir()).broad, true);
    if (process.platform === "darwin") {
      assert.equal(isBroadSystemWorkspacePath("/Users").broad, true);
    }
    assert.equal(isBroadSystemWorkspacePath(wsA).broad, false);

    assert.equal(validateGrantWorkspaces([rootPath], DEFAULT_PERSONAL_POLICY).ok, false);
    assert.equal(validateGrantWorkspaces([os.homedir()], DEFAULT_PERSONAL_POLICY).ok, false);
    assert.equal(validateGrantWorkspaces([os.tmpdir()], DEFAULT_PERSONAL_POLICY).ok, false);
    const validRes = validateGrantWorkspaces([wsA], DEFAULT_PERSONAL_POLICY);
    assert.equal(validRes.ok, true);

    // 2. 个人模式：policyCaps.managed === false，且静态设备授权强制关闭 downloadOriginal / exportOrShare
    const personalStateFile = path.join(tmpDir, "personal-state.json");
    const personalMgr = createRemoteRelayManager({
      stateFile: personalStateFile,
      appVersion: "0.5.0",
      allowPlaintextSecretsForTests: true,
      readSettings: async () => ({ remoteRelay: { enabled: false } }),
      getHostInfo: async () => ({}), listSessions: async () => [], getSession: async () => null,
      createSession: async () => ({}), sendAgentPrompt: async () => ({}), cancelAgent: async () => ({}),
      resolveApproval: async () => ({}), resolveQuestion: async () => ({}), listInbox: async () => [],
      resolveInbox: async () => ({}), listWorkspaceFiles: async () => [], readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
    });
    await personalMgr.start();
    const pCaps = personalMgr.getState().policyCaps;
    assert.equal(pCaps.managed, false);
    assert.equal(pCaps.allowDownloadOriginal, false);
    assert.equal(pCaps.allowShareOrExport, false);
    await personalMgr.stop();

    // 3. 即使恶意请求在 grant.actions 中传入 downloadOriginal: true / exportOrShare: true，仍必须强制置为 false
    const devKeys = generateX25519KeyPair();
    const seededFile = path.join(tmpDir, "seeded-state.json");
    const hostKeys = generateX25519KeyPair();
    await fs.writeFile(seededFile, JSON.stringify({
      hostId: "hard-h1",
      hostSecret: "b".repeat(64),
      privateKeyPem: hostKeys.privateKeyPem,
      publicKeyBase64: hostKeys.publicKeyBase64,
      devices: [{
        deviceId: "dev-hard",
        deviceName: "测试手机",
        publicKey: devKeys.publicKeyBase64,
        tokenHash: "c".repeat(64),
        pairedAt: "2026-01-01T00:00:00Z",
        grant: {
          issuer: "",
          userSub: "",
          hostId: "hard-h1",
          hostFingerprint: "fp-1",
          deviceId: "dev-hard",
          publicKey: devKeys.publicKeyBase64,
          deviceName: "测试手机",
          status: "approved",
          workspaces: [wsA],
          actions: { viewSessions: true, browseFiles: true, previewFiles: true, downloadOriginal: true, exportOrShare: true },
          maxClassification: "internal",
          deviceTrust: "personal-phone",
          grantVersion: 1,
        },
      }],
    }), "utf8");

    const seededMgr = createRemoteRelayManager({
      stateFile: seededFile,
      appVersion: "0.5.0",
      allowPlaintextSecretsForTests: true,
      managedPolicyProvider: async () => ({
        managed: true,
        orgName: "虚构安全单位",
        policyVersion: "2026.2",
        enforceTls: true,
        allowedRelayOrigins: ["https://relay.corp.example"],
        requireIam: true,
        allowedIssuers: ["https://iam.corp.example"],
        allowedWorkspaces: [wsA],
        maxGrantTtlHours: 72,
        allowCopyPreview: false,
        allowDownloadOriginal: true,
        allowShareOrExport: true,
        approvalAuthority: { trusted: true, source: "oa" },
        maxActions: {
          viewSessions: true,
          sendMessages: false,
          createSessions: false,
          uploadAttachments: false,
          cancelTasks: false,
          browseFiles: true,
          previewFiles: true,
          approveTasks: false,
          downloadOriginal: true,
          exportOrShare: true,
          copyContent: false,
        },
      }),
      readSettings: async () => ({ remoteRelay: { enabled: false } }),
      getHostInfo: async () => ({}), listSessions: async () => [], getSession: async () => null,
      createSession: async () => ({}), sendAgentPrompt: async () => ({}), cancelAgent: async () => ({}),
      resolveApproval: async () => ({}), resolveQuestion: async () => ({}), listInbox: async () => [],
      resolveInbox: async () => ({}), listWorkspaceFiles: async () => [], readWorkspaceFile: async () => ({ path: "", name: "", size: 0 }),
    });
    await seededMgr.start();

    const mState = seededMgr.getState();
    assert.equal(mState.managementMode, "managed");
    assert.equal(mState.policyCaps.managed, true);
    assert.equal(mState.policyCaps.maxGrantTtlHours, 72);
    assert.equal(mState.policyCaps.allowCopyPreview, false);
    assert.equal(mState.policyCaps.allowDownloadOriginal, true);
    assert.equal(mState.policyCaps.maxActions.sendMessages, false);
    assert.equal(mState.policyCaps.maxActions.downloadOriginal, false);
    assert.equal(mState.policyCaps.maxActions.exportOrShare, false);
    assert.deepEqual(mState.policyCaps.allowedWorkspaces, [wsA]);

    // 尝试越界或宽泛目录更新必须报错
    await assert.rejects(() => seededMgr.updateDeviceGrant("dev-hard", { workspaces: [wsB] }), /超出单位允许范围/);
    await assert.rejects(() => seededMgr.updateDeviceGrant("dev-hard", { workspaces: [os.homedir()] }), /禁止直接授权/);

    // 尝试强开 downloadOriginal / exportOrShare / copyContent / sendMessages 均被裁剪为 false
    const updated = await seededMgr.updateDeviceGrant("dev-hard", {
      workspaces: [wsA],
      ttlHours: 999,
      actions: {
        viewSessions: true,
        sendMessages: true,
        createSessions: true,
        uploadAttachments: true,
        cancelTasks: true,
        browseFiles: true,
        previewFiles: true,
        approveTasks: true,
        downloadOriginal: true,
        exportOrShare: true,
        copyContent: true,
      },
    });
    const dev = updated.devices.find((d) => d.deviceId === "dev-hard");
    assert.equal(dev.actions.downloadOriginal, false);
    assert.equal(dev.actions.exportOrShare, false);
    assert.equal(dev.actions.copyContent, false);
    assert.equal(dev.actions.sendMessages, false);

    // 落盘 JSON 中同样不得出现 downloadOriginal: true 或 exportOrShare: true
    const persisted = JSON.parse(await fs.readFile(seededFile, "utf8"));
    const savedGrant = persisted.devices[0].grant;
    assert.equal(savedGrant.actions.downloadOriginal, false);
    assert.equal(savedGrant.actions.exportOrShare, false);
    assert.equal(savedGrant.actions.copyContent, false);
    assert.equal(savedGrant.actions.sendMessages, false);

    // managed-error 模式下 policyCaps 必须全禁
    const errCaps = computePolicyCaps(DEFAULT_PERSONAL_POLICY, "managed-error");
    assert.equal(errCaps.allowCopyPreview, false);
    assert.equal(errCaps.maxActions.viewSessions, false);
    assert.equal(errCaps.maxActions.previewFiles, false);

    await seededMgr.stop();

    // 4. UI 源码与编译产物检查：不得再出现自由路径输入框与「下载原件」「外发/分享」复选框
    const cardSrc = await fs.readFile(path.resolve("builtin-plugins/dyworker-remote-relay/src/RemoteRelayCard.tsx"), "utf8");
    const clientBundle = await fs.readFile(path.resolve("builtin-plugins/dyworker-remote-relay/client.js"), "utf8");
    assert.ok(!cardSrc.includes("/Users/你/项目甲"), "源码不得包含自由输入任意路径的占位框");
    assert.ok(!cardSrc.includes('label: "下载原件"'), "源码不得包含设备级下载原件勾选框");
    assert.ok(!cardSrc.includes('label: "外发/分享"'), "源码不得包含设备级外发/分享勾选框");
    assert.ok(!clientBundle.includes("/Users/你/项目甲"), "构建产物不得包含自由输入任意路径占位框");
    assert.ok(!clientBundle.includes('label:"下载原件"'), "构建产物不得包含设备级下载原件勾选框");
    assert.ok(!clientBundle.includes('label:"外发/分享"'), "构建产物不得包含设备级外发/分享勾选框");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Acceptance b840d359 regression: mixed history isolation, summary-only across all formats/attachments, managed first-pair confirmation, and iOS plist", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-acc-fix-"));
  const wsA = path.join(tmpDir, "ProjectA");
  const wsB = path.join(tmpDir, "ProjectB");
  await fs.mkdir(wsA, { recursive: true });
  await fs.mkdir(wsB, { recursive: true });

  let relay;
  let mgr;
  let phoneWs;
  try {
    // 1. 混合会话：列表摘要、消息数、详情、来源不清旧消息、追问历史隔离与本地完整历史保留
    await fs.writeFile(path.join(wsA, "report.txt"), "模拟名单，第一条是 红枫 2718，第二条是 蓝杉 3141。", "utf8");
    await fs.writeFile(path.join(wsA, "table.csv"), "姓名,类别\nBOOKTEST001,甲\nBOOKTEST002,乙", "utf8");
    await fs.writeFile(path.join(wsA, "summary.xlsx"), buildFakeXlsxBuffer({
      visibleSheetName: "汇总表",
      hiddenSheetName: "HIDDEN",
      hiddenSecret: "HIDDEN_VAL",
      restrictedHeader: "姓名",
      restrictedVal: "XLSX_PERSON_SECRET_8899",
      visibleVal: "安全组",
    }));
    await fs.writeFile(path.join(wsA, "scan.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    await fs.writeFile(path.join(wsA, "normal.txt"), "ALPHA7301", "utf8");
    await fs.writeFile(path.join(wsB, "b-secret.txt"), "BETA_FILE_SECRET", "utf8");

    let session = {
      id: "mix-1",
      workspacePath: wsA,
      title: "ReviewAlpha",
      workingContext: "可能包含乙项目上下文 BETA_CTX_999",
      goal: "可能包含乙项目目标",
      messages: [
        { id: "m1", workspacePath: wsA, role: "user", content: "Review work" },
        { id: "m2", workspacePath: wsA, role: "assistant", content: "ALPHA7301" },
        { id: "m-unknown", role: "assistant", content: "来源不清旧消息 UNKNOWN_ORIGIN_777" },
        { id: "m3", workspacePath: wsB, role: "assistant", content: "项目乙样例 BETA9031" },
        {
          id: "m4",
          workspacePath: wsA,
          role: "user",
          content: "查看附件",
          attachments: [
            { id: "a1", name: "table.csv", path: path.join(wsA, "table.csv"), mimeType: "text/csv", size: 45 },
            { id: "a2", name: "scan.png", path: path.join(wsA, "scan.png"), mimeType: "image/png", size: 8, isImage: true },
            { id: "a3", name: "b-secret.txt", path: path.join(wsB, "b-secret.txt"), mimeType: "text/plain", size: 16 },
          ],
        },
      ],
    };

    const capturedPayloads = [];
    const handlers = createDesktopRemoteRelayHandlers({
      ctx: {
        sessions: {
          getAsync: async (id) => (id === session.id ? session : null),
          replace: async (val) => { if (val?.id === session.id) session = val; },
          flush: async () => {},
        },
        inbox: { list: async () => [], resolve: async () => null },
        scheduler: { cancelForSession: async () => {} },
      },
      userDataDir: tmpDir,
      appVersion: "0.5.0",
      readSettings: async () => ({ model: "mock", approvalMode: "interactive" }),
      readAllSessions: async () => [session],
      readPinnedWorkspaces: async () => [wsA],
      activeAgents: new Map(),
      isSessionBusy: () => false,
      executeAgentRun: async ({ payload }) => {
        capturedPayloads.push(payload);
        return { ok: true, result: { status: "done", finalText: "QA-Reply" } };
      },
      getMainWindow: () => null,
      broadcastSessionsUpdated: () => {},
      broadcastInboxChanged: () => {},
      readLocalImageForModel: async () => ({ ok: true, dataUrl: "data:image/png;base64,SU1BR0VfU0VDUkVU" }),
    });

    const normalCaller = {
      deviceId: "acc-dev",
      deviceName: "验收手机",
      userSub: "u1",
      issuer: "",
      hostId: "h1",
      grant: { workspaces: [wsA], maxClassification: "internal", deviceTrust: "personal-phone", actions: {}, status: "approved", deviceId: "acc-dev", deviceName: "验收手机", publicKey: "pk", hostId: "h1", hostFingerprint: "fp", issuer: "", userSub: "u1", grantVersion: 1 },
      effective: { workspaces: [wsA], maxClassification: "internal", actions: { viewSessions: true, sendMessages: true, previewFiles: true }, watermarkEnabled: false, allowDownloadOriginal: false, allowShareOrExport: false, allowCopyPreview: false, requireReauthForSensitive: false },
      policy: structuredClone(DEFAULT_PERSONAL_POLICY),
      mode: "personal",
      requestId: "r1",
    };

    const listRows = await handlers.listSessions(normalCaller);
    assert.equal(listRows.length, 1);
    assert.equal(listRows[0].messageCount, 3, "混合会话列表只计入可见且来源明确的 3 条甲消息");
    assert.ok(!JSON.stringify(listRows).includes("BETA9031"));
    assert.ok(!JSON.stringify(listRows).includes("UNKNOWN_ORIGIN_777"));

    const detail = await handlers.getSession(session.id, normalCaller);
    assert.equal(detail.isMixedSession, true);
    assert.ok(JSON.stringify(detail).includes("ALPHA7301"));
    assert.ok(!JSON.stringify(detail).includes("BETA9031"));
    assert.ok(!JSON.stringify(detail).includes("UNKNOWN_ORIGIN_777"));

    // 追问：AI 输入不含乙消息/来源不清消息/混合 workingContext/乙附件，本地完整历史保持原样
    const sendRes = await handlers.sendAgentPrompt({ sessionId: session.id, prompt: "QAOK", clientRequestId: "acc-1" }, normalCaller);
    assert.equal(sendRes.ok, true);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(capturedPayloads.length, 1);
    const sentJson = JSON.stringify(capturedPayloads[0].messages);
    assert.ok(sentJson.includes("ALPHA7301"));
    assert.ok(sentJson.includes("QAOK"));
    assert.ok(!sentJson.includes("BETA9031"));
    assert.ok(!sentJson.includes("UNKNOWN_ORIGIN_777"));
    assert.ok(!sentJson.includes("b-secret.txt"));
    assert.equal(capturedPayloads[0].workingContext, "");
    assert.equal(capturedPayloads[0].goal, "");
    assert.ok(session.messages.some((m) => String(m.content || "").includes("BETA9031")), "电脑端本地完整历史应保留");

    // 2. 仅汇总策略全链路（文本、CSV、XLSX、图片、readWorkspaceFile、聊天附件与缩略图、AI 工具守卫）
    const summaryCaller = structuredClone(normalCaller);
    summaryCaller.policy.summaryOnlyClassificationLevels = ["public", "internal"];

    const txtSum = await handlers.previewWorkspaceFile({ workspacePath: wsA, filePath: "report.txt" }, summaryCaller);
    assert.equal(txtSum.summaryOnly, true);
    assert.ok(txtSum.content.includes("非结构化文本"));
    assert.ok(!JSON.stringify(txtSum).includes("红枫 2718"));
    assert.ok(!JSON.stringify(txtSum).includes("蓝杉 3141"));

    const csvSum = await handlers.previewWorkspaceFile({ workspacePath: wsA, filePath: "table.csv" }, summaryCaller);
    assert.equal(csvSum.summaryOnly, true);
    assert.equal(csvSum.previewMode, "spreadsheet-table");
    assert.ok(JSON.stringify(csvSum).includes("2 条"));
    assert.ok(JSON.stringify(csvSum).includes("甲 1 条"));
    assert.ok(!JSON.stringify(csvSum).includes("BOOKTEST001"));
    assert.ok(!JSON.stringify(csvSum).includes("BOOKTEST002"));

    const xlsxSum = await handlers.previewWorkspaceFile({ workspacePath: wsA, filePath: "summary.xlsx" }, summaryCaller);
    assert.equal(xlsxSum.summaryOnly, true);
    assert.ok(!JSON.stringify(xlsxSum).includes("XLSX_PERSON_SECRET_8899"));

    const imgSum = await handlers.previewWorkspaceFile({ workspacePath: wsA, filePath: "scan.png" }, summaryCaller);
    assert.equal(imgSum.previewMode, "unsupported");
    assert.equal(imgSum.dataBase64, undefined);

    const readSum = await handlers.readWorkspaceFile({ workspacePath: wsA, filePath: "table.csv" }, summaryCaller);
    assert.equal(readSum.summaryOnly, true);
    assert.ok(readSum.contentText.includes("2 条"));
    assert.ok(!readSum.contentText.includes("BOOKTEST001"));

    const attCsvSum = await handlers.previewSessionAttachment({ sessionId: session.id, messageId: "m4", attachmentIndex: 0 }, summaryCaller);
    assert.equal(attCsvSum.summaryOnly, true);
    assert.ok(!JSON.stringify(attCsvSum).includes("BOOKTEST001"));

    await assert.rejects(
      () => handlers.readSessionAttachment({ sessionId: session.id, messageId: "m4", attachmentIndex: 1, thumbnail: true }, summaryCaller),
      /仅汇总/,
    );
    await assert.rejects(
      () => handlers.previewSessionAttachment({ sessionId: session.id, messageId: "m4", attachmentIndex: 2 }, normalCaller),
      /不在授权工作区内|无权访问/,
    );

    // AI 工具守卫阻止直接读取仅汇总文件并返回安全汇总
    await handlers.sendAgentPrompt({ sessionId: session.id, prompt: "检查守卫", clientRequestId: "acc-guard" }, summaryCaller);
    await new Promise((r) => setTimeout(r, 30));
    const latestGuard = capturedPayloads.at(-1).remoteToolGuard;
    const guardVerdict = await latestGuard({ name: "read_file", args: { path: path.join(wsA, "table.csv") } });
    assert.equal(guardVerdict.action, "block");
    assert.ok(guardVerdict.message.includes("仅汇总"));
    assert.ok(guardVerdict.message.includes("2 条"));
    assert.ok(!guardVerdict.message.includes("BOOKTEST001"));

    // 3. 受管模式首次配对即使带 preapproved 也必须进入待核准队列展示指纹；同公钥重连免确认
    relay = createRelayServer({ host: "127.0.0.1", port: 0, logger: { info() {} } });
    const relayInfo = await relay.listen();
    mgr = createRemoteRelayManager({
      stateFile: path.join(tmpDir, "managed-pair.json"),
      appVersion: "0.5.0",
      allowPlaintextSecretsForTests: true,
      managedPolicyProvider: async () => ({
        managed: true,
        orgName: "验收单位",
        policyVersion: "v1",
        enforceTls: true,
        allowLoopbackWsForTest: true,
        allowedRelayOrigins: [relayInfo.wsUrl.replace(/^ws:/, "http:").replace(/\/api\/.*$/, "")],
        requireIam: false,
        allowedWorkspaces: [wsA],
      }),
      readSettings: async () => ({ remoteRelay: { enabled: true, relayUrl: relayInfo.wsUrl, hostName: "受管电脑" } }),
      ...handlers,
    });
    await mgr.start();
    for (let i = 0; i < 40 && !mgr.getState().connected; i++) await new Promise((r) => setTimeout(r, 25));
    const pair1 = await mgr.createPairCode({ workspaces: [wsA] });
    const devKeys = generateX25519KeyPair();
    phoneWs = new WebSocket(relayInfo.wsUrl);
    const msgs = [];
    await new Promise((r) => phoneWs.addEventListener("open", r));
    phoneWs.addEventListener("message", (ev) => msgs.push(JSON.parse(String(ev.data))));
    phoneWs.send(JSON.stringify({
      type: "pair.claim",
      code: pair1.pairCode.code,
      deviceId: "managed-phone-1",
      deviceName: "新员工手机",
      devicePublicKey: devKeys.publicKeyBase64,
    }));
    const pendingMsg = await waitMsg(msgs, (m) => m.type === "pair.pending");
    assert.equal(pendingMsg.code, "PENDING_APPROVAL");
    assert.ok(pendingMsg.deviceFingerprint);
    await mgr.approvePendingDevice(pendingMsg.pairId, { workspaces: [wsA] });
    await waitMsg(msgs, (m) => m.type === "pair.completed");

    // 同一已核准设备重连免确认
    const pair2 = await mgr.createPairCode({ workspaces: [wsA] });
    phoneWs.send(JSON.stringify({
      type: "pair.claim",
      code: pair2.pairCode.code,
      deviceId: "managed-phone-1",
      deviceName: "新员工手机",
      devicePublicKey: devKeys.publicKeyBase64,
    }));
    await waitMsg(msgs, (m) => m.type === "pair.completed");

    // 4. iOS Info.plist 核对：含 Face ID 说明且无示例占位连接地址或 token
    const plist = await fs.readFile(path.resolve("apps/ios/DYWorkerMobile/App/Info.plist"), "utf8");
    assert.ok(plist.includes("NSFaceIDUsageDescription"));
    assert.ok(!plist.includes("YOUR_RELAY_TOKEN"));
    assert.ok(!plist.includes("your-relay-host"));
  } finally {
    phoneWs?.close();
    await mgr?.stop();
    await relay?.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("generateSafePreviewFromFile strips all scripts from ECharts HTML and extracts pure JSON option safely", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dyworker-echarts-preview-"));
  try {
    const htmlPath = path.join(tmpDir, "quarterly-echarts.html");
    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <script src="https://cdn.jsdelivr.net/npm/echarts@5/dist/echarts.min.js"></script>
</head>
<body>
  <div id="bar" style="height:260px"></div>
  <script>alert('XSS')</script>
  <script>
    // 月度隐患统计
    const months = ['1月', '2月', '3月'];
    const barChart = echarts.init(document.getElementById('bar'));
    barChart.setOption({
      title: { text: '季度隐患对比', left: 'center' },
      tooltip: {
        trigger: 'axis',
        formatter: function (params) { return params[0].name; },
      },
      xAxis: { type: 'category', data: months },
      yAxis: { type: 'value' },
      series: [{
        type: 'bar',
        name: '数量',
        data: [12, 18, 9],
        itemStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: '#256f3d' },
            { offset: 1, color: '#86efac' },
          ]),
        },
      }],
    });
  </script>
</body>
</html>`;
    await fs.writeFile(htmlPath, html, "utf8");
    const caller = {
      deviceId: "dev-echarts",
      deviceName: "测试手机",
      userSub: "emp-1",
      issuer: "",
      hostId: "h1",
      grant: { workspaces: [tmpDir], maxClassification: "internal", deviceTrust: "personal-phone", actions: {}, status: "approved", deviceId: "dev-echarts", deviceName: "测试手机", publicKey: "pk", hostId: "h1", hostFingerprint: "fp", issuer: "", userSub: "emp-1", grantVersion: 1 },
      effective: { workspaces: [tmpDir], actions: {}, maxClassification: "internal", watermarkEnabled: true, allowDownloadOriginal: false, allowShareOrExport: false, allowCopyPreview: false, requireReauthForSensitive: true },
      policy: DEFAULT_PERSONAL_POLICY,
      mode: "personal",
      requestId: "r-echarts",
    };
    const preview = await generateSafePreviewFromFile({
      resolvedPath: htmlPath,
      relPath: "quarterly-echarts.html",
      displayName: "quarterly-echarts.html",
      size: Buffer.byteLength(html, "utf8"),
      classification: "internal",
      summaryOnly: false,
      manifest: {},
      caller,
    });
    assert.equal(preview.previewMode, "static-html");
    assert.ok(!preview.content.includes("<script"));
    assert.ok(!preview.content.includes("cdn.jsdelivr.net"));
    assert.ok(!preview.content.includes("alert('XSS')"));
    assert.ok(Array.isArray(preview.echartsCharts));
    assert.equal(preview.echartsCharts.length, 1);
    const chart = preview.echartsCharts[0];
    assert.equal(chart.containerId, "bar");
    assert.equal(chart.option.title.text, "季度隐患对比");
    assert.deepEqual(chart.option.xAxis.data, ["1月", "2月", "3月"]);
    assert.equal(chart.option.tooltip.formatter, undefined);
    assert.equal(chart.option.series[0].type, "bar");
    assert.equal(chart.option.series[0].itemStyle.color.type, "linear");
    assert.equal(chart.option.series[0].itemStyle.color.colorStops.length, 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
