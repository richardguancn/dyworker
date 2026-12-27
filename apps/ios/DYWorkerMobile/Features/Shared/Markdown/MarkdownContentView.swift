import SwiftUI
import UIKit

struct MarkdownWorkspaceContext: Equatable {
    let workspacePath: String
    let currentFilePath: String
}

/// 统一原生 Markdown 渲染视图：复用于会话气泡与工作区 `.md` 文件预览。
struct MarkdownContentView: View, Equatable {
    let content: String
    var cacheEnabled: Bool = true
    var parseFrontmatter: Bool = false
    var allowCopy: Bool = false
    var workspaceContext: MarkdownWorkspaceContext? = nil
    var onTapImage: ((UIImage, String) -> Void)? = nil

    static func == (lhs: MarkdownContentView, rhs: MarkdownContentView) -> Bool {
        lhs.content == rhs.content
            && lhs.cacheEnabled == rhs.cacheEnabled
            && lhs.parseFrontmatter == rhs.parseFrontmatter
            && lhs.allowCopy == rhs.allowCopy
            && lhs.workspaceContext == rhs.workspaceContext
    }

    var body: some View {
        let blocks = MarkdownParser.parse(
            content,
            parseFrontmatter: parseFrontmatter,
            cacheEnabled: cacheEnabled
        )
        VStack(alignment: .leading, spacing: 10) {
            ForEach(blocks) { block in
                switch block {
                case .frontmatter(_, let items):
                    MarkdownFrontmatterCard(items: items)

                case .heading(_, let level, let attr):
                    headingView(level: level, attributed: attr)

                case .paragraph(_, let attr):
                    Text(attr)
                        .lineSpacing(4.5)
                        .font(.body)
                        .foregroundStyle(.primary)
                                                .frame(maxWidth: .infinity, alignment: .leading)

                case .codeBlock(_, let lang, let code, let isClosed):
                    if lang.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "echarts" {
                        EChartsBlockCard(
                            code: code,
                            isStreaming: !cacheEnabled,
                            isClosed: isClosed,
                            allowCopy: allowCopy
                        )
                    } else {
                        MarkdownCodeBlockCard(language: lang, code: code, allowCopy: allowCopy)
                    }

                case .blockquote(_, let lines):
                    MarkdownBlockquoteView(lines: lines)

                case .listItem(_, let indent, let marker, let attr):
                    MarkdownListItemView(indentLevel: indent, marker: marker, attributed: attr)

                case .table(_, let headers, let alignments, let rows):
                    MarkdownTableCard(headers: headers, alignments: alignments, rows: rows)

                case .thematicBreak:
                    Divider()
                        .padding(.vertical, 4)

                case .image(_, let alt, let source):
                    MarkdownImageBlockView(
                        alt: alt,
                        source: source,
                        workspaceContext: workspaceContext,
                        onTapImage: onTapImage
                    )
                }
            }
        }
    }

    @ViewBuilder
    private func headingView(level: Int, attributed: AttributedString) -> some View {
        switch level {
        case 1:
            VStack(alignment: .leading, spacing: 6) {
                Text(attributed)
                    .font(.title2.bold())
                    .foregroundStyle(.primary)
                                    Divider()
            }
            .padding(.top, 8)
        case 2:
            Text(attributed)
                .font(.title3.bold())
                .foregroundStyle(.primary)
                                .padding(.top, 6)
        case 3:
            Text(attributed)
                .font(.headline)
                .foregroundStyle(.primary)
                                .padding(.top, 4)
        case 4:
            Text(attributed)
                .font(.subheadline.bold())
                .foregroundStyle(.primary)
                                .padding(.top, 2)
        default:
            Text(attributed)
                .font(.footnote.bold())
                .foregroundStyle(.secondary)
                                .padding(.top, 2)
        }
    }
}

private struct MarkdownFrontmatterCard: View {
    let items: [MarkdownFrontmatterItem]
    @State private var isExpanded = true

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "tag")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Text("文档信息（\(items.count)）")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
            }
            .buttonStyle(.plain)

            if isExpanded {
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(items) { item in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(item.key)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.secondary)
                                .frame(minWidth: 64, alignment: .leading)
                            Text(item.value)
                                .font(.caption)
                                .foregroundStyle(.primary)
                                                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color(.separator).opacity(0.35), lineWidth: 0.6)
        )
    }
}

private struct MarkdownCodeBlockCard: View {
    let language: String
    let code: String
    var allowCopy: Bool = false
    @State private var copied = false

