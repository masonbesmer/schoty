import ActivityKit
import Foundation

/// The Live Activity of one agent run. `ContentState` matches the server's push payload
/// (ADR 0051): `updatedAt` in seconds since 2001-01-01, as JSONDecoder reads a `Date`.
struct AgentRunAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var state: String
        var stagesDone: Int
        var stagesTotal: Int
        var updatedAt: Date
    }

    let scope: DataScope
    let runID: String
    let issueKey: String
    let pipelineName: String
}

/// People-facing name of an agent run state (the API's raw value).
func agentRunStateLabel(_ state: String) -> String {
    switch state {
    case "queued": "Queued"
    case "ready": "Ready"
    case "leased": "Claimed"
    case "running": "Running"
    case "waiting_approval": "Waiting for approval"
    case "cancel_requested": "Cancel requested"
    case "succeeded": "Succeeded"
    case "failed": "Failed"
    case "canceled": "Canceled"
    case "unknown": "Unknown (agent lost)"
    default: state
    }
}
