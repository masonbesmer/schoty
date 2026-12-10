import SchotyAPI
import SwiftUI

typealias NotificationLevel = Components.Schemas.NotificationLevel

/// The caller's notification level per project (ADR 0056). No stored rule means `participating`.
extension IssueAPI {
    func notificationLevels() async throws -> [String: NotificationLevel] {
        switch try await session.run({ try await $0.listNotificationRules(path: .init(workspace: workspace)) }) {
        case .ok(let r): return Dictionary(try r.body.json.items.map { ($0.projectId, $0.level) }) { a, _ in a }
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func setNotificationLevel(_ project: String, _ level: NotificationLevel) async throws {
        switch try await session.run({
            try await $0.setNotificationRule(path: .init(workspace: workspace, project: project), body: .json(.init(level: level)))
        }) {
        case .ok: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }
}

extension NotificationLevel {
    var label: String {
        switch self {
        case .participating: "Participating"
        case .all: "All activity"
        case .mute: "Muted"
        }
    }

    var explanation: String {
        switch self {
        case .participating: "Issues you created or are assigned to, and mentions."
        case .all: "Also every new issue, comment and status change you can see."
        case .mute: "Only mentions, assignments and agent approval requests."
        }
    }
}

/// Settings › Notifications by project, for the open workspace.
struct NotificationLevelsSection: View {
    let model: AccountScreenModel

    var body: some View {
        Section {
            ForEach(model.projects, id: \.id) { project in
                let level = model.notificationLevels[project.id] ?? .participating
                Picker(selection: Binding(get: { level }, set: { next in Task { await model.setNotificationLevel(project.id, next) } })) {
                    ForEach(NotificationLevel.allCases, id: \.self) { Text($0.label).tag($0) }
                } label: {
                    VStack(alignment: .leading) {
                        Text(project.name)
                        Text(level.explanation).font(.footnote).foregroundStyle(.readableSecondary)
                    }
                }
                .disabled(model.savingLevels.contains(project.id))
                .accessibilityIdentifier("notificationLevel-\(project.key)")
            }
            if let error = model.levelsError {
                Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityIdentifier("levelsError")
            }
        } header: {
            Text("Notifications by project").foregroundStyle(.readableSecondary)
        } footer: {
            Text("Watch an issue to hear about it even when its project is set to Participating.").foregroundStyle(.readableSecondary)
        }
    }
}
