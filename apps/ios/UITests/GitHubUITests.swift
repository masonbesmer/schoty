import XCTest

/// P5-2 against a disposable server and real GitHub (`task test-ios-github`): the
/// fixture repository's pull request #1 ("START-1 …", successful commit status) shows
/// on the issue in the app, and Refresh re-reads it from GitHub.
final class GitHubUITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        let address = env["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured" || env["SCHOTY_GITHUB_TOKEN_FILE"] == nil || env["SCHOTY_GITHUB_REPO"] == nil,
                      "Run task test-ios-github with a fixture token.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    @MainActor
    func testIssueShowsAndRefreshesLinkedPullRequest() async throws {
        let server = try XCTUnwrap(self.server)
        let env = ProcessInfo.processInfo.environment
        let token = try String(contentsOfFile: try XCTUnwrap(env["SCHOTY_GITHUB_TOKEN_FILE"]), encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let repoName = try XCTUnwrap(env["SCHOTY_GITHUB_REPO"])
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")

        // START-1 exists once any issue was created in the starter project.
        var (issue, status) = try await server.send("GET", "workspaces/\(workspace)/issues/by-key/START-1")
        if status == 404 {
            (issue, status) = try await server.send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": "GitHub target"],
                                                    headers: ["Idempotency-Key": UUID().uuidString])
        }
        XCTAssertEqual(issue["key"] as? String, "START-1")
        let id = try XCTUnwrap(issue["id"] as? String)

        let (created, made) = try await server.send("POST", "workspaces/\(workspace)/git/connections", ["name": "GitHub", "kind": "pat", "token": token])
        XCTAssertEqual(made, 201, "\(created["code"] ?? "")")
        let connection = try XCTUnwrap((created["connection"] as? [String: Any])?["id"] as? String)
        let (repo, added) = try await server.send("POST", "workspaces/\(workspace)/git/repositories", ["connectionId": connection, "fullName": repoName])
        XCTAssertEqual(added, 201)
        let repoID = try XCTUnwrap(repo["id"] as? String)
        let mapped = try await server.send("PUT", "workspaces/\(workspace)/projects/\(project)/repositories/\(repoID)").1
        XCTAssertEqual(mapped, 204)
        let (link, linked) = try await server.send("POST", "workspaces/\(workspace)/issues/\(id)/git-links", ["repositoryId": repoID, "pullRequest": 1])
        XCTAssertEqual(linked, 201, "\(link)")

        let (code, verifier) = try await server.authorizationCode()
        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ]
        app.launch()
        let projectRow = app.buttons["project-START"]
        XCTAssertTrue(projectRow.waitForExistence(timeout: 20), "workspace did not open")
        projectRow.tap()
        showProjectTab("Issues", in: app)
        let row = app.descendants(matching: .any)["issue-START-1"]
        reveal(row, in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()

        let pull = app.descendants(matching: .any)["gitLink-#1"]
        reveal(pull, in: app)
        XCTAssertTrue(pull.waitForExistence(timeout: 15), "linked pull request not shown")
        XCTAssertTrue(pull.label.contains("START-1 Fixture pull request"), pull.label)
        XCTAssertTrue(pull.label.contains(repoName), pull.label)
        let refresh = app.buttons["refreshGitLinks"]
        XCTAssertTrue(refresh.waitForExistence(timeout: 5))
        refresh.tap()
        XCTAssertTrue(app.buttons["Refresh"].waitForExistence(timeout: 20), "refresh did not finish")
        XCTAssertTrue(pull.label.contains("CI passed"), pull.label)
        XCTAssertFalse(app.descendants(matching: .any)["gitError"].exists, "refresh reported an error")
        let checked = try await server.send("GET", "workspaces/\(workspace)/issues/\(id)/git-links").0["items"] as? [[String: Any]] ?? []
        XCTAssertEqual(checked.first?["ciStatus"] as? String, "success")
    }
}
