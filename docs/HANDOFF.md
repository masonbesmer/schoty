# Agent handoff — P4-4 native real-time stream (2026-12-01)

You are picking up the Schoty build as lead implementation agent. This file tells you where things stand, how to verify it, how the code is organised, and exactly what to do next. It does not replace the spec: `AGENTS.md` and `docs/00`–`12` are authoritative, `docs/STATUS.md` is the evidence ledger, `docs/adr/` records every decision taken so far.

## 1. Read first (in this order, ~20 min)
1. `AGENTS.md` — operating rules (no fabricated results, no push/sign/publish without operator authorization, ADR for security/schema/contract changes).
2. This file.
3. `docs/STATUS.md` — task log with commands and outcomes; G0 evaluation table.
4. `docs/adr/0001`–`0028` — project decisions and compatibility pins.
5. `docs/10-implementation.md` (Phase 3) and `docs/11-acceptance.md` (M01–M20).
6. For Phase 4, read `docs/07-ios.md`, ADRs 0003, 0005, 0007, 0013, and 0023, and acceptance M14 and M15.

## 2. Where things stand
- `main` holds all completed work through P4-4. Each task gets its own branch from `main` (for example `p3-4-realtime`) and is merged back into `main` locally when its gates pass. The private GitHub repository is `masonbesmer/schoty`.
- Phases done: Phase 0 proofs (with blockers below), **Phase 1** infrastructure and identity, **Phase 2** issue domain, and **Phase 3** web MVP (G3 passed locally).
- G0 is blocked on a real OIDC provider and live GitHub integration evidence. G1 passed with product password and passkey sign-in on the physical Duo over trusted LAN HTTPS. G2 passed the local PostgreSQL issue and authorization tests. See `docs/STATUS.md` and `docs/evidence/g1/README.md`.

| Area | State | Evidence |
|---|---|---|
| OpenAPI → Go/TS/Swift clients | Includes scoped discovery, issue listing, and saved views | ADRs 0002 and 0019, `task test-contract` |
| iOS project, Duo layout | Done on simulator **and physical Duo** (closed/partial/open, draft kept) | ADR 0003, `docs/evidence/p0-4*` |
| Rich-text editor + WKWebView bridge | Done (lossless round trip on device) | ADR 0005 |
| Tenancy (composite FKs + RLS), River outbox, rank keys | Done | ADR 0004 |
| LAN TLS + passkey + native PKCE on hardware | Product password and passkey sign-in passed on the physical Duo | `docs/evidence/g1/` |
| Server/Compose/metrics/readiness | Done, `task compose-smoke` PASS | STATUS P1-1 |
| Identity API (setup, passwords, invites, reset, sessions, TOTP, passkeys, native code flow, OIDC) | Done at API level | ADR 0008, STATUS P1-2 |
| Org access foundation | Membership schema and scoped discovery, organization API, policy matrix, first workspace/team/private project at setup | ADR 0009, STATUS P1-3A |
| Organization membership and invitations | Scoped issuance, listing, revocation, same-account redemption, versioned role changes, removal, and last-owner protection | ADR 0010, STATUS P1-3B |
| Team and project administration | Team rosters, scoped grants, project archive and restore, and the P1-3 two-org policy matrix | ADR 0011, STATUS P1-3C |
| Outbox dispatch and internal delivery | Transactional River enqueue, durable deduplication, and session and resource rechecks | ADR 0012, STATUS P1-4 |
| Web UI | Auth, security settings, workspace shell, project lists, boards with drag/drop and keyboard moves, search, issue detail, create, trash and restore, Settings (access, types/fields, workflows, board columns, view sharing) | P1-5, ADRs 0021–0022, STATUS P3-2/P3-3 |
| iOS sign-in against product server | PKCE, Keychain, refresh, per-account `APISession`, switching, revocation prompt, two-instance test | P1-5, P4-1, ADR 0025 |
| Authorized search, issue listing, and saved views | Search over readable projects, typed filters and sorting, and personal or shared views | ADR 0019, STATUS P2-6 |
| Web UX and accessibility | Themes, resizable panes, mobile menu, command palette, axe WCAG AA checks, keyboard and 200% text tests | ADR 0024, STATUS P3-5 |
| Real-time events and presence | WebSocket `/api/v1/events`, sealed resume cursors, access-change resync, revocation, issue presence, web and iOS stream clients | ADRs 0023 and 0028, STATUS P3-4/P4-4 |
| Board columns, ranks, and moves | Status columns per view, multi-project mappings with defaults, per-column ranks, atomic transition and rank moves, publication remapping | ADR 0020, STATUS P3-1 |
| Backup and restore | Daily River job and `schoty admin backup create/list/verify/restore`, local or S3 target, optional age encryption, retention, offline clean-installation restore | ADR 0029, STATUS P5-3, `task test-restore` |

