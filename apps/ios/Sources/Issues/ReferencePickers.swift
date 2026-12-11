import SchotyAPI
import SwiftUI

/// People who may be assigned in a project and the labels it can use (ADR 0059).
extension IssueAPI {
    func assignableUsers(_ project: String) async throws -> [Components.Schemas.AssignableUser] {
        var items: [Components.Schemas.AssignableUser] = []
        var cursor: String?
        repeat {
            switch try await session.run({
                try await $0.listAssignableUsers(path: .init(workspace: workspace, project: project), query: .init(cursor: cursor, limit: 100))
            }) {
            case .ok(let r): let page = try r.body.json; items += page.items; cursor = page.nextCursor
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        } while cursor != nil
        return items
    }

    func labels(_ project: String) async throws -> [Components.Schemas.IssueLabel] {
        var items: [Components.Schemas.IssueLabel] = []
        var cursor: String?
        repeat {
            switch try await session.run({
                try await $0.listIssueLabels(path: .init(workspace: workspace), query: .init(cursor: cursor, limit: 100, projectId: project))
            }) {
            case .ok(let r): let page = try r.body.json; items += page.items; cursor = page.nextCursor
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        } while cursor != nil
        return items
    }
}

struct Choice: Identifiable, Equatable {
    let id: String
    let name: String
}

/// Choices for a multi-valued reference: the available options, plus selected ids that are no
/// longer offered (a former member, another project's label) so they can still be removed.
func choices(_ options: [Choice], selected: [String], unavailable: String) -> [Choice] {
    options + selected.filter { id in !options.contains { $0.id == id } }.map { Choice(id: $0, name: unavailable) }
}

/// Assignee and label pickers for create and edit. Lists that fail to load are reported and
/// leave the selection unchanged.
struct ReferencePickers: View {
    let store: ShellStore
    let project: String
    @Binding var assignees: [String]
    @Binding var labels: [String]
    @State private var people: [Choice] = []
    @State private var labelOptions: [Choice] = []
    @State private var error: String?

    var body: some View {
        Section(titled: "People and labels") {
            MultiChoice(title: "Assignees", identifier: "assignees", empty: "No one can be assigned in this project.",
                        options: choices(people, selected: assignees, unavailable: "Unavailable person"), selection: $assignees)
            MultiChoice(title: "Labels", identifier: "labels", empty: "This project has no labels.",
                        options: choices(labelOptions, selected: labels, unavailable: "Unavailable label"), selection: $labels)
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) }
        }
        .task(id: project) {
            do {
                async let users = store.api.assignableUsers(project)
                async let found = store.api.labels(project)
                let me = store.userID
                people = try await users.map { Choice(id: $0.id, name: $0.id == me ? "\($0.displayName) (you)" : $0.displayName) }
                labelOptions = try await found.map { Choice(id: $0.id, name: $0.name) }
                error = nil
            } catch {
                if !Task.isCancelled { self.error = "People and labels could not be loaded: \(describe(error))" }
            }
        }
    }
}

/// A collapsible list of toggles; the summary names what is selected.
struct MultiChoice: View {
    let title: String
    let identifier: String
    let empty: String
    let options: [Choice]
    @Binding var selection: [String]

    private var summary: String {
        let names = options.filter { selection.contains($0.id) }.map(\.name)
        return names.isEmpty ? "None" : names.formatted(.list(type: .and))
    }

    var body: some View {
        DisclosureGroup {
            if options.isEmpty { Text(empty).foregroundStyle(.readableSecondary) }
            ForEach(options) { option in
                Toggle(option.name, isOn: Binding(
                    get: { selection.contains(option.id) },
                    set: { on in
                        selection.removeAll { $0 == option.id }
                        if on { selection.append(option.id) }
                    }
                ))
                .accessibilityIdentifier("\(identifier)-\(option.name)")
            }
        } label: {
            LabeledContent(title, value: summary).accessibilityIdentifier(identifier)
        }
    }
}
