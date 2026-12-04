import SchotyAPI
import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing
import XCTest
@testable import Schoty

private actor FixtureAPI: AccountAPI {
    let a: URL
    let b: URL
    private var identityOverride: String?
    private var requests: [(URL, String)] = []
    private var recordedRefresh: [(URL, String)] = []
    private var revoked: Set<URL> = []
    private var organizationPause: CheckedContinuation<[ProductOrg], Never>?

    init(_ a: URL, _ b: URL) { self.a = a; self.b = b }

    nonisolated var transport: any ClientTransport { FixtureTransport(api: self) }

    func instance(at server: URL) async throws -> String {
        if let identityOverride { return identityOverride }
        return server == a ? "instance-a" : "instance-b"
    }

    func replaceInstance() { identityOverride = "replacement" }
    /// Ends every session on one server, as revoking it from the web would.
    func revoke(_ server: URL) { revoked.insert(server) }

    func exchange(server: URL, code: String, verifier: String) async throws -> ProductTokens {
        let user = code == "alternate" ? "other-user" : "shared-user"
        return tokens(user: user, prefix: server == a ? "a" : "b")
    }

    func refresh(server: URL, token: String) async throws -> ProductTokens {
        recordedRefresh.append((server, token))
        try await Task.sleep(for: .milliseconds(30))
        if revoked.contains(server) { throw AccountError.signInRequired }
        return tokens(user: "shared-user", prefix: server == a ? "a-next" : "b-next")
    }

    private func tokens(user: String, prefix: String) -> ProductTokens {
        ProductTokens(accessToken: "\(prefix)-access-\(user)", refreshToken: "\(prefix)-refresh-\(user)",
                      tokenType: .bearer, expiresIn: 900,
                      user: .init(id: user, email: "\(user)@example.test", displayName: user, isInstanceAdmin: false))
    }

    /// Answers authenticated operations; nil means 401.
    func answer(_ operation: String, server: URL, bearer: String, path: String) async -> (any Encodable & Sendable)? {
        requests.append((server, bearer))
        guard !revoked.contains(server) else { return nil }
        switch operation {
        case "listOrganizations":
            if server == a, bearer == "a-access-shared-user" {
                let items = await withCheckedContinuation { organizationPause = $0 }
                return Components.Schemas.OrganizationPage(items: items)
            }
            return Components.Schemas.OrganizationPage(items: [org(server == a ? "A" : "B")])
        case "listProjects":
            let id = path.split(separator: "/").dropLast().last.map(String.init) ?? ""
            return Components.Schemas.ProjectPage(items: [.init(
                id: id, owningTeamId: "team", slug: "project", key: "START", name: id, visibility: ._private, version: 1,
                capabilities: .init(administer: true, mutateIssues: true, comment: true))])
        default: return ""
        }
    }

    func wasPaused() -> Bool { organizationPause != nil }
    func resumeA() {
        organizationPause?.resume(returning: [org("A")])
        organizationPause = nil
    }
    func requestCount() -> Int { requests.count }
    func refreshCount() -> Int { recordedRefresh.count }
    func used(_ server: URL, _ token: String) -> Bool { requests.contains { $0.0 == server && $0.1 == token } }

    private func org(_ title: String) -> ProductOrg {
        ProductOrg(id: title, slug: title.lowercased(), name: title, role: .member, version: 1)
    }
}

private struct FixtureTransport: ClientTransport {
    let api: FixtureAPI

    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        let bearer = request.headerFields[.authorization].map { String($0.dropFirst("Bearer ".count)) } ?? ""
        guard let value = await api.answer(operationID, server: baseURL, bearer: bearer, path: request.path ?? "") else {
            return (HTTPResponse(status: .unauthorized), nil)
        }
        if operationID == "logout" { return (HTTPResponse(status: .noContent), nil) }
        var response = HTTPResponse(status: .ok)
        response.headerFields[.contentType] = "application/json"
        return (response, HTTPBody(try JSONEncoder().encode(value)))
    }
}

@MainActor private func eventually(_ condition: () async -> Bool) async -> Bool {
    for _ in 0..<200 {
        if await condition() { return true }
        try? await Task.sleep(for: .milliseconds(10))
    }
    return false
}

private func servers() throws -> (URL, URL) {
    (try normalizeServerURL("a.example.test"), try normalizeServerURL("b.example.test"))
}

