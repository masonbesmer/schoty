import Observation
import UIKit

/// Device posture as reported by public UIKit APIs only (UIHingeInteraction, iOS 27.1+).
/// No accelerometer inference, no private API. On iOS 26 or hardware without a hinge
/// the posture stays `.unavailable` and layout falls back to size classes.
enum Posture: String, Sendable, Equatable {
    case unavailable, unknown, closed, partiallyOpen, fullyOpen
}

/// Pure mapping from layout inputs to the Schoty pane layout, unit-tested without a device.
enum PaneLayout: String, Sendable, Equatable {
    /// Single navigation stack (outer display, compact width).
    case single
    /// Board primary + detail secondary side by side (inner display unfolded, or regular width).
    case sideBySide
    /// Board above, detail/actions below the division region (partially folded).
    case stacked

    static func resolve(posture: Posture, hasDivisionRegion: Bool, divisionIsHorizontal: Bool, isRegularWidth: Bool) -> PaneLayout {
        if posture == .partiallyOpen, hasDivisionRegion, divisionIsHorizontal { return .stacked }
        if hasDivisionRegion { return .sideBySide }
        return isRegularWidth ? .sideBySide : .single
    }
}

@MainActor @Observable
final class PostureModel {
    private(set) var posture: Posture = .unavailable
    private(set) var hingeAngle: Double?
    /// Frames of active `.division` reserved regions in the observed view's coordinates.
    private(set) var divisionRegions: [CGRect] = []

    func update(posture: Posture, angle: Double?) {
        self.posture = posture
        hingeAngle = angle
    }

    func update(divisionRegions: [CGRect]) {
        if divisionRegions != self.divisionRegions { self.divisionRegions = divisionRegions }
    }

    var divisionIsHorizontal: Bool {
        guard let r = divisionRegions.first else { return false }
        return r.width > r.height
    }
}
