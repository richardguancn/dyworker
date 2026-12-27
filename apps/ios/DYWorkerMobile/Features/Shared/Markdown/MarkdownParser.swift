import Foundation
import SwiftUI

struct MarkdownFrontmatterItem: Identifiable, Equatable {
    let id: Int
    let key: String
    let value: String
}

enum MarkdownTableAlignment: Equatable {
    case leading
    case center
    case trailing
}

enum MarkdownListMarker: Equatable {
    case bullet
    case ordered(String)
    case task(checked: Bool)
}

enum MarkdownBlock: Identifiable {
    case frontmatter(id: Int, items: [MarkdownFrontmatterItem])
    case heading(id: Int, level: Int, attributed: AttributedString)
    case paragraph(id: Int, attributed: AttributedString)
    case codeBlock(id: Int, language: String, code: String, isClosed: Bool)
    case blockquote(id: Int, lines: [AttributedString])
    case listItem(id: Int, indentLevel: Int, marker: MarkdownListMarker, attributed: AttributedString)
    case table(id: Int, headers: [AttributedString], alignments: [MarkdownTableAlignment], rows: [[AttributedString]])
    case thematicBreak(id: Int)
    case image(id: Int, alt: String, source: String)

    var id: Int {
        switch self {
        case .frontmatter(let id, _),
             .heading(let id, _, _),
             .paragraph(let id, _),
             .codeBlock(let id, _, _, _),
             .blockquote(let id, _),
             .listItem(let id, _, _, _),
             .table(let id, _, _, _),
             .thematicBreak(let id),
             .image(let id, _, _):
            return id
        }
    }
}

private final class CachedMarkdownResult {
    let blocks: [MarkdownBlock]
    init(_ blocks: [MarkdownBlock]) {
        self.blocks = blocks
    }
}

