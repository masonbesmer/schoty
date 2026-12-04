# Implementation status

G5 (MVP release) passed on 2026-12-03; see `docs/evidence/g5/release-report.md`. v0.2 (docs/14-v0.2.md) passed its acceptance checks A01–A09 on 2026-12-03; see `docs/evidence/v0.2/release-report.md`. Tagging `v0.2.0`, the release branch, and the pull request into `main` await operator authorization. Open: installs built from the Atlas-named `v0.1.0` tag need a rename before upgrading (report, "Remaining defects").

Phase 4 is complete: G4 (native iOS) passed on the physical iPhone Duo (see "G4 device session"). iOS 26 itself and iPhone Mirroring/resizing remain unverified. P3-5 completes Phase 3. G3 (web MVP) passed locally. G1 passed on the product checkpoint, including physical Duo sign-in over trusted LAN HTTPS. G0 still needs a real OIDC provider and live GitHub integration evidence. See `docs/HANDOFF.md` for Phase 4.

| Gate | State | Evidence |
|---|---|---|
| G0 compatibility | Passed | All seven proofs have evidence. OIDC passed against a real Authentik (2026-12-02, `make test-oidc`); GitHub passed live polling (P5-1). Real webhook delivery remains an M13 item. See "Gate G0 evaluation" and "G5 review". |
| G1 infrastructure and identity | Passed | Fresh setup, invitation, isolation, generated API, and LAN-only operation verified. Physical Duo password and passkey sign-in passed. See `docs/evidence/g1/`. |
| G2 issue domain | Passed locally | PostgreSQL integration covers the issue lifecycle, typed fields, hierarchy, workflows, collaboration, and authorized search, listing, and saved views across private projects. |
| G3 web | Passed locally | Browser journeys on a real database cover create, move, edit, search, and restore; administration with a custom workflow configured without SQL reaching the board; two browsers converging in real time with revocation; and zero axe WCAG 2.2 AA violations on core screens in both themes. Open: manual screen-reader pass and visual regression baselines (ADR 0024). |
| G4 native iOS | Passed | Mac build and simulator tests pass (iPhone Duo iOS 27.2: 36 passed, 0 failed). On the physical Duo (iOS 27.3) the operator created, edited, described, commented on, moved on a board, and searched an issue; the server records confirm each change. Fold tour, outer-display landscape, large Dynamic Type, and VoiceOver board moves passed on hardware. Open, not G4 blockers: an iOS 26 runtime run (iOS 27.0 stood in, M14) and iPhone Mirroring/resizing (M15). See "G4 device session". |
| G5 MVP | Passed (2026-12-03) | All 20 release checks pass; M15, M17, M18 under operator waivers. `make verify` and `make scan` exit 0 on 0879197; multi-arch images built. Release report: `docs/evidence/g5/release-report.md`. Tag `v0.1.0` awaits operator authorization. |

For every task add: ID, date, agent, commit, commands + exit codes, tests, ADR changes, blockers, next task. Keep secrets and identifying device information out of this file.

## Task log

### P0-1 — environment inventory (2026-11-29, lead agent)
Commands: `sw_vers`, `go version`, `node --version`, `pnpm --version`, `docker version`/`docker info`, `docker buildx ls`, `xcodebuild -version`, `xcodebuild -showsdks`, `xcrun simctl list runtimes|devices`, `xcrun devicectl list devices`, `security find-identity -v -p codesigning` (count only). All exit 0 except Docker daemon initially not running (started Docker Desktop, then exit 0).

| Tool | Installed |
|---|---|
| Host | macOS 27.3, Apple Silicon arm64, 24 GB RAM |
| Git | 2.54.0 |
| Go | 1.27.4 darwin/arm64 |
| Node / pnpm / corepack | 26.13.1 / 11.10.0 / 0.36.0 |
| Docker / Compose / Buildx | 29.9.3 (linux/aarch64 VM, 10 CPU, ~8 GB) / v5.7.1 / v0.38.1; buildx platforms include linux/amd64 + linux/arm64 (emulated amd64) |
| Xcode | 27.2 (27B52), Swift 6.4.2 |
| iOS SDK | iphoneos27.2, iphonesimulator27.2 (≥ 27.1 required for Duo arrangements: satisfied) |
| Simulator runtimes | iOS 27.0, 27.1, 27.2, 27.2 (iPhone19,4 Duo-specific) |
| Simulators | iPhone 17/17e/18 Pro/18 Pro Max, iPhone Duo (multiple runtimes) |
| XcodeGen | 2.49.0 |
| Physical device | 1 × iPhone Duo (iPhone19,4), iOS 27.3, paired, wired, Developer Mode enabled |
| Code signing | Valid signing identities present in keychain (count only recorded); 1 provisioning profile installed. Team/bundle not recorded. |
| GitHub CLI | gh 2.106.0 (no auth check performed; no remote access authorized) |
| Network | proxy.golang.org and registry.npmjs.org reachable (dev-time dependency fetch only) |

Missing (to be installed as pinned project tools, not system prerequisites): `psql` (use container), `sqlc`, `goose`, `oapi-codegen` (pinned via Go `tool` directives), `mkcert` (LAN TLS POC).

Not yet available / blockers recorded:
- iOS 26.0 simulator runtime **not installed** → iOS 26 fallback cannot be run on simulator; deployment target 26.0 can still be compiled. Affects M14 "iOS 26 fallback". Safe next action: operator installs iOS 26 runtime via Xcode > Settings > Components.
- Physical Duo install/run requires operator authorization (instructions forbid signing/installing on personal hardware without explicit authorization). Affects M15 / P0-4 device evidence.
- ~~No GitHub App / test repository credentials provided.~~ Resolved 2026-12-02: fixture repo, token, and a registered App exist (M13).
- No trusted LAN hostname/certificate configured. Affects P0-5, M02 passkeys on device.

Next: P0-2 monorepo skeleton.

### P0-2 — monorepo, Makefile, CI, license (2026-11-29, lead agent)
- Layout per docs/01-architecture.md; Apache-2.0 LICENSE; ADR 0001 pins (TypeScript 5.9.3, not 7.0, for tool compatibility).
- `Makefile` targets implemented: bootstrap, generate, check-generated, lint, test-unit, test-contract, test-ios, build, verify. Not yet implemented and **exit 1 with owning task**: test-integration (P0-7/P1-1), test-e2e (P3-2), compose-smoke (P1-1), test-restore (P5-3). So `make verify` currently fails by design.
- `.github/workflows/ci.yml` (Linux backend/web + macOS Swift) with SHA-pinned actions. **Not executed**: no remote/push authorized.
- Commands run: `make lint test-unit test-contract build` → exit 0; `make check-generated` → exit 0.

### P0-3 — OpenAPI contract + generated clients (2026-11-29, lead agent)
- `packages/api-contract/openapi.yaml` (3.1.0): health, list/get/patch issue; uuid, date, date-time, nullable, cursor page, Problem, ETag/If-Match, recursive rich-text nodes.
- Generated and committed: Go (oapi-codegen v2.9.0 strict chi server), TS (openapi-typescript 7.13.0 + openapi-fetch), Swift (swift-openapi-generator 1.14.4).
- Shared fixtures round-trip in all three: `go test ./internal/api` ok; `pnpm --filter @schoty/sdk test` 2/2; `swift test` 2/2.
- Findings → ADR 0002: Swift omits nil (PATCH null uses wrapper object); swift-openapi-runtime percent-encodes header values (fixed by hand-written `EntityTagHeaderMiddleware`, generated code untouched).

### P0-4 — Xcode project and Duo adaptive proof (2026-11-29, lead agent)
- `apps/ios/project.yml` → committed `Schoty.xcodeproj` (targets Schoty, SchotyTests, SchotyUITests; iOS 26.0 deployment; bundle prefix/team via git-ignored `Config/Signing.local.xcconfig`). Regeneration byte-identical.
- Debug-only ATS `NSAllowsLocalNetworking`; Release requires TLS; app rejects plain HTTP to non-loopback hosts.
- `make test-ios` → exit 0: regen diff clean, unsigned device build, simulator build, SchotyTests (Swift Testing: 3 tests, 9 cases) + SchotyUITests (2 XCUITests) pass on iPhone Duo simulator (iOS 27.2).
- Posture proof on Duo simulator with public SDK APIs (ADR 0003): closed → single; open → side-by-side at division region; partial 100° → side-by-side (vertical hinge) / stacked (rotated, horizontal hinge); draft kept across all. `UIHinge.angle` observed in radians. Screenshots: docs/evidence/p0-4/.
- Blocked: physical Duo install (needs operator authorization to sign/install; device is connected, paired, Developer Mode on). iOS 26 runtime missing (fallback compile-only). M14/M15 remain open.
- **Update 2026-11-29 — physical device (operator authorized install):** signed with the operator's development team via git-ignored `Config/Signing.local.xcconfig` (bundle `dev.schoty.local.schoty`), installed and launched with `xcrun devicectl device install app` / `process launch` → ok. `xcodebuild test` on the iPhone Duo (iOS 27.3) → **TEST SUCCEEDED**: all SchotyTests suites (incl. real WebKit editor round trip) and 3 XCUITests.
- Manual posture tour (`TEST_RUNNER_SCHOTY_MANUAL_POSTURE=1`, `ManualPostureTourUITests`, operator folding the device) → passed in 67 s: observed `closed/single` → `partiallyOpen/sideBySide` → `fullyOpen/sideBySide`; editor draft typed while closed was still present at the end. Hardware confirms `UIHinge.angle` in radians (3.14 when flat). Screenshots: docs/evidence/p0-4-device/ (the partial-fold frame was captured mid-display-switch and came out black, so it was dropped).
- Not yet observed on hardware: `stacked` layout (partial fold with horizontal hinge), rotation, large Dynamic Type, VoiceOver. Those belong to P4-5 acceptance.

Next: P0-7 database tenancy/outbox/rank POC, P0-6 editor proof.

### P0-7 — database tenancy, queue, outbox, rank (2026-11-29, lead agent)
- Migration `apps/server/internal/db/migrations/00001_tenancy_foundation.sql` (deviation: inside the Go module for `go:embed`, ADR 0004). Composite `(org_id,id)` FKs, RLS ENABLE+FORCE on all tenant tables incl. `organizations`, non-owner `schoty_app` role, River v0.51.2 tables.
- `make test-integration` → exit 0 against PostgreSQL 18.7 (digest-pinned, tmpfs, compose project `schoty-test`): cross-org FK rejected; RLS scoping with no leak on a reused pooled connection; RLS WITH CHECK; rollback leaves 0 issues/events/jobs; 50 concurrent key allocations unique; 30 concurrent rank inserts unique and sorted; 10k-issue page p95 3.2 ms (local Docker, not reference hardware).
- Security review finding (organizations readable without RLS) fixed in commit 4e4aaa8 with a regression test.

### P0-6 — shared editor + WKWebView bridge (2026-11-29, lead agent)
- `packages/editor`: Tiptap schema, canonical document form, unknown-content preservation, sanitizing, bridge protocol 1. `pnpm --filter @schoty/editor test` → 26/26 (both fixtures round-trip, 6 unsafe hrefs dropped, HTML never rendered, 12 malicious bridge messages rejected).
- iOS: `EditorController` (hardened WKWebView) + `RichTextEditor`. `make test-ios` → exit 0, including real WebKit round trip of `packages/editor/fixtures/rich.json` (identical JSON back), 12 malicious-event cases rejected natively, and an XCUITest that types into the editor, sees the keyboard, rotates, and finds the text.
- Manual Duo-simulator check: text typed while closed survived closed → partial (side by side) → partial rotated (stacked) → closed; docs/evidence/p0-6/. Two real bugs found and fixed (ADR 0005).
- Open: physical device check; tap-before-ready loss and keyboard dismissal on fold are recorded limitations for P4-3/P4-5.

Next: P0-5 native auth/passkey POC, P0-8 GitHub fixtures, then G0 review.

### P0-8 — GitHub contract fixtures (2026-11-29, lead agent)
- `internal/git/github`: HMAC-SHA256 signature check over raw body (SHA-1 refused), envelope validation, 5 MiB cap, normalization of `pull_request`/`push`/`check_suite` into links + issue-key candidates; unknown events dropped. `go test ./internal/git/...` → ok (synthetic fixtures). ADR 0006 records minimum read-only App permissions, dedup key, polling and private-host policy.
- ~~Blocked: live GitHub App/test repo/GHES.~~ Resolved 2026-12-02 except GHES (M13 passes).

### P0-5 — native auth (partial) (2026-11-29, lead agent)
- `internal/identity/nativeauth`: code + PKCE S256 exchange, exact redirect match, single-use codes (32-way race → 1 winner), refresh rotation with family revocation on reuse. `go test -race ./internal/identity/...` → ok.
- Blocked (ADR 0007): passkeys/OIDC on a trusted LAN hostname need a private CA installed in macOS + device trust (system security change → operator approval); ASWebAuthenticationSession device/simulator run depends on it.

### P0-5 — LAN TLS + passkey native sign-in on hardware (2026-11-29, lead agent; operator approved CA trust on the Duo)
- Dev CA + server cert via mkcert 1.4.4 for the Mac's Bonjour name (hostname chosen by operator). CA and keys live outside the repo in `~/.schoty-dev-tls` (keys mode 600); CA **not** added to macOS trust. Server gained optional TLS (`SCHOTY_TLS_CERT_FILE/KEY_FILE`, TLS ≥ 1.2).
- Mac: health over HTTPS validates with the dev CA; fails with system trust only (curl 60); TLS 1.1 refused.
- Duo, before trusting the CA: `LANTLSUITests` (expect untrusted) passed — iOS rejected with NSURLError -1202, app shows a clear certificate message, no bypass. After the operator trusted the CA: same test (expect ok) passed.
- Passkey + `ASWebAuthenticationSession` + PKCE: proof binary `cmd/authpoc` (in-memory demo account, never in the product server). Operator run on the Duo with Face ID: passkey registered (UV), discoverable assertion verified, code issued to `schoty://auth/callback`, exchange ok, immediate replay rejected; app showed "code replay rejected". Server log: docs/evidence/p0-5/authpoc-device-run.log (no codes/tokens logged).
- Bug found on device and fixed (9ae77c2): `html/template` treats `data-*-uri` attributes as URLs and replaced the custom-scheme callback with `#ZgotmplZ`; regression test added.
- Still open: OIDC (Authentik-compatible) test IdP; passkey on a non-Bonjour DNS name; production SQL store and real accounts (P1-2).

## Gate G0 evaluation (2026-11-29)
| Proof | Result |
|---|---|
| 1 OpenAPI → Go/TS/Swift | **Pass** (ADR 0002) |
| 2 Native browser auth, passkeys, OIDC, LAN TLS | **Pass on hardware** for trusted LAN HTTPS, passkey register/assert, ASWebAuthenticationSession, PKCE exchange and code replay rejection. **OIDC not yet proven** (needs a test IdP) |
| 3 iOS 26 target + Xcode 27.2 SDK + Duo arrangements | **Pass on simulator and physical Duo** (closed/partial/open, draft kept; ADR 0003). Stacked layout not yet seen on hardware; iOS 26 runtime missing (compile-only) |
| 4 Editor round trip + secure bridge + fold/keyboard | **Pass on simulator** (ADR 0005) |
| 5 Tenant isolation, outbox, rank, jobs | **Pass** (ADR 0004) |
| 6 GitHub contract | **Fixtures pass**; **live polling passes** against a real repository (2026-12-02, P5-1, `make test-github-live`). Real webhook delivery and a registered GitHub App verified later (M13) |
| 7 Backup consistency, resource target | Not started (P5-3/P5-4 scope; perf smoke only) |

G0 is **not passed**: OIDC (item 2) and the live GitHub test (item 6) remain. Both need operator input (test IdP choice, GitHub test App/repo) or an operator-reviewed deferral. Per docs/10, backend/web work that does not depend on them may continue (P1-1, P1-3, P1-4).

### P1-1 — server, Compose, operations foundation (2026-11-29, lead agent)
- `schoty serve|migrate|config check|healthcheck`; config from env with secrets only via `*_FILE`, all errors reported together, redacted display (unit tests). Migrations under a goose Postgres advisory lock as owner; runtime as `schoty_app`; app-role password set server-side via `format('%L')`.
- `/api/v1/health`, `/api/v1/ready` (DB + schema version; in OpenAPI, clients regenerated), bearer-protected `/metrics` (route-pattern labels only, pool stats), JSON logs with server-generated request IDs, problem+json errors, panic recovery, graceful shutdown, embedded web app with CSP and SPA fallback.
- `make test-integration` → exit 0, three consecutive runs (fixed a cross-package race on the cluster-wide role in the test harness).
- Web shell `apps/web` (React 19, strict TS, typescript-eslint strictTypeChecked) shows real readiness; built into the binary.
- `deploy/Dockerfile` (digest-pinned node/golang/distroless-nonroot), `compose.yaml` (2 services, DB unpublished, healthchecks, secrets via files), `deploy/init-secrets.sh`, `docs/INSTALL.md`.
- `make compose-smoke` → **PASS**: fresh install healthy, ready, metrics 401/200, web served, DB not published, app non-root, app role no BYPASSRLS/superuser, row survives full down/up.
- `docker buildx build --platform linux/amd64,linux/arm64` → exit 0 (image 26.8 MB arm64). AMD64 image built by cross-compilation only, **not run** on AMD64 hardware.
- Not yet: sqlc (first generated queries arrive with P1-2 identity tables), "no external requests" network-isolation check (M01), attachment volume use.

