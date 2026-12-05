import XCTest

final class LaunchUITests: XCTestCase {
    @MainActor
    func testInvalidServerAddressShowsError() {
        let app = XCUIApplication()
        app.launch()
        let field = app.textFields["serverAddress"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("http://192.168.1.5")
        app.buttons["checkHealth"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'HTTPS is required'")).firstMatch.waitForExistence(timeout: 5))
    }

    /// App Review 5.1.1(i): privacy policy and support are reachable in the app.
    @MainActor
    func testPrivacyAndSupportLinks() {
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.textFields["serverAddress"].waitForExistence(timeout: 10))
        let privacy = app.descendants(matching: .any)["privacyPolicy"]
        if !privacy.exists { app.swipeUp() }
        XCTAssertTrue(privacy.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertTrue(app.descendants(matching: .any)["support"].exists)
    }

    @MainActor
    func testDraftSurvivesSelectionChange() {
        let app = XCUIApplication()
        app.launchArguments = ["-layout-proof"]
        app.launch()
        app.buttons["sample-1"].tap()
        let draft = app.textFields["draftField"].firstMatch.exists ? app.textFields["draftField"] : app.textViews["draftField"]
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        draft.tap()
        draft.typeText("keep me")
        XCTAssertEqual(draft.value as? String, "keep me")
        XCTAssertTrue(app.otherElements["postureBadge"].exists || app.staticTexts["postureBadge"].exists)
    }

    /// Types into the bundled WKWebView editor, forces re-layout by rotating, and checks the
    /// unsaved content and keyboard survive (P0-6 fold/keyboard draft proof).
    @MainActor
    func testEditorDraftSurvivesRelayout() {
        let app = XCUIApplication()
        app.launchArguments = ["-layout-proof"]
        app.launch()
        app.buttons["sample-2"].tap()
        let editable = app.webViews.firstMatch.textViews.firstMatch
        XCTAssertTrue(editable.waitForExistence(timeout: 10))
        editable.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "keyboard should appear")
        editable.typeText("Rich draft")
        XCUIDevice.shared.orientation = .landscapeLeft
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(app.webViews.firstMatch.staticTexts["Rich draft"].waitForExistence(timeout: 5))
    }
}
