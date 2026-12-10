import SchotyAPI
import SwiftUI

typealias ProductNotification = Components.Schemas.Notification

extension IssueAPI {
    func notifications(unread: Bool, limit: Int32 = 50) async throws -> Components.Schemas.NotificationPage {
        switch try await session.run({
            try await $0.listNotifications(path: .init(workspace: workspace), query: .init(limit: limit, unread: unread))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    @discardableResult func markNotification(_ id: String, read: Bool) async throws -> ProductNotification {
        switch try await session.run({
            try await $0.markNotification(path: .init(workspace: workspace, notification: id), body: .json(.init(read: read)))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func markAllNotificationsRead() async throws {
        switch try await session.run({ try await $0.markAllNotificationsRead(path: .init(workspace: workspace)) }) {
        case .ok: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func dashboard() async throws -> Components.Schemas.PersonalDashboard {
        switch try await session.run({
            try await $0.getPersonalDashboard(path: .init(workspace: workspace), query: .init(timeZone: TimeZone.current.identifier))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }
}

extension Components.Schemas.NotificationKind {
    var verb: String {
        switch self {
        case .assigned: "assigned you to"
        case .mentioned: "mentioned you on"
        case .commented: "commented on"
        case .statusChanged: "changed the status of"
        case .automation: "sent an automated notice about"
        case .agent: "reported on an agent run for"
        case .approval: "asked for an approval on"
        case .approved: "approved"
        case .created: "created"
        }
    }
}

/// Notifications about issues the person can still read, newest first (V2-6).
struct InboxView: View {
    let store: ShellStore
    @Binding var selection: String?
    @State private var unreadOnly = true
    @State private var items: [ProductNotification] = []
    @State private var unread: Int64 = 0
    @State private var loading = true
    @State private var error: String?

    var body: some View {
        List {
            Section {
                Toggle("Unread only", isOn: $unreadOnly).accessibilityIdentifier("unreadOnly")
            }
            if let error {
                Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) }
            }
            Section {
                ForEach(items, id: \.id) { n in
                    Button { open(n) } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(n.actorName) \(n.kind.verb) \(n.issueKey)").font(.subheadline.weight(n.readAt == nil ? .semibold : .regular))
                            Text(n.issueTitle).foregroundStyle(n.readAt == nil ? Color.primary : Color.readableSecondary)
                            if let message = n.message { Text(message).font(.caption).foregroundStyle(.readableSecondary) }
                            Text(n.createdAt, style: .relative).font(.caption).foregroundStyle(.readableSecondary)
                        }
                    }
                    .accessibilityIdentifier("notification-\(n.issueKey)-\(n.kind.rawValue)")
                    .swipeActions {
                        Button(n.readAt == nil ? "Mark read" : "Mark unread") { mark(n, read: n.readAt == nil) }
                    }
                }
            } header: {
                Text(loading && items.isEmpty ? "Loading…" : "\(unread) unread").foregroundStyle(.readableSecondary)
            }
            if !loading && items.isEmpty && error == nil {
                Text(unreadOnly ? "You’re all caught up." : "No notifications yet.")
                    .foregroundStyle(.readableSecondary).accessibilityIdentifier("inboxEmpty")
            }
        }
        .navigationTitle("Inbox")
        .toolbar {
            Button("Mark all read") {
                Task {
                    do { try await store.api.markAllNotificationsRead(); store.changed() } catch { self.error = describe(error) }
                }
            }
            .disabled(unread == 0)
            .accessibilityIdentifier("markAllRead")
        }
        .refreshable { await load() }
        .task(id: "\(store.revision)-\(unreadOnly)") { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            let page = try await store.api.notifications(unread: unreadOnly)
            items = page.items
            unread = page.unreadCount
            error = nil
        } catch {
            if !Task.isCancelled { self.error = describe(error) }
        }
    }

    private func open(_ n: ProductNotification) {
        selection = n.issueKey
        if n.readAt == nil { mark(n, read: true) }
    }

    private func mark(_ n: ProductNotification, read: Bool) {
        Task {
            do { try await store.api.markNotification(n.id, read: read); store.changed() } catch { self.error = describe(error) }
        }
    }
}

/// Open issues assigned to the person, by due date in their time zone, and recent ones they created.
struct MyWorkView: View {
    let store: ShellStore
    @Binding var selection: String?
    @State private var dashboard: Components.Schemas.PersonalDashboard?
    @State private var error: String?

    var body: some View {
        List(selection: $selection) {
            if let error {
                Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) }
            }
            if let d = dashboard {
                bucket("Overdue", d.overdue)
                bucket("Due today", d.dueToday)
                bucket("Next 7 days", d.upcoming)
                bucket("Later or no due date", d.later)
                bucket("Recently created by you", d.createdByMe)
            } else if error == nil {
                ProgressView()
            }
        }
        .navigationTitle("My work")
        .refreshable { await load() }
        .task(id: store.revision) { await load() }
    }

    @ViewBuilder private func bucket(_ title: String, _ issues: [Issue]) -> some View {
        Section(titled: "\(title) (\(issues.count))") {
            ForEach(issues, id: \.id) { issue in
                IssueRow(issue: issue, types: store.cachedTypes(issue.projectId)).tag(issue.key)
                    .accessibilityIdentifier("mywork-\(issue.key)")
            }
        }
    }

    private func load() async {
        do {
            let d = try await store.api.dashboard()
            // Status names come from each project's types.
            for project in Set((d.overdue + d.dueToday + d.upcoming + d.later + d.createdByMe).map(\.projectId)) {
                _ = try? await store.types(project)
            }
            dashboard = d
            error = nil
        } catch {
            if !Task.isCancelled { self.error = describe(error) }
        }
    }
}
