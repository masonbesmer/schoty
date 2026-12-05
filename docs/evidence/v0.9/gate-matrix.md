# v0.9 gate matrix

Task V9-6 of docs/22-v0.9.md (gate I02). Release candidate 3: every release command ran once, in order, on `3b1e1df` (`release/0.9.0`), with nothing else using the machine (Apple M4, Docker Desktop 10 CPU / ~8 GB, iPhone Duo simulator iOS 27.2). Logs: `.build/rc3` on the release host (not committed). Exit codes and times: `docs/evidence/v0.9/release-report.md` "Test commands".

Rules (docs/22): **pass** needs a run on this commit; earlier evidence alone is not a pass. A gate whose live part needs the operator is **pass (automated) / blocked (live: step n)**, naming the step in `docs/evidence/v0.9/operator-steps.md`. "Waiver" names an existing written waiver, which v1.0 confirms or withdraws with the operator.

Command keys: **verify** = `make verify` (check-generated, lint, unit, contract, integration on PostgreSQL, `test-agent`, browser E2E with axe, `test-ios` without a server, build); **ios** = `make test-ios-product`; **plugin** = `make test-plugin`; **upgrade** = `SCHOTY_UPGRADE_FROM=v0.8.0 make test-upgrade`; **matrix** = `make test-upgrade-matrix`; **rollback** = `make test-rollback`; **xarch** = `make test-restore-cross-arch`; **smoke** = `make compose-smoke`; **restore** = `make test-restore`; **scan** = `make scan`; **oci** = `make image-oci`; **perf** = `SCHOTY_PERF_HOST=10.1.100.61 make test-perf`; **mcp** = `make test-mcp-client`; **oidc** = `make test-oidc`; **ollama** = `make test-ollama-live`; **gate** = `sh .github/release-gate.sh …`.

Result: **79 gates, no fail. 65 pass; 14 pass on the automated part with the live part blocked on a named operator step (M13, M14, M15, M16, M17, M18, M20, B01, C07, D04, D05, E03, E04, H06). All 16 release commands exited 0.**

## MVP (docs/11)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| M01 Fresh Compose install | pass | smoke (0), verify (0) | Two services healthy, guarded setup, data after restart; no outbound request needed |
| M02 Identity | pass | verify (0), ios (0), oidc (0) | Password, reset, TOTP and recovery, passkeys, OIDC against a local Authentik, native PKCE, session expiry and revoke; two-factor sign-in per ADR 0066 |
| M03 Organizations and projects | pass | verify (0), ios (0) | Integration and E2E: two organizations, teams, private defaults, grants, guests, last-owner protection |
| M04 Isolation | pass | verify (0), mcp (0) | Isolation suite (UUID and alias guessing, lists, search, counts, references, files, exports, stream replay and presence, service tokens), MCP with the SDK client |
| M05 Issue lifecycle | pass | verify (0), ios (0) | Create, edit, children, dependencies, moves with old alias, trash and restore on web and iOS |
| M06 Concurrent mutations | pass | verify (0) | Concurrent key allocation, cycle refusal, 412 on stale edit, quota and reservation caps under the organization lock |
| M07 Types and custom fields | pass | verify (0), ios (0) | Typed field validation, filters, change preview and mapping |
| M08 Workflow | pass | verify (0), ios (0) | Custom statuses, conditions, PATCH cannot bypass, draft preview and migration |
| M09 Board | pass | verify (0), ios (0) | Mixed-workflow board, column mappings, ranks, keyboard move; iOS board including the V9-6 card-height fix |
| M10 List and search | pass | verify (0), ios (0) | Stable pagination, authorized filter, sort and search, view rules |
| M11 Collaboration | pass | verify (0), ios (0) | Threads, mentions, rich text, attachments; web/iOS editor round trip; references kept on save (I01) |
| M12 Live updates | pass | verify (0), ios (0), perf (0) | Two web clients and iOS converge, replay, revocation, presence TTL |
| M13 GitHub | pass / blocked (live: step 14; GHES: step 13, G5 waiver) | verify (0), ios (0) | Fixture server: mapping, PR and commit links, CI state, signed webhook dedup and replay refusal. Live GitHub ran in G5 (2026-12-03), not re-run: live third-party runs are outside the agent's authorization |
| M14 Native project | pass / blocked (iOS 26 runtime: step 8, G5 waiver) | verify (0), ios (0) | XcodeGen check in check-generated, simulator build and tests on iOS 27.2, multi-server Keychain isolation |
| M15 Duo | pass / blocked (Mirroring and resizing: step 9, G5 waiver) | ios (0) | iPhone Duo simulator: postures, rotation, board and detail, draft retention, accessibility audits. Physical Duo evidence from G1/P0-4 is earlier evidence only |
| M16 Backups | pass / blocked (encrypted off-site DR: step 10) | restore (0), xarch (0), rollback (0) | Archive with database and files, verify with the manifest MAC (V9-5b), clean-instance restore, restore pauses automation and drops outbound jobs (FS-2) |
| M17 Hosting | pass / blocked (Pi-class: step 7, G5 waiver) | oci (0), upgrade (0), matrix (0), rollback (0), smoke (0), perf (0) | amd64 and arm64 images with SBOM, upgrade from every release, trusted HTTPS on the LAN address in the perf run |
| M18 UX | pass / blocked at v0.9 (live step 2, later removed by ADR 0071) | verify (0), ios (0) | axe on every page, themes, responsive web, command palette, keyboard move; iOS audits and Dynamic Type |
| M19 Security | pass | scan (0), verify (0) | govulncheck and pnpm audit; authz matrix and CSRF/XSS/SSRF/replay tests; full-product review (I04) |
| M20 Performance | pass / blocked (second machine: step 11) | perf (0) | Over the LAN address with TLS, 10 users: p95 event delivery 268.3 ms, create 88.4, get 8.1, list 8.8, update 95.0, search 149.3; 1900 events, 0 errors; peak memory 237.6 MiB (app 37.4, database 200.2) within 1 GB limits, against the 1/2 GB targets |

