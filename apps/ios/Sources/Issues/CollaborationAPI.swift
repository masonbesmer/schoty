import SchotyAPI
import CryptoKit
import Foundation
import OpenAPIRuntime

typealias IssueComment = Components.Schemas.IssueComment
typealias IssueAttachment = Components.Schemas.IssueAttachment
typealias RichTextDoc = Components.Schemas.RichTextDoc

extension IssueComment: @retroactive Identifiable {}
extension IssueAttachment: @retroactive Identifiable {}

/// Comments, attachments and mention lookup. Every call goes through the account's
/// session; the editor web view never sees these requests or their credentials.
extension IssueAPI {
    private static func tag(_ version: Int64) -> String { "\"\(version)\"" }

    func comments(_ issue: String, parent: String? = nil) async throws -> [IssueComment] {
        var items: [IssueComment] = []
        var cursor: String?
        repeat {
            switch try await session.run({
                try await $0.listIssueComments(path: .init(workspace: workspace, issue: issue), query: .init(cursor: cursor, limit: 100, parentId: parent))
            }) {
            case .ok(let r): let page = try r.body.json; items += page.items; cursor = page.nextCursor
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        } while cursor != nil
        return items
    }

    /// Comments are checked against the issue version the writer last saw.
    func comment(on issue: Issue, version: Int64, parent: String?, body: RichTextDoc) async throws -> IssueComment {
        switch try await session.run({
            try await $0.createIssueComment(path: .init(workspace: workspace, issue: issue.id),
                                            headers: .init(ifMatch: Self.tag(version), idempotencyKey: UUID().uuidString),
                                            body: .json(.init(parentId: parent, body: body)))
        }) {
        case .created(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func edit(_ comment: IssueComment, on issue: String, body: RichTextDoc) async throws -> IssueComment {
        switch try await session.run({
            try await $0.updateIssueComment(path: .init(workspace: workspace, issue: issue, comment: comment.id),
                                            headers: .init(ifMatch: Self.tag(comment.version)), body: .json(.init(body: body)))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func delete(_ comment: IssueComment, on issue: String) async throws {
        switch try await session.run({
            try await $0.deleteIssueComment(path: .init(workspace: workspace, issue: issue, comment: comment.id), headers: .init(ifMatch: Self.tag(comment.version)))
        }) {
        case .noContent: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func attachments(_ issue: String) async throws -> [IssueAttachment] {
        var items: [IssueAttachment] = []
        var cursor: String?
        repeat {
            switch try await session.run({
                try await $0.listIssueAttachments(path: .init(workspace: workspace, issue: issue), query: .init(cursor: cursor, limit: 100))
            }) {
            case .ok(let r): let page = try r.body.json; items += page.items; cursor = page.nextCursor
            case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
            }
        } while cursor != nil
        return items
    }

    /// Reserve, upload and complete one file. The server verifies size and SHA-256.
    func attach(_ data: Data, name: String, to issue: Issue, version: Int64) async throws -> IssueAttachment {
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let input = Components.Schemas.AttachmentInitiate(name: name, byteSize: Int64(data.count), sha256: digest)
        let reserved: IssueAttachment
        switch try await session.run({
            try await $0.initiateIssueAttachment(path: .init(workspace: workspace, issue: issue.id),
                                                 headers: .init(ifMatch: Self.tag(version), idempotencyKey: UUID().uuidString), body: .json(input))
        }) {
        case .created(let r): reserved = try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
        let staged: IssueAttachment
        switch try await session.run({
            try await $0.uploadIssueAttachment(path: .init(workspace: workspace, issue: issue.id, attachment: reserved.id),
                                               headers: .init(ifMatch: Self.tag(reserved.version)), body: .binary(HTTPBody(data)))
        }) {
        case .ok(let r): staged = try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
        switch try await session.run({
            try await $0.completeIssueAttachment(path: .init(workspace: workspace, issue: issue.id, attachment: staged.id),
                                                 headers: .init(ifMatch: Self.tag(staged.version), idempotencyKey: UUID().uuidString))
        }) {
        case .ok(let r): return try r.body.json
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func delete(_ attachment: IssueAttachment, on issue: String) async throws {
        switch try await session.run({
            try await $0.deleteIssueAttachment(path: .init(workspace: workspace, issue: issue, attachment: attachment.id),
                                               headers: .init(ifMatch: Self.tag(attachment.version)))
        }) {
        case .noContent: return
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    static let maxDownloadBytes = 26 * 1024 * 1024

    /// Bytes and media type. `inline` asks for a verified raster image; anything else
    /// arrives as an octet-stream download.
    func download(_ attachment: String, on issue: String, inline: Bool) async throws -> (Data, String) {
        switch try await session.run({
            try await $0.downloadIssueAttachment(path: .init(workspace: workspace, issue: issue, attachment: attachment), query: .init(inline: inline))
        }) {
        case .ok(let r):
            switch r.body {
            case .png(let body): return (try await Data(collecting: body, upTo: Self.maxDownloadBytes), "image/png")
            case .jpeg(let body): return (try await Data(collecting: body, upTo: Self.maxDownloadBytes), "image/jpeg")
            case .imageGif(let body): return (try await Data(collecting: body, upTo: Self.maxDownloadBytes), "image/gif")
            case .binary(let body): return (try await Data(collecting: body, upTo: Self.maxDownloadBytes), "application/octet-stream")
            }
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }

    func search(_ text: String, kind: Components.Schemas.SearchResultKind) async throws -> [SearchResult] {
        switch try await session.run({ try await $0.searchWorkspace(path: .init(workspace: workspace), query: .init(q: text, kind: kind, limit: 20)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }
}

enum IssueReference: Hashable {
    case issue(id: String, key: String, title: String?, status: String?)
    case unavailable
}

/// Converts between the generated document type and the editor's JSON. Both sides use
/// the same canonical JSON, so this is a lossless decode/encode.
enum RichText {
    static func data(_ doc: RichTextDoc) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(doc)
    }

    static func doc(_ data: Data) throws -> RichTextDoc { try JSONDecoder().decode(RichTextDoc.self, from: data) }

    static func isEmpty(_ doc: RichTextDoc) -> Bool {
        doc.content.allSatisfy { $0._type == "paragraph" && ($0.content ?? []).isEmpty }
    }

    static let empty = RichTextDoc(_type: .doc, schemaVersion: 1, content: [.init(_type: "paragraph")])

    /// The issue references of a document in order, once each (ADR 0060). The server adds title
    /// and status to readable ones and replaces every other one with the text "Unavailable reference".
    static func references(_ doc: RichTextDoc) -> [IssueReference] {
        var found: [IssueReference] = []
        func walk(_ node: Components.Schemas.RichTextNode) {
            var item: IssueReference?
            if node._type == "issueRef", let id = string(node, "id") {
                item = .issue(id: id, key: string(node, "key") ?? "Issue", title: string(node, "title"), status: string(node, "statusName"))
            } else if node._type == "text", node.text == unavailableReference {
                item = .unavailable
            }
            if let item, !found.contains(item) { found.append(item) }
            node.content?.forEach(walk)
        }
        doc.content.forEach(walk)
        return found
    }

    static let unavailableReference = "Unavailable reference"

    /// Read-only native rendering of a stored document (comments). Text is always text;
    /// links keep only the hrefs the editor allows.
    static func attributed(_ doc: RichTextDoc) -> AttributedString {
        var out = AttributedString()
        for (index, block) in doc.content.enumerated() {
            if index > 0 { out += AttributedString("\n") }
            out += render(block, prefix: "")
        }
        return out
    }

    private static func string(_ node: Components.Schemas.RichTextNode, _ key: String) -> String? {
        node.attrs?.additionalProperties.value[key] as? String
    }

    private static func render(_ node: Components.Schemas.RichTextNode, prefix: String) -> AttributedString {
        let children = node.content ?? []
        func joined(_ nodes: [Components.Schemas.RichTextNode], separator: String, prefix: String = "") -> AttributedString {
            var out = AttributedString()
            for (i, child) in nodes.enumerated() {
                if i > 0 { out += AttributedString(separator) }
                out += render(child, prefix: prefix)
            }
            return out
        }
        switch node._type {
        case "text":
            var text = AttributedString(node.text ?? "")
            var intent: InlinePresentationIntent = []
            for mark in node.marks ?? [] {
                switch mark._type {
                case "bold": intent.insert(.stronglyEmphasized)
                case "italic": intent.insert(.emphasized)
                case "strike": intent.insert(.strikethrough)
                case "code": intent.insert(.code)
                case "link":
                    if let href = mark.attrs?.additionalProperties.value["href"] as? String, let url = EditorBridge.safeExternalURL(href) { text.link = url }
                default: break
                }
            }
            if !intent.isEmpty { text.inlinePresentationIntent = intent }
            return text
        case "hardBreak": return AttributedString("\n" + prefix)
        case "mention":
            var text = AttributedString("@" + (string(node, "label") ?? "someone"))
            text.inlinePresentationIntent = .stronglyEmphasized
            return text
        case "issueRef":
            var text = AttributedString(string(node, "key") ?? "issue")
            text.inlinePresentationIntent = .code
            let details = [string(node, "title"), string(node, "statusName").map { "(\($0))" }].compactMap { $0 }
            return details.isEmpty ? text : text + AttributedString(" " + details.joined(separator: " "))
        case "image": return AttributedString("[Image: \(string(node, "alt") ?? "attachment")]")
        case "heading":
            var text = joined(children, separator: "")
            text.inlinePresentationIntent = .stronglyEmphasized
            return text
        case "bulletList": return joined(children, separator: "\n", prefix: prefix + "• ")
        case "orderedList":
            let start = (node.attrs?.additionalProperties.value["start"] as? Int) ?? 1
            var out = AttributedString()
            for (i, child) in children.enumerated() {
                if i > 0 { out += AttributedString("\n") }
                out += render(child, prefix: prefix + "\(start + i). ")
            }
            return out
        case "taskList": return joined(children, separator: "\n", prefix: prefix)
        case "listItem": return AttributedString(prefix) + joined(children, separator: "\n", prefix: "  ")
        case "taskItem":
            let box = (node.attrs?.additionalProperties.value["checked"] as? Bool) == true ? "☑ " : "☐ "
            return AttributedString(prefix + box) + joined(children, separator: "\n", prefix: "  ")
        case "blockquote": return AttributedString("│ ") + joined(children, separator: "\n│ ")
        case "codeBlock":
            var text = joined(children, separator: "")
            text.inlinePresentationIntent = .code
            return text
        case "horizontalRule": return AttributedString("———")
        case "table": return joined(children, separator: "\n")
        case "tableRow": return joined(children, separator: " | ")
        default: return joined(children, separator: node._type == "paragraph" || node._type.hasPrefix("table") ? "" : "\n")
        }
    }
}
