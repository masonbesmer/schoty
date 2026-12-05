# Schoty v1.0.0 — release report

Date: 2026-12-05. Prepared by Claude Code (docs/23-v1.0.md, task V10-6). Built by a lead agent with one implementer subagent per task, a separate reviewer per task and, for FS-1, an independent code reviewer and a security reviewer per docs/13. v1.0 is the public release of docs/19: FS-1 fixed, name and license, community documents, versions, App Store readiness and the final acceptance rerun.

**Verdict: v1.0 released.** Operator sign-off recorded 2026-12-06 (J07, docs/evidence/v1.0/operator-signoff.md): groups 1, 2 and 3.1–3.2 signed; runbook step 1, private vulnerability reporting and the release-gate policy run; trademark search, domain, runbook steps 2–14, App Store steps and image signing/publishing waived post-1.0 ("1.0 ships as self-hosted source; App Store, published images and live hardware checks follow"). Release branch at sign-off: Release candidate 2 (`e3e36f7`) ran every release command once, in order; all 16 exited 0. J01–J06 pass. Every M, A–I gate passes on that commit, 14 of them on the automated part only with the live part waived post-1.0 by the operator (no fail). App Store status: **pending operator submission** (no approval claimed). The lead merges PR #9 into `main` and tags `v1.0.0` on the merge commit after this sign-off (ids in docs/STATUS.md).

## Scope delivered

| Task | Delivered | On `develop` |
|---|---|---|
| V10-0 Plan | docs/23-v1.0.md; docs/10 App Store status note; docs/19 FS-1 decision | `c643e7a` |
| V10-2/V10-3 Name, license, community documents | Name check (`docs/evidence/v1.0/name-check.md`), ADR 0067 (keep "Schoty") and ADR 0068 (keep Apache-2.0), both operator review; `NOTICE`; third-party inventory with `make licenses` and the `check-licenses` CI check; SECURITY.md, CONTRIBUTING.md, CODE_OF_CONDUCT.md, README links | `9fb7794` |
| V10-1 FS-1 | One-shot `migrate` service and `backup` worker (`schoty backup-worker`); `app` without owner settings or secret (`SCHOTY_BACKUP_RUNNER=worker`); migration 00052 `backup_worker`; ADR 0069; ADR 0065 FS-1 row fixed; `v0.9.0` in the upgrade matrix; review fixes V10S-1…10 | `1638bec` (fixes `4f0b305`, `b33e7b2`, `3652b28`, `2ff2dee`) |
| V10-5 App Store readiness (iOS) | iOS 1.0.0 (100), privacy manifests for app and widgets, `ITSAppUsesNonExemptEncryption`, `docs/APP-STORE.md`, PRIVACY.md, in-app privacy and support links | `938b976` |
| V10-4/V10-5 Versions and screenshots | 1.0.0 for the Compose build, `make build` and the web package; COMPATIBILITY and SUPPORT; 6.3" and 6.9" App Store screenshots; sqlc models regenerated for 00052 | `56bb90b` |
| V10-6 Final acceptance | RC1 fix: About section last on the account screen (`cc181a8`); ADR 0065 cites `2ff2dee` (`4b171dc`); gate matrix, operator sign-off list, this report | `e3e36f7`, release branch |

## Build identity

| Item | Value |
|---|---|
| Branch | `release/1.0.0` = `develop` at `e3e36f7`, plus the report commit |
| Commit tested | `e3e36f7` for every command below (release candidate 2) |
| Toolchain | Go 1.27.4, Node 26.14.0, pnpm 11.10.0, Xcode 27.2 (27B52), iPhone Duo simulator iOS 27.2, Docker 29.10.1, Compose v5.8.1 |
| Host | Apple M4, Docker Desktop 10 CPU / ~8 GB; LAN address 10.1.100.61 for M20 |
| Migration range | `00001` … `00052`; v1.0 adds 00052 (`backup_worker`: worker liveness `seen_at` and claimed `run_id`, owner-only writes) |
| ADRs | New: 0067 public name, 0068 license (both operator review), 0069 no owner role in `serve`. Changed: 0065 FS-1 row fixed |
| Configuration | New `SCHOTY_BACKUP_RUNNER` (`serve` default, `worker` in Compose); new command `schoty backup-worker`; Compose services `migrate` and `backup`. No new endpoint or field |
| Versions | Server and Compose image 1.0.0 (`/api/v1/health` reports `1.0.0`), `apps/web` 1.0.0, iOS `MARKETING_VERSION` 1.0.0, `CURRENT_PROJECT_VERSION` 100. `make image-oci` takes the version from `git describe` (on the untagged commit `0.9.0-27-ge3e36f7`; from tag `v1.0.0` it is `1.0.0`) |

