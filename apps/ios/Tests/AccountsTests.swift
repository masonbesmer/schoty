import ActivityKit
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
    /// Operation, server and bearer of every authenticated request, in order.
    private(set) var calls: [(operation: String, server: URL, bearer: String)] = []
    /// `Instance.pushEnabled` as served; nil omits the field.
    var pushSupport: Bool?
    /// Status `removePushDevice` answers with.
    var removeStatus = 204

    func setPushSupport(_ value: Bool?) { pushSupport = value }
    func setRemoveStatus(_ value: Int) { removeStatus = value }
    /// Server B also has organization B2.
    var secondOrganization = false
    func addSecondOrganization() { secondOrganization = true }
    /// Organizations require two-factor and the caller is not enrolled.
    var twoFactorRefused = false
    func setTwoFactorRefused(_ value: Bool) { twoFactorRefused = value }
    /// Status `listOrganizations` fails with; nil answers.
    var organizationsFailure: Int?
    func setOrganizationsFailure(_ value: Int?) { organizationsFailure = value }

    init(_ a: URL, _ b: URL) { self.a = a; self.b = b }

    nonisolated var transport: any ClientTransport { FixtureTransport(api: self) }

    func instance(at server: URL) async throws -> String {
        if let identityOverride { return identityOverride }
        return server == a ? "instance-a" : "instance-b"
    }

    func replaceInstance() { identityOverride = "replacement" }
    func reportInstance(_ id: String) { identityOverride = id }
    private(set) var exchanges = 0
    /// Ends every session on one server, as revoking it from the web would.
    func revoke(_ server: URL) { revoked.insert(server) }

    func exchange(server: URL, code: String, verifier: String) async throws -> ProductTokens {
        exchanges += 1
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
        calls.append((operation, server, bearer))
        guard !revoked.contains(server) else { return nil }
        switch operation {
        case "getInstance":
            return Components.Schemas.Instance(instanceId: server == a ? "instance-a" : "instance-b", setupRequired: false,
                                               version: "test", passkeysAvailable: false, pushEnabled: pushSupport)
        case "registerPushDevice": return FixtureStatus(code: 204)
        case "removePushDevice": return FixtureStatus(code: removeStatus)
        case "markNotification":
            // Only organizations of this server know the notification.
            let parts = path.split(separator: "/").map(String.init)
            guard let org = parts.firstIndex(of: "orgs").map({ parts[$0 + 1] }), (server == a ? ["A"] : ["B", "B2"]).contains(org) else {
                return FixtureStatus(code: 404)
            }
            return Components.Schemas.Notification(id: "n", kind: .assigned, issueId: "i", issueKey: "KEY-\(org)", issueTitle: "T",
                                                   actorId: "u", actorName: "U", createdAt: .now)
        case "listOrganizations":
            if let organizationsFailure { return FixtureStatus(code: organizationsFailure) }
            if server == a, bearer == "a-access-shared-user" {
                let items = await withCheckedContinuation { organizationPause = $0 }
                return Components.Schemas.OrganizationPage(items: items)
            }
            return Components.Schemas.OrganizationPage(items: server == a ? [org("A")] : [org("B")] + (secondOrganization ? [org("B2")] : []))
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
        ProductOrg(id: title, slug: title.lowercased(), name: title, role: .member, version: 1,
                   requireTwoFactor: twoFactorRefused ? true : nil, callerCompliant: twoFactorRefused ? false : nil)
    }
}

/// A response without a body.
private struct FixtureStatus: Encodable, Sendable { let code: Int }

