import AVKit
import QuickLook
import SwiftUI
import UIKit

// MARK: - 可缩放图片预览器

struct ZoomableImagePreviewView: View {
    let data: Data
    var fileName: String = ""

    @State private var image: UIImage?
    @State private var scale: CGFloat = 1.0
    @State private var baseScale: CGFloat = 1.0

    private var metaText: String {
        var parts: [String] = []
        if let cg = image?.cgImage {
            parts.append("\(cg.width) × \(cg.height)")
        } else if let img = image {
            parts.append("\(Int(img.size.width)) × \(Int(img.size.height))")
        }
        parts.append(ByteCountFormatter.string(fromByteCount: Int64(data.count), countStyle: .file))
        return parts.joined(separator: " · ")
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            Color(.systemBackground).ignoresSafeArea()

            if let uiImage = image {
                GeometryReader { proxy in
                    ScrollView([.horizontal, .vertical], showsIndicators: false) {
                        Image(uiImage: uiImage)
                            .resizable()
                            .scaledToFit()
                            .frame(
                                width: max(proxy.size.width, proxy.size.width * scale),
                                height: max(proxy.size.height, proxy.size.height * scale)
                            )
                            .gesture(
                                MagnifyGesture()
                                    .onChanged { value in
                                        let next = baseScale * value.magnification
                                        scale = min(max(next, 1.0), 5.0)
                                    }
                                    .onEnded { _ in
                                        baseScale = scale
                                    }
                            )
                            .onTapGesture(count: 2) {
                                withAnimation(.spring(duration: 0.24)) {
                                    if scale > 1.2 {
                                        scale = 1.0
                                        baseScale = 1.0
                                    } else {
                                        scale = 2.5
                                        baseScale = 2.5
                                    }
                                }
                            }
                    }
                }

                Text(metaText)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(.ultraThinMaterial, in: Capsule())
                    .padding(.bottom, 12)
            } else {
                ContentUnavailableView(
                    "无法解码图片",
                    systemImage: "photo.badge.exclamationmark",
                    description: Text(fileName.isEmpty ? "图片格式可能已损坏或不受支持。" : "无法解析 \(fileName)。")
                )
            }
        }
        .onAppear {
            if image == nil {
                image = UIImage(data: data)
            }
        }
    }
}

// MARK: - CSV / TSV 原生数据表格预览器

struct DelimitedTablePreviewView: View {
    let text: String
    let delimiter: Character
    var allowCopy: Bool = false

    private static let maxRows = 2_000

    @State private var searchText = ""
    @State private var headers: [String] = []
    @State private var rows: [[String]] = []
    @State private var wasTruncated = false
    @State private var copiedHint: String?

