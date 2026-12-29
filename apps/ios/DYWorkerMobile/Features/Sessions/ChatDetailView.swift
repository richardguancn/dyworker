import AVFoundation
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct ChatDetailView: View {
    @Environment(AppStore.self) private var store
    let sessionId: String

    @State private var isLoading = false
    @State private var modelChoice: ModelCatalog.Choice?
    @State private var voice = VoiceInput()
    @State private var didInitialScroll = false
    @State private var inspectedProcessMessage: ChatMessageItem?
    @State private var previewImageContext: ImagePreviewContext?
    @State private var previewFileSource: FilePreviewSource?

    private var detail: SessionDetail? {
        store.sessionDetails[sessionId]
    }

    private var workspaceName: String {
        guard let ws = detail?.workspacePath, !ws.isEmpty else { return "" }
        return URL(fileURLWithPath: ws).lastPathComponent
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 18) {
                        if let detail {
                            if detail.isMixedSession == true {
                                HStack(spacing: 10) {
                                    Image(systemName: "shield.lefthalf.filled")
                                        .foregroundStyle(.orange)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("混合会话（已按策略隐藏受限内容）")
                                            .font(.caption.weight(.semibold))
                                        Text("可基于当前可见部分另开安全新会话。")
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Button("新建安全会话") {
                                        Task {
                                            _ = await store.forkSafeSession(sessionId: sessionId)
                                        }
                                    }
                                    .font(.caption2.weight(.semibold))
                                    .buttonStyle(.bordered)
                                }
                                .padding(10)
                                .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
                            }

                            if detail.messages.isEmpty {
                                ContentUnavailableView(
                                    "开始这个任务",
                                    systemImage: "paperplane",
                                    description: Text("在下方输入指令，电脑端 DYWorker 会立即同步执行。")
                                )
                                .padding(.top, 64)
                            }

                            ForEach(detail.messages) { msg in
                                let isStreaming = detail.running && msg.id == detail.messages.last?.id && msg.role == "assistant"
                                MessageRowView(
                                    sessionId: sessionId,
                                    message: msg,
                                    isStreaming: isStreaming,
                                    hasWorkspace: !detail.workspacePath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                                    allowCopy: store.allowCopyContent,
                                    onInspectProcess: { inspectedProcessMessage = $0 },
                                    onPreviewImage: { message, attachment, initialImage in
                                        previewImageContext = ImagePreviewContext(
                                            sessionId: sessionId,
                                            messageId: message.id,
                                            attachment: attachment,
                                            initialImage: initialImage
                                        )
                                    },
                                    onPreviewFileAttachment: { message, attachment in
                                        previewFileSource = .sessionAttachment(
                                            sessionId: sessionId,
                                            messageId: message.id,
                                            attachment: attachment
                                        )
                                    },
                                    onPreviewChangedFile: { change in
                                        let ws = detail.workspacePath.trimmingCharacters(in: .whitespacesAndNewlines)
                                        guard !ws.isEmpty else { return }
                                        let name = URL(fileURLWithPath: change.path).lastPathComponent
                                        previewFileSource = .workspaceFile(
                                            workspacePath: ws,
                                            filePath: change.path,
                                            displayName: name
                                        )
                                    }
                                )
                                .equatable()
                                .id(msg.id)
                            }

                            ForEach(detail.pendingApprovals) { action in
                                let subState = store.approvalSubmissionStates[action.id] ?? .idle
                                InlineApprovalCard(
                                    action: action,
                                    submissionState: subState,
                                    onDecision: { approved in
                                        Task {
                                            await store.resolveApproval(sessionId: sessionId, actionId: action.id, approved: approved)
                                        }
                                    },
                                    onVerify: {
                                        Task {
                                            await store.verifyApprovalResult(sessionId: sessionId, actionId: action.id)
                                        }
                                    }
                                )
                            }

                            ForEach(detail.pendingQuestions) { req in
                                InlineQuestionCard(question: req) { answer in
                                    Task {
                                        await store.resolveQuestion(sessionId: sessionId, requestId: req.id, answer: answer)
                                    }
                                }
                            }

                            if detail.running {
                                HStack(spacing: 8) {
                                    DYWorkerLoadingIcon(size: 22)
                                    Text("电脑端正在执行任务…")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                                .background(Color(.secondarySystemGroupedBackground), in: Capsule())
                                .id("running-indicator")
                            }

                            Color.clear
                                .frame(height: 1)
                                .id("bottom-anchor")
                        } else if isLoading {
                            DYWorkerLoadingState("正在同步会话…")
                                .frame(maxWidth: .infinity)
                                .padding(.top, 64)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 14)
                    .padding(.bottom, 16)
                }
                .scrollDismissesKeyboard(.interactively)
                .background(Color(.systemBackground))
                .onChange(of: detail?.messages.last?.id) { oldId, newId in
                    guard newId != nil, oldId != newId else { return }
                    if !didInitialScroll { didInitialScroll = true }
                    DispatchQueue.main.async {
                        proxy.scrollTo("bottom-anchor", anchor: .bottom)
                    }
                }
                .onChange(of: detail?.messages.last?.effectiveActivityCount) { _, _ in
                    if detail?.running == true { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
                }
                .onChange(of: detail?.messages.last?.text) { _, _ in
                    guard detail?.running == true else { return }
                    proxy.scrollTo("bottom-anchor", anchor: .bottom)
                }
                .onAppear {
                    if let d = detail, !d.messages.isEmpty {
                        didInitialScroll = true
                        DispatchQueue.main.async {
                            proxy.scrollTo("bottom-anchor", anchor: .bottom)
                        }
                    }
                }
            }

            Divider()
            ComposerBarView(
                modelChoice: $modelChoice,
                voice: voice,
                isRunning: detail?.running == true,
                onSend: { prompt, attachments, choice in
                    await store.sendPrompt(sessionId: sessionId, prompt: prompt, attachments: attachments, modelChoice: choice)
                },
                onCancel: {
                    Task {
                        await store.cancelAgent(sessionId: sessionId)
                    }
                }
            )
            .id(sessionId)
        }
        .toolbar(.hidden, for: .tabBar)
        .navigationTitle(detail?.title ?? "任务详情")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(detail?.title ?? "任务详情")
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                    if !workspaceName.isEmpty {
                        Text(workspaceName)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
            }
            if let catalog = detail?.modelCatalog ?? (store.isDemoMode ? .demo : nil) {
                ToolbarItem(placement: .topBarTrailing) {
                    ModelControls(sessionId: sessionId, catalog: catalog, choice: $modelChoice)
                        .disabled(detail?.running == true || voice.active)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    store.showPairingSheet = true
                } label: {
                    Circle()
                        .fill(statusDotColor)
                        .frame(width: 9, height: 9)
                        .padding(6)
                }
                .accessibilityLabel("连接状态")
            }
        }
        .sheet(item: $inspectedProcessMessage) { msg in
            ProcessStepsSheet(sessionId: sessionId, reference: msg)
                .environment(store)
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        .fullScreenCover(item: $previewImageContext) { ctx in
            FullScreenImagePreviewView(context: ctx)
                .environment(store)
        }
        .sheet(item: $previewFileSource) { source in
            FilePreviewSheet(source: source)
                .environment(store)
        }
        .onChange(of: sessionId) { _, _ in
            modelChoice = nil
            voice.reset()
        }
        .task(id: sessionId) {
            isLoading = true
            _ = await store.fetchSessionDetail(sessionId)
            isLoading = false
        }
    }

    private var statusDotColor: Color {
        switch store.status {
        case .connected: return .green
        case .connecting, .waitingForHost, .pendingApproval: return .orange
        case .demo: return .blue
        case .disconnected, .error: return .red
        }
    }
}

