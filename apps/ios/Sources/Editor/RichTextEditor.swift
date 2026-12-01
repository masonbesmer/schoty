import SwiftUI
import WebKit

/// SwiftUI host for an `EditorController`. The controller (and its WKWebView) is owned by
/// the caller, so pane re-layout on fold/rotation re-parents the same web view instead of
/// recreating it, preserving unsaved content, selection and focus.
///
/// Each representable instance gets its own container. During a layout switch SwiftUI may
/// build the new host before tearing down the old one; returning the shared web view
/// directly let the old host's teardown detach it from the new pane (observed on the Duo
/// simulator, ADR 0005). The container is discarded instead, and the web view is
/// re-attached on every update.
struct RichTextEditor: UIViewRepresentable {
    let controller: EditorController
    @State private var height: Double = 120

    func makeUIView(context: Context) -> UIView {
        controller.onHeight = { px in height = max(px, 120) }
        controller.onOpenLink = { url in UIApplication.shared.open(url) }
        let container = UIView()
        controller.host = container // newest host owns the web view
        attach(to: container)
        return container
    }

    func updateUIView(_ container: UIView, context: Context) {
        if controller.host == nil || controller.host?.window == nil { controller.host = container }
        attach(to: container)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 320, height: height)
    }

    private func attach(to container: UIView) {
        let web = controller.webView
        guard controller.host === container, web.superview !== container else { return }
        web.removeFromSuperview()
        web.translatesAutoresizingMaskIntoConstraints = false
        web.accessibilityIdentifier = controller.identifier
        container.addSubview(web)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            web.topAnchor.constraint(equalTo: container.topAnchor),
            web.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
    }
}
