import Foundation

/// What the widgets show (docs/07): key, title and due date of the active profile's open
/// assigned issues, written by the app into the App Group. No credentials, server
/// addresses or account details; cleared on logout and profile or organization switch.
struct WidgetSnapshot: Codable, Equatable, Sendable {
    struct Item: Codable, Equatable, Sendable, Identifiable {
        let key: String
        let title: String
        let dueDate: String?
        var id: String { key }
    }

    let updatedAt: Date
    /// Open issues assigned to the person, soonest due first.
    let myWork: [Item]
    /// Overdue and due within seven days.
    let upcoming: [Item]

    static let staleAfter: TimeInterval = 3600
    func isStale(at now: Date) -> Bool { now.timeIntervalSince(updatedAt) >= Self.staleAfter }
}

enum WidgetSnapshotStore {
    static let myWorkKind = "MyWork"
    static let upcomingKind = "UpcomingDeadlines"
    private static let key = "widgetSnapshot.v1"

    /// The App Group named in Info.plist (derived from the bundle prefix at build time).
    private static var defaults: UserDefaults? {
        (Bundle.main.object(forInfoDictionaryKey: "SchotyAppGroup") as? String).flatMap(UserDefaults.init(suiteName:))
    }

    static func read() -> WidgetSnapshot? {
        defaults?.data(forKey: key).flatMap { try? JSONDecoder().decode(WidgetSnapshot.self, from: $0) }
    }

    static func write(_ snapshot: WidgetSnapshot) {
        defaults?.set(try? JSONEncoder().encode(snapshot), forKey: key)
    }

    static func clear() { defaults?.removeObject(forKey: key) }
}
