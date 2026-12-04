import Foundation
import OSLog
import WebKit

/// Owns the bundled rich-text editor WKWebView. The web view loads only the bundled
/// `Editor/index.html`, has no persistent storage, cannot navigate, and never receives
/// session tokens; attachments/mentions are resolved natively and passed in as references.
@MainActor
final class EditorController: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    nonisolated static let log = Logger(subsystem: "dev.schoty", category: "editor")
    let webView: WKWebView
    var onChange: ((Data) -> Void)?
    var onHeight: ((Double) -> Void)?
    var onOpenLink: ((URL) -> Void)?
    var onReady: (() -> Void)?
    var onFocus: ((Bool) -> Void)?
    private(set) var isReady = false
    /// Accessibility identifier of the web view, so screens with two editors can tell them apart.
    var identifier = "richTextEditor"
    /// Container currently allowed to display `webView` (see RichTextEditor).
    weak var host: UIView?

    private let indexURL: URL
    private let attachments = AttachmentSchemeHandler()
    private var readyWaiters: [CheckedContinuation<Void, Never>] = []
    private var counter = 0
    /// What the page held, so a reload after its web content process ends restores it.
    private var document: Data?
    private var editable: Bool?
    private var reloading = false

    /// `loadAttachment` serves `schoty-attachment:<uuid>` images natively, through the
    /// account session. The page only ever holds the reference.
    init?(bundle: Bundle = .main, loadAttachment: (@Sendable (String) async throws -> (Data, String))? = nil) {
        guard let index = bundle.url(forResource: "index", withExtension: "html", subdirectory: "Editor") else { return nil }
        indexURL = index
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.limitsNavigationsToAppBoundDomains = false
        config.dataDetectorTypes = []
        attachments.load = loadAttachment
        config.setURLSchemeHandler(attachments, forURLScheme: AttachmentSchemeHandler.scheme)
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(self, contentWorld: .page, name: "schotyEditor")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = false
        webView.allowsLinkPreview = false
        webView.isInspectable = false
        webView.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
    }

    func waitUntilReady() async {
        if isReady { return }
        await withCheckedContinuation { readyWaiters.append($0) }
    }

    func setDocument(_ doc: Data) async throws {
        let obj = try JSONSerialization.jsonObject(with: doc)
        _ = try await send("setDocument", ["doc": obj])
        document = doc
    }

    func document() async throws -> Data {
        guard let doc = try await send("getDocument") else { throw EditorBridge.BridgeError.malformed }
        return doc
    }

    func focus() async throws { _ = try await send("focus") }
    func format(_ format: String) async throws { _ = try await send("format", ["format": format]) }
    func setEditable(_ editable: Bool) async throws {
        _ = try await send("setEditable", ["editable": editable])
        self.editable = editable
    }
    func insertMention(userID: String, label: String) async throws { _ = try await send("insertMention", ["userId": userID, "label": label]) }
    func insertIssueRef(id: String, key: String) async throws { _ = try await send("insertIssueRef", ["issueId": id, "key": key]) }
    func insertImage(attachmentID: String, alt: String) async throws { _ = try await send("insertImage", ["attachmentId": attachmentID, "alt": alt]) }

    @discardableResult
    private func send(_ cmd: String, _ fields: [String: Any] = [:]) async throws -> Data? {
        await waitUntilReady()
        return try await call(cmd, fields)
    }

    /// Sends without waiting for `ready`; only for restoring the page before it counts as ready.
    private func call(_ cmd: String, _ fields: [String: Any] = [:]) async throws -> Data? {
        counter += 1
        let id = "n\(counter)"
        let message = try EditorBridge.request(id: id, cmd: cmd, fields: fields)
        // Passed as an argument value, never concatenated into script source.
        let reply = try await webView.callAsyncJavaScript(
            "return window.schotyEditor.receive(m)", arguments: ["m": message], in: nil, contentWorld: .page)
        return try EditorBridge.decodeResponse(reply, id: id)
    }

    // MARK: WKScriptMessageHandler

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == "file",
              let event = try? EditorBridge.decodeEvent(message.body)
        else { return }
        switch event {
        case .ready:
            guard reloading else { return markReady() }
            Task { await restore() }
        case .change(let doc):
            document = doc
            onChange?(doc)
        case .height(let px): onHeight?(px)
        case .openLink(let url): onOpenLink?(url)
        case .focus(let focused): onFocus?(focused)
        }
    }

    private func markReady() {
        isReady = true
        readyWaiters.forEach { $0.resume() }
        readyWaiters.removeAll()
        onReady?()
    }

    /// Puts the last document and editable state back into a reloaded page, then lets
    /// queued commands run. A failure leaves the page as loaded and is logged, never silent.
    private func restore() async {
        reloading = false
        do {
            if let document { _ = try await call("setDocument", ["doc": try JSONSerialization.jsonObject(with: document)]) }
            if let editable { _ = try await call("setEditable", ["editable": editable]) }
        } catch {
            EditorController.log.error("editor not restored after reload: \(error.localizedDescription, privacy: .public)")
        }
        markReady()
    }

    // MARK: WKNavigationDelegate — only the bundled page may ever load.

    /// The system ended the page's process (memory pressure, a crash): the page is blank and
    /// would never report `ready` again. Reload it and restore what it held.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        EditorController.log.error("editor web content process ended; reloading")
        isReady = false
        reloading = true
        webView.loadFileURL(indexURL, allowingReadAccessTo: indexURL.deletingLastPathComponent())
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard action.targetFrame?.isMainFrame == true, action.request.url?.standardizedFileURL == indexURL.standardizedFileURL else {
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        nil
    }
}
