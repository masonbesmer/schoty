import SchotyAPI
import SwiftUI

/// Unsaved edits to one issue, based on the version they were loaded from.
struct IssueDraft: Equatable {
    var title: String
    var priority: Priority
    var startDate: String?
    var dueDate: String?
    var milestone: String?
    var assignees: [String]
    var labels: [String]
    var fields: FieldEdits = [:]
    /// Set once the person edits the description in the editor.
    var description: Components.Schemas.RichTextDoc?

    init(_ issue: Issue) {
        title = issue.title
        priority = issue.priority
        startDate = issue.startDate
        dueDate = issue.dueDate
        milestone = issue.milestoneId
        assignees = issue.assigneeIds
        labels = issue.labelIds
    }

    func patch(from base: Issue) -> Components.Schemas.IssuePatch? {
        var patch = Components.Schemas.IssuePatch()
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed != base.title { patch.title = trimmed }
        if priority != base.priority { patch.priority = priority }
        if startDate != base.startDate { patch.startDate = .init(value: startDate) }
        if dueDate != base.dueDate { patch.dueDate = .init(value: dueDate) }
        if milestone != base.milestoneId { patch.milestoneId = .init(value: milestone) }
        if Set(assignees) != Set(base.assigneeIds) { patch.assigneeIds = assignees }
        if Set(labels) != Set(base.labelIds) { patch.labelIds = labels }
        if !fields.isEmpty { patch.customFields = fieldChanges(fields) }
        if let description, description != base.description { patch.description = description }
        return patch == Components.Schemas.IssuePatch() ? nil : patch
    }
}

struct IssueDetailView: View {
    let store: WorkspaceStore
    let reference: String
    @Binding var selection: String?
    @State private var types: [ProjectIssueType] = []
    @State private var transitions: Components.Schemas.WorkflowTransitionPage?
    @State private var acknowledgeBlocked = false
    @State private var milestones: [Components.Schemas.Milestone] = []
    @State private var parent: Issue?
    @State private var children: [Issue] = []
    @FocusState private var editingTitle: Bool
    @State private var busy = false
    @State private var loadError: String?
    @State private var error: String?
    /// Why the last status change was refused, shown beside the transitions.
    @State private var transitionError: String?
    @State private var approvals: [IssueApproval] = []
    @State private var approvalsError: String?
    @State private var addingChild = false
    @State private var rescheduling = false
    @State private var confirmTrash = false
    @State private var confirmDetach = false
    @State private var picking: Picking?
    @State private var pluginLinks: [PluginLinkItem] = []
    /// Draft, base version and editors live in the store's edit session, so a fold or
    /// rotation that rebuilds this view keeps them. Editors are created once per opened
    /// issue, outside `body` (ADR 0005).
    private var session: IssueEditSession { store.editSession(reference) }
    private var issue: Issue? { get { session.issue } nonmutating set { session.issue = newValue } }
    private var draft: IssueDraft? { get { session.draft } nonmutating set { session.draft = newValue } }
    private var conflictVersion: Int64? { get { session.conflictVersion } nonmutating set { session.conflictVersion = newValue } }
    private var newer: Bool { get { session.newer } nonmutating set { session.newer = newValue } }
    private var descriptionEditor: EditorController? { session.descriptionEditor }
    private var composer: EditorController? { session.composer }
    /// The editor with keyboard focus, which the bar above the keyboard formats.
    private var activeEditor: EditorController? { session.activeEditor }

    struct Picking: Identifiable {
        let kind: Components.Schemas.SearchResultKind
        let target: EditorController
        var id: String { kind.rawValue }
    }

    var body: some View {
        Group {
            if let issue, draft != nil { form(issue) }
            else if let loadError {
                ContentUnavailableView {
                    Label("Issue unavailable", systemImage: "exclamationmark.triangle")
                } description: { Text(loadError) } actions: {
                    Button("Try again") { Task { await load() } }.accessibilityIdentifier("retryIssue")
                }
            }
            else { ProgressView("Loading issue…") }
        }
        .navigationTitle(issue?.key ?? "Issue")
        .navigationBarTitleDisplayMode(.inline)
        // Not `.task`: on a compact split view SwiftUI can report this view gone right after
        // it appears (opening a second issue from the list) while it stays on screen, which
        // cancelled the load and left the spinner up. An unstructured task always finishes.
        .onChange(of: store.revision, initial: true) { Task { await load() } }
        .onChange(of: issue?.id, initial: true) { old, new in
            if let new { store.stream.watch(new) } else if let old { store.stream.unwatch(old) }
        }
        .onDisappear { if let id = issue?.id { store.stream.unwatch(id) } }
    }

