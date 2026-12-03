import SchotyAPI
import SwiftUI

typealias GitLink = Components.Schemas.GitLink
extension GitLink: @retroactive Identifiable {}

extension IssueAPI {
    func gitLinks(_ issue: String) async throws -> [GitLink] {
        switch try await session.run({ try await $0.listIssueGitLinks(path: .init(org: org, issue: issue)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// Re-reads the links from the Git host now. Paused or rate-limited connections return cached values.
    func refreshGitLinks(_ issue: String) async throws -> [GitLink] {
        switch try await session.run({ try await $0.refreshIssueGitLinks(path: .init(org: org, issue: issue)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func projectRepositoryCount(_ project: String) async throws -> Int {
        switch try await session.run({ try await $0.listProjectRepositories(path: .init(org: org, project: project)) }) {
        case .ok(let r): return try r.body.json.items.count
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }
}

/// Pull requests and commits linked to the issue (read-only on iOS; linking and
/// connection setup are in the web app).
struct GitLinksSection: View {
    let store: WorkspaceStore
    let issue: Issue
    @State private var links: [GitLink] = []
    @State private var hasRepositories = false
    @State private var refreshing = false
    @State private var error: String?

    var body: some View {
        // Always present: lifecycle modifiers never run on empty content.
        Section {
            if links.isEmpty {
                Text(hasRepositories ? "Mention \(issue.key) in a pull request or commit to link it here."
                                     : "No Git repository is linked to this project.")
                    .foregroundStyle(.secondary)
            }
            ForEach(links) { link in row(link) }
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red).accessibilityIdentifier("gitError") }
        } header: {
            HStack {
                Text("Git")
                Spacer()
                if !links.isEmpty {
                    Button(refreshing ? "Refreshing…" : "Refresh") { refresh() }
                        .font(.caption).disabled(refreshing).accessibilityIdentifier("refreshGitLinks")
                }
            }
        }
        .task(id: store.revision) { await load() }
    }

    @ViewBuilder private func row(_ link: GitLink) -> some View {
        let number = link.kind == .pullRequest ? "#\(link.remoteId)" : String(link.remoteId.prefix(7))
        // The server only stores https links on the connection's GitHub host; check again
        // so nothing else (tel:, other apps' schemes) can be opened from here.
        let safe = URL(string: link.url).flatMap { $0.scheme == "https" && $0.host != nil ? $0 : nil }
        Link(destination: safe ?? URL(string: "https://github.com")!) {
            VStack(alignment: .leading, spacing: 4) {
                Text("\(number) \(link.title)").foregroundStyle(.primary)
                HStack(spacing: 6) {
                    Text(link.repositoryName)
                    if let state = link.state { Text("· \(state.rawValue.capitalized)") }
                    if let ci = link.ciStatus { ciLabel(ci) }
                }
                .font(.caption).foregroundStyle(.secondary)
                Text("Checked \(link.refreshedAt, format: .relative(presentation: .named))")
                    .font(.caption2).foregroundStyle(.secondary)
                if link.ciStale {
                    Label("CI may be out of date", systemImage: "exclamationmark.triangle").font(.caption2).foregroundStyle(.orange)
                }
            }
        }
        .disabled(safe == nil)
        .accessibilityIdentifier("gitLink-\(number)")
        if !link.checks.isEmpty {
            DisclosureGroup(link.checks.count == 1 ? "1 check" : "\(link.checks.count) checks") {
                ForEach(link.checks, id: \.name) { check in
                    HStack {
                        checkIcon(check.status)
                        Text(check.name).font(.caption)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("gitCheck-\(check.name)")
                }
            }
            .font(.caption)
            .accessibilityIdentifier("gitChecks-\(number)")
        }
    }

    @ViewBuilder private func checkIcon(_ status: Components.Schemas.GitCheck.StatusPayload) -> some View {
        switch status {
        case .success: Label("Passed", systemImage: "checkmark.circle.fill").labelStyle(.iconOnly).foregroundStyle(.green)
        case .failure: Label("Failed", systemImage: "xmark.circle.fill").labelStyle(.iconOnly).foregroundStyle(.red)
        case .pending: Label("Running", systemImage: "clock").labelStyle(.iconOnly)
        }
    }

    @ViewBuilder private func ciLabel(_ ci: GitLink.CiStatusPayload) -> some View {
        switch ci {
        case .success: Label("CI passed", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
        case .failure: Label("CI failed", systemImage: "xmark.circle.fill").foregroundStyle(.red)
        case .pending: Label("CI running", systemImage: "clock")
        }
    }

    private func load() async {
        do {
            async let found = store.api.gitLinks(issue.id)
            async let repos = store.api.projectRepositoryCount(issue.projectId)
            links = try await found
            hasRepositories = try await repos > 0
            error = nil
        } catch { if !Task.isCancelled { self.error = describe(error) } }
    }

    private func refresh() {
        refreshing = true
        Task {
            defer { refreshing = false }
            do { links = try await store.api.refreshGitLinks(issue.id); error = nil }
            catch { self.error = describe(error) }
        }
    }
}
