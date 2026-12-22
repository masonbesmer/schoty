# ADR 0032 — GitHub connections, links, webhooks, and polling

- Status — Accepted; ADR 0180 changes how a credential is checked and answers unreachable hosts with 422
- Date — 2026-12-02

## Context

ADR 0006 fixed the GitHub contract (minimum read-only permissions, signed webhooks, deduplication, polling fallback, private-host policy) with synthetic fixtures. P5-1 implements it: connections, repository mapping, PR/commit links with CI status, webhooks, and LAN polling, plus a live test with a real repository.

## Decision

**Data.** Migration 00016 adds `git_connections`, `git_repositories`, `project_repositories`, `git_links`, and `git_deliveries`, all organization-scoped with forced row-level security. The PAT or App private key and the webhook secret are AES-256-GCM sealed under the instance master key with the organization and connection ids as associated data. Raw payloads are never stored. Repositories are stored and called by GitHub's numeric id (`/repositories/{id}/…`), so renames and transfers keep working.

**Connections.** Organization owners and admins create one of:
- `pat`: a fine-grained personal access token (Metadata, Contents, Pull requests, and Commit statuses read-only). Fine-grained tokens cannot read check runs, so CI comes from commit statuses.
- `app`: a GitHub App installation (app id, installation id, RSA private key). Installation tokens are minted with an RS256 JWT and cached until a minute before expiry.

The credential is checked with GitHub before it is stored; a rejected credential is 422. Creating, replacing a credential, and deleting need recent authentication. The webhook secret is generated server-side and shown once. `baseUrl` defaults to `https://api.github.com`; GitHub Enterprise Server uses `https://host/api/v3`.

**Network policy (SSRF).** Outbound calls go only to the connection's https base URL. The dialer refuses loopback, private, link-local, CGNAT, and unique-local addresses unless the host is listed in the instance setting `SCHOTY_GIT_PRIVATE_HOSTS`, which organization admins cannot change. Redirects to another host are refused, TLS verification uses system trust, and responses are capped at 8 MiB.

**Links.** A link ties an issue to a pull request (by number) or commit (by full SHA) in a repository mapped to the issue's project. Issue keys from the PR branch, title, and body, or from the commit message, are resolved through `issue_aliases` only within projects mapped to that repository, so a key cannot reach an unmapped or other organization's project. Contributors can add explicit links (fetched from GitHub first) and remove links; removal never touches GitHub. Remote fields are updated only when the incoming `updated_at` is at least as new as the stored one. Links never change issue status in the MVP. Every change appends an `issue.git_links_changed` event, delivered like other issue events.

**Webhooks.** `POST /api/v1/orgs/{org}/git/connections/{connection}/webhook` is outside the generated client API: GitHub calls it, cookies are ignored, and it is exempt from the Origin check. The HMAC-SHA256 signature over the raw body (≤ 5 MiB) is the only authentication. An unknown connection and a bad signature both return 401. The delivery id is inserted into `git_deliveries` in the same transaction that applies the links, so a replay is acknowledged without effect. Unsupported events, paused connections, and unmapped repositories are acknowledged (202) without effect. Processing is inline in that one transaction rather than queued: payloads are bounded and processing is a few indexed writes. `pull_request`, `push`, `check_suite`, `status`, and `ping` are handled.

**Polling (LAN default).** A River periodic job (`schoty_git_poll`, every minute, one at a time) picks up to 20 due repositories through the `SECURITY DEFINER` function `due_git_repositories`, which returns only ids. For each it reads the 50 most recently updated pull requests with `If-None-Match`, commits since the last seen commit, and CI for up to 20 open or recent heads. GitHub calls happen outside transactions. `Retry-After` and `X-RateLimit-Remaining: 0` set `rate_limited_until`, and the repository is skipped until then. Errors are recorded on the repository and connection. The default interval is 5 minutes (60 s to 24 h per connection). Delivery ids older than 7 days are pruned.

**Refresh.** `POST /issues/{issue}/git-links/refresh` re-reads an issue's links now. When rate limited or paused, it returns the cached links unchanged; `refreshedAt` shows their age.

**Restore.** Restore pauses every restored connection (ADR 0029). An administrator resumes it with `PATCH … {"paused": false}`, which also schedules every repository for polling.

**Export.** Repositories, mappings, and links are exported. Connections and deliveries are not (ADR 0031).

## Consequences

- Real webhook delivery from github.com needs a publicly reachable URL and was not exercised. Signature verification and normalization are tested with fixtures. Polling, which LAN installations use, was tested against a real repository (`task test-github-live`).
- GitHub App connections were first tested against a fake server (JWT signature, installation token, caching), then against a registered App installed on the fixture repository only (`task test-github-app-live`, 2026-12-02). GitHub answers 404 when minting a token for an installation the App does not have; that is reported as a rejected credential (422).
- A key removed from a pull request does not remove the link it created; the link can be removed in Schoty.
- Webhook requests are not rate limited yet. Each costs a database lookup and one HMAC; docs/09 still asks for a limit.
