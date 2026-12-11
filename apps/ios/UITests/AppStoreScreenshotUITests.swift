import XCTest

/// App Store screenshots (V10-5) of the seeded demo workspace (deploy/app-store-seed.py).
/// Opt-in: runs only with `TEST_RUNNER_SCHOTY_SCREENSHOT_DIR` and `TEST_RUNNER_SCHOTY_PRODUCT_URL`
/// (`task app-store-screenshots`). Writes `<n>-<screen>.png` into that directory.
final class AppStoreScreenshotUITests: XCTestCase {
    @MainActor
    func testAppStoreScreenshots() async throws {
        let env = ProcessInfo.processInfo.environment
        try XCTSkipUnless(env["SCHOTY_SCREENSHOT_DIR"] != nil, "App Store screenshots: task app-store-screenshots")
        let directory = URL(fileURLWithPath: try XCTUnwrap(env["SCHOTY_SCREENSHOT_DIR"]))
        let issueKey = try XCTUnwrap(env["SCHOTY_SCREENSHOT_ISSUE"])
        let server = try await Server(try XCTUnwrap(env["SCHOTY_PRODUCT_URL"]))
        defer { server.close() }
        let (code, verifier) = try await server.authorizationCode()
        continueAfterFailure = false

        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["project-MOB"].waitForExistence(timeout: 30), "workspace did not open")

        func shoot(_ name: String) throws {
            // Lets lists, badges and the web view finish drawing.
            Thread.sleep(forTimeInterval: 2)
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: directory.appending(path: "\(name).png"))
        }
        func open(_ section: String, waitFor prefix: String) {
            backToRoot(app)
            app.buttons[section].tap()
            let row = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix)).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 20), "\(section) shows no \(prefix) rows")
        }

        open("myWorkSection", waitFor: "mywork-")
        try shoot("1-my-work")
        open("board-Mobile sprint", waitFor: "card-")
        try shoot("2-board")

        // A project opens on its board (ADR 0083); the screenshot shows its issue list.
        backToRoot(app)
        app.buttons["project-MOB"].tap()
        showProjectTab("Issues", in: app)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'issue-'")).firstMatch
            .waitForExistence(timeout: 20), "project-MOB shows no issue- rows")
        let row = app.descendants(matching: .any)["issue-\(issueKey)"]
        reveal(row, in: app)
        row.tap()
        XCTAssertTrue(textInput("editTitle", in: app).waitForExistence(timeout: 20), "issue did not open")
        // The form is lazy: small drags until the description is on screen and near the top.
        let editor = app.descendants(matching: .any)["descriptionEditor"].firstMatch
        for _ in 0..<20 where !editor.exists || editor.frame.minY > app.frame.height * 0.35 {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)))
        }
        XCTAssertTrue(editor.staticTexts["Checklist"].waitForExistence(timeout: 15), "description not rendered")
        try shoot("3-issue")

        open("approvalsSection", waitFor: "approval-")
        try shoot("4-approvals")
        open("inboxSection", waitFor: "notification-")
        try shoot("5-inbox")
    }
}