@Test @MainActor func switchingServersClearsOldContentAndRejectsDelayedResponses() async throws {
    let (a, b) = try servers()
    let api = FixtureAPI(a, b)
    let store = KeychainAccountStore(service: "schoty.tests.\(UUID())")
    let accounts = Accounts(api: api, store: store)
    let first = try await accounts.completeSignIn(server: a, instanceID: "instance-a", code: "primary", verifier: "fixture")
    let second = try await accounts.completeSignIn(server: b, instanceID: "instance-b", code: "primary", verifier: "fixture")
    let alternate = try await accounts.completeSignIn(server: a, instanceID: "instance-a", code: "alternate", verifier: "fixture")
    defer {
        for profile in [first, second, alternate] { try? store.remove(profile.id) }
    }
    #expect(try store.profiles().count == 3)
    #expect(first.id.userID == second.id.userID)
    #expect(first.id != second.id)
    #expect(first.id != alternate.id)

    let model = AccountScreenModel(accounts: accounts)
    model.select(first)
    let paused = await eventually { await api.wasPaused() }
    if !paused {
        Issue.record("First server’s organization request was not started")
        return
    }
    let firstSession = try #require(model.session)
    model.select(second)
    #expect(firstSession.isClosed)
    #expect(model.organizations.isEmpty && model.projects.isEmpty)
    #expect(await eventually { @MainActor in model.projects.map(\.id) == ["B"] })
    await api.resumeA()
    #expect(await eventually { @MainActor in model.active?.id == second.id && model.projects.map(\.id) == ["B"] })
    #expect(await api.used(b, "b-access-shared-user"))
    model.select(alternate)
    #expect(model.projects.isEmpty)
    #expect(await eventually { @MainActor in model.projects.map(\.id) == ["A"] })
    #expect(await api.used(a, "a-access-other-user"))
    await #expect(throws: CancellationError.self) { try await firstSession.organizations() }
}

@Test @MainActor func revokedSessionClearsContentAndOnlyThatAccount() async throws {
    let (a, b) = try servers()
    let api = FixtureAPI(a, b)
    let store = KeychainAccountStore(service: "schoty.tests.\(UUID())")
    let accounts = Accounts(api: api, store: store)
    let onA = try await accounts.completeSignIn(server: a, instanceID: "instance-a", code: "alternate", verifier: "fixture")
    let onB = try await accounts.completeSignIn(server: b, instanceID: "instance-b", code: "primary", verifier: "fixture")
    defer { for profile in [onA, onB] { try? store.remove(profile.id) } }

    let model = AccountScreenModel(accounts: accounts)
    model.select(onA)
    #expect(await eventually { @MainActor in model.projects.map(\.id) == ["A"] })
    await api.revoke(a)
    model.reload()
    #expect(await eventually { @MainActor in model.ended?.id == onA.id })
    #expect(model.active == nil && model.session == nil && model.organizations.isEmpty && model.projects.isEmpty)
    #expect(model.profiles.map(\.id) == [onB.id])
    #expect(try store.load(onA.id) == nil)
    #expect(try store.load(onB.id) != nil)

    model.select(onB)
    #expect(await eventually { @MainActor in model.projects.map(\.id) == ["B"] })
    #expect(model.ended?.id == onA.id)
}

