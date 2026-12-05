# v0.9 full-product security review

Task V9-4 of docs/22-v0.9.md. Date 2026-12-05, on `develop` at `7986003` (v0.8.0 plus the v0.9 plan and tooling). Five independent reviewer subagents, one per area, none of them an implementer of the reviewed code and none given earlier review conclusions: authorization and tenancy (AZ), identity and credentials (ID), files, backups and operations (FS), outbound requests, integrations, plugins and agents (OB), web, iOS and supply chain (CL). Read-only: code reading, `go build`/`go vet`/`go test -short` on unit packages, a rebuild of the iOS editor bundle into a scratch directory; no integration database or containers. Severity is impact × exploitability for a self-hosted multi-tenant install. The V9-1 reference write path was reviewed separately in its task review (STATUS V9-1).

**Result: 0 critical, 0 high, 4 medium, 14 low, 15 info.** Dispositions: every critical/high fixed (none); mediums and lows fixed in V9-5 or accepted in ADR 0065 for operator review. The "State" column is updated as fixes land.

## Findings

| ID | Severity | Finding | Where | State |
|---|---|---|---|---|
| ID-1 | medium | The organization two-factor policy counts enrollment, not how the session signed in: a member with a passkey and no TOTP gets a compliant session from the password alone (also through OIDC and the native code exchange); an instance admin's password reset therefore bypasses the passkey | `internal/identity/service.go` Login, migration 00045 `two_factor_compliant`, `identity/oidc.go`, `identity/invites.go` comment | Fixed (V9-5a, cb83687; ADR 0066) |
| ID-2 | medium | Setup, invitation redemption and password reset hash the submitted password (Argon2id 19 MiB) before checking the token and without a rate limit: unauthenticated memory/CPU exhaustion | `identity/service.go` Setup, `identity/invites.go` RedeemInvite, ResetPassword | Fixed (V9-5a, cb83687; ADR 0066) |
| FS-1 | medium | The `serve` process keeps an owner-role (in Compose a PostgreSQL superuser) pool for scheduled backups; code execution in the app would get a superuser connection. INSTALL says the app "cannot bypass row-level security", which overstates it | `cmd/server/main.go` backupAdmin, `cmd/server/backup.go`, `compose.yaml`, INSTALL | Accept (ADR 0065, operator review); INSTALL corrected |
| FS-2 | medium | A restored copy keeps automation rules enabled and queued email, push and automation jobs, so a drill or staging clone can send webhooks, emails and pushes; INSTALL and docs/09 say it does not call out | `internal/backup/restore.go` | Fixed (V9-5b) |
| ID-3 | low (unconfirmed, IdP-dependent) | OIDC account linking starts from a cross-site-triggerable GET | `httpserver/oidc.go`, `identity/oidc.go` | Accept (ADR 0065) |
| ID-4 | low | Login lockouts checked before and counted after the hash: parallel guesses exceed the limits | `identity/service.go` | Fixed (V9-5a, cb83687; ADR 0066) |
| ID-5 | low | Re-authentication allows 5 attempts a minute with no long-window cap | `identity/totp.go` Reauthenticate | Fixed (V9-5a, cb83687; ADR 0066) |
| ID-6 | low | Password reset keeps passkeys an attacker may have registered | `identity/invites.go` ResetPassword | Accept (ADR 0065) |
| FS-3 | low | Attachment reservations and uploads have no rate or count limit; pending reservations can fill the quota | `tenancy/attachments.go`, `httpserver/server.go` | Fixed (V9-5b) |
| FS-4 | low | `schoty admin backup verify` checks checksums but not the manifest MAC | `cmd/server/backup.go`, `backup/restore.go` Verify | Fixed (V9-5b) |
| FS-5 | low | Organization import accepts non-canonical UUID spellings (kept unmapped) and non-ready attachment rows that count toward quota forever | `tenancy/import.go` | Fixed (V9-5b) |
| OB-1 | low | An approval decision checks the project before locking the run; a concurrent issue move lets a contributor of the old project decide | `tenancy/agent_runs.go` DecideApproval | Fixed (V9-5b) |
| OB-2 | low | The non-public address check misses `0.0.0.0/8`, `240.0.0.0/4`, `::/96`, `fec0::/10`, `192.88.99.0/24`, `100::/64`, `2001:db8::/32` | `internal/git/git.go` | Fixed (V9-5b) |
| AZ-1 | low | Public boards stay live after the publisher is refused by the two-factor policy | `tenancy/publications.go` livePublication | Fixed (V9-5a, cb83687; ADR 0066) |
| CL-1 | low | No `Strict-Transport-Security` when the base URL is https | `httpserver/server.go`, `httpserver/auth.go` | Fixed (V9-5b) |
| CL-2 | low | iOS attachment preview files can outlive the session in `tmp` | `apps/ios/Sources/Issues/AttachmentsSection.swift` | Fixed (V9-5c, eafe6f3) |
| CL-3 | low | CI does not check that the committed iOS editor bundle matches its source (the local `make verify` does) | `.github/workflows/ci.yml` | Fixed (V9-5c, eafe6f3) |
| CL-4 | low | pnpm installed without an integrity hash in the image build | `deploy/Dockerfile`, `package.json` | Fixed (V9-5c, eafe6f3) |
| AZ-2 | info | `GRANT EXECUTE ON ALL FUNCTIONS` for River also grants every future function | `internal/db/db.go` grantRiver | Fixed (V9-5b) |
| AZ-3 | info | A person just refused by the two-factor policy can join presence for up to one heartbeat | `realtime/conn.go` | Fixed (V9-5a, cb83687; ADR 0066) |
| ID-7 | info | Rate limiter scans its map under the lock beyond 50k keys; IPv6 not grouped | `ratelimit/ratelimit.go` | Accept (ADR 0065) |
| ID-8 | info | An instance admin's password reset can take over an account without TOTP (audited, by design) | `identity/invites.go` | Documented (INSTALL, ADR 0066) |
| FS-6 | info | Compose publishes the app on all interfaces, no `cap_drop`/`no-new-privileges`, backups unencrypted by default | `compose.yaml` | Accept (ADR 0065); INSTALL notes |
| FS-7 | info | Markdown export lacks `nosniff` | `httpserver/import.go` | Fixed (V9-5b) |
| OB-3 | info | GitHub delivery IDs are unsigned; a captured delivery replays with a new ID (fresher checks limit the effect) | `git/github/webhook.go` | Accept (ADR 0065) |
| OB-4 | info | Private-host allowlists are instance-wide, usable by every organization | config | Document (INSTALL) |
| OB-5 | info | A stored AI key is bound to the provider origin, not the full base URL | `tenancy/ai.go` | Accept (ADR 0065) |
| OB-6 | info | SMTP and S3 clients do not use `SCHOTY_GIT_CA_FILE`; the S3 client honours proxy variables | `mail/mail.go`, `backup/store.go` | Accept (ADR 0065) |
| OB-7 | info | A harness running as the adapter's user can read its token files | `apps/agent` | Already accepted (ADR 0048, INSTALL) |
| OB-8 | info | Plugin endpoints may name the instance itself (no credentials sent) | `internal/plugin` | Accept (ADR 0065) |
| CL-5 | info | The `schoty://` callback scheme can be claimed by another app | `apps/web/src/Auth.tsx`, iOS NativeSignIn | Already accepted (ADR 0008) |
| CL-6 | info | CI checkouts keep the read-only token in `.git/config` | `.github/workflows/ci.yml`, `release-gate.yml` | Fixed (V9-5c, eafe6f3) |
| CL-7 | info | Release images are not signed (SBOM, provenance and checksums only) | `deploy/image-oci.sh` | Fixed in v1.0.1: signed with cosign keyless and published to `ghcr.io/masonbesmer/schoty` with signed SBOM and provenance attestations (`.github/workflows/publish-image.yml`, ADR 0070) |

