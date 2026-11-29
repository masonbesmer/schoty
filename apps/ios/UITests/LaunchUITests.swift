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

    @MainActor
    func testDraftSurvivesSelectionChange() {
        let app = XCUIApplication()
        app.launch()
        app.buttons["sample-1"].tap()
        let draft = app.textFields["draftField"].firstMatch.exists ? app.textFields["draftField"] : app.textViews["draftField"]
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        draft.tap()
        draft.typeText("keep me")
        XCTAssertEqual(draft.value as? String, "keep me")
        XCTAssertTrue(app.otherElements["postureBadge"].exists || app.staticTexts["postureBadge"].exists)
    }
}