private enum ComposerAttachmentLimits {
    static let maxCount = 5
    static let maxSingleFileBytes = 6 * 1024 * 1024
    static let maxTotalBytes = 8 * 1024 * 1024
    static let imageMaxEdge: CGFloat = 2048
    static let imageTargetBytes = 1_200_000
    static let thumbnailMaxEdge: CGFloat = 160

    static func formatBytes(_ bytes: Int) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        if bytes < 1024 * 1024 {
            return String(format: "%.1f KB", Double(bytes) / 1024.0)
        }
        return String(format: "%.1f MB", Double(bytes) / 1024.0 / 1024.0)
    }

    static func mimeTypeForExtension(_ ext: String) -> String {
        let lower = ext.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let utType = UTType(filenameExtension: lower), let mime = utType.preferredMIMEType, !mime.isEmpty {
            return mime
        }
        switch lower {
        case "md", "markdown": return "text/markdown"
        case "txt", "log": return "text/plain"
        case "json": return "application/json"
        case "csv": return "text/csv"
        case "pdf": return "application/pdf"
        case "doc": return "application/msword"
        case "docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        case "xls": return "application/vnd.ms-excel"
        case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        case "ppt": return "application/vnd.ms-powerpoint"
        case "pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        case "rtf": return "application/rtf"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "gif": return "image/gif"
        default: return "application/octet-stream"
        }
    }

    static func normalizedJPEGFileName(from preferredName: String, fallbackIndex: Int) -> String {
        let trimmed = preferredName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return "photo-\(fallbackIndex).jpg"
        }
        let stem = (trimmed as NSString).deletingPathExtension
        let safeStem = stem.isEmpty ? "photo-\(fallbackIndex)" : stem
        return "\(safeStem).jpg"
    }

    private static func renderResized(_ image: UIImage, maxEdge: CGFloat) -> UIImage {
        let rawSize = image.size
        guard rawSize.width > 0, rawSize.height > 0 else { return image }
        let longest = max(rawSize.width, rawSize.height)
        let targetSize: CGSize
        if longest > maxEdge {
            let ratio = maxEdge / longest
            targetSize = CGSize(
                width: max(1, (rawSize.width * ratio).rounded()),
                height: max(1, (rawSize.height * ratio).rounded())
            )
        } else {
            targetSize = CGSize(width: rawSize.width.rounded(), height: rawSize.height.rounded())
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1.0
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: targetSize, format: format)
        return renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: targetSize))
        }
    }

    static func normalizeImageToJPEG(
        _ image: UIImage,
        preferredName: String,
        fallbackIndex: Int = 1
    ) -> PendingComposerAttachment? {
        let base = renderResized(image, maxEdge: imageMaxEdge)
        let stages: [(edge: CGFloat?, quality: CGFloat)] = [
            (nil, 0.82),
            (nil, 0.70),
            (1600, 0.68),
            (1280, 0.60),
        ]
        var bestData: Data?
        for stage in stages {
            let candidateImage: UIImage
            if let edge = stage.edge, max(base.size.width, base.size.height) > edge {
                candidateImage = renderResized(base, maxEdge: edge)
            } else {
                candidateImage = base
            }
            guard let data = candidateImage.jpegData(compressionQuality: stage.quality) else { continue }
            if bestData == nil || data.count < bestData!.count {
                bestData = data
            }
            if data.count <= imageTargetBytes {
                bestData = data
                break
            }
        }
        guard let finalData = bestData, !finalData.isEmpty else { return nil }
        let thumb = renderResized(base, maxEdge: thumbnailMaxEdge)
        return PendingComposerAttachment(
            name: normalizedJPEGFileName(from: preferredName, fallbackIndex: fallbackIndex),
            mimeType: "image/jpeg",
            data: finalData,
            isImage: true,
            thumbnail: thumb
        )
    }

    static func normalizeImageDataToJPEG(
        _ rawData: Data,
        preferredName: String,
        fallbackIndex: Int = 1
    ) -> PendingComposerAttachment? {
        guard let image = UIImage(data: rawData) else { return nil }
        return normalizeImageToJPEG(image, preferredName: preferredName, fallbackIndex: fallbackIndex)
    }
}

private struct PendingComposerAttachment: Identifiable {
    let id = UUID()
    let name: String
    let mimeType: String
    let data: Data
    let isImage: Bool
    let thumbnail: UIImage?

    var formattedSize: String {
        ComposerAttachmentLimits.formatBytes(data.count)
    }
}

private struct CameraPickerView: UIViewControllerRepresentable {
    let onCapture: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeCoordinator() -> Coordinator {
        Coordinator(onCapture: onCapture, dismiss: dismiss)
    }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.allowsEditing = false
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let onCapture: (UIImage) -> Void
        let dismiss: DismissAction

