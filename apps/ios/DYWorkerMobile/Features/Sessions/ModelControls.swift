import SwiftUI

struct ModelControls: View {
    @Environment(AppStore.self) private var store
    let sessionId: String
    let catalog: ModelCatalog
    @Binding var choice: ModelCatalog.Choice?
    @State private var showModels = false
    @State private var expanded: ModelCatalog?
    @State private var loading = false
    @State private var filter = ""

    private var current: ModelCatalog.Choice? {
        choice ?? catalog.choices.first { $0.id == catalog.selectedId }
    }

    private var options: [ModelCatalog.Choice] {
        (expanded ?? catalog).choices.filter { filter.isEmpty || $0.name.localizedCaseInsensitiveContains(filter) }
    }

    private var summary: String {
        guard let current else { return "选择模型" }
        let effort = current.efforts.first { $0.value == current.effort }
        return current.name + (effort.map { " · " + $0.label } ?? "")
    }

    private func effortBinding(_ model: ModelCatalog.Choice) -> Binding<String> {
        Binding(get: { model.effort }, set: { value in
            var next = model
            next.effort = value
            choice = next
        })
    }

    private func effortPicker(_ model: ModelCatalog.Choice) -> some View {
        Picker("思考强度", selection: effortBinding(model)) {
            ForEach(model.efforts, id: \.value) { Text($0.label).tag($0.value) }
        }
    }

    private func openSettings() {
        filter = ""
        expanded = nil
        showModels = true
    }

    var body: some View {
        Menu {
            if let current, !current.efforts.isEmpty {
                Section("思考强度") { effortPicker(current).pickerStyle(.inline) }
            }
            Section("模型") {
                ForEach(catalog.choices.prefix(5)) { model in
                    Button {
                        if model.id != current?.id { choice = model }
                    } label: {
                        if model.id == current?.id { Label(model.name, systemImage: "checkmark") }
                        else { Text(model.name) }
                    }
                }
            }
            Button("全部设置", systemImage: "slider.horizontal.3", action: openSettings)
        } label: {
            Image(systemName: "slider.horizontal.3")
        } primaryAction: {
            openSettings()
        }
        .accessibilityLabel("模型与思考强度")
        .accessibilityValue(summary)
        .accessibilityHint("轻点打开设置，长按快速切换")
        .sensoryFeedback(.selection, trigger: choice) { _, next in next != nil }
        .sheet(isPresented: $showModels) {
            NavigationStack {
                List {
                    if let model = current {
                        Section {
                            if model.efforts.isEmpty {
                                Text("此模型不支持调整思考强度").foregroundStyle(.secondary)
                            } else if model.efforts.count <= 4 && model.efforts.allSatisfy({ $0.label.count <= 4 }) {
                                effortPicker(model).pickerStyle(.segmented)
                            } else {
                                effortPicker(model)
                            }
                        } header: {
                            Text("思考强度")
                        } footer: {
                            Text("仅用于当前会话，从下一条消息生效。")
                        }
                    }
                    Section("模型") {
                        ForEach(options) { item in
                            Button {
                                if item.id != current?.id { choice = item }
                            } label: {
                                HStack {
                                    Text(item.name).foregroundStyle(.primary)
                                    Spacer()
                                    if current?.id == item.id { Image(systemName: "checkmark").fontWeight(.semibold) }
                                }
                                .contentShape(Rectangle())
                            }
                            .accessibilityAddTraits(current?.id == item.id ? .isSelected : [])
                        }
                        if loading { ProgressView("正在获取更多模型…") }
                        else if options.isEmpty { Text("没有匹配的模型").foregroundStyle(.secondary) }
                    }
                }
                .searchable(text: $filter, prompt: "搜索模型")
                .navigationTitle("模型与思考强度")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("完成") { showModels = false }
                    }
                }
                .task {
                    loading = true
                    expanded = await store.listModels(sessionId: sessionId)
                    loading = false
                }
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
    }
}
