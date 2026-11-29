import Foundation
import WebKit

/// Owns the bundled rich-text editor WKWebView. The web view loads only the bundled
/// `Editor/index.html`, has no persistent storage, cannot navigate, and never receives
/// session tokens; attachments/mentions are resolved natively and passed in as references.
@MainActor
final class EditorController: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    let webView: WKWebView
    var onChange: ((Data) -> Void)?
    var onHeight: ((Double) -> Void)?
    var onOpenLink: ((URL) -> Void)?
    /// Container currently allowed to display `webView` (see RichTextEditor).
    weak var host: UIView?

    private let indexURL: URL
    private var isReady = false
    private var readyWaiters: [CheckedContinuation<Void, Never>] = []
    private var counter = 0

    init?(bundle: Bundle = .main) {
        guard let index = bundle.url(forResource: "index", withExtension: "html", subdirectory: "Editor") else { return nil }
        indexURL = index
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.limitsNavigationsToAppBoundDomains = false
        config.dataDetectorTypes = []
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(self, contentWorld: .page, name: "atlasEditor")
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
    }

    func document() async throws -> Data {
        guard let doc = try await send("getDocument") else { throw EditorBridge.BridgeError.malformed }
        return doc
    }

    func focus() async throws { _ = try await send("focus") }

    @discardableResult
    private func send(_ cmd: String, _ fields: [String: Any] = [:]) async throws -> Data? {
        await waitUntilReady()
        counter += 1
        let id = "n\(counter)"
        let message = try EditorBridge.request(id: id, cmd: cmd, fields: fields)
        // Passed as an argument value, never concatenated into script source.
        let reply = try await webView.callAsyncJavaScript(
            "return window.atlasEditor.receive(m)", arguments: ["m": message], in: nil, contentWorld: .page)
        return try EditorBridge.decodeResponse(reply, id: id)
    }

    // MARK: WKScriptMessageHandler

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == "file",
              let event = try? EditorBridge.decodeEvent(message.body)
        else { return }
        switch event {
        case .ready:
            isReady = true
            readyWaiters.forEach { $0.resume() }
            readyWaiters.removeAll()
        case .change(let doc): onChange?(doc)
        case .height(let px): onHeight?(px)
        case .openLink(let url): onOpenLink?(url)
        }
    }

    // MARK: WKNavigationDelegate — only the bundled page may ever load.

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
