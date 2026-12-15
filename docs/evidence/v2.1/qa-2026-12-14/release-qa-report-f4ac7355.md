# Schoty release QA report: `f4ac7355`

This copy: `findings.json` (merged findings) beside this file, per-agent reports in `agents/A00.md` to `A17.md` and `agents/C01.md` (confirmation). `$RUN` is the run directory on the machine that ran the fleet; the `evidence/` paths (screenshots, traces, server logs, about 190 MB) live there and are not in the repository. Private network addresses, the production host name and local paths are replaced with placeholders.

## 1. Verdict

**Ready, with two decisions to make before you upgrade production.**

No agent found a Blocker: no data loss or corruption, no failure of install, upgrade, backup, restore or sign-in, and no way for one user to read or change another workspace's data. The upgrade from production's build (`nightly-e0593e9`) worked in three rehearsals with about 1.8 seconds of downtime, and rollback by restore worked twice. Two Majors are confirmed; both have workarounds and neither touches stored data.

The two decisions:

1. **Open transitions (ADR 0093).** The upgrade turns "Open transitions" on for every existing workflow. With it on, an approval, required field or role condition on a transition can be walked around in two moves. Untick it on any workflow whose rules you rely on, straight after the upgrade. See section 5.
2. **Production's Compose layout.** Production still runs backups inside the app container with the database owner credentials (the layout from before ADR 0069). Backups are running. Decide whether to move to the current layout (`migrate` and `backup` services) at this upgrade. That move was not rehearsed in this run. See section 5.

Counts after merging duplicates: **0 Blocker, 2 Major, 55 Minor, 58 Polish, 29 Question** (160 findings reported, 144 after merging).

## 2. What was tested

| Item | Value |
|---|---|
| Commit | `f4ac7355de20bc0a7caf489622804afd2f0f5ff4` (`develop` head, "Default board shows a Canceled column (ADR 0096) (#42)"). GitHub `ci` and `image` runs both succeeded. `develop` did not move during the run. |
| Dev deploy | Woodpecker pipeline 15, branch `develop`. `https://schoty-dev.latte.cx` reports `2.1.0-dev+f4ac7355`; `<dev-admin>` sign-in verified. |
| Image under test | `schoty:qa-f4ac7355`, built locally from the pinned commit with `deploy/Dockerfile`, linux/amd64 (the same architecture as production). A13 repeated the upgrade with the published `ghcr.io/masonbesmer/schoty:nightly-f4ac735`. |
| Date | 2026-12-14, 12:25 to 14:25 CST, about 2 hours of wall time |
| Machine | Windows 11 IoT Enterprise LTSC 2024, amd64. Docker Desktop (Linux engine 29.10.1), 32 CPUs and 15.4 GB of memory available to Docker. |
| Agents | 18 fleet agents (A00 to A17) and 1 confirmation agent (C01), all Opus. Up to ten ran at once; memory use stayed near 1.2 GB. The plan's fixed waves became a rolling pool, because agents finished in 12 to 35 minutes instead of 90. A06 was sent back for a second pass on its gaps. |
| Production | Not written to. Two health reads (orchestrator), one health read (A13), and a read-only configuration audit through <production-host>. Health reported `nightly-e0593e9` before and after the run. |

### Dependencies (plan section 4.1)

| Dependency | Found | Verdict |
|---|---|---|
| Git and a clone | 2.56.1, `<owner checkout>` | OK |
| Docker with Compose v2 | CLI 29.6.2, Compose v5.3.1; daemon was down at first, started by Mason | OK |
| Node 22+ and pnpm 11 | Node 26.15.0, corepack 0.36.0, pnpm 11.10.0 | OK |
| Playwright Chromium | 1.65.1, headless shell downloaded | OK |
| curl, openssl, python3, jq | present; jq 1.8.2 installed with winget during preflight, with Mason's approval | OK |
| Free ports | none of the plan's ranges were in use | OK |
| Disk | 777 GB free | OK |
| Network and home lab LAN | GitHub, GHCR, npm; dev, production and `ci.latte.cx` reachable | OK |
| `gh` signed in | 2.96.0 | OK |
| Woodpecker token | not on this machine; the pipeline was started from claudebox, where the token lives | OK |
| Go 1.27 | 1.27.5 | OK |
| go-task | missing | Scripts were called directly |
| SSH to <production-host> | no entry in `~/.ssh/config`; reachable through XPipe, used by the orchestrator only | Audit done by the orchestrator, not A13 |
| `claude` CLI logged in | installed, but reports not logged in inside the agent's shell | `test-mcp-client` not run |
| `~/.schoty-dev-github-token`, Ollama | missing | `test-github-live`, `test-ollama-live` not run |

Two adjustments for Windows, neither a product problem: the worktree was created with LF line endings (the system git setting `core.autocrlf=true` otherwise breaks the shell scripts), and the wrapper turns off Git Bash path rewriting.

## 3. Fix before release

**None.** No Blocker was reported by any agent.

## 4. Should fix

Two confirmed Majors, then four items that were reported as Major and changed on review. All six were reproduced by C01 on newly created instances from the written steps alone.

### A05-1 (Major, Confirmed): a pasted image with an `http://` address makes the description impossible to save

- **What you see.** You paste rich text copied from a web page served over `http://` (a LAN dashboard, a wiki). From then on nothing you type in that description saves. The alert reads: "Check the issue fields. Your description edit is still here. Try again / Discard my edits". "Try again" fails the same way. Nothing names the image.
- **Steps.** 1. Open an issue, type in Description, wait for Saved. 2. Paste HTML containing `<img src="http://example.test/logo.png">`. 3. Type more text and wait.
- **Request and response.** Every `PATCH /api/v2/workspaces/{workspace}/issues/{issue}` after the paste carries `{"type":"image","attrs":{"src":"http://example.test/logo.png","alt":"logo"}}` and answers:
  `422 {"code":"validation_failed","fieldErrors":[{"code":"invalid_document","field":"description"}],"title":"Check the issue fields."}`
- **Server log.** `"method":"PATCH","route":"/api/v2/workspaces/{workspace}/issues/{issue}","status":422`. No detail logged.
- **Expected.** ADR 0005 line 8: "images only `schoty-attachment:<uuid>` or https". The server is right to refuse; the editor should drop or flag the image, as ADR 0085 line 22 does for invalid pasted colours. `https://` images save; `data:` images are dropped.
- **Reproduced.** 3 of 3 (C01), plus A05's own runs.
- **Workaround.** Click the broken image, press Delete, then click "Try again". Autosave does not resume without that click.
- **Evidence.** `evidence/C01/A05-1-31-r1.txt`, `A05-1-32-r2.txt`, `A05-1-31-r3.txt`, `A05-1-*-http.png`; `evidence/A05/`.

### A15-1 (Major, Confirmed, phone widths only): Start date and Due date pickers open above the top of the screen

- **What you see.** In the issue view on a narrow screen, tapping Start date or Due date opens the picker mostly or entirely off screen, so no date can be picked.
- **Measured** (top / bottom of the popover in px): 375×812 touch: −542 / 254. 375×667 touch: −687 / −36 (entirely off screen). 640×400 at 200%: −826 / −442 (entirely off screen). 1280×800: 50 / 606 (fine).
- **Expected.** ADR 0071 line 18: "200% text without horizontal scrolling, responsive touch targets".
- **Reproduced.** Every narrow size tried, both fields, with and without touch.
- **Workaround.** Due date: the issue's "…" menu › "Due date…" opens a dialog on screen (verified). Start date has no such menu item; rotate to landscape or widen the window. The New issue dialog and board card date chip open correctly (A15).
- **Likely cause.** Placement in `apps/web/src/.../Popover.tsx` `place()` combined with the 1042 px tall two-month grid on touch screens. Not traced.
- **Evidence.** `evidence/C01/A15-1-32-r1.txt`, `A15-1-32-r2.txt`, `A15-1-32-r2-*-Duedate.png`; `evidence/A15/`.
- **Severity note.** Major only if you use Schoty from a phone browser. The iOS app is out of scope and unaffected by this web layout.

### Reported as Major, changed on review

| ID | Verdict | Final | What it is | Workaround |
|---|---|---|---|---|
| A07-1 (also A13-1, A10-3) | Intended (ADR 0093 section 2) | Question, decide before upgrade | With open transitions on, a rule guards only its own from→to pair. To do → In progress is refused for a missing approval; To do → Backlog → In progress succeeds. Same for a required field and a role condition, through bulk edit, automation rules and MCP `transition_issue`. | Untick "Open transitions" on the workflow. Verified: every bypass then returns 422. |
| A07-3 | Confirmed | Minor (Major if you plan custom issue types) | A type added under Settings › Types and fields appears in no project and the UI has no control to enable it. `POST /issues` with it answers `422 {"code":"invalid_issue_workflow","title":"The project does not support this issue type or status."}` | `PUT /workspaces/{w}/projects/{p}/issue-types/{key}` with `If-Match` and `{"active":true,"fields":[]}` (verified). |
| A05-2 | Confirmed | Minor | Description text not yet saved is lost on reload or tab close with no warning, including text the alert has just said "is still here" after a failed save. ADR 0085 line 19 promises it only "in the session". | Wait for "Saved" before reloading; after a failed save click "Try again" first. |
| A05-3 | Confirmed | Minor | A comment typed but not sent is discarded on closing the issue, switching issues, Back or reload. Escape keeps it, as documented. Comment drafts are not specified anywhere. | Send before leaving the issue. |

## 5. Upgrade to production

Source: A13 (`findings/A13.md`, three rehearsals on instances 13 and 23) and the orchestrator's read-only audit (`evidence/orchestrator/production-config-audit.md`).

### Result of the rehearsal

| Check | Result |
|---|---|
| Migrations | 00064_status_history, 00065_user_time_zone, 00066_default_board_canceled (schema 63 to 66). `admin upgrade check` listed exactly `[64, 65, 66]`. `migrate` exited 0 in all three runs. |
| Downtime | 1883, 1795 and 1714 ms from the last 200 on the old build to the first 200 on the new one. `docker compose up` returned after about 7.6 s. Measured with 24 issues; a large database was not tested. |
| Data | 24 issues, 7 comments, 2 attachments (SHA-256 identical), 6 saved views, 2 users, 1 workflow: no unintended change. Sign-in sessions survived. |
| 00064 | The 20 issues that had been transitioned got one status-history row each; the 4 never moved got none. |
| 00065 | `timeZone` is null for existing users. |
| 00066 | Untouched default boards gained a Canceled column. The board with an edited filter was left alone. A board with only renamed columns did get it, which matches ADR 0096 (it tests the filter only). |
| Old image on the upgraded database | Refuses to start and writes nothing: `database refused: database schema 66 is newer than this binary (63): run the release that migrated it, or restore a backup taken before the upgrade` |
| Rollback | Restoring the pre-upgrade archive onto a clean old installation gave 0 differences, twice. |
| Published image | The same upgrade passed with `ghcr.io/masonbesmer/schoty:nightly-f4ac735`. |

### Open transitions after the upgrade

Confirmed. Migration 00064 sets `open_transitions` to true on every existing workflow. On A13's custom workflow "Strict ops" (7 defined transitions), triage → shipped and dropped → doing both returned 200 after the upgrade. After `PUT …/workflows/{id}/settings {"openTransitions": false}`, ready → shipped returned `422 transition_unavailable` again. A project on the built-in workflow cannot be restricted at all: you must create a workflow, publish it, bind it to every type of the project, and untick the box (A07-2). New workflows also start with the box ticked.

### The production backup question

Answered by the orchestrator through <production-host>, read-only.

- Production **is** taking backups. `schoty admin backup list` shows archives for 2026-12-10 15:40Z and daily at 02:00Z on 12-11, 12-12, 12-13 and 12-14.
- They run inside `schoty-app-1`. That container has `SCHOTY_DB_OWNER_USER` and the owner password secret, and `SCHOTY_BACKUP_RUNNER` is not set. There is no `backup` container and no `migrate` container. This is the layout from before ADR 0069, in which the network-facing process holds the database owner credentials.
- Production's image tag is the floating `ghcr.io/masonbesmer/schoty:nightly`, so `docker compose pull` moves it to whatever is newest.
- The archives are on the `schoty_backup-data` volume on the same host only.

### Runbook

Steps 1 to 4 are the commands that worked in rehearsal, on the repository's Compose layout. Production is on the older single-app layout, so two things differ and were **not** rehearsed: run `admin backup` commands with `exec app` (production has no `backup` service), and the switch of production's Compose file to the current layout. If you make that switch, do it as its own step after the upgrade has settled, and take the step 1 backup first.

1. **Back up and copy off the host.**
   ```sh
   docker compose exec app /usr/local/bin/schoty admin backup create      # note "archive": schoty-backup-<ts>.tar.gz
   mkdir -p restore && docker compose cp app:/var/lib/schoty-backups/<archive> restore/
   # copy restore/<archive> and secrets/master_key off <production-host>
   ```
   Rehearsed with `exec backup` / `cp backup:`. After this, take no other backup today: a second backup on the same day deletes this archive from the volume (A13-2). The 02:00Z scheduled run counts.
2. **Pin and check the new image.**
   ```sh
   docker pull ghcr.io/masonbesmer/schoty:nightly-f4ac735
   SCHOTY_IMAGE=ghcr.io/masonbesmer/schoty:nightly-f4ac735 docker compose run --rm --no-deps app admin upgrade check
   #   expect "current_schema": 63, "pending_migrations": [64, 65, 66], "supported": true
   ```
   Rehearsed with `run … backup admin upgrade check`. Ignore its `last_verified_backup` field; it can name an archive that no longer exists (A13-3). Nightly images are not cosign-signed.
3. **Upgrade.** Set the image to `ghcr.io/masonbesmer/schoty:nightly-f4ac735` in production's `.env` or Compose file, then `docker compose up -d --no-build --wait`.
4. **Check.**
   ```sh
   docker compose ps -a
   curl -fsS https://schoty.latte.cx/api/v2/health          # "version":"nightly-f4ac735"
   ```
   Sign in, open recent issues and an attachment, look at a default board (Canceled column) and an issue's State History. Then **Settings › Workflows: untick "Open transitions"** on every workflow whose rules must hold.
5. **Tell anyone with a tab open to reload.** A tab left open across a deploy goes white when it next opens an issue (A14-2).

**Rollback** (rehearsed twice): restore the step 1 archive onto a clean installation of `nightly-e0593e9` in a separate directory and project name. Do not point the old image at upgraded data. Omit `--identity` unless the archive is age-encrypted (A13-4). Everyone signs in again afterwards. Full commands: `findings/A13.md`, "Upgrade runbook for production".

## 6. Smaller findings

