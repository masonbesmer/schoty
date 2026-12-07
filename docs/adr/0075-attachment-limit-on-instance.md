# ADR 0075 — The attachment size limit and uploader for clients

- Status — Accepted
- Date — 2026-12-07

## Context

v1.2 task V12-8 (docs/26-v1.2.md) adds attachment upload to the web issue view. The gate says "the size limit is enforced in the UI and by the server": the UI must show the limit and refuse a larger file before uploading it.

The limit is `SCHOTY_ATTACHMENT_MAX_BYTES` (default 25 MiB, at most 250 MiB). The server enforces it on `initiate` (422 `invalid_file_size`). The only place a client could read it was `GET /orgs/{org}/usage` (`attachmentMaxFileBytes`), and that is for organization owners and admins only. A member who uploads could not learn the limit until `initiate` refused the file. By then the client has already read the whole file to compute its SHA-256, which `initiate` requires.

The task also offers Delete only to permitted users. The server lets a person who may change the issue delete their own file, and a project manager delete any file; neither works in an archived project. `IssueAttachment` did not say who uploaded it, so a client could not tell a contributor which files are theirs.

## Decision

- **`Instance.attachmentMaxBytes`** (optional int64), on `GET /instance`. It is the per-file limit the server enforces. It is absent when attachment storage is not configured.
- The value lives on the instance facts because it is instance-wide, like `publicBoardsEnabled` and `pushEnabled`. `GET /instance` needs no sign-in, so anyone can read the limit and see whether attachment storage is configured. Neither is secret: a member learns the limit from the first refused upload, and the deployment guide documents the default. The organization quota and its usage stay on the admin-only `/usage`.
- `initiate` still enforces the limit. The client check only saves the hashing and the round trip.
- **`IssueAttachment.uploaderId`** (optional uuid, read-only). It is who reserved the file, the same person the activity history already shows as the actor of `attachment.created`. Clients offer Delete when the caller may change the issue and either uploaded the file or manages the project. The server rule is unchanged.
- Both fields are optional, so older clients (iOS 1.1, the 1.1 web app) ignore them. A newer client treats an absent limit as unknown and leaves the check to the server.

## Consequences

- OpenAPI, the Go server and the Go, TypeScript and Swift clients are regenerated. Integration tests read the limit as a member and check the uploader.
- The web issue view shows the limit next to "Attach files" and refuses a larger file before hashing it.
- iOS does not upload attachments yet; it can use the same fields when it does.
