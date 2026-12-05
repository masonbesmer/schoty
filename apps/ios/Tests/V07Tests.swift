import Foundation
import SchotyAPI
import Testing
@testable import Schoty

/// V7-7: pure logic behind approvals, two-factor, pickers, field grouping and the accent.

@Test func blockedTransitionNamesTheRules() {
    let message = blockedTransitionMessage(["approvals", "git-ci-passing", "approvals"])
    #expect(message.contains("approvals from other people"))
    #expect(message.contains("passing CI on the linked pull requests"))
    #expect(message.components(separatedBy: "approvals from other people").count == 2) // named once
    #expect(blockedTransitionMessage(["git-pull-request"]).contains("a linked pull request in the required state"))
    #expect(blockedTransitionMessage(["something-new"]).contains("another workflow rule"))
}

@Test @MainActor func problemCarriesFailedRules() throws {
    let json = #"{"type":"about:blank","title":"Blocked","status":422,"code":"transition_validation_failed","requestId":"r1","failedRules":["approvals"]}"#
    let problem = APIProblem(422, try JSONDecoder().decode(Components.Schemas.Problem.self, from: Data(json.utf8)))
    #expect(problem.failedRules == ["approvals"])
    #expect(describe(problem) == blockedTransitionMessage(["approvals"]))
    #expect(describe(APIProblem(403, .init(_type: "about:blank", title: "", status: 403, code: "two_factor_required", requestId: "r2")))
        == "This organization requires two-factor authentication.")
}

@Test func accountPageIsBesideTheAPI() {
    #expect(TwoFactorNotice.accountPage(URL(string: "https://schoty.example.test/api/v1")!).absoluteString == "https://schoty.example.test/account")
    #expect(TwoFactorNotice.accountPage(URL(string: "http://127.0.0.1:18181/sub/api/v1")!).absoluteString == "http://127.0.0.1:18181/sub/account")
}

@Test func choicesKeepSelectedIDsThatAreNoLongerOffered() {
    let offered = [Choice(id: "a", name: "Ada"), Choice(id: "b", name: "Bo")]
    let all = choices(offered, selected: ["b", "gone"], unavailable: "Unavailable person")
    #expect(all == offered + [Choice(id: "gone", name: "Unavailable person")])
    #expect(choices(offered, selected: [], unavailable: "x") == offered)
}

@Test func draftSendsAssigneesAndLabelsOnlyWhenTheSetChanged() throws {
    let json = #"""
    {"id":"i1","projectId":"p1","key":"P-1","number":1,"title":"T","type":"task","status":"todo","priority":"none",
     "createdAt":"2026-12-04T10:00:00Z","updatedAt":"2026-12-04T10:00:00Z","version":3,
     "description":{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph"}]},"assigneeIds":["u1","u2"],"labelIds":["l1"]}
    """#
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    let issue = try decoder.decode(Issue.self, from: Data(json.utf8))
    var draft = IssueDraft(issue)
    draft.assignees = ["u2", "u1"]
    #expect(draft.patch(from: issue) == nil) // order alone is not a change
    draft.labels = ["l1", "l2"]
    draft.assignees = ["u2"]
    let patch = try #require(draft.patch(from: issue))
    #expect(patch.labelIds == ["l1", "l2"])
    #expect(patch.assigneeIds == ["u2"])
}

@Test func fieldGroupsByValue() {
    let a = "00000000-0000-0000-0000-00000000000a", b = "00000000-0000-0000-0000-00000000000b"
    let select = Components.Schemas.FieldDefinitionInput(name: "Area", kind: .multiSelect, active: true,
                                                         options: [.init(id: a, name: "Backend", active: true), .init(id: b, name: "Web", active: true)])
    let both = fieldGroups(select, value: .init(ids: [b, a]), people: [:])
    #expect(both?.map(\.title) == ["Web", "Backend"])
    #expect(both.map { $0[1].order < $0[0].order } == true) // option order, not name
    #expect(fieldGroups(select, value: nil, people: [:])?.map(\.title) == ["None"])
    #expect(fieldGroups(select, value: .init(ids: ["gone"]), people: [:])?.map(\.title) == ["Removed option"])

    var inactive = select
    inactive.active = false
    #expect(fieldGroups(inactive, value: .init(ids: [a]), people: [:]) == nil)
    let text = Components.Schemas.FieldDefinitionInput(name: "Notes", kind: .shortText, active: true)
    #expect(fieldGroups(text, value: .init(text: "x"), people: [:]) == nil)

    let flag = Components.Schemas.FieldDefinitionInput(name: "Ready", kind: .boolean, active: true)
    #expect(fieldGroups(flag, value: .init(boolean: true), people: [:])?.map(\.title) == ["Yes"])
    #expect(fieldGroups(flag, value: .init(boolean: false), people: [:])?.map(\.title) == ["No"])
    let person = Components.Schemas.FieldDefinitionInput(name: "Reviewer", kind: .multiUser, active: true)
    #expect(fieldGroups(person, value: .init(ids: ["u1", "u2ab"]), people: ["u1": "Ada"])?.map(\.title) == ["Ada", "Person …u2ab"])
}

/// WCAG relative luminance contrast of two sRGB colors.
private func contrast(_ a: UInt32, _ b: UInt32) -> Double {
    func luminance(_ rgb: UInt32) -> Double {
        func linear(_ shift: UInt32) -> Double {
            let value = Double((rgb >> shift) & 0xFF) / 255
            return value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        let red = 0.2126 * linear(16)
        let green = 0.7152 * linear(8)
        return red + green + 0.0722 * linear(0)
    }
    let (x, y) = (luminance(a), luminance(b))
    return (max(x, y) + 0.05) / (min(x, y) + 0.05)
}

@Test(arguments: Accent.allCases)
func accentKeepsAAContrast(_ accent: Accent) {
    let (light, dark) = AccentPalette.rgb(accent)
    // Light: text and controls on white and the grouped background; white text (OnAccent) on a fill.
    for background: UInt32 in [0xFFFFFF, 0xF2F2F7] { #expect(contrast(light, background) >= 4.5, "\(accent) light on \(background)") }
    // Dark: on black and the elevated grouped backgrounds; black text (OnAccent) on a fill.
    for background: UInt32 in [0x000000, 0x1C1C1E, 0x2C2C2E] { #expect(contrast(dark, background) >= 4.5, "\(accent) dark on \(background)") }
}

@Test @MainActor func twoFactorRevocationStopsTheStreamWithoutClearingTheWorkspace() async throws {
    let harness = Harness(count: 2)
    let stream = harness.stream()
    var revocations = 0, twoFactor = 0
    stream.onRevoked = { revocations += 1 }
    stream.onTwoFactorRequired = { twoFactor += 1 }
    let run = Task { await stream.run() }
    defer { run.cancel() }
    let socket = harness.sockets[0]
    socket.push(#"{"type":"hello"}"#)
    socket.push(#"{"type":"subscribed","cursor":"c0"}"#)
    socket.push(#"{"type":"permission_revoked","code":"two_factor_required"}"#)
    socket.end(code: 4403)
    await run.value
    #expect(twoFactor == 1)
    #expect(revocations == 0)
    #expect(stream.status == .revoked)
    #expect(harness.connections == 1)
}