## 3. Verify the checkpoint (run before changing anything)
Prereqs are in `docs/STATUS.md` P0-1 (Go 1.27.5, Node 26 + pnpm 11.10.0, Docker Desktop running, Xcode 27.2, XcodeGen). Start Docker Desktop first if `docker info` fails.

```sh
task bootstrap                 # pnpm install --frozen-lockfile, go mod download
task check-generated           # regenerates Go/sqlc/TS/Swift/editor bundle; must leave no diff
task lint test-unit test-contract
task test-integration          # real PostgreSQL 18 in disposable compose project "schoty-test"
task compose-smoke             # fresh install of the 2 services, ~2–4 min
task test-ios                  # optional, macOS: regen-diff + device/sim build + tests on "iPhone Duo" simulator
```
See the STATUS G1 review for the latest results. `task test-e2e` runs browser auth. `task test-ios-product` adds a product-server simulator test. `task test-restore` runs the clean-installation backup and restore drill on two disposable Compose projects (~2 min).

## 4. Code map
```
packages/api-contract/openapi.yaml   ← single source of truth for the HTTP API
apps/server/
  cmd/server/main.go                 schoty serve|migrate|config check|healthcheck|admin setup-token
  internal/api/api.gen.go            GENERATED (oapi-codegen strict chi server)
  internal/config/                   env config; secrets only via *_FILE
  internal/db/migrations/            goose SQL, embedded (deviation from docs/01 layout, ADR 0004)
  internal/db/queries/*.sql          sqlc input → internal/db/sqlcdb (GENERATED)
  internal/db/db.go                  Migrate, Connect, InOrgTx (RLS scope), SetAppRolePassword
  internal/db/dbtest/                per-test fresh DB, cloned from a migrated template (needs SCHOTY_TEST_DATABASE_URL; task sets it; SCHOTY_TEST_NO_TEMPLATE=1 migrates each one, ADR 0202)
  internal/httpserver/               router, middleware (request id, log, recover, CSRF/Origin, auth), handlers
  internal/identity/                 all account/session/MFA/passkey/native/OIDC logic + audit
  internal/access/                   pure organization and project permission decisions
  internal/customfield/              typed field and filter validation
  internal/workflow/                 workflow definition and rule tree validation
  internal/richtext/                 version 1 editor validation and reference rewriting
  internal/attachment/               private bounded file storage and cleanup jobs
  internal/backup/                   archives (snapshot + objects + manifest), age encryption, local/S3 stores, retention, schedule, restore
  internal/outbox/                   transactional River writer, dispatcher, and authorized delivery
  internal/tenancy/                  organization and membership services, scoped invitations, tenant audit/outbox writes, bootstrap
  internal/rank/                     fractional rank keys
  internal/git/github/               webhook verify + normalize (fixtures only so far)
  internal/web/                      embeds apps/web build output (dist is git-ignored except .gitkeep)
apps/web/                            React auth, account security, and organization/project shell
apps/ios/                            project.yml → committed Schoty.xcodeproj; Sources/{App,Accounts,Issues,Layout,Editor,Health}
packages/sdk-typescript|sdk-swift    GENERATED clients (+ hand-written Middleware.swift / index.ts wrappers)
packages/editor/                     shared Tiptap schema, bridge, mobile bundle → apps/ios/Resources/Editor
deploy/                              Dockerfile, compose.test.yaml, init-secrets.sh, compose-smoke.sh
```

