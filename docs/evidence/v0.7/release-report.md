# Schoty v0.7.0 — release report

Date: 2026-12-04. Prepared by Claude Code (docs/20-v0.7.md, task V7-8). Built by a lead agent with one implementer subagent per task, a separate reviewer subagent per task and a separate security reviewer before release, per docs/13. The roadmap that binds v0.8, v0.9 and v1.0 is docs/19-roadmap-1.0.md.

**Verdict: v0.7 acceptance passed (F01–F06), with the gaps noted below.** Workflow conditions from Git links and approvals, notification rules and watching, the organization two-factor requirement, CSV import and export, grouping by custom field, accent colour, pickers and author names are verified against real PostgreSQL, disposable Compose stacks, Playwright with axe and the iPhone Duo simulator. Release commands and exit codes are below; the first `make test-ios-product` on the release branch exited 2 on one accessibility audit and the cause is described under "Remaining defects and notes". Pushing, the pull request into `main`, the merge and the `v0.7.0` tag are done by the lead under the operator's authorization for v0.7.

## Scope delivered

| Task | Delivered | On `develop` |
|---|---|---|
| V7-0 Roadmap and plan | docs/19-roadmap-1.0.md (audit of undelivered committed scope, v0.7–v1.0 split), docs/20-v0.7.md, docs/10 "Later releases" line | `93077aa` |
| V7-1 Workflow conditions (server) | Rule kinds `git-pull-request` (`open`/`merged`), `git-ci-passing`, `approvals` (`count`, `role`) on every transition path; issue approvals per status, reset by any status change or project move (trigger); `Problem.failedRules`; `approved` notification (ADR 0055, migration 00043) | `876b0ff` |
| V7-2 Notification rules (server) | Project levels `participating`/`all`/`mute`, issue watching, `created` kind, batched recipient lookup (ADR 0056, migration 00044) | `d49e6e1` |
| V7-3 Two-factor policy (server) | `requireTwoFactor` (owner, recent auth), one enforcement middleware for all organization routes plus MCP and the event stream, notifications suppressed, a few self-service routes left open, members may leave an organization (ADR 0057, migration 00045) | `72dfd03` |
| V7-4 CSV (server) | View export with formula guard; preview and all-or-nothing idempotent import through the normal create/transition code, Jira and Linear presets, 1,000 rows, one import per organization at a time (ADR 0058, migration 00046) | `96ce794` |
| V7-5 Grouping, appearance, names (server) | `grouping: field`, `/me/preferences` accent, comment `authorName`, `assignable-users` (ADR 0059, migration 00047) | `1be2b1a` |
| V7-8 Security review | V77-F1…F5 fixed (migration 00048) | `2666e1a` |
| V7-6 Web | Rule editor, approvals, blocked-transition messages, notification levels, watch, two-factor settings and refused screen, CSV import/export, field grouping, accent, keyboard pickers, live role refresh; axe on every new page | `8a71eef` |
| V7-7 iOS | Approvals and blocked reasons, watch, notification levels, two-factor state, member and label pickers, author names, field grouping, accent; sign-in flake fixed | `afe3bc3` |
| V7-8 Release checks | INSTALL (`b539834`), minimatch 11.0.10 (`6797980`), this report | `release/0.7.0` |

## Build identity

| Item | Value |
|---|---|
| Branch | `release/0.7.0` from `develop` at `afe3bc3`, plus `1fcb35d` (iOS UI test audit exclusion, also on `develop`), `ea291f4` (STATUS) and the report and STATUS commit |
| Commit tested | `afe3bc3` for every command below unless stated; the release fix `1fcb35d` changes one UI test file only, and the iOS product suite was rerun on it |
| Toolchain | Go 1.27.4, Node 26.14.0, pnpm 11.10.0, Xcode 27.2 (27B52), iPhone Duo simulator iOS 27.2, Docker 29.10.1, Compose v5.8.1 |
| Migration range | `00001` … `00048`; from the v0.6.0 schema (`00042`) v0.7 adds 00043 issue approvals, 00044 notification rules, 00045 two-factor policy, 00046 CSV imports, 00047 preferences, 00048 two-factor pause reasons |
| ADRs | New: 0055 workflow integration and approval conditions, 0056 notification rules, 0057 organization two-factor policy, 0058 CSV import and export, 0059 grouping, appearance and names |
| New settings | None (the CSV organization budget is fixed at 6 a minute) |
| Dependencies | No new dependencies. `minimatch` 11.0.9 → 11.0.10 in the lockfile (dev-only through eslint; GHSA-3924-r96c-gp9w) |
| Versions | Unchanged, as in earlier releases: the server version comes from the image build argument, `MARKETING_VERSION` stays 0.1.0 and `apps/web` 0.0.1 |

