import Foundation
import UIKit
import Testing
@testable import Schoty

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
        #"{"v":1,"type":"openLink","href":"schoty-attachment:6b2f0a2e-1c1d-4e4f-8a9b-0c1d2e3f4a5b"}"#,
        #"{"v":1,"type":"openLink","href":"https://"}"#,
        #"{"v":1,"type":"height","px":-1}"#,
        #"{"v":1,"type":"change","doc":{"type":"script"}}"#,
        #"{"v":1,"type":"focus","focused":1}"#,
        #"{"v":1,"type":"focus"}"#,
    ])
    func rejectsMaliciousEvents(_ raw: String) {
        #expect(throws: EditorBridge.BridgeError.self) { try EditorBridge.decodeEvent(raw) }
    }

    @Test func rejectsNonStringAndOversized() {
        #expect(throws: EditorBridge.BridgeError.notString) { try EditorBridge.decodeEvent(["v": 1, "type": "ready"]) }
        let big = #"{"v":1,"type":"ready","pad":""# + String(repeating: "x", count: 1_200_000) + #""}"#
        #expect(throws: EditorBridge.BridgeError.tooLarge) { try EditorBridge.decodeEvent(big) }
    }

    @Test func acceptsFocusChanges() throws {
        #expect(try EditorBridge.decodeEvent(#"{"v":1,"type":"focus","focused":true}"#) == .focus(true))
        #expect(try EditorBridge.decodeEvent(#"{"v":1,"type":"focus","focused":false}"#) == .focus(false))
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

    /// The system ending the page's process leaves a blank page that never reports ready;
    /// the controller reloads it and restores the document and read-only state.
    @Test func reloadsAndRestoresAfterWebContentProcessEnds() async throws {
        let editor = try #require(EditorController(bundle: Bundle(for: BundleToken.self).bundleForEditor))
        let doc = try fixture("rich")
        try await editor.setDocument(doc)
        try await editor.setEditable(false)
        _ = try await editor.webView.evaluateJavaScript("window.beforeReload = true")
        editor.webViewWebContentProcessDidTerminate(editor.webView)
        #expect(!editor.isReady)
        #expect(try object(try await editor.document()) == object(doc))
        #expect(editor.isReady)
        let fresh = try await editor.webView.evaluateJavaScript("window.beforeReload === undefined") as? Bool
        #expect(fresh == true, "page was not reloaded")
        let editable = try await editor.webView.evaluateJavaScript("document.querySelector('[contenteditable]').getAttribute('contenteditable')") as? String
        #expect(editable == "false")
    }
}

/// Images reach the page only through the native scheme handler; the page itself has
/// no network access and no credentials.
@MainActor
struct EditorAttachmentTests {
    actor Requests { var ids: [String] = []; func add(_ id: String) { ids.append(id) } }

    @Test func attachmentImagesAreServedNativelyByReference() async throws {
        let requests = Requests()
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let png = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4), format: format).pngData { $0.fill(CGRect(x: 0, y: 0, width: 4, height: 4)) }
        let editor = try #require(EditorController(bundle: .main) { id in
            await requests.add(id)
            return (png, "image/png")
        })
        let id = "dcdf9d58-e271-4490-917a-1c7540a45c35"
        try await editor.setDocument(Data(#"{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph"}]}"#.utf8))
        try await editor.insertImage(attachmentID: id, alt: "Preview")
        let doc = String(decoding: try await editor.document(), as: UTF8.self)
        #expect(doc.contains("\"src\":\"schoty-attachment:\(id)\""))
        var loaded = false
        for _ in 0..<50 where !loaded {
            try await Task.sleep(for: .milliseconds(100))
            loaded = try await editor.webView.evaluateJavaScript("(() => { const i = document.querySelector('img'); return !!i && i.complete && i.naturalWidth === 4 })()") as? Bool ?? false
        }
        #expect(loaded, "image bytes did not reach the page")
        #expect(await requests.ids == [id])
    }

    @Test func pageCannotReachTheNetworkOrSeeCredentials() async throws {
        let editor = try #require(EditorController(bundle: .main))
        await editor.waitUntilReady()
        let blocked = try await editor.webView.callAsyncJavaScript(
            "try { await fetch('https://example.com/'); return false } catch { return true }", contentWorld: .page) as? Bool
        #expect(blocked == true)
        let cookie = try await editor.webView.evaluateJavaScript("document.cookie") as? String
        #expect(cookie == "")
    }

    @Test(arguments: ["schoty-attachment:not-a-uuid", "schoty-attachment://dcdf9d58-e271-4490-917a-1c7540a45c35", "https://x.test/a.png", "schoty-attachment:../etc"])
    func schemeHandlerRejectsOtherReferences(_ raw: String) {
        #expect(AttachmentSchemeHandler.attachmentID(URL(string: raw)) == nil)
    }

    @Test func nativeInsertsAreValidatedByTheEditor() async throws {
        let editor = try #require(EditorController(bundle: .main))
        await #expect(throws: EditorBridge.BridgeError.self) { try await editor.insertMention(userID: "1 OR 1=1", label: "x") }
        await #expect(throws: EditorBridge.BridgeError.self) { try await editor.insertImage(attachmentID: "https://evil.test/x", alt: "") }
    }
}

private extension Bundle {
    /// Tests run hosted in the app, so the editor resources live in the main bundle.
    var bundleForEditor: Bundle { .main }
}
