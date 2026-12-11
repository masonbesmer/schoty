import ImageIO
import Observation
import OpenAPIRuntime
import SwiftUI

/// In-memory state for one workspace in one account session. A switch replaces
/// the whole store (the view is keyed by session and workspace), so nothing from
/// the previous scope survives.
@MainActor @Observable
final class ShellStore {
    let api: IssueAPI
    let stream: EventStream
    private(set) var projects: [ProductProject]
    /// Bumped after every mutation and remote change; screens reload when it changes.
    private(set) var revision = 0
    /// The workspace was removed from this account (ADR 0023 `permission_revoked`).
    private(set) var revoked = false
    /// The server accepts push and Live Activity tokens.
    let pushEnabled: Bool
    private var types: [String: [ProjectIssueType]] = [:]
    /// Unsaved work per open issue. Kept here, not in the detail view, so a fold or
    /// rotation that rebuilds the panes keeps the draft and the editors (ADR 0003).
    /// Keyed by issue: while the selection changes, the outgoing and incoming detail views
    /// are both alive, and a single slot made each discard the other's session.
    @ObservationIgnored private var editSessions: [String: IssueEditSession] = [:]
    private var pendingRefresh: Task<Void, Never>?
    /// Board background images decoded at screen size, for this session only (never on disk).
    @ObservationIgnored private let backgrounds: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()
    private let onSessionEnded: () -> Void

    init(api: IssueAPI, projects: [ProductProject], pushEnabled: Bool = false, onTwoFactorRequired: @escaping () -> Void = {},
         onSessionEnded: @escaping () -> Void = {}) {
        self.api = api
        self.projects = projects
        self.pushEnabled = pushEnabled
        self.onSessionEnded = onSessionEnded
        let session = api.session
        stream = EventStream(workspace: api.workspace) { try await WebSocketConnection.open(session) }
        stream.onRefetch = { [weak self] in self?.remoteChange() }
        stream.onAccessChanged = { [weak self] in self?.accessChanged() }
        stream.onRevoked = { [weak self] in self?.revoke() }
        // The account screen reads the workspace again and shows the enrollment notice.
        stream.onTwoFactorRequired = onTwoFactorRequired
        stream.onSignInRequired = onSessionEnded
    }

    func changed() { revision += 1 }

    /// The current account's user, to leave out of presence.
    var userID: String { api.session.account.userID }

    /// Coalesces a burst of remote events into one reload.
    private func remoteChange() {
        guard pendingRefresh == nil else { return }
        pendingRefresh = Task {
            try? await Task.sleep(for: .milliseconds(150))
            pendingRefresh = nil
            changed()
        }
    }

    private func accessChanged() {
        types = [:]
        Task {
            do { projects = try await api.session.projects(workspace: api.workspace) }
            catch AccountError.signInRequired { onSessionEnded() }
            catch {}
            changed()
        }
    }

    /// Clears everything from the workspace. If the session itself ended, the
    /// account screen takes over with its sign-in prompt.
    private func revoke() {
        revoked = true
        projects = []
        types = [:]
        editSessions = [:]
        changed()
        Task {
            do { _ = try await api.session.workspaces() }
            catch AccountError.signInRequired { onSessionEnded() }
            catch {}
        }
    }

    /// The view's uploaded background, or nil (no image, or it could not be loaded: the board
    /// then shows the default surface).
    func backgroundImage(_ view: SavedView, maxPixels: CGFloat) async -> UIImage? {
        guard let id = view.display.backgroundImage, maxPixels > 0 else { return nil }
        let key = "\(id)-\(Int(maxPixels))" as NSString
        if let cached = backgrounds.object(forKey: key) { return cached }
        do {
            guard let image = downsample(try await api.backgroundImage(view.id), maxPixels: maxPixels) else { return nil }
            backgrounds.setObject(image, forKey: key, cost: image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0)
            return image
        } catch {
            if !(error is CancellationError) { BoardView.log.error("background image not loaded: \(describe(error), privacy: .public)") }
            return nil
        }
    }

    func project(_ id: String) -> ProductProject? { projects.first { $0.id == id } }

    func types(_ project: String) async throws -> [ProjectIssueType] {
        if let cached = types[project] { return cached }
        let loaded = try await api.projectTypes(project)
        types[project] = loaded
        return loaded
    }

    func cachedTypes(_ project: String) -> [ProjectIssueType] { types[project] ?? [] }

    /// The edit session for an issue. Reading never discards another issue's session.
    func editSession(_ reference: String) -> IssueEditSession {
        if let session = editSessions[reference] { return session }
        let session = IssueEditSession(reference: reference)
        editSessions[reference] = session
        return session
    }

