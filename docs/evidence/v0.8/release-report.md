# Schoty v0.8.0 — release report

Date: 2026-12-05. Prepared by Claude Code (docs/21-v0.8.md, task V8-7). Built by a lead agent with one implementer subagent per task, a separate reviewer subagent per task, and separate security reviewers of the new server and client surfaces before release, per docs/13. The roadmap binding v0.9 and v1.0 is docs/19-roadmap-1.0.md.

**Verdict: v0.8 acceptance passed (H01–H08), with the gaps noted below.** Checklist progress, cross-project references and "Referenced by", uploaded board background images, App Intents, upgrade refusals and the Atlas path, the upgrade matrix from every release, rollback and cross-architecture restore drills, SBOM and checksums, and the support and compatibility documents are verified against real PostgreSQL, disposable Compose stacks, Playwright with axe and the iPhone Duo simulator. Every release command below exited 0 on the first run on the release commit. Pushing, the pull request into `main`, the merge and the `v0.8.0` tag are done by the lead under the operator's authorization for v0.8.

## Scope delivered

| Task | Delivered | On `develop` |
|---|---|---|
| V8-0 Plan | docs/21-v0.8.md; docs/19 note that `v0.2.0` was never tagged | `74d13c7` |
| V8-1 Checklist progress and references (server) | Generated checklist columns from the description; `issue_references` maintained in the write transaction and rebuilt on organization import; read-only `title`/`statusName`/`statusCategory` on readable `issueRef` nodes; `GET …/issues/{issue}/referenced-by` (ADR 0060, migration 00049) | `08c228b` |
| V8-3 Upgrades, rollback, recovery, SBOM | Startup/`migrate` refusals (newer, unknown, gap, Atlas, older than v0.1); `schoty admin migrate-atlas`; `schoty admin upgrade check`; `make test-upgrade-matrix`, `test-rollback`, `test-restore-cross-arch`, `image-oci`; `image` CI workflow (ADR 0062) | `6a9c663`, `45530fb` |
| V8-6 Support and compatibility, DR exercise | docs/SUPPORT.md, docs/COMPATIBILITY.md, INSTALL links and drills, docs/evidence/v0.8/dr-exercise.md (RTO 13 s) | `3796b26` |
| V8-2 Board background images (server) | `ViewDisplay.backgroundImage`; upload/serve/delete stored as view-owned attachment rows; content sniffing, 5 MiB, 4096 px, quota, cleanup, export/import, backup (ADR 0061, migration 00050) | `a7ad245` |
| V8-7 Security review (server) | V88-F1…F4 fixed | `c06a02e` |
| V8-4 Web | Checklist progress, reference chips, Referenced by, background image upload with scrim; axe | `5dcc6c5` |
| V8-7 Docs | INSTALL: background images, checklists and references, App Intents; docs/19 v0.9 carry-overs | `605cba0` |
| V8-5 iOS | Checklist progress, references and Referenced by, board image, App Intents and App Shortcuts, "server is newer" state (ADR 0063); client security review fixes V88-I1…I5 | `9d41c7f` |
| V8-7 Release checks | This report and STATUS | `release/0.8.0` |

## Build identity

| Item | Value |
|---|---|
| Branch | `release/0.8.0` from `develop` at `9d41c7f`, plus the report and STATUS commit |
| Commit tested | `9d41c7f` for every command below |
| Toolchain | Go 1.27.4, Node 26.14.0, pnpm 11.10.0, Xcode 27.2 (27B52), iPhone Duo simulator iOS 27.2, Docker 29.10.1, Compose v5.8.1 |
| Migration range | `00001` … `00050`; from the v0.7.0 schema (`00048`) v0.8 adds 00049 checklists and references (rewrites `issues`: stored generated columns, exclusive lock, time proportional to the number of issues) and 00050 view background images |
| ADRs | New: 0060 checklist progress and references, 0061 board background images, 0062 upgrade paths and refusals, 0063 iOS App Intents and newer server values |
| New commands | `schoty admin upgrade check`, `schoty admin migrate-atlas`; make targets `test-upgrade-matrix`, `test-rollback`, `test-restore-cross-arch`, `image-oci` |
| Dependencies | New: `golang.org/x/image` v0.48.0 (WebP dimensions; side effect: WebP issue attachments record `image/webp`, still served as downloads) |
| Versions | Unchanged, as in earlier releases: the server version comes from the image build argument, `MARKETING_VERSION` stays 0.1.0 and `apps/web` 0.0.1 (set at v1.0, docs/19) |

