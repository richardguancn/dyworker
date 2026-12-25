import Foundation
import Observation
import UIKit

@Observable
@MainActor
final class AppStore {
    private static let hostsKey = "dyworker.pairedHosts.v1"
    private static let activeHostKey = "dyworker.activeHostId.v1"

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
    var bannerMessage: String?

    let iamAuth = IAMAuthManager()
    private let client = RelayClient()
    @ObservationIgnored private var attemptedAutoRebindHostIds: Set<String> = []
    @ObservationIgnored private var isAutoRebinding = false
    @ObservationIgnored private var inFlightOptimisticMessages: [String: [ChatMessageItem]] = [:]
    private let attachmentImageCache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 120
        return cache
    }()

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
            // 静默回填在线主机的设备指纹，并清理同中继同指纹的离线重复记录
            var didMutateHosts = false
            for summary in list {
                guard let fp = summary.hostFingerprint?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !fp.isEmpty,
                      let idx = self.pairedHosts.firstIndex(where: { $0.hostId == summary.hostId }),
                      self.pairedHosts[idx].hostFingerprint != fp
                else { continue }
                let relayUrl = self.pairedHosts[idx].relayUrl
                self.pairedHosts[idx].hostFingerprint = fp
                didMutateHosts = true
                let onlineIds = Set(list.map(\.hostId))
                let beforeCount = self.pairedHosts.count
                self.pairedHosts.removeAll {
                    $0.hostId != summary.hostId
                        && $0.relayUrl == relayUrl
                        && $0.hostFingerprint == fp
                        && !onlineIds.contains($0.hostId)
                }
                if self.pairedHosts.count != beforeCount {
                    didMutateHosts = true
                }
            }
            if didMutateHosts {
                self.saveHosts()
            }
            // 旧配对 hostId 已离线且同账号下发现新在线主机时，自动无缝重绑
            guard !self.isDemoMode,
                  self.iamAuth.loggedIn,
                  !self.isAutoRebinding,
                  self.status == .waitingForHost,
                  let current = self.activeHost,
                  !list.contains(where: { $0.hostId == current.hostId })
            else { return }
            let candidate = (current.hostFingerprint.flatMap { fp in
                list.first { $0.hostFingerprint == fp }
            }) ?? list.first { $0.hostName == current.hostName }
              ?? (list.count == 1 ? list.first : nil)
            guard let candidate, !self.attemptedAutoRebindHostIds.contains(candidate.hostId) else { return }
            self.attemptedAutoRebindHostIds.insert(candidate.hostId)
            self.isAutoRebinding = true
            Task { @MainActor [weak self] in
                guard let self else { return }
                defer { self.isAutoRebinding = false }
                do {
                    try await self.connectAccountHost(candidate)
                    // 清理同名或同指纹的旧失效记录
                    self.pairedHosts.removeAll { $0.hostId == current.hostId && $0.hostId != candidate.hostId }
                    self.saveHosts()
                } catch {
                    // 失败时留给用户在配对页手动点击连接或查看错误
                }
            }
        }
        client.onStatusChange = { [weak self] newStatus in
            guard let self, !self.isDemoMode else { return }
            self.status = newStatus
            if newStatus.isOnline {
                Task { await self.refreshAll() }
            }
        }
        client.onEvent = { [weak self] eventName, data in
            guard let self, !self.isDemoMode else { return }
            self.handleRemoteEvent(eventName, data: data)
        }
        loadHosts()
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
            deviceName: deviceName
        )
        if paired.hostFingerprint == nil,
           let fp = summary.hostFingerprint?.trimmingCharacters(in: .whitespacesAndNewlines),
           !fp.isEmpty {
            paired.hostFingerprint = fp
        }
        isDemoMode = false
        upsertPairedHost(paired)
        status = .connected
        haptic(.success)
        await refreshAll()
    }

    func logoutIam() async {
        await iamAuth.logout()
        accountHosts = []
        attemptedAutoRebindHostIds.removeAll()
        if !pairedHosts.isEmpty {
            pairedHosts = []
            activeHostId = nil
            saveHosts()
        }
        client.disconnect()
        enterDemoMode()
    }

    // MARK: - 持久化与主机管理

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
        let normalizedFp = paired.hostFingerprint?.trimmingCharacters(in: .whitespacesAndNewlines)
        let validFp = (normalizedFp?.isEmpty == false) ? normalizedFp : nil
        let onlineHostIds = Set(accountHosts.map(\.hostId))
        let canPruneStaleByName = iamAuth.loggedIn && !accountHosts.isEmpty

        pairedHosts.removeAll { existing in
            if existing.hostId == paired.hostId {
                return true
            }
            if let fp = validFp, existing.relayUrl == paired.relayUrl, existing.hostFingerprint == fp {
                return true
            }
            if canPruneStaleByName,
               existing.relayUrl == paired.relayUrl,
               existing.hostName == paired.hostName,
               (existing.hostFingerprint == nil || validFp == nil),
               !onlineHostIds.contains(existing.hostId) {
                return true
            }
            return false
        }
        pairedHosts.insert(paired, at: 0)
        activeHostId = paired.hostId
        saveHosts()
    }

    func pair(relayUrl: String, code: String) async throws {
        let deviceName = UIDevice.current.name
        let paired = try await client.pair(relayUrl: relayUrl, code: code, deviceName: deviceName)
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
        hostInfo = nil
        sessions = []
        sessionDetails = [:]
        inboxItems = []
        client.connect(to: host)
    }

    func removeHost(_ host: PairedHost) {
        pairedHosts.removeAll { $0.hostId == host.hostId }
        if activeHostId == host.hostId {
            activeHostId = pairedHosts.first?.hostId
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

    func fetchHostInfo() async {
        guard !isDemoMode else { return }
        do {
            let result = try await client.call("host.info")
            if let info: HostInfo = decodeDict(result) {
                hostInfo = info
            } else {
                bannerMessage = "主机信息格式异常，请更新桌面版 DYWorker 后重试"
            }
        } catch {
            bannerMessage = error.localizedDescription
        }
    }

    func fetchSessions() async {
        guard !isDemoMode else { return }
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
            bannerMessage = error.localizedDescription
        }
    }

    func fetchSessionDetail(_ sessionId: String) async -> SessionDetail? {
        if isDemoMode { return sessionDetails[sessionId] }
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
                        if localMsg.activities.count >= serverDetail.messages[sIdx].activities.count {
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

    @discardableResult
    func sendPrompt(sessionId: String, prompt: String, attachments: [UploadAttachment] = []) async -> Bool {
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
            await simulateDemoReply(sessionId: sessionId, prompt: prompt.isEmpty ? fallbackText : prompt)
            return true
        }

        do {
            var params: [String: Any] = ["sessionId": sessionId, "prompt": prompt]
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
                sessionDetails[sessionId] = detail
            }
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
        if var detail = sessionDetails[sessionId] {
            detail.pendingApprovals.removeAll { $0.id == actionId }
            sessionDetails[sessionId] = detail
        }
        if isDemoMode { return }
        _ = try? await client.call("agent.resolveApproval", params: [
            "sessionId": sessionId,
            "actionId": actionId,
            "approved": approved,
        ])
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
        do {
            let result = try await client.call("inbox.list")
            if let raw = result["items"],
               let list: [InboxEntry] = decodeObject(raw) {
                inboxItems = list
            }
        } catch {
            bannerMessage = error.localizedDescription
        }
    }

    func resolveInbox(id: String, approved: Bool? = nil, answer: String? = nil) async {
        haptic((approved ?? true) ? .success : .warning)
        if let idx = inboxItems.firstIndex(where: { $0.id == id }) {
            inboxItems[idx].status = "resolved"
            inboxItems[idx].resolution = answer ?? ((approved ?? true) ? "已在手机上允许" : "已在手机上拒绝")
        }
        if isDemoMode { return }
        var params: [String: Any] = ["id": id]
        if let approved { params["approved"] = approved }
        if let answer { params["answer"] = answer }
        _ = try? await client.call("inbox.resolve", params: params)
        await fetchInbox()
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
        case "agent.event":
            guard let sessionId = data["sessionId"] as? String,
                  let runId = data["runId"] as? String,
                  let event = data["event"] as? [String: Any],
                  let type = event["type"] as? String
            else { return }
            applyAgentEvent(sessionId: sessionId, runId: runId, type: type, event: event)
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
                detail.messages[idx].reasoning = (event["text"] as? String) ?? detail.messages[idx].reasoning
            }
        case "activity":
            ensureStreamingAssistantMessage(sessionId: sessionId, runId: runId)
            detail = sessionDetails[sessionId] ?? detail
            if let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }),
               let raw = event["activity"] ?? event["item"],
               let act: ActivityItem = decodeObject(raw) {
                detail.messages[idx].activities.removeAll { $0.id == act.id }
                detail.messages[idx].activities.append(act)
                detail.messages[idx].totalActivities = max(detail.messages[idx].totalActivities ?? 0, detail.messages[idx].activities.count)
            }
        case "activity-update":
            if let idx = detail.messages.lastIndex(where: { $0.role == "assistant" && $0.runId == runId }) {
                if let raw = event["activity"] ?? event["item"],
                   let act: ActivityItem = decodeObject(raw),
                   let aIdx = detail.messages[idx].activities.firstIndex(where: { $0.id == act.id }) {
                    detail.messages[idx].activities[aIdx] = act
                } else if let actId = event["id"] as? String,
                          let aIdx = detail.messages[idx].activities.firstIndex(where: { $0.id == actId }) {
                    if let statusStr = event["status"] as? String {
                        detail.messages[idx].activities[aIdx].status = statusStr
                    }
                    if let detailStr = event["detail"] as? String {
                        detail.messages[idx].activities[aIdx].detail = detailStr
                    }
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
            detail.running = false
            if detail.activeRunId == runId {
                detail.activeRunId = nil
            }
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
            approvalMode: "reviewer",
            workspaces: [
                WorkspaceInfo(path: "/Users/demo/工作区-季度报告", name: "季度报告", pinned: true, sessionCount: 1),
                WorkspaceInfo(path: "/Users/demo/工作区-safety平台", name: "safety 平台文档", pinned: true, sessionCount: 1),
            ],
            activeSessionId: "demo-s1",
            runningSessionIds: ["demo-s1"]
        )
        let now = ISO8601DateFormatter().string(from: Date())
        let msg1 = ChatMessageItem(role: "user", text: "整理本周安全巡检的隐患台账，并导出汇总表。", createdAt: now)
        let msg2 = ChatMessageItem(
            role: "assistant",
            text: "已完成 12 份巡检记录的读取和去重，共归档 **18 项隐患**（其中重大隐患 2 项、一般隐患 16 项）。\n\n已生成：\n- `本周隐患汇总表.xlsx`\n- `整改建议摘要.md`\n\n下一步需要向企业联络群发送提醒，请确认下方审批。",
            createdAt: now,
            runId: "demo-r1",
            reasoning: "先按企业名称与日期去重，再依据风险等级分类统计，最后生成 Excel 和 Markdown 摘要。",
            activities: [
                ActivityItem(id: "a1", kind: "list_files", title: "扫描巡检目录（12 份记录）", detail: "找到 12 个 docx/xlsx 文件", status: "success"),
                ActivityItem(id: "a2", kind: "export_excel_workbook", title: "导出 本周隐患汇总表.xlsx", detail: "共 3 个工作表", status: "success"),
                ActivityItem(id: "a3", kind: "write_file", title: "写入 整改建议摘要.md", detail: "1,420 字", status: "success"),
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
        let reply = "【演示回复】已收到你的指令：「\(prompt)」。\n\n配对桌面版 DYWorker 后，这里会实时流式同步电脑上的执行步骤、审批请求与生成的文件。"
        var current = ""
        for ch in reply {
            current.append(ch)
            if var detail = sessionDetails[sessionId],
               let idx = detail.messages.lastIndex(where: { $0.runId == runId && $0.role == "assistant" }) {
                detail.messages[idx].text = current
                sessionDetails[sessionId] = detail
            }
            try? await Task.sleep(for: .milliseconds(18))
        }
        if var detail = sessionDetails[sessionId] {
            detail.running = false
            sessionDetails[sessionId] = detail
        }
        if let idx = sessions.firstIndex(where: { $0.id == sessionId }) {
            sessions[idx].running = false
            sessions[idx].preview = reply
        }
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
            WorkspaceFileEntry(name: "safety-nginx-relay.conf", path: "safety-nginx-relay.conf", isDirectory: false, size: 860, updatedAt: now),
        ]
    }

    private func demoFileContent(filePath: String) -> RemoteFilePayload {
        if filePath.hasSuffix(".conf") {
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
        # 整改建议摘要（演示文件）

        - **巡检总数**：12 份记录
        - **发现隐患**：18 项（重大 2 项、一般 16 项）
        - **建议动作**：优先闭环 2 项重大隐患，于周五 17:00 前复核。

        > 连接真实桌面版 DYWorker 后，这里可以直接预览电脑工作区里的 Word、Excel、PDF、图片和代码文件。
        """
        return RemoteFilePayload(path: filePath, name: filePath, mimeType: "text/markdown", isBinary: false, contentText: text, dataBase64: nil, size: Int64(text.utf8.count))
    }
}
