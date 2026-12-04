import SchotyAPI
import SwiftUI

/// A dashboard, read-only (ADR 0050): each widget in order with its own state. Dashboards
/// are edited on the web.
struct DashboardView: View {
    let store: WorkspaceStore
    let dashboard: Dashboard
    let views: [SavedView]
    @Binding var selection: String?
    @State private var data: DashboardData?
    @State private var error: String?

    var body: some View {
        List(selection: $selection) {
            if let error { Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red) } }
            if let data {
                if data.widgets.isEmpty { Text("This dashboard has no widgets.").foregroundStyle(.secondary) }
                ForEach(Array(data.widgets.enumerated()), id: \.offset) { index, widget in
                    Section(title(index, widget.kind)) { content(widget) }
                        .accessibilityIdentifier("dashboardWidget-\(index)")
                }
            } else if error == nil {
                ProgressView()
            }
        }
        .navigationTitle(dashboard.name)
        .refreshable { await load() }
        .task(id: store.revision) { await load() }
    }

    private func title(_ index: Int, _ kind: Components.Schemas.DashboardWidgetKind) -> String {
        let name = dashboard.widgets.indices.contains(index) ? dashboard.widgets[index].viewId.flatMap { id in views.first { $0.id == id }?.name } : nil
        let label = switch kind {
        case .viewList: "List"
        case .viewCount: "Count"
        case .calendar: "Calendar"
        case .myWork: "My work"
        }
        return name.map { "\(label) · \($0)" } ?? label
    }

    @ViewBuilder private func content(_ widget: Components.Schemas.DashboardWidgetData) -> some View {
        switch widget.status {
        case .forbidden:
            Label("You cannot see this widget’s view.", systemImage: "lock").foregroundStyle(.secondary)
                .accessibilityIdentifier("widgetForbidden")
        case .error:
            Label(widget.reason == .invalidFilter ? "This widget’s view has an invalid filter." : "This widget is not valid.",
                  systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                .accessibilityIdentifier("widgetError")
        case .ok:
            if let list = widget.list {
                issues(list.items)
                if list.truncated { Text("\(list.total) issues in total").font(.caption).foregroundStyle(.secondary) }
                redacted(list.filterRedacted)
            } else if let count = widget.count {
                LabeledContent("Issues", value: "\(count.total)").accessibilityIdentifier("widgetCount")
                ForEach(count.groups ?? [], id: \.key) { group in LabeledContent(group.key, value: "\(group.count)") }
                redacted(count.filterRedacted)
            } else if let calendar = widget.calendar {
                if calendar.issues.isEmpty { Text("Nothing due in this period.").foregroundStyle(.secondary) }
                ForEach(calendar.issues, id: \.id) { issue in
                    LabeledContent {
                        Text(verbatim: issue.dueDate ?? issue.startDate ?? "")
                    } label: {
                        Text(verbatim: "\(issue.key) \(issue.title)")
                    }
                    .tag(issue.key)
                }
                redacted(calendar.filterRedacted)
            } else if let mine = widget.myWork {
                LabeledContent("Overdue", value: "\(mine.overdue.count)")
                LabeledContent("Due today", value: "\(mine.dueToday.count)")
                LabeledContent("Next 7 days", value: "\(mine.upcoming.count)")
                LabeledContent("Unread notifications", value: "\(mine.unreadNotifications)")
            }
        }
    }

    private func issues(_ items: [Issue]) -> some View {
        ForEach(items, id: \.id) { issue in
            IssueRow(issue: issue, types: store.cachedTypes(issue.projectId)).tag(issue.key)
                .accessibilityIdentifier("widgetIssue-\(issue.key)")
        }
    }

    @ViewBuilder private func redacted(_ value: Bool) -> some View {
        if value { Text("Parts of this view’s filter refer to things you cannot see.").font(.caption).foregroundStyle(.secondary) }
    }

    private func load() async {
        do {
            data = try await store.api.dashboardData(dashboard.id)
            error = nil
        } catch {
            if !Task.isCancelled { self.error = describe(error) }
        }
    }
}
