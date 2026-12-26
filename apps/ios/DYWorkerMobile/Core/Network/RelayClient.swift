import CryptoKit
import Foundation

enum RelayClientError: LocalizedError {
    case notConnected
    case invalidURL
    case timeout
    case serverError(String)

    var errorDescription: String? {
        switch self {
        case .notConnected: return "尚未连接到电脑"
        case .invalidURL: return "中继地址格式无效"
        case .timeout: return "请求超时，请检查电脑是否在线"
        case .serverError(let message): return message
        }
    }
}

@MainActor
final class RelayClient {
    private static let maxWebSocketMessageSize = 16 * 1024 * 1024

    private enum ChannelMode {
        case none
        case host(PairedHost)
        case account(String)
    }

    private var wsTask: URLSessionWebSocketTask?
    private var session: URLSession
    private var host: PairedHost?
    private var sharedKey: SymmetricKey?
    private var channelMode: ChannelMode = .none
    private var openTask: Task<Void, Never>?
    private var activeOpenId: UUID?
    private var heartbeatTask: Task<Void, Never>?
    private var receiveTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var authRefreshTask: Task<Void, Never>?
    private var shouldStayConnected = false
    private var hasBearerAuth = false
    private var isHostChannelReady = false
    private var lastActivityAt: Date = .distantPast
    private var reconnectAttempt = 0
    private var activeRelayUrl: String?
    private var pendingRpcs: [String: CheckedContinuation<[String: Any], Error>] = [:]
    private var hostReadyWaiters: [UUID: CheckedContinuation<Void, Error>] = [:]
    private var pairContinuation: CheckedContinuation<PairedHost, Error>?
    private var pairingContext: (relayUrl: String, deviceId: String, privateKey: Curve25519.KeyAgreement.PrivateKey)?
    private var accountHostsContinuation: CheckedContinuation<[AccountHostSummary], Error>?
    private var accountConnectContinuation: CheckedContinuation<PairedHost, Error>?
    private var accountConnectContext: (relayUrl: String, deviceId: String, privateKey: Curve25519.KeyAgreement.PrivateKey)?

    var bearerTokenProvider: ((_ forceRefresh: Bool) async throws -> String)?
    var onStatusChange: ((ConnectionStatus) -> Void)?
    var onEvent: ((String, [String: Any]) -> Void)?
    var onAccountHosts: (([AccountHostSummary]) -> Void)?
    var onPendingApproval: ((String, String?) -> Void)?
    var onRevoked: ((String) -> Void)?

    init() {
        let config = URLSessionConfiguration.default
        config.waitsForConnectivity = false
        self.session = URLSession(configuration: config)
    }

    func normalizeRelayURL(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        var normalized = trimmed
        if normalized.lowercased().hasPrefix("https://") {
            normalized = "wss://" + normalized.dropFirst(8)
        } else if normalized.lowercased().hasPrefix("http://") {
            normalized = "ws://" + normalized.dropFirst(7)
        }
        guard var components = URLComponents(string: normalized),
              components.scheme == "ws" || components.scheme == "wss"
        else { return nil }
        if components.path.isEmpty || components.path == "/" {
            components.path = "/api/v1/dyworker/relay"
        }
        return components.url
    }

    private func isLoopbackHost(_ host: String?) -> Bool {
        guard let h = host?.lowercased() else { return false }
        return h == "127.0.0.1" || h == "localhost" || h == "::1" || h == "[::1]"
    }

