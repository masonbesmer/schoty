# Proposals from the 2026-12-14 pre-production QA run

These are the findings of the QA run that were not fixed with the others, because they are by design, change an ADR or the security model, or are feature-sized. Each entry gives what was found, the options, a recommendation and a rough size. Finding IDs match the agent reports in this directory. "Batch N" refers to the fix batches of the pull request that fixed the other findings (ADR 0097).

**Status (2026-12-15): every proposal below has been implemented, each following its recommendation (ADRs 0098 to 0113; `docs/STATUS.md` has one entry per batch). The text below is kept as written before the work, as the record of the options considered.**

## Index

| Finding | Subject | Recommendation | Size |
| --- | --- | --- | --- |
| A07-7 | Approvers have no list of issues waiting for their approval | Section on the Approvals page, backed by a server query | 1.5–2 days |
| A11-8 | MCP `tools/list` ignores token scopes | Filter the list by scopes and run grants | 0.5 day |
| A10-6 | PUT without `active` reactivates a revoked public board | Make `active` required | 1–2 hours |
| A04-11 | Two issues can duplicate each other | Refuse the inverse `duplicates` edge | 0.5 day |
| A16-1 | Instance administrator deletes in a workspace without joining | Name the administrator in that workspace's audit log | 0.5 day |
| A02-6 | Administrator resets their own second factor with a password | Refuse self-targets without a second-factor session | 1–2 hours |
| A13-2 | Second backup of the day prunes the pre-upgrade archive | Document `--output`, then keep archives younger than 24 h | 0.5 day |
| A12-7 | New installation backs up within a minute of first start | Skip scheduled runs until setup is complete | 0.5 day |
| A09-4 | Typing "@" does not open the people picker | Suggestion popup in the web editor | 1 day |
| A05-11 | https images are accepted but blocked by CSP | Store them, show a placeholder | ADR decision |
| A05-12 | Attach links an absolute URL with the host | `schoty-attachment:` image nodes first | 1–2 days |
| A05-13 | Pasted plain Markdown is not converted | Do it with P2-5 | 1 day |
| A17-20 | No thumbnails; no attach in comments | Reuse Attach in comments, thumbnails later | 0.5 + 1 day |
| A17-17 | New issue on the Board lands in Backlog | Notice with "Move to board" | 0.5 day |
| A17-12 | Done column grows without limit | Display option hiding old Done/Canceled | 2–3 days |
| A17-16 | Activity does not name the changed fields | Record and render field names | 1 day |
| A17-13 | Typed issue keys are not linked; comments not searched | Separate task | feature |
| A15-10 | Which button has focus in destructive dialogs | Safe action for irreversible deletes only | small |
| A04-10 | Markdown export lacks milestone, parent, relations | Add them | small |
| A17-19 | Bulk edit applies on pick | Apply button for more than one issue | 0.5–1 day |
| A01-9 | No reset token from /admin | "Issue reset link" in Manage a person | 0.5 day |
| A03-7 | No instance invitations UI | Invitations section in /admin | 0.5 day |
| A02-7 | Recovery codes count/regenerate, passkey rename | New API and UI | 1 day |
| A03-13 | Who deleted a workspace is not shown | `deletedBy` on the list, type the name before purge | 1 day |
| A17-3 | Viewers are offered edit actions | Keep ADR 0083; clearer 403 text | small |
| A03-10 | A grant's role cannot be changed in place | PATCH with If-Match, inline role select | 0.5 day |
| A03-1 | Managers of private projects cannot find people to grant | `grantable-users` endpoint | 0.5 day |
| A02-4 | No QR code for TOTP enrollment | Dependency decision | small |
| A01-8 | Sign out other sessions is a client loop | One atomic endpoint | optional |
| A07-4 | No bounds on date custom fields | Parse and compare dates in bounds | if wanted |
| A03-14 | Workspace deletion is noticed at the next heartbeat | Wake subscribers on delete | small |
| A08-2 | Export has names, not emails | Keep names; admin-only email option if wanted | 0.5 day |
| A08-1 | CSV import of parent and milestone | Add both fields | 1–1.5 days |
| A08-3 | Export then import loses data | Description column, with A08-1 | 0.5 day |
| A08-4 | Files without an external key cannot be matched | Same-file notice by SHA-256 | 2 hours |
| A08-6 | Milestone names differ only by case | Case-insensitive unique index | 2 hours |
| A08-11 | No occurrences list for recurring issues | History disclosure per rule | 0.5 day |
| A17-7 | Epics and their sub-issues | Default milestone and a close hint | 1 day |
| A17-8 | Release notes cannot be edited | Intro field on the milestone | 1 day |
| A17-10 | The importer gets every notification | Initial transitions do not notify; opt-out checkbox | 1–2 days |

