import Synchronization
import XCTest

/// Cross-client live updates against a disposable Schoty server (`task test-ios-product`):
/// a second, invited user edits an issue the app has open, both see each other's
/// presence, an unsaved local edit survives a remote save and is saved over only after
/// review, and revoking the app's session from the web ends it through the stream.
final class RealtimeUITests: XCTestCase {
    private var server: Server!

    override func setUp() async throws {
        continueAfterFailure = false
        let address = ProcessInfo.processInfo.environment["SCHOTY_PRODUCT_URL"] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start a disposable Schoty instance.")
        server = try await Server(address)
    }

    override func tearDown() { server?.close() }

    @MainActor
    func testLiveUpdatesPresenceConflictAndRevocation() async throws {
        let server = try XCTUnwrap(self.server)
        let workspace = try await server.workspace()
        let project = try await server.project(workspace, key: "START")
        let peer = try await server.invitePeer(workspace, project: project)
        defer { peer.close() }
        let title = "Live issue \(UUID().uuidString.prefix(6))"
        let created = try await server.createIssue(workspace, project: project, title: title)
        let id = try XCTUnwrap(created["id"] as? String)
        let key = try XCTUnwrap(created["key"] as? String)
        let (code, verifier) = try await server.authorizationCode()

        let app = XCUIApplication()
        app.launchEnvironment = [
            "SCHOTY_UITEST_SERVER": server.address, "SCHOTY_UITEST_CODE": code, "SCHOTY_UITEST_VERIFIER": verifier,
            "SCHOTY_UITEST_KEYCHAIN": "schoty.uitest.\(UUID())",
        ]
        app.launch()
        let start = app.buttons["project-START"]
        XCTAssertTrue(start.waitForExistence(timeout: 20), "workspace did not open")
        // The status sits at the end of the sidebar, which can be taller than the screen.
        let status = app.descendants(matching: .any)["streamStatus"]
        reveal(status, in: app)
        XCTAssertTrue(status.waitForExistence(timeout: 10), "stream status not shown")
        XCTAssertTrue(wait(for: status, label: "Real-time updates: Live"), "stream did not go live")
        for _ in 0..<4 where !start.isHittable { app.swipeDown() }
        start.tap()
        showProjectTab("Issues", in: app)
        let row = app.descendants(matching: .any)["issue-\(key)"]
        reveal(row, in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        let field = textInput("editTitle", in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 10))

        // Presence: each side sees the other on the issue, and only there.
        let stream = try await peer.openStream(workspace: workspace)
        defer { stream.close() }
        try await stream.send(["type": "presence", "issueId": id])
        let presence = app.descendants(matching: .any)["presence"]
        XCTAssertTrue(presence.waitForExistence(timeout: 15), "peer presence not shown")
        XCTAssertTrue(presence.label.contains("Also viewing: Realtime Peer"), presence.label)
        let seen = try await stream.next(within: 15) { message in
            message["type"] as? String == "presence"
                && ((message["viewers"] as? [[String: Any]]) ?? []).contains { $0["displayName"] as? String == "Simulator" }
        }
        XCTAssertNotNil(seen, "the app's presence did not reach the peer")

        // A remote save appears without any action in the app.
        let remote = title + " remote"
        var version = try await peer.patch(workspace, issue: id, version: 1, ["title": remote])
        XCTAssertTrue(wait(for: field, value: remote), "remote title did not arrive")

        // An unsaved local edit survives a newer remote version and is saved over only after review.
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        field.typeText(" mine")
        version = try await peer.patch(workspace, issue: id, version: version, ["priority": "urgent"])
        let notice = app.descendants(matching: .any)["remoteUpdate"]
        XCTAssertTrue(notice.waitForExistence(timeout: 15), "remote update notice not shown")
        XCTAssertEqual(field.value as? String, remote + " mine")
        app.buttons["saveIssue"].tap()
        let conflict = app.descendants(matching: .any)["conflict"]
        XCTAssertTrue(conflict.waitForExistence(timeout: 10), "stale save did not show the conflict")
        let saveOver = app.buttons["Save my edits over theirs"]
        reveal(saveOver, in: app)
        saveOver.tap()
        try await eventually {
            let saved = try await server.issue(workspace, project: project, title: remote + " mine")
            return saved?["priority"] as? String == "urgent"
        }

        // Revoking the app's session from the web ends it through the stream (next heartbeat).
        try await server.revokeNativeSessions()
        XCTAssertTrue(app.descendants(matching: .any)["sessionEnded"].waitForExistence(timeout: 45),
                      "revoked session not detected")
        XCTAssertFalse(field.exists, "issue content still visible after revocation")
    }

    @MainActor private func wait(for element: XCUIElement, label: String? = nil, value: String? = nil) -> Bool {
        for _ in 0..<60 {
            if let label, element.label == label { return true }
            if let value, element.value as? String == value { return true }
            Thread.sleep(forTimeInterval: 0.25)
        }
        return false
    }
}

