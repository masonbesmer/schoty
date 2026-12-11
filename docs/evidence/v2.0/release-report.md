# Schoty v2.0.0 — release report

Date: 2026-12-10. Prepared by Claude Code (docs/27-v2.0.md, task V20-6). The operator authorized preparing the release up to an open `release/2.0.0` → `main` pull request. Merging into `main`, the `v2.0.0` tag, the GitHub release, the image publish and the TestFlight upload of iOS 2.0.0 (200) still need the operator's approval.

**Verdict: v2.0.0 ready to release, pending operator approval.** Release candidate `3f1ec2d` (`v20-6-release`, versions and COMPATIBILITY on top of `develop` `424a1a3`) ran every release command; all exit 0 after one environment fix (below). W01–W08 pass.

Reruns and environment notes, honestly:
- The first `task verify` failed after 41 s in `check-licenses`: `scripts/licenses.py` runs `go env GOVERSION` at the repository root, where this host's default Go is 1.27.4, while the modules pin 1.27.5 (V20-3), so it wrote 1.27.4 into `THIRD_PARTY_LICENSES.md`. Nothing in the product or tests changed: the file was restored and `task verify` rerun with `GOTOOLCHAIN=go1.27.5` (what CI uses), exit 0. The iOS product suite ran with the same setting.
- Neither known iOS flake failed: `AccessibilityUITests/testBoardImageAndReferences` and `V04UITests.testLiveActivityStartsAndEnds` passed on the first and only run.
- `task test-rollback` with its default source picked the newest tag, `nightly-cc354a3`, not a release. It was rerun with `SCHOTY_ROLLBACK_FROM=v1.2.0`; both pass. The test adds its own failing migrations on top of the source, so it checks the rollback procedure onto a 1.x image, not the 2.0 migrations (which the upgrade matrix covers).
- Every command ran on `3f1ec2d` with one uncommitted docs-only change, the INSTALL "From 1.x to 2.0" paragraph committed with this report; that is why `task image-oci` reports `nightly-cc354a3-4-g3f1ec2d-dirty`. The published image takes `2.0.0` from the tag.
- An independent reviewer (a separate agent, read-only) checked COMPATIBILITY, INSTALL and these release notes against the code. It found that the OIDC redirect URI moves to `/api/v2/auth/oidc/callback` (the old one answers 410), which no document said; that the team conversion writes grants only where access came through a team; and a wrong page name in the upgrade steps. All three are corrected in the commit after `3f1ec2d` (docs only).
- `task verify`, the upgrade matrix and the shorter Docker commands ran partly in parallel (separate Compose projects and ports); the iOS product suite ran alone.

## Scope delivered

