import XCTest

/// V20-5 project views (ADR 0083, docs/27-v2.0.md W06) against a disposable server (`task test-ios-product`).
/// Each test makes its own projects and deletes them afterwards, so later suites see the sidebar they expect.
final class ProjectViewsUITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    @MainActor
    private func launch() async throws -> XCUIApplication {
        let (code, verifier) = try await server.authorizationCode()
        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["myWorkSection"].waitForExistence(timeout: 20), "workspace did not open")
        return app
    }

    @MainActor
    private func open(_ id: String, in app: XCUIApplication) {
        let row = app.descendants(matching: .any)[id].firstMatch
        reveal(row, in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 15), "\(id) not shown")
        row.tap()
    }

    @MainActor
    private func backlogOrder(_ workspace: String, _ project: String) async throws -> [String] {
        let (body, status) = try await server.send("GET", "workspaces/\(workspace)/projects/\(project)/backlog")
        XCTAssertEqual(status, 200, "\(body)")
        return (body["items"] as? [[String: Any]] ?? []).compactMap { $0["key"] as? String }
    }

    /// The project opens on its board; the backlog reorders by drag and by its menu, and Move to board
    /// goes through the workflow: one transition directly, two through the choice, none with the reason.
    @MainActor
    func testBacklogReorderAndMoveToBoard() async throws {
        let workspace = try await server.workspace()
        let project = try await server.makeProject(workspace, name: "Backlog", test: self)
        let (a, b, c) = (try await server.createIssue(workspace, project: project.id, title: "Alpha"),
                         try await server.createIssue(workspace, project: project.id, title: "Bravo"),
                         try await server.createIssue(workspace, project: project.id, title: "Charlie"))
        let key = { (issue: [String: Any]) in issue["key"] as? String ?? "" }
        let initial = try await backlogOrder(workspace, project.id)
        XCTAssertEqual(initial, [a, b, c].map(key))

        // A second project whose Task workflow has two transitions into To do, and a parked status with none.
        let choice = try await server.makeProject(workspace, name: "Choice", test: self)
        let flow = try await server.publishWorkflow(workspace, name: "Two ways \(UUID().uuidString.prefix(6))", initial: "idea", statuses: [
            ("idea", "backlog"), ("parked", "backlog"), ("ready", "todo"), ("shipped", "done"),
        ], transitions: [("Plan", "idea", "ready"), ("Fast-track", "idea", "ready"), ("Park", "idea", "parked"), ("Ship", "ready", "shipped")])
        try await server.bindTask(workspace, project: choice.id, workflow: flow.id)
        let idea = try await server.createIssue(workspace, project: choice.id, title: "Idea")
        var parked = try await server.createIssue(workspace, project: choice.id, title: "Parked")
        parked = try await server.transition(workspace, parked, flow.transitions["Park"] ?? "")

        let app = try await launch()
        open("project-\(project.key)", in: app)
        XCTAssertTrue(app.descendants(matching: .any)["column-To do"].waitForExistence(timeout: 15), "the project did not open on its board")
        showProjectTab("Backlog", in: app)
        let row = { (issue: [String: Any]) in app.descendants(matching: .any)["backlog-\(key(issue))"].firstMatch }
        XCTAssertTrue(row(c).waitForExistence(timeout: 15), "backlog not shown")

        // Drag Charlie onto Alpha: Charlie first.
        row(c).press(forDuration: 1.2, thenDragTo: row(a))
        try await eventually { try await self.backlogOrder(workspace, project.id) == [c, a, b].map(key) }
        // The menu alternative: Bravo up, above Alpha.
        try await eventually { row(b).isHittable }
        row(b).press(forDuration: 1.2)
        let up = app.buttons["Move up"].firstMatch
        XCTAssertTrue(up.waitForExistence(timeout: 10), "reorder menu not shown")
        up.tap()
        try await eventually { try await self.backlogOrder(workspace, project.id) == [c, b, a].map(key) }

        // One transition into To do: straight onto the board.
        let move = app.buttons["moveToBoard-\(key(a))"]
        reveal(move, in: app)
        move.tap()
        XCTAssertTrue(row(a).waitForNonExistence(timeout: 15), "the moved issue stayed in the backlog")
        let (moved, _) = try await server.send("GET", "workspaces/\(workspace)/issues/\(a["id"] as? String ?? "")")
        XCTAssertEqual(moved["status"] as? String, "todo")
        showProjectTab("Board", in: app)
        let toDo = app.descendants(matching: .any)["column-To do"].firstMatch
        XCTAssertTrue(toDo.waitForExistence(timeout: 15))
        let card = app.descendants(matching: .any)["card-\(key(a))"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 15), "the moved issue is not on the board")
        // Columns are 280 points wide: the card sits under the To do header.
        XCTAssertTrue((toDo.frame.minX - 20...toDo.frame.minX + 280).contains(card.frame.minX), "\(card.frame) not in To do at \(toDo.frame)")

        // Two transitions: the person chooses.
        backToRoot(app)
        open("project-\(choice.key)", in: app)
        showProjectTab("Backlog", in: app)
        let ideaMove = app.buttons["moveToBoard-\(key(idea))"]
        XCTAssertTrue(ideaMove.waitForExistence(timeout: 15), "backlog not shown")
        ideaMove.tap()
        let fastTrack = app.buttons["Fast-track"]
        XCTAssertTrue(fastTrack.waitForExistence(timeout: 10), "transition choice not offered")
        XCTAssertTrue(app.buttons["Plan"].exists)
        fastTrack.tap()
        XCTAssertTrue(row(idea).waitForNonExistence(timeout: 15), "the chosen move did not happen")
        let (chosen, _) = try await server.send("GET", "workspaces/\(workspace)/issues/\(idea["id"] as? String ?? "")")
        XCTAssertEqual(chosen["status"] as? String, "ready")

        // No transition from its status: refused, with the reason, and the issue stays.
        // The list settles after the chosen move first; a tap while the rows move can miss.
        let parkedMove = app.buttons["moveToBoard-\(key(parked))"]
        try await eventually { parkedMove.isHittable && parkedMove.isEnabled }
        try await Task.sleep(for: .seconds(1))
        parkedMove.tap()
        let error = app.descendants(matching: .any)["backlogError"].firstMatch
        XCTAssertTrue(error.waitForExistence(timeout: 15), "refusal not shown")
        XCTAssertEqual(error.label, "\(key(parked)) can’t move to the board: its workflow has no transition from its status to the board’s first To do column.")
        XCTAssertTrue(row(parked).exists)
        let (still, _) = try await server.send("GET", "workspaces/\(workspace)/issues/\(parked["id"] as? String ?? "")")
        XCTAssertEqual(still["status"] as? String, "parked")
    }

    /// Epics: the list's progress counts the epic's children, its page lists the same children by
    /// status category, and Show on the board filters the board to them.
    @MainActor
    func testEpicProgressMatchesChildren() async throws {
        let workspace = try await server.workspace()
        let project = try await server.makeProject(workspace, name: "Epics", test: self)
        let epic = try await server.createIssue(workspace, project: project.id, title: "Launch", extra: ["type": "epic"])
        let epicID = try XCTUnwrap(epic["id"] as? String)
        let open = try await server.createIssue(workspace, project: project.id, title: "Open child", extra: ["parentId": epicID])
        var done = try await server.createIssue(workspace, project: project.id, title: "Done child", extra: ["parentId": epicID])
        for transition in Server.defaultTransitionsToDone { done = try await server.transition(workspace, done, transition) }
        var other = try await server.createIssue(workspace, project: project.id, title: "Not in the epic")
        other = try await server.transition(workspace, other, Server.defaultTransitionsToDone[0])
        let key = { (issue: [String: Any]) in issue["key"] as? String ?? "" }

        let app = try await launch()
        self.open("project-\(project.key)", in: app)
        XCTAssertTrue(app.descendants(matching: .any)["card-\(key(other))"].waitForExistence(timeout: 15), "board not shown")
        showProjectTab("Epics", in: app)
        let entry = app.descendants(matching: .any)["epic-\(key(epic))"].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 15), "epic not listed")
        XCTAssertTrue(entry.label.contains("1 of 2 done"), entry.label)
        entry.tap()
        let summary = app.descendants(matching: .any)["epicSummary"].firstMatch
        XCTAssertTrue(summary.waitForExistence(timeout: 15), "epic page not shown")
        XCTAssertTrue(summary.label.contains("1 of 2 done"), summary.label)
        XCTAssertTrue(app.descendants(matching: .any)["epicChild-\(key(done))"].waitForExistence(timeout: 15), "children not listed")
        let children = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'epicChild-'"))
        XCTAssertEqual(children.count, 2)
        XCTAssertTrue(app.descendants(matching: .any)["epicChild-\(key(open))"].exists)
        XCTAssertEqual(app.staticTexts["epicGroup-done"].label, "Done, 1 issue")
        XCTAssertEqual(app.staticTexts["epicGroup-backlog"].label, "Backlog, 1 issue")

        // Show on the board: the epic's done child stays, the other issue leaves.
        let show = app.buttons["showEpicOnBoard"]
        reveal(show, in: app)
        show.tap()
        XCTAssertTrue(app.descendants(matching: .any)["card-\(key(done))"].waitForExistence(timeout: 15), "the epic's issue is not on the board")
        XCTAssertTrue(app.descendants(matching: .any)["card-\(key(other))"].waitForNonExistence(timeout: 15), "the board is not filtered")
    }
}

