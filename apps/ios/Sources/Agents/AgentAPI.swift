import SchotyAPI
import Foundation

typealias AgentRun = Components.Schemas.AgentRun
typealias Approval = Components.Schemas.Approval
typealias AssistProvider = Components.Schemas.AssistProvider
typealias AssistField = Components.Schemas.AssistField

/// Agent runs, approvals and AI assist (ADR 0046, V4-2) for one workspace.
extension IssueAPI {
    func pendingApprovals() async throws -> [Approval] {
        switch try await session.run({ try await $0.listApprovals(path: .init(workspace: workspace), query: .init(state: .pending)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// Approves or rejects; an expired or already decided approval is a 409 problem. Approving
    /// a question sends the answer (ADR 0077).
    func decide(_ approval: String, approve: Bool, comment: String, answer: String? = nil) async throws {
        let body = Components.Schemas.ApprovalDecision(comment: comment.isEmpty ? nil : comment, answer: approve ? answer : nil)
        if approve {
            switch try await session.run({ try await $0.approveApproval(path: .init(workspace: workspace, approval: approval), body: .json(body)) }) {
            case .ok: return
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        }
        switch try await session.run({ try await $0.rejectApproval(path: .init(workspace: workspace, approval: approval), body: .json(body)) }) {
        case .ok: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func agentRuns(issue: String) async throws -> [AgentRun] {
        switch try await session.run({ try await $0.listIssueAgentRuns(path: .init(workspace: workspace, issue: issue)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    /// One run with its stages and approvals.
    func agentRun(_ id: String) async throws -> AgentRun {
        switch try await session.run({ try await $0.getAgentRun(path: .init(workspace: workspace, agentRun: id)) }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func agentRunEvents(_ id: String, after: Int64) async throws -> [Components.Schemas.AgentRunEvent] {
        switch try await session.run({ try await $0.listAgentRunEvents(path: .init(workspace: workspace, agentRun: id), query: .init(after: after, limit: 20)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func cancelAgentRun(_ id: String) async throws -> AgentRun {
        switch try await session.run({ try await $0.cancelAgentRun(path: .init(workspace: workspace, agentRun: id)) }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func assistProviders() async throws -> [AssistProvider] {
        switch try await session.run({ try await $0.listAssistProviders(path: .init(workspace: workspace)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func summarize(_ issue: String, provider: String, fields: [AssistField]) async throws -> Components.Schemas.AssistSummary {
        switch try await session.run({
            try await $0.summarizeIssue(path: .init(workspace: workspace, issue: issue), body: .json(.init(providerId: provider, fields: fields)))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }
}

/// An https link with a host, or nil: agent-supplied URLs never open other schemes.
func httpsURL(_ string: String?) -> URL? {
    guard let string, let url = URL(string: string), url.scheme?.lowercased() == "https", url.host != nil else { return nil }
    return url
}

extension Components.Schemas.AgentRunState {
    var label: String { agentRunStateLabel(rawValue) }

    var cancelable: Bool { [.queued, .ready, .unknown, .leased, .running, .waitingApproval].contains(self) }
    var finished: Bool { [.succeeded, .failed, .canceled].contains(self) }
}

extension AgentRun {
    /// The running stage, or the next one an unfinished run waits on.
    var currentStage: Components.Schemas.AgentRunStage? {
        let stages = stages ?? []
        return stages.first { $0.state == .running } ?? (state.finished ? nil : stages.first { $0.state == .pending })
    }
}

extension Approval.KindPayload {
    var label: String {
        switch self {
        case .start: "Start approval"
        case .stage: "Stage approval"
        case .merge: "Merge approval"
        case .custom: "Approval"
        case .question: "Question"
        case .plan: "Plan approval"
        case .permission: "Tool outside the plan"
        }
    }
}

extension Approval {
    /// A question's text (ADR 0077), from the payload or else the summary.
    var questionText: String? {
        guard kind == .question else { return nil }
        return (payload.additionalProperties.value["question"] as? String) ?? summary
    }

    /// A plan approval's plan (ADR 0078); the server checked its shape.
    var plan: AgentPlan? {
        let value = payload.additionalProperties.value
        guard kind == .plan, let summary = value["summary"] as? String,
              let steps = (value["steps"] as? [(any Sendable)?])?.compactMap({ $0 as? String }) else { return nil }
        let grants = ((value["grants"] as? [(any Sendable)?]) ?? []).compactMap { item -> AgentPlan.Grant? in
            guard let g = item as? [String: (any Sendable)?], let tool = g["tool"] as? String else { return nil }
            return AgentPlan.Grant(tool: tool, pattern: g["pattern"] as? String, why: g["why"] as? String ?? "")
        }
        return AgentPlan(summary: summary, steps: steps, grants: grants)
    }
}

struct AgentPlan {
    struct Grant {
        let tool: String
        let pattern: String?
        let why: String

        /// Full autonomy for its tool: Bash without a narrowing pattern, or every tool of an MCP server.
        var broad: Bool {
            let p = (pattern ?? "").trimmingCharacters(in: .whitespaces)
            return tool == "Bash" && (p.isEmpty || p == "*" || p == ":*") || tool.hasSuffix("__*")
        }
    }

    let summary: String
    let steps: [String]
    let grants: [Grant]
}

extension AssistField {
    var label: String { rawValue.capitalized }
}
