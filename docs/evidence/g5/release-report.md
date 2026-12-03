# Schoty v0.1.0 — MVP release report

Date: 2026-12-03. Prepared by Claude Code for operator review (docs/11-acceptance.md, "MVP release report").

**Verdict: G5 passed.** All 20 release checks (M01–M20) pass; M15, M17, and M18 pass under operator waivers. Tagging `v0.1.0` waits for operator authorization.

## Build identity

| Item | Value |
|---|---|
| Source commit | `0879197` (main) — code under test; this report adds docs only |
| Migration range | `00001_tenancy_foundation` … `00018_event_project_scope` |
| Image index (OCI, `schoty:v0.1.0`) | `sha256:4810ce06a17b9e495b2cdb34ddea2730193407150415a7cef62173cd6a203107` |
| linux/amd64 manifest | `sha256:0b1e96b3b307a45f4f3b1662e746df198193787189dc9d8791aa8431839c47a6` (10.2 MB compressed) |
| linux/arm64 manifest | `sha256:ea9767556d51162732ababb9801b81aee503b59d3eeaaeaf9b625e79bf8f6fed` (9.3 MB compressed) |
| Database image | `postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71` |

Image command: `docker buildx build --platform linux/amd64,linux/arm64 -f deploy/Dockerfile -t schoty:v0.1.0 --output type=oci,…` → exit 0. Not pushed to any registry.

## Toolchain and hardware

| Tool | Version |
|---|---|
| Host | Apple M4, macOS 27.3, 24 GB |
| Go | 1.27.4 |
| Node / pnpm | 26.13.1 / 11.10.0 |
| Docker | 29.9.3 (Buildx v0.38.1) |
| Xcode / Swift | 27.2 (27B52) / 6.4.2 |
| Physical device | iPhone Duo, iOS 27.3 |
| CI | GitHub Actions ubuntu-24.04 x86_64 and macos-26 (run 47020538017, all green) |

## Test commands (this tree, 2026-12-03)

| Command | Exit | Result |
|---|---|---|
| `make verify` | 0 | check-generated, lint, unit, contract, integration (136 passed, 0 skipped), browser E2E (16 passed, incl. 6 visual baselines), iOS simulator suite (all passed), build |
| `make scan` | 0 | govulncheck: no vulnerabilities; `pnpm audit` (all deps): none |

Recorded earlier in docs/STATUS.md, all exit 0: `make compose-smoke`, `make test-restore`, `make test-upgrade`, `make test-perf`, `make test-oidc`, `make test-github-live`, `make test-github-app-live`, `make test-ios-product` (iOS 26.4 and 27.2), `make test-ios-github`, `make test-e2e-github`.

## Acceptance

| Check | Result |
|---|---|
| M01–M14, M16, M19 | Pass |
| M15 Duo | Pass (waiver: iPhone Mirroring/resizing) |
| M17 Hosting | Pass (waiver: Pi-class hardware run) |
| M18 UX | Pass (waiver: manual web screen-reader pass) |
| M20 Performance | Pass on the recorded host |

Details and evidence per check: docs/STATUS.md, "G5 review".

## Performance (M20)

10 users, 10 projects, 10,000 issues, 2 vCPU / 1 GB limit, Apple M4 host. All p95 targets met; peak memory 221 MiB.

| Operation | p95 ms | Target |
|---|---|---|
| issue get | 5.8 | < 200 |
| issue list (50) | 7.0 | < 200 |
| issue create | 99.0 | < 200 |
| issue update | 104.9 | < 200 |
| search | 170.2 | < 500 |
| event delivery | 267.4 | < 500 |

## Security

- Independent four-reviewer pass (ADR 0033): 0 critical, 0 high; all 7 medium fixed with regression tests; lows fixed or accepted by design (existence oracles, operator-accepted).
- No credentials in `git log -p --all` or the working tree.
- Dependency scan clean (above).

## Remaining defects and unverified capabilities

- Not verified: Raspberry Pi-class hardware and its performance; iPhone Mirroring/window resizing on device; manual VoiceOver/NVDA pass on web; GitHub Enterprise Server; claimed https redirect for native sign-in (needs a public domain).
- Open web gaps: assignee and label pickers, person-field picker, organization role refresh without reload, LAN event latency measurement.
- Native gaps: no UI test drives the photo/file pickers; comment authors show as You/Member.
- Seen once, not reproduced: `admin.spec.ts` "Move START-2" strict-mode match.

## Install and recovery

- Install: docs/INSTALL.md (clean-clone install, LAN HTTPS, OIDC, GitHub App/PAT).
- Backup and restore: `schoty admin backup create` / `verify` / `restore`, drilled by `make test-restore`; age encryption and master-key handling in docs/INSTALL.md.
- Upgrade: `make test-upgrade` restores the previous version's archive into this tree.