        init(onCapture: @escaping (UIImage) -> Void, dismiss: DismissAction) {
            self.onCapture = onCapture
            self.dismiss = dismiss
        }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            if let image = info[.originalImage] as? UIImage {
                onCapture(image)
            }
            dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            dismiss()
        }
    }
}

/// 独立输入栏组件：隔离 inputText / 附件选择与压缩状态，
/// 避免打字和选图触发上方 ScrollView / LazyVStack 重绘。
private struct ComposerBarView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Binding var modelChoice: ModelCatalog.Choice?
    let voice: VoiceInput
    @State private var holdTask: Task<Void, Never>?
    @State private var holding = false
    @State private var slideToCancel = false
    let isRunning: Bool
    let onSend: (String, [UploadAttachment], ModelCatalog.Choice?) async -> Bool
    let onCancel: () -> Void

    @State private var inputText = ""
    @State private var pendingAttachments: [PendingComposerAttachment] = []
    @State private var selectedPhotoItems: [PhotosPickerItem] = []
    @State private var showPhotoPicker = false
    @State private var showCamera = false
    @State private var showFileImporter = false
    @State private var isProcessingAttachments = false
    @State private var localAlertMessage: String?
    @State private var showSettingsAction = false
    @State private var photoSequence = 1

    private var totalAttachmentBytes: Int {
        pendingAttachments.reduce(0) { $0 + $1.data.count }
    }

    private var remainingSlots: Int {
        max(0, ComposerAttachmentLimits.maxCount - pendingAttachments.count)
    }

    private var canSend: Bool {
        let hasText = !inputText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return (hasText || !pendingAttachments.isEmpty) && !isProcessingAttachments && !isRunning && !voice.active
    }

    var body: some View {
        VStack(spacing: 8) {
            if voice.phase == .recording {
                Label(slideToCancel ? "松开取消" : (holding ? "松开转文字 · 上滑取消" : "正在听 · 轻点停止转文字"),
                      systemImage: slideToCancel ? "xmark.circle.fill" : "waveform")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(slideToCancel ? Color.red : Color.secondary)
                    .padding(.top, 8)
            }
            if !pendingAttachments.isEmpty || isProcessingAttachments {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        if isProcessingAttachments {
                            ProgressView()
                                .controlSize(.small)
                            Text("正在处理附件…")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        } else {
                            Text("已附加 \(pendingAttachments.count) 个附件（\(ComposerAttachmentLimits.formatBytes(totalAttachmentBytes))）")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            if isRunning {
                                Text("· 等待当前任务完成后可发送")
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                            }
                        }
                        Spacer()
                        if !pendingAttachments.isEmpty {
                            Button("清空") {
                                pendingAttachments.removeAll()
                            }
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                        }
                    }

                    if !pendingAttachments.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 10) {
                                ForEach(pendingAttachments) { item in
                                    attachmentCard(for: item)
                                }
                            }
                            .padding(.top, 4)
                            .padding(.trailing, 4)
                        }
                    }
                }
                .padding(.horizontal, 14)
                .padding(.top, 8)
            }

            HStack(alignment: .bottom, spacing: 10) {
                Menu {
                    Button {
                        openCameraWithPermission()
                    } label: {
                        Label("拍照", systemImage: "camera")
                    }
                    Button {
                        if remainingSlots == 0 {
                            showAlert("单次最多附加 \(ComposerAttachmentLimits.maxCount) 个附件，请先移除后再添加。")
                        } else {
                            showPhotoPicker = true
                        }
                    } label: {
                        Label("从相册选择", systemImage: "photo.on.rectangle")
                    }
                    Button {
                        if remainingSlots == 0 {
                            showAlert("单次最多附加 \(ComposerAttachmentLimits.maxCount) 个附件，请先移除后再添加。")
                        } else {
                            showFileImporter = true
                        }
                    } label: {
                        Label("选择文件", systemImage: "doc")
                    }
                } label: {
                    Image(systemName: "plus.circle.fill")
                        .font(.system(size: 28))
                        .foregroundStyle(isProcessingAttachments ? Color(.systemGray4) : .secondary)
                        .frame(width: 34, height: 36)
                }
                .disabled(isProcessingAttachments || voice.active)
                .accessibilityLabel("添加附件")

                TextField(voice.active ? "正在听…" : "给电脑端发送指令…",
                          text: voice.active ? .constant(inputText + voice.transcript) : $inputText, axis: .vertical)
                    .disabled(voice.active)
                    .lineLimit(1...5)
                    .padding(.horizontal, 13)
                    .padding(.vertical, 9)
                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 20, style: .continuous))

                microphone

                if voice.active {
                    Button { voice.reset() } label: {
                        Image(systemName: "xmark.circle").font(.title2).frame(width: 32, height: 36)
                    }
                    .accessibilityLabel("取消语音输入")
                } else if isRunning {
                    Button(action: onCancel) {
                        Image(systemName: "stop.circle.fill")
                            .font(.system(size: 32))
                            .foregroundStyle(.red)
                    }
                    .accessibilityLabel("停止任务")
                } else {
                    Button(action: send) {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 32))
                            .foregroundStyle(canSend ? Color.accentColor : Color(.systemGray4))
                    }
                    .disabled(!canSend)
                    .accessibilityLabel("发送")
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, voice.phase == .recording ? 0 : 10)
            .padding(.bottom, 10)
        }
        .background(.bar)
        .sensoryFeedback(.selection, trigger: slideToCancel)
        .sensoryFeedback(.impact(weight: .light), trigger: holding) { _, active in active }
        .onDisappear { clearHold(); voice.reset() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background || (phase == .inactive && voice.phase == .recording) {
                if !slideToCancel { inputText += voice.transcript }
                clearHold()
                voice.reset()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in
            if voice.phase == .recording { voice.finish(onResult: appendSpeech) }
        }
        .photosPicker(
            isPresented: $showPhotoPicker,
            selection: $selectedPhotoItems,
            maxSelectionCount: max(1, remainingSlots),
            matching: .images
        )
        .fullScreenCover(isPresented: $showCamera) {
            CameraPickerView { image in
                handleCapturedImage(image)
            }
            .ignoresSafeArea()
        }
        .fileImporter(
            isPresented: $showFileImporter,
            allowedContentTypes: [.item],
            allowsMultipleSelection: true
        ) { result in
            handleImportedFiles(result)
        }
        .onChange(of: selectedPhotoItems) { _, newItems in
            guard !newItems.isEmpty else { return }
            let items = newItems
            selectedPhotoItems = []
            handleSelectedPhotos(items)
        }
        .alert("提示", isPresented: Binding(
            get: { localAlertMessage != nil },
            set: {
                if !$0 {
                    localAlertMessage = nil
                    showSettingsAction = false
                }
            }
        )) {
            if showSettingsAction {
                Button("前往设置") {
                    localAlertMessage = nil
                    showSettingsAction = false
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                }
            }
            Button("好", role: .cancel) {
                localAlertMessage = nil
                showSettingsAction = false
            }
        } message: {
            Text(localAlertMessage ?? "")
        }
    }

    @ViewBuilder
    private func attachmentCard(for item: PendingComposerAttachment) -> some View {
        ZStack(alignment: .topTrailing) {
            if item.isImage, let thumb = item.thumbnail {
                Image(uiImage: thumb)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 58, height: 58)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(Color(.separator).opacity(0.3), lineWidth: 0.5)
                    )
            } else {
                HStack(spacing: 8) {
                    Image(systemName: fileIconName(for: item.name))
                        .font(.title3)
                        .foregroundStyle(Color.accentColor)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.name)
                            .font(.caption.weight(.medium))
                            .lineLimit(1)
                            .foregroundStyle(.primary)
                        Text(item.formattedSize)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 10)
                .frame(height: 58)
                .frame(maxWidth: 168, alignment: .leading)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(Color(.separator).opacity(0.3), lineWidth: 0.5)
                )
            }

            Button {
                pendingAttachments.removeAll { $0.id == item.id }
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 17))
                    .foregroundStyle(.white, Color.black.opacity(0.65))
            }
            .offset(x: 5, y: -5)
            .accessibilityLabel("移除 \(item.name)")
        }
    }

    private func fileIconName(for name: String) -> String {
        let ext = (name as NSString).pathExtension.lowercased()
        switch ext {
        case "pdf": return "doc.richtext.fill"
        case "xls", "xlsx", "xlsm", "csv": return "tablecells.fill"
        case "ppt", "pptx", "pptm": return "rectangle.on.rectangle.angled"
        case "doc", "docx", "docm", "rtf", "txt", "md", "markdown": return "doc.text.fill"
        case "zip", "tar", "gz", "rar", "7z": return "doc.zipper"
        default: return "doc.fill"
        }
    }

    private func showAlert(_ message: String, openSettings: Bool = false) {
        showSettingsAction = openSettings
        localAlertMessage = message
    }

    private func openCameraWithPermission() {
        guard remainingSlots > 0 else {
            showAlert("单次最多附加 \(ComposerAttachmentLimits.maxCount) 个附件，请先移除后再添加。")
            return
        }
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            showAlert("当前设备不支持拍照，请改用「从相册选择」或「选择文件」。")
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            showCamera = true
        case .notDetermined:
            Task { @MainActor in
                let granted = await AVCaptureDevice.requestAccess(for: .video)
                if granted {
                    showCamera = true
                } else {
                    showAlert("未获得相机权限，请在系统设置中开启后重试。", openSettings: true)
                }
            }
        case .denied, .restricted:
            showAlert("未获得相机权限，请在系统设置中允许 DYWorker 访问相机。", openSettings: true)
        @unknown default:
            showAlert("无法访问相机，请检查系统权限设置。")
        }
    }

    private func handleCapturedImage(_ image: UIImage) {
        guard remainingSlots > 0 else {
            showAlert("单次最多附加 \(ComposerAttachmentLimits.maxCount) 个附件。")
            return
        }
        let seq = photoSequence
        photoSequence += 1
        let currentTotal = totalAttachmentBytes
        isProcessingAttachments = true
        Task {
            let processed = await Task.detached(priority: .userInitiated) {
                ComposerAttachmentLimits.normalizeImageToJPEG(
                    image,
                    preferredName: "photo-\(seq).jpg",
                    fallbackIndex: seq
                )
            }.value
            isProcessingAttachments = false
            guard let item = processed else {
                showAlert("拍照图片处理失败，请重试。")
                return
            }
            if pendingAttachments.count >= ComposerAttachmentLimits.maxCount {
                showAlert("单次最多附加 \(ComposerAttachmentLimits.maxCount) 个附件。")
                return
            }
            if currentTotal + item.data.count > ComposerAttachmentLimits.maxTotalBytes {
                showAlert("附件总大小超过 8 MB 上限，请先移除部分附件后再添加。")
                return
            }
            pendingAttachments.append(item)
        }
    }

    private func handleSelectedPhotos(_ items: [PhotosPickerItem]) {
        let slots = remainingSlots
        guard slots > 0 else {
            showAlert("单次最多附加 \(ComposerAttachmentLimits.maxCount) 个附件。")
            return
        }
        var currentCount = pendingAttachments.count
        var currentTotal = totalAttachmentBytes
        var nextSeq = photoSequence
        photoSequence += items.count
        isProcessingAttachments = true
        Task {
            var added: [PendingComposerAttachment] = []
            var notes: [String] = []
            for pickerItem in items {
                if currentCount >= ComposerAttachmentLimits.maxCount {
                    notes.append("最多支持附加 \(ComposerAttachmentLimits.maxCount) 个附件，多余已跳过")
                    break
                }
                let seq = nextSeq
                nextSeq += 1
                do {
                    guard let rawData = try await pickerItem.loadTransferable(type: Data.self) else {
                        notes.append("有图片读取失败，已跳过")
                        continue
                    }
                    let processed = await Task.detached(priority: .userInitiated) {
                        ComposerAttachmentLimits.normalizeImageDataToJPEG(
                            rawData,
                            preferredName: "photo-\(seq).jpg",
                            fallbackIndex: seq
                        )
                    }.value
                    guard let attachment = processed else {
                        notes.append("有图片格式无法解析，已跳过")
                        continue
                    }
                    if currentTotal + attachment.data.count > ComposerAttachmentLimits.maxTotalBytes {
                        notes.append("\(attachment.name) 加入后超过 8 MB 总上限，已跳过")
                        continue
                    }
                    added.append(attachment)
                    currentCount += 1
                    currentTotal += attachment.data.count
                } catch {
                    notes.append("有图片读取失败：\(error.localizedDescription)")
                }
            }
            isProcessingAttachments = false
            pendingAttachments.append(contentsOf: added)
            if !notes.isEmpty {
                showAlert(notes.joined(separator: "\n"))
            }
        }
    }

    private func handleImportedFiles(_ result: Result<[URL], Error>) {
        let urls: [URL]
        switch result {
        case .success(let list):
            urls = list
        case .failure(let error):
            showAlert("选择文件失败：\(error.localizedDescription)")
            return
        }
        guard !urls.isEmpty else { return }
        var currentCount = pendingAttachments.count
        var currentTotal = totalAttachmentBytes
        var nextSeq = photoSequence
        photoSequence += urls.count
        isProcessingAttachments = true
        Task {
            let outcome = await Task.detached(priority: .userInitiated) {
                var added: [PendingComposerAttachment] = []
                var notes: [String] = []
                for url in urls {
                    if currentCount >= ComposerAttachmentLimits.maxCount {
                        notes.append("最多支持附加 \(ComposerAttachmentLimits.maxCount) 个附件，多余已跳过")
                        break
                    }
                    let didAccess = url.startAccessingSecurityScopedResource()
                    defer {
                        if didAccess {
                            url.stopAccessingSecurityScopedResource()
                        }
                    }
                    let fileName = url.lastPathComponent.isEmpty ? "file-\(nextSeq)" : url.lastPathComponent
                    let seq = nextSeq
                    nextSeq += 1
                    do {
                        let values = try url.resourceValues(forKeys: [.isDirectoryKey, .contentTypeKey, .fileSizeKey])
                        if values.isDirectory == true {
                            notes.append("\(fileName) 是文件夹，暂不支持直接发送")
                            continue
                        }
                        let ext = url.pathExtension.lowercased()
                        let utType = values.contentType ?? UTType(filenameExtension: ext)
                        let looksLikeImage = utType?.conforms(to: .image) == true

                        if looksLikeImage {
                            let rawData = try Data(contentsOf: url)
                            if let imageAttachment = ComposerAttachmentLimits.normalizeImageDataToJPEG(
                                rawData,
                                preferredName: fileName,
                                fallbackIndex: seq
                            ) {
                                if currentTotal + imageAttachment.data.count > ComposerAttachmentLimits.maxTotalBytes {
                                    notes.append("\(imageAttachment.name) 加入后超过 8 MB 总上限，已跳过")
                                    continue
                                }
                                added.append(imageAttachment)
                                currentCount += 1
                                currentTotal += imageAttachment.data.count
                                continue
                            }
                        }

                        if let fileSize = values.fileSize, fileSize > ComposerAttachmentLimits.maxSingleFileBytes {
                            notes.append("\(fileName) 超过单文件 6 MB 上限，已跳过")
                            continue
                        }
                        let data = try Data(contentsOf: url)
                        guard !data.isEmpty else {
                            notes.append("\(fileName) 为空文件，已跳过")
                            continue
                        }
                        if data.count > ComposerAttachmentLimits.maxSingleFileBytes {
                            notes.append("\(fileName) 超过单文件 6 MB 上限，已跳过")
                            continue
                        }
                        if currentTotal + data.count > ComposerAttachmentLimits.maxTotalBytes {
                            notes.append("\(fileName) 加入后超过 8 MB 总上限，已跳过")
                            continue
                        }
                        let mime = ComposerAttachmentLimits.mimeTypeForExtension(ext)
                        added.append(PendingComposerAttachment(
                            name: fileName,
                            mimeType: mime,
                            data: data,
                            isImage: mime.hasPrefix("image/"),
                            thumbnail: nil
                        ))
                        currentCount += 1
                        currentTotal += data.count
                    } catch {
                        notes.append("\(fileName) 读取失败：\(error.localizedDescription)")
                    }
                }
                return (added, notes)
            }.value
            isProcessingAttachments = false
            pendingAttachments.append(contentsOf: outcome.0)
            if !outcome.1.isEmpty {
                showAlert(outcome.1.joined(separator: "\n"))
            }
        }
    }

    private var microphone: some View {
        ZStack {
            if voice.phase == .requesting || voice.phase == .finishing {
                ProgressView()
            } else {
                Image(systemName: voice.active ? "stop.circle.fill" : "mic.fill")
                    .font(.system(size: voice.active ? 30 : 21))
                    .foregroundStyle(voice.active ? Color.red : Color.secondary)
            }
        }
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
        .padding(.horizontal, -6)
        .padding(.vertical, -4)
        .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .onChanged { drag in
                if holdTask == nil && !voice.active {
                    holdTask = Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(300))
                        guard !Task.isCancelled else { return }
                        holding = true
                        await voice.start(onResult: appendSpeech, onError: showAlert)
                    }
                }
                if holding { slideToCancel = drag.translation.height < -60 }
            }
            .onEnded { drag in
                defer { clearHold() }
                if holding {
                    if drag.translation.height < -60 || voice.phase == .requesting { voice.reset() }
                    else { voice.finish(onResult: appendSpeech) }
                } else {
                    toggleSpeech()
                }
            })
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel(voice.active ? "结束语音输入" : "语音输入")
        .accessibilityHint("轻点开始或停止，也可以按住说话，上滑取消")
        .accessibilityAction { toggleSpeech() }
    }

    private func toggleSpeech() {
        switch voice.phase {
        case .idle:
            Task { await voice.start(onResult: appendSpeech, onError: showAlert) }
        case .recording: voice.finish(onResult: appendSpeech)
        default: break
        }
    }

    private func clearHold() {
        holdTask?.cancel()
        holdTask = nil
        holding = false
        slideToCancel = false
    }

    private func appendSpeech(_ text: String) {
        guard !slideToCancel else { return }
        if text.isEmpty { showAlert("没有识别到语音，请重新说一次。") }
        else { inputText += text }
    }

    private func send() {
        guard canSend else { return }
        let rawInput = inputText
        let prompt = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        let snapshot = pendingAttachments
        let uploads = snapshot.map { item in
            UploadAttachment(
                name: item.name,
                mimeType: item.mimeType,
                data: item.data,
                previewImage: item.thumbnail
            )
        }
        // 立刻清空输入框与附件栏，避免等待网络往返造成的迟钝感
        inputText = ""
        pendingAttachments.removeAll()
        Task {
            let sentChoice = modelChoice
            let ok = await onSend(prompt, uploads, sentChoice)
            if ok && modelChoice == sentChoice { modelChoice = nil }
            if !ok,
               inputText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               pendingAttachments.isEmpty {
                inputText = rawInput
                pendingAttachments = snapshot
            }
        }
    }
}

