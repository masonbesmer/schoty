# ADR 0033 — Independent security review (G5), findings and decisions

- Status — Accepted
- Date — 2026-12-02

## Context

G5 requires an independent review. Four reviewers, each given only the code, the spec, and a threat model (not the implementer's conclusions), read in parallel: identity and sessions; tenancy and authorization; integrations, files, and backups; web and iOS clients. All were read-only. None found a critical or high-severity defect. This ADR records every finding and what was done.

## Fixed (with regression tests)

| Area | Finding (severity) | Decision |
|---|---|---|
| Identity | OIDC links could not be listed or removed, and an account could hold several (medium) | One link per account (unique index, migration 00017); `GET/DELETE /me/sso` with recent auth for unlinking; Account shows the link and an Unlink control; a password reset removes the link |
| Identity | Admin password reset and instance invites lacked recent auth (medium) | Both require a sign-in within 10 minutes |
| Identity | A reset left other reset links and pending native codes valid (low) | Reset deletes them in the same transaction |
| Identity | MFA guesses capped only per minute (low) | Added 30 per hour per user |
| Identity | Only the first `X-Forwarded-For` line was read (low) | All lines are joined before walking from the right |
| GitHub | Unbounded issue keys per object, quadratic dedup (medium) | Map dedup, at most 50 keys |
| GitHub | Per-connection webhook quota spent before the signature check; IPv6 rotation evaded the failure limit (medium) | Quota counts only verified deliveries; failures keyed by IPv6 /64 |
| GitHub | Replayed status webhooks could flip CI green (medium) | `ci_updated_at`; webhook states apply only if not older than stored; status and check-suite payloads must carry `updated_at` |
| GitHub | Link and repository URLs stored unchecked (low) | Only https URLs on the connection's web host (github.com, or the GHES host) are stored or followed; iOS opens only https |
| GitHub | Dial errors with resolved addresses shown to org admins (low) | Admin-facing errors are generic; details go to the server log |
| GitHub | NAT64, 6to4, Teredo, 192.0.0.0/24, 198.18.0.0/15 not refused (low) | Added to the non-public list |
| GitHub | Credential probe clients cached under a shared key (low) | Probes are never cached |
| Tenancy | Read-only users could trigger GitHub calls via Refresh without limit (medium) | 10 refreshes per minute per user (429 beyond) |
| Tenancy | Guests without grants listed org labels (low) | Same rule as search; org `label.created` events are not sent to guests |
| Backup | `master_key_check` did not authenticate archive contents; a writer to the backup store could forge an archive (low) | `manifest_mac`: HMAC-SHA256 of the manifest (which carries every entry's SHA-256) under the master key, verified on restore. Older archives restore only with `--allow-unauthenticated-archive` |
| Clients | iOS sign-in code could be captured by another app registering `schoty://` (medium) | Native approval needs a recent sign-in (the app's ephemeral session always has one, so a link opened in Safari asks for the password); the consent page warns against approving from a link; the app no longer registers the scheme in Info.plist |
| Clients | Remote `https:` images in the iOS editor let authors track viewers (low) | Removed from the editor CSP, matching the web CSP (supersedes that part of ADR 0005) |

Also added before the reports arrived: a webhook rate limit (docs/09).

## Accepted or deferred (not fixed in this change)

- **Presence after a move (low/medium): fixed 2026-12-02.** A viewer could stay in an issue's presence list for up to the 60-second TTL after the issue moved to a project they cannot read. Each stream now re-checks the issue it is present on at every sync (any organization event wakes it, plus the 20-second heartbeat), leaves presence, and gets `presence_denied` with the issue id. Test: `TestEventStreamPresence` (dropped within 0.9 s of the move; fails without the fix).
- **Replay after a move (low): fixed 2026-12-02.** Migration 00018 adds `outbox_events.project_id`, filled by a trigger with the issue's project when the event is written. Delivery of an issue event also requires read access to that project, so a reader of the destination no longer receives ids, versions, and times from the project the issue left. Events written before 00018 are checked against the current project only. Test: `TestIssueOutboxDeliveryRechecksMoveTrashAndGrant`.
- **Existence oracles (low): accepted by design (operator, 2026-12-02).** Each reveals one bit (something hidden exists), never an id, title, or other content, and each refusal protects integrity: blocker-cycle refusals and `no-open-blockers` gates consider hidden relations (otherwise a real cycle could be created or an administrator's gate bypassed); removing a board column that holds mappings for projects the editor cannot read is refused (otherwise it deletes other people's configuration); project key and slug uniqueness is organization-wide because issue keys resolve organization-wide, so a taken key is visible to people who can create projects.
- **Native PKCE remains a custom scheme:** a claimed https redirect (universal link) is the complete fix, but universal links need Apple to fetch the association file from a public domain, which LAN-only installations cannot provide.
- `internal/identity/nativeauth` is a Phase 0 prototype with no production caller; kept for its tests, to be removed with the next identity change.

## Consequences

Restoring archives made before this change needs the explicit flag. Moving a pull request's URL off the configured host (for example a GitHub Enterprise rename) drops new links from it until the connection's API URL is updated.
