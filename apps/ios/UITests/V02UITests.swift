import XCTest

/// v0.2 native journeys (docs/14-v0.2.md) against a disposable server (`task test-ios-product`).
final class V02UITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    @MainActor
    private func launch(_ server: Server) async throws -> XCUIApplication {
        let (code, verifier) = try await server.authorizationCode()
        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ]
        app.launch()
        return app
    }

    /// A01: the create screen offers the project's templates and the server fills in the rest.
    @MainActor
    func testCreateIssueFromTemplate() async throws {
        let server = try XCTUnwrap(self.server)
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let name = "Native template \(UUID().uuidString.prefix(6))"
        let (_, created) = try await server.send("POST", "workspaces/\(workspace)/projects/\(project)/templates", [
            "name": name, "type": "task", "title": "From \(name)", "priority": "urgent",
        ])
        XCTAssertEqual(created, 201)

        let app = try await launch(server)
        let projectRow = app.buttons["project-START"]
        XCTAssertTrue(projectRow.waitForExistence(timeout: 20), "workspace did not open")
        projectRow.tap()
        showProjectTab("Issues", in: app)
        let new = app.buttons["newIssue"]
        XCTAssertTrue(new.waitForExistence(timeout: 10))
        new.tap()
        let picker = app.buttons["createTemplate"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "template picker not offered")
        picker.tap()
        app.buttons[name].firstMatch.tap()
        app.buttons["createIssue"].tap()
        try await eventually { try await server.issue(workspace, project: project, title: "From \(name)") != nil }
        let issue = try await server.issue(workspace, project: project, title: "From \(name)")
        XCTAssertEqual(issue?["priority"] as? String, "urgent")
    }

    /// A03: select two issues and change their priority together.
    @MainActor
    func testBulkPriority() async throws {
        let server = try XCTUnwrap(self.server)
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let tag = UUID().uuidString.prefix(6)
        var keys: [String] = []
        for n in 1...2 {
            let (issue, status) = try await server.send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": "Bulk \(tag) \(n)"],
                                                         headers: ["Idempotency-Key": UUID().uuidString])
            XCTAssertEqual(status, 201)
            keys.append(try XCTUnwrap(issue["key"] as? String))
        }

        let app = try await launch(server)
        let projectRow = app.buttons["project-START"]
        XCTAssertTrue(projectRow.waitForExistence(timeout: 20), "workspace did not open")
        projectRow.tap()
        showProjectTab("Issues", in: app)
        let select = app.buttons["selectIssues"]
        XCTAssertTrue(select.waitForExistence(timeout: 10))
        select.tap()
        for (n, key) in keys.enumerated() {
            let row = app.descendants(matching: .any)["issue-\(key)"]
            let count = app.staticTexts["bulkCount"]
            // The bulk bar appears after the first selection and can cover the next row.
            for _ in 0..<3 where !(count.exists && count.label == "\(n + 1) selected") {
                reveal(row, in: app)
                XCTAssertTrue(row.waitForExistence(timeout: 10), "\(key) not listed")
                if n > 0 {
                    // The bottom bar floats over the end of the list; scroll the row above it.
                    app.swipeUp()
                }
                row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
                _ = count.waitForExistence(timeout: 2)
            }
            XCTAssertEqual(count.label, "\(n + 1) selected")
        }
        XCTAssertFalse(app.navigationBars[keys[0]].exists, "select mode opened an issue")
        app.buttons["bulkPriority"].tap()
        app.buttons["bulkPriority-urgent"].tap()
        let result = app.staticTexts["bulkResult"]
        XCTAssertTrue(result.waitForExistence(timeout: 10))
        XCTAssertEqual(result.label, "Updated 2 of 2.")
        for n in 1...2 {
            try await eventually { try await server.issue(workspace, project: project, title: "Bulk \(tag) \(n)")?["priority"] as? String == "urgent" }
        }
    }

    /// A04/A06: an assignment by someone else shows in the inbox and in My work; opening it marks it read.
    @MainActor
    func testInboxAndMyWork() async throws {
        let server = try XCTUnwrap(self.server)
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let (me, _) = try await server.send("GET", "me")
        let myID = try XCTUnwrap(me["id"] as? String)
        // Someone else must act: invite a second member and assign through their session.
        let email = "assigner-\(UUID().uuidString.prefix(6).lowercased())@example.test"
        let (invite, invited) = try await server.send("POST", "workspaces/\(workspace)/invites", ["email": email, "role": "member"])
        XCTAssertEqual(invited, 201)
        let other = try await Server(server.address, signUp: (workspace: workspace, token: try XCTUnwrap(invite["token"] as? String)))
        defer { other.close() }
        let (projectRow, _) = try await server.send("GET", "workspaces/\(workspace)/projects/\(project)")
        let (otherMe, _) = try await other.send("GET", "me")
        let (_, granted) = try await server.send("POST", "workspaces/\(workspace)/projects/\(project)/grants",
                                                 ["userId": try XCTUnwrap(otherMe["id"] as? String), "role": "contributor"],
                                                 headers: ["If-Match": "\"\(try XCTUnwrap(projectRow["version"] as? Int))\""])
        XCTAssertEqual(granted, 201)
        let title = "Inbox \(UUID().uuidString.prefix(6))"
        let (issue, created) = try await other.send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": title, "assigneeIds": [myID]],
                                                    headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(created, 201)
        let key = try XCTUnwrap(issue["key"] as? String)

        let app = try await launch(server)
        let inbox = app.buttons["inboxSection"]
        XCTAssertTrue(inbox.waitForExistence(timeout: 20), "workspace did not open")
        inbox.tap()
        let row = app.buttons["notification-\(key)-assigned"]
        XCTAssertTrue(row.waitForExistence(timeout: 10), "assignment not in the inbox")
        row.tap()
        XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 10), "issue did not open")
        try await eventually {
            let (page, _) = try await server.send("GET", "workspaces/\(workspace)/notifications?unread=true")
            return !((page["items"] as? [[String: Any]]) ?? []).contains { $0["issueKey"] as? String == key }
        }
        backToRoot(app)
        let mine = app.buttons["myWorkSection"]
        reveal(mine, in: app)
        mine.tap()
        let listed = app.descendants(matching: .any)["mywork-\(key)"]
        reveal(listed, in: app)
        XCTAssertTrue(listed.waitForExistence(timeout: 10), "assigned issue not in My work")
    }

    /// A07: a saved view shown as a list is grouped as the view says.
    @MainActor
    func testGroupedListView() async throws {
        let server = try XCTUnwrap(self.server)
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let tag = UUID().uuidString.prefix(6)
        let (_, created) = try await server.send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": "Grouped \(tag)", "priority": "high"],
                                                 headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(created, 201)
        let name = "List \(tag)"
        let (_, viewCreated) = try await server.send("POST", "workspaces/\(workspace)/views", [
            "name": name, "scope": "personal", "query": ["filter": ["kind": "project", "id": project]],
            "display": ["layout": "list", "grouping": "priority", "columns": []],
        ], headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(viewCreated, 201)

        let app = try await launch(server)
        let row = app.buttons["board-\(name)"]
        XCTAssertTrue(row.waitForExistence(timeout: 20), "view not listed")
        reveal(row, in: app)
        row.tap()
        let header = app.staticTexts.matching(NSPredicate(format: "identifier == %@", "group-High")).firstMatch
        XCTAssertTrue(header.waitForExistence(timeout: 10), "priority group missing")
    }
}
