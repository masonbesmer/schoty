# Schoty release QA report, third pass: `459784f7`

Run directory (`$RUN`): `$RUN`. `findings.json` (all findings) is beside this file; per-agent reports are `findings/A00.md` to `A17.md` and `A07b.md`, the confirmation is `findings/C01.md`; screenshots, traces and server logs are under `evidence/<agent>/`. Earlier reports: `f4ac7355` (2026-12-14, in the repository under `docs/evidence/v2.1/qa-2026-12-14/`) and `9582543d` (this morning, `$MORNING_RUN/`).

## 1. Verdict

**Ready for the production upgrade.** No Blocker: no data loss or corruption, no failure of install, upgrade, backup, restore or sign-in, and no way for one user to read or change another workspace's data (5,947 authorization cells, none differs from this morning).

The upgrade from production's build (`nightly-e0593e9`) to this one was rehearsed in both Compose layouts with 1.3 to 2.3 s of downtime, all 11 pending migrations checked on pre-existing data, and rollback by restore gave 0 differences. Every baseline suite is green (Playwright 141 of 141 on the first attempt). Every finding of this morning's run that was retested is fixed, except the archive import (below).

Three Majors are confirmed by a fresh agent on new instances. None loses stored data and none is in the upgrade path.

Counts: **0 Blocker, 3 Major, 18 Minor, 18 Polish, 11 Question (53 reported, 50 after merging duplicates)**. This morning: 0 / 3 / 19 / 20 / 10. 2026-12-14: 0 / 2 / 55 / 58 / 29.

## 2. What was tested