| ID | Area | Title | Severity | Also reported as |
|---|---|---|---|---|
| A00-1 | Board > default board layout (accessibility); release gate … | The default board of a project with no visible issues fails the WCAG check: .board scrolls horizontally but cannot get keyboard focus (axe scrollable-region-focusable), so the e2e gate fails at V21-3 and skips 7 later tests | Minor | A06-3 |
| A01-1 | Auth › session middleware / availability | While the database is unreachable, every signed-in API request answers 401 "Sign in required" instead of 503. | Minor | A09-2, A11-1 |
| A01-9 | Admin › password recovery | The web app cannot issue a password-reset token; /reset is reachable only with a token from the API. | Minor | A03-7 |
| A02-1 | Account › Passkeys | Adding a second passkey from an authenticator that already holds one shows "Could not complete the request. Check your connection and try again." next to a leftover "Passkey added." | Minor |  |
| A02-2 | Preferences › display time zone › date-time entry | A date-time typed for a time skipped by the spring DST change is saved one hour earlier, not later, in time zones west of UTC. | Minor |  |
| A02-3 | Account › Appearance › Time zone | The time zone picker lists only old zone names (Asia/Calcutta, Europe/Kiev, Asia/Saigon …), so searching "Kolkata", "Kyiv", "Ho Chi Minh", "Kathmandu" or "New_York" finds nothing. | Minor |  |
| A02-4 | Account › Two-step verification › Set up authenticator | Setting up an authenticator shows only a 32-character text key: no QR code and no otpauth link, although the API returns otpauthUri. | Minor |  |
| A03-1 | Settings › Projects › <project> › Access grants | A project manager who is not a workspace owner or admin cannot grant project access in the UI: the person list is empty and existing grants show as "Person". | Minor |  |
| A03-2 | Settings › Members › Invitations; /invite | Accepting a workspace invitation needs the workspace ID, and the inviter's UI never shows it, only the token. | Minor |  |
| A03-3 | /admin › People › Manage › Status | An instance administrator can disable an account that is the only owner of a workspace, which leaves that workspace with no active owner. | Minor |  |
| A03-4 | Settings › Audit log (workspace) | Audit events for membership, grant and project changes carry no details, and undoing a project delete is logged as the same action as unarchiving it. | Minor |  |
| A03-5 | Issue view › Created by, Activity | Viewers and guests see a current workspace owner as "Former member" (Created by) and "Someone" (Activity). | Minor |  |
| A03-6 | Settings › Projects › New project | The project create form cannot create a project whose name has no ASCII letters or digits, or whose name matches an existing, deleted or purged project. The error names a slug field the form does not have. | Minor |  |
| A03-15 | /invite (existing account, signed in) | An existing account whose sign-in is older than 10 minutes cannot accept a workspace invitation from /invite: the page says "Confirm your password again to continue." but offers no way to do it. | Minor |  |
| A04-1 | New issue dialog › Due date; Issue view › Start date / Due … | Typing a five-digit year in the due or start date field blanks the whole app ("Invalid time value"). | Minor |  |
| A04-2 | Navigation › opening an issue link in a new tab | Ctrl-click (and Shift-click) on issue links opens the issue in the same tab instead of a new tab. | Minor |  |
| A04-3 | New issue dialog › Parent | The New issue dialog's Parent picker offers issues from other projects, and picking one makes Create fail with only "Check the issue fields." | Minor |  |
| A04-4 | Issue view › properties, Add relation, New issue | Issue edits refused for a specific field show only "Check the issue fields." without saying what is wrong. | Minor | A08-5, A10-5 |
| A04-5 | Delete to trash › parent with trashed children | A parent whose only child is already in the trash cannot be trashed without "detaching" it, and detaching silently drops the trashed child's parent link. | Minor |  |
| A05-2 | Issue view › Description autosave | Description text that has not saved yet is lost without warning on reload, tab close or a full page navigation, including text the app has just told the person "is still here" after a failed save. | Minor |  |
| A05-3 | Issue view › Comment box | A comment typed but not yet sent is discarded silently when the issue view is closed, when the person switches to another issue, or on reload. | Minor |  |
| A05-4 | Description editor › Format menu › Link | The format menu's link field silently does nothing for an address without a scheme (`example.com/b`) or a refused scheme (`javascript:`); no message says why. | Minor |  |
| A05-5 | Description editor › rendering | Checklists and quotes in the description editor have no styling: a checklist item shows a list bullet, then the checkbox, then its text on the next line, and a quote is only indented. | Minor |  |
| A05-6 | Attachments › file names | Attachment names with a right-to-left override are stored and shown as typed, so `\u202Egnp.exe` lists as "exe.png". | Minor |  |
| A06-1 | Board › keyboard move; Backlog › Move to board | After a card moves to another column (Alt+Left/Right, Move… dialog, Choose a transition dialog), and after backlog Move to board, keyboard focus drops to <body> | Minor | A15-5 |
| A06-2 | Board › drag within column | Picking up a card and dropping it on itself moves it to the bottom of its column | Minor |  |
| A06-4 | Board › background image | With a background image, board cards are almost transparent, so card text sits directly on the picture | Minor |  |
| A06-5 | Saved views › Duplicate | Duplicate of a board makes a board with no columns, and the page hides that every issue is unmapped | Minor |  |
| A06-6 | Saved views › delete | Saved views cannot be deleted from the web client | Minor |  |
| A06-10 | Board › read-only viewer | A read-only viewer's board still lets them drag cards, press Alt+Arrows and choose Move…, then every move fails with 403 | Minor |  |
| A07-3 | Settings › Types and fields › Issue types per project | A custom issue type added in Settings › Types and fields cannot be used: it is never added to existing or new projects, and the UI has no way to enable it for a project | Minor |  |
| A07-4 | Settings › Types and fields › New field (Date, Date and tim… | The field form offers Minimum and Maximum for Date and Date-and-time fields, but the server rejects any bound with the generic "The field or issue type definition is invalid." | Minor |  |
| A07-5 | Issues list › Bulk edit bar | The web bulk-edit bar cannot change assignees (or start date), although bulk edit defines add/remove assignees and the API supports them | Minor |  |
| A08-2 | CSV export › import round-trip | Importing a file exported from Schoty fails as a whole when any issue has an assignee: export writes display names, the import maps the same 'assignees' column as emails. | Minor |  |
| A09-1 | Real time › live refetch / server logging | When a live update cancels a request already in flight, the server logs an ERROR and records it as a 500. One viewer and 10 new issues produced 54 ERROR lines. | Minor | A03-12, A04-9, A05-7, A06-8 |
| A10-1 | Automation › run history | When a workflow validator (approvals) refuses an automation's "move to status" action, the run history says only "Step a1 failed: unexpected error." and nothing is logged. | Minor |  |
| A10-2 | Automation › dry run | An automation dry run reports "Would move START-4 to done" (would_run) for a transition that the workflow's approval validator then refuses. | Minor |  |
| A10-4 | Automation › outbound webhook action | An automation webhook action to a refused address (a private IP, or this server itself) is retried five times over about 6 minutes, and the run shows "Queued" with no error until the end. | Minor |  |
| A11-2 | MCP › session limits | The MCP session-cap 429 says "try again in a minute", but a slot frees only after 10 idle minutes, and no Retry-After is sent | Minor |  |
| A11-3 | MCP › agent tools / Agents › questions (ADR 0077) | MCP heartbeat_agent_run leaves out the answer to an agent's question, which REST heartbeat returns | Minor |  |
| A12-2 | Backups › backup worker | A backup interrupted by a crash leaves a hidden .partial archive and a .copy spool file in the backup volume that are never removed. | Minor |  |
| A12-3 | Issue › attachments, resilience | An attachment upload cut off by an app crash cannot be retried: every later PUT for that reservation answers 409 until it expires 30 minutes later. | Minor |  |
| A13-3 | Upgrade › admin upgrade check | admin upgrade check last_verified_backup (and Settings › Backups last success) can name an archive that no longer exists on the target, including one from another installation after a restore. | Minor | A12-4 |
| A13-4 | Docs › INSTALL › Restore | INSTALL restore step 4 always passes --identity /restore/schoty-backup.key, which fails for an unencrypted archive (the default). | Minor | A12-1 |
| A13-7 | Settings › Backups API | With the backup worker stopped, Back up now is refused with the title 'Backups are not configured on this server.' although they are configured. | Minor | A12-5 |
| A14-1 | Seed UI (/seed, ADR 0090) | /seed "Large (96 issues)" makes only 94 issues: two planned issues are always rejected because their due date is before their start date | Minor |  |
| A14-2 | Web shell › lazy Editor chunk; server static fallback | After a redeploy, a tab that was already open goes completely blank when it opens an issue, because a missing old /assets/*.js chunk is answered with index.html (200 text/html) | Minor |  |
| A14-3 | Board › load and issue close | With 94 issues the project board takes 0.5 to 1.1 s to show every card, mostly main-thread rendering, and closing an issue back to the board takes about 0.9 s | Minor |  |
| A15-2 | Project › Epics page (layout) | The Epics page hides epic titles below about 1100 px of window width, and the title is the only link to open the epic | Minor |  |
| A15-3 | Settings › Audit log, Settings › Backups and import (reflow) | Audit log and Backups tables push the whole page sideways at 375 px and at 200% text size | Minor |  |
| A15-4 | Issue view › Sub-issues (epic) at 375 px | An epic's sub-issue list is wider than a 375 px phone screen, so titles are cut by the screen edge and the page scrolls sideways | Minor |  |
| A15-6 | New issue dialog (short viewports) | In a short window (phone landscape, or 200% zoom) the New issue dialog's description field lies under the property buttons | Minor |  |
| A15-7 | Issue view › Description (keyboard, focus visible) | The issue description editor shows no focus indicator when tabbed into | Minor |  |
| A17-1 | Issue view › comment box › More inserts › Code block | Inserting a code block from "More inserts" turns the line being typed, mention included, into code. The mention is silently destroyed, so the person is never notified. | Minor |  |
| A17-2 | Issue view › layout at narrow content width | With a 1024 px wide window the issue view stacks the properties panel but keeps two scroll areas: the panel takes the bottom half and the description, sub-issues and comments get a ~300 px strip. | Minor |  |
| A00-2 | Developer tooling > test-plugin | deploy/test-plugin.sh fails when run directly because it relies on Taskfile.yml's global SCHOTY_SEED_STARTER=true, unlike test-client-auth.sh which sets it itself | Polish |  |
| A01-2 | Setup › /setup page; API contract | The setup form's button says "Create workspace", but setup creates no workspace in a production configuration. | Polish |  |
| A01-3 | Re-authentication › admin actions | The "Confirm your password" re-authentication dialog offers "Sign in again with single sign-on" on an instance without single sign-on. | Polish |  |
| A01-4 | Account › Change password; re-auth dialog; /reset | Wrong "current password" messages say "Incorrect email or password." on screens where no email is entered. | Polish |  |
| A01-5 | Sign-in › next parameter | A deep link to /admin does not survive sign-in; the person lands on the workspace home. | Polish |  |
| A01-6 | CLI | `schoty admin setup-token --help` ignores the flag and issues a live setup token; `schoty --help` is "unknown command". | Polish |  |
| A01-7 | First run › workspace and project creation | First-run empty states give little guidance: the owner's empty project list has no create action, and an invalid workspace slug gets only "Please match the requested format." | Polish |  |
| A01-8 | Account › Sessions | Account › Sessions lists every session as "Browser" with only a time, and there is no "sign out all other sessions" control. | Polish |  |
| A02-5 | Workspace › two-step verification requirement (ADR 0057) | When an owner stops requiring two-step verification, members already on the "Two-step verification required" screen stay locked on it until they reload or press "I've set it up". | Polish |  |
| A02-8 | Preferences API › timeZone validation | /me/preferences accepts "posixrules" and "Factory" as a time zone; they are not zones, and the Account page then shows "Factory". | Polish |  |
| A03-8 | Settings › Members (as workspace admin) | Workspace admins are offered actions only owners may take, and each fails with the generic "You don't have permission to do that." | Polish |  |
| A03-9 | Settings › Audit log | The audit log's actor filter is hard to use: the instance view needs a raw user UUID that no screen shows, and the workspace view lists only current members. | Polish |  |
| A03-10 | Settings › Members; Settings › Projects › Access grants | Membership and grant changes are immediate and unconfirmed, and a grant's role cannot be changed in place. | Polish |  |
| A03-11 | Account › Workspaces › Create workspace (the same slugify f… | Suggested slugs break accented letters into hyphens. | Polish |  |
| A03-14 | Workspace deletion, realtime | A member whose workspace is deleted is not told, and their open tab keeps showing "Live" and the workspace's projects until they reload. | Polish |  |
| A04-6 | New issue dialog › Project chip, keyboard only | Choosing another project in the New issue dialog with the keyboard drops focus to the page body. | Polish |  |
| A04-7 | Issue view › Title | Clearing an issue's title in the issue view leaves the field empty with no message; the old title silently stays on the server. | Polish |  |
| A04-8 | Command palette (Ctrl K) | The command palette lists each project's default board as an identical "Board" command. | Polish |  |
| A05-8 | Activity › comments; Attachments list | Long unbroken text is clipped instead of wrapped: a long comment word, and a 250-character attachment name that runs out of the Attachments list under the properties column. | Polish |  |
| A05-9 | Attachments › Attach files… | An attachment refused for its name shows the generic "Check the issue fields." without naming the file or the reason. | Polish |  |
| A05-10 | Rich-text canonical form | The editor and server store non-canonical marks: pasting `<span style="color:red">` stores `"marks":[]`, and Align left stores `textAlign:"left"` (the default). | Polish |  |
| A06-7 | Saved views › header | Saved views still use the pre-ADR 0091 header | Polish |  |
| A06-9 | Saved views › Save as view | Save as view offers 'Everyone in the project' to a contributor, who is then refused with a generic permission error | Polish |  |
| A07-6 | Settings › Types and fields › Edit field (change preview) | The incompatible-change preview gives counts only ("doesn’t fit 1 stored issue values") and does not say which issues will lose their value | Polish |  |
| A07-8 | API › workflow publish without Idempotency-Key | POST /workflows/{id}/publish without Idempotency-Key answers a bare 400 bad_request "Malformed request." that does not name the missing header | Polish |  |
| A08-6 | Milestones › create | Milestone names are unique only case-sensitively: 'release 1.0' can sit next to 'Release 1.0', and the issue picker offers both. | Polish |  |
| A08-7 | CSV import › preview table | In the CSV import preview, a long title without spaces stretches the table far past the page, pushing the Notes column off screen. | Polish |  |
| A08-8 | Views › Export CSV | Export CSV always downloads as 'view.csv', whatever the view is called. | Polish |  |
| A08-9 | Dashboards › view_list and calendar widgets | Dashboard issue-list and upcoming-dates widgets print the key and title with no space ('DEMO-1Q1 onboarding revamp'). | Polish |  |
| A08-10 | Milestones › list | A released milestone shows its release date as 12/14/2026 while every other milestone date on the page is 2026-12-28 style. | Polish |  |
| A09-3 | Notifications › same user in several tabs | After Mark read or Mark all read in one tab, the inbox badge and list in the user's other tabs keep the old unread count until that window gets focus again. | Polish |  |
| A11-4 | Git › issue links (API) | Linking a Git reference with neither or both of pullRequest/commit returns the Git connection settings error text | Polish |  |
| A11-5 | Issue › Git › Create branch | The Create branch name field's pattern attribute is an invalid regular expression, so the browser logs an error and skips the check | Polish |  |
| A11-6 | MCP › error shapes | MCP tool calls with a malformed UUID return the raw Go parser message | Polish |  |
| A11-7 | MCP › headers | MCP SSE responses send Cache-Control "no-cache, no-transform" where ADR 0047 says no-store | Polish |  |
| A12-6 | CLI admin backup; restore; import result | CLI and message wording: `admin backup … --help` logs an ERROR and exits 1; restore help lists create-only flags; "an Schoty server"; "1 members matched". | Polish |  |
| A13-5 | Docs › INSTALL › Upgrades/Restore | INSTALL rollback does not say how to restore onto a clean old installation on the same host while keeping the upgraded one (compose.yaml name: schoty binds one set of volumes). | Polish |  |
| A13-6 | Docs › INSTALL › Upgrades | INSTALL Upgrades names commands in forms that do not run in Compose and does not cover nightly images. | Polish |  |
| A14-4 | Workspace › All issues | The workspace "All issues" page sends 39-46 API requests, including one milestones request per project, and under that burst server TTFB rises to about 450 ms | Polish |  |
| A14-5 | Deployment › static assets | HTML, JS and CSS are served uncompressed through the proxy: the main bundle is 1.1 MB on the first load | Polish |  |
| A14-6 | Seed UI › Stop | /seed Stop: the log ends "Stopped." then "Done.", offers "Open the demo project", and never says how many issues were made | Polish |  |
| A15-8 | Settings › Git › Add a connection | The Git settings 'Connection type' radio buttons are drawn as large stretched circles, out of line with their labels | Polish |  |
| A15-9 | Epic page links; board card avatar button (touch targets) | A few controls are below the 24 px minimum target, and smaller than 44 px on touch | Polish |  |
| A15-11 | Shell › Menu button (<650 px) | The narrow-screen Menu does not close with Escape, and its label sits higher than the logo | Polish |  |
| A17-4 | Issue view › comment box keyboard | Writing a normal developer comment (a sentence, then a code block) by keyboard posts several fragment comments: Enter sends, and a ``` fence after Shift+Enter is not recognised, so Enter sends the literal "```go". | Polish |  |
| A17-5 | Issue view › comment › Edit | Edit comment opens with focus on the dialog's Close button: typing goes nowhere and Enter closes the dialog without saving. | Polish |  |
| A17-6 | Issue view › Set parent… / Add relation… | On an existing issue, Set parent… and Add relation… are bare text fields for a full issue key, with no search, while the New issue dialog has a searchable parent picker; the parent is also not shown in the properties panel. | Polish |  |
| A17-7 | Epics › status and milestone | Epics do not follow their sub-issues: with 7 of 7 children done the epic stays in Backlog, so release notes list it under "Not included" until someone closes it by hand; a sub-issue added from an epic does not get the epic's milestone. | Polish |  |
| A17-8 | Milestones page › Release, Release notes | Closing a milestone is guesswork: the page has no list of or link to the milestone's issues, two buttons read "Release notes" and "Release…", the released count "22 of 23 done, 1 canceled" reads unfinished, and the generated notes cannot b… | Polish |  |
| A17-9 | Import CSV › preview errors | CSV preview says only "Priority names an unknown priority" for 23 rows, without the value or the accepted names; docs/05 lists the default priorities as none/low/normal/high/urgent, but the product calls it Medium. | Polish |  |
| A17-11 | Keyboard shortcuts | Typing when focus has just left an editor creates an issue by accident: "c" opens New issue, the rest of the sentence goes into the title, and Enter creates it. | Polish |  |
| A17-13 | Search and issue references | Searching "17" does not find SCHOTY-17, comment text is not searched, and typing an issue key in a comment neither links it nor adds "Referenced by". | Polish |  |
| A17-14 | First run › workspace and project forms | Nothing is prefilled from the names: the workspace Address (slug) stays empty after typing "Latte Lab", the project Key stays empty after typing "Schoty", and the workspace ID needed for invitations is not shown in Settings › Workspace. | Polish |  |
| A17-15 | Issue view › description conflict | When two people edit a description at once, the loser is told to "Review the latest version" but cannot see it; the only choices are "Save my edits over theirs" (which silently deletes the other person's YAML block) or discard. | Polish |  |
| A17-16 | Issue view › Activity | Setting a parent or milestone shows in Activity only as "Edited the issue" (repeated), so nobody can tell what changed. | Polish |  |
| A17-17 | Board › New issue | An issue created with New issue on the Board lands in Backlog and vanishes from the board the person is looking at; the dialog has no status choice. | Polish |  |
| A17-18 | Issue view › title | A long issue title is cut off at the edge of the main column ("…instead of what changec") instead of wrapping. | Polish |  |
| A17-20 | Attachments | A screenshot attached to an issue shows only as a file name (no thumbnail), and the comment box has no attach button, so "here is a screenshot" cannot go in a comment. | Polish |  |
| A02-6 | Instance administration › People › Reset two-factor (own ac… | An instance administrator can reset their own second factor with only their password, then enroll a new one that counts as signed in with a second factor. | Question |  |
| A02-7 | Account › Two-step verification / Passkeys | Recovery codes cannot be counted or regenerated, and passkeys cannot be renamed. | Question |  |
| A03-13 | /admin › Workspaces; audit | An instance administrator cannot see who deleted a workspace, or when, before deciding to restore or purge it. | Question |  |
| A04-10 | Issue view › "…" › Download as Markdown | Download as Markdown leaves out the milestone, parent and relations. | Question |  |
| A04-11 | Relations | An issue can both duplicate and be duplicated by the same issue. | Question |  |
| A05-11 | Description editor › images | https images are accepted in descriptions (server and editor) but the page's CSP (`img-src 'self' data:`) blocks them, so they always show as broken images. | Question |  |
| A05-12 | Attachments › link in text | Files attached through the description's Attach button are linked with an absolute URL that includes the instance host (`http://localhost:18205/api/v2/…/content`), and images are never previewed (the link downloads the file). | Question |  |
| A05-13 | Editor › paste | Pasting plain Markdown into the description or a comment is not converted (headings, lists, fences and links stay as literal text), while typing the same Markdown converts. | Question |  |
| A07-1 | Workflows › Open transitions (ADR 0093) vs. approvals, vali… | With open transitions on (the default), every approval, validator and condition on a defined transition can be bypassed by a direct move, either straight to the target via a status with no defined edge or in two hops via any other status | Question | A10-3, A13-1 |
| A07-2 | Workflows › Restricting transitions (built-in and custom) | There is no way to restrict the built-in workflow, and nothing in the UI says so; the only route is to build, publish and bind a custom workflow per project and per type, then untick Open transitions | Question |  |
| A07-7 | Approvals (ADR 0055) › Approvals page | Issues waiting for a workflow approval are not listed anywhere for approvers; the Approvals page says "Nothing waits for your approval." | Question |  |
| A08-1 | CSV import › mapping fields | CSV import cannot set an issue's parent (epic) or milestone, so epics and sub-issues imported by CSV arrive unlinked. | Question |  |
| A08-3 | CSV export › import round-trip | Export then import loses descriptions, parents and milestones (export has no description column; import cannot read parent or milestones). | Question |  |
| A08-4 | CSV import › re-import | Importing the same CSV file a second time silently creates every issue again; nothing warns that the rows (same External key) were already imported. | Question |  |
| A08-11 | Recurring issues › occurrences | The web app has no list of a recurring rule's occurrences (created or skipped); only the API offers it. | Question |  |
| A09-4 | Notifications › mentions (editor) | Typing '@Mik' in the comment box opens no person picker. It is sent as plain text, so nobody is mentioned or notified. Only the @ toolbar button creates a mention. | Question |  |
| A10-6 | Public boards › API | PUT on a publication that omits `active` reactivates a revoked public board, because `active` defaults to true. | Question |  |
| A11-8 | MCP › tools/list | tools/list shows every tool whatever the token's scopes or a run token's grants | Question |  |
| A11-9 | MCP › transition_issue | transition_issue refusals do not say an approval is missing, and they list the statuses an agent can hop through | Question |  |
| A12-7 | Backups › schedule; Restore | A new installation takes a backup within a minute of first start, so a restore target started with plain `up` keeps an archive of an empty instance after the restore. | Question |  |
| A13-2 | Backups › retention vs upgrade rollback | Any second backup on the same day deletes the pre-upgrade archive from the backup volume, so a post-upgrade Back up now removes the only local rollback archive. | Question |  |
| A13-8 | Production configuration (ADR 0069) | Production may be taking no backups: no backup container and the owner role on the app means either backups never run (runner=worker) or the app runs them with superuser credentials (runner=serve). | Question |  |
| A14-7 | Deployment › security headers (proxy config) | Traefik's header middleware overrides some of the app's own security headers (Referrer-Policy weakened, X-Frame-Options added); the WebSocket upgrade response gets the app's headers only | Question |  |
| A15-10 | Move to trash… / Delete comment confirmations | Destructive confirmation dialogs open with the destructive button focused | Question |  |
| A16-1 | Admin > workspace and project lifecycle | An instance administrator who is not a member of a workspace can list its deleted projects and delete its live projects (or the whole workspace) without joining it, so the action never shows them in the member list. | Question |  |
| A17-3 | Project visibility › Everyone in the workspace | "Everyone in the workspace" gives members view-only access, so the collaborator I had assigned (by CSV import) could not move his own issues; the board only said "You don't have permission to do that." | Question |  |
| A17-10 | Inbox › notifications after a CSV import | The person who imports a backlog becomes the creator of every issue, so "Participating" sends them every status change and comment on the whole project: 28 unread after a short week with one collaborator. | Question |  |
| A17-12 | Board › after a release | After releasing v2.2.0 the board's Done column holds all 22 released cards, and there is no way on the default board to hide released or old Done issues; it will grow with each release. | Question |  |
| A17-19 | Issues › bulk edit | Bulk-edit selects apply as soon as a value is picked: choosing a milestone with six issues selected changed all six at once, with no confirm and no undo. | Question |  |

## 7. Baseline suites (A00)

| Suite | Command | Exit | Result | Class |
|---|---|---|---|---|
| Playwright | `PLAYWRIGHT_ARGS=--ignore-snapshots ./deploy/test-client-auth.sh browser` | 1 | 75 passed, 1 failed, 7 did not run (of 83) | Product: V21-3 failed the same way on re-run (A00-1) |
| Playwright, V21-3 excluded | same, `--grep-invert` | 0 | 82 passed | Pass |
| Plugin | `./deploy/test-plugin.sh` (patched copy in scratch) | 0 | all 5 steps | Pass after Windows workarounds; A00-2 |
| Single sign-on | `./deploy/oidc-test.sh` | 0 | 2 of 2 browser tests and the server-record checks | Pass after a Windows workaround |
| Upgrade | `./deploy/upgrade-test.sh` | 0 | e697832 to f4ac735, schema 65 to 66 | Pass after Windows workarounds |
| Reference agent | `test-agent` in `golang:1.27-alpine` with `--init` | 0 | 38 of 38 | Pass after a Windows workaround |
| MCP client | `test-mcp-client` | 1 | stops at its own check: `claude` not logged in | Not run (environment) |
| GitHub live, Ollama live | | | | Not run: no token, no Ollama |

The failing test, V21-3: the board's scroll region fails axe `scrollable-region-focusable: .board`, because four fixed 320 px columns overflow a 1280 px window and the region holds nothing focusable. The 7 tests that did not run sit after it in the same serial file and pass when it is excluded. Logs and traces: `evidence/A00/`.

## 8. Coverage

| Agent | Area | Items | Pass | Fail | Blocked | Not run | Other |
|---|---|---|---|---|---|---|---|
| A00 | Baseline suites | 9 | 5 | 1 | 1 | 2 | 0 |
| A01 | Install, setup, sign-in | 35 | 33 | 0 | 0 | 0 | 2 |
| A02 | Two-step, passkeys, preferences | 26 | 21 | 3 | 0 | 2 | 0 |
| A03 | Administration, members, roles | 40 | 35 | 4 | 0 | 1 | 0 |
| A04 | Issue lifecycle | 27 | 18 | 9 | 0 | 0 | 0 |
| A05 | Editor, comments, attachments | 43 | 35 | 8 | 0 | 0 | 0 |
| A06 | Board, lists, saved views | 39 | 31 | 8 | 0 | 0 | 0 |
| A07 | Workflows, types, fields, bulk edit | 24 | 19 | 4 | 0 | 1 | 0 |
| A08 | Planning, dashboards, CSV | 20 | 18 | 1 | 1 | 0 | 0 |
| A09 | Notifications, real time | 30 | 27 | 1 | 0 | 2 | 0 |
| A10 | Automation, tokens, plugins, public boards | 22 | 17 | 1 | 0 | 2 | 2 |
| A11 | Git, AI, agents, MCP | 49 | 42 | 2 | 0 | 5 | 0 |
| A12 | Backups, restore, export, resilience | 27 | 22 | 1 | 0 | 3 | 1 |
| A13 | Production upgrade rehearsal | 18 | 17 | 0 | 0 | 1 | 0 |
| A14 | Dev instance behind proxy | 35 | 29 | 4 | 1 | 1 | 0 |
| A15 | Layout, themes, accessibility | 11 | 3 | 8 | 0 | 0 | 0 |
| A16 | Authorization sweep | 25 | 23 | 0 | 1 | 1 | 0 |
| A17 | A week of real use | 31 | 25 | 5 | 0 | 0 | 1 |

"Fail" counts checklist items with at least one finding of any severity, not broken areas.

### Gap list

Whole-run gaps:

- **A real MCP client.** MCP was tested over raw HTTP only (A11); `test-mcp-client` could not run.
- **Single sign-on against the real Authentik**, with its group claims. Only the disposable Authentik in `oidc-test.sh` was used. Production signs in through Authentik.
- **The switch of production's Compose file** from the single-app layout to the current one.
- **A real production backup as upgrade input.** The rehearsal used synthetic data created through the old build.
- **Upgrade downtime with a large database.** Measured with 24 issues.
- **Live GitHub and Ollama suites.**
- **Server logs for dev.** A14 had no access to them.
- **Known-defect cross-check against `docs/STATUS.md`** was done by agents for their own findings and by C01 for the six Majors, not by the orchestrator for all 144 findings.
- **iOS.** Out of scope by the change freeze.

Checklist items the agents marked Not run or Blocked:

- **A00** test-mcp-client: Blocked. exit 1, claude auth status loggedIn false in this environment; script stops before Docker
- **A00** test-github-live: Not run. no ~/.schoty-dev-github-token
- **A00** test-ollama-live: Not run. no Ollama on 127.0.0.1:11434
- **A02** Inbox, approvals, agent runs, AI budgets, backups, GitHub, plugin deliveries, pipelines, milestones, deleted projects times: Not run. No data on instance; static grep only
- **A02** Recurrence form defaults and date-time filter chips: Not run. Code checked only
- **A03** Invitation expired: Not run. No way to age a token without writing to the DB; the UI shows a 7-day expiry
- **A07** Board drag with rules (open on and off): Not run. Out of time; covered by e2e v07 "board: dragging a card…"
- **A08** Recurring: catch-up: Blocked. Needs skipped occurrences, which need the server down across 2+ daily occurrences (> 1 day); a rule with a past start begins at the next occurrence after now. Catch-up with none skipped not meaningful.
- **A09** Agent/automation/approval notification kinds: Not run. needs automations/agents/approvals set up
- **A09** Email and push delivery: Not run. not configured; Not bugs list
- **A10** Automation triggers git.pull_request, git.ci: Not run. Created and validated only; no Git connection on this flavour (A11)
- **A10** Automation action agent.queue: Not run. Needs agent profile and pipeline (A11 area)
- **A11** GitLab and GitHub App connections: Not run. Fake host is GitHub PAT only
- **A11** Webhook with a valid signature: Not run. Secret shown once in UI, not captured
- **A11** Real MCP client (Claude Code): Not run. Raw HTTP only
- **A11** schoty-agent adapter, self-hosted executor, auto-merge: Not run. 
- **A11** MCP under workspace two-factor requirement: Not run. 
- **A12** Restore side effects (plugins disabled, automation disabled, recurrences paused, public boards revoked, Git paused): Not run. Out of time; source had none of these configured
- **A12** S3-compatible target: Not run. No S3 endpoint in this run
- **A12** Restore of an older-version archive into this version: Not run. Covered by A13
- **A13** Production configuration audit: Not run. No SSH to <production-host>; both possible backup shapes reproduced locally
- **A14** /seed recent-auth prompt: Not run. never triggered
- **A14** Server log review: Blocked. no access to dev logs
- **A16** Real IDs for git connection/repository/link, publications, automation runs: Blocked. Not creatable in `std` (no fake Git host, public boards off, no run). Exercised with random IDs only (404)
- **A16** TOTP / password change / passkey register as a cross-tenant vector: Not run. Self-scoped, no foreign ID to send

## 9. Unconfirmed and environment findings

- **Not re-tested by the orchestrator:** every Minor, Polish and Question finding. Each was reproduced at least twice by the agent that reported it unless its appendix entry says otherwise. They are listed in section 6 and in the appendix with the verdict "Not re-tested by the orchestrator".
- **Not reproduced:** none. All six findings sent for confirmation reproduced.
- **Environment (this Windows machine, not the product):** Git Bash rewriting container paths; `core.autocrlf=true` giving CRLF shell scripts; Git Bash's Schannel curl failing the test-certificate check in `oidc-test.sh`; pnpm's Windows links not resolving inside the Linux plugin container; Windows Python writing CRLF; the agent test needing `--init`. Details in `findings/A00.md`.
- **Seen once, not filed:** "showPopover … during another show operation" page error (A04, did not repeat). Two transient 401s from A08's own curl session handling.

## 10. Documentation problems

From A12 and A13, who followed `docs/INSTALL.md` word for word.

1. **Restore step 4 always passes `--identity /restore/schoty-backup.key`.** It fails for an unencrypted archive, which is the default: `{"level":"ERROR","msg":"exit","cmd":"admin backup","err":"open /restore/schoty-backup.key: no such file or directory"}`. Without the flag the same restore succeeds (A12-1, A13-4).
2. **Upgrades step 1 gives a bare `schoty admin backup create`.** In Compose it must be `docker compose exec backup /usr/local/bin/schoty admin backup create`. It says to verify but gives no command; `admin backup verify --from-target <name>` exists and is not documented.
3. **Retention is one archive per day, and INSTALL does not warn that a later backup the same day deletes the pre-upgrade one** (A13-2).
4. **Encrypted backups:** INSTALL says to keep the age key on another machine, but `verify` and `restore` both need it on the server.
5. **"If the `backup` service is stopped, requested runs stay queued"** is misleading: new requests are refused with 409 (A12-5, A13-7).
6. **Restore step 3** does not say how the archive gets into `./restore`; **step 1** "Set `.env` as before" does not list what must match (`SCHOTY_BASE_URL`, `SCHOTY_BACKUP_AGE_RECIPIENTS`, any override file).
7. **Rollback on the same host while keeping the upgraded copy** is not explained; some commands are in a form that does not run under Compose; nightly images are not covered (A13-5, A13-6).
8. **Not mentioned:** a new installation takes a backup within a minute of first start (A12-7); `admin backup create --output` and `--no-encrypt` exist.
9. **Moving a workspace:** the import is one synchronous request (510 MB took 23 s); a proxy with short timeouts could cut it off.
10. **The API contract's description of `/setup`** says it creates a workspace; in production configuration it creates none (A01-2).

The full list of ten INSTALL items is in `findings/A12.md`, "Documentation problems".

## 11. Suggested order of fixes

1. **Decide ADR 0093** (still marked Proposed): either rule-carrying target statuses are reachable only through their transitions, or the upgrade leaves `open_transitions` off for workflows that already have rules. Until then, untick the box after upgrading. (A07-1, A13-1, A10-3, A07-2)
2. **A05-1:** drop or flag disallowed images on paste, name the cause in the alert, and resume autosave once the document is valid.
3. **Stop logging client-cancelled requests as ERROR with status 500.** Five agents filed it and four more saw it in their logs (472 lines in one run); it would bury a real 5xx. Cause noted at `httpserver/server.go:140` and `two_factor.go:64`. (A09-1 and duplicates)
4. **Database down answers 401 "Sign in required"** to API tokens, MCP and the browser. Answer 503. Cause noted at `apps/server/internal/httpserver/auth.go:171-179`. (A01-1, A09-2, A11-1)
5. **The four-column default board:** make the scroll region focusable (unblocks the 7 skipped Playwright tests), keep headers in view, and reconsider fixed 320 px columns. A17 ranked this the most costly known issue in daily use. (A00-1, A06-3)
6. **Show the server's field error** in place of "Check the issue fields." (A04-4, A08-5, A10-5)
7. **Collaborator setup:** show the workspace ID or a link with the invitation (A03-2); let `/invite` re-confirm the password (A03-15).
8. **A04-1:** a five-digit year in an issue date field blanks the whole app.
9. **A15-1 and the other narrow-screen layout items** (A15-2, A15-3, A15-4), if you use the web app on a phone.
10. **INSTALL fixes** from section 10, before you follow it for production.
11. **A07-3:** a control to enable a custom issue type per project.
12. **Drafts:** persist unsent comment text and unsaved description text, or warn before unload (A05-2, A05-3).
13. **Agent path:** include the answer in MCP `heartbeat_agent_run` (A11-3); fix the session-cap message and add `Retry-After` (A11-2).
14. **CSV:** Parent and Milestone columns, and a duplicate warning on re-import (A08-1, A08-4, A08-2).
15. Everything else in section 6.

## 12. Appendix

### Evidence index

- `evidence/A00/` (68 files)
- `evidence/A01/` (38 files)
- `evidence/A02/` (72 files)
- `evidence/A03/` (78 files)
- `evidence/A04/` (39 files)
- `evidence/A05/` (94 files)
- `evidence/A06/` (75 files)
- `evidence/A07/` (36 files)
- `evidence/A08/` (49 files)
- `evidence/A09/` (60 files)
- `evidence/A10/` (23 files)
- `evidence/A11/` (49 files)
- `evidence/A12/` (37 files)
- `evidence/A13/` (49 files)
- `evidence/A14/` (68 files)
- `evidence/A15/` (432 files)
- `evidence/A16/` (15 files)
- `evidence/A17/` (178 files)
- `evidence/C01/` (90 files)
- `evidence/orchestrator/` (1 files)

Also: `preflight/` (Docker state before the run, build and install logs), `agents/<ID>/` (each agent's scripts), `bin/qa-instance` (the wrapper), `plan.md`.

### Per-finding detail

### A05-1: Pasting HTML that contains an image with a relative or http:// src makes the description unsaveable: every autosave and every "Try again" is refused with 422, and the message ("Check the issue fields.") does not say why.

```
Severity:      Major
Reported as:   Major
Verdict:       Confirmed
Review note:   Reproduced 3 of 3 by C01 on fresh instances, including a real clipboard paste.
Area:          Issue view › Description editor › paste
Build:         f4ac7355, smallfiles
Steps:         1. Open any issue you can edit. Type "My own careful notes." into the description and let it save.
               2. Paste rich text copied from a web page that has an `<img src="/images/logo.png">` (relative) or `<img src="http://…">`. The test used `<p>Copied from a web page</p><img src="/images/logo.png" alt="logo"><p>more text</p>`.
               3. Keep typing.
Expected:      The paste either drops the image the server will not take or keeps it in a form the server accepts. Text typed afterwards still saves. ADR 0085: "the client drops a pasted color that is not #rrggbb", so the client already filters pasted values the server would refuse. ADR 0005: images are only `schoty-attachment:` or https.
Actual:        The editor keeps an `image` node with `src: "/images/logo.png"` (it shows as a broken image). Every save after that is a PATCH that the server answers with 422 `validation_failed` / `invalid_document`. The alert reads "Check the issue fields. Your description edit is still here." "Try again" sends the same document and gets the same 422. Nothing typed after the paste reaches the server until the person finds and deletes the broken image, which nothing points to. If they reload or close the tab meanwhile, everything since the paste is lost (A05-2). `data:` images are dropped and https images are kept, so only relative and http sources hit this.
Reproduced:    3 of 3 (t12 combo paste, t13b, t13c relImg and httpImg on fresh issues, each with Try again)
Evidence:      evidence/A05/t13c-relImg.png, t13c-httpImg.png, t13b-combo.png; outputs/t13b (request body with `{"type":"image","attrs":{"src":"x"}}`), outputs/t13c-paste output in the run log
Server log:    `"method":"PATCH","route":"/api/v2/workspaces/{workspace}/issues/{issue}","status":422` (request_id 01a27615-5f75-7169-8264-5087549ecf6f); no error detail logged
Workaround:    Find the broken image in the description and delete it. The next save then succeeds.
Likely cause:  The image extension's paste parsing accepts any `src`. The client does not apply the same image-source rule as the server (http/relative/data). The 422 response has no detail beyond `invalid_document`.
Confidence:    high
```

### A15-1: On narrow screens the issue view's Start date and Due date pickers open above the top of the screen, so a date cannot be picked there

```
Severity:      Major
Reported as:   Major
Verdict:       Confirmed
Review note:   Reproduced by C01 at 375x812, 375x667 and 200% zoom; fine at 1280. Phone widths only; Due date has another route, Start date has none.
Area:          Issue view › properties › Start date / Due date (touch, 375 px, 200% zoom)
Build:         f4ac7355, std (seeded with /seed Medium: DEMO project, 36 issues)
Steps:         Seeded instance; sign in; open DEMO-5 (/?workspace=…&project=<DEMO>&issue=DEMO-5) in a 375×812 touch viewport (also 375×667, or 640×400 = 1280×800 at 200% browser zoom). Scroll to the properties (they stack under the main column at ≤720 px) and tap Due date (or Start date).
Expected:      The date popover opens on screen (docs/06: date properties open an app-styled month grid; Popover.place keeps it 'on screen'; ADR 0071: responsive touch targets, 200% zoom).
Actual:        The popover (position: fixed, height 796 px) is placed at top -542 px (bottom 254) at 375×812, at -687…-36 at 375×667 (entirely invisible) and -826…-442 at 640×400. Only January's last rows show, or nothing; scrolling the page does not move it. Priority, Labels and Status pickers in the same panel open correctly; the same date picker opens correctly from the New issue dialog and from a board card chip (top 8 px), and at 1280×800/1280×600.
Reproduced:    6 of 6 (two themes in the dialog matrix, 4 viewport sizes in probe-due.mjs, 640×400 in zoomdlg.mjs)
Evidence:      evidence/A15/dialogs/due-picker_375_light.png; evidence/A15/dialogs/due-picker_375_dark.png; evidence/A15/due-picker-375x812.png; evidence/A15/due-picker-375x667.png; evidence/A15/zoom200/dlg-due.png; evidence/A15/due-picker-1280x800.png; agents/A15/probe-due.mjs; agents/A15/probe-due2.mjs
Server log:    nothing logged (client-side layout)
Workaround:    Use the card or row '…' menu › Due date… (a dialog, which works), or a wider window.
Likely cause:  apps/web/src/Popover.tsx place(): when the popover is taller than the space below, it computes 'above' from the anchor's rect after the stacked issue page has scrolled; with the coarse-pointer 44 px day cells (css/select-popup.css:78) the two-month grid is 1042 px tall, so the result goes negative and is not clamped to >= 8 in that path. Not traced further.
Confidence:    high
```

### A00-1: The default board of a project with no visible issues fails the WCAG check: .board scrolls horizontally but cannot get keyboard focus (axe scrollable-region-focusable), so the e2e gate fails at V21-3 and skips 7 later tests

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Board > default board layout (accessibility); release gate test-e2e
Build:         f4ac7355, test-client-auth.sh browser stack
Steps:         Run ./deploy/test-client-auth.sh browser (1280x720 viewport)
               V21-3 creates a new project, trashes its only issue, opens its board
               axe wcag2a/aa/21a/21aa/22aa on the board, light mode
Expected:      No axe violations (apps/web/e2e/v21.spec.ts:21,53; docs/28-v2.1.md V21-3). ADR 0096: no web change
Actual:        Received ["scrollable-region-focusable: .board"]. Four fixed 320 px columns (To do, In progress, Done, and the new Canceled column) overflow .board {overflow-x:auto} (board.css:66-67), which has no tabindex and no focusable content when empty. 75 passed, 1 failed, 7 did not run
Reproduced:    2 of 2
Evidence:      $RUN/evidence/A00/playwright.log
               $RUN/evidence/A00/playwright-rerun1.log
               $RUN/evidence/A00/playwright/test-results/
               $RUN/evidence/A00/playwright/test-results-rerun1/
               $RUN/evidence/A00/playwright/report/index.html
               $RUN/evidence/A00/playwright-skip-v21-3.log
Server log:    nothing logged
Workaround:    Tab to cards when the board has cards; mouse scrolling works
Likely cause:  f4ac735 (ADR 0096, migration 00066) adds a 4th default column with no web/e2e change; .board needs tabindex=0 + label when it overflows (as the AgentDashboard tables do). Existing unedited default boards also gain the column on upgrade.
Confidence:    high
Also:          A06-3 (A06, reported Minor): The four-column board scrolls as one long page: headers, filter bar and top bar scroll away, and the horizontal scrollbar sits at the very bottom of the page
               evidence: evidence/A06/board-1280.png evidence/A06/board-scrolled-900.png evidence/A06/board-canceled-focus.png
```

### A01-1: While the database is unreachable, every signed-in API request answers 401 "Sign in required" instead of 503.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Auth › session middleware / availability
Build:         f4ac7355, prodlike
Steps:         1. Sign in (POST /api/v2/auth/login); GET /api/v2/me -> 200.
               2. qa-instance 01 stop db (or restart db).
               3. GET /api/v2/me and GET /api/v2/workspaces with the same cookie.
               4. qa-instance 01 start db; GET /api/v2/me again.
Expected:      A temporary database outage gives a server-side error (5xx, as /ready already gives 503 and /auth/login gives 500),
               not an authentication failure. docs/03: 401 means unauthenticated. Clients act on 401 by signing out or dropping a token.
Actual:        Step 3: 401 {"code":"unauthenticated","title":"Sign in required."} (after a ~4 s wait). /ready says 503 not_ready at the same moment.
               Step 4: the same cookie works again (200), so the session was never invalid.
               The web app copes: it shows "Connecting…" and recovers after a reload. But API and MCP clients, schoty-agent and
               personal-token scripts are told their credential is bad during any database blip (restart, upgrade, backup restore).
Reproduced:    3 of 3 (restart db once, stop/start db twice)
Evidence:      evidence/A01/db-outage-401.txt, evidence/A01/restart-db.log (one 503/401 second during `restart db`),
               evidence/A01/dbdown-0*.png (web behaviour)
Server log:    Only the request line, at INFO: "route":"/api/v2/me","status":401,"duration":3984454168. The failed session lookup itself is not
               logged (by contrast, the login handler logs "handler error ... failed to connect").
Workaround:    Retry after /ready is 200; the session is intact.
Likely cause:  apps/server/internal/httpserver/auth.go:171-179: the errors from ids.Authenticate / ids.AuthenticateBearer are ignored,
               so a database error leaves the request anonymous. signedIn() (line 237) then answers 401. Only "not found / revoked /
               expired" should mean anonymous; other errors should answer 503 (and be logged).
Confidence:    high
Also:          A09-2 (A09, reported Minor): While the database is down, saving an edit shows 'Sign in required' (the session is valid) and the stream indicator still says 'Live' for up to about 20 s.
               evidence: $RUN/evidence/A09/t6-reload-during-db-outage.png $RUN/evidence/A09/t6-tab3-after-db-back.png $RUN/evidence/A09/t5-db-tab2-after.png $RUN/evidence/A09/t6-db.mjs $RUN/evidence/A09/server-logs/A09-2-db-outage-401.log
Also:          A11-1 (A11, reported Minor): During a database restart, MCP requests fail with a plain-text HTTP 500 "internal error" instead of a JSON-RPC or tool error or a 503
               evidence: evidence/A11/mcp/restart-poll3.txt evidence/A11/mcp/restart-poll.txt evidence/A11/mcp/stream-rw2.txt
```

### A01-9: The web app cannot issue a password-reset token; /reset is reachable only with a token from the API.

```
Severity:      Minor
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Admin › password recovery
Build:         f4ac7355, prodlike
Steps:         1. Instance administration › Manage a person.
Expected:      ADR 0008: "admin-issued single-use reset link (24 h)". /reset says "Use the recovery token from your administrator".
Actual:        The Manage panel offers "Set password" (admin types the new password directly) but no "Issue reset token". A token
               comes only from POST /api/v2/admin/users/{user}/password-reset. Both paths work (see coverage). The owner may expect
               a UI button so the admin never knows the person's password.
Reproduced:    n/a (design)
Evidence:      evidence/A01/reauth-01-admin.png; apps/web/src/admin/Users.tsx (no call to /password-reset)
Server log:    n/a
Confidence:    high
Also:          A03-7 (A03, reported Minor): There is no UI to create, list or revoke instance invitations: the instance administration page offers none, so a password account without a workspace can only be made through the API.
               evidence: evidence/A03/03-redeem-ivan.png, evidence/A03/04-revoked-instance.png
```

### A02-1: Adding a second passkey from an authenticator that already holds one shows "Could not complete the request. Check your connection and try again." next to a leftover "Passkey added."

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Account › Passkeys
Build:         f4ac7355, std
Steps:         Sign in as a member with no second factor (password)
               Account › Passkeys: name K1, password, Add passkey (added)
               On the same authenticator, name K2, password, Add passkey
Expected:      A message that this device already has a passkey for the account (excludeCredentials is sent on purpose, internal/identity/passkey.go:128), and no stale success notice.
Actual:        Alert "Could not complete the request. Check your connection and try again." while the old notice "Passkey added." stays. Nothing is added. options 200, then credentials.create() rejects (InvalidStateError) before any POST.
Reproduced:    2 of 2
Evidence:      evidence/A02/pk-05-same-authenticator-twice.png
               evidence/A02/pk-09-repro-same-authenticator-gina.png
               evidence/A02/pk-same-authenticator-network.txt
Server log:    nothing logged
Workaround:    Use another authenticator or device
Likely cause:  apps/web/src/api.ts message() maps only NotAllowedError/AbortError; Account.tsx does not clear notice when a new action starts
Confidence:    high
```

### A02-2: A date-time typed for a time skipped by the spring DST change is saved one hour earlier, not later, in time zones west of UTC.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Preferences › display time zone › date-time entry
Build:         f4ac7355, std
Steps:         Account › Appearance › Time zone America/New_York
               On a DEMO task with a datetime custom field, enter 2027-03-14 02:30 and save fields
Expected:      ADR 0095: a wall time skipped by a DST change moves forward: 03:30 EDT (2027-03-14T07:30Z).
Actual:        Stored 2027-03-14T06:30:00Z, shown 3/14/2027, 1:30:00 AM EST. fromZonedInput moves back for New York, Los Angeles and Chicago; forward for Berlin and Sydney. Only Berlin is unit-tested.
Reproduced:    2 of 2
Evidence:      evidence/A02/dst-gap-ui.txt
               evidence/A02/dst-check.mts
               evidence/A02/dst-check-output.txt
Server log:    nothing logged
Workaround:    Avoid the skipped hour
Likely cause:  apps/web/src/time.ts fromZonedInput: second offset lookup at the estimate instant applies the summer offset for negative-offset zones
Confidence:    high
```

### A02-3: The time zone picker lists only old zone names (Asia/Calcutta, Europe/Kiev, Asia/Saigon …), so searching "Kolkata", "Kyiv", "Ho Chi Minh", "Kathmandu" or "New_York" finds nothing.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Account › Appearance › Time zone
Build:         f4ac7355, std
Steps:         Account › Appearance › Choose a time zone
               Search kolkata, calcutta, New_York
Expected:      ADR 0095: a searchable list of IANA zones; people search for their city's current name.
Actual:        kolkata: no matches; calcutta: Asia/Calcutta. New_York: no matches (labels replace _ with a space). Chromium's list lacks Asia/Kolkata, Europe/Kyiv, Asia/Ho_Chi_Minh, Asia/Kathmandu, Asia/Yangon, America/Nuuk. A device in India shows "Use this device's time zone (Asia/Calcutta)".
Reproduced:    2 of 2
Evidence:      evidence/A02/tz-15-picker.png
               evidence/A02/zone-names-chromium.txt
Server log:    nothing logged
Workaround:    Search the old name or by offset (GMT+5)
Likely cause:  apps/web/src/time.ts timeZones() uses Intl.supportedValuesOf only
Confidence:    high
```

### A02-4: Setting up an authenticator shows only a 32-character text key: no QR code and no otpauth link, although the API returns otpauthUri.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Account › Two-step verification › Set up authenticator
Build:         f4ac7355, std
Steps:         Account › Password for two-step verification › Set up authenticator
Expected:      docs/03-security.md: TOTP standard authenticator flow (QR code to scan). POST /me/totp returns otpauthUri.
Actual:        Only "Enter this setup key in your authenticator app" with the base32 key in one unbroken run; no image, canvas or svg. Recovery codes have no copy or download control.
Reproduced:    3 of 3
Evidence:      evidence/A02/totp-02-enroll.png
               evidence/A02/totp-03-recovery.png
Server log:    nothing logged
Workaround:    Type the key by hand
Likely cause:  apps/web/src/Account.tsx renders next.secret only; otpauthUri is unused
Confidence:    high
```

### A03-1: A project manager who is not a workspace owner or admin cannot grant project access in the UI: the person list is empty and existing grants show as "Person".

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Projects › <project> › Access grants
Build:         f4ac7355, std
Steps:         1. As the workspace owner, give a workspace member (role Member) a Manager grant on a private project.
               2. Sign in as that member, open Settings › Projects › <project>.
Expected:      Project managers "edit settings, list and change grants" (ADR 0011); docs/03-security.md: "Project manager administers ... access grants".
Actual:        Access grants lists every grant as "Person · Manager" / "Person · Viewer". The "Grant access to" select has no options. Clicking Grant does nothing: the required empty select blocks it silently.
               The same member can grant through the API: POST /workspaces/{ws}/projects/{p}/grants with userId → 201. The UI fills the list from GET /workspaces/{ws}/members, which answers 403 to members.
               The manager can revoke a grant, but cannot tell whose grant it is.
Reproduced:    2 of 2 (Carol on PRIV; Dave on a fresh project AUD)
Evidence:      evidence/A03/07-carol-manager-grants.png, evidence/A03/33-dave-manager-grants-repro.png
Server log:    GET /api/v2/workspaces/{workspace}/members 403 only (the grant form sends nothing)
Workaround:    Ask a workspace owner or admin to grant access, or use the API.
Likely cause:  apps/web/src/admin/Projects.tsx Grants(): useMembers(isWorkspaceAdmin(role)) is disabled for non-admins, and names come only from that list. Use /projects/{p}/assignable-users or a grant-scoped directory instead.
Confidence:    high
```

### A03-2: Accepting a workspace invitation needs the workspace ID, and the inviter's UI never shows it, only the token.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Members › Invitations; /invite
Build:         f4ac7355, std
Steps:         1. As owner, Settings › Members › Invite someone@… → the notice shows "Send this one-time invitation code to … privately" and the token.
               2. The invitee opens /invite, ticks "Workspace invitation", and must fill "Workspace ID" (a UUID) and the token.
Expected:      The inviter can hand over everything the invitee needs. docs/03-security.md: "Admin can create account without email delivery (copy invite link safely)".
Actual:        The workspace UUID is not on the invite notice, Settings › Workspace, Members, Projects, Data or Account pages. The only place it appears is the browser address bar (?workspace=<uuid>).
               /invite?workspace=…&token=… does not pre-fill either field. There is no invite link to copy.
Reproduced:    2 of 2
Evidence:      evidence/A03/16-invite-notice-no-workspace-id.png (token redacted), evidence/A03/03-redeem-*.png
Server log:    nothing relevant
Workaround:    Copy the UUID out of the address bar and send it with the token.
Likely cause:  apps/web/src/admin/Access.tsx (notice shows token only); apps/web/src/Auth.tsx Invite() reads no query parameters.
Confidence:    high
```

### A03-3: An instance administrator can disable an account that is the only owner of a workspace, which leaves that workspace with no active owner.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          /admin › People › Manage › Status
Build:         f4ac7355, std
Steps:         1. As member Ivan (or Dave), create a workspace on /account. They are its only owner.
               2. As instance admin, /admin › People › Manage that person › Status "Disabled" › Save.
Expected:      ADR 0010: "No operation can demote or remove the last active owner. Account deactivation must apply the same invariant when it is implemented."
               ADR 0081 implemented deactivation.
Actual:        "Saved." PATCH /admin/users/{id} {"status":"disabled"} → 204. The workspace stays live with its only owner disabled. Nobody can manage it until an instance admin uses "Join as owner".
               The member-level paths do refuse this correctly: 409 last_owner on self-demote and self-remove.
Reproduced:    2 of 2 (Ivan WS via UI, Dave WS via API)
Evidence:      evidence/A03/10-ada-disabled-ivan.png; script output 10-selfservice-users.mjs, 19-repros.mjs ("disable sole owner dave 204")
Server log:    "PATCH","route":"/api/v2/admin/users/{user}","status":204 (request 01a27614-6037-7706-baf2-0228b62cfde5 and neighbours)
Workaround:    Instance admin joins the workspace as owner (works, audited as workspace.admin_joined).
Likely cause:  The last-owner check exists only in internal/tenancy/members.go; the admin user update path does not consult workspace ownership.
Confidence:    high (behaviour); medium on whether the owner wants a refusal or a warning
```

### A03-4: Audit events for membership, grant and project changes carry no details, and undoing a project delete is logged as the same action as unarchiving it.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Audit log (workspace)
Build:         f4ac7355, std
Steps:         1. Change a member's role (Member → Admin → Member), create and revoke a project grant, change project visibility, archive/restore and delete/undelete a project.
               2. Settings › Audit log, or GET /workspaces/{ws}/audit-events.
Expected:      An audit trail that says what changed. docs/02-domain.md asks for an audit record of admin actions.
               ADR 0054 returns details "as stored", so the gap is in what is stored.
Actual:        Every one of these rows has details {}:
               - workspace.member_role_changed (target = the user, but no old or new role).
               - project.grant_created and project.grant_revoked (target = the project; who got which role is not recorded at all).
               - project.updated for a visibility change.
               - project.archived, project.deleted, project.purged.
               POST …/undelete is recorded as project.restored, the same action as POST …/restore (unarchive), so the log cannot tell them apart.
               The UI shows only raw UUIDs in the Target column, so a project purge row shows an id that no longer resolves.
               By contrast, admin.user_updated does record {"status","instance_admin","name","email"}.
Reproduced:    2 of 2 (whole session; then a clean sequence on project AUD in 19-repros.mjs)
Evidence:      evidence/A03/audit-workspace.json, evidence/A03/audit-instance.json; psql summary: every workspace-scope action has details {}
Server log:    n/a
Workaround:    Correlate with the realtime/outbox events or the database.
Confidence:    high
```

### A03-5: Viewers and guests see a current workspace owner as "Former member" (Created by) and "Someone" (Activity).

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › Created by, Activity
Build:         f4ac7355, std
Steps:         1. Owner Ada creates an issue in a project that is visible to everyone in the workspace (OPEN-1).
               2. Open it as a plain member with viewer access (Dave, Ivan) or as a guest (Gus).
Expected:      "Former member" is the label for people who have left (ADR 0059, docs/20-v0.7.md). A current member should be named, or at least not called former.
Actual:        Created by shows "FM Former member". The activity line reads "Someone · Created the issue".
               A contributor or manager of the same project sees "Ada Admin".
Reproduced:    3 of 3 (Dave, Gus, Ivan)
Evidence:      evidence/A03/18-dave-OPEN-1.png, evidence/A03/18-gus-OPEN-1.png, evidence/A03/33-ivan-OPEN-1-former-member.png
Server log:    nothing
Likely cause:  apps/web/src/IssueProperties.tsx CreatedBy uses usePeople() built from /assignable-users. ADR 0059 limits that list to the caller for viewers and guests, so every other person is reported as "Former member".
Confidence:    high
```

### A03-6: The project create form cannot create a project whose name has no ASCII letters or digits, or whose name matches an existing, deleted or purged project. The error names a slug field the form does not have.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Projects › New project
Build:         f4ac7355, std
Steps:         1. Settings › Projects › New project name "Проект" (or "日本語"), Key RUS › Create project.
               2. New project name "Open P" (an existing project's name) with a new key, or the name of a purged project.
Expected:      A project can be named freely (only key and slug must be unique); the form asks for name, key and visibility (ADR 0083).
Actual:        Step 1: "Use 2 to 63 lowercase letters, digits, or hyphens. Start with a letter or digit." The UI sent slug "".
               Step 2: "That slug is already in use." (409 slug_taken).
               The form has no slug field. Purged projects keep their slug (ADR 0082), so a purged project's name can never be reused as typed.
               The workspace form has the same slug derivation but shows an optional slug field, so it can be fixed there.
Reproduced:    2 of 2
Evidence:      evidence/A03/30-cyrillic-project-name.png; request bodies in 30-proj-nonlatin.mjs output
Server log:    "POST","route":"/api/v2/workspaces/{workspace}/projects","status":422 / 409
Workaround:    Add Latin characters or change the name, then rename the project in its settings (rename keeps the slug).
Likely cause:  apps/web/src/admin/Projects.tsx sends slug: slugify(name) with no field or fallback.
Confidence:    high
```

### A03-15: An existing account whose sign-in is older than 10 minutes cannot accept a workspace invitation from /invite: the page says "Confirm your password again to continue." but offers no way to do it.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          /invite (existing account, signed in)
Build:         f4ac7355, std
Steps:         1. Bob signs in, and more than 10 minutes pass (RecentAuthWindow).
               2. Another workspace's owner invites bob@…; Bob opens /invite ("Accepting as bob@a03.test"), enters the workspace ID and token, and clicks Accept invitation.
Expected:      ADR 0010 requires a recent sign-in for existing invitees. Admin pages handle the same 403 recent_auth_required with a "Confirm your password" dialog and a retry (useAdminAction).
Actual:        403 recent_auth_required; alert "Confirm your password again to continue." There is no password field or dialog, and clicking again repeats the error.
               The token stays valid, as ADR 0010 says: after a fresh sign-in, redemption → 201.
Reproduced:    2 of 2
Evidence:      evidence/A03/31-stale-existing-redeem.png, evidence/A03/37-stale-redeem-repeat.png
Server log:    "POST","route":"/api/v2/workspaces/{workspace}/invites/redeem","status":403 (request 01a2761e-56c0-739b-b33f-25a23ded479f)
Workaround:    Sign out (link on the page), sign in again, and return to /invite. The user is not told to do this.
Likely cause:  apps/web/src/Auth.tsx Invite() uses useAction, not the re-auth retry in admin/common.tsx useAdminAction.
Confidence:    high
```

### A04-1: Typing a five-digit year in the due or start date field blanks the whole app ("Invalid time value").

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          New issue dialog › Due date; Issue view › Start date / Due date popup
Build:         f4ac7355, std
Steps:         1. Press C (New issue). Type a title.
               2. Open the Due date chip. Focus the date field "Needs to be completed by this date".
               3. Type 0203 and then the year 20270 (one digit too many, e.g. a slip while typing 2027).
               Same in the issue view: Properties › Due date (or Start date) › type 020320270 in the field.
Expected:      The field rejects or clamps the year; the dialog stays usable (ADR 0088 §5, ADR 0089 §7).
Actual:        On the fifth year digit the page goes completely white: React unmounts the app. The browser
               reports pageerror "Invalid time value". Every dialog and the shell are gone until reload.
               After a reload the New issue draft title survives (V12-9 draft); chips chosen in the dialog
               (priority, assignees, labels, milestone, parent) and any unsaved issue-view edit are lost.
Reproduced:    4 of 4 (New issue dialog 3 times, issue view once, the last from a fresh page load).
Evidence:      A04-due-fiveyear-crash.png, A04-due-fiveyear-issueview.png, A04-fiveyear-run.txt, due-typing.png
Server log:    nothing logged (client only).
Workaround:    Reload the page. Type the date as MM DD YYYY with exactly four year digits, or click a day in the calendar.
Likely cause:  apps/web/src/NewIssuePopups.tsx:15 `firstOf = day => `${day.slice(0, 7)}-01`` assumes a 4-digit
               year; line 62 calls it on every change, so "20270-02-03" becomes "20270-0-01", and
               monthName()/formatDay (Intl) throws RangeError on the invalid date during render. No error boundary.
Confidence:    high
```

### A04-2: Ctrl-click (and Shift-click) on issue links opens the issue in the same tab instead of a new tab.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Navigation › opening an issue link in a new tab
Build:         f4ac7355, std
Steps:         1. Open Demo project › Issues. Ctrl-click an issue row's title link.
               2. Repeat on a board card, a sub-issue row, the parent card, the breadcrumb project link,
               an All issues row and a My work link.
Expected:      Ctrl/Cmd-click (and Shift-click) open the link's href in a new tab/window, as for any link;
               the plan's checklist asks for "opening an issue link in a new tab".
Actual:        Every one of these links navigates the current tab. Middle-click works (new tab), and the
               "…" menu's "Open in new tab" works. A plain <a> injected into the same page as a control does
               open a new tab on Ctrl-click, so the browser harness is not the cause.
Reproduced:    2 of 2 runs, 8 link kinds each.
Evidence:      A04-ctrl-click-run2.txt (includes the control link result)
Server log:    nothing relevant.
Workaround:    Middle-click, the "…" menu's "Open in new tab", or Copy link.
Likely cause:  The route links call `event.preventDefault(); navigate(...)` without checking
               event.ctrlKey/metaKey/shiftKey/button, e.g. Board.tsx:113, IssueDetail.tsx:109, 148, 220,
               Activity.tsx:94, Dashboards.tsx:71/185, admin/Settings.tsx:65 (and the list rows).
Confidence:    high
```

### A04-3: The New issue dialog's Parent picker offers issues from other projects, and picking one makes Create fail with only "Check the issue fields."

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          New issue dialog › Parent
Build:         f4ac7355, std
Steps:         1. Press C. Project chip = START Starter. Type a title.
               2. Parent chip › type "Q1 onboarding". The list offers "DEMO-1 Q1 onboarding revamp" (another project).
               3. Pick it and press Create issue.
Expected:      ADR 0016: "A composite foreign key limits parent links to the same organization and project." The
               picker should offer only issues of the dialog's project (or say why one cannot be used). ADR 0088 §6
               says the search lists "the workspace's matching issues while typing", so the picker is wider than what
               the server accepts.
Actual:        POST /issues -> 422 {"code":"validation_failed","fieldErrors":[{"code":"parent_project_mismatch","field":"parentId"}]}.
               The dialog stays open with the alert "Check the issue fields." and no hint that the parent is the problem.
Reproduced:    2 of 2 (each from a fresh page load; second request_id 01a27610-9256-7d4b-9374-857a145c5a98).
Evidence:      xproj-newissue-parent.png, A04-generic-field-errors.txt (case 3)
Server log:    request_id 01a275fd-ce6e-76fe-b40f-dc011e7b240e POST /issues status 422 (all.log line ~4069)
Workaround:    Clear the parent or switch the project chip to the parent's project.
Likely cause:  NewIssuePopups.tsx parent popup uses the workspace search while typing without filtering by project.
Confidence:    high
```

### A04-4: Issue edits refused for a specific field show only "Check the issue fields." without saying what is wrong.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › properties, Add relation, New issue
Build:         f4ac7355, std
Steps:         1. Issue view of DEMO-38: set Start date 2027-03-10, then Due date 2027-03-01, Save.
               2. "…" › Add relation… › Relates to › the issue's own key › Add relation.
               3. (A04-3) a parent from another project in the New issue dialog.
Expected:      The message names the problem. The server sends it (fieldErrors: before_start_date on dueDate,
               self_relation on issueId, parent_project_mismatch on parentId). ADR 0014: "the due date must be on or
               after the start date". The CSV importer already maps before_start_date to "is before the start date" (csv.ts:63).
Actual:        "Check the issue fields. Your due date edit is still here." with Try again (which fails the same way) and
               Discard my edits; "Check the issue fields." in the relation dialog. Other refusals (cycle, duplicate relation)
               show clear texts, so these three stand out.
Reproduced:    2 of 2 for the due date (edit.mjs and pop.mjs runs), 1 of 1 for self relation and 2 of 2 for parent mismatch.
Evidence:      edit-due-before-start.png, A04-generic-field-errors.txt
Server log:    422s at request_ids 01a275f8-895c-7c3e-a2ca-d253d0704e85, 01a275fa-28dd-714b-be41-fc3e1b106074 (no error lines).
Workaround:    Guess; for dates, set the due date first or move the start date.
Likely cause:  Issue edit paths show problem.title only; fieldErrors are mapped only in admin/Plugins.tsx and csv.ts.
Confidence:    high
Also:          A08-5 (A08, reported Minor): Planning forms (milestone, recurring issue, reschedule dates) refuse wrong dates and values with only 'Malformed request.' or 'Check the issue fields.', not naming the field.
               evidence: evidence/A08/ms-5digit.png evidence/A08/ms-backwards-api.json evidence/A08/rec-5digit.png evidence/A08/rec-badtz.png evidence/A08/rec-monthly31.png evidence/A08/sched-5digit.png
Also:          A10-5 (A10, reported Polish): Some validation problems carry the wrong title or code: "Check the issue fields." for API-token expiry and automation runAs errors, and `too_long` for a line break in a plugin manifest description.
               evidence: the command output is in this report
```

### A04-5: A parent whose only child is already in the trash cannot be trashed without "detaching" it, and detaching silently drops the trashed child's parent link.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Delete to trash › parent with trashed children
Build:         f4ac7355, std
Steps:         1. Create P and child K (K.parent = P). Trash K.
               2. Open P: Sub-issues shows none ("+ Add sub-issue"); GET /issues/P/children returns [].
               3. "…" › Move to trash… › Move to trash.
               4. A second dialog says "P has child issues. Move them to the top level and trash P?" › Detach children and trash.
               5. Project trash › Restore K.
Expected:      ADR 0016: "Trash retains the issue's own parent link, and restore rechecks it." A parent with no live
               children should trash directly, or the dialog should say the child is in the trash. Restoring K together
               with (or after) P should be able to bring back the hierarchy.
Actual:        Step 3 returns 409 issue_hierarchy_conflict although the UI and the children endpoint show no children.
               Step 4 detaches the trashed K (parentId null, version bumped while in trash). After step 5 K is a top-level
               issue; its parent link is gone with no notice. Without step 4, P cannot be trashed at all while K is in the trash.
Reproduced:    2 of 2 (DEMO-43/44 through the UI, DEMO-45/46 through UI + API).
Evidence:      A04-trash-parent-with-trashed-child.png, A04-trash-parent-api.txt, trash-restore-child.png
Server log:    409 issue_hierarchy_conflict on DELETE ...?detachChildren=false (request 01a27606-bd82-7644-bfdc-a6c70826ebd8).
Workaround:    Restore the child first, then trash parent and child together (detach), or accept the lost link.
Likely cause:  The trash hierarchy check counts trashed children, while the children list excludes them.
Confidence:    medium (the ADR wording does not settle whether trashed children should count; the mismatch with what the UI shows is certain)
```

### A05-2: Description text that has not saved yet is lost without warning on reload, tab close or a full page navigation, including text the app has just told the person "is still here" after a failed save.

```
Severity:      Minor
Reported as:   Major
Verdict:       Confirmed
Review note:   Reproduced 2 of 2 per path by C01. Downgraded: ADR 0085 promises unsaved text only 'in the session'; no doc promises a stored draft or a leave-page warning.
Area:          Issue view › Description autosave
Build:         f4ac7355, smallfiles
Steps:         A. Type a sentence into a description and press F5 (or close the tab, or go Back to a previous page load) within about a second.
               B. Go offline (or have the server refuse the save). Type text. The alert "Could not complete the request… Your description edit is still here. Try again / Discard my edits" appears. Come back online and reload or close the tab.
Expected:      Text typed into the description is not thrown away silently. docs/06 and ADR 0085: "unsaved text survives a failed save, a conflict or closing the view". The new-issue dialog already keeps its draft in local storage (CreateIssue.tsx `useDraft`). At least the page should warn before it unloads with an unsaved or failed edit.
Actual:        No `beforeunload` prompt and no stored draft. In A, the last second of typing never reaches the server (reload, reload after 600 ms, `goto` another URL, Back across a page load, closing the tab: all lost). In B, the "still here" text exists only in memory (`IssueProperties.tsx`: `const drafts = new Map<…>()`), so a reload or tab close drops it. The same applies during a 412 conflict and during A05-1. Within the single-page app, closing the view, Escape, ⌘K, switching issues, in-app Back and a status change all save correctly (Pass).
Reproduced:    A: 5 of 5 variants in t3, plus once more in t16 R1. B: 2 of 2 (t5 E reload, t16 R2 tab close).
Evidence:      evidence/A05/t5E-failed.png, t5E-after-reload.png; outputs/t3.out, t5.out; t16 output (R1/R2 "saved false dialogs []")
Server log:    nothing logged (no request is ever sent)
Workaround:    Wait for "Saved" before reloading or closing the tab. After a failed save, copy the text out before reloading.
Likely cause:  apps/web/src/IssueProperties.tsx:160-161 keeps drafts in a module-level Map. There is no `beforeunload`/`pagehide` handler in apps/web/src (grep finds none) and no keepalive flush.
Confidence:    high
```

### A05-3: A comment typed but not yet sent is discarded silently when the issue view is closed, when the person switches to another issue, or on reload.

```
Severity:      Minor
Reported as:   Major
Verdict:       Confirmed
Review note:   Reproduced 2 of 2 per path by C01. Downgraded: comment drafts are not specified anywhere.
Area:          Issue view › Comment box
Build:         f4ac7355, smallfiles
Steps:         1. Open an issue and type a comment in "Add a comment" without sending it.
               2. Click the view's close (×), or open another issue (link, ⌘K, list), then come back to the first issue. Or reload.
Expected:      The draft is kept like the description draft and the new-issue draft are, or the person is asked before it is thrown away. docs/06: "Preserve unsaved text on error". V21-8 F3 already guards Escape: "Escape keeps a comment with text".
Actual:        The comment box is empty when the issue is reopened. No prompt, no stored draft. A comment that failed to send (offline) does stay in the box while the view stays open (Pass).
Reproduced:    3 of 3 paths in t4 D (close/reopen, reload, switch issue), and again in t16 R3/R4 in a fresh context
Evidence:      evidence/A05/t16-comment-draft-gone.png; outputs/t4c.out ("D comment box after close/reopen: \"\\n\""), t16 output
Server log:    nothing logged
Workaround:    Send comments before leaving the issue.
Likely cause:  The comment composer has no draft store. Only CreateIssue.tsx and the description (in memory) keep drafts.
Confidence:    high
```

### A05-4: The format menu's link field silently does nothing for an address without a scheme (`example.com/b`) or a refused scheme (`javascript:`); no message says why.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Description editor › Format menu › Link
Build:         f4ac7355, smallfiles
Steps:         1. Type a word, select it, click Link in the Formatting menu.
               2. Enter `example.com/b` and press Enter.
Expected:      The link is applied (with https:// added) or the field says what it needs. ADR 0085: "link (an address field in the menu; empty removes the link)".
Actual:        The menu stays open and the text gets no link mark. `https://example.com/a` works. `javascript:alert(1)` is also dropped silently (safe, but there is no feedback).
Reproduced:    2 of 2 (t14, t14b)
Evidence:      evidence/A05/t14b-two.png, t14b-three.png; outputs t14b stored doc (only "one" carries a link)
Server log:    nothing logged
Workaround:    Type the full https:// address.
Confidence:    high
```

### A05-5: Checklists and quotes in the description editor have no styling: a checklist item shows a list bullet, then the checkbox, then its text on the next line, and a quote is only indented.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Description editor › rendering
Build:         f4ac7355, smallfiles
Steps:         Type `[ ] task one` and `> quoted text` into a description (or use Checklist / Quote in the format menu).
Expected:      Checkbox and text on one line with no bullet, and a visible quote style, as the read-only `.rich-text` view gives quotes (styles.css:438).
Actual:        Computed style of the task item: `display:list-item; list-style:disc`. The checkbox sits above the text. The blockquote has `border-left: 0`, with only the browser's 40px margin.
Reproduced:    2 of 2 (t1, t17)
Evidence:      evidence/A05/t17-tasklist.png, t1-reloaded.png
Server log:    nothing logged
Likely cause:  apps/web/src/styles.css styles `.rich-text blockquote` only. There are no rules for `ul[data-type=taskList]` or for the editor's blockquote.
Confidence:    high
```

### A05-6: Attachment names with a right-to-left override are stored and shown as typed, so `\u202Egnp.exe` lists as "exe.png".

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Attachments › file names
Build:         f4ac7355, smallfiles
Steps:         Attach a file named U+202E + `gnp.exe`.
Expected:      Bidi control characters are refused like other control characters, or shown visibly (the server already refuses `unicode.IsControl` characters, `/` and `\`).
Actual:        Stored as `‮gnp.exe` and listed as "exe.png". The download is `filename*=utf-8''%E2%80%AEgnp.exe`, which a desktop file manager also shows as "…exe.png". The bytes are served as `application/octet-stream` attachments with nosniff and sandbox CSP, so nothing runs in the browser. The risk is a misleading name.
Reproduced:    1 of 1 (deterministic validator path, apps/server/internal/tenancy/attachments.go:98-99)
Evidence:      evidence/A05/t9-many.png; outputs/t9.out
Server log:    nothing logged
Likely cause:  `unicode.IsControl` does not cover category Cf (U+202A–U+202E, U+2066–U+2069).
Confidence:    high
```

### A06-1: After a card moves to another column (Alt+Left/Right, Move… dialog, Choose a transition dialog), and after backlog Move to board, keyboard focus drops to <body>

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Board › keyboard move; Backlog › Move to board
Build:         f4ac7355, std
Steps:         DEMO board, focus a To do card's key link
               Press Alt+ArrowRight
               Press Alt+ArrowUp (nothing happens; focus is on BODY)
               Same with … › Move… › Canceled, the transition choice dialog (choose or Escape), and Backlog › Move to board
Expected:      Focus stays on the moved card so moves can be chained (docs/05 keyboard move commands; dialogs return focus to their opener per docs/06 and ADR 0084)
Actual:        Move succeeds (200) but document.activeElement is BODY; within-column Alt+Up/Down keeps focus
Reproduced:    6 of 6
Evidence:      evidence/A06/moves-trace.zip
               evidence/A06/moves2-trace.zip
               evidence/A06/flow-trace.zip
               evidence/A06/issues1-trace.zip
Server log:    nothing logged
Workaround:    Mouse, or Tab back
Likely cause:  Board.tsx renders a card per column list; a card that changes column is remounted and nothing refocuses it
Confidence:    high
Also:          A15-5 (A15, reported Minor): Closing a board card's Move… dialog without moving drops keyboard focus to the page body
               evidence: evidence/A15/dialogs.log; evidence/A15/menu-dialog-focus.log; evidence/A15/dialogs/move-dialog_1280_light.png; agents/A15/focus.mjs; agents/A15/menudlg.mjs
```

### A06-2: Picking up a card and dropping it on itself moves it to the bottom of its column

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Board › drag within column
Build:         f4ac7355, std
Steps:         DEMO board, In progress column
               Drag the first card and release it over itself
Expected:      No change
Actual:        POST /views/{view}/reorder with previousId=<last card> (200); the card becomes last
Reproduced:    4 of 4 (incl. after reset)
Evidence:      evidence/A06/self-drop-trace.zip
               evidence/A06/self-drop-after.png
               evidence/A06/moves-trace.zip
               evidence/A06/recheck-trace.zip
Server log:    nothing logged
Workaround:    Drag it back or use Move… › Position
Likely cause:  Board.tsx drop() lines 198-213: target is the dragged card itself, findIndex in `others` is -1, so the manual branch sets previousId = others.at(-1)
Confidence:    high
```

### A06-4: With a background image, board cards are almost transparent, so card text sits directly on the picture

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Board › background image
Build:         f4ac7355, std
Steps:         DEMO board › … › View settings › Upload image (green-to-orange PNG)
               View the board in light and dark
Expected:      ADR 0061: cards keep their own opaque surface; text on an image sits on an 85% scrim
Actual:        Headers get the scrim; cards are rgba(0,0,0,.03) / rgba(222,222,240,.055), about 3.7:1 or lower on the test image; axe cannot detect it
Reproduced:    2 of 2
Evidence:      evidence/A06/board-with-bg.png
               evidence/A06/board-bg-light.png
               evidence/A06/board-bg-dark.png
               evidence/A06/settings-trace.zip
Server log:    nothing logged
Workaround:    Use a preset or a pale image
Likely cause:  ADR 0091's faint card style overrides ADR 0061's opaque-card rule
Confidence:    high
```

### A06-5: Duplicate of a board makes a board with no columns, and the page hides that every issue is unmapped

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Saved views › Duplicate
Build:         f4ac7355, std
Steps:         DEMO board › … › Duplicate
Expected:      A usable copy, as Save as view gives (ADR 0084 V21-9); unmapped issues never dropped silently (docs/05)
Actual:        Copy has columns: [] and unmappedCount 27; the page shows only an 'Add columns' form defaulting to project Starter, with no Unmapped group or count
Reproduced:    3 of 3 (incl. after reset)
Evidence:      evidence/A06/duplicate-board-empty.png
               evidence/A06/duplicate-trace.zip
               evidence/A06/recheck-duplicate.png
               evidence/A06/recheck-trace.zip
Server log:    nothing logged
Workaround:    Use Save as view…, or Add status columns for the right project
Likely cause:  ViewList.tsx:37 calls only POST …/duplicate (the contract says columns are not copied); the column copy exists only in Save as view
Confidence:    high
```

### A06-6: Saved views cannot be deleted from the web client

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Saved views › delete
Build:         f4ac7355, std
Steps:         Save a view
               Look in its … menu, View settings, the sidebar row and ⌘K
Expected:      A way to delete a view (plan item; docs/04 CRUD)
Actual:        Menu has only Edit columns, View settings, Duplicate, Copy link; no web code calls DELETE /views/{view}; the API DELETE works (204). Not a regression from 2.0.0
Reproduced:    2 of 2
Evidence:      evidence/A06/views-trace.zip
               evidence/A06/after-view-delete.png
Server log:    nothing logged
Workaround:    API DELETE with If-Match
Confidence:    high
```

### A06-10: A read-only viewer's board still lets them drag cards, press Alt+Arrows and choose Move…, then every move fails with 403

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Board › read-only viewer
Build:         f4ac7355, std
Steps:         Invite a guest, grant viewer on DEMO
               As guest open the DEMO board
               Drag a card to another column, or Alt+ArrowRight, or … › Move…
Expected:      docs/05: read-only disables dragging; ADR 0020: only readers who can mutate the issue can move cards
Actual:        All cards draggable, Move… offered; POST move-card → 403, alert 'You don't have permission to do that.'
Reproduced:    2 of 2
Evidence:      evidence/A06/guest-board.png
               evidence/A06/guest-trace.zip
Server log:    403 POST /views/{view}/move-card
Workaround:    None needed; the server refuses
Likely cause:  Board.tsx Card ignores `editable` (line 73) for draggable, Move… and Alt+Arrow handler
Confidence:    high
```

### A07-3: A custom issue type added in Settings › Types and fields cannot be used: it is never added to existing or new projects, and the UI has no way to enable it for a project

```
Severity:      Minor
Reported as:   Major
Verdict:       Confirmed
Review note:   Reproduced 2 of 2 by C01. Downgraded: custom issue types are a secondary feature with a verified API workaround. Treat as Major if custom types are planned.
Area:          Settings › Types and fields › Issue types per project
Build:         f4ac7355, std
Steps:         Settings › Types and fields: add type "Incident" with key "incident" (201).
               Settings › Projects › Starter: only Bug, Epic, Story and Task settings are listed; there is no Incident entry and no control to add one. New issue › Type offers Bug, Epic, Task (Story was switched off).
               Create a new project OPS after the type exists: GET /projects/{OPS}/issue-types still lists only bug, epic, story, task.
               POST /issues with type "incident" → 422 "The project does not support this issue type or status."
               Only PUT /projects/{START}/issue-types/incident {active:true,fields:[]} over the API makes Incident appear in project settings and in New issue.
Expected:      ADR 0015: "Organization administrators can rename them or add a new type with an immutable key. Project managers select which types accept new issues and configure the applicable fields". docs/06: Admin covers "custom types and fields".
Actual:        A new type is a dead end in the web UI: no project lists it, so no manager can switch it on. Reproduced with a second type "spike" created over the API and a second new project (OPSB).
Reproduced:    2 of 2
Evidence:      evidence/A07/ui-types.png
               evidence/A07/ui-project-types-start.png
               evidence/A07/ui-project-types-ops.png
               evidence/A07/ui-newissue-types.png
Server log:    POST /api/v2/workspaces/{workspace}/issue-types 201; POST /issues 422 (request 01a2760e-261c-7db1-8033-ff0dc806680d). No errors.
Workaround:    PUT /workspaces/{w}/projects/{p}/issue-types/{typeKey} with If-Match (project ETag) and {"active":true,"fields":[]} for each project.
Likely cause:  Project type list (and admin/Projects.tsx ProjectTypes) only iterates the project's existing project_issue_types rows, which are seeded with the four built-in types when a project is created; nothing creates rows for later or custom types.
Confidence:    high
```

### A07-4: The field form offers Minimum and Maximum for Date and Date-and-time fields, but the server rejects any bound with the generic "The field or issue type definition is invalid."

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Types and fields › New field (Date, Date and time)
Build:         f4ac7355, std
Steps:         Settings › Types and fields › New field: name "F Date", Kind Date, Minimum 2026-01-01, Maximum 2027-12-31, Create field.
               Over the API: POST /fields {kind:"date", minimum:"2026-01-01"} or minimum "2026-01-01T00:00:00Z".
Expected:      ADR 0015: "Integers, decimals, dates, and instants support ordered comparisons". Either bounds work for dates, or the form does not offer them.
Actual:        422 invalid_definition, shown in the dialog as "The field or issue type definition is invalid." Without bounds the date field is created. customfield/value.go bound() accepts only integer and decimal.
Reproduced:    5 of 5 (1 UI, 4 API variants)
Evidence:      evidence/A07/field-fail-FDate.png
Server log:    "route":"/api/v2/workspaces/{workspace}/fields","status":422 (request 01a27609-ca96-79a1-b502-c6192ed3ffb2)
Workaround:    Leave Minimum and Maximum empty for date fields.
Likely cause:  apps/server/internal/customfield/value.go:89 bound() has no date/datetime case; apps/web/src/admin/Config.tsx:162 shows the inputs for date and datetime.
Confidence:    high
```

### A07-5: The web bulk-edit bar cannot change assignees (or start date), although bulk edit defines add/remove assignees and the API supports them

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Issues list › Bulk edit bar
Build:         f4ac7355, std
Steps:         Project Issues, tick several issues.
               The Bulk edit region offers Set priority, Move to status, Add label, Remove label, Set due date, Clear due date, Move to trash, Clear selection.
Expected:      docs/14 V2-3 and ADR 0036: operations are priority, add/remove labels, add/remove assignees, start/due date set or clear, status, trash; "Web list: multi-select and bulk bar".
Actual:        No assignee or start-date control in the bar. POST /issues/bulk with addAssigneeIds works (2 of 2 updated).
Reproduced:    2 of 2
Evidence:      evidence/A07/ui-bulk-status.png
               evidence/A07/ui-bulk-label.png
Server log:    nothing logged
Workaround:    Assign one by one, or use the API.
Confidence:    medium
```

### A08-2: Importing a file exported from Schoty fails as a whole when any issue has an assignee: export writes display names, the import maps the same 'assignees' column as emails.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          CSV export › import round-trip
Build:         f4ac7355, std (seeded via /seed, 36 issues)
Steps:         Assign any issue in a project to yourself (DEMO-5).
               Save a view of that project and Export CSV.
               Import CSV into another project with that file; the web guesses the mapping and maps the 'assignees' column to 'Assignees (emails)'.
               Preview.
Expected:      Plan item: export then import should round-trip. ADR 0058 says export writes assignees by display name and import takes emails, so the column can never match; the importer UI should at least not auto-map it, or the preview should say why.
Actual:        Row with 'Workspace Owner' fails with assignees:unknown_assignee ('Assignees (emails) is not an email of a member who can be assigned here'); because import is all-or-nothing, the other 35 rows are not_applied and committed=false. Reproduced through the API with the same mapping the UI guesses.
Reproduced:    2 of 2
Evidence:      evidence/A08/out-rt-prev.json
               evidence/A08/rt-import-assignees.json
               evidence/A08/csv/export-demo.csv
Server log:    nothing logged (200 responses)
Workaround:    Set the assignees column to 'Not imported' before preview; reassign afterwards.
Likely cause:  guessMapping in apps/web/src/csv.ts matches the export header 'assignees' to the email field; export in tenancy CSV writes display names by design.
Confidence:    high
```

### A09-1: When a live update cancels a request already in flight, the server logs an ERROR and records it as a 500. One viewer and 10 new issues produced 54 ERROR lines.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Real time › live refetch / server logging
Build:         f4ac7355, std
Steps:         Sign in as a member and open a project's Issues page (Live).
               As another user create 10 issues in that project quickly via the API.
               Read qa-instance 09 logs --since 30s app.
Expected:      A request the client gave up on is not logged at ERROR or counted as a 500. Refetch cancellation is intended (ADR 0023; realtime.tsx invalidateScope).
Actual:        54 ERROR lines in about 3 s ('handler error: context canceled', 'two-factor policy check: timeout: context already done: context canceled'), and the request lines show status 500 (e.g. GET /notifications). The whole run has 283 + 83 such errors and 472 status-500 lines. Nothing visible to the user.
Reproduced:    2 of 2
Evidence:      $RUN/evidence/A09/t12-noise.mjs
               $RUN/evidence/A09/server-logs/A09-1-canceled-500.log
               $RUN/evidence/A09/server-logs/all.log
Server log:    {"level":"ERROR","msg":"two-factor policy check","err":"timeout: context already done: context canceled"} / "route":"/api/v2/workspaces/{workspace}/notifications","status":500
Workaround:    Filter out 'context canceled' when reading logs or 5xx metrics.
Likely cause:  apps/server/internal/httpserver/server.go:140 and two_factor.go:64 log every error at ERROR and write 500, with no context.Canceled check.
Confidence:    high
Also:          A03-12 (A03, reported Polish): Requests the browser aborts are logged at level ERROR and recorded with status 500.
               evidence: evidence/A03/server-logs/all.log (grep "context canceled")
Also:          A04-9 (A04, reported Polish): Requests the browser cancels are logged as status 500 with ERROR lines.
               evidence: server-logs/all.log (e.g. request_id 01a27606-b2df-7780-83fe-a3c46b5e75dc)
Also:          A05-7 (A05, reported Minor): Server-side errors in the HTTP log: every request cancelled by the browser (navigation, reload, closed SSE stream) is logged at ERROR level as "handler error: context canceled". This run logged 270 of them.
               evidence: evidence/A05/server-logs/all.log (`grep '"level":"ERROR"'`)
Also:          A06-8 (A06, reported Polish): A client that disconnects mid-request is logged as level ERROR with HTTP status 500
               evidence: evidence/A06/server-logs/all-before-reset.log evidence/A06/server-logs/all.log
```

### A10-1: When a workflow validator (approvals) refuses an automation's "move to status" action, the run history says only "Step a1 failed: unexpected error." and nothing is logged.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Automation › run history
Build:         f4ac7355, public
Steps:         1. Create a workflow "Gated" with statuses backlog, todo, review, done and canceled, and the transitions Plan (backlog→todo), Start review (todo→review) and Ship (review→done, validator `approvals` count 1). Publish it and bind it to the Task type of project START.
               2. Create a task and move it to Review.
               3. Create a rule "Ship it": trigger issue.updated, condition title contains "ship-me", action issue.transition toStatus "done". Publish and enable it.
               4. Rename the issue to "… ship-me".
               5. Open Settings › Projects › START › Automations › Ship it › Runs, or GET …/automations/{id}/runs.
Expected:      ADR 0043 says domain failures such as an invalid transition fail the step and the run without retries. The run is correctly failed and not retried, but the message should name the cause, as the manual move does: `422 transition_validation_failed` "The issue did not satisfy a workflow validator." with `failedRules: ["approvals"]`.
Actual:        Run `failed`, error "Step a1 failed: unexpected error."; the step error is "unexpected error.". The UI shows the same text.
Reproduced:    2 of 2 (START-1 and START-3 from fresh issues)
Evidence:      evidence/A10/A10-1-ship-it-runs.json, A10-1-manual-transition-refused.json, A10-1-run-history-ui.png
Server log:    nothing logged (no warn or error for the failed step)
Workaround:    Try the move by hand to see the reason.
Likely cause:  apps/server/internal/tenancy/automation.go:677 `describeFailure` maps ErrTransitionUnavailable, but not `ErrTransitionValidator` (or `ErrTransitionWarning`), so a validator refusal falls through to "unexpected error.".
Confidence:    high
```

### A10-2: An automation dry run reports "Would move START-4 to done" (would_run) for a transition that the workflow's approval validator then refuses.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Automation › dry run
Build:         f4ac7355, public
Steps:         1. Set up as in A10-1, with an issue in Review whose title contains "ship-me".
               2. POST …/automations/{Ship it}/dry-run {"issueId": <issue>, "published": true}.
               3. Move the same issue to done by hand, or let the rule run.
Expected:      ADR 0043: a dry run "validates actions read-only (transition availability, …)". A transition that will be refused should be reported as `would_fail` with the reason.
Actual:        `{"steps":[…{"nodeId":"a1","outcome":"would_run","description":"Would move START-4 to done."}]}`. The real move answers 422 transition_validation_failed, and the real run fails (A10-1).
Reproduced:    2 of 2 (START-1 and START-4)
Evidence:      evidence/A10/A10-1-dry-run.json, A10-1-manual-transition-refused.json
Server log:    nothing logged
Workaround:    none in the dry run
Likely cause:  tenancy/automation_run.go:288 `describeAction` checks only that the transition is available, not its validators.
Confidence:    high
```

### A10-4: An automation webhook action to a refused address (a private IP, or this server itself) is retried five times over about 6 minutes, and the run shows "Queued" with no error until the end.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Automation › outbound webhook action
Build:         f4ac7355, public
Steps:         1. In DEMO create the rules "wh-private" (issue.created → webhook https://192.168.1.1/hook) and "wh-self" (issue.created → webhook https://localhost:18210/api/v2/x). Both drafts are accepted with no draftProblems. Publish and enable them.
               2. Create an issue in DEMO.
               3. Watch the rule's Runs.
Expected:      ADR 0043 says webhooks to private, loopback or self addresses are refused. A refusal by policy is permanent (ADR 0053 drops such plugin deliveries without retry), so the run should fail at once with the reason. The editor could also flag these URLs as draft problems, as it does for http://.
Actual:        The River job is retried with backoff (job errors "webhook failed: the destination could not be reached or is not allowed" and "webhook failed: a rule cannot send webhooks to this server", attempts 1 to 5). Meanwhile the run's status is `queued` with no error and no steps for about 6 minutes. Finally: `failed`, "A step kept failing: webhook failed: the destination could not be reached or is not allowed" (or "…a rule cannot send webhooks to this server"), with an empty steps list, so the webhook step never appears in the history.
Reproduced:    2 of 2 (two issues, both rules)
Evidence:      evidence/A10/A10-4-webhook-refused-runs.json; river_job rows 360, 361, 378, 379 (psql)
Server log:    nothing logged by the app while retrying
Workaround:    none; wait for the retries to run out
Likely cause:  The SSRF refusal is returned as a transport error (errWebhookFailed), which River retries. The run row is updated only on the final attempt.
Confidence:    medium
```

### A11-2: The MCP session-cap 429 says "try again in a minute", but a slot frees only after 10 idle minutes, and no Retry-After is sent

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          MCP › session limits
Build:         f4ac7355, fakegit
Steps:         1. New token. initialize 6 times without DELETE. 2. Retry initialize after 1, 2.5 and 5.5 minutes.
Expected:      ADR 0047/INSTALL: 5 open sessions, idle sessions end after 10 minutes; the refusal should say so, ideally with Retry-After.
Actual:        429 rate_limited "Too many MCP sessions for this token. Close one or try again in a minute.", no Retry-After; still 429 at +52 s, +2.5 min and +5.5 min; a second token recovered only about 10 min after last use. The same text serves the 10-opens-a-minute limit.
Reproduced:    2 of 2
Evidence:      evidence/A11/mcp/session-cap-timeline.txt
               evidence/A11/mcp-cap2-after-70s.txt
Server log:    nothing logged beyond request lines
Workaround:    Send DELETE when the client ends, or use a fresh token.
Likely cause:  apps/server/internal/httpserver/mcp.go:168-169, one message for the live-session cap and the open-rate limit.
Confidence:    high
```

### A11-3: MCP heartbeat_agent_run leaves out the answer to an agent's question, which REST heartbeat returns

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          MCP › agent tools / Agents › questions (ADR 0077)
Build:         f4ac7355, fakegit
Steps:         1. Agent token (agent, mcp, issues:*). Queue, claim via MCP, report running. 2. REST approval-requests kind question. 3. Answer it on the Approvals page. 4. heartbeat_agent_run over MCP and POST heartbeat over REST.
Expected:      ADR 0047: heartbeat_agent_run mirrors REST heartbeat and reports the claim's latest approval; ADR 0077: the agent reads the answer from heartbeat.
Actual:        REST approval has "answer":"Use eu-west"; MCP approval has only id, kind, stageId, state, and the output schema has no answer field.
Reproduced:    2 of 2
Evidence:      evidence/A11/mcp/heartbeat-answer-missing.txt
               evidence/A11/approvals-question.png
Server log:    nothing logged
Workaround:    Use REST heartbeat to read the answer.
Likely cause:  apps/server/internal/httpserver/mcp.go:490-495 (mcpApprovalState lacks Answer) and about line 903.
Confidence:    high
```

### A12-2: A backup interrupted by a crash leaves a hidden .partial archive and a .copy spool file in the backup volume that are never removed.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Backups › backup worker
Build:         f4ac7355, std
Steps:         1. Put about 500 MB of attachments in a workspace (20 × 24 MiB).
               2. Back up now; once the worker starts the run, SIGKILL the backup container (qa-instance 12 kill backup, or docker kill), then start it again.
               3. List the backup volume including dot files (docker cp schoty-qa-12-backup-1:/var/lib/schoty-backups - | tar tv).
Expected:      An interrupted run is marked interrupted and its temporary files are cleaned up on the next start or tick. The ADR 0029/0030 promise of no partial archive under the final name holds; disk use should not grow.
Actual:        After 2 interruptions and restarts, the volume holds .schoty-backup-20261214T194103Z.tar.gz.age.partial (324,679,240 bytes), .schoty-backup-20261214T194951Z.tar.gz.age.partial (5.7 MB), schoty-backup-2743963007.copy (3.4 MB) and schoty-backup-3428167053.copy, next to the one real archive. `admin backup list` does not show them, retention does not prune them, and they were still there after more ticks. The run itself is handled correctly: it is marked "interrupted" / "The server stopped while this backup was running." once the heartbeat is 3 minutes old.
Reproduced:    2 of 2
Evidence:      evidence/A12/backup-volume-leftovers.txt, evidence/A12/backup-volume-leftovers-2.txt
Server log:    backup-1 ... "backup worker started" only; nothing about the leftovers
Workaround:    Delete the dot files by hand (the image has no shell, so this needs a helper container on the volume).
Likely cause:  apps/server/internal/backup/store.go:91 (localStore.Put temp ".<name>.partial") and internal/backup/create.go:197 (os.CreateTemp(... "schoty-backup-*.copy")) are removed only by deferred cleanup in the same process; nothing sweeps them at worker start.
Confidence:    high
```

### A12-3: An attachment upload cut off by an app crash cannot be retried: every later PUT for that reservation answers 409 until it expires 30 minutes later.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Issue › attachments, resilience
Build:         f4ac7355, std
Steps:         1. Initiate an 8 MiB attachment and stream its PUT slowly.
               2. After about 4 MB, SIGKILL the app container (qa-instance 12 kill app), then start it.
               3. PUT the content again to the same attachment with its current ETag.
Expected:      The reservation is still "pending", so a retry is accepted (or answers 422 if the bytes are wrong).
Actual:        409 {"code":"attachment_state_conflict","title":"The attachment is in a different upload state."}. Before reading the body, the store finds the <id>.part file the killed process left behind (O_EXCL) and returns ErrBusy. The row stays pending until expires_at (created + 30 min), and the cleanup job then deletes the .part. Until then it counts against the 20-pending-uploads limit.
Reproduced:    2 of 2
Evidence:      evidence/A12/slow.txt, evidence/A12/slow2.txt, evidence/A12/upload-after-crash-409.txt
Server log:    app-1 ... "route":"/api/v2/workspaces/{workspace}/issues/{issue}/attachments/{attachment}/content","status":409
Workaround:    Start a new upload (a new reservation works).
Likely cause:  apps/server/internal/attachment/store.go:97-100 (OpenFile(name+".part", O_CREATE|O_EXCL) → ErrBusy); a stale .part from a dead process is treated as an upload in progress.
Confidence:    high
```

### A13-3: admin upgrade check last_verified_backup (and Settings › Backups last success) can name an archive that no longer exists on the target, including one from another installation after a restore.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Upgrade › admin upgrade check
Build:         f4ac7355, prodlike, upgraded from nightly-e0593e9
Steps:         Two same-day backups so the first is pruned
               SCHOTY_IMAGE=<new> docker compose run --rm --no-deps backup admin upgrade check
               Also on a clean installation restored from that archive
Expected:      INSTALL: the check prints the age of the last verified backup
Actual:        Names schoty-backup-20261214T190957Z.tar.gz which is absent from admin backup list on 13 and never existed on 23
Reproduced:    2 of 2
Evidence:      evidence/A13/upgrade-check.txt
               evidence/A13/upgrade-check-23-verified-backup-missing.txt
               evidence/A13/backup-runs-vs-archives-13.txt
Server log:    nothing logged
Workaround:    Trust admin backup list / verify instead
Likely cause:  apps/server/cmd/server/upgrade.go:80 reads backup_runs without checking the store
Confidence:    high
Also:          A12-4 (A12, reported Minor): The Backups page history and "Last successful backup" point at archives that no longer exist, and after a restore they describe the source server's archives.
               evidence: evidence/A12/history-vs-target.txt, evidence/A12/restore-target-archives.txt, evidence/A12/backups-worker-dead.png
```

### A13-4: INSTALL restore step 4 always passes --identity /restore/schoty-backup.key, which fails for an unencrypted archive (the default).

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Docs › INSTALL › Restore
Build:         nightly-e0593e9 restore target, prodlike
Steps:         Unencrypted archive in ./restore
               Run step 4 word for word
Expected:      Documented command restores; step 3 says the key is only for encrypted archives
Actual:        ERROR exit cmd=admin backup err=open /restore/schoty-backup.key: no such file or directory; without --identity it restores
Reproduced:    1 of 1 word for word; 3 of 3 without --identity
Evidence:      evidence/A13/restore-step4-wordforword.txt
               evidence/A13/restore-23.txt
Server log:    the error line above
Workaround:    Omit --identity for unencrypted archives
Likely cause:  Docs only
Confidence:    high
Also:          A12-1 (A12, reported Minor): Restore step 4 in INSTALL, copied as written, fails for an unencrypted archive (the default) because it always passes --identity.
               evidence: evidence/A12/restore-literal-step4.txt, evidence/A12/restore-run.txt
```

### A13-7: With the backup worker stopped, Back up now is refused with the title 'Backups are not configured on this server.' although they are configured.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Backups API
Build:         nightly-e0593e9 (not re-checked on f4ac7355), prodlike
Steps:         Stop the backup service
               POST /api/v2/admin/backups/runs
Expected:      Refusal names the cause (worker stopped), as GET /admin/backups does
Actual:        409 backups_unavailable 'Backups are not configured on this server.'; status says 'The backup worker ... has stopped.'
Reproduced:    2 of 2 on old build
Evidence:      evidence/A13/backup-queue-worker-stopped.txt
Server log:    request line 409 only
Workaround:    Read the Settings › Backups status text
Confidence:    medium
Also:          A12-5 (A12, reported Polish): While the backup worker is stopped, Back up now is refused with "Backups are not configured on this server."
               evidence: evidence/A12/start-while-worker-stopped.txt, evidence/A12/backups-worker-dead.png
```

### A14-1: /seed "Large (96 issues)" makes only 94 issues: two planned issues are always rejected because their due date is before their start date

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Seed UI (/seed, ADR 0090)
Build:         f4ac7355, dev instance behind Traefik
Steps:         Sign in as dev-admin, open /seed
               Name 'Seed large', key LARGE, size Large (96 issues), Create demo data
Expected:      ADR 0090 §4: 96 issues from a deterministic plan; the plan should not contain invalid issues
Actual:        Two POST /issues return 422 validation_failed {code: before_start_date, field: dueDate} (startDate 2026-12-12 or 2026-12-11, dueDate 2026-12-10); log says 'Skipped "Login loops after the OIDC callback": Check the issue fields.' twice, then 'Created 94 issues.' The rest of the data is coherent.
Reproduced:    3 of 3 (LARGE, LARGE2, STOPT)
Evidence:      evidence/A14/seed-large-LARGE.json
               evidence/A14/seed-large-LARGE.png
               evidence/A14/seed-coherence.txt
Server log:    not available (no access to dev server logs)
Workaround:    none needed
Likely cause:  apps/web/src/seed.ts:81-82: startIn = -((at%5)+1) and dueIn = (at%9)*3-4 give due before start when at%9==0 and at%5 in {0,1,2}; seed.test.ts does not check it
Confidence:    high
```

### A14-2: After a redeploy, a tab that was already open goes completely blank when it opens an issue, because a missing old /assets/*.js chunk is answered with index.html (200 text/html)

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Web shell › lazy Editor chunk; server static fallback
Build:         f4ac7355, dev instance behind Traefik
Steps:         Sign in, open the LARGE board
               Simulate a redeploy: route the browser's /assets/Editor-<hash>.js request to /assets/Editor-oldhash123.js on the real server
               Click a card
Expected:      404 for a missing hashed asset, and an error message or reload instead of an unmounted app
Actual:        The server returns 200 text/html (index.html) for missing /assets/*.js and /favicon.ico; Chromium: 'Failed to load module script ... MIME type of "text/html"' and 'TypeError: Failed to fetch dynamically imported module'; the page is entirely white (body text length 0)
Reproduced:    2 of 2 (deep link and click from the board)
Evidence:      evidence/A14/stale-chunk-click.png
               evidence/A14/stale-chunk-2.txt
               evidence/A14/stale-chunk-issue.png
               evidence/A14/stale-chunk.txt
               evidence/A14/headers-raw.txt
Server log:    not available (no access to dev server logs)
Workaround:    Reload the tab after each deploy
Likely cause:  apps/server/internal/httpserver/server.go serveWeb falls back to index.html for any missing path including assets/; lazy(() => import('./Editor.tsx')) in IssueProperties.tsx:28, CreateIssue.tsx:22, Activity.tsx:19 has no error boundary or vite:preloadError reload
Confidence:    high
```

### A14-3: With 94 issues the project board takes 0.5 to 1.1 s to show every card, mostly main-thread rendering, and closing an issue back to the board takes about 0.9 s

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Board › load and issue close
Build:         f4ac7355, dev instance behind Traefik, project LARGE (94 issues)
Steps:         Seed Large
               Load the board 5 times (warm cache), time until the last card is visible
               Open a card and press Escape 5 times
Expected:      Under about a second (brief)
Actual:        Board median 915 ms, worst 1014 ms; a second run gives 564-1122 ms. API calls finished by 198-754 ms; 450-700 ms of long tasks (rendering). Open from board 278/334 ms; close 913/1096 ms. Other pages are fine: Issues list 206/216, search 209/219, issue view 217/335 ms.
Reproduced:    2 of 2 measurement runs
Evidence:      evidence/A14/timing.json
               evidence/A14/board-detail.json
               evidence/A14/timing-board.png
Server log:    not available (no access to dev server logs)
Workaround:    none needed
Likely cause:  Client-side rendering of all columns with several re-renders as the per-column card requests resolve
Confidence:    medium
```

### A15-2: The Epics page hides epic titles below about 1100 px of window width, and the title is the only link to open the epic

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Project › Epics page (layout)
Build:         f4ac7355, std (seeded with /seed Medium: DEMO project, 36 issues)
Steps:         Open Demo project › Epics at window widths 375, 414, 720, 800, 900 or 1024 px.
Expected:      Each epic row shows its title (truncated with an ellipsis if needed) and can be opened (docs/06 Epics page; ADR 0086 rows).
Actual:        a.epic-title gets 0 px width at 720–900 px (sidebar shown) and 5 px at 375 px, 44 px at 414, 70 px at 1024; titles are invisible (a single letter at 375). The status text is cut ('In progr'). Since the title link is the only link in the row, the epic cannot be opened with a mouse or tap from this page at those widths. At 1100 px and wider it is fine.
Reproduced:    2 of 2 (matrix both themes at 375; width sweep epicw.mjs)
Evidence:      evidence/A15/shots/proj-epics_375_light.png; evidence/A15/shots/proj-epics_375_dark.png; evidence/A15/epics-800.png; agents/A15/epicw.mjs
Server log:    nothing logged
Workaround:    Open the epic from the Issues list or the board, or Tab to the (invisible) link.
Likely cause:  apps/web/src/css/board.css:188-196: .epic-progress, .epic-bar (96px), .epic-status (88px), .epic-date (84px) are flex:none; .epic-title is the only shrinkable item; the 650 px media query hides only the bar and status.
Confidence:    high
```

### A15-3: Audit log and Backups tables push the whole page sideways at 375 px and at 200% text size

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Audit log, Settings › Backups and import (reflow)
Build:         f4ac7355, std (seeded with /seed Medium: DEMO project, 36 issues)
Steps:         Open Settings › Audit log (and Settings › Backups and import) at 375 px wide; or at 1280 px with the root font size at 200% (the method of e2e ux.spec 'text scaled to 200% stays usable').
Expected:      No horizontal page scroll at 320–375 px or 200% text (ADR 0071 / ADR 0024: '200% text without horizontal scrolling'; WCAG 1.4.10). Other tables use .table-scroll.
Actual:        Document width 605 px (audit) and 547 px (backups) at 375; 1836 px and 1704 px at 1280 with 200% text. The unbreakable <code> target ids (audit) and archive file name (backups) widen the table; the whole page, including the top bar, shifts left when scrolled.
Reproduced:    3 of 3 (light, dark, 200% text)
Evidence:      evidence/A15/audit-375-table.png; evidence/A15/backups-375-table.png; evidence/A15/text200/settings-audit.png; evidence/A15/text200.json; evidence/A15/matrix.json
Server log:    nothing logged
Workaround:    Rotate or widen the screen.
Likely cause:  The tables (table.issues.audit and the recent-runs table.issues) are not wrapped in .table-scroll (styles.css:288) and the code cells do not wrap.
Confidence:    high
```

### A15-4: An epic's sub-issue list is wider than a 375 px phone screen, so titles are cut by the screen edge and the page scrolls sideways

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › Sub-issues (epic) at 375 px
Build:         f4ac7355, std (seeded with /seed Medium: DEMO project, 36 issues)
Steps:         Open DEMO-1 (an epic with 6 sub-issues) at 375×812.
Expected:      Sub-issue rows fit the panel and truncate titles with an ellipsis (ADR 0086 rows; docs/06: at 720 px or narrower the panel stacks and the page scrolls as one, vertically).
Actual:        The sub-issue group and rows extend to x=470 px; document width 470 px; titles are cut by the viewport edge without ellipsis; the 'Sub-issues (6)' header wraps onto two lines ('Sub-' / 'issues (6)'). Same in dark theme. Bug-type issue views (no sub-issues) do not overflow.
Reproduced:    2 of 2 (both themes)
Evidence:      evidence/A15/shots/issue-epic_375_light.png; evidence/A15/shots/issue-epic_375_dark.png
Server log:    nothing logged
Workaround:    Wider screen, or open the sub-issues list.
Likely cause:  css/subissues.css: fixed-width row parts (key 63px, tools 4×44px under coarse pointer in the header) leave the row min-content wider than the panel; the container does not clip or scroll.
Confidence:    medium
```

### A15-6: In a short window (phone landscape, or 200% zoom) the New issue dialog's description field lies under the property buttons

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          New issue dialog (short viewports)
Build:         f4ac7355, std (seeded with /seed Medium: DEMO project, 36 issues)
Steps:         Open the Issues page at 812×375 (phone landscape, touch) or 640×400 (1280×800 at 200% browser zoom). Press New issue.
Expected:      Title, description and the property row are laid out one under another (docs/06 New issue dialog; ADR 0071 200% zoom).
Actual:        The description editor (y 203–240 at 812×375) overlaps the 'No priority / Assignee / Labels…' row (y 188); 'Add description…' is drawn over the 'No priority' chip and the dialog's footer is cut at the bottom. At 1280×500 and taller it is correct.
Reproduced:    2 of 2 viewports, twice each
Evidence:      evidence/A15/new-issue-812x375-touch.png; evidence/A15/zoom200/dlg-new-issue.png; agents/A15/nidesc.mjs
Server log:    nothing logged
Workaround:    Use a taller window; or fill the description in the issue view after creating.
Likely cause:  css/new-issue.css: the dialog's max-height shrinks the flexible description area below its content height while the chips keep their size; the dialog body does not scroll.
Confidence:    medium
```

### A15-7: The issue description editor shows no focus indicator when tabbed into

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › Description (keyboard, focus visible)
Build:         f4ac7355, std (seeded with /seed Medium: DEMO project, 36 issues)
Steps:         Open DEMO-4; focus the Title field; press Tab.
Expected:      A visible focus indicator (docs/06 'visible focus'; WCAG 2.4.7). The Title field shows a blue ring and the comment editor darkens its border.
Actual:        Focus moves into the description (.ProseMirror-focused) but no outline, ring, border or background changes on it or its .editor/.rich-editor/.description-field ancestors (outline-style none, box-shadow none); only the text caret appears. Same in dark theme.
Reproduced:    2 of 2 (light, dark)
Evidence:      evidence/A15/focus-title.png; evidence/A15/focus-desc.png; evidence/A15/focus-comment.png; evidence/A15/focus-description-dark.png; agents/A15/ring.mjs
Server log:    nothing logged
Workaround:    None needed to type; the caret shows where focus is.
Likely cause:  Huly-style borderless description (ADR 0089/0092) without a :focus-within style.
Confidence:    high
```

### A17-1: Inserting a code block from "More inserts" turns the line being typed, mention included, into code. The mention is silently destroyed, so the person is never notified.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › comment box › More inserts › Code block
Build:         f4ac7355, prodlike
Steps:         1. Open any issue (e.g. SCHOTY-52) as a contributor.
               2. In "Add a comment" type "Ping ", press the Mention button, pick Mason Besmer, type " see the stack:".
               3. Press More inserts › Code block, type code, Send.
Expected:      A code block is inserted below the line, as in any rich-text editor. docs/06 (ADR 0086): More inserts offers Code block; the comment keeps its text and mention.
Actual:        The whole paragraph becomes the code block: stored body is {codeBlock: "Ping   see the stack:if y := ..."}. The mention node is dropped (three spaces where it was); no 'mentioned you' notification. Since Enter sends the comment (A17-4), this was the only way I found to put prose and code in one comment.
Reproduced:    2 of 2 (SCHOTY-17, SCHOTY-52)
Evidence:      evidence/A17/shots/s39-03-code-typed.png, evidence/A17/shots/s39-04-sent.png, evidence/A17/shots/s83-01-before-insert.png, evidence/A17/shots/s83-02-after-insert.png (editor HTML before/after in the run log of s83)
Server log:    nothing logged (POST comments 201)
Workaround:    Post the code in its own comment that starts with '''go; mention in a separate comment.
Likely cause:  Code block command is setCodeBlock (converts the current block) instead of inserting a new block after it.
Confidence:    high
```

### A17-2: With a 1024 px wide window the issue view stacks the properties panel but keeps two scroll areas: the panel takes the bottom half and the description, sub-issues and comments get a ~300 px strip.

```
Severity:      Minor
Reported as:   Minor
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › layout at narrow content width
Build:         f4ac7355, prodlike
Steps:         1. Window 1024x768, navigator shown (default).
               2. Open SCHOTY-1 (epic with 7 sub-issues) or SCHOTY-17 (comments).
               3. Scroll the main column.
Expected:      docs/06 (ADR 0089): "at 720px or narrower the panel stacks under the main column and the page scrolls as one."
Actual:        The panel is stacked but pinned to the lower ~350 px; the main column scrolls on its own in the upper ~300 px, so a sub-issue list or a comment thread shows 3-6 rows at a time. Sub-issue rows also overflow sideways (label chips cut at the right edge). At 1100 px (side-by-side layout) it is fine.
Reproduced:    2 of 2 (two issues), 1024x768
Evidence:      evidence/A17/shots/s87-01-epic-1024.png, evidence/A17/shots/s88-01-scrolled-1024.png, evidence/A17/shots/s89-01-SCHOTY-1-wheel300.png, evidence/A17/shots/s89-04-SCHOTY-17-wheel900.png, evidence/A17/shots/s88-02-scrolled-1100.png
Server log:    n/a
Workaround:    Hide the navigator or widen the window.
Confidence:    medium
```

### A00-2: deploy/test-plugin.sh fails when run directly because it relies on Taskfile.yml's global SCHOTY_SEED_STARTER=true, unlike test-client-auth.sh which sets it itself

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Developer tooling > test-plugin
Build:         f4ac7355, schoty-plugin-test stack
Steps:         Run ./deploy/test-plugin.sh without SCHOTY_SEED_STARTER in the environment
Expected:      Script is self-contained like test-client-auth.sh, which exports SCHOTY_SEED_STARTER=true
Actual:        TypeError: Cannot read properties of undefined (reading '0') at plugin.test.ts:70; GET /api/v2/workspaces/{workspace}/projects 400
Reproduced:    1 of 1
Evidence:      $RUN/evidence/A00/test-plugin-attempt4-noseed.log
               $RUN/evidence/A00/test-plugin.log
Server log:    route /api/v2/workspaces/{workspace}/projects status 400
Workaround:    export SCHOTY_SEED_STARTER=true or use task
Likely cause:  missing export in deploy/test-plugin.sh; plugin.test.ts dereferences before its assert
Confidence:    high
```

### A01-2: The setup form's button says "Create workspace", but setup creates no workspace in a production configuration.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Setup › /setup page; API contract
Build:         f4ac7355, prodlike
Steps:         1. Fresh instance with SCHOTY_SEED_STARTER=false. 2. Open /setup.
Expected:      INSTALL.md line 23: "Setup creates no workspace or project by default". The button should say what happens, e.g.
               "Create administrator".
Actual:        The button is "Create workspace" (apps/web/src/Auth.tsx:116). After it, the admin lands on "You haven't joined a
               workspace. Create one below", with a second "Create workspace" button. The openapi `completeSetup` description has the
               same error: "Creates the first instance administrator, workspace, and private project".
Reproduced:    2 of 2 (both setups)
Evidence:      evidence/A01/setup-02-wrongtoken.png, setup-04-after.png
Server log:    nothing relevant
Workaround:    none needed
Confidence:    high
```

### A01-3: The "Confirm your password" re-authentication dialog offers "Sign in again with single sign-on" on an instance without single sign-on.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Re-authentication › admin actions
Build:         f4ac7355, prodlike (no OIDC configured)
Steps:         1. Sign in as instance admin, wait >10 min. 2. Account › Instance administration › Bob › Manage › Set password.
Expected:      Only the password prompt; the SSO hint only when /instance reports an OIDC provider (as the Account page does).
Actual:        The dialog shows "No password? Sign in again with single sign-on." The link goes to /api/v2/auth/oidc/start, which
               redirects to /login?error=sso_unavailable, and the admin loses the action they were doing.
               (Rest of the flow passes: wrong password -> inline error, right password -> the action is retried and succeeds.)
Reproduced:    1 of 1 in the UI. The link is unconditional in apps/web/src/admin/common.tsx (useAdminAction), so every admin re-auth shows it.
Evidence:      evidence/A01/reauth-02-dialog.png, reauth-03-wrong.png, reauth-04-done.png
Server log:    nothing relevant
Likely cause:  apps/web/src/admin/common.tsx, the <p className="muted">No password? ...</p> line is not gated on instance.oidcProvider.
Confidence:    high
```

### A01-4: Wrong "current password" messages say "Incorrect email or password." on screens where no email is entered.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Account › Change password; re-auth dialog; /reset
Build:         f4ac7355, prodlike
Steps:         1. Account › Password: enter a wrong current password and a valid new one, then Change password.
               2. Or, in the admin re-auth dialog, enter a wrong password.
Expected:      e.g. "Current password is incorrect."
Actual:        "Incorrect email or password." (shared problem title of invalid_credentials). Similarly /reset says "This link is invalid,
               already used, or expired." although the page asks for a "Recovery token", not a link.
Reproduced:    2 of 2 (change password, re-auth dialog)
Evidence:      evidence/A01/acct-02-wrongcurrent.png, reauth-03-wrong.png, reset-02-bogus.png
Server log:    nothing relevant
Likely cause:  apps/server/internal/httpserver/auth.go:209-218 (identityProblem titles reused by /me/password, /auth/reauthenticate, /auth/password-reset)
Confidence:    high
```

### A01-5: A deep link to /admin does not survive sign-in; the person lands on the workspace home.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Sign-in › next parameter
Build:         f4ac7355, prodlike
Steps:         1. Signed out, open http://localhost:18201/login?next=%2Fadmin (what the app itself builds when you open /admin signed out).
               2. Sign in.
Expected:      Back on /admin, as for other in-app deep links (/?workspace=…&page=labels survives sign-in correctly).
Actual:        Lands on "/". safeNext() only allows "/", "/authorize" and "/account".
Reproduced:    1 of 1 in the browser; deterministic from apps/web/src/api.ts:45-55.
Evidence:      evidence/A01/next-param.txt; apps/web/src/api.ts:45-55
Server log:    nothing relevant
Workaround:    Account › Instance administration link.
Likely cause:  apps/web/src/api.ts:50 allowlist lacks "/admin" (and "/invite", "/reset" are not needed). Open-redirect attempts
               (//evil, /\evil, https://evil, javascript:) were all refused correctly.
Confidence:    high
```

### A01-6: `schoty admin setup-token --help` ignores the flag and issues a live setup token; `schoty --help` is "unknown command".

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          CLI
Build:         f4ac7355, prodlike
Steps:         1. Fresh instance. 2. docker compose exec app /usr/local/bin/schoty admin setup-token --help
Expected:      Usage text, or an error for an unknown flag; no token issued.
Actual:        Prints "Setup token (valid 1 hour, single use): <token>". After setup, `setup-token --bogus` also ignores the flag
               ("setup already completed"). `schoty --help` prints `unknown command "--help"`; `config check --help` runs the check.
Reproduced:    --help issued a token 1 of 1 (fresh instance only); unknown flags ignored 2 of 2.
Evidence:      transcript only (token not recorded)
Server log:    n/a
Workaround:    none needed; the token is single-use and expires in 1 h
Confidence:    high
```

### A01-7: First-run empty states give little guidance: the owner's empty project list has no create action, and an invalid workspace slug gets only "Please match the requested format."

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          First run › workspace and project creation
Build:         f4ac7355, prodlike
Steps:         1. After setup, create workspace "Home Lab" with slug "Home Lab!". 2. Fix slug, create. 3. Look at All projects.
Expected:      Slug rule stated (lowercase letters, digits, hyphens; 2–63 chars). Empty project list for an owner says how to create one.
Actual:        Browser tooltip "Please match the requested format." (input has a pattern but no title). The main area of the new workspace
               says "No projects are available to this account." with no button. Creating one is possible from the small "+" next to
               YOUR PROJECTS (→ Settings › Projects), which works. Key and slug are not suggested from the name (the slug falls back to
               slugify(name) only if left empty).
Reproduced:    1 of 1 (UI path is deterministic)
Evidence:      evidence/A01/ws-02-badslug.png, ws-03-created.png, proj-02-created.png
Server log:    nothing relevant
Confidence:    high
```

### A01-8: Account › Sessions lists every session as "Browser" with only a time, and there is no "sign out all other sessions" control.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Account › Sessions
Build:         f4ac7355, prodlike
Steps:         1. Sign in as Bob in two browsers and once with curl. 2. Open /account.
Expected:      Enough to tell sessions apart (browser/OS, address or sign-in time) and one action to end the others.
Actual:        Four rows "Browser · Last active 12/14/2026, 1:10:17 PM" etc. (the curl session also shows as "Browser"). Ending them needs
               one "Revoke session" per row, or a password change (which does sign the others out, as documented). Revoke itself works:
               the other browser goes to /login on its next request.
Reproduced:    1 of 1
Evidence:      evidence/A01/acct-01-page.png, acct-03-changed.png
Server log:    nothing relevant
Confidence:    high
```

### A02-5: When an owner stops requiring two-step verification, members already on the "Two-step verification required" screen stay locked on it until they reload or press "I've set it up".

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Workspace › two-step verification requirement (ADR 0057)
Build:         f4ac7355, std
Steps:         Owner turns the requirement on
               Member with no factor signs in and sees the screen
               Owner turns it off
               Watch the member's page 40 s without reloading
Expected:      The workspace returns, as turning it on reaches open pages within seconds.
Actual:        Still refused after 5 s and 40 s. "I've set it up" or a reload opens the workspace.
Reproduced:    2 of 2
Evidence:      evidence/A02/pol-32-bob-stale-after-off.png
               evidence/A02/policy-off-stale.txt
Server log:    nothing logged
Workaround:    Reload
Likely cause:  Stream closes on permission_revoked and does not reconnect (ADR 0057 Consequences)
Confidence:    high
```

### A02-8: /me/preferences accepts "posixrules" and "Factory" as a time zone; they are not zones, and the Account page then shows "Factory".

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Preferences API › timeZone validation
Build:         f4ac7355, std
Steps:         PATCH /api/v2/me/preferences {"timeZone":"Factory"} and "posixrules"
Expected:      ADR 0095: only IANA zone names.
Actual:        Both 200. The Account page shows the chip "Factory" and GMT+0. Other bad names are refused correctly (422).
Reproduced:    2 of 2
Evidence:      evidence/A02/tz-16-factory-zone.png
Server log:    nothing logged
Likely cause:  Validator trusts time.LoadLocation, which loads any embedded tzdata file
Confidence:    high
```

### A03-8: Workspace admins are offered actions only owners may take, and each fails with the generic "You don't have permission to do that."

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Members (as workspace admin)
Build:         f4ac7355, std
Steps:         As admin Bob: change the owner's role, set a member to Owner or Admin, Remove the owner, invite with role Admin.
Expected:      ADR 0010: admins manage members and guests only. The UI could hide these actions or explain the rule.
Actual:        All controls are enabled. Each call returns 403 forbidden and shows "You don't have permission to do that." The select snaps back correctly.
Reproduced:    2 of 2
Evidence:      evidence/A03/08-bob-members.png, evidence/A03/08-bob-invite-admin.png
Server log:    PATCH/DELETE …/members/{user} 403, POST …/invites 403
Confidence:    high
```

### A03-9: The audit log's actor filter is hard to use: the instance view needs a raw user UUID that no screen shows, and the workspace view lists only current members.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Audit log
Build:         f4ac7355, std
Steps:         1. As instance admin, switch "Events of" to The instance; type a name into "Actor (user id)" → "Please match the requested format."
               2. In workspace scope, remove a member; their earlier events can no longer be selected by actor.
Expected:      Filters that work from what the page shows (ADR 0054 defines actor as a user id; the UI is the issue).
Actual:        /admin › People shows no ids. Removed members' rows show a bare UUID as actor, which ADR 0054 intends, and cannot be picked in the Actor select.
               The other filters work:
               - action prefix, including % taken literally;
               - target type;
               - From and Before in the display time zone (America/Chicago tested);
               - a reversed range gives "No events match";
               - Load more, 120 of 120 with no duplicates.
Reproduced:    2 of 2
Evidence:      evidence/A03/15-audit-ws.png, 15-audit-instance.png, 15-audit-ws-target-filter.png
Confidence:    high
```

### A03-10: Membership and grant changes are immediate and unconfirmed, and a grant's role cannot be changed in place.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Members; Settings › Projects › Access grants
Build:         f4ac7355, std
Steps:         1. Members › Role for <member> → Guest. The change applies on select with no confirmation, and the member's Manager/Contributor grants are deleted, as ADR 0010 intends.
               2. Access grants › Grant an existing grantee another role → "That person already has a grant on this project."
               3. Grant a guest Contributor (the default role) → "That member cannot receive this access."
Expected:      A confirmation before an action that silently drops project access; a way to change a grant's role.
Actual:        As described. There is no edit; the only way is Revoke, then Grant. The person list also offers owners and admins, who already manage everything.
Reproduced:    1 of 1 each
Evidence:      evidence/A03/27-grants-dup.png; script output 21-guest-demote.mjs (PRIV grants before/after)
Confidence:    high
```

### A03-11: Suggested slugs break accented letters into hyphens.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Account › Workspaces › Create workspace (the same slugify feeds the project form)
Build:         f4ac7355, std
Steps:         Workspace name "Ünïcödé Team".
Expected:      "unicode-team".
Actual:        Placeholder and stored slug "u-ni-co-de-team". NFKD leaves combining marks, which are then replaced by "-".
Reproduced:    1 of 1
Evidence:      29-ws-create-edge.mjs output
Likely cause:  apps/web/src/admin/common.tsx slugify: strip \p{M} after normalize("NFKD").
Confidence:    high
```

### A03-14: A member whose workspace is deleted is not told, and their open tab keeps showing "Live" and the workspace's projects until they reload.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Workspace deletion, realtime
Build:         f4ac7355, std
Steps:         Ivan has his workspace open; the instance admin deletes it.
Expected:      The same treatment as removal from a workspace. A removed member's open tab (tested with Zed) switches within seconds to "Access changed … Cached data was cleared. Reload".
Actual:        Without a reload, Ivan's tab still shows the project list and "Live". After a reload he lands on "You haven't joined a workspace". No message says it was deleted.
Reproduced:    1 of 1
Evidence:      evidence/A03/17-ivan-open-tab-after-delete.png, 17-ivan-reload-after-delete.png, 36-zed-after-removal.png (the contrast)
Confidence:    medium
```

### A04-6: Choosing another project in the New issue dialog with the keyboard drops focus to the page body.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          New issue dialog › Project chip, keyboard only
Build:         f4ac7355, std
Steps:         1. Press C, type a title, Shift+Tab to the Project chip, Enter.
               2. Type "Demo", Enter.
Expected:      Focus returns to the Project chip, as it does after every other chip pick (Type, Priority, Milestone,
               Due date, Parent, and Escape from Assignees/Labels all return focus to their chip).
Actual:        document.activeElement is <body>. The next Tab lands on the first control in the dialog. Picking the
               same project keeps focus on the chip.
Reproduced:    3 of 3 project changes.
Evidence:      A04-project-chip-focus.txt
Server log:    n/a
Workaround:    Press Tab once.
Likely cause:  CreateIssue.tsx:71 `<IssueForm key={project.id} …>` remounts the form (and the chip) on project change.
Confidence:    high
```

### A04-7: Clearing an issue's title in the issue view leaves the field empty with no message; the old title silently stays on the server.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › Title
Build:         f4ac7355, std
Steps:         1. Open DEMO-5. Select the title and delete it. Press Enter, then click elsewhere.
Expected:      Either the field reverts to the stored title or a message says a title is required.
Actual:        The field stays blank; the heading still reads the old title; no alert; no request. The old title
               reappears only after navigating away and back or reloading.
Reproduced:    2 of 2.
Evidence:      A04-empty-title-blur.png, edge-empty-title.png
Server log:    nothing.
Workaround:    Retype the title or reload.
Confidence:    high
```

### A04-8: The command palette lists each project's default board as an identical "Board" command.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Command palette (Ctrl K)
Build:         f4ac7355, std
Steps:         1. Workspace with Starter and Demo project. Press Ctrl K.
Expected:      Commands that lead to different places can be told apart (e.g. "Board in Demo project").
Actual:        Two options read "Views Board" and "Views Board"; one opens Starter's board, the other Demo's.
Reproduced:    2 of 2.
Evidence:      palette.png
Server log:    n/a
Likely cause:  CommandPalette.tsx:47 uses v.name only.
Confidence:    high
```

### A05-8: Long unbroken text is clipped instead of wrapped: a long comment word, and a 250-character attachment name that runs out of the Attachments list under the properties column.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Activity › comments; Attachments list
Build:         f4ac7355, smallfiles
Steps:         Post a comment of 200,000 "L" characters (accepted; under 1 MB). Attach a file with a 254-character name.
Expected:      `overflow-wrap:anywhere` or a scroll, so the text can be read.
Actual:        The comment line is cut at the column edge. The file name link extends past the column. The page itself does not scroll sideways.
Reproduced:    2 of 2
Evidence:      evidence/A05/t6-copylink-open.png, t9-many.png
Server log:    nothing logged
Confidence:    high
```

### A05-9: An attachment refused for its name shows the generic "Check the issue fields." without naming the file or the reason.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Attachments › Attach files…
Build:         f4ac7355, smallfiles
Steps:         Attach a file whose name the server refuses (for example containing `/` or `\`). This is possible from the API or from a Linux or macOS file with a backslash in its name.
Expected:      A message like the size and empty-file ones ("big.bin is 1.0 MB; files can be at most 1 MB.", "empty.txt is empty.").
Actual:        "Check the issue fields." The 422 body has `fieldErrors:[{field:"name",code:"invalid_filename"}]`.
Reproduced:    2 of 2 (UI t9, API t10)
Evidence:      outputs/t9.out ("5 odd ../../etc/passwd : Check the issue fields."), t10.out
Server log:    PATCH/POST 422, nothing else
Confidence:    high
```

### A05-10: The editor and server store non-canonical marks: pasting `<span style="color:red">` stores `"marks":[]`, and Align left stores `textAlign:"left"` (the default).

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Rich-text canonical form
Build:         f4ac7355, smallfiles
Steps:         Paste `<p><span style="color:red">red</span></p>` into a description. Separately, apply Align left.
Expected:      ADR 0005: "attrs that are null or equal to the schema default omitted… the server must store canonical form".
Actual:        Stored `{"marks":[],"text":"red after","type":"text"}` and `{"attrs":{"textAlign":"left"},…}`. Harmless for display, but canonical comparison between clients can see a change where there is none.
Reproduced:    2 of 2
Evidence:      outputs/t13.out (htmlColorName, htmlColorRgb), t2.out
Server log:    nothing logged
Confidence:    medium
```

### A06-7: Saved views still use the pre-ADR 0091 header

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Saved views › header
Build:         f4ac7355, std
Steps:         Open any saved view from the sidebar
Expected:      ADR 0091 §3: a saved view shows the same header with the view's name and no switcher
Actual:        Old breadcrumb 'Projects / Demo project', h1, Board|List · Calendar · Timeline tabs, Export CSV, then the view name
Reproduced:    2 of 2
Evidence:      evidence/A06/saved-list-view.png
               evidence/A06/duplicate-board-empty.png
Server log:    n/a
Confidence:    high
```

### A06-9: Save as view offers 'Everyone in the project' to a contributor, who is then refused with a generic permission error

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Saved views › Save as view
Build:         f4ac7355, std
Steps:         Invite a member, grant contributor on private DEMO
               As member: View options › Save as view… › Visible to Everyone in the project › Save view
Expected:      Only offer scopes the user can create, or explain (server: only project administrators create project-scoped views)
Actual:        403 forbidden; dialog shows 'You don't have permission to do that.' with no hint; Only me works
Reproduced:    2 of 2
Evidence:      evidence/A06/member-share-board.png
               evidence/A06/member-share-issues.png
               evidence/A06/member-share-trace.zip
Server log:    403 POST /views
Workaround:    Choose Only me
Likely cause:  Save as view dialog does not check project capabilities
Confidence:    high
```

### A07-6: The incompatible-change preview gives counts only ("doesn’t fit 1 stored issue values") and does not say which issues will lose their value

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Types and fields › Edit field (change preview)
Build:         f4ac7355, std
Steps:         Edit field F Int (one issue holds 42), set Maximum 40, Review and save.
Expected:      ADR 0015: "The preview lists incompatible issue IDs and binding defaults". The API returns issueIds; the dialog could name the issue keys before "Clear values and apply".
Actual:        "This change doesn’t fit 1 stored issue values and 0 defaults. Applying it clears those values." No issue list; "1 … values" plural. Applying cleared START-11's value as stated.
Reproduced:    1 of 1
Evidence:      evidence/A07/ui-field-preview-int.png
Server log:    nothing logged
Workaround:    Call POST /fields/{id}/preview to see the issue IDs.
Likely cause:  apps/web/src/admin/Config.tsx:136
Confidence:    high
```

### A07-8: POST /workflows/{id}/publish without Idempotency-Key answers a bare 400 bad_request "Malformed request." that does not name the missing header

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          API › workflow publish without Idempotency-Key
Build:         f4ac7355, std
Steps:         POST /workspaces/{w}/workflows/{id}/publish with a valid If-Match and body but no Idempotency-Key.
Expected:      A problem that names the missing header, as the If-Match cases do (428 "Send the current ETag in If-Match.").
Actual:        400 {"code":"bad_request","title":"Malformed request."}
Reproduced:    1 of 1
Server log:    request 01a27606-6441-7e2c-879c-696af71ea83c status 400
Workaround:    Send the header.
Confidence:    medium
```

### A08-6: Milestone names are unique only case-sensitively: 'release 1.0' can sit next to 'Release 1.0', and the issue picker offers both.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Milestones › create
Build:         f4ac7355, std (seeded via /seed, 36 issues)
Steps:         In a project with milestone 'Release 1.0', create a milestone named 'release 1.0'.
               Open an issue › Milestone picker.
Expected:      ADR 0042: name unique per project. Case-insensitive uniqueness would match labels/types (CSV import matches names case-insensitively).
Actual:        Created without complaint (UI and API: 'Alpha' then 'ALPHA' both 201; a second 'Alpha' is 409 milestone_name_taken). Picker lists 'Release 1.0' and 'release 1.0'.
Reproduced:    2 of 2
Evidence:      evidence/A08/ms-tab.png
Server log:    nothing logged
Workaround:    Rename or delete the duplicate.
Likely cause:  Unique index on name without lower().
Confidence:    high
```

### A08-7: In the CSV import preview, a long title without spaces stretches the table far past the page, pushing the Notes column off screen.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          CSV import › preview table
Build:         f4ac7355, std (seeded via /seed, 36 issues)
Steps:         Import CSV with a row whose title is 501 'x' characters.
               Preview.
Expected:      Long cell text wraps or is truncated within the content column.
Actual:        Page becomes ~3,800 px wide at a 1440 px viewport; the error notes for every row are squeezed into a narrow column at the far right.
Reproduced:    1 of 1
Evidence:      evidence/A08/csv-ui-bad-preview.png
Server log:    nothing logged
Workaround:    Scroll right.
Likely cause:  No overflow-wrap on table cells.
Confidence:    high
```

### A08-8: Export CSV always downloads as 'view.csv', whatever the view is called.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Views › Export CSV
Build:         f4ac7355, std (seeded via /seed, 36 issues)
Steps:         Open any saved view › Export CSV.
Expected:      A file name that says which view it is (e.g. the view name and date).
Actual:        Content-Disposition: attachment; filename="view.csv" for every view; several exports overwrite or become view (1).csv.
Reproduced:    2 of 2
Evidence:      evidence/A08/csv/export-demo.headers
Server log:    nothing logged
Workaround:    Rename after download.
Likely cause:  Fixed filename in the export handler.
Confidence:    high
```

### A08-9: Dashboard issue-list and upcoming-dates widgets print the key and title with no space ('DEMO-1Q1 onboarding revamp').

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Dashboards › view_list and calendar widgets
Build:         f4ac7355, std (seeded via /seed, 36 issues)
Steps:         Create a dashboard with an Issue list widget of a view; open it.
Expected:      Key and title visibly separated, as in lists.
Actual:        Key and title run together, e.g. 'DEMO-3Faster boards', 'DEMO-6=cmd|…'.
Reproduced:    2 of 2
Evidence:      evidence/A08/dash.png
Server log:    nothing logged
Workaround:    none needed
Likely cause:  Missing gap/space between <code> and title in Dashboards.tsx.
Confidence:    high
```

### A08-10: A released milestone shows its release date as 12/14/2026 while every other milestone date on the page is 2026-12-28 style.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Milestones › list
Build:         f4ac7355, std (seeded via /seed, 36 issues)
Steps:         Release a milestone; look at Settings › project › Milestones or the project Milestones page.
Expected:      One date format on the page.
Actual:        'Released 12/14/2026' next to 'Due 2026-12-28'.
Reproduced:    2 of 2
Evidence:      evidence/A08/ms-tab.png
Server log:    nothing logged
Workaround:    none
Likely cause:  released_at is a timestamp formatted with toLocaleDateString; target dates printed raw.
Confidence:    high
```

### A09-3: After Mark read or Mark all read in one tab, the inbox badge and list in the user's other tabs keep the old unread count until that window gets focus again.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Notifications › same user in several tabs
Build:         f4ac7355, std
Steps:         Member opens two tabs on the inbox in one context.
               Owner assigns the member to a new issue; both badges show 1.
               Tab 1: Mark all read.
Expected:      Read state follows the user across tabs (docs/08 read/unread). Not promised by ADR 0037, which only sends notification.created live.
Actual:        Tab 1 badge empty; tab 2 still showed the old count after 25 s. It refreshes only on focus or visibility (React Query refetchOnWindowFocus). Windows side by side or other devices stay stale.
Reproduced:    2 of 2
Evidence:      $RUN/evidence/A09/t7b-tab2-stale-badge.png
               $RUN/evidence/A09/t7-tab2-after-25s.png
               $RUN/evidence/A09/t7-tabs.mjs
Server log:    nothing logged
Workaround:    Focus or reload the other window.
Likely cause:  No outbox event for read changes; only notification.created (apps/server/internal/tenancy/notifications.go:158).
Confidence:    high
```

### A11-4: Linking a Git reference with neither or both of pullRequest/commit returns the Git connection settings error text

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Git › issue links (API)
Build:         f4ac7355, fakegit
Steps:         POST .../issues/{issue}/git-links with only repositoryId, or with both pullRequest and commit.
Expected:      422 naming the link fields.
Actual:        422 validation_failed "Check the connection settings: a name, https API URL, and either a token or (GitHub only) an app id, installation id, and RSA private key."
Reproduced:    2 of 2
Evidence:      evidence/A11/git-link-validation-message.txt
Server log:    nothing logged
Workaround:    none needed
Likely cause:  apps/server/internal/httpserver/git.go:32-33 maps every tenancy.ErrGitInvalid to the connection message.
Confidence:    high
```

### A11-5: The Create branch name field's pattern attribute is an invalid regular expression, so the browser logs an error and skips the check

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Issue › Git › Create branch
Build:         f4ac7355, fakegit
Steps:         Open an issue with a mapped repository and branch creation allowed; choose Create branch.
Expected:      No console error; browser-side pattern check.
Actual:        Console: Pattern attribute value [A-Za-z0-9._/\-]+ is not a valid regular expression (v flag, unescaped /). The server still validates (422 git_branch_invalid).
Reproduced:    2 of 2
Evidence:      evidence/A11/mcp/gitai2.log
Server log:    nothing logged
Workaround:    none needed
Likely cause:  apps/web/src/GitLinks.tsx:149
Confidence:    high
```

### A11-6: MCP tool calls with a malformed UUID return the raw Go parser message

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          MCP › error shapes
Build:         f4ac7355, fakegit
Steps:         tools/call create_issue with projectId "not-uuid"; search_issues with projectId "bad".
Expected:      ADR 0047: format uuid and safe problem text.
Actual:        isError text "invalid UUID length: 8" / "invalid UUID length: 3".
Reproduced:    2 of 2
Evidence:      evidence/A11/mcp/bad-uuid.txt
Server log:    nothing logged
Workaround:    none needed
Confidence:    high
```

### A11-7: MCP SSE responses send Cache-Control "no-cache, no-transform" where ADR 0047 says no-store

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          MCP › headers
Build:         f4ac7355, fakegit
Steps:         POST initialize or tools/call; read the headers.
Expected:      ADR 0047: Cache-Control: no-store.
Actual:        200 text/event-stream responses carry no-cache, no-transform; error responses carry no-store.
Reproduced:    2 of 2
Evidence:      evidence/A11/mcp/stream-rw2.txt
Server log:    n/a
Workaround:    none needed
Likely cause:  Set by the MCP SDK's streamable handler.
Confidence:    high
```

### A12-6: CLI and message wording: `admin backup … --help` logs an ERROR and exits 1; restore help lists create-only flags; "an Schoty server"; "1 members matched".

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          CLI admin backup; restore; import result
Build:         f4ac7355, std
Steps:         1. schoty admin backup restore --help.  2. Restore while the app runs.  3. Import an archive with one member.
Expected:      Help on stdout with exit 0; the flag list fits the subcommand; correct grammar.
Actual:        1. Usage, then {"level":"ERROR","msg":"exit","cmd":"admin backup","err":"flag: help requested"}, exit 1; `schoty admin backup --help` prints the usage only inside an ERROR log line. Restore help lists -no-encrypt and -output.
               2. "an Schoty server is connected to the target database (11 sessions as schoty_app or the backup worker); stop the server and the backup worker first".
               3. UI: "Imported Imported A12: 145 records, 1 members matched to existing accounts."
Reproduced:    2 of 2 (help), 1 of 1 (others)
Evidence:      evidence/A12/cli-help.txt, evidence/A12/import-result.png
Server log:    n/a
Confidence:    high
```

### A13-5: INSTALL rollback does not say how to restore onto a clean old installation on the same host while keeping the upgraded one (compose.yaml name: schoty binds one set of volumes).

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Docs › INSTALL › Upgrades/Restore
Build:         f4ac7355 docs
Steps:         Read INSTALL Upgrades rollback paragraph and Restore onto a clean installation as a one-host operator
Expected:      A same-host rollback recipe
Actual:        Needs a separate project name, port and secrets dir, not stated; also unstated that restore works onto an already-started never-set-up install
Reproduced:    n/a (docs)
Evidence:      docs/INSTALL.md lines 102, 119-127
Server log:    n/a
Workaround:    Separate COMPOSE_PROJECT_NAME and port (runbook)
Likely cause:  Docs only
Confidence:    medium
```

### A13-6: INSTALL Upgrades names commands in forms that do not run in Compose and does not cover nightly images.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Docs › INSTALL › Upgrades
Build:         f4ac7355 docs
Steps:         Follow Upgrades step 1 and 'Before step 2' word for word on a Compose install running nightly images
Expected:      Copy-pasteable commands
Actual:        Bare 'schoty admin backup create'/'admin backup verify'; no way given to select the new image for upgrade check (SCHOTY_IMAGE=<new> docker compose run ... works); only release tags and cosign covered, nightly images unsigned
Reproduced:    n/a (docs)
Evidence:      evidence/A13/upgrade-check.txt
               evidence/A13/backup-verify-old.txt
Server log:    n/a
Workaround:    Runbook in A13.md
Likely cause:  Docs only
Confidence:    high
```

### A14-4: The workspace "All issues" page sends 39-46 API requests, including one milestones request per project, and under that burst server TTFB rises to about 450 ms

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Workspace › All issues
Build:         f4ac7355, dev instance behind Traefik
Steps:         Load /?workspace=<id>&page=issues 5 times
Expected:      Under about a second with few requests
Actual:        Median 316 ms, worst 834 ms; in the slow runs the per-project /milestones requests had TTFB of 436-453 ms
Reproduced:    5 of 5 show the fan-out; 2 of 5 were slow
Evidence:      evidence/A14/timing.json
Server log:    not available (no access to dev server logs)
Workaround:    none needed
Likely cause:  Per-project lookups from the client; server time under a burst of concurrent requests (HTTP/2 to the proxy confirmed)
Confidence:    medium
```

### A14-5: HTML, JS and CSS are served uncompressed through the proxy: the main bundle is 1.1 MB on the first load

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Deployment › static assets
Build:         f4ac7355, dev instance behind Traefik
Steps:         curl -H 'Accept-Encoding: gzip, br' https://schoty-dev.latte.cx/assets/index-DZQG5CVm.js -D -
Expected:      gzip or br from the app or the proxy
Actual:        No Content-Encoding; Content-Length 1102103 (JS) and 124623 (CSS); assets are immutable-cached, so only the first load after each deploy pays
Reproduced:    2 of 2
Evidence:      evidence/A14/headers-raw.txt
Server log:    n/a
Workaround:    Add a Traefik compress middleware (shared-infrastructure change, not made)
Likely cause:  Neither the app nor the Traefik route compresses; INSTALL.md is silent
Confidence:    high
```

### A14-6: /seed Stop: the log ends "Stopped." then "Done.", offers "Open the demo project", and never says how many issues were made

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Seed UI › Stop
Build:         f4ac7355, dev instance behind Traefik
Steps:         /seed, Large, key STOPT, Create demo data, press Stop after 2.5 s
Expected:      A clear partial result
Actual:        The log ends 'Stopped.' then 'Done.'; the project has 81 issues, all in Backlog, and the page does not say so
Reproduced:    1 of 1
Evidence:      evidence/A14/seed-large-STOPT.json
               evidence/A14/seed-large-STOPT.png
               evidence/A14/seed-coherence.txt
Server log:    not available (no access to dev server logs)
Workaround:    none needed
Confidence:    high
```

### A15-8: The Git settings 'Connection type' radio buttons are drawn as large stretched circles, out of line with their labels

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Settings › Git › Add a connection
Build:         f4ac7355, std (seeded with /seed Medium: DEMO project, 36 issues)
Steps:         Open Settings › Git at 1280 or 375 px.
Expected:      Normal-size radios like the GitHub/GitLab pair above them.
Actual:        'Fine-grained access token' and 'GitHub App installation' radios are about 40 px circles, indented and misaligned, with labels wrapping to three lines at 1280 px.
Reproduced:    2 of 2 (1280, 375)
Evidence:      evidence/A15/github-radios-1280.png; evidence/A15/github-radios-375.png
Server log:    nothing logged
Workaround:    None needed; they work.
Likely cause:  apps/web/src/admin/GitHub.tsx:122-125: the .check-row radios sit inside the form's field layout and inherit input sizing (width/min-height) meant for text inputs.
Confidence:    medium
```

### A15-9: A few controls are below the 24 px minimum target, and smaller than 44 px on touch

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Epic page links; board card avatar button (touch targets)
Build:         f4ac7355, std (seeded with /seed Medium: DEMO project, 36 issues)
Steps:         Open Demo project › Epics › DEMO-1 at 375 px; run axe (WCAG 2.2 AA). Open the board at 375 px with touch emulation and measure the card's 'Add assignee' button.
Expected:      WCAG 2.5.8 (24 px) and docs/06 coarse-pointer targets (--target, 44 px).
Actual:        axe target-size (serious): .section-head > a 'Open DEMO-1' 91×20 px (also 'Show on the board' 118×20), light and dark. The board card's 'Add assignee' button is 16×16 px under a coarse pointer (axe passes it on spacing). All other routes and open menus: no axe violations in either theme.
Reproduced:    2 of 2 themes
Evidence:      evidence/A15/matrix.json; evidence/A15/shots/proj-epic-item_375_light.png; agents/A15/touch.mjs
Server log:    nothing logged
Workaround:    None needed.
Confidence:    high
```

### A15-11: The narrow-screen Menu does not close with Escape, and its label sits higher than the logo

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Shell › Menu button (<650 px)
Build:         f4ac7355, std (seeded with /seed Medium: DEMO project, 36 issues)
Steps:         At 375 px press Menu (Enter), then Escape.
Expected:      ADR 0024 only requires aria-expanded and closing after navigating; Escape closing the open navigation would match every other layer.
Actual:        After Escape aria-expanded stays true and the navigation stays open (focus moves on). The 'Menu' text is top-aligned while the logo beside it is centred.
Reproduced:    2 of 2 (light, dark)
Evidence:      evidence/A15/drawer-375-light.png; evidence/A15/shots/home_375_light.png
Server log:    nothing logged
Workaround:    Press Menu again.
Confidence:    high
```

### A17-4: Writing a normal developer comment (a sentence, then a code block) by keyboard posts several fragment comments: Enter sends, and a ``` fence after Shift+Enter is not recognised, so Enter sends the literal "```go".

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › comment box keyboard
Build:         f4ac7355, prodlike
Steps:         1. In "Add a comment" type a sentence, Enter (sent), then '''go, Enter, code lines.
               2. Or: sentence, Shift+Enter, '''go, Enter.
Expected:      docs/06: Enter sends, Shift+Enter breaks the line, Enter after a ''' fence starts a block. A fence on its own line should start a block wherever the line is.
Actual:        The fence only works at the start of the comment. With Shift+Enter it is a hard break in the same paragraph, the fence stays text, and Enter sends " can you review?\n'''go"; each further code line is sent as its own comment, and keystrokes typed while a send is in flight are dropped. Four junk comments had to be deleted; each still shows as "Someone · Deleted comment" (even to their author) and left a "commented on" notification in the owner's inbox. In the thread reply box, by contrast, Enter inserts a paragraph and does not send.
Reproduced:    2 of 2
Evidence:      evidence/A17/shots/s37-01-typing-code.png, evidence/A17/shots/s38-02-code-typed.png, evidence/A17/shots/s85-03-edited-comment.png (tombstones), evidence/A17/shots/s77-01-reply-sent.png
Server log:    nothing relevant
Workaround:    Start the comment with '''lang, or use Shift+Enter only for prose.
Confidence:    high
```

### A17-5: Edit comment opens with focus on the dialog's Close button: typing goes nowhere and Enter closes the dialog without saving.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › comment › Edit
Build:         f4ac7355, prodlike
Steps:         1. Hover your own comment › More actions › Edit.
               2. Press Ctrl+End, type, press Enter.
Expected:      Focus in the comment text (as Reply does: focus lands in "Reply to …").
Actual:        document.activeElement is BUTTON "Close"; typed text is lost, Enter closes the dialog; the comment is unchanged. Clicking into the field first works.
Reproduced:    2 of 2
Evidence:      evidence/A17/shots/s85-02-editing-comment.png, evidence/A17/shots/s85-03-edited-comment.png, evidence/A17/shots/s86-01-edited.png
Server log:    n/a
Workaround:    Click into the text before typing.
Confidence:    high
```

### A17-6: On an existing issue, Set parent… and Add relation… are bare text fields for a full issue key, with no search, while the New issue dialog has a searchable parent picker; the parent is also not shown in the properties panel.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › Set parent… / Add relation…
Build:         f4ac7355, prodlike
Steps:         1. Open SCHOTY-5 › … › Set parent… ; 2. Open SCHOTY-6 › … › Add relation…, type "5".
Expected:      The same searchable issue picker as New issue › Parent (which found SCHOTY-2 by typing).
Actual:        "Parent issue key" and "Issue key" text boxes. "5" gives "No issue 5 that you can read." (lower-case schoty-5 works). The row menu calls the same action "Change or clear parent…". There is no bulk set-parent, so linking 26 imported issues to 4 epics meant 26 dialogs (I used the API after the first). Activity then says only "Edited the issue" (A17-16).
Reproduced:    2 of 2
Evidence:      evidence/A17/shots/s23-01-set-parent-dialog.png, evidence/A17/shots/s43-01-rel-number-only.png, evidence/A17/shots/s48-03-parent-search.png
Server log:    GET /issues/by-key/5 404
Workaround:    Type the full key; or Add sub-issue from the epic for new issues.
Confidence:    high
```

### A17-7: Epics do not follow their sub-issues: with 7 of 7 children done the epic stays in Backlog, so release notes list it under "Not included" until someone closes it by hand; a sub-issue added from an epic does not get the epic's milestone.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Epics › status and milestone
Build:         f4ac7355, prodlike
Steps:         1. Epic SCHOTY-1 (milestone v2.2.0) with 7 sub-issues; move all to Done.
               2. Milestones › v2.2.0 › Release notes.
               3. On epic SCHOTY-2 (milestone v2.2.1) use Add sub-issue.
Expected:      At least a hint on the epic or in the release dialog; the new sub-issue defaulting to the parent's milestone.
Actual:        Epic status stays Backlog (Epics page shows the progress but the status is untouched); release notes "## Not included: SCHOTY-1 v2.2 board polish, SCHOTY-3 Release 2.2.0 …". SCHOTY-52 created from SCHOTY-2 has no milestone and lands in Backlog.
Reproduced:    1 of 1
Evidence:      evidence/A17/shots/s53-01-epics-endweek.png, evidence/A17/shots/s54-01-release-notes.png, evidence/A17/shots/s72-03-subissue-created.png
Server log:    n/a
Workaround:    Close epics by hand before releasing.
Confidence:    medium
```

### A17-8: Closing a milestone is guesswork: the page has no list of or link to the milestone's issues, two buttons read "Release notes" and "Release…", the released count "22 of 23 done, 1 canceled" reads unfinished, and the generated notes cannot be edited and show a stray "-\>".

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Milestones page › Release, Release notes
Build:         f4ac7355, prodlike
Steps:         1. Milestones tab with v2.2.0 (22 done, 1 canceled). 2. Release notes. 3. Release… with name 2.2.0.
Expected:      A way to open the milestone's issues (Filter › Milestone works on Issues, but nothing links there); a counted total that excludes canceled; editable notes or at least an intro field at release time.
Actual:        Notes: "- SCHOTY-21 Upgrade test 2.1.0 -\> 2.2.0" (escaped > visible in the preview); no blank line before "## Story"/"## Task"; the canceled SCHOTY-13 appears nowhere. The only text Mason can add is the milestone description; "write release notes" means Download Markdown and edit outside.
Reproduced:    1 of 1 (two views of the notes, before and after release)
Evidence:      evidence/A17/shots/s53-02-milestones-endweek.png, evidence/A17/shots/s54-01-release-notes.png, evidence/A17/shots/s54-02-release-dialog.png, evidence/A17/shots/s56-02-released.png, evidence/A17/shots/s57-02-rn-after.png
Server log:    n/a
Workaround:    Download Markdown and edit.
Confidence:    high
```

### A17-9: CSV preview says only "Priority names an unknown priority" for 23 rows, without the value or the accepted names; docs/05 lists the default priorities as none/low/normal/high/urgent, but the product calls it Medium.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Import CSV › preview errors
Build:         f4ac7355, prodlike
Steps:         1. Import CSV with Priority column values Urgent/High/Normal/Low/None. 2. Preview.
Expected:      The note names the value and the valid choices ("'Normal' is not a priority: No priority, Urgent, High, Medium, Low"); docs/05 matches the product.
Actual:        "Has errors — Priority names an unknown priority" on every Normal row; I had to read openapi.yaml (enum none, urgent, high, medium, low) to find the right word. Statuses were forgiving ("Todo" matched "To do").
Reproduced:    1 of 1
Evidence:      evidence/A17/shots/s18-01-preview.png, evidence/A17/shots/s18-preview-full.png, evidence/A17/schoty-backlog.csv
Server log:    n/a
Workaround:    Use Medium.
Likely cause:  apps/web/src/csv.ts:63 message has no value; docs/05-workflows-views.md:4 says normal.
Confidence:    high
```

### A17-11: Typing when focus has just left an editor creates an issue by accident: "c" opens New issue, the rest of the sentence goes into the title, and Enter creates it.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Keyboard shortcuts
Build:         f4ac7355, prodlike
Steps:         1. On SCHOTY-5, open a thread reply, then click a different comment's "Reply to …" button (focus goes to body).
               2. Type "Did you check 1440 px too?" and press Enter.
Expected:      Single-letter shortcuts are fine, but a sentence typed into nothing should not end up as an issue.
Actual:        SCHOTY-53 "heck 1440 px too?" was created in Backlog (the "c" of "check" opened the dialog). I only noticed it in the database.
Reproduced:    1 of 1 (accidental; mechanism in apps/web/src/shortcuts.tsx:41)
Evidence:      evidence/A17/shots/s75-03-replied.png
Server log:    POST issues 201
Workaround:    Trash the issue.
Confidence:    medium
```

### A17-13: Searching "17" does not find SCHOTY-17, comment text is not searched, and typing an issue key in a comment neither links it nor adds "Referenced by".

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Search and issue references
Build:         f4ac7355, prodlike
Steps:         1. Top search: "17", "Ship it" (comment text), "errYearTooLarge" (code in a comment). 2. Comment "Same root cause as SCHOTY-23, see #21 too." on SCHOTY-54.
Expected:      Key number finds the issue; ADR 0060 lists Referenced by from comments (references exist as issueRef nodes).
Actual:        "17" finds only SCHOTY-43 ("Postgres 17"); comment text: "No matches you can access." (wording suggests a permission problem); the comment renders the key as plain text, issue_references stays empty, SCHOTY-23 shows no Referenced by. I found no editor action that inserts an issue reference.
Reproduced:    1 of 1 each
Evidence:      evidence/A17/shots/s58-03-search-17.png, evidence/A17/shots/s58-06-search-enter.png, evidence/A17/shots/s90-01-ref-comment.png, evidence/A17/shots/s91-01-ref-target.png
Server log:    n/a
Workaround:    Search the full key; paste issue links.
Confidence:    medium
```

### A17-14: Nothing is prefilled from the names: the workspace Address (slug) stays empty after typing "Latte Lab", the project Key stays empty after typing "Schoty", and the workspace ID needed for invitations is not shown in Settings › Workspace.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          First run › workspace and project forms
Build:         f4ac7355, prodlike
Steps:         1. After setup type a workspace name; 2. Settings › Projects › New project name.
Expected:      Slug and key suggested from the name (as Linear/Huly do); the workspace ID visible where an admin can copy it (see A03-2).
Actual:        Both fields empty; Settings › Workspace shows public-board and security settings only. The sidebar "New project" is a link to the full Settings page with 15 tabs.
Reproduced:    1 of 1
Evidence:      evidence/A17/shots/s03-01-name-typed.png, evidence/A17/shots/s05-01-filled.png, evidence/A17/shots/s05-02-created.png
Server log:    n/a
Workaround:    Type them.
Confidence:    high
```

### A17-15: When two people edit a description at once, the loser is told to "Review the latest version" but cannot see it; the only choices are "Save my edits over theirs" (which silently deletes the other person's YAML block) or discard.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › description conflict
Build:         f4ac7355, prodlike
Steps:         1. Alex and Mason open SCHOTY-24. 2. Alex adds a '''yaml block; Mason appends a sentence. 3. Autosave.
Expected:      docs/06: "the usual 412 choice" — so by design, but the latest text should be viewable before choosing; the banner could name the person (presence already shows "Also viewing: Alex Rivera").
Actual:        Banner: "Someone else changed this issue. Your description edit is still here. Review the latest version, then save again or discard your edit." with Save my edits over theirs / Discard my edits; Alex's block is not shown.
Reproduced:    1 of 1
Evidence:      evidence/A17/shots/s64-01-alex-desc.png, evidence/A17/shots/s64-02-mason-desc.png
Server log:    PATCH issues 412
Workaround:    Copy your text, Discard, re-apply.
Confidence:    high
```

### A17-16: Setting a parent or milestone shows in Activity only as "Edited the issue" (repeated), so nobody can tell what changed.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › Activity
Build:         f4ac7355, prodlike
Steps:         1. Set parent and milestone on SCHOTY-5. 2. Read Activity.
Expected:      "Set parent to SCHOTY-1", "Milestone set to v2.2.0", like "Status set to In progress".
Actual:        "Edited the issue" ×3 under one header.
Reproduced:    3 of 3 issues looked at
Evidence:      evidence/A17/shots/s24-02-after-enter.png, evidence/A17/shots/s41-02-attached.png
Server log:    n/a
Workaround:    none
Confidence:    high
```

### A17-17: An issue created with New issue on the Board lands in Backlog and vanishes from the board the person is looking at; the dialog has no status choice.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Board › New issue
Build:         f4ac7355, prodlike
Steps:         1. Board › New issue › create SCHOTY-51.
Expected:      Either a status field or a toast with a link ("Created SCHOTY-51 in Backlog").
Actual:        Dialog closes, issue opens in the full view, closing it returns to a board without the card. By design per docs/06 ("new issues start in the backlog") but surprising.
Reproduced:    1 of 1
Evidence:      evidence/A17/shots/s48-04-filled.png, evidence/A17/shots/s48-05-created.png
Server log:    n/a
Workaround:    … › Move to board from Issues › Backlog.
Confidence:    high
```

### A17-18: A long issue title is cut off at the edge of the main column ("…instead of what changec") instead of wrapping.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › title
Build:         f4ac7355, prodlike
Steps:         1. Open SCHOTY-52 "Activity says 'Edited the issue' instead of what changed" at 1280 px.
Expected:      The 20px title wraps.
Actual:        Clipped mid-letter.
Reproduced:    1 of 1
Evidence:      evidence/A17/shots/s84-02-at-M.png
Server log:    n/a
Workaround:    none
Confidence:    medium
```

### A17-20: A screenshot attached to an issue shows only as a file name (no thumbnail), and the comment box has no attach button, so "here is a screenshot" cannot go in a comment.

```
Severity:      Polish
Reported as:   Polish
Verdict:       Not re-tested by the orchestrator
Area:          Attachments
Build:         f4ac7355, prodlike
Steps:         1. SCHOTY-5 › … › Attach files…, choose a PNG. 2. Look at the comment box insert row.
Expected:      An image preview in Attachments; an attach action in comments, as in the description editor.
Actual:        "board-1280.png · 56.6 KB · 12/14/2026 Delete"; comment box offers Table, Mention, Emoji, More inserts only.
Reproduced:    1 of 1
Evidence:      evidence/A17/shots/s41-01-attach-dialog.png, evidence/A17/shots/s41-02-attached.png
Server log:    n/a
Workaround:    Attach to the issue and mention it in the comment.
Confidence:    high
```

### A02-6: An instance administrator can reset their own second factor with only their password, then enroll a new one that counts as signed in with a second factor.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Instance administration › People › Reset two-factor (own account)
Build:         f4ac7355, std
Steps:         Admin with a passkey signs in with the password: Require two-step verification refused (422), Add passkey refused (403)
               /admin › People › Admin Person › Reset two-factor
               Account › Add passkey in the same session
               Require two-step verification
Expected:      Unclear: ADR 0066 says a lost passkey is removed by an operator in the database, and R-1 aims to stop a password alone from replacing factors.
Actual:        Self reset succeeds. The new passkey marks the session as second factor, and the requirement saves. This is a useful recovery path, but a stolen admin password then passes every workspace's requirement as that admin. Admins can already reset others' factors and passwords.
Reproduced:    1 of 1
Evidence:      evidence/A02/pol-01-require-refused.png
               evidence/A02/pol-03-admin-self-reset.png
               evidence/A02/pol-04-required.png
               evidence/A02/admin-self-reset.txt
Server log:    nothing logged (audit admin.user_two_factor_reset)
Likely cause:  internal/identity/admin_users.go AdminResetTwoFactor/adminPerson have no target == caller check
Confidence:    high
```

### A02-7: Recovery codes cannot be counted or regenerated, and passkeys cannot be renamed.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Account › Two-step verification / Passkeys
Build:         f4ac7355, std
Steps:         Use some recovery codes and open Account
               Look for a passkey rename
Expected:      The plan lists passkey rename; docs/03 names credential metadata. Codes-left count and regeneration are common.
Actual:        Only "Authenticator enabled". No API to count or regenerate codes (only disable and re-enable). Passkeys: list, add, DELETE only.
Reproduced:    n/a
Evidence:      evidence/A02/totp-13-reused-recovery.png
               evidence/A02/pk-06-two-keys.png
Server log:    n/a
Workaround:    Disable and re-enable; remove and re-add the passkey
Confidence:    high
```

### A03-13: An instance administrator cannot see who deleted a workspace, or when, before deciding to restore or purge it.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          /admin › Workspaces; audit
Build:         f4ac7355, std
Steps:         The owner deletes their workspace in Settings › Workspace › Delete workspace; the instance admin opens /admin.
Expected:      Enough context to decide between Restore and Delete permanently.
Actual:        The row shows "Name (slug, deleted)" only.
               workspace.deleted is written only to the deleted workspace's own log, which nobody can read while it is deleted, and which is erased on purge.
               The instance log gets only workspace.purged, with details {} and no name.
               The purge confirmation is a single click with no name to type.
               This follows ADR 0081/0082 as written, so it is a question, not a bug.
Evidence:      evidence/A03/12-admin-workspaces-deleted.png, 12-purge-confirm.png, audit-instance.json
```

### A04-10: Download as Markdown leaves out the milestone, parent and relations.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Issue view › "…" › Download as Markdown
Build:         f4ac7355, std
Steps:         DEMO-38 with milestone Release 1.1, a blocks relation; "…" › Download as Markdown.
Expected:      ADR 0038: "key, title, metadata, description, and comments"; which metadata is not specified.
Actual:        Project, Type, Status, Priority, Start, Due, Assignees, Labels and the description (checklist as - [ ]) are
               present; Milestone, Parent and relations are not.
Evidence:      DEMO-38.md
Confidence:    medium
```

### A04-11: An issue can both duplicate and be duplicated by the same issue.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Relations
Build:         f4ac7355, std
Steps:         On B: Add relation Duplicates C, then Add relation Duplicated by C (and Relates to C).
Expected:      Allowed by ADR 0016 / docs/02 ("unrelated links may cycle"; only blocker cycles are rejected); may surprise.
Actual:        All three edges are stored and shown (Related, Duplicates, Duplicated by all list C).
Evidence:      rel-props.png
Confidence:    high
```

### A05-11: https images are accepted in descriptions (server and editor) but the page's CSP (`img-src 'self' data:`) blocks them, so they always show as broken images.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Description editor › images
Build:         f4ac7355, smallfiles
Steps:         Paste `<img src="https://example.com/a.png">` into a description.
Expected:      ADR 0005 allows https images. ADR 0018 says the server never fetches external content. Either they render, or they are refused or dropped.
Actual:        Saved (200). The console shows "Loading the image 'https://example.com/a.png' violates the following Content Security Policy directive: img-src 'self' data:". Readers see a broken image.
Reproduced:    2 of 2
Evidence:      outputs/t13.out (htmlImgHttps), t13c output (httpsImg)
Server log:    nothing logged
Confidence:    high
```

### A05-12: Files attached through the description's Attach button are linked with an absolute URL that includes the instance host (`http://localhost:18205/api/v2/…/content`), and images are never previewed (the link downloads the file).

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Attachments › link in text
Build:         f4ac7355, smallfiles
Steps:         Description › Attach files › choose a PNG.
Expected:      Owner to decide. A `schoty-attachment:<uuid>` image (ADR 0005) or a relative link would survive a change of `SCHOTY_BASE_URL` or domain, and would let images preview inline (the server supports `?inline=true` for verified PNG/JPEG/GIF).
Actual:        `{"marks":[{"attrs":{"href":"http://localhost:18205/api/v2/workspaces/…/attachments/…/content"},"type":"link"}],"text":"inline.png"}`. If the domain changes (for example after a restore to a new host), old links point at the old host. No image preview anywhere in the issue view. docs/06 says files are "linked at the cursor", so this is as designed today.
Reproduced:    1 of 1
Evidence:      evidence/A05/t10-inline.png; outputs/t10.out
Server log:    nothing logged
Confidence:    medium
```

### A05-13: Pasting plain Markdown into the description or a comment is not converted (headings, lists, fences and links stay as literal text), while typing the same Markdown converts.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Editor › paste
Build:         f4ac7355, smallfiles
Steps:         Paste plain text "# MD heading\n\n- md item\n\n'''go\nfunc main() {}\n'''".
Expected:      Owner to decide. ADR 0005 leaves Markdown import to P2-5. A Huly or GitHub user may expect conversion.
Actual:        Stored as paragraphs with literal "# MD heading", "- md item", and so on. Bare URLs are auto-linked.
Reproduced:    1 of 1
Evidence:      outputs/t13.out (mdFull, mdJsLink)
Server log:    nothing logged
Confidence:    high
```

### A07-1: With open transitions on (the default), every approval, validator and condition on a defined transition can be bypassed by a direct move, either straight to the target via a status with no defined edge or in two hops via any other status

```
Severity:      Question
Reported as:   Major
Verdict:       Intended
Review note:   Reproduced 7 of 7 by C01, but it is what ADR 0093 section 2 specifies. Kept as a decision for the owner; it contradicts AGENTS.md line 19 and ADR 0055 line 8.
Area:          Workflows › Open transitions (ADR 0093) vs. approvals, validators, conditions
Build:         f4ac7355, std
Steps:         Settings › Workflows: create workflow "Gated" (starter definition). Leave "Open transitions" ticked (the default).
               Give transition Start (To do→In progress) validator approvals count 1; Complete (In progress→Done) validator field-required Resolution; Cancel (In progress→Canceled) condition role manager. Publish v1, bind to project START, type Task.
               As the owner create a Task and move it to To do. POST /issues/{id}/transition {toStatus:"active"} → 422 transition_validation_failed, failedRules [approvals] (correct).
               POST {toStatus:"backlog"} → 200; then POST {toStatus:"active"} → 200. The issue is In progress with no approval.
               From In progress: {toStatus:"done"} → 422 field-required (correct); {toStatus:"todo"} → 200, then {toStatus:"done"} → 200. Done with Resolution empty.
               As contributor Cora: In progress → Canceled is 422 failedRules [role] (correct); In progress → To do → Canceled both 200.
               In the web UI as Cora, issue in To do: the Status picker lists Backlog, To do, In progress, Done, Canceled; one click on Done moves it straight to Done, skipping Start's approval and Complete's required field.
               GET /issues/{id}/transitions from To do returns directStatuses [backlog, done, canceled]: Done is directly reachable.
Expected:      AGENTS.md: "never bypass workflow validation". ADR 0055: rules are evaluated server-side and "no path may bypass them". ADR 0093 Consequences: "Defined transitions keep their rules, so approvals, validators and required fields still guard the transitions that have them", and the Settings checkbox says "Where a transition below joins two statuses, its rules still apply." An owner who adds an approval to Start reasonably expects nothing reaches In progress (or Done) without one.
Actual:        The rule only guards the single edge A→B. Any status with no defined edge to B is a free entry, so with open transitions on (the default for every new and every existing workflow) approvals, field-required validators and role conditions do not stop the issue reaching the guarded status. Same through bulk edit status changes (backlog→active updated in bulk while todo→active failed approvals).
Reproduced:    3 of 3 over the API (workflow Gated, project START; fresh workflow Gated2, project OPS; again for the evidence transcript), 1 of 1 in the UI (one click To do→Done)
Evidence:      evidence/A07/A07-1-api-transcript.txt
               evidence/A07/ui-status-picker-open.png
               evidence/A07/ui-status-picker-done.png
               evidence/A07/draft1.json
               evidence/A07/wf-gated-new.png
Server log:    Only the expected request lines: POST /transition 422 then 200, 200 (e.g. request_id 01a27612-fa5f-7440-a1b4-56426358b34b is the 422). No errors.
Workaround:    Untick "Open transitions" on every workflow that has rules (Settings › Workflows › <workflow>); then only defined transitions are offered and the rules hold (verified: To do→Backlog/Done/Canceled 422 transition_unavailable; To do→In progress 422 approvals until another person approves).
Likely cause:  By design of ADR 0093 §2 (a defined transition decides only for its own from/to pair; any target without a defined edge from the current status is a direct move). Options: treat a status that is the target of any rule-carrying transition as reachable only through those transitions, or refuse to publish or save a workflow with rules while open transitions is on, or at least warn beside the checkbox.
Confidence:    high
Also:          A10-3 (A10, reported Question): An automation with two chained "move to status" actions (review → todo → done) puts an issue in Done without the approval that the defined Review→Done transition requires. This is the same root cause as A07-1, reached through automation.
               evidence: evidence/A10/A10-3-hop-runs.json, A10-3-hop-activity.json
Also:          A13-1 (A13, reported Question): After the upgrade every workflow allows any status-to-any-status move, including custom workflows that previously restricted transitions.
               evidence: evidence/A13/open-transitions-after-upgrade.txt evidence/A13/transitions-history-after-upgrade.txt
```

### A07-2: There is no way to restrict the built-in workflow, and nothing in the UI says so; the only route is to build, publish and bind a custom workflow per project and per type, then untick Open transitions

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Workflows › Restricting transitions (built-in and custom)
Build:         f4ac7355, std
Steps:         Fresh instance, Settings › Workflows: the page shows only "New workflow name / Create workflow". It does not mention the built-in workflow or that it is always open.
               Settings › Projects › Starter: each type has "Workflow for <Type>" with "Built-in default" and the published workflows.
               To restrict moves for project P: create a workflow (it starts with Open transitions ticked), publish it, select it for each type of P (Bug, Epic, Story, Task, plus custom types) in Settings › Projects, then untick Open transitions on the workflow.
               Once a type is bound, its select no longer offers "Built-in default" (only "<Gated> (version n)"), so the type cannot go back to the built-in workflow from the UI.
Expected:      ADR 0093 §1: "The built-in workflow of a type with no bound workflow always has open transitions; to restrict moves, bind a workflow and turn the setting off." This is the designed behaviour.
Actual:        (a) Custom workflow: owner or admin unticks "Open transitions: issues can move from any status to any other status. Where a transition below joins two statuses, its rules still apply." on Settings › Workflows › <workflow>. Saves at once (PUT …/settings, revision bumped), applies to every bound project and type, and the status picker then shows only defined transitions. Members get 403. (b) Built-in: no switch exists. The owner must do the steps above for every project and every type (4 built-in types each). New workflows, including ones created with approval rules, default to open. Nothing in Settings › Workflows or Settings › Projects explains this.
Reproduced:    2 of 2 (UI and API)
Evidence:      evidence/A07/wf-empty.png
               evidence/A07/ui-project-types.png
               evidence/A07/ui-wf-open-off.png
               evidence/A07/ui-closed-picker.png
Server log:    nothing logged
Workaround:    As described in Actual.
Likely cause:  ADR 0093 decision.
Confidence:    high
```

### A07-7: Issues waiting for a workflow approval are not listed anywhere for approvers; the Approvals page says "Nothing waits for your approval."

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Approvals (ADR 0055) › Approvals page
Build:         f4ac7355, std
Steps:         Issue START-13 in To do; its Start transition needs 1 approval from another person.
               Sign in as Dan (contributor), open Approvals in the rail.
Expected:      ADR 0055 defines issue approvals but no list of pending ones; the Approvals page belongs to agent runs. Works as designed.
Actual:        "Pending approvals: Nothing waits for your approval." An approver only finds such issues by being told. Approve and Withdraw approval from the issue's … menu work, and the approval was cleared on the status change.
Reproduced:    1 of 1
Evidence:      evidence/A07/ui-approvals-page.png
               evidence/A07/ui-approve-dan.png
Server log:    nothing logged
Workaround:    Mention the approver in a comment.
Confidence:    high
```

### A08-1: CSV import cannot set an issue's parent (epic) or milestone, so epics and sub-issues imported by CSV arrive unlinked.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          CSV import › mapping fields
Build:         f4ac7355, std (seeded via /seed, 36 issues)
Steps:         Open a project › … › Import CSV.
               Choose a CSV with columns Title, Type (Epic/Task), Parent (an epic's title or old key) and Milestone.
               Look at the 'Imported as' choices for each column.
Expected:      Owner's day-one plan is to import ~50 issues including epics and their sub-issues. docs/20 V7-4 and ADR 0058 list the importable fields as title, description, type, status, priority, labels, assignees, startDate, dueDate, externalKey only, so this is by design.
Actual:        No 'Parent' or 'Milestone' field exists in the mapping (apps/web/src/csv.ts fieldLabel; contract CsvImportField enum). Epic rows import as epics (Type=Epic works) but every sub-issue must be re-parented by hand afterwards, and milestones assigned by hand (bulk edit can set milestone; parent must be set issue by issue). The export does write 'parent' and 'milestones' columns, which the importer cannot read.
Reproduced:    2 of 2 (API mapping and UI mapping list)
Evidence:      evidence/A08/csv-ui-preview.png
               evidence/A08/out-rt-imp.json
Server log:    nothing logged
Workaround:    Import, then set Parent per issue in the issue view (or via PATCH parentId with the API) and milestones by bulk edit. Keep the import result page (it lists old key → new key) to do the mapping.
Likely cause:  Deliberate scope of ADR 0058.
Confidence:    high
```

### A08-3: Export then import loses descriptions, parents and milestones (export has no description column; import cannot read parent or milestones).

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          CSV export › import round-trip
Build:         f4ac7355, std (seeded via /seed, 36 issues)
Steps:         Export the seeded DEMO project view as CSV (36 issues).
               Import it into an empty project with the guessed mapping, assignees unmapped, key → External key.
               Export the new project and compare column by column.
Expected:      Plan: export then import should round-trip. The column lists in ADR 0058 make the losses below deliberate, so reported as a Question.
Actual:        Title (including the formula guard apostrophe, as ADR 0058 says), type, status, priority, labels, start and due dates survive for all 36 rows. Lost: parent on 17 rows, milestone on 14 rows, assignee on 1 row (A08-2), every description (the export has no description column), and the original key (kept only in the one-time import result, not on the issue).
Reproduced:    1 of 1 full round trip; column lists confirmed in docs/20 and ADR 0058
Evidence:      evidence/A08/csv/export-demo.csv
               evidence/A08/csv/export-rt.csv
               agents/A08/cmp.mjs
Server log:    nothing logged
Workaround:    Use the organization export/import (ADR 0031/0038) for a full move between Schoty instances; CSV is only for bringing data in from elsewhere.
Likely cause:  Deliberate scope.
Confidence:    high
```

### A08-4: Importing the same CSV file a second time silently creates every issue again; nothing warns that the rows (same External key) were already imported.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          CSV import › re-import
Build:         f4ac7355, std (seeded via /seed, 36 issues)
Steps:         Import a 50-row file into a project.
               Choose the same file again (or reload the page and choose it) and Preview, Import.
Expected:      ADR 0058: idempotency is per Idempotency-Key only, and the web makes a new key whenever the file is chosen again, so this is by design. The owner may expect a duplicate warning on day one.
Actual:        Second import created IMP-58…IMP-107 as exact copies of IMP-1…IMP-50 (API with a new key, and in the UI with a two-row file). The preview shows 'Ready' for every row. A repeat with the same key correctly returns the stored result and a different file with the same key is 409 idempotency_conflict. Double-clicking Import sends only one request (good). External keys are not stored on issues, so they cannot be used to find the duplicates later.
Reproduced:    2 of 2 (API, UI)
Evidence:      evidence/A08/csv-ui-trace.zip
               evidence/A08/out-imp-good.json
Server log:    nothing logged
Workaround:    Trash the duplicates by bulk select; import into a scratch project first.
Likely cause:  Deliberate (ADR 0058 Idempotency).
Confidence:    high
```

### A08-11: The web app has no list of a recurring rule's occurrences (created or skipped); only the API offers it.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Recurring issues › occurrences
Build:         f4ac7355, std (seeded via /seed, 36 issues)
Steps:         Create a daily rule firing in two minutes; wait for it to create an issue.
               Look at Settings › project › Recurring issues.
Expected:      Plan item 'occurrences list'. ADR 0035 defines GET …/occurrences; the web shows only 'Last: <date>' and a skipped count.
Actual:        Rule shows 'Next: …, Last: 2026-12-14'; nothing links to the created issue DEMO-41 or lists skipped dates. API returned the occurrence {date 2026-12-14, state created, issueId}.
Reproduced:    1 of 1
Evidence:      evidence/A08/rec-badtz.png
Server log:    nothing logged
Workaround:    Search for the template title, or call the occurrences API.
Likely cause:  Not built in apps/web/src/admin/Recurrences.tsx.
Confidence:    high
```

### A09-4: Typing '@Mik' in the comment box opens no person picker. It is sent as plain text, so nobody is mentioned or notified. Only the @ toolbar button creates a mention.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Notifications › mentions (editor)
Build:         f4ac7355, std
Steps:         Owner opens an issue and clicks Add a comment.
               Type 'Ping @Mik', wait, send.
               Repeat using the @ (Mention) toolbar button and pick Mike Member.
Expected:      Owner's call: typing @ opens a picker in most trackers, Huly included. No doc requires it (Editor.tsx uses a button picker).
Actual:        Step 2 stores plain text and creates no notification. Step 3 creates a mention, and the member gets 'mentioned you' live.
Reproduced:    2 of 2
Evidence:      $RUN/evidence/A09/t10-mention-picker.png
               $RUN/evidence/A09/t10-member-inbox.png
               $RUN/evidence/A09/t10-ui.mjs
Server log:    nothing logged
Workaround:    Use the @ toolbar button.
Confidence:    high
```

### A10-6: PUT on a publication that omits `active` reactivates a revoked public board, because `active` defaults to true.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Public boards › API
Build:         f4ac7355, public
Steps:         1. Revoke a publication (PUT with active:false). The public URL answers 404.
               2. Rename it with PUT and a body without `active` (name, layout, fields, issueIds, slug).
Expected:      This is per contract ("Replaces every value"; `active` default true; reactivation needs recent authentication). A script that only renames may not expect the link to go live again.
Actual:        200, active:true, and the old URL answers 200 again. The web client always sends `active` and has no rename, so this affects API users only.
Reproduced:    1 of 1
Evidence:      the command output is in this report
Confidence:    high
```

### A11-8: tools/list shows every tool whatever the token's scopes or a run token's grants

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          MCP › tools/list
Build:         f4ac7355, fakegit
Steps:         initialize with an issues:read+mcp token or a run token granted get_issue and add_comment; tools/list.
Expected:      Unclear; calls outside scope are refused (they are).
Actual:        All 12 tools listed every time; a client model plans with tools it cannot call.
Reproduced:    3 of 3
Evidence:      evidence/A11/mcp/tools-list.txt
Server log:    n/a
Confidence:    high
```

### A11-9: transition_issue refusals do not say an approval is missing, and they list the statuses an agent can hop through

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          MCP › transition_issue
Build:         f4ac7355, fakegit
Steps:         Workflow with todo->active "Start" requiring 1 approval; MCP transition_issue todo->active.
Expected:      Refused with an actionable reason.
Actual:        "The workflow has no available transition from todo to active; available: backlog, done, canceled. (transition_unavailable, 409)"; backlog then active succeeds (A07-1, not re-reported); MCP and agent identity behave like REST. Viewer sees "available: ."
Reproduced:    2 of 2
Server log:    n/a
Confidence:    high
```

### A12-7: A new installation takes a backup within a minute of first start, so a restore target started with plain `up` keeps an archive of an empty instance after the restore.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Backups › schedule; Restore
Build:         f4ac7355, never-set-up target
Steps:         1. Create a fresh stack (docker compose up -d --wait, as the main install section says) on a host whose clock is past 02:00 UTC.
               2. Stop app and backup, restore an archive, start again, run admin backup list.
Expected:      Unclear. ADR 0030 says the tick runs "the latest daily slot at or before now", so this is designed, but INSTALL does not mention it.
Actual:        The backup worker published schoty-backup-<ts>.tar.gz (6.8 KB, 0 attachments) within a second of first start, on 12 and on both creations of 22. After the restore it is the only archive in 22's target, and `list` shows it as the newest backup, until the next backup that day prunes it. Restoring by following INSTALL exactly (db only, step 2) avoids it.
Reproduced:    3 of 3
Evidence:      evidence/A12/restore-target-archives.txt
Server log:    backup-1 "backup published","archive":"schoty-backup-20261214T193412Z.tar.gz","bytes":6844,...,"attachments":0
Workaround:    Take a backup right after verifying the restore.
Confidence:    high
```

### A13-2: Any second backup on the same day deletes the pre-upgrade archive from the backup volume, so a post-upgrade Back up now removes the only local rollback archive.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Backups › retention vs upgrade rollback
Build:         nightly-e0593e9 and f4ac7355, prodlike
Steps:         Back up now, then admin backup create seconds later: first archive pruned
               Upgrade
               Back up now on upgraded instance: pre-upgrade schema-63 archive pruned
Expected:      ADR 0029 retention keeps the newest archive per day (by design); INSTALL rollback relies on the pre-upgrade backup without warning
Actual:        log 'backup pruned' schoty-backup-20261214T191004Z.tar.gz; admin backup list shows only the schema-66 archive; run history still lists pruned archives
Reproduced:    2 of 2
Evidence:      evidence/A13/backup-create.txt
               evidence/A13/backup-list-after-postupgrade-backup.txt
               evidence/A13/backup-runs-vs-archives-13.txt
Server log:    backup-1 {"level":"INFO","msg":"backup pruned","archive":"schoty-backup-20261214T191004Z.tar.gz"}
Workaround:    Copy the archive and master_key off host before upgrading; no further backup that day
Likely cause:  Per-day retention; suggest never pruning archives of an older schema_version or anything younger than 24 h
Confidence:    high
```

### A13-8: Production may be taking no backups: no backup container and the owner role on the app means either backups never run (runner=worker) or the app runs them with superuser credentials (runner=serve).

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Production configuration (ADR 0069)
Build:         nightly-e0593e9 reproduced locally; production not inspected
Steps:         Shape B: app with SCHOTY_DB_OWNER_USER + SCHOTY_BACKUP_RUNNER=worker, no backup service; queue backup
               Shape A: same with SCHOTY_BACKUP_RUNNER=serve and backup volume mounted; queue backup
Expected:      ADR 0069 Compose layout with a backup service
Actual:        Shape B: 409, nothing ever runs, WARN 'this server holds the owner role ... although a backup worker runs backups'. Shape A: app migrates on start and the queued backup succeeds within a minute.
Reproduced:    1 of 1 each
Evidence:      evidence/A13/prodshape-worker.log
               evidence/A13/prodshape-serve.log
Server log:    WARN line quoted
Workaround:    Runbook step 0; adopt the repository compose.yaml backup service at this upgrade
Confidence:    medium
```

### A14-7: Traefik's header middleware overrides some of the app's own security headers (Referrer-Policy weakened, X-Frame-Options added); the WebSocket upgrade response gets the app's headers only

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Deployment › security headers (proxy config)
Build:         f4ac7355, dev instance behind Traefik
Steps:         Compare the response headers with server.go baseHeaders/serveWeb
Expected:      The app sends Referrer-Policy no-referrer on HTML, HSTS max-age=31536000, nosniff, and CSP frame-ancestors 'none'
Actual:        Every HTTPS response has Referrer-Policy strict-origin-when-cross-origin (replacing no-referrer), X-Frame-Options SAMEORIGIN and HSTS with includeSubDomains (allowed by INSTALL.md). The WebSocket 101 response carries the app's headers only.
Reproduced:    consistent
Evidence:      evidence/A14/headers-raw.txt
               evidence/A14/cookies.txt
               evidence/A14/ws-soak.log
Server log:    n/a
Workaround:    n/a
Likely cause:  Traefik headers middleware on the router
Confidence:    high
```

### A15-10: Destructive confirmation dialogs open with the destructive button focused

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Move to trash… / Delete comment confirmations
Build:         f4ac7355, std (seeded with /seed Medium: DEMO project, 36 issues)
Steps:         Card '…' › Move to trash… (or a comment's … › Delete).
Expected:      Owner's choice; common practice focuses Cancel or the dialog so a stray Enter does not delete.
Actual:        Focus starts on 'Move to trash' / 'Delete comment'; pressing Enter right after opening performs the action. Trash is recoverable; comment delete may not be.
Reproduced:    2 of 2
Evidence:      evidence/A15/dialogs.log; evidence/A15/menu-dialog-focus.log
Server log:    n/a
Confidence:    high
```

### A16-1: An instance administrator who is not a member of a workspace can list its deleted projects and delete its live projects (or the whole workspace) without joining it, so the action never shows them in the member list.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Admin > workspace and project lifecycle
Build:         f4ac7355, std
Steps:         Fresh instance; Owner A (instance admin) owns A; Outsider creates workspace B with projects and a deleted project.
               As Owner A without joining: GET /api/v2/workspaces/{B}/issues -> 404.
               As Owner A: GET /api/v2/workspaces/{B}/deleted-projects -> 200 with names and keys.
               As Owner A after reauthenticate: DELETE /api/v2/workspaces/{B}/projects/{BPRJ} -> 204 (soft delete for everyone in B).
               DELETE /api/v2/workspaces/{B} by the same non-member admin -> 204 (first sweep run).
Expected:      Allowed by contract text (deleteProject, listDeletedProjects, undeleteProject and deleteWorkspace: owners/admins or an instance administrator). ADR 0081: admin status grants no content access by itself.
Actual:        Works as documented and is audited (project.deleted with admin as actor), but the admin never appears in the member list, unlike the join path (workspace.admin_joined).
Reproduced:    2 of 2
Evidence:      evidence/A16/hand/Q1-instance-admin-nonmember.json
               evidence/A16/matrix/matrix.json
               evidence/A16/hand/08-admin-join.json
Server log:    route /api/v2/workspaces/{workspace}/projects/{project} status 204 at 2026-12-14T19:14:49Z; nothing else
Workaround:    Join first with POST /admin/workspaces/{workspace}/join to leave a visible trail
Likely cause:  Intentional (ADR 0081, ADR 0082)
Confidence:    high
```

### A17-3: "Everyone in the workspace" gives members view-only access, so the collaborator I had assigned (by CSV import) could not move his own issues; the board only said "You don't have permission to do that."

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Project visibility › Everyone in the workspace
Build:         f4ac7355, prodlike
Steps:         1. Owner creates project SCHOTY with Visibility "Everyone in the workspace".
               2. Invite Alex as workspace Member; import issues assigned to alex@example.test.
               3. As Alex, drag SCHOTY-17 to In progress.
Expected:      ADR 0083 point 3: workspace visibility "gives members viewer access" — so this is by design. But nothing in the UI says so: the select reads "Everyone in the workspace", assignment of a viewer is allowed, and the 403 message does not say a project role is needed or who can grant it.
Actual:        POST /views/{view}/move-card 403; banner "You don't have permission to do that." The board still offered drag, Move… and Alt+arrows (A06-10). Fixed by Settings › Projects › Schoty › Grant access to Alex Rivera · Contributor; after the grant names and moves worked.
Reproduced:    1 of 1 (then fixed by grant)
Evidence:      evidence/A17/shots/s32-01-dragto.png, evidence/A17/shots/s34-01-granted.png, evidence/A17/server-logs/A17-3-move-card-403.log
Server log:    "route":"/api/v2/workspaces/{workspace}/views/{view}/move-card","status":403
Workaround:    Grant each collaborator Contributor on the project.
Likely cause:  Intentional (ADR 0083). Suggest labelling the option "Everyone in the workspace can view" and naming the needed role in the 403 text.
Confidence:    high
```

### A17-10: The person who imports a backlog becomes the creator of every issue, so "Participating" sends them every status change and comment on the whole project: 28 unread after a short week with one collaborator.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Inbox › notifications after a CSV import
Build:         f4ac7355, prodlike
Steps:         1. Owner imports 50 issues by CSV. 2. Collaborator works ~20 issues (status changes, comments). 3. Owner opens Inbox.
Expected:      Unclear; Participating is documented as "issues you created". The owner may not expect import to count as creating.
Actual:        Mason: 28 unread (20 status changes, 8 comments, 4 of them for comments since deleted). Alex got "changed the status" notifications for the import's own initial To do status. Each change is a separate row; nothing groups by issue.
Reproduced:    1 of 1
Evidence:      evidence/A17/shots/s44-01-mason-inbox.png, evidence/A17/shots/s66-01-mason-inbox-endweek.png, evidence/A17/shots/s29-01-alex-inbox.png
Server log:    n/a
Workaround:    Settings › Notifications: turn off Status changes, or Mute the project.
Confidence:    high
```

### A17-12: After releasing v2.2.0 the board's Done column holds all 22 released cards, and there is no way on the default board to hide released or old Done issues; it will grow with each release.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Board › after a release
Build:         f4ac7355, prodlike
Steps:         1. Release milestone v2.2.0. 2. Open Board.
Expected:      Unclear; Huly and Linear hide completed issues after a while. A filter like 'milestone not released' would do.
Actual:        Done 22, each card showing "v2.2.0 (closed)"; with A00-1's whole-page scroll, the To do column's bottom is far down the page.
Reproduced:    1 of 1
Evidence:      evidence/A17/shots/s60-01-alex-live.png
Server log:    n/a
Workaround:    Saved view with a status filter.
Confidence:    medium
```

### A17-19: Bulk-edit selects apply as soon as a value is picked: choosing a milestone with six issues selected changed all six at once, with no confirm and no undo.

```
Severity:      Question
Reported as:   Question
Verdict:       Not re-tested by the orchestrator
Area:          Issues › bulk edit
Build:         f4ac7355, prodlike
Steps:         1. Issues › tick "Select all in To do" (6). 2. Set milestone › v2.2.0.
Expected:      Unclear; an Apply button or an Undo toast would protect against a mis-pick.
Actual:        "Updated 6 of 6." immediately.
Reproduced:    1 of 1
Evidence:      evidence/A17/shots/s27-01-all-todo-selected.png, evidence/A17/shots/s27-02-ms-chosen.png
Server log:    n/a
Workaround:    Pick carefully.
Confidence:    high
```

