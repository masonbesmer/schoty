import Observation
import SwiftUI

/// In-memory state for one organization in one account session. A switch replaces
/// the whole store (the view is keyed by session and organization), so nothing from
/// the previous scope survives.
@MainActor @Observable
final class WorkspaceStore {
    let api: IssueAPI
    let projects: [ProductProject]
    /// Bumped after every mutation; lists and boards reload when it changes.
    private(set) var revision = 0
    private var types: [String: [ProjectIssueType]] = [:]

    init(api: IssueAPI, projects: [ProductProject]) {
        self.api = api
        self.projects = projects
    }

    func changed() { revision += 1 }

    func project(_ id: String) -> ProductProject? { projects.first { $0.id == id } }

    func types(_ project: String) async throws -> [ProjectIssueType] {
        if let cached = types[project] { return cached }
        let loaded = try await api.projectTypes(project)
        types[project] = loaded
        return loaded
    }

    func cachedTypes(_ project: String) -> [ProjectIssueType] { types[project] ?? [] }
}

enum WorkspaceSection: Hashable {
    case project(String)
    case board(SavedView)
    case search
}

/// Human-readable message for any error a workspace screen shows.
@MainActor func describe(_ error: any Error) -> String {
    switch error {
    case let problem as APIProblem:
        switch problem.code {
        case "not_found": return "This item is not available."
        case "forbidden": return "You do not have permission to do that."
        case "stale_version": return "Someone else changed this issue. Reload and try again."
        default: return problem.detail ?? "The server could not complete the request (\(problem.status))."
        }
    case AccountError.signInRequired: return "Your session has ended. Sign in again."
    case is CancellationError: return "The request was cancelled."
    default: return ServerHealthModel.message(for: error)
    }
}

struct WorkspaceView: View {
    @State var store: WorkspaceStore
    let organization: ProductOrg
    let onAccounts: () -> Void
    @State private var section: WorkspaceSection?
    @State private var issue: String?
    @State private var views: [SavedView] = []
    @State private var viewsError: String?
    /// On a compact width, which column is visible. Buttons that pick an issue (search,
    /// board cards, child links) must show the detail explicitly.
    @State private var compactColumn = NavigationSplitViewColumn.sidebar

    var body: some View {
        NavigationSplitView(preferredCompactColumn: $compactColumn) {
            List(selection: $section) {
                Section("Projects") {
                    ForEach(store.projects, id: \.id) { project in
                        NavigationLink(value: WorkspaceSection.project(project.id)) {
                            Label { Text(project.name) } icon: { Text(project.key).font(.caption2.monospaced()) }
                        }
                        .accessibilityIdentifier("project-\(project.key)")
                    }
                }
                Section("Boards") {
                    if let viewsError { Text(viewsError).foregroundStyle(.red) }
                    if views.isEmpty && viewsError == nil { Text("No boards yet. Create boards on the web.").foregroundStyle(.secondary) }
                    ForEach(views, id: \.id) { view in
                        NavigationLink(value: WorkspaceSection.board(view)) { Label(view.name, systemImage: "rectangle.split.3x1") }
                            .accessibilityIdentifier("board-\(view.name)")
                    }
                }
                NavigationLink(value: WorkspaceSection.search) { Label("Search", systemImage: "magnifyingglass") }
                    .accessibilityIdentifier("searchSection")
            }
            .navigationTitle(organization.name)
            .toolbar {
                Button("Accounts", systemImage: "person.crop.circle", action: onAccounts).accessibilityIdentifier("accounts")
            }
            .task(id: store.revision) {
                do { views = try await store.api.views(); viewsError = nil }
                catch { if !Task.isCancelled { viewsError = describe(error) } }
            }
        } content: {
            switch section {
            case .project(let id): if let project = store.project(id) { IssueListView(store: store, project: project, selection: $issue).id(id) }
            case .board(let view): BoardView(store: store, view: view, selection: $issue).id(view.id)
            case .search: SearchView(store: store, selection: $issue)
            case nil: ContentUnavailableView("Choose a project or board", systemImage: "sidebar.left")
            }
        } detail: {
            if let issue {
                NavigationStack { IssueDetailView(store: store, reference: issue, selection: $issue).id(issue) }
            } else {
                ContentUnavailableView("No issue selected", systemImage: "doc.text")
            }
        }
        .onChange(of: issue) { if issue != nil { compactColumn = .detail } }
    }
}
