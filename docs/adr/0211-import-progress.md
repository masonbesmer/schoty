# ADR 0211 — Imports report how far they have come

- Status — Accepted (the operator said "Do server changes if needed" on 2026-12-29 to close the limits ADR 0208 left to the server; how it
  works was chosen while building and is not reviewed by him yet)
- Date — 2026-12-29
- Amends — ADR 0038 (workspace archive import), ADR 0058 (CSV import), ADR 0208 §3.8 (waits)
- Closes — ADR 0208, "Not done because the server lacks it": determinate CSV import progress

## Context

A CSV preview or import (up to 1,000 rows) and a workspace import (an archive of any size) are each one request that answers when it is done; a
1,000-row import takes tens of seconds and an archive minutes. The web could only show a moving band with words. The Laws of UX ask for
determinate progress for uploads and imports (Doherty threshold) and for a visible approach to the goal (goal-gradient effect).

Each import is one database transaction on purpose: all rows or none (ADR 0058), the whole workspace or nothing (ADR 0038). Anything written in that
transaction is invisible until it commits, so progress cannot be read from it, and the realtime stream delivers only committed outbox events.

## Decision

1. **The caller names the import's progress.** `previewCsvImport`, `importCsv` and `importWorkspace` take an optional `Progress-Key` header (the
   Idempotency-Key's alphabet, 1–128 characters; anything else is 400 before the upload is read). Without it nothing changes.
2. **Progress is written beside the import, not in it.** `import_progress` (migration 00206) holds one row per user and key: the kind
   (`csv_preview`, `csv_import`, `workspace_import`), the phase (`reading`, `rows`, `files`, `finishing`), `done` and `total`, the state (`running`,
   `succeeded`, `failed`) and when it changed. The import writes it from a second connection in short transactions of its own: at the start
   (after the caller is authorized, so a refused request records nothing), when a phase changes, at most every 200ms within one, and when it ends.
   A failed progress write stops the reports and never the import. The import's own transaction, its locks, its repeat detection, its rate limit
   (6 CSV previews and imports a minute per workspace) and its answer are unchanged; the answer still carries the whole result.
3. **What is counted.** A CSV preview or import counts the file's rows as it checks or creates them, then `finishing` (parents, the repeat check).
   A workspace import reads the archive first (`reading`, total 0), then counts every record of the archive and then every attachment file in one
   total. `done` never goes down and reaches `total` when the import succeeds. An import that fails, including a CSV import with a failed row (which
   creates nothing) and a cancelled request, ends `failed` with its count where it stopped; nothing of it is kept.
4. **Who reads it.** `GET /workspaces/{workspace}/imports/progress/{key}` for CSV: only a member of that workspace, only their own row in that
   workspace; anyone else, another workspace and an unknown key get 404. The membership is checked without the shared workspace lock other reads
   take, since the import holds the workspace's write lock until it ends. `GET /workspaces/import/progress/{key}` for a workspace import: only an
   instance administrator, only their own. The table is tenant-isolated like every other: a CSV row carries its workspace and row-level security
   hides it from other workspaces; a workspace import's row has no workspace (there is none until it commits) and is read by its user only. Rows are
   counts, never names or contents; they are kept a day (older ones are removed when a new import starts) and go with a purged workspace.
5. **The web measures what it can.** The import request is sent by the API client as before, with a `fetch` that uses XMLHttpRequest
   (`uploadFetch` in `apps/web/src/importProgress.ts`), so credentials, the session-ended check, the problem body and the errors are those of every
   request, and the upload reports its bytes. Once the file is up, the page reads the progress every 400ms. `ProgressBar` shows "Uploading 1.2 MB of
   4.2 MB", then "Importing 120 of 480 issues" ("Checking … rows" for a preview, "Importing … records" and "Storing attachment files: … done" for an
   archive), and words without a value only while the server reads the file and has no total yet.

## Alternatives

- **A realtime event (`import.progress`).** The stream delivers outbox events, which are written in the transaction that makes the change and seen
  after it commits; progress of an uncommitted import would arrive all at once at the end. An ephemeral channel like issue presence lives in one
  server process's memory, while the import and the reader's stream may be on different processes.
- **Progress kept in the server's memory.** Same problem across processes; PostgreSQL is the one shared state (docs/01-architecture.md).
- **Import in the background and poll for the result.** Changes the response shape and the guarantees clients rely on (the answer is the result).
- **A server-issued id returned early.** One request cannot answer twice; a second request to start would split the import from its upload.

## Consequences

- An import with a Progress-Key costs a few small writes a second on another connection.
- A key reused by the same person replaces its earlier progress.
- The CSV import's answer and the workspace import's answer are unchanged; clients that send no key see no difference.
- iOS shows no progress until it catches up (docs/IOS-DEBT.md).