Counts: medium ID-1, ID-2, FS-1, FS-2; low ID-3…ID-6, FS-3…FS-5, OB-1, OB-2, AZ-1, CL-1…CL-4 (14); info the rest (15).

## Reviewed and clean (summary)
- **Authorization and tenancy:** FORCE row-level security on every tenant table with composite keys; deny-by-default token scopes bound to the path's organization; guest, plugin and archived-project rules; issues, aliases, relations, references, workflow transitions on every path, search, counts, cursors, saved-view filters, dashboards, calendar; event stream per-event checks and revocation; MCP; exports and imports; attachments, comments, watchers, notifications; public boards rechecked per request; templates, recurrences, automation run-as, agents, approvals, plugins, AI, budgets; membership and last-owner protection.
- **Identity:** Argon2id with dummy hash; 256-bit single-use hashed tokens; TOTP replay and limits; passkeys (RP ID, origin, UV, ceremony binding); OIDC (state, nonce, PKCE, issuer/subject mapping, no email linking); native PKCE with refresh rotation; `__Host-` cookies, idle and absolute expiry; exact Origin on cookie mutations and WebSocket; trusted-proxy client IP; constant-time metrics token; secrets only from files.
- **Files and operations:** `os.Root` attachment store, sniffed types, inline allowlist, sandbox CSP, bounded reads, quota under lock; background images; import archive hardening; CSV caps and formula guard; backup snapshot, MAC, atomic publish, retention bounds; S3 https only; restore preconditions and single transaction; upgrade check read-only; `migrate-atlas` guards; definer functions pin `search_path`; distroless non-root image; `init-secrets.sh`.
- **Outbound:** connect-time address checks (rebinding), redirect rules, TLS never disabled; Git and automation webhook signatures and dedup; plugin manifest, scopes, signing, revocation; AI key sealing, field disclosure, prompt delimiting, budgets; agent leases, fencing, immutable approvals; adapter hardening; push and email minimisation with rechecks at send.
- **Clients and CI:** no raw HTML sinks; https-only external links; CSP without inline script, `frame-ancestors 'none'`; safe `next` handling; editor link and image rules; iOS editor web view locked to the bundle with a strict bridge decoder; Keychain `WhenUnlockedThisDeviceOnly` per server and user; ephemeral network sessions; App Group holds only the widget snapshot; App Intents need an unlocked device; push payloads hold IDs only; actions pinned by SHA with read-only permissions; base images by digest; frozen lockfiles.
