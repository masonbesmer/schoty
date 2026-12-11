import XCTest

/// Accessibility audits of the main screens (docs/18-v0.6.md V6-6). Sign-in needs no server;
/// the others run against a disposable server (`task test-ios-product`).
final class AccessibilityUITests: XCTestCase {
    private var server: Server?
    /// What a test created, removed afterwards so later suites see the sidebar and lists they expect.
    private var created: [String] = []
    /// The account's accent was changed; tearDown sets the default again.
    private var accentChanged = false

    override func setUp() { continueAfterFailure = true }

    override func tearDown() async throws {
        guard let server else { return }
        defer { server.close() }
        if accentChanged {
            let (_, status) = try await server.send("PATCH", "me/preferences", ["accent": "blue"])
            XCTAssertEqual(status, 200, "accent not reset")
        }
        // Plugins first: an installed plugin would add its links to every later issue detail.
        // One failed removal does not keep the others.
        let plugins = created.filter { $0.contains("/plugins/") }
        for path in plugins + created.reversed().filter({ !plugins.contains($0) }) {
            do {
                let (body, _) = try await server.send("GET", path)
                let version = try XCTUnwrap(body["version"] as? Int, "\(path): \(body)")
                let (_, status) = try await server.send("DELETE", path, headers: ["If-Match": "\"\(version)\"", "Idempotency-Key": UUID().uuidString])
                XCTAssertTrue([200, 204].contains(status), "\(path) not removed: \(status)")
            } catch {
                XCTFail("\(path) not removed: \(error)")
            }
        }
    }

    /// Elements the audit reported as Dynamic Type "partially unsupported" (exclusion 5), per
    /// screen; testTextGrowsWithDynamicType measures that they grow.
    typealias Match = @MainActor (XCUIElement) -> Bool
    private static let text: Match = { $0.elementType == .staticText }
    /// Status transitions and the approvals rows below them (V7-7).
    /// The audit does not always report the identifier of these rows, so they are matched by label too.
    private static let transition: Match = {
        $0.identifier.hasPrefix("transition-") || ["approveIssue", "noApprovals"].contains($0.identifier)
            || ["Approve this status", "No one has approved this status yet."].contains($0.label)
    }
    /// Issue detail scrolled to its plugin link: also rows below the transitions, and the link.
    private static let scrolledDetail: Match = {
        transition($0) || ["addPhoto", "noComments"].contains($0.identifier) || $0.identifier.hasPrefix("pluginLink-")
            || $0.label.hasPrefix("Open in Links test")
            // The link row's plugin name (footnote), reported on its own since V7-7 moved the row lower.
            || ($0.elementType == .staticText && $0.label == "Links test")
    }
    /// Issue detail scrolled to its approvals: the Description section header below them sits at
    /// the scroll edge, where the audit reports it as an element or, at other offsets, without one
    /// (exclusion 6). testTextGrowsWithDynamicType checks that the header grows.
    private static let atApprovals: Match = {
        scrolledDetail($0) || ($0.elementType == .staticText && $0.identifier.isEmpty && $0.label == "Description")
    }

    /// Issue detail scrolled to its references (V8-5): the rows of the sections there.
    private static let atReferences: Match = {
        scrolledDetail($0) || $0.identifier.hasPrefix("reference") || $0.identifier.hasPrefix("child-")
            || ["addChild", "reschedule"].contains($0.identifier) || $0.label == "Reschedule with dependent issues…"
    }

    /// The epic page's Show on the board row (V20-5); testTextGrowsWithDynamicType checks that it grows.
    private static let epicPage: Match = { $0.identifier == "showEpicOnBoard" }

