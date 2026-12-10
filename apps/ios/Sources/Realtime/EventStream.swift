import Foundation
import Observation

/// One connection of the event stream. `receive` throws `EventStreamEnd` when the
/// connection ends.
protocol EventSocket: Sendable {
    func send(_ text: String) async throws
    func receive() async throws -> String
    func cancel()
}

enum EventStreamEnd: Error, Equatable {
    /// The server closed the connection (4403 means access was revoked).
    case closed(code: Int)
}

/// The ADR 0023 event stream for one workspace in one account session. It
/// subscribes, resumes from its last cursor after a disconnect, and reports what to
/// refetch. Events carry no issue content, so screens always refetch canonical state;
/// duplicates and stale versions are ignored.
@MainActor @Observable
final class EventStream {
    enum Status: Equatable { case connecting, live, offline, revoked, ended }

    struct Viewer: Decodable, Equatable, Sendable {
        let userId: String
        let displayName: String
    }

    struct Message: Decodable {
        let type: String
        var cursor: String?
        var reason: String?
        var code: String?
        var presenceTtlMs: Int?
        var eventId: String?
        var resourceId: String?
        var version: Int64?
        var issueId: String?
        var viewers: [Viewer]?
    }

    typealias Connect = @Sendable () async throws -> any EventSocket

    private(set) var status = Status.connecting
    /// Who is viewing each issue this client announced, including this account.
    private(set) var presence: [String: [Viewer]] = [:]
    private(set) var watching: String?

    /// Canonical state may have changed: refetch what is on screen.
    @ObservationIgnored var onRefetch: () -> Void = {}
    /// The readable project set or role changed: drop cached content and refetch.
    @ObservationIgnored var onAccessChanged: () -> Void = {}
    /// The workspace or the session is gone: clear all content.
    @ObservationIgnored var onRevoked: () -> Void = {}
    /// The workspace requires two factors this account lacks (ADR 0057). The stream stops;
    /// the workspace is opened again, with a new stream, once the account complies.
    @ObservationIgnored var onTwoFactorRequired: () -> Void = {}
    /// The account's credentials can no longer be refreshed.
    @ObservationIgnored var onSignInRequired: () -> Void = {}

    private let workspace: String
    private let connect: Connect
    private let sleep: @Sendable (Duration) async throws -> Void
    private let jitter: @Sendable () -> Double
    private var socket: (any EventSocket)?
    private var cursor: String?
    private var attempts = 0
    private var seen: [String] = []
    private var seenSet: Set<String> = []
    private var versions: [String: Int64] = [:]
    private var presenceEvery = Duration.seconds(20)
    private var presenceTask: Task<Void, Never>?

    init(workspace: String, connect: @escaping Connect,
         sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
         jitter: @escaping @Sendable () -> Double = { Double.random(in: 0...1) }) {
        self.workspace = workspace
        self.connect = connect
        self.sleep = sleep
        self.jitter = jitter
    }

    /// Full-jitter exponential backoff, capped at 30 seconds.
    nonisolated static func backoff(attempt: Int, jitter: Double) -> Duration {
        .milliseconds(Int(jitter * Double(min(30_000, 1_000 << min(attempt, 15)))))
    }

    /// Connects and reconnects until cancelled, revoked, or the account must sign in again.
    func run() async {
        while !Task.isCancelled, status != .revoked, status != .ended {
            do {
                let socket = try await connect()
                self.socket = socket
                try await withTaskCancellationHandler {
                    while !Task.isCancelled, status != .revoked {
                        let text = try await socket.receive()
                        guard let message = try? JSONDecoder().decode(Message.self, from: Data(text.utf8)) else { continue }
                        try await handle(message, on: socket)
                    }
                } onCancel: { socket.cancel() }
            } catch EventStreamEnd.closed(code: 4403) {
                revoke()
            } catch AccountError.signInRequired {
                status = .ended
                drop()
                onSignInRequired()
            } catch is CancellationError {
                break // The task or the API session closed.
            } catch {}
            drop()
            guard !Task.isCancelled, status != .revoked, status != .ended else { break }
            status = .offline
            let delay = Self.backoff(attempt: attempts, jitter: jitter())
            attempts += 1
            try? await sleep(delay)
        }
        drop()
    }

    /// Announces the issue this client views (nil for none). Presence repeats at a third
    /// of the server's TTL while the stream is live.
    func watch(_ issue: String?) {
        guard watching != issue else { return }
        watching = issue
        announce()
    }

    /// Stops announcing `issue` if it is still the one being watched.
    func unwatch(_ issue: String) { if watching == issue { watch(nil) } }

    func viewers(of issue: String, except user: String) -> [Viewer] {
        (presence[issue] ?? []).filter { $0.userId != user }
    }