/// 静态复用日期格式化器，消除重复创建 ICU 对象造成的开销。
@MainActor
private enum MessageTimeFormatter {
    private static let isoFractional: ISO8601DateFormatter = {
        let fmt = ISO8601DateFormatter()
        fmt.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fmt
    }()

    private static let isoStandard: ISO8601DateFormatter = {
        let fmt = ISO8601DateFormatter()
        fmt.formatOptions = [.withInternetDateTime]
        return fmt
    }()

    private static let todayFormatter: DateFormatter = {
        let fmt = DateFormatter()
        fmt.dateFormat = "HH:mm"
        return fmt
    }()

    private static let otherDayFormatter: DateFormatter = {
        let fmt = DateFormatter()
        fmt.dateFormat = "MM/dd HH:mm"
        return fmt
    }()

    static func format(_ isoString: String) -> String {
        guard let date = isoFractional.date(from: isoString) ?? isoStandard.date(from: isoString) else {
            return ""
        }
        return Calendar.current.isDateInToday(date)
            ? todayFormatter.string(from: date)
            : otherDayFormatter.string(from: date)
    }
}

private struct ImagePreviewContext: Identifiable {
    let sessionId: String
    let messageId: String
    let attachment: MessageAttachmentItem
    let initialImage: UIImage?