## Test commands

Each command ran once, in this order, on `9d41c7f`, with no other test using the machine.

| Command | Exit | Time | Result |
|---|---|---|---|
| `make verify` | 0 | 538 s | check-generated; lint; unit (Go packages ok; TS SDK 20; editor 34 passed, 3 skipped; plugin SDK 81; web 53); contract (Go ok, TS 20, Swift 21); integration 394 passed (including subtests), 0 failed, 0 skipped; `make test-agent`; browser E2E 55 passed (v0.8 journeys 3); `make test-ios` iPhone Duo iOS 27.2, 114 tests: 67 passed, 0 failed, 47 skipped without a product server; build |
| `SCHOTY_AUTH_PORT=18181 SCHOTY_FAKEGIT_PORT=18190 make test-ios-product` | 0 | 1,672 s | 114 tests: 110 passed, 0 failed, 4 opt-in skips; web/iOS editor round trip 3/3 |
| `make test-plugin` | 0 | 15 s | install, signed webhook → comment, unsigned/mis-signed/stale/replayed/malformed refused, uninstall |
| `SCHOTY_UPGRADE_FROM=v0.7.0 make test-upgrade` | 0 | 39 s | v0.7.0 (tag object resolved to `8c5f108` by the script) schema 48 → 50 in place; old image refuses the new schema; old backup restores into a clean new install |
| `make test-upgrade-matrix` | 0 | 347 s | v0.1.0 Atlas 18 → 50 (through `migrate-atlas`), `3d15abf` 18 → 50, `852bc16` (v0.2) 23 → 50, v0.3.0 28 → 50, v0.4.0 34 → 50, v0.5.0 38 → 50, v0.6.0 42 → 50, v0.7.0 48 → 50: all PASS, each with `upgrade check` reporting supported |
| `make test-rollback` | 0 | 41 s | v0.7.0 → failing test migration: both images refuse; pre-upgrade backup restored with v0.7.0; data and attachment checksum verified |
| `make test-restore-cross-arch` | 0 | 65 s | backup from the `linux/arm64` image restored on `linux/amd64` and back; checksums verified |
| `make compose-smoke` | 0 | 25 s | fresh install, guarded setup, restart |
| `make test-restore` | 0 | 29 s | backup, verify, clean-instance restore |
| `make scan` | 0 | 3 s | govulncheck (server and adapter): no vulnerabilities; pnpm audit: no known vulnerabilities |
| `make image-oci` | 0 | 42 s | `linux/amd64` + `linux/arm64` OCI archive with SPDX SBOM per platform and provenance; `SHA256SUMS` verifies |

## Acceptance

| Gate | Evidence |
|---|---|
| H01 Checklist progress | `TestChecklistCounting` (nested, empty, malformed on PostgreSQL), counts after create, edit, template, MCP update, board cards, dashboard `view_list`, migration backfill; web "tick a task item" journey; iOS progress UI test |
| H02 References | Reference attribute and `referenced-by` integration tests (readable vs unreadable/trashed/no-access identical, client attributes never stored including templates, comment deletion, other organization and unreadable 404, `issues:read` token, archive round trip and rebuild); web chip and Referenced by journey (owner vs viewer without access); iOS references UI test |
| H03 Board background images | `TestViewBackgroundImages`, `TestViewBackgroundMigration` (types by content, SVG/HTML refused, size and dimensions, `nosniff`, `private, no-store`, CSP, view scopes, non-editor 403, other organization 404, quota, `If-Match`, cleanup, public boards, export/import with sniffed type, backup, token refused, issue routes refuse view images); web upload/preset/remove journey; iOS image board UI and audit |
| H04 App Intents | `V08Tests` (perform paths, unreadable key neutral, no account refused, confirmation before create, stable idempotency key, unlocked device required) and `V08UITests` through AppIntentsTesting |
| H05 Upgrades | `TestCheckUpgrade`, `TestKnownMatchesEmbeddedMigrations`; `make test-upgrade-matrix`; `make test-upgrade` |
| H06 Rollback and recovery | `make test-rollback`, `make test-restore-cross-arch`, `make test-restore`; manual DR exercise docs/evidence/v0.8/dr-exercise.md (agent-run, RTO 13 s) |
| H07 Support and compatibility | docs/SUPPORT.md, docs/COMPATIBILITY.md (reviewed against the code); `image` workflow and `make image-oci` (SBOM, checksums); iOS "server is newer" state (ADR 0063, unit and UI tests) |
| H08 Regression | `make verify` (includes `make test-e2e` and `make test-ios`), `make test-ios-product`, `make test-plugin`, `make compose-smoke`, `make test-restore`, `make scan` |

