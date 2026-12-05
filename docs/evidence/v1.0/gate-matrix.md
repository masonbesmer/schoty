# v1.0 gate matrix

Task V10-6 of docs/23-v1.0.md (gates J06, J07). Release candidate 2: every release command ran once, in order, on `e3e36f7` (`release/1.0.0` = `develop`), with nothing else using the machine (Apple M4, Docker Desktop 10 CPU / ~8 GB, iPhone Duo simulator iOS 27.2). Logs: `.build/rc` on the release host (not committed; RC1 logs in `.build/v10-rc1`). Exit codes and times: `docs/evidence/v1.0/release-report.md` "Test commands".

Rules (docs/22, docs/23): **pass** needs a run on this commit; earlier evidence alone is not a pass. A gate whose live part needs the operator is **pass (automated) / waived post-1.0, operator 2026-12-06 (live: step n)**, naming the step in `docs/evidence/v0.9/operator-steps.md`. "Waiver" names an existing written waiver, which the operator confirms or withdraws (`docs/evidence/v1.0/operator-signoff.md`).

Command keys: **verify** = `make verify` (check-generated, lint, unit, contract, `check-licenses`, integration on PostgreSQL, `test-agent`, browser E2E with axe, `test-ios` without a server, build); **ios** = `SCHOTY_AUTH_PORT=18181 SCHOTY_FAKEGIT_PORT=18190 make test-ios-product`; **plugin** = `make test-plugin`; **upgrade** = `SCHOTY_UPGRADE_FROM=v0.9.0 make test-upgrade`; **matrix** = `make test-upgrade-matrix`; **rollback** = `make test-rollback`; **xarch** = `make test-restore-cross-arch`; **smoke** = `make compose-smoke`; **restore** = `make test-restore`; **scan** = `make scan`; **oci** = `make image-oci`; **perf** = `SCHOTY_PERF_HOST=10.1.100.61 make test-perf`; **mcp** = `make test-mcp-client`; **oidc** = `make test-oidc`; **ollama** = `make test-ollama-live`; **gate** = `sh .github/release-gate.sh release/1.0.0 masonbesmer/schoty masonbesmer/schoty e3e36f7… refs/heads/develop`. Supplementary on the same commit, after the list: **archive** = `xcodebuild archive … -configuration Release -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO` (J05).

Operator decision 2026-12-06 (docs/evidence/v1.0/operator-signoff.md): the live parts of the 14 gates below are **waived post-1.0** ("1.0 ships as self-hosted source; App Store, published images and live hardware checks follow"), not passed; runbook step 1 (release-gate policy) was run. J07 is complete.

Result: **86 gates, no fail. 72 pass (M18: live step 2 removed, ADR 0071); 13 pass on the automated part with the live part waived post-1.0 by the operator (M13, M14, M15, M16, M17, M20, B01, C07, D04, D05, E03, E04, H06); J07 complete (signed, run or waived 2026-12-06). All 16 release commands exited 0.**

