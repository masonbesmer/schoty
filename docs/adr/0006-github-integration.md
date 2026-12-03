# ADR 0006 — GitHub integration contract
Status: accepted (2026-11-29). Implemented in P5-1, see ADR 0032. Live polling verified against a real repository on 2026-12-02 (`make test-github-live`); real webhook delivery and a registered GitHub App remain unverified.

## Decision
- **Connection types**: GitHub App per Schoty instance (preferred: installation tokens, webhooks) and fine-grained PAT fallback (polling). Both support github.com and GitHub Enterprise Server via an administrator-configured base URL.
- **Minimum read-only App permissions (MVP, no writes)**: Metadata: read; Pull requests: read; Contents: read (push/commit events); Checks: read; Commit statuses: read. Webhook events: `pull_request`, `push`, `check_suite` (plus `status` for legacy CI, P5-1). Branch creation/merge automation needs write scopes and is later scope. Must be re-validated against GitHub's permission docs with a real test App before G5.
- **Webhooks**: verify `X-Hub-Signature-256` (HMAC-SHA256, constant time) over the raw body before parsing; legacy SHA-1 rejected; body ≤ 5 MiB; delivery id must look like a GUID. Dedup/replay: persist `(connection_id, delivery_id)` with a unique constraint (git_deliveries, P5-1); a conflict is acknowledged without reprocessing.
- **Normalization**: only PR number/state/title/URL/head SHA, commit SHA/subject/URL, check-suite conclusion and issue-key candidates are kept; raw payloads are not stored or returned. Unknown events → acknowledged and dropped. Keys (`[A-Z][A-Z0-9]{1,9}-[1-9]\d*`) are resolved only inside projects mapped to that repository and only through current aliases — a key in a PR cannot link to an inaccessible project.
- **Polling fallback (LAN, no inbound webhooks)**: River periodic job per connection using conditional requests (ETag/If-None-Match) and honoring `X-RateLimit-Remaining`/`Retry-After` (P5-1).
- **Private hosts / SSRF**: outbound requests go only to the configured provider base URL; private-network addresses allowed only when an administrator explicitly configured that host; redirects off-host refused; TLS verification never disabled (private CA via system trust).
- **Secrets**: webhook secret, App private key and PAT encrypted at rest with the instance master key; never logged.

## Blocked
No GitHub App, test repository or credentials were provided. Live connection test, real webhook delivery and GHES compatibility (M13) remain **blocked**; fixtures are synthetic payloads written for these tests.
