import ActivityKit
import SchotyAPI
import SwiftUI

/// Agent runs on the issue, newest first, with their state, current stage and pull request.
/// Queueing runs is on the web.
struct AgentRunsSection: View {
    let store: WorkspaceStore
    let issue: Issue
    @State private var runs: [AgentRun] = []
    @State private var error: String?

    var body: some View {
        // Always present: lifecycle modifiers never run on empty content.
        Section(titled: "Agent runs") {
            if runs.isEmpty && error == nil {
                Text("No agent has run on this issue.").foregroundStyle(.readableSecondary)
            }
            ForEach(runs, id: \.id) { run in
                NavigationLink {
                    AgentRunDetailView(store: store, runID: run.id)
                } label: {
                    AgentRunSummary(run: run)
                }
                .accessibilityIdentifier("agentRun-\(run.id)")
                if let url = httpsURL(run.pullRequestUrl) { PullRequestLink(url: url, number: run.pullRequestNumber) }
            }
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityIdentifier("agentRunsError") }
        }
        .task(id: store.revision) { await load() }
    }

    private func load() async {
        do {
            // The list carries no stages; details give each run's current stage.
            var loaded: [AgentRun] = []
            for run in try await store.api.agentRuns(issue: issue.id).prefix(20) {
                loaded.append((try? await store.api.agentRun(run.id)) ?? run)
            }
            runs = loaded
            error = nil
        } catch { if !Task.isCancelled { self.error = describe(error) } }
    }
}