## MVP (docs/11)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| M01 Fresh Compose install | pass | smoke (0), verify (0) | `migrate` runs and exits, then `app` and `backup` healthy; guarded setup, data after restart; health reports `1.0.0`; no outbound request needed |
| M02 Identity | pass | verify (0), ios (0), oidc (0) | Password, reset, TOTP and recovery, passkeys, OIDC against a local Authentik, native PKCE, session expiry and revoke; two-factor sign-in per ADR 0066 |
| M03 Organizations and projects | pass | verify (0), ios (0) | Two organizations, teams, private defaults, grants, guests, last-owner protection |
| M04 Isolation | pass | verify (0), mcp (0) | Isolation suite (UUID and alias guessing, lists, search, counts, references, files, exports, stream replay and presence, service tokens), MCP with the SDK client |
| M05 Issue lifecycle | pass | verify (0), ios (0) | Create, edit, children, dependencies, moves with old alias, trash and restore on web and iOS |
| M06 Concurrent mutations | pass | verify (0) | Concurrent key allocation, cycle refusal, 412 on stale edit, quota and reservation caps |
| M07 Types and custom fields | pass | verify (0), ios (0) | Typed field validation, filters, change preview and mapping |
| M08 Workflow | pass | verify (0), ios (0) | Custom statuses, conditions, PATCH cannot bypass, draft preview and migration |
| M09 Board | pass | verify (0), ios (0) | Mixed-workflow board, column mappings, ranks, keyboard move; iOS board |
| M10 List and search | pass | verify (0), ios (0) | Stable pagination, authorized filter, sort and search, view rules |
| M11 Collaboration | pass | verify (0), ios (0) | Threads, mentions, rich text, attachments; web/iOS editor round trip 3/3; references kept on save |
| M12 Live updates | pass | verify (0), ios (0), perf (0) | Two web clients and iOS converge, replay, revocation, presence TTL |
| M13 GitHub | pass / waived post-1.0, operator 2026-12-06 (live: step 14; GHES: step 13, G5 waiver) | verify (0), ios (0) | Fixture server: mapping, PR and commit links, CI state, signed webhook dedup and replay refusal. Last live run G5 (2026-12-03) |
| M14 Native project | pass / waived post-1.0, operator 2026-12-06 (iOS 26 runtime: step 8, G5 waiver) | verify (0), ios (0), archive (0) | XcodeGen check, simulator build and tests on iOS 27.2, multi-server Keychain isolation, unsigned Release archive 1.0.0 (100) |
| M15 Duo | pass / waived post-1.0, operator 2026-12-06 (Mirroring and resizing: step 9, G5 waiver) | ios (0) | iPhone Duo simulator: postures, rotation, board and detail, draft retention, accessibility audits; two-factor notice on the outer display after the RC1 fix (`cc181a8`) |
| M16 Backups | pass / waived post-1.0, operator 2026-12-06 (encrypted off-site DR: step 10) | restore (0), xarch (0), rollback (0), smoke (0) | Backups run in the `backup` worker (ADR 0069); authenticated verify, clean-instance restore, restore refuses beside a connected worker |
| M17 Hosting | pass / waived post-1.0, operator 2026-12-06 (Pi-class: step 7, G5 waiver) | oci (0), upgrade (0), matrix (0), rollback (0), smoke (0), perf (0) | amd64 and arm64 images with SBOM and provenance, upgrade from every release, trusted HTTPS on the LAN address in the perf run |
| M18 UX | pass (live step 2 removed, ADR 0071) | verify (0), ios (0) | axe on every page, themes, responsive web, command palette, keyboard move; iOS audits and Dynamic Type |
| M19 Security | pass | scan (0), verify (0) | govulncheck and pnpm audit: none; authz matrix and CSRF/XSS/SSRF/replay tests; v0.9 full review plus FS-1 reviews (V10S-1…10, all fixed) |
| M20 Performance | pass / waived post-1.0, operator 2026-12-06 (second machine: step 11) | perf (0) | Over the LAN address with TLS, 10 users: p95 event delivery 292.2 ms, create 118.0, get 9.8, list 10.3, update 108.7, search 164.0; 1,875 events, 0 errors; peak memory 234.8 MiB (app 22.1, database 212.7) within 1 GB limits, against the 1/2 GB targets |

## v0.2 (docs/14)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| A01 Templates | pass | verify (0), ios (0) | Template CRUD and use on web and iOS; references kept in template bodies |
| A02 Recurrence | pass | verify (0) | One issue per occurrence under retries and concurrent workers, DST and month end |
| A03 Bulk edit | pass | verify (0) | Per-item authorization and results, atomic mode |
| A04 Notifications | pass | verify (0), ios (0) | Once per cause, not to the actor, preferences |
| A05 Email | pass | verify (0) | SMTP test server: TLS, minimal content, recheck at send, none when unset |
| A06 Inbox and dashboard | pass | verify (0), ios (0) | Home, Inbox, My work buckets, live, mark read |
| A07 Views | pass | verify (0), ios (0) | Layout, grouping, columns, sorts, filters persist; stable pages |
| A08 Import and export | pass | verify (0) | Archive round trip with new IDs; hostile archives refused; canonical UUIDs only |
| A09 Regression | pass | verify (0), ios (0) | — |

## v0.3 (docs/15)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| B01 GitLab | pass / waived post-1.0, operator 2026-12-06 (live: step 4) | verify (0), ios (0) | Fixture GitLab: mapping, MR and commit links, job CI, signed webhooks, replay, polling |
| B02 Private hosts | pass | verify (0) | Allowlist and CA file; widened non-public ranges |
| B03 Branches | pass | verify (0) | Opt-in, sanitized names, contributors only, audit |
| B04 Milestones | pass | verify (0), ios (0) | — |
| B05 CI | pass | verify (0), ios (0) | Order-independent combination, stale status |
| B06 Automation | pass | verify (0) | Exactly once per trigger, run-as rechecks |
| B07 Dry run and portability | pass | verify (0) | — |
| B08 Automation editor | pass | verify (0) | Keyboard-only path, axe |
| B09 Regression | pass | verify (0), ios (0) | — |