    var id: String {
        "\(sessionId)|\(messageId)|\(attachment.index)"
    }
}

private struct FullScreenImagePreviewView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let context: ImagePreviewContext

    @State private var image: UIImage?
    @State private var isLoadingFull = false
    @State private var zoomScale: CGFloat = 1.0
    @State private var baseZoomScale: CGFloat = 1.0

    var body: some View {
        ZStack(alignment: .top) {
            Color.black.ignoresSafeArea()

            if let displayImage = image ?? context.initialImage {
                GeometryReader { proxy in
                    ScrollView([.horizontal, .vertical], showsIndicators: false) {
                        Image(uiImage: displayImage)
                            .resizable()
                            .scaledToFit()
                            .frame(
                                width: max(proxy.size.width, proxy.size.width * zoomScale),
                                height: max(proxy.size.height, proxy.size.height * zoomScale)
                            )
                            .gesture(
                                MagnifyGesture()
                                    .onChanged { value in
                                        let next = baseZoomScale * value.magnification
                                        zoomScale = min(max(next, 1.0), 4.0)
                                    }
                                    .onEnded { _ in
                                        baseZoomScale = zoomScale
                                    }
                            )
                            .onTapGesture(count: 2) {
                                withAnimation(.spring(duration: 0.22)) {
                                    if zoomScale > 1.2 {
                                        zoomScale = 1.0
                                        baseZoomScale = 1.0
                                    } else {
                                        zoomScale = 2.2
                                        baseZoomScale = 2.2
                                    }
                                }
                            }
                    }
                }
                .ignoresSafeArea()
            } else if isLoadingFull {
                ProgressView()
                    .tint(.white)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                VStack(spacing: 12) {
                    Image(systemName: "photo")
                        .font(.largeTitle)
                        .foregroundStyle(.white.opacity(0.6))
                    Text("暂时无法加载原图")
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.75))
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }

            HStack(spacing: 12) {
                Text(context.attachment.name)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                if isLoadingFull && (image != nil || context.initialImage != nil) {
                    ProgressView()
                        .controlSize(.small)
                        .tint(.white)
                }
                Spacer()
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.title2)
                        .foregroundStyle(.white.opacity(0.9), Color.white.opacity(0.2))
                }
                .accessibilityLabel("关闭预览")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(
                LinearGradient(
                    colors: [Color.black.opacity(0.65), Color.black.opacity(0)],
                    startPoint: .top,
                    endPoint: .bottom
                )
            )
        }
        .task(id: context.id) {
            if let cachedFull = store.cachedAttachmentImage(
                sessionId: context.sessionId,
                messageId: context.messageId,
                attachment: context.attachment,
                thumbnail: false
            ) {
                image = cachedFull
                return
            }
            isLoadingFull = true
            let full = await store.loadAttachmentImage(
                sessionId: context.sessionId,
                messageId: context.messageId,
                attachment: context.attachment,
                thumbnail: false
            )
            isLoadingFull = false
            if let full {
                image = full
            }
        }
    }
}

