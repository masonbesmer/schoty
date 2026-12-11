import SchotyAPI
import Foundation
import HTTPTypes
import OpenAPIRuntime
import OpenAPIURLSession

typealias ProductWorkspace = Components.Schemas.Workspace
typealias ProductProject = Components.Schemas.Project
typealias ProductTokens = Components.Schemas.TokenResponse
typealias UpgradeNotice = Components.Schemas.UpgradeNotice

enum AccountError: Error, Equatable {
    case storage, differentInstance, signInRequired, response(Int)
    /// The instance is already saved under another server address.
    case instanceSavedElsewhere
}

protocol AccountAPI: Sendable {
    func instance(at server: URL) async throws -> String
    func exchange(server: URL, code: String, verifier: String) async throws -> ProductTokens
    func refresh(server: URL, token: String) async throws -> ProductTokens
    /// Carries authenticated requests for every `APISession`.
    var transport: any ClientTransport { get }
}

struct ProductAPI: AccountAPI {
    let transport: any ClientTransport

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 20
        let session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        transport = URLSessionTransport(configuration: .init(session: session))
    }

    private func client(_ server: URL) -> Client { Client.schoty(serverURL: server, transport: transport) }

    func instance(at server: URL) async throws -> String {
        let instance = try await client(server).getInstance().ok.body.json
        guard let id = UUID(uuidString: instance.instanceId) else { throw AccountError.differentInstance }
        return id.uuidString.lowercased()
    }

    func exchange(server: URL, code: String, verifier: String) async throws -> ProductTokens {
        try await tokens(server, .init(grantType: .authorizationCode, code: code, codeVerifier: verifier,
                                       clientId: "schoty-ios", redirectUri: "schoty://auth/callback", deviceName: "Schoty for iOS"))
    }

    func refresh(server: URL, token: String) async throws -> ProductTokens {
        try await tokens(server, .init(grantType: .refreshToken, refreshToken: token))
    }

    private func tokens(_ server: URL, _ body: Components.Schemas.TokenRequest) async throws -> ProductTokens {
        switch try await client(server).nativeToken(body: .json(body)) {
        case .ok(let result): return try result.body.json
        case .default(let status, let response):
            if status == 400, try response.body.applicationProblemJson.code == "invalid_grant" { throw AccountError.signInRequired }
            throw AccountError.response(status)
        }
    }
}

final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}
