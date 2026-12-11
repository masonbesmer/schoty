import CryptoKit
import XCTest

/// Daily issue work in the real app against a disposable Schoty server
/// (`task test-ios-product`). The runner signs in through the product consent API
/// and hands the app a one-time code; the app performs the real PKCE exchange.
final class IssueWorkflowUITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    @MainActor
    func testCreateEditHierarchyBoardMoveAndSearch() async throws {
        let server = try XCTUnwrap(self.server)
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let board = "Native board \(UUID().uuidString.prefix(6))"
        let columns = try await server.createBoard(workspace, project: project, name: board)
        XCTAssertGreaterThanOrEqual(columns.count, 2)
        let (code, verifier) = try await server.authorizationCode()

        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ]
        app.launch()

        // Project list and quick add.
        let projectRow = app.buttons["project-START"]
        XCTAssertTrue(projectRow.waitForExistence(timeout: 20), "workspace did not open")
        projectRow.tap()
        showProjectTab("Issues", in: app)
        let quick = app.textFields["quickAdd"]
        XCTAssertTrue(quick.waitForExistence(timeout: 10))
        let title = "Native issue \(UUID().uuidString.prefix(6))"
        quick.tap()
        quick.typeText(title)
        app.buttons["quickAddButton"].tap()
        try await eventually { try await server.issue(workspace, project: project, title: title) != nil }
        let added = try await server.issue(workspace, project: project, title: title)
        var issue = try XCTUnwrap(added)
        let key = try XCTUnwrap(issue["key"] as? String)
        let row = app.descendants(matching: .any)["issue-\(key)"]
        reveal(row, in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "quick-added issue not listed")

        // Detail edit with optimistic version.
        row.tap()
        let field = textInput("editTitle", in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        let edited = title + " edited"
        // Put the cursor after the text, then replace the whole title.
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: title.count + 2) + edited)
        app.buttons["saveIssue"].tap()
        try await eventually { try await server.issue(workspace, project: project, title: edited) != nil }
        let saved = try await server.issue(workspace, project: project, title: edited)
        issue = try XCTUnwrap(saved)

        // Hierarchy: add a child from the detail.
        let addChild = app.buttons["addChild"]
        reveal(addChild, in: app)
        XCTAssertTrue(addChild.waitForExistence(timeout: 5), "hierarchy section not reachable")
        addChild.tap()
        let childTitle = textInput("createTitle", in: app)
        XCTAssertTrue(childTitle.waitForExistence(timeout: 5))
        childTitle.tap()
        childTitle.typeText("Child of \(title)")
        app.buttons["createIssue"].tap()
        let parentID = try XCTUnwrap(issue["id"] as? String)
        try await eventually { try await !server.children(workspace, issue: parentID).isEmpty }
        let children = try await server.children(workspace, issue: parentID)
        XCTAssertEqual(children.map { $0["title"] as? String }, ["Child of \(title)"])
        let childKey = try XCTUnwrap(children.first?["key"] as? String)
        let childRow = app.buttons["child-\(childKey)"]
        reveal(childRow, in: app)
        XCTAssertTrue(childRow.waitForExistence(timeout: 10), "child not shown under parent")

        // Back to the list, then open a second issue: it used to hang on "Loading issue…"
        // because SwiftUI cancelled the detail's load task (found on the physical Duo).
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        let childListRow = app.descendants(matching: .any)["issue-\(childKey)"]
        reveal(childListRow, in: app)
        XCTAssertTrue(childListRow.waitForExistence(timeout: 10), "child not listed")
        childListRow.tap()
        XCTAssertTrue(app.navigationBars[childKey].waitForExistence(timeout: 10), "second issue did not load")

        // Board: move the card with the visible control.
        backToRoot(app)
        let boardRow = app.buttons["board-\(board)"]
        reveal(boardRow, in: app)
        XCTAssertTrue(boardRow.waitForExistence(timeout: 10))
        boardRow.tap()
        let mover = app.buttons["move-\(key)"]
        _ = app.buttons["card-START-1"].waitForExistence(timeout: 15)
        reveal(mover, in: app)
        XCTAssertTrue(mover.waitForExistence(timeout: 15), "card not on board")
        let before = try XCTUnwrap(issue["status"] as? String)
        let target = try XCTUnwrap(columns.first { !$0.statuses.contains(before) })
        let sheetColumn = app.buttons["moveColumn"]
        for _ in 0..<3 where !sheetColumn.exists {
            // Tap the drawn position: inside nested scroll views XCUITest can report the
            // button as not hittable although it is on screen. A tap during scroll
            // deceleration only stops the scroll, hence the retry.
            mover.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = sheetColumn.waitForExistence(timeout: 3)
        }
        sheetColumn.tap()
        app.buttons[target.name].firstMatch.tap()
        app.buttons["moveCard"].tap()
        try await eventually {
            let moved = try await server.issue(workspace, project: project, title: edited)
            return (moved?["status"] as? String).map { target.statuses.contains($0) } ?? false
        }

        // Search finds it and opens the detail.
        backToRoot(app)
        reveal(app.buttons["searchSection"], in: app)
        app.buttons["searchSection"].tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText(edited)
        let result = app.buttons["result-\(key)"]
        XCTAssertTrue(result.waitForExistence(timeout: 10), "search did not find the issue")
        result.tap()
        XCTAssertTrue(app.staticTexts["issueStatus"].waitForExistence(timeout: 10) || app.otherElements["issueStatus"].exists)

        // A → B → A from search: each detail must load. The outgoing and incoming details
        // used to discard each other's edit session and hang on "Loading issue…".
        for (term, target) in [("Child of \(title)", childKey), (edited, key)] {
            if !search.exists {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.5))
                    .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
            }
            XCTAssertTrue(search.waitForExistence(timeout: 5))
            search.tap()
            if search.buttons["Clear text"].exists { search.buttons["Clear text"].tap() }
            search.typeText(term)
            let hit = app.buttons["result-\(target)"]
            XCTAssertTrue(hit.waitForExistence(timeout: 10), "search did not find \(target)")
            hit.tap()
            XCTAssertTrue(app.navigationBars[target].waitForExistence(timeout: 10), "\(target) did not load")
        }
    }

}

