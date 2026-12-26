import SwiftUI
import WebKit

/// 严格静态沙箱 HTML / SVG 消毒器（对齐桌面端 FilePreviewPanel.tsx 安全策略）：
/// 禁用脚本执行、外部网络请求与跳转，仅允许纯静态排版 + 内联样式 + data: 图片。
enum StaticHTMLSanitizer {
    private static let scriptBlockRegex = try! NSRegularExpression(
        pattern: #"<script\b[^>]*>[\s\S]*?</script\s*>"#,
        options: [.caseInsensitive]
    )
    private static let selfClosingScriptRegex = try! NSRegularExpression(
        pattern: #"<script\b[^>]*/>"#,
        options: [.caseInsensitive]
    )
    private static let metaRefreshRegex = try! NSRegularExpression(
        pattern: #"<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>"#,
        options: [.caseInsensitive]
    )
    private static let viewportMetaRegex = try! NSRegularExpression(
        pattern: #"<meta\b[^>]*name\s*=\s*["']?viewport["']?[^>]*>"#,
        options: [.caseInsensitive]
    )
    private static let headOpenRegex = try! NSRegularExpression(
        pattern: #"<head\b[^>]*>"#,
        options: [.caseInsensitive]
    )
    private static let htmlOpenRegex = try! NSRegularExpression(
        pattern: #"<html\b[^>]*>"#,
        options: [.caseInsensitive]
    )

    private static let cspMeta = #"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none';">"#
    private static let viewportMeta = #"<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0">"#

    private static func stripDangerousTags(_ raw: String) -> String {
        var result = raw
        for regex in [scriptBlockRegex, selfClosingScriptRegex, metaRefreshRegex] {
            let range = NSRange(location: 0, length: (result as NSString).length)
            result = regex.stringByReplacingMatches(in: result, options: [], range: range, withTemplate: "")
        }
        return result
    }

    static func prepareHTML(_ raw: String) -> String {
        let cleaned = stripDangerousTags(raw)
        let nsCleaned = cleaned as NSString
        let fullRange = NSRange(location: 0, length: nsCleaned.length)
        let hasViewport = viewportMetaRegex.firstMatch(in: cleaned, options: [], range: fullRange) != nil
        let injectedTags = hasViewport ? cspMeta : "\(cspMeta)\n\(viewportMeta)"

        if let headMatch = headOpenRegex.firstMatch(in: cleaned, options: [], range: fullRange),
           let range = Range(headMatch.range, in: cleaned) {
            var output = cleaned
            output.insert(contentsOf: "\n\(injectedTags)\n", at: range.upperBound)
            return output
        }

        if let htmlMatch = htmlOpenRegex.firstMatch(in: cleaned, options: [], range: fullRange),
           let range = Range(htmlMatch.range, in: cleaned) {
            var output = cleaned
            output.insert(contentsOf: "\n<head>\n<meta charset=\"utf-8\">\n\(injectedTags)\n</head>\n", at: range.upperBound)
            return output
        }

        return """
        <!doctype html>
        <html>
        <head>
        <meta charset="utf-8">
        \(injectedTags)
        <style>
          html { background: #ffffff; color: #222222; overflow-wrap: anywhere; }
          body { margin: 18px; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; line-height: 1.6; font-size: 15px; }
          img, svg, table { max-width: 100%; height: auto; }
          pre { overflow-x: auto; padding: 12px; border-radius: 8px; background: #f4f4f2; }
          table { border-collapse: collapse; width: 100%; }
          th, td { border: 1px solid #e0e0dc; padding: 6px 10px; text-align: left; }
        </style>
        </head>
        <body>
        \(cleaned)
        </body>
        </html>
        """
    }

    static func prepareSVG(_ raw: String) -> String {
        let cleaned = stripDangerousTags(raw)
        return """
        <!doctype html>
        <html>
        <head>
        <meta charset="utf-8">
        \(cspMeta)
        \(viewportMeta)
        <style>
          html, body {
            margin: 0;
            padding: 16px;
            min-height: 100vh;
            box-sizing: border-box;
            display: flex;
            align-items: center;
            justify-content: center;
            background-color: #f6f6f4;
            background-image: linear-gradient(45deg, #ededeb 25%, transparent 25%),
              linear-gradient(-45deg, #ededeb 25%, transparent 25%),
              linear-gradient(45deg, transparent 75%, #ededeb 75%),
              linear-gradient(-45deg, transparent 75%, #ededeb 75%);
            background-size: 18px 18px;
            background-position: 0 0, 0 9px, 9px -9px, -9px 0;
          }
          .svg-frame {
            max-width: 100%;
            background: rgba(255,255,255,0.92);
            border-radius: 12px;
            padding: 12px;
            box-shadow: 0 2px 12px rgba(0,0,0,0.06);
          }
          svg {
            display: block;
            max-width: 100%;
            height: auto;
          }
        </style>
        </head>
        <body>
        <div class="svg-frame">
        \(cleaned)
        </div>
        </body>
        </html>
        """
    }
}

struct StaticHTMLPreviewView: View {
    let content: String
    var isSVG: Bool = false

    private var sanitizedHTML: String {
        isSVG ? StaticHTMLSanitizer.prepareSVG(content) : StaticHTMLSanitizer.prepareHTML(content)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "lock.shield")
                    .font(.caption2.weight(.semibold))
                Text(isSVG ? "矢量安全预览 · 已禁用脚本与外网资源" : "静态安全预览 · 已禁用脚本与外网资源")
                    .font(.caption2.weight(.medium))
                Spacer()
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .background(Color(.secondarySystemGroupedBackground))

            Divider()

            SandboxedWebView(html: sanitizedHTML)
                .ignoresSafeArea(edges: .bottom)
        }
    }
}

private struct SandboxedWebView: UIViewRepresentable {
    let html: String

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.scrollView.maximumZoomScale = 5.0
        webView.scrollView.minimumZoomScale = 0.5
        webView.allowsBackForwardNavigationGestures = false
        webView.loadHTMLString(html, baseURL: nil)
        context.coordinator.lastLoadedHTML = html
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        guard context.coordinator.lastLoadedHTML != html else { return }
        context.coordinator.lastLoadedHTML = html
        webView.loadHTMLString(html, baseURL: nil)
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var lastLoadedHTML: String = ""

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            // 仅放行初始 loadHTMLString（about:blank / nil），彻底拦截外链与表单导航
            if navigationAction.navigationType == .other,
               let url = navigationAction.request.url,
               url.scheme == nil || url.absoluteString == "about:blank" {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
        }
    }
}