private struct MessageAttachmentThumbnailView: View {
    @Environment(AppStore.self) private var store
    let sessionId: String
    let messageId: String
    let attachment: MessageAttachmentItem
    let isSingle: Bool
    let onTap: (UIImage?) -> Void

    @State private var image: UIImage?
    @State private var didAttemptLoad = false

    private var cached: UIImage? {
        image ?? store.cachedAttachmentImage(
            sessionId: sessionId,
            messageId: messageId,
            attachment: attachment,
            thumbnail: true
        )
    }

    var body: some View {
        Group {
            if let display = cached {
                Button {
                    onTap(display)
                } label: {
                    Image(uiImage: display)
                        .resizable()
                        .scaledToFill()
                        .frame(width: isSingle ? 168 : 86, height: isSingle ? 168 : 86)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(Color(.separator).opacity(0.28), lineWidth: 0.5)
                        )
                }
                .buttonStyle(.plain)
            } else if didAttemptLoad {
                HStack(spacing: 5) {
                    Image(systemName: "photo")
                        .font(.caption)
                    Text(attachment.name)
                        .font(.caption)
                        .lineLimit(1)
                }
                .foregroundStyle(.secondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            } else {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Color(.secondarySystemBackground))
                    .frame(width: isSingle ? 168 : 86, height: isSingle ? 168 : 86)
                    .overlay {
                        ProgressView()
                            .controlSize(.small)
                    }
            }
        }
        .task(id: "\(sessionId)|\(messageId)|\(attachment.index)|\(attachment.size)") {
            if let hit = store.cachedAttachmentImage(
                sessionId: sessionId,
                messageId: messageId,
                attachment: attachment,
                thumbnail: true
            ) {
                image = hit
                didAttemptLoad = true
                return
            }
            let loaded = await store.loadAttachmentImage(
                sessionId: sessionId,
                messageId: messageId,
                attachment: attachment,
                thumbnail: true
            )
            image = loaded
            didAttemptLoad = true
        }
    }
}