| Item | Value |
|---|---|
| Commit | `459784f7acb90e3cd0d3f9639b2553ce179b8cd4` (`develop` head, PR #46). GitHub `ci` and `image` runs both succeeded. |
| Dev deploy | Woodpecker pipeline 17, branch `develop`, started from <ci-client>. `https://<dev-host>` reports `2.1.0-dev+459784f7`. |
| Image under test | `schoty:qa-459784f7`, built locally with `deploy/Dockerfile`, linux/amd64. A13 also ran the published `ghcr.io/masonbesmer/schoty:nightly-459784f`: same results. |
| Date | 2026-12-15, afternoon. The fleet was interrupted once by an account usage limit; 13 agents resumed on their still-running instances and finished their lists. |
| Machine | Windows 11 IoT Enterprise LTSC 2024, amd64, Docker Desktop (engine 29.10.1), 32 CPUs, 15.4 GB for Docker. |
| Agents | 18 fleet agents (A00 to A17), A07b (the part of A07's list A07 did not reach) and one confirmation agent (C01), all Opus. |
| Production | Not written to. Health read by the orchestrator only: `nightly-e0593e9` before and after. |

Not available on this machine, as before: a logged-in `claude` CLI, a GitHub token file, Ollama (`test-mcp-client`, `test-github-live`, `test-ollama-live` not run). Docker ran out of network address pools with 21 instances plus the test suites; one A00 suite needed a retry for that reason (environment, not product).

## 3. Fix before release

**None.** No Blocker was reported.

## 4. Should fix

### A07-1 (Major, Confirmed 6 of 6 by C01): a manager of another project can still land an issue in Done or Canceled of a closed workflow

- **What happens.** This morning's route (move out, change status, move back) is closed: 422 `move_status_unreachable`. The remaining route: the person moves an issue to Done or Canceled in their own project while it is on the open built-in workflow, binds their project's type to the same closed workflow version (the issue keeps its status), then moves the issue across. The ADR 0114 check is skipped for moves between projects on the same workflow version, so the issue arrives in Done with the required field empty and no approval, or in Canceled although the mover is only a contributor there.
- **Needs.** Manager rights on some other project of the workspace, which only an owner grants. On a one or two person install it is a gap in the rules, not a daily problem.
- **Related.** A07-2 (Question): same-version moves ignore the mover's role in the destination (chosen by ADR 0114 section 4). The rebinding is audited as `project.updated` with empty details.
- **Likely cause.** The same-version early return in `checkArrival` (`apps/server/internal/tenancy/issue_transitions.go`).
- **Workaround.** None in the product.

### A05-20 (Major, Confirmed 12 of 12 by C01): a long description makes Create issue unclickable in the New issue dialog

- **What happens.** Past roughly 15 lines the description draws outside the dialog and over the property chips and the Create issue button; the dialog body does not scroll. A mouse click on Create issue lands on the editor and sends nothing. Seen at 1280x800, 1400x950 and 1920x1080, typed and pasted.
- **Not a regression.** The dialog is unchanged since `9582543d`; earlier runs used short descriptions.
- **Correction to the report.** Ctrl+Enter inserting a line break is by design; it was never a submit shortcut.
- **Workaround.** Tab to Create issue and press Enter, or create with a short description and paste the rest afterwards.

### A12-1 (Major, Confirmed 7 of 7 by C01): a workspace archive cannot be imported when a "relates" link's older issue sits deeper in the tree

- **What happens.** Import answers 422 `invalid_archive`, "a issue_relations row does not fit this workspace: constraint check failed (23514)". Nothing is created. Every `/seed` workspace hits it; so does a 3-issue workspace through the web Download archive and Import flow. Removing the link does not help.
- **Cause.** This morning's fix (ADR 0116) exports issues parents-first; the importer gives new ids in file order; a check wants the lower id first on a relates link. "blocks" and "duplicates" links and workspaces without parent links are not affected.
- **Not affected.** Whole-instance backup and restore (row-by-row equal across 5 workspaces) and the upgrade and rollback.
- **Workaround.** Move the whole instance with backup and restore.

## 5. Upgrade to production

A13 rehearsed `nightly-e0593e9` → `459784f7` on three instances, in production's Compose layout and in the current one. 0 Blocker, 0 Major, 1 Question (A13-1: sessions that passed a TOTP step before the upgrade stay labelled "with password").

- `admin upgrade check`: migrations 64, 65, 66, 67, 70, 72, 73, 74, 76, 78, 85 pending; schema 63 → 85; supported.
- Downtime 1.3 to 1.6 s keeping the layout, about 2.3 s when also switching to the new `compose.yaml`.
- 90 data differences, all intended migration effects, the same as this morning's checked result line for line.
- The old image refuses the upgraded database and changes nothing; the new image recovers it.
- Rollback: restore of the pre-upgrade backup onto a clean old-image install, 0 differences. A wrong master key and a schema-85 backup on the old image are refused.
- Not rehearsed: single sign-on and the proxy across the upgrade (QA instances have no OIDC); a large database.

At upgrade time, as this morning: pin the image tag (production uses the floating `:nightly`); after the upgrade review "Open transitions" on rule-free workflows; if you move to the current `compose.yaml`, carry the single sign-on settings over first.

### Upgrade runbook for production: nightly-e0593e9 → nightly-459784f

The published image is `ghcr.io/masonbesmer/schoty:nightly-459784f`, digest `sha256:4586e69f9b8101b00b24fd7374dc61e31ff8e15cc4ee92c4c319e7ccd28a5608`. It is rehearsed end to end on 33. Run everything in production's Compose directory on the host; the project is `schoty`. Production uses the floating `:nightly` tag, so **pin** the tag in step 3.

**Choose a layout.** Both were rehearsed today.
- **(a) Keep production's layout and change only the image.** About 1.3–1.6 s of downtime. The app keeps the owner role and runs backups itself.
- **(b) Move to the 459784f7 `compose.yaml` in the same step.** This adds `migrate` and `backup` and takes the owner role off `app`. About 2.1–2.3 s of downtime. Single sign-on must be carried over in `compose.override.yaml`, using INSTALL "Upgrades" › "Carry single sign-on over", which now lists the complete set. That part is not rehearsed, because QA has no OIDC.

**1. Back up and copy it off the host.** Production has no `backup` service, so use `app`:
```sh
docker compose exec app /usr/local/bin/schoty admin backup create   # note "archive", "schema_version": 63
mkdir -p restore && docker compose cp app:/var/lib/schoty-backups/<archive> restore/
docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" app admin backup verify --input /restore/<archive>
#   -> "authenticated": true, "schema_version": 63, "app_version": "nightly-e0593e9"
# copy restore/<archive> AND secrets/master_key off the host (restore needs the same master key)
```

**2. Pull and check:**
```sh
docker pull ghcr.io/masonbesmer/schoty:nightly-459784f
SCHOTY_IMAGE=ghcr.io/masonbesmer/schoty:nightly-459784f docker compose run --rm --no-deps app admin upgrade check
#   -> "binary_version": "nightly-459784f", "current_schema": 63,
#      "pending_migrations": [64,65,66,67,70,72,73,74,76,78,85], "supported": true, "target_schema": 85
```
This needs the Compose file to take its image from `${SCHOTY_IMAGE}`; otherwise, edit `image:`. Expect `last_verified_backup: null`, because CLI backups are not recorded as runs. Rely on step 1's verify.

**3a. Layout (a):** set `image:`, or `SCHOTY_IMAGE` in `.env`, to `ghcr.io/masonbesmer/schoty:nightly-459784f`. Then:
```sh
docker compose up -d --no-build --wait
docker compose logs app | grep 'migrations applied'      # "version":85
```

**3b. Layout (b):**
1. Replace the Compose file with `compose.yaml` from 459784f7.
2. In `.env`, keep `SCHOTY_BASE_URL`, `SCHOTY_TRUSTED_PROXIES`, `SCHOTY_BACKUP_SCHEDULE=daily@02:00`, `SCHOTY_SEED_STARTER=false` and `SCHOTY_PORT`, and set `SCHOTY_IMAGE=ghcr.io/masonbesmer/schoty:nightly-459784f`.
3. Put the `SCHOTY_OIDC_*` settings and the `oidc_client_secret` secret on `app` in `compose.override.yaml`.
4. Make sure `secrets/` holds `db_owner_password`, `db_app_password`, `master_key` and `metrics_token`.

Then run:
```sh
docker compose config --services                  # db migrate app backup
docker compose up -d --no-build --wait            # migrate 63 -> 85 exits 0; app and backup healthy
docker compose ps -a
docker compose logs app | grep -i 'single sign-on is not configured'   # must print nothing
```
After (b), run backup commands with `docker compose exec backup /usr/local/bin/schoty admin backup …`.

**4. Check:** `curl -fsS https://<production-host>/api/v2/health` should give `"version":"nightly-459784f"`. Then do these, and ask anyone with an open tab to reload:
- Sign in with single sign-on.
- Open recent issues and one attachment.
- Check that default boards have a Canceled column.
- Check an issue's State History.
- Search for a word from an old comment.
- In **Settings › Workflows**, every workflow without rules is open. A note shows where its transitions do not join every pair of statuses. Untick "Open transitions" wherever the transition list must hold.
- Milestones whose names differed only in case now end in " (n)".
- In Settings › Backups, run "Back up now". It succeeds, and the pre-upgrade archive is still listed by `admin backup list`.
- Account › Sessions labels sessions opened before the upgrade "with password", even if you used a code (A13-1).

**Rollback** (rehearsed on 33 with 0 differences). Do not run the old image on the upgraded data; it refuses anyway. Restore step 1's archive onto a clean old install in another directory, using production's old Compose file with `COMPOSE_PROJECT_NAME=schoty-rollback`, its own `SCHOTY_PORT` and `SCHOTY_IMAGE=ghcr.io/masonbesmer/schoty:nightly-e0593e9`:
```sh
./deploy/init-secrets.sh && cp <saved master_key> secrets/master_key   # wrong key -> "configured master key does not match the archive's instance"
docker compose up -d --wait db
docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" app admin backup restore --input /restore/<archive>
#   -> "restored": true, "schema_version": 63, "sessions_revoked": true   (about 3 s)
docker compose up -d --wait
```
- Everyone signs in again afterwards.
- A post-upgrade (schema-85) archive cannot be restored onto the old image.
- The rolled-back install upgrades again to `nightly-459784f` cleanly (rehearsed on 33).



## 6. Smaller findings

| ID | Area | Title | Severity |
|---|---|---|---|
| A02-12 | Account › Two-step verification / Passkeys (ADR 0120 §4) | Account does not tell the person that their other sessions were signed out after enrolling an authenticator, and says nothing before or after adding a first passkey, which also signs them out elsewhere. | Minor |
| A05-21 | Editor › paste (ADR 0117) › textStyle colour | Text colour is lost when coloured text is copied and pasted (between issues, within one issue, into comments): the editor still shows the colour, but the stored text has none, so it disappears on reload. | Minor |
| A05-22 | Editor › paste (ADR 0117 §2) vs richtext.Validate depth 64 / budget 10 000 | Pasted content the editor accepts but the server refuses for size or depth (a list nested more than about 31 levels, or a table of about 400×8 cells, more than 10 000 nodes) still makes the description, comment or new issue unsaveable. | Minor |
| A06-1 | Board › move card with hideReleased (ADR 0119) | When Move… or Alt+Arrow moves a card into Done or Canceled and the board then hides it as part of a released milestone (ADR 0119), keyboard focus falls to <body> and the message does not say the card is now hidden | Minor |
| A07b-1 | Issue view › custom fields (ADR 0015 "Deactivation and filtering") | A deactivated custom field is still offered as an editable input in the issue's Fields popover; saving a new value fails with a raw message that shows the field's UUID | Minor |
| A07b-2 | Settings › Types and fields › New field | Several custom fields can have the same name (also in another letter case), so filters, grouping, project bindings and workflow rules show entries that cannot be told apart | Minor |
| A08-3 | CSV import (web) | After an import, choosing the same file again and pressing Preview shows nothing new: the old result stays, Import is disabled, the same-file notice only appears after reopening | Minor |
| A10-1 | Automation › outbound webhook › retries | A webhook action that runs beside a delay branch is retried by two River jobs at once: the run history counts "attempt 6 of 5", "attempt 8 of 5", the step ends with 9 attempts, and each round sends the webhook twice. | Minor |
| A12-2 | INSTALL Moving a workspace between servers | INSTALL says an archive from an earlier 2.x build imports, but the import refuses any archive from another schema version, so old-build archives cannot be imported anywhere. | Minor |
| A15-16 | Board › View options (ADR 0119 hide released, ADR 0112 hide closed) and Card properties | Board View options and Card properties drop keyboard focus to the page body each time a control is changed, including the new "Also hide those of released milestones" checkbox | Minor |
| A15-17 | Account › Two-step verification (neighbours of the A15-14 fix, ADR 0102 / 0120) | Account two-step verification: after "Verify and enable", "I've saved my codes" and "Disable authenticator", keyboard focus drops to the page body | Minor |
| A15-18 | Sign-in › second step (authenticator / recovery code) | Sign-in second step: the authenticator code field is not focused when the step appears, and after a wrong code focus drops to the page body | Minor |
| A15-19 | Project › Import CSV (csv=1) | CSV import: choosing a file and pressing Preview drop keyboard focus to the page body | Minor |
| A15-20 | Project settings › Automations › open rule (editor, graph, Runs table) | On a phone, an open automation rule widens the page about 100 px past the screen; Delete and the right edge of the graph and run table need sideways scrolling | Minor |
| A15-21 | Project settings › Automations › Runs (run history) | Cancelling an automation run from the run history drops keyboard focus to the page body | Minor |
| A16-1 | Admin > Workspace import | Importing a workspace archive whose source has a service identity fails with 500 the second time on the same server (duplicate placeholder email former-<id>@import.invalid). | Minor |
| A17-1 | Issue view › description › live update | If a colleague saves the description while you have clicked into it but not typed yet, the live update drops focus to the page and everything you type next is silently lost. | Minor |
| O-1 | Build on Windows | The image does not build from a Windows clone with core.autocrlf=true: shell scripts are checked out with CRLF and the repository has no .gitattributes. | Minor |
| A00-1 | Developer tooling > test-upgrade | deploy/upgrade-test.sh fails when run directly because the old version's setup creates no workspace unless SCHOTY_SEED_STARTER=true is in the environment (Taskfile.yml sets it globally; the script does not) | Polish |
| A01-14 | Password policy / contract | The password maximum is counted in bytes while the message says 256 characters; the contract says maxLength 1024 for admin set password. | Polish |
| A01-15 (= A02-13) | Account > Two-step / Passkeys | The ADR 0120 warning about being signed out is missing beside Add passkey, and still shows beside Set up authenticator when a passkey already exists. | Polish |
| A02-14 | Account › Sessions (ADR 0120 §2) | 'Sign out all other sessions' reports a count that includes hidden half-finished sign-ins (2 listed, 'Signed out of 5 other sessions.'). | Polish |
| A02-15 | Passkeys › rename API (A02-10 fix) | Renaming a passkey to only white space is accepted (204) and clears the name; the A02-10 fix covers missing, null and over-long names only. | Polish |
| A03-19 | Issue view › archived project | An issue in an archived project shows "Project —" and nothing says the project is archived or that the issue is read-only. | Polish |
| A04-1 | Issue view › Move to project (ADR 0114) | The Move to project dialog says the destination follows "the same workflow as now" when it is bound to a different version of that workflow, which is the case where ADR 0114 does check the rules, and the move is then refused. | Polish |
| A05-23 | Editor › paste › table | A pasted table cell with colspan over 100 turns into a one-cell row above a row of 200 empty cells. | Polish |
| A07-3 | Move to project dialog (ADR 0114 §3) | A move refused because the status sits behind an approval gives no reason: failedRules is empty and the dialog says only "doesn't let OPS-5 arrive in Done" | Polish |
| A07b-3 | Settings › Workflows › Preview and publish | Workflow publication preview blocks publishing with "1 project types don’t have the fields these rules need." without naming the project, type or field | Polish |
| A07b-4 | Settings › Workflows › a published workflow (ADR 0017 versions; ADR 0114 §8 note) | After a workflow is published, its page shows no statuses, transitions or earlier versions, yet the notes there refer to "transitions below" | Polish |
| A08-4 | Milestones › Release dialog | Release dialog reads '1 issue is not done. They stay in the milestone and are listed as not included.' | Polish |
| A08-5 | Settings › Recurring issues | A recurring rule shows 'Every day at 08:00 (Europe/Berlin)' next to an unlabelled 'Next: 2026-12-16 01:00' in the display zone | Polish |
| A08-6 | CSV import › row errors (contributor) | A CSV row error for a label the importer may not create says unknown_label without naming the label, once per label, so a row with several labels does not tell which one failed | Polish |
| A10-2 | Automation › run history › cancel | A run that is canceled while its webhook is being retried still lists the step as "out: waiting" with the old error in the run history. | Polish |
| A11-1 | Agents › report_agent_run (MCP) and POST …/agent-runs/{run}/events (REST) | An agent event with an unknown stageId is refused with "Check the issue fields." although no issue field is involved | Polish |
| A12-3 (= A16-2) | POST /workspaces/import error text | Missing/self/cycle parent archives are refused with 'a issue_aliases row does not fit this workspace (23503)' instead of ADR 0116's 'refers to a parent the archive does not contain'. | Polish |
| A17-2 | Settings › Backups and import / Data | Workspace export (Settings › Data) and import (Settings › Backups and import) are on different tabs; the import text does not say where to export. | Polish |
| A01-13 (= A02-16) | Password policy (ADR 0120) | A password made only of invisible characters (12 x U+200B or U+FEFF) is accepted everywhere a password is set. | Question |
| A07-2 | Workflows › rules (ADR 0114 §1 and §4) | Between two projects on the same workflow version, a move ignores the mover's role in the destination: a manager of one project can land an issue in Canceled in a project where only managers may cancel and they are a contributor | Question |
| A07b-5 | Settings › Types and fields | Custom fields cannot be deleted, only deactivated; their values stay on issues | Question |
| A07b-6 | Approvals page "Issues waiting for your approval" (ADR 0113), issue "…" menu (ADR 0055) | The Approvals page lists issues to the person who will perform the transition, whose approval never counts for their own move; "Approve" is offered on issues that need no approval | Question |
| A08-1 | CSV round trip / formula guard | Export then import adds a leading apostrophe to descriptions starting with a bullet list, mention, =, +, @ (and to such titles) | Question |
| A08-2 | CSV export description (ADR 0118 §1) | CSV round trip drops link addresses; mentions and issue references become plain text | Question |
| A10-3 | Automation › outbound webhook | A webhook destination that answers 404 or 400 is retried 5 times over about 6 minutes, like a destination that cannot be reached. | Question |
| A13-1 | Upgrade > 00085 / ADR 0120; Account > Sessions | Sessions that completed a TOTP second step before the upgrade are still labelled "with password" after it; only new sign-ins record totp. | Question |
| A14-Q1 | Real time › board refresh after a remote edit, through Traefik | Another person's edits now reach an open board up to about 1.3 s later than this morning, because event refetches are coalesced to one per second (A08-2) | Question |
| A17-3 | Labels › New label | New labels default to the first project, not the workspace, so labels meant for every project are project labels. | Question |
| A17-4 | Issues › Export CSV | The Issues page has no Export CSV; the owner must save a view first. | Question |

## 7. Baseline suites

All suites that could run passed (A00): Playwright 141 of 141 on the first attempt (115 + the 26 tests PR #46 added), test-plugin, test-oidc (2 of 2), test-upgrade from 9582543 (schema 78 to 85) and from 84fa6aa (67 to 85), test-agent 38 of 38, Go short tests (27 server packages, agent), TypeScript unit tests 367 passed, lint and typecheck. Not run: test-mcp-client, test-github-live, test-ollama-live. One Polish finding (A00-1). Exit codes and commands: `findings/A00.md`.

## 8. Coverage

| Agent | Pass | Fail | Blocked | Not run |
|---|---|---|---|---|
| A00 | 10 | 0 | 0 | 4 |
| A01 | 18 | 0 | 0 | 2 |
| A02 | 17 | 0 | 0 | 4 |
| A03 | 20 | 0 | 0 | 2 |
| A04 | 13 | 1 | 0 | 3 |
| A05 | 16 | 2 | 0 | 0 |
| A06 | 19 | 0 | 0 | 2 |
| A07 | 17 | 2 | 0 | 6 |
| A07b | 26 | 1 | 0 | 0 |
| A08 | 17 | 0 | 0 | 0 |
| A09 | 18 | 0 | 0 | 1 |
| A10 | 12 | 1 | 0 | 1 |
| A11 | 31 | 0 | 0 | 0 |
| A12 | 14 | 4 | 0 | 4 |
| A13 | 16 | 0 | 0 | 1 |
| A14 | 35 | 1 | 1 | 1 |
| A15 | 8 | 5 | 0 | 0 |
| A16 | 28 | 1 | 1 | 1 |
| A17 | 27 | 1 | 0 | 3 |

Gaps, by agent (full lists in each `findings/<agent>.md`):

- A00: `test-mcp-client`, `test-github-live`, `test-ollama-live` (dependencies missing); screenshot baselines skipped on purpose.
- A01: expired setup and reset tokens; migration 00085 down; session expiry and lockout.
- A02: passkey sign-in and delete (passed this morning); the full ADR 0095 timestamp sweep; an upgrade with existing sessions (covered by A13).
- A03: expired invitations; team-based grant defaults.
- A04: parent, relations, checklists and labels in the issue view; templates in the web.
- A05: image file from the OS clipboard; the two-tab conflict choice; A05-20 at phone width.
- A06: moves needing a transition choice; background image; Edit columns; age-based hiding (cannot be backdated through the app).
- A07 + A07b: bulk remove of label and assignee; rule kinds set in the editor UI; two tabs during workflow editing.
- A08: 1,000-row request-storm case; dashboards in the web; recurring occurrences actually firing.
- A09: email and push (not configured); multi-process deployment.
- A10: other automation triggers and actions; outbound webhook headers (destination must be public https).
- A11: GitLab and GitHub App connections; Claude Code as the MCP client.
- A12: schedule and retention in the UI, encrypted backup, attachment bytes, S3 target (the first three passed this morning).
- A13: single sign-on across the upgrade; large-database timing.
- A14: dev server logs and database are not readable from here; second user.
- A15: popover placement sweep only partly redone; full Tab walk not rerun.
- A16: MCP run-token plans; publications, Git objects and automation runs.
- A17: archive import (one instance).

## 9. Unconfirmed and environment findings

- A06: Back after a full page load left a page with unapplied bulk changes without asking, once (headless Chromium).
- A05: one send of a 1.1 MB comment logged four 413 responses; a deleted comment's activity row shows "Someone". One attempt each.
- A01: two "Incorrect password." alerts in the re-authentication dialog, not checked on screen.
- A10 (code reading): the outbound webhook delivery id is built from the issue's current status and priority, so a retry after a change carries a new id.
- A09 (code reading): a write committing during the few milliseconds of a workspace restore might stay unstaged; never seen in 10 cycles.
- A14: the first click on the ADR 0119 checkbox did not save, once in 4.
- A15: Escape on the emoji picker may return focus to the wrong button.
- A13: queued backups after the upgrade took 17 to 34 s against under 11 s this morning; all succeeded.
- Environment: Docker's network address pools ran out (one A00 suite retried; three fix databases started late). Not a product issue.
- The fix round checks the code-reading and one-attempt items above and fixes those it can reproduce.

## 10. Documentation problems

- A12-2: INSTALL says an archive from an earlier 2.x build imports; the importer refuses any other schema version.
- A17-2: the import text does not say where to export an archive.
- O-1: nothing tells a Windows user the checkout must keep LF line endings to build the image.
- A00-1: `deploy/upgrade-test.sh` run directly needs `SCHOTY_SEED_STARTER=true`.

## 11. Suggested order of fixes

1. A12-1 (regression from this morning's fix; blocks moving one workspace).
2. A05-20 (daily action, new issue with a long description).
3. A07-1 with A07-2 (third round on the same rule; close the class).
4. The Minors that lose input or mislead: A17-1, A05-21, A05-22, A16-1, A10-1, A07b-1, A07b-2.
5. Keyboard focus Minors (A15-16 to A15-21, A06-1) and the rest.


## 12. Appendix: every finding

### A05-20 (Major): In the New issue dialog, a description longer than about 12 lines spills out of the dialog and covers the property chips and the Create issue button, so clicking Create issue does nothing.

- **Area:** New issue dialog › description
- **Steps:** 1. Open New issue (list header or sidebar), type a title.
  2. Type or paste a description of about 15+ paragraphs (25 typed lines, 40 pasted lines, a 12-row table, or a copied issue description).
  3. Click Create issue with the mouse.
- **Expected:** new-issue.css: "the description ... it scrolls when long". The body scrolls inside the 80svh dialog, and the chips and footer stay clickable.
- **Actual:** The description is drawn past the dialog's bottom edge and over the priority/assignee/labels chips and the footer (screenshots). `.new-issue-body` has `overflow-y: auto` and a height of 539 px, but its scrollHeight is 1438 px and nothing scrolls. Text past the dialog edge cannot be reached. `document.elementFromPoint` at the centre of Create issue returns the ProseMirror element (or `block-math-inner`, `tableWrapper`, `LI`, depending on the content). A real mouse click at the button sends no POST and the dialog stays open. Ctrl+Enter sends nothing either. Control: with 3 lines the same click creates the issue (201).
- **Reproduced:** 4 of 4 content kinds (typed 25 lines, pasted 40 paragraphs, 12-row table, copied issue), at 1400×950 and 1920×1080. Mouse click failed 2 of 2.
- **Evidence:** evidence/A05/overflow-typed-1400.png, overflow-typed-1920.png, overflow-newissue-plain.png, overflow-newissue-table.png, paste-copyA-newissue-before-create.png; scripts/overflow.mjs, overflow2.mjs, overflow3.mjs
- **Server log:** nothing logged (no request is sent)
- **Workaround:** Tab to Create issue and press Enter (201). Or create the issue with a short description and add the rest in the issue view.
- **Likely cause:** apps/web/src/css/new-issue.css. The body is a `<fieldset>`, which does not shrink below its content in a flex column (the file's own comment says so for short windows, A15-6). The fix (form scrolls, body `flex: none; overflow: visible`) is applied only under `@media (max-height: 34rem)`. new-issue.css and CreateIssue.tsx are unchanged since 9582543d, so this is not a PR #46 regression: it was not found earlier because earlier tests used short descriptions.
- **Confidence:** high

### A07-1 (Major): A manager of any other project can still put an issue into Done or Canceled of a closed workflow: they bind their own project to the same workflow version, and the move then skips the ADR 0114 check

- **Area:** Workflows › rules (ADR 0114 §4, ADR 0097) vs. Move to project + project workflow binding
- **Steps:** 1. START/Task bound to Gated v1 (closed: openTransitions false). Cora is a contributor on START.
  2. The owner creates project LABC and makes Cora its manager (Cora cannot create projects herself: POST /projects 403).
  3. As Cora: create LABC-1 (LABC/Task is on the built-in workflow, open) and POST /transition {toStatus:"done"} → 200.
  4. As Cora (LABC manager): PUT /projects/LABC/issue-types/task {fields:[Resolution]} → 200, then
  PUT /projects/LABC/issue-types/task/workflow {workflowId: Gated, version: 1} → 200. LABC-1 stays in Done.
  5. As Cora, web: LABC-1 › Actions › Move to project… › Starter. The dialog says "It follows START's Task workflow
  (the same workflow as now) and keeps the status Done." › Move to START.
- **Expected:** ADR 0114 §1: in a closed destination, the issue keeps its status only if the mover could reach it there
  (Done needs an approval and Resolution; Canceled needs the manager role in START). AGENTS.md "never bypass
  workflow validation"; ADR 0097: nothing reaches a guarded status without meeting its rule.
- **Actual:** The move succeeds: START-14 in Done, Resolution empty, no approval. Same with Canceled (START-7), although
  Cancel needs a manager and Cora is a contributor in START. The ADR 0114 §4 exemption ("a move between two
  projects whose type is bound to the same workflow and version keeps the status: the issue reached it under
  the same rules") does not hold: binding a project type to a workflow keeps every issue's status as long as
  the category matches, without asking whether the rules allow it, so the issue never went through them.
  Audit shows only issue.moved {"fromKey":"LABB-2","toKey":"START-8","status":"done",...}.
- **Reproduced:** 4 of 4 on fresh issues and fresh projects: LAB-1 → START-4 (done, API), LABB-1 → START-7 (canceled, API),
  LABB-2 → START-8 (done, API), LABC-1 → START-14 (done, web dialog)
- **Evidence:** evidence/A07/move-attacks-2.txt (attack B2), evidence/A07/move-attacks-3.txt (B repro 2),
  evidence/A07/ui-bypass.txt, evidence/A07/ui-bypass-dialog.png, evidence/A07/ui-bypass-after.png,
  evidence/A07/audit-moves.txt
- **Server log:** Only 2xx, nothing at WARN/ERROR. PUT .../issue-types/task/workflow 200, POST /issues/{id}/move 200.
- **Workaround:** Give manager rights only to people who may also finish/cancel issues in every project that shares a
  closed workflow; or give each guarded project its own workflow (not a shared version).
- **Likely cause:** apps/server/internal/tenancy/issue_transitions.go checkArrival: the early return when source and
  destination bindings share WorkflowID and WorkflowVersion. BindProjectWorkflow
  (workflow_publication.go ~354-400) only checks that each issue's status exists with the same category.
  Dropping the same-version exemption (always walking) would also close A07-2.
- **Confidence:** high

### A12-1 (Major): A workspace archive cannot be imported when a "relates" link's older issue is a sub-issue deeper in the tree than the other issue (including every /seed demo workspace): 422 constraint check failed (23514).

- **Area:** Workspace archive export/import (ADR 0116)
- **Steps:** 1. Create A, B, epic E in that order. 2. Set A parent E. 3. Link A relates B. 4. Download archive, import on another same-version server (UI or API). Or /seed Medium then step 4.
- **Expected:** Import succeeds (INSTALL Moving a workspace between servers; ADR 0116).
- **Actual:** 422 invalid_archive 'a issue_relations row does not fit this workspace: constraint check failed (23514)'. The depth-first export order plus new UUIDv7 ids assigned in archive order (import.go:310) invert from/to and violate CHECK (kind <> 'relates' OR from_issue_id < to_issue_id). The same archive with issues sorted by id imports 201.
- **Reproduced:** 6 of 6
- **Evidence:** evidence/A12/import-deep2-a.txt
  evidence/A12/relates-repro-1.txt
  evidence/A12/relates-control-noparent.txt
  evidence/A12/ui-import-relates.txt
  evidence/A12/ui-import-uirel1.png
  evidence/A12/relates-removed.txt
  evidence/A12/import-demo-seed.txt
  evidence/A12/rel-relrepro1.zip
  evidence/A12/rel-relrepro1-pk.zip
- **Server log:** request line only, status 422
- **Workaround:** Whole-instance backup and restore
- **Likely cause:** tenancy/export.go depth-first order (ADR 0116 §1) + import.go:310 id assignment + relates CHECK; likely regression of PR #46 for small workspaces
- **Confidence:** high

### A02-12 (Minor): Account does not tell the person that their other sessions were signed out after enrolling an authenticator, and says nothing before or after adding a first passkey, which also signs them out elsewhere.

- **Area:** Account › Two-step verification / Passkeys (ADR 0120 §4)
- **Steps:** 1. Member without factor signed in in A and B. 2. In A enrol authenticator (or add first passkey). 3. Look at the page; GET /me in B.
- **Expected:** ADR 0120 §4: Account says so beside Set up authenticator and after enrolling.
- **Actual:** After TOTP enrolment no notice; after first passkey only 'Passkey added.' and no prior hint; B is 401.
- **Reproduced:** TOTP 1/1 UI + source; passkey 2/2
- **Evidence:** evidence/A02/ui-03-after-enrol.png, ui-04-first-passkey.png, adr0120-ui.txt, adr0120-ui-repro.txt
- **Server log:** nothing logged
- **Workaround:** none needed
- **Likely cause:** apps/web/src/Account.tsx:105-110, :165-169
- **Confidence:** high

### A05-21 (Minor): Text colour is lost when coloured text is copied and pasted (between issues, within one issue, into comments): the editor still shows the colour, but the stored text has none, so it disappears on reload.

- **Area:** Editor › paste (ADR 0117) › textStyle colour
- **Steps:** 1. Issue with "blue words" in colour #0090ff (toolbar colour, or API textStyle).
  2. In its description press Ctrl+A, Ctrl+C, Ctrl+End, Enter, Ctrl+V.
  3. Wait for Saved, reload.
- **Expected:** ADR 0117 §2: the editor saves what it shows when the server takes it, and the server takes any #rrggbb (ADR 0085). The copy keeps its colour.
- **Actual:** The clipboard HTML carries `<span style="color: rgb(0, 144, 255);">` (the browser serialises the colour as rgb()). The editor draws the pasted copy in blue, but the PATCH stores `{"text":"blue words"}` with no mark, and after a reload the copy is black. The same happens with the copied description of issue A pasted into another issue's description and comment box (0 textStyle marks stored, the source had 1), and with external HTML `color:red`. The dropped mark also leaves split adjacent text nodes in the stored document.
- **Reproduced:** 3 of 3 (color.mjs same issue, copyA description, copyA comment), plus named colour in r-t7.out
- **Evidence:** evidence/A05/color-copy.png, scripts/color.mjs, paste-copied-from-A.html, paste-copyA-d1.json (no textStyle), paste-copyA-comment-stored.json
- **Server log:** nothing logged
- **Workaround:** Recolour the text with the toolbar after pasting.
- **Likely cause:** packages/editor/src/document.ts `unwrap`: `if (m.type === "textStyle" && a && !HEX.test(...)) delete a["color"]`. Convert `rgb(r, g, b)` (and CSS named colours, or at least the 7 toolbar colours) to #rrggbb instead of dropping them, or normalise in the Color extension's parseHTML.
- **Confidence:** high

### A05-22 (Minor): Pasted content the editor accepts but the server refuses for size or depth (a list nested more than about 31 levels, or a table of about 400×8 cells, more than 10 000 nodes) still makes the description, comment or new issue unsaveable.

- **Area:** Editor › paste (ADR 0117 §2) vs richtext.Validate depth 64 / budget 10 000
- **Steps:** 1. Open an issue, type "Keep this text. " into the description and wait for Saved.
  2. Paste a 400-row × 8-column HTML table (for example from a spreadsheet), or a 35-level nested list (HTML or indented Markdown), then type " typed after".
- **Expected:** ADR 0117 §2: "The editor saves only what the server takes". Pasted content is cut or flattened to fit, or the paste is refused at once with a clear reason.
- **Actual:** Every save is PATCH 422 invalid_document with the generic message. The alert reads: "The description could not be saved. It has content or formatting Schoty cannot store. Remove what was last pasted or inserted. Your description edit is still here, in this tab only…" Nothing typed afterwards is saved. The comment box shows "Body: It has content…" (POST 422) and the New issue dialog shows "Description: It has content…" (POST /issues 422, dialog stays open). The message does not say the problem is size or depth.
- **Reproduced:** 5 of 5 (description: deep HTML list, 400×8 table, deep Markdown list; comment; New issue)
- **Evidence:** evidence/A05/limit-deepList35.png, limit-table400x8.png, limit-mdDeep.png, limit-comment.png, limit-newissue.png; scripts/limits.mjs, limits2.mjs; api1.out (API: 40-level list 422, 5100 paragraphs 422, 3500 paragraphs 200)
- **Server log:** PATCH …/issues/{issue} 422 request_ids 01a27b18-ae11-7552-be39-fac0c9e48d83, 01a27b18-c813-7206-a69e-d13473bfd819, 01a27b18-e155-7c18-985e-992c3e1983e0; comments 422 01a27b1d-de7f-74e9-a04f-cd5e240ef0bd; issues 422 01a27b1d-e75f-7c91-9911-aff5d40cb7f4
- **Workaround:** Ctrl+Z the paste (the alert says to remove it). Split a large table across issues or attach it as a file.
- **Likely cause:** apps/server/internal/richtext/document.go Validate (`depth > 64`, `budget := 10000`) has no counterpart in packages/editor (no depth or node limit in transformPasted/fromEditorContent). The server's generic message could name the limit.
- **Confidence:** high

### A06-1 (Minor): When Move… or Alt+Arrow moves a card into Done or Canceled and the board then hides it as part of a released milestone (ADR 0119), keyboard focus falls to <body> and the message does not say the card is now hidden

- **Area:** Board › move card with hideReleased (ADR 0119)
- **Steps:** 1. Project with milestone Rel holding open issues; release it. 2. Board › View options › Also hide those of released milestones. 3. Card › … › Move… › Done › Move. 4. Focus another card, Alt+Right twice.
- **Expected:** Focus stays useful (moved card, next card or column), as for other moves; message could say the card is hidden.
- **Actual:** Move 200, "Moved X to Done.", card leaves the board, document.activeElement is BODY (Move… and Alt+Right). Drag ends on Board columns region.
- **Reproduced:** 3 of 3
- **Evidence:** evidence/A06/focus-move-dialog.png
  evidence/A06/focus-keyboard.png
  evidence/A06/focus-trace.zip
  evidence/A06/focus.out
  evidence/A06/rel6-trace.zip
  evidence/A06/rel6.out
- **Server log:** POST …/move-card 200; nothing else
- **Workaround:** Tab from the top of the page, or turn the option off
- **Likely cause:** Focus restore targets the moved card, which the refetch removed; no fallback such as #main-content h1.
- **Confidence:** high

### A07b-1 (Minor): A deactivated custom field is still offered as an editable input in the issue's Fields popover; saving a new value fails with a raw message that shows the field's UUID

- **Area:** Issue view › custom fields (ADR 0015 "Deactivation and filtering")
- **Expected:** ADR 0015: a deactivated field keeps its stored value readable and "can be explicitly cleared"; it prevents new
  assignments. The UI should show the value read-only (or offer only clearing) and say the field is inactive.
- **Actual:** The popover offers Yes/No/Not set. Save → PATCH /issues/{id} 422 validation_failed
  fieldErrors [{code:not_applicable, field:"customFields.01a27b68-e71c-..."}]; the popover shows
  "Custom fields.01a27b68-e71c-7503-af40-709bca66c75b was refused (not_applicable). Your fields edit is still here."
  with Try again / Discard my edits; the row shows the unsaved value and "Not saved". Choosing "Not set" (clear)
  works as the ADR says.
- **Reproduced:** 2 of 2 (START-2 → Yes, START-1 → No); clearing 1 of 1 succeeded
- **Evidence:** evidence/A07b/inactive-run.txt, inactive-edit-START-2.png, inactive-edit-START-1.png
- **Server log:** PATCH /api/v2/workspaces/{workspace}/issues/{issue} 422 (request ids 01a27b7a-0548-..., 01a27b7a-267c-...), INFO only
- **Workaround:** Reactivate the field, or only clear it.
- **Likely cause:** apps/web/src/IssueProperties.tsx Fields / CustomFields.tsx FieldInputs render every binding in config.fields without
  checking field.definition.active; the error text falls back to the raw field path.
- **Confidence:** high

### A07b-2 (Minor): Several custom fields can have the same name (also in another letter case), so filters, grouping, project bindings and workflow rules show entries that cannot be told apart

- **Area:** Settings › Types and fields › New field
- **Expected:** A name already used by a field is refused, as for milestones (ADR 0106: names unique in any letter case) and
  project keys/slugs. The field name is the only thing the Filter menu, Group by field, the project's
  "Use X on Task" table and the workflow editor's "X is filled in" rules show.
- **Actual:** All three are created (201); the table lists "QA Dup", "QA Dup", "qa dup". No warning.
  (A double click on Create field does not create a duplicate: only one field from the double click.)
- **Reproduced:** 2 of 2 (UI, API)
- **Evidence:** evidence/A07b/dup-run.txt, dup-field.png
- **Server log:** POST /fields 201, nothing else
- **Workaround:** Rename by hand.
- **Likely cause:** No uniqueness check on field names (migrations 00009 has UNIQUE (org_id, id, kind) only).
- **Confidence:** high

### A08-3 (Minor): After an import, choosing the same file again and pressing Preview shows nothing new: the old result stays, Import is disabled, the same-file notice only appears after reopening

- **Area:** CSV import (web)
- **Steps:** Import a file; choose the same file again; Preview
- **Expected:** New preview with the already-imported notice
- **Actual:** Preview request returns 200 but the page keeps 'Imported n issues' and disables Import
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A08/uirt-repreview.png, after-same.png, after-same-trace.zip, uirt-sameagain.png
- **Server log:** preview 200
- **Workaround:** Reopen Import CSV
- **Likely cause:** apps/web/src/CsvImport.tsx runPreview does not clear result; shown = result ?? preview
- **Confidence:** high

### A10-1 (Minor): A webhook action that runs beside a delay branch is retried by two River jobs at once: the run history counts "attempt 6 of 5", "attempt 8 of 5", the step ends with 9 attempts, and each round sends the webhook twice.

- **Area:** Automation › outbound webhook › retries
- **Steps:** Rule: issue.created → condition → (delay 3s → comment) and (webhook to https://no-such-host-dual.invalid/x); create a matching issue; read runs and river_job
- **Expected:** ADR 0043: one job, 5 attempts, attempt N of 5 with N<=5
- **Actual:** Two jobs (213, 215) for one run both send and count; run shows attempt 8 of 5; fails with step attempts 9
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A10/A10-1-dual-final-runs.json
  evidence/A10/A10-dual-run1-attempt6of5.json
  evidence/A10/A10-ui-dual-attempt-of-5.png
  evidence/A10/A10-1-ui-dual-final.png
  evidence/A10/A10-1-server-log.txt
- **Server log:** Job errored; retrying for job_id 213 and 215 interleaved
- **Workaround:** Do not put a webhook in a branch parallel to a delay
- **Likely cause:** Delay enqueues a second job for the run; step loop treats the waiting webhook step as not started (automation_run.go ~520)
- **Confidence:** high

### A12-2 (Minor): INSTALL says an archive from an earlier 2.x build imports, but the import refuses any archive from another schema version, so old-build archives cannot be imported anywhere.

- **Area:** INSTALL Moving a workspace between servers
- **Steps:** Import 9582543d archives (schema 78) on this build.
- **Expected:** INSTALL: archive from an earlier 2.x build imports too.
- **Actual:** 422 'exported from schema version 78; this server is at 85'.
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A12/import-old-archives.txt
- **Server log:** request lines 422
- **Workaround:** Upgrade source and export again
- **Likely cause:** doc
- **Confidence:** high

### A15-16 (Minor): Board View options and Card properties drop keyboard focus to the page body each time a control is changed, including the new "Also hide those of released milestones" checkbox

- **Area:** Board › View options (ADR 0119 hide released, ADR 0112 hide closed) and Card properties
- **Steps:** 1. Open Demo project › Board. Tab to "View options" and press Enter.
  2. Tab to "Also hide those of released milestones" and press Space (or change "Hide Done and Canceled" with the arrow keys).
  3. Check document.activeElement. Same for Card properties › any switch (e.g. Type) toggled with Space.
- **Expected:** Focus stays on the control just changed, so the user can carry on in the open popover (WCAG 2.4.3; docs/06 focus management).
- **Actual:** The save succeeds (the note "Done and Canceled issues in a released milestone are hidden." / "...closed more than 1 day ago or in a released milestone are hidden." appears), but document.activeElement is <body> while the popover stays open. The next Tab starts at "Skip to content". Seen in all 5 configurations for the checkbox and the select, and at 1280 for the Card properties switch.
- **Reproduced:** 5 of 5 configurations (pr46b.log), card properties 2 of 2 (cardprops.log)
- **Evidence:** evidence/A15/logs/pr46b.log ("after Space" / "after select"), evidence/A15/logs/cardprops.log,
  evidence/A15/pr46/viewopts-released-*.png, evidence/A15/pr46/cardprops-after-toggle-1280.png
- **Server log:** nothing logged (PATCH of the view succeeds)
- **Workaround:** Click back into the popover, or Escape and reopen it.
- **Likely cause:** apps/web/src/ProjectHeader.tsx:136, 146, 179: the select, the new checkbox and the property switches have disabled={busy} while the view saves. A focused control that becomes disabled loses focus to body in Chromium. aria-disabled, or putting focus back once busy clears, would fix it.
- **Confidence:** high

### A15-17 (Minor): Account two-step verification: after "Verify and enable", "I've saved my codes" and "Disable authenticator", keyboard focus drops to the page body

- **Area:** Account › Two-step verification (neighbours of the A15-14 fix, ADR 0102 / 0120)
- **Steps:** 1. /account, type the password into "Password for two-step verification", press Enter on "Set up authenticator" (focus correctly goes to "Verify authenticator code").
  2. Type a valid code and press Enter ("Verify and enable").
  3. On the Recovery codes notice, press Enter on "I've saved my codes".
  4. Type the password again and press Enter on "Disable authenticator".
- **Expected:** Focus moves to the new content or stays on a sensible control: the "Recovery codes" heading or first button after step 2, the "Set up/Disable authenticator" button after steps 3 and 4. This is the A15-14 rule that the fix applied to Set up and Cancel only.
- **Actual:** document.activeElement is <body> after steps 2, 3 and 4. A screen reader user is not told the recovery codes appeared and must Tab from the top of the page.
- **Reproduced:** 2 of 2 runs (totp.log, totp2.log)
- **Evidence:** evidence/A15/logs/totp.log, evidence/A15/logs/totp2.log (no screenshots: they would show the setup key and recovery codes)
- **Server log:** nothing logged
- **Workaround:** Tab from the top.
- **Likely cause:** apps/web/src/Account.tsx: the refocus ref covers only "totp-code" and "totp-setup". The confirm form is replaced by the recovery notice, "I've saved my codes" removes the notice, and disable runs with the form disabled.
- **Confidence:** high

### A15-18 (Minor): Sign-in second step: the authenticator code field is not focused when the step appears, and after a wrong code focus drops to the page body

- **Area:** Sign-in › second step (authenticator / recovery code)
- **Steps:** 1. Enrol an authenticator. In a fresh browser open /login, type email and password, press Enter.
  2. Check focus; type 000000 into "Authenticator code" and press Enter.
- **Expected:** The code field has focus when the step appears (the password field it replaced had it). After a refused code focus stays in, or returns to, the field, and the field is marked aria-invalid with the error tied to it (WCAG 2.4.3, 3.3.1; docs/06 forms).
- **Actual:** Focus is on <body> when the step appears and again after the wrong code. The "That code is not valid." alert is announced (role=alert), but the field has no aria-invalid and no aria-describedby. "Use a recovery code" / "Use an authenticator code" keep focus correctly. Layout and axe are clean at 375, 200% zoom and 1280 dark.
- **Reproduced:** 6 of 6 (3 configurations × 2 runs)
- **Evidence:** evidence/A15/logs/totp.log, totp2.log; evidence/A15/pr46/second-step-*.png, second-step-wrong-*.png
- **Server log:** nothing logged beyond the refused-code request
- **Workaround:** Click or Tab into the field.
- **Likely cause:** The second-step form replaces the password form without focusing its field, and the fieldset is disabled while the code is checked (apps/web/src/Auth.tsx; not traced).
- **Confidence:** high

### A15-19 (Minor): CSV import: choosing a file and pressing Preview drop keyboard focus to the page body

- **Area:** Project › Import CSV (csv=1)
- **Steps:** 1. Open Demo project › Import CSV. Focus "CSV file" and choose a file.
  2. Tab to "Preview" and press Enter.
- **Expected:** Focus stays on the file input after the file is read, and on Preview (or moves to the Preview results) after the preview.
- **Actual:** document.activeElement is <body> after the file is read and again after Preview. The next Tab starts at "Skip to content", so a keyboard user Tabs through the whole page shell and the mapping table to reach "Import N issues". axe passes, and the page fits at 375 and 200% zoom (preview table wraps; no overflow).
- **Reproduced:** 5 of 5 configurations
- **Evidence:** evidence/A15/logs/pr46b.log ("csv after file", "csv after Preview"); evidence/A15/pr46/csv-preview-*.png
- **Server log:** nothing logged
- **Workaround:** Tab from the top.
- **Likely cause:** apps/web/src/CsvImport.tsx:71: <fieldset disabled={action.busy}> wraps the file input and the buttons, so the focused control is disabled while the file is read or previewed.
- **Confidence:** high

### A15-20 (Minor): On a phone, an open automation rule widens the page about 100 px past the screen; Delete and the right edge of the graph and run table need sideways scrolling

- **Area:** Project settings › Automations › open rule (editor, graph, Runs table)
- **Steps:** 1. Create and enable an automation in Demo project (auto.mjs create: issue.created → webhook to an unreachable host), create an issue.
  2. At 375×812 open Settings › Projects › Demo project › Automations, press Open on the rule.
- **Expected:** No horizontal page scroll at 320–375 px (docs/06 responsive rules, ADR 0071; A15-3 fixed the same for Audit log and Backups).
- **Actual:** document scrollWidth 478 at a 375 viewport. div.section-head, div.automation-layout, div.automation-canvas and the Runs table are 455 px wide (right edge 477), and the Save draft…Delete action row is 397 px wide, so "Delete" is cut at the screen edge. The rule panel also starts at x=0 with no left padding. At 640 CSS px (200% zoom) everything fits.
- **Reproduced:** 3 of 3 (auto.mjs twice, auto375.mjs)
- **Evidence:** evidence/A15/pr46/auto-editor-375-light.png, auto-runs-375-dark.png; evidence/A15/logs/auto.log
- **Server log:** nothing logged
- **Workaround:** Scroll sideways, or use a wider screen.
- **Likely cause:** A fixed or min width on the automation layout/canvas (apps/web/src/admin/Automations.tsx and its CSS). Not changed by PR #46, so it was probably already there this morning; this morning's matrix did not open a rule.
- **Confidence:** high

### A15-21 (Minor): Cancelling an automation run from the run history drops keyboard focus to the page body

- **Area:** Project settings › Automations › Runs (run history)
- **Steps:** 1. With a webhook run retrying (A15-20 setup), open the rule and Tab to a run's "Cancel".
  2. Press Enter.
- **Expected:** Focus moves to a sensible place (the row's new status, the next run's Cancel, or the Runs heading) when the pressed button disappears.
- **Actual:** The run is cancelled and its Cancel button is removed; document.activeElement is <body>.
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A15/logs/auto.log ("after Cancel run focus BODY"); evidence/A15/pr46/auto-runs-zoom-light.png
- **Server log:** nothing logged (cancel succeeds)
- **Workaround:** Tab from the top.
- **Likely cause:** apps/web/src/admin/Automations.tsx:544: runs.refetch() re-renders the row without the button and nothing moves focus.
- **Confidence:** high

### A16-1 (Minor): Importing a workspace archive whose source has a service identity fails with 500 the second time on the same server (duplicate placeholder email former-<id>@import.invalid).

- **Area:** Admin > Workspace import
- **Steps:** Export a workspace that has a service identity as archive
  Instance admin imports it: 201
  Import the same archive again with another slug: 500
- **Expected:** A second workspace or a clear 4xx (importWorkspace: every ID is replaced; others become disabled accounts)
- **Actual:** 500 internal; nothing created
- **Reproduced:** 3 of 3
- **Evidence:** evidence/A16/hand/17c-import.log
  evidence/A16/hand/17b-import.log
  evidence/A16/server-logs/import-500.log
  agents/A16/arch/A.zip
  agents/A16/arch/B.zip
- **Server log:** handler error: duplicate key value violates unique constraint "users_email_normalized_key" (SQLSTATE 23505) request_id 01a27b19-c63a-7dab-8122-473a0c07d4ac
- **Workaround:** none known via API
- **Likely cause:** tenancy/import.go ~368-381: service-identity placeholder former-<id>@import.invalid always inserted, never looked up
- **Confidence:** high

### A17-1 (Minor): If a colleague saves the description while you have clicked into it but not typed yet, the live update drops focus to the page and everything you type next is silently lost.

- **Area:** Issue view › description › live update
- **Steps:** 1. Mason and Alex open SCHOTY-51. 2. Both click into the description; Mason does not type. 3. Alex appends text, Tab (PATCH 200). 4. Mason types and presses Tab.
- **Expected:** Mason's editor takes Alex's text and keeps focus, so his typing lands; with local changes the 412 banner applies (works).
- **Actual:** activeElement becomes BODY; Mason's keystrokes produce no text and no PATCH; no message.
- **Reproduced:** 2 of 2 (control with prior typing: banner shown, text kept)
- **Evidence:** evidence/A17/shots/s48-02-mason-conflict.png
  evidence/A17/shots/s49-01-focus-only-typed.png
  evidence/A17/shots/s49-02-focus-only-after-tab.png
  evidence/A17/shots/s49b-02-typed-first-after-tab.png
  agents/A17/s49-conflict2.mjs
- **Server log:** nothing logged for Mason
- **Workaround:** Click into the description again
- **Likely cause:** Editor re-created or reset without restoring selection on live update when it has no local changes
- **Confidence:** high

### O-1 (Minor): The image does not build from a Windows clone with core.autocrlf=true: shell scripts are checked out with CRLF and the repository has no .gitattributes.

- **Area:** Build on Windows
- **Steps:** Clone on Windows with Git's default autocrlf=true; docker build -f deploy/Dockerfile .
- **Expected:** Image builds (INSTALL).
- **Actual:** deploy/install-pnpm.sh: set: line 4: illegal option -; exit code 2.
- **Reproduced:** 1 of 1; builds after an LF checkout
- **Evidence:** preflight/build.log history; orchestrator notes
- **Workaround:** Check out with core.autocrlf=false.
- **Confidence:** high

### A00-1 (Polish): deploy/upgrade-test.sh fails when run directly because the old version's setup creates no workspace unless SCHOTY_SEED_STARTER=true is in the environment (Taskfile.yml sets it globally; the script does not)

- **Area:** Developer tooling > test-upgrade
- **Steps:** 1. Without go-task and with no SCHOTY_SEED_STARTER, run SCHOTY_UPGRADE_FROM=9582543 ./deploy/upgrade-test.sh from WT. 2. Repeat with SCHOTY_SEED_STARTER=true.
- **Expected:** The script passes on its own, like deploy/test-client-auth.sh and deploy/test-plugin.sh, which export SCHOTY_SEED_STARTER=true themselves.
- **Actual:** Step 1 fails at 'old version: install, set up, write data, back up' with IndexError: list index out of range on d['items'][0] of GET /api/v2/workspaces, exit 1. Step 2: PASS (78 -> 85).
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A00/test-upgrade-noseed-1.log
  evidence/A00/test-upgrade-noseed-2.log
  evidence/A00/test-upgrade.log
- **Server log:** nothing failing: setup 201, workspaces 200 with empty list (no starter seed, compose.yaml default false)
- **Workaround:** export SCHOTY_SEED_STARTER=true or run via task test-upgrade
- **Likely cause:** deploy/upgrade-test.sh lacks export SCHOTY_SEED_STARTER=true (compare deploy/test-plugin.sh:13-15); deploy/ unchanged since 9582543
- **Confidence:** high

### A01-14 (Polish): The password maximum is counted in bytes while the message says 256 characters; the contract says maxLength 1024 for admin set password.

- **Area:** Password policy / contract
- **Steps:** PUT /me/password with 129 x "щ" (258 bytes) -> 422 "Use 12 to 256 characters."
  128 x "щ" -> 204
  Admin set with 65 emoji -> 422
- **Expected:** ADR 0008: 12-256 characters
- **Actual:** Max is counted with len(pw) (bytes)
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A01/blank-invisible.txt
- **Server log:** nothing logged
- **Workaround:** use a shorter password
- **Likely cause:** identity/password.go:39; openapi.yaml /admin/users/{user}/password
- **Confidence:** high

### A01-15 (Polish): The ADR 0120 warning about being signed out is missing beside Add passkey, and still shows beside Set up authenticator when a passkey already exists.

- **Area:** Account > Two-step / Passkeys
- **Steps:** Person without factors, second session open
  Add passkey: no note; the other session gets 401; page says only "Passkey added."
  With the passkey, the authenticator note still says turning it on signs you out
- **Expected:** ADR 0120 point 4: Account says so
- **Actual:** Note shown on TOTP state only
- **Reproduced:** 1 of 1 (step 4 from code)
- **Evidence:** evidence/A01/passkey-added.png, passkey-session.png
- **Server log:** nothing logged
- **Workaround:** none needed
- **Likely cause:** apps/web/src/Account.tsx:127
- **Confidence:** medium

### A02-13 (Polish): The hint 'Turning it on signs you out of your other sessions.' is shown to an account that already has a passkey, where enrolling the authenticator signs nothing out.

- **Area:** Account › Two-step verification (ADR 0120 §4)
- **Steps:** 1. Member adds first passkey. 2. Password sign-in elsewhere (full session). 3. Account shows the hint; enrol TOTP. 4. GET /me from step 2.
- **Expected:** Hint only when the authenticator would be the first factor (ADR 0120 §4).
- **Actual:** Hint shown; password session still 200 after enrolling.
- **Reproduced:** 2/2
- **Evidence:** evidence/A02/ui-05-hint-passkey-only.png, ui-05b-hint-passkey-only-carol.png, adr0120-ui-repro.txt
- **Server log:** nothing logged
- **Likely cause:** apps/web/src/Account.tsx:127 ignores security.passkeys
- **Confidence:** high

### A02-14 (Polish): 'Sign out all other sessions' reports a count that includes hidden half-finished sign-ins (2 listed, 'Signed out of 5 other sessions.').

- **Area:** Account › Sessions (ADR 0120 §2)
- **Steps:** 1. bob with 2 other full sessions and 3 pending sign-ins. 2. Account › Sessions › Sign out all other sessions.
- **Expected:** Count matching what the person could see, or explained.
- **Actual:** Signed out of 5 other sessions. with 2 listed.
- **Reproduced:** 2/2
- **Evidence:** evidence/A02/ui-06-revoke-count-1.png, ui-06-revoke-count-2.png, adr0120-revoke-count.txt
- **Server log:** nothing logged
- **Likely cause:** revoke-others counts mfa_pending rows; Account.tsx:216
- **Confidence:** high

### A02-15 (Polish): Renaming a passkey to only white space is accepted (204) and clears the name; the A02-10 fix covers missing, null and over-long names only.

- **Area:** Passkeys › rename API (A02-10 fix)
- **Steps:** PATCH /me/passkeys/{id} {"name":"   "}; GET /me/passkeys.
- **Expected:** 422 like {} and null.
- **Actual:** 204; stored name "" (UI shows 'Passkey').
- **Reproduced:** 3/3
- **Evidence:** evidence/A02/adr0120-ui.txt
- **Server log:** nothing logged
- **Workaround:** rename again
- **Likely cause:** apps/server/internal/httpserver/account_security.go:50 checks nil and >100 only
- **Confidence:** high

### A03-19 (Polish): An issue in an archived project shows "Project —" and nothing says the project is archived or that the issue is read-only.

- **Area:** Issue view › archived project
- **Steps:** 1. Owner creates workspace-visible project OPEN with issue OPEN-1. 2. Settings › Projects › OPEN › Archive project. 3. Open /?workspace=<ws>&issue=OPEN-1 as owner and as a member.
- **Expected:** ADR 0009/0011: archived projects stay readable with mutation suspended; the issue view should still name the project and explain the read-only state.
- **Actual:** Details panel shows "Project —" (before archiving: "Project Open P"); edit controls and comment box are gone but no text mentions archiving; restoring brings the project name back.
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A03/25-dave-archived-issue.png
  evidence/A03/26-ada-archived-issue.png
- **Server log:** nothing logged
- **Workaround:** Settings › Projects archived filter
- **Likely cause:** Issue view resolves the project name from the active project list, which excludes archived projects.
- **Confidence:** medium

### A04-1 (Polish): The Move to project dialog says the destination follows "the same workflow as now" when it is bound to a different version of that workflow, which is the case where ADR 0114 does check the rules, and the move is then refused.

- **Area:** Issue view › Move to project (ADR 0114)
- **Steps:** 1. Closed workflow Gated; GATE Task bound to v2, GATC Task to v1. 2. Owner puts a GATE issue in Done via manager-only Fast-track. 3. Contributor opens it, … › Move to project…, picks GATC.
- **Expected:** ADR 0114 §4 exempts only the same workflow AND version; the note should not call a different version 'the same workflow as now'.
- **Actual:** Note: "It follows GATC's Task workflow (the same workflow as now) and keeps the status Done." Button enabled; click gives the refusal alert "GATC's Task workflow doesn't let GATE-21 arrive in Done: your role may not make this change; a required field is empty. …". Server behaviour correct.
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A04/ui-move-v2-to-v1.png
  evidence/A04/ui-move-v2-to-v1-2.png
  evidence/A04/ui-move-same-version.png
  evidence/A04/ui-move-same-version-2.png
- **Server log:** nothing logged
- **Workaround:** Not needed; the refusal text explains what to do.
- **Likely cause:** apps/web/src/IssueMenu.tsx:465 sameWorkflow compares workflowId only, not workflowVersion.
- **Confidence:** high

### A05-23 (Polish): A pasted table cell with colspan over 100 turns into a one-cell row above a row of 200 empty cells.

- **Area:** Editor › paste › table
- **Steps:** Paste `<table><tr><td colspan="200">wide cell</td></tr><tr><td>r</td></tr></table>` into a description, comment or New issue.
- **Expected:** ADR 0117: a span over 100 is left out, so the cell becomes an ordinary cell and the table stays its pasted size.
- **Actual:** The editor first fills row 2 to 200 cells to match the span, and the span is dropped only on save. The stored table has row 1 with 1 cell and row 2 with 200 cells (201 tableCells, about 200 empty paragraphs). It saves and reloads stably, but the table is mangled.
- **Reproduced:** 3 of 3 (description, comment, New issue in the extHTML paste)
- **Evidence:** evidence/A05/paste-extHTML-d1.json, paste-extHTML-comment-stored.json, paste-extHTML-newissue-stored.json
- **Server log:** nothing logged
- **Likely cause:** packages/editor/src/document.ts `storable` drops colspan > 100 after Tiptap's table normalisation has already widened the other rows. Clamp the span to 100 (or 1) at parse time instead.
- **Confidence:** medium

### A07-3 (Polish): A move refused because the status sits behind an approval gives no reason: failedRules is empty and the dialog says only "doesn't let OPS-5 arrive in Done"

- **Area:** Move to project dialog (ADR 0114 §3)
- **Steps:** 1. As Cora, OPS-5 in Done (built-in) › Move to project… › Starter › Move to START.
- **Expected:** ADR 0114 §3 says failedRules is empty "when no defined transition leads there". Here Complete leads to Done;
  the real reason is the approval on Start (todo→active), which no move can meet (§1).
- **Actual:** 422 move_status_unreachable with no failedRules; the alert reads "START's Task workflow doesn't let OPS-5
  arrive in Done. Change its status here first, then move it and continue with START's transitions." The
  field-required case is explained well ("...arrive in Done: a required field is empty.").
- **Reproduced:** 3 of 3 (API Done and Canceled, web Done and Canceled)
- **Evidence:** evidence/A07/ui-move.txt, evidence/A07/ui-move-1.png, ui-move-2.png, ui-move-3.png, evidence/A07/move-attacks.txt
- **Server log:** nothing logged (422)
- **Workaround:** None needed; the advice in the message is right.
- **Likely cause:** checkArrival collects failed kinds only on edges into the target status from statuses the walk reached;
  an unreached intermediate status (behind approvals) contributes nothing.
- **Confidence:** high

### A07b-3 (Polish): Workflow publication preview blocks publishing with "1 project types don’t have the fields these rules need." without naming the project, type or field

- **Area:** Settings › Workflows › Preview and publish
- **Expected:** The preview tells the admin what to fix: which project/type lacks which field, as the API already returns it.
- **Actual:** "1 project types don’t have the fields these rules need." and "1 required-field rules change.", Publish disabled.
  The preview response has incompatibleBindings [{projectId: START's id, type:"bug"}] and changedRequiredFields
  [field id], but neither is shown. Grammar: "1 project types don’t". After binding QA Short to START/Bug in
  Settings › Projects, the preview clears and v2 publishes.
- **Reproduced:** 2 of 2 (QA Short on Complete, QA Long on Cancel)
- **Evidence:** evidence/A07b/wf2-preview-mapped.png, wf3-incompatible.png, wf-incompatible-run.txt (API body, token redacted)
- **Server log:** POST .../preview 200
- **Workaround:** Guess from the rule which type lacks the field; bind it in Settings › Projects.
- **Likely cause:** apps/web/src/admin/Workflows.tsx Publication: shows only incompatibleBindings.length.
- **Confidence:** high

### A07b-4 (Polish): After a workflow is published, its page shows no statuses, transitions or earlier versions, yet the notes there refer to "transitions below"

- **Area:** Settings › Workflows › a published workflow (ADR 0017 versions; ADR 0114 §8 note)
- **Expected:** The admin can read what version 1 (and earlier versions) contain, since the note tells them to judge the
  transitions; ADR 0017 keeps versions.
- **Actual:** The page shows "Published version 1 · draft revision 3", the Open transitions checkbox ("Where a transition
  below joins two statuses…"), the ADR 0114 §8 note ("…statuses that no transition below joins…") and only an
  "Edit a new draft" button. Nothing is below. The only way to see the published transitions is to start a new
  draft (which creates a draft) or the API (GET /workflows/{id}/versions). Same after version 2.
- **Reproduced:** 2 of 2 (after v1 and v2)
- **Evidence:** evidence/A07b/wf-published1.png, wf2-published.png
- **Server log:** nothing relevant
- **Workaround:** Edit a new draft to look, or read versions through the API.
- **Confidence:** high

### A08-4 (Polish): Release dialog reads '1 issue is not done. They stay in the milestone and are listed as not included.'

- **Area:** Milestones › Release dialog
- **Steps:** Milestone with one open issue; Release…
- **Expected:** 'It stays … is listed'
- **Actual:** Plural verb after a singular count
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A08/release-dialog-3.png
- **Server log:** nothing logged
- **Workaround:** none
- **Likely cause:** apps/web/src/Milestones.tsx:135
- **Confidence:** high

### A08-5 (Polish): A recurring rule shows 'Every day at 08:00 (Europe/Berlin)' next to an unlabelled 'Next: 2026-12-16 01:00' in the display zone

- **Area:** Settings › Recurring issues
- **Steps:** Daily 08:00 Europe/Berlin rule, display zone UTC-6
- **Expected:** The two times are easy to relate, or the zone is named
- **Actual:** 'Next: 2026-12-16 01:00' with no zone
- **Reproduced:** 1 of 1
- **Evidence:** evidence/A08/tour-settings-gc.png, rec-create.json
- **Server log:** nothing logged
- **Workaround:** none
- **Likely cause:** formatStamp uses the display zone without naming it
- **Confidence:** medium

### A08-6 (Polish): A CSV row error for a label the importer may not create says unknown_label without naming the label, once per label, so a row with several labels does not tell which one failed

- **Area:** CSV import › row errors (contributor)
- **Steps:** As a project contributor preview a row with Labels "backend,nope-label"
- **Expected:** Each error carries its value, as unknown_parent, unknown_milestone and unknown_type do
- **Actual:** errors: [{code: unknown_label, field: labels}, {code: unknown_label, field: labels}] without value
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A08/perm-unknown-label.json
- **Server log:** nothing logged
- **Workaround:** Check labels one by one
- **Likely cause:** tenancy/csv_import.go:396 fail(api.CsvImportFieldLabels, "unknown_label") passes no value
- **Confidence:** high

### A10-2 (Polish): A run that is canceled while its webhook is being retried still lists the step as "out: waiting" with the old error in the run history.

- **Area:** Automation › run history › cancel
- **Steps:** Cancel (API or UI) or disable the rule while a webhook step is being retried
- **Expected:** No step shown as waiting on a canceled run
- **Actual:** Run Canceled; Steps column out: waiting (attempts frozen); Retry refused 409
- **Reproduced:** 3 of 3
- **Evidence:** evidence/A10/A10-ui-cancel-after.png
  evidence/A10/A10-7retest-unreach-final.json
  evidence/A10/A10-disabled-mid-retry-runs.json
- **Server log:** nothing logged
- **Workaround:** none needed
- **Likely cause:** Known in fix2/notes/f2.md; cancel does not close waiting steps
- **Confidence:** high

### A11-1 (Polish): An agent event with an unknown stageId is refused with "Check the issue fields." although no issue field is involved

- **Area:** Agents › report_agent_run (MCP) and POST …/agent-runs/{run}/events (REST)
- **Steps:** 1. Agent service identity token (agent, mcp, issues:read, issues:write); a Triage run queued and claimed.
  2. MCP tools/call report_agent_run {"runId":…,"fence":1,"leaseSecret":…,"seq":1,"stageId":"nope","stageState":"running"}.
  3. The same body on REST POST /workspaces/{w}/agent-runs/{run}/events.
- **Expected:** A title about the run, such as "Check the run event." or "The pipeline has no stage nope."; the field error is right.
- **Actual:** MCP: "Check the issue fields. (validation_failed, 422); stageId: not_found". REST: 422 {"code":"validation_failed","title":"Check the issue fields.","fieldErrors":[{"code":"not_found","field":"stageId"}]}.
  An agent author reading the text looks for an issue field.
- **Reproduced:** 2 of 2 (two runs)
- **Evidence:** evidence/A11/mcp/agent-tools.txt, evidence/A11/mcp/stage-wording.txt
- **Server log:** nothing logged beyond the request line
- **Workaround:** Read fieldErrors / the "stageId: not_found" suffix.
- **Likely cause:** apps/server/internal/httpserver/issues.go:53, the shared field-problem helper with the issue wording, is used for agent events too.
- **Confidence:** high

### A12-3 (Polish): Missing/self/cycle parent archives are refused with 'a issue_aliases row does not fit this workspace (23503)' instead of ADR 0116's 'refers to a parent the archive does not contain'.

- **Area:** POST /workspaces/import error text
- **Steps:** Edit an archive so an issue's parent is absent, itself, or a cycle; import.
- **Expected:** ADR 0116 §2 message.
- **Actual:** issue_aliases 23503 message; nothing created.
- **Reproduced:** 3 of 3
- **Evidence:** evidence/A12/import-variants.txt
  evidence/A12/mkzip.py
- **Server log:** request lines only
- **Likely cause:** import.go:573 waiting check runs after issue_aliases inserts
- **Confidence:** high

### A16-2 (Polish): Archive with an issue parent missing from the archive (foreign, self, cycle) is refused with an issue_aliases constraint message instead of ADR 0116's 'refers to a parent the archive does not contain'.

- **Area:** Admin > Workspace import (ADR 0116 §2)
- **Steps:** Export A as archive
  Set an issue's parent_id to B's issue id, itself, or a cycle
  Import as instance admin
- **Expected:** 422 with 'a … row refers to a parent the archive does not contain'
- **Actual:** 422 invalid_archive 'a issue_aliases row does not fit this workspace: constraint check failed (23503)'; refusal itself correct
- **Reproduced:** 3 of 3
- **Evidence:** evidence/A16/hand/17b-import.log
  agents/A16/arch/b-parent-B.zip
  agents/A16/arch/c-self.zip
  agents/A16/arch/d-cycle.zip
- **Server log:** nothing beyond 422 request lines
- **Workaround:** n/a
- **Likely cause:** waiting-row check runs at archive end, after issue_aliases already references the waiting issue
- **Confidence:** high

### A17-2 (Polish): Workspace export (Settings › Data) and import (Settings › Backups and import) are on different tabs; the import text does not say where to export.

- **Area:** Settings › Backups and import / Data
- **Steps:** 1. As owner look for workspace export. 2. Open Backups and import.
- **Expected:** Export next to Import or a pointer.
- **Actual:** Download archive only under Data.
- **Reproduced:** 1 of 1
- **Evidence:** evidence/A17/shots/s42-01-backups.png
  evidence/A17/shots/s43-01-data.png
- **Server log:** n/a
- **Workaround:** Settings › Data › Download archive
- **Confidence:** medium

### A01-13 (Question): A password made only of invisible characters (12 x U+200B or U+FEFF) is accepted everywhere a password is set.

- **Area:** Password policy (ADR 0120)
- **Steps:** Admin PUT /admin/users/{u}/password with 12 x U+200B -> 204
  Login with it -> 200
  PUT /me/password to 12 x U+FEFF -> 204
- **Expected:** ADR 0120 trims Unicode White_Space only; these are not White_Space, so it is per the letter, but the ADR reason applies
- **Actual:** Accepted
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A01/blank-invisible.txt
- **Server log:** nothing logged
- **Workaround:** none needed
- **Likely cause:** identity/password.go:42 strings.TrimSpace
- **Confidence:** high

### A02-16 (Question): A password of twelve invisible non-white-space characters (U+200B, U+FEFF, U+180E, U+3164, U+2800) is accepted wherever a password is set.

- **Area:** Passwords (ADR 0120 §5)
- **Steps:** PUT /me/password, PUT /admin/users/{u}/password, POST /auth/password-reset with U+200B x 12.
- **Expected:** ADR 0120 refuses only Unicode white space; owner's call.
- **Actual:** 204 on change, admin set, reset; sign-in works. All White_Space variants give 422 blank on all six surfaces.
- **Reproduced:** 3 surfaces
- **Evidence:** evidence/A02/adr0120-blank-passwords.txt, ui-02-blank-password.png
- **Server log:** nothing logged
- **Confidence:** high

### A07-2 (Question): Between two projects on the same workflow version, a move ignores the mover's role in the destination: a manager of one project can land an issue in Canceled in a project where only managers may cancel and they are a contributor

- **Area:** Workflows › rules (ADR 0114 §1 and §4)
- **Steps:** 1. LABC/Task bound to Gated v1 (as in A07-1). Cora: manager of LABC, contributor of START. Dan: contributor on LABC.
  2. As Cora: create LABC-2, Plan → To do; Dan approves; Start → In progress; Cancel (role manager) → 200.
  3. As Cora: POST /issues/LABC-2/move {projectId: START} → 200, START-15, status canceled.
  4. For comparison, Cora on a START issue in In progress: transition to canceled → 422 transition_unavailable, failedRules ["role"].
- **Expected:** ADR 0114 §1 lists "the mover's role in the destination project" as an input; §4 exempts same-version moves
  on the ground that the issue "reached it under the same rules". The role rule is per project, so the
  premise does not hold for role conditions (nor for approvals, which were given by another project's people).
- **Actual:** START-15 (and START-5 earlier) sit in Canceled in START, put there by a START contributor.
- **Reproduced:** 2 of 2 (LAB-3 → START-5, LABC-2 → START-15)
- **Evidence:** evidence/A07/move-attacks-2.txt (attack C), evidence/A07/role-repro-2.txt
- **Server log:** nothing logged beyond 200s
- **Workaround:** As A07-1.
- **Likely cause:** Same exemption as A07-1. Chosen in ADR 0114 §4, hence Question; the owner may not expect it.
- **Confidence:** high

### A07b-5 (Question): Custom fields cannot be deleted, only deactivated; their values stay on issues

- **Area:** Settings › Types and fields
- **Steps:** Settings › Types and fields › Edit <field>: the dialog has name, kind, bounds/choices and Active; the API has
  no DELETE on /fields/{field}.
- **Expected:** Plan item "delete with values present". ADR 0015 chose deactivation (values preserved, readable, clearable,
  excluded from filters and defaults), so this is by design.
- **Actual:** Deactivated QA Bool: shown "Inactive", gone from the Filter menu and Group by, value still shown on START-1,
  clearable (see A07b-1 for editing). A test field such as "QA Dup" stays in the list forever.
- **Reproduced:** 1 of 1
- **Evidence:** evidence/A07b/f2-final.png, misc-run.txt
- **Server log:** nothing
- **Workaround:** Deactivate and rename.
- **Confidence:** high

### A07b-6 (Question): The Approvals page lists issues to the person who will perform the transition, whose approval never counts for their own move; "Approve" is offered on issues that need no approval

- **Area:** Approvals page "Issues waiting for your approval" (ADR 0113), issue "…" menu (ADR 0055)
- **Expected:** ADR 0113 §2 says the list does not weigh who will perform the transition, and ADR 0055 counts only approvers
  other than the actor, so this is as designed; it may surprise a home lab owner who is usually both creator
  and mover.
- **Actual:** As above. The core flow works: Dan sees both on Approvals, Approve START-7 removes it from his list, the issue
  shows "Approvals: Dan", Cora can then Start it. Dan's Approve then Withdraw approval on START-8 removes the row
  and puts START-8 back on his list; Cora is still blocked.
- **Reproduced:** 2 of 2 (START-7, START-8)
- **Evidence:** evidence/A07b/approvals-run.txt, approvals-run2.txt, appr-*.png, appr2-*.png
- **Server log:** POST .../transition 422 (expected), approvals 200
- **Confidence:** high

### A08-1 (Question): Export then import adds a leading apostrophe to descriptions starting with a bullet list, mention, =, +, @ (and to such titles)

- **Area:** CSV round trip / formula guard
- **Steps:** Description starting with a bullet list or a mention; export the view as CSV; import into another project
- **Expected:** ADR 0118 §1: text comes back as exported; docs/20 documents that the guard apostrophe is kept
- **Actual:** Imported descriptions read "'- one" and "'@Workspace Owner ..."; titles "'=...", "'-1...", "'@..."; does not compound
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A08/rt-compare.txt, rt-export1..3.csv, ui-export.csv
- **Server log:** nothing logged
- **Workaround:** Remove the leading apostrophe before import
- **Likely cause:** tenancy/csv_parse.go csvCell guard; importer does not strip it
- **Confidence:** high

### A08-2 (Question): CSV round trip drops link addresses; mentions and issue references become plain text

- **Area:** CSV export description (ADR 0118 §1)
- **Steps:** Description with a link, a mention and an issue reference; export, import
- **Expected:** ADR chose to drop formatting; the link URL is content
- **Actual:** "See the docs now" (URL lost); "@Workspace Owner" and "DEMO-1" as plain text
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A08/rt-compare.txt
- **Server log:** nothing logged
- **Workaround:** Organization export or issue Markdown export
- **Likely cause:** richtext.PlainText ignores marks
- **Confidence:** high

### A10-3 (Question): A webhook destination that answers 404 or 400 is retried 5 times over about 6 minutes, like a destination that cannot be reached.

- **Area:** Automation › outbound webhook
- **Steps:** Webhook to https://httpbin.org/status/404; create matching issue
- **Expected:** ADR 0043 retries transport errors; 4xx unspecified
- **Actual:** attempt N of 5 … HTTP 404; retrying; fails after 5th
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A10/A10-404-retried-runs.json
- **Server log:** WARN automation webhook failed … HTTP 404
- **Likely cause:** sendWebhook treats every non-2xx as retryable
- **Confidence:** high

### A13-1 (Question): Sessions that completed a TOTP second step before the upgrade are still labelled "with password" after it; only new sign-ins record totp.

- **Area:** Upgrade > 00085 / ADR 0120; Account > Sessions
- **Steps:** Old build: member enrols TOTP, signs in with password+TOTP. Upgrade. Sign in again with TOTP. GET /me/sessions.
- **Expected:** ADR 0120 sets totp from now on; no backfill promised.
- **Actual:** Pre-upgrade TOTP session shows authMethod password; new one shows totp.
- **Reproduced:** 2 of 2
- **Evidence:** evidence/A13/sessions-13.txt
  evidence/A13/b9582/sessions.txt
- **Server log:** nothing logged
- **Workaround:** none needed
- **Likely cause:** 00085 widens CHECK only, no backfill from mfa.verified audit rows
- **Confidence:** high

### A14-Q1 (Question): Another person's edits now reach an open board up to about 1.3 s later than this morning, because event refetches are coalesced to one per second (A08-2)

- **Area:** Real time › board refresh after a remote edit, through Traefik
- **Steps:** Open the LARGE board in one browser
  Rename three cards in a row via API PATCH from another session
  Time until each new title shows
- **Expected:** Delay by design: A08-2 coalescer, apps/web/src/realtime.tsx:43 COALESCE_MS=1000
- **Actual:** 213/1337/827, 321/841/1354, 323/1351/824 ms (morning 96-208 ms); raw stream event 92-140 ms after write
- **Reproduced:** 3 of 3
- **Evidence:** evidence/A14/realtime-browser.txt
  evidence/A14/ws-soak.log
- **Server log:** not available (no access)
- **Workaround:** none needed
- **Likely cause:** Deliberate coalescing of event-driven refetches (fix A08-2)
- **Confidence:** high

### A17-3 (Question): New labels default to the first project, not the workspace, so labels meant for every project are project labels.

- **Area:** Labels › New label
- **Steps:** 1. Labels page, add label with In left as is. 2. New project; CSV preview of SCHOTY export.
- **Expected:** Unclear; Workspace option is listed first.
- **Actual:** All 8 labels have project_id SCHOTY; second project preview says 'Creates labels board'.
- **Reproduced:** 1 of 1
- **Evidence:** evidence/A17/shots/s06-01-labels-added.png
  evidence/A17/shots/s46-01-roundtrip-preview.png
- **Server log:** n/a
- **Workaround:** Pick Workspace (every project)
- **Likely cause:** WorkspaceIssues.tsx useState(projects[0]?.id)
- **Confidence:** medium

### A17-4 (Question): The Issues page has no Export CSV; the owner must save a view first.

- **Area:** Issues › Export CSV
- **Steps:** 1. Project › Issues: look for export. 2. Save as view… › Export CSV.
- **Expected:** Documented in INSTALL.md (saved views); owner may look on Issues first.
- **Actual:** Export only on saved view; export worked, descriptions without backslashes (ADR 0118).
- **Reproduced:** 1 of 1
- **Evidence:** evidence/A17/shots/s45-01-view.png
  evidence/A17/export/All SCHOTY issues.csv
- **Server log:** n/a
- **Workaround:** Save a view
- **Confidence:** high
