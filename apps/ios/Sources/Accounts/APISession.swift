import SchotyAPI
import Foundation
import HTTPTypes
import OpenAPIRuntime
import Synchronization

/// The API scope of one signed-in account on one server. Feature models call the
/// generated client through `run`; each request carries that account's bearer and is renewed once
/// after a 401. Closing the session fails its in-flight and later requests, so a
/// switch never delivers the previous account's data.
final class APISession: Sendable {
    let account: AccountKey
    private let accounts: Accounts
    private let client: Client
    private let transport: any ClientTransport
    private let closed: Closed

    init(account: AccountKey, accounts: Accounts, transport: any ClientTransport) {
        let closed = Closed()
        self.account = account
        self.accounts = accounts
        self.closed = closed
        self.transport = transport
        client = Client.schoty(serverURL: account.server, transport: transport,
                              middlewares: [SessionBearer(account: account, accounts: accounts, closed: closed)])
    }

    var isClosed: Bool { closed.value }
    func close() { closed.set() }

    /// Runs `handler` once when the session closes (at once if it already has).
    /// Returns an ID for `removeCloseHandler`.
    @discardableResult func onClose(_ handler: @escaping @Sendable () -> Void) -> UUID { closed.add(handler) }
    func removeCloseHandler(_ id: UUID) { closed.remove(id) }

    /// The event stream handshake (ADR 0023) for this account's server, with the bearer
    /// in the header, never in the URL. Returns the token so a 401 can discard it.
    func eventRequest() async throws -> (URLRequest, token: String) {
        if closed.value { throw CancellationError() }
        guard var url = URLComponents(url: account.server.appending(path: "events"), resolvingAgainstBaseURL: false)
        else { throw AccountError.differentInstance }
        url.scheme = url.scheme == "https" ? "wss" : "ws"
        guard let address = url.url else { throw AccountError.differentInstance }
        let token = try await accounts.bearer(for: account)
        if closed.value { throw CancellationError() }
        var request = URLRequest(url: address)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        return (request, token)
    }

    /// Drops a token the server refused, so the next handshake refreshes it.
    func rejected(_ token: String) async { await accounts.discard(token, for: account) }

    /// Runs generated operations. Errors the session raises (`signInRequired`,
    /// `differentInstance`, `CancellationError` after close) surface as themselves
    /// rather than wrapped in the runtime's `ClientError`.
    func run<T>(_ operation: (Client) async throws -> T) async throws -> T {
        do { return try await operation(client) }
        catch let error as ClientError where error.underlyingError is AccountError || error.underlyingError is CancellationError {
            throw error.underlyingError
        }
    }

    /// A GET whose JSON body the caller decodes itself, so one item a newer server sends in a form
    /// this app cannot read does not fail a whole list (ADR 0063). Same bearer and renewal as `run`.
    func get(_ path: String, query: [URLQueryItem] = []) async throws -> (status: Int, body: Data) {
        var target = URLComponents()
        target.path = path
        target.queryItems = query.isEmpty ? nil : query
        let request = HTTPRequest(method: .get, scheme: nil, authority: nil, path: target.string, headerFields: [.accept: "application/json"])
        let (response, body) = try await SessionBearer(account: account, accounts: accounts, closed: closed)
            .intercept(request, body: nil, baseURL: account.server, operationID: path) { [transport] in
                try await transport.send($0, body: $1, baseURL: $2, operationID: path)
            }
        guard let body else { return (response.status.code, Data()) }
        return (response.status.code, try await Data(collecting: body, upTo: 8 * 1024 * 1024))
    }

    func workspaces() async throws -> [ProductWorkspace] {
        try await pages { cursor in
            switch try await run({ try await $0.listWorkspaces(query: .init(cursor: cursor)) }) {
            case .ok(let response): let page = try response.body.json; return (page.items, page.nextCursor)
            case .default(let status, _): throw AccountError.response(status)
            }
        }
    }

    func projects(workspace: String) async throws -> [ProductProject] {
        try await pages { cursor in
            switch try await run({ try await $0.listProjects(path: .init(workspace: workspace), query: .init(cursor: cursor)) }) {
            case .ok(let response): let page = try response.body.json; return (page.items, page.nextCursor)
            case .default(let status, _): throw AccountError.response(status)
            }
        }
    }

    /// The account's display preferences (accent).
    func preferences() async throws -> Components.Schemas.UserPreferences {
        switch try await run({ try await $0.getMyPreferences() }) {
        case .ok(let response): return try response.body.json
        case .default(let status, _): throw AccountError.response(status)
        }
    }

    /// Upgrade notices (ADR 0083) that are not dismissed and not older than 30 days.
    func notices() async throws -> [UpgradeNotice] {
        switch try await run({ try await $0.listMyNotices() }) {
        case .ok(let response): return try response.body.json.items
        case .default(let status, _): throw AccountError.response(status)
        }
    }

    func dismissNotice(_ id: String) async throws {
        switch try await run({ try await $0.dismissMyNotice(path: .init(notice: id)) }) {
        case .noContent: return
        case .default(let status, _): throw AccountError.response(status)
        }
    }

    private func pages<T>(_ fetch: (String?) async throws -> ([T], String?)) async throws -> [T] {
        var items: [T] = []
        var cursor: String?
        repeat {
            try Task.checkCancellation()
            let page = try await fetch(cursor)
            items += page.0
            cursor = page.1
        } while cursor != nil
        return items
    }
}

final class Closed: Sendable {
    private struct State { var closed = false; var handlers: [UUID: @Sendable () -> Void] = [:] }
    private let state = Mutex(State())
    var value: Bool { state.withLock { $0.closed } }

    func set() {
        let handlers = state.withLock { state in
            defer { state.closed = true; state.handlers = [:] }
            return state.closed ? [] : Array(state.handlers.values)
        }
        for handler in handlers { handler() }
    }

    func add(_ handler: @escaping @Sendable () -> Void) -> UUID {
        let id = UUID()
        let closed = state.withLock { state in
            if !state.closed { state.handlers[id] = handler }
            return state.closed
        }
        if closed { handler() }
        return id
    }

    func remove(_ id: UUID) { _ = state.withLock { $0.handlers.removeValue(forKey: id) } }
}

struct SessionBearer: ClientMiddleware {
    let account: AccountKey
    let accounts: Accounts
    let closed: Closed

    func intercept(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String,
                   next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?))
        async throws -> (HTTPResponse, HTTPBody?) {
        guard baseURL == account.server else { throw AccountError.differentInstance }
        func send(_ token: String) async throws -> (HTTPResponse, HTTPBody?) {
            if closed.value { throw CancellationError() }
            var request = request
            request.headerFields[.authorization] = "Bearer " + token
            let result = try await next(request, body, baseURL)
            if closed.value { throw CancellationError() }
            return result
        }
        let token = try await accounts.bearer(for: account)
        let result = try await send(token)
        // A body that cannot be replayed is not retried; the caller sees the 401.
        guard result.0.status == .unauthorized, body?.iterationBehavior != .single else { return result }
        await accounts.discard(token, for: account)
        return try await send(try await accounts.bearer(for: account))
    }
}
