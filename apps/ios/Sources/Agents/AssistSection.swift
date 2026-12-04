import SchotyAPI
import SwiftUI

/// AI assist on the issue: a summary from a provider the organization enabled (V4-2).
struct AssistSection: View {
    let store: WorkspaceStore
    let issue: Issue
    @State private var summarizing = false

    var body: some View {
        Section(titled: "AI assist") {
            Button("Summarize", systemImage: "text.badge.star") { summarizing = true }
                .accessibilityIdentifier("summarizeIssue")
        }
        .sheet(isPresented: $summarizing) {
            NavigationStack { SummarizeView(store: store, issue: issue) }
        }
    }
}

/// Chooses a provider and the issue fields it may receive, then shows the summary as plain text.
private struct SummarizeView: View {
    let store: WorkspaceStore
    let issue: Issue
    @Environment(\.dismiss) private var dismiss
    @State private var providers: [AssistProvider]?
    @State private var providerID = ""
    @State private var fields: Set<AssistField> = [.title]
    @State private var result: Components.Schemas.AssistSummary?
    @State private var busy = false
    @State private var error: String?

    private var provider: AssistProvider? { providers?.first { $0.id == providerID } }

    var body: some View {
        Form {
            if let providers {
                if providers.isEmpty {
                    Text("No AI provider is available. An administrator can add one on the web.").foregroundStyle(.readableSecondary)
                } else {
                    Section {
                        Picker("Provider", selection: $providerID) {
                            ForEach(providers, id: \.id) { Text(verbatim: "\($0.name) (\($0.model))").tag($0.id) }
                        }
                        .accessibilityIdentifier("assistProvider")
                    }
                    Section {
                        ForEach(provider?.allowedFields ?? [], id: \.self) { field in
                            Toggle(field.label, isOn: Binding(
                                get: { fields.contains(field) },
                                set: { if $0 { fields.insert(field) } else { fields.remove(field) } }))
                                .accessibilityIdentifier("assistField-\(field.rawValue)")
                        }
                    } header: {
                        Text("Send to the provider").foregroundStyle(.readableSecondary)
                    } footer: {
                        Text("Only these fields leave the server. Nothing but usage is stored.").foregroundStyle(.readableSecondary)
                    }
                }
            } else if error == nil {
                ProgressView()
            }
            if let error { Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityIdentifier("assistError") } }
            if let result {
                Section(titled: "Summary") {
                    Text(verbatim: result.summary).textSelection(.enabled).accessibilityIdentifier("assistSummary")
                    if let input = result.usage.inputTokens, let output = result.usage.outputTokens {
                        Text("\(input + output) tokens").font(.caption).foregroundStyle(.readableSecondary)
                    }
                }
            }
        }
        .navigationTitle("Summarize \(issue.key)")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() }.accessibilityIdentifier("closeSummarize") }
            ToolbarItem(placement: .confirmationAction) {
                Button("Summarize") { summarize() }
                    .disabled(busy || provider == nil || chosen.isEmpty)
                    .accessibilityIdentifier("confirmSummarize")
            }
        }
        .task {
            do {
                let loaded = try await store.api.assistProviders()
                providerID = loaded.first?.id ?? ""
                providers = loaded
            } catch { self.error = describe(error) }
        }
    }

    /// The selected fields the chosen provider allows, in the provider's order.
    private var chosen: [AssistField] { (provider?.allowedFields ?? []).filter(fields.contains) }

    private func summarize() {
        guard let provider else { return }
        busy = true
        result = nil
        Task {
            defer { busy = false }
            do {
                result = try await store.api.summarize(issue.id, provider: provider.id, fields: chosen)
                error = nil
            } catch { self.error = describe(error) }
        }
    }
}
