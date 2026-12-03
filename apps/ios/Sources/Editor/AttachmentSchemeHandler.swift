import Foundation
import WebKit

/// Serves `schoty-attachment:<uuid>` image references for the editor page. The bytes are
/// fetched natively with the account session; the page never gets a URL that carries
/// credentials, and only verified raster images are returned.
@MainActor
final class AttachmentSchemeHandler: NSObject, WKURLSchemeHandler {
    nonisolated static let scheme = "schoty-attachment"
    nonisolated static let rasterTypes: Set<String> = ["image/png", "image/jpeg", "image/gif"]

    var load: (@Sendable (String) async throws -> (Data, String))?
    private var tasks: [ObjectIdentifier: Task<Void, Never>] = [:]

    /// The attachment UUID of a reference, or nil for anything else.
    nonisolated static func attachmentID(_ url: URL?) -> String? {
        guard let url, url.scheme == scheme else { return nil }
        let id = url.absoluteString.dropFirst(scheme.count + 1)
        return UUID(uuidString: String(id)) == nil ? nil : id.lowercased()
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let key = ObjectIdentifier(task)
        guard let url = task.request.url, let id = Self.attachmentID(url), let load else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        tasks[key] = Task {
            let result: Result<(Data, String), any Error>
            do { result = .success(try await load(id)) } catch { result = .failure(error) }
            // A stopped task must not be answered.
            guard tasks.removeValue(forKey: key) != nil else { return }
            switch result {
            case .success(let (data, type)) where Self.rasterTypes.contains(type):
                task.didReceive(URLResponse(url: url, mimeType: type, expectedContentLength: data.count, textEncodingName: nil))
                task.didReceive(data)
                task.didFinish()
            case .success: task.didFailWithError(URLError(.cannotDecodeContentData))
            case .failure(let error): task.didFailWithError(error)
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        tasks.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }
}
