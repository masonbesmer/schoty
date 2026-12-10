import Foundation
import Testing
@testable import Schoty

/// Tests that share the device's widget snapshot, Live Activities and push token run one at
/// a time (more in AccountsTests.swift). V5-5: snapshot, push payloads, Live Activity state.
@Suite(.serialized) @MainActor struct DeviceStateTests {
    @Test func snapshotRoundTripsThroughTheAppGroupAndTurnsStaleAfterAnHour() throws {
        defer { WidgetSnapshotStore.clear() }
        let written = Date(timeIntervalSince1970: 1_800_000_000)
        let snapshot = WidgetSnapshot(updatedAt: written, myWork: [.init(key: "START-1", title: "Ship", dueDate: "2027-01-05")], upcoming: [])
        WidgetSnapshotStore.write(snapshot)
        #expect(WidgetSnapshotStore.read() == snapshot)
        #expect(!snapshot.isStale(at: written.addingTimeInterval(3599)))
        #expect(snapshot.isStale(at: written.addingTimeInterval(3600)))
        WidgetSnapshotStore.clear()
        #expect(WidgetSnapshotStore.read() == nil)
    }

    @Test func timelineAddsTheMomentTheSnapshotTurnsStale() {
        let written = Date(timeIntervalSince1970: 1_800_000_000)
        let snapshot = WidgetSnapshot(updatedAt: written, myWork: [], upcoming: [])
        let fresh = written.addingTimeInterval(60)
        #expect(WidgetSnapshot.timelineDates(snapshot, now: fresh) == [fresh, written.addingTimeInterval(3600)])
        let stale = written.addingTimeInterval(3600)
        #expect(WidgetSnapshot.timelineDates(snapshot, now: stale) == [stale])
        #expect(WidgetSnapshot.timelineDates(nil, now: fresh) == [fresh])
    }

    @Test func snapshotHoldsOnlyKeysTitlesAndDueDates() throws {
        let data = try JSONEncoder().encode(WidgetSnapshot(updatedAt: .now, myWork: [.init(key: "K-1", title: "T", dueDate: nil)], upcoming: []))
        let object = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(Set(object.keys) == ["updatedAt", "myWork", "upcoming"])
        let item = try #require((object["myWork"] as? [[String: Any]])?.first)
        #expect(Set(item.keys).isSubset(of: ["key", "title", "dueDate"]))
    }

    @Test func pushPayloadNeedsInstanceWorkspaceAndNotification() {
        let instance = UUID(), workspace = UUID(), notification = UUID()
        let payload = PushPayload(["aps": ["badge": 1], "schoty": [
            "instance": instance.uuidString, "workspace": workspace.uuidString.lowercased(), "notification": notification.uuidString,
        ]])
        #expect(payload?.instance == instance.uuidString.lowercased())
        #expect(payload?.workspace == workspace.uuidString.lowercased())
        #expect(payload?.notification == notification.uuidString.lowercased())
        #expect(PushPayload(["aps": ["badge": 1]]) == nil)
        #expect(PushPayload(["schoty": ["instance": "not-a-uuid", "workspace": workspace.uuidString, "notification": notification.uuidString]]) == nil)
        #expect(PushPayload(["schoty": ["instance": instance.uuidString, "workspace": workspace.uuidString]]) == nil)
    }

    /// The server's Live Activity content state (shared contract fixture) decodes as ActivityKit decodes it.
    @Test func liveActivityContentStateMatchesTheServer() throws {
        let url = try #require(Bundle(for: BundleMarker.self).url(forResource: "live-activity-content-state", withExtension: "json"))
        let state = try JSONDecoder().decode(AgentRunAttributes.ContentState.self, from: Data(contentsOf: url))
        #expect(state == .init(state: "running", stagesDone: 1, stagesTotal: 3,
                               updatedAt: try #require(ISO8601DateFormatter().date(from: "2027-01-15T12:00:00Z"))))
        #expect(agentRunStateLabel(state.state) == "Running")
    }
}

private final class BundleMarker {}
