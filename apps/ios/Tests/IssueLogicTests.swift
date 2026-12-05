import SchotyAPI
import Foundation
import Testing
@testable import Schoty

private func issue(_ id: String, title: String = "Title", due: String? = nil) -> Schoty.Issue {
    Schoty.Issue(id: id, projectId: "p", key: "K-\(id)", number: 1, title: title, _type: "task", status: "todo", priority: .none,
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

@Test func draftSendsEditedDescription() throws {
    let base = issue("1")
    var draft = IssueDraft(base)
    #expect(draft.patch(from: base) == nil)
    let doc = try RichText.doc(Data(#"{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"Hi"}]}]}"#.utf8))
    draft.description = doc
    #expect(try #require(draft.patch(from: base)).description == doc)
}

@Test func richTextLosslessDecodeAndNativeRendering() throws {
    let raw = #"{"content":[{"attrs":{"level":2},"content":[{"text":"Plan","type":"text"}],"type":"heading"},{"content":[{"attrs":{"id":"4d452064-1bfe-474a-b285-1ebe1b2e134f","label":"Sam"},"type":"mention"},{"text":" see ","type":"text"},{"attrs":{"id":"0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11","key":"ENG-12"},"type":"issueRef"},{"marks":[{"attrs":{"href":"javascript:alert(1)"},"type":"link"}],"text":" bad","type":"text"},{"marks":[{"attrs":{"href":"https://example.test/a"},"type":"link"}],"text":" good","type":"text"}],"type":"paragraph"},{"content":[{"attrs":{"checked":true},"content":[{"content":[{"text":"Done","type":"text"}],"type":"paragraph"}],"type":"taskItem"}],"type":"taskList"}],"schemaVersion":1,"type":"doc"}"#
    let doc = try RichText.doc(Data(raw.utf8))
    #expect(String(decoding: try RichText.data(doc), as: UTF8.self) == raw, "decode/encode must be lossless")
    let text = RichText.attributed(doc)
    #expect(String(text.characters) == "Plan\n@Sam see ENG-12 bad good\n☑ Done")
    let links = text.runs.compactMap(\.link)
    #expect(links == [URL(string: "https://example.test/a")!], "only safe links become links")
    #expect(RichText.isEmpty(RichText.empty))
    #expect(!RichText.isEmpty(doc))
}

@Test func attachmentPreviewsLiveUnderOneFolderThatIsCleared() throws {
    let file = try AttachmentPreviews.write(Data("secret".utf8), name: "../note.txt")
    #expect(file.lastPathComponent == "note.txt")
    #expect(file.deletingLastPathComponent().deletingLastPathComponent().standardizedFileURL == AttachmentPreviews.root.standardizedFileURL)
    let other = try AttachmentPreviews.write(Data("x".utf8), name: "..")
    #expect(other.lastPathComponent == "attachment")
    AttachmentPreviews.remove(other)
    #expect(!FileManager.default.fileExists(atPath: other.deletingLastPathComponent().path))
    AttachmentPreviews.removeAll()
    #expect(!FileManager.default.fileExists(atPath: AttachmentPreviews.root.path))
}

@Test func legacyAttachmentPreviewFoldersAreRemovedOnlyByUUIDName() throws {
    let tmp = FileManager.default.temporaryDirectory
    let legacy = tmp.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    let kept = tmp.appending(path: "not-a-preview-\(UUID().uuidString)", directoryHint: .isDirectory)
    for folder in [legacy, kept] { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
    defer { try? FileManager.default.removeItem(at: kept) }
    AttachmentPreviews.removeLegacy()
    #expect(!FileManager.default.fileExists(atPath: legacy.path))
    #expect(FileManager.default.fileExists(atPath: kept.path))
}