/// V5-5: the widgets' snapshot belongs to one session and organization; a profile switch and
/// a logout clear it, and a late write from the previous scope is dropped.
@Test @MainActor func widgetSnapshotIsClearedOnSwitchAndLogout() async throws {
    let (a, b) = try servers()
    let api = FixtureAPI(a, b)
    let store = KeychainAccountStore(service: "schoty.tests.\(UUID())")
    let accounts = Accounts(api: api, store: store)
    let onA = try await accounts.completeSignIn(server: a, instanceID: "instance-a", code: "alternate", verifier: "fixture")
    let onB = try await accounts.completeSignIn(server: b, instanceID: "instance-b", code: "primary", verifier: "fixture")
    defer { for profile in [onA, onB] { try? store.remove(profile.id) } }
    let mine = Components.Schemas.PersonalDashboard(today: "2027-01-04", overdue: [], dueToday: [], upcoming: [], later: [],
                                                    createdByMe: [], unreadNotifications: 0)

    let model = AccountScreenModel(accounts: accounts)
    model.select(onA)
    #expect(await eventually { @MainActor in model.projects.map(\.id) == ["A"] })
    // Other tests switch accounts concurrently; selecting again makes this model's scope current.
    model.selectOrganization(try #require(model.organization))
    let scopeA = DeviceData.Scope(session: ObjectIdentifier(try #require(model.session)), org: "A")
    DeviceData.write(mine, scope: scopeA)
    #expect(WidgetSnapshotStore.read() != nil)

    model.select(onB)
    #expect(WidgetSnapshotStore.read() == nil)
    #expect(await eventually { @MainActor in model.projects.map(\.id) == ["B"] })
    DeviceData.write(mine, scope: scopeA)
    #expect(WidgetSnapshotStore.read() == nil, "a write from the previous account was kept")
    model.selectOrganization(try #require(model.organization))
    DeviceData.write(mine, scope: .init(session: ObjectIdentifier(try #require(model.session)), org: "B"))
    #expect(WidgetSnapshotStore.read() != nil)

    await model.remove(onB, locally: false)
    #expect(WidgetSnapshotStore.read() == nil)
}

@Test func refreshRotatesOnceAndReplacementServerReceivesNoCredential() async throws {
    let (a, b) = try servers()
    let api = FixtureAPI(a, b)
    let store = KeychainAccountStore(service: "schoty.tests.\(UUID())")
    let initial = Accounts(api: api, store: store)
    let profile = try await initial.completeSignIn(server: b, instanceID: "instance-b", code: "primary", verifier: "fixture")
    defer { try? store.remove(profile.id) }
    let restarted = Accounts(api: api, store: store)
    async let first = restarted.session(for: profile.id).organizations()
    async let second = restarted.session(for: profile.id).organizations()
    let result = try await (first, second)
    #expect(result.0.map(\.id) == ["B"] && result.1.map(\.id) == ["B"])
    #expect(await api.refreshCount() == 1)
    #expect(try store.load(profile.id)?.refreshToken == "b-next-refresh-shared-user")
    let before = (await api.requestCount(), await api.refreshCount())
    await api.replaceInstance()
    await #expect(throws: AccountError.differentInstance) { try await restarted.session(for: profile.id) }
    // A fresh process holds no access token; the refresh token must not leave either.
    await #expect(throws: AccountError.differentInstance) { try await Accounts(api: api, store: store).bearer(for: profile.id) }
    let after = (await api.requestCount(), await api.refreshCount())
    #expect(after == before)
}

/// Live tests against disposable Schoty servers started by `make test-ios-product`.
final class ProductSessionTests: XCTestCase {
    private func configured(_ name: String) throws -> URL {
        let address = ProcessInfo.processInfo.environment[name] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run make test-ios-product to start disposable Schoty instances.")
        return try normalizeServerURL(address)
    }

    func testRealProductPKCEExchangeRefreshAndRevoke() async throws {
        let server = try configured("SCHOTY_PRODUCT_URL")
        let browser = try await Browser(server)
        defer { browser.close() }
        // Other live tests may hold native sessions for the same account.
        let earlier = try await browser.nativeSessions()
        let (pkce, code) = try await browser.authorize()

        let api = ProductAPI()
        let store = KeychainAccountStore(service: "schoty.tests.\(UUID())")
        let accounts = Accounts(api: api, store: store)
        let instance = try await accounts.instance(at: server)
        let profile = try await accounts.completeSignIn(server: server, instanceID: instance, code: code, verifier: pkce.verifier)
        defer { try? store.remove(profile.id) }
        let session = try await accounts.session(for: profile.id)
        let orgs = try await session.organizations()
        XCTAssertEqual(orgs.map(\.name), ["Workspace"])
        let org = try XCTUnwrap(orgs.first)
        let projects = try await session.projects(org: org.id)
        XCTAssertEqual(projects.map(\.key), ["START"])

        let previous = try XCTUnwrap(store.load(profile.id))
        let relaunched = Accounts(api: api, store: store)
        _ = try await relaunched.session(for: profile.id).organizations()
        XCTAssertTrue(try store.load(profile.id)?.refreshToken != previous.refreshToken)
        try await relaunched.signOut(profile.id)
        XCTAssertTrue(try store.load(profile.id) == nil)
        let natives = try await browser.nativeSessions()
        XCTAssertEqual(Set(natives), Set(earlier))
    }

    /// Same person on two independent instances: separate Keychain entries and tokens,
    /// and revoking the session on one server from the web ends only that account.
    func testTwoServersStayIsolatedAndWebRevocationEndsOnlyThatSession() async throws {
        let serverA = try configured("SCHOTY_PRODUCT_URL")
        let serverB = try configured("SCHOTY_PRODUCT_URL_B")
        XCTAssertNotEqual(serverA, serverB)
        let store = KeychainAccountStore(service: "schoty.tests.\(UUID())")
        let accounts = Accounts(api: ProductAPI(), store: store)
        var profiles: [ServerAccount] = []
        var browsers: [Browser] = []
        var earlier: [Set<String>] = []
        defer {
            for browser in browsers { browser.close() }
            for profile in profiles { try? store.remove(profile.id) }
        }
        for server in [serverA, serverB] {
            let browser = try await Browser(server)
            browsers.append(browser)
            earlier.append(Set(try await browser.nativeSessions()))
            let (pkce, code) = try await browser.authorize()
            let instance = try await accounts.instance(at: server)
            profiles.append(try await accounts.completeSignIn(server: server, instanceID: instance, code: code, verifier: pkce.verifier))
        }
        let (onA, onB) = (profiles[0], profiles[1])
        XCTAssertEqual(onA.email, onB.email)
        XCTAssertNotEqual(onA.id.instanceID, onB.id.instanceID)
        XCTAssertEqual(Set(try store.profiles().map(\.id)), [onA.id, onB.id])
        XCTAssertNotEqual(try store.load(onA.id)?.refreshToken, try store.load(onB.id)?.refreshToken)

        let sessionA = try await accounts.session(for: onA.id)
        let sessionB = try await accounts.session(for: onB.id)
        let orgsA = try await sessionA.organizations()
        let orgsB = try await sessionB.organizations()
        let orgA = try XCTUnwrap(orgsA.first)
        let orgB = try XCTUnwrap(orgsB.first)
        XCTAssertNotEqual(orgA.id, orgB.id)
        // A's workspace ID means nothing to B's server and B's token gains no access to it.
        do {
            _ = try await sessionB.projects(org: orgA.id)
            XCTFail("Server B listed projects for server A's organization")
        } catch AccountError.response(let status) {
            XCTAssertTrue([403, 404].contains(status), "status \(status)")
        }

        let nativesA = Set(try await browsers[0].nativeSessions()).subtracting(earlier[0])
        XCTAssertEqual(nativesA.count, 1)
        let native = try XCTUnwrap(nativesA.first)
        try await browsers[0].revoke(native)
        do {
            _ = try await sessionA.organizations()
            XCTFail("A revoked session still read data")
        } catch AccountError.signInRequired {}
        XCTAssertNil(try store.load(onA.id))
        let stillB = try await sessionB.organizations()
        XCTAssertEqual(stillB.map(\.id), [orgB.id])
        XCTAssertNotNil(try store.load(onB.id))
        let nativesB = Set(try await browsers[1].nativeSessions()).subtracting(earlier[1])
        XCTAssertEqual(nativesB.count, 1)
        try await accounts.signOut(onB.id)
        let remainingB = Set(try await browsers[1].nativeSessions()).subtracting(earlier[1])
        XCTAssertTrue(remainingB.isEmpty)
    }
}

/// A cookie session standing in for the system browser during native consent.
private struct Browser {
    let server: URL
    private let session = URLSession(configuration: .ephemeral)
    private var origin: String { server.absoluteString.replacingOccurrences(of: server.path, with: "") }

    init(_ server: URL) async throws {
        self.server = server
        let login = try await post("auth/login", ["email": "simulator@example.test", "password": "simulator fixture password"])
        XCTAssertEqual(login.statusCode, 200)
    }

    func close() { session.invalidateAndCancel() }

    func authorize() async throws -> (PKCE, String) {
        let pkce = PKCE.random()
        let answer = try await post("auth/authorize", [
            "clientId": "schoty-ios", "redirectUri": "schoty://auth/callback", "codeChallenge": pkce.challenge,
            "codeChallengeMethod": "S256", "state": pkce.state,
        ])
        XCTAssertEqual(answer.statusCode, 200)
        let redirect = try XCTUnwrap(try JSONSerialization.jsonObject(with: answer.data) as? [String: String])
        let callback = try XCTUnwrap(URL(string: redirect["redirectTo", default: ""]))
        return (pkce, try parseCallback(callback, expectedState: pkce.state))
    }

    func nativeSessions() async throws -> [String] {
        let (data, response) = try await session.data(from: server.appending(path: "me/sessions"))
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let items = try XCTUnwrap(body["items"] as? [[String: Any]])
        return items.filter { $0["kind"] as? String == "native" }.compactMap { $0["id"] as? String }
    }

    func revoke(_ id: String) async throws {
        var request = URLRequest(url: server.appending(path: "me/sessions/\(id)"))
        request.httpMethod = "DELETE"
        request.setValue(origin, forHTTPHeaderField: "Origin")
        let (_, response) = try await session.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
    }

    private func post(_ path: String, _ fields: [String: String]) async throws -> (data: Data, statusCode: Int) {
        var request = URLRequest(url: server.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.httpBody = try JSONEncoder().encode(fields)
        let (data, response) = try await session.data(for: request)
        return (data, try XCTUnwrap(response as? HTTPURLResponse).statusCode)
    }
}
