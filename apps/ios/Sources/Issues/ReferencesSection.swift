import SchotyAPI
import SwiftUI

typealias IssueBacklink = Components.Schemas.IssueBacklink

extension IssueAPI {
    /// Readable issues that reference `issue`, newest reference first (ADR 0060).
    func referencedBy(_ issue: String) async throws -> [IssueBacklink] {
        var items: [IssueBacklink] = []
        var cursor: String?
        repeat {
            switch try await session.run({
                try await $0.listIssueReferencedBy(path: .init(workspace: workspace, issue: issue), query: .init(cursor: cursor, limit: 100))
            }) {
            case .ok(let r): let page = try r.body.json; items += page.items; cursor = page.nextCursor
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        } while cursor != nil
        return items
    }
}

/// Chips for the issues the description references, and the issues that reference this one.
struct ReferencesSection: View {
    let store: ShellStore
    let issue: Issue
    @Binding var selection: String?
    /// Nil while loading.
    @State private var backlinks: [IssueBacklink]?
    @State private var error: String?

    var body: some View {
        let references = RichText.references(issue.description)
        if !references.isEmpty {
            Section(titled: "References") {
                ForEach(references, id: \.self) { reference in
                    switch reference {
                    case let .issue(_, key, title, status):
                        Button { selection = key } label: { ReferenceChip(key: key, title: title, status: status) }
                            .accessibilityIdentifier("reference-\(key)")
                    case .unavailable:
                        Label(RichText.unavailableReference, systemImage: "lock")
                            .foregroundStyle(.readableSecondary)
                            .accessibilityIdentifier("reference-unavailable")
                    }
                }
            }
        }
        Section(titled: "Referenced by") {
            if let error { Text(error).foregroundStyle(.readableRed) }
            else if backlinks == nil { Text("Loading…").foregroundStyle(.readableSecondary) }
            else if backlinks?.isEmpty == true { Text("No other issue references this one.").foregroundStyle(.readableSecondary) }
            ForEach(backlinks ?? [], id: \.self) { link in
                Button { selection = link.key } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        ReferenceChip(key: link.key, title: link.title, status: link.statusName ?? link.status)
                        Text(link.source == .comment ? "In a comment" : "In the description")
                            .font(.caption).foregroundStyle(.readableSecondary)
                    }
                }
                .accessibilityIdentifier("referencedBy-\(link.key)")
            }
        }
        .task(id: "\(issue.id)-\(store.revision)") {
            do { backlinks = try await store.api.referencedBy(issue.id); error = nil }
            catch { if !Task.isCancelled { self.error = "References could not be loaded: \(describe(error))" } }
        }
    }
}

private struct ReferenceChip: View {
    let key: String
    let title: String?
    let status: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(key).font(.caption.monospaced()).foregroundStyle(.readableSecondary)
            if let title { Text(title).foregroundStyle(.primary) }
            Spacer(minLength: 0)
            if let status { Text(status).font(.caption).foregroundStyle(.readableSecondary) }
        }
        .accessibilityElement(children: .combine)
    }
}
