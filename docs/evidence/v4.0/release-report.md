# Schoty v4.0.0 — release report

Date: 2026-12-23. Prepared by Claude Code. The operator decided in chat on 2026-12-23 that the release is 4.0.0 with the API
at version 4 ("4.0.0, open the PR. Jump to api version 4 to match the major version."), and then asked: "merge it and run
the release". That authorizes the merge of #80, the `release/4.0.0` branch, its pull request into `main` and its merge, the
`v4.0.0` tag and GitHub release, and the upgrade of the production stack. No iOS work (freeze, AGENTS.md).

## Scope

Everything on `develop` since v3.1.0:

- Projects landing page: your work first (ADR 0163) (#70)
- Page-load performance and scoped loading states (ADR 0164) (#71); stable first load (#77)
- Issues list redesign (ADR 0165) (#73); task and work surfaces (ADR 0166) (#74); Agents, Approvals and Inbox (ADR 0167) (#75)
- One-column navigator (ADR 0168) (#76)
- All 541 findings of the pre-release QA run of f275947 and the 39 of its independent review (ADRs 0169 to 0181) (#79)
- API version 4: `/api/v4`, 410 under `/api/v2`, plugin `apiVersion` 4 (ADR 0182); the agent test in CI (#80)

See docs/30-v4.0.md and docs/COMPATIBILITY.md ("Schoty 4.0").

## Build identity

| Item | Value |
|---|---|
| Base | `develop` `5c9c6fb` (#80 squash-merged 2026-12-23) |
| Versions | Server, Compose image and agent adapter 4.0.0 (`SCHOTY_VERSION` in `Taskfile.yml`, `compose.yaml`; checked by `compose-smoke`), `apps/web` 4.0.0. iOS stays 2.0.0 (freeze) and does not work against 4.0 |
| Migrations | from 3.1.0: `00142`, `00149`, `00150`, `00155`, `00182`. `00142` erases the earlier versions of deleted comments |
| Contract | `/api/v4`; `/api/v2` and `/api/v1` answer 410, their webhook URLs excepted (ADR 0182) |
| Agent adapter | calls `/api/v4`; otherwise as in 3.1.0 |

## Gates

The tree of `5c9c6fb` is the tree of #80's head `190886c`, on which these ran.

| Gate | Command | Result |
|---|---|---|
| CI on #80 | GitHub `ci` (`backend-web`: generate, lint, unit, build, integration, agent adapter, compose-smoke, restore, scan) and `image` | PASS |
| Go integration | `task test-integration`, by hand | PASS (489 top-level tests) |
| Agent adapter | `task test-agent`, by hand | PASS (51 tests) |
| Web unit, lint, typecheck | `pnpm -r test`, `lint`, `typecheck` | PASS (web 315 tests) |
| Upgrade from the running production version | `SCHOTY_UPGRADE_FROM=v3.1.0 deploy/upgrade-test.sh` | PASS: schema 141 → 182; 4 not-ready readiness samples (0.5 s apart, about 2 s); the 3.1.0 image refuses the upgraded schema; a 3.1.0 backup restores into a clean 4.0.0 install |
| Rollback | `SCHOTY_ROLLBACK_FROM=v3.1.0 deploy/rollback-test.sh` | PASS: both images refuse the half-upgraded database; the pre-upgrade backup restores with 3.1.0 |
| Restore | `deploy/restore-drill.sh` | PASS |
| Fresh install | `deploy/compose-smoke.sh` | PASS (reports 4.0.0) |
| Browser suite | `task test-e2e` with `--ignore-snapshots --retries 1` | PASS: 293 tests, 292 at the first try; one `beforeAll` over its 30 s limit passed at the second (it does that on `develop` on this host too) |
| Dev | a deploy to kanban-dev | NOT RUN: the operator deploys dev only on request |
| Release QA plan on the candidate | `qa/schoty-release-qa-plan.md` | NOT RUN: beyond this host's memory; the findings of the run of f275947 were fixed in #79 |

The drills ran on claudebox (Docker 29.10.2, 4 CPU, 7.8 GB). Go 1.27.5 and `rsync` ran through local shims (the Go image;
a `tar` copy), as the host has neither installed.

Not verified: the Swift client and the iOS app (freeze), the upgrade matrix from releases before 3.1.0, visual baselines
(they need a Mac), Safari, Firefox, real phones, screen readers.

## Production upgrade

Production runs 3.1.0 (Komodo stack `schoty` on lostcoast). The 3.1.0 image refuses the upgraded database, so a rollback
restores the pre-upgrade backup onto a clean 3.1.0 installation (INSTALL "Upgrades"). In order (docs/30-v4.0.md):

1. The `/api/v4/auth/oidc/callback` redirect URI is added at the identity provider, next to the `/api/v2` one.
2. A `pre-upgrade` archive is taken with `--output` (outside retention), verified and copied off the host.
3. The image is set to `ghcr.io/masonbesmer/schoty:4.0.0` with its verified digest and the stack redeployed.
4. `schoty-agent` on the runner host is replaced with the signed 4.0.0 archive and restarted.
5. An agent plan approved before the upgrade is asked for again if it answers 409 `plan_not_approved`.
