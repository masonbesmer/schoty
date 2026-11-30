import AtlasAPI
import Foundation
import Testing
import XCTest
@testable import Atlas

private actor FixtureAPI: AccountAPI {
    let a: URL
    let b: URL
    private var identityOverride: String?
    private var requests: [(URL, String)] = []
    private var recordedRefresh: [(URL, String)] = []
    private var organizationPause: CheckedContinuation<[ProductOrg], Never>?

    init(_ a: URL, _ b: URL) { self.a = a; self.b = b }

    func instance(at server: URL) async throws -> String {
        if let identityOverride { return identityOverride }
        return server == a ? "instance-a" : "instance-b"
    }

    func replaceInstance() { identityOverride = "replacement" }

    func exchange(server: URL, code: String, verifier: String) async throws -> ProductTokens {
        let user = code == "alternate" ? "other-user" : "shared-user"
        return tokens(user: user, prefix: server == a ? "a" : "b")
    }

    func refresh(server: URL, token: String) async throws -> ProductTokens {
        recordedRefresh.append((server, token))
        try await Task.sleep(for: .milliseconds(30))
        return tokens(user: "shared-user", prefix: server == a ? "a-next" : "b-next")
    }

    private func tokens(user: String, prefix: String) -> ProductTokens {
        ProductTokens(accessToken: "\(prefix)-access-\(user)", refreshToken: "\(prefix)-refresh-\(user)",
                      tokenType: .bearer, expiresIn: 900,
                      user: .init(id: user, email: "\(user)@example.test", displayName: user, isInstanceAdmin: false))
    }

    func organizations(server: URL, bearer: String) async throws -> [ProductOrg] {
        requests.append((server, bearer))
        if server == a, bearer == "a-access-shared-user" {
            return await withCheckedContinuation { organizationPause = $0 }
        }
        return [org(server == a ? "A" : "B")]
    }

    func projects(server: URL, bearer: String, org: String) async throws -> [ProductProject] {
        requests.append((server, bearer))
        return [.init(id: org, owningTeamId: "team", slug: "project", key: "START", name: org,
                      visibility: ._private, version: 1, capabilities: .init(administer: true, mutateIssues: true, comment: true))]
    }

    func logout(server: URL, bearer: String) async throws { requests.append((server, bearer)) }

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

@MainActor private func eventually(_ condition: () async -> Bool) async -> Bool {
    for _ in 0..<200 {
        if await condition() { return true }
        try? await Task.sleep(for: .milliseconds(10))
    }
    return false
}

@Test @MainActor func switchingServersClearsOldContentAndRejectsDelayedResponses() async throws {
    let a = try normalizeServerURL("a.example.test")
    let b = try normalizeServerURL("b.example.test")
    let api = FixtureAPI(a, b)
    let store = KeychainAccountStore(service: "atlas.tests.\(UUID())")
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
        Issue.record("First server’s project request was not started")
        return
    }
    model.select(second)
    #expect(model.organizations.isEmpty && model.projects.isEmpty)
    #expect(await eventually { @MainActor in model.projects.map(\.id) == ["B"] })
    await api.resumeA()
    #expect(await eventually { @MainActor in model.active?.id == second.id && model.projects.map(\.id) == ["B"] })
    #expect(await api.used(b, "b-access-shared-user"))
    model.select(alternate)
    #expect(model.projects.isEmpty)
    #expect(await eventually { @MainActor in model.projects.map(\.id) == ["A"] })
    #expect(await api.used(a, "a-access-other-user"))
}

