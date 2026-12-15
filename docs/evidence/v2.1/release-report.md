# Schoty v2.1.0 — release report (prepared, not released)

Date: 2026-12-11. Prepared by Claude Code (docs/28-v2.1.md, task V21-8). The operator approved every v2.1 decision through V21-8 and asked for the work staged on a pull request: "Don't release. Just get everything staged on a PR." Merging, the `release/2.1.0` branch, the tag, the image publish and the GitHub release are **not done** and need the operator.

**Verdict: v2.1.0 ready for review.** Every gate run on `244e0d1` exited 0. X01–X07 pass on the web client, with the X02 exception the plan records.

## Scope delivered

| Task | Delivered | Commit |
|---|---|---|
| V21-0 Plan | ADR 0084, docs/28-v2.1.md, comparison note, iOS change freeze in AGENTS.md | `2324ce3`, `86262c7` |
| V21-1 Canvas and tokens | `--divider` token; grey page with one white content panel; region lines faint, input edges keep 3:1 | `003b258` |
| V21-2 Short top bar | Account menu (Account and security, Theme, Commands, Sign out); workspace switcher in the sidebar; shared `Menu` | `4cf3f64` |
| V21-3 Project toolbar | Trash and Import CSV in the project "…" menu; one toolbar (Filter, View options, primary action); board actions in the board "…" menu | `e861669` |
| V21-4 Shared issue rows | `IssueRows.tsx`: no header row, set properties only, status groups with counts, collapse and "+" quick add; `group=none`, `display=table` | `5ebf280` |
| V21-5 Backlog as an Issues mode | All · Active · Backlog (`mode=`); Backlog tab removed, `tab=backlog` lands in Backlog mode; Epic chip; epic children as rows | `346916e` |
| V21-6 Board cards | No status lozenge inside its column; key and parent on top; set properties as chips | `050afa2` |
| V21-7 Read-first issue view | Description as text until edited; Add child issue / Add relation / Attach files / Comment open in place; properties as label/value rows | `a13cfb2` |
| V21-8 Release prep | Versions 2.1.0 (server, image, web); COMPATIBILITY "Schoty 2.1"; review fixes; this report | `ee06148`, `ed9cea3`, `244e0d1` |

## Build identity

| Item | Value |
|---|---|
| Commit tested | `244e0d1` (branch `v21-8-release-prep`, on top of `develop` `ef36e2e`) |
| Toolchain | Go 1.27.5 (`GOTOOLCHAIN`; host default 1.27.4), Node 26.14.0, pnpm 11.10.0, go-task 3.55.0, Docker 29.10.1; Apple M4, macOS 27.3 |
| Contract, migrations, server | Unchanged since `v2.0.0`: `git diff --exit-code v2.0.0 -- packages/api-contract apps/server/internal/db/migrations apps/server/internal/db/sqlcdb packages/sdk-typescript/src packages/sdk-swift apps/ios` exits 0 |
| ADRs | 0084 quiet chrome (supersedes parts of 0072, 0073, 0083) |
| Versions | Server and Compose image default 2.1.0, `apps/web` 2.1.0. iOS stays 2.0.0 (200): the iOS app is frozen (AGENTS.md) |
| Size | 81 files, +2748 / −901 since `ef36e2e` |

## Test commands

All run on `244e0d1` with `GOTOOLCHAIN=go1.27.5 SCHOTY_FAKEGIT_PORT=18190`, under `caffeinate -dims` (an earlier e2e run failed only because the Mac slept mid-run). Logs: `.build/v21-*.log`.

| Command | Exit | Result |
|---|---|---|
| `task lint` | 0 | gofmt, go vet, typecheck, eslint |
| `task test-unit` | 0 | |
| `go test ./internal/api/...` and `pnpm --filter @schoty/sdk test` (Go and TypeScript contract) | 0 | |
| `pnpm -C packages/design-tokens test` | 0 | 14 passed |
| `pnpm -C apps/web test` | 0 | 72 passed |
| `task check-licenses` | 0 | |
| `task test-integration` | 0 | 410 passed, 0 failed |
| `task test-agent` | 0 | |
| `task test-e2e` | 0 | 82 passed |
| `task build` | 0 | |
| `task compose-smoke` | 0 | added after CI caught the 2.0.0 default in `deploy/compose-smoke.sh` (fixed) |
| `task scan` | 0 | govulncheck (server, agent) and `pnpm audit`: no vulnerabilities |
| contract/migration/iOS diff (above) | 0 | no diff |

**Not run, on purpose (iOS change freeze):** `task test-ios`, `task test-ios-product`, the Swift contract tests (`swift test` in `packages/sdk-swift`) and `task check-generated` (it regenerates into `apps/ios/Resources/Editor`). So `task verify` was not run as one command; every other step of it is in the table. Not needed for a web-only release: `task test-upgrade-matrix` (no migration since 2.0.0).

