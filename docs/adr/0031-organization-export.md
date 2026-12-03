# ADR 0031 — Organization export foundation

- Status — Accepted
- Date — 2026-12-01

## Context

docs/09 asks for a machine-readable, versioned organization export with an attachments manifest and documented unsupported features, without credentials. docs/03 requires exports to respect authorization and not leak other organizations' data. docs/03 also says organization owners and admins can access all of the organization's projects, so they are the ones who export. Import is later (v0.2).

## Decision

`GET /api/v1/orgs/{org}/export` streams newline-delimited JSON (`application/x-ndjson`).

- **Framing.** Line 1 is `{"kind":"header","format":"schoty-org-export","version":1,"schemaVersion":…,"appVersion":…,"organizationId":…,"exportedAt":…,"excluded":[…]}`. Each record is `{"kind":"row","table":…,"row":{…}}`, where `row` is the table row as `to_jsonb` produces it (database column names). The last line is `{"kind":"footer","rows":{table: count}}`. A stream without a footer is incomplete: headers are sent before the data is read, so a failure mid-stream can only close the connection.
- **Tables.** An explicit allowlist, parents before children, so a future importer can load in order. New tables are not exported until added, so a table holding secrets cannot leak by default. `members` carries id, display name, email, and status of organization members only.
- **Left out** (listed in the header): user credentials, sessions, and factors; attachment bytes (the `issue_attachments` rows with state `ready` are the manifest, with SHA-256 and size); personal saved views and their board data; open invitations (secret hashes); the audit log; outbox delivery state; derived mentions; and idempotency receipts.
- **Consistency and authorization.** Authorization and the `organization.exported` audit record are committed first. The rows are read from one `REPEATABLE READ READ ONLY` transaction scoped to the organization with row-level security, and access is checked again inside that snapshot. Requires an organization owner or admin with recent authentication; non-members get 404, other members 403.
- **Size.** The server streams; nothing is buffered beyond 64 KiB. The web client downloads the response as a blob, which bounds practical web exports by browser memory. Very large organizations can use the API directly.

Markdown export of descriptions and comments is not part of this foundation. Rich text is exported as the canonical editor JSON.

## Consequences

- Column names are part of the format. Renaming or dropping an exported column needs an `ExportVersion` bump and a note here.
- An instance administrator who is not an organization member cannot export it (docs/03: instance admins do not get content access). Full-instance copies are backups (ADR 0029).