extension XCTestCase {
    /// Opens a page of the open project (ADR 0083): the pages are segments, or a menu when they do not fit.
    @MainActor func showProjectTab(_ name: String, in app: XCUIApplication) {
        let segments = app.segmentedControls["projectTabs"]
        let menu = app.buttons["projectTabs"]
        XCTAssertTrue(segments.waitForExistence(timeout: 15) || menu.exists, "project pages not shown")
        if segments.exists {
            segments.buttons[name].tap()
        } else {
            menu.tap()
            app.buttons[name].firstMatch.tap()
        }
    }
}

extension Server {
    /// The default workflow's transitions from Backlog through To do and In progress to Done.
    static let defaultTransitionsToDone = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002",
                                           "00000000-0000-4000-8000-000000000003"]

    /// A new private project, deleted again when the test ends.
    @MainActor func makeProject(_ workspace: String, name: String, test: XCTestCase) async throws -> (id: String, key: String) {
        let tag = UUID().uuidString.prefix(6).lowercased()
        let key = "P" + String(tag.filter(\.isLetter).prefix(3)).uppercased() + String(tag.filter(\.isNumber).prefix(3))
        let (project, made) = try await send("POST", "workspaces/\(workspace)/projects", ["slug": "p-\(tag)", "key": key, "name": "\(name) \(tag)"])
        XCTAssertEqual(made, 201, "\(project)")
        let id = try XCTUnwrap(project["id"] as? String)
        let address = self.address
        test.addTeardownBlock {
            // Deleting needs a recent sign-in; a long test outlasts the first one.
            let fresh = try await Server(address)
            defer { fresh.close() }
            let (body, status) = try await fresh.send("DELETE", "workspaces/\(workspace)/projects/\(id)")
            XCTAssertEqual(status, 204, "project not deleted: \(body)")
        }
        return (id, key)
    }

    func createIssue(_ workspace: String, project: String, title: String, extra: [String: Any]) async throws -> [String: Any] {
        let (issue, status) = try await send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": title].merging(extra) { $1 },
                                             headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(status, 201, "\(issue)")
        return issue
    }

    func transition(_ workspace: String, _ issue: [String: Any], _ transition: String) async throws -> [String: Any] {
        let (moved, status) = try await send("POST", "workspaces/\(workspace)/issues/\(issue["id"] as? String ?? "")/transition", ["transitionId": transition],
                                             headers: ["If-Match": "\"\(issue["version"] as? Int ?? 0)\"", "Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(status, 200, "\(moved)")
        return moved
    }

    /// Drafts and publishes a workflow; returns its id and its transition ids by name.
    func publishWorkflow(_ workspace: String, name: String, initial: String, statuses: [(String, String)],
                         transitions: [(String, String, String)]) async throws -> (id: String, transitions: [String: String]) {
        let ids = Dictionary(uniqueKeysWithValues: transitions.map { ($0.0, UUID().uuidString.lowercased()) })
        let (flow, drafted) = try await send("POST", "workspaces/\(workspace)/workflows", ["name": name, "definition": [
            "initialStatus": initial,
            "statuses": statuses.map { ["id": $0.0, "name": $0.0.capitalized, "category": $0.1, "color": "#456789"] },
            "transitions": transitions.map { ["id": ids[$0.0] ?? "", "name": $0.0, "from": $0.1, "to": $0.2] },
        ]], headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(drafted, 201, "\(flow)")
        let id = try XCTUnwrap(flow["id"] as? String)
        let (plan, previewed) = try await send("POST", "workspaces/\(workspace)/workflows/\(id)/preview", ["mappings": []], headers: ["If-Match": "\"1\""])
        XCTAssertEqual(previewed, 200, "\(plan)")
        let (published, ok) = try await send("POST", "workspaces/\(workspace)/workflows/\(id)/publish", ["mappings": [], "previewToken": plan["previewToken"] ?? ""],
                                             headers: ["If-Match": "\"1\"", "Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(ok, 200, "\(published)")
        return (id, ids)
    }

    /// Binds the project's Task type to a published workflow (version 1).
    func bindTask(_ workspace: String, project: String, workflow: String) async throws {
        let (body, _) = try await send("GET", "workspaces/\(workspace)/projects/\(project)")
        let (bound, status) = try await send("PUT", "workspaces/\(workspace)/projects/\(project)/issue-types/task/workflow",
                                             ["workflowId": workflow, "version": 1], headers: ["If-Match": "\"\(body["version"] as? Int ?? 0)\""])
        XCTAssertEqual(status, 200, "\(bound)")
    }
}
