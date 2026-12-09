import SchotyAPI
import SwiftUI

/// Pending approvals of agent runs in projects where the person contributes (V4-7).
/// Reloads when the event stream reports a change (run and approval events bump the
/// store's revision) and on pull to refresh.
struct ApprovalsView: View {
    let store: WorkspaceStore
    @Binding var selection: String?
    @State private var items: [Approval] = []
    /// Runs of the listed approvals, for the issue title and pipeline name.
    @State private var runs: [String: AgentRun] = [:]
    @State private var loading = true
    @State private var error: String?

    var body: some View {
        List {
            if let error {
                Section {
                    Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed)
                        .accessibilityIdentifier("approvalsError")
                }
            }
            ForEach(items, id: \.id) { approval in
                ApprovalRow(store: store, approval: approval, run: runs[approval.runId], selection: $selection) { message in
                    // A refused decision (expired, decided elsewhere) reloads the list and keeps the reason on screen.
                    if let message { Task { await load(); error = message } } else { store.changed() }
                }
            }
            if loading && items.isEmpty {
                ProgressView()
            } else if items.isEmpty && error == nil {
                Text("Nothing waits for your approval.").foregroundStyle(.readableSecondary).accessibilityIdentifier("approvalsEmpty")
            }
        }
        .navigationTitle("Approvals")
        .refreshable { await load() }
        .task(id: store.revision) { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            let pending = try await store.api.pendingApprovals()
            var found: [String: AgentRun] = [:]
            for id in Set(pending.map(\.runId)) {
                if let known = runs[id] { found[id] = known } else { found[id] = try? await store.api.agentRun(id) }
            }
            items = pending
            runs = found
            error = nil
        } catch {
            if !Task.isCancelled { self.error = describe(error) }
        }
    }
}

