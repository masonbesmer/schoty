# ADR 0039 — Git provider layer, GitLab, and private hosts

- Status — Accepted
- Date — 2026-12-03

## Context

docs/08 and docs/10 (v0.3) call for a GitLab adapter implementing the same provider interface as GitHub, and for private hosts. ADR 0032 built GitHub only; its code called `github.Client` directly from the tenancy service.

## Decision

**Provider layer.** Package `internal/git` holds what adapters share: normalized `Link`, `Repo`, and `Check`, the `Provider` interface (credential check, repository lookup, pull/merge request, commit, recent lists with ETags, checks, branch creation), errors, issue-key parsing, CI state combination, and the SSRF-guarded HTTP client. `internal/git/github` and `internal/git/gitlab` implement it. The service picks the adapter from the connection's `provider`.

**GitLab.** Connections with `provider: gitlab` use a personal, group, or project access token (`kind: pat` only; a check constraint keeps App connections GitHub-only) sent as a bearer token to `https://host/api/v4` (default `https://gitlab.com/api/v4`). The credential is checked with `GET /user`. Projects are stored by numeric id, merge requests by iid; states map `opened`→`open` (draft→`draft`), `merged`, `closed`/`locked`→`closed`. CI comes from commit statuses, which list pipeline jobs and external statuses (manual jobs that never ran are left out). `429` sets the repository's `rate_limited_until` from `Retry-After` or `RateLimit-Reset`. Webhooks are authenticated by `X-Gitlab-Token`, compared in constant time after hashing; the dedup key is `Idempotency-Key` (same across GitLab's retries, 17.4+) or else `X-Gitlab-Event-UUID`, stored in `git_deliveries` like GitHub's. Merge request, push, and job hooks are applied; pipeline and other hooks are acknowledged without effect. Webhook times accept both RFC 3339 and GitLab's `2006-01-02 15:04:05 UTC`.

**Private hosts.** `SCHOTY_GIT_PRIVATE_HOSTS` still gates private addresses (instance setting). New `SCHOTY_GIT_CA_FILE` adds a PEM bundle to the system roots for Git host connections only; verification is never disabled. A refused private address is 422 `git_host_not_allowed` and an untrusted certificate 422 `git_tls_untrusted`, so administrators know which operator setting is missing; poll errors say the same without addresses.

**Webhook check events (GitHub).** With per-check storage (V3-2, ADR 0040) a `status` event must carry its context and a `check_run` event its name; `check_suite` events carry no individual check and are acknowledged without effect.

## Consequences

- GitLab is tested against a fake GitLab served over TLS from a private CA on a loopback address allowed by the test's host list (`TestGitLabIntegration`), plus unit tests of the client and webhook parsing. No live GitLab instance was available to this build; `make test-gitlab-live` is not implemented, and B01 records that gap.
- Group webhooks (GitLab Premium) send the same events and work unchanged.
- The UI and docs say "Git" where they said "GitHub".
