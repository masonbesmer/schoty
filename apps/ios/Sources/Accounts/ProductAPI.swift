import AtlasAPI
import Foundation
import HTTPTypes
import OpenAPIRuntime
import OpenAPIURLSession

typealias ProductOrg = Components.Schemas.Organization
typealias ProductProject = Components.Schemas.Project
typealias ProductTokens = Components.Schemas.TokenResponse

enum AccountError: Error, Equatable {
    case storage, differentInstance, signInRequired, response(Int)
}

protocol AccountAPI: Sendable {
    func instance(at server: URL) async throws -> String
    func exchange(server: URL, code: String, verifier: String) async throws -> ProductTokens
    func refresh(server: URL, token: String) async throws -> ProductTokens
    func organizations(server: URL, bearer: String) async throws -> [ProductOrg]
    func projects(server: URL, bearer: String, org: String) async throws -> [ProductProject]
    func logout(server: URL, bearer: String) async throws
}

struct ProductAPI: AccountAPI {
    private let transport: URLSessionTransport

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

    private func client(_ server: URL, bearer: String? = nil) -> Client {
        Client.atlas(serverURL: server, transport: transport,
                     middlewares: bearer.map { [ServerBearer(server: server, token: $0)] } ?? [])
    }

    func instance(at server: URL) async throws -> String {
        let instance = try await client(server).getInstance().ok.body.json
        guard let id = UUID(uuidString: instance.instanceId) else { throw AccountError.differentInstance }
        return id.uuidString.lowercased()
    }

    func exchange(server: URL, code: String, verifier: String) async throws -> ProductTokens {
        try await tokens(server, .init(grantType: .authorizationCode, code: code, codeVerifier: verifier,
                                       clientId: "atlas-ios", redirectUri: "atlas://auth/callback", deviceName: "Atlas for iOS"))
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

    func organizations(server: URL, bearer: String) async throws -> [ProductOrg] {
        let api = client(server, bearer: bearer)
        var items: [ProductOrg] = []
        var cursor: String?
        repeat {
            try Task.checkCancellation()
            switch try await api.listOrganizations(query: .init(cursor: cursor)) {
            case .ok(let response):
                let page = try response.body.json
                items.append(contentsOf: page.items)
                cursor = page.nextCursor
            case .default(let status, _): throw AccountError.response(status)
            }
        } while cursor != nil
        return items
    }

    func projects(server: URL, bearer: String, org: String) async throws -> [ProductProject] {
        let api = client(server, bearer: bearer)
        var items: [ProductProject] = []
        var cursor: String?
        repeat {
            try Task.checkCancellation()
            switch try await api.listProjects(path: .init(org: org), query: .init(cursor: cursor)) {
            case .ok(let response):
                let page = try response.body.json
                items.append(contentsOf: page.items)
                cursor = page.nextCursor
            case .default(let status, _): throw AccountError.response(status)
            }
        } while cursor != nil
        return items
    }

    func logout(server: URL, bearer: String) async throws {
        switch try await client(server, bearer: bearer).logout() {
        case .noContent: return
        case .default(let status, _): throw AccountError.response(status)
        }
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

struct ServerBearer: ClientMiddleware {
    let server: URL
    let token: String

    func intercept(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String,
                   next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?))
        async throws -> (HTTPResponse, HTTPBody?) {
        guard baseURL == server else { throw AccountError.differentInstance }
        var request = request
        request.headerFields[.authorization] = "Bearer " + token
        return try await next(request, body, baseURL)
    }
}
