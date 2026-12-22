# ADR 0181 — Data in and out: list cells, download names, import results and placeholder accounts

- Status — Accepted; amends ADR 0058 (list cells, byte order mark, one-column files), ADR 0031 and 0038 (file names, audit entry, import result and refusals), ADR 0082 (placeholder accounts), ADR 0052 (rate limit) and ADR 0090 (what a run makes and how it ends)
- Date — 2026-12-22

## Context

The QA run of f275947 found that a label with a comma does not survive a CSV round trip, that a semicolon file could be imported as one column, that import refusals show database text, that an import does not say who got access or what it left out, that purging an imported workspace leaves the accounts the import made, that large exports are held in the browser's memory, that one view of a public board counts twice against its limit, and that a refused step or a lost connection leaves a half-made demo project without a link to it.

## Decision

1. **Items of a list cell may be quoted.** In the CSV columns `labels` and `assignees` an item that contains a comma, or starts with a double quote, is written in double quotes with the quotes inside it doubled, as RFC 4180 does for cells. The importer reads such an item whole; a quote anywhere else is text, and an item whose quote does not close is read as before. Refusing commas in label names instead would have made existing labels invalid.
2. **A file with one column whose name holds a semicolon or a tab is refused** (`invalid_csv`), and the web says so before the preview. What the CSV reader refuses is answered in words, with the row as the result numbers it and the file's line.
3. **The web's CSV download starts with a UTF-8 byte order mark**, because Excel otherwise reads the file in the computer's own encoding. The API's bytes stay as they are, so that scripts reading the first header do not break. The importer already accepted the mark.
4. **Workspace downloads are named by the server**, `schoty-<slug>-<UTC time>.zip` or `.ndjson`, and the browser saves them itself instead of the page holding them in memory. A download cannot ask for a password, so `GET /me` gains `recentAuthSeconds`, and the web confirms the password first when it is 0. The audit entry `workspace.exported` records the real format version and `archive`; it is still written before the stream starts, because it says who asked for the data.
5. **Import refusals are sentences for the person importing.** `detail` says whether the archive is from another version (and which side to upgrade), incomplete, not an archive, or damaged or changed, and where. The database's own error goes to the server log only.
6. **The import result names who got access.** `matchedAccounts` lists the existing accounts with their role, and `skippedRows` counts the memberships, grants, assignments and person-field values left out because they belong to a service identity.
7. **Placeholder accounts go with their workspaces.** Migration 00149 adds `users.import_workspaces`: the workspaces a disabled account made by an import stands in for, NULL on every other account. A trigger clears it as soon as somebody activates the account, makes it an administrator or changes its email address: from then on it is a person's. Purging a workspace then deletes, in the same transaction, every marked account that is still disabled, whose workspaces are all gone and that no foreign key of any table refers to (found from the catalog, as in ADR 0082). `workspace.purged` records how many. Accounts made by earlier imports are marked only when they have the importer's reserved address `former-<id>@import.invalid`; one made for a real address cannot be told from an account an administrator disabled, and stays. There is still no general way to delete an account.
8. **The public page and its API call have a limit of 60 a minute each** per client address, instead of one together, so a visitor can open 60 boards a minute rather than 30. The page's answer reveals nothing about a board that is not marked indexable.
9. **Demo data.** The plan uses each title once, puts children under every epic, labels only bugs as bugs, spreads dates over the weeks around today, assigns about a third of the issues to the person seeding, and adds a dashboard over a view of the open issues. A refused label, milestone or other step is logged and skipped as ADR 0090 §4 says. A lost connection or an ended session ends the run at once. However a run ends, the page links to the project when there is one and says how many issues are missing.

## Consequences

- An export made before this ADR that holds a label starting with a double quote imports without that quote. Nothing else about older files changes.
- The contract gains `Me.recentAuthSeconds`, `WorkspaceImport.matchedAccounts` and `skippedRows`, and the row error code `invalid_label`. All are additive; the iOS app needs no change (docs/IOS-DEBT.md).
- Archives are still not signed. Someone who can edit one can add any existing account to the new workspace with any role, so only trusted archives should be imported; INSTALL says so.
- A former service identity's name in an activity entry of another workspace is not a foreign key. Such an account is kept while the workspace that brought it stands, which is what `import_workspaces` is for.