    private func handle(_ m: Message, on socket: any EventSocket) async throws {
        switch m.type {
        case "hello":
            if let ttl = m.presenceTtlMs { presenceEvery = .milliseconds(max(1_000, ttl / 3)) }
            try await socket.send(Self.json(Subscribe(workspace: workspace, cursor: cursor)))
        case "subscribed":
            attempts = 0
            cursor = m.cursor
            status = .live
            // Without a usable cursor the stream starts now: refetch the snapshot.
            if m.reason != "resumed" { onRefetch() }
            announce()
        case "resync_required":
            cursor = m.cursor
            if m.reason == "access_changed" {
                // The server dropped this client's presence; announce again after refetching.
                presence = [:]
                onAccessChanged()
                announce()
            } else {
                onRefetch()
            }
        case "permission_revoked" where m.code == "two_factor_required":
            status = .revoked
            presence = [:]
            drop()
            onTwoFactorRequired()
        case "permission_revoked":
            revoke()
        case "presence":
            if let issue = m.issueId { presence[issue] = m.viewers ?? [] }
        case "event":
            if let next = m.cursor { cursor = next }
            guard let id = m.eventId, !seenSet.contains(id) else { return }
            remember(id)
            if let resource = m.resourceId, let version = m.version {
                if let known = versions[resource], known >= version { return }
                versions[resource] = version
            }
            onRefetch()
        default: break // heartbeat, error (presence_denied)
        }
    }

    private func remember(_ id: String) {
        seen.append(id)
        seenSet.insert(id)
        if seen.count > 1_000 {
            seen.removeFirst(500)
            seenSet = Set(seen)
        }
    }

    private func announce() {
        presenceTask?.cancel()
        guard status == .live, let socket else { return }
        let issue = watching
        let every = presenceEvery
        let message = Self.json(Presence(issueId: issue))
        let sleep = self.sleep
        presenceTask = Task {
            try? await socket.send(message)
            guard issue != nil else { return }
            while !Task.isCancelled {
                do { try await sleep(every) } catch { return }
                if Task.isCancelled { return }
                try? await socket.send(message)
            }
        }
    }

    private func revoke() {
        status = .revoked
        presence = [:]
        drop()
        onRevoked()
    }

    private func drop() {
        presenceTask?.cancel()
        presenceTask = nil
        socket?.cancel()
        socket = nil
    }

    private static func json(_ message: some Encodable) -> String {
        String(decoding: (try? JSONEncoder().encode(message)) ?? Data("{}".utf8), as: UTF8.self)
    }
}

private struct Subscribe: Encodable {
    var type = "subscribe"
    let workspace: String
    let cursor: String?
}

/// `issueId` is sent as null to stop announcing.
private struct Presence: Encodable {
    let issueId: String?
    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode("presence", forKey: .type)
        try c.encode(issueId, forKey: .issueId)
    }
    enum Keys: CodingKey { case type, issueId }
}

/// `EventSocket` over `URLSessionWebSocketTask`. Each connection gets its own
/// ephemeral session without cookies or redirects, and closes with the API session.
final class WebSocketConnection: EventSocket, @unchecked Sendable {
    private let urlSession: URLSession
    private let task: URLSessionWebSocketTask
    private let api: APISession
    private let token: String
    private var closeHandler: UUID?

    /// Opens the stream for `session`. A 401 handshake discards the token so the
    /// next attempt refreshes it; a refresh failure surfaces as `signInRequired`.
    static func open(_ session: APISession) async throws -> any EventSocket {
        let (request, token) = try await session.eventRequest()
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        let urlSession = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        let connection = WebSocketConnection(urlSession: urlSession, task: urlSession.webSocketTask(with: request),
                                             api: session, token: token)
        connection.closeHandler = session.onClose { [weak connection] in connection?.cancel() }
        connection.task.resume()
        return connection
    }

    private init(urlSession: URLSession, task: URLSessionWebSocketTask, api: APISession, token: String) {
        self.urlSession = urlSession
        self.task = task
        self.api = api
        self.token = token
        task.maximumMessageSize = 64 * 1024
    }

    func send(_ text: String) async throws { try await task.send(.string(text)) }

    func receive() async throws -> String {
        do {
            switch try await task.receive() {
            case .string(let text): return text
            case .data(let data): return String(decoding: data, as: UTF8.self)
            @unknown default: return ""
            }
        } catch {
            if (task.response as? HTTPURLResponse)?.statusCode == 401 { await api.rejected(token) }
            if api.isClosed { throw CancellationError() }
            throw EventStreamEnd.closed(code: task.closeCode.rawValue)
        }
    }

    func cancel() {
        if let closeHandler { api.removeCloseHandler(closeHandler) }
        task.cancel(with: .goingAway, reason: nil)
        urlSession.invalidateAndCancel()
    }
}