    private func nonEmptyString(_ raw: Any?) -> String? {
        guard let str = raw as? String else { return nil }
        let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private func friendlyConnectionError(_ error: Error, url: URL, task: URLSessionWebSocketTask? = nil) -> Error {
        if let http = task?.response as? HTTPURLResponse, http.statusCode == 401 {
            return RelayClientError.serverError("中继身份校验失败（401），请检查账号登录状态及服务端允许的 Client ID 列表")
        }
        if let urlError = error as? URLError {
            if urlError.code == .badServerResponse || urlError.code == .userAuthenticationRequired {
                return RelayClientError.serverError("中继身份校验失败（401），请检查账号登录状态及服务端允许的 Client ID 列表")
            }
            switch urlError.code {
            case .cannotConnectToHost, .timedOut, .networkConnectionLost, .cannotFindHost, .notConnectedToInternet:
                return RelayClientError.serverError(
                    "无法连接到 \(url.absoluteString)。请确认：1) 网络连通；2) 如为局域网地址请允许「本地网络」权限；3) 服务端端口 \(url.port ?? (url.scheme == "wss" ? 443 : 4320)) 可访问。"
                )
            default:
                break
            }
        }
        return error
    }

    private func markHostReady() {
        isHostChannelReady = true
        let waiters = hostReadyWaiters
        hostReadyWaiters.removeAll()
        for cont in waiters.values {
            cont.resume()
        }
    }

    private func failHostReadyWaiters(with error: Error) {
        isHostChannelReady = false
        let waiters = hostReadyWaiters
        hostReadyWaiters.removeAll()
        for cont in waiters.values {
            cont.resume(throwing: error)
        }
    }

    private func waitForHostReady(timeoutSeconds: Double = 4) async throws {
        if isHostChannelReady, let task = wsTask, task.state == .running {
            return
        }
        let waiterId = UUID()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            self.hostReadyWaiters[waiterId] = continuation
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(timeoutSeconds))
                guard let self, let cont = self.hostReadyWaiters.removeValue(forKey: waiterId) else { return }
                cont.resume(throwing: RelayClientError.notConnected)
            }
        }
    }

    private func resetTransport(clearMode: Bool) {
        openTask?.cancel()
        openTask = nil
        activeOpenId = nil
        reconnectTask?.cancel()
        reconnectTask = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil
        authRefreshTask?.cancel()
        authRefreshTask = nil
        receiveTask?.cancel()
        receiveTask = nil
        let oldTask = wsTask
        wsTask = nil
        hasBearerAuth = false
        isHostChannelReady = false
        oldTask?.cancel(with: .normalClosure, reason: nil)
        failAllPending(with: RelayClientError.notConnected)
        if clearMode {
            shouldStayConnected = false
            channelMode = .none
            activeRelayUrl = nil
            failHostReadyWaiters(with: RelayClientError.notConnected)
        }
    }

    private func failPendingAccountContinuations(with error: Error) {
        if let cont = accountHostsContinuation {
            accountHostsContinuation = nil
            cont.resume(throwing: error)
        }
        if let cont = accountConnectContinuation {
            accountConnectContinuation = nil
            accountConnectContext = nil
            cont.resume(throwing: error)
        }
    }

    func pair(relayUrl rawUrl: String, code: String, deviceName: String, deviceId: String) async throws -> PairedHost {
        guard let url = normalizeRelayURL(rawUrl) else {
            throw RelayClientError.invalidURL
        }
        #if !targetEnvironment(simulator)
        if isLoopbackHost(url.host) {
            throw RelayClientError.serverError(
                "真机无法连接 127.0.0.1，请改填电脑的局域网 IP（如 ws://192.168.x.x:4320/api/v1/dyworker/relay）或重新扫描桌面端生成的二维码"
            )
        }
        #endif
        disconnect()

        let privateKey = RelayCrypto.generateKeyPair()
        let trimmedDeviceId = deviceId.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedDeviceId = trimmedDeviceId.isEmpty ? UUID().uuidString.lowercased() : trimmedDeviceId
        let normalizedCode = code.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        pairingContext = (relayUrl: url.absoluteString, deviceId: resolvedDeviceId, privateKey: privateKey)

        let task = session.webSocketTask(with: url)
        task.maximumMessageSize = Self.maxWebSocketMessageSize
        wsTask = task
        task.resume()
        startReceiveLoop(task: task)

        let claimPayload: [String: Any] = [
            "type": "pair.claim",
            "code": normalizedCode,
            "deviceId": resolvedDeviceId,
            "deviceName": deviceName,
            "devicePublicKey": RelayCrypto.publicKeyBase64(privateKey),
        ]

        return try await withCheckedThrowingContinuation { continuation in
            self.pairContinuation = continuation
            Task { @MainActor in
                do {
                    try await self.sendRaw(claimPayload, task: task)
                } catch {
                    if let cont = self.pairContinuation {
                        self.pairContinuation = nil
                        self.pairingContext = nil
                        cont.resume(throwing: self.friendlyConnectionError(error, url: url))
                    }
                }
            }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(120))
                if let cont = self.pairContinuation {
                    self.pairContinuation = nil
                    self.pairingContext = nil
                    cont.resume(throwing: RelayClientError.timeout)
                }
            }
        }
    }

    func connect(to host: PairedHost) {
        resetTransport(clearMode: false)
        self.host = host
        self.channelMode = .host(host)
        self.shouldStayConnected = true
        self.reconnectAttempt = 0
        do {
            let priv = try RelayCrypto.privateKey(fromRawBase64: host.devicePrivateKeyRaw)
            self.sharedKey = try RelayCrypto.deriveSharedKey(
                privateKey: priv,
                peerPublicKeyBase64: host.hostPublicKey
            )
        } catch {
            onStatusChange?(.error("密钥初始化失败"))
            return
        }
        openSocket()
    }

    private func makeWebSocketTask(url: URL, bearerToken: String?) -> URLSessionWebSocketTask {
        var req = URLRequest(url: url)
        if let bearerToken, !bearerToken.isEmpty {
            req.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "Authorization")
        }
        let task = session.webSocketTask(with: req)
        task.maximumMessageSize = Self.maxWebSocketMessageSize
        return task
    }

    private func awaitAccountHosts(task: URLSessionWebSocketTask, url: URL, timeoutSeconds: Double = 8) async throws -> [AccountHostSummary] {
        if let stale = accountHostsContinuation {
            accountHostsContinuation = nil
            stale.resume(throwing: RelayClientError.notConnected)
        }
        return try await withCheckedThrowingContinuation { continuation in
            self.accountHostsContinuation = continuation
            Task { @MainActor in
                do {
                    try await self.sendRaw(["type": "account.listHosts"], task: task)
                } catch {
                    if let cont = self.accountHostsContinuation {
                        self.accountHostsContinuation = nil
                        cont.resume(throwing: self.friendlyConnectionError(error, url: url, task: task))
                    }
                }
            }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(timeoutSeconds))
                if let cont = self.accountHostsContinuation {
                    self.accountHostsContinuation = nil
                    cont.resume(throwing: RelayClientError.timeout)
                }
            }
        }
    }

    private func fetchAccountHostsOnce(url: URL, timeoutSeconds: Double = 8) async throws -> [AccountHostSummary] {
        let token = try await bearerTokenProvider?(false)
        guard let token, !token.isEmpty else {
            throw RelayClientError.serverError("未获取到统一账号凭证，请重新登录")
        }
        let tempTask = makeWebSocketTask(url: url, bearerToken: token)
        tempTask.resume()
        defer { tempTask.cancel(with: .normalClosure, reason: nil) }

        do {
            let list = try await withThrowingTaskGroup(of: [AccountHostSummary].self) { group in
                group.addTask { @MainActor [weak self] in
                    guard let self else { throw RelayClientError.notConnected }
                    try await self.sendRaw(["type": "account.listHosts"], task: tempTask)
                    while !Task.isCancelled {
                        let message = try await tempTask.receive()
                        let rawText: String?
                        switch message {
                        case .string(let text): rawText = text
                        case .data(let data): rawText = String(data: data, encoding: .utf8)
                        @unknown default: rawText = nil
                        }
                        guard let text = rawText,
                              let data = text.data(using: .utf8),
                              let msg = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                              let type = msg["type"] as? String
                        else { continue }
                        if type == "account.hosts" {
                            guard let rawHosts = msg["hosts"],
                                  let hostData = try? JSONSerialization.data(withJSONObject: rawHosts),
                                  let decoded = try? JSONDecoder().decode([AccountHostSummary].self, from: hostData)
                            else {
                                throw RelayClientError.serverError("在线电脑列表解析失败")
                            }
                            return decoded
                        } else if type == "error" {
                            let errMsg = (msg["message"] as? String) ?? "中继错误"
                            throw RelayClientError.serverError(errMsg)
                        }
                    }
                    throw RelayClientError.timeout
                }
                group.addTask {
                    try await Task.sleep(for: .seconds(timeoutSeconds))
                    throw RelayClientError.timeout
                }
                guard let first = try await group.next() else {
                    throw RelayClientError.timeout
                }
                group.cancelAll()
                return first
            }
            onAccountHosts?(list)
            return list
        } catch let relayErr as RelayClientError {
            throw relayErr
        } catch {
            throw friendlyConnectionError(error, url: url, task: tempTask)
        }
    }

    private func openAccountChannel(url: URL) async throws -> [AccountHostSummary] {
        let targetRelayUrl = url.absoluteString
        resetTransport(clearMode: false)
        self.host = nil
        self.channelMode = .account(targetRelayUrl)
        self.activeRelayUrl = targetRelayUrl
        self.shouldStayConnected = true

        let token = try await bearerTokenProvider?(false)
        guard case .account(let currentUrl) = self.channelMode,
              currentUrl == targetRelayUrl,
              self.shouldStayConnected
        else {
            throw RelayClientError.notConnected
        }
        guard let token, !token.isEmpty else {
            throw RelayClientError.serverError("未获取到统一账号凭证，请重新登录")
        }

        let task = makeWebSocketTask(url: url, bearerToken: token)
        wsTask = task
        hasBearerAuth = true
        task.resume()
        startReceiveLoop(task: task)
        startHeartbeat(task: task)
        startAuthRefreshLoop(task: task)
        return try await awaitAccountHosts(task: task, url: url)
    }

    @discardableResult
    func connectAccountChannel(relayUrl rawUrl: String) async throws -> [AccountHostSummary] {
        guard let url = normalizeRelayURL(rawUrl) else {
            throw RelayClientError.invalidURL
        }
        // 已在同一中继上有带 Bearer 凭证的活动连接时直接复用，不踢断当前会话
        if let existingTask = wsTask,
           existingTask.state == .running,
           hasBearerAuth,
           activeRelayUrl == url.absoluteString {
            return try await awaitAccountHosts(task: existingTask, url: url)
        }
        // 当前已绑定主机但无法复用主通道时，走独立临时连接查询列表，绝不拆掉当前主机连接
        if case .host = channelMode {
            return try await fetchAccountHostsOnce(url: url)
        }
        return try await openAccountChannel(url: url)
    }

    func requestAccountHosts() async throws {
        guard let task = wsTask else {
            throw RelayClientError.notConnected
        }
        try await sendRaw(["type": "account.listHosts"], task: task)
    }

    func connectAccountHost(relayUrl rawUrl: String, hostId: String, deviceName: String, deviceId: String) async throws -> PairedHost {
        guard let url = normalizeRelayURL(rawUrl) else {
            throw RelayClientError.invalidURL
        }
        let previousHost: PairedHost?
        if case .host(let existingHost) = channelMode {
            previousHost = existingHost
        } else {
            previousHost = nil
        }

        let needsAccountChannel: Bool
        if case .account(let currentUrl) = channelMode,
           currentUrl == url.absoluteString,
           wsTask != nil,
           wsTask?.state == .running,
           hasBearerAuth {
            needsAccountChannel = false
        } else {
            needsAccountChannel = true
        }

        do {
            if needsAccountChannel {
                // 若当前连着别的旧主机，先同步 UI 状态再切到干净的 .account 通道避免残留旧 client 映射
                if previousHost != nil {
                    onStatusChange?(.connecting)
                    resetTransport(clearMode: false)
                    self.host = nil
                    self.channelMode = .none
                }
                _ = try await openAccountChannel(url: url)
            }
            guard let task = wsTask else {
                throw RelayClientError.notConnected
            }
            let privateKey = RelayCrypto.generateKeyPair()
            let trimmedDeviceId = deviceId.trimmingCharacters(in: .whitespacesAndNewlines)
            let resolvedDeviceId = trimmedDeviceId.isEmpty ? UUID().uuidString.lowercased() : trimmedDeviceId
            accountConnectContext = (relayUrl: url.absoluteString, deviceId: resolvedDeviceId, privateKey: privateKey)

            let payload: [String: Any] = [
                "type": "account.connect",
                "hostId": hostId,
                "deviceId": resolvedDeviceId,
                "deviceName": deviceName,
                "devicePublicKey": RelayCrypto.publicKeyBase64(privateKey),
            ]

            return try await withCheckedThrowingContinuation { continuation in
                self.accountConnectContinuation = continuation
                Task { @MainActor in
                    do {
                        try await self.sendRaw(payload, task: task)
                    } catch {
                        if let cont = self.accountConnectContinuation {
                            self.accountConnectContinuation = nil
                            self.accountConnectContext = nil
                            cont.resume(throwing: self.friendlyConnectionError(error, url: url, task: task))
                        }
                    }
                }
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(120))
                    if let cont = self.accountConnectContinuation {
                        self.accountConnectContinuation = nil
                        self.accountConnectContext = nil
                        cont.resume(throwing: RelayClientError.timeout)
                    }
                }
            }
        } catch {
            // 切机失败且尚未绑定新主机时，自动恢复原主机连接避免卡死在无主机状态
            if let previousHost, self.host == nil {
                self.connect(to: previousHost)
            }
            throw error
        }
    }

    func disconnect() {
        resetTransport(clearMode: true)
        failPendingAccountContinuations(with: RelayClientError.notConnected)
        if let cont = pairContinuation {
            pairContinuation = nil
            pairingContext = nil
            cont.resume(throwing: RelayClientError.notConnected)
        }
        onStatusChange?(.disconnected)
    }

    func ensureConnectedIfNeeded() {
        guard shouldStayConnected, case .host = channelMode else { return }
        guard let task = wsTask, task.state == .running else {
            if openTask == nil {
                reconnectAttempt = 0
                openSocket()
            }
            return
        }
        if Date().timeIntervalSince(lastActivityAt) > 45 {
            reconnectAttempt = 0
            openSocket()
            return
        }
        Task { @MainActor [weak self] in
            guard let self, self.wsTask === task else { return }
            do {
                try await self.sendRaw(["type": "ping"], task: task)
            } catch {
                guard self.wsTask === task else { return }
                self.handleSocketClose(task: task, error: error)
            }
        }
    }

    private func makeEncryptedFrame(id: String, host: PairedHost, key: SymmetricKey, method: String, params: [String: Any]) throws -> [String: Any] {
        let requestObj: [String: Any] = [
            "kind": "req",
            "id": id,
            "method": method,
            "params": params,
        ]
        let envelope = try RelayCrypto.encryptJSON(requestObj, key: key)
        return [
            "type": "envelope",
            "id": id,
            "hostId": host.hostId,
            "deviceId": host.deviceId,
            "payload": [
                "v": envelope.v,
                "nonce": envelope.nonce,
                "ct": envelope.ct,
                "tag": envelope.tag,
            ],
        ]
    }

    func call(_ method: String, params: [String: Any] = [:], timeoutSeconds: Double = 20) async throws -> [String: Any] {
        if case .host = channelMode, host != nil, sharedKey != nil {
            let taskRunning = (wsTask?.state == .running)
            if !taskRunning || !isHostChannelReady {
                if !taskRunning && openTask == nil {
                    reconnectAttempt = 0
                    openSocket()
                }
                try await waitForHostReady(timeoutSeconds: 4)
            }
        }
        guard let task = wsTask, task.state == .running, let host, let key = sharedKey else {
            throw RelayClientError.notConnected
        }
        let id = UUID().uuidString.lowercased()
        let frame = try makeEncryptedFrame(id: id, host: host, key: key, method: method, params: params)
        do {
            try await sendRaw(frame, task: task)
        } catch {
            if self.wsTask === task {
                self.handleSocketClose(task: task, error: error)
            }
            guard shouldStayConnected,
                  case .host = channelMode,
                  self.host != nil,
                  self.sharedKey != nil
            else {
                throw RelayClientError.notConnected
            }
            // 死链发送失败时立即重连并重试一次，避免偶发闪断直接弹窗
            reconnectTask?.cancel()
            reconnectTask = nil
            reconnectAttempt = 0
            openSocket()
            try await waitForHostReady(timeoutSeconds: 4)
            guard let retryTask = wsTask, retryTask.state == .running else {
                throw RelayClientError.notConnected
            }
            do {
                try await sendRaw(frame, task: retryTask)
            } catch {
                if self.wsTask === retryTask {
                    self.handleSocketClose(task: retryTask, error: error)
                }
                throw RelayClientError.notConnected
            }
        }

        return try await withCheckedThrowingContinuation { continuation in
            pendingRpcs[id] = continuation
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(timeoutSeconds))
                if let cont = self.pendingRpcs.removeValue(forKey: id) {
                    cont.resume(throwing: RelayClientError.timeout)
                }
            }
        }
    }

    private func openSocket() {
        guard case .host(let targetHost) = channelMode,
              let url = normalizeRelayURL(targetHost.relayUrl)
        else {
            onStatusChange?(.error("中继地址无效"))
            return
        }
        openTask?.cancel()
        receiveTask?.cancel()
        heartbeatTask?.cancel()
        authRefreshTask?.cancel()
        let oldTask = wsTask
        wsTask = nil
        hasBearerAuth = false
        isHostChannelReady = false
        oldTask?.cancel(with: .goingAway, reason: nil)
        activeRelayUrl = url.absoluteString

        onStatusChange?(.connecting)
        let opId = UUID()
        self.activeOpenId = opId
        openTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.activeOpenId == opId {
                    self.openTask = nil
                }
            }
            let token = try? await self.bearerTokenProvider?(false)
            guard !Task.isCancelled,
                  case .host(let currentHost) = self.channelMode,
                  currentHost.hostId == targetHost.hostId,
                  self.shouldStayConnected
            else { return }
            let task = self.makeWebSocketTask(url: url, bearerToken: token)
            self.wsTask = task
            self.hasBearerAuth = (token != nil && !(token ?? "").isEmpty)
            task.resume()
            self.startReceiveLoop(task: task)
            do {
                try await self.sendRaw([
                    "type": "client.auth",
                    "hostId": targetHost.hostId,
                    "deviceId": targetHost.deviceId,
                    "deviceToken": targetHost.deviceToken,
                ], task: task)
                self.startHeartbeat(task: task)
                if self.hasBearerAuth {
                    self.startAuthRefreshLoop(task: task)
                }
            } catch {
                guard self.wsTask === task else { return }
                self.handleSocketClose(task: task, error: error)
            }
        }
    }

    private func startAuthRefreshLoop(task: URLSessionWebSocketTask) {
        authRefreshTask?.cancel()
        authRefreshTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(180))
                guard let self, self.wsTask === task, let provider = self.bearerTokenProvider else { return }
                if let nextToken = try? await provider(true) {
                    try? await self.sendRaw(["type": "auth.refresh", "accessToken": nextToken], task: task)
                }
            }
        }
    }

    private func startHeartbeat(task: URLSessionWebSocketTask) {
        heartbeatTask?.cancel()
        heartbeatTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(25))
                guard let self, self.wsTask === task else { return }
                do {
                    try await self.sendRaw(["type": "ping"], task: task)
                } catch {
                    guard self.wsTask === task else { return }
                    self.handleSocketClose(task: task, error: error)
                    return
                }
            }
        }
    }

    private func startReceiveLoop(task: URLSessionWebSocketTask) {
        receiveTask?.cancel()
        receiveTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                do {
                    let message = try await task.receive()
                    guard let self, self.wsTask === task else { return }
                    switch message {
                    case .string(let text):
                        self.handleIncomingText(text, task: task)
                    case .data(let data):
                        if let text = String(data: data, encoding: .utf8) {
                            self.handleIncomingText(text, task: task)
                        }
                    @unknown default:
                        break
                    }
                } catch {
                    guard let self, self.wsTask === task else { return }
                    self.handleSocketClose(task: task, error: error)
                    return
                }
            }
        }
    }

    private func handleIncomingText(_ text: String, task: URLSessionWebSocketTask) {
        lastActivityAt = Date()
        guard let data = text.data(using: .utf8),
              let msg = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let type = msg["type"] as? String
        else { return }

        switch type {
        case "pair.completed":
            guard let ctx = pairingContext,
                  let hostId = msg["hostId"] as? String,
                  let hostName = msg["hostName"] as? String,
                  let hostPublicKey = msg["hostPublicKey"] as? String,
                  let deviceToken = msg["deviceToken"] as? String
            else {
                pairContinuation?.resume(throwing: RelayClientError.serverError("配对响应数据不完整"))
                pairContinuation = nil
                return
            }
            let platform = (msg["platform"] as? String) ?? "darwin"
            let paired = PairedHost(
                hostId: hostId,
                hostName: hostName,
                platform: platform,
                relayUrl: ctx.relayUrl,
                deviceId: ctx.deviceId,
                deviceToken: deviceToken,
                hostPublicKey: hostPublicKey,
                devicePrivateKeyRaw: RelayCrypto.privateKeyRawBase64(ctx.privateKey),
                pairedAt: Date(),
                hostFingerprint: nonEmptyString(msg["hostFingerprint"])
            )
            self.host = paired
            self.channelMode = .host(paired)
            self.activeRelayUrl = ctx.relayUrl
            self.shouldStayConnected = true
            self.sharedKey = try? RelayCrypto.deriveSharedKey(
                privateKey: ctx.privateKey,
                peerPublicKeyBase64: hostPublicKey
            )
            self.pairingContext = nil
            startHeartbeat(task: task)
            markHostReady()
            onStatusChange?(.connected)
            if let cont = pairContinuation {
                pairContinuation = nil
                cont.resume(returning: paired)
            }

        case "pair.pending":
            let message = (msg["message"] as? String) ?? "等待电脑端核准此设备访问权限"
            let fp = nonEmptyString(msg["deviceFingerprint"])
            onPendingApproval?(message, fp)
            onStatusChange?(.pendingApproval(fp.map { "待电脑核准（\($0)）" } ?? "待电脑核准"))

        case "pair.error":
            let message = (msg["message"] as? String) ?? "配对失败"
            pairingContext = nil
            onPendingApproval?("", nil)
            if let cont = pairContinuation {
                pairContinuation = nil
                cont.resume(throwing: RelayClientError.serverError(message))
            }

        case "account.connectPending":
            let message = (msg["message"] as? String) ?? "等待电脑端核准此设备访问权限"
            let fp = nonEmptyString(msg["deviceFingerprint"])
            onPendingApproval?(message, fp)
            onStatusChange?(.pendingApproval(fp.map { "待电脑核准（\($0)）" } ?? "待电脑核准"))

        case "account.hosts":
            if let rawHosts = msg["hosts"],
               let data = try? JSONSerialization.data(withJSONObject: rawHosts),
               let list = try? JSONDecoder().decode([AccountHostSummary].self, from: data) {
                onAccountHosts?(list)
                if let cont = accountHostsContinuation {
                    accountHostsContinuation = nil
                    cont.resume(returning: list)
                }
            } else if let cont = accountHostsContinuation {
                accountHostsContinuation = nil
                cont.resume(throwing: RelayClientError.serverError("在线电脑列表解析失败"))
            }

        case "account.connected":
            guard let ctx = accountConnectContext,
                  let hostId = msg["hostId"] as? String,
                  let hostName = msg["hostName"] as? String,
                  let hostPublicKey = msg["hostPublicKey"] as? String,
                  let deviceToken = msg["deviceToken"] as? String
            else {
                accountConnectContinuation?.resume(throwing: RelayClientError.serverError("连接响应数据不完整"))
                accountConnectContinuation = nil
                return
            }
            let platform = (msg["platform"] as? String) ?? "darwin"
            let paired = PairedHost(
                hostId: hostId,
                hostName: hostName,
                platform: platform,
                relayUrl: ctx.relayUrl,
                deviceId: ctx.deviceId,
                deviceToken: deviceToken,
                hostPublicKey: hostPublicKey,
                devicePrivateKeyRaw: RelayCrypto.privateKeyRawBase64(ctx.privateKey),
                pairedAt: Date(),
                hostFingerprint: nonEmptyString(msg["hostFingerprint"])
            )
            self.host = paired
            self.channelMode = .host(paired)
            self.shouldStayConnected = true
            self.sharedKey = try? RelayCrypto.deriveSharedKey(
                privateKey: ctx.privateKey,
                peerPublicKeyBase64: hostPublicKey
            )
            self.accountConnectContext = nil
            markHostReady()
            onStatusChange?(.connected)
            if let cont = accountConnectContinuation {
                accountConnectContinuation = nil
                cont.resume(returning: paired)
            }

        case "account.error":
            let message = (msg["message"] as? String) ?? "账号直连失败"
            accountConnectContext = nil
            if let cont = accountConnectContinuation {
                accountConnectContinuation = nil
                cont.resume(throwing: RelayClientError.serverError(message))
            }

        case "client.ready":
            reconnectAttempt = 0
            let online = (msg["hostOnline"] as? Bool) ?? false
            if online {
                markHostReady()
            } else {
                isHostChannelReady = false
            }
            onStatusChange?(online ? .connected : .waitingForHost)
            // 已认证连接顺带拉取同账号在线电脑，便于旧 hostId 失效时自动发现新主机
            if hasBearerAuth {
                Task { @MainActor [weak self] in
                    guard let self, self.wsTask === task else { return }
                    try? await self.sendRaw(["type": "account.listHosts"], task: task)
                }
            }

        case "host.status":
            let online = (msg["online"] as? Bool) ?? false
            if online {
                markHostReady()
            } else {
                isHostChannelReady = false
            }
            onStatusChange?(online ? .connected : .waitingForHost)

        case "envelope":
            guard let key = sharedKey,
                  let payload = msg["payload"] as? [String: Any],
                  let v = payload["v"] as? Int,
                  let nonce = payload["nonce"] as? String,
                  let ct = payload["ct"] as? String,
                  let tag = payload["tag"] as? String
            else { return }
            let envelope = E2EEEnvelope(v: v, nonce: nonce, ct: ct, tag: tag)
            guard let decoded = try? RelayCrypto.decryptJSON(envelope, key: key),
                  let kind = decoded["kind"] as? String
            else { return }

            if kind == "res", let id = decoded["id"] as? String {
                guard let cont = pendingRpcs.removeValue(forKey: id) else { return }
                let ok = (decoded["ok"] as? Bool) ?? false
                if ok {
                    let result = (decoded["result"] as? [String: Any]) ?? [:]
                    cont.resume(returning: result)
                } else {
                    let errMsg = (decoded["error"] as? String) ?? "远程操作失败"
                    cont.resume(throwing: RelayClientError.serverError(errMsg))
                }
            } else if kind == "event", let eventName = decoded["event"] as? String {
                let eventData = (decoded["data"] as? [String: Any]) ?? [:]
                onEvent?(eventName, eventData)
            }

        case "delivery.error":
            if let id = msg["id"] as? String, let cont = pendingRpcs.removeValue(forKey: id) {
                let message = (msg["message"] as? String) ?? "消息投递失败"
                cont.resume(throwing: RelayClientError.serverError(message))
            }

        case "error":
            let code = (msg["code"] as? String) ?? ""
            let message = (msg["message"] as? String) ?? "中继错误"
            if let cont = accountHostsContinuation {
                accountHostsContinuation = nil
                cont.resume(throwing: RelayClientError.serverError(message))
            }
            if let cont = accountConnectContinuation {
                accountConnectContinuation = nil
                accountConnectContext = nil
                cont.resume(throwing: RelayClientError.serverError(message))
            }
            if code == "DEVICE_REVOKED" || code == "DEVICE_UNAUTHORIZED" {
                shouldStayConnected = false
                channelMode = .none
                failHostReadyWaiters(with: RelayClientError.serverError("设备授权已被电脑端移除"))
                onRevoked?(message)
                onStatusChange?(.error("设备授权已被电脑端移除"))
            } else if code == "DEVICE_DISCONNECTED" {
                shouldStayConnected = false
                channelMode = .none
                failHostReadyWaiters(with: RelayClientError.serverError(message))
                onStatusChange?(.disconnected)
            } else if pairContinuation != nil {
                pairContinuation?.resume(throwing: RelayClientError.serverError(message))
                pairContinuation = nil
            } else {
                onStatusChange?(.error(message))
            }

        default:
            break
        }
    }

    private func sendRaw(_ obj: [String: Any], task: URLSessionWebSocketTask) async throws {
        let data = try JSONSerialization.data(withJSONObject: obj, options: [])
        guard let text = String(data: data, encoding: .utf8) else {
            throw RelayClientError.serverError("编码失败")
        }
        try await task.send(.string(text))
    }

    private func handleSocketClose(task: URLSessionWebSocketTask, error: Error?) {
        heartbeatTask?.cancel()
        heartbeatTask = nil
        authRefreshTask?.cancel()
        authRefreshTask = nil
        wsTask = nil
        hasBearerAuth = false
        isHostChannelReady = false
        failAllPending(with: RelayClientError.notConnected)
        let targetUrl = task.originalRequest?.url
        let wrappedError = (error.flatMap { err in targetUrl.map { friendlyConnectionError(err, url: $0, task: task) } ?? err }) ?? RelayClientError.notConnected
        failPendingAccountContinuations(with: wrappedError)
        if let cont = pairContinuation {
            pairContinuation = nil
            pairingContext = nil
            cont.resume(throwing: wrappedError)
            return
        }
        guard shouldStayConnected else {
            failHostReadyWaiters(with: RelayClientError.notConnected)
            onStatusChange?(.disconnected)
            return
        }
        onStatusChange?(.connecting)
        scheduleReconnect()
    }

    private func scheduleReconnect() {
        reconnectTask?.cancel()
        let mode = channelMode
        switch mode {
        case .none:
            return
        case .host, .account:
            break
        }
        let delay = min(30.0, pow(2.0, Double(reconnectAttempt)))
        reconnectAttempt = min(reconnectAttempt + 1, 5)
        reconnectTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard let self, self.shouldStayConnected else { return }
            switch self.channelMode {
            case .host:
                self.openSocket()
            case .account(let relayUrl):
                _ = try? await self.connectAccountChannel(relayUrl: relayUrl)
            case .none:
                break
            }
        }
    }

    private func failAllPending(with error: Error) {
        let map = pendingRpcs
        pendingRpcs.removeAll()
        for cont in map.values {
            cont.resume(throwing: error)
        }
    }
}
