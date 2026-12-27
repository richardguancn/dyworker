import SwiftUI
import WebKit

/// 严格静态沙箱 HTML / SVG 消毒器（对齐桌面端 FilePreviewPanel.tsx 与 remote-preview.mts 安全策略）：
/// 全场景一律剥离所有用户 `<script>` 与 `meta refresh`，绝不执行任何 HTML 来源脚本。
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

    private static let staticCSPMeta = #"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none';">"#
    private static let hostChartsCSPMeta = #"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';">"#
    private static let viewportMeta = #"<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0">"#

    private static func stripDangerousTags(_ raw: String) -> String {
        var result = raw
        for regex in [scriptBlockRegex, selfClosingScriptRegex, metaRefreshRegex] {
            let range = NSRange(location: 0, length: (result as NSString).length)
            result = regex.stringByReplacingMatches(in: result, options: [], range: range, withTemplate: "")
        }
        return result
    }

    static func prepareHTML(_ raw: String, allowHostChartsCSP: Bool = false) -> String {
        let cleaned = stripDangerousTags(raw)
        let cspMeta = allowHostChartsCSP ? hostChartsCSPMeta : staticCSPMeta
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
        \(staticCSPMeta)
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

/// 受信任宿主脚本：仅做 Base64 UTF-8 解码 + `JSON.parse` 挂载离线 ECharts 图表，绝不执行页面脚本。
private let hostChartMountScriptSource = """
(function () {
  var mounted = [];
  var observers = [];

  function decodeBase64UTF8(b64) {
    var binary = atob(b64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  function applyMobileDefaults(option) {
    if (!option || typeof option !== 'object') return option;
    var out = Object.assign({}, option);
    if (out.tooltip && typeof out.tooltip === 'object' && !Array.isArray(out.tooltip)) {
      if (out.tooltip.confine === undefined) {
        out.tooltip = Object.assign({}, out.tooltip, { confine: true });
      }
    }
    if ((out.xAxis || out.yAxis)) {
      if (!out.grid) {
        out.grid = { left: 12, right: 16, top: 40, bottom: 28, containLabel: true };
      } else if (typeof out.grid === 'object' && !Array.isArray(out.grid) && out.grid.containLabel === undefined) {
        out.grid = Object.assign({}, out.grid, { containLabel: true });
      }
    }
    return out;
  }

  window.__mountDYWorkerCharts = function (chartsBase64) {
    try {
      if (typeof window.echarts === 'undefined') return 'missing-echarts';
      var list = JSON.parse(decodeBase64UTF8(chartsBase64));
      if (!Array.isArray(list)) return 'invalid-list';

      for (var k = 0; k < observers.length; k++) observers[k].disconnect();
      observers = [];
      for (var j = 0; j < mounted.length; j++) mounted[j].dispose();
      mounted = [];

      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item || !item.option || typeof item.option !== 'object') continue;
        var el = item.containerId ? document.getElementById(item.containerId) : null;
        if (!el) {
          el = document.createElement('div');
          el.style.width = '100%';
          el.style.height = '280px';
          el.style.margin = '12px 0';
          document.body.appendChild(el);
        } else if (el.getBoundingClientRect().height < 40) {
          el.style.minHeight = '260px';
        }
        var chart = window.echarts.init(el, null, { renderer: 'canvas' });
        chart.setOption(applyMobileDefaults(item.option), true);
        chart.resize();
        mounted.push(chart);
        if (typeof ResizeObserver !== 'undefined') {
          (function (c) {
            var ob = new ResizeObserver(function () { c.resize(); });
            ob.observe(el);
            observers.push(ob);
          })(chart);
        }
      }
      return '';
    } catch (err) {
      return err && err.message ? String(err.message) : String(err);
    }
  };
})();
"""

struct StaticHTMLPreviewView: View {
    let content: String
    var isSVG: Bool = false
    var echartsCharts: [SafeHTMLChartSpec] = []
    var hasDynamicCharts: Bool = false

    @State private var showCharts = true

    private var canMountHostCharts: Bool {
        !isSVG && !echartsCharts.isEmpty && EChartsAssetLoader.isAvailable
    }

    private var mountingChartsNow: Bool {
        canMountHostCharts && showCharts
    }

    private var sanitizedHTML: String {
        if isSVG {
            return StaticHTMLSanitizer.prepareSVG(content)
        }
        return StaticHTMLSanitizer.prepareHTML(content, allowHostChartsCSP: mountingChartsNow)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: mountingChartsNow ? "chart.xyaxis.line" : "lock.shield")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mountingChartsNow ? Color.mint : Color.secondary)
                Text(statusText)
                    .font(.caption2.weight(.medium))
                    .lineLimit(2)
                Spacer(minLength: 6)
                if canMountHostCharts {
                    Button {
                        showCharts.toggle()
                    } label: {
                        Text(showCharts ? "隐藏图表" : "显示图表")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Color.accentColor)
                    }
                    .buttonStyle(.plain)
                }
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .background(Color(.secondarySystemGroupedBackground))

            Divider()

            SandboxedWebView(
                html: sanitizedHTML,
                hostCharts: mountingChartsNow ? echartsCharts : []
            )
            .id(mountingChartsNow)
            .ignoresSafeArea(edges: .bottom)
        }
    }

    private var statusText: String {
        if isSVG {
            return "矢量安全预览 · 已禁用脚本与外网资源"
        }
        if mountingChartsNow {
            return "安全静态网页 · 已离线渲染 \(echartsCharts.count) 张 ECharts 图表（禁外网与脚本）"
        }
        if hasDynamicCharts {
            return "检测到动态脚本图表已按安全策略拦截，请在电脑端查看完整交互版"
        }
        return "静态安全预览 · 已禁用脚本与外网资源"
    }
}