    /// Selecting another issue discards the other issues' unsaved edits, as it always has;
    /// going back to the list keeps them.
    func keepEditSession(only reference: String) {
        editSessions = editSessions.filter { $0.key == reference }
    }
}

/// The image decoded no larger than `maxPixels` on its longer side, so a 4096-pixel upload does
/// not stay in memory at full size.
func downsample(_ data: Data, maxPixels: CGFloat) -> UIImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
              kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceShouldCacheImmediately: true,
              kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: maxPixels,
          ] as CFDictionary) else { return nil }
    return UIImage(cgImage: image)
}

/// In-memory state of the issue being edited: base version, draft, conflict flags and
/// the editors, which hold unsaved description and comment text.
@MainActor @Observable
final class IssueEditSession {
    let reference: String
    var issue: Issue?
    var draft: IssueDraft?
    var conflictVersion: Int64?
    var newer = false
    var descriptionEditor: EditorController?
    var composer: EditorController?
    var activeEditor: EditorController?

    init(reference: String) { self.reference = reference }
}

enum ShellSection: Hashable {
    case project(String)
    case board(SavedView)
    case search
    case inbox
    case myWork
    case approvals
    case schedule
    case dashboard(Dashboard)
}

/// Human-readable message for any error a workspace screen shows.
@MainActor func describe(_ error: any Error) -> String {
    switch error {
    case let problem as APIProblem:
        switch problem.code {
        case "not_found": return "This item is not available."
        case "forbidden": return "You do not have permission to do that."
        case "stale_version": return "Someone else changed this issue. Reload and try again."
        case "approval_expired": return "This approval expired before it was decided."
        case "approval_decided": return "Someone already decided this approval."
        case "budget_exceeded": return "A budget would be exceeded. Ask an administrator to raise it."
        case "reschedule_plan_stale": return "Issues changed since the preview. Preview again."
        case "reschedule_plan_invalid": return "This preview expired or was already used. Preview again."
        case "reschedule_too_large": return "Too many dependent issues to reschedule at once."
        case "two_factor_required": return "This workspace requires two-factor authentication."
        case "transition_validation_failed" where !problem.failedRules.isEmpty, "transition_unavailable" where !problem.failedRules.isEmpty:
            return blockedTransitionMessage(problem.failedRules)
        default: return problem.detail ?? "The server could not complete the request (\(problem.status))."
        }
    case AccountError.signInRequired: return "Your session has ended. Sign in again."
    // A server response this app cannot read: a newer server's value (ADR 0063).
    case let error as ClientError where error.underlyingError is DecodingError: return newerServerMessage
    case is NewerServerResponse: return newerServerMessage
    case is CancellationError: return "The request was cancelled."
    default: return ServerHealthModel.message(for: error)
    }
}

let newerServerMessage = "This server is newer than the app. Update Schoty."

/// A server response that did not decode outside the generated client (saved-view pages).
struct NewerServerResponse: Error {}

/// Why the workflow refused a status change, from the rule kinds the server names (ADR 0055).
func blockedTransitionMessage(_ rules: [String]) -> String {
    let reasons = rules.map { rule in
        switch rule {
        case "approvals": "approvals from other people"
        case "git-pull-request": "a linked pull request in the required state"
        case "git-ci-passing": "passing CI on the linked pull requests"
        case "role": "a different role"
        case "field-required": "a value in a required field"
        case "field-equals": "a specific field value"
        case "children-complete": "completed child issues"
        case "no-open-blockers": "no open blockers"
        case "related-status": "related issues in the required status"
        default: "another workflow rule"
        }
    }
    var unique: [String] = []
    for reason in reasons where !unique.contains(reason) { unique.append(reason) }
    return "This status change needs \(unique.formatted(.list(type: .and)))."
}

