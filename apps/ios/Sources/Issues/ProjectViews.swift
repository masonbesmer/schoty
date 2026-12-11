import SchotyAPI
import SwiftUI

typealias StatusCategory = Components.Schemas.StatusCategory

/// The pages of a project (ADR 0083): Board first, then Backlog, Epics, Issues and Milestones.
enum ProjectTab: String, CaseIterable, Identifiable {
    case board, backlog, epics, issues, milestones
    var id: Self { self }
    var title: String {
        switch self {
        case .board: "Board"
        case .backlog: "Backlog"
        case .epics: "Epics"
        case .issues: "Issues"
        case .milestones: "Milestones"
        }
    }
}

/// One project: its page picker above the chosen page. The tab and the Epic filter live in the shell,
/// so a layout change (the board takes the whole width) keeps them.
struct ProjectView: View {
    let store: ShellStore
    let project: ProductProject
    /// The project's default board; nil while the views load (`viewsLoaded` false) or when it has none.
    let board: SavedView?
    let viewsLoaded: Bool
    let viewsError: String?
    @Binding var tab: ProjectTab
    @Binding var epic: String?
    @Binding var selection: String?
    @State private var epics: [Issue] = []
    @State private var epicsLoaded = false
    @State private var epicsError: String?

    var body: some View {
        page
            .safeAreaInset(edge: .top, spacing: 0) { bar }
            .task(id: store.revision) {
                do { epics = try await store.api.epics(project: project.id); epicsError = nil }
                catch { if !Task.isCancelled { epicsError = describe(error) } }
                epicsLoaded = true
            }
    }

    @ViewBuilder private var page: some View {
        switch tab {
        case .board:
            if let board {
                BoardView(store: store, view: board, selection: $selection, epic: epic).id(board.id)
            } else if let viewsError {
                ContentUnavailableView {
                    Label("Board unavailable", systemImage: "exclamationmark.triangle")
                } description: { Text(viewsError) } actions: {
                    Button("Try again") { store.changed() }
                }
                .navigationTitle(project.name)
            } else if viewsLoaded {
                ContentUnavailableView("No board", systemImage: "rectangle.split.3x1", description: Text("This project has no board."))
                    .navigationTitle(project.name)
            } else {
                ProgressView("Loading board…").navigationTitle(project.name)
            }
        case .backlog: BacklogView(store: store, project: project, epic: epic, selection: $selection)
        case .epics:
            EpicsView(store: store, project: project, epics: epics, loaded: epicsLoaded, error: epicsError, selection: $selection) { id in
                epic = id
                tab = .board
            }
        case .issues: IssueListView(store: store, project: project, selection: $selection)
        case .milestones: MilestonesView(store: store, project: project)
        }
    }

    private var bar: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Segments while they fit; at large text sizes or on a narrow pane, a menu.
            ViewThatFits(in: .horizontal) {
                tabs.pickerStyle(.segmented).fixedSize()
                HStack {
                    Text("Page").accessibilityHidden(true)
                    tabs.pickerStyle(.menu)
                }
            }
            if (tab == .board || tab == .backlog) && (!epics.isEmpty || epic != nil) {
                HStack {
                    Text("Epic").accessibilityHidden(true)
                    Picker("Epic", selection: $epic) {
                        Text("All epics").tag(String?.none)
                        ForEach(epics, id: \.id) { Text("\($0.key) \($0.title)").tag(Optional($0.id)) }
                    }
                    .pickerStyle(.menu)
                    .accessibilityIdentifier("epicFilter")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal)
        .padding(.vertical, 8)
        .background(.background)
    }

    private var tabs: some View {
        Picker("Project page", selection: $tab) {
            ForEach(ProjectTab.allCases) { Text($0.title).tag($0) }
        }
        .accessibilityIdentifier("projectTabs")
    }
}