    private func loadPluginLinks(_ id: String) {
        Task {
            let links: [PluginLinkItem]
            do { links = PluginLinkItem.openable(try await store.api.pluginLinks(id)) } catch {
                PluginLinksSection.log.error("plugin links not loaded: \(describe(error), privacy: .public)")
                links = []
            }
            if issue?.id == id { pluginLinks = links }
        }
    }

    /// Falls back to the issue the form shows: SwiftUI can read this binding once more
    /// after a revocation has cleared the session's issue.
    private func draftBinding(_ issue: Issue) -> Binding<IssueDraft> {
        Binding(get: { draft ?? IssueDraft(issue) }, set: { draft = $0 })
    }

    private func form(_ issue: Issue) -> some View {
        let config = types.config(issue._type)
        let current = Dictionary((issue.customFields ?? []).compactMap { item in item.value.map { (item.fieldId, $0) } }) { a, _ in a }
        let changes = draft?.patch(from: issue)
        let others = store.stream.viewers(of: issue.id, except: store.userID)
        return Form {
            if store.stream.status == .offline {
                Section {
                    Label("Offline. Reconnecting… Changes from others appear when the connection returns. Unsaved edits stay on this device until you save or discard them.",
                          systemImage: "wifi.slash")
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("offlineNotice")
                }
            }
            if !others.isEmpty {
                Section {
                    Label("Also viewing: \(others.map(\.displayName).joined(separator: ", "))", systemImage: "eye")
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("presence")
                }
            }
            if newer && conflictVersion == nil {
                Section {
                    Label("Someone else updated this issue while you were editing. Saving will ask you to review the change.",
                          systemImage: "info.circle")
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("remoteUpdate")
                    Button("Discard my edits and load the update") { reloadDiscarding() }
                }
            }
            if let conflictVersion {
                Section {
                    Label("Someone else changed this issue. Your edits are still here.", systemImage: "exclamationmark.arrow.triangle.2.circlepath")
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("conflict")
                    Button("Save my edits over theirs") { save(version: conflictVersion) }
                    Button(role: .destructive) { reloadDiscarding() } label: { Text("Discard my edits").foregroundStyle(.readableRed) }
                }
            }
            Section {
                LabeledContent("Project", value: store.project(issue.projectId)?.name ?? "—")
                LabeledContent("Type", value: types.typeName(issue._type))
                LabeledContent("Status") { StatusLozenge(name: types.statusName(issue), status: types.status(issue)) }
                    .accessibilityElement(children: .combine).accessibilityIdentifier("issueStatus")
            }
            transitionSection(issue)
            Section(titled: "Details") {
                TextField("Title", text: draftBinding(issue).title, axis: .vertical)
                    .focused($editingTitle)
                    .accessibilityIdentifier("editTitle")
                Picker("Priority", selection: draftBinding(issue).priority) {
                    ForEach(Priority.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                .accessibilityIdentifier("editPriority")
                OptionalDate(name: "Start date", text: draftBinding(issue).startDate)
                OptionalDate(name: "Due date", text: draftBinding(issue).dueDate)
                let choices = milestones.filter { $0.state == .open || $0.id == issue.milestoneId }
                if !choices.isEmpty || issue.milestoneId != nil {
                    Picker("Milestone", selection: draftBinding(issue).milestone) {
                        Text("None").tag(String?.none)
                        ForEach(choices, id: \.id) { m in
                            Text(m.state == .closed ? "\(m.name) (closed)" : m.name).tag(Optional(m.id))
                        }
                    }
                    .accessibilityIdentifier("editMilestone")
                }
            }
            ReferencePickers(store: store, project: issue.projectId, assignees: draftBinding(issue).assignees,
                             labels: draftBinding(issue).labels)
            FieldInputs(config: config, current: current, edits: draftBinding(issue).fields)
            // Below the editable details, so the title keeps its place near the top.
            ApprovalsSection(store: store, issue: issue, approvals: $approvals, loadError: approvalsError,
                              stale: newer || conflictVersion != nil)
            Section(titled: "Description") {
                if let descriptionEditor { EditorField(controller: descriptionEditor, label: "Description") }
                else { Text("The editor is unavailable.").foregroundStyle(.readableSecondary) }
            }
            // After the description, so the editor keeps its place near the top of the form.
            if store.project(issue.projectId)?.capabilities.mutateIssues ?? false {
                Section {
                    Button("Reschedule with dependent issues…", systemImage: "calendar.badge.clock") { rescheduling = true }
                        .accessibilityIdentifier("reschedule")
                }
            }
            if let error { Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) } }
            if changes != nil {
                Section(titled: "Unsaved changes") {
                    Button(role: .destructive) { draft = IssueDraft(issue); show(issue) } label: { Text("Discard edits").foregroundStyle(.readableRed) }
                }
            }
            hierarchySection(issue)
            ReferencesSection(store: store, issue: issue, selection: $selection)
            AttachmentsSection(store: store, issue: issue) { insertImage($0) }
            GitLinksSection(store: store, issue: issue)
            PluginLinksSection(links: pluginLinks)
            AgentRunsSection(store: store, issue: issue)
            AssistSection(store: store, issue: issue)
            if let composer { CommentsSection(store: store, issue: issue, composer: composer) }
            Section {
                Button(role: .destructive) { confirmTrash = true } label: { Text("Move to trash").foregroundStyle(.readableRed) }.disabled(busy)
            }
        }
        .disabled(busy)
        // An unstructured task, like the issue load: a cancelled `.task` would drop the links.
        // Fetched again on every change, which also retries after a failure.
        .onChange(of: issue.id, initial: true) { loadPluginLinks(issue.id) }
        .onChange(of: store.revision) { loadPluginLinks(issue.id) }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            if let activeEditor {
                EditorToolbar(controller: activeEditor) { picking = Picking(kind: $0, target: activeEditor) }
            }
        }
        .sheet(item: $picking) { picking in
            ReferencePicker(store: store, kind: picking.kind) { item in
                self.picking = nil
                guard let item else { return }
                Task {
                    do {
                        if picking.kind == .user { try await picking.target.insertMention(userID: item.id, label: item.name) }
                        else if let key = item.key { try await picking.target.insertIssueRef(id: item.id, key: key) }
                    } catch { self.error = "The editor did not accept that reference." }
                }
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { WatchButton(store: store, issue: issue.id) { error = $0 } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { save(version: issue.version) }
                    .disabled(busy || changes == nil).accessibilityIdentifier("saveIssue")
            }
        }
        .sheet(isPresented: $rescheduling) { RescheduleSheet(store: store, issue: issue) }
        .sheet(isPresented: $addingChild) {
            if let project = store.project(issue.projectId) {
                IssueCreateView(store: store, project: project, parent: issue) { _ in addingChild = false }
            }
        }
        .confirmationDialog("Move \(issue.key) to trash?", isPresented: $confirmTrash, titleVisibility: .visible) {
            Button("Move to trash", role: .destructive) { trash(issue, detach: false) }
        }
        .confirmationDialog("\(issue.key) has child issues", isPresented: $confirmDetach, titleVisibility: .visible) {
            Button("Move children to top level and trash", role: .destructive) { trash(issue, detach: true) }
        } message: { Text("Its children will stay in the project without a parent.") }
    }

