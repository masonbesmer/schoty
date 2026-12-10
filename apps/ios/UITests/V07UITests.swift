import CryptoKit
import XCTest

/// v0.7 native journeys (docs/20-v0.7.md V7-7) against a disposable server (`task test-ios-product`).
/// Projects and workspaces these tests create stay on the disposable server; the suite runs
/// after the others (classes run in name order), so earlier sidebars are unchanged.
final class V07UITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    /// Signs `person` into the app and waits for the workspace.
    @MainActor
    private func launch(_ person: Server) async throws -> XCUIApplication {
        let (code, verifier) = try await person.authorizationCode()
        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": person.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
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

    /// A private project of a new team, so its workflow and fields leave START alone.
    @MainActor
    private func makeProject(_ workspace: String) async throws -> (id: String, key: String) {
        let tag = UUID().uuidString.prefix(6).lowercased()
        let (team, teamMade) = try await server.send("POST", "workspaces/\(workspace)/teams", ["slug": "t-\(tag)", "name": "Team \(tag)"])
        XCTAssertEqual(teamMade, 201, "\(team)")
        let key = "V" + String(tag.filter(\.isLetter).prefix(3)).uppercased() + String(tag.filter(\.isNumber).prefix(3))
        let (project, made) = try await server.send("POST", "workspaces/\(workspace)/projects", [
            "owningTeamId": try XCTUnwrap(team["id"] as? String), "slug": "p-\(tag)", "key": key, "name": "Seven \(tag)",
        ])
        XCTAssertEqual(made, 201, "\(project)")
        return (try XCTUnwrap(project["id"] as? String), key)
    }

    @MainActor
    private func projectVersion(_ workspace: String, _ project: String) async throws -> String {
        let (body, _) = try await server.send("GET", "workspaces/\(workspace)/projects/\(project)")
        return "\"\(try XCTUnwrap(body["version"] as? Int))\""
    }

    @MainActor
    private func issueVersion(_ workspace: String, _ id: String) async throws -> String {
        let (body, _) = try await server.send("GET", "workspaces/\(workspace)/issues/\(id)")
        return "\"\(try XCTUnwrap(body["version"] as? Int))\""
    }

    /// Approvals on issue detail: approve and withdraw, a transition blocked with the rule named,
    /// then allowed once another person approves.
    @MainActor
    func testApprovalsBlockThenAllowTheTransition() async throws {
        let workspace = try await server.workspace()
        let project = try await makeProject(workspace)
        let statuses = [("backlog", "Backlog", "backlog"), ("active", "Active", "active"), ("done", "Done", "done")].map {
            ["id": $0.0, "name": $0.1, "category": $0.2, "color": "#456789"]
        }
        let (flow, drafted) = try await server.send("POST", "workspaces/\(workspace)/workflows", ["name": "Approved start", "definition": [
            "initialStatus": "backlog", "statuses": statuses, "transitions": [
                ["id": UUID().uuidString.lowercased(), "name": "Start", "from": "backlog", "to": "active",
                 "validator": ["kind": "approvals", "count": 1]],
                ["id": UUID().uuidString.lowercased(), "name": "Finish", "from": "active", "to": "done"],
            ],
        ]], headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(drafted, 201, "\(flow)")
        let flowPath = "workspaces/\(workspace)/workflows/\(try XCTUnwrap(flow["id"] as? String))"
        let (plan, previewed) = try await server.send("POST", "\(flowPath)/preview", ["mappings": []], headers: ["If-Match": "\"1\""])
        XCTAssertEqual(previewed, 200, "\(plan)")
        let (published, ok) = try await server.send("POST", "\(flowPath)/publish", ["mappings": [], "previewToken": plan["previewToken"] ?? ""],
                                                    headers: ["If-Match": "\"1\"", "Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(ok, 200, "\(published)")
        let (bound, bindOK) = try await server.send("PUT", "workspaces/\(workspace)/projects/\(project.id)/issue-types/task/workflow",
                                                    ["workflowId": try XCTUnwrap(flow["id"] as? String), "version": 1],
                                                    headers: ["If-Match": try await projectVersion(workspace, project.id)])
        XCTAssertEqual(bindOK, 200, "\(bound)")
        let peer = try await server.invitePeer(workspace, project: project.id)
        defer { peer.close() }
        let issue = try await server.createIssue(workspace, project: project.id, title: "Needs approval \(UUID().uuidString.prefix(6))")
        let id = try XCTUnwrap(issue["id"] as? String)
        let key = try XCTUnwrap(issue["key"] as? String)

        let app = try await launch(server)
        open("project-\(project.key)", in: app)
        open("issue-\(key)", in: app)
        XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 15), "issue did not open")

        // The person's own approval: listed, then withdrawn.
        let approve = app.buttons["approveIssue"]
        reveal(approve, in: app)
        XCTAssertTrue(approve.waitForExistence(timeout: 15), "approve button not shown")
        approve.tap()
        XCTAssertTrue(app.descendants(matching: .any)["approval-me"].waitForExistence(timeout: 10), "own approval not listed")
        let (mine, _) = try await server.send("GET", "workspaces/\(workspace)/issues/\(id)/approvals")
        XCTAssertEqual((mine["items"] as? [[String: Any]])?.count, 1)
        app.buttons["withdrawApproval"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["noApprovals"].waitForExistence(timeout: 10), "approval not withdrawn")

        // Blocked: the rule is named.
        let start = app.buttons["transition-Start"]
        revealAbove(start, in: app)
        start.tap()
        let blocked = app.descendants(matching: .any)["transitionBlocked"]
        XCTAssertTrue(blocked.waitForExistence(timeout: 10), "blocked transition not explained")
        XCTAssertTrue(blocked.label.contains("approvals from other people"), blocked.label)

        // Another person approves through the API; the list updates live and the transition passes.
        // Scroll to the approvals first: scrolling while the live update re-renders the rows
        // found the Approve button with no valid frame.
        reveal(approve, in: app)
        let (approved, status) = try await peer.send("POST", "workspaces/\(workspace)/issues/\(id)/approvals",
                                                     headers: ["If-Match": try await issueVersion(workspace, id)])
        XCTAssertEqual(status, 200, "\(approved)")
        XCTAssertTrue(app.descendants(matching: .any)["approval-Realtime Peer"].waitForExistence(timeout: 15), "peer approval not shown")
        revealAbove(start, in: app)
        start.tap()
        try await eventually {
            let (body, _) = try await self.server.send("GET", "workspaces/\(workspace)/issues/\(id)")
            return body["status"] as? String == "active"
        }
        XCTAssertTrue(app.buttons["transition-Finish"].waitForExistence(timeout: 10), "new status not shown")
    }

    /// Watching an issue and project notification levels in Settings, checked through the API.
    @MainActor
    func testWatchToggleAndProjectLevels() async throws {
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let issue = try await server.createIssue(workspace, project: project, title: "Watched \(UUID().uuidString.prefix(6))")
        let id = try XCTUnwrap(issue["id"] as? String)
        let key = try XCTUnwrap(issue["key"] as? String)
        func watching() async throws -> Bool? { try await server.send("GET", "workspaces/\(workspace)/issues/\(id)/watch").0["watching"] as? Bool }

        let app = try await launch(server)
        open("project-START", in: app)
        open("issue-\(key)", in: app)
        let watch = app.buttons["watchIssue"]
        XCTAssertTrue(watch.waitForExistence(timeout: 15), "watch button not shown")
        try await eventually { watch.isEnabled }
        XCTAssertEqual(watch.label, "Watch")
        watch.tap()
        try await eventually { try await watching() == true }
        try await eventually { watch.label == "Stop watching" }
        watch.tap()
        try await eventually { try await watching() == false }

        backToRoot(app)
        app.buttons["accounts"].firstMatch.tap()
        let level = app.buttons["notificationLevel-START"]
        reveal(level, in: app)
        XCTAssertTrue(level.waitForExistence(timeout: 15), "project level not shown")
        level.tap()
        app.buttons["All activity"].firstMatch.tap()
        func stored() async throws -> String? {
            let (rules, _) = try await server.send("GET", "workspaces/\(workspace)/me/notification-rules")
            return (rules["items"] as? [[String: Any]])?.first { $0["projectId"] as? String == project }?["level"] as? String
        }
        try await eventually { try await stored() == "all" }
        level.tap()
        app.buttons["Participating"].firstMatch.tap()
        try await eventually { try await stored() == "participating" }
    }

    /// Member and label pickers on create and edit; a comment shows its author's name.
    @MainActor
    func testPickersAndCommentAuthorName() async throws {
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let tag = UUID().uuidString.prefix(6)
        var labels: [String: String] = [:]
        for name in ["Picked \(tag)", "Added \(tag)"] {
            let (label, made) = try await server.send("POST", "workspaces/\(workspace)/labels", ["name": name, "projectId": project])
            XCTAssertEqual(made, 201, "\(label)")
            labels[name] = try XCTUnwrap(label["id"] as? String)
        }
        let peer = try await server.invitePeer(workspace, project: project)
        defer { peer.close() }
        let (me, _) = try await server.send("GET", "me")
        let myID = try XCTUnwrap(me["id"] as? String)

        let app = try await launch(server)
        open("project-START", in: app)
        let new = app.buttons["newIssue"]
        XCTAssertTrue(new.waitForExistence(timeout: 10))
        new.tap()
        let title = "Picked issue \(tag)"
        let field = textInput("createTitle", in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        // Pickers first: with the keyboard up the form scrolls, and the scrolled sheet's bar
        // buttons lost their identifiers.
        choose("assignees", "Simulator (you)", in: app)
        choose("labels", "Picked \(tag)", in: app)
        // Long member and label lists scroll the title out of the lazy form.
        revealAbove(field, in: app)
        field.tap()
        field.typeText(title)
        app.buttons["createIssue"].tap()
        var created: [String: Any]?
        try await eventually {
            created = try await self.server.issue(workspace, project: project, title: title)
            return created != nil
        }
        let issue = try XCTUnwrap(created)
        XCTAssertEqual(issue["assigneeIds"] as? [String], [myID])
        XCTAssertEqual(issue["labelIds"] as? [String], [labels["Picked \(tag)"]!])
        let id = try XCTUnwrap(issue["id"] as? String)

        // The peer comments; the app shows the name. Then edit: one more label.
        let (_, commented) = try await peer.send("POST", "workspaces/\(workspace)/issues/\(id)/comments", ["body": [
            "type": "doc", "schemaVersion": 1, "content": [["type": "paragraph", "content": [["type": "text", "text": "Hello from the peer"]]]],
        ]], headers: ["If-Match": try await issueVersion(workspace, id), "Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(commented, 201)
        let key = try XCTUnwrap(issue["key"] as? String)
        // Creating opens the new issue.
        XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 15), "issue did not open")
        choose("labels", "Added \(tag)", in: app)
        // Scrolled under the bar, its buttons lose their identifiers: back to the top first.
        let save = app.buttons["saveIssue"]
        revealAbove(save, in: app)
        save.tap()
        try await eventually {
            let (body, _) = try await self.server.send("GET", "workspaces/\(workspace)/issues/\(id)")
            return Set(body["labelIds"] as? [String] ?? []) == Set(labels.values)
        }
        let comment = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'comment-' AND label CONTAINS 'Hello from the peer'")).firstMatch
        reveal(comment, in: app)
        XCTAssertTrue(comment.waitForExistence(timeout: 15), "peer comment not shown")
        XCTAssertTrue(comment.label.contains("Realtime Peer"), comment.label)
    }

    /// Scrolls a form back up until the element is on screen (`reveal` scrolls down).
    @MainActor
    private func revealAbove(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !(element.exists && element.isHittable) {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6)))
        }
        Thread.sleep(forTimeInterval: 1)
    }

    /// Opens a picker and turns one option on.
    @MainActor
    private func choose(_ picker: String, _ option: String, in app: XCUIApplication) {
        let group = app.descendants(matching: .any)[picker].firstMatch
        reveal(group, in: app)
        XCTAssertTrue(group.waitForExistence(timeout: 15), "\(picker) picker not shown")
        let toggle = app.switches["\(picker)-\(option)"]
        if !toggle.exists { group.tap() }
        reveal(toggle, in: app)
        XCTAssertTrue(toggle.waitForExistence(timeout: 15), "\(option) not offered in \(picker)")
        // The switch inside the row takes the tap; the row itself may not.
        let inner = toggle.switches.firstMatch
        (inner.exists ? inner : toggle).tap()
        XCTAssertEqual(toggle.value as? String, "1", "\(option) not chosen")
    }

    /// A list view grouped by a single-select field: one group per option, "None" for issues without a value.
    @MainActor
    func testListGroupedBySelectField() async throws {
        let workspace = try await server.workspace()
        let project = try await makeProject(workspace)
        let (fast, slow) = (UUID().uuidString.lowercased(), UUID().uuidString.lowercased())
        let (field, made) = try await server.send("POST", "workspaces/\(workspace)/fields", [
            "name": "Lane \(UUID().uuidString.prefix(4))", "kind": "single-select", "active": true,
            "options": [["id": fast, "name": "Fast lane", "active": true], ["id": slow, "name": "Slow lane", "active": true]],
        ])
        XCTAssertEqual(made, 201, "\(field)")
        let fieldID = try XCTUnwrap(field["id"] as? String)
        let (bound, ok) = try await server.send("PUT", "workspaces/\(workspace)/projects/\(project.id)/issue-types/task",
                                                ["active": true, "fields": [["fieldId": fieldID, "required": false]]],
                                                headers: ["If-Match": try await projectVersion(workspace, project.id)])
        XCTAssertEqual(ok, 200, "\(bound)")
        for (title, option) in [("First fast", fast), ("Second fast", fast), ("Only slow", slow), ("No lane", nil)] {
            var body: [String: Any] = ["projectId": project.id, "title": title]
            if let option { body["customFields"] = [["fieldId": fieldID, "value": ["ids": [option]]]] }
            let (issue, status) = try await server.send("POST", "workspaces/\(workspace)/issues", body, headers: ["Idempotency-Key": UUID().uuidString])
            XCTAssertEqual(status, 201, "\(issue)")
        }
        let name = "Lanes \(UUID().uuidString.prefix(6))"
        let (view, viewMade) = try await server.send("POST", "workspaces/\(workspace)/views", [
            "name": name, "scope": "personal", "query": ["filter": ["kind": "project", "id": project.id]],
            "display": ["layout": "list", "grouping": "field", "groupFieldId": fieldID, "columns": []],
        ], headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(viewMade, 201, "\(view)")

        let app = try await launch(server)
        open("board-\(name)", in: app)
        for (group, count) in [("Fast lane", 2), ("Slow lane", 1), ("None", 1)] {
            let header = app.staticTexts.matching(NSPredicate(format: "identifier == %@", "group-\(group)")).firstMatch
            reveal(header, in: app)
            XCTAssertTrue(header.waitForExistence(timeout: 15), "\(group) group missing")
            XCTAssertEqual(header.label, "\(group) (\(count))")
        }
    }

    /// A member without a second factor sees the two-factor state when the owner turns the policy
    /// on. Enrolling elsewhere does not admit the app's session, which signed in without it (ADR 0066);
    /// signing in again from the enrolled session opens the workspace with a new subscription.
    @MainActor
    func testTwoFactorRequiredState() async throws {
        let tag = UUID().uuidString.prefix(6).lowercased()
        // A new workspace, so the policy refuses nobody in the other suites.
        let (workspace, made) = try await server.send("POST", "workspaces", ["slug": "tfa-\(tag)", "name": "Two-factor \(tag)"])
        XCTAssertEqual(made, 201, "\(workspace)")
        let workspaceID = try XCTUnwrap(workspace["id"] as? String)
        func join(_ role: String) async throws -> Server {
            let (invite, invited) = try await server.send("POST", "workspaces/\(workspaceID)/invites",
                                                          ["email": "\(role)-\(tag)@example.test", "role": role])
            XCTAssertEqual(invited, 201, "\(invite)")
            return try await Server(server.address, signUp: (workspace: workspaceID, token: try XCTUnwrap(invite["token"] as? String)))
        }
        func workspaceTag() async throws -> String {
            let (body, _) = try await server.send("GET", "workspaces/\(workspaceID)")
            return "\"\(try XCTUnwrap(body["version"] as? Int))\""
        }
        // A second owner with an authenticator turns the policy on; the runner's account leaves.
        let owner = try await join("admin")
        defer { owner.close() }
        let member = try await join("member")
        defer { member.close() }
        let ownerMe = try await owner.send("GET", "me").0
        let ownerID = try XCTUnwrap(ownerMe["id"] as? String)
        let (promoted, promotedOK) = try await server.send("PATCH", "workspaces/\(workspaceID)/members/\(ownerID)", ["role": "owner"],
                                                           headers: ["If-Match": try await workspaceTag()])
        XCTAssertEqual(promotedOK, 200, "\(promoted)")
        let me = try await server.send("GET", "me").0
        let myID = try XCTUnwrap(me["id"] as? String)
        let (_, left) = try await server.send("DELETE", "workspaces/\(workspaceID)/members/\(myID)", headers: ["If-Match": try await workspaceTag()])
        XCTAssertEqual(left, 204)
        try await Self.enrollTOTP(owner)

        let app = try await launch(member)
        let status = app.descendants(matching: .any)["streamStatus"]
        XCTAssertTrue(status.waitForExistence(timeout: 15))
        try await eventually { status.label == "Real-time updates: Live" }

        let (current, _) = try await owner.send("GET", "workspaces/\(workspaceID)")
        let (on, turnedOn) = try await owner.send("PATCH", "workspaces/\(workspaceID)", ["name": current["name"] ?? "", "requireTwoFactor": true],
                                                  headers: ["If-Match": "\"\(try XCTUnwrap(current["version"] as? Int))\""])
        XCTAssertEqual(turnedOn, 200, "\(on)")
        let notice = app.descendants(matching: .any)["twoFactorRequired"]
        XCTAssertTrue(notice.waitForExistence(timeout: 20), "two-factor state not shown")
        XCTAssertTrue(notice.label.contains("requires two-factor authentication"), notice.label)
        XCTAssertFalse(app.buttons["myWorkSection"].exists, "workspace still shown")
        // The notice's text (ADR 0066) can push its buttons below the fold of a narrow screen.
        let link = app.buttons["openAccountSecurity"]
        reveal(link, in: app)
        XCTAssertTrue(link.exists)
        XCTAssertEqual(link.value as? String, "\(server.address)/account")

        // Still refused: checking again keeps the notice.
        let check = app.buttons["checkTwoFactor"]
        reveal(check, in: app)
        check.tap()
        XCTAssertTrue(notice.waitForExistence(timeout: 5))

        // The account now has a factor, but the app's session signed in without it: the recheck
        // (which opens the workspace for a compliant session) must not admit it within 5 s.
        try await Self.enrollTOTP(member)
        reveal(check, in: app)
        check.tap()
        for _ in 0..<20 {
            XCTAssertFalse(app.buttons["myWorkSection"].exists, "a session without a second factor was admitted")
            try await Task.sleep(for: .milliseconds(250))
        }
        XCTAssertTrue(notice.exists)
        app.terminate()

        let again = try await launch(member)
        let resubscribed = again.descendants(matching: .any)["streamStatus"]
        XCTAssertTrue(resubscribed.waitForExistence(timeout: 10))
        try await eventually { resubscribed.label == "Real-time updates: Live" }
    }

    /// Sets up an authenticator for `person` through the API (RFC 6238: SHA-1, 6 digits, 30 s).
    private static func enrollTOTP(_ person: Server) async throws {
        let (enrollment, begun) = try await person.send("POST", "me/totp")
        XCTAssertEqual(begun, 201, "\(enrollment)")
        let secret = try XCTUnwrap(Self.base32(try XCTUnwrap(enrollment["secret"] as? String)))
        var counter = UInt64(Date().timeIntervalSince1970 / 30).bigEndian
        let mac = Array(HMAC<Insecure.SHA1>.authenticationCode(for: Data(bytes: &counter, count: 8), using: SymmetricKey(data: secret)))
        let offset = Int(mac[mac.count - 1] & 0x0F)
        let value = mac[offset..<offset + 4].reduce(UInt32(0)) { $0 << 8 | UInt32($1) } & 0x7FFF_FFFF
        let (confirmed, status) = try await person.send("POST", "me/totp/confirm", ["code": String(format: "%06d", value % 1_000_000)])
        XCTAssertEqual(status, 200, "\(confirmed)")
    }

    private static func base32(_ text: String) -> Data? {
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
        var bits = 0, buffer = 0
        var out = Data()
        for char in text.uppercased() where char != "=" {
            guard let index = alphabet.firstIndex(of: char) else { return nil }
            buffer = buffer << 5 | index
            bits += 5
            if bits >= 8 {
                bits -= 8
                out.append(UInt8((buffer >> bits) & 0xFF))
            }
        }
        return out
    }
}
