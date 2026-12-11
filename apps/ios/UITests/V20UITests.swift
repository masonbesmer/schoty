import XCTest

/// v2.0 native journeys (docs/27-v2.0.md) against a disposable server (`task test-ios-product`).
/// V20-2: `task test-ios-product` gives the account on the second instance a 2.0 upgrade notice,
/// as the 2.0 migration would, so the banner stays off the other suites, which use the first.
final class V20UITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL_B"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    @MainActor
    private func launch() async throws -> XCUIApplication {
        let (code, verifier) = try await server.authorizationCode()
        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["myWorkSection"].waitForExistence(timeout: 20), "workspace did not open")
        return app
    }

    @MainActor
    func testUpgradeNoticeShowsAndStaysDismissed() async throws {
        let (listed, status) = try await server.send("GET", "me/notices")
        XCTAssertEqual(status, 200)
        XCTAssertEqual((listed["items"] as? [Any])?.count, 1, "the driver adds one notice: \(listed)")

        var app = try await launch()
        let banner = app.descendants(matching: .any)["upgradeNotice"].firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 15), "banner not shown")
        XCTAssertTrue(app.staticTexts["Organizations are now workspaces."].exists)
        XCTAssertTrue(app.links["Schoty 2.0 release notes"].exists)
        app.buttons["dismissUpgradeNotice"].tap()
        XCTAssertTrue(banner.waitForNonExistence(timeout: 10), "banner stayed after dismissing")

        let (after, _) = try await server.send("GET", "me/notices")
        XCTAssertEqual((after["items"] as? [Any])?.count, 0, "\(after)")
        app.terminate()
        app = try await launch()
        try await Task.sleep(for: .seconds(3))
        XCTAssertFalse(app.descendants(matching: .any)["upgradeNotice"].exists, "dismissed banner came back")
    }
}