/// A requested Move to board. `choices` or `warning` ask the person first, as a board move does.
struct BacklogMoveRequest {
    let issue: Issue
    var transition: String?
    var acknowledgeBlocked = false
    var choices: [AvailableTransition] = []
    var warning = false
}

/// The index among the other rows that `List.onMove` moved a row to, for `anchors(placing:at:in:)`.
func movedIndex(from source: Int, to destination: Int) -> Int { destination > source ? destination - 1 : destination }

/// What the person reads when the server refuses a backlog reorder or Move to board.
@MainActor func backlogMessage(_ error: any Error, key: String) -> String {
    guard let problem = error as? APIProblem else { return describe(error) }
    switch problem.code {
    case "transition_unavailable" where problem.failedRules.isEmpty:
        return "\(key) can’t move to the board: its workflow has no transition from its status to the board’s first To do column."
    case "board_column_missing":
        return "\(key) can’t move to the board: no board column takes a To do status of its type. Edit the board’s columns on the web."
    case "stale_board", "stale_version":
        return "The backlog changed while you were moving the issue. It has been refreshed; try again."
    default: return describe(error)
    }
}

/// The project's backlog in rank order (ADR 0083). Drag or the Move up and Move down actions reorder it;
/// Move to board plans an issue through the workflow.
struct BacklogView: View {
    let store: ShellStore
    let project: ProductProject
    let epic: String?
    @Binding var selection: String?
    @State private var items: [Issue] = []
    @State private var total: Int64 = 0
    @State private var next: String?
    @State private var loading = true
    /// The backlog could not be loaded.
    @State private var error: String?
    /// A reorder, move or quick add was refused; the reload after it keeps this.
    @State private var actionError: String?
    @State private var busy = false
    @State private var pending: BacklogMoveRequest?
    @State private var quickTitle = ""

    private var editable: Bool { project.capabilities.mutateIssues }
    /// Neighbours are only adjacent in the whole backlog when nothing is filtered out.
    private var ordering: Bool { editable && epic == nil }

