import AppIntentsTesting
import UIKit
import XCTest

/// v0.8 native journeys (docs/21-v0.8.md V8-5) against a disposable server (`task test-ios-product`).
/// Runs after V07UITests (classes run in name order); its projects and boards stay on the server.
final class V08UITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    @MainActor
    private func launch(environment: [String: String] = [:]) async throws -> XCUIApplication {
        let (code, verifier) = try await server.authorizationCode()
        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ].merging(environment) { _, new in new }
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

    /// A private project of a new team.
    @MainActor
    private func makeProject(_ workspace: String) async throws -> (id: String, key: String) {
        let tag = UUID().uuidString.prefix(6).lowercased()
        let (team, teamMade) = try await server.send("POST", "workspaces/\(workspace)/teams", ["slug": "t-\(tag)", "name": "Team \(tag)"])
        XCTAssertEqual(teamMade, 201, "\(team)")
        let key = "E" + String(tag.filter(\.isLetter).prefix(3)).uppercased() + String(tag.filter(\.isNumber).prefix(3))
        let (project, made) = try await server.send("POST", "workspaces/\(workspace)/projects", [
            "owningTeamId": try XCTUnwrap(team["id"] as? String), "slug": "p-\(tag)", "key": key, "name": "Eight \(tag)",
        ])
        XCTAssertEqual(made, 201, "\(project)")
        return (try XCTUnwrap(project["id"] as? String), key)
    }

    /// Checklist progress on the list row; reference chips (readable with title and status, a trashed
    /// target as the neutral chip); "Referenced by" on the target.
    @MainActor
    func testChecklistProgressAndReferences() async throws {
        let workspace = try await server.workspace()
        let source = try await makeProject(workspace)
        let other = try await makeProject(workspace)
        let target = try await server.createIssue(workspace, project: other.id, title: "Referenced target")
        let gone = try await server.createIssue(workspace, project: other.id, title: "Trashed target")
        let targetKey = try XCTUnwrap(target["key"] as? String)
        let (issue, made) = try await server.send("POST", "workspaces/\(workspace)/issues", [
            "projectId": source.id, "title": "Has a checklist",
            "description": Server.document(checked: [true, false], references: [target, gone]),
        ], headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(made, 201, "\(issue)")
        let key = try XCTUnwrap(issue["key"] as? String)
        let goneID = try XCTUnwrap(gone["id"] as? String)
        let (_, trashed) = try await server.send("DELETE", "workspaces/\(workspace)/issues/\(goneID)",
                                                 headers: ["If-Match": "\"\(try XCTUnwrap(gone["version"] as? Int))\"", "Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(trashed, 204)

        let app = try await launch()
        open("project-\(source.key)", in: app)
        let row = app.descendants(matching: .any)["issue-\(key)"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "issue row not shown")
        XCTAssertTrue(row.label.contains("Checklist 1 of 2 done"), row.label)
        row.tap()
        XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 15), "issue did not open")

        let chip = app.buttons["reference-\(targetKey)"]
        reveal(chip, in: app)
        XCTAssertTrue(chip.waitForExistence(timeout: 15), "reference chip not shown")
        XCTAssertTrue(chip.label.contains("Referenced target"), chip.label)
        XCTAssertTrue(chip.label.contains("Backlog"), chip.label)
        let unavailable = app.descendants(matching: .any)["reference-unavailable"].firstMatch
        XCTAssertTrue(unavailable.exists, "neutral chip not shown")
        XCTAssertFalse(unavailable.label.contains("Trashed target"), unavailable.label)

        // The chip opens the target, which lists the source under "Referenced by".
        chip.tap()
        XCTAssertTrue(app.navigationBars[targetKey].waitForExistence(timeout: 15), "target did not open")
        let backlink = app.buttons["referencedBy-\(key)"]
        reveal(backlink, in: app)
        XCTAssertTrue(backlink.waitForExistence(timeout: 15), "referenced-by entry not shown")
        XCTAssertTrue(backlink.label.contains("Has a checklist") && backlink.label.contains("In the description"), backlink.label)
    }

    /// The board shows its uploaded image, fetched with the account's credentials.
    @MainActor
    func testBoardBackgroundImage() async throws {
        let workspace = try await server.workspace()
        let project = try await makeProject(workspace)
        _ = try await server.createIssue(workspace, project: project.id, title: "On an image")
        let name = "Image board \(UUID().uuidString.prefix(4))"
        _ = try await server.createBoard(workspace, project: project.id, name: name)
        try await server.uploadBackground(workspace, view: name, png: Server.magentaPNG())

        let app = try await launch()
        open("board-\(name)", in: app)
        XCTAssertTrue(app.descendants(matching: .any)["card-\(project.key)-1"].waitForExistence(timeout: 15), "board did not load")
        try await eventually { Server.magentaShare(XCUIScreen.main.screenshot().image) > 0.1 }
    }

    /// A saved view the app cannot decode is listed with the update message; the others still load.
    @MainActor
    func testNewerSavedViewIsListedWithTheUpdateMessage() async throws {
        let workspace = try await server.workspace()
        let project = try await makeProject(workspace)
        let tag = UUID().uuidString.prefix(4)
        _ = try await server.createBoard(workspace, project: project.id, name: "Readable \(tag)")
        _ = try await server.createBoard(workspace, project: project.id, name: "Future \(tag)")

        let app = try await launch(environment: ["SCHOTY_UITEST_NEWER_VIEW": "Future \(tag)"])
        let newer = app.descendants(matching: .any)["newerBoard-Future \(tag)"].firstMatch
        reveal(newer, in: app)
        XCTAssertTrue(newer.waitForExistence(timeout: 15), "newer view not listed")
        XCTAssertTrue(newer.label.contains("This server is newer than the app. Update Schoty."), newer.label)
        XCTAssertFalse(app.buttons["board-Future \(tag)"].exists)
        open("board-Readable \(tag)", in: app)
        XCTAssertTrue(app.descendants(matching: .any)["column-Backlog"].waitForExistence(timeout: 15), "readable board did not open")
    }

    /// The intents as Shortcuts runs them, against the signed-in app: create (confirmation handled by
    /// the runner), open by key, an unreadable key, and My work.
    @MainActor
    func testAppIntents() async throws {
        guard #available(iOS 27.0, *) else { throw XCTSkip("AppIntentsTesting needs iOS 27") }
        let workspace = try await server.workspace()
        let project = try await makeProject(workspace)
        let app = try await launch()
        let bundle = try XCTUnwrap(Bundle(for: Self.self).bundleIdentifier?.replacingOccurrences(of: ".uitests", with: ""))
        let intents = IntentDefinitions(bundleIdentifier: bundle).intents
        let title = "From Shortcuts \(UUID().uuidString.prefix(4))"

        try await intents["CreateIssueIntent"].makeIntent(project: project.key.lowercased(), issueTitle: title, details: "Made by an intent").run()
        let found = try await server.issue(workspace, project: project.id, title: title)
        let created = try XCTUnwrap(found, "intent did not create the issue")
        let key = try XCTUnwrap(created["key"] as? String)

        try await intents["OpenIssueIntent"].makeIntent(key: key).run()
        XCTAssertTrue(app.navigationBars[key].waitForExistence(timeout: 15), "intent did not open the issue")

        do {
            try await intents["OpenIssueIntent"].makeIntent(key: "\(project.key)-999").run()
            XCTFail("an unknown key opened")
        } catch {
            XCTAssertTrue("\(error)".contains("not found or is not available"), "\(error)")
        }

        try await intents["OpenMyWorkIntent"].makeIntent().run()
        XCTAssertTrue(app.navigationBars["My work"].waitForExistence(timeout: 15), "intent did not open My work")
    }
}

