import SchotyAPI
import SwiftUI

/// Edited custom field values; `nil` clears a value.
typealias FieldEdits = [String: FieldValue?]

func fieldChanges(_ edits: FieldEdits) -> Components.Schemas.IssueFieldValues {
    edits.sorted { $0.key < $1.key }.map { .init(fieldId: $0.key, value: $0.value) }
}

/// Inputs for the active field bindings of one project issue type.
struct FieldInputs: View {
    let config: ProjectIssueType?
    let current: [String: FieldValue]
    @Binding var edits: FieldEdits

    var body: some View {
        if let config, !config.fields.isEmpty {
            Section(titled: "Fields") {
                ForEach(config.fields, id: \.fieldId) { binding in
                    if let field = config.definitions.first(where: { $0.id == binding.fieldId }) {
                        FieldInput(field: field, required: binding.required, value: Binding(
                            get: { edits[field.id] ?? current[field.id] },
                            set: { edits[field.id] = .some($0) }
                        ))
                    }
                }
            }
        }
    }
}

private struct FieldInput: View {
    let field: FieldDefinition
    let required: Bool
    @Binding var value: FieldValue?

    private var name: String { field.definition.name + (required ? " (required)" : "") }
    private var options: [Components.Schemas.FieldOption] {
        (field.definition.options ?? []).filter { $0.active || (value?.ids ?? []).contains($0.id) }
    }

    private func text(_ make: @escaping (String) -> FieldValue) -> Binding<String> {
        Binding(get: { value?.text ?? value?.decimal ?? "" }, set: { value = $0.isEmpty ? nil : make($0) })
    }

    var body: some View {
        switch field.definition.kind {
        case .shortText, .url:
            TextField(name, text: text { .init(text: $0) })
                .keyboardType(field.definition.kind == .url ? .URL : .default)
                .textInputAutocapitalization(field.definition.kind == .url ? .never : .sentences)
        case .longText:
            TextField(name, text: text { .init(text: $0) }, axis: .vertical).lineLimit(2...6)
        case .integer:
            TextField(name, text: Binding(
                get: { value?.integer.map(String.init) ?? "" },
                set: { value = Int64($0).map { .init(integer: $0) } }
            )).keyboardType(.numberPad)
        case .decimal:
            TextField(name, text: text { .init(decimal: $0) }).keyboardType(.decimalPad)
        case .boolean:
            Picker(name, selection: Binding(get: { value?.boolean }, set: { value = $0.map { .init(boolean: $0) } })) {
                Text("Not set").tag(Bool?.none)
                Text("Yes").tag(Bool?.some(true))
                Text("No").tag(Bool?.some(false))
            }
        case .date:
            OptionalDate(name: name, text: Binding(get: { value?.date }, set: { value = $0.map { .init(date: $0) } }))
        case .datetime:
            OptionalDateTime(name: name, date: Binding(get: { value?.dateTime }, set: { value = $0.map { .init(dateTime: $0) } }))
        case .singleSelect:
            Picker(name, selection: Binding(get: { value?.ids?.first }, set: { value = $0.map { .init(ids: [$0]) } })) {
                Text("Not set").tag(String?.none)
                ForEach(options, id: \.id) { Text($0.name).tag(String?.some($0.id)) }
            }
        case .multiSelect:
            DisclosureGroup(name) {
                ForEach(options, id: \.id) { option in
                    Toggle(option.name, isOn: Binding(
                        get: { (value?.ids ?? []).contains(option.id) },
                        set: { on in
                            var ids = (value?.ids ?? []).filter { $0 != option.id }
                            if on { ids.append(option.id) }
                            value = ids.isEmpty ? nil : .init(ids: ids)
                        }
                    ))
                }
            }
        case .user, .multiUser:
            LabeledContent(name, value: (value?.ids?.count).map { "\($0) people" } ?? "Not set")
                .accessibilityHint("People fields are edited on the web.")
        }
    }
}

/// A date that may be unset, in the API's `YYYY-MM-DD` form.
struct OptionalDate: View {
    let name: String
    @Binding var text: String?
    // Local calendar day, so the picker never shows the previous day west of UTC.
    private static let format = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()

    var body: some View {
        if let text, let date = try? Self.format.parse(text) {
            HStack {
                DatePicker(name, selection: Binding(get: { date }, set: { self.text = $0.formatted(Self.format) }),
                           displayedComponents: .date)
                Button("Clear \(name)", systemImage: "xmark.circle.fill") { self.text = nil }.labelStyle(.iconOnly).buttonStyle(.borderless)
            }
        } else {
            Button("Set \(name)") { text = Date.now.formatted(Self.format) }
        }
    }
}

private struct OptionalDateTime: View {
    let name: String
    @Binding var date: Date?

    var body: some View {
        if let date {
            HStack {
                DatePicker(name, selection: Binding(get: { date }, set: { self.date = $0 }))
                Button("Clear \(name)", systemImage: "xmark.circle.fill") { self.date = nil }.labelStyle(.iconOnly).buttonStyle(.borderless)
            }
        } else {
            Button("Set \(name)") { date = .now }
        }
    }
}