## v0.2 (docs/14)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| A01 Templates | pass | verify (0), ios (0) | Template CRUD and use on web and iOS; references kept in template bodies (V9-1) |
| A02 Recurrence | pass | verify (0) | One issue per occurrence under retries and concurrent workers, DST and month end |
| A03 Bulk edit | pass | verify (0) | Per-item authorization and results, atomic mode |
| A04 Notifications | pass | verify (0), ios (0) | Once per cause, not to the actor, preferences |
| A05 Email | pass | verify (0) | SMTP test server: TLS, minimal content, recheck at send, none when unset |
| A06 Inbox and dashboard | pass | verify (0), ios (0) | Home, Inbox, My work buckets, live, mark read |
| A07 Views | pass | verify (0), ios (0) | Layout, grouping, columns, sorts, filters persist; stable pages |
| A08 Import and export | pass | verify (0) | Archive round trip with new IDs; hostile archives refused; canonical UUIDs only (FS-5) |
| A09 Regression | pass | verify (0), ios (0) | — |

## v0.3 (docs/15)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| B01 GitLab | pass / blocked (live: step 4) | verify (0), ios (0) | Fixture GitLab: mapping, MR and commit links, job CI, signed webhooks, replay, polling |
| B02 Private hosts | pass | verify (0) | Allowlist and CA file; widened non-public ranges (OB-2) |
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
| C05 Approvals | pass | verify (0), ios (0) | Project check under the run lock (OB-1) |
| C06 MCP | pass | verify (0), mcp (0) | SDK client, 12 tools |
| C07 Issue-to-PR | pass / blocked (live: step 3) | verify (0) | Reference adapter against the fixture Git host through the protocol; never merges |
| C08 Dashboard and clients | pass | verify (0), ios (0) | — |
| C09 Regression | pass | verify (0), ios (0) | — |

## v0.5 (docs/17)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| D01 Calendar | pass | verify (0), ios (0) | — |
| D02 Timeline and reschedule | pass | verify (0) | — |
| D03 Dashboards | pass | verify (0), ios (0) | Dashboard journey deflaked in V9-6 (test only) |
| D04 Push | pass / blocked (real APNs and device: step 6) | verify (0) | Fake APNs: token ownership, logout removal, payload without text, recheck at send |
| D05 Widgets and Live Activities | pass / blocked (device: step 6) | ios (0) | Snapshot, stale label, cleared on logout in simulator tests |
| D06 Regression | pass | verify (0), ios (0), matrix (0) | Upgrade from v0.4.0 in the matrix |