### P1-2 slice A — setup, password login, browser sessions (2026-11-29, lead agent)
- Migration 00002 identity tables (all secrets hashed; audit append-only for the app role); sqlc v1.31.1 generates queries (`make generate-sqlc`, checked by `check-generated`).
- Guarded bootstrap: `schoty admin setup-token` (operator CLI, 1 h, single use) → `POST /api/v1/setup`; instance row lock makes setup race-safe (10 concurrent attempts → 1 admin).
- Argon2id (m=19 MiB, t=2, p=1; 19 ms/hash on this Mac), timing-equalized unknown accounts, rehash-on-login, per-IP (20/min) and per-account (5/min) limits, generic errors.
- Browser sessions: opaque 256-bit cookie (`__Host-schoty_session`, HttpOnly, Secure, SameSite=Lax over HTTPS), hashed at rest, idle 7 d / absolute 30 d, disabled users cut off immediately; `/me`, `/me/sessions`, revoke own sessions only (404 otherwise); logout.
- CSRF: every non-bearer unsafe `/api` request must carry this instance's Origin (also blocks login CSRF). `X-Forwarded-For` honored only from configured trusted proxies.
- Tests: `make test-integration` exit 0 (service + HTTP flows incl. CSRF, 401/403/409/422, cookie attributes, audit has no secrets, app role cannot delete audit rows); unit tests for client IP.

### P1-2 slice B — invitations, admin-assisted reset (2026-11-29, lead agent)
- Admin-only invites bound to one email, 7 d, single use (8 concurrent redemptions → 1 account), revocable, token shown once and stored hashed; redeeming creates the account and signs in. No mail server needed (copy link).
- Admin-issued password reset (24 h, single use) signs the user out everywhere and does not remove second factors.
- `make test-integration` exit 0; clients regenerated, `check-generated` clean. Org membership on invite redemption lands with P1-3.

### P1-2 slice C — TOTP, recovery codes; login-limit fix (2026-11-29, lead agent)
- TOTP enrol/confirm/disable with recent-auth (10 min), RFC 6238 vectors pass, replay refused, secrets AES-GCM under the master key (fail closed without it), MFA-pending sessions confined to second-factor endpoints (HTTP test), secret rotated on elevation, 10 single-use recovery codes, second-factor rate limit.
- Security review finding (per-account limit let anyone lock out a user) fixed: failures counted per account+IP plus a looser per-account cap; regression test shows the attacker's IP blocked while the victim signs in from another address. ADR 0008.
- One commit review did not run (reviewer API returned HTTP 429); see the security plugin log.
- `make test-integration`, `lint`, `test-unit`, `test-contract`, `check-generated` → exit 0.

### P1-2 slice D — passkeys in the product server (2026-11-29, lead agent)
- RP ID = base URL host, single allowed origin; disabled unless HTTPS or localhost. Discoverable credentials with user verification required; registration needs recent sign-in; ceremonies single-use, 5 min, hashed; clone warning rejected; passkey sign-in is a full session (no TOTP step). Endpoints under `/me/passkeys*` and `/auth/passkey*`.
- Tests with a software authenticator (descope/virtualwebauthn v1.0.5, MIT, test-only): register + login, wrong origin (phishing), no-UV, ceremony replay, stale session, disabled user, plain-HTTP LAN refused; plus a full HTTP round trip. `make test-integration` exit 0.
- Real-device passkey proof remains the P0-5 `authpoc` run; the product login page arrives in P1-5.

### P1-2 slice E — native authorize/token/refresh + bearer auth (2026-11-29, lead agent)
- `GET /api/v1/auth/authorize` (registered client + exact redirect URI + PKCE S256; invalid requests get 400, never a redirect; no session → `/login?next=…`), `POST /api/v1/auth/token` (code exchange, refresh rotation; CSRF-exempt, PKCE-protected). One native session per device: 15-min access tokens, rotating refresh tokens bounded by idle 7 d / absolute 30 d; refresh reuse revokes the device session. Bearer tokens accepted on `/api`.
- **Bug found by the new test and fixed:** consuming an auth code (and a passkey ceremony) inside the verifying transaction meant a failed attempt rolled the consumption back, leaving the code/challenge reusable. Both are now consumed by a committed atomic DELETE before verification; regression tests for each.
- `make test-integration` exit 0. iOS app still targets the P0-5 `authpoc` endpoints; switching it to `/api/v1/auth/*` with Keychain storage is P1-5/P4-1.

### P1-2 slice F — OIDC with explicit linking (2026-11-29, lead agent)
- `SCHOTY_OIDC_ISSUER/CLIENT_ID/CLIENT_SECRET_FILE/DISPLAY_NAME`; `GET /api/v1/auth/oidc/start|callback` (browser redirects; failures land on `/login?error=…`); `/instance` reports `oidcProvider` and `passkeysAvailable`.
- Tests against an in-process fake provider (TLS discovery, JWKS, PKCE-enforcing token endpoint, RS256 ID tokens): unlinked identity refused and no account created; link needs recent sign-in; one identity per account; state single use; wrong audience/issuer/nonce and PKCE mismatch rejected; `next` open-redirect attempts neutralized.
- `make test-integration`, `check-generated`, `lint`, `test-unit`, `test-contract`, `compose-smoke` → all exit 0.
- **Not tested against a real IdP** (Authentik); M02 "optional OIDC" stays partially evidenced until it is.

### P1-2 fix — native consent and recent-auth (2026-11-29, lead agent)
- Security review of slice E found (1) native sessions started with a fresh recent-auth time regardless of the browser session, and (2) a signed-in GET to /auth/authorize issued a code silently. Fixed: migration 00003 carries recent-auth through the code; codes only from `POST /auth/authorize` after explicit consent (Origin-checked). Regression tests added; `make test-integration` exit 0.
- Consequence: the native flow needs the web consent page at `/authorize` (P1-5) before the iOS app can use the product endpoints.

### P1-2 fix — OIDC browser binding and redirect hardening (2026-11-29, lead agent)
- Security review of slice F found (1) OIDC state not bound to the browser (login CSRF / identity-link CSRF) and (2) a bypassable open-redirect filter. Fixed: binding cookie + hash in the ceremony, link callbacks require the initiating user; `SafeNext` parses and rejects whitespace/control characters. Regression tests for both; `make test-integration` exit 0.

### P1-2 summary
API-level identity is complete: guarded setup, passwords, invites, admin reset, browser sessions, TOTP + recovery, passkeys, native code flow, OIDC, audit, rate limits, revocation. Gate items still open: browser login UI and iOS sign-in against these endpoints (P1-5), real Authentik test.

### P1-3A — organization access and starter workspace (2026-11-30, Codex)

- The checkpoint was clean on `main` at `a556be9`. Confirmed Apple Silicon macOS 27.3, Git 2.54.0, Go 1.27.4, Node 26.13.1, pnpm 11.10.0, Docker 29.9.3, Compose v5.7.1, Xcode 27.2 (27B52), device and simulator iOS SDK 27.2, and XcodeGen 2.49.0. The iOS 27.2 Duo simulator and a paired physical Duo were available. The iOS 26 simulator runtime remains unavailable.
- Baseline `make bootstrap`, `make check-generated lint test-unit test-contract`, `make test-integration`, and `make compose-smoke` exited 0 before the slice. Implemented on local branch `codex/p1-3-tenancy`.
- Migration 00004 adds the organization, team, and project access schema and protects tenant audit rows. The PostgreSQL 18 integration suite verifies upgrade from schema 3 with a retained project and issue, cross-tenant reference rejection, scoped audit isolation, stale update rejection, and immediate access loss after membership revocation. Concurrent setup yields one owner and private starter project. An injected outbox write failure rolls back both identity and workspace setup.
- Organization list, creation, read, and rename are available through the regenerated Go, TypeScript, and Swift API. Creation requires recent authentication and instance administration. Reads require an active membership. Rename is limited to org owners and admins and requires a current ETag. ADR 0009 records the migration, permission defaults, and setup behavior for fresh and upgraded installs.
- `make check-generated lint test-unit test-contract test-integration` and `make build` exited 0. The updated `make compose-smoke` exited 0 after checking the API-created workspace and original session following a full Compose restart.
- `make test-ios` initially exited 2 with Xcode exit 65 because the opt-in LAN HTTPS test failed with `XCTUnwrap failed: expected non-nil value of type "String" - manual hardware test` when the URL was absent. It now skips when the runner has no URL. The rerun exited 0 with unchanged XcodeGen output, an unsigned generic iOS build, and 13 passes, two opt-in skips, and zero failures on the iOS 27.2 Duo simulator. No signing, installation, or physical device testing was performed in this slice.
- `make test-e2e` and `make test-restore` both exited 2. Their targets reported `not implemented yet (P3-2)` and `not implemented yet (P5-3)` respectively. They remain release gates. The current `make verify` target omits both. CI has never run because there is no remote.
- Next is P1-3B, organization-scoped invitation redemption, membership administration, and last-owner protection. Team and project endpoints and the full two-org permission integration matrix follow. P1-3, M03/M04, and G1 remain open.

### P1-3B — organization invitations and membership (2026-11-30, Codex)

- Retried P1-3A after the operator unlocked Bitwarden. Git created signed local commit `9460c65`. `git log -1 --format='%h %G? %s'` reported `G` for its signature.
- Migration 00005 adds tenant-scoped invitation storage. The schema 4 → 5 integration test redeems an instance invitation issued before migration and confirms it still creates only an account. Organization invitations store SHA-256 token hashes and use a separate scoped endpoint to preserve the instance API contract.
- Owners appoint owners and admins. Admins can manage members and guests. Invitation creation and revocation, membership edits, and existing-account acceptance use recent sign-in. Review the role limits, invite lifecycle, and organization ETag in ADR 0010.
- PostgreSQL coverage includes cross-organization lookup and token rejection, expiration, revocation after issuer demotion, existing-account acceptance bound to the invited email, replay, rollback of account and membership creation, guest grant cleanup, stale edits, and concurrent last-owner protection. An invite accepted by an existing account leaves its session unchanged.
- `make check-generated lint test-unit test-contract test-integration build` and `make compose-smoke` exited 0. `make test-ios` exited 0 with reproducible XcodeGen output, an unsigned iOS build, and 13 passes with two opt-in hardware skips on the iOS 27.2 Duo simulator. No physical device test was run.
- Team and project administration and the full two-org project permission matrix are next under P1-3. M03/M04 and G1 remain open. Invite web forms remain in P1-5 and access administration UI in P3-3.

### P1-3C — team and project administration (2026-11-30, Codex)

- Team list, create, read, rename, and roster operations are available. Project list, create, read, settings, grants, archive, and restore are available. Both use scoped authorization and existing schema 00004. Team membership and grant mutations advance their resource versions and commit with audit and outbox entries. ADR 0011 records delegated authority, visibility, and lifecycle decisions.
- `TestTwoOrganizationPermissionMatrix` exercises 15 caller cases through real HTTP routes and PostgreSQL 18 against two organizations, distinct private Engineering and Product projects, a shared project, and an independent project in org B. It checks exact authorized paginated lists, UUID guessing, team rosters, effective issue and comment permissions, project administration, and denials. Cross-org team, user, grant, and ownership references are rejected. A removed member loses access on an existing session. Removing a team grant and changing project ownership also apply on current sessions.
- `TestProjectArchiveRestoreAndConcurrentPreconditions` checks version races, rollback on outbox failure, archived capabilities, the archived list filter, and restore with the same project counter and corresponding audit and outbox events.
- `make check-generated lint test-unit test-contract test-integration build` and `make compose-smoke` exited 0. `make test-ios` exited 0, with reproducible XcodeGen output, an unsigned generic iOS build, and 13 passes and two opt-in hardware skips on the iOS 27.2 Duo simulator. No physical device test was run.
- `make test-e2e` exited 2 with `test-e2e: not implemented yet (P3-2)`. The two-org matrix ran through the actual HTTP API and PostgreSQL. P3-2 owns the browser E2E gate.
- P1-3 API scope is complete. The full M04 release gate still includes issue aliases, cross-project references, search, files, and event replay from later phases. Access administration UI is P3-3. P1-4 outbox dispatch is next. G1 remains open.

### P1-4 — River outbox dispatch and authorized delivery (2026-11-30, Codex)

- Tenant mutations enqueue their River job alongside the audit and canonical outbox rows. The serving process starts the bounded queue using the runtime app role. Migration 00006 backfills existing events and adds a tenant-scoped staging index. Tests cover upgrade from schema 5 and confirm unscoped reads cannot see dispatch records.
- `TestOutboxProductionWriteRollsBackWithRiverJob` injects a queue write failure into the real setup flow and verifies rollback of identity, workspace, tenant audit, outbox, and job rows. The same setup token succeeds after the failure is removed.
- `TestOutboxRiverRetryDeduplicatesAndDoesNotSkipLateEvent` observes a PostgreSQL staging failure, automatic River retry, resume across a late dispatch, duplicate jobs, and a mismatched-tenant job. The retry path produced one durable record. The final run took 20.22 seconds with the pinned River scheduler and backoff.
- `TestOutboxDeliveryRechecksGrantMembershipAndSession` verifies that the current resource policy and the authenticated session are checked at handoff. Revoked grants and memberships cannot replay staged project metadata and a failed handoff is retryable. The native credential test verifies deadline enforcement.
- `make check-generated lint test-unit test-contract test-integration build` and `make compose-smoke` exited 0. Compose exercised startup, guarded setup, restart, and staging by the running worker. The public contract and iOS sources had no changes.
- ADR 0012 records the staging order, deduplication and authorization boundary. P1-5 client flows are next. P3-4 still owns WebSocket transport, opaque external cursors, and M12 end-to-end live-update evidence.

### P1-5 — product web and native authentication (2026-11-30, Codex)

- The browser routes provide setup, password and passkey sign-in, authenticator and recovery verification, invitation redemption, password reset, optional SSO and linking, and native consent. Account security manages factors and sessions. The shell lists actual organizations and projects and clears scope on switching or logout. Instance-only and organization invitation tokens are pasted into forms.
- iOS opens the product system browser flow and uses generated Swift code for PKCE exchange, refresh, scoped reads, and logout. The device-only Keychain keys credentials by normalized server address, stable installation ID, and account ID. Switching clears rendered data and ignores late results. The app rejects cross-origin redirects and checks installation identity before transmitting credentials.
- Migration 00007 provides the stable installation ID. The migration integration test confirms it survives upgrade, initial setup, and migration rerun. `GET /me/totp` provides confirmed status for security settings. ADR 0013 records the client and credential decisions.
- `make test-e2e` exited 0 with six Playwright browser tests against a disposable Schoty server and PostgreSQL. It covered setup, organization switch, password errors, a discoverable passkey, invitation and reset, native browser consent and session revocation, SSO affordance and provider error, and authenticator and recovery sign-in. Real external IdP evidence remains open. Existing Go tests exercise an in-process IdP fixture.
- `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0. XcodeGen reproduced the checked-in project. The unsigned generic iOS build and iOS 27.2 Duo simulator suite passed with 16 passes, zero failures, and two opt-in hardware skips. The live-product XCTest obtained an authorization code through the consent API, then used the app's production Swift code for exchange, Keychain refresh after a new session actor, and server-side revocation. Swift tests also verified late-response isolation, single refresh, and replacement-instance rejection. The full system browser presentation on physical hardware was outside this run.
- `make check-generated lint test-unit test-contract test-integration build` and `make compose-smoke` exited 0. The P0 auth proof binary was retired. The adaptive layout and editor proofs remain debug-only.
- G1 review is next. Product native consent and passkey behavior over trusted LAN HTTPS on a physical Duo still need verification when hardware authorization is available. The browser issue E2E scenarios remain P3-2 and iOS daily issue workflows remain Phase 4.

### G1 review — trusted LAN product sign-in (2026-11-30, Codex)

- Reviewed product commit `8a28c1a` on Apple Silicon. `make check-generated lint test-unit test-contract test-integration build`, `make compose-smoke`, `make test-e2e`, and `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0. Playwright passed six tests. The iOS 27.2 Duo simulator passed 16 tests, including the real product-server test, with two manual hardware tests skipped.
- Fresh verified-HTTPS setup, scoped invitation redemption and separate password sign-in, project isolation, grant and revocation all passed against a disposable database. The Schoty process allowed outbound sockets only to loopback. A probe under the same policy reached the loopback database and received `EPERM` for a non-loopback socket. The phone's network settings and existing certificate trust were unchanged.
- With operator authorization, the Debug build signed, passed `codesign --verify --strict`, installed through CoreDevice, and launched on the physical iPhone Duo with iOS 27.3. The operator confirmed Starter loaded after password and passkey sign-in. Redacted server records confirm LAN passkey registration, native consent and PKCE exchange for password and two passkey sign-ins, authorized workspace reads, and passkey session logout. Commands, acceptance matrix, and redacted logs are in [G1 evidence](evidence/g1/README.md).
- G1 is passed. G0 stays open for a real OIDC provider and authorized live GitHub. No iOS 26 runtime or AMD64 runtime hardware was available. Full issue workflows, Duo issue/posture acceptance, restore, and remote CI remain release evidence. Phase 2 begins with P2-1.


### P2-1 — issue foundation (2026-11-30, Codex)