    /// Runs every audit type on what is on screen. Each issue fails the test unless it is one of
    /// the narrow exclusions below, which are listed with their reasons in docs/STATUS.md.
    /// `partiallyUnsupported` and `elementless` enable exclusions 5 and 6 for the screens where
    /// they were seen.
    @MainActor
    private func audit(_ app: XCUIApplication, _ screen: String, partiallyUnsupported: @escaping Match = { _ in false },
                       elementless: Bool = false, scrollEdge: Bool = false) throws {
        // System chrome over the app: navigation bars (glass over scrolled content) and the
        // status bar items, which on the iPhone Duo sit in a pill over the content.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let statusItems = springboard.statusBars.descendants(matching: .any).allElementsBoundByIndex
            .map(\.frame).filter { $0.width > 0 && $0.width < 100 }
        // On the outer display the back button floats in its own glass beside the content, below the bar.
        let chrome = app.navigationBars.allElementsBoundByIndex.map(\.frame)
            + statusItems.map { $0.insetBy(dx: -12, dy: -12) }
            + app.buttons.matching(identifier: "BackButton").allElementsBoundByIndex.map(\.frame)
        let window = app.windows.firstMatch.frame
        let top = app.navigationBars.allElementsBoundByIndex.map(\.frame.maxY).max() ?? window.minY
        let visible = CGRect(x: window.minX, y: top, width: window.width, height: window.maxY - top)
        let handler: (XCUIAccessibilityAuditIssue) -> Bool = { issue in
            guard let reason = Self.exclusion(issue, chrome: chrome, visible: scrollEdge ? visible : nil, partiallyUnsupported: partiallyUnsupported,
                                              elementless: elementless) else {
                let element = issue.element.map { "\($0.elementType.rawValue) '\($0.identifier)' '\($0.label)'" } ?? "no element"
                XCTContext.runActivity(named: "Not excluded on \(screen): \(issue.compactDescription) on \(element)") { _ in }
                return false
            }
            XCTContext.runActivity(named: "Excluded on \(screen): \(issue.compactDescription) (\(reason))") { _ in }
            return true
        }
        // Contrast first, on the screen as it stands: the Dynamic Type audit changes the size in
        // place, and on a scrolled form contrast measured after it reported text with 6:1 contrast
        // (secondary text and headers) as failing.
        try app.performAccessibilityAudit(for: .contrast, handler)
        try app.performAccessibilityAudit(for: XCUIAccessibilityAuditType.all.subtracting(.contrast), handler)
    }

    /// The reason an issue is not the app's to fix, or nil. Keep in step with docs/STATUS.md (V6-6).
    @MainActor
    private static func exclusion(_ issue: XCUIAccessibilityAuditIssue, chrome: [CGRect], visible: CGRect?, partiallyUnsupported: Match,
                                  elementless: Bool) -> String? {
        // Only issue detail scrolled to its plugin link: a section header cut off by the scroll
        // edge has no element the audit can resolve.
        guard let element = issue.element else {
            return elementless && [.dynamicType, .textClipped].contains(issue.auditType) ? "no element: cut off at the scroll edge" : nil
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
        // Only the screens that opt in (`scrollEdge`, V8-5): text not wholly between the navigation bar
        // and the bottom of the window is cut off by the scroll edge, not by the app, and dimmed by its
        // edge effect, so its contrast is the system's.
        if let visible, [.dynamicType, .textClipped, .contrast].contains(issue.auditType), !visible.contains(element.frame) {
            return "outside the visible area at the scroll edge"
        }
        // The app uses text styles only; testTextGrowsWithDynamicType checks that rows grow. The audit's
        // in-place size change reports lazily re-rendered list rows as "partially unsupported".
        if issue.auditType == .dynamicType && issue.compactDescription == "Dynamic Type font sizes are partially unsupported",
           partiallyUnsupported(element) {
            return "partially unsupported in a re-rendered row"
        }
        // A single-line text field scrolls its text sideways and its row grows with Dynamic Type.
        if issue.auditType == .textClipped, element.elementType == .textField, ["serverAddress", "quickAdd"].contains(element.identifier) {
            return "single-line text field"
        }
        return nil
    }

    @MainActor
    private func product() async throws -> Server {
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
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
    private func createIssue(_ server: Server, _ workspace: String, _ project: String, _ title: String,
                             start: String? = nil, due: String? = nil) async throws -> String {
        var fields: [String: Any] = ["projectId": project, "title": title]
        fields["startDate"] = start
        fields["dueDate"] = due
        let (issue, status) = try await server.send("POST", "workspaces/\(workspace)/issues", fields, headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(status, 201, "\(issue)")
        created.append("workspaces/\(workspace)/issues/\(try XCTUnwrap(issue["id"] as? String))")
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
        try audit(app, "sidebar", partiallyUnsupported: Self.text)
    }

    @MainActor
    func testListAndIssueDetail() async throws {
        let server = try await product()
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let key = try await createIssue(server, workspace, project, "Audited \(UUID().uuidString.prefix(6))")
        let app = try await signedIn(server)
        open("project-START", in: app)
        showProjectTab("Issues", in: app)
        ready("issue-", in: app)
        try audit(app, "list")
        open("issue-\(key)", in: app)
        XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 15), "issue did not open")
        ready("saveIssue", in: app)
        try audit(app, "issue detail", partiallyUnsupported: Self.transition)
    }

    /// An installed plugin's link on issue detail: the URL the server built from IDs, opened in
    /// the system browser; the detail with the link is audited too.
    @MainActor
    func testIssueDetailWithPluginLink() async throws {
        let server = try await product()
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let origin = try await installLinksPlugin(server, workspace, project)
        let key = try await createIssue(server, workspace, project, "Linked \(UUID().uuidString.prefix(6))")
        let (issue, _) = try await server.send("GET", "workspaces/\(workspace)/issues/by-key/\(key)")
        let issueID = try XCTUnwrap(issue["id"] as? String)

        let app = try await signedIn(server)
        open("project-START", in: app)
        showProjectTab("Issues", in: app)
        open("issue-\(key)", in: app)
        XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 15), "issue did not open")
        let link = app.buttons["pluginLink-0"]
        reveal(link, in: app)
        XCTAssertTrue(link.waitForExistence(timeout: 15), "plugin link not shown")
        XCTAssertTrue(link.label.contains("Open in Links test"), link.label)
        XCTAssertEqual(link.value as? String, "\(origin)/workspaces/\(workspace)/projects/\(project)/issues/\(issueID)")
        try audit(app, "issue detail with plugin link", partiallyUnsupported: Self.scrolledDetail, elementless: true)