## Review

An independent read-only reviewer checked the whole web diff against ADR 0084 and docs/28. It found eight issues; seven were fixed in `ed9cea3` with Playwright coverage, one was a plan wording fix:

| ID | Finding | Fix |
|---|---|---|
| F1 | An Epic-only filter offered "Save to view" and saved the epic into the shared default board | Save ignores the Epic chip |
| F2 | Board actions moved into the "…" menu were missing from ⌘K | The open board's menu items appear in ⌘K under "This board" |
| F3 | Escape discarded a typed comment | Escape closes only an empty box |
| F4 | Closing the custom-fields popover lost typed values | Edits kept, rows marked "Not saved", Discard added |
| F5 | Quick add to Canceled could walk through Done | Done/Canceled only by a direct transition; Canceled has no intermediate steps |
| F6 | Group counts covered only loaded pages | True per-status counts when the list is partial |
| F7 | 2.0 Issues links without `group=` now open grouped | Accepted (V21-4); X02 and COMPATIBILITY say so |
| F8 | The property panel wrote "No priority" | Empty with "Set priority" placeholder |

## Acceptance (docs/28, gates X01–X07)

| ID | Result | Evidence |
|---|---|---|
| X01 Nothing lost | Pass | Moved controls reachable from menus and ⌘K (`v21.spec.ts` V21-2, V21-3, V21-8). Accepted renames: the account link is "Account and security"; "Link to this board" is "Copy link to this board"; "Set parent…" moved to the issue "…" menu |
| X02 Links | Pass, with the recorded exception | `tab=backlog`, `filter=`, `sort=`, `group=`, `columns=`, `epic=`, `issue=`, `trash=1`, `csv=1` tests in `v21.spec.ts`; missing `group=` now means status grouping |
| X03 Quiet at rest | Pass | Baselines `shell`, `list-*`, `board*`, `issue-view-*`; no "No priority"/"—" text. The issue title stays a heading-styled field, and "Download as Markdown" and "Move to trash…" stay at the foot of the issue view (buttons, not inputs) |
| X04 Status once | Pass | Cards and grouped rows show the icon only, with status in the accessible name |
| X05 Backlog | Pass | V20-4 reorder and Move-to-board tests pass in Backlog mode; Backlog count in All equals Backlog mode with 55 issues |
| X06 Accessibility | Pass at desktop width | axe WCAG 2.2 AA in both themes on every changed screen and menu (`v21.spec.ts`). No separate 375px axe pass was added in v2.1 |
| X07 No regression | Pass, web and server | Table above; no contract, migration or `apps/ios` diff. iOS suites not run (freeze) |

## Known follow-ups

- **Intermittent test:** `v20.spec.ts:118` (backlog Alt+ArrowUp after a drag) failed once during V21-1 and V21-4, then passed on every later run.
- **No comment counts on rows:** the issue list response has no comment count.
- **Issue view foot:** "Download as Markdown" and "Move to trash…" could move into the issue "…" menu (trash is already there).
- **No screenshot of the collapsed sidebar's workspace button:** it is covered by axe only.
- **iOS keeps the 2.0 layout** until the operator lifts the freeze; a separate decision will say which ADR 0084 principles it takes.

## Operator items

- Review and merge the PR into `develop` (it includes all of V21-0…V21-8).
- To release: `release/2.1.0` off `develop`, PR into `main`, signed tag `v2.1.0`, image publish and the GitHub release. Then update the "current release" lines in INSTALL, SUPPORT and COMPATIBILITY (they still say 2.0.0, as 2.1.0 is not released). No TestFlight upload while iOS is frozen.

## Release notes (draft)

**Schoty 2.1.0 — a quieter web client.** No API, database or iOS change; upgrade from 2.0 by replacing the image.

- The page is grey with one white content panel; lines inside are faint.
- The top bar holds search, Live and your account menu (Account and security, Theme, Commands, Sign out). The workspace switcher is at the top of the sidebar.
- Project tabs are Board · Issues · Epics · Milestones. Trash and Import CSV are in the project's "…" menu; board actions are in the board's "…" menu and in ⌘K.
- Issues are grouped by status, with counts, collapsible groups and "+" to add an issue in a status. Empty fields draw nothing. `group=none` gives the flat list, `display=table` the table on saved list views.
- The Backlog is a mode of the Issues page: All · Active · Backlog. Ranking and Move to board work as before; old Backlog links open it.
- Board cards drop the status label inside their column and show the key and parent on top.
- The issue view reads as a document: the description, relations, attachments and comments open when you ask for them, and properties are label/value rows.
- iOS 2.0 works unchanged against 2.1.