    private var filteredRows: [[String]] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return rows }
        return rows.filter { row in
            row.contains { $0.lowercased().contains(q) }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    TextField("筛选表格行…", text: $searchText)
                        .font(.subheadline)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if !searchText.isEmpty {
                        Button {
                            searchText = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                HStack(spacing: 8) {
                    Text("\(filteredRows.count) 行 × \(headers.count) 列")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                    if wasTruncated {
                        Text("（仅显示前 \(Self.maxRows) 行）")
                            .font(.caption2)
                            .foregroundStyle(.orange)
                    }
                    Spacer()
                    if let hint = copiedHint {
                        Text(hint)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(.green)
                    } else {
                        Text(allowCopy ? "点击单元格可复制" : "仅预览（已禁用复制）")
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(.bar)

            Divider()

            if headers.isEmpty {
                ContentUnavailableView("空表格", systemImage: "tablecells", description: Text("未解析出有效数据行。"))
            } else {
                let colWidths = computeColumnWidths()
                ScrollView([.horizontal, .vertical], showsIndicators: true) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        // 表头行
                        HStack(spacing: 0) {
                            Text("#")
                                .font(.caption2.monospacedDigit().weight(.semibold))
                                .foregroundStyle(.secondary)
                                .frame(width: 44, alignment: .center)
                                .padding(.vertical, 9)
                            Divider()
                            ForEach(0..<headers.count, id: \.self) { col in
                                Text(headers[col])
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(2)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 9)
                                    .frame(width: colWidths[col], alignment: .leading)
                                if col < headers.count - 1 {
                                    Divider()
                                }
                            }
                        }
                        .background(Color(.tertiarySystemFill))

                        Divider()

                        ForEach(Array(filteredRows.enumerated()), id: \.offset) { rowIdx, row in
                            HStack(spacing: 0) {
                                Text("\(rowIdx + 1)")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(.tertiary)
                                    .frame(width: 44, alignment: .center)
                                    .padding(.vertical, 8)
                                Divider()
                                ForEach(0..<headers.count, id: \.self) { col in
                                    let val = col < row.count ? row[col] : ""
                                    Button {
                                        guard allowCopy, !val.isEmpty else { return }
                                        UIPasteboard.general.string = val
                                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                        copiedHint = "已复制单元格"
                                        Task { @MainActor in
                                            try? await Task.sleep(for: .seconds(1.2))
                                            copiedHint = nil
                                        }
                                    } label: {
                                        Text(val.isEmpty ? " " : val)
                                            .font(.caption)
                                            .foregroundStyle(.primary)
                                            .lineLimit(3)
                                            .padding(.horizontal, 10)
                                            .padding(.vertical, 8)
                                            .frame(width: colWidths[col], alignment: .leading)
                                    }
                                    .buttonStyle(.plain)
                                    if col < headers.count - 1 {
                                        Divider()
                                    }
                                }
                            }
                            .background(rowIdx % 2 == 1 ? Color(.secondarySystemBackground).opacity(0.45) : Color.clear)
                            Divider()
                        }
                    }
                }
            }
        }
        .onAppear {
            parseTable()
        }
    }

    private func computeColumnWidths() -> [CGFloat] {
        (0..<headers.count).map { col in
            var maxLen = headers[col].count
            for row in rows.prefix(50) where col < row.count {
                maxLen = max(maxLen, row[col].count)
            }
            let raw = CGFloat(max(4, min(maxLen, 32))) * 8.5 + 24
            return min(max(raw, 88), 260)
        }
    }

    private func parseTable() {
        let result = Self.parseDelimited(text, delimiter: delimiter, maxRows: Self.maxRows)
        guard let first = result.rows.first else {
            headers = []
            rows = []
            wasTruncated = false
            return
        }
        headers = first
        rows = Array(result.rows.dropFirst())
        wasTruncated = result.truncated
    }

    /// 轻量 RFC 4180 解析器：支持引号包裹字段、内嵌换行与双引号转义 `""`。
    static func parseDelimited(_ raw: String, delimiter: Character, maxRows: Int) -> (rows: [[String]], truncated: Bool) {
        var rows: [[String]] = []
        var currentRow: [String] = []
        var field = ""
        var inQuotes = false
        var truncated = false
        let chars = Array(raw)
        var i = 0

        func finishRow() {
            currentRow.append(field)
            field = ""
            if currentRow.count > 1 || !(currentRow.first ?? "").isEmpty {
                rows.append(currentRow)
            }
            currentRow = []
        }

        while i < chars.count {
            let ch = chars[i]
            if inQuotes {
                if ch == "\"" {
                    if i + 1 < chars.count && chars[i + 1] == "\"" {
                        field.append("\"")
                        i += 2
                        continue
                    } else {
                        inQuotes = false
                    }
                } else {
                    field.append(ch)
                }
            } else {
                if ch == "\"" && field.isEmpty {
                    inQuotes = true
                } else if ch == delimiter {
                    currentRow.append(field)
                    field = ""
                } else if ch == "\r" {
                    finishRow()
                    if i + 1 < chars.count && chars[i + 1] == "\n" {
                        i += 1
                    }
                    if rows.count >= maxRows + 1 {
                        truncated = true
                        break
                    }
                } else if ch == "\n" {
                    finishRow()
                    if rows.count >= maxRows + 1 {
                        truncated = true
                        break
                    }
                } else {
                    field.append(ch)
                }
            }
            i += 1
        }
        if !truncated && (!field.isEmpty || !currentRow.isEmpty) {
            finishRow()
        }
        return (rows, truncated)
    }
}

// MARK: - 代码 / JSON / 纯文本预览器

struct CodeTextPreviewView: View {
    let text: String
    let language: String
    var allowJSONPrettyToggle: Bool = false
    var allowCopy: Bool = false

    private static let heavyTextThreshold = 100_000

    @State private var prettyJSON = true
    @State private var wrapLines = true
    @State private var showLineNumbers = false
    @State private var copied = false

    private var isLargeText: Bool {
        text.utf8.count > Self.heavyTextThreshold
    }