private struct SandboxedWebView: UIViewRepresentable {
    let html: String
    let hostCharts: [SafeHTMLChartSpec]

    private var enableHostCharts: Bool {
        !hostCharts.isEmpty && EChartsAssetLoader.isAvailable
    }

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        if enableHostCharts {
            if let echartsScript = EChartsAssetLoader.makeUserScript() {
                controller.addUserScript(echartsScript)
            }
            let mountScript = WKUserScript(
                source: hostChartMountScriptSource,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
            controller.addUserScript(mountScript)
        }

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController = controller
        config.defaultWebpagePreferences.allowsContentJavaScript = enableHostCharts

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.scrollView.maximumZoomScale = 5.0
        webView.scrollView.minimumZoomScale = 0.5
        webView.allowsBackForwardNavigationGestures = false

        context.coordinator.pendingCharts = hostCharts
        context.coordinator.lastLoadedHTML = html
        webView.loadHTMLString(html, baseURL: nil)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.pendingCharts = hostCharts
        if context.coordinator.lastLoadedHTML != html {
            context.coordinator.lastLoadedHTML = html
            context.coordinator.isReady = false
            webView.loadHTMLString(html, baseURL: nil)
            return
        }
        if context.coordinator.isReady {
            context.coordinator.mountChartsIfNeeded(in: webView)
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var lastLoadedHTML: String = ""
        var isReady = false
        var pendingCharts: [SafeHTMLChartSpec] = []
        private var lastMountedSignature: String = ""

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            isReady = true
            mountChartsIfNeeded(in: webView)
        }

        func mountChartsIfNeeded(in webView: WKWebView) {
            guard !pendingCharts.isEmpty else { return }
            guard let jsonData = try? JSONEncoder().encode(pendingCharts) else { return }
            let b64 = jsonData.base64EncodedString()
            guard b64 != lastMountedSignature else { return }
            lastMountedSignature = b64
            webView.evaluateJavaScript("window.__mountDYWorkerCharts && window.__mountDYWorkerCharts('\(b64)');", completionHandler: nil)
        }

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
