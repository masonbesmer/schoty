# Schoty v0.9.0 — release report

Date: 2026-12-05. Prepared by Claude Code (docs/22-v0.9.md, task V9-6). Built by a lead agent with one implementer subagent per task, a separate reviewer subagent per task, and five independent security reviewers (one per area) per docs/13. v0.9 is the release candidate of docs/19: feature freeze, every earlier gate on one build, M20 over the LAN, a full-product security review and the operator runbook.

**Verdict: v0.9 acceptance passed (I01–I06).** Release candidate 3 (`3b1e1df`) ran every release command once, in order; all 16 exited 0. Every M, A, B, C, D, E, F and H gate passes on that commit, 14 of them on the automated part only, with the live part blocked on a named operator step (no fail). M20 over the LAN address meets every target. The full-product security review found no critical or high issue; every medium and low is fixed or accepted in ADR 0065 for operator review. Pushing, the pull request into `main`, the merge and the `v0.9.0` tag are done by the lead under the operator's authorization for v0.7–v1.0 (2026-12-04).

## Scope delivered

| Task | Delivered | On `develop` |
|---|---|---|
| V9-0 Plan | docs/22-v0.9.md; docs/19 release-gate cause | `cc223c3`, `9d88abe` |
| V9-2 M20 tooling | `SCHOTY_PERF_HOST` in `deploy/perf.sh`: off loopback the stack serves trusted HTTPS on that address (`deploy/compose.perf-tls.yaml`, one-day self-signed certificate, `-ca-file` in `cmd/perf`); `v0.8.0` in the upgrade matrix | `7986003` |
| V9-3 Operator runbook | docs/evidence/v0.9/operator-steps.md (14 steps); release-gate cause in docs/19 | `7986003`, release branch |
| V9-4 Security review | docs/evidence/v0.9/security-review.md: 33 findings | `2de87fe` |
| V9-5c Client and CI fixes | iOS attachment previews cleared on sign-out and launch (CL-2); CI checks the iOS editor bundle (CL-3); pnpm pinned by sha512 (CL-4); no persisted checkout credentials (CL-6); ADR 0065 and INSTALL corrections (FS-1, OB-4) | `f0ef60a` … `5bc5876` |
| V9-1 References kept | Description, comment and template writes keep stored `issueRef` nodes the writer cannot read (ADR 0064) | `a6009f7` … `31485be` |
| V9-5a Identity fixes | Sessions record a second factor; the two-factor policy counts how the session signed in; password work bounded and checked after the token; lockouts reserved before hashing; long-window re-authentication cap; refused publishers and presence (ADR 0066, migration 00051) | `4f1cd47` … `d4e88e3` |
| V9-5b Server and operations fixes | Restore pauses automation and recurrence and drops outbound jobs (FS-2); `backup verify` authenticates the manifest (FS-4); upload rate limit and pending-reservation cap (FS-3); canonical ids on import (FS-5); approval project rechecked under the run lock (OB-1); wider non-public ranges (OB-2); `nosniff` everywhere and HSTS on https (FS-7, CL-1); River-only grants (AZ-2) | `512f327` … `635786e` |
| V9-6 Release candidate | RC1 and RC2 fixes (test fixtures for ADR 0066, MCP tool list, dashboard journey race, iOS board card heights after a text-size change); gate matrix; this report | `1a75031` … `3b1e1df`, release branch |

## Build identity

| Item | Value |
|---|---|
| Branch | `release/0.9.0` from `develop` at `3b1e1df`, plus the report commit |
| Commit tested | `3b1e1df` for every command below (release candidate 3) |
| Toolchain | Go 1.27.4, Node 26.14.0, pnpm 11.10.0, Xcode 27.2 (27B52), iPhone Duo simulator iOS 27.2, Docker 29.10.1, Compose v5.8.1 |
| Host | Apple M4, Docker Desktop 10 CPU / ~8 GB; LAN address 10.1.100.61 for M20 |
| Migration range | `00001` … `00051`; v0.9 adds 00051 (sessions and auth codes record a second factor; backfill from the audit log) |
| ADRs | New: 0064 references survive a save, 0065 accepted v0.9 security findings (operator review required), 0066 two-factor sign-in and password work limits |
| API | No new endpoint or field. New problem codes `second_factor_required`, `two_factor_not_enrolled`, `too_many_pending_uploads` (security fixes, ADR 0066 and V9-5b); `schoty admin backup verify` needs the master key and refuses a MAC-less archive unless `--allow-unauthenticated-archive` |
| Versions | Unchanged: server version from the image build argument, `MARKETING_VERSION` 0.1.0, `apps/web` 0.0.1 (set at v1.0, docs/19) |

## Test commands

Each command ran once, in this order, on `3b1e1df`, with nothing else using the machine (release candidate 3; RC1 and RC2 below).