    var body: some View {
        List(selection: Binding(get: { Set(selection.map { [$0] } ?? []) }, set: { selection = $0.first })) {
            if editable {
                Section {
                    HStack {
                        TextField("Quick add to \(project.key)", text: $quickTitle)
                            .submitLabel(.done)
                            .onSubmit(quickAdd)
                            .accessibilityIdentifier("quickAdd")
                        Button("Add", action: quickAdd)
                            .disabled(busy || quickTitle.trimmingCharacters(in: .whitespaces).isEmpty)
                            .accessibilityIdentifier("quickAddButton")
                    }
                }
            }
            if let actionError {
                Section {
                    Label(actionError, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityIdentifier("backlogError")
                }
            }
            if let error {
                Section {
                    Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed)
                    Button("Try again") { Task { await load(more: false) } }.accessibilityIdentifier("retryBacklog")
                }
            }
            Section {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, issue in row(issue, index: index) }
                    .onMove(perform: ordering ? { source, destination in
                        guard let from = source.first else { return }
                        reorder(items[from], to: movedIndex(from: from, to: destination))
                    } : nil)
                if next != nil {
                    Button("Load more") { Task { await load(more: true) } }.disabled(loading)
                }
            } header: {
                Text(loading && items.isEmpty ? "Loading backlog…" : total == 1 ? "1 issue" : "\(total) issues").foregroundStyle(.readableSecondary)
            } footer: {
                if editable && epic != nil { Text("Filtered by epic: clear the filter to reorder.").foregroundStyle(.readableSecondary) }
            }
            if !loading && items.isEmpty && error == nil {
                Text("The backlog is empty.").foregroundStyle(.readableSecondary)
            }
        }
        .navigationTitle(project.name)
        .refreshable { await load(more: false) }
        .task(id: "\(store.revision)-\(epic ?? "")") { await load(more: false) }
        .confirmationDialog("Choose a transition", isPresented: Binding(
            get: { !(pending?.choices.isEmpty ?? true) }, set: { if !$0 { pending = nil } }
        ), titleVisibility: .visible, presenting: pending) { request in
            ForEach(request.choices, id: \.id) { choice in
                Button(choice.name) { var next = request; next.choices = []; next.transition = choice.id; moveToBoard(next) }
            }
        } message: { request in Text("More than one transition leads to the board for \(request.issue.key).") }
        .confirmationDialog("Open blockers", isPresented: Binding(
            get: { pending?.warning ?? false }, set: { if !$0 { pending = nil } }
        ), titleVisibility: .visible, presenting: pending) { request in
            Button("Move anyway") { var next = request; next.warning = false; next.acknowledgeBlocked = true; moveToBoard(next) }
        } message: { request in Text("\(request.issue.key) has open blockers. Move it anyway?") }
    }

    private func row(_ issue: Issue, index: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            IssueRow(issue: issue, types: store.cachedTypes(project.id))
                .accessibilityIdentifier("backlog-\(issue.key)")
                // The menu and the actions are the alternative to dragging.
                .contextMenu { actions(issue, index: index) }
                .accessibilityActions { actions(issue, index: index) }
            if editable {
                Button("Move to board") { moveToBoard(.init(issue: issue)) }
                    .buttonStyle(.bordered)
                    .disabled(busy)
                    .accessibilityLabel("Move to board \(issue.key)")
                    .accessibilityIdentifier("moveToBoard-\(issue.key)")
            }
        }
        .tag(issue.key)
    }

    @ViewBuilder private func actions(_ issue: Issue, index: Int) -> some View {
        if ordering && index > 0 { Button("Move up") { reorder(issue, to: index - 1) } }
        if ordering && index < items.count - 1 { Button("Move down") { reorder(issue, to: index + 1) } }
        if editable { Button("Move to board") { moveToBoard(.init(issue: issue)) } }
    }

    private func load(more: Bool) async {
        loading = true
        defer { loading = false }
        do {
            _ = try await store.types(project.id)
            let page = try await store.api.backlog(project: project.id, epic: epic, cursor: more ? next : nil)
            items = more ? items + page.items : page.items
            total = page.total
            next = page.next
            error = nil
        } catch {
            if !Task.isCancelled { self.error = describe(error) }
        }
    }

    /// Puts the issue at `index` among the other loaded issues, then reloads.
    private func reorder(_ issue: Issue, to index: Int) {
        guard !busy, let from = items.firstIndex(where: { $0.id == issue.id }) else { return }
        let place = anchors(placing: issue, at: index, in: items)
        // Shown in place at once; the reload confirms or undoes it.
        withAnimation { items.move(fromOffsets: [from], toOffset: index > from ? index + 1 : index) }
        busy = true
        Task {
            defer { busy = false; store.changed() }
            do {
                try await store.api.reorderBacklog(project: project.id, issue, after: place.previous, before: place.next)
                actionError = nil
                AccessibilityNotification.Announcement("Moved \(issue.key) to position \(index + 1) of \(items.count).").post()
            } catch { actionError = backlogMessage(error, key: issue.key) }
        }
    }

    private func moveToBoard(_ request: BacklogMoveRequest) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false; store.changed() }
            do {
                try await store.api.moveToBoard(project: project.id, request.issue, transition: request.transition,
                                                acknowledgeBlocked: request.acknowledgeBlocked)
                pending = nil
                actionError = nil
                AccessibilityNotification.Announcement("Moved \(request.issue.key) to the board.").post()
            } catch let problem as APIProblem where problem.code == "transition_choice_required" {
                var next = request
                next.choices = problem.transitions
                pending = next
            } catch let problem as APIProblem where problem.code == "transition_warning" {
                var next = request
                next.warning = true
                pending = next
            } catch {
                pending = nil
                actionError = backlogMessage(error, key: request.issue.key)
            }
        }
    }

    private func quickAdd() {
        let title = quickTitle.trimmingCharacters(in: .whitespaces)
        guard !title.isEmpty, !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                _ = try await store.api.create(.init(projectId: project.id, title: title))
                quickTitle = ""
                actionError = nil
                store.changed()
            } catch { actionError = describe(error) }
        }
    }
}

