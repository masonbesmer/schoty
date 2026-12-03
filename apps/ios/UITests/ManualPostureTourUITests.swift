import XCTest

/// Physical-device posture evidence (M15). Opt-in: runs only with
/// `TEST_RUNNER_SCHOTY_MANUAL_POSTURE=1` while a person folds the device through closed,
/// fully open and partially open. Every new posture/layout seen on the diagnostic badge is
/// recorded with a screenshot; the editor draft must survive the whole tour.
final class ManualPostureTourUITests: XCTestCase {
    @MainActor
    func testManualPostureTour() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SCHOTY_MANUAL_POSTURE"] == "1", "manual hardware test")
        let app = XCUIApplication()
        app.launchArguments = ["-layout-proof"]
        app.launch()
        app.buttons["sample-1"].tap()
        let editable = app.webViews.firstMatch.textViews.firstMatch
        XCTAssertTrue(editable.waitForExistence(timeout: 15))
        editable.tap()
        editable.typeText("Device fold draft")

        let badge = app.descendants(matching: .any)["postureBadge"]
        var seen: [String] = []
        let deadline = Date().addingTimeInterval(240)
        while Date() < deadline {
            if badge.exists {
                let label = badge.label
                if seen.last != label {
                    seen.append(label)
                    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                    shot.name = "\(seen.count)-\(label)"
                    shot.lifetime = .keepAlways
                    add(shot)
                    print("POSTURE-TOUR \(seen.count): \(label)")
                }
            }
            let joined = seen.joined(separator: "|")
            if joined.contains("closed"), joined.contains("fullyOpen"), joined.contains("partiallyOpen") { break }
            Thread.sleep(forTimeInterval: 0.5)
        }
        print("POSTURE-TOUR seen: \(seen)")
        XCTAssertTrue(seen.contains { $0.contains("closed") }, "closed not observed")
        XCTAssertTrue(seen.contains { $0.contains("fullyOpen") }, "fully open not observed")
        XCTAssertTrue(seen.contains { $0.contains("partiallyOpen") }, "partially open not observed")
        XCTAssertTrue(app.webViews.firstMatch.staticTexts["Device fold draft"].waitForExistence(timeout: 5), "editor draft lost")
    }
}