        link.tap()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15), "the link did not open in the browser")
        app.activate()
    }

    /// Installs a plugin with one issue link (START only); tearDown uninstalls it. Returns its origin.
    @MainActor
    private func installLinksPlugin(_ server: Server, _ workspace: String, _ project: String) async throws -> String {
        let origin = "https://links.example.test"
        let manifest: [String: Any] = [
            "manifestVersion": 1, "id": "dev.schoty.iostest", "name": "Links test", "publisher": "Schoty tests", "version": "1.0.0",
            "description": "Adds a link to issue detail.", "apiVersion": 2, "endpoint": "\(origin)/webhook",
            "scopes": ["issues:read"], "events": ["plugin.ping"], "configSchema": ["type": "object", "properties": [:]],
            "links": [["label": "Open in Links test", "url": "\(origin)/workspaces/{workspace}/projects/{project}/issues/{issue}"]],
        ]
        // Owner session signed in moments ago: recent authentication for the install.
        let (installed, status) = try await server.send("POST", "workspaces/\(workspace)/plugins", [
            "manifest": manifest, "scopes": ["issues:read"], "events": ["plugin.ping"], "projects": [project], "grant": "viewer",
        ])
        XCTAssertEqual(status, 201, "\(installed)")
        let install = try XCTUnwrap((installed["install"] as? [String: Any])?["id"] as? String)
        created.append("workspaces/\(workspace)/plugins/\(install)")
        return origin
    }

    @MainActor
    func testBoard() async throws {
        let server = try await product()
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let board = "Audit board \(UUID().uuidString.prefix(6))"
        _ = try await server.createBoard(workspace, project: project, name: board)
        let (views, _) = try await server.send("GET", "workspaces/\(workspace)/views")
        let boardID = try XCTUnwrap((views["items"] as? [[String: Any]])?.first { $0["name"] as? String == board }?["id"] as? String)
        created.append("workspaces/\(workspace)/views/\(boardID)")
        _ = try await createIssue(server, workspace, project, "On board \(UUID().uuidString.prefix(6))")
        let app = try await signedIn(server)
        open("board-\(board)", in: app)
        ready("move-", in: app)
        try audit(app, "board", partiallyUnsupported: Self.text)
    }

    /// V8-5: a board on an uploaded image, its column headers on the scrim (ADR 0061), and issue
    /// detail scrolled to the reference chips and "Referenced by", in light and dark mode.
    @MainActor
    func testBoardImageAndReferences() async throws {
        let server = try await product()
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let tag = UUID().uuidString.prefix(6)
        let targetKey = try await createIssue(server, workspace, project, "Reference target \(tag)")
        let (target, _) = try await server.send("GET", "workspaces/\(workspace)/issues/by-key/\(targetKey)")
        let (source, made) = try await server.send("POST", "workspaces/\(workspace)/issues", [
            "projectId": project, "title": "References \(tag)", "description": Server.document(checked: [true, false], references: [target]),
        ], headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(made, 201, "\(source)")
        created.append("workspaces/\(workspace)/issues/\(try XCTUnwrap(source["id"] as? String))")
        let board = "Image board \(tag)"
        _ = try await server.createBoard(workspace, project: project, name: board)
        let (views, _) = try await server.send("GET", "workspaces/\(workspace)/views")
        let boardID = try XCTUnwrap((views["items"] as? [[String: Any]])?.first { $0["name"] as? String == board }?["id"] as? String)
        created.append("workspaces/\(workspace)/views/\(boardID)")
        try await server.uploadBackground(workspace, view: board, png: Server.magentaPNG())
        for dark in [false, true] {
            XCUIDevice.shared.appearance = dark ? .dark : .light
            defer { XCUIDevice.shared.appearance = .light }
            let mode = dark ? "dark" : "light"
            let app = try await signedIn(server)
            open("board-\(board)", in: app)
            ready("move-", in: app)
            // Elementless: earlier suites leave many START cards, some cut off at the bottom edge.
            try audit(app, "\(mode) board with image", scrollEdge: true)
            backToRoot(app)
            open("project-START", in: app)
            showProjectTab("Issues", in: app)
            open("issue-\(targetKey)", in: app)
            XCTAssertTrue(app.navigationBars[targetKey].waitForExistence(timeout: 15), "issue did not open")
            // The section first: dragging for an entry that is still loading scrolls past it to the
            // bottom of the form, where the audit no longer sees the references.
            reveal(app.staticTexts["Referenced by"].firstMatch, in: app)
            let backlink = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'referencedBy-'")).firstMatch
            reveal(backlink, in: app)
            XCTAssertTrue(backlink.waitForExistence(timeout: 15), "referenced-by entry not shown")
            // Off the bottom scroll edge, whose edge effect dims the text there.
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)))
            try await Task.sleep(for: .seconds(1))
            // The audit sometimes reports the texts inside a reference row instead of the row; they are
            // matched by the row's combined label.
            let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'reference'")).allElementsBoundByIndex.map(\.label)
            let inRow: Match = { element in
                element.elementType == .staticText && !element.label.isEmpty && rows.contains { $0.contains(element.label) }
            }
            try audit(app, "\(mode) issue detail at references", partiallyUnsupported: { Self.atReferences($0) || inRow($0) },
                      elementless: true, scrollEdge: true)
            app.terminate()
        }
    }

    /// V20-5: a project's Board, Backlog and Epics pages and an epic's page (ADR 0083), in light and dark mode.
    @MainActor
    func testProjectViews() async throws {
        let server = try await product()
        let workspace = try await server.workspace()
        let project = try await server.makeProject(workspace, name: "Audit views", test: self)
        let epic = try await server.createIssue(workspace, project: project.id, title: "Audited epic", extra: ["type": "epic"])
        let epicID = try XCTUnwrap(epic["id"] as? String)
        _ = try await server.createIssue(workspace, project: project.id, title: "Planned child", extra: ["parentId": epicID])
        var done = try await server.createIssue(workspace, project: project.id, title: "Finished child", extra: ["parentId": epicID])
        for transition in Server.defaultTransitionsToDone { done = try await server.transition(workspace, done, transition) }
        let planned = try await server.createIssue(workspace, project: project.id, title: "On the board")
        _ = try await server.transition(workspace, planned, Server.defaultTransitionsToDone[0])
        for dark in [false, true] {
            XCUIDevice.shared.appearance = dark ? .dark : .light
            defer { XCUIDevice.shared.appearance = .light }
            let mode = dark ? "dark" : "light"
            let app = try await signedIn(server)
            open("project-\(project.key)", in: app)
            ready("card-", in: app)
            try audit(app, "\(mode) project board")
            showProjectTab("Backlog", in: app)
            ready("backlog-", in: app)
            try audit(app, "\(mode) backlog")
            showProjectTab("Epics", in: app)
            ready("epic-", in: app)
            try audit(app, "\(mode) epics")
            open("epic-\(try XCTUnwrap(epic["key"] as? String))", in: app)
            ready("epicChild-", in: app)
            try audit(app, "\(mode) epic page", partiallyUnsupported: Self.epicPage)
            app.terminate()
        }
    }

    @MainActor
    func testSchedule() async throws {
        let server = try await product()
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let day = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
        let first = Calendar.current.dateInterval(of: .month, for: .now)!.start
        _ = try await createIssue(server, workspace, project, "Scheduled \(UUID().uuidString.prefix(6))",
                                        start: first.formatted(day), due: Calendar.current.date(byAdding: .day, value: 20, to: first)!.formatted(day))
        let app = try await signedIn(server)
        open("scheduleSection", in: app)
        ready("agenda-", in: app)
        try audit(app, "schedule agenda", partiallyUnsupported: Self.text)
        let layout = app.segmentedControls["scheduleLayout"]
        for _ in 0..<8 where !(layout.exists && layout.isHittable) { app.swipeDown() }
        layout.buttons["Timeline"].tap()
        ready("timeline-", in: app)
        try audit(app, "schedule timeline")
    }

    @MainActor
    func testDashboard() async throws {
        let server = try await product()
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let tag = UUID().uuidString.prefix(6)
        _ = try await createIssue(server, workspace, project, "Dash \(tag)")
        let (view, made) = try await server.send("POST", "workspaces/\(workspace)/views", [
            "name": "Audit view \(tag)", "scope": "personal", "query": ["filter": ["kind": "project", "id": project]],
        ], headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(made, 201)
        let viewID = try XCTUnwrap(view["id"] as? String)
        created.append("workspaces/\(workspace)/views/\(viewID)")
        let name = "Audit dashboard \(tag)"
        let (dashboard, status) = try await server.send("POST", "workspaces/\(workspace)/dashboards", ["name": name, "scope": "personal", "widgets": [
            ["kind": "view_count", "viewId": viewID, "x": 0, "y": 0, "w": 6, "h": 2],
            ["kind": "view_list", "viewId": viewID, "limit": 50, "x": 6, "y": 0, "w": 6, "h": 4],
        ]])
        XCTAssertEqual(status, 201)
        created.append("workspaces/\(workspace)/dashboards/\(try XCTUnwrap(dashboard["id"] as? String))")
        let app = try await signedIn(server)
        open("dashboard-\(name)", in: app)
        ready("widgetIssue-", in: app)
        try audit(app, "dashboard")
    }

    /// Text grows with Dynamic Type: the elements the audit reports as "partially unsupported"
    /// (sidebar and account rows, an agenda day and row, a status transition, the epic page's Show on the board, Add photo, the
    /// empty comments text) are taller at the
    /// largest accessibility size.
    @MainActor
    func testTextGrowsWithDynamicType() async throws {
        let server = try await product()
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let day = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
        let first = Calendar.current.dateInterval(of: .month, for: .now)!.start
        _ = try await installLinksPlugin(server, workspace, project)
        let key = try await createIssue(server, workspace, project, "Grows \(UUID().uuidString.prefix(6))",
                                        start: first.formatted(day), due: Calendar.current.date(byAdding: .day, value: 20, to: first)!.formatted(day))
        let views = try await server.makeProject(workspace, name: "Grows", test: self)
        let epic = try await server.createIssue(workspace, project: views.id, title: "Growing epic", extra: ["type": "epic"])
        let epicKey = try XCTUnwrap(epic["key"] as? String)
        func height(_ element: XCUIElement, _ app: XCUIApplication) -> CGFloat {
            reveal(element, in: app)
            XCTAssertTrue(element.waitForExistence(timeout: 15), "\(element) not shown")
            return element.frame.height
        }
        let screens: [(String, @MainActor (XCUIApplication) -> [CGFloat])] = [
            ("sidebar and account", { app in
                let rows = [height(app.buttons["myWorkSection"], app), height(app.buttons["project-START"], app)]
                app.buttons["accounts"].firstMatch.tap()
                return rows + [height(app.staticTexts["Starter"].firstMatch, app)]
            }),
            ("agenda", { app in
                self.open("scheduleSection", in: app)
                return [height(app.staticTexts[first.formatted(date: .complete, time: .omitted)].firstMatch, app),
                        height(app.descendants(matching: .any)["agenda-\(key)-start"].firstMatch, app)]
            }),
            ("epic page", { app in
                self.open("project-\(views.key)", in: app)
                self.showProjectTab("Epics", in: app)
                self.open("epic-\(epicKey)", in: app)
                return [height(app.buttons["showEpicOnBoard"], app)]
            }),
            ("issue detail", { app in
                self.open("project-START", in: app)
                self.showProjectTab("Issues", in: app)
                self.open("issue-\(key)", in: app)
                return [height(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'transition-'")).firstMatch, app),
                        height(app.staticTexts["noApprovals"], app), height(app.buttons["approveIssue"], app),
                        height(app.staticTexts["Description"].firstMatch, app),
                        height(app.buttons["addPhoto"], app), height(app.buttons["pluginLink-0"], app),
                        height(app.staticTexts["noComments"], app)]
            }),
        ]
        for (name, measure) in screens {
            func heights(_ arguments: [String]) async throws -> [CGFloat] {
                let app = try await signedIn(server, arguments: arguments)
                let all = measure(app)
                app.terminate()
                return all
            }
            let regular = try await heights([])
            let largest = try await heights(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
            for (small, large) in zip(regular, largest) {
                XCTAssertGreaterThan(large, small * 1.5, "\(name): did not grow: \(regular) → \(largest)")
            }
        }
    }

    /// Dark mode: the accent, secondary, red and warning colors have their own dark values.
    @MainActor
    func testDarkMode() async throws {
        let server = try await product()
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let key = try await createIssue(server, workspace, project, "Dark \(UUID().uuidString.prefix(6))")
        XCUIDevice.shared.appearance = .dark
        defer { XCUIDevice.shared.appearance = .light }
        let app = try await signedIn(server)
        ready("project-", "dashboard-", in: app)
        try audit(app, "dark sidebar", partiallyUnsupported: Self.text)
        open("project-START", in: app)
        showProjectTab("Issues", in: app)
        open("issue-\(key)", in: app)
        XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 15), "issue did not open")
        ready("saveIssue", in: app)
        try audit(app, "dark issue detail", partiallyUnsupported: Self.transition)
        backToRoot(app)
        app.buttons["accounts"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Starter"].firstMatch.waitForExistence(timeout: 10), "account screen did not open")
        try audit(app, "dark account", partiallyUnsupported: Self.text)
    }

    /// A non-default accent (V7-7): its light and dark values on the sidebar, an issue detail with
    /// the approvals section and watch button, and the account screen with project notification levels.
    @MainActor
    func testNonDefaultAccent() async throws {
        let server = try await product()
        let (_, status) = try await server.send("PATCH", "me/preferences", ["accent": "purple"])
        XCTAssertEqual(status, 200)
        accentChanged = true
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let key = try await createIssue(server, workspace, project, "Accent \(UUID().uuidString.prefix(6))")
        for dark in [false, true] {
            XCUIDevice.shared.appearance = dark ? .dark : .light
            defer { XCUIDevice.shared.appearance = .light }
            let mode = dark ? "dark" : "light"
            let app = try await signedIn(server)
            ready("project-", "dashboard-", in: app)
            try audit(app, "\(mode) accent sidebar", partiallyUnsupported: Self.text)
            open("project-START", in: app)
            showProjectTab("Issues", in: app)
            open("issue-\(key)", in: app)
            XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 15), "issue did not open")
            ready("saveIssue", in: app)
            try audit(app, "\(mode) accent issue detail", partiallyUnsupported: Self.transition)
            // The approvals section sits below the details.
            let approve = app.buttons["approveIssue"]
            reveal(approve, in: app)
            XCTAssertTrue(approve.waitForExistence(timeout: 15), "approvals section not shown")
            try audit(app, "\(mode) accent issue detail at approvals", partiallyUnsupported: Self.atApprovals, elementless: true)
            backToRoot(app)
            app.buttons["accounts"].firstMatch.tap()
            XCTAssertTrue(app.staticTexts["Starter"].firstMatch.waitForExistence(timeout: 10), "account screen did not open")
            try audit(app, "\(mode) accent account", partiallyUnsupported: Self.text)
            app.terminate()
        }
    }

    /// Inbox with an unread and a read notification from another member.
    @MainActor
    func testInbox() async throws {
        let server = try await product()
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let (me, _) = try await server.send("GET", "me")
        let myID = try XCTUnwrap(me["id"] as? String)
        let (invite, invited) = try await server.send("POST", "workspaces/\(workspace)/invites",
                                                      ["email": "inbox-\(UUID().uuidString.prefix(6).lowercased())@example.test", "role": "member"])
        XCTAssertEqual(invited, 201, "\(invite)")
        let other = try await Server(server.address, signUp: (workspace: workspace, token: try XCTUnwrap(invite["token"] as? String)))
        defer { other.close() }
        let (projectRow, _) = try await server.send("GET", "workspaces/\(workspace)/projects/\(project)")
        let (otherMe, _) = try await other.send("GET", "me")
        let (_, granted) = try await server.send("POST", "workspaces/\(workspace)/projects/\(project)/grants",
                                                 ["userId": try XCTUnwrap(otherMe["id"] as? String), "role": "contributor"],
                                                 headers: ["If-Match": "\"\(try XCTUnwrap(projectRow["version"] as? Int))\""])
        XCTAssertEqual(granted, 201)
        var keys: [String] = []
        for title in ["Unread", "Read"] {
            let (issue, status) = try await other.send("POST", "workspaces/\(workspace)/issues", [
                "projectId": project, "title": "\(title) notification \(UUID().uuidString.prefix(6)) with a title long enough to wrap onto more than two lines",
                "assigneeIds": [myID],
            ], headers: ["Idempotency-Key": UUID().uuidString])
            XCTAssertEqual(status, 201, "\(issue)")
            created.append("workspaces/\(workspace)/issues/\(try XCTUnwrap(issue["id"] as? String))")
            keys.append(try XCTUnwrap(issue["key"] as? String))
        }
        let (page, _) = try await server.send("GET", "workspaces/\(workspace)/notifications?unread=true")
        let read = try XCTUnwrap((page["items"] as? [[String: Any]])?.first { $0["issueKey"] as? String == keys[1] }?["id"] as? String)
        let (_, marked) = try await server.send("PUT", "workspaces/\(workspace)/notifications/\(read)", ["read": true])
        XCTAssertEqual(marked, 200)

        let app = try await signedIn(server)
        open("inboxSection", in: app)
        let unreadOnly = app.switches["unreadOnly"]
        XCTAssertTrue(unreadOnly.waitForExistence(timeout: 15), "inbox did not open")
        // The switch inside the row takes the tap; the row itself may not.
        let toggle = unreadOnly.switches.firstMatch
        (toggle.exists ? toggle : unreadOnly).tap()
        XCTAssertTrue(app.buttons["notification-\(keys[1])-assigned"].waitForExistence(timeout: 15), "read notification not shown")
        XCTAssertTrue(app.buttons["notification-\(keys[0])-assigned"].exists, "unread notification not shown")
        try audit(app, "inbox")
    }

    @MainActor
    func testAccountSettings() async throws {
        let app = try await signedIn(try await product())
        app.buttons["accounts"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Starter"].firstMatch.waitForExistence(timeout: 10), "account screen did not open")
        try audit(app, "account", partiallyUnsupported: Self.text)
    }
}
