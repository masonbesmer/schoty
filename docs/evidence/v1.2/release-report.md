# Schoty v1.2.0 — release report

Date: 2026-12-07. Prepared by Claude Code (docs/26-v1.2.md, task V12-11). On 2026-12-07 the operator authorized finishing v1.2 without further input, "ending in a GitHub release". That covers the release branch, the PR, the merge, the signed tag, the image publish and the GitHub release. It does not cover a TestFlight or App Store upload.

**Verdict: v1.2.0 ready to release.** Release candidate `081273d` (`release/1.2.0`, versions only on top of `develop` `fe7251b`) ran every release command. All 16, plus the unsigned iOS archive and the release-gate script, exited 0. N01–N07 pass.

Two commands failed on their first run and passed on a rerun of the same commit, with nothing changed in the product or the tests:
- `make test-ios-product` failed one UI test, `V07UITests.testPickersAndCommentAuthorName`. A tap on the "Simulator (you)" assignee switch did not register: the value stayed 0. Neither the test nor the iOS app changed in v1.2 (the test's last change was in v0.7). `V07UITests` alone then passed 5/5, and the full command passed: 120 tests, 115 passed, 0 failed, 5 skipped.
- `make test-perf` timed out on its first request to `10.1.100.61`. That was the release host's LAN address for v1.1. The host is now `10.254.12.50`, and with that address the run passed.

## Scope delivered

| Task | Delivered | On `develop` |
|---|---|---|
| V12-0 Plan | docs/26-v1.2.md; ADR 0073 (icon set, full-page issue view, field-by-field saving, action menu) | `6a7db02` |
| V12-1 Tokens, icons, status colours | `packages/design-tokens` (colour, spacing, radius and elevation tokens; status, priority and type icons). Status lozenges and column headers in category colours, always with text and an icon. iOS uses the same category colours | `5174799` |
| V12-2 Filter bar | Chips on boards, saved list views and the project list. The filter is kept in the URL, results match `issues/query`, and "Save to view" appears only for editors | `8a8487b` |
| V12-3 Group, sort and columns | Grouping, column chooser and sort on the project list, kept in the URL; sort on boards; bounded pages | `967ac6d` |
| V12-4 Richer cards and rows | Type icon, avatars, labels, short dates and a blocked mark, each switchable per view; the Move button no longer covers the title (ADR 0074) | `736bd5c` |
| V12-5 Action menu | A "…" button, right-click, the context-menu key and Shift+F10 on cards, rows and the issue header. It covers every issue action, offers only valid transitions, and moving an issue confirms the new key | `432b570` |
| V12-6 Full-page issue view | The issue replaces the content area, with in-place title editing and properties that save on change with `If-Match`. It has a conflict choice, app popovers, and keeps scroll, filters and focus when closed | `c3eb472` |
| V12-7 Activity and comments | All / Comments / History, replies, comment edit and delete for permitted users, history matching the audit | `c52e145` |
| V12-8 Attachments, relations, children | Upload, download and delete within the size limit, relations with the blocked mark, child issues, set and clear parent (ADR 0075) | `479cd83` |
| V12-9 Faster creation and navigation | A global New issue button and dialog with assignees, labels, a rich description and a local draft. Shortcuts `C`, `G` then `M`/`I`/`B`/`S`, and `?`; ⌘K lists them | `7530696` |
| V12-10 Shell polish | Sidebar nav icons; desktop collapse remembered per device; project pages (Issues, Boards, Milestones); no duplicate "Issues" heading; app confirmations replace every `window.confirm`, checked by `make lint`; issues close back to My work, search or Inbox | `fe7251b` |
| V12-11 Release | Versions 1.2.0 (iOS build 102); v1.1.0 in the upgrade matrix; COMPATIBILITY, SUPPORT; this report | `081273d` and the commit that adds this report |

V12-3b, a title text filter, was optional and is not in v1.2. It needs a contract change and an ADR.

## Build identity

| Item | Value |
|---|---|
| Commit tested | `081273d` for every command below |
| Toolchain | Go 1.27.4, Node 26.14.0, pnpm 11.10.0, Xcode 27.2, Docker 29.10.1, Compose v5.8.1; Apple M4 |
| Migrations | `00001` … `00052`, none added in v1.2 |
| Contract | Additive only: `Issue.blocked`, `ViewDisplay.cardFields` (ADR 0074); `Instance.attachmentMaxBytes`, `IssueAttachment.uploaderId` (ADR 0075). All optional, so iOS 1.1 and web 1.1 ignore them |
| ADRs | 0073 v1.2 interaction model (icons, full-page view, field saves, action menu); 0074 card fields and blocked flag; 0075 attachment limit on the instance |
| Versions | Server and Compose image 1.2.0 (`/api/v1/health` → `1.2.0`), `apps/web` 1.2.0, iOS 1.2.0 (102). The published image takes `1.2.0` from the tag |

## Test commands

Each command ran once, in this order, on `081273d`, with `SCHOTY_AUTH_PORT=18181 SCHOTY_FAKEGIT_PORT=18191` and the iPhone Duo iOS 27.2 simulator. The two reruns noted above are listed under the first run. Logs are in `.build/rc120` on the release host and are not committed.

| Command | Exit | Time | Result |
|---|---|---|---|
| `make verify` | 0 | 679 s | Includes: check-generated; lint, including the V12-10 `confirm(` grep; unit tests (design-tokens 12; TS SDK 20; editor 34 passed, 3 skipped; plugin SDK 81; web 69); contract; `check-licenses`; integration and agent Go tests, 0 failed; browser E2E 72 passed; `make test-ios`; build |
| `make test-ios-product` | 2 | 1,732 s | 120 tests: 114 passed, 1 failed (`V07UITests.testPickersAndCommentAuthorName`, a switch tap not registered), 5 skipped |
| `make test-ios-product` (rerun, same commit) | 0 | 1,957 s | 120 tests: 115 passed, 0 failed, 5 skipped; editor round trip 3/3. Before it, `V07UITests` alone passed 5/5 |
| `make test-plugin` | 0 | 16 s | Install, signed webhook, refusals, uninstall |
| `SCHOTY_UPGRADE_FROM=v1.1.0 make test-upgrade` | 0 | 70 s | v1.1.0 (tag object `ce57c36`) → `081273d`, schema 52 → 52 |
| `make test-upgrade-matrix` | 0 | 899 s | v0.1.0 Atlas, `3d15abf`, `852bc16`, v0.3.0 … v0.9.0, v1.0.0, v1.0.1, v1.1.0 → 52: all PASS |
| `make test-rollback` | 0 | 51 s | Failing migration refused; the pre-upgrade backup restored with the previous image (v1.1.0) |
| `make test-restore-cross-arch` | 0 | 93 s | arm64 backup restored on amd64 and back |
| `make compose-smoke` | 0 | 29 s | Fresh install; health `{"status":"ok","version":"1.2.0"}`; backup by the worker |
| `SCHOTY_DRILL_PORT_A=18290 SCHOTY_DRILL_PORT_B=18291 make test-restore` | 0 | 32 s | Backup, verify, refusal beside a connected worker, clean-instance restore |
| `make scan` | 0 | 3 s | govulncheck: no vulnerabilities; pnpm audit: none known |
| `make image-oci` | 0 | 66 s | amd64 + arm64 OCI archive, SPDX SBOM per platform, provenance, `SHA256SUMS`. The untagged commit reports `1.1.0-14-g081273d`; the published image takes `1.2.0` from the tag |
| `SCHOTY_PERF_HOST=10.1.100.61 make test-perf` | 2 | 45 s | Setup request timed out: that is no longer this host's address |
| `SCHOTY_PERF_HOST=10.254.12.50 make test-perf` (rerun, same commit) | 0 | 211 s | 10 users, 10 projects, 10k issues within 2 CPU / 1 GiB; 0 errors; peak memory app 40 MiB, db 209 MiB; event delivery p95 290 ms; issue get p95 11 ms, list p95 10 ms, search p95 177 ms |
| `make test-mcp-client` | 0 | 21 s | 12 tools listed, `get_issue` returned the title (Claude Haiku through the local CLI, about $0.01) |
| `make test-oidc` | 0 | 72 s | Local Authentik: sign-in, linking, refusals |
| `make test-ollama-live` | 0 | 31 s | Local Ollama through the provider client |
| `xcodebuild archive -project apps/ios/Schoty.xcodeproj -scheme Schoty -configuration Release -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO` | 0 | 113 s | Archive 1.2.0 (102) |
| `sh .github/release-gate.sh release/1.2.0 masonbesmer/schoty masonbesmer/schoty 081273d… refs/heads/develop` | 0 | 0 s | "release/1.2.0 (081273d…) is fully contained in develop" |

## Acceptance (docs/26, gates N01–N07)

| Gate | Result |
|---|---|
| N01 Filters | pass. `v12.spec.ts` compares the project list, a list view and a board with direct `issues/query` calls on the same AST, reloads the filter from the URL, and shows no "Save to view" to a viewer. Option lists and results include nothing from unreadable projects: a hand-made URL naming one shows no issue (V12-2). The grouped project list with a chip equals `issues/query` (V12-3) |
| N02 Status colours | pass. `tokens.test.ts` checks that every category pair is at least 4.5:1 in light and dark and that the defaults equal the server's `definition.go`. Lozenges always carry text and an icon. iOS `StatusColorTests` and the iOS audits in `make test-ios-product` pass (V12-1) |
| N03 Action menu | pass. Keyboard-only (Shift+F10, arrows, Home/End, Escape back to the row, the context-menu key) and mouse (right-click, "…") journeys run. The status dialog lists exactly the transitions endpoint's answer, and focus returns after close. A viewer sees only the read actions (V12-5) |
| N04 Full-page issue view and editing | pass. Open then close keeps scroll, filters, sort, columns and focus (Enter/Escape, click/×, back/forward). Every property save sends `If-Match`, and a forced stale version opens the conflict choice for that field. Two sessions editing the title keep the second's text, and description text survives an aborted request, a 503 and closing (V12-6). Issues opened from My work, search or Inbox close back there (V12-10) |
| N05 Activity, attachments, relations | pass. Edit and delete are offered only to permitted users. Another member's `PATCH`/`DELETE` of a comment returns 403. History equals the issue's audit events (V12-7). Delete is limited to the uploader or administrators. Downloads from an unreadable project return 404, and a viewer's relation create returns 403. The size limit holds in the UI and returns 422 on the server (V12-8) |
| N06 Accessibility | pass. axe WCAG 2.2 AA reports zero violations in both themes on every new surface: filter bar and popovers, column menu, cards with every field, the action menu and its dialogs, the issue view and its popovers, the conflict, the narrow layout, Activity, the attachment dialogs, the New issue and shortcut dialogs, the sidebar expanded, collapsed and at 390px, and the confirmation dialog. The "…" button and menu items are at least 44px under a coarse pointer, and the Move button never covers a title |
| N07 No regression | pass. The full browser suite (72 tests, inside `make verify`), the web unit tests (69) and `make test-ios-product` (rerun, 0 failed) pass, and so does the v1.1 release command list above. Changed visual baselines were inspected and committed in each task. V12-1 through V12-6 refreshed the board and issue view baselines; V12-10 added the sidebar and project tab baselines |

## Known follow-ups

- Replies cost one request per root comment, because `IssueComment` has no reply count. A count needs a contract change (V12-7).
- V12-3b, a title text filter, needs a contract change and an ADR. It was skipped in v1.2.
- Custom fields still save with "Save fields", not on change (V12-6).
- Firefox and Safari may reset horizontal scroll inside the hidden board when an issue closes; only window scroll is restored. The browser suite runs Chromium only (V12-6).
- `G` then `B` does nothing on narrow screens, where the sidebar is closed (V12-9).
- `admin/GitHub.tsx` still uses the browser's `prompt()` for the branch template (V12-10).
- iOS follows only the v1.2 colour and icon tokens. Other iOS parity with the v1.2 web app is a later release.

## Operator items

- **Published images.** The `publish-image` workflow builds, signs and pushes `ghcr.io/masonbesmer/schoty:1.2.0`, `:1.2` and `:latest` from the tag. The result is recorded in docs/STATUS.md after the tag.
- **iOS.** Build 1.2.0 (102) is archived unsigned only. A TestFlight upload and App Store submission were not part of this release and stay with the operator.

## Release notes

Schoty 1.2 reworks the web app's everyday screens. There are no schema migrations, and the API changes are additive only.

- **Filters everywhere.** Boards, saved list views and the project list have a filter bar. Chips cover status, type, priority, assignee (including "me" and "unassigned"), label, milestone, dates and custom fields. Filters live in the URL, so links and reloads keep them.
- **Project list.** Group by status, assignee, priority, label or a custom field; choose columns; sort. All of it is kept in the URL. Boards can be sorted too.
- **Richer cards and rows.** Type icons, avatars, labels, short dates and a "Blocked" mark, each switchable per view.
- **Action menu.** A "…" button, right-click, the context-menu key or Shift+F10 on any card, row or issue opens every issue action: status (valid transitions only), priority, assignees, labels, milestone, due date, parent, move to another project, copy key or link, and trash.
- **Full-page issue view.** Issues open over the content area. Edit the title in place; properties save as you change them, with a clear choice when someone else changed the same field. Closing returns you to the same list, scroll position and filters, including when you opened the issue from My work, search or the Inbox.
- **Activity, attachments and relations.** One Activity tab for comments and history, with replies and comment edit and delete. Upload, download and delete attachments within the server's size limit. Add blocks, relates-to and duplicates relations. Create child issues and change parents.
- **Faster creation and navigation.** A New issue button and the `C` shortcut open a dialog with assignees, labels and a rich description. Its draft is kept on your device until the issue is created. `G` then `M`/`I`/`B`/`S` and `?` move around, and ⌘K lists the shortcuts.
- **Shell.** Sidebar icons, a collapsible sidebar on desktop, project pages for Issues, Boards and Milestones, and in-app confirmation dialogs instead of browser pop-ups.
- **Colours and icons.** Status colours by category, always with text and an icon, in light and dark. iOS uses the same colours.
- **Upgrading.** Upgrade from any earlier release as before (COMPATIBILITY.md); v1.1.0 → 1.2.0 is in the upgrade matrix. iOS 1.1 keeps working against a 1.2 server.