| Task | Delivered | On `develop` |
|---|---|---|
| V20-0 Plan | ADR 0083, docs/27-v2.0.md | `c1f4892` (PR #18); grant rule clarified `55c81ac` (PR #22) |
| V20-1 Rename organization to workspace | Migration `00060`; `/api/v2/workspaces/...`, `/api/v1/*` → 410 `api_version_removed` except the Git and automation webhook URLs; regenerated Go/TS/Swift clients; `?workspace=` (old `?org=` links open); iOS accounts moved to `/api/v2`; plugin manifest `apiVersion` 2, v1 plugins disabled (409 `plugin_outdated`) | `e107b74` (PR #19) |
| V20-2 Upgrade notices | Migration `00061`; `GET /me/notices`, `POST /me/notices/{notice}/dismiss` (sessions only), 30-day expiry; web and iOS banner | `8a98c2a` (PR #20) |
| V20-3 Remove teams | Migration `00062`: team access converted to direct grants exactly as 1.x computed it (audited `reason: adr-0083`), notices for former team leads, team views personal, team tables and columns dropped; creator gets a manager grant; no Teams screens | `63fd95a` (PR #21) |
| V20-4 Project views (web) | Migration `00063`: default board per project (created with the project, backfilled); Board · Backlog · Epics · Issues · Milestones; backlog reorder and Move to board; Epics and epic page; Epic filter; `childCounts` | `cc354a3` (PR #23) |
| V20-5 Project views (iOS) | The same pages and behaviour in the iOS app | `424a1a3` (PR #24) |
| V20-6 Release | Versions 2.0.0 (iOS build 200); COMPATIBILITY "Schoty 2.0"; SUPPORT; INSTALL "From 1.x to 2.0"; this report and the release notes | `3f1ec2d` and the commit that adds this report |

## Build identity

| Item | Value |
|---|---|
| Commit tested | `3f1ec2d` for every command below |
| Toolchain | Go 1.27.5 (modules; host default 1.27.4), Node 26.14.0, pnpm 11.10.0, go-task 3.55.0, Xcode 27.2, Docker 29.10.1, Compose 5.8.1; Apple M4, macOS 27.3; iPhone Duo simulator (iOS 27.2) |
| Migrations | `00001` … `00063`; v2.0 adds `00060_workspaces`, `00061_upgrade_notices`, `00062_remove_teams`, `00063_project_views` |
| Large migrations | `00060` renames most of the schema (tables, 81 `org_id` columns, constraints, indexes), recreates every row-level security policy and rewrites stored audit, outbox and job values; `00062` rewrites `project_grants` and drops the team tables. Each runs in one transaction. Operators should plan a maintenance window: the app is down while `migrate` runs. In the upgrade matrix each source upgraded in under a minute on small fixtures |
| Contract | Breaking, once (ADR 0083): `/api/v2` only, organization → workspace in paths, schemas, fields, problem codes, events; team routes, fields and events removed. Added: notices, backlog, `childCounts`, `status-category`/`epic` filter kinds, `SavedView.projectDefault` |
| ADRs | 0083 workspaces without teams, and a fixed set of project views |
| Versions | Server and Compose image 2.0.0 (`/api/v2/health` → `2.0.0` in `compose-smoke`), `apps/web` 2.0.0, iOS 2.0.0 (200) in both targets; the unsigned archive reports `CFBundleShortVersionString` 2.0.0 and `CFBundleVersion` 200 |

## Test commands

Logs are in `.build/rc200` on the release host and are not committed. Ports: the operator's `schoty-local` stack holds 18090, so fakegit ran on 18190 and the restore drill on 18290/18291.

| Command | Exit | Time | Result |
|---|---|---|---|
| `task scan` | 0 | 4 s | govulncheck (server, agent): no vulnerabilities; pnpm audit: none known |
| `SCHOTY_FAKEGIT_PORT=18190 task verify` | 201 | 41 s | Stopped at `check-licenses`: the host's Go 1.27.4 written into `THIRD_PARTY_LICENSES.md` (environment, see above) |
| `GOTOOLCHAIN=go1.27.5 SCHOTY_FAKEGIT_PORT=18190 task verify` | 0 | 767 s | generate-* and `check-generated` clean; `lint`; `test-unit` (design-tokens 12, TS SDK 20, editor 34 passed 3 skipped, plugin SDK 81, web 71, Go unit); `test-contract` (Go api, TS 20, Swift 21); `check-licenses`; `test-integration` 343 passed, 0 failed; `test-agent` 38 passed; `test-e2e` 75 passed; `test-ios` (project regenerated unchanged, device and simulator builds, 131 tests: 77 passed, 54 skipped without a server, 0 failed); `build` |
| `GOTOOLCHAIN=go1.27.5 SCHOTY_FAKEGIT_PORT=18190 task test-ios-product` | 0 | 2,801 s | 131 tests: 126 passed, 0 failed, 5 skipped; editor round trip 3/3. First run, no reruns |
| `task test-upgrade-matrix` | 0 | 658 s | 14 sources, all PASS: v0.1.0 (Atlas) 18 → 63, `3d15abf` 18, `852bc16` 23, v0.3.0 28, v0.4.0 34, v0.5.0 38, v0.6.0 42, v0.7.0 48, v0.8.0 50, v0.9.0 51, v1.0.0, v1.0.1, v1.1.0, v1.2.0 52 → 63. Each: data written, upgrade check, in-place upgrade, backup by the worker, old image refuses the new schema, old backup restored into a clean 2.0 install; from v1.x the starter project's team member still contributes (and does not administer) after the upgrade and after the restore |
| `SCHOTY_DRILL_PORT_A=18290 SCHOTY_DRILL_PORT_B=18291 task test-restore` | 0 | 35 s | Encrypted backup, verify, refusal beside a connected worker, clean-instance restore |
| `task compose-smoke` | 0 | 41 s | Fresh install; health `{"status":"ok","version":"2.0.0"}`; backup by the worker |
| `task test-plugin` | 0 | 16 s | `apiVersion` 2 example plugin: install, signed webhook, refusals, uninstall |
| `task test-rollback` | 0 | 89 s | From `nightly-cc354a3` (default source, see above) |
| `SCHOTY_ROLLBACK_FROM=v1.2.0 task test-rollback` | 0 | 32 s | Failing upgrade refused by both images; v1.2.0 backup restored with the v1.2.0 image |
| `task test-restore-cross-arch` | 0 | 104 s | arm64 backup restored on amd64 and back |
| `xcodebuild archive -project apps/ios/Schoty.xcodeproj -scheme Schoty -configuration Release -destination 'generic/platform=iOS' -archivePath .build/rc200/Schoty.xcarchive CODE_SIGNING_ALLOWED=NO` | 0 | 100 s | Archive 2.0.0 (200), unsigned |
| `task image-oci` | 0 | 44 s | amd64 + arm64 OCI archive, SPDX SBOM per platform, provenance, `SHA256SUMS` |
| `SCHOTY_PERF_HOST=10.1.193.175 task test-perf` | 0 | 206 s | 10 users, 10 projects, 10k issues within 2 CPU / 1 GiB; 0 errors; peak memory app 22 MiB, db 218 MiB; event delivery p95 267 ms; issue get p95 7 ms, list p95 8 ms, search p95 122 ms |
| `task test-oidc` | 0 | 72 s | Local Authentik: sign-in, linking, refusals |
| `task test-ollama-live` | 0 | 32 s | Local Ollama through the provider client |
| `task test-mcp-client` | 0 | 20 s | 12 tools listed, `get_issue` returned the title (Claude Haiku through the local CLI, $0.0062) |

W01 grep (exit 0 means it found lines; every line is listed by category below):

```
git grep -nIE '[Oo]rgani[sz]ation|\b[Oo]rgs?\b|[Oo]rg(_id|Id|ID|Slug|Name|Role)\b|Org[A-Z]|[a-z]Org\b|\bORG' -- . \
  ':!apps/server/internal/db/migrations/000[0-5]*' ':!docs/evidence' ':!docs/adr' ':!docs/STATUS.md' \
  ':!docs/1[0-9]-*' ':!docs/2[0-7]-*' ':!docs/HANDOFF.md' ':!THIRD_PARTY_LICENSES.md'
```

It matched 80 lines in 16 files, all expected:
- 45 in `00060_workspaces.sql`, the migration that does the rename (it must name the old tables, columns and values);
- 10 in the migration tests that seed a schema from before ADR 0083 (`workspaces_migration_integration_test.go`, `tenancy_integration_test.go`, `poc_integration_test.go`);
- 14 for the agent's Claude organization (`selfHosted.organization`, the `organization_uuid` session-token claim): 12 in `apps/agent/config.go`, `sessiontoken.go`, `callback.go`, `remote.go` and their tests, 2 in INSTALL's self-hosted environment section. It is Anthropic's term, not Schoty's;
- 4 for the banner sentence "Organizations are now workspaces." (web `Shell.tsx`, iOS `Shell.swift`) and its two tests;
- 6 in COMPATIBILITY "Schoty 2.0" and INSTALL "From 1.x to 2.0", which describe the rename;
- 1 for GitHub's own "organization webhook" (INSTALL).

The contract, generated clients, web and iOS sources and spec docs 00–09 have none. Excluded as history: migrations `00001`–`00059`, earlier ADRs, `docs/evidence`, STATUS, the per-release plans `docs/14`–`27` and the dated `docs/HANDOFF.md`. No Apple signing term matched. This release fixed two leftovers of V20-1 found by the grep and review: the age link in INSTALL had been rewritten to `age-encryption.workspace`, and APP-STORE and PRIVACY said "organization" for the operator.

## Acceptance (docs/27, gates W01–W08)

| Gate | Result |
|---|---|
| W01 Rename | pass. The grep above finds only the listed exceptions. `TestSystemEndpoints` gets 410 `api_version_removed` as `application/problem+json` for `/api/v1/health`, `/api/v1/orgs` and `/api/v1/orgs/{id}/issues`; In `TestGitHubIntegration` the kept `/api/v1/orgs/.../git/connections/.../webhook` URL reaches the webhook handler (a bad signature gets 401, not 410). `TestWorkspacesMigrationRenamesStoredValues` checks the stored visibility, audit and outbox values. `check-generated` is clean |
| W02 Upgrade | pass. `task test-upgrade-matrix`: all 14 sources, including every 1.x release, reach schema 63 with their data, sign-in, access (team member's role) and a backup run; each source's backup restores into a clean 2.0 install. `TestWorkspacesMigrationRenamesStoredValues` keeps audit history filterable under `workspace.*`. Rollback onto 1.x by restoring the pre-upgrade backup: `test-rollback` from v1.2.0 |
| W03 Access unchanged | pass. `TestRemoveTeamsMigration` (V20-3): on a fixture with an owner, an admin who leads a team, a lead, members, a direct viewer on their own team's project, a cross-team grant, a disabled lead, a guest with a stale team membership, a plugin identity and an outsider, across two teams, four projects, team and direct grants and a team view, all 44 person × project effective roles are equal before and after; guests and the plugin gain nothing; one `adr-0083` audit row per changed grant; Down then Up keeps every role. The upgrade matrix checks a real team member from every 1.x release keeps contributor (not manager) access |
| W04 New workspace | pass. Playwright `v20.spec.ts` "V20-3: a new workspace creates a project with no other setup, and its creator manages it" (no team field, `administer` and one manager grant for the creator, axe clean). `TestTwoWorkspacePermissionMatrix` (creator keeps manage after demotion; members and guests cannot create projects). `TestProjectDefaultBoard`: the board is created in the project's transaction |
| W05 Notice | pass. `TestUpgradeNoticesMigration` (exactly instance admins and owners/admins of live workspaces; not members, guests, disabled admins or owners of deleted workspaces) and `TestRemoveTeamsMigration` (exactly the two active former leads). `TestUpgradeNotices`: dismissed and expired (older than 30 days) notices not listed, another person's 404, tokens 403. Playwright V20-2 and iOS `V20UITests.testUpgradeNoticeShowsAndStaysDismissed`: the banner shows and stays dismissed after a reload/relaunch |
| W06 Project views | pass. Web: Playwright V20-4 (Board first, drag and Alt+Arrow reorder matched by the API, Move to board through a valid transition, a strict workflow's refusal with the status unchanged, Epic filter, epic progress matching its children); `TestBacklogReorderAndMoveToBoard`, `TestChildCountsAndEpicFilter`, `TestProjectViewsMigration`. iOS: `ProjectViewsUITests.testBacklogReorderAndMoveToBoard` and `testEpicProgressMatchesChildren` |
| W07 Accessibility | pass. axe WCAG 2.2 AA zero violations in light and dark on the banner (V20-2), the changed project form and settings (V20-3), Board, Backlog, Epics and the epic page (V20-4). iOS `AccessibilityUITests.testProjectViews` audits the project pages and the epic page in both appearances. The iOS banner has no accessibility audit of its own (axe is a web tool; see follow-ups) |
| W08 No regression | pass. `task verify` (exit 0 on the rerun), `task test-ios-product` (0 failed), `task test-upgrade-matrix`, `task scan`, and the v1.2 release command list above all exit 0 |

## Known follow-ups

- The backlog loads 100 issues per page and reorders only among loaded issues; reorder is off while the Epic filter is set (web and iOS).
- iOS: the Board page does not list a project's other boards (they stay in the sidebar), Milestones are read-only, the epic page shows the first 100 children.
- Issue types added after a project's default board exists are not mapped automatically; they show as Unmapped.
- `deploy/upgrade-test.sh` does not check default boards after the upgrade (`TestProjectViewsMigration` does).
- No test posts to the kept `/api/v1/.../automations/{rule}/webhook` URL; the route is registered beside the Git one.
- The iOS upgrade banner is not covered by an XCUITest accessibility audit (`V20UITests` checks it shows and stays dismissed).
- `scripts/licenses.py` reads the host's default Go version instead of the modules' toolchain; run it with `GOTOOLCHAIN=go1.27.5` or install Go 1.27.5 on the release host.
- Carried from v1.2: comment reply counts, the title filter (V12-3b), custom fields saving on change, the branch-template `prompt()`.

## Operator items

These need the operator's approval and were not done:
- **Merge** the `release/2.0.0` → `main` pull request (merge commit).
- **Tag** `v2.0.0` (signed) on the merge commit and push it. Pushing the tag runs `publish-image`, which builds, signs and pushes `ghcr.io/masonbesmer/schoty:2.0.0`, `:2.0` and `:latest`; then verify the signature and the health version as for v1.2.0.
- **iOS 2.0.0 (200) to TestFlight** from the tag, before or with the image (ADR 0083: iOS 1.x does not work against server 2.0).
- **GitHub release** `v2.0.0` with the notes below plus the install line and image digest; the in-app banner links to it.

## Release notes

**Schoty 2.0 breaks compatibility on purpose, once.** Read this before you upgrade (docs/COMPATIBILITY.md, "Schoty 2.0"; ADR 0083).

- **The API moved to `/api/v2`.** Every request under `/api/v1` answers `410 Gone` with problem code `api_version_removed` ("This server runs Schoty 2. Update the app or client."). Only the two webhook URLs that senders store outside Schoty keep working under `/api/v1`: Git connection webhooks and automation webhooks. Paths, schemas, fields, problem codes and events that said organization now say workspace (`/orgs/{org}/…` → `/workspaces/{workspace}/…`, `orgId` → `workspaceId`, `organization.*` → `workspace.*`).
- **iOS 2.0 and server 2.0 go together.** iOS 1.x does not work against a 2.0 server, and iOS 2.0 needs a 2.0 server. Update the app when the server is upgraded; saved accounts move to `/api/v2` and stay signed in.
- **Plugins are disabled.** The upgrade disables installed plugins with manifest `apiVersion` 1 and their service identities; enabling one answers 409 `plugin_outdated`. Uninstall each one and install its `apiVersion` 2 manifest (`{workspace}` links, `workspaceId` in payloads), which issues a new token and secret.
- **API clients, scripts and agent adapters** must move to `/api/v2` and the new names. Update `schoty-agent` with the server and rename `orgId` to `workspaceId` in its config.
- **Teams are removed.** Team access becomes direct project grants (below).
- **OIDC sign-in:** the redirect URI moves to `<SCHOTY_BASE_URL>/api/v2/auth/oidc/callback`. Change it in your identity provider, or single sign-on fails after the upgrade.

**Upgrade steps**

1. Take a backup, copy it off the host and verify it (INSTALL, "Upgrades"). Rolling back means restoring that backup onto a clean 1.x install: the 2.0 migrations only move forward.
2. With the 2.0 image, run `docker compose run --rm --no-deps backup admin upgrade check`.
3. Plan a maintenance window: migrations `00060`–`00063` rename most of the schema, recreate every row-level security policy, rewrite audit action names and project grants, and drop the team tables. The app is down while `migrate` runs.
4. With OIDC sign-in, change the identity provider's redirect URI to `<SCHOTY_BASE_URL>/api/v2/auth/oidc/callback`.
5. Upgrade as usual (`docker compose pull && docker compose up -d --no-build --wait` with `SCHOTY_IMAGE` set to 2.0.0).
6. Update the iOS app to 2.0.
7. Reinstall plugins from their `apiVersion` 2 manifests, and update API clients and agent adapters.
8. Check project grants under Settings → Projects. Each grant the upgrade converted is in Settings → Audit log as `project.grant_created` with `"reason": "adr-0083"`.

Every release from v0.1.0 through v1.2.0 upgrades directly to 2.0.0 (14 sources in the upgrade matrix), and a backup from any of them restores into 2.0.

**What's new**

- **Workspaces.** Organizations are now workspaces everywhere: the web and iOS apps, emails, the API, events, the database and the docs. Old `?org=` links still open.
- **Upgrade notice.** Instance administrators, workspace owners and admins, and former team leads see a "Schoty 2.0" banner in the web and iOS apps with what changed and a link to these notes, until they dismiss it or 30 days pass.
- **No more teams.** Project access comes from the workspace role, a direct grant on the project, or "Everyone in the workspace" visibility. Where someone's access came through a team, the upgrade gives them a direct grant with exactly the role they had before (or raises their existing grant to it), so nobody gains or loses access; guests are unchanged. Team saved views become personal views of their owner. Workspace owners and admins create projects with just a name, key and visibility, and the creator manages the project. A new workspace can create its first project with no other setup.
- **Project views, web and iOS.** Every project opens on **Board · Backlog · Epics · Issues · Milestones**.
  - **Board:** every project has a default kanban board with one column per To do, In progress and Done status of its workflow, created with the project and added to existing projects by the upgrade (an existing project board becomes the default). It cannot be deleted while it is the project's only board.
  - **Backlog:** the project's backlog issues in rank order. Drag to reorder (also Alt+Arrow keys on the web, Move up/Move down actions on iOS) and "Move to board" through a valid workflow transition, with the usual choice and warnings.
  - **Epics:** every epic with its done and total children, and an epic page with its children grouped by status category. Board and Backlog have an Epic filter.
- **API additions in `/api/v2`:** `GET /me/notices` and `POST /me/notices/{notice}/dismiss` (sessions only); the project backlog, its reorder and move-to-board; `childCounts` on issue queries when asked; the `status-category` and `epic` filter kinds; `SavedView.projectDefault`.

**Known limits:** the backlog loads 100 issues per page and reorders among loaded issues only; on iOS, Milestones are read-only and the Board page does not list a project's other boards (they stay in the sidebar).
