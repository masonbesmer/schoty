import SchotyAPI
import SwiftUI

/// Organization search over everything the account can read, grouped by kind.
struct SearchView: View {
    let store: WorkspaceStore
    @Binding var selection: String?
    @State private var text = ""
    @State private var results: [SearchResult] = []
    @State private var searched = ""
    @State private var error: String?

    private static let groups: [(Components.Schemas.SearchResultKind, String)] = [
        (.issue, "Issues"), (.project, "Projects"), (.label, "Labels"), (.user, "People"),
    ]

    var body: some View {
        List {
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) }
            if !searched.isEmpty && results.isEmpty && error == nil { Text("No matches you can access.").foregroundStyle(.readableSecondary) }
            ForEach(Self.groups, id: \.0) { kind, title in
                let items = results.filter { $0.kind == kind }
                if !items.isEmpty {
                    Section(title) {
                        ForEach(items, id: \.id) { item in
                            if kind == .issue, let key = item.key {
                                Button { selection = key } label: { label(item) }.accessibilityIdentifier("result-\(key)")
                            } else { label(item) }
                        }
                    }
                }
            }
        }
        .navigationTitle("Search")
        .searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Issues, projects, people")
        .task(id: text) {
            let query = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !query.isEmpty, query.count <= 200 else { results = []; searched = ""; return }
            try? await Task.sleep(for: .milliseconds(250)) // Debounce typing.
            guard !Task.isCancelled else { return }
            do {
                results = try await store.api.search(query)
                searched = query
                error = nil
            } catch {
                if !Task.isCancelled { self.error = describe(error) }
            }
        }
    }

    private func label(_ item: SearchResult) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                if let key = item.key { Text(key).font(.caption.monospaced()).foregroundStyle(.readableSecondary) }
                Text(item.name)
            }
            if let snippet = item.snippet { Text(snippet).font(.caption).foregroundStyle(.readableSecondary).lineLimit(2) }
        }
        .accessibilityElement(children: .combine)
    }
}