## 5. How to add a feature here (conventions that tests and reviews rely on)
1. **Contract first**: edit `openapi.yaml` (follow ADR 0002: nullable PATCH fields use wrapper objects; header values with quotes need the Swift middleware), then `task generate`. Never hand-edit generated files.
2. **Schema**: add a *new* migration `0000N_name.sql` (goose `-- +goose Up/Down`). **Never edit a committed migration** (00003 exists because of this rule). Tenant tables: `org_id` + composite `(org_id, id)` FKs + `ENABLE/FORCE ROW LEVEL SECURITY` + `tenant_isolation` policy + grants to `schoty_app` — copy the DO-block pattern from 00001.
3. **Queries**: write SQL in `internal/db/queries/*.sql`, run `go tool sqlc generate` (or `task generate-sqlc`). Tenant reads/writes go through `db.InOrgTx(ctx, pool, orgID, fn)`; never query tenant tables outside it.
4. **Service**: domain logic in a service package with explicit transactions (`s.tx`), audit in the same transaction, safe sentinel errors (`ErrNotFound`, `ErrForbidden`, ...).
5. **Handler**: implement the generated strict method in `internal/httpserver`; use `h.signedIn(ctx)` (refuses MFA-pending), map errors to problem+json via a `*Problem` helper (`identityProblem`, `mfaProblem`, `passkeyProblem` show the pattern). Return 404 for inaccessible objects, 403 only for known-scope denials (docs/03).
6. **Tests**: `//go:build integration` + `dbtest.New(t)` for anything touching the DB, and `t.Parallel()` first unless the test changes process-wide state, contends on purpose or asserts a duration (then a `// Serial (ADR 0202): why` line); include negative/authz cases; for concurrency use `sync.WaitGroup.Go`. HTTP tests use the `client` helper in `internal/httpserver/auth_integration_test.go` (send `sameOrigin` header on unsafe methods).
7. **Gates before every commit**: `task check-generated lint test-unit test-contract test-integration` (+ `test-ios` if Swift/editor touched). Update `docs/STATUS.md` with commands and outcomes; ADR when security/schema/contract decisions change. Commit messages end with the attribution line used in history.

Security invariants already relied on (keep them true):
- Unsafe `/api` requests without a Bearer token must carry the exact instance Origin (`authenticate` middleware). New CSRF exemptions go in `csrfExempt` with a justification.
- Native authorization codes and authentication ceremonies are consumed by a committed `DELETE … RETURNING` before verification. Organization invitations mark their one-time claim inside the same transaction as membership creation and related events.
- Secrets are stored hashed (`identity.HashSecret`) or AES-GCM sealed with the master key (`seal/open`, context-bound AAD). Nothing secret goes in logs, audit details, URLs or fixtures.
- Post-login redirects go through `identity.SafeNext`.

## 6. Next work, in order
### P1-3 checkpoint
The organization, team, project, membership, and grant APIs pass the P1-3 two-org permission matrix. Use the project policy for future issue, search, attachment, and replay endpoints. Issue key aliases and cross-project issue references belong to Phase 2. Access administration screens belong to P3-3.

### P1-4 checkpoint
`outbox.Writer.Append` is the write path for tenant outbox rows. It inserts the River job inside the mutation transaction. `outbox.Delivery.Deliver` is the internal authorization boundary for replay. P3-4 must use it at actual handoff and keep external cursors opaque and bound to their authorized scope. See ADR 0012.

