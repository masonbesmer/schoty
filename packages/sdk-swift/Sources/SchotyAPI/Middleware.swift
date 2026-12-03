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

/// The server writes RFC 3339 timestamps with fractional seconds only when they are
/// non-zero (Go `time.RFC3339Nano`). The runtime's default transcoder rejects any
/// fraction, so decoding accepts both forms. Encoding always includes milliseconds.
public struct SchotyDateTranscoder: DateTranscoder {
    public init() {}
    public func encode(_ date: Date) throws -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }
    public func decode(_ text: String) throws -> Date {
        if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text) { return date }
        if let date = try? Date.ISO8601FormatStyle().parse(text) { return date }
        throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "Expected an RFC 3339 date-time: \(text)"))
    }
}

extension Client {
    /// Client with the middleware and date handling every Schoty caller needs.
    public static func schoty(serverURL: URL, transport: any ClientTransport, middlewares: [any ClientMiddleware] = []) -> Client {
        Client(serverURL: serverURL, configuration: .init(dateTranscoder: SchotyDateTranscoder()), transport: transport,
               middlewares: [EntityTagHeaderMiddleware()] + middlewares)
    }
}