extension XCTestCase {
    /// A vertical-axis `TextField` is a text field or a text view depending on the iOS
    /// version (iOS 27.0 vs 27.2), so match either instead of picking one before it loads.
    @MainActor func textInput(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ AND (elementType == %d OR elementType == %d)", id,
            XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.textView.rawValue)).firstMatch
    }

    /// Scrolls a lazy list or form until the element is on screen.
    @MainActor func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        // Drags in the upper part of the screen so a raised keyboard does not take the gesture.
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15))
        var dragged = false
        for _ in 0..<12 where !(element.exists && element.isHittable) {
            start.press(forDuration: 0.05, thenDragTo: end)
            dragged = true
        }
        // Let scrolling settle so the next tap lands on the element, not on the scroll view.
        if dragged { Thread.sleep(forTimeInterval: 1) }
    }

    /// Pops the compact navigation stack back to the workspace sidebar.
    @MainActor func backToRoot(_ app: XCUIApplication) {
        for _ in 0..<4 where !app.buttons["project-START"].exists {
            // The interactive edge swipe is the back gesture on every layout.
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.5))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
            _ = app.buttons["project-START"].waitForExistence(timeout: 2)
        }
    }

    @MainActor func eventually(_ condition: () async throws -> Bool) async throws {
        for _ in 0..<40 {
            if try await condition() { return }
            try await Task.sleep(for: .milliseconds(250))
        }
        XCTFail("condition not met")
    }
}

/// The runner's own browser-style session on the disposable server.
struct Server {
    struct Column { let name: String; let statuses: Set<String> }

    let address: String
    let base: URL
    private let session = URLSession(configuration: .ephemeral)

    init(_ address: String) async throws {
        self.address = address
        base = try XCTUnwrap(URL(string: address)).appending(path: "api/v2")
        let login = try await send("POST", "auth/login", ["email": "simulator@example.test", "password": "simulator fixture password"])
        XCTAssertEqual(login.1, 200)
    }

    /// A second person: redeems a workspace invitation and keeps that session.
    init(_ address: String, signUp: (workspace: String, token: String)) async throws {
        self.address = address
        base = try XCTUnwrap(URL(string: address)).appending(path: "api/v2")
        let (_, status) = try await send("POST", "workspaces/\(signUp.workspace)/invites/redeem", [
            "token": signUp.token, "displayName": "Second person", "password": "second fixture password only",
        ])
        XCTAssertEqual(status, 201)
    }