    @ViewBuilder private func transitionSection(_ issue: Issue) -> some View {
        if let transitions {
            Section(titled: "Change status") {
                if transitions.items.isEmpty { Text("No transitions are available to you.").foregroundStyle(.readableSecondary) }
                let warned = transitions.warnings.contains("blocked")
                ForEach(transitions.items, id: \.id) { item in
                    Button(item.name) { transition(issue, item.id, acknowledge: warned) }
                        .disabled(busy || (warned && !acknowledgeBlocked))
                        .accessibilityIdentifier("transition-\(item.name)")
                }
                if warned { Toggle("This issue has open blockers. Change its status anyway.", isOn: $acknowledgeBlocked) }
                if let transitionError {
                    Label(transitionError, systemImage: "hand.raised").foregroundStyle(.readableRed)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("transitionBlocked")
                }
            }
        }
    }

    @ViewBuilder private func hierarchySection(_ issue: Issue) -> some View {
        Section(titled: "Hierarchy") {
            if let parent {
                Button { selection = parent.key } label: { LabeledContent("Parent", value: "\(parent.key) \(parent.title)") }
                    .accessibilityIdentifier("parentIssue")
            }
            ForEach(children, id: \.id) { child in
                Button { selection = child.key } label: {
                    HStack { Text(child.key).font(.caption.monospaced()); Text(child.title) }
                }
                .accessibilityIdentifier("child-\(child.key)")
            }
            Button("Add child issue", systemImage: "plus") { addingChild = true }.accessibilityIdentifier("addChild")
        }
    }

