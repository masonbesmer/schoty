import ActivityKit
import SchotyAPI
import WidgetKit

/// Data the app leaves outside itself: the widgets' App Group snapshot and agent run
/// Live Activities. Both belong to one account session and organization (`scope`) and are
/// cleared when that changes, so another profile's work never shows on the Home or Lock Screen.
@MainActor enum DeviceData {
    struct Scope: Equatable {
        let session: ObjectIdentifier
        let org: String
    }

    private static var scope: Scope?

    static func clear(newScope: Scope?) {
        scope = newScope
        WidgetSnapshotStore.clear()
        WidgetCenter.shared.reloadAllTimelines()
        Task { await endActivities() }
    }

    private nonisolated static func endActivities() async {
        for activity in Activity<AgentRunAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    /// Writes My work for the widgets, unless the scope has changed meanwhile.
    static func write(_ dashboard: Components.Schemas.PersonalDashboard, scope: Scope, now: Date = .now) {
        guard scope == self.scope else { return }
        func items(_ issues: [Issue]) -> [WidgetSnapshot.Item] {
            issues.prefix(8).map { .init(key: $0.key, title: $0.title, dueDate: $0.dueDate) }
        }
        let soon = dashboard.overdue + dashboard.dueToday + dashboard.upcoming
        WidgetSnapshotStore.write(WidgetSnapshot(updatedAt: now, myWork: items(soon + dashboard.later), upcoming: items(soon)))
        WidgetCenter.shared.reloadAllTimelines()
    }
}
