import Foundation
import Synchronization
import Testing
@testable import Schoty

/// A scripted connection: tests push server messages or an end, and read what the
/// client sent.
final class FakeSocket: EventSocket {
    private struct State {
        var inbox: [Result<String, any Error>] = []
        var waiter: CheckedContinuation<String, any Error>?
        var sent: [String] = []
        var cancelled = false
    }
    private let state = Mutex(State())

    var sent: [[String: Any]] {
        state.withLock { $0.sent }.compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
    }
    var cancelled: Bool { state.withLock { $0.cancelled } }

    func push(_ json: String) { deliver(.success(json)) }
    func end(code: Int) { deliver(.failure(EventStreamEnd.closed(code: code))) }

    private func deliver(_ result: Result<String, any Error>) {
        let waiter = state.withLock { s -> CheckedContinuation<String, any Error>? in
            if let w = s.waiter { s.waiter = nil; return w }
            s.inbox.append(result)
            return nil
        }
        waiter?.resume(with: result)
    }

    func send(_ text: String) async throws { state.withLock { $0.sent.append(text) } }

    func receive() async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            let ready = state.withLock { s -> Result<String, any Error>? in
                if !s.inbox.isEmpty { return s.inbox.removeFirst() }
                if s.cancelled { return .failure(CancellationError()) }
                s.waiter = continuation
                return nil
            }
            if let ready { continuation.resume(with: ready) }
        }
    }

    func cancel() {
        let waiter = state.withLock { s -> CheckedContinuation<String, any Error>? in
            s.cancelled = true
            defer { s.waiter = nil }
            return s.waiter
        }
        waiter?.resume(throwing: EventStreamEnd.closed(code: 1001))
    }
}

/// Hands out sockets in order and records backoff delays.
final class Harness: Sendable {
    let sockets: [FakeSocket]
    private let opened = Mutex(0)
    private let delays = Mutex<[Duration]>([])
    private let failure: (any Error & Sendable)?

    init(count: Int, failure: (any Error & Sendable)? = nil) {
        sockets = (0..<count).map { _ in FakeSocket() }
        self.failure = failure
    }

    var connections: Int { opened.withLock { $0 } }
    var slept: [Duration] { delays.withLock { $0 } }

    @MainActor func stream() -> EventStream {
        EventStream(workspace: "workspace-1", connect: { [self] in
            if let failure { opened.withLock { $0 += 1 }; throw failure }
            let index = opened.withLock { n in defer { n += 1 }; return n }
            guard index < sockets.count else { throw CancellationError() }
            return sockets[index]
        }, sleep: { [self] delay in delays.withLock { $0.append(delay) } }, jitter: { 1 })
    }
}

@MainActor private func until(_ condition: () -> Bool) async throws {
    for _ in 0..<200 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
    #expect(condition())
}

private func event(_ id: String, resource: String = "issue-1", version: Int, cursor: String) -> String {
    #"{"type":"event","eventId":"\#(id)","eventType":"issue.updated","resourceType":"issue","resourceId":"\#(resource)","version":\#(version),"cursor":"\#(cursor)"}"#
}