    private func load() async {
        do {
            let loaded = try await store.api.issue(reference)
            types = try await store.types(loaded.projectId)
            milestones = (try? await store.api.milestones(loaded.projectId)) ?? []
            async let page = store.api.transitions(loaded.id)
            async let kids = store.api.children(loaded.id)
            async let up = parent(of: loaded)
            (transitions, children, parent) = try await (page, kids, up)
            // Approvals do not keep the issue from opening; their section reports the failure.
            do { approvals = try await store.api.approvals(loaded.id); approvalsError = nil }
            catch { approvalsError = "Approvals could not be loaded: \(describe(error))" }
            // A blocked transition's reason is about the status and version it was tried on.
            if issue?.version != loaded.version || issue?.status != loaded.status { transitionError = nil }
            // A newer version replaces a clean draft, never an edited one: the edited draft
            // keeps its base version, so saving it reports the conflict instead of overwriting.
            // A reload of the same version (another issue changed) leaves the screen alone.
            if let base = issue, draft?.patch(from: base) != nil {
                if base.version < loaded.version { newer = true }
            } else if issue?.version != loaded.version || draft == nil {
                issue = loaded
                draft = IssueDraft(loaded)
                newer = false
                makeEditors(loaded)
                show(loaded)
            }
            loadError = nil
        } catch let problem as APIProblem where problem.status == 404 || problem.status == 403 {
            // Access was lost (or the issue was trashed): nothing of it stays on screen.
            issue = nil
            draft = nil
            loadError = describe(problem)
        } catch {
            if !Task.isCancelled { loadError = describe(error) }
        }
    }

    private func makeEditors(_ issue: Issue) {
        let session = self.session
        guard session.descriptionEditor == nil else { return }
        let api = store.api, id = issue.id
        let load: @Sendable (String) async throws -> (Data, String) = { try await api.download($0, on: id, inline: true) }
        let description = EditorController(loadAttachment: load)
        description?.identifier = "descriptionEditor"
        // Only edits made in the editor produce change events; loading a document does not.
        // Closures write to the session, never to this view, which a fold may rebuild.
        description?.onChange = { [weak session] data in
            if let doc = try? RichText.doc(data) { session?.draft?.description = doc }
        }
        let composer = EditorController(loadAttachment: load)
        composer?.identifier = "commentEditor"
        for editor in [description, composer].compactMap({ $0 }) {
            editor.onFocus = { [weak editor, weak session] focused in
                guard let session else { return }
                if focused { session.activeEditor = editor } else if session.activeEditor === editor { session.activeEditor = nil }
            }
        }
        session.descriptionEditor = description
        session.composer = composer
    }

    /// Puts the stored description in the editor. Content the editor cannot load stays
    /// on the server untouched, and the editor is made read-only.
    private func show(_ issue: Issue) {
        guard let editor = descriptionEditor else { return }
        Task {
            do {
                try await editor.setDocument(try RichText.data(issue.description))
                try await editor.setEditable(true)
            } catch {
                try? await editor.setEditable(false)
                self.error = "This description uses content this app cannot edit. Edit it on the web."
            }
        }
    }

    private func insertImage(_ attachment: IssueAttachment) {
        Task {
            do { try await descriptionEditor?.insertImage(attachmentID: attachment.id, alt: attachment.name) }
            catch { self.error = "The image could not be inserted." }
        }
    }

    private func parent(of issue: Issue) async throws -> Issue? {
        guard let id = issue.parentId else { return nil }
        return try await store.api.issue(id)
    }

    private func reloadDiscarding() {
        conflictVersion = nil
        draft = nil
        issue = nil
        Task { await load() }
    }

    private func save(version: Int64) {
        guard let issue, let patch = draft?.patch(from: issue) else { return }
        editingTitle = false
        busy = true
        Task {
            defer { busy = false }
            do {
                let saved = try await store.api.update(issue.id, version: version, patch)
                conflictVersion = nil
                newer = false
                error = nil
                self.issue = saved
                draft = IssueDraft(saved)
                show(saved)
                store.changed()
            } catch let problem as APIProblem where problem.status == 412 {
                conflictVersion = problem.currentVersion ?? version
            } catch { self.error = describe(error) }
        }
    }

    private func transition(_ issue: Issue, _ id: String, acknowledge: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                self.issue = try await store.api.transition(issue, to: id, acknowledgeBlocked: acknowledge)
                acknowledgeBlocked = false
                transitionError = nil
                store.changed()
            } catch { transitionError = describe(error) }
        }
    }

    private func trash(_ issue: Issue, detach: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                try await store.api.trash(issue, detachChildren: detach)
                store.changed()
                selection = nil
            } catch let problem as APIProblem where problem.code == "issue_hierarchy_conflict" && !detach {
                confirmDetach = true
            } catch { self.error = describe(error) }
        }
    }
}
