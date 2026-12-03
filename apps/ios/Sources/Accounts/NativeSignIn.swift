import AuthenticationServices
import CryptoKit
import Foundation
import UIKit

/// PKCE material for one sign-in attempt (RFC 7636, S256 only).
struct PKCE: Equatable {
    let verifier: String
    let challenge: String
    let state: String

    static func random() -> PKCE {
        let verifier = randomURLSafe(32) // 43 chars
        let digest = SHA256.hash(data: Data(verifier.utf8))
        return PKCE(verifier: verifier, challenge: base64URL(Data(digest)), state: randomURLSafe(16))
    }
}

func base64URL(_ d: Data) -> String {
    d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}

private func randomURLSafe(_ bytes: Int) -> String {
    var b = [UInt8](repeating: 0, count: bytes)
    precondition(SecRandomCopyBytes(kSecRandomDefault, bytes, &b) == errSecSuccess)
    return base64URL(Data(b))
}

enum SignInError: Error, Equatable { case cancelled, badCallback, stateMismatch, noWindow }

func parseCallback(_ url: URL, expectedState: String) throws -> String {
    guard url.scheme == "schoty", url.host == "auth", url.path == "/callback",
          url.user == nil, url.password == nil, url.port == nil, url.fragment == nil,
          let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
    else { throw SignInError.badCallback }
    let states = items.filter { $0.name == "state" }
    let codes = items.filter { $0.name == "code" }
    let errors = items.filter { $0.name == "error" }
    guard states.count == 1, codes.count <= 1, errors.count <= 1 else { throw SignInError.badCallback }
    guard states.first?.value == expectedState else { throw SignInError.stateMismatch }
    if errors.first?.value == "access_denied", codes.isEmpty { throw SignInError.cancelled }
    guard errors.isEmpty, let code = codes.first?.value, !code.isEmpty else { throw SignInError.badCallback }
    return code
}

@MainActor
final class NativeBrowser: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let clientID = "schoty-ios"
    static let redirect = "schoty://auth/callback"

    private var session: ASWebAuthenticationSession?
    private var continuation: CheckedContinuation<URL, any Error>?
    private var anchor: UIWindow?
    private var activeAttempt: UUID?

    func authorize(server: URL, pkce: PKCE) async throws -> String {
        guard var url = URLComponents(url: server, resolvingAgainstBaseURL: false) else { throw ServerURLError.invalid }
        url.path += "/auth/authorize"
        url.queryItems = [
            .init(name: "client_id", value: Self.clientID),
            .init(name: "redirect_uri", value: Self.redirect),
            .init(name: "code_challenge", value: pkce.challenge),
            .init(name: "code_challenge_method", value: "S256"),
            .init(name: "state", value: pkce.state),
        ]
        guard let address = url.url else { throw ServerURLError.invalid }
        let callback = try await present(address)
        return try parseCallback(callback, expectedState: pkce.state)
    }

    private func present(_ url: URL) async throws -> URL {
        guard continuation == nil else { throw SignInError.cancelled }
        guard let window = UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive })?.keyWindow
        else { throw SignInError.noWindow }
        let id = UUID()
        anchor = window
        activeAttempt = id
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                self.continuation = continuation
                let attempt = ASWebAuthenticationSession(url: url, callback: .customScheme("schoty")) { [weak self] callback, error in
                    Task { @MainActor in
                        if let callback { self?.complete(.success(callback), id: id) }
                        else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                            self?.complete(.failure(SignInError.cancelled), id: id)
                        } else { self?.complete(.failure(error ?? SignInError.badCallback), id: id) }
                    }
                }
                attempt.prefersEphemeralWebBrowserSession = true
                attempt.presentationContextProvider = self
                session = attempt
                if !attempt.start() { complete(.failure(SignInError.noWindow), id: id) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                guard let self, self.activeAttempt == id else { return }
                self.session?.cancel()
                self.complete(.failure(CancellationError()), id: id)
            }
        }
    }

    private func complete(_ result: Result<URL, any Error>, id: UUID) {
        guard activeAttempt == id else { return }
        activeAttempt = nil
        let pending = continuation
        continuation = nil
        session = nil
        pending?.resume(with: result)
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            // The session can request its anchor only after present has captured the key window.
            precondition(anchor != nil)
            return anchor!
        }
    }
}
