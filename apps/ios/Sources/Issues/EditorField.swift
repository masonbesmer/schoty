import SchotyAPI
import SwiftUI

/// The shared rich-text editor, blocked behind a loading state until the page is ready
/// (taps before `ready` would otherwise be lost, ADR 0005).
struct EditorField: View {
    let controller: EditorController
    let label: String
    @State private var ready = false

    var body: some View {
        RichTextEditor(controller: controller)
            .accessibilityLabel(label)
            .overlay { if !ready { ProgressView("Loading editor…") } }
            .allowsHitTesting(ready)
            .onAppear {
                ready = controller.isReady
                controller.onReady = { ready = true }
            }
    }
}

/// Formatting, mention and issue-link controls for the focused editor, shown above the
/// keyboard. Mentions and issue links are looked up natively through the authorized
/// search API; only the chosen ID and label are sent into the editor.
struct EditorToolbar: View {
    let controller: EditorController
    let pick: (Components.Schemas.SearchResultKind) -> Void
    @State private var failed = false

    private static let formats: [(String, String, String)] = [
        ("bold", "bold", "Bold"), ("italic", "italic", "Italic"), ("code", "chevron.left.forwardslash.chevron.right", "Code"),
        ("heading2", "textformat.size", "Heading"), ("bulletList", "list.bullet", "Bulleted list"),
        ("taskList", "checklist", "Checklist"),
    ]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 20) {
                ForEach(Self.formats, id: \.0) { format, icon, name in
                    Button(name, systemImage: icon) {
                        Task { do { try await controller.format(format); failed = false } catch { failed = true } }
                    }
                    .accessibilityIdentifier("\(controller.identifier)-\(format)")
                }
                Button("Mention", systemImage: "at") { pick(.user) }.accessibilityIdentifier("\(controller.identifier)-mention")
                Button("Link issue", systemImage: "number") { pick(.issue) }.accessibilityIdentifier("\(controller.identifier)-issueRef")
                if failed { Image(systemName: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityLabel("The editor did not accept that change.") }
            }
            .labelStyle(.iconOnly)
            .padding(.horizontal)
            .frame(minHeight: 44)
        }
        .background(.bar)
    }
}

extension Components.Schemas.SearchResultKind: @retroactive Identifiable {
    public var id: String { rawValue }
}

/// Finds a person or an issue the signed-in user can access.
struct ReferencePicker: View {
    let store: WorkspaceStore
    let kind: Components.Schemas.SearchResultKind
    let done: (SearchResult?) -> Void
    @State private var text = ""
    @State private var results: [SearchResult] = []
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) }
                if !text.isEmpty && results.isEmpty && error == nil { Text("No matches you can access.").foregroundStyle(.readableSecondary) }
                ForEach(results, id: \.id) { item in
                    Button { done(item) } label: {
                        HStack {
                            if let key = item.key { Text(key).font(.caption.monospaced()) }
                            Text(item.name)
                        }
                    }
                    .accessibilityIdentifier("pick-\(item.key ?? item.name)")
                }
            }
            .navigationTitle(kind == .user ? "Mention someone" : "Link an issue")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: kind == .user ? "Name" : "Key or title")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { done(nil) } } }
            .task(id: text) {
                let query = text.trimmingCharacters(in: .whitespaces)
                guard !query.isEmpty else { results = []; return }
                try? await Task.sleep(for: .milliseconds(250))
                do { results = try await store.api.search(query, kind: kind).filter { $0.kind == kind }; error = nil }
                catch { if !Task.isCancelled { self.error = describe(error) } }
            }
        }
    }
}