## Security review

Per-task reviews found no critical or high issues; their findings were fixed before merge (STATUS "Review fixes" under V8-1 … V8-6). The independent v0.8 reviews:

| ID | Severity | Finding | State |
|---|---|---|---|
| V88-F1 | low | Background image responses cacheable (`private` overrode `no-store`) | Fixed: `private, no-store` |
| V88-F2 | low | `image` workflow checkout kept the token in `.git/config` while running PR code | Fixed: `persist-credentials: false` |
| V88-F3 | low | Atlas detection broad enough that a future function mentioning "atlas" could block startup | Fixed: exact settings, name prefix and role; unit test over shipped migrations; only client backends counted |
| V88-F4 | low | `migrate-atlas` rewrote every jsonb column, including audit and user text | Fixed: only image `src` in description, comment and revision bodies |
| V88-I1 | medium | App Intents could run on a locked device | Fixed: `.requiresAuthentication` |
| V88-I2 | medium/low | Idempotency key only per intent instance | Documented in ADR 0063 |
| V88-I3 | low | Keychain and other-installation failures reached Shortcuts raw | Fixed: mapped to intent failures |
| V88-I4 | low | Typed text "Unavailable reference" renders as the neutral chip | Accepted, documented (cosmetic, reveals nothing) |
| V88-I5 | low | Full-size background image decode, unbounded cache | Fixed: ImageIO downsampling, 48 MiB `NSCache` |

Reviewed and clean: reference resolution and backlinks (no leak by shape, count, cursor or ordering; markdown, AI, agents and webhooks render only keys), checklist counts only in authenticated issue responses, background image upload/serve/lifecycle, migrations 00049/00050 (RLS, grants, no definer functions, down migrations), upgrade refusals and `upgrade check`, drills, CI workflow pins and permissions, Keychain-only credentials for intents, web chip and URL building.

## Remaining defects and notes

- **Browser E2E timing.** During V8-4 development, full `make test-e2e` runs failed several times on older timing-sensitive journeys (the known stale-card race after a drag, and the v0.7 pickers journey) while the iOS suite loaded the machine; the pickers journey now waits for the label option and the saved issue (`b6058e3`, test only). The release run passed 55/55 on the first try without parallel load. The pickers failures began after "Referenced by" added a request to issue detail; the cause is not proven to be load only.
- **Pre-existing, for v0.9:** an editor who cannot read a referenced issue and saves the document replaces that reference with the text "Unavailable reference" (added to docs/19).
- The DR exercise was run by the agent from INSTALL on the recorded Mac with an unencrypted archive; an operator repeat with an encrypted off-site archive is a v0.9 operator item (docs/19).
- Atlas `v0.1.0` installs: after `migrate-atlas` everyone signs in again; Atlas-made archives restore only with the Atlas image and are not pruned (INSTALL).
- `make test-upgrade` without `SCHOTY_UPGRADE_FROM` picks the parent of the newest migration commit; the release used `v0.7.0` explicitly.
- App Intents take a project key (no project picker) and act on the last-opened account and organization.
- Compose builds report `version: dev` (no build argument); SUPPORT asks for `git describe` instead.
- The Linear CSV preset is still unverified against a real Linear export (v0.7 note).
- Carried, unchanged (docs/19 assigns them to v0.9 operator steps): real APNs and device push/widget/Live Activity runs; a plugin on a public HTTPS host; screen-reader pass; live issue-to-PR and live GitLab evidence; Pi-class hardware; iOS 26 runtime; in-process rate limits per replica.

## Next version

v0.9 (docs/19, plan docs/22): release candidate and feature freeze; every gate of docs/11 and docs/14–docs/21 on one build; M20 latency and concurrency; independent full-product security review; operator-dependent checks; the v0.8 carry-overs listed above.
