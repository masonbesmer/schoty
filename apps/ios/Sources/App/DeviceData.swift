import ActivityKit
import Foundation
import SchotyAPI
import WidgetKit

/// Data the app leaves outside itself: the widgets' App Group snapshot and agent run
/// Live Activities, each tagged with the `DataScope` (installation, account, workspace)
/// it shows. Another scope's data is removed when a workspace opens, and an account's data
/// when it signs out, is forgotten or its session ends; reopening the same scope keeps it.
@MainActor enum DeviceData {
    /// The scope the snapshot on this device was written for (app storage, not the App Group).
    private static let lastScopeKey = "deviceDataScope.v1"
    /// The workspace allowed to write now; nil while switching.
    private static var current: (scope: DataScope, session: ObjectIdentifier)?

    private static var lastScope: DataScope? {
        get { UserDefaults.standard.data(forKey: lastScopeKey).flatMap { try? JSONDecoder().decode(DataScope.self, from: $0) } }
        set { UserDefaults.standard.set(try? newValue.map(JSONEncoder().encode), forKey: lastScopeKey) }
    }

    /// The workspace of `scope` opened in `session`.
    static func enter(_ scope: DataScope, session: ObjectIdentifier) {
        current = (scope, session)
        if lastScope != scope {
            clearSnapshot()
            lastScope = scope
        }
        Task { await endActivities { $0 != scope } }
    }

    /// Switching away: nothing may be written until the next `enter`.
    static func suspend() { current = nil }

    /// Removes one account's data: logout, forget, or a session the server ended.
    static func remove(instance: String, user: String) {
        func owned(_ scope: DataScope) -> Bool { scope.instance == instance && scope.user == user }
        if let scope = current?.scope, owned(scope) { current = nil }
        if let last = lastScope, owned(last) {
            clearSnapshot()
            lastScope = nil
        }
        Task { await endActivities { $0.instance == instance && $0.user == user } }
    }

    /// Removes one scope's data: its workspace refuses the account until it enrolls in two-factor.
    static func leave(_ scope: DataScope) {
        if current?.scope == scope { current = nil }
        if lastScope == scope {
            clearSnapshot()
            lastScope = nil
        }
        Task { await endActivities { $0 == scope } }
    }

    /// My work for the widgets, unless the workspace changed meanwhile.
    static func write(_ dashboard: Components.Schemas.PersonalDashboard, scope: DataScope, session: ObjectIdentifier, now: Date = .now) {
        guard let current, current.scope == scope, current.session == session else { return }
        WidgetSnapshotStore.write(snapshot(dashboard, now: now))
        WidgetCenter.shared.reloadAllTimelines()
    }

    static func snapshot(_ dashboard: Components.Schemas.PersonalDashboard, now: Date) -> WidgetSnapshot {
        func items(_ issues: [Issue]) -> [WidgetSnapshot.Item] {
            issues.prefix(8).map { .init(key: $0.key, title: $0.title, dueDate: $0.dueDate) }
        }
        let soon = dashboard.overdue + dashboard.dueToday + dashboard.upcoming
        return WidgetSnapshot(updatedAt: now, myWork: items(soon + dashboard.later), upcoming: items(soon))
    }

    private static func clearSnapshot() {
        WidgetSnapshotStore.clear()
        WidgetCenter.shared.reloadAllTimelines()
    }

    nonisolated static func endActivities(where matches: @Sendable (DataScope) -> Bool) async {
        for activity in Activity<AgentRunAttributes>.activities where matches(activity.attributes.scope) {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    /// Brings this scope's Live Activities up to date with their runs (workspace load and
    /// foreground), ending finished ones, whether or not the server pushes updates.
    nonisolated static func refreshActivities(_ api: IssueAPI) async {
        let scope = api.scope
        for activity in Activity<AgentRunAttributes>.activities where activity.attributes.scope == scope {
            do {
                let run = try await api.agentRun(activity.attributes.runID)
                let content = liveActivityContent(run)
                if run.state.finished { await activity.end(content, dismissalPolicy: .default) } else { await activity.update(content) }
            } catch let problem as APIProblem where problem.status == 404 {
                await activity.end(nil, dismissalPolicy: .immediate) // The run is gone or no longer readable.
            } catch {
                WidgetSnapshotStore.log.error("Live Activity refresh failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }
}

extension IssueAPI {
    var scope: DataScope { .init(instance: session.account.instanceID, user: session.account.userID, workspace: workspace) }
}

/// The Live Activity state for a run, as the server pushes it; stale after 15 minutes without an update.
func liveActivityContent(_ run: AgentRun) -> ActivityContent<AgentRunAttributes.ContentState> {
    let stages = run.stages ?? []
    return ActivityContent(state: .init(state: run.state.rawValue, stagesDone: stages.filter { $0.state == .succeeded }.count,
                                        stagesTotal: stages.count, updatedAt: run.updatedAt),
                           staleDate: .now.addingTimeInterval(15 * 60))
}
