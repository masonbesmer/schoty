import SchotyAPI
import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

/// Issue attachments: native photo and file pickers, verified upload, preview through
/// Quick Look, and inserting a ready image into the description by reference.
struct AttachmentsSection: View {
    let store: WorkspaceStore
    let issue: Issue
    /// Inserts an image reference into the description editor.
    let insert: (IssueAttachment) -> Void
    @State private var items: [IssueAttachment] = []
    @State private var photo: PhotosPickerItem?
    @State private var importing = false
    @State private var uploading: String?
    @State private var preview: URL?
    @State private var opening: Task<Void, Never>?
    @State private var deleting: IssueAttachment?
    @State private var error: String?

    var body: some View {
        Section(titled: "Attachments") {
            if items.isEmpty && uploading == nil { Text("No attachments.").foregroundStyle(.readableSecondary) }
            ForEach(items) { item in
                HStack {
                    Button { open(item) } label: {
                        VStack(alignment: .leading) {
                            Text(item.name)
                            Text(ByteCountFormatter.string(fromByteCount: item.byteSize, countStyle: .file)).font(.caption).foregroundStyle(.readableSecondary)
                        }
                    }
                    .accessibilityIdentifier("attachment-\(item.name)")
                    Spacer()
                    if Self.isRaster(item) {
                        Button("Insert in description", systemImage: "photo.badge.plus") { insert(item) }
                            .labelStyle(.iconOnly).buttonStyle(.borderless)
                            .accessibilityIdentifier("insert-\(item.name)")
                    }
                }
                .swipeActions { Button("Delete", role: .destructive) { deleting = item } }
                .contextMenu { Button("Delete", systemImage: "trash", role: .destructive) { deleting = item } }
            }
            if let uploading { ProgressView("Uploading \(uploading)…") }
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityIdentifier("attachmentError") }
            PhotosPicker("Add photo", selection: $photo, matching: .images).accessibilityIdentifier("addPhoto")
            Button("Add file", systemImage: "paperclip") { importing = true }.accessibilityIdentifier("addFile")
        }
        .disabled(uploading != nil)
        .task(id: store.revision) { await load() }
        .onChange(of: photo) { if let photo { upload(photo) } }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item]) { result in
            switch result {
            case .success(let url): upload(file: url)
            case .failure(let failure): error = failure.localizedDescription
            }
        }
        .quickLookPreview($preview)
        .onChange(of: preview) { old, _ in if let old { AttachmentPreviews.remove(old) } }
        .onDisappear {
            opening?.cancel()
            if let preview { AttachmentPreviews.remove(preview) }
        }
        .confirmationDialog("Delete \(deleting?.name ?? "attachment")?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible) {
            Button("Delete attachment", role: .destructive) { if let deleting { delete(deleting) } }
        } message: { Text("Images that use it in descriptions or comments will no longer show.") }
    }

    static func isRaster(_ item: IssueAttachment) -> Bool {
        item.state == .ready && AttachmentSchemeHandler.rasterTypes.contains(item.mediaType ?? "")
    }

    private func load() async {
        do { items = try await store.api.attachments(issue.id).filter { $0.state == .ready } }
        catch { if !Task.isCancelled { self.error = describe(error) } }
    }

    /// Photos are re-encoded as JPEG so they can render inline (the server shows only
    /// verified PNG, JPEG and GIF).
    private func upload(_ item: PhotosPickerItem) {
        photo = nil
        Task {
            guard let data = try? await item.loadTransferable(type: Data.self),
                  let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.85) else {
                error = "That photo could not be read."
                return
            }
            await send(jpeg, name: "Photo \(Date.now.formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false))).jpg"
                .replacingOccurrences(of: ":", with: "-"))
        }
    }

    private func upload(file url: URL) {
        Task {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            guard size > 0, size <= IssueAPI.maxDownloadBytes, let data = try? Data(contentsOf: url) else {
                error = size > IssueAPI.maxDownloadBytes ? "That file is larger than the upload limit." : "That file could not be read."
                return
            }
            await send(data, name: url.lastPathComponent)
        }
    }

    private func send(_ data: Data, name: String) async {
        uploading = name
        defer { uploading = nil }
        do {
            _ = try await store.api.attach(data, name: String(name.prefix(255)), to: issue, version: issue.version)
            error = nil
            await load()
        } catch let problem as APIProblem where problem.status == 412 {
            store.changed()
            error = "This issue changed. Review it, then add the file again."
        } catch let problem as APIProblem where problem.status == 413 || problem.code == "quota_exceeded" {
            error = problem.detail ?? "The file is too large or the storage quota is full."
        } catch { self.error = describe(error) }
    }

    private func open(_ item: IssueAttachment) {
        opening?.cancel()
        opening = Task {
            do {
                let (data, _) = try await store.api.download(item.id, on: issue.id, inline: false)
                // Gone or signed out meanwhile: write nothing that would outlive the cleanup.
                guard !Task.isCancelled else { return }
                preview = try AttachmentPreviews.write(data, name: item.name)
            } catch { if !Task.isCancelled { self.error = describe(error) } }
        }
    }

    private func delete(_ item: IssueAttachment) {
        Task {
            do { try await store.api.delete(item, on: issue.id); await load() }
            catch { self.error = describe(error) }
        }
    }
}

/// Decrypted attachment previews, each in its own folder under one app-level folder that
/// is removed at launch, on sign-out, forget and session end (V9 CL-2).
enum AttachmentPreviews {
    static let root = FileManager.default.temporaryDirectory.appending(path: "AttachmentPreviews", directoryHint: .isDirectory)

    static func write(_ data: Data, name: String) throws -> URL {
        let folder = root.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let base = (name as NSString).lastPathComponent
        let file = folder.appending(path: ["", ".", ".."].contains(base) ? "attachment" : base)
        try data.write(to: file, options: [.atomic, .completeFileProtection])
        return file
    }

    /// Removes one preview written by `write`.
    static func remove(_ file: URL) { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }

    static func removeAll() { try? FileManager.default.removeItem(at: root) }

    /// Earlier versions wrote each preview to `tmp/<UUID>/`; removes only such folders.
    static func removeLegacy() {
        let tmp = FileManager.default.temporaryDirectory
        for url in (try? FileManager.default.contentsOfDirectory(at: tmp, includingPropertiesForKeys: nil)) ?? []
        where UUID(uuidString: url.lastPathComponent) != nil {
            try? FileManager.default.removeItem(at: url)
        }
    }
}
