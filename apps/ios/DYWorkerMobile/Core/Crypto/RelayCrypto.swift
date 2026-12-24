import CryptoKit
import Foundation

/// 与桌面端 electron/remote-e2ee.mts 逐字节一致的端到端加密实现：
/// - X25519（Curve25519）密钥交换，传输 32 字节原始公钥的 Base64
/// - HKDF-SHA256 派生 32 字节对称密钥（salt="dyworker-relay-e2ee-v1", info="session-key"）
/// - AES-256-GCM 加密（12B nonce, 16B tag, 无 AAD）
public enum RelayCryptoError: LocalizedError {
    case invalidPublicKey
    case invalidEnvelope
    case invalidKey

    public var errorDescription: String? {
        switch self {
        case .invalidPublicKey: return "公钥格式无效（必须为 32 字节 Base64）"
        case .invalidEnvelope: return "密文信封格式无效"
        case .invalidKey: return "会话密钥无效"
        }
    }
}

public struct E2EEEnvelope: Codable, Sendable, Equatable {
    public let v: Int
    public let nonce: String
    public let ct: String
    public let tag: String

    public init(v: Int = 1, nonce: String, ct: String, tag: String) {
        self.v = v
        self.nonce = nonce
        self.ct = ct
        self.tag = tag
    }
}

public enum RelayCrypto {
    private static let hkdfSalt = Data("dyworker-relay-e2ee-v1".utf8)
    private static let hkdfInfo = Data("session-key".utf8)

    public static func generateKeyPair() -> Curve25519.KeyAgreement.PrivateKey {
        Curve25519.KeyAgreement.PrivateKey()
    }

    public static func publicKeyBase64(_ privateKey: Curve25519.KeyAgreement.PrivateKey) -> String {
        privateKey.publicKey.rawRepresentation.base64EncodedString()
    }

    public static func privateKeyRawBase64(_ privateKey: Curve25519.KeyAgreement.PrivateKey) -> String {
        privateKey.rawRepresentation.base64EncodedString()
    }

    public static func privateKey(fromRawBase64 raw: String) throws -> Curve25519.KeyAgreement.PrivateKey {
        guard let data = Data(base64Encoded: raw), data.count == 32 else {
            throw RelayCryptoError.invalidKey
        }
        return try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: data)
    }

    public static func deriveSharedKey(
        privateKey: Curve25519.KeyAgreement.PrivateKey,
        peerPublicKeyBase64: String
    ) throws -> SymmetricKey {
        guard let peerData = Data(base64Encoded: peerPublicKeyBase64.trimmingCharacters(in: .whitespacesAndNewlines)),
              peerData.count == 32
        else {
            throw RelayCryptoError.invalidPublicKey
        }
        let peerPublicKey = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: peerData)
        let sharedSecret = try privateKey.sharedSecretFromKeyAgreement(with: peerPublicKey)
        return sharedSecret.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: hkdfSalt,
            sharedInfo: hkdfInfo,
            outputByteCount: 32
        )
    }

    public static func encryptJSON(_ object: Any, key: SymmetricKey) throws -> E2EEEnvelope {
        let plaintext = try JSONSerialization.data(withJSONObject: object, options: [])
        let sealed = try AES.GCM.seal(plaintext, using: key)
        return E2EEEnvelope(
            v: 1,
            nonce: Data(sealed.nonce).base64EncodedString(),
            ct: sealed.ciphertext.base64EncodedString(),
            tag: sealed.tag.base64EncodedString()
        )
    }

    public static func encryptData(_ plaintext: Data, key: SymmetricKey) throws -> E2EEEnvelope {
        let sealed = try AES.GCM.seal(plaintext, using: key)
        return E2EEEnvelope(
            v: 1,
            nonce: Data(sealed.nonce).base64EncodedString(),
            ct: sealed.ciphertext.base64EncodedString(),
            tag: sealed.tag.base64EncodedString()
        )
    }

    public static func decryptData(_ envelope: E2EEEnvelope, key: SymmetricKey) throws -> Data {
        guard envelope.v == 1,
              let nonceData = Data(base64Encoded: envelope.nonce), nonceData.count == 12,
              let ctData = Data(base64Encoded: envelope.ct),
              let tagData = Data(base64Encoded: envelope.tag), tagData.count == 16
        else {
            throw RelayCryptoError.invalidEnvelope
        }
        let nonce = try AES.GCM.Nonce(data: nonceData)
        let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ctData, tag: tagData)
        return try AES.GCM.open(box, using: key)
    }

    public static func decryptJSON(_ envelope: E2EEEnvelope, key: SymmetricKey) throws -> [String: Any] {
        let data = try decryptData(envelope, key: key)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw RelayCryptoError.invalidEnvelope
        }
        return obj
    }
}
