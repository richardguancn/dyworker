import AuthenticationServices
import CryptoKit
import Foundation
import Observation
import UIKit

enum IAMAuthError: LocalizedError {
    case invalidConfig(String)
    case cancelled
    case serverError(String)

    var errorDescription: String? {
        switch self {
        case .invalidConfig(let msg): return msg
        case .cancelled: return "已取消登录"
        case .serverError(let msg): return msg
        }
    }
}

private struct IAMLoginDefaults: Codable {
    let issuer: String
    let clientId: String
}

private struct StoredIAMSession: Codable {
    let issuer: String
    let clientId: String
    let relayUrl: String
    let userSub: String
    let userName: String
    var accessToken: String
    var expiresAt: Int64
    var refreshToken: String
}

@Observable
@MainActor
final class IAMAuthManager: NSObject, ASWebAuthenticationPresentationContextProviding {
    private static let keychainAccount = "dyworker.iam.session.v1"
    private static let defaultsAccount = "dyworker.iam.loginDefaults.v1"
    private static let callbackScheme = "dyworker"
    private static let redirectUri = "dyworker://oauth/callback"

    var issuer: String = ""
    var clientId: String = ""
    var relayUrl: String = ""
    var userSub: String = ""
    var userName: String = ""
    var loggedIn: Bool = false
    var expiresAt: Int64 = 0

    private var accessToken: String = ""
    private var refreshToken: String = ""
    private var activeSession: ASWebAuthenticationSession?
    private var refreshTask: Task<String, Error>?

    override init() {
        super.init()
        load()
    }

    var effectiveRelayUrl: String {
        let trimmed = relayUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
        let normalizedIssuer = normalizeIssuer(issuer)
        guard !normalizedIssuer.isEmpty, var comps = URLComponents(string: normalizedIssuer) else {
            return ""
        }
        comps.scheme = comps.scheme?.lowercased() == "http" ? "ws" : "wss"
        comps.path = "/api/v1/dyworker/relay"
        comps.query = nil
        comps.fragment = nil
        return comps.url?.absoluteString ?? ""
    }

    // 独立保存上一次成功使用的两项登录设置，不保留账号、令牌或自定义中继。
    private func rememberLoginDefaults() {
        guard !issuer.isEmpty, !clientId.isEmpty,
              let url = URLComponents(string: issuer),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              let data = try? JSONEncoder().encode(IAMLoginDefaults(issuer: issuer, clientId: clientId))
        else { return }
        KeychainStore.save(data, account: Self.defaultsAccount)
    }

    private func load() {
        if let data = KeychainStore.load(account: Self.defaultsAccount),
           let saved = try? JSONDecoder().decode(IAMLoginDefaults.self, from: data) {
            issuer = saved.issuer
            clientId = saved.clientId
        }
        guard let data = KeychainStore.load(account: Self.keychainAccount),
              let saved = try? JSONDecoder().decode(StoredIAMSession.self, from: data)
        else { return }
        let needsMigration = issuer != saved.issuer || clientId != saved.clientId
        issuer = saved.issuer
        clientId = saved.clientId
        if needsMigration { rememberLoginDefaults() }
        guard !saved.refreshToken.isEmpty ||
            (!saved.accessToken.isEmpty && saved.expiresAt > Int64(Date().timeIntervalSince1970)) else {
            KeychainStore.delete(account: Self.keychainAccount)
            return
        }
        relayUrl = saved.relayUrl
        userSub = saved.userSub
        userName = saved.userName
        accessToken = saved.accessToken
        refreshToken = saved.refreshToken
        expiresAt = saved.expiresAt
        loggedIn = true
    }

    private func save() {
        guard loggedIn else {
            KeychainStore.delete(account: Self.keychainAccount)
            return
        }
        let payload = StoredIAMSession(
            issuer: issuer,
            clientId: clientId,
            relayUrl: relayUrl,
            userSub: userSub,
            userName: userName,
            accessToken: accessToken,
            expiresAt: expiresAt,
            refreshToken: refreshToken
        )
        if let data = try? JSONEncoder().encode(payload) {
            KeychainStore.save(data, account: Self.keychainAccount)
        }
    }