@Test @MainActor func subscribesDeduplicatesAndResumesFromCursor() async throws {
    let harness = Harness(count: 2)
    let stream = harness.stream()
    var refetches = 0
    stream.onRefetch = { refetches += 1 }
    let run = Task { await stream.run() }
    defer { run.cancel() }

    let first = harness.sockets[0]
    first.push(#"{"type":"hello","heartbeatMs":20000,"presenceTtlMs":60000}"#)
    try await until { first.sent.count == 1 }
    #expect(first.sent[0]["type"] as? String == "subscribe")
    #expect(first.sent[0]["workspace"] as? String == "workspace-1")
    #expect(first.sent[0]["cursor"] == nil)

    first.push(#"{"type":"subscribed","cursor":"c0","reason":"subscribed"}"#)
    try await until { stream.status == .live }
    #expect(refetches == 1) // a fresh subscription refetches the snapshot

    first.push(event("e1", version: 2, cursor: "c1"))
    first.push(event("e1", version: 2, cursor: "c1")) // duplicate
    first.push(event("e2", version: 1, cursor: "c2")) // older than version 2
    first.push(event("e3", version: 3, cursor: "c3"))
    try await until { refetches == 3 }
    try await Task.sleep(for: .milliseconds(50))
    #expect(refetches == 3)

    // The connection drops: the client goes offline, backs off, and resumes from c3.
    first.end(code: 1006)
    try await until { stream.status == .offline || harness.connections == 2 }
    let second = harness.sockets[1]
    second.push(#"{"type":"hello"}"#)
    try await until { second.sent.count == 1 }
    #expect(second.sent[0]["cursor"] as? String == "c3")
    second.push(#"{"type":"subscribed","cursor":"c3","reason":"resumed"}"#)
    try await until { stream.status == .live }
    #expect(refetches == 3) // a resumed stream replays instead of refetching
    #expect(harness.slept == [.seconds(1)])
}

@Test @MainActor func accessChangeResetsAndRevocationStopsReconnecting() async throws {
    let harness = Harness(count: 2)
    let stream = harness.stream()
    var accessChanges = 0, revocations = 0
    stream.onAccessChanged = { accessChanges += 1 }
    stream.onRevoked = { revocations += 1 }
    let run = Task { await stream.run() }
    defer { run.cancel() }

    let socket = harness.sockets[0]
    socket.push(#"{"type":"hello"}"#)
    socket.push(#"{"type":"subscribed","cursor":"c0"}"#)
    stream.watch("issue-1")
    socket.push(#"{"type":"presence","issueId":"issue-1","viewers":[{"userId":"u2","displayName":"Peer"}]}"#)
    try await until { !stream.viewers(of: "issue-1", except: "u1").isEmpty }

    socket.push(#"{"type":"resync_required","reason":"access_changed","cursor":"c9"}"#)
    try await until { accessChanges == 1 }
    #expect(stream.presence.isEmpty)

    socket.push(#"{"type":"permission_revoked"}"#)
    try await until { revocations == 1 }
    #expect(stream.status == .revoked)
    #expect(socket.cancelled)
    await run.value // the loop ends instead of reconnecting
    #expect(harness.connections == 1)
}

@Test @MainActor func close4403RevokesAndSignInRequiredEnds() async throws {
    let harness = Harness(count: 1)
    let stream = harness.stream()
    var revoked = false
    stream.onRevoked = { revoked = true }
    let run = Task { await stream.run() }
    harness.sockets[0].end(code: 4403)
    await run.value
    #expect(revoked)
    #expect(harness.connections == 1)

    let ended = Harness(count: 0, failure: AccountError.signInRequired)
    let other = ended.stream()
    var signIn = false
    other.onSignInRequired = { signIn = true }
    await other.run()
    #expect(other.status == .ended)
    #expect(signIn)
    #expect(ended.connections == 1)
}

@Test @MainActor func presenceAnnouncesTheWatchedIssueAndClearsIt() async throws {
    let harness = Harness(count: 1)
    let stream = harness.stream()
    let run = Task { await stream.run() }
    defer { run.cancel() }
    let socket = harness.sockets[0]
    stream.watch("issue-1") // before the stream is live: sent once subscribed
    socket.push(#"{"type":"hello","presenceTtlMs":60000}"#)
    socket.push(#"{"type":"subscribed","cursor":"c0"}"#)
    try await until { socket.sent.contains { $0["type"] as? String == "presence" } }
    let announced = socket.sent.first { $0["type"] as? String == "presence" }
    #expect(announced?["issueId"] as? String == "issue-1")

    socket.push(#"{"type":"presence","issueId":"issue-1","viewers":[{"userId":"u1","displayName":"Me"},{"userId":"u2","displayName":"Peer"}]}"#)
    try await until { stream.viewers(of: "issue-1", except: "u1") == [.init(userId: "u2", displayName: "Peer")] }

    stream.unwatch("issue-2") // not the watched issue: no change
    #expect(stream.watching == "issue-1")
    stream.unwatch("issue-1")
    try await until { socket.sent.last?["issueId"] is NSNull }
}

@Test func backoffDoublesWithJitterAndCapsAtThirtySeconds() {
    #expect(EventStream.backoff(attempt: 0, jitter: 1) == .seconds(1))
    #expect(EventStream.backoff(attempt: 3, jitter: 1) == .seconds(8))
    #expect(EventStream.backoff(attempt: 5, jitter: 1) == .seconds(30))
    #expect(EventStream.backoff(attempt: 60, jitter: 1) == .seconds(30))
    #expect(EventStream.backoff(attempt: 4, jitter: 0.5) == .seconds(8))
    #expect(EventStream.backoff(attempt: 4, jitter: 0) == .zero)
}
