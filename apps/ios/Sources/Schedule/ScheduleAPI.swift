import SchotyAPI
import Foundation

typealias Schedule = Components.Schemas.Schedule
typealias ScheduleIssue = Components.Schemas.ScheduleIssue
typealias ReschedulePreview = Components.Schemas.ReschedulePreview
typealias Dashboard = Components.Schemas.Dashboard
typealias DashboardData = Components.Schemas.DashboardData

/// Schedule and reschedule (ADR 0049), dashboards (ADR 0050), push and Live Activity
/// tokens (ADR 0051) for one workspace.
extension IssueAPI {
    func schedule(from: String, to: String, view: String?) async throws -> Schedule {
        switch try await session.run({ try await $0.getSchedule(path: .init(workspace: workspace), query: .init(from: from, to: to, viewId: view)) }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func previewReschedule(_ issue: String, startDate: String?, dueDate: String?) async throws -> ReschedulePreview {
        switch try await session.run({
            try await $0.previewReschedule(path: .init(workspace: workspace, issue: issue), body: .json(.init(startDate: startDate, dueDate: dueDate)))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func applyReschedule(_ issue: String, token: String) async throws -> [Issue] {
        switch try await session.run({ try await $0.applyReschedule(path: .init(workspace: workspace, issue: issue), body: .json(.init(token: token))) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func dashboards() async throws -> [Dashboard] {
        var items: [Dashboard] = []
        var cursor: String?
        repeat {
            switch try await session.run({ try await $0.listDashboards(path: .init(workspace: workspace), query: .init(cursor: cursor)) }) {
            case .ok(let r): let page = try r.body.json; items += page.items; cursor = page.nextCursor
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        } while cursor != nil
        return items
    }

    func dashboardData(_ id: String) async throws -> DashboardData {
        switch try await session.run({
            try await $0.getDashboardData(path: .init(workspace: workspace, dashboard: id), query: .init(timeZone: TimeZone.current.identifier))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    private static func pushToken(_ token: String) -> Components.Schemas.PushTokenInput {
        .init(token: token, environment: PushCenter.environment == "sandbox" ? .sandbox : .production, topic: Bundle.main.bundleIdentifier ?? "")
    }

    func registerPushDevice(_ token: String) async throws {
        switch try await session.run({ try await $0.registerPushDevice(path: .init(workspace: workspace), body: .json(Self.pushToken(token))) }) {
        case .noContent: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func removePushDevice(_ token: String) async throws {
        switch try await session.run({ try await $0.removePushDevice(path: .init(workspace: workspace), body: .json(.init(token: token))) }) {
        case .noContent: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func registerLiveActivity(run: String, token: String) async throws {
        switch try await session.run({ try await $0.registerLiveActivity(path: .init(workspace: workspace, agentRun: run), body: .json(Self.pushToken(token))) }) {
        case .noContent: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }
}

extension APISession {
    /// Whether this account's server accepts push and Live Activity tokens (false for older servers).
    func pushEnabled() async throws -> Bool {
        try await run { try await $0.getInstance().ok.body.json.pushEnabled ?? false }
    }
}

/// `YYYY-MM-DD` in the local calendar, the API's date form.
let apiDate = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
