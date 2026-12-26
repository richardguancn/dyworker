import Foundation
import SwiftUI
import UIKit

/// 零第三方依赖的轻量正则语法高亮器，复用于 Markdown 代码块与代码/JSON 文件预览。
enum CodeSyntaxHighlighter {
    private final class HighlightCacheBox {
        let attributed: AttributedString
        init(_ attributed: AttributedString) {
            self.attributed = attributed
        }
    }

    private static let maxChars = 80_000
    private static let maxLines = 2_000

    private static let cache: NSCache<NSString, HighlightCacheBox> = {
        let c = NSCache<NSString, HighlightCacheBox>()
        c.countLimit = 120
        return c
    }()

    private enum TokenKind {
        case comment
        case string
        case key
        case keyword
        case number
        case type
        case tag
        case attribute

        var color: UIColor {
            switch self {
            case .comment: return .secondaryLabel
            case .string: return .systemGreen
            case .key: return .systemBlue
            case .keyword: return .systemPurple
            case .number: return .systemOrange
            case .type: return .systemTeal
            case .tag: return .systemPink
            case .attribute: return .systemIndigo
            }
        }
    }

    private struct Rule {
        let regex: NSRegularExpression
        let kind: TokenKind
        let groupIndex: Int
    }

    private static func makeRule(_ pattern: String, _ kind: TokenKind, options: NSRegularExpression.Options = [], groupIndex: Int = 0) -> Rule? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: options) else { return nil }
        return Rule(regex: regex, kind: kind, groupIndex: groupIndex)
    }

    private static func normalizedLanguage(_ raw: String) -> String {
        switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "swift":
            return "swift"
        case "js", "jsx", "mjs", "cjs", "javascript":
            return "js"
        case "ts", "tsx", "mts", "cts", "typescript":
            return "ts"
        case "py", "python":
            return "python"
        case "json", "jsonl", "ndjson":
            return "json"
        case "html", "htm", "xhtml", "xml", "svg":
            return "html"
        case "css", "scss", "less":
            return "css"
        case "sh", "bash", "zsh", "shell":
            return "bash"
        case "sql":
            return "sql"
        case "go", "golang":
            return "go"
        case "rs", "rust":
            return "rust"
        case "java", "kt", "kotlin":
            return "java"
        case "c", "h", "cpp", "cc", "cxx", "hpp", "m", "mm", "objc":
            return "c"
        case "yml", "yaml", "toml", "ini", "conf", "properties":
            return "config"
        default:
            return ""
        }
    }

    private static let rulesCache: [String: [Rule]] = buildAllRules()

    private static func buildAllRules() -> [String: [Rule]] {
        var map: [String: [Rule]] = [:]

        let cLikeComment = makeRule(#"//[^\n]*|/\*[\s\S]*?\*/"#, .comment)
        let hashComment = makeRule(#"#[^\n]*"#, .comment)
        let sqlComment = makeRule(#"--[^\n]*|/\*[\s\S]*?\*/"#, .comment)
        let doubleString = makeRule(#""(?:\\.|[^"\\\n])*""#, .string)
        let singleString = makeRule(#"'(?:\\.|[^'\\\n])*'"#, .string)
        let backtickString = makeRule(#"`(?:\\.|[^`\\])*`"#, .string)
        let numberRule = makeRule(#"\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b"#, .number)
        let typeRule = makeRule(#"\b[A-Z][A-Za-z0-9_]*\b"#, .type)

        // Swift
        map["swift"] = [
            cLikeComment,
            makeRule(#""""[\s\S]*?""""#, .string),
            doubleString,
            makeRule(#"\b(?:import|struct|class|enum|protocol|extension|func|let|var|private|fileprivate|internal|public|open|static|final|override|mutating|init|deinit|return|guard|if|else|switch|case|default|for|in|while|repeat|break|continue|throw|throws|rethrows|try|catch|do|async|await|actor|some|any|where|self|Self|super|nil|true|false|as|is|weak|unowned|lazy|inout|defer|associatedtype|typealias)\b"#, .keyword),
            makeRule(#"@[A-Za-z_][A-Za-z0-9_]*"#, .attribute),
            typeRule,
            numberRule,
        ].compactMap { $0 }

        // JavaScript / TypeScript
        let jsKeywords = makeRule(#"\b(?:import|export|from|default|const|let|var|function|return|async|await|class|extends|implements|interface|type|enum|namespace|new|this|super|if|else|switch|case|break|continue|for|of|in|while|do|try|catch|finally|throw|typeof|instanceof|void|null|undefined|true|false|as|readonly|public|private|protected|static|abstract)\b"#, .keyword)
        let jsRules = [cLikeComment, backtickString, doubleString, singleString, jsKeywords, typeRule, numberRule].compactMap { $0 }
        map["js"] = jsRules
        map["ts"] = jsRules

        // Python
        map["python"] = [
            hashComment,
            makeRule(#""""[\s\S]*?"""|'''[\s\S]*?'''"#, .string),
            doubleString,
            singleString,
            makeRule(#"\b(?:import|from|as|def|class|return|yield|lambda|pass|break|continue|if|elif|else|for|in|while|try|except|finally|raise|with|async|await|and|or|not|is|None|True|False|global|nonlocal|assert|del)\b"#, .keyword),
            makeRule(#"@[A-Za-z_][A-Za-z0-9_.]*"#, .attribute),
            numberRule,
        ].compactMap { $0 }

        // JSON
        map["json"] = [
            makeRule(#""(?:\\.|[^"\\\n])*"(?=\s*:)"#, .key),
            doubleString,
            makeRule(#"\b(?:true|false|null)\b"#, .keyword),
            makeRule(#"-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b"#, .number),
        ].compactMap { $0 }

        // HTML / XML / SVG
        map["html"] = [
            makeRule(#"<!--[\s\S]*?-->"#, .comment),
            doubleString,
            singleString,
            makeRule(#"</?[A-Za-z][A-Za-z0-9:-]*"#, .tag),
            makeRule(#"/?>"#, .tag),
            makeRule(#"\s([A-Za-z_:][A-Za-z0-9_.:-]*)(?=\s*=)"#, .attribute, groupIndex: 1),
        ].compactMap { $0 }

        // CSS
        map["css"] = [
            makeRule(#"/\*[\s\S]*?\*/"#, .comment),
            doubleString,
            singleString,
            makeRule(#"@[a-z-]+"#, .keyword),
            makeRule(#"(?:^|\n|\s)([.#][A-Za-z_-][A-Za-z0-9_-]*)"#, .tag, groupIndex: 1),
            makeRule(#"([a-z-]+)(?=\s*:)"#, .key, groupIndex: 1),
            makeRule(#"#[0-9a-fA-F]{3,8}\b"#, .number),
            numberRule,
        ].compactMap { $0 }

        // Bash / Shell
        map["bash"] = [
            hashComment,
            doubleString,
            singleString,
            makeRule(#"\$\{?[A-Za-z_][A-Za-z0-9_]*\}?"#, .attribute),
            makeRule(#"\b(?:if|then|elif|else|fi|for|in|do|done|while|until|case|esac|function|return|exit|export|local|readonly|source|echo|cd|ls|cp|mv|rm|mkdir|grep|sed|awk|cat|curl|chmod|sudo|git|npm|node|python3|xcodebuild)\b"#, .keyword),
            numberRule,
        ].compactMap { $0 }

        // SQL
        map["sql"] = [
            sqlComment,
            singleString,
            doubleString,
            makeRule(#"\b(?:SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|INDEX|DROP|ALTER|JOIN|LEFT|RIGHT|INNER|OUTER|ON|GROUP|BY|ORDER|ASC|DESC|LIMIT|OFFSET|AS|AND|OR|NOT|NULL|IS|IN|EXISTS|DISTINCT|COUNT|SUM|AVG|MAX|MIN|CASE|WHEN|THEN|ELSE|END|HAVING|UNION|ALL|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT)\b"#, .keyword, options: [.caseInsensitive]),
            numberRule,
        ].compactMap { $0 }

        // Go
        map["go"] = [
            cLikeComment,
            backtickString,
            doubleString,
            makeRule(#"\b(?:package|import|func|var|const|type|struct|interface|map|chan|go|defer|return|if|else|switch|case|default|select|for|range|break|continue|fallthrough|nil|true|false|make|new|len|cap|append)\b"#, .keyword),
            typeRule,
            numberRule,
        ].compactMap { $0 }

        // Rust
        map["rust"] = [
            cLikeComment,
            doubleString,
            makeRule(#"\b(?:fn|let|mut|const|static|struct|enum|trait|impl|for|in|while|loop|if|else|match|return|break|continue|use|mod|pub|crate|super|self|Self|where|async|await|move|ref|unsafe|extern|as|true|false|Some|None|Ok|Err)\b"#, .keyword),
            typeRule,
            numberRule,
        ].compactMap { $0 }

        // Java / Kotlin
        map["java"] = [
            cLikeComment,
            doubleString,
            makeRule(#"\b(?:package|import|public|private|protected|static|final|abstract|class|interface|enum|extends|implements|new|this|super|return|if|else|switch|case|default|for|while|do|break|continue|try|catch|finally|throw|throws|void|boolean|int|long|double|float|byte|char|null|true|false|val|var|fun|object|when|override|data|sealed|companion)\b"#, .keyword),
            makeRule(#"@[A-Za-z_][A-Za-z0-9_]*"#, .attribute),
            typeRule,
            numberRule,
        ].compactMap { $0 }

        // C / C++ / Objective-C
        map["c"] = [
            cLikeComment,
            doubleString,
            singleString,
            makeRule(#"^\s*#[A-Za-z_]+"#, .attribute, options: [.anchorsMatchLines]),
            makeRule(#"\b(?:if|else|for|while|do|switch|case|default|break|continue|return|struct|union|enum|typedef|const|static|extern|volatile|void|char|short|int|long|float|double|signed|unsigned|bool|true|false|nullptr|NULL|sizeof|class|public|private|protected|template|typename|namespace|using|auto|virtual|override)\b"#, .keyword),
            numberRule,
        ].compactMap { $0 }

        // YAML / TOML / INI / conf
        map["config"] = [
            makeRule(#"[#;][^\n]*"#, .comment),
            doubleString,
            singleString,
            makeRule(#"^\s*\[[^\]]+\]"#, .tag, options: [.anchorsMatchLines]),
            makeRule(#"^(\s*[A-Za-z0-9_.-]+)(?=\s*[:=])"#, .key, options: [.anchorsMatchLines], groupIndex: 1),
            makeRule(#"\b(?:true|false|yes|no|on|off|null)\b"#, .keyword, options: [.caseInsensitive]),
            numberRule,
        ].compactMap { $0 }

        return map
    }

    static func highlight(_ code: String, language: String) -> AttributedString {
        guard !code.isEmpty else { return AttributedString("") }

        let langKey = normalizedLanguage(language)
        guard !langKey.isEmpty, let rules = rulesCache[langKey], !rules.isEmpty else {
            return AttributedString(code)
        }

        // 性能保护：超大代码块/文件直接跳过词法着色
        if code.count > maxChars {
            return AttributedString(code)
        }
        var newlineCount = 0
        for ch in code where ch == "\n" {
            newlineCount += 1
            if newlineCount > maxLines {
                return AttributedString(code)
            }
        }

        let cacheKey = "\(langKey)|\(code.hashValue)|\(code.count)" as NSString
        if let hit = cache.object(forKey: cacheKey), String(hit.attributed.characters) == code {
            return hit.attributed
        }

        let nsString = code as NSString
        let fullRange = NSRange(location: 0, length: nsString.length)
        let mutable = NSMutableAttributedString(string: code)
        var occupied = IndexSet()

        // 按优先级单遍上色：先注释和字符串，后关键字/类型/数字，避免字符串内被二次染色
        for rule in rules {
            let matches = rule.regex.matches(in: code, options: [], range: fullRange)
            for match in matches {
                let targetRange = rule.groupIndex < match.numberOfRanges ? match.range(at: rule.groupIndex) : match.range
                guard targetRange.location != NSNotFound, targetRange.length > 0 else { continue }
                let rangeBounds = targetRange.location..<(targetRange.location + targetRange.length)
                if occupied.intersects(integersIn: rangeBounds) { continue }
                occupied.insert(integersIn: rangeBounds)
                mutable.addAttribute(.foregroundColor, value: rule.kind.color, range: targetRange)
            }
        }

        let result = AttributedString(mutable)
        cache.setObject(HighlightCacheBox(result), forKey: cacheKey)
        return result
    }
}
