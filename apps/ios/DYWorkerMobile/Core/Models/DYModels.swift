import Foundation
import UIKit

struct PairedHost: Codable, Identifiable, Equatable, Hashable {
    var id: String { hostId }
    let hostId: String
    var hostName: String
    var platform: String
    var relayUrl: String
    var deviceId: String
    var deviceToken: String
    var hostPublicKey: String
    var devicePrivateKeyRaw: String
    var pairedAt: Date
    var hostFingerprint: String? = nil
}

struct AccountHostSummary: Codable, Identifiable, Equatable, Hashable {
    var id: String { hostId }
    let hostId: String
    let hostName: String
    let platform: String
    let appVersion: String?
    let hostPublicKey: String?
    let hostFingerprint: String?
    let online: Bool
}

struct WorkspaceInfo: Codable, Identifiable, Hashable {
    var id: String { path }
    let path: String
    let name: String
    let pinned: Bool
    let sessionCount: Int?
}

struct HostSecurityInfo: Codable, Equatable {
    let managementMode: String?
    let orgName: String?
    let policyVersion: String?
    let allowDownloadOriginal: Bool?
    let allowShareOrExport: Bool?
    let allowCopyPreview: Bool?
    let watermarkEnabled: Bool?
    let watermarkText: String?
    let requireReauthForSensitive: Bool?
    let deviceTrust: String?
    let needsScopeUpgrade: Bool?
    let approvalAuthorityTrusted: Bool?
    let message: String?
}

struct HostInfo: Codable {
    let hostId: String
    let hostName: String
    let platform: String
    let appVersion: String
    var supportsPush: Bool?
    let model: String
    let approvalMode: String
    let workspaces: [WorkspaceInfo]
    let activeSessionId: String?
    let runningSessionIds: [String]?
    let security: HostSecurityInfo?
}

struct SessionSummary: Codable, Identifiable, Equatable {
    let id: String
    var title: String
    var workspacePath: String
    var updatedAt: String
    var messageCount: Int
    var running: Bool
    var pendingApprovalCount: Int
    var preview: String

    var workspaceName: String {
        let trimmed = workspacePath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "未指定工作区" }
        return URL(fileURLWithPath: trimmed).lastPathComponent
    }
}

struct ActivityItem: Codable, Identifiable, Equatable {
    let id: String
    let kind: String
    var title: String
    var detail: String?
    var status: String
    var durationMs: Double?
    var commentary: String?
    var children: [ActivityItem]?
    var branch: Branch?

    struct Branch: Codable, Equatable { let parentId: String }
}

extension Array where Element == ActivityItem {
    mutating func upsertActivity(_ item: ActivityItem) {
        if let parent = item.branch?.parentId {
            guard let index = firstIndex(where: { $0.id == parent }) else { return }
            var nested = item
            nested.branch = nil
            var children = self[index].children ?? []
            children.upsertActivity(nested)
            self[index].children = children
        } else if let index = firstIndex(where: { $0.id == item.id }) {
            self[index] = item
        } else {
            append(item)
        }
    }

    @discardableResult
    mutating func updateActivity(_ id: String, event: [String: Any]) -> Bool {
        for index in indices {
            if self[index].id == id {
                if let status = event["status"] as? String { self[index].status = status }
                if let detail = event["detail"] as? String { self[index].detail = detail }
                if let text = event["commentary"] as? String { self[index].commentary = text }
                if let ms = event["durationMs"] as? NSNumber { self[index].durationMs = ms.doubleValue }
                return true
            }
            if self[index].children?.updateActivity(id, event: event) == true { return true }
        }
        return false
    }
}

struct ProcessPlanStep: Codable, Equatable {
    let title: String
    let status: String
}

struct MessageProcess: Codable, Equatable {
    var reasoning: String?
    var durationMs: Double?
    var plan: [ProcessPlanStep]?
    var activities: [ActivityItem]
}

struct ApprovalBindingInfo: Codable, Equatable, Hashable {
    let actionId: String?
    let operationKind: String?
    let targetPath: String?
    let contentHash: String?
    let recipient: String?
    let expiresAt: String?
    let diffPreview: String?
    let recoveryPath: String?
}

struct ApprovalAction: Codable, Identifiable, Equatable {
    let id: String
    let kind: String?
    let title: String
    let details: String
    let impact: String?
    let binding: ApprovalBindingInfo?

    init(id: String, kind: String?, title: String, details: String, impact: String?, binding: ApprovalBindingInfo? = nil) {
        self.id = id
        self.kind = kind
        self.title = title
        self.details = details
        self.impact = impact
        self.binding = binding
    }
}

