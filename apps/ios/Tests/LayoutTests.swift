import Foundation
import Testing
@testable import Schoty

struct PaneLayoutTests {
    @Test(arguments: [
        (Posture.unavailable, false, false, false, PaneLayout.single),
        (.unavailable, false, false, true, .sideBySide),
        (.closed, false, false, false, .single),
        (.fullyOpen, true, false, false, .sideBySide),
        (.partiallyOpen, true, true, false, .stacked),
        (.partiallyOpen, true, false, false, .sideBySide),
        (.partiallyOpen, false, false, false, .single),
    ])
    func resolves(posture: Posture, division: Bool, horizontal: Bool, regular: Bool, expected: PaneLayout) {
        #expect(PaneLayout.resolve(posture: posture, hasDivisionRegion: division, divisionIsHorizontal: horizontal, isRegularWidth: regular) == expected)
    }
}

struct ServerURLTests {
    @Test func normalizes() throws {
        #expect(try normalizeServerURL("Schoty.Example.lan/").absoluteString == "https://schoty.example.lan/api/v2")
        #expect(try normalizeServerURL("https://x.test/schoty/api/v2/").absoluteString == "https://x.test/schoty/api/v2")
        // A Schoty 1 address someone pastes still reaches the Schoty 2 API (ADR 0083).
        #expect(try normalizeServerURL("https://x.test/schoty/api/v1/").absoluteString == "https://x.test/schoty/api/v2")
        #expect(try normalizeServerURL("http://127.0.0.1:8080").absoluteString == "http://127.0.0.1:8080/api/v2")
    }

    @Test func rejectsUnsafe() {
        #expect(throws: ServerURLError.insecureRemote) { try normalizeServerURL("http://192.168.1.5") }
        #expect(throws: ServerURLError.invalid) { try normalizeServerURL("https://user:pw@host") }
        #expect(throws: ServerURLError.invalid) { try normalizeServerURL("ftp://host") }
        #expect(throws: ServerURLError.invalid) { try normalizeServerURL("   ") }
    }
}

struct NativeSignInTests {
    @Test func pkceIsS256OfVerifier() {
        let p = PKCE.random()
        #expect(p.verifier.count == 43)
        #expect(p.challenge.count == 43)
        #expect(p.challenge != p.verifier)
        #expect(PKCE.random().state != p.state)
    }

    @Test func callbackParsing() throws {
        #expect(try parseCallback(URL(string: "schoty://auth/callback?code=abc&state=s1")!, expectedState: "s1") == "abc")
        #expect(throws: SignInError.stateMismatch) { try parseCallback(URL(string: "schoty://auth/callback?code=abc&state=evil")!, expectedState: "s1") }
        #expect(throws: SignInError.badCallback) { try parseCallback(URL(string: "schoty://evil/callback?code=abc&state=s1")!, expectedState: "s1") }
        #expect(throws: SignInError.badCallback) { try parseCallback(URL(string: "https://auth/callback?code=abc&state=s1")!, expectedState: "s1") }
        #expect(throws: SignInError.badCallback) { try parseCallback(URL(string: "schoty://auth/callback?state=s1")!, expectedState: "s1") }
    }
}
