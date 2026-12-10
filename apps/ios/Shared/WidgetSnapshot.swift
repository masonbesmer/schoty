import Foundation
import os

/// Whose data a widget snapshot or Live Activity shows: one account on one installation, in
/// one workspace. Identifiers only; it never leaves the app's own storage except inside
/// Live Activity attributes, which the system keeps for the app.
struct DataScope: Codable, Hashable, Sendable {
    let instance: String
    let user: String
    let workspace: String
    /// Stored as "org" by Schoty 1, so saved data still decodes after the update (ADR 0083).
    enum CodingKeys: String, CodingKey { case instance, user, workspace = "org" }
}

/// What the widgets show (docs/07): key, title and due date of the active profile's open
/// assigned issues, written by the app into the App Group. No credentials, server
/// addresses or account details; cleared on logout and when the profile or workspace changes.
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

    /// Timeline entry dates: now, plus the moment a fresh snapshot turns stale so the label appears.
    static func timelineDates(_ snapshot: WidgetSnapshot?, now: Date) -> [Date] {
        guard let snapshot, !snapshot.isStale(at: now) else { return [now] }
        return [now, snapshot.updatedAt.addingTimeInterval(staleAfter)]
    }
}

enum WidgetSnapshotStore {
    static let myWorkKind = "MyWork"
    static let upcomingKind = "UpcomingDeadlines"
    static let log = Logger(subsystem: "dev.schoty", category: "widgets")
    private static let key = "widgetSnapshot.v1"

    /// The App Group named in Info.plist (derived from the bundle prefix at build time).
    private static var defaults: UserDefaults? {
        let group = Bundle.main.object(forInfoDictionaryKey: "SchotyAppGroup") as? String
        guard let defaults = group.flatMap(UserDefaults.init(suiteName:)) else {
            log.fault("App Group \(group ?? "(not in Info.plist)", privacy: .public) is unavailable")
            assertionFailure("App Group unavailable")
            return nil
        }
        return defaults
    }

    static func read() -> WidgetSnapshot? {
        guard let data = defaults?.data(forKey: key) else { return nil }
        do { return try JSONDecoder().decode(WidgetSnapshot.self, from: data) } catch {
            log.error("widget snapshot unreadable: \(error.localizedDescription, privacy: .public)")
            return nil
        }
    }

    /// Keeps the previous snapshot if this one cannot be encoded.
    static func write(_ snapshot: WidgetSnapshot) {
        do { defaults?.set(try JSONEncoder().encode(snapshot), forKey: key) } catch {
            log.error("widget snapshot not written: \(error.localizedDescription, privacy: .public)")
        }
    }

    static func clear() { defaults?.removeObject(forKey: key) }
}