### P1-5 checkpoint
The browser auth pages and workspace shell use the product API. The iOS account picker uses the consent flow, device-only Keychain storage and server-verified instance IDs. See ADR 0013. The Playwright tests cover browser consent. The product-server simulator test exercises the generated Swift client, exchange, refresh and revocation. The operator completed the trusted LAN authentication run on a signed physical Duo build during G1.

### P2-1 checkpoint
The issue API supports quick/full create, UUID and historical-key lookup, authorized pagination, versioned edit, same-org move, trash, and restore. [ADR 0014](adr/0014-issue-foundation.md) records the move, retry, and delivery rules. Extend the issue type bindings in P2-2 and the lifecycle checks in P2-3 and P2-4 as those capabilities arrive.

### P2-2 checkpoint
Organization issue types and typed custom fields are configurable through the API. Project/type bindings drive field validation, defaults, and project-scoped filters. Use the preview and mapping flow for incompatible field changes. [ADR 0015](adr/0015-typed-custom-fields.md) describes deactivation, historical values, and the transaction boundary.

### P2-3 checkpoint
Issues support same-project parents and paged direct children. Move and trash enforce explicit detachment. Blocker, related, and duplicate links use canonical storage, and read and delivery authorization check both endpoints in their current projects. [ADR 0016](adr/0016-issue-hierarchy-and-relations.md) records the graph and lifecycle rules.

### P2-4 checkpoint
Project/type bindings can point to published workflow versions. Issue transitions evaluate the typed rules and warnings transactionally. Publishing requires a current preview and explicit mappings for statuses still in use. [ADR 0017](adr/0017-versioned-workflows.md) records the engine, migration, and permission rules. P3-1 must integrate board column mappings into publication preview and application.

### P2-5 checkpoint
The issue API supports threaded comments, server-validated editor documents, scoped reference redaction, verified attachment uploads, quotas, and activity. [ADR 0018](adr/0018-issue-collaboration-and-attachments.md) documents the storage and authorization boundaries. Use the authorized document projection and exclude inaccessible references when building search snippets.

### P2-6 checkpoint
The search API returns authorized issue, project, label, and user matches. The issue query endpoint and saved-view results use the same typed filters and keyset pagination. [ADR 0019](adr/0019-authorized-search-and-saved-views.md) records ownership, scope changes, and filter redaction.

### P3-1 checkpoint
Saved views carry status columns with per-project/type mappings and defaults. `GET/PUT /views/{view}/columns`, `GET /views/{view}/cards`, `POST /views/{view}/move-card` and `/reorder` are in the contract. A move applies the workflow transition and the rank in one transaction, and returns `409 transition_choice_required` with candidates when it cannot choose. Workflow publication previews and re-points or deletes board mappings for removed statuses. [ADR 0020](adr/0020-board-columns-ranks-and-moves.md) records the rules. Boards group only by status; other groupings from docs/05 are not built yet.

### P3-2 checkpoint
The web workspace (`apps/web/src`) uses TanStack Query with keys scoped to user and organization, and query-string routes on `/` (`org`, `project`, `view`, `issue`, `q`, `trash`). Screens: project issue list with sort, quick add and full create; trash and restore; boards with status columns, drag/drop, Alt+Arrow and a Move dialog, the transition prompt, and the unmapped group; grouped search with suggestions; and an issue panel with transitions, a Tiptap description, a conflict-preserving save, children, comments, and trash. `ProjectIssueType.statuses` now gives readers the bound workflow statuses. The browser specs run in a fixed order (auth → issues → totp) through Playwright project dependencies. See [ADR 0021](adr/0021-web-workspace-client.md).

### P3-3 checkpoint
Settings (`apps/web/src/admin/`) covers members and invitations (with the recent-auth retry), teams and rosters, managed projects (settings, archive, grants, type activation, field bindings, workflow binding), issue types, custom fields (preview and explicit clear), and the workflow draft editor with preview and publish. Boards have a column editor and view sharing. Issue create and detail render typed custom fields; person fields are read-only. `e2e/admin.spec.ts` proves a published workflow, field binding, and column mapping change the board, including the transition prompt, and that a member is denied. See [ADR 0022](adr/0022-web-administration.md).

