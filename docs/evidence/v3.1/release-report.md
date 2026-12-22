# Schoty v3.1.0 — release report

Date: 2026-12-20. Prepared by Claude Code. The operator asked in chat on 2026-12-20 for a release to `main`, merged once
checks pass, then the production update. That authorizes the `release/3.1.0` branch, its pull request into `main` and
its merge, the `v3.1.0` tag and GitHub release, and the upgrade of the production stack. No iOS work (freeze, AGENTS.md).

## Scope

Everything on `develop` since v3.0.1 (`f43dff3`):

- One design language: UX modernization of the web app (ADR 0133) (#55)
- Issue view: show what can be changed, and group the column (ADR 0161) (#63)
- Issue rows: group the title with its labels, mark where groups start, centre the list (#62)
- Board: say why a card cannot move to a column (#57)
- Agents: lead the run page with the outcome, not the bookkeeping (#58)
- Agent PRs describe the change: the agent's summary leads the body (#54)
- Realtime: always close a revoked stream with 4403 (#61)
- Foldable sizes: more board on short screens, and seven layout fixes (#65)
- Small and mid-width screens: their own layouts (ADR 0162) (#66)
- QA: version-neutral release test plan and a reproducible seed kit (#56); dev deploys seed QA data (#64)
- The 3.1.0 QA fixes recorded in docs/STATUS.md ("3.1.0 QA fixes"), including restore of custom field values (A12-1)

See docs/29-v3.1.md and docs/COMPATIBILITY.md (v3.1.0).

## Build identity

| Item | Value |
|---|---|
| Base | `develop` `45aab82` (#66 squash-merged 2026-12-20) |
| Versions | Server and Compose image 3.1.0 (`SCHOTY_VERSION` in `Taskfile.yml`, `compose.yaml`; checked by `compose-smoke`), `apps/web` 3.1.0. iOS stays 2.0.0 (freeze) |
| Migrations | `00001` … `00096`, plus `00141_git_link_dismissals` (new table only) |
| Contract | `/api/v2`, additive changes only (COMPATIBILITY) |
| Agent adapter | unchanged since `e5cd2f1` (#54) |

## Gates

| Gate | Command | Result |
|---|---|---|
| CI on `develop` | GitHub `ci` (`backend-web`: generate, lint, unit, build, integration, compose-smoke, restore, scan) and `image` on #65 and #66 | PASS |
| Web unit, lint, typecheck | `pnpm test`, `pnpm lint`, `pnpm typecheck` in `apps/web` at `45aab82` | PASS (190 tests) |
| Upgrade from the running production version | `SCHOTY_UPGRADE_FROM=v3.0.0 deploy/upgrade-test.sh` | PASS: schema 96 → 141; 4 not-ready readiness samples (0.5 s apart, about 2 s) during the in-place upgrade; the old image refuses the upgraded schema; an old backup restores into a clean new install |
| Rollback | `SCHOTY_ROLLBACK_FROM=v3.0.1 deploy/rollback-test.sh` | PASS: both images refuse the half-upgraded database; restoring the pre-upgrade backup with v3.0.1 took 19 s |
| Restore | `deploy/restore-drill.sh` (custom field value included) | PASS: restore 4 s; age-encrypted archive refused without the identity |
| Layout QA at foldable sizes | 48 pages × 1000×540, 703×880, 393×660 × light/dark, touch emulation, axe | PASS after #65/#66: no page wider than the device, no axe violations, no console errors. This held for those 48 pages at the time; the wider QA of 2026-12-22 found pages and dialogs, not among them, that overflowed or failed axe (fixed after this release) |
| Dev | Woodpecker pipeline 28: deploy `45aab82` to kanban-dev, seed | PASS (`3.1.0-dev+45aab82f`) |
| Release QA plan re-run on the candidate | `qa/schoty-release-qa-plan.md` (17 agents, one Docker instance each) | NOT RUN: beyond this host's memory; the 3.1.0 QA run 419a3f8a findings were fixed before (STATUS "3.1.0 QA fixes") |

The drills ran on claudebox (Docker 29.9.2, 4 CPU, 7.8 GB). `go tool age-keygen` and `rsync` ran through local shims
(the Go 1.27.5 image; a `tar` copy), as the host has neither installed.

## Production upgrade

Production runs 3.0.0 (Komodo stack `schoty` on lostcoast). The jump to 3.1.0 crosses the new migration, so the 3.0.x
image refuses the upgraded database: a rollback restores the pre-upgrade backup onto a clean 3.0.x installation (INSTALL
"Upgrades"). The upgrade follows INSTALL: a `pre-upgrade-<date>` archive taken with `--output` (outside retention),
verified and copied off the host, then the image set to `ghcr.io/masonbesmer/schoty:3.1.0` and the stack redeployed.