## Details

### Workflows, open transitions, automation

- **A07-7 (issues waiting for a workflow approval are not listed for approvers)**

- What: approvers have no list of issues whose current transition needs their approval; the Approvals page lists agent-run approvals only.
- Options: (a) a "Needs approval" saved filter / issue query operator (`approval-pending`: issues whose current status has an outgoing defined transition with an `approvals` rule not yet met, and the caller can approve: contributor or manager in the project, not already approved); (b) a section on the Approvals page listing those issues; (c) notify eligible approvers when an issue enters a status whose outgoing transition needs approvals (new notification kind).
- Recommendation: (b) backed by a server query (a), since it reuses the existing page and needs no notification preferences. It needs a new endpoint or query operator (OpenAPI, TS SDK, iOS debt), evaluation of `approvals` leaves per issue (only `approvals` leaves, other leaves are irrelevant to "pending approval") over the caller's projects with a bound workflow, and paging. Rough size: 1.5–2 days with tests; no migration. Not small enough for this batch.

### Server core: HTTP, auth, audit, MCP

**A11-8: tools/list shows every tool whatever the token's scopes**
- What: an `issues:read` token, or a run token granted two tools, lists all 12 tools; calls outside scope are refused.
- Options: (a) a receiving middleware that filters the `tools/list` result by the token's scopes and run grants (`req.Extra.TokenInfo` is there; the per-tool scope is already known in each handler, so it needs a name→scope table); (b) one `mcp.Server` per scope set from the streamable handler's `getServer`, cached by the sorted scope list; (c) leave it and say so in the tool descriptions (they already name the scope).
- Recommendation: (a), keeping the call-time checks. A token's scopes and a run token's grants never change, so a session's list stays correct. ADR 0047 gains one sentence.
- Size: about half a day with tests.

**A10-6: PUT on a publication without `active` reactivates a revoked public board**
- What: `active` defaults to true in the PUT body, so a rename that omits it re-publishes a revoked board (it does require recent authentication).
- Options: (a) make `active` required in the PUT body (contract change; the web always sends it; iOS and API clients that omit it get 422); (b) omitted `active` keeps the current state (deviates from "replaces every value"); (c) document only.
- Recommendation: (a): a revoked public link must never come back by accident. Needs the OpenAPI change, SDK regeneration and an iOS debt entry (check whether the frozen iOS app sends `active`).
- Size: small (an hour or two plus regeneration).

**A04-11: an issue can both duplicate and be duplicated by the same issue**
- What: B duplicates C and C duplicates B (B "duplicated by" C) can both be stored. ADR 0016 rejects only blocker cycles.
- Options: (a) refuse a `duplicates` edge when the inverse edge exists (409 `issue_relation_exists`, same check as the existing duplicate-edge check, under the workspace lock); (b) treat the inverse as the same relation and return it; (c) allow it.
- Recommendation: (a); "relates" stays symmetric-unique as today. ADR 0016 amendment ("duplicate edges are antisymmetric").
- Size: half a day (query, mapping, test).

