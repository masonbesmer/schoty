import SchotyAPI
import SwiftUI

/// Dated issues of one month (V5-1 `/schedule`), as an agenda by day or a read-only
/// timeline, for every readable issue or one saved view. Rescheduling is on issue detail.
struct ScheduleView: View {
    let store: WorkspaceStore
    let views: [SavedView]
    @Binding var selection: String?
    @State private var timeline = false
    @State private var viewID: String?
    @State private var month = Calendar.current.dateInterval(of: .month, for: .now)?.start ?? .now
    @State private var schedule: Schedule?
    @State private var error: String?

    var body: some View {
        List(selection: $selection) {
            Section {
                Picker("Layout", selection: $timeline) {
                    Text("Agenda").tag(false)
                    Text("Timeline").tag(true)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("scheduleLayout")
                Picker("Issues", selection: $viewID) {
                    Text("All issues").tag(String?.none)
                    ForEach(views, id: \.id) { Text($0.name).tag(Optional($0.id)) }
                }
                .accessibilityIdentifier("scheduleView")
                HStack {
                    Button { shift(-1) } label: { Label("Previous month", systemImage: "chevron.left").labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44).contentShape(.rect) }
                    Spacer()
                    Text(month, format: .dateTime.month(.wide).year()).font(.headline)
                    Spacer()
                    Button { shift(1) } label: { Label("Next month", systemImage: "chevron.right").labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44).contentShape(.rect) }
                }
                .buttonStyle(.borderless)
            }
            if let error { Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) } }
            if let schedule {
                if schedule.truncated { Text("Only the first 2,000 issues are shown.").foregroundStyle(.readableSecondary) }
                if schedule.filterRedacted { Text("Parts of this view’s filter refer to things you cannot see.").foregroundStyle(.readableSecondary) }
                if timeline { TimelineRows(schedule: schedule) } else { agenda(schedule) }
            } else if error == nil {
                ProgressView()
            }
        }
        .navigationTitle("Schedule")
        .refreshable { await load() }
        .task(id: "\(store.revision)-\(viewID ?? "")-\(month.timeIntervalSince1970)") { await load() }
    }

    private struct Entry: Identifiable {
        let issue: ScheduleIssue
        let due: Bool
        var id: String { "\(issue.id)-\(due)" }
    }

    /// Issues on their start and due days and milestones on their target day, within the month.
    private func entries(_ schedule: Schedule) -> (days: [String: [Entry]], milestones: [String: [Components.Schemas.Milestone]]) {
        let range = schedule.from...schedule.to
        var days: [String: [Entry]] = [:]
        for issue in schedule.issues {
            if let start = issue.startDate, start != issue.dueDate, range.contains(start) { days[start, default: []].append(Entry(issue: issue, due: false)) }
            if let due = issue.dueDate, range.contains(due) { days[due, default: []].append(Entry(issue: issue, due: true)) }
        }
        var milestones: [String: [Components.Schemas.Milestone]] = [:]
        for m in schedule.milestones { if let day = m.targetDate, range.contains(day) { milestones[day, default: []].append(m) } }
        return (days, milestones)
    }

    @ViewBuilder private func agenda(_ schedule: Schedule) -> some View {
        let (days, milestones) = entries(schedule)
        let dates = Set(days.keys).union(milestones.keys).sorted()
        if dates.isEmpty { Text("Nothing is scheduled this month.").foregroundStyle(.readableSecondary).accessibilityIdentifier("agendaEmpty") }
        ForEach(dates, id: \.self) { day in
            Section(titled: dayTitle(day)) {
                ForEach(milestones[day] ?? [], id: \.id) { m in
                    Label { Text(verbatim: m.name) } icon: { Image(systemName: "flag") }
                        .accessibilityLabel("Milestone \(m.name) target")
                }
                ForEach(days[day] ?? []) { entry in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: entry.issue.title)
                        Text(verbatim: "\(entry.issue.key) · \(entry.due ? "Due" : "Starts")").font(.caption).foregroundStyle(.readableSecondary)
                    }
                    .accessibilityElement(children: .combine)
                    .tag(entry.issue.key)
                    .accessibilityIdentifier("agenda-\(entry.issue.key)-\(entry.due ? "due" : "start")")
                }
            }
        }
    }

    private func dayTitle(_ day: String) -> String {
        (try? apiDate.parse(day)).map { $0.formatted(date: .complete, time: .omitted) } ?? day
    }

    private func shift(_ months: Int) {
        month = Calendar.current.date(byAdding: .month, value: months, to: month) ?? month
    }

    private func load() async {
        guard let last = Calendar.current.date(byAdding: DateComponents(month: 1, day: -1), to: month) else { return }
        do {
            schedule = try await store.api.schedule(from: month.formatted(apiDate), to: last.formatted(apiDate), view: viewID)
            error = nil
        } catch {
            if !Task.isCancelled { schedule = nil; self.error = describe(error) }
        }
    }
}

/// One row per dated issue with a bar over the month; `blocks` predecessors are named.
private struct TimelineRows: View {
    let schedule: Schedule

    var body: some View {
        let from = (try? apiDate.parse(schedule.from)) ?? .now
        let to = (try? apiDate.parse(schedule.to)) ?? .now
        let span = Double(max(days(from, to) + 1, 1))
        let keys = Dictionary(schedule.issues.map { ($0.id, $0.key) }) { a, _ in a }
        if schedule.issues.isEmpty { Text("Nothing is scheduled this month.").foregroundStyle(.readableSecondary) }
        ForEach(schedule.issues, id: \.id) { issue in
            // Clamped to the range: issues spanning it start or end at its edges.
            let start = min(max((issue.startDate ?? issue.dueDate).flatMap { try? apiDate.parse($0) } ?? from, from), to)
            let end = min(max((issue.dueDate ?? issue.startDate).flatMap { try? apiDate.parse($0) } ?? start, start), to)
            let lead = Double(days(from, start)) / span
            let length = Double(days(start, end) + 1) / span
            let blockers = schedule.dependencies.filter { $0.toIssueId == issue.id }.compactMap { keys[$0.fromIssueId] }
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: "\(issue.key) \(issue.title)").font(.subheadline)
                GeometryReader { geo in
                    Capsule().fill(.tint)
                        .frame(width: max(geo.size.width * length, 6))
                        .offset(x: geo.size.width * lead)
                }
                .frame(height: 8)
                .accessibilityHidden(true)
                if !blockers.isEmpty { Text("After \(blockers.joined(separator: ", "))").font(.caption).foregroundStyle(.readableSecondary) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(issue.key) \(issue.title), \(issue.startDate ?? "no start") to \(issue.dueDate ?? "no due date")"
                + (blockers.isEmpty ? "" : ", after \(blockers.joined(separator: ", "))"))
            .accessibilityIdentifier("timeline-\(issue.key)")
        }
    }

    private func days(_ a: Date, _ b: Date) -> Int { Calendar.current.dateComponents([.day], from: a, to: b).day ?? 0 }
}
