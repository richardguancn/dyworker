import SwiftUI

struct RootTabView: View {
    @Environment(AppStore.self) private var store
    @State private var selectedTab = 0

    var body: some View {
        @Bindable var bindableStore = store
        TabView(selection: $selectedTab) {
            SessionsListView()
                .tabItem {
                    Label("任务", systemImage: "bubble.left.and.bubble.right.fill")
                }
                .tag(0)

            InboxView()
                .tabItem {
                    Label("待处理", systemImage: "tray.full.fill")
                }
                .badge(store.pendingInboxCount)
                .tag(1)

            WorkspaceFilesView()
                .tabItem {
                    Label("工作区", systemImage: "folder.fill")
                }
                .tag(2)
        }
        .sheet(isPresented: $bindableStore.showPairingSheet) {
            PairingSheetView()
                .environment(store)
        }
        .alert("提示", isPresented: Binding(
            get: { store.bannerMessage != nil },
            set: { if !$0 { store.bannerMessage = nil } }
        )) {
            Button("好", role: .cancel) { store.bannerMessage = nil }
        } message: {
            Text(store.bannerMessage ?? "")
        }
    }
}

struct ConnectionStatusPill: View {
    @Environment(AppStore.self) private var store

    private var dotColor: Color {
        switch store.status {
        case .connected: return .green
        case .connecting, .waitingForHost, .pendingApproval: return .orange
        case .demo: return .blue
        case .disconnected, .error: return .red
        }
    }

    var body: some View {
        Button {
            store.showPairingSheet = true
        } label: {
            HStack(spacing: 6) {
                Circle()
                    .fill(dotColor)
                    .frame(width: 7, height: 7)
                Text(store.isDemoMode ? "演示模式" : (store.activeHost?.hostName ?? store.status.label))
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .foregroundStyle(.primary)
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 6)
            .fixedSize(horizontal: true, vertical: false)
        }
        .buttonStyle(.plain)
    }
}