## Test commands

| Command | Exit | Result |
|---|---|---|
| `make verify` | 0 | check-generated; lint; unit (Go packages ok; TS SDK 17; editor 31 passed, 3 skipped; plugin SDK 81; web 53); contract (Go ok, TS 17, Swift 19); integration 344 passed, 0 failed, 0 skipped; `make test-agent`; browser E2E 52 passed (v0.7 journeys 10); `make test-ios` iPhone Duo iOS 27.2, 100 tests: 58 passed, 0 failed, 42 skipped without a product server; build |
| `SCHOTY_AUTH_PORT=18181 SCHOTY_FAKEGIT_PORT=18190 make test-ios-product` (first run) | 2 | 100 tests: 95 passed, 1 failed (`AccessibilityUITests.testNonDefaultAccent`), 4 opt-in skips; see notes |
| `SCHOTY_AUTH_PORT=18181 SCHOTY_FAKEGIT_PORT=18190 make test-ios-product` (on `1fcb35d`) | 0 | 100 tests: 96 passed, 0 failed, 4 opt-in skips; web/iOS editor round trip 3/3. Before it, `testNonDefaultAccent` and `testTextGrowsWithDynamicType` passed 5/5 with `-test-iterations 5` |
| `make test-plugin` | 0 | example plugin installed, comment written, unsigned/replayed webhooks refused, uninstall |
| `SCHOTY_UPGRADE_FROM=v0.6.0 make test-upgrade` | 0 | v0.6.0 tree (commit `4f9e726` as reported by the script, schema 42) → this tree (schema 48) in place; old image refuses the new schema; old backup restores into a clean new install |
| `make compose-smoke` | 0 | fresh install, guarded setup, restart |
| `make test-restore` | 0 | backup, verify, clean-instance restore |
| `make scan` | 0 | govulncheck (server and adapter): no vulnerabilities; pnpm audit: no known vulnerabilities. On `b539834` it exited 2 on the new minimatch advisory (low, dev-only), fixed in `6797980` |
| iOS `RealtimeUITests` × 20 (`IOS_TEST_ARGS="-only-testing:SchotyUITests/RealtimeUITests -test-iterations 20"` with the product command, V7-7) | 2 | 20/20 iterations passed; the exit code is 2 only because a filtered run does not produce the web round-trip files the script checks afterwards |

## Acceptance

| Gate | Evidence |
|---|---|
| F01 Workflow conditions | `TestWorkflowIntegrationAndApprovalRules`, `TestWorkflowExplain`, `TestWorkflowGitConditions` (merged/open/CI, closed-unmerged ignored, unmapped repository blocks again), `TestWorkflowApprovals` (own approval, role, demotion, reset on status change and project move, board/bulk/automation/MCP cannot bypass, viewer/guest/service identity/token refused, other organization 404), `TestWorkflowApprovalsBehindServiceIdentity`, `TestTwoFactorPolicyRefusedApprovals`; CSV import status through `applyTransition`; web "a transition is blocked until two others approve", "dragging a card … names the rule"; iOS approvals test |
| F02 Notification rules | `TestNotificationRulesAndWatching`, `TestNotificationRulesChannelsAndAccess` (levels, mute keeps mentioned/assigned/approval, watchers, email and push, access lost, leaving the organization), `TestNotificationFanOutQueries` (query bound); web watching and notification-level journeys; iOS watch and levels |
| F03 Two-factor policy | `TestOrganizationTwoFactorPolicy` (owner-only, recent auth both ways, unconfirmed TOTP, last passkey removed, native and personal tokens refused, service identity and plugin exempt, MCP, stream revoked within 2 s, notifications suppressed, self-service routes), `TestTwoFactorPolicyCoversEveryOrganizationRoute` (every organization route walked), `TestTwoFactorPolicyStopsOwnersRules`; web "the owner requires it, a member enrolls TOTP and gets back in"; iOS two-factor state |
| F04 CSV | `TestParseCSV`, `TestCSVRowChecks`, `TestCSVExport`, `TestCSVImport`, `TestCSVImportWorkflowRules`, `TestCSVImportNUL`, `TestCSVImportOrganizationBudget`, `TestCSVImportThousandRows` (export scope and cap, formula guard, preview writes nothing, all or nothing, labels only for managers, unreachable status, idempotent repeat filtered by readability, 409 `import_in_progress`, organization budget 429, NUL rejected); 1,000-row import 9.2 s; web "Jira preset preview and import, then export the view" |
| F05 Client refinements | `TestViewGroupingByField`, `TestAccentPreference`, `TestCommentAuthorNames`, `TestAssignableUsers`; web accent, pickers, grouping, live role journeys and axe with a non-default accent (light and dark); iOS pickers, author names, grouping, accent audits; sign-in flake 20/20 |
| F06 Regression | `make verify` (includes `make test-e2e` and `make test-ios`), `make test-ios-product`, `make test-plugin`, upgrade from v0.6.0, `make compose-smoke`, `make test-restore`, `make scan` |

