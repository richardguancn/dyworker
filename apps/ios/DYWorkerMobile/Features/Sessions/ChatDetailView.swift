import PhotosUI
import SwiftUI
import UIKit

struct ChatDetailView: View {
    @Environment(AppStore.self) private var store
    let sessionId: String

    @State private var isLoading = false
    @State private var didInitialScroll = false
    @State private var inspectedProcessMessage: ChatMessageItem?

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
                                    message: msg,
                                    isStreaming: isStreaming,
                                    onInspectProcess: { inspectedProcessMessage = $0 }
                                )
                                .equatable()
                                .id(msg.id)
                            }

                            ForEach(detail.pendingApprovals) { action in
                                InlineApprovalCard(action: action) { approved in
                                    Task {
                                        await store.resolveApproval(sessionId: sessionId, actionId: action.id, approved: approved)
                                    }
                                }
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
                                    ProgressView()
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
                            ProgressView("正在同步会话…")
                                .frame(maxWidth: .infinity)
                                .padding(.top, 64)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 14)
                    .padding(.bottom, 16)
                }
                .background(Color(.systemBackground))
                .onChange(of: detail?.messages.count) { _, _ in
                    if !didInitialScroll, let d = detail, !d.messages.isEmpty {
                        didInitialScroll = true
                        DispatchQueue.main.async {
                            proxy.scrollTo("bottom-anchor", anchor: .bottom)
                        }
                    }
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
                isRunning: detail?.running == true,
                onSend: { prompt, attachments in
                    Task {
                        await store.sendPrompt(sessionId: sessionId, prompt: prompt, attachments: attachments)
                    }
                },
                onCancel: {
                    Task {
                        await store.cancelAgent(sessionId: sessionId)
                    }
                }
            )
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
            ProcessStepsSheet(message: msg)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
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
        case .connecting, .waitingForHost: return .orange
        case .demo: return .blue
        case .disconnected, .error: return .red
        }
    }
}

/// 独立输入栏组件：隔离 inputText / selectedPhotoItem / pendingImageData 状态，
/// 避免打字和选图触发上方 ScrollView / LazyVStack 重绘。
private struct ComposerBarView: View {
    let isRunning: Bool
    let onSend: (String, [UploadAttachment]) -> Void
    let onCancel: () -> Void

    @State private var inputText = ""
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State private var pendingImageData: Data?

    private var canSend: Bool {
        !inputText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || pendingImageData != nil
    }