private struct ApprovalRow: View {
    let store: WorkspaceStore
    let approval: Approval
    let run: AgentRun?
    @Binding var selection: String?
    /// Reports the decision's error, or nil when it was recorded.
    let decided: (String?) -> Void
    @State private var comment = ""
    @State private var answer = ""
    @State private var busy = false

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                if let question = approval.questionText {
                    Text("The agent asks:").font(.caption).foregroundStyle(.readableSecondary)
                    // Verbatim: agent-supplied text is never interpreted as Markdown.
                    Text(verbatim: question).font(.headline).textSelection(.enabled)
                        .accessibilityIdentifier("approvalQuestion-\(approval.id)")
                } else if let plan = approval.plan {
                    Text("The agent's plan:").font(.caption).foregroundStyle(.readableSecondary)
                    // Verbatim: agent-supplied text is never interpreted as Markdown.
                    Text(verbatim: plan.summary).font(.headline).accessibilityIdentifier("approvalPlan-\(approval.id)")
                    ForEach(Array(plan.steps.enumerated()), id: \.offset) { index, step in
                        Text(verbatim: "\(index + 1). \(step)").font(.subheadline)
                    }
                    if approval.mergePolicy == .auto {
                        Label("This agent's pull requests merge automatically once checks and branch protection allow: approving may let its code land without anyone reading the diff.",
                              systemImage: "arrow.triangle.merge")
                            .font(.caption).foregroundStyle(.readableRed)
                            .accessibilityIdentifier("approvalAutoMerge-\(approval.id)")
                    }
                } else {
                    Text(verbatim: approval.summary).font(.headline)
                }
                if approval.kind == .permission {
                    Text("Rejecting denies only this call; the stage goes on.").font(.caption).foregroundStyle(.readableSecondary)
                }
                Button {
                    selection = approval.issueKey
                } label: {
                    Text(verbatim: [approval.issueKey, run?.issueTitle].compactMap { $0 }.joined(separator: " "))
                }
                .buttonStyle(.borderless)
                .accessibilityHint("Opens the issue")
                .accessibilityIdentifier("approvalIssue-\(approval.id)")
                Text(verbatim: [approval.agentName, run.map { "\($0.pipelineName) v\($0.pipelineVersion)" }, approval.stageId.map { "stage \($0)" }]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(.readableSecondary)
                Text("Expires \(approval.expiresAt, format: .relative(presentation: .named))")
                    .font(.caption).foregroundStyle(.readableSecondary)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("approval-\(approval.id)")
            if approval.kind == .question {
                TextField("Answer", text: $answer, axis: .vertical)
                    .lineLimit(3...8)
                    .accessibilityIdentifier("approvalAnswer-\(approval.id)")
                HStack {
                    Button("Send answer", systemImage: "paperplane") { decide(true) }
                        .buttonStyle(.borderedProminent)
                        .foregroundStyle(.onAccent)
                        .disabled(answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityLabel("Send answer to the question for \(approval.issueKey)")
                        .accessibilityIdentifier("answer-\(approval.id)")
                    Button("Stop the run", systemImage: "xmark", role: .destructive) { decide(false) }
                        .buttonStyle(.bordered)
                        .accessibilityLabel("Stop the run instead of answering, for \(approval.issueKey)")
                        .accessibilityIdentifier("reject-\(approval.id)")
                }
                .disabled(busy)
            } else {
                if let plan = approval.plan {
                    ForEach(Array(plan.grants.enumerated()), id: \.offset) { index, grant in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: grant.pattern.map { "\(grant.tool)(\($0))" } ?? grant.tool).font(.footnote.monospaced())
                            if grant.broad {
                                Label("Broad: full autonomy for this tool", systemImage: "exclamationmark.triangle")
                                    .font(.caption).foregroundStyle(.readableRed)
                            }
                            Text(verbatim: grant.why).font(.caption).foregroundStyle(.readableSecondary)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("approvalGrant-\(approval.id)-\(index)")
                    }
                }
                decision
            }
        } header: {
            Text(approval.kind.label).foregroundStyle(.readableSecondary)
        }
    }

    @ViewBuilder private var decision: some View {
        DisclosureGroup("Payload") {
            // Verbatim: agent-supplied text is never interpreted as Markdown.
            Text(verbatim: Self.json(approval.payload))
                .font(.footnote.monospaced())
                .textSelection(.enabled)
                .accessibilityIdentifier("approvalPayload-\(approval.id)")
            Text(verbatim: "SHA-256 \(approval.payloadHash)").font(.caption2.monospaced()).foregroundStyle(.readableSecondary)
        }
        TextField("Comment (optional)", text: $comment, axis: .vertical)
            .accessibilityIdentifier("approvalComment-\(approval.id)")
        HStack {
            Button(approval.kind == .permission ? "Allow once" : "Approve", systemImage: "checkmark") { decide(true) }
                .buttonStyle(.borderedProminent)
                .foregroundStyle(.onAccent)
                .accessibilityLabel(approval.kind == .permission ? "Allow once: tool outside the plan for \(approval.issueKey)"
                    : "Approve \(approval.kind.label.lowercased()) for \(approval.issueKey)")
                .accessibilityIdentifier("approve-\(approval.id)")
            Button(approval.kind == .permission ? "Deny" : "Reject", systemImage: "xmark", role: .destructive) { decide(false) }
                .buttonStyle(.bordered)
                .accessibilityLabel(approval.kind == .permission ? "Deny tool outside the plan for \(approval.issueKey)"
                    : "Reject \(approval.kind.label.lowercased()) for \(approval.issueKey)")
                .accessibilityIdentifier("reject-\(approval.id)")
        }
        .disabled(busy)
    }

    private func decide(_ approve: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let text = answer.trimmingCharacters(in: .whitespacesAndNewlines)
                try await store.api.decide(approval.id, approve: approve, comment: comment, answer: text.isEmpty ? nil : text)
                decided(nil)
            } catch { decided(describe(error)) }
        }
    }

    static func json(_ payload: Approval.PayloadPayload) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return (try? String(decoding: encoder.encode(payload.additionalProperties), as: UTF8.self)) ?? "{}"
    }
}
