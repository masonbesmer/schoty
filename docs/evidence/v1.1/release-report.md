# Schoty v1.1.0 — release report

Date: 2026-12-06. Prepared by Claude Code (docs/25-v1.1.md, task V11-1). The operator approved the release on 2026-12-06: "Yes, release v1.1".

**Verdict: v1.1.0 ready to release.** Release candidate 2 (`065e1f3`, `release/1.1.0` = `develop`) ran every release command once, in order. All 16, plus the unsigned iOS archive, exited 0. L01–L03 pass.

Release candidate 1 (`8035758`) failed two commands:
- `make test-ios-product` failed in `V05UITests.testDashboardRenders`. XCTest could not tell whether a dashboard widget row was hittable ("Activation point invalid") once the taller v1.1 issue rows left it partly off screen. The test now scrolls until the row exists; it checks presence, not taps (`065e1f3`). The app was not changed.
- `make test-restore` could not bind port 18090, because a local Schoty stack on the release host already uses it. RC2 ran the drill on ports 18290 and 18291 (`SCHOTY_DRILL_PORT_A/B`). The product was not changed.

## Scope delivered

| Task | Delivered | On `develop` |
|---|---|---|
| V11-0 Jira-style web design | ADR 0072; docs/06; styles.css tokens and components, Blue accent pair, status lozenges and priority glyphs, project breadcrumb, view bar, card key at the foot, centered login card; refreshed visual baselines | `5cf15ad` |
| V11-0b Jira-style iOS design | Asset colors, Theme.swift, board columns and cards, issue rows, sidebar key chips; ADR 0072 iOS section | `ec70b72` |
| V11-1 Release | Versions 1.1.0 (iOS build 101); v1.0.1 in the upgrade matrix; COMPATIBILITY, SUPPORT; dashboard UI test fix; this report | `8035758`, `065e1f3` |

`develop` also carries the approved v1.2 plan (docs/26-v1.2.md, ADR 0073, `6a7db02`). It is docs only and changes no behavior.

## Build identity

| Item | Value |
|---|---|
| Commit tested | `065e1f3` for every command below |
| Toolchain | Go 1.27.4, Node 26.14.0, pnpm 11.10.0, Xcode 27.2, iPhone Duo simulator iOS 27.2, Docker 29.10.1, Compose v5.8.1; Apple M4 |
| Migrations | `00001` … `00052`, none added |
| ADRs | New: 0072 (Jira-style web and iOS design); 0073 (v1.2 plan, no v1.1 effect) |
| Versions | Server and Compose image 1.1.0 (`/api/v1/health` → `1.1.0`), `apps/web` 1.1.0, iOS 1.1.0 (101). `make image-oci` on the untagged commit reports `1.0.1-6-g065e1f3`; the published image takes `1.1.0` from the tag |

## Test commands

Each command ran once, in this order, on `065e1f3`, with `SCHOTY_AUTH_PORT=18181 SCHOTY_FAKEGIT_PORT=18190` and the iPhone Duo iOS 27.2 simulator. Logs are in `.build/rc110` on the release host, not committed.

| Command | Exit | Time | Result |
|---|---|---|---|
| `make verify` | 0 | 482 s | check-generated; lint; unit (TS SDK 20; editor 34 passed, 3 skipped; plugin SDK 81; web 53); contract; `check-licenses`; integration and agent Go tests, 0 failed; browser E2E 55 passed; `make test-ios` 118 tests: 70 passed, 0 failed, 48 skipped without a product server; build |
| `make test-ios-product` | 0 | 1,781 s | 118 tests: 113 passed, 0 failed, 5 skipped; editor round trip 3/3 |
| `make test-plugin` | 0 | 16 s | install, signed webhook, refusals, uninstall |
| `SCHOTY_UPGRADE_FROM=v1.0.1 make test-upgrade` | 0 | 37 s | v1.0.1 (tag object `892b95b`) → `065e1f3`, schema 52 → 52 |
| `make test-upgrade-matrix` | 0 | 509 s | v0.1.0 Atlas, `3d15abf`, `852bc16`, v0.3.0 … v0.9.0, v1.0.0, v1.0.1 → 52: all PASS |
| `make test-rollback` | 0 | 32 s | failing migration refused; pre-upgrade backup restored with the previous image |
| `make test-restore-cross-arch` | 0 | 43 s | arm64 backup restored on amd64 and back |
| `make compose-smoke` | 0 | 27 s | fresh install; health `{"status":"ok","version":"1.1.0"}`; backup by the worker |
| `SCHOTY_DRILL_PORT_A=18290 SCHOTY_DRILL_PORT_B=18291 make test-restore` | 0 | 32 s | backup, verify, refusal beside a connected worker, clean-instance restore |
| `make scan` | 0 | 3 s | govulncheck: no vulnerabilities; pnpm audit: none known |
| `make image-oci` | 0 | 45 s | amd64 + arm64 OCI archive, SPDX SBOM per platform, provenance, `SHA256SUMS` |
| `SCHOTY_PERF_HOST=10.1.100.61 make test-perf` | 0 | 204 s | 10 users, 10 projects, 10k issues within 2 CPU / 1 GiB; 0 errors; peak memory app 24 MiB, db 203 MiB; event delivery p95 307 ms |
| `make test-mcp-client` | 0 | 21 s | 12 tools listed, `get_issue` returned the title |
| `make test-oidc` | 0 | 80 s | local Authentik: sign-in, linking, refusals |
| `make test-ollama-live` | 0 | 30 s | local Ollama through the provider client |
| `xcodebuild archive … -configuration Release -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO` | 0 | 102 s | archive 1.1.0 (101) |
| `sh .github/release-gate.sh release/1.1.0 masonbesmer/schoty masonbesmer/schoty 065e1f3… refs/heads/develop` | 0 | 0 s | "release/1.1.0 (065e1f3…) is fully contained in develop" |

## Acceptance

| Gate | Result |
|---|---|
| L01 Jira-style shell, board, issue panel and login | pass: visual baselines refreshed in V11-0 (light and dark) and passing in `make verify`; iOS screenshots in docs/evidence/v1.1/; no Atlassian assets in the repository |
| L02 Accessibility unchanged | pass: axe WCAG 2.2 AA in `make test-e2e` (inside `make verify`) reports zero violations in both themes; accent contrast test passes; iOS accessibility audits pass in `make test-ios-product` |
| L03 No behavior change | pass: the full browser suite passes with only the snapshot baselines changed in V11-0; the one test change in V11-1 (`testDashboardRenders`) adapts a scroll check to the taller rows and changes no product behavior |
| M, A–K | unchanged from v1.0.1 (docs/evidence/v1.0.1/release-report.md) |

## Operator items

- **Published images.** The `publish-image` workflow builds, signs and pushes `ghcr.io/masonbesmer/schoty:1.1.0`, `:1.1` and `:latest` from the tag. That result is recorded in docs/STATUS.md after the tag.
- **iOS.** Build 1.1.0 (101) is archived unsigned only. A TestFlight upload and App Store submission were not part of this release and stay with the operator.
