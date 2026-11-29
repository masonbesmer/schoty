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
    /// Draft lives above the panes so it survives fold/rotation re-layout.
    @State private var drafts: [Int: String] = [:]

    var body: some View {
        AdaptivePanes(showSecondary: $showDetail) {
            List {
                Section("Server") { HealthSection(model: health) }
                Section("Layout proof (sample rows)") {
                    ForEach(1...20, id: \.self) { n in
                        Button("Sample item \(n)") { selection = n; showDetail = true }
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
                    }
                } else {
                    ContentUnavailableView("No selection", systemImage: "sidebar.right")
                }
            }
            .navigationTitle("Detail")
        }
    }
}

private struct HealthSection: View {
    @Bindable var model: ServerHealthModel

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
    }
}
