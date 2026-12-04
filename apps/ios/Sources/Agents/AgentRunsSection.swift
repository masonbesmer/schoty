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
        Section("Agent runs") {
            if runs.isEmpty && error == nil {
                Text("No agent has run on this issue.").foregroundStyle(.secondary)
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
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red).accessibilityIdentifier("agentRunsError") }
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
            .font(.caption).foregroundStyle(.secondary)
            if run.stale {
                Label("No heartbeat within the lease", systemImage: "exclamationmark.triangle").font(.caption2).foregroundStyle(.orange)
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

    var body: some View {
        Form {
            if let run { content(run) } else if error == nil { ProgressView() }
            if let error { Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red).accessibilityIdentifier("agentRunError") } }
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
            if run.stale { Label("No heartbeat within the lease", systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
            if run.budgetBreached { Label("A budget was exceeded", systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
            if let message = run.error { Text(verbatim: message).foregroundStyle(.red) }
            if let url = httpsURL(run.pullRequestUrl) { PullRequestLink(url: url, number: run.pullRequestNumber) }
        }
        if let stages = run.stages, !stages.isEmpty {
            Section("Stages") {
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
            Section("Approvals") {
                ForEach(approvals, id: \.id) { a in
                    LabeledContent(a.kind.label, value: a.state.rawValue.capitalized).accessibilityElement(children: .combine)
                }
            }
        }
        Section("Recent events") {
            if events.isEmpty { Text("No events yet.").foregroundStyle(.secondary) }
            ForEach(events.reversed(), id: \.seq) { event in
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: event.message)
                    HStack(spacing: 6) {
                        if let stage = event.stageId { Text(verbatim: [stage, event.stageState?.rawValue].compactMap { $0 }.joined(separator: " ")) }
                        Text(event.createdAt, format: .relative(presentation: .named))
                    }
                    .font(.caption).foregroundStyle(.secondary)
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
                Button("Cancel run", role: .destructive) { confirmCancel = true }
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
        } catch { if !Task.isCancelled { self.error = describe(error) } }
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
