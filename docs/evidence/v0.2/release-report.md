# Schoty v0.2.0 — release report

Date: 2026-12-03. Prepared by Claude Code for operator review (docs/14-v0.2.md, task V2-9).

**Verdict: v0.2 acceptance passed (A01–A09).** All release commands below exit 0 on the stated commits. Tagging `v0.2.0`, the `release/0.2.0` branch, pushing, and the pull request into `main` wait for operator authorization. One pre-existing upgrade issue is open: installs built from the `v0.1.0` tag (still named Atlas) cannot upgrade by migrations alone; installs from `main` can (see "Remaining defects").

## Scope delivered

| Task | Delivered | Commit |
|---|---|---|
| V2-1 Templates | Per project/type templates, `templateId` on create, web settings and pickers, iOS picker (ADR 0034) | `d030f17` |
| V2-2 Recurrence | RFC 5545 subset, DST-safe occurrences, skip-missed with bounded catch-up, pause on lost access or invalid template, web management (ADR 0035) | `6544b2e` |
| V2-3 Bulk edit | `POST /issues/bulk`, per-item results, atomic mode, receipts, web bar, iOS select mode (ADR 0036) | `8e86e1f` |
| V2-4/5 Notifications | In-app notifications from four causes, preferences, recipient-only real time, optional SMTP with access recheck (ADR 0037) | `9f2e106` |
| V2-6 Inbox/dashboard | `/me/dashboard`, web My work and Inbox, iOS My work and Inbox | `0624703` |
| V2-7 Views | Display (board/list, grouping, columns), `created-at` sort, `assigned-to-me`/`unassigned`, duplicate; web list layout, iOS grouped list | `2951d7e` |
| V2-8 Import/export | Export format 2, archive with files, import as a new organization, issue Markdown (ADR 0038) | `4407700` |
| V2-9 Review | Independent security review (five findings fixed); iOS bulk bar moved to the system bottom toolbar | `e54f16c`, `23d5249`, `46df8a9` |

Not in v0.2, as planned: push notifications, digests, CSV/Jira/Linear import, CLI importer, server-side grouped paging, calendar and dashboard widgets.

## Build identity

| Item | Value |
|---|---|
| Source commit | `46df8a9` (branch `v2-9-release`); server and web unchanged since `23d5249` |
| Migration range | `00001_tenancy_foundation` … `00023_view_display` (v0.2 adds 00019–00023) |
| Database image | unchanged from v0.1.0 |

## Test commands (this tree)

| Command | Commit | Exit | Result |
|---|---|---|---|
| `make verify` | `23d5249` | 0 | check-generated, lint, unit, contract, integration (201 test and subtest results passed, 0 failed, 0 skipped), browser E2E 22 passed (6 visual baselines, 6 v0.2 journeys), iOS simulator suite, build |
| `make test-ios-product` | `46df8a9` | 0 | iPhone Duo simulator, iOS 27.2: 40 passed, 4 skipped (GitHub, LAN TLS, and two manual posture tours need hardware or credentials); web/iOS editor round trip ok |
| `SCHOTY_UPGRADE_FROM=0c2f453 make test-upgrade` | `46df8a9` | 0 | `main` (v0.1 code, schema 18) → this tree (schema 23) |
| `make test-upgrade` | `23d5249` | 0 | schema 22 → 23 |
| `make compose-smoke` | `e54f16c` tree | 0 | fresh two-service install |
| `make test-restore` | `e54f16c` tree | 0 | backup, verify, clean-instance restore |
| `make scan` | `4407700` (dependencies unchanged since) | 0 | govulncheck: no vulnerabilities; `pnpm audit`: none |
| `SCHOTY_UPGRADE_FROM=v0.1.0 make test-upgrade` | `23d5249` | 2 | the tag is the pre-rename Atlas build; it does not start with `SCHOTY_*` settings (see below) |

## Acceptance (docs/14-v0.2.md)

| ID | Result | Evidence |
|---|---|---|
| A01 Templates | Pass | `TestIssueTemplates`; web "create an issue from a template"; iOS `testCreateIssueFromTemplate` |
| A02 Recurrence | Pass | `internal/recurrence` unit tests; `TestRecurringIssues`, `TestRecurrenceDaylightSaving`; web "schedule, pause and resume" |
| A03 Bulk edit | Pass | `TestBulkEdit` (incl. concurrent identical requests); web "bulk edit selected issues"; iOS `testBulkPriority` |
| A04 Notifications | Pass | `TestNotifications`; web inbox journey; iOS `testInboxAndMyWork` |
| A05 Email | Pass | `internal/mail` tests; `TestNotificationEmail`, `TestNotificationEmailDisabled` (in-process SMTP sink with STARTTLS; no external mail server) |
| A06 Inbox/dashboard | Pass | `TestPersonalDashboard`; web inbox and My work journey; iOS `testInboxAndMyWork` |
| A07 Views | Pass | `TestSavedViewRefinements`; web grouped list journey; iOS `testGroupedListView` |
| A08 Import/export | Pass | `TestOrganizationArchiveRoundTrip`, `TestImportLimitsAndMarkdownRedaction`, `TestOrganizationExport`; web archive, import and Markdown journey |
| A09 Regression | Pass | `make verify`, `make test-ios-product`, `make test-upgrade`, `make compose-smoke`, `make test-restore` |

## Security

- Independent review of the v0.2 diff: 0 critical, 0 high, 1 medium, 4 low; all fixed with regression tests (docs/STATUS.md, "V2-9").
- `make scan`: govulncheck and `pnpm audit` report no known vulnerabilities.

## Remaining defects and unverified capabilities

- **Upgrade from the `v0.1.0` tag.** The tag points at `dcda752`, before the project was renamed (`3d15abf`, already on `main`). The rename edited applied migrations (role `atlas_app` → `schoty_app`, setting `atlas.org_id` → `schoty.org_id`) and the configuration prefix (`ATLAS_*` → `SCHOTY_*`). A database created by the tagged Atlas build keeps the old role and policies, which the current code does not use, so upgrading such an install needs a manual or scripted rename first. Installs from `main` upgrade cleanly (tested above). Safe next action for the operator: decide whether any Atlas-tagged install exists; if so, add a one-time rename migration before releasing.
- Email was tested against an in-process SMTP server only; no real mail provider was used.
- Grouped lists group the loaded pages on the client; very large views group page by page.
- Assignee group names are shown to organization admins only (others see "You" or a short reference), because only admins can list members.
- iOS assignee and label groups use short references; there are no member or label pickers on iOS.
- Not run on the physical iPhone Duo for v0.2 (simulator only).
- From v0.1.0, still open: manual screen-reader pass on web, Pi-class hardware, iPhone Mirroring/resizing.

## Release steps waiting for the operator

- Tag `v0.2.0`, create `release/0.2.0`, push, and open the pull request into `main` (needs authorization; nothing was pushed).