struct ShellView: View {
    @State var store: ShellStore
    let workspace: ProductWorkspace
    var openRequest: AccountScreenModel.OpenIssueRequest?
    var onOpened: () -> Void = {}
    let onAccounts: () -> Void
    @State private var section: ShellSection?
    /// The open project's page and Epic filter (ADR 0083). Each project opens on its board, unfiltered.
    @State private var projectTab = ProjectTab.board
    @State private var epicFilter: String?
    @State private var issue: String?
    @State private var views: [SavedView] = []
    @State private var viewsLoaded = false
    /// Names of saved views a newer server sent in a form this app cannot read.
    @State private var newerViews: [String] = []
    @State private var viewsError: String?
    /// On a compact width, which column is visible. Buttons that pick an issue (search,
    /// board cards, child links) must show the detail explicitly.
    @State private var compactColumn = NavigationSplitViewColumn.sidebar
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var posture = PostureModel()
    @State private var choosingSection = false
    @State private var unread: Int64 = 0
    @State private var pendingApprovals = 0
    @State private var dashboards: [Dashboard] = []
    @State private var dashboardsError: String?
    @State private var upgradeNotice: UpgradeNotice?
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        VStack(spacing: 0) {
            if let upgradeNotice, !store.revoked {
                UpgradeNoticeBanner(session: store.api.session, notice: upgradeNotice) { self.upgradeNotice = nil }
            }
            if store.revoked {
                ContentUnavailableView {
                    Label("Access removed", systemImage: "lock")
                } description: {
                    Text("You no longer have access to \(workspace.name). Its content was cleared from this device.")
                } actions: {
                    Button("Accounts", action: onAccounts)
                }
                .accessibilityIdentifier("workspaceRevoked")
            } else {
                shell
            }
        }
        // The stream lives as long as this workspace; switching sessions or
        // workspaces replaces the view and cancels it.
        .task { await store.stream.run() }
        // A tapped notification's issue, already fetched by its own account, only in that
        // account's workspace for that workspace.
        .task(id: openRequest?.id) {
            guard let openRequest, openRequest.matches(store.api) else { return }
            if let key = openRequest.key { issue = key } else { section = .myWork; compactColumn = .content }
            onOpened()
        }
        .task { await DeviceData.refreshActivities(store.api) }
        // Advisory: without the list the workspace still works, so a failure shows nothing.
        .task { upgradeNotice = try? await store.api.session.notices().first { $0.key == "workspaces-2.0" } }
        .onChange(of: scenePhase) { if scenePhase == .active { Task { await DeviceData.refreshActivities(store.api) } } }
    }

    /// Split view on the outer display, unfolded, rotated and on iOS 26. Partially folded
    /// with a horizontal hinge, the board or list sits above the hinge and the issue below
    /// it (docs/07-ios.md, ADR 0003). Unsaved edits live in the store's edit session, so
    /// switching between the two keeps them.
    private var shell: some View {
        let layout = PaneLayout.resolve(
            posture: posture.posture,
            hasDivisionRegion: !posture.divisionRegions.isEmpty,
            divisionIsHorizontal: posture.divisionIsHorizontal,
            isRegularWidth: sizeClass == .regular
        )
        // One container, so a single posture observer outlives the layout switch.
        return ZStack {
            if layout == .stacked { stacked } else { split }
        }
        .background { PostureObserver(model: posture) }
        #if DEBUG
        .overlay(alignment: .bottomLeading) {
            if ProcessInfo.processInfo.arguments.contains("-posture-badge") { PostureBadge(posture: posture, layout: layout) }
        }
        #endif
        .onChange(of: issue) {
            guard let issue else { return }
            store.keepEditSession(only: issue)
            compactColumn = .detail
        }
        // Another project, board or search starts without the previous issue open.
        .onChange(of: section) { issue = nil }
        .onChange(of: store.projects) {
            // A project the account can no longer read leaves the screen.
            if case .project(let id) = section, store.project(id) == nil { section = nil }
        }
    }

    private var stacked: some View {
        GeometryReader { geo in
            let hinge = posture.divisionRegions.first
            VStack(spacing: 0) {
                NavigationStack {
                    content
                        .toolbar {
                            Button("Projects and boards", systemImage: "sidebar.left") { choosingSection = true }
                                .accessibilityIdentifier("chooseSection")
                        }
                }
                .frame(height: hinge.map { min(max($0.minY, 0), geo.size.height) } ?? geo.size.height / 2)
                // Nothing is drawn across the fold itself.
                Color.clear.frame(height: hinge?.height ?? 0)
                detail
            }
        }
        .sheet(isPresented: $choosingSection) {
            NavigationStack { sidebar }
                .onChange(of: section) { choosingSection = false }
        }
        .accessibilityIdentifier("workspaceStacked")
    }

    /// A board, or a project on its Board page, gets the whole width.
    private var wideBoard: Bool {
        switch section {
        case .board: true
        case .project: projectTab == .board
        default: false
        }
    }

    /// Choosing another section opens a project on its board again; in the same transaction, so the
    /// layout is chosen for the board at once.
    private var sectionSelection: Binding<ShellSection?> {
        Binding(get: { section }, set: { next in
            if next != section { (projectTab, epicFilter) = (.board, nil) }
            section = next
        })
    }

    /// Another page of the project; on a compact width the page itself shows, not the empty detail.
    private var projectTabSelection: Binding<ProjectTab> {
        Binding(get: { projectTab }, set: { next in
            projectTab = next
            issue = nil
            compactColumn = next == .board ? .detail : .content
        })
    }

    @ViewBuilder private var split: some View {
        if wideBoard {
            // A board gets the whole width; the selected issue opens beside it in an
            // inspector (a sheet on the outer display) and closing it gives the width back.
            NavigationSplitView(preferredCompactColumn: $compactColumn) {
                sidebar
            } detail: {
                NavigationStack { content }
                    .inspector(isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
                        if let issue {
                            NavigationStack {
                                IssueDetailView(store: store, reference: issue, selection: $issue).id(issue)
                                    .toolbar {
                                        ToolbarItem(placement: .topBarLeading) {
                                            Button("Close issue", systemImage: "xmark") { self.issue = nil }
                                                .accessibilityIdentifier("closeIssue")
                                        }
                                    }
                            }
                            .inspectorColumnWidth(min: 320, ideal: 440, max: 640)
                        }
                    }
            }
        } else {
            NavigationSplitView(preferredCompactColumn: $compactColumn) {
                sidebar
            } content: {
                content
            } detail: {
                detail
            }
        }
    }

    private var sidebar: some View {
        List(selection: sectionSelection) {
            Section {
                NavigationLink(value: ShellSection.myWork) { Label("My work", systemImage: "person.crop.circle.badge.checkmark") }
                    .accessibilityIdentifier("myWorkSection")
                NavigationLink(value: ShellSection.inbox) { Label("Inbox", systemImage: "tray") }
                    .badge(Int(unread))
                    .accessibilityIdentifier("inboxSection")
                NavigationLink(value: ShellSection.approvals) { Label("Approvals", systemImage: "checkmark.seal") }
                    .badge(pendingApprovals)
                    .accessibilityIdentifier("approvalsSection")
                NavigationLink(value: ShellSection.schedule) { Label("Schedule", systemImage: "calendar") }
                    .accessibilityIdentifier("scheduleSection")
            }
            if !dashboards.isEmpty || dashboardsError != nil {
                Section(titled: "Dashboards") {
                    if let dashboardsError {
                        Text(dashboardsError).foregroundStyle(.readableRed)
                        Button("Retry") { store.changed() }.accessibilityIdentifier("retryDashboards")
                    }
                    ForEach(dashboards, id: \.id) { dashboard in
                        NavigationLink(value: ShellSection.dashboard(dashboard)) { Label(dashboard.name, systemImage: "square.grid.2x2") }
                            .accessibilityIdentifier("dashboard-\(dashboard.name)")
                    }
                }
            }
            Section(titled: "Projects") {
                ForEach(store.projects, id: \.id) { project in
                    NavigationLink(value: ShellSection.project(project.id)) {
                        // The key as text beside the name: in the fixed-width icon slot it was truncated.
                        Label {
                            HStack {
                                Text(project.name)
                                // A key chip, as in the web sidebar (ADR 0072).
                                Text(project.key).font(.caption2.weight(.bold)).foregroundStyle(.onAccent)
                                    .padding(.horizontal, 4).padding(.vertical, 1).background(.tint, in: .rect(cornerRadius: 3))
                            }
                        } icon: { Image(systemName: "folder") }
                    }
                    .accessibilityIdentifier("project-\(project.key)")
                }
            }
            // A project's default board is its Board page, so it is not listed again here.
            let boards = views.filter { !$0.projectDefault }
            Section(titled: "Boards") {
                if let viewsError { Text(viewsError).foregroundStyle(.readableRed) }
                if boards.isEmpty && newerViews.isEmpty && viewsError == nil {
                    Text("No boards yet. Create boards on the web.").foregroundStyle(.readableSecondary)
                }
                ForEach(boards, id: \.id) { view in
                    NavigationLink(value: ShellSection.board(view)) { Label(view.name, systemImage: "rectangle.split.3x1") }
                        .accessibilityIdentifier("board-\(view.name)")
                }
                ForEach(newerViews, id: \.self) { name in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(name)
                        Text(newerServerMessage).font(.caption).foregroundStyle(.readableSecondary)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("newerBoard-\(name)")
                }
            }
            NavigationLink(value: ShellSection.search) { Label("Search", systemImage: "magnifyingglass") }
                .accessibilityIdentifier("searchSection")
            Section { StreamStatusLabel(status: store.stream.status) }
        }
        .labelStyle(WrappingLabelStyle())
        .navigationTitle(workspace.name)
        .toolbar {
            Button("Accounts", systemImage: "person.crop.circle", action: onAccounts).accessibilityIdentifier("accounts")
        }
        .task(id: store.revision) {
            do { let list = try await store.api.views(); (views, newerViews, viewsError) = (list.views, list.newer, nil) }
            catch { if !Task.isCancelled { viewsError = describe(error) } }
            viewsLoaded = true
            // The badge is advisory; the inbox itself reports errors.
            if let page = try? await store.api.notifications(unread: true, limit: 1) { unread = page.unreadCount }
            if let pending = try? await store.api.pendingApprovals() { pendingApprovals = pending.count }
            do { dashboards = try await store.api.dashboards(); dashboardsError = nil }
            catch { if !Task.isCancelled { dashboardsError = describe(error) } }
            // The widgets' snapshot; dropped if the account or workspace changed meanwhile.
            // On failure the previous snapshot stays and turns stale.
            do {
                DeviceData.write(try await store.api.dashboard(), scope: store.api.scope, session: ObjectIdentifier(store.api.session))
            } catch {
                WidgetSnapshotStore.log.error("widget snapshot not refreshed: \(describe(error), privacy: .public)")
            }
        }
    }

    @ViewBuilder private var content: some View {
        switch section {
        case .project(let id):
            if let project = store.project(id) {
                ProjectView(store: store, project: project, board: views.first { $0.projectDefault && $0.scopeId == id }, viewsLoaded: viewsLoaded, viewsError: viewsError,
                            tab: projectTabSelection, epic: $epicFilter, selection: $issue)
                    .id(id)
            }
        case .board(let view):
            if view.display.layout == .list {
                ViewListView(store: store, view: view, selection: $issue).id(view.id)
            } else {
                BoardView(store: store, view: view, selection: $issue).id(view.id)
            }
        case .search: SearchView(store: store, selection: $issue)
        case .inbox: InboxView(store: store, selection: $issue)
        case .myWork: MyWorkView(store: store, selection: $issue)
        case .approvals: ApprovalsView(store: store, selection: $issue)
        case .schedule: ScheduleView(store: store, views: views, selection: $issue)
        case .dashboard(let dashboard): DashboardView(store: store, dashboard: dashboard, views: views, selection: $issue).id(dashboard.id)
        case nil: ContentUnavailableView("Choose a project or board", systemImage: "sidebar.left")
        }
    }

    @ViewBuilder private var detail: some View {
        if let issue {
            NavigationStack { IssueDetailView(store: store, reference: issue, selection: $issue).id(issue) }
        } else {
            ContentUnavailableView("No issue selected", systemImage: "doc.text")
        }
    }
}

