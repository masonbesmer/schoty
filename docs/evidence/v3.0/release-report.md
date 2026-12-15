# Schoty v3.0.0 — release report

Date: 2026-12-15. Prepared by Claude Code. The operator asked for the release in chat: "Release develop as Schoty v3.0.0", after merging PR #47. That authorizes the `release/3.0.0` branch, its merge into `develop` and `main`, the `v3.0.0` tag, the image publish the tag starts, and the GitHub release. No iOS work (freeze, AGENTS.md).

**Verdict: released from `develop` at `cd311dd` plus the release commits on `release/3.0.0`.**

## Why 3.0

v3.0.0 is the first release after v2.0.0. v2.1.0 was prepared (docs/evidence/v2.1/release-report.md) but never tagged; its web changes ship here. Between 2.0 and 3.0 the server tightened several `/api/v2` requests without the deprecation period COMPATIBILITY asks for within a major version (ADRs 0098, 0102, 0120, 0122, 0127 and the QA fix batches). The operator chose 3.0.0; COMPATIBILITY "Schoty 3.0" lists the tightenings. The API path stays `/api/v2` and plugin manifest `apiVersion` stays 2.

## Scope

ADRs 0084–0131 (0101, 0107, 0124, 0126, 0128 and 0130 are not used), merged into `develop` since v2.0.0 (38 commits, the last PR #47): the quiet layout and the board, issue view, New issue dialog and navigator redesigns (0084–0092); open transitions, status history, code blocks, display time zone, the Canceled column (0093–0097); and the fixes and proposals of the three QA runs of 2026-12-14 and 2026-12-15 (0098–0131). docs/STATUS.md holds each slice's evidence; docs/IOS-DEBT.md lists every server change the frozen iOS app has not caught up with.

## Build identity

| Item | Value |
|---|---|
| Base | `develop` `cd311dd` (PR #47 squash-merged 2026-12-15) |
| Versions | Server and Compose image 3.0.0 (`SCHOTY_VERSION` default in `Taskfile.yml` and `compose.yaml`, checked by `compose-smoke`), `apps/web` 3.0.0. iOS stays 2.0.0 (200): no iOS build (freeze) |
| Migrations | `00001` … `00096`; 3.0 adds `00064`–`00096` (14 files). `00072` and `00086` rename case-insensitive duplicate milestone and custom field names to "name (2)" |
| Contract | `/api/v2`; additions plus the tightenings listed in COMPATIBILITY "Schoty 3.0" |
| Toolchain (this host) | Windows 11, Git Bash, Go 1.27.5, Node 26.15.0, Docker 29.10.1, Compose 5.8.1 |

## Gates

| Gate | Command | Result |
|---|---|---|
| CI on `develop` `cd311dd` | GitHub `ci` (lint, unit, build, Go integration, `compose-smoke`, `test-restore`, scan) and `image` | `image` success; `ci` see the release PR's checks |
| CI on the release branch | GitHub `ci` and `image` on the `release/3.0.0` pull requests (versions 3.0.0, so `compose-smoke` checks `/api/v2/health` → `3.0.0`) | see the pull requests |
| Upgrade from v2.0.0 | `SCHOTY_UPGRADE_FROM=v2.0.0 ./deploy/upgrade-test.sh` on `8907a81` | **exit 0**: `test-upgrade: PASS (from 5e1220c, schema 63 -> 96)` (`5e1220c` is the `v2.0.0` tag object). Upgrade check reported the jump supported; in-place upgrade (readiness 12 ready, 2 not ready samples 0.5 s apart while `migrate` ran); API backup run by the worker; the 2.0.0 image refused schema 96; the 2.0.0 backup restored into a clean 3.0 install with the issue and the attachment checksum intact |
| Full suites | Go integration (400 tests), Playwright (141), test-plugin, test-oidc, test-agent, test-upgrade from `9582543` and `f4ac735` | run on the QA fix integration branches of 2026-12-15 (docs/STATUS.md), not rerun for this release: the release commits change only version strings and docs |

Environment notes, honestly: `deploy/upgrade-test.sh` needed three changes to the environment (not the script) to run under Git Bash on Windows: a `shasum` shim calling `sha256sum`, and `MSYS2_ARG_CONV_EXCL="/usr/local;/var/lib;/restore;<work>/restore:"` so Git Bash does not rewrite container paths (`/usr/local/bin/schoty`, `/restore/…`) and the restore bind mount. The first five attempts failed on those (exit 127, 1, 1, 23, then fixed); none reached the product. The upgrade matrix (all 15 sources) was not run; older releases upgrade to 3.0 by the same rules as to 2.0.

## Known limits

- iOS: no 3.0 build. iOS 2.0.0 (200) works against a 3.0 server with the 2.0 layout and without the 3.0 web features (docs/IOS-DEBT.md). The Swift SDK is not regenerated.
- macOS screenshot baselines for the board (`visual.spec.ts`) are not refreshed after the card and lane changes (STATUS, QA fix run 2).
- `test-upgrade-matrix` and `test-rollback` were not rerun for 3.0.

## Release notes

The GitHub release `v3.0.0` carries the notes: compatibility changes, upgrade steps, what is new, operations and iOS.
