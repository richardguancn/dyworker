import SwiftUI

struct SessionsListView: View {
    @Environment(AppStore.self) private var store
    @State private var searchText = ""
    @State private var selectedWorkspaceFilter: String? = nil
    @State private var showNewTaskSheet = false
    @State private var selectedWorkspacePath = ""
    @State private var navigationPath = NavigationPath()

    private var availableWorkspaceFilters: [(path: String, name: String, count: Int)] {
        var counts: [String: Int] = [:]
        var order: [String] = []
        for s in store.sessions {
            let p = s.workspacePath.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !p.isEmpty else { continue }
            if counts[p] == nil { order.append(p) }
            counts[p, default: 0] += 1
        }
        return order.prefix(10).map { path in
            (path: path, name: URL(fileURLWithPath: path).lastPathComponent, count: counts[path] ?? 0)
        }
    }

    private var filteredSessions: [SessionSummary] {
        store.sessions.filter { session in
            if let ws = selectedWorkspaceFilter, session.workspacePath != ws {
                return false
            }
            let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if q.isEmpty { return true }
            return session.title.lowercased().contains(q)
                || session.preview.lowercased().contains(q)
                || session.workspaceName.lowercased().contains(q)
        }
    }

    var body: some View {
        NavigationStack(path: $navigationPath) {
            Group {
                if filteredSessions.isEmpty {
                    ScrollView {
                        VStack(spacing: 16) {
                            if !availableWorkspaceFilters.isEmpty {
                                workspaceFilterStrip
                            }
                            ContentUnavailableView {
                                Label("暂无任务", systemImage: "bubble.left.and.text.bubble.right")
                            } description: {
                                Text(selectedWorkspaceFilter != nil ? "该工作区暂无任务，点击右上角可新建。" : (store.isDemoMode ? "点击右上角新建演示任务" : "连接电脑后即可远程发起任务并实时查看进度"))
                            } actions: {
                                Button("新建任务") {
                                    selectedWorkspacePath = selectedWorkspaceFilter ?? store.workspaces.first?.path ?? ""
                                    showNewTaskSheet = true
                                }
                                .buttonStyle(.borderedProminent)
                            }
                            .padding(.top, 48)
                        }
                    }
                    .background(Color(.systemGroupedBackground))
                } else {
                    ScrollView {
                        LazyVStack(spacing: 10) {
                            if availableWorkspaceFilters.count > 1 {
                                workspaceFilterStrip
                                    .padding(.bottom, 2)
                            }

                            ForEach(filteredSessions) { session in
                                NavigationLink(value: session.id) {
                                    SessionCardView(session: session)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.top, 4)
                        .padding(.bottom, 20)
                    }
                    .background(Color(.systemGroupedBackground))
                }
            }
            .navigationTitle("任务")
            .searchable(text: $searchText, prompt: "搜索任务、内容或工作区")
            .refreshable {
                await store.refreshAll()
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    ConnectionStatusPill()
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        selectedWorkspacePath = selectedWorkspaceFilter ?? store.workspaces.first?.path ?? ""
                        showNewTaskSheet = true
                    } label: {
                        Image(systemName: "square.and.pencil")
                    }
                }
            }
            .onChange(of: store.notificationSessionId, initial: true) { _, id in
                guard let id else { return }
                navigationPath = NavigationPath([id])
                store.notificationSessionId = nil
            }
            .navigationDestination(for: String.self) { sessionId in
                ChatDetailView(sessionId: sessionId)
            }
            .sheet(isPresented: $showNewTaskSheet) {
                NavigationStack {
                    Form {
                        Section("选择电脑上的工作区") {
                            if store.workspaces.isEmpty {
                                TextField("输入工作区绝对路径", text: $selectedWorkspacePath)
                                    .font(.subheadline.monospaced())
                            } else {
                                ForEach(store.workspaces) { ws in
                                    Button {
                                        selectedWorkspacePath = ws.path
                                    } label: {
                                        HStack {
                                            Image(systemName: ws.pinned ? "pin.fill" : "folder.fill")
                                                .foregroundStyle(ws.pinned ? .orange : .blue)
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(ws.name)
                                                    .foregroundStyle(.primary)
                                                Text(ws.path)
                                                    .font(.caption2)
                                                    .foregroundStyle(.secondary)
                                                    .lineLimit(1)
                                            }
                                            Spacer()
                                            if selectedWorkspacePath == ws.path {
                                                Image(systemName: "checkmark")
                                                    .foregroundStyle(.blue)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    .navigationTitle("新建远程任务")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("取消") { showNewTaskSheet = false }
                        }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("开始") {
                                let target = selectedWorkspacePath.trimmingCharacters(in: .whitespacesAndNewlines)
                                guard !target.isEmpty else { return }
                                showNewTaskSheet = false
                                Task {
                                    if let created = await store.createSession(workspacePath: target) {
                                        navigationPath.append(created.id)
                                    }
                                }
                            }
                            .disabled(selectedWorkspacePath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }
                }
                .presentationDetents([.medium])
            }
        }
    }

    private var workspaceFilterStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                filterChip(title: "全部", count: store.sessions.count, isSelected: selectedWorkspaceFilter == nil) {
                    selectedWorkspaceFilter = nil
                }
                ForEach(availableWorkspaceFilters, id: \.path) { item in
                    filterChip(title: item.name, count: item.count, isSelected: selectedWorkspaceFilter == item.path) {
                        selectedWorkspaceFilter = (selectedWorkspaceFilter == item.path) ? nil : item.path
                    }
                }
            }
            .padding(.vertical, 2)
        }
    }

    private func filterChip(title: String, count: Int, isSelected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Text(title)
                    .font(.caption.weight(isSelected ? .semibold : .medium))
                    .lineLimit(1)
                Text("\(count)")
                    .font(.caption2.monospacedDigit())
                    .opacity(isSelected ? 0.85 : 0.6)
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 6)
            .foregroundStyle(isSelected ? Color.white : Color.primary)
            .background(
                isSelected ? Color.accentColor : Color(.secondarySystemGroupedBackground),
                in: Capsule()
            )
            .overlay(
                Capsule()
                    .strokeBorder(isSelected ? Color.clear : Color.primary.opacity(0.08), lineWidth: 0.6)
            )
        }
        .buttonStyle(.plain)
    }
}