### P3-4 checkpoint
`internal/realtime` serves `GET /api/v1/events`: cookie handshakes need the exact instance Origin, cursors are AES-GCM sealed per process and bound to user/session/org, `Delivery.Head` plus a client refetch gives a race-free snapshot, staging wakes subscribers in-process, heartbeats re-verify the session, access-fingerprint changes send `resync_required`, and denials send `permission_revoked` with close 4403. Presence is in memory with a 60-second TTL and a read check per announcement. The web stream client (`apps/web/src/realtime.tsx`) reconnects with jittered backoff, deduplicates, ignores stale versions, invalidates targeted queries, resets the cache on access change, and keeps edited drafts when remote versions arrive. See [ADR 0023](adr/0023-realtime-event-stream.md). The iOS client (P4-4) must implement the same protocol with the bearer header.

### P3-5 checkpoint (G3)
Themes (system/light/dark, stored per device), rem-based type at the browser's text size, resizable navigation and issue panel with keyboard splitters, a narrow-screen Menu, and a Ctrl/Cmd+K command palette. `e2e/ux.spec.ts` requires zero axe WCAG 2.2 AA violations on the login, project list, board, issue panel, and settings in both themes and on a phone, plus keyboard-only, splitter, and 200% text checks. See [ADR 0024](adr/0024-web-ux-accessibility.md). G3 passed locally; see STATUS.

Open web gaps (track them, do not drop): pixel-diff visual regression baselines, assignee and label pickers, person-field picker (needs a scoped user lookup), organization role refresh without reload, LAN event latency measurement (M20). Native: no UI test drives the photo/file pickers or `IssueAPI.attach`; comment authors show as You/Member; `AccountsTests.revokedSessionClearsContentAndOnlyThatAccount` flaked once.

### P4-1 checkpoint
`AccountScreenModel.session` is the open `APISession` for the active account. Feature models must take it from there and call the generated client through `session.run { … }`. Never build another client or hold a session past a switch. Closing a session makes late responses throw `CancellationError`. `task test-ios-product` starts two disposable instances. See [ADR 0025](adr/0025-native-api-sessions.md).

### P4-2 checkpoint
`SchotyRoot` shows `WorkspaceView` (projects, boards, search → list/board/search → issue detail) keyed by session and organization. `WorkspaceStore` holds `IssueAPI` and the type cache; call `changed()` after a mutation to reload screens. The description is read-only plain text until the P4-3 editor. `IssueWorkflowUITests` is the real-API E2E; the Debug-only `SCHOTY_UITEST_*` launch hook signs it in. See [ADR 0026](adr/0026-native-issue-screens.md).

### P4-3 checkpoint
`IssueDetailView` owns two `EditorController`s per opened issue (description, comment composer), created in `load()`. The description edit lives in `IssueDraft.description` and saves with the issue. `EditorToolbar` sits above the keyboard for the focused editor (bridge `focus` event). `CommentsSection` and `AttachmentsSection` use `CollaborationAPI.swift`. Attachment images are served by `AttachmentSchemeHandler` through the session. `CollaborationUITests` plus `packages/editor/test/roundtrip.test.ts` (run by `task test-ios-product`) prove the web↔iOS round trip. See [ADR 0027](adr/0027-native-editor-comments-attachments.md).

### P4-4 checkpoint
`WorkspaceStore.stream` (`EventStream`) runs for the life of `WorkspaceView` and closes with the `APISession` (`onClose`). Events bump `store.revision`; screens reload canonical state. `IssueDetailView` keeps edited drafts across reloads, shows remote-update and conflict notices at the top, and announces presence through `store.stream.watch`. `RealtimeUITests` is the two-user E2E (the runner invites "Realtime Peer"). The editor bridge's `setEditable` no longer emits a change. See [ADR 0028](adr/0028-native-event-stream.md).