## v0.4 (docs/16)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| C01 Service identities | pass | verify (0) | — |
| C02 Model providers | pass | verify (0), ollama (0) | Fake providers in integration; a real local Ollama model |
| C03 Budgets | pass | verify (0) | — |
| C04 Agent protocol | pass | verify (0) | Leases, heartbeats, fencing, events, cancel; `make test-agent` inside verify |
| C05 Approvals | pass | verify (0), ios (0) | Project check under the run lock |
| C06 MCP | pass | verify (0), mcp (0) | SDK client, 12 tools |
| C07 Issue-to-PR | pass / waived post-1.0, operator 2026-12-06 (live: step 3) | verify (0) | Reference adapter against the fixture Git host through the protocol; never merges |
| C08 Dashboard and clients | pass | verify (0), ios (0) | — |
| C09 Regression | pass | verify (0), ios (0) | — |

## v0.5 (docs/17)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| D01 Calendar | pass | verify (0), ios (0) | — |
| D02 Timeline and reschedule | pass | verify (0) | — |
| D03 Dashboards | pass | verify (0), ios (0) | — |
| D04 Push | pass / waived post-1.0, operator 2026-12-06 (real APNs and device: step 6) | verify (0) | Fake APNs: token ownership, logout removal, payload without text, recheck at send |
| D05 Widgets and Live Activities | pass / waived post-1.0, operator 2026-12-06 (device: step 6) | ios (0) | Snapshot, stale label, cleared on logout in simulator tests |
| D06 Regression | pass | verify (0), ios (0), matrix (0) | Upgrade from v0.4.0 in the matrix |

## v0.6 (docs/18)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| E01 Public boards | pass | verify (0) | Publisher refused by the two-factor policy stops the board |
| E02 Publication isolation | pass | verify (0) | V6-1 isolation suite |
| E03 Plugins | pass / waived post-1.0, operator 2026-12-06 (public HTTPS host: step 5) | plugin (0), verify (0) | — |
| E04 Plugin webhooks | pass / waived post-1.0, operator 2026-12-06 (public HTTPS host: step 5) | plugin (0), verify (0) | Signed, retried, deduplicated; unsigned, stale, replayed refused |
| E05 Admin and accessibility | pass | verify (0), ios (0) | axe on every page and the public page; iOS audits; admin backup page reports the worker (ADR 0069) |
| E06 Regression | pass | verify (0), ios (0), matrix (0) | Upgrade from v0.5.0 in the matrix |

## v0.7 (docs/20)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| F01 Workflow conditions | pass | verify (0) | — |
| F02 Notification rules | pass | verify (0), ios (0) | — |
| F03 Two-factor policy | pass | verify (0), ios (0) | By how the session signed in (ADR 0066); iOS notice `V07UITests.testTwoFactorRequiredState` passes after the RC1 fix |
| F04 CSV | pass (Linear preset: step 12) | verify (0) | Linear preset unverified against a real export: a note, not part of the gate's required result |
| F05 Client refinements | pass | verify (0), ios (0) | — |
| F06 Regression | pass | verify (0), ios (0), plugin (0), matrix (0) | Upgrade from v0.6.0 in the matrix |

## v0.8 (docs/21)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| H01 Checklist progress | pass | verify (0), ios (0) | — |
| H02 References | pass | verify (0), ios (0) | — |
| H03 Board background images | pass | verify (0), ios (0) | — |
| H04 App Intents | pass | ios (0) | `V08Tests`, `V08UITests` |
| H05 Upgrades | pass | verify (0), upgrade (0), matrix (0) | Matrix: v0.1.0 (Atlas) 18→52, 3d15abf 18→52, 852bc16 23→52, v0.3.0 28→52, v0.4.0 34→52, v0.5.0 38→52, v0.6.0 42→52, v0.7.0 48→52, v0.8.0 50→52, v0.9.0 51→52, all PASS |
| H06 Rollback and recovery | pass / waived post-1.0, operator 2026-12-06 (operator DR repeat: step 10) | rollback (0), xarch (0), restore (0) | Rollback from v0.9.0 restored in 13 s with checksums verified; arm64 ↔ amd64 restore |
| H07 Support and compatibility | pass | oci (0), ios (0) | COMPATIBILITY and SUPPORT name v1.0.0 and the upgrade sources v0.1.0…v0.9.0 |
| H08 Regression | pass | verify (0), ios (0), plugin (0) | — |

