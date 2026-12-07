import SchotyAPI
import SwiftUI

enum IssueOrder: String, CaseIterable, Identifiable {
    case created = "Created", updated = "Recently updated", priority = "Priority", due = "Due date", title = "Title"
    var id: Self { self }
    var sort: Components.Schemas.IssueSort? {
        switch self {
        case .created: nil
        case .updated: .init(field: .updatedAt, direction: .desc)
        case .priority: .init(field: .priority, direction: .desc)
        case .due: .init(field: .dueDate, direction: .asc)
        case .title: .init(field: .title, direction: .asc)
        }
    }
}

struct IssueRow: View {
    let issue: Issue
    let types: [ProjectIssueType]

    var body: some View {
        // Title, status lozenge and priority, then the key at the foot, as on the web (ADR 0072).
        VStack(alignment: .leading, spacing: 6) {
            Text(issue.title).foregroundStyle(.ink)
            HStack(spacing: 8) {
                StatusLozenge(name: types.statusName(issue), status: types.status(issue))
                if issue.priority != .none { PriorityLabel(priority: issue.priority) }
            }
            if let checklist = issue.checklist { ChecklistProgress(checklist: checklist) }
            HStack {
                Text(issue.key).font(.caption.weight(.semibold))
                Spacer(minLength: 8)
                if let due = issue.dueDate { Text("Due \(due)").font(.caption) }
            }
            .foregroundStyle(.readableSecondary)
            .accessibilitySortPriority(1) // The key stays first in the spoken label, as before.
        }
        .accessibilityElement(children: .combine)
    }
}

/// Done and total task items of the description (ADR 0060).
struct ChecklistProgress: View {
    let checklist: Components.Schemas.IssueChecklist

    var body: some View {
        HStack(spacing: 6) {
            ProgressView(value: Double(checklist.done), total: Double(max(checklist.total, 1))).frame(maxWidth: 96)
            Text("\(checklist.done)/\(checklist.total)").monospacedDigit()
        }
        .font(.caption).foregroundStyle(.readableSecondary)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Checklist \(checklist.done) of \(checklist.total) done")
    }
}

struct IssueListView: View {
    let store: WorkspaceStore
    let project: ProductProject
    @Binding var selection: String?
    @State private var order = IssueOrder.created
    @State private var items: [Issue] = []
    @State private var total: Int64 = 0
    @State private var next: String?
    @State private var loading = true
    @State private var error: String?
    @State private var quickTitle = ""
    @State private var adding = false
    @State private var creating = false
    @State private var selecting = false
    @State private var chosen: Set<String> = [] // issue keys
    @State private var bulkMessage: String?
    @State private var bulkBusy = false