    private var displayLanguage: String {
        let trimmed = language.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "代码" : trimmed
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(displayLanguage)
                    .font(.caption2.monospaced().weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer()
                if allowCopy {
                    Button {
                        UIPasteboard.general.string = code
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        copied = true
                        Task { @MainActor in
                            try? await Task.sleep(for: .seconds(1.5))
                            copied = false
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                                .font(.caption2.weight(.semibold))
                            Text(copied ? "已复制" : "复制")
                                .font(.caption2.weight(.medium))
                        }
                        .foregroundStyle(copied ? Color.green : Color.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("复制代码")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(Color(.tertiarySystemGroupedBackground).opacity(0.7))

            Divider()
                .opacity(0.5)

            ScrollView(.horizontal, showsIndicators: false) {
                Text(CodeSyntaxHighlighter.highlight(code, language: language))
                    .font(.system(.footnote, design: .monospaced))
                    .lineSpacing(3)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color(.separator).opacity(0.35), lineWidth: 0.6)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

private struct MarkdownBlockquoteView: View {
    let lines: [AttributedString]

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 2)
                .fill(Color.accentColor.opacity(0.45))
                .frame(width: 3)
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    if line.characters.isEmpty {
                        Color.clear.frame(height: 6)
                    } else {
                        Text(line)
                            .font(.subheadline)
                            .lineSpacing(4)
                            .foregroundStyle(.secondary)
                                                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(.vertical, 6)
            .padding(.trailing, 10)
        }
        .background(Color(.secondarySystemBackground).opacity(0.55), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

private struct MarkdownListItemView: View {
    let indentLevel: Int
    let marker: MarkdownListMarker
    let attributed: AttributedString

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            switch marker {
            case .bullet:
                Text(indentLevel == 0 ? "•" : (indentLevel == 1 ? "◦" : "▪"))
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 12, alignment: .center)
            case .ordered(let label):
                Text(label)
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 20, alignment: .trailing)
            case .task(let checked):
                Image(systemName: checked ? "checkmark.square.fill" : "square")
                    .font(.subheadline)
                    .foregroundStyle(checked ? Color.accentColor : Color.secondary)
                    .alignmentGuide(.firstTextBaseline) { d in d[.bottom] - 2 }
            }

            let isCheckedTask: Bool = {
                if case .task(let checked) = marker { return checked }
                return false
            }()

            Text(attributed)
                .lineSpacing(4)
                .font(.body)
                .foregroundStyle(isCheckedTask ? .secondary : .primary)
                .strikethrough(isCheckedTask, color: .secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.leading, CGFloat(indentLevel) * 16)
    }
}

private struct MarkdownTableCard: View {
    let headers: [AttributedString]
    let alignments: [MarkdownTableAlignment]
    let rows: [[AttributedString]]

    private func horizontalAlignment(for col: Int) -> Alignment {
        guard col < alignments.count else { return .leading }
        switch alignments[col] {
        case .leading: return .leading
        case .center: return .center
        case .trailing: return .trailing
        }
    }

    private func textAlignment(for col: Int) -> TextAlignment {
        guard col < alignments.count else { return .leading }
        switch alignments[col] {
        case .leading: return .leading
        case .center: return .center
        case .trailing: return .trailing
        }
    }

    private func columnWidth(for col: Int) -> CGFloat {
        let headerLen = col < headers.count ? headers[col].characters.count : 0
        var maxLen = headerLen
        for row in rows where col < row.count {
            maxLen = max(maxLen, row[col].characters.count)
        }
        let estimated = CGFloat(max(4, min(maxLen, 28))) * 9.5 + 24
        return min(max(estimated, 78), 240)
    }

    var body: some View {
        let colWidths = (0..<headers.count).map { columnWidth(for: $0) }
        ScrollView(.horizontal, showsIndicators: true) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 0) {
                    ForEach(0..<headers.count, id: \.self) { col in
                        Text(headers[col])
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.primary)
                            .multilineTextAlignment(textAlignment(for: col))
                                                        .padding(.horizontal, 10)
                            .padding(.vertical, 9)
                            .frame(width: colWidths[col], alignment: horizontalAlignment(for: col))
                        if col < headers.count - 1 {
                            Divider()
                        }
                    }
                }
                .background(Color(.tertiarySystemFill))

                ForEach(0..<rows.count, id: \.self) { rowIdx in
                    Divider()
                    HStack(spacing: 0) {
                        ForEach(0..<headers.count, id: \.self) { col in
                            let cellAttr = col < rows[rowIdx].count ? rows[rowIdx][col] : AttributedString("")
                            Text(cellAttr)
                                .font(.caption)
                                .foregroundStyle(.primary)
                                .multilineTextAlignment(textAlignment(for: col))
                                                                .padding(.horizontal, 10)
                                .padding(.vertical, 8)
                                .frame(width: colWidths[col], alignment: horizontalAlignment(for: col))
                            if col < headers.count - 1 {
                                Divider()
                            }
                        }
                    }
                    .background(rowIdx % 2 == 1 ? Color(.secondarySystemBackground).opacity(0.45) : Color.clear)
                }
            }
        }
        .background(Color(.systemBackground))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color(.separator).opacity(0.45), lineWidth: 0.7)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

private struct MarkdownImageBlockView: View {
    @Environment(AppStore.self) private var store
    let alt: String
    let source: String
    let workspaceContext: MarkdownWorkspaceContext?
    let onTapImage: ((UIImage, String) -> Void)?

