# ADR 0018 — Issue collaboration and attachments

Status: accepted (2026-11-30); amended by ADR 0173: deleting a comment also blanks its stored revisions, and exports carry none

## Threads, documents, and activity

Migration 00012 adds issue comments, comment revisions, mention indexes, activity, attachment metadata, and collaboration retry receipts. Readers can page through root comments or the replies to a particular comment. The comment grant allows guest participation. An author can edit or delete their own comment, and project managers can moderate by deletion. Edits and deletions use comment ETags. Deleted comments preserve the thread position and replies, with body and author removed from the response.

The server validates the editor's version 1 document, including formatting, checklists, tables, links, images, mentions, and issue references. It bounds document size, nesting, and reference count. Unknown nodes and active markup are rejected on new writes. The editor's read-only placeholders still preserve unsupported content in its own round-trip path. Links use HTTP(S) or mailto. Images use HTTPS or a verified raster attachment on the same issue. The server never fetches external content. Mentions and issue keys come from current server data. Reads recheck references and redact ones the recipient can no longer access.

Issue and collaboration writes append activity with actor, action, timestamp, and version in the same transaction as audit and outbox writes. The issue activity feed contains metadata without document bodies, historical private references, or unrelated audit details. Activity starts with this schema revision. Attachment staging and canceled uploads stay out of the public issue activity feed.

## Attachment lifecycle and quota

A reservation records the declared size and SHA-256 and charges the organization quota inside its write lock. The client uploads a bounded binary stream with the attachment ETag. Schoty verifies byte count and digest, then rechecks issue access, workflow, and attachment version before staging the file. A separate versioned completion makes it visible. Initiation and completion support idempotency keys. Moving an issue preserves its attachments and changes authorization to the issue's current project.

Files live in a private directory under opaque organization and attachment UUIDs. Display names never form paths. Publication synchronizes file data and directory metadata. Compose persists attachments in a named volume. A durable River job cleans expired pending uploads and physically removes deleted objects before releasing quota. Files are opened only after rechecking issue access. Downloads send private cache controls, content sniffing protection, and a sandbox policy. Only verified PNG, JPEG, and GIF files with bounded dimensions can render inline. Other bytes are served with attachment disposition and an octet-stream content type.

Defaults are 25 MiB per file, 2 GiB per organization, and a 30-minute reservation lifetime. Operators can configure the byte limits. The local driver is the MVP backend. Deployment backups must include both PostgreSQL metadata and the attachment volume. The issue collaboration UI and the live web/iOS editing journey follow in P3-2 and P4-3.
