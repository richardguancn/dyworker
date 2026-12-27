import SwiftUI

struct PairingSheetView: View {
    private static let lastRelayUrlKey = "dyworker.lastRelayUrl.v1"

    private static var configuredDefaultRelayUrl: String {
        let raw = (Bundle.main.object(forInfoDictionaryKey: "DYWorkerDefaultRelayURL") as? String) ?? ""
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "" }
        let lower = trimmed.lowercased()
        if lower.contains("your-relay-host") || lower.contains("your_relay_token") || lower.contains("?token=") || lower.contains("&token=") {
            return ""
        }
        return trimmed
    }

    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    @State private var iamIssuer = ""
    @State private var iamClientId = ""
    @State private var iamRelayUrl = ""
    @State private var isIamBusy = false
    @State private var isRefreshingHosts = false
    @State private var iamError = ""
    @State private var showManualPairing = false

    @State private var relayUrl: String
    @State private var showCustomRelayField: Bool
    @State private var pairCode = ""
    @State private var isPairing = false
    @State private var errorMessage = ""
    @State private var showScanner = false

    init() {
        let preset = Self.configuredDefaultRelayUrl
        let saved = UserDefaults.standard.string(forKey: Self.lastRelayUrlKey)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !preset.isEmpty {
            _relayUrl = State(initialValue: preset)
            _showCustomRelayField = State(initialValue: false)
        } else if !saved.isEmpty {
            _relayUrl = State(initialValue: saved)
            _showCustomRelayField = State(initialValue: true)
        } else {
            #if targetEnvironment(simulator)
            _relayUrl = State(initialValue: "ws://127.0.0.1:4320/api/v1/dyworker/relay")
            #else
            _relayUrl = State(initialValue: "")
            #endif
            _showCustomRelayField = State(initialValue: true)
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 12) {
                        Image(systemName: store.isDemoMode ? "sparkles" : (store.status.isOnline ? "checkmark.shield.fill" : "wifi.exclamationmark"))
                            .font(.title2)
                            .foregroundStyle(store.isDemoMode ? .blue : (store.status.isOnline ? .green : .orange))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(store.isDemoMode ? "当前为本地演示模式" : store.status.label)
                                .font(.headline)
                            Text("IAM OIDC + X25519/AES-256-GCM 端到端加密")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        if !store.isDemoMode && !store.status.isOnline && store.activeHost != nil {
                            Button("重连") { store.reconnect() }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                        }
                    }
                    .padding(.vertical, 4)

                    if !store.pendingApprovalMessage.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(store.pendingApprovalMessage)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.orange)
                            if let fp = store.pendingDeviceFingerprint, !fp.isEmpty {
                                Text("请与电脑端核对设备指纹：\(fp)")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .padding(.vertical, 4)
                    }

                    if store.needsScopeUpgrade {
                        Text("此设备为旧版本配对，请在电脑端「设置 → App 远程连接」补选允许访问的工作区。")
                            .font(.caption)
                            .foregroundStyle(.orange)
                    }

                    VStack(alignment: .leading, spacing: 2) {
                        Text("设备状态：\(store.securityManager.trustLevel.displayLabel)")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Text(store.securityManager.trustLevel.boundaryNote)
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                    }
                }

                // MARK: - 方案 C：IAM 统一账号登录 + 同账号在线电脑自动发现
                Section {
                    if store.iamAuth.loggedIn {
                        HStack {
                            Image(systemName: "person.crop.circle.badge.checkmark")
                                .font(.title2)
                                .foregroundStyle(.green)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(store.iamAuth.userName.isEmpty ? store.iamAuth.userSub : store.iamAuth.userName)
                                    .font(.body.weight(.semibold))
                                Text(store.iamAuth.issuer)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            Button("退出", role: .destructive) {
                                Task { await store.logoutIam() }
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }

                        if !iamError.isEmpty {
                            Text(iamError)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }

                        if store.accountHosts.isEmpty {
                            HStack {
                                if isRefreshingHosts {
                                    ProgressView()
                                        .controlSize(.small)
                                    Text("正在查询在线电脑…")
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                } else {
                                    Text("当前账号下暂无在线电脑")
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button(iamError.isEmpty ? "刷新" : "重试") {
                                    Task { await refreshHosts() }
                                }
                                .font(.caption)
                                .disabled(isRefreshingHosts)
                            }
                        } else {
                            ForEach(store.accountHosts) { host in
                                Button {
                                    Task { await connectHost(host) }
                                } label: {
                                    HStack {
                                        Image(systemName: host.platform == "darwin" ? "laptopcomputer" : "desktopcomputer")
                                            .foregroundStyle(.blue)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(displayAccountHostName(host))
                                                .font(.body.weight(.medium))
                                                .foregroundStyle(.primary)
                                            Text("在线 · 点击直接建立端到端加密连接")
                                                .font(.caption2)
                                                .foregroundStyle(.green)
                                        }
                                        Spacer()
                                        if !store.isDemoMode && store.activeHostId == host.hostId {
                                            Image(systemName: "checkmark.circle.fill")
                                                .foregroundStyle(.blue)
                                        } else {
                                            Image(systemName: "chevron.right")
                                                .font(.caption)
                                                .foregroundStyle(.tertiary)
                                        }
                                    }
                                }
                                .disabled(isIamBusy)
                            }
                        }
                    } else {
                        TextField("IAM 服务地址（如 https://你的平台域名）", text: $iamIssuer)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .font(.subheadline.monospaced())

                        TextField("Client ID（可填手机端或桌面端）", text: $iamClientId)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(.subheadline.monospaced())

                        TextField("中继地址（留空自动按 IAM 域名推导）", text: $iamRelayUrl)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .font(.subheadline.monospaced())

                        if !iamError.isEmpty {
                            Text(iamError)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }

                        Button {
                            Task { await performIamLogin() }
                        } label: {
                            HStack {
                                Spacer()
                                if isIamBusy { ProgressView().padding(.trailing, 6) }
                                Label(isIamBusy ? "正在打开授权页…" : "登录统一账号", systemImage: "person.badge.key.fill")
                                    .fontWeight(.semibold)
                                Spacer()
                            }
                            .padding(.vertical, 4)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(isIamBusy || iamIssuer.trimmingCharacters(in: .whitespaces).isEmpty || iamClientId.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                } header: {
                    Text("统一账号登录（推荐 · 免令牌）")
                } footer: {
                    Text("桌面端与手机登录同一账号后自动发现名下在线电脑，凭证通过请求头校验，不出现在 URL 或二维码中。")
                }

                // MARK: - 备用方式：扫码或 6 位配对码
                Section {
                    DisclosureGroup("使用二维码 / 6 位配对码（备用）", isExpanded: $showManualPairing) {
                        Button {
                            showScanner = true
                        } label: {
                            Label("扫描桌面端二维码配对", systemImage: "qrcode.viewfinder")
                        }

                        if !Self.configuredDefaultRelayUrl.isEmpty && !showCustomRelayField {
                            HStack {
                                Label("使用预置中继", systemImage: "checkmark.circle.fill")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Button("自定义地址") { showCustomRelayField = true }
                                    .font(.caption)
                            }
                        } else {
                            TextField("ws://电脑IP:4320/api/v1/dyworker/relay 或 wss://域名/...", text: $relayUrl)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                                .font(.subheadline.monospaced())
                        }

                        TextField("输入 6 位配对码", text: $pairCode)
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .font(.title3.monospaced().bold())
                            .onChange(of: pairCode) { _, newVal in
                                let filtered = String(newVal.uppercased().prefix(6))
                                if filtered != newVal { pairCode = filtered }
                            }

                        if !errorMessage.isEmpty {
                            Text(errorMessage)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }

                        Button {
                            Task { await performPair() }
                        } label: {
                            HStack {
                                Spacer()
                                if isPairing { ProgressView().padding(.trailing, 6) }
                                Text(isPairing ? "正在建立加密通道…" : "使用配对码连接")
                                Spacer()
                            }
                        }
                        .disabled(isPairing || pairCode.count != 6 || relayUrl.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }

                if !store.pairedHosts.isEmpty {
                    Section("历史已连接主机") {
                        ForEach(store.pairedHosts) { host in
                            Button {
                                store.selectHost(host)
                                dismiss()
                            } label: {
                                HStack {
                                    Image(systemName: host.platform == "darwin" ? "laptopcomputer" : "desktopcomputer")
                                        .foregroundStyle(.primary)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(displayPairedHostName(host))
                                            .font(.body.weight(.medium))
                                            .foregroundStyle(.primary)
                                        Text(host.relayUrl)
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                    if !store.isDemoMode && store.activeHostId == host.hostId {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(.blue)
                                    }
                                }
                            }
                            .swipeActions(edge: .trailing) {
                                Button("移除", role: .destructive) {
                                    store.removeHost(host)
                                }
                            }
                        }
                    }
                }

                Section {
                    Button {
                        store.enterDemoMode()
                        dismiss()
                    } label: {
                        Label("切换到本地演示模式（离线预览）", systemImage: "sparkles")
                    }
                }
            }
            .navigationTitle("连接与主机")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
            }
            .onAppear {
                if iamIssuer.isEmpty { iamIssuer = store.iamAuth.issuer }
                if iamClientId.isEmpty { iamClientId = store.iamAuth.clientId }
                if iamRelayUrl.isEmpty { iamRelayUrl = store.iamAuth.relayUrl }
                if store.iamAuth.loggedIn {
                    Task { await refreshHosts() }
                }
            }
            .sheet(isPresented: $showScanner) {
                NavigationStack {
                    QRScannerView { raw in
                        handleScannedPayload(raw)
                    }
                    .navigationTitle("扫描配对二维码")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("取消") { showScanner = false }
                        }
                    }
                }
            }
        }
    }

    private func shortTag(fingerprint: String?, hostId: String) -> String {
        if let fp = fingerprint?.trimmingCharacters(in: .whitespacesAndNewlines), !fp.isEmpty {
            return String(fp.suffix(4))
        }
        return String(hostId.prefix(4))
    }

    private func displayAccountHostName(_ host: AccountHostSummary) -> String {
        let duplicate = store.accountHosts.filter { $0.hostName == host.hostName }.count > 1
        guard duplicate else { return host.hostName }
        return "\(host.hostName) · \(shortTag(fingerprint: host.hostFingerprint, hostId: host.hostId))"
    }

    private func displayPairedHostName(_ host: PairedHost) -> String {
        let duplicate = store.pairedHosts.filter { $0.hostName == host.hostName }.count > 1
        guard duplicate else { return host.hostName }
        return "\(host.hostName) · \(shortTag(fingerprint: host.hostFingerprint, hostId: host.hostId))"
    }

    private func refreshHosts() async {
        isRefreshingHosts = true
        iamError = ""
        defer { isRefreshingHosts = false }
        do {
            try await store.refreshAccountHosts()
        } catch {
            iamError = error.localizedDescription
        }
    }

    private func performIamLogin() async {
        isIamBusy = true
        iamError = ""
        defer { isIamBusy = false }
        do {
            try await store.loginIam(issuer: iamIssuer, clientId: iamClientId, relayUrl: iamRelayUrl)
        } catch {
            iamError = error.localizedDescription
        }
    }

    private func connectHost(_ host: AccountHostSummary) async {
        if !store.isDemoMode && store.activeHostId == host.hostId && store.status.isOnline {
            dismiss()
            return
        }
        isIamBusy = true
        iamError = ""
        defer { isIamBusy = false }
        do {
            try await store.connectAccountHost(host)
            dismiss()
        } catch {
            iamError = error.localizedDescription
        }
    }

    private func handleScannedPayload(_ raw: String) {
        guard let data = raw.data(using: .utf8),
              let payload = try? JSONDecoder().decode(QRPairPayload.self, from: data)
        else {
            errorMessage = "未识别为 DYWorker 配对二维码"
            return
        }
        relayUrl = payload.relayUrl
        pairCode = payload.code.uppercased()
        showManualPairing = true
        Task { await performPair() }
    }

    private func performPair() async {
        isPairing = true
        errorMessage = ""
        defer { isPairing = false }
        do {
            try await store.pair(relayUrl: relayUrl, code: pairCode)
            let trimmed = relayUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                UserDefaults.standard.set(trimmed, forKey: Self.lastRelayUrlKey)
            }
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