    func normalizeIssuer(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let url = URL(string: trimmed), let scheme = url.scheme?.lowercased() else {
            return ""
        }
        let host = url.host?.lowercased() ?? ""
        let localHttp = scheme == "http" && (host == "127.0.0.1" || host == "localhost" || host == "::1")
        guard (scheme == "https" || localHttp), !host.isEmpty else { return "" }
        return trimmed.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    private func base64Url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private func randomBase64Url(byteCount: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        _ = SecRandomCopyBytes(kSecRandomDefault, byteCount, &bytes)
        return base64Url(Data(bytes))
    }

    private func decodeJwtPayload(_ jwt: String) -> [String: Any] {
        let parts = jwt.split(separator: ".")
        guard parts.count >= 2 else { return [:] }
        var str = String(parts[1])
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let rem = str.count % 4
        if rem > 0 { str += String(repeating: "=", count: 4 - rem) }
        guard let data = Data(base64Encoded: str),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return [:] }
        return obj
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        for scene in scenes {
            if let window = scene.windows.first(where: { $0.isKeyWindow }) {
                return window
            }
        }
        return ASPresentationAnchor()
    }

    func login(issuer rawIssuer: String, clientId rawClientId: String, relayUrl rawRelayUrl: String) async throws {
        let normalizedIssuer = normalizeIssuer(rawIssuer)
        let cleanClientId = rawClientId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedIssuer.isEmpty else {
            throw IAMAuthError.invalidConfig("请先填写有效的 IAM 服务地址（https://...）")
        }
        guard !cleanClientId.isEmpty else {
            throw IAMAuthError.invalidConfig("请先填写 Client ID")
        }

        let codeVerifier = randomBase64Url(byteCount: 32)
        let challengeHash = SHA256.hash(data: Data(codeVerifier.utf8))
        let codeChallenge = base64Url(Data(challengeHash))
        let state = randomBase64Url(byteCount: 16)

        guard var comps = URLComponents(string: "\(normalizedIssuer)/oauth2/authorize") else {
            throw IAMAuthError.invalidConfig("IAM 授权地址无效")
        }
        comps.queryItems = [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: cleanClientId),
            URLQueryItem(name: "redirect_uri", value: Self.redirectUri),
            URLQueryItem(name: "scope", value: "openid profile"),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge", value: codeChallenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
        ]
        guard let authURL = comps.url else {
            throw IAMAuthError.invalidConfig("无法生成登录链接")
        }

        let callbackURL: URL = try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(
                url: authURL,
                callbackURLScheme: Self.callbackScheme
            ) { [weak self] url, error in
                self?.activeSession = nil
                if let error {
                    let nsError = error as NSError
                    if nsError.domain == ASWebAuthenticationSessionErrorDomain && nsError.code == ASWebAuthenticationSessionError.canceledLogin.rawValue {
                        continuation.resume(throwing: IAMAuthError.cancelled)
                    } else {
                        continuation.resume(throwing: error)
                    }
                    return
                }
                guard let url else {
                    continuation.resume(throwing: IAMAuthError.serverError("未收到授权回调"))
                    return
                }
                continuation.resume(returning: url)
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.activeSession = session
            session.start()
        }

