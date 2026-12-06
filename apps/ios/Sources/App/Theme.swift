import SchotyAPI
import SwiftUI
import UIKit

/// Surfaces of the Jira-style design shared with the web client (ADR 0072): grey board
/// columns, raised white cards and status lozenges, in light and dark mode.
extension ShapeStyle where Self == Color {
    static var boardColumn: Color { dynamic(light: 0xF1F2F4, dark: 0x161A1D) }
    static var card: Color { dynamic(light: 0xFFFFFF, dark: 0x22272B) }
    static var lozenge: Color { dynamic(light: 0xE9EBEE, dark: 0x2C333A) }
    static var ink: Color { dynamic(light: 0x172B4D, dark: 0xDEE4EA) }
    /// The card shadow color: navy in light mode, near black in dark mode.
    static var raised: Color { Color(UIColor { $0.userInterfaceStyle == .dark ? .black : UIColor(rgb: 0x091E42) }) }

    static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(UIColor { UIColor(rgb: $0.userInterfaceStyle == .dark ? dark : light) })
    }
}

extension UIColor {
    convenience init(rgb: UInt32) {
        self.init(red: CGFloat(rgb >> 16 & 0xFF) / 255, green: CGFloat(rgb >> 8 & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    }
}

/// A status as an uppercase lozenge with its category symbol and colour, as on the web (ADR 0073).
/// A status on any category's default colour takes its category pair; any other workflow colour
/// fills the lozenge, with black or white text.
struct StatusLozenge: View {
    let name: String
    var status: Components.Schemas.WorkflowStatus?

    var body: some View {
        label
        .font(.caption2.weight(.bold))
        .foregroundStyle(colors.text)
        .padding(.horizontal, 4)
        .padding(.vertical, 1)
        .background(colors.background, in: .rect(cornerRadius: 3))
        .accessibilityLabel(name)
    }

    /// One Text with the symbol inline, so the symbol scales with Dynamic Type like the name.
    private var label: Text {
        if let status { Text("\(Image(systemName: status.category.symbol)) \(name.uppercased())") } else { Text(name.uppercased()) }
    }

    private var colors: (background: Color, text: Color) {
        guard let status else { return (.lozenge, .ink) }
        // Any server default counts as uncustomised, so a status moved to another category takes that category's colours.
        let defaults = Components.Schemas.StatusCategory.allCases.map(\.defaultColor)
        guard !defaults.contains(status.color.lowercased()), let fill = UInt32(status.color.dropFirst(), radix: 16) else {
            let pair = status.category.colors
            return (Color.dynamic(light: pair.light.background, dark: pair.dark.background), Color.dynamic(light: pair.light.text, dark: pair.dark.text))
        }
        return (Color(UIColor(rgb: fill)), Color(UIColor(rgb: onColor(fill))))
    }
}

extension Components.Schemas.StatusCategory {
    var symbol: String {
        switch self {
        case .backlog: "circle.dashed"
        case .todo: "circle"
        case .active: "circle.lefthalf.filled"
        case .done: "checkmark.circle"
        case .canceled: "xmark.circle"
        }
    }

    /// The colour the server gives a new status of this category.
    var defaultColor: String {
        switch self {
        case .backlog, .canceled: "#64748b"
        case .todo: "#475569"
        case .active: "#2563eb"
        case .done: "#15803d"
        }
    }

    /// Lozenge background and text per mode: the web's status tokens (packages/design-tokens/src/tokens.css).
    var colors: (light: (background: UInt32, text: UInt32), dark: (background: UInt32, text: UInt32)) {
        switch self {
        case .backlog: ((0xDCDFE4, 0x44546F), (0x2C333A, 0x9FADBC))
        case .todo: ((0xDCDFE4, 0x172B4D), (0x38414A, 0xDEE4EA))
        case .active: ((0xCCE0FF, 0x0055CC), (0x09326C, 0x85B8FF))
        case .done: ((0xBAF3DB, 0x216E4E), (0x164B35, 0x7EE2B8))
        case .canceled: ((0xF1F2F4, 0x44546F), (0x2C333A, 0x9FADBC))
        }
    }
}

/// WCAG 2 contrast ratio of two 0xRRGGBB colours.
func contrast(_ a: UInt32, _ b: UInt32) -> Double {
    func luminance(_ rgb: UInt32) -> Double {
        func channel(_ shift: UInt32) -> Double {
            let value = Double(rgb >> shift & 0xFF) / 255
            return value <= 0.03928 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
    }
    let (high, low) = (max(luminance(a), luminance(b)), min(luminance(a), luminance(b)))
    return (high + 0.05) / (low + 0.05)
}

/// Black or white, whichever reads better on a fill; either way at least 4.58:1.
func onColor(_ fill: UInt32) -> UInt32 { contrast(fill, 0xFFFFFF) >= contrast(fill, 0x000000) ? 0xFFFFFF : 0x000000 }

/// A priority as a glyph, its name and its color, so color is never the only cue.
struct PriorityLabel: View {
    let priority: Components.Schemas.Priority

    var body: some View {
        Label {
            Text(priority.label)
        } icon: {
            Image(systemName: symbol).accessibilityHidden(true)
        }
        .labelStyle(.titleAndIcon)
        .font(.caption.weight(.semibold))
        .foregroundStyle(style)
    }

    private var symbol: String {
        switch priority {
        case .urgent: "chevron.up.2"
        case .high: "arrow.up"
        case .medium: "equal"
        default: "arrow.down"
        }
    }

    private var style: Color {
        switch priority {
        case .urgent, .high: .readableRed
        case .medium: .readableWarning
        default: .readableSecondary
        }
    }
}
