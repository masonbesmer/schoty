# Schoty v0.6.0 — release report

Date: 2026-12-04. Prepared by Claude Code for operator review (docs/18-v0.6.md, task V6-7). Built by a lead agent with one implementer subagent per task and a separate reviewer subagent per slice, per docs/13.

**Verdict: v0.6 acceptance passed (E01–E06), with gaps noted below.** Public boards, plugins with the example plugin, the audit log viewer and accessibility are verified against real PostgreSQL, disposable Compose stacks, Playwright with axe and the iPhone Duo simulator. Every release command below exits 0 on `release/0.6.0` at `b361f5c`. The first `make verify` (on `5cd68ec`) exited 2 on one browser test; the cause was a real web defect, fixed with a unit test in `b361f5c`, after which `make verify` passed (see "Remaining defects and notes"). Pushing, the pull request into `main`, the merge and the `v0.6.0` tag are done by the lead with the operator's authorization.

## Scope delivered

| Task | Delivered | On `develop` |
|---|---|---|
| V6-1 Public boards (server) | `SCHOTY_PUBLIC_BOARDS` (off by default), organization setting `publicBoards` (`off`/`admins`/`managers`), publications with explicit issue list (≤ 500) and field allowlist, `/public/boards/{token}` and `/s/{slug}` projected per request, hashed token shown once, no cookies, `no-store`, `noindex`, `no-referrer`, CSP, 60 requests a minute per address, token redacted in request logs (ADR 0052, migration 00039) | `2ad2908` |
| V6-2 Plugins (server) | Manifest schema and strict validator, reviewed install (exact scopes and events, recent authentication), per-install service identity limited to the granted projects (grants only) and the manifest's scopes, signed webhooks with retry, dedup, access recheck and the SSRF transport, `SCHOTY_PLUGIN_PRIVATE_HOSTS`, disable/uninstall/rotate, ids-only issue links (ADR 0053, migration 00040) | `4bb6dfc` |
| V6-3 Audit log viewer (server) | `GET /orgs/{org}/audit-events` (owners/admins) and `GET /admin/audit-events` (instance administrators), filters, keyset paging ≤ 200 (ADR 0054, migration 00041) | `d647e39` |
| V6-4 Plugin SDK and example | `packages/plugin-sdk` (validator matching the server's fixtures, `verifyWebhook`, `ReplayGuard`, typed events, client factory; author guide in its README), `examples/plugin-hello`, `make test-plugin` | `0fd9d8a` |
| V6-5 Web | Public page `/p/{token}` without credentials or app shell, project publications, organization setting, plugin review/install/detail with generated config form, plugin links on issues, audit log page, axe on every page, keyboard-only journeys | `b69087b` |
| V6-6 iOS | Plugin links on issue detail (system browser, `https` only); `performAccessibilityAudit()` on the main screens (light and dark) and the contrast, Dynamic Type and hit-target fixes it found | `08abe39` |
| V6-7 Security review | V67-F1…F8 fixed (migration 00042, `SCHOTY_DB_MAX_CONNS`) | `b04cede` |
| V6-7 Release checks | INSTALL gaps (audit log, author guide, `make test-plugin`), one web fix found by the release run (below), this report | `release/0.6.0` |

## Build identity

| Item | Value |
|---|---|
| Branch | `release/0.6.0` from `develop` at `08abe39`, plus `5cd68ec` (INSTALL), ``b361f5c`` (web fix) and the report and STATUS commit |
| Commit tested | ``b361f5c` (all commands below except the first, failed `make verify` on `5cd68ec` and the first `make scan`, also 0, on `5cd68ec`); the later report and STATUS commit changes documentation only` (all commands below) |
| Toolchain | Go 1.27.4, Node 26.14.0, pnpm 11.10.0, Xcode 27.2 (27B52), iPhone Duo simulator iOS 27.2, Docker 29.10.1, Compose v5.8.1 |
| Migration range | `00001` … `00042`; from the v0.5.0 schema (`00038`) v0.6 adds 00039 publications, 00040 plugins, 00041 audit viewer index, 00042 plugin backlog |
| ADRs | New: 0052 public boards, 0053 plugins, 0054 audit log viewer (each with its review changes). Updated: 0029 backup and restore (restore disables plugins and revokes publications, V67-F3) |
| New settings | `SCHOTY_PUBLIC_BOARDS`, `SCHOTY_PLUGIN_PRIVATE_HOSTS`, `SCHOTY_DB_MAX_CONNS` (all in `config check`, Compose and `.env.example`) |
| New dependencies | Go: `golang.org/x/net` moved from indirect to direct (IDNA), same version v0.63.0. New workspace packages `@schoty/plugin-sdk` (runtime dependency only `@schoty/sdk`) and `examples/plugin-hello`, dev dependencies already used in the workspace (`eslint`, `@eslint/js`, `@types/node`, `vitest`) |
| Versions | Unchanged, as in earlier releases: the server version comes from the image build argument, `MARKETING_VERSION` stays 0.1.0 and `apps/web` 0.0.1 |

## Test commands

| Command | Exit | Result |
|---|---|---|
| `make verify` (first run, on `5cd68ec`) | 2 | check-generated, lint, unit, contract, integration and `make test-agent` passed; browser E2E 38 passed, 1 failed (`v06.spec.ts` "keyboard-only audit log": 50 rows after Load more, 61 expected), 3 did not run; iOS and build not reached. Cause and fix below |
| `make verify` (on `b361f5c`) | 0 | check-generated; lint; unit (Go packages ok; TS SDK 15; editor 31 passed, 3 skipped; plugin SDK 81; web 14); contract (Go ok, TS 15, Swift 17); integration 311 test and subtest results passed, 0 failed, 0 skipped; `make test-agent` 27 passed; browser E2E 42 passed; `make test-ios` iPhone Duo iOS 27.2, 84 tests: 48 passed, 0 failed, 36 skipped without a product server (project regeneration unchanged); build |
| `SCHOTY_AUTH_PORT=18181 SCHOTY_FAKEGIT_PORT=18190 make test-ios-product` | 0 | iPhone Duo, iOS 27.2: 84 tests, 80 passed, 0 failed, 4 opt-in skips; web/iOS editor round trip 3/3. First run; no rerun needed |
| `make test-plugin` | 0 | Example plugin on a disposable stack: bootstrap; manifest fetched over verified TLS, validated, reviewed, installed; issue → the plugin's comment; unsigned, mis-signed, stale, replayed and malformed webhooks refused; uninstall → token refused |
| `SCHOTY_UPGRADE_FROM=v0.5.0 make test-upgrade` | 0 | v0.5.0 tree (tag object `614ea8a`, commit `fb14d68`, schema 38) → this tree (schema 42) in place; old image refuses the new schema; old backup restores into a clean new install |
| `make compose-smoke` | 0 | fresh install, guarded setup, restart, River dispatch |
| `make test-restore` | 0 | backup, verify, clean-instance restore; restored plugin disabled with no pending delivery, public board revoked until reactivated under the same URL |
| `make scan` (on `5cd68ec` and again on `b361f5c`) | 0 | govulncheck (server and adapter): no vulnerabilities; pnpm audit: no known vulnerabilities |

## Acceptance

| Gate | Evidence |
|---|---|
| E01 Public boards | `TestPublicBoards` (instance and organization settings, publish rights per role and setting, recent authentication, exact projection), `TestProjectPublishing`, `TestPublicBoards` config; web "keyboard-only publishing: two issues, two fields; public page shows exactly those; revoke → not found", "public boards: reactivate, rotate…", "public boards hidden while the instance turns them off" |
| E02 Publication isolation | `TestPublicBoards`: no description, comment, attachment, custom field, relation, other issue, project name, email or id in the public body; removal, move, trash, revoke, rotate, delete, archived project, publisher demoted, setting `off`, instance off → 404 on the next request; other organization 404; contributor/viewer/guest 403; `noindex` unless indexable (also on the `/p/` HTML), rate limit 429 (IPv4 and IPv6 /64), token and slug absent from logs; `TestPublicationEventFollowsProjectAdministration`; `make test-restore` (publication revoked on restore, same URL after reactivation); web public visits carry no cookie or `Authorization` and open no socket |
| E03 Plugins | `TestManifestFixtures`, `TestPluginManifestSchema`, `TestLinksAndHosts`, `TestPlugins` (review, `review_mismatch`, recent authentication, grants-only reach, scopes, `token_not_allowed`, ids-only links on the endpoint origin, no plugin identity in teams, automation or agent profiles); plugin SDK 81 unit tests on the shared fixtures; web keyboard-only install through the review screen, config form with server field errors, links with `rel="noopener noreferrer"`; iOS `PluginLinkTests`, `AccessibilityUITests.testIssueDetailWithPluginLink`. No plugin code is loaded by the server or the web app (manifests are pasted, never fetched) |
| E04 Plugin webhooks | `TestSignatureVectors`, `TestPlugins` (one signed ids-only delivery per event, same `Schoty-Webhook-Id` on retry, 503 retried, 400 and redirects dropped, private address refused unless allowlisted, access rechecked at delivery, disable → token 401 and no delivery, uninstall → token 401, identity inactive, pending deliveries dropped), `TestPluginWebhooksSmallPool`, `TestPluginWebhookBacklog`, `TestLockMissSnooze`; `make test-plugin` (example installed against a real server over verified TLS; comment appears; unsigned, wrong-secret, stale and replayed webhooks 401) |
| E05 Admin and accessibility | `TestAuditViewer` (owner/admin only, tokens refused, instance events only to instance administrators, filters, paging stable under inserts); web keyboard-only audit log journey; axe (WCAG 2.2 AA) on every authenticated page, setup, consent and the public page in all states, zero violations; iOS `AccessibilityUITests` (sign-in, sidebar, list, issue detail, board, schedule, dashboard, settings, inbox, dark mode, Dynamic Type growth) pass with the recorded exclusions (STATUS V6-6) |
| E06 Regression | `make verify` (includes `make test-e2e` and `make test-ios`), `make test-ios-product`, upgrade from v0.5.0, `make compose-smoke`, `make test-restore`, `make scan` |

## Security review

Per-slice reviews found 0 critical and 0 high issues (V6-1 F1–F6, V6-2 F1–F8, V6-3 F1–F3, V6-4 F1–F10, V6-5 F1–F7, V6-6 F1–F9; all fixed). The independent V6-7 review of the new surfaces found 1 high, 2 medium and 5 low, all fixed with regression tests that fail without the fix (STATUS "V6-7 — security review"):

| ID | Severity | Finding | State |
|---|---|---|---|
| V67-F1 | high | Webhook jobs held up to three pooled connections each; 8 workers could exhaust the pool and stall the instance | Fixed: one connection per job; pool sized by `SCHOTY_DB_MAX_CONNS` (default 50) |
| V67-F2 | medium | Unbounded webhook backlog per install | Fixed: 1,000 unfinished per install, then `dropped`/`backlog_full` with an hourly audit entry; no deliveries of an install's own changes; lock-miss backoff |
| V67-F3 | medium | Restore left plugins and publications live | Fixed: restore disables installs, drops queued deliveries and revokes publications (`make test-restore` covers it) |
| V67-F4 | low | `/p/` page header ran the full projection | Fixed: indexable lookup without projection |
| V67-F5 | low | Publishing without recent authentication | Fixed: create, rotate, reactivate, indexable on and widening `publicBoards` need it |
| V67-F6 | low | Public page did not name the publisher | Fixed: `organizationName`, "Published by …" |
| V67-F7 | low | Webhook secrets and publication tokens not redacted by shape | Fixed: `schoty_whs_`/`schoty_pub_` redaction, prefixed tokens (old tokens still served) |
| V67-F8 | low | User search offered plugin identities | Fixed: grants-only rule in search |

Reviewed and clean in V6-7: public projection, token handling, plugin reach, install review, webhook signing, SSRF guard, uninstall/disable, audit viewer authorization, export/import/migrations/config, issue moves, web public page.

## Remaining defects and notes

- **Fixed in this run (`b361f5c`, needs to reach `develop`):** a live event cancelled a "Load more" in flight. The web client refetches every query of the organization on most realtime events (React Query `invalidateQueries`, which cancels a fetch in flight); for an infinite query that dropped the next page being loaded and refetched only the pages already shown, so the click was lost. The release run's audit log test hit it: its 55 publication edits produced events that arrived while Load more was loading (50 rows instead of 61). It affected every Load more list (issue list, saved view list, board, agent runs and events, audit log) in an active organization. Now `invalidateScope` refetches a query that is loading another page only after that page lands. Unit test `realtime.test.ts` (fails without the fix: pages `[0]` instead of `[0, 1]`); `make lint` → 0, then the full `make verify` → 0.
- Real APNs delivery and real-device push, Live Activity and widget runs still need the operator's Apple team, signing and APNs key (unchanged from v0.5).
- Third-party plugin hosting is exercised only with `examples/plugin-hello` on a private Compose network (`SCHOTY_PLUGIN_PRIVATE_HOSTS=plugin`, throwaway CA); no plugin on a public HTTPS host has been installed. The web journey installs an inline manifest whose endpoint is never reached.
- A screen-reader pass (VoiceOver, a desktop screen reader) of the new web and iOS screens has not been done; the evidence is axe (web) and `performAccessibilityAudit()` (iOS) with the exclusions recorded in STATUS V6-6. Pointer-only interactions beyond the keyboard journeys are not separately covered.
- iOS sign-in flake ("workspace did not open", `RealtimeUITests` and once an audit test during V6-6 development) is known and not fixed; it did not occur in this run. Suspected cause and next step are in STATUS V6-6.
- Public board, schedule, dashboard data and audit read rate limits are in-process; several replicas would each allow their own budget.
- Public board URLs appear in a reverse proxy's access logs; INSTALL says to exclude `/p/` and `/api/v1/public/boards/` or treat those logs as holding live links.
- A webhook request already in flight when a plugin is disabled or uninstalled is not recalled (≤ 10 s window, ADR 0053).
- Earlier notes still apply: hosted APNs relay deferred, no live issue-to-PR demonstration (v0.4 C07), no live GitLab evidence (v0.3), and `v0.1.0`-tagged (Atlas) installs need a rename before upgrading.

## Operator actions

- Review and push `release/0.6.0`; merge it (including `b361f5c`) back into `develop` so the `release-gate` check passes.
- Open the pull request from `release/0.6.0` into `main`, merge with a merge commit, and create the signed `v0.6.0` tag.
- For real deployments: leave `SCHOTY_PUBLIC_BOARDS` off unless needed, exclude public board paths from proxy logs, set `SCHOTY_PLUGIN_PRIVATE_HOSTS` only for trusted LAN plugin hosts, and keep `SCHOTY_DB_MAX_CONNS` below the database's `max_connections`.