    private var formattedJSONResult: (content: String, valid: Bool) {
        guard allowJSONPrettyToggle,
              let data = text.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data),
              let prettyData = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys]),
              let prettyStr = String(data: prettyData, encoding: .utf8)
        else {
            return (text, false)
        }
        return (prettyStr, true)
    }

    private var displayedText: String {
        if allowJSONPrettyToggle && prettyJSON && !isLargeText {
            return formattedJSONResult.content
        }
        return text
    }

    private var lineCount: Int {
        guard !displayedText.isEmpty else { return 0 }
        return displayedText.reduce(1) { $1 == "\n" ? $0 + 1 : $0 }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text("\(lineCount) 行 · \(ByteCountFormatter.string(fromByteCount: Int64(text.utf8.count), countStyle: .file))")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)

                Spacer()

                if allowJSONPrettyToggle && !isLargeText {
                    Button(prettyJSON ? "原始" : "美化") {
                        prettyJSON.toggle()
                    }
                    .font(.caption2.weight(.medium))
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                }

                if !isLargeText {
                    Button {
                        showLineNumbers.toggle()
                    } label: {
                        Text("行号")
                            .font(.caption2.weight(.medium))
                    }
                    .buttonStyle(.bordered)
                    .tint(showLineNumbers ? .accentColor : .secondary)
                    .controlSize(.mini)
                }

                Button {
                    wrapLines.toggle()
                } label: {
                    Text(wrapLines ? "换行" : "横向")
                        .font(.caption2.weight(.medium))
                }
                .buttonStyle(.bordered)
                .controlSize(.mini)

                if allowCopy {
                    Button {
                        UIPasteboard.general.string = displayedText
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        copied = true
                        Task { @MainActor in
                            try? await Task.sleep(for: .seconds(1.5))
                            copied = false
                        }
                    } label: {
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(copied ? Color.green : Color.primary)
                    }
                    .accessibilityLabel("复制全文")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(.bar)

            Divider()

            if isLargeText {
                ScrollView(wrapLines ? [.vertical] : [.horizontal, .vertical]) {
                    Text(displayedText)
                        .font(.system(.footnote, design: .monospaced))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                }
            } else if showLineNumbers {
                let lines = displayedText.components(separatedBy: "\n")
                ScrollView(wrapLines ? [.vertical] : [.horizontal, .vertical]) {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(lines.enumerated()), id: \.offset) { idx, line in
                            HStack(alignment: .top, spacing: 10) {
                                Text("\(idx + 1)")
                                    .font(.system(.caption2, design: .monospaced).monospacedDigit())
                                    .foregroundStyle(.tertiary)
                                    .frame(minWidth: 32, alignment: .trailing)
                                Text(CodeSyntaxHighlighter.highlight(line, language: language))
                                    .font(.system(.footnote, design: .monospaced))
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                    .padding(12)
                }
            } else {
                ScrollView(wrapLines ? [.vertical] : [.horizontal, .vertical]) {
                    Text(CodeSyntaxHighlighter.highlight(displayedText, language: language))
                        .font(.system(.footnote, design: .monospaced))
                        .lineSpacing(3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                }
            }
        }
        .onAppear {
            if isLargeText {
                prettyJSON = false
                showLineNumbers = false
            }
        }
    }
}

// MARK: - 原生音视频播放器

struct MediaPlayerPreviewView: View {
    let url: URL
    let fileName: String
    let isAudio: Bool

    @State private var player: AVPlayer?

    var body: some View {
        VStack(spacing: 20) {
            if isAudio {
                Spacer()
                Image(systemName: "waveform.circle.fill")
                    .font(.system(size: 76))
                    .foregroundStyle(Color.pink.opacity(0.85))
                Text(fileName)
                    .font(.headline)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                if let player {
                    VideoPlayer(player: player)
                        .frame(height: 64)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .padding(.horizontal, 24)
                }
                Spacer()
            } else {
                if let player {
                    VideoPlayer(player: player)
                        .ignoresSafeArea(edges: .bottom)
                } else {
                    DYWorkerLoadingState("正在准备播放…")
                }
            }
        }
        .onAppear {
            if player == nil {
                player = AVPlayer(url: url)
            }
        }
        .onDisappear {
            player?.pause()
        }
    }
}

// MARK: - 优化后的 QuickLook 预览包装器

struct NativeQuickLookView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ uiViewController: QLPreviewController, context: Context) {
        if context.coordinator.url != url {
            context.coordinator.url = url
            uiViewController.reloadData()
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(url: url)
    }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        var url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
            url as NSURL
        }
    }
}
