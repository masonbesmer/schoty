import XCTest

/// v0.3 native journeys (docs/15-v0.3.md) against a disposable server and the fake Git
/// host of deploy/compose.fakegit.yaml (`task test-ios-product`).
final class V03UITests: XCTestCase {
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

    @MainActor
    private func openIssue(_ key: String, in app: XCUIApplication) {
        let projectRow = app.buttons["project-START"]
        XCTAssertTrue(projectRow.waitForExistence(timeout: 20), "workspace did not open")
        projectRow.tap()
        showProjectTab("Issues", in: app)
        let row = app.descendants(matching: .any)["issue-\(key)"]
        reveal(row, in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "\(key) not listed")
        row.tap()
    }

    private static func createIssue(_ server: Server, _ workspace: String, _ project: String, _ title: String) async throws -> [String: Any] {
        let (issue, status) = try await server.send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": title],
                                                    headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(status, 201)
        return issue
    }

    /// B04: set a milestone on an issue.
    @MainActor
    func testSetMilestone() async throws {
        let server = try XCTUnwrap(self.server)
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let tag = UUID().uuidString.prefix(6)
        let (milestone, made) = try await server.send("POST", "workspaces/\(workspace)/projects/\(project)/milestones", ["name": "Native \(tag)"])
        XCTAssertEqual(made, 201)
        let issue = try await Self.createIssue(server, workspace, project, "Milestone \(tag)")
        let key = try XCTUnwrap(issue["key"] as? String)

        let app = try await launch(server)
        openIssue(key, in: app)
        let picker = app.buttons["editMilestone"]
        reveal(picker, in: app)
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "milestone picker not offered")
        picker.tap()
        app.buttons["Native \(tag)"].firstMatch.tap()
        app.buttons["saveIssue"].tap()
        let id = try XCTUnwrap(milestone["id"] as? String)
        try await eventually { try await server.issue(workspace, project: project, title: "Milestone \(tag)")?["milestoneId"] as? String == id }
    }

    /// B03, B05: CI checks under a linked pull request, and a branch created from the issue.
    @MainActor
    func testGitChecksAndBranch() async throws {
        let server = try XCTUnwrap(self.server)
        let fakegit = try XCTUnwrap(ProcessInfo.processInfo.environment["SCHOTY_FAKEGIT_URL"], "fake Git host not configured")
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let (created, made) = try await server.send("POST", "workspaces/\(workspace)/git/connections", [
            "name": "Fake", "kind": "pat", "token": "fakegit-token", "baseUrl": "https://fakegit:8443",
        ])
        XCTAssertEqual(made, 201, "\(created)")
        let connection = try XCTUnwrap((created["connection"] as? [String: Any])?["id"] as? String)
        let (_, enabled) = try await server.send("PATCH", "workspaces/\(workspace)/git/connections/\(connection)", ["branchCreation": true])
        XCTAssertEqual(enabled, 200)
        let (repo, added) = try await server.send("POST", "workspaces/\(workspace)/git/repositories", ["connectionId": connection, "fullName": "acme/widgets"])
        XCTAssertEqual(added, 201)
        let repoID = try XCTUnwrap(repo["id"] as? String)
        let (_, mapped) = try await server.send("PUT", "workspaces/\(workspace)/projects/\(project)/repositories/\(repoID)")
        XCTAssertEqual(mapped, 204)

        let tag = UUID().uuidString.prefix(6)
        let issue = try await Self.createIssue(server, workspace, project, "Native git \(tag)")
        let key = try XCTUnwrap(issue["key"] as? String)
        let id = try XCTUnwrap(issue["id"] as? String)
        let sha = String(repeating: "c", count: 40)
        let number = Int.random(in: 100...9999)
        try await Self.fixture(fakegit, "statuses", ["sha": sha, "context": "unit", "state": "success"])
        try await Self.fixture(fakegit, "statuses", ["sha": sha, "context": "lint", "state": "failure"])
        try await Self.fixture(fakegit, "pulls", ["number": number, "title": "\(key) native", "ref": "native", "sha": sha])
        let (_, linked) = try await server.send("POST", "workspaces/\(workspace)/issues/\(id)/git-links", ["repositoryId": repoID, "pullRequest": number])
        XCTAssertEqual(linked, 201)

        let app = try await launch(server)
        openIssue(key, in: app)
        let pull = app.descendants(matching: .any)["gitLink-#\(number)"]
        reveal(pull, in: app)
        XCTAssertTrue(pull.waitForExistence(timeout: 15), "pull request not shown")
        XCTAssertTrue(pull.label.contains("CI failed"), pull.label)
        let lint = app.descendants(matching: .any)["gitCheck-lint"]
        reveal(lint, in: app)
        XCTAssertTrue(lint.waitForExistence(timeout: 10), "lint check not listed")

        let create = app.buttons["createBranch"]
        reveal(create, in: app)
        XCTAssertTrue(create.waitForExistence(timeout: 10), "create branch not offered")
        create.tap()
        let name = app.textFields["branchName"]
        XCTAssertTrue(name.waitForExistence(timeout: 10), "branch sheet did not open")
        XCTAssertEqual(name.value as? String, "\(key)-native-git-\(tag.lowercased())")
        app.buttons["confirmBranch"].tap()
        try await eventually {
            let links = try await server.send("GET", "workspaces/\(workspace)/issues/\(id)/git-links").0["items"] as? [[String: Any]] ?? []
            return links.contains { $0["kind"] as? String == "branch" }
        }
    }

    private static func fixture(_ base: String, _ path: String, _ body: [String: Any]) async throws {
        var request = URLRequest(url: try XCTUnwrap(URL(string: "\(base)/\(path)")))
        request.httpMethod = "POST"
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (_, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
    }
}
