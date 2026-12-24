import SwiftUI

struct PairingSheetView: View {
    private static let lastRelayUrlKey = "dyworker.lastRelayUrl.v1"

    private static var configuredDefaultRelayUrl: String {
        let raw = (Bundle.main.object(forInfoDictionaryKey: "DYWorkerDefaultRelayURL") as? String) ?? ""
        return raw.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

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
                            Text("X25519 + AES-256-GCM 端到端加密")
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
                }

                Section {
                    Button {
                        showScanner = true
                    } label: {
                        HStack {
                            Spacer()
                            Label("扫描桌面端二维码配对（推荐）", systemImage: "qrcode.viewfinder")
                                .fontWeight(.semibold)
                            Spacer()
                        }
                        .padding(.vertical, 4)
                    }
                    .buttonStyle(.borderedProminent)
                    .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16))

                    if !Self.configuredDefaultRelayUrl.isEmpty && !showCustomRelayField {
                        HStack {
                            Label("使用官方默认中继", systemImage: "checkmark.circle.fill")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button("自定义中继地址") {
                                showCustomRelayField = true
                            }
                            .font(.caption)
                        }
                    } else {
                        TextField("ws://电脑IP:4320/api/v1/dyworker/relay 或 wss://域名/...", text: $relayUrl)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .font(.subheadline.monospaced())
                    }

                    TextField("或手动输入 6 位配对码", text: $pairCode)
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
                            if isPairing {
                                ProgressView()
                                    .padding(.trailing, 6)
                            }
                            Text(isPairing ? "正在建立加密通道…" : "使用配对码连接")
                                .fontWeight(.medium)
                            Spacer()
                        }
                    }
                    .disabled(isPairing || pairCode.count != 6 || relayUrl.trimmingCharacters(in: .whitespaces).isEmpty)
                } header: {
                    Text("配对桌面版 DYWorker")
                } footer: {
                    Text("在电脑端 DYWorker「设置 → 消息连接 → iOS 远程连接」生成二维码或 6 位配对码。")
                }

                if !store.pairedHosts.isEmpty {
                    Section("已配对主机") {
                        ForEach(store.pairedHosts) { host in
                            Button {
                                store.selectHost(host)
                                dismiss()
                            } label: {
                                HStack {
                                    Image(systemName: host.platform == "darwin" ? "laptopcomputer" : "desktopcomputer")
                                        .foregroundStyle(.primary)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(host.hostName)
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

    private func handleScannedPayload(_ raw: String) {
        guard let data = raw.data(using: .utf8),
              let payload = try? JSONDecoder().decode(QRPairPayload.self, from: data)
        else {
            errorMessage = "未识别为 DYWorker 配对二维码"
            return
        }
        relayUrl = payload.relayUrl
        pairCode = payload.code.uppercased()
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
