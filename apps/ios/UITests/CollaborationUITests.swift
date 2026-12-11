import CryptoKit
import UIKit
import XCTest

/// P4-3 against a real disposable server (`task test-ios-product`): a description written
/// in the web editor's canonical form is edited in the app's embedded editor, a rich
/// comment is posted, and the attachment image is served natively. When
/// `SCHOTY_ROUNDTRIP_DIR` is set, the documents are written there so the task can
/// load them back into the web editor (packages/editor/test/roundtrip.test.ts).
final class CollaborationUITests: XCTestCase {
    private var server: Server!
    /// A run normally takes 1.5–2.5 min. When the app stops going idle every query waits
    /// 60 s, and a run once took 28 min and outlived its access token; fail early instead.
    private var deadline = Date.distantFuture

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    @MainActor
    func testRichDescriptionCommentMentionAndAttachment() async throws {
        let server = try XCTUnwrap(self.server)
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let (me, _) = try await server.send("GET", "me")
        let user = try XCTUnwrap((me["user"] as? [String: Any] ?? me)["id"] as? String)
        let title = "Round trip \(UUID().uuidString.prefix(6))"
        let (target, made) = try await server.send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": "Linked target"],
                                                   headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(made, 201)
        var (issue, created) = try await server.send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": title],
                                                     headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(created, 201)
        let id = try XCTUnwrap(issue["id"] as? String)
        let key = try XCTUnwrap(issue["key"] as? String)
        let image = try await server.attach(workspace, issue: issue, name: "diagram.png", data: Self.png())

        // Canonical editor JSON, as the web editor saves it (defaults omitted).
        let seed: [String: Any] = ["type": "doc", "schemaVersion": 1, "content": [
            ["type": "heading", "attrs": ["level": 2], "content": [["type": "text", "text": "Release plan"]]],
            ["type": "paragraph", "content": [
                ["type": "text", "text": "Ping "],
                ["type": "mention", "attrs": ["id": user, "label": "Simulator"]],
                ["type": "text", "text": " about "],
                ["type": "issueRef", "attrs": ["id": target["id"] as? String ?? "", "key": target["key"] as? String ?? ""]],
                ["type": "text", "text": " and "],
                ["type": "text", "marks": [["type": "bold"], ["type": "italic"]], "text": "ship"],
                ["type": "text", "text": " via "],
                ["type": "text", "marks": [["type": "link", "attrs": ["href": "https://example.test/docs"]]], "text": "docs"],
            ]],
            ["type": "bulletList", "content": [["type": "listItem", "content": [["type": "paragraph", "content": [["type": "text", "text": "one"]]]]]]],
            ["type": "taskList", "content": [["type": "taskItem", "attrs": ["checked": true],
                                              "content": [["type": "paragraph", "content": [["type": "text", "text": "done"]]]]]]],
            ["type": "codeBlock", "content": [["type": "text", "text": "task verify"]]],
            ["type": "image", "attrs": ["src": "schoty-attachment:\(image)", "alt": "Diagram"]],
            ["type": "paragraph", "content": [["type": "text", "text": "End."]]],
        ]]
        let (patched, status) = try await server.send("PATCH", "workspaces/\(workspace)/issues/\(id)", ["description": seed],
                                                      headers: ["If-Match": "\"\(issue["version"] as? Int ?? 0)\""])
        XCTAssertEqual(status, 200, "\(patched)")
        issue = patched
        // Reads add title and status to readable references (ADR 0060); they are never stored.
        let stored = withoutReadOnly(try XCTUnwrap(issue["description"] as? [String: Any]))
        XCTAssertEqual(stored as NSDictionary, seed as NSDictionary, "server did not store the canonical seed unchanged")

        let (code, verifier) = try await server.authorizationCode()
        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ]
        deadline = .now.addingTimeInterval(6 * 60)
        app.launch()
        let projectRow = app.buttons["project-START"]
        // The scripted sign-in once took over 20 s on a busy simulator.
        XCTAssertTrue(projectRow.waitForExistence(timeout: 60),
                      "workspace did not open; screen shows: \(app.staticTexts.allElementsBoundByIndex.map(\.label))")
        projectRow.tap()
        showProjectTab("Issues", in: app)
        let row = app.descendants(matching: .any)["issue-\(key)"]
        reveal(row, in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()

        // The description loads in the embedded editor, and the attachment image is
        // fetched natively (a broken image would render as a small placeholder).
        let editor = app.webViews["descriptionEditor"]
        // People, labels and approvals sit above the description.
        if !editor.waitForExistence(timeout: 5) { reveal(editor, in: app) }
        XCTAssertTrue(editor.waitForExistence(timeout: 15), "description editor missing")
        let end = editor.staticTexts["End."]
        XCTAssertTrue(end.waitForExistence(timeout: 10), "description not loaded into editor")
        let picture = editor.images["Diagram"]
        XCTAssertTrue(picture.waitForExistence(timeout: 10), "attachment image missing")
        try await eventually { picture.frame.height > 60 }

        // Type at the end of the last paragraph, then mention through the native picker.
        try scrollIntoView(end, in: app)
        end.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)).tap()
        app.typeText(" Edited on iOS ")
        app.buttons["descriptionEditor-mention"].tap()
        try pickMention(app)
        // The navigation bar scrolls away with the long form; scroll back to Save.
        let save = app.buttons["saveIssue"]
        for _ in 0..<12 where !save.exists {
            try checkDeadline()
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6)))
        }
        XCTAssertTrue(save.waitForExistence(timeout: 5), "Save not reachable")
        save.tap()
        var saved: [String: Any] = [:]
        try await eventually {
            saved = withoutReadOnly(try await server.send("GET", "workspaces/\(workspace)/issues/\(id)").0["description"] as? [String: Any] ?? [:])
            return Self.text(saved).contains("Edited on iOS")
        }
        let before = try XCTUnwrap(seed["content"] as? [[String: Any]])
        let after = try XCTUnwrap(saved["content"] as? [[String: Any]])
        XCTAssertEqual(after.count, before.count)
        let changed = zip(before, after).filter { ($0 as NSDictionary) != ($1 as NSDictionary) }
        XCTAssertEqual(changed.count, 1, "only the edited paragraph may change: \(saved)")
        XCTAssertEqual((after.last?["content"] as? [[String: Any]])?.first?["text"] as? String, "End. Edited on iOS ")
        XCTAssertTrue(Self.mentions(saved).contains(user), "native mention not saved")

        // A rich comment from the composer.
        let comment = app.webViews["commentEditor"]
        // The form is lazy: scroll until the composer exists, then onto the screen.
        for _ in 0..<15 where !comment.exists {
            try checkDeadline()
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)))
        }
        XCTAssertTrue(comment.waitForExistence(timeout: 5), "comment composer not reachable")
        try scrollIntoView(comment, in: app)
        comment.tap()
        app.typeText("Looks good ")
        app.buttons["commentEditor-mention"].tap()
        try pickMention(app)
        let send = app.buttons["sendComment"]
        reveal(send, in: app)
        send.tap()
        var posted: [String: Any] = [:]
        var commentID = ""
        try await eventually {
            let items = try await server.send("GET", "workspaces/\(workspace)/issues/\(id)/comments").0["items"] as? [[String: Any]] ?? []
            posted = items.first?["body"] as? [String: Any] ?? [:]
            commentID = items.first?["id"] as? String ?? ""
            return !posted.isEmpty
        }
        XCTAssertTrue(Self.text(posted).contains("Looks good"))
        XCTAssertTrue(Self.mentions(posted).contains(user))
        let shown = app.descendants(matching: .any)["comment-\(commentID)"]
        // Comments sit above the composer in the lazy form.
        for _ in 0..<15 where !shown.waitForExistence(timeout: 1) {
            try checkDeadline()
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)))
        }
        XCTAssertTrue(shown.waitForExistence(timeout: 10), "posted comment not shown")
        XCTAssertTrue(shown.label.contains("@Simulator"), "comment rendered without its mention: \(shown.label)")

        if let dir = ProcessInfo.processInfo.environment["SCHOTY_ROUNDTRIP_DIR"] {
            let folder = URL(fileURLWithPath: dir)
            for (name, doc) in [("seed", seed), ("description", saved), ("comment", posted)] {
                try JSONSerialization.data(withJSONObject: doc, options: [.sortedKeys]).write(to: folder.appending(path: "\(name).json"))
            }
        }
    }

    /// Web content reports itself hittable even off screen, so scroll by position.
    @MainActor private func scrollIntoView(_ element: XCUIElement, in app: XCUIApplication) throws {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
        // Short drags so the element stops mid-screen on any height, not under the navigation bar.
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
        for _ in 0..<40 where element.frame.midY > app.frame.height * 0.55 {
            try checkDeadline()
            start.press(forDuration: 0.05, thenDragTo: end)
        }
        Thread.sleep(forTimeInterval: 1)
    }

    /// Stops a run whose UI steps have slowed to the idle timeout, before its token expires.
    private func checkDeadline() throws {
        struct Stalled: Error, CustomStringConvertible {
            var description: String { "over 6 minutes: the app has likely stopped going idle (each UI step waits 60 s)" }
        }
        guard Date.now < deadline else { throw Stalled() }
    }

    @MainActor private func pickMention(_ app: XCUIApplication) throws {
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Simulator")
        let pick = app.buttons["pick-Simulator"]
        XCTAssertTrue(pick.waitForExistence(timeout: 10), "user search found nobody")
        pick.tap()
    }

    private static func text(_ node: [String: Any]) -> String {
        (node["text"] as? String ?? "") + (node["content"] as? [[String: Any]] ?? []).map(text).joined()
    }

    private static func mentions(_ node: [String: Any]) -> [String] {
        let own = node["type"] as? String == "mention" ? [(node["attrs"] as? [String: Any])?["id"] as? String ?? ""] : []
        return own + (node["content"] as? [[String: Any]] ?? []).flatMap(mentions)
    }

    private static func png() -> Data {
        UIGraphicsImageRenderer(size: CGSize(width: 200, height: 120)).pngData { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 200, height: 120))
        }
    }
}