private struct SessionCardView: View {
    let session: SessionSummary

    private var relativeTime: String {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var date = iso.date(from: session.updatedAt)
        if date == nil {
            iso.formatOptions = [.withInternetDateTime]
            date = iso.date(from: session.updatedAt)
        }
        guard let date else { return "" }
        let seconds = Date().timeIntervalSince(date)
        if seconds < 60 { return "刚刚" }
        if seconds < 3600 { return "\(Int(seconds / 60)) 分钟前" }
        if Calendar.current.isDateInToday(date) {
            let fmt = DateFormatter()
            fmt.dateFormat = "HH:mm"
            return fmt.string(from: date)
        }
        if Calendar.current.isDateInYesterday(date) {
            return "昨天"
        }
        let fmt = DateFormatter()
        fmt.dateFormat = "MM/dd"
        return fmt.string(from: date)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if session.running {
                    Circle()
                        .fill(Color.blue)
                        .frame(width: 8, height: 8)
                } else if session.pendingApprovalCount > 0 {
                    Circle()
                        .fill(Color.orange)
                        .frame(width: 8, height: 8)
                }
                Text(session.title)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer(minLength: 6)
                Text(relativeTime)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.tertiary)
            }

            if !session.preview.isEmpty {
                Text(session.preview)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            } else {
                Text("暂无消息内容")
                    .font(.subheadline)
                    .foregroundStyle(.tertiary)
            }

            HStack(spacing: 8) {
                HStack(spacing: 4) {
                    Image(systemName: "folder")
                        .font(.caption2)
                    Text(session.workspaceName)
                        .font(.caption)
                        .lineLimit(1)
                }
                .foregroundStyle(.secondary)

                Text("·")
                    .font(.caption)
                    .foregroundStyle(.quaternary)

                Text("\(session.messageCount) 条")
                    .font(.caption)
                    .foregroundStyle(.tertiary)

                Spacer()

                if session.running {
                    let runningColor = Color(red: 0.94, green: 0.24, blue: 0.28)
                    HStack(spacing: 5) {
                        DYWorkerLoadingIcon(size: 16)
                        Text("执行中")
                            .font(.caption2.weight(.medium))
                    }
                    .foregroundStyle(runningColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(runningColor.opacity(0.12), in: Capsule())
                } else if session.pendingApprovalCount > 0 {
                    Text("\(session.pendingApprovalCount) 待审核")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color.orange, in: Capsule())
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(session.pendingApprovalCount > 0 ? Color.orange.opacity(0.35) : Color.primary.opacity(0.05), lineWidth: 0.7)
        )
    }
}