## Test commands

Each command ran once, in this order, on `e3e36f7`, with nothing else using the machine (release candidate 2; RC1 below).

| Command | Exit | Time | Result |
|---|---|---|---|
| `make verify` | 0 | 469 s | check-generated; lint; unit (TS SDK 20; editor 34 passed, 3 skipped; plugin SDK 81; web 53); contract (Go ok, TS 20, Swift 21); `check-licenses`; integration and `make test-agent`: 423 Go tests passed (including subtests), 0 failed, 0 skipped; browser E2E 55 passed; `make test-ios` iPhone Duo iOS 27.2, 118 tests: 70 passed, 0 failed, 48 skipped without a product server; build |
| `SCHOTY_AUTH_PORT=18181 SCHOTY_FAKEGIT_PORT=18190 make test-ios-product` | 0 | 1,681 s | 118 tests: 113 passed, 0 failed, 5 skipped; web/iOS editor round trip 3/3 |
| `make test-plugin` | 0 | 17 s | install, signed webhook → comment, refusals, uninstall |
| `SCHOTY_UPGRADE_FROM=v0.9.0 make test-upgrade` | 0 | 43 s | v0.9.0 (tag object `5d36180`, commit `45fb5b3`) single-`app` layout → `migrate`/`app`/`backup`, schema 51 → 52; API-requested backup through the worker |
| `make test-upgrade-matrix` | 0 | 552 s | v0.1.0 Atlas 18 → 52, `3d15abf` 18 → 52, `852bc16` 23 → 52, v0.3.0 28, v0.4.0 34, v0.5.0 38, v0.6.0 42, v0.7.0 48, v0.8.0 50, v0.9.0 51 → 52: all PASS |
| `make test-rollback` | 0 | 43 s | failing test migration refused; pre-upgrade backup restored with v0.9.0 in 13 s; checksums verified |
| `make test-restore-cross-arch` | 0 | 56 s | arm64 backup restored on amd64 and back (app, backup and db per platform) |
| `make compose-smoke` | 0 | 27 s | fresh install; `migrate` exited 0; `app` holds no owner setting or secret; guarded setup; health `1.0.0`; requested backup run by the worker; restart |
| `make test-restore` | 0 | 32 s | backup, authenticated verify, restore refused beside a connected worker, clean-instance restore |
| `make scan` | 0 | 3 s | govulncheck: no vulnerabilities; pnpm audit: none known |
| `make image-oci` | 0 | 43 s | amd64 + arm64 OCI archive, SPDX SBOM per platform, provenance, `SHA256SUMS` |
| `SCHOTY_PERF_HOST=10.1.100.61 make test-perf` | 0 | 203 s | see Performance |
| `make test-mcp-client` | 0 | 20 s | SDK client, 12 tools, scopes |
| `make test-oidc` | 0 | 76 s | local Authentik over a test CA: sign-in, linking, refusals |
| `make test-ollama-live` | 0 | 29 s | real local Ollama model through the provider client |
| `sh .github/release-gate.sh release/1.0.0 masonbesmer/schoty masonbesmer/schoty e3e36f7… refs/heads/develop` | 0 | 0 s | "release/1.0.0 (e3e36f7…) is fully contained in develop" |

Supplementary on `e3e36f7` after the list (J04, J05): `xcodebuild archive -project Schoty.xcodeproj -scheme Schoty -configuration Release -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO` → 0 (98 s): archive 1.0.0 (100), `PrivacyInfo.xcprivacy` in the app and the widget extension, `ITSAppUsesNonExemptEncryption` false.

### Earlier release candidate
- **RC1** on `56bb90b`: `make verify` → 0 (522 s; 423 Go tests, E2E 55, `test-ios` 70 passed / 48 skipped); `make test-ios-product` → 2 (1,713 s; 112 passed, 1 failed, 5 skipped): `V07UITests.testTwoFactorRequiredState()` "two-factor state not shown". Cause: the V10-5 "About" section (privacy and support links, `d1b125c`) sat above Accounts and Workspace, so on the Duo outer display (466 × 678 pt) the two-factor notice in the Workspace section was below the fold and the lazy list never built it. Not a flake; the test had not run against a server since `d1b125c` (`make test-ios` skips it). Fixed by moving About to the end of the screen (`cc181a8`; targeted rerun 5/5). `make test-plugin` → 0; `SCHOTY_UPGRADE_FROM=v0.9.0 make test-upgrade` was already running when the candidate stopped: its log ends in PASS, but no exit code was recorded. The other 12 commands were not run.
- No command was retried within a release candidate; the failing candidate was fixed and the whole list re-run.