extension Server {
    /// Reserve, upload and complete an attachment; returns its ID.
    func attach(_ workspace: String, issue: [String: Any], name: String, data: Data) async throws -> String {
        let id = try XCTUnwrap(issue["id"] as? String)
        let digest = SHA256Hex.of(data)
        let (reserved, status) = try await send("POST", "workspaces/\(workspace)/issues/\(id)/attachments/initiate",
                                                ["name": name, "byteSize": data.count, "sha256": digest],
                                                headers: ["If-Match": "\"\(issue["version"] as? Int ?? 0)\"", "Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(status, 201, "\(reserved)")
        let attachment = try XCTUnwrap(reserved["id"] as? String)
        let (staged, uploaded) = try await send("PUT", "workspaces/\(workspace)/issues/\(id)/attachments/\(attachment)/content",
                                                headers: ["If-Match": "\"\(reserved["version"] as? Int ?? 0)\""], body: data)
        XCTAssertEqual(uploaded, 200, "\(staged)")
        let (_, done) = try await send("POST", "workspaces/\(workspace)/issues/\(id)/attachments/\(attachment)/complete",
                                       headers: ["If-Match": "\"\(staged["version"] as? Int ?? 0)\"", "Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(done, 200)
        return attachment
    }
}

enum SHA256Hex {
    static func of(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
}

/// The document without the attributes the server adds to `issueRef` nodes on read.
func withoutReadOnly(_ node: [String: Any]) -> [String: Any] {
    var node = node
    if node["type"] as? String == "issueRef", var attrs = node["attrs"] as? [String: Any] {
        for key in ["title", "statusName", "statusCategory"] { attrs.removeValue(forKey: key) }
        node["attrs"] = attrs
    }
    if let content = node["content"] as? [[String: Any]] { node["content"] = content.map(withoutReadOnly) }
    return node
}