    func close() { session.invalidateAndCancel() }

    func authorizationCode() async throws -> (String, String) {
        var bytes = [UInt8](repeating: 0, count: 32)
        XCTAssertEqual(SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes), errSecSuccess)
        let verifier = Self.base64URL(Data(bytes))
        let challenge = Self.base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
        let state = UUID().uuidString
        let (body, status) = try await send("POST", "auth/authorize", [
            "clientId": "schoty-ios", "redirectUri": "schoty://auth/callback", "codeChallenge": challenge,
            "codeChallengeMethod": "S256", "state": state,
        ])
        XCTAssertEqual(status, 200)
        let redirect = try XCTUnwrap(URLComponents(string: try XCTUnwrap(body["redirectTo"] as? String)))
        XCTAssertEqual(redirect.queryItems?.first { $0.name == "state" }?.value, state)
        return (try XCTUnwrap(redirect.queryItems?.first { $0.name == "code" }?.value), verifier)
    }

    func workspace() async throws -> String {
        let (body, _) = try await send("GET", "workspaces")
        return try XCTUnwrap((body["items"] as? [[String: Any]])?.first?["id"] as? String)
    }

    func project(_ workspace: String, key: String) async throws -> String {
        let (body, _) = try await send("GET", "workspaces/\(workspace)/projects")
        return try XCTUnwrap((body["items"] as? [[String: Any]])?.first { $0["key"] as? String == key }?["id"] as? String)
    }

    /// A personal board with one column per status of the project's task type.
    func createBoard(_ workspace: String, project: String, name: String) async throws -> [Column] {
        let (types, _) = try await send("GET", "workspaces/\(workspace)/projects/\(project)/issue-types")
        let task = try XCTUnwrap((types["items"] as? [[String: Any]])?.first { ($0["type"] as? [String: Any])?["key"] as? String == "task" })
        let statuses = try XCTUnwrap(task["statuses"] as? [[String: Any]])
        let (view, created) = try await send("POST", "workspaces/\(workspace)/views", [
            "name": name, "scope": "personal", "query": ["filter": ["kind": "project", "id": project]],
        ], headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(created, 201)
        let id = try XCTUnwrap(view["id"] as? String)
        let version = try XCTUnwrap(view["version"] as? Int)
        let input = statuses.map { status in
            ["name": status["name"] as? String ?? "", "mappings": [[
                "projectId": project, "type": "task", "status": status["id"] as? String ?? "", "default": false,
            ]]] as [String: Any]
        }
        let (_, saved) = try await send("PUT", "workspaces/\(workspace)/views/\(id)/columns", ["columns": input], headers: ["If-Match": "\"\(version)\""])
        XCTAssertEqual(saved, 200)
        return statuses.map { Column(name: $0["name"] as? String ?? "", statuses: [$0["id"] as? String ?? ""]) }
    }

    func issue(_ workspace: String, project: String, title: String) async throws -> [String: Any]? {
        let (body, _) = try await send("POST", "workspaces/\(workspace)/issues/query?limit=100", ["filter": ["kind": "project", "id": project]])
        return (body["items"] as? [[String: Any]])?.first { $0["title"] as? String == title }
    }

    func children(_ workspace: String, issue: String) async throws -> [[String: Any]] {
        let (body, _) = try await send("GET", "workspaces/\(workspace)/issues/\(issue)/children")
        return body["items"] as? [[String: Any]] ?? []
    }

    func send(_ method: String, _ path: String, _ json: [String: Any]? = nil,
              headers: [String: String] = [:], body: Data? = nil) async throws -> ([String: Any], Int) {
        var request = URLRequest(url: try XCTUnwrap(URL(string: base.absoluteString + "/" + path)))
        request.httpMethod = method
        request.setValue(address, forHTTPHeaderField: "Origin")
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if let json {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: json)
        } else if let body {
            if headers["Content-Type"] == nil { request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type") }
            request.httpBody = body
        }
        let (data, response) = try await session.data(for: request)
        let object = data.isEmpty ? [:] : (try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:])
        return (object, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
