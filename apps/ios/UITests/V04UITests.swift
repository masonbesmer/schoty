import XCTest

/// v0.4 native journeys (docs/16-v0.4.md V4-7, C08) against a disposable server and the fake
/// OpenAI-compatible model of deploy/compose.fakegit.yaml (`task test-ios-product`). The agent
/// side of each run is driven through the agent protocol with an agent-scoped token.
final class V04UITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    /// An agent (service identity, contributor grant, agent token, profile with a start approval),
    /// a published one-stage pipeline, and a run queued on a new issue.
    private struct Fixture {
        let workspace: String
        let issueKey: String
        let issueID: String
        let run: String
        let token: String
    }

    @MainActor private func queueRun(_ tag: Substring, stages: [[String: Any]]? = nil, mergePolicy: String = "manual") async throws -> Fixture {
        let server = try XCTUnwrap(self.server)
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let (identity, made) = try await server.send("POST", "workspaces/\(workspace)/service-identities", ["name": "Agent \(tag)"])
        XCTAssertEqual(made, 201, "\(identity)")
        let identityID = try XCTUnwrap(identity["id"] as? String)
        let (projectBody, _) = try await server.send("GET", "workspaces/\(workspace)/projects/\(project)")
        let version = try XCTUnwrap(projectBody["version"] as? Int)
        let (_, granted) = try await server.send("POST", "workspaces/\(workspace)/projects/\(project)/grants",
                                                 ["userId": identityID, "role": "contributor"], headers: ["If-Match": "\"\(version)\""])
        XCTAssertEqual(granted, 201)
        let (token, issued) = try await server.send("POST", "workspaces/\(workspace)/service-identities/\(identityID)/tokens",
                                                    ["name": "agent", "scopes": ["agent"]])
        XCTAssertEqual(issued, 201)
        let (profile, profiled) = try await server.send("POST", "workspaces/\(workspace)/agent-profiles", [
            "serviceIdentityId": identityID, "displayName": "Coder \(tag)", "avatarColor": "#336699", "capabilities": ["coding"], "mergePolicy": mergePolicy,
        ])
        XCTAssertEqual(profiled, 201, "\(profile)")
        let stage: [String: Any] = [
            "id": "stage1", "name": "Implement", "capability": "coding", "needs": [], "timeoutSeconds": 600, "approval": false,
            "retries": 0, "inputs": [], "outputs": [["name": "pr", "type": "pull_request"]],
        ]
        let (pipeline, created) = try await server.send("POST", "workspaces/\(workspace)/projects/\(project)/pipelines",
                                                        ["name": "Fix \(tag)", "draft": ["schemaVersion": 1, "stages": stages ?? [stage]]])
        XCTAssertEqual(created, 201, "\(pipeline)")
        let pipelineID = try XCTUnwrap(pipeline["id"] as? String)
        let (_, published) = try await server.send("POST", "workspaces/\(workspace)/projects/\(project)/pipelines/\(pipelineID)/publish",
                                                   headers: ["If-Match": "\"\(try XCTUnwrap(pipeline["version"] as? Int))\""])
        XCTAssertEqual(published, 200)
        let (issue, filed) = try await server.send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": "Agent \(tag)"],
                                                   headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(filed, 201)
        let issueID = try XCTUnwrap(issue["id"] as? String)
        let (run, queued) = try await server.send("POST", "workspaces/\(workspace)/issues/\(issueID)/agent-runs", [
            "pipelineId": pipelineID, "agentProfileId": try XCTUnwrap(profile["id"] as? String),
        ])
        XCTAssertEqual(queued, 201, "\(run)")
        XCTAssertEqual(run["state"] as? String, "queued")
        return Fixture(workspace: workspace, issueKey: try XCTUnwrap(issue["key"] as? String), issueID: issueID,
                       run: try XCTUnwrap(run["id"] as? String), token: try XCTUnwrap(token["secret"] as? String))
    }

    @MainActor private func pendingApproval(_ f: Fixture) async throws -> String {
        let (body, _) = try await server.send("GET", "workspaces/\(f.workspace)/approvals?state=pending&runId=\(f.run)")
        return try XCTUnwrap((body["items"] as? [[String: Any]])?.first?["id"] as? String)
    }

    @MainActor private func runState(_ f: Fixture) async throws -> String? {
        try await server.send("GET", "workspaces/\(f.workspace)/agent-runs/\(f.run)").0["state"] as? String
    }

    /// Approves the start approval through the API and claims the run as its agent.
    @MainActor private func claim(_ f: Fixture) async throws -> [String: Any] {
        let (_, approved) = try await server.send("POST", "workspaces/\(f.workspace)/approvals/\(try await pendingApproval(f))/approve", [:])
        XCTAssertEqual(approved, 200)
        let (lease, claimed) = try await agent(f, "claim", [:])
        XCTAssertEqual(claimed, 200, "\(lease)")
        return ["fence": try XCTUnwrap(lease["fence"]), "leaseSecret": try XCTUnwrap(lease["leaseSecret"])]
    }

    /// An agent protocol call with the agent's token, in a session without the person's cookies.
    @MainActor private func agent(_ f: Fixture, _ path: String, _ body: [String: Any]) async throws -> ([String: Any], Int) {
        var request = URLRequest(url: server.base.appending(path: "workspaces/\(f.workspace)/agent-runs/\(f.run)/\(path)"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(f.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request)
        let object = data.isEmpty ? [:] : (try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:])
        return (object, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    @MainActor
    private func launch() async throws -> XCUIApplication {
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

    @MainActor
    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        let element = app.descendants(matching: .any)[id].firstMatch
        reveal(element, in: app)
        XCTAssertTrue(element.waitForExistence(timeout: 15), "\(id) not shown")
        return element
    }

    /// C08: approve a pending start approval with a comment; the run becomes ready.
    @MainActor
    func testApproveStartApproval() async throws {
        let f = try await queueRun(UUID().uuidString.prefix(6))
        let approval = try await pendingApproval(f)
        let app = try await launch()
        let section = app.buttons["approvalsSection"]
        XCTAssertTrue(section.waitForExistence(timeout: 20), "workspace did not open")
        section.tap()
        XCTAssertTrue(element("approvalIssue-\(approval)", in: app).label.contains(f.issueKey))
        let comment = element("approvalComment-\(approval)", in: app)
        comment.tap()
        comment.typeText("Go ahead")
        let approve = element("approve-\(approval)", in: app)
        approve.tap()
        XCTAssertTrue(approve.waitForNonExistence(timeout: 15), "approval still listed")
        try await eventually { try await runState(f) == "ready" }
        let (body, _) = try await server.send("GET", "workspaces/\(f.workspace)/approvals?runId=\(f.run)")
        let decided = try XCTUnwrap((body["items"] as? [[String: Any]])?.first)
        XCTAssertEqual(decided["state"] as? String, "approved")
        XCTAssertEqual(decided["comment"] as? String, "Go ahead")
    }

    /// ADR 0077: the agent asks while its stage runs; a person answers on the Approvals screen
    /// and the agent reads the answer from its heartbeat.
    @MainActor
    func testAnswerAgentQuestion() async throws {
        let f = try await queueRun(UUID().uuidString.prefix(6))
        let proof = try await claim(f)
        var (_, status) = try await agent(f, "events", proof.merging(["seq": 1, "stageId": "stage1", "stageState": "running", "message": "Working"]) { a, _ in a })
        XCTAssertEqual(status, 200)
        let (asked, askedStatus) = try await agent(f, "approval-requests", proof.merging([
            "kind": "question", "stageId": "stage1", "summary": "Which region?", "payload": ["question": "Which region? *eu* or us"],
        ]) { a, _ in a })
        XCTAssertEqual(askedStatus, 201, "\(asked)")
        let question = try XCTUnwrap(asked["id"] as? String)

        let app = try await launch()
        let section = app.buttons["approvalsSection"]
        XCTAssertTrue(section.waitForExistence(timeout: 20), "workspace did not open")
        section.tap()
        XCTAssertEqual(element("approvalQuestion-\(question)", in: app).label, "Which region? *eu* or us", "the question is shown verbatim")
        let send = element("answer-\(question)", in: app)
        XCTAssertFalse(send.isEnabled, "an empty answer cannot be sent")
        let answer = element("approvalAnswer-\(question)", in: app)
        answer.tap()
        answer.typeText("eu-west")
        send.tap()
        XCTAssertTrue(send.waitForNonExistence(timeout: 15), "question still listed")
        var beat: [String: Any] = [:]
        (beat, status) = try await agent(f, "heartbeat", proof)
        XCTAssertEqual(status, 200)
        let approval = try XCTUnwrap(beat["approval"] as? [String: Any])
        XCTAssertEqual(approval["answer"] as? String, "eu-west")
        XCTAssertEqual(beat["state"] as? String, "running")
    }

    /// ADR 0078: a plan approval shows steps and grants, marking broad ones; a call outside the
    /// plan is denied once and the stage goes on.
    @MainActor
    func testApprovePlanAndDenyPermission() async throws {
        let none: (String, [String], Bool, Bool) -> [String: Any] = { id, needs, approval, plan in
            ["id": id, "name": id, "capability": "coding", "needs": needs, "timeoutSeconds": 600, "approval": approval,
             "retries": 0, "inputs": [], "outputs": [], "workspace": "none", "plan": plan]
        }
        let f = try await queueRun(UUID().uuidString.prefix(6), stages: [none("plan", [], false, true), none("act", ["plan"], true, false)], mergePolicy: "auto")
        let proof = try await claim(f)
        for (seq, state) in [(1, "running"), (2, "succeeded")] {
            let (_, status) = try await agent(f, "events", proof.merging(["seq": seq, "stageId": "plan", "stageState": state]) { a, _ in a })
            XCTAssertEqual(status, 200)
        }
        let (asked, askedStatus) = try await agent(f, "approval-requests", proof.merging([
            "kind": "plan", "stageId": "act", "summary": "Approve the plan",
            "payload": ["summary": "Label stale issues", "steps": ["Find them", "Label them"],
                        "grants": [["tool": "mcp__schoty__update_issue", "why": "labels"], ["tool": "Bash", "why": "anything"]]],
        ]) { a, _ in a })
        XCTAssertEqual(askedStatus, 201, "\(asked)")
        let plan = try XCTUnwrap(asked["id"] as? String)

        let app = try await launch()
        let section = app.buttons["approvalsSection"]
        XCTAssertTrue(section.waitForExistence(timeout: 20), "workspace did not open")
        section.tap()
        XCTAssertEqual(element("approvalPlan-\(plan)", in: app).label, "Label stale issues")
        XCTAssertFalse(element("approvalGrant-\(plan)-0", in: app).label.contains("Broad"))
        XCTAssertTrue(element("approvalGrant-\(plan)-1", in: app).label.contains("Broad"))
        XCTAssertTrue(element("approvalAutoMerge-\(plan)", in: app).label.contains("merge automatically"), "auto-merge profile warned")
        let approve = element("approve-\(plan)", in: app)
        approve.tap()
        XCTAssertTrue(approve.waitForNonExistence(timeout: 15), "plan still listed")

        var (_, status) = try await agent(f, "heartbeat", proof)
        XCTAssertEqual(status, 200)
        (_, status) = try await agent(f, "events", proof.merging(["seq": 3, "stageId": "act", "stageState": "running"]) { a, _ in a })
        XCTAssertEqual(status, 200)
        let (perm, permStatus) = try await agent(f, "approval-requests", proof.merging([
            "kind": "permission", "stageId": "act", "summary": "Allow Bash outside the plan",
            "payload": ["tool": "Bash", "input": ["command": "rm -rf build"]],
        ]) { a, _ in a })
        XCTAssertEqual(permStatus, 201, "\(perm)")
        let permission = try XCTUnwrap(perm["id"] as? String)
        let deny = element("reject-\(permission)", in: app)
        XCTAssertTrue(element("approve-\(permission)", in: app).label.hasPrefix("Allow once"), element("approve-\(permission)", in: app).label)
        deny.tap()
        XCTAssertTrue(deny.waitForNonExistence(timeout: 15), "permission still listed")
        var beat: [String: Any] = [:]
        (beat, status) = try await agent(f, "heartbeat", proof)
        XCTAssertEqual(status, 200)
        XCTAssertEqual(beat["state"] as? String, "running")
        XCTAssertEqual((beat["approval"] as? [String: Any])?["state"] as? String, "rejected")
    }

    /// C08: a run the agent finished with a pull request shows its state, stage and https link.
    @MainActor
    func testRunWithPullRequest() async throws {
        let f = try await queueRun(UUID().uuidString.prefix(6))
        let proof = try await claim(f)
        let number = Int.random(in: 100...9999)
        let pr = "https://github.com/acme/app/pull/\(number)"
        var (_, status) = try await agent(f, "events", proof.merging(["seq": 1, "stageId": "stage1", "stageState": "running", "message": "Working on it"]) { a, _ in a })
        XCTAssertEqual(status, 200)
        (_, status) = try await agent(f, "events", proof.merging([
            "seq": 2, "stageId": "stage1", "stageState": "succeeded", "message": "Opened a pull request", "pullRequest": ["url": pr, "number": number],
        ]) { a, _ in a })
        XCTAssertEqual(status, 200)
        (_, status) = try await agent(f, "complete", proof.merging(["outcome": "succeeded", "outputs": ["pr": pr]]) { a, _ in a })
        XCTAssertEqual(status, 200)

        let app = try await launch()
        openIssue(f.issueKey, in: app)
        let link = element("agentRunPR-\(number)", in: app)
        XCTAssertTrue(link.label.contains("Pull request #\(number)"), link.label)
        let row = element("agentRun-\(f.run)", in: app)
        XCTAssertTrue(row.label.contains("Succeeded"), row.label)
        row.tap()
        XCTAssertTrue(element("agentStage-stage1", in: app).label.contains("Succeeded"))
        XCTAssertTrue(app.staticTexts["Opened a pull request"].waitForExistence(timeout: 10), "recent events not shown")
    }

    /// C08: a contributor cancels a running run; the agent is asked to stop.
    @MainActor
    func testCancelRun() async throws {
        let f = try await queueRun(UUID().uuidString.prefix(6))
        let proof = try await claim(f)
        let (_, status) = try await agent(f, "events", proof.merging(["seq": 1, "stageId": "stage1", "stageState": "running", "message": "Working"]) { a, _ in a })
        XCTAssertEqual(status, 200)

        let app = try await launch()
        openIssue(f.issueKey, in: app)
        let row = element("agentRun-\(f.run)", in: app)
        XCTAssertTrue(row.label.contains("Running"), row.label)
        XCTAssertTrue(row.label.contains("Implement"), row.label)
        row.tap()
        element("cancelAgentRun", in: app).tap()
        let confirm = app.buttons["confirmCancelAgentRun"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "cancel not confirmed")
        confirm.tap()
        try await eventually { try await runState(f) == "cancel_requested" }
        XCTAssertTrue(element("agentRunState", in: app).label.contains("Cancel requested"))
    }

    /// V5-5: a Live Activity started from the run view follows the run and ends with it
    /// (ActivityKit state shown by the run view). Here for the agent fixtures above.
    @MainActor
    func testLiveActivityStartsAndEnds() async throws {
        let f = try await queueRun(UUID().uuidString.prefix(6))
        let proof = try await claim(f)
        var (_, status) = try await agent(f, "events", proof.merging(["seq": 1, "stageId": "stage1", "stageState": "running", "message": "Working"]) { a, _ in a })
        XCTAssertEqual(status, 200)

        let app = try await launch()
        openIssue(f.issueKey, in: app)
        element("agentRun-\(f.run)", in: app).tap()
        element("startLiveActivity", in: app).tap()
        let state = element("liveActivityState", in: app)
        XCTAssertTrue(state.label.contains("Following on the Lock Screen"), state.label)

        let pr = "https://github.com/acme/app/pull/\(Int.random(in: 100...9999))"
        (_, status) = try await agent(f, "events", proof.merging(["seq": 2, "stageId": "stage1", "stageState": "succeeded", "message": "Done"]) { a, _ in a })
        XCTAssertEqual(status, 200)
        (_, status) = try await agent(f, "complete", proof.merging(["outcome": "succeeded", "outputs": ["pr": pr]]) { a, _ in a })
        XCTAssertEqual(status, 200)
        let ended = NSPredicate(format: "label CONTAINS 'Live Activity ended'")
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: ended, object: state)], timeout: 20), .completed,
                       "the Live Activity did not end with the run")
    }

    /// V4-7: summarize the issue with the fake model; the result is shown as plain text.
    @MainActor
    func testSummarize() async throws {
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let tag = UUID().uuidString.prefix(6)
        let (provider, made) = try await server.send("POST", "workspaces/\(workspace)/model-providers", [
            "name": "Fake model \(tag)", "kind": "openai_compatible", "baseUrl": "https://fakegit:8443", "model": "fake-1",
            "apiKey": "fake-ai-key", "inputPriceMinor": 300, "outputPriceMinor": 1500, "currency": "USD", "allowedFields": ["title", "description"],
        ])
        XCTAssertEqual(made, 201, "\(provider)")
        let (issue, filed) = try await server.send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": "Export fails \(tag)"],
                                                   headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(filed, 201)

        let app = try await launch()
        openIssue(try XCTUnwrap(issue["key"] as? String), in: app)
        // A tap while the form is still settling from the scroll can be lost; tap again until the sheet opens.
        let summarize = element("summarizeIssue", in: app)
        let confirm = app.buttons["confirmSummarize"]
        for _ in 0..<3 where !confirm.exists {
            summarize.tap()
            _ = confirm.waitForExistence(timeout: 5)
        }
        XCTAssertTrue(app.switches["Description"].firstMatch.waitForExistence(timeout: 15), "allowed fields not offered")
        XCTAssertFalse(app.switches["Comments"].firstMatch.exists, "a field the provider does not allow is offered")
        confirm.tap()
        let summary = app.staticTexts["assistSummary"]
        XCTAssertTrue(summary.waitForExistence(timeout: 20), "no summary")
        XCTAssertTrue(summary.label.contains("fix it and add a test"), summary.label)
    }
}