enum ApprovalSubmissionState: Equatable {
    case idle
    case submitting
    case confirmed(String)
    case unconfirmed(String)
}

struct QuestionRequest: Codable, Identifiable, Equatable {
    let id: String
    let question: String
    let options: [String]
    let header: String?
    let detail: String?
}

struct FileChangeSummary: Codable, Hashable {
    let path: String
    let added: Int
    let removed: Int
}

struct MessageAttachmentItem: Codable, Identifiable, Equatable, Hashable {
    let id: String
    let index: Int
    let name: String
    let mimeType: String
    let size: Int64
    let isImage: Bool

    var formattedSize: String {
        guard size > 0 else { return "" }
        if size < 1024 { return "\(size) B" }
        if size < 1024 * 1024 { return String(format: "%.1f KB", Double(size) / 1024) }
        return String(format: "%.1f MB", Double(size) / 1024 / 1024)
    }
}

struct ChatMessageItem: Codable, Identifiable, Equatable {
    let id: String
    let role: String
    var text: String
    var createdAt: String
    var runId: String?
    var reasoning: String?
    var processVersion: String?
    var plan: [ProcessPlanStep]?
    var durationMs: Double?
    var totalActivities: Int?
    var activities: [ActivityItem]
    var changes: [FileChangeSummary]?
    var attachmentNames: [String]?
    var attachments: [MessageAttachmentItem]?

    init(
        id: String = UUID().uuidString,
        role: String,
        text: String,
        createdAt: String = ISO8601DateFormatter().string(from: Date()),
        runId: String? = nil,
        reasoning: String? = nil,
        totalActivities: Int? = nil,
        activities: [ActivityItem] = [],
        changes: [FileChangeSummary]? = nil,
        attachmentNames: [String]? = nil,
        attachments: [MessageAttachmentItem]? = nil
    ) {
        self.id = id
        self.role = role
        self.text = text
        self.createdAt = createdAt
        self.runId = runId
        self.reasoning = reasoning
        self.totalActivities = totalActivities
        self.activities = activities
        self.changes = changes
        self.attachmentNames = attachmentNames
        self.attachments = attachments
    }

    var hasProcess: Bool {
        processVersion != nil || effectiveActivityCount > 0 || reasoning?.isEmpty == false || plan?.isEmpty == false
    }

    var process: MessageProcess {
        MessageProcess(reasoning: reasoning, durationMs: durationMs, plan: plan, activities: activities)
    }

    var effectiveActivityCount: Int {
        max(totalActivities ?? 0, activities.count)
    }
}

struct ModelCatalog: Codable, Equatable {
    struct Effort: Codable, Equatable {
        let value: String
        let label: String
    }
    struct Choice: Codable, Identifiable, Equatable {
        let id: String
        let name: String
        var effort: String
        let efforts: [Effort]
    }
    var selectedId: String?
    var choices: [Choice]

    mutating func select(_ choice: Choice) {
        selectedId = choice.id
        choices.removeAll { $0.id == choice.id }
        choices.insert(choice, at: 0)
    }

    static let demo = ModelCatalog(selectedId: "flash", choices: [
        Choice(id: "flash", name: "deepseek-flash", effort: "high", efforts: [
            Effort(value: "off", label: "关闭思考"), Effort(value: "high", label: "高"), Effort(value: "max", label: "最高")
        ]),
        Choice(id: "pro", name: "deepseek-pro", effort: "high", efforts: [
            Effort(value: "high", label: "高"), Effort(value: "max", label: "最高")
        ])
    ])
}

struct SessionDetail: Codable, Identifiable {
    var modelCatalog: ModelCatalog?
    let id: String
    var title: String
    var workspacePath: String
    var updatedAt: String
    var running: Bool
    var activeRunId: String?
    var isMixedSession: Bool?
    var filteredMessageCount: Int?
    var messages: [ChatMessageItem]
    var pendingApprovals: [ApprovalAction]
    var pendingQuestions: [QuestionRequest]
}

struct InboxEntry: Codable, Identifiable, Equatable {
    let id: String
    let kind: String // "approval" | "question"
    let source: String? // "active-session" | "inbox"
    let sessionId: String
    let sessionTitle: String?
    let tool: String?
    let title: String?
    let details: String?
    let impact: String?
    let question: String?
    let options: [String]?
    let createdAt: String
    var status: String // "pending" | "resolved" | "expired"
    var resolution: String?
}

struct WorkspaceFileEntry: Codable, Identifiable, Hashable {
    var id: String { path }
    let name: String
    let path: String
    let isDirectory: Bool
    let size: Int64
    let updatedAt: String?