**A16-1: an instance administrator deletes another workspace or its projects without joining**
- What: per contract (instance administrators may delete/undelete/list deleted projects and delete workspaces) and audited with the admin as actor, but members do not see who it was: the workspace audit shows `actorDisplayName` only for members.
- Options: (a) require "Join as owner" before any destructive action in a workspace one is not a member of (contradicts ADR 0081/0082 contract text); (b) keep the power, but show instance administrators by name (marked "instance administrator") in that workspace's audit log, and send the workspace owners a notification; (c) leave as is.
- Recommendation: (b): owners learn who did it without changing the recovery powers ADR 0082 relies on.
- Size: (b) about half a day (audit actor naming rule plus a test); notifications more.

**A02-6: an instance administrator can reset their own second factor with only their password**
- What: `AdminResetTwoFactor` has no `target == caller` check, so a stolen admin password plus a fresh enrollment satisfies every workspace's two-factor requirement as that admin.
- Options: (a) refuse self-targets for reset-two-factor (and for set-password while the caller has a second factor) unless the current session used a second factor; (b) require a second administrator; (c) keep it as the documented recovery path.
- Recommendation: (a). A sole administrator who lost every factor still has the operator's database procedure (ADR 0066). Needs an ADR 0066 amendment.
- Size: an hour or two plus tests.

### Backups, uploads, CLI, seed

**A13-2: a second backup the same day prunes the pre-upgrade archive**
Facts (checked in code, `cmd/server/backup.go`, `internal/backup/job.go`, `store.go`):
- `admin backup create` without `--output` runs the normal job: publishes `schoty-backup-<UTC ts>.tar.gz[.age]` to `SCHOTY_BACKUP_TARGET`, re-reads it, then applies retention (newest archive per day for `keep_daily` days and per ISO week for `keep_weekly` weeks). Settings › Backups values do NOT apply to a CLI create; it uses `SCHOTY_BACKUP_KEEP_DAILY/_WEEKLY` (the scheduler uses the admin settings). A CLI create has no row in Recent runs.
- `--output FILE` writes the archive to FILE (absolute or relative to the working directory; the directory must exist; it never replaces an existing file, `link: file exists`), with its spool and `.FILE.partial` in the same directory, and applies NO retention. The FILE name is used as given (no `.age` added; with `SCHOTY_BACKUP_AGE_RECIPIENTS` set it is still encrypted unless `--no-encrypt`). Retention and `admin backup list`/`--from-target` only see names matching `schoty-backup-YYYYMMDDTHHMMSSZ.tar.gz[.age]`, so an `--output` file escapes retention unless it is written into the target with such a name. Use it with `verify`/`restore --input`.
- `--no-encrypt` only drops the age recipients for that archive (name without `.age`); retention still applies without `--output`.
- A crash during an `--output` run leaves `.FILE.partial`, which the new sweep does not remove (it only matches `schoty-backup-*` names).

Options: (a) document a pre-upgrade copy with `--output` (no code); (b) retention keeps every archive younger than 24 h (or 48 h) besides the per-day rule: about 10 lines in `prune` plus a test, but changes ADR 0029's rule, so an ADR amendment; (c) keep the newest archive of each older schema version: needs the schema version per archive (manifest read, or a name/run-row change), a day or more, maybe a migration.
Recommendation: (a) now via batch 9, then (b) with a short ADR 0029 amendment. Rough size (b): half a day.

Exact sentence for batch 9 (INSTALL "Upgrades" step 1): "Take the pre-upgrade backup with `docker compose exec backup /usr/local/bin/schoty admin backup create --output /var/lib/schoty-backups/pre-upgrade-<version>.tar.gz` (add `.age` to the name if `SCHOTY_BACKUP_AGE_RECIPIENTS` is set): an archive written with `--output` under a name of your own is not subject to retention, which otherwise keeps only the newest archive of each day, so any later backup that day would delete an ordinary pre-upgrade archive. Copy it off the host with `docker compose cp backup:/var/lib/schoty-backups/pre-upgrade-<version>.tar.gz .`." (batch 9: the file in the volume is not listed by `admin backup list`, and stays until deleted by hand.)

