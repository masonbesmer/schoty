import Foundation
import HTTPTypes
import OpenAPIRuntime

/// swift-openapi-runtime percent-encodes header parameter values (`"17"` -> `%2217%22`),
/// which breaks RFC 9110 strong entity tags. Restore the literal value for conditional
/// request headers. See docs/adr/0002-openapi-contract.md.
public struct EntityTagHeaderMiddleware: ClientMiddleware {
    public init() {}
    public func intercept(
        _ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var request = request
        for name in [HTTPField.Name.ifMatch, .ifNoneMatch] {
            if let v = request.headerFields[name], let decoded = v.removingPercentEncoding {
                request.headerFields[name] = decoded
            }
        }
        return try await next(request, body, baseURL)
    }
}

extension Client {
    /// Client with the middleware every Atlas caller needs.
    public static func atlas(serverURL: URL, transport: any ClientTransport, middlewares: [any ClientMiddleware] = []) -> Client {
        Client(serverURL: serverURL, transport: transport, middlewares: [EntityTagHeaderMiddleware()] + middlewares)
    }
}
