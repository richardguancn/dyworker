import PDFKit
import SwiftUI

private struct PDFOutlineRow: Identifiable {
    let id: Int
    let title: String
    let depth: Int
    let pageIndex: Int
    let destination: PDFDestination?
}

struct PDFDocumentPreviewView: View {
    let data: Data
    let onOpenQuickLook: () -> Void

    @State private var document: PDFDocument?
    @State private var loadFailed = false
    @State private var currentPageIndex = 0
    @State private var pageCount = 0
    @State private var requestedPageIndex: Int?
    @State private var showThumbnails = false
    @State private var showSearchBar = false
    @State private var searchQuery = ""
    @State private var searchMatches: [PDFSelection] = []
    @State private var activeMatchIndex = 0
    @State private var activeSelection: PDFSelection?
    @State private var showOutlineSheet = false
    @State private var outlineRows: [PDFOutlineRow] = []
    @State private var pdfViewRef: PDFView?

    var body: some View {
        Group {
            if loadFailed {
                ContentUnavailableView {
                    Label("无法内嵌预览此 PDF", systemImage: "doc.richtext")
                } description: {
                    Text("文件可能已加密或损坏，可尝试使用系统 QuickLook 打开。")
                } actions: {
                    Button("用系统 QuickLook 打开", action: onOpenQuickLook)
                        .buttonStyle(.borderedProminent)
                }
            } else if let doc = document {
                VStack(spacing: 0) {
                    if showSearchBar {
                        searchBar(document: doc)
                        Divider()
                    }

                    ZStack(alignment: .bottom) {
                        PDFKitContainerView(
                            document: doc,
                            requestedPageIndex: $requestedPageIndex,
                            currentPageIndex: $currentPageIndex,
                            activeSelection: activeSelection,
                            onPDFViewReady: { view in
                                if pdfViewRef !== view {
                                    pdfViewRef = view
                                }
                            }
                        )
                        .ignoresSafeArea(edges: showThumbnails ? [] : .bottom)

                        if !showThumbnails && pageCount > 0 {
                            floatingControlBar
                                .padding(.horizontal, 14)
                                .padding(.bottom, 12)
                        }
                    }

                    if showThumbnails, let pdfView = pdfViewRef {
                        Divider()
                        VStack(spacing: 6) {
                            HStack {
                                Text("第 \(currentPageIndex + 1) / \(pageCount) 页")
                                    .font(.caption.monospacedDigit().weight(.medium))
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Button("收起缩略图") {
                                    withAnimation(.easeInOut(duration: 0.2)) {
                                        showThumbnails = false
                                    }
                                }
                                .font(.caption.weight(.medium))
                            }
                            .padding(.horizontal, 14)
                            .padding(.top, 8)

                            PDFThumbnailBar(pdfView: pdfView)
                                .frame(height: 54)
                                .padding(.bottom, 8)
                        }
                        .background(.bar)
                    }
                }
                .toolbar {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        Button {
                            withAnimation(.easeInOut(duration: 0.18)) {
                                showSearchBar.toggle()
                                if !showSearchBar {
                                    clearSearch()
                                }
                            }
                        } label: {
                            Image(systemName: showSearchBar ? "magnifyingglass.circle.fill" : "magnifyingglass")
                        }
                        .accessibilityLabel("文内搜索")

                        if !outlineRows.isEmpty {
                            Button {
                                showOutlineSheet = true
                            } label: {
                                Image(systemName: "list.bullet")
                            }
                            .accessibilityLabel("目录大纲")
                        }
                    }
                }
                .sheet(isPresented: $showOutlineSheet) {
                    NavigationStack {
                        List(outlineRows) { row in
                            Button {
                                if let dest = row.destination {
                                    pdfViewRef?.go(to: dest)
                                } else {
                                    requestedPageIndex = row.pageIndex
                                }
                                showOutlineSheet = false
                            } label: {
                                HStack {
                                    Text(row.title)
                                        .font(row.depth == 0 ? .subheadline.weight(.semibold) : .subheadline)
                                        .foregroundStyle(.primary)
                                        .padding(.leading, CGFloat(min(row.depth, 4)) * 16)
                                    Spacer()
                                    Text("\(row.pageIndex + 1)")
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                        .listStyle(.plain)
                        .navigationTitle("目录大纲")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("关闭") { showOutlineSheet = false }
                            }
                        }
                    }
                    .presentationDetents([.medium, .large])
                }
            } else {
                DYWorkerLoadingState("正在解析 PDF…")
            }
        }
        .task(id: data.count) {
            if let doc = PDFDocument(data: data), doc.pageCount > 0 {
                document = doc
                pageCount = doc.pageCount
                currentPageIndex = 0
                outlineRows = flattenOutline(doc: doc)
            } else {
                loadFailed = true
            }
        }
    }

    private var floatingControlBar: some View {
        HStack(spacing: 12) {
            Button {
                if currentPageIndex > 0 {
                    requestedPageIndex = currentPageIndex - 1
                }
            } label: {
                Image(systemName: "chevron.left")
                    .font(.caption.weight(.semibold))
            }
            .disabled(currentPageIndex <= 0)

            Button {
                withAnimation(.easeInOut(duration: 0.2)) {
                    showThumbnails = true
                }
            } label: {
                Text("\(currentPageIndex + 1) / \(pageCount)")
                    .font(.caption.monospacedDigit().weight(.semibold))
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 6)
            }
            .accessibilityLabel("展开页面缩略图")

            Button {
                if currentPageIndex < pageCount - 1 {
                    requestedPageIndex = currentPageIndex + 1
                }
            } label: {
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
            }
            .disabled(currentPageIndex >= pageCount - 1)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(Capsule().strokeBorder(Color(.separator).opacity(0.35), lineWidth: 0.6))
        .shadow(color: .black.opacity(0.08), radius: 8, y: 2)
    }

