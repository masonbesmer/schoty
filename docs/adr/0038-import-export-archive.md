# ADR 0038 — Organization archive export and import

- Status — Accepted; Markdown metadata amended by ADR 0099: milestone, parent and relations; row order amended by ADR 0116: parents first on export, any order on import; import amended by ADR 0123: new ids keep the archive's id order and a service identity's disabled placeholder is reused; ADR 0181 adds file names, the import result and worded refusals
- Date — 2026-12-03

## Context

ADR 0031 created the NDJSON organization export and left import to v0.2. docs/09 asks for a machine-readable, versioned organization dataset with attachments and documented unsupported features, no credentials, and later import adapters. V2-8 adds a full round trip and a per-issue Markdown export.

## Decision

- **Export format 2.** The NDJSON export (ADR 0031) becomes version 2: it adds `issue_templates`, `recurrence_rules`, and `recurrence_occurrences`, and a `people` table listing users referenced by exported rows who are not current members (ID and display name only, no email), so authorship survives.
- **Archive.** `GET /orgs/{org}/export?format=archive` streams a ZIP: `export.ndjson` (deflated) followed by `attachments/<attachment-id>` for every ready attachment (stored, checked against the manifest's size and SHA-256 while copying). ZIP is used because its entries can be written without knowing their size first. Same authorization as ADR 0031 (owner or admin with recent sign-in, audited).
- **Import.** `POST /orgs/import?slug=…&name=…` with the archive as the request body (`application/zip`; the route is exempt from the 1 MiB JSON body limit) creates a new organization. Instance administrators only, with recent sign-in, like creating an organization; anyone else is refused before the upload is read. The upload goes to a temporary file (bounded by `SCHOTY_IMPORT_MAX_BYTES`, default 2 GiB, which also bounds the decompressed size of `export.ndjson`) and is validated before anything is written:
  - Entries must be exactly `export.ndjson` and `attachments/<uuid>` for attachments the export lists; anything else (directories, links, other names, duplicates) rejects the archive. Every read is bounded by the size the manifest states, so a lying ZIP header cannot exhaust disk or memory.
  - The header must name format `schoty-org-export` version 2 and the server's current schema version; otherwise the archive is refused (export again from the matching version).
  - **New identities.** Every exported row ID, and the organization ID, is replaced by a new UUID; every occurrence of an old ID anywhere in a row (foreign keys, rich-text mentions and issue references, workflow and field definitions) is rewritten. UUIDs that are not exported row IDs (such as built-in workflow transition IDs) stay. Because composite foreign keys include the new organization ID, a row that still pointed at data outside the archive fails and rolls the import back; nothing can attach to another organization.
  - **People.** Every account a row names through a foreign key to `users` must be one the archive lists as a member or former member; otherwise the archive is refused, so a crafted archive cannot add arbitrary existing accounts. Members are matched to existing accounts by normalized email and keep their role. Members without an account and `people` entries become disabled accounts with no credentials (former people get a placeholder `@import.invalid` address); they keep authorship and can be invited and reset later. The importing administrator becomes an owner.
  - **Left out on import.** Global issue types (the target instance has its own), Git repositories, project repository mappings, and Git links (their connections hold credentials and are not exported; reconnect GitHub afterwards). Recurrence rules arrive paused, so nothing runs until someone resumes them.
  - All rows load in one transaction scoped to the new organization with row-level security. Attachment files are written under their new IDs before the transaction commits and removed if it fails. Quota and per-file limits apply. The result reports row counts, matched members, and created accounts.
- **Markdown.** `GET /orgs/{org}/issues/{issue}/markdown` returns the issue's key, title, metadata (with milestone and parent, ADR 0099), relations to issues the reader can read, description, and comments as CommonMark (lossy where documented in `richtext.Markdown`). Documents pass through the same reference redaction as every other read, so references to issues or people the reader cannot see are not shown.

## Consequences

- Export version 2 readers must accept the added tables; ADR 0031's "column names are part of the format" still applies.
- Import grants existing accounts that were members of the source organization access to the new one. Administrators should review members after an import.
- A CLI importer and adapters for other tools (CSV, Jira, Linear) are not part of v0.2.
