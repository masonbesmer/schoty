import XCTest

/// Accessibility audits of the main screens (docs/18-v0.6.md V6-6). Sign-in needs no server;
/// the others run against a disposable server (`make test-ios-product`).
final class AccessibilityUITests: XCTestCase {
    private var server: Server?
    /// What a test created, removed afterwards so later suites see the sidebar and lists they expect.
    private var created: [String] = []

    override func setUp() { continueAfterFailure = true }

    override func tearDown() async throws {
        guard let server else { return }
        defer { server.close() }
        for path in created.reversed() {
            let (body, _) = try await server.send("GET", path)
            let version = try XCTUnwrap(body["version"] as? Int, "\(path): \(body)")
            let (_, status) = try await server.send("DELETE", path, headers: ["If-Match": "\"\(version)\"", "Idempotency-Key": UUID().uuidString])
            XCTAssertTrue([200, 204].contains(status), "\(path) not removed: \(status)")
        }
    }

    /// Runs every audit type on what is on screen. Each issue fails the test unless it is one of
    /// the narrow exclusions below, which are listed with their reasons in docs/STATUS.md.
    @MainActor
    private func audit(_ app: XCUIApplication, _ screen: String) throws {
        // System chrome over the app: navigation bars (glass over scrolled content) and the
        // status bar items, which on the iPhone Duo sit in a pill over the content.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let statusItems = springboard.statusBars.descendants(matching: .any).allElementsBoundByIndex
            .map(\.frame).filter { $0.width > 0 && $0.width < 100 }
        let chrome = app.navigationBars.allElementsBoundByIndex.map(\.frame)
            + statusItems.map { $0.insetBy(dx: -12, dy: -12) }
        try app.performAccessibilityAudit(for: .all) { issue in
            guard let reason = Self.exclusion(issue, chrome: chrome) else { return false }
            XCTContext.runActivity(named: "Excluded on \(screen): \(issue.compactDescription) (\(reason))") { _ in }
            return true
        }
    }

    /// The reason an issue is not the app's to fix, or nil. Keep in step with docs/STATUS.md (V6-6).
    @MainActor
    private static func exclusion(_ issue: XCUIAccessibilityAuditIssue, chrome: [CGRect]) -> String? {
        // Only on scrolled screens (issue detail scrolled to its plugin link): a section header
        // cut off by the scroll edge has no element the audit can resolve.
        guard let element = issue.element else {
            return [.dynamicType, .textClipped].contains(issue.auditType) ? "no element: cut off at the scroll edge" : nil
        }
        // WCAG 1.4.3 exempts inactive controls; the system dims a disabled button.
        if issue.auditType == .contrast && !element.isEnabled { return "disabled control" }
        // Navigation bar titles and bar buttons are UIKit's: they show the Large Content Viewer
        // instead of growing with Dynamic Type. For contrast the audit samples the system glass
        // (bars, status bar) as the background of the text under or inside it.
        if [.dynamicType, .textClipped].contains(issue.auditType), chrome.contains(where: { $0.contains(element.frame) }) {
            return "system bar"
        }
        if issue.auditType == .contrast, chrome.contains(where: { $0.intersects(element.frame) }) { return "under system glass" }
        // The app uses text styles only; testTextGrowsWithDynamicType checks that rows grow. The audit's
        // in-place size change reports lazily re-rendered list rows as "partially unsupported".
        if issue.auditType == .dynamicType && issue.compactDescription == "Dynamic Type font sizes are partially unsupported" {
            return "partially unsupported in a re-rendered row"
        }
        // A single-line text field scrolls its text sideways and its row grows with Dynamic Type.
        if issue.auditType == .textClipped && element.elementType == .textField { return "single-line text field" }
        return nil
    }

    @MainActor
    private func product() async throws -> Server {
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run make test-ios-product to start a disposable Schoty instance.")
        let server = try await Server(address)
        self.server = server
        return server
    }

    /// Signs the app in; data the sidebar lists must exist before this.
    @MainActor
    private func signedIn(_ server: Server, arguments: [String] = []) async throws -> XCUIApplication {
        let (code, verifier) = try await server.authorizationCode()
        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ]
        app.launchArguments = arguments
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