| Command | Exit | Time | Result |
|---|---|---|---|
| `make verify` | 0 | 481 s | check-generated; lint; unit (Go packages ok; TS SDK 20; editor 34 passed, 3 skipped; plugin SDK 81; web 53); contract (Go ok, TS 20, Swift 21); integration and `make test-agent`: 416 Go tests passed (including subtests), 0 failed, 0 skipped; browser E2E 55 passed; `make test-ios` iPhone Duo iOS 27.2, 116 tests: 69 passed, 0 failed, 47 skipped without a product server; build |
| `SCHOTY_AUTH_PORT=18181 SCHOTY_FAKEGIT_PORT=18190 make test-ios-product` | 0 | 1,685 s | 116 tests: 112 passed, 0 failed, 4 opt-in skips; web/iOS editor round trip 3/3 |
| `make test-plugin` | 0 | 14 s | install, signed webhook → comment, refusals, uninstall |
| `SCHOTY_UPGRADE_FROM=v0.8.0 make test-upgrade` | 0 | 39 s | v0.8.0 (the script names the tag object `686719f`, commit `6140069`) schema 50 → 51 in place; old image refuses the new schema; old backup restores into a clean new install |
| `make test-upgrade-matrix` | 0 | 359 s | v0.1.0 Atlas 18 → 51, `3d15abf` 18 → 51, `852bc16` 23 → 51, v0.3.0 28, v0.4.0 34, v0.5.0 38, v0.6.0 42, v0.7.0 48, v0.8.0 50 → 51: all PASS |
| `make test-rollback` | 0 | 36 s | failing test migration refused by both images; pre-upgrade backup restored with v0.8.0; checksums verified |
| `make test-restore-cross-arch` | 0 | 55 s | arm64 backup restored on amd64 and back |
| `make compose-smoke` | 0 | 25 s | fresh install, guarded setup, restart |
| `make test-restore` | 0 | 29 s | backup, authenticated verify, clean-instance restore |
| `make scan` | 0 | 4 s | govulncheck: no vulnerabilities; pnpm audit: none known |
| `make image-oci` | 0 | 46 s | amd64 + arm64 OCI archive, SPDX SBOM per platform, provenance, `SHA256SUMS` verifies |
| `SCHOTY_PERF_HOST=10.1.100.61 make test-perf` | 0 | 207 s | see Performance |
| `make test-mcp-client` | 0 | 19 s | SDK client, 12 tools, scopes |
| `make test-oidc` | 0 | 77 s | local Authentik over a test CA: sign-in, linking, refusals |
| `make test-ollama-live` | 0 | 35 s | real local Ollama model through the provider client |
| `sh .github/release-gate.sh release/0.9.0 masonbesmer/schoty masonbesmer/schoty 3b1e1df… refs/heads/develop` | 0 | 0 s | "release/0.9.0 (3b1e1df…) is fully contained in develop" |

### Earlier release candidates
- **RC1** on `635786e`: `make verify` → 2, `make test-ios-product` → 2, `make test-mcp-client` → 2, the other 13 → 0. All three were test fixtures behind ADR 0066 or the MCP tool list (fixed in `1a75031`, `10ad99b`, reviewed).
- **RC2** on `7590b92`: `make verify` → 2 (browser E2E dashboard journey: a realtime refetch still in the route handler when the test unrouted), `make test-ios-product` → 2 (an app defect: board cards kept their height after a Dynamic Type change, clipping a wrapped title). Fixed in `edd070c` (test) and `d1ad94e` (app, plus two audit matching corrections); other 14 → 0.
- No command was retried within a release candidate; a failing candidate was fixed and the whole list re-run.

## Acceptance

Gate matrix: `docs/evidence/v0.9/gate-matrix.md` (every M, A, B, C, D, E, F, H and I gate with commands, exit codes and evidence).

| Gate | Result |
|---|---|
| M01–M12, M19 | pass |
| M13 GitHub | pass (automated) / blocked (live: steps 13, 14; G5 waiver for GHES) |
| M14 Native project | pass (automated) / blocked (iOS 26 runtime: step 8; G5 waiver) |
| M15 Duo | pass (simulator) / blocked (Mirroring and resizing: step 9; G5 waiver) |
| M16 Backups | pass (automated) / blocked (encrypted off-site DR: step 10) |
| M17 Hosting | pass (automated) / blocked (Pi-class: step 7; G5 waiver) |
| M18 UX | pass (automated) / blocked (screen readers: step 2; ADR 0024 waiver) |
| M20 Performance | pass on the recorded host over the LAN address / blocked (second machine: step 11) |
| A01–A09, B02–B09, C01–C06, C08, C09, D01–D03, D06, E01, E02, E05, E06, F01–F06, H01–H05, H07, H08 | pass (F04: Linear preset still unverified, step 12) |
| B01, C07, D04, D05, E03, E04, H06 | pass (automated) / blocked (live: steps 4, 3, 6, 6, 5, 5, 10) |
| I01 References kept | pass |
| I02 Gate matrix | pass: 79 gates, no fail; 14 blocked only on named operator steps |
| I03 Performance | pass |
| I04 Security | pass |
| I05 Operator steps | pass |
| I06 Regression and upgrades | pass |

