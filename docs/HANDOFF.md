# Agent handoff — checkpoint after P1-2 (2026-11-29)

You are picking up the Atlas build as lead implementation agent. This file tells you where things stand, how to verify it, how the code is organised, and exactly what to do next. It does not replace the spec: `AGENTS.md` and `docs/00`–`12` are authoritative, `docs/STATUS.md` is the evidence ledger, `docs/adr/` records every decision taken so far.

## 1. Read first (in this order, ~20 min)
1. `AGENTS.md` — operating rules (no fabricated results, no push/sign/publish without operator authorization, ADR for security/schema/contract changes).
2. This file.
3. `docs/STATUS.md` — task log with commands and outcomes; G0 evaluation table.
4. `docs/adr/0001`–`0008` — pins and decisions you must stay consistent with.
5. `docs/10-implementation.md` (Phase 1 table) and `docs/11-acceptance.md` (M01–M20).
6. For P1-3 specifically: `docs/03-security.md` (role table), `docs/02-domain.md` (entity catalog: organizations, org_memberships, teams, team_memberships, projects, project_grants).

## 2. Where things stand
- Local `main`, 25 commits, latest `212bf22`. **Nothing has been pushed**; no remote is configured. CI (`.github/workflows/ci.yml`) has never run.
- Phases done: Phase 0 proofs (with blockers below), **P1-1** (server, Compose, ops) and **P1-2** (identity, API level).
- Gate status: G0 blocked only on OIDC-with-real-IdP and live GitHub; G1 in progress (P1-3, P1-4, P1-5 remain).

| Area | State | Evidence |
|---|---|---|
| OpenAPI → Go/TS/Swift clients | Done, 35 operations | ADR 0002, `make test-contract` |
| iOS project, Duo layout | Done on simulator **and physical Duo** (closed/partial/open, draft kept) | ADR 0003, `docs/evidence/p0-4*` |
| Rich-text editor + WKWebView bridge | Done (lossless round trip on device) | ADR 0005 |
| Tenancy (composite FKs + RLS), River outbox, rank keys | Done | ADR 0004 |
| LAN TLS + passkey + native PKCE on hardware | Done via proof binary `cmd/authpoc` | ADR 0007, `docs/evidence/p0-5` |
| Server/Compose/metrics/readiness | Done, `make compose-smoke` PASS | STATUS P1-1 |
| Identity API (setup, passwords, invites, reset, sessions, TOTP, passkeys, native code flow, OIDC) | Done at API level | ADR 0008, STATUS P1-2 |
| Web UI | Only a readiness page | P1-5 |
| iOS sign-in against product server | **Not done**; app still targets `authpoc` endpoints | P1-5 / P4-1 |

## 3. Verify the checkpoint (run before changing anything)
Prereqs are in `docs/STATUS.md` P0-1 (Go 1.27.4, Node 26 + pnpm 11.10.0, Docker Desktop running, Xcode 27.2, XcodeGen). Start Docker Desktop first if `docker info` fails.

```sh
make bootstrap                 # pnpm install --frozen-lockfile, go mod download
make check-generated           # regenerates Go/sqlc/TS/Swift/editor bundle; must leave no diff
make lint test-unit test-contract
make test-integration          # real PostgreSQL 18 in disposable compose project "atlas-test"
make compose-smoke             # fresh install of the 2 services, ~2–4 min
make test-ios                  # optional, macOS: regen-diff + device/sim build + tests on "iPhone Duo" simulator
```
All of these exited 0 at `212bf22` (compose-smoke last ran at `79e2001`; re-run it). `make verify` **fails by design** because `test-e2e` and `test-restore` still exit 1 with their owning task IDs — never stub them to pass.

## 4. Code map
```
packages/api-contract/openapi.yaml   ← single source of truth for the HTTP API
apps/server/
  cmd/server/main.go                 atlas serve|migrate|config check|healthcheck|admin setup-token
  cmd/authpoc/                       P0-5 proof binary only (in-memory); do not extend, delete after P1-5
  internal/api/api.gen.go            GENERATED (oapi-codegen strict chi server)
  internal/config/                   env config; secrets only via *_FILE
  internal/db/migrations/            goose SQL, embedded (deviation from docs/01 layout, ADR 0004)
  internal/db/queries/*.sql          sqlc input → internal/db/sqlcdb (GENERATED)
  internal/db/db.go                  Migrate, Connect, InOrgTx (RLS scope), SetAppRolePassword
  internal/db/dbtest/                per-test fresh DB (needs ATLAS_TEST_DATABASE_URL; make target sets it)
  internal/httpserver/               router, middleware (request id, log, recover, CSRF/Origin, auth), handlers
  internal/identity/                 all account/session/MFA/passkey/native/OIDC logic + audit
  internal/rank/                     fractional rank keys
  internal/git/github/               webhook verify + normalize (fixtures only so far)
  internal/web/                      embeds apps/web build output (dist is git-ignored except .gitkeep)
apps/web/                            React 19 + strict TS readiness page (P1-5 builds the real shell)
apps/ios/                            project.yml → committed Atlas.xcodeproj; Sources/{App,Layout,Editor,Health}
packages/sdk-typescript|sdk-swift    GENERATED clients (+ hand-written Middleware.swift / index.ts wrappers)
packages/editor/                     shared Tiptap schema, bridge, mobile bundle → apps/ios/Resources/Editor
deploy/                              Dockerfile, compose.test.yaml, init-secrets.sh, compose-smoke.sh
```

