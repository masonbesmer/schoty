import SchotyAPI
import SwiftUI

extension IssueAPI {
    /// The first 200 results of a saved view in its sort order.
    func viewResults(_ view: String) async throws -> [Issue] {
        var items: [Issue] = []
        var cursor: String?
        repeat {
            switch try await session.run({ try await $0.listSavedViewResults(path: .init(workspace: workspace, view: view), query: .init(cursor: cursor, limit: 100)) }) {
            case .ok(let r): let page = try r.body.json; items += page.items; cursor = page.nextCursor
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        } while cursor != nil && items.count < 200
        return items
    }
}

/// The groups an issue belongs to in a list grouped by a custom field (ADR 0059): one per value of
/// a multi-valued field and "None" when empty. Nil when the field cannot group (inactive or of
/// another kind), so the list is shown ungrouped. `order` sorts the groups.
func fieldGroups(_ field: Components.Schemas.FieldDefinitionInput, value: FieldValue?,
                 people: [String: String]) -> [(key: String, title: String, order: String)]? {
    guard field.active else { return nil }
    let none = [(key: "none", title: "None", order: "\u{FFFF}")]
    switch field.kind {
    case .singleSelect, .multiSelect:
        let options = field.options ?? []
        let ids = value?.ids ?? []
        return ids.isEmpty ? none : ids.map { id in
            let index = options.firstIndex { $0.id == id }
            return (id, index.map { options[$0].name } ?? "Removed option", String(format: "%05d", index ?? 99_999))
        }
    case .boolean:
        switch value?.boolean {
        case true?: return [("yes", "Yes", "0")]
        case false?: return [("no", "No", "1")]
        case nil: return none
        }
    case .user, .multiUser:
        let ids = value?.ids ?? []
        return ids.isEmpty ? none : ids.map { id in
            let name = people[id] ?? "Person …\(id.suffix(4))"
            return (id, name, name)
        }
    default: return nil
    }
}

/// A saved view whose display layout is a list, grouped as the view says (V2-7). An issue
/// with several assignees or labels appears under each.
struct ViewListView: View {
    let store: ShellStore
    let view: SavedView
    @Binding var selection: String?
    @State private var items: [Issue] = []
    @State private var error: String?
    @State private var loading = true
    @State private var people: [String: String] = [:]

    private struct Group: Identifiable { let id: String; let title: String; let order: String; var issues: [Issue] }

    private var groups: [Group] {
        var groups: [String: Group] = [:]
        func add(_ key: String, _ title: String, _ order: String, _ issue: Issue) {
            groups[key, default: Group(id: key, title: title, order: order, issues: [])].issues.append(issue)
        }
        let rank: [Priority: String] = [.urgent: "0", .high: "1", .medium: "2", .low: "3", Priority.none: "4"]
        for issue in items {
            switch view.display.grouping {
            case .status:
                let name = store.cachedTypes(issue.projectId).statusName(issue)
                add("\(issue.projectId):\(issue.status)", name, name, issue)
            case .priority: add(issue.priority.rawValue, issue.priority.label, rank[issue.priority] ?? "9", issue)
            case .project:
                let name = store.project(issue.projectId)?.name ?? "Project"
                add(issue.projectId, name, name, issue)
            case .assignee:
                if issue.assigneeIds.isEmpty { add("none", "No assignee", "\u{FFFF}", issue) }
                for id in issue.assigneeIds { add(id, "Assignee …\(id.suffix(4))", id, issue) }
            case .label:
                if issue.labelIds.isEmpty { add("none", "No label", "\u{FFFF}", issue) }
                for id in issue.labelIds { add(id, "Label …\(id.suffix(4))", id, issue) }
            case .field:
                let value = issue.customFields?.first { $0.fieldId == view.display.groupFieldId }?.value
                if let field = groupField, let found = fieldGroups(field.definition, value: value, people: people) {
                    for group in found { add(group.key, group.title, group.order, issue) }
                } else {
                    add("all", "", "", issue)
                }
            case .none: add("all", "", "", issue)
            }
        }
        return groups.values.sorted { $0.order < $1.order }
    }

    /// The grouping field as this person's projects define it; nil (ungrouped) when none of them
    /// has it, for example after it was unbound or when the person cannot read it (ADR 0059).
    private var groupField: FieldDefinition? { groupField(in: Set(items.map(\.projectId))) }

    private func groupField(in projects: Set<String>) -> FieldDefinition? {
        guard let id = view.display.groupFieldId else { return nil }
        return projects.lazy.compactMap { project in
            store.cachedTypes(project).lazy.flatMap(\.definitions).first { $0.id == id }
        }.first
    }

    var body: some View {
        List(selection: $selection) {
            if let error {
                Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) }
            }
            ForEach(groups) { group in
                Section {
                    ForEach(group.issues, id: \.id) { issue in
                        IssueRow(issue: issue, types: store.cachedTypes(issue.projectId)).tag(issue.key)
                            .accessibilityIdentifier("view-issue-\(issue.key)")
                    }
                } header: {
                    if !group.title.isEmpty { Text("\(group.title) (\(group.issues.count))").foregroundStyle(.readableSecondary).accessibilityIdentifier("group-\(group.title)") }
                }
            }
            if !loading && items.isEmpty && error == nil {
                Text("No issues match this view.").foregroundStyle(.readableSecondary)
            }
        }
        .navigationTitle(view.name)
        .refreshable { await load() }
        .task(id: store.revision) { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            let loaded = try await store.api.viewResults(view.id)
            let projects = Set(loaded.map(\.projectId))
            for project in projects { _ = try? await store.types(project) }
            // Names for groups of a person field: the people each project lists as assignable.
            if view.display.grouping == .field, let kind = groupField(in: projects)?.definition.kind, [.user, .multiUser].contains(kind) {
                for project in projects {
                    for person in (try? await store.api.assignableUsers(project)) ?? [] { people[person.id] = person.displayName }
                }
            }
            items = loaded
            error = nil
        } catch {
            if !Task.isCancelled { self.error = describe(error) }
        }
    }
}
