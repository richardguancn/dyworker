import SwiftUI

func processElapsed(_ ms: Double?) -> String? {
    guard let ms, ms > 0, ms.isFinite else { return nil }
    if ms < 1000 { return "不足 1 秒" }
    let seconds = Int(min(ms / 1000, 999999999).rounded())
    return seconds < 60 ? "\(seconds) 秒" : "\(seconds / 60) 分 \(seconds % 60) 秒"
}

struct ProcessTimeline: View {
    @Environment(AppStore.self) private var store
    let sessionId: String
    let message: ChatMessageItem
    let streaming: Bool
    var query = ""
    @State private var loaded: MessageProcess?
    @State private var loadedVersion: String?
    @State private var error: String?
    @State private var retry = 0

    var body: some View {
        Group {
            if let version = message.processVersion {
                if let loaded, loadedVersion == version {
                    rows(loaded)
                } else if let error {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(error).font(.footnote).foregroundStyle(.secondary)
                        Button("重新加载") { retry += 1 }
                    }
                } else {
                    ProgressView("正在读取完整过程…").font(.footnote)
                }
            } else {
                rows(message.process)
            }
        }
        .task(id: "\(message.processVersion ?? "")-\(retry)") {
            guard let version = message.processVersion, loadedVersion != version else { return }
            error = nil
            do {
                if retry > 0 { _ = await store.fetchSessionDetail(sessionId) }
                try Task.checkCancellation()
                let data = try await store.fetchProcess(sessionId: sessionId, messageId: message.id, version: version)
                try Task.checkCancellation()
                loaded = data
                loadedVersion = version
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
    }

    private func matches(_ item: ActivityItem) -> Bool {
        query.isEmpty || [item.title, item.commentary, item.detail].compactMap { $0 }.contains {
            $0.localizedCaseInsensitiveContains(query)
        } || item.children?.contains(where: matches) == true
    }

    private func rows(_ process: MessageProcess) -> some View {
        let activities = process.activities
        let missing = max(0, message.effectiveActivityCount - activities.count)
        let indices = activities.indices.filter { matches(activities[$0]) }
        let plan = (process.plan ?? []).filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) }
        let legacy = activities.contains { $0.kind == "thinking" && $0.detail?.isEmpty == false } ? nil : process.reasoning
        let showLegacy = legacy?.isEmpty == false && (query.isEmpty || legacy?.localizedCaseInsensitiveContains(query) == true)
        return LazyVStack(alignment: .leading, spacing: 12) {
            if !plan.isEmpty {
                DisclosureGroup("任务计划 · \(plan.count) 项") {
                    ForEach(plan.indices, id: \.self) { i in
                        let step = plan[i]
                        Label(step.title, systemImage: step.status == "completed" ? "checkmark.circle" :
                              (step.status == "in_progress" ? "circle.dotted" : "circle"))
                            .font(.subheadline)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 3)
                    }
                }
                .font(.subheadline.weight(.medium))
            }
            if missing > 0 {
                Label("电脑端未传回前 \(missing) 步，请更新电脑端后重试。", systemImage: "info.circle")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if showLegacy {
                ProcessRow(item: ActivityItem(id: "legacy", kind: "thinking", title: "思考过程",
                                             detail: legacy, status: streaming ? "running" : "success"),
                           number: "", streaming: streaming, searching: !query.isEmpty)
            }
            ForEach(indices, id: \.self) { index in
                ProcessRow(item: activities[index], number: "\(missing + index + 1)",
                           streaming: streaming, searching: !query.isEmpty)
                    .id(activities[index].id)
            }
            if !query.isEmpty && indices.isEmpty && !showLegacy && plan.isEmpty {
                ContentUnavailableView.search(text: query)
            }
        }
    }
}

private struct ProcessRow: View {
    @Environment(AppStore.self) private var store
    let item: ActivityItem
    let number: String
    let streaming: Bool
    let searching: Bool
    @State private var expanded = false

