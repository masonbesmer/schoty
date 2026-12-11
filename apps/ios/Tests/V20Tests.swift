import SchotyAPI
import Foundation
import Testing
@testable import Schoty

/// V20-5 project views (ADR 0083): backlog reordering, board placement under the Epic filter,
/// epic grouping and the backlog's refusal messages.

private func issue(_ id: String, project: String = "p", type: String = "task", status: String = "todo") -> Schoty.Issue {
    Schoty.Issue(id: id, projectId: project, key: "K-\(id)", number: 1, title: id, _type: type, status: status, priority: .none,
                 createdAt: .now, updatedAt: .now, version: 1, description: .init(_type: .doc, schemaVersion: 1, content: []),
                 assigneeIds: [], labelIds: [])
}

private func problem(_ code: String, rules: [String]? = nil) -> APIProblem {
    APIProblem(409, .init(_type: "about:blank", title: "Refused", status: 409, code: code, requestId: "r", failedRules: rules))
}

@Test func dragDestinationNamesTheNeighboursOfTheDroppedRow() {
    let rows = ["a", "b", "c", "d"].map { issue($0) }
    // List.onMove destinations are offsets in the list before the move.
    // "d" dragged to the top.
    #expect(anchors(placing: rows[3], at: movedIndex(from: 3, to: 0), in: rows) == (nil, "a"))
    // "a" dragged below "c": between "c" and "d".
    #expect(anchors(placing: rows[0], at: movedIndex(from: 0, to: 3), in: rows) == ("c", "d"))
    // "b" dragged to the end.
    #expect(anchors(placing: rows[1], at: movedIndex(from: 1, to: 4), in: rows) == ("d", nil))
    // Move up from index 2 and Move down from index 1 give the same order: b and c swap.
    #expect(anchors(placing: rows[2], at: 1, in: rows) == ("a", "b"))
    #expect(anchors(placing: rows[1], at: 2, in: rows) == ("c", "d"))
}

@Test func filteredBoardPlacesIssuesByTheColumnMappings() {
    let columns = [
        Components.Schemas.BoardColumn(id: "todo", name: "To do", mappings: [.init(projectId: "p", _type: "task", status: "todo", _default: true),
                                                                              .init(projectId: "p", _type: "bug", status: "todo", _default: false)]),
        Components.Schemas.BoardColumn(id: "done", name: "Done", mappings: [.init(projectId: "p", _type: "task", status: "done", _default: false)]),
    ]
    let issues = [issue("1"), issue("2", status: "done"), issue("3", type: "bug"), issue("4", type: "bug", status: "done"),
                  issue("5", project: "q"), issue("6")]
    let placed = boardBuckets(issues, columns: columns)
    // The query's order is kept within each column.
    #expect(placed.cards["todo"]?.map(\.id) == ["1", "3", "6"])
    #expect(placed.cards["done"]?.map(\.id) == ["2"])
    // No column for a bug that is done, or for another project's task.
    #expect(placed.unmapped.map(\.id) == ["4", "5"])
}

@Test func epicChildrenGroupByCategoryInWorkflowOrder() {
    let children = [issue("done", status: "done"), issue("new", status: "backlog"), issue("unknown", status: "gone"),
                    issue("doing", status: "active"), issue("dropped", status: "canceled")]
    let categories: [String: StatusCategory] = ["done": .done, "backlog": .backlog, "active": .active, "canceled": .canceled]
    let groups = epicGroups(children) { categories[$0.status] }
    #expect(groups.map(\.name) == ["Backlog", "In progress", "Done", "Canceled"])
    // A status the app cannot resolve counts as backlog.
    #expect(groups[0].issues.map(\.id) == ["new", "unknown"])
    #expect(epicGroups([]) { _ in nil }.isEmpty)
}

@MainActor @Test func backlogRefusalsSayWhyTheIssueStays() {
    #expect(backlogMessage(problem("transition_unavailable"), key: "K-1")
        == "K-1 can’t move to the board: its workflow has no transition from its status to the board’s first To do column.")
    // A workflow rule names its reason instead.
    #expect(backlogMessage(problem("transition_unavailable", rules: ["approvals"]), key: "K-1")
        == "This status change needs approvals from other people.")
    #expect(backlogMessage(problem("board_column_missing"), key: "K-2")
        == "K-2 can’t move to the board: no board column takes a To do status of its type. Edit the board’s columns on the web.")
    #expect(backlogMessage(problem("stale_board"), key: "K-3")
        == "The backlog changed while you were moving the issue. It has been refreshed; try again.")
}
