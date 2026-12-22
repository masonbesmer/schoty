# ADR 0074 — Card fields per view and the blocked flag

- Status — Accepted
- Date — 2026-12-07
- Amended by — ADR 0176 (`milestone` and `children` card fields)

## Context

v1.2 task V12-4 (docs/26-v1.2.md) makes board cards and list rows show the type icon, assignee avatars, labels and a blocker indicator, each switchable per view (docs/06 "Board": "according to configuration"). Two things were missing from the contract:

- `Issue` said nothing about blockers. Fetching each card's relations would cost one request per card.
- `ViewDisplay` had list `columns` but nothing for cards. Adding values to the `columns` enum would break clients that decode it strictly: the iOS 1.1 app decodes `ViewDisplay` with generated Swift enums and would fail on an unknown value.

ADR 0073 said v1.2 needs no API change for its core items; this task is the exception.

## Decision

- **`Issue.blocked`** (optional boolean, read-only). It is true when a live issue the caller can read, in a status whose category is not done or canceled, blocks the issue through a `blocks` relation. It is omitted otherwise.
  - The server computes it for every issue response in one batched query per page (`ListOpenIssueBlockers`), then keeps only blockers in projects the caller can read. A card never reveals an issue the reader could not open.
  - The transition warning ("open blockers") still counts every blocker, as before. A reader may therefore see that warning on an issue whose card shows no blocker.
- **`ViewDisplay.cardFields`** (optional array of `type`, `status`, `priority`, `assignees`, `labels`, `dates`, `blocked`).
  - It lists what board cards show besides the key and title. Absent means all, so existing views keep their full cards. Empty means none.
  - `blocked` also switches the blocker mark beside the title in list rows; lists otherwise follow `columns`.
  - The server refuses unknown or repeated values (422 `invalid_saved_view`).
  - The enum cannot grow: generated Swift enums decode strictly, so a new value would break iOS clients that decode the view. A new card field needs a new property, as with `columns`.
  - The web client writes `cardFields` only when the view already stores it or the user changes it, so views without it keep showing every field.
  - The project list is not a saved view, so its blocker mark lives in the URL (`blocked=hide`), like its columns.
- Both fields are optional, so older clients (iOS 1.1, the 1.1 web app) ignore them.

## Consequences

- OpenAPI, the Go server, and the Go, TypeScript and Swift clients are regenerated. Integration tests cover the readable-blocker rule and the stored card fields.
- Each issue response costs one more indexed query (`issue_relations_live_to`). If blockers exist, it also costs one access check per distinct blocker project, per load: a bulk edit of issues blocked from another project repeats that check per issue. Paths that discard the result (bulk, CSV import, automation) pay it too; a shared cache is left for when it shows up in profiles.
- iOS does not show the blocked flag or card fields yet (iOS parity is a later release, docs/26).
