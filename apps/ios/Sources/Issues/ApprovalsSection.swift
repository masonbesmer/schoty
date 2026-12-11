import SchotyAPI
import SwiftUI

typealias IssueApproval = Components.Schemas.IssueApproval

/// Approvals of an issue's current status and watching (ADR 0055, ADR 0056).
extension IssueAPI {
    private static func tag(_ version: Int64) -> String { "\"\(version)\"" }

    func approvals(_ issue: String) async throws -> [IssueApproval] {
        switch try await session.run({ try await $0.listIssueApprovals(path: .init(workspace: workspace, issue: issue)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// Approves or withdraws against the version the person saw; the issue version does not change.
    func setApproval(_ issue: Issue, approved: Bool) async throws -> [IssueApproval] {
        let path = Operations.ApproveIssue.Input.Path(workspace: workspace, issue: issue.id)
        if approved {
            switch try await session.run({ try await $0.approveIssue(path: path, headers: .init(ifMatch: Self.tag(issue.version))) }) {
            case .ok(let r): return try r.body.json.items
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        }
        switch try await session.run({
            try await $0.withdrawIssueApproval(path: .init(workspace: workspace, issue: issue.id), headers: .init(ifMatch: Self.tag(issue.version)))
        }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func watching(_ issue: String) async throws -> Bool {
        switch try await session.run({ try await $0.getIssueWatch(path: .init(workspace: workspace, issue: issue)) }) {
        case .ok(let r): return try r.body.json.watching
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func setWatching(_ issue: String, _ on: Bool) async throws -> Bool {
        if on {
            switch try await session.run({ try await $0.watchIssue(path: .init(workspace: workspace, issue: issue)) }) {
            case .ok(let r): return try r.body.json.watching
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        }
        switch try await session.run({ try await $0.unwatchIssue(path: .init(workspace: workspace, issue: issue)) }) {
        case .ok(let r): return try r.body.json.watching
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }
}

/// Who approved the issue's current status, and the person's own approve or withdraw. Shown to
/// people who may approve, and to anyone once there are approvals. The issue detail loads the
/// list with the issue, so `issue.approvals_changed` and status changes (which clear approvals)
/// refresh it.
struct ApprovalsSection: View {
    let store: ShellStore
    let issue: Issue
    @Binding var approvals: [IssueApproval]
    /// Why the list could not be loaded with the issue.
    let loadError: String?
    /// A newer version arrived while the person has unsaved edits: approving would send the
    /// version they no longer see, so it waits until they save or discard.
    let stale: Bool
    @State private var busy = false
    @State private var error: String?

    private var me: String { store.api.session.account.userID }
    private var canApprove: Bool { store.project(issue.projectId)?.capabilities.mutateIssues ?? false }
    private var mine: Bool { approvals.contains { $0.userId == me } }

    var body: some View {
        let error = self.error ?? loadError
        if canApprove || mine || !approvals.isEmpty || error != nil {
                Section(titled: "Approvals") {
                    if approvals.isEmpty {
                        Text("No one has approved this status yet.").foregroundStyle(.readableSecondary).accessibilityIdentifier("noApprovals")
                    }
                    ForEach(approvals, id: \.userId) { approval in
                        LabeledContent(approval.userId == me ? "You" : approval.displayName) {
                            Text(approval.approvedAt, format: .dateTime.day().month().hour().minute())
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("approval-\(approval.userId == me ? "me" : approval.displayName)")
                    }
                    if mine {
                        Button("Withdraw my approval", systemImage: "arrow.uturn.backward") { set(false) }
                            .disabled(busy || stale).accessibilityIdentifier("withdrawApproval")
                    } else if canApprove {
                        Button("Approve this status", systemImage: "checkmark.seal") { set(true) }
                            .disabled(busy || stale).accessibilityIdentifier("approveIssue")
                    }
                    if stale && (mine || canApprove) {
                        Text("Save or discard your edits to approve the latest version.")
                            .foregroundStyle(.readableSecondary).accessibilityIdentifier("approvalStale")
                    }
                    if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityIdentifier("approvalError") }
                }
        }
    }

    private func set(_ approved: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                approvals = try await store.api.setApproval(issue, approved: approved)
                error = nil
            } catch let problem as APIProblem where problem.status == 412 {
                // The issue changed since it was loaded: show the current state before approving.
                error = describe(problem)
                store.changed()
            } catch { self.error = describe(error) }
        }
    }
}

/// Watching sends comments, status changes and approvals of this issue to the person,
/// whatever their project level, unless the project is muted (ADR 0056).
struct WatchButton: View {
    let store: ShellStore
    let issue: String
    /// Failures are shown with the issue's other errors.
    let onError: (String) -> Void
    @State private var watching: Bool?
    @State private var busy = false

    var body: some View {
        Button(watching == true ? "Stop watching" : "Watch", systemImage: watching == true ? "bell.fill" : "bell") { toggle() }
            .disabled(busy || watching == nil)
            .accessibilityIdentifier("watchIssue")
            .task(id: issue) {
                do { watching = try await store.api.watching(issue) }
                catch { if !Task.isCancelled { onError("Watching could not be loaded: \(describe(error))") } }
            }
    }

    private func toggle() {
        guard let watching else { return }
        busy = true
        Task {
            defer { busy = false }
            do { self.watching = try await store.api.setWatching(issue, !watching) }
            catch { onError(describe(error)) }
        }
    }
}
