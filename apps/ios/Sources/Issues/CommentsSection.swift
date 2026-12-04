import SchotyAPI
import SwiftUI

/// Threaded comments with the shared editor as the composer. Root comments are listed;
/// replies load on request. Authors edit or delete their own comments.
struct CommentsSection: View {
    let store: WorkspaceStore
    let issue: Issue
    let composer: EditorController
    @State private var comments: [IssueComment] = []
    @State private var replies: [String: [IssueComment]] = [:]
    @State private var replyTo: IssueComment?
    @State private var editing: IssueComment?
    @State private var deleting: IssueComment?
    /// The issue version comments are written against; updated after a 412 so the next
    /// send goes through once the person has seen the change.
    @State private var version: Int64?
    @State private var busy = false
    @State private var error: String?

    private var me: String { store.api.session.account.userID }

    var body: some View {
        Section(titled: "Comments") {
            if comments.isEmpty { Text("No comments yet.").foregroundStyle(.readableSecondary).accessibilityIdentifier("noComments") }
            ForEach(comments) { comment in
                row(comment)
                if let thread = replies[comment.id] {
                    ForEach(thread) { row($0).padding(.leading, 20) }
                } else {
                    Button("Show replies") { Task { await loadReplies(comment.id) } }
                        .font(.footnote).accessibilityIdentifier("replies-\(comment.id)")
                }
            }
        }
        Section(editing != nil ? "Edit comment" : replyTo != nil ? "Reply" : "Add a comment") {
            if editing != nil || replyTo != nil {
                Button("Cancel \(editing != nil ? "editing" : "reply")") { reset() }.font(.footnote)
            }
            EditorField(controller: composer, label: "Comment")
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityIdentifier("commentError") }
            Button(editing != nil ? "Save comment" : "Send comment", systemImage: "paperplane") { send() }
                .disabled(busy).accessibilityIdentifier("sendComment")
        }
        .task(id: store.revision) { await load() }
        .confirmationDialog("Delete this comment?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible) {
            Button("Delete comment", role: .destructive) { if let deleting { delete(deleting) } }
        } message: { Text("Replies stay in the thread.") }
    }

    @ViewBuilder private func row(_ comment: IssueComment) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if comment.deletedAt != nil {
                Text("Deleted comment").italic().foregroundStyle(.readableSecondary)
            } else if let body = comment.body {
                Text(RichText.attributed(body)).textSelection(.enabled)
            }
            HStack {
                Text(comment.authorId == me ? "You" : comment.authorName ?? "Member")
                Text(comment.createdAt, format: .dateTime.day().month().hour().minute())
                if comment.updatedAt > comment.createdAt && comment.deletedAt == nil { Text("edited") }
            }
            .font(.caption).foregroundStyle(.readableSecondary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("comment-\(comment.id)")
        .swipeActions {
            if comment.deletedAt == nil {
                if comment.parentId == nil { Button("Reply") { reset(); replyTo = comment } }
                if comment.authorId == me {
                    Button("Edit") { beginEdit(comment) }.tint(.blue)
                    Button("Delete", role: .destructive) { deleting = comment }
                }
            }
        }
        .contextMenu {
            if comment.deletedAt == nil {
                if comment.parentId == nil { Button("Reply", systemImage: "arrowshape.turn.up.left") { reset(); replyTo = comment } }
                if comment.authorId == me {
                    Button("Edit", systemImage: "pencil") { beginEdit(comment) }
                    Button("Delete", systemImage: "trash", role: .destructive) { deleting = comment }
                }
            }
        }
    }

    private func load() async {
        do {
            comments = try await store.api.comments(issue.id)
            for id in replies.keys { replies[id] = try await store.api.comments(issue.id, parent: id) }
        } catch { if !Task.isCancelled { self.error = describe(error) } }
    }

    private func loadReplies(_ id: String) async {
        do { replies[id] = try await store.api.comments(issue.id, parent: id) }
        catch { self.error = describe(error) }
    }

    private func beginEdit(_ comment: IssueComment) {
        guard let body = comment.body else { return }
        reset()
        editing = comment
        Task {
            do { try await composer.setDocument(try RichText.data(body)) }
            catch { self.error = "This comment cannot be edited here." ; editing = nil }
        }
    }

    private func reset() {
        editing = nil
        replyTo = nil
        error = nil
    }

    private func send() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let body = try RichText.doc(try await composer.document())
                guard !RichText.isEmpty(body) else { error = "Write a comment first."; return }
                if let editing {
                    _ = try await store.api.edit(editing, on: issue.id, body: body)
                } else {
                    _ = try await store.api.comment(on: issue, version: version ?? issue.version, parent: replyTo?.id, body: body)
                }
                if let parent = replyTo?.id ?? editing?.parentId { await loadReplies(parent) }
                try await composer.setDocument(try RichText.data(RichText.empty))
                reset()
                await load()
            } catch let problem as APIProblem where problem.status == 412 {
                if editing != nil {
                    error = "Someone else changed this comment. Your text is still here; cancel to see the latest version."
                } else {
                    version = problem.currentVersion
                    store.changed()
                    error = "This issue changed while you were writing. Review it, then send again."
                }
            } catch { self.error = describe(error) }
        }
    }

    private func delete(_ comment: IssueComment) {
        Task {
            do {
                try await store.api.delete(comment, on: issue.id)
                if let parent = comment.parentId { await loadReplies(parent) }
                await load()
            } catch { self.error = describe(error) }
        }
    }
}
