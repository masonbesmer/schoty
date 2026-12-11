import SchotyAPI
import Foundation

typealias Issue = Components.Schemas.Issue
typealias ProjectIssueType = Components.Schemas.ProjectIssueType
typealias FieldDefinition = Components.Schemas.FieldDefinition
typealias FieldValue = Components.Schemas.FieldValue
typealias SavedView = Components.Schemas.SavedView
typealias BoardColumns = Components.Schemas.BoardColumns
typealias AvailableTransition = Components.Schemas.AvailableTransition
typealias SearchResult = Components.Schemas.SearchResult
typealias Priority = Components.Schemas.Priority

extension Components.Schemas.Issue: @retroactive Identifiable {}

/// A problem+json answer. `code` drives conflict, transition and hierarchy prompts.
struct APIProblem: Error, Equatable {
    let status: Int
    let code: String?
    let detail: String?
    let currentVersion: Int64?
    let transitions: [AvailableTransition]
    /// Rule kinds that blocked a transition (ADR 0055); never link or approver details.
    let failedRules: [String]

    init(_ status: Int, _ problem: Components.Schemas.Problem?) {
        self.status = status
        code = problem?.code
        detail = problem?.detail ?? problem?.title
        currentVersion = problem?.currentVersion
        transitions = problem?.transitions ?? []
        failedRules = problem?.failedRules ?? []
    }
}

/// Issue, board and search operations for one workspace, through the account's
/// session. Nothing here is cached beyond the caller's in-memory models.
struct IssueAPI: Sendable {
    let session: APISession
    let workspace: String

    private static func tag(_ version: Int64) -> String { "\"\(version)\"" }
    private static func key() -> String { UUID().uuidString }

