import ActivityKit
import SwiftUI
import WidgetKit

@main
struct SchotyWidgets: WidgetBundle {
    var body: some Widget {
        MyWorkWidget()
        UpcomingDeadlinesWidget()
        AgentRunLiveActivity()
    }
}

struct SnapshotEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
}

/// Reads the snapshot the app wrote; adds an entry when it turns stale so the label appears.
struct SnapshotProvider: TimelineProvider {
    func placeholder(in context: Context) -> SnapshotEntry { SnapshotEntry(date: .now, snapshot: nil) }

    func getSnapshot(in context: Context, completion: @escaping (SnapshotEntry) -> Void) {
        completion(SnapshotEntry(date: .now, snapshot: WidgetSnapshotStore.read()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SnapshotEntry>) -> Void) {
        let snapshot = WidgetSnapshotStore.read()
        var entries = [SnapshotEntry(date: .now, snapshot: snapshot)]
        if let snapshot, !snapshot.isStale(at: .now) {
            entries.append(SnapshotEntry(date: snapshot.updatedAt.addingTimeInterval(WidgetSnapshot.staleAfter), snapshot: snapshot))
        }
        completion(Timeline(entries: entries, policy: .never))
    }
}

struct MyWorkWidget: Widget {
    var body: some WidgetConfiguration {
        issuesConfiguration(kind: WidgetSnapshotStore.myWorkKind, title: "My work", summary: "Open issues assigned to you.") { $0.myWork }
    }
}

struct UpcomingDeadlinesWidget: Widget {
    var body: some WidgetConfiguration {
        issuesConfiguration(kind: WidgetSnapshotStore.upcomingKind, title: "Upcoming deadlines",
                            summary: "Your issues that are overdue or due within seven days.") { $0.upcoming }
    }
}

@MainActor private func issuesConfiguration(kind: String, title: LocalizedStringResource, summary: LocalizedStringResource,
                                 items: @escaping (WidgetSnapshot) -> [WidgetSnapshot.Item]) -> some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: SnapshotProvider()) { entry in
        IssuesWidgetView(title: title, entry: entry, items: entry.snapshot.map(items))
            .containerBackground(.fill.tertiary, for: .widget)
    }
    .configurationDisplayName(title)
    .description(summary)
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
}

struct IssuesWidgetView: View {
    let title: LocalizedStringResource
    let entry: SnapshotEntry
    let items: [WidgetSnapshot.Item]?
    @Environment(\.widgetFamily) private var family

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.headline)
            if let items, let snapshot = entry.snapshot {
                if items.isEmpty { Text("Nothing here.").font(.caption).foregroundStyle(.secondary) }
                ForEach(items.prefix(family == .systemLarge ? 8 : family == .systemMedium ? 3 : 2)) { item in
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: item.title).font(.caption).lineLimit(1)
                        Text(verbatim: [item.key, item.dueDate.map { "due \($0)" }].compactMap { $0 }.joined(separator: " · "))
                            .font(.caption2).foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
                Spacer(minLength: 0)
                if snapshot.isStale(at: entry.date) {
                    Label("Stale · open Schoty to refresh", systemImage: "clock.badge.exclamationmark")
                        .font(.caption2).foregroundStyle(.orange)
                } else {
                    Text("Updated \(snapshot.updatedAt, style: .relative) ago").font(.caption2).foregroundStyle(.secondary)
                }
            } else {
                Text("Open Schoty and sign in to see your work.").font(.caption).foregroundStyle(.secondary)
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

struct AgentRunLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AgentRunAttributes.self) { context in
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: "\(context.attributes.issueKey) · \(context.attributes.pipelineName)").font(.headline)
                RunProgress(state: context.state)
            }
            .padding()
            .accessibilityElement(children: .combine)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Text(verbatim: context.attributes.issueKey).font(.headline) }
                DynamicIslandExpandedRegion(.trailing) { Text(agentRunStateLabel(context.state.state)) }
                DynamicIslandExpandedRegion(.bottom) { RunProgress(state: context.state) }
            } compactLeading: {
                Text(verbatim: context.attributes.issueKey).font(.caption2)
            } compactTrailing: {
                Text(verbatim: "\(context.state.stagesDone)/\(context.state.stagesTotal)").font(.caption2)
                    .accessibilityLabel("\(context.state.stagesDone) of \(context.state.stagesTotal) stages done")
            } minimal: {
                Image(systemName: "gearshape.2").accessibilityLabel(agentRunStateLabel(context.state.state))
            }
        }
    }
}

private struct RunProgress: View {
    let state: AgentRunAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ProgressView(value: Double(state.stagesDone), total: Double(max(state.stagesTotal, 1)))
                .accessibilityLabel("\(state.stagesDone) of \(state.stagesTotal) stages done")
            HStack {
                Text(agentRunStateLabel(state.state))
                Spacer()
                Text(state.updatedAt, style: .relative)
            }
            .font(.caption)
        }
    }
}