    /// Waits for content without scrolling: the audit runs on the screen as it opens, since
    /// content scrolled under the bars' edge effect is measured against the blur.
    @MainActor
    private func ready(_ prefixes: String..., in app: XCUIApplication) {
        let predicates = prefixes.map { NSPredicate(format: "identifier BEGINSWITH %@", $0) }
        let element = app.descendants(matching: .any).matching(NSCompoundPredicate(orPredicateWithSubpredicates: predicates)).firstMatch
        XCTAssertTrue(element.waitForExistence(timeout: 15), "none of \(prefixes) shown")
    }

    @MainActor
    private func createIssue(_ server: Server, _ org: String, _ project: String, _ title: String,
                             start: String? = nil, due: String? = nil) async throws -> String {
        var fields: [String: Any] = ["projectId": project, "title": title]
        fields["startDate"] = start
        fields["dueDate"] = due
        let (issue, status) = try await server.send("POST", "orgs/\(org)/issues", fields, headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(status, 201, "\(issue)")
        created.append("orgs/\(org)/issues/\(try XCTUnwrap(issue["id"] as? String))")
        return try XCTUnwrap(issue["key"] as? String)
    }

    @MainActor
    func testSignIn() throws {
        let app = XCUIApplication()
        app.launchEnvironment = ["SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())"]
        app.launch()
        XCTAssertTrue(app.textFields["serverAddress"].waitForExistence(timeout: 10))
        try audit(app, "sign-in")
    }

    @MainActor
    func testSidebar() async throws {
        let app = try await signedIn(try await product())
        // Dashboards load after the projects and can push them below the fold.
        ready("project-", "dashboard-", in: app)
        try audit(app, "sidebar")
    }

    @MainActor
    func testListAndIssueDetail() async throws {
        let server = try await product()
        let org = try await server.organization()
        let project = try await server.project(org, key: "START")
        let key = try await createIssue(server, org, project, "Audited \(UUID().uuidString.prefix(6))")
        let app = try await signedIn(server)
        open("project-START", in: app)
        ready("issue-", in: app)
        try audit(app, "list")
        open("issue-\(key)", in: app)
        XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 15), "issue did not open")
        ready("saveIssue", in: app)
        try audit(app, "issue detail")
    }

    /// An installed plugin's link on issue detail: the URL the server built from IDs, opened in
    /// the system browser; the detail with the link is audited too.
    @MainActor
    func testIssueDetailWithPluginLink() async throws {
        let server = try await product()
        let org = try await server.organization()
        let project = try await server.project(org, key: "START")
        let origin = "https://links.example.test"
        let manifest: [String: Any] = [
            "manifestVersion": 1, "id": "dev.schoty.iostest", "name": "Links test", "publisher": "Schoty tests", "version": "1.0.0",
            "description": "Adds a link to issue detail.", "apiVersion": 1, "endpoint": "\(origin)/webhook",
            "scopes": ["issues:read"], "events": ["plugin.ping"], "configSchema": ["type": "object", "properties": [:]],
            "links": [["label": "Open in Links test", "url": "\(origin)/orgs/{org}/projects/{project}/issues/{issue}"]],
        ]
        // Owner session signed in moments ago: recent authentication for the install.
        let (installed, status) = try await server.send("POST", "orgs/\(org)/plugins", [
            "manifest": manifest, "scopes": ["issues:read"], "events": ["plugin.ping"], "projects": [project], "grant": "viewer",
        ])
        XCTAssertEqual(status, 201, "\(installed)")
        let install = try XCTUnwrap((installed["install"] as? [String: Any])?["id"] as? String)
        created.append("orgs/\(org)/plugins/\(install)")
        let key = try await createIssue(server, org, project, "Linked \(UUID().uuidString.prefix(6))")
        let (issue, _) = try await server.send("GET", "orgs/\(org)/issues/by-key/\(key)")
        let issueID = try XCTUnwrap(issue["id"] as? String)

        let app = try await signedIn(server)
        open("project-START", in: app)
        open("issue-\(key)", in: app)
        XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 15), "issue did not open")
        let link = app.buttons["pluginLink-0"]
        reveal(link, in: app)
        XCTAssertTrue(link.waitForExistence(timeout: 15), "plugin link not shown")
        XCTAssertTrue(link.label.contains("Open in Links test"), link.label)
        XCTAssertEqual(link.value as? String, "\(origin)/orgs/\(org)/projects/\(project)/issues/\(issueID)")
        try audit(app, "issue detail with plugin link")

        link.tap()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15), "the link did not open in the browser")
        app.activate()
    }

    @MainActor
    func testBoard() async throws {
        let server = try await product()
        let org = try await server.organization()
        let project = try await server.project(org, key: "START")
        let board = "Audit board \(UUID().uuidString.prefix(6))"
        _ = try await server.createBoard(org, project: project, name: board)
        let (views, _) = try await server.send("GET", "orgs/\(org)/views")
        let boardID = try XCTUnwrap((views["items"] as? [[String: Any]])?.first { $0["name"] as? String == board }?["id"] as? String)
        created.append("orgs/\(org)/views/\(boardID)")
        _ = try await createIssue(server, org, project, "On board \(UUID().uuidString.prefix(6))")
        let app = try await signedIn(server)
        open("board-\(board)", in: app)
        ready("move-", in: app)
        try audit(app, "board")
    }

    @MainActor
    func testSchedule() async throws {
        let server = try await product()
        let org = try await server.organization()
        let project = try await server.project(org, key: "START")
        let day = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
        let first = Calendar.current.dateInterval(of: .month, for: .now)!.start
        _ = try await createIssue(server, org, project, "Scheduled \(UUID().uuidString.prefix(6))",
                                        start: first.formatted(day), due: Calendar.current.date(byAdding: .day, value: 20, to: first)!.formatted(day))
        let app = try await signedIn(server)
        open("scheduleSection", in: app)
        ready("agenda-", in: app)
        try audit(app, "schedule agenda")
        let layout = app.segmentedControls["scheduleLayout"]
        for _ in 0..<8 where !(layout.exists && layout.isHittable) { app.swipeDown() }
        layout.buttons["Timeline"].tap()
        ready("timeline-", in: app)
        try audit(app, "schedule timeline")
    }

    @MainActor
    func testDashboard() async throws {
        let server = try await product()
        let org = try await server.organization()
        let project = try await server.project(org, key: "START")
        let tag = UUID().uuidString.prefix(6)
        _ = try await createIssue(server, org, project, "Dash \(tag)")
        let (view, made) = try await server.send("POST", "orgs/\(org)/views", [
            "name": "Audit view \(tag)", "scope": "personal", "query": ["filter": ["kind": "project", "id": project]],
        ], headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(made, 201)
        let viewID = try XCTUnwrap(view["id"] as? String)
        created.append("orgs/\(org)/views/\(viewID)")
        let name = "Audit dashboard \(tag)"
        let (dashboard, status) = try await server.send("POST", "orgs/\(org)/dashboards", ["name": name, "scope": "personal", "widgets": [
            ["kind": "view_count", "viewId": viewID, "x": 0, "y": 0, "w": 6, "h": 2],
            ["kind": "view_list", "viewId": viewID, "limit": 50, "x": 6, "y": 0, "w": 6, "h": 4],
        ]])
        XCTAssertEqual(status, 201)
        created.append("orgs/\(org)/dashboards/\(try XCTUnwrap(dashboard["id"] as? String))")
        let app = try await signedIn(server)
        open("dashboard-\(name)", in: app)
        ready("widgetIssue-", in: app)
        try audit(app, "dashboard")
    }

    /// Text grows with Dynamic Type: the rows the audit reports as "partially unsupported" are
    /// taller at the largest accessibility size.
    @MainActor
    func testTextGrowsWithDynamicType() async throws {
        let server = try await product()
        func heights(_ arguments: [String]) async throws -> [CGFloat] {
            let app = try await signedIn(server, arguments: arguments)
            let myWork = app.buttons["myWorkSection"].frame.height
            let project = app.buttons["project-START"]
            reveal(project, in: app)
            let rows = [myWork, app.buttons["project-START"].frame.height]
            app.buttons["accounts"].firstMatch.tap()
            let starter = app.staticTexts["Starter"].firstMatch
            reveal(starter, in: app)
            XCTAssertTrue(starter.waitForExistence(timeout: 10), "account screen did not list the project")
            let all = rows + [starter.frame.height]
            app.terminate()
            return all
        }
        let regular = try await heights([])
        let largest = try await heights(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        for (small, large) in zip(regular, largest) {
            XCTAssertGreaterThan(large, small * 1.5, "row did not grow: \(regular) → \(largest)")
        }
    }

    @MainActor
    func testAccountSettings() async throws {
        let app = try await signedIn(try await product())
        app.buttons["accounts"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Sign out on this device"].waitForExistence(timeout: 10), "account screen did not open")
        try audit(app, "account")
    }
}
