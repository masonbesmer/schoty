import SchotyAPI
import Foundation
import Observation
import OpenAPIRuntime
import OpenAPIURLSession

enum ServerURLError: Error, Equatable {
    case invalid, insecureRemote
}

/// Normalizes a user-entered server address to `<origin>/api/v2`.
/// HTTPS is required except for loopback development servers.
func normalizeServerURL(_ input: String) throws -> URL {
    var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    if !text.contains("://") { text = "https://" + text }
    guard var c = URLComponents(string: text), let scheme = c.scheme?.lowercased(),
          let host = c.host?.lowercased(), !host.isEmpty, c.user == nil, c.password == nil,
          c.query == nil, c.fragment == nil,
          scheme == "https" || scheme == "http"
    else { throw ServerURLError.invalid }
    let loopback = host == "localhost" || host == "127.0.0.1" || host == "::1"
    if scheme == "http", !loopback { throw ServerURLError.insecureRemote }
    c.scheme = scheme
    c.host = host
    if (scheme == "https" && c.port == 443) || (scheme == "http" && c.port == 80) { c.port = nil }
    var path = c.path
    while path.hasSuffix("/") { path.removeLast() }
    if path.hasSuffix("/api/v1") { path.removeLast("/api/v1".count) }
    if !path.hasSuffix("/api/v2") { path += "/api/v2" }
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
        let client = Client.schoty(serverURL: url, transport: URLSessionTransport())
        do {
            let health = try await client.getHealth().ok.body.json
            state = .ok(version: health.version)
        } catch {
            state = .failed(Self.message(for: error))
        }
    }

    /// User-facing text for transport failures. Certificate problems are never bypassed;
    /// the user is told to trust the server's CA or fix its certificate.
    static func message(for error: any Error) -> String {
        let underlying = (error as? ClientError)?.underlyingError ?? error
        guard let url = underlying as? URLError else { return "Server unreachable." }
        switch url.code {
        case .serverCertificateUntrusted, .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid,
             .serverCertificateHasBadDate, .clientCertificateRejected, .secureConnectionFailed:
            return "This server’s certificate isn’t trusted by this device. Install and trust the server’s certificate authority, or use a publicly trusted certificate."
        case .cannotFindHost, .dnsLookupFailed:
            return "Can’t find that server name on this network."
        case .timedOut, .cannotConnectToHost, .networkConnectionLost, .notConnectedToInternet:
            return "Server unreachable. Check the address and that you’re on the same network."
        default:
            return "Server unreachable (\(url.code.rawValue))."
        }
    }
}
