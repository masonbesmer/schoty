import SwiftUI

/// Primary/secondary pane container. Chooses single, side-by-side or stacked layout from
/// public posture/region signals and size class; never from device names or fixed sizes.
/// Content views are created once and keep their identity across geometry changes so
/// selection, scroll position and drafts survive folding and rotation.
struct AdaptivePanes<Primary: View, Secondary: View>: View {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var posture = PostureModel()
    @Binding var showSecondary: Bool
    @ViewBuilder var primary: Primary
    @ViewBuilder var secondary: Secondary

    var body: some View {
        let layout = PaneLayout.resolve(
            posture: posture.posture,
            hasDivisionRegion: !posture.divisionRegions.isEmpty,
            divisionIsHorizontal: posture.divisionIsHorizontal,
            isRegularWidth: sizeClass == .regular
        )
        GeometryReader { geo in
            content(layout: layout, size: geo.size)
        }
        .background { PostureObserver(model: posture) }
        .overlay(alignment: .bottomLeading) { PostureBadge(posture: posture, layout: layout) }
        .animation(.default, value: layout)
    }

    @ViewBuilder
    private func content(layout: PaneLayout, size: CGSize) -> some View {
        switch layout {
        case .single:
            NavigationStack {
                primary.navigationDestination(isPresented: $showSecondary) { secondary }
            }
        case .sideBySide:
            HStack(spacing: 0) {
                NavigationStack { primary }.frame(width: dividerOffset(for: size.width, region: posture.divisionRegions.first?.minX))
                Divider()
                NavigationStack { secondary }
            }
        case .stacked:
            VStack(spacing: 0) {
                NavigationStack { primary }.frame(height: dividerOffset(for: size.height, region: posture.divisionRegions.first?.minY))
                Divider()
                NavigationStack { secondary }
            }
        }
    }

    /// Align the split to the division region when the system reports one, otherwise 50/45%.
    private func dividerOffset(for length: CGFloat, region: CGFloat?) -> CGFloat {
        if let region, region > 0, region < length { return region }
        return length * 0.5
    }
}

/// Visible diagnostic used as Phase 0 posture evidence; accessible to assistive technologies and UI tests.
struct PostureBadge: View {
    let posture: PostureModel
    let layout: PaneLayout

    var body: some View {
        // UIHinge.angle is undocumented in the header; observed values match radians (ADR 0003).
        let angle = posture.hingeAngle.map { String(format: "%.2f rad/%.0f°", $0, $0 * 180 / .pi) } ?? "–"
        Text("\(posture.posture.rawValue) · \(angle) · div \(posture.divisionRegions.count) · \(layout.rawValue)")
            .font(.caption2.monospaced())
            .padding(6)
            .background(.thinMaterial, in: .capsule)
            .padding(8)
            .accessibilityIdentifier("postureBadge")
            .accessibilityLabel("Posture \(posture.posture.rawValue), layout \(layout.rawValue)")
    }
}
