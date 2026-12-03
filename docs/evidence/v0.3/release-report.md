# Schoty v0.3.0 — release report

Date: 2026-12-03. Prepared by Claude Code for operator review (docs/15-v0.3.md, task V3-7).

**Verdict: v0.3 acceptance passed (B01–B09), with one gap.** There is no live GitLab evidence: no GitLab instance or token was available, so GitLab was exercised against a fake API over TLS and is recorded as blocked under B01. All release commands below exit 0 on `release/0.3.0`. Tagging `v0.3.0`, pushing, and the pull request into `main` wait for operator authorization.

## Scope delivered

| Task | Delivered | Commit |
|---|---|---|
| V3-1 GitLab and private hosts | Provider layer (`internal/git`), GitLab adapter (token, MRs, commits, job statuses, token webhooks with dedup), `SCHOTY_GIT_CA_FILE`, clearer refusals (ADR 0039) | `5c038f8` |
| V3-2 CI checks | Per-check storage, order-independent combination, `checks`/`ciUpdatedAt`/`ciStale`, web and iOS lists (ADR 0040) | `e3fe4e6` |
| V3-3 Branches | Opt-in per connection, safe templates, GitHub and GitLab creation, web and iOS action, fake Git host harness (ADR 0041) | `7cd3d5d` |
| V3-4 Milestones | Milestones and releases, issue assignment in create/edit/bulk/filters/views, release notes, export/import, web and iOS (ADR 0042) | `f158ac1` |
| V3-5 Automation | Versioned rules, triggers in the cause's transaction, conditions, actions, delays, schedules, inbound and outbound webhooks, dry run, export/import, retry/cancel, depth and rate limits (ADR 0043) | `db28acd`, `cf88ae7` |
| V3-6 Editor | React Flow editor with keyboard-reachable side panel, dry run, runs, import/export | `2e1dce4` |
| V3-7 Review | Independent security review: 2 medium and 2 low findings, all fixed | `cbdb0dd` |

## Build identity

| Item | Value |
|---|---|
| Branch | `release/0.3.0` (from `develop` at `6337004`, plus a test-only fix `e3fadad`) |
| Migration range | `00001` … `00028_automation` (v0.3 adds 00024–00028) |
| New dependency | `@xyflow/react` 13.0.3 (pinned) |

## Test commands

| Command | Exit | Result |
|---|---|---|
| `make verify` | 0 | check-generated, lint, unit, contract, integration (212 test and subtest results passed, 0 failed, 0 skipped), browser E2E 25 passed (including 4 v0.3 journeys), iOS build and suite, build |
| `make test-ios-product` | 0 | iPhone Duo simulator: 42 passed, 0 failed, 4 skipped (GitHub fixture token, LAN TLS, two manual posture tours); web/iOS editor round trip ok |
| `SCHOTY_UPGRADE_FROM=852bc16 make test-upgrade` | 0 | v0.2.0 tree (schema 23) → this tree (schema 28) |
| `make compose-smoke` | 0 | fresh install |
| `make test-restore` | 0 | backup, verify, clean-instance restore |
| `make scan` | 0 | govulncheck and pnpm audit: no known vulnerabilities |

## Acceptance

| Gate | Evidence |
|---|---|
| B01 GitLab | `TestGitLabIntegration`, `internal/git/gitlab` unit tests. **Blocked: no live GitLab.** |
| B02 Private hosts | `TestPrivateHostAndCA`; browser journey through a fake Git host on a private Compose address trusted only via `SCHOTY_GIT_PRIVATE_HOSTS` and `SCHOTY_GIT_CA_FILE` |
| B03 Branches | `TestGitBranchCreation`, GitLab branch in `TestGitLabIntegration`, browser journey, `V03UITests.testGitChecksAndBranch` |
| B04 Milestones | `TestMilestones`, archive round trip, browser journey, `V03UITests.testSetMilestone` |
| B05 CI | `TestGitHubIntegration` check assertions, browser and iOS check lists |
| B06 Automation | `TestAutomation`, `TestGitHubIntegration` CI trigger, browser journey (run executed by the server's worker) |
| B07 Dry run, portability | `TestAutomation` (no writes, export → import, invalid import 422), browser journey |
| B08 Editor | Browser journey built without the canvas, axe WCAG 2.2 AA clean |
| B09 Regression | `make verify`, `make test-ios-product`, upgrade, smoke, restore |

## Remaining defects and notes

- B01 has no live GitLab evidence; `make test-gitlab-live` does not exist.
- The organization-wide hourly automation limit (1,000 runs) is shared by projects; a per-project share is a possible refinement.
- Automation rules run as their publisher; v0.4 service identities may replace that.
- The v0.2 note about `v0.1.0`-tagged (Atlas) installs still applies.
