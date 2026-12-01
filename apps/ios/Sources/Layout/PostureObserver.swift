import SwiftUI
import UIKit

/// Attaches UIHingeInteraction (iOS 27.1+) and samples division reserved regions on layout.
/// Symbols verified against iPhoneOS27.2.sdk headers UIHinge.h, UIHingeInteraction.h,
/// UIViewReservedRegion.h (see docs/adr/0003-duo-adaptive-layout.md).
struct PostureObserver: UIViewRepresentable {
    let model: PostureModel

    func makeUIView(context: Context) -> ObserverView {
        let view = ObserverView()
        view.model = model
        view.isUserInteractionEnabled = false
        if #available(iOS 27.1, *) {
            let interaction = UIHingeInteraction { [weak model, weak view] _, update in
                guard let model else { return }
                guard let hinge = update.hinge else {
                    // A nil hinge also arrives when this view leaves its window; an
                    // observer that SwiftUI is replacing must not overwrite the new one.
                    if view?.window != nil { model.update(posture: .unknown, angle: nil) }
                    return
                }
                model.update(posture: Posture(hinge.status), angle: Double(hinge.angle))
            }
            view.addInteraction(interaction)
        }
        return view
    }

    func updateUIView(_ uiView: ObserverView, context: Context) {}

    final class ObserverView: UIView {
        weak var model: PostureModel?

        override func layoutSubviews() {
            super.layoutSubviews()
            sampleRegions()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            sampleRegions()
        }

        private func sampleRegions() {
            guard #available(iOS 27.1, *), window != nil else { return }
            let frames = reservedRegions(kind: .division).filter(\.isActive).map(\.frame)
            model?.update(divisionRegions: frames)
        }
    }
}

@available(iOS 27.1, *)
extension Posture {
    init(_ status: UIHinge.Status) {
        switch status {
        case .closed: self = .closed
        case .partiallyOpen: self = .partiallyOpen
        case .fullyOpen: self = .fullyOpen
        case .unknown: self = .unknown
        @unknown default: self = .unknown
        }
    }
}
