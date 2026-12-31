# iOS debt ledger

The iOS app is frozen (AGENTS.md, "iOS change freeze"). Web and server work that would need an iOS change goes here instead of into `apps/ios/`. Add an entry for every such change; when the freeze lifts, this is the list to work through. Newest first.

Each entry: date, the ADR or task, what the web/server now does, what the iOS app does today, and what iOS needs.

## 2026-12-29 — Board column WIP limits (ADR 0209) and import progress (ADR 0211)

- **Server/web now:** `BoardColumn.wipLimit` and `BoardColumnInput.wipLimit` (1–999, absent or null for none); `BoardMoveResult.wipLimit` and
  `columnCount` when the target column has a limit. An optional `Progress-Key` header on CSV preview, CSV import and workspace import, and
  `GET /workspaces/{workspace}/imports/progress/{key}`, `GET /workspaces/import/progress/{key}` (`ImportProgress`). The web shows "n of m" and
  "Over limit by k" on column heads, sets the limit in Edit columns, and fills a determinate bar during imports.
- **iOS today:** the app knows none of the new optional fields (not checked against the app, per the freeze rules).
- **iOS needs:** regenerate the Swift SDK; wherever it saves board columns, send each column's `wipLimit` back (a column save replaces every
  column setting, so leaving it out clears the limit); optionally show "n of m" and the over-limit state on its board columns and the move's
  "is over its limit" message; if it ever imports, send a `Progress-Key` and show the count.

## 2026-12-29 — Totals for paged lists; snooze and archive notifications (ADR 0210, ADR 0212)

- **Server now:** comment, activity (`total`, `commentEntries`), notification, referenced-by, trash (`listIssues` with `trashed=true`) and
  run event pages carry an optional `total`. Notifications have `snoozedUntil` and `archivedAt`; `PUT …/notifications/{id}` and
  `PUT …/notifications` take any of `read` (now optional), `snoozedUntil` (a time, or null to end it) and `archived`; the list, its counts
  and `read-all` take `state=inbox|snoozed|archived` (inbox when absent); `NotificationPage` has `nextReturnAt`. `unreadCount`, My work's
  `unreadNotifications` and the push badge count only the inbox, and a snoozed notification counts again, unread, once its time passes.
  A snooze or archive of one notification sends `notification.state_changed`.