    func projectTypes(_ project: String) async throws -> [ProjectIssueType] {
        switch try await session.run({ try await $0.getProjectIssueTypes(path: .init(workspace: workspace, project: project)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// The project's issue templates (first page of 100; projects keep few templates).
    func templates(_ project: String) async throws -> [Components.Schemas.IssueTemplate] {
        switch try await session.run({
            try await $0.listIssueTemplates(path: .init(workspace: workspace, project: project), query: .init(limit: 100))
        }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// Applies one change to several issues; each reports its own result.
    func bulk(_ issues: [Issue], _ changes: Components.Schemas.IssueBulkChanges) async throws -> Components.Schemas.IssueBulkResult {
        let body = Components.Schemas.IssueBulkEdit(items: issues.map { .init(id: $0.id, version: $0.version) }, atomic: false, changes: changes)
        switch try await session.run({
            try await $0.bulkEditIssues(path: .init(workspace: workspace), headers: .init(idempotencyKey: Self.key()), body: .json(body))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    struct IssuePage: Sendable { let items: [Issue]; let total: Int64; let next: String? }

    func issues(project: String, sort: Components.Schemas.IssueSort?, cursor: String?) async throws -> IssuePage {
        let query = Components.Schemas.IssueQuery(filter: .init(kind: .project, id: project), sort: sort)
        switch try await session.run({ try await $0.queryIssues(path: .init(workspace: workspace), query: .init(cursor: cursor, limit: 50), body: .json(query)) }) {
        case .ok(let r): let page = try r.body.json; return .init(items: page.items, total: page.total, next: page.nextCursor)
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// Every issue a query matches, page by page; `childCounts` adds each issue's done and total children (ADR 0083).
    func allIssues(_ query: Components.Schemas.IssueQuery, childCounts: Bool = false) async throws -> [Issue] {
        var items: [Issue] = []
        var cursor: String?
        repeat {
            switch try await session.run({
                try await $0.queryIssues(path: .init(workspace: workspace), query: .init(cursor: cursor, limit: 100, childCounts: childCounts ? true : nil),
                                         body: .json(query))
            }) {
            case .ok(let r): let page = try r.body.json; items += page.items; cursor = page.nextCursor
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        } while cursor != nil
        return items
    }

    /// A project's epics with their child counts.
    func epics(project: String) async throws -> [Issue] {
        try await allIssues(.init(filter: .init(kind: .and, children: [.init(kind: .project, id: project), .init(kind: ._type, value: "epic")])),
                            childCounts: true)
    }

    /// The project's backlog in rank order (ADR 0083), narrowed to one epic's issues when `epic` is set.
    func backlog(project: String, epic: String?, cursor: String?) async throws -> IssuePage {
        switch try await session.run({
            try await $0.listBacklog(path: .init(workspace: workspace, project: project), query: .init(epic: epic, cursor: cursor, limit: 100))
        }) {
        case .ok(let r): let page = try r.body.json; return .init(items: page.items, total: page.total, next: page.nextCursor)
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func reorderBacklog(project: String, _ issue: Issue, after previous: String?, before next: String?) async throws {
        let body = Components.Schemas.BoardReorder(issueId: issue.id, previousId: previous, nextId: next)
        switch try await session.run({
            try await $0.reorderBacklog(path: .init(workspace: workspace, project: project),
                                        headers: .init(ifMatch: Self.tag(issue.version), idempotencyKey: Self.key()), body: .json(body))
        }) {
        case .ok: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// Moves a backlog issue onto the project's default board through a transition into its first To do column.
    func moveToBoard(project: String, _ issue: Issue, transition: String?, acknowledgeBlocked: Bool) async throws {
        let body = Components.Schemas.BacklogMove(issueId: issue.id, transitionId: transition, acknowledgedWarnings: acknowledgeBlocked ? ["blocked"] : nil)
        switch try await session.run({
            try await $0.moveBacklogToBoard(path: .init(workspace: workspace, project: project),
                                            headers: .init(ifMatch: Self.tag(issue.version), idempotencyKey: Self.key()), body: .json(body))
        }) {
        case .ok: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func issue(_ reference: String) async throws -> Issue {
        if UUID(uuidString: reference) != nil {
            switch try await session.run({ try await $0.getIssue(path: .init(workspace: workspace, issue: reference)) }) {
            case .ok(let r): return try r.body.json
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        }
        switch try await session.run({ try await $0.getIssueByKey(path: .init(workspace: workspace, issueKey: reference)) }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func create(_ body: Components.Schemas.IssueCreate, idempotencyKey: String = UUID().uuidString) async throws -> Issue {
        switch try await session.run({
            try await $0.createIssue(path: .init(workspace: workspace), headers: .init(idempotencyKey: idempotencyKey), body: .json(body))
        }) {
        case .created(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// Saves against `version`; a 412 surfaces as `APIProblem` with `currentVersion`.
    func milestones(_ project: String) async throws -> [Components.Schemas.Milestone] {
        switch try await session.run({ try await $0.listMilestones(path: .init(workspace: workspace, project: project)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func update(_ id: String, version: Int64, _ body: Components.Schemas.IssuePatch) async throws -> Issue {
        switch try await session.run({
            try await $0.updateIssue(path: .init(workspace: workspace, issue: id), headers: .init(ifMatch: Self.tag(version)), body: .json(body))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func trash(_ issue: Issue, detachChildren: Bool) async throws {
        switch try await session.run({
            try await $0.trashIssue(path: .init(workspace: workspace, issue: issue.id), query: .init(detachChildren: detachChildren),
                                    headers: .init(ifMatch: Self.tag(issue.version), idempotencyKey: Self.key()))
        }) {
        case .noContent: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func children(_ id: String) async throws -> [Issue] {
        switch try await session.run({ try await $0.listIssueChildren(path: .init(workspace: workspace, issue: id), query: .init(limit: 100)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func transitions(_ id: String) async throws -> Components.Schemas.WorkflowTransitionPage {
        switch try await session.run({ try await $0.listIssueTransitions(path: .init(workspace: workspace, issue: id)) }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func transition(_ issue: Issue, to transition: String, acknowledgeBlocked: Bool) async throws -> Issue {
        let body = Components.Schemas.IssueTransition(transitionId: transition, acknowledgedWarnings: acknowledgeBlocked ? ["blocked"] : nil)
        switch try await session.run({
            try await $0.transitionIssue(path: .init(workspace: workspace, issue: issue.id),
                                         headers: .init(ifMatch: Self.tag(issue.version), idempotencyKey: Self.key()), body: .json(body))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func search(_ text: String) async throws -> [SearchResult] {
        switch try await session.run({ try await $0.searchWorkspace(path: .init(workspace: workspace), query: .init(q: text, limit: 50)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// Saved views the app can read, and the names of those it cannot (a newer server's values).
    struct ViewList: Sendable { var views: [SavedView] = []; var newer: [String] = [] }

    /// Saved views, decoded one by one (ADR 0063).
    func views() async throws -> ViewList {
        var list = ViewList()
        var cursor: String?
        repeat {
            let (status, body) = try await session.get("/workspaces/\(workspace)/views", query: cursor.map { [.init(name: "cursor", value: $0)] } ?? [])
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = .custom { try SchotyDateTranscoder().decode($0.singleValueContainer().decode(String.self)) }
            guard status == 200 else { throw APIProblem(status, try? decoder.decode(Components.Schemas.Problem.self, from: body)) }
            guard let page = try? decoder.decode(LenientPage.self, from: body) else { throw NewerServerResponse() }
            for item in page.items {
                if let view = item.view { list.views.append(view) } else { list.newer.append(item.name) }
            }
            cursor = page.nextCursor
        } while cursor != nil
        return list
    }

    private struct LenientPage: Decodable {
        let items: [LenientView]
        let nextCursor: String?
    }

    private struct LenientView: Decodable {
        private(set) var view: SavedView?
        let name: String
        private enum Keys: CodingKey { case name }

        init(from decoder: any Decoder) throws {
            view = try? SavedView(from: decoder)
            name = (try? decoder.container(keyedBy: Keys.self).decode(String.self, forKey: .name)) ?? "Saved view"
            #if DEBUG
            // UI tests: the product server only sends values this app knows; this stands in for a newer one.
            if ProcessInfo.processInfo.environment["SCHOTY_UITEST_NEWER_VIEW"] == name { view = nil }
            #endif
        }
    }

    /// A saved view's background image bytes (ADR 0061), at most the 5 MiB upload limit.
    func backgroundImage(_ view: String) async throws -> Data {
        switch try await session.run({ try await $0.getViewBackgroundImage(path: .init(workspace: workspace, view: view)) }) {
        case .ok(let r):
            switch r.body {
            case .png(let body), .jpeg(let body), .imageWebp(let body): return try await Data(collecting: body, upTo: 5 * 1024 * 1024)
            }
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func columns(_ view: String) async throws -> BoardColumns {
        switch try await session.run({ try await $0.getBoardColumns(path: .init(workspace: workspace, view: view)) }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// Cards of one column, or of issues no column maps when `column` is nil.
    func cards(_ view: String, column: String?) async throws -> [Issue] {
        var items: [Issue] = []
        var cursor: String?
        repeat {
            switch try await session.run({
                try await $0.listBoardCards(path: .init(workspace: workspace, view: view), query: .init(column: column, cursor: cursor, limit: 100))
            }) {
            case .ok(let r): let page = try r.body.json; items += page.items; cursor = page.nextCursor
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        } while cursor != nil
        return items
    }

    func move(view: String, _ issue: Issue, to column: String, after previous: String?, before next: String?,
              transition: String?, acknowledgeBlocked: Bool) async throws {
        let body = Components.Schemas.BoardMove(issueId: issue.id, columnId: column, previousId: previous, nextId: next,
                                                transitionId: transition, acknowledgedWarnings: acknowledgeBlocked ? ["blocked"] : nil)
        switch try await session.run({
            try await $0.moveBoardCard(path: .init(workspace: workspace, view: view),
                                       headers: .init(ifMatch: Self.tag(issue.version), idempotencyKey: Self.key()), body: .json(body))
        }) {
        case .ok: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func reorder(view: String, _ issue: Issue, after previous: String?, before next: String?) async throws {
        let body = Components.Schemas.BoardReorder(issueId: issue.id, previousId: previous, nextId: next)
        switch try await session.run({
            try await $0.reorderBoardCard(path: .init(workspace: workspace, view: view),
                                          headers: .init(ifMatch: Self.tag(issue.version), idempotencyKey: Self.key()), body: .json(body))
        }) {
        case .ok: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }
}

/// Converts plain text to paragraphs, as the web quick editor does.
func textDocument(_ text: String) -> Components.Schemas.RichTextDoc {
    let paragraphs = text.components(separatedBy: "\n\n").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    return .init(_type: .doc, schemaVersion: 1, content: paragraphs.map {
        .init(_type: "paragraph", content: [.init(_type: "text", text: $0)])
    })
}

/// Plain text of a document, one line per top-level block.
func plainText(_ doc: Components.Schemas.RichTextDoc) -> String {
    func walk(_ node: Components.Schemas.RichTextNode) -> String { (node.text ?? "") + (node.content ?? []).map(walk).joined() }
    return doc.content.map(walk).joined(separator: "\n")
}

extension Priority {
    var label: String {
        switch self {
        case .none: "No priority"
        case .urgent: "Urgent"
        case .high: "High"
        case .medium: "Medium"
        case .low: "Low"
        }
    }
}

extension [ProjectIssueType] {
    func config(_ type: String) -> ProjectIssueType? { first { $0._type.key == type } }
    func status(type: String, id: String) -> Components.Schemas.WorkflowStatus? { config(type)?.statuses?.first { $0.id == id } }
    func status(_ issue: Issue) -> Components.Schemas.WorkflowStatus? { status(type: issue._type, id: issue.status) }
    func statusName(_ issue: Issue) -> String { status(issue)?.name ?? issue.status }
    func typeName(_ key: String) -> String { config(key)?._type.settings.name ?? key }
}
