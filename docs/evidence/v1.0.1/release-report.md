# Schoty v1.0.1 — release report

Date: 2026-12-06. Prepared by Claude Code (docs/24-v1.0.1.md, task V101-4) as lead agent with an implementer subagent for V101-2 and an independent reviewer for V101-1 and V101-2 (docs/13).

**Verdict: v1.0.1 ready to release.** Release candidate `cb0a424` (`release/1.0.1` = `develop`) ran every release command once, in order; all 16 exited 0. K02–K04 pass; K01 (published, signed images) is recorded after the tag in docs/STATUS.md, since the images are built by the `publish-image` workflow from the tag.

## Scope delivered

| Task | Delivered | On `develop` |
|---|---|---|
| V101-0 Plan | docs/24-v1.0.1.md | `fa07a7a` |
| V101-1 Signed published images (CL-7) | `.github/workflows/publish-image.yml`; ADR 0070; INSTALL (pull, `cosign verify`, `verify-attestation`, offline), `.env.example`, `compose.yaml`, SECURITY, README, docs/09; CL-7 fixed in v1.0.1 (security review, ADR 0062, ADR 0065, sign-off item 7.1); review fixes `7dab267` | `2c01765` |
| V101-2 Accessibility support scope | ADR 0071 (operator decision 2026-12-06: no official support for assistive screen-reading software, every reference removed); spec, ADRs 0003, 0024, 0026, roadmap, M18, runbook step 2 removed (numbering kept), gate matrices, sign-off item 4.2, HANDOFF, STATUS, two iOS code comments; accessibility attributes in code unchanged; review fixes `cc418d4` | `aa7c7b0` |
| V101-3 Versions | 1.0.1 for the server build, Compose image and web package; COMPATIBILITY, SUPPORT; `v1.0.0` in the upgrade matrix. iOS stays 1.0.0 (build 100): only comments changed there | `b9e58c6` |

## Build identity

| Item | Value |
|---|---|
| Commit tested | `cb0a424` for every command below |
| Toolchain | as v1.0: Go 1.27.4, Node 26.14.0, pnpm 11.10.0, Xcode 27.2, iPhone Duo simulator iOS 27.2, Docker 29.10.1, Compose v5.8.1; Apple M4 |
| Migrations | `00001` … `00052`, none added |
| ADRs | New: 0070 signed published images, 0071 accessibility support scope. Changed: 0003, 0024, 0026, 0062, 0065 |
| Versions | Server and Compose image 1.0.1 (`/api/v1/health` → `1.0.1`), `apps/web` 1.0.1, iOS 1.0.0 (100). `make image-oci` on the untagged commit reports `1.0.0-15-gcb0a424`; the published image takes `1.0.1` from the tag |

## Test commands

Each command ran once, in this order, on `cb0a424` (logs `.build/rc101` on the release host, not committed).

| Command | Exit | Time | Result |
|---|---|---|---|
| `make verify` | 0 | 552 s | check-generated; lint; unit (TS SDK 20; editor 34 passed, 3 skipped; plugin SDK 81; web 53); contract; `check-licenses`; integration and agent: 423 Go tests passed, 0 failed, 0 skipped; browser E2E 55 passed; `make test-ios` iPhone Duo iOS 27.2, 118 tests: 70 passed, 0 failed, 48 skipped without a product server; build |
| `SCHOTY_AUTH_PORT=18181 SCHOTY_FAKEGIT_PORT=18190 make test-ios-product` | 0 | 1,696 s | 118 tests: 113 passed, 0 failed, 5 skipped; editor round trip 3/3 |
| `make test-plugin` | 0 | 15 s | install, signed webhook, refusals, uninstall |
| `SCHOTY_UPGRADE_FROM=v1.0.0 make test-upgrade` | 0 | 49 s | v1.0.0 (tag object `5d581c0`) → `cb0a424`, schema 52 → 52 |
| `make test-upgrade-matrix` | 0 | 473 s | v0.1.0 Atlas, `3d15abf`, `852bc16`, v0.3.0 … v0.9.0, v1.0.0 → 52: all PASS |
| `make test-rollback` | 0 | 37 s | failing migration refused; pre-upgrade backup restored with the previous image |
| `make test-restore-cross-arch` | 0 | 44 s | arm64 backup restored on amd64 and back |
| `make compose-smoke` | 0 | 28 s | fresh install; `app` without owner setting or secret; health `{"status":"ok","version":"1.0.1"}`; backup by the worker |
| `make test-restore` | 0 | 32 s | backup, verify, refusal beside a connected worker, clean-instance restore |
| `make scan` | 0 | 3 s | govulncheck: no vulnerabilities; pnpm audit: none known |
| `make image-oci` | 0 | 45 s | amd64 + arm64 OCI archive, SPDX SBOM per platform, provenance, `SHA256SUMS` |
| `SCHOTY_PERF_HOST=10.1.100.61 make test-perf` | 0 | 204 s | within limits (2 CPU, 1 GiB); peak memory app 47 MiB, db 222 MiB |
| `make test-mcp-client` | 0 | 21 s | 12 tools, scopes |
| `make test-oidc` | 0 | 74 s | local Authentik: sign-in, linking, refusals |
| `make test-ollama-live` | 0 | 32 s | local Ollama through the provider client |
| `sh .github/release-gate.sh release/1.0.1 masonbesmer/schoty masonbesmer/schoty cb0a424… refs/heads/develop` | 0 | 0 s | "release/1.0.1 (cb0a424…) is fully contained in develop" |

Not run for v1.0.1: the unsigned iOS archive (iOS code unchanged apart from two comments; the v1.0.0 build was archived and uploaded to TestFlight by the orchestrator session).

## Acceptance

| Gate | Result |
|---|---|
| K01 Signed published images | after the tag: `publish-image` runs for `v1.0.1` and `v1.0.0`, `cosign verify` (docs/STATUS.md, V101-4). Before release: local dry run of the workflow's build, push, sign, attest and verify steps against a local registry with a throwaway key → all 0 |
| K02 Accessibility support scope | pass: the case-insensitive grep for the four removed terms matches 13 times on 10 lines, all in 8 shipped release reports (g5 2, v0.2 1, v0.5 1, v0.6 1, v0.7 1, v0.8 1, v0.9 2, v1.0 1), unchanged; ADR 0071; no accessibility attribute changed in code |
| K03 Versions | pass for the Compose build (`1.0.1`); published image after the tag |
| K04 Release commands | pass: all 16 exit 0 on `cb0a424` |
| M, A–J | unchanged from v1.0 (docs/evidence/v1.0/gate-matrix.md); M18 now passes without its live part (step 2 removed by ADR 0071) |

## Operator items

- **GHCR package visibility.** The first push creates `ghcr.io/masonbesmer/schoty` as a private package. Anonymous pulls and verification need the operator to set it public once (Package settings › Change visibility).
- App Store submission, the remaining runbook steps and the other v1.0 waivers are unchanged. TestFlight internal build 1.0.0 (100) uploaded 2026-12-06 by the orchestrator session; App Store submission still waived.
