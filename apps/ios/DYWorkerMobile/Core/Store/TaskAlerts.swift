import AudioToolbox
import CryptoKit
import Observation
import UIKit
import UserNotifications

enum MessageSound {
    private static let sound: SystemSoundID? = {
        guard let url = Bundle.main.url(forResource: "Send", withExtension: "wav") else { return nil }
        var id: SystemSoundID = 0
        return AudioServicesCreateSystemSoundID(url as CFURL, &id) == kAudioServicesNoError ? id : nil
    }()

    static func sent() {
        if let sound { AudioServicesPlaySystemSound(sound) }
    }
}

@Observable @MainActor
final class TaskAlerts {
    static let shared = TaskAlerts()
    var deviceToken = ""
    var requestedTask: String?
    var foregroundNotice: String?
    private var recent: [String] = []

    func enable() async {
        let center = UNUserNotificationCenter.current()
        let allowed = (try? await center.requestAuthorization(options: [.alert, .sound])) == true
        if allowed { UIApplication.shared.registerForRemoteNotifications() }
        else { deviceToken = "" }
    }

    static func tag(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    func completed(hostId: String, sessionId: String, runId: String) {
        let id = Self.tag(sessionId + ":" + runId)
        guard !recent.contains(id) else { return }
        recent = Array(recent.suffix(127)) + [id]
        let task = Self.tag(hostId + ":" + sessionId)
        Task {
            let center = UNUserNotificationCenter.current()
            let settings = await center.notificationSettings()
            if settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional {
                let content = UNMutableNotificationContent()
                content.title = "任务已完成"
                content.body = "轻点查看电脑端的处理结果。"
                content.sound = .default
                content.userInfo = ["task": task, "notification": id]
                do {
                    try await center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
                    return
                } catch {}
            }
            foregroundNotice = task
            try? await Task.sleep(for: .seconds(4))
            if foregroundNotice == task { foregroundNotice = nil }
        }
    }
}

final class NotificationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken data: Data) {
        TaskAlerts.shared.deviceToken = data.map { String(format: "%02x", $0) }.joined()
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let task = response.notification.request.content.userInfo["task"] as? String else { return }
        await MainActor.run { TaskAlerts.shared.requestedTask = task }
    }
}