    var body: some View {
        VStack(spacing: 8) {
            if let data = pendingImageData, let uiImage = UIImage(data: data) {
                HStack {
                    Image(uiImage: uiImage)
                        .resizable()
                        .scaledToFill()
                        .frame(width: 52, height: 52)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                    Text("已附加 1 张图片")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button {
                        pendingImageData = nil
                        selectedPhotoItem = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.top, 6)
            }

            HStack(alignment: .bottom, spacing: 10) {
                PhotosPicker(selection: $selectedPhotoItem, matching: .images) {
                    Image(systemName: "photo.badge.plus")
                        .font(.title3)
                        .foregroundStyle(.secondary)
                        .frame(width: 34, height: 36)
                }

                TextField("给电脑端发送指令…", text: $inputText, axis: .vertical)
                    .lineLimit(1...5)
                    .padding(.horizontal, 13)
                    .padding(.vertical, 9)
                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 20, style: .continuous))

                if isRunning {
                    Button(action: onCancel) {
                        Image(systemName: "stop.circle.fill")
                            .font(.system(size: 32))
                            .foregroundStyle(.red)
                    }
                } else {
                    Button(action: send) {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 32))
                            .foregroundStyle(canSend ? Color.accentColor : Color(.systemGray4))
                    }
                    .disabled(!canSend)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
        }
        .background(.bar)
        .onChange(of: selectedPhotoItem) { _, newItem in
            guard let newItem else { return }
            Task {
                pendingImageData = try? await newItem.loadTransferable(type: Data.self)
            }
        }
    }

    private func send() {
        let prompt = inputText.trimmingCharacters(in: .whitespacesAndNewlines)
        var attachments: [UploadAttachment] = []
        if let data = pendingImageData {
            attachments.append(UploadAttachment(
                name: "photo.jpg",
                mimeType: "image/jpeg",
                dataBase64: data.base64EncodedString()
            ))
        }
        inputText = ""
        pendingImageData = nil
        selectedPhotoItem = nil
        onSend(prompt, attachments)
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

private struct ProcessTriggerPill: View {
    let activityCount: Int
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 6) {
                Image(systemName: "list.bullet.indent")
                    .font(.caption)
                Text(activityCount > 0 ? "处理过程 · \(activityCount) 步" : "思考过程")
                    .font(.subheadline.weight(.medium))
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 11)
            .padding(.vertical, 6)
            .background(Color(.secondarySystemBackground), in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// 原生虚拟化处理过程弹窗：基于 List (UICollectionView 复用)，40+ 步也可保持 120fps 流畅滚动。
private struct ProcessStepsSheet: View {
    @Environment(\.dismiss) private var dismiss
    let message: ChatMessageItem
    @State private var expandReasoning = false

    private static let reasoningPreviewLimit = 300

    private var reasoningText: String {
        (message.reasoning ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var isReasoningLong: Bool {
        reasoningText.count > Self.reasoningPreviewLimit
    }

    private var visibleReasoning: String {
        if expandReasoning || !isReasoningLong {
            return reasoningText
        }
        return String(reasoningText.prefix(Self.reasoningPreviewLimit)) + "…"
    }

    var body: some View {
        NavigationStack {
            List {
                if !reasoningText.isEmpty {
                    Section("思考过程") {
                        Text(visibleReasoning)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineSpacing(3)
                            .textSelection(.enabled)
                        if isReasoningLong {
                            Button(expandReasoning ? "收起思考过程" : "展开全部（共 \(reasoningText.count) 字）") {
                                expandReasoning.toggle()
                            }
                            .font(.caption.weight(.medium))
                        }
                    }
                }

                if !message.activities.isEmpty {
                    Section {
                        ForEach(Array(message.activities.enumerated()), id: \.element.id) { index, act in
                            HStack(alignment: .top, spacing: 10) {
                                Image(systemName: statusIcon(for: act.status))
                                    .font(.subheadline)
                                    .foregroundStyle(statusColor(for: act.status))
                                    .padding(.top, 2)
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text("\(index + 1).")
                                            .font(.caption.monospacedDigit())
                                            .foregroundStyle(.tertiary)
                                        Text(act.title)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                    }
                                    if let detail = act.detail, !detail.isEmpty {
                                        Text(detail)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                            .textSelection(.enabled)
                                    }
                                }
                            }
                            .padding(.vertical, 2)
                            .contextMenu {
                                Button {
                                    let text = [act.title, act.detail].compactMap { $0 }.joined(separator: "\n")
                                    UIPasteboard.general.string = text
                                } label: {
                                    Label("复制此步骤", systemImage: "doc.on.doc")
                                }
                            }
                        }
                    } header: {
                        Text("执行步骤（\(message.activities.count)）")
                    } footer: {
                        if let total = message.totalActivities, total > message.activities.count {
                            Text("仅展示最近 \(message.activities.count) / \(total) 步")
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle(message.effectiveActivityCount > 0 ? "处理过程 · \(message.effectiveActivityCount) 步" : "思考过程")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }
                }
            }
        }
    }

    private func statusIcon(for status: String) -> String {
        switch status {
        case "error": return "xmark.circle.fill"
        case "running": return "circle.dotted"
        default: return "checkmark.circle.fill"
        }
    }

    private func statusColor(for status: String) -> Color {
        switch status {
        case "error": return .red
        case "running": return .blue
        default: return .green
        }
    }
}

private struct MessageRowView: View, Equatable {
    let message: ChatMessageItem
    var isStreaming: Bool = false
    let onInspectProcess: (ChatMessageItem) -> Void

    static func == (lhs: MessageRowView, rhs: MessageRowView) -> Bool {
        lhs.message == rhs.message && lhs.isStreaming == rhs.isStreaming
    }

    private var isUser: Bool { message.role == "user" }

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
        HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 4) {
                if let names = message.attachmentNames, !names.isEmpty {
                    HStack(spacing: 4) {
                        Image(systemName: "paperclip")
                            .font(.caption2)
                        Text(names.joined(separator: "、"))
                            .font(.caption2)
                            .lineLimit(1)
                    }
                    .foregroundStyle(.secondary)
                }
                Text(message.text)
                    .font(.body)
                    .textSelection(.enabled)
                    .foregroundStyle(.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(
                        Color(red: 0.16, green: 0.45, blue: 0.25),
                        in: RoundedRectangle(cornerRadius: 18, style: .continuous)
                    )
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
            if message.effectiveActivityCount > 0 || (message.reasoning?.isEmpty == false) {
                ProcessTriggerPill(activityCount: message.effectiveActivityCount) {
                    onInspectProcess(message)
                }
            }

            if !message.text.isEmpty {
                MarkdownBlockView(content: message.text, cacheEnabled: !isStreaming)
                    .equatable()
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if isStreaming {
                HStack(spacing: 8) {
                    ProgressView()
                        .scaleEffect(0.8)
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
                            HStack(spacing: 4) {
                                Image(systemName: "doc.badge.gearshape")
                                    .font(.caption2)
                                Text(URL(fileURLWithPath: change.path).lastPathComponent)
                                    .font(.caption2.weight(.medium))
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
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Color(.secondarySystemBackground), in: Capsule())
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

private enum RenderedMarkdownBlock: Identifiable {
    case code(id: Int, language: String, text: String)
    case heading(id: Int, level: Int, attributed: AttributedString)
    case quote(id: Int, attributed: AttributedString)
    case listItem(id: Int, marker: String, attributed: AttributedString)
    case paragraph(id: Int, attributed: AttributedString)

    var id: Int {
        switch self {
        case .code(let id, _, _),
             .heading(let id, _, _),
             .quote(let id, _),
             .listItem(let id, _, _),
             .paragraph(let id, _):
            return id
        }
    }
}

private final class CachedMarkdownBlocks {
    let blocks: [RenderedMarkdownBlock]
    init(_ blocks: [RenderedMarkdownBlock]) {
        self.blocks = blocks
    }
}

/// 缓存已完成消息的 Markdown 解析与 AttributedString 结果，避免滚动/交互时重复跑正则与解析。
@MainActor
private enum ParsedMarkdownCache {
    private static let orderedListRegex = try! NSRegularExpression(pattern: #"^\d+\.\s+"#)
    private static let cache: NSCache<NSString, CachedMarkdownBlocks> = {
        let c = NSCache<NSString, CachedMarkdownBlocks>()
        c.countLimit = 200
        return c
    }()

    static func blocks(for raw: String, cacheEnabled: Bool) -> [RenderedMarkdownBlock] {
        if cacheEnabled, let hit = cache.object(forKey: raw as NSString) {
            return hit.blocks
        }
        let parsed = parseBlocks(raw)
        if cacheEnabled {
            cache.setObject(CachedMarkdownBlocks(parsed), forKey: raw as NSString)
        }
        return parsed
    }

    private static func makeAttributed(_ text: String) -> AttributedString {
        if let attr = try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            return attr
        }
        return AttributedString(text)
    }

    private static func parseBlocks(_ raw: String) -> [RenderedMarkdownBlock] {
        var blocks: [RenderedMarkdownBlock] = []
        var id = 0
        let lines = raw.components(separatedBy: "\n")
        var i = 0
        var paraBuf: [String] = []

        func flushPara() {
            guard !paraBuf.isEmpty else { return }
            let joined = paraBuf.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty {
                blocks.append(.paragraph(id: id, attributed: makeAttributed(joined)))
                id += 1
            }
            paraBuf.removeAll(keepingCapacity: true)
        }

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.hasPrefix("```") {
                flushPara()
                let lang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                var codeLines: [String] = []
                i += 1
                while i < lines.count && !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                    codeLines.append(lines[i])
                    i += 1
                }
                blocks.append(.code(id: id, language: lang, text: codeLines.joined(separator: "\n")))
                id += 1
                i += 1
                continue
            }

            if trimmed.isEmpty {
                flushPara()
                i += 1
                continue
            }

            if trimmed.hasPrefix("### ") {
                flushPara()
                blocks.append(.heading(id: id, level: 3, attributed: makeAttributed(String(trimmed.dropFirst(4)))))
                id += 1
            } else if trimmed.hasPrefix("## ") {
                flushPara()
                blocks.append(.heading(id: id, level: 2, attributed: makeAttributed(String(trimmed.dropFirst(3)))))
                id += 1
            } else if trimmed.hasPrefix("# ") {
                flushPara()
                blocks.append(.heading(id: id, level: 1, attributed: makeAttributed(String(trimmed.dropFirst(2)))))
                id += 1
            } else if trimmed.hasPrefix("> ") {
                flushPara()
                blocks.append(.quote(id: id, attributed: makeAttributed(String(trimmed.dropFirst(2)))))
                id += 1
            } else if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") {
                flushPara()
                blocks.append(.listItem(id: id, marker: "•", attributed: makeAttributed(String(trimmed.dropFirst(2)))))
                id += 1
            } else if let match = orderedListRegex.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
                      let range = Range(match.range, in: trimmed) {
                flushPara()
                let marker = String(trimmed[range]).trimmingCharacters(in: .whitespaces)
                let body = String(trimmed[range.upperBound...])
                blocks.append(.listItem(id: id, marker: marker, attributed: makeAttributed(body)))
                id += 1
            } else {
                paraBuf.append(line)
            }
            i += 1
        }
        flushPara()
        return blocks
    }
}

private struct MarkdownBlockView: View, Equatable {
    let content: String
    var cacheEnabled: Bool = true

    static func == (lhs: MarkdownBlockView, rhs: MarkdownBlockView) -> Bool {
        lhs.content == rhs.content && lhs.cacheEnabled == rhs.cacheEnabled
    }

    var body: some View {
        let blocks = ParsedMarkdownCache.blocks(for: content, cacheEnabled: cacheEnabled)
        VStack(alignment: .leading, spacing: 8) {
            ForEach(blocks) { block in
                switch block {
                case .code(_, let lang, let code):
                    VStack(alignment: .leading, spacing: 0) {
                        if !lang.isEmpty {
                            Text(lang)
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 12)
                                .padding(.top, 8)
                        }
                        ScrollView(.horizontal, showsIndicators: false) {
                            Text(code)
                                .font(.system(.footnote, design: .monospaced))
                                .textSelection(.enabled)
                                .foregroundStyle(.primary)
                                .padding(12)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                case .heading(_, let level, let attr):
                    Text(attr)
                        .lineSpacing(4)
                        .font(level == 1 ? .title3.bold() : (level == 2 ? .headline : .subheadline.bold()))
                        .foregroundStyle(.primary)
                        .padding(.top, 4)

                case .quote(_, let attr):
                    HStack(alignment: .top, spacing: 10) {
                        RoundedRectangle(cornerRadius: 2)
                            .fill(Color.secondary.opacity(0.45))
                            .frame(width: 3)
                        Text(attr)
                            .lineSpacing(4)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 2)

                case .listItem(_, let marker, let attr):
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(marker)
                            .font(.subheadline.monospacedDigit())
                            .foregroundStyle(.secondary)
                        Text(attr)
                            .lineSpacing(4)
                            .font(.body)
                            .foregroundStyle(.primary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                case .paragraph(_, let attr):
                    Text(attr)
                        .lineSpacing(4)
                        .font(.body)
                        .foregroundStyle(.primary)
                        .textSelection(.enabled)
                }
            }
        }
    }
}

private struct InlineApprovalCard: View {
    let action: ApprovalAction
    let onResolve: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "shield.lefthalf.filled.badge.checkmark")
                    .foregroundStyle(.orange)
                Text("待审核操作")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.orange)
            }
            Text(action.title)
                .font(.headline)
            Text(action.details)
                .font(.caption.monospaced())
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.tertiarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
            if let impact = action.impact, !impact.isEmpty {
                Text(impact)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 10) {
                Button(role: .destructive) {
                    onResolve(false)
                } label: {
                    Text("拒绝")
                        .frame(maxWidth: .infinity)
                        .fontWeight(.semibold)
                }
                .buttonStyle(.bordered)

                Button {
                    onResolve(true)
                } label: {
                    Text("允许执行")
                        .frame(maxWidth: .infinity)
                        .fontWeight(.semibold)
                }
                .buttonStyle(.borderedProminent)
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