## Acceptance

Gate matrix: `docs/evidence/v1.0/gate-matrix.md` (every M, A–I and J gate with commands, exit codes and evidence).

| Gate | Result |
|---|---|
| M01–M12, M19 | pass |
| M13 GitHub | pass (automated) / waived post-1.0, operator 2026-12-06 (live: steps 13, 14; G5 waiver for GHES) |
| M14 Native project | pass (automated) / waived post-1.0, operator 2026-12-06 (iOS 26 runtime: step 8; G5 waiver) |
| M15 Duo | pass (simulator) / waived post-1.0, operator 2026-12-06 (Mirroring and resizing: step 9; G5 waiver) |
| M16 Backups | pass (automated) / waived post-1.0, operator 2026-12-06 (encrypted off-site DR: step 10) |
| M17 Hosting | pass (automated) / waived post-1.0, operator 2026-12-06 (Pi-class: step 7; G5 waiver) |
| M18 UX | pass (automated) / waived post-1.0, operator 2026-12-06 (screen readers: step 2; ADR 0024 waiver) |
| M20 Performance | pass on the recorded host over the LAN address / waived post-1.0, operator 2026-12-06 (second machine: step 11) |
| A01–A09, B02–B09, C01–C06, C08, C09, D01–D03, D06, E01, E02, E05, E06, F01–F06, H01–H05, H07, H08 | pass (F04: Linear preset still unverified, step 12) |
| B01, C07, D04, D05, E03, E04, H06 | pass (automated) / waived post-1.0, operator 2026-12-06 (live: steps 4, 3, 6, 6, 5, 5, 10) |
| I01–I06 | pass |
| J01 FS-1 fixed | pass |
| J02 Name and license | pass (ADR 0067, 0068 await operator review) |
| J03 Community documents | pass (private vulnerability reporting: operator) |
| J04 Versions | pass |
| J05 App Store readiness | pass (readiness); App Store status **pending operator submission**; iPhone Duo screenshots pending |
| J06 Final acceptance | pass: 86 gates, no fail; 14 live parts waived post-1.0 by the operator 2026-12-06 |
| J07 Operator sign-off | pass: signed, run or waived 2026-12-06 (`docs/evidence/v1.0/operator-signoff.md`) |

## Performance (M20, I03)

`SCHOTY_PERF_HOST=10.1.100.61 make test-perf`: trusted HTTPS on the LAN address (`https://10.1.100.61:18094`, one-day self-signed certificate passed to the client), app and database limited to 2 CPU and 1 GB, 10 projects, 10,000 issues, 10 concurrent users for 2 minutes, all clients on the server host reaching it through the LAN address.

| Operation | Count | Errors | p50 ms | p95 ms | p99 ms | Target (p95) |
|---|---|---|---|---|---|---|
| Event delivery | 1,875 | 0 | 79.6 | 292.2 | 418.9 | < 500 |
| Issue create | 779 | 0 | 5.9 | 118.0 | 196.3 | < 200 |
| Issue get | 1,597 | 0 | 2.5 | 9.8 | 46.5 | < 200 |
| Issue list | 1,027 | 0 | 3.3 | 10.3 | 46.5 | < 200 |
| Issue update | 1,099 | 0 | 4.9 | 108.7 | 224.3 | < 200 |
| Search | 795 | 0 | 66.7 | 164.0 | 371.8 | < 500 |

Peak memory 234.8 MiB (app 22.1, database 212.7) against the 1 GB small and 2 GB recommended targets; outbox drained in 43 s. Close to v0.9 (event p95 268.3 ms, peak 237.6 MiB). A client on a second machine is operator step 11.

## Security

The v0.9 full-product review (docs/evidence/v0.9/security-review.md) stands: 0 critical, 0 high. FS-1, the medium finding accepted in v0.9, is fixed (operator decision "Fix FS-1", ADR 0069). The FS-1 change had an independent code reviewer and a security reviewer, each with a re-review; every security finding is fixed:

| ID | Severity | Finding | Fix |
|---|---|---|---|
| V10S-1 | medium | ADR 0069 and INSTALL overclaimed row-level security (the app sets its own organization id) | Wording fixed: the gain is no superuser, archives or S3 credentials in `app` (`b33e7b2`) |
| V10S-2 | low | A fake `running` row with a future heartbeat blocks runs | Future heartbeat treated as stale (`b33e7b2`) |
| V10S-3 | low | A FIFO under the attachment root, with no run timeout, hangs the worker | Regular-file, non-blocking open; 6 h tick timeout (`b33e7b2`) |
| V10S-4 | low | Owner password never rotated after leaving v0.9 | Optional rotation documented in INSTALL (`b33e7b2`) |
| V10S-5 | info | `serve` with the owner role and `SCHOTY_BACKUP_RUNNER=worker` | Startup warning (`b33e7b2`) |
| V10S-6 | info | `backup` mounts `db_app_password` | Kept (restore resets the app role password), documented (`b33e7b2`) |
| V10S-7 | info | `upgrade check` in `migrate` lacked backup settings | Moved to the `backup` service (`b33e7b2`) |
| V10S-8 | low | The app refreshes the heartbeat of a fake `running` row | Worker records its claimed `run_id` (owner-only) and interrupts any other running row (`3652b28`) |
| V10S-9 | low | Any role can hold the backup advisory lock | Try-lock with a 10-minute deadline (`3652b28`) |
| V10S-10 | low | An app-held table or row lock stalls the worker | `lock_timeout` 30 s on the worker pool, bounded finish (`2ff2dee`) |

Independent code review: all fixed (S3 settings validated in every process; worker liveness `seen_at` and the admin page's unavailable state; restore refused beside a connected worker; script assertions that could never fail replaced; worker liveness by the database clock; `backup_worker` not archived; incomplete S3 settings refused), except two suggestions answered in ADR 0069 with reasons: `build:` only on `app` (C2, Compose would then try to pull the image) and a backup healthcheck (C3, liveness via `seen_at`).

Accepted rows of ADR 0065 other than FS-1 (ID-3, ID-6, ID-7, ID-8, FS-6, OB-3, OB-4, OB-5, OB-6, OB-8), the ADR 0066 lost-passkey recovery gap and CL-7 image signing await the operator (sign-off items 1, 2, 7).

## App Store

Status: **pending operator submission**. Ready without an Apple account: privacy manifests (app and widgets), export-compliance key, bundle-ID scheme, privacy answers, support and privacy URLs, review-account instructions (`docs/APP-STORE.md`), 6.3" and 6.9" screenshots (`docs/evidence/v1.0/app-store/`), unsigned Release archive (exit 0 on `e3e36f7`). Operator: Developer account, App IDs, App Group, APNs key, signed archive, App Store Connect record, review server and account, iPhone Duo screenshots, submission (sign-off items 6.1–6.7). No approval is claimed (docs/10).

## Operator sign-off (J07)

`docs/evidence/v1.0/operator-signoff.md`, decided by the operator 2026-12-06: signed 1.1–1.10, 2.1, 3.1, 3.2; run 4.1, 5.1, 5.2 (release-gate run 47567295844 passed on PR #9; private vulnerability reporting enabled); waived post-1.0 3.3, 3.4, 4.2–4.14, 6.1–6.7, 7.1. The list as prepared: ADR 0065 rows ID-3, ID-6, ID-7, ID-8, FS-6, OB-3, OB-4, OB-5, OB-6, OB-8; ADR 0066 recovery gap; ADR 0067 name and ADR 0068 license; USPTO/EUIPO trademark search (classes 9, 42); domain purchase (optional); runbook steps 1–14 (`docs/evidence/v0.9/operator-steps.md`) run or waived in writing; GitHub private vulnerability reporting; release-gate Actions policy (step 1); App Store steps; image signing and publishing (CL-7); then the v1.0.0 merge into `main` and signed tag.

## Remaining defects and notes

- **App Store screenshots:** the inbox screenshot shows relative times that age with the seed; the board screenshot shows one and a half columns on a phone; the issue screenshot is scrolled below the title. iPhone Duo outer and inner screenshots pending (operator, sign-off 6.6).
- **Release-gate workflow** still ends in `startup_failure` until the operator allows `pull_request_target` (step 1); `sh .github/release-gate.sh` ran locally on the release commit.
- **`make image-oci` version** comes from `git describe`, so it reports `1.0.0` only when built from the `v1.0.0` tag.
- **ADR 0066 recovery gap** unchanged (operator deletes `passkey_credentials` rows); sign-off item 2.
- Carried from v0.9: the I01 web journey was not added (server tests cover it); the widened iOS audit exclusion for scroll-edge screens; live GitHub last run in G5 (step 14); in-process rate limits per replica; App Intents act on the last-opened account; the Linear preset is unverified (step 12). Fixed since v0.9: Compose builds report `version: dev`.

## Next steps

1. Operator: work through `docs/evidence/v1.0/operator-signoff.md` and record each item as signed, overruled, run or waived.
2. Any overruled item becomes a fix on `develop`, followed by a new release candidate of the whole list.
3. Lead, after every item is settled: push `release/1.0.0`, open the pull request into `main` with CI green, merge, and create the signed `v1.0.0` tag; publishing images and the App Store submission only under the operator's authorization.