@Test func refreshRotatesOnceAndReplacementServerReceivesNoCredential() async throws {
    let a = try normalizeServerURL("a.example.test")
    let b = try normalizeServerURL("b.example.test")
    let api = FixtureAPI(a, b)
    let store = KeychainAccountStore(service: "atlas.tests.\(UUID())")
    let initial = Accounts(api: api, store: store)
    let profile = try await initial.completeSignIn(server: b, instanceID: "instance-b", code: "primary", verifier: "fixture")
    defer { try? store.remove(profile.id) }
    let restarted = Accounts(api: api, store: store)
    async let first = restarted.organizations(for: profile.id)
    async let second = restarted.organizations(for: profile.id)
    let result = try await (first, second)
    #expect(result.0.map(\.id) == ["B"] && result.1.map(\.id) == ["B"])
    #expect(await api.refreshCount() == 1)
    #expect(try store.load(profile.id)?.refreshToken == "b-next-refresh-shared-user")
    let before = await api.requestCount()
    await api.replaceInstance()
    await #expect(throws: AccountError.differentInstance) { try await restarted.organizations(for: profile.id) }
    #expect(await api.requestCount() == before)
}

final class ProductSessionTests: XCTestCase {
    func testRealProductPKCEExchangeRefreshAndRevoke() async throws {
        let address = try XCTUnwrap(ProcessInfo.processInfo.environment["ATLAS_PRODUCT_URL"] ?? "unconfigured")
        try XCTSkipIf(address == "unconfigured", "Run make test-ios-product to start a disposable Atlas instance.")
        let server = try normalizeServerURL(address)
        let pkce = PKCE.random()
        let browser = URLSession(configuration: .ephemeral)
        defer { browser.invalidateAndCancel() }

        let login = try await browserPost(browser, server, address, "auth/login", [
            "email": "simulator@example.test", "password": "simulator fixture password",
        ])
        XCTAssertEqual(login.statusCode, 200)
        let answer = try await browserPost(browser, server, address, "auth/authorize", [
            "clientId": "atlas-ios", "redirectUri": "atlas://auth/callback", "codeChallenge": pkce.challenge,
            "codeChallengeMethod": "S256", "state": pkce.state,
        ])
        XCTAssertEqual(answer.statusCode, 200)
        let redirect = try XCTUnwrap(try JSONSerialization.jsonObject(with: answer.data) as? [String: String])
        let callback = try XCTUnwrap(URL(string: redirect["redirectTo", default: ""]))
        let code = try parseCallback(callback, expectedState: pkce.state)

        let api = ProductAPI()
        let store = KeychainAccountStore(service: "atlas.tests.\(UUID())")
        let accounts = Accounts(api: api, store: store)
        let instance = try await accounts.instance(at: server)
        let profile = try await accounts.completeSignIn(server: server, instanceID: instance, code: code, verifier: pkce.verifier)
        defer { try? store.remove(profile.id) }
        let orgs = try await accounts.organizations(for: profile.id)
        XCTAssertEqual(orgs.map(\.name), ["Workspace"])
        let org = try XCTUnwrap(orgs.first)
        let projects = try await accounts.projects(for: profile.id, org: org.id)
        XCTAssertEqual(projects.map(\.key), ["START"])

        let previous = try XCTUnwrap(store.load(profile.id))
        let relaunched = Accounts(api: api, store: store)
        _ = try await relaunched.organizations(for: profile.id)
        XCTAssertTrue(try store.load(profile.id)?.refreshToken != previous.refreshToken)
        try await relaunched.signOut(profile.id)
        XCTAssertTrue(try store.load(profile.id) == nil)
        let (sessionData, response) = try await browser.data(from: server.appending(path: "me/sessions"))
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let sessions = try XCTUnwrap(try JSONSerialization.jsonObject(with: sessionData) as? [String: Any])
        let items = try XCTUnwrap(sessions["items"] as? [[String: Any]])
        XCTAssertFalse(items.contains(where: { $0["kind"] as? String == "native" }))
    }

    private func browserPost(_ session: URLSession, _ server: URL, _ origin: String, _ path: String,
                             _ fields: [String: String]) async throws -> (data: Data, statusCode: Int) {
        var request = URLRequest(url: server.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.httpBody = try JSONEncoder().encode(fields)
        let (data, response) = try await session.data(for: request)
        return (data, try XCTUnwrap(response as? HTTPURLResponse).statusCode)
    }
}
