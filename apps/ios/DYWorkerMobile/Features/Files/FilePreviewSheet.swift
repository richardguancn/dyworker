import QuickLook
import SwiftUI

struct FilePreviewSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let workspacePath: String
    let entry: WorkspaceFileEntry

    @State private var payload: RemoteFilePayload?
    @State private var localFileURL: URL?
    @State private var errorMessage = ""
    @State private var isLoading = true

    var body: some View {
        NavigationStack {
            Group {
                if isLoading {
                    ProgressView("正在安全拉取文件…")
                } else if !errorMessage.isEmpty {
                    ContentUnavailableView("无法预览", systemImage: "exclamationmark.triangle", description: Text(errorMessage))
                } else if let payload {
                    if payload.isBinary, let url = localFileURL {
                        QuickLookPreview(url: url)
                            .ignoresSafeArea(edges: .bottom)
                    } else {
                        ScrollView {
                            Text(payload.contentText ?? "")
                                .font(.system(.footnote, design: .monospaced))
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding()
                        }
                    }
                }
            }
            .navigationTitle(entry.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
                if let url = localFileURL {
                    ToolbarItem(placement: .topBarTrailing) {
                        ShareLink(item: url) {
                            Image(systemName: "square.and.arrow.up")
                        }
                    }
                }
            }
            .task {
                await loadFile()
            }
        }
    }

    private func loadFile() async {
        isLoading = true
        defer { isLoading = false }
        do {
            let loaded = try await store.readWorkspaceFile(workspacePath: workspacePath, filePath: entry.path)
            payload = loaded
            let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("dyworker-preview", isDirectory: true)
            try? FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
            let dest = tempDir.appendingPathComponent(loaded.name)
            if loaded.isBinary, let b64 = loaded.dataBase64, let data = Data(base64Encoded: b64) {
                try data.write(to: dest)
                localFileURL = dest
            } else if let text = loaded.contentText {
                try Data(text.utf8).write(to: dest)
                localFileURL = dest
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct QuickLookPreview: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ uiViewController: QLPreviewController, context: Context) {}

    func makeCoordinator() -> Coordinator {
        Coordinator(url: url)
    }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
            url as NSURL
        }
    }
}
