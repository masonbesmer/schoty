import SchotyAPI
import SwiftUI

extension IssueAPI {
    /// The first 200 results of a saved view in its sort order.
    func viewResults(_ view: String) async throws -> [Issue] {
        var items: [Issue] = []
        var cursor: String?
        repeat {
            switch try await session.run({ try await $0.listSavedViewResults(path: .init(org: org, view: view), query: .init(cursor: cursor, limit: 100)) }) {
            case .ok(let r): let page = try r.body.json; items += page.items; cursor = page.nextCursor
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        } while cursor != nil && items.count < 200
        return items
    }
}

/// A saved view whose display layout is a list, grouped as the view says (V2-7). An issue
/// with several assignees or labels appears under each.
struct ViewListView: View {
    let store: WorkspaceStore
    let view: SavedView
    @Binding var selection: String?
    @State private var items: [Issue] = []
    @State private var error: String?
    @State private var loading = true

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
            case .none, .field: add("all", "", "", issue) // field grouping: V7-7
            }
        }
        return groups.values.sorted { $0.order < $1.order }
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
            for project in Set(loaded.map(\.projectId)) { _ = try? await store.types(project) }
            items = loaded
            error = nil
        } catch {
            if !Task.isCancelled { self.error = describe(error) }
        }
    }
}
