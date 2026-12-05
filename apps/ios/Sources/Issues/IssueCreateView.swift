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
    @State private var templates: [Components.Schemas.IssueTemplate] = []
    @State private var templateID = ""
    @State private var title = ""
    @State private var typeKey = ""
    @State private var priority = Priority.none
    @State private var dueDate: String?
    @State private var description = ""
    @State private var fields: FieldEdits = [:]
    @State private var assignees: [String] = []
    @State private var labels: [String] = []
    @State private var busy = false
    @State private var error: String?

    private var active: [ProjectIssueType] { types.filter(\.active) }
    private var template: Components.Schemas.IssueTemplate? { templates.first { $0.id == templateID } }
    private var config: ProjectIssueType? {
        active.config(typeKey) ?? active.config("task") ?? active.first
    }

    var body: some View {
        NavigationStack {
            Form {
                if let parent { Section { LabeledContent("Parent", value: "\(parent.key) \(parent.title)") } }
                if !templates.isEmpty && parent == nil {
                    Section {
                        Picker("Template", selection: Binding(get: { templateID }, set: apply)) {
                            Text("No template").tag("")
                            ForEach(templates, id: \.id) { Text($0.name).tag($0.id) }
                        }.accessibilityIdentifier("createTemplate")
                    } footer: {
                        if template != nil { Text("Labels, assignees, field values and an empty description come from the template.") }
                    }
                }
                Section {
                    TextField("Title", text: $title, axis: .vertical).accessibilityIdentifier("createTitle")
                    Picker("Type", selection: Binding(get: { config?._type.key ?? "" }, set: { typeKey = $0; fields = [:] })) {
                        ForEach(active, id: \._type.key) { Text($0._type.settings.name).tag($0._type.key) }
                    }.disabled(template != nil)
                    Picker("Priority", selection: $priority) {
                        ForEach(Priority.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    OptionalDate(name: "Due date", text: $dueDate)
                }
                // A template brings its own assignees and labels.
                if template == nil {
                    ReferencePickers(store: store, project: project.id, assignees: $assignees, labels: $labels)
                }
                FieldInputs(config: config, current: [:], edits: $fields)
                Section(titled: "Description") {
                    TextField("Description", text: $description, axis: .vertical).lineLimit(3...10)
                }
                if let error { Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) } }
            }
            .disabled(busy)
            .navigationTitle(parent == nil ? "New issue in \(project.key)" : "New child issue")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create", action: create)
                        .disabled(busy || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && template?.title.isEmpty != false)
                        .accessibilityIdentifier("createIssue")
                }
            }
            .task {
                do { types = try await store.types(project.id) }
                catch { self.error = describe(error) }
                // Templates are optional: people who cannot list them still create issues.
                templates = (try? await store.api.templates(project.id)) ?? []
            }
        }
    }

    /// Prefills the form from a template; the server applies the rest.
    private func apply(_ id: String) {
        templateID = id
        fields = [:]
        guard let template else { return }
        typeKey = template._type
        title = template.title
        priority = template.priority
        dueDate = template.dueOffsetDays.map { Calendar.current.date(byAdding: .day, value: Int($0), to: .now) ?? .now }
            .map { $0.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day()) }
    }

    private func create() {
        busy = true
        Task {
            defer { busy = false }
            let text = description.trimmingCharacters(in: .whitespacesAndNewlines)
            let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
            let body = Components.Schemas.IssueCreate(
                parentId: parent?.id, templateId: template?.id, customFields: fields.isEmpty ? nil : fieldChanges(fields), projectId: project.id,
                title: trimmed.isEmpty ? nil : trimmed, _type: template == nil ? config?._type.key : nil, priority: priority,
                dueDate: dueDate, description: text.isEmpty ? nil : textDocument(text),
                assigneeIds: template != nil || assignees.isEmpty ? nil : assignees,
                labelIds: template != nil || labels.isEmpty ? nil : labels)
            do {
                let issue = try await store.api.create(body)
                onCreated(issue)
                dismiss()
                store.changed()
            } catch { self.error = describe(error) }
        }
    }
}