- Shipped the issue API with Task, Bug, Story, and Epic defaults, versioned changes, assignees, scoped labels, date-only fields, trash and restore, and same-org moves that preserve both the UUID and historical keys. Migration 00008 seeds project type bindings, backfills keys, and advances counters. Issue writes commit audit and River outbox entries transactionally. See [ADR 0014](adr/0014-issue-foundation.md).
- `make check-generated lint test-unit test-contract test-integration build` exited 0 on Apple Silicon with Go 1.27.4, Node 26.13.1, pnpm 11.10.0, and PostgreSQL 18. OpenAPI regeneration was clean for Go, TypeScript, and Swift. The TypeScript and Swift client tests verified strong ETags, idempotency headers, and explicit empty label replacements on move.
- PostgreSQL integration passed `TestIssueFoundationUpgradeBackfillsKeysAndCounters`, `TestIssueLifecycleMoveAliasAndTrash`, `TestConcurrentIssueCreateAndStaleUpdate`, and `TestIssueOutboxDeliveryRechecksMoveTrashAndGrant`. The tests verified same-key retry deduplication, unique concurrent allocation, exact ETag conflict behavior, alias and list isolation after move, rejected cross-org references, archive and trash restrictions, restore, and event permission rechecks. The 15-case two-org permissions matrix and River rollback, retry, and revocation regressions also passed.
- `make compose-smoke` and `make test-e2e` exited 0. Fresh Compose setup survived restart and all six Playwright auth regressions passed. `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 with Xcode 27.2. The iOS 27.2 Duo simulator reported 16 passes, zero failures, and two opt-in hardware skips.
- P2-2 is next for typed fields and project/type configuration. The built-in Backlog status is the only status in this slice. Configurable transitions follow in P2-4 and full rich-text description validation follows in P2-5. Issue UI acceptance remains in P3-2 and P4-2.


### P2-2 — typed custom fields and project/type bindings (2026-11-30, Codex)

- Added versioned issue type and field configuration, including all 12 field kinds, project/type bindings, required values, defaults, and project-scoped filters. Migration 00009 preserves existing issue types and adds tenant-scoped definitions and reference junctions. The generated Go, TypeScript, and Swift clients round-trip exact decimals and explicit false values. See [ADR 0015](adr/0015-typed-custom-fields.md).
- `make check-generated lint test-unit test-contract test-integration build` exited 0 on Apple Silicon with Go 1.27.4 and PostgreSQL 18. Field-kind unit tests passed. `TestTypedCustomFieldsValidationAndBindings` verified required and default values, numeric bounds, type matching, cross-tenant denials, move validation, and disabled issue types.
- `TestTypedCustomFieldsFilteringAndDeactivation` verified typed predicates before pagination, inaccessible project and field denials, preservation of retired selections without new assignments, and redaction of disabled users. `TestCustomFieldMigrationPreviewAndMappings` verified stale previews after both issue and binding changes, error rollback, and atomic migration of values, defaults, issue versions, and outbox events. `TestCustomFieldMigrationBackfillsTenantIssueTypes` verified upgrade from schema 00008.
- `make compose-smoke` and `make test-e2e` exited 0. Compose setup survived restart and all six Playwright auth regressions passed. `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 with Xcode 27.2. The iOS 27.2 Duo simulator reported 16 passes, zero failures, and two opt-in hardware skips.
- P2-3 is next for hierarchy and relation graph rules. Workflow-required fields, saved-filter and sorting support, and the configuration UI follow in P2-4, P2-6, and P3-3.


### P2-3 — issue hierarchy and relations (2026-11-30, Codex)

- Migration 00010 adds same-project parent links, canonical blocker, related and duplicate edges, and scoped relation retry receipts. Move and trash require explicit detachment when needed. [ADR 0016](adr/0016-issue-hierarchy-and-relations.md) records the write and delivery rules.
- `TestConcurrentIssueParentAndBlockerCycles` passed against PostgreSQL 18. Two of three concurrent writes committed in each graph and the cycle-closing write returned 409. `TestIssueParentRulesAndLifecycle` verified inherited type defaults, same-project and live-parent checks, direct-child pagination, explicit detachment on move and trash, and restore.
- `TestInaccessibleIssueRelationRedaction` verified hidden endpoints and relation IDs are excluded before pagination, grants are rechecked in the same session, and both endpoints must be writable to change a link. `TestRelationOutboxRedactsBothEndpointsAfterMoveAndRevocation` verified delivery authorization and tombstone behavior. `TestIssueGraphMigrationPreservesIssuesAndConstrainsReferences` verified upgrade from 00009 and database enforcement of tenant-scoped references.
- `make check-generated lint test-unit test-contract test-integration build` exited 0 on Apple Silicon with Go 1.27.4 and PostgreSQL 18. The Go, TypeScript, and Swift contracts verified the explicit nullable parent update. The 15-case two-organization permission matrix and River rollback, retry, and revocation checks passed.
- `make compose-smoke` and `make test-e2e` exited 0. Compose setup survived restart and six browser auth regressions passed. `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 with Xcode 27.2. The iOS 27.2 Duo simulator reported 16 passes, zero failures, and two opt-in hardware skips.
- P2-4 is next for workflow versions, transitions, blocker warnings, and completion validators. UI work for hierarchy and relations follows in P3-2 and P4-2.


### P2-4 — versioned workflows (2026-11-30, Codex)

- Migration 00011 adds workflow drafts, immutable published versions, and project/type bindings. The issue service resolves the bound version for creates, moves, and transitions. Shared workflows are administered at organization scope and bound by project managers. See [ADR 0017](adr/0017-versioned-workflows.md).
- `TestWorkflowTransitionRulesAndWarnings` verified condition evaluation, direct PATCH bypass rejection, issue ETags and retries, candidate field rollback, child and hidden blocker checks, and warning acknowledgment that cannot override validators. The rule unit tests rejected unsupported and excessive-depth rules.
- `TestWorkflowPublicationAtomicAndStalePreview` verified removed-status mappings, stale previews after issue and project changes, rollback of a deliberately failed publication, migration of live and trashed issues across two bindings, historical version retention, and reverse mapping into a new version.
- `make check-generated lint test-unit test-contract test-integration build` exited 0 on Apple Silicon with Go 1.27.4 and PostgreSQL 18. The recursive rule fixture passed in Go, TypeScript, and Swift. The full integration suite included the two-organization permission matrix and outbox regressions.
- `make compose-smoke` and `make test-e2e` exited 0. Setup survived restart and all six browser auth regressions passed. `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 with Xcode 27.2. The iOS 27.2 Duo simulator reported 16 passes, zero failures, and two opt-in hardware skips.
- P2-5 is next for comments, the full shared rich-text schema, attachments, quotas, and activity. Board mapping checks enter the publication flow with P3-1, and the workflow editor UI follows in P3-3.


### P2-5 — comments, rich text, attachments, and activity (2026-11-30, Codex)

- Migration 00012 adds comment threads, revision history, mention indexes, attachment reservations, and issue activity. The server validates version 1 editor documents and rechecks references when reading them. Compose persists verified attachment bytes in the private attachment volume. See [ADR 0018](adr/0018-issue-collaboration-and-attachments.md).
- `TestIssueCommentsRichTextActivity` passed against PostgreSQL 18. It covered checks, tables, links, mentions and reference redaction, rejected unsafe markup, guest comment access, versioned edits and moderation, tombstones with surviving replies, revisions, and scoped activity.
- `TestAttachmentQuotaConcurrentAndAuthorizedRetrieval` passed. Exactly one of two simultaneous reservations fit the quota. Tests confirmed checksum validation, a streamed upload larger than the JSON body limit, retry-safe completion, blocked cross-issue and cross-tenant downloads, revocation, forced-download headers on active content, verified inline raster delivery, and cleanup that freed quota.
- `make check-generated lint test-unit test-contract test-integration build` exited 0 on Apple Silicon with Go 1.27.4 and PostgreSQL 18. The shared comment fixture passed through Go, TypeScript, Swift, and the editor round trip. All 27 editor and bridge tests passed.
- `make compose-smoke` and `make test-e2e` exited 0. Setup survived a restart, including the attachment storage initialization, and all six browser auth regressions passed. `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 with Xcode 27.2. The iOS 27.2 Duo simulator reported 16 passes, zero failures, and two opt-in hardware skips.
- P2-6 is next for scoped search, saved filters and views. Issue collaboration UI and the live web/iOS editing journey remain assigned to P3-2 and P4-3. Backup and restore must include the attachment volume in P5-3.

### P2-6 — authorized search, issue listing, and saved views (2026-12-01, Codex)

- Search returns issue, project, label, and user matches under current project permissions. Issue queries support bounded typed filters, scalar sorting, and keyset pagination. Saved views support personal, team, project, and organization scope, with ownership set by the server. The same reader permissions apply when running a shared view. See [ADR 0019](adr/0019-authorized-search-and-saved-views.md).
- PostgreSQL 18 tests covered two-organization isolation, exclusion of hidden and trashed issues from search counts and snippets, paging across sort ties and nulls, date and custom-field filters, and scope and grant revocation. Saved-view tests covered owner-only access, scoped edit rights, creation retries, ETags, and inaccessible query references.
- Migration 00013 was tested with pre-upgrade issues and views. Authored text was indexed without reference attributes, and ownerless views retained their data. A 3,000-issue fixture confirmed the full-text and trigram index paths in a tenant-filtered owner query. Under runtime row-level security, the fixture plan applied text predicates as filters. Production search latency was not measured.
- `make check-generated lint test-unit test-contract test-integration build` exited 0. The saved-view fixture passed in Go, TypeScript, and Swift. The integration suite included the two-organization permission matrix and outbox regressions.
- `make compose-smoke` and `make test-e2e` exited 0. Compose setup survived restart and all six browser auth regressions passed. `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0, with 16 passes, zero failures, and two opt-in hardware skips on the iPhone Duo simulator.
- P3-1 is next for saved-board columns, workflow mappings, and transactional moves and ranks. The web search and list screens follow in P3-2.

### P3-1 — board columns, ranks, and moves (2026-12-01, Claude Code)

- Migration 00014 adds board columns, per-view status mappings with project/type defaults, per-column rank uniqueness, and a board version on saved views. New endpoints: `GET/PUT /views/{view}/columns`, `GET /views/{view}/cards`, `POST /views/{view}/move-card`, and `POST /views/{view}/reorder`. Problems gain `transitions` for `transition_choice_required`. Workflow preview and publish gain `boardMappings`, `missingBoardMappings`, and `disableBoardMappings`. See [ADR 0020](adr/0020-board-columns-ranks-and-moves.md).
- Transition application moved into a shared helper, so board moves and `POST /issues/{issue}/transition` run the same condition, field, validator, and warning checks.
- PostgreSQL 18 integration tests (`boards_integration_test.go`) cover one view across two projects with different workflows, invalid and stale column edits, hidden-project mapping and card redaction, the unmapped group, prompt then explicit choice, column default, move retries, reorder without an issue version change, placement around a card hidden from the caller, a stale neighbor rolling back the transition, cursor invalidation after a reorder, independent ranks per view, sorted views rejecting positioning, a team lead preserving hidden mappings, 12 concurrent moves to one position producing unique ranks, and publication re-pointing a mapping with its default. `TestBoardMigrationKeepsProofRanksAndRollsBack` covers Phase 0 rank rows across 00014 up and down.
- Baseline before changes: `make check-generated lint test-unit test-contract test-integration` exited 0. After the change, the same command exited 0 with changes staged, because `check-generated` diffs against the index. The integration log had 145 passing tests and no failures. A `board-columns.json` fixture was added to the Go, TypeScript, and Swift contract tests, and `make test-contract` and `make lint` then exited 0.
- `make compose-smoke` exited 0 (fresh install applied migration 00014). `make test-ios` exited 0 with the regenerated Swift SDK: project regeneration had no diff, the device build compiled, and the iPhone Duo simulator tests passed. `make test-e2e` and `make test-ios-product` were not rerun because no auth or web code changed.
- Not covered: boards group only by status. Assignee, priority, project, label, and custom-field grouping from docs/05 have no API yet. Keyboard moves and drag/drop belong to the P3-2 UI. Rank rebalancing is still deferred per ADR 0004.
- P3-2 is next for the web Kanban, list, search, and issue screens on this API.

### P3-2 — web board, list, search, and issue screens (2026-12-01, Claude Code)

