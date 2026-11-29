import SwiftUI

@main
struct AtlasApp: App {
    var body: some Scene {
        WindowGroup { RootView() }
    }
}

/// Phase 0 proof shell: real server health check plus the adaptive pane container.
/// The layout-proof list is labelled sample content and is replaced by the board in P4-2.
struct RootView: View {
    @State private var health = ServerHealthModel()
    @State private var selection: Int?
    @State private var showDetail = false
    /// Drafts live above the panes so they survive fold/rotation re-layout.
    @State private var drafts: [Int: String] = [:]
    @State private var editors: [Int: EditorController] = [:]

    var body: some View {
        AdaptivePanes(showSecondary: $showDetail) {
            List {
                Section("Server") { HealthSection(model: health) }
                Section("Layout proof (sample rows)") {
                    ForEach(1...20, id: \.self) { n in
                        Button("Sample item \(n)") { select(n) }
                            .accessibilityIdentifier("sample-\(n)")
                    }
                }
            }
            .navigationTitle("Atlas")
        } secondary: {
            Group {
                if let selection {
                    Form {
                        Section("Sample item \(selection)") {
                            TextField("Unsaved draft", text: Binding(
                                get: { drafts[selection, default: ""] },
                                set: { drafts[selection] = $0 }
                            ), axis: .vertical)
                            .accessibilityIdentifier("draftField")
                        }
                        Section("Description (bundled editor)") {
                            if let editor = editors[selection] {
                                RichTextEditor(controller: editor)
                            } else {
                                Text("Editor resources missing from app bundle.").foregroundStyle(.red)
                            }
                        }
                    }
                } else {
                    ContentUnavailableView("No selection", systemImage: "sidebar.right")
                }
            }
            .navigationTitle("Detail")
        }
    }

    /// Editors are created on selection, never in `body`: each owns a WKWebView and a
    /// web content process, so constructing one per body evaluation is unbounded.
    private func select(_ item: Int) {
        if editors[item] == nil { editors[item] = EditorController() }
        selection = item
        showDetail = true
    }
}

private struct HealthSection: View {
    @Bindable var model: ServerHealthModel
    @State private var signIn = NativeSignInModel()

    var body: some View {
        TextField("https://atlas.example.lan", text: $model.address)
            .textContentType(.URL)
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .accessibilityIdentifier("serverAddress")
        Button("Check connection") { Task { await model.check() } }
            .disabled(model.state == .checking)
            .accessibilityIdentifier("checkHealth")
        switch model.state {
        case .idle: EmptyView()
        case .checking: ProgressView()
        case .ok(let version): Label("Connected · \(version)", systemImage: "checkmark.circle").accessibilityIdentifier("healthOK")
        case .failed(let message): Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(.red).accessibilityIdentifier("healthError")
        }
        Button("Sign in with browser") {
            Task { if let url = try? normalizeServerURL(model.address) { await signIn.signIn(apiURL: url) } }
        }
        .disabled(signIn.state == .inProgress)
        .accessibilityIdentifier("signIn")
        switch signIn.state {
        case .idle: EmptyView()
        case .inProgress: ProgressView()
        case .signedIn(let user, let replayRejected):
            Label("Signed in · user \(user)… · code replay \(replayRejected ? "rejected" : "ACCEPTED")", systemImage: replayRejected ? "person.badge.key" : "exclamationmark.octagon")
                .accessibilityIdentifier("signedIn")
        case .failed(let message): Label(message, systemImage: "xmark.octagon").foregroundStyle(.red).accessibilityIdentifier("signInError")
        }
    }
}