## v0.6 (docs/18)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| E01 Public boards | pass | verify (0) | Publisher refused by the two-factor policy stops the board (AZ-1) |
| E02 Publication isolation | pass | verify (0) | V6-1 isolation suite |
| E03 Plugins | pass / blocked (public HTTPS host: step 5) | plugin (0), verify (0) | — |
| E04 Plugin webhooks | pass / blocked (public HTTPS host: step 5) | plugin (0), verify (0) | Signed, retried, deduplicated; unsigned, stale, replayed refused |
| E05 Admin and accessibility | pass | verify (0), ios (0) | axe on every page and the public page; iOS audits |
| E06 Regression | pass | verify (0), ios (0), matrix (0) | Upgrade from v0.5.0 in the matrix |

## v0.7 (docs/20)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| F01 Workflow conditions | pass | verify (0) | — |
| F02 Notification rules | pass | verify (0), ios (0) | — |
| F03 Two-factor policy | pass | verify (0), ios (0) | Now by how the session signed in (ADR 0066, ID-1); journeys updated in V9-6 |
| F04 CSV | pass (Linear preset: step 12) | verify (0) | Linear preset unverified against a real export: a note, not part of the gate's required result |
| F05 Client refinements | pass | verify (0), ios (0) | — |
| F06 Regression | pass | verify (0), ios (0), plugin (0), matrix (0) | Upgrade from v0.6.0 in the matrix |

## v0.8 (docs/21)

| Gate | Result | Commands (exit) | Evidence and notes |
|---|---|---|---|
| H01 Checklist progress | pass | verify (0), ios (0) | — |
| H02 References | pass | verify (0), ios (0) | Plus I01 |
| H03 Board background images | pass | verify (0), ios (0) | — |
| H04 App Intents | pass | ios (0) | `V08Tests`, `V08UITests` |
| H05 Upgrades | pass | verify (0), upgrade (0), matrix (0) | Matrix: v0.1.0 (Atlas) 18→51, 3d15abf 18→51, 852bc16 23→51, v0.3.0 28→51, v0.4.0 34→51, v0.5.0 38→51, v0.6.0 42→51, v0.7.0 48→51, v0.8.0 50→51, all PASS |
| H06 Rollback and recovery | pass / blocked (operator DR repeat: step 10) | rollback (0), xarch (0), restore (0) | Agent DR exercise in v0.8 (RTO 13 s) |
| H07 Support and compatibility | pass | oci (0), ios (0) | COMPATIBILITY lists v0.8.0 among the upgrade sources |
| H08 Regression | pass | verify (0), ios (0), plugin (0) | — |

## v0.9 (docs/22)

| Gate | Result | Evidence |
|---|---|---|
| I01 References kept | pass | `TestUnreadableReferencesSurviveSave`, `TestReferencesBeyondTheWriteLimit` (ADR 0064) in verify. The planned web journey was not added; the server tests cover the behaviour and the client sends the placeholder it received |
| I02 Gate matrix | pass (no fail; every blocked part names a runbook step or an existing waiver) | This file |
| I03 Performance | pass | p95 event delivery 268.3 ms, create 88.4, get 8.1, list 8.8, update 95.0, search 149.3; 1900 events, 0 errors; peak memory 237.6 MiB (app 37.4, database 200.2) within 1 GB limits, against the 1/2 GB targets |
| I04 Security | pass | `docs/evidence/v0.9/security-review.md`: 0 critical, 0 high; 4 medium (3 fixed, FS-1 accepted), 14 low (12 fixed, ID-3 and ID-6 accepted), 15 info; ADR 0065 lists every accepted finding for operator review |
| I05 Operator steps | pass | `docs/evidence/v0.9/operator-steps.md`, 14 steps |
| I06 Regression and upgrades | pass | verify (includes `make test-e2e`), ios, plugin, matrix, rollback, xarch, smoke, restore, scan, oci; plus upgrade, mcp, oidc, ollama |
| — Release gate script | pass | gate (0); the `release-gate` workflow needs the Actions policy (step 1) |