## v0.9 (docs/22)

| Gate | Result | Evidence |
|---|---|---|
| I01 References kept | pass | `TestUnreadableReferencesSurviveSave`, `TestReferencesBeyondTheWriteLimit` (ADR 0064) in verify (0) |
| I02 Gate matrix | pass (no fail; every blocked part names a runbook step or an existing waiver) | This file |
| I03 Performance | pass | perf (0): figures under M20 |
| I04 Security | pass | v0.9 review (`docs/evidence/v0.9/security-review.md`): 0 critical, 0 high; FS-1 fixed in v1.0 (ADR 0069) and its reviews V10S-1…10 all fixed; remaining ADR 0065 rows signed by the operator 2026-12-06 |
| I05 Operator steps | pass | `docs/evidence/v0.9/operator-steps.md`, 14 steps, unchanged |
| I06 Regression and upgrades | pass | verify (includes `make test-e2e`), ios, plugin, matrix (with v0.9.0), rollback, xarch, smoke, restore, scan, oci, all 0; plus upgrade, mcp, oidc, ollama |

## v1.0 (docs/23)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| J01 FS-1 fixed | pass | smoke (0), upgrade (0), matrix (0), rollback (0), restore (0), xarch (0), verify (0) | compose-smoke asserts `migrate` exited 0, `app` has no `SCHOTY_DB_OWNER_USER` or `db_owner_password` secret, and a requested backup succeeds through the worker; upgrade from v0.9.0 (single-`app` layout) schema 51 → 52 with an API backup through the worker; `TestBackupWorker*` in verify. ADR 0065 FS-1 row reads fixed with 4f0b305, b33e7b2, 3652b28, 2ff2dee; ADR 0069 |
| J02 Name and license | pass | verify (0) | `docs/evidence/v1.0/name-check.md` with sources; ADR 0067 and ADR 0068 marked operator review; `NOTICE`; `make check-licenses` (inside verify) reproduces the inventory with no diff and runs in CI |
| J03 Community documents | pass | — | `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` exist and are linked from README; commands checked by the V10-3 reviewer, and the `make` targets they name ran in this list. Private vulnerability reporting must be enabled by the operator (sign-off 5.1) |
| J04 Versions | pass | smoke (0), verify (0), archive (0) | Compose build `/api/v1/health` → `{"status":"ok","version":"1.0.0"}`; `make build` with `main.version=1.0.0`; `apps/web` 1.0.0; iOS archive `CFBundleShortVersionString` 1.0.0, build 100. `make image-oci` on this untagged commit reports `0.9.0-27-ge3e36f7` (git describe by design); from tag `v1.0.0` it reports `1.0.0` |
| J05 App Store readiness | pass (readiness); App Store status **pending operator submission** | archive (0), ios (0) | Unsigned Release archive with `PrivacyInfo.xcprivacy` in the app and widget extension and `ITSAppUsesNonExemptEncryption` false; `docs/APP-STORE.md`; 6.3" and 6.9" screenshots in `docs/evidence/v1.0/app-store/`; **iPhone Duo screenshots pending** (operator, sign-off 6.6); signing and submission are operator steps (sign-off 6.1–6.7); no approval claimed |
| J06 Final acceptance | pass | all 16 (0) | Every release command of the v0.9 list once on `e3e36f7` with `SCHOTY_UPGRADE_FROM=v0.9.0` and v0.9.0 in the matrix; every M and A–I gate above pass, or pass on the automated part with the live part waived post-1.0 by the operator (2026-12-06) |
| J07 Operator sign-off | pass (2026-12-06) | release-gate run 47567295844 (0) | `docs/evidence/v1.0/operator-signoff.md`: groups 1, 2, 3.1–3.2 signed; 4.1, 5.1, 5.2 run (verified: release-gate passed on PR #9 via `pull_request_target`, private vulnerability reporting enabled); 4.2 removed (ADR 0071); 3.3–3.4, 4.3–4.14, 6.1–6.7, 7.1 waived post-1.0; App Store pending operator submission, nothing published |
| — Release gate script | pass | gate (0) | "release/1.0.0 (e3e36f7…) is fully contained in develop"; the `release-gate` workflow needs the Actions policy (step 1) |
