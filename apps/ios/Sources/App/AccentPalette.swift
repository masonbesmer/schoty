import SchotyAPI
import SwiftUI
import UIKit

typealias Accent = Components.Schemas.Accent

/// The account's accent color (`/me/preferences`, ADR 0059). Each has a light and a dark value
/// with at least 4.5:1 contrast for text and controls on white, grouped and dark backgrounds,
/// and for `OnAccent` text on an accent fill (AccentPaletteTests). Blue is the asset catalog's
/// `AccentColor`, which the app shows before the preference loads.
enum AccentPalette {
    static func rgb(_ accent: Accent) -> (light: UInt32, dark: UInt32) {
        switch accent {
        case .blue: (0x0060D0, 0x4DA3FF)
        case .purple: (0x7B3FC4, 0xBF9BFF)
        case .pink: (0xC2185B, 0xFF85B5)
        case .red: (0xC4001A, 0xFF7A70)
        case .orange: (0xA04A00, 0xFF9F0A)
        case .green: (0x1D7A35, 0x4CD964)
        case .teal: (0x00737A, 0x40C8D0)
        case .graphite: (0x5C5C61, 0xAEAEB2)
        }
    }

    static func color(_ accent: Accent) -> Color {
        let (light, dark) = rgb(accent)
        return Color(UIColor { $0.userInterfaceStyle == .dark ? uiColor(dark) : uiColor(light) })
    }

    private static func uiColor(_ rgb: UInt32) -> UIColor {
        UIColor(red: CGFloat((rgb >> 16) & 0xFF) / 255, green: CGFloat((rgb >> 8) & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    }
}
