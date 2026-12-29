import Foundation
import Observation
import UIKit

@Observable
@MainActor
final class AppStore {
    private static let hostsKey = "dyworker.pairedHosts.v1"
    private static let activeHostKey = "dyworker.activeHostId.v1"
    private static let deviceIdKey = "dyworker.deviceId.v1"

    var pairedHosts: [PairedHost] = []
    var accountHosts: [AccountHostSummary] = []
    var activeHostId: String?
    var status: ConnectionStatus = .disconnected
    var hostInfo: HostInfo?
    var sessions: [SessionSummary] = []
    var sessionDetails: [String: SessionDetail] = [:]
    var inboxItems: [InboxEntry] = []
    var isDemoMode = false
    var showPairingSheet = false
    var notificationSessionId: String?
    var bannerMessage: String?
    var pendingApprovalMessage: String = ""
    var pendingDeviceFingerprint: String?
    var reauthRequired = false
    var reauthReason = ""
    var approvalSubmissionStates: [String: ApprovalSubmissionState] = [:]

    let iamAuth = IAMAuthManager()
    let securityManager = DeviceSecurityManager()
    private let client = RelayClient()
    @ObservationIgnored private var inFlightOptimisticMessages: [String: [ChatMessageItem]] = [:]
    private let attachmentImageCache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 120
        return cache
    }()

    var allowCopyContent: Bool {
        if isDemoMode { return false }
        return hostInfo?.security?.allowCopyPreview == true
    }

    var allowDownloadOriginal: Bool {
        if isDemoMode { return false }
        return hostInfo?.security?.allowDownloadOriginal == true
    }

    var allowShareOrExport: Bool {
        if isDemoMode { return false }
        return hostInfo?.security?.allowShareOrExport == true
    }

    var watermarkText: String? {
        if isDemoMode {
            return "演示用户 · 本机 · 仅限预览"
        }
        guard hostInfo?.security?.watermarkEnabled == true else { return nil }
        return hostInfo?.security?.watermarkText ?? "受控预览"
    }

    var needsScopeUpgrade: Bool {
        hostInfo?.security?.needsScopeUpgrade == true
    }

    var activeHost: PairedHost? {
        pairedHosts.first { $0.hostId == activeHostId }
    }

    var pendingInboxCount: Int {
        inboxItems.filter { $0.status == "pending" }.count
    }

    var workspaces: [WorkspaceInfo] {
        if let list = hostInfo?.workspaces, !list.isEmpty {
            return list
        }
        // 兜底：若 host.info 暂未返回或解码异常，从已同步的任务列表自动推导工作区
        var seen: [String: Int] = [:]
        var order: [String] = []
        for s in sessions {
            let p = s.workspacePath.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !p.isEmpty else { continue }
            if seen[p] == nil { order.append(p) }
            seen[p, default: 0] += 1
        }
        return order.map { path in
            WorkspaceInfo(
                path: path,
                name: URL(fileURLWithPath: path).lastPathComponent,
                pinned: false,
                sessionCount: seen[path]
            )
        }
    }

    init() {
        client.bearerTokenProvider = { [weak self] forceRefresh in
            guard let self, self.iamAuth.loggedIn else {
                throw RelayClientError.serverError("未登录统一账号")
            }
            return try await self.iamAuth.getValidAccessToken(forceRefresh: forceRefresh)
        }
        client.onAccountHosts = { [weak self] list in
            guard let self else { return }
            self.accountHosts = list
            // 仅回填已绑定同 hostId 的设备指纹，绝不按 hostName 或“仅一台在线电脑”自动重绑或继承授权
            var didMutateHosts = false
            for summary in list {
                guard let fp = summary.hostFingerprint?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !fp.isEmpty,
                      let idx = self.pairedHosts.firstIndex(where: { $0.hostId == summary.hostId }),
                      self.pairedHosts[idx].hostFingerprint != fp
                else { continue }
                self.pairedHosts[idx].hostFingerprint = fp
                didMutateHosts = true
            }
            if didMutateHosts {
                self.saveHosts()
            }
        }
        client.onPendingApproval = { [weak self] message, fingerprint in
            guard let self else { return }
            self.pendingApprovalMessage = message
            self.pendingDeviceFingerprint = fingerprint
        }
        client.onRevoked = { [weak self] reason in
            guard let self else { return }
            self.wipeLocalCachedData(removeActiveHost: true)
            self.bannerMessage = reason.isEmpty ? "设备授权已被电脑端撤销，本机缓存已清除" : reason
        }
        client.onStatusChange = { [weak self] newStatus in
            guard let self, !self.isDemoMode else { return }
            self.status = newStatus
            if newStatus.isOnline {
                self.pendingApprovalMessage = ""
                self.pendingDeviceFingerprint = nil
                Task { await self.refreshAll() }
            }
        }
        client.onEvent = { [weak self] eventName, data in
            guard let self, !self.isDemoMode else { return }
            self.handleRemoteEvent(eventName, data: data)
        }
        // 启动时清理旧版或异常退出留下的本应用预览临时副本（绝不触碰用户原件）
        cleanupPreviewArtifacts()
        loadHosts()
        _ = persistentDeviceId()
        if let active = activeHost {
            client.connect(to: active)
        } else if iamAuth.loggedIn, !iamAuth.effectiveRelayUrl.isEmpty {
            Task { try? await self.refreshAccountHosts() }
        } else {
            // 首次打开直接提供可交互的本地演示模式，方便未连电脑时也能立即体验原生效果
            enterDemoMode()
        }
    }

    // MARK: - IAM 账号登录与同账号自动发现

    func loginIam(issuer: String, clientId: String, relayUrl: String) async throws {
        try await iamAuth.login(issuer: issuer, clientId: clientId, relayUrl: relayUrl)
        let targetRelay = iamAuth.effectiveRelayUrl
        guard !targetRelay.isEmpty else {
            throw IAMAuthError.invalidConfig("无法推导中继地址，请手动填写")
        }
        isDemoMode = false
        _ = try await client.connectAccountChannel(relayUrl: targetRelay)
    }

    func refreshAccountHosts() async throws {
        guard iamAuth.loggedIn else { return }
        let targetRelay = iamAuth.effectiveRelayUrl
        guard !targetRelay.isEmpty else {
            throw IAMAuthError.invalidConfig("无法推导中继地址，请手动填写")
        }
        _ = try await client.connectAccountChannel(relayUrl: targetRelay)
    }

    func connectAccountHost(_ summary: AccountHostSummary) async throws {
        let targetRelay = iamAuth.effectiveRelayUrl
        guard !targetRelay.isEmpty else {
            throw IAMAuthError.invalidConfig("缺少中继地址")
        }
        let deviceName = UIDevice.current.name
        var paired = try await client.connectAccountHost(
            relayUrl: targetRelay,
            hostId: summary.hostId,
            deviceName: deviceName,
            deviceId: persistentDeviceId()
        )
        if paired.hostFingerprint == nil,
           let fp = summary.hostFingerprint?.trimmingCharacters(in: .whitespacesAndNewlines),
           !fp.isEmpty {
            paired.hostFingerprint = fp
        }
        isDemoMode = false
        upsertPairedHost(paired)
        bannerMessage = nil
        status = .connected
        haptic(.success)
        await refreshAll()
    }

    func logoutIam() async {
        await registerNotifications(token: "")
        await iamAuth.logout()
        accountHosts = []
        wipeLocalCachedData(removeActiveHost: true)
        pairedHosts = []
        activeHostId = nil
        saveHosts()
        client.disconnect()
        enterDemoMode()
    }

    func cleanupPreviewArtifacts() {
        let fm = FileManager.default
        let previewDir = fm.temporaryDirectory.appendingPathComponent("dyworker-preview", isDirectory: true)
        if fm.fileExists(atPath: previewDir.path) {
            try? fm.removeItem(at: previewDir)
        }
    }

    func wipeLocalCachedData(removeActiveHost: Bool) {
        cleanupPreviewArtifacts()
        attachmentImageCache.removeAllObjects()
        hostInfo = nil
        sessions = []
        sessionDetails = [:]
        inboxItems = []
        approvalSubmissionStates = [:]
        reauthRequired = false
        reauthReason = ""
        pendingApprovalMessage = ""
        pendingDeviceFingerprint = nil
        securityManager.invalidateAuthentication()
        if removeActiveHost, let aid = activeHostId {
            pairedHosts.removeAll { $0.hostId == aid }
            activeHostId = pairedHosts.first?.hostId
            saveHosts()
        }
    }

    func confirmReauth() async -> Bool {
        let ok = await securityManager.verifyOwner(reason: "验证本人身份以恢复远程访问", force: true)
        guard ok else { return false }
        if isDemoMode {
            reauthRequired = false
            reauthReason = ""
            return true
        }
        do {
            let res = try await client.call("security.confirmReauth", params: ["verified": true])
            if (res["ok"] as? Bool) == true {
                reauthRequired = false
                reauthReason = ""
                await refreshAll()
                return true
            }
        } catch {
            bannerMessage = error.localizedDescription
        }
        return false
    }

    // MARK: - 持久化与主机管理

    private func persistentDeviceId() -> String {
        if let data = KeychainStore.load(account: Self.deviceIdKey),
           let existing = String(data: data, encoding: .utf8)?
               .trimmingCharacters(in: .whitespacesAndNewlines),
           !existing.isEmpty {
            return existing
        }
        let seed = pairedHosts.first?.deviceId.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolved = (seed?.isEmpty == false ? seed! : UUID().uuidString.lowercased())
        if let data = resolved.data(using: .utf8) {
            KeychainStore.save(data, account: Self.deviceIdKey)
        }
        return resolved
    }

    private func loadHosts() {
        if let data = KeychainStore.load(account: Self.hostsKey),
           let decoded = try? JSONDecoder().decode([PairedHost].self, from: data) {
            pairedHosts = decoded
        }
        activeHostId = UserDefaults.standard.string(forKey: Self.activeHostKey)
        if activeHostId == nil {
            activeHostId = pairedHosts.first?.hostId
        }
    }

    private func saveHosts() {
        if let data = try? JSONEncoder().encode(pairedHosts) {
            KeychainStore.save(data, account: Self.hostsKey)
        }
        if let activeHostId {
            UserDefaults.standard.set(activeHostId, forKey: Self.activeHostKey)
        } else {
            UserDefaults.standard.removeObject(forKey: Self.activeHostKey)
        }
    }

    private func upsertPairedHost(_ paired: PairedHost) {
        // 仅按精确 hostId 去重，绝不按 hostName 删除或合并不同主机记录
        pairedHosts.removeAll { $0.hostId == paired.hostId }
        pairedHosts.insert(paired, at: 0)
        activeHostId = paired.hostId
        saveHosts()
    }

    func pair(relayUrl: String, code: String) async throws {
        let deviceName = UIDevice.current.name
        let paired = try await client.pair(
            relayUrl: relayUrl,
            code: code,
            deviceName: deviceName,
            deviceId: persistentDeviceId()
        )
        isDemoMode = false
        upsertPairedHost(paired)
        status = .connected
        haptic(.success)
        await refreshAll()
    }

    func selectHost(_ host: PairedHost) {
        isDemoMode = false
        activeHostId = host.hostId
        saveHosts()
        bannerMessage = nil
        wipeLocalCachedData(removeActiveHost: false)
        client.connect(to: host)
    }

    func removeHost(_ host: PairedHost) {
        pairedHosts.removeAll { $0.hostId == host.hostId }
        if activeHostId == host.hostId {
            activeHostId = pairedHosts.first?.hostId
            wipeLocalCachedData(removeActiveHost: false)
            client.disconnect()
            if let next = activeHost {
                client.connect(to: next)
            } else {
                enterDemoMode()
            }
        }
        saveHosts()
    }

    func reconnect() {
        if isDemoMode { return }
        if let activeHost {
            client.connect(to: activeHost)
        } else {
            showPairingSheet = true
        }
    }

    func handleAppBecameActive() {
        guard !isDemoMode, activeHost != nil else { return }
        client.ensureConnectedIfNeeded()
    }

    // MARK: - 数据拉取

    func refreshAll() async {
        if isDemoMode { return }
        guard status.isOnline else { return }
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.fetchHostInfo() }
            group.addTask { await self.fetchSessions() }
            group.addTask { await self.fetchInbox() }
        }
    }

    func registerNotifications(token: String) async {
        guard !isDemoMode, status.isOnline, hostInfo?.supportsPush == true else { return }
        _ = try? await client.call("notifications.register", params: ["token": token], timeoutSeconds: 4)
    }

    func fetchHostInfo() async {
        guard !isDemoMode else { return }
        let requestHostId = activeHostId
        do {
            let result = try await client.call("host.info")
            if let info: HostInfo = decodeDict(result) {
                guard activeHostId == requestHostId else { return }
                hostInfo = info
                await registerNotifications(token: TaskAlerts.shared.deviceToken)
            } else {
                bannerMessage = "主机信息格式异常，请更新桌面版 DYWorker 后重试"
            }
        } catch {
            guard activeHostId == requestHostId else { return }
            bannerMessage = error.localizedDescription
        }
    }

    func fetchSessions() async {
        guard !isDemoMode else { return }
        let requestHostId = activeHostId
        do {
            let result = try await client.call("sessions.list")
            if let raw = result["sessions"],
               let list: [SessionSummary] = decodeObject(raw) {
                sessions = list
                for item in list {
                    if var detail = sessionDetails[item.id], detail.running, !item.running {
                        detail.running = false
                        detail.activeRunId = nil
                        sessionDetails[item.id] = detail
                        Task { _ = await self.fetchSessionDetail(item.id) }
                    }
                }
            }
        } catch {
            guard activeHostId == requestHostId else { return }
            bannerMessage = error.localizedDescription
        }
    }

    func fetchProcess(sessionId: String, messageId: String, version: String) async throws -> MessageProcess {
        let host = activeHostId
        var bytes = Data()
        var total: Int?
        repeat {
            try Task.checkCancellation()
            guard host == activeHostId, !isDemoMode else { throw RelayClientError.notConnected }
            let response = try await client.call("sessions.process", params: [
                "sessionId": sessionId, "messageId": messageId, "version": version, "offset": bytes.count
            ])
            guard host == activeHostId, let size = response["totalBytes"] as? Int,
                  total == nil || total == size, let raw = response["chunk"] as? String,
                  let chunk = Data(base64Encoded: raw), !chunk.isEmpty, bytes.count + chunk.count <= size
            else { throw RelayClientError.serverError("处理过程读取不完整，请重试") }
            total = size
            bytes.append(chunk)
        } while total != bytes.count
        return try await Task.detached(priority: .userInitiated) { [bytes] in
            try JSONDecoder().decode(MessageProcess.self, from: bytes)
        }.value
    }

    @discardableResult
    func fetchSessionDetail(_ sessionId: String) async -> SessionDetail? {
        if isDemoMode { return sessionDetails[sessionId] }
        let requestHostId = activeHostId
        do {
            let result = try await client.call("sessions.get", params: ["sessionId": sessionId])
            if let raw = result["session"],
               var serverDetail: SessionDetail = decodeObject(raw) {
                // 权威合并：历史消息（含 PC 端编辑/删除/重发替换）全部以服务端为准；
                // 仅当同一 activeRunId 仍在运行时保留本地更新的流式 assistant 气泡内容。
                if serverDetail.running,
                   let activeRunId = serverDetail.activeRunId ?? sessionDetails[sessionId]?.activeRunId,
                   let localDetail = sessionDetails[sessionId],
                   let localMsg = localDetail.messages.last(where: { $0.role == "assistant" && $0.runId == activeRunId }) {
                    serverDetail.activeRunId = activeRunId
                    if let sIdx = serverDetail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == activeRunId }) {
                        if localMsg.text.count >= serverDetail.messages[sIdx].text.count {
                            serverDetail.messages[sIdx].text = localMsg.text
                        }
                        if (localMsg.reasoning?.count ?? 0) >= (serverDetail.messages[sIdx].reasoning?.count ?? 0) {
                            serverDetail.messages[sIdx].reasoning = localMsg.reasoning
                        }
                        if let plan = localMsg.plan { serverDetail.messages[sIdx].plan = plan }
                        if localMsg.activities.count >= serverDetail.messages[sIdx].effectiveActivityCount {
                            serverDetail.messages[sIdx].processVersion = nil
                            serverDetail.messages[sIdx].activities = localMsg.activities
                            serverDetail.messages[sIdx].totalActivities = max(serverDetail.messages[sIdx].totalActivities ?? 0, localMsg.totalActivities ?? 0)
                        }
                    } else {
                        serverDetail.messages.append(localMsg)
                    }
                }
                if let pendingOptimistic = inFlightOptimisticMessages[sessionId], !pendingOptimistic.isEmpty {
                    let recent = serverDetail.messages.suffix(5)
                    for opt in pendingOptimistic {
                        let confirmed = recent.contains {
                            $0.role == "user" && $0.text == opt.text && $0.attachmentNames == opt.attachmentNames
                        }
                        if !confirmed {
                            serverDetail.messages.append(opt)
                            serverDetail.running = true
                        }
                    }
                }
                sessionDetails[sessionId] = serverDetail
                if let sIdx = sessions.firstIndex(where: { $0.id == sessionId }) {
                    sessions[sIdx].running = serverDetail.running
                    sessions[sIdx].messageCount = serverDetail.messages.count
                    sessions[sIdx].title = serverDetail.title
                }
                return serverDetail
            }
        } catch {
            guard activeHostId == requestHostId else { return sessionDetails[sessionId] }
            bannerMessage = error.localizedDescription
        }
        return sessionDetails[sessionId]
    }

    func createSession(workspacePath: String, title: String? = nil) async -> SessionDetail? {
        if isDemoMode {
            let id = "demo-\(UUID().uuidString.prefix(6))"
            let now = ISO8601DateFormatter().string(from: Date())
            let detail = SessionDetail(
                id: id,
                title: title ?? "新任务",
                workspacePath: workspacePath,
                updatedAt: now,
                running: false,
                messages: [],
                pendingApprovals: [],
                pendingQuestions: []
            )
            sessionDetails[id] = detail
            sessions.insert(SessionSummary(
                id: id, title: detail.title, workspacePath: workspacePath,
                updatedAt: now, messageCount: 0, running: false,
                pendingApprovalCount: 0, preview: "等待输入任务目标"
            ), at: 0)
            return detail
        }
        do {
            var params: [String: Any] = ["workspacePath": workspacePath]
            if let title, !title.isEmpty { params["title"] = title }
            let result = try await client.call("sessions.create", params: params)
            if let raw = result["session"],
               let detail: SessionDetail = decodeObject(raw) {
                sessionDetails[detail.id] = detail
                await fetchSessions()
                return detail
            }
        } catch {
            bannerMessage = error.localizedDescription
        }
        return nil
    }

    func listModels(sessionId: String) async -> ModelCatalog? {
        guard !isDemoMode, status.isOnline, sessionDetails[sessionId]?.modelCatalog != nil else { return nil }
        let host = activeHostId
        guard let result = try? await client.call("sessions.models", params: ["sessionId": sessionId]),
              host == activeHostId else { return nil }
        return decodeDict(result)
    }

    @discardableResult
    func sendPrompt(sessionId: String, prompt: String, attachments: [UploadAttachment] = [],
                    modelChoice: ModelCatalog.Choice? = nil) async -> Bool {
        let now = ISO8601DateFormatter().string(from: Date())
        let fallbackText: String
        if attachments.count == 1 {
            fallbackText = "[已发送附件：\(attachments[0].name)]"
        } else if attachments.count > 1 {
            fallbackText = "[已发送 \(attachments.count) 个附件]"
        } else {
            fallbackText = "[已发送附件]"
        }
        let msgId = UUID().uuidString
        var optimisticAttachments: [MessageAttachmentItem] = []
        for (idx, att) in attachments.enumerated() {
            let isImg = att.mimeType.lowercased().hasPrefix("image/")
            let byteCount = Int64(att.data.count)
            optimisticAttachments.append(MessageAttachmentItem(
                id: "\(msgId)-att-\(idx)",
                index: idx,
                name: att.name,
                mimeType: att.mimeType,
                size: byteCount,
                isImage: isImg
            ))
            if isImg, let preview = att.previewImage {
                attachmentImageCache.setObject(preview, forKey: attachmentCacheKey(sessionId: sessionId, messageId: msgId, attachmentIndex: idx, thumbnail: true))
                attachmentImageCache.setObject(preview, forKey: attachmentSignatureKey(sessionId: sessionId, name: att.name, size: byteCount, thumbnail: true))
            }
        }
        let userMsg = ChatMessageItem(
            id: msgId,
            role: "user",
            text: prompt.isEmpty ? fallbackText : prompt,
            createdAt: now,
            attachmentNames: attachments.isEmpty ? nil : attachments.map(\.name),
            attachments: optimisticAttachments.isEmpty ? nil : optimisticAttachments
        )
        let hadExistingDetail = sessionDetails[sessionId] != nil
        let prevTitle = sessionDetails[sessionId]?.title
        let sessionIdx = sessions.firstIndex(where: { $0.id == sessionId })
        let prevPreview = sessionIdx.map { sessions[$0].preview }
        let prevUpdatedAt = sessionIdx.map { sessions[$0].updatedAt }

        if var detail = sessionDetails[sessionId] {
            detail.messages.append(userMsg)
            detail.running = true
            if detail.title == "新任务", !prompt.isEmpty {
                detail.title = String(prompt.prefix(18))
            }
            sessionDetails[sessionId] = detail
        } else {
            let summary = sessionIdx.map { sessions[$0] }
            let initialTitle: String
            if let t = summary?.title, !t.isEmpty, t != "新任务" {
                initialTitle = t
            } else if !prompt.isEmpty {
                initialTitle = String(prompt.prefix(18))
            } else {
                initialTitle = "新任务"
            }
            sessionDetails[sessionId] = SessionDetail(
                id: sessionId,
                title: initialTitle,
                workspacePath: summary?.workspacePath ?? "",
                updatedAt: now,
                running: true,
                messages: [userMsg],
                pendingApprovals: [],
                pendingQuestions: []
            )
        }
        inFlightOptimisticMessages[sessionId, default: []].append(userMsg)
        if let idx = sessionIdx {
            sessions[idx].running = true
            sessions[idx].preview = userMsg.text
            sessions[idx].updatedAt = now
        }
        haptic(.light)

        defer {
            if var list = inFlightOptimisticMessages[sessionId] {
                list.removeAll { $0.id == msgId }
                if list.isEmpty {
                    inFlightOptimisticMessages.removeValue(forKey: sessionId)
                } else {
                    inFlightOptimisticMessages[sessionId] = list
                }
            }
        }

        if isDemoMode {
            if let modelChoice {
                var catalog = sessionDetails[sessionId]?.modelCatalog ?? .demo
                catalog.select(modelChoice)
                sessionDetails[sessionId]?.modelCatalog = catalog
            }
            MessageSound.sent()
            await simulateDemoReply(sessionId: sessionId, prompt: prompt.isEmpty ? fallbackText : prompt)
            return true
        }

        do {
            var params: [String: Any] = [
                "sessionId": sessionId,
                "prompt": prompt,
                "clientRequestId": msgId,
            ]
            if let modelChoice {
                params["modelChoice"] = ["id": modelChoice.id, "effort": modelChoice.effort]
            }
            if !attachments.isEmpty {
                let rawAttachments = attachments.map { ($0.name, $0.mimeType, $0.data) }
                let encoded = await Task.detached(priority: .userInitiated) {
                    rawAttachments.map { item -> [String: Any] in
                        [
                            "name": item.0,
                            "mimeType": item.1,
                            "dataBase64": item.2.base64EncodedString(),
                        ]
                    }
                }.value
                params["attachments"] = encoded
            }
            let result = try await client.call(
                "agent.send",
                params: params,
                timeoutSeconds: attachments.isEmpty ? 20 : 60
            )
            if let modelChoice, var catalog = sessionDetails[sessionId]?.modelCatalog {
                catalog.select(modelChoice)
                sessionDetails[sessionId]?.modelCatalog = catalog
            }
            MessageSound.sent()
            if let runId = result["runId"] as? String {
                ensureStreamingAssistantMessage(sessionId: sessionId, runId: runId)
            }
            return true
        } catch {
            bannerMessage = error.localizedDescription
            if var detail = sessionDetails[sessionId] {
                detail.messages.removeAll { $0.id == userMsg.id }
                detail.running = false
                if let prevTitle {
                    detail.title = prevTitle
                }
                if !hadExistingDetail && detail.messages.isEmpty {
                    sessionDetails.removeValue(forKey: sessionId)
                } else {
                    sessionDetails[sessionId] = detail
                }
            }
            if let idx = sessions.firstIndex(where: { $0.id == sessionId }) {
                sessions[idx].running = false
                if let prevPreview { sessions[idx].preview = prevPreview }
                if let prevUpdatedAt { sessions[idx].updatedAt = prevUpdatedAt }
            }
            return false
        }
    }

    func cancelAgent(sessionId: String) async {
        haptic(.medium)
        if isDemoMode {
            if var detail = sessionDetails[sessionId] {
                detail.running = false
                detail.activeRunId = nil
                sessionDetails[sessionId] = detail
            }
            if let idx = sessions.firstIndex(where: { $0.id == sessionId }) { sessions[idx].running = false }
            return
        }
        let res = try? await client.call("agent.cancel", params: ["sessionId": sessionId])
        if (res?["ok"] as? Bool) != true {
            if var detail = sessionDetails[sessionId] {
                detail.running = false
                detail.activeRunId = nil
                sessionDetails[sessionId] = detail
            }
            if let idx = sessions.firstIndex(where: { $0.id == sessionId }) {
                sessions[idx].running = false
            }
            _ = await fetchSessionDetail(sessionId)
        }
    }

    func resolveApproval(sessionId: String, actionId: String, approved: Bool) async {
        haptic(approved ? .success : .warning)
        if approved, hostInfo?.security?.requireReauthForSensitive != false {
            let verified = await securityManager.verifyOwner(reason: "确认允许执行此操作", force: false)
            guard verified else {
                approvalSubmissionStates[actionId] = .unconfirmed("未通过本人身份验证，操作尚未提交")
                return
            }
        }
        // 绝不在收到电脑端确认前提前删除审批卡
        approvalSubmissionStates[actionId] = .submitting
        if isDemoMode {
            if var detail = sessionDetails[sessionId] {
                detail.pendingApprovals.removeAll { $0.id == actionId }
                sessionDetails[sessionId] = detail
            }
            approvalSubmissionStates[actionId] = .confirmed("已完成（演示）")
            return
        }
        let expectedHash = sessionDetails[sessionId]?.pendingApprovals.first(where: { $0.id == actionId })?.binding?.contentHash
        var params: [String: Any] = [
            "sessionId": sessionId,
            "actionId": actionId,
            "approved": approved,
        ]
        if let expectedHash, !expectedHash.isEmpty {
            params["expectedContentHash"] = expectedHash
        }
        do {
            let res = try await client.call("agent.resolveApproval", params: params, timeoutSeconds: 15)
            let ok = (res["ok"] as? Bool) == true
            let confirmed = (res["confirmed"] as? Bool) == true
            if ok && confirmed {
                if var detail = sessionDetails[sessionId] {
                    detail.pendingApprovals.removeAll { $0.id == actionId }
                    sessionDetails[sessionId] = detail
                }
                approvalSubmissionStates[actionId] = .confirmed(approved ? "电脑端已确认允许" : "电脑端已确认拒绝")
                await fetchInbox()
            } else {
                let errMsg = (res["error"] as? String) ?? "未收到电脑端确认，请核对结果"
                approvalSubmissionStates[actionId] = .unconfirmed(errMsg)
            }
        } catch {
            approvalSubmissionStates[actionId] = .unconfirmed("提交结果未确认：\(error.localizedDescription)")
        }
    }

    func verifyApprovalResult(sessionId: String, actionId: String) async {
        _ = await fetchSessionDetail(sessionId)
        await fetchInbox()
        let stillPending = sessionDetails[sessionId]?.pendingApprovals.contains(where: { $0.id == actionId }) == true
            || inboxItems.contains(where: { $0.id == actionId && $0.status == "pending" })
        if stillPending {
            approvalSubmissionStates[actionId] = .unconfirmed("核对结果：电脑端仍处于待处理状态")
        } else {
            approvalSubmissionStates[actionId] = .confirmed("核对结果：电脑端已处理")
        }
    }

    func forkSafeSession(sessionId: String) async -> SessionDetail? {
        if isDemoMode { return sessionDetails[sessionId] }
        do {
            let result = try await client.call("sessions.forkSafe", params: ["sessionId": sessionId])
            if let raw = result["session"],
               let detail: SessionDetail = decodeObject(raw) {
                sessionDetails[detail.id] = detail
                await fetchSessions()
                return detail
            }
        } catch {
            bannerMessage = error.localizedDescription
        }
        return nil
    }

    func resolveQuestion(sessionId: String, requestId: String, answer: String) async {
        haptic(.success)
        if var detail = sessionDetails[sessionId] {
            detail.pendingQuestions.removeAll { $0.id == requestId }
            sessionDetails[sessionId] = detail
        }
        if isDemoMode { return }
        _ = try? await client.call("agent.resolveQuestion", params: [
            "sessionId": sessionId,
            "requestId": requestId,
            "answer": answer,
        ])
    }

    func fetchInbox() async {
        guard !isDemoMode else { return }
        let requestHostId = activeHostId
        do {
            let result = try await client.call("inbox.list")
            if let raw = result["items"],
               let list: [InboxEntry] = decodeObject(raw) {
                inboxItems = list
            }
        } catch {
            guard activeHostId == requestHostId else { return }
            bannerMessage = error.localizedDescription
        }
    }

    func resolveInbox(id: String, approved: Bool? = nil, answer: String? = nil) async {
        haptic((approved ?? true) ? .success : .warning)
        if approved == true, hostInfo?.security?.requireReauthForSensitive != false {
            let verified = await securityManager.verifyOwner(reason: "确认允许执行此待处理事项", force: false)
            guard verified else {
                approvalSubmissionStates[id] = .unconfirmed("未通过本人身份验证，尚未提交")
                return
            }
        }
        approvalSubmissionStates[id] = .submitting
        if isDemoMode {
            if let idx = inboxItems.firstIndex(where: { $0.id == id }) {
                inboxItems[idx].status = "resolved"
                inboxItems[idx].resolution = answer ?? ((approved ?? true) ? "已在手机上允许" : "已在手机上拒绝")
            }
            approvalSubmissionStates[id] = .confirmed("已完成（演示）")
            return
        }
        var params: [String: Any] = ["id": id]
        if let approved { params["approved"] = approved }
        if let answer { params["answer"] = answer }
        do {
            let res = try await client.call("inbox.resolve", params: params, timeoutSeconds: 15)
            let ok = (res["ok"] as? Bool) == true
            let confirmed = (res["confirmed"] as? Bool) ?? ok
            if ok && confirmed {
                approvalSubmissionStates[id] = .confirmed("电脑端已确认处理")
                await fetchInbox()
            } else {
                let errMsg = (res["error"] as? String) ?? "未收到电脑端确认，请核对结果"
                approvalSubmissionStates[id] = .unconfirmed(errMsg)
            }
        } catch {
            approvalSubmissionStates[id] = .unconfirmed("提交结果未确认：\(error.localizedDescription)")
        }
    }

    func searchWorkspaceFiles(workspacePath: String, query: String) async throws -> [WorkspaceFileEntry] {
        if isDemoMode {
            let all = demoFiles(relativePath: "")
            let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return q.isEmpty ? all : all.filter { $0.name.lowercased().contains(q) }
        }
        let result = try await client.call("workspace.searchFiles", params: [
            "workspacePath": workspacePath,
            "query": query,
        ])
        guard let raw = result["entries"],
              let list: [WorkspaceFileEntry] = decodeObject(raw)
        else { return [] }
        return list
    }

    func previewWorkspaceFile(
        workspacePath: String,
        filePath: String,
        page: Int = 1,
        sheetIndex: Int = 0,
        rowOffset: Int = 0,
        rowLimit: Int = 50,
        search: String? = nil
    ) async throws -> SafeFilePreviewPayload {
        if isDemoMode {
            return demoSafePreview(filePath: filePath, page: page)
        }
        var params: [String: Any] = [
            "workspacePath": workspacePath,
            "filePath": filePath,
            "page": page,
            "sheetIndex": sheetIndex,
            "rowOffset": rowOffset,
            "rowLimit": rowLimit,
        ]
        if let search, !search.isEmpty { params["search"] = search }
        let result = try await client.call("workspace.previewFile", params: params, timeoutSeconds: 45)
        guard let payload: SafeFilePreviewPayload = decodeDict(result) else {
            throw RelayClientError.serverError("安全预览响应解析失败")
        }
        return payload
    }

    func previewSessionAttachment(
        sessionId: String,
        messageId: String,
        attachment: MessageAttachmentItem,
        page: Int = 1,
        sheetIndex: Int = 0,
        rowOffset: Int = 0,
        rowLimit: Int = 50,
        search: String? = nil
    ) async throws -> SafeFilePreviewPayload {
        if isDemoMode {
            return demoSafePreview(filePath: attachment.name, page: page)
        }
        var params: [String: Any] = [
            "sessionId": sessionId,
            "messageId": messageId,
            "attachmentIndex": attachment.index,
            "page": page,
            "sheetIndex": sheetIndex,
            "rowOffset": rowOffset,
            "rowLimit": rowLimit,
        ]
        if let search, !search.isEmpty { params["search"] = search }
        let result = try await client.call("sessions.previewAttachment", params: params, timeoutSeconds: 45)
        guard let payload: SafeFilePreviewPayload = decodeDict(result) else {
            throw RelayClientError.serverError("附件安全预览解析失败")
        }
        return payload
    }

    private func demoSafePreview(filePath: String, page: Int) -> SafeFilePreviewPayload {
        let lower = filePath.lowercased()
        let name = URL(fileURLWithPath: filePath).lastPathComponent
        let wm = SafePreviewWatermark(enabled: true, text: "演示用户 · 本机 · 仅限预览")
        if lower.hasSuffix(".pdf") {
            let pages = [
                "第 1 页（演示安全预览）\n本次共抽查 12 家重点企业，发现隐患 18 项。\n电脑端按页提取文本，不向手机传输 PDF 原件。",
                "第 2 页（演示安全预览）\n1. 消防通道杂物清理：周五前复核。\n2. 危化品防静电接地：补充检测记录。",
            ]
            let idx = max(1, min(pages.count, page))
            return SafeFilePreviewPayload(
                path: filePath, name: name, size: 184_320, mimeType: "application/pdf",
                previewMode: "pdf-page", classification: "internal", summaryOnly: false,
                page: idx, totalPages: pages.count, content: pages[idx - 1], language: nil,
                sheets: nil, activeSheetIndex: nil, headers: nil, rows: nil, rowOffset: nil, rowLimit: nil, totalRows: nil,
                redactedColumns: nil, searchMatches: nil, dataBase64: nil, isSVG: nil, reason: nil,
                allowDownload: false, allowShare: false, allowCopy: false, previewOnly: true,
                fileVersionHash: "demo-hash", watermark: wm
            )
        }
        if lower.hasSuffix(".csv") {
            return SafeFilePreviewPayload(
                path: filePath, name: name, size: 1420, mimeType: "text/csv",
                previewMode: "spreadsheet-table", classification: "internal", summaryOnly: false,
                page: 1, totalPages: 1, content: nil, language: nil,
                sheets: [SafeSheetSummary(index: 0, name: name, rowCount: 3, columnCount: 4)],
                activeSheetIndex: 0,
                headers: ["编号", "企业名称", "隐患类别", "当前状态"],
                rows: [
                    ["YH-001", "华新化工有限公司", "危化品存储", "整改中"],
                    ["YH-002", "东海物流园区", "消防通道", "待复核"],
                    ["YH-003", "星辰精密制造", "电气线路", "已完成"],
                ],
                rowOffset: 0, rowLimit: 50, totalRows: 3, redactedColumns: ["身份证号"],
                searchMatches: nil, dataBase64: nil, isSVG: nil, reason: nil,
                allowDownload: false, allowShare: false, allowCopy: false, previewOnly: true,
                fileVersionHash: "demo-hash", watermark: wm
            )
        }
        let legacy = demoFileContent(filePath: filePath)
        if lower.hasSuffix(".html") || lower.hasSuffix(".htm") || lower.hasSuffix(".svg") {
            let isEChartsReport = lower.contains("echarts") && !lower.hasSuffix(".svg")
            let demoCharts: [SafeHTMLChartSpec]? = isEChartsReport ? [
                SafeHTMLChartSpec(
                    containerId: "bar",
                    optionJSON: #"{"tooltip":{"trigger":"axis"},"legend":{"bottom":0},"grid":{"left":10,"right":16,"top":20,"bottom":32,"containLabel":true},"xAxis":{"type":"category","data":["消防","危化品","电气","特种设备","应急"]},"yAxis":{"type":"value"},"series":[{"name":"Q3","type":"bar","data":[9,6,8,4,3]},{"name":"Q4","type":"bar","data":[7,5,6,3,2]}]}"#
                ),
                SafeHTMLChartSpec(
                    containerId: "pie",
                    optionJSON: #"{"tooltip":{"trigger":"item"},"legend":{"bottom":0},"series":[{"type":"pie","radius":["42%","68%"],"data":[{"name":"已闭环","value":14},{"name":"整改中","value":3},{"name":"待复核","value":1}]}]}"#
                ),
            ] : nil
            return SafeFilePreviewPayload(
                path: filePath, name: name, size: legacy.size, mimeType: legacy.mimeType,
                previewMode: "static-html", classification: "internal", summaryOnly: false,
                page: 1, totalPages: 1, content: legacy.contentText, language: nil,
                sheets: nil, activeSheetIndex: nil, headers: nil, rows: nil, rowOffset: nil, rowLimit: nil, totalRows: nil,
                redactedColumns: nil, searchMatches: nil, dataBase64: nil, isSVG: lower.hasSuffix(".svg"),
                echartsCharts: demoCharts, hasDynamicCharts: nil, reason: nil,
                allowDownload: false, allowShare: false, allowCopy: false, previewOnly: true,
                fileVersionHash: "demo-hash", watermark: wm
            )
        }
        return SafeFilePreviewPayload(
            path: filePath, name: name, size: legacy.size, mimeType: legacy.mimeType,
            previewMode: "text-segments", classification: "internal", summaryOnly: false,
            page: 1, totalPages: 1, content: legacy.contentText, language: (name as NSString).pathExtension.lowercased(),
            sheets: nil, activeSheetIndex: nil, headers: nil, rows: nil, rowOffset: nil, rowLimit: nil, totalRows: nil,
            redactedColumns: nil, searchMatches: nil, dataBase64: nil, isSVG: nil, reason: nil,
            allowDownload: false, allowShare: false, allowCopy: false, previewOnly: true,
            fileVersionHash: "demo-hash", watermark: wm
        )
    }

    func listWorkspaceFiles(workspacePath: String, relativePath: String = "") async throws -> [WorkspaceFileEntry] {
        if isDemoMode {
            return demoFiles(relativePath: relativePath)
        }
        let result = try await client.call("workspace.listFiles", params: [
            "workspacePath": workspacePath,
            "relativePath": relativePath,
        ])
        guard let raw = result["entries"],
              let list: [WorkspaceFileEntry] = decodeObject(raw)
        else { return [] }
        return list
    }

    func readWorkspaceFile(workspacePath: String, filePath: String) async throws -> RemoteFilePayload {
        if isDemoMode {
            return demoFileContent(filePath: filePath)
        }
        let result = try await client.call("workspace.readFile", params: [
            "workspacePath": workspacePath,
            "filePath": filePath,
        ], timeoutSeconds: 45)
        guard let payload: RemoteFilePayload = decodeDict(result) else {
            throw RelayClientError.serverError("文件响应解析失败")
        }
        return payload
    }

    func readSessionAttachmentFile(
        sessionId: String,
        messageId: String,
        attachment: MessageAttachmentItem
    ) async throws -> RemoteFilePayload {
        if isDemoMode {
            return demoFileContent(filePath: attachment.name)
        }
        let result = try await client.call(
            "sessions.readAttachment",
            params: [
                "sessionId": sessionId,
                "messageId": messageId,
                "attachmentIndex": attachment.index,
                "thumbnail": false,
            ],
            timeoutSeconds: 45
        )
        guard let dataBase64 = result["dataBase64"] as? String, !dataBase64.isEmpty else {
            throw RelayClientError.serverError("附件内容为空或无法读取")
        }
        let name = (result["name"] as? String) ?? attachment.name
        let mimeType = (result["mimeType"] as? String) ?? attachment.mimeType
        let size = (result["size"] as? NSNumber)?.int64Value ?? attachment.size
        let category = FilePreviewCategory.detect(fileName: name, mimeType: mimeType, isBinary: false)
        let isTextBased: Bool
        switch category {
        case .markdown, .html, .svg, .spreadsheetText, .json, .code, .plainText:
            isTextBased = true
        default:
            isTextBased = false
        }
        if isTextBased,
           let decoded = Data(base64Encoded: dataBase64),
           let text = String(data: decoded, encoding: .utf8) {
            return RemoteFilePayload(
                path: name,
                name: name,
                mimeType: mimeType,
                isBinary: false,
                contentText: text,
                dataBase64: dataBase64,
                size: size > 0 ? size : Int64(decoded.count)
            )
        }
        return RemoteFilePayload(
            path: name,
            name: name,
            mimeType: mimeType,
            isBinary: true,
            contentText: nil,
            dataBase64: dataBase64,
            size: size
        )
    }

    // MARK: - 消息图片缓存与按需拉取

    private func attachmentCacheKey(sessionId: String, messageId: String, attachmentIndex: Int, thumbnail: Bool) -> NSString {
        "\(sessionId)|\(messageId)|\(attachmentIndex)|\(thumbnail ? "thumb" : "full")" as NSString
    }

    private func attachmentSignatureKey(sessionId: String, name: String, size: Int64, thumbnail: Bool) -> NSString {
        "sig|\(sessionId)|\(name)|\(size)|\(thumbnail ? "thumb" : "full")" as NSString
    }

    func cachedAttachmentImage(
        sessionId: String,
        messageId: String,
        attachment: MessageAttachmentItem,
        thumbnail: Bool = true
    ) -> UIImage? {
        if let hit = attachmentImageCache.object(forKey: attachmentCacheKey(sessionId: sessionId, messageId: messageId, attachmentIndex: attachment.index, thumbnail: thumbnail)) {
            return hit
        }
        if attachment.size > 0,
           let sigHit = attachmentImageCache.object(forKey: attachmentSignatureKey(sessionId: sessionId, name: attachment.name, size: attachment.size, thumbnail: thumbnail)) {
            return sigHit
        }
        return nil
    }

    func loadAttachmentImage(
        sessionId: String,
        messageId: String,
        attachment: MessageAttachmentItem,
        thumbnail: Bool = true
    ) async -> UIImage? {
        if let cached = cachedAttachmentImage(sessionId: sessionId, messageId: messageId, attachment: attachment, thumbnail: thumbnail) {
            return cached
        }
        guard !isDemoMode else { return nil }
        do {
            let result = try await client.call(
                "sessions.readAttachment",
                params: [
                    "sessionId": sessionId,
                    "messageId": messageId,
                    "attachmentIndex": attachment.index,
                    "thumbnail": thumbnail,
                ],
                timeoutSeconds: thumbnail ? 20 : 45
            )
            guard let base64 = result["dataBase64"] as? String, !base64.isEmpty else {
                return nil
            }
            let decoded = await Task.detached(priority: .userInitiated) { () -> UIImage? in
                guard let data = Data(base64Encoded: base64) else { return nil }
                return UIImage(data: data)
            }.value
            guard let image = decoded else { return nil }
            attachmentImageCache.setObject(image, forKey: attachmentCacheKey(sessionId: sessionId, messageId: messageId, attachmentIndex: attachment.index, thumbnail: thumbnail))
            if attachment.size > 0 {
                attachmentImageCache.setObject(image, forKey: attachmentSignatureKey(sessionId: sessionId, name: attachment.name, size: attachment.size, thumbnail: thumbnail))
            }
            return image
        } catch {
            // 静默失败，兼容尚未升级的旧桌面端（视图层自动降级显示文件名）
            return nil
        }
    }

    // MARK: - 实时推送处理

    private func handleRemoteEvent(_ eventName: String, data: [String: Any]) {
        switch eventName {
        case "sessions.updated":
            Task {
                await fetchSessions()
                if let sessionId = data["sessionId"] as? String, sessionDetails[sessionId] != nil {
                    _ = await fetchSessionDetail(sessionId)
                }
            }
        case "inbox.updated":
            Task { await fetchInbox() }
        case "task.completed":
            if let host = activeHostId, let session = data["sessionId"] as? String, let run = data["runId"] as? String {
                TaskAlerts.shared.completed(hostId: host, sessionId: session, runId: run)
            }
        case "agent.event":
            guard let sessionId = data["sessionId"] as? String,
                  let runId = data["runId"] as? String,
                  let event = data["event"] as? [String: Any],
                  let type = event["type"] as? String
            else { return }
            if type == "agent-finished", data["pushPending"] as? Bool != true,
               let host = activeHostId, let result = event["result"] as? [String: Any], result["status"] as? String == "done" {
                TaskAlerts.shared.completed(hostId: host, sessionId: sessionId, runId: runId)
            }
            applyAgentEvent(sessionId: sessionId, runId: runId, type: type, event: event)
        case "security.reauthRequired":
            reauthRequired = true
            reauthReason = (data["message"] as? String) ?? "检测到异常访问，请先验证本人身份"
            securityManager.invalidateAuthentication()
        case "security.wipeCache":
            let reason = (data["reason"] as? String) ?? "设备授权已撤销，本机预览缓存已清除"
            wipeLocalCachedData(removeActiveHost: true)
            bannerMessage = reason
        case "security.grantUpdated":
            Task { await refreshAll() }
        case "security.disconnected":
            let reason = (data["reason"] as? String) ?? "电脑端已中断此设备连接"
            bannerMessage = reason
            status = .disconnected
        default:
            break
        }
    }

    private func ensureStreamingAssistantMessage(sessionId: String, runId: String) {
        guard var detail = sessionDetails[sessionId] else { return }
        if !detail.messages.contains(where: { $0.role == "assistant" && $0.runId == runId }) {
            detail.messages.append(ChatMessageItem(role: "assistant", text: "", runId: runId))
            sessionDetails[sessionId] = detail
        }
    }

    private func applyAgentEvent(sessionId: String, runId: String, type: String, event: [String: Any]) {
        guard var detail = sessionDetails[sessionId] else { return }

        // PC 端发起新一轮或编辑重发时：标记运行状态并同步一次权威存档（替换旧消息气泡）
        if type != "agent-finished" {
            let isNewRun = detail.activeRunId != runId
            detail.running = true
            detail.activeRunId = runId
            if let sIdx = sessions.firstIndex(where: { $0.id == sessionId }) {
                sessions[sIdx].running = true
            }
            if isNewRun {
                sessionDetails[sessionId] = detail
                Task { _ = await fetchSessionDetail(sessionId) }
            }
        }

        switch type {
        case "assistant-text":
            ensureStreamingAssistantMessage(sessionId: sessionId, runId: runId)
            detail = sessionDetails[sessionId] ?? detail
            if let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }) {
                detail.messages[idx].text = (event["text"] as? String) ?? detail.messages[idx].text
            }
        case "assistant-reasoning":
            ensureStreamingAssistantMessage(sessionId: sessionId, runId: runId)
            detail = sessionDetails[sessionId] ?? detail
            if let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }) {
                if let text = event["text"] as? String {
                    detail.messages[idx].reasoning = text
                    if let i = detail.messages[idx].activities.lastIndex(where: { $0.kind == "thinking" && $0.status == "running" }) {
                        detail.messages[idx].activities[i].detail = text
                    }
                }
            }
        case "plan-update", "context-compacted":
            ensureStreamingAssistantMessage(sessionId: sessionId, runId: runId)
            detail = sessionDetails[sessionId] ?? detail
            if let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }) {
                if type == "plan-update", let raw = event["steps"] {
                    detail.messages[idx].plan = decodeObject(raw)
                } else if type == "context-compacted" {
                    detail.messages[idx].activities.append(ActivityItem(
                        id: UUID().uuidString, kind: "commentary", title: "上下文已压缩",
                        detail: event["summary"] as? String, status: "success"))
                }
            }
        case "activity":
            ensureStreamingAssistantMessage(sessionId: sessionId, runId: runId)
            detail = sessionDetails[sessionId] ?? detail
            if let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }),
               let raw = event["activity"] ?? event["item"],
               let act: ActivityItem = decodeObject(raw) {
                detail.messages[idx].activities.upsertActivity(act)
                detail.messages[idx].totalActivities = max(detail.messages[idx].totalActivities ?? 0, detail.messages[idx].activities.count)
            }
        case "activity-update":
            if let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }) {
                if let raw = event["activity"] ?? event["item"],
                   let act: ActivityItem = decodeObject(raw) {
                    detail.messages[idx].activities.upsertActivity(act)
                } else if let id = event["id"] as? String {
                    detail.messages[idx].activities.updateActivity(id, event: event)
                }
            }
        case "approval-request":
            if let raw = event["action"], let action: ApprovalAction = decodeObject(raw) {
                detail.pendingApprovals.removeAll { $0.id == action.id }
                detail.pendingApprovals.append(action)
                haptic(.warning)
                Task { await fetchInbox() }
            }
        case "approval-withdrawn":
            if let actionId = event["actionId"] as? String {
                detail.pendingApprovals.removeAll { $0.id == actionId }
                Task { await fetchInbox() }
            }
        case "ask-user":
            if let raw = event["request"], let req: QuestionRequest = decodeObject(raw) {
                detail.pendingQuestions.removeAll { $0.id == req.id }
                detail.pendingQuestions.append(req)
                haptic(.light)
                Task { await fetchInbox() }
            }
        case "question-withdrawn":
            if let requestId = event["requestId"] as? String {
                detail.pendingQuestions.removeAll { $0.id == requestId }
                Task { await fetchInbox() }
            }
        case "dsh-conversation":
            if let turns = event["turns"] as? [[String: Any]], let lastTurn = turns.last {
                let replies = (lastTurn["replies"] as? [[String: Any]]) ?? []
                let combinedText = replies.compactMap { $0["text"] as? String }.filter { !$0.isEmpty }.joined(separator: "\n\n")
                let combinedReasoning = replies.compactMap { $0["reasoning"] as? String }.filter { !$0.isEmpty }.joined(separator: "\n\n")
                if !combinedText.isEmpty || !combinedReasoning.isEmpty {
                    ensureStreamingAssistantMessage(sessionId: sessionId, runId: runId)
                    detail = sessionDetails[sessionId] ?? detail
                    if let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }) {
                        if !combinedText.isEmpty { detail.messages[idx].text = combinedText }
                        if !combinedReasoning.isEmpty { detail.messages[idx].reasoning = combinedReasoning }
                    }
                }
            }
        case "agent-finished":
            var latestPreview = ""
            if let res = event["result"] as? [String: Any] {
                let finalText = (res["finalText"] as? String) ?? ""
                let reason = (res["reason"] as? String) ?? ""
                let statusStr = (res["status"] as? String) ?? ""
                if !finalText.isEmpty {
                    ensureStreamingAssistantMessage(sessionId: sessionId, runId: runId)
                    detail = sessionDetails[sessionId] ?? detail
                    if let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }) {
                        detail.messages[idx].text = finalText
                    }
                    latestPreview = finalText
                } else if statusStr == "cancelled" {
                    // 被取消/替换且无正文内容的流式占位气泡直接移除，避免双气泡
                    detail.messages.removeAll { $0.role == "assistant" && $0.runId == runId && $0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
                } else if !reason.isEmpty {
                    ensureStreamingAssistantMessage(sessionId: sessionId, runId: runId)
                    detail = sessionDetails[sessionId] ?? detail
                    let formatted = statusStr == "error" ? "⚠️ \(reason)" : reason
                    if let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }) {
                        detail.messages[idx].text = formatted
                    }
                    latestPreview = formatted
                }
            }
            // 上面的占位消息可能重新读入运行中的快照，收尾时以最新事件为准。
            detail.running = false
            if detail.activeRunId == runId { detail.activeRunId = nil }
            if let raw = (event["result"] as? [String: Any])?["plan"],
               let plan: [ProcessPlanStep] = decodeObject(raw), !plan.isEmpty,
               let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }) {
                detail.messages[idx].plan = plan
            }
            if let sIdx = sessions.firstIndex(where: { $0.id == sessionId }) {
                sessions[sIdx].running = false
                if !latestPreview.isEmpty {
                    sessions[sIdx].preview = String(latestPreview.prefix(120))
                }
            }
            Task { _ = await fetchSessionDetail(sessionId) }
        default:
            break
        }
        sessionDetails[sessionId] = detail
    }

    // MARK: - 辅助工具

    private func decodeDict<T: Decodable>(_ dict: [String: Any]) -> T? {
        guard let data = try? JSONSerialization.data(withJSONObject: dict) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    private func decodeObject<T: Decodable>(_ obj: Any) -> T? {
        guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    private enum HapticKind { case light, medium, success, warning }
    private func haptic(_ kind: HapticKind) {
        switch kind {
        case .light: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .medium: UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .warning: UINotificationFeedbackGenerator().notificationOccurred(.warning)
        }
    }

    // MARK: - 本地演示模式（方便未连电脑时直接预览原生 iOS 效果）

    func enterDemoMode() {
        isDemoMode = true
        status = .demo
        hostInfo = HostInfo(
            hostId: "demo-host",
            hostName: "办公室 Mac mini（演示）",
            platform: "darwin",
            appVersion: "0.5.0",
            model: "deepseek-flash",
            approvalMode: "interactive",
            workspaces: [
                WorkspaceInfo(path: "/Users/demo/工作区-季度报告", name: "季度报告", pinned: true, sessionCount: 1),
                WorkspaceInfo(path: "/Users/demo/工作区-safety平台", name: "safety 平台文档", pinned: true, sessionCount: 1),
            ],
            activeSessionId: "demo-s1",
            runningSessionIds: ["demo-s1"],
            security: HostSecurityInfo(
                managementMode: "personal",
                orgName: nil,
                policyVersion: nil,
                allowDownloadOriginal: false,
                allowShareOrExport: false,
                allowCopyPreview: false,
                watermarkEnabled: true,
                watermarkText: "演示用户 · 本机 · 仅限预览",
                requireReauthForSensitive: false,
                deviceTrust: "personal-phone",
                needsScopeUpgrade: false,
                approvalAuthorityTrusted: false,
                message: nil
            )
        )
        let now = ISO8601DateFormatter().string(from: Date())
        let msg1 = ChatMessageItem(
            role: "user",
            text: "整理本周安全巡检的隐患台账，并生成汇总报告和静态看板。",
            createdAt: now,
            attachmentNames: ["安全巡检报告.pdf"],
            attachments: [
                MessageAttachmentItem(
                    id: "demo-att-pdf",
                    index: 0,
                    name: "安全巡检报告.pdf",
                    mimeType: "application/pdf",
                    size: 184_320,
                    isImage: false
                ),
            ]
        )
        let msg2 = ChatMessageItem(
            role: "assistant",
            text: """
            已完成 12 份巡检记录的读取和去重，共归档 **18 项隐患**（其中重大隐患 2 项、一般隐患 16 项）。

            ## 隐患分类统计

            | 类别 | 数量 | 重大 | 建议完成时限 |
            | :--- | :---: | :---: | ---: |
            | 消防通道与器材 | 7 | 1 | 周五 17:00 |
            | 危化品存储规范 | 5 | 1 | 周四 18:00 |
            | 电气线路老化 | 6 | 0 | 下周二 |

            ## 本次产出与待办

            - [x] 导出 `隐患台账明细.csv`
            - [x] 生成 `整改建议摘要.md` 与 `季度数据看板.html`
            - [ ] 复核重大隐患闭环照片

            ```swift
            struct InspectionSummary {
                let totalRecords = 12
                let criticalIssues = 2
                let generalIssues = 16
            }
            ```

            ```echarts
            {"title":{"text":"本周隐患分类分布","left":"center"},"tooltip":{"trigger":"axis"},"xAxis":{"type":"category","data":["消防通道","危化品存储","电气线路","应急照明","设备防护"]},"yAxis":{"type":"value","name":"项"},"series":[{"name":"一般隐患","type":"bar","stack":"total","data":[6,4,6,3,2]},{"name":"重大隐患","type":"bar","stack":"total","data":[1,1,0,0,0]}],"legend":{"bottom":0}}
            ```

            ---

            > 点击下方变更文件胶囊或用户消息中的 PDF 附件，可直接体验全格式原生预览。
            """,
            createdAt: now,
            runId: "demo-r1",
            reasoning: "先按企业名称与日期去重，再依据风险等级分类统计，最后生成 CSV、Markdown 摘要和静态 HTML 看板。",
            activities: [
                ActivityItem(id: "a1", kind: "list_files", title: "扫描巡检目录（12 份记录）", detail: "找到 12 个 docx/xlsx 文件", status: "success"),
                ActivityItem(id: "a2", kind: "write_file", title: "写入 整改建议摘要.md", detail: "1,420 字", status: "success"),
                ActivityItem(id: "a3", kind: "write_file", title: "生成 季度数据看板.html", detail: "纯静态无脚本 HTML", status: "success"),
            ],
            changes: [
                FileChangeSummary(path: "整改建议摘要.md", added: 38, removed: 4),
                FileChangeSummary(path: "季度数据看板.html", added: 96, removed: 0),
                FileChangeSummary(path: "隐患台账明细.csv", added: 19, removed: 0),
            ]
        )
        let detail1 = SessionDetail(
            id: "demo-s1",
            title: "整理本周安全巡检台账",
            workspacePath: "/Users/demo/工作区-季度报告",
            updatedAt: now,
            running: false,
            messages: [msg1, msg2],
            pendingApprovals: [
                ApprovalAction(
                    id: "demo-ap-1",
                    kind: "command",
                    title: "运行导出脚本并同步备份目录",
                    details: "cp 本周隐患汇总表.xlsx /Volumes/OfficeBackup/2026-W52/",
                    impact: "• 将向外部挂载备份目录写入 1 个 Excel 文件（184 KB）\n• 不覆盖已有历史周报"
                ),
            ],
            pendingQuestions: []
        )
        let detail2 = SessionDetail(
            id: "demo-s2",
            title: "起草 safety 中继部署说明",
            workspacePath: "/Users/demo/工作区-safety平台",
            updatedAt: now,
            running: false,
            messages: [
                ChatMessageItem(role: "user", text: "写一份 Nginx 旁挂部署 dyworker-relay 的检查清单。", createdAt: now),
                ChatMessageItem(role: "assistant", text: "已整理好 5 条上线核对项：\n1. `location /api/v1/dyworker/relay` 开启 WebSocket Upgrade 头\n2. `proxy_read_timeout 120s` 且关闭 buffering\n3. 通过 `/api/v1/dyworker/relay/health` 确认探活返回 `ok: true`", createdAt: now),
            ],
            pendingApprovals: [],
            pendingQuestions: []
        )
        sessionDetails = [detail1.id: detail1, detail2.id: detail2]
        sessions = [
            SessionSummary(id: detail1.id, title: detail1.title, workspacePath: detail1.workspacePath, updatedAt: now, messageCount: 2, running: false, pendingApprovalCount: 1, preview: "已完成 12 份巡检记录的读取和去重，共归档 18 项隐患…"),
            SessionSummary(id: detail2.id, title: detail2.title, workspacePath: detail2.workspacePath, updatedAt: now, messageCount: 2, running: false, pendingApprovalCount: 0, preview: "已整理好 5 条上线核对项…"),
        ]
        inboxItems = [
            InboxEntry(
                id: "demo-inb-1",
                kind: "approval",
                source: "active-session",
                sessionId: "demo-s1",
                sessionTitle: detail1.title,
                tool: "run_command",
                title: "向备份盘写入 本周隐患汇总表.xlsx",
                details: "cp 本周隐患汇总表.xlsx /Volumes/OfficeBackup/2026-W52/",
                impact: "• 仅新增 1 个文件，不修改源文件",
                question: nil,
                options: nil,
                createdAt: now,
                status: "pending",
                resolution: nil
            ),
            InboxEntry(
                id: "demo-inb-2",
                kind: "question",
                source: "inbox",
                sessionId: "demo-s2",
                sessionTitle: detail2.title,
                tool: "ask_user",
                title: "确认 Nginx 监听端口",
                details: nil,
                impact: nil,
                question: "中继旁挂进程使用默认端口 4320 吗？",
                options: ["使用 4320（推荐）", "改用 4390", "稍后再定"],
                createdAt: now,
                status: "pending",
                resolution: nil
            ),
        ]
    }

    private func simulateDemoReply(sessionId: String, prompt: String) async {
        let runId = "demo-\(UUID().uuidString.prefix(6))"
        ensureStreamingAssistantMessage(sessionId: sessionId, runId: runId)
        sessionDetails[sessionId]?.activeRunId = runId
        let reply = "【演示回复】已收到你的指令：「\(prompt)」。\n\n配对桌面版 DYWorker 后，这里会实时流式同步电脑上的执行步骤、审批请求与生成的文件。"
        var current = ""
        for ch in reply {
            guard sessionDetails[sessionId]?.activeRunId == runId else { return }
            current.append(ch)
            if var detail = sessionDetails[sessionId],
               let idx = detail.messages.lastIndex(where: { $0.runId == runId && $0.role == "assistant" }) {
                detail.messages[idx].text = current
                sessionDetails[sessionId] = detail
            }
            try? await Task.sleep(for: .milliseconds(18))
        }
        guard sessionDetails[sessionId]?.activeRunId == runId else { return }
        sessionDetails[sessionId]?.running = false
        sessionDetails[sessionId]?.activeRunId = nil
        if let idx = sessions.firstIndex(where: { $0.id == sessionId }) {
            sessions[idx].running = false
            sessions[idx].preview = reply
        }
        TaskAlerts.shared.completed(hostId: "demo-host", sessionId: sessionId, runId: runId)
    }

    private func demoFiles(relativePath: String) -> [WorkspaceFileEntry] {
        let now = ISO8601DateFormatter().string(from: Date())
        if relativePath == "归档" {
            return [
                WorkspaceFileEntry(name: "2026-W51-周报.md", path: "归档/2026-W51-周报.md", isDirectory: false, size: 4120, updatedAt: now),
            ]
        }
        return [
            WorkspaceFileEntry(name: "归档", path: "归档", isDirectory: true, size: 0, updatedAt: now),
            WorkspaceFileEntry(name: "整改建议摘要.md", path: "整改建议摘要.md", isDirectory: false, size: 2840, updatedAt: now),
            WorkspaceFileEntry(name: "季度数据看板.html", path: "季度数据看板.html", isDirectory: false, size: 3260, updatedAt: now),
            WorkspaceFileEntry(name: "季度ECharts报表.html", path: "季度ECharts报表.html", isDirectory: false, size: 2680, updatedAt: now),
            WorkspaceFileEntry(name: "月度趋势.echarts", path: "月度趋势.echarts", isDirectory: false, size: 480, updatedAt: now),
            WorkspaceFileEntry(name: "安全巡检报告.pdf", path: "安全巡检报告.pdf", isDirectory: false, size: 184_320, updatedAt: now),
            WorkspaceFileEntry(name: "隐患台账明细.csv", path: "隐患台账明细.csv", isDirectory: false, size: 1420, updatedAt: now),
            WorkspaceFileEntry(name: "deploy-config.json", path: "deploy-config.json", isDirectory: false, size: 512, updatedAt: now),
            WorkspaceFileEntry(name: "architecture.svg", path: "architecture.svg", isDirectory: false, size: 1240, updatedAt: now),
            WorkspaceFileEntry(name: "safety-nginx-relay.conf", path: "safety-nginx-relay.conf", isDirectory: false, size: 860, updatedAt: now),
        ]
    }

    private func makeDemoPDFData() -> Data {
        let pageRect = CGRect(x: 0, y: 0, width: 595, height: 842)
        let renderer = UIGraphicsPDFRenderer(bounds: pageRect)
        return renderer.pdfData { ctx in
            let titleAttrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.boldSystemFont(ofSize: 22),
                .foregroundColor: UIColor.label,
            ]
            let subAttrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.boldSystemFont(ofSize: 15),
                .foregroundColor: UIColor.systemBlue,
            ]
            let bodyAttrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 13),
                .foregroundColor: UIColor.darkGray,
            ]

            ctx.beginPage()
            ("2026 年安全生产巡检报告（演示 PDF）" as NSString).draw(at: CGPoint(x: 44, y: 56), withAttributes: titleAttrs)
            ("一、巡检概览" as NSString).draw(at: CGPoint(x: 44, y: 112), withAttributes: subAttrs)
            let p1 = "本次共抽查 12 家重点企业，发现隐患 18 项，其中重大隐患 2 项、一般隐患 16 项。支持使用 PDFKit 原生缩放、目录/页码跳转、缩略图栏与文内关键词搜索（例如搜索「隐患」或「消防」）。"
            (p1 as NSString).draw(in: CGRect(x: 44, y: 142, width: 507, height: 120), withAttributes: bodyAttrs)

            ctx.beginPage()
            ("二、重点整改建议" as NSString).draw(at: CGPoint(x: 44, y: 56), withAttributes: subAttrs)
            let p2 = "1. 消防通道杂物清理：限期于周五 17:00 前完成复核。\n2. 危化品防静电接地：补充检测记录并留存现场照片。\n3. 电气线路规范化：更换老化配电箱标识与漏电保护开关。"
            (p2 as NSString).draw(in: CGRect(x: 44, y: 88, width: 507, height: 220), withAttributes: bodyAttrs)
        }
    }

    private func demoFileContent(filePath: String) -> RemoteFilePayload {
        let lower = filePath.lowercased()
        if lower.hasSuffix(".pdf") {
            let pdfData = makeDemoPDFData()
            return RemoteFilePayload(
                path: filePath,
                name: URL(fileURLWithPath: filePath).lastPathComponent,
                mimeType: "application/pdf",
                isBinary: true,
                contentText: nil,
                dataBase64: pdfData.base64EncodedString(),
                size: Int64(pdfData.count)
            )
        }
        if lower.hasSuffix(".echarts") {
            let option = #"{"title":{"text":"月度安全巡检闭环趋势","left":"center"},"tooltip":{"trigger":"axis"},"legend":{"bottom":0},"xAxis":{"type":"category","data":["7月","8月","9月","10月","11月","12月"]},"yAxis":[{"type":"value","name":"隐患数"},{"type":"value","name":"闭环率(%)","max":100}],"series":[{"name":"发现隐患","type":"bar","data":[14,19,12,21,16,18]},{"name":"闭环率","type":"line","yAxisIndex":1,"smooth":true,"data":[82,85,90,84,91,89]}]}"#
            return RemoteFilePayload(path: filePath, name: URL(fileURLWithPath: filePath).lastPathComponent, mimeType: "application/json", isBinary: false, contentText: option, dataBase64: nil, size: Int64(option.utf8.count))
        }
        if lower.contains("echarts") && (lower.hasSuffix(".html") || lower.hasSuffix(".htm")) {
            let html = """
            <!doctype html>
            <html>
            <head>
              <meta charset="utf-8">
              <style>
                body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; margin: 16px; background: #f7f8f6; color: #1f2421; }
                .card { background: #fff; border: 1px solid #e4e5df; border-radius: 14px; padding: 14px; margin-bottom: 14px; }
                h2 { margin: 0 0 8px; font-size: 15px; }
                .chart { width: 100%; height: 240px; }
              </style>
            </head>
            <body>
              <div class="card">
                <h2>季度隐患类型对比（纯静态骨架 + 离线图表数据）</h2>
                <div id="bar" class="chart"></div>
              </div>
              <div class="card">
                <h2>整改状态占比</h2>
                <div id="pie" class="chart"></div>
              </div>
            </body>
            </html>
            """
            return RemoteFilePayload(path: filePath, name: URL(fileURLWithPath: filePath).lastPathComponent, mimeType: "text/html", isBinary: false, contentText: html, dataBase64: nil, size: Int64(html.utf8.count))
        }
        if lower.hasSuffix(".html") || lower.hasSuffix(".htm") {
            let html = """
            <!doctype html>
            <html>
            <head>
              <meta charset="utf-8">
              <style>
                body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; margin: 20px; color: #1f2421; background: #fafaf7; }
                .hero { padding: 18px; border-radius: 14px; background: linear-gradient(135deg, #256f3d, #3a8b56); color: #fff; margin-bottom: 16px; }
                .hero h1 { margin: 0 0 6px; font-size: 20px; }
                .hero p { margin: 0; font-size: 13px; opacity: 0.9; }
                .grid { display: flex; gap: 10px; margin-bottom: 16px; }
                .card { flex: 1; background: #fff; border: 1px solid #e4e5df; border-radius: 12px; padding: 12px; text-align: center; }
                .card .num { font-size: 24px; font-weight: 700; color: #256f3d; }
                .card .num.warn { color: #d97706; }
                .card .label { font-size: 12px; color: #6b7280; margin-top: 2px; }
                table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 12px; overflow: hidden; border: 1px solid #e4e5df; }
                th, td { padding: 10px 12px; font-size: 13px; border-bottom: 1px solid #efefea; text-align: left; }
                th { background: #f3f4ef; }
              </style>
            </head>
            <body>
              <div class="hero">
                <h1>季度安全数据看板</h1>
                <p>纯静态 HTML 沙箱渲染演示（脚本与外部资源已拦截）</p>
              </div>
              <div class="grid">
                <div class="card"><div class="num">12</div><div class="label">巡检企业</div></div>
                <div class="card"><div class="num warn">18</div><div class="label">发现隐患</div></div>
                <div class="card"><div class="num">89%</div><div class="label">按期闭环</div></div>
              </div>
              <table>
                <tr><th>隐患类型</th><th>数量</th><th>状态</th></tr>
                <tr><td>消防通道与器材</td><td>7</td><td>整改中</td></tr>
                <tr><td>危化品存储规范</td><td>5</td><td>重点督办</td></tr>
                <tr><td>电气线路老化</td><td>6</td><td>已完成</td></tr>
              </table>
              <script>alert('安全沙箱下不应执行此脚本')</script>
            </body>
            </html>
            """
            return RemoteFilePayload(path: filePath, name: URL(fileURLWithPath: filePath).lastPathComponent, mimeType: "text/html", isBinary: false, contentText: html, dataBase64: nil, size: Int64(html.utf8.count))
        }
        if lower.hasSuffix(".csv") {
            let csv = """
            编号,企业名称,隐患类别,风险等级,整改期限,当前状态
            YH-001,华新化工有限公司,危化品存储,重大,2026-12-26,整改中
            YH-002,东海物流园区,消防通道,重大,2026-12-26,待复核
            YH-003,星辰精密制造,电气线路,一般,2026-12-29,已完成
            YH-004,滨海食品加工,"包装车间, 应急照明",一般,2026-12-30,整改中
            """
            return RemoteFilePayload(path: filePath, name: URL(fileURLWithPath: filePath).lastPathComponent, mimeType: "text/csv", isBinary: false, contentText: csv, dataBase64: nil, size: Int64(csv.utf8.count))
        }
        if lower.hasSuffix(".json") {
            let json = #"{"relay":{"port":4320,"path":"/api/v1/dyworker/relay","maxFileBytes":8388608,"e2ee":true},"preview":{"htmlSandbox":"strict","markdown":"gfm"}}"#
            return RemoteFilePayload(path: filePath, name: URL(fileURLWithPath: filePath).lastPathComponent, mimeType: "application/json", isBinary: false, contentText: json, dataBase64: nil, size: Int64(json.utf8.count))
        }
        if lower.hasSuffix(".svg") {
            let svg = """
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 150" width="360" height="150">
              <rect x="12" y="38" width="94" height="68" rx="12" fill="#e8f3ec" stroke="#256f3d" stroke-width="2"/>
              <text x="59" y="69" text-anchor="middle" font-size="13" font-family="sans-serif" fill="#1b4d2a">iOS App</text>
              <text x="59" y="88" text-anchor="middle" font-size="11" font-family="sans-serif" fill="#4b6b55">原生预览</text>
              <line x1="106" y1="72" x2="136" y2="72" stroke="#256f3d" stroke-width="2"/>
              <rect x="136" y="38" width="88" height="68" rx="12" fill="#eff6ff" stroke="#2563eb" stroke-width="2"/>
              <text x="180" y="69" text-anchor="middle" font-size="13" font-family="sans-serif" fill="#1e40af">Relay</text>
              <text x="180" y="88" text-anchor="middle" font-size="11" font-family="sans-serif" fill="#4f6d9e">E2EE 密文</text>
              <line x1="224" y1="72" x2="254" y2="72" stroke="#2563eb" stroke-width="2"/>
              <rect x="254" y="38" width="94" height="68" rx="12" fill="#fff7ed" stroke="#ea580c" stroke-width="2"/>
              <text x="301" y="69" text-anchor="middle" font-size="13" font-family="sans-serif" fill="#9a3412">桌面端</text>
              <text x="301" y="88" text-anchor="middle" font-size="11" font-family="sans-serif" fill="#a8633e">工作区文件</text>
            </svg>
            """
            return RemoteFilePayload(path: filePath, name: URL(fileURLWithPath: filePath).lastPathComponent, mimeType: "image/svg+xml", isBinary: false, contentText: svg, dataBase64: nil, size: Int64(svg.utf8.count))
        }
        if lower.hasSuffix(".conf") {
            let text = """
            location /api/v1/dyworker/relay {
                proxy_pass http://127.0.0.1:4320;
                proxy_http_version 1.1;
                proxy_set_header Upgrade $http_upgrade;
                proxy_set_header Connection "upgrade";
                proxy_read_timeout 120s;
                proxy_buffering off;
            }
            """
            return RemoteFilePayload(path: filePath, name: filePath, mimeType: "text/plain", isBinary: false, contentText: text, dataBase64: nil, size: Int64(text.utf8.count))
        }
        let text = """
        ---
        标题: 整改建议摘要
        日期: 2026-12-25
        来源: 巡检汇总（演示）
        ---

        # 整改建议摘要（演示文件）

        - **巡检总数**：12 份记录
        - **发现隐患**：18 项（重大 2 项、一般 16 项）
        - **建议动作**：优先闭环 2 项重大隐患，于周五 `17:00` 前复核。

        ## 关键进度

        | 项目 | 责任人 | 状态 |
        | :--- | :---: | ---: |
        | 消防通道清理 | 张工 | 进行中 |
        | 危化品接地检测 | 李工 | 待复核 |

        - [x] 已完成台账去重
        - [ ] 待回传整改后复查照片

        ```echarts
        {"title":{"text":"整改闭环占比","left":"center"},"tooltip":{"trigger":"item"},"legend":{"bottom":0},"series":[{"type":"pie","radius":["42%","66%"],"data":[{"name":"已闭环","value":12},{"name":"整改中","value":4},{"name":"待复核","value":2}]}]}
        ```

        > 连接真实桌面版 DYWorker 后，这里可以直接预览电脑工作区里的 HTML、Markdown、PDF、Word、Excel、CSV、JSON、图片、音视频和代码文件。
        """
        return RemoteFilePayload(path: filePath, name: filePath, mimeType: "text/markdown", isBinary: false, contentText: text, dataBase64: nil, size: Int64(text.utf8.count))
    }
}