    private var title: String {
        if item.kind == "thinking" { return streaming && item.status == "running" ? "正在思考…" : "思考过程" }
        if item.kind == "run_command", item.title.hasPrefix("运行命令：") || item.title.hasPrefix("运行命令:") {
            let command = item.title.dropFirst(5).trimmingCharacters(in: .whitespacesAndNewlines)
            let verb = item.status == "error" ? "运行失败" : item.status == "running" ? "正在运行" : "已运行"
            return verb + " " + command
        }
        return item.title.isEmpty ? "执行操作" : item.title
    }

    private var icon: String {
        if item.status == "error" { return "xmark.circle" }
        switch item.kind {
        case "thinking": return "brain"
        case "run_command": return "terminal"
        case "dispatch_agent": return "person.2"
        case "commentary": return "clock.arrow.circlepath"
        default: return "checkmark"
        }
    }

    private var isNote: Bool { item.kind == "commentary" && item.title != "上下文已压缩" }
    private var expandable: Bool {
        item.detail?.isEmpty == false || item.children?.isEmpty == false || item.kind == "run_command"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            if isNote {
                note(item.detail?.isEmpty == false ? item.detail! : item.title)
            } else {
                Button {
                    expanded.toggle()
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        if !number.isEmpty {
                            Text(number).monospacedDigit().font(.caption).foregroundStyle(.tertiary)
                        }
                        if item.status == "running" && streaming {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: icon).font(.footnote)
                        }
                        Text(title).lineLimit(expanded ? nil : 1).truncationMode(.tail)
                        if let duration = processElapsed(item.durationMs) {
                            Text(duration).font(.caption.monospacedDigit()).fixedSize()
                        }
                        if let children = item.children, !children.isEmpty {
                            Text("\(children.count) 项").font(.caption).fixedSize()
                        }
                        if expandable {
                            Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption2)
                        }
                    }
                    .font(.subheadline)
                    .foregroundStyle(item.status == "error" ? Color.red : Color.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!expandable)
                .accessibilityLabel([number.isEmpty ? nil : "第\(number)步", title, processElapsed(item.durationMs)].compactMap { $0 }.joined(separator: "，"))
                .accessibilityValue(expandable ? (expanded ? "已展开" : "已收起") : "")
                if expanded {
                    if let detail = item.detail, !detail.isEmpty {
                        Text(detail)
                            .font(item.kind == "thinking" ? .subheadline : .footnote.monospaced())
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(12)
                            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
                    }
                    if let children = item.children {
                        ForEach(children.indices, id: \.self) { i in
                            ProcessRow(item: children[i], number: "\(number).\(i + 1)", streaming: streaming, searching: searching)
                                .padding(.leading, 14)
                        }
                    }
                }
            }
            if let commentary = item.commentary, !commentary.isEmpty {
                note(commentary)
            }
        }
        .onChange(of: searching, initial: true) { _, value in if value { expanded = true } }
        .contextMenu {
            if store.allowCopyContent {
                Button("复制此步骤", systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = [item.title, item.detail, item.commentary].compactMap { $0 }.joined(separator: "\n")
                }
            }
        }
    }

    private func note(_ text: String) -> some View {
        MarkdownContentView(content: text, allowCopy: store.allowCopyContent)
            .equatable()
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct ProcessStepsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppStore.self) private var store
    let sessionId: String
    let reference: ChatMessageItem
    @State private var query = ""

    var body: some View {
        let detail = store.sessionDetails[sessionId]
        let message = detail?.messages.first { $0.id == reference.id } ?? detail?.messages.last {
            reference.runId != nil && $0.role == "assistant" && $0.runId == reference.runId
        }
        NavigationStack {
            ScrollView {
                if let message {
                    ProcessTimeline(sessionId: sessionId, message: message,
                                    streaming: detail?.running == true && detail?.messages.last?.id == message.id,
                                    query: query.trimmingCharacters(in: .whitespacesAndNewlines))
                        .padding(18)
                } else {
                    ContentUnavailableView("这条消息已不可用", systemImage: "bubble.left")
                }
            }
            .background(Color(.systemGroupedBackground))
            .searchable(text: $query, prompt: "搜索过程说明、命令和结果")
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("处理过程 · \(message?.effectiveActivityCount ?? 0) 步")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
        }
    }
}
