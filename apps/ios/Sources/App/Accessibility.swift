import SwiftUI

// The system secondary gray and red are below 4.5:1 on grouped backgrounds; these pass in
// light and dark mode (accessibility audit, docs/18-v0.6.md V6-6).
extension ShapeStyle where Self == Color {
    static var readableSecondary: Color { Color("SecondaryText") }
    static var readableRed: Color { Color("Destructive") }
}

extension Section where Parent == Text, Footer == EmptyView, Content: View {
    /// A section whose title has readable contrast.
    init(titled title: LocalizedStringKey, @ViewBuilder content: () -> Content) {
        self.init(content: content) { Text(title).foregroundStyle(.readableSecondary) }
    }

    @_disfavoredOverload
    init<S: StringProtocol>(titled title: S, @ViewBuilder content: () -> Content) {
        self.init(content: content) { Text(title).foregroundStyle(.readableSecondary) }
    }
}

/// Icon and title in a row: the sidebar's own label style keeps the title on one line, so
/// it was cut off at larger Dynamic Type sizes.
struct WrappingLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack {
            configuration.icon.foregroundStyle(.tint)
            configuration.title
        }
    }
}
