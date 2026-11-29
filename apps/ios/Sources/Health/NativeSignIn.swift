import AuthenticationServices
import CryptoKit
import Foundation
import Observation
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

enum SignInError: Error, Equatable { case cancelled, badCallback, stateMismatch, exchangeFailed(Int) }

/// Extracts the code from `atlas://auth/callback?code=…&state=…`, rejecting anything else.
func parseCallback(_ url: URL, expectedState: String) throws -> String {
    guard url.scheme == "atlas", url.host == "auth", url.path == "/callback",
          let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
          let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty
    else { throw SignInError.badCallback }
    guard items.first(where: { $0.name == "state" })?.value == expectedState else { throw SignInError.stateMismatch }
    return code
}

/// Phase 0 proof of native browser sign-in (ADR 0007). Tokens stay in memory here;
/// Keychain storage per server/account is P4-1.
@MainActor @Observable
final class NativeSignInModel: NSObject, ASWebAuthenticationPresentationContextProviding {
    enum State: Equatable { case idle, inProgress, signedIn(user: String, replayRejected: Bool), failed(String) }
    private(set) var state: State = .idle
    static let clientID = "atlas-ios"
    static let redirect = "atlas://auth/callback"

    func signIn(apiURL: URL) async {
        state = .inProgress
        guard var origin = URLComponents(url: apiURL, resolvingAgainstBaseURL: false) else { state = .failed("Invalid server."); return }
        origin.path = ""
        let pkce = PKCE.random()
        var authorize = origin
        authorize.path = "/auth/authorize"
        authorize.queryItems = [
            .init(name: "client_id", value: Self.clientID), .init(name: "redirect_uri", value: Self.redirect),
            .init(name: "code_challenge", value: pkce.challenge), .init(name: "code_challenge_method", value: "S256"),
            .init(name: "state", value: pkce.state),
        ]
        do {
            let callback = try await present(authorize.url!)
            let code = try parseCallback(callback, expectedState: pkce.state)
            var tokenURL = origin
            tokenURL.path = "/auth/token"
            let (status, body) = try await exchange(tokenURL.url!, code: code, verifier: pkce.verifier)
            guard status == 200, let user = body["user_id"] as? String, body["refresh_token"] is String else {
                throw SignInError.exchangeFailed(status)
            }
            // Proof: the same code must not be redeemable twice.
            let (replayStatus, _) = try await exchange(tokenURL.url!, code: code, verifier: pkce.verifier)
            state = .signedIn(user: String(user.prefix(8)), replayRejected: replayStatus == 400)
        } catch SignInError.cancelled {
            state = .idle
        } catch {
            state = .failed("Sign-in failed: \(error)")
        }
    }

    private func present(_ url: URL) async throws -> URL {
        try await withCheckedThrowingContinuation { cont in
            let session = ASWebAuthenticationSession(url: url, callback: .customScheme("atlas")) { url, error in
                if let url { cont.resume(returning: url) }
                else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { cont.resume(throwing: SignInError.cancelled) }
                else { cont.resume(throwing: error ?? SignInError.badCallback) }
            }
            session.presentationContextProvider = self
            if !session.start() { cont.resume(throwing: SignInError.badCallback) }
        }
    }

    private func exchange(_ url: URL, code: String, verifier: String) async throws -> (Int, [String: Any]) {
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var form = URLComponents()
        form.queryItems = [.init(name: "code", value: code), .init(name: "code_verifier", value: verifier),
                           .init(name: "client_id", value: Self.clientID), .init(name: "redirect_uri", value: Self.redirect)]
        req.httpBody = Data((form.percentEncodedQuery ?? "").utf8)
        let (data, resp) = try await URLSession.shared.data(for: req)
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        return ((resp as? HTTPURLResponse)?.statusCode ?? 0, obj)
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
        }
    }
}
