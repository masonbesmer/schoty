import SchotyAPI
import SwiftUI

/// New dates for an issue and the server's plan for its `blocks` successors (ADR 0049):
/// preview the changes and the issues that will not move, then apply that exact plan.
/// A plan that went stale or expired is dropped and must be previewed again.
struct RescheduleSheet: View {
    let store: WorkspaceStore
    let issue: Issue
    @Environment(\.dismiss) private var dismiss
    @State private var startDate: String?
    @State private var dueDate: String?
    @State private var preview: ReschedulePreview?
    @State private var busy = false
    @State private var error: String?

    init(store: WorkspaceStore, issue: Issue) {
        self.store = store
        self.issue = issue
        _startDate = State(initialValue: issue.startDate)
        _dueDate = State(initialValue: issue.dueDate)
    }

    /// Only changed dates are sent; an omitted date keeps its current value.
    private var newStart: String? { startDate != issue.startDate ? startDate : nil }
    private var newDue: String? { dueDate != issue.dueDate ? dueDate : nil }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    OptionalDate(name: "Start date", text: $startDate)
                    OptionalDate(name: "Due date", text: $dueDate)
                } header: {
                    Text("New dates for \(issue.key)").foregroundStyle(.readableSecondary)
                } footer: {
                    Text("Dependent issues in this project move to start after the issues that block them. Clear dates in the issue’s own fields.").foregroundStyle(.readableSecondary)
                }
                Section {
                    Button("Preview changes") { load() }
                        .disabled(busy || (newStart == nil && newDue == nil))
                        .accessibilityIdentifier("previewReschedule")
                }
                if let preview { plan(preview) }
                if let error {
                    Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityIdentifier("rescheduleError") }
                }
            }
            .disabled(busy)
            .navigationTitle("Reschedule")
            .navigationBarTitleDisplayMode(.inline)
            .onChange(of: startDate) { preview = nil }
            .onChange(of: dueDate) { preview = nil }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") { apply() }.disabled(busy || preview == nil).accessibilityIdentifier("applyReschedule")
                }
            }
        }
    }

    @ViewBuilder private func plan(_ preview: ReschedulePreview) -> some View {
        Section(titled: "Changes (\(preview.changes.count))") {
            if preview.changes.isEmpty { Text("No issue needs new dates.").foregroundStyle(.readableSecondary) }
            ForEach(preview.changes, id: \.issue.id) { change in
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "\(change.issue.key) \(change.issue.title)")
                    Text("Start \(change.oldStartDate ?? "none") → \(change.startDate ?? "none")").font(.caption)
                    Text("Due \(change.oldDueDate ?? "none") → \(change.dueDate ?? "none")").font(.caption)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("rescheduleChange-\(change.issue.key)")
            }
        }
        if !preview.conflicts.isEmpty {
            Section(titled: "Not moved (\(preview.conflicts.count))") {
                ForEach(preview.conflicts, id: \.issue.id) { conflict in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: "\(conflict.issue.key) \(conflict.issue.title)")
                        Text(reason(conflict.reason)).font(.caption).foregroundStyle(.readableSecondary)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("rescheduleConflict-\(conflict.issue.key)")
                }
            }
        }
        Section {
            Text("This preview can be applied until \(preview.expiresAt.formatted(date: .omitted, time: .shortened)).")
                .font(.footnote).foregroundStyle(.readableSecondary)
        }
    }

    private func reason(_ reason: Components.Schemas.RescheduleConflict.ReasonPayload) -> String {
        switch reason {
        case .closed: "Done or canceled"
        case .otherProject: "In another project"
        case .noDates: "Missing a start or due date"
        case .cycle: "On a dependency cycle"
        case .blockedByCycle: "After a dependency cycle"
        }
    }

    private func load() {
        busy = true
        Task {
            defer { busy = false }
            do {
                preview = try await store.api.previewReschedule(issue.id, startDate: newStart, dueDate: newDue)
                error = nil
            } catch { preview = nil; self.error = describe(error) }
        }
    }

    private func apply() {
        guard let token = preview?.token else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                _ = try await store.api.applyReschedule(issue.id, token: token)
                store.changed()
                dismiss()
            } catch {
                // Stale, expired or used plans cannot be retried; the person previews again.
                preview = nil
                self.error = describe(error)
            }
        }
    }
}