Continue with P4-5 (Duo layouts, rotation, partial fold, physical device check; needs fresh operator authorization to sign and install).

### P5-3 checkpoint
`internal/backup` writes one tar.gz (optionally age-encrypted) stream: COPY text per table in foreign-key order, attachment objects, and a trailing checksummed manifest. `Create` reads a repeatable-read snapshot while holding `db.BackupBarrier`. Any code that deletes an object a committed row may reference must first call `db.TryHoldBackupBarrier` in its transaction (the attachment cleanup job does). New tables are picked up automatically. A new FK cycle between tables makes backup fail, so keep FKs acyclic or extend the ordering. Migration seed rows are fine (restore truncates them first), and user triggers are off during the load because their effects are already in the archived rows. River queue hooks now take `*river.Config` so packages can add periodic jobs. When P5-1 adds GitHub polling, restore must leave it paused until the operator confirms (ADR 0029). P5-4 adds the admin UI, status, and metrics on top of `backup.Job`.

### P5-4 checkpoint
Backups are run by `backup.Scheduler.Tick` (River periodic `schoty_backup_tick`, every minute): it closes stale `running` rows (heartbeat older than 3 minutes), claims a queued manual run or the due daily slot, and records the result in `backup_runs`. Schedule and retention live in `instance_settings.backup_*` once an admin saves them; NULL means the `SCHOTY_BACKUP_*` defaults. `backup.Admin` (nil `Job` = unavailable, with `Reason`) serves `/admin/backups*` for instance admins. Restore marks restored active runs `interrupted`, only when the archive has the table. Org export is `tenancy.BeginExport` (NDJSON, explicit table allowlist in `exportTables`; add new org tables there deliberately). `/metrics` gains a scrape-time `opsCollector`; keep its labels to fixed kinds/states. `task test-upgrade` builds the commit before the newest migration and checks in-place upgrade, downgrade refusal, and old-archive restore; `task test-perf` runs the M20 fixture under 2 vCPU/1 GB. See ADRs 0030 and 0031.

### P5-1 checkpoint
GitHub lives in `internal/git/github` (REST client with the SSRF-guarded `HTTPClient`, PAT and App token sources, webhook verify/normalize) and `internal/tenancy/git.go`/`git_sync.go` (connections, repositories, mappings, links, webhook processing, poller). `tenancy.Service.EnableGit` turns it on; serve enables it whenever a master key is configured. Links are written only through `applyLink`/`upsertLink` (freshness rule, key resolution limited to mapped projects). The webhook route is a plain chi route registered next to `/api/v1/events` and is matched by `isGitWebhook` for the CSRF exemption. P5-2 builds the web/iOS screens on these endpoints and on `issue.git_links_changed` events. See ADR 0032.

### P5-2 checkpoint
Web: `apps/web/src/admin/GitHub.tsx` (Settings › GitHub) and `apps/web/src/GitLinks.tsx` (issue panel; query key `["issue", id, "git-links"]`, so issue events refresh it). iOS: `Sources/Issues/GitLinksSection.swift` (read-only, always present in the form so its `.task` runs). Real-GitHub client tests are opt-in: `task test-e2e-github` and `task test-ios-github` use the fixture token and repository (defaults `GITHUB_TOKEN_FILE`, `GITHUB_FIXTURE_REPO` in Taskfile.yml); without them the GitHub Playwright project is omitted and `GitHubUITests` skips.