/// Done and total direct children of an epic (ADR 0083).
struct EpicProgress: View {
    let issue: Issue

    var body: some View {
        let done = Int(issue.childCounts?.done ?? 0), total = Int(issue.childCounts?.total ?? 0)
        Group {
            if total == 0 {
                Text("No child issues")
            } else {
                HStack(spacing: 6) {
                    ProgressView(value: Double(done), total: Double(total)).frame(maxWidth: 120)
                    Text("\(done) of \(total) done").monospacedDigit()
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(done) of \(total) done")
            }
        }
        .font(.caption).foregroundStyle(.readableSecondary)
    }
}

/// The project's epics with their progress; opening one shows its children by status category.
struct EpicsView: View {
    let store: ShellStore
    let project: ProductProject
    let epics: [Issue]
    let loaded: Bool
    let error: String?
    @Binding var selection: String?
    let onShowOnBoard: (String) -> Void
    @State private var open: String?

    var body: some View {
        if let open {
            EpicPage(store: store, project: project, id: open, epic: epics.first { $0.id == open }, loaded: loaded, selection: $selection,
                     onBack: { self.open = nil }, onShowOnBoard: onShowOnBoard)
                .id(open)
        } else {
            List {
                if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) }
                if !loaded {
                    Text("Loading epics…").foregroundStyle(.readableSecondary)
                } else if epics.isEmpty && error == nil {
                    Text("This project has no epics yet. Create an issue of type Epic to start one.").foregroundStyle(.readableSecondary)
                }
                ForEach(epics, id: \.id) { epic in
                    Button { open = epic.id } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(epic.title).foregroundStyle(.ink)
                            StatusLozenge(name: store.cachedTypes(epic.projectId).statusName(epic), status: store.cachedTypes(epic.projectId).status(epic))
                            EpicProgress(issue: epic)
                            Text(epic.key).font(.caption.weight(.semibold)).foregroundStyle(.readableSecondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("epic-\(epic.key)")
                }
            }
            .navigationTitle(project.name)
            .task { _ = try? await store.types(project.id) }
        }
    }
}

/// Status categories in workflow order, with the names the epic page groups children under.
let epicGroupNames: [(category: StatusCategory, name: String)] = [
    (.backlog, "Backlog"), (.todo, "To do"), (.active, "In progress"), (.done, "Done"), (.canceled, "Canceled"),
]

/// Children grouped by status category in workflow order, leaving out empty groups. A status the app
/// cannot resolve counts as backlog, as on the web.
func epicGroups(_ children: [Issue], category: (Issue) -> StatusCategory?) -> [(category: StatusCategory, name: String, issues: [Issue])] {
    epicGroupNames.compactMap { group in
        let issues = children.filter { (category($0) ?? .backlog) == group.category }
        return issues.isEmpty ? nil : (group.category, group.name, issues)
    }
}

/// One epic: its progress and its direct children by status category.
struct EpicPage: View {
    let store: ShellStore
    let project: ProductProject
    let id: String
    let epic: Issue?
    let loaded: Bool
    @Binding var selection: String?
    let onBack: () -> Void
    let onShowOnBoard: (String) -> Void
    @State private var children: [Issue]?
    @State private var error: String?