    var formattedSize: String {
        guard !isDirectory else { return "文件夹" }
        if size < 1024 { return "\(size) B" }
        if size < 1024 * 1024 { return String(format: "%.1f KB", Double(size) / 1024) }
        return String(format: "%.1f MB", Double(size) / 1024 / 1024)
    }
}

struct RemoteFilePayload: Codable {
    let path: String
    let name: String
    let mimeType: String
    let isBinary: Bool
    let contentText: String?
    let dataBase64: String?
    let size: Int64
}

struct SafeSheetSummary: Codable, Identifiable, Equatable {
    var id: Int { index }
    let index: Int
    let name: String
    let rowCount: Int
    let columnCount: Int
}

struct SafePreviewSearchMatch: Codable, Identifiable, Equatable {
    var id: String { "\(page)-\(snippet.prefix(16))" }
    let page: Int
    let snippet: String
}

struct SafePreviewWatermark: Codable, Equatable {
    let enabled: Bool
    let text: String
}

private enum RawJSONValue: Codable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: RawJSONValue])
    case array([RawJSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? container.decode(Double.self) {
            self = .number(n)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let a = try? container.decode([RawJSONValue].self) {
            self = .array(a)
        } else if let o = try? container.decode([String: RawJSONValue].self) {
            self = .object(o)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let s): try container.encode(s)
        case .number(let n): try container.encode(n)
        case .bool(let b): try container.encode(b)
        case .object(let o): try container.encode(o)
        case .array(let a): try container.encode(a)
        case .null: try container.encodeNil()
        }
    }
}

struct SafeHTMLChartSpec: Codable, Identifiable, Equatable {
    var id: String { "\(containerId ?? "auto")|\(optionJSON.hashValue)|\(optionJSON.count)" }
    let containerId: String?
    let optionJSON: String

    private enum CodingKeys: String, CodingKey {
        case containerId
        case option
    }

    init(containerId: String?, optionJSON: String) {
        self.containerId = containerId
        self.optionJSON = optionJSON
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.containerId = try container.decodeIfPresent(String.self, forKey: .containerId)
        let rawOption = try container.decode(RawJSONValue.self, forKey: .option)
        let data = try JSONEncoder().encode(rawOption)
        self.optionJSON = String(data: data, encoding: .utf8) ?? "{}"
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(containerId, forKey: .containerId)
        if let data = optionJSON.data(using: .utf8),
           let raw = try? JSONDecoder().decode(RawJSONValue.self, from: data) {
            try container.encode(raw, forKey: .option)
        }
    }
}

struct SafeFilePreviewPayload: Codable {
    let path: String
    let name: String
    let size: Int64
    let mimeType: String
    let previewMode: String
    let classification: String?
    let summaryOnly: Bool?
    let page: Int?
    let totalPages: Int?
    let content: String?
    let language: String?
    let sheets: [SafeSheetSummary]?
    let activeSheetIndex: Int?
    let headers: [String]?
    let rows: [[String]]?
    let rowOffset: Int?
    let rowLimit: Int?
    let totalRows: Int?
    let redactedColumns: [String]?
    let searchMatches: [SafePreviewSearchMatch]?
    let dataBase64: String?
    let isSVG: Bool?
    var echartsCharts: [SafeHTMLChartSpec]? = nil
    var hasDynamicCharts: Bool? = nil
    let reason: String?
    let allowDownload: Bool
    let allowShare: Bool
    let allowCopy: Bool
    let previewOnly: Bool
    let fileVersionHash: String?
    let watermark: SafePreviewWatermark?
}

enum ConnectionStatus: Equatable {
    case disconnected
    case connecting
    case pendingApproval(String)
    case waitingForHost
    case connected
    case demo
    case error(String)

    var label: String {
        switch self {
        case .disconnected: return "未连接"
        case .connecting: return "连接中…"
        case .pendingApproval(let msg): return msg
        case .waitingForHost: return "等待电脑上线"
        case .connected: return "已连接"
        case .demo: return "本地演示"
        case .error(let msg): return msg
        }
    }

    var isOnline: Bool {
        if case .connected = self { return true }
        return false
    }
}

struct QRPairPayload: Codable {
    let relayUrl: String
    let code: String
    let hostName: String?
}

struct UploadAttachment {
    let name: String
    let mimeType: String
    let data: Data
    let previewImage: UIImage?

    init(name: String, mimeType: String, data: Data, previewImage: UIImage? = nil) {
        self.name = name
        self.mimeType = mimeType
        self.data = data
        self.previewImage = previewImage
    }
}
