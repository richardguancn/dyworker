import Foundation
import SwiftUI
import UIKit
import WebKit

/// 懒加载并缓存 App Bundle 内置的离线 ECharts 引擎脚本（零外网依赖）。
enum EChartsAssetLoader {
    private static let cachedScript: String? = {
        guard let url = Bundle.main.url(forResource: "echarts.min", withExtension: "js") else {
            return nil
        }
        return try? String(contentsOf: url, encoding: .utf8)
    }()

    static var isAvailable: Bool {
        cachedScript != nil
    }

    static func makeUserScript() -> WKUserScript? {
        guard let source = cachedScript else { return nil }
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }
}

enum EChartsValidationError: LocalizedError {
    case empty
    case notObject
    case engineMissing

    var errorDescription: String? {
        switch self {
        case .empty: return "图表配置为空"
        case .notObject: return "图表配置必须是 JSON 对象"
        case .engineMissing: return "App 未找到内置 ECharts 引擎资源"
        }
    }
}

enum EChartsOptionInspector {
    /// 校验严格 JSON 对象并尝试提取标题文本（仅做 JSONSerialization，绝不执行脚本）。
    static func validateJSONObject(_ raw: String) -> Result<String?, Error> {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return .failure(EChartsValidationError.empty)
        }
        guard let data = trimmed.data(using: .utf8) else {
            return .failure(EChartsValidationError.notObject)
        }
        do {
            let obj = try JSONSerialization.jsonObject(with: data, options: [])
            guard let dict = obj as? [String: Any] else {
                return .failure(EChartsValidationError.notObject)
            }
            var titleText: String?
            if let titleDict = dict["title"] as? [String: Any],
               let text = titleDict["text"] as? String {
                let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty { titleText = clean }
            } else if let titleArray = dict["title"] as? [[String: Any]],
                      let first = titleArray.first,
                      let text = first["text"] as? String {
                let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty { titleText = clean }
            }
            return .success(titleText)
        } catch {
            return .failure(error)
        }
    }
}

/// 基于离线 WKWebView + 严格断网 CSP 的 ECharts Canvas 渲染器。
struct EChartsCanvasView: UIViewRepresentable {
    let optionJSON: String
    let isDark: Bool
    var interactiveScroll: Bool = false
    var onRenderError: ((String?) -> Void)? = nil

    private static let hostHTML = """
    <!doctype html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';">
      <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
      <style>
        html, body {
          margin: 0;
          padding: 0;
          width: 100%;
          height: 100%;
          overflow: hidden;
          background: transparent;
          -webkit-user-select: none;
          user-select: none;
        }
        #chart {
          width: 100%;
          height: 100%;
        }
      </style>
    </head>
    <body>
      <div id="chart"></div>
      <script>
        (function () {
          var chart = null;
          var currentDark = null;
          var observer = null;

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
            var out = Object.assign({ backgroundColor: 'transparent' }, option);

            if (out.tooltip && typeof out.tooltip === 'object' && !Array.isArray(out.tooltip)) {
              if (out.tooltip.confine === undefined) {
                out.tooltip = Object.assign({}, out.tooltip, { confine: true });
              }
            }

            var hasAxis = Boolean(out.xAxis || out.yAxis);
            if (hasAxis) {
              if (!out.grid) {
                out.grid = { left: 12, right: 16, top: 44, bottom: 28, containLabel: true };
              } else if (typeof out.grid === 'object' && !Array.isArray(out.grid) && out.grid.containLabel === undefined) {
                out.grid = Object.assign({}, out.grid, { containLabel: true });
              }
            }

            if (out.legend && typeof out.legend === 'object' && !Array.isArray(out.legend) && !out.legend.type) {
              var count = 0;
              if (Array.isArray(out.legend.data)) {
                count = out.legend.data.length;
              } else if (Array.isArray(out.series)) {
                if (out.series.length === 1 && out.series[0] && Array.isArray(out.series[0].data)) {
                  count = out.series[0].data.length;
                } else {
                  count = out.series.length;
                }
              }
              if (count > 4) {
                out.legend = Object.assign({}, out.legend, { type: 'scroll' });
              }
            }

            return out;
          }

          window.__renderDYWorkerChart = function (optionBase64, isDark) {
            try {
              if (typeof window.echarts === 'undefined') {
                return 'ECharts 引擎尚未加载';
              }
              var rawText = decodeBase64UTF8(optionBase64);
              var parsed = JSON.parse(rawText);
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return '图表配置必须是 JSON 对象';
              }
              var el = document.getElementById('chart');
              if (!el) return '画布节点不存在';

              if (!chart || currentDark !== Boolean(isDark)) {
                if (chart) {
                  chart.dispose();
                  chart = null;
                }
                currentDark = Boolean(isDark);
                chart = window.echarts.init(el, currentDark ? 'dark' : null, { renderer: 'canvas' });
              }

              var option = applyMobileDefaults(parsed);
              chart.setOption(option, true);
              chart.resize();

              if (!observer && typeof ResizeObserver !== 'undefined') {
                observer = new ResizeObserver(function () {
                  if (chart) chart.resize();
                });
                observer.observe(el);
              }
              return '';
            } catch (err) {
              return err && err.message ? String(err.message) : String(err);
            }
          };
        })();
      </script>
    </body>
    </html>
    """