private struct MessageRowView: View, Equatable {
    let sessionId: String
    let message: ChatMessageItem
    var isStreaming: Bool = false
    var hasWorkspace: Bool = false
    var allowCopy: Bool = false
    @State private var processExpanded: Bool?
    let onInspectProcess: (ChatMessageItem) -> Void
    let onPreviewImage: (ChatMessageItem, MessageAttachmentItem, UIImage?) -> Void
    let onPreviewFileAttachment: (ChatMessageItem, MessageAttachmentItem) -> Void
    let onPreviewChangedFile: (FileChangeSummary) -> Void

    static func == (lhs: MessageRowView, rhs: MessageRowView) -> Bool {
        lhs.message == rhs.message
            && lhs.isStreaming == rhs.isStreaming
            && lhs.hasWorkspace == rhs.hasWorkspace
            && lhs.allowCopy == rhs.allowCopy
    }

    private var isUser: Bool { message.role == "user" }

    private var isAutoPlaceholderText: Bool {
        let trimmed = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return true }
        if trimmed == "[已发送图片]" { return true }
        if trimmed.hasPrefix("[附件：") || trimmed.hasPrefix("[已发送附件") { return true }
        if trimmed.hasPrefix("[已发送 ") && trimmed.hasSuffix(" 个附件]") { return true }
        return false
    }

    private var streamingHintText: String {
        if let reasoning = message.reasoning, !reasoning.isEmpty {
            return "正在深度思考…"
        }
        if let latest = message.activities.last {
            if latest.kind == "thinking" { return "正在深度思考…" }
            if !latest.title.isEmpty { return "正在处理：\(latest.title)" }
        }
        return "思考中…"
    }

    var body: some View {
        if isUser {
            userView
        } else {
            assistantView
        }
    }

    private var userView: some View {
        let structuredAttachments = message.attachments ?? []
        let imageAttachments = structuredAttachments.filter(\.isImage)
        let fileAttachments = structuredAttachments.filter { !$0.isImage }
        let hasVisualAttachments = !structuredAttachments.isEmpty
        let shouldShowTextBubble = !hasVisualAttachments || !isAutoPlaceholderText

        return HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 6) {
                if !imageAttachments.isEmpty {
                    if imageAttachments.count == 1, let single = imageAttachments.first {
                        MessageAttachmentThumbnailView(
                            sessionId: sessionId,
                            messageId: message.id,
                            attachment: single,
                            isSingle: true,
                            onTap: { img in onPreviewImage(message, single, img) }
                        )
                    } else {
                        let columnCount = imageAttachments.count == 2 || imageAttachments.count == 4 ? 2 : 3
                        let columns = Array(repeating: GridItem(.fixed(86), spacing: 6), count: columnCount)
                        LazyVGrid(columns: columns, alignment: .trailing, spacing: 6) {
                            ForEach(imageAttachments) { att in
                                MessageAttachmentThumbnailView(
                                    sessionId: sessionId,
                                    messageId: message.id,
                                    attachment: att,
                                    isSingle: false,
                                    onTap: { img in onPreviewImage(message, att, img) }
                                )
                            }
                        }
                        .frame(maxWidth: 270, alignment: .trailing)
                    }
                }

                if !fileAttachments.isEmpty {
                    VStack(alignment: .trailing, spacing: 6) {
                        ForEach(fileAttachments) { att in
                            let iconInfo = FilePreviewCategory.iconInfo(for: att.name, isDirectory: false)
                            Button {
                                onPreviewFileAttachment(message, att)
                            } label: {
                                HStack(spacing: 8) {
                                    Image(systemName: iconInfo.symbol)
                                        .font(.title3)
                                        .foregroundStyle(iconInfo.color)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(att.name)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                            .lineLimit(1)
                                        if !att.formattedSize.isEmpty {
                                            Text(att.formattedSize)
                                                .font(.caption2.monospacedDigit())
                                                .foregroundStyle(.secondary)
                                        }
                                    }
                                    Image(systemName: "chevron.right")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(.tertiary)
                                }
                                .padding(.horizontal, 11)
                                .padding(.vertical, 8)
                                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .stroke(Color(.separator).opacity(0.28), lineWidth: 0.5)
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("预览附件 \(att.name)")
                        }
                    }
                } else if !hasVisualAttachments, let names = message.attachmentNames, !names.isEmpty {
                    HStack(spacing: 4) {
                        Image(systemName: "paperclip")
                            .font(.caption2)
                        Text(names.joined(separator: "、"))
                            .font(.caption2)
                            .lineLimit(1)
                    }
                    .foregroundStyle(.secondary)
                }

                if shouldShowTextBubble {
                    Text(message.text)
                        .font(.body)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(
                            Color(red: 0.16, green: 0.45, blue: 0.25),
                            in: RoundedRectangle(cornerRadius: 18, style: .continuous)
                        )
                }
                let t = MessageTimeFormatter.format(message.createdAt)
                if !t.isEmpty {
                    Text(t)
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.tertiary)
                }
            }
        }
    }

    private var assistantView: some View {
        VStack(alignment: .leading, spacing: 10) {
            let expanded = processExpanded ?? isStreaming
            if message.hasProcess {
                HStack(spacing: 12) {
                    Button {
                        processExpanded = !expanded
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "list.bullet.indent")
                            Text(isStreaming ? "正在处理" : "处理过程")
                            if message.effectiveActivityCount > 0 { Text("· \(message.effectiveActivityCount) 步") }
                            if let duration = processElapsed(message.durationMs) { Text("· " + duration) }
                            Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption2)
                        }
                        .font(.subheadline.weight(.medium))
                        .padding(.horizontal, 11)
                        .padding(.vertical, 8)
                        .background(Color(.secondarySystemBackground), in: Capsule())
                    }
                    .accessibilityLabel(expanded ? "收起处理过程" : "展开处理过程")
                    Button { onInspectProcess(message) } label: {
                        Image(systemName: "arrow.up.left.and.arrow.down.right").frame(width: 36, height: 36)
                    }
                    .accessibilityLabel("全屏查看处理过程")
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                if expanded {
                    ProcessTimeline(sessionId: sessionId, message: message, streaming: isStreaming)
                }
            }

            if !message.text.isEmpty && !(isStreaming && expanded && message.activities.contains { $0.commentary == message.text }) {
                MarkdownContentView(content: message.text, cacheEnabled: !isStreaming, allowCopy: allowCopy)
                    .equatable()
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if isStreaming {
                HStack(spacing: 8) {
                    DYWorkerLoadingIcon(size: 22)
                    Text(streamingHintText)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            } else if message.effectiveActivityCount > 0 {
                Text("已完成上述步骤，暂无正文回复。")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            if let changes = message.changes, !changes.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(changes, id: \.path) { change in
                            Button {
                                onPreviewChangedFile(change)
                            } label: {
                                HStack(spacing: 4) {
                                    let iconInfo = FilePreviewCategory.iconInfo(for: change.path, isDirectory: false)
                                    Image(systemName: iconInfo.symbol)
                                        .font(.caption2)
                                        .foregroundStyle(iconInfo.color)
                                    Text(URL(fileURLWithPath: change.path).lastPathComponent)
                                        .font(.caption2.weight(.medium))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    if change.added > 0 {
                                        Text("+\(change.added)")
                                            .font(.caption2.monospacedDigit())
                                            .foregroundStyle(.green)
                                    }
                                    if change.removed > 0 {
                                        Text("-\(change.removed)")
                                            .font(.caption2.monospacedDigit())
                                            .foregroundStyle(.red)
                                    }
                                }
                                .padding(.horizontal, 9)
                                .padding(.vertical, 5)
                                .background(Color(.secondarySystemBackground), in: Capsule())
                                .overlay(
                                    Capsule()
                                        .strokeBorder(Color(.separator).opacity(0.28), lineWidth: 0.5)
                                )
                            }
                            .buttonStyle(.plain)
                            .disabled(!hasWorkspace)
                            .accessibilityLabel("预览文件 \(URL(fileURLWithPath: change.path).lastPathComponent)")
                        }
                    }
                }
            }

            let t = MessageTimeFormatter.format(message.createdAt)
            if !t.isEmpty {
                HStack(spacing: 8) {
                    Text(t)
                        .font(.caption2.monospacedDigit())
                    Spacer()
                    Text("由 AI 生成，请注意甄别")
                        .font(.caption2)
                }
                .foregroundStyle(.tertiary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct InlineApprovalCard: View {
    let action: ApprovalAction
    let submissionState: ApprovalSubmissionState
    let onDecision: (Bool) -> Void
    let onVerify: () -> Void

    private var isSubmitting: Bool {
        if case .submitting = submissionState { return true }
        return false
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "shield.lefthalf.filled.badge.checkmark")
                    .foregroundStyle(.orange)
                Text("待审核操作")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.orange)
                Spacer()
                if let exp = action.binding?.expiresAt, !exp.isEmpty {
                    Text("有时限")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
            Text(action.title)
                .font(.headline)
            Text(action.details)
                .font(.caption.monospaced())
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.tertiarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
            if let diff = action.binding?.diffPreview, !diff.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("变更差异预览：")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(diff)
                        .font(.caption2.monospaced())
                        .padding(6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 6))
                }
            }
            if let recovery = action.binding?.recoveryPath, !recovery.isEmpty {
                Text("已留存恢复备份：\(recovery)")
                    .font(.caption2)
                    .foregroundStyle(.green)
            }
            if let impact = action.impact, !impact.isEmpty {
                Text(impact)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            switch submissionState {
            case .idle:
                EmptyView()
            case .submitting:
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text("正在等待电脑端确认…")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            case .confirmed(let msg):
                Text(msg)
                    .font(.caption)
                    .foregroundStyle(.green)
            case .unconfirmed(let msg):
                VStack(alignment: .leading, spacing: 6) {
                    Text("未确认：\(msg)")
                        .font(.caption)
                        .foregroundStyle(.red)
                    Button("核对结果", action: onVerify)
                        .font(.caption.weight(.semibold))
                        .buttonStyle(.bordered)
                }
            }
            HStack(spacing: 10) {
                Button(role: .destructive) {
                    onDecision(false)
                } label: {
                    Text("拒绝")
                        .frame(maxWidth: .infinity)
                        .fontWeight(.semibold)
                }
                .buttonStyle(.bordered)
                .disabled(isSubmitting)

                Button {
                    onDecision(true)
                } label: {
                    Text("允许执行")
                        .frame(maxWidth: .infinity)
                        .fontWeight(.semibold)
                }
                .buttonStyle(.borderedProminent)
                .disabled(isSubmitting)
            }
        }
        .padding(14)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(.orange.opacity(0.45), lineWidth: 1))
    }
}

private struct InlineQuestionCard: View {
    let question: QuestionRequest
    let onAnswer: (String) -> Void
    @State private var customAnswer = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "questionmark.circle.fill")
                    .foregroundStyle(.blue)
                Text(question.header ?? "助手提问")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.blue)
            }
            Text(question.question)
                .font(.headline)
            if let detail = question.detail, !detail.isEmpty {
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            ForEach(question.options, id: \.self) { opt in
                Button {
                    onAnswer(opt)
                } label: {
                    Text(opt)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.bordered)
            }
            HStack {
                TextField("或输入自定义回答", text: $customAnswer)
                    .textFieldStyle(.roundedBorder)
                Button("发送") {
                    let text = customAnswer.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !text.isEmpty else { return }
                    onAnswer(text)
                }
                .buttonStyle(.borderedProminent)
                .disabled(customAnswer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(14)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(.blue.opacity(0.35), lineWidth: 1))
    }
}
