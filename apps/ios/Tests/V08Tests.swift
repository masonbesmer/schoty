import AppIntents
import Foundation
import HTTPTypes
import OpenAPIRuntime
import SchotyAPI
import Testing
import UIKit
@testable import Schoty

/// V8-5: references, tolerant decoding and App Intents through their `perform()`.

private let issueJSON = #"""
{"id":"i1","projectId":"p1","key":"CORE-1","number":1,"title":"Readable","type":"task","status":"todo","priority":"%@",
 "createdAt":"2026-12-04T10:00:00Z","updatedAt":"2026-12-04T10:00:00Z","version":1,
 "description":{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph"}]},"assigneeIds":[],"labelIds":[]}
"""#

private func viewJSON(_ name: String, grouping: String) -> String {
    #"{"id":"\#(name)","name":"\#(name)","ownerId":"u","scope":"workspace","version":1,"canEdit":true,"projectDefault":false,"display":{"layout":"board","grouping":"\#(grouping)","columns":[]}}"#
}

/// One server: answers by operation, records what was asked.
private actor IntentServer: AccountAPI {
    let url: URL
    private(set) var calls: [(operation: String, path: String, idempotencyKey: String?)] = []
    /// `priority` of the issue served, so a test can send a value this app does not know.
    var priority = "none"
    /// The account still belongs to the scoped workspace.
    var member = true
    init(_ url: URL) { self.url = url }
    func leave() { member = false }

    nonisolated var transport: any ClientTransport { Transport(server: self) }
    func setPriority(_ value: String) { priority = value }

    func instance(at server: URL) async throws -> String { "instance-a" }
    func exchange(server: URL, code: String, verifier: String) async throws -> ProductTokens { tokens() }
    func refresh(server: URL, token: String) async throws -> ProductTokens { tokens() }
    private func tokens() -> ProductTokens {
        ProductTokens(accessToken: "access", refreshToken: "refresh", tokenType: .bearer, expiresIn: 900,
                      user: .init(id: "user", email: "user@example.test", displayName: "User", isInstanceAdmin: false))
    }

    func answer(_ operation: String, _ request: HTTPRequest) -> (Int, String) {
        calls.append((operation, request.path ?? "", request.headerFields[HTTPField.Name("Idempotency-Key")!]))
        let path = request.path ?? ""
        switch operation {
        case "listWorkspaces":
            return (200, member ? #"{"items":[{"id":"workspace-1","slug":"o","name":"Workspace","role":"member","version":1}]}"# : #"{"items":[]}"#)
        case "listProjects":
            return (200, #"{"items":[{"id":"p1","slug":"core","key":"CORE","name":"Core","visibility":"private","version":1,"capabilities":{"administer":false,"mutateIssues":true,"comment":true}}]}"#)
        case "getIssueByKey":
            return path.hasSuffix("/CORE-1") ? (200, String(format: issueJSON, priority))
                : (404, #"{"type":"about:blank","title":"Not found","status":404,"code":"not_found","requestId":"r"}"#)
        case "createIssue": return (201, String(format: issueJSON, "none").replacingOccurrences(of: "CORE-1", with: "CORE-2"))
        case "/workspaces/workspace-1/views":
            return (200, #"{"items":[\#(viewJSON("Known", grouping: "status")),\#(viewJSON("Future", grouping: "swimlane"))]}"#)
        default: return (500, "")
        }
    }

    private struct Transport: ClientTransport {
        let server: IntentServer
        func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
            let (status, json) = await server.answer(operationID, request)
            var response = HTTPResponse(status: .init(code: status))
            response.headerFields[.contentType] = status >= 400 ? "application/problem+json" : "application/json"
            return (response, HTTPBody(json))
        }
    }
}

@Test func backgroundImagesAreDecodedAtScreenSize() throws {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let png = UIGraphicsImageRenderer(size: CGSize(width: 4096, height: 2048), format: format).pngData { context in
        UIColor.red.setFill()
        context.fill(CGRect(x: 0, y: 0, width: 4096, height: 2048))
    }
    let image = try #require(downsample(png, maxPixels: 1000))
    #expect(image.cgImage?.width == 1000 && image.cgImage?.height == 500)
    #expect(downsample(Data("not an image".utf8), maxPixels: 1000) == nil)
}

@Test @MainActor func onlyServerResponsesThatDoNotDecodeSayTheServerIsNewer() {
    let decoding = DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "local"))
    #expect(describe(decoding) != newerServerMessage)
    #expect(describe(NewerServerResponse()) == newerServerMessage)
}

@Test func referencesListReadableAndUnavailableOnceEach() throws {
    let json = #"""
    {"type":"doc","schemaVersion":1,"content":[{"type":"paragraph","content":[
      {"type":"issueRef","attrs":{"id":"a","key":"OPS-3","title":"Rotate keys","statusName":"Backlog","statusCategory":"backlog"}},
      {"type":"text","text":"Unavailable reference"},
      {"type":"issueRef","attrs":{"id":"a","key":"OPS-3","title":"Rotate keys","statusName":"Backlog"}},
      {"type":"text","text":"Unavailable reference"}]}]}
    """#
    let doc = try RichText.doc(Data(json.utf8))
    #expect(RichText.references(doc) == [.issue(id: "a", key: "OPS-3", title: "Rotate keys", status: "Backlog"), .unavailable])
    #expect(String(RichText.attributed(doc).characters).hasPrefix("OPS-3 Rotate keys (Backlog)Unavailable reference"))
}

extension DeviceStateTests {
    private struct IntentFixture {
        let server: IntentServer
        let store: KeychainAccountStore
        let model: AccountScreenModel
        let account: ServerAccount
    }

    /// A signed-in account; `scoped` saves it as the account intents act for.
    private func intentFixture(scoped: Bool = true) async throws -> IntentFixture {
        let url = try normalizeServerURL("intents.example.test")
        let server = IntentServer(url)
        let store = KeychainAccountStore(service: "schoty.tests.\(UUID())")
        let accounts = Accounts(api: server, store: store)
        let account = try await accounts.completeSignIn(server: url, instanceID: "instance-a", code: "c", verifier: "v")
        let model = AccountScreenModel(accounts: accounts)
        IntentHost.model = model
        AccountScreenModel.intentScope = scoped ? IntentScope(account: account.id, workspace: "workspace-1") : nil
        return IntentFixture(server: server, store: store, model: model, account: account)
    }

    private func cleanUp(_ f: IntentFixture) {
        try? f.store.remove(f.account.id)
        AccountScreenModel.intentScope = nil
    }

    @Test func openMyWorkOpensTheScopedAccountsMyWork() async throws {
        let f = try await intentFixture()
        defer { cleanUp(f) }
        _ = try await OpenMyWorkIntent().perform()
        let request = try #require(f.model.openRequest)
        #expect(request.key == nil && request.account == f.account.id && request.workspace == "workspace-1")
        #expect(f.model.active?.id == f.account.id)
    }

    @Test func openIssueOpensAReadableKeyAndIsNeutralOtherwise() async throws {
        let f = try await intentFixture()
        defer { cleanUp(f) }
        let intent = OpenIssueIntent()
        intent.key = " core-1 "
        _ = try await intent.perform()
        #expect(f.model.openRequest?.key == "CORE-1")

        f.model.openedIssue()
        intent.key = "SECRET-9"
        await #expect(throws: IntentFailure.issueNotAvailable) { _ = try await intent.perform() }
        #expect(f.model.openRequest == nil)
        #expect(IntentFailure.issueNotAvailable.localizedStringResource.key == "That issue was not found or is not available.")
    }

    @Test func intentsRefuseWithoutASignedInAccount() async throws {
        let f = try await intentFixture(scoped: false)
        defer { cleanUp(f) }
        await #expect(throws: AppIntentError.UserActionRequired.signin) { _ = try await OpenMyWorkIntent().perform() }
        let create = CreateIssueIntent()
        create.project = "CORE"
        create.issueTitle = "Never sent"
        await #expect(throws: AppIntentError.UserActionRequired.signin) { _ = try await create.perform() }
        // A scope whose account was signed out of this device.
        AccountScreenModel.intentScope = IntentScope(account: f.account.id, workspace: "workspace-1")
        try f.store.remove(f.account.id)
        await #expect(throws: AppIntentError.UserActionRequired.signin) { _ = try await create.perform() }
        #expect(await f.server.calls.allSatisfy { $0.operation != "createIssue" })
    }

    @Test func createIssueConfirmsBeforeCreating() async throws {
        let f = try await intentFixture()
        defer { cleanUp(f) }
        let create = CreateIssueIntent()
        create.project = "core"
        create.issueTitle = "From Shortcuts"
        create.details = "First paragraph"
        // Outside a Shortcuts or Siri run nobody can confirm, so the request throws: the project was
        // resolved, nothing was created. Run twice on one instance, the idempotency key stays.
        let key = create.idempotencyKey
        for _ in 0..<2 { await #expect(throws: (any Error).self) { _ = try await create.perform() } }
        #expect(create.idempotencyKey == key && CreateIssueIntent().idempotencyKey != key)
        let calls = await f.server.calls.map(\.operation)
        #expect(calls.filter { $0 == "listProjects" }.count == 2)
        #expect(!calls.contains("createIssue"))
        // The create the intent makes after confirming sends that key.
        let session = try await f.model.intentSession().session
        _ = try await IssueAPI(session: session, workspace: "workspace-1").create(.init(projectId: "p1", title: "T"), idempotencyKey: key)
        #expect(await f.server.calls.last { $0.operation == "createIssue" }?.idempotencyKey == key)

        create.project = "NOPE"
        await #expect(throws: IntentFailure.projectNotAvailable) { _ = try await create.perform() }
    }

    @Test func intentsNeedAnUnlockedDeviceAndAnOpenWorkspace() async throws {
        #expect(OpenMyWorkIntent.authenticationPolicy == .requiresAuthentication)
        #expect(OpenIssueIntent.authenticationPolicy == .requiresAuthentication)
        #expect(CreateIssueIntent.authenticationPolicy == .requiresAuthentication)

        let f = try await intentFixture()
        defer { cleanUp(f) }
        await f.server.leave()
        await #expect(throws: IntentFailure.workspaceNotAvailable) { _ = try await OpenMyWorkIntent().perform() }
        #expect(f.model.openRequest == nil && f.model.notice == nil)
    }

    @Test func savedViewsLoadAroundOneANewerServerSent() async throws {
        let f = try await intentFixture()
        defer { cleanUp(f) }
        let session = try await f.model.intentSession().session
        let list = try await IssueAPI(session: session, workspace: "workspace-1").views()
        #expect(list.views.map(\.name) == ["Known"])
        #expect(list.newer == ["Future"])

        await f.server.setPriority("critical")
        do {
            _ = try await IssueAPI(session: session, workspace: "workspace-1").issue("CORE-1")
            Testing.Issue.record("an unknown enum value decoded")
        } catch {
            #expect(describe(error) == "This server is newer than the app. Update Schoty.")
        }
    }
}