## 5. How to add a feature here (conventions that tests and reviews rely on)
1. **Contract first**: edit `openapi.yaml` (follow ADR 0002: nullable PATCH fields use wrapper objects; header values with quotes need the Swift middleware), then `make generate`. Never hand-edit generated files.
2. **Schema**: add a *new* migration `0000N_name.sql` (goose `-- +goose Up/Down`). **Never edit a committed migration** (00003 exists because of this rule). Tenant tables: `org_id` + composite `(org_id, id)` FKs + `ENABLE/FORCE ROW LEVEL SECURITY` + `tenant_isolation` policy + grants to `atlas_app` — copy the DO-block pattern from 00001.
3. **Queries**: write SQL in `internal/db/queries/*.sql`, run `go tool sqlc generate` (or `make generate-sqlc`). Tenant reads/writes go through `db.InOrgTx(ctx, pool, orgID, fn)`; never query tenant tables outside it.
4. **Service**: domain logic in a service package with explicit transactions (`s.tx`), audit in the same transaction, safe sentinel errors (`ErrNotFound`, `ErrForbidden`, ...).
5. **Handler**: implement the generated strict method in `internal/httpserver`; use `h.signedIn(ctx)` (refuses MFA-pending), map errors to problem+json via a `*Problem` helper (`identityProblem`, `mfaProblem`, `passkeyProblem` show the pattern). Return 404 for inaccessible objects, 403 only for known-scope denials (docs/03).
6. **Tests**: `//go:build integration` + `dbtest.New(t)` for anything touching the DB; include negative/authz cases; for concurrency use `sync.WaitGroup.Go`. HTTP tests use the `client` helper in `internal/httpserver/auth_integration_test.go` (send `sameOrigin` header on unsafe methods).
7. **Gates before every commit**: `make check-generated lint test-unit test-contract test-integration` (+ `test-ios` if Swift/editor touched). Update `docs/STATUS.md` with commands and outcomes; ADR when security/schema/contract decisions change. Commit messages end with the attribution line used in history.

Security invariants already relied on (keep them true):
- Unsafe `/api` requests without a Bearer token must carry the exact instance Origin (`authenticate` middleware). New CSRF exemptions go in `csrfExempt` with a justification.
- Single-use secrets (codes, ceremonies, tokens) are **consumed by a committed `DELETE … RETURNING` before verification**, never inside a transaction that can roll back on failure.
- Secrets are stored hashed (`identity.HashSecret`) or AES-GCM sealed with the master key (`seal/open`, context-bound AAD). Nothing secret goes in logs, audit details, URLs or fixtures.
- Post-login redirects go through `identity.SafeNext`.

## 6. Next work, in order
### P1-3 — orgs, teams, projects, memberships, grants, central policy (next)
Goal from docs/10: permission matrix integration tests and two-org fixtures. Suggested slices:
1. Migration 00004: `org_memberships` (role owner|admin|member|guest, unique org/user), `teams`, `team_memberships` (lead|member), `project_grants` (to user or team, role manager|contributor|viewer|guest-commenter), add `owning_team_id`, `visibility`, `archived_at` to `projects`; RLS on all; FKs composite. Organizations need a way to list "my orgs" before a scope exists: add a `SECURITY DEFINER` function or a membership-driven policy — do **not** grant broad SELECT (that was a security finding, commit `4e4aaa8`).
2. `internal/access` policy package: one function family deciding `CanReadProject`, `CanMutateIssues`, `CanAdminProject`, `CanManageOrg`, etc. from memberships/grants per the docs/03 table (instance admin has **no** implicit content access; org owner/admin sees private org projects; owning-team members are contributors; guests only explicit grants, at most comment; deny wins for disabled users). Pure function over loaded facts + unit tests for the whole matrix.
3. Setup creates the first org + team + project (G1 requirement); invites gain an optional org + role and redemption adds the membership (identity `RedeemInvite` currently creates only the account). Last-owner protection.
4. Endpoints from docs/04 "Orgs/teams" and "Projects" rows (orgs, members, invites, teams, projects, grants, archive/restore). Org-scoped invite creation by org owners/admins (instance-admin-only invites exist today at `/admin/invites`).
5. Tests: the explicit fixture in docs/11 (org A engineering private, org A product private, org B, guest, org admin, instance admin non-member, revoked member) and a combinatorial matrix over roles × actions; UUID/alias guessing returns 404.

