import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing
@testable import SchotyAPI

/// Shared contract fixtures, read from the source tree (a symlinked resource is not
/// copied the same way by every SwiftPM version).
private func fixture(_ name: String) throws -> Data {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("../../../api-contract/fixtures").standardizedFileURL
    return try Data(contentsOf: root.appendingPathComponent("\(name).json"))
}

/// Serves a canned response and records the outgoing request.
private final class FixtureTransport: ClientTransport, @unchecked Sendable {
    let responseBody: Data
    let status: HTTPResponse.Status
    var sent: (HTTPRequest, Data?)?
    init(_ body: Data, status: HTTPResponse.Status = .ok) {
        responseBody = body
        self.status = status
    }
    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        var data: Data?
        if let body { data = try await Data(collecting: body, upTo: 1 << 20) }
        sent = (request, data)
        var fields = HTTPFields()
        fields[.contentType] = "application/json"
        fields[.eTag] = "\"17\""
        return (HTTPResponse(status: status, headerFields: fields), HTTPBody(responseBody))
    }
}

private func json(_ d: Data) throws -> NSDictionary { try #require(JSONSerialization.jsonObject(with: d) as? NSDictionary) }

@Test func issueFixtureDecodesThroughGeneratedClient() async throws {
    let transport = FixtureTransport(try fixture("issue"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.getIssue(path: .init(workspace: "7c1d2b40-0000-4000-8000-000000000001", issue: "0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11"))
    let ok = try response.ok
    #expect(ok.headers.eTag == "\"17\"")
    let issue = try ok.body.json
    #expect(issue.key == "ENG-12")
    #expect(issue.dueDate == nil)
    #expect(issue.startDate == "2026-12-01")
    #expect(issue.version == 17)
    #expect(issue.checklist?.total == 1)
    #expect(issue.checklist?.done == 1)
    #expect(issue.blocked == true)
    #expect(issue.createdAt == ISO8601DateFormatter().date(from: "2026-11-28T14:03:07Z"))

    // Re-encode and compare. Documented normalization: Swift omits nil, so explicit
    // nulls in the fixture are removed before comparison (ADR 0002).
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .iso8601
    let reencoded = try json(encoder.encode(issue)).mutableCopy() as! NSMutableDictionary
    let original = try json(fixture("issue")).mutableCopy() as! NSMutableDictionary
    original.removeObject(forKey: "dueDate")
    #expect(reencoded == original, "unknown nodes and nested attrs must survive")
}

@Test func patchSendsIfMatchAndNullWrapper() async throws {
    let transport = FixtureTransport(try fixture("issue"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    _ = try await client.updateIssue(
        path: .init(workspace: "o", issue: "i"),
        headers: .init(ifMatch: "\"17\""),
        body: .json(.init(parentId: .init(value: nil), title: "Board drag keeps rank", dueDate: .init(value: nil)))
    )
    let (request, body) = try #require(transport.sent)
    #expect(request.method == .patch)
    #expect(request.headerFields[.ifMatch] == "\"17\"")
    let sent = try json(try #require(body))
    #expect(sent["title"] as? String == "Board drag keeps rank")
    #expect(sent["dueDate"] as? NSDictionary == [:], "wrapper present with value omitted means clear")
    #expect(sent["parentId"] as? NSDictionary == [:], "omitting the parent wrapper value clears the parent")
    #expect(sent["priority"] == nil)
}

@Test func workspaceRenamePreservesETagAndDecodesRole() async throws {
    let workspaceID = "7c1d2b40-0000-4000-8000-000000000001"
    let payload = """
    {"id":"\(workspaceID)","slug":"workspace","name":"Renamed","role":"owner","version":17}
    """
    let transport = FixtureTransport(Data(payload.utf8))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.updateWorkspace(
        path: .init(workspace: workspaceID),
        headers: .init(ifMatch: "\"16\""),
        body: .json(.init(name: "Renamed"))
    )
    let (request, _) = try #require(transport.sent)
    #expect(request.headerFields[.ifMatch] == "\"16\"")
    let success = try response.ok
    #expect(success.headers.eTag == "\"17\"")
    let workspace = try success.body.json
    #expect(workspace.role == .owner)
    #expect(workspace.version == 17)
}

@Test func existingInviteeSendsOnlyTokenAndKeepsSession() async throws {
    let workspaceID = "7c1d2b40-0000-4000-8000-000000000001"
    let token = String(repeating: "a", count: 43)
    let payload = """
    {"workspaceId":"\(workspaceID)","role":"guest"}
    """
    let transport = FixtureTransport(Data(payload.utf8), status: .created)
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.redeemWorkspaceInvite(path: .init(workspace: workspaceID), body: .json(.init(token: token)))
    let (request, body) = try #require(transport.sent)
    #expect(request.method == .post)
    #expect(request.path == "/workspaces/\(workspaceID)/invites/redeem")
    #expect(try json(try #require(body)) == ["token": token])
    let redeemed = try response.created
    #expect(redeemed.headers.setCookie == nil)
    let membership = try redeemed.body.json
    #expect(membership.workspaceId == workspaceID)
    #expect(membership.role == .guest)
}

@Test func projectTeamGrantCarriesProjectETag() async throws {
    let workspaceID = "7c1d2b40-0000-4000-8000-000000000001"
    let projectID = "7c1d2b40-0000-4000-8000-000000000002"
    let teamID = "7c1d2b40-0000-4000-8000-000000000003"
    let payload = """
    {"id":"7c1d2b40-0000-4000-8000-000000000004","teamId":"\(teamID)","role":"viewer"}
    """
    let transport = FixtureTransport(Data(payload.utf8), status: .created)
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.createProjectGrant(
        path: .init(workspace: workspaceID, project: projectID),
        headers: .init(ifMatch: "\"16\""),
        body: .json(.init(teamId: teamID, role: .viewer))
    )
    let (request, body) = try #require(transport.sent)
    #expect(request.path == "/workspaces/\(workspaceID)/projects/\(projectID)/grants")
    #expect(request.headerFields[.ifMatch] == "\"16\"")
    #expect(try json(try #require(body)) == ["teamId": teamID, "role": "viewer"])
    let created = try response.created
    let grant = try created.body.json
    #expect(created.headers.eTag == "\"17\"")
    #expect(grant.teamId == teamID)
    #expect(grant.userId == nil)
}

@Test func issueMoveSendsVersionRetryAndEmptyLabels() async throws {
    let project = "d2c6092c-b7f4-4634-b431-bc8214c4aa1b"
    let transport = FixtureTransport(try fixture("issue"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.moveIssue(
        path: .init(workspace: "o", issue: "i"),
        headers: .init(ifMatch: "\"16\"", idempotencyKey: "move-issue-1"),
        body: .json(.init(projectId: project, labelIds: []))
    )
    let (request, body) = try #require(transport.sent)
    let retry = try #require(HTTPField.Name("Idempotency-Key"))
    #expect(request.method == .post)
    #expect(request.path == "/workspaces/o/issues/i/move")
    #expect(request.headerFields[.ifMatch] == "\"16\"")
    #expect(request.headerFields[retry] == "move-issue-1")
    let sent = try json(try #require(body))
    #expect(sent["projectId"] as? String == project)
    #expect(sent["labelIds"] as? [String] == [])
    #expect(sent["assigneeIds"] == nil)
    let moved = try response.ok
    #expect(moved.headers.eTag == "\"17\"")
    #expect(try moved.body.json.projectId == project)
}

@Test func workflowFixtureDecodesRecursiveValidator() async throws {
    let transport = FixtureTransport(try fixture("workflow"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.getWorkflow(path: .init(workspace: "o", workflow: "flow"))
    let value = try response.ok.body.json
    let validator = try #require(value.draft?.transitions.first?.validator)
    #expect(validator.rules?.last?.value?.boolean == true)
    #expect(try json(JSONEncoder().encode(value)) == json(fixture("workflow")))
}

@Test func commentRoundTripPreservesRichBody() async throws {
    let source = try json(fixture("comment"))
    let transport = FixtureTransport(try JSONSerialization.data(withJSONObject: ["items": [source]]))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.listIssueComments(path: .init(workspace: "o", issue: "i"))
    let value = try #require(try response.ok.body.json.items.first)
    #expect(value.authorName == "Sam")
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .iso8601
    #expect(try json(encoder.encode(value)) == source)
}

@Test func referencedByDecodes() async throws {
    let transport = FixtureTransport(try fixture("referenced-by"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.listIssueReferencedBy(path: .init(workspace: "o", issue: "i"), query: .init(limit: 2))
    let value = try response.ok.body.json
    #expect(value.items.map(\.source) == [.comment, .description])
    #expect(value.items.first?.statusCategory == .active)
    #expect(value.items.last?.commentId == nil)
    #expect(try json(JSONEncoder().encode(value)) == json(fixture("referenced-by")))
    #expect(transport.sent?.0.path == "/workspaces/o/issues/i/referenced-by?limit=2")
}

@Test func savedViewFixtureDecodesRecursiveQuery() async throws {
    let transport = FixtureTransport(try fixture("saved-view"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.getSavedView(path: .init(workspace: "o", view: "v"))
    let value = try response.ok.body.json
    #expect(value.canEdit == false)
    #expect(value.query?.filter?.children?.last?.value == "2.5")
    #expect(value.display.background == .dawn)
    #expect(value.display.grouping == .field)
    #expect(value.display.groupFieldId == "00000000-0000-7000-8000-000000000005")
    #expect(value.display.cardFields == [.labels, .blocked])
    #expect(try json(JSONEncoder().encode(value)) == json(fixture("saved-view")))
}

@Test func backgroundImageUploadSendsMultipartAndDecodesView() async throws {
    let transport = FixtureTransport(try fixture("saved-view-background-image"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.uploadViewBackgroundImage(path: .init(workspace: "o", view: "v"), headers: .init(ifMatch: "\"4\""),
        body: .multipartForm([.file(.init(payload: .init(body: HTTPBody([1, 2, 3])), filename: "board.png"))]))
    let value = try response.ok.body.json
    #expect(value.display.backgroundImage == "00000000-0000-7000-8000-000000000006")
    #expect(value.display.background == nil)
    #expect(try json(JSONEncoder().encode(value)) == json(fixture("saved-view-background-image")))
    #expect(transport.sent?.0.method == .post)
    #expect(transport.sent?.0.path == "/workspaces/o/views/v/background-image")
    #expect(transport.sent?.0.headerFields[.contentType]?.hasPrefix("multipart/form-data; boundary=") == true)
    #expect(transport.sent?.1?.count ?? 0 > 3)
}

@Test func preferencesPatchSendsAccent() async throws {
    let transport = FixtureTransport(try fixture("preferences"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.updateMyPreferences(body: .json(.init(accent: .graphite)))
    #expect(try response.ok.body.json.accent == .graphite)
    #expect(try json(#require(transport.sent?.1)) == json(fixture("preferences")))
    #expect(transport.sent?.0.method == .patch)
    #expect(transport.sent?.0.path?.hasSuffix("/me/preferences") == true)
}

@Test func assignableUsersDecode() async throws {
    let transport = FixtureTransport(try fixture("assignable-users"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.listAssignableUsers(path: .init(workspace: "o", project: "p"))
    let value = try response.ok.body.json
    #expect(value.items.map(\.displayName) == ["Sam Rivera", "Kim Ode"])
    #expect(try json(JSONEncoder().encode(value)) == json(fixture("assignable-users")))
    #expect(transport.sent?.0.path?.hasSuffix("/projects/p/assignable-users") == true)
}

@Test func boardColumnsFixtureRoundTrips() async throws {
    let transport = FixtureTransport(try fixture("board-columns"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.getBoardColumns(path: .init(workspace: "o", view: "v"))
    let value = try response.ok.body.json
    #expect(value.columns.first?.mappings.first?._default == true)
    #expect(value.unmappedCount == 2)
    #expect(try json(JSONEncoder().encode(value)) == json(fixture("board-columns")))
}

/// Go writes fractional seconds only when non-zero, so both forms reach clients.
@Test func serverTimestampsDecodeWithAndWithoutFractionalSeconds() async throws {
    let issue = try json(fixture("issue")).mutableCopy() as! NSMutableDictionary
    issue["createdAt"] = "2026-12-01T17:14:44.565344Z"
    let transport = FixtureTransport(try JSONSerialization.data(withJSONObject: issue))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let decoded = try await client.getIssue(path: .init(workspace: "o", issue: "i")).ok.body.json
    #expect(abs(decoded.createdAt.timeIntervalSince1970 - 1_796_145_284.565344) < 0.001)
    #expect(decoded.updatedAt == ISO8601DateFormatter().date(from: "2026-11-29T14:03:07Z"))
    #expect(try SchotyDateTranscoder().decode(SchotyDateTranscoder().encode(decoded.createdAt)).timeIntervalSince(decoded.createdAt) < 0.001)
}

@Test func reschedulePreviewFixtureRoundTrips() async throws {
    let transport = FixtureTransport(try fixture("reschedule-preview"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.previewReschedule(path: .init(workspace: "o", issue: "i"), body: .json(.init(dueDate: "2027-01-10")))
    let value = try response.ok.body.json
    #expect(value.changes.count == 2)
    #expect(value.changes.last?.startDate == nil)
    #expect(value.conflicts.first?.reason == .otherProject)
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .iso8601
    #expect(try json(encoder.encode(value)) == json(fixture("reschedule-preview")))
    #expect(try json(#require(transport.sent?.1)) == ["dueDate": "2027-01-10"])
}

@Test func dashboardDataFixtureRoundTrips() async throws {
    let transport = FixtureTransport(try fixture("dashboard-data"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.getDashboardData(path: .init(workspace: "o", dashboard: "d"), query: .init(timeZone: "Europe/Berlin"))
    let value = try response.ok.body.json
    #expect(value.widgets.first?.status == .forbidden)
    #expect(value.widgets.first?.list == nil)
    #expect(value.widgets[1].count?.groups?.first?.count == 2)
    #expect(value.widgets[2].list?.filterRedacted == true)
    #expect(value.widgets[3].calendar?.to == "2027-01-10")
    #expect(value.widgets[4].myWork?.unreadNotifications == 2)
    #expect(value.widgets[5].status == .error && value.widgets[5].reason == .invalidFilter)
    #expect(try json(JSONEncoder().encode(value)) == json(fixture("dashboard-data")))
    #expect(transport.sent?.0.path?.hasSuffix("/dashboards/d/data?timeZone=Europe%2FBerlin") == true)
}

@Test func pushDeviceTokenTravelsInTheBody() async throws {
    let input = try JSONDecoder().decode(Components.Schemas.PushTokenInput.self, from: fixture("push-token"))
    #expect(input.environment == .sandbox && input.topic == "app.schoty.ios")
    let transport = FixtureTransport(Data(), status: .noContent)
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    _ = try await client.registerPushDevice(path: .init(workspace: "o"), body: .json(input)).noContent
    #expect(try json(#require(transport.sent?.1)) == json(fixture("push-token")))
    _ = try await client.removePushDevice(path: .init(workspace: "o"), body: .json(.init(token: input.token))).noContent
    #expect(transport.sent?.0.method == .delete)
    #expect(transport.sent?.0.path?.hasSuffix("/workspaces/o/me/push-devices") == true)
    #expect(try json(#require(transport.sent?.1)) == ["token": input.token])
}

/// The Live Activity content state the server pushes decodes with JSONDecoder's default
/// date strategy, as ActivityKit decodes it (seconds since 2001-01-01, ADR 0051).
@Test func liveActivityContentStateDecodesWithDefaultDates() throws {
    struct ContentState: Decodable { let state: String; let stagesDone: Int; let stagesTotal: Int; let updatedAt: Date }
    let value = try JSONDecoder().decode(ContentState.self, from: fixture("live-activity-content-state"))
    #expect(value.state == "running" && value.stagesDone == 1 && value.stagesTotal == 3)
    #expect(value.updatedAt == ISO8601DateFormatter().date(from: "2027-01-15T12:00:00Z"))
}

@Test func publicBoardFixtureRoundTrips() async throws {
    let transport = FixtureTransport(try fixture("public-board"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.getPublicBoard(path: .init(token: "t0k"))
    let value = try response.ok.body.json
    #expect(value.layout == .board)
    #expect(value.issues.first?.status?.name == "In progress")
    #expect(value.issues[1].dueDate == nil)
    #expect(try json(JSONEncoder().encode(value)) == json(fixture("public-board")))
    #expect(transport.sent?.0.path?.hasSuffix("/public/boards/t0k") == true)
}

@Test func pluginSelfDecodes() async throws {
    let transport = FixtureTransport(try fixture("plugin-self"))
    let client = Client.schoty(serverURL: URL(string: "https://schoty.test/api/v2")!, transport: transport)
    let response = try await client.getPluginSelf(path: .init(workspace: "0193a1b2-0000-7000-8000-00000000000a"))
    let value = try response.ok.body.json
    #expect(value.grant == .contributor)
    #expect(value.manifest.configSchema.properties.additionalProperties["tone"]?._enum == ["formal", "casual"])
    #expect(value.manifest.links.first?.url.contains("{issue}") == true)
    #expect(try json(JSONEncoder().encode(value)) == json(fixture("plugin-self")))
    #expect(transport.sent?.0.path?.hasSuffix("/plugins/self") == true)
}
