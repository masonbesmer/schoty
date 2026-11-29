import Foundation
import Testing
@testable import Atlas

private func fixture(_ name: String) throws -> Data {
    let url = try #require(Bundle(for: BundleToken.self).url(forResource: name, withExtension: "json", subdirectory: "fixtures"))
    return try Data(contentsOf: url)
}

private final class BundleToken {}

private func object(_ data: Data) throws -> NSDictionary {
    try #require(JSONSerialization.jsonObject(with: data) as? NSDictionary)
}

struct EditorBridgeValidationTests {
    @Test(arguments: [
        "{",
        #"{"v":2,"type":"ready"}"#,
        #"{"v":1,"type":"eval","code":"x"}"#,
        #"{"v":1,"type":"openLink","href":"javascript:alert(1)"}"#,
        #"{"v":1,"type":"openLink","href":"file:///etc/passwd"}"#,
        #"{"v":1,"type":"openLink","href":"atlas-attachment:6b2f0a2e-1c1d-4e4f-8a9b-0c1d2e3f4a5b"}"#,
        #"{"v":1,"type":"openLink","href":"https://"}"#,
        #"{"v":1,"type":"height","px":-1}"#,
        #"{"v":1,"type":"change","doc":{"type":"script"}}"#,
    ])
    func rejectsMaliciousEvents(_ raw: String) {
        #expect(throws: EditorBridge.BridgeError.self) { try EditorBridge.decodeEvent(raw) }
    }

    @Test func rejectsNonStringAndOversized() {
        #expect(throws: EditorBridge.BridgeError.notString) { try EditorBridge.decodeEvent(["v": 1, "type": "ready"]) }
        let big = #"{"v":1,"type":"ready","pad":""# + String(repeating: "x", count: 1_200_000) + #""}"#
        #expect(throws: EditorBridge.BridgeError.tooLarge) { try EditorBridge.decodeEvent(big) }
    }

    @Test func acceptsSafeLink() throws {
        #expect(try EditorBridge.decodeEvent(#"{"v":1,"type":"openLink","href":"https://example.com/a"}"#) == .openLink(URL(string: "https://example.com/a")!))
    }
}

/// Real WebKit round trip: native → bundled Tiptap editor → native, same fixture the
/// web tests use (packages/editor/fixtures/rich.json), including unknown nodes/marks.
@MainActor
struct EditorWebKitRoundTripTests {
    @Test func richFixtureRoundTripsThroughWKWebView() async throws {
        let editor = try #require(EditorController(bundle: Bundle(for: BundleToken.self).bundleForEditor))
        let doc = try fixture("rich")
        try await editor.setDocument(doc)
        let back = try await editor.document()
        #expect(try object(back) == object(doc))
    }

    @Test func editorRejectsMalformedNativeRequestWithoutDroppingContent() async throws {
        let editor = try #require(EditorController(bundle: Bundle(for: BundleToken.self).bundleForEditor))
        let doc = try fixture("rich")
        try await editor.setDocument(doc)
        await #expect(throws: EditorBridge.BridgeError.self) {
            try await editor.setDocument(Data(#"{"type":"doc","schemaVersion":99,"content":[]}"#.utf8))
        }
        #expect(try object(try await editor.document()) == object(doc))
    }
}

private extension Bundle {
    /// Tests run hosted in the app, so the editor resources live in the main bundle.
    var bundleForEditor: Bundle { .main }
}