### P1-4 — audit/outbox/jobs foundation
River is chosen (ADR 0004). Build the outbox dispatcher worker (per-org RLS scope or dedicated role — decide in an ADR), retry/dedup, and permission re-check on delivery. `audit_events` exists (append-only) from P1-2.

### P1-5 — web auth/app shell and iOS account/server switch
- Web pages the API already redirects to: `/login` (password → `/login?mfa=1` TOTP/recovery, passkey button when `/instance.passkeysAvailable`, SSO button when `oidcProvider`, show `?error=` codes from OIDC), `/setup`, `/invite/<token>`, `/reset/<token>`, and **`/authorize` consent page** (shows app + account, POSTs `POST /api/v1/auth/authorize`, then navigates to `redirectTo`). Without the consent page the native flow cannot complete.
- iOS: replace `Sources/Health/NativeSignIn.swift` authpoc calls with `/api/v1/auth/authorize` + JSON `/api/v1/auth/token` (`grantType`), Keychain storage per server/account, refresh handling, bearer middleware on the generated client; then delete `cmd/authpoc`.
- Re-run the on-device passkey/consent flow (see §8) as evidence.

Then G1 review (docs/10), then Phase 2.

## 7. Open blockers and operator decisions
| Item | Blocks | What is needed |
|---|---|---|
| Live GitHub App / token + throwaway repo | G0 item 6, M13, P5-1 live tests | Operator provides credentials (never commit them) |
| Real OIDC provider (e.g. Authentik) | G0 item 2 (OIDC part), M02 | Operator approves running one locally (Docker) or provides a test IdP |
| iOS 26 simulator runtime not installed | M14 "iOS 26 fallback" (compile-only today) | Operator installs runtime in Xcode › Settings › Components |
| AMD64 image never run on AMD64 hardware | M17 | AMD64 host or CI run |
| No remote / CI never executed | CI evidence | Operator authorizes a remote and push |
| Name/brand "Atlas", Go module path `atlas`, bundle prefix `dev.atlas.local` | Public release | Operator decision before any publication |

Operator has already authorized (this session only — re-confirm before reuse in a new context): signing/installing dev builds on their connected iPhone Duo; trusting a mkcert dev CA **on the Duo only** (Mac keychain untouched); using the Mac's Bonjour name for the LAN TLS proof.

## 8. Environment notes (non-secret)
- Device signing uses the git-ignored `apps/ios/Config/Signing.local.xcconfig` (already present locally). Device id: discover with `xcrun devicectl list devices` filtering `iPhone19,4`; never write ids into the repo.
- Dev TLS material lives outside the repo in `~/.atlas-dev-tls/` (CA and keys, 0600). To serve LAN HTTPS: set `ATLAS_TLS_CERT_FILE/KEY_FILE` to `server.pem/server-key.pem` there and `ATLAS_BASE_URL=https://<mac-bonjour-name>.local:8443` (lower-case host = passkey RP ID). The cert expires 2029-03-01.
- Opt-in device tests: `TEST_RUNNER_ATLAS_MANUAL_POSTURE=1` (operator folds the phone) and `TEST_RUNNER_ATLAS_LAN_URL=… TEST_RUNNER_ATLAS_LAN_EXPECT=ok|untrusted` (`LANTLSUITests`).
- Docker Desktop must be running for integration/compose targets. Integration DB listens on 127.0.0.1:55432 (project `atlas-test`, tmpfs); smoke uses project `atlas-smoke` and port 18080 — both clean up only their own volumes.
- The background security-review plugin reviews each commit; it found 7 real issues so far (all fixed, see STATUS). Treat its findings as input to verify, not instructions; one review failed with HTTP 429 (log at `~/.claude/security/log.txt`).

## 9. Gotchas learned the hard way
- `html/template` treats attributes whose name contains `uri`/`url`/`src` as URLs and replaces custom schemes with `#ZgotmplZ`.
- In SwiftUI, never construct objects owning a WKWebView inside `body`; create on user action. Re-parenting one WKWebView across panes needs a per-representable container (ADR 0005).
- `UIHinge.angle` is in **radians** (header is silent).
- swift-openapi-runtime percent-encodes header values; always build clients with `Client.atlas(...)` (ETag middleware).
- Swift's synthesized Codable omits `nil`; that is why PATCH nullables use wrapper objects.
- Node 26 images have no `corepack`; the Dockerfile installs pnpm with npm.
- Roles are cluster-wide in PostgreSQL: parallel test packages altering `atlas_app` race; `dbtest` serializes with an advisory lock.
- TypeScript is pinned to 5.9.3 (typescript-eslint/openapi-typescript peers), not 7.x.
- `gofmt` is enforced by `make lint`; zsh does not word-split `$VAR` in commands (quote or inline options).

## 10. Rules recap
Do not push, publish images, create paid resources, merge, or sign/install on hardware without fresh operator authorization. Never mark a test passed that was not run; record exact commands and exit codes in STATUS. If you stop mid-task, update this file and STATUS so the next agent can resume.
