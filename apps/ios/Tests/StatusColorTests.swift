import SchotyAPI
import Testing
@testable import Schoty

/// Status lozenge colours keep WCAG AA text contrast in both modes (ADR 0073, gate N02).
struct StatusColorTests {
    @Test(arguments: Components.Schemas.StatusCategory.allCases)
    func categoryPairsKeepContrast(category: Components.Schemas.StatusCategory) {
        let pair = category.colors
        #expect(contrast(pair.light.text, pair.light.background) >= 4.5)
        #expect(contrast(pair.dark.text, pair.dark.background) >= 4.5)
    }

    @Test func customColoursGetReadableText() {
        for fill in stride(from: UInt32(0), to: 0x1000000, by: 0x0F0F0F) {
            #expect(contrast(onColor(fill), fill) >= 4.5, "\(String(fill, radix: 16))")
        }
        #expect(onColor(0x2563EB) == 0xFFFFFF)
        #expect(onColor(0xFACC15) == 0x000000)
    }
}
