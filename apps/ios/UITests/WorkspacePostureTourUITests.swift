import XCTest

/// Duo posture evidence for the product workspace (M15, P4-5). Opt-in: runs only with
/// `TEST_RUNNER_ATLAS_MANUAL_POSTURE=1` and `TEST_RUNNER_ATLAS_PRODUCT_URL` while a person
/// (or the simulator's posture control) goes through closed, fully open, partially open and
/// partially open rotated. Each new posture/layout is recorded with a screenshot; the
/// unsaved title and description must survive the whole tour.
///
/// On hardware the test runner cannot reach a LAN server, so the Mac prepares the issue
/// and sign-in code with `deploy/posture-tour-prep.sh`; only the app talks to the server.
final class WorkspacePostureTourUITests: XCTestCase {
    @MainActor
    func testWorkspacePostureTour() async throws {
        let env = ProcessInfo.processInfo.environment
        try XCTSkipUnless(env["ATLAS_MANUAL_POSTURE"] == "1", "manual posture test")
        let address = try XCTUnwrap(env["ATLAS_PRODUCT_URL"], "set TEST_RUNNER_ATLAS_PRODUCT_URL")
        let code: String, verifier: String, key: String, title: String
        if let prepared = env["ATLAS_TOUR_CODE"] {
            code = prepared
            verifier = try XCTUnwrap(env["ATLAS_TOUR_VERIFIER"])
            key = try XCTUnwrap(env["ATLAS_TOUR_ISSUE"])
            title = try XCTUnwrap(env["ATLAS_TOUR_TITLE"])
        } else {
            let server = try await Server(address)
            defer { server.close() }
            let org = try await server.organization()
            let project = try await server.project(org, key: "START")
            title = "Fold \(UUID().uuidString.prefix(6))"
            let (issue, status) = try await server.send("POST", "orgs/\(org)/issues", ["projectId": project, "title": title],
                                                        headers: ["Idempotency-Key": UUID().uuidString])
            XCTAssertEqual(status, 201)
            key = try XCTUnwrap(issue["key"] as? String)
            (code, verifier) = try await server.authorizationCode()
        }

        let app = XCUIApplication()
        app.launchArguments = ["-posture-badge"]
        app.launchEnvironment = [
            "ATLAS_UITEST_SERVER": address, "ATLAS_UITEST_CODE": code, "ATLAS_UITEST_VERIFIER": verifier,
            "ATLAS_UITEST_KEYCHAIN": "atlas.uitest.\(UUID())",
        ]
        app.launch()

        let projectRow = app.buttons["project-START"]
        XCTAssertTrue(projectRow.waitForExistence(timeout: 20), "workspace did not open")
        projectRow.tap()
        let row = app.descendants(matching: .any)["issue-\(key)"]
        reveal(row, in: app)
        row.tap()

        // Unsaved title and description.
        let field = app.textFields["editTitle"].exists ? app.textFields["editTitle"] : app.textViews["editTitle"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        field.typeText(" draft")
        XCTAssertTrue(app.buttons["saveIssue"].waitForExistence(timeout: 5) && app.buttons["saveIssue"].isEnabled)
        let editor = app.webViews["descriptionEditor"]
        XCTAssertTrue(editor.waitForExistence(timeout: 15), "description editor missing")
        // Off the bottom edge, where the keyboard would cover the tap.
        for _ in 0..<15 where editor.frame.midY > app.frame.height * 0.55 {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)))
        }
        try await Task.sleep(for: .seconds(1))
        editor.tap()
        app.typeText("Folded description draft")

        let badge = app.descendants(matching: .any)["postureBadge"]
        var seen: [String] = []
        let deadline = Date().addingTimeInterval(300)
        while Date() < deadline {
            if badge.exists, seen.last != badge.label {
                let label = badge.label
                seen.append(label)
                let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                shot.name = "\(seen.count)-\(label)"
                shot.lifetime = .keepAlways
                add(shot)
                print("POSTURE-TOUR \(seen.count): \(label)")
            }
            let joined = seen.joined(separator: "|")
            if ["closed", "fullyOpen", "stacked"].allSatisfy(joined.contains), seen.last?.contains("closed") == true { break }
            try await Task.sleep(for: .milliseconds(500))
        }
        print("POSTURE-TOUR seen: \(seen)")
        for expected in ["closed", "fullyOpen", "partiallyOpen", "stacked"] {
            XCTAssertTrue(seen.contains { $0.contains(expected) }, "\(expected) not observed")
        }

        // Back on the outer display: the same unsaved edits are still there.
        let after = app.textFields["editTitle"].exists ? app.textFields["editTitle"] : app.textViews["editTitle"]
        reveal(after, in: app)
        XCTAssertEqual(after.value as? String, title + " draft", "title draft lost")
        XCTAssertTrue(app.webViews["descriptionEditor"].staticTexts["Folded description draft"].waitForExistence(timeout: 5), "description draft lost")
        // The navigation bar scrolls away with the long form; scroll back to Save.
        let save = app.buttons["saveIssue"]
        for _ in 0..<12 where !save.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6)))
        }
        XCTAssertTrue(save.waitForExistence(timeout: 5) && save.isEnabled, "unsaved changes lost")
    }
}