**A12-7: a new installation backs up within a minute of first start**
By design (ADR 0030: a tick runs the latest daily slot at or before now). Options: (a) document it; (b) skip scheduled runs until setup is completed (first administrator exists), a check in `claimRows` plus a test, about half a day, small ADR 0030 amendment; (c) only catch up slots after the installation's first worker start (needs a stored first-start time: a migration).
Recommendation: (b), with (a) in INSTALL meanwhile. batch 9 sentence: "A new installation takes its first scheduled backup within a minute of its first start (the daily slot already passed counts as missed); a restore target therefore keeps an archive of the empty instance until a later backup that day replaces it."

### Editor, comments, attachments

**A09-4, typing "@" opens the people picker.** Tiptap's Mention extension supports this through `@tiptap/suggestion` (already a dependency of `@tiptap/extension-mention`); needed: a `suggestion` config with an items function over the same `people` list and a caret-anchored listbox (render/keyboard/Escape, the existing `Picker` could be reused inside a popover positioned at the caret), plus e2e and a11y checks. Options: (a) suggestion popup in web only (schema unchanged, iOS keeps the button); (b) keep the button only and document it. Recommendation (a). Size: about a day with tests. Not done here: more than a small fix and it adds a new interaction to docs/06.

**A05-11, https images are accepted but CSP blocks them.** Options: (a) refuse/drop https images too (editor `isSafeImageSrc` and server validator; ADR 0005 change); (b) allow external images in `img-src` (privacy and tracking cost, against ADR 0018's no-external-fetch spirit); (c) keep them stored but render a link/placeholder "External image (not loaded)" in the editor and comments. Recommendation (c), possibly later (a). Needs an ADR decision.

**A05-12, Attach in the description links an absolute URL with the host.** Options: (a) insert a relative `/api/v2/…/content` link (server `urlAllowed` requires a scheme and host for links, so this needs a validator change); (b) insert `schoty-attachment:<uuid>` image nodes for images (ADR 0005 already allows them; needs an authenticated image loader in the web editor and comment renderer, `?inline=true` exists) and a new `schoty-attachment:` link form for other files. Recommendation (b) for images first. Size: 1–2 days, touches the server validator and Markdown export.

**A05-13, pasted plain Markdown is not converted.** Tiptap 3 has `@tiptap/markdown`/`parseMarkdown` hooks (the image extension already defines `parseMarkdown`). Options: convert on paste when the clipboard has only text/plain that looks like Markdown, with Ctrl+Shift+V as plain paste. ADR 0005 leaves Markdown import to P2-5. Recommendation: do it with P2-5. Size: about a day plus fixtures.

**A17-20, no thumbnails; no attach in comments.** Thumbnails need an authenticated image fetch (`?inline=true` for verified PNG/JPEG/GIF) and a list layout change; attach in comments needs a comment-to-attachment link model or reuse of the issue's attachments plus a link at the cursor (the description's Attach). Recommendation: reuse the description's Attach in the comment box (files join the issue's attachments, link inserted) — small once A05-12 is decided; thumbnails after (b) above. Size: half a day for attach in comments, about a day for thumbnails.

Server note for A05-6: refusing Bidi_Control in new names is small and consistent with earlier decisions (plugin manifest names and AI subtask titles already refuse bidi controls, STATUS.md lines 855 and 992). Stored names are not rewritten; the web strips them for display. The download's `Content-Disposition` of an old name still carries the character.

### Board, saved views, epics

- **A17-17 (New issue on the Board lands in Backlog and vanishes).** docs/06 says the project Board "has no quick add, since new issues start in the backlog", and ADR 0091 leaves out a status choice because `IssueCreate` has no status. So this is by design. Today the dialog opens the new issue's full view, which shows Status: Backlog, but closing it returns to a board without the card.
  - Options:
    - (a) After creating from the Board page, show a notice under the header: "Created KEY in Backlog. Move to board". It would reuse `backlog/move-to-board`. About half a day, in CreateIssue/Shell, which are batch 6's area.
    - (b) When created from the Board page, call move-to-board right after create. This changes documented behaviour, so it needs a docs/06 change. About half a day.
    - (c) A status chip in New issue. It needs `IssueCreate.status` or create-then-transition with workflow validation, so it means an ADR and a contract change. More than 2 days.
  - Recommendation: (a).
