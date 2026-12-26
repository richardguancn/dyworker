import SwiftUI

struct InboxView: View {
    @Environment(AppStore.self) private var store

    private var pendingItems: [InboxEntry] {
        store.inboxItems.filter { $0.status == "pending" }
    }

    private var settledItems: [InboxEntry] {
        store.inboxItems.filter { $0.status != "pending" }
    }

    var body: some View {
        NavigationStack {
            Group {
                if store.inboxItems.isEmpty {
                    ContentUnavailableView(
                        "暂时没有待审核消息",
                        systemImage: "checkmark.seal",
                        description: Text("电脑端运行任务或后台计划遇到需要审核的操作、或向你提问时，都会实时同步到这里。")
                    )
                } else {
                    List {
                        if !pendingItems.isEmpty {
                            Section("待审核与提问（\(pendingItems.count)）") {
                                ForEach(pendingItems) { item in
                                    PendingInboxRow(item: item)
                                }
                            }
                        }

                        if !settledItems.isEmpty {
                            Section("已处理记录") {
                                ForEach(settledItems) { item in
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack(spacing: 6) {
                                            Image(systemName: item.status == "resolved" ? "checkmark.circle.fill" : "clock.badge.exclamationmark")
                                                .foregroundStyle(item.status == "resolved" ? .green : .secondary)
                                            Text(item.title ?? item.question ?? "审核事项")
                                                .font(.subheadline.weight(.medium))
                                                .lineLimit(1)
                                        }
                                        if let sTitle = item.sessionTitle, !sTitle.isEmpty {
                                            Text(sTitle)
                                                .font(.caption2)
                                                .foregroundStyle(.tertiary)
                                        }
                                        if let resolution = item.resolution, !resolution.isEmpty {
                                            Text(resolution)
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                        }
                                    }
                                    .padding(.vertical, 2)
                                }
                            }
                        }
                    }
                    .listStyle(.insetGrouped)
                }
            }
            .navigationTitle("待处理")
            .refreshable {
                await store.fetchInbox()
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    ConnectionStatusPill()
                }
            }
        }
    }
}

private struct PendingInboxRow: View {
    @Environment(AppStore.self) private var store
    let item: InboxEntry
    @State private var replyText = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: item.kind == "question" ? "questionmark.circle.fill" : "shield.lefthalf.filled")
                    .foregroundStyle(item.kind == "question" ? .blue : .orange)
                Text(item.kind == "question" ? "助手提问" : "待审核操作")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(item.kind == "question" ? .blue : .orange)
                if item.source == "active-session" {
                    Text("实时")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(Color.orange, in: Capsule())
                }
                Spacer()
                if let tool = item.tool, !tool.isEmpty {
                    Text(tool)
                        .font(.caption2.monospaced())
                        .foregroundStyle(.secondary)
                }
            }

            if let sTitle = item.sessionTitle, !sTitle.isEmpty {
                HStack(spacing: 4) {
                    Image(systemName: "bubble.left")
                        .font(.caption2)
                    Text("来源任务：\(sTitle)")
                        .font(.caption)
                        .lineLimit(1)
                }
                .foregroundStyle(.secondary)
            }

            Text(item.title ?? item.question ?? "待确认事项")
                .font(.headline)

            if let details = item.details, !details.isEmpty {
                Text(details)
                    .font(.caption.monospaced())
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 8))
            }

            if let impact = item.impact, !impact.isEmpty {
                Text(impact)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if item.kind == "question" {
                if let questionText = item.question, !questionText.isEmpty, questionText != item.title {
                    Text(questionText)
                        .font(.subheadline)
                        .foregroundStyle(.primary)
                }
                if let options = item.options, !options.isEmpty {
                    ForEach(options, id: \.self) { opt in
                        Button {
                            Task { await store.resolveInbox(id: item.id, answer: opt) }
                        } label: {
                            Text(opt)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .buttonStyle(.bordered)
                    }
                }
                HStack {
                    TextField("输入回复…", text: $replyText)
                        .textFieldStyle(.roundedBorder)
                    Button("发送") {
                        let ans = replyText.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !ans.isEmpty else { return }
                        Task { await store.resolveInbox(id: item.id, answer: ans) }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(replyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            } else {
                let subState = store.approvalSubmissionStates[item.id] ?? .idle
                let isSubmitting: Bool = {
                    if case .submitting = subState { return true }
                    return false
                }()
                switch subState {
                case .idle:
                    EmptyView()
                case .submitting:
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text("正在等待电脑端确认…")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                case .confirmed(let msg):
                    Text(msg).font(.caption).foregroundStyle(.green)
                case .unconfirmed(let msg):
                    VStack(alignment: .leading, spacing: 6) {
                        Text("未确认：\(msg)").font(.caption).foregroundStyle(.red)
                        Button("核对结果") {
                            Task { await store.fetchInbox() }
                        }
                        .font(.caption.weight(.semibold))
                        .buttonStyle(.bordered)
                    }
                }
                HStack(spacing: 10) {
                    Button(role: .destructive) {
                        Task { await store.resolveInbox(id: item.id, approved: false) }
                    } label: {
                        Text("拒绝")
                            .frame(maxWidth: .infinity)
                            .fontWeight(.semibold)
                    }
                    .buttonStyle(.bordered)
                    .disabled(isSubmitting)

                    Button {
                        Task { await store.resolveInbox(id: item.id, approved: true) }
                    } label: {
                        Text("允许执行")
                            .frame(maxWidth: .infinity)
                            .fontWeight(.semibold)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(isSubmitting)
                }
            }
        }
        .padding(.vertical, 6)
    }
}
