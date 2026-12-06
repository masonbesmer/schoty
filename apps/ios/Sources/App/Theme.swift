import SchotyAPI
import SwiftUI
import UIKit

/// Surfaces of the Jira-style design shared with the web client (ADR 0072): grey board
/// columns, raised white cards and neutral status lozenges, in light and dark mode.
extension ShapeStyle where Self == Color {
    static var boardColumn: Color { dynamic(light: 0xF1F2F4, dark: 0x161A1D) }
    static var card: Color { dynamic(light: 0xFFFFFF, dark: 0x22272B) }
    static var lozenge: Color { dynamic(light: 0xE9EBEE, dark: 0x2C333A) }
    static var ink: Color { dynamic(light: 0x172B4D, dark: 0xDEE4EA) }
    /// The card shadow color: navy in light mode, near black in dark mode.
    static var raised: Color { Color(UIColor { $0.userInterfaceStyle == .dark ? .black : UIColor(rgb: 0x091E42) }) }

    private static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(UIColor { UIColor(rgb: $0.userInterfaceStyle == .dark ? dark : light) })
    }
}

extension UIColor {
    convenience init(rgb: UInt32) {
        self.init(red: CGFloat(rgb >> 16 & 0xFF) / 255, green: CGFloat(rgb >> 8 & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    }
}

/// A status as an uppercase lozenge, as on the web board and issue tables.
struct StatusLozenge: View {
    let name: String

    var body: some View {
        Text(name.uppercased())
            .font(.caption2.weight(.bold))
            .foregroundStyle(.ink)
            .padding(.horizontal, 4)
            .padding(.vertical, 1)
            .background(.lozenge, in: .rect(cornerRadius: 3))
            .accessibilityLabel(name)
    }
}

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