- **iOS today:** shows "load more" without a count; the inbox marks read or unread only and lists the inbox (the server's default), so
  nothing it shows breaks; a notification snoozed or archived on the web leaves its list and its badge, as intended.
- **iOS needs**, optional: counts on "load more" from `total`; swipe actions to snooze (with the three quick times and a picker) and to
  archive, with Snoozed and Archived lists (`state`), a "Snoozed until …" line, and a refresh at `nextReturnAt`; refresh the inbox on
  `notification.state_changed`.

## 2026-12-29 — The Laws of UX govern the web app (ADR 0208)

- **Web now:** no API, schema or contract change; the web app was reworked to follow the 30 Laws of UX (docs/ux-laws.md). Nothing breaks on iOS without the items below.
- **iOS today:** the app keeps its own controls and the system's conventions, so none of this is there unless its own design already has it.
- **iOS needs**, all optional (design only):
  - *Targets:* the web's floor is 32px with a mouse and 44px for touch, with 8px between separate targets; iOS already asks 44pt, so check the small controls (card properties, sibling arrows, remove buttons) against it.
  - *Navigation grouping:* the web's areas are in two labelled groups, Personal (My work, Inbox, Approvals, My issues) and Workspace (Projects, All issues, Agents, with Dashboards and Labels under More); "All projects" is called "Projects"; with more than 7 projects a filter and the 3 most recent first.
  - *Undo instead of confirm:* moving issues to the trash (one or many), a board move between columns, a status change, creating an issue, removing a relation, unlinking a Git link, marking notifications read or unread and approving an issue happen at once and offer Undo for 10 seconds, and so do these settings actions: archiving or deleting a project, changing another person's project role, turning a custom field off, turning open transitions on or off and revoking a public board; only an issue with sub-issues still asks before the trash, and settings still ask for what the person could not take back (deleting one's own workspace, stepping down one's own role). iOS could use a toast with Undo (or shake to undo) for the same actions; restoring from the trash uses the existing restore endpoint.
  - *Typed dates:* dates are typed in words or loose forms ("tomorrow", "fri", "+3d", "12/31", "Dec 31") and the field says the day it read; issue keys are accepted as "atl 12", "#ATL12" or a pasted link. iOS keeps its date pickers; the parser rules are in `apps/web/src/ux/forgiving.ts` if it wants the same text entry.
  - *Forgiving forms:* values are normalised before they are checked (emails with display names, codes with spaces or dashes, numbers with commas) and a refusal says at the field how to fix it.
  - *One emphasised action:* one filled button per screen (the issue view's is the recommended next status, "Move to …"; the persistent New issue is drawn tinted, not filled); approval answers are equal in weight, Reject no longer red.
  - *Steps, progress and ends:* setup, invitation, password reset, authenticator and passkey enrolment, CSV import and demo data show "Step n of m"; sub-issues, checklists, a run's stages and today's work on My work show done of total with a bar; finishing an issue shows a calm note with the next step; a succeeded or failed run, an import, setup, accepting an invitation and creating a workspace end on a designed result.
  - *Choices:* long lists (people, projects, statuses, labels, agents) are searchable, list recent picks first and mark a recommended option; roles and token purposes are compared side by side.
  - *Issue view:* properties in labelled groups (Essentials, Planning, Relations, Fields), with Type, Project, Created by and Updated folded under "Show n more details"; New issue keeps Milestone, Start date, Parent and Fields behind "More properties (n)", offers "Create another", prefills the last-used project and type, and turns pasted lines into one issue each.
  - *My work and Inbox:* My work leads with "Needs you now" (decisions, overdue, in progress) and then "Coming up", 7 rows a group with "Show n more"; the upgrade notice is an in-page notice on My work and Projects only, not a banner.
  - *Skeletons:* waits draw the shape of what comes instead of a spinner.

## 2026-12-27 — Quick issue creation in the backlog (ADR 0206, SHOT-4)

- **Web now:** the Issues page's Backlog mode ends with a "Create issue" row; its composer has a type picker, stays open after Enter for the next issue, makes one issue a line from a pasted list, and offers the full form when a create is refused. No contract change; `IssueCreate.type` was already there.
- **iOS today:** issues are created with the full New issue screen, one at a time.
- **iOS needs**, optional: an inline "Create issue" row at the end of the backlog list with a type menu that stays ready for the next title.

## 2026-12-25 — Settings token scope (ADR 0201)

- **Server/web now:** the API token scope `settings`; `WorkspaceInviteCreated.token` is optional, absent only for a caller with an API token.
- **iOS today:** the app makes no API tokens and signs in with a session, so it always gets the invitation's token.
- **iOS needs:** regenerate the Swift SDK; if the app ever lists or makes API tokens, the fifth scope.

## 2026-12-25 — Values changed in the list, Move to Done (ADR 0198)

- **Web now:** status, priority and dates are changed in a list's cells; a card's menu on touch screens has Move to Done; saved lists, My issues and All issues name the project. No contract change.
- **iOS today:** its lists open the issue to change a value; a card moves by its "Move to …" actions.
- **iOS needs**, optional: a quick change of status, priority and dates from a list row (a swipe or long-press menu), and the project's name in lists over several projects.

## 2026-12-25 — Relation titles and a key in the palette (ADR 0196)

- **Web now:** a relation in the properties shows the other issue's title after its key; ⌘K opens an issue by its key. No contract change; `RelatedIssue.title` was already there.
- **iOS today:** nothing depends on either.
- **iOS needs**, optional: the title on relation rows, and an issue key typed in search that opens the issue. The place of dialog buttons is the web's own; iOS follows the system.

## 2026-12-24 — QA and design pass over the web app (ADRs 0187 to 0195)

- **Web now:** no contract change; the web looks and speaks differently in many small places. The list below is what the app would take over to match. Nothing breaks without it.
- **iOS today:** the app keeps its own controls, so none of this is there unless its own design already has it.
- **iOS needs**, all optional:
  - *Shared look (ADR 0187):* neutral avatars in three sizes (20, 24, 28; initials 10, 10, 11) and a person glyph for hidden and deleted people; initials from the first letter or digit of the first two words that have one; label chips with a dot in one of four hues (the sum of the name's UTF-16 code units, modulo 4); the light marks of Backlog and Canceled `#7d8490`; the current item with an accent edge or bar and not a tint alone; an avatar group of at most three circles, "+n" among them, and in issue rows two faces with "+n" beside them.
  - *Messages and confirmations (ADR 0187, 0188):* a failure message stays until dismissed, a confirmation goes after 5 seconds or 60 ms a character; a red confirm button only where something is destroyed or a credential in use is replaced; row actions that remove are neutral at rest; "… could not be loaded." with Try again that stays in place and says "Trying again…"; the typed confirmation says why its button is off.
  - *Lists (ADR 0189):* the labels that fit and "+n" for the rest; the priority's icon in the head of a priority group; neutral words for names that could not be read ("Status not loaded", "Name not loaded"); empty lists with an icon, a sentence, the reason and one action; "No <field>" for the group without a value; a selected row tinted; Load more in a grouped list keeps the place; "This workspace has no projects yet." with Create a project; deleting a list view returns to the project's issues; custom fields as a group of their own in Add a filter; a guest who may comment reads "You can view and comment in this project."
  - *Issue menu:* five groups, Move to trash last in the danger colour.
  - *Board (ADR 0190):* the type icon after the key; a reorder announced with its position; "These cards could not be loaded." in the lane; "This board has no columns yet".
  - *Issue view (ADR 0191):* the status in the workflow's own colour; "Status history"; start and due dates bound each other, with the reason, and a refused date offers Change date; a conflict as two equal choices; blocked issues show their transitions off until the box is ticked; tables, formulas, one-line checklists and list numbering in posted comments; consecutive description edits as one row; attachment rows with size and date; Cancel beside Send in a reply; colour names, not hex values. The mobile editor bundle takes the limits on formulas (`packages/editor/src/formula.ts`) when it is next built; that a formula is cut at its own box is in the web's `styles.css` and needs the same rules in the bundle's own CSS.
  - *Planning (ADR 0192):* tinted timeline bars with an accent first day, closed rows with a mark and struck through, months named on the axis and today always labelled; progress tracks with a visible edge; milestone names in full; "Create the first milestone"; dashboard counts at the right with the whole row opening, Delete dashboard in the editor.
  - *Account and settings (ADR 0193):* Appearance and Password first, five other sessions and then Show all; revoked and expired tokens behind a button; a secret shown once takes focus; Create for provider, agent profile, connection, type and label; "Cost limit" with its unit; no address for service identities; recurring issues in the device's time format.
  - *Agents and inbox (ADR 0194):* requests by expiry with expired ones last; a warning for "Unknown (agent lost)"; "Answered"; the three sentences before Cancel run and "Stopped before it started."; the stage graph only where stages depend on each other; no Agent filter for guests; inbox titles on two lines, unread read out, "Marked … read." said.

## 2026-12-23 — API version 4 (ADR 0182, Schoty 4.0.0)

- **Server/contract now:** the API is served under `/api/v4`; every request under `/api/v2` answers 410 `api_version_removed`. Names inside the contract did not change. The server also refuses request properties and parameters the contract does not have (ADR 0174).
- **iOS today:** iOS 2.0.0 (200) calls `/api/v2`, so it does not work against a 4.0 server: every request, sign-in included, gets the 410 title. `packages/sdk-swift` still holds the `/api/v2` client.
- **iOS needs:** regenerate the Swift SDK from the contract (the server URL becomes `/api/v4`); move saved accounts from `/api/v2` addresses to `/api/v4` as 2.0 did for `/api/v1`; use `/api/v4/events` for the stream and the `/api/v4` paths in the native sign-in; check every request against ADR 0174, since unknown properties are refused; a new build and version. The iOS helper scripts `deploy/app-store-seed.py` and `deploy/posture-tour-prep.sh` still call `/api/v2` and move with the app.

## 2026-12-20 — Projects landing page (ADR 0163)

- **Web now:** the workspace root leads with the projects holding the user's open issues (counts, overdue, three nearest-due issues) and lists the rest compactly. Web only; no contract change.
- **iOS today:** its project list shows projects only.
- **iOS needs:** optionally, the same "where your work is" grouping on its project list, from `GET …/me/dashboard`.

## 2026-12-18 — QA fixes W3 (ADR 0160): optional project type bindings

- **Server/contract now:** `ProjectIssueTypeInput.fields` is optional; left out, `PUT …/projects/{project}/issue-types/{typeId}` changes only `active` and keeps the field bindings. `ServiceIdentity.plugin` (optional) marks an identity an installed plugin manages, `ProjectGrant.pluginName` (optional) names the plugin holding a grant, and `GET …/service-identities` no longer lists identities of uninstalled plugins. New refusals: 409 `name_taken` for duplicate issue type, workflow, Git connection, service identity and pipeline names; select field choices with the same name are 422 `invalid_definition`; field-definition refusals now have specific titles. The Go server and TypeScript SDK were regenerated; the Swift SDK in `packages/sdk-swift` was not (freeze), so `check-generated` on a Mac shows that diff until it is.
- **iOS today:** the app has no project type settings; nothing it sends changes.
- **iOS needs:** regenerate the Swift SDK.

## 2026-12-14 — QA proposals batch P1 (ADRs 0098, 0099, 0100): server tightenings

- **Server/contract now:** `PUT …/publications/{publication}` takes `PublicationUpdate` and requires `active` (422 `invalid_publication`, field `active`, when missing). A `duplicates` relation whose inverse exists is 409 `issue_relation_exists`. `AuditEvent.actorInstanceAdmin` (optional) marks an instance administrator named in a workspace's audit log. An administrator's own `DELETE /admin/users/{user}/two-factor` and `PUT /admin/users/{user}/password` need a second-factor session when the account has a factor (403 `second_factor_required`). MCP `tools/list` lists only the tools the token may call. The issue Markdown export adds Milestone, Parent and a Relations section. Deleting a workspace ends its event streams at once (`permission_revoked`). The Go server and TypeScript SDK were regenerated; the Swift SDK in `packages/sdk-swift` was not (freeze), so it lacks `PublicationUpdate`, `actorInstanceAdmin` and the new descriptions.
- **iOS today:** the app has no publication, audit log or instance administration screens and does not use MCP, so nothing it does changes. Adding a relation that is the inverse of a duplicate shows the server's 409 title. A deleted workspace's stream now ends at once with `permission_revoked`, which the app already handles as a revocation. Decoding ignores the unknown `actorInstanceAdmin`.
- **iOS needs:** regenerate the Swift SDK; if the app ever edits publications, send `active` on every PUT.
## 2026-12-14 — QA proposals batch P2: account security, grants, instance administration (ADRs 0102–0104)

- **Server/web now:** new operations `GET`/`POST /me/recovery-codes` (count, regenerate), `PATCH /me/passkeys/{passkey}` (rename), `POST /me/sessions/revoke-others`, `PATCH /workspaces/{workspace}/projects/{project}/grants/{grant}` (role in place) and `GET .../projects/{project}/grantable-users`; optional `deletedById`/`deletedByName` on `/admin/workspaces` items; `FieldDefinitionInput.minimum`/`maximum` also take dates (`YYYY-MM-DD`) and date-times (RFC 3339), and the server checks date and date-time values against them. A viewer changing an issue gets 403 with the title "You can view this project. Ask a project manager for contributor access." (code still `forbidden`). New event `project.grant_updated`. The Go server and TypeScript SDK were regenerated.
- **iOS today:** the Swift SDK in `packages/sdk-swift` was not regenerated (freeze), so it lacks the new operations and fields; nothing it calls changed shape. It shows the 403 title as it shows other titles. Saving a date custom field outside its bounds is refused with 422 `invalid_custom_field`, as for numbers. Unknown event types are ignored.
- **iOS needs:** regenerate the Swift SDK; in Account, a recovery-code count and renewal, passkey rename and one "Sign out other sessions" call (ADR 0102); respect date bounds in the custom-field date picker. (The web's QR code for authenticator setup needs no iOS counterpart: the phone is the authenticator.)
## 2026-12-14 — QA proposals batch P4: images, "@", typed keys, pasted Markdown, comment search (ADRs 0108–0110)

- **Web/server now:** `packages/editor` takes host options (`imageSource`, `mentionSuggestion`, `resolveIssueKey`) that the web uses to load `schoty-attachment:` images from the issue's attachment (`?inline=true`), show https images as "External image (not loaded)" with a link, suggest people after "@", and turn a typed issue key into an `issueRef`; it also converts pasted plain-text Markdown (all hosts). The web's Attach inserts verified PNG/JPEG/GIF files as `schoty-attachment:` image nodes (other files stay links), the comment box has Attach, and attachments show thumbnails. Search also matches comment text (migration 00076); results keep their shape. No contract change.
- **iOS today:** its bundled editor (not rebuilt) has none of the new behaviour: no "@" list, no key linking, no Markdown paste conversion; https images keep trying to load and fail under the page's CSP. Attachment images a web user inserts are shown through the app's `schoty-attachment` scheme handler, as ADR 0027 planned. Comment-text matches appear in its search results unchanged.
- **iOS needs:** rebuild the editor bundle (`pnpm --filter @schoty/editor build`) for Markdown paste; optionally pass `resolveIssueKey`, a mention suggestion with a native list, and an `imageSource` that shows https images as a placeholder, matching ADRs 0108 and 0109.

## 2026-12-14 — QA fixes, batch 2 (server core)

- **Server now:** while the database is unreachable, a signed-in request (session, native token or API token) is answered 503 `service_unavailable` with `Retry-After: 5` instead of 401 `unauthenticated`; a request whose client went away is recorded as 499. Undeleting a project is audited and announced as `project.undeleted` (was `project.restored`, which stays unarchiving). Marking notifications read sends `notification.read_changed` (resource the notification) and `notification.all_read` (resource the recipient) to the recipient's streams. Disabling the only active owner of a workspace is refused with 409 `last_owner`. A wrong password in change-password and re-authentication says "Your current password is incorrect." / "Incorrect password." (code unchanged).
- **iOS today:** a 503 is shown as a generic error; if the app treats only 401 as "signed out", nothing breaks and it no longer signs people out during a database restart. Unknown event types are ignored or invalidate by resource type; the inbox badge on iOS updates on its own refresh as before.
- **iOS needs:** show a "temporarily unavailable, retrying" state for 503 (honour `Retry-After`) rather than an error; refresh the inbox and badge on `notification.read_changed` and `notification.all_read`; refresh the project list on `project.undeleted`.
## 2026-12-14 — QA fixes A08-4, A17-9 (ADR 0058): CSV preview fields

- **Server/web now:** `CsvRowResult.importedAs` (preview only: the key of an issue an earlier import made from the same external key) and `CsvRowError.value` (the cell of an `unknown_priority` or `unknown_type` error) are new optional fields. The Go server and TypeScript SDK were regenerated.
- **iOS today:** the Swift SDK in `packages/sdk-swift` was not regenerated (freeze), so it lacks both fields. The app has no CSV import; decoding ignores unknown fields.
- **iOS needs:** regenerate the Swift SDK with the next contract change; no app change needed.
## 2026-12-14 — QA fixes in the shared editor and attachment names (batch B4)

- **Web/server now:** `packages/editor` drops images whose address the server refuses (not https or `schoty-attachment:`) when pasted or inserted, stores no empty `marks` list and no `textAlign: "left"`, and turns a ```` ```lang ```` line typed after a line break into a code block on Enter. The server refuses Unicode bidi control characters (U+202A–U+202E, U+2066–U+2069, LRM/RLM, ALM) in new attachment names with the existing 422 `invalid_filename`; the web shows names without them.
- **iOS today:** its bundled editor (not rebuilt) can still keep a pasted http or relative image, which the server refuses with 422 `invalid_document` when the description is saved; it may store `"marks":[]` and `textAlign: "left"` (accepted, only not canonical). An upload whose name holds a bidi control now gets 422 `invalid_filename`, and older stored names show as stored.
- **iOS needs:** rebuild the editor bundle (`pnpm --filter @schoty/editor build`) to pick up the image and canonical-form rules; show the 422 `invalid_filename` reason on upload; strip bidi controls when displaying attachment names.
## 2026-12-14 — QA fix batch B7: setup description and invitation links

- **Web/contract now:** `completeSetup`'s OpenAPI description says setup creates only the administrator (plus a starter workspace with `SCHOTY_SEED_STARTER=true`). The Swift SDK in `packages/sdk-swift` was not regenerated (frozen), so its doc comment still has the old text and `check-generated` on a Mac shows that one-line diff until it is. The web shares workspace invitations as `/invite?workspace=<id>` plus a separate token.
- **iOS today:** unaffected; no request or response shape changed.
- **iOS needs:** regenerate the Swift SDK; optionally accept an invitation link's workspace ID if the app ever redeems invitations.

## 2026-12-14 — ADR 0094: code block languages, highlighting and Discord-like code styling

- **Web now:** code blocks carry a `language` (canonical ids such as `typescript`, `bash`, `cpp`; unknown names kept as typed), set from a picker in the block's top-right corner or by ```` ```lang ```` / `~~~lang` + space or Enter (aliases normalised, `c++` allowed). Blocks are highlighted with highlight.js grammars (lowlight), auto-detected when no language is set; read-only views show the language name. Inline code is a tinted chip; code blocks are a darker bordered panel. The schema is unchanged (`language` already existed); the server and Markdown export needed no change.
- **iOS today:** the bundled editor (`apps/ios/Resources/Editor`, built before this change and not rebuilt) keeps the `language` attribute when saving but shows code blocks plain, with no language name, picker or highlighting, and in the old styling. Its ```` ``` ```` shortcut is Tiptap's: lower-case letters only, stored as typed (`ts`, not `typescript`); the web shows such aliases correctly.
- **iOS needs:** rebuild the editor bundle (`pnpm --filter @schoty/editor build`) so it gets the new ```` ``` ```` rule; decide whether to add `@schoty/editor/code-block` (`CodeBlockChrome`) to `mobile/main.ts` (adds the ~87 KB highlighter to the bundle) and port `apps/web/src/css/code.css` into the bundle's stylesheet, with a native-feeling language picker.
## 2026-12-14 — ADR 0092: issue view details like Huly's

- **Web now:** the issue view uses Huly's panel colour with a caption-coloured title over a content-coloured description; sub-issues sit in Huly's grouped list with View options (grouping, ordering, colours), Display properties and, on epics, Open sub-issues (Issues page with the epic chip), all per device; hover text is a Huly-style tooltip layer (`data-tooltip`) with Huly's texts; a comment's hover toolbar is Reply to thread and More actions (Edit, Copy link with `#comment-<id>`, Delete).
- **iOS today:** keeps its own sub-issue list, long-press menus and comment actions. No data or API changed, so nothing breaks.
- **iOS needs:** decide whether the native issue screen offers sub-issue grouping/ordering and a "copy comment link" action, and whether it should open `#comment-<id>` links at the comment.
## 2026-12-14 — ADR 0093: open transitions, status history, issue creator

- **Server/web now:** workflows have `openTransitions` (on by default, also for existing workflows; `PUT …/workflows/{id}/settings`): an issue may move to any status of its workflow, directly (`IssueTransition.toStatus`) where no defined transition leads, while defined transitions keep their rules. `WorkflowTransitionPage` gains `openTransitions` and `directStatuses`; `IssueTransition.transitionId` is now optional (one of `transitionId`/`toStatus`). New `GET …/issues/{id}/status-history`; `IssueActivity` gains optional `fromStatus`/`toStatus`; `Issue` gains optional `creatorId`. The web status picker lists every status, the properties panel shows Created by and State History, the activity feed says "Status set to X", Settings → Workflows has the Open transitions checkbox.
- **iOS today:** the Swift SDK was not regenerated (freeze). The app keeps working: it sends `transitionId` as before and decoding ignores the new fields. It shows only the defined transitions, so iOS users cannot make the direct moves the web allows, and it has no status history or creator row. The Swift contract test `workflowFixtureDecodesRecursiveValidator` round-trips `fixtures/workflow.json`, which now has `openTransitions`; the old SDK drops it, so that test fails until the SDK is regenerated (the Apple CI job is skipped during the freeze).
- **iOS needs:** regenerate the Swift SDK; offer `directStatuses` in the status picker (sending `toStatus`); show Created by, the state history (`getIssueStatusHistory`) and "Status set to X" in activity; add the Open transitions switch wherever workflows are administered.
## 2026-12-14 — ADR 0095: display time zone

- **Server/web now:** `UserPreferences.timeZone` (`GET/PATCH /me/preferences`): an IANA zone name or `null` for the device's zone (default); the server validates names (422 `validation_failed` on `timeZone`). Migration 00064 adds `user_preferences.time_zone`. The web app shows every date-time in that zone (Account › Appearance › Time zone), keeps calendar dates in UTC, and uses the zone for "today" and `datetime-local` fields. Go server and TypeScript SDK regenerated; `packages/api-contract/fixtures/preferences.json` now carries `timeZone`.
- **iOS today:** the Swift SDK was not regenerated, so it lacks `timeZone`; decoding ignores the unknown property and the app keeps formatting with the device's zone. Nothing breaks. If the Swift contract test decodes `preferences.json`, it still passes (extra property).
- **iOS needs:** regenerate the Swift SDK; read `timeZone` with the accent, format every `Date` (activity, comments, inbox, agent runs, "today" for due-date buckets and dashboards' `timeZone`) with `TimeZone(identifier:)` when set, else `.current`; keep calendar dates in UTC; optionally add a Time zone picker under Appearance (`TimeZone.knownTimeZoneIdentifiers`) that PATCHes the preference.

## 2026-12-13 — ADR 0091: board view and navigator laid out and coloured like Huly

- **Web now:** project pages open with Huly's two-row header (Issues · Board switcher, icon buttons for View options and Card properties, the project name and page name, Filter and All · Active · Backlog in the second row) instead of a breadcrumb, title and text tabs. Board columns are 320px under 40px headers in Huly's status-category colours; cards are Huly's (status icon, key, parent, avatar in the head; 28px property buttons that open select popups and save one field each; label chips; a footer with the checklist and a hover "…" menu holding Move…). The navigator and rail take Huly's colours.
- **iOS today:** keeps its board, cards and colours. No data or API changed, so nothing breaks.
- **iOS needs:** decide whether native board columns and cards adopt the category colours, the head/buttons/footer card layout and one-field edits from the card.

## 2026-12-13 — ADR 0090: /seed demo-data page

- **Server/web now:** `Instance.seedUiEnabled` (optional) tells clients whether the instance serves the /seed page (SCHOTY_SEED_UI). The Go server and TypeScript SDK were regenerated.
- **iOS today:** the Swift SDK in `packages/sdk-swift` was not regenerated (no Swift toolchain during the freeze; the Apple CI job is skipped), so it lacks the field. The app does not use it; decoding ignores unknown fields.
- **iOS needs:** regenerate the Swift SDK with the next contract change; no app change needed.

## 2026-12-13 — ADR 0089: full-screen issue view laid out like Huly

- **Web now:** the issue view is Huly's panel: a centred 864px main column and a 400px properties panel that scroll separately, a parent card with sibling arrows above the title, relations as properties rows (Blocked by, Related…), a "+ Add sub-issue" row, and Add relation / Attach files / Download as Markdown in the "…" menu.
- **iOS today:** keeps its issue screen. No data or API changed, so nothing breaks.
- **iOS needs:** decide whether the native screen shows relations as property rows and a parent card, and moves add-relation, attach and export into its actions menu.

## 2026-12-12 — ADR 0088: New issue dialog laid out like Huly

- **Web now:** New issue is a Huly-style card: header chips (project, template, type), a large title and borderless description, a row of property chips that open search-and-check popups (priority, assignees, labels, milestone, due date as a two-month calendar, parent as an issue search, custom fields), and Attach files before the issue exists.
- **iOS today:** keeps its New issue form. No data or API changed, so nothing breaks.
- **iOS needs:** decide whether the native create screen adopts the chip layout, a parent picker and attaching files on create.

## 2026-12-12 — ADR 0086: navigator, issue view and activity laid out like Huly

- **Web now:** a 68px icon rail plus a 280px navigator panel with collapsible project groups; the issue view has an icon-only header bar, no transition buttons (Status is the first property, with a picker of allowed transitions), Approve and Watch in the "…" menu, a borderless properties panel, an icon insert row (attach, table, mention, emoji, more), a Huly-style sub-issue list, and an activity feed with a filter menu, an always-open composer on top and newest-first entries.
- **iOS today:** keeps its own layout (tab bar, issue screen with transition buttons, properties list, comments at the bottom). No data or API changed, so nothing breaks.
- **iOS needs:** decide whether the native issue screen follows the same model (status as a picker row, approvals/watch in the actions menu, composer on top, newest-first activity, sub-issue rows); add an emoji/insert row to the native editor toolbar if the web one stays.

## 2026-12-12 — ADR 0085: Huly-style description editor

- **Web/server now:** the description is an always-on editor that autosaves, with a selection format menu and a Table/Mention insert row. The shared schema gained `highlight`, `textStyle.color` (`#rrggbb`), `subscript`, `superscript`, `textAlign` on paragraphs and headings, and `inlineMath`/`blockMath` (`latex`, KaTeX). The server accepts them; the per-node mark limit is 12.
- **iOS today:** its bundled editor (built from `packages/editor` before this change) does not know the new types. New marks and math nodes load as preserved unknown content (the "◆" / "Unsupported content (preserved)" placeholders) and save back unchanged. `textAlign` is an unknown attribute on a known node, so ProseMirror drops it: an iOS user who edits such a description loses its alignment. The iOS description still uses Save with the issue.
- **Build gate:** CI's `generate-editor` diff check and `task generate`/`check-generated`'s editor step are off during the freeze (`.github/workflows/ci.yml`, `Taskfile.yml`), since rebuilding would rewrite `apps/ios/Resources/Editor`. Turn them back on with the rebuild.
- **iOS needs:** rebuild the mobile editor bundle from `packages/editor` (adds the schema and KaTeX), render the new marks and math, add the formats to `EditorToolbar`, and decide on autosave vs Save for the native screen (docs/07). Check the bundle size with KaTeX.

## 2026-12-14 — ADR 0105, ADR 0106: CSV parents and milestones, release-notes introduction (QA proposals batch 3)

- **Server/web now:** `CsvImportField` has `parent` and `milestone`; `CsvImportForm` takes `unfollow`; `CsvImportResult.importedAt` (preview) is new; `exportSavedViewCsv` takes `emails` (owners and administrators) and the export has a last `description` column. `Milestone`, `MilestoneInput` and `MilestoneRelease` have an optional `releaseNotes` (an omitted value keeps the stored one); release notes list canceled issues and no longer escape `>` inside text. Milestone names are unique in any letter case (migration 00072 renamed existing duplicates to "name (2)"). An issue's creator can be left out of its notifications (`issue_unfollows`, set by a CSV import with `unfollow`), and a CSV import's move of a new issue to its row's status sends no `status_changed`. The Go server and TypeScript SDK were regenerated.
- **iOS today:** the Swift SDK in `packages/sdk-swift` was not regenerated (freeze), so it lacks the new fields; decoding ignores them. The app has no CSV import or export. Its milestone form sends `MilestoneInput` without `releaseNotes`, which keeps the stored introduction. A name that differs only in case from another milestone is now 409 `milestone_name_taken`, which the app shows as a generic error.
- **iOS needs:** regenerate the Swift SDK (if the generated `CsvImportField` is a closed enum, a returned mapping with `parent` or `milestone` must decode); show `releaseNotes` in the milestone form and release sheet if milestones are edited natively; say "A milestone with that name already exists" for `milestone_name_taken`; when creating a sub-issue, start it in the parent's open milestone, as the web does.
## 2026-12-14 — QA proposals, batch 5 (ADRs 0111–0113)

- **Server/web now (ADR 0111):** `IssueActivity.changes` (optional) lists what an `issue.updated` entry changed: `{field, to?}` with `to` the priority, a date, the parent's or the milestone's id. The web Activity reads "Parent set to KEY", "Milestone set to v2.2", "Due date removed". Migration 00078 adds the column; no existing field changed.
- **iOS today:** the Swift SDK was not regenerated; decoding ignores the new property, so edits still read as the bare "edited the issue". Nothing breaks.
- **iOS needs:** regenerate the Swift SDK; render `changes` in the activity list as the web does (unknown fields as a plain edit).
- **Server/web now (ADR 0112):** `ViewDisplay.hideClosedAfterDays` (optional, 1–365): the board's cards and counts leave out Done and Canceled issues closed more than that many days ago; `POST /issues/query` takes the same optional `hideClosedAfterDays` query parameter. The web sets it in a board's View options.
- **iOS today:** the board cards endpoint already applies it, so iOS boards show the same cards; the app does not show or keep the option. Saving a view's display from iOS would drop the field (iOS sends the display it decoded), turning the option off.
- **iOS needs:** decode and send back `hideClosedAfterDays` when saving a view; optionally offer the choice and the "hidden" note.
- **Server/web now (ADR 0113):** `GET /workspaces/{workspace}/approvals/issues` (`listIssuesAwaitingApproval`) pages the issues waiting for the caller's workflow approval; the web lists them on the Approvals page.
- **iOS today:** approvals are given from issue detail only; nothing lists waiting issues.
- **iOS needs:** optionally a "Waiting for your approval" list from the new endpoint (additive; nothing breaks without it).

## 2026-12-15 — ADR 0114: project moves follow a closed workflow's rules

- **Server/web now:** `POST /issues/{issue}/move` into a type whose workflow has open transitions off is 422 `move_status_unreachable` (with `failedRules`) when the destination's rules would not let the mover reach the issue's status, unless both projects use the same workflow version. The web's Move to project dialog explains the refusal. The `moveIssue` and `Problem.failedRules` descriptions changed; no schema changed. `issue.moved` and manual `workflow.settings_updated` audit records now have details.
- **iOS today:** if the app moves issues between projects, it shows the problem's title ("The destination workflow's rules don't let the issue arrive in its current status. …"), which is readable. Nothing breaks.
- **iOS needs:** regenerate the Swift SDK (descriptions only); optionally phrase `move_status_unreachable` with `failedRules` as the web does.
## 2026-12-15 — ADR 0118: CSV description column is plain text (QA run 2, batch F5)

- **Server/web now:** the `description` column of the saved-view CSV export is plain text (no Markdown escaping or markup) so an export imports back unchanged; no contract change. The release notes of a milestone leave out a done issue whose sub-issues are listed as done. (Reversed 2026-12-17, ADR 0118 amendment: they now list the done parent and leave out its done sub-issues.)
- **iOS today:** the app has no CSV import or export; its release-notes view shows the server's text.
- **iOS needs:** nothing.
## QA fix run 2, batch F7 (2026-12-15): session methods, sessions end on factor changes (ADR 0120)

- **Server/web now:** `GET /me/sessions` leaves out sessions waiting for their second step and its `authMethod` can now also be `totp`, `recovery_code`, `invite` and `setup` (the web names each). Turning on a person's first second factor (authenticator or passkey) ends their other sessions, browser and native; an administrator's second-factor reset ends all of the person's sessions. A password of white space only is refused with 422 and field error code `blank`; `PUT /me/password` names its error field `newPassword`; `PATCH /me/passkeys/{id}` without a name, or with one over 100 characters, is refused with 422 instead of clearing or cutting it; `POST /admin/invites` for an address with an open invitation is 409 `invite_exists`.
- **iOS today:** the app (frozen) shows unknown `authMethod` values as text or not at all, and a native session can be ended by the new rules, which it already handles as any other revoked session (401, sign in again). Nothing breaks.
- **iOS needs:** show the new `authMethod` values; read the `newPassword` field name and the `blank` code if the app sets passwords; send a passkey name on rename.
## 2026-12-15 — ADR 0117: pasted content the server takes, refusal reasons, canonical form (QA fix run 2, batch F4)

- **Server/web now:** a 422 `invalid_document` field error carries `message` with the reason (another issue's image, a mention or issue reference the writer may not use, more than 100 references, over 1 MB, or unstorable content). The server stores descriptions, comments and template descriptions in canonical form (no null or default attributes, no `textAlign: "left"`, no empty `marks`/`attrs`/`content`). `packages/editor` turns another issue's pasted attachment image into its file name (host option `ownsAttachment`), saves only attributes and addresses the server takes, reads a copied issue reference's id back, and keeps Markdown links with other schemes as typed.
- **iOS today:** nothing breaks: the contract is unchanged and the reason is an optional field. The frozen editor bundle still keeps a pasted attachment image of another issue and the attributes listed in ADR 0117, so such a paste is refused on save as before, now with a reason the app shows only if it reads `message`.
- **iOS needs:** rebuild the editor bundle (`pnpm --filter @schoty/editor build`) and pass `ownsAttachment` with the issue's ready image attachments; show `FieldError.message` for `invalid_document`.
- **Server/web now (ADR 0119):** `ViewDisplay.hideReleased` (optional boolean): a board's cards and counts also leave out Done and Canceled issues of released milestones; `POST /issues/query` takes the optional `hideReleased` query parameter, and an explicit `hideClosedAfterDays` outside 1–365 (0 included) is now 422 `invalid_hide_closed_after_days`. The web offers it in a board's View options, and "Closed more than 1 day ago".
- **iOS today:** the board cards endpoint already applies it; the app does not show or keep the option, and saving a view's display from iOS drops it (as for `hideClosedAfterDays`). iOS never sends `hideClosedAfterDays=0`.
- **iOS needs:** decode and send back `hideReleased` when saving a view; optionally offer the option and the "hidden" note.

## QA fix run 3, batch G1 (2026-12-15): closed workflow statuses on binding and same-version moves (ADR 0121)

- **Server/web now:** `PUT /projects/{project}/issue-types/{type}/workflow` by a project manager (not a workspace owner or admin) to a workflow with open transitions off is 409 `binding_status_unreachable` (with `detail` naming the issues and `failedRules`) when an issue sits in a status the manager could not reach under that version. `POST /issues/{issue}/move` between two bindings of the same workflow version now also checks the destination's rules (role, fields, links), with approvals counted as given; `failedRules` of `move_status_unreachable` can now name a rule on a transition further back (for example `approvals`). Bindings are audited with details. Descriptions changed; no schema changed.
- **iOS today:** the app (frozen) does not bind workflows; a refused move shows the problem's title, as before.
- **iOS needs:** regenerate the Swift SDK (descriptions only); optionally phrase `approvals` in a refused move as the web does.
- **Server/web now (ADR 0122):** custom field names are unique per workspace in any letter case: creating or renaming to a taken name is 409 `field_name_taken`, and migration 00086 renamed existing duplicates (" (2)", …). `WorkflowTransitionPage.approvalsNeeded` (optional boolean) says whether a transition from the issue's current status needs approvals; the web offers Approve only then, and shows an inactive field only where the issue has a value, read-only with Clear.
- **iOS today:** the app (frozen) does not create fields; it ignores `approvalsNeeded`. Nothing breaks.
- **iOS needs:** offer Approve only when `approvalsNeeded` is true; show inactive fields read-only.

## 2026-12-15 — ADR 0125: pasted colours, table spans and size limits (QA fix run 3, batch G3)

- **Server/web now:** `invalid_document` field errors name the limit a document is over (nesting, more than 10,000 nodes, over 1 MB). `packages/editor` saves pasted rgb() and named colours as #rrggbb, reads pasted table spans over 100 as 1, and refuses a paste or drop that would put the text over the server's limits (host option `onPasteRefused`).
- **iOS today:** nothing breaks: the contract is unchanged. The frozen editor bundle still drops pasted rgb() colours, widens tables for an oversized span and takes an oversized paste, which the server refuses on save as before, now with a message naming the limit.
- **iOS needs:** rebuild the editor bundle (`pnpm --filter @schoty/editor build`), pass `onPasteRefused` and say why a paste was not applied; show `FieldError.message`.

## QA fix run 3, batch G4 (2026-12-15): invisible passwords, password length, sign-out count (ADR 0127)

- **Server/web now:** a password of only white space or invisible characters is refused with the `blank` field code (new wording); the 12–256 password length counts characters, and the contract's change-password and administrator set-password fields say `maxLength: 256`; `POST /me/sessions/revoke-others` returns in `revoked` only the ended sessions `GET /me/sessions` listed; `PATCH /me/passkeys/{passkey}` refuses a blank name with 422; migration 00092 turns pre-upgrade second-step sessions' `authMethod` into `totp` or `recovery_code`.
- **iOS today:** nothing breaks: the server never accepted longer passwords, and the app shows a refusal's message as text.
- **iOS needs:** nothing beyond regenerating the Swift SDK when the freeze lifts; if the app sets passwords, cap its fields at 256 characters, and if it reports "signed out of N sessions", read `revoked` as the listed sessions.

## 2026-12-15 — ADR 0129: CSV guard read back, link addresses, named row errors (QA fix run 3, batch G5)

- **Server/web now:** the CSV importer drops the formula guard's leading `'` (the export guards `'`-prefixed formula cells once more), the description column writes links as `text (address)`, and `CsvRowError.value` is also sent for `invalid_date`, `unknown_label`, `unknown_assignee`, `status_unreachable` and `milestone_closed` (description change only; Go and TypeScript regenerated, Swift not). The recurring rule's "Next:" names the rule's zone in the web.
- **iOS today:** the app has no CSV import or export, so nothing changes for it; it shows a rule's next run as before.
- **iOS needs:** nothing for CSV; optionally name the rule's zone beside its next run.

## 2026-12-15 — ADR 0131: automation webhook retries (QA fix run 3, batch G6)

- **Server/web now:** `AutomationStep.status` can also be `canceled` (a step a finished run no longer waits on). Only 429, 5xx and transport errors of an automation webhook are retried; `X-Schoty-Delivery` is derived from run and node. Agent, automation and service identity requests refused for a field now have the titles "Check the fields of the agent request.", "Check the automation fields." and "Check the service identity fields." instead of "Check the issue fields." (same code `validation_failed`).
- **iOS today:** the app does not show automation runs, so the new step status reaches it nowhere; it shows problem titles as text. Nothing breaks.
- **iOS needs:** accept `canceled` if it ever decodes automation run steps (regenerate the Swift SDK).

## 2026-12-17 — ADR 0140, 0141: MCP Markdown, agent MCP tools, cost unknown (QA 419a3f8a, S2)

- **Server/web now:** `AgentRun.costUnknown` and `AgentUsageResult.costUnknown` (both required booleans) are new; usage without a cost no longer breaches a money budget or asks the run to cancel. The web shows "Cost unknown" instead of "Budget exceeded" for such runs. MCP `get_issue`/`update_issue` speak round-tripping Markdown and three agent tools were added (MCP only, not REST).
- **iOS today:** the generated Swift client does not know `costUnknown`; decoding ignores unknown keys, so nothing breaks. A run of unknown cost no longer shows as budget-exceeded in the app either, because `budgetBreached` stays false.
- **iOS needs:** regenerate the Swift SDK; show "Cost unknown" on runs with `costUnknown` where the app shows run budgets.

## 2026-12-18 — ADR 0144: custom fields in CSV import, bulk edit, list columns and sort (QA A17-4)

- **Server/web now:** the CSV import form takes `fieldMapping` (header to custom field id) and the result echoes it; row errors can be `invalid_value`/`not_applicable` on `customFields.<id>`. `IssueBulkChanges.customFields` sets or clears custom fields on every selected issue. `ViewDisplay.fieldColumns` lists custom field columns of a list view. The issue query also sorts single-select fields (option order). All additions are optional; Go and TypeScript regenerated, Swift not.
- **iOS today:** nothing breaks: the app ignores unknown properties, does not import CSV, and its bulk edit sends no custom fields. A list view with field columns shows only its built-in columns.
- **iOS needs:** regenerate the Swift SDK; show `fieldColumns` in list views and optionally offer custom fields in bulk edit and sort.

## 2026-12-18 — ADR 0143: member names and inactive assignees (QA 419a3f8a A17-6, A08-2, A12-2)

- **Server/web now:** new `GET /workspaces/{workspace}/people` (`listWorkspacePeople`: id, displayName, active, kind; every member, admin and owner gets all, a guest only themselves; `issues:read` for tokens). Issue `assigneeIds` and person-field values now include disabled accounts that are still members; keeping them on an issue is allowed, adding them is not. The web names people from the new list and marks disabled ones "(inactive)".
- **iOS today:** nothing breaks: the app ignores the new operation, and an id it cannot name falls back to its placeholder as before. It may now receive assignee ids of disabled people, which it shows as unnamed.
- **iOS needs:** regenerate the Swift SDK and name people from `listWorkspacePeople`, marking `active: false` as inactive; send back assignee lists that include kept disabled people.
## 2026-12-18 — ADR 0150: release-notes date in the reader's zone (QA 419a3f8a, A17-8)

- **Server/web now:** `GET …/milestones/{milestone}/release-notes` takes an optional `timeZone` query parameter for the "Released" line's day (UTC without it); the title no longer repeats a milestone name equal to the release name. Go and TypeScript regenerated, Swift not.
- **iOS today:** the app does not show release notes; nothing breaks.
- **iOS needs:** regenerate the Swift SDK; if it shows release notes, pass the display time zone.
## 2026-12-17 — ADR 0155: unmet transitions, role-aware resync, named status, quota detail (3.1.0 QA fixes, W2)

- **Server/web now:** `WorkflowTransitionPage.unavailable` (new `UnavailableTransition`: `id`, `name`, `to`, `failedRules`) lists the transitions from the current status whose rules are not met; the web shows them disabled in the Status menu. A grant or revoke that only changes someone's role in a project they can read now sends `resync_required` (`access_changed`). A `status_changed` notification carries the new status's name in `message`. An `attachment_quota` refusal's `detail` says how much of the quota is left. Go and TypeScript clients regenerated; Swift not.
- **iOS today:** nothing breaks: the new array is optional to read, `resync_required` was already handled by refetching, `message` is optional, and problem details are shown as text.
- **iOS needs:** regenerate the Swift SDK; optionally show unavailable transitions disabled with their reason, and show the status name in status-change notifications.

## 2026-12-18 — Swift SDK regenerated in packages/sdk-swift (3.1.0 integration)

- **Done:** `packages/sdk-swift/Sources/SchotyAPI` regenerated from the current contract with the pinned generator (swift-openapi-generator 1.14.4, `Generator/Package.resolved`), on Linux in Docker: `docker run --rm -v "$PWD/packages:/packages" swift:6.2 bash -c 'cp -r /packages/sdk-swift/Generator /tmp/gen && cd /tmp/gen && swift run -c release swift-openapi-generator generate --config /packages/sdk-swift/Generator/openapi-generator-config.yaml --output-directory /packages/sdk-swift/Sources/SchotyAPI /packages/api-contract/openapi.yaml'` (Swift 6.0 cannot resolve the generator, which needs tools version 6.2). It closes the drift every entry since 2026-12-10 recorded as "Swift not regenerated". `apps/ios/` is untouched. The SDK's own tests pass on Linux (`swift test`, 21 of 21, after `preferencesPatchSendsAccent` sends the fixture's `timeZone`; on the stale SDK 19 of 21 passed).
- **Not verified:** the iOS app was not built against the regenerated SDK (no Xcode here, freeze). New enum cases and new operations are additive; an app `switch` over a generated enum without `default` may now need one.
- **iOS needs:** when the freeze lifts, `task test-ios` first; fix any compile error from the new enum cases before other iOS work.

## 2026-12-18 — Board moves name the rules that blocked them

- **Server/web now:** `POST /views/{view}/move-card` answers 422 `transition_unavailable` with `failedRules` when a defined transition into the column exists but its condition is not met (before, a failed condition dropped the transition and the refusal named no rule). With no transition into the column at all, `failedRules` is still absent; the web board then says the workflow has no transition from the card's column to the target and points to the Status menu. No schema changed.
- **iOS today:** nothing breaks; `failedRules` was already read for this code.
- **iOS needs:** optionally phrase the board refusal without `failedRules` as the web does.

## 2026-12-22 — QA f275947, css

- Text colours in descriptions and comments: draw the seven stored hex values with the shades in `tokens.css` (`--text-*`, ADR 0170); the stored values are unchanged.
- Optional, to match the web: darker tertiary text (#626978 light, #939aa7 dark), light success green (#1b6e44), 3:1 control edges.

## 2026-12-22 — QA f275947, shell

- Nothing is required: the API is unchanged. Optional later: open archived projects read-only (ADR 0171), drop an issue's viewers on `presence_denied`, and treat 2.5 missed heartbeats as a lost stream.

## 2026-12-22 — Server rules and additive API after QA f275947 (ADR 0172 to 0174)

- **Server/web now:** new refusals (422 `invalid_characters`, 422 `invalid_date` outside 1900–2200, 409 `label_name_taken` across scopes, 409 `milestone_released` and `milestone_closed`, 415), 403 or 404 before `recent_auth_required`, no new version for an update that changes nothing, "Name not shown" in name fields for guests, and additive parameters: `order=newest`, `group`/`groupCounts`, `kind` on read-all, `kindUnreadCount`, `unfinished=true`, null dates on issue create.
- **iOS today:** nothing was regenerated or built. The new codes arrive as problem details with a title and messages. Comments and activity keep their old order without `order`.
- **iOS needs:** see `strict.md` for unknown properties; regenerate the Swift SDK; read comments and activity newest first so a long discussion opens at its end; use `kindUnreadCount` and `kind` for the inbox filter; load agent runs per group; show a label's scope.

## 2026-12-22 — The server refuses unknown request input (ADR 0174)

- **Server/web now:** unknown or repeated JSON properties and unknown query parameters are 400 with `unknown_property`, `duplicate_property` or `unknown_parameter` in `fieldErrors`.
- **iOS today:** not checked against this.
- **iOS needs:** when the freeze lifts, run `task test-ios` against a current server and drop whatever it is told to.

## 2026-12-22 — QA f275947, search

- Optional (ADR 0175): search results can show `status` and `projectName`, and a label or person result could open the issues that have it. Nothing breaks without it.

## 2026-12-22 — QA f275947, issue

- Optional (ADR 0177): show the file's name on `attachment.created` and `attachment.deleted` activity entries (`changes[0].to`, field `attachment`).
- Optional: treat a 412 as a conflict only when the same field changed; send null dates when a template's date was cleared; rebuild the editor bundle for the caret after an inserted image.

## 2026-12-22 — QA f275947, board

- `ViewDisplay.cardFields` has two more values, `milestone` and `children`: regenerate the Swift SDK, keep unknown values when saving a view, and hide those parts of a card when a list leaves them out.
- Optional, to match the web: name the open blockers before a move, open Move on the card's present place, mark overdue issues in lists.

## 2026-12-22 — QA f275947, settings

- Optional (ADR 0179): show `unmetRules` (field names, approval counts) in the status picker and send missing fields with the transition; list statuses by category; use `transitions?to=` for a target status; hide controls by the same rules as `may.ts`; Discard draft.

## 2026-12-22 — QA f275947, agents

- Optional: show an approval's `payload` (for `permission` the tool and every input field) on the card and label `summary` as the agent's words (ADR 0178); put `queued` runs under attention; mark several notifications with `PUT /workspaces/{workspace}/notifications`; pass `kind` to read-all; show label scopes.

## 2026-12-22 — Invitations, audit names, reset of disabled accounts, plugin delivery reasons (ADR 0180)

- **Server/web now:** `WorkspaceInvite.createdBy`, `createdByName`; `POST …/invites/{invite}/renew`; expired invitations in the list; 403 `invite_wrong_account` and `account_disabled`; `AuditEvent.targetName`; `AdminUser.importPlaceholder`; `InviteList.nextCursor`; `PluginReview.endpointWarning`; `PluginDelivery.dropReason` has two more values and `lastError`; `optional` on `GET /me` and `/me/preferences`; 422 `git_host_unreachable`.
- **iOS today:** nothing was regenerated.
- **iOS needs:** regenerate the Swift SDK; show the two new refusals; mark expired invitations if it lists them.

## 2026-12-22 — QA f275947, data

- Nothing is required (ADR 0181 is additive). Optional later: `WorkspaceImport` and `Me.recentAuthSeconds` are not used on iOS, and if the app ever saves a CSV export for Excel it should put the byte order mark in front, as the web does.

## 2026-12-22 — QA f275947, copy

- Optional, wording only: "sub-issue" for child issue and subtask; the date formats and wording rules in docs/06.

## 2026-12-23 — Review of the QA fixes

- **Server/web now:** a resumed event stream is told `access_changed` when access changed while it was away; an unknown `order` answers 422; approval payloads are checked for exact names (ADR 0178).
- **iOS needs:** show a plan or question payload with names it does not know as it was sent, never as a plan without tools; on `access_changed`, keep unsaved text while reading again (ADR 0023).

## 2026-12-25 — Follow-up runs (ADR 0199)

- **Server/web now:** `POST …/agent-runs/{agentRun}/follow-ups`, `AgentRun.followUpOf`, `instructions` and `followCi`, `followCi` when queueing a run; 409 `no_pull_request` and `pull_request_closed`.
- **iOS needs:** regenerate the Swift SDK; optional: "Fix pull request" on a run and the instructions on the run's page.

## 2026-12-26 — Deleting agent runs (ADR 0203)

- **Server/web now:** `DELETE …/agent-runs/{agentRun}` for failed and canceled runs; event `project.agent_runs_changed`.
- **iOS needs:** read a project's runs again on that event; optional: Delete on a failed or canceled run.

## 2026-12-26 — A project's default assignee (ADR 0204)

- **Server/web now:** `Project.defaultAssigneeId`, also in `ProjectUpdate` (null clears it). An issue made without `assigneeIds` goes to that person; an empty list means nobody.
- **iOS needs:** show the default in New issue and send an empty list when it is taken off; optional: the setting in the project's settings.

## 2026-12-26 — Asking for changes to a plan (ADR 0205)

- **Server/web now:** `POST …/approvals/{approval}/request-changes`, approval state `changes_requested`, `Approval.revisable`; `answer` then holds the changes.
- **iOS needs:** regenerate the Swift SDK, know the new state; "Request changes" on a plan with `revisable`, and the old plan hidden once it was sent back.

## 2026-12-27 — Changes to a merged pull request (ADR 0207)

- **Server/web now:** a follow-up of a run whose pull request was merged is accepted, needs `instructions` and opens its own pull request; `pull_request_closed` only for one closed without merging. "Fix pull request" is called "Request changes".
- **iOS needs:** regenerate the Swift SDK; optional: the same action and name.