extension Server {
    /// Invites a new member, signs them up in a separate cookie session, and grants
    /// them contributor access to the project.
    func invitePeer(_ workspace: String, project: String) async throws -> Peer {
        let email = "peer-\(UUID().uuidString.prefix(8).lowercased())@example.test"
        let (invite, status) = try await send("POST", "workspaces/\(workspace)/invites", ["email": email, "role": "member"])
        XCTAssertEqual(status, 201)
        let peer = Peer(address: address, base: base)
        let (_, redeemed) = try await peer.send("POST", "workspaces/\(workspace)/invites/redeem", [
            "token": try XCTUnwrap(invite["token"] as? String), "displayName": "Realtime Peer",
            "password": "realtime peer fixture password",
        ])
        XCTAssertEqual(redeemed, 201)
        let (members, _) = try await send("GET", "workspaces/\(workspace)/members?limit=100")
        let user = try XCTUnwrap((members["items"] as? [[String: Any]])?.first { $0["email"] as? String == email }?["userId"] as? String)
        let (projectBody, _) = try await send("GET", "workspaces/\(workspace)/projects/\(project)")
        let projectVersion = try XCTUnwrap(projectBody["version"] as? Int)
        let (_, granted) = try await send("POST", "workspaces/\(workspace)/projects/\(project)/grants", ["userId": user, "role": "contributor"],
                                          headers: ["If-Match": "\"\(projectVersion)\""])
        XCTAssertEqual(granted, 201)
        return peer
    }

    func createIssue(_ workspace: String, project: String, title: String) async throws -> [String: Any] {
        let (body, status) = try await send("POST", "workspaces/\(workspace)/issues", ["projectId": project, "title": title],
                                            headers: ["Idempotency-Key": UUID().uuidString])
        XCTAssertEqual(status, 201)
        return body
    }

    /// Ends every native session of the runner's account, as the web session list does.
    func revokeNativeSessions() async throws {
        let (list, _) = try await send("GET", "me/sessions")
        let native = (list["items"] as? [[String: Any]] ?? []).filter { $0["kind"] as? String == "native" }
        XCTAssertFalse(native.isEmpty, "the app has no native session")
        for session in native {
            let (_, status) = try await send("DELETE", "me/sessions/\(try XCTUnwrap(session["id"] as? String))")
            XCTAssertEqual(status, 204)
        }
    }
}

/// A second user in their own cookie session.
final class Peer: Sendable {
    let address: String
    let base: URL
    let session = URLSession(configuration: .ephemeral)

    init(address: String, base: URL) {
        self.address = address
        self.base = base
    }

    func close() { session.invalidateAndCancel() }

    func send(_ method: String, _ path: String, _ json: [String: Any]? = nil,
              headers: [String: String] = [:]) async throws -> ([String: Any], Int) {
        var request = URLRequest(url: try XCTUnwrap(URL(string: base.absoluteString + "/" + path)))
        request.httpMethod = method
        request.setValue(address, forHTTPHeaderField: "Origin")
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if let json {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        let (data, response) = try await session.data(for: request)
        let object = data.isEmpty ? [:] : (try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:])
        return (object, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    /// Saves fields with the given base version and returns the new version.
    func patch(_ workspace: String, issue: String, version: Int, _ fields: [String: Any]) async throws -> Int {
        let (body, status) = try await send("PATCH", "workspaces/\(workspace)/issues/\(issue)", fields, headers: ["If-Match": "\"\(version)\""])
        XCTAssertEqual(status, 200, "\(body)")
        return try XCTUnwrap(body["version"] as? Int)
    }

    /// The browser-style event stream: session cookie plus the instance Origin.
    func openStream(workspace: String) async throws -> PeerStream {
        var url = try XCTUnwrap(URLComponents(url: base.appending(path: "events"), resolvingAgainstBaseURL: false))
        url.scheme = url.scheme == "https" ? "wss" : "ws"
        var request = URLRequest(url: try XCTUnwrap(url.url))
        request.setValue(address, forHTTPHeaderField: "Origin")
        let cookies = session.configuration.httpCookieStorage?.cookies(for: base) ?? []
        for (name, value) in HTTPCookie.requestHeaderFields(with: cookies) { request.setValue(value, forHTTPHeaderField: name) }
        let stream = PeerStream(task: session.webSocketTask(with: request))
        let hello = try await stream.next(within: 10) { $0["type"] as? String == "hello" }
        XCTAssertNotNil(hello, "no hello from the event stream")
        try await stream.send(["type": "subscribe", "workspace": workspace])
        let subscribed = try await stream.next(within: 10) { $0["type"] as? String == "subscribed" }
        XCTAssertNotNil(subscribed, "peer did not subscribe")
        return stream
    }
}

final class PeerStream: Sendable {
    let task: URLSessionWebSocketTask
    private final class Inbox: Sendable { let messages = Mutex<[String]>([]) }
    private let inbox = Inbox()

    init(task: URLSessionWebSocketTask) {
        self.task = task
        task.resume()
        Task { [inbox] in
            while case .string(let text)? = try? await task.receive() { inbox.messages.withLock { $0.append(text) } }
        }
    }

    func close() { task.cancel(with: .normalClosure, reason: nil) }

    func send(_ message: [String: Any]) async throws {
        let data = try JSONSerialization.data(withJSONObject: message)
        try await task.send(.string(String(decoding: data, as: UTF8.self)))
    }

    /// Consumes messages until one matches `predicate`; nil after `seconds`.
    func next(within seconds: Int, where predicate: @Sendable ([String: Any]) -> Bool) async throws -> [String: Any]? {
        let deadline = ContinuousClock.now + .seconds(seconds)
        while ContinuousClock.now < deadline {
            let batch = inbox.messages.withLock { pending in defer { pending = [] }; return pending }
            for text in batch {
                guard let message = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { continue }
                if predicate(message) { return message }
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        return nil
    }
}