extension Server {
    /// A description with task items and references to `issues`.
    static func document(checked: [Bool], references issues: [[String: Any]]) -> [String: Any] {
        let items = checked.enumerated().map { index, done in
            ["type": "taskItem", "attrs": ["checked": done],
             "content": [["type": "paragraph", "content": [["type": "text", "text": "Step \(index + 1)"]]]]] as [String: Any]
        }
        let refs = issues.map { ["type": "issueRef", "attrs": ["id": $0["id"] ?? "", "key": $0["key"] ?? ""]] as [String: Any] }
        return ["type": "doc", "schemaVersion": 1, "content": [
            ["type": "taskList", "content": items], ["type": "paragraph", "content": refs],
        ]]
    }

    /// Uploads `png` as the background of the view named `name`.
    func uploadBackground(_ workspace: String, view name: String, png: Data) async throws {
        let (views, _) = try await send("GET", "workspaces/\(workspace)/views")
        let view = try XCTUnwrap((views["items"] as? [[String: Any]])?.first { $0["name"] as? String == name })
        let boundary = "schoty-\(UUID().uuidString)"
        var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"background.png\"\r\nContent-Type: image/png\r\n\r\n".utf8)
        body += png + Data("\r\n--\(boundary)--\r\n".utf8)
        let (saved, status) = try await send("POST", "workspaces/\(workspace)/views/\(try XCTUnwrap(view["id"] as? String))/background-image", headers: [
            "Content-Type": "multipart/form-data; boundary=\(boundary)", "If-Match": "\"\(try XCTUnwrap(view["version"] as? Int))\"",
        ], body: body)
        XCTAssertEqual(status, 200, "\(saved)")
    }

    static func magentaPNG() -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64), format: format).pngData { context in
            UIColor(red: 1, green: 0, blue: 1, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        }
    }

    /// The share of the screenshot's pixels that are the test image's magenta.
    static func magentaShare(_ image: UIImage) -> Double {
        guard let cg = image.cgImage else { return 0 }
        let (width, height) = (cg.width, cg.height)
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer in
            CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
                .map { $0.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height)); return true } ?? false
        }
        guard drawn else { return 0 }
        var count = 0
        for i in stride(from: 0, to: pixels.count, by: 4) where pixels[i] > 220 && pixels[i + 1] < 40 && pixels[i + 2] > 220 { count += 1 }
        return Double(count) / Double(width * height)
    }
}