/// 统一 GFM Markdown 块级与行内解析器（带缓存），复用于会话消息与 `.md` 文件预览。
@MainActor
enum MarkdownParser {
    private static let headingRegex = try! NSRegularExpression(pattern: #"^(#{1,6})\s+(.*)$"#)
    private static let orderedListRegex = try! NSRegularExpression(pattern: #"^(\d+\.)\s+(.*)$"#)
    private static let unorderedListRegex = try! NSRegularExpression(pattern: #"^[-*+]\s+(.*)$"#)
    private static let taskPrefixRegex = try! NSRegularExpression(pattern: #"^\[([ xX])\]\s+(.*)$"#)
    private static let thematicBreakRegex = try! NSRegularExpression(pattern: #"^(?:-\s*){3,}$|^(?:\*\s*){3,}$|^(?:_\s*){3,}$"#)
    private static let fenceOpenRegex = try! NSRegularExpression(pattern: #"^(`{3,}|~{3,})(.*)$"#)
    private static let standaloneImageRegex = try! NSRegularExpression(pattern: #"^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$"#)
    private static let tableDelimiterCellRegex = try! NSRegularExpression(pattern: #"^:?-{1,}:?$"#)
    private static let frontmatterKVRegex = try! NSRegularExpression(pattern: #"^([A-Za-z0-9_\-\u4e00-\u9fa5]+)\s*:\s*(.*)$"#)

    private static let allowedSchemes: Set<String> = ["http", "https", "mailto"]

    private static let cache: NSCache<NSString, CachedMarkdownResult> = {
        let c = NSCache<NSString, CachedMarkdownResult>()
        c.countLimit = 200
        return c
    }()

    static func parse(_ raw: String, parseFrontmatter: Bool = false, cacheEnabled: Bool = true) -> [MarkdownBlock] {
        let cacheKey = "\(parseFrontmatter ? "1" : "0")|\(raw)" as NSString
        if cacheEnabled, let hit = cache.object(forKey: cacheKey) {
            return hit.blocks
        }
        let blocks = parseInternal(raw, parseFrontmatter: parseFrontmatter)
        if cacheEnabled {
            cache.setObject(CachedMarkdownResult(blocks), forKey: cacheKey)
        }
        return blocks
    }

    static func makeInlineAttributed(_ text: String) -> AttributedString {
        guard !text.isEmpty else { return AttributedString("") }
        var attr: AttributedString
        if let parsed = try? AttributedString(
            markdown: text,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) {
            attr = parsed
        } else {
            return AttributedString(text)
        }

        // 统一增强行内代码样式，并校验链接协议白名单
        let rangesAndActions = attr.runs.compactMap { run -> (Range<AttributedString.Index>, Bool, Bool)? in
            let isCode = run.inlinePresentationIntent?.contains(.code) == true
            let invalidLink: Bool
            if let url = run.link {
                let scheme = url.scheme?.lowercased() ?? ""
                invalidLink = !allowedSchemes.contains(scheme)
            } else {
                invalidLink = false
            }
            if !isCode && !invalidLink { return nil }
            return (run.range, isCode, invalidLink)
        }

        for (range, isCode, invalidLink) in rangesAndActions {
            if isCode {
                attr[range].font = .system(.subheadline, design: .monospaced)
                attr[range].backgroundColor = Color(.tertiarySystemFill)
            }
            if invalidLink {
                attr[range].link = nil
            }
        }
        return attr
    }

    private static func parseInternal(_ raw: String, parseFrontmatter: Bool) -> [MarkdownBlock] {
        let normalized = raw
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.components(separatedBy: "\n")

        var blocks: [MarkdownBlock] = []
        var nextId = 0
        var i = 0
        var paraBuf: [String] = []

        func allocId() -> Int {
            defer { nextId += 1 }
            return nextId
        }

        func flushPara() {
            guard !paraBuf.isEmpty else { return }
            let joined = paraBuf.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty {
                blocks.append(.paragraph(id: allocId(), attributed: makeInlineAttributed(joined)))
            }
            paraBuf.removeAll(keepingCapacity: true)
        }

        // 可选 YAML Frontmatter（仅用于 .md 文件预览）
        if parseFrontmatter, lines.first?.trimmingCharacters(in: .whitespaces) == "---" {
            if let (items, endIndex) = parseFrontmatterBlock(lines: lines) {
                blocks.append(.frontmatter(id: allocId(), items: items))
                i = endIndex + 1
            }
        }

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            // 1. 围栏代码块（支持 ``` 和 ~~~，容错流式未闭合）
            if let fence = matchFenceOpen(trimmed) {
                flushPara()
                var codeLines: [String] = []
                var didClose = false
                i += 1
                while i < lines.count {
                    let candidate = lines[i].trimmingCharacters(in: .whitespaces)
                    if isFenceClose(candidate, markerChar: fence.char, minLength: fence.length) {
                        didClose = true
                        i += 1
                        break
                    }
                    codeLines.append(lines[i])
                    i += 1
                }
                blocks.append(.codeBlock(id: allocId(), language: fence.language, code: codeLines.joined(separator: "\n"), isClosed: didClose))
                continue
            }

            // 2. 空行
            if trimmed.isEmpty {
                flushPara()
                i += 1
                continue
            }

            // 3. 水平分割线
            if isThematicBreak(trimmed) {
                flushPara()
                blocks.append(.thematicBreak(id: allocId()))
                i += 1
                continue
            }

            // 4. H1 - H6 标题
            if let heading = matchHeading(trimmed) {
                flushPara()
                blocks.append(.heading(id: allocId(), level: heading.level, attributed: makeInlineAttributed(heading.text)))
                i += 1
                continue
            }

            // 5. 独立图片行
            if let image = matchStandaloneImage(trimmed) {
                flushPara()
                blocks.append(.image(id: allocId(), alt: image.alt, source: image.source))
                i += 1
                continue
            }

            // 6. GFM 表格（需要表头行 + 紧随的分隔对齐行）
            if i + 1 < lines.count,
               let alignments = parseTableDelimiterRow(lines[i + 1]) {
                let rawHeaders = splitTableRow(trimmed)
                if rawHeaders.count == alignments.count && !rawHeaders.isEmpty {
                    flushPara()
                    let headers = rawHeaders.map { makeInlineAttributed($0) }
                    var rows: [[AttributedString]] = []
                    i += 2
                    while i < lines.count {
                        let rowTrimmed = lines[i].trimmingCharacters(in: .whitespaces)
                        if rowTrimmed.isEmpty || !rowTrimmed.contains("|") {
                            break
                        }
                        if matchFenceOpen(rowTrimmed) != nil || matchHeading(rowTrimmed) != nil {
                            break
                        }
                        var cells = splitTableRow(rowTrimmed)
                        if cells.count < alignments.count {
                            cells.append(contentsOf: Array(repeating: "", count: alignments.count - cells.count))
                        } else if cells.count > alignments.count {
                            cells = Array(cells.prefix(alignments.count))
                        }
                        rows.append(cells.map { makeInlineAttributed($0) })
                        i += 1
                    }
                    blocks.append(.table(id: allocId(), headers: headers, alignments: alignments, rows: rows))
                    continue
                }
            }

            // 7. 连续多行引用块
            if trimmed.hasPrefix(">") {
                flushPara()
                var quoteLines: [AttributedString] = []
                while i < lines.count {
                    let qt = lines[i].trimmingCharacters(in: .whitespaces)
                    guard qt.hasPrefix(">") else { break }
                    var content = String(qt.dropFirst())
                    if content.hasPrefix(" ") {
                        content = String(content.dropFirst())
                    }
                    quoteLines.append(makeInlineAttributed(content))
                    i += 1
                }
                blocks.append(.blockquote(id: allocId(), lines: quoteLines))
                continue
            }

            // 8. 多级有序 / 无序 / 任务列表
            if let listItem = matchListItem(line: line) {
                flushPara()
                blocks.append(.listItem(
                    id: allocId(),
                    indentLevel: listItem.indentLevel,
                    marker: listItem.marker,
                    attributed: makeInlineAttributed(listItem.text)
                ))
                i += 1
                continue
            }

            // 9. 普通段落
            paraBuf.append(line)
            i += 1
        }

        flushPara()
        return blocks
    }

    private static func parseFrontmatterBlock(lines: [String]) -> ([MarkdownFrontmatterItem], Int)? {
        guard lines.count >= 3 else { return nil }
        var closingIdx: Int?
        let upper = min(lines.count, 80)
        for idx in 1..<upper {
            let t = lines[idx].trimmingCharacters(in: .whitespaces)
            if t == "---" || t == "..." {
                closingIdx = idx
                break
            }
        }
        guard let end = closingIdx, end > 1 else { return nil }
        var items: [MarkdownFrontmatterItem] = []
        var id = 0
        for idx in 1..<end {
            let t = lines[idx].trimmingCharacters(in: .whitespaces)
            if t.isEmpty || t.hasPrefix("#") { continue }
            let ns = t as NSString
            guard let match = frontmatterKVRegex.firstMatch(in: t, range: NSRange(location: 0, length: ns.length)),
                  let keyRange = Range(match.range(at: 1), in: t),
                  let valRange = Range(match.range(at: 2), in: t)
            else {
                // 若存在无法按 key: value 解析的非空行，回退当作普通 Markdown 正文
                return nil
            }
            let key = String(t[keyRange]).trimmingCharacters(in: .whitespaces)
            let val = String(t[valRange])
                .trimmingCharacters(in: .whitespaces)
                .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            if !key.isEmpty && !val.isEmpty {
                items.append(MarkdownFrontmatterItem(id: id, key: key, value: val))
                id += 1
            }
        }
        guard !items.isEmpty else { return nil }
        return (items, end)
    }

    private static func matchFenceOpen(_ trimmed: String) -> (char: Character, length: Int, language: String)? {
        let ns = trimmed as NSString
        guard let match = fenceOpenRegex.firstMatch(in: trimmed, range: NSRange(location: 0, length: ns.length)),
              let markerRange = Range(match.range(at: 1), in: trimmed),
              let restRange = Range(match.range(at: 2), in: trimmed)
        else { return nil }
        let marker = String(trimmed[markerRange])
        guard let firstChar = marker.first else { return nil }
        let rest = String(trimmed[restRange]).trimmingCharacters(in: .whitespaces)
        // 反引号信息串内不能再包含反引号（避免误判行内代码如 ```foo```）
        if firstChar == "`" && rest.contains("`") { return nil }
        let lang = rest.split(whereSeparator: { $0.isWhitespace }).first.map(String.init) ?? ""
        return (firstChar, marker.count, lang)
    }

    private static func isFenceClose(_ trimmed: String, markerChar: Character, minLength: Int) -> Bool {
        guard !trimmed.isEmpty else { return false }
        var count = 0
        for ch in trimmed {
            if ch == markerChar {
                count += 1
            } else {
                return false
            }
        }
        return count >= minLength
    }

    private static func isThematicBreak(_ trimmed: String) -> Bool {
        let ns = trimmed as NSString
        return thematicBreakRegex.firstMatch(in: trimmed, range: NSRange(location: 0, length: ns.length)) != nil
    }

    private static func matchHeading(_ trimmed: String) -> (level: Int, text: String)? {
        let ns = trimmed as NSString
        guard let match = headingRegex.firstMatch(in: trimmed, range: NSRange(location: 0, length: ns.length)),
              let hashesRange = Range(match.range(at: 1), in: trimmed),
              let bodyRange = Range(match.range(at: 2), in: trimmed)
        else { return nil }
        let level = trimmed[hashesRange].count
        let body = String(trimmed[bodyRange]).trimmingCharacters(in: .whitespaces)
        return (level, body)
    }

    private static func matchStandaloneImage(_ trimmed: String) -> (alt: String, source: String)? {
        let ns = trimmed as NSString
        guard let match = standaloneImageRegex.firstMatch(in: trimmed, range: NSRange(location: 0, length: ns.length)),
              let altRange = Range(match.range(at: 1), in: trimmed),
              let srcRange = Range(match.range(at: 2), in: trimmed)
        else { return nil }
        return (String(trimmed[altRange]), String(trimmed[srcRange]))
    }

    private static func matchListItem(line: String) -> (indentLevel: Int, marker: MarkdownListMarker, text: String)? {
        var spaces = 0
        var idx = line.startIndex
        while idx < line.endIndex {
            let ch = line[idx]
            if ch == " " {
                spaces += 1
            } else if ch == "\t" {
                spaces += 2
            } else {
                break
            }
            idx = line.index(after: idx)
        }
        let indentLevel = min(spaces / 2, 4)
        let content = String(line[idx...])
        let ns = content as NSString

        if let match = unorderedListRegex.firstMatch(in: content, range: NSRange(location: 0, length: ns.length)),
           let bodyRange = Range(match.range(at: 1), in: content) {
            let body = String(content[bodyRange])
            let bodyNS = body as NSString
            if let taskMatch = taskPrefixRegex.firstMatch(in: body, range: NSRange(location: 0, length: bodyNS.length)),
               let flagRange = Range(taskMatch.range(at: 1), in: body),
               let taskBodyRange = Range(taskMatch.range(at: 2), in: body) {
                let checked = body[flagRange].lowercased() == "x"
                return (indentLevel, .task(checked: checked), String(body[taskBodyRange]))
            }
            return (indentLevel, .bullet, body)
        }

        if let match = orderedListRegex.firstMatch(in: content, range: NSRange(location: 0, length: ns.length)),
           let markerRange = Range(match.range(at: 1), in: content),
           let bodyRange = Range(match.range(at: 2), in: content) {
            return (indentLevel, .ordered(String(content[markerRange])), String(content[bodyRange]))
        }

        return nil
    }

    private static func splitTableRow(_ line: String) -> [String] {
        var s = line.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("|") {
            s.removeFirst()
        }
        if s.hasSuffix("|") && !s.hasSuffix("\\|") {
            s.removeLast()
        }
        var cells: [String] = []
        var buf = ""
        var escaping = false
        for ch in s {
            if escaping {
                if ch == "|" {
                    buf.append("|")
                } else {
                    buf.append("\\")
                    buf.append(ch)
                }
                escaping = false
                continue
            }
            if ch == "\\" {
                escaping = true
                continue
            }
            if ch == "|" {
                cells.append(buf.trimmingCharacters(in: .whitespaces))
                buf.removeAll(keepingCapacity: true)
                continue
            }
            buf.append(ch)
        }
        if escaping {
            buf.append("\\")
        }
        cells.append(buf.trimmingCharacters(in: .whitespaces))
        return cells
    }

    private static func parseTableDelimiterRow(_ line: String) -> [MarkdownTableAlignment]? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.contains("|") && trimmed.contains("-") else { return nil }
        let rawCells = splitTableRow(trimmed)
        guard !rawCells.isEmpty else { return nil }
        var alignments: [MarkdownTableAlignment] = []
        for cell in rawCells {
            let ns = cell as NSString
            guard tableDelimiterCellRegex.firstMatch(in: cell, range: NSRange(location: 0, length: ns.length)) != nil else {
                return nil
            }
            let startsColon = cell.hasPrefix(":")
            let endsColon = cell.hasSuffix(":")
            if startsColon && endsColon {
                alignments.append(.center)
            } else if endsColon {
                alignments.append(.trailing)
            } else {
                alignments.append(.leading)
            }
        }
        return alignments
    }
}