    @State private var localImage: UIImage?
    @State private var didFailLocal = false
    @State private var isLoadingLocal = false

    private var remoteURL: URL? {
        let lower = source.lowercased()
        guard lower.hasPrefix("https://") || lower.hasPrefix("http://") else { return nil }
        return URL(string: source)
    }

    private var resolvedWorkspacePath: String? {
        guard let ctx = workspaceContext else { return nil }
        if source.lowercased().hasPrefix("http://") || source.lowercased().hasPrefix("https://") || source.lowercased().hasPrefix("data:") {
            return nil
        }
        let cleaned = source.removingPercentEncoding ?? source
        let baseDir = (ctx.currentFilePath as NSString).deletingLastPathComponent
        let joined: String
        if cleaned.hasPrefix("/") {
            joined = String(cleaned.dropFirst())
        } else if baseDir.isEmpty || baseDir == "." {
            joined = cleaned
        } else {
            joined = (baseDir as NSString).appendingPathComponent(cleaned)
        }
        return (joined as NSString).standardizingPath
    }

    var body: some View {
        Group {
            if let url = remoteURL {
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .success(let img):
                        VStack(alignment: .leading, spacing: 4) {
                            img
                                .resizable()
                                .scaledToFit()
                                .frame(maxWidth: .infinity)
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            if !alt.isEmpty {
                                Text(alt)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    case .failure:
                        placeholderCard(label: alt.isEmpty ? source : alt, icon: "photo.badge.exclamationmark")
                    default:
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(alt.isEmpty ? "正在加载图片…" : "正在加载「\(alt)」…")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
            } else if let uiImage = localImage {
                VStack(alignment: .leading, spacing: 4) {
                    Button {
                        onTapImage?(uiImage, alt.isEmpty ? source : alt)
                    } label: {
                        Image(uiImage: uiImage)
                            .resizable()
                            .scaledToFit()
                            .frame(maxWidth: .infinity)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(Color(.separator).opacity(0.3), lineWidth: 0.5)
                            )
                    }
                    .buttonStyle(.plain)
                    if !alt.isEmpty {
                        Text(alt)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
            } else if isLoadingLocal {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("正在读取图片…")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            } else if let ctx = workspaceContext, let relPath = resolvedWorkspacePath, !didFailLocal {
                Color.clear
                    .frame(height: 1)
                    .task(id: "\(ctx.workspacePath)|\(relPath)") {
                        await loadLocalImage(workspacePath: ctx.workspacePath, filePath: relPath)
                    }
            } else {
                placeholderCard(label: alt.isEmpty ? URL(fileURLWithPath: source).lastPathComponent : alt, icon: "photo")
            }
        }
    }

    private func placeholderCard(label: String, icon: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: icon)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Text(label.isEmpty ? "图片" : label)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
            Spacer()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func loadLocalImage(workspacePath: String, filePath: String) async {
        isLoadingLocal = true
        defer { isLoadingLocal = false }
        do {
            let payload = try await store.readWorkspaceFile(workspacePath: workspacePath, filePath: filePath)
            guard let b64 = payload.dataBase64,
                  let data = Data(base64Encoded: b64),
                  let image = UIImage(data: data)
            else {
                didFailLocal = true
                return
            }
            localImage = image
        } catch {
            didFailLocal = true
        }
    }
}