    private func searchBar(document doc: PDFDocument) -> some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                TextField("在 PDF 中搜索…", text: $searchQuery)
                    .font(.subheadline)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .onSubmit { runSearch(in: doc) }
                if !searchQuery.isEmpty {
                    Button {
                        clearSearch()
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

            if !searchMatches.isEmpty {
                Text("\(activeMatchIndex + 1)/\(searchMatches.count)")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)
                Button {
                    stepMatch(-1)
                } label: {
                    Image(systemName: "chevron.up")
                }
                Button {
                    stepMatch(1)
                } label: {
                    Image(systemName: "chevron.down")
                }
            } else {
                Button("查找") {
                    runSearch(in: doc)
                }
                .font(.subheadline.weight(.medium))
                .disabled(searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private func runSearch(in doc: PDFDocument) {
        let keyword = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !keyword.isEmpty else {
            clearSearch()
            return
        }
        let matches = doc.findString(keyword, withOptions: [.caseInsensitive])
        searchMatches = matches
        activeMatchIndex = 0
        if let first = matches.first {
            activeSelection = first
            pdfViewRef?.setCurrentSelection(first, animate: true)
            pdfViewRef?.go(to: first)
        } else {
            activeSelection = nil
            pdfViewRef?.clearSelection()
        }
    }

    private func stepMatch(_ delta: Int) {
        guard !searchMatches.isEmpty else { return }
        activeMatchIndex = (activeMatchIndex + delta + searchMatches.count) % searchMatches.count
        let sel = searchMatches[activeMatchIndex]
        activeSelection = sel
        pdfViewRef?.setCurrentSelection(sel, animate: true)
        pdfViewRef?.go(to: sel)
    }

    private func clearSearch() {
        searchQuery = ""
        searchMatches = []
        activeMatchIndex = 0
        activeSelection = nil
        pdfViewRef?.clearSelection()
    }

    private func flattenOutline(doc: PDFDocument) -> [PDFOutlineRow] {
        guard let root = doc.outlineRoot else { return [] }
        var rows: [PDFOutlineRow] = []
        var nextId = 0

        func walk(_ node: PDFOutline, depth: Int) {
            for idx in 0..<node.numberOfChildren {
                guard let child = node.child(at: idx) else { continue }
                if let label = child.label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
                    let pageIdx: Int
                    if let page = child.destination?.page {
                        let rawIdx = doc.index(for: page)
                        pageIdx = rawIdx == NSNotFound ? 0 : rawIdx
                    } else {
                        pageIdx = 0
                    }
                    rows.append(PDFOutlineRow(
                        id: nextId,
                        title: label,
                        depth: depth,
                        pageIndex: pageIdx,
                        destination: child.destination
                    ))
                    nextId += 1
                }
                walk(child, depth: depth + 1)
            }
        }
        walk(root, depth: 0)
        return rows
    }
}

private struct PDFKitContainerView: UIViewRepresentable {
    let document: PDFDocument
    @Binding var requestedPageIndex: Int?
    @Binding var currentPageIndex: Int
    let activeSelection: PDFSelection?
    let onPDFViewReady: (PDFView) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(currentPageIndex: $currentPageIndex)
    }

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.document = document
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.displaysPageBreaks = true
        view.backgroundColor = .systemGroupedBackground
        context.coordinator.observe(view)
        DispatchQueue.main.async {
            onPDFViewReady(view)
        }
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== document {
            view.document = document
        }
        if let targetIdx = requestedPageIndex,
           let page = document.page(at: targetIdx) {
            view.go(to: page)
            DispatchQueue.main.async {
                requestedPageIndex = nil
            }
        }
        if let selection = activeSelection {
            view.highlightedSelections = [selection]
        } else {
            view.highlightedSelections = nil
        }
    }

    final class Coordinator: NSObject {
        @Binding var currentPageIndex: Int
        private var observer: NSObjectProtocol?

        init(currentPageIndex: Binding<Int>) {
            _currentPageIndex = currentPageIndex
        }

        func observe(_ pdfView: PDFView) {
            observer = NotificationCenter.default.addObserver(
                forName: .PDFViewPageChanged,
                object: pdfView,
                queue: .main
            ) { [weak self, weak pdfView] _ in
                guard let self, let pdfView,
                      let doc = pdfView.document,
                      let page = pdfView.currentPage
                else { return }
                let idx = doc.index(for: page)
                if idx != NSNotFound {
                    self.currentPageIndex = idx
                }
            }
        }

        deinit {
            if let observer {
                NotificationCenter.default.removeObserver(observer)
            }
        }
    }
}

private struct PDFThumbnailBar: UIViewRepresentable {
    let pdfView: PDFView

    func makeUIView(context: Context) -> PDFThumbnailView {
        let thumb = PDFThumbnailView()
        thumb.pdfView = pdfView
        thumb.layoutMode = .horizontal
        thumb.thumbnailSize = CGSize(width: 34, height: 46)
        thumb.backgroundColor = .clear
        return thumb
    }

    func updateUIView(_ uiView: PDFThumbnailView, context: Context) {
        if uiView.pdfView !== pdfView {
            uiView.pdfView = pdfView
        }
    }
}
