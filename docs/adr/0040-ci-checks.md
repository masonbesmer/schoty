# ADR 0040 — Individual CI checks

- Status — Accepted
- Date — 2026-12-03

## Context

ADR 0032 stored one combined CI status per link. A GitHub `status` webhook carries one context, so the last delivery won: a passing lint context could hide a failing test context until the next poll. docs/15 V3-2 asks for per-check status that combines correctly in any delivery order, visible in both clients.

## Decision

- Migration 00025 adds `git_checks` (organization, repository, head SHA, name, status `success|failure|pending`, optional https URL, updated time), keyed by name per commit, with forced row-level security and a cascade from the repository. At most 50 checks per commit; a new name beyond that is dropped.
- Sources: GitHub commit statuses (latest per context) and check runs, GitLab commit statuses (pipeline jobs and external statuses, latest per name; manual jobs that never ran are left out). Webhooks deliver one check (`status` with its context, `check_run`, GitLab `Job Hook`); polling, refresh, and explicit linking deliver the host's full list, which also removes checks that disappeared.
- A check never replaces a stored check with the same name and a newer time, so late or replayed deliveries cannot undo newer results. Times in the future are clamped to now.
- After any change, every link at that commit gets `ci_status` recomputed from all its checks (failure beats pending beats success) and `ci_updated_at` set.
- `GitLink` gains `checks`, `ciUpdatedAt`, and `ciStale` (an open or draft pull request whose CI was not refreshed for two poll intervals). Checks are read only through the issue's links, so they follow the issue's authorization.
- Check URLs must be https without credentials but may point to any host, because CI systems often live elsewhere; clients open them in the browser like other remote links.
- Checks are not exported (they are read again from the host); the combined status on each link is.

## Consequences

- A connection that cannot read check runs (fine-grained GitHub tokens) still gets commit statuses, as before.
- Combined status changes are the trigger point for automation `git.ci` (V3-5).
