import SwiftUI
import UIKit

enum FilePreviewSource: Identifiable, Hashable {
    case workspaceFile(workspacePath: String, filePath: String, displayName: String)
    case sessionAttachment(sessionId: String, messageId: String, attachment: MessageAttachmentItem)

    var id: String {
        switch self {
        case .workspaceFile(let ws, let fp, _):
            return "ws|\(ws)|\(fp)"
        case .sessionAttachment(let sid, let mid, let att):
            return "att|\(sid)|\(mid)|\(att.index)"
        }
    }

    var displayName: String {
        switch self {
        case .workspaceFile(_, _, let name):
            return name
        case .sessionAttachment(_, _, let att):
            return att.name
        }
    }

    var markdownContext: MarkdownWorkspaceContext? {
        switch self {
        case .workspaceFile(let ws, let fp, _):
            return MarkdownWorkspaceContext(workspacePath: ws, currentFilePath: fp)
        case .sessionAttachment:
            return nil
        }
    }
}

private struct MarkdownImageLightboxItem: Identifiable {
    let id = UUID()
    let image: UIImage
    let title: String
}

/// 纯内存安全预览：默认从电脑端按页/按需拉取，不写临时文件、不提供原件保存/转发/外部打开。
struct FilePreviewSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let source: FilePreviewSource
    var onAskFollowUp: ((String) -> Void)? = nil

    init(source: FilePreviewSource, onAskFollowUp: ((String) -> Void)? = nil) {
        self.source = source
        self.onAskFollowUp = onAskFollowUp
    }

    init(workspacePath: String, entry: WorkspaceFileEntry, onAskFollowUp: ((String) -> Void)? = nil) {
        self.source = .workspaceFile(workspacePath: workspacePath, filePath: entry.path, displayName: entry.name)
        self.onAskFollowUp = onAskFollowUp
    }

    @State private var preview: SafeFilePreviewPayload?
    @State private var currentPage = 1
    @State private var currentSheetIndex = 0
    @State private var currentRowOffset = 0
    @State private var searchQuery = ""
    @State private var showSearch = false
    @State private var errorMessage = ""
    @State private var isLoading = true
    @State private var showSource = false
    @State private var lightboxImage: MarkdownImageLightboxItem?

    private var allowCopy: Bool {
        preview?.allowCopy == true && store.allowCopyContent
    }

    private var category: FilePreviewCategory {
        guard let preview else {
            return FilePreviewCategory.detect(fileName: source.displayName)
        }
        return FilePreviewCategory.detect(
            fileName: preview.name,
            mimeType: preview.mimeType,
            isBinary: preview.previewMode == "image-preview" || preview.previewMode == "unsupported"
        )
    }

    private var watermarkText: String? {
        if let wm = preview?.watermark, wm.enabled {
            return wm.text
        }
        return store.watermarkText
    }

    var body: some View {
        NavigationStack {
            ZStack {
                Group {
                    if isLoading {
                        DYWorkerLoadingState("正在安全生成预览…")
                    } else if !errorMessage.isEmpty {
                        ContentUnavailableView(
                            "无法预览",
                            systemImage: "lock.trianglebadge.exclamationmark",
                            description: Text(errorMessage)
                        )
                    } else if let preview {
                        VStack(spacing: 0) {
                            if showSearch {
                                searchBar
                                Divider()
                            }
                            if let matches = preview.searchMatches, !matches.isEmpty {
                                searchMatchesStrip(matches)
                                Divider()
                            }
                            previewBody(preview)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                            if (preview.totalPages ?? 1) > 1 {
                                Divider()
                                paginationBar(totalPages: preview.totalPages ?? 1)
                            }
                            if preview.previewMode == "spreadsheet-table", (preview.totalRows ?? 0) > (preview.rowLimit ?? 50) {
                                Divider()
                                sheetPaginationBar(preview: preview)
                            }
                        }
                    }
                }

                if let wm = watermarkText, !wm.isEmpty, !isLoading, errorMessage.isEmpty {
                    WatermarkOverlayView(text: wm)
                }
            }
            .navigationTitle(source.displayName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if !isLoading, errorMessage.isEmpty {
                        if let mode = preview?.previewMode,
                           preview?.summaryOnly != true,
                           ["text-segments", "document-pages", "pdf-page", "spreadsheet-table"].contains(mode) {
                            Button {
                                showSearch.toggle()
                            } label: {
                                Image(systemName: showSearch ? "magnifyingglass.circle.fill" : "magnifyingglass")
                            }
                            .accessibilityLabel("文内查找")
                        }
                        if category.supportsSourceToggle && preview?.previewMode != "spreadsheet-table" {
                            Picker("视图", selection: $showSource) {
                                Text("预览").tag(false)
                                Text("源码").tag(true)
                            }
                            .pickerStyle(.segmented)
                            .frame(width: 92)
                        }
                        Menu {
                            if let onAskFollowUp {
                                Button {
                                    onAskFollowUp("请结合「\(source.displayName)」第 \(currentPage) 页内容回答我的问题：")
                                    dismiss()
                                } label: {
                                    Label("针对此文件继续提问", systemImage: "bubble.left.and.text.bubble.right")
                                }
                            }
                            if allowCopy, let text = preview?.content, !text.isEmpty {
                                Button {
                                    UIPasteboard.general.string = text
                                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                } label: {
                                    Label("复制当前页内容", systemImage: "doc.on.doc")
                                }
                            }
                            Label("仅预览模式（不提供原件保存与外发）", systemImage: "lock.shield")
                        } label: {
                            Image(systemName: "ellipsis.circle")
                        }
                        .accessibilityLabel("更多操作")
                    }
                }
            }
            .task(id: "\(source.id)-\(currentPage)-\(currentSheetIndex)-\(currentRowOffset)") {
                await loadPreview()
            }
            .fullScreenCover(item: $lightboxImage) { item in
                ZStack(alignment: .topTrailing) {
                    ZoomableImagePreviewView(
                        data: item.image.pngData() ?? Data(),
                        fileName: item.title
                    )
                    if let wm = watermarkText, !wm.isEmpty {
                        WatermarkOverlayView(text: wm)
                    }
                    Button {
                        lightboxImage = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.title2)
                            .foregroundStyle(.white, Color.black.opacity(0.45))
                    }
                    .padding(18)
                    .accessibilityLabel("关闭图片")
                }
            }
        }
    }

    @ViewBuilder
    private func previewBody(_ p: SafeFilePreviewPayload) -> some View {
        switch p.previewMode {
        case "static-html":
            if showSource {
                CodeTextPreviewView(text: p.content ?? "", language: p.isSVG == true ? "svg" : "html", allowCopy: allowCopy)
            } else {
                StaticHTMLPreviewView(
                    content: p.content ?? "",
                    isSVG: p.isSVG == true,
                    echartsCharts: p.echartsCharts ?? [],
                    hasDynamicCharts: p.hasDynamicCharts == true
                )
            }

        case "image-preview":
            if let b64 = p.dataBase64, let data = Data(base64Encoded: b64), !data.isEmpty {
                ZoomableImagePreviewView(data: data, fileName: p.name)
            } else {
                ContentUnavailableView("图片预览为空", systemImage: "photo")
            }

        case "spreadsheet-table":
            VStack(spacing: 0) {
                if p.summaryOnly == true {
                    HStack(spacing: 6) {
                        Image(systemName: "lock.shield")
                            .font(.caption2)
                        Text("仅汇总模式 · 已在电脑端完成聚合统计，未传输原始明细")
                            .font(.caption2)
                        Spacer()
                    }
                    .foregroundStyle(.orange)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Color.orange.opacity(0.1))
                    Divider()
                }
                if let sheets = p.sheets, sheets.count > 1 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(sheets) { s in
                                Button {
                                    currentSheetIndex = s.index
                                    currentRowOffset = 0
                                } label: {
                                    Text(s.name)
                                        .font(.caption.weight(currentSheetIndex == s.index ? .semibold : .regular))
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 5)
                                        .background(currentSheetIndex == s.index ? Color.accentColor : Color(.secondarySystemFill), in: Capsule())
                                        .foregroundStyle(currentSheetIndex == s.index ? .white : .primary)
                                }
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                    }
                    Divider()
                }
                if let redacted = p.redactedColumns, !redacted.isEmpty {
                    HStack(spacing: 6) {
                        Image(systemName: "eye.slash")
                            .font(.caption2)
                        Text("已按策略隐藏受限列：\(redacted.joined(separator: "、"))")
                            .font(.caption2)
                        Spacer()
                    }
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 5)
                    .background(Color(.secondarySystemGroupedBackground))
                    Divider()
                }
                SafeTableGridView(
                    headers: p.headers ?? [],
                    rows: p.rows ?? [],
                    allowCopy: allowCopy
                )
            }

        case "pdf-page", "document-pages":
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 6) {
                        Image(systemName: "lock.shield")
                            .font(.caption2)
                        Text("电脑端安全按页预览 · 未向手机传输原件")
                            .font(.caption2)
                        Spacer()
                        if p.summaryOnly == true {
                            Text("仅汇总")
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color.orange.opacity(0.2), in: Capsule())
                        }
                    }
                    .foregroundStyle(.secondary)

                    if let text = p.content, !text.isEmpty {
                        let baseText = Text(text)
                            .font(.body)
                            .lineSpacing(5)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if allowCopy {
                            baseText.textSelection(.enabled)
                        } else {
                            baseText.textSelection(.disabled)
                        }
                    } else {
                        Text("当前页无可见文本内容。")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(16)
            }

        case "text-segments":
            let text = p.content ?? ""
            if category == .echarts && !showSource {
                ScrollView {
                    EChartsBlockCard(
                        code: text,
                        isStreaming: false,
                        isClosed: true,
                        allowCopy: allowCopy,
                        embeddedHeight: 420
                    )
                    .padding(16)
                }
                .background(Color(.systemGroupedBackground))
            } else if category == .markdown && !showSource {
                ScrollView {
                    MarkdownContentView(
                        content: text,
                        cacheEnabled: false,
                        parseFrontmatter: true,
                        allowCopy: allowCopy,
                        workspaceContext: source.markdownContext,
                        onTapImage: { image, title in
                            lightboxImage = MarkdownImageLightboxItem(image: image, title: title)
                        }
                    )
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                CodeTextPreviewView(
                    text: text,
                    language: p.language ?? "",
                    allowJSONPrettyToggle: category == .json,
                    allowCopy: allowCopy
                )
            }

        default:
            ContentUnavailableView(
                "暂不支持安全预览",
                systemImage: "doc.badge.ellipsis",
                description: Text(p.reason ?? "该格式暂无法在电脑端生成安全预览，且默认不传输原件。请在电脑端查看。")
            )
        }
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            TextField("输入关键词查找…", text: $searchQuery)
                .font(.subheadline)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .onSubmit { Task { await loadPreview() } }
            Button("查找") {
                Task { await loadPreview() }
            }
            .font(.subheadline.weight(.medium))
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private func searchMatchesStrip(_ matches: [SafePreviewSearchMatch]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(matches) { m in
                    Button {
                        currentPage = m.page
                    } label: {
                        Text("第\(m.page)页：\(m.snippet.prefix(18))")
                            .font(.caption2)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Color(.secondarySystemFill), in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
        }
    }

    private func paginationBar(totalPages: Int) -> some View {
        HStack(spacing: 16) {
            Button {
                if currentPage > 1 { currentPage -= 1 }
            } label: {
                Label("上一页", systemImage: "chevron.left")
                    .font(.caption.weight(.medium))
            }
            .disabled(currentPage <= 1)

            Spacer()
            Text("第 \(currentPage) / \(totalPages) 页")
                .font(.caption.monospacedDigit().weight(.semibold))
                .foregroundStyle(.secondary)
            Spacer()

            Button {
                if currentPage < totalPages { currentPage += 1 }
            } label: {
                Label("下一页", systemImage: "chevron.right")
                    .font(.caption.weight(.medium))
            }
            .disabled(currentPage >= totalPages)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private func sheetPaginationBar(preview p: SafeFilePreviewPayload) -> some View {
        let limit = max(1, p.rowLimit ?? 50)
        let total = max(0, p.totalRows ?? 0)
        let offset = p.rowOffset ?? 0
        return HStack {
            Button("上一批") {
                currentRowOffset = max(0, offset - limit)
            }
            .disabled(offset <= 0)
            Spacer()
            Text("第 \(offset + 1)-\(min(total, offset + limit)) / \(total) 行")
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
            Spacer()
            Button("下一批") {
                currentRowOffset = min(max(0, total - 1), offset + limit)
            }
            .disabled(offset + limit >= total)
        }
        .font(.caption.weight(.medium))
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private func loadPreview() async {
        isLoading = true
        errorMessage = ""
        defer { isLoading = false }
        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            switch source {
            case .workspaceFile(let wsPath, let filePath, _):
                preview = try await store.previewWorkspaceFile(
                    workspacePath: wsPath,
                    filePath: filePath,
                    page: currentPage,
                    sheetIndex: currentSheetIndex,
                    rowOffset: currentRowOffset,
                    search: q.isEmpty ? nil : q
                )
            case .sessionAttachment(let sessionId, let messageId, let attachment):
                preview = try await store.previewSessionAttachment(
                    sessionId: sessionId,
                    messageId: messageId,
                    attachment: attachment,
                    page: currentPage,
                    sheetIndex: currentSheetIndex,
                    rowOffset: currentRowOffset,
                    search: q.isEmpty ? nil : q
                )
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct SafeTableGridView: View {
    let headers: [String]
    let rows: [[String]]
    let allowCopy: Bool

    var body: some View {
        if headers.isEmpty {
            ContentUnavailableView("无可见表格数据", systemImage: "tablecells")
        } else {
            ScrollView([.horizontal, .vertical], showsIndicators: true) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 0) {
                        ForEach(0..<headers.count, id: \.self) { col in
                            Text(headers[col])
                                .font(.caption.weight(.semibold))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 9)
                                .frame(width: 130, alignment: .leading)
                            if col < headers.count - 1 { Divider() }
                        }
                    }
                    .background(Color(.tertiarySystemFill))
                    Divider()
                    ForEach(Array(rows.enumerated()), id: \.offset) { rIdx, row in
                        HStack(spacing: 0) {
                            ForEach(0..<headers.count, id: \.self) { col in
                                let val = col < row.count ? row[col] : ""
                                Text(val.isEmpty ? " " : val)
                                    .font(.caption)
                                    .lineLimit(3)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 8)
                                    .frame(width: 130, alignment: .leading)
                                    .onTapGesture {
                                        guard allowCopy, !val.isEmpty else { return }
                                        UIPasteboard.general.string = val
                                    }
                                if col < headers.count - 1 { Divider() }
                            }
                        }
                        .background(rIdx % 2 == 1 ? Color(.secondarySystemBackground).opacity(0.45) : Color.clear)
                        Divider()
                    }
                }
            }
        }
    }
}
