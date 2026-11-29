import AtlasAPI
import Foundation
import Observation
import OpenAPIURLSession

enum ServerURLError: Error, Equatable {
    case invalid, insecureRemote
}

/// Normalizes a user-entered server address to `<origin>/api/v1`.
/// HTTPS is required except for loopback development servers.
func normalizeServerURL(_ input: String) throws -> URL {
    var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    if !text.contains("://") { text = "https://" + text }
    guard var c = URLComponents(string: text), let scheme = c.scheme?.lowercased(),
          let host = c.host?.lowercased(), !host.isEmpty, c.user == nil, c.password == nil,
          scheme == "https" || scheme == "http"
    else { throw ServerURLError.invalid }
    let loopback = host == "localhost" || host == "127.0.0.1" || host == "::1"
    if scheme == "http", !loopback { throw ServerURLError.insecureRemote }
    c.scheme = scheme
    c.host = host
    c.query = nil
    c.fragment = nil
    var path = c.path
    while path.hasSuffix("/") { path.removeLast() }
    if !path.hasSuffix("/api/v1") { path += "/api/v1" }
    c.path = path
    guard let url = c.url else { throw ServerURLError.invalid }
    return url
}

@MainActor @Observable
final class ServerHealthModel {
    enum State: Equatable { case idle, checking, ok(version: String), failed(String) }

    var address = ""
    private(set) var state: State = .idle

    func check() async {
        let url: URL
        do { url = try normalizeServerURL(address) } catch ServerURLError.insecureRemote {
            state = .failed("HTTPS is required for non-loopback servers.")
            return
        } catch {
            state = .failed("Enter a valid server address.")
            return
        }
        state = .checking
        let client = Client.atlas(serverURL: url, transport: URLSessionTransport())
        do {
            let health = try await client.getHealth().ok.body.json
            state = .ok(version: health.version)
        } catch {
            state = .failed("Server unreachable: \(error.localizedDescription)")
        }
    }
}