## 7. Open blockers and operator decisions
| Item | Blocks | What is needed |
|---|---|---|
| ~~Registered GitHub App; public HTTPS endpoint for real webhooks~~ Done 2026-12-02 | M13 passes; App credentials in `~/.schoty-dev-github-app/` (0600), `task test-github-app-live` | Fixture repo `masonbesmer/schoty-github-fixture` (private, PR #1 "START-1 …", `fixture-ci` success status) and a fine-grained read-only token for it only in `~/.schoty-dev-github-token` (0600, expires 2027-01-01) exist; `task test-github-live` uses them |
| GitHub Actions never runs on the private repo | CI evidence, AMD64 evidence (M17) | Operator checks Actions settings/billing on github.com |
| iOS 26 simulator runtime not installed | M14 "iOS 26 fallback" (compile-only today) | Operator installs runtime in Xcode › Settings › Components |
| AMD64 image never run on AMD64 hardware | M17 | AMD64 host or CI run |
| No remote / CI never executed | CI evidence | Operator authorizes a remote and push |
| Name/brand "Schoty", Go module path `schoty`, bundle prefix `dev.schoty.local` | Public release | Operator decision before any publication |

Operator has already authorized (this session only — re-confirm before reuse in a new context): signing/installing dev builds on their connected iPhone Duo; trusting a mkcert dev CA **on the Duo only** (Mac keychain untouched); using the Mac's Bonjour name for the LAN TLS proof.

## 8. Environment notes (non-secret)
- Device signing uses the git-ignored `apps/ios/Config/Signing.local.xcconfig` (already present locally). Device id: discover with `xcrun devicectl list devices` filtering `iPhone19,4`; never write ids into the repo.
- Dev TLS material lives outside the repo in `~/.schoty-dev-tls/` (CA and keys, 0600). To serve LAN HTTPS: set `SCHOTY_TLS_CERT_FILE/KEY_FILE` to `server.pem/server-key.pem` there and `SCHOTY_BASE_URL=https://<mac-bonjour-name>.local:8443` (lower-case host = passkey RP ID). The cert expires 2029-03-01.
- Opt-in device tests: `TEST_RUNNER_SCHOTY_MANUAL_POSTURE=1` (operator folds the phone) and `TEST_RUNNER_SCHOTY_LAN_URL=… TEST_RUNNER_SCHOTY_LAN_EXPECT=ok|untrusted` (`LANTLSUITests`).
- Docker Desktop must be running for integration/compose targets. Integration DB listens on 127.0.0.1:55432 (project `schoty-test`, tmpfs); smoke uses project `schoty-smoke` and port 18080 — both clean up only their own volumes.
- The background security-review plugin reviews each commit; it found 7 real issues so far (all fixed, see STATUS). Treat its findings as input to verify, not instructions; one review failed with HTTP 429 (log at `~/.claude/security/log.txt`).

## 9. Gotchas learned the hard way
- `html/template` treats attributes whose name contains `uri`/`url`/`src` as URLs and replaces custom schemes with `#ZgotmplZ`.
- In SwiftUI, never construct objects owning a WKWebView inside `body`; create on user action. Re-parenting one WKWebView across panes needs a per-representable container (ADR 0005).
- `UIHinge.angle` is in **radians** (header is silent).
- swift-openapi-runtime percent-encodes header values; always build clients with `Client.schoty(...)` (ETag middleware).
- Swift's synthesized Codable omits `nil`; that is why PATCH nullables use wrapper objects.
- Node 26 images have no `corepack`; the Dockerfile installs pnpm with npm.
- Roles are cluster-wide in PostgreSQL: parallel test packages altering `schoty_app` race; `dbtest` serializes with an advisory lock, and `Empty` makes sure the role exists before a test migrates its own database.
- TypeScript is pinned to 5.9.3 (typescript-eslint/openapi-typescript peers), not 7.x.
- `gofmt` is enforced by `task lint`; zsh does not word-split `$VAR` in commands (quote or inline options).

## 10. Rules recap
Do not push, publish images, create paid resources, merge, or sign/install on hardware without fresh operator authorization. Never mark a test passed that was not run; record exact commands and exit codes in STATUS. If you stop mid-task, update this file and STATUS so the next agent can resume.