        guard let callbackComps = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false) else {
            throw IAMAuthError.serverError("回调地址无效")
        }
        let items = callbackComps.queryItems ?? []
        if let err = items.first(where: { $0.name == "error" })?.value {
            let desc = items.first(where: { $0.name == "error_description" })?.value ?? err
            throw IAMAuthError.serverError("登录失败：\(desc)")
        }
        guard let returnedState = items.first(where: { $0.name == "state" })?.value,
              returnedState == state,
              let code = items.first(where: { $0.name == "code" })?.value,
              !code.isEmpty
        else {
            throw IAMAuthError.serverError("回调校验失败（state 不匹配）")
        }

        let tokenJson = try await exchangeToken(issuer: normalizedIssuer, params: [
            "grant_type": "authorization_code",
            "client_id": cleanClientId,
            "code": code,
            "redirect_uri": Self.redirectUri,
            "code_verifier": codeVerifier,
        ])

        let idClaims = decodeJwtPayload((tokenJson["id_token"] as? String) ?? "")
        let accessClaims = decodeJwtPayload((tokenJson["access_token"] as? String) ?? "")
        let now = Int64(Date().timeIntervalSince1970)
        let expiresIn = Int64((tokenJson["expires_in"] as? NSNumber)?.int64Value ?? 300)

        self.issuer = normalizedIssuer
        self.clientId = cleanClientId
        self.relayUrl = rawRelayUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        self.accessToken = (tokenJson["access_token"] as? String) ?? ""
        self.refreshToken = (tokenJson["refresh_token"] as? String) ?? ""
        self.expiresAt = (accessClaims["exp"] as? NSNumber)?.int64Value ?? (now + expiresIn)
        self.userSub = (idClaims["sub"] as? String) ?? (accessClaims["sub"] as? String) ?? ""
        self.userName = (idClaims["name"] as? String) ?? (idClaims["preferred_username"] as? String) ?? self.userSub
        self.loggedIn = true
        rememberLoginDefaults()
        save()
    }

    func getValidAccessToken(forceRefresh: Bool = false) async throws -> String {
        guard loggedIn else {
            throw IAMAuthError.serverError("请先登录统一账号")
        }
        let now = Int64(Date().timeIntervalSince1970)
        if !forceRefresh && !accessToken.isEmpty && (expiresAt - now) > 60 {
            return accessToken
        }
        guard !refreshToken.isEmpty else {
            logoutLocal()
            throw IAMAuthError.serverError("登录已过期，请重新登录")
        }
        if let existingTask = refreshTask {
            return try await existingTask.value
        }

        let task = Task<String, Error> { @MainActor in
            defer { self.refreshTask = nil }
            do {
                let json = try await self.exchangeToken(issuer: self.issuer, params: [
                    "grant_type": "refresh_token",
                    "client_id": self.clientId,
                    "refresh_token": self.refreshToken,
                ])
                let newAccess = (json["access_token"] as? String) ?? ""
                let accessClaims = self.decodeJwtPayload(newAccess)
                let nowSec = Int64(Date().timeIntervalSince1970)
                let expiresIn = Int64((json["expires_in"] as? NSNumber)?.int64Value ?? 300)
                self.accessToken = newAccess
                self.expiresAt = (accessClaims["exp"] as? NSNumber)?.int64Value ?? (nowSec + expiresIn)
                if let rotated = json["refresh_token"] as? String, !rotated.isEmpty {
                    self.refreshToken = rotated
                }
                self.save()
                return newAccess
            } catch {
                self.logoutLocal()
                throw error
            }
        }
        refreshTask = task
        return try await task.value
    }

    func logout() async {
        let currentIssuer = issuer
        let currentClientId = clientId
        let currentRefresh = refreshToken
        logoutLocal()
        guard !currentIssuer.isEmpty, !currentRefresh.isEmpty,
              let url = URL(string: "\(currentIssuer)/oauth2/revoke")
        else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.httpBody = formEncode([
            "token": currentRefresh,
            "token_type_hint": "refresh_token",
            "client_id": currentClientId,
        ]).data(using: .utf8)
        _ = try? await URLSession.shared.data(for: req)
    }

    private func logoutLocal() {
        accessToken = ""
        refreshToken = ""
        userSub = ""
        userName = ""
        expiresAt = 0
        loggedIn = false
        save()
    }

    private func formEncode(_ params: [String: String]) -> String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "+&=")
        return params.map { key, val in
            let k = key.addingPercentEncoding(withAllowedCharacters: allowed) ?? key
            let v = val.addingPercentEncoding(withAllowedCharacters: allowed) ?? val
            return "\(k)=\(v)"
        }.joined(separator: "&")
    }

    private func exchangeToken(issuer: String, params: [String: String]) async throws -> [String: Any] {
        guard let url = URL(string: "\(issuer)/oauth2/token") else {
            throw IAMAuthError.invalidConfig("令牌接口地址无效")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 15
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpBody = formEncode(params).data(using: .utf8)

        let (data, response) = try await URLSession.shared.data(for: req)
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              let token = json["access_token"] as? String, !token.isEmpty
        else {
            let msg = (json["error_description"] as? String) ?? (json["error"] as? String) ?? "换取令牌失败"
            throw IAMAuthError.serverError(msg)
        }
        return json
    }
}
