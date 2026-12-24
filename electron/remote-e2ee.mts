// 桌面端与原生 iOS App 之间的端到端加密（E2EE）模块（纯 Node 原生 node:crypto）。
// 协议需与 apps/ios/DYWorkerMobile/Core/Crypto/RelayCrypto.swift 逐字节一致：
// - X25519（Curve25519）密钥交换，传输 32 字节原始公钥的 Base64
// - HKDF-SHA256 派生 32 字节会话密钥（salt="dyworker-relay-e2ee-v1", info="session-key"）
// - AES-256-GCM 对称加密（12 字节随机 nonce，16 字节 auth tag，无 AAD）
import crypto from "node:crypto";

const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const HKDF_SALT = Buffer.from("dyworker-relay-e2ee-v1", "utf8");
const HKDF_INFO = Buffer.from("session-key", "utf8");

export interface E2EEEnvelope {
  v: 1;
  nonce: string;
  ct: string;
  tag: string;
}

export interface X25519KeyPairData {
  privateKeyPem: string;
  publicKeyBase64: string;
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(String(value || ""), "utf8").digest("hex");
}

export function generateX25519KeyPair(): X25519KeyPairData {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  if (!Buffer.isBuffer(spki) || spki.length !== 44 || !spki.subarray(0, 12).equals(X25519_SPKI_PREFIX)) {
    throw new Error("X25519 SPKI 导出格式异常");
  }
  return {
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKeyBase64: spki.subarray(12).toString("base64"),
  };
}

export function deriveSharedKey(privateKeyPem: string, peerRawPublicKeyBase64: string): Buffer {
  const rawPeer = Buffer.from(String(peerRawPublicKeyBase64 || "").trim(), "base64");
  if (rawPeer.length !== 32) {
    throw new Error("对端 X25519 公钥长度必须为 32 字节");
  }
  const peerSpki = Buffer.concat([X25519_SPKI_PREFIX, rawPeer]);
  const peerPublicKey = crypto.createPublicKey({ key: peerSpki, format: "der", type: "spki" });
  const privateKey = crypto.createPrivateKey({ key: privateKeyPem, format: "pem", type: "pkcs8" });
  const sharedSecret = crypto.diffieHellman({ privateKey, publicKey: peerPublicKey });
  const derived = crypto.hkdfSync("sha256", sharedSecret, HKDF_SALT, HKDF_INFO, 32);
  return Buffer.from(derived);
}

export function encryptJson(key: Buffer, value: unknown): E2EEEnvelope {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error("AES-256-GCM 密钥长度必须为 32 字节");
  }
  const nonce = crypto.randomBytes(12);
  const plaintext = Buffer.from(JSON.stringify(value), "utf8");
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    nonce: nonce.toString("base64"),
    ct: ct.toString("base64"),
    tag: tag.toString("base64"),
  };
}

export function decryptJson<T = any>(key: Buffer, envelope: E2EEEnvelope): T {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error("AES-256-GCM 密钥长度必须为 32 字节");
  }
  if (!envelope || envelope.v !== 1 || typeof envelope.nonce !== "string" || typeof envelope.ct !== "string" || typeof envelope.tag !== "string") {
    throw new Error("密文信封格式无效");
  }
  const nonce = Buffer.from(envelope.nonce, "base64");
  const ct = Buffer.from(envelope.ct, "base64");
  const tag = Buffer.from(envelope.tag, "base64");
  if (nonce.length !== 12 || tag.length !== 16) {
    throw new Error("密文 nonce 或 tag 长度无效");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(plaintext.toString("utf8")) as T;
}
