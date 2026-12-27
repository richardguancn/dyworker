import SwiftUI

enum FilePreviewCategory: Equatable {
    case markdown
    case echarts
    case html
    case pdf
    case image
    case svg
    case spreadsheetText(delimiter: Character)
    case json
    case code(language: String)
    case plainText
    case office
    case audio
    case video
    case binaryFallback

    var displayLabel: String {
        switch self {
        case .markdown: return "Markdown"
        case .echarts: return "ECharts 报表"
        case .html: return "HTML 网页"
        case .pdf: return "PDF 文档"
        case .image: return "图片"
        case .svg: return "SVG 矢量图"
        case .spreadsheetText(let delim): return delim == "\t" ? "TSV 表格" : "CSV 表格"
        case .json: return "JSON"
        case .code(let lang): return lang.isEmpty ? "代码" : lang.uppercased()
        case .plainText: return "文本"
        case .office: return "Office 文档"
        case .audio: return "音频"
        case .video: return "视频"
        case .binaryFallback: return "文件"
        }
    }

    var iconName: String {
        switch self {
        case .markdown: return "doc.richtext"
        case .echarts: return "chart.xyaxis.line"
        case .html: return "globe"
        case .pdf: return "doc.richtext.fill"
        case .image, .svg: return "photo.fill"
        case .spreadsheetText: return "tablecells.fill"
        case .json: return "curlybraces"
        case .code: return "chevron.left.forwardslash.chevron.right"
        case .plainText: return "doc.text.fill"
        case .office: return "doc.fill"
        case .audio: return "waveform"
        case .video: return "play.rectangle.fill"
        case .binaryFallback: return "doc"
        }
    }

    var iconColor: Color {
        switch self {
        case .markdown: return .indigo
        case .echarts: return .mint
        case .html: return .orange
        case .pdf: return .red
        case .image, .svg: return .teal
        case .spreadsheetText: return .green
        case .json: return .brown
        case .code: return .blue
        case .plainText: return .secondary
        case .office: return .blue
        case .audio: return .pink
        case .video: return .purple
        case .binaryFallback: return .secondary
        }
    }

    var supportsSourceToggle: Bool {
        switch self {
        case .markdown, .echarts, .html, .svg, .spreadsheetText:
            return true
        default:
            return false
        }
    }

    static func detect(fileName: String, mimeType: String = "", isBinary: Bool = false) -> FilePreviewCategory {
        let ext = (fileName as NSString).pathExtension.lowercased()
        let mime = mimeType.lowercased()

        // 1. 优先按扩展名精准判定
        switch ext {
        case "md", "markdown", "mdown", "mdx":
            return .markdown
        case "echarts":
            return .echarts
        case "html", "htm", "xhtml":
            return .html
        case "pdf":
            return .pdf
        case "svg":
            return .svg
        case "png", "jpg", "jpeg", "webp", "gif", "heic", "heif", "bmp", "ico", "tiff", "tif", "avif":
            return .image
        case "csv":
            return .spreadsheetText(delimiter: ",")
        case "tsv":
            return .spreadsheetText(delimiter: "\t")
        case "json":
            return .json
        case "jsonl", "ndjson":
            return .code(language: "json")
        case "doc", "docx", "docm", "xls", "xlsx", "xlsm", "ppt", "pptx", "pptm", "rtf", "pages", "numbers", "key":
            return .office
        case "mp3", "wav", "m4a", "aac", "ogg", "flac", "caf":
            return .audio
        case "mp4", "mov", "m4v":
            return .video
        case "swift", "js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts",
             "py", "css", "scss", "less", "xml", "yaml", "yml", "toml",
             "ini", "conf", "sql", "sh", "bash", "zsh", "go", "rs",
             "java", "kt", "c", "h", "cpp", "cc", "hpp", "m", "mm":
            return .code(language: ext)
        case "txt", "log", "env", "gitignore", "editorconfig":
            return .plainText
        default:
            break
        }

        // 2. 退化按 MIME 类型判定
        if mime == "application/pdf" { return .pdf }
        if mime == "image/svg+xml" { return .svg }
        if mime.hasPrefix("image/") { return .image }
        if mime == "text/markdown" { return .markdown }
        if mime == "text/html" { return .html }
        if mime == "text/csv" { return .spreadsheetText(delimiter: ",") }
        if mime == "text/tab-separated-values" { return .spreadsheetText(delimiter: "\t") }
        if mime == "application/json" { return .json }
        if mime.hasPrefix("audio/") { return .audio }
        if mime.hasPrefix("video/") { return .video }
        if mime.contains("officedocument") || mime == "application/msword" || mime == "application/vnd.ms-excel" || mime == "application/vnd.ms-powerpoint" || mime == "application/rtf" {
            return .office
        }
        if mime.hasPrefix("text/") { return .plainText }

        return isBinary ? .binaryFallback : .plainText
    }

    static func iconInfo(for fileName: String, isDirectory: Bool) -> (symbol: String, color: Color) {
        if isDirectory {
            return ("folder.fill", .blue)
        }
        let ext = (fileName as NSString).pathExtension.lowercased()
        switch ext {
        case "zip", "tar", "gz", "rar", "7z":
            return ("doc.zipper", .orange)
        default:
            let category = detect(fileName: fileName)
            return (category.iconName, category.iconColor)
        }
    }
}