## Performance (M20, I03)

`SCHOTY_PERF_HOST=10.1.100.61 make test-perf`: the stack served trusted HTTPS on the LAN address (`https://10.1.100.61:18094`, one-day self-signed certificate passed to the client), app and database limited to 2 CPU and 1 GB, 10 projects, 10,000 issues, 10 concurrent users for 2 minutes, all clients on the server host reaching it through the LAN address.

| Operation | Count | Errors | p50 ms | p95 ms | p99 ms | Target (p95) |
|---|---|---|---|---|---|---|
| Event delivery | 1,900 | 0 | 74.5 | 268.3 | 371.6 | < 500 |
| Issue create | 792 | 0 | 4.8 | 88.4 | 195.8 | < 200 |
| Issue get | 1,625 | 0 | 2.4 | 8.1 | 50.1 | < 200 |
| Issue list | 1,042 | 0 | 3.1 | 8.8 | 46.8 | < 200 |
| Issue update | 1,113 | 0 | 4.3 | 95.0 | 160.5 | < 200 |
| Search | 805 | 0 | 60.1 | 149.3 | 260.6 | < 500 |

Peak memory 237.6 MiB (app 37.4, database 200.2) against the 1 GB small and 2 GB recommended targets. RC1 and RC2 gave the same picture (event p95 297.9 and 287.8 ms). A client on a second machine is operator step 11.

## Security review (I04)

Full-product review by five independent reviewers (docs/evidence/v0.9/security-review.md): **0 critical, 0 high, 4 medium, 14 low, 15 info.** Every fix had a regression test and a separate reviewer.

| Severity | Fixed | Accepted for operator review (ADR 0065) |
|---|---|---|
| Medium | ID-1 two-factor policy by enrollment (ADR 0066); ID-2 unauthenticated password hashing; FS-2 restored copies send | FS-1 the `serve` process holds an owner-role pool for scheduled backups (INSTALL corrected) |
| Low | ID-4, ID-5, FS-3, FS-4, FS-5, OB-1, OB-2, AZ-1, CL-1, CL-2, CL-3, CL-4 | ID-3 OIDC linking from a cross-site GET (IdP-dependent); ID-6 password reset keeps passkeys |
| Info | AZ-2, AZ-3, FS-7, CL-6 | ID-7, FS-6, OB-3, OB-5, OB-6, OB-8; documented: ID-8, OB-4; already accepted: OB-7 (ADR 0048), CL-5 (ADR 0008); v1.0: CL-7 image signing |

Every accepted finding is marked "operator review required"; v1.0 does not ship until the operator signs or overrules each (docs/22, docs/19).

## Operator steps (I05)

docs/evidence/v0.9/operator-steps.md, all **blocked** until the operator runs them: 1 release-gate Actions policy; 2 screen readers (M18); 3 live issue-to-PR (C07); 4 live GitLab (B01); 5 plugin on a public HTTPS host (E03/E04); 6 APNs, device push, widgets, Live Activities (D04/D05); 7 Pi-class hardware (M17); 8 iOS 26 runtime (M14); 9 Mirroring and resizing (M15); 10 encrypted off-site DR repeat (M16/H06); 11 second-machine M20; 12 Linear CSV (F04 note); 13 GHES (M13); 14 live GitHub (M13).

## Remaining defects and notes

- **Release-gate workflow** still ends in `startup_failure` until the operator allows `pull_request_target` (step 1); `sh .github/release-gate.sh` ran locally on the release commit (table above).
- **I01 web journey** planned in docs/22 was not added; integration tests cover the server behaviour.
- **ADR 0066 recovery gap:** a passkey-only member who loses the passkey while the organization requires two factors cannot enroll TOTP without a second-factor session; until a reset that removes passkeys exists (ID-6), the operator deletes the person's `passkey_credentials` rows (ADR 0066). Operator review with ADR 0065.
- **Widened iOS audit exclusion (V9-6):** on screens that opt in to the scroll-edge rule, contrast is no longer reported for text not wholly in the visible area. Accepted by the lead; recorded in STATUS.
- **Live GitHub** was not re-run (step 14); the last live run is G5 (2026-12-03).
- Carried unchanged: in-process rate limits per replica; Compose builds report `version: dev`; App Intents act on the last-opened account; the Linear preset is unverified (step 12).

## Next version

v1.0 (docs/19): operator review of ADR 0065 and the ADR 0066 recovery gap; the operator steps run or waived in writing; the release-gate Actions policy; brand, license, NOTICE, SECURITY, CONTRIBUTING; versions; App Store readiness; image signing with publishing (CL-7); final acceptance rerun on the v1.0 build.
