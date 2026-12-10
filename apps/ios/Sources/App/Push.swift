import Observation
import UIKit
import UserNotifications

/// The `schoty` dictionary of a notification push (ADR 0051): which installation,
/// workspace and notification it is about. Nothing else is trusted from a payload.
struct PushPayload: Equatable, Sendable {
    let instance: String
    let workspace: String
    let notification: String

    init?(_ userInfo: [AnyHashable: Any]) {
        guard let schoty = userInfo["schoty"] as? [String: Any],
              let instance = (schoty["instance"] as? String).flatMap(UUID.init(uuidString:)),
              let workspace = (schoty["workspace"] as? String ?? schoty["org"] as? String).flatMap(UUID.init(uuidString:)),
              let notification = (schoty["notification"] as? String).flatMap(UUID.init(uuidString:)) else { return nil }
        // Same form as `AccountKey.instanceID` and the API's IDs.
        self.instance = instance.uuidString.lowercased()
        self.workspace = workspace.uuidString.lowercased()
        self.notification = notification.uuidString.lowercased()
    }

    init(instance: String, workspace: String, notification: String) {
        self.instance = instance
        self.workspace = workspace
        self.notification = notification
    }
}

/// The APNs device token and tapped notifications, handed to the account screen model.
@MainActor @Observable
final class PushCenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PushCenter()

    /// Hex APNs token, once the system has registered this app.
    var deviceToken: String?
    /// The last tapped notification, until the account model takes it.
    var tapped: PushPayload?
    /// Why the system could not register this app with APNs, until a retry succeeds.
    var registrationError: String?

    /// The environment this build's entitlement uses (sandbox for Debug, production for Release).
    nonisolated static var environment: String { Bundle.main.object(forInfoDictionaryKey: "SchotyPushEnvironment") as? String ?? "production" }

    /// Asks for permission; only ever called from a button in the account screen. Throws when
    /// the system could not ask; returns false when the person declined.
    func requestPermission() async throws -> Bool {
        let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound])
        if granted { register() }
        return granted
    }

    func register() {
        registrationError = nil
        UIApplication.shared.registerForRemoteNotifications()
    }

    /// Re-registers at launch when the person already allowed notifications (the token can change).
    func registerIfAuthorized() async {
        if await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .authorized {
            register()
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let payload = PushPayload(response.notification.request.content.userInfo) else { return }
        await MainActor.run { tapped = payload }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .badge]
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        AttachmentPreviews.removeAll()
        AttachmentPreviews.removeLegacy()
        UNUserNotificationCenter.current().delegate = PushCenter.shared
        Task { await PushCenter.shared.registerIfAuthorized() }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushCenter.shared.deviceToken = deviceToken.map { String(format: "%02x", $0) }.joined()
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        PushCenter.shared.registrationError = error.localizedDescription
    }
}