- **A17-12 (Done column grows forever after releases).** The default board's filter is fixed by ADR 0083/0096, and Huly hides old done issues.
  - Options:
    - (a) A board display option "Hide Done/Canceled older than N days" applied in the cards query. It needs a filter AST node (`{kind: "status-changed-before"}`) or a server-side display rule, plus a migration-free contract change and an ADR. About 2–3 days.
    - (b) A "milestone not released" filter chip (released milestones exist), saved into the board's filter by its editors. It needs a new filter kind, a contract change and an ADR. About 1–2 days.
    - (c) Docs only: tell teams to save a filtered view (works today).
  - Recommendation: (a), matching Huly, as a v2.2 item.

### Issue view, dialogs, pickers, time zones

- A17-16: add the changed field names to issue.updated audit/activity entries (server record + `IssueActivity.changes` in the contract, iOS debt), then render "Parent set to X", "Milestone set to Y". ~1 day; needs a contract change. Recommend doing it.
- A17-13 rest: auto-link typed keys in the editor (input rule creating issueRef nodes) and index comment text in search; also reword "No matches you can access." Feature-sized (editor + search index). Recommend separate task.
- A15-10: docs/06 does not say which button gets focus. Options: focus Cancel / the dialog for irreversible deletes (comment delete), keep destructive focus for recoverable trash. Recommend focusing the dialog's safe action for irreversible actions only. Small once decided.
- A04-10: add Milestone, Parent and Relations to the server's Markdown export (ADR 0038 leaves "metadata" open). Small server change; recommend.
- A17-19: bulk edit applies on pick. Options: an Undo toast (re-apply previous values per issue) or an Apply button. Recommend Apply for selections > 1 issue. ~0.5–1 day. (Dates already apply only on blur/Enter.)

### Setup, Account, Settings, administration