    var body: some View {
        List(selection: Binding(get: { Set(selection.map { [$0] } ?? []) }, set: { selection = $0.first })) {
            Section {
                Button("All epics", systemImage: "chevron.backward", action: onBack).labelStyle(WrappingLabelStyle()).accessibilityIdentifier("allEpics")
            }
            if let epic {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(epic.title).font(.headline).foregroundStyle(.ink)
                        StatusLozenge(name: store.cachedTypes(epic.projectId).statusName(epic), status: store.cachedTypes(epic.projectId).status(epic))
                        EpicProgress(issue: epic)
                        Text(epic.key).font(.caption.weight(.semibold)).foregroundStyle(.readableSecondary)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("epicSummary")
                    Button("Open \(epic.key)") { selection = epic.key }.accessibilityIdentifier("openEpic")
                    Button("Show on the board") { onShowOnBoard(epic.id) }.accessibilityIdentifier("showEpicOnBoard")
                }
            } else if loaded {
                Text("This epic is not available.").foregroundStyle(.readableSecondary)
            }
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) }
            if let children {
                if children.isEmpty { Text("This epic has no child issues yet.").foregroundStyle(.readableSecondary) }
                ForEach(epicGroups(children, category: { store.cachedTypes($0.projectId).status($0)?.category }), id: \.category) { group in
                    Section {
                        ForEach(group.issues, id: \.id) { child in
                            IssueRow(issue: child, types: store.cachedTypes(child.projectId)).tag(child.key)
                                .accessibilityIdentifier("epicChild-\(child.key)")
                        }
                    } header: {
                        Text("\(group.name) \(group.issues.count)").foregroundStyle(.readableSecondary)
                            .accessibilityLabel("\(group.name), \(group.issues.count == 1 ? "1 issue" : "\(group.issues.count) issues")")
                            .accessibilityIdentifier("epicGroup-\(group.category.rawValue)")
                    }
                }
            } else if error == nil {
                Text("Loading child issues…").foregroundStyle(.readableSecondary)
            }
        }
        .navigationTitle(epic?.key ?? "Epic")
        .task(id: store.revision) {
            do {
                let loaded = try await store.api.children(id)
                for project in Set(loaded.map(\.projectId)) { _ = try? await store.types(project) }
                (children, error) = (loaded, nil)
            } catch { if !Task.isCancelled { self.error = describe(error) } }
        }
    }
}

/// The project's milestones and their progress. Milestones are planned and released on the web.
struct MilestonesView: View {
    let store: ShellStore
    let project: ProductProject
    @State private var milestones: [Components.Schemas.Milestone] = []
    @State private var loading = true
    @State private var error: String?

    var body: some View {
        List {
            if let error {
                Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed)
                Button("Try again") { Task { await load() } }
            }
            if loading && milestones.isEmpty {
                Text("Loading milestones…").foregroundStyle(.readableSecondary)
            } else if milestones.isEmpty && error == nil {
                Text("No milestones yet. Plan milestones on the web.").foregroundStyle(.readableSecondary)
            }
            ForEach(milestones, id: \.id) { m in
                VStack(alignment: .leading, spacing: 6) {
                    Text(m.releaseName.map { "\($0) (\(m.name))" } ?? m.name).foregroundStyle(.ink)
                    Text(m.releasedAt.map { "Released \($0.formatted(date: .abbreviated, time: .omitted))" }
                        ?? (m.state == .closed ? "Closed" : m.targetDate.map { "Due \($0)" } ?? "Open"))
                        .font(.caption).foregroundStyle(.readableSecondary)
                    HStack(spacing: 6) {
                        ProgressView(value: Double(m.progress.done + m.progress.canceled), total: Double(max(1, m.progress.total))).frame(maxWidth: 120)
                        Text("\(m.progress.done) of \(m.progress.total) done" + (m.progress.canceled > 0 ? ", \(m.progress.canceled) canceled" : ""))
                            .monospacedDigit()
                    }
                    .font(.caption).foregroundStyle(.readableSecondary)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("milestone-\(m.name)")
            }
        }
        .navigationTitle(project.name)
        .refreshable { await load() }
        .task(id: store.revision) { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do { milestones = try await store.api.milestones(project.id); error = nil }
        catch { if !Task.isCancelled { self.error = describe(error) } }
    }
}
