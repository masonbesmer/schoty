# Schoty v3.0.1 — release report

Date: 2026-12-16. Prepared by Claude Code. The operator asked in chat for a small v3.0.1 release so the `release-agent` workflow (ADR 0132) reaches `main` and can attach signed `schoty-agent` archives to v3.0.0 and later releases. That authorizes the `release/3.0.1` branch, its merge into `develop` and the pull request into `main`. Merging into `main` (a production deploy), the `v3.0.1` tag and the GitHub release are the operator's. No iOS work (freeze, AGENTS.md).

## Scope

One change since v3.0.0: PR #50 (`d08e968`), ADR 0132.

- `schoty-agent version`; `scripts/agent-dist.sh` and `task agent-dist` (reproducible archives for Linux and macOS, amd64 and arm64, with the self-hosted runner templates).
- `.github/workflows/release-agent.yml`: on a published vX.Y.Z release, or a dispatch from `main`, builds the archives, signs `SHA256SUMS` with cosign keyless, attests build provenance and uploads them to the release.
- Nightly: unsigned agent archives on each nightly prerelease; the IPA job runs only with the `ipa` input or `NIGHTLY_IPA=true` (off).
- INSTALL "Installing" (download, verify, install) and the self-hosted setup's step 3.

No server, API, schema, web or iOS change.

## Build identity

| Item | Value |
|---|---|
| Base | `develop` `d08e968` (PR #50 squash-merged 2026-12-16) |
| Versions | Server and Compose image 3.0.1 (`SCHOTY_VERSION` default in `Taskfile.yml` and `compose.yaml`, checked by `compose-smoke`), `apps/web` 3.0.1. iOS stays 2.0.0 (200) |
| Migrations | `00001` … `00096`, unchanged since 3.0.0 |
| Contract | `/api/v2`, unchanged since 3.0.0 |

## Gates

| Gate | Command | Result |
|---|---|---|
| Agent adapter | `gofmt -l`, `go vet ./...`, `go test -short ./...` in `apps/agent` (Go 1.27.5) | PASS on PR #50 |
| Archives | `scripts/agent-dist.sh 0.0.0-test` twice | identical `SHA256SUMS`; static linux/amd64 binary prints its version |
| Nightly on `d08e968` | GitHub `nightly` run 49717263551 | success: `image`, `agent`, `release`; `ipa` skipped. `nightly-d08e968` carries the four archives and `SHA256SUMS`; the linux/amd64 archive verified with `sha256sum -c` and prints `schoty-agent nightly-d08e968` |
| CI on `develop` and the release branch | GitHub `ci` and `image` (versions 3.0.1, so `compose-smoke` checks `/api/v2/health` → `3.0.1`) | see the pull requests |
| Upgrade | — | not run: no migrations or server code since 3.0.0 |

## After the merge into `main` (operator)

1. Signed tag `v3.0.1` on the merge commit; its push runs `publish-image` (`ghcr.io/masonbesmer/schoty:3.0.1`, `:3.0`, `:latest`).
2. Publish the GitHub release `v3.0.1`: `release-agent` attaches the signed archives (first use of the `release` trigger the operator allowed on 2026-12-16).
3. Dispatch `release-agent` from `main` with `ref: v3.0.0` to backfill v3.0.0.

## Release notes

Schoty 3.0.1 adds prebuilt, signed `schoty-agent` archives to releases (Linux and macOS, amd64 and arm64), including the self-hosted runner wrapper and Stop hook templates, and `schoty-agent version`. Install with INSTALL "Agent adapter" › "Installing". No server, API or schema changes; upgrade from 3.0.0 by replacing the image.
