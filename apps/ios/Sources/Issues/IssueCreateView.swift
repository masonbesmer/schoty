import SchotyAPI
import SwiftUI

/// Full issue creation. With `parent`, the new issue becomes its child.
struct IssueCreateView: View {
    let store: WorkspaceStore
    let project: ProductProject
    let parent: Issue?
    let onCreated: (Issue) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var types: [ProjectIssueType] = []
    @State private var title = ""
    @State private var typeKey = ""
    @State private var priority = Priority.none
    @State private var dueDate: String?
    @State private var description = ""
    @State private var fields: FieldEdits = [:]
    @State private var busy = false
    @State private var error: String?

    private var active: [ProjectIssueType] { types.filter(\.active) }
    private var config: ProjectIssueType? {
        active.config(typeKey) ?? active.config("task") ?? active.first
    }

    var body: some View {
        NavigationStack {
            Form {
                if let parent { Section { LabeledContent("Parent", value: "\(parent.key) \(parent.title)") } }
                Section {
                    TextField("Title", text: $title, axis: .vertical).accessibilityIdentifier("createTitle")
                    Picker("Type", selection: Binding(get: { config?._type.key ?? "" }, set: { typeKey = $0; fields = [:] })) {
                        ForEach(active, id: \._type.key) { Text($0._type.settings.name).tag($0._type.key) }
                    }
                    Picker("Priority", selection: $priority) {
                        ForEach(Priority.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    OptionalDate(name: "Due date", text: $dueDate)
                }
                FieldInputs(config: config, current: [:], edits: $fields)
                Section("Description") {
                    TextField("Description", text: $description, axis: .vertical).lineLimit(3...10)
                }
                if let error { Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red) } }
            }
            .disabled(busy)
            .navigationTitle(parent == nil ? "New issue in \(project.key)" : "New child issue")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create", action: create)
                        .disabled(busy || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("createIssue")
                }
            }
            .task {
                do { types = try await store.types(project.id) }
                catch { self.error = describe(error) }
            }
        }
    }

    private func create() {
        busy = true
        Task {
            defer { busy = false }
            let text = description.trimmingCharacters(in: .whitespacesAndNewlines)
            let body = Components.Schemas.IssueCreate(
                parentId: parent?.id, customFields: fields.isEmpty ? nil : fieldChanges(fields), projectId: project.id,
                title: title.trimmingCharacters(in: .whitespacesAndNewlines), _type: config?._type.key, priority: priority,
                dueDate: dueDate, description: text.isEmpty ? nil : textDocument(text))
            do {
                let issue = try await store.api.create(body)
                onCreated(issue)
                dismiss()
                store.changed()
            } catch { self.error = describe(error) }
        }
    }
}
