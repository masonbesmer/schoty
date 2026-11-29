import Foundation
import Testing
@testable import Atlas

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
        #expect(try normalizeServerURL("Atlas.Example.lan/").absoluteString == "https://atlas.example.lan/api/v1")
        #expect(try normalizeServerURL("https://x.test/atlas/api/v1/").absoluteString == "https://x.test/atlas/api/v1")
        #expect(try normalizeServerURL("http://127.0.0.1:8080").absoluteString == "http://127.0.0.1:8080/api/v1")
    }

    @Test func rejectsUnsafe() {
        #expect(throws: ServerURLError.insecureRemote) { try normalizeServerURL("http://192.168.1.5") }
        #expect(throws: ServerURLError.invalid) { try normalizeServerURL("https://user:pw@host") }
        #expect(throws: ServerURLError.invalid) { try normalizeServerURL("ftp://host") }
        #expect(throws: ServerURLError.invalid) { try normalizeServerURL("   ") }
    }
}
