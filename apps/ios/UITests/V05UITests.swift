import XCTest

/// v0.5 native journeys (docs/17-v0.5.md V5-5) against a disposable server (`task test-ios-product`).
/// The server has no APNs credentials, so a tapped push is injected into the app's handler
/// (`SCHOTY_UITEST_PUSH`) exactly as the notification center delegate would hand it over.
final class V05UITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    private static let day = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
    private func date(_ offset: Int) -> String {
        Calendar.current.date(byAdding: .day, value: offset, to: .now)!.formatted(Self.day)
    }

    @MainActor
    private func launch(push: String? = nil) async throws -> XCUIApplication {
        let (code, verifier) = try await server.authorizationCode()
        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ]
        if let push { app.launchEnvironment["SCHOTY_UITEST_PUSH"] = push }
        app.launch()
        return app
    }

    @MainActor
    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        let element = app.descendants(matching: .any)[id].firstMatch
        reveal(element, in: app)
        XCTAssertTrue(element.waitForExistence(timeout: 15), "\(id) not shown")
        return element
    }

    @MainActor
    private func open(_ section: String, in app: XCUIApplication) {
        let row = app.buttons[section]
        XCTAssertTrue(row.waitForExistence(timeout: 20), "workspace did not open")
        reveal(row, in: app)
        row.tap()
    }

    @MainActor private func createIssue(_ workspace: String, _ project: String, _ title: String, start: String? = nil, due: String? = nil) async throws -> [String: Any] {
        var fields: [String: Any] = ["projectId": project, "title": title]
        fields["startDate"] = start
        fields["dueDate"] = due
        let (issue, created) = try await server.send("POST", "workspaces/\(workspace)/issues", fields,
                                                     headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(created, 201, "\(issue)")
        return issue
    }

    @MainActor private func issue(_ workspace: String, _ id: String) async throws -> [String: Any] {
        try await server.send("GET", "workspaces/\(workspace)/issues/\(id)").0
    }

    /// The agenda lists an issue on its start and due days; the timeline shows its bar.
    @MainActor
    func testAgendaShowsDatedIssues() async throws {
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        // Inside the current month whatever today is.
        let first = Calendar.current.dateInterval(of: .month, for: .now)!.start
        let start = first.formatted(Self.day)
        let due = Calendar.current.date(byAdding: .day, value: 20, to: first)!.formatted(Self.day)
        let made = try await createIssue(workspace, project, "Agenda \(UUID().uuidString.prefix(6))", start: start, due: due)
        let key = try XCTUnwrap(made["key"] as? String)

        let app = try await launch()
        open("scheduleSection", in: app)
        XCTAssertTrue(element("agenda-\(key)-start", in: app).label.contains("Starts"))
        XCTAssertTrue(element("agenda-\(key)-due", in: app).label.contains("Due"))
        let layout = app.segmentedControls["scheduleLayout"]
        for _ in 0..<8 where !(layout.exists && layout.isHittable) { app.swipeDown() }
        layout.buttons["Timeline"].tap()
        XCTAssertTrue(element("timeline-\(key)", in: app).label.contains(due))
    }

    /// Reschedule preview lists the moved successor and the undated one it cannot move; a plan
    /// gone stale is refused with nothing applied, and a fresh preview applies.
    @MainActor
    func testReschedulePreviewAndApply() async throws {
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let tag = UUID().uuidString.prefix(6)
        let a = try await createIssue(workspace, project, "Root \(tag)", start: date(-5))
        let b = try await createIssue(workspace, project, "Next \(tag)", start: date(-1), due: date(1))
        let c = try await createIssue(workspace, project, "Undated \(tag)")
        let aID = try XCTUnwrap(a["id"] as? String), bID = try XCTUnwrap(b["id"] as? String)
        for successor in [bID, try XCTUnwrap(c["id"] as? String)] {
            let current = try await issue(workspace, aID)
            let version = try XCTUnwrap(current["version"] as? Int)
            let (_, linked) = try await server.send("POST", "workspaces/\(workspace)/issues/\(aID)/relations", ["kind": "blocks", "issueId": successor],
                                                    headers: ["If-Match": "\"\(version)\"", "Idempotency-Key": UUID().uuidString])
            XCTAssertEqual(linked, 201)
        }
        let bKey = try XCTUnwrap(b["key"] as? String), cKey = try XCTUnwrap(c["key"] as? String)

        let app = try await launch()
        open("project-START", in: app)
        showProjectTab("Issues", in: app)
        let row = app.descendants(matching: .any)["issue-\(try XCTUnwrap(a["key"] as? String))"]
        reveal(row, in: app)
        row.tap()
        element("reschedule", in: app).tap()
        let setDue = app.buttons["Set Due date"].firstMatch
        XCTAssertTrue(setDue.waitForExistence(timeout: 10), "reschedule sheet did not open")
        setDue.tap()
        app.buttons["previewReschedule"].tap()
        XCTAssertTrue(element("rescheduleChange-\(bKey)", in: app).label.contains(date(1)))
        XCTAssertTrue(element("rescheduleConflict-\(cKey)", in: app).label.contains("Missing a start or due date"))

        // Someone edits the successor after the preview: the plan is stale.
        let bNow = try await issue(workspace, bID)
        let bVersion = try XCTUnwrap(bNow["version"] as? Int)
        let (_, edited) = try await server.send("PATCH", "workspaces/\(workspace)/issues/\(bID)", ["title": "Next \(tag) edited"],
                                                headers: ["If-Match": "\"\(bVersion)\""])
        XCTAssertEqual(edited, 200)
        app.buttons["applyReschedule"].tap()
        XCTAssertTrue(element("rescheduleError", in: app).label.contains("Preview again"))
        let unchanged = try await issue(workspace, bID)
        XCTAssertEqual(unchanged["startDate"] as? String, date(-1))
        XCTAssertFalse(app.buttons["applyReschedule"].isEnabled, "a stale plan can still be applied")

        app.buttons["previewReschedule"].tap()
        XCTAssertTrue(element("rescheduleChange-\(bKey)", in: app).exists)
        app.buttons["applyReschedule"].tap()
        try await eventually { try await self.issue(workspace, bID)["startDate"] as? String == self.date(1) }
        let (movedB, movedA) = (try await issue(workspace, bID), try await issue(workspace, aID))
        let keptC = try await issue(workspace, try XCTUnwrap(c["id"] as? String))
        XCTAssertEqual(movedB["dueDate"] as? String, date(3))
        XCTAssertEqual(movedA["dueDate"] as? String, date(0))
        XCTAssertNil(keptC["startDate"])
    }

    /// A dashboard renders each widget: counts and lists, and a widget whose view is gone as forbidden.
    @MainActor
    func testDashboardRenders() async throws {
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let tag = UUID().uuidString.prefix(6)
        let made = try await createIssue(workspace, project, "Dash \(tag)")
        func view(_ name: String) async throws -> [String: Any] {
            let (view, created) = try await server.send("POST", "workspaces/\(workspace)/views", [
                "name": name, "scope": "personal", "query": ["filter": ["kind": "project", "id": project]],
            ], headers: ["Idempotency-Key": UUID().uuidString])
            XCTAssertEqual(created, 201)
            return view
        }
        let keptView = try await view("Kept \(tag)")
        let kept = try XCTUnwrap(keptView["id"] as? String)
        let gone = try await view("Gone \(tag)")
        let name = "Dashboard \(tag)"
        let (dashboard, created) = try await server.send("POST", "workspaces/\(workspace)/dashboards", ["name": name, "scope": "personal", "widgets": [
            ["kind": "view_count", "viewId": kept, "x": 0, "y": 0, "w": 6, "h": 2],
            ["kind": "view_list", "viewId": kept, "limit": 50, "x": 6, "y": 0, "w": 6, "h": 4],
            ["kind": "view_list", "viewId": try XCTUnwrap(gone["id"] as? String), "limit": 5, "x": 0, "y": 4, "w": 6, "h": 2],
        ]])
        XCTAssertEqual(created, 201, "\(dashboard)")
        let (_, deleted) = try await server.send("DELETE", "workspaces/\(workspace)/views/\(try XCTUnwrap(gone["id"] as? String))",
                                                 headers: ["If-Match": "\"\(try XCTUnwrap(gone["version"] as? Int))\""])
        XCTAssertEqual(deleted, 204)

        // The count the server computes for this person, which the app must show.
        let dashboardID = try XCTUnwrap(dashboard["id"] as? String)
        let (data, _) = try await server.send("GET", "workspaces/\(workspace)/dashboards/\(dashboardID)/data?timeZone=UTC")
        let widgets = try XCTUnwrap(data["widgets"] as? [[String: Any]])
        let total = try XCTUnwrap((widgets.first?["count"] as? [String: Any])?["total"] as? Int)
        XCTAssertGreaterThan(total, 0)

        let app = try await launch()
        open("dashboard-\(name)", in: app)
        let count = element("widgetCount", in: app)
        let shown = [count.label, count.value as? String ?? ""].joined(separator: " ")
        XCTAssertTrue(shown.split(whereSeparator: { !$0.isNumber }).contains { $0 == "\(total)" }, "count shows \(shown), expected \(total)")
        XCTAssertTrue(present("widgetIssue-\(try XCTUnwrap(made["key"] as? String))", in: app).exists)
        XCTAssertTrue(present("widgetForbidden", in: app).exists)
    }

    /// Scrolls down until the element is in the accessibility tree, without asking whether it
    /// is hittable: for a list row left partly off screen that question fails ("Activation point
    /// invalid"), and these checks only need the row to be shown.
    @MainActor
    private func present(_ id: String, in app: XCUIApplication) -> XCUIElement {
        let element = app.descendants(matching: .any)[id].firstMatch
        for _ in 0..<12 where !element.waitForExistence(timeout: 1) { app.swipeUp() }
        XCTAssertTrue(element.waitForExistence(timeout: 15), "\(id) not shown")
        return element
    }

    /// Signing in never asks for notification permission, and without APNs on the server the
    /// push settings are hidden.
    @MainActor
    func testNoPermissionPromptAndNoPushSettingsWithoutAPNs() async throws {
        let app = try await launch()
        XCTAssertTrue(app.buttons["myWorkSection"].waitForExistence(timeout: 20), "workspace did not open")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssertFalse(springboard.alerts.firstMatch.waitForExistence(timeout: 3), "a permission prompt appeared without a user action")
        app.buttons["accounts"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Starter"].firstMatch.waitForExistence(timeout: 10), "account screen did not open")
        // The notification levels section pushes the push settings and Sign out below the fold.
        let signOut = app.buttons["Sign out on this device"]
        reveal(signOut, in: app)
        XCTAssertTrue(signOut.exists, "account screen did not scroll to Sign out")
        XCTAssertFalse(app.buttons["enablePush"].exists, "push settings shown although the server has no APNs credentials")
        XCTAssertFalse(springboard.alerts.firstMatch.exists)
    }

    /// A notification by someone else, for the push tests.
    @MainActor
    private func notification() async throws -> (workspace: String, id: String, key: String) {
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let (me, _) = try await server.send("GET", "me")
        let myID = try XCTUnwrap(me["id"] as? String)
        let email = "pusher-\(UUID().uuidString.prefix(6).lowercased())@example.test"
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
        let (issue, created) = try await other.send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": "Push \(UUID().uuidString.prefix(6))",
                                                                                   "assigneeIds": [myID]], headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(created, 201)
        let key = try XCTUnwrap(issue["key"] as? String)
        let (page, _) = try await server.send("GET", "workspaces/\(workspace)/notifications?unread=true")
        let id = try XCTUnwrap((page["items"] as? [[String: Any]])?.first { $0["issueKey"] as? String == key }?["id"] as? String)
        return (workspace, id, key)
    }

    private func payload(instance: String, workspace: String, notification: String) throws -> String {
        let body: [String: Any] = [
            "aps": ["alert": ["title-loc-key": "SCHOTY_NOTIFICATION_ASSIGNED"], "badge": 1, "thread-id": workspace],
            "schoty": ["instance": instance, "workspace": workspace, "notification": notification],
        ]
        return String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
    }

    @MainActor private func unread(_ workspace: String, _ id: String) async throws -> Bool {
        let (page, _) = try await server.send("GET", "workspaces/\(workspace)/notifications?unread=true")
        return ((page["items"] as? [[String: Any]]) ?? []).contains { $0["id"] as? String == id }
    }

    /// A push for this server opens its issue once the app has fetched the notification.
    @MainActor
    func testTappedPushOpensItsIssue() async throws {
        let n = try await notification()
        let (info, _) = try await server.send("GET", "instance")
        let instance = try XCTUnwrap(info["instanceId"] as? String)
        let app = try await launch(push: try payload(instance: instance, workspace: n.workspace, notification: n.id))
        XCTAssertTrue(app.navigationBars[n.key].waitForExistence(timeout: 30), "the pushed issue did not open")
        try await eventually { try await !self.unread(n.workspace, n.id) }
    }

    /// A push naming an installation no saved profile belongs to is ignored without any request.
    @MainActor
    func testPushForUnknownInstanceIsIgnored() async throws {
        let n = try await notification()
        let app = try await launch(push: try payload(instance: UUID().uuidString.lowercased(), workspace: n.workspace, notification: n.id))
        XCTAssertTrue(app.buttons["myWorkSection"].waitForExistence(timeout: 20), "workspace did not open")
        XCTAssertFalse(app.navigationBars[n.key].waitForExistence(timeout: 5), "an unknown instance's push opened an issue")
        let stillUnread = try await unread(n.workspace, n.id)
        XCTAssertTrue(stillUnread, "the notification was fetched for an unknown instance")
    }
}