- The web workspace adds project issue lists (sort, paging, quick add, full create), trash and restore, boards (status columns from a project's workflow, drag/drop, Alt+Arrow keys, a Move dialog, the transition-choice and blocker prompts, the unmapped group, and stale-board recovery), grouped search with live suggestions, and an issue panel. The panel has transitions, title, priority and dates, a Tiptap description, children, comments, and trash. A `412` keeps the draft and offers save-over or discard. See [ADR 0021](adr/0021-web-workspace-client.md).
- Contract: `ProjectIssueType.statuses` exposes the bound workflow's statuses to project readers. `TestBoardColumnsMovesAndRanks` asserts that a project viewer receives them.
- Dependencies: `@tanstack/react-query` 5.107.2 (exact pin, released 2026-11-17) and the workspace `@schoty/editor` package. The Dockerfile now copies `packages/editor` into the web build stage. Tiptap loads in a separate chunk: the main bundle is 318 kB (96 kB gzip) and the editor chunk is 476 kB.
- Browser tests: the TOTP test moved to `e2e/totp.spec.ts`, and shared helpers moved to `e2e/helpers.ts`. Playwright projects run auth, then issues, then totp. `e2e/issues.spec.ts` covers quick create, board creation, drag to To do, Alt+ArrowRight to In progress, the Move dialog to Done, an edit with a concurrent API change (conflict shown, draft kept, saved over), search suggestions and results, trash, restore from trash, and the board at 390 px width without horizontal page overflow.
- `make check-generated lint test-unit test-contract test-integration` exited 0 with changes staged: 151 passing integration tests, none failing. `make test-e2e` exited 0 with 7 of 7 tests passing. `make test-ios` exited 0. Screenshots of the list, board, and issue panel in light, dark, and mobile widths were reviewed manually from a disposable instance. They are not committed.
- Not covered: the browser journey does not cover the transition-choice dialog. That needs a custom two-path workflow, and P3-1 API tests cover the server behavior. Assignee and label pickers, board column editing beyond generated status columns, saved-view sharing settings, resizable panes, the command palette, and visual regression baselines remain for P3-3 and P3-5.
- P3-3 is next for admin screens.

### P3-3 — web administration screens (2026-12-01, Claude Code)

- Settings sections: Projects (managed projects: settings, archive and restore, grants, type activation, field bindings, workflow binding), Teams (create, roster role changes, admin-only member add), Members (role changes, removal, invitations with a one-time code, revocation), Types and fields (rename and add types, create and edit fields with the server preview and an explicit clear for incompatible values), and Workflows (create, draft editor for statuses, transitions, role conditions and field, child, and blocker validators, then preview with issue and board mappings, and publish). Boards gain a column editor and view sharing. Issue create and detail render typed custom fields. See [ADR 0022](adr/0022-web-administration.md).
- Recent-auth endpoints prompt for the password, call `/auth/reauthenticate`, and retry once. Custom workflow rules outside the editable shapes are preserved unchanged.
- `e2e/admin.spec.ts` (runs after issues, before totp) creates and publishes a workflow with a Review status and a second path from To do, creates and binds an Estimate field, binds the workflow to Task, maps Review into the In progress column, then moves a new card. It sees the transition-choice dialog with both candidates, chooses Send to review, saves Estimate 5 across a reload, invites a member through the UI, and confirms the member sees no admin sections, gets the permission message on a direct link, and receives 403 or 404 from the workflow and field APIs.
- `make check-generated lint test-unit test-contract test-integration` exited 0 with changes staged: 151 integration tests passed and none failed. `make test-e2e` exited 0 with 8 of 8 tests passing. No contract or Swift changes in this slice, so `make test-ios` was not rerun. Settings screenshots were reviewed from a disposable instance and are not committed.
- Not covered: team and project rename, organization rename, workflow rollback from a historical version (API supports `WorkflowClone.version`), per-issue replacement values for field migrations, person-field and assignee/label pickers, and browser tests for grants, rosters, and archive. These are listed in HANDOFF.
- P3-4 is next for realtime events.

### P3-4 — real-time events and presence (2026-12-01, Claude Code)

- `GET /api/v1/events` (WebSocket, `github.com/coder/websocket` v1.8.15, pinned) delivers authorized event metadata through `outbox.Delivery`. Resume cursors are AES-GCM sealed and scoped. A new subscription starts from `Delivery.Head`, and access changes produce `resync_required`. Membership or session loss produces `permission_revoked` with close 4403. Issue presence is in memory with a TTL. Staging wakes subscribers through `outbox.NewNotifyingQueue` and `realtime.Hub.Notify`. See [ADR 0023](adr/0023-realtime-event-stream.md).
- The web stream client handles reconnect with jittered backoff, deduplication, stale-version checks, targeted invalidation, and a cache reset on access change. It shows a live-status indicator, "Also viewing" presence, and a revoked-workspace screen. The issue panel keeps an edited draft when a newer version arrives and shows a notice. The workspace project list is now a query, so access changes refetch it.
- Server tests: `TestEventStreamDeliveryReplayAndRevocation` covers cross-site and anonymous handshakes being refused, events for hidden projects never being delivered or leaking titles, replay after reconnect, rejection of foreign and garbage cursors, `access_changed` after a roster removal with no later events for the lost project, and `permission_revoked` plus close 4403 after membership removal. `TestEventStreamSessionRevocationAndForeignOrganization` covers an unknown organization refused like a revoked one, and logout detected on the next heartbeat. `TestEventStreamPresence` covers viewer lists, refusal for an inaccessible issue without disclosure, and TTL expiry. These ran 3 times under `-race` with no failures. `TestCursorsBindScopeAndRejectTampering` is a unit test.
- Browser test: `e2e/realtime.spec.ts` (runs after admin, before totp). A quick add in one browser appears in the other without a reload, both browsers show each other in presence, and a remote save keeps the other browser's unsaved title with a notice. The conflict is then saved over after review. Revoking the project grant clears the other browser's issues and project link, and removing the member shows the revoked-workspace alert.
- `make check-generated lint test-unit test-contract test-integration` exited 0 with changes staged: 155 integration tests passed and none failed. `make test-e2e` exited 0 with 9 of 9 tests passing. `make compose-smoke` exited 0. No OpenAPI or Swift changes were made, so `make test-ios` was not rerun.
- Not covered: iOS stream client (P4-4), LAN latency measurement for M20, multi-process wake-ups (heartbeat fallback only), and organization role refresh in the web client without a reload.
- P3-5 is next for responsive styling and accessibility.

### P3-5 — web UX and accessibility (2026-12-01, Claude Code)

- Added light, dark, and system themes on shared tokens, stored per device with an early apply. The root font is now `100%` instead of `16px`, so browser text size applies. The navigation and issue panel have resizable splitters (pointer and keyboard, with `aria-valuenow`, saved per device). On narrow screens a Menu button shows the navigation. A Ctrl/Cmd+K command palette covers projects, trash, boards, settings, themes, account, and search. Dialogs now focus their marked field after `showModal`. Previously the close button took focus. See [ADR 0024](adr/0024-web-ux-accessibility.md).
- Dependency: `@axe-core/playwright` 4.14.0 (dev, exact pin, released 2026-10-15).
- `e2e/ux.spec.ts` (runs after realtime, before totp) found zero axe violations for the WCAG 2.0/2.1/2.2 A and AA tags on the login page, and on the project list, board, issue panel, and workflow settings in light and dark themes, plus a board at 390 px. It also covers theme persistence and reset, the mobile menu opening and closing after navigation, and keyboard-only use: the palette opening, filtering, and choosing with arrows and Enter, Tab to a card, Alt+ArrowRight announced as `Moved START-n to To do.`, and search from the palette. Splitter keyboard steps persist across a reload, and 200% text causes no horizontal scroll with the quick-add control in view. `e2e/issues.spec.ts` now opens the Menu at phone width. `e2e/admin.spec.ts` now waits for the save to finish before reloading; it previously passed only through timing.
- `make check-generated lint test-unit test-contract test-integration` exited 0 with changes staged: 155 integration tests passed and none failed. `make test-e2e` exited 0 with 12 of 12 tests passing. No server, OpenAPI, or Swift changes, so neither `make test-ios` nor `make compose-smoke` was rerun. Palette and mobile-menu screenshots in dark mode were reviewed from a disposable instance and are not committed.
- G3 evaluation: the usable web core, the real-time two-user scenario, and admin configuration of a custom workflow without SQL all have passing browser evidence, with no mock production paths. Still open, so not claimed: a manual VoiceOver/NVDA pass, visual regression baselines, assignee, label, and person pickers, organization role refresh without reload, and LAN latency measurement (M20).
- Phase 4 (P4-1) is next.

### P4-1 — native API sessions, server switching, revocation UX (2026-12-01, Claude Code)

- `APISession` (`apps/ios/Sources/Accounts/APISession.swift`) is the per-account API scope for all feature models. Its middleware sends the account's bearer only to the account's server, refreshes and replays once after a 401, and fails in-flight and later requests once closed. `run` unwraps the runtime's `ClientError` so `signInRequired`, `differentInstance`, and cancellation reach callers unchanged. Organization, project, and logout calls now go through it. The per-request instance check of ADR 0013 now runs when a session opens and before every refresh grant. See [ADR 0025](adr/0025-native-api-sessions.md).
- The account screen closes the old session on every switch, sign-out, or forget. When the server ends a session it clears all workspace content, leaves other accounts alone, and shows which account and server ended with a "Sign in again" action for that server.
- `make test-ios-product` now starts two independent disposable instances (`deploy/test-client-auth.sh`). New live test: the same email on both servers gets separate Keychain entries, tokens, and organizations; server B returns 403/404 for server A's organization ID; revoking A's native session from A's web session list ends only A (Keychain entry removed) while B keeps working; signing out of B revokes its server session. New unit tests: revocation clears content and only that account; a closed session throws `CancellationError` for later requests; a replaced instance receives neither access nor refresh token.
- First run failed (3 tests): middleware errors arrived wrapped in `ClientError`. Fixed with `APISession.run`. Rerun: `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 — XcodeGen regen clean, unsigned device build, iPhone Duo simulator (iOS 27.2): 18 passed, 0 failed, 2 opt-in hardware tests skipped. `make check-generated lint test-unit test-contract` exited 0. No server, OpenAPI, or web changes, so `test-integration`, `test-e2e`, and `compose-smoke` were not rerun.
- Not covered: a physical Duo run of this build (needs fresh operator authorization), the full system-browser presentation in a UI test, and the iOS 26 runtime (not installed).
- P4-2 is next: native board, list, search, and issue screens built on `APISession.run`.

### P4-2 — native board, list, search, and issue screens (2026-12-01, Claude Code)

- After an organization opens, the app shows a three-column workspace (`apps/ios/Sources/Issues/`). The sidebar lists projects, boards, and search. The content column shows the issue list (sort, paging, quick add, full create), the board, or search. The detail column shows the issue: transitions with the blocker acknowledgement, and a versioned edit of title, priority, dates, and typed custom fields. The edit keeps the draft on a 412 and offers "save over" or "discard". The detail also has parent and child links, adding a child, and trash with a detach-children prompt. The board has status columns, the unmapped group, drag and drop, a visible Move… sheet, VoiceOver move actions with announcements, and the transition-choice and blocker prompts. State lives in memory per session and organization. See [ADR 0026](adr/0026-native-issue-screens.md).
- Bugs found by the E2E and fixed: issue timestamps with fractional seconds failed to decode (the SDK `Client.schoty` now accepts both forms; contract test added). On a compact width, a search result or board card did not open the detail. A Move control overlaid on the card opened the issue instead. Nested scroll views left stale accessibility frames on the board. Save stayed under the keyboard, and the keyboard stayed up after saving.
- New simulator E2E `IssueWorkflowUITests` against a real disposable server: quick add, title edit (server checked), child creation (server children checked), board move through the Move… sheet (server status checked), and search opening the detail. The runner obtains a one-time code from the real consent API. A Debug-only launch hook completes the normal PKCE exchange into a separate Keychain service (ADR 0026). New unit tests cover card anchors, draft patches (empty wrapper clears a date), and plain-text documents.
- `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 twice in a row: XcodeGen regen clean, unsigned device build, and the iPhone Duo simulator (iOS 27.2) with 22 passed, 0 failed, and 2 opt-in hardware tests skipped. `make check-generated lint test-unit test-contract` exited 0 (Swift SDK 11/11). Earlier runs failed while the fixes above were made. No server, OpenAPI, or web changes, so `test-integration`, `test-e2e`, and `compose-smoke` were not rerun.
- Not covered: physical Duo run, iOS 26 runtime, a manual VoiceOver pass, and drag and drop in UI tests (XCUITest cannot synthesize the drag session; the same move path is exercised through the Move… sheet). Rich description editing, comments, and attachments are P4-3. Real-time updates are P4-4. Fold and posture layouts are P4-5. Trash restore, board creation, and column editing stay on the web.
- P4-3 is next.

### P4-3 — native rich-text editor, comments, mentions, attachments (2026-12-01, Claude Code)

- The issue detail edits the description in the shared bundled editor and saves it with the other fields under the same `If-Match`/412 flow. A comments section lists root comments, loads replies on request, and posts, edits, or deletes your own comments, using the editor as the composer. A formatting bar sits above the keyboard for whichever editor has focus. Mentions and issue links come from a native picker over the authorized search API. Attachments use `PhotosPicker` (re-encoded as JPEG) or the file importer, upload with a device-side SHA-256 (reserve, upload, complete), preview in Quick Look from a temporary folder deleted on close, and a ready image can be inserted into the description. See [ADR 0027](adr/0027-native-editor-comments-attachments.md).
- Bridge protocol 1 gains `insertImage {attachmentId, alt}` (UUID only; the page builds `schoty-attachment:<uuid>`) and a `focus` event. Attachment images reach the page only through a native `WKURLSchemeHandler` that downloads through `APISession` and returns verified PNG, JPEG, or GIF. The page keeps `connect-src 'none'`, has no cookies, and never receives a token or server URL.
- Web fix: the comment form now sends `If-Match`. Before this the server answered 428, so web comments had never worked. `e2e/issues.spec.ts` now posts a comment. `e2e/admin.spec.ts` now waits for the save response before reloading. It failed once under load because the Save button is also disabled while a save is in flight.
- Round-trip evidence: `CollaborationUITests` (real disposable server) seeds a description in the web editor's canonical JSON with a heading, mention, issue reference, bold and italic, link, bullet list, checklist, code block, and attachment image. It checks the image loads through the native handler, types into the last paragraph, inserts a mention through the picker, and saves. The server copy differs from the seed only in the edited paragraph and contains the mention. It then posts a comment with a mention and sees it rendered natively. `make test-ios-product` writes the seed, saved description, and comment to a temporary folder, and `packages/editor/test/roundtrip.test.ts` loads each into the web editor with identical canonical output (3/3).
- `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 with changes staged: XcodeGen regen clean, unsigned device build, iPhone Duo simulator (iOS 27.2) 30 passed, 0 failed, 2 opt-in hardware tests skipped, then the web round trip 3/3. Earlier runs failed while the UI test learned to scroll the lazy form, and while the formatting bar moved above the keyboard: it had scrolled under the keyboard, a real usability bug. `make test-e2e` exited 0 (12/12). `make check-generated lint test-unit test-contract` exited 0 (editor 30 passing, 3 round-trip cases skipped without the folder). No server or OpenAPI changes, so `test-integration` and `compose-smoke` were not rerun.
- Flaky: `AccountsTests.revokedSessionClearsContentAndOnlyThatAccount` failed once in a standalone unit run and passed on rerun and in every product run. It was not changed here; it needs a look.
- Not covered: the photo and file pickers are not driven by a UI test (out-of-process system pickers), so the app's own upload path, `IssueAPI.attach`, has no automated test yet. The test seeds its attachment through the API. Comment authors show as "You" or "Member" (no scoped user lookup). Comment images render as a labelled placeholder. Physical Duo run, iOS 26 runtime, manual VoiceOver pass, and fold mid-edit (P4-5) remain.
- P4-4 is next: the realtime stream on iOS.

### P4-4 — native real-time stream, presence, conflict and error states (2026-12-01, Claude Code)

- `EventStream` (`apps/ios/Sources/Realtime/`) implements the ADR 0023 protocol on iOS: one WebSocket per workspace with the bearer in the `Authorization` header (never the URL), an ephemeral no-cookie, no-redirect `URLSession` per connection, a socket that is cancelled when its `APISession` closes, subscribe with resume cursor, dedup by event ID, stale-version skip, and full-jitter backoff capped at 30 s. `resync_required`/`access_changed` reloads projects and screens. `permission_revoked` or close 4403 clears the organization and shows "Access removed", then a probe hands an ended session to the account screen's existing sign-in prompt. A 401 handshake discards the token; a failed refresh ends the stream. See [ADR 0028](adr/0028-native-event-stream.md).
- UI: a sidebar live-status row (Connecting, Live, Offline, Access changed, Signed out), "Also viewing" presence on the issue detail, an offline notice that says unsaved edits stay on the device, the remote-update and 412 conflict notices moved to the top of the detail, "Try again" on list, board, and detail load errors, and an "Unsaved changes" heading. A reload at the same version no longer touches the screen. A 404/403 on reload clears the issue.
- Bug found by the new E2E and fixed: Tiptap's `setEditable` emits an update by default, so making the description editable after load posted a `change` and marked every opened issue as edited (since P4-3). Remote updates were then held back as if the user had typed. The bridge now calls `setEditable(…, false)`, with a regression test in `packages/editor/test/editor.test.ts` that failed before the fix. The draft also ignores a description equal to the server's.
- New tests: `EventStreamTests` (5 unit tests with a scripted socket: subscribe, dedup, stale versions, reconnect resumes from the last cursor without refetch, access change, revocation stops reconnecting, close 4403, sign-in required, presence announce and clear, backoff). `RealtimeUITests` against a real disposable server: the runner invites a second user ("Realtime Peer") and grants project access. The app goes Live, each side sees the other's presence, the peer's title save appears in the open detail with no action, a local unsaved edit survives the peer's next save with the notice, the stale save shows the conflict, and "Save my edits over theirs" stores the app's title while keeping the peer's priority. Revoking the app's native session from the runner's web session list ends it through the stream (sign-in prompt, content gone).
- `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 with changes staged: XcodeGen regen clean, unsigned device build, iPhone Duo simulator (iOS 27.2) 36 passed, 0 failed, 2 opt-in hardware tests skipped, web round trip 3/3. Earlier runs failed while fixing: regen diff against an unstaged project, two test compile errors, duplicate accessibility IDs on `Label`s, the `setEditable` bug, and notices placed below the fold of a lazy form. `make check-generated lint test-unit test-contract` exited 0 (editor 31 passing). No server, OpenAPI, or web source changes, so `test-integration`, `test-e2e`, and `compose-smoke` were not rerun.
- Not covered: a disconnect and reconnect against the real server (covered by unit tests with a scripted socket only; the simulator runner cannot stop the server), project-grant `access_changed` on iOS end to end (unit-tested; the web E2E covers the server side), physical Duo run, and LAN latency (M20). Every event reloads every visible screen; targeted reloads are a later optimization.
- P4-5 is next: Duo adaptive layouts, rotation, partial fold, and the real device check.

### P4-5 — Duo adaptive workspace, rotation, partial fold, physical device (2026-12-01, Claude Code)

- The product workspace follows the Duo posture through the public SDK only (ADR 0003): split view on the outer display, unfolded, partially open with a vertical hinge, and on iOS 26 or without a hinge (size class). Partially open with a horizontal hinge it stacks the list, board or search above the division region and the issue below; the sidebar opens as a sheet from a toolbar button. The `app-resizability` audit found no `UIScreen.main`, interface orientation, idiom, app-lifecycle or layout-guide use; the launch screen and `UIRequiresFullScreen` checks pass (iPhone-only target, so the iPad orientation check does not apply).
- Unsaved edits moved from the detail view's state into an `IssueEditSession` on `WorkspaceStore`, so the layout switch keeps the title, fields, description and comment editors, and conflict flags. Opening another issue still discards them; revocation clears them.
- Bugs found and fixed: (1) the layout switch created a second posture observer whose `hinge == nil` update (its view left the window) overwrote the new posture with `unknown`, so the stacked layout flipped straight back; the workspace now uses one container and the observer ignores nil from a detached view. (2) Moving the draft into the observable session made SwiftUI read the draft binding after a revocation cleared the issue, and its `issue!` crashed the app in `RealtimeUITests`; the binding now uses the issue the form shows.
- New opt-in `WorkspacePostureTourUITests` (`TEST_RUNNER_SCHOTY_MANUAL_POSTURE=1`): signs in to a real server, opens an issue, types a title and description draft, records every posture/layout change with a screenshot, and checks both drafts and an enabled Save at the end. On hardware the test runner cannot resolve a LAN `.local` name, so `deploy/posture-tour-prep.sh` signs in from the Mac, creates the issue and mints the one-time code; only the app talks to the server. Native codes live 60 s, so the phone must be unlocked before minting.
- Simulator (iPhone Duo, iOS 27.2, posture driven by the simulator control): closed/single → fullyOpen/sideBySide → partiallyOpen/sideBySide → rotated partiallyOpen/stacked → partiallyOpen/sideBySide → closed/single, passed in 47 s with drafts kept. Screenshots: [docs/evidence/p4-5/sim/](evidence/p4-5/sim/).
- Physical iPhone Duo (iOS 27.3, operator folding, Debug build signed with the operator's team, trusted LAN HTTPS server from G1): the same six steps passed in 67 s with drafts kept. Screenshots: [docs/evidence/p4-5/device/](evidence/p4-5/device/) (the stacked shot is rotated 180° for reading).
- Not covered: iOS 26 runtime (fallback compile-only), large Dynamic Type and VoiceOver on the folded layouts, landscape on the outer display, iPhone Mirroring/resizing. On the closed (compact) display with the description editor's keyboard up, XCUITest could not find Save; it appears once the keyboard is gone. Not investigated here.
- `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 with changes staged: XcodeGen regen clean, unsigned device build, iPhone Duo simulator (iOS 27.2) 36 passed, 0 failed, 3 opt-in hardware tests skipped (LAN TLS, two posture tours), web round trip 3/3. Earlier runs failed while the tour test learned to reach the editor and Save, on the observer and crash bugs above, and on the device while the runner's LAN access and the 60 s code lifetime were worked around. No server, OpenAPI, or web changes, so `test-integration`, `test-e2e`, and `compose-smoke` were not rerun.
- P4-5's iOS 26 fallback is compile-verified only: no iOS 26 simulator runtime is installed. Next: an iOS 26 runtime run, then G4 review: daily issue management on the device, the open items above, and the M15 checks not covered here.

### P4-5 addendum — fallback below iOS 27.1 (2026-12-01, Claude Code)

- No iOS 26 runtime is installed. An iPhone 18 Pro Max simulator on iOS 27.0 stood in: it is below the `#available(iOS 27.1, *)` gate, so it takes the same fallback path (no hinge interaction, no reserved regions, layout by size class only). **iOS 26 itself is still unverified**; that needs an iOS 26 simulator runtime download, which has not been approved.
- `SCHOTY_AUTH_PORT=18082 SIMULATOR_ID=<iPhone 18 Pro Max, iOS 27.0> make test-ios-product` exited 2 twice. First run: 34 passed, 2 failed, 3 skipped. Second run, after the test fix below: 35 passed, 1 failed, 3 skipped. The web round trip did not run because `test-ios` failed first.
  - `IssueWorkflowUITests` failed because the test picked text field or text view before the issue detail loaded. iOS 27.0 exposes the vertical title `TextField` as a text field, and iOS 27.2 as a text view. A shared `textInput` helper now waits for either. Test-only change.
  - `LaunchUITests.testEditorDraftSurvivesRelayout` still fails on the Pro Max (also on iOS 27.2). It tests the debug-only P0 layout proof (`-layout-proof`). That proof's web editor goes blank when rotation changes the size class, which never happens on the Duo simulator. The product workspace is not affected (next item). Not fixed: the proof is not shipped.
- Product workspace on iOS 27.0, operated through the simulator, against a disposable server prepared with `deploy/posture-tour-prep.sh`. The debug badge read posture `unavailable`, `div 0` throughout. Portrait showed one column, landscape the split view, then one column again in portrait. The stacked layout never appeared. Title and description drafts and an enabled Save survived both rotations. Screenshots: [docs/evidence/p4-5/ios27.0-fallback/](evidence/p4-5/ios27.0-fallback/).
- `deploy/posture-tour-prep.sh` failed without a CA argument (`ca[@]: unbound variable`, bash 3.2 with `set -u`). Fixed.
- Regression check on the default device: `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0: XcodeGen regen clean, unsigned device build, iPhone Duo simulator (iOS 27.2) 36 passed, 0 failed, 3 opt-in hardware tests skipped, web round trip 3/3. No server, OpenAPI, web, or app source changes.

### G4 review — native iOS (2026-12-01, Claude Code)

Gate G4: the real Xcode project builds and tests on a Mac, the app performs daily issue management, and physical Duo signing and install are verified or flagged as blocked, never passed on simulator evidence alone.

**Verdict: not passed. It is blocked on device evidence that needs the operator's hands on the phone.**

Done:
- **Xcode project on a Mac.** XcodeGen regenerates the committed project with no diff. The unsigned device build passes. The simulator suite passes on the iPhone Duo with iOS 27.2 (36 passed, 0 failed, 3 opt-in hardware skips), with a real disposable server (P4-1 to P4-5, and the addendum above).
- **Daily issue management, simulator only.** The tests run against a real API: quick add, edit, child issue, board move, and search (`IssueWorkflowUITests`). Rich description, mention, and comment round trip with the web editor (`CollaborationUITests`). Live updates, presence, conflict, and revocation (`RealtimeUITests`). Two servers with Keychain isolation and revocation (P4-1).
- **Physical Duo, iOS 27.3.** Debug signing, install, and launch passed. Password and passkey sign-in over trusted LAN HTTPS passed (G1). The product workspace fold tour passed: closed, open, partially open, and rotated partially open with the stacked layout. Drafts were kept (P4-5).
- **Fallback.** Below iOS 27.1 (iOS 27.0) the workspace uses size class only and never stacks (addendum above).

Missing, so G4 stays open:
1. **Daily flows on the physical Duo.** Create, board move, edit and save, and comment have not been run on hardware; only sign-in and the fold tour have. This needs the operator to drive the app, or to unlock the phone for a UI test run prepared from the Mac (the test runner on hardware cannot reach the LAN server).
2. **Manual accessibility on hardware (M15).** VoiceOver, including the board's move actions, and large Dynamic Type on the closed, open, and stacked layouts.
3. **Landscape on the outer display (M15).** Not checked on the simulator or on hardware.
4. **Save hidden by the keyboard.** On the closed (compact) display, with the description editor's keyboard up, XCUITest could not find Save (P4-5). Not reproduced on the iOS 27.0 Pro Max, where the simulator's software keyboard was hidden. It needs a check on the phone; if Save cannot be reached there, it is a bug to fix before G4.
5. **iOS 26 runtime.** Only iOS 27.0 stood in. This blocks the M14 "iOS 26 fallback" item, not the G4 wording itself. It needs approval to download an iOS 26 simulator runtime.

Also open, but not G4 blockers: iPhone Mirroring and resizing (M15), the photo and file pickers have no UI test (P4-3), the flaky `AccountsTests.revokedSessionClearsContentAndOnlyThatAccount` (P4-3), and a reconnect against a real server (P4-4).

Next: a device session with the operator for items 1 to 4, then this review again.

### G4 device session — physical Duo daily use (2026-12-01, Claude Code)

Setup: disposable PostgreSQL in Docker on loopback and the native `schoty` binary serving the trusted LAN HTTPS certificate (G1). A fixture account and a "Daily board" were created through the API. The Debug build was signed with the operator's team, passed `codesign --verify --strict`, and was installed and launched with `devicectl`. A one-time sign-in code minted by `deploy/posture-tour-prep.sh` (with the CA argument) signed it in. The operator used the phone; I checked every change on the server.

Bugs found on the device and fixed (each fix verified on the simulator, then reinstalled on the Duo):
1. **Second issue stuck on "Loading issue…" (outer display).** Open an issue, go back, open another: SwiftUI reported the new detail as gone right after it appeared and cancelled its `.task`, so the load never finished and nothing retried. The detail now starts its load from `onChange(of: revision, initial: true)` in an unstructured task. Log evidence on the simulator: `load error START-2 cancelled=1` before the fix.
2. **Issues stuck when switching from search (unfolded).** One edit-session slot in `WorkspaceStore`: while the selection changed, the outgoing and incoming detail views each replaced the other's session, so the loaded issue landed in a discarded session. Both loads returned 200 on the server and the screen still showed the spinner. Sessions are now kept per issue, and selecting an issue prunes the others (going back to the list keeps the draft, as before).
3. **Board shared the unfolded screen with the previous issue.** At the operator's request a board now gets the whole width; a tapped card opens in an inspector beside it with a close button (a sheet on a compact width), and changing section clears the open issue (ADR 0003).

Regression tests: `IssueWorkflowUITests` now goes back to the list and opens a second issue, then opens issue B and issue A again from search. Each new step failed before its fix ("second issue did not load", "START-21 did not load") and passes after it. The child issue's title now contains the parent's unique title so search finds it (the search API does not match "Child of START-17").

Device results (iPhone Duo, iOS 27.3), operator-reported:
- Daily flows on the outer display, then unfolded: quick add, open, edit title and priority, Save, description, comment, board move to In progress (drag), search. Save stayed visible with the description keyboard up, so the P4-5 XCUITest observation does not reproduce by hand. Server records for START-3: title "Duo daily 1 edited", priority high, description "Typed on the Duo", one comment "Duo comment", status In progress (version 5; activity: created, two updates, comment, two transitions). A second issue with the original title, START-6, came from a repeated quick add.
- After the fixes: search A → B → A loads every time. A board fills the unfolded screen, a card opens beside it, and ✕ gives the width back.
- Outer-display landscape, the largest accessibility text size on the closed, unfolded and stacked layouts (text readable, Save reachable), and VoiceOver moving a board card with the "Move to In progress" action: all passed. These ran on the build before the board-layout change (3), which only changes the unfolded board screen.
- Not recorded: device screenshots of this session (only operator reports and server records).

Commands: `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0 after all three fixes: XcodeGen regen clean, unsigned device build, iPhone Duo simulator (iOS 27.2) 36 passed, 0 failed, 3 opt-in hardware tests skipped, web round trip 3/3. The single-test runs above used `xcodebuild test -only-testing:SchotyUITests/IssueWorkflowUITests` against a disposable local server. No server, OpenAPI, or web changes, so `check-generated`, `test-integration`, `test-e2e`, and `compose-smoke` were not rerun.

**G4: passed.** The Xcode project builds and tests on the Mac, the app performs daily issue management on the physical Duo with server-confirmed results, and development signing and install on the Duo are verified. Still open (not G4 gates): an iOS 26 runtime run (M14; iOS 27.0 stood in, download not approved), iPhone Mirroring/resizing (M15), photo/file pickers without a UI test, the flaky `AccountsTests.revokedSessionClearsContentAndOnlyThatAccount`, and a reconnect against a real server. Next: Phase 5.


### P5-3 — scheduled backup, CLI backup/verify/restore, local/S3 targets, optional encryption (2026-12-01, Claude Code)

- `internal/backup` (ADR 0029): one tar.gz stream, optionally age-encrypted to X25519 recipients, with COPY data per table in foreign-key order, every attachment object a committed row references, and a trailing manifest (schema/River versions, row counts, SHA-256 per entry, sequences, master-key HMAC check, key recovery text). The dump reads one repeatable-read snapshot under the `db.BackupBarrier` advisory lock, which only defers attachment cleanup (try-lock, then snooze). Writes continue during a backup, so docs/09's proposed write pause is superseded. A missing or changed object fails the backup.
- CLI: `schoty admin backup create [--output FILE] [--no-encrypt] | list | verify | restore (--input FILE | --from-target NAME) [--identity FILE] [--keep-sessions]`. Admin commands now log to stderr so stdout stays JSON.
- Schedule: `SCHOTY_BACKUP_SCHEDULE=daily@02:00` (UTC) as a River periodic job, `SCHOTY_BACKUP_KEEP_DAILY=7`, and `SCHOTY_BACKUP_KEEP_WEEKLY=4`. The archive is read back and compared before retention deletes anything. Targets: a directory (0600 partial file, fsync, no-clobber hard link) or `s3://bucket/prefix` via minio-go v7.4.1 (aborted multipart on failure, plain HTTP only on loopback). Compose adds the `backup-data` volume, which is on by default. Configuration fails at startup when scheduled backups lack the owner role or the S3 settings are incomplete.
- Restore is offline and only fills an installation that was never set up. It verifies the archive, refuses a different master key, a connected app role, existing accounts, a newer target schema, or a non-empty attachment directory, and checks free space. It migrates to the archive's exact versions, then in one transaction truncates migration seeds, loads with user triggers off, checks row counts and that attachment rows match objects, and revokes sessions. On failure it rolls back and removes written objects, and the target stays retryable. Newer migrations run afterwards.
- Dependencies (pinned, ADR 0029): `filippo.io/age` v1.3.2 (v1.4.0 was released today and not taken), `github.com/minio/minio-go/v7` v7.4.1, and `age-keygen` as a Go `tool`. The test S3 gateway is `versity/versitygw:v1.0.16` (Apache-2.0, digest-pinned, tmpfs) because MinIO no longer publishes images.
- Tests: unit (entry-name allowlist against traversal, retention, daily schedule, backup config). Integration (`internal/httpserver/backup_integration_test.go`, `internal/backup/job_integration_test.go`):
  - An encrypted archive restores into an empty database. Every one of 60 tables is identical row for row, the objects are byte-identical with mode 0600, and identity sequences match. The restored server serves the issue and attachment, and new writes do not collide.
  - The default restore revokes the old cookie, and password login works.
  - Verify fails without the identity, with the wrong identity, and on flipped, truncated, or tampered-ciphertext archives.
  - A wrong master key and a corrupt archive leave the target untouched. An archive that changes between the two passes rolls back, removes its objects, and the same target then accepts a good archive.
  - Removing an object fails the backup. The barrier blocks deletion during a backup.
  - Scheduled job retention is checked on a local directory (0600, no partial files left) and on S3. A failed write publishes nothing.
- Drill (`make test-restore`, `deploy/restore-drill.sh`): install A is set up, gets an issue and a 2 MB random attachment, and runs `schoty admin backup create` while serving. That gave an encrypted 2.0 MB archive (60 tables, 63 rows, 1 object). Install B has new volumes and database passwords and only A's master key. It refuses `verify` without the identity, verifies with it, and restores offline in 1 s or less on this Mac. B then rejects A's old session, signs in with A's password, and serves the same issue and the byte-identical attachment (SHA-256). It then refuses a restore while the app runs ("Schoty server is connected") and after stopping it ("restore target is not empty"). RTO here is a 2 MB fixture on local Docker, not reference hardware.
- Commands, all exit 0 on the final tree: `make check-generated lint test-unit test-contract`, `make test-integration` (15 packages ok, 119 tests passed, 0 skipped), `make compose-smoke` (starts with the default daily backup configured), `make test-restore`. Earlier runs failed and were fixed: the test fixture used a title with spaces as an idempotency key, the CLI logged to stdout and broke JSON parsing, and the drill assertion order exposed that the attachment-directory refusal preceded the running-server check (reordered).
- Not covered: AMD64 hardware, large-instance timing, S3 over TLS against a real provider, key rotation (unsupported; restore requires the original master key), and a manual disaster exercise by the operator. GitHub polling does not exist yet. When P5-1 adds it, restore must leave it paused (ADR 0029). Next: P5-4 (admin backup UI, status and metrics, export, quotas, upgrade test, multi-arch images).

### P5-4 — admin backups, metrics, export, quotas, upgrade test, multi-arch, deployment docs, reference perf (2026-12-01, Claude Code)

- **Backup administration (ADR 0030).** Migration 00015 adds admin backup settings to `instance_settings` (NULL = `SCHOTY_BACKUP_*` defaults), `backup_runs` (one queued/running run at a time), and `attachment_usage_by_org()`. A one-minute River tick (`backup.Scheduler`) closes stale runs, claims a manual run or the due daily slot (up to 3 attempts, 15 minutes apart), and records the result. `GET /admin/backups`, `PUT /admin/backups/settings` (recent auth), and `POST /admin/backups/runs` are instance-admin only and audited. Web: **Settings › Backups** (status, last success, next run, Back up now, schedule and retention, recent runs). Restore stays CLI-only and marks restored active runs `interrupted`.
- **Metrics.** `/metrics` adds backup last success/size/failed, `schoty_jobs{kind,state}` and `schoty_jobs_oldest_wait_seconds{kind}` (outbox lag), `schoty_realtime_clients`, attachment bytes, quota, and highest quota ratio. No tenant labels.
- **Export (ADR 0031).** `GET /orgs/{org}/export` streams NDJSON (header, rows from an explicit table allowlist in one repeatable-read snapshot, footer with counts) for org owners/admins with recent auth; audited. No credentials, personal views, invitations, or attachment bytes (manifest only). Web: **Settings › Data › Download export**. No import and no Markdown yet.
- **Quotas.** Enforcement and the concurrent-reservation test already existed (P2-5). Added `GET /orgs/{org}/usage` and a storage meter on **Settings › Data**.
- **Upgrades.** Migrations now refuse a database newer than the binary. `make test-upgrade` (`deploy/upgrade-test.sh`) builds the commit before the newest migration (eed4170, schema 14) and the tree (schema 15): in-place upgrade keeps an issue and a byte-identical attachment, the old image refuses the upgraded database, and the old version's archive restores into a clean new install. **Bug found and fixed:** restore of a pre-00015 archive failed on the new `backup_runs` fix-up; regression test added.
- **Reference perf (M20, `make test-perf`, `deploy/perf.sh`, `cmd/perf`).** Fresh instance limited to 2 vCPU / 1 GB total (`deploy/compose.perf.yaml`), fixture seeded through the API (10 users as org members on the owning team, 10 projects, 10,000 issues in 15 s), then 10 concurrent users for 2 minutes (200 ms think time, 0 errors). Host: Apple M4, macOS 27.3, Docker Desktop VM (aarch64, 10 CPU, 7.7 GiB). **Not** Raspberry Pi-class or AMD64 hardware.

  | Operation | Count | p50 ms | p95 ms | p99 ms | Target p95 |
  |---|---|---|---|---|---|
  | issue get | 1615 | 2.0 | 5.8 | 20.3 | < 200 |
  | issue list (50) | 1037 | 2.8 | 7.0 | 47.6 | < 200 |
  | issue create | 784 | 4.8 | 99.0 | 193.2 | < 200 |
  | issue update | 1105 | 4.2 | 104.9 | 189.6 | < 200 |
  | search | 803 | 64.7 | 170.2 | 310.1 | < 500 |
  | event delivery (commit → client) | 1889 | 77.7 | 267.4 | 342.8 | < 500 |

  Peak memory: app 54 MiB, database 167 MiB, total 221 MiB (1 GB minimum and 2 GB recommended targets are met with room on this host). **Bug found and fixed:** outbox dispatch was capped at ~20 events/s (River fetches at most `MaxWorkers` jobs per 100 ms cooldown), so a burst of 10k writes left live events ~30–40 s stale. The outbox queue now uses a 10 ms fetch cooldown: the seeded backlog drains in 45 s and live delivery meets the target. **Bug found and fixed:** the `schoty_jobs` metric query had a SQL error (FILTER on a non-aggregate); the metrics test now asserts that series.
- **Docs.** INSTALL: backups admin page, HTTPS/reverse proxy (Caddy), images/architectures/offline install, upgrades and rollback, export, storage. ADRs 0030, 0031; decisions log updated.
- **Images.** `docker buildx build --platform linux/amd64,linux/arm64 -f deploy/Dockerfile -t schoty:multiarch .` → exit 0. Index `sha256:96cfd68528ea7b1008d0a40270af8585265f08009ec392aaca601935429d027a`; amd64 41.8 MB, arm64 39.0 MB. The amd64 binary was executed only under Docker Desktop emulation (`config check` ran and reported missing settings), **not on AMD64 hardware** (M17 stays blocked on that).
- **Commands, all exit 0 on the final tree:** `make check-generated lint test-unit test-contract`; `make test-integration` (15 packages ok, 123 passed, 0 skipped); `make test-e2e` (14 passed, incl. `backups.spec.ts` and axe on Backups and Data in both themes); `make compose-smoke`; `make test-restore` (restore 1 s); `make test-upgrade` (eed4170 → tree, schema 14 → 15); `make test-perf` (table above). Earlier failures fixed along the way: e2e signed-in race and Playwright project wiring, export test idempotency key with spaces, wrong metric expectations, the three bugs above.
- **Not covered / open:** AMD64 and Raspberry Pi-class hardware runs; S3 over TLS against a real provider; CLI-created archives do not appear in the run history; Markdown export and import; instance-wide admin pages from docs/04 (`/admin/health`, `/admin/audit`) beyond backups and metrics; manual disaster exercise by the operator. G5 still needs these plus G0 items (OIDC, live GitHub) and P5-1/P5-2.

### P5-1 — GitHub connections, repository mapping, PR/commit links and CI, signed webhooks, LAN polling (2026-12-02, Claude Code)

- ADR 0032 (implements ADR 0006). Migration 00016: `git_connections` (PAT or GitHub App; credential and webhook secret AES-GCM sealed under the master key), `git_repositories` (by GitHub numeric id), `project_repositories`, `git_links`, `git_deliveries`; all RLS-forced. API: connections (create checks the credential with GitHub, recent auth for credentials and delete), repositories, project mappings, issue links (list, explicit create, refresh, delete). Webhook: `POST /api/v1/orgs/{org}/git/connections/{connection}/webhook` (HMAC only, CSRF-exempt, replay-safe, paused/unmapped/unsupported acknowledged). Polling: one-minute River tick, ETags, rate-limit backoff, CI from commit statuses and (when readable) check runs. SSRF: non-public addresses refused unless in `SCHOTY_GIT_PRIVATE_HOSTS`; off-host redirects refused. Restore pauses connections. Export includes repositories, mappings, and links.
- **Live (M13):** operator authorized creating a private throwaway repo and token. `masonbesmer/schoty-github-fixture` (PR #1 "START-1 Fixture pull request", `fixture-ci` success status) and a fine-grained, read-only, single-repository token (30 days, stored outside the repo at mode 0600). `make test-github-live` → exit 0 with the production network policy against api.github.com: invalid token rejected (422), out-of-scope repo 404, polling linked PR #1 to START-1 by its title key, refresh read CI `success`, explicit commit link fetched with CI `success`.
- **Tests:** unit (`internal/git/github`: SSRF guard incl. metadata/CGNAT/ULA addresses, base URL validation, CI combination, rate-limit parsing, off-host redirect refusal, App JWT verified with the public key and token caching). Integration `TestGitHubIntegration` against a fake TLS GitHub: admin-only connections, rejected credential, no credential or secret in responses or plaintext in the DB, cross-org isolation, repository resolve/duplicate/404, mapping by admins only, bad signature and unknown connection 401, key in an unmapped project not linked, replay and stale payloads ignored, status event sets CI, explicit link permissions and mapping checks, polling with commit keys, CI refresh, If-None-Match, rate-limit backoff and cached refresh, pause stops webhooks and links, unlink/unmap, audit records, `issue.git_links_changed` events. Restore test now also checks connections come back paused.
- **Commands, all exit 0:** `make generate lint test-unit test-contract`; `make test-integration` (15 packages ok, 129 passed, 0 skipped); `make test-github-live`; `make test-e2e` (14 passed); `make compose-smoke`; `make test-upgrade` (f29e2d7 → tree, schema 15 → 16); `make test-restore`.
- **Not covered / open:** real webhook delivery from github.com (needs a public HTTPS endpoint); a registered GitHub App and GHES; webhook rate limiting (docs/09); web and iOS screens (P5-2). Next: P5-2.

### P5-2 — GitHub web admin and issue UI, native Git links and status (2026-12-02, Claude Code)

- **Web.** Settings › GitHub (org owners/admins): add a token or GitHub App connection (webhook URL and secret shown once), health per connection (OK/last checked, error, paused), pause/resume, delete; add/remove repositories with polling state and rate-limit time; a project checkbox per repository for mapping. Issue panel: a GitHub section listing linked PRs and commits (number/short SHA, title, repository, state, CI result as text and symbol, "checked … ago", source), Refresh, and for contributors manual link by PR number or SHA and Unlink. The section is hidden when the project has no repositories and nothing is linked. Live updates come from `issue.git_links_changed` events through the existing issue query invalidation.
- **iOS.** `GitLinksSection` in the issue detail: linked PRs and commits with state, CI label (icon + text), last-checked time, tap opens GitHub, and Refresh. Read-only (linking and setup stay in the web app). Found and fixed during the run: a `.task` on content that starts empty never ran, so the section is always present with an empty-state message.
- **Gate evidence (link and refresh shown in both clients), real GitHub fixture repository:**
  - `make test-e2e-github` → exit 0, 15 passed: `github.spec.ts` adds the connection through the UI, adds the repository, maps it to Starter, opens START-1, shows PR #1 linking to github.com, Refresh shows "✓ CI passed" and "checked just now", and the issue panel has zero axe WCAG 2.2 AA violations. `ux.spec.ts` also audits Settings › GitHub in both themes.
  - `make test-ios-github` → exit 0 on the iPhone Duo simulator (iOS 27.2): 40 tests, 37 passed, 3 skipped (manual LAN/posture tests), 0 failed. `GitHubUITests.testIssueShowsAndRefreshesLinkedPullRequest` sets up the connection over the API, then in the app opens START-1, finds PR #1 with its title and repository, taps Refresh, and sees "CI passed".
- Also exit 0: `make check-generated lint test-unit`, `make test-e2e` (14 passed without the GitHub project).
- Not covered: physical Duo run of the new section (simulator only), VoiceOver pass of the new screens, iOS manual linking (web only by design). Phase 5 tasks are now all implemented; next is the G5 review (see the open items in P5-1, P5-3, and P5-4 and the blockers in HANDOFF).


### G5 review — MVP release (2026-12-02, Claude Code)

Gate G5: G1–G4 and all Phase 5 acceptance pass, negative security suite and independent review complete, `make verify` succeeds, clean-clone install documented, actual Duo evidence, no secret leakage. Missing signing, GitHub credentials, or ARM64 hardware are blockers, not passes.

**Verdict at review time: not passed.** Superseded 2026-12-03: every blocker below was closed or waived; see the release report (`docs/evidence/g5/release-report.md`).

New evidence in this review:
- **OIDC (M02, G0 item 2).** `make test-oidc` (`deploy/oidc-test.sh`, `deploy/oidc/`) → exit 0, twice. A disposable Authentik 2026.8.5 (digest-pinned; newer patches were under two weeks old) behind a pinned nginx 1.29.3 with a throwaway CA for `authentik.localhost`; Schoty trusts only that CA (`SSL_CERT_FILE`), Chromium accepts only that key (SPKI pin). Browser: SSO before linking is refused with `sso_not_linked` and no account is created; the owner links from Account after re-entering the password; after sign-out, "Continue with Authentik" signs in; a new browser signs in through Authentik's username and password steps. Server records: one `oidc_identities` row, `auth.oidc_linked` once, `auth.oidc_not_linked` audited, one user. Fixed: the account page now confirms a link (`?sso=linked`). Authentik 2026.8 needs `grant_types: [authorization_code]` on the provider (documented in INSTALL).
- **Dependency scan (M19).** New `make scan`: `go tool govulncheck ./...` (pinned v1.9.0) → no vulnerabilities; `pnpm audit --prod` → none. Full `pnpm audit` → 1 critical in build tooling only: `cross-spawn` 7.0.x under eslint (GHSA-ghv9-86vm-4v8m, Windows batch-file injection). Not shipped in the image or app. Fixed 2026-12-02: lockfile updated to `cross-spawn` 7.1.2.
- **Credentials.** `git log -p --all` and the working tree searched for GitHub tokens, private keys, AWS keys, Slack and API keys → none. The fixture token lives outside the repository.
- **`make verify`** → exit 0 on this tree: check-generated, lint, unit, contract, integration (15 packages, 129 passed, 0 skipped), browser E2E (14 passed), iOS simulator suite, build.
- **CI.** Never ran: `masonbesmer/schoty` (private) has an active workflow and Actions enabled, yet 0 runs after four pushes to `main`. Operator check needed on github.com (Actions billing or private-repo policy).

| Check | Result | Evidence / what is missing |
|---|---|---|
| M01 Fresh install | Pass | `make compose-smoke`; G1 loopback-only outbound check |
| M02 Identity | Pass | P1-2, G1 device passkey, `make test-oidc` |
| M03 Orgs/projects | Pass | P1-3 integration |
| M04 Isolation | Pass | Integration suites incl. search, events, exports, GitHub keys; consolidated adversarial suite still part of the independent review |
| M05 Issue lifecycle | Pass | P2-1, P3-2, G4 device session |
| M06 Concurrency | Pass | P0-7, P2-x races, quota race test |
| M07 Custom fields | Pass | P2-2, P3-3 |
| M08 Workflow | Pass | P2-4, `admin.spec.ts` |
| M09 Board | Pass | P3-1, P3-2, P4-2 |
| M10 List/search | Pass | P2-6, P3-2 |
| M11 Collaboration | Pass | P2-5, P4-3 web↔iOS round trip |
| M12 Live updates | Pass | P3-4, P4-4, perf event latency |
| M13 GitHub | Pass | Live polling, links, refresh in both clients pass. Real github.com webhook deliveries (ping, push, status) verified through a tunnel; a registered GitHub App connection passes the live journey (`make test-github-app-live`). See "Real GitHub webhook" and "Registered GitHub App". GHES not exercised (not an MVP gate) |
| M14 Native project | Pass | Regeneration, builds, tests, multi-server pass. iOS 26 fallback: unit/UI suite and real-server product suite pass on an iPhone 17 Pro simulator running iOS 26.4 (23E244); see "iOS 26 runtime" |
| M15 Duo | Pass (waiver) | Fold tour, rotation, Dynamic Type, VoiceOver board moves on hardware (G4). iPhone Mirroring/resizing waived by the operator (see "Operator waivers") |
| M16 Backups | Pass | P5-3 drill, P5-4 admin and upgrade restore |
| M17 Hosting | Pass (waiver) | arm64 run, multi-arch build, trusted LAN HTTPS, upgrade test pass; AMD64 image built natively and run (`make compose-smoke`, `make test-restore`) on GitHub's ubuntu-24.04 x86_64 runner (CI run 46953956657). Pi-class hardware run waived by the operator (2026-12-02) |
| M18 UX | Pass (waiver) | axe on all main screens both themes, keyboard, 200% text. Manual VoiceOver/NVDA pass waived by the operator (2026-12-02). Visual regression baselines for login, board, and issue panel in both themes (ADR 0024) |
| M19 Security | Pass | Scan, credentials, CSRF/XSS/SSRF/replay/traversal tests, TLS refusal, independent review (ADR 0033: 0 critical/high; all medium findings fixed), webhook rate limit. `cross-spawn` updated to 7.1.2, so `make scan` (full `pnpm audit`) is clean. Deferred low findings closed 2026-12-02: presence after a move and replay after a move fixed; the remaining existence oracles accepted by design (ADR 0033) |
| M20 Performance | Pass (recorded host) | P5-4: Apple M4 under 2 vCPU/1 GB, all p95 targets met, 221 MiB peak. Pi-class not measured |

Next, in order of what unblocks most: (1) operator checks why Actions does not run (an Ubuntu runner also gives the AMD64 evidence); (2) an independent security review of auth, tenancy, GitHub webhook/SSRF, backup/restore, and export; (3) webhook rate limit; (4) operator sessions for VoiceOver on web, iPhone Mirroring, and the iOS 26 runtime download; (5) a public HTTPS endpoint (or tunnel) to receive a real GitHub webhook.


### Security review — independent G5 review and fixes (2026-12-02, Claude Code)

- Four independent read-only reviewers (identity and sessions; tenancy and authorization; integrations, files, and backups; web and iOS clients), each given only code, spec, and a threat model. **No critical or high findings.** 7 medium and 18 low/informational in total. All mediums and most lows are fixed with regression tests; the rest are recorded with reasons in ADR 0033.
- Fixed:
  - **Identity:** one SSO link per account (migration 00017), with view and unlink via `GET/DELETE /me/sso` (recent auth). A password reset removes the SSO link, other reset links, and pending native codes. Admin reset and instance invites need recent auth. MFA is capped at 30 guesses per hour. Every `X-Forwarded-For` line is read.
  - **GitHub:** at most 50 issue keys per object. The webhook quota counts only verified deliveries, and failures are keyed by IPv6 /64. CI status moves only forward (`ci_updated_at`). Link and repository URLs must be https on the connection's web host. Admin-facing poll errors are generic. NAT64, 6to4, Teredo, and benchmarking ranges are refused. Credential probes are never cached. Manual refresh is limited to 10 per minute per user.
  - **Tenancy:** guests without grants see no org labels or org label events.
  - **Backup:** archive manifests carry an HMAC under the master key. Older archives need `--allow-unauthenticated-archive`.
  - **Clients:** native sign-in approval needs a recent sign-in, and the consent page has a warning and a password step. The app no longer registers `schoty://`. iOS opens only https GitHub links, and the iOS editor no longer loads remote images.
- One existing test encoded the old behavior: `TestNativeCodeFlow` expected a stale browser session to approve a native sign-in. Now it asserts the refusal and approval after re-authentication.
- Commands, all exit 0 on the final tree: `make verify` (integration: 136 passed, 0 skipped; browser: 14 passed; iOS suite; build), `make test-ios-github` (iOS product suite incl. GitHub), `make test-e2e-github`, `make test-oidc`, `make test-upgrade` (old archive restored with the new flag).
- Deferred (ADR 0033): presence re-authorization on move/trash (≤60 s exposure of viewer names), existence oracles from cycle checks, board column drops, project key uniqueness, and replay after a move; a claimed https redirect for native sign-in (needs a public domain).


### CI — first runs on GitHub Actions (2026-12-02, Claude Code)

- The operator enabled Actions on `masonbesmer/schoty` (it had been disabled, which is why no run ever existed). The workflow gained the integration suite, `make compose-smoke`, `make test-restore`, `make scan`, a sqlc generation check, and `workflow_dispatch`.
- Run 46949254252 (manual) **failed** at `make lint`: `internal/web/web.go:9:12: pattern all:dist: no matching files found`. A clean clone had no `internal/web/dist/.gitkeep`: the broad `dist/` ignore excluded the directory, so the later `!…/.gitkeep` exception could not apply, and the file was never committed. Fixed in d378a12 (directory re-included before the content rule; placeholder committed).
- Run 46953956657 (push, d378a12): **backend-web succeeded on ubuntu-24.04 (go1.27.4 linux/amd64)**: generated-code check including sqlc, lint, unit, build, contract, `make test-integration` (0 skips), `make compose-smoke` (image built with `GOARCH=amd64` and run: PASS), `make test-restore` (PASS), `make scan` (no Go or production npm vulnerabilities). **apple was cancelled both times without starting**: "The job was not acquired by Runner of type hosted even after multiple attempts" (GitHub macOS arm64 capacity). The Swift client is generated and tested locally by `make verify`; the CI job runs when GitHub has capacity.
- Run 47020538017 (push, 37888aa, 2026-12-03): **both jobs succeeded**, the first all-green run. Fixes since: `compose-smoke` failed intermittently with curl error 23 (`curl | grep -q` under pipefail; grep now reads all output); the `macos-26` image has Xcode 26.0–26.4.1 but no 27.2, so the job selects the newest installed Xcode; under Xcode 26 SwiftPM copied the symlinked test fixtures as a dangling link, so the Swift tests now read `packages/api-contract/fixtures` from the source tree.

### iOS 26 runtime — M14 fallback run (2026-12-02, Claude Code)

- Installed the iOS 26.4 simulator runtime (23E244, arm64, 8.46 GB) with operator approval via `xcodebuild -downloadPlatform iOS -buildVersion 26.4`. The iPhone Duo device type is iOS 27-only, so an iPhone 17 Pro simulator ran iOS 26.4.
- `make test-ios SIMULATOR_ID=<iOS 26.4>`: 50 passed, 0 failed, 9 skipped (the real-server UI tests). Same on iPhone Duo iOS 27.2: 50/0/9.
- `make test-ios-product` (two disposable servers): iOS 26.4 55 passed, 0 failed, 4 skipped; iPhone Duo iOS 27.2 55/0/4. Skips: GitHub fixture (`make test-ios-github`), manual LAN HTTPS, and the two manual Duo posture tours.
- Fixed `AccountsTests.revokedSessionClearsContentAndOnlyThatAccount` (failed on the first iOS 26.4 run). Cause: on a revoked session the account screen set `ended` before reloading saved accounts, so the "sign in again" prompt could show beside a stale list. It now reloads accounts first. Unit suite then passed 5 of 5 runs on iOS 26.4.
- Fixed `CollaborationUITests` on taller screens: its scroll helper dragged 30% of the screen per step and left the target under the navigation bar on iPhone 17 Pro, so the tap missed the editor. Shorter drags; passes on both devices.
- M14 is now Pass.

### Operator waivers (2026-12-02)

- M17: the Pi-class hardware run is waived. AMD64 (CI) and arm64 (Apple Silicon) runs stand; M20 performance remains measured on the recorded host only.
- M18: the manual screen-reader pass on the web is waived. Automated axe checks on all main screens in both themes still pass. Visual regression baselines remain open.
- M15: the iPhone Mirroring/resizing check is waived (operator, 2026-12-02). Fold tour, rotation, Dynamic Type, and VoiceOver on the physical Duo stand; window resizing remains covered only by the simulator layout tests.


### cross-spawn update — M19 (2026-12-02, Claude Code)

- `pnpm update -r --depth Infinity cross-spawn`: 7.0.6 → 7.1.2 (eslint's range; fixes GHSA-ghv9-86vm-4v8m). Only `pnpm-lock.yaml` changed. The operator dropped the self-imposed two-week wait for new releases.
- `make scan`: govulncheck no vulnerabilities; `pnpm audit` (all dependencies) no known vulnerabilities. The scan now fails on any advisory, dev-only included (the fallback is removed). `eslint .` passes.

### Deferred security findings — M19 (2026-12-02, Claude Code)

- Presence after a move: each event stream re-checks the issue it is present on at every sync and leaves presence with `presence_denied` once it cannot read it (`internal/realtime/conn.go`). `TestEventStreamPresence` moves a viewed issue into a project the member cannot read; the member is dropped within 0.9 s (60 s TTL before). Fails without the fix.
- Replay after a move: migration 00018 records each issue event's project (`outbox_events.project_id`, set by a trigger); delivery also requires read access to it. `TestIssueOutboxDeliveryRechecksMoveTrashAndGrant` now expects the destination-only viewer to get `issue.moved` but not `issue.created` from the source project; it fails without the fix.
- Remaining existence oracles (cycle refusals, blocker gates, column removal with hidden mappings, key/slug uniqueness) accepted by design; reasons in ADR 0033.
- `make test-integration` (15 packages), `go test ./...`, `go vet`, `gofmt`: pass.
### Visual regression baselines — M18 (2026-12-02, Claude Code)

- `apps/web/e2e/visual.spec.ts`: six baselines (login, board, issue panel × light, dark), macOS Chromium, 1280×900, own VIS fixture project, times masked. Runs in `make test-e2e` after the backups spec.
- Evidence: baselines written, then `make test-e2e` twice without updating: 16 passed, 0 failed both times (0 pixels different).
- First check run caught the time mask changing width with the timestamp text (54 px); the mask now covers the fixed-width container.
- Seen once while iterating, not reproduced in the next four runs: `admin.spec.ts` "Move START-2" matched two buttons (strict-mode violation). Not changed here.
- Note: the workspace content uses `<article id="main-content">`, not a `main` landmark (login and account pages do use `main`). axe does not flag it; left as is.

### Real GitHub webhook — M13 (2026-12-02, Claude Code)

- Disposable Schoty (compose project `schoty-hook`) with a PAT connection to `masonbesmer/schoty-github-fixture`, mapped to START; issue START-1. Public HTTPS via a Cloudflare quick tunnel (cloudflared 2026.11.2). Operator approved the repository webhook and commit.
- Webhook 719867139 (events: push, pull_request, status, check_suite; JSON; signed with the connection's secret):
  - ping: 202.
  - push of commit `7526e59` ("START-1 webhook delivery check"): 202, delivery `6a957430-eea6-11f1-858a-805f9ba6dca8`. The commit link for START-1 was created at 23:16:35.364Z in the same transaction as the `git_deliveries` row; the last poll ran at 23:16:05Z, before the commit existed.
  - status `success` on that commit: 202, delivery `76bcb610-eea6-11f1-99bc-fd874831b85d`; the link's `ci_status` became `success`.
- Torn down: webhook deleted (repository has 0 hooks), tunnel stopped, containers and volumes removed, secrets deleted. The fixture repository keeps the check commit under `webhook-checks/`.
- The registered GitHub App was verified afterwards; see "Registered GitHub App".

### Registered GitHub App — M13 (2026-12-02, Claude Code)

- Operator signed in to GitHub in a headed Playwright Chromium; the rest was scripted. The App was created through GitHub's manifest flow: private App `schoty-dev-fixture-3cba80` (id 6035005), read-only permissions (metadata, contents, pull requests, commit statuses, checks), no webhook, no events. Installed on `masonbesmer` with "Only select repositories" = `schoty-github-fixture`; installation 188468296. Checked through the API with an installation token: `repository_selection=selected`, one repository, the five read permissions only.
- App id, installation id, and private key are stored outside the repo in `~/.schoty-dev-github-app/` (directory 0700, files 0600). Client and webhook secrets from the manifest conversion were discarded.
- `make test-github-app-live` (new; `TestGitHubLive` with `SCHOTY_LIVE_GITHUB_APP_DIR`) → PASS with the production network policy against api.github.com: unknown installation rejected (422), out-of-scope repo 404, polling linked PR #1 to START-1, refresh read CI `success`, explicit commit link `bb83bc3` with CI `success`. `make test-github-live` (PAT) still passes.
- Bug found and fixed: an App connection whose installation id the App does not have returned 404 `git_remote_not_found` instead of 422 `git_credential_rejected` (GitHub answers 404 on the token mint). `AppInstallation.Token` now reports a 404 mint as a rejected credential; unit test added.

### G5 release report (2026-12-03, Claude Code)

- Commit under test: `0879197`. `make verify` → exit 0 (integration 136 passed, 0 skipped; browser 16 passed; iOS suite passed; build). `make scan` → exit 0.
- `docker buildx build --platform linux/amd64,linux/arm64 … --output type=oci` → exit 0; index `sha256:4810ce06…`, digests in the report. Not pushed.
- G5 marked passed. Report: `docs/evidence/g5/release-report.md`. No ADR changes. Blockers: none; `v0.1.0` tag needs operator authorization.
- Next: v0.2 detailed tasks and acceptance.

### V2-1 — issue templates (2026-12-03, Claude Code)

- Plan: `docs/14-v0.2.md` (tasks V2-1…V2-9, acceptance A01–A09). ADR 0034.
- Migration `00019_issue_templates.sql` (RLS, composite FK to projects). Endpoints `GET/POST /orgs/{org}/projects/{project}/templates`, `GET/PUT/DELETE …/templates/{template}` (`If-Match`); `createIssue` takes `templateId` and `title` became optional. Clients regenerated.
- Web: Settings → Projects → "Issue templates" panel; template picker in "New issue". iOS: template picker in the create screen.
- `TestIssueTemplates` (real PostgreSQL) → PASS: admin-only management (member 403, other org 404), readers without create rights 403, no project 404, cross-project template rejected, type mismatch 422, request values override (including an empty label list), assignee who left the team fails at use (422) instead of being dropped, 428/412 versioning, delete.
- `make test-e2e` → 16 passed, including the new `v02.spec.ts` "create an issue from a template (A01)". The two login baselines were refreshed: they still showed the old "Atlas" name from before the rename (`3d15abf`); the logo mark letter was also still "A" and is now "S".

### V2-2 — recurring issues (2026-12-03, Claude Code)

- ADR 0035. Package `internal/recurrence` (RFC 5545 subset: daily/weekly/monthly, interval, BYDAY, BYMONTHDAY incl. -1; DST gap uses the pre-gap offset, overlap the first instant). Migration `00020_recurrences.sql`: `recurrence_rules`, `recurrence_occurrences` (`PRIMARY KEY (org_id, rule_id, occurrence_date)`), SECURITY DEFINER `due_recurrence_rules(at, max_rows)`. River job `schoty_recurrence`, one-minute tick, own queue.
- Endpoints under `/orgs/{org}/projects/{project}/recurrences`: list/create, get/put/delete, `PUT …/state` (pause/resume), `POST …/catch-up` (≤20), `GET …/occurrences`. Issue creation was factored out of `runIssueMutation` (`issueMutationIn`, `createIssueChange`) so an occurrence's issue, its occurrence row, the rule update, audit and outbox commit together.
- Project config events (`project.template_*`, `project.recurrence_*`) are now unversioned, because the web client drops repeated versions of one resource.
- Web: Settings → Projects → "Recurring issues" (create, edit, pause/resume, catch up, delete). No iOS UI (management is web-only, like other project settings).
- `go test ./internal/recurrence` → ok (expansion, invalid rules, DST gap/overlap and one occurrence per local day, skip-missed and bounded long outages).
- `TestRecurringIssues`, `TestRecurrenceDaylightSaving` (real PostgreSQL) → PASS: admin-only management, invalid zone/rule/template 422, template in use 409, nothing before the first instant, three missed days → one issue and three skipped, retry plus five concurrent workers → still one issue per date, catch-up 2 then 1 then 409, occurrences paging, pause/resume (resumer becomes owner), owner losing the project grant pauses with `owner_lost_access` and creates nothing, template whose assignee left the team pauses with `template_invalid`, New York 02:30 rule: 07:30Z, 07:30Z (gap day → 03:30 EDT), 06:30Z.
- Full `go test -tags integration ./...` → all packages ok. `gofmt` fix for `templates.go` from V2-1.
- `make test-e2e` → 18 passed, including `v02.spec.ts` "schedule, pause and resume a recurring issue (A02)". The `admin.spec.ts` "Move START-2" strict-mode failure recorded under the visual baselines entry happened again: columns load separately, so right after a move the old column can still show the card until its refetch lands. The spec now waits for the card to leave Backlog before the next move.
- `make test-ios-product` on 2026-12-03 (V2-1 tree) → exit 0; xcresult shows `V02UITests.testCreateIssueFromTemplate` passed on the iPhone Duo simulator (iOS 27.2).

### V2-3 — bulk edit (2026-12-03, Claude Code)

- ADR 0036. `POST /orgs/{org}/issues/bulk` (≤100 issues with versions; priority, labels and assignees add/remove, start/due set or clear, target status, or trash alone); per-item results; `atomic`; receipts in `bulk_edit_receipts` (migration `00021_bulk_edit.sql`). Each item runs through the single-edit code under its row lock; a target status resolves to the single transition into it (none → `transition_unavailable`, several → `ambiguous_transition`).
- Web: row checkboxes and a bulk bar on the project list; results summary keeps failed issues selected. iOS: "Select" mode with priority, status and trash.
- `TestBulkEdit` (real PostgreSQL) → PASS: request validation (missing key 400, empty/duplicate/trash-mix/101 items 422, other org 404), mixed results (updated; stale 412; hidden project 404 without content), replay with the same key returns the same results, a different body with that key 409, unavailable transition, atomic rollback leaves the valid item unchanged, atomic success, bulk trash.
- Browser E2E (worktree of `8e86e1f`) → 19 passed, including "bulk edit selected issues (A03)". The iOS product suite in that worktree failed its project-regeneration check before any test ran (XcodeGen writes different group IDs under `.build/wt`); rerun in the main checkout below.

### V2-4 / V2-5 — in-app and email notifications (2026-12-03, Claude Code)

- ADR 0037. Migration `00022_notifications.sql` (`notifications`, `notification_preferences`, SECURITY DEFINER `pending_notification_emails`). Notifications are written in the cause's transaction from four hooks: assignee diff, new mentions, comment creation (creator and assignees, not those mentioned in it), and every workflow transition. Never to the actor; only to people who can read the issue then; preferences per kind and channel.
- Endpoints: `GET /orgs/{org}/notifications` (unread and kind filters, cursor, unread count), `PUT …/notifications/{id}` (read/unread), `POST …/notifications/read-all`, `GET/PUT /orgs/{org}/notification-preferences` (`emailAvailable`). Real-time `notification.created` only to the recipient.
- Email: package `internal/mail` (smtps or mandatory STARTTLS, plain only for a loopback relay, verified certificates, header injection stripped, 5xx classified) and `internal/mail/mailtest` (in-process SMTP sink with STARTTLS). Config `SCHOTY_SMTP_URL`, `SCHOTY_SMTP_FROM`, `SCHOTY_SMTP_PASSWORD_FILE` (validated, redacted). River job `schoty_notification_email` every 15 s rechecks membership, access, trash and preference before sending key, title, kind and link only.
- `go test ./internal/mail ./internal/config` → ok. `TestNotifications`, `TestNotificationEmail`, `TestNotificationEmailDisabled` (real PostgreSQL) → PASS: each kind once, no self-notification, existing assignees not re-notified, mention suppresses the duplicate "commented", preference off suppresses, filters/read/unread/read-all/paging, other users and other organizations 404, revoked access hides old notifications and the unread count and blocks new ones, real-time event to the recipient only (a bystander's stream saw none); email over STARTTLS once, without the description, preference off → in-app only, revoked access → dropped, 550 → dropped without retry, no SMTP → nothing queued and `emailAvailable: false`.
- Full `go test -tags integration ./...` → all packages ok.

### V2-6 — personal inbox and dashboard (2026-12-03, Claude Code)

- `GET /orgs/{org}/me/dashboard?timeZone=…`: open issues assigned to the caller in readable projects (status category not done/canceled in the bound workflow), bucketed overdue / today / next 7 days / later-or-none by the caller's local date, plus recent open issues they created and the unread notification count.
- Web: "My work" and "Inbox" in the sidebar (unread badge), inbox filters (unread, kind), mark read/unread, mark all read, opening a notification marks it read and opens the issue beside the inbox, notification settings (in-app and email per kind, email disabled note when SMTP is absent). Issue and notification events refresh both pages.
- iOS: "My work" and "Inbox" sections (unread badge), opening a notification marks it read and shows the issue, swipe to mark read/unread, mark all read. The list's select mode now uses the system's multiple selection (edit mode): on the compact outer display, the earlier button-based selection also opened the tapped issue, which broke bulk edit there (found by `testBulkPriority`).
- `make test-ios` takes `IOS_TEST_ARGS` (for example `-only-testing:SchotyUITests/V02UITests`) to run part of the suite.
- `make test-e2e` → 20 passed, including "inbox updates live, opens the issue and marks it read; My work lists it (A04, A06)".
- `TestPersonalDashboard` (real PostgreSQL) → PASS: buckets in Pacific/Kiritimati (UTC+14), done and hidden-project issues excluded, invalid zone 422, other organization 404, unread count excludes the hidden project's notification.
- iOS `IOS_TEST_ARGS=-only-testing:SchotyUITests/V02UITests make test-ios-product` → V02UITests passed 3/3 on the iPhone Duo simulator (templates, bulk priority, inbox and My work); the script's later editor round-trip check fails in a filtered run by design (it needs CollaborationUITests' output).

### V2-7 — saved view refinements (2026-12-03, Claude Code)

- Migration `00023_view_display.sql`: `saved_views.display` (layout board/list, grouping none/status/assignee/priority/project/label, up to 10 columns). Validated on create/update; an update without `display` keeps the stored one, so older clients cannot reset it. New sort `created-at`; new filter kinds `assigned-to-me` (bound to whoever runs the query) and `unassigned`. `POST /orgs/{org}/views/{view}/duplicate` (Idempotency-Key) copies a readable view into the caller's personal view; a view whose filter the caller cannot fully inspect is 409 `view_not_copyable`.
- Grouping is applied by clients to the view's sorted results (docs/14 V2-7 revised): paging stays the server's stable sort, and an issue with several assignees or labels appears under each.
- Web: "View settings" chooses board or list, grouping and columns; list views render groups and the chosen columns; "Duplicate" on boards and lists. Assignee groups show names to organization admins (the only role that can list members) and "You" or a short reference to others. iOS: views whose layout is list open as a grouped list (assignee and label groups use short references).
- `TestSavedViewRefinements` (real PostgreSQL) → PASS: display stored and validated (bad layout/grouping/column/duplicate column 422), `assigned-to-me` differs per viewer of one shared view, `unassigned`, `created-at` paging across pages, filter `assigned-to-me` with an id rejected, display kept on an update that omits it, duplicate is personal, owned and editable by the caller, idempotent, another user's personal view 404, missing key 400.
- iOS `IOS_TEST_ARGS=-only-testing:SchotyUITests/V02UITests make test-ios-product` → 4/4 passed, including `testGroupedListView`. Browser journeys for V2-7 ("show a saved view as a grouped list…") and the refreshed board baseline (the new Duplicate button) are recorded with V2-8: the run on this commit's tree also contained in-progress V2-8 server code (export version 2), which failed `backups.spec.ts` before the visual and v02 specs ran.

### V2-8 — organization archive export and import, Markdown (2026-12-03, Claude Code)

- ADR 0038. Export format version 2 (`ExportVersion = 2`): adds `issue_templates`, `recurrence_rules`, `recurrence_occurrences`, and `people` (former members referenced through foreign keys to `users`, found from the catalog: id and display name only). `GET /orgs/{org}/export?format=archive` streams a ZIP (`export.ndjson` deflated, `attachments/<id>` stored, each file checked against its SHA-256 while copying).
- `POST /orgs/import?slug=&name=` (instance admin, recent sign-in, `SCHOTY_IMPORT_MAX_BYTES`, default 2 GiB): strict entry names, header/footer/schema-version checks, every exported ID and every occurrence of it replaced by a new UUID, members matched by email (others become disabled accounts), importer becomes owner, Git tables and global issue types skipped, recurrence rules paused, rows inserted with only the columns the app role may write, trigger-seeded type rows upserted, attachments staged under new IDs and removed if the transaction fails. Email normalization moved to `internal/emailaddr` (identity already imported tenancy).
- `GET /orgs/{org}/issues/{issue}/markdown`: title, details, description and comments as CommonMark via `richtext.Markdown` (escaped text, safe links only, attachments named, mentions as @label).
- Web: Settings › Data offers "Download archive" and "Download data only"; Settings › Backups and import (instance administrators) imports an archive and shows the report; "Download as Markdown" on the issue panel. No CLI importer (docs/14 updated).
- `go test ./internal/richtext` → ok (Markdown rendering, unsafe link and image URLs dropped). `TestOrganizationArchiveRoundTrip`, `TestOrganizationExport` (real PostgreSQL, local attachment store) → PASS: archive export (member 403); member import 403; import creates an organization with new IDs whose issue, both comments (one by a person who left), attachment bytes, and paused recurrence rule match the source while the source is unchanged; the same archive imports again; a taken slug 409; tampered file, extra `../evil` entry, missing file, missing footer, other schema version, a project pointing at another organization's team, and a non-ZIP are all 422 and leave no organization; Markdown of an imported issue includes description and comments.
- Contract fixture `saved-view.json` gained `display` (required since V2-7); `make test-contract` → ok.
- Found by the browser journey and fixed: an organization with a custom workflow bound to a project failed to import (FK 23503) because `project_type_configs` was exported before `workflows`; the export now lists workflows and their versions first, and `TestOrganizationArchiveRoundTrip` binds a custom workflow.
- Web board fix: after a move, the card is removed from its old column's cache at once. Columns refetch separately, so a keyboard move right after a drag could act on the stale copy (`issues.spec.ts` failed once this way; same cause as the `admin.spec.ts` flake noted under V2-2).
- Visual baselines refreshed for the new board "Duplicate" button (V2-7) and the issue panel's "Download as Markdown" button; reviewed: no other change.
- `make test-e2e` → 22 passed on the refreshed baselines without updating, including the V2-7 list journey and "export an archive, import it as a new organization, and download an issue as Markdown (A08)". `make scan` → exit 0 (govulncheck and pnpm audit: no known vulnerabilities).

### V2-9 — independent security review of v0.2 (2026-12-03, Claude Code)

- A separate reviewer agent read the v0.2 diff (`0879197..` plus working tree) against docs/03 and ADRs 0034–0038. Result: 0 critical, 0 high, 1 medium, 4 low. No finding crossed organizations. All five are fixed with regression tests:
  - Medium: the issue Markdown export rendered stored documents without the read-time reference redaction, so a reader could see the key of an issue in a project they cannot read (and mention labels of people who left). It now uses `readDocument` like every other read. `TestImportLimitsAndMarkdownRedaction` checks that a reader who cannot see `SEC-1` does not get it.
  - Low/medium: import checked for an instance administrator only inside the transaction, after reading and decompressing the upload, and `export.ndjson` had no total size bound. The handler now refuses non-administrators before reading, and the decompressed export is bounded by `SCHOTY_IMPORT_MAX_BYTES` (header size checked first, reads counted). Tested: member 403, wrong content type 415, oversized upload 413, a 20,000-line export compressed below the limit refused with 422.
  - Low (functional): the import route was still under the 1 MiB JSON body limit, so real archives failed with a 500. It is now exempt (with its own limit and an `application/zip` requirement). The round trip now imports a 1.2 MB archive with a second, incompressible attachment.
  - Low: a crafted archive could name any existing account in membership or grant rows, and created accounts stored the un-normalized email. Rows may now only name accounts the archive lists; created accounts store the normalized address. Tested with an archive that swaps a member for an account in another organization (422).
  - Low: two identical bulk requests sent at the same moment could both apply. Bulk edits now hold a transaction-scoped advisory lock on organization, actor and key for the whole run. `TestBulkEdit` sends two at once and checks the issue version moved once.
- Clean areas the reviewer recorded: import table and column identifiers (allowlist and catalog, sanitized), cross-organization references (RLS `WITH CHECK` and composite FKs), ZIP entry names never used as paths, attachment size/SHA-256/quota and rollback cleanup, paused recurrence on import, export authorization and audit, template and recurrence authorization, bulk per-item checks, notification write/read/real-time scoping, email TLS/headers/content/recheck, dashboard and view filters, Markdown escaping and URL filtering, no raw HTML in new web code.

### V2-9 — v0.2 release checks (2026-12-03, Claude Code)

- `make verify` on `23d5249` → exit 0 (integration 201 test/subtest results passed, 0 failed, 0 skipped; browser E2E 22 passed). `make test-ios-product` on `46df8a9` → exit 0 (40 passed, 4 skipped). `SCHOTY_UPGRADE_FROM=0c2f453 make test-upgrade` → PASS (schema 18 → 23). `make compose-smoke`, `make test-restore`, `make test-upgrade` (22 → 23), `make scan` → exit 0.
- Found by the full iOS run and fixed (`23d5249`, `46df8a9`): on the narrow outer display the bulk bar covered the last rows of the list so they could not be selected. Bulk actions now live in the system bottom toolbar, which lets the list scroll rows clear of it; the UI test waits for each selection.
- `SCHOTY_UPGRADE_FROM=v0.1.0 make test-upgrade` → exit 2: the tag is the pre-rename Atlas build (reads `ATLAS_*`), and the rename after it edited applied migrations (role and setting names). Installs from `main` are unaffected. Recorded as an open issue for the operator in the release report.
- Release report: `docs/evidence/v0.2/release-report.md`. ADR changes in v0.2: 0034–0038. Not pushed; no tag created.

## v0.3

Plan: `docs/15-v0.3.md` (tasks V3-1…V3-7, gates B01–B09).

### V3-1 — Git provider layer, GitLab, private hosts (2026-12-03, Claude Code)

- ADR 0039. Package `internal/git` (shared types, `Provider` interface, SSRF-guarded client, CA bundle loading); `internal/git/github` now implements the interface; new `internal/git/gitlab` (API v4, token auth, MRs, commits, job statuses, branch creation, `X-Gitlab-Token` webhooks deduplicated by `Idempotency-Key`/`X-Gitlab-Event-UUID`). Migration `00024_gitlab.sql` (`git_connections.provider`, App connections GitHub-only). `SCHOTY_GIT_CA_FILE` (validated, shown by `config check`). Refused private host and untrusted certificate are 422 `git_host_not_allowed` / `git_tls_untrusted`.
- Web: Settings › Git chooses GitHub or GitLab; GitLab subgroup paths accepted; webhook instructions per provider.
- `go test ./internal/git/... ./internal/config` → ok (GitLab client against a TLS fake: credential, project path validation, MR draft state and keys, ETag 304, latest status per job name with manual jobs left out, branch create and exists, 429 `Retry-After`; webhook token, dedup key, MR/job/push normalization, GitLab time format; private host refused without allowlist, private CA refused without bundle, accepted with both).
- `TestGitLabIntegration`, `TestGitHubIntegration`, `TestGitWebhookRateLimit` (real PostgreSQL) → PASS: GitLab App connection 422, bad token 422, connection over TLS from a private CA on an allowlisted loopback host, `group/app` resolved to id 42, MR hook links ENG-1, wrong token 401, replayed event id ignored, merged state applied, job hook sets CI failure, unsupported hook 202, explicit MR link with CI, polling links a commit by key.
- Blocked: no live GitLab instance or token was available, so B01 has no live evidence (`make test-gitlab-live` not implemented).

### V3-2 — individual CI checks (2026-12-03, Claude Code)

- ADR 0040. Migration `00025_git_checks.sql`. Checks from GitHub statuses and check runs and GitLab job statuses via webhooks, polling, refresh, and explicit links; combined status recomputed from stored checks; `GitLink.checks`, `ciUpdatedAt`, `ciStale`.
- Web: each link lists its checks (collapsible) and marks stale CI. iOS: a disclosure group of checks per link and a stale label; the section is titled "Git".
- `TestGitHubIntegration` (real PostgreSQL) → PASS with new assertions: another context's success keeps a failure; the failing context's later success makes CI green; an older failure for the same context does not undo it; check URL and name returned; 52 contexts bounded to 50; CI older than two poll intervals on an open PR is stale. `TestGitLabIntegration` → PASS (job hook sets a failing check).
- Web and iOS check lists have no browser or simulator test yet: they need a Git host reachable from the disposable server (added with V3-3).

### V3-3 — branch creation (2026-12-03, Claude Code)

- ADR 0041. Migration `00026_git_branches.sql`. `internal/git` branch template validation and name rendering; GitHub refs and GitLab branches APIs; `GET/POST /orgs/{org}/issues/{issue}/git-branches`. Web: "Create branch" with an editable preview on the issue's Git section; Settings › Git "Allow branches…" sets the template. iOS: "Create branch" menu per mapped repository with an editable name.
- Test harness: `cmd/fakegit` (test-only fake GitHub with its own CA) and `deploy/compose.fakegit.yaml`, used by `deploy/test-client-auth.sh` for both browser and iOS runs.
- `go test ./internal/git` → ok (rendering: unicode and punctuation, `{type}/` prefixes, empty placeholders, 100-byte limit; template and ref-name rules). `TestGitBranchCreation`, `TestGitLabIntegration` (real PostgreSQL) → PASS: defaults off, suggestion, disabled 409, bad templates 422, viewer 403, unmapped project 422, invalid name 422, missing base 404, created from the default branch's head with URL and link, existing 409, readers see it, refresh leaves it, audit; GitLab branch created and existing 409.
- `make test-e2e` → 23 passed, including "connect a private Git host, see checks, and create a branch (B02, B03, B05)": connection over the Compose network to `https://fakegit:8443` trusted only through the CA bundle, PR linked, CI failure combined from two statuses, check list with links, templated branch created on the host.
- iOS app builds (`xcodebuild … build` exit 0); the iOS simulator test for checks and branches is added with V3-4.

### V3-4 — milestones and releases (2026-12-03, Claude Code)

- ADR 0042. Migration `00027_milestones.sql` (`milestones`, `issues.milestone_id` with a composite foreign key to the issue's project). Endpoints `/orgs/{org}/projects/{project}/milestones` (list/create), `/{milestone}` (get/PUT/delete with `If-Match`), `/release`, `/release-notes`. `milestoneId` on issue create, update (`NullableMilestoneUpdate`), and bulk edit; filter kind `milestone`; moving an issue clears it; milestones exported and imported. Comment creation now shares `addComment` (used by automation in V3-5).
- Web: Settings › Projects › Milestones (progress bar, create/edit, release with name, reopen, delete, release notes dialog with Markdown download); milestone field on the issue; milestone filter on the project list; "Set milestone" in the bulk bar. iOS: milestone picker on the issue detail; checks listed under each Git link; "Create branch".
- `TestMilestones` (real PostgreSQL) → PASS: member 403 on create, blank name and reversed dates 422, duplicate name 409, viewer reads, unreadable project and other organization 404, a milestone of another project 422 on create and as a filter, create/PATCH/bulk set, filter total, saved view with the filter, progress after finishing an issue, release needs `If-Match` (428) and administration (403), release notes escape titles and list the open issue as not included, closed milestone refuses new issues, reopen clears the release, stale PUT 412, delete clears issues with a new version, move clears the milestone. `TestOrganizationArchiveRoundTrip` → PASS with a milestone (new id, issue still in it). Full `go test -tags integration ./...` → ok before the comment refactor; comment, notification, milestone, and bulk tests → ok after it.
- `make test-e2e` → 24 passed, including "plan a milestone, assign an issue, release it and read the notes (B04)" and the V3-3 Git journey.
- iOS `IOS_TEST_ARGS=-only-testing:SchotyUITests/V03UITests make test-ios-product` → V03UITests 2/2 passed on the iPhone Duo simulator against a disposable server and the fake Git host: `testSetMilestone` (B04), `testGitChecksAndBranch` (checks listed under the linked PR with CI failed, branch created from the issue; B03, B05). The script's later editor round-trip check fails in a filtered run by design. Found and fixed on the way: a disclosure group hid check rows from accessibility, and a sheet attached inside a Form section did not present; checks are now listed inline and branch creation is a pushed view.

### V3-5 — automation engine (2026-12-03, Claude Code)

- ADR 0043. Package `internal/automation` (definition schema v1, validation, condition evaluation, graph walk, references). Migration `00028_automation.sql` (rules, immutable versions, runs unique per rule and trigger key, steps; `due_automation_rules` returns ids only; notification kind `automation` with a message). Service: rule CRUD, publish (references checked in the project), enable/disable (taking over as the caller), versions, secret rotation, dry run, export/import, runs with retry and cancel; executor as a River job (`schoty_automation_run`, 5 attempts) with each local step committed with its effect; delays as scheduled jobs; one-minute schedule tick; inbound webhook `POST /api/v1/orgs/{org}/automations/{rule}/webhook` (HMAC, delivery dedup, 64 KiB); outbound signed webhooks through the Git hosts' SSRF-guarded client. Triggers matched in the cause's transaction: issue created/updated/transitioned (`recordEvent`), assigned (assignee diff), Git pull request state (`RETURNING old.state, new.state`), combined CI changes. Comment creation shares `addComment`.
- `go test ./internal/automation` → ok (validation of cycles, unconnected steps, labels on edges, duplicate edges, missing nodes, bad values, unknown actions, webhook URLs, schedule rules without issues, limits, schema version; evaluation; ready-set walk; references).
- `TestAutomation` (real PostgreSQL) → PASS: members and other organizations cannot see rules; incomplete drafts list problems, cannot be published or enabled; publish and enable as a project manager; issue creation starts one run per issue in the project only; condition branches; label and comment applied once (re-execution changes nothing), comment authored and audited as the owner; dry run reports the false branch and writes nothing; export → import into another project keeps the definition and reports the missing label; invalid import 422; a self-triggering rule runs 9 times (depth 0–8) and counts one skip; delay waits and then notifies the creator with the message; three concurrent schedule ticks start one run, which creates an issue; inbound webhook with bad signature 401, replayed delivery starts no second run, outbound webhook signed and minimal (no title); an issue key of another project is not resolved and the run fails, retry then cancel, second cancel 409; outbound webhook to a private address refused by the SSRF policy fails the run; the owner losing the project grant disables the rule (`owner_lost_access`). `TestGitHubIntegration` → PASS with a `git.ci` failure rule started once by the failing status webhook.
- Full `go test -tags integration ./...` → all packages ok.

### V3-6 — automation editor (2026-12-03, Claude Code)

- Web: Settings › Projects › Automations lists rules (state, version, skipped triggers) and opens an editor: React Flow canvas (`@xyflow/react` 13.0.3, pinned) with trigger, condition (true/false handles), action and delay nodes, draggable layout saved with the draft, and problems shown on nodes; a side panel edits the selected step (trigger options and schedules, condition tests with all/any or JSON, every action type, delays) and its outgoing connections, so a rule can be built without a pointer. Save draft, publish, enable/disable, export/import JSON, new webhook secret, dry run by issue key, runs table (refreshes every 5 s) with retry and cancel.
- `make test-e2e` → 25 passed, including "build, publish and dry run an automation, see it run, and export it (B06, B07, B08)": rule built only through the side panel, published and enabled, axe WCAG 2.2 AA clean on the editor, a real urgent issue gets the comment from the server's River worker, dry run shows the false branch for another issue, run listed as succeeded, export downloads `schoty-automation/1` with two nodes, import adds a second rule.
- `make lint`, `make test-unit`, `make test-contract`, `make scan` → exit 0.

### V3-7 — independent security review of v0.3 (2026-12-03, Claude Code)

- A separate reviewer agent read the v0.3 diff (`852bc16..`) against docs/03 and ADRs 0039–0043. Result: 0 critical, 0 high, 2 medium, 2 low; none crosses organizations. All fixed:
  - Medium: inbound webhook signatures covered only the body, so a captured delivery (or any outbound delivery, signed with the same secret) could be replayed with new delivery ids, and a rule could post to its own inbound URL at depth 0, using up the organization's hourly run limit. Signatures now cover `direction.timestamp.delivery.body` with a 5-minute window, and outbound webhooks to the instance's own host are refused. `TestAutomation` checks a stale timestamp (401) and an outbound delivery replayed inbound (401).
  - Medium: an owner removed from the organization made runs fail as transient errors instead of disabling the rule. Now `owner_lost_access`; `TestAutomation` removes the owner from the organization and checks the rule is disabled.
  - Low: run listings showed the key of an issue that moved to a project the viewer cannot read. The key is shown only while the issue is in the rule's project.
  - Low: outbound automation webhooks used the Git private-host allowlist, which only organization admins could direct before. They now use a client that refuses every non-public address; `TestAutomation` refuses a loopback receiver even when the Git client allows it.
- Clean areas recorded by the reviewer: RLS and grants on all new tables, the `SECURITY DEFINER` scheduler function, rule visibility, per-step owner recheck, notification access checks, trigger scoping and dedup, constant-time comparisons, webhook body limits and issue-key scope, outbound payload minimality, secret sealing, dry run without side effects, import validation, Git dial-time address checks and redirects, GitLab token compare, branch name validation and authorization, milestone authorization and escaping, export exclusions, and `cmd/fakegit` absent from the product image.

### V3-7 — v0.3 release checks (2026-12-03, Claude Code)

- On `release/0.3.0`: `make verify` → exit 0 (integration 212 passed, 0 failed, 0 skipped; browser E2E 25 passed). `make test-ios-product` → exit 0 (42 passed, 4 skipped). `SCHOTY_UPGRADE_FROM=852bc16 make test-upgrade` → PASS (schema 23 → 28). `make compose-smoke`, `make test-restore`, `make scan` → exit 0.
- Found by `make verify` and fixed (`e3fadad`): the milestone browser journey could click Save after the panel reloaded the issue, so nothing was saved; it now waits for the edit to register and checks the saved issue through the API.
- Release report: `docs/evidence/v0.3/release-report.md`. ADRs in v0.3: 0039–0043. Not pushed; no tag created.

## v0.4

Plan: `docs/16-v0.4.md` (tasks V4-1…V4-8, gates C01–C09). Scope from docs/10 "Later releases"; design from docs/08.

### V4-1 — service identities and API tokens (2026-12-03, Claude Code)

- ADR 0044. Migration `00029_service_identities.sql`: `users.kind` (`person`/`service`), `service_identities` (organization, description, creator, `disabled_at`, version; name is the user's display name, id is the user id), `api_tokens` (organization, owner membership with cascade, name, display prefix, SHA-256 hash, scopes ⊆ `issues:read`/`issues:write`/`agent`/`mcp`, expiry ≤ 1 year, `last_used_at`, `revoked_at`, creator), RLS on both, `SECURITY DEFINER api_token_principal(hash)` returning only id, organization, user, scopes and last use; `automation_rules.run_as` and disabled reason `run_as_lost_access`.
- Endpoints: `/orgs/{org}/service-identities` (list/create), `/{serviceIdentity}` (PATCH with `If-Match`: name, description, `active`), `/{serviceIdentity}/tokens` (list/create), `/tokens/{token}` (revoke); `/orgs/{org}/me/api-tokens` (list/create), `/{token}` (revoke). Token creation needs recent authentication and is audited; secrets (`schoty_pat_…`) returned once. `OrgMember.kind`; `AutomationRule.runAs` and `AutomationRuleInput.runAs`.
- Service users cannot sign in: login, password reset (issue and redeem), OIDC linking, passkey registration and login, and every browser session refuse non-person users; their membership role cannot be changed and they cannot be removed (disable instead). Disabling a service identity deactivates the user and revokes its tokens.
- Bearer `schoty_pat_` tokens are admitted only by `admitToken` on the generated API (after routing, before parameter parsing), from the deny-by-default table `tokenOperations`: unlisted 403 `token_not_allowed`, other organization 404, missing scope 403 `insufficient_scope`. The event stream and webhooks never see token principals. Automation executor acts as `runAs` when set and rechecks it is active and can edit issues in the project, else disables the rule.
- Web: Settings › Service identities (create, disable/enable, tokens with scope checkboxes, expiry, secret shown once with copy); Account › API tokens (per organization); Members marks service identities and locks their role. The automation editor keeps `runAs` on save (choosing it in the UI is V4-6).
- Tests: `TestTokenOperationsDenyByDefault` (unit: every entry is a generated route inside `/orgs/{org}` with a known scope; no entry under account, admin, auth, invites, members, teams, grants, Git, automations, export/import, usage, service identities, `/orgs/{org}/me/`, events). `TestServiceIdentitiesAndTokens` (real PostgreSQL) → PASS: member 403 on list/create/tokens/disable, other organization 404, service user listed as member with kind service, role change and removal 403, login 401, password reset 404, invitation to its address 409; token creation without recent auth 403 `recent_auth_required`, expiry over a year and unknown scope 422, audit `api_token.created`, stored only as SHA-256; the token creates an issue and comment as the service identity, records last use, other organization 404, account/session/org list/members/service identities/own tokens/export/admin/delete issue 403, event stream 401; read-only token 403 on create; personal token works, member cannot revoke another's token (404); expired token 401, revoked token 401 (audited); disabling revokes all tokens (401), new token 409, audited. `TestAutomationRunAs` → PASS: runAs without project access and a person as runAs 422; with a contributor grant the rule's comment is authored by the service identity; after the grant is revoked the next run disables the rule with `run_as_lost_access`. `TestOrganizationInviteMigrationPreservesPendingInstanceInvites` now writes its schema-4 rows with SQL (current queries need `users.kind`).
- Commands: `make generate` → 0; `make check-generated` (after staging) → 0; `make lint` → 0; `make test-unit` → 0; `make test-contract` → 0; `pnpm --filter @schoty/web build` → 0; `make test-integration` → 0 (215 passed, 0 failed, 0 skipped; first run failed only the migration test above, fixed); `make test-e2e` → 0 (27 passed, including the two V4-1 journeys with axe WCAG 2.2 AA on the new pages). Not run: `make test-ios`/`test-ios-product` (generated Swift changed; the app does not use the changed types).