- **A01-9 — issue a reset token from /admin.** API exists (`POST /admin/users/{user}/password-reset`). Add "Issue reset link" to Manage a person: re-auth, show the one-time token once with a link to `/reset` (token separate, as for invitations), copy control. Recommend; about half a day with an e2e. Consider pre-filling `/reset` from a fragment only if the security review accepts tokens in fragments.
- **A03-7 — instance invitations UI.** API exists (`POST/GET/DELETE /admin/invites`). Add an "Invitations" section to /admin: create (email), list open ones with expiry, revoke; show the token once. Recommend; about half a day.
- **A02-7 — recovery codes count/regenerate, passkey rename.** Needs API: `GET /me/recovery-codes` (count), `POST /me/recovery-codes` (regenerate, re-auth), `PATCH /me/passkeys/{id}` (name). Server + contract + UI, about a day; touches batch 2's identity code.
- **A03-13 — who deleted a workspace.** ADR 0081/0082 keep `workspace.deleted` in the workspace's own log. Options: (a) also write an instance-scope `workspace.deleted` event with actor and name; (b) return `deletedBy`/`deletedAt` on `/admin/workspaces`; (c) require typing the name before purge. Recommend (b)+(c); (a) changes the audit model of ADR 0054 → ADR. About a day.
- **A17-3 — behaviour.** Keep ADR 0083 (workspace visibility = view). Follow-ups: board/list should not offer drag or Move… to people without edit rights (A06-10, batch 6's area), and the 403 text could say "You can view this project. Ask a project manager for contributor access." (shared error display, batch 6).
- **A03-10 — change a grant's role in place.** No `PATCH /projects/{p}/grants/{grant}`. Revoke-then-grant in the client is not atomic (a failed grant leaves the person without access), so not done. Add PATCH with If-Match (project version), audited as `project.grant_updated`; then an inline role select. Half a day, server in batch 2's area.
- **A03-1 — narrower directory for managers.** A manager of a private project can only grant people who already read it. Needed: `GET /projects/{p}/grantable-users` (active members and guests, id + display name, no email), for callers who administer the project. Needs an ADR note against ADR 0010's "directory is for owners and admins". About half a day.
- **A02-4 — QR code.** No QR library in the lockfile; adding one is a dependency decision (small MIT encoders exist), or write a small encoder. The API's `otpauthUri` is ready.
- **A01-8 — sign out other sessions in one call.** The client loops DELETE per session; a `POST /me/sessions/revoke-others` would be atomic. Optional.
- **A07-4 — date bounds.** If wanted, `customfield/value.go` `bound()` would parse dates/instants and `inBounds` compare them; then the form could offer date inputs again.
- **A03-14 — immediate revocation (batch 2).** `DeleteWorkspace` writes the audit/outbox row but subscribers only notice at the next heartbeat. Waking the workspace's subscribers (or sending `permission_revoked`) on delete would make it immediate.

### Milestones, CSV, dashboards

- **A08-2 (follow-up): export emails for people allowed to see them.** ADR 0058 says "never email"; only workspace admins see member emails (member list). Options: (a) keep names (now handled on import); (b) an admin-only "with emails" export option; (c) also export assignee ids and accept ids on import. Recommend (a) now, (b) if the owner wants a lossless round trip for admins; needs an ADR 0058 amendment; about half a day.
- **A08-1: CSV import of parent (epic) and milestone.** Add fields `parent` (an issue key in the project, or the external key of another row of the same file, resolved after all rows are created, cycles and other-project parents refused as row errors) and `milestone` (name, case-insensitive, open milestones of the project). Contract enum, ADR 0058 amendment, parse/plan, a second pass in the import transaction, preview reporting. Recommend it (owner's day-one need); about 1–1.5 days.
- **A08-3: lossless export → import.** With A08-1, the importer would read `parent` and `milestones`; add a `description` export column (Markdown via `richtext.Markdown`, which the importer reads as text). The original key cannot survive without storing `externalKey` on issues (migration). Recommend description column + A08-1; skip key storage unless asked. About half a day beyond A08-1.
- **A08-4 (rest):** files without an external key column cannot be matched; a file-level check on `csv_imports.file_sha256` for the same project ("this file was imported on …") is cheap (no migration) if wanted; an "skip rows already imported" option would change ADR 0058's all-or-nothing rule. Recommend the SHA notice; about 2 hours.
- **A08-6: case-insensitive unique index.** Migration: rename existing case duplicates per project (append " (2)") then `CREATE UNIQUE INDEX … ON milestones (workspace_id, project_id, lower(name))` replacing the exact index; the guard above can stay or go. About 2 hours including the migration test.
- **A08-11: occurrences list on the web.** `GET …/recurrences/{id}/occurrences` exists. Add a "History" disclosure per rule in Settings › Recurring issues listing date, state (created/skipped) and a link to the created issue. Web only; about half a day.
- **A17-7: epics and their sub-issues.** (1) "Add sub-issue" from an epic defaults to the epic's milestone (web only, small); (2) a hint on the epic and in the release dialog when all sub-issues are done but the epic is open, with a one-click close; (3) auto-closing stays an automation rule (no core change). Recommend (1)+(2); about 1 day.
- **A17-8 (rest): editable release notes.** No write API. Options: an optional `releaseNotes` intro text on the milestone (migration + contract) prepended to the generated notes, or an edit box at release time that stores the final Markdown. Also seen in A17-8 but not in my list: the escaped `-\>` and missing blank line before headings in the generated Markdown, and canceled issues absent from notes — worth a small server fix in the notes generator. Recommend intro field; about 1 day.
- **A17-10: the importer gets every notification.** Options: (a) the import's own initial transitions do not notify (changes ADR 0058 "notifications as for a person's edits"); (b) a checkbox "Don't follow imported issues" that drops the importer from Participating for those issues (needs a per-issue opt-out, migration); (c) group notifications per issue (inbox change). Recommend (a)+(b); ADR change; about 1–2 days.