    func makeCoordinator() -> Coordinator {
        Coordinator(onRenderError: onRenderError)
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        if let echartsScript = EChartsAssetLoader.makeUserScript() {
            controller.addUserScript(echartsScript)
        }

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController = controller
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = interactiveScroll
        webView.scrollView.bounces = interactiveScroll
        webView.allowsBackForwardNavigationGestures = false

        context.coordinator.pendingOptionJSON = optionJSON
        context.coordinator.pendingIsDark = isDark
        context.coordinator.onRenderError = onRenderError
        webView.loadHTMLString(Self.hostHTML, baseURL: nil)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onRenderError = onRenderError
        webView.scrollView.isScrollEnabled = interactiveScroll
        webView.scrollView.bounces = interactiveScroll
        context.coordinator.pendingOptionJSON = optionJSON
        context.coordinator.pendingIsDark = isDark
        if context.coordinator.isHostReady {
            context.coordinator.renderIfNeeded(in: webView)
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var onRenderError: ((String?) -> Void)?
        var isHostReady = false
        var pendingOptionJSON: String = ""
        var pendingIsDark: Bool = false
        private var lastRenderedJSON: String?
        private var lastRenderedIsDark: Bool?

        init(onRenderError: ((String?) -> Void)?) {
            self.onRenderError = onRenderError
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            isHostReady = true
            renderIfNeeded(in: webView)
        }

        func renderIfNeeded(in webView: WKWebView) {
            if lastRenderedJSON == pendingOptionJSON && lastRenderedIsDark == pendingIsDark {
                return
            }
            guard EChartsAssetLoader.isAvailable else {
                onRenderError?(EChartsValidationError.engineMissing.localizedDescription)
                return
            }
            let targetJSON = pendingOptionJSON
            let targetDark = pendingIsDark
            let b64 = Data(targetJSON.utf8).base64EncodedString()
            lastRenderedJSON = targetJSON
            lastRenderedIsDark = targetDark

            let js = "window.__renderDYWorkerChart && window.__renderDYWorkerChart('\(b64)', \(targetDark ? "true" : "false"));"
            webView.evaluateJavaScript(js) { [weak self] result, error in
                DispatchQueue.main.async {
                    if let error {
                        self?.onRenderError?(error.localizedDescription)
                    } else if let msg = result as? String, !msg.isEmpty {
                        self?.onRenderError?(msg)
                    } else {
                        self?.onRenderError?(nil)
                    }
                }
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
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

/// 独立可交互 ECharts 图表卡片：支持流式容错防抖、深浅色自适应、图表/源码切换、复制与全屏放大。
struct EChartsBlockCard: View {
    @Environment(\.colorScheme) private var colorScheme

    let code: String
    var isStreaming: Bool = false
    var isClosed: Bool = true
    var allowCopy: Bool = true
    var embeddedHeight: CGFloat = 290

    @State private var showSource = false
    @State private var showFullScreen = false
    @State private var copied = false
    @State private var renderError: String?
    @State private var debouncedCode: String = ""

    private var activeCode: String {
        if isStreaming {
            return debouncedCode.isEmpty ? code : debouncedCode
        }
        return code
    }

    private var validationResult: Result<String?, Error> {
        EChartsOptionInspector.validateJSONObject(activeCode)
    }

    private var chartTitle: String {
        if case .success(let title) = validationResult, let title, !title.isEmpty {
            return title
        }
        return "ECharts 报表"
    }

    private var isValidJSON: Bool {
        if case .success = validationResult { return true }
        return false
    }

    private var parseErrorMessage: String? {
        if case .failure(let error) = validationResult {
            return error.localizedDescription
        }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // 顶部工具栏
            HStack(spacing: 8) {
                Image(systemName: "chart.xyaxis.line")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.mint)
                Text(chartTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)

                Spacer(minLength: 6)

                Button {
                    withAnimation(.easeInOut(duration: 0.16)) {
                        showSource.toggle()
                    }
                } label: {
                    Text(showSource ? "图表" : "源码")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                }
                .buttonStyle(.plain)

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
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(copied ? Color.green : Color.secondary)
                            .padding(5)
                            .background(Color(.tertiarySystemFill), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("复制图表配置")
                }

                if isValidJSON && EChartsAssetLoader.isAvailable {
                    Button {
                        showFullScreen = true
                    } label: {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .padding(5)
                            .background(Color(.tertiarySystemFill), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("全屏查看图表")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Color(.tertiarySystemGroupedBackground).opacity(0.75))

            Divider().opacity(0.5)

            // 内容区
            if showSource {
                ScrollView(.horizontal, showsIndicators: false) {
                    let codeText = Text(CodeSyntaxHighlighter.highlight(code, language: "json"))
                        .font(.system(.footnote, design: .monospaced))
                        .lineSpacing(3)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if allowCopy {
                        codeText.textSelection(.enabled)
                    } else {
                        codeText.textSelection(.disabled)
                    }
                }
                .frame(maxHeight: 320)
            } else if !EChartsAssetLoader.isAvailable {
                fallbackMessageView(
                    icon: "exclamationmark.triangle",
                    title: "缺少内置 ECharts 引擎",
                    detail: "请重新运行 generate_xcodeproj.py 并重新构建 App。"
                )
            } else if isStreaming && (!isClosed || !isValidJSON) {
                HStack(spacing: 10) {
                    DYWorkerLoadingIcon(size: 20)
                    Text("正在生成 ECharts 报表…")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, minHeight: 140)
                .padding(16)
            } else if let parseError = parseErrorMessage {
                fallbackMessageView(
                    icon: "exclamationmark.circle",
                    title: "图表配置解析失败",
                    detail: parseError
                )
            } else if let renderError {
                fallbackMessageView(
                    icon: "exclamationmark.circle",
                    title: "图表渲染失败",
                    detail: renderError
                )
            } else {
                EChartsCanvasView(
                    optionJSON: activeCode,
                    isDark: colorScheme == .dark,
                    interactiveScroll: false,
                    onRenderError: { msg in
                        renderError = msg
                    }
                )
                .frame(height: embeddedHeight)
                .padding(.horizontal, 4)
                .padding(.vertical, 6)
            }
        }
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color(.separator).opacity(0.35), lineWidth: 0.6)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .task(id: code) {
            if !isStreaming {
                debouncedCode = code
                renderError = nil
                return
            }
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            debouncedCode = code
            renderError = nil
        }
        .fullScreenCover(isPresented: $showFullScreen) {
            EChartsFullScreenView(title: chartTitle, optionJSON: activeCode, allowCopy: allowCopy)
        }
    }

    private func fallbackMessageView(icon: String, title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: icon)
                    .foregroundStyle(.orange)
                Text(title)
                    .font(.subheadline.weight(.medium))
            }
            Text(detail)
                .font(.caption)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
    }
}

private struct EChartsFullScreenView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme

    let title: String
    let optionJSON: String
    var allowCopy: Bool = true

    @State private var renderError: String?

    var body: some View {
        NavigationStack {
            Group {
                if let renderError {
                    ContentUnavailableView("渲染失败", systemImage: "exclamationmark.triangle", description: Text(renderError))
                } else {
                    EChartsCanvasView(
                        optionJSON: optionJSON,
                        isDark: colorScheme == .dark,
                        interactiveScroll: true,
                        onRenderError: { renderError = $0 }
                    )
                    .padding(10)
                    .ignoresSafeArea(edges: .bottom)
                }
            }
            .background(Color(.systemBackground))
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("完成") { dismiss() }
                }
                if allowCopy {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            UIPasteboard.general.string = optionJSON
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        } label: {
                            Image(systemName: "doc.on.doc")
                        }
                        .accessibilityLabel("复制配置")
                    }
                }
            }
        }
    }
}