private struct AgentRunSummary: View {
    let run: AgentRun

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: "\(run.agentName) · \(run.pipelineName)").foregroundStyle(.primary)
            HStack(spacing: 6) {
                Text(run.state.label)
                if let stage = run.currentStage { Text(verbatim: "· \(stage.name)") }
            }
            .font(.caption).foregroundStyle(.readableSecondary)
            if run.stale {
                Label("No heartbeat within the lease", systemImage: "exclamationmark.triangle").font(.caption2).foregroundStyle(.readableWarning)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Opens an agent's pull request in Safari; only https links reach here.
private struct PullRequestLink: View {
    let url: URL
    let number: Int32?

    var body: some View {
        let title = number.map { "Pull request #\($0)" } ?? "Pull request"
        Link(destination: url) { Label(title, systemImage: "arrow.triangle.pull") }
            .accessibilityHint("Opens in Safari")
            .accessibilityIdentifier("agentRunPR-\(number.map(String.init) ?? "link")")
    }
}

/// A run's stages, approvals and recent events; contributors can cancel it.
struct AgentRunDetailView: View {
    let store: WorkspaceStore
    let runID: String
    @State private var run: AgentRun?
    @State private var events: [Components.Schemas.AgentRunEvent] = []
    @State private var confirmCancel = false
    @State private var busy = false
    @State private var error: String?
    /// The state of the run's Live Activity, if this device follows it; the app updates it on
    /// every reload and ends it when the run finishes.
    @State private var activityState: ActivityState?
    @State private var activityError: String?
    /// A push token the server did not accept, kept for a retry.
    @State private var tokenFailure: (token: String, message: String)?

    var body: some View {
        Form {
            if let run { content(run) } else if error == nil { ProgressView() }
            if let run { liveActivitySection(run) }
            if let error { Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityIdentifier("agentRunError") } }
        }
        .navigationTitle(run.map { "\($0.issueKey) run" } ?? "Agent run")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task(id: store.revision) { await load() }
        .confirmationDialog("Cancel this run?", isPresented: $confirmCancel, titleVisibility: .visible) {
            Button("Cancel run", role: .destructive) { cancel() }.accessibilityIdentifier("confirmCancelAgentRun")
        } message: { Text("A run an agent holds asks the agent to stop; it ends when the agent acknowledges.") }
    }

    @ViewBuilder private func content(_ run: AgentRun) -> some View {
        Section {
            LabeledContent("State", value: run.state.label).accessibilityIdentifier("agentRunState")
            LabeledContent("Agent", value: run.agentName)
            LabeledContent("Pipeline", value: "\(run.pipelineName) v\(run.pipelineVersion)")
            LabeledContent("Started", value: run.createdAt.formatted(date: .abbreviated, time: .shortened))
            if run.stale { Label("No heartbeat within the lease", systemImage: "exclamationmark.triangle").foregroundStyle(.readableWarning) }
            if run.budgetBreached { Label("A budget was exceeded", systemImage: "exclamationmark.triangle").foregroundStyle(.readableWarning) }
            if let message = run.error { Text(verbatim: message).foregroundStyle(.readableRed) }
            if let url = httpsURL(run.pullRequestUrl) { PullRequestLink(url: url, number: run.pullRequestNumber) }
        }
        if let stages = run.stages, !stages.isEmpty {
            Section(titled: "Stages") {
                ForEach(stages, id: \.id) { stage in
                    LabeledContent {
                        Text(stage.state.rawValue.capitalized)
                    } label: {
                        Text(verbatim: stage.name)
                        if stage.attempts > 1 { Text("Attempt \(stage.attempts)") }
                        if stage.approval { Text("Needs approval") }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("agentStage-\(stage.id)")
                }
            }
        }
        if let approvals = run.approvals, !approvals.isEmpty {
            Section(titled: "Approvals") {
                ForEach(approvals, id: \.id) { a in
                    LabeledContent(a.kind.label, value: a.state.rawValue.capitalized).accessibilityElement(children: .combine)
                    if let question = a.questionText {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: question)
                            if let answer = a.answer { Text(verbatim: answer).foregroundStyle(.readableSecondary) }
                        }
                        .font(.callout)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("runQuestion-\(a.id)")
                    }
                }
            }
        }
        Section(titled: "Recent events") {
            if events.isEmpty { Text("No events yet.").foregroundStyle(.readableSecondary) }
            ForEach(events.reversed(), id: \.seq) { event in
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: event.message)
                    HStack(spacing: 6) {
                        if let stage = event.stageId { Text(verbatim: [stage, event.stageState?.rawValue].compactMap { $0 }.joined(separator: " ")) }
                        Text(event.createdAt, format: .relative(presentation: .named))
                    }
                    .font(.caption).foregroundStyle(.readableSecondary)
                }
                .accessibilityElement(children: .combine)
                ForEach(event.artifacts, id: \.url) { artifact in
                    if let url = httpsURL(artifact.url) {
                        Link(destination: url) { Text(verbatim: artifact.label ?? artifact.kind) }.padding(.leading)
                    }
                }
            }
        }
        if run.state.cancelable && (store.project(run.projectId)?.capabilities.mutateIssues ?? false) {
            Section {
                Button(role: .destructive) { confirmCancel = true } label: { Text("Cancel run").foregroundStyle(.readableRed) }
                    .disabled(busy)
                    .accessibilityIdentifier("cancelAgentRun")
            }
        }
    }

    private func load() async {
        do {
            let loaded = try await store.api.agentRun(runID)
            events = try await store.api.agentRunEvents(runID, after: max(0, (loaded.lastSeq ?? 0) - 20))
            run = loaded
            error = nil
            await syncActivity(loaded)
        } catch { if !Task.isCancelled { self.error = describe(error) } }
    }

    @ViewBuilder private func liveActivitySection(_ run: AgentRun) -> some View {
        if let activityState {
            Section(titled: "Live Activity") {
                Label(activityState == .active ? "Following on the Lock Screen" : "Live Activity ended",
                      systemImage: activityState == .active ? "dot.radiowaves.left.and.right" : "checkmark.circle")
                    .accessibilityIdentifier("liveActivityState")
                if let tokenFailure {
                    Label(tokenFailure.message, systemImage: "exclamationmark.triangle").foregroundStyle(.readableWarning)
                    Button("Try again") { registerToken(tokenFailure.token) }.accessibilityIdentifier("retryLiveActivityToken")
                }
            }
        } else if !run.state.finished {
            Section {
                Button("Follow on the Lock Screen", systemImage: "platter.filled.bottom.iphone") { startActivity(run) }
                    .accessibilityIdentifier("startLiveActivity")
                if let activityError { Label(activityError, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed) }
            } footer: {
                Text("Shows this run’s state and stage progress until it finishes.")
            }
        }
    }

    private func startActivity(_ run: AgentRun) {
        do {
            let attributes = AgentRunAttributes(scope: store.api.scope, runID: run.id, issueKey: run.issueKey, pipelineName: run.pipelineName)
            let started = try Activity.request(attributes: attributes, content: liveActivityContent(run), pushType: store.pushEnabled ? .token : nil)
            activityState = started.activityState
            activityError = nil
            guard store.pushEnabled else { return }
            // The server pushes state changes to this token until the run ends (ADR 0051).
            Task { for await token in started.pushTokenUpdates { registerToken(token.map { String(format: "%02x", $0) }.joined()) } }
        } catch let failure as ActivityAuthorizationError {
            activityError = "The Live Activity could not start: \(failure.failureReason ?? failure.localizedDescription)"
        } catch {
            activityError = "The Live Activity could not start: \(error.localizedDescription)"
        }
    }

    private func registerToken(_ token: String) {
        let api = store.api
        Task {
            do {
                try await api.registerLiveActivity(run: runID, token: token)
                tokenFailure = nil
            } catch {
                tokenFailure = (token, "Updates from the server are unavailable (\(describe(error))); Schoty updates it while open.")
            }
        }
    }

    /// Brings the Live Activity in line with the run the app just loaded; ends it when the run has.
    private func syncActivity(_ run: AgentRun) async {
        if let state = await Self.sync(runID: runID, content: liveActivityContent(run), end: run.state.finished) { activityState = state }
    }

    private nonisolated static func sync(runID: String, content: ActivityContent<AgentRunAttributes.ContentState>, end: Bool) async -> ActivityState? {
        guard let activity = Activity<AgentRunAttributes>.activities.first(where: { $0.attributes.runID == runID }) else { return nil }
        if end { await activity.end(content, dismissalPolicy: .default) } else { await activity.update(content) }
        return activity.activityState
    }

    private func cancel() {
        busy = true
        Task {
            defer { busy = false }
            do {
                run = try await store.api.cancelAgentRun(runID)
                error = nil
                store.changed()
            } catch { self.error = describe(error) }
        }
    }
}