    var body: some View {
        // Select mode is the system's multiple selection; otherwise a row opens its issue.
        ScrollViewReader { proxy in
            List(selection: selecting ? $chosen : Binding(get: { Set(selection.map { [$0] } ?? []) }, set: { selection = $0.first })) {
                Section {
                    HStack {
                        TextField("Quick add to \(project.key)", text: $quickTitle)
                            .submitLabel(.done)
                            .onSubmit(quickAdd)
                            .accessibilityIdentifier("quickAdd")
                        Button("Add", action: quickAdd)
                            .disabled(adding || quickTitle.trimmingCharacters(in: .whitespaces).isEmpty)
                            .accessibilityIdentifier("quickAddButton")
                    }
                }
                if let bulkMessage {
                    Section { Text(bulkMessage).accessibilityIdentifier("bulkResult").id("bulkResult") }
                }
                if let error {
                    Section {
                        Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed)
                        Button("Try again") { Task { await load(more: false) } }.accessibilityIdentifier("retryIssues")
                    }
                }
                Section {
                    ForEach(items, id: \.key) { issue in
                        IssueRow(issue: issue, types: store.cachedTypes(project.id)).tag(issue.key)
                            .accessibilityIdentifier("issue-\(issue.key)")
                    }
                    if next != nil {
                        Button("Load more") { Task { await load(more: true) } }.disabled(loading)
                    }
                } header: {
                    Text(loading && items.isEmpty ? "Loading issues…" : "\(total) issues").foregroundStyle(.readableSecondary)
                }
                if !loading && items.isEmpty && error == nil {
                    Text("No issues yet. Add one above.").foregroundStyle(.readableSecondary)
                }
            }
            // The result sits above the rows; bring it into view, since the selected rows may be far below.
            .onChange(of: bulkMessage) { _, message in
                if message != nil { withAnimation { proxy.scrollTo("bulkResult", anchor: .top) } }
            }
        }
        .environment(\.editMode, .constant(selecting ? .active : .inactive))
        .navigationTitle(project.name)
        .toolbar {
            Picker("Sort", selection: $order) { ForEach(IssueOrder.allCases) { Text($0.rawValue).tag($0) } }
            Button(selecting ? "Done" : "Select") { selecting.toggle(); chosen = [] }.accessibilityIdentifier("selectIssues")
            Button("New issue", systemImage: "plus") { creating = true }.accessibilityIdentifier("newIssue")
        }
        // The system bottom bar insets the list, so the last rows stay reachable.
        .toolbar {
            if selecting && !chosen.isEmpty {
                ToolbarItemGroup(placement: .bottomBar) { bulkBar }
            }
        }
        .refreshable { await load(more: false) }
        .task(id: "\(store.revision)-\(order.rawValue)") { await load(more: false) }
        .sheet(isPresented: $creating) {
            IssueCreateView(store: store, project: project, parent: nil) { created in creating = false; selection = created.key }
        }
    }

    @ViewBuilder private var bulkBar: some View {
        Text("\(chosen.count) selected").font(.callout).accessibilityIdentifier("bulkCount")
        Spacer()
        Menu("Priority") {
            ForEach(Priority.allCases, id: \.self) { p in
                Button(p.label) { apply(.init(priority: p)) }.accessibilityIdentifier("bulkPriority-\(p.rawValue)")
            }
        }
        .disabled(bulkBusy)
        .accessibilityIdentifier("bulkPriority")
        Menu("Status") {
            ForEach(statuses, id: \.id) { s in Button(s.name) { apply(.init(status: s.id)) } }
        }
        .disabled(bulkBusy)
        .accessibilityIdentifier("bulkStatus")
        Button("Trash", systemImage: "trash", role: .destructive) { apply(.init(trash: true)) }
            .disabled(bulkBusy)
            .accessibilityIdentifier("bulkTrash")
    }

    /// Statuses of the project's active types, once each.
    private var statuses: [(id: String, name: String)] {
        var seen = Set<String>()
        return store.cachedTypes(project.id).filter(\.active).flatMap { $0.statuses ?? [] }
            .filter { seen.insert($0.id).inserted }.map { ($0.id, $0.name) }
    }

    private func apply(_ changes: Components.Schemas.IssueBulkChanges) {
        let picked = items.filter { chosen.contains($0.key) }
        bulkBusy = true
        Task {
            defer { bulkBusy = false }
            do {
                let result = try await store.api.bulk(picked, changes)
                let failed = result.results.filter { $0.outcome == .failed }
                bulkMessage = "Updated \(result.results.count - failed.count) of \(result.results.count)."
                    + failed.map { r in "\n\(picked.first { $0.id == r.id }?.key ?? r.id): \(r.problem?.title ?? "Not updated")" }.joined()
                chosen = Set(picked.filter { p in failed.contains { $0.id == p.id } }.map(\.key))
                store.changed()
            } catch { self.error = describe(error) }
        }
    }

    private func load(more: Bool) async {
        loading = true
        defer { loading = false }
        do {
            _ = try await store.types(project.id)
            let page = try await store.api.issues(project: project.id, sort: order.sort, cursor: more ? next : nil)
            items = more ? items + page.items : page.items
            total = page.total
            next = page.next
            error = nil
        } catch {
            if !Task.isCancelled { self.error = describe(error) }
        }
    }

    private func quickAdd() {
        let title = quickTitle.trimmingCharacters(in: .whitespaces)
        guard !title.isEmpty, !adding else { return }
        adding = true
        Task {
            defer { adding = false }
            do {
                _ = try await store.api.create(.init(projectId: project.id, title: title))
                quickTitle = ""
                store.changed()
            } catch { self.error = describe(error) }
        }
    }
}
