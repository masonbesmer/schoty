import XCTest

/// LAN HTTPS evidence on hardware. Opt-in via
/// `TEST_RUNNER_SCHOTY_LAN_URL=https://host.local:8443` and
/// `TEST_RUNNER_SCHOTY_LAN_EXPECT=ok|untrusted`. "untrusted" proves the system rejects a
/// certificate from a CA the device does not trust; "ok" proves the same server works once
/// the operator trusts the CA. The app never bypasses TLS evaluation.
final class LANTLSUITests: XCTestCase {
    @MainActor
    func testHealthCheckOverLANHTTPS() throws {
        let env = ProcessInfo.processInfo.environment
        guard let url = env["SCHOTY_LAN_URL"] else {
            throw XCTSkip("Set TEST_RUNNER_SCHOTY_LAN_URL to run the manual LAN HTTPS test.")
        }
        let expect = env["SCHOTY_LAN_EXPECT"] ?? "ok"
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let app = XCUIApplication()
        app.launch()
        let field = app.textFields["serverAddress"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText(url)
        app.buttons["checkHealth"].tap()
        // First run: iOS asks for Local Network access.
        let allow = springboard.buttons["Allow"]
        if allow.waitForExistence(timeout: 4) {
            allow.tap()
            app.buttons["checkHealth"].tap()
        }
        switch expect {
        case "ok":
            XCTAssertTrue(app.descendants(matching: .any)["healthOK"].firstMatch.waitForExistence(timeout: 20), "health check over HTTPS failed")
        default:
            let error = app.descendants(matching: .any)["healthError"].firstMatch
            XCTAssertTrue(error.waitForExistence(timeout: 20))
            XCTAssertFalse(app.descendants(matching: .any)["healthOK"].firstMatch.exists, "untrusted certificate was accepted")
            XCTAssertTrue(error.label.contains("certificate isn’t trusted"), error.label)
            print("LAN-TLS error label: \(error.label)")
        }
    }
}
