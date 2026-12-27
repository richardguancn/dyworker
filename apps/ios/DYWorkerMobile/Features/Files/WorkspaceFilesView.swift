import SwiftUI

struct WorkspaceFilesView: View {
    @Environment(AppStore.self) private var store
    @State private var selectedWorkspacePath = ""
    @State private var relativePath = ""
    @State private var searchText = ""
    @State private var entries: [WorkspaceFileEntry] = []
    @State private var isLoading = false
    @State private var errorMessage = ""
    @State private var previewEntry: WorkspaceFileEntry?

    private var currentWorkspace: WorkspaceInfo? {
        store.workspaces.first { $0.path == selectedWorkspacePath } ?? store.workspaces.first
    }

    var body: some View {
        NavigationStack {
            Group {
                if store.workspaces.isEmpty {
                    ContentUnavailableView {
                        Label("暂无可用工作区", systemImage: "folder.badge.questionmark")
                    } description: {
                        Text("下拉刷新以同步电脑端的工作区文件夹。")
                    } actions: {
                        Button("立即同步") {
                            Task {
                                await store.refreshAll()
                                syncSelectionAndLoad()
                            }
                        }
                        .buttonStyle(.borderedProminent)
                    }
                } else {
                    List {
                        Section {
                            Picker("工作区", selection: $selectedWorkspacePath) {
                                ForEach(store.workspaces) { ws in
                                    HStack {
                                        Text(ws.pinned ? "📌 \(ws.name)" : ws.name)
                                    }
                                    .tag(ws.path)
                                }
                            }
                            .onChange(of: selectedWorkspacePath) { _, _ in
                                relativePath = ""
                                Task { await loadEntries() }
                            }

                            if let ws = currentWorkspace {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(ws.path)
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(.secondary)
                                        .lineLimit(2)
                                    if let count = ws.sessionCount, count > 0 {
                                        Text("关联 \(count) 个任务")
                                            .font(.caption2)
                                            .foregroundStyle(.tertiary)
                                    }
                                }
                            }
                        }

                        if !relativePath.isEmpty {
                            Section {
                                Button {
                                    let parent = (relativePath as NSString).deletingLastPathComponent
                                    relativePath = parent == "." ? "" : parent
                                    Task { await loadEntries() }
                                } label: {
                                    Label("返回上一级（/\(relativePath)）", systemImage: "arrow.uturn.backward")
                                }
                            }
                        }

                        Section(relativePath.isEmpty ? "根目录" : relativePath) {
                            if isLoading {
                                HStack(spacing: 8) {
                                    DYWorkerLoadingIcon(size: 22)
                                    Text("正在读取目录…")
                                        .foregroundStyle(.secondary)
                                }
                            } else if !errorMessage.isEmpty {
                                Text(errorMessage)
                                    .font(.caption)
                                    .foregroundStyle(.red)
                            } else if entries.isEmpty {
                                Text("当前目录为空")
                                    .foregroundStyle(.secondary)
                            } else {
                                ForEach(entries) { entry in
                                    Button {
                                        if entry.isDirectory {
                                            relativePath = entry.path
                                            Task { await loadEntries() }
                                        } else {
                                            previewEntry = entry
                                        }
                                    } label: {
                                        let iconInfo = FilePreviewCategory.iconInfo(for: entry.name, isDirectory: entry.isDirectory)
                                        HStack(spacing: 12) {
                                            Image(systemName: iconInfo.symbol)
                                                .font(.title3)
                                                .foregroundStyle(iconInfo.color)
                                                .frame(width: 24)
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(entry.name)
                                                    .foregroundStyle(.primary)
                                                    .lineLimit(1)
                                                if entry.isDirectory {
                                                    Text(entry.formattedSize)
                                                        .font(.caption2)
                                                        .foregroundStyle(.secondary)
                                                } else {
                                                    let cat = FilePreviewCategory.detect(fileName: entry.name)
                                                    Text("\(entry.formattedSize) · \(cat.displayLabel)")
                                                        .font(.caption2)
                                                        .foregroundStyle(.secondary)
                                                }
                                            }
                                            Spacer()
                                            Image(systemName: entry.isDirectory ? "chevron.right" : "eye")
                                                .font(.caption)
                                                .foregroundStyle(.tertiary)
                                        }
                                    }
                                }
                            }
                        }
                    }
                    .listStyle(.insetGrouped)
                }
            }
            .navigationTitle("工作区")
            .searchable(text: $searchText, prompt: "搜索获准工作区内的文件")
            .onSubmit(of: .search) {
                Task { await loadEntries() }
            }
            .onChange(of: searchText) { _, newVal in
                if newVal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Task { await loadEntries() }
                }
            }
            .refreshable {
                await store.fetchHostInfo()
                syncSelectionAndLoad()
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    ConnectionStatusPill()
                }
            }
            .task {
                if store.workspaces.isEmpty && !store.isDemoMode {
                    await store.fetchHostInfo()
                }
                syncSelectionAndLoad()
            }
            .onChange(of: store.workspaces) { _, _ in
                syncSelectionAndLoad()
            }
        .sheet(item: $previewEntry) { entry in
            if let wsPath = currentWorkspace?.path {
                FilePreviewSheet(workspacePath: wsPath, entry: entry)
                    .environment(store)
            }
        }
        }
    }

    private func syncSelectionAndLoad() {
        if selectedWorkspacePath.isEmpty || !store.workspaces.contains(where: { $0.path == selectedWorkspacePath }) {
            selectedWorkspacePath = store.workspaces.first?.path ?? ""
            relativePath = ""
        }
        Task { await loadEntries() }
    }

    private func loadEntries() async {
        guard let wsPath = currentWorkspace?.path, !wsPath.isEmpty else { return }
        isLoading = true
        errorMessage = ""
        defer { isLoading = false }
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            if !q.isEmpty {
                entries = try await store.searchWorkspaceFiles(workspacePath: wsPath, query: q)
            } else {
                entries = try await store.listWorkspaceFiles(workspacePath: wsPath, relativePath: relativePath)
            }
        } catch {
            errorMessage = error.localizedDescription
            entries = []
        }
    }
}
