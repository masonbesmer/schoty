import XCTest

/// v0.2 native journeys (docs/14-v0.2.md) against a disposable server (`make test-ios-product`).
final class V02UITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run make test-ios-product to start a disposable Schoty instance.")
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
        let org = try await server.organization()
        let project = try await server.project(org, key: "START")
        let name = "Native template \(UUID().uuidString.prefix(6))"
        let (_, created) = try await server.send("POST", "orgs/\(org)/projects/\(project)/templates", [
            "name": name, "type": "task", "title": "From \(name)", "priority": "urgent",
        ])
        XCTAssertEqual(created, 201)

        let app = try await launch(server)
        let projectRow = app.buttons["project-START"]
        XCTAssertTrue(projectRow.waitForExistence(timeout: 20), "workspace did not open")
        projectRow.tap()
        let new = app.buttons["newIssue"]
        XCTAssertTrue(new.waitForExistence(timeout: 10))
        new.tap()
        let picker = app.buttons["createTemplate"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "template picker not offered")
        picker.tap()
        app.buttons[name].firstMatch.tap()
        app.buttons["createIssue"].tap()
        try await eventually { try await server.issue(org, project: project, title: "From \(name)") != nil }
        let issue = try await server.issue(org, project: project, title: "From \(name)")
        XCTAssertEqual(issue?["priority"] as? String, "urgent")
    }

    /// A03: select two issues and change their priority together.
    @MainActor
    func testBulkPriority() async throws {
        let server = try XCTUnwrap(self.server)
        let org = try await server.organization()
        let project = try await server.project(org, key: "START")
        let tag = UUID().uuidString.prefix(6)
        var keys: [String] = []
        for n in 1...2 {
            let (issue, status) = try await server.send("POST", "orgs/\(org)/issues", ["projectId": project, "title": "Bulk \(tag) \(n)"],
                                                         headers: ["Idempotency-Key": UUID().uuidString])
            XCTAssertEqual(status, 201)
            keys.append(try XCTUnwrap(issue["key"] as? String))
        }

        let app = try await launch(server)
        let projectRow = app.buttons["project-START"]
        XCTAssertTrue(projectRow.waitForExistence(timeout: 20), "workspace did not open")
        projectRow.tap()
        let select = app.buttons["selectIssues"]
        XCTAssertTrue(select.waitForExistence(timeout: 10))
        select.tap()
        for key in keys {
            let row = app.buttons["select-\(key)"]
            reveal(row, in: app)
            XCTAssertTrue(row.waitForExistence(timeout: 10), "\(key) not selectable")
            row.tap()
        }
        app.buttons["bulkPriority"].tap()
        app.buttons["bulkPriority-urgent"].tap()
        XCTAssertTrue(app.staticTexts["bulkResult"].waitForExistence(timeout: 10))
        for n in 1...2 {
            try await eventually { try await server.issue(org, project: project, title: "Bulk \(tag) \(n)")?["priority"] as? String == "urgent" }
        }
    }
}