/// The 2.0 upgrade notice (ADR 0083), above the workspace until the person dismisses it or the
/// server stops listing it after 30 days.
struct UpgradeNoticeBanner: View {
    let session: APISession
    let notice: UpgradeNotice
    let onDismissed: () -> Void
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Schoty 2.0").font(.headline).accessibilityAddTraits(.isHeader)
            Text("Organizations are now workspaces.")
            Text("Teams are gone. Team access became direct project grants, listed under Settings → Projects on the web.")
            Text("API clients, plugins and agent adapters must move to /api/v2. Plugins must be enabled again after review.")
            Link("Schoty 2.0 release notes", destination: URL(string: "https://github.com/masonbesmer/schoty/releases/tag/v2.0.0")!)
            if let error { Text(error).foregroundStyle(.readableRed) }
            Button("Dismiss") {
                busy = true
                Task {
                    do { try await session.dismissNotice(notice.id); onDismissed() }
                    catch { self.error = describe(error) }
                    busy = false
                }
            }
            .buttonStyle(.bordered)
            .disabled(busy)
            .accessibilityIdentifier("dismissUpgradeNotice")
        }
        .font(.subheadline)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(Color(.secondarySystemBackground))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("upgradeNotice")
    }
}

struct StreamStatusLabel: View {
    let status: EventStream.Status

    var body: some View {
        let (text, symbol, color): (String, String, Color) = switch status {
        case .connecting: ("Connecting…", "circle.dotted", .secondary)
        case .live: ("Live", "dot.radiowaves.left.and.right", .green)
        case .offline: ("Offline. Reconnecting…", "wifi.slash", .readableWarning)
        case .revoked: ("Access changed", "lock", .readableRed)
        case .ended: ("Signed out", "person.crop.circle.badge.xmark", .readableRed)
        }
        Label { Text(text) } icon: { Image(systemName: symbol).foregroundStyle(color) }
            .font(.footnote)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Real-time updates: \(text)")
            .accessibilityIdentifier("streamStatus")
    }
}