## Security review

Per-task reviews found 0 critical and 0 high issues except one high in V7-4 (quadratic CSV list handling under the organization lock), fixed before merge; all per-task findings were fixed (STATUS "Review fixes" under V7-1 … V7-7). The independent v0.7 review of the server surfaces and their interactions found 0 critical, 0 high, 1 medium and 4 low, all fixed with regression tests that fail without the fix (STATUS "V7-8 — security review"):

| ID | Severity | Finding | State |
|---|---|---|---|
| V77-F1 | medium | Approvals counted from the person behind a service identity making the transition | Fixed: requesters of the identity's unfinished agent runs, creators of its live tokens, and an automation's owner and publisher are excluded |
| V77-F2 | low | Automations and recurrences kept acting as an owner the two-factor policy refuses | Fixed: rule disabled / recurrence paused with `owner_two_factor` (migration 00048) |
| V77-F3 | low | Approvals from refused people still counted | Fixed: set-based approver query excludes them |
| V77-F4 | low | NUL in CSV headers or external keys caused a 500 after a full import | Fixed: 422 `invalid_csv` / row error `invalid_external_key` |
| V77-F5 | low | Back-to-back CSV previews could keep organization writes waiting | Fixed: 6 previews and imports a minute per organization (429) |

Reviewed and clean: migrations 00043–00048 (RLS, grants, definer functions, down migrations, upgrade), two-factor enforcement across routes, MCP, stream and notification channels, approvals locking and `If-Match`, notification read rechecks, CSV export scope and formula guard, CSV import limits and idempotency, names and pickers, organization export exclusions, audit coverage. Client reviews (V7-6 F1–F7, V7-7 F1–F7) found no high issues; all fixed.

## Remaining defects and notes

- **Fixed in the release run (`1fcb35d`):** the first `make test-ios-product` failed `AccessibilityUITests.testNonDefaultAccent` with Dynamic Type "partially unsupported" on the **Description** section header (a plain system-style `Text`), sitting at the bottom edge after the test scrolls to Approvals. The audit's in-place text-size change re-renders it there and reports it either with no element (already excluded) or, at some scroll offsets, as the header itself (1 of 10 audits in a repeat run). A narrow exclusion matches only an identifier-less static text labelled "Description" on that one audit, and `testTextGrowsWithDynamicType` now checks the header grows more than 1.5× at the largest size. Test files only; no app change.
- The Linear CSV preset follows Linear's documented export fields; it has not been checked against a file exported from Linear (ADR 0058, INSTALL). Descriptions are imported as plain paragraphs (no Markdown parser on the server).
- A CSV import holds the organization write lock for its duration (about 9 s for 1,000 rows on the recorded host); one import or preview per organization runs at a time.
- iOS builds from v0.6 cannot decode saved views that use `grouping: field`; upgrade the app with the server (ADR 0059). The v0.8 compatibility policy must cover additive enum values (docs/19).
- The web default accent is now blue, as the API defines it; v0.6 used a fixed green. Visual baselines were regenerated for the issue panel.
- Service-identity tokens keep working under the two-factor requirement whoever created them; INSTALL tells owners to review them.
- Carried, unchanged (docs/19 assigns them): real APNs and device push/widget/Live Activity runs (operator credentials); no plugin on a public HTTPS host; no screen-reader pass; no live issue-to-PR (v0.4 C07) or live GitLab (v0.3) evidence; `v0.1.0`-tagged (Atlas) installs need a rename before upgrading (v0.8); in-process rate limits per replica.

## Next version

v0.8 (docs/19): checklist progress, cross-project reference UX, App Intents, uploaded board backgrounds; upgrade matrix from every released tag and an Atlas path; refusing unsupported jumps; rollback and disaster-recovery drills; ARM64/AMD64 cross restore; SBOM; `docs/SUPPORT.md` and `docs/COMPATIBILITY.md` (including N-1 client decoding of additive enum values, see above).
