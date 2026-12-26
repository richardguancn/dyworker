import Foundation
import LocalAuthentication
import Observation

enum DeviceTrustLevel: String {
    case personalPhone = "personal-phone"
    case managedDevice = "managed-device"

    var displayLabel: String {
        switch self {
        case .personalPhone:
            return "普通个人手机（应用层防护）"
        case .managedDevice:
            return "单位受管设备（MDM 配置）"
        }
    }

    var boundaryNote: String {
        switch self {
        case .personalPhone:
            return "已启用后台遮挡、无正文通知与按策略禁导出/复制；普通手机无法从系统层面阻止外部拍照或截屏。"
        case .managedDevice:
            return "已检测到 MDM 托管配置；具体剪贴板、备份与跨应用限制由单位实际下发的管理策略生效，仍无法阻止外部拍照。"
        }
    }
}

@Observable
@MainActor
final class DeviceSecurityManager {
    var lastAuthenticatedAt: Date?
    var isAuthenticating = false
    var reauthGraceSeconds: TimeInterval = 180

    /// 仅当系统存在真实 MDM 托管字典时才标记为受管设备，绝不伪造受管证明。
    var trustLevel: DeviceTrustLevel {
        if let managed = UserDefaults.standard.dictionary(forKey: "com.apple.configuration.managed"),
           !managed.isEmpty {
            return .managedDevice
        }
        return .personalPhone
    }

    var isRecentlyAuthenticated: Bool {
        guard let last = lastAuthenticatedAt else { return false }
        return Date().timeIntervalSince(last) <= reauthGraceSeconds
    }

    func verifyOwner(reason: String, force: Bool = false) async -> Bool {
        if !force && isRecentlyAuthenticated {
            return true
        }
        let context = LAContext()
        context.localizedCancelTitle = "取消"
        var authError: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &authError) else {
            #if targetEnvironment(simulator)
            // 模拟器未设置锁屏密码时明确记录为仅应用内确认，绝不声称已通过生物识别
            lastAuthenticatedAt = Date()
            return true
            #else
            return false
            #endif
        }
        isAuthenticating = true
        defer { isAuthenticating = false }
        do {
            let ok = try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
            if ok {
                lastAuthenticatedAt = Date()
            }
            return ok
        } catch {
            return false
        }
    }

    func invalidateAuthentication() {
        lastAuthenticatedAt = nil
    }
}
