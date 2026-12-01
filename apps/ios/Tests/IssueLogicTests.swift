import AtlasAPI
import Foundation
import Testing
@testable import Atlas

private func issue(_ id: String, title: String = "Title", due: String? = nil) -> Atlas.Issue {
    Atlas.Issue(id: id, projectId: "p", key: "K-\(id)", number: 1, title: title, _type: "task", status: "todo", priority: .none,
          dueDate: due, createdAt: .now, updatedAt: .now, version: 3,
          description: .init(_type: .doc, schemaVersion: 1, content: []), assigneeIds: [], labelIds: [])
}

@Test func anchorsNameNeighboursAmongOtherCards() {
    let cards = ["a", "b", "c", "d"].map { issue($0) }
    let moving = cards[1] // "b"
    // Before "a" (first): no previous, next is "a".
    #expect(anchors(placing: moving, at: 0, in: cards) == (nil, "a"))
    // Before "d": others are a, c, d, so index 2 sits between c and d.
    #expect(anchors(placing: moving, at: 2, in: cards) == ("c", "d"))
    // At the end, or past it: after the last other card.
    #expect(anchors(placing: moving, at: nil, in: cards) == ("d", nil))
    #expect(anchors(placing: moving, at: 9, in: cards) == ("d", nil))
    // Into an empty column.
    #expect(anchors(placing: moving, at: nil, in: []) == (nil, nil))
}

@Test func draftSendsOnlyChangedFieldsAndClearsDatesWithNull() throws {
    let base = issue("1", title: "Original", due: "2026-12-24")
    var draft = IssueDraft(base)
    #expect(draft.patch(from: base) == nil)
    draft.title = "  Renamed  "
    draft.dueDate = nil
    let patch = try #require(draft.patch(from: base))
    #expect(patch.title == "Renamed")
    #expect(patch.priority == nil && patch.startDate == nil)
    let encoded = String(decoding: try JSONEncoder().encode(patch), as: UTF8.self)
    #expect(encoded.contains(#""dueDate":{}"#), "an empty wrapper clears the date (ADR 0002)")
    draft.title = "Original"
    draft.dueDate = "2026-12-24"
    draft.fields["f"] = .some(nil)
    #expect(try #require(draft.patch(from: base)).customFields == [.init(fieldId: "f", value: nil)])
}

@Test func plainTextAndDocumentRoundTrip() {
    let doc = textDocument("First paragraph\n\n  Second  \n\n")
    #expect(doc.content.count == 2)
    #expect(plainText(doc) == "First paragraph\nSecond")
}