private struct FixtureTransport: ClientTransport {
    let api: FixtureAPI

    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        let bearer = request.headerFields[.authorization].map { String($0.dropFirst("Bearer ".count)) } ?? ""
        guard let value = await api.answer(operationID, server: baseURL, bearer: bearer, path: request.path ?? "") else {
            return (HTTPResponse(status: .unauthorized), nil)
        }
        if operationID == "logout" { return (HTTPResponse(status: .noContent), nil) }
        if let status = value as? FixtureStatus {
            guard status.code >= 400 else { return (HTTPResponse(status: .init(code: status.code)), nil) }
            var response = HTTPResponse(status: .init(code: status.code))
            response.headerFields[.contentType] = "application/problem+json"
            let problem = #"{"type":"about:blank","title":"fixture","status":\#(status.code),"code":"fixture","requestId":"r"}"#
            return (response, HTTPBody(problem))
        }
        var response = HTTPResponse(status: .ok)
        response.headerFields[.contentType] = "application/json"
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return (response, HTTPBody(try encoder.encode(value)))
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

/// Model tests touch the device's widget snapshot and Live Activities, so they run in
/// the serialized `DeviceStateTests` suite.
extension DeviceStateTests {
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

@Test func instanceSavedUnderAnotherAddressIsRefused() async throws {
    let (a, b) = try servers()
    let api = FixtureAPI(a, b)
    let store = KeychainAccountStore(service: "schoty.tests.\(UUID())")
    let accounts = Accounts(api: api, store: store)
    let onA = try await accounts.completeSignIn(server: a, instanceID: "instance-a", code: "primary", verifier: "fixture")
    defer { try? store.remove(onA.id) }
    // Server B now reports instance A (another address for the same installation).
    await api.reportInstance("instance-a")
    await #expect(throws: AccountError.instanceSavedElsewhere) {
        try await accounts.completeSignIn(server: b, instanceID: "instance-a", code: "alternate", verifier: "fixture")
    }
    #expect(await api.exchanges == 1) // refused before the code was exchanged
    #expect(try store.profiles().map(\.id) == [onA.id])
    // Another user on the same address is still fine.
    let other = try await accounts.completeSignIn(server: a, instanceID: "instance-a", code: "alternate", verifier: "fixture")
    defer { try? store.remove(other.id) }
    #expect(try store.profiles().count == 2)
}

/// Live tests against disposable Schoty servers started by `task test-ios-product`.
final class ProductSessionTests: XCTestCase {
    private func configured(_ name: String) throws -> URL {
        let address = ProcessInfo.processInfo.environment[name] ?? "unconfigured"
        try XCTSkipIf(address == "unconfigured", "Run task test-ios-product to start disposable Schoty instances.")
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

/// V5-5: push tokens, tapped pushes, widget snapshot and Live Activities against the account
/// model. In `DeviceStateTests` (serialized) because they share the device's snapshot,
/// Live Activities and push token.
extension DeviceStateTests {
    private struct Fixture {
        let api: FixtureAPI
        let store: KeychainAccountStore
        let accounts: Accounts
        let onA: ServerAccount
        let onB: ServerAccount
        let a: URL
        let b: URL
    }

    private func fixture() async throws -> Fixture {
        let (a, b) = try servers()
        let api = FixtureAPI(a, b)
        let store = KeychainAccountStore(service: "schoty.tests.\(UUID())")
        let accounts = Accounts(api: api, store: store)
        let onA = try await accounts.completeSignIn(server: a, instanceID: "instance-a", code: "alternate", verifier: "fixture")
        let onB = try await accounts.completeSignIn(server: b, instanceID: "instance-b", code: "primary", verifier: "fixture")
        return Fixture(api: api, store: store, accounts: accounts, onA: onA, onB: onB, a: a, b: b)
    }

    private func open(_ model: AccountScreenModel, _ account: ServerAccount, org: String) async -> Bool {
        model.select(account)
        return await eventually { @MainActor in model.organization?.id == org && !model.projects.isEmpty }
    }

    private static let mine = Components.Schemas.PersonalDashboard(today: "2027-01-04", overdue: [], dueToday: [], upcoming: [], later: [],
                                                                   createdByMe: [], unreadNotifications: 0)

    @Test func removeUnregistersThePushTokenBeforeLogout() async throws {
        let f = try await fixture()
        defer { for p in [f.onA, f.onB] { try? f.store.remove(p.id) }; PushCenter.shared.deviceToken = nil }
        PushCenter.shared.deviceToken = "abcd"
        let model = AccountScreenModel(accounts: f.accounts)
        #expect(await open(model, f.onA, org: "A"))

        await model.remove(f.onA, locally: false)
        let onA = await f.api.calls.filter { $0.server == f.a }
        let removal = try #require(onA.firstIndex { $0.operation == "removePushDevice" })
        let logout = try #require(onA.firstIndex { $0.operation == "logout" })
        #expect(removal < logout)
        #expect(onA[removal].bearer == "a-access-other-user")
        #expect(model.pendingRemoval == nil && model.active == nil)
        #expect(try f.store.load(f.onA.id) == nil)

        // Forgetting locally unregisters too, with B's own credential, and sends no logout.
        await model.remove(f.onB, locally: true)
        let onB = await f.api.calls.filter { $0.server == f.b }
        #expect(onB.contains { $0.operation == "removePushDevice" && $0.bearer == "b-access-shared-user" })
        #expect(!onB.contains { $0.operation == "logout" })
        #expect(try f.store.load(f.onB.id) == nil)
    }

    @Test func failedUnregisterAsksBeforeRemoving() async throws {
        let f = try await fixture()
        defer { for p in [f.onA, f.onB] { try? f.store.remove(p.id) }; PushCenter.shared.deviceToken = nil }
        PushCenter.shared.deviceToken = "abcd"
        let model = AccountScreenModel(accounts: f.accounts)

        await f.api.setRemoveStatus(500)
        await model.remove(f.onB, locally: true)
        #expect(model.pendingRemoval?.account.id == f.onB.id)
        #expect(try f.store.load(f.onB.id) != nil, "the account was removed although the token was not")
        await model.remove(f.onB, locally: true, keepingPushToken: true)
        #expect(model.pendingRemoval == nil)
        #expect(try f.store.load(f.onB.id) == nil)

        // Already gone on the server counts as removed.
        await f.api.setRemoveStatus(404)
        await model.remove(f.onA, locally: true)
        #expect(model.pendingRemoval == nil)
        #expect(try f.store.load(f.onA.id) == nil)
    }

    @Test func pushOpensOnlyItsOwnAccountAndOrganization() async throws {
        let f = try await fixture()
        defer { for p in [f.onA, f.onB] { try? f.store.remove(p.id) } }
        await f.api.addSecondOrganization()
        let model = AccountScreenModel(accounts: f.accounts)
        #expect(await open(model, f.onB, org: "B"))
        let sessionB = try #require(model.session)
        DeviceData.write(Self.mine, scope: IssueAPI(session: sessionB, org: "B").scope, session: ObjectIdentifier(sessionB))
        #expect(WidgetSnapshotStore.read() != nil)

        // Instance A while B is active: A opens in organization A, and B's snapshot goes.
        await model.open(PushPayload(instance: "instance-a", org: "A", notification: "n"))
        #expect(model.active?.id == f.onA.id)
        #expect(await eventually { @MainActor in model.organization?.id == "A" && !model.projects.isEmpty })
        let request = try #require(model.openRequest)
        #expect(request.key == "KEY-A" && request.account == f.onA.id && request.org == "A")
        let sessionA = try #require(model.session)
        #expect(request.matches(IssueAPI(session: sessionA, org: "A")))
        #expect(!request.matches(IssueAPI(session: sessionA, org: "B")))
        #expect(WidgetSnapshotStore.read() == nil)

        // Another account takes over: the request is dropped, not opened there.
        #expect(await open(model, f.onB, org: "B"))
        #expect(model.openRequest == nil)

        // An organization the account does not know: nothing opens, B stays, the person is told.
        await model.open(PushPayload(instance: "instance-a", org: "Z", notification: "n"))
        #expect(model.active?.id == f.onB.id && model.organization?.id == "B")
        #expect(model.openRequest == nil && model.notice != nil)
        model.dismissNotice()

        // The same account's other organization: switch organization only.
        await model.open(PushPayload(instance: "instance-b", org: "B2", notification: "n"))
        #expect(model.active?.id == f.onB.id && model.organization?.id == "B2")
        #expect(model.openRequest?.key == "KEY-B2")
        #expect(await eventually { @MainActor in !model.projects.isEmpty })

        // An installation not saved here: ignored, no request, nothing shown.
        let before = await f.api.calls.count
        await model.open(PushPayload(instance: "instance-z", org: "B", notification: "n"))
        #expect(await f.api.calls.count == before)
        #expect(model.notice == nil && model.organization?.id == "B2")
    }

    @Test func pushSupportComesFromTheInstance() async throws {
        let f = try await fixture()
        defer { for p in [f.onA, f.onB] { try? f.store.remove(p.id) } }
        let model = AccountScreenModel(accounts: f.accounts)
        await f.api.setPushSupport(true)
        #expect(await open(model, f.onA, org: "A"))
        #expect(model.pushEnabled == true)
        await f.api.setPushSupport(nil) // An older server without the field.
        #expect(await open(model, f.onA, org: "A"))
        #expect(model.pushEnabled == false)
    }

    @Test func snapshotSurvivesTheSameScopeAndIsClearedOnSwitchAndLogout() async throws {
        let f = try await fixture()
        defer { for p in [f.onA, f.onB] { try? f.store.remove(p.id) } }
        let model = AccountScreenModel(accounts: f.accounts)
        #expect(await open(model, f.onA, org: "A"))
        let first = try #require(model.session)
        DeviceData.write(Self.mine, scope: IssueAPI(session: first, org: "A").scope, session: ObjectIdentifier(first))
        #expect(WidgetSnapshotStore.read() != nil)

        // A relaunch (new model and session) of the same account and organization keeps it.
        let relaunched = AccountScreenModel(accounts: f.accounts)
        #expect(await open(relaunched, f.onA, org: "A"))
        #expect(WidgetSnapshotStore.read() != nil)
        // A late write from the earlier session of the same scope is dropped.
        WidgetSnapshotStore.clear()
        DeviceData.write(Self.mine, scope: IssueAPI(session: first, org: "A").scope, session: ObjectIdentifier(first))
        #expect(WidgetSnapshotStore.read() == nil)
        let second = try #require(relaunched.session)
        DeviceData.write(Self.mine, scope: IssueAPI(session: second, org: "A").scope, session: ObjectIdentifier(second))
        #expect(WidgetSnapshotStore.read() != nil)

        #expect(await open(relaunched, f.onB, org: "B"))
        #expect(WidgetSnapshotStore.read() == nil, "another account's workspace kept the snapshot")
        let sessionB = try #require(relaunched.session)
        DeviceData.write(Self.mine, scope: IssueAPI(session: sessionB, org: "B").scope, session: ObjectIdentifier(sessionB))
        await relaunched.remove(f.onB, locally: false)
        #expect(WidgetSnapshotStore.read() == nil)
    }

    @Test func twoFactorRefusalRemovesTheScopesWidgetSnapshotAndLiveActivities() async throws {
        let f = try await fixture()
        defer { for p in [f.onA, f.onB] { try? f.store.remove(p.id) } }
        let model = AccountScreenModel(accounts: f.accounts)
        #expect(await open(model, f.onB, org: "B"))
        let session = try #require(model.session)
        let scope = IssueAPI(session: session, org: "B").scope
        DeviceData.write(Self.mine, scope: scope, session: ObjectIdentifier(session))
        #expect(WidgetSnapshotStore.read() != nil)
        let activity = try Activity.request(
            attributes: AgentRunAttributes(scope: scope, runID: UUID().uuidString, issueKey: "K-1", pipelineName: "P"),
            content: ActivityContent(state: .init(state: "running", stagesDone: 0, stagesTotal: 1, updatedAt: .now), staleDate: nil))

        await f.api.setTwoFactorRefused(true)
        await model.twoFactorRevoked()
        #expect(model.twoFactorRequired && model.projects.isEmpty)
        #expect(WidgetSnapshotStore.read() == nil, "the refused organization's snapshot stayed on the widgets")
        #expect(await eventually { @MainActor in activity.activityState != .active })
        // A late write from the refused workspace is dropped.
        DeviceData.write(Self.mine, scope: scope, session: ObjectIdentifier(session))
        #expect(WidgetSnapshotStore.read() == nil)

        // Opening the organization while it still refuses removes nothing new and opens nothing.
        model.selectOrganization(try #require(model.organization))
        #expect(model.twoFactorRequired && model.projects.isEmpty && WidgetSnapshotStore.read() == nil)
    }

    @Test func streamRefusalHidesTheWorkspaceUntilTheOrganizationIsReadAgain() async throws {
        let f = try await fixture()
        defer { for p in [f.onA, f.onB] { try? f.store.remove(p.id) } }
        let model = AccountScreenModel(accounts: f.accounts)
        #expect(await open(model, f.onB, org: "B"))

        // The stream reports the refusal, and reading the organization fails: still refused.
        await f.api.setOrganizationsFailure(500)
        await model.twoFactorRevoked()
        #expect(model.twoFactorRequired && model.projects.isEmpty)

        // Back in the foreground the read succeeds; enrolled meanwhile, the workspace returns.
        await f.api.setOrganizationsFailure(nil)
        await model.foreground()
        #expect(await eventually { @MainActor in !model.twoFactorRequired && !model.projects.isEmpty })
    }

    @Test func liveActivitiesEndOnSwitchAndLogoutButSurviveTheSameScope() async throws {
        let f = try await fixture()
        defer { for p in [f.onA, f.onB] { try? f.store.remove(p.id) } }
        func start(_ scope: DataScope) throws -> Activity<AgentRunAttributes> {
            try Activity.request(attributes: AgentRunAttributes(scope: scope, runID: UUID().uuidString, issueKey: "K-1", pipelineName: "P"),
                                 content: ActivityContent(state: .init(state: "running", stagesDone: 0, stagesTotal: 1, updatedAt: .now), staleDate: nil))
        }
        let model = AccountScreenModel(accounts: f.accounts)
        #expect(await open(model, f.onA, org: "A"))
        let onA = try start(IssueAPI(session: try #require(model.session), org: "A").scope)

        let relaunched = AccountScreenModel(accounts: f.accounts)
        #expect(await open(relaunched, f.onA, org: "A"))
        try await Task.sleep(for: .milliseconds(300))
        #expect(onA.activityState == .active, "a relaunch of the same scope ended the Live Activity")

        #expect(await open(relaunched, f.onB, org: "B"))
        #expect(await eventually { @MainActor in onA.activityState != .active })

        let onB = try start(IssueAPI(session: try #require(relaunched.session), org: "B").scope)
        await relaunched.remove(f.onB, locally: false)
        #expect(await eventually { @MainActor in onB.activityState != .active })
    }

    @Test func snapshotHoldsTheFirstEightOfEachList() {
        func issues(_ prefix: String, _ count: Int) -> [Schoty.Issue] {
            (1...count).map { n in
                Schoty.Issue(id: "\(prefix)\(n)", projectId: "p", key: "\(prefix)-\(n)", number: Int64(n), title: "T", _type: "task", status: "todo",
                      priority: .none, dueDate: "2027-01-0\(n % 9 + 1)", createdAt: .now, updatedAt: .now, version: 1,
                      description: .init(_type: .doc, schemaVersion: 1, content: []), assigneeIds: [], labelIds: [])
            }
        }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let dashboard = Components.Schemas.PersonalDashboard(today: "2027-01-04", overdue: issues("O", 3), dueToday: issues("T", 2),
                                                             upcoming: issues("U", 5), later: issues("L", 4), createdByMe: issues("C", 2),
                                                             unreadNotifications: 0)
        let snapshot = DeviceData.snapshot(dashboard, now: now)
        #expect(snapshot.updatedAt == now)
        #expect(snapshot.myWork.map(\.key) == ["O-1", "O-2", "O-3", "T-1", "T-2", "U-1", "U-2", "U-3"])
        #expect(snapshot.upcoming.map(\.key) == ["O-1", "O-2", "O-3", "T-1", "T-2", "U-1", "U-2", "U-3"])
        let few = DeviceData.snapshot(.init(today: "2027-01-04", overdue: [], dueToday: [], upcoming: issues("U", 1), later: issues("L", 2),
                                            createdByMe: [], unreadNotifications: 0), now: now)
        #expect(few.myWork.map(\.key) == ["U-1", "L-1", "L-2"])
        #expect(few.upcoming.map(\.key) == ["U-1"])
        #expect(few.myWork.first?.dueDate == "2027-01-02" && few.myWork.first?.title == "T")
    }
}
